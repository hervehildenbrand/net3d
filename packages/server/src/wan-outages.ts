import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  WAN_OUTAGES_VERSION,
  baseInterface,
  buildDeviceNameIndex,
  canonicalIgpOutageId,
  canonicalPortName,
  formatCapacityShort,
  hasAnyBgpStubAdminDownLink,
  isBgpStubAdminDown,
  isBgpStubDown,
  isCircuitAllAdminDown,
  isCircuitDown,
  isPortAdminDown,
  portHealthAlerts,
  resolveDeviceName,
  summarizeWanOutages,
  type BgpCategory,
  type BgpExternalStub,
  type CircuitEndHealth,
  type CircuitHealthSummary,
  type SiteCircuit,
  type TopologyFact,
  type WanOutageCategory,
  type WanOutageRecord,
  type WanOutageResolution,
  type WanOutagesResponse,
  type WanOutageStatus,
  type WanOutageTarget,
} from '@net3d/shared'
import { redactIpAddresses } from './netstatex-metrics'
import { setAside } from './persistence'
import { UNSEEN_RETIRE_MS } from './reliability-store'

const STORE_FILE_NAME = 'wan-outages.json'
const DEFAULT_MAX_HISTORY = 500
const DEFAULT_MAX_HISTORY_AGE_MS = 30 * 86_400_000
const DEFAULT_HEARTBEAT_PERSIST_MS = 300_000

const VALID_CATEGORIES = new Set<WanOutageCategory>(['backbone', 'transit', 'ixp', 'pni', 'scrub'])
const VALID_BGP_CATEGORIES = new Set<BgpCategory>(['transit', 'ixp', 'pni', 'scrub'])
const VALID_STATUSES = new Set<WanOutageStatus>(['down', 'admin_down', 'recovered'])
const VALID_RESOLUTIONS = new Set<WanOutageResolution>(['recovered', 'admin_down', 'not_observed'])

export interface WanOutagePersistedDoc {
  version: typeof WAN_OUTAGES_VERSION
  active: WanOutageRecord[]
  adminDown: WanOutageRecord[]
  history: WanOutageRecord[]
  lastPolledAt: string | null
  updatedAt: string
}

export interface WanOutageStore {
  get(): WanOutagePersistedDoc | null
  put(doc: WanOutagePersistedDoc): void
}

export interface CollectWanOutageInput {
  circuits?: readonly SiteCircuit[]
  circuitHealthByCid?: ReadonlyMap<string, CircuitHealthSummary>
  /** Optional map of circuit CID -> endpoint router names for identifying circuits on failed snapshot routers. */
  circuitDevicesByCid?: ReadonlyMap<string, readonly string[]>
  /** Optional set of router names whose /interface-snapshots fetch failed past stale grace. */
  failedCircuitDevices?: ReadonlySet<string>
  /** Same for the routers behind the BGP stubs. */
  failedBgpDevices?: ReadonlySet<string>
  topologyFacts?: readonly TopologyFact[]
  deviceSite?: Readonly<Record<string, string>>
  bgpStubs?: readonly BgpExternalStub[]
  circuitsCovered: boolean
  topologyCovered: boolean
  /** One IGP could not be read: what is seen down counts, but no adjacency outage can be closed. */
  topologyPartial?: boolean
  bgpCovered: boolean
}

export interface WanOutageObservation {
  id: string
  state: 'down' | 'admin_down'
  record: Omit<
    WanOutageRecord,
    'startedAt' | 'lastSeenAt' | 'recoveredAt' | 'durationSec' | 'resolution' | 'unobservedSince'
  >
}

export interface CollectedWanOutageSample {
  observations: WanOutageObservation[]
  observedUpIds: Set<string>
  /**
   * What exactly was seen up, per outage ID: `router:port`, plus `router:*` for circuits (one port per
   * router) and `router:port two-way` where the link-state database confirms both directions.
   */
  upPorts?: ReadonlyMap<string, ReadonlySet<string>>
  /** Specific outage IDs whose router telemetry partially failed; hold state without incrementing miss count. */
  uncoveredIds?: Set<string>
  /** Router names whose circuit snapshot collection failed; active/adminDown circuit records referencing them are held. */
  failedCircuitDevices?: Set<string>
  /** Outage IDs of every active circuit in the source of truth; a circuit outage outside it is over. */
  activeCircuitIds?: ReadonlySet<string>
  /** IGP outage IDs that are explained by their circuit (down or shut) and no longer stand on their own. */
  closedIds?: ReadonlyMap<string, WanOutageResolution>
  coveredPrefixes: { circuit: boolean; igp: boolean; bgp: boolean }
}

export interface WanOutageTrackerOptions {
  store?: WanOutageStore
  maxHistory?: number
  maxHistoryAgeMs?: number
  heartbeatPersistMs?: number
  onWarn?: (msg: string) => void
}

export interface WanOutageTracker {
  reconcile(sample: CollectedWanOutageSample, nowIso?: string): WanOutagesResponse
  snapshot(nowIso?: string): WanOutagesResponse
}

/** Reason of an adjacency that only the link-state database shows as broken. */
const ONE_WAY_SUFFIX = ' one-way'

/** True when every port an outage was opened for is up again, not just the rest of the link. */
function isSeenUpAgain(outage: WanOutageRecord, upPorts: ReadonlySet<string> | undefined): boolean {
  if (!upPorts) return true
  return outage.interfaces.every((port) => {
    const reasons = outage.reasons.filter((reason) => reason.startsWith(`${port} `))
    if (reasons.length === 0) return true // listed for information only
    if (reasons.some((reason) => reason.endsWith(ONE_WAY_SUFFIX))) return upPorts.has(`${port} two-way`)
    return upPorts.has(port) || upPorts.has(`${port.slice(0, port.indexOf(':'))}:*`)
  })
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === 'string')
}

