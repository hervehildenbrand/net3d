import type { LldpNeighbor } from './lldp'
import { extractFrontRearPairs, buildCablePath, isInterfaceEnd, type TraceCable } from './cabletrace'

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type LogicalLayer = 'physical' | 'isis' | 'ospf' | 'sr'

export type Tier = 'remote' | 'core' | 'spine' | 'leaf' | 'end'

export interface TopologyFact {
  layer: LogicalLayer
  device: string
  iface: string | null
  remote: string | null
  remoteIface: string | null
  up: boolean
  /** True when an adjacency state itself is non-UP (e.g. DOWN/INIT), regardless of telemetry staleness. */
  down?: boolean
  /** True when the collector reports telemetry_state === 'STALE' for this adjacency. */
  stale?: boolean
  label: string
  /** IS-IS only: the metric `device` advertises toward `remote` in the live LSDB (null when unknown). */
  metric?: number | null
  /** IS-IS only: ISO UTC timestamp of when the adjacency last came UP (`up_since`). */
  upSince?: string | null
  /** IS-IS only: true when the LSDB link is reported one-way (`two_way === false`). */
  oneWay?: boolean
  /** Physical LLDP only: true on a monitored-to-monitored link where LLDP is not mutually confirmed. */
  unconfirmed?: boolean
}

export interface TopologyCable {
  id: string
  a: { deviceName: string | null; name: string } | null
  b: { deviceName: string | null; name: string } | null
}

export interface CollectorTopology {
  facts: TopologyFact[]
  nodeSids: Record<string, number>
  circuits: TopologyCable[]
  /** Parts ('links', 'isis', 'lsdb', 'ospf') the collector could not answer; omitted when complete. */
  unavailable?: string[]
}

export interface GraphDevice {
  id: string
  name: string
  siteName: string
  roleName: string
  roleColor: string
  /** True for site-scoped devices without a rack in the SoT (shown only when linked). */
  unracked?: boolean
}

export interface LogicalNode {
  id: string
  name: string
  tier: Tier
  siteName: string | null
  device: GraphDevice | null
  sid: number | null
  /** Row id for a LOCAL device drawn on an upper row. Absent for peers, rack glyphs, end devices, ext:/site: nodes. */
  row?: string
}

export interface LayerState {
  up: number
  total: number
  label: string
  /** Count of confirmed-down facts (state !== UP, even if also stale). Omitted when 0. */
  down?: number
  /** Count of stale-while-UP facts (stale && !down). Omitted when 0. */
  stale?: number
}

/** True when a routing layer has at least one confirmed-down adjacency (including DOWN + STALE). */
export function isLayerDown(state: LayerState | undefined): boolean {
  if (!state) return false
  if (state.down !== undefined) return state.down > 0
  if (state.stale !== undefined) return state.total - state.up - state.stale > 0
  return state.up < state.total && !state.label.includes('stale')
}

/** True when a routing layer is degraded solely by stale-while-UP telemetry (no confirmed down). */
export function isLayerStaleOnly(state: LayerState | undefined): boolean {
  if (!state || isLayerDown(state)) return false
  if (state.stale !== undefined) return state.stale > 0
  return state.up < state.total && state.label.includes('stale')
}

const isBorderLeafRole = (role: string | null | undefined): boolean => /border[\s_-]?leaf/i.test(role ?? '')
const isCoreRole = (role: string | null | undefined): boolean => /(?:^|[\s_-])core(?:$|[\s_-])/i.test(role ?? '')

/** True for fabric-only device roles the backbone map never draws: border leaf, spine, OOB router. */
export function isBackboneHiddenDevice(roleName: string | null | undefined): boolean {
  // shortcut: spines are hidden by role; if a spine ever carries an inter-site circuit, hide only spines with no cross-site edge
  return isBorderLeafRole(roleName) || /spine|^router[\s_-]?oob$/i.test(roleName ?? '')
}

/** Backbone view of a graph: fabric devices, their edges and anything left unconnected removed. Same object when nothing goes. */
export function backboneDrawGraph(graph: LogicalGraph | null): LogicalGraph | null {
  if (!graph) return graph
  const kept = new Set(
    graph.nodes.filter((n) => !(n.device && isBackboneHiddenDevice(n.device.roleName))).map((n) => n.id),
  )
  const edges = graph.edges.filter((e) => kept.has(e.a) && kept.has(e.b))
  const linked = new Set(edges.flatMap((e) => [e.a, e.b]))
  const hadEdge = new Set(graph.edges.flatMap((e) => [e.a, e.b]))
  // a node is dropped only if the trim took all its edges; edge-less input nodes stay
  const nodes = graph.nodes.filter((n) => kept.has(n.id) && (linked.has(n.id) || !hadEdge.has(n.id)))
  return nodes.length === graph.nodes.length && edges.length === graph.edges.length ? graph : { nodes, edges }
}

/**
 * True when an IS-IS link joins a border leaf and a core router (by role), where asymmetric IGP
 * metrics (e.g. 10 vs 1) are intentional by design and must not trigger asymmetric-metric alarms.
 */
export function isExpectedAsymmetricIsisPair(roleA: string | null | undefined, roleB: string | null | undefined): boolean {
  return (isBorderLeafRole(roleA) && isCoreRole(roleB)) || (isBorderLeafRole(roleB) && isCoreRole(roleA))
}

