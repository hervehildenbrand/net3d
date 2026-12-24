import {
  activeQosDropPps,
  deviceAmbientTemp,
  deviceHaFaultCount,
  deviceTightestTemp,
  hasPipelineHardwareErrors,
  hasQosPfcWatchdog,
  isValidTempC,
  type CollectorTopology,
  type DeviceLiveInfo,
  type LiveIface,
  type SiteDevicesTelemetry,
  type SiteTelemetry,
} from '@net3d/shared'
import type { SiteDetail } from './prewarm'

const LOGICAL_SUBIF_RE =
  /^(vlan|loopback|lo\d|irb|bme|vme|em\d|fxp|jsrv|dsc|esi|gre|ipip|lsi|mtun|pimd|pime|pip\d|tap|vtep|vxlan|null|cpu|pfh|fti|cb\d|lc\d|re\d|sp-)|\.[0-9]+$/i

function isUnhealthyLacp(lacp: LiveIface['lacp']): boolean {
  if (!lacp) return false
  return (
    (lacp.syncState != null && lacp.syncState !== 'IN_SYNC') ||
    lacp.collecting === false ||
    lacp.distributing === false
  )
}

function hasActiveErrorsOrDiscards(iface: LiveIface): boolean {
  return (
    (typeof iface.rxErrorsRate === 'number' && iface.rxErrorsRate > 0) ||
    (typeof iface.txErrorsRate === 'number' && iface.txErrorsRate > 0) ||
    (typeof iface.rxDiscardsRate === 'number' && iface.rxDiscardsRate > 0) ||
    (typeof iface.txDiscardsRate === 'number' && iface.txDiscardsRate > 0)
  )
}

function compactIface(iface: LiveIface): LiveIface {
  const out: Record<string, unknown> = {}
  if (typeof iface.rxBps === 'number' && Number.isFinite(iface.rxBps)) out.rxBps = Math.round(iface.rxBps)
  if (typeof iface.txBps === 'number' && Number.isFinite(iface.txBps)) out.txBps = Math.round(iface.txBps)
  if (typeof iface.capacityBps === 'number' && Number.isFinite(iface.capacityBps)) out.capacityBps = iface.capacityBps
  if (iface.stale === true) out.stale = true
  if (typeof iface.rxErrorsRate === 'number' && iface.rxErrorsRate > 0) out.rxErrorsRate = iface.rxErrorsRate
  if (typeof iface.txErrorsRate === 'number' && iface.txErrorsRate > 0) out.txErrorsRate = iface.txErrorsRate
  if (typeof iface.rxDiscardsRate === 'number' && iface.rxDiscardsRate > 0) out.rxDiscardsRate = iface.rxDiscardsRate
  if (typeof iface.txDiscardsRate === 'number' && iface.txDiscardsRate > 0) out.txDiscardsRate = iface.txDiscardsRate
  if (iface.operState != null) out.operState = iface.operState
  if (iface.adminState != null) out.adminState = iface.adminState
  if (iface.aggregateId != null) out.aggregateId = iface.aggregateId
  if (iface.lag?.degraded === true) out.lag = iface.lag
  if (isUnhealthyLacp(iface.lacp)) out.lacp = iface.lacp
  return out as unknown as LiveIface
}

function addRef(map: Map<string, Set<string>>, device: string | null | undefined, iface: string | null | undefined) {
  if (!device || !iface) return
  let set = map.get(device)
  if (!set) {
    set = new Set()
    map.set(device, set)
  }
  const low = iface.toLowerCase()
  set.add(low)
  const stripped = low.replace(/\/1$/, '')
  if (stripped !== low) set.add(stripped)
}

/** Collect lowercase interface names referenced by a site's cables and optional logical topology. */
export function collectSiteReferencedIfaces(
  detail: SiteDetail,
  topology?: CollectorTopology | null,
): Map<string, Set<string>> {
  const refs = new Map<string, Set<string>>()
  for (const cable of detail.cables) {
    addRef(refs, cable.a?.deviceName, cable.a?.name)
    addRef(refs, cable.b?.deviceName, cable.b?.name)
  }
  if (topology) {
    for (const fact of topology.facts) {
      addRef(refs, fact.device, fact.iface)
      addRef(refs, fact.remote, fact.remoteIface)
    }
    for (const circuit of topology.circuits) {
      addRef(refs, circuit.a?.deviceName, circuit.a?.name)
      addRef(refs, circuit.b?.deviceName, circuit.b?.name)
    }
  }
  return refs
}

