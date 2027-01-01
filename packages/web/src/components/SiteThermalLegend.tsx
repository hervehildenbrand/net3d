import type { SiteThermalModel, ThermalMetric, ThermalScale } from '@net3d/shared'
import { describeHotZone, formatThermalMargin } from '../lib/siteHall'
import { theme } from '../theme'

export const HEAT_RAMP_GRADIENT =
  'linear-gradient(to right, #38bdf8 0%, #2dd4bf 25%, #a3e635 48%, #facc15 68%, #f97316 85%, #dc2626 100%)'

export const legendSegWrapStyle: React.CSSProperties = {
  display: 'flex',
  gap: 2,
  background: '#f1f5f9',
  borderRadius: 5,
  padding: 2,
}

export const legendSegBtnStyle = (on: boolean): React.CSSProperties => ({
  flex: 1,
  border: 0,
  borderRadius: 4,
  background: on ? '#ffffff' : 'transparent',
  color: on ? theme.text.primary : theme.text.secondary,
  boxShadow: on ? '0 1px 2px rgba(15,23,42,0.1)' : 'none',
  padding: '3px 5px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 10,
  fontWeight: on ? 700 : 500,
  whiteSpace: 'nowrap',
})

const THERMAL_GRADIENT = HEAT_RAMP_GRADIENT
const segWrapStyle = legendSegWrapStyle
const segBtnStyle = legendSegBtnStyle

/**
 * Docked bottom-right datacenter thermal heatmap legend (mirrors SitePowerLegend).
 * Controls Ambient (inlet proxy) vs Chip limits (margin to each sensor's own limit), fixed vs
 * Relative scaling, cold corridor medians, and clickable hot-zone focus across monitored cages.
 */
