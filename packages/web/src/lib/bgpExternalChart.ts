/**
 * Pure stacked-area SVG geometry and series builders for BgpExternalChart.
 * Zero DOM dependencies so every stacking, gap, and hover edge case is unit-tested in Node vitest.
 */
import {
  bgpProviderKey,
  bgpProviderLabel,
  computeSeriesStats,
  sanitizeRate,
  type BgpExternalCategoryFilter,
  type BgpExternalGroupBy,
  type BgpExternalHistoryResponse,
  type BgpExternalHistorySeries,
  type BgpExternalTrafficCategory,
  type SeriesStats,
  type TrafficPoint,
} from '@net3d/shared'
import type { BgpExternalRange } from '../hooks/useBgpExternalHistory'
import { buildPathSegments, formatTimeTick, formatTooltipTime, niceAxisMax } from './trafficChart'

export type BgpChartMode = 'upstream' | 'category' | 'inout'

/** 5 high-contrast series colours distinct from red/orange down & scrub alerts, plus Other slate. */
export const UPSTREAM_SERIES_COLORS: readonly string[] = [
  '#2563eb', // blue
  '#7c3aed', // violet
  '#0d9488', // teal
  '#16a34a', // emerald
  '#a21caf', // plum
  '#94a3b8', // Other (slate)
]

export const CATEGORY_SERIES_META: Record<BgpExternalTrafficCategory, { label: string; color: string }> = {
  transit: { label: 'Transit', color: '#7c3aed' },
  ixp: { label: 'IX', color: '#0d9488' },
  pni: { label: 'PNI', color: '#d97706' },
}

export interface StackedBand {
  key: string
  label: string
  color: string
  stubIds: string[]
  areaPaths: string[]
  topLinePaths: string[]
  peakBps: number
  lastBps: number | null
}

export interface HoverBreakdownItem {
  key: string
  label: string
  color: string
  bps: number
}

export interface StackedChartModel {
  timestamps: number[]
  minTs: number
  maxTs: number
  spanTs: number
  yMax: number
  bands: StackedBand[]
  totalRxPoints: Array<readonly [number, number | null]>
  scrubLinePaths: string[]
  rxStats: SeriesStats
  yTicks: Array<{ val: number; y: number }>
  xTicks: Array<{ ts: number; x: number; label: string }>
  xOf: (ts: number) => number
  yOf: (val: number) => number
  breakdownAt: (idx: number) => {
    ts: number
    totalBps: number | null
    items: HoverBreakdownItem[]
    scrubBps: number | null
  }
}

interface RawBandSeries {
  key: string
  label: string
  color: string
  stubIds: string[]
  valuesByTs: Map<number, number | null>
  peakBps: number
  lastBps: number | null
}

function isExternalCategory(cat: string): cat is BgpExternalTrafficCategory {
  return cat === 'transit' || cat === 'ixp' || cat === 'pni'
}

function pointsToRxMap(points: readonly TrafficPoint[]): Map<number, number | null> {
  const m = new Map<number, number | null>()
  for (const [ts, rx] of points) {
    m.set(ts, sanitizeRate(rx))
  }
  return m
}

function mergeRxMaps(maps: readonly Map<number, number | null>[]): Map<number, number | null> {
  const out = new Map<number, number | null>()
  for (const m of maps) {
    for (const [ts, val] of m) {
      const prev = out.get(ts)
      if (prev === undefined) {
        out.set(ts, val)
      } else if (val !== null) {
        out.set(ts, (prev ?? 0) + val)
      }
    }
  }
  return out
}

function summarizeRxMap(m: Map<number, number | null>): { peakBps: number; lastBps: number | null; hasAny: boolean } {
  const ordered = [...m.entries()].sort((a, b) => a[0] - b[0])
  let peak = 0
  let last: number | null = null
  let hasAny = false
  for (const [, val] of ordered) {
    if (val === null) continue
    hasAny = true
    if (val > peak) peak = val
    last = val
  }
  return { peakBps: peak, lastBps: last, hasAny }
}

const pad2 = (n: number) => String(n).padStart(2, '0')

export function formatExternalTimeTick(tsSec: number, range: BgpExternalRange): string {
  if (range === 'live') {
    const d = new Date(tsSec * 1000)
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  }
  return formatTimeTick(tsSec, range)
}

