import { useMemo, useRef } from 'react'
import { Html } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import type { MeshBasicMaterial } from 'three'
import {
  compactBps,
  formatErrorRateCompact,
  speedBucketToWidth,
  type Bounds,
  type RackPlacement,
  type SpeedBucket,
} from '@net3d/shared'
import { DOWN_ALERT_COLOR, ERROR_ALERT_COLOR, formatPct, type DirGroup } from '../lib/liveTelemetry'
import { buildSiteBgpPortals, buildSiteDcPortals, shouldDimSiteLinkForLens } from '../lib/siteHall'
import type { SiteBgpSummary, SiteDcLinkSummary } from '../lib/siteTelemetry'
import type { CableColorMode, SiteLens } from '../store/useAppStore'
import { theme } from '../theme'
import { usePulseMaterialRef, type PulseKind } from './errorPulse'
import { PulsingLine } from './PulsingLine'

export interface DcLink {
  /** Name of the peer site at the far end of the circuit group. */
  peerName: string
  /** Number of circuits in the group. */
  count: number
  /** Top capacity bucket of the group — drives line width. */
  bucket: SpeedBucket
  /** Compass bearing (deg, from north) this site → peer; null when coords are missing. */
  bearingDeg: number | null
  /** Circuit IDs that make up this link group. */
  cids: string[]
  /** Live traffic each way when active: out = leaving the site in view, in = arriving from the peer. */
  live?: { out: DirGroup | null; in: DirGroup | null } | null
}

function GatewayBeacon({
  position,
  radius,
  color,
  opacity,
  pulseKind,
  onPointerOver,
  onPointerOut,
  onClick,
}: {
  position: [number, number, number]
  radius: number
  color: string
  opacity: number
  pulseKind: PulseKind | null
  onPointerOver: (e: ThreeEvent<PointerEvent>) => void
  onPointerOut: (e: ThreeEvent<PointerEvent>) => void
  onClick: (e: ThreeEvent<MouseEvent>) => void
}) {
  const matRef = useRef<MeshBasicMaterial | null>(null)
  usePulseMaterialRef(matRef, pulseKind, opacity, { color })

  return (
    <mesh position={position} onPointerOver={onPointerOver} onPointerOut={onPointerOut} onClick={onClick}>
      <sphereGeometry args={[radius, 14, 14]} />
      <meshBasicMaterial ref={matRef} color={color} toneMapped={false} transparent opacity={opacity} />
    </mesh>
  )
}

const pillStyle = (
  accent: string,
  highlighted: boolean,
  dimmed: boolean,
  pulseKind: PulseKind | null,
): React.CSSProperties => ({
  pointerEvents: 'auto',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transform: 'translate(-50%, -110%)',
  background:
    pulseKind === 'down'
      ? theme.alert.downBg
      : pulseKind === 'error'
        ? theme.alert.errorBg
        : highlighted
          ? '#fffbeb'
          : 'rgba(255,255,255,0.96)',
  border: `1px solid ${
    pulseKind === 'down'
      ? DOWN_ALERT_COLOR
      : pulseKind === 'error'
        ? ERROR_ALERT_COLOR
        : highlighted
          ? theme.cable.highlight
          : '#cbd5e1'
  }`,
  borderLeft: `3.5px solid ${accent}`,
  borderRadius: 6,
  boxShadow: highlighted
    ? '0 3px 10px rgba(245,158,11,0.28)'
    : pulseKind === 'down'
      ? '0 2px 8px rgba(220,38,38,0.25)'
      : pulseKind === 'error'
        ? '0 2px 8px rgba(234,88,12,0.24)'
        : '0 2px 6px rgba(15,23,42,0.12)',
  padding: '4px 8px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 10.5,
  lineHeight: 1.35,
  textAlign: 'left',
  opacity: dimmed ? 0.18 : 1,
  transition: 'opacity 120ms, border-color 120ms',
})

/**
 * Site-view inter-DC & optional External BGP gateways:
 * smooth 3D arcs anchored directly to each link's terminating border rack(s)
 * (with hall-center fallback for unmapped circuits), terminating at de-overlapped
 * perimeter portals with interactive live-traffic gateway badges.
 */
