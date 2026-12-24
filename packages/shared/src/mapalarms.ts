/**
 * Pure map-level alarm aggregation, down-link detection, and link bounding-box
 * helpers shared across the world map overlay and Alarms right panel.
 * Zero DOM/Leaflet imports — runs directly in Vitest node environment.
 */
import type { BgpCategory, BgpExternalStub } from './bgp'
import type { DeviceHealthAlarm, TempAlarmGauge } from './devicehealth'
import {
  activeTotalErrorRate,
  circuitActiveErrorRate,
  isCircuitAllAdminDown,
  isCircuitDown,
  isPortAdminDown,
  isPortLineDown,
  maxSeverity,
  portHealthAlerts,
  type LinkHealthSeverity,
  type PortHealthSnapshot,
} from './linkhealth'
import type { CircuitLive } from './livestatus'
import type { LogicalLayer } from './logical'

export type MapAlarmKind = 'down' | 'scrub' | 'error' | 'optic' | 'igp' | 'bgp' | 'device' | 'warn'
export type MapAlarmSeverity = 'crit' | 'warn'

/** Structural subset of web ArcLine consumed by buildMapAlarms without DOM/web coupling. */
export interface MapAlarmLinkInput {
  key: string
  siteA: string
  siteZ: string
  title: string
  cids: string[]
  paths: { whole: [number, number][][] }
  igpDown?: boolean
  igpStale?: boolean
  isisOneWay?: boolean
  isisAsymmetric?: boolean
  lldpUnconfirmed?: boolean
  metric?: { a: number | null; z: number | null } | null
  layersPresent?: LogicalLayer[]
  edgeNodes?: readonly [string, string]
}

export type MapAlarmTarget =
  | {
      type: 'link'
      linkKey: string
      siteA: string
      siteZ: string
      paths: [number, number][][]
      requiredLayers: LogicalLayer[]
      cids?: string[]
      edgeNodes?: readonly [string, string]
    }
  | {
      type: 'bgp'
      stubId: string
      site: string
      category: BgpCategory
      latLng: [number, number] | null
    }
  | {
      type: 'device'
      device: string
      site: string
      latLng: [number, number] | null
    }

export interface OpticAlarmGauge {
  label: string
  /** Normalized transceiver type/reach label when known (e.g. "100GBASE-ZR", "10G-SFP+-SR"). */
  pmd?: string | null
  axis: 'rx' | 'tx'
  minDbm: number
  maxDbm: number
  severity: LinkHealthSeverity
  lowAlarmDbm: number | null
  lowWarnDbm: number | null
  highWarnDbm: number | null
  highAlarmDbm: number | null
}

export interface MapAlarm {
  id: string
  kind: MapAlarmKind
  severity: MapAlarmSeverity
  isDown: boolean
  title: string
  subtitle: string
  reasons: string[]
  /** Deduplicated transceiver types involved in optical alarms / RX LOS / TX fault on this link or stub. */
  opticTypes?: string[]
  opticGauges?: OpticAlarmGauge[]
  tempGauges?: TempAlarmGauge[]
  target: MapAlarmTarget
}

export interface MapAlarmCounts {
  total: number
  down: number
  crit: number
  warn: number
}

export interface LineDownInfo {
  down: boolean
  badgeLabel: string | null
  downCircuits: number
  totalCircuits: number
  allAdminDown: boolean
}

export interface BuildMapAlarmsInput {
  lines: readonly MapAlarmLinkInput[]
  circuitLive: ReadonlyMap<string, CircuitLive> | undefined
  bgpStubs: readonly BgpExternalStub[]
  sites: ReadonlyArray<{ name: string; latitude: number | null; longitude: number | null }>
  deviceAlarms?: readonly DeviceHealthAlarm[]
}

/** True when a BGP stub has matched physical links and every one is administratively shut down. */
export function isBgpStubAdminDown(stub: BgpExternalStub): boolean {
  const links = stub.links ?? []
  return links.length > 0 && links.every((lnk) => isPortAdminDown(lnk.adminState))
}

