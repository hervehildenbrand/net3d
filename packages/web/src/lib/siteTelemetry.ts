import {
  cableMedium,
  circuitActiveErrorRate,
  circuitBfdStatus,
  circuitCritOpticAlert,
  classifyCableKind,
  commitRateToSpeedBucket,
  compactBps,
  compassBearing,
  formatBps,
  formatDiscardRateCompact,
  formatErrorRateCompact,
  interfaceSpeedBucket,
  isBgpStubDown,
  isExpectedAsymmetricIsisPair,
  isPortOperDown,
  lineDownInfo,
  mapCableDirections,
  maxSeverity,
  naturalCompare,
  shortName,
  speedBucketToWidth,
  type BgpExternalStub,
  type CableMedium,
  type CircuitGroup,
  type CircuitLive,
  type EthSpeedBucket,
  type LinkHealthSeverity,
  type LldpCableSegment,
  type LogicalEdge,
  type LogicalGraph,
  type SiteCircuit,
  type SiteTelemetry,
  type SpeedBucket,
} from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import type { SiteCable, SiteRack } from '../hooks/useSiteDetail'
import type { ArcLine, LinkEnd } from '../map/arcLines'
import { stubActiveErrorRate, stubBfdDown, stubCritOpticAlert } from '../map/bgpStubs'
import type { SiteLens } from '../store/useAppStore'
import { theme } from '../theme'
import {
  dirLive,
  DOWN_ALERT_COLOR,
  ERROR_ALERT_COLOR,
  formatPct,
  utilColor,
  type DirGroup,
} from './liveTelemetry'
import { rackPowerLoad } from './powerOverlay'
import { sortWithLoadHysteresis } from './stableSort'

export interface SiteInternalMember {
  cableId: string
  /** Oriented from rackA -> rackB. */
  deviceA: string
  portA: string
  deviceB: string
  portB: string
  speedBucket: EthSpeedBucket | null
  medium: CableMedium
  kind: 'data' | 'mgmt'
  lldpOnly: boolean
  abBps: number | null
  baBps: number | null
  pct: number | null
  stale: boolean
  isDown: boolean
  errorRate: number
  discardRate: number
  color: string
}

export interface SiteInternalTrunk {
  /** Stable key: `int:<rackA>|<rackB>` with rackA < rackB. */
  key: string
  rackA: string
  rackB: string
  rackIdA: string
  rackIdB: string
  locationA: string
  locationB: string
  isCrossRoom: boolean
  cableIds: string[]
  count: number
  hasLldp: boolean
  speedBucket: EthSpeedBucket | null
  medium: CableMedium
  /** Summed fresh traffic leaving rackA -> rackB. */
  abBps: number | null
  /** Summed fresh traffic leaving rackB -> rackA. */
  baBps: number | null
  peakBps: number | null
  pct: number | null
  stale: boolean
  downCount: number
  errorRate: number
  discardRate: number
  color: string
  members: SiteInternalMember[]
  /** Deduplicated `device:iface` targets oriented rackA -> rackB for Prometheus history. */
  historyTargets: string[]
}

export interface SiteCorridorSummary {
  /** Stable key: `cor:<locA>|<locB>` with locA < locB. */
  key: string
  locA: string
  locB: string
  trunkKeys: string[]
  rackIds: string[]
  linkCount: number
  speedBucket: EthSpeedBucket | null
  abBps: number | null
  baBps: number | null
  peakBps: number | null
  pct: number | null
  stale: boolean
  downCount: number
  errorRate: number
  discardRate: number
  color: string
}

export interface SiteDcLinkSummary {
  /** Stable key: `dc:<peerName>`. */
  key: string
  peerName: string
  bearingDeg: number | null
  count: number
  bucket: SpeedBucket
  commitRateKbps: number | null
  circuits: SiteCircuit[]
  cids: string[]
  borderRackIds: string[]
  borderRackNames: string[]
  localRouters: string[]
  out: DirGroup | null
  in: DirGroup | null
  peakPct: number | null
  stale: boolean
  errorRate: number
  isDown: boolean
  downBadgeLabel: string | null
  bfdDown: boolean
  critOpticLabel: string | null
  severity: LinkHealthSeverity
  alerts: string[]
  color: string
  /** Ready-to-render ArcLine for opening the existing LinkDetailPanel directly from Site View. */
  arcLine: ArcLine
}

export interface SiteBgpSummary {
  key: string
  stub: BgpExternalStub
  rackIds: string[]
  rackNames: string[]
  rxBps: number | null
  txBps: number | null
  pct: number | null
  errorRate: number
  isDown: boolean
  bfdDown: boolean
  critOpticLabel: string | null
  color: string
}

export interface SiteRackSummary {
  rackId: string
  rackName: string
  location: string
  deviceCount: number
  activeDeviceCount: number
  usedU: number
  uHeight: number
  powerW: number
  hasDcLink: boolean
  hasBgp: boolean
  dcPeers: string[]
  internalTrunkCount: number
  topPeers: string[]
  rxBps: number | null
  txBps: number | null
  maxPct: number | null
  stale: boolean
  downCount: number
  errorRate: number
  discardRate: number
  color: string | null
}

export interface SiteTelemetryTotals {
  rackCount: number
  deviceCount: number
  activeDeviceCount: number
  usedU: number
  totalU: number
  totalPowerW: number
  dcCount: number
  dcOutBps: number | null
  dcInBps: number | null
  dcPeakPct: number | null
  dcAlertCount: number
  dcCritCount: number
  dcDownCount: number
  internalTrunkCount: number
  internalLinkCount: number
  internalBps: number | null
  internalPeakPct: number | null
  internalDownCount: number
  internalErrorCount: number
  internalDiscardCount: number
  bgpScrubActiveCount: number
  bgpDownCount: number
  bgpAlertCount: number
  hasLive: boolean
  stale: boolean
}

export interface SiteTelemetrySummary {
  siteName: string
  byRack: Map<string, SiteRackSummary>
  internalTrunks: SiteInternalTrunk[]
  corridors: SiteCorridorSummary[]
  dcLinks: SiteDcLinkSummary[]
  bgpLinks: SiteBgpSummary[]
  totals: SiteTelemetryTotals
}

export interface SiteTelemetryPrevOrder {
  internalTrunks?: readonly string[]
  corridors?: readonly string[]
  dcLinks?: readonly string[]
  bgpLinks?: readonly string[]
}

export interface SummarizeSiteInput {
  siteName: string
  sites: readonly Site[]
  racks: readonly SiteRack[]
  cables: readonly SiteCable[]
  lldpSegments: readonly LldpCableSegment[]
  circuitGroups: readonly CircuitGroup[]
  circuitLive?: Map<string, CircuitLive>
  telemetry?: SiteTelemetry
  bgpStubs?: readonly BgpExternalStub[]
  backboneGraph?: LogicalGraph | null
  prevOrder?: SiteTelemetryPrevOrder
}

