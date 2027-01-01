import { useMemo, useState } from 'react'
import type { LogicalLayer, SiteFabricIndex } from '@net3d/shared'
import { useAppStore, type ViewLevel, type ViewMode } from '../store/useAppStore'
import { hasSiteFabricIndexData, isDatacenterFabricIndex } from '../hooks/useSiteFabricIndex'
import {
  availableFabricProtocols,
  countSiteFabricFaultDevices,
  evaluateFabricHighlight,
  formatFabricFilterLabel,
  formatSwitchCount,
  isSameFabricFilter,
  searchFabricOptions,
  type FabricHighlightFilter,
  type FabricProtocol,
} from '../lib/fabricHighlight'
import type { FabricPlane, FabricViewMode, SwimlaneLayer } from '../lib/fabricPlane'
import { theme } from '../theme'
import { LAYER_ORDER } from '../lib/logicalView'
import { panelStyle, sectionLabel, optionRow, check, divider } from '../lib/logicalLayoutConstants'
import { UtilLegend } from './UtilLegend'

const PROTOCOL_LABELS: Record<FabricProtocol, string> = {
  evpn: 'EVPN',
  vxlan: 'VXLAN',
  bgp: 'BGP',
  ospf: 'OSPF',
}

const FABRIC_VIEW_MODES: { mode: FabricViewMode; label: string }[] = [
  { mode: 'board', label: 'Board' },
  { mode: 'split', label: 'Split Clos' },
  { mode: 'matrix', label: 'VRF Matrix' },
  { mode: 'swimlanes', label: 'Swimlanes' },
]
const FABRIC_PLANES: { plane: FabricPlane; label: string }[] = [
  { plane: 'underlay', label: 'Underlay' },
  { plane: 'evpn', label: 'EVPN' },
  { plane: 'bgp', label: 'BGP' },
]
const SWIMLANE_TOGGLES: { layer: SwimlaneLayer; label: string }[] = [
  { layer: 'isis', label: 'IS-IS' },
  { layer: 'ospf', label: 'OSPF' },
  { layer: 'evpnBgp', label: 'BGP EVPN' },
  { layer: 'borderBgp', label: 'Border BGP' },
  { layer: 'vxlan', label: 'VXLAN' },
]

function fabricPill(active: boolean, color: string = theme.hud.accent): React.CSSProperties {
  return {
    padding: '2px 7px',
    borderRadius: 4,
    border: `1px solid ${active ? color : theme.hud.border}`,
    background: active ? color : 'transparent',
    color: active ? '#ffffff' : theme.text.primary,
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 11,
  }
}

interface FabricHighlightSectionProps {
  fabricIndex: SiteFabricIndex
  activeFilter: FabricHighlightFilter
  onChange: (filter: FabricHighlightFilter) => void
  initialOpen: boolean
}

