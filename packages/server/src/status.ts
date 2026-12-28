import {
  classifyOverallStatus,
  computeDeviceDrift,
  hasPipelineHardwareErrors,
  hasQosPfcWatchdog,
  inferPromMetricDomain,
  type ActiveStreamIssue,
  type BfdPortSummary,
  type BgpMetricsRollup,
  type CollectorEventEntry,
  type DeviceAlarmSummary,
  type DeviceBgpSummary,
  type DeviceEvpnSummary,
  type DeviceForwardingSummary,
  type DeviceHardwareSummary,
  type DeviceMetricsRollups,
  type DeviceNtpSummary,
  type DevicePipelineSummary,
  type DeviceQoSSummary,
  type DeviceResourcesSummary,
  type DeviceStatusRow,
  type DeviceVxlanSummary,
  type DomainStreamSummary,
  type EvpnMetricsRollup,
  type ForwardingMetricsRollup,
  type HardwareMetricsRollup,
  type InterfaceMetricsRollup,
  type IsisMetricsRollup,
  type LldpMetricsRollup,
  type NetstatexCollectorPerf,
  type NonGnmiSourceStatus,
  type NtpMetricsRollup,
  type OpticsMetricsRollup,
  type OspfMetricsRollup,
  type PipelineMetricsRollup,
  type PlatformTelemetrySummary,
  type PromMetricFamilyCount,
  type QoSMetricsRollup,
  type ReconciliationSummary,
  type ResourcesMetricsRollup,
  type SemanticMetricEntry,
  type ServerRuntimeStatus,
  type SotStatusSummary,
  type StatusSummaryResponse,
  type SystemStatusResponse,
  type VxlanMetricsRollup,
  type AlarmsMetricsRollup,
  type BfdMetricsRollup,
} from '@net3d/shared'
import type { RawBgpNeighborDTO, RawBgpPeerGroupDTO } from './bgp'
import type {
  BgpDeviceSummary,
  CollectorDeviceRecord,
  CollectorHealthSnapshot,
  CollectorMetricDescriptor,
  CollectorProtocolCounts,
} from './netstatex'
import { redactIpAddresses, type ParsedNetstatexPromMetrics } from './netstatex-metrics'

export interface SotDeviceIdentity {
  site: string
  serial: string | null
  model: string | null
  partNumber?: string | null
}

export interface BuildStatusSummaryInput {
  nowMs: number
  collectorConfigured: boolean
  collectorHealth: CollectorHealthSnapshot | null
  sot: SotStatusSummary
  prometheus: { configured: boolean; powerTelemetryAvailable: boolean }
}

export function buildStatusSummary(input: BuildStatusSummaryInput): StatusSummaryResponse {
  const reachable = input.collectorConfigured && input.collectorHealth !== null
  const devicesTotal = input.collectorHealth?.devicesTotal ?? 0
  const devicesLive = input.collectorHealth?.devicesLive ?? 0
  const devicesStale = input.collectorHealth?.devicesStale ?? 0
  const devicesUnknown = input.collectorHealth?.devicesUnknown ?? 0

  return {
    overall: classifyOverallStatus({
      collectorConfigured: input.collectorConfigured,
      collectorReachable: reachable,
      devicesTotal,
      devicesStale,
      devicesUnknown,
      sotReachable: input.sot.reachable,
    }),
    checkedAt: new Date(input.nowMs).toISOString(),
    collector: {
      configured: input.collectorConfigured,
      reachable,
      version: input.collectorHealth?.version ?? null,
      devicesTotal,
      devicesLive,
      devicesStale,
      devicesUnknown,
      healthLatencyMs: input.collectorHealth?.latencyMs ?? null,
    },
    sot: input.sot,
    prometheus: input.prometheus,
  }
}

export interface AssembleStatusInput {
  nowMs: number
  collectorConfigured: boolean
  collectorHealth: CollectorHealthSnapshot | null
  collectorPerf: NetstatexCollectorPerf
  parsedProm?: ParsedNetstatexPromMetrics | null
  statsSource?: 'stats' | 'metrics' | null
  activeErrorDevices?: Record<string, number>
  sot: SotStatusSummary
  prometheus: {
    configured: boolean
    powerTelemetryAvailable: boolean
    devices: number | null
  }
  server: ServerRuntimeStatus
  sotDevices: ReadonlyMap<string, SotDeviceIdentity>
  collectorDevices: readonly CollectorDeviceRecord[] | null
  bgpRaw?: { neighbors: RawBgpNeighborDTO[]; peerGroups: RawBgpPeerGroupDTO[] } | null
  bgpSummary?: BgpDeviceSummary[] | null
  bgpScrubActiveCount?: number
  bfdByDevice?: Record<string, Record<string, BfdPortSummary>> | null
  hardwareByDevice?: Record<string, DeviceHardwareSummary> | null
  resourcesByDevice?: Record<string, DeviceResourcesSummary> | null
  alarmsByDevice?: Record<string, DeviceAlarmSummary[]> | null
  ntpByDevice?: Record<string, DeviceNtpSummary> | null
  qosByDevice?: Record<string, DeviceQoSSummary> | null
  pipelineByDevice?: Record<string, DevicePipelineSummary> | null
  forwardingByDevice?: Record<string, DeviceForwardingSummary> | null
  bgpByDevice?: Record<string, DeviceBgpSummary> | null
  evpnByDevice?: Record<string, DeviceEvpnSummary> | null
  vxlanByDevice?: Record<string, DeviceVxlanSummary> | null
  protocolCounts?: CollectorProtocolCounts | null
  recentEvents?: CollectorEventEntry[]
  metricsCatalog?: CollectorMetricDescriptor[]
}

function sumDomainSeries(familySeriesCounts: Record<string, number> | undefined, domain: string): number {
  if (!familySeriesCounts) return 0
  let sum = 0
  for (const [name, count] of Object.entries(familySeriesCounts)) {
    if (inferPromMetricDomain(name) === domain) sum += count
  }
  return sum
}

