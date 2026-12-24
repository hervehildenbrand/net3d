import type { CollectorEventEntry } from './linkhealth'

export type StatusOverallState = 'healthy' | 'degraded' | 'unreachable' | 'disabled'

export interface CollectorStatusSummary {
  configured: boolean
  reachable: boolean
  version: string | null
  devicesTotal: number
  devicesLive: number
  devicesStale: number
  devicesUnknown: number
  healthLatencyMs: number | null
  entityCounts?: Record<string, number> | null
  totalEntities?: number | null
  statsSource?: 'stats' | 'metrics' | null
}

export interface SotStatusSummary {
  backend: 'netbox' | 'infrahub'
  reachable: boolean
  version: string | null
  indexedSites: number
  totalSites: number
  indexedDevices: number
  napalmAvailable: boolean
}

export interface PrometheusStatusSummary {
  configured: boolean
  powerTelemetryAvailable: boolean
}

export interface StatusSummaryResponse {
  overall: StatusOverallState
  checkedAt: string
  collector: CollectorStatusSummary
  sot: SotStatusSummary
  prometheus: PrometheusStatusSummary
}

export interface NetstatexPerfSample {
  ts: number
  cpuCores: number | null
  rssBytes: number | null
  heapInuseBytes: number | null
  goroutines: number | null
  updatesPerSec: number | null
  unmappedPerSec: number | null
}

export interface NetstatexStreamStats {
  updatesTotal: number
  unmappedTotal: number
  prefilteredTotal: number
  decodeErrorsTotal: number
}

export interface NetstatexCollectorPerf {
  available: boolean
  unavailableReason?: string
  scrapeDurationMs: number | null
  uptimeSeconds: number | null
  rssBytes: number | null
  virtualBytes: number | null
  heapAllocBytes: number | null
  heapInuseBytes: number | null
  heapSysBytes: number | null
  heapLiveBytes?: number | null
  totalAllocBytes?: number | null
  allocBytesPerSec?: number | null
  goroutines: number | null
  threads: number | null
  openFds: number | null
  maxFds: number | null
  cpuCores: number | null
  cpuSecondsTotal: number | null
  gcCount: number | null
  gcAvgPauseMs: number | null
  updatesTotal: number | null
  updatesPerSec: number | null
  decodeErrorsTotal: number | null
  decodeErrorsDelta: number | null
  unmappedTotal: number | null
  unmappedPerSec: number | null
  prefilteredTotal: number | null
  prefilteredRatio: number | null
  wsClients: number | null
  reconnectsTotal: number
  reconnectsByDevice: Record<string, number>
  byStream?: Record<string, NetstatexStreamStats> | null
  history: NetstatexPerfSample[]
}

export interface ServerRuntimeStatus {
  nodeVersion: string
  uptimeSeconds: number
  rssBytes: number
  heapUsedBytes: number
  cacheEntries: number
  diskCacheEnabled: boolean
  prewarmEnabled: boolean
  indexedSites: number
  totalSites: number
  liveUpdatesAvailable: boolean
}

export interface ActiveStreamIssue {
  device: string
  site: string | null
  domain: string
  state: string
  lastReceive: string | null
  lastError: string | null
}

export interface ReconciliationSummary {
  collectorDevices: number
  matchedInSot: number
  collectorOnly: number
  sotTotalDevices: number
  serialMismatch: number
  modelDrift: number
  recentlyRebooted: number
}

export interface InterfaceMetricsRollup {
  totalPorts: number
  operUp: number
  notUp: number
  stalePorts: number
  rxBps: number
  txBps: number
  totalCapacityBps: number
  rxPps: number
  txPps: number
  lagTotal: number
  lagDegraded: number
  activeErrorPorts: number
  activeFcsPorts: number
  promSeriesCount: number
}

export interface BgpMetricsRollup {
  routers: number
  totalPeers: number
  externalPeers: number | null
  established: number
  down: number
  prefixesReceived: number
  prefixesInstalled: number
  prefixesSent: number
  scrubActiveCount: number
  notificationsTotal: number
  nonZeroQueues: number | null
  promSeriesCount: number
}

