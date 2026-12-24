import { describe, expect, test, vi } from 'vitest'
import { buildApp } from '../src/app'
import type { NetBoxClient, NetBoxSite, SiteRack } from '../src/netbox'
import type { NetstatexClient } from '../src/netstatex'
import { scopeTopology } from '../src/topology'

// pass-through spy: real scoping, but countable (app.ts imports it as a named ESM binding)
vi.mock('../src/topology', async (importOriginal) => {
  const m = await importOriginal<typeof import('../src/topology')>()
  return { ...m, scopeTopology: vi.fn(m.scopeTopology) }
})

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
      {
        id: '1',
        name: 'edge-router-1',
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
      },
    ],
  },
]

function fakeNetbox(): NetBoxClient {
  return {
    getSites: async () => [SITE],
    getCircuits: async () => [],
    getSiteRacks: async () => RACKS,
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id, method) => ({ [method]: {} }),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
  }
}

function fakeNetstatex(overrides: Partial<NetstatexClient> = {}): NetstatexClient {
  return {
    deviceNames: vi.fn(async () => ['edge-router-1']),
    interfaces: vi.fn(async () => ({})),
    interfaceSnapshots: vi.fn(async () => ({})),
    topology: vi.fn(async () => ({ facts: [], nodeSids: {} })),
    bgp: vi.fn(async () => ({ neighbors: [], peerGroups: [] })),
    descriptions: vi.fn(async () => ({})),
    ...overrides,
  }
}

async function warmedApp(netstatex: NetstatexClient) {
  vi.mocked(scopeTopology).mockClear()
  const app = buildApp({ netbox: fakeNetbox(), netstatex })
  await app.inject({ method: 'GET', url: '/api/sites' })
  expect((await app.inject({ method: 'GET', url: '/api/sites/site-a' })).statusCode).toBe(200)
  return app
}

describe('scoped topology cache', () => {
  test('test_topology_site_route_repeat_viewers_reuse_scoped_result', async () => {
    const app = await warmedApp(fakeNetstatex())
    const bodies = []
    for (let i = 0; i < 3; i++)
      bodies.push((await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })).json())
    expect(scopeTopology).toHaveBeenCalledTimes(1)
    expect(bodies[1]).toEqual(bodies[0])
    expect(bodies[2]).toEqual(bodies[0])
  })

  test('test_topology_backbone_route_repeat_viewers_reuse_scoped_result', async () => {
    const app = await warmedApp(fakeNetstatex())
    for (let i = 0; i < 3; i++) await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(scopeTopology).toHaveBeenCalledTimes(1)
  })

  test('test_topology_site_route_outage_is_not_cached', async () => {
    let calls = 0
    const netstatex = fakeNetstatex({
      topology: vi.fn(async () => {
        if (++calls === 1) throw new Error('netstatex: no endpoint answered')
        return { facts: [], nodeSids: {} }
      }),
    })
    const app = await warmedApp(netstatex)
    expect((await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })).statusCode).toBe(503)
    expect((await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })).statusCode).toBe(200)
  })
})
