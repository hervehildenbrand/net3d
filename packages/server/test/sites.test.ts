import { afterEach, describe, expect, test, vi } from 'vitest'
import { buildApp } from '../src/app'
import { createNetBoxClient, hasActiveDevicesBySite, normalizeRawSites, type RawSite, type NetBoxClient, type SiteCounts } from '../src/netbox'

const RAW: RawSite = {
  id: '9',
  name: 'AMS1',
  latitude: '52.3676',
  longitude: '4.9041',
  status: 'active',
  region: { name: 'EMEA' },
  physical_address: 'Science Park 610, 1098 XH Amsterdam, Netherlands',
  facility: 'Equinix AM3',
  tags: [{ slug: 'compute' }],
}

describe('normalizeRawSites', () => {
  test('maps address, facility and role tag onto the site', () => {
    const [site] = normalizeRawSites([RAW], new Map())
    expect(site).toMatchObject({
      name: 'AMS1',
      latitude: 52.3676,
      physicalAddress: 'Science Park 610, 1098 XH Amsterdam, Netherlands',
      facility: 'Equinix AM3',
      role: 'compute',
    })
  })

  test('pop tag wins as role; unknown tags yield null role', () => {
    const pop = normalizeRawSites([{ ...RAW, tags: [{ slug: 'pop' }, { slug: 'misc' }] }], new Map())
    expect(pop[0]!.role).toBe('pop')
    const none = normalizeRawSites([{ ...RAW, tags: [{ slug: 'misc' }] }], new Map())
    expect(none[0]!.role).toBeNull()
  })

  test('merges rack/device counts by site id', () => {
    const counts: Map<string, SiteCounts> = new Map([
      ['9', { rackCount: 50, deviceCount: 941 }],
    ])
    const [site] = normalizeRawSites([RAW], counts)
    expect(site!.rackCount).toBe(50)
    expect(site!.deviceCount).toBe(941)
  })

  test('counts degrade to null when the REST lookup had no row', () => {
    const [site] = normalizeRawSites([RAW], new Map())
    expect(site!.rackCount).toBeNull()
    expect(site!.deviceCount).toBeNull()
  })

  test('drops decommissioning and retired sites in either enum casing', () => {
    const sites = normalizeRawSites(
      [
        { ...RAW, id: '1', name: 'LIVE' },
        { ...RAW, id: '2', name: 'GOING', status: 'DECOMMISSIONING' }, // 3.7 casing
        { ...RAW, id: '3', name: 'GONE', status: 'retired' }, // 4.x casing
        { ...RAW, id: '4', name: 'SOON', status: 'planned' },
      ],
      new Map(),
    )
    expect(sites.map((s) => s.name)).toEqual(['LIVE', 'SOON'])
  })

  test('empty address/facility normalize to null', () => {
    const [site] = normalizeRawSites(
      [{ ...RAW, physical_address: '', facility: '', tags: [] }],
      new Map(),
    )
    expect(site!.physicalAddress).toBeNull()
    expect(site!.facility).toBeNull()
  })
})

describe('hasActiveDevicesBySite', () => {
  test('test_hasActiveDevicesBySite_mixedStatuses_trueOnlyWithAnActiveDevice', () => {
    const flags = hasActiveDevicesBySite([
      { id: '1', devices: [{ status: 'PLANNED' }, { status: 'ACTIVE' }] }, // 3.7 casing
      { id: '2', devices: [{ status: 'active' }] }, // 4.x casing
      { id: '3', devices: [{ status: 'DECOMMISSIONING' }, { status: null }] },
      { id: '4', devices: [] },
    ])
    expect([...flags]).toEqual([
      ['1', true],
      ['2', true],
      ['3', false],
      ['4', false],
    ])
  })
})

describe('normalizeRawSites hasActiveDevices', () => {
  test('test_normalizeRawSites_flagKnown_setsHasActiveDevices', () => {
    const [site] = normalizeRawSites([RAW], new Map(), new Map([['9', false]]))
    expect(site!.hasActiveDevices).toBe(false)
  })

  test('test_normalizeRawSites_flagMissing_isNull', () => {
    const [site] = normalizeRawSites([RAW], new Map())
    expect(site!.hasActiveDevices).toBeNull()
  })
})