/** True when a BGP stub has at least one matched physical link administratively shut down. */
export function hasAnyBgpStubAdminDownLink(stub: BgpExternalStub): boolean {
  const links = stub.links ?? []
  return links.some((lnk) => isPortAdminDown(lnk.adminState))
}

/**
 * True when an external BGP stub is line-down:
 * - any matched physical port is operationally down / RX LOS / TX fault (unless admin-down), OR
 * - non-standby-scrub stub has 0/N sessions UP with fresh telemetry (unless all physical links are admin-down).
 */
export function isBgpStubDown(stub: BgpExternalStub): boolean {
  if (isBgpStubAdminDown(stub)) return false
  const links = stub.links ?? []
  if (links.some((lnk) => isPortLineDown(lnk.health, lnk.operState, lnk.adminState))) {
    return true
  }
  return (
    stub.category !== 'scrub' &&
    stub.sessionsTotal > 0 &&
    stub.sessionsUp === 0 &&
    !stub.stale
  )
}

/**
 * Evaluate full-stack down status of an internal map arc across its member circuits
 * and routing layers. Clears only when both physical ports/optics and IGP recover.
 */
export function lineDownInfo(
  line: Pick<MapAlarmLinkInput, 'cids' | 'igpDown' | 'isisOneWay'>,
  live: ReadonlyMap<string, CircuitLive> | undefined,
): LineDownInfo {
  const totalCircuits = line.cids.length
  let downCircuits = 0
  let monitoredCircuits = 0
  let adminDownCircuits = 0

  if (live?.size) {
    for (const cid of line.cids) {
      const health = live.get(cid)?.health
      if (!health || health.ends.length === 0) continue
      monitoredCircuits++
      if (isCircuitAllAdminDown(health)) {
        adminDownCircuits++
      } else if (isCircuitDown(health)) {
        downCircuits++
      }
    }
  }

  const allAdminDown = monitoredCircuits > 0 && adminDownCircuits === monitoredCircuits
  if (allAdminDown) {
    return { down: false, badgeLabel: null, downCircuits: 0, totalCircuits, allAdminDown: true }
  }

  const igpDown = Boolean(line.igpDown || line.isisOneWay)
  if (downCircuits > 0) {
    const badgeLabel =
      totalCircuits > 1 && downCircuits < totalCircuits
        ? `⚠ ${downCircuits}/${totalCircuits} DOWN`
        : '⚠ DOWN'
    return { down: true, badgeLabel, downCircuits, totalCircuits, allAdminDown: false }
  }
  if (igpDown) {
    return { down: true, badgeLabel: '⚠ IGP DOWN', downCircuits: 0, totalCircuits, allAdminDown: false }
  }
  return { down: false, badgeLabel: null, downCircuits: 0, totalCircuits, allAdminDown: false }
}

function pieceSpan(piece: readonly [number, number][]): number {
  let len = 0
  for (let i = 1; i < piece.length; i++) {
    const [lat0, lng0] = piece[i - 1]!
    const [lat1, lng1] = piece[i]!
    len += Math.hypot(lat1 - lat0, lng1 - lng0)
  }
  return len
}

/**
 * Compute Leaflet bounds [[south, west], [north, east]] for a link's rendered polyline pieces.
 * For antimeridian-split links (`paths.length > 1`), zooms onto the longest piece so
 * clicking Zoom always zooms in instead of spanning the entire globe [-180, +180].
 */
export function computeLinkBounds(
  paths: readonly (readonly [number, number][])[],
): [[number, number], [number, number]] | null {
  const nonEmpty = paths.filter((p) => p.length > 0)
  if (nonEmpty.length === 0) return null

  let chosen = nonEmpty[0]!
  if (nonEmpty.length > 1) {
    let bestSpan = pieceSpan(chosen)
    for (let i = 1; i < nonEmpty.length; i++) {
      const span = pieceSpan(nonEmpty[i]!)
      if (span > bestSpan) {
        bestSpan = span
        chosen = nonEmpty[i]!
      }
    }
  }

  let minLat = Infinity
  let maxLat = -Infinity
  let minLng = Infinity
  let maxLng = -Infinity
  for (const [lat, lng] of chosen) {
    if (lat < minLat) minLat = lat
    if (lat > maxLat) maxLat = lat
    if (lng < minLng) minLng = lng
    if (lng > maxLng) maxLng = lng
  }
  return [
    [minLat, minLng],
    [maxLat, maxLng],
  ]
}

