/**
 * Pure Web-Mercator (EPSG:3857) curved-arc geometry and regional router-pod layout
 * for the world map's Logical mode. Zero Leaflet/DOM imports — runs directly in Vitest node env.
 */
import { splitAtAntimeridian, wrapLng, type LogicalGraph, type LogicalNode } from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { splitArc } from './arcHalves'
import { MARKER_RADIUS } from './arcLabels'
import type { ArcLine, LatLng } from './arcLines'

export const LOGICAL_POD_MIN_ZOOM = 7
export const LOGICAL_ROUTER_LABEL_MIN_ZOOM = 8
/** Site dots whose centres are closer than this (screen px) share one click target and a pick-a-site list. */
export const SITE_STACK_PX = 6

const MAX_MERCATOR_LAT = 85.05112878
const DEG = Math.PI / 180
const RAD = 180 / Math.PI
const TWO_PI = Math.PI * 2
const DEFAULT_BEZIER_SEGMENTS = 28
const COLOCATED_DEG_EPS = 1e-4
const MERGE_CLUSTER_PX = 24

export interface ScreenPt {
  x: number
  y: number
}

export interface RouterPodNode {
  id: string
  siteName: string
  shortName: string
  roleName: string
  isCore: boolean
  sid: number | null
  adjacencyCount: number
  downCount: number
  at: LatLng
  /** Placement angle (radians, screen coords) on the pod ring for outward label alignment. */
  angleRad: number
}

export interface SitePod {
  key: string
  primarySite: string
  sites: string[]
  label: string
  role: Site['role']
  center: LatLng
  radiusPx: number
  routers: RouterPodNode[]
}

export interface RouterPodsResult {
  pods: SitePod[]
  routerAnchors: Map<string, LatLng>
  podSiteNames: Set<string>
  multiRouterSiteNames: Set<string>
  clearanceCircles: { at: LatLng; r: number }[]
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

export function worldSizePx(zoom: number): number {
  return 256 * 2 ** zoom
}

/** Project WGS84 `[lat, lng]` into Web-Mercator world pixels at `zoom` (independent of pan). */
export function projectMercatorPx(ll: LatLng, zoom: number): ScreenPt {
  const worldPx = worldSizePx(zoom)
  const lat = clamp(ll[0], -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT) * DEG
  const sinLat = Math.sin(lat)
  const x = ((ll[1] + 180) / 360) * worldPx
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldPx
  return { x, y }
}

/** Unproject Web-Mercator world pixels at `zoom` back to unwrapped `[lat, rawLng]`. */
export function unprojectMercatorRawPx(pt: ScreenPt, zoom: number): LatLng {
  const worldPx = worldSizePx(zoom)
  const rawLng = (pt.x / worldPx) * 360 - 180
  const n = Math.PI - (2 * Math.PI * pt.y) / worldPx
  const lat = Math.atan(Math.sinh(n)) * RAD
  return [lat, rawLng]
}

/** Unproject Web-Mercator world pixels at `zoom` back to normalized WGS84 `[lat, lng]` (`lng ∈ [-180, 180)`). */
export function unprojectMercatorPx(pt: ScreenPt, zoom: number): LatLng {
  const [lat, rawLng] = unprojectMercatorRawPx(pt, zoom)
  return [lat, wrapLng(rawLng)]
}

/** Shortest-path x unwrap of `target` relative to `refX` across the antimeridian. */
export function unwrapPtX(target: ScreenPt, refX: number, worldPx: number): ScreenPt {
  let x = target.x
  const half = worldPx / 2
  if (x - refX > half) x -= worldPx
  else if (x - refX < -half) x += worldPx
  return { x, y: target.y }
}

/** Order-independent canonical key for a site-to-site corridor. */
export function corridorKey(siteA: string, siteZ: string): string {
  return siteA <= siteZ ? `${siteA}|${siteZ}` : `${siteZ}|${siteA}`
}

/** Strip a leading `<siteName>[-_.]` prefix for compact pod router labels at regional zoom. */
export function shortRouterSuffix(hostname: string, siteName: string | null): string {
  if (!siteName) return hostname
  const lowerHost = hostname.toLowerCase()
  const lowerSite = siteName.toLowerCase()
  if (lowerHost.startsWith(lowerSite) && hostname.length > lowerSite.length + 1) {
    const sep = hostname[lowerSite.length]
    if (sep === '-' || sep === '_' || sep === '.') {
      return hostname.slice(lowerSite.length + 1)
    }
  }
  return hostname
}

/**
 * Compute quadratic-Bézier sagitta (signed midpoint displacement perpendicular to `a → b` in screen px).
 * Fans parallel corridors symmetrically; bends single links away from collinear intermediate hubs.
 */
export function computeLogicalSagitta(input: {
  slot: number
  count: number
  chordPx: number
  a: ScreenPt
  b: ScreenPt
  obstacles: readonly ScreenPt[]
  expandedEndpoints: boolean
}): number {
  const { slot, count, chordPx, a, b, obstacles, expandedEndpoints } = input
  if (!Number.isFinite(chordPx) || chordPx < 1e-3) return 0

  if (count > 1) {
    const baseMax = expandedEndpoints ? 11 : 15
    const maxBow = Math.min(chordPx * 0.26, 68)
    const maxSlot = (count - 1) / 2
    const step = Math.min(Math.max(7, Math.min(chordPx * 0.14, baseMax)), maxBow / Math.max(0.5, maxSlot))
    return clamp(slot * step, -maxBow, maxBow)
  }

  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-6) return 0
  const len = Math.sqrt(lenSq)
  const nx = -dy / len
  const ny = dx / len

