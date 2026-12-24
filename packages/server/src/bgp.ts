/**
 * Server-side BGP join: normalizes NetStateX BGP neighbors & peer-groups into
 * map-ready external stubs (Transit, IXP Peering, PNI, DDoS Scrubbing), joins
 * live physical port traffic, detects active DDoS scrub links, and strips all
 * neighbor IP addresses before data leaves the server.
 */
import {
  computeSeriesStats,
  EXTERNAL_TRAFFIC_CATEGORIES,
  isPrivateAsn,
  lookupOptic,
  parseBgpPeerName,
  sumTrafficSeries,
  type BgpAfiCount,
  type BgpCategory,
  type BgpExchangeSummary,
  type BgpExternalHistoryResponse,
  type BgpExternalHistorySeries,
  type BgpExternalStub,
  type BgpLinkInfo,
  type BgpLiveRate,
  type BgpMapResponse,
  type BgpPeerSession,
  type LacpSummary,
  type LagSummary,
  type LinkOpticSummary,
  type TrafficPoint,
} from '@net3d/shared'
import { buildPortHealth } from './circuit-health'
import type { BulkTrafficHistoryResult } from './prometheus'

export const DEFAULT_SCRUB_ACTIVE_BPS = 100_000 // 100 kbps (baseline idle scrub ports are 0 bps)

export interface RawBgpPrefixesDTO {
  received: number | null
  accepted: number | null
  installed: number | null
  sent: number | null
  active?: boolean | null
}

export interface RawBgpNeighborDTO {
  device: string
  network_instance: string
  neighbor_address: string
  peer_as: number | null
  local_as: number | null
  peer_type: string | null
  peer_group: string | null
  description: string | null
  session_state: string | null
  last_established: string | null
  established_transitions: number | null
  notifications_received?: number | null
  notifications_sent?: number | null
  last_notification_error_code_received?: string | null
  last_notification_error_subcode_received?: string | null
  last_notification_time_received?: string | null
  last_notification_error_code_sent?: string | null
  last_notification_error_subcode_sent?: string | null
  last_notification_time_sent?: string | null
  queue_input?: number | null
  queue_output?: number | null
  negotiated_hold_time?: number | null
  afi_safis: Record<string, RawBgpPrefixesDTO>
  telemetry_state: string
  last_update: string
}

export interface RawBgpPeerGroupDTO {
  device: string
  network_instance: string
  peer_group: string
  peer_type: string | null
  peer_as: number | null
  afi_safis: Record<string, RawBgpPrefixesDTO>
  interfaces: string[]
  telemetry_state: string
  last_update: string
}

export interface BgpIfaceSnapshot {
  rxBps: number | null
  txBps: number | null
  capacityBps: number | null
  stale: boolean
  description?: string | null
  operState?: string | null
  adminState?: string | null
  rxPps?: number | null
  txPps?: number | null
  rxErrors?: number | null
  txErrors?: number | null
  rxDiscards?: number | null
  txDiscards?: number | null
  rxErrorsRate?: number | null
  txErrorsRate?: number | null
  rxDiscardsRate?: number | null
  txDiscardsRate?: number | null
  rxFcsErrors?: number | null
  rxFcsErrorsRate?: number | null
  rxPausePps?: number | null
  txPausePps?: number | null
  rxUnicastPps?: number | null
  txUnicastPps?: number | null
  rxMulticastPps?: number | null
  txMulticastPps?: number | null
  rxBroadcastPps?: number | null
  txBroadcastPps?: number | null
  carrierTransitions?: number | null
  mtu?: number | null
  aggregateId?: string | null
  lag?: LagSummary | null
  lacp?: LacpSummary | null
}

export interface BuildBgpMapInput {
  neighbors: RawBgpNeighborDTO[]
  peerGroups: RawBgpPeerGroupDTO[]
  deviceSite: Record<string, string>
  interfacesByDevice: Record<string, Record<string, BgpIfaceSnapshot>>
  opticsByDevice?: Record<string, Record<string, LinkOpticSummary>>
  scrubActiveBps?: number
  policy?: BgpPolicy
  now?: string
}

/** Which sessions count as external Internet peering. Set through BGP_* environment variables. */
export interface BgpPolicy {
  isInternetVrf: (name: string) => boolean
  isExcludedGroup: (name: string) => boolean
  excludedAsns: ReadonlySet<number>
}

/** Case-insensitive match against a list of names, where `*` stands for any text. */
function nameMatcher(patterns: readonly string[]): (name: string) => boolean {
  const alternatives = patterns.map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'))
  const re = new RegExp(`^(?:${alternatives.join('|')})$`, 'i')
  return (name) => patterns.length > 0 && re.test(name)
}

const DEFAULT_BGP_POLICY: BgpPolicy = {
  isInternetVrf: nameMatcher(['INET', 'DEFAULT', 'GLOBAL', '*SCRUB*']),
  isExcludedGroup: () => false,
  excludedAsns: new Set(),
}

const csv = (value: string | undefined): string[] => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)

