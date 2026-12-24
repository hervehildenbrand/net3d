import {
  activeDiscardRate,
  activeErrorRate,
  belongsToRack,
  buildCablePath,
  buildCablePathThrough,
  cableMedium,
  classifyCableForRack,
  classifyCableKind,
  documentedOnly,
  extractFrontRearPairs,
  formatBps,
  formatDiscardRateCompact,
  formatErrorRateCompact,
  getCablesForDevice,
  interfaceSpeedBucket,
  isDescribedId,
  isPortAdminDown,
  isPortOperDown,
  mapCableDirections,
  portLive,
  type CableLive,
  type CableMedium,
  type DeviceCableEnd,
  type EthSpeedBucket,
  type LiveIface,
  type SiteTelemetry,
  type TraceCable,
} from '@net3d/shared'
import type { SiteCable, SiteDevice, SiteRack } from '../hooks/useSiteDetail'
import { isPowerCable, pduNameSet } from './powerOverlay'
import { sortWithLoadHysteresis } from './stableSort'
import { theme } from '../theme'
import {
  DOWN_ALERT_COLOR,
  ERROR_ALERT_COLOR,
  dcLinkRates,
  dirLive,
  formatPct,
  utilColor,
  utilT,
  type DirGroup,
} from './liveColors'

export {
  DOWN_ALERT_COLOR,
  ERROR_ALERT_COLOR,
  dcLinkRates,
  dirLive,
  formatPct,
  utilColor,
  utilT,
  type DirGroup,
}

/** A single cable's live color: stale greys out, DOWN crimson > active errors orange > discards amber > util > up green. */
export function liveColor(c: CableLive): string {
  if (c.stale) return theme.heatmap.noData
  if (c.down) return DOWN_ALERT_COLOR
  if (c.errorRate && c.errorRate > 0) return ERROR_ALERT_COLOR
  if (c.discardRate && c.discardRate > 0) return theme.alert.warn
  if (c.pct === null) return theme.cable.up
  return utilColor(c.pct)
}

/**
 * A bundle's color from its member cables' live state: any fresh DOWN member wins in crimson,
 * else active errors in warm orange, else active discards in static amber, else busiest member.
 * null when no member has any telemetry.
 */
export function bundleColor(ids: string[], live: Map<string, CableLive>): string | null {
  const members = ids.map((id) => live.get(id)).filter((m): m is CableLive => !!m)
  if (members.length === 0) return null

  const fresh = members.filter((m) => !m.stale)
  if (fresh.some((m) => m.down)) return DOWN_ALERT_COLOR
  if (fresh.some((m) => (m.errorRate ?? 0) > 0)) return ERROR_ALERT_COLOR
  if (fresh.some((m) => (m.discardRate ?? 0) > 0)) return theme.alert.warn

  const pcts = fresh
    .map((m) => m.pct)
    .filter((p): p is number => p !== null)
  if (pcts.length > 0) return utilColor(Math.max(...pcts))
  if (members.every((m) => m.stale)) return theme.heatmap.noData
  return theme.cable.up
}

/** One interface's live label/color, from the device's own perspective (rx = traffic into this port). */
export function ifaceLive(t: LiveIface | undefined): { text: string; color: string } | null {
  if (!t) return null
  if (t.stale) return { text: 'stale', color: theme.heatmap.noData }
  if (!isPortAdminDown(t.adminState) && isPortOperDown(t.operState, t.adminState)) {
    return { text: '⚠ DOWN', color: DOWN_ALERT_COLOR }
  }
  const errRate = activeErrorRate(t)
  const discRate = activeDiscardRate(t)
  if (t.rxBps === null && t.txBps === null && errRate === 0 && discRate === 0) return null

  const rx = t.rxBps ?? 0
  const tx = t.txBps ?? 0
  const baseText = `↓${formatBps(rx)} ↑${formatBps(tx)}`
  const suffix =
    errRate > 0
      ? ` ⚠ ${formatErrorRateCompact(errRate)}`
      : discRate > 0
        ? ` ⚠ ${formatDiscardRateCompact(discRate)}`
        : ''
  const alertColor = errRate > 0 ? ERROR_ALERT_COLOR : discRate > 0 ? theme.alert.warn : null
  if (!t.capacityBps) {
    return { text: `${baseText}${suffix}`, color: alertColor ?? theme.cable.up }
  }

  const pct = (Math.max(rx, tx) * 100) / t.capacityBps
  return {
    text: `${baseText} ${formatPct(pct)}%${suffix}`,
    color: alertColor ?? utilColor(pct),
  }
}