describe('getSites hasActiveDevices', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** Stub NetBox at `version`: the sites query returns RAW, the active-device query returns `active` (or errors when null). */
  function stubNetbox(version: string, active: { id: string; devices: { status: string }[] }[] | null) {
    const queries: string[] = []
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/api/status/')) return new Response(JSON.stringify({ 'netbox-version': version }), { status: 200 })
      if (u.includes('/api/dcim/sites/')) return new Response(JSON.stringify({ results: [] }), { status: 200 })
      const query = (JSON.parse(String(init?.body)) as { query: string }).query
      queries.push(query)
      if (query.includes('devices')) {
        if (active === null) return new Response(JSON.stringify({ errors: [{ message: 'boom' }] }), { status: 200 })
        return new Response(JSON.stringify({ data: { site_list: active } }), { status: 200 })
      }
      return new Response(JSON.stringify({ data: { site_list: [RAW] } }), { status: 200 })
    })
    return queries
  }

  test('test_getSites_v3OnlyInactiveDevices_flagsFalse', async () => {
    const queries = stubNetbox('3.7.8', [{ id: '9', devices: [{ status: 'PLANNED' }, { status: 'OFFLINE' }] }])
    const [site] = await createNetBoxClient('http://nb', 'tok').getSites()
    expect(site!.hasActiveDevices).toBe(false)
    expect(queries.find((q) => q.includes('devices'))).not.toContain('filters')
  })

  test('test_getSites_v4_asksForOneActiveDevicePerSite', async () => {
    const queries = stubNetbox('4.6.2', [{ id: '9', devices: [{ status: 'active' }] }])
    const [site] = await createNetBoxClient('http://nb', 'tok').getSites()
    expect(site!.hasActiveDevices).toBe(true)
    expect(queries.find((q) => q.includes('devices'))).toContain(
      'devices(filters: {status: {exact: STATUS_ACTIVE}}, pagination: {limit: 1})',
    )
  })

  test('test_getSites_activeQueryFails_keepsSitesWithNullFlag', async () => {
    stubNetbox('3.7.8', null)
    const sites = await createNetBoxClient('http://nb', 'tok').getSites()
    expect(sites.map((s) => s.name)).toEqual(['AMS1'])
    expect(sites[0]!.hasActiveDevices).toBeNull()
  })
})

describe('GET /api/sites/:name', () => {
  afterEach(() => vi.useRealTimers())

  function setup(overrides: Partial<NetBoxClient> = {}) {
    const written: string[] = []
    const getSiteRacks = vi.fn(async () => [])
    const netbox = {
      getSites: async () => normalizeRawSites([RAW], new Map()),
      getCircuits: async () => [],
      getSiteRacks,
      getSiteCables: async () => [],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      napalm: async () => ({}),
      getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
      ...overrides,
    } as NetBoxClient
    const persist = {
      write: async (key: string) => void written.push(key), loadAllSync: () => [], flush: async () => {},
    }
    const app = buildApp({ netbox, persist })
    const status = async (url: string) => (await app.inject({ method: 'GET', url })).statusCode
    return { app, status, written, getSiteRacks }
  }
  const down = async () => { throw new Error('NetBox down') }

  test('test_siteRoute_unknownName_answers404AndStoresNothing', async () => {
    const { app, status, written, getSiteRacks } = setup()
    expect(await status('/api/sites/AMS1')).toBe(200)
    written.length = 0
    getSiteRacks.mockClear()
    for (const name of ['no-such-site', '', 'ams1', 'AMS1%20', '__proto__']) {
      const res = await app.inject({ method: 'GET', url: `/api/sites/${name}` })
      expect([name, res.statusCode]).toEqual([name, 404])
    }
    expect(written).toEqual([])
    expect(getSiteRacks).not.toHaveBeenCalled()
  })

  test('test_siteRoute_siteListUnavailable_stillServesCachedSite', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const persist = {
      write: async () => {},
      flush: async () => {},
      // after a restart only the site itself was on disk
      loadAllSync: () => [{ key: 'site:AMS1', value: { racks: [], cables: [], power: { panels: [], feeds: [] } }, expiresAt: 0 }],
    }
    const netbox = { getSites: down, getCircuits: down, getSiteRacks: down, getSiteCables: down, getSitePower: down } as unknown as NetBoxClient
    const app = buildApp({ netbox, persist })
    const status = async (url: string) => (await app.inject({ method: 'GET', url })).statusCode
    expect(await status('/api/sites/AMS1')).toBe(200)
    expect(await status('/api/sites/no-such-site')).toBe(502)
  })

  test('test_siteRoutes_netboxDown_isAskedOncePerTenSecondsNotPerViewer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const getSites = vi.fn(down)
    const getCircuits = vi.fn(down)
    const { status } = setup({ getSites, getCircuits })
    for (let viewer = 0; viewer < 5; viewer++) {
      expect([await status('/api/sites'), await status('/api/circuits'), await status('/api/sites/AMS1')]).toEqual([502, 502, 502])
    }
    expect([getSites.mock.calls.length, getCircuits.mock.calls.length]).toEqual([1, 1])
    vi.setSystemTime(Date.now() + 10_000)
    await status('/api/sites')
    expect(getSites).toHaveBeenCalledTimes(2)
  })

  test('test_siteRoute_siteQueryFails_isAskedOncePerTenSeconds', async () => {
    const getSiteRacks = vi.fn(down)
    const { status } = setup({ getSiteRacks })
    expect([await status('/api/sites/AMS1'), await status('/api/sites/AMS1')]).toEqual([502, 502])
    expect(getSiteRacks).toHaveBeenCalledTimes(1)
  })
})