/** Operator overrides for the BGP map; undefined when none is set. A malformed AS number fails the boot. */
export function bgpPolicyFromEnv(env: Record<string, string | undefined>): BgpPolicy | undefined {
  const vrfs = csv(env.BGP_INTERNET_VRFS)
  const groups = csv(env.BGP_EXCLUDED_GROUPS)
  const asns = csv(env.BGP_EXCLUDED_ASNS).map((raw) => {
    const digits = /^(?:AS)?(\d+)$/i.exec(raw)?.[1]
    if (!digits) throw new Error(`BGP_EXCLUDED_ASNS must be a comma-separated list of AS numbers, got "${raw}"`)
    return Number(digits)
  })
  if (vrfs.length === 0 && groups.length === 0 && asns.length === 0) return undefined
  return {
    isInternetVrf: vrfs.length > 0 ? nameMatcher(vrfs) : DEFAULT_BGP_POLICY.isInternetVrf,
    isExcludedGroup: nameMatcher(groups),
    excludedAsns: new Set(asns),
  }
}

const NON_PHYSICAL_IFACE = /^(?:lo|lsi|irb|fxp|em|dsc|gre|ipip|jsrv|cbp|demux|esi|fti|mif|mtun|pimd|pime|pip|pp|rbeb|tap|vtep|lc-|pfe-|pfh-)/i

const FRIENDLY_IXP_NAMES: Record<string, string> = {
  'LINX-LON1': 'LINX',
  'FRANCE-IX': 'France-IX',
  'AMS-IX': 'AMS-IX',
  'NL-IX': 'NL-IX',
  'DE-CIX': 'DE-CIX',
  'IX-BR': 'IX.br',
  HKIX: 'HKIX',
}

/** Alias tokens connecting BGP provider/IXP names to router interface descriptions. */
const IFACE_TOKEN_ALIASES: Record<string, string[]> = {
  ARELION: ['ARELION', 'TELIA', 'TWELVE99', 'AS1299'],
  LUMEN: ['LUMEN', 'LEVEL3', 'AS3356'],
  NTT: ['NTT', 'AS2914'],
  ZAYO: ['ZAYO', 'AS8218'],
  COGENT: ['COGENT', 'AS174'],
  TATA: ['TATA', 'AS6453'],
  TELXIUS: ['TELXIUS', 'AS12956'],
  'DE-CIX': ['DE-CIX', 'DECIX'],
  'FRANCE-IX': ['FRANCE-IX', 'FRANCEIX'],
  'AMS-IX': ['AMS-IX', 'AMSIX'],
  'NL-IX': ['NL-IX', 'NLIX'],
  'LINX-LON1': ['LINX'],
  'IX-BR': ['IX-BR', 'IX.BR'],
  HKIX: ['HKIX'],
}

export function isInternetBgpVrf(ni: string, policy: BgpPolicy = DEFAULT_BGP_POLICY): boolean {
  return policy.isInternetVrf((ni ?? '').trim())
}

export function classifyPeerGroup(ni: string, peerGroup: string, policy: BgpPolicy = DEFAULT_BGP_POLICY): BgpCategory | null {
  if (!isInternetBgpVrf(ni, policy)) return null
  if (policy.isExcludedGroup(peerGroup) || policy.isExcludedGroup(stripAfiPrefix(peerGroup))) return null
  if (ni.toUpperCase().includes('SCRUB') || /SCRUB/i.test(peerGroup)) return 'scrub'
  if (/TRANSIT/i.test(peerGroup)) return 'transit'
  if (/(?:^|[-_])(PEER|PNI)(?:[-_]|$)/i.test(peerGroup)) return 'pni'
  return 'ixp'
}

/** True for a session with an outside network that the map may draw: never iBGP, private ASNs or excluded peers. */
function isInternetNeighbor(n: RawBgpNeighborDTO, policy: BgpPolicy): boolean {
  if (n.peer_type && n.peer_type.toUpperCase() !== 'EXTERNAL') return false
  if (!n.peer_group || n.peer_as === null || n.peer_as === n.local_as) return false
  if (isPrivateAsn(n.peer_as) || policy.excludedAsns.has(n.peer_as)) return false
  return classifyPeerGroup(n.network_instance, n.peer_group, policy) !== null && unicastAfis(n.afi_safis).length > 0
}

/**
 * Keep only what the BGP map draws. Fabric switches also run BGP in the default VRF, so this must run
 * before any per-device query: a switch without an outside peer is never asked for its ports.
 */
export function selectInternetBgp(
  raw: { neighbors: readonly RawBgpNeighborDTO[]; peerGroups: readonly RawBgpPeerGroupDTO[] },
  policy: BgpPolicy = DEFAULT_BGP_POLICY,
): { neighbors: RawBgpNeighborDTO[]; peerGroups: RawBgpPeerGroupDTO[] } {
  const neighbors = raw.neighbors.filter((n) => isInternetNeighbor(n, policy))
  const groupKey = (x: { device: string; network_instance: string; peer_group: string | null }) =>
    `${x.device}|${x.network_instance}|${x.peer_group}`
  const used = new Set(neighbors.map(groupKey))
  return { neighbors, peerGroups: raw.peerGroups.filter((g) => used.has(groupKey(g))) }
}