const SPEED_RANK: Record<EthSpeedBucket, number> = {
  '1G': 1,
  '10G': 2,
  '25G': 3,
  '40G': 4,
  '100G': 5,
  '400G': 6,
}

const SEV_RANK: Record<LinkHealthSeverity, number> = { ok: 0, warn: 1, crit: 2 }

function maxSpeedBucket(a: EthSpeedBucket | null, b: EthSpeedBucket | null): EthSpeedBucket | null {
  if (!a) return b
  if (!b) return a
  return SPEED_RANK[b] > SPEED_RANK[a] ? b : a
}

function isPowerSiteCable(c: SiteCable): boolean {
  if (cableMedium(c.type) === 'power') return true
  if (c.a?.kind === 'powerfeed' || c.b?.kind === 'powerfeed') return true
  return false
}

function linkColor(
  pct: number | null,
  stale: boolean,
  errorRate: number,
  fallback: string,
  hasLive: boolean,
  isDown = false,
  discardRate = 0,
): string {
  if (isDown) return DOWN_ALERT_COLOR
  if (errorRate > 0) return ERROR_ALERT_COLOR
  if (discardRate > 0) return theme.alert.warn
  if (stale && !hasLive) return theme.heatmap.noData
  if (pct !== null) return utilColor(pct)
  return hasLive ? theme.cable.up : fallback
}

const MAX_HISTORY_TARGETS = 12

function findBackboneEdgesForCids(
  graph: LogicalGraph | null | undefined,
  cids: readonly string[],
  siteName: string,
  peerName: string,
): LogicalEdge[] {
  if (!graph) return []
  const cidSet = new Set(cids)
  const siteOf = new Map<string, string>()
  for (const n of graph.nodes) {
    if (n.siteName) siteOf.set(n.id, n.siteName)
  }
  const matched: LogicalEdge[] = []
  for (const edge of graph.edges) {
    const byCid = edge.members.some((m) => cidSet.has(m.id))
    const sa = siteOf.get(edge.a)
    const sz = siteOf.get(edge.b)
    const bySitePair = (sa === siteName && sz === peerName) || (sa === peerName && sz === siteName)
    if (byCid || bySitePair) matched.push(edge)
  }
  return matched
}

function buildDcArcLine(
  siteName: string,
  peerName: string,
  group: CircuitGroup,
  edges: readonly LogicalEdge[],
  graph: LogicalGraph | null | undefined,
): ArcLine {
  const circuits = group.circuits ?? []
  const cids = circuits.map((c) => c.cid)
  const bucket = commitRateToSpeedBucket(group.maxCommitRate ?? null)
  const weight = Math.max(speedBucketToWidth(bucket), 2)

  let metric: { a: number | null; z: number | null } | null = null
  let isisAsymmetric = false
  let isisOneWay = false
  let isisUpSince: string | null = null
  let lldpUnconfirmed = false
  let srLabel: string | null = null
  const rows: string[] = []
  const ends: LinkEnd[] = []
  const seenEndIds = new Set<string>()

  const siteOf = new Map<string, string>()
  const nodeById = new Map((graph?.nodes ?? []).map((n) => [n.id, n]))
  for (const n of graph?.nodes ?? []) {
    if (n.siteName) siteOf.set(n.id, n.siteName)
  }

  for (const edge of edges) {
    const edgeFlipped = siteOf.get(edge.a) === peerName
    if (edge.isisMetric) {
      const m = edgeFlipped
        ? { a: edge.isisMetric.b, z: edge.isisMetric.a }
        : { a: edge.isisMetric.a, z: edge.isisMetric.b }
      if (!metric) metric = m
      const nodeA = nodeById.get(edge.a)
      const nodeB = nodeById.get(edge.b)
      const expectedAsymmetric = isExpectedAsymmetricIsisPair(nodeA?.device?.roleName, nodeB?.device?.roleName)
      if (!expectedAsymmetric && m.a !== null && m.z !== null && m.a !== m.z) isisAsymmetric = true
    }
    if (edge.isisOneWay) isisOneWay = true
    if (edge.isisUpSince && (!isisUpSince || edge.isisUpSince > isisUpSince)) {
      isisUpSince = edge.isisUpSince
    }
    if (edge.lldpUnconfirmed) lldpUnconfirmed = true
    if (edge.layers.sr?.label && !srLabel) srLabel = edge.layers.sr.label

    const pushRow = (r: string) => {
      if (!rows.includes(r)) rows.push(r)
    }
    if (edge.layers.isis) {
      pushRow(`IS-IS ${edge.layers.isis.up}/${edge.layers.isis.total}${edge.layers.isis.label ? ` · ${edge.layers.isis.label}` : ''}`)
    }
    if (edge.layers.ospf) {
      pushRow(`OSPF ${edge.layers.ospf.up}/${edge.layers.ospf.total}${edge.layers.ospf.label ? ` · ${edge.layers.ospf.label}` : ''}`)
    }
    if (edge.layers.sr) {
      pushRow(`SR ${edge.layers.sr.up}/${edge.layers.sr.total}${edge.layers.sr.label ? ` · ${edge.layers.sr.label}` : ''}`)
    }
    for (const m of edge.members) {
      if (seenEndIds.has(m.id)) continue
      seenEndIds.add(m.id)
      const aStr = m.a?.deviceName ? `${m.a.deviceName} ${m.a.name}`.trim() : null
      const bStr = m.b?.deviceName ? `${m.b.deviceName} ${m.b.name}`.trim() : null
      const maSite = siteOf.get(m.a?.deviceName ?? '')
      const mbSite = siteOf.get(m.b?.deviceName ?? '')
      // Orient each member strictly by its own endpoints' site membership (not edge.a/edge.b)
      if (maSite === siteName || mbSite === peerName) {
        ends.push({ id: m.id, a: aStr, z: bStr })
      } else if (maSite === peerName || mbSite === siteName) {
        ends.push({ id: m.id, a: bStr, z: aStr })
      } else {
        ends.push(edgeFlipped ? { id: m.id, a: bStr, z: aStr } : { id: m.id, a: aStr, z: bStr })
      }
    }
  }

  return {
    key: `dc:${peerName}`,
    siteA: siteName,
    siteZ: peerName,
    title: `${siteName} ↔ ${peerName} — ${group.count} circuit${group.count === 1 ? '' : 's'}`,
    positions: [],
    halves: { a: [], z: [], mid: [0, 0], midIndex: 0, aLabel: [0, 0], zLabel: [0, 0] },
    paths: { whole: [], a: [], z: [] },
    weight,
    opacity: 0.85,
    circuits,
    cids,
    dashed: isisOneWay,
    stale: false,
    rows,
    ends,
    metric,
    ...(isisUpSince ? { isisUpSince } : {}),
    ...(isisAsymmetric ? { isisAsymmetric: true } : {}),
    ...(isisOneWay ? { isisOneWay: true } : {}),
    ...(lldpUnconfirmed ? { lldpUnconfirmed: true } : {}),
    ...(srLabel ? { srLabel } : {}),
  }
}

