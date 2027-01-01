import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { RELIABILITY_WINDOWS, type BgpCategory, type LogicalLayer, type ReliabilityWindow } from '@net3d/shared'
import type { ViewMode } from '../store/useAppStore'
import { LINK_MODES, type LinkMode } from '../lib/linkMode'
import { LAYER_ORDER } from '../lib/logicalView'
import { check, divider, optionRow, sectionLabel } from '../lib/logicalLayoutConstants'
import { theme } from '../theme'
import { LAYER_LABELS, ViewModeButtons } from './LogicalControls'

const MAP_VIEW_BAR_TOP = 56
const MAP_VIEW_BAR_RIGHT_SEARCH = 262
const MAP_VIEW_BAR_RIGHT_ALARMS = 352
const MAP_VIEW_BAR_RIGHT_BGP = 392
const MAP_VIEW_BAR_RIGHT_DRAWER = 466

/**
 * Horizontal right-edge clearance so MapViewBar wraps before colliding with whichever
 * right-side map overlay is currently open (detail drawer > External Traffic > Alarms > SiteSearch).
 */
export function resolveMapViewBarRightOffset(opts: {
  drawerOpen: boolean
  showAlarmsPanel: boolean
  alarmsPanelOpen: boolean
  hasAlarms: boolean
  showBgpExternalPanel: boolean
  bgpExternalPanelOpen: boolean
}): number {
  if (opts.drawerOpen) return MAP_VIEW_BAR_RIGHT_DRAWER
  if (opts.showBgpExternalPanel && opts.bgpExternalPanelOpen) return MAP_VIEW_BAR_RIGHT_BGP
  if (opts.showAlarmsPanel && opts.alarmsPanelOpen && opts.hasAlarms) return MAP_VIEW_BAR_RIGHT_ALARMS
  return MAP_VIEW_BAR_RIGHT_SEARCH
}

const LAYERS_MENU_WIDTH = 210

/** Stacking tier: clears right docks (25) when closed and detail drawers (35) while its popover is open. */
export function mapViewBarZIndex(open: boolean): number {
  return open ? 36 : 26
}

/** Choose left or right popover alignment so the Layers menu avoids overlapping right-side map docks. */
export function resolveLayersMenuAlign(opts: {
  buttonLeft: number
  buttonRight?: number
  menuWidth: number
  viewportWidth: number
  rightOffset: number
  leftOffset: number
}): 'left' | 'right' {
  const rightBoundary = opts.viewportWidth - opts.rightOffset
  const overflowsRight = opts.buttonLeft + opts.menuWidth > rightBoundary
  const anchorRight = opts.buttonRight ?? opts.buttonLeft
  const hasRoomLeft = anchorRight - opts.menuWidth >= opts.leftOffset
  return overflowsRight && hasRoomLeft ? 'right' : 'left'
}

export interface MapViewBarProps {
  leftOffset: number
  topOffset: number
  rightOffset?: number
  viewSwitch: boolean
  viewMode: ViewMode
  onSwitchView: (mode: ViewMode) => void
  onViewHover: () => void
  telemetry: boolean
  linkMode: LinkMode
  onLinkMode: (mode: LinkMode) => void
  reliabilityWindow: ReliabilityWindow
  onReliabilityWindow: (w: ReliabilityWindow) => void
  layers: LogicalLayer[]
  hidden: Set<LogicalLayer | 'end'>
  onToggleLayer: (layer: LogicalLayer) => void
  hasBgp: boolean
  bgpVisible: boolean
  onToggleBgp: () => void
  hiddenBgpCategories: ReadonlySet<BgpCategory>
  onToggleBgpCategories: (cats: readonly BgpCategory[]) => void
  scrubActiveCount: number
  isError: boolean
  /** Auto-closes the Layers popover when a right-hand map inspector opens. */
  inspectorOpen?: boolean
}

type MenuProps = Pick<
  MapViewBarProps,
  | 'layers' | 'hidden' | 'onToggleLayer' | 'hasBgp' | 'bgpVisible' | 'onToggleBgp'
  | 'hiddenBgpCategories' | 'onToggleBgpCategories' | 'scrubActiveCount' | 'isError'
> & { align?: 'left' | 'right'; mobile?: boolean }

