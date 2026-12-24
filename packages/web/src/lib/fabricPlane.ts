/**
 * Pure fabric model behind the four EVPN/VXLAN/BGP logical site views: border-leaf pods,
 * spine and overlay summaries, per-leaf plane rows, MLAG VTEP pairs and site segmentation.
 * Deterministic (inventory and index membership only, never live rates) and IP-safe.
 */
import {
  compactCount,
  naturalCompare,
  safeName,
  type LogicalGraph,
  type LogicalNode,
  type SiteFabricIndex,
  type SiteFabricIndexDevice,
} from '@net3d/shared'
import { hasSiteFabricIndexData } from '../hooks/useSiteFabricIndex'
import { isVxlanFault } from './fabricHighlight'
import { FIREWALL, fabricDeviceIds, fabricModel, type FabricModel } from './fabricRacks'
import { OTHER, PILL_STRIP_H, type RackInput, type SiteDiagramLayout } from './siteDiagramLayout'

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type FabricViewMode = 'board' | 'split' | 'matrix' | 'swimlanes'
// Kept in a small module so SiteWorkspace (every site entry) does not pull this file in
export { effectiveFabricViewMode, filterFabricRacks } from './fabricRacks'
export type FabricPlane = 'underlay' | 'evpn' | 'bgp'
export type SwimlaneLayer = 'isis' | 'ospf' | 'evpnBgp' | 'borderBgp' | 'vxlan'
export const ALL_SWIMLANE_LAYERS: readonly SwimlaneLayer[] = ['isis', 'ospf', 'evpnBgp', 'borderBgp', 'vxlan']

export interface BorderPodVrf { name: string; l3Vni: number | null; bgpDown: boolean; vniDown: boolean; memberCount: number }
export type HeatBucketTone = 'ok' | 'warn' | 'crit' | 'empty'

export interface BorderPod {
  id: string
  glyphIds: string[]
  label: string
  x: number
  y: number
  w: number
  h: number
  vrfCount: number
  l2VniCount: number
  l3VniCount: number
  bgpEstablished: number
  bgpTotal: number
  bgpDown: number
  evpnEstablished: number
  evpnTotal: number
  ospfUp: number
  ospfTotal: number
  ospfDown: number
  vxlanDown: boolean
  faultLabel: string | null
  faultTone: 'warn' | 'crit' | null
  vrfs: BorderPodVrf[]
  vrfHeatBuckets: HeatBucketTone[]
  hasFirewalls: boolean
}

export interface SpineFabricSummary {
  spineId: string
  ospfUp: number
  ospfTotal: number
  ospfDown: number
  evpnEstablished: number
  evpnTotal: number
  bgpDown: number
  prefixesReceived: number | null
  isPureTransit: boolean
  stale: boolean
}

export interface FabricOverlaySummary { vtepsUp: number; vtepsTotal: number; l2VniCount: number; l3VniCount: number; vniDownCount: number; anyStale: boolean }

export interface LeafPlaneRow {
  nodeId: string
  mode: 'evpn' | 'bgp'
  statusTone: 'ok' | 'warn' | 'crit' | 'muted'
  primaryText: string
  secondaryText: string | null
  /** The row in a narrow tile, where the rack's VTEP tag already names the kind: counts only. */
  shortText: string
  rrDots?: ('ok' | 'down' | 'stale')[]
  isL3Vtep: boolean
}

export type ProtoTone = 'ok' | 'warn' | 'crit' | 'muted'

export interface MlagVtepPair {
  id: string
  rackKey: string | null
  rackLabel: string
  location: string | null
  label: string
  deviceIds: string[]
  isL3: boolean
  l2VniMax: number
  l3VniMax: number
  remoteVtepMax: number
  ospfTone: ProtoTone
  bgpTone: ProtoTone
  vxlanTone: ProtoTone
  mlagTone: ProtoTone
  /** Each leaf's own OSPF/BGP/VXLAN tones (the pair tones are their worst). */
  deviceTones: Record<string, DeviceProtoTones>
  shardIds: string[]
}

export interface DeviceProtoTones { ospf: ProtoTone; bgp: ProtoTone; vxlan: ProtoTone }

