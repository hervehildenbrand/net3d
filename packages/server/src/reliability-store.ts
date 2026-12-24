import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  buildDeviceNameIndex,
  buildReliabilityBuckets,
  canonicalPortName,
  computeWindowMetrics,
  extractOutageIntervals,
  isPortAdminDown,
  RELIABILITY_WINDOW_SPECS,
  resolveDeviceName,
  rollupCarrierReliability,
  summarizeFleetReliability,
  type BackboneLinkReliability,
  type CircuitGroup,
  type LinkReliabilityDetailItem,
  type LinkReliabilityDetailResponse,
  type LinkReliabilityResponse,
  type ReliabilityEndRef,
  type ReliabilitySegment,
  type ReliabilityState,
  type ReliabilityWindow,
  type SiteCircuit,
  type TopologyCable,
  type TopologyFact,
} from '@net3d/shared'
import type { BgpIfaceSnapshot } from './bgp'
import type { CollectorDeviceRecord } from './netstatex'
import { setAside } from './persistence'

const STORE_SCHEMA_VERSION = 1 as const
const DEFAULT_RETENTION_MS = 31 * 86_400_000
const DEFAULT_GAP_THRESHOLD_MS = 90_000
const DEFAULT_COMPACT_EVERY_TRANSITIONS = 500
const COMPACT_INTERVAL_MS = 15 * 60_000
const HEARTBEAT_INTERVAL_MS = 60_000
const MS_PER_DAY = 86_400_000
/** A link known only from LLDP is no longer tracked after this long without a live adjacency. */
export const UNSEEN_RETIRE_MS = 7 * 86_400_000

const VALID_STATES = new Set<ReliabilityState>(['up', 'down', 'maint', 'unknown'])

export interface BackboneEvaluationInput {
  facts: readonly TopologyFact[]
  circuits: readonly TopologyCable[]
  circuitGroups?: readonly CircuitGroup[]
  deviceSite: Readonly<Record<string, string>>
  interfacesByDevice?: Readonly<Record<string, Readonly<Record<string, BgpIfaceSnapshot>>>>
  deviceRecords?: readonly CollectorDeviceRecord[]
  /** Every known site is in the cache, so something missing from NetBox is really gone. */
  inventoryLoaded?: boolean
  nowMs?: number
}

export interface StoredLinkMeta {
  id: string
  cid: string | null
  edgeId: string
  siteA: string
  siteZ: string
  provider: string | null
  capacityBps: number | null
  ends: ReliabilityEndRef[]
  /** Last sample with a live adjacency; absent in files written before it existed. */
  lastSeenMs?: number
}

export interface EvaluatedBackboneLink extends StoredLinkMeta {
  state: ReliabilityState
  upSince: string | null
}

export interface ReliabilityStoreOptions {
  dir?: string
  retentionMs?: number
  gapThresholdMs?: number
  compactEveryTransitions?: number
  onWarn?: (msg: string) => void
}

export interface ReliabilityStore {
  recordSample(links: readonly EvaluatedBackboneLink[], nowMs?: number): void
  recordCollectorOutage(nowMs?: number): void
  knownLinks(): ReadonlyMap<string, StoredLinkMeta>
  querySummary(window: ReliabilityWindow, nowMs?: number): LinkReliabilityResponse
  queryDetail(
    ids: readonly string[],
    window: ReliabilityWindow,
    nowMs?: number,
  ): LinkReliabilityDetailResponse
  flush(): void
  compact(nowMs?: number): void
}

function edgeId(a: string, b: string): string {
  return a < b ? `${a}~${b}` : `${b}~${a}`
}

function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a]
}

function portKey(device: string, port: string): string {
  return `${device}|${canonicalPortName(port)}`
}

function cloneMeta(meta: StoredLinkMeta): StoredLinkMeta {
  return {
    id: meta.id,
    cid: meta.cid,
    edgeId: meta.edgeId,
    siteA: meta.siteA,
    siteZ: meta.siteZ,
    provider: meta.provider,
    capacityBps:
      typeof meta.capacityBps === 'number' && Number.isFinite(meta.capacityBps)
        ? meta.capacityBps
        : null,
    ends: meta.ends.map((e) => ({
      device: e.device,
      port: e.port,
      site: e.site,
    })),
    ...(meta.lastSeenMs !== undefined ? { lastSeenMs: meta.lastSeenMs } : {}),
  }
}

function metaEquals(a: StoredLinkMeta, b: StoredLinkMeta): boolean {
  if (
    a.id !== b.id ||
    a.cid !== b.cid ||
    a.edgeId !== b.edgeId ||
    a.siteA !== b.siteA ||
    a.siteZ !== b.siteZ ||
    a.provider !== b.provider ||
    a.capacityBps !== b.capacityBps ||
    a.ends.length !== b.ends.length
  ) {
    return false
  }
  for (let i = 0; i < a.ends.length; i++) {
    const ae = a.ends[i]!
    const be = b.ends[i]!
    if (ae.device !== be.device || ae.port !== be.port || ae.site !== be.site) return false
  }
  return true
}

function pickLatestIso(values: readonly (string | null | undefined)[]): string | null {
  let best: string | null = null
  let bestMs = -Infinity
  for (const val of values) {
    if (!val) continue
    const ms = Date.parse(val)
    if (!Number.isFinite(ms)) continue
    if (ms > bestMs) {
      bestMs = ms
      best = val
    }
  }
  return best
}

interface LldpPeer {
  device: string
  port: string
  canonPort: string
}

interface LinkAccumulator {
  id: string
  cid: string | null
  edgeId: string
  siteA: string
  siteZ: string
  endsByKey: Map<string, { ref: ReliabilityEndRef; priority: number }>
  facts: { fact: TopologyFact; localDev: string }[]
}

function addEnd(
  endsByKey: Map<string, { ref: ReliabilityEndRef; priority: number }>,
  device: string,
  port: string,
  site: string,
  priority: number,
): void {
  const key = portKey(device, port)
  const prev = endsByKey.get(key)
  if (!prev || priority > prev.priority) {
    endsByKey.set(key, { ref: { device, port, site }, priority })
  }
}

function finalizeEnds(
  endsByKey: Map<string, { ref: ReliabilityEndRef; priority: number }>,
): ReliabilityEndRef[] {
  return [...endsByKey.values()]
    .map((v) => v.ref)
    .sort((a, b) => a.device.localeCompare(b.device) || a.port.localeCompare(b.port))
}

