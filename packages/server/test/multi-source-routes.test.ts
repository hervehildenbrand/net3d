import { describe, expect, test } from 'vitest'
import { buildApp } from '../src/app'
import type { SoTClient } from '../src/sot/client'
import { createCompositeClient } from '../src/sot/composite'
import type { Site, SiteDevice, SiteRack } from '../src/sot/types'

const site = (id: string, name: string): Site => ({
  id, name, latitude: null, longitude: null, region: null, status: 'active', physicalAddress: null,
  facility: null, role: null, rackCount: 1, deviceCount: 1, hasActiveDevices: true,
})
const device = (id: string, name: string): SiteDevice => ({
  id, name, position: 1, face: 'front', roleName: 'leaf', roleColor: '3b82f6', uHeight: 1, model: 'm',
  manufacturer: 'v', isFullDepth: true, status: 'active', serial: null, assetTag: null, description: null,
  platform: null, primaryIp: null, oobIp: null,
})
const rack = (id: string, devices: SiteDevice[]): SiteRack => ({ id, name: `rack-${id}`, uHeight: 42, location: null, devices })

/** A fake inventory holding one site with one rack and one device; every record id is '7'. */
function makeSoT(siteName: string, deviceName: string, calls: string[], overrides: Partial<SoTClient> = {}): SoTClient {
  return {
    getSites: async () => [site('7', siteName)],
    getCircuits: async () => [],
    getSiteRacks: async (s) => {
      calls.push(`racks(${s})`)
      return s === siteName ? [rack('7', [device('7', deviceName)])] : []
    },
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (id, method) => {
      calls.push(`napalm(${id},${method})`)
      return { [method]: { ok: true } }
    },
    getStatus: async () => ({ backend: 'netbox', version: '4.2', napalmAvailable: true }),
    ...overrides,
  }
}

function twoSourceApp() {
  const main: string[] = []
  const lab: string[] = []
  const app = buildApp({
    netbox: createCompositeClient([
      { key: 'main', backend: 'netbox', client: makeSoT('DC1', 'sw1', main) },
      { key: 'lab', backend: 'netbox', client: makeSoT('LAB1', 'sw2', lab) },
    ]),
  })
  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url })
    expect(res.statusCode).toBe(200)
    return res.json()
  }
  return { get, main, lab }
}

describe('one app on two inventories', () => {
  test('test_sites_twoSources_listsBothWithSourceAndPrefixedIds', async () => {
    const { get } = twoSourceApp()
    const sites = (await get('/api/sites')) as Site[]
    expect(sites.map((s) => s.name)).toEqual(['DC1', 'LAB1'])
    expect(sites.map((s) => s.source)).toEqual(['main', 'lab'])
    expect(sites.map((s) => s.id)).toEqual(['7', 'lab:7'])
  })

  test('test_siteDetail_laterSourceSite_comesFromItsSourceWithPrefixedIds', async () => {
    const { get, main, lab } = twoSourceApp()
    const detail = (await get('/api/sites/LAB1')) as { racks: SiteRack[] }
    expect(detail.racks.map((r) => r.id)).toEqual(['lab:7'])
    expect(detail.racks[0]!.devices.map((d) => [d.id, d.name])).toEqual([['lab:7', 'sw2']])
    expect(lab).toContain('racks(LAB1)')
    expect(main).not.toContain('racks(LAB1)')
  })

  test('test_devices_twoSources_indexHoldsBothSites', async () => {
    const { get } = twoSourceApp()
    await get('/api/sites/DC1')
    await get('/api/sites/LAB1')
    const index = (await get('/api/devices')) as { id: string; name: string; siteName: string }[]
    expect(index.map((d) => [d.id, d.name, d.siteName])).toEqual([
      ['7', 'sw1', 'DC1'],
      ['lab:7', 'sw2', 'LAB1'],
    ])
  })

  test('test_meta_twoSources_reportsEachSource', async () => {
    const { get } = twoSourceApp()
    const meta = (await get('/api/meta')) as { sources: { key: string; reachable: boolean }[] }
    expect(meta.sources.map((s) => [s.key, s.reachable])).toEqual([['main', true], ['lab', true]])
  })

  test('test_napalm_laterSourceDevice_reachesItsSourceWithRawId', async () => {
    const { get, main, lab } = twoSourceApp()
    expect(await get('/api/devices/lab:7/napalm/get_facts')).toEqual({ get_facts: { ok: true } })
    expect(lab).toEqual(['napalm(7,get_facts)'])
    expect(main).toEqual([])
  })
})