export interface LogicalEdge {
  id: string
  a: string
  b: string
  layers: Partial<Record<LogicalLayer, LayerState>>
  members: TopologyCable[]
  /** IS-IS metric each end advertises toward the other (`a` = from edge.a); absent without a live LSDB. */
  isisMetric?: { a: number | null; b: number | null }
  /** Most recent IS-IS adjacency `up_since` ISO timestamp across up adjacencies on this edge. */
  isisUpSince?: string | null
  /** True when the live LSDB reports this IS-IS link as one-way. */
  isisOneWay?: boolean
  /** True when a monitored-to-monitored LLDP physical link on this edge is not mutually confirmed. */
  lldpUnconfirmed?: boolean
}

export interface LogicalGraph {
  nodes: LogicalNode[]
  edges: LogicalEdge[]
}

export interface GraphInput {
  devices: GraphDevice[]
  links: TopologyCable[]
  circuits: TopologyCable[]
  circuitSites: Record<string, [string, string]>
  lldp: Record<string, Record<string, LldpNeighbor[]>>
  topology?: CollectorTopology
}

// ─────────────────────────────────────────────────────────────────────────────
// Site Fabric Index (IP-redacted inverted overlay/underlay index for 2D diagram)
// ─────────────────────────────────────────────────────────────────────────────

export interface SiteFabricIndexEsiMember {
  device: string
  interface: string | null
  operState: string | null
  designatedForwarder: boolean | null
}

export interface SiteFabricIndexEsi {
  esi: string
  members: SiteFabricIndexEsiMember[]
  downCount: number
}

export interface SiteFabricIndexVni {
  vni: number
  type: 'l2' | 'l3'
  vlan: string | null
  vrf: string | null
  devices: string[]
  downDevices: string[]
}

export interface SiteFabricIndexVrf {
  name: string
  l3Vni: number | null
  devices: string[]
  bgpDownDevices: string[]
}

export interface SiteFabricIndexDevice {
  bgp?: {
    established: number
    total: number
    down: number
    evpnEstablished: number
    evpnTotal: number
    prefixesReceived?: number | null
    stale: boolean
  }
  evpn?: {
    eviCount: number
    l2VniCount: number
    l3VniCount: number
    esiCount: number
    esiDownCount: number
    stale: boolean
  }
  vxlan?: {
    interface: string | null
    operState: string | null
    l2VniCount: number
    l3VniCount: number
    vniDownCount: number
    remoteVtepCount: number
    stale: boolean
  }
  ospf?: {
    up: number
    total: number
    down: number
    stale: boolean
  }
}

