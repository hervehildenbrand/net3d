import { describe, expect, test } from 'vitest'
import {
  classifyOverallStatus,
  computeRateDelta,
  formatCountCompact,
  formatDurationCompact,
  formatRateCompact,
  inferPromMetricDomain,
  type DeviceMetricsRollups,
  type DeviceStatusRow,
  type EvpnMetricsRollup,
  type VxlanMetricsRollup,
} from './status'

describe('classifyOverallStatus', () => {
  test('test_classifyOverallStatus_collectorDisabled_returnsDisabled', () => {
    expect(
      classifyOverallStatus({
        collectorConfigured: false,
        collectorReachable: false,
        devicesTotal: 0,
        devicesStale: 0,
        devicesUnknown: 0,
        sotReachable: true,
      }),
    ).toBe('disabled')
  })

  test('test_classifyOverallStatus_collectorUnreachable_returnsUnreachable', () => {
    expect(
      classifyOverallStatus({
        collectorConfigured: true,
        collectorReachable: false,
        devicesTotal: 0,
        devicesStale: 0,
        devicesUnknown: 0,
        sotReachable: true,
      }),
    ).toBe('unreachable')
  })

  test('test_classifyOverallStatus_staleOrUnknownDevices_returnsDegraded', () => {
    expect(
      classifyOverallStatus({
        collectorConfigured: true,
        collectorReachable: true,
        devicesTotal: 100,
        devicesStale: 2,
        devicesUnknown: 0,
        sotReachable: true,
      }),
    ).toBe('degraded')

    expect(
      classifyOverallStatus({
        collectorConfigured: true,
        collectorReachable: true,
        devicesTotal: 100,
        devicesStale: 0,
        devicesUnknown: 1,
        sotReachable: true,
      }),
    ).toBe('degraded')
  })

  test('test_classifyOverallStatus_sotUnreachableOrActiveIssues_returnsDegraded', () => {
    expect(
      classifyOverallStatus({
        collectorConfigured: true,
        collectorReachable: true,
        devicesTotal: 50,
        devicesStale: 0,
        devicesUnknown: 0,
        sotReachable: false,
      }),
    ).toBe('degraded')

    expect(
      classifyOverallStatus({
        collectorConfigured: true,
        collectorReachable: true,
        devicesTotal: 50,
        devicesStale: 0,
        devicesUnknown: 0,
        sotReachable: true,
        activeIssuesCount: 1,
      }),
    ).toBe('degraded')
  })

  test('test_classifyOverallStatus_allLiveAndReachable_returnsHealthy', () => {
    expect(
      classifyOverallStatus({
        collectorConfigured: true,
        collectorReachable: true,
        devicesTotal: 50,
        devicesStale: 0,
        devicesUnknown: 0,
        sotReachable: true,
        activeIssuesCount: 0,
      }),
    ).toBe('healthy')
  })
})

describe('computeRateDelta', () => {
  test('test_computeRateDelta_monotonicIncrease_returnsRatePerSecond', () => {
    expect(computeRateDelta(100, 130, 10)).toBeCloseTo(3)
    expect(computeRateDelta(100, 100, 10)).toBe(0)
  })

  test('test_computeRateDelta_counterReset_returnsNull', () => {
    expect(computeRateDelta(500, 12, 30)).toBeNull()
  })

  test('test_computeRateDelta_invalidOrNonPositiveInterval_returnsNull', () => {
    expect(computeRateDelta(null, 10, 5)).toBeNull()
    expect(computeRateDelta(10, null, 5)).toBeNull()
    expect(computeRateDelta(10, 20, 0)).toBeNull()
    expect(computeRateDelta(10, 20, -5)).toBeNull()
    expect(computeRateDelta(Number.NaN, 20, 5)).toBeNull()
    expect(computeRateDelta(10, Number.POSITIVE_INFINITY, 5)).toBeNull()
  })
})

describe('compact formatters', () => {
  test('test_formatRateCompact_ranges_formatsWithSuffix', () => {
    expect(formatRateCompact(null)).toBe('—')
    expect(formatRateCompact(-5)).toBe('—')
    expect(formatRateCompact(0)).toBe('0/s')
    expect(formatRateCompact(42.4)).toBe('42/s')
    expect(formatRateCompact(15420)).toBe('15.4k/s')
    expect(formatRateCompact(2_400_000, ' pps')).toBe('2.4M pps')
  })

  test('test_formatDurationCompact_ranges_formatsHumanCompact', () => {
    expect(formatDurationCompact(null)).toBe('—')
    expect(formatDurationCompact(-10)).toBe('—')
    expect(formatDurationCompact(18)).toBe('18s')
    expect(formatDurationCompact(125)).toBe('2m 5s')
    expect(formatDurationCompact(3 * 3600 + 12 * 60)).toBe('3h 12m')
    expect(formatDurationCompact(14 * 86400 + 6 * 3600)).toBe('14d 6h')
  })

  test('test_formatCountCompact_ranges_formatsShortScale', () => {
    expect(formatCountCompact(null)).toBe('—')
    expect(formatCountCompact(0)).toBe('0')
    expect(formatCountCompact(486)).toBe('486')
    expect(formatCountCompact(65_000)).toBe('65k')
    expect(formatCountCompact(14_200_000)).toBe('14.2M')
    expect(formatCountCompact(18_400_000_000)).toBe('18.4B')
  })

  test('test_formatCountCompact_boundaryRounding_promotesToNextUnit', () => {
    expect(formatCountCompact(999.6)).toBe('1k')
    expect(formatCountCompact(999_600)).toBe('1M')
    expect(formatCountCompact(999_600_000)).toBe('1B')
  })
})

