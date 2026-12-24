import { describe, expect, test } from 'vitest'
import { decodePolyline5 } from '@net3d/shared'
import { buildApp } from '../src/app'
import type { NetBoxClient } from '../src/netbox'
import type { NetstatexClient } from '../src/netstatex'

function makeFakeNetbox(): NetBoxClient {
  return {
    getStatus: async () => ({ backend: 'netbox', version: '4.1', napalmAvailable: false }),
    getSites: async () => [
      {
        id: '1',
        name: 'ams1',
        latitude: 52.3,
        longitude: 4.9,
        region: null,
        status: 'ACTIVE',
        physicalAddress: null,
        facility: null,
        role: null,
        rackCount: 1,
        deviceCount: 1,
        hasActiveDevices: null,
      },
    ],
    getSiteRacks: async () => [
      {
        id: 'r1',
        name: 'R1',
        uHeight: 42,
        location: null,
        devices: [
          {
            id: 'd1',
            name: 'ams1-r1',
            position: 10,
            face: 'front',
            uHeight: 1,
            isFullDepth: true,
            roleName: 'router',
            roleColor: '#3b82f6',
            manufacturer: 'Arista',
            model: '7050',
            platform: 'arista-eos',
            status: 'active',
            primaryIp: null,
            oobIp: null,
            serial: null,
            assetTag: null,
            description: null,
          },
        ],
      },
    ],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    getCircuits: async () => [],
    napalm: async () => ({}),
  }
}

function makeFakeNetstatex(): NetstatexClient {
  return {
    deviceNames: async () => ['ams1-r1'],
    topology: async () => ({ facts: [], nodeSids: {}, circuits: [] }),
    bgp: async () => ({ neighbors: [], peerGroups: [] }),
    descriptions: async () => ({}),
    interfaceSnapshots: async () => ({}),
    interfaces: async () => ({}),
    health: async () => ({
      status: 'ok',
      version: '1.0',
      uptimeSeconds: 100,
      devicesTotal: 1,
      devicesLive: 1,
      devicesStale: 0,
      devicesUnknown: 0,
    }),
    devices: async () => [
      {
        name: 'ams1-r1',
        platform: 'arista-eos',
        stale: false,
        lldpLive: true,
        domains: {
          interface: { state: 'LIVE', lastReceive: '2026-12-08T00:00:00Z', lastError: null },
          bgp: { state: 'STALE', lastReceive: null, lastError: 'timeout' },
        },
        facts: {
          hostname: 'ams1-r1',
          softwareVersion: '4.34',
          bootTime: null,
          lastConfigChange: null,
          clockSkewSeconds: 2,
          vendor: 'Arista',
          model: '7050',
          serialNo: null,
          hardwareVersion: null,
          description: null,
          lastRebootReason: null,
          lastRebootTime: null,
        },
      },
    ],
  } as unknown as NetstatexClient
}