/**
 * Evaluate current inter-site (backbone) IS-IS links from collector topology facts,
 * NetBox circuits, interface snapshots, and per-device telemetry domain health.
 */
export function evaluateBackboneIsisLinks(
  input: BackboneEvaluationInput,
  previouslyKnown: ReadonlyMap<string, StoredLinkMeta>,
): EvaluatedBackboneLink[] {
  const nowMs = input.nowMs ?? Date.now()
  const nameIndex = buildDeviceNameIndex(Object.entries(input.deviceSite))
  const resolveDev = (name: string | null | undefined): string | null => {
    if (!name) return null
    if (input.deviceSite[name] !== undefined) return name
    return resolveDeviceName(name, nameIndex, null)
  }

  // Index SiteCircuit metadata by cid for provider / commitRate enrichment
  const siteCircuitByCid = new Map<string, SiteCircuit>()
  for (const group of input.circuitGroups ?? []) {
    for (const sc of group.circuits) {
      if (sc.cid && !siteCircuitByCid.has(sc.cid)) {
        siteCircuitByCid.set(sc.cid, sc)
      }
    }
  }

  // Index NetBox circuit cables by cid and by (device | canonicalPortName)
  const circuitByCid = new Map<string, TopologyCable>()
  const circuitByPort = new Map<string, TopologyCable>()
  for (const c of input.circuits) {
    if (!c.id) continue
    circuitByCid.set(c.id, c)
    for (const side of [c.a, c.b]) {
      if (!side?.deviceName || !side.name) continue
      const dev = resolveDev(side.deviceName) ?? side.deviceName
      circuitByPort.set(portKey(dev, side.name), c)
    }
  }

  // Index bidirectional LLDP physical facts (unconfirmed facts are excluded)
  const lldpPeerByPort = new Map<string, LldpPeer | null>()
  const recordLldp = (dev: string, port: string, peerDev: string, peerPort: string) => {
    const key = portKey(dev, port)
    const canonPeer = canonicalPortName(peerPort)
    const existing = lldpPeerByPort.get(key)
    if (existing === undefined) {
      lldpPeerByPort.set(key, { device: peerDev, port: peerPort, canonPort: canonPeer })
    } else if (
      existing !== null &&
      (existing.device !== peerDev || existing.canonPort !== canonPeer)
    ) {
      lldpPeerByPort.set(key, null)
    }
  }
  for (const f of input.facts) {
    if (f.layer !== 'physical' || !f.up || f.unconfirmed) continue
    if (!f.iface || !f.remote || !f.remoteIface) continue
    const devA = resolveDev(f.device) ?? f.device
    const devB = resolveDev(f.remote)
    if (!devB) continue
    recordLldp(devA, f.iface, devB, f.remoteIface)
    recordLldp(devB, f.remoteIface, devA, f.iface)
  }

  // Index collector device records (by exact name and resolved canonical name)
  const hasDeviceRecords = input.deviceRecords !== undefined && input.deviceRecords.length > 0
  const deviceRecordByName = new Map<string, CollectorDeviceRecord>()
  for (const rec of input.deviceRecords ?? []) {
    deviceRecordByName.set(rec.name, rec)
    const resolved = resolveDev(rec.name)
    if (resolved) deviceRecordByName.set(resolved, rec)
  }

  // LIVE arrives with the first update; only a synced stream has sent every adjacency,
  // so only then does a missing one mean down (not a collector still warming up).
  const isExplicitIsisStreamLive = (dev: string): boolean => {
    const isis = deviceRecordByName.get(dev)?.domains?.isis
    return (
      typeof isis?.state === 'string' &&
      isis.state.trim().toUpperCase() === 'LIVE' &&
      isis.synced !== false
    )
  }

  const isFactLive = (fact: TopologyFact, localDev: string): boolean => {
    if (fact.stale === true) return false
    const rec = deviceRecordByName.get(localDev)
    if (!rec) return true
    if (rec.domains?.isis !== undefined) {
      return rec.domains.isis.state.trim().toUpperCase() === 'LIVE'
    }
    // Older collector omitting domains.isis: non-stale device allows active live facts
    return !rec.stale
  }

  // Pre-index interface snapshots per device:
  // - exact lowercase interface name (matches specific subinterface like et-0/0/1.10)
  // - non-subinterface base physical port keyed by canonicalPortName (matches et-0/0/1 or Ethernet49/1,
  //   never sibling .\d+ subinterfaces like et-0/0/1.20)
  const ifaceByDeviceLower = new Map<string, Map<string, BgpIfaceSnapshot>>()
  const baseIfaceByDeviceCanon = new Map<string, Map<string, BgpIfaceSnapshot[]>>()
  for (const [rawDev, ifaces] of Object.entries(input.interfacesByDevice ?? {})) {
    const dev = resolveDev(rawDev) ?? rawDev
    let lowerMap = ifaceByDeviceLower.get(dev)
    if (!lowerMap) {
      lowerMap = new Map()
      ifaceByDeviceLower.set(dev, lowerMap)
    }
    let baseMap = baseIfaceByDeviceCanon.get(dev)
    if (!baseMap) {
      baseMap = new Map()
      baseIfaceByDeviceCanon.set(dev, baseMap)
    }
    for (const [ifName, snap] of Object.entries(ifaces)) {
      lowerMap.set(ifName.toLowerCase(), snap)
      if (!/\.\d+$/.test(ifName)) {
        const ck = canonicalPortName(ifName)
        const list = baseMap.get(ck)
        if (list) list.push(snap)
        else baseMap.set(ck, [snap])
      }
    }
  }

  const lookupIfaceSnapshots = (device: string, port: string): BgpIfaceSnapshot[] => {
    const out: BgpIfaceSnapshot[] = []
    const exact = ifaceByDeviceLower.get(device)?.get(port.toLowerCase())
    if (exact) out.push(exact)
    const baseList = baseIfaceByDeviceCanon.get(device)?.get(canonicalPortName(port)) ?? []
    for (const snap of baseList) {
      if (!out.includes(snap)) out.push(snap)
    }
    return out
  }

  const isAnyEndAdminDown = (
    ends: readonly ReliabilityEndRef[],
    extraPorts: readonly { device: string; port: string }[] = [],
  ): boolean => {
    for (const end of ends) {
      for (const snap of lookupIfaceSnapshots(end.device, end.port)) {
        if (isPortAdminDown(snap.adminState)) return true
      }
    }
    for (const extra of extraPorts) {
      for (const snap of lookupIfaceSnapshots(extra.device, extra.port)) {
        if (isPortAdminDown(snap.adminState)) return true
      }
    }
    return false
  }

  const resolveCapacityBps = (
    ends: readonly ReliabilityEndRef[],
    cid: string | null,
    fallback: number | null,
  ): number | null => {
    let minCap: number | null = null
    for (const end of ends) {
      for (const snap of lookupIfaceSnapshots(end.device, end.port)) {
        if (typeof snap.capacityBps === 'number' && Number.isFinite(snap.capacityBps) && snap.capacityBps > 0) {
          minCap = minCap === null ? snap.capacityBps : Math.min(minCap, snap.capacityBps)
        }
      }
    }
    if (minCap !== null) return minCap
    if (cid) {
      const commitRate = siteCircuitByCid.get(cid)?.commitRate
      if (typeof commitRate === 'number' && Number.isFinite(commitRate) && commitRate > 0) {
        return commitRate * 1000
      }
    }
    return fallback
  }

  const circuitMatchesPair = (c: TopologyCable, dev1: string, dev2: string): boolean => {
    const aDev = c.a?.deviceName ? (resolveDev(c.a.deviceName) ?? c.a.deviceName) : null
    const bDev = c.b?.deviceName ? (resolveDev(c.b.deviceName) ?? c.b.deviceName) : null
    if (aDev && bDev) {
      return (aDev === dev1 && bDev === dev2) || (aDev === dev2 && bDev === dev1)
    }
    return aDev === dev1 || aDev === dev2 || bDev === dev1 || bDev === dev2
  }

  // Helper to get/create link accumulator
  const groups = new Map<string, LinkAccumulator>()
  const getOrCreateGroup = (
    id: string,
    cid: string | null,
    devA: string,
    devB: string,
    site1: string,
    site2: string,
  ): LinkAccumulator => {
    let acc = groups.get(id)
    if (!acc) {
      const [siteA, siteZ] = orderedPair(site1, site2)
      acc = {
        id,
        cid,
        edgeId: edgeId(devA, devB),
        siteA,
        siteZ,
        endsByKey: new Map(),
        facts: [],
      }
      groups.set(id, acc)
    }
    return acc
  }

  // Collect unmatched facts for Priority 3 (`pair:`) so 1-to-1 opposite sides collapse cleanly
  interface UnmatchedIsisFact {
    fact: TopologyFact
    localDev: string
    remoteDev: string
    localSite: string
    remoteSite: string
    iface: string
    canonPort: string
    edge: string
  }
  const unmatchedByEdge = new Map<string, UnmatchedIsisFact[]>()

  // Ports with a live UP adjacency whose router or neighbour has no name or site yet (LLDP and the
  // link-state database arrive later than the adjacency): their link is not down, only not known.
  const unplacedUpPorts = new Set<string>()
  const isUnplacedUp = (e: ReliabilityEndRef) => unplacedUpPorts.has(portKey(e.device, e.port))

  for (const f of input.facts) {
    if (f.layer !== 'isis') continue
    const localDev = resolveDev(f.device) ?? f.device
    const localSite = input.deviceSite[localDev]
    const iface = f.iface ?? ''
    const markUnplaced = () => {
      if (iface && f.up && isFactLive(f, localDev)) unplacedUpPorts.add(portKey(localDev, iface))
    }
    if (!localSite) {
      markUnplaced()
      continue
    }

    const canonLocalPort = iface ? canonicalPortName(iface) : ''
    const localCircuit = canonLocalPort ? circuitByPort.get(portKey(localDev, iface)) : undefined

    let remoteDev = resolveDev(f.remote)
    if (!remoteDev && localCircuit) {
      const otherSide =
        localCircuit.a?.deviceName &&
        (resolveDev(localCircuit.a.deviceName) ?? localCircuit.a.deviceName) === localDev
          ? localCircuit.b
          : localCircuit.a
      if (otherSide?.deviceName) {
        remoteDev = resolveDev(otherSide.deviceName)
      }
    }
    if (!remoteDev) {
      markUnplaced()
      continue
    }

    const remoteSite = input.deviceSite[remoteDev]
    if (!remoteSite || localSite === remoteSite) continue // Backbone-only (siteA !== siteZ)

    const lldpPeer = canonLocalPort ? lldpPeerByPort.get(portKey(localDev, iface)) : undefined
    const validLldp = lldpPeer && lldpPeer.device === remoteDev ? lldpPeer : null

    // Priority 1: cid:<cid> via circuits port table (local or LLDP-matched far port)
    let matchedCircuit: TopologyCable | undefined
    if (localCircuit && circuitMatchesPair(localCircuit, localDev, remoteDev)) {
      matchedCircuit = localCircuit
    } else if (validLldp) {
      const farCircuit = circuitByPort.get(portKey(remoteDev, validLldp.port))
      if (farCircuit && circuitMatchesPair(farCircuit, localDev, remoteDev)) {
        matchedCircuit = farCircuit
      }
    }

    if (matchedCircuit) {
      const acc = getOrCreateGroup(
        `cid:${matchedCircuit.id}`,
        matchedCircuit.id,
        localDev,
        remoteDev,
        localSite,
        remoteSite,
      )
      for (const side of [matchedCircuit.a, matchedCircuit.b]) {
        if (!side?.deviceName || !side.name) continue
        const sDev = resolveDev(side.deviceName) ?? side.deviceName
        const sSite = input.deviceSite[sDev]
        if (sSite) addEnd(acc.endsByKey, sDev, side.name, sSite, 3)
      }
      if (iface) addEnd(acc.endsByKey, localDev, iface, localSite, 1)
      if (validLldp) addEnd(acc.endsByKey, remoteDev, validLldp.port, remoteSite, 2)
      acc.facts.push({ fact: f, localDev })
      continue
    }

    // Priority 2: port:<aDev>:<canonA>~<bDev>:<canonB> via bidirectional LLDP physical fact
    if (validLldp && canonLocalPort) {
      const end1 = `${localDev}:${canonLocalPort}`
      const end2 = `${remoteDev}:${validLldp.canonPort}`
      const id = end1 <= end2 ? `port:${end1}~${end2}` : `port:${end2}~${end1}`
      const acc = getOrCreateGroup(id, null, localDev, remoteDev, localSite, remoteSite)
      addEnd(acc.endsByKey, localDev, iface, localSite, 1)
      addEnd(acc.endsByKey, remoteDev, validLldp.port, remoteSite, 2)
      acc.facts.push({ fact: f, localDev })
      continue
    }

    // Priority 3: pair:<aDev>~<bDev>:<canonPort>
    const edge = edgeId(localDev, remoteDev)
    const entry: UnmatchedIsisFact = {
      fact: f,
      localDev,
      remoteDev,
      localSite,
      remoteSite,
      iface,
      canonPort: canonLocalPort || 'unknown',
      edge,
    }
    const list = unmatchedByEdge.get(edge)
    if (list) list.push(entry)
    else unmatchedByEdge.set(edge, [entry])
  }

  // Finalize Priority 3 (`pair:`) groups
  for (const [edge, items] of unmatchedByEdge) {
    const [aDev, bDev] = edge.split('~') as [string, string]
    const aPorts = new Set(items.filter((i) => i.localDev === aDev).map((i) => i.canonPort))
    const bPorts = new Set(items.filter((i) => i.localDev === bDev).map((i) => i.canonPort))
    const canCollapseOneToOne = aPorts.size <= 1 && bPorts.size <= 1

    for (const item of items) {
      let id: string | null = null
      // Preserve an existing previouslyKnown port: or pair: ID on the same edge
      // that owns this exact (device, canonicalPort) so LLDP drops during an outage
      // do not split an existing port: link into a new pair: ID.
      let matchedPairId: string | null = null
      for (const [prevId, prevMeta] of previouslyKnown) {
        if (prevMeta.edgeId !== edge) continue
        const isPort = prevId.startsWith('port:')
        const isPair = prevId.startsWith(`pair:${edge}:`)
        if (!isPort && !isPair) continue
        if (
          prevMeta.ends.some(
            (e) =>
              e.device === item.localDev &&
              canonicalPortName(e.port) === item.canonPort,
          )
        ) {
          if (isPort) {
            id = prevId
            break
          }
          if (!matchedPairId) matchedPairId = prevId
        }
      }
      if (!id) id = matchedPairId
      if (!id) {
        const chosenPort = canCollapseOneToOne
          ? ([...aPorts][0] ?? [...bPorts][0] ?? item.canonPort)
          : item.canonPort
        id = `pair:${aDev}~${bDev}:${chosenPort}`
      }
      const acc = getOrCreateGroup(
        id,
        null,
        item.localDev,
        item.remoteDev,
        item.localSite,
        item.remoteSite,
      )
      if (item.iface) addEnd(acc.endsByKey, item.localDev, item.iface, item.localSite, 1)
      acc.facts.push({ fact: item.fact, localDev: item.localDev })
    }
  }

  const results: EvaluatedBackboneLink[] = []
  const evaluatedIds = new Set<string>()
  const coveredEdgePortKeys = new Set<string>()

  for (const acc of groups.values()) {
    const prevMeta = previouslyKnown.get(acc.id)
    // Seed previously known ends ONLY for devices not already represented in this sample,
    // so missing ends (e.g. admin DOWN or LLDP loss) are preserved while migrated ports cleanly replace old ones.
    if (prevMeta && prevMeta.edgeId === acc.edgeId) {
      const presentDevices = new Set([...acc.endsByKey.values()].map((v) => v.ref.device))
      for (const end of prevMeta.ends) {
        if (!presentDevices.has(end.device)) {
          addEnd(acc.endsByKey, end.device, end.port, end.site, 0)
        }
      }
    }
    const ends = finalizeEnds(acc.endsByKey)
    const provider =
      (acc.cid ? (siteCircuitByCid.get(acc.cid)?.provider ?? null) : null) ??
      prevMeta?.provider ??
      null
    const capacityBps = resolveCapacityBps(ends, acc.cid, prevMeta?.capacityBps ?? null)

    let state: ReliabilityState
    let upSince: string | null = null
    const liveFacts = acc.facts.filter((x) => isFactLive(x.fact, x.localDev))

    const factPorts = acc.facts
      .filter((x) => Boolean(x.fact.iface))
      .map((x) => ({ device: x.localDev, port: x.fact.iface! }))

    if (isAnyEndAdminDown(ends, factPorts)) {
      state = 'maint'
    } else {
      if (liveFacts.length === 0) {
        const missingLiveEnd = ends.some(
          (e) =>
            isExplicitIsisStreamLive(e.device) &&
            !isUnplacedUp(e) &&
            !acc.facts.some((x) => x.localDev === e.device),
        )
        state = missingLiveEnd ? 'down' : 'unknown'
      } else if (
        liveFacts.some(
          (x) => x.fact.down === true || !x.fact.up || x.fact.oneWay === true,
        )
      ) {
        state = 'down'
      } else {
        state = 'up'
        upSince = pickLatestIso(liveFacts.map((x) => x.fact.upSince))
      }
    }

    evaluatedIds.add(acc.id)
    for (const end of ends) {
      coveredEdgePortKeys.add(`${acc.edgeId}|${portKey(end.device, end.port)}`)
    }

    results.push({
      id: acc.id,
      cid: acc.cid,
      edgeId: acc.edgeId,
      siteA: acc.siteA,
      siteZ: acc.siteZ,
      provider,
      capacityBps,
      ends,
      state,
      upSince,
      lastSeenMs: liveFacts.length > 0 || ends.some(isUnplacedUp) ? nowMs : (prevMeta?.lastSeenMs ?? nowMs),
    })
  }

  // Re-evaluate previouslyKnown links absent from active IS-IS facts
  for (const [id, prevMeta] of previouslyKnown) {
    if (evaluatedIds.has(id)) continue

    // Skip superseded IDs whose physical port on the same edge is already actively evaluated
    if (
      prevMeta.ends.some((e) =>
        coveredEdgePortKeys.has(`${prevMeta.edgeId}|${portKey(e.device, e.port)}`),
      )
    ) {
      continue
    }

    // Cabled, or at least still an active circuit: a cancelled one often stays as an inactive record
    const inCircuits =
      prevMeta.cid !== null &&
      (circuitByCid.has(prevMeta.cid) ||
        siteCircuitByCid.get(prevMeta.cid)?.status.toLowerCase() === 'active')
    const hasMonitoredRouter = prevMeta.ends.some((e) => deviceRecordByName.has(e.device))
    if (hasDeviceRecords && !inCircuits && !hasMonitoredRouter) {
      // Removed from NetBox circuits and no monitored router remains -> cleanly stop tracking
      continue
    }
    if (
      input.inventoryLoaded &&
      !inCircuits &&
      (prevMeta.cid !== null || prevMeta.ends.some((e) => input.deviceSite[e.device] !== e.site))
    ) {
      // Circuit gone from NetBox, or a router renamed or moved: the old link no longer exists
      continue
    }

    const endsByKey = new Map<string, { ref: ReliabilityEndRef; priority: number }>()
    if (prevMeta.cid) {
      const c = circuitByCid.get(prevMeta.cid)
      if (c) {
        for (const side of [c.a, c.b]) {
          if (!side?.deviceName || !side.name) continue
          const sDev = resolveDev(side.deviceName) ?? side.deviceName
          const sSite = input.deviceSite[sDev]
          if (sSite) addEnd(endsByKey, sDev, side.name, sSite, 2)
        }
      }
    }
    const circuitDevices = new Set([...endsByKey.values()].map((v) => v.ref.device))
    for (const end of prevMeta.ends) {
      if (!circuitDevices.has(end.device)) {
        addEnd(endsByKey, end.device, end.port, end.site, 1)
      }
    }
    const ends = finalizeEnds(endsByKey)
    const unplacedUp = ends.some(isUnplacedUp)
    const lastSeenMs = unplacedUp ? nowMs : (prevMeta.lastSeenMs ?? nowMs)
    if (prevMeta.cid === null && nowMs - lastSeenMs > UNSEEN_RETIRE_MS) continue
    const circuitNotLoaded = prevMeta.cid !== null && !inCircuits && input.inventoryLoaded === false
    const provider =
      (prevMeta.cid ? (siteCircuitByCid.get(prevMeta.cid)?.provider ?? null) : null) ??
      prevMeta.provider ??
      null
    const capacityBps = resolveCapacityBps(ends, prevMeta.cid, prevMeta.capacityBps)

    let state: ReliabilityState
    if (isAnyEndAdminDown(ends)) {
      state = 'maint'
    } else if (unplacedUp || circuitNotLoaded) {
      state = 'unknown'
    } else if (ends.some((e) => isExplicitIsisStreamLive(e.device))) {
      state = 'down'
    } else {
      state = 'unknown'
    }

    results.push({
      id: prevMeta.id,
      cid: prevMeta.cid,
      edgeId: prevMeta.edgeId,
      siteA: prevMeta.siteA,
      siteZ: prevMeta.siteZ,
      provider,
      capacityBps,
      ends,
      state,
      upSince: null,
      lastSeenMs,
    })
  }

  results.sort((a, b) => a.id.localeCompare(b.id))
  return results
}

