import { Fragment, useMemo, useState } from 'react'
import { Pane, Polyline, Tooltip, useMap, useMapEvents } from './leafletReact'
import { StableHtmlMarker } from './StableHtmlMarker'
import {
  formatBps,
  formatCapacityShort,
  formatErrorRateCompact,
  formatOpticPower,
  formatPpsCompact,
  formatPrefixCount,
  isBgpStubAdminDown,
  isBgpStubDown,
  isPortAdminDown,
  isPortLineDown,
  maxSeverity,
  portHealthAlerts,
  type BgpAfiCount,
  type BgpExternalStub,
  type LinkHealthSeverity,
} from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { utilColor } from '../lib/liveColors'
import {
  bgpCrossPopHighlight,
  bgpLiveSummary,
  bgpStubVisual,
  escapeHtml,
  hudBlockedBoxes,
  layoutBgpStubs,
  stubActiveErrorRate,
  stubBfdDown,
  stubCritOpticAlert,
  stubHasCriticalError,
  type PlacedBgpStub,
  type ScreenPoint,
} from './bgpStubs'

interface BgpOverlayProps {
  visible: boolean
  stubs: BgpExternalStub[]
  sites: Site[]
  /** Inter-site backbone/circuit edges (site name pairs) to keep spokes clear of. */
  edges: [string, string][]
  selectedStubId: string | null
  focusedStubId?: string | null
  /** External BGP stub IDs hovered from the right-hand External Traffic panel. */
  externalHighlightedStubIds?: ReadonlySet<string>
  alarmsPanelOpen?: boolean
  bgpPanelOpen?: boolean
  /** Optional expanded site clearance circles (e.g. regional Logical router pods) so BGP pills avoid pods. */
  siteCircles?: readonly { at: [number, number]; r: number }[]
  onSelectStub: (id: string | null) => void
  onClearFocus?: () => void
}

function formatAfiLine(label: string, afi: BgpAfiCount | null): string | null {
  if (!afi) return null
  const rx = formatPrefixCount(afi.received)
  const inst = afi.installed !== null ? ` (${formatPrefixCount(afi.installed)} inst)` : ''
  const tx = formatPrefixCount(afi.sent)
  return `${label}: ↓ ${rx}${inst} · ↑ ${tx}`
}

function stubHealthSeverity(stub: BgpExternalStub): LinkHealthSeverity {
  let sev: LinkHealthSeverity = 'ok'
  for (const lnk of stub.links ?? []) {
    sev = maxSeverity(sev, portHealthAlerts(lnk.health, lnk.operState, lnk.adminState).severity)
  }
  return sev
}