export interface FabricSiteBreakdown {
  wanPeers: LogicalNode[]
  borderPods: BorderPod[]
  firewalls: LogicalNode[]
  spines: LogicalNode[]
  l3VtepPairs: MlagVtepPair[]
  l2VtepPairs: MlagVtepPair[]
  nonFabricRackCount: number
  /** Local switches no other section draws (OOB, storage, non-VTEP or unindexed leafs and border leafs), firewalls excluded. */
  nonFabricDevices: LogicalNode[]
  borderBgpEstablished: number
  borderBgpTotal: number
  borderBgpDown: number
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

type Dev = SiteFabricIndexDevice

const HEAT_BUCKETS = 10
const RANK: Record<ProtoTone | HeatBucketTone, number> = { empty: 0, muted: 0, ok: 1, warn: 2, crit: 3 }

/** Highest-ranked tone (crit > warn > ok > muted/empty), or `none` for an empty list. */
function worst<T extends ProtoTone | HeatBucketTone>(tones: T[], none: T): T {
  return tones.reduce((w, t) => (RANK[t] > RANK[w] ? t : w), none)
}

const byName = (a: LogicalNode, b: LogicalNode) => naturalCompare(a.name, b.name)
const isFirewall = (n: LogicalNode) => FIREWALL.test(n.device?.roleName ?? '')
const isBorderLeaf = (n: LogicalNode) => n.tier !== 'remote' && /border/i.test(n.device?.roleName ?? '')
const vniCounts = (d: Dev) => ({
  l2: d.vxlan?.l2VniCount ?? d.evpn?.l2VniCount ?? 0,
  l3: d.vxlan?.l3VniCount ?? d.evpn?.l3VniCount ?? 0,
})
const isStale = (d: Dev) => !!(d.bgp?.stale || d.ospf?.stale || d.evpn?.stale || d.vxlan?.stale)

/** Session tone: muted when absent or stale, crit when all down, warn when some down. */
function sessionTone(s: { up: number; down: number; stale: boolean } | undefined): ProtoTone {
  if (!s || s.stale) return 'muted'
  if (s.down > 0) return s.up === 0 ? 'crit' : 'warn'
  return 'ok'
}
const bgpSession = (d: Dev) => d.bgp && { up: d.bgp.established, down: d.bgp.down, stale: d.bgp.stale }
const deviceProtoTones = (d: Dev): DeviceProtoTones => ({
  ospf: sessionTone(d.ospf),
  bgp: sessionTone(bgpSession(d)),
  vxlan: !d.vxlan || d.vxlan.stale ? 'muted' : isVxlanFault(d.vxlan) ? 'crit' : 'ok',
})
const MAX_RR_DOTS = 8

const unionKeys = (ids: readonly string[], m: FabricModel) => new Set(ids.flatMap(id => [...(m.keys.get(id) ?? [])]))

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let common = 0
  for (const k of a) if (b.has(k)) common++
  return common / (a.size + b.size - common)
}

/** Odd/even partner key: blf-11 and blf-12 share one, blf-12 and blf-21 never do. */
function partnerKey(name: string): string | null {
  const m = /^(.*?)(\d+)$/.exec(name)
  return m ? `${m[1]}#${Math.floor((Number(m[2]) - 1) / 2)}` : null
}

const vrfTone = (v: BorderPodVrf): HeatBucketTone => (v.vniDown ? 'crit' : v.bgpDown ? 'warn' : 'ok')

