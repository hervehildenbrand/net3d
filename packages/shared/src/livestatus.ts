import {
  activeDiscardRate,
  activeErrorRate,
  isPortAdminDown,
  isPortOperDown,
  type CircuitHealthSummary,
  type LacpSummary,
  type LagSummary,
} from './linkhealth'

export interface LiveInterface {
  is_up: boolean
}

interface CableSide {
  deviceName: string | null
  name: string
  termType?: string
  pairedPort?: string | null
}

interface CableLike {
  id: string
  a: CableSide | null
  b: CableSide | null
}

export type CableStatus = 'up' | 'down'

/** Per-direction live rates of a single cable plus resolved capacity (bps). */
export interface CableLiveDirs extends LinkDirs {
  capacityBps: number | null
}

/**
 * One interface's live gNMI rates, as reported by a netstatex collector.
 * On compact wire responses (`?compact=1`), `rxBps`/`txBps`/`capacityBps` omit `null`,
 * `stale` omits `false`, and default healthy `lag`/`lacp` objects are omitted; clients
 * normalize omitted fields back to `null` / `false` before consumption.
 */
export interface LiveIface {
  rxBps: number | null
  txBps: number | null
  capacityBps: number | null
  stale: boolean
  /** Active error rates (errors/sec), present only when > 0. */
  rxErrorsRate?: number | null
  txErrorsRate?: number | null
  /** Active discard rates (discards/sec), present only when > 0. */
  rxDiscardsRate?: number | null
  txDiscardsRate?: number | null
  /** Operational state when not UP (e.g. 'DOWN', 'NOT_PRESENT'). */
  operState?: string | null
  /** Administrative state when DOWN (omitted for normal admin-up ports). */
  adminState?: string | null
  /** Parent LAG bundle name when this port is a bundle member. */
  aggregateId?: string | null
  /** LAG bundle state when this interface is an aggregate bundle. */
  lag?: LagSummary | null
  /** LACP protocol state when this port participates in LACP. */
  lacp?: LacpSummary | null
}

/** Live telemetry for one site: device name -> interface name -> rates. `{}` = no monitored device at this site. */
export interface SiteTelemetry {
  devices: Record<string, Record<string, LiveIface>>
}

const normalizedIfaceCache = new WeakMap<Record<string, LiveIface>, Map<string, LiveIface>>()

function getNormalizedIfaceIndex(ifaces: Record<string, LiveIface>): Map<string, LiveIface> {
  let index = normalizedIfaceCache.get(ifaces)
  if (index) return index
  index = new Map<string, LiveIface>()
  const stripped: [string, LiveIface][] = []
  for (const [k, v] of Object.entries(ifaces)) {
    const lk = k.toLowerCase()
    if (!index.has(lk)) index.set(lk, v)
    if (lk.endsWith('/1')) stripped.push([lk.slice(0, -2), v])
  }
  for (const [base, v] of stripped) {
    if (!index.has(base)) index.set(base, v)
  }
  normalizedIfaceCache.set(ifaces, index)
  return index
}

/**
 * One port's telemetry by its SoT name: exact first, else case-insensitive, letting the collector's
 * lane-1 name stand for an un-laned SoT port (NetBox `ethernet49` = Arista EOS `Ethernet49/1`).
 */
export function liveIface(ifaces: Record<string, LiveIface> | undefined, name: string): LiveIface | undefined {
  if (!ifaces) return undefined
  const direct = ifaces[name]
  if (direct) return direct
  return getNormalizedIfaceIndex(ifaces).get(name.toLowerCase())
}

function reading(telemetry: SiteTelemetry, side: CableSide | null): LiveIface | undefined {
  if (!side?.deviceName) return undefined
  const devIfaces = telemetry.devices[side.deviceName]
  const iface = liveIface(devIfaces, side.name)
  if (!iface) return undefined
  if (
    !iface.stale &&
    !isPortAdminDown(iface.adminState) &&
    !isPortOperDown(iface.operState, iface.adminState) &&
    activeDiscardRate(iface) === 0 &&
    iface.aggregateId
  ) {
    const bundle = liveIface(devIfaces, iface.aggregateId)
    if (bundle && !bundle.stale && !isPortAdminDown(bundle.adminState) && activeDiscardRate(bundle) > 0) {
      return {
        ...iface,
        ...(bundle.rxDiscardsRate != null && bundle.rxDiscardsRate > 0 ? { rxDiscardsRate: bundle.rxDiscardsRate } : {}),
        ...(bundle.txDiscardsRate != null && bundle.txDiscardsRate > 0 ? { txDiscardsRate: bundle.txDiscardsRate } : {}),
      }
    }
  }
  return iface
}