/**
 * Pure site-wide live telemetry, internal rack-to-rack trunk, room-corridor, DC gateway,
 * and external BGP aggregator driving the 3D Physical Site View and docked SiteLivePanel.
 */
const rackPowerCache = new WeakMap<readonly SiteCable[], WeakMap<SiteRack, number>>()

function cachedRackPowerW(rack: SiteRack, cables: readonly SiteCable[]): number {
  let byRack = rackPowerCache.get(cables)
  if (!byRack) {
    byRack = new WeakMap()
    rackPowerCache.set(cables, byRack)
  }
  const hit = byRack.get(rack)
  if (hit !== undefined) return hit
  const w = rackPowerLoad(rack, cables as SiteCable[]).totalW
  byRack.set(rack, w)
  return w
}

export function summarizeSiteTelemetry(input: SummarizeSiteInput): SiteTelemetrySummary {
  const {
    siteName,
    sites,
    racks,
    cables,
    lldpSegments,
    circuitGroups,
    circuitLive,
    telemetry,
    bgpStubs = [],
    backboneGraph,
    prevOrder,
  } = input

  const rackByName = new Map<string, SiteRack>()
  const rackById = new Map<string, SiteRack>()
  const rackByDevice = new Map<string, SiteRack>()
  const rackByShortDevice = new Map<string, SiteRack>()

  for (const r of racks) {
    rackByName.set(r.name, r)
    rackById.set(r.id, r)
    for (const d of r.devices) {
      rackByDevice.set(d.name, r)
      rackByShortDevice.set(shortName(d.name), r)
    }
  }

  const dirsByCable = telemetry ? mapCableDirections(telemetry, cables as SiteCable[]) : new Map()

  // ── 1. Internal inter-rack trunks (documented + LLDP-discovered) ─────────
  interface TrunkAcc {
    rackA: SiteRack
    rackB: SiteRack
    cableIds: string[]
    members: SiteInternalMember[]
    memberHistoryCandidate: Map<string, string>
    hasLldp: boolean
    speedBucket: EthSpeedBucket | null
    medium: CableMedium
    abBps: number | null
    baBps: number | null
    pct: number | null
    freshCount: number
    staleCount: number
    downCount: number
    errorRate: number
    discardRate: number
  }

  const trunkMap = new Map<string, TrunkAcc>()
  const ensureTrunk = (r1: SiteRack, r2: SiteRack): [TrunkAcc, boolean] => {
    const flipped = naturalCompare(r1.name, r2.name) > 0
    const rackA = flipped ? r2 : r1
    const rackB = flipped ? r1 : r2
    const key = `int:${rackA.name}|${rackB.name}`
    let acc = trunkMap.get(key)
    if (!acc) {
      acc = {
        rackA,
        rackB,
        cableIds: [],
        members: [],
        memberHistoryCandidate: new Map(),
        hasLldp: false,
        speedBucket: null,
        medium: 'other',
        abBps: null,
        baBps: null,
        pct: null,
        freshCount: 0,
        staleCount: 0,
        downCount: 0,
        errorRate: 0,
        discardRate: 0,
      }
      trunkMap.set(key, acc)
    }
    return [acc, flipped]
  }

  const circuitRacksByCid = new Map<string, { rackIds: Set<string>; routers: Set<string> }>()
  const recordCircuitAnchor = (cid: string, rack: SiteRack | undefined, routerName: string | null) => {
    let entry = circuitRacksByCid.get(cid)
    if (!entry) {
      entry = { rackIds: new Set(), routers: new Set() }
      circuitRacksByCid.set(cid, entry)
    }
    if (rack) entry.rackIds.add(rack.id)
    if (routerName) entry.routers.add(routerName)
  }

  for (const c of cables) {
    if (isPowerSiteCable(c)) continue

    // Record NetBox circuit termination anchors onto their physical border rack
    if (c.a?.kind === 'circuit' || c.b?.kind === 'circuit') {
      const cEnd = c.a?.kind === 'circuit' ? c.a : c.b!
      const dEnd = c.a?.kind === 'circuit' ? c.b : c.a
      if (cEnd.name && dEnd) {
        const rack =
          (dEnd.rackName ? rackByName.get(dEnd.rackName) : undefined) ??
          (dEnd.deviceName ? rackByDevice.get(dEnd.deviceName) ?? rackByShortDevice.get(shortName(dEnd.deviceName)) : undefined)
        recordCircuitAnchor(cEnd.name, rack, dEnd.deviceName)
      }
      continue
    }

    const rA =
      (c.a?.rackName ? rackByName.get(c.a.rackName) : undefined) ??
      (c.a?.deviceName ? rackByDevice.get(c.a.deviceName) : undefined)
    const rB =
      (c.b?.rackName ? rackByName.get(c.b.rackName) : undefined) ??
      (c.b?.deviceName ? rackByDevice.get(c.b.deviceName) : undefined)
    if (!rA || !rB || rA.id === rB.id) continue

    const [acc, flipped] = ensureTrunk(rA, rB)
    const endA = flipped ? c.b! : c.a!
    const endB = flipped ? c.a! : c.b!
    const dirs = dirsByCable.get(c.id)
    const medium = cableMedium(c.type)
    const speedBucket = interfaceSpeedBucket(endA.ifaceType ?? endB.ifaceType ?? null)
    const kind = classifyCableKind(endA.name) === 'mgmt' || classifyCableKind(endB.name) === 'mgmt' ? 'mgmt' : 'data'

    const abBps = dirs ? (flipped ? dirs.ba.bps : dirs.ab.bps) : null
    const baBps = dirs ? (flipped ? dirs.ab.bps : dirs.ba.bps) : null
    const pct = dirs
      ? dirs.ab.pct === null
        ? dirs.ba.pct
        : dirs.ba.pct === null
          ? dirs.ab.pct
          : Math.max(dirs.ab.pct, dirs.ba.pct)
      : null
    const stale = !!dirs?.stale
    const isDown = !stale && Boolean(dirs?.down)
    const errorRate = !stale && dirs?.errorRate && dirs.errorRate > 0 ? dirs.errorRate : 0
    const discardRate = !stale && dirs?.discardRate && dirs.discardRate > 0 ? dirs.discardRate : 0

    acc.cableIds.push(c.id)
    acc.speedBucket = maxSpeedBucket(acc.speedBucket, speedBucket)
    if (acc.medium === 'other' && medium !== 'other') acc.medium = medium

    if (dirs) {
      if (stale) {
        acc.staleCount++
      } else {
        acc.freshCount++
        if (abBps !== null) acc.abBps = (acc.abBps ?? 0) + abBps
        if (baBps !== null) acc.baBps = (acc.baBps ?? 0) + baBps
        if (pct !== null) acc.pct = Math.max(acc.pct ?? 0, pct)
        if (isDown) acc.downCount++
        acc.errorRate += errorRate
        acc.discardRate += discardRate
      }
    }

    // Prefer the end present in telemetry.devices (not a passive patch panel) so Prometheus finds the series
    const isPanel = (tt?: string) => tt === 'front-port' || tt === 'rear-port'
    const aValid = Boolean(endA.deviceName && !isPanel(endA.termType))
    const bValid = Boolean(endB.deviceName && !isPanel(endB.termType))
    const aMonitored = aValid && Boolean(telemetry?.devices[endA.deviceName!])
    const bMonitored = bValid && Boolean(telemetry?.devices[endB.deviceName!])
    if (aMonitored) {
      acc.memberHistoryCandidate.set(c.id, `${endA.deviceName}:${endA.name}`)
    } else if (bMonitored) {
      acc.memberHistoryCandidate.set(c.id, `~${endB.deviceName}:${endB.name}`)
    } else if (aValid) {
      acc.memberHistoryCandidate.set(c.id, `${endA.deviceName}:${endA.name}`)
    } else if (bValid) {
      acc.memberHistoryCandidate.set(c.id, `~${endB.deviceName}:${endB.name}`)
    }

    const staticCol = kind === 'mgmt' ? theme.cable.mgmt : c.color ? `#${c.color}` : theme.cable.medium[medium]
    acc.members.push({
      cableId: c.id,
      deviceA: endA.deviceName ?? '?',
      portA: endA.name,
      deviceB: endB.deviceName ?? '?',
      portB: endB.name,
      speedBucket,
      medium,
      kind,
      lldpOnly: false,
      abBps,
      baBps,
      pct,
      stale,
      isDown,
      errorRate,
      discardRate,
      color: linkColor(pct, stale, errorRate, staticCol, Boolean(dirs && !stale), isDown, discardRate),
    })
  }

  for (const seg of lldpSegments) {
    if (seg.scope !== 'inter-rack' || !seg.remoteRackId) continue
    const rA = rackById.get(seg.localRackId)
    const rB = rackById.get(seg.remoteRackId)
    if (!rA || !rB || rA.id === rB.id) continue
    const [acc, flipped] = ensureTrunk(rA, rB)
    acc.hasLldp = true
    acc.members.push({
      cableId: seg.id,
      deviceA: flipped ? seg.remoteDeviceName : seg.localDeviceName,
      portA: flipped ? seg.remoteInterface : seg.localInterface,
      deviceB: flipped ? seg.localDeviceName : seg.remoteDeviceName,
      portB: flipped ? seg.localInterface : seg.remoteInterface,
      speedBucket: null,
      medium: 'other',
      kind: 'data',
      lldpOnly: true,
      abBps: null,
      baBps: null,
      pct: null,
      stale: false,
      isDown: false,
      errorRate: 0,
      discardRate: 0,
      color: theme.cable.lldp,
    })
  }

  const internalTrunks: SiteInternalTrunk[] = [...trunkMap.entries()].map(([key, acc]) => {
    const locA = acc.rackA.location ?? 'unassigned'
    const locB = acc.rackB.location ?? 'unassigned'
    const hasLive = acc.freshCount > 0
    const allStale = acc.staleCount > 0 && !hasLive
    const peakBps =
      acc.abBps !== null || acc.baBps !== null ? Math.max(acc.abBps ?? 0, acc.baBps ?? 0) : null
    const staticFallback = acc.cableIds.length === 0 && acc.hasLldp ? theme.cable.lldp : theme.cable.medium[acc.medium]
    acc.members.sort(
      (a, b) =>
        (b.isDown ? 1 : 0) - (a.isDown ? 1 : 0) ||
        (b.errorRate > 0 ? 1 : 0) - (a.errorRate > 0 ? 1 : 0) ||
        (b.discardRate > 0 ? 1 : 0) - (a.discardRate > 0 ? 1 : 0) ||
        Math.max(b.abBps ?? -1, b.baBps ?? -1) - Math.max(a.abBps ?? -1, a.baBps ?? -1) ||
        a.deviceA.localeCompare(b.deviceA),
    )
    // Cap history targets to MAX_HISTORY_TARGETS (12) prioritized by down / erroring / busiest members
    const historyTargets: string[] = []
    const seenTargets = new Set<string>()
    for (const m of acc.members) {
      const t = acc.memberHistoryCandidate.get(m.cableId)
      if (!t || seenTargets.has(t)) continue
      seenTargets.add(t)
      historyTargets.push(t)
      if (historyTargets.length >= MAX_HISTORY_TARGETS) break
    }
    return {
      key,
      rackA: acc.rackA.name,
      rackB: acc.rackB.name,
      rackIdA: acc.rackA.id,
      rackIdB: acc.rackB.id,
      locationA: locA,
      locationB: locB,
      isCrossRoom: locA !== locB,
      cableIds: acc.cableIds,
      count: acc.members.length,
      hasLldp: acc.hasLldp,
      speedBucket: acc.speedBucket,
      medium: acc.medium,
      abBps: acc.abBps,
      baBps: acc.baBps,
      peakBps,
      pct: acc.pct,
      stale: allStale,
      downCount: acc.downCount,
      errorRate: acc.errorRate,
      discardRate: acc.discardRate,
      color: linkColor(acc.pct, allStale, acc.errorRate, staticFallback, hasLive, acc.downCount > 0, acc.discardRate),
      members: acc.members,
      historyTargets,
    }
  })

  const sortedInternalTrunks = sortWithLoadHysteresis(internalTrunks, {
    idOf: (t) => t.key,
    severityOf: (t) => (t.downCount > 0 ? 3 : t.errorRate > 0 ? 2 : t.discardRate > 0 ? 1 : 0),
    loadOf: (t) => t.peakBps ?? -1,
    tieBreak: (a, b) => b.count - a.count || naturalCompare(a.key, b.key),
    prevOrder: prevOrder?.internalTrunks,
  })
  internalTrunks.splice(0, internalTrunks.length, ...sortedInternalTrunks)

  // ── 2. Room-to-Room Corridors (cross-location aggregation for LOD) ───────
  // Iterate trunks in deterministic key order so corMap insertion, trunkKeys, and rackIds
  // never inherit volatile live-bps ordering from internalTrunks.
  const trunksByKey = [...internalTrunks].sort((a, b) => naturalCompare(a.key, b.key))
  interface CorAcc {
    locA: string
    locB: string
    trunkKeys: string[]
    rackIds: Set<string>
    linkCount: number
    speedBucket: EthSpeedBucket | null
    abBps: number | null
    baBps: number | null
    pct: number | null
    hasLive: boolean
    allStale: boolean
    downCount: number
    errorRate: number
    discardRate: number
  }
  const corMap = new Map<string, CorAcc>()
  for (const trk of trunksByKey) {
    if (!trk.isCrossRoom) continue
    const flipped = naturalCompare(trk.locationA, trk.locationB) > 0
    const locA = flipped ? trk.locationB : trk.locationA
    const locB = flipped ? trk.locationA : trk.locationB
    const key = `cor:${locA}|${locB}`
    let c = corMap.get(key)
    if (!c) {
      c = {
        locA,
        locB,
        trunkKeys: [],
        rackIds: new Set(),
        linkCount: 0,
        speedBucket: null,
        abBps: null,
        baBps: null,
        pct: null,
        hasLive: false,
        allStale: true,
        downCount: 0,
        errorRate: 0,
        discardRate: 0,
      }
      corMap.set(key, c)
    }
    c.trunkKeys.push(trk.key)
    c.rackIds.add(trk.rackIdA)
    c.rackIds.add(trk.rackIdB)
    c.linkCount += trk.count
    c.speedBucket = maxSpeedBucket(c.speedBucket, trk.speedBucket)
    const ab = flipped ? trk.baBps : trk.abBps
    const ba = flipped ? trk.abBps : trk.baBps
    if (!trk.stale && (ab !== null || ba !== null || trk.pct !== null || trk.downCount > 0 || trk.errorRate > 0 || trk.discardRate > 0)) {
      c.hasLive = true
      c.allStale = false
    } else if (!trk.stale) {
      c.allStale = false
    }
    if (ab !== null) c.abBps = (c.abBps ?? 0) + ab
    if (ba !== null) c.baBps = (c.baBps ?? 0) + ba
    if (trk.pct !== null) c.pct = Math.max(c.pct ?? 0, trk.pct)
    c.downCount += trk.downCount
    c.errorRate += trk.errorRate
    c.discardRate += trk.discardRate
  }

  const corridors: SiteCorridorSummary[] = [...corMap.entries()].map(([key, c]) => {
    const peakBps = c.abBps !== null || c.baBps !== null ? Math.max(c.abBps ?? 0, c.baBps ?? 0) : null
    const stale = c.allStale && !c.hasLive && c.trunkKeys.length > 0 && internalTrunks.some((t) => t.stale)
    return {
      key,
      locA: c.locA,
      locB: c.locB,
      trunkKeys: c.trunkKeys,
      rackIds: [...c.rackIds],
      linkCount: c.linkCount,
      speedBucket: c.speedBucket,
      abBps: c.abBps,
      baBps: c.baBps,
      peakBps,
      pct: c.pct,
      stale,
      downCount: c.downCount,
      errorRate: c.errorRate,
      discardRate: c.discardRate,
      color: linkColor(c.pct, stale, c.errorRate, theme.cable.fallback, c.hasLive, c.downCount > 0, c.discardRate),
    }
  })
  const sortedCorridors = sortWithLoadHysteresis(corridors, {
    idOf: (c) => c.key,
    severityOf: (c) => (c.downCount > 0 ? 3 : c.errorRate > 0 ? 2 : c.discardRate > 0 ? 1 : 0),
    loadOf: (c) => c.peakBps ?? -1,
    tieBreak: (a, b) => b.linkCount - a.linkCount || naturalCompare(a.key, b.key),
    prevOrder: prevOrder?.corridors,
  })
  corridors.splice(0, corridors.length, ...sortedCorridors)

  // ── 3. Inter-DC Links (enriched with border racks, live dirs, health & IS-IS)
  const siteByName = new Map(sites.map((s) => [s.name, s]))
  const origin = siteByName.get(siteName)

  interface RackDcSample {
    rxBps: number | null
    txBps: number | null
    pct: number | null
    stale: boolean
    isDown: boolean
    errorRate: number
  }
  const rackDcPeers = new Map<string, Set<string>>()
  const rackDcSamples = new Map<string, RackDcSample[]>()
  const recordRackDcPeer = (rid: string, peer: string) => {
    let set = rackDcPeers.get(rid)
    if (!set) {
      set = new Set()
      rackDcPeers.set(rid, set)
    }
    set.add(peer)
  }
  const recordRackDcSample = (rid: string, peer: string, sample: RackDcSample) => {
    recordRackDcPeer(rid, peer)
    const list = rackDcSamples.get(rid)
    if (list) list.push(sample)
    else rackDcSamples.set(rid, [sample])
  }

  const dcLinks: SiteDcLinkSummary[] = circuitGroups.flatMap((g) => {
    const isA = g.siteA === siteName
    const isZ = g.siteZ === siteName
    if (!isA && !isZ) return []
    const peerName = isA ? g.siteZ : g.siteA
    const peer = siteByName.get(peerName)
    const bearingDeg =
      origin?.latitude != null &&
      origin.longitude != null &&
      peer?.latitude != null &&
      peer.longitude != null
        ? compassBearing(origin.latitude, origin.longitude, peer.latitude, peer.longitude)
        : null

    const circuits = g.circuits ?? []
    const cids = circuits.map((c) => c.cid)
    const out = circuitLive?.size ? dirLive(cids, circuitLive, siteName) : null
    const inDir = circuitLive?.size ? dirLive(cids, circuitLive, peerName) : null

    const borderRackIdSet = new Set<string>()
    const localRouterSet = new Set<string>()
    let severity: LinkHealthSeverity = 'ok'
    const alerts: string[] = []
    let errorRate = 0
    let bfdDown = false
    const critOpticLabels = new Set<string>()
    let anyFresh = false
    let anyStale = false

    // Track per-circuit rack attribution so multi-border-rack DC pairs don't taint healthy racks
    for (const cid of cids) {
      const cidRacks = new Set<string>()
      const cableAnchor = circuitRacksByCid.get(cid)
      if (cableAnchor) {
        for (const rid of cableAnchor.rackIds) {
          borderRackIdSet.add(rid)
          cidRacks.add(rid)
        }
        for (const rtr of cableAnchor.routers) localRouterSet.add(rtr)
      }
      const cl = circuitLive?.get(cid)
      if (!cl) {
        for (const rid of cidRacks) recordRackDcPeer(rid, peerName)
        continue
      }
      let cidErr = 0
      if (cl.stale) anyStale = true
      else {
        anyFresh = true
        // Use circuitActiveErrorRate(cl.health) when health is present to avoid double-counting cl.errorRate
        cidErr = cl.health ? circuitActiveErrorRate(cl.health) : (cl.errorRate ?? 0)
        if (cidErr > 0) errorRate += cidErr
        if (cl.health) {
          if (circuitBfdStatus(cl.health) === 'down') bfdDown = true
          const optLabel = circuitCritOpticAlert(cl.health)
          if (optLabel) critOpticLabels.add(optLabel)
          severity = maxSeverity(severity, cl.health.severity)
          for (const msg of cl.health.alerts) {
            if (!alerts.includes(msg)) alerts.push(msg)
          }
        }
      }
      if (cl.health) {
        for (const end of cl.health.ends) {
          if (end.site === siteName) {
            localRouterSet.add(end.device)
            const r = rackByDevice.get(end.device) ?? rackByShortDevice.get(shortName(end.device))
            if (r) {
              borderRackIdSet.add(r.id)
              cidRacks.add(r.id)
            }
          }
        }
      }
      const outDir = cl.dirs?.[siteName]
      const inDirCid = cl.dirs?.[peerName]
      const cidPct =
        outDir?.pct != null && inDirCid?.pct != null
          ? Math.max(outDir.pct, inDirCid.pct)
          : (outDir?.pct ?? inDirCid?.pct ?? cl.pct)
      const cidDown = !cl.stale && Boolean(cl.health?.ends.some((e) => isPortOperDown(e.operState, e.adminState)))
      for (const rid of cidRacks) {
        recordRackDcSample(rid, peerName, {
          rxBps: inDirCid?.bps ?? null,
          txBps: outDir?.bps ?? null,
          pct: cidPct ?? null,
          stale: cl.stale,
          isDown: cidDown,
          errorRate: cidErr,
        })
      }
    }

    const edges = findBackboneEdgesForCids(backboneGraph, cids, siteName, peerName)
    const arcLine = buildDcArcLine(siteName, peerName, g, edges, backboneGraph)
    const down = lineDownInfo(arcLine, circuitLive)
    const isDown = down.down
    const downBadgeLabel = down.badgeLabel
    if (arcLine.isisOneWay) {
      severity = maxSeverity(severity, 'crit')
      if (!alerts.includes('One-way IS-IS adjacency')) alerts.push('One-way IS-IS adjacency')
    }
    if (arcLine.isisAsymmetric) {
      severity = maxSeverity(severity, 'warn')
      if (!alerts.includes('Asymmetric IS-IS metric')) alerts.push('Asymmetric IS-IS metric')
    }
    if (arcLine.lldpUnconfirmed) {
      severity = maxSeverity(severity, 'warn')
      if (!alerts.includes('LLDP unconfirmed')) alerts.push('LLDP unconfirmed')
    }
    const critOpticLabel =
      critOpticLabels.size === 0
        ? null
        : critOpticLabels.size === 1
          ? [...critOpticLabels][0]!
          : 'OPTIC ALM'
    if (isDown || errorRate > 0 || bfdDown || critOpticLabel) severity = maxSeverity(severity, 'crit')

    const stale = anyStale && !anyFresh
    const peakPct =
      out?.pct != null && inDir?.pct != null
        ? Math.max(out.pct, inDir.pct)
        : (out?.pct ?? inDir?.pct ?? null)
    const hasErrorAlert = !isDown && (errorRate > 0 || bfdDown || Boolean(critOpticLabel))
    const color = isDown
      ? DOWN_ALERT_COLOR
      : hasErrorAlert
        ? ERROR_ALERT_COLOR
        : stale
          ? theme.heatmap.noData
          : peakPct !== null
            ? utilColor(peakPct)
            : anyFresh
              ? theme.cable.up
              : theme.map.circuit

    const borderRackIds = [...borderRackIdSet]
    const borderRackNames = borderRackIds
      .map((id) => rackById.get(id)?.name)
      .filter((n): n is string => Boolean(n))
      .sort(naturalCompare)

    return [
      {
        key: `dc:${peerName}`,
        peerName,
        bearingDeg,
        count: g.count,
        bucket: commitRateToSpeedBucket(g.maxCommitRate ?? null),
        commitRateKbps: g.maxCommitRate ?? null,
        circuits,
        cids,
        borderRackIds,
        borderRackNames,
        localRouters: [...localRouterSet].sort(naturalCompare),
        out,
        in: inDir,
        peakPct,
        stale,
        errorRate,
        isDown,
        downBadgeLabel,
        bfdDown,
        critOpticLabel,
        severity,
        alerts,
        color,
        arcLine,
      },
    ]
  })

  const sortedDcLinks = sortWithLoadHysteresis(dcLinks, {
    idOf: (d) => d.key,
    severityOf: (d) => (d.isDown ? 10 : 0) + SEV_RANK[d.severity],
    loadOf: (d) => Math.max(d.out?.bps ?? -1, d.in?.bps ?? -1),
    tieBreak: (a, b) => b.count - a.count || naturalCompare(a.peerName, b.peerName),
    prevOrder: prevOrder?.dcLinks,
  })
  dcLinks.splice(0, dcLinks.length, ...sortedDcLinks)

  // ── 4. External BGP peering / transit / scrubbing for this site ──────────
  const rawBgpLinks: SiteBgpSummary[] = bgpStubs
    .filter((s) => s.site === siteName)
    .map((stub) => {
      const rackIdSet = new Set<string>()
      for (const rtr of stub.routers) {
        const r = rackByDevice.get(rtr) ?? rackByShortDevice.get(shortName(rtr))
        if (r) rackIdSet.add(r.id)
      }
      const rackIds = [...rackIdSet]
      const rackNames = rackIds.map((id) => rackById.get(id)?.name).filter((n): n is string => Boolean(n))
      const rxBps = stub.live?.rxBps ?? null
      const txBps = stub.live?.txBps ?? null
      const cap = stub.live?.capacityBps ?? null
      const peak = rxBps !== null || txBps !== null ? Math.max(rxBps ?? 0, txBps ?? 0) : null
      const pct = cap && peak !== null ? (peak * 100) / cap : null
      const errorRate = stubActiveErrorRate(stub)
      const isDown = isBgpStubDown(stub)
      const bfdDown = stubBfdDown(stub)
      const critOpticLabel = stubCritOpticAlert(stub)
      const hasErrorAlert =
        !isDown && (stub.scrubActive || errorRate > 0 || bfdDown || Boolean(critOpticLabel))
      const color = isDown
        ? DOWN_ALERT_COLOR
        : hasErrorAlert
          ? ERROR_ALERT_COLOR
          : stub.stale
            ? theme.heatmap.noData
            : pct !== null
              ? utilColor(pct)
              : '#8b5cf6'
      return {
        key: `bgp:${stub.id}`,
        stub,
        rackIds,
        rackNames,
        rxBps,
        txBps,
        pct,
        errorRate,
        isDown,
        bfdDown,
        critOpticLabel,
        color,
      }
    })
  const bgpLinks = sortWithLoadHysteresis(rawBgpLinks, {
    idOf: (b) => b.key,
    severityOf: (b) =>
      (b.isDown ? 4 : 0) +
      (b.stub.scrubActive ? 2 : 0) +
      (b.errorRate > 0 || b.bfdDown || Boolean(b.critOpticLabel) ? 1 : 0),
    loadOf: (b) => Math.max(b.rxBps ?? -1, b.txBps ?? -1),
    tieBreak: (a, b) => naturalCompare(a.key, b.key),
    prevOrder: prevOrder?.bgpLinks,
  })

  // ── 5. Per-rack rollup (power, U-fill, internal + DC traffic & errors) ───
  const byRack = new Map<string, SiteRackSummary>()
  const rackTrunks = new Map<string, SiteInternalTrunk[]>()
  for (const t of internalTrunks) {
    rackTrunks.set(t.rackIdA, [...(rackTrunks.get(t.rackIdA) ?? []), t])
    rackTrunks.set(t.rackIdB, [...(rackTrunks.get(t.rackIdB) ?? []), t])
  }
  const rackBgpSet = new Set<string>()
  for (const b of bgpLinks) for (const rid of b.rackIds) rackBgpSet.add(rid)

  let totalDevices = 0
  let activeDevices = 0
  let usedU = 0
  let totalU = 0
  let totalPowerW = 0

  for (const r of racks) {
    const devCount = r.devices.length
    const actCount = r.devices.filter((d) => d.status === 'active').length
    const rackUsedU = r.devices.reduce((s, d) => s + (d.position !== null ? d.uHeight : 0), 0)
    const powerW = cachedRackPowerW(r, cables)
    totalDevices += devCount
    activeDevices += actCount
    usedU += rackUsedU
    totalU += r.uHeight
    totalPowerW += powerW

    const trunks = rackTrunks.get(r.id) ?? []
    const dcSamples = rackDcSamples.get(r.id) ?? []
    const dcPeerList = [...(rackDcPeers.get(r.id) ?? [])].sort(naturalCompare)
    let rxBps: number | null = null
    let txBps: number | null = null
    let maxPct: number | null = null
    let downCount = 0
    let errorRate = 0
    let discardRate = 0
    let fresh = 0
    let staleCount = 0

    for (const t of trunks) {
      const isA = t.rackIdA === r.id
      const rx = isA ? t.baBps : t.abBps
      const tx = isA ? t.abBps : t.baBps
      if (t.stale) {
        staleCount++
        continue
      }
      if (rx !== null || tx !== null || t.pct !== null || t.downCount > 0 || t.errorRate > 0 || t.discardRate > 0) fresh++
      if (rx !== null) rxBps = (rxBps ?? 0) + rx
      if (tx !== null) txBps = (txBps ?? 0) + tx
      if (t.pct !== null) maxPct = Math.max(maxPct ?? 0, t.pct)
      downCount += t.downCount
      errorRate += t.errorRate
      discardRate += t.discardRate
    }
    for (const ds of dcSamples) {
      if (ds.stale) {
        staleCount++
        continue
      }
      if (ds.rxBps !== null || ds.txBps !== null || ds.pct !== null || ds.isDown || ds.errorRate > 0) fresh++
      if (ds.rxBps !== null) rxBps = (rxBps ?? 0) + ds.rxBps
      if (ds.txBps !== null) txBps = (txBps ?? 0) + ds.txBps
      if (ds.pct !== null) maxPct = Math.max(maxPct ?? 0, ds.pct)
      if (ds.isDown) downCount++
      errorRate += ds.errorRate
    }

    const allStale = staleCount > 0 && fresh === 0
    const color =
      downCount > 0
        ? DOWN_ALERT_COLOR
        : errorRate > 0
          ? ERROR_ALERT_COLOR
          : discardRate > 0
            ? theme.alert.warn
            : allStale
              ? theme.heatmap.noData
              : maxPct !== null
                ? utilColor(maxPct)
                : fresh > 0
                  ? theme.cable.up
                  : null

    const topPeers = trunks.slice(0, 3).map((t) => (t.rackIdA === r.id ? t.rackB : t.rackA))
    byRack.set(r.id, {
      rackId: r.id,
      rackName: r.name,
      location: r.location ?? 'unassigned',
      deviceCount: devCount,
      activeDeviceCount: actCount,
      usedU: rackUsedU,
      uHeight: r.uHeight,
      powerW,
      hasDcLink: dcPeerList.length > 0,
      hasBgp: rackBgpSet.has(r.id),
      dcPeers: dcPeerList,
      internalTrunkCount: trunks.length,
      topPeers,
      rxBps,
      txBps,
      maxPct,
      stale: allStale,
      downCount,
      errorRate,
      discardRate,
      color,
    })
  }

  // ── 6. Site-wide aggregate KPIs ──────────────────────────────────────────
  let dcOutBps: number | null = null
  let dcInBps: number | null = null
  let dcPeakPct: number | null = null
  let dcAlertCount = 0
  let dcCritCount = 0
  let dcDownCount = 0
  let anyLive = false
  let anyStale = false

  for (const dc of dcLinks) {
    if (dc.severity !== 'ok') dcAlertCount++
    if (!dc.isDown && (dc.errorRate > 0 || dc.bfdDown || Boolean(dc.critOpticLabel))) dcCritCount++
    if (dc.isDown) dcDownCount++
    if (dc.stale) {
      anyStale = true
      continue
    }
    if (dc.out?.bps != null) {
      dcOutBps = (dcOutBps ?? 0) + dc.out.bps
      anyLive = true
    }
    if (dc.in?.bps != null) {
      dcInBps = (dcInBps ?? 0) + dc.in.bps
      anyLive = true
    }
    if (dc.peakPct !== null) {
      dcPeakPct = Math.max(dcPeakPct ?? 0, dc.peakPct)
      anyLive = true
    }
  }

  let internalBps: number | null = null
  let internalPeakPct: number | null = null
  let internalDownCount = 0
  let internalErrorCount = 0
  let internalDiscardCount = 0
  let internalLinkCount = 0
  for (const t of internalTrunks) {
    internalLinkCount += t.count
    if (t.downCount > 0) internalDownCount++
    if (t.errorRate > 0) internalErrorCount++
    if (t.discardRate > 0) internalDiscardCount++
    if (t.stale) {
      anyStale = true
      continue
    }
    if (t.downCount > 0 || t.errorRate > 0 || t.discardRate > 0) anyLive = true
    if (t.peakBps !== null) {
      internalBps = (internalBps ?? 0) + t.peakBps
      anyLive = true
    }
    if (t.pct !== null) {
      internalPeakPct = Math.max(internalPeakPct ?? 0, t.pct)
      anyLive = true
    }
  }

  const bgpScrubActiveCount = bgpLinks.filter((b) => b.stub.scrubActive).length
  const bgpDownCount = bgpLinks.filter((b) => b.isDown).length
  const bgpAlertCount = bgpLinks.filter(
    (b) => b.isDown || b.stub.scrubActive || b.errorRate > 0 || b.bfdDown || Boolean(b.critOpticLabel),
  ).length

  return {
    siteName,
    byRack,
    internalTrunks,
    corridors,
    dcLinks,
    bgpLinks,
    totals: {
      rackCount: racks.length,
      deviceCount: totalDevices,
      activeDeviceCount: activeDevices,
      usedU,
      totalU,
      totalPowerW,
      dcCount: dcLinks.length,
      dcOutBps,
      dcInBps,
      dcPeakPct,
      dcAlertCount,
      dcCritCount,
      dcDownCount,
      internalTrunkCount: internalTrunks.length,
      internalLinkCount,
      internalBps,
      internalPeakPct,
      internalDownCount,
      internalErrorCount,
      internalDiscardCount,
      bgpScrubActiveCount,
      bgpDownCount,
      bgpAlertCount,
      hasLive: anyLive || anyStale,
      stale: !anyLive && anyStale,
    },
  }
}