function pushUnique(list: string[], msg: string): void {
  if (!list.includes(msg)) list.push(msg)
}

function isCritOpticReason(r: string): boolean {
  return (
    r === 'RX CDR LOL' ||
    r === 'Optic fault' ||
    r.startsWith('RX low alarm') ||
    r.startsWith('RX high alarm') ||
    r.startsWith('TX low alarm') ||
    r.startsWith('TX high alarm')
  )
}

function isWarnOpticReason(r: string): boolean {
  return (
    r.startsWith('RX low warning') ||
    r.startsWith('RX high warning') ||
    r.startsWith('TX low warning') ||
    r.startsWith('TX high warning')
  )
}

/** Sort one port-health reason into the class the circuit-end and BGP-link alarm loops both act on. */
export function classifyAlarmReason(r: string): 'crit' | 'errors' | 'critOptic' | 'warnOptic' | 'warn' {
  if (
    r.startsWith('Port DOWN') ||
    r === 'RX LOS' ||
    r === 'TX fault' ||
    r.startsWith('BFD DOWN') ||
    r.startsWith('LAG degraded (0/')
  ) {
    return 'crit'
  }
  if (r.startsWith('Active errors') || r.startsWith('Active FCS/CRC errors')) return 'errors'
  if (isCritOpticReason(r)) return 'critOptic'
  if (isWarnOpticReason(r)) return 'warnOptic'
  return 'warn'
}

function collectPortOpticGauges(
  portLabel: string,
  h: PortHealthSnapshot | null | undefined,
  operState: string | null | undefined,
  adminState: string | null | undefined,
  out: OpticAlarmGauge[],
  seen: Set<string>,
): void {
  if (!h?.optic || isPortAdminDown(adminState) || operState?.toUpperCase() === 'DOWN') return
  const op = h.optic
  const t = op.thresholds
  if (!t) return
  const alarms = op.alarms ?? []
  const rxAlarms = alarms.filter((a) => a.startsWith('rx-'))
  const txAlarms = alarms.filter((a) => a.startsWith('tx-'))

  if (
    rxAlarms.length > 0 &&
    !op.rxLos &&
    op.rxMinDbm !== null &&
    (t.rxLowAlarmDbm !== null || t.rxLowWarnDbm !== null || t.rxHighWarnDbm !== null || t.rxHighAlarmDbm !== null)
  ) {
    const label = `${portLabel} RX`
    if (!seen.has(label)) {
      seen.add(label)
      out.push({
        label,
        ...(op.pmd ? { pmd: op.pmd } : {}),
        axis: 'rx',
        minDbm: op.rxMinDbm,
        maxDbm: op.rxMaxDbm ?? op.rxMinDbm,
        severity: rxAlarms.some((a) => a.endsWith('-alarm')) ? 'crit' : 'warn',
        lowAlarmDbm: t.rxLowAlarmDbm,
        lowWarnDbm: t.rxLowWarnDbm,
        highWarnDbm: t.rxHighWarnDbm,
        highAlarmDbm: t.rxHighAlarmDbm,
      })
    }
  }

  if (
    txAlarms.length > 0 &&
    op.txMinDbm !== null &&
    (t.txLowAlarmDbm !== null || t.txLowWarnDbm !== null || t.txHighWarnDbm !== null || t.txHighAlarmDbm !== null)
  ) {
    const label = `${portLabel} TX`
    if (!seen.has(label)) {
      seen.add(label)
      out.push({
        label,
        ...(op.pmd ? { pmd: op.pmd } : {}),
        axis: 'tx',
        minDbm: op.txMinDbm,
        maxDbm: op.txMaxDbm ?? op.txMinDbm,
        severity: txAlarms.some((a) => a.endsWith('-alarm')) ? 'crit' : 'warn',
        lowAlarmDbm: t.txLowAlarmDbm,
        lowWarnDbm: t.txLowWarnDbm,
        highWarnDbm: t.txHighWarnDbm,
        highAlarmDbm: t.txHighAlarmDbm,
      })
    }
  }
}