function stripAfiPrefix(peerGroup: string): string {
  return peerGroup.replace(/^IPV[46]-/i, '')
}

function foldIxpName(baseName: string): string {
  if (/^DE-CIX-/i.test(baseName)) return 'DE-CIX'
  return baseName
}

function unicastAfis(afiSafis: Record<string, RawBgpPrefixesDTO>): ('ipv4' | 'ipv6')[] {
  const out: ('ipv4' | 'ipv6')[] = []
  if (afiSafis.IPV4_UNICAST) out.push('ipv4')
  if (afiSafis.IPV6_UNICAST) out.push('ipv6')
  return out
}

function mergeAfiCounts(a: BgpAfiCount | null, b: BgpAfiCount | null, sumSent: boolean): BgpAfiCount | null {
  if (!a) return b
  if (!b) return a
  const sumOpt = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0))
  const maxOpt = (x: number | null, y: number | null) => (x === null ? y : y === null ? x : Math.max(x, y))
  return {
    received: sumOpt(a.received, b.received),
    installed: sumOpt(a.installed, b.installed),
    sent: sumSent ? sumOpt(a.sent, b.sent) : maxOpt(a.sent, b.sent),
  }
}

/**
 * Counts of a peer group from its sessions, for routers that send no peer-group record. Like there,
 * `sent` is not summed: every peer gets the same prefixes. Sessions that are all up with 0 received
 * are the Junos VRF quirk (see v4Quirk), not a count, so that stays unknown.
 */
function afiFromSessions(members: RawBgpNeighborDTO[], afi: 'IPV4_UNICAST' | 'IPV6_UNICAST'): BgpAfiCount | null {
  let sum: BgpAfiCount | null = null
  for (const m of members) {
    const dto = m.afi_safis[afi]
    if (!dto || (m.session_state ?? '').toUpperCase() !== 'ESTABLISHED') continue
    sum = mergeAfiCounts(sum, { received: dto.received, installed: dto.installed, sent: dto.sent }, false)
  }
  return sum?.received === 0 ? { received: null, installed: null, sent: sum.sent } : sum
}

/** Test for one token in an (upper-case) port description. AS numbers match whole: AS174 is not in AS1741, and 100 is not a speed. */
function descriptionMatcher(token: string): (description: string) => boolean {
  const [, prefix, number] = /^(AS)?(\d+)$/.exec(token) ?? []
  if (!number) return (d) => d.includes(token)
  const whole = prefix
    ? new RegExp(`ASN?${number}(?!\\d)`)
    : new RegExp(`(?<![A-Z0-9])${number}(?!\\d|(?:G|GE|GBE|GBPS|M|T)(?![A-Z]))`)
  return (d) => whole.test(d)
}

/** Category named by a leading description tag ("TRANSIT: x", "EXT:IX:x"); null for a plain description. */
function taggedCategory(description: string): BgpCategory | null {
  const tag = /^(?:[A-Z0-9_-]+:)?(ISP|TRANSIT|IXP?|PNI)\s*:/.exec(description)?.[1]
  if (!tag) return null
  return tag === 'PNI' ? 'pni' : tag.startsWith('IX') ? 'ixp' : 'transit'
}

/** Like descriptionMatcher, but a name must stand alone: "NTT" is not in "IDENTTITY". */
function wholeWordMatcher(token: string): (description: string) => boolean {
  if (/^(?:AS)?\d+$/.test(token)) return descriptionMatcher(token)
  const re = new RegExp(`(?<![A-Z0-9])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Z0-9])`)
  return (d) => re.test(d)
}