// ─────────────────────────────────────────────────────────────────────────────
// Durable Transition Store
// ─────────────────────────────────────────────────────────────────────────────

interface TrackedLink {
  meta: StoredLinkMeta
  active: boolean
  currentState: ReliabilityState
  stateSinceMs: number
  lastTransitionAtMs: number | null
  upSince: string | null
  segments: [number, number, ReliabilityState][]
}

interface PersistedStateV1 {
  version: typeof STORE_SCHEMA_VERSION
  lastSampleAtMs: number | null
  links: Record<string, TrackedLink>
}

type NdjsonEntry =
  | {
      t: number
      op: 'tr'
      id: string
      s: ReliabilityState
      u: string | null
      m?: StoredLinkMeta
    }
  | { t: number; op: 'outage' }
  | { t: number; op: 'retire'; id: string }
  | { t: number; op: 'hb' }

function isValidState(value: unknown): value is ReliabilityState {
  return typeof value === 'string' && VALID_STATES.has(value as ReliabilityState)
}

function parseStoredLinkMeta(raw: unknown): StoredLinkMeta | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.id !== 'string' ||
    (r.cid !== null && typeof r.cid !== 'string') ||
    typeof r.edgeId !== 'string' ||
    typeof r.siteA !== 'string' ||
    typeof r.siteZ !== 'string' ||
    (r.provider !== null && typeof r.provider !== 'string') ||
    (r.capacityBps !== null && (typeof r.capacityBps !== 'number' || !Number.isFinite(r.capacityBps))) ||
    !Array.isArray(r.ends)
  ) {
    return null
  }
  const ends: ReliabilityEndRef[] = []
  for (const e of r.ends) {
    if (!e || typeof e !== 'object') return null
    const er = e as Record<string, unknown>
    if (typeof er.device !== 'string' || typeof er.port !== 'string' || typeof er.site !== 'string') {
      return null
    }
    ends.push({ device: er.device, port: er.port, site: er.site })
  }
  return {
    id: r.id,
    cid: r.cid,
    edgeId: r.edgeId,
    siteA: r.siteA,
    siteZ: r.siteZ,
    provider: r.provider,
    capacityBps: r.capacityBps,
    ends,
    ...(typeof r.lastSeenMs === 'number' && Number.isFinite(r.lastSeenMs) ? { lastSeenMs: r.lastSeenMs } : {}),
  }
}

