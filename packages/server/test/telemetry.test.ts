import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { LinkOpticSummary } from '@net3d/shared'
import type { BgpIfaceSnapshot, RawBgpNeighborDTO } from '../src/bgp'
import {
  createNetstatexClient,
  DATA_AGE_STALE_MS,
  LAST_GOOD_MAX_MS,
  netstatexFromEnv,
  projectDeviceBgp,
  type NetstatexClient,
} from '../src/netstatex'
import type { PrometheusClient } from '../src/prometheus'
import { buildApp } from '../src/app'
import type { NetBoxClient, NetBoxSite, SiteRack } from '../src/netbox'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('port data that arrives late', () => {
  const NOW = Date.parse('2026-12-17T22:24:00Z')
  const at = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString()
  const port = (name: string, secondsAgo: number | null, over: Record<string, unknown> = {}) => ({
    interface: name,
    telemetry_state: 'LIVE',
    oper_state: 'UP',
    capacity_bps: 1e11,
    rx_bps: 3e8,
    tx_bps: 1e9,
    rx_pps: 5e4,
    rx_errors: 7,
    rx_errors_rate: 0.5,
    rx_utilization: 0.003,
    rate_state: 'OK',
    ...(secondsAgo === null ? {} : { device_timestamp: at(secondsAgo), last_update: at(0) }),
    ...over,
  })
  // a port without counters keeps the time of the collector's start, as on ACX routers
  const quiet = (name: string, secondsAgo: number) => port(name, secondsAgo, { rx_bps: null, tx_bps: null, rx_pps: null })
  const down = { oper_state: 'DOWN', rx_bps: 0, tx_bps: 0 }
  const clientFor = (body: unknown[], onWarn?: (msg: string) => void) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body))
    return createNetstatexClient('http://nsx:8090', undefined, onWarn)
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  test('test_interfaceSnapshots_medianSampleOlderThanLimit_marksDeviceStale', async () => {
    const client = clientFor([port('et-0/0/1', 300), port('xe-0/1/3', 301), port('xe-0/1/4', 299), quiet('xe-0/1/7', 2400)])

    const snaps = await client.interfaceSnapshots('tls-edge-2')
    expect(Object.values(snaps).map((s) => s.stale)).toEqual([true, true, true, true])
    expect(snaps['et-0/0/1']).toMatchObject({
      rxBps: null,
      txBps: null,
      rxPps: null,
      rxErrorsRate: null,
      // what stays true whatever the age: the speed, the last known state, the counter itself
      capacityBps: 1e11,
      operState: 'UP',
      rxErrors: 7,
    })

    const ifaces = await client.interfaces('tls-edge-2')
    expect(ifaces['et-0/0/1']).toEqual({ rxBps: null, txBps: null, capacityBps: 1e11, stale: true })
    expect(DATA_AGE_STALE_MS).toBe(60_000)
  })

  test.each([
    ['a healthy router at its slowest', [port('a', 20), port('b', 59), port('c', 5)]],
    ['one odd port among fresh ones', [port('a', 2), port('b', 3), port('c', 900)]],
    ['only ports without counters are old', [port('a', 4), port('b', 6), quiet('c', 2400), quiet('d', 2400), quiet('e', 2400)]],
    ['no device time in the answer', [port('a', null), port('b', null)]],
    ['a device clock that runs ahead', [port('a', -120), port('b', -120)]],
    ['no port with counters at all', [quiet('a', 2400), quiet('b', 2400)]],
    // a Junos port that went down keeps its last sample time
    ['most ports down', [port('a', 3), port('b', 1500, down), port('c', 1500, down), port('d', 1500, down)]],
    ['two ports and one of them old', [port('a', 3), port('b', 1500)]],
  ])('test_interfaceSnapshots_%s_changesNothing', async (_case, body) => {
    const snaps = await clientFor(body).interfaceSnapshots('r1')
    expect(Object.values(snaps).map((s) => s.stale)).toEqual(body.map(() => false))
    expect(snaps.a!.rxBps).toBe(body[0]!.rx_bps)
  })

  test('test_interfaceSnapshots_lateRouterWithDownPorts_isStillCaught', async () => {
    const snaps = await clientFor([port('a', 300), port('b', 310), port('c', 1500, down)]).interfaceSnapshots('r1')
    expect(Object.values(snaps).map((s) => s.stale)).toEqual([true, true, true])
  })

  test('test_interfaceSnapshots_noOperStateInTheAnswer_stillJudgesByAge', async () => {
    const bare = { oper_state: undefined }
    const snaps = await clientFor([port('a', 300, bare), port('b', 300, bare)]).interfaceSnapshots('r1')
    expect(snaps.a!.stale).toBe(true)
  })

  test('test_interfaceSnapshots_portsTheCollectorAlreadyMarked_keepTheirState', async () => {
    const snaps = await clientFor([
      port('a', 300),
      port('b', 300),
      port('c', 300, { telemetry_state: 'UNKNOWN', rx_bps: null, tx_bps: null }),
    ]).interfaceSnapshots('r1')
    expect(snaps.c!.stale).toBe(false)
  })

  test('test_interfaces_laggingDevice_isLoggedOncePerHour', async () => {
    const warn = vi.fn()
    const client = clientFor([port('a', 300), port('b', 300)], warn)
    await client.interfaces('tls-edge-2')
    await client.interfaceSnapshots('tls-edge-2')
    await client.interfaces('ory-edge-1')
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      'netstatex: port data of tls-edge-2 is 300 s old, shown as stale',
      'netstatex: port data of ory-edge-1 is 300 s old, shown as stale',
    ])

    vi.setSystemTime(NOW + 3_600_000)
    await client.interfaces('tls-edge-2')
    expect(warn).toHaveBeenCalledTimes(3)
  })
})

describe('reused collector answers have an age limit', () => {
  const ADJ = {
    device: 'r1', interface: 'et-0/0/1.0', level: 2, system_id: '0000.0000.0002', state: 'UP',
    neighbor_hostname: null, telemetry_state: 'LIVE',
  }
  const LINK = {
    a: { device: 'r1', interface: 'et-0/0/1', chassis_id: null, port_id: null, system_name: null },
    b: { device: 'r2', interface: 'et-0/0/2', chassis_id: null, port_id: null, system_name: null },
    state: 'PRESENT', confirmed: true,
  }
  const BODIES: Record<string, unknown> = {
    '/links': [LINK],
    '/isis/adjacencies': [ADJ],
    '/isis/topology': { sources: [], nodes: [], links: [] },
    '/ospf/adjacencies': [],
    '/bgp/neighbors': [{ device: 'r1', session_state: 'ESTABLISHED', telemetry_state: 'LIVE' }],
    '/bgp/peer-groups': [],
  }
  /** A collector whose `broken` endpoints answer 500, each answer taking `delayMs`. */
  function collector(delayMs = 0) {
    const broken = new Set<string>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url).split('/api/v1')[1]!
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
      return broken.has(path) ? Response.json({}, { status: 500 }) : Response.json(BODIES[path])
    })
    return { client: createNetstatexClient('http://nsx'), broken }
  }
  const layers = (t: { facts: { layer: string }[] }) => [...new Set(t.facts.map((f) => f.layer))].sort()

  test('test_bgp_neighborsFailPastLimit_rejects', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { client, broken } = collector()
    await client.bgp()
    broken.add('/bgp/neighbors')
    vi.setSystemTime(Date.now() + LAST_GOOD_MAX_MS)
    expect((await client.bgp()).neighbors).toHaveLength(1)
    vi.setSystemTime(Date.now() + 1)
    await expect(client.bgp()).rejects.toThrow('/bgp/neighbors')
  })

  test('test_topology_isisEndpointFailsPastLimit_namesFailedPart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { client, broken } = collector()
    expect(await client.topology()).toMatchObject({ failedParts: [] })
    broken.add('/isis/adjacencies')
    const within = await client.topology()
    expect([layers(within), within.failedParts]).toEqual([['isis', 'physical'], []])
    vi.setSystemTime(Date.now() + LAST_GOOD_MAX_MS + 1)
    const past = await client.topology()
    expect([layers(past), past.failedParts]).toEqual([['physical'], ['isis']])
  })

  test('test_topology_reusedAnswer_isNamedAsReused', async () => {
    const { client, broken } = collector()
    expect(await client.topology()).toMatchObject({ reusedParts: [] })
    broken.add('/isis/adjacencies')
    expect(await client.topology()).toMatchObject({ failedParts: [], reusedParts: ['isis'] })
  })

  test('test_topology_eachEndpointFailsWithoutPriorAnswer_isNamed', async () => {
    const { client, broken } = collector()
    for (const path of ['/links', '/isis/topology', '/ospf/adjacencies']) broken.add(path)
    expect((await client.topology()).failedParts).toEqual(['links', 'lsdb', 'ospf'])
  })

  test('test_topology_endpointSlowButAnswers_keepsDataAndNoFailedPart', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { client } = collector(4_000)
    for (let i = 0; i < 3; i++) {
      const pending = client.topology()
      await vi.advanceTimersByTimeAsync(4_000)
      const topo = await pending
      expect([layers(topo), topo.failedParts]).toEqual([['isis', 'physical'], []])
      vi.setSystemTime(Date.now() + LAST_GOOD_MAX_MS)
    }
  })
})