export interface SiteFabricIndex {
  site: string
  updatedAt: string
  vrfs: SiteFabricIndexVrf[]
  vnis: SiteFabricIndexVni[]
  esis: SiteFabricIndexEsi[]
  devices: Record<string, SiteFabricIndexDevice>
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure functions
// ─────────────────────────────────────────────────────────────────────────────

/** Strip Junos unit suffix (e.g. `.0`, `.100`) from interface name. */
export function baseInterface(name: string): string {
  return name.replace(/\.\d+$/, '')
}

// IPv4 anywhere (unanchored word-bounded)
const IPV4_RE = /\b\d{1,3}(\.\d{1,3}){3}\b/

// IPv6: colon-separated hex (with :: compression), MAC: colon, dash, or dotted-quad-of-hex
const IPV6_OR_MAC_RE =
  // IPv6: contains :: or has multiple colon-separated hex groups
  /::[\da-f]*|[\da-f]+:[\da-f]*:[\da-f:]*|[\da-f]{2}(-[\da-f]{2}){5}|[\da-f]{2}(:[\da-f]{2}){5}|[\da-f]{4}(\.[\da-f]{4}){2}/i

/**
 * Return the name unchanged if it's safe to expose, or null if it contains
 * an IP address (v4 or v6) or MAC address pattern.
 */
export function safeName(v: string | null): string | null {
  if (v === null) return null
  if (IPV4_RE.test(v)) return null
  if (IPV6_OR_MAC_RE.test(v)) return null
  return v
}

// Role name -> tier. First match wins; the ORDER is the layout contract
// (pinned by logical.test.ts). Real role names are composites such as
// 'switch_border_leaf', 'router_oob', 'firewall_oob'.
const TIER_RULES: [RegExp, Exclude<Tier, 'remote'>][] = [
  [/firewall/i, 'leaf'], // every firewall is drawn in its own rack column
  // ponytail: border leafs share the core row; give them a row of their own if
  // a site ever holds both border leafs and local core routers
  [/border/i, 'core'], // must precede leaf/switch
  [/spine/i, 'spine'],
  [/leaf|access|oob|switch|(^|[^a-z])tor([^a-z]|$)/i, 'leaf'], // must precede router
  [/core|router|edge/i, 'core'],
]

/**
 * Classify a device role into a tier for logical graph layout.
 * First TIER_RULES match wins, then hasIgp implies core, else end.
 */
export function classifyTier(roleName: string, hasIgp: boolean): Exclude<Tier, 'remote'> {
  for (const [re, tier] of TIER_RULES) if (re.test(roleName)) return tier
  return hasIgp ? 'core' : 'end'
}

// ─────────────────────────────────────────────────────────────────────────────
// resolvePlacement: saved rules over built-in table
// ─────────────────────────────────────────────────────────────────────────────

import type { LogicalRulesInput } from './logicalrules'

export interface Placement {
  /** Row id, 'rack' (glyph in its rack column) or 'count' (rack chip). */
  to: string
  /** row 'spine' -> 'spine'; any other row -> 'core'; 'rack' -> 'leaf'; 'count' -> 'end'. */
  tier: Exclude<Tier, 'remote'>
  /** true iff a saved rule decided the placement. */
  saved: boolean
}

/**
 * Resolve a role's placement from saved rules over the built-in table.
 * A saved rule wins if it names an existing row, 'rack' or 'count'.
 * Otherwise the built-in table decides.
 *
 * Invariant: resolvePlacement(r, igp, null).tier === classifyTier(r, igp)
 */
export function resolvePlacement(
  roleName: string,
  hasIgp: boolean,
  rules: LogicalRulesInput | null
): Placement {
  // Check for a saved rule (Object.hasOwn guards against prototype keys like 'constructor')
  if (rules && Object.hasOwn(rules.roles, roleName)) {
    const target = rules.roles[roleName]!

    if (target === 'rack') return { to: 'rack', tier: 'leaf', saved: true }
    if (target === 'count') return { to: 'count', tier: 'end', saved: true }

    // Rule names a row: check it exists in this document
    if (rules.rows.some(r => r.id === target)) {
      return { to: target, tier: target === 'spine' ? 'spine' : 'core', saved: true }
    }
    // Rule names a removed row: fall through to the built-in table
  }

  // Built-in table decides
  const tier = classifyTier(roleName, hasIgp)
  if (tier === 'leaf') return { to: 'rack', tier, saved: false }
  if (tier === 'end') return { to: 'count', tier, saved: false }
  // core or spine: placement equals the tier's row id
  return { to: tier, tier, saved: false }
}

/**
 * Derive interface-to-interface links from SoT cables, collapsing panel-routed paths.
 * Direct cables keep their original id. Panel-routed paths use the cable attached to
 * the lexicographically smaller endpoint (by deviceName then portName), making the id
 * deterministic and stable across input orderings.
 *
 * ponytail: O(n) scan per traced port in buildCablePath; index by port past ~10k cables
 */
export function sotLinks(cables: TraceCable[]): TopologyCable[] {
  const pairs = extractFrontRearPairs(cables)
  const links: TopologyCable[] = []
  const seen = new Set<string>()

  for (const cable of cables) {
    for (const end of [cable.a, cable.b]) {
      if (!end?.deviceName || !isInterfaceEnd(end)) continue

      const key = `${end.deviceName}\0${end.name}`
      if (seen.has(key)) continue

      const path = buildCablePath(cables, pairs, end.deviceName, end.name)
      if (!path?.complete) continue

      const firstHop = path.hops[0]
      const lastHop = path.hops[path.hops.length - 1]
      if (!firstHop || !lastHop) continue

      // Mark both ends as seen to avoid duplicates
      seen.add(`${firstHop.deviceName}\0${firstHop.portName}`)
      seen.add(`${lastHop.deviceName}\0${lastHop.portName}`)

      // Normalize: a < b lexicographically for deterministic id across input orderings
      const firstKey = `${firstHop.deviceName}\0${firstHop.portName}`
      const lastKey = `${lastHop.deviceName}\0${lastHop.portName}`
      const firstIsA = firstKey <= lastKey
      const aHop = firstIsA ? firstHop : lastHop
      const bHop = firstIsA ? lastHop : firstHop
      // id: cable attached to the canonical 'a' endpoint
      const id = firstIsA ? path.cableIds[0] : path.cableIds[path.cableIds.length - 1]
      if (!id) continue

      links.push({
        id,
        a: { deviceName: aHop.deviceName, name: aHop.portName },
        b: { deviceName: bHop.deviceName, name: bHop.portName },
      })
    }
  }

  return links
}

/**
 * Build a TopologyCable member from a resolved LLDP/collector observation.
 * id format: `lldp:<device>:<iface>`
 */
export function factCable(o: {
  device: string
  iface: string
  remote: string
  remoteIface: string
}): TopologyCable {
  return {
    id: `lldp:${o.device}:${o.iface}`,
    a: { deviceName: o.device, name: o.iface },
    b: { deviceName: o.remote, name: o.remoteIface },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// buildLogicalGraph implementation
// ─────────────────────────────────────────────────────────────────────────────

import { shortName } from './devices'
import { canonicalPortName } from './lldpcables'
import { naturalCompare } from './layout'

export { canonicalPortName }

/** Port table key: device|canonicalPortName(iface). */
function portKey(device: string, iface: string): string {
  return `${device}|${canonicalPortName(iface)}`
}

/** Edge id: `${a}~${b}` where a < b lexicographically. */
function edgeId(a: string, b: string): string {
  return a < b ? `${a}~${b}` : `${b}~${a}`
}

interface PortOwner {
  edgeKey: string
  member: TopologyCable
}

interface EdgeBuilder {
  a: string
  b: string
  layers: Map<LogicalLayer, { up: number; total: number; down: number; stale: number; labels: Set<string> }>
  members: TopologyCable[]
  memberIds: Set<string>
  isisMetric?: { a: number | null; b: number | null }
  isisUpSince?: string
  isisOneWay?: boolean
  lldpUnconfirmed?: boolean
}

export interface DeviceNameIndex {
  exactMap: Map<string, string>
  globalShort: Map<string, string | null>
  siteShort: Map<string, Map<string, string | null>>
  sitesByLengthDesc: string[]
}

function recordUnique(map: Map<string, string | null>, key: string, value: string): void {
  const prev = map.get(key)
  if (prev === undefined) map.set(key, value)
  else if (prev !== value) map.set(key, null)
}

function findSuffixMatch(host: string, map: ReadonlyMap<string, string | null>): string | null {
  let bestKeyLen = -1
  let best: string | null = null
  for (const [key, name] of map) {
    if (name === null) continue
    if (key.length > bestKeyLen && host.endsWith(`-${key}`)) {
      bestKeyLen = key.length
      best = name
    }
  }
  return best
}

/**
 * Index SoT devices by exact name, unique short name, and per-site short name so
 * both server-side scoping and logical-graph resolution apply the exact same rules.
 */
export function buildDeviceNameIndex(
  entries: Iterable<readonly [name: string, siteName: string]>,
): DeviceNameIndex {
  const exactMap = new Map<string, string>()
  const globalShort = new Map<string, string | null>()
  const siteShort = new Map<string, Map<string, string | null>>()

  for (const [name, siteName] of entries) {
    exactMap.set(name.toLowerCase(), name)
    const s = shortName(name)
    recordUnique(globalShort, s, name)
    const siteKey = siteName.toLowerCase()
    let sMap = siteShort.get(siteKey)
    if (!sMap) {
      sMap = new Map()
      siteShort.set(siteKey, sMap)
    }
    recordUnique(sMap, s, name)
  }

  const sitesByLengthDesc = [...siteShort.keys()].sort((a, b) => b.length - a.length || a.localeCompare(b))
  return { exactMap, globalShort, siteShort, sitesByLengthDesc }
}

/**
 * Resolve an observed hostname (LLDP system_name / FQDN / `<site>-<pod>-<name>`) to an
 * exact SoT device name, or null when unmatched or ambiguous:
 * 1. Exact case-insensitive match
 * 2. Short-name match within `localSite` (when unique), else globally (when unique)
 * 3. Site-prefixed suffix match `<siteName>-...-<device>` matched strictly inside `<siteName>`
 * 4. Same-site unprefixed suffix fallback (only when `localSite !== null` and the hostname
 *    does not carry another known site's prefix)
 */
export function resolveDeviceName(
  hostname: string,
  index: DeviceNameIndex,
  localSite: string | null,
): string | null {
  const lower = hostname.toLowerCase()
  const exact = index.exactMap.get(lower)
  if (exact) return exact

  const host = shortName(hostname)
  if (localSite !== null) {
    const localHit = index.siteShort.get(localSite.toLowerCase())?.get(host)
    if (localHit) return localHit
  }
  const globalHit = index.globalShort.get(host)
  if (globalHit) return globalHit

  const localLower = localSite?.toLowerCase() ?? null
  for (const siteLower of index.sitesByLengthDesc) {
    if (!host.startsWith(`${siteLower}-`)) continue
    const hit = findSuffixMatch(host, index.siteShort.get(siteLower)!)
    if (hit) return hit
    // Hostname explicitly carries another known site's prefix: never match a local device.
    if (localLower === null || siteLower !== localLower) return null
  }

  if (localLower !== null) {
    const localMap = index.siteShort.get(localLower)
    if (localMap) {
      const hit = findSuffixMatch(host, localMap)
      if (hit) return hit
    }
  }

  return null
}

interface NameResolver {
  index: DeviceNameIndex
  site: string | null
  allDevices: Map<string, GraphDevice>
}

/** Build name resolution maps for a given site. */
function buildResolver(devices: GraphDevice[], site: string | null): NameResolver {
  const allDevices = new Map<string, GraphDevice>()
  for (const d of devices) {
    allDevices.set(d.name, d)
  }
  const index = buildDeviceNameIndex(devices.map((d) => [d.name, d.siteName] as const))
  return { index, site, allDevices }
}

/**
 * Resolve a hostname to an exact SoT device name, or an ext: id.
 */
function resolveName(
  hostname: string | null,
  localDevice: string,
  resolver: NameResolver,
): string {
  if (!hostname || hostname.trim() === '') {
    return `ext:${localDevice}:${baseInterface('')}`
  }

  const matched = resolveDeviceName(hostname, resolver.index, resolver.site)
  if (matched) return matched

  // No hit: ext:<full lowercased name>
  return `ext:${hostname.toLowerCase()}`
}

/** Resolve name for port context (includes port in ext: id when hostname is empty). */
function resolveNameWithPort(
  hostname: string | null,
  localDevice: string,
  localPort: string,
  resolver: NameResolver,
): string {
  if (!hostname || hostname.trim() === '') {
    return `ext:${localDevice}:${localPort}`
  }
  return resolveName(hostname, localDevice, resolver)
}

/** Add or update a layer on an edge builder. */
function addLayer(
  edge: EdgeBuilder,
  layer: LogicalLayer,
  up: boolean,
  label: string,
  down = false,
  stale = false,
): void {
  let state = edge.layers.get(layer)
  if (!state) {
    state = { up: 0, total: 0, down: 0, stale: 0, labels: new Set() }
    edge.layers.set(layer, state)
  }
  state.total++
  if (up) state.up++
  if (down) state.down++
  else if (stale) state.stale++
  if (label) state.labels.add(label)
}

/** Get or create an edge builder. */
function getEdge(edges: Map<string, EdgeBuilder>, a: string, b: string): EdgeBuilder {
  const key = edgeId(a, b)
  let edge = edges.get(key)
  if (!edge) {
    edge = {
      a: a < b ? a : b,
      b: a < b ? b : a,
      layers: new Map(),
      members: [],
      memberIds: new Set(),
    }
    edges.set(key, edge)
  }
  return edge
}

/** Add a member to an edge if not already present. */
function addMember(edge: EdgeBuilder, member: TopologyCable): void {
  if (!edge.memberIds.has(member.id)) {
    edge.members.push(member)
    edge.memberIds.add(member.id)
  }
}

/**
 * Build a logical graph from SoT links, circuits, LLDP and collector facts.
 * Pure and deterministic: same input produces byte-for-byte identical output.
 *
 * When rules are passed, placement is resolved from saved rules over the built-in table.
 * Local core/spine-tier nodes gain a `row` field for the layout.
 * A role with a SAVED 'count' rule keeps its link-less local devices as end nodes.
 */
export function buildLogicalGraph(
  input: GraphInput,
  site: string | null,
  rules: LogicalRulesInput | null = null
): LogicalGraph {
  const { devices, links, circuits, circuitSites, lldp, topology } = input
  const resolver = buildResolver(devices, site)

  // Port table: portKey -> PortOwner
  const portOwners = new Map<string, PortOwner>()
  // Edge builders keyed by edgeId
  const edges = new Map<string, EdgeBuilder>()
  // Track which nodes have edges
  const nodesWithEdges = new Set<string>()
  // Track which nodes have IGP layers
  const nodesWithIgp = new Set<string>()
  // Track circuit far ends (site: nodes)
  const circuitFarEnds = new Set<string>()

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 1: Process SoT links (claim both port keys)
  // ─────────────────────────────────────────────────────────────────────────
  for (const link of links) {
    if (!link.a?.deviceName || !link.b?.deviceName) continue

    const aKey = portKey(link.a.deviceName, link.a.name)
    const bKey = portKey(link.b.deviceName, link.b.name)
    const ek = edgeId(link.a.deviceName, link.b.deviceName)

    const edge = getEdge(edges, link.a.deviceName, link.b.deviceName)
    addMember(edge, link)

    const owner: PortOwner = { edgeKey: ek, member: link }
    portOwners.set(aKey, owner)
    portOwners.set(bKey, owner)

    nodesWithEdges.add(link.a.deviceName)
    nodesWithEdges.add(link.b.deviceName)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 2: Process circuits (member id is cid, far end -> site:<peer>)
  // ─────────────────────────────────────────────────────────────────────────
  for (const ckt of circuits) {
    if (!ckt.a?.deviceName) continue

    const localDevice = ckt.a.deviceName
    const localPort = ckt.a.name
    const aKey = portKey(localDevice, localPort)

    // Determine far end
    let remoteId: string
    if (ckt.b?.deviceName) {
      remoteId = ckt.b.deviceName
    } else {
      // Unknown far end: use circuitSites to find peer site
      const sitePair = circuitSites[ckt.id]
      if (sitePair) {
        const [siteA, siteZ] = sitePair
        // Use the local device's actual site, not the filter site
        const localDeviceSite = resolver.allDevices.get(localDevice)?.siteName
        const peerSite = siteA === localDeviceSite ? siteZ : siteA
        remoteId = `site:${peerSite}`
        circuitFarEnds.add(remoteId)
      } else {
        continue // Can't determine far end
      }
    }

    const ek = edgeId(localDevice, remoteId)
    const edge = getEdge(edges, localDevice, remoteId)
    addMember(edge, ckt)

    const owner: PortOwner = { edgeKey: ek, member: ckt }
    portOwners.set(aKey, owner)
    if (ckt.b?.deviceName) {
      const bKey = portKey(ckt.b.deviceName, ckt.b.name)
      portOwners.set(bKey, owner)
    }

    nodesWithEdges.add(localDevice)
    nodesWithEdges.add(remoteId)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 3: Process observations (collector physical facts, then NAPALM LLDP)
  // Sort facts for determinism
  // ─────────────────────────────────────────────────────────────────────────
  const physicalFacts = (topology?.facts ?? [])
    .filter(f => f.layer === 'physical' && f.iface !== null)
    .sort((a, b) => naturalCompare(a.device, b.device) || naturalCompare(a.iface ?? '', b.iface ?? ''))

  for (const fact of physicalFacts) {
    const edge = processObservation(
      fact.device,
      fact.iface!,
      fact.remote,
      fact.remoteIface,
      resolver,
      portOwners,
      edges,
      nodesWithEdges,
    )
    // Add physical layer for collector physical facts
    if (edge) {
      addLayer(edge, 'physical', fact.up, fact.label)
      if (fact.unconfirmed) edge.lldpUnconfirmed = true
    }
  }

  // Process NAPALM LLDP (sorted for determinism)
  const lldpDevices = Object.keys(lldp).sort(naturalCompare)
  for (const deviceName of lldpDevices) {
    const byIface = lldp[deviceName]!
    const ifaces = Object.keys(byIface).sort(naturalCompare)
    for (const ifaceName of ifaces) {
      const neighbors = byIface[ifaceName]!
      for (const neighbor of neighbors) {
        processObservation(
          deviceName,
          ifaceName,
          neighbor.hostname,
          neighbor.port,
          resolver,
          portOwners,
          edges,
          nodesWithEdges,
        )
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 4: Process IGP facts (isis, ospf)
  // ─────────────────────────────────────────────────────────────────────────
  const igpFacts = (topology?.facts ?? [])
    .filter(f => (f.layer === 'isis' || f.layer === 'ospf') && f.iface !== null)
    .sort((a, b) => naturalCompare(a.device, b.device) || naturalCompare(a.iface ?? '', b.iface ?? ''))

  for (const fact of igpFacts) {
    const aKey = portKey(fact.device, fact.iface!)
    const owner = portOwners.get(aKey)

    // When remote is null, use the port member's edge if it exists
    if (fact.remote === null) {
      if (owner) {
        const edge = edges.get(owner.edgeKey)!
        addLayer(edge, fact.layer, fact.up, fact.label, Boolean(fact.down), Boolean(fact.stale))
        nodesWithIgp.add(fact.device)
        const [ownerA, ownerB] = owner.edgeKey.split('~')
        const otherNode = ownerA === fact.device ? ownerB : ownerA
        if (otherNode) nodesWithIgp.add(otherNode)
      }
      // No port owner: drop the fact
      continue
    }

    const resolvedRemote = resolveName(fact.remote, fact.device, resolver)
    if (resolvedRemote.startsWith('ext:')) {
      // Unresolved remote: drop the fact
      continue
    }

    // Determine edge: use port's member edge if remote matches, else create new edge
    let edge: EdgeBuilder
    if (owner) {
      const ownerEdgeKey = owner.edgeKey
      const [ownerA, ownerB] = ownerEdgeKey.split('~')
      if (ownerA === resolvedRemote || ownerB === resolvedRemote) {
        // IGP fact goes to same edge as port's member
        edge = edges.get(ownerEdgeKey)!
      } else {
        // IGP remote differs from port's member; own edge
        edge = getEdge(edges, fact.device, resolvedRemote)
        // Add igp: member only if edge has no physical member yet
        if (edge.members.length === 0) {
          const igpMember: TopologyCable = {
            id: `igp:${fact.device}:${fact.iface}`,
            a: { deviceName: fact.device, name: fact.iface! },
            b: { deviceName: resolvedRemote, name: fact.remoteIface ?? '' },
          }
          addMember(edge, igpMember)
        }
      }
    } else {
      // No port owner: check if edge to resolvedRemote already has physical members
      edge = getEdge(edges, fact.device, resolvedRemote)
      if (edge.members.length === 0) {
        const igpMember: TopologyCable = {
          id: `igp:${fact.device}:${fact.iface}`,
          a: { deviceName: fact.device, name: fact.iface! },
          b: { deviceName: resolvedRemote, name: fact.remoteIface ?? '' },
        }
        addMember(edge, igpMember)
      }
    }

    addLayer(edge, fact.layer, fact.up, fact.label, Boolean(fact.down), Boolean(fact.stale))
    if (fact.layer === 'isis') {
      if (typeof fact.metric === 'number') {
        const m = (edge.isisMetric ??= { a: null, b: null })
        if (fact.device === edge.a) m.a = fact.metric
        else if (fact.device === edge.b) m.b = fact.metric
      }
      if (fact.up && fact.upSince) {
        const ms = Date.parse(fact.upSince)
        if (Number.isFinite(ms)) {
          const prevMs = edge.isisUpSince ? Date.parse(edge.isisUpSince) : -Infinity
          if (ms > prevMs) edge.isisUpSince = fact.upSince
        }
      }
      if (fact.oneWay) edge.isisOneWay = true
    }
    nodesWithEdges.add(fact.device)
    nodesWithEdges.add(resolvedRemote)
    nodesWithIgp.add(fact.device)
    nodesWithIgp.add(resolvedRemote)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 5: Process pair facts (sr, later bgp)
  // ─────────────────────────────────────────────────────────────────────────
  const pairFacts = (topology?.facts ?? [])
    .filter(f => f.iface === null)
    .sort((a, b) => naturalCompare(a.device, b.device) || naturalCompare(a.remote ?? '', b.remote ?? ''))

  for (const fact of pairFacts) {
    if (!fact.remote) continue
    const resolvedRemote = resolveName(fact.remote, fact.device, resolver)
    if (resolvedRemote.startsWith('ext:')) continue

    const edge = getEdge(edges, fact.device, resolvedRemote)
    addLayer(edge, fact.layer, fact.up, fact.label, Boolean(fact.down), Boolean(fact.stale))
    nodesWithEdges.add(fact.device)
    nodesWithEdges.add(resolvedRemote)
    if (fact.layer === 'isis' || fact.layer === 'ospf') {
      nodesWithIgp.add(fact.device)
      nodesWithIgp.add(resolvedRemote)
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 6: Build nodes
  // ─────────────────────────────────────────────────────────────────────────
  const nodeSids = topology?.nodeSids ?? {}
  const nodeMap = new Map<string, LogicalNode>()
  const activeEdgeNodes = new Set<string>()
  for (const edge of edges.values()) {
    if (edge.members.length === 0 && edge.layers.size === 0) continue
    activeEdgeNodes.add(edge.a)
    activeEdgeNodes.add(edge.b)
  }

  // Add all devices that have edges or are core/spine/leaf
  for (const d of devices) {
    const hasEdge = nodesWithEdges.has(d.name)
    const place = resolvePlacement(d.roleName, nodesWithIgp.has(d.name), rules)
    const tier = place.tier

    // In backbone mode (site === null), only include devices with inter-site edges
    if (site === null) {
      // Check if device has an inter-site edge
      let hasInterSite = false
      for (const edge of edges.values()) {
        if (edge.members.length === 0 && edge.layers.size === 0) continue
        if (edge.a === d.name || edge.b === d.name) {
          const otherNode = edge.a === d.name ? edge.b : edge.a
          const otherDevice = resolver.allDevices.get(otherNode)
          if (!otherDevice || otherDevice.siteName !== d.siteName) {
            hasInterSite = true
            break
          }
        }
      }
      if (!hasInterSite) continue
    } else {
      // Site mode: unracked site devices only appear when they carry a live/documented link
      // so legacy unlinked NetBox entries do not clutter the diagram.
      if (d.unracked && !hasEdge) continue
      // Include if has edge or is infrastructure tier.
      // A role with a SAVED 'count' rule keeps its link-less local devices as end nodes.
      if (!hasEdge && tier === 'end' && !place.saved) continue
      // Filter to site
      if (d.siteName !== site) {
        // Out-of-scope device: only include if it has edge
        if (!hasEdge) continue
      }
    }

    const sid = nodeSids[d.name] ?? null
    const nodeTier = d.siteName !== site ? 'remote' : tier

    const node: LogicalNode = {
      id: d.name,
      name: d.name,
      tier: nodeTier,
      siteName: d.siteName,
      device: d,
      sid,
    }
    // Set row for LOCAL core/spine-tier device nodes (placement.to is a row id)
    if (d.siteName === site && (tier === 'core' || tier === 'spine')) {
      node.row = place.to
    }
    nodeMap.set(d.name, node)
  }

  // Add ext: and site: nodes
  for (const nodeId of nodesWithEdges) {
    if (nodeMap.has(nodeId)) continue

    if (nodeId.startsWith('site:')) {
      if (!activeEdgeNodes.has(nodeId)) continue
      const siteName = nodeId.slice(5)
      nodeMap.set(nodeId, {
        id: nodeId,
        name: siteName,
        tier: 'remote',
        siteName,
        device: null,
        sid: null,
      })
    } else if (nodeId.startsWith('ext:')) {
      const name = nodeId.slice(4)
      nodeMap.set(nodeId, {
        id: nodeId,
        name,
        tier: 'end',
        siteName: null,
        device: null,
        sid: null,
      })
    } else {
      // Known device from another site
      const d = resolver.allDevices.get(nodeId)
      if (d) {
        // In backbone mode (site === null), only include devices with inter-site edges
        if (site === null) {
          let hasInterSite = false
          for (const edge of edges.values()) {
            if (edge.members.length === 0 && edge.layers.size === 0) continue
            if (edge.a === nodeId || edge.b === nodeId) {
              const otherNode = edge.a === nodeId ? edge.b : edge.a
              const otherDevice = resolver.allDevices.get(otherNode)
              if (!otherDevice || otherDevice.siteName !== d.siteName) {
                hasInterSite = true
                break
              }
            }
          }
          if (!hasInterSite) continue
        }
        const hasIgp = nodesWithIgp.has(nodeId)
        const isCircuitEnd = circuitFarEnds.has(nodeId)
        // Out-of-scope: remote if known device elsewhere, circuit far end, or has IGP
        const tier: Tier = d.siteName !== site || hasIgp || isCircuitEnd ? 'remote' : 'end'
        nodeMap.set(nodeId, {
          id: nodeId,
          name: d.name,
          tier,
          siteName: d.siteName,
          device: d,
          sid: nodeSids[nodeId] ?? null,
        })
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 7: Build final graph (sorted for determinism)
  // Filter out empty edges (from observed-replaces-documented)
  // ─────────────────────────────────────────────────────────────────────────
  const nodes = [...nodeMap.values()].sort((a, b) => naturalCompare(a.id, b.id))

  const finalEdges: LogicalEdge[] = [...edges.values()]
    .filter(eb => eb.members.length > 0 || eb.layers.size > 0) // Keep edges with members or layers
    .map(eb => {
      const layers: Partial<Record<LogicalLayer, LayerState>> = {}
      for (const [layer, state] of eb.layers) {
        layers[layer] = {
          up: state.up,
          total: state.total,
          label: [...state.labels].sort().join(', '),
          ...(state.down > 0 ? { down: state.down } : {}),
          ...(state.stale > 0 ? { stale: state.stale } : {}),
        }
      }
      return {
        id: edgeId(eb.a, eb.b),
        a: eb.a,
        b: eb.b,
        layers,
        members: eb.members.sort((a, b) => naturalCompare(a.id, b.id)),
        ...(eb.isisMetric && { isisMetric: eb.isisMetric }),
        ...(eb.isisUpSince && { isisUpSince: eb.isisUpSince }),
        ...(eb.isisOneWay && { isisOneWay: true }),
        ...(eb.lldpUnconfirmed && { lldpUnconfirmed: true }),
      }
    })
    .sort((a, b) => naturalCompare(a.id, b.id))

  return { nodes, edges: finalEdges }
}

/**
 * Process a single observation (LLDP or collector physical fact).
 * Returns the edge created/updated, or null if the observation was dropped.
 *
 * Key rules from the design:
 * - Several neighbours on one port give one edge each (only when existing member goes elsewhere)
 * - Owning member joins same device pair → reuse, no new member
 * - Observed beats documented when both remotes are known devices and disagree
 * - Observed remote unresolved + member has known far device → member kept
 */
function processObservation(
  device: string,
  iface: string,
  remoteHostname: string | null,
  remotePort: string | null,
  resolver: NameResolver,
  portOwners: Map<string, PortOwner>,
  edges: Map<string, EdgeBuilder>,
  nodesWithEdges: Set<string>,
): EdgeBuilder | null {
  const resolvedRemote = resolveNameWithPort(remoteHostname, device, iface, resolver)
  const aKey = portKey(device, iface)
  const bKey = remotePort && !resolvedRemote.startsWith('ext:')
    ? portKey(resolvedRemote, remotePort)
    : null

  const existingA = portOwners.get(aKey)
  const existingB = bKey ? portOwners.get(bKey) : null

  // Check if port is already owned
  if (existingA || existingB) {
    const owner = existingA ?? existingB!
    const ownerIsA = Boolean(existingA)
    const ownerEdgeKey = owner.edgeKey
    const [ownerA, ownerB] = ownerEdgeKey.split('~')
    const ownerDevice = ownerIsA ? device : resolvedRemote
    const peerDevice = ownerIsA ? resolvedRemote : device
    const peerPort = ownerIsA ? (remotePort ?? '') : iface
    const memberRemote = ownerA === ownerDevice ? ownerB : ownerA

    // Same pair: reuse existing member, no new member added
    if (memberRemote === peerDevice) {
      const edge = edges.get(ownerEdgeKey)!
      return edge
    }

    // Single-ended NetBox circuit placeholder (`site:<peerSite>`) completed by live LLDP
    // to a known device at that exact far-end site: promote the NetBox circuit CID onto
    // the resolved device pair so it keeps live bandwidth, health, and KMZ fiber routing.
    const peerSite = memberRemote?.startsWith('site:') ? memberRemote.slice(5) : null
    const peerDev = !peerDevice.startsWith('ext:') ? resolver.allDevices.get(peerDevice) : undefined
    if (peerSite !== null && peerDev && peerDev.siteName === peerSite) {
      const oldEdge = edges.get(ownerEdgeKey)
      if (oldEdge) {
        const oldMemberIdx = oldEdge.members.findIndex(m => m.id === owner.member.id)
        if (oldMemberIdx >= 0) {
          oldEdge.members.splice(oldMemberIdx, 1)
          oldEdge.memberIds.delete(owner.member.id)
        }
      }
      const newEdge = getEdge(edges, device, resolvedRemote)
      const completedCircuit: TopologyCable = {
        id: owner.member.id,
        a: owner.member.a ?? { deviceName: ownerDevice, name: ownerIsA ? iface : (remotePort ?? '') },
        b: { deviceName: peerDevice, name: peerPort },
      }
      addMember(newEdge, completedCircuit)

      // If the far port also held a single-ended site: placeholder pointing back at owner's site,
      // move it onto the same resolved edge so no orphan site: placeholder remains.
      const ownerDev = resolver.allDevices.get(ownerDevice)
      if (ownerIsA && existingB && existingB !== existingA && ownerDev) {
        const [bA, bB] = existingB.edgeKey.split('~')
        const bRemote = bA === resolvedRemote ? bB : bA
        if (bRemote === `site:${ownerDev.siteName}`) {
          const bOldEdge = edges.get(existingB.edgeKey)
          if (bOldEdge) {
            const idx = bOldEdge.members.findIndex(m => m.id === existingB.member.id)
            if (idx >= 0) {
              bOldEdge.members.splice(idx, 1)
              bOldEdge.memberIds.delete(existingB.member.id)
            }
          }
          addMember(newEdge, {
            id: existingB.member.id,
            a: existingB.member.a ?? { deviceName: resolvedRemote, name: remotePort ?? '' },
            b: { deviceName: device, name: iface },
          })
        }
      }

      const newOwner: PortOwner = { edgeKey: edgeId(device, resolvedRemote), member: completedCircuit }
      portOwners.set(aKey, newOwner)
      if (bKey) portOwners.set(bKey, newOwner)

      nodesWithEdges.add(device)
      nodesWithEdges.add(resolvedRemote)
      return newEdge
    }

    // Different remote: check if we should replace or add
    // A member going to site: (circuit) or known device is considered "known"
    const memberRemoteIsKnown = memberRemote?.startsWith('site:') || resolver.allDevices.has(memberRemote ?? '')
    const observedRemoteIsKnown = !peerDevice.startsWith('ext:') && resolver.allDevices.has(peerDevice)

    if (memberRemoteIsKnown && observedRemoteIsKnown) {
      // Both known and different: observed wins, remove documented
      const edge = edges.get(ownerEdgeKey)
      if (edge) {
        const oldMemberIdx = edge.members.findIndex(m => m.id === owner.member.id)
        if (oldMemberIdx >= 0) {
          edge.members.splice(oldMemberIdx, 1)
          edge.memberIds.delete(owner.member.id)
        }
      }
      // Create new edge and member for the observed remote
      const newEdge = getEdge(edges, device, resolvedRemote)
      const newMember = factCable({
        device,
        iface,
        remote: resolvedRemote,
        remoteIface: remotePort ?? '',
      })
      addMember(newEdge, newMember)

      // Update port owners
      const newOwner: PortOwner = { edgeKey: edgeId(device, resolvedRemote), member: newMember }
      portOwners.set(aKey, newOwner)
      if (bKey) portOwners.set(bKey, newOwner)

      nodesWithEdges.add(device)
      nodesWithEdges.add(resolvedRemote)
      return newEdge
    } else if (!observedRemoteIsKnown && memberRemoteIsKnown) {
      // Observed unresolved, member has known device: keep documented
      const edge = edges.get(ownerEdgeKey)!
      return edge
    } else {
      // Multiple neighbors on one port to unknown remotes: each gets own edge
      // (but don't replace the port owner)
      const newEdge = getEdge(edges, device, resolvedRemote)
      const newMember = factCable({
        device,
        iface,
        remote: resolvedRemote,
        remoteIface: remotePort ?? '',
      })
      addMember(newEdge, newMember)
      nodesWithEdges.add(device)
      nodesWithEdges.add(resolvedRemote)
      return newEdge
    }
  }

  // No key owned: new factCable claims both keys
  const newEdge = getEdge(edges, device, resolvedRemote)
  const newMember = factCable({
    device,
    iface,
    remote: resolvedRemote,
    remoteIface: remotePort ?? '',
  })
  addMember(newEdge, newMember)

  const newOwner: PortOwner = { edgeKey: edgeId(device, resolvedRemote), member: newMember }
  portOwners.set(aKey, newOwner)
  if (bKey) portOwners.set(bKey, newOwner)

  nodesWithEdges.add(device)
  nodesWithEdges.add(resolvedRemote)

  return newEdge
}
