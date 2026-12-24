import { theme } from '../theme'

const THERMAL_STOPS = [
  { color: '#3b82f6', label: '<30°C' },
  { color: '#22c55e', label: '30–45°C' },
  { color: '#eab308', label: '45–60°C' },
  { color: '#f97316', label: '60–75°C' },
  { color: '#dc2626', label: '≥75°C' },
]

/** Compact legend for the 3D Live Power (W) and Thermal (°C) heatmap modes. */
export function ThermalLegend({ mode }: { mode: 'livePower' | 'thermal' }) {
  if (mode === 'livePower') {
    return (
      <div style={{ marginTop: 6 }}>
        <div
          style={{
            height: 8,
            borderRadius: 3,
            background: `linear-gradient(to right, ${theme.heatmap.low}, ${theme.heatmap.mid}, ${theme.heatmap.high})`,
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', color: theme.text.muted, fontSize: 10, marginTop: 2 }}>
          <span>low W</span>
          <span>high W</span>
        </div>
        <div style={{ color: theme.text.muted, fontSize: 10, marginTop: 3 }}>
          live PSU draw (Prometheus / gNMI / rated fallback)
        </div>
      </div>
    )
  }

  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ display: 'flex', height: 8, borderRadius: 3, overflow: 'hidden' }}>
        {THERMAL_STOPS.map((s) => (
          <span key={s.label} style={{ flex: 1, background: s.color }} />
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
        <span>&lt;30°</span>
        <span>45°</span>
        <span>60°</span>
        <span>75°+</span>
      </div>
      <div style={{ color: theme.text.muted, fontSize: 10, marginTop: 3 }}>
        peak chassis temp (grey = no sensor)
      </div>
    </div>
  )
}