describe('createNetstatexClient', () => {
  test('test_createNetstatexClient_deviceNames_sends_bearer_and_returns_names', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json([{ name: 'r1', address: '192.0.2.10:32767', platform: 'juniper-junos' }]))

    const client = createNetstatexClient('http://nsx:8090/', 'tok')
    const names = await client.deviceNames()

    expect(names).toEqual(['r1'])
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://nsx:8090/api/v1/devices',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok' }) }),
    )
    expect(timeoutSpy).toHaveBeenCalledWith(1_500)
  })

  test('test_createNetstatexClient_without_token_sends_no_authorization', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))

    const client = createNetstatexClient('http://nsx:8090')
    await client.deviceNames()

    const [, init] = fetchSpy.mock.calls[0]!
    expect(init?.headers).not.toHaveProperty('Authorization')
  })

  test('test_createNetstatexClient_interfaces_projects_rates_only', async () => {
    const body = [
      {
        interface: 'et-0/0/0',
        telemetry_state: 'LIVE',
        capacity_bps: 1e11,
        rx_bps: 1e9,
        tx_bps: 2e9,
        rx_octets: 123,
        description: 'to-r2',
        rx_utilization: 0.01,
        rate_state: 'ACTIVE',
      },
      {
        interface: 'et-0/0/1',
        telemetry_state: 'STALE',
        capacity_bps: null,
        rx_bps: null,
        tx_bps: null,
        rx_octets: 456,
        description: 'to-r3',
        rx_utilization: null,
        rate_state: 'INITIALIZING',
      },
    ]
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body))

    const client = createNetstatexClient('http://nsx:8090')
    const result = await client.interfaces('r 1')

    expect(fetchSpy).toHaveBeenCalledWith('http://nsx:8090/api/v1/devices/r%201/interfaces', expect.anything())
    expect(result).toEqual({
      'et-0/0/0': { rxBps: 1e9, txBps: 2e9, capacityBps: 1e11, stale: false },
      'et-0/0/1': { rxBps: null, txBps: null, capacityBps: null, stale: true },
    })
  })

  test('test_createNetstatexClient_http_error_rejects', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 500 }))
    const client = createNetstatexClient('http://nsx:8090')
    await expect(client.deviceNames()).rejects.toThrow()
    await expect(client.interfaces('r1')).rejects.toThrow()
  })

  test('test_createNetstatexClient_http_error_rejects_404', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 404 }))
    const client = createNetstatexClient('http://nsx:8090')
    await expect(client.deviceNames()).rejects.toThrow()
    await expect(client.interfaces('r1')).rejects.toThrow()
  })

  test('test_createNetstatexClient_descriptions_projects_non_empty_text', async () => {
    const body = [
      { interface: 'Ethernet1', description: ' srv-01_ETH0 ' },
      { interface: 'Ethernet2', description: null },
      { interface: 'Ethernet3' },
      { interface: 'Ethernet4', description: '  ' },
    ]
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body))

    const client = createNetstatexClient('http://nsx:8090')
    const result = await client.descriptions('leaf 1')

    expect(fetchSpy).toHaveBeenCalledWith('http://nsx:8090/api/v1/devices/leaf%201/interfaces', expect.anything())
    expect(result).toEqual({ Ethernet1: 'srv-01_ETH0' })
  })

  test('test_createNetstatexClient_descriptionsSnapshot_distinguishes_supported_null_from_omitted', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json([{ interface: 'Ethernet1', description: null }]))
      .mockResolvedValueOnce(Response.json([{ interface: 'Ethernet1' }]))

    const client = createNetstatexClient('http://nsx:8090')
    await expect(client.descriptionsSnapshot!('leaf-empty')).resolves.toEqual({ supported: true, interfaces: {} })
    await expect(client.descriptionsSnapshot!('leaf-old-collector')).resolves.toEqual({
      supported: false,
      interfaces: {},
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  test('test_createNetstatexClient_lldp_groups_present_neighbors_by_device_and_interface', async () => {
    const body = [
      {
        device: 'lf611',
        local_interface: 'Ethernet49/1',
        remote_system_name: 'sp1.dc1',
        remote_chassis_id: '00:1c:73:00:00:01',
        remote_port_id: 'Ethernet3/1',
        remote_port_id_type: 'INTERFACE_NAME',
        remote_port_description: 'to-lf611',
        neighbor_state: 'PRESENT',
      },
      {
        device: 'ory-edge-1',
        local_interface: 'et-0/0/1',
        remote_system_name: 'ory-edge-2',
        remote_chassis_id: '2c:6b:f5:00:00:02',
        remote_port_id: '523',
        remote_port_id_type: 'LOCAL',
        remote_port_description: 'et-0/0/2',
        neighbor_state: 'PRESENT',
      },
      {
        device: 'lf611',
        local_interface: 'Ethernet50/1',
        remote_system_name: 'gone',
        remote_chassis_id: '00:1c:73:00:00:03',
        remote_port_id: 'Ethernet9',
        remote_port_id_type: 'INTERFACE_NAME',
        neighbor_state: 'REMOVED',
      },
      {
        device: 'lf612',
        local_interface: 'Ethernet1',
        remote_system_name: null,
        remote_chassis_id: '00:1c:73:aa:bb:cc',
        remote_port_id: 'Ethernet1',
        remote_port_id_type: 'INTERFACE_NAME',
        neighbor_state: 'PRESENT',
      },
    ]
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body))

    const result = await createNetstatexClient('http://nsx:8090').lldp()

    expect(fetchSpy).toHaveBeenCalledWith('http://nsx:8090/api/v1/lldp', expect.anything())
    expect(result).toEqual({
      lf611: { 'Ethernet49/1': [{ hostname: 'sp1.dc1', port: 'Ethernet3/1' }] },
      'ory-edge-1': { 'et-0/0/1': [{ hostname: 'ory-edge-2', port: '523' }] },
      lf612: { Ethernet1: [{ hostname: '00:1c:73:aa:bb:cc', port: 'Ethernet1' }] },
    })
  })

  // NAPALM reports the raw port id for all 4 types on EOS, Junos and IOS-XR, never the description
  test('test_createNetstatexClient_lldp_port_is_raw_port_id_for_every_type_like_napalm', async () => {
    const row = (local_interface: string, remote_port_id: string, remote_port_id_type: string, remote_port_description: string) => ({
      device: 'lf401', local_interface, remote_system_name: 'srv1', remote_chassis_id: '00:00:5e:00:53:a1',
      remote_port_id, remote_port_id_type, remote_port_description, neighbor_state: 'PRESENT',
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([
        row('Ethernet9', '00:00:5e:00:53:a1', 'MAC_ADDRESS', 'port 100 on dvSwitch dvs_dc1 (cswitch)'),
        row('Ethernet10', 'Te1/2', 'INTERFACE_ALIAS', 'rtr-pe-yul03 #te0/0/0/22'),
        row('Ethernet11', '552', 'LOCAL', 'ge-7/0/12'),
        row('Ethernet12', '', 'MAC_ADDRESS', 'NIC 1/10/25Gb 20'),
      ]),
    )

    const ports = Object.values((await createNetstatexClient('http://nsx:8090').lldp()).lf401!).map((ns) => ns[0]!.port)

    expect(ports).toEqual(['00:00:5e:00:53:a1', 'Te1/2', '552', ''])
  })

  test('test_createNetstatexClient_lldp_404_returns_empty', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 404 }))
    await expect(createNetstatexClient('http://nsx:8090').lldp()).resolves.toEqual({})
  })

  test('test_createNetstatexClient_lldp_uses_5s_timeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))
    await createNetstatexClient('http://nsx:8090').lldp()
    expect(timeoutSpy).toHaveBeenCalledWith(5_000)
  })

  test('test_createNetstatexClient_devices_reports_lldpLive_from_lldp_domain', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([
        { name: 'lf1', telemetry: { lldp: { state: 'LIVE' }, interfaces: { state: 'LIVE' } } },
        { name: 'lf2', telemetry: { lldp: { state: 'STALE' }, interfaces: { state: 'LIVE' } } },
      ]),
    )
    const devices = await createNetstatexClient('http://nsx:8090').devices()
    expect(devices.map((d) => [d.name, d.lldpLive])).toEqual([
      ['lf1', true],
      ['lf2', false],
    ])
  })

  test('test_netstatexDevices_addressFromCollector_becomesMgmtHost', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([
        { name: 'sw1', platform: 'eos', address: '192.0.2.10:6030', telemetry: {} },
        { name: 'sw2', platform: 'eos', telemetry: {} },
      ]),
    )
    const devices = await createNetstatexClient('http://nsx:8090').devices()
    expect(devices[0]!.mgmtHost).toBe('192.0.2.10')
    expect(devices[1]!.mgmtHost).toBeNull()
  })

  test('test_netstatexDevices_mgmtHost_neverSerialisesWithTheRecord', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([{ name: 'sw1', platform: 'eos', address: '192.0.2.10:6030', telemetry: {} }]),
    )
    const [device] = await createNetstatexClient('http://nsx:8090').devices()
    // readable on the server, but invisible to JSON, spread and key listing: it cannot leak by accident
    expect(JSON.stringify(device)).not.toContain('192.0.2.10')
    expect({ ...device }).not.toHaveProperty('mgmtHost')
    expect(Object.keys(device!)).not.toContain('mgmtHost')
  })

  test('test_createNetstatexClient_extendedFactsHardwareInterfacesBfd_projectsNewFields', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/devices')) {
        return Response.json([
          {
            name: 'bl631',
            platform: 'arista-eos',
            address: '192.0.2.10:6030',
            telemetry: { system: { state: 'LIVE' } },
            facts: {
              hostname: 'bl631.lab',
              software_version: '4.34.5M',
              boot_time: '2026-11-01T12:00:00Z',
              last_config_change: '2026-12-01T08:00:00Z',
              clock_skew_seconds: -0.012,
              vendor: 'Arista Networks',
              model: 'DCS-7050SX3',
              serial_no: 'SN-CHASSIS-1',
              hardware_version: '12.01',
              description: '48x25G leaf',
              last_reboot_reason: 'REBOOT_USER_INITIATED',
              last_reboot_time: '2026-11-01T12:00:00Z',
            },
          },
        ])
      }
      if (u.endsWith('/hardware')) {
        return Response.json([
          {
            device: 'rtr-pe-bru02',
            total_power_w: 220,
            power_capacity_w: 1100,
            max_temp_c: 44.5,
            temp_alarm_count: 0,
            psu_fault_count: 0,
            fan_fault_count: 0,
            psus: [
              {
                name: '0/PM0',
                oper_status: 'ACTIVE',
                capacity_w: 1100,
                input_power_w: 220,
                output_power_w: 200,
                input_voltage_v: 230,
                output_voltage_v: 12,
                input_current_a: 0.96,
                output_current_a: 16.6,
                fault: false,
              },
            ],
            fans: [],
            temp_sensors: [],
            modules: [
              {
                name: '0/RP0/CPU0',
                type: 'CONTROLLER_CARD',
                oper_status: 'ACTIVE',
                firmware_version: '25.2.2',
                memory_available_bytes: 34_359_738_368,
                memory_utilized_bytes: 8_589_934_592,
                redundant_role: 'PRIMARY',
                switchover_ready: true,
                equipment_mismatch: false,
                last_switchover_time: '2026-11-20T04:00:00Z',
                last_switchover_reason: 'USER_INITIATED',
              },
              {
                name: '0/0/CPU0',
                type: 'LINECARD',
                oper_status: 'FAILED',
                equipment_mismatch: true,
                switchover_ready: false,
              },
            ],
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (u.endsWith('/interfaces')) {
        return Response.json([
          {
            interface: 'Ethernet1',
            telemetry_state: 'LIVE',
            capacity_bps: 100_000_000_000,
            rx_bps: 4_000_000_000,
            tx_bps: 2_000_000_000,
            rx_pps: 1_085,
            tx_pps: 2_030,
            rx_fcs_errors: 12,
            rx_fcs_errors_rate: 1.5,
            rx_pause_packets: 40,
            tx_pause_packets: 10,
            rx_pause_pps: 3.2,
            tx_pause_pps: 0.5,
            rx_unicast_pps: 1_000,
            tx_unicast_pps: 2_000,
            rx_multicast_pps: 50,
            tx_multicast_pps: 25,
            rx_broadcast_pps: 10,
            tx_broadcast_pps: 5,
            aggregate_id: 'Port-Channel11',
            lacp: {
              bundle: 'Port-Channel11',
              sync_state: 'IN_SYNC',
              activity: 'ACTIVE',
              collecting: true,
              distributing: true,
              lacp_errors: 2,
              lacp_rx_errors: 1,
              lacp_tx_errors: 1,
              actor_sync_transitions: 3,
              partner_sync_transitions: 4,
              selected: true,
              timeout: 'SHORT',
            },
          },
          {
            interface: 'Ethernet2',
            telemetry_state: 'LIVE',
            capacity_bps: 25_000_000_000,
            rx_bps: 1_000,
            tx_bps: 2_000,
            rx_fcs_errors_rate: 0,
            rx_pause_pps: null,
            tx_pause_pps: 0,
          },
        ])
      }
      if (u.endsWith('/optics')) {
        return Response.json([
          {
            device: 'bl631',
            interface: 'Ethernet1',
            present: true,
            form_factor: 'QSFP28',
            vendor_part: 'QSFP-100G-LR4',
            serial_no: 'SECRET-OPTIC-SN',
            ethernet_pmd: 'ETH_100GBASE_LR4',
            temperature_c: 34.5,
            supply_voltage_v: 3.31,
            fec_mode: 'FEC_RS',
            fec_status: 'FEC_STATUS_LOCKED',
            fec_corrected_bits: 128,
            fec_uncorrectable_blocks: 0,
            fault_condition: false,
            channels: [
              {
                index: 0,
                rx_power_dbm: -1.25,
                tx_power_dbm: 0.5,
                rx_los: false,
                tx_fault: false,
                rx_cdr_lol: true,
              },
            ],
          },
        ])
      }
      if (u.endsWith('/bfd/sessions')) {
        return Response.json([
          {
            device: 'bl631',
            interface: 'Ethernet1',
            local_discriminator: '4097',
            session_state: 'UP',
            local_diagnostic_code: 'NO_DIAGNOSTIC',
            local_address: '198.51.100.1',
            remote_address: '198.51.100.2',
            failure_transitions: 0,
            last_failure_time: null,
            subscribed_protocols: ['BGP'],
            desired_min_tx_interval: 100_000,
            remote_min_rx_interval: null,
            detection_multiplier: 3,
            telemetry_state: 'LIVE',
          },
          {
            device: 'bl631',
            interface: 'Ethernet1',
            local_discriminator: '4098',
            session_state: 'DOWN',
            local_diagnostic_code: 'PATH_DOWN',
            local_address: '2001:db8::1',
            remote_address: '2001:db8::2',
            failure_transitions: 2,
            last_failure_time: '2026-12-01T12:00:00Z',
            subscribed_protocols: ['OSPF'],
            desired_min_tx_interval: null,
            remote_min_rx_interval: 150_000,
            detection_multiplier: null,
            telemetry_state: 'LIVE',
          },
        ])
      }
      return Response.json({}, { status: 404 })
    })

    const client = createNetstatexClient('http://nsx:8090')

    const devs = await client.devices()
    expect(devs[0]?.facts).toMatchObject({
      clockSkewSeconds: -0.012,
      lastConfigChange: '2026-12-01T08:00:00Z',
      serialNo: 'SN-CHASSIS-1',
    })
    expect(JSON.stringify(devs)).not.toContain('192.0.2.10')
    expect(JSON.stringify(devs)).not.toContain('address')

    const hw = await client.hardware()
    expect(hw['rtr-pe-bru02']?.psus[0]).toMatchObject({
      inputCurrentA: 0.96,
      outputCurrentA: 16.6,
    })
    expect(hw['rtr-pe-bru02']?.equipmentMismatchCount).toBe(1)
    expect(hw['rtr-pe-bru02']?.modules).toEqual([
      {
        name: '0/RP0/CPU0',
        type: 'CONTROLLER_CARD',
        operStatus: 'ACTIVE',
        firmwareVersion: '25.2.2',
        memoryAvailableBytes: 34_359_738_368,
        memoryUtilizedBytes: 8_589_934_592,
        redundantRole: 'PRIMARY',
        switchoverReady: true,
        equipmentMismatch: false,
        lastSwitchoverTime: '2026-11-20T04:00:00Z',
        lastSwitchoverReason: 'USER_INITIATED',
      },
      {
        name: '0/0/CPU0',
        type: 'LINECARD',
        operStatus: 'FAILED',
        switchoverReady: false,
        equipmentMismatch: true,
      },
    ])

    const ifaces = await client.interfaces('bl631')
    expect(ifaces.Ethernet1).toMatchObject({
      lacp: {
        bundle: 'Port-Channel11',
        syncState: 'IN_SYNC',
        activity: 'ACTIVE',
        collecting: true,
        distributing: true,
        lacpErrors: 2,
        lacpRxErrors: 1,
        lacpTxErrors: 1,
        actorSyncTransitions: 3,
        partnerSyncTransitions: 4,
      },
    })
    expect('rxFcsErrorsRate' in (ifaces.Ethernet1 ?? {})).toBe(false)
    expect('rxPausePps' in (ifaces.Ethernet1 ?? {})).toBe(false)
    expect('txPausePps' in (ifaces.Ethernet1 ?? {})).toBe(false)
    expect('selected' in (ifaces.Ethernet1?.lacp ?? {})).toBe(false)
    expect('timeout' in (ifaces.Ethernet1?.lacp ?? {})).toBe(false)
    expect('rxFcsErrorsRate' in (ifaces.Ethernet2 ?? {})).toBe(false)
    expect('rxPausePps' in (ifaces.Ethernet2 ?? {})).toBe(false)
    expect('txPausePps' in (ifaces.Ethernet2 ?? {})).toBe(false)

    const snaps = await client.interfaceSnapshots('bl631')
    expect(snaps.Ethernet1).toMatchObject({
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
      lacp: {
        lacpErrors: 2,
        lacpRxErrors: 1,
        lacpTxErrors: 1,
        actorSyncTransitions: 3,
        partnerSyncTransitions: 4,
      },
    })
    expect('rxPausePackets' in (snaps.Ethernet1 ?? {})).toBe(false)
    expect('txPausePackets' in (snaps.Ethernet1 ?? {})).toBe(false)
    expect('selected' in (snaps.Ethernet1?.lacp ?? {})).toBe(false)
    expect('timeout' in (snaps.Ethernet1?.lacp ?? {})).toBe(false)

    const optics = await client.optics('bl631')
    expect(optics.Ethernet1).toMatchObject({
      temperatureC: 34.5,
      supplyVoltageV: 3.31,
      fecMode: 'FEC_RS',
      fecStatus: 'FEC_STATUS_LOCKED',
      fecCorrectedBits: 128,
      fecUncorrectableBlocks: 0,
      rxCdrLol: true,
      severity: 'crit',
    })
    expect(JSON.stringify(optics)).not.toContain('SECRET-OPTIC-SN')
    expect(JSON.stringify(optics)).not.toContain('serial_no')

    const bfd = await client.bfd()
    expect(bfd.bl631?.Ethernet1).toEqual({
      state: 'DOWN',
      localDiag: 'PATH_DOWN',
      failureTransitions: 2,
      lastFailureTime: '2026-12-01T12:00:00Z',
      protocols: ['BGP', 'OSPF'],
      stale: false,
      desiredMinTxUs: 100_000,
      remoteMinRxUs: 150_000,
      detectionMultiplier: 3,
    })
    expect(JSON.stringify(bfd)).not.toContain('198.51.100.')
    expect(JSON.stringify(bfd)).not.toContain('2001:db8::')
    expect(timeoutSpy).toHaveBeenCalledWith(3_000)
  })

  test('test_createNetstatexClient_alarmsResourcesNtp_projectsAndStripsNtpIps', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/alarms')) {
        return Response.json([
          {
            device: 'rtr-pe-bru02',
            id: 'cleared-1',
            resource: '0/PM0',
            severity: 'CRITICAL',
            text: 'Cleared fault',
            type_id: 'EQPT',
            time_created: '2026-12-01T10:00:00Z',
            state: 'CLEARED',
            telemetry_state: 'LIVE',
          },
          {
            device: 'rtr-pe-bru02',
            id: 'z-minor',
            resource: '0/FT0',
            severity: 'MINOR',
            text: 'Minor fan notice',
            type_id: 'FAN',
            time_created: '2026-12-01T11:00:00Z',
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
          {
            device: 'rtr-pe-bru02',
            id: 'b-major',
            resource: '0/PM0',
            severity: 'MAJOR',
            text: 'Power input lost',
            type_id: 'EQPT',
            time_created: '2026-12-01T11:05:00Z',
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
          {
            device: 'rtr-pe-bru02',
            id: 'c-crit',
            resource: '0/RP0',
            severity: 'CRITICAL',
            text: 'Overtemp',
            type_id: 'TEMP',
            time_created: '2026-12-01T11:10:00Z',
            state: 'ACTIVE',
            telemetry_state: 'STALE',
          },
          {
            device: 'rtr-pe-bru02',
            id: 'a-major',
            resource: '0/RP0/CPU0',
            severity: 'MAJOR',
            text: 'SMART_LIC_COMM_FAIL',
            type_id: 'LIC',
            time_created: null,
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
          {
            device: 'rtr-pe-bru02',
            id: 'w-warn',
            severity: 'WARNING',
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
          {
            device: 'rtr-pe-bru02',
            id: 'u-unk',
            severity: null,
            state: 'ACTIVE',
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (u.endsWith('/resources')) {
        return Response.json([
          {
            device: 'oob501',
            cpu_total_pct: 23.4,
            component_cpus: [{ name: 'Cpu0', instant_pct: 23.4, avg_pct: 21.0, max_pct: 48.0 }],
            memory: {
              total_bytes: 4_078_034_944,
              reserved_bytes: 3_887_943_680,
              used_bytes: null,
              free_bytes: null,
              utilization_pct: null,
            },
            telemetry_state: 'LIVE',
          },
          {
            device: 'rtr-pe-bru02',
            cpu_total_pct: 14.5,
            component_cpus: [{ name: '0/RP0/CPU0', instant_pct: 15.0, avg_pct: 14.2, max_pct: 31.0 }],
            memory: {
              total_bytes: 34_359_738_368,
              reserved_bytes: 1_073_741_824,
              used_bytes: 8_589_934_592,
              free_bytes: 25_769_803_776,
              utilization_pct: 25.0,
            },
            node_memory: [
              {
                node: '0/RP0/CPU0',
                total_bytes: 34_359_738_368,
                free_bytes: 25_769_803_776,
                free_app_bytes: 24_000_000_000,
                reserved_bytes: 1_073_741_824,
                used_bytes: 8_589_934_592,
                utilization_pct: 25.0,
              },
            ],
            telemetry_state: 'STALE',
          },
        ])
      }
      if (u.endsWith('/ntp')) {
        return Response.json([
          {
            device: 'rtr-pe-bru02',
            enabled: true,
            auth_enabled: false,
            auth_mismatch: 0,
            synchronized: false,
            system_peer: '10.3.0.11',
            stratum: null,
            offset_seconds: null,
            root_delay_seconds: null,
            root_dispersion_seconds: null,
            active_node: '0/RP0/CPU0',
            servers: [
              { address: '10.3.0.11', reachable: false },
              { address: '10.2.0.17', reachable: false },
              { address: '10.2.0.18', reachable: false },
              { address: '10.2.0.19', reachable: false },
            ],
            telemetry_state: 'LIVE',
          },
          {
            device: 'ams-pe-1',
            enabled: true,
            synchronized: null,
            system_peer: null,
            stratum: null,
            offset_seconds: null,
            root_delay_seconds: null,
            root_dispersion_seconds: null,
            servers: [
              { address: '10.3.0.11', reachable: null },
              { address: '10.2.0.17', reachable: null },
            ],
            telemetry_state: 'LIVE',
          },
          {
            device: 'bl631',
            enabled: true,
            auth_enabled: true,
            auth_mismatch: 1,
            synchronized: true,
            system_peer: '10.2.0.17',
            stratum: 2,
            offset_seconds: -0.00042,
            root_delay_seconds: 0.0031,
            root_dispersion_seconds: 0.0018,
            servers: [
              { address: '10.2.0.17', reachable: true },
              { address: '10.2.0.18', reachable: false },
            ],
            telemetry_state: 'LIVE',
          },
        ])
      }
      return Response.json({}, { status: 404 })
    })

    const client = createNetstatexClient('http://nsx:8090')

    const alarms = await client.alarms()
    expect(alarms['rtr-pe-bru02']?.map((a) => [a.id, a.severity, a.stale])).toEqual([
      ['c-crit', 'CRITICAL', true],
      ['a-major', 'MAJOR', false],
      ['b-major', 'MAJOR', false],
      ['z-minor', 'MINOR', false],
      ['w-warn', 'WARNING', false],
      ['u-unk', 'UNKNOWN', false],
    ])
    expect(alarms['rtr-pe-bru02']?.[1]).toEqual({
      id: 'a-major',
      resource: '0/RP0/CPU0',
      severity: 'MAJOR',
      text: 'SMART_LIC_COMM_FAIL',
      typeId: 'LIC',
      timeCreated: null,
      stale: false,
    })

    const resources = await client.resources()
    expect(resources.oob501).toEqual({
      cpuTotalPct: 23.4,
      componentCpus: [{ name: 'Cpu0', instantPct: 23.4, avgPct: 21.0, maxPct: 48.0 }],
      memory: {
        totalBytes: 4_078_034_944,
        reservedBytes: 3_887_943_680,
        usedBytes: null,
        freeBytes: null,
        utilizationPct: null,
      },
      stale: false,
    })
    expect(resources['rtr-pe-bru02']).toEqual({
      cpuTotalPct: 14.5,
      componentCpus: [{ name: '0/RP0/CPU0', instantPct: 15.0, avgPct: 14.2, maxPct: 31.0 }],
      memory: {
        totalBytes: 34_359_738_368,
        reservedBytes: 1_073_741_824,
        usedBytes: 8_589_934_592,
        freeBytes: 25_769_803_776,
        utilizationPct: 25.0,
      },
      nodeMemory: [
        {
          node: '0/RP0/CPU0',
          totalBytes: 34_359_738_368,
          usedBytes: 8_589_934_592,
          freeBytes: 25_769_803_776,
          freeAppBytes: 24_000_000_000,
          utilizationPct: 25.0,
        },
      ],
      stale: true,
    })

    const ntp = await client.ntp()
    expect(ntp['rtr-pe-bru02']).toEqual({
      enabled: true,
      authEnabled: false,
      authMismatch: 0,
      synchronized: false,
      stratum: null,
      offsetSeconds: null,
      rootDelaySeconds: null,
      rootDispersionSeconds: null,
      serversTotal: 4,
      serversReachable: 0,
      activeNode: '0/RP0/CPU0',
      stale: false,
    })
    expect(ntp['ams-pe-1']).toEqual({
      enabled: true,
      synchronized: null,
      stratum: null,
      offsetSeconds: null,
      rootDelaySeconds: null,
      rootDispersionSeconds: null,
      serversTotal: 2,
      serversReachable: 0,
      stale: false,
    })
    expect(ntp.bl631).toEqual({
      enabled: true,
      authEnabled: true,
      authMismatch: 1,
      synchronized: true,
      stratum: 2,
      offsetSeconds: -0.00042,
      rootDelaySeconds: 0.0031,
      rootDispersionSeconds: 0.0018,
      serversTotal: 2,
      serversReachable: 1,
      stale: false,
    })
    const ntpJson = JSON.stringify(ntp)
    expect(ntpJson).not.toContain('10.3.0.11')
    expect(ntpJson).not.toContain('10.2.0.17')
    expect(ntpJson).not.toContain('10.2.0.18')
    expect(ntpJson).not.toContain('10.2.0.19')
    expect(ntpJson).not.toContain('system_peer')
    expect(ntpJson).not.toContain('systemPeer')
    expect(timeoutSpy).toHaveBeenCalledWith(3_000)
  })

  test('test_createNetstatexClient_healthEndpoints404_returnEmptyObjects', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 404 }))
    const client = createNetstatexClient('http://nsx:8090')
    await expect(client.alarms()).resolves.toEqual({})
    await expect(client.resources()).resolves.toEqual({})
    await expect(client.ntp()).resolves.toEqual({})

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 500 }))
    await expect(client.alarms()).rejects.toThrow()
    await expect(client.resources()).rejects.toThrow()
    await expect(client.ntp()).rejects.toThrow()
  })

  test('test_createNetstatexClient_events_redactsNtpSystemPeerIp', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        events: [
          {
            seq: 5,
            timestamp: '2026-12-06T12:00:00Z',
            type: 'ntp',
            device: 'bl631',
            domain: 'ntp',
            change: 'changed',
            field: 'system_peer',
            from: '10.2.0.17',
            to: '10.2.0.18',
          },
          {
            seq: 6,
            timestamp: '2026-12-06T12:01:00Z',
            type: 'ntp',
            device: 'bl631',
            domain: 'ntp',
            change: 'changed',
            field: 'synchronized',
            from: 'true',
            to: 'false',
          },
        ],
        oldest: 5,
        newest: 6,
        gap: false,
      }),
    )

    const page = await createNetstatexClient('http://nsx:8090').events()
    expect(page.events).toEqual([
      {
        seq: 5,
        timestamp: '2026-12-06T12:00:00Z',
        type: 'ntp',
        device: 'bl631',
        domain: 'ntp',
        change: 'changed',
        field: 'system_peer',
      },
      {
        seq: 6,
        timestamp: '2026-12-06T12:01:00Z',
        type: 'ntp',
        device: 'bl631',
        domain: 'ntp',
        change: 'changed',
        field: 'synchronized',
        from: 'true',
        to: 'false',
      },
    ])
    const json = JSON.stringify(page)
    expect(json).not.toContain('10.2.0.17')
    expect(json).not.toContain('10.2.0.18')
  })
})

