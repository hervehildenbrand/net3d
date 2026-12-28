import {
  ALARM_SEVERITY_RANK,
  sanitizeTempSensorThresholds,
  summarizeOptic,
  type BfdPortSummary,
  type CollectorEventEntry,
  type CollectorEventsPage,
  type CollectorTopology,
  type DeviceAlarmSeverity,
  type DeviceAlarmSummary,
  type DeviceBgpSummary,
  type DeviceBgpVrfSummary,
  type DeviceComponentCpuSummary,
  type DeviceDomainStreamStatus,
  type DeviceEvpnEsiSummary,
  type DeviceEvpnSummary,
  type DeviceForwardingInstanceSummary,
  type DeviceForwardingSummary,
  type DeviceHardwareSummary,
  type DeviceMemorySummary,
  type DeviceModuleSummary,
  type DeviceNodeMemorySummary,
  type DeviceNtpSummary,
  type DevicePipelineComponentSummary,
  type DevicePipelineCounterSummary,
  type DevicePipelineResourceSummary,
  type DevicePipelineSummary,
  type DeviceQoSPFCSummary,
  type DeviceQoSQueueSummary,
  type DeviceQoSSummary,
  type DeviceResourcesSummary,
  type DeviceVxlanSummary,
  type DeviceVxlanVniSummary,
  type LacpSummary,
  type LagSummary,
  type LinkOpticSummary,
  type LiveIface,
  type LldpNeighbor,
  type RawOpticLike,
} from '@net3d/shared'
import { resolveTopology, type RawTopologyData } from './topology'
import { bareHost } from './device-owner'
import { createErrorHold } from './error-hold'
import type { BgpIfaceSnapshot, RawBgpNeighborDTO, RawBgpPeerGroupDTO, RawBgpPrefixesDTO } from './bgp'
import {
  adaptCollectorStats,
  parsePromMetricsStream,
  redactIpAddresses,
  type ParsedNetstatexPromMetrics,
  type RawCollectorStatsDTO,
} from './netstatex-metrics'

// Only the projected fields are read: raw octets never leave this module. DeviceDTO.address
// (the device management IP) leaves it only as CollectorDeviceRecord.mgmtHost, a hidden
// server-internal field used to tell same-named devices apart; collector serial_no stays strictly
// server-side (consumed only by device-facts.ts to compute boolean drift flags);
// descriptions leave it only through descriptions()/interfaceSnapshots(), and the route filters them.
interface RawLagDTO {
  type?: string | null
  speed_bps?: number | null
  min_links?: number | null
  members?: string[] | null
  active_members?: number
  degraded?: boolean
}

interface RawLacpDTO {
  bundle?: string | null
  sync_state?: string | null
  activity?: string | null
  collecting?: boolean | null
  distributing?: boolean | null
  lacp_errors?: number | null
  lacp_rx_errors?: number | null
  lacp_tx_errors?: number | null
  actor_sync_transitions?: number | null
  partner_sync_transitions?: number | null
}

interface RawDeviceFactsDTO {
  hostname?: string | null
  software_version?: string | null
  boot_time?: string | null
  last_config_change?: string | null
  clock_skew_seconds?: number | null
  vendor?: string | null
  model?: string | null
  serial_no?: string | null
  hardware_version?: string | null
  description?: string | null
  last_reboot_reason?: string | null
  last_reboot_time?: string | null
}

interface RawLldpNeighborDTO {
  device: string
  local_interface: string
  remote_system_name?: string | null
  remote_chassis_id: string
  remote_port_id: string
  neighbor_state?: string
  unstable?: boolean
}

interface RawDomainHealthDTO {
  state?: string
  last_receive?: string | null
  last_error?: string | null
  last_error_time?: string | null
  synced?: boolean
}

interface RawDeviceDTO {
  name: string
  address?: string | null
  platform?: string
  telemetry?: Record<string, RawDomainHealthDTO>
  facts?: RawDeviceFactsDTO | null
}

/** Server-internal collector device record (serialNo and mgmtHost MUST NOT be serialized to browser responses). */
export interface CollectorDeviceRecord {
  name: string
  /**
   * Bare host of the collector's management address, to tell same-named devices of two
   * inventories apart. Records built by devices() carry it non-enumerable, so JSON, spread
   * and logging never show it.
   */
  mgmtHost?: string | null
  platform: string | null
  stale: boolean
  /** The collector's LLDP stream for this device is LIVE, so its LLDP answer can be trusted. */
  lldpLive: boolean
  domains?: Record<string, DeviceDomainStreamStatus>
  facts: {
    hostname: string | null
    softwareVersion: string | null
    bootTime: string | null
    lastConfigChange: string | null
    clockSkewSeconds: number | null
    vendor: string | null
    model: string | null
    serialNo: string | null
    hardwareVersion: string | null
    description: string | null
    lastRebootReason: string | null
    lastRebootTime: string | null
  } | null
}

export interface CollectorHealthSnapshot {
  status: string
  version: string | null
  devicesTotal: number
  devicesLive: number
  devicesStale: number
  devicesUnknown: number
  latencyMs: number
}

export interface CollectorMetricDescriptor {
  name: string
  domain: string
  kind: string
  unit: string
  description: string
}

export type CollectorPromMetricsResult =
  | { available: true; parsed: ParsedNetstatexPromMetrics; scrapeDurationMs: number }
  | { available: false; reason: string; scrapeDurationMs: number }

export type CollectorStatsResult =
  | { available: true; parsed: ParsedNetstatexPromMetrics; scrapeDurationMs: number; source: 'stats' }
  | { available: false; notFound?: boolean; reason: string; scrapeDurationMs: number }

export interface CollectorProtocolCounts {
  lldp: {
    available: boolean
    devicesReporting: number
    neighborsPresent: number
    unstableNeighbors: number
    byDevice: Record<string, number>
  }
  links: {
    available: boolean
    confirmed: number
    unconfirmed: number
    external: number
  }
  isis: {
    available: boolean
    devicesReporting: number
    adjacenciesTotal: number
    adjacenciesUp: number
    adjacenciesDown: number
    lsdbSourcesLive: number
    lsdbSourcesTotal: number
    lsdbNodes: number
    lsdbLinks: number
    srNodeSids: number
    byDevice: Record<string, { up: number; total: number }>
  }
  ospf: {
    available: boolean
    devicesReporting: number
    adjacenciesTotal: number
    adjacenciesUp: number
    adjacenciesDown: number
    byDevice: Record<string, { up: number; total: number }>
  }
}

function finiteNumberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function projectLag(raw: RawLagDTO | null | undefined): LagSummary | undefined {
  if (!raw) return undefined
  return {
    type: raw.type ?? null,
    speedBps: typeof raw.speed_bps === 'number' ? raw.speed_bps : null,
    minLinks: typeof raw.min_links === 'number' ? raw.min_links : null,
    members: Array.isArray(raw.members) ? raw.members : [],
    activeMembers: typeof raw.active_members === 'number' ? raw.active_members : 0,
    degraded: raw.degraded === true,
  }
}

function projectLacp(raw: RawLacpDTO | null | undefined): LacpSummary | undefined {
  if (!raw) return undefined
  return {
    bundle: raw.bundle ?? null,
    syncState: raw.sync_state ?? null,
    activity: raw.activity ?? null,
    collecting: typeof raw.collecting === 'boolean' ? raw.collecting : null,
    distributing: typeof raw.distributing === 'boolean' ? raw.distributing : null,
    ...(raw.lacp_errors !== undefined ? { lacpErrors: finiteNumberOrNull(raw.lacp_errors) } : {}),
    ...(raw.lacp_rx_errors !== undefined ? { lacpRxErrors: finiteNumberOrNull(raw.lacp_rx_errors) } : {}),
    ...(raw.lacp_tx_errors !== undefined ? { lacpTxErrors: finiteNumberOrNull(raw.lacp_tx_errors) } : {}),
    ...(raw.actor_sync_transitions !== undefined
      ? { actorSyncTransitions: finiteNumberOrNull(raw.actor_sync_transitions) }
      : {}),
    ...(raw.partner_sync_transitions !== undefined
      ? { partnerSyncTransitions: finiteNumberOrNull(raw.partner_sync_transitions) }
      : {}),
  }
}

interface InterfaceDTO {
  interface: string
  telemetry_state: string
  capacity_bps: number | null
  rx_bps: number | null
  tx_bps: number | null
  description?: string | null
  oper_state?: string | null
  admin_state?: string | null
  mtu?: number | null
  rx_pps?: number | null
  tx_pps?: number | null
  rx_errors?: number | null
  tx_errors?: number | null
  rx_discards?: number | null
  tx_discards?: number | null
  rx_errors_rate?: number | null
  tx_errors_rate?: number | null
  rx_discards_rate?: number | null
  tx_discards_rate?: number | null
  rx_fcs_errors?: number | null
  rx_fcs_errors_rate?: number | null
  rx_pause_pps?: number | null
  tx_pause_pps?: number | null
  rx_unicast_pps?: number | null
  tx_unicast_pps?: number | null
  rx_multicast_pps?: number | null
  tx_multicast_pps?: number | null
  rx_broadcast_pps?: number | null
  tx_broadcast_pps?: number | null
  carrier_transitions?: number | null
  aggregate_id?: string | null
  lag?: RawLagDTO | null
  lacp?: RawLacpDTO | null
  /** The device's own time on the port's newest sample. */
  device_timestamp?: string | null
}

/**
 * Port data older than this by the device's own clock is not shown as live. A collector that is
 * connected but behind still says LIVE. Healthy routers stay under 20 s; one that falls behind is
 * minutes late.
 */
export const DATA_AGE_STALE_MS = 60_000

/**
 * Age of a device's port data: the median over its ports that are up and carry a rate. Ports that
 * are down keep their last sample time, and ports without counters the time of the collector's
 * start, so neither says anything about a delay. Null when there is nothing to judge by.
 */
// shortcut: trusts the device clock, so a clock that is over a minute slow reads as stale.
// The collector's clock_skew_seconds cannot correct it: it is measured on data that lags the same way.
function portDataAgeMs(list: InterfaceDTO[], nowMs: number): number | null {
  const ages = list
    .filter((i) => i.telemetry_state === 'LIVE' && (i.rx_bps != null || i.tx_bps != null))
    .filter((i) => i.oper_state == null || i.oper_state.trim().toUpperCase() === 'UP')
    .map((i) => nowMs - Date.parse(i.device_timestamp ?? ''))
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  // the lower middle: of two ports, the fresher one decides
  return ages.length > 0 ? ages[(ages.length - 1) >> 1]! : null
}

/** A live port as the collector itself sends a STALE one: the state, and every rate empty. */
function asStale(port: InterfaceDTO): InterfaceDTO {
  const rates = Object.keys(port).filter((k) => k !== 'capacity_bps' && /_(bps|pps|rate|utilization)$/.test(k))
  return { ...port, telemetry_state: 'STALE', ...Object.fromEntries(rates.map((k) => [k, null])) }
}

const POSITIVE_IFACE_RATE_MAP = [
  ['rx_errors_rate', 'rxErrorsRate'],
  ['tx_errors_rate', 'txErrorsRate'],
  ['rx_discards_rate', 'rxDiscardsRate'],
  ['tx_discards_rate', 'txDiscardsRate'],
] as const