export function SiteThermalLegend({
  model,
  focusedZoneId,
  onMetricChange,
  onScaleChange,
  onSelectZone,
  rightOffset = 16,
  bottomOffset = 16,
  mobile = false,
}: {
  model: SiteThermalModel
  focusedZoneId: string | null
  onMetricChange: (metric: ThermalMetric) => void
  onScaleChange: (scale: ThermalScale) => void
  onSelectZone: (zoneId: string | null) => void
  rightOffset?: number
  bottomOffset?: number
  mobile?: boolean
}) {
  const { domain, metric, scale, hotZones, corridors, monitoredRacks, totalRacks, unmonitoredCageCount } = model
  const chipMode = metric === 'peak'
  const title = chipMode ? 'Chip margin to limit' : 'Floor Ambient (°C)'
  const loLabel = Math.round(domain.minC)
  const hiLabel = Math.round(domain.maxC)
  const midC = (domain.minC + domain.maxC) / 2
  const tick = (v: number) => (chipMode ? formatThermalMargin(v) : `${Math.round(v)}°C`)
  const nominalText = !chipMode
    ? `All monitored zones nominal (<${Math.round(domain.warnC)}°C)`
    : domain.warnC < 0
      ? `No chip within ${Math.round(-domain.warnC)}°C of its limit`
      : 'All monitored zones nominal'
  const showAshraeTicks = metric === 'ambient' && scale === 'ashrae'
  const span = Math.max(1e-6, domain.maxC - domain.minC)

  return (
    <div
      aria-label="Datacenter thermal heatmap legend"
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px 14px',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11,
              color: theme.text.primary,
            }
          : {
              position: 'absolute',
              bottom: bottomOffset,
              right: rightOffset,
              zIndex: 20,
              width: 248,
              background: theme.hud.background,
              border: `1px solid ${theme.hud.border}`,
              borderRadius: 8,
              boxShadow: theme.hud.shadow,
              padding: 10,
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11,
              color: theme.text.primary,
            }
      }
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontWeight: 700 }}>{title}</span>
        {/* The margin range is too wide to share this line; the ticks under the ramp show it. */}
        {!chipMode && (
          <span style={{ color: theme.text.secondary, fontSize: 10, fontWeight: 600 }}>
            {`${loLabel}–${hiLabel}°C`}
          </span>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 7 }}>
        <div role="group" aria-label="Thermal sensor metric" style={segWrapStyle}>
          <button
            type="button"
            onClick={() => onMetricChange('ambient')}
            style={segBtnStyle(metric === 'ambient')}
          >
            Ambient (inlet)
          </button>
          <button
            type="button"
            onClick={() => onMetricChange('peak')}
            style={segBtnStyle(metric === 'peak')}
          >
            Chip limits
          </button>
        </div>
        <div role="group" aria-label="Thermal color scale" style={segWrapStyle}>
          <button
            type="button"
            onClick={() => onScaleChange('ashrae')}
            style={segBtnStyle(scale === 'ashrae')}
          >
            {chipMode ? 'Fixed' : 'ASHRAE'}
          </button>
          <button
            type="button"
            onClick={() => onScaleChange('relative')}
            style={segBtnStyle(scale === 'relative')}
          >
            Relative
          </button>
        </div>
      </div>

      {/* Continuous 6-stop thermal ramp with ASHRAE Class A1 reference ticks */}
      <div
        style={{
          height: 9,
          borderRadius: 4,
          background: THERMAL_GRADIENT,
          position: 'relative',
          marginBottom: 3,
        }}
      >
        {showAshraeTicks &&
          [domain.warnC, domain.critC].map((mark) => (
            <span
              key={mark}
              style={{
                position: 'absolute',
                top: -2,
                left: `${(((mark - domain.minC) / span) * 100).toFixed(1)}%`,
                width: 1.5,
                height: 13,
                background: '#0f172a',
                opacity: 0.75,
              }}
            />
          ))}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          color: theme.text.muted,
          fontSize: 9.5,
          marginBottom: 7,
        }}
      >
        {showAshraeTicks ? (
          <>
            <span>{`${loLabel}°`}</span>
            <span>{`${Math.round(domain.warnC)}° rec`}</span>
            <span>{`${Math.round(domain.critC)}° max`}</span>
            <span>{`${hiLabel}°+`}</span>
          </>
        ) : (
          <>
            <span>{tick(domain.minC)}</span>
            <span>{tick(midC)}</span>
            <span>{tick(domain.maxC)}</span>
          </>
        )}
      </div>

      {/* Median intake air per drawn cold aisle (same in both metrics) */}
      {corridors.length > 0 && (
        <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 6, marginBottom: 7 }}>
          <div
            style={{
              fontSize: 9.5,
              fontWeight: 700,
              textTransform: 'uppercase',
              color: theme.text.muted,
              marginBottom: 4,
            }}
          >
            {`Cold corridors (${corridors.length})`}
          </div>
          {corridors.map((c) => (
            <div
              key={c.id}
              title={`${c.label} · median of ${c.rackCount} of ${c.totalRacks} racks · ${c.minC.toFixed(1)}–${c.maxC.toFixed(1)}°C`}
              style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, padding: '2px 5px' }}
            >
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: c.color, flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.label}
              </span>
              <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{`${c.tempC.toFixed(1)}°C`}</span>
            </div>
          ))}
        </div>
      )}

      {/* Ranked Hot Zones (click to isolate in 3D) */}
      <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 6 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 9.5,
            fontWeight: 700,
            textTransform: 'uppercase',
            color: theme.text.muted,
            marginBottom: 4,
          }}
        >
          <span>{`Hot Zones (${hotZones.length})`}</span>
          {focusedZoneId && hotZones.some((z) => z.id === focusedZoneId) && (
            <button
              type="button"
              onClick={() => onSelectZone(null)}
              style={{
                background: 'none',
                border: 0,
                padding: 0,
                cursor: 'pointer',
                color: theme.hud.accent,
                fontFamily: 'inherit',
                fontSize: 10,
                fontWeight: 600,
                textTransform: 'none',
              }}
            >
              clear
            </button>
          )}
        </div>

        {monitoredRacks === 0 ? (
          <div style={{ color: theme.text.muted, fontSize: 10 }}>No thermal sensors reported</div>
        ) : hotZones.length === 0 ? (
          <div style={{ color: '#059669', fontSize: 10, fontWeight: 600 }}>
            {nominalText}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 132, overflowY: 'auto' }}>
            {hotZones.map((z) => {
              const active = focusedZoneId === z.id
              const text = describeHotZone(z, metric, corridors, scale)
              return (
                <button
                  key={z.id}
                  type="button"
                  onClick={() => onSelectZone(active ? null : z.id)}
                  title={`${text.title} · ${text.detail}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                    width: '100%',
                    textAlign: 'left',
                    font: 'inherit',
                    fontSize: 10,
                    padding: '3px 5px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background: active ? '#fff7ed' : 'transparent',
                    border: `1px solid ${active ? z.color : 'transparent'}`,
                    color: theme.text.primary,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: z.color,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {text.title}
                    </span>
                  </span>
                  <span style={{ fontWeight: 700, color: z.color, whiteSpace: 'nowrap' }}>
                    {text.value}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Coverage footer */}
      <div
        style={{
          borderTop: `1px solid ${theme.hud.border}`,
          marginTop: 7,
          paddingTop: 5,
          display: 'flex',
          justifyContent: 'space-between',
          color: theme.text.muted,
          fontSize: 9.5,
          whiteSpace: 'nowrap',
        }}
      >
        <span>{`${monitoredRacks}/${totalRacks} racks`}</span>
        {unmonitoredCageCount > 0 && (
          <span>{`${unmonitoredCageCount} cage${unmonitoredCageCount === 1 ? '' : 's'} unmonitored`}</span>
        )}
      </div>
    </div>
  )
}
