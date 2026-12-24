import { describe, expect, test } from 'vitest'
import {
  activeQosDropPps,
  computeRackThermal,
  device3dFaultCount,
  deviceAmbientTemp,
  deviceBestLivePower,
  deviceDataPlaneFaultCount,
  deviceHardwareFaultCount,
  hasFabricCritFault,
  hasFabricFault,
  hasPipelineHardwareErrors,
  hasQosPfcWatchdog,
  type SiteDevicesTelemetry,
  type SiteTelemetry,
} from '@net3d/shared'
import { buildApp, compactSiteTelemetry, summarizeSiteDeviceHealth } from '../src/app'
import type { NetBoxClient } from '../src/netbox'
import type { NetstatexClient } from '../src/netstatex'

describe('compactSiteTelemetry', () => {
  test('test_compactSiteTelemetry_roundsBpsAndOmitsDefaultFlags_preservesVisualParity', () => {
    const full: SiteTelemetry = {
      devices: {
        r1: {
          'et-0/0/0': {
            rxBps: 123456.789,
            txBps: 98765.432,
            capacityBps: 100_000_000_000,
            stale: false,
            lag: { type: 'LACP', speedBps: 200_000_000_000, minLinks: 1, members: ['et-0/0/0', 'et-0/0/1'], activeMembers: 2, degraded: false },
            lacp: { bundle: 'ae0', syncState: 'IN_SYNC', activity: 'ACTIVE', collecting: true, distributing: true },
          },
          'et-0/0/1': {
            rxBps: null,
            txBps: null,
            capacityBps: null,
            stale: true,
            operState: 'DOWN',
            adminState: 'DOWN',
          },
          'ae0': {
            rxBps: 5000.4,
            txBps: 0,
            capacityBps: 200_000_000_000,
            stale: false,
            lag: { type: 'LACP', speedBps: 200_000_000_000, minLinks: 2, members: ['et-0/0/0', 'et-0/0/1'], activeMembers: 1, degraded: true },
          },
          'et-0/0/2': {
            rxBps: 100.6,
            txBps: 200.2,
            capacityBps: 10_000_000_000,
            stale: false,
            rxErrorsRate: 1.5,
            lacp: { bundle: 'ae0', syncState: 'OUT_OF_SYNC', activity: 'ACTIVE', collecting: false, distributing: true },
          },
        },
      },
    }

    const compact = compactSiteTelemetry(full, new Map())
    const r1 = compact.devices.r1!

    // Rounded integers, default stale:false and healthy lag/lacp omitted
    expect(r1['et-0/0/0']).toEqual({
      rxBps: 123457,
      txBps: 98765,
      capacityBps: 100_000_000_000,
    })
    expect('stale' in r1['et-0/0/0']!).toBe(false)
    expect('lag' in r1['et-0/0/0']!).toBe(false)
    expect('lacp' in r1['et-0/0/0']!).toBe(false)

    // Null bps/capacity omitted; stale:true & oper/admin preserved
    expect(r1['et-0/0/1']).toEqual({
      stale: true,
      operState: 'DOWN',
      adminState: 'DOWN',
    })
    expect('rxBps' in r1['et-0/0/1']!).toBe(false)
    expect('txBps' in r1['et-0/0/1']!).toBe(false)
    expect('capacityBps' in r1['et-0/0/1']!).toBe(false)

    // Degraded LAG and unhealthy LACP preserved; 0 bps kept (not omitted)
    expect(r1['ae0']).toMatchObject({
      rxBps: 5000,
      txBps: 0,
      lag: { degraded: true },
    })
    expect(r1['et-0/0/2']).toMatchObject({
      rxBps: 101,
      txBps: 200,
      rxErrorsRate: 1.5,
      lacp: { syncState: 'OUT_OF_SYNC', collecting: false, distributing: true },
    })
  })

  test('test_compactSiteTelemetry_unreferencedLogicalSubifaces_omittedWhileKeepingLagParentsAndGnmiCoverage', () => {
    const full: SiteTelemetry = {
      devices: {
        // Mixed physical + sub-interfaces + referenced SVI + LAG parent + errored sub-iface
        sw1: {
          'Ethernet1/1': {
            rxBps: 100,
            txBps: 200,
            capacityBps: 10_000_000_000,
            stale: false,
            aggregateId: 'ae0.0', // unusual LAG parent name matching sub-if regex must still be kept!
          },
          'ae0.0': {
            rxBps: 100,
            txBps: 200,
            capacityBps: 20_000_000_000,
            stale: false,
            rxDiscardsRate: 3,
          },
          'Vlan100': {
            rxBps: 50,
            txBps: 50,
            capacityBps: null,
            stale: false,
          },
          'Vlan999': {
            rxBps: 10,
            txBps: 10,
            capacityBps: null,
            stale: false,
          },
          'et-0/0/0.0': {
            rxBps: 10,
            txBps: 10,
            capacityBps: 100_000_000_000,
            stale: false,
          },
          'irb.42': {
            rxBps: 1,
            txBps: 1,
            capacityBps: null,
            stale: false,
            rxErrorsRate: 2,
          },
          'lo0.0': {
            rxBps: 0,
            txBps: 0,
            capacityBps: null,
            stale: false,
          },
        },
        // Device whose ONLY interfaces are logical sub-interfaces must retain >= 1 fresh iface for gnmiCoversInterfaces
        onlyLogical: {
          'lo0.0': { rxBps: 0, txBps: 0, capacityBps: null, stale: true },
          'Vlan10': { rxBps: 12, txBps: 34, capacityBps: null, stale: false },
          'Vlan20': { rxBps: 56, txBps: 78, capacityBps: null, stale: false },
        },
      },
    }

    const referenced = new Map<string, ReadonlySet<string>>([
      ['sw1', new Set(['vlan100'])],
    ])

    const compact = compactSiteTelemetry(full, referenced)
    const sw1Keys = Object.keys(compact.devices.sw1!)
    expect(sw1Keys).toContain('Ethernet1/1')
    expect(sw1Keys).toContain('ae0.0') // LAG parent kept
    expect(sw1Keys).toContain('Vlan100') // topology/cable-referenced SVI kept
    expect(sw1Keys).toContain('irb.42') // errored sub-interface kept
    expect(sw1Keys).not.toContain('Vlan999') // unreferenced SVI dropped
    expect(sw1Keys).not.toContain('et-0/0/0.0') // unreferenced .0 unit dropped
    expect(sw1Keys).not.toContain('lo0.0') // unreferenced loopback dropped

    // gnmiCoversInterfaces preservation: at least 1 fresh interface kept
    const onlyLogical = compact.devices.onlyLogical!
    expect(Object.keys(onlyLogical)).toEqual(['Vlan10'])
    expect(onlyLogical['Vlan10']!.stale).not.toBe(true)
  })
})

