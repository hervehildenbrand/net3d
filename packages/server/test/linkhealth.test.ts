import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNetstatexClient, type NetstatexClient } from '../src/netstatex'
import { buildBgpMap, type RawBgpNeighborDTO, type RawBgpPeerGroupDTO } from '../src/bgp'
import { buildCircuitHealthMap, buildPortHealth } from '../src/circuit-health'
import { resolveTopology } from '../src/topology'
import { buildApp } from '../src/app'
import type { LinkOpticSummary } from '@net3d/shared'
import type { SoTClient } from '../src/sot/client'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('server pure-gNMI link health, optics & IS-IS diagnostics', () => {
  it('test_netstatexClient_interfaceSnapshots_and_optics_projectHealthAndStripSerial', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/interfaces')) {
        return Response.json([
          {
            interface: 'et-0/0/1',
            telemetry_state: 'LIVE',
            oper_state: 'UP',
            admin_state: 'UP',
            description: 'EXT:IX:FRANCE-IX:100G',
            capacity_bps: 100_000_000_000,
            rx_bps: 93_375_337,
            tx_bps: 1_626_545_733,
            rx_pps: 47_203,
            tx_pps: 183_594,
            rx_errors: 725_432,
            tx_errors: 0,
            rx_discards: 590_557_864,
            tx_discards: 0,
            rx_errors_rate: 0,
            tx_errors_rate: null,
            rx_discards_rate: 0,
            tx_discards_rate: null,
            carrier_transitions: 1,
            mtu: 1514,
          },
        ])
      }
      if (u.endsWith('/optics')) {
        return Response.json([
          {
            device: 'tls-edge-1',
            interface: 'et-0/0/1',
            present: true,
            form_factor: 'QSFP-100GBASE-LR4',
            vendor_part: 'JNP-QSFP-100G-LR',
            serial_no: 'SECRET-SN-123',
            ethernet_pmd: '100GBASE LR4',
            thresholds: {
              rx_low_warn_dbm: -10.6,
              rx_low_alarm_dbm: -11.6,
              tx_low_warn_dbm: -4.3,
              tx_low_alarm_dbm: -5.3,
            },
            channels: [
              { index: 0, rx_power_dbm: -3.68, tx_power_dbm: 0.82, rx_los: false, tx_fault: false, rx_low_warn: false, rx_low_alarm: false },
              { index: 1, rx_power_dbm: -2.35, tx_power_dbm: 2.19, rx_los: false, tx_fault: false, rx_low_warn: false, rx_low_alarm: false },
            ],
          },
          {
            device: 'tls-edge-1',
            interface: 'xe-0/1/3',
            present: true,
            ethernet_pmd: '10GBASE SR',
            channels: [{ index: 0, rx_power_dbm: -21474836, tx_power_dbm: -21474836 }],
          },
          {
            device: 'tls-edge-1',
            interface: 'GigabitEthernet0/0/0/6',
            present: true,
            form_factor: 'SFP',
            ethernet_pmd: '1G SFP',
            thresholds: {
              rx_high_alarm_dbm: 0,
              rx_high_warn_dbm: 0,
              rx_low_warn_dbm: 0,
              rx_low_alarm_dbm: 0,
              tx_high_alarm_dbm: 0,
              tx_high_warn_dbm: 0,
              tx_low_warn_dbm: 0,
              tx_low_alarm_dbm: 0,
            },
            channels: [{ index: 0, rx_power_dbm: 0, tx_power_dbm: 0, rx_los: false, tx_fault: false }],
          },
        ])
      }
      return Response.json({}, { status: 404 })
    })

    const client = createNetstatexClient('http://nsx:8090')
    const snaps = await client.interfaceSnapshots('tls-edge-1')
    expect(snaps['et-0/0/1']).toMatchObject({
      rxPps: 47_203,
      txPps: 183_594,
      rxErrors: 725_432,
      rxDiscards: 590_557_864,
      carrierTransitions: 1,
      mtu: 1514,
    })

    const optics = await client.optics('tls-edge-1')
    expect(optics['et-0/0/1']).toMatchObject({
      pmd: '100GBASE-LR4',
      vendorPart: 'JNP-QSFP-100G-LR',
      lanes: 2,
      rxMinDbm: -3.68,
      rxMaxDbm: -2.35,
      thresholds: {
        rxLowWarnDbm: -10.6,
        rxLowAlarmDbm: -11.6,
        txLowWarnDbm: -4.3,
        txLowAlarmDbm: -5.3,
      },
      alarms: [],
      severity: 'ok',
    })
    expect(JSON.stringify(optics)).not.toContain('SECRET-SN-123')
    expect(optics['xe-0/1/3']?.rxMinDbm).toBeNull()
    expect(optics['GigabitEthernet0/0/0/6']).toMatchObject({
      pmd: '1G-SFP',
      rxMinDbm: null,
      txMinDbm: null,
      domSupported: false,
      thresholds: null,
      alarms: [],
      severity: 'ok',
    })

    // 404 on /optics degrades cleanly to empty map
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 404 }))
    await expect(client.optics('acx-no-optics')).resolves.toEqual({})
  })

  it('test_buildBgpMap_attachesPortHealthAndOpticDomToExternalLinks', () => {
    const neighbors: RawBgpNeighborDTO[] = [
      {
        device: 'fra2-edge-2',
        network_instance: 'INET',
        neighbor_address: '203.0.113.101',
        peer_as: 6695,
        local_as: 65000,
        peer_type: 'EXTERNAL',
        peer_group: 'IPV4-DE-CIX-FRA',
        description: 'PEERING: AS6695 - DE-CIX RS',
        session_state: 'ESTABLISHED',
        last_established: '2026-10-30T00:45:44Z',
        established_transitions: 1,
        afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 120 } },
        telemetry_state: 'LIVE',
        last_update: '2026-11-29T22:00:00Z',
      },
    ]
    const peerGroups: RawBgpPeerGroupDTO[] = [
      {
        device: 'fra2-edge-2',
        network_instance: 'INET',
        peer_group: 'IPV4-DE-CIX-FRA',
        peer_type: 'EXTERNAL',
        peer_as: null,
        afi_safis: { IPV4_UNICAST: { received: 700_595, accepted: 700_595, installed: 180_000, sent: 120 } },
        interfaces: ['et-0/0/1'],
        telemetry_state: 'LIVE',
        last_update: '2026-11-29T22:00:00Z',
      },
    ]

    const res = buildBgpMap({
      neighbors,
      peerGroups,
      deviceSite: { 'fra2-edge-2': 'fra2' },
      interfacesByDevice: {
        'fra2-edge-2': {
          'et-0/0/1': {
            rxBps: 150_000_000,
            txBps: 390_000_000,
            capacityBps: 100_000_000_000,
            stale: false,
            description: 'EXT:IX:DE-CIX:100G',
            operState: 'UP',
            adminState: 'UP',
            rxPps: 50_000,
            txPps: 100_000,
            rxErrors: 12,
            txErrors: 0,
            rxDiscards: 400,
            txDiscards: 0,
            rxErrorsRate: 0,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 2,
            mtu: 1514,
          },
        },
      },
      opticsByDevice: {
        'fra2-edge-2': {
          'et-0/0/1': {
            pmd: '100GBASE-LR4',
            vendorPart: 'JNP-QSFP-100G-LR',
            lanes: 4,
            rxMinDbm: -12.99,
            rxMaxDbm: -12.18,
            txMinDbm: 0.17,
            txMaxDbm: 0.7,
            rxLos: false,
            txFault: false,
            severity: 'warn',
          },
        },
      },
    })

    const link = res.stubs[0]!.links[0]!
    expect(link.health).toMatchObject({
      rxPps: 50_000,
      txPps: 100_000,
      avgRxPktBytes: 375,
      avgTxPktBytes: 488,
      rxErrors: 12,
      carrierTransitions: 2,
      mtu: 1514,
    })
    expect(link.health?.optic?.severity).toBe('warn')
    expect(link.health?.optic?.rxMinDbm).toBe(-12.99)
  })

  it('test_buildCircuitHealthMap_detectsMtuMismatchActiveErrorsAndLowOptic', () => {
    const map = buildCircuitHealthMap(
      {
        'ory-core-1': {
          'et-0/0/0': {
            rxBps: 2_000_000_000,
            txBps: 1_000_000_000,
            capacityBps: 100_000_000_000,
            stale: false,
            operState: 'UP',
            rxPps: 250_000,
            txPps: 125_000,
            rxErrors: 100,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 2.5,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 4,
            mtu: 9216,
          },
        },
        'ams-core-1': {
          'et-0/0/1': {
            rxBps: 1_000_000_000,
            txBps: 2_000_000_000,
            capacityBps: 100_000_000_000,
            stale: false,
            operState: 'UP',
            rxPps: 125_000,
            txPps: 250_000,
            rxErrors: 0,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 0,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 1,
            mtu: 1514,
          },
        },
      },
      {
        'ory-core-1': {
          'et-0/0/0': {
            pmd: '100GBASE-LR4',
            vendorPart: null,
            lanes: 4,
            rxMinDbm: -1.04,
            rxMaxDbm: 0.05,
            txMinDbm: 0.08,
            txMaxDbm: 0.52,
            rxLos: false,
            txFault: false,
            severity: 'ok',
          },
        },
      },
      [
        { cid: 'CID-100', site: 'ory', deviceName: 'ory-core-1', name: 'et-0/0/0' },
        { cid: 'CID-100', site: 'ams', deviceName: 'ams-core-1', name: 'et-0/0/1' },
      ],
    )

    const h = map.get('CID-100')!
    expect(h).toBeDefined()
    expect(h.severity).toBe('crit')
    expect(h.mtuMismatch).toBe(true)
    expect(h.ends).toHaveLength(2)
    expect(h.ends[0]!.optic?.pmd).toBe('100GBASE-LR4')
    expect(h.alerts.some((a) => a.includes('MTU mismatch'))).toBe(true)
    expect(h.alerts.some((a) => a.includes('Active errors'))).toBe(true)
  })

  it('test_resolveTopology_emitsIsisUpSinceOneWayAndMonitoredLldpUnconfirmed', () => {
    const { facts } = resolveTopology({
      links: [
        // Monitored <-> monitored unconfirmed -> unconfirmed: true
        {
          a: { device: 'ory-core-1', interface: 'et-0/0/0', chassis_id: null, port_id: null, system_name: null },
          b: { device: 'ams-core-1', interface: 'et-0/0/1', chassis_id: null, port_id: null, system_name: null },
          state: 'PRESENT',
          confirmed: false,
        },
        // Monitored <-> unmonitored host -> unconfirmed NOT set (avoid false positives)
        {
          a: { device: 'ory-core-1', interface: 'et-0/0/9', chassis_id: null, port_id: null, system_name: null },
          b: { device: null, interface: null, chassis_id: 'aa:bb:cc:dd:ee:ff', port_id: 'eth0', system_name: 'srv-01' },
          state: 'PRESENT',
          confirmed: false,
        },
      ],
      isisAdjacencies: [
        {
          device: 'ory-core-1',
          interface: 'et-0/0/0.0',
          level: 2,
          system_id: '0060.0001.0002',
          state: 'UP',
          neighbor_hostname: 'ams-core-1',
          up_since: '2026-08-19T22:06:06Z',
          telemetry_state: 'LIVE',
        },
      ],
      isisTopology: {
        sources: [{ device: 'ory-rr-1', telemetry_state: 'LIVE' }],
        nodes: [
          { level: 2, system_id: '0060.0001.0001', hostname: 'ory-core-1', router_id: null, srgb: [], prefix_sids: [] },
          { level: 2, system_id: '0060.0001.0002', hostname: 'ams-core-1', router_id: null, srgb: [], prefix_sids: [] },
        ],
        links: [
          {
            level: 2,
            two_way: false,
            a: { system_id: '0060.0001.0001', hostname: 'ory-core-1', metric: 10, adj_sids: [{ value: 16, label: 16, flags: [], weight: 0 }] },
            b: { system_id: '0060.0001.0002', hostname: 'ams-core-1', metric: 100, adj_sids: [] },
          },
        ],
      },
      ospfAdjacencies: [],
    })

    const monitoredLink = facts.find((f) => f.layer === 'physical' && f.remote === 'ams-core-1')
    const hostLink = facts.find((f) => f.layer === 'physical' && f.remote === 'srv-01')
    const isis = facts.find((f) => f.layer === 'isis')

    expect(monitoredLink?.unconfirmed).toBe(true)
    expect(hostLink?.unconfirmed).toBeUndefined()
    expect(isis?.upSince).toBe('2026-08-19T22:06:06Z')
    expect(isis?.oneWay).toBe(true)
    expect(isis?.metric).toBe(10)
  })

  it('test_circuitsRoute_includesPureGnmiHealthSummaryWhenSnapshotsExist', async () => {
    const sot: SoTClient = {
      getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
      getSites: async () => [
        { id: '1', name: 'ory', latitude: 48.8, longitude: 2.3, region: 'EU', status: 'active', physicalAddress: null, facility: null, role: 'pop', rackCount: 1, deviceCount: 1, hasActiveDevices: null },
        { id: '2', name: 'ams', latitude: 52.3, longitude: 4.9, region: 'EU', status: 'active', physicalAddress: null, facility: null, role: 'pop', rackCount: 1, deviceCount: 1, hasActiveDevices: null },
      ],
      getSiteRacks: async (site) => [
        {
          id: `r-${site}`,
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: site === 'ory' ? '1' : '2',
              name: `${site}-core-1`,
              position: 1,
              face: 'front',
              roleName: 'Core',
              roleColor: '3b82f6',
              uHeight: 1,
              model: 'PTX',
              manufacturer: 'Juniper',
              isFullDepth: true,
              status: 'active',
              serial: null,
              assetTag: null,
              description: null,
              platform: 'junos',
              primaryIp: null,
              oobIp: null,
            },
          ],
        },
      ],
      getSiteCables: async (site) => [
        {
          id: `c-${site}`,
          label: null,
          type: 'smf',
          color: '000',
          length: null,
          lengthUnit: null,
          status: 'connected',
          a: { kind: 'device', deviceName: `${site}-core-1`, name: 'et-0/0/0', termType: 'interface', rackName: 'R1', ifaceType: '100gbase-x-qsfp28', pairedPort: null },
          b: { kind: 'circuit', deviceName: null, name: 'CID-100', termType: 'other', rackName: null, ifaceType: null, pairedPort: null },
        },
      ],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      getCircuits: async () => [
        { id: '100', cid: 'CID-100', provider: 'Telia', status: 'active', commitRate: 100_000_000, siteA: 'ory', siteZ: 'ams', description: null },
      ],
      napalm: async () => ({}),
    }

    const netstatex: NetstatexClient = {
      deviceNames: async () => ['ory-core-1', 'ams-core-1'],
      interfaces: async () => ({
        'et-0/0/0': { rxBps: 5_000_000_000, txBps: 4_000_000_000, capacityBps: 100_000_000_000, stale: false },
      }),
      interfaceSnapshots: async (dev) => ({
        'et-0/0/0': {
          rxBps: 5_000_000_000,
          txBps: 4_000_000_000,
          capacityBps: 100_000_000_000,
          stale: false,
          operState: 'UP',
          rxPps: 500_000,
          txPps: 400_000,
          rxErrors: 0,
          txErrors: 0,
          rxDiscards: 0,
          txDiscards: 0,
          rxErrorsRate: 0,
          txErrorsRate: 0,
          rxDiscardsRate: 0,
          txDiscardsRate: 0,
          carrierTransitions: 1,
          mtu: dev === 'ory-core-1' ? 9216 : 1514,
        },
      }),
      optics: async () => ({
        'et-0/0/0': {
          pmd: '100GBASE-LR4',
          vendorPart: null,
          lanes: 4,
          rxMinDbm: -2.1,
          rxMaxDbm: -1.4,
          txMinDbm: 0.5,
          txMaxDbm: 1.1,
          rxLos: false,
          txFault: false,
          severity: 'ok',
        },
      }),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({ neighbors: [], peerGroups: [] }),
    }

    const app = await buildApp({ netbox: sot, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/circuits' })
    await app.inject({ method: 'GET', url: '/api/sites/ory' })
    await app.inject({ method: 'GET', url: '/api/sites/ams' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    const ckt = res.json().circuits['CID-100']
    expect(ckt.health).toBeDefined()
    expect(ckt.health.mtuMismatch).toBe(true)
    expect(ckt.health.severity).toBe('warn')
    expect(ckt.health.ends).toHaveLength(2)
    expect(ckt.health.ends[0].optic.pmd).toBe('100GBASE-LR4')
    await app.close()
  })

  it('test_netstatexClient_interfaces_propagatesPositiveErrorRatesOnly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([
        {
          interface: 'et-0/0/1',
          telemetry_state: 'LIVE',
          capacity_bps: 100e9,
          rx_bps: 1e9,
          tx_bps: 2e9,
          rx_errors_rate: 4.2,
          tx_errors_rate: 0,
        },
        {
          interface: 'et-0/0/2',
          telemetry_state: 'LIVE',
          capacity_bps: 100e9,
          rx_bps: 1e9,
          tx_bps: 2e9,
          rx_errors_rate: 0,
          tx_errors_rate: null,
        },
      ]),
    )
    const client = createNetstatexClient('http://collector.local')
    const ifaces = await client.interfaces('ory-core-1')
    expect(ifaces['et-0/0/1']).toEqual({
      rxBps: 1e9,
      txBps: 2e9,
      capacityBps: 100e9,
      stale: false,
      rxErrorsRate: 4.2,
    })
    expect(ifaces['et-0/0/2']).toEqual({
      rxBps: 1e9,
      txBps: 2e9,
      capacityBps: 100e9,
      stale: false,
    })
  })

  it('test_buildCircuitHealthMap_operDownWithNullCounters_preservesEndAndForwardsAdminState', () => {
    const map = buildCircuitHealthMap(
      {
        'ory-core-1': {
          'et-0/0/1': {
            rxBps: null,
            txBps: null,
            capacityBps: 100e9,
            stale: false,
            operState: 'DOWN',
            adminState: 'UP',
          },
          'et-0/0/2': {
            rxBps: null,
            txBps: null,
            capacityBps: 100e9,
            stale: false,
            operState: 'DOWN',
            adminState: 'DOWN',
          },
        },
      },
      {},
      [
        { cid: 'CID-DOWN', site: 'ory', deviceName: 'ory-core-1', name: 'et-0/0/1' },
        { cid: 'CID-ADMIN-DOWN', site: 'ory', deviceName: 'ory-core-1', name: 'et-0/0/2' },
      ],
    )

    const down = map.get('CID-DOWN')
    expect(down).toBeDefined()
    expect(down!.severity).toBe('crit')
    expect(down!.ends[0]!.operState).toBe('DOWN')
    expect(down!.ends[0]!.adminState).toBe('UP')
    expect(down!.alerts).toContain('ory-core-1:et-0/0/1 Port DOWN')

    const adminDown = map.get('CID-ADMIN-DOWN')
    expect(adminDown).toBeDefined()
    expect(adminDown!.severity).toBe('ok')
    expect(adminDown!.ends[0]!.adminState).toBe('DOWN')
    expect(adminDown!.alerts).toEqual([])
  })

  it('test_circuitsRoute_downPortWithNullRates_keepsCircuitInResponse', async () => {
    const sot: SoTClient = {
      getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
      getSites: async () => [
        { id: '1', name: 'ory', latitude: 48.8, longitude: 2.3, region: 'EU', status: 'active', physicalAddress: null, facility: null, role: 'pop', rackCount: 1, deviceCount: 1, hasActiveDevices: null },
        { id: '2', name: 'ams', latitude: 52.3, longitude: 4.9, region: 'EU', status: 'active', physicalAddress: null, facility: null, role: 'pop', rackCount: 1, deviceCount: 1, hasActiveDevices: null },
      ],
      getSiteRacks: async (site) => [
        {
          id: `r-${site}`,
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: site === 'ory' ? '1' : '2',
              name: `${site}-core-1`,
              position: 1,
              face: 'front',
              roleName: 'Core',
              roleColor: '3b82f6',
              uHeight: 1,
              model: 'PTX',
              manufacturer: 'Juniper',
              isFullDepth: true,
              status: 'active',
              serial: null,
              assetTag: null,
              description: null,
              platform: 'junos',
              primaryIp: null,
              oobIp: null,
            },
          ],
        },
      ],
      getSiteCables: async (site) => [
        {
          id: `c-${site}`,
          label: null,
          type: 'smf',
          color: '000',
          length: null,
          lengthUnit: null,
          status: 'connected',
          a: { kind: 'device', deviceName: `${site}-core-1`, name: 'et-0/0/0', termType: 'interface', rackName: 'R1', ifaceType: '100gbase-x-qsfp28', pairedPort: null },
          b: { kind: 'circuit', deviceName: null, name: 'CID-100', termType: 'other', rackName: null, ifaceType: null, pairedPort: null },
        },
      ],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      getCircuits: async () => [
        { id: '100', cid: 'CID-100', provider: 'Telia', status: 'active', commitRate: 100_000_000, siteA: 'ory', siteZ: 'ams', description: null },
      ],
      napalm: async () => ({}),
    }

    const netstatex: NetstatexClient = {
      deviceNames: async () => ['ory-core-1', 'ams-core-1'],
      interfaces: async () => ({
        'et-0/0/0': { rxBps: null, txBps: null, capacityBps: 100e9, stale: false },
      }),
      interfaceSnapshots: async () => ({
        'et-0/0/0': {
          rxBps: null,
          txBps: null,
          capacityBps: 100e9,
          stale: false,
          operState: 'DOWN',
          adminState: 'UP',
        },
      }),
      optics: async () => ({}),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({ neighbors: [], peerGroups: [] }),
    }

    const app = await buildApp({ netbox: sot, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/circuits' })
    await app.inject({ method: 'GET', url: '/api/sites/ory' })
    await app.inject({ method: 'GET', url: '/api/sites/ams' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    const ckt = res.json().circuits['CID-100']
    expect(ckt).toBeDefined()
    expect(ckt.bps).toBeNull()
    expect(ckt.pct).toBeNull()
    expect(ckt.stale).toBe(false)
    expect(ckt.health.severity).toBe('crit')
    expect(ckt.health.ends[0].operState).toBe('DOWN')
    expect(ckt.health.ends[0].adminState).toBe('UP')
    await app.close()
  })

  it('test_resolveTopology_emitsDownAndStaleFlags_forIsisAndOspf', () => {
    const { facts } = resolveTopology({
      links: [],
      isisAdjacencies: [
        { device: 'r1', interface: 'et-0/0/0.0', level: 2, system_id: '0001.0001.0001', state: 'DOWN', neighbor_hostname: 'r2', telemetry_state: 'LIVE' },
        { device: 'r1', interface: 'et-0/0/1.0', level: 2, system_id: '0001.0001.0002', state: 'DOWN', neighbor_hostname: 'r3', telemetry_state: 'STALE' },
        { device: 'r1', interface: 'et-0/0/2.0', level: 2, system_id: '0001.0001.0003', state: 'UP', neighbor_hostname: 'r4', telemetry_state: 'STALE' },
        { device: 'r1', interface: 'et-0/0/3.0', level: 2, system_id: '0001.0001.0004', state: 'UP', neighbor_hostname: 'r5', telemetry_state: 'LIVE' },
      ],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [
        { device: 'r1', interface: 'et-0/0/4', area: '0.0.0.0', neighbor_router_id: '10.0.0.1', state: 'INIT', telemetry_state: 'LIVE' },
        { device: 'r1', interface: 'et-0/0/5', area: '0.0.0.0', neighbor_router_id: '10.0.0.2', state: 'FULL', telemetry_state: 'STALE' },
      ],
    })

    const byIface = (iface: string) => facts.find((f) => f.iface === iface)!
    expect(byIface('et-0/0/0.0')).toMatchObject({ up: false, down: true })
    expect(byIface('et-0/0/0.0').stale).toBeUndefined()

    expect(byIface('et-0/0/1.0')).toMatchObject({ up: false, down: true, stale: true })

    expect(byIface('et-0/0/2.0')).toMatchObject({ up: false, stale: true })
    expect(byIface('et-0/0/2.0').down).toBeUndefined()

    expect(byIface('et-0/0/3.0')).toMatchObject({ up: true })
    expect(byIface('et-0/0/3.0').down).toBeUndefined()
    expect(byIface('et-0/0/3.0').stale).toBeUndefined()

    expect(byIface('et-0/0/4')).toMatchObject({ up: false, down: true })
    expect(byIface('et-0/0/4').stale).toBeUndefined()

    expect(byIface('et-0/0/5')).toMatchObject({ up: false, stale: true })
    expect(byIface('et-0/0/5').down).toBeUndefined()
  })

  it('test_deviceOpticsRoute_servesCachedOpticsHandles404AndUnmonitored', async () => {
    const sot: SoTClient = {
      getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
      getSites: async () => [
        { id: '1', name: 'sof', latitude: 48.8, longitude: 2.3, region: 'EU', status: 'active', physicalAddress: null, facility: null, role: 'pop', rackCount: 1, deviceCount: 2, hasActiveDevices: null },
      ],
      getSiteRacks: async () => [
        {
          id: 'r-1',
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: '1',
              name: 'sof-leaf-1',
              position: 1,
              face: 'front',
              roleName: 'Leaf',
              roleColor: '3b82f6',
              uHeight: 1,
              model: '7050SX3',
              manufacturer: 'Arista',
              isFullDepth: true,
              status: 'active',
              serial: null,
              assetTag: null,
              description: null,
              platform: 'eos',
              primaryIp: null,
              oobIp: null,
            },
            {
              id: '2',
              name: 'sof-srv-1',
              position: 2,
              face: 'front',
              roleName: 'Server',
              roleColor: '94a3b8',
              uHeight: 1,
              model: 'PowerEdge',
              manufacturer: 'Dell',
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
      ],
      getSiteUnrackedDevices: async () => [
        {
          id: '3',
          name: 'rtr-pe-sof05',
          position: null,
          face: null,
          roleName: 'Router',
          roleColor: '3b82f6',
          uHeight: 1,
          model: 'NCS540',
          manufacturer: 'Cisco',
          isFullDepth: true,
          status: 'active',
          serial: null,
          assetTag: null,
          description: null,
          platform: 'iosxr',
          primaryIp: null,
          oobIp: null,
        },
      ],
      getSiteCables: async () => [],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      getCircuits: async () => [],
      napalm: async () => ({}),
    }

    const opticsFn = vi.fn(async (dev: string): Promise<Record<string, LinkOpticSummary>> => {
      if (dev === 'sof-leaf-1') {
        return {
          'Ethernet49/1': {
            pmd: 'QSFP-100G-SWDM4',
            vendorPart: 'QSFP-100G-SWDM4',
            lanes: 4,
            rxMinDbm: -2.4,
            rxMaxDbm: -1.8,
            txMinDbm: -0.9,
            txMaxDbm: -0.4,
            rxLos: false,
            txFault: false,
            thresholds: null,
            alarms: [],
            severity: 'ok' as const,
          },
        }
      }
      if (dev === 'rtr-pe-sof05') {
        return {
          'TenGigE0/0/0/3': {
            pmd: '10G-SFP+-SR',
            vendorPart: 'SFBR-709SMZ-CS1',
            lanes: 1,
            rxMinDbm: -2.8,
            rxMaxDbm: -2.8,
            txMinDbm: -2.2,
            txMaxDbm: -2.2,
            rxLos: false,
            txFault: false,
            thresholds: null,
            alarms: [],
            severity: 'ok' as const,
          },
        }
      }
      return {}
    })

    const netstatex: NetstatexClient = {
      deviceNames: async () => ['sof-leaf-1', 'rtr-pe-sof05'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({}),
      optics: opticsFn,
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({ neighbors: [], peerGroups: [] }),
    }

    const app = await buildApp({ netbox: sot, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })

    // Uncached site -> 404
    const cold = await app.inject({ method: 'GET', url: '/api/telemetry/sites/sof/devices/sof-leaf-1/optics' })
    expect(cold.statusCode).toBe(404)

    await app.inject({ method: 'GET', url: '/api/sites/sof' })

    // Unknown device at site -> 404
    const badDev = await app.inject({ method: 'GET', url: '/api/telemetry/sites/sof/devices/no-such-box/optics' })
    expect(badDev.statusCode).toBe(404)

    // Unmonitored server at site -> 200 empty optics without calling netstatex.optics
    const srv = await app.inject({ method: 'GET', url: '/api/telemetry/sites/sof/devices/sof-srv-1/optics' })
    expect(srv.statusCode).toBe(200)
    expect(srv.json()).toEqual({ optics: {} })
    expect(opticsFn).not.toHaveBeenCalled()

    // Monitored racked switch -> 200 with optics; second call hits 30s cache
    const r1 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/sof/devices/sof-leaf-1/optics' })
    expect(r1.statusCode).toBe(200)
    expect(r1.json().optics['Ethernet49/1']?.pmd).toBe('QSFP-100G-SWDM4')
    const r2 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/sof/devices/sof-leaf-1/optics' })
    expect(r2.statusCode).toBe(200)
    expect(opticsFn).toHaveBeenCalledTimes(1)

    // Unracked monitored router -> 200 with optics
    const xr = await app.inject({ method: 'GET', url: '/api/telemetry/sites/sof/devices/rtr-pe-sof05/optics' })
    expect(xr.statusCode).toBe(200)
    expect(xr.json().optics['TenGigE0/0/0/3']?.pmd).toBe('10G-SFP+-SR')

    await app.close()
  })

  it('test_buildPortHealth_forwardsExtendedFcsPauseAndCastPps', () => {
    const full = buildPortHealth(
      {
        rxBps: 4_000_000_000,
        txBps: 2_000_000_000,
        capacityBps: 100_000_000_000,
        stale: false,
        rxPps: 1_085,
        txPps: 2_030,
        rxFcsErrors: 12,
        rxFcsErrorsRate: 1.5,
        rxPausePps: 3.2,
        txPausePps: 0.5,
        rxUnicastPps: 1_000,
        txUnicastPps: 2_000,
        rxMulticastPps: 50,
        txMulticastPps: 25,
        rxBroadcastPps: 10,
        txBroadcastPps: 5,
      },
      null,
    )
    expect(full).toMatchObject({
      rxFcsErrors: 12,
      rxFcsErrorsRate: 1.5,
      rxPausePps: 3.2,
      txPausePps: 0.5,
      rxUnicastPps: 1_000,
      txUnicastPps: 2_000,
      rxMulticastPps: 50,
      txMulticastPps: 25,
      rxBroadcastPps: 10,
      txBroadcastPps: 5,
    })

    // Even when all legacy counter fields are null/absent, a newer counter makes buildPortHealth non-null
    const fcsOnly = buildPortHealth(
      {
        rxBps: null,
        txBps: null,
        capacityBps: null,
        stale: false,
        rxFcsErrorsRate: 2.5,
      },
      null,
    )
    expect(fcsOnly).toMatchObject({
      rxFcsErrorsRate: 2.5,
    })
  })
})
