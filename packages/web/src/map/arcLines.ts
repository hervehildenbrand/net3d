/**
 * Pure arc line builders for the map.
 * No leaflet/DOM imports — vitest env is node.
 */
import {
  commitRateToSpeedBucket,
  greatCircleLatLngs,
  isExpectedAsymmetricIsisPair,
  isLayerDown,
  isLayerStaleOnly,
  speedBucketToWidth,
  splitAtAntimeridian,
  wrapLng,
  type CircuitGroup,
  type CircuitRoutes,
  type LogicalEdge,
  type LogicalGraph,
  type LogicalLayer,
  type RouteSources,
  type SiteCircuit,
  type TopologyCable,
} from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { isEdgeHidden, visibleLayers, LAYER_NAMES } from '../lib/logicalView'
import { splitArc } from './arcHalves'
import { haversineKm, measureSource, orientSource, splitRoute, type Coverage } from './routeCoverage'

export type LatLng = [number, number]

export interface ArcLine {
  key: string
  siteA: string
  siteZ: string
  title: string
  positions: LatLng[]
  halves: ReturnType<typeof splitArc<LatLng>>
  paths: { whole: LatLng[][]; a: LatLng[][]; z: LatLng[][] }
  weight: number
  opacity: number
  circuits: SiteCircuit[]
  cids: string[]
  dashed: boolean
  stale: boolean
  rows: string[]
  /** Router + interface at both ends of each member link, oriented siteA → siteZ (null = unknown). */
  ends: LinkEnd[]
  /** IS-IS metric advertised from each end (`a` leaves siteA); null without a live LSDB or with IS-IS hidden. */
  metric: { a: number | null; z: number | null } | null
  /** Latest IS-IS adjacency `up_since` timestamp on this link (when IS-IS is visible). */
  isisUpSince?: string | null
  /** True when both ends advertise IS-IS metrics and they differ. */
  isisAsymmetric?: boolean
  /** True when the live LSDB reports this IS-IS link as one-way. */
  isisOneWay?: boolean
  /** True when a visible IS-IS or OSPF layer has a confirmed down adjacency (including DOWN + STALE) or one-way IS-IS. */
  igpDown?: boolean
  /** True when a visible IS-IS or OSPF layer is stale-while-UP with no confirmed down adjacency. */
  igpStale?: boolean
  /** Logical layers carrying this link (used to auto-unhide layers when zooming from MapAlarmsPanel). */
  layersPresent?: LogicalLayer[]
  /** True when a monitored-to-monitored LLDP link is not mutually confirmed. */
  lldpUnconfirmed?: boolean
  /** SR-MPLS adjacency-SID label when SR is visible. */
  srLabel?: string | null
  /** Graph node IDs `[edge.a, edge.b]` for router/site edges; omitted on orphan/circuit-only lines. */
  edgeNodes?: readonly [string, string]
  /** True when the line follows a real KMZ fiber path: never offset or curved. */
  routed?: boolean
  /** Source ranges index the oriented positions, before any display simplification. */
  coverage?: Coverage
}

export interface LogicalLinesOptions {
  /** When false, ignore KMZ fiber routes and emit one logical line per router edge or orphan site pair. */
  useRoutes?: boolean
  sources?: RouteSources
  routeStatus?: 'pending' | 'error' | 'success'
}

export interface LinkEnd {
  /** Member id: a circuit cid, or `lldp:…` for a link only LLDP sees. */
  id: string
  a: string | null
  z: string | null
}

/** Canonical layer order for tooltip display. */
const LAYER_ORDER: LogicalLayer[] = ['physical', 'isis', 'ospf', 'sr']

/**
 * Compute weight and opacity from commit rate in kbps.
 * Shared by both circuitLines (physical) and logicalLines (backbone).
 */
