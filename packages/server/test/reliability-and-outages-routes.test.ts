import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { SiteCircuit, TopologyFact } from '@net3d/shared'
import { buildApp } from '../src/app'
import { TtlCache } from '../src/cache'
import type { BgpIfaceSnapshot, RawBgpNeighborDTO, RawBgpPeerGroupDTO } from '../src/bgp'
import type { SiteCable } from '../src/cables'
import { createNetstatexClient, type CollectorDeviceRecord, type NetstatexClient } from '../src/netstatex'
import { createReliabilityStore, type EvaluatedBackboneLink } from '../src/reliability-store'
import type { SoTClient } from '../src/sot/client'
import type { Site, SiteDevice, SiteRack } from '../src/sot/types'
import { createWanOutageStore } from '../src/wan-outages'

const tmpDirs: string[] = []

function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'net3d-rel-outages-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeDevice(id: string, name: string, roleName = 'router'): SiteDevice {
  return {
    id,
    name,
    position: 1,
    face: 'front',
    roleName,
    roleColor: '3b82f6',
    uHeight: 2,
    model: 'MX204',
    manufacturer: 'Juniper',
    isFullDepth: true,
    status: 'active',
    serial: null,
    assetTag: null,
    description: null,
    platform: 'juniper_junos',
    primaryIp: null,
    oobIp: null,
  }
}

const SITES: Site[] = [
  {
    id: '1',
    name: 'ams1',
    latitude: 52.37,
    longitude: 4.89,
    region: 'EMEA',
    status: 'ACTIVE',
    physicalAddress: null,
    facility: null,
    role: 'pop',
    rackCount: 1,
    deviceCount: 4,
    hasActiveDevices: true,
  },
  {
    id: '2',
    name: 'dc1',
    latitude: 48.86,
    longitude: 2.35,
    region: 'EMEA',
    status: 'ACTIVE',
    physicalAddress: null,
    facility: null,
    role: 'pop',
    rackCount: 1,
    deviceCount: 1,
    hasActiveDevices: true,
  },
]

const RACKS_BY_SITE: Record<string, SiteRack[]> = {
  ams1: [
    {
      id: 'r-ams1',
      name: 'R1',
      uHeight: 42,
      location: null,
      devices: [
        makeDevice('10', 'r-ams', 'core-router'),
        makeDevice('11', 'ams1-edge-1', 'border-router'),
        makeDevice('12', 'lf601', 'leaf'),
        makeDevice('13', 'sp601', 'spine'),
      ],
    },
  ],
  dc1: [
    {
      id: 'r-dc1',
      name: 'R1',
      uHeight: 42,
      location: null,
      devices: [makeDevice('20', 'r-par', 'core-router')],
    },
  ],
}

const CIRCUIT_CABLE_AMS: SiteCable = {
  id: 'cab-ams-1',
  type: 'smf',
  status: 'CONNECTED',
  color: '',
  a: {
    kind: 'circuit',
    name: 'CID-1',
    deviceName: null,
    rackName: null,
    ifaceType: null,
    termType: 'other',
    pairedPort: null,
  },
  b: {
    kind: 'device',
    name: 'et-0/0/1',
    deviceName: 'r-ams',
    rackName: 'R1',
    ifaceType: '100gbase-x-qsfp28',
    termType: 'interface',
    pairedPort: null,
  },
}

const CIRCUIT_CABLE_PAR: SiteCable = {
  id: 'cab-par-1',
  type: 'smf',
  status: 'CONNECTED',
  color: '',
  a: {
    kind: 'circuit',
    name: 'CID-1',
    deviceName: null,
    rackName: null,
    ifaceType: null,
    termType: 'other',
    pairedPort: null,
  },
  b: {
    kind: 'device',
    name: 'et-0/0/1',
    deviceName: 'r-par',
    rackName: 'R1',
    ifaceType: '100gbase-x-qsfp28',
    termType: 'interface',
    pairedPort: null,
  },
}

const CIRCUITS: SiteCircuit[] = [
  {
    id: '100',
    cid: 'CID-1',
    provider: 'Arelion',
    siteA: 'ams1',
    siteZ: 'dc1',
    commitRate: 100_000_000,
    status: 'active',
    description: null,
  },
]

