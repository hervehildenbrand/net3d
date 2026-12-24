import { formatOpticPower, type LinkHealthSeverity } from '@net3d/shared'
import { ThresholdGauge } from './ThresholdGauge'

export interface OpticPowerGaugeProps {
  /** Axis or port label shown in aria-label / header (e.g. "RX", "TX", or "rom-core-2:et-0/0/4 RX"). */
  label: string
  /** Optional normalized transceiver type/reach label (e.g. "100GBASE-ZR4", "10G-SFP+-SR"). */
  pmd?: string | null
  /** Optional short inline tag placed to the left of the bar (e.g. "RX" / "TX"). */
  inlineTag?: string
  /** Show a compact header row with label + live dBm above the bar (used inside alarm cards). */
  showHeader?: boolean
  minDbm: number
  maxDbm: number
  severity: LinkHealthSeverity
  lowAlarmDbm: number | null
  lowWarnDbm: number | null
  highWarnDbm: number | null
  highAlarmDbm: number | null
}

function fmtSigned(v: number): string {
  const s = v.toFixed(1)
  return v > 0 ? `+${s}` : s
}

/**
 * Compact horizontal optical DOM power gauge showing the transceiver's
 * alarm / warning / nominal zones and a high-contrast pointer needle for the
 * live optical power (plus a lane-spread bar for multi-lane transceivers).
 */
export function OpticPowerGauge({
  label,
  pmd,
  inlineTag,
  showHeader = false,
  minDbm,
  maxDbm,
  severity,
  lowAlarmDbm,
  lowWarnDbm,
  highWarnDbm,
  highAlarmDbm,
}: OpticPowerGaugeProps) {
  return (
    <ThresholdGauge
      label={label}
      badge={pmd}
      inlineTag={inlineTag}
      showHeader={showHeader}
      minValue={minDbm}
      maxValue={maxDbm}
      severity={severity}
      lowAlarm={lowAlarmDbm}
      lowWarn={lowWarnDbm}
      highWarn={highWarnDbm}
      highAlarm={highAlarmDbm}
      unit="dBm"
      ariaMetricName="optical power"
      valueStr={formatOpticPower(minDbm, maxDbm)}
      formatLimit={fmtSigned}
      tailSpan={2}
      openOkSpan={12}
      opticPointer
    />
  )
}