function arcWeight(maxCommitKbps: number | null): { weight: number; opacity: number } {
  const bucket = commitRateToSpeedBucket(maxCommitKbps)
  // Raise the thinnest links off the floor: 10G circuits at weight 1.5
  // were nearly invisible on the light basemap.
  const weight = Math.max(speedBucketToWidth(bucket), 2)
  const opacity = bucket === '400G' ? 0.9 : bucket === '100G' ? 0.75 : 0.6
  return { weight, opacity }
}

/** Selected links stand out (thicker, opaque); with any selected, every other link fades. */
export function selectionStyle(line: ArcLine, selected: ReadonlySet<string> | null): { weight: number; opacity: number } {
  if (selected === null) return { weight: line.weight, opacity: line.opacity }
  return selected.has(line.key) ? { weight: line.weight + 3, opacity: 1 } : { weight: line.weight, opacity: 0.15 }
}

/**
 * Resolve a selected or focused link key across Physical (`edge#cid`) and Logical (`edge`) modes
 * so inspecting or focusing a link stays active when toggling view mode.
 */
export function resolveSelectedLinkKey(lines: readonly ArcLine[], selectedKey: string | null): string | null {
  if (!selectedKey) return null
  if (lines.some((l) => l.key === selectedKey)) return selectedKey
  const hashIdx = selectedKey.indexOf('#')
  if (hashIdx >= 0) {
    const base = selectedKey.slice(0, hashIdx)
    return lines.some((l) => l.key === base) ? base : null
  }
  const prefix = `${selectedKey}#`
  return lines.find((l) => l.key.startsWith(prefix))?.key ?? null
}

/** Add `key` to a pick-ordered selection, or remove it when already present. */
export function toggleKey(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]
}

/**
 * Resolve every selected key against the current view's lines (see resolveSelectedLinkKey),
 * dropping keys with no line and collapsing keys that land on the same line, in pick order.
 */
export function resolveSelectedLinkKeys(lines: readonly ArcLine[], keys: readonly string[]): string[] {
  const out = new Set<string>()
  for (const k of keys) {
    const r = resolveSelectedLinkKey(lines, k)
    if (r) out.add(r)
  }
  return [...out]
}

const NO_LINES: readonly ArcLine[] = []

/** Lines (from the full set) touching a node the draw graph trimmed away; [] when nothing was trimmed. */
export function trimmedLines(all: readonly ArcLine[], drawGraph: LogicalGraph | null, fullGraph: LogicalGraph | null): readonly ArcLine[] {
  if (!drawGraph || !fullGraph || drawGraph === fullGraph) return NO_LINES
  const drawn = new Set(drawGraph.nodes.map((n) => n.id))
  const gone = new Set(fullGraph.nodes.filter((n) => !drawn.has(n.id)).map((n) => n.id))
  return all.filter((l) => l.edgeNodes?.some((id) => gone.has(id)))
}

/** Selected lines in pick order: drawn lines first, then any key only the full set holds (a link the view hides). */
export function resolveSelectedLines(drawn: readonly ArcLine[], all: readonly ArcLine[], keys: readonly string[]): ArcLine[] {
  const out = new Map<string, ArcLine>()
  for (const k of keys) {
    for (const set of [drawn, all]) {
      const r = resolveSelectedLinkKey(set, k)
      const line = r ? set.find((l) => l.key === r) : undefined
      if (line) {
        if (!out.has(line.key)) out.set(line.key, line)
        break
      }
    }
  }
  return [...out.values()]
}

/**
 * Wrap an arc's positions and paths through splitAtAntimeridian.
 * Returns a new ArcLine with normalised positions and split paths.
 */
function wrapLine(line: ArcLine): ArcLine {
  const wrapPositions = (pts: LatLng[]): LatLng[] => pts.map(([lat, lng]) => [lat, wrapLng(lng)])
  const splitPositions = line.routed ? splitRoute : splitAtAntimeridian

  const wrappedPositions = wrapPositions(line.positions)
  const wrappedHalves = splitArc(wrappedPositions)

  return {
    ...line,
    positions: wrappedPositions,
    halves: wrappedHalves,
    paths: {
      whole: splitPositions(line.positions),
      a: splitPositions(line.halves.a),
      z: splitPositions(line.halves.z),
    },
  }
}