describe('netstatexFromEnv', () => {
  test('test_netstatexFromEnv_unset_returns_undefined', () => {
    expect(netstatexFromEnv({})).toBeUndefined()
  })

  test('test_netstatexFromEnv_empty_or_blank_url_returns_undefined', () => {
    expect(netstatexFromEnv({ NETSTATEX_URL: '' })).toBeUndefined()
    expect(netstatexFromEnv({ NETSTATEX_URL: '   ' })).toBeUndefined()
  })

  test('test_netstatexFromEnv_token_without_url_returns_undefined', () => {
    expect(netstatexFromEnv({ NETSTATEX_TOKEN: 'tok' })).toBeUndefined()
  })

  test('test_netstatexFromEnv_valid_url_and_token_are_trimmed_and_sent', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))

    await netstatexFromEnv({ NETSTATEX_URL: ' http://nsx:8090/ ', NETSTATEX_TOKEN: ' tok ' })!.deviceNames()

    expect(fetchSpy).toHaveBeenCalledWith(
      'http://nsx:8090/api/v1/devices',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok' }) }),
    )
  })

  test('test_netstatexFromEnv_unset_or_blank_token_sends_no_authorization', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]))

    for (const NETSTATEX_TOKEN of [undefined, '', '  ']) {
      await netstatexFromEnv({ NETSTATEX_URL: 'http://nsx:8090', NETSTATEX_TOKEN })!.deviceNames()
    }

    expect(fetchSpy).toHaveBeenCalledTimes(3)
    for (const [, init] of fetchSpy.mock.calls) expect(init?.headers).not.toHaveProperty('Authorization')
  })
})

const DEVICE_META = {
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
} as const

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

const RACKS_3: SiteRack[] = [
  {
    id: '376',
    name: 'rack-a01',
    uHeight: 47,
    location: null,
    devices: [
      { id: '1', name: 'edge-router-1', ...DEVICE_META },
      { id: '2', name: 'r2', ...DEVICE_META },
      { id: '3', name: 'r3', ...DEVICE_META },
    ],
  },
]

function fakeNetbox(overrides: Partial<NetBoxClient> = {}): NetBoxClient {
  return {
    getSites: async () => [SITE],
    getCircuits: async () => [],
    getSiteRacks: async () => RACKS_3,
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id, method) => ({ [method]: {} }),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
    ...overrides,
  }
}

function fakeNetstatex(overrides: Partial<NetstatexClient> = {}): NetstatexClient {
  return {
    deviceNames: vi.fn(async () => ['edge-router-1', 'r2', 'r3']),
    interfaces: vi.fn(async () => ({ 'et-0/0/0': { rxBps: 1, txBps: 2, capacityBps: 10, stale: false } })),
    interfaceSnapshots: vi.fn(async () => ({})),
    topology: vi.fn(async () => ({ facts: [], nodeSids: {} })),
    bgp: vi.fn(async () => ({ neighbors: [], peerGroups: [] })),
    descriptions: vi.fn(async () => ({})),
    ...overrides,
  }
}

async function warm(app: ReturnType<typeof buildApp>, site = 'site-a') {
  const res = await app.inject({ method: 'GET', url: `/api/sites/${site}` })
  expect(res.statusCode).toBe(200)
}