function BgpStubTooltip({ stub }: { stub: BgpExternalStub }) {
  const liveLine = bgpLiveSummary(stub.live)
  const v4 = formatAfiLine('IPv4', stub.ipv4)
  const v6 = formatAfiLine('IPv6', stub.ipv6)
  const downCount = stub.sessionsTotal - stub.sessionsUp

  return (
    <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, lineHeight: 1.45, minWidth: 185 }}>
      <div style={{ fontWeight: 700, color: stub.scrubActive ? '#c2410c' : '#0f172a', marginBottom: 2 }}>
        {stub.scrubActive ? `⚠ SCRUB ACTIVE · ${stub.label}` : stub.label}
      </div>
      <div style={{ color: '#475569' }}>
        {stub.site} · {stub.category.toUpperCase()} ·{' '}
        <span style={{ color: downCount > 0 ? '#b45309' : '#15803d', fontWeight: 600 }}>
          {stub.sessionsUp}/{stub.sessionsTotal} up
        </span>
        {stub.stale && <span style={{ color: '#94a3b8' }}> · stale</span>}
      </div>
      {stub.links && stub.links.length > 0 ? (
        <div style={{ marginTop: 3 }}>
          {stub.links.map((lnk) => {
            const cap = formatCapacityShort(lnk.capacityBps)
            const peak = Math.max(lnk.rxBps ?? 0, lnk.txBps ?? 0)
            const pct = lnk.capacityBps && lnk.capacityBps > 0 ? (peak / lnk.capacityBps) * 100 : null
            const oper = lnk.operState?.toUpperCase()
            const adminDown = isPortAdminDown(lnk.adminState)
            return (
              <div key={`${lnk.router}:${lnk.interface}`} style={{ marginTop: 2 }}>
                <div style={{ color: '#0f172a', fontWeight: 600 }}>
                  {lnk.router}:{lnk.interface}
                  {cap && <span style={{ color: '#475569', fontWeight: 500 }}> · {cap}</span>}
                  {adminDown ? (
                    <span style={{ color: '#64748b', marginLeft: 4 }}>ADMIN DOWN</span>
                  ) : (
                    oper && (
                      <span style={{ color: oper === 'UP' ? '#15803d' : '#dc2626', marginLeft: 4 }}>
                        {oper}
                      </span>
                    )
                  )}
                </div>
                {(lnk.rxBps !== null || lnk.txBps !== null) && (
                  <div style={{ color: stub.scrubActive ? '#ea580c' : '#0f172a', fontWeight: 600 }}>
                    ↓ {lnk.rxBps !== null ? formatBps(lnk.rxBps) : '—'} · ↑{' '}
                    {lnk.txBps !== null ? formatBps(lnk.txBps) : '—'}
                    {pct !== null ? ` (${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%)` : ''}
                  </div>
                )}
                {lnk.description && (
                  <div style={{ color: '#64748b', fontSize: 10 }}>{lnk.description}</div>
                )}
                {lnk.health && (lnk.health.rxPps !== null || lnk.health.txPps !== null) && (
                  <div style={{ color: '#475569', fontSize: 10 }}>
                    ↓ {formatPpsCompact(lnk.health.rxPps)} · ↑ {formatPpsCompact(lnk.health.txPps)}
                  </div>
                )}
                {lnk.health?.optic && (
                  <div
                    style={{
                      fontSize: 10,
                      color:
                        lnk.health.optic.severity === 'crit'
                          ? lnk.health.optic.rxLos || lnk.health.optic.txFault
                            ? '#b91c1c'
                            : '#c2410c'
                          : lnk.health.optic.severity === 'warn'
                            ? '#b45309'
                            : '#475569',
                    }}
                  >
                    {lnk.health.optic.pmd ? `${lnk.health.optic.pmd} · ` : ''}
                    {lnk.health.optic.domSupported === false
                      ? 'DOM n/a'
                      : `RX ${formatOpticPower(lnk.health.optic.rxMinDbm, lnk.health.optic.rxMaxDbm)}`}
                  </div>
                )}
                {(() => {
                  const a = portHealthAlerts(lnk.health, lnk.operState, lnk.adminState)
                  if (a.reasons.length === 0) return null
                  return (
                    <div
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color:
                          a.severity === 'crit'
                            ? isPortLineDown(lnk.health, lnk.operState, lnk.adminState)
                              ? '#b91c1c'
                              : '#c2410c'
                            : '#b45309',
                      }}
                    >
                      ⚠ {a.reasons.join(' · ')}
                    </div>
                  )
                })()}
              </div>
            )
          })}
        </div>
      ) : (
        <>
          <div style={{ color: '#64748b', marginTop: 2 }}>
            {stub.interfaces.length > 0 ? stub.interfaces.join(', ') : stub.routers.join(', ')}
          </div>
          {liveLine && (
            <div style={{ color: stub.scrubActive ? '#ea580c' : '#0f172a', fontWeight: 600, marginTop: 2 }}>
              {liveLine}
            </div>
          )}
        </>
      )}
      {v4 && <div style={{ marginTop: 2 }}>{v4}</div>}
      {v6 && <div>{v6}</div>}
      {stub.exchanges.length > 1 && (
        <div style={{ color: '#0f766e', marginTop: 2 }}>
          {stub.exchanges.map((e) => e.name).join(', ')}
        </div>
      )}
      <div style={{ color: '#94a3b8', fontSize: 10, marginTop: 3 }}>click for sessions &amp; details</div>
    </div>
  )
}

/** Quantize BGP utilization percent to 0.1% so minor bps noise doesn't trigger unnecessary pill icon rebuilds. */
export function quantizeBgpUtilPct(utilPct: number | null): number | null {
  return utilPct === null ? null : Math.round(utilPct * 10) / 10
}