const SNAPSHOT_NUMBER_MAP = [
  ['rx_pps', 'rxPps'],
  ['tx_pps', 'txPps'],
  ['rx_errors', 'rxErrors'],
  ['tx_errors', 'txErrors'],
  ['rx_discards', 'rxDiscards'],
  ['tx_discards', 'txDiscards'],
  ['rx_errors_rate', 'rxErrorsRate'],
  ['tx_errors_rate', 'txErrorsRate'],
  ['rx_discards_rate', 'rxDiscardsRate'],
  ['tx_discards_rate', 'txDiscardsRate'],
  ['rx_fcs_errors', 'rxFcsErrors'],
  ['rx_fcs_errors_rate', 'rxFcsErrorsRate'],
  ['rx_pause_pps', 'rxPausePps'],
  ['tx_pause_pps', 'txPausePps'],
  ['rx_unicast_pps', 'rxUnicastPps'],
  ['tx_unicast_pps', 'txUnicastPps'],
  ['rx_multicast_pps', 'rxMulticastPps'],
  ['tx_multicast_pps', 'txMulticastPps'],
  ['rx_broadcast_pps', 'rxBroadcastPps'],
  ['tx_broadcast_pps', 'txBroadcastPps'],
  ['carrier_transitions', 'carrierTransitions'],
  ['mtu', 'mtu'],
] as const

interface OpticDTO extends RawOpticLike {
  interface: string
}

// local_address is deliberately omitted and remote_address is only a grouping key in bfd():
// peer IP addresses must never leave this client module toward browser responses.
interface RawBfdSessionDTO {
  device?: string
  interface?: string
  local_discriminator?: string
  remote_address?: string | null
  last_update?: string
  session_state?: string | null
  local_diagnostic_code?: string | null
  failure_transitions?: number | null
  last_failure_time?: string | null
  subscribed_protocols?: string[] | null
  desired_min_tx_interval?: number | null
  remote_min_rx_interval?: number | null
  detection_multiplier?: number | null
  telemetry_state?: string
}

interface RawEventEntryDTO {
  seq?: number
  timestamp?: string
  type?: string
  device?: string
  interface?: string
  domain?: string
  change?: string
  field?: string
  from?: string
  to?: string
}

interface RawEventsPageDTO {
  events?: RawEventEntryDTO[]
  oldest?: number
  newest?: number
  gap?: boolean
}

interface RawHardwareModuleDTO {
  name?: string
  type?: string | null
  oper_status?: string | null
  firmware_version?: string | null
  memory_available_bytes?: number | null
  memory_utilized_bytes?: number | null
  redundant_role?: string | null
  switchover_ready?: boolean | null
  equipment_mismatch?: boolean | null
  last_switchover_time?: string | null
  last_switchover_reason?: string | null
}

interface RawHardwareDTO {
  device?: string
  total_power_w?: number | null
  power_capacity_w?: number | null
  max_temp_c?: number | null
  temp_alarm_count?: number
  psu_fault_count?: number
  fan_fault_count?: number
  psus?: {
    name?: string
    oper_status?: string | null
    empty?: boolean
    enabled?: boolean
    capacity_w?: number | null
    input_power_w?: number | null
    output_power_w?: number | null
    used_power_w?: number | null
    input_voltage_v?: number | null
    output_voltage_v?: number | null
    input_current_a?: number | null
    output_current_a?: number | null
    fault?: boolean
  }[]
  fans?: {
    name?: string
    oper_status?: string | null
    empty?: boolean
    speed_rpm?: number | null
    fault?: boolean
  }[]
  temp_sensors?: {
    name?: string
    description?: string | null
    instant_c?: number
    avg_c?: number | null
    max_c?: number | null
    alarm?: boolean | null
    alarm_threshold_c?: number | null
    low_alarm_c?: number | null
    low_warn_c?: number | null
    high_warn_c?: number | null
    high_alarm_c?: number | null
    high_shutdown_c?: number | null
  }[]
  modules?: RawHardwareModuleDTO[]
  telemetry_state?: string
}

interface RawAlarmDTO {
  device?: string
  id?: string
  resource?: string | null
  severity?: string | null
  text?: string | null
  type_id?: string | null
  time_created?: string | null
  state?: string
  telemetry_state?: string
}

interface RawMemoryDTO {
  total_bytes?: number | null
  reserved_bytes?: number | null
  used_bytes?: number | null
  free_bytes?: number | null
  utilization_pct?: number | null
}

interface RawNodeMemoryDTO extends RawMemoryDTO {
  node?: string
  free_app_bytes?: number | null
}

interface RawResourcesDTO {
  device?: string
  cpu_total_pct?: number | null
  component_cpus?: {
    name?: string
    instant_pct?: number | null
    avg_pct?: number | null
    max_pct?: number | null
  }[]
  memory?: RawMemoryDTO | null
  node_memory?: RawNodeMemoryDTO[]
  telemetry_state?: string
}

// NTP server and peer IP addresses (system_peer, servers[].address) are deliberately omitted
// here so NTP server infrastructure IPs never leave this client module.
interface RawNtpDTO {
  device?: string
  enabled?: boolean | null
  auth_enabled?: boolean | null
  auth_mismatch?: number | null
  synchronized?: boolean | null
  stratum?: number | null
  offset_seconds?: number | null
  root_delay_seconds?: number | null
  root_dispersion_seconds?: number | null
  active_node?: string | null
  servers?: {
    reachable?: boolean | null
  }[]
  telemetry_state?: string
}

interface RawQoSQueueDTO {
  interface?: string
  queue?: string
  transmit_pkts?: number | null
  dropped_pkts?: number | null
  dropped_octets?: number | null
  wred_dropped_pkts?: number | null
  ecn_marked_pkts?: number | null
  max_len_bytes?: number | null
  dropped_pps?: number | null
  dropped_bps?: number | null
  wred_dropped_pps?: number | null
  ecn_marked_pps?: number | null
}

interface RawQoSPFCDTO {
  interface?: string
  priority?: string
  rx_pause_pkts?: number | null
  tx_pause_pkts?: number | null
  rx_pause_pps?: number | null
  tx_pause_pps?: number | null
  watchdog_detected?: number | null
  watchdog_restored?: number | null
}

interface RawQoSDTO {
  device?: string
  queues?: RawQoSQueueDTO[]
  pfc?: RawQoSPFCDTO[]
  total_dropped_pkts?: number | null
  total_dropped_pps?: number | null
  queues_total?: number | null
  queues_with_drops?: number
  interfaces_with_drops?: number
  telemetry_state?: string
}

interface RawPipelineCounterDTO {
  reason?: string
  count?: number | null
  rate_per_sec?: number | null
}

interface RawPipelineResourceDTO {
  resource?: string
  used?: number | null
  max?: number | null
  utilization_pct?: number | null
}

interface RawPipelineComponentDTO {
  component?: string
  drops?: RawPipelineCounterDTO[]
  errors?: RawPipelineCounterDTO[]
  control_plane?: RawPipelineCounterDTO[]
  fabric?: RawPipelineCounterDTO[]
  resources?: RawPipelineResourceDTO[]
}

interface RawPipelineDTO {
  device?: string
  components?: RawPipelineComponentDTO[]
  total_drop_rate?: number | null
  total_error_rate?: number | null
  max_resource_utilization_pct?: number | null
  telemetry_state?: string
}

interface RawForwardingInstanceDTO {
  name?: string
  type?: string | null
  enabled?: boolean | null
  route_distinguisher?: string | null
  description?: string | null
  aft_state_synced?: boolean | null
  ipv4_unicast_entries?: number | null
  ipv6_unicast_entries?: number | null
  mpls_entries?: number | null
  next_hop_entries?: number | null
  next_hop_groups?: number | null
  mac_entries?: number | null
  fib_anomalies?: number | null
}

interface RawForwardingDTO {
  device?: string
  instances?: RawForwardingInstanceDTO[]
  vrf_count?: number
  total_ipv4_entries?: number | null
  total_ipv6_entries?: number | null
  total_mpls_entries?: number | null
  total_next_hops?: number | null
  all_synced?: boolean | null
  fib_anomalies?: number | null
  telemetry_state?: string
}

// EVPN instance route_distinguisher / import_rts / export_rts can contain IPv4-formatted RDs
// (e.g. "10.x.x.x:403") and are intentionally omitted from DeviceEvpnSummary.
interface RawEvpnEsiDTO {
  esi?: string
  interface?: string | null
  oper_state?: string | null
  designated_forwarder?: boolean | null
  redundancy_mode?: string | null
}

interface RawEvpnDTO {
  device?: string
  telemetry_state?: string
  evi_count?: number
  l2_vni_count?: number
  l3_vni_count?: number
  esi_count?: number
  esi_down_count?: number
  mac_count?: number | null
  type2_routes?: number | null
  type3_routes?: number | null
  type5_routes?: number | null
  esis?: RawEvpnEsiDTO[]
}

// source_vtep and remote_vteps[] are infrastructure IPs — intentionally omitted and never forwarded.
interface RawVxlanVniDTO {
  vni?: number
  type?: string
  vlan?: string | null
  vrf?: string | null
  oper_state?: string | null
  flood_vtep_count?: number | null
}

interface RawVxlanDTO {
  device?: string
  telemetry_state?: string
  interface?: string | null
  oper_state?: string | null
  source_interface?: string | null
  udp_port?: number | null
  l2_vni_count?: number
  l3_vni_count?: number
  vni_down_count?: number
  remote_vtep_count?: number
  vnis?: RawVxlanVniDTO[]
}

function isEvpnPeer(afiSafis: Record<string, RawBgpPrefixesDTO> | null | undefined): boolean {
  if (!afiSafis) return false
  let evpn = afiSafis.L2VPN_EVPN
  if (!evpn) {
    for (const [k, v] of Object.entries(afiSafis)) {
      if (k.toUpperCase() === 'L2VPN_EVPN') {
        evpn = v
        break
      }
    }
  }
  if (!evpn) return false
  if (evpn.active === true) return true
  if (evpn.active === false) return false
  return evpn.received != null || evpn.installed != null || evpn.sent != null
}

/**
 * Project raw collector BGP neighbors into IP-redacted per-device fabric BGP summaries
 * across all VRFs. Strips every neighbor IP and excludes inactive L2VPN_EVPN entries.
 */