function endDirs(
  a: LiveIface | undefined,
  b: LiveIface | undefined,
): {
  ab: number | null
  ba: number | null
  cap: number | null
  stale: boolean
  down: boolean
  errorRate: number
  discardRate: number
} | null {
  if (!a && !b) return null
  const ab = a?.txBps ?? b?.rxBps ?? null
  const ba = b?.txBps ?? a?.rxBps ?? null
  const known = [a, b].filter((x): x is LiveIface => !!x)
  const stale = known.every((x) => x.stale)
  const anyAdminDown = known.some((x) => isPortAdminDown(x.adminState))
  const down = !anyAdminDown && known.some((x) => !x.stale && isPortOperDown(x.operState, x.adminState))
  const errorRate = known
    .filter((x) => !x.stale && !isPortAdminDown(x.adminState))
    .reduce((sum, x) => sum + activeErrorRate(x), 0)
  const discardRate = known
    .filter((x) => !x.stale && !isPortAdminDown(x.adminState))
    .reduce((sum, x) => sum + activeDiscardRate(x), 0)
  if (ab === null && ba === null && !stale && !down && errorRate === 0 && discardRate === 0) return null
  const caps = known.map((x) => x.capacityBps).filter((c): c is number => !!c)
  const cap = caps.length ? Math.min(...caps) : null
  return { ab, ba, cap, stale, down, errorRate, discardRate }
}

export function sumDirs(parts: LinkDirs[]): LinkDirs | null {
  if (!parts.length) return null
  const fresh = parts.filter((p) => !p.stale)
  const sum = (pick: (p: LinkDirs) => DirLive): DirLive => {
    let bps: number | null = null
    let pct: number | null = null
    for (const d of fresh.map(pick)) {
      if (d.bps !== null) bps = (bps ?? 0) + d.bps
      if (d.pct !== null) pct = Math.max(pct ?? 0, d.pct)
    }
    return { bps, pct }
  }
  const down = fresh.some((p) => p.down === true)
  const errorRate = fresh.reduce((s, p) => s + (p.errorRate && p.errorRate > 0 ? p.errorRate : 0), 0)
  const discardRate = fresh.reduce((s, p) => s + (p.discardRate && p.discardRate > 0 ? p.discardRate : 0), 0)
  return {
    ab: sum((p) => p.ab),
    ba: sum((p) => p.ba),
    stale: fresh.length === 0,
    ...(down ? { down: true } : {}),
    ...(errorRate > 0 ? { errorRate } : {}),
    ...(discardRate > 0 ? { discardRate } : {}),
  }
}

export function linkDirections(telemetry: SiteTelemetry, a: string, members: CableLike[]): LinkDirs | null {
  const used = new Set<string>()
  const keyOf = (side: CableSide | null): string | null =>
    side?.deviceName ? `${side.deviceName}\0${side.name.toLowerCase().replace(/\/1$/, '')}` : null
  const parts: LinkDirs[] = []
  for (const m of members) {
    const ra = reading(telemetry, m.a)
    const rb = reading(telemetry, m.b)
    const ka = ra ? keyOf(m.a) : null
    const kb = rb ? keyOf(m.b) : null
    if ((ka && used.has(ka)) || (kb && used.has(kb))) continue // same physical port already counted
    const d = endDirs(ra, rb)
    if (!d) continue
    if (ka) used.add(ka)
    if (kb) used.add(kb)
    const dir = (bps: number | null): DirLive => ({ bps, pct: d.cap && bps !== null ? (bps * 100) / d.cap : null })
    const fwd = m.a?.deviceName === a
    parts.push({
      ab: dir(fwd ? d.ab : d.ba),
      ba: dir(fwd ? d.ba : d.ab),
      stale: d.stale,
      ...(d.down ? { down: true } : {}),
      ...(d.errorRate > 0 ? { errorRate: d.errorRate } : {}),
      ...(d.discardRate > 0 ? { discardRate: d.discardRate } : {}),
    })
  }
  return sumDirs(parts)
}