function matchSemanticMetricSeries(
  metricName: string,
  familySeriesCounts: Record<string, number> | undefined,
): number | null {
  if (!familySeriesCounts) return null
  const normalized = metricName.replace(/\./g, '_')
  const exact = familySeriesCounts[`network_${normalized}`]
  if (exact !== undefined) return exact
  const prefix = `network_${normalized}_`
  let sum = 0
  let matched = false
  for (const [fam, count] of Object.entries(familySeriesCounts)) {
    if (fam.startsWith(prefix)) {
      sum += count
      matched = true
    }
  }
  if (matched) return sum
  const domain = metricName.split('.')[0] ?? ''
  const domainSum = domain ? sumDomainSeries(familySeriesCounts, domain) : 0
  return domainSum > 0 ? domainSum : null
}

function deviceOverallState(rec: CollectorDeviceRecord): 'live' | 'stale' | 'unknown' {
  const doms = Object.values(rec.domains ?? {})
  if (doms.length === 0) return rec.stale ? 'stale' : 'live'
  if (
    doms.some((d) => {
      const st = d.state.toUpperCase()
      return st === 'STALE' || st === 'ERROR' || Boolean(d.lastError)
    })
  ) {
    return 'stale'
  }
  if (doms.some((d) => d.state.toUpperCase() === 'LIVE')) return 'live'
  return 'unknown'
}