/**
 * Decide whether the 3D internal trays should aggregate into room-to-room corridor busways (LOD)
 * or expand into individual rack-to-rack trays.
 * Small / single-room sites never collapse; large multi-room halls aggregate at overview distance
 * and dynamically split when zoomed in, inspecting a rack, or inspecting a rack-to-rack trunk.
 */
export function shouldUseCorridorLod(opts: {
  corridorCount: number
  rackCount: number
  siteViewDistance: number | null
  span: number
  lens: SiteLens
  focusedRackId: string | null
  hoveredSiteLinkKey: string | null
  selectedSiteInternalKey: string | null
}): boolean {
  if (opts.corridorCount === 0 || opts.rackCount < 12) return false
  if (opts.lens === 'dc') return false
  // Selecting either an internal trunk OR a corridor expands rack-to-rack trays in 3D
  if (opts.selectedSiteInternalKey?.startsWith('int:') || opts.selectedSiteInternalKey?.startsWith('cor:')) {
    return false
  }
  if (opts.hoveredSiteLinkKey?.startsWith('int:')) return false
  if (opts.siteViewDistance !== null && opts.siteViewDistance <= opts.span * 0.85) return false
  return true
}

export interface SiteLinkTooltipData {
  title: string
  meta: string
  rate: string | null
  alert: string | null
  alertSeverity?: 'down' | 'error' | 'warn'
  color: string
  hint: string
}