function isValidTarget(v: unknown): v is WanOutageTarget {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Record<string, unknown>
  if (t.type === 'circuit') {
    return typeof t.cid === 'string' && typeof t.siteA === 'string' && typeof t.siteZ === 'string'
  }
  if (t.type === 'igp') {
    return (
      typeof t.deviceA === 'string' &&
      typeof t.deviceB === 'string' &&
      typeof t.siteA === 'string' &&
      typeof t.siteZ === 'string'
    )
  }
  if (t.type === 'bgp') {
    return (
      typeof t.stubId === 'string' &&
      typeof t.site === 'string' &&
      typeof t.category === 'string' &&
      VALID_BGP_CATEGORIES.has(t.category as BgpCategory)
    )
  }
  return false
}

function isValidRecord(v: unknown): v is WanOutageRecord {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  if (typeof r.id !== 'string' || r.id.length === 0) return false
  if (typeof r.category !== 'string' || !VALID_CATEGORIES.has(r.category as WanOutageCategory)) return false
  if (typeof r.status !== 'string' || !VALID_STATUSES.has(r.status as WanOutageStatus)) return false
  if (typeof r.title !== 'string' || typeof r.subtitle !== 'string') return false
  if (!isStringArray(r.sites) || !isStringArray(r.devices) || !isStringArray(r.interfaces)) return false
  if (!isStringArray(r.cids) || !isStringArray(r.reasons)) return false
  if (r.provider !== null && typeof r.provider !== 'string') return false
  if (r.asn !== null && (typeof r.asn !== 'number' || !Number.isFinite(r.asn))) return false
  if (r.capacityBps !== null && (typeof r.capacityBps !== 'number' || !Number.isFinite(r.capacityBps))) return false
  if (typeof r.startedAt !== 'string' || typeof r.lastSeenAt !== 'string') return false
  if (r.recoveredAt !== null && typeof r.recoveredAt !== 'string') return false
  if (r.durationSec !== null && (typeof r.durationSec !== 'number' || !Number.isFinite(r.durationSec))) return false
  if (r.unobservedSince !== undefined && r.unobservedSince !== null && typeof r.unobservedSince !== 'string') {
    return false
  }
  if (
    r.resolution !== undefined &&
    (typeof r.resolution !== 'string' || !VALID_RESOLUTIONS.has(r.resolution as WanOutageResolution))
  ) {
    return false
  }
  return isValidTarget(r.target)
}

function cloneTarget(target: WanOutageTarget): WanOutageTarget {
  if (target.type === 'circuit') {
    return { type: 'circuit', cid: target.cid, siteA: target.siteA, siteZ: target.siteZ }
  }
  if (target.type === 'igp') {
    return {
      type: 'igp',
      deviceA: target.deviceA,
      deviceB: target.deviceB,
      siteA: target.siteA,
      siteZ: target.siteZ,
    }
  }
  return { type: 'bgp', stubId: target.stubId, site: target.site, category: target.category }
}

function cloneRecord(r: WanOutageRecord): WanOutageRecord {
  return {
    id: r.id,
    category: r.category,
    status: r.status,
    title: r.title,
    subtitle: r.subtitle,
    sites: [...r.sites],
    devices: [...r.devices],
    interfaces: [...r.interfaces],
    cids: [...r.cids],
    provider: r.provider,
    asn: r.asn,
    capacityBps: r.capacityBps,
    reasons: [...r.reasons],
    startedAt: r.startedAt,
    lastSeenAt: r.lastSeenAt,
    recoveredAt: r.recoveredAt,
    durationSec: r.durationSec,
    ...(r.unobservedSince ? { unobservedSince: r.unobservedSince } : {}),
    ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
    target: cloneTarget(r.target),
  }
}

/**
 * On disk a `not_observed` record has its own field instead of the resolution: the version before it
 * rejects the whole file on a resolution it does not know, which would lose all outages on a rollback.
 */
type StoredHistoryRecord = WanOutageRecord & { closedUnobserved?: true }

function toStored(r: WanOutageRecord): StoredHistoryRecord {
  if (r.resolution !== 'not_observed') return r
  const { resolution: _resolution, ...rest } = r
  return { ...rest, closedUnobserved: true }
}

function fromStored(r: StoredHistoryRecord): WanOutageRecord {
  return { ...cloneRecord(r), ...(r.closedUnobserved ? { resolution: 'not_observed' as const } : {}) }
}

/** The stored outages with every usable record; `damaged` names the others. Null = not usable at all. */
function asPersistedDoc(parsed: unknown): { doc: WanOutagePersistedDoc; damaged: string[] } | null {
  if (typeof parsed !== 'object' || parsed === null) return null
  const d = parsed as Partial<WanOutagePersistedDoc>
  if (d.version !== WAN_OUTAGES_VERSION) return null
  if (typeof d.updatedAt !== 'string') return null
  if (d.lastPolledAt !== null && typeof d.lastPolledAt !== 'string') return null
  if (!Array.isArray(d.active) || !Array.isArray(d.adminDown) || !Array.isArray(d.history)) return null

  const damaged: string[] = []
  const usable = (records: unknown[]): WanOutageRecord[] =>
    records.filter((r): r is WanOutageRecord => {
      if (isValidRecord(r)) return true
      damaged.push(String((r as { id?: unknown } | null)?.id || '(no id)'))
      return false
    })
  const doc: WanOutagePersistedDoc = {
    version: WAN_OUTAGES_VERSION,
    active: usable(d.active).map(cloneRecord),
    adminDown: usable(d.adminDown).map(cloneRecord),
    history: usable(d.history).map(fromStored),
    lastPolledAt: d.lastPolledAt,
    updatedAt: d.updatedAt,
  }
  return { doc, damaged }
}

