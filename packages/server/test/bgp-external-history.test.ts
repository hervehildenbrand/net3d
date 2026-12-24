import { afterEach, describe, expect, test, vi } from 'vitest'
import type { BgpExternalStub, TrafficPoint } from '@net3d/shared'
import {
  createPrometheusClient,
  PrometheusBusyError,
  type BulkTrafficHistoryResult,
  type PrometheusClient,
} from '../src/prometheus'
import { buildBgpExternalHistoryResponse } from '../src/bgp'
import { buildApp } from '../src/app'
import type { NetstatexClient } from '../src/netstatex'
import type { SoTClient } from '../src/sot/client'

afterEach(() => {
  vi.restoreAllMocks()
})

const G = 1_000_000_000

function promInstant(results: Array<{ metric: Record<string, string>; value: [number, string] }>) {
  return Response.json({ status: 'success', data: { resultType: 'vector', result: results } })
}

function promRange(
  results: Array<{ metric: Record<string, string>; values: Array<[number, string]> }>,
) {
  return Response.json({
    status: 'success',
    data: { resultType: 'matrix', result: results },
  })
}

function stubSoT(): SoTClient {
  return {
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
    getSites: async () => [
      {
        id: '1',
        name: 'ams',
        latitude: 52.3,
        longitude: 4.9,
        status: 'active',
        region: 'EU',
        physicalAddress: '',
        facility: '',
        role: null,
        rackCount: 1,
        deviceCount: 1,
        hasActiveDevices: null,
      },
    ],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    getCircuits: async () => [],
    napalm: async () => ({}),
  }
}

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

