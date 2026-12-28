import { afterEach, describe, expect, test, vi } from 'vitest'
import type { FleetDeviceAlarmsResponse, SiteFabricIndex } from '@net3d/shared'
import { createNetstatexClient, type NetstatexClient } from '../src/netstatex'
import { buildPortHealth } from '../src/circuit-health'
import { buildFleetDeviceAlarms, buildSiteDevicesTelemetry, buildSiteFabricIndex } from '../src/device-facts'
import { buildApp } from '../src/app'
import type { NetBoxClient } from '../src/netbox'
import type { SiteDetail } from '../src/prewarm'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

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
        name: 'R26',
        uHeight: 42,
        location: null,
        devices: [
          {
            id: 'd1',
            name: 'ams1-lf1',
            position: 40,
            face: 'front',
            uHeight: 1,
            isFullDepth: true,
            roleName: 'Leaf',
            roleColor: '#3b82f6',
            manufacturer: 'Arista',
            model: 'DCS-7280SR3K',
            platform: 'arista-eos',
            status: 'active',
            primaryIp: null,
            oobIp: null,
            serial: 'SN-NETBOX-OLD',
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

describe('answers name the parts that could not be read', () => {
  const alarm = { id: 'a', resource: 'PSU1', severity: 'CRITICAL', text: 'PSU failed', typeId: null, timeCreated: null, stale: false }
  /** One site, collector parts that can be made to fail, and a clock that outlives every fallback copy. */
  async function setup() {
    vi.useFakeTimers({ toFake: ['Date'] })
    const failing = new Set<string>()
    const part = <T>(name: string, value: T) => vi.fn(async (): Promise<T> => {
      if (failing.has(name)) throw new Error(`${name}: HTTP 500`)
      return value
    })
    let factsReads = 0
    const device = { name: 'ams1-lf1', platform: 'arista-eos', stale: false, lldpLive: true } as never
    Object.defineProperty(device, 'facts', { enumerable: true, get: () => { factsReads++; return null } })
    const netstatex = {
      deviceNames: part('devices', ['ams1-lf1']),
      devices: part('devices', [device]),
      alarms: part('alarms', { 'ams1-lf1': [alarm] }),
      ntp: part('ntp', {}),
      interfaces: part('interfaces', {}),
      interfaceSnapshots: part('interfaces', {}),
      descriptions: part('interfaces', {}),
      topology: part('topology', { facts: [], nodeSids: {} }),
      bgp: part('bgp', { neighbors: [], peerGroups: [] }),
    } as unknown as NetstatexClient
    const app = buildApp({ netbox: makeFakeNetbox(), netstatex, reliabilitySampleIntervalMs: 0, outagePollIntervalMs: 0 })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    const get = async (path: string) => (await app.inject({ method: 'GET', url: `/api/telemetry/${path}` })).json()
    const fail = (...names: string[]) => {
      names.forEach((n) => failing.add(n))
      vi.setSystemTime(Date.now() + 120_000)
    }
    return { get, fail, failing, facts: () => factsReads }
  }

  test('test_fleetAlarms_alarmsEndpointFails_namesThePart', async () => {
    const { get, fail } = await setup()
    const healthy = await get('alarms')
    expect(healthy.alarms).toHaveLength(1)
    expect(healthy).not.toHaveProperty('unavailable')
    fail('alarms')
    expect(await get('alarms')).toMatchObject({ alarms: [], unavailable: ['alarms'] })
  })

  test('test_siteDevices_oneDomainFails_isNamedInBothViews', async () => {
    const { get, fail } = await setup()
    expect(await get('sites/ams1/devices')).not.toHaveProperty('unavailable')
    fail('ntp')
    expect((await get('sites/ams1/devices')).unavailable).toEqual(['ntp'])
    expect((await get('sites/ams1/devices?view=summary')).unavailable).toEqual(['ntp'])
  })

  test('test_siteDevices_oneDomainFails_isBuiltOncePerTtlNotPerViewer', async () => {
    const { get, fail, failing, facts } = await setup()
    await get('sites/ams1/devices')
    const readsPerBuild = facts()
    fail('ntp')
    for (let i = 0; i < 3; i++) await get('sites/ams1/devices')
    expect(facts()).toBe(2 * readsPerBuild)
    // recovery shows at once, and viewers arriving together share one rebuild
    failing.delete('ntp')
    const answers = await Promise.all([1, 2, 3].map(() => get('sites/ams1/devices')))
    expect(answers.map((a) => a.unavailable)).toEqual([undefined, undefined, undefined])
    expect(facts()).toBe(3 * readsPerBuild)
  })
})

describe('device-facts and LAG/LACP server support', () => {
  test('test_createNetstatexClient_interfaces_and_snapshots_projectLagAndLacp', async () => {
    const body = [
      {
        interface: 'Port-Channel11',
        telemetry_state: 'LIVE',
        capacity_bps: 50_000_000_000,
        rx_bps: 1e9,
        tx_bps: 2e9,
        lag: {
          type: 'LACP',
          speed_bps: 50_000_000_000,
          min_links: 2,
          members: ['Ethernet11', 'Ethernet12'],
          active_members: 1,
          degraded: true,
        },
      },
      {
        interface: 'Ethernet12',
        telemetry_state: 'LIVE',
        capacity_bps: 25_000_000_000,
        rx_bps: 0,
        tx_bps: 0,
        aggregate_id: 'Port-Channel11',
        lacp: {
          bundle: 'Port-Channel11',
          sync_state: 'OUT_SYNC',
          activity: 'ACTIVE',
          collecting: false,
          distributing: false,
        },
      },
    ]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body))
    const client = createNetstatexClient('http://nsx:8090')

    const ifaces = await client.interfaces('lf1')
    expect(ifaces['Port-Channel11']?.lag).toEqual({
      type: 'LACP',
      speedBps: 50_000_000_000,
      minLinks: 2,
      members: ['Ethernet11', 'Ethernet12'],
      activeMembers: 1,
      degraded: true,
    })
    expect(ifaces['Ethernet12']?.aggregateId).toBe('Port-Channel11')
    expect(ifaces['Ethernet12']?.lacp?.syncState).toBe('OUT_SYNC')

    const snaps = await client.interfaceSnapshots('lf1')
    const health = buildPortHealth(snaps['Port-Channel11'], null)
    expect(health?.lag?.degraded).toBe(true)
    const memberHealth = buildPortHealth(snaps['Ethernet12'], null)
    expect(memberHealth?.aggregateId).toBe('Port-Channel11')
    expect(memberHealth?.lacp?.syncState).toBe('OUT_SYNC')
  })

  test('test_siteDevicesTelemetryRoute_computesDriftServerSideAndNeverLeaksSerialOrAddress', async () => {
    const recentBoot = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    const rawCollectorSecretSerial = 'SUPER-SECRET-CHASSIS-SN-999'
    const rawMgmtIp = '192.0.2.199:6030'

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/hardware')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            total_power_w: 108.5,
            power_capacity_w: 1000,
            max_temp_c: 42.1,
            temp_alarm_count: 0,
            psu_fault_count: 1,
            fan_fault_count: 0,
            psus: [
              { name: 'PowerSupply1', oper_status: 'ACTIVE', capacity_w: 500, output_power_w: 108.5, input_voltage_v: 230, output_voltage_v: 12, fault: false },
              { name: 'PowerSupply2', oper_status: 'INACTIVE', capacity_w: 500, output_power_w: 0, fault: true },
            ],
            fans: [{ name: 'Fan1/1', oper_status: 'ACTIVE', speed_rpm: 8400, fault: false }],
            temp_sensors: [{ name: 'TempSensor1', instant_c: 42.1, max_c: 54.3, alarm: false }],
            telemetry_state: 'LIVE',
          },
        ])
      }
      return Response.json([
        {
          name: 'ams1-lf1',
          platform: 'arista-eos',
          address: rawMgmtIp,
          telemetry: { system: { state: 'LIVE' }, hardware: { state: 'LIVE' } },
          facts: {
            hostname: 'ams1-lf1.lab',
            software_version: '4.34.5M',
            boot_time: recentBoot,
            vendor: 'Arista Networks',
            model: 'DCS-7050SX3',
            serial_no: rawCollectorSecretSerial,
            hardware_version: '12.01',
            description: '48x25G',
            last_reboot_reason: 'REBOOT_POWER_FAILURE',
            last_reboot_time: recentBoot,
          },
        },
      ])
    })

    const netstatex: NetstatexClient = createNetstatexClient('http://nsx:8090')
    const app = buildApp({ netbox: makeFakeNetbox(), netstatex })

    // Cold cache -> 404 (never triggers SoT load)
    const cold = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(cold.statusCode).toBe(404)

    // Warm site detail cache
    const siteRes = await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    expect(siteRes.statusCode).toBe(200)

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(res.statusCode).toBe(200)
    const rawText = res.body
    // Privacy invariant: collector serial and mgmt IP must NEVER reach the browser!
    expect(rawText).not.toContain(rawCollectorSecretSerial)
    expect(rawText).not.toContain(rawMgmtIp)
    expect(rawText).not.toContain('serial_no')
    expect(rawText).not.toContain('serialNo')

    const parsed = res.json() as {
      devices: Record<
        string,
        {
          facts?: { hostname: string; softwareVersion: string; drift: { serialMismatch: boolean; modelDrift: boolean; recentlyRebooted: boolean } }
          hardware?: { totalPowerW: number | null; powerCapacityW: number | null; maxTempC: number | null; psuFaultCount: number; psus: unknown[]; fans: unknown[]; tempSensors: unknown[] }
        }
      >
    }
    const lf1 = parsed.devices['ams1-lf1']
    expect(lf1?.facts?.hostname).toBe('ams1-lf1.lab')
    expect(lf1?.facts?.softwareVersion).toBe('4.34.5M')
    expect(lf1?.facts?.drift).toEqual({
      serialMismatch: true,
      modelDrift: true,
      recentlyRebooted: true,
    })
    expect(lf1?.hardware?.totalPowerW).toBe(108.5)
    expect(lf1?.hardware?.powerCapacityW).toBe(1000)
    expect(lf1?.hardware?.maxTempC).toBe(42.1)
    expect(lf1?.hardware?.psuFaultCount).toBe(1)
    expect(lf1?.hardware?.psus).toHaveLength(2)
    expect(lf1?.hardware?.fans).toHaveLength(1)
    expect(lf1?.hardware?.tempSensors).toHaveLength(1)

    await app.close()
  })

  test('test_siteDevicesTelemetryRoute_retainsMonitoredDevicesBeforeFactsOrHardwareSync', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/hardware')) return Response.json([])
      return Response.json([
        {
          name: 'ams1-lf1',
          platform: 'juniper-junos-acx',
          telemetry: { system: { state: 'UNKNOWN' } },
          facts: null,
        },
      ])
    })

    const app = buildApp({ netbox: makeFakeNetbox(), netstatex: createNetstatexClient('http://nsx:8090') })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(res.statusCode).toBe(200)
    const parsed = res.json() as { devices: Record<string, unknown> }
    // Monitored site device must appear so browser polling does not halt permanently on startup.
    expect('ams1-lf1' in parsed.devices).toBe(true)
    await app.close()
  })

  test('test_siteTelemetryAndFacts_includesUnrackedSiteDevices', async () => {
    const secretSerial = 'XRTEST00001'
    const baseNetbox = makeFakeNetbox()
    const netbox: NetBoxClient = {
      ...baseNetbox,
      getSites: async () => [
        ...(await baseNetbox.getSites()),
        {
          id: '2',
          name: 'bru',
          latitude: 48.9,
          longitude: 2.2,
          region: null,
          status: 'ACTIVE',
          physicalAddress: null,
          facility: null,
          role: null,
          rackCount: 0,
          deviceCount: 1,
          hasActiveDevices: null,
        },
      ],
      getSiteRacks: async (site) => (site === 'bru' ? [] : baseNetbox.getSiteRacks(site)),
      getSiteUnrackedDevices: async (site) =>
        site === 'bru'
          ? [
              {
                id: '900',
                name: 'rtr-pe-bru02',
                position: null,
                face: null,
                uHeight: 1,
                isFullDepth: true,
                roleName: 'router_pe',
                roleColor: '9c27b0',
                manufacturer: 'Cisco',
                model: 'n540-24z8q2c-m',
                platform: 'iosxr',
                status: 'active',
                primaryIp: null,
                oobIp: null,
                serial: null,
                assetTag: null,
                description: null,
              },
            ]
          : [],
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/devices')) {
        return Response.json([
          {
            name: 'rtr-pe-bru02',
            platform: 'cisco-iosxr',
            address: '192.0.2.103:9339',
            telemetry: { system: { state: 'LIVE' }, hardware: { state: 'LIVE' } },
            facts: {
              hostname: 'rtr-pe-bru02',
              software_version: '25.2.2',
              vendor: 'Cisco',
              model: 'N540-24Z8Q2C-M',
              serial_no: secretSerial,
            },
          },
        ])
      }
      if (url.endsWith('/api/v1/hardware')) {
        return Response.json([
          {
            device: 'rtr-pe-bru02',
            total_power_w: 115,
            power_capacity_w: 800,
            max_temp_c: 46,
            temp_alarm_count: 0,
            psu_fault_count: 0,
            fan_fault_count: 0,
            psus: [],
            fans: [],
            temp_sensors: [],
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.includes('/api/v1/devices/rtr-pe-bru02/interfaces')) {
        return Response.json([
          {
            interface: 'TenGigE0/0/0/3',
            telemetry_state: 'LIVE',
            capacity_bps: 10_000_000_000,
            rx_bps: 1e8,
            tx_bps: 2e8,
          },
        ])
      }
      if (url.endsWith('/api/v1/links')) {
        return Response.json([
          {
            a: {
              device: 'rtr-pe-bru02',
              interface: 'TenGigE0/0/0/3',
              chassis_id: null,
              port_id: null,
              system_name: null,
            },
            b: {
              device: 'ams1-lf1',
              interface: 'Ethernet1',
              chassis_id: null,
              port_id: null,
              system_name: null,
            },
            state: 'PRESENT',
            confirmed: true,
          },
        ])
      }
      if (url.endsWith('/api/v1/isis/topology')) {
        return Response.json({ sources: [], nodes: [], links: [] })
      }
      if (url.endsWith('/api/v1/isis/adjacencies') || url.endsWith('/api/v1/ospf/adjacencies')) {
        return Response.json([])
      }
      return Response.json([])
    })

    const app = buildApp({ netbox, netstatex: createNetstatexClient('http://nsx:8090') })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    await app.inject({ method: 'GET', url: '/api/sites/bru' })

    const devRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/bru/devices' })
    expect(devRes.statusCode).toBe(200)
    expect(devRes.body).not.toContain(secretSerial)
    expect(devRes.body).not.toContain('192.0.2.103')
    expect((devRes.json() as { devices: Record<string, { hardware?: { totalPowerW: number } }> }).devices['rtr-pe-bru02']?.hardware?.totalPowerW).toBe(115)

    const telRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/bru' })
    expect(telRes.statusCode).toBe(200)
    expect('rtr-pe-bru02' in (telRes.json() as { devices: Record<string, unknown> }).devices).toBe(true)

    const bbRes = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(bbRes.statusCode).toBe(200)
    const bb = bbRes.json() as { facts: { device: string; remote: string | null }[] }
    expect(bb.facts.some((f) => f.device === 'rtr-pe-bru02' && f.remote === 'ams1-lf1')).toBe(true)

    await app.close()
  })

  test('test_buildSiteDevicesTelemetry_retainsHealthOnlyDeviceAndCopiesClockSkew', () => {
    const detail: SiteDetail = {
      racks: [
        {
          id: 'r1',
          name: 'R26',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: 'd1',
              name: 'ams1-lf1',
              position: 40,
              face: 'front',
              uHeight: 1,
              isFullDepth: true,
              roleName: 'Leaf',
              roleColor: '#3b82f6',
              manufacturer: 'Arista',
              model: 'DCS-7280SR3K',
              platform: 'arista-eos',
              status: 'active',
              primaryIp: null,
              oobIp: null,
              serial: 'SN-OK',
              assetTag: null,
              description: null,
            },
            {
              id: 'd2',
              name: 'ams1-ntp-only',
              position: 39,
              face: 'front',
              uHeight: 1,
              isFullDepth: true,
              roleName: 'Leaf',
              roleColor: '#3b82f6',
              manufacturer: 'Cisco',
              model: 'N540',
              platform: 'iosxr',
              status: 'active',
              primaryIp: null,
              oobIp: null,
              serial: null,
              assetTag: null,
              description: null,
            },
            {
              id: 'd3',
              name: 'ams1-empty-alarms',
              position: 38,
              face: 'front',
              uHeight: 1,
              isFullDepth: true,
              roleName: 'Leaf',
              roleColor: '#3b82f6',
              manufacturer: 'Juniper',
              model: 'MX204',
              platform: 'junos',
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
      cables: [],
      power: { panels: [], feeds: [] },
    }

    const nowMs = Date.parse('2026-12-06T20:00:00Z')
    const out = buildSiteDevicesTelemetry(
      detail,
      [
        {
          name: 'ams1-lf1',
          platform: 'arista-eos',
          stale: false,
          lldpLive: true,
          facts: {
            hostname: 'ams1-lf1.lab',
            softwareVersion: '4.34.5M',
            bootTime: '2026-11-01T00:00:00Z',
            lastConfigChange: '2026-12-06T18:15:00Z',
            clockSkewSeconds: 45.2,
            vendor: 'Arista',
            model: 'DCS-7280SR3K',
            serialNo: 'SN-SECRET-XYZ',
            hardwareVersion: '1.0',
            description: null,
            lastRebootReason: null,
            lastRebootTime: null,
          },
        },
      ],
      nowMs,
      undefined,
      {
        alarmsByDevice: {
          'ams1-lf1': [
            {
              id: 'a1',
              resource: '0/PM0',
              severity: 'MAJOR',
              text: 'Power input lost',
              typeId: 'EQPT',
              timeCreated: null,
              stale: false,
            },
          ],
          'ams1-empty-alarms': [],
        },
        resourcesByDevice: {
          'ams1-lf1': {
            cpuTotalPct: 24,
            componentCpus: [],
            memory: { totalBytes: 4e9, reservedBytes: 3e9, usedBytes: null, freeBytes: null, utilizationPct: null },
            stale: false,
          },
        },
        ntpByDevice: {
          'ams1-ntp-only': {
            enabled: true,
            synchronized: false,
            stratum: null,
            offsetSeconds: null,
            rootDelaySeconds: null,
            rootDispersionSeconds: null,
            serversTotal: 2,
            serversReachable: 0,
            stale: false,
          },
        },
      },
    )

    expect(out.devices['ams1-lf1']?.facts?.clockSkewSeconds).toBe(45.2)
    expect(out.devices['ams1-lf1']?.facts?.lastConfigChange).toBe('2026-12-06T18:15:00Z')
    expect(out.devices['ams1-lf1']?.facts?.drift.clockSkew).toBe(true)
    expect(out.devices['ams1-lf1']?.alarms).toHaveLength(1)
    expect(out.devices['ams1-lf1']?.resources?.memory?.usedBytes).toBeNull()
    expect(out.devices['ams1-ntp-only']?.ntp?.synchronized).toBe(false)
    expect('ams1-empty-alarms' in out.devices).toBe(false)
    expect(JSON.stringify(out)).not.toContain('SN-SECRET-XYZ')
    expect(JSON.stringify(out)).not.toContain('serialNo')
  })

  test('test_buildFleetDeviceAlarms_sortsCritBeforeWarnAndSkipsUnmappedDevices', () => {
    const res = buildFleetDeviceAlarms({
      deviceSite: {
        'bru-warn': 'bru',
        'ams1-crit': 'ams1',
        'ams1-stale-skew': 'ams1',
        'ams1-skew': 'ams1',
      },
      collectorDevices: [
        {
          name: 'ams1-stale-skew',
          platform: 'cisco-iosxr',
          stale: true,
          lldpLive: true,
          facts: {
            hostname: 'ams1-stale-skew',
            softwareVersion: null,
            bootTime: null,
            lastConfigChange: null,
            clockSkewSeconds: 400,
            vendor: null,
            model: null,
            serialNo: 'SECRET-1',
            hardwareVersion: null,
            description: null,
            lastRebootReason: null,
            lastRebootTime: null,
          },
        },
        {
          name: 'ams1-skew',
          platform: 'cisco-iosxr',
          stale: false,
          lldpLive: true,
          facts: {
            hostname: 'ams1-skew',
            softwareVersion: null,
            bootTime: null,
            lastConfigChange: null,
            clockSkewSeconds: 125,
            vendor: null,
            model: null,
            serialNo: 'SECRET-2',
            hardwareVersion: null,
            description: null,
            lastRebootReason: null,
            lastRebootTime: null,
          },
        },
      ],
      alarmsByDevice: {
        'bru-warn': [
          { id: 'w1', resource: '0/PM0', severity: 'MAJOR', text: 'PSU', typeId: 'EQPT', timeCreated: null, stale: false },
        ],
        'ams1-crit': [
          { id: 'c1', resource: '0/RP0', severity: 'CRITICAL', text: 'Overtemp', typeId: 'TEMP', timeCreated: null, stale: false },
        ],
        'unmapped-crit': [
          { id: 'u1', resource: '0/RP0', severity: 'CRITICAL', text: 'Ignored', typeId: 'TEMP', timeCreated: null, stale: false },
        ],
      },
      now: '2026-12-06T20:00:00Z',
    })

    expect(res.updatedAt).toBe('2026-12-06T20:00:00Z')
    expect(res.alarms.map((a) => [a.device, a.site, a.severity])).toEqual([
      ['ams1-crit', 'ams1', 'crit'],
      ['ams1-skew', 'ams1', 'warn'],
      ['bru-warn', 'bru', 'warn'],
    ])
  })

  test('test_netstatexHardware_projectsTempThresholdsSanitizesZerosAndRedactsDescription', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json([
        {
          device: 'bl631',
          total_power_w: 180,
          power_capacity_w: 1000,
          max_temp_c: 62,
          temp_alarm_count: 0,
          psu_fault_count: 0,
          fan_fault_count: 0,
          psus: [],
          fans: [],
          temp_sensors: [
            {
              name: 'TempSensorP1/2',
              description: 'Inlet near 192.0.2.38 peer',
              instant_c: 47.5,
              max_c: 50,
              alarm: false,
              alarm_threshold_c: 55,
              low_alarm_c: -35,
              low_warn_c: -30,
              high_warn_c: 45,
              high_alarm_c: 55,
              high_shutdown_c: 65,
            },
            {
              name: 'PTXZero',
              instant_c: 62,
              alarm: false,
              alarm_threshold_c: 0,
              high_warn_c: 0,
              high_alarm_c: 0,
              low_alarm_c: -99,
            },
          ],
          telemetry_state: 'LIVE',
        },
      ]),
    )
    const client = createNetstatexClient('http://nsx:8090')
    const hw = await client.hardware()
    const sensors = hw.bl631?.tempSensors
    expect(sensors).toHaveLength(2)
    expect(sensors![0]).toEqual({
      name: 'TempSensorP1/2',
      description: 'Inlet near <redacted-addr> peer',
      instantC: 47.5,
      maxC: 50,
      alarm: false,
      alarmThresholdC: 55,
      lowAlarmC: -35,
      lowWarnC: -30,
      highWarnC: 45,
      highAlarmC: 55,
      highShutdownC: 65,
    })
    expect(sensors![1]).toEqual({
      name: 'PTXZero',
      instantC: 62,
      alarm: false,
    })
  })

  test('test_buildFleetDeviceAlarms_includesTempGaugesForThresholdBreach', () => {
    const res = buildFleetDeviceAlarms({
      deviceSite: { 'blf-warn': 'ams1', 'blf-ok': 'ams1', 'blf-stale': 'ams1' },
      collectorDevices: [],
      alarmsByDevice: {},
      hardwareByDevice: {
        'blf-warn': {
          totalPowerW: 150,
          powerCapacityW: 1000,
          maxTempC: 48,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [],
          fans: [],
          tempSensors: [
            {
              name: 'TempSensor1',
              description: 'Front-panel inlet',
              instantC: 48,
              alarm: false,
              highWarnC: 45,
              highAlarmC: 55,
            },
          ],
          stale: false,
        },
        'blf-ok': {
          totalPowerW: 150,
          powerCapacityW: 1000,
          maxTempC: 35,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [],
          fans: [],
          tempSensors: [
            { name: 'TempSensor1', instantC: 35, alarm: false, highWarnC: 45, highAlarmC: 55 },
          ],
          stale: false,
        },
        'blf-stale': {
          totalPowerW: 150,
          powerCapacityW: 1000,
          maxTempC: 99,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 1,
          psus: [],
          fans: [],
          tempSensors: [
            { name: 'TempSensor1', instantC: 99, alarm: true, highWarnC: 45, highAlarmC: 55 },
          ],
          stale: true,
        },
      },
    })
    expect(res.alarms).toHaveLength(1)
    expect(res.alarms[0]?.device).toBe('blf-warn')
    expect(res.alarms[0]?.severity).toBe('warn')
    expect(res.alarms[0]?.tempGauges).toEqual([
      {
        label: 'TempSensor1',
        description: 'Front-panel inlet',
        tempC: 48,
        severity: 'warn',
        lowAlarmC: null,
        lowWarnC: null,
        highWarnC: 45,
        highAlarmC: 55,
      },
    ])
  })

  test('test_siteDevicesRoute_joinsAlarmsResourcesAndNtpWithPartialFailureTolerance', async () => {
    const secretSerial = 'SUPER-SECRET-HEALTH-SN'
    const rawMgmtIp = '10.250.250.88:9339'
    const ntpIp1 = '10.3.0.11'
    const ntpIp2 = '10.2.0.17'
    let failNtp = false

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/devices')) {
        return Response.json([
          {
            name: 'ams1-lf1',
            platform: 'cisco-iosxr',
            address: rawMgmtIp,
            telemetry: { system: { state: 'LIVE' }, hardware: { state: 'LIVE' } },
            facts: {
              hostname: 'ams1-lf1.lab',
              software_version: '25.2.2',
              boot_time: '2026-10-01T00:00:00Z',
              last_config_change: '2026-12-06T18:00:00Z',
              clock_skew_seconds: 405.8,
              vendor: 'Cisco',
              model: 'DCS-7280SR3K',
              serial_no: secretSerial,
              hardware_version: '1.0',
              description: 'Spine',
            },
          },
        ])
      }
      if (url.endsWith('/api/v1/hardware')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            total_power_w: 320,
            power_capacity_w: 1200,
            max_temp_c: 44,
            temp_alarm_count: 0,
            psu_fault_count: 0,
            fan_fault_count: 0,
            psus: [],
            fans: [],
            temp_sensors: [],
            modules: [
              {
                name: '0/RP0/CPU0',
                type: 'CONTROLLER_CARD',
                oper_status: 'ACTIVE',
                firmware_version: '25.2.2',
                redundant_role: 'PRIMARY',
                switchover_ready: true,
                equipment_mismatch: false,
              },
            ],
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/alarms')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            id: 'alm-1',
            resource: '0/PM0',
            severity: 'MAJOR',
            text: 'Power input lost',
            type_id: 'EQPT',
            time_created: '2026-12-06T12:00:00Z',
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
          {
            device: 'ams1-lf1',
            id: 'alm-cleared',
            resource: '0/FT0',
            severity: 'CRITICAL',
            text: 'Old fault',
            type_id: 'FAN',
            state: 'CLEARED',
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/resources')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            cpu_total_pct: 18.5,
            component_cpus: [{ name: '0/RP0/CPU0', instant_pct: 18.5, avg_pct: 16.0 }],
            memory: {
              total_bytes: 34_359_738_368,
              reserved_bytes: 1_073_741_824,
              used_bytes: 8_589_934_592,
              free_bytes: 25_769_803_776,
              utilization_pct: 25.0,
            },
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/ntp')) {
        if (failNtp) throw new Error('connect ECONNREFUSED')
        return Response.json([
          {
            device: 'ams1-lf1',
            enabled: true,
            synchronized: false,
            system_peer: ntpIp1,
            stratum: null,
            offset_seconds: null,
            root_delay_seconds: null,
            root_dispersion_seconds: null,
            active_node: '0/RP0/CPU0',
            servers: [
              { address: ntpIp1, reachable: false },
              { address: ntpIp2, reachable: false },
            ],
            telemetry_state: 'LIVE',
          },
        ])
      }
      return Response.json([])
    })

    // 1. Full join with every health domain and zero secret/IP leakage
    const app = buildApp({ netbox: makeFakeNetbox(), netstatex: createNetstatexClient('http://nsx:8090') })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain(secretSerial)
    expect(res.body).not.toContain(rawMgmtIp)
    expect(res.body).not.toContain(ntpIp1)
    expect(res.body).not.toContain(ntpIp2)
    expect(res.body).not.toContain('serial_no')
    expect(res.body).not.toContain('serialNo')
    expect(res.body).not.toContain('system_peer')
    expect(res.body).not.toContain('systemPeer')

    const parsed = res.json() as {
      devices: Record<
        string,
        {
          facts?: { clockSkewSeconds?: number | null; lastConfigChange?: string | null; drift?: { clockSkew?: boolean } }
          hardware?: { modules?: Array<{ name: string; redundantRole?: string | null }> }
          alarms?: Array<{ id: string; severity: string }>
          resources?: { cpuTotalPct: number | null; memory?: { utilizationPct: number | null } | null }
          ntp?: { synchronized: boolean | null; serversTotal: number; serversReachable: number; activeNode?: string | null }
        }
      >
    }
    const lf1 = parsed.devices['ams1-lf1']
    expect(lf1?.facts?.clockSkewSeconds).toBe(405.8)
    expect(lf1?.facts?.lastConfigChange).toBe('2026-12-06T18:00:00Z')
    expect(lf1?.facts?.drift?.clockSkew).toBe(true)
    expect(lf1?.hardware?.modules).toHaveLength(1)
    expect(lf1?.hardware?.modules?.[0]?.redundantRole).toBe('PRIMARY')
    expect(lf1?.alarms?.map((a) => a.id)).toEqual(['alm-1'])
    expect(lf1?.resources?.cpuTotalPct).toBe(18.5)
    expect(lf1?.resources?.memory?.utilizationPct).toBe(25.0)
    expect(lf1?.ntp).toEqual({
      enabled: true,
      synchronized: false,
      stratum: null,
      offsetSeconds: null,
      rootDelaySeconds: null,
      rootDispersionSeconds: null,
      serversTotal: 2,
      serversReachable: 0,
      activeNode: '0/RP0/CPU0',
      stale: false,
    })
    await app.close()

    // 2. Partial failure tolerance: ntp rejects while devices/alarms/resources succeed -> 200
    failNtp = true
    const partialApp = buildApp({ netbox: makeFakeNetbox(), netstatex: createNetstatexClient('http://nsx:8090') })
    await partialApp.inject({ method: 'GET', url: '/api/sites/ams1' })

    const partialRes = await partialApp.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(partialRes.statusCode).toBe(200)
    const partialBody = partialRes.json() as typeof parsed
    expect(partialBody.devices['ams1-lf1']?.alarms?.map((a) => a.id)).toEqual(['alm-1'])
    expect(partialBody.devices['ams1-lf1']?.resources?.cpuTotalPct).toBe(18.5)
    expect(partialBody.devices['ams1-lf1']?.ntp).toBeUndefined()

    // Failed ntp call must NOT be cached: once ntp recovers, the next call succeeds with ntp
    failNtp = false
    const recoveredRes = await partialApp.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(recoveredRes.statusCode).toBe(200)
    expect((recoveredRes.json() as typeof parsed).devices['ams1-lf1']?.ntp?.synchronized).toBe(false)
    await partialApp.close()

    // 3. When devices endpoint rejects while the other endpoints succeed -> 503 telemetry_unavailable
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/devices')) throw new Error('devices down')
      return Response.json([])
    })
    const devicesDownApp = buildApp({ netbox: makeFakeNetbox(), netstatex: createNetstatexClient('http://nsx:8090') })
    await devicesDownApp.inject({ method: 'GET', url: '/api/sites/ams1' })
    const downRes = await devicesDownApp.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(downRes.statusCode).toBe(503)
    expect(downRes.json()).toEqual({ error: 'telemetry_unavailable' })
    await devicesDownApp.close()
  })

  test('test_telemetryRawFetchers_coalesceConcurrentRequestsAndRespectDomainTtls', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const counts = { devices: 0, hardware: 0, alarms: 0, resources: 0, ntp: 0 }
    let resolveEnteredDevices!: () => void
    const enteredDevices = new Promise<void>((resolve) => {
      resolveEnteredDevices = resolve
    })
    let releaseDevices!: () => void
    const devicesGate = new Promise<void>((resolve) => {
      releaseDevices = resolve
    })

    const netstatex: NetstatexClient = {
      deviceNames: async () => ['ams1-lf1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({ neighbors: [], peerGroups: [] }),
      descriptions: async () => ({}),
      devices: async () => {
        counts.devices++
        if (counts.devices === 1) {
          resolveEnteredDevices()
          await devicesGate
        }
        return [
          {
            name: 'ams1-lf1',
            platform: 'cisco-iosxr',
            stale: false,
            lldpLive: true,
            facts: {
              hostname: 'ams1-lf1',
              softwareVersion: null,
              bootTime: null,
              lastConfigChange: null,
              clockSkewSeconds: 90,
              vendor: null,
              model: null,
              serialNo: null,
              hardwareVersion: null,
              description: null,
              lastRebootReason: null,
              lastRebootTime: null,
            },
          },
        ]
      },
      hardware: async () => {
        counts.hardware++
        return {}
      },
      alarms: async () => {
        counts.alarms++
        return {}
      },
      resources: async () => {
        counts.resources++
        return {}
      },
      ntp: async () => {
        counts.ntp++
        return {}
      },
    }

    const app = buildApp({ netbox: makeFakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    // Concurrent requests across site devices and fleet alarms coalesce onto 1 collector call per domain
    const p1 = app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    const p2 = app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    const p3 = app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    const p4 = app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    await enteredDevices
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(counts.devices).toBe(1)
    releaseDevices()
    const responses = await Promise.all([p1, p2, p3, p4])
    for (const r of responses) expect(r.statusCode).toBe(200)
    expect(counts).toEqual({ devices: 1, hardware: 1, alarms: 1, resources: 1, ntp: 1 })

    // At +15_001 ms: 15s domains (devices/hardware/alarms) refresh; 30s domains (resources/ntp) stay cached
    vi.setSystemTime(Date.now() + 15_001)
    await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(counts).toEqual({ devices: 2, hardware: 2, alarms: 2, resources: 1, ntp: 1 })

    // At +30_002 ms total: resources/ntp also refresh
    vi.setSystemTime(Date.now() + 15_001)
    await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(counts).toEqual({ devices: 3, hardware: 3, alarms: 3, resources: 2, ntp: 2 })

    await app.close()
    vi.useRealTimers()
  })

  test('test_fleetAlarmsRoute_returnsConsolidatedDeviceAlarmsAndSkipsMinorOnly', async () => {
    const baseNetbox = makeFakeNetbox()
    let getSitesCalls = 0
    let getSiteRacksCalls = 0
    const fleetNetbox: NetBoxClient = {
      ...baseNetbox,
      getSites: async () => {
        getSitesCalls++
        return [
          ...(await baseNetbox.getSites()),
          {
            id: '2',
            name: 'bru',
            latitude: 48.9,
            longitude: 2.2,
            region: null,
            status: 'ACTIVE',
            physicalAddress: null,
            facility: null,
            role: null,
            rackCount: 1,
            deviceCount: 1,
            hasActiveDevices: null,
          },
        ]
      },
      getSiteRacks: async (site) => {
        getSiteRacksCalls++
        if (site === 'bru') {
          return [
            {
              id: 'r2',
              name: 'BRU-R1',
              uHeight: 42,
              location: null,
              devices: [
                {
                  id: 'd20',
                  name: 'rtr-pe-bru02',
                  position: 10,
                  face: 'front',
                  uHeight: 1,
                  isFullDepth: true,
                  roleName: 'router_pe',
                  roleColor: '#9c27b0',
                  manufacturer: 'Cisco',
                  model: 'n540',
                  platform: 'iosxr',
                  status: 'active',
                  primaryIp: null,
                  oobIp: null,
                  serial: null,
                  assetTag: null,
                  description: null,
                },
              ],
            },
          ]
        }
        return [
          {
            id: 'r1',
            name: 'R26',
            uHeight: 42,
            location: null,
            devices: [
              {
                id: 'd1',
                name: 'ams1-evo1',
                position: 40,
                face: 'front',
                uHeight: 1,
                isFullDepth: true,
                roleName: 'Spine',
                roleColor: '#3b82f6',
                manufacturer: 'Juniper',
                model: 'PTX10001-36MR',
                platform: 'junos-evo',
                status: 'active',
                primaryIp: null,
                oobIp: null,
                serial: null,
                assetTag: null,
                description: null,
              },
              {
                id: 'd2',
                name: 'ams1-mx1',
                position: 38,
                face: 'front',
                uHeight: 1,
                isFullDepth: true,
                roleName: 'Core',
                roleColor: '#3b82f6',
                manufacturer: 'Juniper',
                model: 'MX204',
                platform: 'junos',
                status: 'active',
                primaryIp: null,
                oobIp: null,
                serial: null,
                assetTag: null,
                description: null,
              },
              {
                id: 'd3',
                name: 'ams1-crit1',
                position: 36,
                face: 'front',
                uHeight: 1,
                isFullDepth: true,
                roleName: 'Leaf',
                roleColor: '#3b82f6',
                manufacturer: 'Arista',
                model: 'DCS-7280SR3K',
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
        ]
      },
    }

    let failMode: 'none' | 'partial' | 'all' = 'none'
    let devicesFetchCount = 0
    const ntpSecretIp = '10.3.0.11'

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (failMode === 'all') throw new Error('collector down')
      if (url.endsWith('/api/v1/devices')) {
        devicesFetchCount++
        if (failMode === 'partial') throw new Error('devices down')
        return Response.json([
          {
            name: 'rtr-pe-bru02',
            platform: 'cisco-iosxr',
            address: '10.99.99.10:9339',
            telemetry: { system: { state: 'LIVE' } },
            facts: { serial_no: 'SECRET-BRU02', clock_skew_seconds: 405.8 },
          },
        ])
      }
      if (url.endsWith('/api/v1/hardware')) {
        if (failMode === 'partial') throw new Error('hardware down')
        return Response.json([
          {
            device: 'ams1-crit1',
            total_power_w: 200,
            power_capacity_w: 1000,
            max_temp_c: 40,
            temp_alarm_count: 0,
            psu_fault_count: 1,
            fan_fault_count: 0,
            psus: [],
            fans: [],
            temp_sensors: [],
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/alarms')) {
        return Response.json([
          {
            device: 'rtr-pe-bru02',
            id: 'xr-maj-1',
            resource: '0/PM0',
            severity: 'MAJOR',
            text: 'Power input lost',
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
          {
            device: 'ams1-evo1',
            id: 'evo-min-1',
            resource: 'FPC0',
            severity: 'MINOR',
            text: 'Minor optic threshold',
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/resources')) {
        if (failMode === 'partial') throw new Error('resources down')
        return Response.json([
          {
            device: 'ams1-mx1',
            cpu_total_pct: 12,
            component_cpus: [],
            memory: {
              total_bytes: 4_078_034_944,
              reserved_bytes: 3_887_943_680,
              used_bytes: null,
              free_bytes: null,
              utilization_pct: null,
            },
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/ntp')) {
        if (failMode === 'partial') throw new Error('ntp down')
        return Response.json([
          {
            device: 'rtr-pe-bru02',
            enabled: true,
            synchronized: false,
            system_peer: ntpSecretIp,
            servers: [{ address: ntpSecretIp, reachable: false }],
            telemetry_state: 'LIVE',
          },
          {
            device: 'ams1-mx1',
            enabled: true,
            synchronized: null,
            system_peer: null,
            servers: [{ address: ntpSecretIp, reachable: null }],
            telemetry_state: 'LIVE',
          },
        ])
      }
      return Response.json([])
    })

    // 1. Cold cache -> 200 empty without loading SoT or hitting collector
    const app = buildApp({ netbox: fleetNetbox, netstatex: createNetstatexClient('http://nsx:8090') })
    const coldRes = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(coldRes.statusCode).toBe(200)
    const coldBody = coldRes.json() as FleetDeviceAlarmsResponse
    expect(coldBody.alarms).toEqual([])
    expect(typeof coldBody.updatedAt).toBe('string')
    expect(getSitesCalls).toBe(0)
    expect(getSiteRacksCalls).toBe(0)
    expect(devicesFetchCount).toBe(0)

    // Warm sites & site details (cold response above must NOT have cached empty result!)
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    await app.inject({ method: 'GET', url: '/api/sites/bru' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-ratelimit-limit']).toBeUndefined()
    expect(res.body).not.toContain('SECRET-BRU02')
    expect(res.body).not.toContain('10.99.99.10')
    expect(res.body).not.toContain(ntpSecretIp)

    const body = res.json() as FleetDeviceAlarmsResponse
    expect(body.alarms.map((a) => [a.device, a.site, a.severity])).toEqual([
      ['ams1-crit1', 'ams1', 'crit'],
      ['rtr-pe-bru02', 'bru', 'warn'],
    ])
    expect(body.alarms[1]?.majorAlarmCount).toBe(1)
    expect(body.alarms[1]?.reasons).toEqual([
      '1 MAJOR alarm',
      'NTP unsynchronized (0/1 reachable)',
      'Clock skew +6m 46s',
    ])

    // Cached 15s: second request reuses cache without hitting collector again
    const res2 = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(res2.statusCode).toBe(200)
    expect(devicesFetchCount).toBe(1)
    await app.close()

    // 2. Partial failure (only alarms succeeds, others reject) -> 200
    failMode = 'partial'
    const partialApp = buildApp({ netbox: fleetNetbox, netstatex: createNetstatexClient('http://nsx:8090') })
    await partialApp.inject({ method: 'GET', url: '/api/sites' })
    await partialApp.inject({ method: 'GET', url: '/api/sites/bru' })
    const partialRes = await partialApp.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(partialRes.statusCode).toBe(200)
    expect((partialRes.json() as FleetDeviceAlarmsResponse).alarms.map((a) => a.device)).toEqual(['rtr-pe-bru02'])
    await partialApp.close()

    // 3. Total collector outage -> 503 telemetry_unavailable (and never cached)
    failMode = 'all'
    const downApp = buildApp({ netbox: fleetNetbox, netstatex: createNetstatexClient('http://nsx:8090') })
    await downApp.inject({ method: 'GET', url: '/api/sites' })
    await downApp.inject({ method: 'GET', url: '/api/sites/bru' })
    const downRes = await downApp.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(downRes.statusCode).toBe(503)
    expect(downRes.json()).toEqual({ error: 'telemetry_unavailable' })

    // Recovery after 503 works immediately
    failMode = 'none'
    const recovered = await downApp.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(recovered.statusCode).toBe(200)
    expect((recovered.json() as FleetDeviceAlarmsResponse).alarms.map((a) => a.device)).toEqual(['rtr-pe-bru02'])
    await downApp.close()
  })

  test('test_fleetAlarmsRoute_warmCacheHitSkipsDeviceSiteScanAndMissScansOnce', async () => {
    const baseNetbox = makeFakeNetbox()
    let ams1RackReadCount = 0
    let bruRackReadCount = 0

    const instrumentRacks = (
      racks: Awaited<ReturnType<NetBoxClient['getSiteRacks']>>,
      onRead: () => void,
    ) =>
      racks.map((rack) => {
        const rawDevices = rack.devices
        return {
          ...rack,
          get devices() {
            onRead()
            return rawDevices
          },
        }
      })

    const countedNetbox: NetBoxClient = {
      ...baseNetbox,
      getSites: async () => [
        ...(await baseNetbox.getSites()),
        {
          id: '2',
          name: 'bru',
          latitude: 48.9,
          longitude: 2.2,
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
      getSiteRacks: async (site) => {
        if (site === 'bru') {
          return instrumentRacks(
            [
              {
                id: 'r2',
                name: 'BRU-R1',
                uHeight: 42,
                location: null,
                devices: [
                  {
                    id: 'd20',
                    name: 'rtr-pe-bru02',
                    position: 10,
                    face: 'front',
                    uHeight: 1,
                    isFullDepth: true,
                    roleName: 'router_pe',
                    roleColor: '#9c27b0',
                    manufacturer: 'Cisco',
                    model: 'n540',
                    platform: 'iosxr',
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
            () => {
              bruRackReadCount++
            },
          )
        }
        return instrumentRacks(await baseNetbox.getSiteRacks(site), () => {
          ams1RackReadCount++
        })
      },
    }

    const netstatex: NetstatexClient = {
      deviceNames: async () => ['rtr-pe-bru02'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({ neighbors: [], peerGroups: [] }),
      descriptions: async () => ({}),
      devices: async () => [],
      alarms: async () => ({
        'rtr-pe-bru02': [
          {
            id: 'xr-maj-1',
            resource: '0/PM0',
            severity: 'MAJOR',
            text: 'Power input lost',
            typeId: 'EQPT',
            timeCreated: null,
            stale: false,
          },
        ],
      }),
    }

    const app = buildApp({ netbox: countedNetbox, netstatex })
    // Cold cache -> empty without caching or scanning sites
    const cold = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(cold.statusCode).toBe(200)
    expect((cold.json() as FleetDeviceAlarmsResponse).alarms).toEqual([])

    // Warm sites + site details
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    await app.inject({ method: 'GET', url: '/api/sites/bru' })

    const readsBeforeMissAms = ams1RackReadCount
    const readsBeforeMissBru = bruRackReadCount

    // Cache miss: builds deviceSite once (not twice!), and hasAnyCachedSiteDevice stops after ams1
    const missRes = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(missRes.statusCode).toBe(200)
    expect((missRes.json() as FleetDeviceAlarmsResponse).alarms.map((a) => a.device)).toEqual(['rtr-pe-bru02'])
    expect(bruRackReadCount - readsBeforeMissBru).toBe(1)

    // Warm cache hit: zero site device scans across all cached sites
    const readsBeforeHitAms = ams1RackReadCount
    const readsBeforeHitBru = bruRackReadCount
    const hitRes = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(hitRes.statusCode).toBe(200)
    expect(ams1RackReadCount - readsBeforeHitAms).toBe(0)
    expect(bruRackReadCount - readsBeforeHitBru).toBe(0)
    expect(readsBeforeMissAms).toBeGreaterThanOrEqual(0)

    await app.close()
  })

  test('test_createNetstatexClient_dataPlaneQoSPipelineForwarding_projectsRedactsAndHandles404', async () => {
    let return404 = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (return404) return new Response('not found', { status: 404 })
      if (url.endsWith('/api/v1/qos?drops_only=true')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            queues: [
              {
                interface: 'Ethernet1',
                queue: 'UC0',
                transmit_pkts: 5000,
                dropped_pkts: 42,
                dropped_octets: 64000,
                wred_dropped_pkts: 2,
                ecn_marked_pkts: 5,
                max_len_bytes: 131072,
                dropped_pps: 3.5,
                dropped_bps: 42000,
              },
            ],
            pfc: [
              {
                interface: 'Ethernet1',
                priority: '3',
                rx_pause_pkts: 12,
                tx_pause_pkts: 0,
                rx_pause_pps: 0.4,
                tx_pause_pps: 0,
                watchdog_detected: 1,
                watchdog_restored: 0,
              },
            ],
            total_dropped_pkts: 42,
            total_dropped_pps: 3.5,
            queues_total: 896,
            queues_with_drops: 1,
            interfaces_with_drops: 1,
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/pipeline')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            components: [
              {
                component: 'Linecard0',
                drops: [{ reason: 'no_route', count: 120, rate_per_sec: 4.2 }],
                errors: [{ reason: 'parity_error', count: 2, rate_per_sec: 0.1 }],
                control_plane: [{ reason: 'bgp', count: 90, rate_per_sec: 0.5 }],
                fabric: [],
                resources: [{ resource: 'ipv4_lpm', used: 900, max: 1000, utilization_pct: 90 }],
              },
            ],
            total_drop_rate: 4.2,
            total_error_rate: 0.1,
            max_resource_utilization_pct: 90,
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/forwarding')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            instances: [
              {
                name: 'DEFAULT',
                type: 'DEFAULT_INSTANCE',
                enabled: true,
                route_distinguisher: '65001:100',
                description: 'Main table via 192.0.2.10 and 2001:db8::1',
                aft_state_synced: false,
                ipv4_unicast_entries: 8471,
                ipv6_unicast_entries: 70,
                mpls_entries: 672,
                next_hop_entries: 15,
                next_hop_groups: 10,
                fib_anomalies: 2,
              },
              {
                name: 'CUST-A',
                type: 'L3VRF',
                enabled: true,
                route_distinguisher: '192.0.2.10:1586',
                description: null,
                aft_state_synced: null,
                ipv4_unicast_entries: null,
                ipv6_unicast_entries: null,
                mpls_entries: null,
                next_hop_entries: null,
              },
            ],
            vrf_count: 2,
            total_ipv4_entries: 8471,
            total_ipv6_entries: 70,
            total_mpls_entries: 672,
            total_next_hops: 15,
            all_synced: false,
            fib_anomalies: 2,
            telemetry_state: 'LIVE',
          },
        ])
      }
      return Response.json([])
    })

    const client = createNetstatexClient('http://nsx:8090')
    const qos = await client.qos()
    expect(qos['ams1-lf1']?.totalDroppedPps).toBe(3.5)
    expect(qos['ams1-lf1']?.queuesTotal).toBe(896)
    expect(qos['ams1-lf1']?.pfcWatchdogDetectedCount).toBe(1)
    expect(qos['ams1-lf1']?.queues[0]?.ecnMarkedPkts).toBe(5)

    const pipe = await client.pipeline()
    expect(pipe['ams1-lf1']?.maxResourceUtilizationPct).toBe(90)
    expect(pipe['ams1-lf1']?.components[0]?.errors[0]?.count).toBe(2)

    const fwd = await client.forwarding()
    expect(fwd['ams1-lf1']?.vrfCount).toBe(2)
    expect(fwd['ams1-lf1']?.allSynced).toBe(false)
    expect(fwd['ams1-lf1']?.fibAnomalies).toBe(2)
    expect(fwd['ams1-lf1']?.instances[0]?.routeDistinguisher).toBe('65001:100')
    expect(JSON.stringify(fwd)).not.toContain('192.0.2.10')
    expect(JSON.stringify(fwd)).not.toContain('2001:db8::1')
    expect(fwd['ams1-lf1']?.instances[1]?.routeDistinguisher).toBe('<redacted-addr>')
    expect(fwd['ams1-lf1']?.instances[1]?.ipv4UnicastEntries).toBeNull()

    // Graceful 404 degradation on older collectors
    return404 = true
    expect(await client.qos()).toEqual({})
    expect(await client.pipeline()).toEqual({})
    expect(await client.forwarding()).toEqual({})
  })

  test('test_siteDevicesAndFleetAlarmsRoutes_attachDataPlaneAndRaiseAlarms', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/devices')) {
        return Response.json([{ name: 'ams1-lf1', platform: 'arista-eos', telemetry: { qos: { state: 'LIVE' } }, facts: null }])
      }
      if (url.endsWith('/api/v1/qos?drops_only=true')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            queues: [{ interface: 'Ethernet1', queue: 'UC0', transmit_pkts: 100, dropped_pkts: 10, dropped_octets: 1000, dropped_pps: 5, dropped_bps: 4000 }],
            pfc: [],
            total_dropped_pkts: 10,
            total_dropped_pps: 5,
            queues_total: 64,
            queues_with_drops: 1,
            interfaces_with_drops: 1,
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/forwarding')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            instances: [{ name: 'VRF1', enabled: true, route_distinguisher: '198.51.100.9:100', aft_state_synced: false, ipv4_unicast_entries: null, ipv6_unicast_entries: null, mpls_entries: null, next_hop_entries: null }],
            vrf_count: 1,
            total_ipv4_entries: null,
            total_ipv6_entries: null,
            total_mpls_entries: null,
            total_next_hops: null,
            all_synced: false,
            fib_anomalies: 3,
            telemetry_state: 'LIVE',
          },
        ])
      }
      return new Response('not found', { status: 404 })
    })

    const app = buildApp({ netbox: makeFakeNetbox(), netstatex: createNetstatexClient('http://nsx:8090') })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const devRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })
    expect(devRes.statusCode).toBe(200)
    expect(devRes.body).not.toContain('198.51.100.9')
    expect(devRes.body).toContain('<redacted-addr>')
    const devBody = devRes.json() as { devices: Record<string, { qos?: { totalDroppedPps: number | null }; forwarding?: { fibAnomalies: number | null }; pipeline?: unknown }> }
    expect(devBody.devices['ams1-lf1']?.qos?.totalDroppedPps).toBe(5)
    expect(devBody.devices['ams1-lf1']?.forwarding?.fibAnomalies).toBe(3)
    expect(devBody.devices['ams1-lf1']?.pipeline).toBeUndefined()

    const alarmRes = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(alarmRes.statusCode).toBe(200)
    const alarmBody = alarmRes.json() as FleetDeviceAlarmsResponse
    expect(alarmBody.alarms).toHaveLength(1)
    expect(alarmBody.alarms[0]?.severity).toBe('crit')
    expect(alarmBody.alarms[0]?.reasons).toEqual(
      expect.arrayContaining([expect.stringMatching(/FIB\/AFT out of sync/i), expect.stringMatching(/3 FIB anomalies/i), expect.stringMatching(/QoS drops/i)]),
    )

    await app.close()
  })

  test('test_buildSiteFabricIndex_bgpPrefixesReceived_propagatedAndNullSafe', () => {
    const bgp = (prefixesReceived: number | null) => ({
      established: 1, total: 1, down: 0, evpnEstablished: 0, evpnTotal: 0, prefixesReceived, stale: false, vrfs: [],
    })
    const index = buildSiteFabricIndex({
      site: 'dc1',
      siteDeviceNames: ['blf-11', 'sp-1'],
      now: '2026-12-08T12:00:00Z',
      bgpByDevice: { 'blf-11': bgp(148623), 'sp-1': bgp(null) },
      evpnByDevice: {},
      vxlanByDevice: {},
      ospfByDevice: {},
    } as Parameters<typeof buildSiteFabricIndex>[0])
    expect(index.devices['blf-11']?.bgp?.prefixesReceived).toBe(148623)
    expect(index.devices['sp-1']?.bgp?.prefixesReceived).toBeNull()
  })

  test('test_buildSiteFabricIndex_dedupesVrfsVnisEsisDevicesAndExcludesStaleFaults', () => {
    const index = buildSiteFabricIndex({
      site: 'ams1',
      siteDeviceNames: ['ams1-bl1', 'ams1-lf1', 'ams1-lf2'],
      now: '2026-12-08T12:00:00Z',
      bgpByDevice: {
        'ams1-lf1': {
          established: 4,
          total: 4,
          down: 0,
          evpnEstablished: 2,
          evpnTotal: 2,
          prefixesReceived: 200,
          stale: false,
          vrfs: [
            { networkInstance: 'VRF_BETA', established: 1, total: 1, down: 0, prefixesReceived: 10, prefixesInstalled: 10, evpnEstablished: 0, evpnTotal: 0 },
            { networkInstance: 'default', established: 3, total: 3, down: 0, prefixesReceived: 190, prefixesInstalled: 190, evpnEstablished: 2, evpnTotal: 2 },
          ],
        },
        'ams1-bl1': {
          established: 3,
          total: 4,
          down: 1,
          evpnEstablished: 2,
          evpnTotal: 2,
          prefixesReceived: 150,
          stale: false,
          vrfs: [
            { networkInstance: 'VRF_ALPHA', established: 0, total: 1, down: 1, prefixesReceived: 0, prefixesInstalled: 0, evpnEstablished: 0, evpnTotal: 0 },
            { networkInstance: 'default', established: 3, total: 3, down: 0, prefixesReceived: 150, prefixesInstalled: 150, evpnEstablished: 2, evpnTotal: 2 },
          ],
        },
        // Stale BGP down must NOT be added to bgpDownDevices; non-site device must be excluded
        'ams1-lf2': {
          established: 1,
          total: 2,
          down: 1,
          evpnEstablished: 1,
          evpnTotal: 2,
          prefixesReceived: 50,
          stale: true,
          vrfs: [{ networkInstance: 'VRF_ALPHA', established: 1, total: 2, down: 1, prefixesReceived: 50, prefixesInstalled: 50, evpnEstablished: 0, evpnTotal: 0 }],
        },
        'other-site-dev': {
          established: 1,
          total: 1,
          down: 0,
          evpnEstablished: 0,
          evpnTotal: 0,
          prefixesReceived: 1,
          stale: false,
          vrfs: [{ networkInstance: 'VRF_FOREIGN', established: 1, total: 1, down: 0, prefixesReceived: 1, prefixesInstalled: 1, evpnEstablished: 0, evpnTotal: 0 }],
        },
      },
      evpnByDevice: {
        'ams1-bl1': {
          eviCount: 4,
          l2VniCount: 3,
          l3VniCount: 1,
          macCount: 200,
          type2Routes: 400,
          type3Routes: 12,
          type5Routes: 30,
          esiCount: 1,
          esiDownCount: 1,
          stale: false,
          esis: [
            { esi: '00:11:22:33:44:55:66:77:88:99', interface: 'Port-Channel10', operState: 'DOWN', designatedForwarder: false, redundancyMode: 'ALL_ACTIVE' },
          ],
        },
        'ams1-lf1': {
          eviCount: 3,
          l2VniCount: 3,
          l3VniCount: 0,
          macCount: 100,
          type2Routes: 200,
          type3Routes: 8,
          type5Routes: null,
          esiCount: 1,
          esiDownCount: 0,
          stale: false,
          esis: [
            { esi: '00:11:22:33:44:55:66:77:88:99', interface: 'Port-Channel10', operState: 'UP', designatedForwarder: true, redundancyMode: 'ALL_ACTIVE' },
          ],
        },
        'ams1-lf2': {
          eviCount: 1,
          l2VniCount: 1,
          l3VniCount: 0,
          macCount: null,
          type2Routes: null,
          type3Routes: null,
          type5Routes: null,
          esiCount: 1,
          esiDownCount: 1,
          stale: true,
          esis: [
            { esi: '00:11:22:33:44:55:66:77:88:99', interface: 'Port-Channel11', operState: 'DOWN', designatedForwarder: false, redundancyMode: 'ALL_ACTIVE' },
          ],
        },
      },
      vxlanByDevice: {
        'ams1-bl1': {
          interface: 'Vxlan1',
          operState: 'UP',
          sourceInterface: 'Loopback1',
          udpPort: 4789,
          l2VniCount: 1,
          l3VniCount: 1,
          vniDownCount: 1,
          remoteVtepCount: 4,
          dropPkts: null,
          stale: false,
          vnis: [
            { vni: 50001, type: 'l3', vlan: null, vrf: 'VRF_ALPHA', operState: 'UP', floodVtepCount: 4 },
            { vni: 10100, type: 'l2', vlan: '100', vrf: null, operState: 'DOWN', floodVtepCount: 4 },
          ],
        },
        'ams1-lf1': {
          interface: 'Vxlan1',
          operState: 'UP',
          sourceInterface: 'Loopback1',
          udpPort: 4789,
          l2VniCount: 1,
          l3VniCount: 1,
          vniDownCount: 0,
          remoteVtepCount: 4,
          dropPkts: null,
          stale: false,
          vnis: [
            { vni: 50001, type: 'l2', vlan: null, vrf: 'VRF_ALPHA', operState: 'UP', floodVtepCount: 4 },
            { vni: 10100, type: 'l2', vlan: '100', vrf: null, operState: 'UP', floodVtepCount: 4 },
          ],
        },
        'ams1-lf2': {
          interface: 'Vxlan1',
          operState: 'DOWN',
          sourceInterface: 'Loopback1',
          udpPort: 4789,
          l2VniCount: 1,
          l3VniCount: 0,
          vniDownCount: 1,
          remoteVtepCount: 1,
          dropPkts: null,
          stale: true,
          vnis: [{ vni: 10100, type: 'l2', vlan: '100', vrf: null, operState: 'DOWN', floodVtepCount: 1 }],
        },
      },
      ospfFacts: [
        { layer: 'ospf', device: 'ams1-bl1', iface: 'Ethernet49/1', remote: 'ams1-sp1', remoteIface: 'Ethernet1/1', up: true, label: 'area 0 FULL' },
        { layer: 'ospf', device: 'ams1-bl1', iface: 'Ethernet50/1', remote: 'ams1-sp2', remoteIface: 'Ethernet1/1', up: false, down: true, label: 'area 0 INIT' },
        { layer: 'ospf', device: 'other-site-dev', iface: 'Ethernet1', remote: null, remoteIface: null, up: true, label: 'area 0 FULL' },
      ],
    })

    expect(index.site).toBe('ams1')
    expect(index.updatedAt).toBe('2026-12-08T12:00:00Z')
    // default first, then alpha; VRF_FOREIGN excluded
    expect(index.vrfs).toEqual([
      { name: 'default', l3Vni: null, devices: ['ams1-bl1', 'ams1-lf1'], bgpDownDevices: [] },
      { name: 'VRF_ALPHA', l3Vni: 50001, devices: ['ams1-bl1', 'ams1-lf2'], bgpDownDevices: ['ams1-bl1'] },
      { name: 'VRF_BETA', l3Vni: null, devices: ['ams1-lf1'], bgpDownDevices: [] },
    ])
    // VNIs sorted ascending; 'l3' wins on 50001; stale down on lf2 excluded from downDevices
    expect(index.vnis).toEqual([
      {
        vni: 10100,
        type: 'l2',
        vlan: '100',
        vrf: null,
        devices: ['ams1-bl1', 'ams1-lf1', 'ams1-lf2'],
        downDevices: ['ams1-bl1'],
      },
      {
        vni: 50001,
        type: 'l3',
        vlan: null,
        vrf: 'VRF_ALPHA',
        devices: ['ams1-bl1', 'ams1-lf1'],
        downDevices: [],
      },
    ])
    // ESIs sorted; stale lf2 excluded from downCount (only bl1 is non-stale down -> downCount: 1)
    expect(index.esis).toEqual([
      {
        esi: '00:11:22:33:44:55:66:77:88:99',
        members: [
          { device: 'ams1-bl1', interface: 'Port-Channel10', operState: 'DOWN', designatedForwarder: false },
          { device: 'ams1-lf1', interface: 'Port-Channel10', operState: 'UP', designatedForwarder: true },
          { device: 'ams1-lf2', interface: 'Port-Channel11', operState: 'DOWN', designatedForwarder: false },
        ],
        downCount: 1,
      },
    ])
    expect(index.devices['ams1-bl1']?.ospf).toEqual({ up: 1, total: 2, down: 1, stale: false })
    expect(index.devices['other-site-dev']).toBeUndefined()
  })

  test('test_buildSiteFabricIndex_foldsMixedCaseVrfsAndIgnoresStaleOspfInMixedLiveDevice', () => {
    const index = buildSiteFabricIndex({
      site: 'ams1',
      siteDeviceNames: ['ams1-lf1', 'ams1-lf2'],
      now: '2026-12-08T12:00:00Z',
      bgpByDevice: {
        'ams1-lf1': {
          established: 2,
          total: 2,
          down: 0,
          evpnEstablished: 1,
          evpnTotal: 1,
          prefixesReceived: 100,
          stale: false,
          vrfs: [
            { networkInstance: 'DEFAULT', established: 1, total: 1, down: 0, prefixesReceived: 80, prefixesInstalled: 80, evpnEstablished: 1, evpnTotal: 1 },
            { networkInstance: 'Vrf_Alpha', established: 1, total: 1, down: 0, prefixesReceived: 20, prefixesInstalled: 20, evpnEstablished: 0, evpnTotal: 0 },
          ],
        },
        'ams1-lf2': {
          established: 1,
          total: 1,
          down: 0,
          evpnEstablished: 1,
          evpnTotal: 1,
          prefixesReceived: 50,
          stale: false,
          vrfs: [
            { networkInstance: 'default', established: 1, total: 1, down: 0, prefixesReceived: 50, prefixesInstalled: 50, evpnEstablished: 1, evpnTotal: 1 },
          ],
        },
      },
      vxlanByDevice: {
        'ams1-lf2': {
          interface: 'Vxlan1',
          operState: 'UP',
          sourceInterface: 'Loopback1',
          udpPort: 4789,
          l2VniCount: 0,
          l3VniCount: 1,
          vniDownCount: 0,
          remoteVtepCount: 2,
          dropPkts: null,
          stale: false,
          vnis: [{ vni: 50001, type: 'l3', vlan: null, vrf: 'VRF_ALPHA', operState: 'UP', floodVtepCount: 2 }],
        },
      },
      ospfFacts: [
        { layer: 'ospf', device: 'ams1-lf1', iface: 'Ethernet49/1', remote: 'ams1-sp1', remoteIface: 'Ethernet1/1', up: true, label: 'area 0 FULL' },
        { layer: 'ospf', device: 'ams1-lf1', iface: 'Ethernet50/1', remote: 'ams1-sp2', remoteIface: 'Ethernet1/1', up: false, down: true, stale: true, label: 'area 0 INIT stale' },
      ],
    })

    expect(index.vrfs).toEqual([
      { name: 'default', l3Vni: null, devices: ['ams1-lf1', 'ams1-lf2'], bgpDownDevices: [] },
      { name: 'Vrf_Alpha', l3Vni: 50001, devices: ['ams1-lf1', 'ams1-lf2'], bgpDownDevices: [] },
    ])
    expect(index.devices['ams1-lf1']?.ospf).toEqual({ up: 1, total: 2, down: 0, stale: false })
  })

  test('test_fabricIndexRoute_caches30sReturns404UnknownSiteAndZeroIpLeakageAcrossAllEndpoints', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let evpnCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/devices')) {
        return Response.json([
          {
            name: 'ams1-lf1',
            address: '10.1.3.38:32767',
            platform: 'arista-eos',
            telemetry: { bgp: { state: 'LIVE' }, evpn: { state: 'LIVE' }, vxlan: { state: 'LIVE' } },
            facts: { serial_no: 'SECRET-LF1', model: 'DCS-7050SX3' },
          },
        ])
      }
      if (url.endsWith('/api/v1/bgp/neighbors')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            network_instance: 'default',
            neighbor_address: '192.0.2.10',
            peer_as: 65100,
            local_as: 65001,
            peer_type: 'INTERNAL',
            peer_group: 'EVPN',
            description: 'spine',
            session_state: 'IDLE',
            last_established: null,
            established_transitions: 2,
            afi_safis: {
              IPV4_UNICAST: { received: 50, accepted: 50, installed: 50, sent: 10, active: true },
              L2VPN_EVPN: { received: 0, accepted: 0, installed: 0, sent: 0, active: true },
            },
            telemetry_state: 'LIVE',
            last_update: '2026-12-08T00:00:00Z',
          },
          {
            device: 'ams1-lf1',
            network_instance: 'VRF_TENANT',
            neighbor_address: '2001:db8:1::2',
            peer_as: 65200,
            local_as: 65001,
            peer_type: 'EXTERNAL',
            peer_group: 'CUST',
            description: 'cust',
            session_state: 'ESTABLISHED',
            last_established: '2026-12-08T00:00:00Z',
            established_transitions: 0,
            afi_safis: { IPV6_UNICAST: { received: 20, accepted: 20, installed: 20, sent: 5, active: true } },
            telemetry_state: 'LIVE',
            last_update: '2026-12-08T00:00:00Z',
          },
        ])
      }
      if (url.endsWith('/api/v1/bgp/peer-groups')) return Response.json([])
      if (new URL(url).pathname === '/api/v1/evpn') {
        evpnCalls++
        return Response.json([
          {
            device: 'ams1-lf1',
            telemetry_state: 'LIVE',
            vxlan_enabled: true,
            evi_count: 2,
            l2_vni_count: 1,
            l3_vni_count: 1,
            esi_count: 1,
            esi_down_count: 1,
            mac_count: 120,
            type2_routes: 240,
            type3_routes: 10,
            type5_routes: 40,
            instances: [
              {
                name: 'EVI-100',
                vni: 10100,
                vlan: 100,
                vrf: null,
                route_distinguisher: '10.4.1.1:403',
                import_rts: ['10.4.1.1:100'],
                export_rts: ['10.4.1.1:100'],
                oper_state: 'UP',
              },
            ],
            esis: [
              {
                esi: '00:11:22:33:44:55:66:77:88:99',
                interface: 'Port-Channel10',
                oper_state: 'DOWN',
                designated_forwarder: false,
                redundancy_mode: 'ALL_ACTIVE',
              },
            ],
          },
        ])
      }
      if (new URL(url).pathname === '/api/v1/vxlan') {
        return Response.json([
          {
            device: 'ams1-lf1',
            telemetry_state: 'LIVE',
            interface: 'Vxlan1',
            oper_state: 'DOWN',
            source_interface: 'Loopback1',
            source_vtep: '10.4.2.1',
            udp_port: 4789,
            l2_vni_count: 1,
            l3_vni_count: 1,
            vni_down_count: 1,
            remote_vtep_count: 2,
            remote_vteps: ['10.4.2.2', '2001:db8:2::2'],
            tunnels: [],
            vnis: [
              { vni: 10100, type: 'l2', vlan: '100', vrf: null, oper_state: 'DOWN', flood_vtep_count: 2 },
              { vni: 50001, type: 'l3', vlan: null, vrf: 'VRF_TENANT', oper_state: 'UP', flood_vtep_count: 2 },
            ],
          },
        ])
      }
      if (url.endsWith('/api/v1/forwarding')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            instances: [{ name: 'VRF_TENANT', enabled: true, route_distinguisher: '198.51.100.50:200', aft_state_synced: true }],
            vrf_count: 1,
            total_ipv4_entries: 10,
            total_ipv6_entries: 5,
            total_mpls_entries: null,
            total_next_hops: 2,
            all_synced: true,
            fib_anomalies: 0,
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/ospf/adjacencies')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            network_instance: 'default',
            interface: 'Ethernet49/1',
            area: '0.0.0.0',
            neighbor_router_id: '192.0.2.99',
            remote_address: '198.51.100.99',
            designated_router: '10.1.1.1',
            state: 'FULL',
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.endsWith('/api/v1/links')) {
        return Response.json([
          {
            a: { device: 'ams1-lf1', interface: 'Ethernet49/1', chassis_id: 'aa:bb:cc:dd:ee:01', port_id: 'Ethernet49/1', system_name: 'ams1-lf1' },
            b: { device: null, interface: null, chassis_id: 'aa:bb:cc:dd:ee:02', port_id: 'Ethernet1/1', system_name: 'ams1-sp1' },
            state: 'PRESENT',
            confirmed: false,
          },
        ])
      }
      if (url.endsWith('/api/v1/isis/adjacencies')) return Response.json([])
      if (url.endsWith('/api/v1/isis/topology')) return Response.json({ sources: [], nodes: [], links: [] })
      if (url.includes('/api/v1/events')) {
        return Response.json({
          events: [
            {
              seq: 1,
              timestamp: '2026-12-08T12:00:00Z',
              type: 'vxlan',
              domain: 'vxlan',
              device: 'ams1-lf1',
              interface: 'Vxlan1',
              neighbor_id: '10.4.2.99',
              change: 'appeared 10.4.2.99',
              field: 'vtep_appeared',
              to: '10.4.2.99',
            },
          ],
          oldest: 1,
          newest: 1,
          gap: false,
        })
      }
      if (url.endsWith('/api/v1/health')) {
        return Response.json({ status: 'ok', version: 'v1', devices_total: 1, devices_live: 1, devices_stale: 0, devices_unknown: 0 })
      }
      if (url.endsWith('/metrics')) return new Response('not found', { status: 404 })
      return Response.json([])
    })

    const app = buildApp({ netbox: makeFakeNetbox(), netstatex: createNetstatexClient('http://nsx:8090') })
    // Cold site -> 404 unknown_site
    const coldFabric = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/fabric-index' })
    expect(coldFabric.statusCode).toBe(404)

    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const fabric1 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/fabric-index' })
    expect(fabric1.statusCode).toBe(200)
    const fabricBody = fabric1.json() as SiteFabricIndex
    expect(fabricBody.site).toBe('ams1')
    expect(fabricBody.vrfs.map((v) => v.name)).toEqual(['default', 'VRF_TENANT'])
    expect(fabricBody.vnis.map((v) => v.vni)).toEqual([10100, 50001])
    expect(fabricBody.esis).toHaveLength(1)
    expect(fabricBody.devices['ams1-lf1']?.ospf).toEqual({ up: 1, total: 1, down: 0, stale: false })

    // Cached for 30s
    const callsAfterFirst = evpnCalls
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/fabric-index' })
    expect(evpnCalls).toBe(callsAfterFirst)

    // Zero IPv4 or IPv6 leakage across EVERY browser JSON endpoint
    const endpoints = [
      '/api/telemetry/sites/ams1/devices?view=summary',
      '/api/telemetry/sites/ams1/devices/ams1-lf1',
      '/api/telemetry/sites/ams1/fabric-index',
      '/api/telemetry/alarms',
      '/api/telemetry/topology/sites/ams1',
      '/api/telemetry/events',
      '/api/status',
    ]
    for (const url of endpoints) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode, `expected 200 for ${url}`).toBe(200)
      expect(res.body, `IPv4 leaked in ${url}`).not.toMatch(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)
      expect(res.body, `IPv6 leaked in ${url}`).not.toMatch(/2001:db8/i)
      expect(res.body).not.toContain('SECRET-LF1')
      if (url === '/api/telemetry/alarms') {
        const alarmsBody = res.json() as FleetDeviceAlarmsResponse
        expect(alarmsBody.alarms).toHaveLength(1)
        expect(alarmsBody.alarms[0]?.severity).toBe('crit')
        expect(alarmsBody.alarms[0]?.reasons).toEqual([
          'Vxlan1 DOWN',
          '1 VXLAN VNI down',
          '1 EVPN ESI down',
          '1 BGP session down',
        ])
      }
    }

    await app.close()
  })
})