/**
 * Lossless wire compaction for 2s `/api/telemetry/sites/:site?compact=1` payloads:
 * - Rounds `rxBps`/`txBps` to integer bps and omits `null` bps/capacity and `stale: false`.
 * - Omits default healthy `lag` and `lacp` objects.
 * - Drops unreferenced logical sub-interfaces while preserving cable/topology-referenced SVIs,
 *   LAG parents referenced by `aggregateId`, errored/degraded sub-interfaces, and >= 1 fresh
 *   interface per monitored device so `gnmiCoversInterfaces()` stays exact.
 */
export function compactSiteTelemetry(
  full: SiteTelemetry,
  referencedIfaces: ReadonlyMap<string, ReadonlySet<string>>,
): SiteTelemetry {
  const outDevices: SiteTelemetry['devices'] = {}
  for (const [devName, ifaces] of Object.entries(full.devices)) {
    const entries = Object.entries(ifaces)
    if (entries.length === 0) {
      outDevices[devName] = {}
      continue
    }

    const rawRefs = referencedIfaces.get(devName)
    let refSet: Set<string> | null = null
    if (rawRefs && rawRefs.size > 0) {
      refSet = new Set()
      for (const r of rawRefs) {
        const low = r.toLowerCase()
        refSet.add(low)
        const stripped = low.replace(/\/1$/, '')
        if (stripped !== low) refSet.add(stripped)
      }
    }

    const keptNames = new Set<string>()
    const neededAggLower = new Set<string>()
    let hasFreshOriginal = false
    let hasFreshKept = false

    for (const [ifName, iface] of entries) {
      if (!iface.stale) hasFreshOriginal = true
      const low = ifName.toLowerCase()
      const isRef = refSet !== null && (refSet.has(low) || refSet.has(low.replace(/\/1$/, '')))
      const keep =
        !LOGICAL_SUBIF_RE.test(ifName) ||
        isRef ||
        hasActiveErrorsOrDiscards(iface) ||
        iface.lag?.degraded === true ||
        isUnhealthyLacp(iface.lacp)
      if (keep) {
        keptNames.add(ifName)
        if (!iface.stale) hasFreshKept = true
        if (iface.aggregateId) neededAggLower.add(iface.aggregateId.toLowerCase())
      }
    }

    // Retain any LAG parent referenced by a kept member's aggregateId
    if (neededAggLower.size > 0) {
      for (const [ifName, iface] of entries) {
        if (!keptNames.has(ifName) && neededAggLower.has(ifName.toLowerCase())) {
          keptNames.add(ifName)
          if (!iface.stale) hasFreshKept = true
        }
      }
    }

    // Guarantee gnmiCoversInterfaces() stays true when device had any fresh interface
    if (hasFreshOriginal && !hasFreshKept) {
      const firstFresh = entries.find(([, iface]) => !iface.stale)
      if (firstFresh) keptNames.add(firstFresh[0])
    } else if (keptNames.size === 0) {
      keptNames.add(entries[0]![0])
    }

    const devOut: Record<string, LiveIface> = {}
    for (const [ifName, iface] of entries) {
      if (keptNames.has(ifName)) {
        devOut[ifName] = compactIface(iface)
      }
    }
    outDevices[devName] = devOut
  }
  return { devices: outDevices }
}

/**
 * Strip deep per-sensor/queue/component/VRF arrays from 15s `/api/telemetry/sites/:site/devices?view=summary`
 * while precomputing every site/rack-level thermal, power, HA, and data-plane rollup field.
 */
