import { afterEach, describe, expect, test, vi } from 'vitest'
import { createInfrahubClient } from '../src/infrahub/client'
import { createNetBoxClient } from '../src/netbox'
import { verifyConnection } from '../src/connection-check'

function hangingFetch(signals: AbortSignal[]): typeof fetch {
  return vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal
    if (!signal) return new Promise<Response>(() => {})
    signals.push(signal)
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }) as typeof fetch
}

afterEach(() => vi.restoreAllMocks())

describe('upstream request deadlines', () => {
  test('test_createNetBoxClient_hanging_topology_request_aborts', async () => {
    const signals: AbortSignal[] = []
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const client = createNetBoxClient('http://nb', 'tok', {
      fetch: hangingFetch(signals),
      topologyTimeoutMs: 10,
    })

    await expect(client.getSites()).rejects.toMatchObject({ name: 'TimeoutError' })
    // sites GraphQL, REST counts, and the version probe ahead of the active-device query
    expect(signals).toHaveLength(3)
    // two fetch deadlines plus the GraphQL queue deadline use the topology timeout;
    // the version probe keeps its own 5 s deadline
    expect(timeout.mock.calls.map(([ms]) => ms).sort((a, b) => a - b)).toEqual([10, 10, 10, 5_000])
  })

  test('test_graphql_twentyConcurrentCalls_atMostSixInFlight', async () => {
    let inFlight = 0
    let peak = 0
    const fakeFetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/status/')) return new Response(JSON.stringify({ 'netbox-version': '4.6.0' }))
      peak = Math.max(peak, ++inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      return new Response(JSON.stringify({ data: { rack_list: [] } }))
    }) as typeof fetch
    const client = createNetBoxClient('http://nb', 't', { fetch: fakeFetch })

    await Promise.all(Array.from({ length: 20 }, () => client.getSiteRacks('dc1')))

    expect(peak).toBeLessThanOrEqual(6)
    expect(peak).toBeGreaterThan(1)
  })

  test('test_graphql_hungNetBox_slotsFreeAfterAbort', async () => {
    let hang = true
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/status/')) return new Response(JSON.stringify({ 'netbox-version': '4.6.0' }))
      if (!hang) return new Response(JSON.stringify({ data: { rack_list: [] } }))
      const signal = init!.signal!
      return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    }) as typeof fetch
    const client = createNetBoxClient('http://nb', 't', { fetch: fakeFetch, topologyTimeoutMs: 50, maxConcurrent: 2 })

    const results = await Promise.allSettled(Array.from({ length: 4 }, () => client.getSiteRacks('dc1')))
    expect(results.every((r) => r.status === 'rejected')).toBe(true)

    hang = false
    await expect(client.getSiteRacks('dc1')).resolves.toEqual([])
  })

  test('test_graphql_queuedCall_queueTimeNotCountedAgainstTimeout', async () => {
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/status/')) return new Response(JSON.stringify({ 'netbox-version': '4.6.0' }))
      const signal = init!.signal!
      return new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve(new Response(JSON.stringify({ data: { rack_list: [] } }))), 70)
        signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason) })
      })
    }) as typeof fetch
    const client = createNetBoxClient('http://nb', 't', { fetch: fakeFetch, topologyTimeoutMs: 100, maxConcurrent: 1 })

    // the second call waits ~70 ms for the slot, then needs 70 ms more: 140 ms > 100 ms overall
    await expect(Promise.all([client.getSiteRacks('dc1'), client.getSiteRacks('dc1')])).resolves.toEqual([[], []])
  })

  test('test_createInfrahubClient_hanging_topology_request_aborts', async () => {
    const signals: AbortSignal[] = []
    const client = createInfrahubClient('http://ih', 'tok', {
      fetch: hangingFetch(signals),
      topologyTimeoutMs: 10,
    })

    await expect(client.getSites()).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
  })

  test('test_verifyConnection_requests_use_lightweight_deadline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(
        String(input).includes('/api/status/')
          ? JSON.stringify({ 'netbox-version': '4.2.0' })
          : JSON.stringify({ data: { __typename: 'Query' } }),
      ),
    )
    const fetchImpl = fetchMock as typeof fetch

    await verifyConnection('http://nb', 'tok', fetchImpl)

    expect(timeout).toHaveBeenCalledTimes(2)
    expect(timeout).toHaveBeenNthCalledWith(1, 5_000)
    expect(timeout).toHaveBeenNthCalledWith(2, 5_000)
    expect(fetchMock.mock.calls.every((call) => call[1]?.signal instanceof AbortSignal)).toBe(true)
  })

  test('test_createNetBoxClient_napalm_signal_preserves_45_second_deadline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'))
    const fetchImpl = fetchMock as typeof fetch
    const client = createNetBoxClient('http://nb', 'tok', { fetch: fetchImpl, topologyTimeoutMs: 10 })

    await client.napalm('1', 'get_facts')

    expect(timeout).toHaveBeenCalledWith(45_000)
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(timeout.mock.results[0]?.value)
  })
})