export function formatInternalTrunkTooltip(trunk: SiteInternalTrunk): SiteLinkTooltipData {
  const metaParts = [`${trunk.count}${trunk.speedBucket ? `×${trunk.speedBucket}` : ''} ${trunk.medium}`]
  if (trunk.hasLldp) metaParts.push('LLDP')
  if (trunk.isCrossRoom) metaParts.push(`${trunk.locationA} ↔ ${trunk.locationB}`)
  let rate: string | null = null
  if (trunk.stale) rate = 'stale'
  else if (trunk.abBps !== null || trunk.baBps !== null) {
    rate = `→ ${compactBps(trunk.abBps ?? 0)}  ← ${compactBps(trunk.baBps ?? 0)}${trunk.pct !== null ? ` · ${formatPct(trunk.pct)}%` : ''}`
  }
  const alert =
    trunk.downCount > 0
      ? trunk.count > 1
        ? `${trunk.downCount}/${trunk.count} links DOWN`
        : 'Link DOWN'
      : trunk.errorRate > 0
        ? `Active errors ${formatErrorRateCompact(trunk.errorRate)}`
        : trunk.discardRate > 0
          ? `Active discards ${formatDiscardRateCompact(trunk.discardRate)}`
          : null
  const alertSeverity =
    trunk.downCount > 0
      ? ('down' as const)
      : trunk.errorRate > 0
        ? ('error' as const)
        : trunk.discardRate > 0
          ? ('warn' as const)
          : undefined
  return {
    title: `${trunk.rackA} ⇄ ${trunk.rackB}`,
    meta: metaParts.join(' · '),
    rate,
    alert,
    ...(alertSeverity ? { alertSeverity } : {}),
    color: trunk.color,
    hint: 'click to inspect cables & history',
  }
}

