/**
 * Pure geometry and formatting helpers for the SVG TrafficHistoryChart.
 * Zero DOM dependencies so every edge case is unit-tested in Node vitest.
 */
import type { HistoryRange } from '@net3d/shared'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Pick a clean 1 / 2 / 5 × 10^n upper axis ceiling covering maxVal. */
export function niceAxisMax(maxVal: number): number {
  if (!Number.isFinite(maxVal) || maxVal <= 0) return 1
  const exp = Math.floor(Math.log10(maxVal))
  const base = 10 ** exp
  const frac = maxVal / base
  if (frac <= 1) return base
  if (frac <= 2) return 2 * base
  if (frac <= 5) return 5 * base
  return 10 * base
}

export interface PathSegments {
  lines: string[]
  areas: string[]
}

/**
 * Convert timestamped values into SVG path strings, breaking the stroke cleanly
 * across explicit null gaps and timestamp jumps larger than maxGapSec.
 */
export function buildPathSegments(
  samples: readonly (readonly [number, number | null])[],
  xOf: (ts: number) => number,
  yOf: (val: number) => number,
  baselineY: number,
  maxGapSec: number,
): PathSegments {
  const lines: string[] = []
  const areas: string[] = []
  let current: Array<[number, number]> = []
  let prevTs: number | null = null

  const flush = () => {
    if (current.length === 0) return
    if (current.length === 1) {
      const [x, y] = current[0]!
      lines.push(`M${x.toFixed(1)},${y.toFixed(1)} L${x.toFixed(1)},${y.toFixed(1)}`)
    } else {
      const lineParts = current.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`)
      const line = lineParts.join(' ')
      lines.push(line)
      const first = current[0]!
      const last = current[current.length - 1]!
      areas.push(`${line} L${last[0].toFixed(1)},${baselineY.toFixed(1)} L${first[0].toFixed(1)},${baselineY.toFixed(1)} Z`)
    }
    current = []
  }

  for (const [ts, val] of samples) {
    if (val === null || !Number.isFinite(val)) {
      flush()
      prevTs = null
      continue
    }
    if (prevTs !== null && ts - prevTs > maxGapSec) {
      flush()
    }
    current.push([xOf(ts), yOf(val)])
    prevTs = ts
  }
  flush()
  return { lines, areas }
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Concise X-axis tick label: HH:mm for ≤24h, MMM dd for 7d/30d. */
export function formatTimeTick(tsSec: number, range: HistoryRange, utc = false): string {
  const d = new Date(tsSec * 1000)
  const month = utc ? d.getUTCMonth() : d.getMonth()
  const day = utc ? d.getUTCDate() : d.getDate()
  const hh = utc ? d.getUTCHours() : d.getHours()
  const mm = utc ? d.getUTCMinutes() : d.getMinutes()
  if (range === '7d' || range === '30d') {
    return `${MONTHS[month]} ${day}`
  }
  return `${pad2(hh)}:${pad2(mm)}`
}

/** Full readable timestamp for the hover crosshair readout. */
export function formatTooltipTime(tsSec: number, utc = false): string {
  const d = new Date(tsSec * 1000)
  const month = utc ? d.getUTCMonth() : d.getMonth()
  const day = utc ? d.getUTCDate() : d.getDate()
  const hh = utc ? d.getUTCHours() : d.getHours()
  const mm = utc ? d.getUTCMinutes() : d.getMinutes()
  return `${MONTHS[month]} ${day} ${pad2(hh)}:${pad2(mm)}`
}

/** Format an error or discard per-second rate compactly. */
export function formatErrorRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '0/s'
  if (rate < 0.005) return '<0.01/s'
  if (rate < 1) return `${rate.toFixed(2)}/s`
  if (rate < 10) return `${rate.toFixed(1)}/s`
  if (rate < 1000) return `${Math.round(rate)}/s`
  return `${(rate / 1000).toFixed(1)}k/s`
}

/** Binary search for the point index whose timestamp is closest to targetTs. */
export function nearestPointIndex(
  points: readonly (readonly [number, ...unknown[]])[],
  targetTs: number,
): number {
  const n = points.length
  if (n === 0) return -1
  if (targetTs <= points[0]![0]) return 0
  if (targetTs >= points[n - 1]![0]) return n - 1

  let lo = 0
  let hi = n - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const ts = points[mid]![0]
    if (ts === targetTs) return mid
    if (ts < targetTs) lo = mid + 1
    else hi = mid - 1
  }
  // lo is the first index > targetTs, hi = lo - 1
  const distLo = Math.abs(points[lo]![0] - targetTs)
  const distHi = Math.abs(points[hi]![0] - targetTs)
  return distHi <= distLo ? hi : lo
}
