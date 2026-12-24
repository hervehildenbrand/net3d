import { afterEach, describe, expect, test, vi } from 'vitest'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  buildErrorQueries,
  buildIfaceRegex,
  buildNameRegex,
  buildTrafficQueries,
  createPrometheusClient,
  escapePromLabel,
  escapePromRegex,
  PrometheusBusyError,
  prometheusFromEnv,
  type PrometheusClient,
} from '../src/prometheus'
import type { TrafficHistoryResponse } from '@net3d/shared'
import { buildApp } from '../src/app'
import type { SoTClient } from '../src/sot/client'

afterEach(() => {
  vi.restoreAllMocks()
})

function promInstant(results: Array<{ metric: Record<string, string>; value: [number, string] }>) {
  return Response.json({ status: 'success', data: { resultType: 'vector', result: results } })
}

function promRange(
  results: Array<{ metric?: Record<string, string>; values: Array<[number, string]> }>,
) {
  return Response.json({
    status: 'success',
    data: {
      resultType: 'matrix',
      result: results.map((r) => ({ metric: r.metric ?? {}, values: r.values })),
    },
  })
}

function stubSoT(overrides: Partial<SoTClient> = {}): SoTClient {
  return {
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
    getSites: async () => [
      { id: '1', name: 'ams', latitude: 52.3, longitude: 4.9, status: 'active', region: 'EU', physicalAddress: '', facility: '', role: null, rackCount: 1, deviceCount: 1, hasActiveDevices: null },
      { id: '2', name: 'ory', latitude: 48.8, longitude: 2.3, status: 'active', region: 'EU', physicalAddress: '', facility: '', role: null, rackCount: 1, deviceCount: 1, hasActiveDevices: null },
    ],
    getSiteRacks: async () => [],
    getSiteCables: async (site: string) =>
      site === 'ams'
        ? [
            {
              id: 'c1',
              type: 'smf',
              status: 'connected',
              color: '',
              a: { kind: 'device', deviceName: 'ams-core-1', name: 'et-0/0/5', rackName: 'R1', ifaceType: null, termType: 'interface', pairedPort: null },
              b: { kind: 'circuit', deviceName: null, name: 'CID-100', rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
            },
          ]
        : [
            {
              id: 'c2',
              type: 'smf',
              status: 'connected',
              color: '',
              a: { kind: 'device', deviceName: 'ory-core-1', name: 'et-0/0/5', rackName: 'R2', ifaceType: null, termType: 'interface', pairedPort: null },
              b: { kind: 'circuit', deviceName: null, name: 'CID-100', rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
            },
          ],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    getCircuits: async () => [],
    napalm: async () => ({}),
    ...overrides,
  }
}

describe('PromQL escaping and builders', () => {
  test('test_escapePromLabel_escapes_quotes_backslashes_and_newlines', () => {
    expect(escapePromLabel('a"b\\c\nd')).toBe('a\\"b\\\\c\\nd')
  })

  test('test_escapePromRegex_neutralizes_regex_metacharacters', () => {
    expect(escapePromRegex('et-0/0/5.0+"[a]')).toBe('et-0/0/5\\\\.0\\\\+\\"\\\\[a\\\\]')
  })

  test('test_buildIfaceRegex_allows_optional_lane1_for_unlaned_ethernet', () => {
    expect(buildIfaceRegex('ethernet49')).toBe('(?i)^ethernet49(/1)?$')
    expect(buildIfaceRegex('Ethernet1')).toBe('(?i)^Ethernet1(/1)?$')
    expect(buildIfaceRegex('Ethernet50/1')).toBe('(?i)^Ethernet50/1$')
    expect(buildIfaceRegex('Ethernet3/1/1')).toBe('(?i)^Ethernet3/1/1$')
    expect(buildIfaceRegex('Port-Channel29')).toBe('(?i)^Port-Channel29$')
    expect(buildIfaceRegex('po29')).toBe('(?i)^Port-Channel29$')
  })

  test('test_buildNameRegex_dedupes_sorts_and_escapes_metacharacters', () => {
    expect(buildNameRegex(['zrh-pe-1', 'ams-pe-1', 'ams-pe-1', 'dev.1+a'])).toBe('^(ams-pe-1|dev\\\\.1\\\\+a|zrh-pe-1)$')
  })

  test('test_buildTrafficQueries_exactPort_usesCollectorCounters', () => {
    expect(buildTrafficQueries('ams-core-1', 'et-0/0/5', '5m')).toEqual({
      rx: 'rate(network_interface_rx_bytes_total{device="ams-core-1",interface="et-0/0/5"}[5m]) * 8',
      tx: 'rate(network_interface_tx_bytes_total{device="ams-core-1",interface="et-0/0/5"}[5m]) * 8',
    })
  })

  test('test_buildTrafficQueries_looseMatch_ignoresCaseAndLaneSuffix', () => {
    expect(buildTrafficQueries('leaf-1', 'ethernet50', '30m', { loose: true }).rx).toBe(
      'rate(network_interface_rx_bytes_total{device="leaf-1",interface=~"(?i)^ethernet50(/1)?$"}[30m]) * 8',
    )
  })

  test('test_buildErrorQueries_usesCollectorErrorAndDiscardCounters', () => {
    const m = '{device="r1",interface="et-0/0/0"}[5m])'
    expect(buildErrorQueries('r1', 'et-0/0/0', '5m')).toEqual({
      inErr: `rate(network_interface_rx_errors_total${m}`,
      outErr: `rate(network_interface_tx_errors_total${m}`,
      inDisc: `rate(network_interface_rx_discards_total${m}`,
      outDisc: `rate(network_interface_tx_discards_total${m}`,
    })
  })
})

describe('prometheusFromEnv', () => {
  test('test_prometheusFromEnv_unset_url_returns_undefined', () => {
    expect(prometheusFromEnv({})).toBeUndefined()
    expect(prometheusFromEnv({ PROMETHEUS_URL: '   ' })).toBeUndefined()
  })

  test('test_prometheusFromEnv_reads_token_from_file_when_token_env_unset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'net3d-prom-'))
    const file = join(dir, 'tok')
    writeFileSync(file, 'secret-tok-123\n', 'utf8')
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => promInstant([]))
    try {
      const client = prometheusFromEnv({
        PROMETHEUS_URL: 'https://prom.example.test/api/datasources/proxy/uid/p1/',
        PROMETHEUS_TOKEN_FILE: file,
      })
      expect(client).toBeDefined()
      await client!.resolveDevice('ams-core-1')
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('https://prom.example.test/api/datasources/proxy/uid/p1/api/v1/query?'),
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer secret-tok-123' }),
        }),
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('createPrometheusClient', () => {
  test('test_queryTargets_strips_labels_and_computes_stats', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      const q = new URL(url).searchParams.get('query') ?? ''
      if (url.includes('/api/v1/query?')) {
        expect(q).toBe('count by (device) (network_interface_rx_bytes_total)')
        return promInstant(['ams-core-1', 'LF411'].map((device) => ({ metric: { device }, value: [1700000000, '90'] })))
      }
      if (q.includes('device="LF411"')) {
        // the exact port name has no series: the port is called Ethernet50/1 there
        if (!q.includes('=~')) return promRange([])
        const [a, b] = q.includes('_rx_') ? ['500', '600'] : ['700', '800']
        return promRange([{ values: [[1700000000, a], [1700000300, b]] }])
      }
      if (q.includes('network_interface_rx_bytes_total')) {
        return promRange([
          {
            metric: { instance: 'collector-01:9116', agent_hostname: 'collector-01' },
            values: [
              [1700000000, '1000'],
              [1700000300, '2000'],
            ],
          },
        ])
      }
      if (q.includes('network_interface_tx_bytes_total')) {
        return promRange([
          {
            metric: { instance: 'collector-01:9116' },
            values: [
              [1700000000, '3000'],
              [1700000300, '4000'],
            ],
          },
        ])
      }
      return promRange([])
    })

    const client = createPrometheusClient('https://prom.test', { token: 't1' })
    const res = await client.queryTargets([{ device: 'ams-core-1', iface: 'et-0/0/5' }], {
      range: '24h',
      nowSec: 1700000300,
    })

    expect(res.available).toBe(true)
    expect(res.source).toBe('netstatex')
    expect(res.stepSec).toBe(300)
    expect(res.points).toEqual([
      [1700000000, 1000, 3000],
      [1700000300, 2000, 4000],
    ])
    expect(res.rxStats).toEqual({ last: 2000, avg: 1500, p95: 2000, max: 2000 })
    expect(res.txStats).toEqual({ last: 4000, avg: 3500, p95: 4000, max: 4000 })
    // Never leaks scrape metadata
    expect(JSON.stringify(res)).not.toContain('collector-01')

    // Reuses the cached device list: only rx and tx, by exact name and then loosely
    const callsBefore = fetchSpy.mock.calls.length
    const leafRes = await client.queryTargets([{ device: 'lf411', iface: 'ethernet50', flip: true }], {
      range: '24h',
      nowSec: 1700000300,
    })
    expect(fetchSpy.mock.calls.length - callsBefore).toBe(4)
    expect(leafRes.available).toBe(true)
    expect(leafRes.source).toBe('netstatex')
    // Flipped: rx and tx swapped!
    expect(leafRes.points).toEqual([
      [1700000000, 700, 500],
      [1700000300, 800, 600],
    ])
  })

  test('test_queryTargets_includes_errors_and_discards_only_when_requested', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      const q = new URL(url).searchParams.get('query') ?? ''
      if (url.includes('/api/v1/query?')) {
        return q.includes('network_interface_rx_bytes_total')
          ? promInstant([{ metric: { device: 'r1' }, value: [1, '1'] }])
          : promInstant([])
      }
      if (q.includes('bytes_total')) return promRange([{ values: [[100, '1000']] }])
      if (q.includes('rx_errors')) return promRange([{ values: [[100, '0.5']] }])
      if (q.includes('tx_errors')) return promRange([{ values: [[100, '0']] }])
      if (q.includes('rx_discards')) return promRange([{ values: [[100, '1.0']] }])
      if (q.includes('tx_discards')) return promRange([{ values: [[100, '0.25']] }])
      return promRange([])
    })

    const client = createPrometheusClient('https://prom.test')
    const res = await client.queryTargets([{ device: 'r1', iface: 'et-0/0/0' }], {
      range: '1h',
      includeErrors: true,
      nowSec: 1000,
    })
    expect(res.errors?.points).toEqual([[100, 0.5, 0, 1.0, 0.25]])
    expect(res.errors?.totals).toEqual({ inErr: 30, outErr: 0, inDisc: 60, outDisc: 15 })
    // 1 device list query + 6 range queries
    expect(fetchSpy).toHaveBeenCalledTimes(7)
  })

  test('test_queryTargets_unmonitored_device_returns_available_false_without_range_query', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => promInstant([]))
    const client = createPrometheusClient('https://prom.test')
    const res = await client.queryTargets([{ device: 'server-01', iface: 'eth0' }], { range: '24h' })
    expect(res.available).toBe(false)
    expect(res.points).toEqual([])
    expect(fetchSpy).toHaveBeenCalledTimes(1) // device list only
  })
})

