/**
 * Global BGP external traffic aggregation and upstream ranking helpers.
 * Aggregates Transit + IXP + PNI into one deduplicated global view while
 * keeping DDoS scrubbing isolated so diverted traffic is never double-counted.
 */

import type { BgpCategory, BgpExternalStub } from './bgp'
import {
  HISTORY_RANGE_SPECS,
  computeSeriesStats,
  sanitizeRate,
  type HistoryRange,
  type SeriesStats,
  type TrafficHistorySource,
  type TrafficPoint,
} from './history'
import { avgPacketBytes } from './linkhealth'
import { isBgpStubDown } from './mapalarms'

export type BgpExternalTrafficCategory = 'transit' | 'ixp' | 'pni'
export type BgpExternalCategoryFilter = 'all' | BgpExternalTrafficCategory
export type BgpExternalGroupBy = 'pop' | 'provider'

export const EXTERNAL_TRAFFIC_CATEGORIES: readonly BgpExternalTrafficCategory[] = ['transit', 'ixp', 'pni']

export interface BgpRateTotals {
  rxBps: number | null
  txBps: number | null
  capacityBps: number | null
  rxPps: number | null
  txPps: number | null
  avgRxPktBytes: number | null
  utilPct: number | null
  linksTotal: number
  linksWithRate: number
  staleLinks: number
  allStale: boolean
}

export interface BgpScrubSummary {
  activeCount: number
  rxBps: number | null
  txBps: number | null
  activeStubs: Array<{ id: string; site: string; label: string; peakBps: number | null }>
}

export interface BgpExternalTrafficSummary {
  total: BgpRateTotals
  byCategory: Record<BgpExternalTrafficCategory, BgpRateTotals>
  categoryStubCounts: Record<BgpExternalTrafficCategory, number>
  scrub: BgpScrubSummary
}

export interface BgpUpstreamRow {
  key: string
  label: string
  category: BgpExternalTrafficCategory
  sites: string[]
  asn: number | null
  stubIds: string[]
  primaryStubId: string
  rxBps: number | null
  txBps: number | null
  capacityBps: number | null
  rxPps: number | null
  utilPct: number | null
  sharePct: number | null
  stale: boolean
  isDown: boolean
  subRows?: BgpUpstreamRow[]
}

export interface BgpExternalHistorySeries {
  stubId: string
  site: string
  label: string
  category: BgpCategory
  asn: number | null
  points: TrafficPoint[]
  rxStats: SeriesStats
  txStats: SeriesStats
}

export interface BgpExternalHistoryResponse {
  available: boolean
  range: HistoryRange
  stepSec: number
  source: TrafficHistorySource | null
  matchedLinks: number
  totalLinks: number
  total: { points: TrafficPoint[]; rxStats: SeriesStats; txStats: SeriesStats }
  byCategory: Record<BgpCategory, { points: TrafficPoint[]; rxStats: SeriesStats; txStats: SeriesStats }>
  stubs: BgpExternalHistorySeries[]
}

export function emptyBgpExternalHistory(
  range: HistoryRange,
  stepSec: number = HISTORY_RANGE_SPECS[range].stepSec,
): BgpExternalHistoryResponse {
  const emptyBucket = () => ({
    points: [] as TrafficPoint[],
    rxStats: computeSeriesStats([]),
    txStats: computeSeriesStats([]),
  })
  return {
    available: false,
    range,
    stepSec,
    source: null,
    matchedLinks: 0,
    totalLinks: 0,
    total: emptyBucket(),
    byCategory: {
      transit: emptyBucket(),
      ixp: emptyBucket(),
      pni: emptyBucket(),
      scrub: emptyBucket(),
    },
    stubs: [],
  }
}

function isExternalTrafficCategory(cat: BgpCategory): cat is BgpExternalTrafficCategory {
  return cat === 'transit' || cat === 'ixp' || cat === 'pni'
}

