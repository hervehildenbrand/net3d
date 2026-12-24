import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { BgpMapResponse, BgpStubSessionsResponse } from '@net3d/shared'
import {
  bgpStubSessionsQueryOptions,
  bgpTelemetryQueryOptions,
  toBgpTelemetryState,
} from './useBgpTelemetry'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

const SAMPLE_RESPONSE: BgpMapResponse = {
  stubs: [
    {
      id: 'tls:transit:3356',
      site: 'tls',
      category: 'transit',
      label: 'Lumen · AS3356',
      asn: 3356,
      asns: [3356],
      routers: ['tls-edge-1'],
      interfaces: ['tls-edge-1:et-0/0/1'],
      ipv4: { received: 1, installed: 1, sent: 120 },
      ipv6: { received: 240748, installed: 240748, sent: 0 },
      sessionsUp: 2,
      sessionsTotal: 2,
      stale: false,
      scrubActive: false,
      live: { rxBps: 1_500_000_000, txBps: 600_000_000, capacityBps: 100_000_000_000, stale: false },
      links: [],
      exchanges: [],
      sessions: [],
    },
  ],
  scrubActiveCount: 0,
  updatedAt: '2026-11-29T16:00:00Z',
}

afterEach(() => vi.unstubAllGlobals())

describe('bgpTelemetryQueryOptions', () => {
  test('test_bgpTelemetryQueryOptions_polls_every_10_seconds', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(SAMPLE_RESPONSE)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const options = bgpTelemetryQueryOptions('netbox')
    expect(options.queryKey).toEqual(['bgp-telemetry', 'netbox'])
    const data = await client.fetchQuery(options)
    expect(data).toEqual(SAMPLE_RESPONSE)
    const query = client.getQueryCache().find({ queryKey: ['bgp-telemetry', 'netbox'], exact: true })!
    const interval = options.refetchInterval
    expect(typeof interval === 'function' ? interval(query as never) : interval).toBe(10_000)
    expect(options.refetchIntervalInBackground).toBe(false)
    expect(options.retry).toBe(false)
    client.clear()
  })

  test('test_bgpTelemetryQueryOptions_fetches_backend_prefixed_url', async () => {
    const fetchMock = vi.fn(async () => response({ stubs: [], scrubActiveCount: 0, updatedAt: '' }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await client.fetchQuery(bgpTelemetryQueryOptions('infrahub'))
    expect(fetchMock).toHaveBeenCalledWith('/api-infrahub/telemetry/bgp', expect.anything())
    client.clear()
  })

  test('test_bgpTelemetryQueryOptions_404_degrades_to_empty_response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'not found' }, 404)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const data = await client.fetchQuery(bgpTelemetryQueryOptions('netbox'))
    expect(data).toEqual({ stubs: [], scrubActiveCount: 0, updatedAt: '' })
    client.clear()
  })

  test('test_bgpTelemetryQueryOptions_http_503_rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 503)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await expect(client.fetchQuery(bgpTelemetryQueryOptions('netbox'))).rejects.toThrow('HTTP 503')
    client.clear()
  })
})

describe('toBgpTelemetryState', () => {
  test('test_toBgpTelemetryState_returns_empty_on_undefined_or_error', () => {
    expect(toBgpTelemetryState(undefined, false)).toEqual({
      stubs: [],
      scrubActiveCount: 0,
      hasBgp: false,
      isLoading: false,
      isError: false,
    })
    expect(toBgpTelemetryState(SAMPLE_RESPONSE, true)).toEqual({
      stubs: [],
      scrubActiveCount: 0,
      hasBgp: false,
      isLoading: false,
      isError: true,
    })
  })

  test('test_toBgpTelemetryState_exposes_stubs_and_scrub_alert_count', () => {
    const state = toBgpTelemetryState({ ...SAMPLE_RESPONSE, scrubActiveCount: 1 }, false)
    expect(state.stubs).toHaveLength(1)
    expect(state.scrubActiveCount).toBe(1)
    expect(state.hasBgp).toBe(true)
    expect(state.isLoading).toBe(false)
    expect(state.isError).toBe(false)
  })

  test('test_toBgpTelemetryState_propagatesIsLoading', () => {
    expect(toBgpTelemetryState(undefined, false, true)).toEqual({
      stubs: [],
      scrubActiveCount: 0,
      hasBgp: false,
      isLoading: true,
      isError: false,
    })
    expect(toBgpTelemetryState(SAMPLE_RESPONSE, false, false)).toMatchObject({
      hasBgp: true,
      isLoading: false,
      isError: false,
    })
    expect(toBgpTelemetryState(undefined, true, false)).toMatchObject({
      hasBgp: false,
      isLoading: false,
      isError: true,
    })
  })

  test('test_toBgpTelemetryState_transientErrorWithCachedData_retainsStubsAndFlagsError', () => {
    const retained = toBgpTelemetryState(SAMPLE_RESPONSE, true, false, true)
    expect(retained.stubs).toEqual(SAMPLE_RESPONSE.stubs)
    expect(retained.hasBgp).toBe(true)
    expect(retained.isLoading).toBe(false)
    expect(retained.isError).toBe(true)

    // Beyond grace (retainOnError = false): reverts to empty fallback
    const cleared = toBgpTelemetryState(SAMPLE_RESPONSE, true, false, false)
    expect(cleared.stubs).toEqual([])
    expect(cleared.hasBgp).toBe(false)
    expect(cleared.isError).toBe(true)
  })

  test('test_useBgpTelemetry_pausedTrue_preservesCachedStubs', () => {
    const activeOpts = bgpTelemetryQueryOptions('netbox', false)
    const pausedOpts = bgpTelemetryQueryOptions('netbox', true)
    expect(activeOpts.refetchInterval).toBe(10_000)
    expect(pausedOpts.refetchInterval).toBe(false)
    expect(pausedOpts.queryKey).toEqual(activeOpts.queryKey)
  })
})

describe('bgpStubSessionsQueryOptions', () => {
  test('test_bgpStubSessionsQueryOptions_encodesStubId_andCaches60s', async () => {
    const body: BgpStubSessionsResponse = {
      stubId: 'fra2:ixp:DE-CIX',
      sessions: [],
      source: 'napalm',
      updatedAt: '2026-11-29T21:00:00Z',
    }
    const fetchMock = vi.fn(async () => response(body))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const opts = bgpStubSessionsQueryOptions('netbox', 'fra2:ixp:DE-CIX')
    expect(opts.queryKey).toEqual(['bgp-stub-sessions', 'netbox', 'fra2:ixp:DE-CIX'])
    expect(opts.staleTime).toBe(60_000)
    expect(opts.retry).toBe(false)
    const data = await client.fetchQuery(opts)
    expect(data).toEqual(body)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/telemetry/bgp/stubs/fra2%3Aixp%3ADE-CIX/sessions',
      expect.anything(),
    )
    client.clear()
  })

  test('test_bgpStubSessionsQueryOptions_httpError_rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'unreachable' }, 503)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await expect(client.fetchQuery(bgpStubSessionsQueryOptions('netbox', 'fra2:ixp:DE-CIX'))).rejects.toThrow(
      'HTTP 503',
    )
    client.clear()
  })
})