function parseTrackedLink(id: string, raw: unknown): { link: TrackedLink; complete: boolean } | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const meta = parseStoredLinkMeta(e.meta)
  if (!meta || meta.id !== id) return null
  if (typeof e.active !== 'boolean') return null
  if (!isValidState(e.currentState)) return null
  if (typeof e.stateSinceMs !== 'number' || !Number.isFinite(e.stateSinceMs)) return null
  if (
    e.lastTransitionAtMs !== null &&
    (typeof e.lastTransitionAtMs !== 'number' || !Number.isFinite(e.lastTransitionAtMs))
  ) {
    return null
  }
  if (e.upSince !== null && typeof e.upSince !== 'string') return null
  if (!Array.isArray(e.segments)) return null

  let complete = true
  const segments: [number, number, ReliabilityState][] = []
  for (const seg of e.segments as unknown[]) {
    const [startMs, endMs, state] = Array.isArray(seg) && seg.length === 3 ? (seg as unknown[]) : []
    if (
      typeof startMs !== 'number' ||
      !Number.isFinite(startMs) ||
      typeof endMs !== 'number' ||
      !Number.isFinite(endMs) ||
      !isValidState(state)
    ) {
      complete = false
      continue
    }
    if (endMs > startMs) segments.push([startMs, endMs, state])
  }
  return {
    link: {
      meta,
      active: e.active,
      currentState: e.currentState,
      stateSinceMs: e.stateSinceMs,
      lastTransitionAtMs: e.lastTransitionAtMs,
      upSince: e.upSince,
      segments,
    },
    complete,
  }
}

