import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { LinkReliabilityDetailResponse, LinkReliabilityResponse } from '@net3d/shared'
import {
  linkReliabilityDetailQueryOptions,
  linkReliabilityQueryOptions,
  useLinkReliability,
  useLinkReliabilityDetail,
  type LinkReliabilityDetailState,
  type LinkReliabilityState,
} from './useLinkReliability'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

const SAMPLE_SUMMARY: LinkReliabilityResponse = {
  window: '30d',
  generatedAt: '2026-12-08T16:00:00Z',
  retentionDays: 30,
  fleet: {
    linkCount: 1,
    observedLinkCount: 1,
    availabilityPct: 99.98,
    grade: 'three-nines',
    meetingFourNines: 0,
    flappingLinks: 0,
    downLinks: 0,
    maintLinks: 0,
    totalFlaps: 1,
    worstLinkId: 'cid:CID-1',
  },
  carriers: [],
  links: [],
}

const SAMPLE_DETAIL: LinkReliabilityDetailResponse = {
  window: '7d',
  generatedAt: '2026-12-08T16:00:00Z',
  items: [{ id: 'cid:CID-1', buckets: [], outages: [] }],
}

afterEach(() => vi.unstubAllGlobals())

describe('linkReliabilityQueryOptions', () => {
  test('test_linkReliabilityQueryOptions_usesBackendPrefixWindowAndPollCadence', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(SAMPLE_SUMMARY))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const ambientOpts = linkReliabilityQueryOptions('netbox', '30d')
    expect(ambientOpts.queryKey).toEqual(['link-reliability', 'netbox', '30d'])
    expect(ambientOpts.refetchInterval).toBe(60_000)
    expect(ambientOpts.refetchIntervalInBackground).toBe(false)
    expect(ambientOpts.retry).toBe(false)

    const fastOpts = linkReliabilityQueryOptions('infrahub', '7d', { fastPoll: true })
    expect(fastOpts.queryKey).toEqual(['link-reliability', 'infrahub', '7d'])
    expect(fastOpts.refetchInterval).toBe(30_000)

    const pausedOpts = linkReliabilityQueryOptions('netbox', '30d', { paused: true, fastPoll: true })
    expect(pausedOpts.refetchInterval).toBe(false)
    expect(pausedOpts.queryKey).toEqual(ambientOpts.queryKey)

    const data = await client.fetchQuery(fastOpts)
    expect(data).toEqual(SAMPLE_SUMMARY)
    expect(fetchMock).toHaveBeenCalledWith('/api-infrahub/telemetry/reliability?window=7d', expect.anything())
    client.clear()
  })

  test('test_linkReliabilityQueryOptions_handles404GracefullyAndThrowsOn503', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'not_found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ error: 'unavailable' }, 503))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const missing = await client.fetchQuery(linkReliabilityQueryOptions('netbox', '24h'))
    expect(missing).toBeNull()

    await expect(client.fetchQuery(linkReliabilityQueryOptions('netbox', '7d'))).rejects.toThrow('HTTP 503')
    client.clear()
  })
})

describe('linkReliabilityDetailQueryOptions', () => {
  test('test_linkReliabilityDetailQueryOptions_sortsDedupesCapsAt12EncodesUrlAndHandles404', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(SAMPLE_DETAIL))
      .mockResolvedValueOnce(jsonResponse({ error: 'not_found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 503))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const rawIds = [
      'z:1',
      'a:1',
      'a:1',
      'b:1',
      'c:1',
      'd:1',
      'e:1',
      'f:1',
      'g:1',
      'h:1',
      'i:1',
      'j:1',
      'k:1',
      'l:1',
      ' ',
    ]
    const opts = linkReliabilityDetailQueryOptions('infrahub', rawIds, '7d')
    const expectedIds = ['a:1', 'b:1', 'c:1', 'd:1', 'e:1', 'f:1', 'g:1', 'h:1', 'i:1', 'j:1', 'k:1', 'l:1']
    expect(opts.queryKey).toEqual(['link-reliability-detail', 'infrahub', '7d', expectedIds.join(',')])
    expect(opts.retry).toBe(false)

    const data = await client.fetchQuery(opts)
    expect(data).toEqual(SAMPLE_DETAIL)
    expect(fetchMock).toHaveBeenCalledWith(
      `/api-infrahub/telemetry/reliability/link?ids=${encodeURIComponent(expectedIds.join(','))}&window=7d`,
      expect.anything(),
    )

    const notFound = await client.fetchQuery(linkReliabilityDetailQueryOptions('netbox', ['cid:X'], '30d'))
    expect(notFound).toBeNull()

    await expect(
      client.fetchQuery(linkReliabilityDetailQueryOptions('netbox', ['cid:Y'], '30d')),
    ).rejects.toThrow('HTTP 503')

    // Empty ids short-circuits without issuing a fetch
    const callsBeforeEmpty = fetchMock.mock.calls.length
    const emptyRes = await client.fetchQuery(linkReliabilityDetailQueryOptions('netbox', [], '30d'))
    expect(emptyRes).toBeNull()
    expect(fetchMock.mock.calls.length).toBe(callsBeforeEmpty)

    client.clear()
  })
})