function matchInterfacesForStub(
  category: BgpCategory,
  asn: number | null,
  groupKey: string,
  label: string,
  routers: string[],
  niInterfacesByRouter: Map<string, Set<string>>,
  interfacesByDevice: Record<string, Record<string, BgpIfaceSnapshot>>,
  opticsByDevice: Record<string, Record<string, LinkOpticSummary>> | undefined,
): { matched: string[]; live: BgpLiveRate | null; links: BgpLinkInfo[] } {
  const matchedKeys: string[] = []
  const links: BgpLinkInfo[] = []
  let rxBps: number | null = null
  let txBps: number | null = null
  let capacityBps: number | null = null
  let anyLive = false
  let allStale = true

  const addIface = (router: string, ifName: string, snap: BgpIfaceSnapshot) => {
    const key = `${router}:${ifName}`
    if (matchedKeys.includes(key)) return
    matchedKeys.push(key)
    const optic = lookupOptic(opticsByDevice?.[router], ifName)?.summary ?? null
    const health = buildPortHealth(snap, optic)
    links.push({
      router,
      interface: ifName,
      description: snap.description ?? null,
      operState: snap.operState ?? null,
      adminState: snap.adminState ?? null,
      capacityBps: snap.capacityBps,
      rxBps: snap.rxBps,
      txBps: snap.txBps,
      stale: snap.stale,
      ...(health ? { health } : {}),
    })
    anyLive = true
    if (!snap.stale) allStale = false
    if (snap.rxBps !== null) rxBps = (rxBps ?? 0) + snap.rxBps
    if (snap.txBps !== null) txBps = (txBps ?? 0) + snap.txBps
    if (snap.capacityBps !== null) capacityBps = (capacityBps ?? 0) + snap.capacityBps
  }

  for (const router of routers) {
    const devIfaces = interfacesByDevice[router]
    if (!devIfaces) continue

    if (category === 'scrub') {
      // Deterministic first: physical interfaces reported inside the scrub VRF
      const niSet = niInterfacesByRouter.get(router)
      let hit = false
      if (niSet) {
        for (const ifn of [...niSet].sort()) {
          if (NON_PHYSICAL_IFACE.test(ifn)) continue
          const snap = devIfaces[ifn]
          if (snap) {
            addIface(router, ifn, snap)
            hit = true
          }
        }
      }
      if (!hit) {
        for (const [ifn, snap] of Object.entries(devIfaces)) {
          if (NON_PHYSICAL_IFACE.test(ifn)) continue
          if (snap.description && /SCRUB/i.test(snap.description)) addIface(router, ifn, snap)
        }
      }
      continue
    }

    // Build match tokens for Transit / IXP / PNI from the peer name + aliases + ASN
    const tokens = new Set<string>()
    if (asn !== null) tokens.add(`AS${asn}`)
    const upperKey = groupKey.toUpperCase()
    const upperName = label.split('·')[0]!.trim().toUpperCase()
    for (const candidate of [upperKey, upperName]) {
      if (candidate.length >= 3) tokens.add(candidate)
      for (const alias of IFACE_TOKEN_ALIASES[candidate] ?? []) tokens.add(alias.toUpperCase())
    }
    const matchers = [...tokens].map(descriptionMatcher)
    const plainMatchers = [...tokens].map(wholeWordMatcher)

    // Ports tagged for this category win. Plain mentions count only without them, because a backbone
    // port often names the carrier whose fibre it runs over.
    const plain: [string, BgpIfaceSnapshot][] = []
    let tagged = false
    for (const [ifn, snap] of Object.entries(devIfaces)) {
      if (NON_PHYSICAL_IFACE.test(ifn)) continue
      const desc = (snap.description ?? '').trim().toUpperCase()
      if (!desc) continue
      if (category === 'transit' && desc.includes('SCRUB')) continue
      const tag = taggedCategory(desc)
      if (tag === category && matchers.some((matches) => matches(desc))) {
        addIface(router, ifn, snap)
        tagged = true
      } else if (tag === null && plainMatchers.some((matches) => matches(desc))) {
        plain.push([ifn, snap])
      }
    }
    if (!tagged) for (const [ifn, snap] of plain) addIface(router, ifn, snap)
  }

  matchedKeys.sort()
  links.sort((a, b) => a.router.localeCompare(b.router) || a.interface.localeCompare(b.interface))
  return {
    matched: matchedKeys,
    live: anyLive ? { rxBps, txBps, capacityBps, stale: allStale } : null,
    links,
  }
}

interface StubAccumulator {
  id: string
  site: string
  category: BgpCategory
  groupKey: string
  label: string
  asn: number | null
  asns: Set<number>
  routers: Set<string>
  ipv4: BgpAfiCount | null
  ipv6: BgpAfiCount | null
  sessionsUp: number
  sessionsTotal: number
  anyLive: boolean
  allStale: boolean
  niIfacesByRouter: Map<string, Set<string>>
  exchanges: Map<string, BgpExchangeSummary>
  sessions: BgpPeerSession[]
}

/**
 * Join raw collector BGP neighbors, peer-groups, and live interface rates into
 * map-ready external stubs. Neighbor IP addresses never leave this function.
 */
