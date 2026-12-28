import { afterEach, describe, expect, test, vi } from 'vitest'
import { buildApp } from '../src/app'
import { createNetstatexClient, type CollectorDeviceRecord, type NetstatexClient } from '../src/netstatex'
import { createPrometheusClient, type PrometheusClient } from '../src/prometheus'
import type { NetBoxClient, NetBoxSite, SiteRack } from '../src/netbox'
import { assembleSystemStatus } from '../src/status'
import { adaptCollectorStats, type ParsedNetstatexPromMetrics, type RawCollectorStatsDTO } from '../src/netstatex-metrics'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const DEVICE_META = {
  roleName: 'Leaf',
  roleColor: '00ff00',
  model: 'DCS-7050SX3',
  manufacturer: 'Arista',
  isFullDepth: true,
  uHeight: 1,
  position: 1,
  face: 'front' as const,
  status: 'active',
  serial: 'SN-EXPECTED-1',
  assetTag: null,
  description: null,
  oobIp: null,
  primaryIp: null,
  platform: 'arista-eos',
}

const SITES: NetBoxSite[] = [
  {
    id: '1',
    name: 'ams1',
    latitude: 52.37,
    longitude: 4.89,
    region: 'EU',
    status: 'ACTIVE',
    physicalAddress: null,
    facility: null,
    role: null,
    rackCount: 1,
    deviceCount: 2,
    hasActiveDevices: true,
  },
]

const RACKS: SiteRack[] = [
  {
    id: 'r1',
    name: 'R1',
    uHeight: 42,
    location: null,
    devices: [
      { id: '10', name: 'ams1-lf1', ...DEVICE_META },
      { id: '11', name: 'ams1-rt1', ...DEVICE_META, model: 'MX204', serial: 'SN-RT-1' },
    ],
  },
]

function fakeNetbox(overrides: Partial<NetBoxClient> = {}): NetBoxClient {
  return {
    getSites: async () => SITES,
    getCircuits: async () => [],
    getSiteRacks: async () => RACKS,
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id, method) => ({ [method]: {} }),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
    ...overrides,
  }
}

function makeParsedProm(): ParsedNetstatexPromMetrics {
  return {
    startTimeSeconds: 1_700_000_000,
    rssBytes: 342 * 1024 * 1024,
    virtualBytes: 1024 ** 3,
    heapAllocBytes: 120 * 1024 * 1024,
    heapInuseBytes: 148 * 1024 * 1024,
    heapSysBytes: 200 * 1024 * 1024,
    goroutines: 1940,
    threads: 14,
    openFds: 524,
    maxFds: 65536,
    cpuSecondsTotal: 500,
    gcCount: 200,
    gcAvgPauseMs: 0.8,
    updatesTotal: 1_000_000,
    decodeErrorsTotal: 0,
    unmappedTotal: 50_000,
    prefilteredTotal: 5_000_000,
    wsClients: 2,
    reconnectsTotal: 5,
    reconnectsByDevice: { 'ams1-lf1': 5 },
    familySeriesCounts: {
      network_interface_oper_state: 48,
      network_optics_present: 24,
      network_bgp_session_state: 10,
      network_hardware_psu_fault: 4,
    },
    totalSeries: 1000,
    byDevice: {
      'ams1-lf1': {
        ifTotal: 48,
        ifOperUp: 30,
        ifStale: 2,
        rxBps: 10_000_000_000,
        txBps: 12_000_000_000,
        capacityBps: 480_000_000_000,
        rxPps: 1_000_000,
        txPps: 1_200_000,
        lagTotal: 4,
        lagDegraded: 1,
        fcsActivePorts: 1,
        errorSum: 10,
        discardSum: 2,
        opticsPresent: 24,
        opticsRxLos: 1,
        opticsTxFault: 0,
        opticsDomAlarms: 2,
        opticsDomWarnings: 3,
        opticsMaxTempC: 51.5,
        opticsFecUncorrectablePorts: 1,
      },
    },
  }
}

function fakeNetstatex(overrides: Partial<NetstatexClient> = {}): NetstatexClient {
  const collectorDevices: CollectorDeviceRecord[] = [
    {
      name: 'ams1-lf1',
      platform: 'arista-eos',
      stale: true,
      lldpLive: true,
      domains: {
        interface: {
          state: 'STALE',
          lastReceive: '2026-12-06T21:10:00Z',
          lastError: 'dial tcp <redacted-addr>: i/o timeout',
          lastErrorTime: '2026-12-06T21:12:00Z',
        },
        lldp: { state: 'LIVE', lastReceive: '2026-12-06T21:12:50Z', lastError: null, lastErrorTime: null },
      },
      facts: {
        hostname: 'ams1-lf1',
        softwareVersion: '4.34.5M',
        bootTime: new Date(Date.now() - 3600_000).toISOString(),
        lastConfigChange: null,
        clockSkewSeconds: 0.015,
        vendor: 'Arista',
        model: 'DCS-7050SX3',
        serialNo: 'SN-DRIFT-SECRET',
        hardwareVersion: null,
        description: null,
        lastRebootReason: null,
        lastRebootTime: null,
      },
    },
    {
      name: 'lab-extra-01',
      platform: 'arista-eos',
      stale: false,
      lldpLive: true,
      domains: {
        interface: { state: 'LIVE', lastReceive: '2026-12-06T21:12:50Z', lastError: null, lastErrorTime: null },
      },
      facts: null,
    },
  ]

  return {
    deviceNames: vi.fn(async () => ['ams1-lf1', 'lab-extra-01']),
    interfaces: vi.fn(async () => ({})),
    interfaceSnapshots: vi.fn(async () => ({})),
    descriptions: vi.fn(async () => ({})),
    topology: vi.fn(async () => ({ facts: [], nodeSids: {} })),
    bgp: vi.fn(async () => ({
      neighbors: [
        {
          device: 'ams1-rt1',
          network_instance: 'INET',
          neighbor_address: '198.51.100.1',
          peer_as: 64500,
          local_as: 65001,
          peer_type: 'EXTERNAL',
          peer_group: 'TRANSIT',
          description: 'Transit A',
          session_state: 'ESTABLISHED',
          last_established: '2026-12-01T00:00:00Z',
          established_transitions: 1,
          notifications_received: 2,
          notifications_sent: 1,
          queue_input: 0,
          queue_output: 3,
          afi_safis: { ipv4_unicast: { received: 900_000, accepted: 900_000, installed: 850_000, sent: 100 } },
          telemetry_state: 'LIVE',
          last_update: '2026-12-06T21:12:00Z',
        },
        {
          device: 'ams1-rt1',
          network_instance: 'INET',
          neighbor_address: '198.51.100.2',
          peer_as: 64501,
          local_as: 65001,
          peer_type: 'EXTERNAL',
          peer_group: 'TRANSIT',
          description: 'Transit B',
          session_state: 'IDLE',
          last_established: null,
          established_transitions: 5,
          notifications_received: 1,
          notifications_sent: 0,
          queue_input: 0,
          queue_output: 0,
          afi_safis: {} as Record<string, { received: number | null; accepted: number | null; installed: number | null; sent: number | null }>,
          telemetry_state: 'LIVE',
          last_update: '2026-12-06T21:12:00Z',
        },
      ],
      peerGroups: [],
    })),
    devices: vi.fn(async () => collectorDevices),
    hardware: vi.fn(async () => ({
      'ams1-lf1': {
        totalPowerW: 250,
        powerCapacityW: 1100,
        maxTempC: 46,
        psuFaultCount: 1,
        fanFaultCount: 0,
        tempAlarmCount: 0,
        psus: [{ name: 'PSU1', operStatus: 'ACTIVE', capacityW: 1100, inputPowerW: 250, outputPowerW: 230, inputVoltageV: 230, outputVoltageV: 12, fault: true }],
        fans: [{ name: 'FAN1', operStatus: 'OK', speedRpm: 4000, fault: false }],
        tempSensors: [{ name: 'CPU', instantC: 46, alarm: false }],
        stale: false,
      },
    })),
    bfd: vi.fn(async () => ({
      'ams1-rt1': {
        'et-0/0/0': {
          state: 'UP',
          localDiag: 'NO_DIAGNOSTIC',
          failureTransitions: 2,
          lastFailureTime: null,
          protocols: ['isis'],
          stale: false,
        },
        'et-0/0/1': {
          state: 'DOWN',
          localDiag: 'CONTROL_DETECTION_TIME_EXPIRED',
          failureTransitions: 4,
          lastFailureTime: '2026-12-06T21:00:00Z',
          protocols: ['bgp'],
          stale: false,
        },
      },
    })),
    events: vi.fn(async () => ({
      events: [{ seq: 10, timestamp: '2026-12-06T21:12:51Z', type: 'device', device: 'ams1-lf1', domain: 'interface', change: 'telemetry_state LIVE -> STALE' }],
      oldest: 1,
      newest: 10,
      gap: false,
    })),
    resources: vi.fn(async () => ({
      'ams1-lf1': {
        cpuTotalPct: 20,
        componentCpus: [],
        memory: { totalBytes: 8_000_000_000, reservedBytes: null, usedBytes: 3_200_000_000, freeBytes: 4_800_000_000, utilizationPct: 40 },
        stale: false,
      },
    })),
    alarms: vi.fn(async () => ({
      'ams1-lf1': [
        { id: 'a1', resource: 'PSU1', severity: 'CRITICAL' as const, text: 'PSU fault', typeId: null, timeCreated: null, stale: false },
      ],
    })),
    ntp: vi.fn(async () => ({
      'ams1-lf1': {
        enabled: true,
        synchronized: true,
        stratum: 2,
        offsetSeconds: 0.005,
        rootDelaySeconds: 0.01,
        rootDispersionSeconds: 0.02,
        serversTotal: 2,
        serversReachable: 2,
        stale: false,
      },
    })),
    health: vi.fn(async () => ({
      status: 'ok',
      version: 'v0.2.0-81',
      devicesTotal: 2,
      devicesLive: 1,
      devicesStale: 1,
      devicesUnknown: 0,
      latencyMs: 3,
    })),
    metricsCatalog: vi.fn(async () => [
      { name: 'interface.rx_bps', domain: 'interface', kind: 'gauge', unit: 'bps', description: 'RX bps' },
    ]),
    promMetrics: vi.fn(async () => ({ available: true as const, parsed: makeParsedProm(), scrapeDurationMs: 42 })),
    protocolCounts: vi.fn(async () => ({
      lldp: { available: true, devicesReporting: 1, neighborsPresent: 14, unstableNeighbors: 1, byDevice: { 'ams1-lf1': 14 } },
      links: { available: true, confirmed: 10, unconfirmed: 2, external: 3 },
      isis: {
        available: true,
        devicesReporting: 1,
        adjacenciesTotal: 4,
        adjacenciesUp: 4,
        adjacenciesDown: 0,
        lsdbSourcesLive: 1,
        lsdbSourcesTotal: 1,
        lsdbNodes: 10,
        lsdbLinks: 20,
        srNodeSids: 10,
        byDevice: { 'ams1-rt1': { up: 4, total: 4 } },
      },
      ospf: { available: false, devicesReporting: 0, adjacenciesTotal: 0, adjacenciesUp: 0, adjacenciesDown: 0, byDevice: {} },
    })),
    ...overrides,
  }
}

