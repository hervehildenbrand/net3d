/**
 * Pure live-device facts and NetBox drift types & helpers.
 * Raw collector serial numbers are compared strictly server-side via
 * computeDeviceDrift() and never placed on DeviceLiveFacts.
 */
import type { ThresholdSeverity } from './thresholdgauge'

export interface DeviceFactsDrift {
  serialMismatch: boolean
  modelDrift: boolean
  recentlyRebooted: boolean
  clockSkew?: boolean
}

/** Browser-safe live device facts (no raw collector serial number or mgmt IP). */
export interface DeviceLiveFacts {
  hostname: string | null
  softwareVersion: string | null
  bootTime: string | null
  vendor: string | null
  model: string | null
  hardwareVersion: string | null
  description: string | null
  lastRebootReason: string | null
  lastRebootTime: string | null
  clockSkewSeconds?: number | null
  lastConfigChange?: string | null
  drift: DeviceFactsDrift
}

export interface DevicePsuSummary {
  name: string
  operStatus: string | null
  empty?: boolean
  enabled?: boolean
  capacityW: number | null
  inputPowerW: number | null
  outputPowerW: number | null
  usedPowerW?: number | null
  inputVoltageV: number | null
  outputVoltageV: number | null
  inputCurrentA?: number | null
  outputCurrentA?: number | null
  fault: boolean
}

export interface DeviceFanSummary {
  name: string
  operStatus: string | null
  empty?: boolean
  speedRpm: number | null
  fault: boolean
}

export interface DeviceTempSensorSummary {
  name: string
  description?: string | null
  instantC: number
  avgC?: number | null
  maxC?: number | null
  alarm: boolean | null
  alarmThresholdC?: number | null
  lowAlarmC?: number | null
  lowWarnC?: number | null
  highWarnC?: number | null
  highAlarmC?: number | null
  highShutdownC?: number | null
}

export interface SanitizedTempThresholds {
  lowAlarmC: number | null
  lowWarnC: number | null
  highWarnC: number | null
  highAlarmC: number | null
  highShutdownC: number | null
}

export interface TempAlarmGauge {
  label: string
  description?: string | null
  tempC: number
  severity: 'warn' | 'crit'
  lowAlarmC: number | null
  lowWarnC: number | null
  highWarnC: number | null
  highAlarmC: number | null
  highShutdownC?: number | null
}

export interface DeviceModuleSummary {
  name: string
  type: string | null
  operStatus: string | null
  firmwareVersion?: string | null
  memoryAvailableBytes?: number | null
  memoryUtilizedBytes?: number | null
  redundantRole?: string | null
  switchoverReady?: boolean | null
  equipmentMismatch?: boolean
  lastSwitchoverTime?: string | null
  lastSwitchoverReason?: string | null
}

/** The temperature sensor closest to its own high limit on one device. */
export interface DeviceTightestTemp {
  /** Sensor description, else its name; '' when only a device maximum is known. */
  label: string
  tempC: number
  /** High warning, else high alarm, as reported by the device; null when it reports none. */
  limitC: number | null
}

/** Browser-safe live hardware summary for one device (PSUs, fans, temperatures, modules). */
export interface DeviceHardwareSummary {
  totalPowerW: number | null
  powerCapacityW: number | null
  maxTempC: number | null
  psuFaultCount: number
  fanFaultCount: number
  tempAlarmCount: number
  psus: DevicePsuSummary[]
  fans: DeviceFanSummary[]
  tempSensors: DeviceTempSensorSummary[]
  modules?: DeviceModuleSummary[]
  equipmentMismatchCount?: number
  /** Precomputed intake/ambient temperature (°C) on `?view=summary` responses when `tempSensors` is omitted. */
  ambientTempC?: number | null
  /** Precomputed ambient sensor source on `?view=summary` responses when `tempSensors` is omitted. */
  ambientSource?: 'inlet' | 'min-sensor' | 'none'
  /** Precomputed on `?view=summary` responses, where `tempSensors` is omitted. */
  tightestTemp?: DeviceTightestTemp | null
  /** Precomputed module HA fault count (equipment mismatch + switchover-not-ready) when `modules` is omitted. */
  haFaultCount?: number
  stale: boolean
}

export type DeviceAlarmSeverity = 'CRITICAL' | 'MAJOR' | 'MINOR' | 'WARNING' | 'UNKNOWN'

export const ALARM_SEVERITY_RANK: Record<DeviceAlarmSeverity, number> = {
  CRITICAL: 0,
  MAJOR: 1,
  MINOR: 2,
  WARNING: 3,
  UNKNOWN: 4,
}

export interface DeviceAlarmSummary {
  id: string
  resource: string | null
  severity: DeviceAlarmSeverity
  text: string | null
  typeId: string | null
  timeCreated: string | null
  stale: boolean
}

export interface DeviceComponentCpuSummary {
  name: string
  instantPct: number | null
  avgPct: number | null
  maxPct?: number | null
}

export interface DeviceMemorySummary {
  totalBytes: number | null
  reservedBytes: number | null
  usedBytes: number | null
  freeBytes: number | null
  utilizationPct: number | null
}

export interface DeviceNodeMemorySummary {
  node: string
  totalBytes: number | null
  usedBytes: number | null
  freeBytes: number | null
  freeAppBytes?: number | null
  utilizationPct: number | null
}

export interface DeviceResourcesSummary {
  cpuTotalPct: number | null
  componentCpus: DeviceComponentCpuSummary[]
  memory: DeviceMemorySummary | null
  nodeMemory?: DeviceNodeMemorySummary[]
  stale: boolean
}