export function projectDeviceBgp(neighbors: readonly RawBgpNeighborDTO[] | null | undefined): Record<string, DeviceBgpSummary> {
  if (!neighbors || neighbors.length === 0) return {}

  interface VrfAcc {
    networkInstance: string
    established: number
    total: number
    down: number
    rxSum: number
    hasRx: boolean
    instSum: number
    hasInst: boolean
    evpnEstablished: number
    evpnTotal: number
  }
  interface DevAcc {
    established: number
    total: number
    down: number
    evpnEstablished: number
    evpnTotal: number
    rxSum: number
    hasRx: boolean
    anyLive: boolean
    vrfs: Map<string, VrfAcc>
  }

  const byDevice = new Map<string, DevAcc>()
  for (const n of neighbors) {
    if (!n.device) continue
    let dev = byDevice.get(n.device)
    if (!dev) {
      dev = {
        established: 0,
        total: 0,
        down: 0,
        evpnEstablished: 0,
        evpnTotal: 0,
        rxSum: 0,
        hasRx: false,
        anyLive: false,
        vrfs: new Map(),
      }
      byDevice.set(n.device, dev)
    }

    const vrfName = redactIpAddresses(n.network_instance?.trim() || 'default')
    let vrf = dev.vrfs.get(vrfName)
    if (!vrf) {
      vrf = {
        networkInstance: vrfName,
        established: 0,
        total: 0,
        down: 0,
        rxSum: 0,
        hasRx: false,
        instSum: 0,
        hasInst: false,
        evpnEstablished: 0,
        evpnTotal: 0,
      }
      dev.vrfs.set(vrfName, vrf)
    }

    const isEstablished = (n.session_state ?? '').trim().toUpperCase() === 'ESTABLISHED'
    const evpnPeer = isEvpnPeer(n.afi_safis)

    dev.total++
    vrf.total++
    if (isEstablished) {
      dev.established++
      vrf.established++
    } else {
      dev.down++
      vrf.down++
    }
    if (evpnPeer) {
      dev.evpnTotal++
      vrf.evpnTotal++
      if (isEstablished) {
        dev.evpnEstablished++
        vrf.evpnEstablished++
      }
    }
    if (n.telemetry_state === 'LIVE') dev.anyLive = true

    for (const afi of Object.values(n.afi_safis ?? {})) {
      if (!afi || afi.active === false) continue
      if (typeof afi.received === 'number' && Number.isFinite(afi.received)) {
        dev.rxSum += afi.received
        dev.hasRx = true
        vrf.rxSum += afi.received
        vrf.hasRx = true
      }
      if (typeof afi.installed === 'number' && Number.isFinite(afi.installed)) {
        vrf.instSum += afi.installed
        vrf.hasInst = true
      }
    }
  }

  const out: Record<string, DeviceBgpSummary> = {}
  for (const [device, dev] of byDevice) {
    const vrfs: DeviceBgpVrfSummary[] = [...dev.vrfs.values()]
      .map((v) => ({
        networkInstance: v.networkInstance,
        established: v.established,
        total: v.total,
        down: v.down,
        prefixesReceived: v.hasRx ? v.rxSum : null,
        prefixesInstalled: v.hasInst ? v.instSum : null,
        evpnEstablished: v.evpnEstablished,
        evpnTotal: v.evpnTotal,
      }))
      .sort((a, b) => {
        const aDef = a.networkInstance.toUpperCase() === 'DEFAULT'
        const bDef = b.networkInstance.toUpperCase() === 'DEFAULT'
        if (aDef !== bDef) return aDef ? -1 : 1
        return a.networkInstance.localeCompare(b.networkInstance)
      })
    out[device] = {
      established: dev.established,
      total: dev.total,
      down: dev.down,
      evpnEstablished: dev.evpnEstablished,
      evpnTotal: dev.evpnTotal,
      prefixesReceived: dev.hasRx ? dev.rxSum : null,
      vrfs,
      stale: !dev.anyLive,
    }
  }
  return out
}

function projectPipelineCounters(rows: readonly RawPipelineCounterDTO[] | null | undefined): DevicePipelineCounterSummary[] {
  return (rows ?? [])
    .filter((c): c is RawPipelineCounterDTO & { reason: string } => !!c.reason)
    .map((c) => ({
      reason: c.reason,
      count: finiteNumberOrNull(c.count),
      ratePerSec: finiteNumberOrNull(c.rate_per_sec),
    }))
}

function normalizeAlarmSeverity(raw: string | null | undefined): DeviceAlarmSeverity {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (upper === 'CRITICAL' || upper === 'MAJOR' || upper === 'MINOR' || upper === 'WARNING' || upper === 'UNKNOWN') {
    return upper
  }
  return 'UNKNOWN'
}

function projectHardwareModule(m: RawHardwareModuleDTO & { name: string }): DeviceModuleSummary {
  return {
    name: m.name,
    type: m.type ?? null,
    operStatus: m.oper_status ?? null,
    ...(m.firmware_version !== undefined ? { firmwareVersion: m.firmware_version ?? null } : {}),
    ...(m.memory_available_bytes !== undefined
      ? { memoryAvailableBytes: finiteNumberOrNull(m.memory_available_bytes) }
      : {}),
    ...(m.memory_utilized_bytes !== undefined
      ? { memoryUtilizedBytes: finiteNumberOrNull(m.memory_utilized_bytes) }
      : {}),
    ...(m.redundant_role !== undefined ? { redundantRole: m.redundant_role ?? null } : {}),
    ...(m.switchover_ready !== undefined
      ? { switchoverReady: typeof m.switchover_ready === 'boolean' ? m.switchover_ready : null }
      : {}),
    ...(typeof m.equipment_mismatch === 'boolean' ? { equipmentMismatch: m.equipment_mismatch } : {}),
    ...(m.last_switchover_time !== undefined ? { lastSwitchoverTime: m.last_switchover_time ?? null } : {}),
    ...(m.last_switchover_reason !== undefined ? { lastSwitchoverReason: m.last_switchover_reason ?? null } : {}),
  }
}

function projectMemory(raw: RawMemoryDTO | null | undefined): DeviceMemorySummary | null {
  if (!raw) return null
  const totalBytes = finiteNumberOrNull(raw.total_bytes)
  const reservedBytes = finiteNumberOrNull(raw.reserved_bytes)
  const usedBytes = finiteNumberOrNull(raw.used_bytes)
  const freeBytes = finiteNumberOrNull(raw.free_bytes)
  const utilizationPct = finiteNumberOrNull(raw.utilization_pct)
  if (
    totalBytes === null &&
    reservedBytes === null &&
    usedBytes === null &&
    freeBytes === null &&
    utilizationPct === null
  ) {
    return null
  }
  // EOS 4.28 exports total_bytes and reserved_bytes with null used/free/utilization; keep nulls intact.
  return { totalBytes, reservedBytes, usedBytes, freeBytes, utilizationPct }
}

function projectNodeMemory(rows: readonly RawNodeMemoryDTO[] | null | undefined): DeviceNodeMemorySummary[] {
  return (rows ?? [])
    .filter((n): n is RawNodeMemoryDTO & { node: string } => !!n.node)
    .map((n) => ({
      node: n.node,
      totalBytes: finiteNumberOrNull(n.total_bytes),
      usedBytes: finiteNumberOrNull(n.used_bytes),
      freeBytes: finiteNumberOrNull(n.free_bytes),
      ...(n.free_app_bytes !== undefined ? { freeAppBytes: finiteNumberOrNull(n.free_app_bytes) } : {}),
      utilizationPct: finiteNumberOrNull(n.utilization_pct),
    }))
}

const BFD_STATE_RANK: Record<string, number> = { DOWN: 3, ADMIN_DOWN: 2, INIT: 1, UP: 0 }

export function mergeBfdSummary(prev: BfdPortSummary | undefined, next: BfdPortSummary): BfdPortSummary {
  if (!prev) return next
  const prevRank = BFD_STATE_RANK[prev.state?.toUpperCase() ?? ''] ?? 0
  const nextRank = BFD_STATE_RANK[next.state?.toUpperCase() ?? ''] ?? 0
  const state = nextRank > prevRank ? next.state : prev.state
  const localDiag =
    next.localDiag && next.localDiag !== 'NO_DIAGNOSTIC'
      ? next.localDiag
      : prev.localDiag ?? next.localDiag
  const failureTransitions =
    prev.failureTransitions !== null || next.failureTransitions !== null
      ? (prev.failureTransitions ?? 0) + (next.failureTransitions ?? 0)
      : null
  let lastFailureTime = prev.lastFailureTime
  if (next.lastFailureTime) {
    // NaN when missing or malformed: an unparseable previous time must not shadow a valid newer one
    const prevMs = Date.parse(lastFailureTime ?? '')
    if (!Number.isFinite(prevMs) || Date.parse(next.lastFailureTime) > prevMs) {
      lastFailureTime = next.lastFailureTime
    }
  }
  const protocols = [...new Set([...prev.protocols, ...next.protocols])].sort()
  const pickTimer = (a: number | null | undefined, b: number | null | undefined): number | null | undefined => {
    if (a == null && b == null) return a === null || b === null ? null : undefined
    return nextRank > prevRank ? (b ?? a ?? null) : (a ?? b ?? null)
  }
  const desiredMinTxUs = pickTimer(prev.desiredMinTxUs, next.desiredMinTxUs)
  const remoteMinRxUs = pickTimer(prev.remoteMinRxUs, next.remoteMinRxUs)
  const detectionMultiplier = pickTimer(prev.detectionMultiplier, next.detectionMultiplier)
  return {
    state,
    localDiag,
    failureTransitions,
    lastFailureTime,
    protocols,
    stale: prev.stale && next.stale,
    ...(desiredMinTxUs !== undefined ? { desiredMinTxUs } : {}),
    ...(remoteMinRxUs !== undefined ? { remoteMinRxUs } : {}),
    ...(detectionMultiplier !== undefined ? { detectionMultiplier } : {}),
  }
}

/** How long the last good answer of a failing endpoint is still used; after that its data counts as missing. */
export const LAST_GOOD_MAX_MS = 60_000

interface RawBgpDeviceSummaryDTO {
  device?: string
  telemetry_state?: string
  peer_count?: number
  established_count?: number
  down_count?: number
  prefixes_received?: number | null
  prefixes_accepted?: number | null
  prefixes_installed?: number | null
  prefixes_sent?: number | null
  notifications_received?: number | null
  notifications_sent?: number | null
  queue_input?: number | null
  queue_output?: number | null
  last_update?: string | null
}

/** Per-device BGP rollup from `GET /api/v1/bgp/summary` (or fallback from `/bgp/neighbors`). */
export interface BgpDeviceSummary {
  device: string
  telemetryState: string
  peerCount: number
  establishedCount: number
  downCount: number
  externalPeers?: number | null
  nonZeroQueues?: number | null
  prefixesReceived: number | null
  prefixesAccepted: number | null
  prefixesInstalled: number | null
  prefixesSent: number | null
  notificationsReceived: number | null
  notificationsSent: number | null
  queueInput: number | null
  queueOutput: number | null
  lastUpdate: string | null
}

function appendDevicesParam(params: URLSearchParams, devices?: readonly string[]): void {
  if (!devices || devices.length === 0) return
  const cleaned = devices.map((d) => d.trim()).filter(Boolean)
  if (cleaned.length > 0) params.set('devices', cleaned.join(','))
}