/** Rack hover tooltip: a device's described links seen from its own end (b), first `max`, then "+N more". */
export function describedTooltipRows(
  cables: { id: string; a: DeviceCableEnd | null; b: DeviceCableEnd | null }[],
  deviceName: string,
  telemetry: SiteTelemetry | undefined,
  max = 3,
): string[] {
  const links = getCablesForDevice(
    cables.filter((c) => isDescribedId(c.id) && c.b?.deviceName === deviceName),
    deviceName,
  )
  const rows = links.slice(0, max).map((l) => {
    const live = ifaceLive(portLive(telemetry, deviceName, l))
    return `${l.interfaceName} ⇢ ${l.remoteDeviceName}:${l.remoteInterfaceName}${live ? ` ${live.text}` : ''}`
  })
  return links.length > max ? [...rows, `+${links.length - max} more`] : rows
}

/** Aggregated live bandwidth for one device in a rack (mirrored onto unmonitored servers & patch panels). */
export interface DeviceLiveSummary {
  rxBps: number | null
  txBps: number | null
  maxPct: number | null
  stale: boolean
  monitoredPorts: number
  totalPorts: number
  downCount?: number
  errorRate?: number
  discardRate?: number
  color: string | null
}

/** One data/mgmt cable in a rack with resolved directionality, speed/medium, and optional patch-panel trace context. */
export interface RackLinkRow {
  cableId: string
  scope: 'outgoing' | 'intra'
  localDevice: string
  localPort: string
  remoteDevice: string | null
  remotePort: string | null
  remoteRack: string | null
  viaLabel: string | null
  resolvedRemoteDevice: string | null
  resolvedRemoteRack: string | null
  chainCableIds: string[]
  kind: 'data' | 'mgmt'
  medium: CableMedium
  speedBucket: EthSpeedBucket | null
  described: boolean
  rxBps: number | null
  txBps: number | null
  pct: number | null
  stale: boolean
  isDown: boolean
  /** True for operationally DOWN infrastructure links (outgoing trunks, their patch cords, or intra-rack switch-to-switch); false for powered-off server access ports. */
  isInfraDown: boolean
  errorRate: number
  discardRate: number
  color: string
}

/** Grouped outgoing inter-rack trunk (one per destination rack/circuit across local switches). */
export interface OutgoingTrunkGroup {
  id: string
  localDevice: string
  localDevices: string[]
  destRack: string | null
  destLabel: string
  viaLabel: string | null
  count: number
  speedBucket: EthSpeedBucket | null
  medium: CableMedium
  rxBps: number | null
  txBps: number | null
  pct: number | null
  stale: boolean
  downCount: number
  errorRate: number
  discardRate: number
  color: string
  cableIds: string[]
  chainCableIds: string[]
}

export interface RackTelemetrySummary {
  byDevice: Map<string, DeviceLiveSummary>
  outgoingTrunks: OutgoingTrunkGroup[]
  links: RackLinkRow[]
  rackTotal: {
    rxBps: number | null
    txBps: number | null
    peakPct: number | null
    stale: boolean
    hasLive: boolean
    downCount: number
    errorCount: number
    errorRate: number
    discardCount: number
  }
}

const END_HOST_ROLE_RE = /\b(server|compute|blade|storage|pdu|host|appliance|node|hypervisor|baremetal|bare-metal|bmc|ipmi|idrac|ilo)\b/i
const END_HOST_NAME_RE = /(^|[-_.])(cn\d+|srv[-_]?\d*|host[-_]?\d*|node[-_]?\d*|pdu[-_]?|bmc[-_]?|drac|idrac|ilo)/i

function isEndHostDevice(dev: SiteDevice | undefined): boolean {
  if (!dev) return false
  return END_HOST_ROLE_RE.test(dev.roleName) || END_HOST_NAME_RE.test(dev.name)
}

const peakBps = (rx: number | null, tx: number | null) =>
  rx === null && tx === null ? -1 : Math.max(rx ?? 0, tx ?? 0)