  let bestAbsPerp = Infinity
  let bestSide = 0
  for (const o of obstacles) {
    const ox = o.x - a.x
    const oy = o.y - a.y
    const t = (ox * dx + oy * dy) / lenSq
    if (t <= 0.12 || t >= 0.88) continue
    const signedPerp = ox * nx + oy * ny
    const absPerp = Math.abs(signedPerp)
    if (absPerp < 22 && absPerp < bestAbsPerp) {
      bestAbsPerp = absPerp
      bestSide = signedPerp >= 0 ? 1 : -1
    }
  }

  if (bestSide !== 0) {
    return -bestSide * Math.min(chordPx * 0.18, 18)
  }
  return chordPx > 260 ? 6 : 0
}

/**
 * Sample a quadratic Bézier from `a` to `b` whose midpoint (t = 0.5) is displaced by `sagittaPx`
 * along the unit normal `(-dy, dx) / chord`. Zero-length chords yield finite endpoints without NaN.
 */
export function sampleQuadBezierPx(
  a: ScreenPt,
  b: ScreenPt,
  sagittaPx: number,
  segments = DEFAULT_BEZIER_SEGMENTS,
): ScreenPt[] {
  const n = Math.max(2, Math.floor(segments))
  const dx = b.x - a.x
  const dy = b.y - a.y
  const chord = Math.hypot(dx, dy)
  const pts: ScreenPt[] = []

  if (chord < 1e-6 || Math.abs(sagittaPx) < 1e-9) {
    for (let i = 0; i <= n; i++) {
      const t = i / n
      pts.push({ x: a.x + dx * t, y: a.y + dy * t })
    }
    return pts
  }

  const nx = -dy / chord
  const ny = dx / chord
  const cx = (a.x + b.x) / 2 + nx * (2 * sagittaPx)
  const cy = (a.y + b.y) / 2 + ny * (2 * sagittaPx)

  for (let i = 0; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    pts.push({
      x: u * u * a.x + 2 * u * t * cx + t * t * b.x,
      y: u * u * a.y + 2 * u * t * cy + t * t * b.y,
    })
  }
  return pts
}

function isCoreRouter(id: string, roleName: string): boolean {
  return /core|spine/i.test(roleName) || /(^|[-_])core/i.test(id)
}

function defaultSiteCircles(sites: readonly Site[]): { at: LatLng; r: number }[] {
  const circles: { at: LatLng; r: number }[] = []
  for (const s of sites) {
    if (s.latitude !== null && s.longitude !== null) {
      circles.push({ at: [s.latitude, s.longitude], r: MARKER_RADIUS })
    }
  }
  return circles
}