/** Atomic JSON store for persisted WAN outage state (`<dir>/wan-outages.json`). */
export function createWanOutageStore(dir: string, onWarn?: (msg: string) => void): WanOutageStore {
  const target = join(dir, STORE_FILE_NAME)

  return {
    get(): WanOutagePersistedDoc | null {
      let loaded: ReturnType<typeof asPersistedDoc> = null
      let problem = 'unknown version or layout'
      try {
        loaded = asPersistedDoc(JSON.parse(readFileSync(target, 'utf8')))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        problem = (err as Error).message
      }
      if (!loaded) {
        onWarn?.(`wan-outages: cannot read ${STORE_FILE_NAME} (${problem}); starting empty, original ${setAside(target, 'move')}`)
        return null
      }
      if (loaded.damaged.length > 0) {
        onWarn?.(
          `wan-outages: skipped ${loaded.damaged.length} damaged record(s) in ${STORE_FILE_NAME}: ` +
            `${loaded.damaged.join(', ')}; original ${setAside(target, 'copy')}`,
        )
      }
      return loaded.doc
    },

    put(doc: WanOutagePersistedDoc): void {
      const tmp = `${target}.${randomUUID()}.tmp`
      const data = JSON.stringify({ ...doc, history: doc.history.map(toStored) }, null, 2)
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(tmp, data, 'utf8')
        renameSync(tmp, target)
      } catch (err) {
        try {
          unlinkSync(tmp)
        } catch {
          // temp file may not exist; ignore
        }
        throw err
      }
    },
  }
}

function pushUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value)
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}

function devicePairKey(a: string, b: string): string {
  return a <= b ? `${a}~${b}` : `${b}~${a}`
}

function portMatchKey(device: string, iface: string): string {
  return `${device}|${canonicalPortName(baseInterface(iface))}`
}

function sanitizeText(text: string): string {
  return redactIpAddresses(text).trim()
}

function resolveCircuitCapacityBps(circuit: SiteCircuit, ends: readonly CircuitEndHealth[]): number | null {
  let maxCap: number | null = null
  for (const end of ends) {
    if (typeof end.capacityBps === 'number' && Number.isFinite(end.capacityBps) && end.capacityBps > 0) {
      if (maxCap === null || end.capacityBps > maxCap) maxCap = end.capacityBps
    }
  }
  if (maxCap !== null) return maxCap
  if (typeof circuit.commitRate === 'number' && Number.isFinite(circuit.commitRate) && circuit.commitRate > 0) {
    return circuit.commitRate * 1_000
  }
  return null
}

function resolveStubCapacityBps(stub: BgpExternalStub): number | null {
  let sum = 0
  let sawLinkCap = false
  for (const lnk of stub.links ?? []) {
    if (typeof lnk.capacityBps === 'number' && Number.isFinite(lnk.capacityBps) && lnk.capacityBps > 0) {
      sum += lnk.capacityBps
      sawLinkCap = true
    }
  }
  if (sawLinkCap) return sum
  const liveCap = stub.live?.capacityBps
  return typeof liveCap === 'number' && Number.isFinite(liveCap) && liveCap > 0 ? liveCap : null
}

interface MonitoredCircuitRef {
  id: string
  state: 'down' | 'admin_down' | 'up'
  siteA: string
  siteZ: string
  ends: readonly CircuitEndHealth[]
  observation: WanOutageObservation | null
}

function formatIgpReason(fact: TopologyFact, device: string = fact.device): string {
  const proto = fact.layer === 'isis' ? 'IS-IS' : 'OSPF'
  const portPrefix = fact.iface ? `${device}:${fact.iface}` : device
  if (fact.oneWay && !fact.down) {
    return sanitizeText(`${portPrefix} ${proto}${ONE_WAY_SUFFIX}`)
  }
  const cleanLabel = sanitizeText(fact.label)
  return cleanLabel ? sanitizeText(`${portPrefix} ${proto} ${cleanLabel}`) : `${portPrefix} ${proto} DOWN`
}

/**
 * Pure observation collector across backbone circuits, inter-site IGP adjacencies,
 * and external BGP stubs (Transit/IXP/PNI/Scrub).
 */