export interface LldpMetricsRollup {
  devicesReporting: number
  neighborsPresent: number
  confirmedLinks: number
  unconfirmedLinks: number
  externalLinks: number
  unstableNeighbors: number
  promSeriesCount: number
}

export interface OpticsMetricsRollup {
  devicesReporting: number
  transceiversPresent: number
  rxLos: number
  txFault: number
  domAlarms: number
  domWarnings: number
  maxTempC: number | null
  fecUncorrectablePorts: number
  promSeriesCount: number
}

export interface IsisMetricsRollup {
  devicesReporting: number
  adjacenciesTotal: number
  adjacenciesUp: number
  adjacenciesDown: number
  lsdbSourcesLive: number
  lsdbSourcesTotal: number
  lsdbNodes: number
  lsdbLinks: number
  srNodeSids: number
  promSeriesCount: number
}

export interface OspfMetricsRollup {
  devicesReporting: number
  adjacenciesTotal: number
  adjacenciesUp: number
  adjacenciesDown: number
  promSeriesCount: number
}

export interface BfdMetricsRollup {
  devicesReporting: number
  sessionsTotal: number
  sessionsUp: number
  sessionsDown: number
  sessionsAdminDown: number
  failureTransitionsTotal: number
  promSeriesCount: number
}

export interface HardwareMetricsRollup {
  devicesReporting: number
  totalPowerW: number
  maxTempC: number | null
  psuFaults: number
  fanFaults: number
  tempAlarms: number
  psuCount: number
  fanCount: number
  tempSensorCount: number
  promSeriesCount: number
}

export interface ResourcesMetricsRollup {
  devicesReporting: number
  avgCpuPct: number | null
  maxCpuPct: number | null
  avgMemoryPct: number | null
  maxMemoryPct: number | null
  promSeriesCount: number
}

export interface AlarmsMetricsRollup {
  devicesReporting: number
  activeTotal: number
  critical: number
  major: number
  minor: number
  warning: number
  promSeriesCount: number
}

export interface NtpMetricsRollup {
  devicesReporting: number
  synced: number
  unsynced: number
  maxOffsetMs: number | null
  maxClockSkewMs: number | null
  promSeriesCount: number
}

export interface QoSMetricsRollup {
  devicesReporting: number
  queuesTotal: number
  queuesWithDrops: number
  interfacesWithDrops: number
  totalDroppedPps: number | null
  pfcWatchdogDevices: number
  promSeriesCount: number
}

export interface PipelineMetricsRollup {
  devicesReporting: number
  componentsTotal: number
  totalDropRate: number | null
  totalErrorRate: number | null
  devicesWithErrors: number
  maxResourceUtilizationPct: number | null
  promSeriesCount: number
}

export interface ForwardingMetricsRollup {
  devicesReporting: number
  vrfCountTotal: number
  totalIpv4Entries: number | null
  totalIpv6Entries: number | null
  totalMplsEntries: number | null
  desyncedDevices: number
  fibAnomaliesTotal: number
  promSeriesCount: number
}

export interface EvpnMetricsRollup {
  devicesReporting: number
  eviTotal: number
  l2VniTotal: number
  l3VniTotal: number
  esiTotal: number
  esiDown: number
  macTotal: number | null
  promSeriesCount: number
}

export interface VxlanMetricsRollup {
  devicesReporting: number
  tunnelsUp: number
  tunnelsDown: number
  l2VniTotal: number
  l3VniTotal: number
  vniDown: number
  remoteVtepsMax: number
  promSeriesCount: number
}

export interface DeviceMetricsRollups {
  interfaces: InterfaceMetricsRollup | null
  bgp: BgpMetricsRollup | null
  lldp: LldpMetricsRollup | null
  optics: OpticsMetricsRollup | null
  isis: IsisMetricsRollup | null
  ospf: OspfMetricsRollup | null
  bfd: BfdMetricsRollup | null
  hardware: HardwareMetricsRollup | null
  resources: ResourcesMetricsRollup | null
  alarms: AlarmsMetricsRollup | null
  ntp: NtpMetricsRollup | null
  qos?: QoSMetricsRollup | null
  pipeline?: PipelineMetricsRollup | null
  forwarding?: ForwardingMetricsRollup | null
  evpn?: EvpnMetricsRollup | null
  vxlan?: VxlanMetricsRollup | null
}