describe('API payload splits and encodings', () => {
  test('test_statusRoute_includeDevicesZero_omitsDevicesAndReturnsDeviceCount', async () => {
    const app = buildApp({ netbox: makeFakeNetbox(), netstatex: makeFakeNetstatex() })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const noDevs = await app.inject({ method: 'GET', url: '/api/status?includeDevices=0' })
    expect(noDevs.statusCode).toBe(200)
    const noDevsBody = noDevs.json()
    expect(noDevsBody.devices).toEqual([])
    expect(noDevsBody.deviceCount).toBe(1)

    const withCompactDevs = await app.inject({ method: 'GET', url: '/api/status?includeDevices=1&compact=1' })
    expect(withCompactDevs.statusCode).toBe(200)
    const compactBody = withCompactDevs.json()
    expect(compactBody.deviceCount).toBe(1)
    expect(compactBody.devices).toHaveLength(1)
    // Healthy LIVE error-free domain stripped; non-LIVE/error domain kept
    expect(compactBody.devices[0].domains.interface).toBeUndefined()
    expect(compactBody.devices[0].domains.bgp).toBeDefined()
    expect('ifStale' in compactBody.devices[0]).toBe(false)
    expect('memoryPct' in compactBody.devices[0]).toBe(false)
    expect('ntpSynced' in compactBody.devices[0]).toBe(false)
    expect('clockSkewMs' in compactBody.devices[0]).toBe(false)
  })

  test('test_circuitRoutes_encodingPolyline5_roundTripsAndKeepsNoStore', async () => {
    const coords: [number, number][] = [
      [48.85341, 2.3488],
      [48.85123, 2.36871],
      [52.3676, 4.9041],
    ]
    const app = buildApp({
      netbox: makeFakeNetbox(),
      circuitRoutes: { 'CID-100': coords },
    })

    const res = await app.inject({ method: 'GET', url: '/api/circuit-routes?encoding=polyline5' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    const body = res.json()
    expect(body.encoding).toBe('polyline5')
    expect(typeof body.routes['CID-100']).toBe('string')
    expect(decodePolyline5(body.routes['CID-100'])).toEqual(coords)
  })

  test('test_devicesRoute_compactOne_omitsUnreadPositionAndStatus', async () => {
    const app = buildApp({ netbox: makeFakeNetbox() })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const res = await app.inject({ method: 'GET', url: '/api/devices?compact=1' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toHaveLength(1)
    expect(body[0].name).toBe('ams1-r1')
    expect('position' in body[0]).toBe(false)
    expect('status' in body[0]).toBe(false)
  })

  test('test_statusRoute_includeDevicesZero_includesEvpnVxlanRollupsAndKeepsDevicesEmpty', async () => {
    const baseNetstatex = makeFakeNetstatex()
    const netstatex = {
      ...baseNetstatex,
      bgp: async () => ({
        neighbors: [
          {
            device: 'ams1-r1',
            network_instance: 'default',
            neighbor_address: '192.0.2.10',
            peer_as: 65100,
            local_as: 65001,
            peer_type: 'INTERNAL',
            peer_group: 'EVPN',
            description: 'evpn',
            session_state: 'ACTIVE',
            last_established: null,
            established_transitions: 1,
            afi_safis: { L2VPN_EVPN: { received: 0, accepted: 0, installed: 0, sent: 0, active: true } },
            telemetry_state: 'LIVE',
            last_update: '2026-12-08T00:00:00Z',
          },
        ],
        peerGroups: [],
      }),
      evpn: async () => ({
        'ams1-r1': {
          eviCount: 6,
          l2VniCount: 5,
          l3VniCount: 1,
          macCount: 210,
          type2Routes: 400,
          type3Routes: 10,
          type5Routes: 20,
          esiCount: 2,
          esiDownCount: 0,
          esis: [],
          stale: false,
        },
      }),
      vxlan: async () => ({
        'ams1-r1': {
          interface: 'Vxlan1',
          operState: 'UP',
          sourceInterface: 'Loopback1',
          udpPort: 4789,
          l2VniCount: 5,
          l3VniCount: 1,
          vniDownCount: 0,
          remoteVtepCount: 4,
          dropPkts: null,
          vnis: [],
          stale: false,
        },
      }),
    } as unknown as NetstatexClient

    const app = buildApp({ netbox: makeFakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const noDevs = await app.inject({ method: 'GET', url: '/api/status?includeDevices=0' })
    expect(noDevs.statusCode).toBe(200)
    const noDevsBody = noDevs.json()
    expect(noDevsBody.devices).toEqual([])
    expect(noDevsBody.deviceCount).toBe(1)
    expect(noDevsBody.rollups.evpn).toMatchObject({ devicesReporting: 1, eviTotal: 6, macTotal: 210 })
    expect(noDevsBody.rollups.vxlan).toMatchObject({ devicesReporting: 1, tunnelsUp: 1, remoteVtepsMax: 4 })
    expect(noDevs.body).not.toContain('192.0.2.10')

    const compactRes = await app.inject({ method: 'GET', url: '/api/status?includeDevices=1&compact=1' })
    expect(compactRes.statusCode).toBe(200)
    const compactRow = compactRes.json().devices[0]
    expect(compactRow.bgpTotal).toBe(1)
    expect(compactRow.bgpDown).toBe(1)
    expect(compactRow.evpnEviCount).toBe(6)
    expect(compactRow.vxlanOperState).toBe('UP')
    expect(compactRow.vxlanVniCount).toBe(6)

    await app.close()
  })
})