function makePillHtml(
  item: PlacedBgpStub,
  selected: boolean,
  focused: boolean,
  dimmed: boolean,
): string {
  const { stub, header, bandwidthLine, subline, utilPct } = item
  const isDown = isBgpStubDown(stub)
  const adminDown = isBgpStubAdminDown(stub)
  const v = bgpStubVisual(stub, {
    selected,
    dimmed: false,
    highlighted: focused,
  })
  const degraded = !adminDown && stub.sessionsTotal > 0 && stub.sessionsUp < stub.sessionsTotal
  const dotColor = stub.sessionsUp === 0 && stub.sessionsTotal > 0 ? '#dc2626' : '#f59e0b'
  const statusDot = degraded && !isDown
    ? `<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:${dotColor};margin-left:4px;vertical-align:middle"></span>`
    : ''
  const linkSev = stubHealthSeverity(stub)
  const errRate = stubActiveErrorRate(stub)
  const bfdDown = stubBfdDown(stub)
  const critOptic = stubCritOpticAlert(stub)
  const hasErrors = !isDown && !stub.scrubActive && stubHasCriticalError(stub)
  const errorParts: string[] = []
  if (errRate > 0) errorParts.push(formatErrorRateCompact(errRate))
  if (bfdDown) errorParts.push('BFD DOWN')
  if (critOptic) errorParts.push(critOptic)
  const errorLabel = errorParts.join(' · ')
  const healthBadge =
    !isDown && !stub.scrubActive && !hasErrors && linkSev !== 'ok'
      ? `<span style="color:${linkSev === 'crit' ? '#ea580c' : '#d97706'};margin-left:3px;font-size:10px" title="Link health warning">⚠</span>`
      : ''
  const ring = selected
    ? 'box-shadow:0 0 0 2px #0f172a,0 2px 6px rgba(15,23,42,0.22);'
    : focused
      ? 'box-shadow:0 0 0 3px #0891b2,0 2px 8px rgba(8,145,178,0.35);'
      : 'box-shadow:0 1px 4px rgba(15,23,42,0.16);'
  const pulseClass = dimmed
    ? ''
    : isDown
      ? 'link-down-blink-pill'
      : stub.scrubActive
        ? 'bgp-scrub-pulse-pill'
        : hasErrors
          ? 'link-error-pulse-pill'
          : ''
  const badgeRow = isDown
    ? `<div style="margin-top:2px;padding:1px 6px;border-radius:999px;background:#7f1d1d;color:#ffffff;font-size:9.5px;font-weight:800;font-family:ui-monospace,monospace">⚠ DOWN</div>`
    : errorLabel
      ? `<div style="margin-top:2px;padding:1px 5px;border-radius:999px;background:#c2410c;color:#ffffff;font-size:9.5px;font-weight:700;font-family:ui-monospace,monospace">⚠ ${escapeHtml(errorLabel)}</div>`
      : ''

  const bwDotColor = isDown
    ? '#fecaca'
    : stub.scrubActive
      ? '#fed7aa'
      : stub.live?.stale
        ? '#94a3b8'
        : utilPct !== null && utilPct > 0
          ? utilColor(utilPct)
          : null
  const bwDot = bwDotColor
    ? `<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:${bwDotColor};margin-right:4px;vertical-align:middle"></span>`
    : ''
  const bwRow = bandwidthLine
    ? `<div style="font-size:10px;font-weight:700;color:${isDown || stub.scrubActive ? '#ffffff' : '#0f172a'};font-family:ui-monospace,monospace;margin-top:1px">${bwDot}${escapeHtml(bandwidthLine)}</div>`
    : ''

  const textRows =
    `<div style="font-size:10.5px;font-weight:700">${escapeHtml(header)}${statusDot}${healthBadge}</div>` +
    bwRow +
    `<div style="font-size:9.5px;color:${v.subText};font-family:ui-monospace,monospace">${escapeHtml(subline)}</div>`

  return (
    `<div class="${pulseClass}" style="` +
    `display:inline-flex;flex-direction:column;align-items:center;justify-content:center;` +
    `transform:translate(-50%,-50%);padding:3px 7px;border-radius:${v.borderRadius}px;` +
    `background:${v.bg};border:${selected || focused || isDown || hasErrors ? 2 : 1.5}px solid ${v.border};color:${v.text};` +
    `cursor:pointer;white-space:nowrap;line-height:1.22;` +
    `font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-variant-numeric:tabular-nums;${ring}">` +
    textRows +
    badgeRow +
    `</div>`
  )
}

/**
 * Memoized marker for one BGP stub pill. Keeping `divIcon` stable across polls and patching
 * innerHTML in place avoids Leaflet tearing down the marker DOM node on updates or hover,
 * which preserves CSS pulse phase and prevents swallowed click events.
 */