function validPositive(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

function addOpt(acc: number | null, val: number | null): number | null {
  if (val === null) return acc
  return acc === null ? val : acc + val
}

function aggregateStubBucket(stubs: readonly BgpExternalStub[]): BgpRateTotals {
  const seenPorts = new Set<string>()
  const seenFallbackStubs = new Set<string>()
  let rxBps: number | null = null
  let rxBpsWithPps: number | null = null
  let txBps: number | null = null
  let capacityBps: number | null = null
  let rxPps: number | null = null
  let txPps: number | null = null
  let linksTotal = 0
  let linksWithRate = 0
  let staleLinks = 0

  for (const stub of stubs) {
    if (stub.links.length > 0) {
      for (const link of stub.links) {
        const key = `${link.router.toLowerCase()}:${link.interface.toLowerCase()}`
        if (seenPorts.has(key)) continue
        seenPorts.add(key)

        linksTotal += 1
        const rx = sanitizeRate(link.rxBps)
        const tx = sanitizeRate(link.txBps)
        const cap = validPositive(link.capacityBps)
        const lRxPps = sanitizeRate(link.health?.rxPps)
        const lTxPps = sanitizeRate(link.health?.txPps)

        if (rx !== null || tx !== null) linksWithRate += 1
        if (link.stale) staleLinks += 1

        rxBps = addOpt(rxBps, rx)
        if (rx !== null && lRxPps !== null) rxBpsWithPps = addOpt(rxBpsWithPps, rx)
        txBps = addOpt(txBps, tx)
        capacityBps = addOpt(capacityBps, cap)
        rxPps = addOpt(rxPps, lRxPps)
        txPps = addOpt(txPps, lTxPps)
      }
    } else if (stub.live) {
      if (seenFallbackStubs.has(stub.id)) continue
      seenFallbackStubs.add(stub.id)

      linksTotal += 1
      const rx = sanitizeRate(stub.live.rxBps)
      const tx = sanitizeRate(stub.live.txBps)
      const cap = validPositive(stub.live.capacityBps)
      if (rx !== null || tx !== null) linksWithRate += 1
      if (stub.live.stale || stub.stale) staleLinks += 1

      rxBps = addOpt(rxBps, rx)
      txBps = addOpt(txBps, tx)
      capacityBps = addOpt(capacityBps, cap)
    }
  }

  const peakBps = rxBps !== null || txBps !== null ? Math.max(rxBps ?? 0, txBps ?? 0) : null
  const utilPct = capacityBps !== null && capacityBps > 0 && peakBps !== null ? (peakBps / capacityBps) * 100 : null

  return {
    rxBps,
    txBps,
    capacityBps,
    rxPps,
    txPps,
    avgRxPktBytes: avgPacketBytes(rxBpsWithPps, rxPps),
    utilPct,
    linksTotal,
    linksWithRate,
    staleLinks,
    allStale: linksTotal > 0 && staleLinks === linksTotal,
  }
}

export function bgpProviderKey(stub: Pick<BgpExternalStub, 'category' | 'asn' | 'label'>): string {
  const normLabel = stub.label.trim().toLowerCase()
  if (stub.category === 'ixp') return `ixp:${normLabel}`
  if (stub.asn !== null) return `${stub.category}:as${stub.asn}`
  return `${stub.category}:${normLabel}`
}

export function bgpProviderLabel(stub: Pick<BgpExternalStub, 'category' | 'asn' | 'label'>): string {
  const trimmed = stub.label.trim()
  if (trimmed) return trimmed
  return stub.asn !== null ? `AS${stub.asn}` : 'Unknown'
}

export function summarizeBgpExternalTraffic(stubs: readonly BgpExternalStub[]): BgpExternalTrafficSummary {
  const externalStubs: BgpExternalStub[] = []
  const buckets: Record<BgpExternalTrafficCategory, BgpExternalStub[]> = {
    transit: [],
    ixp: [],
    pni: [],
  }
  const activeScrubStubs: BgpExternalStub[] = []

  for (const stub of stubs) {
    if (isExternalTrafficCategory(stub.category)) {
      externalStubs.push(stub)
      buckets[stub.category].push(stub)
    } else if (stub.category === 'scrub' && stub.scrubActive) {
      activeScrubStubs.push(stub)
    }
  }

  const scrubTotals = aggregateStubBucket(activeScrubStubs)
  const activeStubs = activeScrubStubs
    .map((stub) => {
      const t = aggregateStubBucket([stub])
      const peakBps = t.rxBps !== null || t.txBps !== null ? Math.max(t.rxBps ?? 0, t.txBps ?? 0) : null
      return { id: stub.id, site: stub.site, label: stub.label, peakBps }
    })
    .sort((a, b) => (b.peakBps ?? -1) - (a.peakBps ?? -1) || a.id.localeCompare(b.id))

  return {
    total: aggregateStubBucket(externalStubs),
    byCategory: {
      transit: aggregateStubBucket(buckets.transit),
      ixp: aggregateStubBucket(buckets.ixp),
      pni: aggregateStubBucket(buckets.pni),
    },
    categoryStubCounts: {
      transit: buckets.transit.length,
      ixp: buckets.ixp.length,
      pni: buckets.pni.length,
    },
    scrub: {
      activeCount: activeScrubStubs.length,
      rxBps: scrubTotals.rxBps,
      txBps: scrubTotals.txBps,
      activeStubs,
    },
  }
}

function compareRows(a: BgpUpstreamRow, b: BgpUpstreamRow): number {
  return (
    (b.rxBps ?? -1) - (a.rxBps ?? -1) ||
    (b.txBps ?? -1) - (a.txBps ?? -1) ||
    a.label.localeCompare(b.label) ||
    a.key.localeCompare(b.key)
  )
}

function computeSharePct(rxBps: number | null, scopeTotalRx: number | null): number | null {
  if (rxBps === null || scopeTotalRx === null || scopeTotalRx <= 0) return null
  return (rxBps / scopeTotalRx) * 100
}

function buildPopRow(stub: BgpExternalStub, category: BgpExternalTrafficCategory, scopeTotalRx: number | null): BgpUpstreamRow {
  const t = aggregateStubBucket([stub])
  return {
    key: stub.id,
    label: stub.label,
    category,
    sites: [stub.site],
    asn: stub.asn,
    stubIds: [stub.id],
    primaryStubId: stub.id,
    rxBps: t.rxBps,
    txBps: t.txBps,
    capacityBps: t.capacityBps,
    rxPps: t.rxPps,
    utilPct: t.utilPct,
    sharePct: computeSharePct(t.rxBps, scopeTotalRx),
    stale: t.linksTotal > 0 ? t.allStale : stub.stale,
    isDown: isBgpStubDown(stub),
  }
}

export function rankBgpUpstreams(
  stubs: readonly BgpExternalStub[],
  opts?: { filter?: BgpExternalCategoryFilter; groupBy?: BgpExternalGroupBy },
): BgpUpstreamRow[] {
  const filter = opts?.filter ?? 'all'
  const groupBy = opts?.groupBy ?? 'pop'

  const scoped = stubs.filter(
    (s): s is BgpExternalStub & { category: BgpExternalTrafficCategory } =>
      isExternalTrafficCategory(s.category) && (filter === 'all' || s.category === filter),
  )

  const scopeTotalRx = aggregateStubBucket(scoped).rxBps

  if (groupBy === 'pop') {
    return scoped.map((s) => buildPopRow(s, s.category, scopeTotalRx)).sort(compareRows)
  }

  const groups = new Map<string, Array<BgpExternalStub & { category: BgpExternalTrafficCategory }>>()
  for (const stub of scoped) {
    const k = bgpProviderKey(stub)
    const list = groups.get(k) ?? []
    list.push(stub)
    groups.set(k, list)
  }

  const rows: BgpUpstreamRow[] = []
  for (const [key, members] of groups) {
    const memberPairs = members
      .map((stub) => ({ stub, row: buildPopRow(stub, stub.category, scopeTotalRx) }))
      .sort((a, b) => compareRows(a.row, b.row))

    const orderedStubs = memberPairs.map((p) => p.stub)
    const orderedSubRows = memberPairs.map((p) => p.row)
    const primary = orderedStubs[0]!
    const totals = aggregateStubBucket(orderedStubs)
    const sites = [...new Set(orderedStubs.map((s) => s.site))]

    rows.push({
      key,
      label: bgpProviderLabel(primary),
      category: primary.category,
      sites,
      asn: primary.asn,
      stubIds: orderedStubs.map((s) => s.id),
      primaryStubId: primary.id,
      rxBps: totals.rxBps,
      txBps: totals.txBps,
      capacityBps: totals.capacityBps,
      rxPps: totals.rxPps,
      utilPct: totals.utilPct,
      sharePct: computeSharePct(totals.rxBps, scopeTotalRx),
      stale: totals.linksTotal > 0 ? totals.allStale : orderedStubs.every((s) => s.stale),
      isDown: orderedStubs.some((s) => isBgpStubDown(s)),
      ...(orderedSubRows.length > 1 ? { subRows: orderedSubRows } : {}),
    })
  }

  return rows.sort(compareRows)
}