function makeSoT(overrides: Partial<SoTClient> = {}): SoTClient {
  return {
    getSites: async () => SITES,
    getCircuits: async () => CIRCUITS,
    getSiteRacks: async (site: string) => RACKS_BY_SITE[site] ?? [],
    getSiteCables: async (site: string) =>
      site === 'ams1' ? [CIRCUIT_CABLE_AMS] : site === 'dc1' ? [CIRCUIT_CABLE_PAR] : [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async () => ({}),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
    ...overrides,
  }
}

async function warmAllSoT(app: ReturnType<typeof buildApp>): Promise<void> {
  await app.inject({ method: 'GET', url: '/api/sites' })
  await app.inject({ method: 'GET', url: '/api/sites/ams1' })
  await app.inject({ method: 'GET', url: '/api/sites/dc1' })
  await app.inject({ method: 'GET', url: '/api/circuits' })
}

function makeBgpNeighbor(overrides: Partial<RawBgpNeighborDTO> = {}): RawBgpNeighborDTO {
  return {
    device: 'ams1-edge-1',
    network_instance: 'INET',
    neighbor_address: '198.51.100.42',
    peer_as: 174,
    local_as: 65000,
    peer_type: 'EXTERNAL',
    peer_group: 'IPV4-TRANSIT-COGENT',
    description: 'TRANSIT:COGENT:100G',
    session_state: 'ESTABLISHED',
    last_established: '2026-12-01T00:00:00Z',
    established_transitions: 1,
    afi_safis: {
      IPV4_UNICAST: { received: 900_000, accepted: 900_000, installed: 900_000, sent: 100 },
    },
    telemetry_state: 'LIVE',
    last_update: '2026-12-08T16:00:00Z',
    ...overrides,
  }
}

function makeBgpPeerGroup(overrides: Partial<RawBgpPeerGroupDTO> = {}): RawBgpPeerGroupDTO {
  return {
    device: 'ams1-edge-1',
    network_instance: 'INET',
    peer_group: 'IPV4-TRANSIT-COGENT',
    peer_type: 'EXTERNAL',
    peer_as: 174,
    afi_safis: {
      IPV4_UNICAST: { received: 900_000, accepted: 900_000, installed: 900_000, sent: 100 },
    },
    interfaces: ['et-0/0/9'],
    telemetry_state: 'LIVE',
    last_update: '2026-12-08T16:00:00Z',
    ...overrides,
  }
}

function makeNetstatex(overrides: Partial<NetstatexClient> = {}): NetstatexClient {
  return {
    deviceNames: vi.fn(async () => ['r-ams', 'r-par', 'ams1-edge-1', 'lf601', 'sp601']),
    interfaces: vi.fn(async () => ({
      'et-0/0/1': { rxBps: 1e9, txBps: 1e9, capacityBps: 1e11, stale: false },
    })),
    interfaceSnapshots: vi.fn(async () => ({
      'et-0/0/1': {
        rxBps: 1e9,
        txBps: 1e9,
        capacityBps: 1e11,
        stale: false,
        operState: 'UP',
        adminState: 'UP',
      },
    })),
    optics: vi.fn(async () => ({})),
    descriptions: vi.fn(async () => ({})),
    lldp: vi.fn(async () => ({})),
    topology: vi.fn(async () => ({ facts: [], nodeSids: {} })),
    bgp: vi.fn(async () => ({ neighbors: [], peerGroups: [] })),
    devices: vi.fn(async (): Promise<CollectorDeviceRecord[]> => [
      {
        name: 'r-ams',
        platform: 'juniper-junos',
        stale: false,
        lldpLive: true,
        facts: null,
        domains: { isis: { state: 'LIVE', lastReceive: null, lastError: null } },
      },
      {
        name: 'r-par',
        platform: 'juniper-junos',
        stale: false,
        lldpLive: true,
        facts: null,
        domains: { isis: { state: 'LIVE', lastReceive: null, lastError: null } },
      },
    ]),
    ...overrides,
  }
}

function waitFor(cond: () => boolean, timeoutMs = 1_500, stepMs = 15): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const check = () => {
      if (cond()) {
        resolve()
        return
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error('waitFor timed out'))
        return
      }
      setTimeout(check, stepMs)
    }
    check()
  })
}