export function formatExternalHoverTime(tsSec: number, range: BgpExternalRange): string {
  if (range === 'live') return formatExternalTimeTick(tsSec, 'live')
  return formatTooltipTime(tsSec)
}

function rankUpstreamCandidates(
  data: BgpExternalHistoryResponse,
  filter: BgpExternalCategoryFilter,
  groupBy: BgpExternalGroupBy,
): Array<Omit<RawBandSeries, 'color'>> {
  const scopedStubs = data.stubs.filter(
    (s): s is BgpExternalHistorySeries & { category: BgpExternalTrafficCategory } =>
      isExternalCategory(s.category) && (filter === 'all' || s.category === filter),
  )

  const candidates: Array<Omit<RawBandSeries, 'color'>> = []
  if (groupBy === 'pop') {
    for (const s of scopedStubs) {
      const map = pointsToRxMap(s.points)
      const { peakBps, lastBps, hasAny } = summarizeRxMap(map)
      if (!hasAny) continue
      candidates.push({
        key: s.stubId,
        label: `${s.label} (${s.site})`,
        stubIds: [s.stubId],
        valuesByTs: map,
        peakBps,
        lastBps,
      })
    }
  } else {
    const grouped = new Map<string, BgpExternalHistorySeries[]>()
    for (const s of scopedStubs) {
      const k = bgpProviderKey(s)
      const list = grouped.get(k) ?? []
      list.push(s)
      grouped.set(k, list)
    }
    for (const [key, members] of grouped) {
      const merged = mergeRxMaps(members.map((m) => pointsToRxMap(m.points)))
      const { peakBps, lastBps, hasAny } = summarizeRxMap(merged)
      if (!hasAny) continue
      const orderedIds = [...members]
        .sort((a, b) => (b.rxStats.max ?? -1) - (a.rxStats.max ?? -1) || a.stubId.localeCompare(b.stubId))
        .map((m) => m.stubId)
      candidates.push({
        key,
        label: bgpProviderLabel(members[0]!),
        stubIds: orderedIds,
        valuesByTs: merged,
        peakBps,
        lastBps,
      })
    }
  }

  candidates.sort(
    (a, b) =>
      b.peakBps - a.peakBps ||
      (b.lastBps ?? -1) - (a.lastBps ?? -1) ||
      a.label.localeCompare(b.label),
  )
  return candidates
}

/** Map top-N upstream band keys to their stacked chart palette colors without building SVG geometry. */
export function resolveUpstreamBandColors(
  data: BgpExternalHistoryResponse | undefined,
  filter: BgpExternalCategoryFilter,
  groupBy: BgpExternalGroupBy,
  topN: number = 5,
): Map<string, string> {
  const colors = new Map<string, string>()
  if (!data || !data.available) return colors
  const top = rankUpstreamCandidates(data, filter, groupBy).slice(0, topN)
  const paletteLen = Math.max(1, UPSTREAM_SERIES_COLORS.length - 1)
  top.forEach((c, idx) => {
    colors.set(c.key, UPSTREAM_SERIES_COLORS[idx % paletteLen]!)
  })
  return colors
}