/** A cable's live utilisation, derived from its endpoints' telemetry. */
export interface CableLive {
  pct: number | null
  bps: number | null
  stale: boolean
  /** True when a fresh, non-admin-down monitored endpoint reports operState DOWN / NOT_PRESENT. */
  down?: boolean
  /** Combined active error rate (errors/sec) across fresh endpoints, present only when > 0. */
  errorRate?: number
  /** Combined active discard rate (discards/sec) across fresh endpoints, present only when > 0. */
  discardRate?: number
}

/** Live traffic in one direction of a circuit or link: what leaves one site toward the other. */
export interface DirLive {
  bps: number | null
  pct: number | null
}

/** Both directions of a link between ends A and B; `ab` is the traffic leaving A. `stale`: every member with telemetry is stale (both rates are then null). */
export interface LinkDirs {
  ab: DirLive
  ba: DirLive
  stale: boolean
  /** True when a fresh, non-admin-down monitored endpoint reports operState DOWN / NOT_PRESENT. */
  down?: boolean
  /** Combined active error rate (errors/sec) across fresh endpoints, present only when > 0. */
  errorRate?: number
  /** Combined active discard rate (discards/sec) across fresh endpoints, present only when > 0. */
  discardRate?: number
}

/** A circuit's live state plus its per-direction rates, keyed by the site the traffic leaves. */
export interface CircuitLive extends CableLive {
  dirs?: Record<string, DirLive>
  /** Pure-gNMI circuit endpoint health (optics, PPS, errors/discards, flaps, MTU). */
  health?: CircuitHealthSummary
}

/** One circuit end at a known site: the device port that site's own cable connects to circuit `cid`. */
export interface CircuitEnd {
  cid: string
  site: string
  deviceName: string
  name: string
}

const PANEL_SEP = '\0'

function isPanelPort(side: CableSide | null): side is CableSide & { deviceName: string } {
  return !!side?.deviceName && (side.termType === 'front-port' || side.termType === 'rear-port')
}

function buildPanelIndex(cables: CableLike[]): {
  pairs: Map<string, string>
  byPort: Map<string, CableLike[]>
} | null {
  let hasPanel = false
  for (const c of cables) {
    if (isPanelPort(c.a) || isPanelPort(c.b)) {
      hasPanel = true
      break
    }
  }
  if (!hasPanel) return null

  const pairs = new Map<string, string>()
  const byPort = new Map<string, CableLike[]>()
  const addPort = (side: CableSide | null, cable: CableLike) => {
    if (!side?.deviceName) return
    const key = `${side.deviceName}${PANEL_SEP}${side.name}`
    const list = byPort.get(key)
    if (list) list.push(cable)
    else byPort.set(key, [cable])
    if (side.termType === 'front-port' && side.pairedPort) {
      const rearKey = `${side.deviceName}${PANEL_SEP}${side.pairedPort}`
      pairs.set(key, rearKey)
      pairs.set(rearKey, key)
    }
  }
  for (const c of cables) {
    addPort(c.a, c)
    addPort(c.b, c)
  }
  return { pairs, byPort }
}

/** Resolve the active LiveIface on one side of a cable, walking through passive front/rear patch panels. */
function resolveSideReading(
  telemetry: SiteTelemetry,
  startSide: CableSide | null,
  startCableId: string,
  panelIndex: { pairs: Map<string, string>; byPort: Map<string, CableLike[]> } | null,
): LiveIface | undefined {
  const direct = reading(telemetry, startSide)
  if (direct || !panelIndex || !isPanelPort(startSide)) return direct

  const visitedPorts = new Set<string>()
  const usedCables = new Set<string>([startCableId])
  let cur: CableSide | null = startSide

  while (isPanelPort(cur)) {
    const curKey = `${cur.deviceName}${PANEL_SEP}${cur.name}`
    if (visitedPorts.has(curKey)) return undefined
    visitedPorts.add(curKey)

    const pairedKey = panelIndex.pairs.get(curKey)
    if (!pairedKey || visitedPorts.has(pairedKey)) return undefined
    visitedPorts.add(pairedKey)

    const candidates = panelIndex.byPort.get(pairedKey)
    if (!candidates) return undefined

    let nextSide: CableSide | null = null
    for (const c of candidates) {
      if (usedCables.has(c.id)) continue
      const aKey = c.a?.deviceName ? `${c.a.deviceName}${PANEL_SEP}${c.a.name}` : null
      const bKey = c.b?.deviceName ? `${c.b.deviceName}${PANEL_SEP}${c.b.name}` : null
      if (aKey === pairedKey) {
        usedCables.add(c.id)
        nextSide = c.b
        break
      }
      if (bKey === pairedKey) {
        usedCables.add(c.id)
        nextSide = c.a
        break
      }
    }
    if (!nextSide) return undefined
    const found = reading(telemetry, nextSide)
    if (found) return found
    cur = nextSide
  }
  return undefined
}

