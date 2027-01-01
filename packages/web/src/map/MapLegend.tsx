import { useMemo } from 'react'
import { FLAPPING_THRESHOLD, type ReliabilityWindow } from '@net3d/shared'
import type { ArcLine } from './arcLines'
import { HEALTH_DASH_ARRAY, sourceStrokes, sourceStyles, type StrokeKind } from './routeCoverage'
import { theme } from '../theme'
import { markerColorsForRole } from './markerColors'
import { useAppStore } from '../store/useAppStore'
import { SITES_MENU_WIDTH } from '../components/SitesMenu'
import { UtilLegend } from '../components/UtilLegend'
import { ReliabilityLegend } from '../components/ReliabilityLegend'

const box: React.CSSProperties = {
  position: 'absolute',
  bottom: 18,
  left: 12,
  zIndex: 500,
  background: theme.hud.background,
  border: `1px solid ${theme.hud.border}`,
  borderRadius: 8,
  boxShadow: theme.hud.shadow,
  padding: '8px 10px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
  color: theme.text.primary,
  pointerEvents: 'none',
}

const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '2px 0' }

function Dot({ role }: { role: 'compute' | 'pop' | null }) {
  const c = markerColorsForRole(role)
  return (
    <span
      style={{
        width: 12,
        height: 12,
        borderRadius: '50%',
        background: c.fill,
        border: `2px solid ${c.color}`,
        display: 'inline-block',
        flexShrink: 0,
      }}
    />
  )
}

const sourceKinds = Object.keys(sourceStyles) as StrokeKind[]

export function SourceSwatch({ kind }: { kind: StrokeKind }) {
  const { dashArray, lineCap } = sourceStyles[kind]
  return (
    <svg viewBox="0 0 42 10" width={42} height={10} aria-hidden="true" style={{ flexShrink: 0 }}>
      <line x1={2} y1={5} x2={40} y2={5} stroke={theme.text.secondary} strokeWidth={3}
        strokeLinecap={lineCap} strokeDasharray={dashArray} />
    </svg>
  )
}

