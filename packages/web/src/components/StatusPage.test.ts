import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import type { SystemStatusResponse } from '@net3d/shared'
import {
  buildSparklinePoints,
  computeVirtualWindow,
  eventSeverityColor,
  filterDeviceRows,
  filterEventRows,
  StatusPage,
} from './StatusPage'

function makeStatus(overrides: Partial<SystemStatusResponse> = {}): SystemStatusResponse {
  return {
    overall: 'degraded',
    checkedAt: '2026-12-06T22:00:00.000Z',
    collector: {
      configured: true,
      reachable: true,
      version: 'v0.2.0-81',
      devicesTotal: 2,
      devicesLive: 1,
      devicesStale: 1,
      devicesUnknown: 0,
      healthLatencyMs: 2,
      promTotalSeries: 12000,
    },
    collectorPerf: {
      available: true,
      scrapeDurationMs: 184,
      uptimeSeconds: 1231200,
      rssBytes: 342 * 1024 * 1024,
      virtualBytes: 1024 ** 3,
      heapAllocBytes: 120 * 1024 * 1024,
      heapInuseBytes: 148 * 1024 * 1024,
      heapSysBytes: 200 * 1024 * 1024,
      goroutines: 1940,
      threads: 14,
      openFds: 524,
      maxFds: 65536,
      cpuCores: 0.41,
      cpuSecondsTotal: 50000,
      gcCount: 2000,
      gcAvgPauseMs: 0.8,
      updatesTotal: 18_400_000_000,
      updatesPerSec: 15400,
      decodeErrorsTotal: 0,
      decodeErrorsDelta: 0,
      unmappedTotal: 500_000,
      unmappedPerSec: 2100,
      prefilteredTotal: 100_000_000_000,
      prefilteredRatio: 0.86,
      wsClients: 2,
      reconnectsTotal: 8,
      reconnectsByDevice: { 'dc3-lf414': 8 },
      history: [
        { ts: 1, cpuCores: 0.3, rssBytes: 300e6, heapInuseBytes: 140e6, goroutines: 1800, updatesPerSec: 12000, unmappedPerSec: 1900 },
        { ts: 2, cpuCores: 0.41, rssBytes: 342e6, heapInuseBytes: 148e6, goroutines: 1940, updatesPerSec: 15400, unmappedPerSec: 2100 },
      ],
    },
    sot: {
      backend: 'netbox',
      reachable: true,
      version: '3.7.8',
      indexedSites: 28,
      totalSites: 28,
      indexedDevices: 486,
      napalmAvailable: true,
    },
    prometheus: {
      configured: true,
      powerTelemetryAvailable: true,
      devices: 571,
    },
    server: {
      nodeVersion: 'v22.0.0',
      uptimeSeconds: 568800,
      rssBytes: 118 * 1024 * 1024,
      heapUsedBytes: 64 * 1024 * 1024,
      cacheEntries: 42,
      diskCacheEnabled: true,
      prewarmEnabled: true,
      indexedSites: 28,
      totalSites: 28,
      liveUpdatesAvailable: true,
    },
    activeIssues: [
      {
        device: 'dc3-lf414',
        site: 'dc3',
        domain: 'interface',
        state: 'STALE',
        lastReceive: '2026-12-06T21:58:00Z',
        lastError: 'dial tcp <redacted-addr>: i/o timeout',
      },
    ],
    reconciliation: {
      collectorDevices: 2,
      matchedInSot: 1,
      collectorOnly: 1,
      sotTotalDevices: 486,
      serialMismatch: 1,
      modelDrift: 0,
      recentlyRebooted: 1,
    },
    rollups: {
      interfaces: {
        totalPorts: 100,
        operUp: 60,
        notUp: 40,
        stalePorts: 2,
        rxBps: 2_410_000_000_000,
        txBps: 2_380_000_000_000,
        totalCapacityBps: 30_000_000_000_000,
        rxPps: 240_000_000,
        txPps: 242_000_000,
        lagTotal: 10,
        lagDegraded: 1,
        activeErrorPorts: 3,
        activeFcsPorts: 1,
        promSeriesCount: 500,
      },
      bgp: {
        routers: 2,
        totalPeers: 10,
        externalPeers: 10,
        established: 9,
        down: 1,
        prefixesReceived: 1_000_000,
        prefixesInstalled: 900_000,
        prefixesSent: 100,
        scrubActiveCount: 0,
        notificationsTotal: 2,
        nonZeroQueues: 0,
        promSeriesCount: 100,
      },
      lldp: {
        devicesReporting: 2,
        neighborsPresent: 20,
        confirmedLinks: 10,
        unconfirmedLinks: 1,
        externalLinks: 2,
        unstableNeighbors: 1,
        promSeriesCount: 20,
      },
      optics: {
        devicesReporting: 2,
        transceiversPresent: 48,
        rxLos: 1,
        txFault: 0,
        domAlarms: 2,
        domWarnings: 4,
        maxTempC: 54.2,
        fecUncorrectablePorts: 1,
        promSeriesCount: 200,
      },
      isis: {
        devicesReporting: 1,
        adjacenciesTotal: 4,
        adjacenciesUp: 4,
        adjacenciesDown: 0,
        lsdbSourcesLive: 1,
        lsdbSourcesTotal: 1,
        lsdbNodes: 10,
        lsdbLinks: 20,
        srNodeSids: 10,
        promSeriesCount: 40,
      },
      ospf: null,
      bfd: {
        devicesReporting: 1,
        sessionsTotal: 8,
        sessionsUp: 7,
        sessionsDown: 1,
        sessionsAdminDown: 0,
        failureTransitionsTotal: 3,
        promSeriesCount: 16,
      },
      hardware: {
        devicesReporting: 2,
        totalPowerW: 850,
        maxTempC: 58,
        psuFaults: 1,
        fanFaults: 0,
        tempAlarms: 0,
        psuCount: 4,
        fanCount: 8,
        tempSensorCount: 24,
        promSeriesCount: 80,
      },
      resources: {
        devicesReporting: 2,
        avgCpuPct: 11.4,
        maxCpuPct: 64,
        avgMemoryPct: 38,
        maxMemoryPct: 76,
        promSeriesCount: 40,
      },
      alarms: {
        devicesReporting: 2,
        activeTotal: 2,
        critical: 1,
        major: 1,
        minor: 0,
        warning: 0,
        promSeriesCount: 2,
      },
      ntp: {
        devicesReporting: 2,
        synced: 2,
        unsynced: 0,
        maxOffsetMs: 4.2,
        maxClockSkewMs: 42,
        promSeriesCount: 4,
      },
    },
    domains: [{ domain: 'interface', devicesTotal: 2, live: 1, stale: 1, unknown: 0, errorCount: 1 }],
    platforms: [{ platform: 'arista-eos', devicesTotal: 2, live: 1, stale: 1, domains: ['interface', 'lldp'] }],
    devices: [
      {
        name: 'dc3-lf414',
        site: 'dc3',
        platform: 'arista-eos',
        softwareVersion: '4.34',
        state: 'stale',
        domains: { interface: { state: 'STALE', lastReceive: null, lastError: 'dial tcp <redacted-addr>: i/o timeout' } },
        reconnects: 8,
        ifTotal: 56,
        ifOperUp: 42,
        ifStale: 2,
        trafficBps: 18_400_000_000,
        activeErrorPorts: 1,
        bgpEstablished: null,
        bgpTotal: null,
        bgpPrefixesReceived: null,
        lldpNeighbors: 14,
        opticsPresent: 48,
        opticsAlerts: 2,
        isisUp: null,
        isisTotal: null,
        ospfUp: null,
        ospfTotal: null,
        bfdUp: 4,
        bfdTotal: 4,
        powerW: 194,
        maxTempC: 44,
        cpuPct: 12,
        memoryPct: 34,
        hardwareFaults: 1,
        activeAlarms: 0,
        ntpSynced: true,
        clockSkewMs: 5,
        drift: ['serial'],
        inSot: true,
      },
      {
        name: 'lab-edge-new',
        site: null,
        platform: 'arista-eos',
        softwareVersion: '4.34',
        state: 'live',
        domains: { interface: { state: 'LIVE', lastReceive: null, lastError: null } },
        reconnects: 0,
        ifTotal: 32,
        ifOperUp: 12,
        ifStale: 0,
        trafficBps: 2_100_000_000,
        activeErrorPorts: 0,
        bgpEstablished: 2,
        bgpTotal: 2,
        bgpPrefixesReceived: 1000,
        lldpNeighbors: 4,
        opticsPresent: 8,
        opticsAlerts: 0,
        isisUp: null,
        isisTotal: null,
        ospfUp: null,
        ospfTotal: null,
        bfdUp: null,
        bfdTotal: null,
        powerW: 140,
        maxTempC: 36,
        cpuPct: 5,
        memoryPct: 22,
        hardwareFaults: 0,
        activeAlarms: 0,
        ntpSynced: true,
        clockSkewMs: 2,
        drift: [],
        inSot: false,
      },
    ],
    recentEvents: [
      { seq: 1, timestamp: '2026-12-06T21:12:51Z', type: 'device', device: 'dc3-lf414', domain: 'interface', change: 'telemetry_state LIVE -> STALE' },
      { seq: 2, timestamp: '2026-12-06T21:11:42Z', type: 'bfd', device: 'dc3-lf414', interface: 'et-0/0/1', change: 'session_state UP -> DOWN' },
    ],
    semanticMetrics: [
      { name: 'interface.rx_bps', domain: 'interface', kind: 'gauge', unit: 'bps', description: 'Received bps', promSeriesCount: 100 },
    ],
    promFamilies: [{ name: 'network_interface_oper_state', domain: 'interface', seriesCount: 100 }],
    activeFamilies: ['interfaces', 'bgp', 'lldp', 'optics', 'isis', 'bfd', 'hardware', 'resources', 'alarms', 'ntp'],
    nonGnmiSources: [
      { id: 'prometheus-history', label: 'Prometheus History', active: true, detail: '571 devices' },
    ],
    ...overrides,
  }
}