function BgpPillMarker({
  item,
  tipLatLng,
  selected,
  focused,
  dimmed,
  opacity,
  onHover,
  onClick,
}: {
  item: PlacedBgpStub
  tipLatLng: [number, number]
  selected: boolean
  focused: boolean
  dimmed: boolean
  opacity: number
  onHover: (id: string | null) => void
  onClick: (id: string) => void
}) {
  const { stub, header, bandwidthLine, subline, utilPct } = item
  const roundedUtilPct = quantizeBgpUtilPct(utilPct)
  const isDown = isBgpStubDown(stub)
  const adminDown = isBgpStubAdminDown(stub)
  const linkSev = stubHealthSeverity(stub)
  const errRate = stubActiveErrorRate(stub)
  const bfdDown = stubBfdDown(stub)
  const critOptic = stubCritOpticAlert(stub)
  const html = useMemo(
    () => makePillHtml(item, selected, focused, dimmed),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on visual pill contents only
    [stub.id, stub.category, stub.scrubActive, stub.sessionsUp, stub.sessionsTotal, stub.live?.stale, isDown, adminDown, linkSev, errRate, bfdDown, critOptic, header, bandwidthLine, subline, roundedUtilPct, selected, focused, dimmed],
  )

  return (
    <StableHtmlMarker
      position={tipLatLng}
      html={html}
      iconSize={[0, 0]}
      iconAnchor={[0, 0]}
      opacity={opacity}
      eventHandlers={{
        mouseover: () => onHover(stub.id),
        mouseout: () => onHover(null),
        click: (e) => {
          e.originalEvent?.stopPropagation()
          onClick(stub.id)
        },
      }}
    >
      <Tooltip direction="top" offset={[0, -16]}>
        <BgpStubTooltip stub={stub} />
      </Tooltip>
    </StableHtmlMarker>
  )
}

/**
 * Model A radial external BGP stubs overlay on the Leaflet map.
 * Draws spokes into the widest open angular sector around each edge PoP,
 * de-overlapped in screen space on every zoom/move.
 */