export interface DomainStreamSummary {
  domain: string
  devicesTotal: number
  live: number
  stale: number
  unknown: number
  errorCount: number
  entityCount?: number | null
}

export interface PlatformTelemetrySummary {
  platform: string
  devicesTotal: number
  live: number
  stale: number
  domains: string[]
}

export interface DeviceDomainStreamStatus {
  state: string
  /** Initial gNMI sync done, so a missing entry is really gone; absent on older collectors. */
  synced?: boolean
  lastReceive: string | null
  lastError: string | null
  lastErrorTime?: string | null
}

export interface DeviceStatusRow {
  name: string
  site: string | null
  platform: string | null
  softwareVersion: string | null
  state: 'live' | 'stale' | 'unknown'
  domains: Record<string, DeviceDomainStreamStatus>
  reconnects: number
  ifTotal: number | null
  ifOperUp: number | null
  ifStale: number | null
  trafficBps: number | null
  activeErrorPorts: number
  bgpEstablished: number | null
  bgpTotal: number | null
  bgpDown?: number | null
  bgpPrefixesReceived: number | null
  lldpNeighbors: number | null
  opticsPresent: number | null
  opticsAlerts: number
  isisUp: number | null
  isisTotal: number | null
  ospfUp: number | null
  ospfTotal: number | null
  bfdUp: number | null
  bfdTotal: number | null
  powerW: number | null
  maxTempC: number | null
  cpuPct: number | null
  memoryPct: number | null
  hardwareFaults: number
  activeAlarms: number
  ntpSynced: boolean | null
  clockSkewMs: number | null
  drift: string[]
  inSot: boolean
  evpnEviCount?: number | null
  evpnEsiDown?: number | null
  vxlanOperState?: string | null
  vxlanVniCount?: number | null
  vxlanVniDown?: number | null
}

export interface SemanticMetricEntry {
  name: string
  domain: string
  kind: string
  unit: string
  description: string
  promSeriesCount: number | null
}

export interface PromMetricFamilyCount {
  name: string
  domain: string
  seriesCount: number
}

export interface NonGnmiSourceStatus {
  id: string
  label: string
  active: boolean
  detail: string
}

export interface SystemStatusResponse {
  overall: StatusOverallState
  checkedAt: string
  collector: CollectorStatusSummary & { promTotalSeries: number | null }
  collectorPerf: NetstatexCollectorPerf
  sot: SotStatusSummary
  prometheus: PrometheusStatusSummary & {
    devices: number | null
  }
  server: ServerRuntimeStatus
  activeIssues: ActiveStreamIssue[]
  reconciliation: ReconciliationSummary
  rollups: DeviceMetricsRollups
  domains: DomainStreamSummary[]
  platforms: PlatformTelemetrySummary[]
  /** Total device row count even when `?includeDevices=0` returns `devices: []`. */
  deviceCount?: number
  devices: DeviceStatusRow[]
  recentEvents: CollectorEventEntry[]
  semanticMetrics: SemanticMetricEntry[]
  promFamilies: PromMetricFamilyCount[]
  activeFamilies: string[]
  nonGnmiSources: NonGnmiSourceStatus[]
}

export interface OverallStatusInput {
  collectorConfigured: boolean
  collectorReachable: boolean
  devicesTotal: number
  devicesStale: number
  devicesUnknown: number
  sotReachable: boolean
  activeIssuesCount?: number
}

export function classifyOverallStatus(input: OverallStatusInput): StatusOverallState {
  if (!input.collectorConfigured) return 'disabled'
  if (!input.collectorReachable) return 'unreachable'
  if (
    !input.sotReachable ||
    input.devicesStale > 0 ||
    input.devicesUnknown > 0 ||
    (input.activeIssuesCount ?? 0) > 0
  ) {
    return 'degraded'
  }
  return 'healthy'
}