describe('one history request next to others', () => {
  const ports = (n: number) => Array.from({ length: n }, (_, i) => ({ device: 'r1', iface: `et-0/0/${i}` }))
  const withErrors = { range: '24h' as const, includeErrors: true, nowSec: 1_700_000_300 }

  /** A Prometheus that takes `ms` per query and gives up when told to; `fail` makes range query n fail. */
  function slowPrometheus(ms: number, fail?: number) {
    const load = { range: 0, now: 0, peak: 0 }
    const fetch = (input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const isRange = String(input).includes('/query_range?')
        const nth = isRange ? ++load.range : 0
        load.peak = Math.max(load.peak, ++load.now)
        let open = true
        const end = (settle: () => void) => {
          if (!open) return // a real fetch ignores an abort after its answer too
          open = false
          load.now--
          settle()
        }
        const timer = setTimeout(() => {
          if (nth !== 0 && nth === fail) end(() => reject(new Error('query failed')))
          else if (isRange) end(() => resolve(promRange([{ values: [[1_700_000_000, '1000']] }])))
          else end(() => resolve(promInstant([{ metric: { device: 'r1' }, value: [1, '1'] }])))
        }, ms)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          end(() => reject(init.signal!.reason))
        }, { once: true })
      })
    return { client: createPrometheusClient('https://prom.test', { fetch: fetch as typeof globalThis.fetch }), load }
  }

  afterEach(() => vi.useRealTimers())

  test('test_queryTargets_twelvePortsWithErrors_leavesSlotsForOthers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { client, load } = slowPrometheus(1_000)
    // the device list is normally loaded already; without it both requests would wait for it together
    const warm = client.resolveDevice('r1')
    await vi.advanceTimersByTimeAsync(1_000)
    await warm
    const start = Date.now()
    const big = client.queryTargets(ports(12), withErrors).then((r) => ({ r, ms: Date.now() - start }))
    await vi.advanceTimersByTimeAsync(100)
    const small = client
      .queryTargets([{ device: 'r1', iface: 'ae9' }], { range: '24h', nowSec: 1_700_000_300 })
      .then(() => Date.now() - start)
    await vi.advanceTimersByTimeAsync(60_000)

    expect(await small).toBeLessThan(3_000)
    // the big one is complete too, well inside its own limit
    const { r, ms } = await big
    expect(load.range).toBe(12 * 6 + 2)
    expect(r.points).toEqual([[1_700_000_000, 12_000, 12_000]])
    expect(ms).toBeLessThan(25_000)
  })

  test('test_queryTargets_totalTime_isLimited', async () => {
    // nginx gives up at 60 s. The limit is shortened here, the other timeouts keep their length.
    const real = AbortSignal.timeout.bind(AbortSignal)
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => real(ms === 45_000 ? 60 : ms))
    const { client, load } = slowPrometheus(25)

    await expect(client.queryTargets(ports(12), withErrors)).rejects.toThrow(/timeout/i)
    expect(timeout).toHaveBeenCalledWith(45_000)
    const sent = load.range
    expect(sent).toBeLessThan(72)
    await new Promise((r) => setTimeout(r, 80))
    expect(load).toMatchObject({ range: sent, now: 0 })
  })

  test('test_queryTargets_oneQueryFails_dropsTheRest', async () => {
    const { client, load } = slowPrometheus(5, 3)
    await expect(client.queryTargets(ports(12), withErrors)).rejects.toThrow('query failed')
    const sent = load.range
    await new Promise((r) => setTimeout(r, 60))
    expect(sent).toBeLessThan(12)
    expect(load).toMatchObject({ range: sent, now: 0 })
  })
})