export function formatCorridorTooltip(cor: SiteCorridorSummary): SiteLinkTooltipData {
  const meta = `${cor.linkCount}${cor.speedBucket ? `×${cor.speedBucket}` : ''} across ${cor.trunkKeys.length} rack trunks`
  let rate: string | null = null
  if (cor.stale) rate = 'stale'
  else if (cor.abBps !== null || cor.baBps !== null) {
    rate = `→ ${compactBps(cor.abBps ?? 0)}  ← ${compactBps(cor.baBps ?? 0)}${cor.pct !== null ? ` · peak ${formatPct(cor.pct)}%` : ''}`
  }
  const alert =
    cor.downCount > 0
      ? `${cor.downCount}/${cor.linkCount} links DOWN`
      : cor.errorRate > 0
        ? `Active errors ${formatErrorRateCompact(cor.errorRate)}`
        : cor.discardRate > 0
          ? `Active discards ${formatDiscardRateCompact(cor.discardRate)}`
          : null
  const alertSeverity =
    cor.downCount > 0
      ? ('down' as const)
      : cor.errorRate > 0
        ? ('error' as const)
        : cor.discardRate > 0
          ? ('warn' as const)
          : undefined
  return {
    title: `${cor.locA} ⇄ ${cor.locB}`,
    meta,
    rate,
    alert,
    ...(alertSeverity ? { alertSeverity } : {}),
    color: cor.color,
    hint: 'click or zoom in to expand rack trays',
  }
}