/** Browser-safe NTP summary for one device (NTP server IPs stripped server-side). */
export interface DeviceNtpSummary {
  enabled: boolean | null
  synchronized: boolean | null
  stratum: number | null
  offsetSeconds: number | null
  rootDelaySeconds: number | null
  rootDispersionSeconds: number | null
  authEnabled?: boolean | null
  authMismatch?: number | null
  serversTotal: number
  serversReachable: number
  activeNode?: string | null
  stale: boolean
}

export interface DeviceQoSQueueSummary {
  interface: string
  queue: string
  droppedPkts: number | null
  wredDroppedPkts?: number | null
  ecnMarkedPkts?: number | null
  maxLenBytes?: number | null
  droppedPps: number | null
}

export interface DeviceQoSPFCSummary {
  interface: string
  priority: string
  rxPausePkts: number | null
  txPausePkts: number | null
  rxPausePps: number | null
  txPausePps: number | null
  watchdogDetected?: number | null
}

export interface DeviceQoSSummary {
  queues: DeviceQoSQueueSummary[]
  pfc: DeviceQoSPFCSummary[]
  totalDroppedPkts: number | null
  totalDroppedPps: number | null
  queuesTotal?: number
  queuesWithDrops: number
  interfacesWithDrops: number
  pfcWatchdogDetectedCount?: number
  stale: boolean
}

export interface DevicePipelineCounterSummary {
  reason: string
  count: number | null
  ratePerSec: number | null
}

export interface DevicePipelineResourceSummary {
  resource: string
  used: number | null
  max: number | null
  utilizationPct: number | null
}

export interface DevicePipelineComponentSummary {
  component: string
  drops: DevicePipelineCounterSummary[]
  errors: DevicePipelineCounterSummary[]
  controlPlane: DevicePipelineCounterSummary[]
  fabric: DevicePipelineCounterSummary[]
  resources: DevicePipelineResourceSummary[]
}

export interface DevicePipelineSummary {
  components: DevicePipelineComponentSummary[]
  totalDropRate: number | null
  totalErrorRate: number | null
  maxResourceUtilizationPct: number | null
  /** Precomputed ASIC/NPU hardware error flag on `?view=summary` responses when `components` is omitted. */
  hasHardwareErrors?: boolean
  stale: boolean
}

export interface DeviceForwardingInstanceSummary {
  name: string
  routeDistinguisher?: string | null
  aftStateSynced: boolean | null
  ipv4UnicastEntries: number | null
  ipv6UnicastEntries: number | null
  fibAnomalies?: number | null
}

export interface DeviceForwardingSummary {
  instances: DeviceForwardingInstanceSummary[]
  vrfCount: number
  totalIpv4Entries: number | null
  totalIpv6Entries: number | null
  totalMplsEntries: number | null
  totalNextHops: number | null
  allSynced: boolean | null
  fibAnomalies: number | null
  stale: boolean
}

export interface DeviceBgpVrfSummary {
  networkInstance: string
  established: number
  total: number
  down: number
  prefixesReceived: number | null
  prefixesInstalled: number | null
  evpnEstablished: number
  evpnTotal: number
}

/** Browser-safe per-device BGP fabric summary (neighbor IPs stripped server-side). */
export interface DeviceBgpSummary {
  established: number
  total: number
  down: number
  evpnEstablished: number
  evpnTotal: number
  prefixesReceived: number | null
  vrfs: DeviceBgpVrfSummary[]
  stale: boolean
}

export interface DeviceEvpnEsiSummary {
  esi: string
  interface: string | null
  operState: string | null
  designatedForwarder: boolean | null
  redundancyMode: string | null
}

/** Browser-safe per-device EVPN control-plane summary (no per-MAC/per-IP tables). */
export interface DeviceEvpnSummary {
  eviCount: number
  l2VniCount: number
  l3VniCount: number
  macCount: number | null
  type2Routes: number | null
  type3Routes: number | null
  type5Routes: number | null
  esiCount: number
  esiDownCount: number
  esis: DeviceEvpnEsiSummary[]
  stale: boolean
}

export interface DeviceVxlanVniSummary {
  vni: number
  type: 'l2' | 'l3'
  vlan: string | null
  vrf: string | null
  operState: string | null
  floodVtepCount: number | null
}

/** Browser-safe per-device VXLAN tunnel & VNI summary (source/remote VTEP IPs stripped server-side). */
export interface DeviceVxlanSummary {
  interface: string | null
  operState: string | null
  sourceInterface: string | null
  udpPort: number | null
  l2VniCount: number
  l3VniCount: number
  vniDownCount: number
  remoteVtepCount: number
  dropPkts: number | null
  vnis: DeviceVxlanVniSummary[]
  stale: boolean
}

export interface DeviceLiveInfo {
  facts?: DeviceLiveFacts
  hardware?: DeviceHardwareSummary
  alarms?: DeviceAlarmSummary[]
  resources?: DeviceResourcesSummary
  ntp?: DeviceNtpSummary
  qos?: DeviceQoSSummary
  pipeline?: DevicePipelineSummary
  forwarding?: DeviceForwardingSummary
  bgp?: DeviceBgpSummary
  evpn?: DeviceEvpnSummary
  vxlan?: DeviceVxlanSummary
  stale?: boolean
}

/** Consolidated per-device health alarm for fleet/map overlays (excludes MINOR-only chassis alarms). */
export interface DeviceHealthAlarm {
  device: string
  site: string
  severity: 'crit' | 'warn'
  criticalAlarmCount: number
  majorAlarmCount: number
  minorAlarmCount: number
  reasons: string[]
  tempGauges?: TempAlarmGauge[]
}