function rateColor(
  pct: number | null,
  stale: boolean,
  fallback: string,
  errorRate = 0,
  isDown = false,
  discardRate = 0,
): string {
  if (stale) return theme.heatmap.noData
  if (isDown) return DOWN_ALERT_COLOR
  if (errorRate > 0) return ERROR_ALERT_COLOR
  if (discardRate > 0) return theme.alert.warn
  if (pct !== null) return utilColor(pct)
  return fallback
}

export interface RackTelemetryPrevOrder {
  links?: readonly string[]
  outgoingTrunks?: readonly string[]
}

/**
 * Aggregate live bandwidth across an entire rack: per-device totals (including mirrored servers
 * and de-duplicated passive patch panels), grouped outgoing trunks with patch-panel resolution,
 * sorted links, and non-double-counted rack boundary totals.
 */
interface StaticCableTraceCache {
  docTraceCables: TraceCable[]
  pairs: Map<string, string>
  paths: Map<string, ReturnType<typeof buildCablePath>>
}

const rackCableTraceCache = new WeakMap<readonly SiteCable[], StaticCableTraceCache>()

function getStaticCableTraceCache(allSiteCables: readonly SiteCable[]): StaticCableTraceCache {
  let cached = rackCableTraceCache.get(allSiteCables)
  if (cached) return cached
  const docTraceCables = documentedOnly(allSiteCables as SiteCable[]) as unknown as TraceCable[]
  const pairs = extractFrontRearPairs(docTraceCables)
  cached = { docTraceCables, pairs, paths: new Map() }
  rackCableTraceCache.set(allSiteCables, cached)
  return cached
}

