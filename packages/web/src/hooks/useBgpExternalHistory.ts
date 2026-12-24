import { useEffect, useState } from 'react'
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import {
  HISTORY_RANGE_SPECS,
  computeSeriesStats,
  emptyBgpExternalHistory,
  sanitizeRate,
  summarizeBgpExternalTraffic,
  type BgpCategory,
  type BgpExternalHistoryResponse,
  type BgpExternalHistorySeries,
  type BgpExternalStub,
  type HistoryRange,
  type TrafficPoint,
} from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'

export type BgpExternalRange = 'live' | HistoryRange

export interface LiveBgpSnapshot {
  tsSec: number
  totalRx: number | null
  totalTx: number | null
  byCategoryRx: Record<BgpCategory, number | null>
  byCategoryTx?: Record<BgpCategory, number | null>
  byStubRx: Record<string, number | null>
  byStubTx?: Record<string, number | null>
}

export const MAX_LIVE_SAMPLES = 90

function stubRates(stub: BgpExternalStub): { rx: number | null; tx: number | null } {
  if (stub.links.length > 0) {
    const seen = new Set<string>()
    let rx: number | null = null
    let tx: number | null = null
    for (const lnk of stub.links) {
      const k = `${lnk.router.toLowerCase()}:${lnk.interface.toLowerCase()}`
      if (seen.has(k)) continue
      seen.add(k)
      const r = sanitizeRate(lnk.rxBps)
      const t = sanitizeRate(lnk.txBps)
      if (r !== null) rx = (rx ?? 0) + r
      if (t !== null) tx = (tx ?? 0) + t
    }
    return { rx, tx }
  }
  if (stub.live) {
    return { rx: sanitizeRate(stub.live.rxBps), tx: sanitizeRate(stub.live.txBps) }
  }
  return { rx: null, tx: null }
}

/**
 * Append a new 10s gNMI poll snapshot to the rolling live buffer.
 * Returns `prev` unchanged when `updatedAtIso` is invalid, duplicate, or out-of-order.
 */
export function appendLiveBgpSample(
  prev: readonly LiveBgpSnapshot[],
  stubs: readonly BgpExternalStub[],
  updatedAtIso: string,
  maxSamples: number = MAX_LIVE_SAMPLES,
): LiveBgpSnapshot[] {
  if (stubs.length === 0 || !updatedAtIso) return prev as LiveBgpSnapshot[]
  const ms = Date.parse(updatedAtIso)
  if (!Number.isFinite(ms)) return prev as LiveBgpSnapshot[]
  const tsSec = Math.floor(ms / 1000)
  if (prev.length > 0 && tsSec <= prev[prev.length - 1]!.tsSec) {
    return prev as LiveBgpSnapshot[]
  }

  const summary = summarizeBgpExternalTraffic(stubs)
  const byStubRx: Record<string, number | null> = {}
  const byStubTx: Record<string, number | null> = {}
  for (const stub of stubs) {
    const r = stubRates(stub)
    byStubRx[stub.id] = r.rx
    byStubTx[stub.id] = r.tx
  }

  const snap: LiveBgpSnapshot = {
    tsSec,
    totalRx: summary.total.rxBps,
    totalTx: summary.total.txBps,
    byCategoryRx: {
      transit: summary.byCategory.transit.rxBps,
      ixp: summary.byCategory.ixp.rxBps,
      pni: summary.byCategory.pni.rxBps,
      scrub: summary.scrub.rxBps,
    },
    byCategoryTx: {
      transit: summary.byCategory.transit.txBps,
      ixp: summary.byCategory.ixp.txBps,
      pni: summary.byCategory.pni.txBps,
      scrub: summary.scrub.txBps,
    },
    byStubRx,
    byStubTx,
  }

  const next = [...prev, snap]
  return next.length > maxSamples ? next.slice(next.length - maxSamples) : next
}