export function collectWanOutageObservations(input: CollectWanOutageInput): CollectedWanOutageSample {
  const observations: WanOutageObservation[] = []
  const observedUpIds = new Set<string>()
  const upPorts = new Map<string, Set<string>>()
  const uncoveredIds = new Set<string>()
  const closedIds = new Map<string, WanOutageResolution>()
  const coveredPrefixes = {
    circuit: Boolean(input.circuitsCovered),
    igp: Boolean(input.topologyCovered) && !input.topologyPartial,
    bgp: Boolean(input.bgpCovered),
  }

  const deviceSite = input.deviceSite ?? {}
  const nameIndex = buildDeviceNameIndex(Object.entries(deviceSite))
  const resolveDev = (name: string | null | undefined): string | null => {
    if (!name) return null
    if (Object.hasOwn(deviceSite, name)) return name
    return resolveDeviceName(name, nameIndex, null)
  }

  const withResolvedNames = (devices: ReadonlySet<string> | undefined): Set<string> => {
    const out = new Set<string>()
    for (const rawDev of devices ?? []) {
      out.add(rawDev)
      const resolved = resolveDev(rawDev)
      if (resolved) out.add(resolved)
    }
    return out
  }
  const failedCircuitDevs = withResolvedNames(input.failedCircuitDevices)
  const failedBgpDevs = withResolvedNames(input.failedBgpDevices)
  const hasFailedDevice = (devs: readonly string[] | undefined, failed = failedCircuitDevs): boolean => {
    if (failed.size === 0 || !devs || devs.length === 0) return false
    return devs.some((d) => {
      if (failed.has(d)) return true
      const resolved = resolveDev(d)
      return resolved !== null && failed.has(resolved)
    })
  }

  const circuitsByDevicePair = new Map<string, MonitoredCircuitRef[]>()
  const circuitsByPort = new Map<string, MonitoredCircuitRef[]>()

  // 1. Backbone circuits (circuit:<cid>)
  if (coveredPrefixes.circuit) {
    const circuits = [...(input.circuits ?? [])].sort((a, b) => a.cid.localeCompare(b.cid))
    for (const c of circuits) {
      if (c.status.toLowerCase() !== 'active' || c.siteA === c.siteZ) continue
      const id = `circuit:${c.cid}`
      const health = input.circuitHealthByCid?.get(c.cid)
      const knownCircuitDevs = input.circuitDevicesByCid?.get(c.cid)
      const circuitHasFailedRouter =
        hasFailedDevice(knownCircuitDevs) ||
        hasFailedDevice(health?.ends.map((e) => e.device))

      if (!health || health.ends.length === 0) {
        if (circuitHasFailedRouter) {
          uncoveredIds.add(id)
        }
        continue
      }

      const allAdminDown = isCircuitAllAdminDown(health)
      const down = !allAdminDown && isCircuitDown(health)
      const state: 'down' | 'admin_down' | 'up' = allAdminDown ? 'admin_down' : down ? 'down' : 'up'

      let obs: WanOutageObservation | null = null
      if (state === 'up') {
        if (circuitHasFailedRouter) {
          // One endpoint router failed snapshot collection — cannot confirm recovery or count a miss
          uncoveredIds.add(id)
        } else {
          const allFresh = health.ends.every((e) => !e.stale)
          const hasOperUp = health.ends.some(
            (e) => !isPortAdminDown(e.adminState) && e.operState?.toUpperCase() === 'UP',
          )
          if (allFresh && hasOperUp) {
            observedUpIds.add(id)
            const upEnds = health.ends.filter((e) => e.operState?.toUpperCase() === 'UP')
            upPorts.set(id, new Set(upEnds.map((e) => `${e.device}:*`)))
          }
        }
      } else {
        const provider = c.provider ? sanitizeText(c.provider) : null
        const capacityBps = resolveCircuitCapacityBps(c, health.ends)
        const capLabel = formatCapacityShort(capacityBps)
        const subtitleParts = [provider, capLabel].filter((p): p is string => Boolean(p))
        const subtitle = subtitleParts.length > 0 ? subtitleParts.join(' · ') : 'Backbone circuit'

        const reasons: string[] = []
        const sortedEnds = [...health.ends].sort(
          (a, b) => a.device.localeCompare(b.device) || a.iface.localeCompare(b.iface),
        )
        for (const end of sortedEnds) {
          if (isPortAdminDown(end.adminState)) {
            pushUnique(reasons, `${end.device}:${end.iface} Admin DOWN`)
            continue
          }
          const alerts = portHealthAlerts(end, end.operState, end.adminState)
          for (const r of alerts.reasons) {
            pushUnique(reasons, sanitizeText(`${end.device}:${end.iface} ${r}`))
          }
        }
        if (reasons.length === 0) {
          reasons.push(state === 'admin_down' ? 'Circuit Admin DOWN' : 'Circuit DOWN')
        }

        obs = {
          id,
          state,
          record: {
            id,
            category: 'backbone',
            status: state,
            title: sanitizeText(`${c.siteA} ↔ ${c.siteZ} · ${c.cid}`),
            subtitle,
            sites: [c.siteA, c.siteZ],
            devices: sortedUnique(sortedEnds.map((e) => e.device)),
            interfaces: sortedUnique(sortedEnds.map((e) => `${e.device}:${e.iface}`)),
            cids: [c.cid],
            provider,
            asn: null,
            capacityBps,
            reasons,
            target: { type: 'circuit', cid: c.cid, siteA: c.siteA, siteZ: c.siteZ },
          },
        }
        observations.push(obs)
      }

      const ref: MonitoredCircuitRef = {
        id,
        state,
        siteA: c.siteA,
        siteZ: c.siteZ,
        ends: health.ends,
        observation: obs,
      }
      const uniqueDevs = sortedUnique(health.ends.map((e) => resolveDev(e.device) ?? e.device))
      for (let i = 0; i < uniqueDevs.length; i++) {
        for (let j = i + 1; j < uniqueDevs.length; j++) {
          const pair = devicePairKey(uniqueDevs[i]!, uniqueDevs[j]!)
          const list = circuitsByDevicePair.get(pair)
          if (list) list.push(ref)
          else circuitsByDevicePair.set(pair, [ref])
        }
      }
      for (const end of health.ends) {
        const pk = portMatchKey(resolveDev(end.device) ?? end.device, end.iface)
        const list = circuitsByPort.get(pk)
        if (list) list.push(ref)
        else circuitsByPort.set(pk, [ref])
      }
    }
  }

  // 2. Inter-site IGP adjacencies (igp:<min>~<max>), deduplicated against monitored circuits
  if (input.topologyCovered) {
    interface ResolvedIgpFact {
      fact: TopologyFact
      device: string
      remote: string
    }
    interface IgpPairBucket {
      devA: string
      devB: string
      siteA: string
      siteB: string
      downFacts: ResolvedIgpFact[]
      upCount: number
      upPorts: Set<string>
    }
    const pairs = new Map<string, IgpPairBucket>()

    const igpFacts = (input.topologyFacts ?? [])
      .filter((f) => (f.layer === 'isis' || f.layer === 'ospf') && !f.stale && f.remote !== null && f.remote !== '')
      .sort((a, b) => {
        const ka = `${a.layer}|${a.device}|${a.iface ?? ''}|${a.remote ?? ''}|${a.label}`
        const kb = `${b.layer}|${b.device}|${b.iface ?? ''}|${b.remote ?? ''}|${b.label}`
        return ka.localeCompare(kb)
      })

    for (const fact of igpFacts) {
      const resolvedDevice = resolveDev(fact.device)
      const resolvedRemote = resolveDev(fact.remote)
      if (!resolvedDevice || !resolvedRemote || resolvedDevice === resolvedRemote) continue
      const devSite = deviceSite[resolvedDevice]
      const remSite = deviceSite[resolvedRemote]
      if (!devSite || !remSite || devSite === remSite) continue

      const [devA, devB] =
        resolvedDevice <= resolvedRemote ? [resolvedDevice, resolvedRemote] : [resolvedRemote, resolvedDevice]
      const siteA = deviceSite[devA]!
      const siteB = deviceSite[devB]!
      const pairKey = `${devA}~${devB}`

      let bucket = pairs.get(pairKey)
      if (!bucket) {
        bucket = { devA, devB, siteA, siteB, downFacts: [], upCount: 0, upPorts: new Set() }
        pairs.set(pairKey, bucket)
      }

      if (fact.down || fact.oneWay) {
        bucket.downFacts.push({ fact, device: resolvedDevice, remote: resolvedRemote })
      } else if (fact.up) {
        bucket.upCount++
        bucket.upPorts.add(`${resolvedDevice}:${fact.iface}`)
        // a metric comes from a live link-state database, so a missing one-way mark means something
        if (typeof fact.metric === 'number') bucket.upPorts.add(`${resolvedDevice}:${fact.iface} two-way`)
      }
    }

    for (const [pairKey, bucket] of [...pairs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const igpId = canonicalIgpOutageId(bucket.devA, bucket.devB)
      upPorts.set(igpId, bucket.upPorts)

      if (bucket.downFacts.length === 0) {
        if (bucket.upCount > 0) {
          observedUpIds.add(igpId)
        }
        continue
      }

      // Filter out down IGP facts on a specific port whose monitored circuit(s) are all admin_down
      // (e.g. parallel backbone links where one port is shut for maintenance while the sibling stays UP).
      const activeDownFacts = bucket.downFacts.filter((entry) => {
        if (!entry.fact.iface) return true
        const portCircuits = circuitsByPort.get(portMatchKey(entry.device, entry.fact.iface))
        if (!portCircuits || portCircuits.length === 0) return true
        return !portCircuits.every((c) => c.state === 'admin_down')
      })

      if (activeDownFacts.length === 0) {
        if (bucket.upCount > 0) {
          observedUpIds.add(igpId)
          for (const { device, fact } of bucket.downFacts) bucket.upPorts.add(`${device}:${fact.iface}`) // shut on purpose
        } else {
          closedIds.set(igpId, 'admin_down')
        }
        continue
      }

      // Find monitored circuits matching this router pair (or matching exact port on same site pair)
      let matchedCircuits = circuitsByDevicePair.get(pairKey) ?? []
      if (matchedCircuits.length === 0) {
        const byPort = new Map<string, MonitoredCircuitRef>()
        for (const entry of activeDownFacts) {
          if (!entry.fact.iface) continue
          const candidates = circuitsByPort.get(portMatchKey(entry.device, entry.fact.iface)) ?? []
          for (const ref of candidates) {
            const sameSites =
              (ref.siteA === bucket.siteA && ref.siteZ === bucket.siteB) ||
              (ref.siteA === bucket.siteB && ref.siteZ === bucket.siteA)
            if (sameSites) byPort.set(ref.id, ref)
          }
        }
        matchedCircuits = [...byPort.values()]
      }

      // Suppress IGP down when every monitored circuit on this pair is administratively shut down
      if (matchedCircuits.length > 0 && matchedCircuits.every((c) => c.state === 'admin_down')) {
        closedIds.set(igpId, 'admin_down')
        continue
      }

      // Fold IGP down reasons into any down monitored circuit(s) on this pair (no duplicate outage)
      const downCircuits = matchedCircuits.filter(
        (c): c is MonitoredCircuitRef & { observation: WanOutageObservation } =>
          c.state === 'down' && c.observation !== null,
      )
      if (downCircuits.length > 0) {
        closedIds.set(igpId, 'not_observed')
        for (const entry of activeDownFacts) {
          const reason = formatIgpReason(entry.fact, entry.device)
          const portMatched = entry.fact.iface
            ? downCircuits.filter((c) =>
                c.ends.some(
                  (e) =>
                    (resolveDev(e.device) ?? e.device) === entry.device &&
                    canonicalPortName(baseInterface(e.iface)) === canonicalPortName(baseInterface(entry.fact.iface!)),
                ),
              )
            : []
          const targets = portMatched.length > 0 ? portMatched : downCircuits
          for (const target of targets) {
            pushUnique(target.observation.record.reasons, reason)
          }
        }
        continue
      }

      // Otherwise emit standalone inter-site IGP outage
      const layers = new Set(activeDownFacts.map((e) => e.fact.layer))
      const protoTitle =
        layers.size === 1 ? (layers.has('isis') ? 'IS-IS' : 'OSPF') : 'IGP'
      const reasons: string[] = []
      const ifaces: string[] = []
      for (const entry of activeDownFacts) {
        pushUnique(reasons, formatIgpReason(entry.fact, entry.device))
        if (entry.fact.iface) pushUnique(ifaces, `${entry.device}:${entry.fact.iface}`)
      }

      observations.push({
        id: igpId,
        state: 'down',
        record: {
          id: igpId,
          category: 'backbone',
          status: 'down',
          title: sanitizeText(`${bucket.siteA} ↔ ${bucket.siteB} · ${protoTitle}`),
          subtitle: `${bucket.devA} ↔ ${bucket.devB}`,
          sites: [bucket.siteA, bucket.siteB],
          devices: [bucket.devA, bucket.devB],
          interfaces: sortedUnique(ifaces),
          cids: [],
          provider: null,
          asn: null,
          capacityBps: null,
          reasons,
          target: {
            type: 'igp',
            deviceA: bucket.devA,
            deviceB: bucket.devB,
            siteA: bucket.siteA,
            siteZ: bucket.siteB,
          },
        },
      })
    }
  }

  // 3. External BGP stubs (bgp:<stub.id>)
  if (coveredPrefixes.bgp) {
    const stubs = [...(input.bgpStubs ?? [])].sort((a, b) => a.id.localeCompare(b.id))
    for (const stub of stubs) {
      const id = `bgp:${stub.id}`
      const allAdminDown = isBgpStubAdminDown(stub)
      const down = !allAdminDown && isBgpStubDown(stub)
      const partialAdminDown = !allAdminDown && !down && hasAnyBgpStubAdminDownLink(stub)

      if (!down && hasFailedDevice(stub.routers, failedBgpDevs)) {
        // The ports of this router could not be read: neither up nor shut can be concluded
        uncoveredIds.add(id)
        continue
      }

      if (!allAdminDown && !down && !partialAdminDown) {
        // Standby DDoS scrub (0/N sessions, physical port UP) and healthy stubs enter observedUpIds
        // only when telemetry (and any matched physical links) are fresh.
        const links = stub.links ?? []
        const linksFresh = links.every((l) => !l.stale)
        // A scrub stub is judged by its port alone (0 sessions is its normal state); without a port
        // and without a session there is nothing that was seen up.
        const fresh =
          stub.category === 'scrub' && links.length > 0
            ? linksFresh
            : !stub.stale && linksFresh && (stub.category !== 'scrub' || stub.sessionsUp > 0)
        if (fresh) {
          observedUpIds.add(id)
          const upLinks = links.filter((l) => l.operState?.toUpperCase() === 'UP')
          upPorts.set(id, new Set(upLinks.map((l) => `${l.router}:${l.interface}`)))
        }
        continue
      }

      const state: 'down' | 'admin_down' = down ? 'down' : 'admin_down'
      const sortedLinks = [...(stub.links ?? [])].sort(
        (a, b) => a.router.localeCompare(b.router) || a.interface.localeCompare(b.interface),
      )
      const reasons: string[] = []

      if (state === 'admin_down') {
        const shutLinks = sortedLinks.filter((lnk) => isPortAdminDown(lnk.adminState))
        for (const lnk of shutLinks) {
          pushUnique(reasons, `${lnk.router}:${lnk.interface} Admin DOWN`)
        }
        if (reasons.length === 0) reasons.push('Admin DOWN')

        const shutDevices =
          shutLinks.length > 0 ? sortedUnique(shutLinks.map((l) => l.router)) : sortedUnique(stub.routers)
        const shutIfaces =
          shutLinks.length > 0
            ? sortedUnique(shutLinks.map((l) => `${l.router}:${l.interface}`))
            : sortedUnique(stub.interfaces)

        const cleanLabel = sanitizeText(stub.label)
        observations.push({
          id,
          state: 'admin_down',
          record: {
            id,
            category: stub.category,
            status: 'admin_down',
            title: sanitizeText(`${stub.site} · ${cleanLabel}`),
            subtitle: `${stub.category.toUpperCase()} · ${stub.sessionsUp}/${stub.sessionsTotal} up`,
            sites: [stub.site],
            devices: shutDevices,
            interfaces: shutIfaces,
            cids: [],
            provider: cleanLabel || null,
            asn: stub.asn,
            capacityBps: resolveStubCapacityBps(stub),
            reasons,
            target: { type: 'bgp', stubId: stub.id, site: stub.site, category: stub.category },
          },
        })
      } else {
        if (stub.category !== 'scrub' && stub.sessionsTotal > 0 && stub.sessionsUp === 0 && !stub.stale) {
          pushUnique(reasons, `BGP 0/${stub.sessionsTotal} sessions UP`)
        }
        for (const lnk of sortedLinks) {
          if (isPortAdminDown(lnk.adminState)) {
            pushUnique(reasons, `${lnk.router}:${lnk.interface} Admin DOWN`)
            continue
          }
          const alerts = portHealthAlerts(lnk.health, lnk.operState, lnk.adminState)
          for (const r of alerts.reasons) {
            pushUnique(reasons, sanitizeText(`${lnk.router}:${lnk.interface} ${r}`))
          }
        }
        if (reasons.length === 0) reasons.push('BGP stub DOWN')

        const devices = sortedUnique([
          ...stub.routers,
          ...sortedLinks.map((l) => l.router),
        ])
        const interfaces = sortedUnique([
          ...stub.interfaces,
          ...sortedLinks.map((l) => `${l.router}:${l.interface}`),
        ])
        const cleanLabel = sanitizeText(stub.label)

        observations.push({
          id,
          state: 'down',
          record: {
            id,
            category: stub.category,
            status: 'down',
            title: sanitizeText(`${stub.site} · ${cleanLabel}`),
            subtitle: `${stub.category.toUpperCase()} · ${stub.sessionsUp}/${stub.sessionsTotal} up`,
            sites: [stub.site],
            devices,
            interfaces,
            cids: [],
            provider: cleanLabel || null,
            asn: stub.asn,
            capacityBps: resolveStubCapacityBps(stub),
            reasons,
            target: { type: 'bgp', stubId: stub.id, site: stub.site, category: stub.category },
          },
        })
      }
    }
  }

  observations.sort((a, b) => a.id.localeCompare(b.id))
  return {
    observations,
    observedUpIds,
    upPorts,
    ...(uncoveredIds.size > 0 ? { uncoveredIds } : {}),
    ...(failedCircuitDevs.size > 0 ? { failedCircuitDevices: failedCircuitDevs } : {}),
    ...(closedIds.size > 0 ? { closedIds } : {}),
    ...(input.circuits
      ? {
          activeCircuitIds: new Set(
            input.circuits.filter((c) => c.status.toLowerCase() === 'active').map((c) => `circuit:${c.cid}`),
          ),
        }
      : {}),
    coveredPrefixes,
  }
}

function isPrefixCovered(
  id: string,
  covered: CollectedWanOutageSample['coveredPrefixes'],
): boolean {
  if (id.startsWith('circuit:')) return covered.circuit
  if (id.startsWith('igp:')) return covered.igp
  if (id.startsWith('bgp:')) return covered.bgp
  return false
}

function computeDurationSec(startedAt: string, endMs: number): number {
  const startMs = Date.parse(startedAt)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0
  return Math.max(0, Math.floor((endMs - startMs) / 1000))
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function targetsEqual(a: WanOutageTarget, b: WanOutageTarget): boolean {
  if (a.type !== b.type) return false
  if (a.type === 'circuit' && b.type === 'circuit') {
    return a.cid === b.cid && a.siteA === b.siteA && a.siteZ === b.siteZ
  }
  if (a.type === 'igp' && b.type === 'igp') {
    return (
      a.deviceA === b.deviceA &&
      a.deviceB === b.deviceB &&
      a.siteA === b.siteA &&
      a.siteZ === b.siteZ
    )
  }
  if (a.type === 'bgp' && b.type === 'bgp') {
    return a.stubId === b.stubId && a.site === b.site && a.category === b.category
  }
  return false
}

function obsContentChanged(
  existing: WanOutageRecord,
  next: WanOutageObservation['record'],
): boolean {
  return (
    existing.category !== next.category ||
    existing.title !== next.title ||
    existing.subtitle !== next.subtitle ||
    existing.provider !== next.provider ||
    existing.asn !== next.asn ||
    existing.capacityBps !== next.capacityBps ||
    !arraysEqual(existing.sites, next.sites) ||
    !arraysEqual(existing.devices, next.devices) ||
    !arraysEqual(existing.interfaces, next.interfaces) ||
    !arraysEqual(existing.cids, next.cids) ||
    !arraysEqual(existing.reasons, next.reasons) ||
    !targetsEqual(existing.target, next.target)
  )
}

function buildRecordFromObs(
  obs: WanOutageObservation['record'],
  status: 'down' | 'admin_down',
  startedAt: string,
  lastSeenAt: string,
): WanOutageRecord {
  return {
    id: obs.id,
    category: obs.category,
    status,
    title: obs.title,
    subtitle: obs.subtitle,
    sites: [...obs.sites],
    devices: [...obs.devices],
    interfaces: [...obs.interfaces],
    cids: [...obs.cids],
    provider: obs.provider,
    asn: obs.asn,
    capacityBps: obs.capacityBps,
    reasons: [...obs.reasons],
    startedAt,
    lastSeenAt,
    recoveredAt: null,
    durationSec: null,
    target: cloneTarget(obs.target),
  }
}

function sortOngoing(records: WanOutageRecord[]): WanOutageRecord[] {
  return records.sort((a, b) => {
    const am = Date.parse(a.startedAt)
    const bm = Date.parse(b.startedAt)
    const cmp = (Number.isFinite(am) ? am : 0) - (Number.isFinite(bm) ? bm : 0)
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id)
  })
}

function sortHistory(records: WanOutageRecord[]): WanOutageRecord[] {
  return records.sort((a, b) => {
    const am = Date.parse(a.recoveredAt ?? a.startedAt)
    const bm = Date.parse(b.recoveredAt ?? b.startedAt)
    const cmp = (Number.isFinite(bm) ? bm : 0) - (Number.isFinite(am) ? am : 0)
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id)
  })
}