describe('GET /api/telemetry/sites/:site', () => {
  test('test_telemetry_route_feature_off_returns_404', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(404)
  })

  test('test_telemetry_route_returns_only_monitored_site_devices', async () => {
    const netstatex = fakeNetstatex({ deviceNames: vi.fn(async () => ['edge-router-1', 'elsewhere-1']) })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(200)
    expect(netstatex.interfaces).toHaveBeenCalledTimes(1)
    expect(netstatex.interfaces).toHaveBeenCalledWith('edge-router-1')
    expect(res.json()).toEqual({
      devices: { 'edge-router-1': { 'et-0/0/0': { rxBps: 1, txBps: 2, capacityBps: 10, stale: false } } },
    })
  })

  test('test_telemetry_route_no_monitored_devices_returns_empty', async () => {
    const netstatex = fakeNetstatex({ deviceNames: vi.fn(async () => ['elsewhere-1']) })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ devices: {} })
    expect(netstatex.interfaces).not.toHaveBeenCalled()
  })

  test('test_telemetry_route_uncached_site_returns_404_without_loading_netbox', async () => {
    const getSiteRacks = vi.fn(async () => RACKS_3)
    const app = buildApp({ netbox: fakeNetbox({ getSiteRacks }), netstatex: fakeNetstatex() })
    // no warm-up
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: 'unknown_site' })
    expect(getSiteRacks).not.toHaveBeenCalled()
  })

  test('test_telemetry_route_device_list_failure_returns_503', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => {
        throw new Error('nsx down')
      }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_siteTelemetry_collectorDeviceListFailsAfterFirstLoad_stillAnswers200', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let calls = 0
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => {
        if (calls++ > 0) throw new Error('nsx down')
        return ['edge-router-1', 'r2', 'r3']
      }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    expect((await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })).statusCode).toBe(200)
    vi.setSystemTime(Date.now() + 30_001) // past the 30 s device-list TTL
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(200)
    expect(Object.keys(res.json().devices).sort()).toEqual(['edge-router-1', 'r2', 'r3'])
  })

  test('test_telemetry_route_all_device_fetches_fail_returns_503', async () => {
    const netstatex = fakeNetstatex({
      interfaces: vi.fn(async () => {
        throw new Error('device unreachable')
      }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_telemetry_route_partial_failure_omits_failed_device', async () => {
    const netstatex = fakeNetstatex({
      interfaces: vi.fn(async (device: string) => {
        if (device === 'r2') throw new Error('device unreachable')
        return { 'et-0/0/0': { rxBps: 1, txBps: 2, capacityBps: 10, stale: false } }
      }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(Object.keys(body.devices).sort()).toEqual(['edge-router-1', 'r3'])
  })

  test('test_telemetry_route_coalesces_per_device_calls', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const netstatex = fakeNetstatex()
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)

    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    // one call per monitored device (3), regardless of request count
    expect(netstatex.interfaces).toHaveBeenCalledTimes(3)
    expect(netstatex.deviceNames).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 1_501)
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    // site response (1.5 s) expired, per-device cache (2.5 s) still fresh -> no refetch yet
    expect(netstatex.interfaces).toHaveBeenCalledTimes(3)

    vi.setSystemTime(Date.now() + 1_501)
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    // site response (1.5 s) and per-device cache (2.5 s) both expired -> refetched once more per device
    expect(netstatex.interfaces).toHaveBeenCalledTimes(6)
    // device-list cache (30 s TTL) still fresh
    expect(netstatex.deviceNames).toHaveBeenCalledTimes(1)
  })

  test('test_telemetry_route_repeat_viewers_within_1500ms_share_one_build', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const netstatex = fakeNetstatex()
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const first = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    vi.setSystemTime(Date.now() + 1_200) // past the 1 s per-device TTL, inside the 1.5 s site response
    const second = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(netstatex.interfaces).toHaveBeenCalledTimes(3)
    expect(second.json()).toEqual(first.json())
  })

  test('test_telemetry_route_outage_is_not_cached', async () => {
    let calls = 0
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => {
        if (++calls === 1) throw new Error('nsx down')
        return ['edge-router-1', 'r2', 'r3']
      }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    expect((await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })).statusCode).toBe(503)
    expect((await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })).statusCode).toBe(200)
  })

  test('test_telemetry_route_is_exempt_from_rate_limit', async () => {
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex() })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-ratelimit-limit']).toBeUndefined()

    // sanity: /api/sites (a rate-limited route) does carry the header on this same app
    const other = await app.inject({ method: 'GET', url: '/api/sites' })
    expect(other.headers['x-ratelimit-limit']).toBeDefined()
  })

  test('test_telemetry_route_never_leaks_device_address', async () => {
    // Real client + fetch spy: Fastify inject() bypasses global fetch, so this exercises
    // the actual netstatex HTTP round-trip end to end.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/devices')) {
        return Response.json([{ name: 'edge-router-1', address: '192.0.2.10:32767', platform: 'juniper-junos' }])
      }
      return Response.json([
        {
          interface: 'et-0/0/0',
          telemetry_state: 'LIVE',
          capacity_bps: 1e11,
          rx_bps: 1e9,
          tx_bps: 2e9,
          rx_octets: 123,
          description: 'to 198.51.100.1',
        },
      ])
    })
    const netstatex = createNetstatexClient('http://nsx')
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.devices['edge-router-1']).toBeDefined()
    const raw = res.body
    expect(raw).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
    expect(raw).not.toContain('address')
    expect(raw).not.toContain('_octets')
    expect(raw).not.toContain('description')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/telemetry/circuits — live circuit utilisation for WAN links
// ─────────────────────────────────────────────────────────────────────────────

import type { SiteCable } from '../src/cables'
import type { Site } from '../src/sot/types'

const SITES: Site[] = [
  { id: '1', name: 'ams1', latitude: 52.37, longitude: 4.89, region: null, status: 'ACTIVE', physicalAddress: null, facility: null, role: null, rackCount: 1, deviceCount: 2, hasActiveDevices: null },
  { id: '2', name: 'dc1', latitude: 48.86, longitude: 2.35, region: null, status: 'ACTIVE', physicalAddress: null, facility: null, role: null, rackCount: 1, deviceCount: 2, hasActiveDevices: null },
]

const CIRCUIT_CABLE_AMS: SiteCable = {
  id: 'c1',
  type: 'smf',
  status: 'CONNECTED',
  color: '',
  a: { kind: 'circuit', name: 'ACME-AMS1-DC1-001', deviceName: null, rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
  b: { kind: 'device', name: 'et-0/0/5', deviceName: 'r-ams', rackName: 'rack-a01', ifaceType: '100gbase-x-qsfp28', termType: 'interface', pairedPort: null },
}
const CIRCUIT_CABLE_PAR: SiteCable = {
  id: 'c2',
  type: 'smf',
  status: 'CONNECTED',
  color: '',
  a: { kind: 'circuit', name: 'ACME-AMS1-DC1-001', deviceName: null, rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
  b: { kind: 'device', name: 'et-0/0/5', deviceName: 'r-par', rackName: 'rack-b01', ifaceType: '100gbase-x-qsfp28', termType: 'interface', pairedPort: null },
}

const RACKS_AMS: SiteRack[] = [{ id: '1', name: 'rack-a01', uHeight: 47, location: null, devices: [{ id: '10', name: 'r-ams', ...DEVICE_META }] }]
const RACKS_PAR: SiteRack[] = [{ id: '2', name: 'rack-b01', uHeight: 47, location: null, devices: [{ id: '20', name: 'r-par', ...DEVICE_META }] }]

function fakeNetboxCircuits(overrides: Partial<NetBoxClient> = {}): NetBoxClient {
  return {
    getSites: async () => SITES,
    getCircuits: async () => [],
    getSiteRacks: async (site: string) => (site === 'ams1' ? RACKS_AMS : RACKS_PAR),
    getSiteCables: async (site: string) => (site === 'ams1' ? [CIRCUIT_CABLE_AMS] : [CIRCUIT_CABLE_PAR]),
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id, method) => ({ [method]: {} }),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
    ...overrides,
  }
}

async function warmCircuits(app: ReturnType<typeof buildApp>) {
  // warm sites list + each site's detail
  await app.inject({ method: 'GET', url: '/api/sites' })
  await app.inject({ method: 'GET', url: '/api/sites/ams1' })
  await app.inject({ method: 'GET', url: '/api/sites/dc1' })
}

describe('GET /api/telemetry/circuits', () => {
  test('test_circuit_telemetry_route_feature_off_returns_404', async () => {
    const app = buildApp({ netbox: fakeNetboxCircuits() })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(404)
  })

  test('test_circuit_telemetry_route_joins_both_ends_by_cid', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['r-ams', 'r-par']),
      interfaces: vi.fn(async (device: string) => {
        if (device === 'r-ams') return { 'et-0/0/5': { rxBps: 1e9, txBps: 2e9, capacityBps: 1e11, stale: false } }
        return { 'et-0/0/5': { rxBps: 3e9, txBps: 4e9, capacityBps: 1e11, stale: false } }
      }),
    })
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    // ACME-AMS1-DC1-001 has both ends; join picks max(txA, rxB) for each direction
    expect(body.circuits['ACME-AMS1-DC1-001']).toBeDefined()
    const live = body.circuits['ACME-AMS1-DC1-001']
    // direction ab = tx(ams) ?? rx(par) = 2e9; ba = tx(par) ?? rx(ams) = 4e9 → max = 4e9
    expect(live.bps).toBe(4e9)
    expect(live.pct).toBeCloseTo(4, 1) // 4e9 / 1e11 * 100 = 4%
    expect(live.stale).toBe(false)
  })

  test('test_circuit_telemetry_route_cold_cache_returns_empty_without_loading_netbox', async () => {
    const getSites = vi.fn(async () => SITES)
    const getSiteRacks = vi.fn(async () => RACKS_AMS)
    const app = buildApp({ netbox: fakeNetboxCircuits({ getSites, getSiteRacks }), netstatex: fakeNetstatex() })
    // no warmup: cache is cold
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ circuits: {} })
    // getSiteRacks should NOT have been called (no on-demand loading)
    expect(getSiteRacks).not.toHaveBeenCalled()
  })

  test('test_circuit_telemetry_route_fetches_only_monitored_circuit_routers', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['r-ams', 'other-device']),
      interfaces: vi.fn(async () => ({ 'et-0/0/5': { rxBps: 1e9, txBps: 2e9, capacityBps: 1e11, stale: false } })),
    })
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    // only r-ams is in a circuit (r-par is not in netstatex device list, other-device is not in cables)
    expect(netstatex.interfaces).toHaveBeenCalledTimes(1)
    expect(netstatex.interfaces).toHaveBeenCalledWith('r-ams')
  })

  test('test_circuit_telemetry_route_caches_response_for_one_second', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['r-ams', 'r-par']),
      interfaces: vi.fn(async () => ({ 'et-0/0/5': { rxBps: 1e9, txBps: 2e9, capacityBps: 1e11, stale: false } })),
    })
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex })
    await warmCircuits(app)

    await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    // first request populates cache
    const callsBefore = (netstatex.interfaces as ReturnType<typeof vi.fn>).mock.calls.length

    await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    // second request is still within the 1 s TTL -> served from cache, no new collector calls
    const callsAfterCached = (netstatex.interfaces as ReturnType<typeof vi.fn>).mock.calls.length
    expect(callsAfterCached).toBe(callsBefore)

    vi.setSystemTime(Date.now() + 1_001)
    await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    // circuit response (1 s) expired, per-device cache (2.5 s) still fresh -> still cached
    expect((netstatex.interfaces as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore)

    vi.setSystemTime(Date.now() + 1_500)
    await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    // per-device cache (2.5 s) expired -> devices refetched
    const callsAfter = (netstatex.interfaces as ReturnType<typeof vi.fn>).mock.calls.length
    expect(callsAfter).toBeGreaterThan(callsAfterCached)
  })

  test('test_circuit_telemetry_route_device_list_failure_returns_503', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => { throw new Error('nsx down') }),
    })
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_circuit_telemetry_route_all_device_fetches_fail_returns_503', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['r-ams', 'r-par']),
      interfaces: vi.fn(async () => { throw new Error('device unreachable') }),
    })
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_circuit_telemetry_route_is_exempt_from_rate_limit', async () => {
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex: fakeNetstatex({ deviceNames: vi.fn(async () => ['r-ams']) }) })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-ratelimit-limit']).toBeUndefined()

    // sanity: /api/sites (a rate-limited route) does carry the header on this same app
    const other = await app.inject({ method: 'GET', url: '/api/sites' })
    expect(other.headers['x-ratelimit-limit']).toBeDefined()
  })

  test('test_circuit_telemetry_route_never_leaks_device_address', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/devices')) {
        return Response.json([
          { name: 'r-ams', address: '192.0.2.10:32767', platform: 'juniper-junos' },
          { name: 'r-par', address: '192.0.2.11:32767', platform: 'juniper-junos' },
        ])
      }
      return Response.json([
        { interface: 'et-0/0/5', telemetry_state: 'LIVE', capacity_bps: 1e11, rx_bps: 1e9, tx_bps: 2e9, rx_octets: 123, description: 'to 198.51.100.1' },
      ])
    })
    const netstatex = createNetstatexClient('http://nsx')
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    const raw = res.body
    expect(raw).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
    expect(raw).not.toContain('address')
    expect(raw).not.toContain('_octets')
    expect(raw).not.toContain('description')
  })

  test('test_circuit_telemetry_route_reports_each_direction_by_leaving_site', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['r-ams', 'r-par']),
      interfaces: vi.fn(async (device: string) => {
        if (device === 'r-ams') return { 'et-0/0/5': { rxBps: 1e9, txBps: 2e9, capacityBps: 1e11, stale: false } }
        return { 'et-0/0/5': { rxBps: 3e9, txBps: 4e9, capacityBps: 1e11, stale: false } }
      }),
    })
    const app = buildApp({ netbox: fakeNetboxCircuits(), netstatex })
    await warmCircuits(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    const live = res.json().circuits['ACME-AMS1-DC1-001']
    expect(live.dirs).toEqual({ ams1: { bps: 2e9, pct: 2 }, dc1: { bps: 4e9, pct: 4 } })
    expect(live.bps).toBe(4e9) // unchanged: busier direction
  })

  test('test_circuit_telemetry_route_names_the_far_site_from_the_circuit_list', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['r-ams']),
      interfaces: vi.fn(async () => ({ 'et-0/0/5': { rxBps: 1e9, txBps: 2e9, capacityBps: 1e11, stale: false } })),
    })
    const getCircuits = async () => [
      { id: '1', cid: 'ACME-AMS1-DC1-001', provider: 'ACME', siteA: 'ams1', siteZ: 'dc1', commitRate: 100_000_000, status: 'active', description: null },
    ]
    const app = buildApp({ netbox: fakeNetboxCircuits({ getCircuits }), netstatex })
    // only ams1's cables are cached: dc1's end is not located, the circuit list names it
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    await app.inject({ method: 'GET', url: '/api/circuits' })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.json().circuits['ACME-AMS1-DC1-001'].dirs).toEqual({ ams1: { bps: 2e9, pct: 2 }, dc1: { bps: 1e9, pct: 1 } })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/telemetry/topology/sites/:site — site-scoped collector topology
// ─────────────────────────────────────────────────────────────────────────────