export function buildBgpMap(input: BuildBgpMapInput): BgpMapResponse {
  const { neighbors, peerGroups, deviceSite, interfacesByDevice, opticsByDevice } = input
  const scrubActiveBps = input.scrubActiveBps ?? DEFAULT_SCRUB_ACTIVE_BPS
  const policy = input.policy ?? DEFAULT_BGP_POLICY
  const now = input.now ?? new Date().toISOString()

  // Index peer-groups by (device, ni, peer_group)
  const pgIndex = new Map<string, RawBgpPeerGroupDTO>()
  for (const g of peerGroups) {
    pgIndex.set(`${g.device}|${g.network_instance}|${g.peer_group}`, g)
  }

  // Group qualifying external neighbors by (device, ni, peer_group)
  const membersByPg = new Map<string, RawBgpNeighborDTO[]>()
  for (const n of neighbors) {
    if (!isInternetNeighbor(n, policy) || !deviceSite[n.device]) continue

    const key = `${n.device}|${n.network_instance}|${n.peer_group}`
    const arr = membersByPg.get(key)
    if (arr) arr.push(n)
    else membersByPg.set(key, [n])
  }

  const stubsMap = new Map<string, StubAccumulator>()

  for (const [pgKey, members] of membersByPg) {
    const sample = members[0]!
    const site = deviceSite[sample.device]!
    const category = classifyPeerGroup(sample.network_instance, sample.peer_group!, policy)!
    const pgDto = pgIndex.get(pgKey)
    const rawBase = stripAfiPrefix(sample.peer_group!)
    const distinctAsns = [...new Set(members.map((m) => m.peer_as!))].sort((a, b) => a - b)
    const primaryAsn = category === 'ixp' ? null : distinctAsns[0]!

    const foldedKey = category === 'ixp' ? foldIxpName(rawBase) : String(primaryAsn)
    const stubId = `${site}:${category}:${foldedKey}`

    let acc = stubsMap.get(stubId)
    if (!acc) {
      let label: string
      if (category === 'ixp') {
        label = FRIENDLY_IXP_NAMES[foldedKey] ?? foldedKey
      } else {
        const peerName = parseBgpPeerName(sample.description, primaryAsn)
        label = category === 'scrub' ? peerName : `${peerName} · AS${primaryAsn}`
      }
      acc = {
        id: stubId,
        site,
        category,
        groupKey: foldedKey,
        label,
        asn: primaryAsn,
        asns: new Set(),
        routers: new Set(),
        ipv4: null,
        ipv6: null,
        sessionsUp: 0,
        sessionsTotal: 0,
        anyLive: false,
        allStale: true,
        niIfacesByRouter: new Map(),
        exchanges: new Map(),
        sessions: [],
      }
      stubsMap.set(stubId, acc)
    }

    acc.routers.add(sample.device)
    for (const a of distinctAsns) acc.asns.add(a)

    if (pgDto?.interfaces?.length) {
      let set = acc.niIfacesByRouter.get(sample.device)
      if (!set) {
        set = new Set()
        acc.niIfacesByRouter.set(sample.device, set)
      }
      for (const ifn of pgDto.interfaces) set.add(ifn)
    }

    // Track staleness across member groups
    const pgStale = (pgDto?.telemetry_state ?? sample.telemetry_state) === 'STALE'
    if (!pgStale) {
      acc.anyLive = true
      acc.allStale = false
    }

    // Per-AFI counts from the peer-group DTO (authoritative on Junos VRF), falling back to the sessions
    const pgV4 = pgDto?.afi_safis.IPV4_UNICAST
    const pgV6 = pgDto?.afi_safis.IPV6_UNICAST
    const afiFromPg = (dto: RawBgpPrefixesDTO | undefined): BgpAfiCount | null =>
      dto ? { received: dto.received, installed: dto.installed, sent: dto.sent } : null

    const gV4 = afiFromPg(pgV4) ?? afiFromSessions(members, 'IPV4_UNICAST')
    const gV6 = afiFromPg(pgV6) ?? afiFromSessions(members, 'IPV6_UNICAST')

    // For grouped IXP (DE-CIX): sum received/installed, max sent; for single-provider stubs: sum if distinct routers
    const sumSent = false
    acc.ipv4 = mergeAfiCounts(acc.ipv4, gV4, sumSent)
    acc.ipv6 = mergeAfiCounts(acc.ipv6, gV6, sumSent)

    // Sub-exchange summary (for IXPs)
    let exSummary: BgpExchangeSummary | undefined
    if (category === 'ixp') {
      const exKey = `${sample.device}|${rawBase}`
      exSummary = acc.exchanges.get(exKey)
      if (!exSummary) {
        exSummary = { name: rawBase, router: sample.device, ipv4: null, ipv6: null, sessionsUp: 0, sessionsTotal: 0 }
        acc.exchanges.set(exKey, exSummary)
      }
      exSummary.ipv4 = mergeAfiCounts(exSummary.ipv4, gV4, false)
      exSummary.ipv6 = mergeAfiCounts(exSummary.ipv6, gV6, false)
    }

    // Detect Junos VRF quirk per AFI: peer-group received > 0 while every member reports 0
    const isUp = (m: RawBgpNeighborDTO) => (m.session_state ?? '').toUpperCase() === 'ESTABLISHED'
    const v4Members = members.filter((m) => !!m.afi_safis.IPV4_UNICAST)
    const v6Members = members.filter((m) => !!m.afi_safis.IPV6_UNICAST)
    const v4UpCount = v4Members.filter(isUp).length
    const v6UpCount = v6Members.filter(isUp).length
    const v4Quirk = (gV4?.received ?? 0) > 0 && v4Members.every((m) => (m.afi_safis.IPV4_UNICAST?.received ?? 0) === 0)
    const v6Quirk = (gV6?.received ?? 0) > 0 && v6Members.every((m) => (m.afi_safis.IPV6_UNICAST?.received ?? 0) === 0)

    for (const m of members) {
      for (const afi of unicastAfis(m.afi_safis)) {
        const dto = afi === 'ipv4' ? m.afi_safis.IPV4_UNICAST! : m.afi_safis.IPV6_UNICAST!
        const quirk = afi === 'ipv4' ? v4Quirk : v6Quirk
        const upCount = afi === 'ipv4' ? v4UpCount : v6UpCount
        const pgAfi = afi === 'ipv4' ? gV4 : gV6
        const state = (m.session_state ?? 'UNKNOWN').toUpperCase()
        const established = state === 'ESTABLISHED'
        acc.sessionsTotal++
        if (established) acc.sessionsUp++
        if (exSummary) {
          exSummary.sessionsTotal++
          if (established) exSummary.sessionsUp++
        }
        let received: number | null
        if (!established) {
          received = 0
        } else if (quirk) {
          // Single established peer in the group owns the full peer-group inbound count
          received = upCount === 1 ? (pgAfi?.received ?? null) : null
        } else {
          received = dto.received
        }
        acc.sessions.push({
          router: m.device,
          peerGroup: m.peer_group!,
          asn: m.peer_as!,
          name: parseBgpPeerName(m.description, m.peer_as),
          afi,
          state,
          established,
          lastEstablished: m.last_established,
          flaps: m.established_transitions,
          received,
          sent: dto.sent,
          ...(m.notifications_received !== undefined ? { notificationsReceived: m.notifications_received } : {}),
          ...(m.notifications_sent !== undefined ? { notificationsSent: m.notifications_sent } : {}),
          ...(m.last_notification_error_code_received !== undefined
            ? { lastNotificationErrorCodeReceived: m.last_notification_error_code_received }
            : {}),
          ...(m.last_notification_error_subcode_received !== undefined
            ? { lastNotificationErrorSubcodeReceived: m.last_notification_error_subcode_received }
            : {}),
          ...(m.last_notification_time_received !== undefined
            ? { lastNotificationTimeReceived: m.last_notification_time_received }
            : {}),
          ...(m.last_notification_error_code_sent !== undefined
            ? { lastNotificationErrorCodeSent: m.last_notification_error_code_sent }
            : {}),
          ...(m.last_notification_error_subcode_sent !== undefined
            ? { lastNotificationErrorSubcodeSent: m.last_notification_error_subcode_sent }
            : {}),
          ...(m.last_notification_time_sent !== undefined
            ? { lastNotificationTimeSent: m.last_notification_time_sent }
            : {}),
          ...(m.queue_input !== undefined ? { queueInput: m.queue_input } : {}),
          ...(m.queue_output !== undefined ? { queueOutput: m.queue_output } : {}),
          ...(m.negotiated_hold_time !== undefined ? { negotiatedHoldTime: m.negotiated_hold_time } : {}),
        })
      }
    }
  }

  // Finalize stubs with live interface traffic & DDoS scrub detection
  const categoryOrder: Record<BgpCategory, number> = { scrub: 0, transit: 1, ixp: 2, pni: 3 }
  const stubs: BgpExternalStub[] = []
  let scrubActiveCount = 0

  for (const acc of stubsMap.values()) {
    const routers = [...acc.routers].sort()
    const { matched, live, links } = matchInterfacesForStub(
      acc.category,
      acc.asn,
      acc.groupKey,
      acc.label,
      routers,
      acc.niIfacesByRouter,
      interfacesByDevice,
      opticsByDevice,
    )

    const maxBps = Math.max(live?.rxBps ?? 0, live?.txBps ?? 0)
    const anyScrubPrefix =
      (acc.ipv4?.received ?? 0) > 0 ||
      (acc.ipv4?.sent ?? 0) > 0 ||
      (acc.ipv6?.received ?? 0) > 0 ||
      (acc.ipv6?.sent ?? 0) > 0
    const scrubActive = acc.category === 'scrub' && (maxBps >= scrubActiveBps || anyScrubPrefix)
    if (scrubActive) scrubActiveCount++

    // Sort sessions: down sessions first, then by ASN, then IPv4 before IPv6
    acc.sessions.sort(
      (a, b) =>
        Number(a.established) - Number(b.established) ||
        a.asn - b.asn ||
        a.afi.localeCompare(b.afi) ||
        a.router.localeCompare(b.router),
    )

    const exchanges = [...acc.exchanges.values()].sort((a, b) => a.name.localeCompare(b.name))

    stubs.push({
      id: acc.id,
      site: acc.site,
      category: acc.category,
      label: acc.label,
      asn: acc.asn,
      asns: [...acc.asns].sort((a, b) => a - b),
      routers,
      interfaces: matched,
      ipv4: acc.ipv4,
      ipv6: acc.ipv6,
      sessionsUp: acc.sessionsUp,
      sessionsTotal: acc.sessionsTotal,
      stale: !acc.anyLive && acc.allStale,
      scrubActive,
      live,
      links,
      exchanges,
      sessions: acc.sessions,
    })
  }

  stubs.sort(
    (a, b) =>
      a.site.localeCompare(b.site) ||
      Number(b.scrubActive) - Number(a.scrubActive) ||
      categoryOrder[a.category] - categoryOrder[b.category] ||
      a.label.localeCompare(b.label),
  )

  return { stubs, scrubActiveCount, updatedAt: now }
}