/**
 * Group multi-router hubs (including co-located metro sites) and place bearing-ordered
 * router satellite anchors around each pod at `zoom >= LOGICAL_POD_MIN_ZOOM`.
 */
export function placeRouterPods(
  graph: LogicalGraph | null,
  sites: readonly Site[],
  lines: readonly ArcLine[],
  zoom: number,
): RouterPodsResult {
  const fallbackCircles = defaultSiteCircles(sites)
  if (!graph || lines.length === 0) {
    return {
      pods: [],
      routerAnchors: new Map(),
      podSiteNames: new Set(),
      multiRouterSiteNames: new Set(),
      clearanceCircles: fallbackCircles,
    }
  }

  const siteByName = new Map<string, Site>()
  for (const s of sites) {
    if (s.latitude !== null && s.longitude !== null) siteByName.set(s.name, s)
  }

  const nodeById = new Map<string, LogicalNode>()
  for (const n of graph.nodes) nodeById.set(n.id, n)

  // Track participating routers, their adjacency/down counts, and peer sites for bearing order.
  const routerStats = new Map<string, { node: LogicalNode; site: Site; adjacencyCount: number; downCount: number; peerSites: string[] }>()
  const addRouterLink = (nodeId: string, peerSite: string, isDown: boolean) => {
    if (nodeId.startsWith('site:') || nodeId.startsWith('ext:')) return
    const node = nodeById.get(nodeId)
    if (!node?.siteName) return
    const site = siteByName.get(node.siteName)
    if (!site) return
    let entry = routerStats.get(nodeId)
    if (!entry) {
      entry = { node, site, adjacencyCount: 0, downCount: 0, peerSites: [] }
      routerStats.set(nodeId, entry)
    }
    entry.adjacencyCount += 1
    if (isDown) entry.downCount += 1
    entry.peerSites.push(peerSite)
  }

  for (const l of lines) {
    if (!l.edgeNodes) continue
    const [aId, bId] = l.edgeNodes
    const isDown = Boolean(l.igpDown || l.dashed)
    const siteA = nodeById.get(aId)?.siteName ?? l.siteA
    const siteB = nodeById.get(bId)?.siteName ?? l.siteZ
    addRouterLink(aId, siteB, isDown)
    addRouterLink(bId, siteA, isDown)
  }

  // Sites with at least one participating router, sorted deterministically.
  const routersBySite = new Map<string, string[]>()
  for (const [routerId, stat] of routerStats) {
    const list = routersBySite.get(stat.site.name) ?? []
    list.push(routerId)
    routersBySite.set(stat.site.name, list)
  }
  const activeSites = [...routersBySite.keys()]
    .map((name) => siteByName.get(name)!)
    .sort((a, b) => a.name.localeCompare(b.name))

  // Evaluate pixel proximity at >= LOGICAL_POD_MIN_ZOOM so wide-zoom dashed rings accurately
  // match sites that will bloom at z7, while identical-coordinate metro sites always merge.
  const clusterZoom = Math.max(zoom, LOGICAL_POD_MIN_ZOOM)
  const clusterWorldPx = worldSizePx(clusterZoom)
  const sitePx = new Map<string, ScreenPt>()
  for (const s of activeSites) sitePx.set(s.name, projectMercatorPx([s.latitude!, s.longitude!], clusterZoom))

  // Connected components for location clusters.
  const parent = activeSites.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!
      i = parent[i]!
    }
    return i
  }
  const union = (i: number, j: number) => {
    const ri = find(i)
    const rj = find(j)
    if (ri !== rj) parent[rj] = ri
  }

  for (let i = 0; i < activeSites.length; i++) {
    const sa = activeSites[i]!
    const pa = sitePx.get(sa.name)!
    for (let j = i + 1; j < activeSites.length; j++) {
      const sb = activeSites[j]!
      const degDist = Math.hypot(sa.latitude! - sb.latitude!, sa.longitude! - sb.longitude!)
      if (degDist < COLOCATED_DEG_EPS) {
        union(i, j)
        continue
      }
      const pb = unwrapPtX(sitePx.get(sb.name)!, pa.x, clusterWorldPx)
      if (Math.hypot(pb.x - pa.x, pb.y - pa.y) < MERGE_CLUSTER_PX) {
        union(i, j)
      }
    }
  }

  const clusters = new Map<number, Site[]>()
  for (let i = 0; i < activeSites.length; i++) {
    const root = find(i)
    const list = clusters.get(root) ?? []
    list.push(activeSites[i]!)
    clusters.set(root, list)
  }

  const multiRouterSiteNames = new Set<string>()
  const multiClusters: { sites: Site[]; routerIds: string[] }[] = []
  for (const clusterSites of clusters.values()) {
    const routerIds = clusterSites.flatMap((s) => routersBySite.get(s.name) ?? [])
    if (routerIds.length >= 2) {
      for (const s of clusterSites) multiRouterSiteNames.add(s.name)
      multiClusters.push({ sites: clusterSites, routerIds })
    }
  }

  if (zoom < LOGICAL_POD_MIN_ZOOM) {
    return {
      pods: [],
      routerAnchors: new Map(),
      podSiteNames: new Set(),
      multiRouterSiteNames,
      clearanceCircles: fallbackCircles,
    }
  }

  const pods: SitePod[] = []
  const routerAnchors = new Map<string, LatLng>()
  const podSiteNames = new Set<string>()
  const worldPx = worldSizePx(zoom)

  for (const { sites: clusterSites, routerIds } of multiClusters) {
    const sortedSites = [...clusterSites].sort((a, b) => a.name.localeCompare(b.name))
    const primary = [...sortedSites].sort((a, b) => {
      const countDiff = (routersBySite.get(b.name)?.length ?? 0) - (routersBySite.get(a.name)?.length ?? 0)
      return countDiff !== 0 ? countDiff : a.name.localeCompare(b.name)
    })[0]!
    const clusterSiteSet = new Set(sortedSites.map((s) => s.name))
    for (const s of sortedSites) podSiteNames.add(s.name)

    // Cluster geographic centre (unwrapped relative to first site for antimeridian safety).
    const baseLng = sortedSites[0]!.longitude!
    let sumLat = 0
    let sumLng = 0
    for (const s of sortedSites) {
      sumLat += s.latitude!
      let lng = s.longitude!
      if (lng - baseLng > 180) lng -= 360
      else if (lng - baseLng < -180) lng += 360
      sumLng += lng
    }
    const center: LatLng = [sumLat / sortedSites.length, wrapLng(sumLng / sortedSites.length)]
    const centerPx = projectMercatorPx(center, zoom)

    // Compute mean screen bearing toward remote peers for each router.
    const withBearing = routerIds.map((id) => {
      const stat = routerStats.get(id)!
      let vx = 0
      let vy = 0
      for (const peerName of stat.peerSites) {
        if (clusterSiteSet.has(peerName)) continue
        const peerSite = siteByName.get(peerName)
        if (!peerSite) continue
        const peerPx = unwrapPtX(projectMercatorPx([peerSite.latitude!, peerSite.longitude!], zoom), centerPx.x, worldPx)
        const dx = peerPx.x - centerPx.x
        const dy = peerPx.y - centerPx.y
        const d = Math.hypot(dx, dy)
        if (d > 1e-6) {
          vx += dx / d
          vy += dy / d
        }
      }
      const bearing = Math.hypot(vx, vy) > 1e-6 ? Math.atan2(vy, vx) : null
      return { id, stat, bearing }
    })

    withBearing.sort((a, b) => {
      if (a.bearing !== null && b.bearing !== null) {
        return a.bearing - b.bearing || a.id.localeCompare(b.id)
      }
      if (a.bearing !== null) return -1
      if (b.bearing !== null) return 1
      return a.id.localeCompare(b.id)
    })

    const count = withBearing.length
    const ringR = Math.min(36, Math.max(15, 11 + count * 2.0))
    const radiusPx = ringR + 8

    // Pick circular-mean rotation minimizing total angular offset to remote neighbors.
    let rotX = 0
    let rotY = 0
    let firstBearing: number | null = null
    for (let i = 0; i < count; i++) {
      const b = withBearing[i]!.bearing
      if (b === null) continue
      if (firstBearing === null) firstBearing = b
      const delta = b - (i * TWO_PI) / count
      rotX += Math.cos(delta)
      rotY += Math.sin(delta)
    }
    const baseAngle =
      Math.hypot(rotX, rotY) > 1e-6
        ? Math.atan2(rotY, rotX)
        : (firstBearing ?? -Math.PI / 4)

    const routers: RouterPodNode[] = withBearing.map(({ id, stat }, i) => {
      const theta = baseAngle + (i * TWO_PI) / count
      const pt: ScreenPt = {
        x: centerPx.x + Math.cos(theta) * ringR,
        y: centerPx.y + Math.sin(theta) * ringR,
      }
      const at = unprojectMercatorPx(pt, zoom)
      routerAnchors.set(id, at)
      const roleName = stat.node.device?.roleName ?? 'router'
      return {
        id,
        siteName: stat.site.name,
        shortName: shortRouterSuffix(id, stat.site.name),
        roleName,
        isCore: isCoreRouter(id, roleName),
        sid: stat.node.sid,
        adjacencyCount: stat.adjacencyCount,
        downCount: stat.downCount,
        at,
        angleRad: theta,
      }
    })

    pods.push({
      key: sortedSites.map((s) => s.name).join('+'),
      primarySite: primary.name,
      sites: sortedSites.map((s) => s.name),
      label: sortedSites.map((s) => s.name).join(' / '),
      role: primary.role,
      center,
      radiusPx,
      routers,
    })
  }

  // Router-less sites whose dot sits under a halo join that pod, so their name stays clickable on its tag.
  for (const s of sites) {
    if (s.latitude === null || s.longitude === null) continue
    if (podSiteNames.has(s.name) || routersBySite.has(s.name)) continue
    const px = projectMercatorPx([s.latitude, s.longitude], zoom)
    const pod = pods.find((p) => {
      const c = projectMercatorPx(p.center, zoom)
      const q = unwrapPtX(px, c.x, worldPx)
      return Math.hypot(q.x - c.x, q.y - c.y) < p.radiusPx
    })
    if (!pod) continue
    pod.sites = [...pod.sites, s.name].sort((a, b) => a.localeCompare(b))
    pod.label = pod.sites.join(' / ')
    podSiteNames.add(s.name)
  }

  const clearanceCircles: { at: LatLng; r: number }[] = []
  for (const pod of pods) {
    clearanceCircles.push({ at: pod.center, r: pod.radiusPx + 4 })
  }
  for (const s of sites) {
    if (s.latitude === null || s.longitude === null) continue
    if (podSiteNames.has(s.name)) continue
    clearanceCircles.push({ at: [s.latitude, s.longitude], r: MARKER_RADIUS })
  }

  return {
    pods,
    routerAnchors,
    podSiteNames,
    multiRouterSiteNames,
    clearanceCircles,
  }
}