// Fixtures with every addressed upstream field to prove the join strips them:
// neighbor_ipv4, neighbor_ipv6, router_id, addresses, neighbor_addresses, prefix,
// neighbor_router_id, neighbor_address, designated_router, management_addresses,
// chassis_id, a MAC port_id, a dotted area.
const TOPOLOGY_LINK = {
  a: {
    device: 'edge-router-1',
    interface: 'et-0/0/0.0',
    chassis_id: '00:11:22:33:44:55',
    port_id: 'et-0/0/0',
    system_name: 'edge-router-1.example.net',
    management_addresses: ['192.0.2.1'],
  },
  b: {
    device: 'spine-01',
    interface: 'et-0/0/1.0',
    chassis_id: '00:11:22:33:44:66',
    port_id: 'et-0/0/1',
    system_name: 'spine-01.example.net',
    management_addresses: ['192.0.2.2'],
  },
  state: 'PRESENT',
  confirmed: true,
}

const TOPOLOGY_ISIS_ADJ = {
  device: 'edge-router-1',
  interface: 'et-0/0/0.0',
  level: 2,
  system_id: '0000.0000.0001',
  state: 'UP',
  type: 'LEVEL_2',
  neighbor_ipv4: '198.51.100.1',
  neighbor_ipv6: '2001:db8::1',
  neighbor_hostname: 'spine-01',
  area_addresses: ['49.0001'],
  up_since: '2026-09-02T00:00:04Z',
  telemetry_state: 'LIVE',
}

const TOPOLOGY_ISIS_TOPO = {
  sources: [{ device: 'edge-router-1', telemetry_state: 'LIVE' }],
  nodes: [{
    level: 2,
    system_id: '0000.0000.0001',
    hostname: 'spine-01',
    router_id: '192.0.2.10',
    srgb: [{ base: 900000, range: 65536 }],
    prefix_sids: [{ prefix: '198.51.100.128/32', index: 128, label: 900128, flags: ['NODE'], algorithm: 0 }],
  }],
  links: [{
    level: 2,
    two_way: true,
    a: {
      system_id: '0000.0000.0001',
      hostname: 'spine-01',
      metric: 10,
      addresses: ['198.51.100.0'],
      neighbor_addresses: ['198.51.100.1'],
      adj_sids: [{ value: 34, label: 34, flags: ['VALUE'], weight: 0 }],
    },
    b: {
      system_id: '0000.0000.0002',
      hostname: 'edge-router-1',
      metric: 10,
      addresses: ['198.51.100.1'],
      neighbor_addresses: ['198.51.100.0'],
      adj_sids: [{ value: 23, label: 23, flags: ['VALUE'], weight: 0 }],
    },
  }],
}

const TOPOLOGY_OSPF_ADJ = {
  device: 'edge-router-1',
  interface: 'TenGigE0/0/0/3',
  area: '0.0.0.10',
  neighbor_router_id: '198.51.100.106',
  state: 'FULL',
  neighbor_address: '198.51.100.107',
  priority: 1,
  designated_router: '0.0.0.0',
  backup_designated_router: '0.0.0.1',
  telemetry_state: 'LIVE',
}

function fakeTopologyNetstatex(overrides: Partial<NetstatexClient> = {}): NetstatexClient {
  return {
    deviceNames: vi.fn(async () => ['edge-router-1', 'spine-01']),
    interfaces: vi.fn(async () => ({})),
    interfaceSnapshots: vi.fn(async () => ({})),
    topology: vi.fn(async () => ({ facts: [], nodeSids: {} })),
    bgp: vi.fn(async () => ({ neighbors: [], peerGroups: [] })),
    descriptions: vi.fn(async () => ({})),
    ...overrides,
  }
}

describe('GET /api/telemetry/topology/sites/:site', () => {
  test('test_site_topology_route_feature_off_returns_404', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res.statusCode).toBe(404)
  })

  test('test_site_topology_route_uncached_site_returns_404_without_loading_netbox', async () => {
    const getSiteRacks = vi.fn(async () => RACKS_3)
    const app = buildApp({ netbox: fakeNetbox({ getSiteRacks }), netstatex: fakeTopologyNetstatex() })
    // no warm-up
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: 'unknown_site' })
    expect(getSiteRacks).not.toHaveBeenCalled()
  })

  test('test_site_topology_route_collector_down_returns_503', async () => {
    const netstatex = fakeTopologyNetstatex({
      topology: vi.fn(async () => { throw new Error('netstatex: no endpoint answered') }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_site_topology_route_one_endpoint_fails_reuses_last_body', async () => {
    let callCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/links')) {
        callCount++
        if (callCount === 1) return Response.json([TOPOLOGY_LINK])
        throw new Error('timeout')
      }
      if (u.includes('/isis/adjacencies')) return Response.json([])
      if (u.includes('/isis/topology')) return Response.json({ sources: [], nodes: [], links: [] })
      if (u.includes('/ospf/adjacencies')) return new Response('{}', { status: 404 })
      return Response.json({})
    })
    const netstatex = createNetstatexClient('http://nsx')
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)

    // First call populates cache and last-good
    const res1 = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res1.statusCode).toBe(200)

    // Second call: /links fails but should reuse last good
    const res2 = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res2.statusCode).toBe(200)
  })

  test('test_site_topology_route_coalesces_for_30_seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const netstatex = fakeTopologyNetstatex()
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)

    await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(netstatex.topology).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 30_001)
    await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(netstatex.topology).toHaveBeenCalledTimes(2)
  })

  test('test_site_topology_route_is_exempt_from_rate_limit', async () => {
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeTopologyNetstatex() })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-ratelimit-limit']).toBeUndefined()

    const other = await app.inject({ method: 'GET', url: '/api/sites' })
    expect(other.headers['x-ratelimit-limit']).toBeDefined()
  })

  test('test_site_topology_route_never_leaks_device_address', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/links')) return Response.json([TOPOLOGY_LINK])
      if (u.includes('/isis/adjacencies')) return Response.json([TOPOLOGY_ISIS_ADJ])
      if (u.includes('/isis/topology')) return Response.json(TOPOLOGY_ISIS_TOPO)
      if (u.includes('/ospf/adjacencies')) return Response.json([TOPOLOGY_OSPF_ADJ])
      return Response.json({})
    })
    const netstatex = createNetstatexClient('http://nsx')
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res.statusCode).toBe(200)
    const raw = res.body
    // No IPv4
    expect(raw).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
    // No IPv6 (2001:db8::)
    expect(raw).not.toMatch(/2001:[\da-f:]+/i)
    // No MAC (00:11:22:33:44:55)
    expect(raw).not.toMatch(/[\da-f]{2}(:[\da-f]{2}){5}/i)
    // No "address" substring
    expect(raw).not.toContain('address')
  })

  test('test_site_topology_route_circuits_join_both_ends', async () => {
    // Two sites with cables reaching the same circuit CID from different devices
    const SITE_A: NetBoxSite = { ...SITE, name: 'site-a' }
    const SITE_B: NetBoxSite = { ...SITE, id: '5', name: 'site-b' }
    const RACKS_A: SiteRack[] = [{
      id: '1', name: 'rack-a', uHeight: 47, location: null,
      devices: [{ id: '1', name: 'core-a', ...DEVICE_META }],
    }]
    const RACKS_B: SiteRack[] = [{
      id: '2', name: 'rack-b', uHeight: 47, location: null,
      devices: [{ id: '2', name: 'core-b', ...DEVICE_META }],
    }]
    // Cable at site-a: device core-a et-0/0/0 <-> circuit CID-001
    const CABLES_A: SiteCable[] = [{
      id: 'c1', type: null, status: 'connected', color: '',
      a: { kind: 'device', name: 'et-0/0/0', deviceName: 'core-a', rackName: 'rack-a', ifaceType: null, termType: 'interface', pairedPort: null },
      b: { kind: 'circuit', name: 'CID-001', deviceName: null, rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
    }]
    // Cable at site-b: device core-b et-0/0/1 <-> circuit CID-001
    const CABLES_B: SiteCable[] = [{
      id: 'c2', type: null, status: 'connected', color: '',
      a: { kind: 'device', name: 'et-0/0/1', deviceName: 'core-b', rackName: 'rack-b', ifaceType: null, termType: 'interface', pairedPort: null },
      b: { kind: 'circuit', name: 'CID-001', deviceName: null, rackName: null, ifaceType: null, termType: 'other', pairedPort: null },
    }]

    const netbox = fakeNetbox({
      getSites: async () => [SITE_A, SITE_B],
      getSiteRacks: async (site) => site === 'site-a' ? RACKS_A : RACKS_B,
      getSiteCables: async (site) => site === 'site-a' ? CABLES_A : CABLES_B,
    })
    const app = buildApp({ netbox, netstatex: fakeTopologyNetstatex() })

    // Warm both sites to cache their cables
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/site-a' })
    await app.inject({ method: 'GET', url: '/api/sites/site-b' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/sites/site-a' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    // The circuit CID-001 must have BOTH ends (a from site-a, b from site-b)
    const circuit = body.circuits.find((c: { id: string }) => c.id === 'CID-001')
    expect(circuit).toBeDefined()
    expect(circuit.a).not.toBeNull()
    expect(circuit.a.deviceName).toBe('core-a')
    expect(circuit.b).not.toBeNull()
    expect(circuit.b.deviceName).toBe('core-b')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/telemetry/topology/backbone — backbone collector topology
// ─────────────────────────────────────────────────────────────────────────────

describe('GET /api/telemetry/topology/backbone', () => {
  test('test_backbone_topology_route_feature_off_returns_404', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(res.statusCode).toBe(404)
  })

  test('test_backbone_topology_route_cold_cache_returns_empty_without_loading_netbox', async () => {
    const getSites = vi.fn(async () => [SITE])
    const getSiteRacks = vi.fn(async () => RACKS_3)
    const app = buildApp({ netbox: fakeNetbox({ getSites, getSiteRacks }), netstatex: fakeTopologyNetstatex() })
    // no warm-up: cache is cold
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ facts: [], nodeSids: {}, circuits: [] })
    expect(getSiteRacks).not.toHaveBeenCalled()
  })

  test('test_backbone_topology_route_collector_down_returns_503', async () => {
    const netstatex = fakeTopologyNetstatex({
      topology: vi.fn(async () => { throw new Error('netstatex: no endpoint answered') }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    // Warm both sites list and site detail (backbone needs sites list)
    await app.inject({ method: 'GET', url: '/api/sites' })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_backbone_topology_route_one_endpoint_fails_reuses_last_body', async () => {
    let callCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/links')) {
        callCount++
        if (callCount === 1) return Response.json([TOPOLOGY_LINK])
        throw new Error('timeout')
      }
      if (u.includes('/isis/adjacencies')) return Response.json([])
      if (u.includes('/isis/topology')) return Response.json({ sources: [], nodes: [], links: [] })
      if (u.includes('/ospf/adjacencies')) return new Response('{}', { status: 404 })
      return Response.json({})
    })
    const netstatex = createNetstatexClient('http://nsx')
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await warm(app)

    // First call
    const res1 = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(res1.statusCode).toBe(200)

    // Second call: /links fails but should reuse last good
    const res2 = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(res2.statusCode).toBe(200)
  })

  test('test_backbone_topology_route_coalesces_for_30_seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const netstatex = fakeTopologyNetstatex()
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    // Warm both sites list and site detail (backbone needs sites list)
    await app.inject({ method: 'GET', url: '/api/sites' })
    await warm(app)

    await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(netstatex.topology).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 30_001)
    await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(netstatex.topology).toHaveBeenCalledTimes(2)
  })

  test('test_backbone_topology_route_is_exempt_from_rate_limit', async () => {
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeTopologyNetstatex() })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-ratelimit-limit']).toBeUndefined()

    const other = await app.inject({ method: 'GET', url: '/api/sites' })
    expect(other.headers['x-ratelimit-limit']).toBeDefined()
  })

  test('test_backbone_topology_route_never_leaks_device_address', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/links')) return Response.json([TOPOLOGY_LINK])
      if (u.includes('/isis/adjacencies')) return Response.json([TOPOLOGY_ISIS_ADJ])
      if (u.includes('/isis/topology')) return Response.json(TOPOLOGY_ISIS_TOPO)
      if (u.includes('/ospf/adjacencies')) return Response.json([TOPOLOGY_OSPF_ADJ])
      return Response.json({})
    })
    const netstatex = createNetstatexClient('http://nsx')
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/topology/backbone' })
    expect(res.statusCode).toBe(200)
    const raw = res.body
    // No IPv4
    expect(raw).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
    // No IPv6
    expect(raw).not.toMatch(/2001:[\da-f:]+/i)
    // No MAC
    expect(raw).not.toMatch(/[\da-f]{2}(:[\da-f]{2}){5}/i)
    // No "address" substring
    expect(raw).not.toContain('address')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/telemetry/sites/:site/devices/:device/descriptions
// ─────────────────────────────────────────────────────────────────────────────