function alarmRank(a: MapAlarm): number {
  if (a.isDown) return 0
  if (a.kind === 'scrub') return 1
  if (a.severity === 'crit') {
    if (a.kind === 'error') return 2
    if (a.kind === 'optic') return 3
    if (a.kind === 'device') return 5
    return 4
  }
  if (a.kind === 'bgp') return 6
  if (a.kind === 'optic') return 7
  if (a.kind === 'igp') return 8
  if (a.kind === 'device') return 10
  return 9
}

function buildLinkAlarm(
  line: MapAlarmLinkInput,
  circuitLive: ReadonlyMap<string, CircuitLive> | undefined,
): MapAlarm | null {
  const down = lineDownInfo(line, circuitLive)
  if (down.allAdminDown) return null

  let severity: LinkHealthSeverity = 'ok'
  const critReasons: string[] = []
  const warnReasons: string[] = []
  const opticTypes: string[] = []
  const opticGauges: OpticAlarmGauge[] = []
  const seenGauges = new Set<string>()

  let hasErrors = false
  let hasCritOptic = false
  let hasWarnOptic = false
  let hasIgpWarn = false

  if (down.down) {
    severity = maxSeverity(severity, 'crit')
  }

  if (circuitLive?.size) {
    for (const cid of line.cids) {
      const cl = circuitLive.get(cid)
      if (!cl) continue
      if (!cl.stale && circuitActiveErrorRate(cl.health) > 0) {
        hasErrors = true
        severity = maxSeverity(severity, 'crit')
      }
      const h = cl.health
      if (!h) continue
      for (const end of h.ends) {
        const res = portHealthAlerts(end, end.operState, end.adminState)
        if (res.severity === 'ok') continue
        collectPortOpticGauges(`${end.device}:${end.iface}`, end, end.operState, end.adminState, opticGauges, seenGauges)
        for (const r of res.reasons) {
          const reasonClass = classifyAlarmReason(r)
          // the arc ignores old optic readings too (circuitCritOpticAlert)
          if (end.stale && (reasonClass === 'critOptic' || reasonClass === 'warnOptic')) continue
          const msg = `${end.device}:${end.iface} ${r}`
          if (
            end.optic?.pmd &&
            (r === 'RX LOS' || r === 'TX fault' || isCritOpticReason(r) || isWarnOpticReason(r))
          ) {
            pushUnique(opticTypes, end.optic.pmd)
          }
          switch (reasonClass) {
            case 'crit':
              severity = maxSeverity(severity, 'crit')
              pushUnique(critReasons, msg)
              break
            case 'errors':
              if (!end.stale) {
                hasErrors = true
                severity = maxSeverity(severity, 'crit')
                pushUnique(critReasons, msg)
              }
              break
            case 'critOptic':
              hasCritOptic = true
              severity = maxSeverity(severity, 'crit')
              pushUnique(critReasons, msg)
              break
            case 'warnOptic':
              hasWarnOptic = true
              severity = maxSeverity(severity, 'warn')
              pushUnique(warnReasons, msg)
              break
            case 'warn':
              severity = maxSeverity(severity, 'warn')
              pushUnique(warnReasons, msg)
              break
          }
        }
      }
      if (h.mtuMismatch) {
        severity = maxSeverity(severity, 'warn')
        const mtuMsg = h.alerts.find((a) => a.startsWith('MTU mismatch')) ?? 'MTU mismatch'
        pushUnique(warnReasons, mtuMsg)
      }
    }
  }

  if (line.isisOneWay) {
    severity = maxSeverity(severity, 'crit')
    pushUnique(critReasons, 'One-way IS-IS adjacency')
  } else if (line.igpDown) {
    severity = maxSeverity(severity, 'crit')
    pushUnique(critReasons, 'IGP adjacency DOWN')
  }

  if (line.igpStale && !line.igpDown && !line.isisOneWay) {
    severity = maxSeverity(severity, 'warn')
    hasIgpWarn = true
    pushUnique(warnReasons, 'Stale IGP telemetry')
  }
  if (line.isisAsymmetric && line.metric) {
    severity = maxSeverity(severity, 'warn')
    hasIgpWarn = true
    pushUnique(warnReasons, `Asymmetric IS-IS metric (→ ${line.metric.a ?? '?'} · ← ${line.metric.z ?? '?'})`)
  }
  if (line.lldpUnconfirmed) {
    severity = maxSeverity(severity, 'warn')
    hasIgpWarn = true
    pushUnique(warnReasons, 'LLDP unconfirmed')
  }

  const reasons = [...critReasons, ...warnReasons]
  if (severity === 'ok' || reasons.length === 0) return null

  let kind: MapAlarmKind
  if (down.down) kind = 'down'
  else if (hasErrors) kind = 'error'
  else if (hasCritOptic) kind = 'optic'
  else if (hasWarnOptic) kind = 'optic'
  else if (hasIgpWarn) kind = 'igp'
  else kind = 'warn'

  const requiredLayers: LogicalLayer[] =
    line.layersPresent && line.layersPresent.length > 0
      ? [...line.layersPresent]
      : ['physical']

  return {
    id: `link:${line.key}`,
    kind,
    severity,
    isDown: down.down,
    title: line.title,
    subtitle: `${line.siteA} ↔ ${line.siteZ}`,
    reasons,
    ...(opticTypes.length > 0 ? { opticTypes } : {}),
    ...(opticGauges.length > 0 ? { opticGauges } : {}),
    target: {
      type: 'link',
      linkKey: line.key,
      siteA: line.siteA,
      siteZ: line.siteZ,
      paths: line.paths.whole,
      requiredLayers,
      ...(line.cids.length > 0 ? { cids: [...line.cids] } : {}),
      ...(line.edgeNodes ? { edgeNodes: line.edgeNodes } : {}),
    },
  }
}