type CircuitPath = Pick<ArcLine, 'positions' | 'routed' | 'coverage'>

function visibleRoutes(routes: CircuitRoutes, options: LogicalLinesOptions): CircuitRoutes {
  if (options.useRoutes === false || options.routeStatus === 'pending' || options.routeStatus === 'error') return {}
  return routes
}

/** Orient both the traffic direction and inferred ranges from the very same endpoint. */
function routedPath(route: LatLng[], from: LatLng, cid: string, sources?: RouteSources): CircuitPath {
  const d2 = (p: LatLng) => (p[0] - from[0]) ** 2 + wrapLng(p[1] - from[1]) ** 2
  const reversed = d2(route[0]!) > d2(route.at(-1)!)
  const positions = reversed ? [...route].reverse() : route
  const source = sources && Object.hasOwn(sources, cid) ? sources[cid] : undefined
  const coverage: Coverage = source ? measureSource(positions, orientSource(source, reversed)) : { kind: 'unknown' }
  return { positions, routed: true, coverage }
}

function arcPath(a: LatLng, z: LatLng, options: LogicalLinesOptions): CircuitPath {
  const positions = greatCircleLatLngs(a[0], a[1], z[0], z[1], 48) as LatLng[]
  if (options.useRoutes === false) return { positions }
  if (options.routeStatus !== 'success') return { positions, coverage: { kind: options.routeStatus ?? 'pending' } }
  const directKm = a.every(Number.isFinite) && z.every(Number.isFinite) ? haversineKm(a, z) : undefined
  return { positions, coverage: { kind: 'fallback', directKm } }
}

/** One physical-map line along `positions` (kept unwrapped, as on main, so arcs draw as great circles). */
function physicalLine(
  g: CircuitGroup,
  key: string,
  path: CircuitPath,
  circuits: SiteCircuit[],
  title: string,
  maxCommitKbps: number | null,
): ArcLine {
  const { positions } = path
  const { weight, opacity } = arcWeight(maxCommitKbps)
  const halves = splitArc(positions)
  return {
    key,
    siteA: g.siteA,
    siteZ: g.siteZ,
    ...path,
    halves,
    paths: path.routed
      ? { whole: splitRoute(positions), a: splitRoute(halves.a), z: splitRoute(halves.z) }
      : { whole: [positions], a: [halves.a], z: [halves.z] },
    weight,
    opacity,
    title,
    circuits,
    cids: circuits.map((c) => c.cid),
    dashed: false,
    stale: false,
    rows: [],
    ends: [],
    metric: null,
    layersPresent: ['physical'],
  }
}

/**
 * Build physical map arcs from circuit groups.
 * A circuit with a real fiber path in `routes` gets its own line along it; the pair's
 * other circuits share one great-circle arc (every pair, when there are no routes).
 */