const LINK_LABELS: Record<LinkMode, { label: string; title: string }> = {
  traffic: { label: 'Traffic', title: 'Colour links by traffic and show their rates' },
  metric: { label: 'IS-IS metric', title: 'Show the IS-IS metric on each link' },
  reliability: { label: 'Reliability', title: 'Colour links by how often they were up over a window' },
  plain: { label: 'Plain', title: 'Show every link in one colour, with no live data' },
}

const sep: CSSProperties = { width: 1, alignSelf: 'stretch', background: theme.hud.border }

const pill = (active: boolean, size = 11.5): CSSProperties => ({
  padding: '3px 6px',
  borderRadius: 6,
  border: 'none',
  cursor: 'pointer',
  background: active ? theme.hud.accent : 'transparent',
  color: active ? '#ffffff' : theme.text.primary,
  fontFamily: 'inherit',
  fontSize: size,
  whiteSpace: 'nowrap',
})

const BGP_SUB_TOGGLES: { label: string; cats: readonly BgpCategory[]; color: string }[] = [
  { label: 'Transit', cats: ['transit'], color: '#7c3aed' },
  { label: 'Peering', cats: ['ixp', 'pni'], color: '#0d9488' },
  { label: 'Scrub', cats: ['scrub'], color: '#ea580c' },
]

/** Transit / Peering / Scrub pills under the BGP external row. */
function BgpSubPills({
  hidden,
  onToggle,
}: {
  hidden: ReadonlySet<BgpCategory>
  onToggle: (cats: readonly BgpCategory[]) => void
}) {
  return (
    <div style={{ display: 'flex', gap: 4, marginTop: 4, paddingLeft: 18, flexWrap: 'wrap' }}>
      {BGP_SUB_TOGGLES.map(({ label, cats, color }) => {
        const active = !cats.every((c) => hidden.has(c))
        return (
          <button
            key={label}
            type="button"
            onClick={() => onToggle(cats)}
            aria-pressed={active}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 6px',
              borderRadius: 4,
              border: `1px solid ${active ? color : theme.hud.border}`,
              background: active ? '#f8fafc' : 'transparent',
              color: active ? theme.text.primary : theme.text.muted,
              opacity: active ? 1 : 0.6,
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: 11,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: color,
                display: 'inline-block',
              }}
            />
            {label}
          </button>
        )
      })}
    </div>
  )
}

/** Popover body: layer families, then BGP external, plus the two status lines. */
export function MapLayersMenu({
  layers, hidden, onToggleLayer, hasBgp, bgpVisible, onToggleBgp,
  hiddenBgpCategories, onToggleBgpCategories, scrubActiveCount, isError,
  align = 'left',
  mobile = false,
}: MenuProps) {
  const note: CSSProperties = { marginTop: 8, color: theme.text.muted, fontSize: 11 }
  return (
    <div
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px 14px',
              fontSize: 13,
              fontFamily: 'ui-monospace, monospace',
            }
          : {
              position: 'absolute',
              top: 'calc(100% + 6px)',
              ...(align === 'right' ? { right: 0 } : { left: 0 }),
              width: LAYERS_MENU_WIDTH,
              boxSizing: 'border-box',
              padding: 10,
              fontSize: 13,
              background: theme.hud.background, border: `1px solid ${theme.hud.border}`,
              borderRadius: 8, boxShadow: theme.hud.shadow,
            }
      }
    >
      <div style={sectionLabel}>Draw links</div>
      {LAYER_ORDER.filter((l) => layers.includes(l)).map((layer) => (
        <button key={layer} onClick={() => onToggleLayer(layer)} style={optionRow}>
          <span style={check(!hidden.has(layer))} />
          <span style={{ flex: 1, color: theme.text.primary }}>{LAYER_LABELS[layer]}</span>
        </button>
      ))}
      {(hasBgp || scrubActiveCount > 0) && (
        <>
          <div style={divider} />
          <div style={sectionLabel}>Add to map</div>
          <button onClick={onToggleBgp} style={optionRow}>
            <span style={check(bgpVisible)} />
            <span style={{ flex: 1, color: theme.text.primary }}>BGP external</span>
          </button>
          {bgpVisible && <BgpSubPills hidden={hiddenBgpCategories} onToggle={onToggleBgpCategories} />}
        </>
      )}
      {layers.length === 0 && !isError && <div style={note}>no routing data yet</div>}
      {isError && <div style={note}>collector unreachable</div>}
    </div>
  )
}