/** The stored state with every usable link; `damaged` names links lost in whole or in part. Null = not usable at all. */
function parsePersistedState(raw: unknown): (PersistedStateV1 & { damaged: string[] }) | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.version !== STORE_SCHEMA_VERSION) return null
  if (
    r.lastSampleAtMs !== null &&
    (typeof r.lastSampleAtMs !== 'number' || !Number.isFinite(r.lastSampleAtMs))
  ) {
    return null
  }
  if (!r.links || typeof r.links !== 'object' || Array.isArray(r.links)) return null

  const links: Record<string, TrackedLink> = {}
  const damaged: string[] = []
  for (const [id, entry] of Object.entries(r.links as Record<string, unknown>)) {
    const parsed = parseTrackedLink(id, entry)
    if (parsed) links[id] = parsed.link
    if (!parsed?.complete) damaged.push(id)
  }

  return {
    version: STORE_SCHEMA_VERSION,
    lastSampleAtMs: r.lastSampleAtMs,
    links,
    damaged,
  }
}

function parseNdjsonEntry(raw: unknown): NdjsonEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.t !== 'number' || !Number.isFinite(r.t)) return null
  if (r.op === 'hb') return { t: r.t, op: 'hb' }
  if (r.op === 'outage') return { t: r.t, op: 'outage' }
  if (r.op === 'retire' && typeof r.id === 'string') return { t: r.t, op: 'retire', id: r.id }
  if (r.op === 'tr' && typeof r.id === 'string' && isValidState(r.s)) {
    const u = typeof r.u === 'string' ? r.u : null
    if (r.m !== undefined) {
      const m = parseStoredLinkMeta(r.m)
      if (!m || m.id !== r.id) return null
      return { t: r.t, op: 'tr', id: r.id, s: r.s, u, m }
    }
    return { t: r.t, op: 'tr', id: r.id, s: r.s, u }
  }
  return null
}