export function assembleSystemStatus(input: AssembleStatusInput): SystemStatusResponse {
  const {
    nowMs,
    collectorConfigured,
    collectorHealth,
    collectorPerf,
    parsedProm = null,
    activeErrorDevices = {},
    sot,
    prometheus,
    server,
    sotDevices,
    collectorDevices,
    bgpRaw = null,
    bgpSummary = null,
    bgpScrubActiveCount = 0,
    bfdByDevice = null,
    hardwareByDevice = null,
    resourcesByDevice = null,
    alarmsByDevice = null,
    ntpByDevice = null,
    qosByDevice = null,
    pipelineByDevice = null,
    forwardingByDevice = null,
    bgpByDevice = null,
    evpnByDevice = null,
    vxlanByDevice = null,
    protocolCounts = null,
    recentEvents = [],
    metricsCatalog = [],
  } = input

  const statsSource: 'stats' | 'metrics' | null =
    input.statsSource !== undefined
      ? parsedProm
        ? input.statsSource
        : null
      : parsedProm
        ? parsedProm.entityCounts !== undefined
          ? 'stats'
          : 'metrics'
        : null
  const entityCounts = statsSource === 'stats' ? (parsedProm?.entityCounts ?? null) : null
  const totalEntities = statsSource === 'stats' ? (parsedProm?.totalEntities ?? null) : null
  const famCounts = parsedProm?.familySeriesCounts
  const devList = collectorDevices ?? []
  const reachable = collectorConfigured && (collectorHealth !== null || collectorDevices !== null)

  // Compute device health counts from health endpoint, falling back to collectorDevices when needed
  let devicesTotal = collectorHealth?.devicesTotal ?? devList.length
  let devicesLive = collectorHealth?.devicesLive ?? 0
  let devicesStale = collectorHealth?.devicesStale ?? 0
  let devicesUnknown = collectorHealth?.devicesUnknown ?? 0
  if (!collectorHealth && devList.length > 0) {
    for (const d of devList) {
      const st = deviceOverallState(d)
      if (st === 'live') devicesLive++
      else if (st === 'stale') devicesStale++
      else devicesUnknown++
    }
  }

  // Domain & platform summaries + active stream issues
  const domainAcc = new Map<string, DomainStreamSummary>()
  const platformAcc = new Map<string, { total: number; live: number; stale: number; domains: Set<string> }>()
  const activeIssues: ActiveStreamIssue[] = []
  const observedDomains = new Set<string>()

  for (const d of devList) {
    const site = sotDevices.get(d.name)?.site ?? null
    const st = deviceOverallState(d)
    const platKey = d.platform ?? 'unknown'
    let p = platformAcc.get(platKey)
    if (!p) {
      p = { total: 0, live: 0, stale: 0, domains: new Set() }
      platformAcc.set(platKey, p)
    }
    p.total++
    if (st === 'live') p.live++
    else if (st === 'stale') p.stale++

    for (const [domName, domStatus] of Object.entries(d.domains ?? {})) {
      observedDomains.add(domName)
      p.domains.add(domName)
      let acc = domainAcc.get(domName)
      if (!acc) {
        acc = { domain: domName, devicesTotal: 0, live: 0, stale: 0, unknown: 0, errorCount: 0 }
        domainAcc.set(domName, acc)
      }
      acc.devicesTotal++
      const upper = domStatus.state.toUpperCase()
      const cleanErr = domStatus.lastError ? redactIpAddresses(domStatus.lastError) : null
      if (upper === 'LIVE' && !cleanErr) {
        acc.live++
      } else if (upper === 'STALE' || upper === 'ERROR' || cleanErr) {
        acc.stale++
        if (cleanErr) acc.errorCount++
        activeIssues.push({
          device: d.name,
          site,
          domain: domName,
          state: cleanErr && upper === 'LIVE' ? 'ERROR' : domStatus.state,
          lastReceive: domStatus.lastReceive,
          lastError: cleanErr,
        })
      } else {
        acc.unknown++
      }
    }
  }

  activeIssues.sort((a, b) => {
    const aErr = a.lastError ? 0 : 1
    const bErr = b.lastError ? 0 : 1
    return aErr - bErr || a.device.localeCompare(b.device) || a.domain.localeCompare(b.domain)
  })

  const domains = [...domainAcc.values()]
    .sort((a, b) => a.domain.localeCompare(b.domain))
    .map((d) => ({
      ...d,
      entityCount: statsSource === 'stats' ? (entityCounts?.[d.domain] ?? 0) : null,
    }))
  const platforms: PlatformTelemetrySummary[] = [...platformAcc.entries()]
    .map(([platform, p]) => ({
      platform,
      devicesTotal: p.total,
      live: p.live,
      stale: p.stale,
      domains: [...p.domains].sort(),
    }))
    .sort((a, b) => b.devicesTotal - a.devicesTotal || a.platform.localeCompare(b.platform))

  // Per-device BGP stats
  const bgpByDev = bgpByDevice
    ? null
    : new Map<string, { est: number; total: number; down: number; rxPfx: number | null }>()
  let bgpRollup: BgpMetricsRollup | null = null
  if (bgpRaw && (bgpRaw.neighbors.length > 0 || bgpRaw.peerGroups.length > 0)) {
    const routers = new Set<string>()
    let externalPeers = 0
    let established = 0
    let down = 0
    let prefixesReceived = 0
    let prefixesInstalled = 0
    let prefixesSent = 0
    let notificationsTotal = 0
    let nonZeroQueues = 0

    for (const pg of bgpRaw.peerGroups) {
      if (pg.device) routers.add(pg.device)
    }
    for (const n of bgpRaw.neighbors) {
      if (n.device) routers.add(n.device)
      const isExt =
        n.peer_type?.toUpperCase() === 'EXTERNAL' ||
        (n.peer_as != null && n.local_as != null && n.peer_as !== n.local_as)
      if (isExt) externalPeers++
      const isEst = n.session_state?.toUpperCase() === 'ESTABLISHED'
      if (isEst) established++
      else down++

      let peerRx = 0
      for (const afi of Object.values(n.afi_safis ?? {})) {
        if (!afi || afi.active === false) continue
        if (typeof afi.received === 'number' && Number.isFinite(afi.received)) {
          prefixesReceived += afi.received
          peerRx += afi.received
        }
        if (typeof afi.installed === 'number' && Number.isFinite(afi.installed)) {
          prefixesInstalled += afi.installed
        }
        if (typeof afi.sent === 'number' && Number.isFinite(afi.sent)) {
          prefixesSent += afi.sent
        }
      }
      if (typeof n.notifications_received === 'number' && Number.isFinite(n.notifications_received)) {
        notificationsTotal += n.notifications_received
      }
      if (typeof n.notifications_sent === 'number' && Number.isFinite(n.notifications_sent)) {
        notificationsTotal += n.notifications_sent
      }
      if ((n.queue_input ?? 0) > 0 || (n.queue_output ?? 0) > 0) {
        nonZeroQueues++
      }

      if (bgpByDev && n.device) {
        const entry = bgpByDev.get(n.device) ?? { est: 0, total: 0, down: 0, rxPfx: 0 }
        entry.total++
        if (isEst) entry.est++
        else entry.down++
        entry.rxPfx = (entry.rxPfx ?? 0) + peerRx
        bgpByDev.set(n.device, entry)
      }
    }

    bgpRollup = {
      routers: routers.size,
      totalPeers: bgpRaw.neighbors.length,
      externalPeers,
      established,
      down,
      prefixesReceived,
      prefixesInstalled,
      prefixesSent,
      scrubActiveCount: bgpScrubActiveCount,
      notificationsTotal,
      nonZeroQueues,
      promSeriesCount: sumDomainSeries(famCounts, 'bgp'),
    }
  } else if (bgpSummary && bgpSummary.length > 0) {
    let totalPeers = 0
    let externalPeers = 0
    let hasExternalPeers = true
    let established = 0
    let down = 0
    let prefixesReceived = 0
    let prefixesInstalled = 0
    let prefixesSent = 0
    let notificationsTotal = 0
    let nonZeroQueues = 0
    let hasNonZeroQueues = true

    for (const d of bgpSummary) {
      totalPeers += d.peerCount
      established += d.establishedCount
      down += d.downCount
      if (d.externalPeers != null && Number.isFinite(d.externalPeers)) externalPeers += d.externalPeers
      else hasExternalPeers = false
      if (d.nonZeroQueues != null && Number.isFinite(d.nonZeroQueues)) nonZeroQueues += d.nonZeroQueues
      else hasNonZeroQueues = false
      if (d.prefixesReceived !== null && Number.isFinite(d.prefixesReceived)) prefixesReceived += d.prefixesReceived
      if (d.prefixesInstalled !== null && Number.isFinite(d.prefixesInstalled)) prefixesInstalled += d.prefixesInstalled
      if (d.prefixesSent !== null && Number.isFinite(d.prefixesSent)) prefixesSent += d.prefixesSent
      if (d.notificationsReceived !== null && Number.isFinite(d.notificationsReceived)) notificationsTotal += d.notificationsReceived
      if (d.notificationsSent !== null && Number.isFinite(d.notificationsSent)) notificationsTotal += d.notificationsSent
      if (bgpByDev) {
        bgpByDev.set(d.device, {
          est: d.establishedCount,
          total: d.peerCount,
          down: d.downCount,
          rxPfx: d.prefixesReceived,
        })
      }
    }

    bgpRollup = {
      routers: bgpSummary.length,
      totalPeers,
      externalPeers: hasExternalPeers ? externalPeers : null,
      established,
      down,
      prefixesReceived,
      prefixesInstalled,
      prefixesSent,
      scrubActiveCount: bgpScrubActiveCount,
      notificationsTotal,
      nonZeroQueues: hasNonZeroQueues ? nonZeroQueues : null,
      promSeriesCount: sumDomainSeries(famCounts, 'bgp'),
    }
  }

  // Interfaces & Optics rollups (from streamed /metrics)
  let interfacesRollup: InterfaceMetricsRollup | null = null
  let opticsRollup: OpticsMetricsRollup | null = null
  if (parsedProm) {
    const devEntries = Object.entries(parsedProm.byDevice)
    let totalPorts = 0
    let operUp = 0
    let stalePorts = 0
    let rxBps = 0
    let txBps = 0
    let totalCapacityBps = 0
    let rxPps = 0
    let txPps = 0
    let lagTotal = 0
    let lagDegraded = 0
    let activeFcsPorts = 0
    let activeErrorPorts = 0

    let opticsDevices = 0
    let transceiversPresent = 0
    let rxLos = 0
    let txFault = 0
    let domAlarms = 0
    let domWarnings = 0
    let opticsMaxTempC: number | null = null
    let fecUncorrectablePorts = 0

    for (const [devName, r] of devEntries) {
      totalPorts += r.ifTotal
      operUp += r.ifOperUp
      stalePorts += r.ifStale
      rxBps += r.rxBps
      txBps += r.txBps
      totalCapacityBps += r.capacityBps
      rxPps += r.rxPps
      txPps += r.txPps
      lagTotal += r.lagTotal
      lagDegraded += r.lagDegraded
      activeFcsPorts += r.fcsActivePorts
      activeErrorPorts += (activeErrorDevices[devName] ?? 0) + r.fcsActivePorts

      if (r.opticsPresent > 0 || r.opticsRxLos > 0 || r.opticsTxFault > 0 || r.opticsDomAlarms > 0 || r.opticsDomWarnings > 0) {
        opticsDevices++
      }
      transceiversPresent += r.opticsPresent
      rxLos += r.opticsRxLos
      txFault += r.opticsTxFault
      domAlarms += r.opticsDomAlarms
      domWarnings += r.opticsDomWarnings
      if (r.opticsMaxTempC !== null) {
        opticsMaxTempC = opticsMaxTempC === null ? r.opticsMaxTempC : Math.max(opticsMaxTempC, r.opticsMaxTempC)
      }
      fecUncorrectablePorts += r.opticsFecUncorrectablePorts
    }

    const ifSeries = sumDomainSeries(famCounts, 'interface')
    if (totalPorts > 0 || ifSeries > 0) {
      interfacesRollup = {
        totalPorts,
        operUp,
        notUp: Math.max(0, totalPorts - operUp),
        stalePorts,
        rxBps,
        txBps,
        totalCapacityBps,
        rxPps,
        txPps,
        lagTotal,
        lagDegraded,
        activeErrorPorts,
        activeFcsPorts,
        promSeriesCount: ifSeries,
      }
    }

    const optSeries = sumDomainSeries(famCounts, 'optics')
    if (transceiversPresent > 0 || optSeries > 0) {
      opticsRollup = {
        devicesReporting: opticsDevices,
        transceiversPresent,
        rxLos,
        txFault,
        domAlarms,
        domWarnings,
        maxTempC: opticsMaxTempC,
        fecUncorrectablePorts,
        promSeriesCount: optSeries,
      }
    }
  }

  // LLDP rollup
  let lldpRollup: LldpMetricsRollup | null = null
  if (protocolCounts && (protocolCounts.lldp.available || protocolCounts.links.available)) {
    lldpRollup = {
      devicesReporting: protocolCounts.lldp.devicesReporting,
      neighborsPresent: protocolCounts.lldp.neighborsPresent,
      confirmedLinks: protocolCounts.links.confirmed,
      unconfirmedLinks: protocolCounts.links.unconfirmed,
      externalLinks: protocolCounts.links.external,
      unstableNeighbors: protocolCounts.lldp.unstableNeighbors,
      promSeriesCount: sumDomainSeries(famCounts, 'lldp'),
    }
  }

  // IS-IS & OSPF rollups
  let isisRollup: IsisMetricsRollup | null = null
  if (
    protocolCounts?.isis.available &&
    (protocolCounts.isis.adjacenciesTotal > 0 ||
      protocolCounts.isis.lsdbSourcesTotal > 0 ||
      protocolCounts.isis.lsdbNodes > 0)
  ) {
    isisRollup = {
      devicesReporting: protocolCounts.isis.devicesReporting,
      adjacenciesTotal: protocolCounts.isis.adjacenciesTotal,
      adjacenciesUp: protocolCounts.isis.adjacenciesUp,
      adjacenciesDown: protocolCounts.isis.adjacenciesDown,
      lsdbSourcesLive: protocolCounts.isis.lsdbSourcesLive,
      lsdbSourcesTotal: protocolCounts.isis.lsdbSourcesTotal,
      lsdbNodes: protocolCounts.isis.lsdbNodes,
      lsdbLinks: protocolCounts.isis.lsdbLinks,
      srNodeSids: protocolCounts.isis.srNodeSids,
      promSeriesCount: sumDomainSeries(famCounts, 'isis'),
    }
  }

  let ospfRollup: OspfMetricsRollup | null = null
  if (protocolCounts?.ospf.available && protocolCounts.ospf.adjacenciesTotal > 0) {
    ospfRollup = {
      devicesReporting: protocolCounts.ospf.devicesReporting,
      adjacenciesTotal: protocolCounts.ospf.adjacenciesTotal,
      adjacenciesUp: protocolCounts.ospf.adjacenciesUp,
      adjacenciesDown: protocolCounts.ospf.adjacenciesDown,
      promSeriesCount: sumDomainSeries(famCounts, 'ospf'),
    }
  }

  // BFD rollup
  const bfdByDevSummary = new Map<string, { up: number; total: number }>()
  let bfdRollup: BfdMetricsRollup | null = null
  if (bfdByDevice) {
    let sessionsTotal = 0
    let sessionsUp = 0
    let sessionsDown = 0
    let sessionsAdminDown = 0
    let failureTransitionsTotal = 0
    let devicesReporting = 0

    for (const [dev, ifMap] of Object.entries(bfdByDevice)) {
      const entries = Object.values(ifMap)
      if (entries.length === 0) continue
      devicesReporting++
      let devUp = 0
      for (const s of entries) {
        sessionsTotal++
        const st = (s.state ?? '').toUpperCase()
        if (st === 'UP') {
          sessionsUp++
          devUp++
        } else if (st === 'ADMIN_DOWN') {
          sessionsAdminDown++
        } else {
          sessionsDown++
        }
        if (typeof s.failureTransitions === 'number' && Number.isFinite(s.failureTransitions)) {
          failureTransitionsTotal += s.failureTransitions
        }
      }
      bfdByDevSummary.set(dev, { up: devUp, total: entries.length })
    }

    if (sessionsTotal > 0) {
      bfdRollup = {
        devicesReporting,
        sessionsTotal,
        sessionsUp,
        sessionsDown,
        sessionsAdminDown,
        failureTransitionsTotal,
        promSeriesCount: sumDomainSeries(famCounts, 'bfd'),
      }
    }
  }

  // Hardware rollup
  let hardwareRollup: HardwareMetricsRollup | null = null
  if (hardwareByDevice && Object.keys(hardwareByDevice).length > 0) {
    let totalPowerW = 0
    let maxTempC: number | null = null
    let psuFaults = 0
    let fanFaults = 0
    let tempAlarms = 0
    let psuCount = 0
    let fanCount = 0
    let tempSensorCount = 0

    for (const hw of Object.values(hardwareByDevice)) {
      if (typeof hw.totalPowerW === 'number' && Number.isFinite(hw.totalPowerW)) totalPowerW += hw.totalPowerW
      if (typeof hw.maxTempC === 'number' && Number.isFinite(hw.maxTempC)) {
        maxTempC = maxTempC === null ? hw.maxTempC : Math.max(maxTempC, hw.maxTempC)
      }
      psuFaults += hw.psuFaultCount
      fanFaults += hw.fanFaultCount
      tempAlarms += hw.tempAlarmCount
      psuCount += hw.psus.length
      fanCount += hw.fans.length
      tempSensorCount += hw.tempSensors.length
    }

    hardwareRollup = {
      devicesReporting: Object.keys(hardwareByDevice).length,
      totalPowerW,
      maxTempC,
      psuFaults,
      fanFaults,
      tempAlarms,
      psuCount,
      fanCount,
      tempSensorCount,
      promSeriesCount: sumDomainSeries(famCounts, 'hardware'),
    }
  }

  // Resources rollup
  let resourcesRollup: ResourcesMetricsRollup | null = null
  if (resourcesByDevice && Object.keys(resourcesByDevice).length > 0) {
    let cpuSum = 0
    let cpuCount = 0
    let maxCpuPct: number | null = null
    let memSum = 0
    let memCount = 0
    let maxMemoryPct: number | null = null

    for (const r of Object.values(resourcesByDevice)) {
      if (r.cpuTotalPct !== null && Number.isFinite(r.cpuTotalPct)) {
        cpuSum += r.cpuTotalPct
        cpuCount++
        maxCpuPct = maxCpuPct === null ? r.cpuTotalPct : Math.max(maxCpuPct, r.cpuTotalPct)
      }
      const memPct = r.memory?.utilizationPct
      if (memPct != null && Number.isFinite(memPct)) {
        memSum += memPct
        memCount++
        maxMemoryPct = maxMemoryPct === null ? memPct : Math.max(maxMemoryPct, memPct)
      }
    }

    resourcesRollup = {
      devicesReporting: Object.keys(resourcesByDevice).length,
      avgCpuPct: cpuCount > 0 ? Math.round((cpuSum / cpuCount) * 10) / 10 : null,
      maxCpuPct,
      avgMemoryPct: memCount > 0 ? Math.round((memSum / memCount) * 10) / 10 : null,
      maxMemoryPct,
      promSeriesCount: sumDomainSeries(famCounts, 'resources'),
    }
  }

  // Alarms rollup (only non-null when /alarms succeeded AND alarms are active/reported)
  let alarmsRollup: AlarmsMetricsRollup | null = null
  const alarmEntries = alarmsByDevice ? Object.entries(alarmsByDevice) : []
  const alarmSeries = sumDomainSeries(famCounts, 'alarms')
  if (alarmsByDevice !== null && (alarmEntries.length > 0 || observedDomains.has('alarms') || alarmSeries > 0)) {
    let activeTotal = 0
    let critical = 0
    let major = 0
    let minor = 0
    let warning = 0
    for (const [, list] of alarmEntries) {
      for (const a of list) {
        activeTotal++
        if (a.severity === 'CRITICAL') critical++
        else if (a.severity === 'MAJOR') major++
        else if (a.severity === 'MINOR') minor++
        else if (a.severity === 'WARNING') warning++
      }
    }
    alarmsRollup = {
      devicesReporting: Math.max(alarmEntries.length, domainAcc.get('alarms')?.devicesTotal ?? 0),
      activeTotal,
      critical,
      major,
      minor,
      warning,
      promSeriesCount: alarmSeries,
    }
  }

  // NTP rollup
  let ntpRollup: NtpMetricsRollup | null = null
  if (ntpByDevice && Object.keys(ntpByDevice).length > 0) {
    let synced = 0
    let unsynced = 0
    let maxOffsetMs: number | null = null
    let maxClockSkewMs: number | null = null

    for (const n of Object.values(ntpByDevice)) {
      if (n.synchronized === true) synced++
      else if (n.synchronized === false) unsynced++
      if (n.offsetSeconds !== null && Number.isFinite(n.offsetSeconds)) {
        const ms = Math.abs(n.offsetSeconds) * 1000
        maxOffsetMs = maxOffsetMs === null ? ms : Math.max(maxOffsetMs, ms)
      }
    }
    for (const d of devList) {
      const skew = d.facts?.clockSkewSeconds
      if (skew != null && Number.isFinite(skew)) {
        const ms = Math.abs(skew) * 1000
        maxClockSkewMs = maxClockSkewMs === null ? ms : Math.max(maxClockSkewMs, ms)
      }
    }

    ntpRollup = {
      devicesReporting: Object.keys(ntpByDevice).length,
      synced,
      unsynced,
      maxOffsetMs: maxOffsetMs !== null ? Math.round(maxOffsetMs * 10) / 10 : null,
      maxClockSkewMs: maxClockSkewMs !== null ? Math.round(maxClockSkewMs * 10) / 10 : null,
      promSeriesCount: sumDomainSeries(famCounts, 'ntp'),
    }
  }

  // QoS rollup
  let qosRollup: QoSMetricsRollup | null = null
  if (qosByDevice && Object.keys(qosByDevice).length > 0) {
    let queuesTotal = 0
    let queuesWithDrops = 0
    let interfacesWithDrops = 0
    let dropPpsSum = 0
    let hasDropPps = false
    let pfcWatchdogDevices = 0
    for (const q of Object.values(qosByDevice)) {
      queuesTotal += q.queuesTotal ?? q.queues.length
      queuesWithDrops += q.queuesWithDrops
      interfacesWithDrops += q.interfacesWithDrops
      if (!q.stale && q.totalDroppedPps !== null && Number.isFinite(q.totalDroppedPps)) {
        dropPpsSum += q.totalDroppedPps
        hasDropPps = true
      }
      if (hasQosPfcWatchdog(q)) pfcWatchdogDevices++
    }
    qosRollup = {
      devicesReporting: Object.keys(qosByDevice).length,
      queuesTotal,
      queuesWithDrops,
      interfacesWithDrops,
      totalDroppedPps: hasDropPps ? Math.round(dropPpsSum * 10) / 10 : null,
      pfcWatchdogDevices,
      promSeriesCount: sumDomainSeries(famCounts, 'qos'),
    }
  }

  // Pipeline rollup
  let pipelineRollup: PipelineMetricsRollup | null = null
  if (pipelineByDevice && Object.keys(pipelineByDevice).length > 0) {
    let componentsTotal = 0
    let dropRateSum = 0
    let hasDropRate = false
    let errRateSum = 0
    let hasErrRate = false
    let devicesWithErrors = 0
    let maxResourceUtilizationPct: number | null = null
    for (const p of Object.values(pipelineByDevice)) {
      componentsTotal += p.components.length
      if (!p.stale && p.totalDropRate !== null && Number.isFinite(p.totalDropRate)) {
        dropRateSum += p.totalDropRate
        hasDropRate = true
      }
      if (!p.stale && p.totalErrorRate !== null && Number.isFinite(p.totalErrorRate)) {
        errRateSum += p.totalErrorRate
        hasErrRate = true
      }
      if (hasPipelineHardwareErrors(p)) devicesWithErrors++
      if (!p.stale && p.maxResourceUtilizationPct !== null && Number.isFinite(p.maxResourceUtilizationPct)) {
        maxResourceUtilizationPct =
          maxResourceUtilizationPct === null
            ? p.maxResourceUtilizationPct
            : Math.max(maxResourceUtilizationPct, p.maxResourceUtilizationPct)
      }
    }
    pipelineRollup = {
      devicesReporting: Object.keys(pipelineByDevice).length,
      componentsTotal,
      totalDropRate: hasDropRate ? Math.round(dropRateSum * 10) / 10 : null,
      totalErrorRate: hasErrRate ? Math.round(errRateSum * 10) / 10 : null,
      devicesWithErrors,
      maxResourceUtilizationPct: maxResourceUtilizationPct !== null ? Math.round(maxResourceUtilizationPct * 10) / 10 : null,
      promSeriesCount: sumDomainSeries(famCounts, 'pipeline'),
    }
  }

  // Forwarding rollup
  let forwardingRollup: ForwardingMetricsRollup | null = null
  if (forwardingByDevice && Object.keys(forwardingByDevice).length > 0) {
    let vrfCountTotal = 0
    let ipv4Sum = 0
    let hasIpv4 = false
    let ipv6Sum = 0
    let hasIpv6 = false
    let mplsSum = 0
    let hasMpls = false
    let desyncedDevices = 0
    let fibAnomaliesTotal = 0
    for (const f of Object.values(forwardingByDevice)) {
      vrfCountTotal += f.vrfCount
      if (f.totalIpv4Entries !== null && Number.isFinite(f.totalIpv4Entries)) {
        ipv4Sum += f.totalIpv4Entries
        hasIpv4 = true
      }
      if (f.totalIpv6Entries !== null && Number.isFinite(f.totalIpv6Entries)) {
        ipv6Sum += f.totalIpv6Entries
        hasIpv6 = true
      }
      if (f.totalMplsEntries !== null && Number.isFinite(f.totalMplsEntries)) {
        mplsSum += f.totalMplsEntries
        hasMpls = true
      }
      if (!f.stale && f.allSynced === false) desyncedDevices++
      if (!f.stale && f.fibAnomalies !== null && Number.isFinite(f.fibAnomalies) && f.fibAnomalies > 0) {
        fibAnomaliesTotal += f.fibAnomalies
      }
    }
    forwardingRollup = {
      devicesReporting: Object.keys(forwardingByDevice).length,
      vrfCountTotal,
      totalIpv4Entries: hasIpv4 ? ipv4Sum : null,
      totalIpv6Entries: hasIpv6 ? ipv6Sum : null,
      totalMplsEntries: hasMpls ? mplsSum : null,
      desyncedDevices,
      fibAnomaliesTotal,
      promSeriesCount: sumDomainSeries(famCounts, 'forwarding'),
    }
  }

  // EVPN rollup
  let evpnRollup: EvpnMetricsRollup | null = null
  const evpnEntries = evpnByDevice ? Object.values(evpnByDevice) : []
  const evpnSeries = sumDomainSeries(famCounts, 'evpn')
  if (evpnEntries.length > 0 || evpnSeries > 0) {
    let eviTotal = 0
    let l2VniTotal = 0
    let l3VniTotal = 0
    let esiTotal = 0
    let esiDown = 0
    let macSum = 0
    let hasMac = false
    for (const e of evpnEntries) {
      eviTotal += e.eviCount
      l2VniTotal += e.l2VniCount
      l3VniTotal += e.l3VniCount
      esiTotal += e.esiCount
      if (!e.stale) esiDown += e.esiDownCount
      if (e.macCount !== null && Number.isFinite(e.macCount)) {
        macSum += e.macCount
        hasMac = true
      }
    }
    evpnRollup = {
      devicesReporting: evpnEntries.length,
      eviTotal,
      l2VniTotal,
      l3VniTotal,
      esiTotal,
      esiDown,
      macTotal: hasMac ? macSum : null,
      promSeriesCount: evpnSeries,
    }
  }

  // VXLAN rollup
  let vxlanRollup: VxlanMetricsRollup | null = null
  const vxlanEntries = vxlanByDevice ? Object.values(vxlanByDevice) : []
  const vxlanSeries = sumDomainSeries(famCounts, 'vxlan')
  if (vxlanEntries.length > 0 || vxlanSeries > 0) {
    let tunnelsUp = 0
    let tunnelsDown = 0
    let l2VniTotal = 0
    let l3VniTotal = 0
    let vniDown = 0
    let remoteVtepsMax = 0
    for (const x of vxlanEntries) {
      const st = x.operState?.trim().toUpperCase()
      if (!x.stale && st === 'UP') tunnelsUp++
      else if (!x.stale && st && st !== 'UP') tunnelsDown++
      l2VniTotal += x.l2VniCount
      l3VniTotal += x.l3VniCount
      if (!x.stale) vniDown += x.vniDownCount
      if (x.remoteVtepCount > remoteVtepsMax) remoteVtepsMax = x.remoteVtepCount
    }
    vxlanRollup = {
      devicesReporting: vxlanEntries.length,
      tunnelsUp,
      tunnelsDown,
      l2VniTotal,
      l3VniTotal,
      vniDown,
      remoteVtepsMax,
      promSeriesCount: vxlanSeries,
    }
  }

  const rollups: DeviceMetricsRollups = {
    interfaces: interfacesRollup,
    bgp: bgpRollup,
    lldp: lldpRollup,
    optics: opticsRollup,
    isis: isisRollup,
    ospf: ospfRollup,
    bfd: bfdRollup,
    hardware: hardwareRollup,
    resources: resourcesRollup,
    alarms: alarmsRollup,
    ntp: ntpRollup,
    qos: qosRollup,
    pipeline: pipelineRollup,
    forwarding: forwardingRollup,
    evpn: evpnRollup,
    vxlan: vxlanRollup,
  }

  const activeFamilies = (Object.entries(rollups) as Array<[string, unknown]>)
    .filter(([, v]) => v !== null)
    .map(([k]) => k)

  // Reconciliation & per-device rows
  let matchedInSot = 0
  let serialMismatch = 0
  let modelDrift = 0
  let recentlyRebooted = 0

  const devices: DeviceStatusRow[] = devList.map((d) => {
    const sotDev = sotDevices.get(d.name)
    const inSot = sotDev !== undefined
    if (inSot) matchedInSot++

    const driftTags: string[] = []
    if (d.facts) {
      const drift = computeDeviceDrift(
        sotDev ? { serial: sotDev.serial, model: sotDev.model, partNumber: sotDev.partNumber } : {},
        {
          ...(sotDev?.serial ? { serialNo: d.facts.serialNo } : {}),
          model: d.facts.model,
          description: d.facts.description,
          bootTime: d.facts.bootTime,
          clockSkewSeconds: d.facts.clockSkewSeconds,
        },
        nowMs,
      )
      if (drift.serialMismatch) {
        serialMismatch++
        driftTags.push('serial')
      }
      if (drift.modelDrift) {
        modelDrift++
        driftTags.push('model')
      }
      if (drift.recentlyRebooted) {
        recentlyRebooted++
        driftTags.push('reboot')
      }
      if (drift.clockSkew) {
        driftTags.push('clock')
      }
    }

    const promDev = parsedProm?.byDevice[d.name]
    const bgpProj = bgpByDevice?.[d.name]
    const bgpDev = bgpByDev?.get(d.name)
    const evpnDev = evpnByDevice?.[d.name]
    const vxlanDev = vxlanByDevice?.[d.name]
    const isisDev = protocolCounts?.isis.byDevice[d.name]
    const ospfDev = protocolCounts?.ospf.byDevice[d.name]
    const bfdDev = bfdByDevSummary.get(d.name)
    const hwDev = hardwareByDevice?.[d.name]
    const resDev = resourcesByDevice?.[d.name]
    const devAlarms = alarmsByDevice?.[d.name] ?? []
    const ntpDev = ntpByDevice?.[d.name]

    const bgpEstablished = bgpProj ? bgpProj.established : (bgpDev ? bgpDev.est : null)
    const bgpTotal = bgpProj ? bgpProj.total : (bgpDev ? bgpDev.total : null)
    const bgpDown = bgpProj ? bgpProj.down : (bgpDev ? bgpDev.down : null)
    const bgpPrefixesReceived = bgpProj ? bgpProj.prefixesReceived : (bgpDev ? bgpDev.rxPfx : null)

    const sanitizedDomains: Record<string, { state: string; lastReceive: string | null; lastError: string | null; lastErrorTime?: string | null }> = {}
    for (const [k, v] of Object.entries(d.domains ?? {})) {
      sanitizedDomains[k] = {
        state: v.state,
        lastReceive: v.lastReceive,
        lastError: v.lastError ? redactIpAddresses(v.lastError) : null,
        ...(v.lastErrorTime !== undefined ? { lastErrorTime: v.lastErrorTime } : {}),
      }
    }

    return {
      name: d.name,
      site: sotDev?.site ?? null,
      platform: d.platform,
      softwareVersion: d.facts?.softwareVersion ?? null,
      state: deviceOverallState(d),
      domains: sanitizedDomains,
      reconnects: collectorPerf.reconnectsByDevice[d.name] ?? 0,
      ifTotal: promDev ? promDev.ifTotal : null,
      ifOperUp: promDev ? promDev.ifOperUp : null,
      ifStale: promDev ? promDev.ifStale : null,
      trafficBps: promDev ? promDev.rxBps + promDev.txBps : null,
      activeErrorPorts: (activeErrorDevices[d.name] ?? 0) + (promDev?.fcsActivePorts ?? 0),
      bgpEstablished,
      bgpTotal,
      ...(bgpDown !== null ? { bgpDown } : {}),
      bgpPrefixesReceived,
      lldpNeighbors: protocolCounts?.lldp.available ? (protocolCounts.lldp.byDevice[d.name] ?? 0) : null,
      opticsPresent: promDev ? promDev.opticsPresent : null,
      opticsAlerts: promDev
        ? promDev.opticsRxLos + promDev.opticsTxFault + promDev.opticsDomAlarms + promDev.opticsFecUncorrectablePorts
        : 0,
      isisUp: isisDev ? isisDev.up : null,
      isisTotal: isisDev ? isisDev.total : null,
      ospfUp: ospfDev ? ospfDev.up : null,
      ospfTotal: ospfDev ? ospfDev.total : null,
      bfdUp: bfdDev ? bfdDev.up : null,
      bfdTotal: bfdDev ? bfdDev.total : null,
      powerW: hwDev?.totalPowerW ?? null,
      maxTempC: hwDev?.maxTempC ?? promDev?.opticsMaxTempC ?? null,
      cpuPct: resDev?.cpuTotalPct ?? null,
      memoryPct: resDev?.memory?.utilizationPct ?? null,
      hardwareFaults: hwDev ? hwDev.psuFaultCount + hwDev.fanFaultCount + hwDev.tempAlarmCount : 0,
      activeAlarms: devAlarms.length,
      ntpSynced: ntpDev?.synchronized ?? null,
      clockSkewMs:
        d.facts?.clockSkewSeconds != null && Number.isFinite(d.facts.clockSkewSeconds)
          ? Math.round(Math.abs(d.facts.clockSkewSeconds) * 1000)
          : null,
      drift: driftTags,
      inSot,
      ...(evpnDev
        ? {
            evpnEviCount: evpnDev.eviCount,
            evpnEsiDown: evpnDev.stale ? 0 : evpnDev.esiDownCount,
          }
        : {}),
      ...(vxlanDev
        ? {
            vxlanOperState: vxlanDev.operState,
            vxlanVniCount: vxlanDev.l2VniCount + vxlanDev.l3VniCount,
            vxlanVniDown: vxlanDev.stale ? 0 : vxlanDev.vniDownCount,
          }
        : {}),
    }
  })

  const isVxlanOperDown = (r: DeviceStatusRow) => {
    const op = r.vxlanOperState?.trim().toUpperCase()
    return Boolean(op && op !== 'UP')
  }
  devices.sort((a, b) => {
    const rank = (r: DeviceStatusRow) =>
      r.state !== 'live'
        ? 0
        : r.hardwareFaults > 0 ||
            r.opticsAlerts > 0 ||
            r.activeAlarms > 0 ||
            isVxlanOperDown(r) ||
            (r.vxlanVniDown ?? 0) > 0 ||
            (r.evpnEsiDown ?? 0) > 0
          ? 1
          : 2
    return rank(a) - rank(b) || b.reconnects - a.reconnects || a.name.localeCompare(b.name)
  })

  const reconciliation: ReconciliationSummary = {
    collectorDevices: devList.length,
    matchedInSot,
    collectorOnly: Math.max(0, devList.length - matchedInSot),
    sotTotalDevices: sotDevices.size,
    serialMismatch,
    modelDrift,
    recentlyRebooted,
  }

  const semanticMetrics: SemanticMetricEntry[] = metricsCatalog.map((m) => ({
    name: m.name,
    domain: m.domain,
    kind: m.kind,
    unit: m.unit,
    description: m.description,
    promSeriesCount: matchSemanticMetricSeries(m.name, famCounts),
  }))

  const promFamilies: PromMetricFamilyCount[] = Object.entries(famCounts ?? {})
    .map(([name, seriesCount]) => ({
      name,
      domain: inferPromMetricDomain(name),
      seriesCount,
    }))
    .sort((a, b) => b.seriesCount - a.seriesCount || a.name.localeCompare(b.name))

  const promHistDetail = prometheus.configured
    ? prometheus.devices !== null
      ? `${prometheus.devices} devices`
      : 'Connected'
    : 'Not configured'

  const nonGnmiSources: NonGnmiSourceStatus[] = [
    {
      id: 'prometheus-history',
      label: 'Prometheus History',
      active: prometheus.configured,
      detail: promHistDetail,
    },
    {
      id: 'prometheus-power',
      label: 'Prometheus Power',
      active: prometheus.powerTelemetryAvailable,
      detail: prometheus.powerTelemetryAvailable ? 'Network devices and Linux hosts' : 'Not configured',
    },
  ]

  const overall = classifyOverallStatus({
    collectorConfigured,
    collectorReachable: reachable,
    devicesTotal,
    devicesStale,
    devicesUnknown,
    sotReachable: sot.reachable,
    activeIssuesCount: activeIssues.length,
  })

  return {
    overall,
    checkedAt: new Date(nowMs).toISOString(),
    collector: {
      configured: collectorConfigured,
      reachable,
      version: collectorHealth?.version ?? null,
      devicesTotal,
      devicesLive,
      devicesStale,
      devicesUnknown,
      healthLatencyMs: collectorHealth?.latencyMs ?? null,
      promTotalSeries: statsSource === 'metrics' && parsedProm ? parsedProm.totalSeries : null,
      entityCounts,
      totalEntities,
      statsSource,
    },
    collectorPerf,
    sot,
    prometheus,
    server,
    activeIssues,
    reconciliation,
    rollups,
    domains,
    platforms,
    devices,
    recentEvents: recentEvents.map((ev) => {
      const preserveOspfArea = ev.type.toLowerCase() === 'ospf' && ev.field?.toLowerCase() === 'area'
      return {
        ...ev,
        ...(ev.interface !== undefined ? { interface: redactIpAddresses(ev.interface) } : {}),
        change: redactIpAddresses(ev.change),
        ...(ev.from !== undefined ? { from: preserveOspfArea ? ev.from : redactIpAddresses(ev.from) } : {}),
        ...(ev.to !== undefined ? { to: preserveOspfArea ? ev.to : redactIpAddresses(ev.to) } : {}),
      }
    }),
    semanticMetrics,
    promFamilies,
    activeFamilies,
    nonGnmiSources,
  }
}
