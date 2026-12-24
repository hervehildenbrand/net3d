import { QueryClient, QueryObserver, type QueryObserverOptions } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { circuitHistoryQueryOptions, interfaceHistoryQueryOptions } from './useTrafficHistory'

afterEach(() => vi.unstubAllGlobals())

describe('history chart while the next request is loading', () => {
  /** What the chart gets after switching from a loaded `from` to a `to` that has not answered yet. */
  function dataAfterSwitch(from: unknown, to: unknown): unknown {
    const client = new QueryClient()
    const options = (o: unknown) => ({ ...(o as QueryObserverOptions), queryFn: () => new Promise<never>(() => {}) })
    client.setQueryData(options(from).queryKey!, 'CURVE')
    const observer = new QueryObserver(client, options(from))
    const unsubscribe = observer.subscribe(() => {})
    observer.setOptions(options(to))
    const { data } = observer.getCurrentResult()
    unsubscribe()
    client.clear()
    return data
  }
  const circuit = (over = {}) =>
    circuitHistoryQueryOptions('netbox', {
      cids: ['A'], fromSite: 'ams1', toSite: 'dc1', range: '24h', includeErrors: false, ...over,
    })
  const port = (over = {}) =>
    interfaceHistoryQueryOptions('netbox', { device: 'r1', iface: 'et-0/0/1', range: '24h', includeErrors: false, ...over })
  const group = (targets: string[]) => port({ device: null, iface: null, targets })

  test('test_circuitHistory_otherLink_neverShowsTheOldCurve', () => {
    expect(dataAfterSwitch(circuit(), circuit({ cids: ['B'] }))).toBeUndefined()
    expect(dataAfterSwitch(circuit(), circuit({ toSite: 'fra1' }))).toBeUndefined()
    expect(dataAfterSwitch(circuit(), circuit({ fallbackEnds: ['r9:et-0/0/9'] }))).toBeUndefined()
  })

  test('test_interfaceHistory_otherPort_neverShowsTheOldCurve', () => {
    expect(dataAfterSwitch(port(), port({ iface: 'et-0/0/2' }))).toBeUndefined()
    expect(dataAfterSwitch(port(), port({ mirror: true }))).toBeUndefined()
    expect(dataAfterSwitch(group(['r1:a']), group(['r1:a', 'r1:b']))).toBeUndefined()
  })

  test.each([['circuit', circuit], ['interface', port]])(
    'test_%sHistory_onlyRangeOrErrorsChange_keepsTheCurve',
    (_name, build) => {
      expect(dataAfterSwitch(build(), build({ range: '7d' }))).toBe('CURVE')
      expect(dataAfterSwitch(build(), build({ includeErrors: true }))).toBe('CURVE')
    },
  )
})

describe('useTrafficHistory query options', () => {
  test('test_interfaceHistoryQueryOptions_builds_url_with_fallback_and_errors', async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      new Response(
        JSON.stringify({
          available: true,
          range: '24h',
          stepSec: 300,
          source: 'netstatex',
          points: [[1000, 1e9, 2e9]],
          rxStats: { last: 1e9, avg: 1e9, p95: 1e9, max: 1e9 },
          txStats: { last: 2e9, avg: 2e9, p95: 2e9, max: 2e9 },
        }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const client = new QueryClient()
    const res = await client.fetchQuery(
      interfaceHistoryQueryOptions('netbox', {
        device: 'srv-01',
        iface: 'eth0',
        fallbackDevice: 'lf411',
        fallbackIface: 'ethernet11',
        range: '24h',
        includeErrors: true,
      }),
    )
    expect(res.available).toBe(true)
    const calledUrl = String(fetchMock.mock.calls[0]?.[0])
    expect(calledUrl).toContain('/api/telemetry/history/interface?')
    expect(calledUrl).toContain('device=srv-01')
    expect(calledUrl).toContain('interface=eth0')
    expect(calledUrl).toContain('fallbackDevice=lf411')
    expect(calledUrl).toContain('fallbackInterface=ethernet11')
    expect(calledUrl).toContain('errors=1')
    client.clear()
  })

  test('test_interfaceHistoryQueryOptions_404_returns_unavailable_gracefully', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    const client = new QueryClient()
    const res = await client.fetchQuery(
      interfaceHistoryQueryOptions('netbox', {
        device: 'ams-core-1',
        iface: 'et-0/0/5',
        range: '1h',
        includeErrors: false,
      }),
    )
    expect(res.available).toBe(false)
    expect(res.points).toEqual([])
    client.clear()
  })

  test('test_circuitHistoryQueryOptions_builds_circuit_and_ends_url', async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      new Response(
        JSON.stringify({
          available: true,
          range: '7d',
          stepSec: 1800,
          source: 'netstatex',
          points: [[1000, 3e9, 4e9]],
          rxStats: { last: 3e9, avg: 3e9, p95: 3e9, max: 3e9 },
          txStats: { last: 4e9, avg: 4e9, p95: 4e9, max: 4e9 },
        }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const client = new QueryClient()
    await client.fetchQuery(
      circuitHistoryQueryOptions('infrahub', {
        cids: ['CID-1', 'CID-2'],
        fromSite: 'ams',
        toSite: 'ory',
        fallbackEnds: ['ams-core-1:et-0/0/5'],
        range: '7d',
        includeErrors: false,
      }),
    )
    const calledUrl = String(fetchMock.mock.calls[0]?.[0])
    expect(calledUrl).toContain('/api-infrahub/telemetry/history/circuit?')
    expect(calledUrl).toContain('cids=CID-1%2CCID-2')
    expect(calledUrl).toContain('fromSite=ams')
    expect(calledUrl).toContain('toSite=ory')
    expect(calledUrl).toContain('range=7d')
    client.clear()
  })
})