/**
 * Map per-direction live gNMI rates onto cables, propagating through passive patch panels.
 * `ab` is traffic leaving side A toward side B; `ba` is traffic leaving side B toward side A.
 */
export function mapCableDirections(telemetry: SiteTelemetry, cables: CableLike[]): Map<string, CableLiveDirs> {
  const panelIndex = buildPanelIndex(cables)
  const result = new Map<string, CableLiveDirs>()
  for (const c of cables) {
    const ra = resolveSideReading(telemetry, c.a, c.id, panelIndex)
    const rb = resolveSideReading(telemetry, c.b, c.id, panelIndex)
    const d = endDirs(ra, rb)
    if (!d) continue
    const dir = (bps: number | null): DirLive => ({ bps, pct: d.cap && bps !== null ? (bps * 100) / d.cap : null })
    result.set(c.id, {
      ab: dir(d.ab),
      ba: dir(d.ba),
      stale: d.stale,
      capacityBps: d.cap,
      ...(d.down ? { down: true } : {}),
      ...(d.errorRate > 0 ? { errorRate: d.errorRate } : {}),
      ...(d.discardRate > 0 ? { discardRate: d.discardRate } : {}),
    })
  }
  return result
}

/**
 * Map live gNMI interface rates onto documented cables (including chains through passive patch panels).
 * Each direction prefers that side's own tx rate, falling back to the peer's rx when that side isn't
 * itself monitored or its tx rate is null. Cables with no monitored end, or whose rates are still
 * initializing, are absent from the result (render as today).
 */
export function mapTelemetryToCables(telemetry: SiteTelemetry, cables: CableLike[]): Map<string, CableLive> {
  const dirs = mapCableDirections(telemetry, cables)
  const result = new Map<string, CableLive>()
  for (const [id, d] of dirs) {
    // ponytail: LAG/ae capacity is null -> pct null; sum member speeds if LAG utilisation matters
    const bps = d.ab.bps !== null || d.ba.bps !== null ? Math.max(d.ab.bps ?? 0, d.ba.bps ?? 0) : null
    const pct = d.capacityBps && bps !== null ? (bps * 100) / d.capacityBps : null
    result.set(id, {
      pct,
      bps,
      stale: d.stale,
      ...(d.down ? { down: true } : {}),
      ...(d.errorRate && d.errorRate > 0 ? { errorRate: d.errorRate } : {}),
      ...(d.discardRate && d.discardRate > 0 ? { discardRate: d.discardRate } : {}),
    })
  }
  return result
}

/**
 * Color documented cables with live NAPALM interface state for one device.
 * Subinterface readings (et-0/0/0.0) also satisfy their base interface.
 */
export function mapInterfacesToCables(
  interfaces: Record<string, LiveInterface>,
  cables: CableLike[],
  deviceName: string,
): Map<string, CableStatus> {
  const byName = new Map<string, boolean>()
  for (const [name, i] of Object.entries(interfaces)) {
    byName.set(name, i.is_up)
    const base = name.split('.')[0]!
    if (base !== name && !byName.has(base)) byName.set(base, i.is_up)
  }

  const result = new Map<string, CableStatus>()
  for (const c of cables) {
    const side = [c.a, c.b].find((s) => s?.deviceName === deviceName)
    if (!side) continue
    const up = byName.get(side.name)
    if (up === undefined) continue
    result.set(c.id, up ? 'up' : 'down')
  }
  return result
}

/**
 * Color documented cables with live gNMI interface state for one device (stale ports omitted).
 * Uses `liveIface()` so case and Arista `/1` lane-suffix differences match consistently.
 */
export function mapGnmiInterfacesToCables(
  interfaces: Record<string, LiveIface>,
  cables: CableLike[],
  deviceName: string,
): Map<string, CableStatus> {
  const result = new Map<string, CableStatus>()
  for (const c of cables) {
    const side = [c.a, c.b].find((s) => s?.deviceName === deviceName)
    if (!side) continue
    const iface = liveIface(interfaces, side.name)
    if (!iface || iface.stale) continue
    const isDown =
      iface.adminState?.toUpperCase() === 'DOWN' ||
      Boolean(iface.operState && iface.operState.toUpperCase() !== 'UP')
    result.set(c.id, isDown ? 'down' : 'up')
  }
  return result
}