/** Geocoded sites grouped by dot overlap at `zoom` (connected components, centre distance < px). Order: input order. */
export function stackSites(sites: readonly Site[], zoom: number, px = SITE_STACK_PX): Site[][] {
  const worldPx = worldSizePx(zoom)
  const pts = sites.map((s) => projectMercatorPx([s.latitude!, s.longitude!], zoom))
  const parent = sites.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!
      i = parent[i]!
    }
    return i
  }
  for (let i = 0; i < sites.length; i++) {
    for (let j = i + 1; j < sites.length; j++) {
      const pb = unwrapPtX(pts[j]!, pts[i]!.x, worldPx)
      if (Math.hypot(pb.x - pts[i]!.x, pb.y - pts[i]!.y) < px) {
        const ri = find(i)
        const rj = find(j)
        if (ri !== rj) parent[rj] = ri
      }
    }
  }
  const groups = new Map<number, Site[]>()
  sites.forEach((s, i) => {
    const root = find(i)
    const list = groups.get(root) ?? []
    list.push(s)
    groups.set(root, list)
  })
  return [...groups.values()]
}

/**
 * Re-project logical map lines into screen-pixel-consistent quadratic Bézier curves at `zoom`.
 * Fans parallel corridors, avoids collinear intermediate sites, unwraps shortest antimeridian spans,
 * and re-anchors router endpoints to expanded pod coordinates when `routerAnchors` are supplied.
 */