/**
 * Resolve BGP router names to site names, preferring cached SoT rack placement
 * and falling back to an exact case-insensitive hostname prefix match against
 * known sites (so cold-boot BGP map stubs appear before site prewarm finishes).
 */
export function resolveBgpDeviceSite(
  devices: Iterable<string>,
  cachedDeviceSite: Record<string, string>,
  knownSites: readonly string[],
): Record<string, string> {
  const result: Record<string, string> = { ...cachedDeviceSite }
  const siteByLower = new Map<string, string>()
  for (const s of knownSites) siteByLower.set(s.toLowerCase(), s)
  for (const dev of devices) {
    if (result[dev]) continue
    const dash = dev.indexOf('-')
    if (dash <= 0) continue
    const matched = siteByLower.get(dev.slice(0, dash).toLowerCase())
    if (matched) result[dev] = matched
  }
  return result
}

interface NapalmAfiCounters {
  received_prefixes?: number
  accepted_prefixes?: number
  sent_prefixes?: number
}

interface NapalmBgpPeer {
  is_up?: boolean
  address_family?: Record<string, NapalmAfiCounters | undefined>
}

interface NapalmBgpVrf {
  peers?: Record<string, NapalmBgpPeer | undefined>
}

/** One key per address, however it is written: "2001:0DB8:0::1/128" -> "2001:db8::1". */
export function normalizeIpKey(ip: string): string {
  const trimmed = ip.trim().split('/')[0] ?? ''
  if (!trimmed) return ''
  try {
    if (trimmed.includes(':')) {
      return new URL(`http://[${trimmed}]/`).hostname.slice(1, -1).toLowerCase()
    }
    return new URL(`http://${trimmed}/`).hostname.toLowerCase()
  } catch {
    return trimmed.toLowerCase()
  }
}

