import { computeThresholdGauge, type ThresholdSeverity } from '@net3d/shared'

export const THRESHOLD_VALUE_COLOR: Record<ThresholdSeverity, string> = {
  crit: '#b91c1c',
  warn: '#b45309',
  ok: '#0f172a',
}

const ZONE_BG: Record<ThresholdSeverity, string> = {
  crit: '#fca5a5',
  warn: '#fde68a',
  ok: '#bbf7d0',
}

const POINTER_INK = '#0f172a'

export interface ThresholdGaugeProps {
  /** Label shown in aria-label / header and tooltip. */
  label: string
  /** Optional secondary pill tag in header (e.g. transceiver PMD). */
  badge?: string | null
  /** Optional short inline tag placed to the left of the bar (e.g. "RX" / "TX"). */
  inlineTag?: string
  /** Show a compact header row with label + live value above the bar. */
  showHeader?: boolean
  minValue: number
  maxValue: number
  severity: ThresholdSeverity
  lowAlarm: number | null
  lowWarn: number | null
  highWarn: number | null
  highAlarm: number | null
  unit: string
  ariaMetricName: string
  valueStr: string
  formatLimit: (v: number) => string
  tailSpan?: number
  openOkSpan?: number
  openOkFloor?: number
  tooltipHeader?: string
  extraTooltip?: string
  /** Preserve optic-specific pointer attribute alongside generic data-threshold-pointer. */
  opticPointer?: boolean
}

function formatLeftBound(
  lowAlarm: number | null,
  lowWarn: number | null,
  fmt: (v: number) => string,
): string | null {
  if (lowAlarm !== null && lowWarn !== null) return `${fmt(lowAlarm)}/${fmt(lowWarn)}`
  if (lowAlarm !== null) return `alm ${fmt(lowAlarm)}`
  if (lowWarn !== null) return `warn ${fmt(lowWarn)}`
  return null
}

function formatRightBound(
  highWarn: number | null,
  highAlarm: number | null,
  fmt: (v: number) => string,
): string | null {
  if (highWarn !== null && highAlarm !== null) return `${fmt(highWarn)}/${fmt(highAlarm)}`
  if (highWarn !== null) return `warn ${fmt(highWarn)}`
  if (highAlarm !== null) return `alm ${fmt(highAlarm)}`
  return null
}

/**
 * Unit-agnostic horizontal threshold gauge showing alarm / warning / nominal zones,
 * optional min..max spread bar, high-contrast chevron pointer, and bound captions.
 */