describe('Prometheus catalogStats', () => {
  test('test_createPrometheusClient_catalogStats_countsCollectedDevices', async () => {
    const mockFetch = vi.fn(async (url: RequestInfo | URL) => {
      expect(new URL(String(url)).searchParams.get('query')).toBe('count by (device) (network_interface_rx_bytes_total)')
      return Response.json({
        status: 'success',
        data: { result: ['dev1', 'dev2'].map((device) => ({ metric: { device }, value: [1, '10'] })) },
      })
    }) as unknown as typeof fetch

    const prom = createPrometheusClient('http://prom:9090', { fetch: mockFetch })
    expect(await prom.catalogStats!()).toEqual({ devices: 2 })
  })
})

describe('GET /api/status/summary', () => {
  test('test_statusSummaryRoute_closedStatusPage_neverScrapesMetricsOrBulkEndpoints', async () => {
    const netstatex = fakeNetstatex()
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const res = await app.inject({ method: 'GET', url: '/api/status/summary' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.overall).toBe('degraded')
    expect(body.collector).toMatchObject({
      configured: true,
      reachable: true,
      version: 'v0.2.0-81',
      devicesTotal: 2,
      devicesLive: 1,
      devicesStale: 1,
    })
    expect(body.sot).toMatchObject({
      backend: 'netbox',
      indexedSites: 1,
      totalSites: 1,
      indexedDevices: 2,
    })
    expect(netstatex.health).toHaveBeenCalledTimes(1)
    expect(netstatex.promMetrics).not.toHaveBeenCalled()
    expect(netstatex.bgp).not.toHaveBeenCalled()
    expect(netstatex.events).not.toHaveBeenCalled()
    expect(netstatex.resources).not.toHaveBeenCalled()
    expect(netstatex.alarms).not.toHaveBeenCalled()
    expect(netstatex.ntp).not.toHaveBeenCalled()
    expect(netstatex.protocolCounts).not.toHaveBeenCalled()
    expect(netstatex.devices).not.toHaveBeenCalled()
  })

  test('test_statusSummaryRoute_cachesFor15Seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const netstatex = fakeNetstatex()
    const app = buildApp({ netbox: fakeNetbox(), netstatex })

    await app.inject({ method: 'GET', url: '/api/status/summary' })
    await app.inject({ method: 'GET', url: '/api/status/summary' })
    expect(netstatex.health).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 15_001)
    await app.inject({ method: 'GET', url: '/api/status/summary' })
    expect(netstatex.health).toHaveBeenCalledTimes(2)
  })
})

