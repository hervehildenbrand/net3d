import {
  buildDeviceHealthAlarm,
  computeDeviceDrift,
  type DeviceAlarmSummary,
  type DeviceBgpSummary,
  type DeviceEvpnSummary,
  type DeviceForwardingSummary,
  type DeviceHardwareSummary,
  type DeviceHealthAlarm,
  type DeviceLiveFacts,
  type DeviceLiveInfo,
  type DeviceNtpSummary,
  type DevicePipelineSummary,
  type DeviceQoSSummary,
  type DeviceResourcesSummary,
  type DeviceVxlanSummary,
  type FleetDeviceAlarmsResponse,
  type NetboxDeviceIdentity,
  type SiteDevicesTelemetry,
  type SiteFabricIndex,
  type SiteFabricIndexDevice,
  type SiteFabricIndexEsi,
  type SiteFabricIndexEsiMember,
  type SiteFabricIndexVni,
  type SiteFabricIndexVrf,
  type TopologyFact,
} from '@net3d/shared'
import { allSiteDevices, type SiteDetail } from './prewarm'
import type { CollectorDeviceRecord } from './netstatex'
import { redactIpAddresses } from './netstatex-metrics'

export interface SiteDevicesHealthInput {
  alarmsByDevice?: Record<string, DeviceAlarmSummary[]>
  resourcesByDevice?: Record<string, DeviceResourcesSummary>
  ntpByDevice?: Record<string, DeviceNtpSummary>
  qosByDevice?: Record<string, DeviceQoSSummary>
  pipelineByDevice?: Record<string, DevicePipelineSummary>
  forwardingByDevice?: Record<string, DeviceForwardingSummary>
  bgpByDevice?: Record<string, DeviceBgpSummary>
  evpnByDevice?: Record<string, DeviceEvpnSummary>
  vxlanByDevice?: Record<string, DeviceVxlanSummary>
}

export interface FleetDeviceAlarmsInput {
  deviceSite: Record<string, string>
  collectorDevices?: readonly CollectorDeviceRecord[]
  hardwareByDevice?: Record<string, DeviceHardwareSummary>
  alarmsByDevice?: Record<string, DeviceAlarmSummary[]>
  resourcesByDevice?: Record<string, DeviceResourcesSummary>
  ntpByDevice?: Record<string, DeviceNtpSummary>
  qosByDevice?: Record<string, DeviceQoSSummary>
  pipelineByDevice?: Record<string, DevicePipelineSummary>
  forwardingByDevice?: Record<string, DeviceForwardingSummary>
  bgpByDevice?: Record<string, DeviceBgpSummary>
  evpnByDevice?: Record<string, DeviceEvpnSummary>
  vxlanByDevice?: Record<string, DeviceVxlanSummary>
  now?: string
}

function projectLiveFacts(
  rec: CollectorDeviceRecord,
  netbox: NetboxDeviceIdentity,
  nowMs: number,
): DeviceLiveFacts | undefined {
  if (!rec.facts) return undefined
  const f = rec.facts
  const drift = computeDeviceDrift(
    netbox,
    {
      ...(netbox.serial ? { serialNo: f.serialNo } : {}),
      model: f.model,
      description: f.description,
      bootTime: f.bootTime,
      clockSkewSeconds: f.clockSkewSeconds,
    },
    nowMs,
  )
  return {
    hostname: f.hostname,
    softwareVersion: f.softwareVersion,
    bootTime: f.bootTime,
    vendor: f.vendor,
    model: f.model,
    hardwareVersion: f.hardwareVersion,
    description: f.description,
    lastRebootReason: f.lastRebootReason,
    lastRebootTime: f.lastRebootTime,
    ...(f.clockSkewSeconds !== undefined ? { clockSkewSeconds: f.clockSkewSeconds } : {}),
    ...(f.lastConfigChange !== undefined ? { lastConfigChange: f.lastConfigChange } : {}),
    drift,
  }
}

function buildDeviceLiveInfo(opts: {
  rec?: CollectorDeviceRecord
  netbox: NetboxDeviceIdentity
  nowMs: number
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
}): DeviceLiveInfo {
  const { rec, netbox, nowMs, hardware, alarms, resources, ntp, qos, pipeline, forwarding, bgp, evpn, vxlan } = opts
  const facts = rec ? projectLiveFacts(rec, netbox, nowMs) : undefined
  return {
    ...(facts ? { facts } : {}),
    ...(hardware ? { hardware } : {}),
    ...(alarms?.length ? { alarms } : {}),
    ...(resources ? { resources } : {}),
    ...(ntp ? { ntp } : {}),
    ...(qos ? { qos } : {}),
    ...(pipeline ? { pipeline } : {}),
    ...(forwarding ? { forwarding } : {}),
    ...(bgp ? { bgp } : {}),
    ...(evpn ? { evpn } : {}),
    ...(vxlan ? { vxlan } : {}),
    ...(rec?.stale ? { stale: true } : {}),
  }
}