interface CircuitCableEnd {
  kind: string
  name: string
  deviceName: string | null
}

export interface CircuitCableLike {
  a: CircuitCableEnd | null
  b: CircuitCableEnd | null
}

/** The circuit id and device port a cable joins, or null when it is not a device↔circuit cable. */
function circuitEndOf(c: CircuitCableLike): { cid: string; deviceName: string; name: string } | null {
  const sides = [c.a, c.b].filter((s): s is CircuitCableEnd => !!s)
  const circuitEnd = sides.find((s) => s.kind === 'circuit' && s.name)
  const deviceEnd = sides.find((s) => s.kind === 'device' && s.deviceName)
  if (!circuitEnd || !deviceEnd?.deviceName) return null
  return { cid: circuitEnd.name, deviceName: deviceEnd.deviceName, name: deviceEnd.name }
}

/** Collect device endpoints per circuit cid from cables that connect a device to a circuit. */
export function circuitLinks(cables: CircuitCableLike[]): CableLike[] {
  const byCid = new Map<string, CableSide[]>()

  for (const c of cables) {
    const end = circuitEndOf(c)
    if (!end) continue
    const ends = byCid.get(end.cid) ?? []
    if (ends.some((e) => e.deviceName === end.deviceName && e.name === end.name)) continue
    ends.push({ deviceName: end.deviceName, name: end.name })
    byCid.set(end.cid, ends)
  }

  return [...byCid].map(([id, [a, b]]) => ({ id, a: a ?? null, b: b ?? null }))
}

/** Circuit ends located by the site whose own cables reach them (first port per circuit and site). */
export function circuitEnds(sites: { site: string; cables: CircuitCableLike[] }[]): CircuitEnd[] {
  const seen = new Set<string>()
  const result: CircuitEnd[] = []
  for (const { site, cables } of sites) {
    for (const c of cables) {
      const end = circuitEndOf(c)
      if (!end || seen.has(`${end.cid}\n${site}`)) continue
      seen.add(`${end.cid}\n${site}`)
      result.push({ ...end, site })
    }
  }
  return result
}

/**
 * Per-direction live rates for each circuit, keyed by the site the traffic leaves. The rate out of
 * site S is S's own port tx, else the far port's rx (the mapTelemetryToCables rule). `pairOf` names
 * both sites of a circuit, so one monitored end still yields both directions; without it the sites
 * come from the located ends. Circuits with no monitored end are absent.
 */
export function circuitDirections(
  telemetry: SiteTelemetry,
  ends: CircuitEnd[],
  pairOf: ReadonlyMap<string, readonly [string, string]> = new Map(),
): Map<string, Record<string, DirLive>> {
  const at = (e: CircuitEnd | undefined): LiveIface | undefined =>
    e ? liveIface(telemetry.devices[e.deviceName], e.name) : undefined
  const byCid = new Map<string, CircuitEnd[]>()
  for (const e of ends) byCid.set(e.cid, [...(byCid.get(e.cid) ?? []), e])

  const result = new Map<string, Record<string, DirLive>>()
  for (const [cid, cidEnds] of byCid) {
    const [s1, s2] = pairOf.get(cid) ?? [...new Set(cidEnds.map((e) => e.site))]
    if (!s1) continue
    const i1 = at(cidEnds.find((e) => e.site === s1))
    const i2 = s2 ? at(cidEnds.find((e) => e.site === s2)) : undefined
    const known = [i1, i2].filter((x): x is LiveIface => !!x)
    if (known.length === 0) continue

    const caps = known.map((x) => x.capacityBps).filter((c): c is number => !!c)
    const cap = caps.length ? Math.min(...caps) : null
    const dir = (bps: number | null): DirLive => ({ bps, pct: cap && bps !== null ? (bps * 100) / cap : null })
    const dirs: Record<string, DirLive> = { [s1]: dir(i1?.txBps ?? i2?.rxBps ?? null) }
    if (s2) dirs[s2] = dir(i2?.txBps ?? i1?.rxBps ?? null)
    result.set(cid, dirs)
  }
  return result
}