function pushSegment(
  segments: [number, number, ReliabilityState][],
  startMs: number,
  endMs: number,
  state: ReliabilityState,
): void {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return
  const prev = segments[segments.length - 1]
  if (prev && prev[2] === state && prev[1] === startMs) {
    prev[1] = endMs
  } else {
    segments.push([startMs, endMs, state])
  }
}

export function createReliabilityStore(opts: ReliabilityStoreOptions = {}): ReliabilityStore {
  const dir = opts.dir
  const retentionMs = opts.retentionMs ?? DEFAULT_RETENTION_MS
  const gapThresholdMs = opts.gapThresholdMs ?? DEFAULT_GAP_THRESHOLD_MS
  const compactEveryTransitions =
    opts.compactEveryTransitions ?? DEFAULT_COMPACT_EVERY_TRANSITIONS
  const warn = (msg: string) => {
    opts.onWarn?.(msg)
  }

  const statePath = dir ? join(dir, 'state.json') : null
  const ndjsonPath = dir ? join(dir, 'transitions.ndjson') : null

  const tracked = new Map<string, TrackedLink>()
  let lastSampleAtMs: number | null = null
  let lastPersistedAtMs: number | null = null
  let lastCompactAtMs: number | null = null
  let transitionsSinceCompact = 0

  const applyGapIfNeeded = (nowMs: number) => {
    if (lastSampleAtMs === null || nowMs - lastSampleAtMs <= gapThresholdMs) return
    for (const link of tracked.values()) {
      if (!link.active) continue
      pushSegment(link.segments, link.stateSinceMs, lastSampleAtMs, link.currentState)
      pushSegment(link.segments, lastSampleAtMs, nowMs, 'unknown')
      link.currentState = 'unknown'
      link.stateSinceMs = nowMs
      link.upSince = null
    }
  }

  const applyOutageAt = (nowMs: number) => {
    applyGapIfNeeded(nowMs)
    for (const link of tracked.values()) {
      if (!link.active) continue
      if (link.currentState !== 'unknown') {
        pushSegment(link.segments, link.stateSinceMs, nowMs, link.currentState)
        link.currentState = 'unknown'
        link.stateSinceMs = nowMs
        link.lastTransitionAtMs = nowMs
        link.upSince = null
      }
    }
    lastSampleAtMs = nowMs
  }

  const applyRetireAt = (id: string, nowMs: number) => {
    const link = tracked.get(id)
    if (!link) return
    if (link.currentState !== 'unknown') {
      pushSegment(link.segments, link.stateSinceMs, nowMs, link.currentState)
      link.currentState = 'unknown'
      link.stateSinceMs = nowMs
      link.lastTransitionAtMs = nowMs
      link.upSince = null
    }
    link.active = false
  }

  const appendNdjsonLines = (entries: readonly NdjsonEntry[]): void => {
    if (!dir || !ndjsonPath || entries.length === 0) return
    try {
      mkdirSync(dir, { recursive: true })
      const payload = entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
      appendFileSync(ndjsonPath, payload, 'utf8')
    } catch (err) {
      warn(`reliability-store: failed to append transitions.ndjson: ${(err as Error).message}`)
    }
  }

  const writeSnapshotAtomic = (): void => {
    if (!dir || !statePath || !ndjsonPath) return
    const linksRecord: Record<string, TrackedLink> = {}
    for (const [id, link] of tracked) {
      linksRecord[id] = {
        meta: cloneMeta(link.meta),
        active: link.active,
        currentState: link.currentState,
        stateSinceMs: link.stateSinceMs,
        lastTransitionAtMs: link.lastTransitionAtMs,
        upSince: link.upSince,
        segments: link.segments.map(([s, e, st]) => [s, e, st]),
      }
    }
    const payload: PersistedStateV1 = {
      version: STORE_SCHEMA_VERSION,
      lastSampleAtMs,
      links: linksRecord,
    }
    const tmp = `${statePath}.${randomUUID()}.tmp`
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(tmp, JSON.stringify(payload), 'utf8')
      renameSync(tmp, statePath)
      writeFileSync(ndjsonPath, '', 'utf8')
    } catch (err) {
      try {
        unlinkSync(tmp)
      } catch {
        // temp file may not exist
      }
      warn(`reliability-store: failed to write state.json: ${(err as Error).message}`)
    }
  }

  const pruneRetention = (nowMs: number): void => {
    const cutoff = nowMs - retentionMs
    for (const [id, link] of tracked) {
      const pruned: [number, number, ReliabilityState][] = []
      for (const [startMs, endMs, state] of link.segments) {
        if (endMs <= cutoff) continue
        const clippedStart = Math.max(startMs, cutoff)
        if (endMs > clippedStart) {
          pushSegment(pruned, clippedStart, endMs, state)
        }
      }
      link.segments = pruned
      if (!link.active && link.segments.length === 0 && link.stateSinceMs < cutoff) {
        tracked.delete(id)
      }
    }
  }

  // Load persisted state.json + replay transitions.ndjson on boot
  if (dir && statePath && ndjsonPath) {
    let parsed: ReturnType<typeof parsePersistedState> = null
    let problem: string | null = 'unknown version or layout'
    try {
      parsed = parsePersistedState(JSON.parse(readFileSync(statePath, 'utf8')))
    } catch (err) {
      problem = (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : (err as Error).message
    }
    if (parsed) {
      lastSampleAtMs = parsed.lastSampleAtMs
      lastPersistedAtMs = parsed.lastSampleAtMs
      for (const [id, entry] of Object.entries(parsed.links)) tracked.set(id, entry)
      if (parsed.damaged.length > 0) {
        warn(
          `reliability-store: ${parsed.damaged.length} damaged link(s) in state.json, kept what was readable: ` +
            `${parsed.damaged.join(', ')}; original ${setAside(statePath, 'copy')}`,
        )
      }
    } else if (problem) {
      // the transitions continue this state, so both files are needed to repair it by hand
      if (existsSync(ndjsonPath)) setAside(ndjsonPath, 'copy')
      warn(`reliability-store: cannot read state.json (${problem}); starting empty, original ${setAside(statePath, 'move')}`)
    }

    let rawNdjson: string | null = null
    try {
      rawNdjson = readFileSync(ndjsonPath, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        warn(`reliability-store: failed to read transitions.ndjson: ${(err as Error).message}`)
      }
    }
    if (rawNdjson !== null) {
      const lines = rawNdjson.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!.trim()
        if (!line) continue
        let entry: NdjsonEntry | null = null
        try {
          entry = parseNdjsonEntry(JSON.parse(line))
        } catch (err) {
          warn(`reliability-store: skipping corrupt transitions.ndjson line ${i + 1}: ${(err as Error).message}`)
          continue
        }
        if (!entry) {
          warn(`reliability-store: skipping invalid transitions.ndjson line ${i + 1}`)
          continue
        }
        if (lastSampleAtMs !== null && entry.t < lastSampleAtMs) continue

        applyGapIfNeeded(entry.t)
        if (entry.op === 'hb') {
          lastSampleAtMs = entry.t
        } else if (entry.op === 'outage') {
          applyOutageAt(entry.t)
        } else if (entry.op === 'retire') {
          applyRetireAt(entry.id, entry.t)
          lastSampleAtMs = entry.t
        } else if (entry.op === 'tr') {
          const existing = tracked.get(entry.id)
          if (!existing) {
            if (!entry.m) {
              warn(`reliability-store: skipping transition for unknown link ${entry.id} without metadata`)
              continue
            }
            tracked.set(entry.id, {
              meta: cloneMeta(entry.m),
              active: true,
              currentState: entry.s,
              stateSinceMs: entry.t,
              lastTransitionAtMs: null,
              upSince: entry.u,
              segments: [],
            })
          } else {
            if (entry.m) existing.meta = cloneMeta(entry.m)
            existing.active = true
            if (existing.currentState !== entry.s) {
              pushSegment(existing.segments, existing.stateSinceMs, entry.t, existing.currentState)
              existing.currentState = entry.s
              existing.stateSinceMs = entry.t
              existing.lastTransitionAtMs = entry.t
            }
            existing.upSince = entry.u
          }
          lastSampleAtMs = entry.t
          transitionsSinceCompact += 1
        }
        lastPersistedAtMs = entry.t
      }
    }
  }

  const buildEffectiveSegments = (link: TrackedLink, queryNowMs: number): ReliabilitySegment[] => {
    const out: ReliabilitySegment[] = link.segments.map(([s, e, st]) => [s, e, st])
    if (!link.active || lastSampleAtMs === null) return out
    let openEndMs: number
    if (queryNowMs < lastSampleAtMs) {
      openEndMs = queryNowMs
    } else if (queryNowMs - lastSampleAtMs <= gapThresholdMs) {
      openEndMs = queryNowMs
    } else {
      openEndMs = lastSampleAtMs
    }
    if (openEndMs > link.stateSinceMs) {
      out.push([link.stateSinceMs, openEndMs, link.currentState])
    }
    return out
  }

  const maybeCompact = (nowMs: number): void => {
    if (!dir) return
    const dueByCount = transitionsSinceCompact >= compactEveryTransitions
    const dueByTime =
      lastCompactAtMs !== null && nowMs - lastCompactAtMs >= COMPACT_INTERVAL_MS
    if (dueByCount || dueByTime) {
      compact(nowMs)
    }
  }

  const compact = (nowMs = Date.now()): void => {
    pruneRetention(nowMs)
    writeSnapshotAtomic()
    transitionsSinceCompact = 0
    lastCompactAtMs = nowMs
    lastPersistedAtMs = lastSampleAtMs ?? nowMs
  }

  const flush = (): void => {
    const nowMs = lastSampleAtMs ?? Date.now()
    pruneRetention(nowMs)
    writeSnapshotAtomic()
    transitionsSinceCompact = 0
    lastCompactAtMs = nowMs
    lastPersistedAtMs = nowMs
  }

  const recordSample = (links: readonly EvaluatedBackboneLink[], rawNowMs = Date.now()): void => {
    const nowMs =
      lastSampleAtMs !== null && rawNowMs < lastSampleAtMs ? lastSampleAtMs : rawNowMs
    if (lastCompactAtMs === null) lastCompactAtMs = nowMs

    applyGapIfNeeded(nowMs)

    const seenIds = new Set<string>()
    const pendingEntries: NdjsonEntry[] = []

    for (const link of links) {
      seenIds.add(link.id)
      const sanitizedMeta = cloneMeta(link)
      const existing = tracked.get(link.id)

      if (!existing) {
        tracked.set(link.id, {
          meta: sanitizedMeta,
          active: true,
          currentState: link.state,
          stateSinceMs: nowMs,
          lastTransitionAtMs: null,
          upSince: link.upSince,
          segments: [],
        })
        pendingEntries.push({
          t: nowMs,
          op: 'tr',
          id: link.id,
          s: link.state,
          u: link.upSince,
          m: sanitizedMeta,
        })
        transitionsSinceCompact += 1
      } else {
        const metaChanged = !metaEquals(existing.meta, sanitizedMeta)
        const reactivated = !existing.active
        const stateChanged = existing.currentState !== link.state
        existing.meta = sanitizedMeta // always: lastSeenMs moves without being a change worth logging
        existing.active = true
        existing.upSince = link.upSince

        if (stateChanged) {
          pushSegment(existing.segments, existing.stateSinceMs, nowMs, existing.currentState)
          existing.currentState = link.state
          existing.stateSinceMs = nowMs
          existing.lastTransitionAtMs = nowMs
        }

        if (stateChanged || metaChanged || reactivated) {
          pendingEntries.push({
            t: nowMs,
            op: 'tr',
            id: link.id,
            s: link.state,
            u: link.upSince,
            ...(metaChanged || reactivated ? { m: sanitizedMeta } : {}),
          })
          transitionsSinceCompact += 1
        }
      }
    }

    // Retire previously active links no longer emitted by evaluator
    for (const [id, existing] of tracked) {
      if (!existing.active || seenIds.has(id)) continue
      applyRetireAt(id, nowMs)
      pendingEntries.push({ t: nowMs, op: 'retire', id })
      transitionsSinceCompact += 1
    }

    lastSampleAtMs = nowMs

    if (pendingEntries.length > 0) {
      appendNdjsonLines(pendingEntries)
      lastPersistedAtMs = nowMs
    } else if (
      lastPersistedAtMs === null ||
      nowMs - lastPersistedAtMs >= HEARTBEAT_INTERVAL_MS
    ) {
      appendNdjsonLines([{ t: nowMs, op: 'hb' }])
      lastPersistedAtMs = nowMs
    }

    maybeCompact(nowMs)
  }

  const recordCollectorOutage = (rawNowMs = Date.now()): void => {
    const nowMs =
      lastSampleAtMs !== null && rawNowMs < lastSampleAtMs ? lastSampleAtMs : rawNowMs
    if (lastCompactAtMs === null) lastCompactAtMs = nowMs

    const anyNonUnknown = [...tracked.values()].some((l) => l.currentState !== 'unknown')
    applyOutageAt(nowMs)

    if (anyNonUnknown) {
      appendNdjsonLines([{ t: nowMs, op: 'outage' }])
      transitionsSinceCompact += 1
      lastPersistedAtMs = nowMs
    } else if (
      lastPersistedAtMs === null ||
      nowMs - lastPersistedAtMs >= HEARTBEAT_INTERVAL_MS
    ) {
      appendNdjsonLines([{ t: nowMs, op: 'hb' }])
      lastPersistedAtMs = nowMs
    }

    maybeCompact(nowMs)
  }

  const knownLinks = (): ReadonlyMap<string, StoredLinkMeta> => {
    const out = new Map<string, StoredLinkMeta>()
    for (const [id, link] of tracked) {
      if (!link.active) continue
      out.set(id, cloneMeta(link.meta))
    }
    return out
  }

  const querySummary = (
    window: ReliabilityWindow,
    nowMs = Date.now(),
  ): LinkReliabilityResponse => {
    const spec = RELIABILITY_WINDOW_SPECS[window]
    const windowEndMs = nowMs
    const windowStartMs = windowEndMs - spec.durationSec * 1000
    const samplerStale =
      lastSampleAtMs !== null && windowEndMs - lastSampleAtMs > gapThresholdMs

    const links: BackboneLinkReliability[] = []
    for (const link of tracked.values()) {
      const effectiveSegments = buildEffectiveSegments(link, windowEndMs)
      const metrics = computeWindowMetrics(effectiveSegments, windowStartMs, windowEndMs)
      if (!link.active && metrics.observedSec === 0) continue

      const effectiveCurrentState: ReliabilityState =
        !link.active || samplerStale ? 'unknown' : link.currentState
      const recentBuckets = buildReliabilityBuckets(effectiveSegments, window, windowEndMs)

      links.push({
        id: link.meta.id,
        cid: link.meta.cid,
        edgeId: link.meta.edgeId,
        siteA: link.meta.siteA,
        siteZ: link.meta.siteZ,
        provider: link.meta.provider,
        capacityBps: link.meta.capacityBps,
        ends: link.meta.ends.map((e) => ({ device: e.device, port: e.port, site: e.site })),
        currentState: effectiveCurrentState,
        availabilityPct: metrics.availabilityPct,
        grade: metrics.grade,
        observedSec: metrics.observedSec,
        upSec: metrics.upSec,
        downSec: metrics.downSec,
        maintSec: metrics.maintSec,
        unknownSec: metrics.unknownSec,
        flaps: metrics.flaps,
        mttrSec: metrics.mttrSec,
        upSince: effectiveCurrentState === 'up' ? link.upSince : null,
        lastTransitionAt:
          link.lastTransitionAtMs !== null
            ? new Date(link.lastTransitionAtMs).toISOString()
            : null,
        recentBuckets,
      })
    }

    links.sort((a, b) => {
      const aHas = a.availabilityPct !== null
      const bHas = b.availabilityPct !== null
      if (aHas && !bHas) return -1
      if (!aHas && bHas) return 1
      if (aHas && bHas && a.availabilityPct! !== b.availabilityPct!) {
        return a.availabilityPct! - b.availabilityPct!
      }
      if (a.flaps !== b.flaps) return b.flaps - a.flaps
      return a.id.localeCompare(b.id)
    })

    return {
      window,
      generatedAt: new Date(windowEndMs).toISOString(),
      retentionDays: Math.round(retentionMs / MS_PER_DAY),
      fleet: summarizeFleetReliability(links),
      carriers: rollupCarrierReliability(links),
      links,
    }
  }

  const queryDetail = (
    ids: readonly string[],
    window: ReliabilityWindow,
    nowMs = Date.now(),
  ): LinkReliabilityDetailResponse => {
    const spec = RELIABILITY_WINDOW_SPECS[window]
    const windowEndMs = nowMs
    const windowStartMs = windowEndMs - spec.durationSec * 1000
    const seen = new Set<string>()
    const items: LinkReliabilityDetailItem[] = []

    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      const link = tracked.get(id)
      if (!link) continue
      const effectiveSegments = buildEffectiveSegments(link, windowEndMs)
      items.push({
        id,
        buckets: buildReliabilityBuckets(effectiveSegments, window, windowEndMs),
        outages: extractOutageIntervals(effectiveSegments, windowStartMs, windowEndMs),
      })
    }

    return {
      window,
      generatedAt: new Date(windowEndMs).toISOString(),
      items,
    }
  }

  return {
    recordSample,
    recordCollectorOutage,
    knownLinks,
    querySummary,
    queryDetail,
    flush,
    compact,
  }
}