describe('GET /api/telemetry/sites/:site/devices/:device/descriptions', () => {
  test('test_descriptions_route_feature_off_returns_404', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(404)
  })

  test('test_descriptions_route_keeps_only_descriptions_naming_a_site_device', async () => {
    const netstatex = fakeNetstatex({
      descriptions: vi.fn(async () => ({
        Ethernet1: 'r2_ETH0',
        Ethernet2: 'to 198.51.100.1',
        Ethernet3: 'elsewhere-9_eth0',
        Ethernet4: 'R3_eth1',
      })),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      described: true,
      interfaces: {
        Ethernet1: { description: 'r2_ETH0' },
        Ethernet4: { description: 'R3_eth1' },
      },
    })
    // raw body does not leak IP addresses
    expect(res.body).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
  })

  test('test_descriptions_route_described_nothing_names_a_site_device', async () => {
    const netstatex = fakeNetstatex({
      descriptions: vi.fn(async () => ({ 'Ethernet49/1': 'SPINE-1' })),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ described: true, interfaces: {} })
  })

  test('test_descriptions_route_collector_sends_no_description', async () => {
    const netstatex = fakeNetstatex({
      descriptions: vi.fn(async () => ({})),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ described: false, interfaces: {} })
  })

  test('test_descriptions_route_monitored_device_with_zero_descriptions_returns_described_true', async () => {
    const netstatex = fakeNetstatex({
      descriptionsSnapshot: vi.fn(async () => ({ supported: true, interfaces: {} })),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ described: true, interfaces: {} })
  })

  test('test_descriptions_route_old_collector_without_description_field_returns_described_false', async () => {
    const netstatex = fakeNetstatex({
      descriptionsSnapshot: vi.fn(async () => ({ supported: false, interfaces: {} })),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ described: false, interfaces: {} })
  })

  test('test_descriptions_route_unmonitored_device', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['r2']),
      descriptions: vi.fn(async () => ({ Ethernet1: 'r2_ETH0' })),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ described: false, interfaces: {} })
    expect(netstatex.descriptions).not.toHaveBeenCalled()
  })

  test('test_descriptions_route_uncached_site_returns_404_without_loading_netbox', async () => {
    const getSiteRacks = vi.fn(async () => RACKS_3)
    const app = buildApp({ netbox: fakeNetbox({ getSiteRacks }), netstatex: fakeNetstatex() })
    // no warm-up
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: 'unknown_site' })
    expect(getSiteRacks).not.toHaveBeenCalled()
  })

  test('test_descriptions_route_device_not_at_the_site', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => ['elsewhere-1']),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/elsewhere-1/descriptions' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: 'unknown_device' })
    expect(netstatex.descriptions).not.toHaveBeenCalled()
  })

  test('test_descriptions_route_collector_device_list_failure_returns_503', async () => {
    const netstatex = fakeNetstatex({
      deviceNames: vi.fn(async () => { throw new Error('nsx down') }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_descriptions_route_collector_descriptions_failure_returns_503', async () => {
    const netstatex = fakeNetstatex({
      descriptions: vi.fn(async () => { throw new Error('device unreachable') }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ error: 'telemetry_unavailable' })
  })

  test('test_descriptions_route_60s_cache', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const netstatex = fakeNetstatex({
      descriptions: vi.fn(async () => ({ Ethernet1: 'r2_ETH0' })),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await warm(app)

    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(netstatex.descriptions).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 60_001)
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(netstatex.descriptions).toHaveBeenCalledTimes(2)
  })

  test('test_descriptions_route_is_rate_limited', async () => {
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex() })
    await warm(app)
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1/descriptions' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['x-ratelimit-limit']).toBeDefined()
  })
})

describe('createNetstatexClient status & protocol methods', () => {
  test('test_createNetstatexClient_devices_redactsIpFromDomainLastError', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([
        {
          name: 'dc3-lf414',
          address: '10.1.3.38:32767',
          platform: 'arista-eos',
          telemetry: {
            interface: {
              state: 'STALE',
              last_receive: '2026-12-06T21:10:00Z',
              last_error: 'dial tcp 10.1.3.38:32767: i/o timeout',
              last_error_time: '2026-12-06T21:12:00Z',
            },
            lldp: { state: 'LIVE', last_receive: '2026-12-06T21:12:50Z', last_error: '' },
          },
        },
      ]),
    )
    const devices = await createNetstatexClient('http://nsx:8090').devices()
    expect(devices[0]!.domains).toEqual({
      interface: {
        state: 'STALE',
        lastReceive: '2026-12-06T21:10:00Z',
        lastError: 'dial tcp <redacted-addr>: i/o timeout',
        lastErrorTime: '2026-12-06T21:12:00Z',
      },
      lldp: {
        state: 'LIVE',
        lastReceive: '2026-12-06T21:12:50Z',
        lastError: null,
        lastErrorTime: null,
      },
    })
    expect(JSON.stringify(devices)).not.toContain('10.1.3.38')
  })

  test('test_createNetstatexClient_devices_carriesDomainSyncedOnlyWhenSent', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([
        {
          name: 'ams-pe-1',
          telemetry: {
            isis: { state: 'LIVE', synced: false, last_receive: null, last_error: null },
            lldp: { state: 'LIVE', synced: true, last_receive: null, last_error: null },
            interface: { state: 'LIVE', last_receive: null, last_error: null },
          },
        },
      ]),
    )
    const [device] = await createNetstatexClient('http://nsx:8090').devices()
    expect(device!.domains!.isis!.synced).toBe(false)
    expect(device!.domains!.lldp!.synced).toBe(true)
    expect(device!.domains!.interface).not.toHaveProperty('synced')
  })

  test('test_createNetstatexClient_health_returnsCountsAndLatency', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        status: 'ok',
        version: 'v0.2.0-81',
        devices_total: 486,
        devices_live: 482,
        devices_stale: 4,
        devices_unknown: 0,
      }),
    )
    const health = await createNetstatexClient('http://nsx:8090').health()
    expect(health).toMatchObject({
      status: 'ok',
      version: 'v0.2.0-81',
      devicesTotal: 486,
      devicesLive: 482,
      devicesStale: 4,
      devicesUnknown: 0,
    })
    expect(typeof health.latencyMs).toBe('number')
    expect(health.latencyMs).toBeGreaterThanOrEqual(0)
  })

  test('test_createNetstatexClient_metricsCatalog_404ReturnsEmptyArray', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('not found', { status: 404 }))
    expect(await createNetstatexClient('http://nsx:8090').metricsCatalog()).toEqual([])
  })

  test('test_createNetstatexClient_promMetrics_404And503DegradeGracefully', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('busy', { status: 503 }))
    const res = await createNetstatexClient('http://nsx:8090').promMetrics()
    expect(res.available).toBe(false)
    if (!res.available) expect(res.reason).toContain('503')
  })

  test('test_createNetstatexClient_protocolCounts_stripsIpsAndHandles404', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/lldp')) {
        return Response.json([
          {
            device: 'r1',
            local_interface: 'et-0/0/0',
            remote_chassis_id: '00:11:22:33:44:55',
            remote_port_id: 'et-0/0/1',
            neighbor_state: 'PRESENT',
            unstable: true,
          },
          {
            device: 'r1',
            local_interface: 'et-0/0/1',
            remote_chassis_id: '00:11:22:33:44:66',
            remote_port_id: 'et-0/0/2',
            neighbor_state: 'REMOVED',
            unstable: false,
          },
        ])
      }
      if (u.endsWith('/links')) return Response.json([TOPOLOGY_LINK])
      if (u.endsWith('/isis/adjacencies')) return Response.json([TOPOLOGY_ISIS_ADJ])
      if (u.endsWith('/isis/topology')) return Response.json(TOPOLOGY_ISIS_TOPO)
      if (u.endsWith('/ospf/adjacencies')) return new Response('{}', { status: 404 })
      return new Response('{}', { status: 404 })
    })

    const counts = await createNetstatexClient('http://nsx:8090').protocolCounts()
    expect(counts.lldp).toEqual({
      available: true,
      devicesReporting: 1,
      neighborsPresent: 1,
      unstableNeighbors: 1,
      byDevice: { r1: 1 },
    })
    expect(counts.links).toEqual({ available: true, confirmed: 1, unconfirmed: 0, external: 0 })
    expect(counts.isis).toMatchObject({
      available: true,
      devicesReporting: 1,
      adjacenciesTotal: 1,
      adjacenciesUp: 1,
      adjacenciesDown: 0,
      lsdbSourcesLive: 1,
      lsdbSourcesTotal: 1,
      lsdbNodes: 1,
      lsdbLinks: 1,
      srNodeSids: 1,
    })
    expect(counts.ospf.available).toBe(false)

    const raw = JSON.stringify(counts)
    expect(raw).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
    expect(raw).not.toContain('00:11:22:33:44:55')
    expect(raw).not.toContain('2001:db8')
  })

  test('test_createNetstatexClient_events_redactsIpsInChangeAndNonNtpFieldsWhileKeepingOspfArea', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        events: [
          {
            seq: 1,
            timestamp: '2026-12-06T21:12:00Z',
            type: 'ntp',
            device: 'r1',
            field: 'system_peer',
            from: '10.99.99.1',
            to: '10.99.99.2',
            change: 'system_peer 10.99.99.1 -> 10.99.99.2',
          },
          {
            seq: 2,
            timestamp: '2026-12-06T21:12:10Z',
            type: 'device',
            device: 'r1',
            domain: 'interface',
            field: 'last_error',
            from: '',
            to: 'dial tcp 10.1.3.38:32767: i/o timeout',
            change: 'last_error: dial tcp [2001:db8::1]:32767: connection refused',
          },
          {
            seq: 3,
            timestamp: '2026-12-06T21:12:20Z',
            type: 'ospf',
            device: 'r1',
            field: 'area',
            from: '0.0.0.0',
            to: '0.0.0.10',
            change: 'area changed',
          },
        ],
        oldest: 1,
        newest: 3,
        gap: false,
      }),
    )

    const page = await createNetstatexClient('http://nsx:8090').events()
    const raw = JSON.stringify(page)
    expect(raw).not.toContain('10.99.99.1')
    expect(raw).not.toContain('10.99.99.2')
    expect(raw).not.toContain('10.1.3.38')
    expect(raw).not.toContain('2001:db8::1')
    expect(page.events[0]!.change).toBe('system_peer <redacted-addr> -> <redacted-addr>')
    expect(page.events[0]!.from).toBeUndefined()
    expect(page.events[1]!.to).toBe('dial tcp <redacted-addr>: i/o timeout')
    expect(page.events[2]!.from).toBe('0.0.0.0')
    expect(page.events[2]!.to).toBe('0.0.0.10')
  })

  test('test_createNetstatexClient_promMetrics_fetchThrowNeverLeaksInternalHostname', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('getaddrinfo ENOTFOUND internal-nsx.corp.local'))
    const res = await createNetstatexClient('http://internal-nsx.corp.local:8090').promMetrics()
    expect(res.available).toBe(false)
    if (!res.available) {
      expect(res.reason).not.toContain('internal-nsx')
      expect(res.reason).not.toContain('corp.local')
    }
  })

  test('test_siteTelemetryRoute_partialDeviceFailure_retainsLastGoodDeviceWithinGrace', async () => {
    vi.useFakeTimers()
    const netbox: NetBoxClient = {
      getSites: async () => [
        {
          id: '1',
          name: 'ams1',
          slug: 'ams1',
          region: null,
          latitude: 52.3,
          longitude: 4.9,
          status: 'active',
          physicalAddress: null,
          facility: null,
          role: null,
          rackCount: 1,
          deviceCount: 2,
          description: null,
          hasActiveDevices: true,
        },
      ],
      getCircuits: async () => [],
      getSiteRacks: async () => [
        {
          id: 'r1',
          name: 'cabinet_1',
          uHeight: 42,
          location: null,
          devices: [
            { id: '1', name: 'lf601', position: 1, face: 'front', roleName: 'leaf', roleColor: '000', uHeight: 1, model: 'm', manufacturer: 'Arista', isFullDepth: true, status: 'active', serial: null, assetTag: null, description: null, platform: 'arista_eos', primaryIp: null, oobIp: null },
            { id: '2', name: 'lf602', position: 2, face: 'front', roleName: 'leaf', roleColor: '000', uHeight: 1, model: 'm', manufacturer: 'Arista', isFullDepth: true, status: 'active', serial: null, assetTag: null, description: null, platform: 'arista_eos', primaryIp: null, oobIp: null },
          ],
        } as SiteRack,
      ],
      getSiteCables: async () => [],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      napalm: async () => ({}),
      getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
    }
    let failLf602 = false
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['lf601', 'lf602'],
      interfaces: async (name) => {
        if (name === 'lf602' && failLf602) throw new Error('transient timeout')
        return {
          Ethernet1: { rxBps: name === 'lf601' ? 1_000 : 2_000, txBps: 500, capacityBps: 1e10, stale: false },
        }
      },
      interfaceSnapshots: async () => ({}),
      descriptions: async () => ({}),
      lldp: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({ neighbors: [], peerGroups: [] }),
      promMetrics: async () => ({ available: false, reason: 'off', scrapeDurationMs: 0 }),
    }

    const app = buildApp({ netbox, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const r1 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1' })
    expect(r1.statusCode).toBe(200)
    expect(Object.keys(r1.json().devices).sort()).toEqual(['lf601', 'lf602'])

    // Advance past 1.5s site cache TTL & 2.5s device TTL, fail lf602 once (within 6s grace)
    vi.advanceTimersByTime(2_600)
    failLf602 = true
    const r2 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1' })
    expect(r2.statusCode).toBe(200)
    // lf602 must still be retained from last-good snapshot within bounded grace window
    expect(Object.keys(r2.json().devices).sort()).toEqual(['lf601', 'lf602'])
    expect(r2.json().devices.lf602.Ethernet1.rxBps).toBe(2_000)

    // Advance beyond 6s staleOnErrorMs grace (past 2.5s TTL + 6s): lf602 should now be dropped (no permanent stale lie)
    vi.advanceTimersByTime(6_500)
    const r3 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1' })
    expect(r3.statusCode).toBe(200)
    expect(Object.keys(r3.json().devices)).toEqual(['lf601'])
    vi.useRealTimers()
  })
})

