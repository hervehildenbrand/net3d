export type ThresholdSeverity = 'ok' | 'warn' | 'crit'

export interface ThresholdGaugeZone {
  kind: ThresholdSeverity
  startPct: number
  endPct: number
  min: number | null
  max: number | null
}

export interface ThresholdGaugeInput {
  minValue: number
  maxValue: number
  lowAlarm: number | null
  lowWarn: number | null
  highWarn: number | null
  highAlarm: number | null
  /** Tail width past outer alarm edge (default 2 for dBm; e.g. 10 for °C). */
  tailSpan?: number
  /** Nominal open-side span when only one side has thresholds (default 12 for dBm). */
  openOkSpan?: number
  /** Optional explicit floor for upper-only gauges (e.g. 0 °C for chassis sensors). */
  openOkFloor?: number
}

export interface ThresholdGaugeLayout {
  zones: ThresholdGaugeZone[]
  minPct: number
  maxPct: number
  lowAlarm: number | null
  lowWarn: number | null
  highWarn: number | null
  highAlarm: number | null
}

function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * Compute piecewise-linear 0..100% zone geometry and marker positions for a
 * unit-agnostic threshold gauge (optical dBm, chassis °C, etc.). Keeps amber/red
 * bands visually legible while interpolating linearly inside every band, and
 * returns null when no valid thresholds exist or bounds are inverted.
 */
export function computeThresholdGauge(input: ThresholdGaugeInput): ThresholdGaugeLayout | null {
  if (!Number.isFinite(input.minValue) || !Number.isFinite(input.maxValue)) return null
  const loA = finiteOrNull(input.lowAlarm)
  const loW = finiteOrNull(input.lowWarn)
  const hiW = finiteOrNull(input.highWarn)
  const hiA = finiteOrNull(input.highAlarm)

  if (loA !== null && loW !== null && loA >= loW) return null
  if (hiW !== null && hiA !== null && hiW >= hiA) return null
  if (loA === null && loW === null && hiW === null && hiA === null) return null

  const okLo = loW ?? loA
  const okHi = hiW ?? hiA
  if (okLo !== null && okHi !== null && okLo >= okHi) return null

  const SIDE_W = 12
  const specs: Array<{ kind: ThresholdSeverity; w: number; min: number | null; max: number | null }> = []
  let sideUsed = 0
  if (loA !== null) {
    specs.push({ kind: 'crit', w: SIDE_W, min: null, max: loA })
    sideUsed += SIDE_W
  }
  if (loW !== null) {
    specs.push({ kind: 'warn', w: SIDE_W, min: loA, max: loW })
    sideUsed += SIDE_W
  }
  const okIdx = specs.length
  specs.push({ kind: 'ok', w: 0, min: okLo, max: okHi })
  if (hiW !== null) {
    specs.push({ kind: 'warn', w: SIDE_W, min: hiW, max: hiA })
    sideUsed += SIDE_W
  }
  if (hiA !== null) {
    specs.push({ kind: 'crit', w: SIDE_W, min: hiA, max: null })
    sideUsed += SIDE_W
  }
  specs[okIdx]!.w = 100 - sideUsed

  let cursor = 0
  const zones: ThresholdGaugeZone[] = specs.map((s) => {
    const startPct = cursor
    cursor += s.w
    return { kind: s.kind, startPct, endPct: cursor, min: s.min, max: s.max }
  })

  const tailSpan =
    typeof input.tailSpan === 'number' && Number.isFinite(input.tailSpan) ? Math.max(1e-6, input.tailSpan) : 2
  const openOkSpan =
    typeof input.openOkSpan === 'number' && Number.isFinite(input.openOkSpan) ? Math.max(1e-6, input.openOkSpan) : 12
  const hasOpenFloor =
    input.openOkFloor !== undefined && Number.isFinite(input.openOkFloor)

  const toPct = (v: number): number => {
    for (const z of zones) {
      if (z.min === null && z.max !== null && v <= z.max) {
        let span = z.kind === 'ok' ? openOkSpan : tailSpan
        if (z.kind === 'ok' && hasOpenFloor && z.max > input.openOkFloor!) {
          span = z.max - input.openOkFloor!
        }
        const t = Math.min(1, Math.max(0, (z.max - v) / span))
        return Math.round((z.endPct - t * (z.endPct - z.startPct)) * 100) / 100
      }
      if (z.min !== null && z.max !== null && v >= z.min && v <= z.max) {
        const t = (v - z.min) / (z.max - z.min)
        return Math.round((z.startPct + t * (z.endPct - z.startPct)) * 100) / 100
      }
      if (z.min !== null && z.max === null && v >= z.min) {
        const span = z.kind === 'ok' ? openOkSpan : tailSpan
        const t = Math.min(1, Math.max(0, (v - z.min) / span))
        return Math.round((z.startPct + t * (z.endPct - z.startPct)) * 100) / 100
      }
    }
    return v < (okLo ?? okHi ?? 0) ? 0 : 100
  }

  const loVal = Math.min(input.minValue, input.maxValue)
  const hiVal = Math.max(input.minValue, input.maxValue)
  return {
    zones,
    minPct: toPct(loVal),
    maxPct: toPct(hiVal),
    lowAlarm: loA,
    lowWarn: loW,
    highWarn: hiW,
    highAlarm: hiA,
  }
}
