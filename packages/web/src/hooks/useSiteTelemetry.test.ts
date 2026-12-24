import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { normalizeCompactSiteTelemetry, siteTelemetryPoll, siteTelemetryQueryOptions, useSiteTelemetryState } from './useSiteTelemetry'
import { useSiteDevicesTelemetry } from './useSiteDevicesTelemetry'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

afterEach(() => vi.unstubAllGlobals())

describe('siteTelemetryPoll', () => {
  const at = (devices?: Record<string, unknown>) => ({ state: { data: devices && { devices } } })

  test('test_siteTelemetryPoll_emptyAnswer_slowsDownInsteadOfStopping', () => {
    expect(siteTelemetryPoll(2_000)(at({}))).toBe(60_000)
    expect(siteTelemetryPoll(2_000)(at({ r1: {} }))).toBe(2_000)
    expect(siteTelemetryPoll(2_000)(at())).toBe(2_000)
  })

  test('test_siteTelemetryHooks_emptyAnswer_bothPollSlowly', () => {
    const client = new QueryClient()
    const Probe = () => {
      useSiteTelemetryState('ams', true)
      useSiteDevicesTelemetry('ams', true)
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
    const intervals = client.getQueryCache().getAll().map((q) => {
      const { refetchInterval } = q.options as { refetchInterval?: (q: unknown) => unknown }
      return refetchInterval?.(at({}))
    })
    expect(intervals).toEqual([60_000, 60_000])
    client.clear()
  })
})

describe('siteTelemetryQueryOptions', () => {
  test('test_siteTelemetryQueryOptions_monitored_site_polls_every_2_seconds', async () => {
    const body = { devices: { r1: { 'et-0/0/0': { rxBps: 1, txBps: 1, capacityBps: 100, stale: false } } } }
    vi.stubGlobal('fetch', vi.fn(async () => response(body)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const options = siteTelemetryQueryOptions('netbox', 'ams')
    expect(options.queryKey).toEqual(['telemetry', 'netbox', 'ams'])
    await client.fetchQuery(options)
    const query = client.getQueryCache().find({ queryKey: ['telemetry', 'netbox', 'ams'], exact: true })!
    const interval = options.refetchInterval
    expect(typeof interval === 'function' ? interval(query as never) : interval).toBe(2_000)
    client.clear()
  })

  test('test_siteTelemetryQueryOptions_no_monitored_devices_stops_polling', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ devices: {} })))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const options = siteTelemetryQueryOptions('netbox', 'ams')
    await client.fetchQuery(options)
    const query = client.getQueryCache().find({ queryKey: ['telemetry', 'netbox', 'ams'], exact: true })!
    const interval = options.refetchInterval
    expect(typeof interval === 'function' ? interval(query as never) : interval).toBe(false)
    client.clear()
  })

  test('test_siteTelemetryQueryOptions_fetches_backend_prefixed_encoded_url', async () => {
    const fetchMock = vi.fn(async () => response({ devices: {} }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await client.fetchQuery(siteTelemetryQueryOptions('infrahub', 'a b'))
    expect(fetchMock).toHaveBeenCalledWith('/api-infrahub/telemetry/sites/a%20b?compact=1', expect.anything())
    client.clear()
  })

  test('test_normalizeCompactSiteTelemetry_omittedFields_matchFullLiveIfaceExactSemantics', async () => {
    const compactWire = {
      devices: {
        r1: {
          'et-0/0/0': { rxBps: 1000, txBps: 0, capacityBps: 100_000_000_000 },
          'et-0/0/1': { operState: 'DOWN' },
          'et-0/0/2': { stale: true },
        },
      },
    }
    const normalized = normalizeCompactSiteTelemetry(compactWire as never)
    expect(normalized.devices.r1!['et-0/0/0']).toEqual({
      rxBps: 1000,
      txBps: 0,
      capacityBps: 100_000_000_000,
      stale: false,
    })
    // Strict === null checks (like liveTelemetry.ts:108) must see null, never undefined
    expect(normalized.devices.r1!['et-0/0/1']!.rxBps).toBeNull()
    expect(normalized.devices.r1!['et-0/0/1']!.txBps).toBeNull()
    expect(normalized.devices.r1!['et-0/0/1']!.capacityBps).toBeNull()
    expect(normalized.devices.r1!['et-0/0/1']!.stale).toBe(false)
    expect(normalized.devices.r1!['et-0/0/2']!.stale).toBe(true)
    expect(normalized.devices.r1!['et-0/0/2']!.rxBps).toBeNull()

    // Query fetch integrates normalization automatically
    vi.stubGlobal('fetch', vi.fn(async () => response(compactWire)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const fetched = await client.fetchQuery(siteTelemetryQueryOptions('netbox', 'ams1'))
    expect(fetched.devices.r1!['et-0/0/1']!.rxBps).toBeNull()
    expect(fetched.devices.r1!['et-0/0/0']!.stale).toBe(false)
    client.clear()
  })

  test('test_siteTelemetryQueryOptions_http_error_rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 503)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await expect(client.fetchQuery(siteTelemetryQueryOptions('netbox', 'ams'))).rejects.toThrow('HTTP 503')
    client.clear()
  })

  test('test_siteTelemetryQueryOptions_error_without_data_keeps_polling', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down') }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const options = siteTelemetryQueryOptions('netbox', 'ams')
    await client.fetchQuery(options).catch(() => {})
    const query = client.getQueryCache().find({ queryKey: ['telemetry', 'netbox', 'ams'], exact: true })!
    expect(query.state.data).toBeUndefined()
    const interval = options.refetchInterval
    expect(typeof interval === 'function' ? interval(query as never) : interval).toBe(2_000)
    client.clear()
  })
})