export function summarizeRackTelemetry(
  rack: SiteRack,
  allSiteCables: SiteCable[],
  telemetry: SiteTelemetry | undefined,
  prevOrder?: RackTelemetryPrevOrder,
): RackTelemetrySummary {
  const deviceNames = new Set(rack.devices.map((d) => d.name))
  const deviceByName = new Map(rack.devices.map((d) => [d.name, d]))
  const pdus = pduNameSet(rack)
  const dirsByCable = telemetry ? mapCableDirections(telemetry, allSiteCables) : new Map()
  const { docTraceCables, pairs, paths: tracePathCache } = getStaticCableTraceCache(allSiteCables)
  const cachedCablePath = (isPanel: boolean, devName: string, portName: string) => {
    const key = `${isPanel ? 'P' : 'I'}\0${devName}\0${portName}`
    if (tracePathCache.has(key)) return tracePathCache.get(key)
    const p = isPanel
      ? buildCablePathThrough(docTraceCables, pairs, devName, portName)
      : buildCablePath(docTraceCables, pairs, devName, portName)
    tracePathCache.set(key, p)
    return p
  }

  const links: RackLinkRow[] = []

  // Per-device accumulators; pairKeys dedupes front/rear pass-through ports on passive patch panels
  const devAcc = new Map<
    string,
    {
      rx: number | null
      tx: number | null
      maxPct: number | null
      downCount: number
      errorRate: number
      discardRate: number
      monitored: number
      staleCount: number
      total: number
      seenPassThrough: Set<string>
    }
  >()
  const ensureAcc = (name: string) => {
    let a = devAcc.get(name)
    if (!a) {
      a = {
        rx: null,
        tx: null,
        maxPct: null,
        downCount: 0,
        errorRate: 0,
        discardRate: 0,
        monitored: 0,
        staleCount: 0,
        total: 0,
        seenPassThrough: new Set(),
      }
      devAcc.set(name, a)
    }
    return a
  }
  const addDevSample = (
    devName: string,
    portName: string,
    termType: string | undefined,
    pairedPort: string | null | undefined,
    rx: number | null,
    tx: number | null,
    pct: number | null,
    stale: boolean,
    hasReading: boolean,
    errorRate: number,
    isInfraDown: boolean,
    discardRate: number,
  ) => {
    const acc = ensureAcc(devName)
    const isPanel = termType === 'front-port' || termType === 'rear-port'
    if (isPanel) {
      const pairKey = pairedPort
        ? [portName, pairedPort].sort().join('\0')
        : (pairs.get(`${devName}\0${portName}`)
            ? [portName, pairs.get(`${devName}\0${portName}`)!.split('\0')[1]!].sort().join('\0')
            : portName)
      if (acc.seenPassThrough.has(pairKey)) return
      acc.seenPassThrough.add(pairKey)
    }
    acc.total++
    if (!hasReading) return
    acc.monitored++
    if (stale) {
      acc.staleCount++
      return
    }
    if (rx !== null) acc.rx = (acc.rx ?? 0) + rx
    if (tx !== null) acc.tx = (acc.tx ?? 0) + tx
    if (pct !== null) acc.maxPct = Math.max(acc.maxPct ?? 0, pct)
    if (isInfraDown) acc.downCount++
    if (errorRate > 0) acc.errorRate += errorRate
    if (discardRate > 0) acc.discardRate += discardRate
  }

  // Partition rack cables first and process outgoing before intra so passive patch panels
  // orient their pass-through rx/tx consistently from the rack-boundary (rear) side AND
  // intra-rack patch cords in an outgoing chain are already known before processing intra cables.
  const outgoingCables: SiteCable[] = []
  const intraCables: SiteCable[] = []
  for (const c of allSiteCables) {
    if (isPowerCable(c, pdus) || cableMedium(c.type) === 'power') continue
    const cls = classifyCableForRack(c, rack.name, deviceNames)
    if (cls === 'outgoing') outgoingCables.push(c)
    else if (cls === 'intra') intraCables.push(c)
  }

  const outgoingChainPassThroughIds = new Set<string>()

  for (const c of [...outgoingCables, ...intraCables]) {
    const cls = classifyCableForRack(c, rack.name, deviceNames)

    const dirs = dirsByCable.get(c.id)
    const medium = cableMedium(c.type)
    const speedBucket = interfaceSpeedBucket(c.a?.ifaceType ?? c.b?.ifaceType ?? null)
    const described = isDescribedId(c.id)

    if (cls === 'intra') {
      if (!c.a?.deviceName || !c.b?.deviceName) continue
      const rxA = dirs ? dirs.ba.bps : null
      const txA = dirs ? dirs.ab.bps : null
      const pct = dirs ? (dirs.ab.pct === null ? dirs.ba.pct : dirs.ba.pct === null ? dirs.ab.pct : Math.max(dirs.ab.pct, dirs.ba.pct)) : null
      const stale = !!dirs?.stale
      const isDown = !stale && Boolean(dirs?.down)
      const isPassThrough = outgoingChainPassThroughIds.has(c.id)
      const touchesEndHost =
        isEndHostDevice(deviceByName.get(c.a.deviceName)) || isEndHostDevice(deviceByName.get(c.b.deviceName))
      // Intra-rack server access ports that are powered off stay static crimson (no blinking alarm)
      const isInfraDown = isDown && (isPassThrough || !touchesEndHost)
      const errorRate = !stale && dirs?.errorRate && dirs.errorRate > 0 ? dirs.errorRate : 0
      const discardRate = !stale && dirs?.discardRate && dirs.discardRate > 0 ? dirs.discardRate : 0

      addDevSample(c.a.deviceName, c.a.name, c.a.termType, c.a.pairedPort, rxA, txA, pct, stale, !!dirs, errorRate, isInfraDown, discardRate)
      addDevSample(c.b.deviceName, c.b.name, c.b.termType, c.b.pairedPort, txA, rxA, pct, stale, !!dirs, errorRate, isInfraDown, discardRate)

      const kind = classifyCableKind(c.a.name) === 'mgmt' || classifyCableKind(c.b.name) === 'mgmt' ? 'mgmt' : 'data'
      const staticColor = kind === 'mgmt' ? theme.cable.mgmt : c.color ? `#${c.color}` : theme.cable.medium[medium]
      links.push({
        cableId: c.id,
        scope: 'intra',
        localDevice: c.a.deviceName,
        localPort: c.a.name,
        remoteDevice: c.b.deviceName,
        remotePort: c.b.name,
        remoteRack: rack.name,
        viaLabel: null,
        resolvedRemoteDevice: c.b.deviceName,
        resolvedRemoteRack: rack.name,
        chainCableIds: [c.id],
        kind,
        medium,
        speedBucket,
        described,
        rxBps: rxA,
        txBps: txA,
        pct,
        stale,
        isDown,
        isInfraDown,
        errorRate,
        discardRate,
        color: dirs ? rateColor(pct, stale, theme.cable.up, errorRate, isDown, discardRate) : staticColor,
      })
    } else {
      const aLocal = belongsToRack(c.a, rack.name, deviceNames)
      const local = aLocal ? c.a : c.b
      const remote = aLocal ? c.b : c.a
      if (!local?.deviceName) continue

      const rx = dirs ? (aLocal ? dirs.ba.bps : dirs.ab.bps) : null
      const tx = dirs ? (aLocal ? dirs.ab.bps : dirs.ba.bps) : null
      const pct = dirs ? (dirs.ab.pct === null ? dirs.ba.pct : dirs.ba.pct === null ? dirs.ab.pct : Math.max(dirs.ab.pct, dirs.ba.pct)) : null
      const stale = !!dirs?.stale
      const isDown = !stale && Boolean(dirs?.down)
      const isInfraDown = isDown
      const errorRate = !stale && dirs?.errorRate && dirs.errorRate > 0 ? dirs.errorRate : 0
      const discardRate = !stale && dirs?.discardRate && dirs.discardRate > 0 ? dirs.discardRate : 0

      addDevSample(local.deviceName, local.name, local.termType, local.pairedPort, rx, tx, pct, stale, !!dirs, errorRate, isInfraDown, discardRate)

      // Resolve end-to-end trace through patch panels so outgoing trunks display real far-end & chain IDs
      let viaLabel: string | null = null
      let resolvedRemoteDevice = remote?.deviceName ?? null
      let resolvedRemoteRack = remote?.rackName ?? null
      let chainCableIds = [c.id]
      let resolvedSpeed = speedBucket

      if (!described && (local.termType === 'front-port' || local.termType === 'rear-port' || remote?.termType === 'front-port' || remote?.termType === 'rear-port')) {
        const isPanel = local.termType === 'front-port' || local.termType === 'rear-port'
        const trace = cachedCablePath(isPanel, local.deviceName, local.name)
        if (trace) {
          chainCableIds = trace.cableIds
          for (const cid of chainCableIds) {
            if (cid !== c.id) outgoingChainPassThroughIds.add(cid)
          }
          const firstHop = trace.hops[0]
          const lastHop = trace.hops[trace.hops.length - 1]
          const farHop = firstHop?.rackName === rack.name ? lastHop : firstHop
          const nearHop = farHop === lastHop ? firstHop : lastHop
          if (farHop?.deviceName && farHop.rackName !== rack.name) {
            resolvedRemoteDevice = farHop.deviceName
            resolvedRemoteRack = farHop.rackName
          }
          if (nearHop?.deviceName && nearHop.deviceName !== local.deviceName) {
            viaLabel = `${nearHop.deviceName} → ${local.deviceName}`
          } else if (trace.panelCount > 0) {
            viaLabel = `via ${local.deviceName}`
          }
          if (!resolvedSpeed) {
            for (const cid of trace.cableIds) {
              const tc = allSiteCables.find((x) => x.id === cid)
              const b = interfaceSpeedBucket(tc?.a?.ifaceType ?? tc?.b?.ifaceType ?? null)
              if (b) {
                resolvedSpeed = b
                break
              }
            }
          }
        }
      }

      const kind = classifyCableKind(local.name) === 'mgmt' ? 'mgmt' : 'data'
      const staticColor = kind === 'mgmt' ? theme.cable.mgmt : c.color ? `#${c.color}` : theme.cable.medium[medium]
      links.push({
        cableId: c.id,
        scope: 'outgoing',
        localDevice: local.deviceName,
        localPort: local.name,
        remoteDevice: remote?.deviceName ?? null,
        remotePort: remote?.name ?? null,
        remoteRack: remote?.rackName ?? null,
        viaLabel,
        resolvedRemoteDevice,
        resolvedRemoteRack,
        chainCableIds,
        kind,
        medium,
        speedBucket: resolvedSpeed,
        described,
        rxBps: rx,
        txBps: tx,
        pct,
        stale,
        isDown,
        isInfraDown,
        errorRate,
        discardRate,
        color: dirs ? rateColor(pct, stale, theme.cable.up, errorRate, isDown, discardRate) : staticColor,
      })
    }
  }

  // Sort links: infra-down first, then actively erroring, then discarding, then busiest, then outgoing ahead of intra
  const sortedLinks = sortWithLoadHysteresis(links, {
    idOf: (l) => l.cableId,
    severityOf: (l) => (l.isInfraDown ? 3 : l.errorRate > 0 ? 2 : l.discardRate > 0 ? 1 : 0),
    loadOf: (l) => peakBps(l.rxBps, l.txBps),
    tieBreak: (a, b) =>
      b.errorRate - a.errorRate ||
      (a.scope !== b.scope ? (a.scope === 'outgoing' ? -1 : 1) : 0) ||
      a.localDevice.localeCompare(b.localDevice) ||
      a.localPort.localeCompare(b.localPort) ||
      a.cableId.localeCompare(b.cableId),
    prevOrder: prevOrder?.links,
  })
  links.splice(0, links.length, ...sortedLinks)

  // Group outgoing links into trunks per destination rack / circuit so multiple ToR switches
  // uplinking to the same spine/distribution rack merge into one clean trunk bundle.
  const trunkMap = new Map<string, RackLinkRow[]>()
  for (const lk of links) {
    if (lk.scope !== 'outgoing') continue
    const destKey = lk.resolvedRemoteRack ?? lk.remoteRack ?? lk.remotePort ?? 'dangling'
    const arr = trunkMap.get(destKey)
    if (arr) arr.push(lk)
    else trunkMap.set(destKey, [lk])
  }

  const outgoingTrunks: OutgoingTrunkGroup[] = [...trunkMap.entries()].map(([id, rows]) => {
    const first = rows[0]!
    let rx: number | null = null
    let tx: number | null = null
    let maxPct: number | null = null
    let downCount = 0
    let errorRate = 0
    let discardRate = 0
    let hasLive = false
    let staleCount = 0
    const chainSet = new Set<string>()
    const localDevSet = new Set<string>()
    const remoteDevSet = new Set<string>()
    for (const r of rows) {
      localDevSet.add(r.localDevice)
      const rd = r.resolvedRemoteDevice ?? r.remoteDevice
      if (rd) remoteDevSet.add(rd)
      for (const cid of r.chainCableIds) chainSet.add(cid)
      if (r.stale) {
        staleCount++
        continue
      }
      if (r.rxBps !== null || r.txBps !== null || r.isDown || r.errorRate > 0 || r.discardRate > 0) hasLive = true
      if (r.rxBps !== null) rx = (rx ?? 0) + r.rxBps
      if (r.txBps !== null) tx = (tx ?? 0) + r.txBps
      if (r.pct !== null) maxPct = Math.max(maxPct ?? 0, r.pct)
      if (r.isDown) downCount++
      if (r.errorRate > 0) errorRate += r.errorRate
      if (r.discardRate > 0) discardRate += r.discardRate
    }
    const allStale = staleCount > 0 && !hasLive && staleCount === rows.length
    const destRack = first.resolvedRemoteRack ?? first.remoteRack
    const remoteDevs = [...remoteDevSet]
    const destLabel = destRack
      ? remoteDevs.length > 0
        ? `${destRack} / ${remoteDevs[0]}${remoteDevs.length > 1 ? ` +${remoteDevs.length - 1}` : ''}`
        : destRack
      : first.remotePort
        ? `circuit / ${first.remotePort}`
        : '(dangling)'
    const color = hasLive || allStale
      ? rateColor(maxPct, allStale, theme.cable.up, errorRate, downCount > 0, discardRate)
      : first.color
    const localDevices = [...localDevSet]
    return {
      id,
      localDevice: localDevices[0]!,
      localDevices,
      destRack,
      destLabel,
      viaLabel: first.viaLabel,
      count: rows.length,
      speedBucket: rows.find((r) => r.speedBucket)?.speedBucket ?? null,
      medium: first.medium,
      rxBps: rx,
      txBps: tx,
      pct: maxPct,
      stale: allStale,
      downCount,
      errorRate,
      discardRate,
      color,
      cableIds: rows.map((r) => r.cableId),
      chainCableIds: [...chainSet],
    }
  })

  const sortedOutgoingTrunks = sortWithLoadHysteresis(outgoingTrunks, {
    idOf: (t) => t.id,
    severityOf: (t) =>
      t.downCount > 0 ? 1000 + t.downCount : t.errorRate > 0 ? 2 : t.discardRate > 0 ? 1 : 0,
    loadOf: (t) => peakBps(t.rxBps, t.txBps),
    tieBreak: (a, b) => b.errorRate - a.errorRate || b.count - a.count || a.id.localeCompare(b.id),
    prevOrder: prevOrder?.outgoingTrunks,
  })
  outgoingTrunks.splice(0, outgoingTrunks.length, ...sortedOutgoingTrunks)

  // Build per-device summary map
  const byDevice = new Map<string, DeviceLiveSummary>()
  for (const d of rack.devices) {
    const acc = devAcc.get(d.name)
    if (!acc) {
      byDevice.set(d.name, {
        rxBps: null,
        txBps: null,
        maxPct: null,
        stale: false,
        monitoredPorts: 0,
        totalPorts: 0,
        downCount: 0,
        errorRate: 0,
        discardRate: 0,
        color: null,
      })
      continue
    }
    const allStale = acc.monitored > 0 && acc.staleCount === acc.monitored
    const hasRates = acc.rx !== null || acc.tx !== null
    const color = allStale
      ? theme.heatmap.noData
      : acc.downCount > 0
        ? DOWN_ALERT_COLOR
        : acc.errorRate > 0
          ? ERROR_ALERT_COLOR
          : acc.discardRate > 0
            ? theme.alert.warn
            : acc.maxPct !== null
              ? utilColor(acc.maxPct)
              : hasRates
                ? theme.cable.up
                : null
    byDevice.set(d.name, {
      rxBps: acc.rx,
      txBps: acc.tx,
      maxPct: acc.maxPct,
      stale: allStale,
      monitoredPorts: acc.monitored,
      totalPorts: acc.total,
      downCount: acc.downCount,
      errorRate: acc.errorRate,
      discardRate: acc.discardRate,
      color,
    })
  }

  // Rack boundary total: sum outgoing trunks (avoids double-counting intra-rack leaf<->server);
  // fall back to intra-rack links only if the rack has no outgoing links with telemetry.
  const boundaryRows = outgoingTrunks.some(
    (t) => t.rxBps !== null || t.txBps !== null || t.stale || t.downCount > 0 || t.errorRate > 0 || t.discardRate > 0,
  )
    ? outgoingTrunks
    : links.filter((l) => l.scope === 'intra')
  let totalRx: number | null = null
  let totalTx: number | null = null
  let peakPct: number | null = null
  let anyLive = false
  let anyStale = false
  for (const r of boundaryRows) {
    if (r.stale) {
      anyStale = true
      continue
    }
    const rDown = 'downCount' in r ? r.downCount > 0 : r.isDown
    if (r.rxBps !== null || r.txBps !== null || rDown || r.errorRate > 0 || r.discardRate > 0) anyLive = true
    if (r.rxBps !== null) totalRx = (totalRx ?? 0) + r.rxBps
    if (r.txBps !== null) totalTx = (totalTx ?? 0) + r.txBps
    if (r.pct !== null) peakPct = Math.max(peakPct ?? 0, r.pct)
  }

  // Deduplicate pass-through intra-rack patch cords already counted on their outgoing trunk
  for (const trk of outgoingTrunks) {
    const trunkCableSet = new Set(trk.cableIds)
    for (const cid of trk.chainCableIds) {
      if (!trunkCableSet.has(cid)) outgoingChainPassThroughIds.add(cid)
    }
  }
  const uniqueDownLinks = links.filter((l) => !l.stale && l.isInfraDown && !outgoingChainPassThroughIds.has(l.cableId))
  const uniqueErrorLinks = links.filter((l) => !l.stale && l.errorRate > 0 && !outgoingChainPassThroughIds.has(l.cableId))
  const uniqueDiscardLinks = links.filter((l) => !l.stale && l.discardRate > 0 && !outgoingChainPassThroughIds.has(l.cableId))
  const totalErrorCount = uniqueErrorLinks.length
  const totalErrorRate = uniqueErrorLinks.reduce((sum, l) => sum + l.errorRate, 0)

  return {
    byDevice,
    outgoingTrunks,
    links,
    rackTotal: {
      rxBps: totalRx,
      txBps: totalTx,
      peakPct,
      stale: !anyLive && anyStale,
      hasLive: anyLive || anyStale,
      downCount: uniqueDownLinks.length,
      errorCount: totalErrorCount,
      errorRate: totalErrorRate,
      discardCount: uniqueDiscardLinks.length,
    },
  }
}