function buildBandPaths(
  timestamps: readonly number[],
  lows: readonly (number | null)[],
  highs: readonly (number | null)[],
  xOf: (ts: number) => number,
  yOf: (val: number) => number,
  maxGapSec: number,
): { areaPaths: string[]; topLinePaths: string[] } {
  const areaPaths: string[] = []
  const topLinePaths: string[] = []
  let segTop: Array<[number, number]> = []
  let segBot: Array<[number, number]> = []
  let prevTs: number | null = null

  const flush = () => {
    if (segTop.length === 0) return
    if (segTop.length === 1) {
      const [x, y] = segTop[0]!
      topLinePaths.push(`M${x.toFixed(1)},${y.toFixed(1)} L${x.toFixed(1)},${y.toFixed(1)}`)
    } else {
      const topStr = segTop.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
      const botStr = [...segBot]
        .reverse()
        .map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`)
        .join(' ')
      topLinePaths.push(topStr)
      areaPaths.push(`${topStr} ${botStr} Z`)
    }
    segTop = []
    segBot = []
  }

  for (let i = 0; i < timestamps.length; i++) {
    const ts = timestamps[i]!
    const lo = lows[i]
    const hi = highs[i]
    if (lo === null || lo === undefined || hi === null || hi === undefined) {
      flush()
      prevTs = null
      continue
    }
    if (prevTs !== null && ts - prevTs > maxGapSec) {
      flush()
    }
    const x = xOf(ts)
    segTop.push([x, yOf(hi)])
    segBot.push([x, yOf(lo)])
    prevTs = ts
  }
  flush()
  return { areaPaths, topLinePaths }
}

export function buildStackedExternalChart(opts: {
  data: BgpExternalHistoryResponse
  mode: 'upstream' | 'category'
  filter: BgpExternalCategoryFilter
  groupBy: BgpExternalGroupBy
  range: BgpExternalRange
  width: number
  height: number
  padL: number
  padR: number
  padT: number
  padB: number
  topN?: number
}): StackedChartModel | null {
  const { data, mode, filter, groupBy, range, width, height, padL, padR, padT, padB } = opts
  const topN = opts.topN ?? 5

  const rawBands: RawBandSeries[] = []

  if (mode === 'category') {
    const cats: readonly BgpExternalTrafficCategory[] =
      filter === 'all' ? ['transit', 'ixp', 'pni'] : [filter]
    for (const cat of cats) {
      const map = pointsToRxMap(data.byCategory[cat].points)
      const { peakBps, lastBps, hasAny } = summarizeRxMap(map)
      if (!hasAny) continue
      const meta = CATEGORY_SERIES_META[cat]
      rawBands.push({
        key: cat,
        label: meta.label,
        color: meta.color,
        stubIds: data.stubs.filter((s) => s.category === cat).map((s) => s.stubId),
        valuesByTs: map,
        peakBps,
        lastBps,
      })
    }
  } else {
    const candidates = rankUpstreamCandidates(data, filter, groupBy)

    const top = candidates.slice(0, topN)
    const rest = candidates.slice(topN)
    const paletteLen = Math.max(1, UPSTREAM_SERIES_COLORS.length - 1)
    top.forEach((c, idx) => {
      rawBands.push({
        ...c,
        color: UPSTREAM_SERIES_COLORS[idx % paletteLen]!,
      })
    })
    if (rest.length > 0) {
      const mergedOther = mergeRxMaps(rest.map((r) => r.valuesByTs))
      const { peakBps, lastBps, hasAny } = summarizeRxMap(mergedOther)
      if (hasAny) {
        rawBands.push({
          key: '__other__',
          label: 'Other',
          color: UPSTREAM_SERIES_COLORS[UPSTREAM_SERIES_COLORS.length - 1]!,
          stubIds: rest.flatMap((r) => r.stubIds),
          valuesByTs: mergedOther,
          peakBps,
          lastBps,
        })
      }
    }
  }

  const scrubMap =
    mode === 'category' && filter === 'all' ? pointsToRxMap(data.byCategory.scrub.points) : new Map<number, number | null>()
  const hasPositiveScrub = [...scrubMap.values()].some((v) => v !== null && v > 0)

  const tsSet = new Set<number>()
  for (const b of rawBands) {
    for (const ts of b.valuesByTs.keys()) tsSet.add(ts)
  }
  if (hasPositiveScrub) {
    for (const ts of scrubMap.keys()) tsSet.add(ts)
  }
  const timestamps = [...tsSet].sort((a, b) => a - b)
  if (timestamps.length === 0 || (rawBands.length === 0 && !hasPositiveScrub)) return null

  const n = timestamps.length
  const bandVals: Array<Array<number | null>> = rawBands.map((b) =>
    timestamps.map((ts) => b.valuesByTs.get(ts) ?? null),
  )
  const anyPresentAt: boolean[] = timestamps.map((_, i) =>
    bandVals.some((vals) => vals[i] !== null),
  )

  const bandLows: Array<Array<number | null>> = rawBands.map(() => new Array<number | null>(n).fill(null))
  const bandHighs: Array<Array<number | null>> = rawBands.map(() => new Array<number | null>(n).fill(null))
  const totalAt: Array<number | null> = new Array<number | null>(n).fill(null)

  let maxVal = 0
  for (let i = 0; i < n; i++) {
    if (anyPresentAt[i]) {
      let acc = 0
      for (let b = 0; b < rawBands.length; b++) {
        const v = bandVals[b]![i] ?? 0
        bandLows[b]![i] = acc
        acc += v
        bandHighs[b]![i] = acc
      }
      totalAt[i] = acc
      if (acc > maxVal) maxVal = acc
    }
    if (hasPositiveScrub) {
      const sv = scrubMap.get(timestamps[i]!) ?? null
      if (sv !== null && sv > maxVal) maxVal = sv
    }
  }

  const minTs = timestamps[0]!
  const maxTs = timestamps[n - 1]!
  const spanTs = Math.max(1, maxTs - minTs)
  const yMax = niceAxisMax(maxVal)
  const plotW = Math.max(1, width - padL - padR)
  const plotH = Math.max(1, height - padT - padB)
  const baselineY = padT + plotH

  const xOf = (ts: number) => (n === 1 ? padL + plotW / 2 : padL + ((ts - minTs) / spanTs) * plotW)
  const yOf = (val: number) => padT + (1 - Math.min(1, Math.max(0, val / yMax))) * plotH
  const maxGapSec = range === 'live' ? 35 : Math.max(data.stepSec * 2.5, 60)

  const bands: StackedBand[] = rawBands.map((b, idx) => {
    const { areaPaths, topLinePaths } = buildBandPaths(
      timestamps,
      bandLows[idx]!,
      bandHighs[idx]!,
      xOf,
      yOf,
      maxGapSec,
    )
    return {
      key: b.key,
      label: b.label,
      color: b.color,
      stubIds: b.stubIds,
      areaPaths,
      topLinePaths,
      peakBps: b.peakBps,
      lastBps: b.lastBps,
    }
  })

  const totalRxPoints: Array<readonly [number, number | null]> = timestamps.map(
    (ts, i) => [ts, totalAt[i]!] as const,
  )
  const rxStats = computeSeriesStats(totalAt)

  const scrubLinePaths = hasPositiveScrub
    ? buildPathSegments(
        timestamps.map((ts) => [ts, scrubMap.get(ts) ?? null] as const),
        xOf,
        yOf,
        baselineY,
        maxGapSec,
      ).lines
    : []

  const yTicks = [0, yMax / 2, yMax].map((val) => ({ val, y: yOf(val) }))
  const xTickCount = n === 1 ? 1 : 4
  const xTicks: Array<{ ts: number; x: number; label: string }> = []
  for (let k = 0; k < xTickCount; k++) {
    const ts = xTickCount === 1 ? minTs : Math.round(minTs + (spanTs * k) / (xTickCount - 1))
    xTicks.push({ ts, x: xOf(ts), label: formatExternalTimeTick(ts, range) })
  }

  const breakdownAt = (idx: number) => {
    const i = Math.min(n - 1, Math.max(0, idx))
    const ts = timestamps[i]!
    const items: HoverBreakdownItem[] = []
    if (anyPresentAt[i]) {
      for (let b = 0; b < rawBands.length; b++) {
        const bps = bandVals[b]![i]
        if (bps !== null && bps !== undefined && bps > 0) {
          items.push({
            key: rawBands[b]!.key,
            label: rawBands[b]!.label,
            color: rawBands[b]!.color,
            bps,
          })
        }
      }
      items.sort((a, b) => b.bps - a.bps || a.label.localeCompare(b.label))
    }
    const scrubVal = hasPositiveScrub ? (scrubMap.get(ts) ?? null) : null
    return {
      ts,
      totalBps: totalAt[i]!,
      items,
      scrubBps: scrubVal,
    }
  }

  return {
    timestamps,
    minTs,
    maxTs,
    spanTs,
    yMax,
    bands,
    totalRxPoints,
    scrubLinePaths,
    rxStats,
    yTicks,
    xTicks,
    xOf,
    yOf,
    breakdownAt,
  }
}

export function buildInOutExternalSeries(
  data: BgpExternalHistoryResponse,
  filter: BgpExternalCategoryFilter,
): { points: TrafficPoint[]; rxStats: SeriesStats; txStats: SeriesStats } {
  return filter === 'all' ? data.total : data.byCategory[filter]
}