function aggregateBgpDeviceSummaries(neighbors: readonly RawBgpNeighborDTO[]): BgpDeviceSummary[] {
  interface Acc {
    peerCount: number
    establishedCount: number
    downCount: number
    externalPeers: number
    nonZeroQueues: number
    anyLive: boolean
    anyStale: boolean
    firstState: string
    rx: number
    hasRx: boolean
    acc: number
    hasAcc: boolean
    inst: number
    hasInst: boolean
    sent: number
    hasSent: boolean
    notifRx: number
    hasNotifRx: boolean
    notifTx: number
    hasNotifTx: boolean
    qIn: number
    hasQIn: boolean
    qOut: number
    hasQOut: boolean
    lastUpdate: string | null
    lastUpdateMs: number
  }
  const byDevice = new Map<string, Acc>()
  for (const n of neighbors) {
    if (!n.device) continue
    let a = byDevice.get(n.device)
    if (!a) {
      a = {
        peerCount: 0,
        establishedCount: 0,
        downCount: 0,
        externalPeers: 0,
        nonZeroQueues: 0,
        anyLive: false,
        anyStale: false,
        firstState: n.telemetry_state || 'UNKNOWN',
        rx: 0,
        hasRx: false,
        acc: 0,
        hasAcc: false,
        inst: 0,
        hasInst: false,
        sent: 0,
        hasSent: false,
        notifRx: 0,
        hasNotifRx: false,
        notifTx: 0,
        hasNotifTx: false,
        qIn: 0,
        hasQIn: false,
        qOut: 0,
        hasQOut: false,
        lastUpdate: null,
        lastUpdateMs: Number.NEGATIVE_INFINITY,
      }
      byDevice.set(n.device, a)
    }
    a.peerCount++
    if ((n.session_state ?? '').trim().toUpperCase() === 'ESTABLISHED') a.establishedCount++
    else a.downCount++
    if (
      n.peer_type?.toUpperCase() === 'EXTERNAL' ||
      (n.peer_as != null && n.local_as != null && n.peer_as !== n.local_as)
    ) {
      a.externalPeers++
    }
    if ((n.queue_input ?? 0) > 0 || (n.queue_output ?? 0) > 0) a.nonZeroQueues++
    if (n.telemetry_state === 'LIVE') a.anyLive = true
    else if (n.telemetry_state === 'STALE') a.anyStale = true

    for (const afi of Object.values(n.afi_safis ?? {})) {
      if (!afi || afi.active === false) continue
      if (typeof afi.received === 'number' && Number.isFinite(afi.received)) {
        a.rx += afi.received
        a.hasRx = true
      }
      if (typeof afi.accepted === 'number' && Number.isFinite(afi.accepted)) {
        a.acc += afi.accepted
        a.hasAcc = true
      }
      if (typeof afi.installed === 'number' && Number.isFinite(afi.installed)) {
        a.inst += afi.installed
        a.hasInst = true
      }
      if (typeof afi.sent === 'number' && Number.isFinite(afi.sent)) {
        a.sent += afi.sent
        a.hasSent = true
      }
    }
    if (typeof n.notifications_received === 'number' && Number.isFinite(n.notifications_received)) {
      a.notifRx += n.notifications_received
      a.hasNotifRx = true
    }
    if (typeof n.notifications_sent === 'number' && Number.isFinite(n.notifications_sent)) {
      a.notifTx += n.notifications_sent
      a.hasNotifTx = true
    }
    if (typeof n.queue_input === 'number' && Number.isFinite(n.queue_input)) {
      a.qIn += n.queue_input
      a.hasQIn = true
    }
    if (typeof n.queue_output === 'number' && Number.isFinite(n.queue_output)) {
      a.qOut += n.queue_output
      a.hasQOut = true
    }
    if (typeof n.last_update === 'string' && n.last_update) {
      const ms = Date.parse(n.last_update)
      if (!a.lastUpdate || (Number.isFinite(ms) && ms > a.lastUpdateMs)) {
        a.lastUpdate = n.last_update
        a.lastUpdateMs = Number.isFinite(ms) ? ms : a.lastUpdateMs
      }
    }
  }
  return [...byDevice.entries()]
    .sort(([d1], [d2]) => d1.localeCompare(d2))
    .map(([device, a]) => ({
      device,
      telemetryState: a.anyLive ? 'LIVE' : a.anyStale ? 'STALE' : a.firstState,
      peerCount: a.peerCount,
      establishedCount: a.establishedCount,
      downCount: a.downCount,
      externalPeers: a.externalPeers,
      nonZeroQueues: a.nonZeroQueues,
      prefixesReceived: a.hasRx ? a.rx : null,
      prefixesAccepted: a.hasAcc ? a.acc : null,
      prefixesInstalled: a.hasInst ? a.inst : null,
      prefixesSent: a.hasSent ? a.sent : null,
      notificationsReceived: a.hasNotifRx ? a.notifRx : null,
      notificationsSent: a.hasNotifTx ? a.notifTx : null,
      queueInput: a.hasQIn ? a.qIn : null,
      queueOutput: a.hasQOut ? a.qOut : null,
      lastUpdate: a.lastUpdate,
    }))
}