function buildBgpAlarm(
  stub: BgpExternalStub,
  siteCoord: ReadonlyMap<string, [number, number]>,
): MapAlarm | null {
  if (isBgpStubAdminDown(stub)) return null

  const down = isBgpStubDown(stub)
  let severity: LinkHealthSeverity = down || stub.scrubActive ? 'crit' : 'ok'
  const critReasons: string[] = []
  const warnReasons: string[] = []
  const opticTypes: string[] = []
  const opticGauges: OpticAlarmGauge[] = []
  const seenGauges = new Set<string>()

  let hasErrors = false
  let hasCritOptic = false
  let hasWarnOptic = false
  let hasPartialBgp = false

  if (stub.scrubActive) {
    pushUnique(critReasons, 'DDoS scrubbing active')
  }

  if (stub.category !== 'scrub' && stub.sessionsTotal > 0 && stub.sessionsUp === 0 && !stub.stale) {
    severity = maxSeverity(severity, 'crit')
    pushUnique(critReasons, `BGP 0/${stub.sessionsTotal} sessions UP`)
  } else if (
    stub.sessionsTotal > 0 &&
    stub.sessionsUp > 0 &&
    stub.sessionsUp < stub.sessionsTotal &&
    (stub.category !== 'scrub' || stub.scrubActive)
  ) {
    severity = maxSeverity(severity, 'warn')
    hasPartialBgp = true
    pushUnique(warnReasons, `BGP ${stub.sessionsUp}/${stub.sessionsTotal} sessions UP`)
  }

  for (const lnk of stub.links ?? []) {
    const res = portHealthAlerts(lnk.health, lnk.operState, lnk.adminState)
    if (res.severity === 'ok') continue
    collectPortOpticGauges(`${lnk.router}:${lnk.interface}`, lnk.health, lnk.operState, lnk.adminState, opticGauges, seenGauges)
    for (const r of res.reasons) {
      const reasonClass = classifyAlarmReason(r)
      if (lnk.stale && (reasonClass === 'critOptic' || reasonClass === 'warnOptic')) continue
      const msg = `${lnk.router}:${lnk.interface} ${r}`
      if (
        lnk.health?.optic?.pmd &&
        (r === 'RX LOS' || r === 'TX fault' || isCritOpticReason(r) || isWarnOpticReason(r))
      ) {
        pushUnique(opticTypes, lnk.health.optic.pmd)
      }
      switch (reasonClass) {
        case 'crit':
          severity = maxSeverity(severity, 'crit')
          pushUnique(critReasons, msg)
          break
        case 'errors':
          if (!lnk.stale && activeTotalErrorRate(lnk.health) > 0) {
            hasErrors = true
            severity = maxSeverity(severity, 'crit')
            pushUnique(critReasons, msg)
          }
          break
        case 'critOptic':
          hasCritOptic = true
          severity = maxSeverity(severity, 'crit')
          pushUnique(critReasons, msg)
          break
        case 'warnOptic':
          hasWarnOptic = true
          severity = maxSeverity(severity, 'warn')
          pushUnique(warnReasons, msg)
          break
        case 'warn':
          severity = maxSeverity(severity, 'warn')
          pushUnique(warnReasons, msg)
          break
      }
    }
  }

  const reasons = [...critReasons, ...warnReasons]
  if (severity === 'ok' || reasons.length === 0) return null

  let kind: MapAlarmKind
  if (down) kind = 'down'
  else if (stub.scrubActive) kind = 'scrub'
  else if (hasErrors) kind = 'error'
  else if (hasCritOptic) kind = 'optic'
  else if (hasPartialBgp) kind = 'bgp'
  else if (hasWarnOptic) kind = 'optic'
  else kind = 'warn'

  return {
    id: `bgp:${stub.id}`,
    kind,
    severity,
    isDown: down,
    title: `${stub.site} · ${stub.label}`,
    subtitle: `${stub.category.toUpperCase()} · ${stub.sessionsUp}/${stub.sessionsTotal} up`,
    reasons,
    ...(opticTypes.length > 0 ? { opticTypes } : {}),
    ...(opticGauges.length > 0 ? { opticGauges } : {}),
    target: {
      type: 'bgp',
      stubId: stub.id,
      site: stub.site,
      category: stub.category,
      latLng: siteCoord.get(stub.site) ?? null,
    },
  }
}

