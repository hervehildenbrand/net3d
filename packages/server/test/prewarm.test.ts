import { afterEach, describe, expect, test, vi } from 'vitest'
import { TtlCache } from '../src/cache'
import { allSiteDevices, loadSiteDetail, prewarmCaches } from '../src/prewarm'
import type { NetBoxClient } from '../src/netbox'

const TTL = { sites: 1000, circuits: 1000, siteDetail: 1000 }

const SITE_META = {
  region: null, status: 'active', physicalAddress: null, facility: null,
  role: null, rackCount: null, deviceCount: null, hasActiveDevices: null,
} as const

function mockNetbox(overrides: Partial<NetBoxClient> = {}): NetBoxClient {
  return {
    getSites: async () => [
      { id: '1', name: 'AAA1', latitude: 0, longitude: 0, ...SITE_META },
      { id: '2', name: 'BBB1', latitude: 0, longitude: 0, ...SITE_META },
    ],
    getCircuits: async () => [],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async () => ({}),
    getStatus: async () => ({ backend: 'netbox', version: '4.6.0', napalmAvailable: false }),
    ...overrides,
  } as NetBoxClient
}

const ROUTER = {
  id: '900', name: 'bru-r2', position: null, face: null, roleName: 'router_pe', roleColor: '9c27b0',
  uHeight: 1, model: 'n540', manufacturer: 'Cisco', isFullDepth: true, status: 'active', serial: null,
  assetTag: null, description: null, platform: 'iosxr', primaryIp: null, oobIp: null,
}
const PREV = {
  racks: [],
  cables: [],
  power: { panels: [{ id: '1', name: 'PP-1' }], feeds: [] },
  unrackedDevices: [ROUTER],
} as never
const FAILING = {
  getSitePower: async () => { throw new Error('HTTP 502') },
  getSiteUnrackedDevices: async () => { throw new Error('HTTP 502') },
}

afterEach(() => vi.restoreAllMocks())

describe('loadSiteDetail', () => {
  test('test_loadSiteDetail_unrackedQueryFails_keepsPreviousUnrackedAndPower', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const detail = await loadSiteDetail(mockNetbox(FAILING), 'bru', PREV)
    expect(detail.unrackedDevices).toEqual([ROUTER])
    expect(detail.power.panels).toHaveLength(1)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  test('test_loadSiteDetail_emptyAnswer_replacesPrevious', async () => {
    const detail = await loadSiteDetail(mockNetbox({ getSiteUnrackedDevices: async () => [] }), 'bru', PREV)
    expect(detail).toEqual({ racks: [], cables: [], power: { panels: [], feeds: [] } })
  })

  test('test_prewarmCaches_optionalQueriesFail_keepsCachedDevices', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cache = new TtlCache()
    cache.set('site:AAA1', PREV, 1)
    await prewarmCaches(cache, mockNetbox(FAILING), TTL)
    expect(cache.get('site:AAA1')).toMatchObject({ unrackedDevices: [ROUTER] })
  })
})

describe('prewarmCaches', () => {
  test('warms sites, circuits and every site detail', async () => {
    const cache = new TtlCache()
    await prewarmCaches(cache, mockNetbox(), TTL)
    expect(cache.get('sites')).toBeDefined()
    expect(cache.get('circuits')).toBeDefined()
    expect(cache.get('site:AAA1')).toEqual({ racks: [], cables: [], power: { panels: [], feeds: [] } })
    expect(cache.get('site:BBB1')).toEqual({ racks: [], cables: [], power: { panels: [], feeds: [] } })
  })

  test('caps concurrent site fetches', async () => {
    const cache = new TtlCache()
    let inFlight = 0
    let maxInFlight = 0
    const netbox = mockNetbox({
      getSites: async () =>
        ['A', 'B', 'C', 'D', 'E'].map((n, i) => ({
          id: String(i), name: n, latitude: 0, longitude: 0, ...SITE_META,
        })),
      getSiteRacks: async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 5))
        inFlight--
        return []
      },
    })
    await prewarmCaches(cache, netbox, TTL, 2)
    expect(maxInFlight).toBeLessThanOrEqual(2)
    expect(cache.get('site:E')).toBeDefined()
  })

  test('a failing site does not abort the rest', async () => {
    const cache = new TtlCache()
    const netbox = mockNetbox({
      getSiteRacks: async (site: string) => {
        if (site === 'AAA1') throw new Error('boom')
        return []
      },
    })
    await prewarmCaches(cache, netbox, TTL)
    expect(cache.get('site:AAA1')).toBeUndefined()
    expect(cache.get('site:BBB1')).toBeDefined()
  })

  test('refreshes existing entries in place (no eviction window)', async () => {
    const cache = new TtlCache()
    cache.set('site:AAA1', { racks: ['old'], cables: [] }, 60_000)
    await prewarmCaches(cache, mockNetbox(), TTL)
    expect(cache.get('site:AAA1')).toEqual({ racks: [], cables: [], power: { panels: [], feeds: [] } })
  })

  test('test_loadSiteDetail_includesUnrackedDevicesAndDegradesOnError', async () => {
    const unracked = {
      id: '900',
      name: 'rtr-pe-bru02',
      position: null,
      face: null,
      roleName: 'router_pe',
      roleColor: '9c27b0',
      uHeight: 1,
      model: 'n540-24z8q2c-m',
      manufacturer: 'Cisco',
      isFullDepth: true,
      status: 'active',
      serial: null,
      assetTag: null,
      description: null,
      platform: 'iosxr',
      primaryIp: null,
      oobIp: null,
    }
    const detail = await loadSiteDetail(
      mockNetbox({ getSiteUnrackedDevices: async () => [unracked] }),
      'bru',
    )
    expect(detail.unrackedDevices).toEqual([unracked])
    expect(allSiteDevices(detail)).toEqual([unracked])

    // Errors in getSiteUnrackedDevices must never break site loading.
    const fallback = await loadSiteDetail(
      mockNetbox({
        getSiteUnrackedDevices: async () => {
          throw new Error('graphql error')
        },
      }),
      'bru',
    )
    expect(fallback.unrackedDevices).toBeUndefined()
  })
})
