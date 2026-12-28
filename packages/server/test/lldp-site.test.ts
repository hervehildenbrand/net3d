import { afterEach, describe, expect, test, vi } from 'vitest'
import { lldpToSegments, type SiteLldp } from '@net3d/shared'
import { buildApp } from '../src/app'
import { createNetBoxClient, NapalmUnreachableError, type NetBoxClient, type NetBoxSite, type SiteRack } from '../src/netbox'
import { createNetstatexClient, type CollectorDeviceRecord, type NetstatexClient } from '../src/netstatex'

const DEVICE_META = {
  position: 20,
  face: 'FRONT',
  roleName: 'router_core',
  roleColor: '9c27b0',
  uHeight: 1,
  model: 'mx304',
  manufacturer: 'Juniper',
  isFullDepth: true,
  status: 'active',
  serial: null,
  assetTag: null,
  description: null,
  platform: null,
  primaryIp: null,
  oobIp: null,
} as const

const SITE: NetBoxSite = {
  id: '4',
  name: 'site-a',
  latitude: null,
  longitude: null,
  region: null,
  status: 'ACTIVE',
  physicalAddress: null,
  facility: null,
  role: null,
  rackCount: null,
  deviceCount: null,
  hasActiveDevices: null,
}

const RACKS: SiteRack[] = [
  {
    id: '376',
    name: 'rack-a01',
    uHeight: 47,
    location: null,
    devices: [
      { id: '1', name: 'edge-router-1', ...DEVICE_META },
      { id: '2', name: 'r2', ...DEVICE_META },
      { id: '3', name: 'r3', ...DEVICE_META },
      { id: '4', name: 'srv1', ...DEVICE_META, roleName: 'server' },
    ],
  },
]

const napalmAnswer = (id: string) => ({ 'et-0/0/9': [{ hostname: `peer-of-${id}`, port: 'et-9' }] })
const COLLECTOR_LLDP = { 'edge-router-1': { 'et-0/0/0': [{ hostname: 'r2', port: 'et-0/0/1' }] } }

const record = (name: string, lldpLive: boolean): CollectorDeviceRecord => ({
  name,
  platform: null,
  stale: false,
  lldpLive,
  facts: null,
})

function fakeNetbox(overrides: Partial<NetBoxClient> = {}): NetBoxClient {
  return {
    getSites: async () => [SITE],
    getCircuits: async () => [],
    getSiteRacks: async () => RACKS,
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: vi.fn(async (id: string, method: string) => ({ [method]: napalmAnswer(String(id)) })),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
    ...overrides,
  }
}

function fakeNetstatex(overrides: Partial<NetstatexClient> = {}): NetstatexClient {
  return {
    deviceNames: vi.fn(async () => ['edge-router-1', 'r2']),
    interfaces: vi.fn(async () => ({})),
    interfaceSnapshots: vi.fn(async () => ({})),
    topology: vi.fn(async () => ({ facts: [], nodeSids: {} })),
    bgp: vi.fn(async () => ({ neighbors: [], peerGroups: [] })),
    descriptions: vi.fn(async () => ({})),
    lldp: vi.fn(async () => COLLECTOR_LLDP),
    devices: vi.fn(async () => [record('edge-router-1', true), record('r2', false)]),
    ...overrides,
  }
}

type App = ReturnType<typeof buildApp>

async function warm(app: App) {
  expect((await app.inject({ method: 'GET', url: '/api/sites/site-a' })).statusCode).toBe(200)
}

async function get(app: App, qs = ''): Promise<SiteLldp> {
  const res = await app.inject({ method: 'GET', url: `/api/sites/site-a/lldp${qs}` })
  expect(res.statusCode).toBe(200)
  return res.json() as SiteLldp
}

const settle = (app: App) =>
  vi.waitFor(async () => expect((await get(app)).pending).toEqual([]), { timeout: 2_000, interval: 25 })

const lldpCalls = (netbox: NetBoxClient, id?: string) =>
  vi.mocked(netbox.napalm).mock.calls.filter(([d, m]) => m === 'get_lldp_neighbors' && (id === undefined || d === id))
    .length

