/**
 * Shared types and pure time-series helpers for historical interface/circuit traffic.
 */

export type HistoryRange = '1h' | '6h' | '24h' | '7d' | '30d'

export const HISTORY_RANGES: readonly HistoryRange[] = ['1h', '6h', '24h', '7d', '30d']

export interface HistoryRangeSpec {
  spanSec: number
  stepSec: number
  rateWindow: string
  cacheTtlMs: number
}

export const HISTORY_RANGE_SPECS: Record<HistoryRange, HistoryRangeSpec> = {
  '1h': { spanSec: 3_600, stepSec: 60, rateWindow: '5m', cacheTtlMs: 30_000 },
  '6h': { spanSec: 21_600, stepSec: 120, rateWindow: '5m', cacheTtlMs: 60_000 },
  '24h': { spanSec: 86_400, stepSec: 300, rateWindow: '5m', cacheTtlMs: 120_000 },
  '7d': { spanSec: 604_800, stepSec: 1_800, rateWindow: '30m', cacheTtlMs: 300_000 },
  '30d': { spanSec: 2_592_000, stepSec: 7_200, rateWindow: '2h', cacheTtlMs: 600_000 },
}

export function isHistoryRange(v: unknown): v is HistoryRange {
  return typeof v === 'string' && Object.hasOwn(HISTORY_RANGE_SPECS, v)
}

export interface SeriesStats {
  last: number | null
  avg: number | null
  p95: number | null
  max: number | null
}

/** Compact aligned sample: [epochSeconds, rxBps | null, txBps | null]. */
export type TrafficPoint = readonly [ts: number, rxBps: number | null, txBps: number | null]

/** Optional error/discard rate sample (events/s): [epochSec, inErr, outErr, inDisc, outDisc]. */
export type ErrorPoint = readonly [
  ts: number,
  inErr: number | null,
  outErr: number | null,
  inDisc: number | null,
  outDisc: number | null,
]

export type TrafficHistorySource = 'netstatex'

export interface TrafficErrorTotals {
  inErr: number
  outErr: number
  inDisc: number
  outDisc: number
}

export interface TrafficHistoryErrors {
  points: ErrorPoint[]
  totals: TrafficErrorTotals
}

export interface TrafficHistoryResponse {
  available: boolean
  range: HistoryRange
  stepSec: number
  source: TrafficHistorySource | null
  points: TrafficPoint[]
  rxStats: SeriesStats
  txStats: SeriesStats
  capacityBps?: number | null
  errors?: TrafficHistoryErrors
  /** Populated when data came from a mirrored peer port or specific resolved router port. */
  resolvedFrom?: string
}

/** Parse a Prometheus rate value, clamping negative/NaN/Infinity glitches to null. */
export function sanitizeRate(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

/** Summary statistics (last non-null, arithmetic mean, nearest-rank p95, max). */
export function computeSeriesStats(values: readonly (number | null)[]): SeriesStats {
  const valid: number[] = []
  let sum = 0
  let max = -1
  let last: number | null = null
  for (const v of values) {
    if (v === null || !Number.isFinite(v) || v < 0) continue
    valid.push(v)
    sum += v
    if (v > max) max = v
    last = v
  }
  if (valid.length === 0) {
    return { last: null, avg: null, p95: null, max: null }
  }
  const sorted = [...valid].sort((a, b) => a - b)
  const p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1))
  return {
    last,
    avg: sum / valid.length,
    p95: sorted[p95Idx]!,
    max,
  }
}

/** Merge separate RX and TX timestamped samples into aligned, sorted TrafficPoint tuples. */
export function mergeTrafficSeries(
  rx: readonly (readonly [number, number | string | null])[],
  tx: readonly (readonly [number, number | string | null])[],
): TrafficPoint[] {
  const byTs = new Map<number, [number | null, number | null]>()
  for (const [ts, val] of rx) {
    const entry = byTs.get(ts) ?? [null, null]
    entry[0] = sanitizeRate(val)
    byTs.set(ts, entry)
  }
  for (const [ts, val] of tx) {
    const entry = byTs.get(ts) ?? [null, null]
    entry[1] = sanitizeRate(val)
    byTs.set(ts, entry)
  }
  return [...byTs.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, [r, t]]) => [ts, r, t] as const)
}

function addNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b
  if (b === null) return a
  return a + b
}

/** Sum aligned multi-interface traffic series while preserving mutual null gaps. */
export function sumTrafficSeries(seriesList: readonly (readonly TrafficPoint[])[]): TrafficPoint[] {
  if (seriesList.length === 0) return []
  const byTs = new Map<number, [number | null, number | null]>()
  for (const series of seriesList) {
    for (const [ts, rx, tx] of series) {
      const acc = byTs.get(ts) ?? [null, null]
      acc[0] = addNullable(acc[0], rx)
      acc[1] = addNullable(acc[1], tx)
      byTs.set(ts, acc)
    }
  }
  return [...byTs.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, [r, t]]) => [ts, r, t] as const)
}

/** Swap RX and TX directions (peer mirroring or far-end circuit orientation). */
export function flipTrafficPoints(points: readonly TrafficPoint[]): TrafficPoint[] {
  return points.map(([ts, rx, tx]) => [ts, tx, rx] as const)
}

/** Merge four error/discard rate series into aligned, sorted ErrorPoint tuples. */
export function mergeErrorSeries(
  inErr: readonly (readonly [number, number | string | null])[],
  outErr: readonly (readonly [number, number | string | null])[],
  inDisc: readonly (readonly [number, number | string | null])[],
  outDisc: readonly (readonly [number, number | string | null])[],
): ErrorPoint[] {
  const byTs = new Map<number, [number | null, number | null, number | null, number | null]>()
  const put = (
    rows: readonly (readonly [number, number | string | null])[],
    slot: 0 | 1 | 2 | 3,
  ) => {
    for (const [ts, val] of rows) {
      const entry = byTs.get(ts) ?? [null, null, null, null]
      entry[slot] = sanitizeRate(val)
      byTs.set(ts, entry)
    }
  }
  put(inErr, 0)
  put(outErr, 1)
  put(inDisc, 2)
  put(outDisc, 3)
  return [...byTs.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, [ie, oe, id, od]]) => [ts, ie, oe, id, od] as const)
}

/** Swap in/out directions on error/discard points for mirrored peer ports. */
export function flipErrorPoints(points: readonly ErrorPoint[]): ErrorPoint[] {
  return points.map(([ts, ie, oe, id, od]) => [ts, oe, ie, od, id] as const)
}

/** Sum multiple error/discard series while preserving mutual null gaps. */
export function sumErrorSeries(seriesList: readonly (readonly ErrorPoint[])[]): ErrorPoint[] {
  if (seriesList.length === 0) return []
  const byTs = new Map<number, [number | null, number | null, number | null, number | null]>()
  for (const series of seriesList) {
    for (const [ts, ie, oe, id, od] of series) {
      const acc = byTs.get(ts) ?? [null, null, null, null]
      acc[0] = addNullable(acc[0], ie)
      acc[1] = addNullable(acc[1], oe)
      acc[2] = addNullable(acc[2], id)
      acc[3] = addNullable(acc[3], od)
      byTs.set(ts, acc)
    }
  }
  return [...byTs.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, [ie, oe, id, od]]) => [ts, ie, oe, id, od] as const)
}

/** Estimate total errors/discards across the window by integrating per-second rates by stepSec. */
export function computeErrorTotals(points: readonly ErrorPoint[], stepSec: number): TrafficErrorTotals {
  let inErr = 0
  let outErr = 0
  let inDisc = 0
  let outDisc = 0
  for (const [, ie, oe, id, od] of points) {
    if (ie !== null) inErr += ie * stepSec
    if (oe !== null) outErr += oe * stepSec
    if (id !== null) inDisc += id * stepSec
    if (od !== null) outDisc += od * stepSec
  }
  return {
    inErr: Math.round(inErr),
    outErr: Math.round(outErr),
    inDisc: Math.round(inDisc),
    outDisc: Math.round(outDisc),
  }
}