/** Fixed 10-bucket strip over faults-first VRFs; fewer than 10 VRFs get one bucket each. */
function heatBuckets(vrfs: BorderPodVrf[]): HeatBucketTone[] {
  const n = vrfs.length
  return Array.from({ length: HEAT_BUCKETS }, (_, i) => {
    const slice = n < HEAT_BUCKETS
      ? vrfs.slice(i, i + 1)
      : vrfs.slice(Math.floor((i * n) / HEAT_BUCKETS), Math.floor(((i + 1) * n) / HEAT_BUCKETS))
    return slice.length ? worst(slice.map(vrfTone), 'ok') : 'empty'
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// Border pods
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pair the site's border leafs (border role AND present in the fabric index) into pods:
 * greedy highest VRF Jaccard >= 0.5 first, then odd/even name partners, else a pod of one.
 */
export function groupBorderPods(
  layout: SiteDiagramLayout,
  graph: LogicalGraph,
  fabricIndex: SiteFabricIndex | null | undefined,
  racks: readonly RackInput[] = [],
): BorderPod[] {
  if (!fabricIndex || !hasSiteFabricIndexData(fabricIndex)) return []
  const m = fabricModel(graph, fabricIndex)
  const leafs = graph.nodes.filter(n => isBorderLeaf(n) && m.member.has(n.id)).sort(byName)
  const vrfSets = leafs.map(n => new Set([...(m.keys.get(n.id) ?? [])].filter(k => k.startsWith('vrf:'))))

  const candidates: { i: number; j: number; score: number }[] = []
  for (let i = 0; i < leafs.length; i++) {
    for (let j = i + 1; j < leafs.length; j++) {
      const score = jaccard(vrfSets[i]!, vrfSets[j]!)
      if (score >= 0.5) candidates.push({ i, j, score })
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j)
  const groups: number[][] = []
  const paired = new Set<number>()
  for (const { i, j } of candidates) {
    if (paired.has(i) || paired.has(j)) continue
    groups.push([i, j])
    paired.add(i).add(j)
  }
  const partners = new Map<string, number[]>()
  leafs.forEach((n, i) => {
    if (paired.has(i)) return
    const key = partnerKey(n.name)
    if (key === null) groups.push([i])
    else partners.set(key, [...(partners.get(key) ?? []), i])
  })
  for (const g of partners.values()) {
    // Name partners only for a VRF-less leaf; two leafs with VRFs but < 0.5 overlap stay apart
    if (g.some(i => vrfSets[i]!.size === 0)) groups.push(g)
    else groups.push(...g.map(i => [i]))
  }
  groups.sort((a, b) => Math.min(...a) - Math.min(...b))

  const firewallIds = new Set(graph.nodes.filter(isFirewall).map(n => n.id))
  return groups.map(g =>
    buildPod(g.sort((a, b) => a - b).map(i => leafs[i]!), layout, graph, fabricIndex, m, racks, firewallIds),
  )
}

function buildPod(
  members: LogicalNode[],
  layout: SiteDiagramLayout,
  graph: LogicalGraph,
  index: SiteFabricIndex,
  m: FabricModel,
  racks: readonly RackInput[],
  firewallIds: Set<string>,
): BorderPod {
  const ids = members.map(n => n.id)
  const inPod = (deviceName: string) => ids.includes(m.id(deviceName))

  // Geometry: the members' pills plus the strip drawn under them
  const glyphs = ids.flatMap(id => layout.glyphs.get(id) ?? [])
  const x = glyphs.length ? Math.min(...glyphs.map(g => g.x)) : 0
  const y = glyphs.length ? Math.min(...glyphs.map(g => g.y)) : 0
  const right = glyphs.length ? Math.max(...glyphs.map(g => g.x + g.w)) : 0
  const bottom = glyphs.length ? Math.max(...glyphs.map(g => g.y + g.h)) : 0
  const label = safeName(ids.map((id, i) => layout.glyphs.get(id)?.label ?? members[i]!.name).join(' / ')) ?? 'Border pod'

  const devs = ids.flatMap(id => m.dev.get(id) ?? [])
  const sum = (f: (d: Dev) => number | undefined) => devs.reduce((s, d) => s + (f(d) ?? 0), 0)

  const vniByNum = new Map(index.vnis.map(v => [v.vni, v]))
  const vrfs: BorderPodVrf[] = index.vrfs
    .filter(v => v.devices.some(inPod))
    .map(v => ({
      name: safeName(v.name) ?? '(redacted)',
      l3Vni: v.l3Vni,
      bgpDown: v.bgpDownDevices.some(inPod),
      vniDown: v.l3Vni !== null && (vniByNum.get(v.l3Vni)?.downDevices ?? []).some(inPod),
      memberCount: v.devices.length,
    }))
    .sort((a, b) => RANK[vrfTone(b)] - RANK[vrfTone(a)] || naturalCompare(a.name, b.name))
  const podVnis = index.vnis.filter(v => v.devices.some(inPod))

  const bgpDown = sum(d => d.bgp?.down)
  const ospfDown = sum(d => d.ospf?.down)
  const vxlanDown = devs.some(d => d.vxlan && isVxlanFault(d.vxlan)) || vrfs.some(v => v.vniDown)
  const [faultLabel, faultTone]: [string | null, 'warn' | 'crit' | null] = vxlanDown
    ? ['VXLAN!', 'crit']
    : bgpDown > 0
      ? [`${bgpDown} BGP DN`, 'warn']
      : ospfDown > 0
        ? [`${ospfDown} OSPF DN`, 'warn']
        : [null, null]

  const memberDeviceIds = new Set(members.flatMap(n => n.device?.id ?? []))
  const hasFirewalls =
    racks.some(r => r.devices.some(d => memberDeviceIds.has(d.id)) && r.devices.some(d => FIREWALL.test(d.roleName))) ||
    graph.edges.some(e => (ids.includes(e.a) && firewallIds.has(e.b)) || (ids.includes(e.b) && firewallIds.has(e.a)))

  return {
    id: `pod:${ids.join('+')}`,
    glyphIds: ids,
    label,
    x,
    y,
    w: right - x,
    h: glyphs.length ? bottom - y + PILL_STRIP_H : 0,
    vrfCount: vrfs.length,
    l2VniCount: new Set(podVnis.filter(v => v.type === 'l2').map(v => v.vni)).size,
    l3VniCount: new Set(podVnis.filter(v => v.type === 'l3').map(v => v.vni)).size,
    bgpEstablished: sum(d => d.bgp?.established),
    bgpTotal: sum(d => d.bgp?.total),
    bgpDown,
    evpnEstablished: sum(d => d.bgp?.evpnEstablished),
    evpnTotal: sum(d => d.bgp?.evpnTotal),
    ospfUp: sum(d => d.ospf?.up),
    ospfTotal: sum(d => d.ospf?.total),
    ospfDown,
    vxlanDown,
    faultLabel,
    faultTone,
    vrfs,
    vrfHeatBuckets: heatBuckets(vrfs),
    hasFirewalls,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Spine and overlay summaries
// ─────────────────────────────────────────────────────────────────────────────

/** Per-spine OSPF/EVPN-RR summary; spines absent from the index get no entry. */
export function summarizeSpineFabric(
  spineIds: readonly string[],
  fabricIndex: SiteFabricIndex | null | undefined,
): Map<string, SpineFabricSummary> {
  const out = new Map<string, SpineFabricSummary>()
  for (const spineId of spineIds) {
    const d = fabricIndex?.devices[spineId]
    if (!d) continue
    const { l2, l3 } = vniCounts(d)
    out.set(spineId, {
      spineId,
      ospfUp: d.ospf?.up ?? 0,
      ospfTotal: d.ospf?.total ?? 0,
      ospfDown: d.ospf?.down ?? 0,
      evpnEstablished: d.bgp?.evpnEstablished ?? 0,
      evpnTotal: d.bgp?.evpnTotal ?? 0,
      bgpDown: d.bgp?.down ?? 0,
      prefixesReceived: d.bgp?.prefixesReceived ?? null,
      // An EVPN route reflector that terminates no VXLAN: transit only
      isPureTransit: (d.bgp?.evpnTotal ?? 0) > 0 && !d.vxlan && l2 + l3 === 0,
      stale: isStale(d),
    })
  }
  return out
}

/** Site-wide VXLAN overlay totals (unique VNIs by type), or null without fabric data. */
export function summarizeFabricOverlay(fabricIndex: SiteFabricIndex | null | undefined): FabricOverlaySummary | null {
  if (!fabricIndex || !hasSiteFabricIndexData(fabricIndex)) return null
  const devs = Object.values(fabricIndex.devices)
  const vteps = devs.flatMap(d => d.vxlan ?? [])
  const uniq = (vnis: typeof fabricIndex.vnis) => new Set(vnis.map(v => v.vni)).size
  return {
    vtepsUp: vteps.filter(v => !isVxlanFault(v)).length, // stale VTEPs count as up; anyStale reports them
    vtepsTotal: vteps.length,
    l2VniCount: uniq(fabricIndex.vnis.filter(v => v.type === 'l2')),
    l3VniCount: uniq(fabricIndex.vnis.filter(v => v.type === 'l3')),
    vniDownCount: uniq(fabricIndex.vnis.filter(v => v.downDevices.length > 0)),
    anyStale: devs.some(isStale),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-leaf plane rows and rack VTEP kind
// ─────────────────────────────────────────────────────────────────────────────

/** One EVPN or BGP lens row for a leaf; null on the underlay plane or when the leaf has no such data. */
export function leafPlaneRow(
  nodeId: string,
  plane: FabricPlane,
  fabricIndex: SiteFabricIndex | null | undefined,
): LeafPlaneRow | null {
  const d = plane === 'underlay' ? undefined : fabricIndex?.devices[nodeId]
  if (!d) return null
  const { l2, l3 } = vniCounts(d)
  const isL3Vtep = l3 > 0
  const b = d.bgp

  if (plane === 'bgp') {
    if (!b) return null
    const parts = [
      b.evpnTotal > 0 ? `EVPN ${b.evpnEstablished}/${b.evpnTotal}` : null,
      b.prefixesReceived != null ? `${compactCount(b.prefixesReceived)} pfx` : null,
    ].filter(Boolean)
    return {
      nodeId,
      mode: 'bgp',
      statusTone: sessionTone(bgpSession(d)),
      primaryText: `BGP ${b.established}/${b.total}`,
      secondaryText: parts.join(' · ') || null,
      shortText: `BGP ${b.established}/${b.total}`,
      isL3Vtep,
    }
  }

  if (!d.vxlan && !d.evpn) return null
  const vniDown = d.vxlan?.vniDownCount ?? 0
  const parts = [
    d.vxlan ? `${compactCount(d.vxlan.remoteVtepCount)} VTEPs` : null,
    vniDown > 0 ? `${vniDown} VNI down` : null,
  ].filter(Boolean)
  const statusTone: LeafPlaneRow['statusTone'] = d.vxlan?.stale || d.evpn?.stale || b?.stale
    ? 'muted'
    : (d.vxlan && isVxlanFault(d.vxlan)) || (d.evpn?.esiDownCount ?? 0) > 0
      ? 'crit'
      : b && b.evpnEstablished < b.evpnTotal
        ? (b.evpnEstablished === 0 ? 'crit' : 'warn')
        : 'ok'
  const row: LeafPlaneRow = {
    nodeId,
    mode: 'evpn',
    statusTone,
    primaryText: `${isL3Vtep ? 'L2+L3' : 'L2'} VTEP · ${compactCount(l2)} L2${isL3Vtep ? ` / ${compactCount(l3)} L3` : ''}`,
    secondaryText: parts.join(' · ') || null,
    shortText: `${compactCount(l2)} L2${isL3Vtep ? ` / ${compactCount(l3)} L3` : ''}`,
    isL3Vtep,
  }
  // One dot per EVPN session of this leaf (capped), down sessions last and never capped away
  if (b && b.evpnTotal > 0) {
    const n = Math.min(b.evpnTotal, MAX_RR_DOTS)
    const down = Math.min(Math.max(0, b.evpnTotal - b.evpnEstablished), n)
    row.rrDots = Array.from({ length: n }, (_, i) => (b.stale ? 'stale' : i < n - down ? 'ok' : 'down'))
  }
  return row
}

/** 'l2l3' when any VTEP in the rack carries an L3 VNI, 'l2' for L2-only VTEPs, null without VTEPs. */
export function rackVtepKind(
  col: { glyphIds: string[] },
  fabricIndex: SiteFabricIndex | null | undefined,
): 'l2l3' | 'l2' | null {
  const vteps = col.glyphIds.flatMap(id => {
    const d = fabricIndex?.devices[id]
    return d?.vxlan ? [d] : []
  })
  if (!vteps.length) return null
  return vteps.some(d => vniCounts(d).l3 > 0) ? 'l2l3' : 'l2'
}

// ─────────────────────────────────────────────────────────────────────────────
// Racks and MLAG VTEP pairs
// ─────────────────────────────────────────────────────────────────────────────

/** Rack keys holding an MLAG pair of VTEPs. */
export function mlagPairRackKeys(
  layout: SiteDiagramLayout,
  graph: LogicalGraph,
  fabricIndex: SiteFabricIndex | null | undefined,
): Set<string> {
  const pairs = buildMlagVtepPairs(layout, graph, fabricIndex, [])
  return new Set(pairs.flatMap(p => (p.deviceIds.length >= 2 && p.rackKey !== null ? [p.rackKey] : [])))
}

/**
 * VTEP leafs (VXLAN in the index, not pod members) paired two by two inside each rack in
 * layout order; unracked VTEPs stand alone. Shards: pods sharing a VRF or VNI with the pair.
 */
export function buildMlagVtepPairs(
  layout: SiteDiagramLayout,
  graph: LogicalGraph,
  fabricIndex: SiteFabricIndex | null | undefined,
  pods: readonly BorderPod[],
): MlagVtepPair[] {
  if (!hasSiteFabricIndexData(fabricIndex)) return []
  const m = fabricModel(graph, fabricIndex)
  const podMembers = new Set(pods.flatMap(p => p.glyphIds))
  const podKeys = pods.map(p => ({ id: p.id, keys: unionKeys(p.glyphIds, m) }))
  // A VRF/VNI spanning several pods says nothing about which shard a pair belongs to
  const podsPerKey = new Map<string, number>()
  for (const p of podKeys) for (const k of p.keys) podsPerKey.set(k, (podsPerKey.get(k) ?? 0) + 1)
  const pairs: MlagVtepPair[] = []

  for (const col of layout.columns) {
    const ids = [...col.glyphIds, ...col.extraIds]
      .filter(id => m.dev.get(id)?.vxlan && !podMembers.has(id))
      .sort(naturalCompare)
    const size = col.key === OTHER ? 1 : 2
    const groups: string[][] = []
    for (let i = 0; i < ids.length; i += size) groups.push(ids.slice(i, i + size))

    for (const g of groups) {
      const devs = g.map(id => m.dev.get(id)!)
      const tones = devs.map(deviceProtoTones)
      const keys = [...unionKeys(g, m)].filter(k => podsPerKey.get(k) === 1)
      pairs.push({
        id: `vtep:${g.join('+')}`,
        rackKey: col.key === OTHER ? null : col.key,
        rackLabel: safeName(col.label) ?? '',
        location: col.location,
        label: safeName(g.map(id => layout.glyphs.get(id)?.label ?? id).join(' / ')) ?? '',
        deviceIds: g,
        isL3: devs.some(d => vniCounts(d).l3 > 0),
        l2VniMax: Math.max(...devs.map(d => d.vxlan!.l2VniCount)),
        l3VniMax: Math.max(...devs.map(d => d.vxlan!.l3VniCount)),
        remoteVtepMax: Math.max(...devs.map(d => d.vxlan!.remoteVtepCount)),
        ospfTone: worst(tones.map(t => t.ospf), 'muted'),
        bgpTone: worst(tones.map(t => t.bgp), 'muted'),
        vxlanTone: worst(tones.map(t => t.vxlan), 'muted'),
        // Pairs only form between VTEPs of one rack, which already meets the MLAG rule
        mlagTone: g.length === 2 ? 'ok' : 'muted',
        deviceTones: Object.fromEntries(g.map((id, i) => [id, tones[i]!])),
        shardIds: podKeys.filter(p => keys.some(k => p.keys.has(k))).map(p => p.id),
      })
    }
  }
  return pairs
}

// ─────────────────────────────────────────────────────────────────────────────
// Site segmentation
// ─────────────────────────────────────────────────────────────────────────────

/** Split a fabric site into WAN peers, border pods, firewalls, spines, VTEP pairs and non-fabric counts. */
export function classifyFabricSite(
  layout: SiteDiagramLayout,
  graph: LogicalGraph,
  racks: readonly RackInput[],
  fabricIndex: SiteFabricIndex | null | undefined,
): FabricSiteBreakdown {
  const m = fabricModel(graph, fabricIndex)
  const borderPods = groupBorderPods(layout, graph, fabricIndex, racks)
  const pairs = buildMlagVtepPairs(layout, graph, fabricIndex, borderPods)
  const nodes = [...graph.nodes].sort(byName)
  const fabric = fabricDeviceIds(graph, m)
  const wanPeers = nodes.filter(n => n.tier === 'remote' || (n.tier === 'core' && !isBorderLeaf(n)))
  // Whatever local switch no other section draws, so every switch stays clickable somewhere
  const drawn = new Set([...wanPeers.map(n => n.id), ...borderPods.flatMap(p => p.glyphIds), ...pairs.flatMap(p => p.deviceIds)])
  const nonFabricDevices = nodes.filter(
    n => (n.tier === 'leaf' || n.tier === 'core') && n.device && !isFirewall(n) && !drawn.has(n.id),
  )
  return {
    wanPeers,
    borderPods,
    firewalls: nodes.filter(isFirewall),
    spines: nodes.filter(n => n.tier === 'spine'),
    l3VtepPairs: pairs.filter(p => p.isL3),
    l2VtepPairs: pairs.filter(p => !p.isL3),
    // Same keep rule as filterFabricRacks: a firewall keeps its rack in the fabric
    nonFabricRackCount: racks.filter(r => r.devices.length > 0 && !r.devices.some(d => fabric.has(d.id) || FIREWALL.test(d.roleName))).length,
    nonFabricDevices,
    borderBgpEstablished: borderPods.reduce((s, p) => s + p.bgpEstablished, 0),
    borderBgpTotal: borderPods.reduce((s, p) => s + p.bgpTotal, 0),
    borderBgpDown: borderPods.reduce((s, p) => s + p.bgpDown, 0),
  }
}
