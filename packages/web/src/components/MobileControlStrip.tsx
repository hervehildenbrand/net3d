import { RELIABILITY_WINDOWS, type ReliabilityWindow } from '@net3d/shared'
import type { FabricViewMode } from '../lib/fabricPlane'
import { LINK_MODES, type LinkMode } from '../lib/linkMode'
import type { RackView, SiteLens, SiteView, ViewMode } from '../store/useAppStore'
import { theme } from '../theme'

export type MobileControlStripProps =
  | {
      mode: 'map'
      showViewSwitch: boolean
      viewMode: ViewMode
      onSetViewMode: (mode: ViewMode) => void
      telemetryAvailable: boolean
      linkMode: LinkMode
      onSetLinkMode: (mode: LinkMode) => void
      reliabilityWindow: ReliabilityWindow
      onSetReliabilityWindow: (w: ReliabilityWindow) => void
      showLayers: boolean
      layersOpen: boolean
      onToggleLayers: () => void
      scrubActiveCount?: number
      bgpVisible: boolean
      alarmsCount: number
      alarmsOpen: boolean
      onToggleAlarms: () => void
      externalOpen: boolean
      onToggleExternal: () => void
      legendOpen: boolean
      onToggleLegend: () => void
    }
  | {
      mode: 'site-physical'
      showViewSwitch: boolean
      viewMode: ViewMode
      onSetViewMode: (mode: ViewMode) => void
      siteView: SiteView
      onSetSiteView: (view: SiteView) => void
      siteLens: SiteLens
      onSetSiteLens: (lens: SiteLens) => void
      showThermal: boolean
      showPower: boolean
      overviewOpen: boolean
      onToggleOverview: () => void
      legendOpen: boolean
      onToggleLegend: () => void
    }
  | {
      mode: 'site-logical'
      showViewSwitch: boolean
      viewMode: ViewMode
      onSetViewMode: (mode: ViewMode) => void
      isFabricSite: boolean
      fabricViewMode: FabricViewMode
      onSetFabricViewMode: (mode: FabricViewMode) => void
      showLayers: boolean
      layersOpen: boolean
      onToggleLayers: () => void
    }
  | {
      mode: 'rack'
      rackView: RackView
      onSetRackView: (view: RackView) => void
      overviewOpen: boolean
      onToggleOverview: () => void
    }

const LINK_MODE_LABELS: Record<LinkMode, string> = {
  traffic: 'Traffic',
  metric: 'IS-IS',
  reliability: 'Reliability',
  plain: 'Plain',
}

const SITE_VIEWS: { id: SiteView; label: string }[] = [
  { id: 'iso', label: '3/4' },
  { id: 'top', label: 'Top' },
  { id: 'front', label: 'Front' },
  { id: 'side', label: 'Side' },
]

const RACK_VIEWS: { id: RackView; label: string }[] = [
  { id: 'iso', label: '3/4' },
  { id: 'front', label: 'Front' },
  { id: 'rear', label: 'Rear' },
  { id: 'left', label: 'Left' },
  { id: 'right', label: 'Right' },
]

const FABRIC_VIEWS: { id: FabricViewMode; label: string }[] = [
  { id: 'board', label: 'Board' },
  { id: 'split', label: 'Split Clos' },
  { id: 'matrix', label: 'VRF Matrix' },
  { id: 'swimlanes', label: 'Swimlanes' },
]

function pillStyle(active: boolean, tone?: 'alert'): React.CSSProperties {
  if (tone === 'alert' && !active) {
    return {
      flexShrink: 0,
      height: 34,
      padding: '0 10px',
      borderRadius: 999,
      border: `1px solid ${theme.alert.errorBorder}`,
      background: theme.alert.errorBg,
      color: theme.alert.errorDark,
      fontFamily: 'ui-monospace, monospace',
      fontSize: 12,
      fontWeight: 700,
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      whiteSpace: 'nowrap',
      cursor: 'pointer',
    }
  }
  return {
    flexShrink: 0,
    height: 34,
    padding: '0 10px',
    borderRadius: 999,
    border: `1px solid ${active ? theme.hud.accent : theme.hud.border}`,
    background: active ? '#e0f2fe' : '#ffffff',
    color: active ? theme.hud.accentText : theme.text.primary,
    fontFamily: 'ui-monospace, monospace',
    fontSize: 12,
    fontWeight: active ? 700 : 500,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  }
}

const dividerStyle: React.CSSProperties = {
  flexShrink: 0,
  width: 1,
  height: 20,
  background: '#cbd5e1',
  margin: '0 2px',
}

function ViewModePills({
  viewMode,
  onSetViewMode,
}: {
  viewMode: ViewMode
  onSetViewMode: (mode: ViewMode) => void
}) {
  return (
    <>
      <button
        type="button"
        aria-pressed={viewMode === 'physical'}
        onClick={() => onSetViewMode('physical')}
        style={pillStyle(viewMode === 'physical')}
      >
        Physical
      </button>
      <button
        type="button"
        aria-pressed={viewMode === 'logical'}
        onClick={() => onSetViewMode('logical')}
        style={pillStyle(viewMode === 'logical')}
      >
        Logical
      </button>
      <span aria-hidden="true" style={dividerStyle} />
    </>
  )
}