/**
 * Stateful WAN outage tracker: reconciles periodic observation samples into
 * active outages, admin-down maintenance items, and bounded recovery history,
 * with restart hydration, coverage guards, and throttled persistence. An outage ends when
 * the link is seen up (or shut); without data it stays open as "not observed".
 */
export function createWanOutageTracker(opts: WanOutageTrackerOptions = {}): WanOutageTracker {
  const store = opts.store
  const maxHistory = opts.maxHistory ?? DEFAULT_MAX_HISTORY
  const maxHistoryAgeMs = opts.maxHistoryAgeMs ?? DEFAULT_MAX_HISTORY_AGE_MS
  const heartbeatPersistMs = opts.heartbeatPersistMs ?? DEFAULT_HEARTBEAT_PERSIST_MS
  const onWarn = opts.onWarn

  const active = new Map<string, WanOutageRecord>()
  const adminDown = new Map<string, WanOutageRecord>()
  let history: WanOutageRecord[] = []
  const missCounts = new Map<string, number>()

  let lastPolledAt: string | null = null
  let updatedAt: string = new Date().toISOString()
  let lastPersistedAtMs: number | null = null

  if (store) {
    try {
      const hydrated = store.get()
      if (hydrated) {
        for (const rec of hydrated.active) {
          active.set(rec.id, cloneRecord(rec))
        }
        for (const rec of hydrated.adminDown) {
          adminDown.set(rec.id, cloneRecord(rec))
        }
        history = hydrated.history.map(cloneRecord)
        lastPolledAt = hydrated.lastPolledAt
        updatedAt = hydrated.updatedAt
        const persistedMs = Date.parse(hydrated.updatedAt)
        lastPersistedAtMs = Number.isFinite(persistedMs) ? persistedMs : null
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      onWarn?.(`wan-outages store read failed: ${msg}`)
    }
  }

  function buildResponse(nowIso?: string): WanOutagesResponse {
    const effectiveNowIso = nowIso ?? new Date().toISOString()
    const parsedNow = Date.parse(effectiveNowIso)
    const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now()
    const activeList = sortOngoing([...active.values()].map(cloneRecord))
    const adminDownList = sortOngoing([...adminDown.values()].map(cloneRecord))
    const historyList = sortHistory(history.map(cloneRecord))
    return {
      version: WAN_OUTAGES_VERSION,
      active: activeList,
      adminDown: adminDownList,
      history: historyList,
      summary: summarizeWanOutages(activeList, adminDownList, historyList, nowMs),
      lastPolledAt,
      updatedAt,
    }
  }

  function persist(nowMs: number): void {
    if (!store) return
    const doc: WanOutagePersistedDoc = {
      version: WAN_OUTAGES_VERSION,
      active: sortOngoing([...active.values()].map(cloneRecord)),
      adminDown: sortOngoing([...adminDown.values()].map(cloneRecord)),
      history: sortHistory(history.map(cloneRecord)),
      lastPolledAt,
      updatedAt,
    }
    try {
      store.put(doc)
      lastPersistedAtMs = nowMs
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      onWarn?.(`wan-outages store write failed: ${msg}`)
    }
  }

  return {
    reconcile(sample: CollectedWanOutageSample, nowIso = new Date().toISOString()): WanOutagesResponse {
      const parsedNow = Date.parse(nowIso)
      const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now()

      const obsById = new Map<string, WanOutageObservation>()
      for (const obs of sample.observations) {
        const prev = obsById.get(obs.id)
        if (!prev || (prev.state !== 'down' && obs.state === 'down')) {
          obsById.set(obs.id, obs)
        }
      }

      let structuralChange = false
      let heartbeatChanged = false
      const transitionedToAdmin = new Set<string>()
      const transitionedToActive = new Set<string>()

      const closeOutage = (existing: WanOutageRecord, resolution: WanOutageResolution, endIso = nowIso) => {
        active.delete(existing.id)
        const { unobservedSince: _unobserved, ...record } = cloneRecord(existing)
        history.push({
          ...record,
          status: 'recovered',
          recoveredAt: endIso,
          durationSec: computeDurationSec(existing.startedAt, Date.parse(endIso)),
          resolution,
        })
        structuralChange = true
      }

      // 1. Reconcile currently active outages
      for (const [id, existing] of [...active.entries()]) {
        const obs = obsById.get(id)
        if (obs && obs.state === 'down') {
          if (existing.unobservedSince || obsContentChanged(existing, obs.record)) {
            structuralChange = true
          } else {
            heartbeatChanged = true
          }
          active.set(id, buildRecordFromObs(obs.record, 'down', existing.startedAt, nowIso))
          continue
        }

        if (obs && obs.state === 'admin_down') {
          closeOutage(existing, 'admin_down')
          adminDown.set(id, buildRecordFromObs(obs.record, 'admin_down', nowIso, nowIso))
          transitionedToAdmin.add(id)
          continue
        }

        // Not observed down or admin_down
        if (!isPrefixCovered(id, sample.coveredPrefixes)) continue // cold boot or 503: nothing was looked at

        if (id.startsWith('circuit:') && sample.activeCircuitIds && !sample.activeCircuitIds.has(id)) {
          closeOutage(existing, 'not_observed')
          continue
        }

        const isIdUncovered =
          Boolean(sample.uncoveredIds?.has(id)) ||
          (id.startsWith('circuit:') &&
            Boolean(sample.failedCircuitDevices?.size) &&
            existing.devices.some((d) => sample.failedCircuitDevices!.has(d)))
        if (isIdUncovered) continue // failed router snapshot: keep as it is

        if (sample.observedUpIds.has(id) && isSeenUpAgain(existing, sample.upPorts?.get(id))) {
          closeOutage(existing, 'recovered')
          continue
        }

        const closedAs = sample.closedIds?.get(id)
        if (closedAs) {
          closeOutage(existing, closedAs)
          continue
        }

        // Covered miss: missing data is not a recovery, so the outage stays open and says so
        if (!existing.unobservedSince) {
          active.set(id, { ...existing, unobservedSince: nowIso })
          structuralChange = true
        } else if (nowMs - Date.parse(existing.unobservedSince) > UNSEEN_RETIRE_MS) {
          closeOutage(existing, 'not_observed', existing.unobservedSince)
        }
      }

      // 2. Reconcile currently admin_down items
      for (const [id, existing] of [...adminDown.entries()]) {
        if (transitionedToAdmin.has(id)) continue
        const obs = obsById.get(id)

        if (obs && obs.state === 'admin_down') {
          missCounts.delete(id)
          if (obsContentChanged(existing, obs.record)) {
            structuralChange = true
          } else {
            heartbeatChanged = true
          }
          adminDown.set(id, buildRecordFromObs(obs.record, 'admin_down', existing.startedAt, nowIso))
          continue
        }

        if (obs && obs.state === 'down') {
          adminDown.delete(id)
          missCounts.delete(id)
          active.set(id, buildRecordFromObs(obs.record, 'down', nowIso, nowIso))
          transitionedToActive.add(id)
          structuralChange = true
          continue
        }

        const isIdUncovered =
          Boolean(sample.uncoveredIds?.has(id)) ||
          (id.startsWith('circuit:') &&
            Boolean(sample.failedCircuitDevices?.size) &&
            existing.devices.some((d) => sample.failedCircuitDevices!.has(d)))
        if (!isPrefixCovered(id, sample.coveredPrefixes) || isIdUncovered) {
          continue
        }

        if (sample.observedUpIds.has(id)) {
          adminDown.delete(id)
          missCounts.delete(id)
          structuralChange = true
          continue
        }

        const misses = (missCounts.get(id) ?? 0) + 1
        if (misses < 2) {
          missCounts.set(id, misses)
        } else {
          adminDown.delete(id)
          missCounts.delete(id)
          structuralChange = true
        }
      }

      // 3. Add newly observed down / admin_down items
      for (const obs of obsById.values()) {
        if (active.has(obs.id) || adminDown.has(obs.id) || transitionedToActive.has(obs.id) || transitionedToAdmin.has(obs.id)) {
          continue
        }
        missCounts.delete(obs.id)
        if (obs.state === 'down') {
          active.set(obs.id, buildRecordFromObs(obs.record, 'down', nowIso, nowIso))
        } else {
          adminDown.set(obs.id, buildRecordFromObs(obs.record, 'admin_down', nowIso, nowIso))
        }
        structuralChange = true
      }

      // 4. Prune history by age and max count
      const beforeCount = history.length
      sortHistory(history)
      if (maxHistoryAgeMs > 0) {
        const cutoff = nowMs - maxHistoryAgeMs
        history = history.filter((r) => {
          const ts = Date.parse(r.recoveredAt ?? r.startedAt)
          return Number.isFinite(ts) && ts >= cutoff
        })
      }
      if (maxHistory >= 0 && history.length > maxHistory) {
        history = history.slice(0, maxHistory)
      }
      if (history.length !== beforeCount) {
        structuralChange = true
      }

      lastPolledAt = nowIso
      updatedAt = nowIso

      // 5. Persist immediately on structural change; throttle heartbeat-only writes
      if (store) {
        const heartbeatDue =
          heartbeatChanged &&
          (lastPersistedAtMs === null || nowMs - lastPersistedAtMs >= heartbeatPersistMs)
        if (structuralChange || heartbeatDue) {
          persist(nowMs)
        }
      }

      return buildResponse(nowIso)
    },

    snapshot(nowIso?: string): WanOutagesResponse {
      return buildResponse(nowIso)
    },
  }
}