describe('GET /api/status', () => {
  test('test_statusAndSiteTelemetryRoutes_typeNameDiffersButPartNumberMatches_noModelDrift', async () => {
    // The inventory names the type freely; its part number is what the device reports (DCS-7050SX3).
    const racks: SiteRack[] = [
      {
        ...RACKS[0]!,
        devices: [{ id: '10', name: 'ams1-lf1', ...DEVICE_META, model: 'leaf_48x25g', partNumber: 'DCS-7050SX3-48YC8-R' }],
      },
    ]
    const app = buildApp({ netbox: fakeNetbox({ getSiteRacks: async () => racks }), netstatex: fakeNetstatex() })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const status = (await app.inject({ method: 'GET', url: '/api/status' })).json()
    expect(status.reconciliation.modelDrift).toBe(0)
    expect(status.devices.find((d: { name: string }) => d.name === 'ams1-lf1').drift).not.toContain('model')

    const site = (await app.inject({ method: 'GET', url: '/api/telemetry/sites/ams1/devices' })).json()
    expect(site.devices['ams1-lf1'].facts.drift.modelDrift).toBe(false)
  })

  test('test_statusRoute_fullAssembly_computesRollupsReconciliationAndNeverLeaksSensitiveFields', async () => {
    const netstatex = fakeNetstatex()
    const prometheus: PrometheusClient = {
      resolveDevice: async () => null,
      queryTargets: async () => {
        throw new Error('unused')
      },
      catalogStats: async () => ({ devices: 571 }),
    }
    const app = buildApp({ netbox: fakeNetbox(), netstatex, prometheus })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    const body = res.json()

    expect(body.overall).toBe('degraded')
    expect(body.collectorPerf.available).toBe(true)
    expect(body.prometheus).toMatchObject({ configured: true, devices: 571 })
    expect(body.reconciliation).toMatchObject({
      collectorDevices: 2,
      matchedInSot: 1,
      collectorOnly: 1,
      sotTotalDevices: 2,
      serialMismatch: 1,
      recentlyRebooted: 1,
    })
    expect(body.rollups.interfaces).toMatchObject({
      totalPorts: 48,
      operUp: 30,
      notUp: 18,
      stalePorts: 2,
      lagTotal: 4,
      lagDegraded: 1,
      activeFcsPorts: 1,
    })
    expect(body.rollups.bgp).toMatchObject({
      routers: 1,
      totalPeers: 2,
      externalPeers: 2,
      established: 1,
      down: 1,
      prefixesReceived: 900_000,
      prefixesInstalled: 850_000,
      notificationsTotal: 4,
      nonZeroQueues: 1,
    })
    expect(body.rollups.optics).toMatchObject({
      transceiversPresent: 24,
      rxLos: 1,
      domAlarms: 2,
      domWarnings: 3,
      maxTempC: 51.5,
      fecUncorrectablePorts: 1,
    })
    expect(body.rollups.hardware).toMatchObject({
      devicesReporting: 1,
      totalPowerW: 250,
      maxTempC: 46,
      psuFaults: 1,
    })
    expect(body.rollups.resources).toMatchObject({ devicesReporting: 1, avgCpuPct: 20, avgMemoryPct: 40 })
    expect(body.rollups.alarms).toMatchObject({ devicesReporting: 1, activeTotal: 1, critical: 1 })
    expect(body.rollups.ntp).toMatchObject({ devicesReporting: 1, synced: 1, unsynced: 0 })
    expect(body.activeIssues).toHaveLength(1)
    expect(body.recentEvents).toHaveLength(1)

    // Privacy invariant: zero IPs, zero serial numbers, zero tokens/URLs
    const raw = res.body
    expect(raw).not.toContain('SN-DRIFT-SECRET')
    expect(raw).not.toContain('SN-EXPECTED-1')
    expect(raw).not.toContain('198.51.100.1')
    expect(raw).not.toContain('198.51.100.2')
    expect(raw).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
  })

  test('test_statusRoute_metricsUnavailableAndMissingHealth_degradesHonestlyWithNullRollups', async () => {
    const netstatex = fakeNetstatex({
      promMetrics: vi.fn(async () => ({ available: false as const, reason: 'HTTP 503', scrapeDurationMs: 12 })),
      resources: vi.fn(async () => ({})),
      alarms: vi.fn(async () => ({})),
      ntp: vi.fn(async () => ({})),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.collectorPerf.available).toBe(false)
    expect(body.collectorPerf.unavailableReason).toBe('HTTP 503')
    expect(body.rollups.interfaces).toBeNull()
    expect(body.rollups.optics).toBeNull()
    expect(body.rollups.resources).toBeNull()
    expect(body.rollups.alarms).toBeNull()
    expect(body.rollups.ntp).toBeNull()
    expect(body.activeFamilies).not.toContain('resources')
    expect(body.activeFamilies).not.toContain('alarms')
    expect(body.activeFamilies).not.toContain('ntp')
  })

  test('test_statusRoutes_authEnabled_requiresTokenAndDisabledCollectorReturns200Disabled', async () => {
    const app = buildApp({ netbox: fakeNetbox(), apiToken: 'secret-tok' })
    expect((await app.inject({ method: 'GET', url: '/api/status/summary' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/status' })).statusCode).toBe(401)

    const headers = { authorization: 'Bearer secret-tok' }
    const sumRes = await app.inject({ method: 'GET', url: '/api/status/summary', headers })
    expect(sumRes.statusCode).toBe(200)
    expect(sumRes.json().overall).toBe('disabled')

    const fullRes = await app.inject({ method: 'GET', url: '/api/status', headers })
    expect(fullRes.statusCode).toBe(200)
    const full = fullRes.json()
    expect(full.overall).toBe('disabled')
    expect(full.collector.configured).toBe(false)
    expect(full.sot.backend).toBe('netbox')
    expect(full.server.nodeVersion).toBe(process.version)
    expect(fullRes.body).not.toContain('secret-tok')
  })

  test('test_statusRoute_endToEndClientPrivacy_neverLeaksRawDeviceAddressOrSerialOrIps', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/api/v1/health')) {
        return Response.json({ status: 'ok', version: 'v0.2.0', devices_total: 1, devices_live: 0, devices_stale: 1 })
      }
      if (u.endsWith('/api/v1/devices')) {
        return Response.json([
          {
            name: 'ams1-lf1',
            address: '10.1.3.38:32767',
            platform: 'arista-eos',
            telemetry: {
              interface: { state: 'STALE', last_error: 'dial tcp 10.1.3.38:32767: i/o timeout' },
            },
            facts: { serial_no: 'TOP-SECRET-SN', model: 'DCS-7050SX3' },
          },
        ])
      }
      if (u.endsWith('/metrics')) return new Response('not found', { status: 404 })
      if (u.endsWith('/api/v1/ntp')) {
        return Response.json([
          {
            device: 'ams1-lf1',
            enabled: true,
            synchronized: true,
            system_peer: '10.99.99.1',
            servers: [{ address: '10.99.99.2', reachable: true }],
            telemetry_state: 'LIVE',
          },
        ])
      }
      return new Response('{}', { status: 404 })
    })
    const netstatex = createNetstatexClient('http://internal-nsx:8090', 'nsx-secret-token')
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    const raw = res.body
    expect(raw).not.toContain('10.1.3.38')
    expect(raw).not.toContain('10.99.99.1')
    expect(raw).not.toContain('10.99.99.2')
    expect(raw).not.toContain('TOP-SECRET-SN')
    expect(raw).not.toContain('nsx-secret-token')
    expect(raw).not.toContain('internal-nsx')
    expect(raw).toContain('<redacted-addr>')
  })
})

describe('assembleSystemStatus unit', () => {
  test('test_assembleSystemStatus_collectorUnreachable_returnsUnreachableWithoutFakeZeros', () => {
    const status = assembleSystemStatus({
      nowMs: 1_700_000_000_000,
      collectorConfigured: true,
      collectorHealth: null,
      collectorPerf: {
        available: false,
        unavailableReason: 'connect ECONNREFUSED',
        scrapeDurationMs: null,
        uptimeSeconds: null,
        rssBytes: null,
        virtualBytes: null,
        heapAllocBytes: null,
        heapInuseBytes: null,
        heapSysBytes: null,
        goroutines: null,
        threads: null,
        openFds: null,
        maxFds: null,
        cpuCores: null,
        cpuSecondsTotal: null,
        gcCount: null,
        gcAvgPauseMs: null,
        updatesTotal: null,
        updatesPerSec: null,
        decodeErrorsTotal: null,
        decodeErrorsDelta: null,
        unmappedTotal: null,
        unmappedPerSec: null,
        prefilteredTotal: null,
        prefilteredRatio: null,
        wsClients: null,
        reconnectsTotal: 0,
        reconnectsByDevice: {},
        history: [],
      },
      sot: {
        backend: 'netbox',
        reachable: true,
        version: '3.7.8',
        indexedSites: 1,
        totalSites: 1,
        indexedDevices: 2,
        napalmAvailable: true,
      },
      prometheus: { configured: false, powerTelemetryAvailable: false, devices: null },
      server: {
        nodeVersion: 'v22.0.0',
        uptimeSeconds: 100,
        rssBytes: 50_000_000,
        heapUsedBytes: 20_000_000,
        cacheEntries: 5,
        diskCacheEnabled: false,
        prewarmEnabled: false,
        indexedSites: 1,
        totalSites: 1,
        liveUpdatesAvailable: false,
      },
      sotDevices: new Map(),
      collectorDevices: null,
    })

    expect(status.overall).toBe('unreachable')
    expect(status.collector.reachable).toBe(false)
    expect(status.rollups.interfaces).toBeNull()
    expect(status.rollups.bgp).toBeNull()
    expect(status.rollups.hardware).toBeNull()
  })

  test('test_statusRoutes_sotUnavailable_reportsSotReachableFalseAndDegraded', async () => {
    const netbox = fakeNetbox({
      getStatus: async () => {
        throw new Error('netbox connection refused')
      },
    })
    const netstatex = fakeNetstatex({
      health: vi.fn(async () => ({
        status: 'ok',
        version: 'v0.2.0',
        devicesTotal: 2,
        devicesLive: 2,
        devicesStale: 0,
        devicesUnknown: 0,
        latencyMs: 2,
      })),
    })
    const app = buildApp({ netbox, netstatex })
    const sumRes = await app.inject({ method: 'GET', url: '/api/status/summary' })
    expect(sumRes.statusCode).toBe(200)
    expect(sumRes.json().sot.reachable).toBe(false)
    expect(sumRes.json().overall).toBe('degraded')
  })

  test('test_statusRoute_transientPromMetrics503_isNotNegativeCachedAfterRecovery', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let attempt = 0
    const promMetrics = vi.fn(async () => {
      attempt++
      if (attempt === 1) return { available: false as const, reason: 'HTTP 503', scrapeDurationMs: 10 }
      return { available: true as const, parsed: makeParsedProm(), scrapeDurationMs: 20 }
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex({ promMetrics }) })

    const res1 = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res1.statusCode).toBe(200)
    expect(res1.json().collectorPerf.available).toBe(false)

    // Advance past /api/status 10s cache, but still inside the 30s status:prom-metrics TTL
    vi.setSystemTime(Date.now() + 11_000)
    const res2 = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res2.statusCode).toBe(200)
    expect(promMetrics).toHaveBeenCalledTimes(2)
    expect(res2.json().collectorPerf.available).toBe(true)
  })

  test('test_statusRoute_alarmsEndpointRejectsWithAlarmsDomainPresent_returnsNullAlarmsRollup', async () => {
    const netstatex = fakeNetstatex({
      devices: vi.fn(async () => [
        {
          name: 'ams1-lf1',
          platform: 'arista-eos',
          stale: false,
          lldpLive: true,
          domains: {
            alarms: { state: 'LIVE', lastReceive: '2026-12-06T21:12:00Z', lastError: null, lastErrorTime: null },
          },
          facts: null,
        },
      ]),
      alarms: vi.fn(async () => {
        throw new Error('alarms 500')
      }),
    })
    const app = buildApp({ netbox: fakeNetbox(), netstatex })
    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    expect(res.json().rollups.alarms).toBeNull()
  })

  test('test_assembleSystemStatus_lowercaseDomainStates_normalizesDeviceState', () => {
    const status = assembleSystemStatus({
      nowMs: 1_700_000_000_000,
      collectorConfigured: true,
      collectorHealth: { status: 'ok', version: 'v1', devicesTotal: 1, devicesLive: 0, devicesStale: 1, devicesUnknown: 0, latencyMs: 1 },
      collectorPerf: {
        available: false, unavailableReason: 'off', scrapeDurationMs: null, uptimeSeconds: null, rssBytes: null,
        virtualBytes: null, heapAllocBytes: null, heapInuseBytes: null, heapSysBytes: null, goroutines: null,
        threads: null, openFds: null, maxFds: null, cpuCores: null, cpuSecondsTotal: null, gcCount: null,
        gcAvgPauseMs: null, updatesTotal: null, updatesPerSec: null, decodeErrorsTotal: null, decodeErrorsDelta: null,
        unmappedTotal: null, unmappedPerSec: null, prefilteredTotal: null, prefilteredRatio: null, wsClients: null,
        reconnectsTotal: 0, reconnectsByDevice: {}, history: [],
      },
      sot: { backend: 'netbox', reachable: true, version: '3.7.8', indexedSites: 0, totalSites: 0, indexedDevices: 0, napalmAvailable: false },
      prometheus: { configured: false, powerTelemetryAvailable: false, devices: null },
      server: { nodeVersion: 'v22', uptimeSeconds: 1, rssBytes: 1, heapUsedBytes: 1, cacheEntries: 0, diskCacheEnabled: false, prewarmEnabled: false, indexedSites: 0, totalSites: 0, liveUpdatesAvailable: false },
      sotDevices: new Map(),
      collectorDevices: [
        {
          name: 'dev-lower',
          platform: 'arista-eos',
          stale: false,
          lldpLive: true,
          domains: { interface: { state: 'stale', lastReceive: null, lastError: null } },
          facts: null,
        },
      ],
    })
    expect(status.devices[0]!.state).toBe('stale')
  })

  test('test_statusRoute_slowColdPromMetrics_returnsImmediatelyWithoutBlockingAndPopulatesOnceDone', async () => {
    let resolveProm!: (val: { available: true; parsed: ParsedNetstatexPromMetrics; scrapeDurationMs: number }) => void
    const promMetrics = vi.fn(
      () =>
        new Promise<{ available: true; parsed: ParsedNetstatexPromMetrics; scrapeDurationMs: number }>((resolve) => {
          resolveProm = resolve
        }),
    )
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex({ promMetrics }) })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const t0 = performance.now()
    const res1 = await app.inject({ method: 'GET', url: '/api/status' })
    const elapsedMs = performance.now() - t0

    expect(res1.statusCode).toBe(200)
    expect(elapsedMs).toBeLessThan(1_000)
    const body1 = res1.json()
    expect(body1.collectorPerf.available).toBe(false)
    expect(body1.collectorPerf.unavailableReason).toBe('Collecting /metrics…')
    // REST rollups are already populated even while /metrics streams in the background
    expect(body1.rollups.bgp).not.toBeNull()
    expect(body1.rollups.hardware).not.toBeNull()
    expect(promMetrics).toHaveBeenCalledTimes(1)

    // Complete the background scrape -> next request returns full perf + interfaces immediately
    resolveProm({ available: true, parsed: makeParsedProm(), scrapeDurationMs: 500 })
    await new Promise((r) => setTimeout(r, 20))

    const res2 = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res2.statusCode).toBe(200)
    const body2 = res2.json()
    expect(body2.collectorPerf.available).toBe(true)
    expect(body2.rollups.interfaces).not.toBeNull()
    // Reused the background scrape without starting a second one
    expect(promMetrics).toHaveBeenCalledTimes(1)
  })

  test('test_statusRoute_prewarmEnabled_warmsPromMetricsInBackgroundForInstantOpen', async () => {
    const promMetrics = vi.fn(async () => ({
      available: true as const,
      parsed: makeParsedProm(),
      scrapeDurationMs: 15,
    }))
    const app = buildApp({
      netbox: fakeNetbox(),
      netstatex: fakeNetstatex({ promMetrics }),
      prewarm: { intervalMs: 0, concurrency: 2 },
    })

    // Boot Fastify plugins (mirrors app.listen() in production) and allow startup prewarm to complete
    await app.ready()
    await new Promise((r) => setTimeout(r, 40))
    expect(promMetrics).toHaveBeenCalledTimes(1)

    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    expect(res.json().collectorPerf.available).toBe(true)
    expect(res.json().rollups.interfaces).not.toBeNull()
    expect(promMetrics).toHaveBeenCalledTimes(1)
    await app.close()
  })

  test('test_assembleSystemStatus_dataPlaneRollupsAndDeviceRows_aggregateAndStayNullWhenAbsent', () => {
    const baseInput = {
      nowMs: 1_700_000_000_000,
      collectorConfigured: true,
      collectorHealth: { status: 'ok', version: 'v1', devicesTotal: 1, devicesLive: 1, devicesStale: 0, devicesUnknown: 0, latencyMs: 1 },
      collectorPerf: {
        available: false, unavailableReason: 'off', scrapeDurationMs: null, uptimeSeconds: null, rssBytes: null,
        virtualBytes: null, heapAllocBytes: null, heapInuseBytes: null, heapSysBytes: null, goroutines: null,
        threads: null, openFds: null, maxFds: null, cpuCores: null, cpuSecondsTotal: null, gcCount: null,
        gcAvgPauseMs: null, updatesTotal: null, updatesPerSec: null, decodeErrorsTotal: null, decodeErrorsDelta: null,
        unmappedTotal: null, unmappedPerSec: null, prefilteredTotal: null, prefilteredRatio: null, wsClients: null,
        reconnectsTotal: 0, reconnectsByDevice: {}, history: [],
      },
      sot: { backend: 'netbox' as const, reachable: true, version: '3.7.8', indexedSites: 1, totalSites: 1, indexedDevices: 1, napalmAvailable: false },
      prometheus: { configured: false, powerTelemetryAvailable: false, devices: null },
      server: { nodeVersion: 'v22', uptimeSeconds: 1, rssBytes: 1, heapUsedBytes: 1, cacheEntries: 0, diskCacheEnabled: false, prewarmEnabled: false, indexedSites: 1, totalSites: 1, liveUpdatesAvailable: false },
      sotDevices: new Map([['ams1-lf1', { site: 'ams1', serial: null, model: null }]]),
      collectorDevices: [
        {
          name: 'ams1-lf1',
          platform: 'arista-eos',
          stale: false,
          lldpLive: true,
          domains: {
            qos: { state: 'LIVE', lastReceive: null, lastError: null },
            pipeline: { state: 'LIVE', lastReceive: null, lastError: null },
            forwarding: { state: 'LIVE', lastReceive: null, lastError: null },
          },
          facts: null,
        },
      ],
    }

    const empty = assembleSystemStatus(baseInput)
    expect(empty.rollups.qos).toBeNull()
    expect(empty.rollups.pipeline).toBeNull()
    expect(empty.rollups.forwarding).toBeNull()

    const full = assembleSystemStatus({
      ...baseInput,
      qosByDevice: {
        'ams1-lf1': {
          queues: [{ interface: 'Ethernet1', queue: 'UC0', droppedPkts: 10, droppedPps: 2.5 }],
          pfc: [{ interface: 'Ethernet1', priority: '3', rxPausePkts: 1, txPausePkts: 0, rxPausePps: 0, txPausePps: 0, watchdogDetected: 1 }],
          totalDroppedPkts: 10,
          totalDroppedPps: 2.5,
          queuesTotal: 896,
          queuesWithDrops: 1,
          interfacesWithDrops: 1,
          pfcWatchdogDetectedCount: 1,
          stale: false,
        },
      },
      pipelineByDevice: {
        'ams1-lf1': {
          components: [{ component: 'IC0', drops: [], errors: [{ reason: 'parity', count: 1, ratePerSec: 0.2 }], controlPlane: [], fabric: [], resources: [{ resource: 'lpm', used: 80, max: 100, utilizationPct: 80 }] }],
          totalDropRate: 9.1,
          totalErrorRate: 0.2,
          maxResourceUtilizationPct: 80,
          stale: false,
        },
      },
      forwardingByDevice: {
        'ams1-lf1': {
          instances: [{ name: 'DEFAULT', aftStateSynced: false, ipv4UnicastEntries: 8471, ipv6UnicastEntries: 70 }],
          vrfCount: 10,
          totalIpv4Entries: 8471,
          totalIpv6Entries: 70,
          totalMplsEntries: 672,
          totalNextHops: 15,
          allSynced: false,
          fibAnomalies: 2,
          stale: false,
        },
      },
    })

    expect(full.rollups.qos).toMatchObject({
      devicesReporting: 1,
      queuesTotal: 896,
      queuesWithDrops: 1,
      interfacesWithDrops: 1,
      totalDroppedPps: 2.5,
      pfcWatchdogDevices: 1,
    })
    expect(full.rollups.pipeline).toMatchObject({
      devicesReporting: 1,
      componentsTotal: 1,
      totalDropRate: 9.1,
      totalErrorRate: 0.2,
      devicesWithErrors: 1,
      maxResourceUtilizationPct: 80,
    })
    expect(full.rollups.forwarding).toMatchObject({
      devicesReporting: 1,
      vrfCountTotal: 10,
      totalIpv4Entries: 8471,
      totalIpv6Entries: 70,
      totalMplsEntries: 672,
      desyncedDevices: 1,
      fibAnomaliesTotal: 2,
    })
    expect(full.activeFamilies).toEqual(expect.arrayContaining(['qos', 'pipeline', 'forwarding']))

    // Stale data-plane payloads must NOT leak drop rates, error rates, or peak ASIC utilization into rollups
    const staleOnly = assembleSystemStatus({
      ...baseInput,
      qosByDevice: {
        'ams1-lf1': {
          queues: [{ interface: 'Ethernet1', queue: 'UC0', droppedPkts: 10, droppedPps: 99 }],
          pfc: [],
          totalDroppedPkts: 10,
          totalDroppedPps: 99,
          queuesWithDrops: 1,
          interfacesWithDrops: 1,
          pfcWatchdogDetectedCount: 1,
          stale: true,
        },
      },
      pipelineByDevice: {
        'ams1-lf1': {
          components: [{ component: 'IC0', drops: [], errors: [{ reason: 'parity', count: 5, ratePerSec: 1 }], controlPlane: [], fabric: [], resources: [{ resource: 'lpm', used: 99, max: 100, utilizationPct: 99 }] }],
          totalDropRate: 50,
          totalErrorRate: 1,
          maxResourceUtilizationPct: 99,
          stale: true,
        },
      },
    })
    expect(staleOnly.rollups.qos?.totalDroppedPps).toBeNull()
    expect(staleOnly.rollups.qos?.pfcWatchdogDevices).toBe(0)
    expect(staleOnly.rollups.pipeline?.totalDropRate).toBeNull()
    expect(staleOnly.rollups.pipeline?.totalErrorRate).toBeNull()
    expect(staleOnly.rollups.pipeline?.devicesWithErrors).toBe(0)
    expect(staleOnly.rollups.pipeline?.maxResourceUtilizationPct).toBeNull()
  })

  test('test_assembleSystemStatus_evpnAndVxlanRollupsAndDeviceRows_aggregateAndStayNullWhenAbsent', () => {
    const baseInput = {
      nowMs: 1_700_000_000_000,
      collectorConfigured: true,
      collectorHealth: { status: 'ok', version: 'v1', devicesTotal: 2, devicesLive: 2, devicesStale: 0, devicesUnknown: 0, latencyMs: 1 },
      collectorPerf: {
        available: false, unavailableReason: 'off', scrapeDurationMs: null, uptimeSeconds: null, rssBytes: null,
        virtualBytes: null, heapAllocBytes: null, heapInuseBytes: null, heapSysBytes: null, goroutines: null,
        threads: null, openFds: null, maxFds: null, cpuCores: null, cpuSecondsTotal: null, gcCount: null,
        gcAvgPauseMs: null, updatesTotal: null, updatesPerSec: null, decodeErrorsTotal: null, decodeErrorsDelta: null,
        unmappedTotal: null, unmappedPerSec: null, prefilteredTotal: null, prefilteredRatio: null, wsClients: null,
        reconnectsTotal: 0, reconnectsByDevice: {}, history: [],
      },
      sot: { backend: 'netbox' as const, reachable: true, version: '3.7.8', indexedSites: 1, totalSites: 1, indexedDevices: 2, napalmAvailable: false },
      prometheus: { configured: false, powerTelemetryAvailable: false, devices: null },
      server: { nodeVersion: 'v22', uptimeSeconds: 1, rssBytes: 1, heapUsedBytes: 1, cacheEntries: 0, diskCacheEnabled: false, prewarmEnabled: false, indexedSites: 1, totalSites: 1, liveUpdatesAvailable: false },
      sotDevices: new Map([
        ['ams1-bl1', { site: 'ams1', serial: null, model: null }],
        ['ams1-lf1', { site: 'ams1', serial: null, model: null }],
      ]),
      collectorDevices: [
        { name: 'ams1-bl1', platform: 'arista-eos', stale: false, lldpLive: true, domains: { evpn: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
        { name: 'ams1-lf1', platform: 'arista-eos', stale: false, lldpLive: true, domains: { evpn: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
      ],
    }

    const empty = assembleSystemStatus(baseInput)
    expect(empty.rollups.evpn).toBeNull()
    expect(empty.rollups.vxlan).toBeNull()
    expect(empty.activeFamilies).not.toContain('evpn')
    expect(empty.activeFamilies).not.toContain('vxlan')

    // Prom series alone (0 devices) creates rollup
    const promOnly = assembleSystemStatus({
      ...baseInput,
      parsedProm: {
        ...makeParsedProm(),
        familySeriesCounts: {
          network_evpn_evi_count: 10,
          network_vxlan_tunnel_oper_state: 8,
        },
      },
    })
    expect(promOnly.rollups.evpn).toEqual({
      devicesReporting: 0,
      eviTotal: 0,
      l2VniTotal: 0,
      l3VniTotal: 0,
      esiTotal: 0,
      esiDown: 0,
      macTotal: null,
      promSeriesCount: 10,
    })
    expect(promOnly.rollups.vxlan).toEqual({
      devicesReporting: 0,
      tunnelsUp: 0,
      tunnelsDown: 0,
      l2VniTotal: 0,
      l3VniTotal: 0,
      vniDown: 0,
      remoteVtepsMax: 0,
      promSeriesCount: 8,
    })

    const full = assembleSystemStatus({
      ...baseInput,
      parsedProm: {
        ...makeParsedProm(),
        familySeriesCounts: {
          network_evpn_evi_count: 24,
          network_vxlan_vni_count: 16,
        },
      },
      bgpByDevice: {
        'ams1-bl1': { established: 3, total: 4, down: 1, evpnEstablished: 2, evpnTotal: 2, prefixesReceived: 400, vrfs: [], stale: false },
      },
      evpnByDevice: {
        'ams1-bl1': { eviCount: 12, l2VniCount: 10, l3VniCount: 2, macCount: 500, type2Routes: 900, type3Routes: 30, type5Routes: 80, esiCount: 2, esiDownCount: 1, esis: [], stale: false },
        'ams1-lf1': { eviCount: 8, l2VniCount: 7, l3VniCount: 1, macCount: null, type2Routes: null, type3Routes: null, type5Routes: null, esiCount: 1, esiDownCount: 1, esis: [], stale: true },
      },
      vxlanByDevice: {
        'ams1-bl1': { interface: 'Vxlan1', operState: 'UP', sourceInterface: 'Loopback1', udpPort: 4789, l2VniCount: 10, l3VniCount: 2, vniDownCount: 1, remoteVtepCount: 12, dropPkts: null, vnis: [], stale: false },
        'ams1-lf1': { interface: 'Vxlan1', operState: 'DOWN', sourceInterface: 'Loopback1', udpPort: 4789, l2VniCount: 7, l3VniCount: 1, vniDownCount: 0, remoteVtepCount: 8, dropPkts: null, vnis: [], stale: false },
      },
    })

    expect(full.rollups.evpn).toEqual({
      devicesReporting: 2,
      eviTotal: 20,
      l2VniTotal: 17,
      l3VniTotal: 3,
      esiTotal: 3,
      esiDown: 1, // stale lf1 excluded
      macTotal: 500,
      promSeriesCount: 24,
    })
    expect(full.rollups.vxlan).toEqual({
      devicesReporting: 2,
      tunnelsUp: 1,
      tunnelsDown: 1,
      l2VniTotal: 17,
      l3VniTotal: 3,
      vniDown: 1,
      remoteVtepsMax: 12,
      promSeriesCount: 16,
    })
    expect(full.activeFamilies).toEqual(expect.arrayContaining(['evpn', 'vxlan']))

    const blfRow = full.devices.find((d) => d.name === 'ams1-bl1')!
    expect(blfRow.bgpTotal).toBe(4)
    expect(blfRow.bgpDown).toBe(1)
    expect(blfRow.evpnEviCount).toBe(12)
    expect(blfRow.evpnEsiDown).toBe(1)
    expect(blfRow.vxlanOperState).toBe('UP')
    expect(blfRow.vxlanVniCount).toBe(12)
    expect(blfRow.vxlanVniDown).toBe(1)
  })

  test('test_assembleSystemStatus_vxlanVniDownAndEvpnEsiDown_populateAndSortFaultedSwitches', () => {
    const status = assembleSystemStatus({
      nowMs: 1_700_000_000_000,
      collectorConfigured: true,
      collectorHealth: { status: 'ok', version: 'v1', devicesTotal: 5, devicesLive: 5, devicesStale: 0, devicesUnknown: 0, latencyMs: 1 },
      collectorPerf: {
        available: false, unavailableReason: 'off', scrapeDurationMs: null, uptimeSeconds: null, rssBytes: null,
        virtualBytes: null, heapAllocBytes: null, heapInuseBytes: null, heapSysBytes: null, goroutines: null,
        threads: null, openFds: null, maxFds: null, cpuCores: null, cpuSecondsTotal: null, gcCount: null,
        gcAvgPauseMs: null, updatesTotal: null, updatesPerSec: null, decodeErrorsTotal: null, decodeErrorsDelta: null,
        unmappedTotal: null, unmappedPerSec: null, prefilteredTotal: null, prefilteredRatio: null, wsClients: null,
        reconnectsTotal: 0, reconnectsByDevice: {}, history: [],
      },
      sot: { backend: 'netbox', reachable: true, version: '3.7.8', indexedSites: 1, totalSites: 1, indexedDevices: 5, napalmAvailable: false },
      prometheus: { configured: false, powerTelemetryAvailable: false, devices: null },
      server: { nodeVersion: 'v22', uptimeSeconds: 1, rssBytes: 1, heapUsedBytes: 1, cacheEntries: 0, diskCacheEnabled: false, prewarmEnabled: false, indexedSites: 1, totalSites: 1, liveUpdatesAvailable: false },
      sotDevices: new Map(),
      collectorDevices: [
        { name: 'ams1-alpha-healthy', platform: 'arista-eos', stale: false, lldpLive: true, domains: { evpn: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
        { name: 'ams1-bravo-stale', platform: 'arista-eos', stale: false, lldpLive: true, domains: { evpn: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
        { name: 'ams1-vni-down', platform: 'arista-eos', stale: false, lldpLive: true, domains: { vxlan: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
        { name: 'ams1-esi-down', platform: 'arista-eos', stale: false, lldpLive: true, domains: { evpn: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
        { name: 'ams1-vxlan-down', platform: 'arista-eos', stale: false, lldpLive: true, domains: { vxlan: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
      ],
      evpnByDevice: {
        'ams1-alpha-healthy': { eviCount: 4, l2VniCount: 4, l3VniCount: 0, macCount: null, type2Routes: null, type3Routes: null, type5Routes: null, esiCount: 1, esiDownCount: 0, esis: [], stale: false },
        'ams1-bravo-stale': { eviCount: 4, l2VniCount: 4, l3VniCount: 0, macCount: null, type2Routes: null, type3Routes: null, type5Routes: null, esiCount: 1, esiDownCount: 2, esis: [], stale: true },
        'ams1-esi-down': { eviCount: 4, l2VniCount: 4, l3VniCount: 0, macCount: null, type2Routes: null, type3Routes: null, type5Routes: null, esiCount: 1, esiDownCount: 1, esis: [], stale: false },
      },
      vxlanByDevice: {
        'ams1-alpha-healthy': { interface: 'Vxlan1', operState: 'UP', sourceInterface: 'Loopback1', udpPort: 4789, l2VniCount: 4, l3VniCount: 0, vniDownCount: 0, remoteVtepCount: 2, dropPkts: null, vnis: [], stale: false },
        'ams1-bravo-stale': { interface: 'Vxlan1', operState: 'UP', sourceInterface: 'Loopback1', udpPort: 4789, l2VniCount: 4, l3VniCount: 0, vniDownCount: 3, remoteVtepCount: 2, dropPkts: null, vnis: [], stale: true },
        'ams1-vni-down': { interface: 'Vxlan1', operState: 'UP', sourceInterface: 'Loopback1', udpPort: 4789, l2VniCount: 4, l3VniCount: 0, vniDownCount: 2, remoteVtepCount: 2, dropPkts: null, vnis: [], stale: false },
        'ams1-vxlan-down': { interface: 'Vxlan1', operState: 'DOWN', sourceInterface: 'Loopback1', udpPort: 4789, l2VniCount: 4, l3VniCount: 0, vniDownCount: 0, remoteVtepCount: 2, dropPkts: null, vnis: [], stale: false },
      },
    })

    const byName = Object.fromEntries(status.devices.map((d) => [d.name, d]))
    expect(byName['ams1-vni-down']?.vxlanVniDown).toBe(2)
    expect(byName['ams1-esi-down']?.evpnEsiDown).toBe(1)
    expect(byName['ams1-bravo-stale']?.vxlanVniDown).toBe(0)
    expect(byName['ams1-bravo-stale']?.evpnEsiDown).toBe(0)
    // Faulted fabric switches sort ahead of healthy & stale-suppressed live switches
    expect(status.devices.map((d) => d.name)).toEqual([
      'ams1-esi-down',
      'ams1-vni-down',
      'ams1-vxlan-down',
      'ams1-alpha-healthy',
      'ams1-bravo-stale',
    ])
  })

  test('test_assembleSystemStatus_nullAfiSafiAndProvidedBgpByDevice_handlesNullSafely', () => {
    const status = assembleSystemStatus({
      nowMs: 1_700_000_000_000,
      collectorConfigured: true,
      collectorHealth: { status: 'ok', version: 'v1', devicesTotal: 1, devicesLive: 1, devicesStale: 0, devicesUnknown: 0, latencyMs: 1 },
      collectorPerf: {
        available: false, unavailableReason: 'off', scrapeDurationMs: null, uptimeSeconds: null, rssBytes: null,
        virtualBytes: null, heapAllocBytes: null, heapInuseBytes: null, heapSysBytes: null, goroutines: null,
        threads: null, openFds: null, maxFds: null, cpuCores: null, cpuSecondsTotal: null, gcCount: null,
        gcAvgPauseMs: null, updatesTotal: null, updatesPerSec: null, decodeErrorsTotal: null, decodeErrorsDelta: null,
        unmappedTotal: null, unmappedPerSec: null, prefilteredTotal: null, prefilteredRatio: null, wsClients: null,
        reconnectsTotal: 0, reconnectsByDevice: {}, history: [],
      },
      sot: { backend: 'netbox', reachable: true, version: '3.7.8', indexedSites: 1, totalSites: 1, indexedDevices: 1, napalmAvailable: false },
      prometheus: { configured: false, powerTelemetryAvailable: false, devices: null },
      server: { nodeVersion: 'v22', uptimeSeconds: 1, rssBytes: 1, heapUsedBytes: 1, cacheEntries: 0, diskCacheEnabled: false, prewarmEnabled: false, indexedSites: 1, totalSites: 1, liveUpdatesAvailable: false },
      sotDevices: new Map(),
      collectorDevices: [
        { name: 'ams1-lf1', platform: 'arista-eos', stale: false, lldpLive: true, domains: { bgp: { state: 'LIVE', lastReceive: null, lastError: null } }, facts: null },
      ],
      bgpRaw: {
        neighbors: [
          {
            device: 'ams1-lf1',
            network_instance: 'default',
            neighbor_address: '192.0.2.10',
            peer_as: 65100,
            local_as: 65001,
            peer_type: 'INTERNAL',
            peer_group: 'EVPN',
            description: null,
            session_state: 'ESTABLISHED',
            last_established: null,
            established_transitions: 0,
            afi_safis: {
              IPV4_UNICAST: null as unknown as { received: number | null; accepted: number | null; installed: number | null; sent: number | null },
              L2VPN_EVPN: { received: 999, accepted: 999, installed: 999, sent: 10, active: false },
              IPV6_UNICAST: { received: 12, accepted: 12, installed: 10, sent: 4, active: true },
            },
            telemetry_state: 'LIVE',
            last_update: '2026-12-08T00:00:00Z',
          },
        ],
        peerGroups: [],
      },
      bgpByDevice: {
        'ams1-lf1': { established: 1, total: 1, down: 0, evpnEstablished: 0, evpnTotal: 0, prefixesReceived: 12, vrfs: [], stale: false },
      },
    })

    expect(status.rollups.bgp).toMatchObject({
      routers: 1,
      totalPeers: 1,
      established: 1,
      prefixesReceived: 12,
      prefixesInstalled: 10,
      prefixesSent: 4,
    })
    expect(status.devices[0]?.bgpEstablished).toBe(1)
    expect(status.devices[0]?.bgpPrefixesReceived).toBe(12)
  })

  test('test_assembleSystemStatus_statsSourceOptionA_populatesEntityCountsWithNullPromTotalSeries', () => {
    const dto: RawCollectorStatsDTO = {
      version: 'v0.2.0-10',
      collected_at: '2026-12-09T14:00:00Z',
      process: {
        start_time_seconds: 1_700_000_000,
        rss_bytes: 512 * 1024 * 1024,
        virtual_bytes: 1024 ** 3,
        cpu_seconds_total: 900,
        open_fds: 256,
        max_fds: 65536,
      },
      runtime: {
        heap_alloc_bytes: 120 * 1024 * 1024,
        heap_inuse_bytes: 150 * 1024 * 1024,
        heap_sys_bytes: 220 * 1024 * 1024,
        goroutines: 2000,
        threads: 12,
        gc_count: 500,
        gc_avg_pause_ms: 0.4,
      },
      telemetry: {
        updates_total: 1_000_000,
        decode_errors_total: 0,
        unmapped_total: 50_000,
        prefiltered_total: 250_000,
        websocket_clients: 1,
        reconnects_total: 3,
        reconnects_by_device: { 'ams1-lf1': 3 },
      },
      devices: { total: 1, live: 1, stale: 0, unknown: 0 },
      entity_counts: { interface: 64, optics: 48, bgp: 12 },
      total_entities: 124,
      by_device: {
        'ams1-lf1': {
          if_total: 64,
          if_oper_up: 52,
          if_stale: 0,
          rx_bps: 10_000_000_000,
          tx_bps: 8_000_000_000,
          capacity_bps: 640_000_000_000,
          rx_pps: 100_000,
          tx_pps: 90_000,
          lag_total: 4,
          lag_degraded: 0,
          fcs_active_ports: 0,
          error_sum: 0,
          discard_sum: 0,
          optics_present: 48,
          optics_rx_los: 0,
          optics_tx_fault: 0,
          optics_dom_alarms: 0,
          optics_dom_warnings: 1,
          optics_max_temp_c: 41.2,
          optics_fec_uncorrectable_ports: 0,
        },
      },
    }

    const parsedStats = adaptCollectorStats(dto)
    const status = assembleSystemStatus({
      nowMs: 1_700_000_000_000,
      collectorConfigured: true,
      collectorHealth: {
        status: 'ok',
        version: 'v0.2.0-10',
        devicesTotal: 1,
        devicesLive: 1,
        devicesStale: 0,
        devicesUnknown: 0,
        latencyMs: 2,
      },
      collectorPerf: {
        available: true,
        scrapeDurationMs: 12,
        uptimeSeconds: 1000,
        rssBytes: parsedStats.rssBytes,
        virtualBytes: parsedStats.virtualBytes,
        heapAllocBytes: parsedStats.heapAllocBytes,
        heapInuseBytes: parsedStats.heapInuseBytes,
        heapSysBytes: parsedStats.heapSysBytes,
        goroutines: parsedStats.goroutines,
        threads: parsedStats.threads,
        openFds: parsedStats.openFds,
        maxFds: parsedStats.maxFds,
        cpuCores: 0.5,
        cpuSecondsTotal: parsedStats.cpuSecondsTotal,
        gcCount: parsedStats.gcCount,
        gcAvgPauseMs: parsedStats.gcAvgPauseMs,
        updatesTotal: parsedStats.updatesTotal,
        updatesPerSec: 100,
        decodeErrorsTotal: parsedStats.decodeErrorsTotal,
        decodeErrorsDelta: 0,
        unmappedTotal: parsedStats.unmappedTotal,
        unmappedPerSec: 5,
        prefilteredTotal: parsedStats.prefilteredTotal,
        prefilteredRatio: 0.83,
        wsClients: parsedStats.wsClients,
        reconnectsTotal: parsedStats.reconnectsTotal,
        reconnectsByDevice: parsedStats.reconnectsByDevice,
        history: [],
      },
      parsedProm: parsedStats,
      statsSource: 'stats',
      sot: {
        backend: 'netbox',
        reachable: true,
        version: '3.7.8',
        indexedSites: 1,
        totalSites: 1,
        indexedDevices: 1,
        napalmAvailable: false,
      },
      prometheus: { configured: false, powerTelemetryAvailable: false, devices: null },
      server: {
        nodeVersion: 'v22',
        uptimeSeconds: 1,
        rssBytes: 1,
        heapUsedBytes: 1,
        cacheEntries: 0,
        diskCacheEnabled: false,
        prewarmEnabled: false,
        indexedSites: 1,
        totalSites: 1,
        liveUpdatesAvailable: false,
      },
      sotDevices: new Map(),
      collectorDevices: [
        {
          name: 'ams1-lf1',
          platform: 'arista-eos',
          stale: false,
          lldpLive: true,
          domains: {
            interface: { state: 'LIVE', lastReceive: null, lastError: null },
            optics: { state: 'LIVE', lastReceive: null, lastError: null },
            alarms: { state: 'LIVE', lastReceive: null, lastError: null },
          },
          facts: null,
        },
      ],
    })

    expect(status.collector.statsSource).toBe('stats')
    expect(status.collector.promTotalSeries).toBeNull()
    expect(status.collector.totalEntities).toBe(124)
    expect(status.collector.entityCounts).toEqual({ interface: 64, optics: 48, bgp: 12 })
    expect(status.domains.find((d) => d.domain === 'interface')?.entityCount).toBe(64)
    expect(status.domains.find((d) => d.domain === 'optics')?.entityCount).toBe(48)
    expect(status.domains.find((d) => d.domain === 'alarms')?.entityCount).toBe(0)
    expect(status.rollups.interfaces?.totalPorts).toBe(64)
    expect(status.rollups.interfaces?.promSeriesCount).toBe(0)
    expect(status.rollups.optics?.transceiversPresent).toBe(48)
    expect(status.promFamilies).toEqual([])
  })
})

describe('createNetstatexClient.collectorStats & /api/status stats routing', () => {
  const sampleStatsDto: RawCollectorStatsDTO = {
    version: 'v0.2.0-10',
    collected_at: '2026-12-09T14:00:00Z',
    process: {
      start_time_seconds: 1_700_000_000,
      rss_bytes: 512 * 1024 * 1024,
      virtual_bytes: 1024 ** 3,
      cpu_seconds_total: 500,
      open_fds: 256,
      max_fds: 65536,
    },
    runtime: {
      heap_alloc_bytes: 120 * 1024 * 1024,
      heap_inuse_bytes: 148 * 1024 * 1024,
      heap_sys_bytes: 200 * 1024 * 1024,
      goroutines: 1940,
      threads: 14,
      gc_count: 200,
      gc_avg_pause_ms: 0.8,
    },
    telemetry: {
      updates_total: 1_000_000,
      decode_errors_total: 0,
      unmapped_total: 50_000,
      prefiltered_total: 5_000_000,
      websocket_clients: 2,
      reconnects_total: 5,
      reconnects_by_device: { 'ams1-lf1': 5 },
    },
    devices: { total: 2, live: 1, stale: 1, unknown: 0 },
    entity_counts: { interface: 48, optics: 24, bgp: 2 },
    total_entities: 74,
    by_device: {
      'ams1-lf1': {
        if_total: 48,
        if_oper_up: 30,
        if_stale: 2,
        rx_bps: 10_000_000_000,
        tx_bps: 12_000_000_000,
        capacity_bps: 480_000_000_000,
        rx_pps: 1_000_000,
        tx_pps: 1_200_000,
        lag_total: 4,
        lag_degraded: 1,
        fcs_active_ports: 1,
        error_sum: 10,
        discard_sum: 2,
        optics_present: 24,
        optics_rx_los: 1,
        optics_tx_fault: 0,
        optics_dom_alarms: 2,
        optics_dom_warnings: 3,
        optics_max_temp_c: 51.5,
        optics_fec_uncorrectable_ports: 1,
      },
    },
  }

  test('test_createNetstatexClient_collectorStats_parses200AndDistinguishes404FromOtherFailures', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(sampleStatsDto))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))

    const client = createNetstatexClient('http://nsx:8090', 'tok-123')

    const ok = await client.collectorStats!()
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      'http://nsx:8090/api/v1/stats',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer tok-123', Accept: 'application/json' }),
      }),
    )
    expect(ok.available).toBe(true)
    if (ok.available) {
      expect(ok.source).toBe('stats')
      expect(ok.parsed.totalEntities).toBe(74)
      expect(ok.parsed.entityCounts).toEqual({ interface: 48, optics: 24, bgp: 2 })
      expect(ok.parsed.totalSeries).toBe(0)
    }

    const notFound = await client.collectorStats!()
    expect(notFound).toMatchObject({ available: false, notFound: true, reason: 'HTTP 404' })

    const err503 = await client.collectorStats!()
    expect(err503.available).toBe(false)
    if (!err503.available) {
      expect(err503.notFound).toBeUndefined()
      expect(err503.reason).toBe('HTTP 503')
    }

    const timedOut = await client.collectorStats!()
    expect(timedOut.available).toBe(false)
    if (!timedOut.available) {
      expect(timedOut.notFound).toBeUndefined()
      expect(timedOut.reason).toContain('timed out')
    }
  })

  test('test_statusRoute_collectorStatsSucceeds_neverCallsPromMetricsAndReportsOptionA', async () => {
    const collectorStats = vi.fn(async () => ({
      available: true as const,
      parsed: adaptCollectorStats(sampleStatsDto),
      scrapeDurationMs: 14,
      source: 'stats' as const,
    }))
    const promMetrics = vi.fn(async () => ({
      available: true as const,
      parsed: makeParsedProm(),
      scrapeDurationMs: 42,
    }))
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex({ collectorStats, promMetrics }) })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })

    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    const body = res.json()

    expect(collectorStats).toHaveBeenCalledTimes(1)
    expect(promMetrics).not.toHaveBeenCalled()
    expect(body.collectorPerf.available).toBe(true)
    expect(body.collector.statsSource).toBe('stats')
    expect(body.collector.promTotalSeries).toBeNull()
    expect(body.collector.totalEntities).toBe(74)
    expect(body.collector.entityCounts).toEqual({ interface: 48, optics: 24, bgp: 2 })
    expect(body.rollups.interfaces).toMatchObject({ totalPorts: 48, operUp: 30, lagDegraded: 1 })
    expect(body.rollups.optics).toMatchObject({ transceiversPresent: 24, rxLos: 1 })
  })

  test('test_statusRoute_collectorStats404_fallsBackToPromMetricsAndLatchesFor5Minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let statsCalls = 0
    const collectorStats = vi.fn(async () => {
      statsCalls++
      if (statsCalls === 1) {
        return { available: false as const, notFound: true, reason: 'HTTP 404', scrapeDurationMs: 4 }
      }
      return {
        available: true as const,
        parsed: adaptCollectorStats(sampleStatsDto),
        scrapeDurationMs: 11,
        source: 'stats' as const,
      }
    })
    const promMetrics = vi.fn(async () => ({
      available: true as const,
      parsed: makeParsedProm(),
      scrapeDurationMs: 42,
    }))

    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex({ collectorStats, promMetrics }) })

    // t = 0: collectorStats returns 404 -> latches 5 min fallback and invokes promMetrics immediately
    const res1 = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res1.statusCode).toBe(200)
    expect(collectorStats).toHaveBeenCalledTimes(1)
    expect(promMetrics).toHaveBeenCalledTimes(1)
    expect(res1.json().collector.statsSource).toBe('metrics')
    expect(res1.json().collector.promTotalSeries).toBe(1000)
    expect(res1.json().collector.totalEntities).toBeNull()

    // t = +65s (past 60s PROM_FRESH_MS, inside 300s 404 latch): SWR refreshes via promMetrics without re-probing /stats
    vi.setSystemTime(Date.now() + 65_000)
    const res2 = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res2.statusCode).toBe(200)
    await new Promise((r) => setTimeout(r, 20))
    expect(collectorStats).toHaveBeenCalledTimes(1)
    expect(promMetrics).toHaveBeenCalledTimes(2)

    // t = +305s (past 5 min latch): SWR re-probes collectorStats without calling promMetrics, and next read serves /stats
    vi.setSystemTime(Date.now() + 240_000)
    const res3 = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res3.statusCode).toBe(200)
    await new Promise((r) => setTimeout(r, 20))
    expect(collectorStats).toHaveBeenCalledTimes(2)
    expect(promMetrics).toHaveBeenCalledTimes(2)

    const res4 = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res4.statusCode).toBe(200)
    expect(res4.json().collector.statsSource).toBe('stats')
    expect(res4.json().collector.promTotalSeries).toBeNull()
    expect(res4.json().collector.totalEntities).toBe(74)
  })

  test('test_statusRoute_collectorStats503_doesNotFallbackToPromMetrics', async () => {
    const collectorStats = vi.fn(async () => ({
      available: false as const,
      reason: 'HTTP 503',
      scrapeDurationMs: 9,
    }))
    const promMetrics = vi.fn(async () => ({
      available: true as const,
      parsed: makeParsedProm(),
      scrapeDurationMs: 42,
    }))
    const app = buildApp({ netbox: fakeNetbox(), netstatex: fakeNetstatex({ collectorStats, promMetrics }) })
    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    expect(collectorStats).toHaveBeenCalledTimes(1)
    expect(promMetrics).not.toHaveBeenCalled()
    expect(res.json().collectorPerf.available).toBe(false)
    expect(res.json().collectorPerf.unavailableReason).toBe('HTTP 503')
  })

  test('test_statusRoute_prewarmWithOnlyCollectorStats_warmsStatsSnapshot', async () => {
    const collectorStats = vi.fn(async () => ({
      available: true as const,
      parsed: adaptCollectorStats(sampleStatsDto),
      scrapeDurationMs: 10,
      source: 'stats' as const,
    }))
    const app = buildApp({
      netbox: fakeNetbox(),
      netstatex: fakeNetstatex({ collectorStats, promMetrics: undefined }),
      prewarm: { intervalMs: 0, concurrency: 2 },
    })

    await app.ready()
    await new Promise((r) => setTimeout(r, 40))
    expect(collectorStats).toHaveBeenCalledTimes(1)

    const res = await app.inject({ method: 'GET', url: '/api/status' })
    expect(res.statusCode).toBe(200)
    expect(res.json().collectorPerf.available).toBe(true)
    expect(res.json().collector.statsSource).toBe('stats')
    expect(res.json().collector.totalEntities).toBe(74)
    expect(collectorStats).toHaveBeenCalledTimes(1)
    await app.close()
  })

  test('test_status_usesLightweightEvpnVxlanBgpSummaries', async () => {
    const bgpSpy = vi.fn(async () => ({ neighbors: [], peerGroups: [] }))
    const bgpSummarySpy = vi.fn(async () => [
      {
        device: 'ams1-lf1',
        telemetryState: 'LIVE',
        peerCount: 4,
        establishedCount: 3,
        downCount: 1,
        prefixesReceived: 1200,
        prefixesAccepted: 1150,
        prefixesInstalled: 1100,
        prefixesSent: 40,
        notificationsReceived: 2,
        notificationsSent: 1,
        queueInput: 0,
        queueOutput: 3,
        lastUpdate: '2026-12-23T10:00:00Z',
      },
      {
        device: 'ams1-rt1',
        telemetryState: 'STALE',
        peerCount: 2,
        establishedCount: 2,
        downCount: 0,
        prefixesReceived: null,
        prefixesAccepted: null,
        prefixesInstalled: null,
        prefixesSent: null,
        notificationsReceived: null,
        notificationsSent: null,
        queueInput: null,
        queueOutput: null,
        lastUpdate: null,
      },
    ])
    const evpnSpy = vi.fn(async () => ({
      'ams1-lf1': {
        eviCount: 10,
        l2VniCount: 8,
        l3VniCount: 2,
        macCount: 500,
        type2Routes: 900,
        type3Routes: 20,
        type5Routes: 60,
        esiCount: 2,
        esiDownCount: 0,
        esis: [],
        stale: false,
      },
    }))
    const vxlanSpy = vi.fn(async () => ({
      'ams1-lf1': {
        interface: 'Vxlan1',
        operState: 'UP',
        sourceInterface: 'Loopback1',
        udpPort: 4789,
        l2VniCount: 8,
        l3VniCount: 2,
        vniDownCount: 0,
        remoteVtepCount: 12,
        dropPkts: null,
        vnis: [],
        stale: false,
      },
    }))
    const statsWithAlloc: RawCollectorStatsDTO = {
      ...sampleStatsDto,
      runtime: {
        ...sampleStatsDto.runtime,
        heap_live_bytes: 90_000_000,
        total_alloc_bytes: 5_000_000_000,
      },
      telemetry: {
        ...sampleStatsDto.telemetry,
        by_stream: {
          interface: { updates_total: 900_000, unmapped_total: 10_000, prefiltered_total: 4_000_000, decode_errors_total: 0 },
        },
      },
    }
    const collectorStats = vi.fn(async () => ({
      available: true as const,
      parsed: adaptCollectorStats(statsWithAlloc),
      scrapeDurationMs: 8,
      source: 'stats' as const,
    }))

    const baseNetstatex = fakeNetstatex()
    const app = buildApp({
      netbox: fakeNetbox(),
      netstatex: fakeNetstatex({
        devices: vi.fn(async () => [
          ...(await baseNetstatex.devices!()),
          {
            name: 'ams1-rt1',
            platform: 'juniper-junos',
            stale: true,
            lldpLive: true,
            domains: { bgp: { state: 'STALE', lastReceive: null, lastError: null } },
            facts: null,
          },
        ]),
        bgp: bgpSpy,
        bgpSummary: bgpSummarySpy,
        evpn: evpnSpy,
        vxlan: vxlanSpy,
        collectorStats,
      }),
    })
    try {
      await app.inject({ method: 'GET', url: '/api/sites' })
      await app.inject({ method: 'GET', url: '/api/sites/ams1' })

      const res = await app.inject({ method: 'GET', url: '/api/status' })
      expect(res.statusCode).toBe(200)
      const body = res.json()

      expect(bgpSummarySpy).toHaveBeenCalledTimes(1)
      expect(bgpSpy).not.toHaveBeenCalled()
      expect(evpnSpy).toHaveBeenCalledTimes(1)
      expect(vxlanSpy).toHaveBeenCalledWith({ summary: true })

      expect(body.rollups.bgp).toMatchObject({
        routers: 2,
        totalPeers: 6,
        externalPeers: null,
        established: 5,
        down: 1,
        prefixesReceived: 1200,
        prefixesInstalled: 1100,
        prefixesSent: 40,
        notificationsTotal: 3,
        nonZeroQueues: null,
      })
      expect(body.rollups.evpn).toMatchObject({ devicesReporting: 1, eviTotal: 10, l2VniTotal: 8, l3VniTotal: 2 })
      expect(body.rollups.vxlan).toMatchObject({ devicesReporting: 1, tunnelsUp: 1, l2VniTotal: 8, l3VniTotal: 2 })

      const lfRow = body.devices.find((d: { name: string }) => d.name === 'ams1-lf1')
      expect(lfRow).toMatchObject({ bgpEstablished: 3, bgpTotal: 4, bgpDown: 1, bgpPrefixesReceived: 1200 })
      const rtRow = body.devices.find((d: { name: string }) => d.name === 'ams1-rt1')
      expect(rtRow).toMatchObject({ bgpEstablished: 2, bgpTotal: 2, bgpDown: 0, bgpPrefixesReceived: null })

      expect(body.collectorPerf).toMatchObject({
        heapLiveBytes: 90_000_000,
        totalAllocBytes: 5_000_000_000,
        allocBytesPerSec: null,
        byStream: {
          interface: { updatesTotal: 900_000, unmappedTotal: 10_000, prefilteredTotal: 4_000_000, decodeErrorsTotal: 0 },
        },
      })
    } finally {
      await app.close()
    }
  })

  test('test_status_bgpSummaryWithPerPeerCounts_preservesExternalPeersAndNonZeroQueues', async () => {
    const baseSummary = [
      {
        device: 'zrh1-rt1',
        telemetryState: 'LIVE',
        peerCount: 4,
        establishedCount: 3,
        downCount: 1,
        externalPeers: 2,
        nonZeroQueues: 3, // 3 queued peers on 1 router must report 3, not 1
        prefixesReceived: 500,
        prefixesAccepted: 490,
        prefixesInstalled: 450,
        prefixesSent: 10,
        notificationsReceived: 1,
        notificationsSent: 0,
        queueInput: 1,
        queueOutput: 5,
        lastUpdate: '2026-12-23T10:00:00Z',
      },
      {
        device: 'ams1-rt1',
        telemetryState: 'LIVE',
        peerCount: 2,
        establishedCount: 2,
        downCount: 0,
        externalPeers: 1,
        nonZeroQueues: 0,
        prefixesReceived: 200,
        prefixesAccepted: 200,
        prefixesInstalled: 200,
        prefixesSent: 5,
        notificationsReceived: 0,
        notificationsSent: 0,
        queueInput: 0,
        queueOutput: 0,
        lastUpdate: '2026-12-23T10:00:00Z',
      },
    ]

    const fullApp = buildApp({
      netbox: fakeNetbox(),
      netstatex: fakeNetstatex({ bgpSummary: vi.fn(async () => baseSummary) }),
    })
    try {
      const fullRes = await fullApp.inject({ method: 'GET', url: '/api/status' })
      expect(fullRes.statusCode).toBe(200)
      expect(fullRes.json().rollups.bgp).toMatchObject({
        routers: 2,
        totalPeers: 6,
        externalPeers: 3,
        nonZeroQueues: 3,
      })
    } finally {
      await fullApp.close()
    }

    // If any single device omits externalPeers/nonZeroQueues, never emit a partial sum
    const partialApp = buildApp({
      netbox: fakeNetbox(),
      netstatex: fakeNetstatex({
        bgpSummary: vi.fn(async () => [
          baseSummary[0]!,
          { ...baseSummary[1]!, externalPeers: undefined, nonZeroQueues: undefined },
        ]),
      }),
    })
    try {
      const partialRes = await partialApp.inject({ method: 'GET', url: '/api/status' })
      expect(partialRes.statusCode).toBe(200)
      expect(partialRes.json().rollups.bgp).toMatchObject({
        externalPeers: null,
        nonZeroQueues: null,
      })
    } finally {
      await partialApp.close()
    }
  })
})
