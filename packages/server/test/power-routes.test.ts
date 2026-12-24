import { describe, expect, test, vi } from 'vitest'
import type { PowerHistoryResponse, SitePowerTelemetry } from '@net3d/shared'
import { buildApp } from '../src/app'
import type { NetBoxClient, NetBoxSite, SiteRack } from '../src/netbox'
import { PrometheusBusyError, type PrometheusClient } from '../src/prometheus'

const SITES: NetBoxSite[] = [
  {
    id: '1',
    name: 'dc1',
    latitude: 48.8,
    longitude: 2.3,
    region: 'EMEA',
    status: 'ACTIVE',
    physicalAddress: null,
    facility: null,
    role: null,
    rackCount: 1,
    deviceCount: 3,
    hasActiveDevices: true,
  },
]

const RACKS: SiteRack[] = [
  {
    id: '10',
    name: 'cabinet_1',
    uHeight: 42,
    location: 'hall_2',
    devices: [
      {
        id: '101',
        name: 'pdu401',
        position: null,
        face: null,
        roleName: 'pdu',
        roleColor: '607d8b',
        uHeight: 0,
        model: 'px2_2886',
        manufacturer: 'Raritan',
        isFullDepth: false,
        status: 'active',
        serial: null,
        assetTag: null,
        description: null,
        platform: null,
        primaryIp: null,
        oobIp: null,
      },
      {
        id: '102',
        name: 'lf401',
        position: 41,
        face: 'FRONT',
        roleName: 'switch_leaf',
        roleColor: '2196f3',
        uHeight: 1,
        model: 'DCS-7050SX3',
        manufacturer: 'Arista',
        isFullDepth: true,
        status: 'active',
        serial: null,
        assetTag: null,
        description: null,
        platform: null,
        primaryIp: null,
        oobIp: null,
      },
    ],
  },
]

function fakeNetbox(): NetBoxClient {
  return {
    getSites: async () => SITES,
    getCircuits: async () => [],
    getSiteRacks: async () => RACKS,
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async () => ({}),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
  }
}

const SAMPLE_SITE_POWER: SitePowerTelemetry = {
  site: 'dc1',
  collectedAt: '2026-12-04T21:00:00.000Z',
  totalPowerW: 1500,
  legAW: 1500,
  legBW: 0,
  imbalance: 1,
  monitoredRackCount: 1,
  pduCount: 1,
  measuredDeviceCount: 1,
  racks: {},
  pdus: {},
  devices: {},
}

const SAMPLE_HISTORY: PowerHistoryResponse = {
  available: true,
  range: '24h',
  stepSec: 300,
  points: [
    [1700000000, 1400],
    [1700000300, 1500],
  ],
  stats: { min: 1400, avg: 1450, p95: 1500, max: 1500, last: 1500 },
}

function fakeProm(overrides: Partial<PrometheusClient> = {}): PrometheusClient {
  return {
    resolveDevice: async () => null,
    queryTargets: async () => ({
      available: false,
      range: '24h',
      stepSec: 300,
      source: null,
      points: [],
      rxStats: { last: null, avg: null, p95: null, max: null },
      txStats: { last: null, avg: null, p95: null, max: null },
    }),
    querySitePower: vi.fn(async () => SAMPLE_SITE_POWER),
    queryPowerHistory: vi.fn(async () => SAMPLE_HISTORY),
    ...overrides,
  }
}