export function curveLogicalLines(
  lines: readonly ArcLine[],
  sites: readonly Site[],
  zoom: number,
  opts?: {
    routerAnchors?: ReadonlyMap<string, LatLng>
    expandedEndpoints?: boolean
    segments?: number
  },
): ArcLine[] {
  if (lines.length === 0) return []

  const routerAnchors = opts?.routerAnchors
  const expandedEndpoints = opts?.expandedEndpoints ?? false
  const segments = opts?.segments ?? DEFAULT_BEZIER_SEGMENTS
  const worldPx = worldSizePx(zoom)

  const siteCenter = new Map<string, LatLng>()
  const geocodedObstacles: { name: string; pt: ScreenPt }[] = []
  for (const s of sites) {
    if (s.latitude === null || s.longitude === null) continue
    const ll: LatLng = [s.latitude, s.longitude]
    siteCenter.set(s.name, ll)
    geocodedObstacles.push({ name: s.name, pt: projectMercatorPx(ll, zoom) })
  }

  // Group lines by canonical site corridor and sort deterministically by key within each corridor.
  const corridors = new Map<string, ArcLine[]>()
  for (const l of lines) {
    const ck = corridorKey(l.siteA, l.siteZ)
    const group = corridors.get(ck) ?? []
    group.push(l)
    corridors.set(ck, group)
  }
  const slotByKey = new Map<string, { slot: number; count: number }>()
  for (const group of corridors.values()) {
    const sorted = [...group].sort((a, b) => a.key.localeCompare(b.key))
    const count = sorted.length
    for (let i = 0; i < count; i++) {
      slotByKey.set(sorted[i]!.key, { slot: i - (count - 1) / 2, count })
    }
  }

  return lines.map((l) => {
    const llA = (l.edgeNodes && routerAnchors?.get(l.edgeNodes[0])) ?? siteCenter.get(l.siteA) ?? l.positions[0]!
    const llB = (l.edgeNodes && routerAnchors?.get(l.edgeNodes[1])) ?? siteCenter.get(l.siteZ) ?? l.positions.at(-1)!

    const pa = projectMercatorPx(llA, zoom)
    const pb = unwrapPtX(projectMercatorPx(llB, zoom), pa.x, worldPx)
    const chordPx = Math.hypot(pb.x - pa.x, pb.y - pa.y)
    const { slot, count } = slotByKey.get(l.key) ?? { slot: 0, count: 1 }

    // Evaluate sagitta in the corridor's canonical orientation so opposite-direction links
    // in the same corridor fan symmetrically and single links bend away from obstacles consistently.
    const canonicalA = l.siteA <= l.siteZ
    const canA = canonicalA ? pa : pb
    const canB = canonicalA ? pb : pa
    const midX = (canA.x + canB.x) / 2
    const obstacles: ScreenPt[] = []
    if (count === 1 && chordPx >= 1e-3) {
      for (const o of geocodedObstacles) {
        if (o.name === l.siteA || o.name === l.siteZ) continue
        obstacles.push(unwrapPtX(o.pt, midX, worldPx))
      }
    }

    const canonicalSagitta = computeLogicalSagitta({
      slot,
      count,
      chordPx,
      a: canA,
      b: canB,
      obstacles,
      expandedEndpoints,
    })
    const sagitta = canonicalA ? canonicalSagitta : -canonicalSagitta

    const sampledPx = sampleQuadBezierPx(pa, pb, sagitta, segments)
    const unwrappedPositions = sampledPx.map((pt) => unprojectMercatorRawPx(pt, zoom))
    const rawHalves = splitArc(unwrappedPositions)
    const wrappedPositions = unwrappedPositions.map(([lat, lng]): LatLng => [lat, wrapLng(lng)])
    const wrappedHalves = splitArc(wrappedPositions)

    return {
      ...l,
      positions: wrappedPositions,
      halves: wrappedHalves,
      paths: {
        whole: splitAtAntimeridian(unwrappedPositions),
        a: splitAtAntimeridian(rawHalves.a),
        z: splitAtAntimeridian(rawHalves.z),
      },
    }
  })
}