describe('useLinkReliability and useLinkReliabilityDetail hooks', () => {
  function SummaryProbe({
    enabled,
    onResult,
  }: {
    enabled: boolean
    onResult: (s: LinkReliabilityState) => void
  }) {
    onResult(useLinkReliability('30d', enabled))
    return null
  }

  function DetailProbe({
    ids,
    enabled,
    onResult,
  }: {
    ids: readonly string[]
    enabled: boolean
    onResult: (s: LinkReliabilityDetailState) => void
  }) {
    onResult(useLinkReliabilityDetail(ids, '7d', enabled))
    return null
  }

  test('test_useLinkReliability_exposesUndefinedOn404AndRetainsWithinGrace', () => {
    const opts = linkReliabilityQueryOptions('netbox', '30d')

    // 404 cached as null -> hook exposes data: undefined, isError: false
    const c404 = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    c404.setQueryData(opts.queryKey, null)
    let state404: LinkReliabilityState | undefined
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: c404 },
        createElement(SummaryProbe, { enabled: true, onResult: (s) => (state404 = s) }),
      ),
    )
    expect(state404?.data).toBeUndefined()
    expect(state404?.isError).toBe(false)
    c404.clear()

    // Error within grace retains cached summary; 3rd failure drops it
    const makeErrClient = (errorUpdateCount: number) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      client.setQueryData(opts.queryKey, SAMPLE_SUMMARY)
      const q = client.getQueryCache().find({ queryKey: opts.queryKey, exact: true })!
      q.setState({
        data: SAMPLE_SUMMARY,
        dataUpdatedAt: 0,
        status: 'error',
        error: new Error('transient'),
        errorUpdateCount,
        errorUpdatedAt: Date.now(),
      })
      return client
    }

    let retained: LinkReliabilityState | undefined
    const c2 = makeErrClient(2)
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: c2 },
        createElement(SummaryProbe, { enabled: true, onResult: (s) => (retained = s) }),
      ),
    )
    expect(retained?.data).toEqual(SAMPLE_SUMMARY)
    expect(retained?.isError).toBe(true)
    c2.clear()

    let dropped: LinkReliabilityState | undefined
    const c3 = makeErrClient(3)
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: c3 },
        createElement(SummaryProbe, { enabled: true, onResult: (s) => (dropped = s) }),
      ),
    )
    expect(dropped?.data).toBeUndefined()
    expect(dropped?.isError).toBe(true)
    c3.clear()

    // Detail hook maps 404 null to undefined
    const dOpts = linkReliabilityDetailQueryOptions('netbox', ['cid:CID-1'], '7d')
    const cDetail = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    cDetail.setQueryData(dOpts.queryKey, null)
    let detailState: LinkReliabilityDetailState | undefined
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: cDetail },
        createElement(DetailProbe, {
          ids: ['cid:CID-1'],
          enabled: true,
          onResult: (s) => (detailState = s),
        }),
      ),
    )
    expect(detailState?.data).toBeUndefined()
    expect(detailState?.isError).toBe(false)
    cDetail.clear()
  })
})