describe('Reliability & WAN Outages HTTP routes and background pollers', () => {
  test('test_reliabilityAndWanOutagesRoutes_withoutNetstatex_return404', async () => {
    const app = buildApp({ netbox: makeSoT() })
    await warmAllSoT(app)

    const r1 = await app.inject({ method: 'GET', url: '/api/telemetry/reliability' })
    const r2 = await app.inject({ method: 'GET', url: '/api/telemetry/reliability/link?ids=cid:CID-1' })
    const r3 = await app.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })

    expect(r1.statusCode).toBe(404)
    expect(r2.statusCode).toBe(404)
    expect(r3.statusCode).toBe(404)
    await app.close()
  })

  test('test_reliabilityRoutes_validInvalidWindowAndIdsCap_returnsSummaryAndDetail', async () => {
    const store = createReliabilityStore()
    const now = Date.now()
    const baseLink1: EvaluatedBackboneLink = {
      id: 'cid:CID-1',
      cid: 'CID-1',
      edgeId: 'r-ams~r-par',
      siteA: 'ams1',
      siteZ: 'dc1',
      provider: 'Arelion',
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'r-ams', port: 'et-0/0/1', site: 'ams1' },
        { device: 'r-par', port: 'et-0/0/1', site: 'dc1' },
      ],
      state: 'up',
      upSince: new Date(now - 3_600_000).toISOString(),
    }
    const baseLink2: EvaluatedBackboneLink = {
      id: 'port:r-ams:et-0/0/2~r-par:et-0/0/2',
      cid: null,
      edgeId: 'r-ams~r-par',
      siteA: 'ams1',
      siteZ: 'dc1',
      provider: null,
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'r-ams', port: 'et-0/0/2', site: 'ams1' },
        { device: 'r-par', port: 'et-0/0/2', site: 'dc1' },
      ],
      state: 'up',
      upSince: new Date(now - 3_600_000).toISOString(),
    }
    // Seed history with one brief down episode on cid:CID-1
    store.recordSample([baseLink1, baseLink2], now - 300_000)
    store.recordSample([{ ...baseLink1, state: 'down', upSince: null }, baseLink2], now - 240_000)
    store.recordSample([baseLink1, baseLink2], now - 180_000)
    store.recordSample([baseLink1, baseLink2], now - 5_000)

    const app = buildApp({
      netbox: makeSoT(),
      netstatex: makeNetstatex(),
      reliabilityStore: store,
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })

    // Default window is 30d and route is exempt from rate limiting
    const defRes = await app.inject({ method: 'GET', url: '/api/telemetry/reliability' })
    expect(defRes.statusCode).toBe(200)
    expect(defRes.headers['x-ratelimit-limit']).toBeUndefined()
    const defBody = defRes.json()
    expect(defBody.window).toBe('30d')
    expect(defBody.links).toHaveLength(2)
    expect(defBody.fleet.linkCount).toBe(2)
    expect(defBody.carriers.some((c: { provider: string }) => c.provider === 'Arelion')).toBe(true)

    // Explicit valid windows
    const r24h = await app.inject({ method: 'GET', url: '/api/telemetry/reliability?window=24h' })
    expect(r24h.statusCode).toBe(200)
    expect(r24h.json().window).toBe('24h')

    const r7d = await app.inject({ method: 'GET', url: '/api/telemetry/reliability?window=7d' })
    expect(r7d.statusCode).toBe(200)
    expect(r7d.json().window).toBe('7d')

    // Invalid window -> 400
    const badWin = await app.inject({ method: 'GET', url: '/api/telemetry/reliability?window=90d' })
    expect(badWin.statusCode).toBe(400)
    expect(badWin.json()).toEqual({ error: 'invalid_window' })

    // Detail endpoint: valid single and multi ID
    const detRes = await app.inject({
      method: 'GET',
      url: '/api/telemetry/reliability/link?ids=cid:CID-1,port:r-ams:et-0/0/2~r-par:et-0/0/2&window=24h',
    })
    expect(detRes.statusCode).toBe(200)
    expect(detRes.headers['x-ratelimit-limit']).toBeUndefined()
    const detBody = detRes.json()
    expect(detBody.window).toBe('24h')
    expect(detBody.items).toHaveLength(2)
    expect(detBody.items[0].id).toBe('cid:CID-1')
    expect(detBody.items[0].buckets.length).toBeGreaterThan(0)
    expect(detBody.items[0].outages).toHaveLength(1)

    // Privacy check: no IPv4 or system_id in responses
    expect(defRes.body).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
    expect(detRes.body).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)

    // Detail validation errors: empty ids, missing ids, >12 ids, invalid window
    const emptyIds = await app.inject({ method: 'GET', url: '/api/telemetry/reliability/link?ids=&window=24h' })
    expect(emptyIds.statusCode).toBe(400)

    const missingIds = await app.inject({ method: 'GET', url: '/api/telemetry/reliability/link?window=24h' })
    expect(missingIds.statusCode).toBe(400)

    const thirteenIds = Array.from({ length: 13 }, (_, i) => `cid:CID-${i + 1}`).join(',')
    const tooManyIds = await app.inject({
      method: 'GET',
      url: `/api/telemetry/reliability/link?ids=${encodeURIComponent(thirteenIds)}&window=24h`,
    })
    expect(tooManyIds.statusCode).toBe(400)

    const badDetWin = await app.inject({
      method: 'GET',
      url: '/api/telemetry/reliability/link?ids=cid:CID-1&window=1y',
    })
    expect(badDetWin.statusCode).toBe(400)
    expect(badDetWin.json()).toEqual({ error: 'invalid_window' })

    await app.close()
  })

  test('test_wanOutagesRoute_tracksDownAdminDownAndRecoveryAcrossRestarts', async () => {
    const dir = makeTmpDir()

    let circuitState: 'down' | 'admin_down' = 'down'
    let bgpUp = false

    const makeCollector = () =>
      makeNetstatex({
        deviceNames: vi.fn(async () => ['r-ams', 'r-par', 'ams1-edge-1']),
        interfaces: vi.fn(async () => ({
          'et-0/0/1': { rxBps: 0, txBps: 0, capacityBps: 1e11, stale: false },
        })),
        interfaceSnapshots: vi.fn(async (dev: string): Promise<Record<string, BgpIfaceSnapshot>> => {
          if (dev === 'ams1-edge-1') {
            return {
              'et-0/0/9': {
                rxBps: bgpUp ? 2e9 : 0,
                txBps: bgpUp ? 1e9 : 0,
                capacityBps: 1e11,
                stale: false,
                operState: bgpUp ? 'UP' : 'DOWN',
                adminState: 'UP',
                description: 'TRANSIT:COGENT:100G',
              },
            }
          }
          return {
            'et-0/0/1': {
              rxBps: 0,
              txBps: 0,
              capacityBps: 1e11,
              stale: false,
              operState: 'DOWN',
              adminState: circuitState === 'admin_down' ? 'DOWN' : 'UP',
            },
          }
        }),
        bgp: vi.fn(async () => ({
          neighbors: [
            makeBgpNeighbor({
              neighbor_address: '198.51.100.42',
              session_state: bgpUp ? 'ESTABLISHED' : 'ACTIVE',
            }),
          ],
          peerGroups: [makeBgpPeerGroup()],
        })),
      })

    // Boot 1: detect active circuit + BGP outages and persist to disk
    const app1 = buildApp({
      netbox: makeSoT(),
      netstatex: makeCollector(),
      wanOutageStore: createWanOutageStore(dir),
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })
    await warmAllSoT(app1)

    const res1 = await app1.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
    expect(res1.statusCode).toBe(200)
    expect(res1.headers['x-ratelimit-limit']).toBeUndefined()
    const body1 = res1.json()
    const activeIds1 = body1.active.map((r: { id: string }) => r.id).sort()
    expect(activeIds1).toContain('circuit:CID-1')
    expect(activeIds1.some((id: string) => id.startsWith('bgp:'))).toBe(true)
    // Privacy: zero neighbor IPs in HTTP response or disk file
    expect(res1.body).not.toContain('198.51.100.42')
    const persistedRaw = readFileSync(join(dir, 'wan-outages.json'), 'utf8')
    expect(persistedRaw).not.toContain('198.51.100.42')
    await app1.close()

    // Boot 2: restart with cold cache — must return persisted active outages without false recovery
    const collector2 = makeCollector()
    const app2 = buildApp({
      netbox: makeSoT(),
      netstatex: collector2,
      wanOutageStore: createWanOutageStore(dir),
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })

    const coldRes = await app2.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
    expect(coldRes.statusCode).toBe(200)
    const coldBody = coldRes.json()
    expect(coldBody.active.map((r: { id: string }) => r.id).sort()).toEqual(activeIds1)
    expect(coldBody.history).toHaveLength(0)
    // Cold boot should not invoke upstream collectors when prerequisites are unwarmed
    expect(collector2.bgp).not.toHaveBeenCalled()
    expect(collector2.topology).not.toHaveBeenCalled()
    expect(collector2.deviceNames).not.toHaveBeenCalled()

    // Now transition CID-1 to admin_down and BGP stub to recovered, warm SoT caches, and poll
    circuitState = 'admin_down'
    bgpUp = true
    await warmAllSoT(app2)

    const warmRes = await app2.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
    expect(warmRes.statusCode).toBe(200)
    const warmBody = warmRes.json()
    expect(warmBody.active).toHaveLength(0)
    expect(warmBody.adminDown.map((r: { id: string }) => r.id)).toEqual(['circuit:CID-1'])
    const histById = new Map<string, { id: string; resolution?: string; status: string }>(
      warmBody.history.map((r: { id: string; resolution?: string; status: string }) => [r.id, r]),
    )
    expect(histById.get('circuit:CID-1')?.resolution).toBe('admin_down')
    const bgpHist = warmBody.history.find((r: { id: string }) => r.id.startsWith('bgp:'))
    expect(bgpHist?.status).toBe('recovered')
    expect(bgpHist?.resolution).toBe('recovered')
    expect(warmRes.body).not.toContain('198.51.100.42')

    await app2.close()
  })

  test('test_wanOutagesRoute_collectorOutage_returns503WithoutClearingPersistedActive', async () => {
    const dir = makeTmpDir()

    // Seed an active circuit outage on disk via App 1
    const app1 = buildApp({
      netbox: makeSoT(),
      netstatex: makeNetstatex({
        interfaceSnapshots: vi.fn(async () => ({
          'et-0/0/1': {
            rxBps: 0,
            txBps: 0,
            capacityBps: 1e11,
            stale: false,
            operState: 'DOWN',
            adminState: 'UP',
          },
        })),
      }),
      wanOutageStore: createWanOutageStore(dir),
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })
    await warmAllSoT(app1)
    const seeded = await app1.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
    expect(seeded.statusCode).toBe(200)
    expect(seeded.json().active.map((r: { id: string }) => r.id)).toContain('circuit:CID-1')
    await app1.close()

    // Restart App 2 with all collector feeds failing
    const failingNetstatex = makeNetstatex({
      deviceNames: vi.fn(async () => {
        throw new Error('collector down')
      }),
      topology: vi.fn(async () => {
        throw new Error('collector down')
      }),
      bgp: vi.fn(async () => {
        throw new Error('collector down')
      }),
      interfaces: vi.fn(async () => {
        throw new Error('collector down')
      }),
      interfaceSnapshots: vi.fn(async () => {
        throw new Error('collector down')
      }),
    })
    const store2 = createWanOutageStore(dir)
    const app2 = buildApp({
      netbox: makeSoT(),
      netstatex: failingNetstatex,
      wanOutageStore: store2,
      reliabilitySampleIntervalMs: 0,
      outagePollIntervalMs: 0,
    })
    await warmAllSoT(app2)

    const failRes = await app2.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
    expect(failRes.statusCode).toBe(503)
    expect(failRes.json()).toEqual({ error: 'telemetry_unavailable' })

    // Persisted active outage on disk must remain intact
    const persistedAfter503 = store2.get()
    expect(persistedAfter503?.active.map((r) => r.id)).toContain('circuit:CID-1')
    await app2.close()
  })

  test('test_wanOutagesRoute_preservesInternetBgpVrfIsolationWithoutFabricFanOut', async () => {
    const interfaceSnapshots = vi.fn(async (dev: string): Promise<Record<string, BgpIfaceSnapshot>> => {
      if (dev === 'ams1-edge-1') {
        return {
          'et-0/0/9': {
            rxBps: 5e9,
            txBps: 4e9,
            capacityBps: 1e11,
            stale: false,
            operState: 'UP',
            adminState: 'UP',
            description: 'TRANSIT:COGENT:100G',
          },
        }
      }
      return {
        'et-0/0/1': {
          rxBps: 1e9,
          txBps: 1e9,
          capacityBps: 1e11,
          stale: false,
          operState: 'UP',
          adminState: 'UP',
        },
      }
    })
    const optics = vi.fn(async (_dev: string) => ({}))

    const netstatex = makeNetstatex({
      interfaceSnapshots,
      optics,
      bgp: vi.fn(async () => ({
        neighbors: [
          // Real Internet edge router (VRF INET)
          makeBgpNeighbor({
            device: 'ams1-edge-1',
            network_instance: 'INET',
            neighbor_address: '198.51.100.1',
            peer_group: 'IPV4-TRANSIT-COGENT',
          }),
          // Arista fabric leaf/spine switches with non-Internet EVPN / underlay BGP VRFs
          makeBgpNeighbor({
            device: 'lf601',
            network_instance: 'default',
            neighbor_address: '192.0.2.1',
            peer_as: 65101,
            peer_group: 'EVPN-OVERLAY-PEERS',
            description: 'sp601',
          }),
          makeBgpNeighbor({
            device: 'sp601',
            network_instance: 'VRF-TENANT-EVPN',
            neighbor_address: '192.0.2.2',
            peer_as: 65102,
            peer_group: 'IPVPN-PEERS',
            description: 'lf601',
          }),
        ],
        peerGroups: [
          makeBgpPeerGroup({
            device: 'ams1-edge-1',
            network_instance: 'INET',
            peer_group: 'IPV4-TRANSIT-COGENT',
          }),
          makeBgpPeerGroup({
            device: 'lf601',
            network_instance: 'default',
            peer_group: 'EVPN-OVERLAY-PEERS',
            interfaces: ['Ethernet49/1'],
          }),
          makeBgpPeerGroup({
            device: 'sp601',
            network_instance: 'VRF-TENANT-EVPN',
            peer_group: 'IPVPN-PEERS',
            interfaces: ['Ethernet1/1'],
          }),
        ],
      })),
    })

    const app = buildApp({
      netbox: makeSoT({ getCircuits: async () => [], getSiteCables: async () => [] }),
      netstatex,
      reliabilitySampleIntervalMs: 25,
      outagePollIntervalMs: 25,
    })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
    expect(res.statusCode).toBe(200)

    // Let background pollers fire at least once too
    await new Promise((r) => setTimeout(r, 70))

    const snapDevices = interfaceSnapshots.mock.calls.map(([d]) => d)
    const opticsDevices = optics.mock.calls.map(([d]) => d)

    expect(snapDevices).toContain('ams1-edge-1')
    expect(opticsDevices).toContain('ams1-edge-1')
    expect(snapDevices).not.toContain('lf601')
    expect(snapDevices).not.toContain('sp601')
    expect(opticsDevices).not.toContain('lf601')
    expect(opticsDevices).not.toContain('sp601')

    await app.close()
  })

  test('test_backgroundPollers_recordWithoutBrowserRequestsAndFlushCleanlyOnClose', async () => {
    const dir = makeTmpDir()
    const relStore = createReliabilityStore()
    const flushSpy = vi.spyOn(relStore, 'flush')
    const outageStore = createWanOutageStore(dir)

    const isisFacts: TopologyFact[] = [
      {
        layer: 'isis',
        device: 'r-ams',
        iface: 'et-0/0/1',
        remote: 'r-par',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-01T00:00:00Z',
        stale: false,
      },
      {
        layer: 'isis',
        device: 'r-par',
        iface: 'et-0/0/1',
        remote: 'r-ams',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-01T00:00:00Z',
        stale: false,
      },
    ]

    const topologyFn = vi.fn(async () => ({ facts: isisFacts, nodeSids: {} }))
    const bgpFn = vi.fn(async () => ({
      neighbors: [makeBgpNeighbor({ session_state: 'ACTIVE' })],
      peerGroups: [makeBgpPeerGroup()],
    }))

    const app = buildApp({
      netbox: makeSoT(),
      netstatex: makeNetstatex({
        topology: topologyFn,
        bgp: bgpFn,
        interfaceSnapshots: vi.fn(async (dev: string): Promise<Record<string, BgpIfaceSnapshot>> => {
          if (dev === 'ams1-edge-1') {
            return {
              'et-0/0/9': {
                rxBps: 0,
                txBps: 0,
                capacityBps: 1e11,
                stale: false,
                operState: 'DOWN',
                adminState: 'UP',
                description: 'TRANSIT:COGENT:100G',
              },
            }
          }
          return {
            'et-0/0/1': {
              rxBps: 1e9,
              txBps: 1e9,
              capacityBps: 1e11,
              stale: false,
              operState: 'UP',
              adminState: 'UP',
            },
          }
        }),
      }),
      reliabilityStore: relStore,
      wanOutageStore: outageStore,
      reliabilitySampleIntervalMs: 25,
      outagePollIntervalMs: 25,
    })

    // Warm SoT caches only — never call /api/telemetry/reliability or /api/telemetry/wan-outages
    await warmAllSoT(app)

    await waitFor(
      () => relStore.knownLinks().has('cid:CID-1') && (outageStore.get()?.active.length ?? 0) > 0,
    )

    expect(relStore.knownLinks().has('cid:CID-1')).toBe(true)
    expect(outageStore.get()?.active.some((r) => r.id.startsWith('bgp:'))).toBe(true)

    await app.close()
    expect(flushSpy).toHaveBeenCalledTimes(1)

    // Verify both timers stopped cleanly on close
    const topoCallsAtClose = topologyFn.mock.calls.length
    const bgpCallsAtClose = bgpFn.mock.calls.length
    await new Promise((r) => setTimeout(r, 80))
    expect(topologyFn.mock.calls.length).toBe(topoCallsAtClose)
    expect(bgpFn.mock.calls.length).toBe(bgpCallsAtClose)
  })

  test('test_reliabilityPoller_isisRequestFailsAfterRestart_oldAnswerIsNotReadAsDown', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    let state: 'up' | 'restarting' | 'synced-but-isis-fails' = 'up'
    const adj = (device: string, hostname: string) => ({
      device, interface: 'et-0/0/1.0', level: 2, system_id: hostname, state: 'UP', neighbor_hostname: hostname, telemetry_state: 'LIVE',
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url).split('/api/v1')[1]!
      if (path === '/devices') {
        return Response.json(['r-ams', 'r-par'].map((name) => ({
          name, platform: 'junos', telemetry: { isis: { state: 'LIVE', synced: state !== 'restarting' } },
        })))
      }
      if (path === '/isis/adjacencies') {
        if (state === 'synced-but-isis-fails') return Response.json({}, { status: 500 })
        return Response.json(state === 'up' ? [adj('r-ams', 'r-par'), adj('r-par', 'r-ams')] : [])
      }
      if (path === '/isis/topology') return Response.json({ sources: [], nodes: [], links: [] })
      return Response.json([])
    })
    const app = buildApp({ netbox: makeSoT(), netstatex: createNetstatexClient('http://nsx'), outagePollIntervalMs: 0 })
    await warmAllSoT(app)
    const tick = async (n: number) => {
      for (let i = 0; i < n; i++) {
        vi.advanceTimersByTime(15_010)
        await new Promise((r) => setTimeout(r, 5))
      }
    }
    await tick(4)
    state = 'restarting'
    await tick(1)
    state = 'synced-but-isis-fails'
    await tick(2)
    state = 'up'
    await tick(3)
    const [link] = (await app.inject({ method: 'GET', url: '/api/telemetry/reliability?window=24h' })).json().links
    expect(link).toMatchObject({ currentState: 'up', downSec: 0 })
    expect(link.upSec).toBeGreaterThan(0)
    await app.close()
  })

  test('test_wanOutagesRoute_ospfPartUnread_stillShowsNewIsisOutage', async () => {
    const down: TopologyFact = {
      layer: 'isis', device: 'r-ams', iface: 'et-0/0/7', remote: 'r-par', remoteIface: null, up: false, down: true, label: 'L2 DOWN',
    }
    const netstatex = makeNetstatex({
      topology: vi.fn(async () => ({ facts: [down], nodeSids: {}, failedParts: ['ospf'] })),
    })
    const app = buildApp({ netbox: makeSoT(), netstatex, outagePollIntervalMs: 0, reliabilitySampleIntervalMs: 0 })
    await warmAllSoT(app)
    const body = (await app.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })).json()
    expect(body.active).toMatchObject([{ id: 'igp:r-ams~r-par' }])
    await app.close()
  })

  test('test_pollers_isisPartCannotBeRead_neitherDownNorRecovered', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const fact = (device: string, remote: string, down: boolean): TopologyFact => ({
      layer: 'isis', device, iface: 'et-0/0/7', remote, remoteIface: null, up: !down, ...(down && { down }), label: 'L2',
    })
    let isisRead = true
    let down = false
    const netstatex = makeNetstatex({
      topology: vi.fn(async () => ({
        facts: isisRead ? [fact('r-ams', 'r-par', down), fact('r-par', 'r-ams', down)] : [],
        nodeSids: {},
        failedParts: isisRead ? [] : ['isis'],
      })),
    })
    const app = buildApp({ netbox: makeSoT(), netstatex, outagePollIntervalMs: 0 })
    await warmAllSoT(app)
    const tick = async (n: number) => {
      for (let i = 0; i < n; i++) {
        vi.advanceTimersByTime(15_010)
        await new Promise((r) => setTimeout(r, 5))
      }
    }
    const get = async (path: string) => (await app.inject({ method: 'GET', url: `/api/telemetry/${path}` })).json()

    await tick(4)
    isisRead = false
    await tick(4)
    const [link] = (await get('reliability?window=24h')).links
    expect(link).toMatchObject({ currentState: 'unknown', downSec: 0 })
    expect((await get('topology/backbone')).unavailable).toEqual(['isis'])

    isisRead = true
    down = true
    await tick(4)
    const before = (await get('wan-outages')).active
    expect(before).toMatchObject([{ id: 'igp:r-ams~r-par' }])
    expect(await get('topology/backbone')).not.toHaveProperty('unavailable')
    isisRead = false
    await tick(4)
    const after = await get('wan-outages')
    expect(after.history).toEqual([])
    expect(after.active).toMatchObject([{ startedAt: before[0].startedAt }])
    expect(after.active[0].unobservedSince).toBeUndefined()
    await app.close()
  })

  test('test_circuitsRoute_bfdAndOpticsFail_areNamed', async () => {
    const boom = async () => { throw new Error('HTTP 500') }
    const circuits = async (netstatex: NetstatexClient) => {
      const app = buildApp({ netbox: makeSoT(), netstatex, outagePollIntervalMs: 0, reliabilitySampleIntervalMs: 0 })
      await warmAllSoT(app)
      const body = (await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })).json()
      await app.close()
      return body
    }
    expect((await circuits(makeNetstatex({ bfd: boom, optics: boom }))).unavailable).toEqual(['bfd', 'optics'])
    expect(await circuits(makeNetstatex())).not.toHaveProperty('unavailable')
  })

  test('test_wanOutagesRoute_interfaceQueryOfBgpRouterFails_holdsOutage', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let failing = false
    const netstatex = makeNetstatex({
      bgp: vi.fn(async () => ({ neighbors: [makeBgpNeighbor()], peerGroups: [makeBgpPeerGroup()] })),
      interfaceSnapshots: vi.fn(async (): Promise<Record<string, BgpIfaceSnapshot>> => {
        if (failing) throw new Error('timed out')
        return {
          'et-0/0/9': { rxBps: 0, txBps: 0, capacityBps: 1e11, stale: false, operState: 'DOWN', adminState: 'UP', description: 'EXT:ISP:AS174-COGENT' },
        }
      }),
    })
    const app = buildApp({ netbox: makeSoT(), netstatex, outagePollIntervalMs: 0, reliabilitySampleIntervalMs: 0 })
    await warmAllSoT(app)
    const poll = async () => (await app.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })).json()
    const before = await poll()
    expect(before.active).toHaveLength(1)
    failing = true
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 30_000)
      const { active, history } = await poll()
      expect(history).toEqual([])
      expect(active).toMatchObject([{ id: before.active[0].id, startedAt: before.active[0].startedAt }])
      expect(active[0].unobservedSince).toBeUndefined()
    }
    await app.close()
  })

  test('test_reliabilityPoller_collectorRestartOfAnyLength_logsNoFalseDowntime', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const isis = (device: string, remote: string): TopologyFact => ({
      layer: 'isis', device, iface: 'et-0/0/1', remote, remoteIface: null, up: true, label: 'L2 UP',
    })
    const downSec: Record<string, number> = {}
    for (const ticks of [1, 2, 3, 4, 5, 6, 7, 8]) {
      let ready = true
      const records = await makeNetstatex().devices!()
      const netstatex = makeNetstatex({
        topology: vi.fn(async () => ({
          facts: ready ? [isis('r-ams', 'r-par'), isis('r-par', 'r-ams')] : [],
          nodeSids: {},
        })),
        devices: vi.fn(async () =>
          records.map((r) => ({ ...r, domains: { isis: { ...r.domains!.isis!, synced: ready } } })),
        ),
      })
      const app = buildApp({ netbox: makeSoT(), netstatex, outagePollIntervalMs: 0 })
      await warmAllSoT(app)
      const tick = async (n: number) => {
        for (let i = 0; i < n; i++) {
          vi.advanceTimersByTime(15_010)
          await new Promise((r) => setTimeout(r, 3))
        }
      }
      await tick(8)
      ready = false
      await tick(ticks)
      ready = true
      await tick(8)
      const [link] = (await app.inject({ method: 'GET', url: '/api/telemetry/reliability?window=24h' })).json().links
      expect(link.upSec).toBeGreaterThan(0)
      downSec[`${ticks * 15}s`] = link.downSec
      await app.close()
    }
    expect(downSec).toEqual({ '15s': 0, '30s': 0, '45s': 0, '60s': 0, '75s': 0, '90s': 0, '105s': 0, '120s': 0 })
  })

  test('test_reliabilityPoller_collectorFailure_recordsCollectorOutageWithoutFabricatingState', async () => {
    const relStore = createReliabilityStore()
    const outageSpy = vi.spyOn(relStore, 'recordCollectorOutage')
    const sampleSpy = vi.spyOn(relStore, 'recordSample')

    const app = buildApp({
      netbox: makeSoT(),
      netstatex: makeNetstatex({
        topology: vi.fn(async () => {
          throw new Error('collector unreachable')
        }),
      }),
      reliabilityStore: relStore,
      reliabilitySampleIntervalMs: 25,
      outagePollIntervalMs: 0,
    })
    await warmAllSoT(app)

    await waitFor(() => outageSpy.mock.calls.length > 0)
    expect(outageSpy).toHaveBeenCalled()
    expect(sampleSpy).not.toHaveBeenCalled()

    await app.close()
  })

  test('test_reliabilityLinkRoute_arbitraryIdsDoNotLeakIntoTtlCacheAndStayBounded', async () => {
    const store = createReliabilityStore()
    const queryDetailSpy = vi.spyOn(store, 'queryDetail')
    const cacheGetOrSetSpy = vi.spyOn(TtlCache.prototype, 'getOrSet')
    const cacheDeleteSpy = vi.spyOn(TtlCache.prototype, 'delete')

    // Gate the sampler's topology fetch until the 270-request eviction check finishes
    let releaseSampler!: () => void
    const samplerGate = new Promise<void>((resolve) => {
      releaseSampler = resolve
    })
    const summaryDeleteCount = () =>
      cacheDeleteSpy.mock.calls.filter(([k]) => String(k) === 'telemetry:reliability:30d').length

    const app = buildApp({
      netbox: makeSoT(),
      netstatex: makeNetstatex({
        topology: vi.fn(async () => {
          await samplerGate
          return { facts: [], nodeSids: {} }
        }),
      }),
      reliabilityStore: store,
      reliabilitySampleIntervalMs: 20,
      outagePollIntervalMs: 0,
    })
    await warmAllSoT(app)

    // Query 270 distinct arbitrary IDs (> 256 cap) while sampler invalidation is held back
    for (let i = 0; i < 270; i++) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/telemetry/reliability/link?ids=cid:ARBITRARY-${i}&window=24h`,
      })
      expect(res.statusCode).toBe(200)
    }

    // Never inserted into shared TtlCache and no sampler invalidation occurred yet
    const linkTtlKeys = cacheGetOrSetSpy.mock.calls
      .map(([k]) => String(k))
      .filter((k) => k.startsWith('telemetry:reliability:link:'))
    expect(linkTtlKeys).toHaveLength(0)
    expect(summaryDeleteCount()).toBe(0)

    // Most recent entry is cached locally (no new queryDetail call), oldest was evicted by the 256-entry cap
    const callsBeforeHit = queryDetailSpy.mock.calls.length
    const hitRes = await app.inject({
      method: 'GET',
      url: '/api/telemetry/reliability/link?ids=cid:ARBITRARY-269&window=24h',
    })
    expect(hitRes.statusCode).toBe(200)
    expect(queryDetailSpy.mock.calls.length).toBe(callsBeforeHit)

    const missRes = await app.inject({
      method: 'GET',
      url: '/api/telemetry/reliability/link?ids=cid:ARBITRARY-0&window=24h',
    })
    expect(missRes.statusCode).toBe(200)
    expect(queryDetailSpy.mock.calls.length).toBe(callsBeforeHit + 1)

    // Release the sampler gate and wait for a fresh invalidation cycle
    const deleteCountBeforeRelease = summaryDeleteCount()
    releaseSampler()
    await waitFor(() => summaryDeleteCount() > deleteCountBeforeRelease)

    const deletedLinkKeys = cacheDeleteSpy.mock.calls
      .map(([k]) => String(k))
      .filter((k) => k.startsWith('telemetry:reliability:link:'))
    expect(deletedLinkKeys).toHaveLength(0)

    // After sampler invalidation, ARBITRARY-269 is freshly queried again
    const callsAfterInvalidation = queryDetailSpy.mock.calls.length
    const postSampleRes = await app.inject({
      method: 'GET',
      url: '/api/telemetry/reliability/link?ids=cid:ARBITRARY-269&window=24h',
    })
    expect(postSampleRes.statusCode).toBe(200)
    expect(queryDetailSpy.mock.calls.length).toBe(callsAfterInvalidation + 1)

    await app.close()
  })

  test('test_reliabilityPoller_inFlightSampleAfterAppClose_doesNotWritePostFlush', async () => {
    for (const outcome of ['resolve', 'reject'] as const) {
      const relStore = createReliabilityStore()
      const flushSpy = vi.spyOn(relStore, 'flush')
      const sampleSpy = vi.spyOn(relStore, 'recordSample')
      const outageSpy = vi.spyOn(relStore, 'recordCollectorOutage')

      let releaseTopology!: () => void
      let rejectTopology!: (err: Error) => void
      let topologyStarted = false
      const topologyFn = vi.fn(
        () =>
          new Promise<{ facts: TopologyFact[]; nodeSids: Record<string, number> }>(
            (resolve, reject) => {
              topologyStarted = true
              releaseTopology = () =>
                resolve({
                  facts: [
                    {
                      layer: 'isis',
                      device: 'r-ams',
                      iface: 'et-0/0/1',
                      remote: 'r-par',
                      remoteIface: null,
                      up: true,
                      label: 'L2 UP',
                      upSince: '2026-12-01T00:00:00Z',
                      stale: false,
                    },
                  ],
                  nodeSids: {},
                })
              rejectTopology = reject
            },
          ),
      )

      const app = buildApp({
        netbox: makeSoT(),
        netstatex: makeNetstatex({ topology: topologyFn }),
        reliabilityStore: relStore,
        reliabilitySampleIntervalMs: 15,
        outagePollIntervalMs: 0,
      })
      await warmAllSoT(app)

      // Wait until the sampler enters the in-flight topology fetch
      await waitFor(() => topologyStarted)

      // Close app while the sample is in flight
      await app.close()
      expect(flushSpy).toHaveBeenCalledTimes(1)

      // Settle the in-flight upstream call after onClose + flush completed
      if (outcome === 'resolve') releaseTopology()
      else rejectTopology(new Error('late collector failure'))
      await new Promise((r) => setTimeout(r, 30))

      // Neither recordSample nor recordCollectorOutage may run after flush()
      expect(sampleSpy).not.toHaveBeenCalled()
      expect(outageSpy).not.toHaveBeenCalled()
    }
  })

  test('test_wanOutagesRoute_failedInterfaceSnapshotsOnRouter_neverFalseRecoversActiveCircuit', async () => {
    let nowMs = Date.parse('2026-12-08T12:00:00.000Z')
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    let failSnapshots = false

    try {
      const app = buildApp({
        netbox: makeSoT(),
        netstatex: makeNetstatex({
          deviceNames: vi.fn(async () => ['r-ams', 'r-par']),
          // /interfaces continues succeeding for r-ams & r-par even while /interface-snapshots fails!
          interfaces: vi.fn(async () => ({
            'et-0/0/1': { rxBps: 0, txBps: 0, capacityBps: 1e11, stale: false },
          })),
          interfaceSnapshots: vi.fn(async (dev: string): Promise<Record<string, BgpIfaceSnapshot>> => {
            if (failSnapshots && (dev === 'r-ams' || dev === 'r-par')) {
              throw new Error('snapshot endpoint timeout')
            }
            return {
              'et-0/0/1': {
                rxBps: 0,
                txBps: 0,
                capacityBps: 1e11,
                stale: false,
                operState: 'DOWN',
                adminState: 'UP',
              },
            }
          }),
        }),
        reliabilitySampleIntervalMs: 0,
        outagePollIntervalMs: 0,
      })
      await warmAllSoT(app)

      // Poll 0: circuit:CID-1 is detected DOWN
      const r0 = await app.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
      expect(r0.statusCode).toBe(200)
      expect(r0.json().active.map((r: { id: string }) => r.id)).toContain('circuit:CID-1')

      // Now /interface-snapshots fails past the 15s stale grace for 3 consecutive polls (+25s each)
      failSnapshots = true
      for (let poll = 1; poll <= 3; poll++) {
        nowMs += 25_000
        const res = await app.inject({ method: 'GET', url: '/api/telemetry/wan-outages' })
        expect(res.statusCode).toBe(200)
        const body = res.json()
        expect(body.active.map((r: { id: string }) => r.id)).toContain('circuit:CID-1')
        expect(body.history).toHaveLength(0)
      }

      await app.close()
    } finally {
      nowSpy.mockRestore()
    }
  })
})