export function summarizeSiteDeviceHealth(full: SiteDevicesTelemetry): SiteDevicesTelemetry {
  const outDevices: Record<string, DeviceLiveInfo> = {}
  for (const [devName, info] of Object.entries(full.devices)) {
    const out: DeviceLiveInfo = {}
    if (info.facts) out.facts = info.facts
    if (info.alarms) out.alarms = info.alarms
    if (info.ntp) out.ntp = info.ntp
    if (info.stale !== undefined) out.stale = info.stale

    if (info.hardware) {
      // Copied so the sensor list is read once, however many summaries below are derived from it.
      const hw = { ...info.hardware }
      const amb = deviceAmbientTemp(hw)
      const haFaults = deviceHaFaultCount(hw)
      let maxTempC = hw.maxTempC
      if (!isValidTempC(maxTempC)) {
        for (const s of hw.tempSensors ?? []) {
          if (isValidTempC(s.instantC)) {
            maxTempC = maxTempC === null ? s.instantC : Math.max(maxTempC, s.instantC)
          }
        }
      }
      const hwOut: Record<string, unknown> = {
        totalPowerW: hw.totalPowerW,
        powerCapacityW: hw.powerCapacityW,
        maxTempC,
        psuFaultCount: hw.psuFaultCount,
        fanFaultCount: hw.fanFaultCount,
        tempAlarmCount: hw.tempAlarmCount,
        stale: hw.stale,
      }
      if (hw.equipmentMismatchCount !== undefined) hwOut.equipmentMismatchCount = hw.equipmentMismatchCount
      if (amb !== null) {
        hwOut.ambientTempC = amb.tempC
        hwOut.ambientSource = amb.source
      }
      const tight = deviceTightestTemp(hw)
      if (tight !== null) hwOut.tightestTemp = tight
      if (haFaults > 0) hwOut.haFaultCount = haFaults
      out.hardware = hwOut as unknown as DeviceLiveInfo['hardware']
    }

    if (info.resources) {
      const r = info.resources
      out.resources = {
        cpuTotalPct: r.cpuTotalPct,
        memory: r.memory,
        stale: r.stale,
      } as unknown as DeviceLiveInfo['resources']
    }

    if (info.qos) {
      const q = info.qos
      const dropPps = !q.stale ? (activeQosDropPps(q) ?? q.totalDroppedPps) : q.totalDroppedPps
      const pfcWd =
        typeof q.pfcWatchdogDetectedCount === 'number'
          ? q.pfcWatchdogDetectedCount
          : hasQosPfcWatchdog(q)
            ? (q.pfc ?? []).reduce(
                (sum, p) => sum + (typeof p.watchdogDetected === 'number' && p.watchdogDetected > 0 ? p.watchdogDetected : 0),
                0,
              )
            : 0
      const qosOut: Record<string, unknown> = {
        totalDroppedPkts: q.totalDroppedPkts,
        totalDroppedPps: dropPps,
        queuesWithDrops: q.queuesWithDrops,
        interfacesWithDrops: q.interfacesWithDrops,
        stale: q.stale,
      }
      if (q.queuesTotal !== undefined) qosOut.queuesTotal = q.queuesTotal
      if (pfcWd > 0) qosOut.pfcWatchdogDetectedCount = pfcWd
      out.qos = qosOut as unknown as DeviceLiveInfo['qos']
    }

    if (info.pipeline) {
      const p = info.pipeline
      const pipeOut: Record<string, unknown> = {
        totalDropRate: p.totalDropRate,
        totalErrorRate: p.totalErrorRate,
        maxResourceUtilizationPct: p.maxResourceUtilizationPct,
        stale: p.stale,
      }
      if (hasPipelineHardwareErrors(p)) pipeOut.hasHardwareErrors = true
      out.pipeline = pipeOut as unknown as DeviceLiveInfo['pipeline']
    }

    if (info.forwarding) {
      const f = info.forwarding
      out.forwarding = {
        vrfCount: f.vrfCount,
        totalIpv4Entries: f.totalIpv4Entries,
        totalIpv6Entries: f.totalIpv6Entries,
        totalMplsEntries: f.totalMplsEntries,
        totalNextHops: f.totalNextHops,
        allSynced: f.allSynced,
        fibAnomalies: f.fibAnomalies,
        stale: f.stale,
      } as unknown as DeviceLiveInfo['forwarding']
    }

    if (info.bgp) {
      const b = info.bgp
      out.bgp = {
        established: b.established,
        total: b.total,
        down: b.down,
        evpnEstablished: b.evpnEstablished,
        evpnTotal: b.evpnTotal,
        prefixesReceived: b.prefixesReceived,
        stale: b.stale,
      } as unknown as DeviceLiveInfo['bgp']
    }

    if (info.evpn) {
      const e = info.evpn
      out.evpn = {
        eviCount: e.eviCount,
        l2VniCount: e.l2VniCount,
        l3VniCount: e.l3VniCount,
        macCount: e.macCount,
        type2Routes: e.type2Routes,
        type3Routes: e.type3Routes,
        type5Routes: e.type5Routes,
        esiCount: e.esiCount,
        esiDownCount: e.esiDownCount,
        stale: e.stale,
      } as unknown as DeviceLiveInfo['evpn']
    }

    if (info.vxlan) {
      const x = info.vxlan
      out.vxlan = {
        interface: x.interface,
        operState: x.operState,
        sourceInterface: x.sourceInterface,
        udpPort: x.udpPort,
        l2VniCount: x.l2VniCount,
        l3VniCount: x.l3VniCount,
        vniDownCount: x.vniDownCount,
        remoteVtepCount: x.remoteVtepCount,
        dropPkts: x.dropPkts,
        stale: x.stale,
      } as unknown as DeviceLiveInfo['vxlan']
    }

    outDevices[devName] = out
  }
  return { devices: outDevices, ...(full.unavailable ? { unavailable: full.unavailable } : {}) }
}