function FabricHighlightSection({
  fabricIndex,
  activeFilter,
  onChange,
  initialOpen,
}: FabricHighlightSectionProps) {
  const [open, setOpen] = useState(initialOpen)
  const [query, setQuery] = useState('')

  const faultCount = useMemo(() => countSiteFabricFaultDevices(fabricIndex), [fabricIndex])
  const protocols = useMemo(() => availableFabricProtocols(fabricIndex), [fabricIndex])
  const searchResults = useMemo(
    () => (open && query.trim() ? searchFabricOptions(fabricIndex, query, 8) : []),
    [open, fabricIndex, query],
  )
  const activeSummary = useMemo(() => {
    if (!activeFilter) return null
    return {
      label: formatFabricFilterLabel(activeFilter),
      evalResult: evaluateFabricHighlight(activeFilter, fabricIndex, null),
    }
  }, [activeFilter, fabricIndex])

  const faultsFilter: FabricHighlightFilter = { kind: 'faults' }
  const faultsActive = isSameFabricFilter(activeFilter, faultsFilter)

  return (
    <>
      <div style={divider} />
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{
          ...optionRow,
          padding: '2px 0',
          fontWeight: 600,
          color: theme.text.primary,
        }}
      >
        <span style={{ flex: 1 }}>Fabric Highlight</span>
        {faultCount > 0 && (
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: '1px 5px',
              borderRadius: 4,
              background: theme.alert.downBg,
              color: theme.alert.downDark,
              border: `1px solid ${theme.alert.downBorder}`,
            }}
          >
            {faultCount}
          </span>
        )}
        <span style={{ fontSize: 11, color: theme.text.muted }}>{open ? '▾' : '▸'}</span>
      </button>

      {open && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            type="search"
            className="net3d-mobile-input"
            aria-label="Search VRF, VNI, VLAN, or ESI"
            placeholder="VRF, VNI, VLAN, ESI…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '4px 6px',
              borderRadius: 4,
              border: `1px solid ${theme.hud.border}`,
              background: '#ffffff',
              color: theme.text.primary,
              fontFamily: 'inherit',
              fontSize: 11,
            }}
          />

          {query.trim().length > 0 && (
            <div
              style={{
                maxHeight: 150,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                border: `1px solid ${theme.hud.border}`,
                borderRadius: 4,
                padding: 4,
                background: '#f8fafc',
              }}
            >
              {searchResults.length === 0 ? (
                <div style={{ fontSize: 11, color: theme.text.muted, padding: '2px 4px' }}>No matching fabric items</div>
              ) : (
                searchResults.map((opt) => {
                  const active = isSameFabricFilter(activeFilter, opt.filter)
                  return (
                    <button
                      key={`${opt.filter.kind}:${'value' in opt.filter ? String(opt.filter.value) : ''}`}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        onChange(active ? null : opt.filter)
                        setQuery('')
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: 1,
                        width: '100%',
                        padding: '3px 5px',
                        borderRadius: 4,
                        border: `1px solid ${active ? theme.hud.accent : 'transparent'}`,
                        background: active ? '#e0f2fe' : '#ffffff',
                        color: theme.text.primary,
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontFamily: 'inherit',
                        fontSize: 11,
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%', fontWeight: 600 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                          {opt.label}
                        </span>
                        {opt.hasFault && <span style={{ color: theme.alert.down, fontSize: 10 }}>!</span>}
                      </span>
                      <span style={{ fontSize: 10, color: theme.text.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}>
                        {opt.meta}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            <button
              type="button"
              aria-pressed={faultsActive}
              onClick={() => onChange(faultsActive ? null : faultsFilter)}
              style={{
                padding: '2px 6px',
                borderRadius: 4,
                border: `1px solid ${faultsActive ? theme.alert.down : faultCount > 0 ? theme.alert.downBorder : theme.hud.border}`,
                background: faultsActive ? theme.alert.down : faultCount > 0 ? theme.alert.downBg : 'transparent',
                color: faultsActive ? '#ffffff' : faultCount > 0 ? theme.alert.downDark : theme.text.primary,
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 11,
                fontWeight: faultCount > 0 || faultsActive ? 600 : 400,
              }}
            >
              {faultCount > 0 ? `Faults (${faultCount})` : 'Faults'}
            </button>
            {protocols.map((proto) => {
              const filter: FabricHighlightFilter = { kind: 'protocol', value: proto }
              const active = isSameFabricFilter(activeFilter, filter)
              return (
                <button
                  key={proto}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange(active ? null : filter)}
                  style={{
                    padding: '2px 6px',
                    borderRadius: 4,
                    border: `1px solid ${active ? theme.hud.accent : theme.hud.border}`,
                    background: active ? theme.hud.accent : 'transparent',
                    color: active ? '#ffffff' : theme.text.primary,
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: 11,
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {PROTOCOL_LABELS[proto]}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {activeSummary && (
        <div
          title={activeSummary.evalResult.summary}
          style={{
            marginTop: 6,
            padding: '4px 6px',
            borderRadius: 4,
            background: '#f0f9ff',
            border: `1px solid ${theme.hud.accent}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            fontSize: 11,
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                fontWeight: 600,
                color: theme.hud.accentText,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {activeSummary.label}
            </div>
            <div style={{ fontSize: 10, color: theme.text.secondary }}>
              {formatSwitchCount(activeSummary.evalResult.matchedDevices.size)}
            </div>
          </div>
          <button
            type="button"
            aria-label="Clear fabric highlight"
            onClick={() => onChange(null)}
            style={{
              flexShrink: 0,
              padding: '2px 5px',
              borderRadius: 4,
              border: `1px solid ${theme.hud.border}`,
              background: '#ffffff',
              color: theme.text.primary,
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: 10,
            }}
          >
            ✕ Clear
          </button>
        </div>
      )}
    </>
  )
}

// -----------------------------------------------------------------------------
// Layer display labels
// -----------------------------------------------------------------------------

export const LAYER_LABELS: Record<LogicalLayer, string> = {
  physical: 'Physical',
  isis: 'IS-IS',
  ospf: 'OSPF',
  sr: 'SR',
}

// -----------------------------------------------------------------------------
// ViewModeSwitch
// -----------------------------------------------------------------------------

/** The Physical | Logical buttons, shared by the site switch and the map toolbar. */
export function ViewModeButtons({
  viewMode,
  onSwitch,
  compact = false,
}: {
  viewMode: ViewMode
  onSwitch: (mode: ViewMode) => void
  compact?: boolean
}) {
  return (
    <>
      {(['physical', 'logical'] as const).map((mode) => {
        const active = viewMode === mode
        return (
          <button
            key={mode}
            onClick={() => onSwitch(mode)}
            aria-pressed={active}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              padding: compact ? '3px 7px' : '5px 10px',
              borderRadius: 6,
              border: 'none',
              cursor: 'pointer',
              background: active ? theme.hud.accent : 'transparent',
              color: active ? '#ffffff' : theme.text.primary,
              fontFamily: 'inherit',
              fontSize: 'inherit',
            }}
          >
            {mode.charAt(0).toUpperCase() + mode.slice(1)}
          </button>
        )
      })}
    </>
  )
}

interface ViewModeSwitchProps {
  available: boolean
  viewMode: ViewMode
  level: ViewLevel
  leftOffset: number
  /** Extra vertical offset when UserMenu sits above the top-left HUD stack. */
  topOffset?: number
  inEditMode: boolean
  onSwitch: (mode: ViewMode) => void
  onMouseEnter: () => void
}

/**
 * Physical | Logical segmented switch (top-left HUD).
 * Hidden when: unavailable, at rack level, or in edit mode.
 */
export function ViewModeSwitch({
  available,
  viewMode,
  level,
  leftOffset,
  topOffset = 0,
  inEditMode,
  onSwitch,
  onMouseEnter,
}: ViewModeSwitchProps) {
  // Hidden when unavailable, at rack level, or in edit mode
  if (!available || level === 'rack' || inEditMode) return null

  const top = (level === 'map' ? 56 : 96) + topOffset

  return (
    <div
      role="group"
      aria-label="view mode"
      onMouseEnter={onMouseEnter}
      style={{
        position: 'absolute',
        top,
        left: leftOffset,
        zIndex: 20,
        display: 'flex',
        gap: 2,
        padding: 3,
        background: theme.hud.background,
        border: `1px solid ${theme.hud.border}`,
        borderRadius: 8,
        boxShadow: theme.hud.shadow,
        fontFamily: 'ui-monospace, monospace',
        fontSize: 13,
      }}
    >
      <ViewModeButtons viewMode={viewMode} onSwitch={onSwitch} />
    </div>
  )
}

// -----------------------------------------------------------------------------
// LogicalLayers
// -----------------------------------------------------------------------------

export interface LogicalLayersProps {
  level: ViewLevel
  /** Layers present in the data; only these appear as checkboxes. */
  layers: LogicalLayer[]
  /** Layers (and 'end') currently hidden. */
  hidden: Set<LogicalLayer | 'end'>
  onToggle: (layer: LogicalLayer | 'end') => void
  /** Whether live telemetry data exists (shows UtilLegend). */
  hasLive: boolean
  /** Whether the topology query is in error state. */
  isError: boolean
  /** Site level: IP-redacted fabric overlay/underlay index. */
  fabricIndex?: SiteFabricIndex | null
  /** Optional controlled override for fabricHighlight (falls back to leaf Zustand selector). */
  fabricHighlight?: FabricHighlightFilter
  /** Optional controlled setter for fabricHighlight (falls back to leaf Zustand selector). */
  onFabricHighlight?: (filter: FabricHighlightFilter) => void
  /** Optional controlled overrides for the fabric layout state (fall back to leaf Zustand selectors). */
  fabricViewMode?: FabricViewMode
  fabricPlane?: FabricPlane
  hideNonFabricRacks?: boolean
  /** Racks the Board view currently hides (supplied by the workspace). */
  hiddenNonFabricCount?: number
  swimlaneLayers?: ReadonlySet<SwimlaneLayer>
  /** Initial open state for the collapsible Fabric Highlight section (default true). */
  initialFabricOpen?: boolean
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}

/**
 * Logical-view layers panel (right side).
 * Site level: top 16, right 16. The map's controls live in MapViewBar.
 */
export function LogicalLayers({
  level,
  layers,
  hidden,
  onToggle,
  hasLive,
  isError,
  fabricIndex,
  fabricHighlight: fabricHighlightProp,
  onFabricHighlight,
  initialFabricOpen = true,
  fabricViewMode: fabricViewModeProp,
  fabricPlane: fabricPlaneProp,
  hideNonFabricRacks: hideNonFabricRacksProp,
  hiddenNonFabricCount = 0,
  swimlaneLayers: swimlaneLayersProp,
  mobile = false,
}: LogicalLayersProps) {
  const storeFabricHighlight = useAppStore((s) => s.fabricHighlight)
  const setStoreFabricHighlight = useAppStore((s) => s.setFabricHighlight)
  const activeFabricHighlight = fabricHighlightProp !== undefined ? fabricHighlightProp : storeFabricHighlight
  const setFabricHighlight = onFabricHighlight ?? setStoreFabricHighlight

  const storeFabricViewMode = useAppStore((s) => s.fabricViewMode)
  const setFabricViewMode = useAppStore((s) => s.setFabricViewMode)
  const storeFabricPlane = useAppStore((s) => s.fabricPlane)
  const setFabricPlane = useAppStore((s) => s.setFabricPlane)
  const storeHideNonFabric = useAppStore((s) => s.hideNonFabricRacks)
  const toggleHideNonFabricRacks = useAppStore((s) => s.toggleHideNonFabricRacks)
  const storeSwimlaneLayers = useAppStore((s) => s.swimlaneLayers)
  const toggleSwimlaneLayer = useAppStore((s) => s.toggleSwimlaneLayer)
  const fabricViewMode = fabricViewModeProp ?? storeFabricViewMode
  const fabricPlane = fabricPlaneProp ?? storeFabricPlane
  const hideNonFabricRacks = hideNonFabricRacksProp ?? storeHideNonFabric
  const swimlaneLayers = swimlaneLayersProp ?? storeSwimlaneLayers

  const showFabricSection = level === 'site' && hasSiteFabricIndexData(fabricIndex)
  // The layout switcher only on a datacenter fabric: a WAN PoP keeps the highlight section alone
  const showFabricLayout = showFabricSection && isDatacenterFabricIndex(fabricIndex)

  // "no routing data yet" line when layers is empty and no error
  const noTopology = layers.length === 0 && !isError

  return (
    <div
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px 14px',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 13,
              color: theme.text.primary,
            }
          : { ...panelStyle, top: 16, right: 16 }
      }
    >
      <div style={sectionLabel}>Layers</div>
      {LAYER_ORDER.filter((l) => layers.includes(l)).map((layer) => {
        const on = !hidden.has(layer)
        return (
          <button key={layer} onClick={() => onToggle(layer)} style={optionRow}>
            <span style={check(on)} />
            <span style={{ flex: 1, color: theme.text.primary }}>{LAYER_LABELS[layer]}</span>
          </button>
        )
      })}

      {/* End devices row: only at site level */}
      {level !== 'map' && (
        <>
          <div style={divider} />
          <button onClick={() => onToggle('end')} style={optionRow}>
            <span style={check(!hidden.has('end'))} />
            <span style={{ flex: 1, color: theme.text.primary }}>End devices</span>
          </button>
        </>
      )}

      {showFabricLayout && (
        <>
          <div style={divider} />
          <div style={sectionLabel}>Fabric Layout</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
            {FABRIC_VIEW_MODES.map(({ mode, label }) => (
              <button
                key={mode}
                type="button"
                aria-pressed={fabricViewMode === mode}
                onClick={() => setFabricViewMode(mode)}
                style={fabricPill(fabricViewMode === mode)}
              >
                {label}
              </button>
            ))}
          </div>
          {fabricViewMode === 'board' && (
            <div style={{ marginTop: 6 }}>
              <div style={{ display: 'flex', gap: 4 }}>
                {FABRIC_PLANES.map(({ plane, label }) => (
                  <button
                    key={plane}
                    type="button"
                    aria-pressed={fabricPlane === plane}
                    onClick={() => setFabricPlane(plane)}
                    style={fabricPill(fabricPlane === plane)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" onClick={toggleHideNonFabricRacks} aria-pressed={hideNonFabricRacks} style={optionRow}>
                <span style={check(hideNonFabricRacks)} />
                <span style={{ flex: 1, color: theme.text.primary }}>
                  Hide non-fabric racks
                  {hideNonFabricRacks && hiddenNonFabricCount > 0 ? ` (${hiddenNonFabricCount} hidden)` : ''}
                </span>
              </button>
            </div>
          )}
          {fabricViewMode === 'swimlanes' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
              {SWIMLANE_TOGGLES.map(({ layer, label }) => {
                const on = swimlaneLayers.has(layer)
                return (
                  <button
                    key={layer}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleSwimlaneLayer(layer)}
                    style={fabricPill(on, theme.swimlane[layer])}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}
        </>
      )}

      {showFabricSection && fabricIndex && (
        <FabricHighlightSection
          fabricIndex={fabricIndex}
          activeFilter={activeFabricHighlight}
          onChange={setFabricHighlight}
          initialOpen={initialFabricOpen}
        />
      )}

      {hasLive && level !== 'map' && (
        <div style={{ marginTop: 8 }}>
          <UtilLegend />
          <div style={{ marginTop: 4, color: theme.text.muted, fontSize: 11 }}>
            green = no live data
          </div>
          <div style={{ color: theme.text.muted, fontSize: 11 }}>
            cell = one spine link · ↑↓ = the switch's total over its spine links
          </div>
          <div style={{ color: theme.text.muted, fontSize: 11 }}>
            hover a switch for each link · hover a spine for its share
          </div>
        </div>
      )}

      {level !== 'map' && (
        <div style={{ marginTop: 8, color: theme.text.muted, fontSize: 11 }}>
          ■ link known · □ = adjacency down
        </div>
      )}

      {noTopology && (
        <div style={{ marginTop: 8, color: theme.text.muted, fontSize: 11 }}>
          no routing data yet
        </div>
      )}

      {isError && (
        <div style={{ marginTop: 8, color: theme.text.muted, fontSize: 11 }}>
          collector unreachable
        </div>
      )}
    </div>
  )
}