/** Reset-safe monotonic counter rate `(next - prev) / dtSec`; returns `null` on reset or invalid input. */
export function computeRateDelta(
  prev: number | null | undefined,
  next: number | null | undefined,
  dtSec: number,
): number | null {
  if (
    prev == null ||
    next == null ||
    !Number.isFinite(prev) ||
    !Number.isFinite(next) ||
    !Number.isFinite(dtSec) ||
    dtSec <= 0 ||
    next < prev
  ) {
    return null
  }
  return (next - prev) / dtSec
}

const COUNT_UNITS = ['', 'k', 'M', 'B', 'T'] as const

export function formatCountCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  const sign = n < 0 ? '-' : ''
  let val = Math.abs(n)
  let idx = 0
  while (val >= 999.5 && idx < COUNT_UNITS.length - 1) {
    val /= 1_000
    idx++
  }
  if (idx === 0) return `${sign}${Math.round(val)}`
  if (val >= 100) return `${sign}${Math.round(val)}${COUNT_UNITS[idx]}`
  const rounded = Math.round(val * 10) / 10
  return `${sign}${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}${COUNT_UNITS[idx]}`
}

export function formatRateCompact(perSec: number | null | undefined, suffix = '/s'): string {
  if (perSec == null || !Number.isFinite(perSec) || perSec < 0) return '—'
  return `${formatCountCompact(perSec)}${suffix}`
}

export function formatDurationCompact(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3_600)
  const mins = Math.floor((total % 3_600) / 60)
  const secs = total % 60
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  return `${secs}s`
}

export function inferPromMetricDomain(metricName: string): string {
  if (
    metricName.startsWith('netstatex_') ||
    metricName.startsWith('process_') ||
    metricName.startsWith('go_') ||
    metricName.startsWith('promhttp_')
  ) {
    return 'collector'
  }
  if (
    metricName.startsWith('network_interface_') ||
    metricName.startsWith('network_lag_') ||
    metricName.startsWith('network_lacp_')
  ) {
    return 'interface'
  }
  if (
    metricName.startsWith('network_optic_') ||
    metricName.startsWith('network_optics_') ||
    metricName.startsWith('network_transceiver_')
  ) {
    return 'optics'
  }
  if (metricName.startsWith('network_bgp_')) return 'bgp'
  if (metricName.startsWith('network_lldp_') || metricName.startsWith('network_link_')) return 'lldp'
  if (metricName.startsWith('network_isis_')) return 'isis'
  if (metricName.startsWith('network_ospf_')) return 'ospf'
  if (metricName.startsWith('network_bfd_')) return 'bfd'
  if (
    metricName.startsWith('network_hardware_') ||
    metricName.startsWith('network_psu_') ||
    metricName.startsWith('network_fan_') ||
    metricName.startsWith('network_temp') ||
    metricName.startsWith('network_power_') ||
    metricName.startsWith('network_device_power_')
  ) {
    return 'hardware'
  }
  if (
    metricName.startsWith('network_resources_') ||
    metricName.startsWith('network_cpu_') ||
    metricName.startsWith('network_memory_') ||
    metricName.startsWith('network_system_cpu_') ||
    metricName.startsWith('network_system_memory_') ||
    metricName.startsWith('network_device_cpu_') ||
    metricName.startsWith('network_device_memory_') ||
    metricName.startsWith('network_component_cpu_') ||
    metricName.startsWith('network_component_memory_')
  ) {
    return 'resources'
  }
  if (
    metricName.startsWith('network_alarm') ||
    metricName.startsWith('network_system_alarm') ||
    metricName.startsWith('network_device_alarm')
  ) {
    return 'alarms'
  }
  if (metricName.startsWith('network_ntp_') || metricName.startsWith('network_system_ntp_')) {
    return 'ntp'
  }
  if (metricName.startsWith('network_qos_')) return 'qos'
  if (metricName.startsWith('network_pipeline_')) return 'pipeline'
  if (metricName.startsWith('network_forwarding_')) return 'forwarding'
  if (metricName.startsWith('network_evpn_')) return 'evpn'
  if (metricName.startsWith('network_vxlan_')) return 'vxlan'
  if (metricName.startsWith('network_system_') || metricName.startsWith('network_device_')) {
    return 'system'
  }
  return 'other'
}