function unwrapNapalmBgp(raw: unknown): Record<string, NapalmBgpVrf> {
  if (!raw || typeof raw !== 'object') return {}
  const rec = raw as Record<string, unknown>
  const inner = rec.get_bgp_neighbors && typeof rec.get_bgp_neighbors === 'object'
    ? (rec.get_bgp_neighbors as Record<string, unknown>)
    : rec
  const out: Record<string, NapalmBgpVrf> = {}
  for (const [vrf, val] of Object.entries(inner)) {
    if (val && typeof val === 'object') out[vrf] = val as NapalmBgpVrf
  }
  return out
}

function lookupNapalmVrf(vrfs: Record<string, NapalmBgpVrf>, ni: string): NapalmBgpVrf | undefined {
  if (vrfs[ni]) return vrfs[ni]
  if (ni.toUpperCase() === 'DEFAULT' && vrfs.global) return vrfs.global
  const upper = ni.toUpperCase()
  for (const [k, v] of Object.entries(vrfs)) {
    if (k.toUpperCase() === upper) return v
  }
  return undefined
}

function nonNegInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}

/**
 * Enrich raw NetStateX BGP neighbors with per-peer inbound prefix counts from
 * NAPALM `get_bgp_neighbors`, matched server-side by canonical neighbor IP so
 * neighbor addresses never leave the server. Returns a new array without
 * mutating `neighbors`.
 */
export function mergeNapalmBgpPrefixes(
  neighbors: readonly RawBgpNeighborDTO[],
  napalmByRouter: Readonly<Record<string, unknown>>,
): RawBgpNeighborDTO[] {
  // Pre-index each NAPALM router's peers by (vrf -> canonicalIp -> peer)
  const routerVrfs = new Map<string, Record<string, NapalmBgpVrf>>()
  const peerIndexCache = new Map<string, Map<string, NapalmBgpPeer>>()

  for (const [router, raw] of Object.entries(napalmByRouter)) {
    routerVrfs.set(router, unwrapNapalmBgp(raw))
  }

  const getPeers = (router: string, ni: string): Map<string, NapalmBgpPeer> | null => {
    const cacheKey = `${router}|${ni}`
    const cached = peerIndexCache.get(cacheKey)
    if (cached) return cached
    const vrfs = routerVrfs.get(router)
    if (!vrfs) return null
    const vrf = lookupNapalmVrf(vrfs, ni)
    const map = new Map<string, NapalmBgpPeer>()
    if (vrf?.peers) {
      for (const [ip, peer] of Object.entries(vrf.peers)) {
        if (peer) map.set(normalizeIpKey(ip), peer)
      }
    }
    peerIndexCache.set(cacheKey, map)
    return map
  }

  return neighbors.map((n) => {
    if (!routerVrfs.has(n.device)) return n
    const peers = getPeers(n.device, n.network_instance)
    const peer = peers?.get(normalizeIpKey(n.neighbor_address))
    const established = (n.session_state ?? '').toUpperCase() === 'ESTABLISHED'

    const nextAfis: Record<string, RawBgpPrefixesDTO> = {}
    let changed = false
    for (const [afiName, dto] of Object.entries(n.afi_safis)) {
      const afiKey = afiName === 'IPV4_UNICAST' ? 'ipv4' : afiName === 'IPV6_UNICAST' ? 'ipv6' : null
      if (!afiKey) {
        nextAfis[afiName] = dto
        continue
      }
      const af = peer?.address_family?.[afiKey]
      const rx = nonNegInt(af?.received_prefixes)
      const acc = nonNegInt(af?.accepted_prefixes)
      if (rx !== null) {
        nextAfis[afiName] = {
          ...dto,
          received: rx,
          accepted: acc ?? dto.accepted,
        }
        changed = true
      } else if (established && (dto.received === null || dto.received === 0)) {
        nextAfis[afiName] = { ...dto, received: null }
        changed = true
      } else {
        nextAfis[afiName] = dto
      }
    }
    return changed ? { ...n, afi_safis: nextAfis } : n
  })
}