describe('history HTTP routes', () => {
  test('test_routes_absent_and_meta_omits_historyAvailable_when_prometheus_unset', async () => {
    const app = buildApp({ netbox: stubSoT() })
    const meta = await app.inject({ method: 'GET', url: '/api/meta' })
    expect(meta.statusCode).toBe(200)
    expect(meta.json()).not.toHaveProperty('historyAvailable')

    const hist = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?device=ams-core-1&interface=et-0/0/5',
    })
    expect(hist.statusCode).toBe(404)
  })

  test('test_interface_route_validates_params_mirrors_fallback_and_caches', async () => {
    const mockProm: PrometheusClient = {
      resolveDevice: vi.fn<PrometheusClient['resolveDevice']>(async (dev): Promise<string | null> =>
        dev === 'lf411' ? 'lf411' : null,
      ),
      queryTargets: vi.fn<PrometheusClient['queryTargets']>(async (targets, opts): Promise<TrafficHistoryResponse> => ({
        available: true,
        range: opts.range,
        stepSec: 300,
        source: 'netstatex',
        points: targets[0]?.flip ? [[100, 200, 100]] : [[100, 100, 200]],
        rxStats: { last: 200, avg: 200, p95: 200, max: 200 },
        txStats: { last: 100, avg: 100, p95: 100, max: 100 },
      })),
    }

    const app = buildApp({ netbox: stubSoT(), prometheus: mockProm })

    const meta = await app.inject({ method: 'GET', url: '/api/meta' })
    expect(meta.json().historyAvailable).toBe(true)

    // Invalid range -> 400
    const bad = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?device=srv1&interface=eth0&range=99y',
    })
    expect(bad.statusCode).toBe(400)

    // Unmonitored server with monitored switch fallback -> flips rx/tx and sets resolvedFrom
    const r1 = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?device=srv1&interface=eth0&fallbackDevice=lf411&fallbackInterface=ethernet11&range=24h',
    })
    expect(r1.statusCode).toBe(200)
    const body = r1.json()
    expect(body.available).toBe(true)
    expect(body.resolvedFrom).toBe('lf411:ethernet11')
    expect(mockProm.queryTargets).toHaveBeenCalledWith(
      [{ device: 'lf411', iface: 'ethernet11', flip: true }],
      expect.objectContaining({ range: '24h', includeErrors: false }),
    )

    // Second identical request hits cache
    const r2 = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?device=srv1&interface=eth0&fallbackDevice=lf411&fallbackInterface=ethernet11&range=24h',
    })
    expect(r2.statusCode).toBe(200)
    expect(mockProm.queryTargets).toHaveBeenCalledTimes(1)
  })

  test('test_interface_route_portAndFarEndTogether_shareOneTimeLimit', async () => {
    // Each port alone may take 45 s, and the reverse proxy gives up at 60 s.
    const real = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => real(ms === 45_000 ? 200 : ms))
    const client = createPrometheusClient('https://prom.test', {
      fetch: ((input: string, init?: RequestInit) =>
        new Promise((resolve, reject) => {
          const isRange = input.includes('/query_range?')
          // r1 answers "no data" after three rounds, r2 is as slow
          const timer = setTimeout(
            () => resolve(isRange ? promRange([]) : promInstant(['r1', 'r2'].map((device) => ({ metric: { device }, value: [1, '1'] })))),
            isRange ? 50 : 0,
          )
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(init.signal!.reason)
          })
        })) as typeof globalThis.fetch,
    })
    const app = buildApp({ netbox: stubSoT(), prometheus: client })
    const res = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?device=r1&interface=a&fallbackDevice=r2&fallbackInterface=b&errors=1',
    })
    expect(res.statusCode).toBe(503)
    await app.close()
  })

  test('test_circuit_route_resolves_cached_cids_and_falls_back_to_flipped_far_end', async () => {
    const mockProm: PrometheusClient = {
      // Only ory-core-1 is monitored -> must flip so tx = ams -> ory!
      resolveDevice: vi.fn<PrometheusClient['resolveDevice']>(async (dev): Promise<string | null> =>
        dev === 'ory-core-1' ? 'ory-core-1' : null,
      ),
      queryTargets: vi.fn<PrometheusClient['queryTargets']>(async (_targets, opts): Promise<TrafficHistoryResponse> => ({
        available: true,
        range: opts.range,
        stepSec: 300,
        source: 'netstatex',
        points: [[100, 500, 900]],
        rxStats: { last: 500, avg: 500, p95: 500, max: 500 },
        txStats: { last: 900, avg: 900, p95: 900, max: 900 },
      })),
    }

    const app = buildApp({ netbox: stubSoT(), prometheus: mockProm })
    // Warm sites + site details into cache
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams' })
    await app.inject({ method: 'GET', url: '/api/sites/ory' })

    const res = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/circuit?cids=CID-100&fromSite=ams&toSite=ory&range=24h',
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().available).toBe(true)
    expect(mockProm.queryTargets).toHaveBeenCalledWith(
      [{ device: 'ory-core-1', iface: 'et-0/0/5', flip: true }],
      expect.objectContaining({ range: '24h' }),
    )
  })

  describe('circuit history with one silent end', () => {
    const cable = (cid: string, deviceName: string, name: string) => ({
      id: `${cid}-${deviceName}`, type: 'smf', status: 'connected', color: '',
      a: { kind: 'device', deviceName, name, rackName: 'R1', ifaceType: null, termType: 'interface', pairedPort: null },
      b: { kind: 'circuit', deviceName: null, name: cid, rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
    })
    const CABLES: Record<string, ReturnType<typeof cable>[]> = {
      ams: [cable('CID-1', 'ams-r1', 'et-0/0/1'), cable('CID-2', 'ams-r1', 'et-0/0/2')],
      ory: [cable('CID-1', 'ory-r1', 'et-0/0/8'), cable('CID-2', 'ory-r1', 'et-0/0/9')],
    }
    /** The real client on a Prometheus that knows both routers, but only these ports: name -> [in, out]. */
    async function history(ports: Record<string, [number, number]>, query: string, cables = CABLES) {
      const asked = new Set<string>()
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = new URL(String(input))
        const q = url.searchParams.get('query') ?? ''
        if (!url.pathname.endsWith('/query_range')) {
          return promInstant(
            q.includes('count by') ? ['ams-r1', 'ory-r1'].map((device) => ({ metric: { device }, value: [1, '1'] })) : [],
          )
        }
        const port = `${/(ams|ory)-r1/.exec(q)![0]}:${/et-0\/0\/\d/.exec(q)![0]}`
        asked.add(port)
        const value = ports[port]?.[q.includes('_rx_') ? 0 : 1]
        return promRange(value === undefined ? [] : [{ values: [[1_700_000_000, String(value)]] }])
      })
      const app = buildApp({
        netbox: stubSoT({ getSiteCables: async (site) => (cables[site] ?? []) as never }),
        prometheus: createPrometheusClient('http://prom'),
      })
      for (const path of ['', '/ams', '/ory']) await app.inject({ method: 'GET', url: `/api/sites${path}` })
      const res = await app.inject({ method: 'GET', url: `/api/telemetry/history/circuit?${query}` })
      expect(res.statusCode).toBe(200)
      const { available, points } = res.json() as TrafficHistoryResponse
      return { available, point: points[0]?.slice(1), asked: [...asked].sort() }
    }

    test('test_circuitHistory_nearEndHasNoData_usesTheFarEndTurnedRound', async () => {
      const r = await history({ 'ory-r1:et-0/0/8': [10, 90] }, 'cids=CID-1&fromSite=ams&toSite=ory')
      // what ory sends is what ams receives
      expect(r).toMatchObject({ available: true, point: [90, 10] })
    })

    test('test_circuitHistory_twoCircuits_onlyTheSilentOneIsAskedAgain', async () => {
      const r = await history(
        { 'ams-r1:et-0/0/1': [1, 2], 'ory-r1:et-0/0/8': [777, 777], 'ory-r1:et-0/0/9': [10, 90] },
        'cids=CID-1,CID-2&fromSite=ams&toSite=ory',
      )
      expect(r.point).toEqual([1 + 90, 2 + 10])
      expect(r.asked).toEqual(['ams-r1:et-0/0/1', 'ams-r1:et-0/0/2', 'ory-r1:et-0/0/9'])
    })

    test('test_circuitHistory_twoSilentCircuitsWithTheSameFarPort_countItOnce', async () => {
      const shared = { ...CABLES, ory: [cable('CID-1', 'ory-r1', 'et-0/0/8'), cable('CID-2', 'ory-r1', 'et-0/0/8')] }
      const r = await history({ 'ory-r1:et-0/0/8': [10, 90] }, 'cids=CID-1,CID-2&fromSite=ams&toSite=ory', shared)
      expect(r.point).toEqual([90, 10])
    })

    test('test_circuitHistory_noDataAtEitherEnd_saysSo', async () => {
      const r = await history({}, 'cids=CID-1&fromSite=ams&toSite=ory')
      expect(r).toMatchObject({ available: false, asked: ['ams-r1:et-0/0/1', 'ory-r1:et-0/0/8'] })
    })
  })

  test('test_history_route_maps_busy_to_429_and_upstream_error_to_503', async () => {
    const busyProm: PrometheusClient = {
      resolveDevice: async () => 'r1',
      queryTargets: async () => {
        throw new PrometheusBusyError('busy')
      },
    }
    const appBusy = buildApp({ netbox: stubSoT(), prometheus: busyProm })
    const r429 = await appBusy.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?device=r1&interface=et-0/0/0',
    })
    expect(r429.statusCode).toBe(429)

    const downProm: PrometheusClient = {
      resolveDevice: async () => {
        throw new Error('ECONNREFUSED')
      },
      queryTargets: async () => {
        throw new Error('ECONNREFUSED')
      },
    }
    const appDown = buildApp({ netbox: stubSoT(), prometheus: downProm })
    const r503 = await appDown.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?device=r1&interface=et-0/0/0',
    })
    expect(r503.statusCode).toBe(503)
    expect(r503.json()).toEqual({ error: 'history_unavailable' })
  })

  test('test_multi_target_and_lldp_ends_fallback_parse_correctly', async () => {
    const mockProm: PrometheusClient = {
      resolveDevice: vi.fn<PrometheusClient['resolveDevice']>(async () => ('ams-edge-1')),
      queryTargets: vi.fn<PrometheusClient['queryTargets']>(async (_targets, opts): Promise<TrafficHistoryResponse> => ({
        available: true,
        range: opts.range,
        stepSec: 300,
        source: 'netstatex',
        points: [[100, 10, 20]],
        rxStats: { last: 10, avg: 10, p95: 10, max: 10 },
        txStats: { last: 20, avg: 20, p95: 20, max: 20 },
      })),
    }

    const app = buildApp({ netbox: stubSoT(), prometheus: mockProm })
    const multi = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/interface?target=ams-edge-1:et-0/0/1,ams-edge-2:et-0/0/1&range=6h',
    })
    expect(multi.statusCode).toBe(200)
    expect(mockProm.queryTargets).toHaveBeenCalledWith(
      [
        { device: 'ams-edge-1', iface: 'et-0/0/1', flip: false },
        { device: 'ams-edge-2', iface: 'et-0/0/1', flip: false },
      ],
      expect.objectContaining({ range: '6h', includeErrors: false }),
    )

    // Cold site cache -> circuit route uses ends fallback (supporting ~flipped)
    const fallback = await app.inject({
      method: 'GET',
      url: '/api/telemetry/history/circuit?ends=~ory-core-1:et-0/0/5&range=1h',
    })
    expect(fallback.statusCode).toBe(200)
    expect(mockProm.queryTargets).toHaveBeenLastCalledWith(
      [{ device: 'ory-core-1', iface: 'et-0/0/5', flip: true }],
      expect.objectContaining({ range: '1h', includeErrors: false }),
    )
  })
})