/**
 * Join collector device facts, hardware health, and alarm/resource/NTP telemetry with cached
 * NetBox site detail and compute NetBox drift strictly server-side. Collector
 * serial_no is consumed here and never forwarded to the browser payload.
 */
export function buildSiteDevicesTelemetry(
  detail: SiteDetail,
  collectorDevices: readonly CollectorDeviceRecord[],
  nowMs: number = Date.now(),
  hardwareByDevice?: Record<string, DeviceHardwareSummary>,
  healthInputs?: SiteDevicesHealthInput,
  /** Names this site owns; any other device is treated as if the collector had nothing for it. Unset = all. */
  owned?: ReadonlySet<string>,
): SiteDevicesTelemetry {
  const byName = new Map<string, CollectorDeviceRecord>()
  for (const d of collectorDevices) {
    byName.set(d.name, d)
  }

  const devices: Record<string, DeviceLiveInfo> = {}
  for (const dev of allSiteDevices(detail)) {
    if (owned && !owned.has(dev.name)) continue
    const rec = byName.get(dev.name)
    const hardware = hardwareByDevice?.[dev.name]
    const alarms = healthInputs?.alarmsByDevice?.[dev.name]
    const resources = healthInputs?.resourcesByDevice?.[dev.name]
    const ntp = healthInputs?.ntpByDevice?.[dev.name]
    const qos = healthInputs?.qosByDevice?.[dev.name]
    const pipeline = healthInputs?.pipelineByDevice?.[dev.name]
    const forwarding = healthInputs?.forwardingByDevice?.[dev.name]
    const bgp = healthInputs?.bgpByDevice?.[dev.name]
    const evpn = healthInputs?.evpnByDevice?.[dev.name]
    const vxlan = healthInputs?.vxlanByDevice?.[dev.name]
    if (!rec && !hardware && !alarms?.length && !resources && !ntp && !qos && !pipeline && !forwarding && !bgp && !evpn && !vxlan) continue

    // Emit an entry for every monitored site device even before facts/hardware sync
    // so the browser does not misinterpret an empty map as "zero monitored devices".
    devices[dev.name] = buildDeviceLiveInfo({
      rec,
      netbox: { serial: dev.serial, model: dev.model, partNumber: dev.partNumber },
      nowMs,
      hardware,
      alarms,
      resources,
      ntp,
      qos,
      pipeline,
      forwarding,
      bgp,
      evpn,
      vxlan,
    })
  }

  return { devices }
}

/**
 * Consolidate per-device collector telemetry into actionable fleet
 * health alarms for the global map, sorted severity-first then site and device.
 */
export function buildFleetDeviceAlarms(opts: FleetDeviceAlarmsInput): FleetDeviceAlarmsResponse {
  const recByDevice = new Map<string, CollectorDeviceRecord>()
  const names = new Set<string>()
  for (const rec of opts.collectorDevices ?? []) {
    recByDevice.set(rec.name, rec)
    names.add(rec.name)
  }
  for (const map of [
    opts.hardwareByDevice,
    opts.alarmsByDevice,
    opts.resourcesByDevice,
    opts.ntpByDevice,
    opts.qosByDevice,
    opts.pipelineByDevice,
    opts.forwardingByDevice,
    opts.bgpByDevice,
    opts.evpnByDevice,
    opts.vxlanByDevice,
  ]) {
    if (!map) continue
    for (const name of Object.keys(map)) names.add(name)
  }

  const parsedNow = opts.now ? Date.parse(opts.now) : NaN
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now()
  const alarms: DeviceHealthAlarm[] = []
  for (const device of names) {
    const site = Object.hasOwn(opts.deviceSite, device) ? opts.deviceSite[device] : undefined
    if (!site) continue
    const info = buildDeviceLiveInfo({
      rec: recByDevice.get(device),
      netbox: {},
      nowMs,
      hardware: opts.hardwareByDevice?.[device],
      alarms: opts.alarmsByDevice?.[device],
      resources: opts.resourcesByDevice?.[device],
      ntp: opts.ntpByDevice?.[device],
      qos: opts.qosByDevice?.[device],
      pipeline: opts.pipelineByDevice?.[device],
      forwarding: opts.forwardingByDevice?.[device],
      bgp: opts.bgpByDevice?.[device],
      evpn: opts.evpnByDevice?.[device],
      vxlan: opts.vxlanByDevice?.[device],
    })
    const alarm = buildDeviceHealthAlarm(device, site, info)
    if (alarm) alarms.push(alarm)
  }

  alarms.sort(
    (a, b) =>
      (a.severity === 'crit' ? 0 : 1) - (b.severity === 'crit' ? 0 : 1) ||
      a.site.localeCompare(b.site) ||
      a.device.localeCompare(b.device),
  )

  return {
    alarms,
    updatedAt: opts.now ?? new Date().toISOString(),
  }
}