describe('power telemetry routes', () => {
  test('test_meta_withAndWithoutPrometheus_togglesPowerTelemetryAvailable', async () => {
    const appWith = await buildApp({ netbox: fakeNetbox(), prometheus: fakeProm() })
    const resWith = await appWith.inject({ method: 'GET', url: '/api/meta' })
    expect(resWith.statusCode).toBe(200)
    expect(resWith.json().powerTelemetryAvailable).toBe(true)
    expect(resWith.json().telemetryAvailable).toBeUndefined()
    await appWith.close()

    const appWithout = await buildApp({ netbox: fakeNetbox() })
    const resWithout = await appWithout.inject({ method: 'GET', url: '/api/meta' })
    expect(resWithout.statusCode).toBe(200)
    expect(resWithout.json().powerTelemetryAvailable).toBeUndefined()

    const res404 = await appWithout.inject({ method: 'GET', url: '/api/telemetry/sites/dc1/power' })
    expect(res404.statusCode).toBe(404)
    await appWithout.close()
  })

  test('test_sitePowerRoute_unknownSite_returns404', async () => {
    const app = await buildApp({ netbox: fakeNetbox(), prometheus: fakeProm() })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/dc1/power' })
    expect(res.statusCode).toBe(404)
    expect(res.json().error).toBe('unknown_site')
    await app.close()
  })

  test('test_sitePowerRoute_warmSite_returnsCachedTelemetry', async () => {
    const prom = fakeProm()
    const app = await buildApp({ netbox: fakeNetbox(), prometheus: prom })
    // Warm site detail first (as browser always does)
    const siteRes = await app.inject({ method: 'GET', url: '/api/sites/dc1' })
    expect(siteRes.statusCode).toBe(200)

    const r1 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/dc1/power' })
    const r2 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/dc1/power' })
    expect(r1.statusCode).toBe(200)
    expect(r1.json().totalPowerW).toBe(1500)
    expect(r2.statusCode).toBe(200)
    expect(prom.querySitePower).toHaveBeenCalledTimes(1)
    await app.close()
  })

  test('test_sitePowerRoute_prometheusErrors_mapTo429And503', async () => {
    const busyApp = await buildApp({
      netbox: fakeNetbox(),
      prometheus: fakeProm({
        querySitePower: async () => {
          throw new PrometheusBusyError()
        },
      }),
    })
    await busyApp.inject({ method: 'GET', url: '/api/sites/dc1' })
    const busyRes = await busyApp.inject({ method: 'GET', url: '/api/telemetry/sites/dc1/power' })
    expect(busyRes.statusCode).toBe(429)
    await busyApp.close()

    const errApp = await buildApp({
      netbox: fakeNetbox(),
      prometheus: fakeProm({
        querySitePower: async () => {
          throw new Error('upstream down')
        },
      }),
    })
    await errApp.inject({ method: 'GET', url: '/api/sites/dc1' })
    const errRes = await errApp.inject({ method: 'GET', url: '/api/telemetry/sites/dc1/power' })
    expect(errRes.statusCode).toBe(503)
    await errApp.close()
  })

  test('test_powerHistoryRoute_validationAndCaching_returnsExpectedCodes', async () => {
    const prom = fakeProm()
    const app = await buildApp({ netbox: fakeNetbox(), prometheus: prom })

    const badScope = await app.inject({ method: 'GET', url: '/api/telemetry/history/power?scope=nope&site=dc1' })
    expect(badScope.statusCode).toBe(400)

    const missingTarget = await app.inject({ method: 'GET', url: '/api/telemetry/history/power?scope=pdu&site=dc1' })
    expect(missingTarget.statusCode).toBe(400)

    const badRange = await app.inject({ method: 'GET', url: '/api/telemetry/history/power?scope=site&site=dc1&range=99y' })
    expect(badRange.statusCode).toBe(400)

    const ok1 = await app.inject({ method: 'GET', url: '/api/telemetry/history/power?scope=pdu&site=dc1&target=pdu401&range=24h' })
    const ok2 = await app.inject({ method: 'GET', url: '/api/telemetry/history/power?scope=pdu&site=dc1&target=pdu401&range=24h' })
    expect(ok1.statusCode).toBe(200)
    expect(ok1.json().available).toBe(true)
    expect(ok2.statusCode).toBe(200)
    expect(prom.queryPowerHistory).toHaveBeenCalledTimes(1)

    const badSrc = await app.inject({ method: 'GET', url: '/api/telemetry/history/power?scope=device&site=dc1&target=lf401&source=idrac' })
    expect(badSrc.statusCode).toBe(400)

    const withSrc = await app.inject({ method: 'GET', url: '/api/telemetry/history/power?scope=device&site=dc1&target=lf401&source=netstatex&range=24h' })
    expect(withSrc.statusCode).toBe(200)
    expect(prom.queryPowerHistory).toHaveBeenLastCalledWith({
      scope: 'device',
      site: 'dc1',
      target: 'lf401',
      source: 'netstatex',
      range: '24h',
    })
    await app.close()
  })

  test('test_powerHistoryRoute_siteAndRack_passTheirDeviceNames', async () => {
    const prom = fakeProm()
    const app = await buildApp({ netbox: fakeNetbox(), prometheus: prom })
    const get = (q: string) => app.inject({ method: 'GET', url: `/api/telemetry/history/power?site=dc1&range=24h&${q}` })
    // the device list comes from the loaded site; an empty answer must not be cached before that
    expect((await get('scope=site')).statusCode).toBe(404)
    await app.inject({ method: 'GET', url: '/api/sites/dc1' })

    expect((await get('scope=site')).statusCode).toBe(200)
    expect(prom.queryPowerHistory).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'site', devices: ['pdu401', 'lf401'] }))
    expect((await get('scope=rack&target=CABINET_1')).statusCode).toBe(200)
    expect(prom.queryPowerHistory).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'rack', devices: ['pdu401', 'lf401'] }))
    expect((await get('scope=rack&target=nope')).statusCode).toBe(404)
    await app.close()
  })
})