export function ThresholdGauge({
  label,
  badge,
  inlineTag,
  showHeader = false,
  minValue,
  maxValue,
  severity,
  lowAlarm,
  lowWarn,
  highWarn,
  highAlarm,
  unit,
  ariaMetricName,
  valueStr,
  formatLimit,
  tailSpan,
  openOkSpan,
  openOkFloor,
  tooltipHeader,
  extraTooltip,
  opticPointer = false,
}: ThresholdGaugeProps) {
  const layout = computeThresholdGauge({
    minValue,
    maxValue,
    lowAlarm,
    lowWarn,
    highWarn,
    highAlarm,
    tailSpan,
    openOkSpan,
    openOkFloor,
  })
  if (!layout) return null

  const leftRaw = formatLeftBound(layout.lowAlarm, layout.lowWarn, formatLimit)
  const rightRaw = formatRightBound(layout.highWarn, layout.highAlarm, formatLimit)
  const leftText = leftRaw && !rightRaw ? `${leftRaw} ${unit}` : leftRaw
  const rightText = rightRaw ? `${rightRaw} ${unit}` : null

  const valueColor = THRESHOLD_VALUE_COLOR[severity]
  const spanPct = layout.maxPct - layout.minPct
  const showRangeBar = spanPct >= 2

  // Pin the prominent arrow pointer to the worst/breached end when alarming,
  // or the midpoint when nominal or overlapping.
  const okZone = layout.zones.find((z) => z.kind === 'ok')
  let pointerPct = (layout.minPct + layout.maxPct) / 2
  let otherEndPct: number | null = null
  if (showRangeBar) {
    if (okZone && layout.maxPct >= okZone.endPct - 1 && layout.maxPct - okZone.endPct >= okZone.startPct - layout.minPct) {
      pointerPct = layout.maxPct
      otherEndPct = layout.minPct
    } else if (okZone && layout.minPct <= okZone.startPct + 1) {
      pointerPct = layout.minPct
      otherEndPct = layout.maxPct
    } else {
      pointerPct = layout.maxPct > 50 ? layout.maxPct : layout.minPct
      otherEndPct = pointerPct === layout.maxPct ? layout.minPct : layout.maxPct
    }
  }

  const hdr = tooltipHeader ?? `${label}${badge ? ` (${badge})` : ''}`
  const tooltipParts: string[] = [`${hdr}: ${valueStr}`]
  if (layout.lowAlarm !== null) tooltipParts.push(`low alm ${formatLimit(layout.lowAlarm)}`)
  if (layout.lowWarn !== null) tooltipParts.push(`low warn ${formatLimit(layout.lowWarn)}`)
  if (layout.highWarn !== null) tooltipParts.push(`high warn ${formatLimit(layout.highWarn)}`)
  if (layout.highAlarm !== null) tooltipParts.push(`high alm ${formatLimit(layout.highAlarm)}`)
  const baseTooltip = `${tooltipParts.join(' · ')} ${unit}`
  const title = extraTooltip ? `${baseTooltip} · ${extraTooltip}` : baseTooltip

  const rawAriaMin = layout.lowAlarm ?? layout.lowWarn ?? (openOkFloor ?? Math.min(minValue, maxValue))
  const rawAriaMax = layout.highAlarm ?? layout.highWarn ?? Math.max(minValue, maxValue)
  const ariaMin = Math.min(minValue, maxValue, rawAriaMin)
  const ariaMax = Math.max(minValue, maxValue, rawAriaMax)
  const ariaNow = pointerPct === layout.maxPct ? maxValue : minValue

  return (
    <div title={title} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {showHeader && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            fontSize: 9.5,
            color: '#475569',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              minWidth: 0,
              overflow: 'hidden',
            }}
          >
            <span style={{ fontWeight: 600, color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {label}
            </span>
            {badge && (
              <span
                style={{
                  fontSize: 8.5,
                  fontWeight: 700,
                  padding: '0 4px',
                  borderRadius: 3,
                  background: '#eef2ff',
                  color: '#3730a3',
                  border: '1px solid #c7d2fe',
                  flexShrink: 0,
                }}
              >
                {badge}
              </span>
            )}
          </span>
          <span style={{ fontWeight: 700, color: valueColor, flexShrink: 0 }}>{valueStr}</span>
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        {inlineTag && (
          <span style={{ fontSize: 9, fontWeight: 700, color: '#64748b', width: 15, flexShrink: 0, paddingTop: 4 }}>
            {inlineTag}
          </span>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            role="meter"
            aria-label={`${label} ${ariaMetricName} ${valueStr}`}
            aria-valuemin={ariaMin}
            aria-valuemax={ariaMax}
            aria-valuenow={ariaNow}
            style={{ position: 'relative', height: 19, paddingTop: 7, boxSizing: 'border-box' }}
          >
            {/* Colored threshold zone track */}
            <div
              style={{
                width: '100%',
                height: 8,
                borderRadius: 4,
                overflow: 'hidden',
                display: 'flex',
                boxShadow: 'inset 0 0 0 1px rgba(15, 23, 42, 0.16)',
              }}
            >
              {layout.zones.map((z, idx) => (
                <div
                  key={`${z.kind}-${idx}`}
                  style={{
                    width: `${z.endPct - z.startPct}%`,
                    height: '100%',
                    background: ZONE_BG[z.kind],
                    borderLeft: idx > 0 ? '1px solid rgba(15, 23, 42, 0.28)' : undefined,
                    boxSizing: 'border-box',
                  }}
                />
              ))}
            </div>

            {/* Multi-lane spread bar */}
            {showRangeBar && (
              <div
                style={{
                  position: 'absolute',
                  top: 8.5,
                  left: `${layout.minPct}%`,
                  width: `${spanPct}%`,
                  height: 5,
                  borderRadius: 2.5,
                  background: 'rgba(15, 23, 42, 0.72)',
                  boxShadow: '0 0 0 1px #ffffff',
                  pointerEvents: 'none',
                }}
              />
            )}

            {/* Secondary lane endcap for multi-lane spans */}
            {otherEndPct !== null && (
              <span
                style={{
                  position: 'absolute',
                  top: 7.5,
                  left: `${otherEndPct}%`,
                  transform: 'translateX(-50%)',
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: '#334155',
                  border: '1.5px solid #ffffff',
                  boxShadow: '0 1px 2px rgba(15, 23, 42, 0.4)',
                  boxSizing: 'border-box',
                  pointerEvents: 'none',
                }}
              />
            )}

            {/* High-contrast pointer: downward chevron arrow + vertical needle cutting the bar */}
            <div
              data-threshold-pointer="true"
              {...(opticPointer ? { 'data-optic-pointer': 'true' } : {})}
              style={{
                position: 'absolute',
                top: 0,
                left: `${pointerPct}%`,
                transform: 'translateX(-50%)',
                width: 12,
                height: 19,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                pointerEvents: 'none',
              }}
            >
              <svg
                width="10"
                height="7"
                viewBox="0 0 10 7"
                aria-hidden="true"
                style={{ display: 'block', overflow: 'visible', filter: 'drop-shadow(0 0.5px 1px rgba(15,23,42,0.35))' }}
              >
                <polygon points="0.5,0.5 9.5,0.5 5,6.2" fill={POINTER_INK} stroke="#ffffff" strokeWidth="1" strokeLinejoin="round" />
              </svg>
              <span
                style={{
                  width: 3,
                  height: 11,
                  marginTop: -1,
                  borderRadius: 1.5,
                  background: POINTER_INK,
                  boxShadow: '0 0 0 1.5px #ffffff, 0 1px 2px rgba(15, 23, 42, 0.45)',
                }}
              />
            </div>
          </div>

          {(leftText || rightText) && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                fontSize: 8.5,
                lineHeight: 1.15,
                color: '#64748b',
                marginTop: 1,
              }}
            >
              <span>{leftText ?? ''}</span>
              <span>{rightText ?? ''}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export interface TemperatureGaugeProps {
  label: string
  description?: string | null
  inlineTag?: string
  showHeader?: boolean
  tempC: number
  severity: ThresholdSeverity
  lowAlarmC: number | null
  lowWarnC: number | null
  highWarnC: number | null
  highAlarmC: number | null
  highShutdownC?: number | null
}

function fmtTempLimit(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1)
}

/** Device hardware temperature threshold gauge (°C) with anchored cool floor and shutdown tooltip. */
export function TemperatureGauge({
  label,
  description,
  inlineTag,
  showHeader = false,
  tempC,
  severity,
  lowAlarmC,
  lowWarnC,
  highWarnC,
  highAlarmC,
  highShutdownC,
}: TemperatureGaugeProps) {
  const desc = description?.trim()
  const displayLabel = desc || label
  const tooltipHeader = desc && desc !== label ? `${desc} (${label})` : displayLabel
  const extraTooltip =
    typeof highShutdownC === 'number' && Number.isFinite(highShutdownC)
      ? `shutdown ${fmtTempLimit(highShutdownC)}°C`
      : undefined
  const floor = lowAlarmC === null && lowWarnC === null ? 0 : undefined

  return (
    <ThresholdGauge
      label={displayLabel}
      tooltipHeader={tooltipHeader}
      inlineTag={inlineTag}
      showHeader={showHeader}
      minValue={tempC}
      maxValue={tempC}
      severity={severity}
      lowAlarm={lowAlarmC}
      lowWarn={lowWarnC}
      highWarn={highWarnC}
      highAlarm={highAlarmC}
      unit="°C"
      ariaMetricName="temperature"
      valueStr={`${tempC.toFixed(1)}°C`}
      formatLimit={fmtTempLimit}
      tailSpan={10}
      openOkSpan={25}
      openOkFloor={floor}
      extraTooltip={extraTooltip}
    />
  )
}