describe('StatusPage helpers & rendering', () => {
  test('test_buildSparklinePoints_series_producesSvgPolylineCoordinates', () => {
    expect(buildSparklinePoints([null, null])).toBe('')
    const pts = buildSparklinePoints([10, 20, 15, 30], 280, 22)
    expect(pts.split(' ')).toHaveLength(4)
    expect(pts).not.toContain('NaN')
  })

  test('test_filterDeviceRows_chipsAndSearch_filtersAccurately', () => {
    const devs = makeStatus().devices
    expect(filterDeviceRows(devs, 'all', '')).toHaveLength(2)
    expect(filterDeviceRows(devs, 'issues', '').map((d) => d.name)).toEqual(['dc3-lf414'])
    expect(filterDeviceRows(devs, 'bgp', '').map((d) => d.name)).toEqual(['lab-edge-new'])
    expect(filterDeviceRows(devs, 'drift', '').map((d) => d.name)).toEqual(['dc3-lf414'])
    expect(filterDeviceRows(devs, 'collectorOnly', '').map((d) => d.name)).toEqual(['lab-edge-new'])
    expect(filterDeviceRows(devs, 'all', 'dc3').map((d) => d.name)).toEqual(['dc3-lf414'])
  })

  test('test_filterEventRows_typeFilter_returnsMatchingEvents', () => {
    const evs = makeStatus().recentEvents
    expect(filterEventRows(evs, 'all')).toHaveLength(2)
    expect(filterEventRows(evs, 'bfd')).toHaveLength(1)
  })

  test('test_StatusPage_healthyAndDegraded_rendersNotUpLabelAndHealthCard', () => {
    const html = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus(),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('System &amp; Telemetry Status')
    expect(html).toContain('Not UP / Shut')
    expect(html).toContain('CPU / Mem / Alarms / NTP')
    expect(html).toContain('342 MiB')
    expect(html).toContain('dc3-lf414')
    expect(html).toContain('&lt;redacted-addr&gt;')
  })

  test('test_StatusPage_olderCollectorWithoutHealthOrMetrics_hidesHealthCardAndShowsDegradedReason', () => {
    const base = makeStatus()
    const degraded = makeStatus({
      collectorPerf: {
        ...base.collectorPerf,
        available: false,
        unavailableReason: 'HTTP 503',
      },
      rollups: {
        ...base.rollups,
        interfaces: null,
        optics: null,
        resources: null,
        alarms: null,
        ntp: null,
      },
      activeFamilies: ['bgp', 'lldp', 'isis', 'bfd', 'hardware'],
    })

    const html = renderToStaticMarkup(
      createElement(StatusPage, {
        status: degraded,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('HTTP 503')
    expect(html).toContain(
      'Collector performance stats unavailable (HTTP 503). API-derived protocol rollups below remain live.',
    )
    expect(html).not.toContain('Collector <code>/metrics</code> performance scrape unavailable')
    expect(html).not.toContain('CPU / Mem / Alarms / NTP')
    expect(html).not.toContain('Not UP / Shut')

    const collectingHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({
          collectorPerf: {
            ...base.collectorPerf,
            available: false,
            unavailableReason: 'Collecting /metrics…',
          },
        }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(collectingHtml).toContain('Collecting <code>/metrics</code> performance')
  })

  test('test_StatusPage_disabledCollector_rendersDisabledBannerAndStillShowsServerAndSot', () => {
    const base = makeStatus()
    const disabled = makeStatus({
      overall: 'disabled',
      collector: { ...base.collector, configured: false, reachable: false, version: null, devicesTotal: 0, devicesLive: 0, devicesStale: 0 },
      collectorPerf: { ...base.collectorPerf, available: false, unavailableReason: 'NetStateX not configured' },
      activeIssues: [],
      devices: [],
      rollups: {
        interfaces: null, bgp: null, lldp: null, optics: null, isis: null, ospf: null, bfd: null, hardware: null, resources: null, alarms: null, ntp: null,
      },
      activeFamilies: [],
    })
    const html = renderToStaticMarkup(
      createElement(StatusPage, {
        status: disabled,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('COLLECTOR DISABLED')
    expect(html).toContain('NetBox SoT')
    expect(html).toContain('net3d Server')
    expect(html).toContain('118 MiB')
  })

  test('test_StatusPage_nullAlarmsRollupWithHealthResources_rendersDashNotZeroAlarms', () => {
    const base = makeStatus()
    const partial = makeStatus({
      rollups: { ...base.rollups, alarms: null },
      activeFamilies: base.activeFamilies.filter((f) => f !== 'alarms'),
    })
    const html = renderToStaticMarkup(
      createElement(StatusPage, {
        status: partial,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('— alm')
    expect(html).not.toContain('0 active alm')
  })

  test('test_StatusPage_ppsSpacingAndEventRecoveryColor_formatsCleanly', () => {
    const html = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus(),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('482M pps')
    expect(
      eventSeverityColor({
        seq: 9,
        timestamp: '2026-12-06T21:15:00Z',
        type: 'device',
        device: 'r1',
        domain: 'interface',
        change: 'telemetry_state STALE -> LIVE',
      }),
    ).toBe('#15803d')
    expect(
      eventSeverityColor({
        seq: 10,
        timestamp: '2026-12-06T21:15:05Z',
        type: 'device',
        device: 'r1',
        domain: 'interface',
        change: 'telemetry_state LIVE -> STALE',
      }),
    ).toBe('#b45309')
  })

  test('test_StatusPage_dataPlaneRollups_rendersConditionalCardOnlyWhenPresent', () => {
    // Hidden by default when qos/pipeline/forwarding rollups are absent/null
    const baseHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus(),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(baseHtml).not.toContain('QoS / Pipeline / Forwarding')

    const withDataPlane = makeStatus({
      rollups: {
        ...makeStatus().rollups,
        qos: {
          devicesReporting: 4,
          queuesTotal: 2000,
          queuesWithDrops: 6,
          interfacesWithDrops: 3,
          totalDroppedPps: 18.4,
          pfcWatchdogDevices: 1,
          promSeriesCount: 4000,
        },
        pipeline: {
          devicesReporting: 4,
          componentsTotal: 14,
          totalDropRate: 10.8,
          totalErrorRate: 0,
          devicesWithErrors: 0,
          maxResourceUtilizationPct: 80.4,
          promSeriesCount: 2400,
        },
        forwarding: {
          devicesReporting: 6,
          vrfCountTotal: 230,
          totalIpv4Entries: 8471,
          totalIpv6Entries: 70,
          totalMplsEntries: 672,
          desyncedDevices: 0,
          fibAnomaliesTotal: 0,
          promSeriesCount: 1064,
        },
      },
      activeFamilies: [...makeStatus().activeFamilies, 'qos', 'pipeline', 'forwarding'],
    })

    const w3Html = renderToStaticMarkup(
      createElement(StatusPage, {
        status: withDataPlane,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(w3Html).toContain('QoS / Pipeline / Forwarding')
    expect(w3Html).toContain('Data plane')
    expect(w3Html).toContain('18.4 pps')
    expect(w3Html).toContain('10.8/s')
    expect(w3Html).toContain('230')
    expect(w3Html).toContain('80.4%')
    expect(w3Html).toContain('7,464 series')

    // Pipeline error onset renders crimson, while watchdog reset to 0 does not
    expect(
      eventSeverityColor({
        seq: 30,
        timestamp: '2026-12-07T12:00:00Z',
        type: 'pipeline',
        device: 'r1',
        interface: 'IC0',
        change: 'changed',
        field: 'error_count',
        from: '0',
        to: '2',
      }),
    ).toBe('#dc2626')
    expect(
      eventSeverityColor({
        seq: 31,
        timestamp: '2026-12-07T12:00:05Z',
        type: 'qos',
        device: 'r1',
        interface: 'Ethernet1',
        change: 'changed',
        field: 'pfc_watchdog_detected',
        from: '1',
        to: '0',
      }),
    ).toBe('#64748b')
    expect(
      eventSeverityColor({
        seq: 32,
        timestamp: '2026-12-07T12:00:10Z',
        type: 'forwarding',
        device: 'r1',
        change: 'changed',
        field: 'fib_anomalies',
        from: '0',
        to: '2',
      }),
    ).toBe('#b45309')
    expect(
      eventSeverityColor({
        seq: 33,
        timestamp: '2026-12-07T12:00:15Z',
        type: 'forwarding',
        device: 'r1',
        change: 'changed',
        field: 'aft_state_synced',
        from: 'true',
        to: 'false',
      }),
    ).toBe('#dc2626')

    // FIB anomalies alone (with 0 desynced devices) warn in amber without turning the data-plane card critical red
    const anomOnlyDataPlane = makeStatus({
      rollups: {
        ...makeStatus().rollups,
        qos: {
          devicesReporting: 4,
          queuesTotal: 2000,
          queuesWithDrops: 0,
          interfacesWithDrops: 0,
          totalDroppedPps: 0,
          pfcWatchdogDevices: 0,
          promSeriesCount: 4000,
        },
        pipeline: {
          devicesReporting: 4,
          componentsTotal: 14,
          totalDropRate: 0,
          totalErrorRate: 0,
          devicesWithErrors: 0,
          maxResourceUtilizationPct: 50,
          promSeriesCount: 2400,
        },
        forwarding: {
          devicesReporting: 6,
          vrfCountTotal: 230,
          totalIpv4Entries: 8471,
          totalIpv6Entries: 70,
          totalMplsEntries: 672,
          desyncedDevices: 0,
          fibAnomaliesTotal: 3,
          promSeriesCount: 1064,
        },
      },
      activeFamilies: [...makeStatus().activeFamilies, 'qos', 'pipeline', 'forwarding'],
    })
    const anomHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: anomOnlyDataPlane,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    const cardEnd = anomHtml.indexOf('QoS / Pipeline / Forwarding')
    const cardStart = anomHtml.lastIndexOf('<div style="background:#ffffff;', cardEnd)
    const cardFooter = anomHtml.indexOf('Devices →', cardEnd)
    const w3Card = anomHtml.slice(cardStart, cardFooter)
    expect(w3Card).toContain('0 desync · 3 anom')
    expect(w3Card).toContain('color:#b45309')
    expect(w3Card).toContain('border-left:3px solid #d97706')
    expect(w3Card).not.toContain('#dc2626')
  })

  test('test_statusPageVirtualWindow_486Rows_rendersOnlyVisibleSlicePlusOverscan', () => {
    const win0 = computeVirtualWindow({
      totalCount: 486,
      scrollTop: 0,
      viewportHeight: 540,
      rowHeight: 28,
      overscan: 6,
    })
    expect(win0.start).toBe(0)
    expect(win0.end).toBe(26)
    expect(win0.topSpacerPx).toBe(0)
    expect(win0.bottomSpacerPx).toBe((486 - 26) * 28)

    const winMid = computeVirtualWindow({
      totalCount: 486,
      scrollTop: 2800,
      viewportHeight: 540,
      rowHeight: 28,
      overscan: 6,
    })
    expect(winMid.start).toBe(94)
    expect(winMid.end).toBe(126)
    expect(winMid.topSpacerPx).toBe(94 * 28)
    expect(winMid.bottomSpacerPx).toBe((486 - 126) * 28)

    const base = makeStatus()
    const template = base.devices[0]!
    const devices = Array.from({ length: 486 }, (_, i) => ({
      ...template,
      name: `dev-${String(i).padStart(3, '0')}`,
      site: 'ams1',
    }))
    const html = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({ devices, deviceCount: 486 }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'devices',
      }),
    )

    expect(html).toContain('dev-000')
    expect(html).not.toContain('dev-485')
    const renderedRows = (html.match(/data-device-row="1"/g) ?? []).length
    expect(renderedRows).toBeGreaterThan(0)
    expect(renderedRows).toBeLessThanOrEqual(40)
  })

  test('test_StatusPage_fabricRollupCard_rendersConditionallyAndUpdatesIgpFooter', () => {
    const baseHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus(),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(baseHtml).not.toContain('EVPN / VXLAN')
    expect(baseHtml).toContain('Junos/EVO/EOS IS-IS · IOS-XR/EOS OSPF')

    const withFabric = makeStatus({
      rollups: {
        ...makeStatus().rollups,
        evpn: {
          devicesReporting: 12,
          eviTotal: 48,
          l2VniTotal: 400,
          l3VniTotal: 9,
          esiTotal: 24,
          esiDown: 1,
          macTotal: null,
          promSeriesCount: 160,
        },
        vxlan: {
          devicesReporting: 12,
          tunnelsUp: 11,
          tunnelsDown: 1,
          l2VniTotal: 400,
          l3VniTotal: 9,
          vniDown: 2,
          remoteVtepsMax: 18,
          promSeriesCount: 240,
        },
      },
      activeFamilies: [...makeStatus().activeFamilies, 'evpn', 'vxlan'],
    })

    const fabricHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: withFabric,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(fabricHtml).toContain('EVPN / VXLAN')
    expect(fabricHtml).toContain('12 switches')
    expect(fabricHtml).toContain('11/12 VXLAN up')
    expect(fabricHtml).toContain('400 / 9')
    expect(fabricHtml).toContain('1 tun · 2 VNI')
    expect(fabricHtml).toContain('24 (1 down)')
    expect(fabricHtml).toContain('18')
    expect(fabricHtml).toContain('400 series · opt-in EOS fabric')
    expect(fabricHtml).toContain('Fabric →')
  })

  test('test_StatusPage_fabricDeviceFilterColumnAndEvents_preservesVirtualRowHeight', () => {
    const base = makeStatus()
    const devs = [
      {
        ...base.devices[0]!,
        name: 'ams1-lf-01',
        state: 'live' as const,
        opticsAlerts: 0,
        hardwareFaults: 0,
        activeAlarms: 0,
        activeErrorPorts: 0,
        evpnEviCount: 12,
        vxlanOperState: 'DOWN',
        vxlanVniCount: 409,
        bgpDown: 0,
      },
      {
        ...base.devices[1]!,
        name: 'ams1-lf-02',
        state: 'live' as const,
        opticsAlerts: 0,
        hardwareFaults: 0,
        activeAlarms: 0,
        activeErrorPorts: 0,
        evpnEviCount: 12,
        vxlanOperState: 'UP',
        vxlanVniCount: 409,
        bgpDown: 2,
      },
      {
        ...base.devices[1]!,
        name: 'ams1-sp-01',
        state: 'live' as const,
        opticsAlerts: 0,
        hardwareFaults: 0,
        activeAlarms: 0,
        activeErrorPorts: 0,
        evpnEviCount: 4,
        vxlanOperState: null,
        vxlanVniCount: null,
        bgpDown: 0,
      },
      {
        ...base.devices[1]!,
        name: 'ams1-cr-01',
        state: 'live' as const,
        opticsAlerts: 0,
        hardwareFaults: 0,
        activeAlarms: 0,
        activeErrorPorts: 0,
        bgpDown: 0,
      },
    ]

    expect(filterDeviceRows(devs, 'fabric', '').map((d) => d.name)).toEqual([
      'ams1-lf-01',
      'ams1-lf-02',
      'ams1-sp-01',
    ])
    expect(filterDeviceRows(devs, 'issues', '').map((d) => d.name)).toEqual([
      'ams1-lf-01',
      'ams1-lf-02',
    ])

    const devicesHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({ devices: devs, deviceCount: devs.length }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'devices',
      }),
    )
    expect(devicesHtml).toContain('EVPN/VXLAN')
    expect(devicesHtml).toContain('>Fabric<')
    expect(devicesHtml).toContain('VXLAN DOWN')
    expect(devicesHtml).toContain('VXLAN UP')
    expect(devicesHtml).toContain('409 VNI')
    expect(devicesHtml).toContain('4 EVI')
    expect(devicesHtml).toContain('height:28px')

    // When no fabric fields exist, Fabric column and EVPN/VXLAN chip stay hidden (colSpan=10)
    const noFabricDevicesHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({ devices: [] }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'devices',
      }),
    )
    expect(noFabricDevicesHtml).not.toContain('EVPN/VXLAN')
    expect(noFabricDevicesHtml).not.toContain('>Fabric<')
    expect(noFabricDevicesHtml).toContain('colSpan="10"')

    const emptyFabricDevicesHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({
          devices: [],
          rollups: {
            ...makeStatus().rollups,
            evpn: {
              devicesReporting: 1,
              eviTotal: 4,
              l2VniTotal: 2,
              l3VniTotal: 2,
              esiTotal: 1,
              esiDown: 0,
              macTotal: null,
              promSeriesCount: 10,
            },
          },
        }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'devices',
      }),
    )
    expect(emptyFabricDevicesHtml).toContain('colSpan="11"')

    // Recent Events Tab includes evpn & vxlan chips and vtep_disappeared amber color
    const eventsHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus(),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'events',
      }),
    )
    expect(eventsHtml).toContain('>evpn<')
    expect(eventsHtml).toContain('>vxlan<')
    expect(
      eventSeverityColor({
        seq: 42,
        timestamp: '2026-12-08T12:00:00Z',
        type: 'vxlan',
        device: 'ams1-lf-01',
        interface: 'Vxlan1',
        change: 'disappeared',
        field: 'vtep_disappeared',
      }),
    ).toBe('#b45309')
  })

  test('test_StatusPage_vxlanVniDownEvpnEsiDownAndEvpnOnlyVnis_filterIssueRedFabricCellAndCard', () => {
    const base = makeStatus()
    const devs = [
      {
        ...base.devices[1]!,
        name: 'ams1-lf-vni-down',
        state: 'live' as const,
        opticsAlerts: 0,
        hardwareFaults: 0,
        activeAlarms: 0,
        activeErrorPorts: 0,
        bgpDown: 0,
        evpnEviCount: 12,
        evpnEsiDown: 0,
        vxlanOperState: 'UP',
        vxlanVniCount: 409,
        vxlanVniDown: 2,
      },
      {
        ...base.devices[1]!,
        name: 'ams1-sp-esi-down',
        state: 'live' as const,
        opticsAlerts: 0,
        hardwareFaults: 0,
        activeAlarms: 0,
        activeErrorPorts: 0,
        bgpDown: 0,
        evpnEviCount: 4,
        evpnEsiDown: 1,
        vxlanOperState: null,
        vxlanVniCount: null,
        vxlanVniDown: null,
      },
      {
        ...base.devices[1]!,
        name: 'ams1-lf-healthy',
        state: 'live' as const,
        opticsAlerts: 0,
        hardwareFaults: 0,
        activeAlarms: 0,
        activeErrorPorts: 0,
        bgpDown: 0,
        evpnEviCount: 12,
        evpnEsiDown: 0,
        vxlanOperState: 'UP',
        vxlanVniCount: 409,
        vxlanVniDown: 0,
      },
    ]

    expect(filterDeviceRows(devs, 'issues', '').map((d) => d.name)).toEqual([
      'ams1-lf-vni-down',
      'ams1-sp-esi-down',
    ])

    const devicesHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({ devices: devs, deviceCount: devs.length }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'devices',
      }),
    )
    expect(devicesHtml).toContain('2 VNI!')
    expect(devicesHtml).toContain('1 ESI down')
    // VXLAN UP with vniDown > 0 must NOT paint green #15803d for the faulted row
    const vniDownRowHtml = devicesHtml.slice(
      devicesHtml.indexOf('ams1-lf-vni-down'),
      devicesHtml.indexOf('ams1-sp-esi-down'),
    )
    expect(vniDownRowHtml).toContain('color:#dc2626;font-weight:700">VXLAN UP')
    expect(vniDownRowHtml).toContain('color:#dc2626;font-weight:700"> · 2 VNI!')
    expect(vniDownRowHtml).not.toContain('color:#15803d;font-weight:600">VXLAN UP')
    expect(devicesHtml).toContain('height:28px')

    // EVPN-only rollup (vxlan === null) displays EVPN L2+L3 VNI total instead of "— VNIs"
    const evpnOnlyHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({
          rollups: {
            ...base.rollups,
            evpn: {
              devicesReporting: 4,
              eviTotal: 48,
              l2VniTotal: 400,
              l3VniTotal: 9,
              esiTotal: 8,
              esiDown: 0,
              macTotal: null,
              promSeriesCount: 64,
            },
            vxlan: null,
          },
          activeFamilies: [...base.activeFamilies, 'evpn'],
        }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(evpnOnlyHtml).toContain('EVPN / VXLAN')
    expect(evpnOnlyHtml).toContain('409')
    expect(evpnOnlyHtml).not.toContain('— <!-- -->VNIs')
    expect(evpnOnlyHtml).not.toContain('— VNIs')
  })

  test('test_StatusPage_showsReliabilityTabWhenCollectorConfiguredAndHidesWhenUnconfigured', () => {
    const reliability = {
      window: '30d' as const,
      generatedAt: '2026-12-08T17:00:00Z',
      retentionDays: 31,
      fleet: {
        linkCount: 2,
        observedLinkCount: 2,
        availabilityPct: 99.95,
        grade: 'three-nines' as const,
        meetingFourNines: 1,
        flappingLinks: 0,
        downLinks: 0,
        maintLinks: 0,
        totalFlaps: 1,
        worstLinkId: 'cid:CID-1',
      },
      carriers: [
        {
          provider: 'Telia',
          linkCount: 2,
          availabilityPct: 99.95,
          grade: 'three-nines' as const,
          meetingFourNines: 1,
          totalFlaps: 1,
          totalDownSec: 1200,
        },
      ],
      links: [
        {
          id: 'cid:CID-1',
          cid: 'CID-1',
          edgeId: 'ams-core-1~fra-core-1',
          siteA: 'AMS1',
          siteZ: 'FRA1',
          provider: 'Telia',
          capacityBps: 100e9,
          ends: [],
          currentState: 'up' as const,
          availabilityPct: 99.91,
          grade: 'three-nines' as const,
          observedSec: 2_592_000,
          upSec: 2_590_800,
          downSec: 1200,
          maintSec: 0,
          unknownSec: 0,
          flaps: 1,
          mttrSec: 1200,
          upSince: '2026-12-01T00:00:00Z',
          lastTransitionAt: '2026-12-01T00:00:00Z',
        },
      ],
    }

    // Configured collector: tab is visible and renders scorecard when selected
    const configuredHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus(),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'reliability',
        reliability,
        reliabilityWindow: '30d',
      }),
    )
    expect(configuredHtml).toContain('Link Reliability (2)')
    expect(configuredHtml).toContain('Fleet Uptime')
    expect(configuredHtml).toContain('CID-1')

    // Unconfigured collector: Link Reliability tab is hidden completely
    const base = makeStatus()
    const unconfiguredHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: makeStatus({
          overall: 'disabled',
          collector: { ...base.collector, configured: false, reachable: false },
        }),
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'reliability',
        reliability,
        reliabilityWindow: '30d',
      }),
    )
    expect(unconfiguredHtml).not.toContain('Link Reliability')
    expect(unconfiguredHtml).not.toContain('Fleet Uptime')
  })

  test('test_StatusPage_statsSourceOptionA_rendersStatsHeaderAndEntityCountsWhileFallbackKeepsMetrics', () => {
    const base = makeStatus()
    const statsStatus = makeStatus({
      collector: {
        ...base.collector,
        promTotalSeries: null,
        statsSource: 'stats',
        totalEntities: 120450,
        entityCounts: {
          interface: 36000,
          bgp: 45000,
          lldp: 1200,
          optics: 9120,
          bfd: 300,
          hardware: 2500,
          resources: 487,
          alarms: 12,
          ntp: 900,
        },
      },
      rollups: {
        ...base.rollups,
        interfaces: { ...base.rollups.interfaces!, promSeriesCount: 0 },
        bgp: { ...base.rollups.bgp!, promSeriesCount: 0 },
        lldp: { ...base.rollups.lldp!, promSeriesCount: 0 },
        optics: { ...base.rollups.optics!, promSeriesCount: 0 },
        bfd: { ...base.rollups.bfd!, promSeriesCount: 0 },
        hardware: { ...base.rollups.hardware!, promSeriesCount: 0 },
        resources: { ...base.rollups.resources!, promSeriesCount: 0 },
        alarms: { ...base.rollups.alarms!, promSeriesCount: 0 },
        ntp: { ...base.rollups.ntp!, promSeriesCount: 0 },
      },
    })

    const statsHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: statsStatus,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(statsHtml).toContain('/api/v1/stats · 60s refresh · 120,450 entities')
    expect(statsHtml).toContain('36,000 entities')
    expect(statsHtml).toContain('45,000 entities')
    expect(statsHtml).toContain('9,120 entities')
    expect(statsHtml).not.toContain('/metrics streamed')
    expect(statsHtml).not.toContain('Metrics unavailable')

    const statsRegistryHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: statsStatus,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'registry',
      }),
    )
    expect(statsRegistryHtml).toContain('1 semantic metrics · 120,450 entities')
    expect(statsRegistryHtml).not.toContain('series count unavailable')

    // Fallback to /metrics preserves existing /metrics text
    const fallbackStatus = makeStatus({
      collector: {
        ...base.collector,
        promTotalSeries: 12000,
        statsSource: 'metrics',
        totalEntities: null,
        entityCounts: null,
      },
    })
    const fallbackHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: fallbackStatus,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(fallbackHtml).toContain('/metrics streamed · 30s cache · 12,000 series')

    const fallbackRegistryHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status: fallbackStatus,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'registry',
      }),
    )
    expect(fallbackRegistryHtml).toContain('1 semantic metrics · 12,000 live series')
  })

  test('test_statusPage_bgpSummaryNullCounts_rendersUnknownHonestly', () => {
    const base = makeStatus()
    const status = makeStatus({
      rollups: {
        ...base.rollups,
        bgp: {
          ...base.rollups.bgp!,
          externalPeers: null,
          nonZeroQueues: null,
        },
      },
    })
    const html = renderToStaticMarkup(
      createElement(StatusPage, {
        status,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
      }),
    )
    expect(html).toContain('>peers</span>')
    expect(html).not.toContain('ext)')
    expect(html).toMatch(/2 \/ (?:<!-- -->)?<span style="color:#64748b">—<\/span>/)
  })

  test('test_StatusPage_gridTracks_clampMinWidthForNarrowPhones', () => {
    const status = makeStatus()
    const liveHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'live',
      }),
    )

    // No multi-card grid uses an unbounded pixel minimum that overflows 320px viewports
    expect(liveHtml).not.toMatch(/minmax\(\s*\d+px\s*,/i)
    expect(liveHtml).toContain('minmax(min(320px, 100%), 1fr)')
    expect(liveHtml).toContain('minmax(min(280px, 100%), 1fr)')
    expect(liveHtml).toContain('minmax(min(220px, 100%), 1fr)')
    expect(liveHtml).toContain('minmax(min(180px, 100%), 1fr)')
    expect(liveHtml).toContain('minmax(min(150px, 100%), 1fr)')
    expect(liveHtml).toContain('safe-area-inset-top')
    expect(liveHtml).toContain('safe-area-inset-bottom')
    expect(liveHtml).toContain('height:100dvh')
    expect(liveHtml).toContain('net3d-scroll-strip')

    const devicesHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'devices',
      }),
    )
    expect(devicesHtml).toContain('class="net3d-mobile-input"')

    const registryHtml = renderToStaticMarkup(
      createElement(StatusPage, {
        status,
        isLoading: false,
        isFetching: false,
        isError: false,
        autoRefresh: true,
        onToggleAutoRefresh: () => {},
        onRefresh: () => {},
        onClose: () => {},
        initialTab: 'registry',
      }),
    )
    expect(registryHtml).toContain('class="net3d-mobile-input"')
  })
})