export function MobileControlStrip(props: MobileControlStripProps) {
  return (
    <div
      role="toolbar"
      aria-label="View controls"
      className="net3d-scroll-strip"
      style={{
        position: 'absolute',
        top: 'calc(48px + env(safe-area-inset-top, 0px))',
        left: 0,
        right: 0,
        height: 44,
        zIndex: 28,
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        overflowX: 'auto',
        padding: '0 10px',
        boxSizing: 'border-box',
        background: 'rgba(255, 255, 255, 0.92)',
        borderBottom: '1px solid #e2e8f0',
      }}
    >
      {props.mode === 'map' && (
        <>
          {props.showViewSwitch && (
            <ViewModePills viewMode={props.viewMode} onSetViewMode={props.onSetViewMode} />
          )}

          {props.telemetryAvailable && (
            <>
              {LINK_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={props.linkMode === m}
                  onClick={() => props.onSetLinkMode(m)}
                  style={pillStyle(props.linkMode === m)}
                >
                  {LINK_MODE_LABELS[m]}
                </button>
              ))}
              {props.linkMode === 'reliability' &&
                RELIABILITY_WINDOWS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    aria-pressed={props.reliabilityWindow === w}
                    onClick={() => props.onSetReliabilityWindow(w)}
                    style={pillStyle(props.reliabilityWindow === w)}
                  >
                    {w}
                  </button>
                ))}
              <span aria-hidden="true" style={dividerStyle} />
            </>
          )}

          {props.showLayers && (
            <button
              type="button"
              aria-pressed={props.layersOpen}
              onClick={props.onToggleLayers}
              style={pillStyle(props.layersOpen, (props.scrubActiveCount ?? 0) > 0 ? 'alert' : undefined)}
            >
              <span>Layers</span>
              {(props.scrubActiveCount ?? 0) > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    padding: '1px 5px',
                    borderRadius: 999,
                    background: theme.alert.error,
                    color: '#ffffff',
                  }}
                >
                  SCRUB {props.scrubActiveCount}
                </span>
              )}
            </button>
          )}

          {props.telemetryAvailable && (
            <button
              type="button"
              aria-pressed={props.alarmsOpen}
              onClick={props.onToggleAlarms}
              style={pillStyle(props.alarmsOpen, props.alarmsCount > 0 ? 'alert' : undefined)}
            >
              <span>Alarms</span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '0 5px',
                  borderRadius: 999,
                  background: props.alarmsCount > 0 ? theme.alert.down : '#e2e8f0',
                  color: props.alarmsCount > 0 ? '#ffffff' : theme.text.secondary,
                }}
              >
                {props.alarmsCount}
              </span>
            </button>
          )}

          {props.bgpVisible && (
            <button
              type="button"
              aria-pressed={props.externalOpen}
              onClick={props.onToggleExternal}
              style={pillStyle(props.externalOpen)}
            >
              External
            </button>
          )}

          <button
            type="button"
            aria-pressed={props.legendOpen}
            onClick={props.onToggleLegend}
            style={pillStyle(props.legendOpen)}
          >
            Key
          </button>
        </>
      )}

      {props.mode === 'site-physical' && (
        <>
          {props.showViewSwitch && (
            <ViewModePills viewMode={props.viewMode} onSetViewMode={props.onSetViewMode} />
          )}

          {SITE_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={props.siteView === v.id}
              onClick={() => props.onSetSiteView(v.id)}
              style={pillStyle(props.siteView === v.id)}
            >
              {v.label}
            </button>
          ))}

          <span aria-hidden="true" style={dividerStyle} />

          {(
            [
              { id: 'all' as const, label: 'All', show: true },
              { id: 'dc' as const, label: 'DC & Edge', show: true },
              { id: 'internal' as const, label: 'Internal', show: true },
              { id: 'thermal' as const, label: 'Thermal', show: props.showThermal },
              { id: 'power' as const, label: 'Power', show: props.showPower },
            ] as const
          )
            .filter((l) => l.show)
            .map((l) => (
              <button
                key={l.id}
                type="button"
                aria-pressed={props.siteLens === l.id}
                onClick={() => props.onSetSiteLens(l.id)}
                style={pillStyle(props.siteLens === l.id)}
              >
                {l.label}
              </button>
            ))}

          <span aria-hidden="true" style={dividerStyle} />

          <button
            type="button"
            aria-pressed={props.overviewOpen}
            onClick={props.onToggleOverview}
            style={pillStyle(props.overviewOpen)}
          >
            Overview
          </button>

          {(props.siteLens === 'thermal' || props.siteLens === 'power') && (
            <button
              type="button"
              aria-pressed={props.legendOpen}
              onClick={props.onToggleLegend}
              style={pillStyle(props.legendOpen)}
            >
              Legend
            </button>
          )}
        </>
      )}

      {props.mode === 'site-logical' && (
        <>
          {props.showViewSwitch && (
            <ViewModePills viewMode={props.viewMode} onSetViewMode={props.onSetViewMode} />
          )}

          {props.isFabricSite && (
            <>
              {FABRIC_VIEWS.map((fv) => (
                <button
                  key={fv.id}
                  type="button"
                  aria-pressed={props.fabricViewMode === fv.id}
                  onClick={() => props.onSetFabricViewMode(fv.id)}
                  style={pillStyle(props.fabricViewMode === fv.id)}
                >
                  {fv.label}
                </button>
              ))}
              <span aria-hidden="true" style={dividerStyle} />
            </>
          )}

          {props.showLayers && (
            <button
              type="button"
              aria-pressed={props.layersOpen}
              onClick={props.onToggleLayers}
              style={pillStyle(props.layersOpen)}
            >
              Layers
            </button>
          )}
        </>
      )}

      {props.mode === 'rack' && (
        <>
          {RACK_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={props.rackView === v.id}
              onClick={() => props.onSetRackView(v.id)}
              style={pillStyle(props.rackView === v.id)}
            >
              {v.label}
            </button>
          ))}
          <span aria-hidden="true" style={dividerStyle} />
          <button
            type="button"
            aria-pressed={props.overviewOpen}
            onClick={props.onToggleOverview}
            style={pillStyle(props.overviewOpen)}
          >
            Overview
          </button>
        </>
      )}
    </div>
  )
}
