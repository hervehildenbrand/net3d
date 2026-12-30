// Two inventories hold a device with the same name. The collector knows the name
// once: its live data, history and inventory record must reach the owner only.

import { describe, expect, test, vi } from 'vitest'
import type { DeviceVxlanSummary, LinkOpticSummary, TrafficHistoryResponse } from '@net3d/shared'
import { buildApp } from '../src/app'
import type { SiteCable } from '../src/cables'
import type { CollectorDeviceRecord, NetstatexClient } from '../src/netstatex'
import type { PrometheusClient } from '../src/prometheus'
import type { SoTClient } from '../src/sot/client'
import { createCompositeClient } from '../src/sot/composite'
import type { Site, SiteDevice, SiteRack } from '../src/sot/types'

const DC1_IP = '192.0.2.10'
const LAB1_IP = '198.51.100.10'

const site = (id: string, name: string): Site => ({
  id, name, latitude: null, longitude: null, region: null, status: 'active', physicalAddress: null,
  facility: null, role: null, rackCount: 1, deviceCount: 1, hasActiveDevices: true,
})
const device = (name: string, primaryIp: string | null, serial: string | null = null): SiteDevice => ({
  id: '7', name, position: 1, face: 'front', roleName: 'leaf', roleColor: '3b82f6', uHeight: 1, model: 'm',
  manufacturer: 'v', isFullDepth: true, status: 'active', serial, assetTag: null, description: null,
  platform: null, primaryIp, oobIp: null,
})
const rack = (devices: SiteDevice[]): SiteRack => ({ id: '7', name: 'rack-a', uHeight: 42, location: null, devices })
/** A circuit landing on a port of `sw1`. */
const circuitCable = (cid: string): SiteCable => ({
  id: '7', type: null, status: 'connected', color: '',
  a: { kind: 'device', name: 'Ethernet1', deviceName: 'sw1', rackName: 'rack-a', ifaceType: null, termType: 'interface', pairedPort: null },
  b: { kind: 'circuit', name: cid, deviceName: null, rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
})

/** One inventory: one site, one rack, one device named `sw1`. */
function inventory(siteName: string, sw1: SiteDevice, over: Partial<SoTClient> = {}): SoTClient {
  return {
    getSites: async () => [site('7', siteName)],
    getCircuits: async () => [],
    getSiteRacks: async () => [rack([sw1])],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async () => ({}),
    getStatus: async () => ({ backend: 'netbox', version: '4.2', napalmAvailable: false }),
    ...over,
  }
}

const optic: LinkOpticSummary = {
  pmd: null, vendorPart: null, lanes: 1, rxMinDbm: -2, rxMaxDbm: -2, txMinDbm: -1, txMaxDbm: -1,
  rxLos: false, txFault: false, severity: 'ok',
}
const vxlan: DeviceVxlanSummary = {
  interface: 'Vxlan1', operState: 'up', sourceInterface: null, udpPort: 4789, l2VniCount: 1, l3VniCount: 0,
  vniDownCount: 0, remoteVtepCount: 0, dropPkts: null, stale: false,
  vnis: [{ vni: 10010, type: 'l2', vlan: '10', vrf: null, operState: 'up', floodVtepCount: null }],
}

/** The collector knows one `sw1`, at the given management address. */
function collector(mgmtHost: string | null, over: Partial<NetstatexClient> = {}): NetstatexClient {
  const record: CollectorDeviceRecord = {
    name: 'sw1', platform: 'eos', stale: false, lldpLive: true, domains: {}, mgmtHost,
    facts: {
      hostname: 'sw1', softwareVersion: '4.30', bootTime: null, lastConfigChange: null, clockSkewSeconds: null,
      vendor: 'v', model: 'm', serialNo: 'SN-DC1', hardwareVersion: null, description: null,
      lastRebootReason: null, lastRebootTime: null,
    },
  }
  return {
    deviceNames: async () => ['sw1'],
    devices: async () => [record],
    interfaces: async () => ({ Ethernet1: { rxBps: 1, txBps: 2, capacityBps: 10, stale: false } }),
    interfaceSnapshots: async () => ({}),
    topology: async () => ({ facts: [], nodeSids: {} }),
    bgp: async () => ({ neighbors: [], peerGroups: [] }),
    descriptions: async () => ({ Ethernet1: 'to sw1 Ethernet2' }),
    optics: async () => ({ Ethernet1: optic }),
    lldpSnapshot: async () => ({ available: true, byDevice: { sw1: { Ethernet1: [{ hostname: 'peer', port: 'Ethernet9' }] } } }),
    ...over,
  }
}

const noStats = { last: null, avg: null, p95: null, max: null }
const history = (available: boolean): TrafficHistoryResponse => ({
  available, source: null, range: '24h', stepSec: 300, points: [], rxStats: noStats, txStats: noStats,
})
function prom(over: Partial<PrometheusClient> = {}): PrometheusClient {
  return {
    resolveDevice: async (name) => name,
    queryTargets: vi.fn<PrometheusClient['queryTargets']>(async () => history(true)),
    ...over,
  }
}

interface Fixture {
  deferLab?: boolean
  mgmtHost?: string | null
  main?: Partial<SoTClient>
  lab?: Partial<SoTClient>
  netstatex?: NetstatexClient
  prometheus?: PrometheusClient
}

/** `main` holds DC1 and `lab` holds LAB1; both sites hold a `sw1`. Load both unless the test needs a cold start. */
async function twoInventories(fx: Fixture = {}) {
  const bodies: string[] = []
  const app = buildApp({
    netbox: createCompositeClient([
      { key: 'main', backend: 'netbox', client: inventory('DC1', device('sw1', `${DC1_IP}/24`, 'SN-DC1'), fx.main) },
      { key: 'lab', backend: 'netbox', client: inventory('LAB1', device('sw1', `${LAB1_IP}/24`, 'SN-LAB1'), fx.lab) },
    ]),
    netstatex: fx.netstatex ?? collector(fx.mgmtHost === undefined ? DC1_IP : fx.mgmtHost),
    prometheus: fx.prometheus,
    reliabilitySampleIntervalMs: 0,
    outagePollIntervalMs: 0,
  })
  const call = async (url: string) => {
    const res = await app.inject({ method: 'GET', url })
    bodies.push(res.body)
    return res
  }
  const get = async (url: string) => {
    const res = await call(url)
    expect(res.statusCode, url).toBe(200)
    return res.json()
  }
  await get('/api/sites')
  await get('/api/sites/DC1')
  if (!fx.deferLab) await get('/api/sites/LAB1')
  return { app, call, get, bodies }
}

describe('a device name shared by two inventories', () => {
  test('test_telemetrySite_sharedName_onlyTheOwnerGetsLiveData', async () => {
    const { get } = await twoInventories()
    expect((await get('/api/telemetry/sites/DC1')).devices).toHaveProperty('sw1')
    expect((await get('/api/telemetry/sites/LAB1')).devices).toEqual({})
  })

  test('test_siteLldp_sharedName_nonOwnerGetsNoCollectorRows', async () => {
    const { get } = await twoInventories()
    expect((await get('/api/sites/DC1/lldp')).devices).toHaveProperty('sw1')
    expect((await get('/api/sites/LAB1/lldp')).devices).toEqual({})
  })

  test('test_deviceOptics_sharedName_nonOwnerGetsEmpty', async () => {
    const { get } = await twoInventories()
    expect(await get('/api/telemetry/sites/LAB1/devices/sw1/optics')).toEqual({ optics: {} })
    expect(await get('/api/telemetry/sites/DC1/devices/sw1/optics')).toEqual({ optics: { Ethernet1: optic } })
  })

  test('test_deviceDescriptions_sharedName_nonOwnerGetsNotDescribed', async () => {
    const { get } = await twoInventories()
    expect(await get('/api/telemetry/sites/LAB1/devices/sw1/descriptions')).toEqual({ described: false, interfaces: {} })
    expect((await get('/api/telemetry/sites/DC1/devices/sw1/descriptions')).described).toBe(true)
  })

  test('test_siteDevices_sharedName_nonOwnerLooksUnmonitored', async () => {
    const { get } = await twoInventories()
    const nothingKnown = await twoInventories({ netstatex: collector(null, { deviceNames: async () => [], devices: async () => [] }) })
    expect(await get('/api/telemetry/sites/LAB1/devices')).toEqual(await nothingKnown.get('/api/telemetry/sites/LAB1/devices'))
    expect((await get('/api/telemetry/sites/DC1/devices')).devices).toHaveProperty('sw1')
  })

  test('test_siteDeviceDetail_sharedName_nonOwnerIsUnknown', async () => {
    const { call } = await twoInventories()
    expect((await call('/api/telemetry/sites/LAB1/devices/sw1')).statusCode).toBe(404)
    expect((await call('/api/telemetry/sites/DC1/devices/sw1')).statusCode).toBe(200)
  })

  test('test_fabricIndex_sharedName_nonOwnerSiteGetsNoDeviceOfThatName', async () => {
    const { get } = await twoInventories({ netstatex: collector(DC1_IP, { vxlan: async () => ({ sw1: vxlan }) }) })
    const lab = await get('/api/telemetry/sites/LAB1/fabric-index')
    const dc = await get('/api/telemetry/sites/DC1/fabric-index')
    expect([Object.keys(lab.devices), lab.vnis]).toEqual([[], []])
    expect([Object.keys(dc.devices), dc.vnis.map((v: { vni: number }) => v.vni)]).toEqual([['sw1'], [10010]])
  })

  test('test_historyInterface_shadowedDeviceOfOpenSite_answers404', async () => {
    const { call } = await twoInventories({ prometheus: prom() })
    const shadowed = await call('/api/telemetry/history/interface?device=sw1&interface=Ethernet1&site=LAB1')
    expect(shadowed.statusCode).toBe(404)
    expect(shadowed.json()).toEqual({ error: 'unknown_device' })
    expect((await call('/api/telemetry/history/interface?device=sw1&interface=Ethernet1&site=DC1')).statusCode).toBe(200)
    // without a site the request is served as before
    expect((await call('/api/telemetry/history/interface?device=sw1&interface=Ethernet1')).statusCode).toBe(200)
  })

  test('test_historyInterface_multiTargetThroughAShadowedDevice_answers404', async () => {
    // a trunk chart of LAB1 sums ports by device name: through LAB1's sw1 it would sum DC1's ports
    const prometheus = prom()
    const { call } = await twoInventories({ prometheus })
    const shadowed = await call('/api/telemetry/history/interface?target=sw1:Ethernet1,other1:Ethernet2&site=LAB1')
    expect(shadowed.statusCode).toBe(404)
    expect(shadowed.json()).toEqual({ error: 'unknown_device' })
    expect(prometheus.queryTargets).not.toHaveBeenCalled()
    expect((await call('/api/telemetry/history/interface?target=sw1:Ethernet1,other1:Ethernet2&site=DC1')).statusCode).toBe(200)
    expect((await call('/api/telemetry/history/interface?target=other1:Ethernet1&site=LAB1')).statusCode).toBe(200)
    expect((await call('/api/telemetry/history/interface?target=sw1:Ethernet1')).statusCode).toBe(200)
  })

  test('test_historyInterface_farEndDeviceNotInTheSite_isServed', async () => {
    const { call } = await twoInventories({ prometheus: prom() })
    expect((await call('/api/telemetry/history/interface?device=other1&interface=Ethernet1&site=LAB1')).statusCode).toBe(200)
  })

  test('test_historyInterface_shadowedFallbackDeviceOfOpenSite_isNotUsed', async () => {
    // `srv1` has no history of its own; its switch port would stand in, but LAB1 does not own `sw1`
    const prometheus = prom({ resolveDevice: async (name) => (name === 'sw1' ? name : null) })
    const { get } = await twoInventories({ prometheus })
    const q = 'device=srv1&interface=eth0&fallbackDevice=sw1&fallbackInterface=Ethernet1'
    expect((await get(`/api/telemetry/history/interface?${q}&site=LAB1`)).available).toBe(false)
    expect(prometheus.queryTargets).not.toHaveBeenCalled()
    expect((await get(`/api/telemetry/history/interface?${q}&site=DC1`)).available).toBe(true)
  })

  test('test_power_laterSiteTakesOwnership_refreshesLiveAndCachedTotals', async () => {
    const querySitePower = vi.fn<NonNullable<PrometheusClient['querySitePower']>>(async (_, names, racks) =>
      ({ names, rack: racks.get('rack-a') }) as never)
    const queryPowerHistory = vi.fn<NonNullable<PrometheusClient['queryPowerHistory']>>(async ({ devices }) =>
      ({ watts: devices?.length ? 100 : 0 }) as never)
    const { get } = await twoInventories({
      mgmtHost: LAB1_IP, deferLab: true, prometheus: prom({ querySitePower, queryPowerHistory }),
    })
    const readings = () => Promise.all([
      get('/api/telemetry/sites/DC1/power'),
      get('/api/telemetry/history/power?scope=site&site=DC1'),
      get('/api/telemetry/history/power?scope=rack&site=DC1&target=rack-a'),
    ])
    expect(await readings()).toEqual([{ names: ['sw1'], rack: ['sw1'] }, { watts: 100 }, { watts: 100 }])
    await get('/api/sites/LAB1')
    const after = [{ names: [], rack: [] }, { watts: 0 }, { watts: 0 }]
    expect(await readings()).toEqual(after)
    expect(await readings()).toEqual(after)
    expect(querySitePower).toHaveBeenCalledTimes(2)
    expect(queryPowerHistory).toHaveBeenCalledTimes(4)
  })

  test('test_sitePower_sharedName_nonOwnerSiteLeavesTheDeviceOut', async () => {
    const querySitePower = vi.fn<NonNullable<PrometheusClient['querySitePower']>>(async () => ({}) as never)
    const { get } = await twoInventories({ prometheus: prom({ querySitePower }) })
    await get('/api/telemetry/sites/LAB1/power')
    await get('/api/telemetry/sites/DC1/power')
    expect(querySitePower.mock.calls.map(([s, names, byRack]) => [s, names, [...byRack]])).toEqual([
      ['LAB1', [], [['rack-a', []]]],
      ['DC1', ['sw1'], [['rack-a', ['sw1']]]],
    ])
  })

  test('test_powerHistory_sharedName_nonOwnerSiteLeavesTheDeviceOut', async () => {
    const queryPowerHistory = vi.fn<NonNullable<PrometheusClient['queryPowerHistory']>>(async () => ({}) as never)
    const { call } = await twoInventories({ prometheus: prom({ queryPowerHistory }) })
    expect((await call('/api/telemetry/history/power?scope=site&site=LAB1')).statusCode).toBe(200)
    expect((await call('/api/telemetry/history/power?scope=rack&site=LAB1&target=rack-a')).statusCode).toBe(200)
    expect((await call('/api/telemetry/history/power?scope=site&site=DC1')).statusCode).toBe(200)
    expect(queryPowerHistory.mock.calls.map(([o]) => [o.scope, o.site, o.devices])).toEqual([
      ['site', 'LAB1', []],
      ['rack', 'LAB1', []],
      ['site', 'DC1', ['sw1']],
    ])
    const shadowed = await call('/api/telemetry/history/power?scope=device&site=LAB1&target=sw1')
    expect(shadowed.statusCode).toBe(404)
    expect(shadowed.json()).toEqual({ error: 'unknown_device' })
    expect((await call('/api/telemetry/history/power?scope=device&site=DC1&target=sw1')).statusCode).toBe(200)
    expect(queryPowerHistory).toHaveBeenCalledTimes(4)
  })

  test('test_circuitTelemetry_sharedName_circuitOnTheNonOwnerIsLeftOut', async () => {
    const { get } = await twoInventories({
      main: { getSiteCables: async () => [circuitCable('C-DC1')] },
      lab: { getSiteCables: async () => [circuitCable('C-LAB1')] },
    })
    // the collector's sw1 is DC1's: its port must not be read as the far end of LAB1's circuit
    expect(Object.keys((await get('/api/telemetry/circuits')).circuits)).toEqual(['C-DC1'])
  })

  test('test_circuitHistory_firstRequestAfterStart_readsTheCollectorAddressBeforeChoosingTheOwner', async () => {
    // the collector's sw1 is LAB1's; nothing has loaded the collector's device list yet
    const prometheus = prom()
    const { get } = await twoInventories({
      mgmtHost: LAB1_IP,
      prometheus,
      main: { getSiteCables: async () => [circuitCable('C-DC1')] },
      lab: { getSiteCables: async () => [circuitCable('C-LAB1')] },
    })
    expect((await get('/api/telemetry/history/circuit?cids=C-DC1&fromSite=DC1')).available).toBe(false)
    expect(prometheus.queryTargets).not.toHaveBeenCalled()
    expect((await get('/api/telemetry/history/circuit?cids=C-LAB1&fromSite=LAB1')).available).toBe(true)
    expect(vi.mocked(prometheus.queryTargets).mock.calls[0]![0]).toEqual([{ device: 'sw1', iface: 'Ethernet1', flip: false }])
  })

  test('test_wanOutages_firstPollAfterStart_countsTheOwnersCircuitAtOnce', async () => {
    // only LAB1 has a circuit, and the collector's sw1 is LAB1's: the first poll must already read it
    const interfaces = vi.fn(async () => ({ Ethernet1: { rxBps: 1, txBps: 2, capacityBps: 10, stale: false } }))
    const { get } = await twoInventories({
      netstatex: collector(LAB1_IP, { interfaces }),
      lab: {
        getSiteCables: async () => [circuitCable('C-LAB1')],
        getCircuits: async () => [{
          id: '7', cid: 'C-LAB1', provider: null, siteA: 'LAB1', siteZ: 'DC1', commitRate: null, status: 'active', description: null,
        }],
      },
    })
    await get('/api/circuits')
    await get('/api/telemetry/wan-outages')
    expect(interfaces).toHaveBeenCalledWith('sw1')
  })

  test('test_deviceIndex_sharedName_marksTheDeviceThatDoesNotOwnTheName', async () => {
    // both stay findable by the search; views that join sites by device name leave the marked one out
    const index = async (mgmtHost: string) =>
      ((await (await twoInventories({ mgmtHost })).get('/api/devices')) as { siteName: string; shadowed?: boolean }[]).map(
        (d) => [d.siteName, d.shadowed ?? false],
      )
    expect(await index(DC1_IP)).toEqual([['DC1', false], ['LAB1', true]])
    expect(await index(LAB1_IP)).toEqual([['DC1', true], ['LAB1', false]])
  })

  test('test_siteTopology_factsReportedUnderAShadowedName_areLeftOutOfThatSite', async () => {
    // the collector's sw1 is DC1's. Its adjacency to x1 (a LAB1 device) is DC1's link: in LAB1's
    // diagram it must not be drawn on LAB1's own sw1, and neither must its segment id
    const fact = (device: string, remote: string) => ({
      layer: 'isis' as const, device, iface: 'Ethernet1', remote, remoteIface: 'Ethernet9', up: true, label: '',
    })
    const netstatex = collector(DC1_IP, {
      topology: async () => ({ facts: [fact('sw1', 'x1'), fact('x1', 'sw1')], nodeSids: { sw1: 101, x1: 102 } }),
    })
    const { get } = await twoInventories({
      netstatex,
      lab: { getSiteRacks: async () => [rack([device('sw1', `${LAB1_IP}/24`), { ...device('x1', null), id: '8' }])] },
    })
    const lab = await get('/api/telemetry/topology/sites/LAB1')
    // what x1 itself reports stays; what the other sw1 reports does not
    expect(lab.facts.map((f: { device: string }) => f.device)).toEqual(['x1'])
    expect(lab.nodeSids).toEqual({ x1: 102 })
    const dc = await get('/api/telemetry/topology/sites/DC1')
    expect(dc.facts.map((f: { device: string }) => f.device)).toEqual(['sw1', 'x1'])
    expect(dc.nodeSids).toEqual({ sw1: 101, x1: 102 })
  })

  test('test_ownerRule_collectorAddressMatchesLaterSource_laterSourceOwns', async () => {
    const { get } = await twoInventories({ mgmtHost: LAB1_IP })
    expect((await get('/api/telemetry/sites/LAB1')).devices).toHaveProperty('sw1')
    expect((await get('/api/telemetry/sites/DC1')).devices).toEqual({})
  })

  test('test_ownerRule_onlyTheLaterSiteLoadedAndAddressContradicts_nobodyOwns', async () => {
    // right after a cold start: LAB1 is loaded, DC1 (the true owner) is not yet
    const app = buildApp({
      netbox: createCompositeClient([
        { key: 'main', backend: 'netbox', client: inventory('DC1', device('sw1', `${DC1_IP}/24`)) },
        { key: 'lab', backend: 'netbox', client: inventory('LAB1', device('sw1', `${LAB1_IP}/24`)) },
      ]),
      netstatex: collector(DC1_IP),
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })
    await app.inject({ method: 'GET', url: '/api/sites/LAB1' })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/LAB1' })
    expect(res.json()).toEqual({ devices: {} })
  })

  test('test_ownerRule_collectorDeviceListDown_firstSourceOwns', async () => {
    const netstatex = collector(DC1_IP, { devices: async () => { throw new Error('collector down') } })
    const { get } = await twoInventories({ netstatex })
    expect((await get('/api/telemetry/sites/DC1')).devices).toHaveProperty('sw1')
    expect((await get('/api/telemetry/sites/LAB1')).devices).toEqual({})
  })

  test('test_telemetryResponses_neverContainTheCollectorAddress', async () => {
    const { call, bodies } = await twoInventories({ prometheus: prom() })
    for (const s of ['DC1', 'LAB1']) {
      await call(`/api/telemetry/sites/${s}`)
      await call(`/api/sites/${s}/lldp`)
      await call(`/api/telemetry/sites/${s}/devices`)
      await call(`/api/telemetry/sites/${s}/devices/sw1`)
      await call(`/api/telemetry/sites/${s}/devices/sw1/optics`)
      await call(`/api/telemetry/sites/${s}/devices/sw1/descriptions`)
      await call(`/api/telemetry/sites/${s}/fabric-index`)
      await call(`/api/telemetry/history/interface?device=sw1&interface=Ethernet1&site=${s}`)
    }
    await call('/api/telemetry/alarms')
    await call('/api/telemetry/circuits')
    await call('/api/status?includeDevices=1')
    // the inventory's own address of a device is part of the site detail; the collector's must never be
    const telemetry = bodies.slice(3).join('\n')
    expect(telemetry).not.toContain(DC1_IP)
    expect(telemetry).not.toContain('mgmtHost')
    expect(bodies.length).toBeGreaterThan(20)
  })

  test('test_statusPage_sharedName_usesTheOwnersInventoryRecord', async () => {
    const { get } = await twoInventories()
    const status = await get('/api/status?includeDevices=1')
    const row = status.devices.find((d: { name: string }) => d.name === 'sw1')
    expect(row.site).toBe('DC1')
    expect(row.driftTags ?? []).not.toContain('serial')
    expect(status.reconciliation.serialMismatch).toBe(0)
  })

  test('test_statusPage_laterSourceOwnsTheName_usesItsInventoryRecord', async () => {
    const { get } = await twoInventories({ mgmtHost: LAB1_IP })
    const status = await get('/api/status?includeDevices=1')
    const row = status.devices.find((d: { name: string }) => d.name === 'sw1')
    expect(row.site).toBe('LAB1')
    // the collector reports SN-DC1 while the owner's record says SN-LAB1: a real mismatch, and it is shown
    expect(status.reconciliation.serialMismatch).toBe(1)
  })
})

describe('BGP on a merged inventory', () => {
  async function labPeer(host: string, napalmAvailable: boolean) {
    const name = 'lab1-edge'
    const napalm = vi.fn(async () => ({}))
    const netstatex = collector(host)
    const devices = netstatex.devices!
    const { get } = await twoInventories({
      main: { getStatus: async () => ({ backend: 'netbox', version: null, napalmAvailable: true }) },
      lab: {
        getSiteRacks: async () => [rack([device(name, LAB1_IP)])],
        getStatus: async () => ({ backend: 'netbox', version: null, napalmAvailable }),
        napalm,
      },
      netstatex: {
        ...netstatex,
        devices: async () => (await devices()).map((d) => ({ ...d, name })),
        bgp: async () => ({
          neighbors: [{
            device: name, network_instance: 'INET', neighbor_address: '203.0.113.1',
            peer_as: 3356, local_as: 65000, peer_type: 'EXTERNAL', peer_group: 'IPV4-AS3356-TRANSIT',
            description: null, session_state: 'ESTABLISHED', last_established: null, established_transitions: 1,
            afi_safis: { IPV4_UNICAST: { received: null, accepted: null, installed: null, sent: 1 } },
            telemetry_state: 'LIVE', last_update: '2026-01-01T00:00:00Z',
          }],
          peerGroups: [],
        }),
      },
    })
    const { stubs } = await get('/api/telemetry/bgp')
    return { get, stubs, napalm }
  }

  test('test_bgp_contradictedAddress_sitePrefixCannotRestoreOwnership', async () => {
    const { stubs } = await labPeer(DC1_IP, true)
    expect(stubs).toEqual([])
  })

  test.each([false, true])('test_bgpSessions_ownerLiveQueries_%s', async (enabled) => {
    const { get, stubs, napalm } = await labPeer(LAB1_IP, enabled)
    expect(stubs).toHaveLength(1)
    const result = await get(`/api/telemetry/bgp/stubs/${encodeURIComponent(stubs[0].id)}/sessions`)
    expect(napalm).toHaveBeenCalledTimes(enabled ? 1 : 0)
    expect(result.source).toBe(enabled ? 'napalm' : 'gnmi')
  })
})

describe('site LLDP on a merged inventory', () => {
  test('test_siteLldp_siteOfASourceWithoutLiveQueries_isNotSwept', async () => {
    const dialled: string[] = []
    const app = buildApp({
      netbox: createCompositeClient([
        {
          key: 'main', backend: 'netbox',
          client: inventory('DC1', device('sw1', null), {
            getStatus: async () => ({ backend: 'netbox', version: '4.2', napalmAvailable: true }),
            napalm: async (id) => { dialled.push(`main:${id}`); return { get_lldp_neighbors: {} } },
          }),
        },
        {
          key: 'lab', backend: 'infrahub',
          client: inventory('LAB1', device('sw2', null), {
            getStatus: async () => ({ backend: 'infrahub', version: '1.3', napalmAvailable: false }),
            napalm: async (id) => { dialled.push(`lab:${id}`); throw new Error('no live queries here') },
          }),
        },
      ]),
    })
    for (const url of ['/api/sites', '/api/sites/DC1', '/api/sites/LAB1']) await app.inject({ method: 'GET', url })
    const lab = (await app.inject({ method: 'GET', url: '/api/sites/LAB1/lldp' })).json()
    expect(lab).toEqual({ devices: {}, pending: [], failed: [], total: 0 })
    const dc = (await app.inject({ method: 'GET', url: '/api/sites/DC1/lldp' })).json()
    expect(dc.pending).toEqual(['7'])
    await vi.waitFor(() => expect(dialled).toEqual(['main:7']))
  })
})