function buildDeviceAlarm(
  a: DeviceHealthAlarm,
  siteCoord: ReadonlyMap<string, [number, number]>,
): MapAlarm {
  return {
    id: `device:${a.device}`,
    kind: 'device',
    severity: a.severity,
    isDown: false,
    title: a.device,
    subtitle: a.site,
    reasons: a.reasons,
    ...(a.tempGauges && a.tempGauges.length > 0 ? { tempGauges: a.tempGauges } : {}),
    target: {
      type: 'device',
      device: a.device,
      site: a.site,
      latLng: siteCoord.get(a.site) ?? null,
    },
  }
}

/** Build a deterministic, severity-ranked list of consolidated map alarms across links, BGP stubs, and devices. */
export function buildMapAlarms(input: BuildMapAlarmsInput): MapAlarm[] {
  const siteCoord = new Map<string, [number, number]>()
  for (const s of input.sites) {
    if (s.latitude !== null && s.longitude !== null) {
      siteCoord.set(s.name, [s.latitude, s.longitude])
    }
  }

  const alarms: MapAlarm[] = []
  for (const line of input.lines) {
    const a = buildLinkAlarm(line, input.circuitLive)
    if (a) alarms.push(a)
  }
  for (const stub of input.bgpStubs) {
    const a = buildBgpAlarm(stub, siteCoord)
    if (a) alarms.push(a)
  }
  for (const dev of input.deviceAlarms ?? []) {
    alarms.push(buildDeviceAlarm(dev, siteCoord))
  }

  alarms.sort(
    (a, b) =>
      alarmRank(a) - alarmRank(b) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  )
  return alarms
}

/** Count active alarms by severity/down status for panel headers and collapsed pills. */
export function summarizeMapAlarms(alarms: readonly MapAlarm[]): MapAlarmCounts {
  let down = 0
  let crit = 0
  let warn = 0
  for (const a of alarms) {
    if (a.isDown) down++
    if (a.severity === 'crit') crit++
    else warn++
  }
  return { total: alarms.length, down, crit, warn }
}