describe('GET /api/sites/:site/lldp', () => {
  test('test_site_lldp_uncached_site_returns_404_without_loading_netbox', async () => {
    const getSiteRacks = vi.fn(async () => RACKS)
    const app = buildApp({ netbox: fakeNetbox({ getSiteRacks }), netstatex: fakeNetstatex() })
    const res = await app.inject({ method: 'GET', url: '/api/sites/site-a/lldp' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: 'unknown_site' })
    expect(getSiteRacks).not.toHaveBeenCalled()
  })

  test('test_siteLldp_methodError_reportsDeviceFailedNotNeighbours', async () => {
    const error = { get_lldp_neighbors: { error: 'Method get_lldp_neighbors failed: timed out' } }
    const { napalm } = createNetBoxClient('http://nb', 't', { fetch: async () => Response.json(error) })
    const app = buildApp({ netbox: fakeNetbox({ napalm }) })
    await warm(app)
    await get(app)
    await settle(app)
    const body = await get(app)
    expect(body.failed).toContain('3')
    expect(body.devices).not.toHaveProperty('r3')
    expect(() => lldpToSegments(body.devices, {}, [])).not.toThrow()
  })

  test('test_site_lldp_live_collector_device_answered_without_napalm', async () => {
    const netbox = fakeNetbox()
    const netstatex = fakeNetstatex()
    const app = buildApp({ netbox, netstatex })
    await warm(app)
    await get(app)
    await settle(app)
    const body = await get(app)
    expect(body.devices['edge-router-1']).toEqual(COLLECTOR_LLDP['edge-router-1'])
    expect(lldpCalls(netbox, '1')).toBe(0)
    expect(netstatex.lldp).toHaveBeenCalledTimes(1)
  })

  test('test_site_lldp_live_device_without_collector_rows_falls_back_to_napalm', async () => {
    // LIVE in /devices but absent from the (older, separately cached) /lldp snapshot, or a 404 collector
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex({ lldp: vi.fn(async () => ({})) }) })
    await warm(app)
    expect((await get(app)).pending).toEqual(['1', '2', '3'])
    await settle(app)
    expect((await get(app)).devices['edge-router-1']).toEqual(napalmAnswer('1'))
  })

  test('test_site_lldp_stale_or_unknown_collector_devices_fall_back_to_napalm', async () => {
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex() })
    await warm(app)
    const first = await get(app)
    expect(first.pending).toEqual(['2', '3'])
    expect(first.total).toBe(3)
    await settle(app)
    const body = await get(app)
    expect(body.devices.r2).toEqual(napalmAnswer('2'))
    expect(body.devices.r3).toEqual(napalmAnswer('3'))
  })

  test('test_site_lldp_ten_concurrent_viewers_share_one_sweep', async () => {
    const netbox = fakeNetbox()
    const app = buildApp({ netbox, netstatex: fakeNetstatex() })
    await warm(app)
    await Promise.all(Array.from({ length: 10 }, () => get(app)))
    await settle(app)
    expect(lldpCalls(netbox)).toBe(2)
  })

  test('test_site_lldp_unreachable_device_failed_and_not_redialled', async () => {
    const netbox = fakeNetbox({
      napalm: vi.fn(async (id: string, method: string) => {
        if (id === '3') throw new NapalmUnreachableError('cannot connect')
        return { [method]: napalmAnswer(String(id)) }
      }),
    })
    const app = buildApp({ netbox, netstatex: fakeNetstatex() })
    await warm(app)
    await get(app)
    await settle(app)
    expect((await get(app)).failed).toEqual(['3'])
    for (let i = 0; i < 3; i++) await get(app)
    expect(lldpCalls(netbox, '3')).toBe(1)
  })

  test('test_site_lldp_retry_redials_failed_device_once', async () => {
    let r3Calls = 0
    const netbox = fakeNetbox({
      napalm: vi.fn(async (id: string, method: string) => {
        if (id === '3' && ++r3Calls === 1) throw new Error('NAPALM HTTP 500')
        return { [method]: napalmAnswer(String(id)) }
      }),
    })
    const app = buildApp({ netbox, netstatex: fakeNetstatex() })
    await warm(app)
    await get(app)
    await settle(app)
    expect((await get(app)).failed).toEqual(['3'])
    await get(app)
    await get(app)
    expect(lldpCalls(netbox, '3')).toBe(1)

    await get(app, '?retry=1')
    await settle(app)
    const body = await get(app)
    expect(lldpCalls(netbox, '3')).toBe(2)
    expect(body.devices.r3).toEqual(napalmAnswer('3'))
    expect(body.failed).toEqual([])
  })

  test('test_site_lldp_busy_device_stays_pending_not_failed', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const netbox = fakeNetbox({
      napalm: vi.fn(async (id: string, method: string) => {
        if (id === '2') await gate
        return { [method]: napalmAnswer(String(id)) }
      }),
    })
    const app = buildApp({ netbox, netstatex: fakeNetstatex(), napalmConcurrency: 1, napalmWaitMs: 20 })
    await warm(app)
    await get(app)
    await new Promise((r) => setTimeout(r, 150)) // r3 has now been busy 3 times while r2 holds the only slot
    const held = await get(app)
    expect(held.pending).toContain('3')
    expect(held.failed).not.toContain('3')

    release()
    await settle(app)
    expect((await get(app)).devices.r3).toEqual(napalmAnswer('3'))
  })

  test('test_site_lldp_collector_error_falls_back_to_napalm_for_all_targets', async () => {
    const netstatex = fakeNetstatex({
      lldp: vi.fn(async () => {
        throw new Error('nsx down')
      }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    expect((await get(app)).pending).toEqual(['1', '2', '3'])
  })

  test('test_site_lldp_rack_param_adds_that_racks_active_devices', async () => {
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex() })
    await warm(app)
    const body = await get(app, '?rack=376')
    expect(body.total).toBe(4)
    expect(body.pending).toContain('4')
  })

  test('test_site_lldp_without_netstatex_uses_napalm_only', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    await warm(app)
    expect((await get(app)).pending).toEqual(['1', '2', '3'])
  })

  test('test_site_lldp_live_device_with_zero_neighbors_on_available_collector_skips_napalm', async () => {
    const netbox = fakeNetbox()
    const netstatex = fakeNetstatex({
      lldpSnapshot: vi.fn(async () => ({ available: true, byDevice: {} })),
    })
    const app = buildApp({ netbox, netstatex })
    await warm(app)
    const first = await get(app)
    expect(first.devices['edge-router-1']).toEqual({})
    expect(first.pending).toEqual(['2', '3'])
    await settle(app)
    expect(lldpCalls(netbox, '1')).toBe(0)
  })

  test('test_site_lldp_404_collector_snapshot_falls_back_to_napalm', async () => {
    const netbox = fakeNetbox()
    const netstatex = fakeNetstatex({
      lldpSnapshot: vi.fn(async () => ({ available: false, byDevice: {} })),
    })
    const app = buildApp({ netbox, netstatex })
    await warm(app)
    expect((await get(app)).pending).toEqual(['1', '2', '3'])
    await settle(app)
    expect((await get(app)).devices['edge-router-1']).toEqual(napalmAnswer('1'))
    expect(lldpCalls(netbox, '1')).toBe(1)
  })

  test('test_site_lldp_when_napalm_unavailable_returns_collector_only_without_sweeping', async () => {
    const netbox = fakeNetbox({
      getStatus: async () => ({ backend: 'infrahub', version: '1.0', napalmAvailable: false }),
    })
    const app = buildApp({ netbox, netstatex: fakeNetstatex() })
    await warm(app)
    const body = await get(app)
    expect(body.devices['edge-router-1']).toEqual(COLLECTOR_LLDP['edge-router-1'])
    expect(body.pending).toEqual([])
    expect(body.failed).toEqual([])
    expect(body.total).toBe(1)
    expect(lldpCalls(netbox)).toBe(0)
  })
})

describe('createNetstatexClient.lldpSnapshot', () => {
  afterEach(() => vi.restoreAllMocks())

  test('test_createNetstatexClient_lldpSnapshot_distinguishes_200_from_404', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
    const client = createNetstatexClient('http://nsx:8090')

    await expect(client.lldpSnapshot!()).resolves.toEqual({ available: true, byDevice: {} })
    await expect(client.lldpSnapshot!()).resolves.toEqual({ available: false, byDevice: {} })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})