describe('summarizeSiteDeviceHealth', () => {
  test('test_summarizeSiteDeviceHealth_omitsDeepArrays_preservesThermalPowerAndFaultRollups', () => {
    const full: SiteDevicesTelemetry = {
      devices: {
        'ams1-r1': {
          facts: {
            hostname: 'ams1-r1',
            softwareVersion: '23.4R2',
            bootTime: '2026-11-01T00:00:00Z',
            vendor: 'Juniper',
            model: 'PTX10001-36MR',
            hardwareVersion: '1',
            description: 'core',
            lastRebootReason: null,
            lastRebootTime: null,
            drift: { serialMismatch: false, modelDrift: false, recentlyRebooted: false },
          },
          hardware: {
            totalPowerW: 620.4,
            powerCapacityW: 1600,
            maxTempC: 58.2,
            psuFaultCount: 0,
            fanFaultCount: 1,
            tempAlarmCount: 0,
            psus: [
              {
                name: 'PSM 0',
                operStatus: 'ACTIVE',
                capacityW: 1600,
                inputPowerW: 650,
                outputPowerW: 620.4,
                inputVoltageV: 230,
                outputVoltageV: 12,
                fault: false,
              },
            ],
            fans: [{ name: 'Fan 0', operStatus: 'INACTIVE', speedRpm: 0, fault: true }],
            tempSensors: [
              { name: 'Front Intake Air', instantC: 23.5, alarm: false },
              { name: 'ASIC Core 0', instantC: 58.2, alarm: false },
            ],
            modules: [
              { name: 'RE0', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'PRIMARY', switchoverReady: false },
              { name: 'RE1', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'BACKUP', switchoverReady: true },
            ],
            equipmentMismatchCount: 0,
            stale: false,
          },
          resources: {
            cpuTotalPct: 42.3,
            componentCpus: [{ name: 'RE0', instantPct: 42.3, avgPct: 40.0 }],
            memory: { totalBytes: 1000, reservedBytes: 100, usedBytes: 400, freeBytes: 600, utilizationPct: 40 },
            nodeMemory: [{ node: 'RE0', totalBytes: 1000, usedBytes: 400, freeBytes: 600, utilizationPct: 40 }],
            stale: false,
          },
          qos: {
            queues: [{ interface: 'et-0/0/0', queue: '0', droppedPkts: 100, droppedPps: 12.5 }],
            pfc: [{ interface: 'et-0/0/0', priority: '3', rxPausePkts: 0, txPausePkts: 0, rxPausePps: 0, txPausePps: 0, watchdogDetected: 2 }],
            totalDroppedPkts: 100,
            totalDroppedPps: null, // omitted on raw, must be summed from queues before stripping!
            queuesWithDrops: 1,
            interfacesWithDrops: 1,
            stale: false,
          },
          pipeline: {
            components: [
              {
                component: 'FPC0',
                drops: [],
                errors: [{ reason: 'parity', count: 3, ratePerSec: 0 }],
                controlPlane: [],
                fabric: [],
                resources: [],
              },
            ],
            totalDropRate: 0,
            totalErrorRate: 0,
            maxResourceUtilizationPct: 33.1,
            stale: false,
          },
          forwarding: {
            instances: [{ name: 'default', aftStateSynced: true, ipv4UnicastEntries: 12000, ipv6UnicastEntries: 5000 }],
            vrfCount: 1,
            totalIpv4Entries: 12000,
            totalIpv6Entries: 5000,
            totalMplsEntries: 500,
            totalNextHops: 2000,
            allSynced: true,
            fibAnomalies: 0,
            stale: false,
          },
          stale: false,
        },
      },
    }

    const summary = summarizeSiteDeviceHealth(full)
    const dev = summary.devices['ams1-r1']!
    const serialized = JSON.stringify(summary)

    // Deep arrays omitted from wire JSON
    expect(serialized).not.toContain('Front Intake Air')
    expect(serialized).not.toContain('PSM 0')
    expect(serialized).not.toContain('Fan 0')
    expect(serialized).not.toContain('parity')
    expect(serialized).not.toContain('componentCpus')
    expect(serialized).not.toContain('nodeMemory')
    expect(serialized).not.toContain('instances')

    // All shared thermal, power, and fault rollups produce IDENTICAL results!
    expect(deviceAmbientTemp(dev.hardware)).toEqual(deviceAmbientTemp(full.devices['ams1-r1']!.hardware))
    expect(computeRackThermal([{ name: 'ams1-r1' }], summary)).toEqual(computeRackThermal([{ name: 'ams1-r1' }], full))
    expect(deviceHardwareFaultCount(dev.hardware)).toBe(deviceHardwareFaultCount(full.devices['ams1-r1']!.hardware))
    expect(hasQosPfcWatchdog(dev.qos)).toBe(true)
    expect(activeQosDropPps(dev.qos)).toBe(12.5)
    expect(hasPipelineHardwareErrors(dev.pipeline)).toBe(true)
    expect(deviceDataPlaneFaultCount(dev)).toBe(deviceDataPlaneFaultCount(full.devices['ams1-r1']))
    expect(device3dFaultCount(dev)).toBe(device3dFaultCount(full.devices['ams1-r1']))
    expect(deviceBestLivePower('ams1-r1', null, dev.hardware, 500)).toEqual({
      watts: 620.4,
      source: 'gnmi',
      capacityW: 1600,
      psus: [],
    })
  })
})