export interface FleetDeviceAlarmsResponse {
  alarms: DeviceHealthAlarm[]
  updatedAt: string
  /** Parts of the telemetry that could not be read, so their data is missing here; omitted when complete. */
  unavailable?: string[]
}

export interface RackDeviceHealthRollup {
  /** All active (non-stale) alarms across devices in the rack, including MINOR/WARNING. */
  alarmCount: number
  /** Active (non-stale) CRITICAL or MAJOR alarms across devices in the rack. */
  critAlarmCount: number
  /** Devices reporting explicit non-stale `ntp.synchronized === false` (excludes `null`). */
  ntpUnsyncedCount: number
  /** Critical data-plane/forwarding faults across devices in the rack (omitted when 0). */
  dataPlaneFaultCount?: number
}

/** Live device-level telemetry for one site: device name -> live facts/health. */
export interface SiteDevicesTelemetry {
  devices: Record<string, DeviceLiveInfo>
  /** Parts of the telemetry that could not be read, so their data is missing here; omitted when complete. */
  unavailable?: string[]
}

export interface NetboxDeviceIdentity {
  serial?: string | null
  model?: string | null
  /** Vendor part number of the device type, when the inventory keeps one beside the type name. */
  partNumber?: string | null
}

export interface CollectorDeviceFactsInput {
  serialNo?: string | null
  model?: string | null
  description?: string | null
  bootTime?: string | null
  clockSkewSeconds?: number | null
}

export const CLOCK_SKEW_WARN_SECONDS = 30
export const CLOCK_SKEW_MAP_SECONDS = 60
export const CPU_WARN_PCT = 85
export const CPU_CRIT_PCT = 95
export const MEM_WARN_PCT = 85
export const MEM_CRIT_PCT = 95
export const PIPELINE_UTIL_WARN_PCT = 85
export const PIPELINE_UTIL_CRIT_PCT = 95

const RECENT_REBOOT_MS = 24 * 60 * 60 * 1000
const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const

function normToken(s: string | null | undefined): string {
  return (s ?? '').trim().toUpperCase()
}

function normModel(s: string | null | undefined): string {
  return (s ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '')
}

/**
 * Compare documented NetBox identity against live collector facts.
 * Never throws; missing values on either side produce false (no false positives).
 */
export function computeDeviceDrift(
  netbox: NetboxDeviceIdentity,
  live: CollectorDeviceFactsInput,
  nowMs: number = Date.now(),
): DeviceFactsDrift {
  const nbSerial = normToken(netbox.serial)
  const liveSerial = normToken(live.serialNo)
  const serialMismatch = nbSerial.length > 0 && liveSerial.length > 0 && nbSerial !== liveSerial

  // A type name is free text in the inventory; its part number, when recorded, is what the device reports.
  const nbNames = [normModel(netbox.model), normModel(netbox.partNumber)].filter((n) => n.length > 0)
  const liveModel = normModel(live.model)
  const liveDesc = normModel(live.description)
  const modelDrift =
    nbNames.length > 0 &&
    (liveModel.length > 0 || liveDesc.length > 0) &&
    !nbNames.some(
      (nb) =>
        (liveModel.length > 0 && (nb.includes(liveModel) || liveModel.includes(nb))) ||
        (liveDesc.length > 0 && (liveDesc.includes(nb) || nb.includes(liveDesc))),
    )

  let recentlyRebooted = false
  if (live.bootTime) {
    const bootMs = Date.parse(live.bootTime)
    if (Number.isFinite(bootMs)) {
      const age = nowMs - bootMs
      recentlyRebooted = age >= 0 && age < RECENT_REBOOT_MS
    }
  }

  const clockSkew =
    typeof live.clockSkewSeconds === 'number' &&
    Number.isFinite(live.clockSkewSeconds) &&
    Math.abs(live.clockSkewSeconds) >= CLOCK_SKEW_WARN_SECONDS

  // Omit clockSkew when false so existing strict-equality drift assertions stay intact.
  return {
    serialMismatch,
    modelDrift,
    recentlyRebooted,
    ...(clockSkew ? { clockSkew: true } : {}),
  }
}

export function hasAnyDeviceDrift(d: DeviceFactsDrift | null | undefined): boolean {
  if (!d) return false
  return d.serialMismatch || d.modelDrift || d.recentlyRebooted || Boolean(d.clockSkew)
}

