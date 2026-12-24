import { FLAPPING_THRESHOLD, type ReliabilityWindow } from '@net3d/shared'
import { theme } from '../theme'

const NINES_SWATCHES: readonly { label: string; color: string }[] = [
  { label: '≥99.99%', color: theme.reliability.fourNines },
  { label: '≥99.9%', color: theme.reliability.threeNines },
  { label: '≥99.5%', color: theme.reliability.degraded },
  { label: '≥99.0%', color: theme.reliability.poor },
  { label: '<99.0%', color: theme.reliability.critical },
]

const swatchRow: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '1px 0',
  fontSize: 11,
  color: theme.text.secondary,
}

/**
 * Nonlinear nines-grade reliability legend for the World Map Link Reliability lens.
 * Swaps into MapLegend in place of UtilLegend while the reliability lens is active.
 */
export function ReliabilityLegend({ window = '7d', physical = false }: { window?: ReliabilityWindow; physical?: boolean }) {
  return (
    <div>
      <div style={{ fontSize: 11, fontWeight: 600, color: theme.text.primary, marginBottom: 4 }}>
        Link reliability ({window})
      </div>
      {NINES_SWATCHES.map(({ label, color }) => (
        <div key={label} style={swatchRow}>
          <span
            style={{
              width: 14,
              height: 4,
              borderRadius: 2,
              background: color,
              display: 'inline-block',
              flexShrink: 0,
            }}
          />
          <span>{label}</span>
        </div>
      ))}
      {!physical && (
        <div style={{ ...swatchRow, marginTop: 4 }}>
          <svg width={14} height={6} style={{ flexShrink: 0, display: 'inline-block' }}>
            <line x1={0} y1={3} x2={14} y2={3} stroke={theme.text.secondary} strokeWidth={2} strokeDasharray="4 3" />
          </svg>
          <span>dashed = ≥{FLAPPING_THRESHOLD} flaps</span>
        </div>
      )}
      <div style={swatchRow}>
        <span
          style={{
            width: 14,
            height: 4,
            borderRadius: 2,
            background: theme.reliability.noData,
            display: 'inline-block',
            flexShrink: 0,
          }}
        />
        <span>grey = no IS-IS</span>
      </div>
    </div>
  )
}