describe('telemetry compact & device-detail HTTP routes', () => {
  test('test_telemetryRoutes_compactSummaryAndSingleDeviceDetail_serveExpectedShapes', async () => {
    const netbox = {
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
          id: 'rk1',
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: 'd1',
              name: 'ams1-r1',
              roleName: 'router',
              roleColor: '#000',
              position: 1,
              uHeight: 1,
              face: 'front',
              isFullDepth: true,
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
      getSiteCables: async () => [
        {
          id: 'c1',
          a: { deviceName: 'ams1-r1', name: 'Vlan100', termType: 'interface' },
          b: { deviceName: 'ams1-r1', name: 'et-0/0/0', termType: 'interface' },
        },
      ],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      getCircuits: async () => [],
      napalm: async () => ({}),
    } as unknown as NetBoxClient

    const netstatex = {
      deviceNames: async () => ['ams1-r1'],
      topology: async () => ({ facts: [], nodeSids: {}, circuits: [] }),
      bgp: async () => ({}),
      descriptions: async () => ({}),
      interfaceSnapshots: async () => ({}),
      interfaces: async () => ({
        'et-0/0/0': { rxBps: 123.7, txBps: 456.2, capacityBps: 10_000_000_000, stale: false },
        'Vlan100': { rxBps: 10.4, txBps: 20.6, capacityBps: null, stale: false },
        'Vlan999': { rxBps: 1.2, txBps: 3.4, capacityBps: null, stale: false },
      }),
      devices: async () => [
        {
          name: 'ams1-r1',
          platform: 'arista-eos',
          stale: false,
          lldpLive: true,
          facts: {
            hostname: 'ams1-r1',
            softwareVersion: '4.34',
            bootTime: null,
            lastConfigChange: null,
            clockSkewSeconds: null,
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
      hardware: async () => ({
        'ams1-r1': {
          totalPowerW: 300,
          powerCapacityW: 800,
          maxTempC: 70,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [{ name: 'PSU1', operStatus: 'ACTIVE', capacityW: 800, inputPowerW: 310, outputPowerW: 300, inputVoltageV: 230, outputVoltageV: 12, fault: false }],
          fans: [{ name: 'Fan1', operStatus: 'ACTIVE', speedRpm: 5000, fault: false }],
          tempSensors: [
            { name: 'Inlet', description: 'Front intake sensor', instantC: 22, alarm: false, highWarnC: 40, highAlarmC: 50 },
            { name: 'Core', description: 'ASIC die', instantC: 70, alarm: false, highWarnC: 85, highAlarmC: 95, highShutdownC: 105 },
          ],
          stale: false,
        },
      }),
    } as unknown as NetstatexClient

    const app = buildApp({ netbox, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const compactRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1?compact=1' })
    expect(compactRes.statusCode).toBe(200)
    const compactBody = compactRes.json()
    expect(compactBody.devices['ams1-r1']['et-0/0/0']).toEqual({ rxBps: 124, txBps: 456, capacityBps: 10_000_000_000 })
    expect(compactBody.devices['ams1-r1']['Vlan100']).toEqual({ rxBps: 10, txBps: 21 })
    expect(compactBody.devices['ams1-r1']['Vlan999']).toBeUndefined()

    const summaryRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices?view=summary' })
    expect(summaryRes.statusCode).toBe(200)
    const summaryBody = summaryRes.json()
    expect(summaryBody.devices['ams1-r1'].hardware.ambientTempC).toBe(22)
    expect(summaryBody.devices['ams1-r1'].hardware.ambientSource).toBe('inlet')
    expect(summaryBody.devices['ams1-r1'].hardware.tightestTemp).toEqual({ label: 'ASIC die', tempC: 70, limitC: 85 })
    expect(summaryBody.devices['ams1-r1'].hardware.psus).toBeUndefined()
    expect(summaryBody.devices['ams1-r1'].hardware.tempSensors).toBeUndefined()
    expect(summaryRes.body).not.toContain('Front intake sensor')
    expect(summaryRes.body).not.toContain('highShutdownC')

    const detailRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices/ams1-r1' })
    expect(detailRes.statusCode).toBe(200)
    const detailBody = detailRes.json()
    expect(detailBody.device.hardware.psus).toHaveLength(1)
    expect(detailBody.device.hardware.tempSensors).toHaveLength(2)
    expect(detailBody.device.hardware.tempSensors[0]).toMatchObject({
      description: 'Front intake sensor',
      highWarnC: 40,
      highAlarmC: 50,
    })
    expect(detailBody.device.hardware.tempSensors[1]).toMatchObject({
      description: 'ASIC die',
      highWarnC: 85,
      highAlarmC: 95,
      highShutdownC: 105,
    })

    const missingDev = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices/no-such-dev' })
    expect(missingDev.statusCode).toBe(404)
  })

  test('test_summarizeSiteDeviceHealth_andRoutes_stripFabricArraysInSummaryWhilePreservingInDeviceDetail', async () => {
    const full: SiteDevicesTelemetry = {
      devices: {
        'ams1-r1': {
          bgp: {
            established: 3,
            total: 4,
            down: 1,
            evpnEstablished: 2,
            evpnTotal: 2,
            prefixesReceived: 1200,
            vrfs: [
              {
                networkInstance: 'default',
                established: 2,
                total: 2,
                down: 0,
                prefixesReceived: 1000,
                prefixesInstalled: 980,
                evpnEstablished: 2,
                evpnTotal: 2,
              },
              {
                networkInstance: 'VRF_PROD',
                established: 1,
                total: 2,
                down: 1,
                prefixesReceived: 200,
                prefixesInstalled: 190,
                evpnEstablished: 0,
                evpnTotal: 0,
              },
            ],
            stale: false,
          },
          evpn: {
            eviCount: 5,
            l2VniCount: 4,
            l3VniCount: 1,
            macCount: 300,
            type2Routes: 600,
            type3Routes: 20,
            type5Routes: 50,
            esiCount: 2,
            esiDownCount: 1,
            esis: [
              {
                esi: '00:11:22:33:44:55:66:77:88:99',
                interface: 'Port-Channel10',
                operState: 'DOWN',
                designatedForwarder: false,
                redundancyMode: 'ALL_ACTIVE',
              },
            ],
            stale: false,
          },
          vxlan: {
            interface: 'Vxlan1',
            operState: 'UP',
            sourceInterface: 'Loopback1',
            udpPort: 4789,
            l2VniCount: 4,
            l3VniCount: 1,
            vniDownCount: 1,
            remoteVtepCount: 6,
            dropPkts: null,
            vnis: [
              { vni: 10100, type: 'l2', vlan: '100', vrf: null, operState: 'DOWN', floodVtepCount: 6 },
            ],
            stale: false,
          },
          stale: false,
        },
      },
    }

    const summary = summarizeSiteDeviceHealth(full)
    const dev = summary.devices['ams1-r1']!
    const serialized = JSON.stringify(summary)

    expect(serialized).not.toContain('VRF_PROD')
    expect(serialized).not.toContain('00:11:22:33:44:55:66:77:88:99')
    expect(serialized).not.toContain('10100')
    expect((dev.bgp as unknown as Record<string, unknown>).vrfs).toBeUndefined()
    expect((dev.evpn as unknown as Record<string, unknown>).esis).toBeUndefined()
    expect((dev.vxlan as unknown as Record<string, unknown>).vnis).toBeUndefined()
    expect(dev.bgp).toEqual({
      established: 3,
      total: 4,
      down: 1,
      evpnEstablished: 2,
      evpnTotal: 2,
      prefixesReceived: 1200,
      stale: false,
    })
    expect(dev.evpn).toEqual({
      eviCount: 5,
      l2VniCount: 4,
      l3VniCount: 1,
      macCount: 300,
      type2Routes: 600,
      type3Routes: 20,
      type5Routes: 50,
      esiCount: 2,
      esiDownCount: 1,
      stale: false,
    })
    expect(dev.vxlan).toEqual({
      interface: 'Vxlan1',
      operState: 'UP',
      sourceInterface: 'Loopback1',
      udpPort: 4789,
      l2VniCount: 4,
      l3VniCount: 1,
      vniDownCount: 1,
      remoteVtepCount: 6,
      dropPkts: null,
      stale: false,
    })

    // Fault helpers return identical answers on summary vs full detail
    expect(hasFabricCritFault(dev)).toBe(hasFabricCritFault(full.devices['ams1-r1']))
    expect(hasFabricFault(dev)).toBe(hasFabricFault(full.devices['ams1-r1']))
    expect(deviceDataPlaneFaultCount(dev)).toBe(deviceDataPlaneFaultCount(full.devices['ams1-r1']))
    expect(device3dFaultCount(dev)).toBe(device3dFaultCount(full.devices['ams1-r1']))

    // Route-level split check: ?view=summary strips vrfs/esis/vnis; /devices/:device keeps full arrays
    const netbox = {
      getStatus: async () => ({ backend: 'netbox', version: '4.1', napalmAvailable: false }),
      getSites: async () => [
        {
          id: '1', name: 'ams1', latitude: 52.3, longitude: 4.9, region: null, status: 'ACTIVE',
          physicalAddress: null, facility: null, role: null, rackCount: 1, deviceCount: 1, hasActiveDevices: null,
        },
      ],
      getSiteRacks: async () => [
        {
          id: 'rk1', name: 'R1', uHeight: 42, location: null,
          devices: [
            {
              id: 'd1', name: 'ams1-r1', roleName: 'router', roleColor: '#000', position: 1, uHeight: 1,
              face: 'front', isFullDepth: true, manufacturer: 'Arista', model: '7050', platform: 'arista-eos',
              status: 'active', primaryIp: null, oobIp: null, serial: null, assetTag: null, description: null,
            },
          ],
        },
      ],
      getSiteCables: async () => [],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      getCircuits: async () => [],
      napalm: async () => ({}),
    } as unknown as NetBoxClient

    const netstatex = {
      deviceNames: async () => ['ams1-r1'],
      topology: async () => ({ facts: [], nodeSids: {}, circuits: [] }),
      bgp: async () => ({
        neighbors: [
          {
            device: 'ams1-r1',
            network_instance: 'default',
            neighbor_address: '192.0.2.1',
            peer_as: 65100,
            local_as: 65001,
            peer_type: 'INTERNAL',
            peer_group: 'EVPN',
            description: 'evpn peer',
            session_state: 'ESTABLISHED',
            last_established: null,
            established_transitions: 0,
            afi_safis: { L2VPN_EVPN: { received: 100, accepted: 100, installed: 100, sent: 10, active: true } },
            telemetry_state: 'LIVE',
            last_update: '2026-12-08T00:00:00Z',
          },
        ],
        peerGroups: [],
      }),
      evpn: async () => ({ 'ams1-r1': full.devices['ams1-r1']!.evpn! }),
      vxlan: async () => ({ 'ams1-r1': full.devices['ams1-r1']!.vxlan! }),
      descriptions: async () => ({}),
      interfaceSnapshots: async () => ({}),
      interfaces: async () => ({}),
      devices: async () => [
        { name: 'ams1-r1', platform: 'arista-eos', stale: false, lldpLive: true, facts: null },
      ],
    } as unknown as NetstatexClient

    const app = buildApp({ netbox, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const sumRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices?view=summary' })
    expect(sumRes.statusCode).toBe(200)
    const sumDev = sumRes.json().devices['ams1-r1']
    expect(sumDev.bgp.vrfs).toBeUndefined()
    expect(sumDev.evpn.esis).toBeUndefined()
    expect(sumDev.vxlan.vnis).toBeUndefined()
    expect(sumDev.bgp.evpnTotal).toBe(1)

    const detRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices/ams1-r1' })
    expect(detRes.statusCode).toBe(200)
    const detDev = detRes.json().device
    expect(detDev.bgp.vrfs).toHaveLength(1)
    expect(detDev.evpn.esis).toHaveLength(1)
    expect(detDev.vxlan.vnis).toHaveLength(1)

    await app.close()
  })
})