/**
 * Rack hover tooltip rows for ANY device: includes both documented and described cables,
 * sorted busiest live bandwidth first (skipping power cords), with "+N more" truncation.
 */
export function deviceTooltipRows(
  cables: SiteCable[],
  deviceName: string,
  telemetry: SiteTelemetry | undefined,
  max = 5,
): string[] {
  const dirs = telemetry ? mapCableDirections(telemetry, cables) : new Map()
  const cableById = new Map(cables.map((c) => [c.id, c]))
  const links = getCablesForDevice(cables, deviceName).filter((l) => {
    const raw = cableById.get(l.cableId)
    if (!raw) return false
    if (cableMedium(raw.type) === 'power') return false
    if (raw.a?.kind === 'powerfeed' || raw.b?.kind === 'powerfeed') return false
    if (/^(psu|outlet)/i.test(l.interfaceName)) return false
    return true
  })

  const scored = links.map((l) => {
    const raw = cableById.get(l.cableId)
    const d = dirs.get(l.cableId)
    let live: LiveIface | undefined
    if (d && raw) {
      const isA = raw.a?.deviceName === deviceName
      live = {
        rxBps: isA ? d.ba.bps : d.ab.bps,
        txBps: isA ? d.ab.bps : d.ba.bps,
        capacityBps: d.capacityBps,
        stale: d.stale,
        ...(d.down ? { operState: 'DOWN' } : {}),
        ...(d.errorRate && d.errorRate > 0 ? { rxErrorsRate: d.errorRate } : {}),
        ...(d.discardRate && d.discardRate > 0 ? { txDiscardsRate: d.discardRate } : {}),
      }
    } else {
      live = portLive(telemetry, deviceName, l)
    }
    const fmt = ifaceLive(live)
    const alertBoost =
      live && !live.stale && !isPortAdminDown(live.adminState) && isPortOperDown(live.operState, live.adminState)
        ? 1e15
        : live && !live.stale && activeErrorRate(live) > 0
          ? 1e14
          : 0
    const score = live && !live.stale ? alertBoost + Math.max(live.rxBps ?? 0, live.txBps ?? 0) : -1
    const arrow = isDescribedId(l.cableId) ? '⇢' : '→'
    const peer = l.remoteDeviceName
      ? `${l.remoteDeviceName}:${l.remoteInterfaceName ?? '?'}`
      : (l.remoteInterfaceName ?? '?')
    return { score, text: `${l.interfaceName} ${arrow} ${peer}${fmt ? ` ${fmt.text}` : ''}` }
  })

  scored.sort((a, b) => b.score - a.score)
  const rows = scored.slice(0, max).map((s) => s.text)
  return scored.length > max ? [...rows, `+${scored.length - max} more`] : rows
}