function summarizePoints(points: TrafficPoint[]) {
  return {
    points,
    rxStats: computeSeriesStats(points.map((p) => p[1])),
    txStats: computeSeriesStats(points.map((p) => p[2])),
  }
}

/** Convert client-side 10s gNMI snapshots into the shared BgpExternalHistoryResponse shape. */
export function liveBufferToHistoryResponse(
  samples: readonly LiveBgpSnapshot[],
  stubs: readonly BgpExternalStub[],
): BgpExternalHistoryResponse {
  if (samples.length === 0) return emptyBgpExternalHistory('1h', 10)

  const summary = summarizeBgpExternalTraffic(stubs)
  const totalPoints: TrafficPoint[] = samples.map((s) => [s.tsSec, s.totalRx, s.totalTx] as const)

  const catSeries = (cat: BgpCategory) =>
    summarizePoints(
      samples.map(
        (s) => [s.tsSec, s.byCategoryRx[cat] ?? null, s.byCategoryTx?.[cat] ?? null] as const,
      ),
    )

  const stubSeries: BgpExternalHistorySeries[] = stubs
    .map((stub) => {
      const pts: TrafficPoint[] = samples.map(
        (s) => [s.tsSec, s.byStubRx[stub.id] ?? null, s.byStubTx?.[stub.id] ?? null] as const,
      )
      return {
        stubId: stub.id,
        site: stub.site,
        label: stub.label,
        category: stub.category,
        asn: stub.asn,
        ...summarizePoints(pts),
      }
    })
    .sort((a, b) => (b.rxStats.max ?? -1) - (a.rxStats.max ?? -1) || a.stubId.localeCompare(b.stubId))

  return {
    available: true,
    range: '1h',
    stepSec: 10,
    source: null,
    matchedLinks: summary.total.linksWithRate,
    totalLinks: summary.total.linksTotal,
    total: summarizePoints(totalPoints),
    byCategory: {
      transit: catSeries('transit'),
      ixp: catSeries('ixp'),
      pni: catSeries('pni'),
      scrub: catSeries('scrub'),
    },
    stubs: stubSeries,
  }
}

export function bgpExternalHistoryQueryOptions(backend: Backend, range: HistoryRange) {
  return queryOptions({
    queryKey: ['history-bgp-external', backend, range] as const,
    queryFn: async ({ signal }): Promise<BgpExternalHistoryResponse> => {
      const qs = new URLSearchParams({ range })
      const res = await apiFetch(apiUrl(backend, `/telemetry/history/bgp-external?${qs.toString()}`), {
        signal,
      })
      if (res.status === 404) return emptyBgpExternalHistory(range)
      if (!res.ok) throw new Error(`bgp external history: HTTP ${res.status}`)
      return res.json()
    },
    staleTime: HISTORY_RANGE_SPECS[range].cacheTtlMs,
    placeholderData: keepPreviousData,
    retry: false,
  })
}

export function useBgpExternalHistory(range: BgpExternalRange, enabled: boolean) {
  const backend = useAppStore((s) => s.backend)
  const promRange: HistoryRange = range === 'live' ? '1h' : range
  return useQuery({
    ...bgpExternalHistoryQueryOptions(backend, promRange),
    enabled: enabled && range !== 'live',
  })
}

/** Accumulates up to MAX_LIVE_SAMPLES (15 min @ 10s) of live gNMI external traffic snapshots. */
export function useBgpLiveBuffer(
  stubs: readonly BgpExternalStub[],
  updatedAt: string,
  active: boolean,
): readonly LiveBgpSnapshot[] {
  const backend = useAppStore((s) => s.backend)
  const [samples, setSamples] = useState<LiveBgpSnapshot[]>([])

  useEffect(() => {
    setSamples([])
  }, [backend])

  useEffect(() => {
    if (!active || !updatedAt || stubs.length === 0) return
    setSamples((prev) => appendLiveBgpSample(prev, stubs, updatedAt, MAX_LIVE_SAMPLES))
  }, [active, updatedAt, stubs])

  return samples
}