describe('createNetstatexClient fabric EVPN, VXLAN, BGP & event redaction', () => {
  test('test_createNetstatexClient_evpnAndVxlan_projectRedactIpsPreserveNullsAndHandle404', async () => {
    let return404 = false
    let return500 = false
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (return500) return new Response('boom', { status: 500 })
      if (return404) return new Response('not found', { status: 404 })
      if (new URL(url).pathname === '/api/v1/evpn') {
        return Response.json([
          {
            device: 'ams1-bl1',
            telemetry_state: 'LIVE',
            vxlan_enabled: true,
            evi_count: 2,
            l2_vni_count: 1,
            l3_vni_count: 1,
            esi_count: 2,
            esi_down_count: 1,
            mac_count: null,
            ip_count: null,
            type2_routes: null,
            type3_routes: 14,
            type5_routes: null,
            instances: [
              {
                name: 'VLAN-100',
                vni: 10100,
                vlan: 100,
                vrf: null,
                route_distinguisher: '192.0.2.10:403',
                import_rts: ['65001:10100', '192.0.2.10:10100'],
                export_rts: ['65001:10100'],
                oper_state: 'UP',
              },
            ],
            esis: [
              {
                esi: '00:11:22:33:44:55:66:77:88:99',
                interface: 'Port-Channel10',
                oper_state: 'UP',
                designated_forwarder: true,
                redundancy_mode: 'ALL_ACTIVE',
              },
              {
                esi: '00:11:22:33:44:55:66:77:88:aa',
                interface: 'Port-Channel11',
                oper_state: 'DOWN',
                designated_forwarder: false,
                redundancy_mode: 'SINGLE_ACTIVE',
              },
            ],
          },
          {
            device: 'ams1-lf2',
            telemetry_state: 'UNKNOWN',
            evi_count: 0,
            l2_vni_count: 0,
            l3_vni_count: 0,
            esi_count: 0,
            esi_down_count: 0,
            instances: [],
            esis: [],
          },
        ])
      }
      if (new URL(url).pathname === '/api/v1/vxlan') {
        return Response.json([
          {
            device: 'ams1-bl1',
            telemetry_state: 'LIVE',
            interface: 'Vxlan1',
            oper_state: 'UP',
            admin_state: 'UP',
            source_interface: 'Loopback1',
            source_vtep: '192.0.2.10',
            udp_port: 4789,
            l2_vni_count: 1,
            l3_vni_count: 1,
            vni_down_count: 1,
            remote_vtep_count: 2,
            remote_vteps: ['192.0.2.11', '2001:db8::12'],
            tunnels: [],
            vnis: [
              { vni: 10100, type: 'l2', vlan: '100', vrf: null, oper_state: 'UP', flood_vtep_count: 2 },
              { vni: 50001, type: 'l3', vlan: null, vrf: 'VRF_ALPHA', oper_state: 'DOWN', flood_vtep_count: null },
            ],
          },
          {
            device: 'ams1-lf2',
            telemetry_state: 'STALE',
            interface: 'Vxlan1',
            oper_state: 'DOWN',
            source_vtep: '198.51.100.99',
            l2_vni_count: 0,
            l3_vni_count: 0,
            vni_down_count: 0,
            remote_vtep_count: 0,
            remote_vteps: [],
            tunnels: [],
            vnis: [],
          },
        ])
      }
      return new Response('not found', { status: 404 })
    })

    const client = createNetstatexClient('http://nsx:8090')
    const evpn = await client.evpn!()
    expect(evpn['ams1-bl1']).toEqual({
      eviCount: 2,
      l2VniCount: 1,
      l3VniCount: 1,
      macCount: null,
      type2Routes: null,
      type3Routes: 14,
      type5Routes: null,
      esiCount: 2,
      esiDownCount: 1,
      esis: [
        {
          esi: '00:11:22:33:44:55:66:77:88:99',
          interface: 'Port-Channel10',
          operState: 'UP',
          designatedForwarder: true,
          redundancyMode: 'ALL_ACTIVE',
        },
        {
          esi: '00:11:22:33:44:55:66:77:88:aa',
          interface: 'Port-Channel11',
          operState: 'DOWN',
          designatedForwarder: false,
          redundancyMode: 'SINGLE_ACTIVE',
        },
      ],
      stale: false,
    })
    expect(evpn['ams1-lf2']?.stale).toBe(true)
    expect(evpn['ams1-lf2']?.macCount).toBeNull()

    const vxlan = await client.vxlan!()
    expect(vxlan['ams1-bl1']).toEqual({
      interface: 'Vxlan1',
      operState: 'UP',
      sourceInterface: 'Loopback1',
      udpPort: 4789,
      l2VniCount: 1,
      l3VniCount: 1,
      vniDownCount: 1,
      remoteVtepCount: 2,
      dropPkts: null,
      vnis: [
        { vni: 10100, type: 'l2', vlan: '100', vrf: null, operState: 'UP', floodVtepCount: 2 },
        { vni: 50001, type: 'l3', vlan: null, vrf: 'VRF_ALPHA', operState: 'DOWN', floodVtepCount: null },
      ],
      stale: false,
    })
    expect(vxlan['ams1-lf2']?.stale).toBe(true)

    const combinedJson = JSON.stringify({ evpn, vxlan })
    expect(combinedJson).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)
    expect(combinedJson).not.toContain('2001:db8')
    expect(combinedJson).not.toContain('source_vtep')
    expect(combinedJson).not.toContain('remote_vteps')
    expect(combinedJson).not.toContain('route_distinguisher')

    return404 = true
    expect(await client.evpn!()).toEqual({})
    expect(await client.vxlan!()).toEqual({})

    return500 = true
    await expect(client.evpn!()).rejects.toThrow()
    await expect(client.vxlan!()).rejects.toThrow()
  })

  test('test_projectDeviceBgp_aggregatesVrfsRedactsIpsAndExcludesInactiveEvpn', () => {
    const base = {
      peer_as: 65100,
      local_as: 65001,
      peer_type: 'INTERNAL',
      peer_group: 'FABRIC',
      description: 'fabric peer',
      last_established: '2026-12-08T00:00:00Z',
      established_transitions: 1,
      last_update: '2026-12-08T00:00:00Z',
    }
    const neighbors: RawBgpNeighborDTO[] = [
      // EOS bl631 behavior: non-EVPN underlay peer emits L2VPN_EVPN with active: false, received: 0
      {
        ...base,
        device: 'bl631',
        network_instance: 'default',
        neighbor_address: '192.0.2.1',
        session_state: 'ESTABLISHED',
        afi_safis: {
          IPV4_UNICAST: { received: 100, accepted: 100, installed: 90, sent: 50, active: true },
          L2VPN_EVPN: { received: 0, accepted: 0, installed: 0, sent: 0, active: false },
        },
        telemetry_state: 'LIVE',
      },
      // Active EVPN overlay peer
      {
        ...base,
        device: 'bl631',
        network_instance: 'default',
        neighbor_address: '192.0.2.2',
        session_state: 'ESTABLISHED',
        afi_safis: {
          L2VPN_EVPN: { received: 250, accepted: 250, installed: 240, sent: 80, active: true },
        },
        telemetry_state: 'STALE',
      },
      // Legacy collector omitting `active` flag on L2VPN_EVPN
      {
        ...base,
        device: 'bl631',
        network_instance: 'default',
        neighbor_address: '2001:db8::3',
        session_state: 'IDLE',
        afi_safis: {
          L2VPN_EVPN: { received: 0, accepted: 0, installed: 0, sent: 0 },
        },
        telemetry_state: 'LIVE',
      },
      // Tenant VRFs unsorted in input; must sort default first then alphabetically
      {
        ...base,
        device: 'bl631',
        network_instance: 'VRF_ZULU',
        neighbor_address: '198.51.100.10',
        session_state: 'ACTIVE',
        afi_safis: {
          IPV4_UNICAST: { received: null, accepted: null, installed: null, sent: null },
        },
        telemetry_state: 'LIVE',
      },
      {
        ...base,
        device: 'bl631',
        network_instance: 'VRF_ALPHA',
        neighbor_address: '198.51.100.11',
        session_state: 'ESTABLISHED',
        afi_safis: {
          IPV4_UNICAST: { received: 40, accepted: 40, installed: 35, sent: 12, active: true },
        },
        telemetry_state: 'LIVE',
      },
      // Second device with ALL stale neighbors and null received counts
      {
        ...base,
        device: 'lf651',
        network_instance: 'DEFAULT',
        neighbor_address: '203.0.113.5',
        session_state: 'ESTABLISHED',
        afi_safis: {
          IPV4_UNICAST: { received: null, accepted: null, installed: null, sent: 5 },
        },
        telemetry_state: 'STALE',
      },
    ]

    const projected = projectDeviceBgp(neighbors)
    expect(projected.bl631).toEqual({
      established: 3,
      total: 5,
      down: 2,
      evpnEstablished: 1,
      evpnTotal: 2, // active:false peer MUST NOT be counted!
      prefixesReceived: 390, // 100 + 250 + 0 + 40
      stale: false, // mixed LIVE and STALE -> not stale
      vrfs: [
        {
          networkInstance: 'default',
          established: 2,
          total: 3,
          down: 1,
          prefixesReceived: 350,
          prefixesInstalled: 330,
          evpnEstablished: 1,
          evpnTotal: 2,
        },
        {
          networkInstance: 'VRF_ALPHA',
          established: 1,
          total: 1,
          down: 0,
          prefixesReceived: 40,
          prefixesInstalled: 35,
          evpnEstablished: 0,
          evpnTotal: 0,
        },
        {
          networkInstance: 'VRF_ZULU',
          established: 0,
          total: 1,
          down: 1,
          prefixesReceived: null,
          prefixesInstalled: null,
          evpnEstablished: 0,
          evpnTotal: 0,
        },
      ],
    })
    expect(projected.lf651).toEqual({
      established: 1,
      total: 1,
      down: 0,
      evpnEstablished: 0,
      evpnTotal: 0,
      prefixesReceived: null,
      stale: true,
      vrfs: [
        {
          networkInstance: 'DEFAULT',
          established: 1,
          total: 1,
          down: 0,
          prefixesReceived: null,
          prefixesInstalled: null,
          evpnEstablished: 0,
          evpnTotal: 0,
        },
      ],
    })

    const json = JSON.stringify(projected)
    expect(json).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)
    expect(json).not.toContain('2001:db8')
  })

  test('test_createNetstatexClient_events_redactsVxlanVtepAndEvpnIps', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        events: [
          {
            seq: 10,
            timestamp: '2026-12-08T10:00:00Z',
            type: 'vxlan',
            domain: 'vxlan',
            device: 'bl631',
            interface: 'Vxlan1',
            neighbor_id: '198.51.100.55',
            entity: '198.51.100.55',
            detail: 'remote VTEP 198.51.100.55 appeared',
            change: 'appeared 198.51.100.55',
            field: 'vtep_appeared',
            to: '198.51.100.55',
          },
          {
            seq: 11,
            timestamp: '2026-12-08T10:01:00Z',
            type: 'vxlan',
            domain: 'vxlan',
            device: 'bl631',
            interface: '2001:db8::55',
            neighbor_id: '2001:db8::55',
            change: 'disappeared',
            field: 'vtep_disappeared',
            from: '2001:db8::55',
          },
          {
            seq: 12,
            timestamp: '2026-12-08T10:02:00Z',
            type: 'evpn',
            domain: 'evpn',
            device: 'bl631',
            interface: 'EVI-100',
            change: 'changed RD 192.0.2.10:100',
            field: 'evi_state',
            from: 'UP',
            to: 'DOWN',
          },
        ],
        oldest: 10,
        newest: 12,
        gap: false,
      }),
    )

    const page = await createNetstatexClient('http://nsx:8090').events()
    const raw = JSON.stringify(page)
    expect(raw).not.toContain('198.51.100.55')
    expect(raw).not.toContain('2001:db8::55')
    expect(raw).not.toContain('192.0.2.10')
    expect(raw).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)
    expect(raw).not.toContain('2001:db8')
    expect(page.events).toHaveLength(3)
  })

  test('test_createNetstatexClient_vxlan_trimsOperStateAndDropsWhitespaceOnly', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([
        {
          device: 'ams1-lf1',
          telemetry_state: 'LIVE',
          interface: 'Vxlan1',
          oper_state: '   ',
          l2_vni_count: 1,
          l3_vni_count: 0,
          vni_down_count: 0,
          remote_vtep_count: 0,
          vnis: [],
        },
        {
          device: 'ams1-lf2',
          telemetry_state: 'LIVE',
          interface: 'Vxlan1',
          oper_state: ' UP ',
          l2_vni_count: 1,
          l3_vni_count: 0,
          vni_down_count: 0,
          remote_vtep_count: 0,
          vnis: [],
        },
      ]),
    )
    const vxlan = await createNetstatexClient('http://nsx:8090').vxlan!()
    expect(vxlan['ams1-lf1']?.operState).toBeNull()
    expect(vxlan['ams1-lf2']?.operState).toBe('UP')
  })

  test('test_siteDevicesSummaryAndDetail_shareBgpProjectionAndSiteCacheWithin5sTtl', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let bgpProjectionReads = 0
    let factsReads = 0
    let hwSensorReads = 0

    const neighbor: RawBgpNeighborDTO = {
      device: 'edge-router-1',
      network_instance: 'default',
      neighbor_address: '192.0.2.10',
      peer_as: 65100,
      local_as: 65001,
      peer_type: 'INTERNAL',
      peer_group: 'EVPN',
      description: 'evpn peer',
      session_state: 'ESTABLISHED',
      last_established: null,
      established_transitions: 0,
      afi_safis: { L2VPN_EVPN: { received: 40, accepted: 40, installed: 40, sent: 10, active: true } },
      telemetry_state: 'LIVE',
      last_update: '2026-12-08T00:00:00Z',
    }
    Object.defineProperty(neighbor, 'network_instance', {
      enumerable: true,
      get() {
        bgpProjectionReads++
        return 'default'
      },
    })

    const rawDevice = {
      name: 'edge-router-1',
      platform: 'arista-eos',
      stale: false,
      lldpLive: true,
    }
    Object.defineProperty(rawDevice, 'facts', {
      enumerable: true,
      get() {
        factsReads++
        return null
      },
    })

    const rawHw = {
      totalPowerW: 200,
      powerCapacityW: 800,
      maxTempC: 42,
      psuFaultCount: 0,
      fanFaultCount: 0,
      tempAlarmCount: 0,
      psus: [],
      fans: [],
      stale: false,
    }
    Object.defineProperty(rawHw, 'tempSensors', {
      enumerable: true,
      get() {
        hwSensorReads++
        return [{ name: 'Inlet', instantC: 24, alarm: false }]
      },
    })

    const bgpSpy = vi.fn(async () => ({ neighbors: [neighbor], peerGroups: [] }))
    const devicesSpy = vi.fn(async () => [rawDevice as never])
    const hardwareSpy = vi.fn(async () => ({ 'edge-router-1': rawHw as never }))
    const evpnSpy = vi.fn(async () => ({
      'edge-router-1': {
        eviCount: 1,
        l2VniCount: 1,
        l3VniCount: 0,
        macCount: 10,
        type2Routes: 20,
        type3Routes: 2,
        type5Routes: 0,
        esiCount: 1,
        esiDownCount: 0,
        esis: [{ esi: '00:11:22:33:44:55:66:77:88:99', interface: 'Port-Channel10', operState: 'UP', designatedForwarder: true, redundancyMode: 'ALL_ACTIVE' }],
        stale: false,
      },
    }))
    const vxlanSpy = vi.fn(async () => ({
      'edge-router-1': {
        interface: 'Vxlan1',
        operState: 'UP',
        sourceInterface: 'Loopback1',
        udpPort: 4789,
        l2VniCount: 1,
        l3VniCount: 0,
        vniDownCount: 0,
        remoteVtepCount: 2,
        dropPkts: null,
        vnis: [{ vni: 10100, type: 'l2' as const, vlan: '100', vrf: null, operState: 'UP', floodVtepCount: 2 }],
        stale: false,
      },
    }))

    const netstatex = fakeNetstatex({
      bgp: bgpSpy,
      devices: devicesSpy,
      hardware: hardwareSpy,
      evpn: evpnSpy,
      vxlan: vxlanSpy,
    })

    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await warm(app)

    // Concurrent ?view=summary polls share one build & projection
    const [sum1, sum2] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices?view=summary' }),
      app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices?view=summary' }),
    ])
    expect(sum1.statusCode).toBe(200)
    expect(sum2.statusCode).toBe(200)
    expect(sum1.json().devices['edge-router-1'].vxlan.vnis).toBeUndefined()

    // Subsequent sequential ?view=summary and :device within 5s reuse cached summary & site telemetry
    const sum3 = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices?view=summary' })
    expect(sum3.statusCode).toBe(200)
    expect(hwSensorReads).toBe(1)
    expect(factsReads).toBe(1)

    const devRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1' })
    expect(devRes.statusCode).toBe(200)
    expect(devRes.json().device.vxlan.vnis).toHaveLength(1)
    expect(devRes.json().device.bgp.vrfs).toHaveLength(1)
    expect(devRes.json().device.evpn.esis).toHaveLength(1)
    // Detail hit reuses cached loadSiteDevicesTelemetry (factsReads stays 1; Fastify JSON.stringify reads tempSensors once)
    expect(factsReads).toBe(1)
    expect(hwSensorReads).toBe(2)

    // fabric-index and /alarms reuse the cached projected fleet BGP map without re-projecting
    const fabricRes = await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/fabric-index' })
    const alarmsRes = await app.inject({ method: 'GET', url: '/api/telemetry/alarms' })
    expect(fabricRes.statusCode).toBe(200)
    expect(alarmsRes.statusCode).toBe(200)

    expect(bgpSpy).toHaveBeenCalledTimes(1)
    expect(devicesSpy).toHaveBeenCalledTimes(1)
    expect(bgpProjectionReads).toBe(1)
    // /api/telemetry/alarms inspects hw.tempSensors once to detect threshold breaches & attach tempGauges
    expect(hwSensorReads).toBe(3)

    // Still within 5s TTL (+4_000 ms) -> still cached
    vi.setSystemTime(Date.now() + 4_000)
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices?view=summary' })
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices/edge-router-1' })
    expect(bgpSpy).toHaveBeenCalledTimes(1)
    expect(bgpProjectionReads).toBe(1)
    expect(factsReads).toBe(2)
    expect(hwSensorReads).toBe(4)

    // Past 5s TTL (+1_001 ms) -> BGP & site devices caches expire and refresh once
    vi.setSystemTime(Date.now() + 1_001)
    await app.inject({ method: 'GET', url: '/api/telemetry/sites/site-a/devices?view=summary' })
    expect(bgpSpy).toHaveBeenCalledTimes(2)
    expect(devicesSpy).toHaveBeenCalledTimes(1)
    expect(bgpProjectionReads).toBe(2)
    expect(factsReads).toBe(3)
    expect(hwSensorReads).toBe(5)

    await app.close()
  })
})