const EXTERNAL_CAT_SET = new Set<BgpCategory>(EXTERNAL_TRAFFIC_CATEGORIES)
const ALL_BGP_CATEGORIES: readonly BgpCategory[] = ['transit', 'ixp', 'pni', 'scrub']

function stubPortKeys(stub: BgpExternalStub): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  const add = (router: string, iface: string) => {
    const k = `${router.trim().toLowerCase()}:${iface.trim().toLowerCase()}`
    if (!router.trim() || !iface.trim() || seen.has(k)) return
    seen.add(k)
    keys.push(k)
  }
  if (stub.links.length > 0) {
    for (const lnk of stub.links) add(lnk.router, lnk.interface)
  } else {
    for (const raw of stub.interfaces) {
      const sep = raw.indexOf(':')
      if (sep > 0 && sep < raw.length - 1) {
        add(raw.slice(0, sep), raw.slice(sep + 1))
      }
    }
  }
  return keys
}

function summarizeSeries(seriesList: readonly (readonly TrafficPoint[])[]) {
  const points = sumTrafficSeries(seriesList)
  return {
    points,
    rxStats: computeSeriesStats(points.map((p) => p[1])),
    txStats: computeSeriesStats(points.map((p) => p[2])),
  }
}

/**
 * Assemble a global BGP external traffic history response from bulk per-port
 * Prometheus series. Deduplicates shared physical interfaces across stubs,
 * keeps DDoS scrubbing isolated from `total`, and reports link coverage.
 */
export function buildBgpExternalHistoryResponse(
  stubs: readonly BgpExternalStub[],
  bulk: BulkTrafficHistoryResult,
): BgpExternalHistoryResponse {
  const externalPortKeys = new Set<string>()
  const catPortKeys: Record<BgpCategory, Set<string>> = {
    transit: new Set(),
    ixp: new Set(),
    pni: new Set(),
    scrub: new Set(),
  }

  const stubSeries: BgpExternalHistorySeries[] = []

  for (const stub of stubs) {
    const keys = stubPortKeys(stub)
    const isExt = EXTERNAL_CAT_SET.has(stub.category)
    const stubInputs: TrafficPoint[][] = []
    for (const k of keys) {
      catPortKeys[stub.category].add(k)
      if (isExt) externalPortKeys.add(k)
      const pts = bulk.byTarget.get(k)
      if (pts && pts.length > 0) stubInputs.push(pts)
    }
    const summed = summarizeSeries(stubInputs)
    stubSeries.push({
      stubId: stub.id,
      site: stub.site,
      label: stub.label,
      category: stub.category,
      asn: stub.asn,
      points: summed.points,
      rxStats: summed.rxStats,
      txStats: summed.txStats,
    })
  }

  const totalInputs: TrafficPoint[][] = []
  let matchedLinks = 0
  for (const k of externalPortKeys) {
    const pts = bulk.byTarget.get(k)
    if (pts && pts.length > 0) {
      matchedLinks += 1
      totalInputs.push(pts)
    }
  }
  const total = summarizeSeries(totalInputs)

  const byCategory = {} as BgpExternalHistoryResponse['byCategory']
  for (const cat of ALL_BGP_CATEGORIES) {
    const inputs: TrafficPoint[][] = []
    for (const k of catPortKeys[cat]) {
      const pts = bulk.byTarget.get(k)
      if (pts && pts.length > 0) inputs.push(pts)
    }
    byCategory[cat] = summarizeSeries(inputs)
  }

  stubSeries.sort(
    (a, b) => (b.rxStats.max ?? -1) - (a.rxStats.max ?? -1) || a.stubId.localeCompare(b.stubId),
  )

  const available = total.points.length > 0 || byCategory.scrub.points.length > 0

  return {
    available,
    range: bulk.range,
    stepSec: bulk.stepSec,
    source: available ? bulk.source : null,
    matchedLinks,
    totalLinks: externalPortKeys.size,
    total,
    byCategory,
    stubs: stubSeries,
  }
}