/** A thin REST client over a netstatex gNMI collector: device list + per-device interface rates. */
export function createNetstatexClient(baseUrl: string, token?: string, onWarn?: (msg: string) => void) {
  const base = baseUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }

  // Last-good body cache for topology endpoints
  const lastGood = new Map<string, { value: unknown; at: number }>()
  // Server-private loopback IP -> canonical hostname map populated from IS-IS LSDB

  const get = async <T>(path: string, timeoutMs = 1_500): Promise<T> => {
    // shorter than the 2 s browser poll so hung calls never stack
    const res = await fetch(`${base}/api/v1${path}`, { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) {
      const err = new Error(`netstatex ${path}: HTTP ${res.status}`)
      ;(err as Error & { status: number }).status = res.status
      throw err
    }
    return (await res.json()) as T
  }

  const getOrNullOn404 = async <T>(path: string, timeoutMs = 3_000): Promise<T | null> => {
    try {
      return await get<T>(path, timeoutMs)
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null
      throw err
    }
  }

  // Topology endpoint fetcher with last-good fallback
  const fetchTopologyEndpoint = async <T>(
    path: string,
    emptyValue: T,
    timeoutMs: number,
  ): Promise<{ value: T; answered: boolean; failed: boolean; reused?: boolean }> => {
    try {
      const value = await get<T>(path, timeoutMs)
      lastGood.set(path, { value, at: Date.now() })
      return { value, answered: true, failed: false }
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status === 404) {
        // 404 -> layer dark, do NOT reuse last good; clear stale cache
        lastGood.delete(path)
        return { value: emptyValue, answered: true, failed: false }
      }
      // Other failure -> reuse a recent last good answer, but mark as not answered
      // so the "no endpoint answered" check can fire when ALL endpoints fail
      const cached = lastGood.get(path)
      if (cached && Date.now() - cached.at <= LAST_GOOD_MAX_MS) {
        return { value: cached.value as T, answered: false, failed: false, reused: true }
      }
      // Nothing recent enough: this part is missing, not empty
      return { value: emptyValue, answered: false, failed: true }
    }
  }

  const fetchRawTopology = async (): Promise<RawTopologyData & { failedParts: string[]; reusedParts: string[] }> => {
    const timeoutMs = 5_000
    const [links, isisAdj, isisTopo, ospfAdj] = await Promise.all([
      fetchTopologyEndpoint<unknown[]>('/links', [], timeoutMs),
      fetchTopologyEndpoint<unknown[]>('/isis/adjacencies', [], timeoutMs),
      fetchTopologyEndpoint<{ sources: unknown[]; nodes: unknown[]; links: unknown[] }>(
        '/isis/topology',
        { sources: [], nodes: [], links: [] },
        timeoutMs,
      ),
      fetchTopologyEndpoint<unknown[]>('/ospf/adjacencies', [], timeoutMs),
    ])

    const parts = { links, isis: isisAdj, lsdb: isisTopo, ospf: ospfAdj }
    if (!Object.values(parts).some((p) => p.answered)) {
      throw new Error('netstatex: no endpoint answered')
    }

    return {
      links: links.value as RawTopologyData['links'],
      isisAdjacencies: isisAdj.value as RawTopologyData['isisAdjacencies'],
      isisTopology: isisTopo.value as RawTopologyData['isisTopology'],
      ospfAdjacencies: ospfAdj.value as RawTopologyData['ospfAdjacencies'],
      failedParts: Object.entries(parts).flatMap(([name, p]) => (p.failed ? [name] : [])),
      reusedParts: Object.entries(parts).flatMap(([name, p]) => (p.reused ? [name] : [])),
    }
  }

  const fetchLldpSnapshot = async (): Promise<{
    available: boolean
    byDevice: Record<string, Record<string, LldpNeighbor[]>>
  }> => {
    let rows: RawLldpNeighborDTO[]
    try {
      rows = await get<RawLldpNeighborDTO[]>('/lldp', 5_000)
    } catch (err) {
      if ((err as { status?: number }).status === 404) return { available: false, byDevice: {} }
      throw err
    }
    const byDevice: Record<string, Record<string, LldpNeighbor[]>> = {}
    for (const n of rows) {
      if (n.neighbor_state === 'REMOVED') continue
      // port = raw port id whatever its type (MAC, ifIndex, alias), as NAPALM reports it; the description is free text
      const byIf = (byDevice[n.device] ??= {})
      ;(byIf[n.local_interface] ??= []).push({ hostname: n.remote_system_name || n.remote_chassis_id, port: n.remote_port_id })
    }
    return { available: true, byDevice }
  }

  const lagLoggedAt = new Map<string, number>()
  const holdErrors = createErrorHold()
  /** One device's ports; all of them stale when the device's data arrives too late. */
  const fetchInterfaces = async (device: string): Promise<InterfaceDTO[]> => {
    const list = await get<InterfaceDTO[]>(`/devices/${encodeURIComponent(device)}/interfaces`)
    const now = Date.now()
    const ageMs = portDataAgeMs(list, now)
    if (ageMs === null || ageMs <= DATA_AGE_STALE_MS) return holdErrors(device, list)
    if (now - (lagLoggedAt.get(device) ?? 0) >= 3_600_000) {
      lagLoggedAt.set(device, now)
      onWarn?.(`netstatex: port data of ${device} is ${Math.round(ageMs / 1000)} s old, shown as stale`)
    }
    return list.map((i) => (i.telemetry_state === 'LIVE' ? asStale(i) : i))
  }

  const fetchDescriptionsSnapshot = async (
    device: string,
  ): Promise<{ supported: boolean; interfaces: Record<string, string> }> => {
    const list = await get<InterfaceDTO[]>(`/devices/${encodeURIComponent(device)}/interfaces`)
    let supported = false
    const interfaces: Record<string, string> = {}
    for (const i of list) {
      if (Object.hasOwn(i, 'description')) supported = true
      const d = typeof i.description === 'string' ? i.description.trim() : ''
      if (d) interfaces[i.interface] = d
    }
    return { supported, interfaces }
  }

  return {
    deviceNames: async () => (await get<{ name: string }[]>('/devices')).map((d) => d.name),
    /** Full device list with live facts (address kept as the hidden mgmtHost; serialNo kept strictly server-side). */
    devices: async (): Promise<CollectorDeviceRecord[]> =>
      (await get<RawDeviceDTO[]>('/devices', 3_000)).map((d) => {
        const rawDomains = d.telemetry ?? {}
        const doms = Object.values(rawDomains)
        const stale = doms.length > 0 && doms.some((h) => h?.state === 'STALE')
        const domains: Record<string, DeviceDomainStreamStatus> = {}
        for (const [domainName, h] of Object.entries(rawDomains)) {
          if (!h) continue
          const rawErr = typeof h.last_error === 'string' && h.last_error.trim() ? h.last_error.trim() : null
          domains[domainName] = {
            state: typeof h.state === 'string' && h.state ? h.state : 'UNKNOWN',
            lastReceive: typeof h.last_receive === 'string' && h.last_receive ? h.last_receive : null,
            lastError: rawErr ? redactIpAddresses(rawErr) : null,
            lastErrorTime: typeof h.last_error_time === 'string' && h.last_error_time ? h.last_error_time : null,
            ...(typeof h.synced === 'boolean' ? { synced: h.synced } : {}),
          }
        }
        const f = d.facts
        const record: CollectorDeviceRecord = {
          name: d.name,
          platform: d.platform ?? null,
          stale,
          lldpLive: d.telemetry?.lldp?.state === 'LIVE',
          domains,
          facts: f
            ? {
                hostname: f.hostname ?? null,
                softwareVersion: f.software_version ?? null,
                bootTime: f.boot_time ?? null,
                lastConfigChange: f.last_config_change ?? null,
                clockSkewSeconds: finiteNumberOrNull(f.clock_skew_seconds),
                vendor: f.vendor ?? null,
                model: f.model ?? null,
                serialNo: f.serial_no ?? null,
                hardwareVersion: f.hardware_version ?? null,
                description: f.description ?? null,
                lastRebootReason: f.last_reboot_reason ?? null,
                lastRebootTime: f.last_reboot_time ?? null,
              }
            : null,
        }
        // hidden on purpose: readable by the owner rule, never part of a serialised record
        Object.defineProperty(record, 'mgmtHost', { value: bareHost(d.address), enumerable: false })
        return record
      }),
    /** Every device's live LLDP neighbors plus whether `/api/v1/lldp` answered (false on 404). */
    lldpSnapshot: fetchLldpSnapshot,
    /** Every device's live LLDP neighbors (one call), in NAPALM's get_lldp_neighbors shape; {} on an old collector (404). */
    lldp: async (): Promise<Record<string, Record<string, LldpNeighbor[]>>> => (await fetchLldpSnapshot()).byDevice,
    interfaces: async (device: string): Promise<Record<string, LiveIface>> =>
      Object.fromEntries(
        (await fetchInterfaces(device)).map((i) => {
          const lag = projectLag(i.lag)
          const lacp = projectLacp(i.lacp)
          const oper = typeof i.oper_state === 'string' ? i.oper_state.trim() : ''
          const admin = typeof i.admin_state === 'string' ? i.admin_state.trim() : ''
          const live: LiveIface = {
            rxBps: i.rx_bps,
            txBps: i.tx_bps,
            capacityBps: i.capacity_bps,
            stale: i.telemetry_state === 'STALE',
            ...(oper && oper.toUpperCase() !== 'UP' ? { operState: oper } : {}),
            ...(admin && admin.toUpperCase() === 'DOWN' ? { adminState: admin } : {}),
            ...(i.aggregate_id ? { aggregateId: i.aggregate_id } : {}),
            ...(lag ? { lag } : {}),
            ...(lacp ? { lacp } : {}),
          }
          for (const [rawKey, outKey] of POSITIVE_IFACE_RATE_MAP) {
            const val = i[rawKey]
            if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
              live[outKey] = val
            }
          }
          return [i.interface, live]
        }),
      ),

    /** Interface descriptions plus whether the collector DTO includes the `description` key (false on old collectors). */
    descriptionsSnapshot: fetchDescriptionsSnapshot,

    /** Interface name -> configured description, trimmed, non-empty only. Same collector endpoint as interfaces(). */
    descriptions: async (device: string): Promise<Record<string, string>> =>
      (await fetchDescriptionsSnapshot(device)).interfaces,

    /** Interface rates + health counters + description in one collector fetch. */
    interfaceSnapshots: async (device: string): Promise<Record<string, BgpIfaceSnapshot>> =>
      Object.fromEntries(
        (await fetchInterfaces(device)).map((i) => {
          const lag = projectLag(i.lag)
          const lacp = projectLacp(i.lacp)
          const snap: BgpIfaceSnapshot = {
            rxBps: i.rx_bps,
            txBps: i.tx_bps,
            capacityBps: i.capacity_bps,
            stale: i.telemetry_state === 'STALE',
            description: typeof i.description === 'string' ? i.description.trim() || null : null,
            operState: typeof i.oper_state === 'string' ? i.oper_state.trim() || null : null,
            adminState: typeof i.admin_state === 'string' ? i.admin_state.trim() || null : null,
            ...(i.aggregate_id ? { aggregateId: i.aggregate_id } : {}),
            ...(lag ? { lag } : {}),
            ...(lacp ? { lacp } : {}),
          }
          for (const [rawKey, outKey] of SNAPSHOT_NUMBER_MAP) {
            const val = i[rawKey]
            if (val !== undefined) snap[outKey] = val
          }
          return [i.interface, snap]
        }),
      ),

    /** Transceiver optical DOM summaries per interface (serial numbers stripped; 404 -> {}). */
    optics: async (device: string): Promise<Record<string, LinkOpticSummary>> => {
      try {
        const list = await get<OpticDTO[]>(`/devices/${encodeURIComponent(device)}/optics`)
        const out: Record<string, LinkOpticSummary> = {}
        for (const o of list) {
          const sum = summarizeOptic(o)
          if (sum && o.interface) out[o.interface] = sum
        }
        return out
      } catch (err) {
        if ((err as { status?: number }).status === 404) return {}
        throw err
      }
    },

    /** Fetch BGP neighbors and peer-groups from the collector (404 -> empty arrays, graceful off). */
    bgp: async (opts?: {
      devices?: readonly string[]
      networkInstance?: string
    }): Promise<{ neighbors: RawBgpNeighborDTO[]; peerGroups: RawBgpPeerGroupDTO[] }> => {
      const timeoutMs = 5_000
      const params = new URLSearchParams()
      appendDevicesParam(params, opts?.devices)
      const ni = opts?.networkInstance?.trim()
      if (ni) params.set('network_instance', ni)
      const qs = params.toString()
      const neighborsPath = `/bgp/neighbors${qs ? `?${qs}` : ''}`
      const [neighbors, peerGroups] = await Promise.all([
        fetchTopologyEndpoint<RawBgpNeighborDTO[]>(neighborsPath, [], timeoutMs),
        fetchTopologyEndpoint<RawBgpPeerGroupDTO[]>('/bgp/peer-groups', [], timeoutMs),
      ])
      if (!neighbors.answered && !peerGroups.answered) {
        throw new Error('netstatex: no bgp endpoint answered')
      }
      // Without the sessions there is no BGP answer: an empty list would read as "no peers"
      if (neighbors.failed) throw new Error('netstatex: /bgp/neighbors did not answer')
      return { neighbors: neighbors.value, peerGroups: peerGroups.value }
    },

    /** Per-device BGP summary from `/api/v1/bgp/summary`, falling back to `/bgp/neighbors` on HTTP 404. */
    bgpSummary: async (): Promise<BgpDeviceSummary[]> => {
      const rows = await getOrNullOn404<RawBgpDeviceSummaryDTO[]>('/bgp/summary', 5_000)
      if (rows !== null) {
        if (!Array.isArray(rows)) throw new Error('netstatex /bgp/summary returned non-array payload')
        return rows
          .filter((r): r is RawBgpDeviceSummaryDTO & { device: string } => typeof r.device === 'string' && r.device.length > 0)
          .map((r) => ({
            device: r.device,
            telemetryState: typeof r.telemetry_state === 'string' && r.telemetry_state ? r.telemetry_state : 'UNKNOWN',
            peerCount: finiteNumberOrNull(r.peer_count) ?? 0,
            establishedCount: finiteNumberOrNull(r.established_count) ?? 0,
            downCount: finiteNumberOrNull(r.down_count) ?? 0,
            prefixesReceived: finiteNumberOrNull(r.prefixes_received),
            prefixesAccepted: finiteNumberOrNull(r.prefixes_accepted),
            prefixesInstalled: finiteNumberOrNull(r.prefixes_installed),
            prefixesSent: finiteNumberOrNull(r.prefixes_sent),
            notificationsReceived: finiteNumberOrNull(r.notifications_received),
            notificationsSent: finiteNumberOrNull(r.notifications_sent),
            queueInput: finiteNumberOrNull(r.queue_input),
            queueOutput: finiteNumberOrNull(r.queue_output),
            lastUpdate: typeof r.last_update === 'string' && r.last_update ? r.last_update : null,
          }))
          .sort((a, b) => a.device.localeCompare(b.device))
      }
      const neighbors = await getOrNullOn404<RawBgpNeighborDTO[]>('/bgp/neighbors', 5_000)
      return neighbors ? aggregateBgpDeviceSummaries(neighbors) : []
    },

    /**
     * Fetch topology data from all 4 endpoints and join into facts. `failedParts` names the endpoints
     * ('links', 'isis', 'lsdb', 'ospf') without a usable answer, whose facts are missing; `reusedParts`
     * those whose request failed just now and whose facts come from an answer up to LAST_GOOD_MAX_MS old.
     */
    topology: async (): Promise<
      Pick<CollectorTopology, 'facts' | 'nodeSids'> & { failedParts?: string[]; reusedParts?: string[] }
    > => {
      const raw = await fetchRawTopology()
      return { ...resolveTopology(raw), failedParts: raw.failedParts, reusedParts: raw.reusedParts }
    },

    /** BFD peer summaries per device -> interface (peer IP addresses stripped; 404 -> {}). */
    bfd: async (): Promise<Record<string, Record<string, BfdPortSummary>>> => {
      try {
        const list = await get<RawBfdSessionDTO[]>('/bfd/sessions', 3_000)
        // IOS-XR re-creates a failed session under another (sometimes reused) discriminator and the collector
        // keeps the old records: per peer the last-updated one is current, the older ones only add failures.
        const byPeer = new Map<string, { device: string; iface: string; updatedMs: number; sum: BfdPortSummary }>()
        for (const s of list) {
          if (!s.device || !s.interface) continue
          if (s.session_state?.toUpperCase() === 'REMOVED') continue
          const sum: BfdPortSummary = {
            state: s.session_state ?? null,
            localDiag: s.local_diagnostic_code ?? null,
            failureTransitions: typeof s.failure_transitions === 'number' ? s.failure_transitions : null,
            lastFailureTime: s.last_failure_time ?? null,
            protocols: Array.isArray(s.subscribed_protocols)
              ? s.subscribed_protocols.filter((p): p is string => typeof p === 'string')
              : [],
            stale: s.telemetry_state === 'STALE',
            ...(s.desired_min_tx_interval !== undefined
              ? { desiredMinTxUs: finiteNumberOrNull(s.desired_min_tx_interval) }
              : {}),
            ...(s.remote_min_rx_interval !== undefined
              ? { remoteMinRxUs: finiteNumberOrNull(s.remote_min_rx_interval) }
              : {}),
            ...(s.detection_multiplier !== undefined
              ? { detectionMultiplier: finiteNumberOrNull(s.detection_multiplier) }
              : {}),
          }
          const key = JSON.stringify([s.device, s.interface, s.remote_address || { disc: s.local_discriminator }])
          const cur = { device: s.device, iface: s.interface, updatedMs: Date.parse(s.last_update ?? '') || 0, sum }
          const prev = byPeer.get(key)
          const newest = prev && prev.updatedMs > cur.updatedMs ? prev : cur
          const { failureTransitions, lastFailureTime } = mergeBfdSummary(prev?.sum, sum)
          byPeer.set(key, { ...newest, sum: { ...newest.sum, failureTransitions, lastFailureTime } })
        }
        const out: Record<string, Record<string, BfdPortSummary>> = {}
        for (const { device, iface, sum } of byPeer.values()) {
          const byIf = (out[device] ??= {})
          byIf[iface] = mergeBfdSummary(byIf[iface], sum)
        }
        return out
      } catch (err) {
        if ((err as { status?: number }).status === 404) return {}
        throw err
      }
    },

    /** State transition journal page from /api/v1/events (404 -> empty page). */
    events: async (opts?: { since?: number; device?: string; limit?: number }): Promise<CollectorEventsPage> => {
      try {
        const params = new URLSearchParams()
        if (opts?.since && opts.since > 0) params.set('since', String(Math.floor(opts.since)))
        else params.set('tail', '1')
        if (opts?.device) params.set('device', opts.device)
        if (opts?.limit && opts.limit > 0) params.set('limit', String(Math.min(200, Math.floor(opts.limit))))
        const qs = params.toString()
        const raw = await get<RawEventsPageDTO>(`/events${qs ? `?${qs}` : ''}`, 2_000)
        const events: CollectorEventEntry[] = (raw.events ?? [])
          .filter((e): e is RawEventEntryDTO & { seq: number; timestamp: string; type: string; device: string; change: string } =>
            typeof e.seq === 'number' &&
            typeof e.timestamp === 'string' &&
            typeof e.type === 'string' &&
            typeof e.device === 'string' &&
            typeof e.change === 'string',
          )
          .map((e) => {
            // Redact NTP server IPs carried in system_peer change events and scrub IPv4/IPv6 from all event text
            // while preserving dotted-quad OSPF area identifiers (e.g. 0.0.0.10).
            const typeLower = e.type.toLowerCase()
            const fieldLower = e.field?.toLowerCase()
            const stripPeerIp = typeLower === 'ntp' && fieldLower === 'system_peer'
            const preserveOspfArea = typeLower === 'ospf' && fieldLower === 'area'
            const scrubVal = (v: string) => (preserveOspfArea ? v : redactIpAddresses(v))
            return {
              seq: e.seq,
              timestamp: e.timestamp,
              type: e.type,
              device: e.device,
              ...(e.interface ? { interface: redactIpAddresses(e.interface) } : {}),
              ...(e.domain ? { domain: e.domain } : {}),
              change: redactIpAddresses(e.change),
              ...(e.field ? { field: e.field } : {}),
              ...(!stripPeerIp && e.from ? { from: scrubVal(e.from) } : {}),
              ...(!stripPeerIp && e.to ? { to: scrubVal(e.to) } : {}),
            }
          })
        return {
          events,
          oldest: typeof raw.oldest === 'number' ? raw.oldest : 0,
          newest: typeof raw.newest === 'number' ? raw.newest : 0,
          gap: raw.gap === true,
        }
      } catch (err) {
        if ((err as { status?: number }).status === 404) {
          return { events: [], oldest: 0, newest: 0, gap: false }
        }
        throw err
      }
    },

    /** Live PSU power, fan RPM, chassis temperatures, and HA modules per device (404 -> {}). */
    hardware: async (): Promise<Record<string, DeviceHardwareSummary>> => {
      const list = await getOrNullOn404<RawHardwareDTO[]>('/hardware', 3_000)
      if (!list) return {}
      const out: Record<string, DeviceHardwareSummary> = {}
      for (const h of list) {
        if (!h.device) continue
        const modules = Array.isArray(h.modules)
          ? h.modules
              .filter((m): m is RawHardwareModuleDTO & { name: string } => !!m.name)
              .map(projectHardwareModule)
          : undefined
        const equipmentMismatchCount = modules
          ? modules.filter((m) => m.equipmentMismatch === true).length
          : undefined
        out[h.device] = {
          totalPowerW: typeof h.total_power_w === 'number' ? h.total_power_w : null,
          powerCapacityW: typeof h.power_capacity_w === 'number' ? h.power_capacity_w : null,
          maxTempC: typeof h.max_temp_c === 'number' ? h.max_temp_c : null,
          psuFaultCount: typeof h.psu_fault_count === 'number' ? h.psu_fault_count : 0,
          fanFaultCount: typeof h.fan_fault_count === 'number' ? h.fan_fault_count : 0,
          tempAlarmCount: typeof h.temp_alarm_count === 'number' ? h.temp_alarm_count : 0,
          psus: (h.psus ?? [])
            .filter((p): p is NonNullable<RawHardwareDTO['psus']>[number] & { name: string } => !!p.name)
            .map((p) => ({
              name: p.name,
              operStatus: p.oper_status ?? null,
              ...(typeof p.empty === 'boolean' ? { empty: p.empty } : {}),
              ...(typeof p.enabled === 'boolean' ? { enabled: p.enabled } : {}),
              capacityW: typeof p.capacity_w === 'number' ? p.capacity_w : null,
              inputPowerW: typeof p.input_power_w === 'number' ? p.input_power_w : null,
              outputPowerW: typeof p.output_power_w === 'number' ? p.output_power_w : null,
              ...(typeof p.used_power_w === 'number' ? { usedPowerW: p.used_power_w } : {}),
              inputVoltageV: typeof p.input_voltage_v === 'number' ? p.input_voltage_v : null,
              outputVoltageV: typeof p.output_voltage_v === 'number' ? p.output_voltage_v : null,
              ...(typeof p.input_current_a === 'number' && Number.isFinite(p.input_current_a)
                ? { inputCurrentA: p.input_current_a }
                : {}),
              ...(typeof p.output_current_a === 'number' && Number.isFinite(p.output_current_a)
                ? { outputCurrentA: p.output_current_a }
                : {}),
              fault: p.fault === true,
            })),
          fans: (h.fans ?? [])
            .filter((f): f is NonNullable<RawHardwareDTO['fans']>[number] & { name: string } => !!f.name)
            .map((f) => ({
              name: f.name,
              operStatus: f.oper_status ?? null,
              ...(typeof f.empty === 'boolean' ? { empty: f.empty } : {}),
              speedRpm: typeof f.speed_rpm === 'number' ? f.speed_rpm : null,
              fault: f.fault === true,
            })),
          tempSensors: (h.temp_sensors ?? [])
            .filter(
              (t): t is NonNullable<RawHardwareDTO['temp_sensors']>[number] & { name: string; instant_c: number } =>
                !!t.name && typeof t.instant_c === 'number' && Number.isFinite(t.instant_c),
            )
            .map((t) => {
              const rawDesc = typeof t.description === 'string' ? redactIpAddresses(t.description.trim()) : ''
              const thr = sanitizeTempSensorThresholds({
                name: t.name,
                instantC: t.instant_c,
                alarm: typeof t.alarm === 'boolean' ? t.alarm : null,
                alarmThresholdC: finiteNumberOrNull(t.alarm_threshold_c),
                lowAlarmC: finiteNumberOrNull(t.low_alarm_c),
                lowWarnC: finiteNumberOrNull(t.low_warn_c),
                highWarnC: finiteNumberOrNull(t.high_warn_c),
                highAlarmC: finiteNumberOrNull(t.high_alarm_c),
                highShutdownC: finiteNumberOrNull(t.high_shutdown_c),
              })
              return {
                name: t.name,
                ...(rawDesc ? { description: rawDesc } : {}),
                instantC: t.instant_c,
                ...(typeof t.avg_c === 'number' && Number.isFinite(t.avg_c) ? { avgC: t.avg_c } : {}),
                ...(typeof t.max_c === 'number' && Number.isFinite(t.max_c) ? { maxC: t.max_c } : {}),
                alarm: typeof t.alarm === 'boolean' ? t.alarm : null,
                ...(thr.highAlarmC !== null ? { alarmThresholdC: thr.highAlarmC } : {}),
                ...(thr.lowAlarmC !== null ? { lowAlarmC: thr.lowAlarmC } : {}),
                ...(thr.lowWarnC !== null ? { lowWarnC: thr.lowWarnC } : {}),
                ...(thr.highWarnC !== null ? { highWarnC: thr.highWarnC } : {}),
                ...(thr.highAlarmC !== null ? { highAlarmC: thr.highAlarmC } : {}),
                ...(thr.highShutdownC !== null ? { highShutdownC: thr.highShutdownC } : {}),
              }
            }),
          ...(modules !== undefined ? { modules, equipmentMismatchCount } : {}),
          stale: h.telemetry_state === 'STALE',
        }
      }
      return out
    },

    /** Active OpenConfig chassis alarms grouped by device and sorted severity-first (404 -> {}). */
    alarms: async (): Promise<Record<string, DeviceAlarmSummary[]>> => {
      const list = await getOrNullOn404<RawAlarmDTO[]>('/alarms', 3_000)
      if (!list) return {}
      const out: Record<string, DeviceAlarmSummary[]> = {}
      for (const a of list) {
        if (!a.device || !a.id) continue
        if (a.state?.toUpperCase() !== 'ACTIVE') continue
        const bucket = (out[a.device] ??= [])
        bucket.push({
          id: a.id,
          resource: a.resource ?? null,
          severity: normalizeAlarmSeverity(a.severity),
          text: a.text ?? null,
          typeId: a.type_id ?? null,
          timeCreated: a.time_created ?? null,
          stale: a.telemetry_state === 'STALE',
        })
      }
      for (const items of Object.values(out)) {
        items.sort(
          (a, b) => ALARM_SEVERITY_RANK[a.severity] - ALARM_SEVERITY_RANK[b.severity] || a.id.localeCompare(b.id),
        )
      }
      return out
    },

    /** Device CPU and memory telemetry per device (preserves EOS 4.28 null memory usage; 404 -> {}). */
    resources: async (): Promise<Record<string, DeviceResourcesSummary>> => {
      const list = await getOrNullOn404<RawResourcesDTO[]>('/resources', 3_000)
      if (!list) return {}
      const out: Record<string, DeviceResourcesSummary> = {}
      for (const r of list) {
        if (!r.device) continue
        const nodeMemory = projectNodeMemory(r.node_memory)
        out[r.device] = {
          cpuTotalPct: finiteNumberOrNull(r.cpu_total_pct),
          componentCpus: (r.component_cpus ?? [])
            .filter((c): c is NonNullable<RawResourcesDTO['component_cpus']>[number] & { name: string } => !!c.name)
            .map((c) => ({
              name: c.name,
              instantPct: finiteNumberOrNull(c.instant_pct),
              avgPct: finiteNumberOrNull(c.avg_pct),
              ...(c.max_pct !== undefined ? { maxPct: finiteNumberOrNull(c.max_pct) } : {}),
            })),
          memory: projectMemory(r.memory),
          ...(nodeMemory.length > 0 ? { nodeMemory } : {}),
          stale: r.telemetry_state === 'STALE',
        }
      }
      return out
    },

    /** Device NTP sync summary per device (strips system_peer and servers[].address IPs; 404 -> {}). */
    ntp: async (): Promise<Record<string, DeviceNtpSummary>> => {
      const list = await getOrNullOn404<RawNtpDTO[]>('/ntp', 3_000)
      if (!list) return {}
      const out: Record<string, DeviceNtpSummary> = {}
      for (const n of list) {
        if (!n.device) continue
        const servers = Array.isArray(n.servers) ? n.servers : []
        out[n.device] = {
          enabled: typeof n.enabled === 'boolean' ? n.enabled : null,
          ...(n.auth_enabled !== undefined
            ? { authEnabled: typeof n.auth_enabled === 'boolean' ? n.auth_enabled : null }
            : {}),
          ...(n.auth_mismatch !== undefined ? { authMismatch: finiteNumberOrNull(n.auth_mismatch) } : {}),
          synchronized: typeof n.synchronized === 'boolean' ? n.synchronized : null,
          stratum: finiteNumberOrNull(n.stratum),
          offsetSeconds: finiteNumberOrNull(n.offset_seconds),
          rootDelaySeconds: finiteNumberOrNull(n.root_delay_seconds),
          rootDispersionSeconds: finiteNumberOrNull(n.root_dispersion_seconds),
          serversTotal: servers.length,
          serversReachable: servers.filter((s) => s?.reachable === true).length,
          ...(n.active_node !== undefined ? { activeNode: n.active_node ?? null } : {}),
          stale: n.telemetry_state === 'STALE',
        }
      }
      return out
    },

    /** Per-device QoS output queues and PFC summary (opt-in domain; 404 -> {}). */
    qos: async (): Promise<Record<string, DeviceQoSSummary>> => {
      const list = await getOrNullOn404<RawQoSDTO[]>('/qos?drops_only=true', 3_000)
      if (!list) return {}
      const out: Record<string, DeviceQoSSummary> = {}
      for (const q of list) {
        if (!q.device) continue
        const queues: DeviceQoSQueueSummary[] = (q.queues ?? [])
          .filter((r): r is RawQoSQueueDTO & { interface: string; queue: string } => !!r.interface && !!r.queue)
          .map((r) => ({
            interface: r.interface,
            queue: r.queue,
            droppedPkts: finiteNumberOrNull(r.dropped_pkts),
            ...(r.wred_dropped_pkts !== undefined ? { wredDroppedPkts: finiteNumberOrNull(r.wred_dropped_pkts) } : {}),
            ...(r.ecn_marked_pkts !== undefined ? { ecnMarkedPkts: finiteNumberOrNull(r.ecn_marked_pkts) } : {}),
            ...(r.max_len_bytes !== undefined ? { maxLenBytes: finiteNumberOrNull(r.max_len_bytes) } : {}),
            droppedPps: finiteNumberOrNull(r.dropped_pps),
          }))
        const pfc: DeviceQoSPFCSummary[] = (q.pfc ?? [])
          .filter((p): p is RawQoSPFCDTO & { interface: string; priority: string } => !!p.interface && !!p.priority)
          .map((p) => ({
            interface: p.interface,
            priority: p.priority,
            rxPausePkts: finiteNumberOrNull(p.rx_pause_pkts),
            txPausePkts: finiteNumberOrNull(p.tx_pause_pkts),
            rxPausePps: finiteNumberOrNull(p.rx_pause_pps),
            txPausePps: finiteNumberOrNull(p.tx_pause_pps),
            ...(p.watchdog_detected !== undefined ? { watchdogDetected: finiteNumberOrNull(p.watchdog_detected) } : {}),
          }))
        let pfcWatchdogDetectedCount = 0
        for (const p of pfc) {
          if (typeof p.watchdogDetected === 'number' && p.watchdogDetected > 0) {
            pfcWatchdogDetectedCount += p.watchdogDetected
          }
        }
        out[q.device] = {
          queues,
          pfc,
          totalDroppedPkts: finiteNumberOrNull(q.total_dropped_pkts),
          totalDroppedPps: finiteNumberOrNull(q.total_dropped_pps),
          ...(typeof q.queues_total === 'number' && Number.isFinite(q.queues_total)
            ? { queuesTotal: q.queues_total }
            : {}),
          queuesWithDrops: typeof q.queues_with_drops === 'number' && Number.isFinite(q.queues_with_drops) ? q.queues_with_drops : 0,
          interfacesWithDrops:
            typeof q.interfaces_with_drops === 'number' && Number.isFinite(q.interfaces_with_drops)
              ? q.interfaces_with_drops
              : 0,
          ...(pfcWatchdogDetectedCount > 0 ? { pfcWatchdogDetectedCount } : {}),
          stale: q.telemetry_state === 'STALE',
        }
      }
      return out
    },

    /** Per-device ASIC/NPU pipeline drop, hardware error, and table utilization summary (opt-in; 404 -> {}). */
    pipeline: async (): Promise<Record<string, DevicePipelineSummary>> => {
      const list = await getOrNullOn404<RawPipelineDTO[]>('/pipeline', 3_000)
      if (!list) return {}
      const out: Record<string, DevicePipelineSummary> = {}
      for (const p of list) {
        if (!p.device) continue
        const components: DevicePipelineComponentSummary[] = (p.components ?? [])
          .filter((c): c is RawPipelineComponentDTO & { component: string } => !!c.component)
          .map((c) => {
            const resources: DevicePipelineResourceSummary[] = (c.resources ?? [])
              .filter((r): r is RawPipelineResourceDTO & { resource: string } => !!r.resource)
              .map((r) => ({
                resource: r.resource,
                used: finiteNumberOrNull(r.used),
                max: finiteNumberOrNull(r.max),
                utilizationPct: finiteNumberOrNull(r.utilization_pct),
              }))
            return {
              component: c.component,
              drops: projectPipelineCounters(c.drops),
              errors: projectPipelineCounters(c.errors),
              controlPlane: projectPipelineCounters(c.control_plane),
              fabric: projectPipelineCounters(c.fabric),
              resources,
            }
          })
        out[p.device] = {
          components,
          totalDropRate: finiteNumberOrNull(p.total_drop_rate),
          totalErrorRate: finiteNumberOrNull(p.total_error_rate),
          maxResourceUtilizationPct: finiteNumberOrNull(p.max_resource_utilization_pct),
          stale: p.telemetry_state === 'STALE',
        }
      }
      return out
    },

    /** Per-device VRF inventory, AFT sync, route scale, and FIB anomalies (IP-redacted RD; 404 -> {}). */
    forwarding: async (): Promise<Record<string, DeviceForwardingSummary>> => {
      const list = await getOrNullOn404<RawForwardingDTO[]>('/forwarding', 3_000)
      if (!list) return {}
      const out: Record<string, DeviceForwardingSummary> = {}
      for (const f of list) {
        if (!f.device) continue
        const instances: DeviceForwardingInstanceSummary[] = (f.instances ?? [])
          .filter((inst): inst is RawForwardingInstanceDTO & { name: string } => !!inst.name)
          .map((inst) => ({
            name: redactIpAddresses(inst.name),
            ...(inst.route_distinguisher !== undefined
              ? {
                  routeDistinguisher:
                    typeof inst.route_distinguisher === 'string' && inst.route_distinguisher.trim()
                      ? redactIpAddresses(inst.route_distinguisher.trim())
                      : null,
                }
              : {}),
            aftStateSynced: typeof inst.aft_state_synced === 'boolean' ? inst.aft_state_synced : null,
            ipv4UnicastEntries: finiteNumberOrNull(inst.ipv4_unicast_entries),
            ipv6UnicastEntries: finiteNumberOrNull(inst.ipv6_unicast_entries),
            ...(inst.fib_anomalies !== undefined ? { fibAnomalies: finiteNumberOrNull(inst.fib_anomalies) } : {}),
          }))
        out[f.device] = {
          instances,
          vrfCount: typeof f.vrf_count === 'number' && Number.isFinite(f.vrf_count) ? f.vrf_count : instances.length,
          totalIpv4Entries: finiteNumberOrNull(f.total_ipv4_entries),
          totalIpv6Entries: finiteNumberOrNull(f.total_ipv6_entries),
          totalMplsEntries: finiteNumberOrNull(f.total_mpls_entries),
          totalNextHops: finiteNumberOrNull(f.total_next_hops),
          allSynced: typeof f.all_synced === 'boolean' ? f.all_synced : null,
          fibAnomalies: finiteNumberOrNull(f.fib_anomalies),
          stale: f.telemetry_state === 'STALE',
        }
      }
      return out
    },

    /** Per-device EVPN control-plane summary (uses `?summary=true`, safe on older collectors; 404 -> {}). */
    evpn: async (): Promise<Record<string, DeviceEvpnSummary>> => {
      const list = await getOrNullOn404<RawEvpnDTO[]>('/evpn?summary=true', 3_000)
      if (!list) return {}
      const out: Record<string, DeviceEvpnSummary> = {}
      for (const raw of list) {
        if (!raw.device) continue
        const esis: DeviceEvpnEsiSummary[] = (raw.esis ?? [])
          .filter((e): e is RawEvpnEsiDTO & { esi: string } => typeof e.esi === 'string' && e.esi.length > 0)
          .map((e) => ({
            esi: e.esi,
            interface: typeof e.interface === 'string' && e.interface ? redactIpAddresses(e.interface) : null,
            operState: typeof e.oper_state === 'string' && e.oper_state ? redactIpAddresses(e.oper_state) : null,
            designatedForwarder: typeof e.designated_forwarder === 'boolean' ? e.designated_forwarder : null,
            redundancyMode:
              typeof e.redundancy_mode === 'string' && e.redundancy_mode ? redactIpAddresses(e.redundancy_mode) : null,
          }))
        out[raw.device] = {
          eviCount: finiteNumberOrNull(raw.evi_count) ?? 0,
          l2VniCount: finiteNumberOrNull(raw.l2_vni_count) ?? 0,
          l3VniCount: finiteNumberOrNull(raw.l3_vni_count) ?? 0,
          macCount: finiteNumberOrNull(raw.mac_count),
          type2Routes: finiteNumberOrNull(raw.type2_routes),
          type3Routes: finiteNumberOrNull(raw.type3_routes),
          type5Routes: finiteNumberOrNull(raw.type5_routes),
          esiCount: finiteNumberOrNull(raw.esi_count) ?? esis.length,
          esiDownCount: finiteNumberOrNull(raw.esi_down_count) ?? 0,
          esis,
          stale: raw.telemetry_state !== 'LIVE',
        }
      }
      return out
    },

    /** Per-device VXLAN tunnel and VNI summary (`summary` omits VNIs/tunnels; default drops tunnels; 404 -> {}). */
    vxlan: async (opts?: {
      summary?: boolean
      devices?: readonly string[]
    }): Promise<Record<string, DeviceVxlanSummary>> => {
      const params = new URLSearchParams()
      if (opts?.summary) params.set('summary', 'true')
      else params.set('include_tunnels', 'false')
      appendDevicesParam(params, opts?.devices)
      const list = await getOrNullOn404<RawVxlanDTO[]>(`/vxlan?${params.toString()}`, 3_000)
      if (!list) return {}
      const out: Record<string, DeviceVxlanSummary> = {}
      for (const raw of list) {
        if (!raw.device) continue
        const vnis: DeviceVxlanVniSummary[] = (raw.vnis ?? [])
          .filter((v): v is RawVxlanVniDTO & { vni: number } => typeof v.vni === 'number' && Number.isFinite(v.vni))
          .map((v) => ({
            vni: v.vni,
            type: (v.type ?? '').toLowerCase() === 'l3' ? 'l3' : 'l2',
            vlan: v.vlan != null && String(v.vlan) !== '' ? redactIpAddresses(String(v.vlan)) : null,
            vrf: v.vrf != null && String(v.vrf) !== '' ? redactIpAddresses(String(v.vrf)) : null,
            operState:
              v.oper_state != null && String(v.oper_state) !== '' ? redactIpAddresses(String(v.oper_state)) : null,
            floodVtepCount: finiteNumberOrNull(v.flood_vtep_count),
          }))
        const op = typeof raw.oper_state === 'string' ? raw.oper_state.trim() : ''
        out[raw.device] = {
          interface: typeof raw.interface === 'string' && raw.interface ? redactIpAddresses(raw.interface) : null,
          operState: op ? redactIpAddresses(op) : null,
          sourceInterface:
            typeof raw.source_interface === 'string' && raw.source_interface
              ? redactIpAddresses(raw.source_interface)
              : null,
          udpPort: finiteNumberOrNull(raw.udp_port),
          l2VniCount: finiteNumberOrNull(raw.l2_vni_count) ?? 0,
          l3VniCount: finiteNumberOrNull(raw.l3_vni_count) ?? 0,
          vniDownCount: finiteNumberOrNull(raw.vni_down_count) ?? 0,
          remoteVtepCount: finiteNumberOrNull(raw.remote_vtep_count) ?? 0,
          dropPkts: null,
          vnis,
          stale: raw.telemetry_state !== 'LIVE',
        }
      }
      return out
    },

    /** Lightweight collector health probe (`GET /api/v1/health`, 2 s timeout, measures latency). */
    health: async (): Promise<CollectorHealthSnapshot> => {
      const start = performance.now()
      const raw = await get<Record<string, unknown>>('/health', 2_000)
      const latencyMs = Math.max(0, Math.round(performance.now() - start))
      const devObj =
        raw.devices && typeof raw.devices === 'object' ? (raw.devices as Record<string, unknown>) : undefined
      const buildObj =
        raw.build && typeof raw.build === 'object' ? (raw.build as Record<string, unknown>) : undefined
      const num = (...vals: unknown[]): number => {
        for (const v of vals) {
          if (typeof v === 'number' && Number.isFinite(v)) return v
        }
        return 0
      }
      const version =
        (typeof raw.version === 'string' && raw.version) ||
        (typeof buildObj?.version === 'string' && buildObj.version) ||
        null
      return {
        status: typeof raw.status === 'string' && raw.status ? raw.status : 'ok',
        version,
        devicesTotal: num(raw.devices_total, devObj?.total),
        devicesLive: num(raw.devices_live, devObj?.live),
        devicesStale: num(raw.devices_stale, devObj?.stale),
        devicesUnknown: num(raw.devices_unknown, devObj?.unknown),
        latencyMs,
      }
    },

    /** Semantic metric registry (`GET /api/v1/metrics`, 404 -> []). */
    metricsCatalog: async (): Promise<CollectorMetricDescriptor[]> => {
      const raw = await getOrNullOn404<unknown>('/metrics', 3_000)
      if (!raw) return []
      const rows = Array.isArray(raw)
        ? raw
        : raw && typeof raw === 'object' && Array.isArray((raw as { metrics?: unknown[] }).metrics)
          ? (raw as { metrics: unknown[] }).metrics
          : []
      const out: CollectorMetricDescriptor[] = []
      for (const item of rows) {
        if (!item || typeof item !== 'object') continue
        const r = item as Record<string, unknown>
        const name = typeof r.name === 'string' ? r.name.trim() : ''
        if (!name) continue
        out.push({
          name,
          domain: typeof r.domain === 'string' && r.domain ? r.domain : name.split('.')[0] ?? 'other',
          kind: typeof r.kind === 'string' && r.kind ? r.kind : typeof r.type === 'string' ? r.type : 'gauge',
          unit: typeof r.unit === 'string' ? r.unit : '',
          description: typeof r.description === 'string' ? r.description : '',
        })
      }
      return out
    },

    /** Lightweight collector stats (`GET /api/v1/stats`, 5 s timeout, flags 404 for `/metrics` fallback). */
    collectorStats: async (): Promise<CollectorStatsResult> => {
      const start = performance.now()
      const elapsed = () => Math.max(0, Math.round(performance.now() - start))
      try {
        const res = await fetch(`${base}/api/v1/stats`, {
          headers,
          signal: AbortSignal.timeout(5_000),
        })
        if (!res.ok) {
          void res.body?.cancel().catch(() => {})
          return {
            available: false,
            ...(res.status === 404 ? { notFound: true } : {}),
            reason: `HTTP ${res.status}`,
            scrapeDurationMs: elapsed(),
          }
        }
        const dto = (await res.json()) as RawCollectorStatsDTO
        if (!dto || typeof dto !== 'object' || Array.isArray(dto)) {
          return { available: false, reason: 'stats fetch failed', scrapeDurationMs: elapsed() }
        }
        return {
          available: true,
          parsed: adaptCollectorStats(dto),
          scrapeDurationMs: elapsed(),
          source: 'stats',
        }
      } catch (err) {
        const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
        return {
          available: false,
          reason: isTimeout ? 'stats request timed out' : 'stats fetch failed',
          scrapeDurationMs: elapsed(),
        }
      }
    },

    /** Fallback stream of Prometheus `/metrics` line-by-line (20 s timeout) when `GET /api/v1/stats` returns 404. */
    promMetrics: async (): Promise<CollectorPromMetricsResult> => {
      const start = performance.now()
      try {
        const res = await fetch(`${base}/metrics`, {
          headers: {
            Accept: 'text/plain; version=0.0.4, text/plain;q=0.9, */*;q=0.1',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal: AbortSignal.timeout(20_000),
        })
        if (!res.ok) {
          void res.body?.cancel().catch(() => {})
          return {
            available: false,
            reason: `HTTP ${res.status}`,
            scrapeDurationMs: Math.max(0, Math.round(performance.now() - start)),
          }
        }
        const parsed = res.body
          ? await parsePromMetricsStream(res.body)
          : await parsePromMetricsStream((async function* () { yield await res.text() })())
        return {
          available: true,
          parsed,
          scrapeDurationMs: Math.max(0, Math.round(performance.now() - start)),
        }
      } catch (err) {
        const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
        return {
          available: false,
          reason: isTimeout ? 'metrics request timed out' : 'metrics fetch failed',
          scrapeDurationMs: Math.max(0, Math.round(performance.now() - start)),
        }
      }
    },

    /** Lightweight protocol counts over LLDP, links, IS-IS, and OSPF (all 404-safe, IP/chassis stripped). */
    protocolCounts: async (): Promise<CollectorProtocolCounts> => {
      const [lldpRes, linksRes, isisAdjRes, isisTopoRes, ospfAdjRes] = await Promise.allSettled([
        getOrNullOn404<RawLldpNeighborDTO[]>('/lldp', 5_000),
        getOrNullOn404<RawTopologyData['links']>('/links', 5_000),
        getOrNullOn404<RawTopologyData['isisAdjacencies']>('/isis/adjacencies', 5_000),
        getOrNullOn404<RawTopologyData['isisTopology']>('/isis/topology', 5_000),
        getOrNullOn404<RawTopologyData['ospfAdjacencies']>('/ospf/adjacencies', 5_000),
      ])

      const lldpRows = lldpRes.status === 'fulfilled' ? lldpRes.value : null
      const lldpByDevice: Record<string, number> = {}
      let neighborsPresent = 0
      let unstableNeighbors = 0
      if (lldpRows) {
        for (const n of lldpRows) {
          if (n.neighbor_state === 'REMOVED') continue
          neighborsPresent++
          if (n.unstable === true) unstableNeighbors++
          if (n.device) lldpByDevice[n.device] = (lldpByDevice[n.device] ?? 0) + 1
        }
      }

      const linksRows = linksRes.status === 'fulfilled' ? linksRes.value : null
      let confirmed = 0
      let unconfirmed = 0
      let external = 0
      if (linksRows) {
        for (const l of linksRows) {
          if (l.state === 'REMOVED') continue
          const hasA = Boolean(l.a?.device)
          const hasB = Boolean(l.b?.device)
          if (!hasA || !hasB) external++
          else if (l.confirmed) confirmed++
          else unconfirmed++
        }
      }

      const isisAdj = isisAdjRes.status === 'fulfilled' ? isisAdjRes.value : null
      const isisTopo = isisTopoRes.status === 'fulfilled' ? isisTopoRes.value : null
      const isisByDevice: Record<string, { up: number; total: number }> = {}
      let isisTotal = 0
      let isisUp = 0
      let isisDown = 0
      if (isisAdj) {
        for (const a of isisAdj) {
          if (!a.device) continue
          const st = (a.state ?? '').toUpperCase()
          if (st === 'REMOVED') continue
          isisTotal++
          const isUp = st === 'UP'
          if (isUp) isisUp++
          else isisDown++
          const entry = (isisByDevice[a.device] ??= { up: 0, total: 0 })
          entry.total++
          if (isUp) entry.up++
        }
      }
      const lsdbSources = isisTopo?.sources ?? []
      const lsdbSourcesTotal = lsdbSources.length
      const lsdbSourcesLive = lsdbSources.filter((s) => s.telemetry_state === 'LIVE').length
      const lsdbNodes = isisTopo?.nodes?.length ?? 0
      const lsdbLinks = isisTopo?.links?.length ?? 0
      let srNodeSids = 0
      if (isisTopo?.nodes) {
        for (const node of isisTopo.nodes) {
          if (node.prefix_sids?.some((sid) => sid.flags?.includes('NODE'))) {
            srNodeSids++
          }
        }
      }

      const ospfAdj = ospfAdjRes.status === 'fulfilled' ? ospfAdjRes.value : null
      const ospfByDevice: Record<string, { up: number; total: number }> = {}
      let ospfTotal = 0
      let ospfUp = 0
      let ospfDown = 0
      if (ospfAdj) {
        for (const a of ospfAdj) {
          if (!a.device) continue
          const st = (a.state ?? '').toUpperCase()
          if (st === 'REMOVED') continue
          ospfTotal++
          const isUp = st === 'FULL' || st === 'UP'
          if (isUp) ospfUp++
          else ospfDown++
          const entry = (ospfByDevice[a.device] ??= { up: 0, total: 0 })
          entry.total++
          if (isUp) entry.up++
        }
      }

      return {
        lldp: {
          available: lldpRows !== null,
          devicesReporting: Object.keys(lldpByDevice).length,
          neighborsPresent,
          unstableNeighbors,
          byDevice: lldpByDevice,
        },
        links: {
          available: linksRows !== null,
          confirmed,
          unconfirmed,
          external,
        },
        isis: {
          available: isisAdj !== null || isisTopo !== null,
          devicesReporting: Object.keys(isisByDevice).length,
          adjacenciesTotal: isisTotal,
          adjacenciesUp: isisUp,
          adjacenciesDown: isisDown,
          lsdbSourcesLive,
          lsdbSourcesTotal,
          lsdbNodes,
          lsdbLinks,
          srNodeSids,
          byDevice: isisByDevice,
        },
        ospf: {
          available: ospfAdj !== null,
          devicesReporting: Object.keys(ospfByDevice).length,
          adjacenciesTotal: ospfTotal,
          adjacenciesUp: ospfUp,
          adjacenciesDown: ospfDown,
          byDevice: ospfByDevice,
        },
      }
    },
  }
}

type OptionalClientMethods =
  | 'optics'
  | 'devices'
  | 'bfd'
  | 'events'
  | 'hardware'
  | 'alarms'
  | 'resources'
  | 'ntp'
  | 'qos'
  | 'pipeline'
  | 'forwarding'
  | 'evpn'
  | 'vxlan'
  | 'bgpSummary'
  | 'lldp'
  | 'lldpSnapshot'
  | 'descriptionsSnapshot'
  | 'health'
  | 'metricsCatalog'
  | 'collectorStats'
  | 'promMetrics'
  | 'protocolCounts'
type RawNetstatexClient = ReturnType<typeof createNetstatexClient>
export type NetstatexClient = Omit<RawNetstatexClient, OptionalClientMethods> &
  Partial<Pick<RawNetstatexClient, OptionalClientMethods>>

/** The collector configured by NETSTATEX_URL / NETSTATEX_TOKEN; an unset or blank URL means the feature is off. */
export function netstatexFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  onWarn?: (msg: string) => void,
): NetstatexClient | undefined {
  const url = env.NETSTATEX_URL?.trim()
  return url ? createNetstatexClient(url, env.NETSTATEX_TOKEN?.trim() || undefined, onWarn) : undefined
}