/** Static key for the world-map markers and inter-DC links. */
export function MapLegend({
  live,
  logical = false,
  physical = false,
  lines,
  logicalPods = false,
  bgp = false,
  hasAlerts,
  reliabilityShown = false,
  reliabilityWindow = '7d',
  mobile = false,
}: {
  live: boolean
  /** Whether adjacency layers are available, in either map mode. */
  logical?: boolean
  physical?: boolean
  lines?: readonly ArcLine[]
  /** True when regional-zoom router pods are visible in Logical map mode. */
  logicalPods?: boolean
  bgp?: boolean
  /** True when telemetry health/alerts are active even if bandwidth heat colors are hidden. */
  hasAlerts?: boolean
  /** True when the Link Reliability lens is active on the World Map. */
  reliabilityShown?: boolean
  /** Active reliability rolling window ('24h' | '7d' | '30d'). */
  reliabilityWindow?: ReliabilityWindow
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}) {
  const alertsActive = hasAlerts ?? live
  const kinds = useMemo(() => {
    if (!physical) return []
    if (!lines) return sourceKinds
    const seen = new Set<StrokeKind>()
    for (const l of lines) {
      if (l.coverage) for (const s of sourceStrokes(l, false)) seen.add(s.kind)
    }
    return sourceKinds.filter(k => seen.has(k))
  }, [physical, lines])
  const showSources = kinds.length > 0
  const dashMeaning = [logical && 'partial adjacency', reliabilityShown && `≥${FLAPPING_THRESHOLD} flaps`]
    .filter(Boolean).join(' or ')
  // Clear the sites menu when it's open (the collapsed ☰ only occupies the top-left).
  const sitesMenuOpen = useAppStore((s) => s.sitesMenuOpen)
  const left = sitesMenuOpen ? SITES_MENU_WIDTH + 12 : 12
  const physicalBox: React.CSSProperties = {
    boxSizing: 'border-box',
    maxWidth: `calc(100% - ${left + 12}px)`,
    overflowWrap: 'anywhere',
  }
  return (
    <div
      className={showSources && !mobile ? 'physical-map-key' : undefined}
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px 14px',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 12,
              color: theme.text.primary,
              overflowWrap: 'anywhere',
            }
          : { ...box, left, ...(showSources && physicalBox) }
      }
    >
      {showSources && (
        <div style={{ borderBottom: `1px solid ${theme.hud.border}`, paddingBottom: 5, marginBottom: 5 }}>
          <style>{`
            @media (max-width: 640px), (max-height: 640px) {
              .physical-map-key {
                padding: 6px !important;
                max-height: 32vh;
                font-size: 11px !important;
                overflow-y: auto;
                pointer-events: auto !important;
              }
              .physical-map-key svg { max-width: 32px; }
              .physical-map-key > div, .physical-map-key > div > div { gap: 4px !important; }
            }
            @media (max-width: 370px) {
              .physical-map-key > div > div { flex-wrap: wrap; }
            }
          `}</style>
          {kinds.map(kind => (
            <div key={kind} style={row}>
              <SourceSwatch kind={kind} />
              <span>{sourceStyles[kind].label}</span>
            </div>
          ))}
          {(logical || reliabilityShown) && (
            <div style={{ ...row, fontSize: 11, color: theme.text.secondary }}>
              <svg viewBox="0 0 42 12" width={42} height={12} aria-hidden="true" style={{ flexShrink: 0 }}>
                <line x1={2} y1={6} x2={40} y2={6} stroke={theme.text.secondary} strokeWidth={10} strokeDasharray={HEALTH_DASH_ARRAY} />
                <line x1={2} y1={6} x2={40} y2={6} stroke={theme.map.background} strokeWidth={6} />
                <line x1={2} y1={6} x2={40} y2={6} stroke={theme.text.secondary} strokeWidth={3} />
              </svg>
              <span>Outer dashes · {dashMeaning}</span>
            </div>
          )}
          {logical && (!lines || lines.some(l => !l.coverage && (l.dashed || reliabilityShown))) && (
            <div style={{ ...row, fontSize: 11 }}>Topology only · center dashes show {dashMeaning}</div>
          )}
        </div>
      )}
      <div style={row}>
        <Dot role="compute" />
        <span>Compute</span>
      </div>
      <div style={row}>
        <Dot role="pop" />
        <span>PoP</span>
      </div>
      <div style={row}>
        <Dot role={null} />
        <span>Other</span>
      </div>
      <div style={{ ...row, marginTop: 2 }}>
        <span
          style={{ width: 14, height: 3, background: theme.map.circuit, display: 'inline-block', flexShrink: 0 }}
        />
        <span style={{ color: theme.text.secondary }}>DC link{live && !reliabilityShown ? ' · no live data' : ''}</span>
      </div>
      {live && !reliabilityShown && (
        <div style={{ ...row, color: theme.text.secondary }}>
          <span style={{ width: 14, flexShrink: 0, textAlign: 'center', fontSize: 10 }}>▸◂</span>
          <span>each half: traffic leaving its site</span>
        </div>
      )}
      {reliabilityShown ? (
        <div style={{ marginTop: 8 }}>
          <ReliabilityLegend window={reliabilityWindow} physical={showSources} />
        </div>
      ) : live ? (
        <div style={{ marginTop: 8 }}>
          <UtilLegend />
        </div>
      ) : null}
      {(live || logical || alertsActive || reliabilityShown) && (
        <div style={{ ...row, marginTop: 4 }}>
          <span
            style={{
              width: 14,
              height: 4,
              borderRadius: 2,
              background: '#dc2626',
              boxShadow: '0 0 0 2px rgba(220, 38, 38, 0.55)',
              display: 'inline-block',
              flexShrink: 0,
            }}
          />
          <span style={{ color: '#b91c1c', fontWeight: 700 }}>Line / adjacency down</span>
        </div>
      )}
      {alertsActive && (
        <div style={{ ...row, marginTop: 4 }}>
          <span
            style={{
              width: 14,
              height: 4,
              borderRadius: 2,
              background: theme.alert.error,
              boxShadow: '0 0 0 2px rgba(249, 115, 22, 0.35)',
              display: 'inline-block',
              flexShrink: 0,
            }}
          />
          <span style={{ color: theme.alert.errorDark, fontWeight: 600 }}>Errors / BFD / optic alert</span>
        </div>
      )}
      {logical && !showSources && !reliabilityShown && (
        <div style={{ ...row, marginTop: 2 }}>
          {/* SVG dashed line swatch — looks like the actual dashed arc (W14) */}
          <svg width={14} height={6} style={{ flexShrink: 0, display: 'inline-block' }}>
            <line x1={0} y1={3} x2={14} y2={3} stroke={theme.map.circuit} strokeWidth={2} strokeDasharray="4 3" />
          </svg>
          <span style={{ color: theme.text.secondary }}>dashed = adjacency down</span>
        </div>
      )}
      {logicalPods && (
        <div style={{ ...row, marginTop: 2 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, width: 18, justifyContent: 'center', flexShrink: 0 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: '#0f172a',
                border: '1px solid #ffffff',
                boxShadow: '0 0 0 1px rgba(15,23,42,0.2)',
                display: 'inline-block',
              }}
            />
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: '#0e7490',
                border: '1px solid #ffffff',
                boxShadow: '0 0 0 1px rgba(15,23,42,0.2)',
                display: 'inline-block',
              }}
            />
          </span>
          <span style={{ color: theme.text.secondary }}>Router node (core / edge)</span>
        </div>
      )}
      {bgp && (
        <div style={{ borderTop: `1px solid ${theme.hud.border}`, marginTop: 6, paddingTop: 6 }}>
          <div style={row}>
            <span style={{ width: 14, height: 3, background: '#7c3aed', display: 'inline-block', flexShrink: 0 }} />
            <span style={{ color: theme.text.secondary }}>Transit</span>
          </div>
          <div style={row}>
            <svg width={14} height={6} style={{ flexShrink: 0, display: 'inline-block' }}>
              <line x1={0} y1={3} x2={14} y2={3} stroke="#0d9488" strokeWidth={2} strokeDasharray="4 3" />
            </svg>
            <span style={{ color: theme.text.secondary }}>IXP peering</span>
          </div>
          <div style={row}>
            <span style={{ width: 14, height: 2.5, background: '#d97706', display: 'inline-block', flexShrink: 0 }} />
            <span style={{ color: theme.text.secondary }}>Private peering (PNI)</span>
          </div>
          <div style={row}>
            <svg width={14} height={6} style={{ flexShrink: 0, display: 'inline-block' }}>
              <line x1={0} y1={3} x2={14} y2={3} stroke={theme.alert.error} strokeWidth={2.5} strokeDasharray="3 2" />
            </svg>
            <span style={{ color: theme.text.secondary }}>DDoS scrub (orange = active)</span>
          </div>
        </div>
      )}
    </div>
  )
}