export function formatDcGatewayTooltip(dc: SiteDcLinkSummary): SiteLinkTooltipData {
  const metaParts = [`${dc.count}×${dc.bucket}`]
  if (dc.borderRackNames.length > 0) metaParts.push(`via ${dc.borderRackNames.join(', ')}`)
  let rate: string | null = null
  if (dc.stale) rate = 'stale'
  else if (dc.out?.bps != null || dc.in?.bps != null) {
    const outStr = dc.out?.bps != null ? `↑${formatBps(dc.out.bps)}` : ''
    const inStr = dc.in?.bps != null ? `↓${formatBps(dc.in.bps)}` : ''
    const pctStr = dc.peakPct !== null ? ` · ${formatPct(dc.peakPct)}%` : ''
    rate = `${[outStr, inStr].filter(Boolean).join('  ')}${pctStr}`
  }
  return {
    title: `→ ${dc.peerName}`,
    meta: metaParts.join(' · '),
    rate,
    alert:
      dc.alerts[0] ??
      (dc.isDown
        ? (dc.downBadgeLabel ?? 'Port DOWN')
        : dc.errorRate > 0
          ? `Active errors ${formatErrorRateCompact(dc.errorRate)}`
          : dc.bfdDown
            ? 'BFD DOWN'
            : dc.critOpticLabel),
    color: dc.color,
    hint: 'click for optics, circuits & history',
  }
}