export function MapViewBar(props: MapViewBarProps) {
  const {
    viewSwitch,
    telemetry,
    linkMode,
    layers,
    hidden,
    scrubActiveCount,
    rightOffset = MAP_VIEW_BAR_RIGHT_SEARCH,
    inspectorOpen = false,
  } = props
  const [open, setOpen] = useState(false)
  const [menuAlign, setMenuAlign] = useState<'left' | 'right'>('left')
  const ref = useRef<HTMLDivElement>(null)
  const layersTriggerRef = useRef<HTMLSpanElement>(null)
  const prevInspectorOpenRef = useRef(inspectorOpen)
  const visible = viewSwitch || telemetry

  // Auto-close the Layers popover whenever a right-hand inspector opens.
  useEffect(() => {
    if (!prevInspectorOpenRef.current && inspectorOpen) {
      setOpen(false)
    }
    prevInspectorOpenRef.current = inspectorOpen
  }, [inspectorOpen])

  const updateAlign = useCallback(() => {
    if (typeof window === 'undefined') return
    const rect = layersTriggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setMenuAlign(
      resolveLayersMenuAlign({
        buttonLeft: rect.left,
        buttonRight: rect.right,
        menuWidth: LAYERS_MENU_WIDTH,
        viewportWidth: window.innerWidth,
        rightOffset,
        leftOffset: props.leftOffset,
      }),
    )
  }, [rightOffset, props.leftOffset])

  // Re-evaluate popover alignment while open so it stays clear of right-hand docks on resize.
  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    updateAlign()
    window.addEventListener('resize', updateAlign)
    return () => window.removeEventListener('resize', updateAlign)
  }, [open, updateAlign])

  // Listeners exist only while the popover is open.
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!visible) return null

  const hiddenCount = layers.filter((l) => hidden.has(l)).length
  const layersLabel = hiddenCount > 0 ? `Layers (${hiddenCount} hidden)` : 'Layers'

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label="map view"
      style={{
        position: 'absolute',
        top: MAP_VIEW_BAR_TOP + props.topOffset,
        left: props.leftOffset,
        zIndex: mapViewBarZIndex(open),
        maxWidth: `calc(100% - ${props.leftOffset + rightOffset}px)`,
        boxSizing: 'border-box',
        padding: 3,
        background: theme.hud.background,
        border: `1px solid ${theme.hud.border}`,
        borderRadius: 8,
        boxShadow: theme.hud.shadow,
        fontFamily: 'ui-monospace, monospace',
        fontSize: 12,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
        {viewSwitch && (
          <div style={{ display: 'flex', gap: 2 }} onMouseEnter={props.onViewHover}>
            <ViewModeButtons viewMode={props.viewMode} onSwitch={props.onSwitchView} compact />
          </div>
        )}
        {viewSwitch && telemetry && <span style={sep} />}
        {telemetry && (
          <>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span style={{ color: theme.text.muted }}>Links:</span>
              <div role="group" aria-label="link display" style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                {LINK_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    title={LINK_LABELS[m].title}
                    onClick={() => props.onLinkMode(m)}
                    style={pill(linkMode === m)}
                    aria-pressed={linkMode === m}
                  >
                    {LINK_LABELS[m].label}
                  </button>
                ))}
              </div>
            </div>
            {linkMode === 'reliability' && (
              <div role="group" aria-label="Reliability window" style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                {RELIABILITY_WINDOWS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => props.onReliabilityWindow(w)}
                    style={pill(props.reliabilityWindow === w, 11)}
                    aria-pressed={props.reliabilityWindow === w}
                  >
                    {w}
                  </button>
                ))}
              </div>
            )}
            <span style={sep} />
          </>
        )}
        {telemetry && (
          <div
            role="group"
            aria-label="map tools"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'nowrap' }}
          >
            <span
              ref={layersTriggerRef}
              style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
            >
              <button
                type="button"
                title="Choose which link families and BGP sessions are drawn"
                onClick={() => {
                  if (!open) updateAlign()
                  setOpen((o) => !o)
                }}
                style={pill(open)}
                aria-expanded={open}
              >
                {layersLabel}
              </button>
              {scrubActiveCount > 0 && (
                <span
                  className="bgp-scrub-alert-badge"
                  style={{ fontSize: 9, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: '#ea580c', color: '#ffffff' }}
                >
                  SCRUB
                </span>
              )}
              {open && <MapLayersMenu {...props} align={menuAlign} />}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