describe('BGP external bulk history', () => {
  test('test_queryBulkTrafficHistory_filtersStrictPairsAndIgnoresUnrequestedPorts', async () => {
    let rangeCalls = 0
    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/api/v1/query')) {
        const q = url.searchParams.get('query') ?? ''
        if (q.includes('network_interface_rx_bytes_total')) {
          return promInstant([
            { metric: { device: 'ams-edge-1' }, value: [1700000000, '1'] },
            { metric: { device: 'fra2-edge-1' }, value: [1700000000, '1'] },
          ])
        }
        return promInstant([])
      }
      if (url.pathname.endsWith('/api/v1/query_range')) {
        rangeCalls += 1
        const q = url.searchParams.get('query') ?? ''
        const isRx = q.includes('network_interface_rx_bytes_total')
        // Prometheus regex matches cross-product fra2-edge-1:et-0/0/0 (900G backbone)
        // which was NOT requested and must be strictly filtered out!
        return promRange([
          {
            metric: { device: 'ams-edge-1', interface: 'et-0/0/0' },
            values: [
              [1700000000, String(isRx ? 50 * G : 10 * G)],
              [1700000060, String(isRx ? 60 * G : 12 * G)],
            ],
          },
          {
            metric: { device: 'fra2-edge-1', interface: 'et-0/0/1' },
            values: [
              [1700000000, String(isRx ? 30 * G : 5 * G)],
              [1700000060, String(isRx ? 35 * G : 6 * G)],
            ],
          },
          {
            metric: { device: 'fra2-edge-1', interface: 'et-0/0/0' },
            values: [
              [1700000000, String(900 * G)],
              [1700000060, String(900 * G)],
            ],
          },
        ])
      }
      return new Response('not found', { status: 404 })
    })

    const prom = createPrometheusClient('http://prom.local', { fetch: mockFetch as unknown as typeof fetch })
    const result = await prom.queryBulkTrafficHistory!(
      [
        { device: 'ams-edge-1', iface: 'et-0/0/0' },
        { device: 'fra2-edge-1', iface: 'et-0/0/1' },
      ],
      { range: '1h', nowSec: 1700000060 },
    )

    expect(rangeCalls).toBe(2)
    expect(result.source).toBe('netstatex')
    expect(result.byTarget.size).toBe(2)
    expect(result.byTarget.has('fra2-edge-1:et-0/0/0')).toBe(false)
    expect(result.byTarget.get('ams-edge-1:et-0/0/0')).toEqual([
      [1700000000, 50 * G, 10 * G],
      [1700000060, 60 * G, 12 * G],
    ])
    expect(result.byTarget.get('fra2-edge-1:et-0/0/1')).toEqual([
      [1700000000, 30 * G, 5 * G],
      [1700000060, 35 * G, 6 * G],
    ])
  })

  test('test_queryBulkTrafficHistory_caseInsensitiveMatch_resolvesMixedCaseIface', async () => {
    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/api/v1/query')) {
        const q = url.searchParams.get('query') ?? ''
        if (q.includes('network_interface_rx_bytes_total')) {
          return promInstant([{ metric: { device: 'AMS-EDGE-1' }, value: [1700000000, '1'] }])
        }
        return promInstant([])
      }
      if (url.pathname.endsWith('/api/v1/query_range')) {
        const q = url.searchParams.get('query') ?? ''
        const isRx = q.includes('network_interface_rx_bytes_total')
        return promRange([
          {
            metric: { device: 'AMS-EDGE-1', interface: 'Et-0/0/0' },
            values: [[1700000000, String(isRx ? 25 * G : 4 * G)]],
          },
        ])
      }
      return new Response('not found', { status: 404 })
    })

    const prom = createPrometheusClient('http://prom.local', { fetch: mockFetch as unknown as typeof fetch })
    const result = await prom.queryBulkTrafficHistory!(
      [{ device: 'ams-edge-1', iface: 'et-0/0/0' }],
      { range: '1h', nowSec: 1700000000 },
    )

    expect(result.byTarget.get('ams-edge-1:et-0/0/0')).toEqual([[1700000000, 25 * G, 4 * G]])
  })

  test('test_queryBulkTrafficHistory_laneSuffixAndShortLagName_mapBackToTheRequestedPort', async () => {
    const mockFetch = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/api/v1/query')) return promInstant([{ metric: { device: 'leaf-1' }, value: [1700000000, '1'] }])
      const isRx = (url.searchParams.get('query') ?? '').includes('_rx_')
      return promRange(['Ethernet49/1', 'Port-Channel5'].map((name) => ({
        metric: { device: 'leaf-1', interface: name }, values: [[1700000000, String(isRx ? 2 * G : G)]],
      })))
    })
    const prom = createPrometheusClient('http://prom.local', { fetch: mockFetch as unknown as typeof fetch })
    const { byTarget } = await prom.queryBulkTrafficHistory!(
      [{ device: 'leaf-1', iface: 'ethernet49' }, { device: 'leaf-1', iface: 'Po5' }],
      { range: '1h', nowSec: 1700000000 },
    )
    expect(byTarget.get('leaf-1:ethernet49')).toEqual([[1700000000, 2 * G, G]])
    expect(byTarget.get('leaf-1:po5')).toEqual([[1700000000, 2 * G, G]])
  })

  test('test_buildBgpExternalHistoryResponse_dedupsSharedPorts_isolatesScrub_reportsCoverage', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [
          {
            router: 'ams-edge-1',
            interface: 'et-0/0/0',
            description: null,
            operState: 'UP',
            adminState: 'UP',
            capacityBps: 100 * G,
            rxBps: 40 * G,
            txBps: 5 * G,
            stale: false,
          },
        ],
      }),
      makeStub({
        id: 'ams:transit:3356',
        site: 'ams',
        category: 'transit',
        label: 'Lumen · AS3356',
        asn: 3356,
        links: [
          // Shares same physical port with mixed case — must be deduped in global/category totals
          {
            router: 'AMS-EDGE-1',
            interface: 'ET-0/0/0',
            description: null,
            operState: 'UP',
            adminState: 'UP',
            capacityBps: 100 * G,
            rxBps: 40 * G,
            txBps: 5 * G,
            stale: false,
          },
        ],
      }),
      makeStub({
        id: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        label: 'DE-CIX',
        links: [
          {
            router: 'fra2-edge-1',
            interface: 'et-0/0/2',
            description: null,
            operState: 'UP',
            adminState: 'UP',
            capacityBps: 100 * G,
            rxBps: 10 * G,
            txBps: 1 * G,
            stale: false,
          },
        ],
      }),
      makeStub({
        id: 'tls:scrub:64400',
        site: 'tls',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        scrubActive: true,
        links: [
          {
            router: 'tls-edge-1',
            interface: 'xe-0/1/7',
            description: null,
            operState: 'UP',
            adminState: 'UP',
            capacityBps: 100 * G,
            rxBps: 30 * G,
            txBps: 30 * G,
            stale: false,
          },
        ],
      }),
    ]

    const bulk: BulkTrafficHistoryResult = {
      range: '1h',
      stepSec: 60,
      source: 'netstatex',
      byTarget: new Map<string, TrafficPoint[]>([
        [
          'ams-edge-1:et-0/0/0',
          [
            [1700000000, 40 * G, 5 * G],
            [1700000060, 50 * G, 6 * G],
          ],
        ],
        [
          'tls-edge-1:xe-0/1/7',
          [
            [1700000000, 30 * G, 30 * G],
            [1700000060, 35 * G, 35 * G],
          ],
        ],
      ]),
    }

    const res = buildBgpExternalHistoryResponse(stubs, bulk)

    expect(res.available).toBe(true)
    expect(res.matchedLinks).toBe(1)
    expect(res.totalLinks).toBe(2)
    // Shared transit port counted once (40G, 50G), scrub NOT included in total
    expect(res.total.points).toEqual([
      [1700000000, 40 * G, 5 * G],
      [1700000060, 50 * G, 6 * G],
    ])
    expect(res.byCategory.transit.points).toEqual([
      [1700000000, 40 * G, 5 * G],
      [1700000060, 50 * G, 6 * G],
    ])
    expect(res.byCategory.ixp.points).toEqual([])
    expect(res.byCategory.scrub.points).toEqual([
      [1700000000, 30 * G, 30 * G],
      [1700000060, 35 * G, 35 * G],
    ])
    // Stubs sorted by rxStats.max desc
    expect(res.stubs[0]!.rxStats.max).toBe(50 * G)
    expect(res.stubs[res.stubs.length - 1]!.stubId).toBe('fra2:ixp:DE-CIX')
  })

  test('test_bgpExternalHistoryRoute_validRange_cachesResponseAndRejectsBadRange', async () => {
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['ams-edge-1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({
        'et-0/0/1': {
          rxBps: 50 * G,
          txBps: 5 * G,
          capacityBps: 100 * G,
          stale: false,
          description: 'EXT:ISP:ARELION:AS1299',
        },
      }),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          {
            device: 'ams-edge-1',
            network_instance: 'INET',
            neighbor_address: '198.51.100.1',
            peer_as: 1299,
            local_as: 65000,
            peer_type: 'EXTERNAL',
            peer_group: 'IPV4-AS1299-TRANSIT',
            description: 'TRANSIT: AS1299 - ARELION',
            session_state: 'ESTABLISHED',
            last_established: '2026-12-12T00:00:00Z',
            established_transitions: 1,
            afi_safis: { IPV4_UNICAST: { received: 900000, accepted: 900000, installed: 900000, sent: 100 } },
            telemetry_state: 'LIVE',
            last_update: '2026-12-12T10:00:00Z',
          },
        ],
        peerGroups: [
          {
            device: 'ams-edge-1',
            network_instance: 'INET',
            peer_group: 'IPV4-AS1299-TRANSIT',
            peer_type: 'EXTERNAL',
            peer_as: 1299,
            afi_safis: { IPV4_UNICAST: { received: 900000, accepted: 900000, installed: 900000, sent: 100 } },
            interfaces: [],
            telemetry_state: 'LIVE',
            last_update: '2026-12-12T10:00:00Z',
          },
        ],
      }),
    }

    const queryBulkSpy = vi.fn(async () => ({
      range: '1h' as const,
      stepSec: 60,
      source: 'netstatex' as const,
      byTarget: new Map<string, TrafficPoint[]>([
        ['ams-edge-1:et-0/0/1', [[1700000000, 50 * G, 5 * G]]],
      ]),
    }))

    const prometheus: PrometheusClient = {
      resolveDevice: async () => ('ams-edge-1'),
      queryTargets: vi.fn(),
      queryBulkTrafficHistory: queryBulkSpy,
    }

    const app = await buildApp({
      netbox: stubSoT(),
      netstatex,
      prometheus,
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })
    await app.inject({ method: 'GET', url: '/api/sites' })

    const bad = await app.inject({ method: 'GET', url: '/api/telemetry/history/bgp-external?range=bogus' })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error).toBe('invalid_range')

    const first = await app.inject({ method: 'GET', url: '/api/telemetry/history/bgp-external' })
    expect(first.statusCode).toBe(200)
    const body1 = first.json()
    expect(body1.available).toBe(true)
    expect(body1.range).toBe('1h')
    expect(body1.matchedLinks).toBe(1)
    expect(body1.totalLinks).toBe(1)
    expect(first.body).not.toContain('198.51.100.1')

    const second = await app.inject({ method: 'GET', url: '/api/telemetry/history/bgp-external?range=1h' })
    expect(second.statusCode).toBe(200)
    expect(second.json()).toEqual(body1)
    expect(queryBulkSpy).toHaveBeenCalledTimes(1)

    await app.close()
  })

  test('test_bgpExternalHistoryRoute_withoutBgpStubs_returnsAvailableFalse', async () => {
    const queryBulkSpy = vi.fn()
    const prometheus: PrometheusClient = {
      resolveDevice: async () => null,
      queryTargets: vi.fn(),
      queryBulkTrafficHistory: queryBulkSpy,
    }

    const app = await buildApp({
      netbox: stubSoT(),
      prometheus,
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/history/bgp-external?range=6h' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.available).toBe(false)
    expect(body.range).toBe('6h')
    expect(body.matchedLinks).toBe(0)
    expect(body.totalLinks).toBe(0)
    expect(queryBulkSpy).not.toHaveBeenCalled()

    await app.close()
  })

  test('test_bgpExternalHistoryRoute_prometheusBusy_returns429', async () => {
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['ams-edge-1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({
        'et-0/0/1': {
          rxBps: 10 * G,
          txBps: 1 * G,
          capacityBps: 100 * G,
          stale: false,
          description: 'EXT:ISP:ARELION:AS1299',
        },
      }),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          {
            device: 'ams-edge-1',
            network_instance: 'INET',
            neighbor_address: '198.51.100.1',
            peer_as: 1299,
            local_as: 65000,
            peer_type: 'EXTERNAL',
            peer_group: 'IPV4-AS1299-TRANSIT',
            description: 'TRANSIT: AS1299 - ARELION',
            session_state: 'ESTABLISHED',
            last_established: '2026-12-12T00:00:00Z',
            established_transitions: 1,
            afi_safis: { IPV4_UNICAST: { received: 900000, accepted: 900000, installed: 900000, sent: 100 } },
            telemetry_state: 'LIVE',
            last_update: '2026-12-12T10:00:00Z',
          },
        ],
        peerGroups: [],
      }),
    }

    const prometheus: PrometheusClient = {
      resolveDevice: async () => ('ams-edge-1'),
      queryTargets: vi.fn(),
      queryBulkTrafficHistory: vi.fn(async () => {
        throw new PrometheusBusyError()
      }),
    }

    const app = await buildApp({
      netbox: stubSoT(),
      netstatex,
      prometheus,
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })
    await app.inject({ method: 'GET', url: '/api/sites' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/history/bgp-external?range=1h' })
    expect(res.statusCode).toBe(429)
    expect(res.json()).toEqual({ error: 'history_busy' })

    await app.close()
  })

  test('test_bgpExternalHistoryRoute_coldEmptyBgp_doesNotPoisonCacheOnceStubsArrive', async () => {
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['ams-edge-1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({
        'et-0/0/1': {
          rxBps: 25 * G,
          txBps: 4 * G,
          capacityBps: 100 * G,
          stale: false,
          description: 'EXT:ISP:ARELION:AS1299',
        },
      }),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          {
            device: 'ams-edge-1',
            network_instance: 'INET',
            neighbor_address: '198.51.100.1',
            peer_as: 1299,
            local_as: 65000,
            peer_type: 'EXTERNAL',
            peer_group: 'IPV4-AS1299-TRANSIT',
            description: 'TRANSIT: AS1299 - ARELION',
            session_state: 'ESTABLISHED',
            last_established: '2026-12-12T00:00:00Z',
            established_transitions: 1,
            afi_safis: { IPV4_UNICAST: { received: 900000, accepted: 900000, installed: 900000, sent: 100 } },
            telemetry_state: 'LIVE',
            last_update: '2026-12-12T10:00:00Z',
          },
        ],
        peerGroups: [],
      }),
    }

    const queryBulkSpy = vi.fn(async () => ({
      range: '1h' as const,
      stepSec: 60,
      source: 'netstatex' as const,
      byTarget: new Map<string, TrafficPoint[]>([
        ['ams-edge-1:et-0/0/1', [[1700000000, 25 * G, 4 * G]]],
      ]),
    }))

    const prometheus: PrometheusClient = {
      resolveDevice: async () => ('ams-edge-1'),
      queryTargets: vi.fn(),
      queryBulkTrafficHistory: queryBulkSpy,
    }

    const app = await buildApp({
      netbox: stubSoT(),
      netstatex,
      prometheus,
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })

    // Cold call before /api/sites is warmed → empty stubs, must NOT poison cache
    const cold = await app.inject({ method: 'GET', url: '/api/telemetry/history/bgp-external?range=1h' })
    expect(cold.statusCode).toBe(200)
    expect(cold.json().available).toBe(false)
    expect(queryBulkSpy).not.toHaveBeenCalled()

    // Warm sites, then call same range again → must query Prometheus and succeed
    await app.inject({ method: 'GET', url: '/api/sites' })
    const warm = await app.inject({ method: 'GET', url: '/api/telemetry/history/bgp-external?range=1h' })
    expect(warm.statusCode).toBe(200)
    expect(warm.json().available).toBe(true)
    expect(queryBulkSpy).toHaveBeenCalledTimes(1)

    await app.close()
  })
})