export function circuitLines(
  sites: Site[], groups: CircuitGroup[], routes: CircuitRoutes = {}, options: LogicalLinesOptions = {},
): ArcLine[] {
  const byName = new Map(sites.map((s) => [s.name, s]))
  const effectiveRoutes = visibleRoutes(routes, options)

  return groups.flatMap((g) => {
    const a = byName.get(g.siteA)
    const z = byName.get(g.siteZ)
    if (!a || !z || a.latitude === null || z.latitude === null) return []
    const pa: LatLng = [a.latitude, a.longitude!]
    const pz: LatLng = [z.latitude, z.longitude!]

    const all = g.circuits ?? []
    const routed = all.filter((c) => Object.hasOwn(effectiveRoutes, c.cid))
    const lines = routed.map((c) =>
      physicalLine(
        g,
        `${g.siteA}|${g.siteZ}#${c.cid}`,
        routedPath(effectiveRoutes[c.cid]!, pa, c.cid, options.sources),
        [c],
        `${g.siteA} ↔ ${g.siteZ} — ${c.cid}`,
        c.commitRate,
      ),
    )

    const rest = routed.length ? all.filter((c) => !Object.hasOwn(effectiveRoutes, c.cid)) : all
    if (routed.length && !rest.length) return lines
    const count = routed.length ? rest.length : g.count
    const maxCommit = routed.length
      ? rest.reduce((max, c) => Math.max(max, c.commitRate ?? 0), 0) || null
      : (g.maxCommitRate ?? null)
    const arc = arcPath(pa, pz, options)
    lines.push(
      physicalLine(g, `${g.siteA}|${g.siteZ}`, arc, rest, `${g.siteA} ↔ ${g.siteZ} — ${count} circuit${count > 1 ? 's' : ''}`, maxCommit),
    )
    return lines
  })
}

/**
 * Compute orphan groups: circuits not covered by any router edge.
 */
function orphanGroups(groups: CircuitGroup[], covered: Set<string>): CircuitGroup[] {
  return groups
    .map((g) => {
      const uncoveredCircuits = (g.circuits ?? []).filter((c) => !covered.has(c.cid))
      if (uncoveredCircuits.length === 0) return null
      return {
        ...g,
        count: uncoveredCircuits.length,
        circuits: uncoveredCircuits,
        circuitIds: uncoveredCircuits.map((c) => c.id),
        maxCommitRate: uncoveredCircuits.reduce((max, c) => Math.max(max, c.commitRate ?? 0), 0) || null,
      }
    })
    .filter((g): g is CircuitGroup => g !== null)
}

/** Unique known ports on each side of a line, for the end labels of a clicked link. */
export function endLabelLines(line: ArcLine): { a: string[]; z: string[] } {
  const known = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => x !== null))]
  return { a: known(line.ends.map((e) => e.a)), z: known(line.ends.map((e) => e.z)) }
}

const portName = (p: TopologyCable['a']): string | null =>
  p?.deviceName ? `${p.deviceName} ${p.name}`.trim() : null

/**
 * A member's two ports as seen from siteA → siteZ, or null when neither router's site is known
 * (a `site:` peer can't tell: the graph picks it as siteA when the router's site is unknown).
 */
function linkEnd(m: TopologyCable, siteOf: ReadonlyMap<string, string>, siteA: string, siteZ: string): LinkEnd | null {
  const a = portName(m.a)
  const z = portName(m.b)
  const aSite = siteOf.get(m.a?.deviceName ?? '')
  const bSite = siteOf.get(m.b?.deviceName ?? '')
  if (aSite === siteA || bSite === siteZ) return { id: m.id, a, z }
  if (aSite === siteZ || bSite === siteA) return { id: m.id, a: z, z: a }
  return null
}

/**
 * Arc endpoints for the logical map: every router and `site:` node sits at its geocoded site's
 * centre (the map shows sites, not devices). `ext:` nodes and ungeocoded sites get no anchor.
 */
export function nodeAnchors(graph: LogicalGraph | null, sites: Site[]): Map<string, LatLng> {
  const centre = new Map<string, LatLng>()
  for (const s of sites) if (s.latitude !== null && s.longitude !== null) centre.set(s.name, [s.latitude, s.longitude])
  const anchors = new Map<string, LatLng>()
  for (const [name, at] of centre) anchors.set(`site:${name}`, at)
  for (const n of graph?.nodes ?? []) {
    const at = n.device && n.siteName && !n.id.startsWith('ext:') ? centre.get(n.siteName) : undefined
    if (at) anchors.set(n.id, at)
  }
  return anchors
}

/**
 * The world map's links, from the backbone graph: one line per router edge (its routed circuits
 * each follow their real fiber path), plus site arcs or routes for circuits no drawn edge carries.
 * Without a graph this is exactly `circuitLines`.
 */