export function BgpOverlay({
  visible,
  stubs,
  sites,
  edges,
  selectedStubId,
  focusedStubId = null,
  externalHighlightedStubIds,
  alarmsPanelOpen = false,
  bgpPanelOpen = false,
  siteCircles,
  onSelectStub,
  onClearFocus,
}: BgpOverlayProps) {
  const map = useMap()
  const [tick, setTick] = useState(0)
  const [hoveredId, setHoveredId] = useState<string | null>(null)

  useMapEvents({
    zoomend: () => setTick((t) => t + 1),
    moveend: () => setTick((t) => t + 1),
    click: () => {
      if (selectedStubId) onSelectStub(null)
      if (focusedStubId) onClearFocus?.()
    },
  })

  const siteCoords = useMemo(() => {
    const m = new Map<string, [number, number]>()
    for (const s of sites) {
      if (s.latitude !== null && s.longitude !== null) {
        m.set(s.name, [s.latitude, s.longitude])
      }
    }
    return m
  }, [sites])

  const placedWithLatLng = useMemo(() => {
    void tick
    if (!visible || stubs.length === 0) return []
    const sitePoints = new Map<string, ScreenPoint>()
    for (const [name, coord] of siteCoords) {
      const pt = map.latLngToContainerPoint(coord)
      sitePoints.set(name, { x: pt.x, y: pt.y })
    }
    const size = typeof map.getSize === 'function' ? map.getSize() : null
    const hudBoxes = size ? hudBlockedBoxes(size.x, size.y, { alarmsPanelOpen, bgpPanelOpen }) : []
    const markerCircles = siteCircles?.map((c) => {
      const pt = map.latLngToContainerPoint(c.at)
      return { x: pt.x, y: pt.y, r: c.r }
    })
    const placed = layoutBgpStubs(stubs, sitePoints, edges, markerCircles, hudBoxes)
    return placed.map((item) => {
      const originLatLng = siteCoords.get(item.stub.site)!
      const tipLL = map.containerPointToLatLng([item.tip.x, item.tip.y])
      return {
        item,
        originLatLng,
        tipLatLng: [tipLL.lat, tipLL.lng] as [number, number],
      }
    })
  }, [visible, stubs, siteCoords, edges, map, tick, alarmsPanelOpen, bgpPanelOpen, siteCircles])

  if (!visible || placedWithLatLng.length === 0) {
    // Keep Leaflet vector/pill panes mounted unconditionally so toggling BGP never leaks L.SVG renderers.
    return (
      <>
        <Pane name="bgp-lines" style={{ zIndex: 455 }} />
        <Pane name="bgp-pills" style={{ zIndex: 655 }} />
        <Pane name="bgp-alert" style={{ zIndex: 665 }} />
      </>
    )
  }

  const hoveredStub = hoveredId ? (stubs.find((s) => s.id === hoveredId) ?? null) : null
  const hasExternalHighlight = Boolean(
    externalHighlightedStubIds?.size && stubs.some((s) => externalHighlightedStubIds.has(s.id)),
  )
  const isExternalMatch = (s: BgpExternalStub) => Boolean(externalHighlightedStubIds?.has(s.id))
  const isAlert = (s: BgpExternalStub) => isBgpStubDown(s) || s.scrubActive || stubHasCriticalError(s)
  const normalPills = placedWithLatLng.filter((p) => !isAlert(p.item.stub))
  const alertPills = placedWithLatLng.filter((p) => isAlert(p.item.stub))

  const handleHover = (id: string | null) => setHoveredId(id)
  const handleClick = (id: string) => onSelectStub(id === selectedStubId ? null : id)

  const renderMarker = ({ item, tipLatLng }: (typeof placedWithLatLng)[number]) => {
    const { stub } = item
    const selected = stub.id === selectedStubId
    const focused = !selected && stub.id === focusedStubId
    const externalMatch = isExternalMatch(stub)
    const highlight = bgpCrossPopHighlight(hoveredStub, stub)
    const externalDimmed =
      hasExternalHighlight && !externalMatch && !selected && !focused && highlight !== 'highlighted'
    const v = bgpStubVisual(stub, {
      selected,
      dimmed: highlight === 'dimmed' || externalDimmed,
      highlighted: highlight === 'highlighted' || focused || externalMatch,
    })
    return (
      <BgpPillMarker
        key={`bgp-pill-${stub.id}`}
        item={item}
        tipLatLng={tipLatLng}
        selected={selected}
        focused={focused || externalMatch}
        dimmed={externalDimmed}
        opacity={v.opacity}
        onHover={handleHover}
        onClick={handleClick}
      />
    )
  }

  return (
    <>
      <Pane name="bgp-lines" style={{ zIndex: 455 }}>
        {placedWithLatLng.map(({ item, originLatLng, tipLatLng }) => {
          const { stub } = item
          const selected = stub.id === selectedStubId
          const focused = !selected && stub.id === focusedStubId
          const externalMatch = isExternalMatch(stub)
          const highlight = bgpCrossPopHighlight(hoveredStub, stub)
          const externalDimmed =
            hasExternalHighlight && !externalMatch && !selected && !focused && highlight !== 'highlighted'
          const dimmed = highlight === 'dimmed' || externalDimmed
          const isDown = isBgpStubDown(stub)
          const isScrub = !isDown && stub.scrubActive
          const hasErrors = !isDown && !stub.scrubActive && stubHasCriticalError(stub)
          const v = bgpStubVisual(stub, {
            selected,
            dimmed,
            highlighted: highlight === 'highlighted' || focused || externalMatch,
          })
          const lineClass = dimmed
            ? undefined
            : isDown
              ? 'link-down-blink-line'
              : isScrub
                ? 'bgp-scrub-pulse-line'
                : hasErrors
                  ? 'link-error-pulse-line'
                  : undefined
          return (
            <Fragment key={`bgp-line-${stub.id}`}>
              {isDown && !dimmed && (
                <Polyline
                  positions={[originLatLng, tipLatLng]}
                  interactive={false}
                  className="link-down-blink-halo"
                  pathOptions={{
                    color: '#dc2626',
                    weight: 13,
                    opacity: 0.65,
                    lineCap: 'round',
                  }}
                />
              )}
              {(isScrub || hasErrors) && !dimmed && (
                <Polyline
                  positions={[originLatLng, tipLatLng]}
                  interactive={false}
                  className="link-error-pulse-halo"
                  pathOptions={{
                    color: '#f97316',
                    weight: 11,
                    opacity: 0.45,
                    lineCap: 'round',
                  }}
                />
              )}
              <Polyline
                positions={[originLatLng, tipLatLng]}
                interactive={false}
                className={lineClass}
                pathOptions={{
                  color: v.lineColor,
                  weight: v.lineWeight,
                  dashArray: v.dashArray,
                  opacity: v.opacity,
                  lineCap: 'round',
                }}
              />
            </Fragment>
          )
        })}
      </Pane>
      <Pane name="bgp-pills" style={{ zIndex: 655 }}>
        {normalPills.map(renderMarker)}
      </Pane>
      <Pane name="bgp-alert" style={{ zIndex: 665 }}>
        {alertPills.map(renderMarker)}
      </Pane>
    </>
  )
}