export function SiteDcLinks({
  dcLinks,
  dcLinksVisible = true,
  bgpLinks = [],
  bgpVisible = false,
  placements,
  bounds,
  cableColorMode = 'live',
  siteLens = 'all',
  hoveredSiteLinkKey = null,
  selectedLinkKey = null,
  selectedBgpStubId = null,
  hoveredRackId = null,
  onHoverSiteLink,
  onSelectDcLink,
  onSelectBgpStub,
}: {
  dcLinks: readonly SiteDcLinkSummary[]
  dcLinksVisible?: boolean
  bgpLinks?: readonly SiteBgpSummary[]
  bgpVisible?: boolean
  placements: readonly RackPlacement[]
  bounds: Bounds
  cableColorMode?: CableColorMode
  siteLens?: SiteLens
  hoveredSiteLinkKey?: string | null
  selectedLinkKey?: string | null
  selectedBgpStubId?: string | null
  hoveredRackId?: string | null
  onHoverSiteLink?: (key: string | null) => void
  onSelectDcLink?: (dcKey: string) => void
  onSelectBgpStub?: (stubId: string) => void
}) {
  // Split static DC/BGP portal geometry from 5s/10s live telemetry updates so `<PulsingLine>`
  // receives referentially identical `points` arrays unless portal topology actually changes.
  const dcLinksRef = useRef(dcLinks)
  dcLinksRef.current = dcLinks
  const dcGeomSig = useMemo(() => {
    if (!dcLinksVisible || dcLinks.length === 0) return ''
    return dcLinks
      .map((d) => `${d.key}:${d.bearingDeg ?? ''}:${d.borderRackIds.join('+')}`)
      .sort()
      .join('|')
  }, [dcLinksVisible, dcLinks])

  const dcPortalGeoms = useMemo(
    () => (dcLinksVisible && dcGeomSig ? buildSiteDcPortals(dcLinksRef.current, placements, bounds) : []),
    [dcLinksVisible, dcGeomSig, placements, bounds],
  )

  const dcPortals = useMemo(() => {
    if (dcPortalGeoms.length === 0) return []
    const byKey = new Map(dcLinks.map((d) => [d.key, d]))
    return dcPortalGeoms.map((g) => ({
      ...g,
      dc: byKey.get(g.dc.key) ?? g.dc,
    }))
  }, [dcPortalGeoms, dcLinks])

  const visibleBgp = useMemo(
    () =>
      bgpVisible
        ? bgpLinks
        : bgpLinks.filter(
            (b) => b.isDown || b.stub.scrubActive || b.errorRate > 0 || b.bfdDown || Boolean(b.critOpticLabel),
          ),
    [bgpLinks, bgpVisible],
  )

  const visibleBgpRef = useRef(visibleBgp)
  visibleBgpRef.current = visibleBgp
  const bgpGeomSig = useMemo(() => {
    if (visibleBgp.length === 0) return ''
    return visibleBgp
      .map((b) => `${b.key}:${b.rackIds.join('+')}`)
      .sort()
      .join('|')
  }, [visibleBgp])

  const bgpPortalGeoms = useMemo(
    () =>
      bgpGeomSig
        ? buildSiteBgpPortals(
            visibleBgpRef.current,
            dcPortalGeoms.map((p) => p.bearingDeg),
            placements,
            bounds,
          )
        : [],
    [bgpGeomSig, dcPortalGeoms, placements, bounds],
  )

  const bgpPortals = useMemo(() => {
    if (bgpPortalGeoms.length === 0) return []
    const byKey = new Map(visibleBgp.map((b) => [b.key, b]))
    return bgpPortalGeoms.map((g) => ({
      ...g,
      bgp: byKey.get(g.bgp.key) ?? g.bgp,
    }))
  }, [bgpPortalGeoms, visibleBgp])

  if (siteLens === 'internal') return null

  const anyFocus = Boolean(hoveredSiteLinkKey || selectedLinkKey || selectedBgpStubId || hoveredRackId)

  return (
    <>
      {dcPortals.map(({ dc, portalPos, arcs }) => {
        const isDown = dc.isDown
        const errorAlert = !isDown && (dc.errorRate > 0 || dc.bfdDown || Boolean(dc.critOpticLabel))
        const pulseKind: PulseKind | null = isDown ? 'down' : errorAlert ? 'error' : null
        const alerting = pulseKind !== null
        const warn = !alerting && dc.severity === 'warn'
        const isSelected = selectedLinkKey === dc.key || selectedLinkKey === dc.arcLine.key
        const isHovered = hoveredSiteLinkKey === dc.key
        const rackMatch = hoveredRackId ? dc.borderRackIds.includes(hoveredRackId) : false
        const hi = isSelected || isHovered || rackMatch
        const lo =
          (anyFocus && !hi && !alerting) ||
          shouldDimSiteLinkForLens(siteLens, { highlighted: hi, alerting, kind: 'dc' })

        const alertColor = isDown ? DOWN_ALERT_COLOR : ERROR_ALERT_COLOR
        const useLive = cableColorMode === 'live' || alerting
        const outColor = alerting
          ? alertColor
          : useLive && dc.out
            ? dc.out.color
            : theme.map.circuit
        const inColor = alerting
          ? alertColor
          : useLive && dc.in
            ? dc.in.color
            : theme.map.circuit
        const accent = alerting ? alertColor : useLive ? dc.color : theme.map.circuit
        const baseWidth = Math.max(speedBucketToWidth(dc.bucket), 2.2)
        const lineWidth = isDown ? 4.6 : errorAlert ? 4.2 : hi ? baseWidth + 1.6 : baseWidth
        const lineOpacity = alerting ? 1 : hi ? 1 : lo ? 0.12 : 0.88

        const rateText = dc.stale
          ? 'stale'
          : dc.out?.bps != null || dc.in?.bps != null
            ? `↑${compactBps(dc.out?.bps ?? 0)} ↓${compactBps(dc.in?.bps ?? 0)}${dc.peakPct !== null ? ` · ${formatPct(dc.peakPct)}%` : ''}`
            : null
        const errParts = [
          dc.errorRate > 0 ? formatErrorRateCompact(dc.errorRate) : null,
          dc.bfdDown ? 'BFD DOWN' : null,
          dc.critOpticLabel,
        ].filter((p): p is string => Boolean(p))
        const badgeText = isDown
          ? (dc.downBadgeLabel ?? '⚠ DOWN')
          : errParts.length > 0
            ? `⚠ ${errParts.join(' · ')}`
            : '⚠ ALERT'

        return (
          <group key={dc.key}>
            {arcs.map((arc, idx) => (
              <group key={`${dc.key}-arc-${idx}`}>
                <PulsingLine
                  pulseKind={pulseKind}
                  points={arc.outPoints}
                  color={hi && !alerting ? theme.cable.highlight : outColor}
                  lineWidth={lineWidth}
                  transparent
                  opacity={lineOpacity}
                  onPointerOver={(e) => {
                    e.stopPropagation()
                    onHoverSiteLink?.(dc.key)
                    document.body.style.cursor = 'pointer'
                  }}
                  onPointerOut={(e) => {
                    e.stopPropagation()
                    onHoverSiteLink?.(null)
                    document.body.style.cursor = 'auto'
                  }}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelectDcLink?.(dc.key)
                  }}
                />
                <PulsingLine
                  pulseKind={pulseKind}
                  points={arc.inPoints}
                  color={hi && !alerting ? theme.cable.highlight : inColor}
                  lineWidth={lineWidth}
                  transparent
                  opacity={lineOpacity}
                  onPointerOver={(e) => {
                    e.stopPropagation()
                    onHoverSiteLink?.(dc.key)
                    document.body.style.cursor = 'pointer'
                  }}
                  onPointerOut={(e) => {
                    e.stopPropagation()
                    onHoverSiteLink?.(null)
                    document.body.style.cursor = 'auto'
                  }}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelectDcLink?.(dc.key)
                  }}
                />
              </group>
            ))}

            {/* Perimeter gateway beacon node */}
            <GatewayBeacon
              position={portalPos}
              radius={alerting || hi ? 0.22 : 0.16}
              color={hi && !alerting ? theme.cable.highlight : accent}
              opacity={lo ? 0.2 : 1}
              pulseKind={pulseKind}
              onPointerOver={(e) => {
                e.stopPropagation()
                onHoverSiteLink?.(dc.key)
                document.body.style.cursor = 'pointer'
              }}
              onPointerOut={(e) => {
                e.stopPropagation()
                onHoverSiteLink?.(null)
                document.body.style.cursor = 'auto'
              }}
              onClick={(e) => {
                e.stopPropagation()
                onSelectDcLink?.(dc.key)
              }}
            />

            {/* Non-overlapping interactive DC Gateway Pill */}
            <Html position={portalPos} zIndexRange={[85, 0]}>
              <button
                type="button"
                className={
                  pulseKind === 'down'
                    ? 'link-down-blink-pill'
                    : pulseKind === 'error'
                      ? 'link-error-pulse-pill'
                      : undefined
                }
                style={pillStyle(accent, hi, lo, pulseKind)}
                title={`Click for ${dc.peerName} circuits, optics, IS-IS & traffic history`}
                onMouseEnter={() => onHoverSiteLink?.(dc.key)}
                onMouseLeave={() => onHoverSiteLink?.(null)}
                onClick={(e) => {
                  e.stopPropagation()
                  onSelectDcLink?.(dc.key)
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 700, color: theme.text.primary }}>
                  <span>{`→ ${dc.peerName}`}</span>
                  <span style={{ color: theme.text.muted, fontWeight: 500, fontSize: 9.5 }}>
                    {`${dc.count}×${dc.bucket}`}
                  </span>
                  {(alerting || warn) && (
                    <span
                      style={{
                        color: isDown ? DOWN_ALERT_COLOR : errorAlert ? theme.alert.errorDark : '#b45309',
                        fontSize: 9.5,
                        fontWeight: 700,
                      }}
                    >
                      {alerting ? badgeText : '⚠'}
                    </span>
                  )}
                </div>
                {rateText && (
                  <div style={{ fontWeight: 600, color: accent, fontSize: 10 }}>{rateText}</div>
                )}
                {(hi || dc.borderRackNames.length > 0) && dc.borderRackNames.length > 0 && (
                  <div style={{ color: theme.text.muted, fontSize: 9 }}>
                    {`via ${dc.borderRackNames[0]}${dc.borderRackNames.length > 1 ? ` +${dc.borderRackNames.length - 1}` : ''}`}
                  </div>
                )}
              </button>
            </Html>
          </group>
        )
      })}

      {/* External BGP peering / transit / DDoS scrubbing portals */}
      {bgpPortals.map(({ bgp, portalPos, arcs }) => {
        const isDown = bgp.isDown
        const errorAlert =
          !isDown && (bgp.stub.scrubActive || bgp.errorRate > 0 || bgp.bfdDown || Boolean(bgp.critOpticLabel))
        const pulseKind: PulseKind | null = isDown ? 'down' : errorAlert ? 'error' : null
        const alerting = pulseKind !== null
        const isSelected = selectedBgpStubId === bgp.stub.id
        const hi = isSelected || hoveredSiteLinkKey === bgp.key || (hoveredRackId ? bgp.rackIds.includes(hoveredRackId) : false)
        const lo =
          (anyFocus && !hi && !alerting) ||
          shouldDimSiteLinkForLens(siteLens, { highlighted: hi, alerting, kind: 'bgp' })
        const rateText = bgp.stub.stale
          ? 'stale'
          : bgp.rxBps !== null || bgp.txBps !== null
            ? `↓${compactBps(bgp.rxBps ?? 0)} ↑${compactBps(bgp.txBps ?? 0)}`
            : null
        const bgpErrParts = [
          bgp.stub.scrubActive ? 'SCRUB' : null,
          bgp.errorRate > 0 ? formatErrorRateCompact(bgp.errorRate) : null,
          bgp.bfdDown ? 'BFD DOWN' : null,
          bgp.critOpticLabel,
        ].filter((p): p is string => Boolean(p))

        return (
          <group key={bgp.key}>
            {arcs.map((pts, i) => (
              <PulsingLine
                key={`${bgp.key}-arc-${i}`}
                pulseKind={pulseKind}
                points={pts}
                color={hi && !alerting ? theme.cable.highlight : bgp.color}
                lineWidth={isDown ? 4.2 : errorAlert ? 3.8 : hi ? 3 : 2}
                dashed
                dashSize={0.35}
                gapSize={0.18}
                transparent
                opacity={alerting ? 1 : hi ? 1 : lo ? 0.14 : 0.85}
              />
            ))}
            <Html position={portalPos} zIndexRange={[82, 0]}>
              <button
                type="button"
                className={
                  pulseKind === 'down'
                    ? 'link-down-blink-pill'
                    : pulseKind === 'error'
                      ? 'link-error-pulse-pill'
                      : undefined
                }
                style={pillStyle(bgp.color, hi, lo, pulseKind)}
                title={`Click for ${bgp.stub.label} BGP sessions, optics & traffic history`}
                onMouseEnter={() => onHoverSiteLink?.(bgp.key)}
                onMouseLeave={() => onHoverSiteLink?.(null)}
                onClick={(e) => {
                  e.stopPropagation()
                  onSelectBgpStub?.(bgp.stub.id)
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 700, color: theme.text.primary }}>
                  <span style={{ fontSize: 9, textTransform: 'uppercase', color: bgp.color }}>
                    {bgp.stub.category}
                  </span>
                  <span>{bgp.stub.label}</span>
                  {isDown ? (
                    <span style={{ color: DOWN_ALERT_COLOR, fontSize: 9, fontWeight: 800 }}>⚠ DOWN</span>
                  ) : (
                    bgpErrParts.length > 0 && (
                      <span style={{ color: theme.alert.errorDark, fontSize: 9, fontWeight: 700 }}>
                        {`⚠ ${bgpErrParts.join(' · ')}`}
                      </span>
                    )
                  )}
                </div>
                {rateText && <div style={{ fontWeight: 600, color: bgp.color, fontSize: 10 }}>{rateText}</div>}
              </button>
            </Html>
          </group>
        )
      })}
    </>
  )
}