/** Compact human-readable uptime derived from an ISO boot timestamp. */
export function formatUptimeCompact(bootTime: string | null | undefined, nowMs: number = Date.now()): string | null {
  if (!bootTime) return null
  const bootMs = Date.parse(bootTime)
  if (!Number.isFinite(bootMs)) return null
  const sec = Math.max(0, Math.floor((nowMs - bootMs) / 1000))
  const days = Math.floor(sec / 86_400)
  const hours = Math.floor((sec % 86_400) / 3_600)
  const mins = Math.floor((sec % 3_600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

/** Resolve one device's effective power draw: live gNMI watts if fresh, else NetBox rated fallback. */
export function deviceEffectivePowerW(
  hardware: DeviceHardwareSummary | null | undefined,
  netboxRatedW: number | null | undefined,
): { watts: number | null; source: 'live' | 'rated' | 'none' } {
  if (hardware && !hardware.stale && typeof hardware.totalPowerW === 'number' && Number.isFinite(hardware.totalPowerW) && hardware.totalPowerW > 0) {
    return { watts: hardware.totalPowerW, source: 'live' }
  }
  if (typeof netboxRatedW === 'number' && Number.isFinite(netboxRatedW) && netboxRatedW > 0) {
    return { watts: netboxRatedW, source: 'rated' }
  }
  return { watts: null, source: 'none' }
}

const STANDBY_REDUNDANT_ROLES = new Set(['SECONDARY', 'BACKUP', 'STANDBY'])

/** True when a chassis has redundant controllers (2+ controller cards or a standby/backup role). */
export function hasRedundantController(modules: readonly DeviceModuleSummary[] | null | undefined): boolean {
  if (!modules || modules.length === 0) return false
  let controllerCount = 0
  for (const m of modules) {
    const role = m.redundantRole?.trim().toUpperCase()
    if (role && STANDBY_REDUNDANT_ROLES.has(role)) return true
    if (m.type?.trim().toUpperCase() === 'CONTROLLER_CARD') {
      controllerCount++
      if (controllerCount >= 2) return true
    }
  }
  return false
}

/**
 * Modules with an actionable HA switchover-not-ready fault.
 * Single-controller boxes (e.g. single-RE EVO, single-supervisor EOS) legitimately report
 * switchoverReady: false with no standby peer, and EVO also emits it on CHASSIS/LINECARD/FABRIC.
 */
export function switchoverNotReadyModules(
  modules: readonly DeviceModuleSummary[] | null | undefined,
): DeviceModuleSummary[] {
  if (!modules || !hasRedundantController(modules)) return []
  return modules.filter(
    (m) =>
      m.switchoverReady === false &&
      (Boolean(m.redundantRole?.trim()) || m.type?.trim().toUpperCase() === 'CONTROLLER_CARD'),
  )
}

/** Count non-stale module HA faults (equipment mismatch or redundant-controller switchover not ready). */
export function deviceHaFaultCount(hardware: DeviceHardwareSummary | null | undefined): number {
  if (!hardware || hardware.stale) return 0
  const mods = hardware.modules
  if (mods && mods.length > 0) {
    const notReadySet = new Set(switchoverNotReadyModules(mods))
    let count = 0
    for (const m of mods) {
      if (m.equipmentMismatch === true || notReadySet.has(m)) count++
    }
    return count
  }
  if (typeof hardware.haFaultCount === 'number' && Number.isFinite(hardware.haFaultCount) && hardware.haFaultCount >= 0) {
    return hardware.haFaultCount
  }
  return typeof hardware.equipmentMismatchCount === 'number' &&
    Number.isFinite(hardware.equipmentMismatchCount) &&
    hardware.equipmentMismatchCount > 0
    ? hardware.equipmentMismatchCount
    : 0
}

/** Total active hardware fault & thermal alarm count on one device (0 when stale or healthy). */
export function deviceHardwareFaultCount(hardware: DeviceHardwareSummary | null | undefined): number {
  if (!hardware || hardware.stale) return 0
  return hardware.psuFaultCount + hardware.fanFaultCount + hardware.tempAlarmCount + deviceHaFaultCount(hardware)
}

/** True when non-stale QoS telemetry reports any PFC watchdog storm detection. */
export function hasQosPfcWatchdog(qos: DeviceQoSSummary | null | undefined): boolean {
  if (!qos || qos.stale) return false
  if (typeof qos.pfcWatchdogDetectedCount === 'number' && qos.pfcWatchdogDetectedCount > 0) return true
  return (qos.pfc ?? []).some((p) => typeof p.watchdogDetected === 'number' && p.watchdogDetected > 0)
}

/** Active non-stale QoS drop rate (pps) or null when idle/unknown/stale. */
export function activeQosDropPps(qos: DeviceQoSSummary | null | undefined): number | null {
  if (!qos || qos.stale) return null
  if (typeof qos.totalDroppedPps === 'number' && Number.isFinite(qos.totalDroppedPps) && qos.totalDroppedPps > 0) {
    return qos.totalDroppedPps
  }
  let sum = 0
  for (const q of qos.queues ?? []) {
    if (typeof q.droppedPps === 'number' && Number.isFinite(q.droppedPps) && q.droppedPps > 0) {
      sum += q.droppedPps
    }
  }
  return sum > 0 ? sum : null
}

/** True when non-stale pipeline telemetry reports active ASIC/NPU hardware errors. */
export function hasPipelineHardwareErrors(pipeline: DevicePipelineSummary | null | undefined): boolean {
  if (!pipeline || pipeline.stale) return false
  if (pipeline.hasHardwareErrors === true) return true
  if (typeof pipeline.totalErrorRate === 'number' && Number.isFinite(pipeline.totalErrorRate) && pipeline.totalErrorRate > 0) {
    return true
  }
  return (pipeline.components ?? []).some((c) =>
    (c.errors ?? []).some(
      (e) =>
        (typeof e.count === 'number' && Number.isFinite(e.count) && e.count > 0) ||
        (typeof e.ratePerSec === 'number' && Number.isFinite(e.ratePerSec) && e.ratePerSec > 0),
    ),
  )
}

function finitePositiveCount(v: number | null | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** Non-stale non-UP VXLAN tunnel operState (trimmed upper-case), or null when UP/empty/stale. */
export function vxlanOperDownState(vxlan: DeviceVxlanSummary | null | undefined): string | null {
  if (!vxlan || vxlan.stale) return null
  const state = vxlan.operState?.trim().toUpperCase()
  return state && state !== 'UP' ? state : null
}

function fabricCritFaultCount(info: DeviceLiveInfo | null | undefined): number {
  if (!info) return 0
  let count = 0
  if (vxlanOperDownState(info.vxlan) !== null) count++
  if (info.vxlan && !info.vxlan.stale && finitePositiveCount(info.vxlan.vniDownCount) > 0) count++
  if (info.evpn && !info.evpn.stale && finitePositiveCount(info.evpn.esiDownCount) > 0) count++
  return count
}

/** True when non-stale EVPN or VXLAN telemetry reports a critical overlay/tunnel fault. */
export function hasFabricCritFault(info: DeviceLiveInfo | null | undefined): boolean {
  return fabricCritFaultCount(info) > 0
}

/** True when non-stale BGP, EVPN, or VXLAN telemetry reports any active fault (critical or warning). */
export function hasFabricFault(info: DeviceLiveInfo | null | undefined): boolean {
  if (!info) return false
  if (fabricCritFaultCount(info) > 0) return true
  return Boolean(info.bgp && !info.bgp.stale && finitePositiveCount(info.bgp.down) > 0)
}

/** Count critical non-stale data-plane, forwarding, and EVPN/VXLAN overlay faults on one device. */
export function deviceDataPlaneFaultCount(info: DeviceLiveInfo | null | undefined): number {
  if (!info) return 0
  let count = 0
  if (hasQosPfcWatchdog(info.qos)) count++
  if (hasPipelineHardwareErrors(info.pipeline)) count++
  if (info.pipeline && !info.pipeline.stale) {
    const util = finitePct(info.pipeline.maxResourceUtilizationPct)
    if (util !== null && Math.round(util * 10) / 10 >= PIPELINE_UTIL_CRIT_PCT) count++
  }
  if (info.forwarding && !info.forwarding.stale) {
    if (info.forwarding.allSynced === false) count++
  }
  count += fabricCritFaultCount(info)
  return count
}

/** Chassis alarm type IDs excluded from critical-alarm counts (noisy non-service-impacting Cisco XR alarms). */
const NON_CRITICAL_ALARM_TYPE_IDS = new Set([
  'FPD_NEED_UPGRADE_ALARM',
  'SMART_LIC_COMM_FAIL',
])

function isNonCriticalDeviceAlarm(alarm: Pick<DeviceAlarmSummary, 'typeId' | 'text'>): boolean {
  const typeId = alarm.typeId?.trim().toUpperCase()
  if (typeId && NON_CRITICAL_ALARM_TYPE_IDS.has(typeId)) return true
  const text = alarm.text?.trim().toUpperCase()
  return Boolean(text && NON_CRITICAL_ALARM_TYPE_IDS.has(text))
}

/** True when an active (non-stale) chassis alarm counts as critical (CRITICAL/MAJOR, excluding noisy non-critical types). */
export function isCriticalDeviceAlarm(
  alarm: Pick<DeviceAlarmSummary, 'severity' | 'typeId' | 'text' | 'stale'>,
): boolean {
  return (
    !alarm.stale &&
    !isNonCriticalDeviceAlarm(alarm) &&
    (alarm.severity === 'CRITICAL' || alarm.severity === 'MAJOR')
  )
}

/** Total 3D-visible faults on one device: hardware/HA faults, CRITICAL/MAJOR alarms, and critical data-plane faults. */
export function device3dFaultCount(info: DeviceLiveInfo | null | undefined): number {
  if (!info) return 0
  let count = deviceHardwareFaultCount(info.hardware) + deviceDataPlaneFaultCount(info)
  for (const a of info.alarms ?? []) {
    if (isCriticalDeviceAlarm(a)) count++
  }
  return count
}

function isNtpUnsynced(ntp: DeviceNtpSummary | null | undefined): boolean {
  return Boolean(ntp && !ntp.stale && ntp.enabled !== false && ntp.synchronized === false)
}

function finitePct(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** Aggregate active chassis alarms and NTP unsynced count across a rack's devices. */
export function rackDeviceHealthRollup(
  devices: readonly { name: string }[],
  deviceTelemetry: SiteDevicesTelemetry | null | undefined,
): RackDeviceHealthRollup {
  let alarmCount = 0
  let critAlarmCount = 0
  let ntpUnsyncedCount = 0
  let dataPlaneFaultCount = 0

  for (const dev of devices) {
    const info = deviceTelemetry?.devices[dev.name]
    if (!info) continue
    for (const a of info.alarms ?? []) {
      if (a.stale) continue
      alarmCount++
      if (isCriticalDeviceAlarm(a)) critAlarmCount++
    }
    if (isNtpUnsynced(info.ntp)) ntpUnsyncedCount++
    dataPlaneFaultCount += deviceDataPlaneFaultCount(info)
  }

  return {
    alarmCount,
    critAlarmCount,
    ntpUnsyncedCount,
    ...(dataPlaneFaultCount > 0 ? { dataPlaneFaultCount } : {}),
  }
}

/** Compact signed clock-skew readout (e.g. "+6m 46s", "+45.2s", "-0.9s"). */
export function formatClockSkew(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null
  const abs = Math.abs(seconds)
  const sign = seconds >= 0 ? '+' : '-'
  if (abs >= 120) {
    const totalSec = Math.round(abs)
    return `${sign}${Math.floor(totalSec / 60)}m ${totalSec % 60}s`
  }
  const rounded = Math.round(abs * 10) / 10
  if (rounded === 0) return '0.0s'
  if (rounded >= 120) return `${sign}2m 0s`
  return `${sign}${rounded.toFixed(1)}s`
}

/** Compact NTP clock offset (e.g. "36 µs", "-0.4 ms", "1.25 s"). */
export function formatNtpOffset(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null
  const abs = Math.abs(seconds)
  const sign = seconds < 0 ? '-' : ''
  if (abs < 0.0001) {
    const us = Math.round(abs * 1_000_000)
    return us === 0 ? '0 µs' : `${sign}${us} µs`
  }
  if (abs < 0.9995) {
    const rounded = Math.round(abs * 10_000) / 10
    return rounded >= 100 ? `${sign}${Math.round(rounded)} ms` : `${sign}${rounded.toFixed(1)} ms`
  }
  return `${sign}${(Math.round(abs * 100) / 100).toFixed(2)} s`
}

/** Compact binary byte count using base-1024 IEC units (e.g. "3.8 GiB", "512 MiB", "64 KiB"). */
export function formatBytesCompact(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < BYTE_UNITS.length - 1) {
    val /= 1024
    idx++
  }
  if (idx === 0) return `${Math.round(val)} B`
  let rounded = Math.round(val * 10) / 10
  if (rounded >= 1024 && idx < BYTE_UNITS.length - 1) {
    rounded = Math.round((val / 1024) * 10) / 10
    idx++
  }
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
  return `${formatted} ${BYTE_UNITS[idx]}`
}

function validTempLimit(v: number | null | undefined, mustBePositive: boolean): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < -40 || v > 150) return null
  if (mustBePositive && v <= 0) return null
  return v
}

const EMPTY_TEMP_THRESHOLDS: SanitizedTempThresholds = {
  lowAlarmC: null,
  lowWarnC: null,
  highWarnC: null,
  highAlarmC: null,
  highShutdownC: null,
}

/** Validate and normalize device-reported °C limits, dropping zero sentinels and inverted windows. */
export function sanitizeTempSensorThresholds(s: DeviceTempSensorSummary): SanitizedTempThresholds {
  const lowAlarmC = validTempLimit(s.lowAlarmC, false)
  const lowWarnC = validTempLimit(s.lowWarnC, false)
  const highWarnC = validTempLimit(s.highWarnC, true)
  const highAlarmC = validTempLimit(s.highAlarmC, true) ?? validTempLimit(s.alarmThresholdC, true)

  if (lowAlarmC !== null && lowWarnC !== null && lowAlarmC >= lowWarnC) return { ...EMPTY_TEMP_THRESHOLDS }
  if (highWarnC !== null && highAlarmC !== null && highWarnC >= highAlarmC) return { ...EMPTY_TEMP_THRESHOLDS }

  const lowBound = lowWarnC ?? lowAlarmC
  const highBound = highWarnC ?? highAlarmC
  if (lowBound !== null && highBound !== null && lowBound >= highBound) return { ...EMPTY_TEMP_THRESHOLDS }
  if (lowAlarmC !== null && highAlarmC !== null && lowAlarmC >= highAlarmC) return { ...EMPTY_TEMP_THRESHOLDS }

  let highShutdownC = validTempLimit(s.highShutdownC, true)
  if (
    highShutdownC !== null &&
    ((highAlarmC !== null && highShutdownC <= highAlarmC) ||
      (highWarnC !== null && highShutdownC <= highWarnC) ||
      (lowBound !== null && highShutdownC <= lowBound))
  ) {
    highShutdownC = null
  }

  return { lowAlarmC, lowWarnC, highWarnC, highAlarmC, highShutdownC }
}

/** Evaluate per-sensor severity against hardware alarm status and validated thresholds. */
export function tempSensorSeverity(s: DeviceTempSensorSummary): ThresholdSeverity {
  if (s.alarm === true) return 'crit'
  if (!Number.isFinite(s.instantC)) return 'ok'
  const t = sanitizeTempSensorThresholds(s)
  if ((t.highAlarmC !== null && s.instantC >= t.highAlarmC) || (t.lowAlarmC !== null && s.instantC <= t.lowAlarmC)) {
    return 'crit'
  }
  if ((t.highWarnC !== null && s.instantC >= t.highWarnC) || (t.lowWarnC !== null && s.instantC <= t.lowWarnC)) {
    return 'warn'
  }
  return 'ok'
}

/** Smallest distance (°C) from instantC to nearest valid warn/alarm limit (negative when breached; null when unthresholded). */
export function tempSensorHeadroomC(s: DeviceTempSensorSummary): number | null {
  if (!Number.isFinite(s.instantC)) return null
  const t = sanitizeTempSensorThresholds(s)
  let minMargin = Infinity
  if (t.highWarnC !== null) minMargin = Math.min(minMargin, t.highWarnC - s.instantC)
  if (t.highAlarmC !== null) minMargin = Math.min(minMargin, t.highAlarmC - s.instantC)
  if (t.lowWarnC !== null) minMargin = Math.min(minMargin, s.instantC - t.lowWarnC)
  if (t.lowAlarmC !== null) minMargin = Math.min(minMargin, s.instantC - t.lowAlarmC)
  return Number.isFinite(minMargin) ? Math.round(minMargin * 100) / 100 : null
}

const TEMP_SEVERITY_RANK: Record<ThresholdSeverity, number> = { crit: 0, warn: 1, ok: 2 }

/** Order sensors by severity -> thresholded smallest headroom first -> unthresholded hottest first. */
export function rankTempSensors(sensors: readonly DeviceTempSensorSummary[]): DeviceTempSensorSummary[] {
  return [...sensors].sort((a, b) => {
    const sevDiff = TEMP_SEVERITY_RANK[tempSensorSeverity(a)] - TEMP_SEVERITY_RANK[tempSensorSeverity(b)]
    if (sevDiff !== 0) return sevDiff
    const ha = tempSensorHeadroomC(a)
    const hb = tempSensorHeadroomC(b)
    if (ha !== null && hb !== null) {
      if (ha !== hb) return ha - hb
      return a.name.localeCompare(b.name)
    }
    if (ha !== null || hb !== null) {
      return ha !== null ? -1 : 1
    }
    const ta = Number.isFinite(a.instantC) ? a.instantC : -Infinity
    const tb = Number.isFinite(b.instantC) ? b.instantC : -Infinity
    if (ta !== tb) return tb - ta
    return a.name.localeCompare(b.name)
  })
}

function pluralCount(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`
}

/**
 * Summarize one device's actionable live health faults into a consolidated alarm card
 * for the global map. Excludes MINOR-only chassis alarms, EOS 4.28 null memory, and
 * Junos config-only NTP (synchronized === null).
 */
export function buildDeviceHealthAlarm(
  device: string,
  site: string,
  info: DeviceLiveInfo,
): DeviceHealthAlarm | null {
  let criticalAlarmCount = 0
  let majorAlarmCount = 0
  let minorAlarmCount = 0
  const critReasons: string[] = []
  const warnReasons: string[] = []

  for (const a of info.alarms ?? []) {
    if (a.stale) continue
    if (a.severity === 'CRITICAL' && !isNonCriticalDeviceAlarm(a)) criticalAlarmCount++
    else if (a.severity === 'MAJOR' || a.severity === 'CRITICAL') majorAlarmCount++
    else if (a.severity === 'MINOR') minorAlarmCount++
  }
  if (criticalAlarmCount > 0) critReasons.push(pluralCount(criticalAlarmCount, 'CRITICAL alarm'))
  if (majorAlarmCount > 0) warnReasons.push(pluralCount(majorAlarmCount, 'MAJOR alarm'))

  const hw = info.hardware
  let tempGauges: TempAlarmGauge[] | undefined
  if (hw && !hw.stale) {
    if (hw.psuFaultCount > 0) critReasons.push(pluralCount(hw.psuFaultCount, 'PSU fault'))
    if (hw.fanFaultCount > 0) critReasons.push(pluralCount(hw.fanFaultCount, 'fan fault'))
    if (hw.tempAlarmCount > 0) critReasons.push(pluralCount(hw.tempAlarmCount, 'temp alarm'))

    const rankedSensors = rankTempSensors(hw.tempSensors ?? [])
    let critSensorCount = 0
    let warnSensorCount = 0
    const gauges: TempAlarmGauge[] = []
    for (const s of rankedSensors) {
      const sev = tempSensorSeverity(s)
      if (sev === 'crit') critSensorCount++
      else if (sev === 'warn') warnSensorCount++
      else continue
      const t = sanitizeTempSensorThresholds(s)
      if (t.lowAlarmC === null && t.lowWarnC === null && t.highWarnC === null && t.highAlarmC === null) continue
      if (gauges.length < 3) {
        const desc = s.description?.trim()
        gauges.push({
          label: s.name,
          ...(desc ? { description: desc } : {}),
          tempC: s.instantC,
          severity: sev,
          lowAlarmC: t.lowAlarmC,
          lowWarnC: t.lowWarnC,
          highWarnC: t.highWarnC,
          highAlarmC: t.highAlarmC,
          ...(t.highShutdownC !== null ? { highShutdownC: t.highShutdownC } : {}),
        })
      }
    }
    if (hw.tempAlarmCount === 0 && critSensorCount > 0) {
      critReasons.push(pluralCount(critSensorCount, 'temp alarm'))
    }
    if (warnSensorCount > 0) {
      warnReasons.push(pluralCount(warnSensorCount, 'temp warning'))
    }
    if (gauges.length > 0) tempGauges = gauges

    const mods = hw.modules ?? []
    const mismatchCount =
      mods.length > 0
        ? mods.filter((m) => m.equipmentMismatch === true).length
        : typeof hw.equipmentMismatchCount === 'number' &&
            Number.isFinite(hw.equipmentMismatchCount) &&
            hw.equipmentMismatchCount > 0
          ? hw.equipmentMismatchCount
          : 0
    if (mismatchCount > 0) {
      critReasons.push(mismatchCount === 1 ? 'Equipment mismatch' : `${mismatchCount} equipment mismatches`)
    }
    const notReadyCount = switchoverNotReadyModules(mods).length
    if (notReadyCount > 0) {
      warnReasons.push(
        notReadyCount === 1 ? 'HA switchover not ready' : `${notReadyCount} modules not switchover-ready`,
      )
    }
  }

  const res = info.resources
  if (res && !res.stale) {
    const cpu = finitePct(res.cpuTotalPct)
    if (cpu !== null) {
      const cpuRounded = Math.round(cpu * 10) / 10
      if (cpuRounded >= CPU_CRIT_PCT) critReasons.push(`High CPU (${cpuRounded}%)`)
      else if (cpuRounded >= CPU_WARN_PCT) warnReasons.push(`Elevated CPU (${cpuRounded}%)`)
    }
    // EOS 4.28 exports reservedBytes without usedBytes/utilizationPct; never fall back to 0% or reservedBytes.
    const mem = finitePct(res.memory?.utilizationPct)
    if (mem !== null) {
      const memRounded = Math.round(mem * 10) / 10
      if (memRounded >= MEM_CRIT_PCT) critReasons.push(`High memory (${memRounded}%)`)
      else if (memRounded >= MEM_WARN_PCT) warnReasons.push(`Elevated memory (${memRounded}%)`)
    }
  }

  if (isNtpUnsynced(info.ntp) && info.ntp) {
    warnReasons.push(`NTP unsynchronized (${info.ntp.serversReachable}/${info.ntp.serversTotal} reachable)`)
  }

  const skew = !info.stale ? info.facts?.clockSkewSeconds : null
  if (typeof skew === 'number' && Number.isFinite(skew) && Math.abs(skew) >= CLOCK_SKEW_MAP_SECONDS) {
    const label = formatClockSkew(skew)
    if (label) warnReasons.push(`Clock skew ${label}`)
  }

  // QoS, Pipeline, Forwarding (actionable-only; stale or null counts never false-alarm)
  if (hasQosPfcWatchdog(info.qos)) {
    critReasons.push('PFC watchdog detected')
  }
  const dropPps = activeQosDropPps(info.qos)
  if (dropPps !== null) {
    const formatted =
      dropPps >= 100
        ? String(Math.round(dropPps))
        : dropPps < 0.1
          ? '<0.1'
          : (Math.round(dropPps * 10) / 10).toString()
    warnReasons.push(`QoS drops (${formatted} pps)`)
  }

  if (hasPipelineHardwareErrors(info.pipeline)) {
    critReasons.push('ASIC/NPU hardware errors')
  }
  if (info.pipeline && !info.pipeline.stale) {
    const pipeUtil = finitePct(info.pipeline.maxResourceUtilizationPct)
    if (pipeUtil !== null) {
      const rounded = Math.round(pipeUtil * 10) / 10
      if (rounded >= PIPELINE_UTIL_CRIT_PCT) critReasons.push(`High ASIC table util (${rounded}%)`)
      else if (rounded >= PIPELINE_UTIL_WARN_PCT) warnReasons.push(`Elevated ASIC table util (${rounded}%)`)
    }
  }

  const fwd = info.forwarding
  if (fwd && !fwd.stale) {
    if (fwd.allSynced === false) critReasons.push('FIB/AFT out of sync')
    if (typeof fwd.fibAnomalies === 'number' && Number.isFinite(fwd.fibAnomalies) && fwd.fibAnomalies > 0) {
      warnReasons.push(pluralCount(fwd.fibAnomalies, 'FIB anomaly', 'FIB anomalies'))
    }
  }

  // Fabric underlay/overlay (BGP, EVPN, VXLAN): stale summaries never false-alarm
  const vxlan = info.vxlan
  if (vxlan && !vxlan.stale) {
    const downState = vxlanOperDownState(vxlan)
    if (downState !== null) {
      const ifaceLabel = vxlan.interface?.trim() || 'VXLAN'
      critReasons.push(`${ifaceLabel} ${downState}`)
    }
    const vniDown = finitePositiveCount(vxlan.vniDownCount)
    if (vniDown > 0) critReasons.push(pluralCount(vniDown, 'VXLAN VNI down', 'VXLAN VNIs down'))
  }
  const evpn = info.evpn
  if (evpn && !evpn.stale) {
    const esiDown = finitePositiveCount(evpn.esiDownCount)
    if (esiDown > 0) critReasons.push(pluralCount(esiDown, 'EVPN ESI down', 'EVPN ESIs down'))
  }
  const bgp = info.bgp
  if (bgp && !bgp.stale) {
    const bgpDown = finitePositiveCount(bgp.down)
    if (bgpDown > 0) warnReasons.push(pluralCount(bgpDown, 'BGP session down', 'BGP sessions down'))
  }

  const reasons = [...critReasons, ...warnReasons]
  if (reasons.length === 0) return null

  return {
    device,
    site,
    severity: critReasons.length > 0 ? 'crit' : 'warn',
    criticalAlarmCount,
    majorAlarmCount,
    minorAlarmCount,
    reasons,
    ...(tempGauges ? { tempGauges } : {}),
  }
}

export interface RackHardwareRollup {
  totalPowerW: number
  livePowerDeviceCount: number
  maxTempC: number | null
  faultCount: number
  faultReasons: string[]
}

/** Aggregate live power (with rated fallback), peak temperature, and hardware faults across a rack's devices. */
export function rackHardwareRollup(
  devices: readonly { name: string; specs?: { powerDrawW?: number } | null }[],
  deviceTelemetry: SiteDevicesTelemetry | null | undefined,
): RackHardwareRollup {
  let totalPowerW = 0
  let livePowerDeviceCount = 0
  let maxTempC: number | null = null
  let faultCount = 0
  const faultReasons: string[] = []

  for (const dev of devices) {
    const hw = deviceTelemetry?.devices[dev.name]?.hardware
    const eff = deviceEffectivePowerW(hw, dev.specs?.powerDrawW)
    if (eff.watts !== null) {
      totalPowerW += eff.watts
      if (eff.source === 'live') livePowerDeviceCount++
    }
    if (hw && !hw.stale) {
      if (typeof hw.maxTempC === 'number' && Number.isFinite(hw.maxTempC)) {
        maxTempC = maxTempC === null ? hw.maxTempC : Math.max(maxTempC, hw.maxTempC)
      }
      if (hw.psuFaultCount > 0) {
        faultCount += hw.psuFaultCount
        faultReasons.push(`${dev.name}: ${hw.psuFaultCount} PSU fault`)
      }
      if (hw.fanFaultCount > 0) {
        faultCount += hw.fanFaultCount
        faultReasons.push(`${dev.name}: ${hw.fanFaultCount} fan fault`)
      }
      if (hw.tempAlarmCount > 0) {
        faultCount += hw.tempAlarmCount
        faultReasons.push(`${dev.name}: ${hw.tempAlarmCount} temp alarm`)
      }
    }
  }

  return { totalPowerW, livePowerDeviceCount, maxTempC, faultCount, faultReasons }
}

/** Absolute thermal ramp for 3D chassis/rack temperature heatmaps (°C). */
export function thermalColor(tempC: number | null | undefined): string {
  if (typeof tempC !== 'number' || !Number.isFinite(tempC)) return '#cbd5e1'
  if (tempC < 30) return '#3b82f6' // cool blue
  if (tempC < 45) return '#22c55e' // nominal green
  if (tempC < 60) return '#eab308' // warm amber
  if (tempC < 75) return '#f97316' // hot orange
  return '#dc2626' // critical red
}