export interface BuildSiteFabricIndexInput {
  site: string
  siteDeviceNames: Iterable<string>
  bgpByDevice?: Record<string, DeviceBgpSummary>
  evpnByDevice?: Record<string, DeviceEvpnSummary>
  vxlanByDevice?: Record<string, DeviceVxlanSummary>
  ospfFacts?: readonly TopologyFact[]
  now?: string
}

/**
 * Build a compact, IP-redacted inverted fabric index (`vrfs`, `vnis`, `esis`, `devices`)
 * for one site so the 2D Logical Site Diagram can highlight overlay/underlay slices
 * without bloating the 15s `?view=summary` device poll.
 */
export function buildSiteFabricIndex(opts: BuildSiteFabricIndexInput): SiteFabricIndex {
  const siteDevices = [...new Set(opts.siteDeviceNames)].sort((a, b) => a.localeCompare(b))
  const siteSet = new Set(siteDevices)

  // Group site-scoped OSPF facts by reporting local device
  const ospfByDev = new Map<string, { up: number; total: number; down: number; anyLive: boolean }>()
  for (const fact of opts.ospfFacts ?? []) {
    if (fact.layer !== 'ospf' || !siteSet.has(fact.device)) continue
    let acc = ospfByDev.get(fact.device)
    if (!acc) {
      acc = { up: 0, total: 0, down: 0, anyLive: false }
      ospfByDev.set(fact.device, acc)
    }
    acc.total++
    if (fact.up) acc.up++
    if (!fact.stale && (fact.down || !fact.up)) acc.down++
    if (!fact.stale) acc.anyLive = true
  }

  const vrfMap = new Map<string, { name: string; l3Vni: number | null; devices: Set<string>; bgpDownDevices: Set<string> }>()
  const vniMap = new Map<number, { vni: number; type: 'l2' | 'l3'; vlan: string | null; vrf: string | null; devices: Set<string>; downDevices: Set<string> }>()
  const esiMap = new Map<string, { esi: string; members: SiteFabricIndexEsiMember[]; downCount: number }>()
  const devices: Record<string, SiteFabricIndexDevice> = {}

  const ensureVrf = (rawName: string) => {
    const name = redactIpAddresses(rawName)
    const key = name.toLowerCase()
    let entry = vrfMap.get(key)
    if (!entry) {
      entry = { name, l3Vni: null, devices: new Set(), bgpDownDevices: new Set() }
      vrfMap.set(key, entry)
    } else if (key === 'default' && name === 'default') {
      entry.name = 'default'
    }
    return entry
  }

  for (const dev of siteDevices) {
    const bgp = opts.bgpByDevice?.[dev]
    const evpn = opts.evpnByDevice?.[dev]
    const vxlan = opts.vxlanByDevice?.[dev]
    const ospf = ospfByDev.get(dev)

    if (bgp) {
      for (const v of bgp.vrfs ?? []) {
        const name = v.networkInstance?.trim()
        if (!name) continue
        const entry = ensureVrf(name)
        entry.devices.add(dev)
        if (!bgp.stale && v.down > 0) entry.bgpDownDevices.add(dev)
      }
    }

    if (vxlan) {
      for (const v of vxlan.vnis ?? []) {
        const cleanVlan = v.vlan != null && v.vlan !== '' ? redactIpAddresses(v.vlan) : null
        const cleanVrf = v.vrf != null && v.vrf.trim() !== '' ? redactIpAddresses(v.vrf.trim()) : null
        const cleanOper = v.operState != null && v.operState !== '' ? redactIpAddresses(v.operState) : null

        let vniEntry = vniMap.get(v.vni)
        if (!vniEntry) {
          vniEntry = {
            vni: v.vni,
            type: v.type,
            vlan: cleanVlan,
            vrf: cleanVrf,
            devices: new Set(),
            downDevices: new Set(),
          }
          vniMap.set(v.vni, vniEntry)
        } else {
          if (v.type === 'l3') vniEntry.type = 'l3'
          if (vniEntry.vlan === null && cleanVlan !== null) vniEntry.vlan = cleanVlan
          if (vniEntry.vrf === null && cleanVrf !== null) vniEntry.vrf = cleanVrf
        }
        vniEntry.devices.add(dev)
        if (!vxlan.stale && cleanOper !== null && cleanOper.trim().toUpperCase() !== 'UP') {
          vniEntry.downDevices.add(dev)
        }

        if (v.type === 'l3' && cleanVrf !== null) {
          const vrfEntry = ensureVrf(cleanVrf)
          vrfEntry.devices.add(dev)
          if (vrfEntry.l3Vni === null) vrfEntry.l3Vni = v.vni
        }
      }
    }

    if (evpn) {
      for (const e of evpn.esis ?? []) {
        if (!e.esi) continue
        const cleanIface = e.interface != null && e.interface !== '' ? redactIpAddresses(e.interface) : null
        const cleanOper = e.operState != null && e.operState !== '' ? redactIpAddresses(e.operState) : null
        let esiEntry = esiMap.get(e.esi)
        if (!esiEntry) {
          esiEntry = { esi: e.esi, members: [], downCount: 0 }
          esiMap.set(e.esi, esiEntry)
        }
        esiEntry.members.push({
          device: dev,
          interface: cleanIface,
          operState: cleanOper,
          designatedForwarder: e.designatedForwarder,
        })
        if (!evpn.stale && cleanOper !== null && cleanOper.trim().toUpperCase() !== 'UP') {
          esiEntry.downCount++
        }
      }
    }

    if (bgp || evpn || vxlan || ospf) {
      const devEntry: SiteFabricIndexDevice = {}
      if (bgp) {
        devEntry.bgp = {
          established: bgp.established,
          total: bgp.total,
          down: bgp.down,
          evpnEstablished: bgp.evpnEstablished,
          evpnTotal: bgp.evpnTotal,
          prefixesReceived: bgp.prefixesReceived,
          stale: bgp.stale,
        }
      }
      if (evpn) {
        devEntry.evpn = {
          eviCount: evpn.eviCount,
          l2VniCount: evpn.l2VniCount,
          l3VniCount: evpn.l3VniCount,
          esiCount: evpn.esiCount,
          esiDownCount: evpn.esiDownCount,
          stale: evpn.stale,
        }
      }
      if (vxlan) {
        devEntry.vxlan = {
          interface: vxlan.interface != null ? redactIpAddresses(vxlan.interface) : null,
          operState: vxlan.operState != null ? redactIpAddresses(vxlan.operState) : null,
          l2VniCount: vxlan.l2VniCount,
          l3VniCount: vxlan.l3VniCount,
          vniDownCount: vxlan.vniDownCount,
          remoteVtepCount: vxlan.remoteVtepCount,
          stale: vxlan.stale,
        }
      }
      if (ospf) {
        devEntry.ospf = {
          up: ospf.up,
          total: ospf.total,
          down: ospf.down,
          stale: !ospf.anyLive,
        }
      }
      devices[dev] = devEntry
    }
  }

  const vrfs: SiteFabricIndexVrf[] = [...vrfMap.values()]
    .map((v) => ({
      name: v.name,
      l3Vni: v.l3Vni,
      devices: [...v.devices].sort((a, b) => a.localeCompare(b)),
      bgpDownDevices: [...v.bgpDownDevices].sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => {
      const aDef = a.name.toUpperCase() === 'DEFAULT'
      const bDef = b.name.toUpperCase() === 'DEFAULT'
      if (aDef !== bDef) return aDef ? -1 : 1
      return a.name.localeCompare(b.name)
    })

  const vnis: SiteFabricIndexVni[] = [...vniMap.values()]
    .map((v) => ({
      vni: v.vni,
      type: v.type,
      vlan: v.vlan,
      vrf: v.vrf,
      devices: [...v.devices].sort((a, b) => a.localeCompare(b)),
      downDevices: [...v.downDevices].sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => a.vni - b.vni)

  const esis: SiteFabricIndexEsi[] = [...esiMap.values()]
    .map((e) => ({
      esi: e.esi,
      members: e.members.sort(
        (a, b) => a.device.localeCompare(b.device) || (a.interface ?? '').localeCompare(b.interface ?? ''),
      ),
      downCount: e.downCount,
    }))
    .sort((a, b) => a.esi.localeCompare(b.esi))

  return {
    site: opts.site,
    updatedAt: opts.now ?? new Date().toISOString(),
    vrfs,
    vnis,
    esis,
    devices,
  }
}