/** Structured tooltip content for directly hovering a 3D cable. */
export function formatCableTooltip(link: RackLinkRow): {
  title: string
  meta: string
  rate: string | null
  alert: string | null
  alertSeverity?: 'down' | 'error' | 'warn'
  color: string
} {
  const peer = link.resolvedRemoteDevice
    ? `${link.resolvedRemoteRack && link.scope === 'outgoing' ? `${link.resolvedRemoteRack} / ` : ''}${link.resolvedRemoteDevice}${link.remotePort && link.resolvedRemoteDevice === link.remoteDevice ? `:${link.remotePort}` : ''}`
    : (link.remotePort ?? '(dangling)')
  const title = `${link.localDevice}:${link.localPort} ⇄ ${peer}`
  const metaParts: string[] = []
  if (link.speedBucket) metaParts.push(link.speedBucket)
  metaParts.push(link.described ? 'described' : link.medium)
  if (link.viaLabel) metaParts.push(link.viaLabel)
  const meta = metaParts.join(' · ')

  let rate: string | null = null
  if (link.stale) {
    rate = 'stale'
  } else if (link.rxBps !== null || link.txBps !== null) {
    const rx = formatBps(link.rxBps ?? 0)
    const tx = formatBps(link.txBps ?? 0)
    rate = `↓${rx} ↑${tx}${link.pct !== null ? ` · ${formatPct(link.pct)}%` : ''}`
  }

  const alert = !link.stale && link.isDown
    ? 'Link DOWN'
    : !link.stale && link.errorRate > 0
      ? `Active errors (${formatErrorRateCompact(link.errorRate)})`
      : !link.stale && link.discardRate > 0
        ? `Active discards (${formatDiscardRateCompact(link.discardRate)})`
        : null
  const alertSeverity = !link.stale && link.isDown
    ? ('down' as const)
    : !link.stale && link.errorRate > 0
      ? ('error' as const)
      : !link.stale && link.discardRate > 0
        ? ('warn' as const)
        : undefined

  return { title, meta, rate, alert, ...(alertSeverity ? { alertSeverity } : {}), color: link.color }
}
