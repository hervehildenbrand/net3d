import { afterEach, describe, expect, test, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import type { SiteLldp } from '@net3d/shared'
import { fetchSiteLldp, siteLldpQueryOptions, siteLldpToDiscovery } from './useLldpDiscovery'
import { BusyError, retryBusy, UnreachableError } from './useNapalm'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

afterEach(() => vi.unstubAllGlobals())

const ANSWER: SiteLldp = { devices: { a: {}, b: {}, c: {} }, pending: ['4'], failed: ['5'], total: 5 }

async function intervalAfterFetch(body: SiteLldp): Promise<unknown> {
  vi.stubGlobal('fetch', vi.fn(async () => response(body)))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const options = siteLldpQueryOptions('netbox', 'dc1', null)
  await client.fetchQuery(options)
  const query = client.getQueryCache().find({ queryKey: options.queryKey, exact: true })!
  const interval = options.refetchInterval
  const value = typeof interval === 'function' ? interval(query as never) : interval
  client.clear()
  return value
}

describe('siteLldpToDiscovery', () => {
  test('test_siteLldpToDiscovery_counts_each_state', () => {
    expect(siteLldpToDiscovery(ANSWER, false)).toEqual({
      byDevice: ANSWER.devices,
      total: 5,
      pending: 1,
      failed: 1,
      completed: 4,
      successful: 3,
      failedDeviceIds: ['5'],
      discovering: true,
    })
  })

  test('test_siteLldpToDiscovery_no_data_yet_is_discovering', () => {
    const result = siteLldpToDiscovery(undefined, true)
    expect(result.total).toBe(0)
    expect(result.discovering).toBe(true)
  })

  test('test_siteLldpToDiscovery_no_data_keeps_one_byDevice_identity', () => {
    // consumers memoize on byDevice (logical graph, lldp segments): a fresh {} per render rebuilds them every tick
    expect(siteLldpToDiscovery(undefined, true).byDevice).toBe(siteLldpToDiscovery(undefined, false).byDevice)
  })
})

describe('siteLldpQueryOptions placeholder', () => {
  type Placeholder = (prev: SiteLldp | undefined, prevQuery: { queryKey: readonly unknown[] } | undefined) => unknown

  test('test_siteLldpQueryOptions_rack_switch_keeps_same_site_answer_on_screen', () => {
    const placeholder = siteLldpQueryOptions('netbox', 'dc1', '376').placeholderData as Placeholder
    expect(placeholder(ANSWER, { queryKey: ['lldp-site', 'netbox', 'dc1', null] })).toBe(ANSWER)
  })

  test('test_siteLldpQueryOptions_other_site_gets_no_placeholder', () => {
    const placeholder = siteLldpQueryOptions('netbox', 'dc1', null).placeholderData as Placeholder
    expect(placeholder(ANSWER, { queryKey: ['lldp-site', 'netbox', 'dc2', null] })).toBeUndefined()
  })
})

describe('siteLldpQueryOptions', () => {
  test('test_siteLldpQueryOptions_polls_every_3s_while_pending', async () => {
    expect(siteLldpQueryOptions('netbox', 'dc1', null).queryKey).toEqual(['lldp-site', 'netbox', 'dc1', null])
    expect(await intervalAfterFetch({ ...ANSWER, pending: ['2'] })).toBe(3_000)
  })

  test('test_siteLldpQueryOptions_stops_polling_when_nothing_pending', async () => {
    expect(await intervalAfterFetch({ ...ANSWER, pending: [] })).toBe(false)
  })
})

describe('fetchSiteLldp', () => {
  test('test_fetchSiteLldp_builds_rack_and_retry_query', async () => {
    const fetchMock = vi.fn(async () => response(ANSWER))
    vi.stubGlobal('fetch', fetchMock)
    await fetchSiteLldp('netbox', 'par 1', '376', undefined, true)
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/\/sites\/par%201\/lldp\?rack=376&retry=1$/)
  })

  test('test_fetchSiteLldp_non_ok_rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 502)))
    await expect(fetchSiteLldp('netbox', 'dc1', null)).rejects.toThrow('lldp: HTTP 502')
  })
})

describe('retryBusy', () => {
  test('test_retryBusy_busy_error_retries_three_times_only', () => {
    for (const n of [0, 1, 2]) expect(retryBusy(n, new BusyError('busy'))).toBe(true)
    expect(retryBusy(3, new BusyError('busy'))).toBe(false)
  })

  test('test_retryBusy_other_errors_never_retry', () => {
    expect(retryBusy(0, new UnreachableError('down'))).toBe(false)
    expect(retryBusy(0, new Error('boom'))).toBe(false)
  })
})