/**
 * Resolve the selected Site-view DC ArcLine directly from static circuit groups + backbone topology
 * without depending on 2s internal interface telemetry. Preserves `prev` reference when structurally
 * unchanged so memoized LinkDetailPanel skips 2s re-renders.
 */
export function resolveSelectedSiteDcLink(
  siteName: string | null,
  circuitGroups: readonly CircuitGroup[] | undefined,
  backboneGraph: LogicalGraph | null,
  selectedLinkKey: string | null,
  prev?: ArcLine | null,
): ArcLine | null {
  if (!siteName || !selectedLinkKey || !circuitGroups?.length) return null
  for (const g of circuitGroups) {
    const isA = g.siteA === siteName
    const isZ = g.siteZ === siteName
    if (!isA && !isZ) continue
    const peerName = isA ? g.siteZ : g.siteA
    const dcKey = `dc:${peerName}`
    const cids = (g.circuits ?? []).map((c) => c.cid)
    const edges = findBackboneEdgesForCids(backboneGraph, cids, siteName, peerName)
    const arcLine = buildDcArcLine(siteName, peerName, g, edges, backboneGraph)
    if (dcKey === selectedLinkKey || arcLine.key === selectedLinkKey) {
      if (prev && prev.key === arcLine.key && JSON.stringify(prev) === JSON.stringify(arcLine)) {
        return prev
      }
      return arcLine
    }
  }
  return null
}
