import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  HISTORY_RANGE_SPECS,
  computeSeriesStats,
  type BgpExternalHistoryResponse,
  type BgpExternalStub,
} from '@net3d/shared'
import {
  MAX_LIVE_SAMPLES,
  appendLiveBgpSample,
  bgpExternalHistoryQueryOptions,
  liveBufferToHistoryResponse,
} from './useBgpExternalHistory'

const G = 1_000_000_000

function makeStub(overrides: Partial<BgpExternalStub> & Pick<BgpExternalStub, 'id' | 'site' | 'category' | 'label'>): BgpExternalStub {
  return {
    asn: null,
    asns: [],
    routers: [],
    interfaces: [],
    ipv4: null,
    ipv6: null,
    sessionsUp: 1,
    sessionsTotal: 1,
    stale: false,
    scrubActive: false,
    live: null,
    links: [],
    exchanges: [],
    sessions: [],
    ...overrides,
  }
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

afterEach(() => vi.unstubAllGlobals())

describe('useBgpExternalHistory', () => {
  test('test_bgpExternalHistoryQueryOptions_fetchesBackendPrefixedUrlAndCachesByRange', async () => {
    const sample: BgpExternalHistoryResponse = {
      available: true,
      range: '6h',
      stepSec: 120,
      source: 'netstatex',
      matchedLinks: 2,
      totalLinks: 2,
      total: { points: [[1700000000, 50 * G, 10 * G]], rxStats: computeSeriesStats([50 * G]), txStats: computeSeriesStats([10 * G]) },
      byCategory: {
        transit: { points: [[1700000000, 50 * G, 10 * G]], rxStats: computeSeriesStats([50 * G]), txStats: computeSeriesStats([10 * G]) },
        ixp: { points: [], rxStats: computeSeriesStats([]), txStats: computeSeriesStats([]) },
        pni: { points: [], rxStats: computeSeriesStats([]), txStats: computeSeriesStats([]) },
        scrub: { points: [], rxStats: computeSeriesStats([]), txStats: computeSeriesStats([]) },
      },
      stubs: [],
    }
    const fetchMock = vi.fn(async () => response(sample))
    vi.stubGlobal('fetch', fetchMock)

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const opts = bgpExternalHistoryQueryOptions('infrahub', '6h')

    expect(opts.queryKey).toEqual(['history-bgp-external', 'infrahub', '6h'])
    expect(opts.staleTime).toBe(HISTORY_RANGE_SPECS['6h'].cacheTtlMs)
    expect(opts.retry).toBe(false)

    const data = await client.fetchQuery(opts)
    expect(data).toEqual(sample)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api-infrahub/telemetry/history/bgp-external?range=6h',
      expect.anything(),
    )
    client.clear()
  })

  test('test_bgpExternalHistoryQueryOptions_404_degradesToUnavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'not found' }, 404)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const data = await client.fetchQuery(bgpExternalHistoryQueryOptions('netbox', '1h'))

    expect(data.available).toBe(false)
    expect(data.range).toBe('1h')
    expect(data.stepSec).toBe(HISTORY_RANGE_SPECS['1h'].stepSec)
    expect(data.matchedLinks).toBe(0)
    expect(data.totalLinks).toBe(0)
    expect(data.total.points).toEqual([])
    expect(data.stubs).toEqual([])
    client.clear()
  })

  test('test_appendLiveBgpSample_dedupsSameTimestampAndCapsAtMaxSamples', () => {
    expect(MAX_LIVE_SAMPLES).toBe(90)

    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        live: { rxBps: 40 * G, txBps: 5 * G, capacityBps: 100 * G, stale: false },
      }),
    ]

    let buf = appendLiveBgpSample([], stubs, '2026-12-12T10:00:00Z')
    expect(buf).toHaveLength(1)
    // Repeated identical updatedAt must NOT duplicate
    const same = appendLiveBgpSample(buf, stubs, '2026-12-12T10:00:00Z')
    expect(same).toBe(buf)
    expect(same).toHaveLength(1)

    // 95 distinct timestamps keep only last 90
    const baseMs = Date.parse('2026-12-12T10:00:00Z')
    buf = []
    for (let i = 0; i < 95; i++) {
      const iso = new Date(baseMs + i * 10_000).toISOString()
      buf = appendLiveBgpSample(buf, stubs, iso)
    }
    expect(buf).toHaveLength(90)
    expect(buf[0]!.tsSec).toBe(Math.floor((baseMs + 5 * 10_000) / 1000))
    expect(buf[buf.length - 1]!.tsSec).toBe(Math.floor((baseMs + 94 * 10_000) / 1000))
  })

  test('test_liveBufferToHistoryResponse_buildsAlignedTotalCategoryAndStubSeries', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        live: { rxBps: 60 * G, txBps: 10 * G, capacityBps: 100 * G, stale: false },
      }),
      makeStub({
        id: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        label: 'DE-CIX',
        live: { rxBps: 20 * G, txBps: 5 * G, capacityBps: 100 * G, stale: false },
      }),
      makeStub({
        id: 'tls:scrub:64400',
        site: 'tls',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        scrubActive: true,
        live: { rxBps: 30 * G, txBps: 30 * G, capacityBps: 100 * G, stale: false },
      }),
    ]

    let buf = appendLiveBgpSample([], stubs, '2026-12-12T10:00:00Z')
    buf = appendLiveBgpSample(buf, stubs, '2026-12-12T10:00:10Z')
    buf = appendLiveBgpSample(buf, stubs, '2026-12-12T10:00:20Z')

    const res = liveBufferToHistoryResponse(buf, stubs)

    expect(res.available).toBe(true)
    expect(res.stepSec).toBe(10)
    expect(res.total.points).toHaveLength(3)
    expect(res.total.points[0]![1]).toBe(80 * G) // Transit + IXP only, NOT scrub
    expect(res.total.points[0]![2]).toBe(15 * G)
    expect(res.total.rxStats.max).toBe(80 * G)
    expect(res.byCategory.transit.points[0]![1]).toBe(60 * G)
    expect(res.byCategory.ixp.points[0]![1]).toBe(20 * G)
    expect(res.byCategory.scrub.points[0]![1]).toBe(30 * G)
    expect(res.stubs).toHaveLength(3)
    expect(res.stubs[0]!.stubId).toBe('ams:transit:1299')
    expect(res.stubs[0]!.points).toHaveLength(3)
  })
})