describe('buildSiteDevicesTelemetry with an owned-name set', () => {
  const detail: SiteDetail = {
    racks: [
      {
        id: 'r1',
        name: 'rack-a',
        uHeight: 42,
        location: null,
        devices: ['sw1', 'sw2'].map((name, i) => ({
          id: `d${i}`,
          name,
          position: 40 - i,
          face: 'front',
          uHeight: 1,
          isFullDepth: true,
          roleName: 'leaf',
          roleColor: '#3b82f6',
          manufacturer: 'v',
          model: 'm',
          platform: 'eos',
          status: 'active',
          primaryIp: null,
          oobIp: null,
          serial: null,
          assetTag: null,
          description: null,
        })),
      },
    ],
    cables: [],
    power: { panels: [], feeds: [] },
  }
  const record = (name: string) => ({ name, platform: 'eos', stale: false, lldpLive: true, facts: null })
  const hardware = { sw1: { components: [] } } as unknown as Parameters<typeof buildSiteDevicesTelemetry>[3]
  const health = {
    alarmsByDevice: { sw1: [{ id: 'a1', severity: 'CRITICAL', text: 'fan failed', resource: 'fan1', timeCreated: null }] },
    ntpByDevice: { sw1: { synchronized: true } },
  } as unknown as Parameters<typeof buildSiteDevicesTelemetry>[4]
  const now = Date.parse('2026-12-06T20:00:00Z')

  test('test_buildSiteDevicesTelemetry_nameNotOwned_deviceTreatedAsUnmonitored', () => {
    const withRec = buildSiteDevicesTelemetry(detail, [record('sw1')], now, hardware, health, new Set())
    const without = buildSiteDevicesTelemetry(detail, [], now, {}, {})
    expect(withRec).toEqual(without)
    expect(withRec).toEqual({ devices: {} })
  })

  test('test_buildSiteDevicesTelemetry_ownedSet_keepsOnlyTheOwnedNames', () => {
    const records = [record('sw1'), record('sw2')]
    const all = buildSiteDevicesTelemetry(detail, records, now, hardware, health)
    const onlySw2 = buildSiteDevicesTelemetry(detail, records, now, hardware, health, new Set(['sw2']))
    expect(Object.keys(all.devices)).toEqual(['sw1', 'sw2'])
    expect(onlySw2).toEqual({ devices: { sw2: all.devices.sw2 } })
  })
})