export function logicalLines(
  graph: LogicalGraph | null,
  anchors: Map<string, LatLng>,
  sites: Site[],
  groups: CircuitGroup[],
  hidden: ReadonlySet<LogicalLayer | 'end'>,
  routes: CircuitRoutes = {},
  options: LogicalLinesOptions = {},
): ArcLine[] {
  if (!graph) return hidden.has('physical') ? [] : circuitLines(sites, groups, routes, options)
  const effectiveRoutes = visibleRoutes(routes, options)

  const byCid = new Map<string, SiteCircuit>()
  for (const g of groups) for (const c of g.circuits ?? []) byCid.set(c.cid, c)

  const tierOf = new Map<string, string>()
  const siteOf = new Map<string, string>()
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))
  for (const n of graph.nodes) {
    tierOf.set(n.id, n.tier)
    if (n.siteName) siteOf.set(n.id, n.siteName)
  }

  const lines: ArcLine[] = []
  const covered = new Set<string>()
  const physicalHidden = hidden.has('physical')
  // every member's ports, unanchored edges included: their circuits fall back to site arcs
  const memberOf = new Map<string, TopologyCable>()
  for (const edge of graph.edges) for (const m of edge.members) if (!memberOf.has(m.id)) memberOf.set(m.id, m)

  for (const edge of graph.edges) {
    const pa = anchors.get(edge.a)
    const pz = anchors.get(edge.b)
    const sa = siteOf.get(edge.a)
    const sz = siteOf.get(edge.b)
    // unanchored edges and same-site edges leave their circuits to the site-arc fallback
    if (!pa || !pz) continue
    if (sa && sa === sz) continue
    for (const m of edge.members) covered.add(m.id)
    if (isEdgeHidden(edge, tierOf, hidden)) continue

    const visible = visibleLayers(edge, hidden)
    // Dashed: any VISIBLE IS-IS, OSPF or SR layer has up < total
    const dashed = (['isis', 'ospf', 'sr'] as const).some((l) => {
      const state = edge.layers[l]
      return !!state && !hidden.has(l) && state.up < state.total
    })
    const metric = edge.isisMetric && visible.includes('isis') ? { a: edge.isisMetric.a, z: edge.isisMetric.b } : null
    const nodeA = nodeById.get(edge.a)
    const nodeB = nodeById.get(edge.b)
    const expectedAsymmetric = isExpectedAsymmetricIsisPair(nodeA?.device?.roleName, nodeB?.device?.roleName)
    const isisAsymmetric =
      !expectedAsymmetric && metric !== null && metric.a !== null && metric.z !== null && metric.a !== metric.z
    const isisUpSince = visible.includes('isis') ? (edge.isisUpSince ?? null) : null
    const isisOneWay = visible.includes('isis') && Boolean(edge.isisOneWay)
    const igpDown =
      (['isis', 'ospf'] as const).some((l) => !hidden.has(l) && isLayerDown(edge.layers[l])) || isisOneWay
    const igpStale =
      !igpDown && (['isis', 'ospf'] as const).some((l) => !hidden.has(l) && isLayerStaleOnly(edge.layers[l]))
    const lldpUnconfirmed = visible.includes('physical') && Boolean(edge.lldpUnconfirmed)
    const srLabel = visible.includes('sr') && edge.layers.sr?.label ? edge.layers.sr.label : null
    const metricText = !metric
      ? ''
      : metric.a === metric.z
        ? ` · metric ${metric.a}`
        : ` · metric → ${metric.a ?? '?'} · ← ${metric.z ?? '?'}`
    const rows: string[] = []
    for (const layer of LAYER_ORDER) {
      const state = edge.layers[layer]
      if (!visible.includes(layer) || !state) continue
      rows.push(`${LAYER_NAMES[layer]} ${state.up}/${state.total}${state.label ? ` · ${state.label}` : ''}${layer === 'isis' ? metricText : ''}`)
    }
    const title = `${edge.a.replace(/^site:/, '')} ↔ ${edge.b.replace(/^site:/, '')}`
    const siteA = sa ?? edge.a.replace(/^site:/, '')
    const siteZ = sz ?? edge.b.replace(/^site:/, '')

    const line = (members: LogicalEdge['members'], key: string, path: CircuitPath): ArcLine => {
      const { positions, routed, coverage } = path
      // circuit cids only (igp: members are not circuits); none while physical is hidden
      const cids = physicalHidden ? [] : members.map((m) => m.id).filter((id) => !id.startsWith('igp:'))
      const circuits = cids.map((cid) => byCid.get(cid)).filter((c): c is SiteCircuit => c !== undefined)
      const { weight, opacity } = arcWeight(circuits.reduce((max, c) => Math.max(max, c.commitRate ?? 0), 0) || null)
      const halves = splitArc(positions)
      const layersPresentSet = new Set<LogicalLayer>(Object.keys(edge.layers) as LogicalLayer[])
      if (cids.length > 0 || members.some((m) => !m.id.startsWith('igp:'))) layersPresentSet.add('physical')
      const layersPresent = LAYER_ORDER.filter((l) => layersPresentSet.has(l))
      return wrapLine({
        key,
        siteA,
        siteZ,
        title,
        positions,
        halves,
        paths: { whole: [positions], a: [halves.a], z: [halves.z] },
        weight,
        opacity,
        circuits,
        cids,
        dashed,
        // grey = circuit telemetry stale only; a stale adjacency shows as dashed + 'stale' in its row
        stale: false,
        rows,
        ends: members.flatMap((m) => linkEnd(m, siteOf, siteA, siteZ) ?? []),
        metric,
        layersPresent,
        ...(isisUpSince ? { isisUpSince } : {}),
        ...(isisAsymmetric ? { isisAsymmetric: true } : {}),
        ...(isisOneWay ? { isisOneWay: true } : {}),
        ...(igpDown ? { igpDown: true } : {}),
        ...(igpStale ? { igpStale: true } : {}),
        ...(lldpUnconfirmed ? { lldpUnconfirmed: true } : {}),
        ...(srLabel ? { srLabel } : {}),
        edgeNodes: [edge.a, edge.b],
        ...(routed ? { routed: true } : {}),
        ...(circuits.length && coverage ? { coverage } : {}),
      })
    }

    // each routed circuit follows its fiber path; the edge's other members share the great circle.
    // Skip LLDP-only physical links with no active NetBox circuit and no routing layer (or already
    // represented by a routed circuit on this pair) so observed-only ports don't draw stray arcs.
    const hasRouting = Boolean(edge.layers.isis || edge.layers.ospf || edge.layers.sr)
    const routed = edge.members.filter((m) => Object.hasOwn(effectiveRoutes, m.id))
    for (const m of routed) lines.push(line([m], `${edge.id}#${m.id}`, routedPath(effectiveRoutes[m.id]!, pa, m.id, options.sources)))
    if (routed.length < edge.members.length || !edge.members.length) {
      const rest = edge.members.filter((m) => !Object.hasOwn(effectiveRoutes, m.id))
      const lldpOnly = rest.length > 0 && rest.every((m) => m.id.startsWith('lldp:'))
      if (!lldpOnly || (hasRouting && routed.length === 0)) {
        lines.push(line(rest, edge.id, arcPath(pa, pz, options)))
      }
    }
  }

  if (!physicalHidden) {
    for (const l of circuitLines(sites, orphanGroups(groups, covered), routes, options)) {
      const ends = l.circuits.flatMap((c) => {
        const m = memberOf.get(c.cid)
        return (m && linkEnd(m, siteOf, l.siteA, l.siteZ)) ?? []
      })
      lines.push({ ...l, ends })
    }
  }
  return lines
}