describe('inferPromMetricDomain', () => {
  test('test_inferPromMetricDomain_knownPrefixes_classifiesDomain', () => {
    expect(inferPromMetricDomain('netstatex_telemetry_updates_total')).toBe('collector')
    expect(inferPromMetricDomain('process_resident_memory_bytes')).toBe('collector')
    expect(inferPromMetricDomain('go_goroutines')).toBe('collector')
    expect(inferPromMetricDomain('network_interface_rx_bps')).toBe('interface')
    expect(inferPromMetricDomain('network_lag_degraded')).toBe('interface')
    expect(inferPromMetricDomain('network_optics_rx_los')).toBe('optics')
    expect(inferPromMetricDomain('network_optic_present')).toBe('optics')
    expect(inferPromMetricDomain('network_device_cpu_utilization_ratio')).toBe('resources')
    expect(inferPromMetricDomain('network_device_alarms_active')).toBe('alarms')
    expect(inferPromMetricDomain('network_device_power_watts')).toBe('hardware')
    expect(inferPromMetricDomain('network_bgp_session_state')).toBe('bgp')
    expect(inferPromMetricDomain('network_lldp_neighbor_present')).toBe('lldp')
    expect(inferPromMetricDomain('network_isis_adjacency_state')).toBe('isis')
    expect(inferPromMetricDomain('network_ospf_adjacency_state')).toBe('ospf')
    expect(inferPromMetricDomain('network_bfd_session_state')).toBe('bfd')
    expect(inferPromMetricDomain('network_hardware_psu_fault')).toBe('hardware')
    expect(inferPromMetricDomain('network_resources_cpu_total_pct')).toBe('resources')
    expect(inferPromMetricDomain('network_cpu_utilization_pct')).toBe('resources')
    expect(inferPromMetricDomain('network_alarms_active')).toBe('alarms')
    expect(inferPromMetricDomain('network_ntp_synchronized')).toBe('ntp')
    expect(inferPromMetricDomain('network_qos_queue_dropped_packets_total')).toBe('qos')
    expect(inferPromMetricDomain('network_qos_pfc_rx_pause_packets_total')).toBe('qos')
    expect(inferPromMetricDomain('network_pipeline_drops_total')).toBe('pipeline')
    expect(inferPromMetricDomain('network_pipeline_resource_utilization_ratio')).toBe('pipeline')
    expect(inferPromMetricDomain('network_forwarding_vrf_count')).toBe('forwarding')
    expect(inferPromMetricDomain('network_forwarding_routes')).toBe('forwarding')
    expect(inferPromMetricDomain('network_evpn_evi_count')).toBe('evpn')
    expect(inferPromMetricDomain('network_evpn_esi_oper_state')).toBe('evpn')
    expect(inferPromMetricDomain('network_vxlan_tunnel_oper_state')).toBe('vxlan')
    expect(inferPromMetricDomain('network_vxlan_vni_count')).toBe('vxlan')
    expect(inferPromMetricDomain('network_system_boot_time_seconds')).toBe('system')
    expect(inferPromMetricDomain('custom_unrecognized_metric')).toBe('other')
  })

  test('test_fabricRollupTypes_optionalOnDeviceMetricsRollupsAndDeviceStatusRow', () => {
    const evpn: EvpnMetricsRollup = {
      devicesReporting: 20,
      eviTotal: 120,
      l2VniTotal: 100,
      l3VniTotal: 20,
      esiTotal: 40,
      esiDown: 1,
      macTotal: 4200,
      promSeriesCount: 160,
    }
    const vxlan: VxlanMetricsRollup = {
      devicesReporting: 20,
      tunnelsUp: 19,
      tunnelsDown: 1,
      l2VniTotal: 100,
      l3VniTotal: 20,
      vniDown: 2,
      remoteVtepsMax: 18,
      promSeriesCount: 140,
    }
    const rollups: DeviceMetricsRollups = {
      interfaces: null,
      bgp: null,
      lldp: null,
      optics: null,
      isis: null,
      ospf: null,
      bfd: null,
      hardware: null,
      resources: null,
      alarms: null,
      ntp: null,
      evpn,
      vxlan,
    }
    const row: DeviceStatusRow = {
      name: 'lf601',
      site: 'ams1',
      platform: 'arista-eos',
      softwareVersion: '4.34.0F',
      state: 'live',
      domains: {},
      reconnects: 0,
      ifTotal: 54,
      ifOperUp: 48,
      ifStale: 0,
      trafficBps: 1000,
      activeErrorPorts: 0,
      bgpEstablished: 4,
      bgpTotal: 6,
      bgpDown: 2,
      bgpPrefixesReceived: 500,
      lldpNeighbors: 4,
      opticsPresent: 48,
      opticsAlerts: 0,
      isisUp: null,
      isisTotal: null,
      ospfUp: 2,
      ospfTotal: 2,
      bfdUp: 2,
      bfdTotal: 2,
      powerW: 250,
      maxTempC: 41,
      cpuPct: 12,
      memoryPct: null,
      hardwareFaults: 0,
      activeAlarms: 0,
      ntpSynced: true,
      clockSkewMs: 2,
      drift: [],
      inSot: true,
      evpnEviCount: 12,
      vxlanOperState: 'UP',
      vxlanVniCount: 12,
    }
    expect(rollups.evpn?.esiDown).toBe(1)
    expect(rollups.vxlan?.tunnelsDown).toBe(1)
    expect(row.bgpDown).toBe(2)
    expect(row.evpnEviCount).toBe(12)
    expect(row.vxlanOperState).toBe('UP')
    expect(row.vxlanVniCount).toBe(12)
  })
})