describe('netstatex lightweight query views and fallbacks', () => {
  test('test_netstatex_evpn_usesSummaryQueryAndHandlesFullFallback', async () => {
    const requestedUrls: string[] = []
    let mode: 'summary' | 'full' = 'summary'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requestedUrls.push(url)
      if (mode === 'summary') {
        return Response.json([
          {
            device: 'ams1-bl1',
            telemetry_state: 'LIVE',
            vxlan_enabled: true,
            evi_count: 4,
            l2_vni_count: 3,
            l3_vni_count: 1,
            esi_count: 1,
            esi_down_count: 0,
            mac_count: 120,
            type2_routes: 200,
            type3_routes: 12,
            type5_routes: 40,
            instances: [],
            esis: [
              {
                esi: '00:11:22:33:44:55:66:77:88:99',
                interface: 'Port-Channel10',
                oper_state: 'UP',
                designated_forwarder: true,
                redundancy_mode: 'ALL_ACTIVE',
              },
            ],
          },
        ])
      }
      return Response.json([
        {
          device: 'ams1-bl1',
          telemetry_state: 'LIVE',
          evi_count: 4,
          l2_vni_count: 3,
          l3_vni_count: 1,
          esi_count: 1,
          esi_down_count: 0,
          instances: [
            {
              name: 'VLAN-100',
              vni: 10100,
              route_distinguisher: '192.0.2.10:100',
              import_rts: ['192.0.2.10:10100'],
            },
          ],
          esis: [
            {
              esi: '00:11:22:33:44:55:66:77:88:99',
              interface: 'Port-Channel10',
              oper_state: 'UP',
              designated_forwarder: true,
              redundancy_mode: 'ALL_ACTIVE',
            },
          ],
        },
      ])
    })

    const client = createNetstatexClient('http://nsx:8090')
    const summaryResult = await client.evpn!()
    expect(requestedUrls[0]).toBe('http://nsx:8090/api/v1/evpn?summary=true')
    expect(summaryResult['ams1-bl1']).toMatchObject({
      eviCount: 4,
      l2VniCount: 3,
      l3VniCount: 1,
      macCount: 120,
      esiCount: 1,
      stale: false,
    })

    // Older collector ignores ?summary=true and sends full instances[] with IP-formatted RDs
    mode = 'full'
    const fallbackResult = await client.evpn!()
    expect(requestedUrls[1]).toBe('http://nsx:8090/api/v1/evpn?summary=true')
    expect(fallbackResult['ams1-bl1']).toEqual(
      expect.objectContaining({ eviCount: 4, esiCount: 1, stale: false }),
    )
    expect(JSON.stringify(fallbackResult)).not.toContain('192.0.2.10')
  })

  test('test_netstatex_vxlan_usesSummaryForStatusAndDeduplicatedForSite', async () => {
    const requestedUrls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      requestedUrls.push(`${url.pathname}${url.search}`)
      if (url.searchParams.get('summary') === 'true') {
        return Response.json([
          {
            device: 'ams1-bl1',
            telemetry_state: 'LIVE',
            interface: 'Vxlan1',
            oper_state: 'UP',
            source_interface: 'Loopback1',
            source_vtep: '192.0.2.10',
            udp_port: 4789,
            l2_vni_count: 2,
            l3_vni_count: 1,
            vni_down_count: 1,
            remote_vtep_count: 3,
            remote_vteps: ['192.0.2.11'],
            tunnels: [],
            vnis: [],
          },
        ])
      }
      return Response.json([
        {
          device: 'ams1-bl1',
          telemetry_state: 'LIVE',
          interface: 'Vxlan1',
          oper_state: 'UP',
          source_interface: 'Loopback1',
          source_vtep: '192.0.2.10',
          udp_port: 4789,
          l2_vni_count: 1,
          l3_vni_count: 0,
          vni_down_count: 0,
          remote_vtep_count: 2,
          remote_vteps: ['192.0.2.11'],
          tunnels: [],
          vnis: [{ vni: 10100, type: 'l2', vlan: '100', vrf: null, oper_state: 'UP', flood_vtep_count: 2 }],
        },
      ])
    })

    const client = createNetstatexClient('http://nsx:8090')
    const statusView = await client.vxlan!({ summary: true })
    const siteView = await client.vxlan!()
    const filteredView = await client.vxlan!({ devices: [' ams1-bl1 ', ' ', 'ams1-lf1'] })

    expect(requestedUrls).toEqual([
      '/api/v1/vxlan?summary=true',
      '/api/v1/vxlan?include_tunnels=false',
      '/api/v1/vxlan?include_tunnels=false&devices=ams1-bl1%2Cams1-lf1',
    ])
    expect(statusView['ams1-bl1']?.vnis).toEqual([])
    expect(statusView['ams1-bl1']?.l2VniCount).toBe(2)
    expect(siteView['ams1-bl1']?.vnis).toHaveLength(1)
    expect(filteredView['ams1-bl1']?.vnis).toHaveLength(1)
    expect(JSON.stringify({ statusView, siteView })).not.toContain('192.0.2.')
  })

  test('test_netstatex_bgp_supportsDeviceFilterAndSummaryFallbackOnOldCollector', async () => {
    const requestedUrls: string[] = []
    let summaryMode: 'ok' | 'empty' | '404' | '500' = 'ok'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input))
      requestedUrls.push(`${url.pathname}${url.search}`)
      if (url.pathname === '/api/v1/bgp/summary') {
        if (summaryMode === '404') return new Response('not found', { status: 404 })
        if (summaryMode === '500') return new Response('boom', { status: 500 })
        if (summaryMode === 'empty') return Response.json([])
        return Response.json([
          {
            device: 'ams1-rt1',
            telemetry_state: 'LIVE',
            peer_count: 3,
            established_count: 2,
            down_count: 1,
            prefixes_received: 900_000,
            prefixes_accepted: 890_000,
            prefixes_installed: 850_000,
            prefixes_sent: 250,
            notifications_received: 2,
            notifications_sent: 1,
            queue_input: 0,
            queue_output: 4,
            last_update: '2026-12-23T10:00:00Z',
          },
        ])
      }
      if (url.pathname === '/api/v1/bgp/peer-groups') {
        return Response.json([])
      }
      if (url.pathname === '/api/v1/bgp/neighbors') {
        return Response.json([
          {
            device: 'zrh1-rt1',
            network_instance: 'INET',
            neighbor_address: '198.51.100.1',
            peer_type: 'EXTERNAL',
            session_state: 'ESTABLISHED',
            telemetry_state: 'LIVE',
            notifications_received: 1,
            notifications_sent: 0,
            queue_input: 0,
            queue_output: 2,
            afi_safis: {
              IPV4_UNICAST: { received: 100, accepted: 95, installed: 90, sent: 5, active: true },
              L2VPN_EVPN: { received: 999, accepted: 999, installed: 999, sent: 99, active: false },
            },
            last_update: '2026-12-23T09:59:00Z',
          },
          {
            device: 'ams1-rt1',
            network_instance: 'INET',
            neighbor_address: '198.51.100.2',
            peer_type: 'INTERNAL',
            peer_as: 65001,
            local_as: 65001,
            session_state: 'IDLE',
            telemetry_state: 'STALE',
            afi_safis: {},
            last_update: '2026-12-23T09:58:00Z',
          },
          {
            device: 'zrh1-rt1',
            network_instance: 'INET',
            neighbor_address: '198.51.100.3',
            peer_as: 64500,
            local_as: 65001,
            session_state: 'ACTIVE',
            telemetry_state: 'STALE',
            notifications_received: 2,
            notifications_sent: 1,
            queue_input: 1,
            queue_output: 0,
            afi_safis: {
              IPV6_UNICAST: { received: 50, accepted: 50, installed: 40, sent: 3, active: true },
            },
            last_update: '2026-12-23T10:01:00Z',
          },
        ])
      }
      return new Response('not found', { status: 404 })
    })

    const client = createNetstatexClient('http://nsx:8090')

    await client.bgp()
    expect(requestedUrls.slice(0, 2)).toEqual(['/api/v1/bgp/neighbors', '/api/v1/bgp/peer-groups'])

    requestedUrls.length = 0
    await client.bgp({ devices: [' ams1-rt1 ', '', 'zrh1-rt1'], networkInstance: ' INET ' })
    expect(requestedUrls).toEqual([
      '/api/v1/bgp/neighbors?devices=ams1-rt1%2Czrh1-rt1&network_instance=INET',
      '/api/v1/bgp/peer-groups',
    ])

    // New collector /bgp/summary
    requestedUrls.length = 0
    const summary = await client.bgpSummary!()
    expect(requestedUrls).toEqual(['/api/v1/bgp/summary'])
    expect(summary).toEqual([
      {
        device: 'ams1-rt1',
        telemetryState: 'LIVE',
        peerCount: 3,
        establishedCount: 2,
        downCount: 1,
        prefixesReceived: 900_000,
        prefixesAccepted: 890_000,
        prefixesInstalled: 850_000,
        prefixesSent: 250,
        notificationsReceived: 2,
        notificationsSent: 1,
        queueInput: 0,
        queueOutput: 4,
        lastUpdate: '2026-12-23T10:00:00Z',
      },
    ])

    // 200 [] on new collector does NOT fall back to /bgp/neighbors
    summaryMode = 'empty'
    requestedUrls.length = 0
    expect(await client.bgpSummary!()).toEqual([])
    expect(requestedUrls).toEqual(['/api/v1/bgp/summary'])

    // Older collector returns 404 -> falls back cleanly to /bgp/neighbors, sorted, IPs stripped
    summaryMode = '404'
    requestedUrls.length = 0
    const fallback = await client.bgpSummary!()
    expect(requestedUrls).toEqual(['/api/v1/bgp/summary', '/api/v1/bgp/neighbors'])
    expect(fallback).toEqual([
      {
        device: 'ams1-rt1',
        telemetryState: 'STALE',
        peerCount: 1,
        establishedCount: 0,
        downCount: 1,
        externalPeers: 0,
        nonZeroQueues: 0,
        prefixesReceived: null,
        prefixesAccepted: null,
        prefixesInstalled: null,
        prefixesSent: null,
        notificationsReceived: null,
        notificationsSent: null,
        queueInput: null,
        queueOutput: null,
        lastUpdate: '2026-12-23T09:58:00Z',
      },
      {
        device: 'zrh1-rt1',
        telemetryState: 'LIVE',
        peerCount: 2,
        establishedCount: 1,
        downCount: 1,
        externalPeers: 2,
        nonZeroQueues: 2,
        prefixesReceived: 150,
        prefixesAccepted: 145,
        prefixesInstalled: 130,
        prefixesSent: 8,
        notificationsReceived: 3,
        notificationsSent: 1,
        queueInput: 1,
        queueOutput: 2,
        lastUpdate: '2026-12-23T10:01:00Z',
      },
    ])
    expect(JSON.stringify(fallback)).not.toContain('198.51.100.')

    // 500 on /bgp/summary must reject (not silently fall back)
    summaryMode = '500'
    await expect(client.bgpSummary!()).rejects.toThrow('HTTP 500')
  })

  test('test_netstatex_bgpSummary_nonArrayPayload_rejects', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}))
    const client = createNetstatexClient('http://nsx:8090')
    await expect(client.bgpSummary!()).rejects.toThrow('netstatex /bgp/summary returned non-array payload')
  })
})
