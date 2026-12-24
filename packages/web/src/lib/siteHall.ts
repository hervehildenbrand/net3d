import {
  bearingToGroundOffset,
  DEFAULT_THRESHOLDS,
  formatKwCompact,
  hasRackPowerSignal,
  naturalCompare,
  routedDcGatewayPath,
  routedSiteTrayPath,
  spaceRadialAngles,
  thresholdsForSpan,
  type Bounds,
  type LayoutRoom,
  type RackHardwareRollup,
  type RackLivePower,
  type RackPlacement,
  type RackThermalSummary,
  type RackTightestTemp,
  type ThermalCorridor,
  type ThermalHotZone,
  type ThermalMetric,
  type ThermalScale,
  type Vec3,
} from '@net3d/shared'
import { theme } from '../theme'
import type { ColorMode, SiteLens, SiteView } from '../store/useAppStore'
import type { CameraPose } from './rackCabinet'
import { utilT } from './liveTelemetry'
import type {
  SiteBgpSummary,
  SiteCorridorSummary,
  SiteDcLinkSummary,
  SiteInternalTrunk,
  SiteRackSummary,
} from './siteTelemetry'
import { formatWatts } from './units'

export type Vec3Tuple = [number, number, number]

export interface RoomFloorPlate {
  id: string
  name: string
  x: number
  z: number
  width: number
  depth: number
  rackCount: number
  labelPos: Vec3Tuple
  color: string
}

export interface RackTopMeter {
  rackId: string
  x: number
  y: number
  z: number
  trackW: number
  trackD: number
  fillW: number
  fillD: number
  fillCenterX: number
  fillCenterZ: number
  depth: number
  color: string
  down: boolean
  erroring: boolean
}

export interface RackFrontStrip {
  rackId: string
  position: Vec3Tuple
  scale: Vec3Tuple
}

export interface SavedRoomRenderable {
  room: LayoutRoom
  color: string
  y: number
  enclosesRacks: boolean
  fillOpacity: number
  selectedOpacity: number
  borderPoints: Vec3Tuple[]
  labelPos: Vec3Tuple
  labelAnchorY: 'top' | 'middle'
  labelFontSize: number
  labelRotationZ: number
}

export interface DcArcSplit {
  originRackId: string | null
  outPoints: Vec3Tuple[]
  inPoints: Vec3Tuple[]
}

export interface DcPortalGeometry {
  dc: SiteDcLinkSummary
  bearingDeg: number
  portalPos: Vec3Tuple
  arcs: DcArcSplit[]
}

export interface BgpPortalGeometry {
  bgp: SiteBgpSummary
  portalPos: Vec3Tuple
  arcs: Vec3Tuple[][]
}

export interface SiteTrayGeometry {
  key: string
  kind: 'corridor' | 'trunk'
  points: Vec3Tuple[]
  midpoint: Vec3Tuple
  rackIds: string[]
  trunk?: SiteInternalTrunk
  corridor?: SiteCorridorSummary
}

const ROOM_PALETTE = ['#0891b2', '#2563eb', '#0d9488', '#7c3aed', '#d97706', '#475569']
const TRAY_CLEARANCE_M = 0.36
const CORRIDOR_CLEARANCE_M = 0.56
const DC_PORTAL_LIFT_M = 1.15

/** Generate subtle architectural floor tile grid segments spanning `bounds` at `y = 0.002`. */
export function buildFloorGridLines(bounds: Bounds, stepM = 2): [Vec3Tuple, Vec3Tuple][] {
  const y = 0.002
  const segs: [Vec3Tuple, Vec3Tuple][] = []
  const startX = Math.ceil(bounds.min.x / stepM) * stepM
  for (let x = startX; x <= bounds.max.x + 1e-4; x += stepM) {
    segs.push([
      [x, y, bounds.min.z],
      [x, y, bounds.max.z],
    ])
  }
  const startZ = Math.ceil(bounds.min.z / stepM) * stepM
  for (let z = startZ; z <= bounds.max.z + 1e-4; z += stepM) {
    segs.push([
      [bounds.min.x, y, z],
      [bounds.max.x, y, z],
    ])
  }
  return segs
}

/**
 * Derive subtle floor zone plates per NetBox `location` when no user-drawn rooms are saved,
 * anchoring each zone's label cleanly at its front aisle edge instead of overlapping racks mid-hall.
 */
export function buildRoomFloorPlates(
  placements: readonly RackPlacement[],
  savedRooms: readonly LayoutRoom[],
): RoomFloorPlate[] {
  if (savedRooms.length > 0 || placements.length === 0) return []

  const groups = new Map<string, RackPlacement[]>()
  for (const p of placements) {
    const loc = p.location ?? 'unassigned'
    const list = groups.get(loc)
    if (list) list.push(p)
    else groups.set(loc, [p])
  }

  const keys = [...groups.keys()].sort(naturalCompare)
  const padX = 0.55
  const padZ = 0.55
  return keys.map((name, idx) => {
    const grp = groups.get(name)!
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (const p of grp) {
      minX = Math.min(minX, p.x - p.width / 2)
      maxX = Math.max(maxX, p.x + p.width / 2)
      minZ = Math.min(minZ, p.z - p.depth / 2)
      maxZ = Math.max(maxZ, p.z + p.depth / 2)
    }
    const cx = (minX + maxX) / 2
    const cz = (minZ + maxZ) / 2
    const width = maxX - minX + padX * 2
    const depth = maxZ - minZ + padZ * 2
    return {
      id: `auto-room:${name}`,
      name,
      x: cx,
      z: cz,
      width,
      depth,
      rackCount: grp.length,
      labelPos: [cx, 0.05, maxZ + padZ + 0.16],
      color: ROOM_PALETTE[idx % ROOM_PALETTE.length]!,
    }
  })
}

const DEFAULT_SAVED_ROOM_COLOR = '#0891b2'

/**
 * Layer saved rooms largest-area-first so outer cage/hall plates always render below
 * nested cold-aisle zones without WebGL Z-fighting, and anchor outer-zone labels
 * outside their front perimeter edge so they never collide with racks or aisle labels.
 */
export function buildSavedRoomRenderables(
  rooms: readonly LayoutRoom[],
  placements: readonly RackPlacement[],
): SavedRoomRenderable[] {
  if (rooms.length === 0) return []
  const ordered = rooms
    .map((room, index) => ({ room, index, area: room.bounds.width * room.bounds.depth }))
    .sort((a, b) => b.area - a.area || a.index - b.index)

  return ordered.map(({ room }, layerIdx) => {
    const { x, z, width, depth } = room.bounds
    const hw = width / 2
    const hd = depth / 2
    const y = 0.008 + layerIdx * 0.004
    const enclosesRacks = placements.some(
      (p) => p.x >= x - hw && p.x <= x + hw && p.z >= z - hd && p.z <= z + hd,
    )
    const borderY = y + 0.002
    const borderPoints: Vec3Tuple[] = [
      [x - hw, borderY, z - hd],
      [x + hw, borderY, z - hd],
      [x + hw, borderY, z + hd],
      [x - hw, borderY, z + hd],
      [x - hw, borderY, z - hd],
    ]
    const labelY = y + 0.014
    return {
      room,
      color: room.color ?? DEFAULT_SAVED_ROOM_COLOR,
      y,
      enclosesRacks,
      fillOpacity: enclosesRacks ? 0.075 : 0.22,
      selectedOpacity: enclosesRacks ? 0.26 : 0.45,
      borderPoints,
      labelPos: enclosesRacks ? [x, labelY, z + hd + 0.24] : [x, labelY, z],
      labelAnchorY: enclosesRacks ? 'top' : 'middle',
      labelFontSize: enclosesRacks
        ? 0.28
        : Math.min(0.26, Math.max(0.14, Math.min(width, depth) * 0.26)),
      labelRotationZ: !enclosesRacks && depth > width * 1.6 ? Math.PI / 2 : 0,
    }
  })
}

/** Unit XZ vector pointing out of a rack's front door for rotationDeg 0/90/180/270. */
export function rackFrontDirection(rotationDeg?: number): { dx: number; dz: number } {
  const norm = (((rotationDeg ?? 0) % 360) + 360) % 360
  if (norm === 90) return { dx: 1, dz: 0 }
  if (norm === 180) return { dx: 0, dz: -1 }
  if (norm === 270) return { dx: -1, dz: 0 }
  return { dx: 0, dz: 1 }
}

/** Subtle flush bezel strip on a rack's true front face so cold-aisle orientation reads clearly. */
export function buildRackFrontStrip(p: RackPlacement): RackFrontStrip {
  const { dx, dz } = rackFrontDirection(p.rotationDeg)
  const stripThick = 0.022
  const stripH = Math.max(0.2, p.height * 0.92)
  if (dx !== 0) {
    return {
      rackId: p.rackId,
      position: [p.x + dx * (p.width / 2 + 0.004), p.height / 2, p.z],
      scale: [stripThick, stripH, p.depth * 0.88],
    }
  }
  return {
    rackId: p.rackId,
    position: [p.x, p.height / 2, p.z + dz * (p.depth / 2 + 0.004)],
    scale: [p.width * 0.88, stripH, stripThick],
  }
}

/** Position a top-rim beacon near a rack's true front or rear edge, respecting rotationDeg. */
export function rackEdgeBeaconPosition(
  p: RackPlacement,
  edge: 'front' | 'rear',
  yOffset: number,
): Vec3Tuple {
  const { dx, dz } = rackFrontDirection(p.rotationDeg)
  const sign = edge === 'front' ? 1 : -1
  const bx = dx !== 0 ? p.x + sign * dx * (p.width / 2 - 0.09) : p.x
  const bz = dz !== 0 ? p.z + sign * dz * (p.depth / 2 - 0.09) : p.z
  return [bx, p.height + yOffset, bz]
}

/** Build a slim top-front emissive live-traffic utilization bar for one rack in the 3D hall. */
export function buildRackTopMeter(
  p: RackPlacement,
  summary: SiteRackSummary | undefined,
): RackTopMeter | null {
  if (!summary || !summary.color) return null
  const down = summary.downCount > 0
  const erroring = !down && summary.errorRate > 0
  const frac = down || erroring
    ? 1
    : summary.stale
      ? 1
      : summary.maxPct !== null
        ? Math.max(0.14, utilT(summary.maxPct))
        : 0.18
  const { dx, dz } = rackFrontDirection(p.rotationDeg)
  const barThickness = 0.09
  const edgeInset = 0.07
  if (dx !== 0) {
    const x = p.x + dx * (p.width / 2 - edgeInset)
    const trackD = p.depth * 0.86
    const fillD = trackD * frac
    const startZ = p.z - trackD / 2
    return {
      rackId: p.rackId,
      x,
      y: p.height + 0.025,
      z: p.z,
      trackW: barThickness,
      trackD,
      fillW: barThickness,
      fillD,
      fillCenterX: x,
      fillCenterZ: startZ + fillD / 2,
      depth: trackD,
      color: summary.color,
      down,
      erroring,
    }
  }
  const z = p.z + dz * (p.depth / 2 - edgeInset)
  const trackW = p.width * 0.86
  const fillW = trackW * frac
  const left = p.x - trackW / 2
  return {
    rackId: p.rackId,
    x: p.x,
    y: p.height + 0.025,
    z,
    trackW,
    trackD: barThickness,
    fillW,
    fillD: barThickness,
    fillCenterX: left + fillW / 2,
    fillCenterZ: z,
    depth: barThickness,
    color: summary.color,
    down,
    erroring,
  }
}

/**
 * Compute perimeter DC gateway portals + smooth curved 3D arcs originating from each link's
 * terminating border rack(s) (falling back to hall roof center when a circuit is unmapped).
 */
export function buildSiteDcPortals(
  dcLinks: readonly SiteDcLinkSummary[],
  placements: readonly RackPlacement[],
  bounds: Bounds,
): DcPortalGeometry[] {
  if (dcLinks.length === 0) return []
  const cx = (bounds.min.x + bounds.max.x) / 2
  const cz = (bounds.min.z + bounds.max.z) / 2
  const sizeX = bounds.max.x - bounds.min.x
  const sizeZ = bounds.max.z - bounds.min.z
  const radius = Math.max(sizeX, sizeZ, 6) * 0.68 + 1.8
  const portalY = bounds.max.y + DC_PORTAL_LIFT_M
  const byRackId = new Map(placements.map((p) => [p.rackId, p]))

  const idealItems = dcLinks.map((dc, i) => ({
    id: dc.key,
    idealDeg: dc.bearingDeg ?? (i / dcLinks.length) * 360,
  }))
  const spaced = spaceRadialAngles(idealItems, 24)

  return dcLinks.map((dc, idx) => {
    const bearingDeg = spaced.get(dc.key) ?? (idx / dcLinks.length) * 360
    const off = bearingToGroundOffset(bearingDeg, radius)
    const portal: Vec3 = { x: cx + off.x, y: portalY, z: cz + off.z }

    const matchedRacks = dc.borderRackIds
      .map((id) => byRackId.get(id))
      .filter((p): p is RackPlacement => Boolean(p))
      .slice(0, 4)

    const origins: { rackId: string | null; pos: Vec3 }[] =
      matchedRacks.length > 0
        ? matchedRacks.map((r) => ({ rackId: r.rackId, pos: { x: r.x, y: r.height, z: r.z } }))
        : [{ rackId: null, pos: { x: cx, y: bounds.max.y, z: cz } }]

    const arcs: DcArcSplit[] = origins.map((o) => {
      const full = routedDcGatewayPath(o.pos, portal, 1.05, 14).map(
        (v) => [v.x, v.y, v.z] as Vec3Tuple,
      )
      const midIdx = Math.floor(full.length / 2)
      return {
        originRackId: o.rackId,
        outPoints: full.slice(0, midIdx + 1),
        inPoints: full.slice(midIdx),
      }
    })

    return {
      dc,
      bearingDeg,
      portalPos: [portal.x, portal.y, portal.z],
      arcs,
    }
  })
}

/**
 * Compute perimeter External BGP gateway portals (Transit / IXP / PNI / Scrubbing) anchored to
 * their edge router racks, placing them inside the widest open angular gaps around existing DC portals.
 */
export function buildSiteBgpPortals(
  bgpLinks: readonly SiteBgpSummary[],
  dcPortalAngles: readonly number[],
  placements: readonly RackPlacement[],
  bounds: Bounds,
): BgpPortalGeometry[] {
  if (bgpLinks.length === 0) return []
  const cx = (bounds.min.x + bounds.max.x) / 2
  const cz = (bounds.min.z + bounds.max.z) / 2
  const sizeX = bounds.max.x - bounds.min.x
  const sizeZ = bounds.max.z - bounds.min.z
  const radius = Math.max(sizeX, sizeZ, 6) * 0.72 + 2.4
  const portalY = bounds.max.y + DC_PORTAL_LIFT_M + 0.75
  const byRackId = new Map(placements.map((p) => [p.rackId, p]))

  // Find the widest open angular wedges between sorted DC portal angles so BGP pills don't overlap DC pills
  const norm = (a: number) => ((a % 360) + 360) % 360
  const sortedDc = [...dcPortalAngles].map(norm).sort((a, b) => a - b)
  let idealAngles: number[]
  if (sortedDc.length === 0) {
    idealAngles = bgpLinks.map((_, i) => (25 + (i * 360) / bgpLinks.length) % 360)
  } else {
    const gaps = sortedDc.map((deg, i) => {
      const next = i === sortedDc.length - 1 ? sortedDc[0]! + 360 : sortedDc[i + 1]!
      return { start: deg, span: next - deg }
    })
    gaps.sort((a, b) => b.span - a.span)
    // Distribute BGP portals across the largest available angular wedges proportionally
    const totalWedge = gaps.reduce((s, g) => s + g.span, 0)
    idealAngles = []
    let remaining = bgpLinks.length
    for (let gi = 0; gi < gaps.length && remaining > 0; gi++) {
      const g = gaps[gi]!
      const share =
        gi === gaps.length - 1
          ? remaining
          : Math.max(1, Math.round((g.span / totalWedge) * bgpLinks.length))
      const take = Math.min(remaining, share)
      for (let k = 0; k < take; k++) {
        idealAngles.push(norm(g.start + ((k + 1) / (take + 1)) * g.span))
      }
      remaining -= take
    }
  }

  const items = bgpLinks.map((b, i) => ({
    id: b.key,
    idealDeg: idealAngles[i] ?? (i * 360) / bgpLinks.length,
  }))
  const spaced = spaceRadialAngles(items, 22)

  return bgpLinks.map((bgp, i) => {
    const deg = spaced.get(bgp.key) ?? (i / bgpLinks.length) * 360
    const off = bearingToGroundOffset(deg, radius)
    const portal: Vec3 = { x: cx + off.x, y: portalY, z: cz + off.z }
    const racks = bgp.rackIds
      .map((id) => byRackId.get(id))
      .filter((p): p is RackPlacement => Boolean(p))
      .slice(0, 2)
    const origins: Vec3[] =
      racks.length > 0
        ? racks.map((r) => ({ x: r.x, y: r.height, z: r.z }))
        : [{ x: cx, y: bounds.max.y, z: cz }]
    const arcs = origins.map((o) =>
      routedDcGatewayPath(o, portal, 0.9, 12).map((v) => [v.x, v.y, v.z] as Vec3Tuple),
    )
    return { bgp, portalPos: [portal.x, portal.y, portal.z], arcs }
  })
}

/**
 * Compute orthogonal overhead 3D tray geometry for internal links:
 * either Room-to-Room Corridor Busways (when Corridor LOD is active — still overlaying any
 * intra-room erroring trunks and the currently hovered rack's trunks!) or individual
 * Rack-to-Rack orthogonal trays with deterministic lane & elevation spacing.
 */
export function buildSiteInternalTrays(
  trunks: readonly SiteInternalTrunk[],
  corridors: readonly SiteCorridorSummary[],
  useCorridorLod: boolean,
  placements: readonly RackPlacement[],
  bounds: Bounds,
  hoveredRackId: string | null = null,
): SiteTrayGeometry[] {
  if (placements.length === 0) return []
  const maxRackH = Math.max(...placements.map((p) => p.height), 1.9)
  const centerZ = (bounds.min.z + bounds.max.z) / 2
  const byRackId = new Map(placements.map((p) => [p.rackId, p]))

  const buildRackTray = (trk: SiteInternalTrunk, idx: number): SiteTrayGeometry | null => {
    const pa = byRackId.get(trk.rackIdA)
    const pb = byRackId.get(trk.rackIdB)
    if (!pa || !pb) return null
    const aisleZ = Math.abs(pa.z - pb.z) < 0.35 ? pa.z : (pa.z + pb.z) / 2 || centerZ
    const laneOffset = ((idx % 7) - 3) * 0.11
    const elevationOffset = (trk.downCount > 0 || trk.errorRate > 0 ? 0.16 : 0) + (idx % 4) * 0.045
    const pts = routedSiteTrayPath(
      { x: pa.x, y: pa.height, z: pa.z },
      { x: pb.x, y: pb.height, z: pb.z },
      {
        trayY: maxRackH + TRAY_CLEARANCE_M,
        aisleZ,
        laneOffset,
        elevationOffset,
        cornerRadius: 0.12,
      },
    ).map((v) => [v.x, v.y, v.z] as Vec3Tuple)
    const mid = pts[Math.floor(pts.length / 2)] ?? pts[0]!
    return {
      key: trk.key,
      kind: 'trunk',
      points: pts,
      midpoint: mid,
      rackIds: [trk.rackIdA, trk.rackIdB],
      trunk: trk,
    }
  }

  if (useCorridorLod && corridors.length > 0) {
    // Compute room centroids for corridor endpoints
    const byLoc = new Map<string, RackPlacement[]>()
    for (const p of placements) {
      const loc = p.location ?? 'unassigned'
      const list = byLoc.get(loc)
      if (list) list.push(p)
      else byLoc.set(loc, [p])
    }
    const centroidOf = (loc: string): Vec3 | null => {
      const grp = byLoc.get(loc)
      if (!grp || grp.length === 0) return null
      return {
        x: grp.reduce((s, p) => s + p.x, 0) / grp.length,
        y: Math.max(...grp.map((p) => p.height)),
        z: grp.reduce((s, p) => s + p.z, 0) / grp.length,
      }
    }

    const corridorItems: SiteTrayGeometry[] = corridors.flatMap((cor, idx) => {
      const a = centroidOf(cor.locA)
      const b = centroidOf(cor.locB)
      if (!a || !b) return []
      const laneOffset = ((idx % 5) - 2) * 0.24
      const elevationOffset = (idx % 3) * 0.09
      const aisleZ = (a.z + b.z) / 2
      const pts = routedSiteTrayPath(a, b, {
        trayY: maxRackH + CORRIDOR_CLEARANCE_M,
        aisleZ,
        laneOffset,
        elevationOffset,
        cornerRadius: 0.18,
      }).map((v) => [v.x, v.y, v.z] as Vec3Tuple)
      const mid = pts[Math.floor(pts.length / 2)] ?? pts[0]!
      return [
        {
          key: cor.key,
          kind: 'corridor' as const,
          points: pts,
          midpoint: mid,
          rackIds: cor.rackIds,
          corridor: cor,
        },
      ]
    })

    // Always overlay intra-room DOWN or erroring trunks (never hide outages/errors!) + hovered rack's own trays
    const overlays: SiteTrayGeometry[] = []
    trunks.forEach((trk, idx) => {
      const intraAlert = !trk.isCrossRoom && (trk.downCount > 0 || trk.errorRate > 0)
      const hoveredMatch = Boolean(hoveredRackId && (trk.rackIdA === hoveredRackId || trk.rackIdB === hoveredRackId))
      if (!intraAlert && !hoveredMatch) return
      const built = buildRackTray(trk, idx)
      if (built) overlays.push(built)
    })

    return [...corridorItems, ...overlays]
  }

  return trunks.flatMap((trk, idx) => {
    const built = buildRackTray(trk, idx)
    return built ? [built] : []
  })
}

/**
 * Compute safe 3D camera position + look-at target for all 4 physical site view presets
 * (`iso`, `top`, `front`, `side`). Every pose stays strictly between `rackEnterRearm`
 * and `thresholdsForSpan(span).siteExitRearm` so preset clicks never trigger exitToMap or enterRack.
 */
export function computeSiteCameraPose(
  bounds: Bounds,
  view: SiteView,
  panelOpen: boolean,
): CameraPose {
  const cx = (bounds.min.x + bounds.max.x) / 2
  const cz = (bounds.min.z + bounds.max.z) / 2
  const span = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z, 4)
  const nav = thresholdsForSpan(span)
  const maxSafeDist = nav.siteExitRearm * 0.92
  const minSafeDist = DEFAULT_THRESHOLDS.rackEnterRearm + 0.9
  const shift = panelOpen ? span * 0.12 : 0

  let rawOffset: [number, number, number]
  let targetShift: [number, number, number]

  switch (view) {
    case 'top':
      rawOffset = [shift, span * 1.15, span * 0.16]
      targetShift = [shift, 0, 0]
      break
    case 'front':
      rawOffset = [shift, span * 0.42, span * 1.08]
      targetShift = [shift, 0, 0]
      break
    case 'side':
      rawOffset = [span * 1.08, span * 0.46, -shift]
      targetShift = [0, 0, -shift]
      break
    case 'iso':
    default:
      // Preserves CAMERA_REST_FACTOR while shifting slightly screen-right when SiteLivePanel is docked
      rawOffset = [span * 0.55 + shift * 0.85, span * 0.7, span * 0.95 - shift * 0.45]
      targetShift = [shift * 0.85, 0, -shift * 0.45]
      break
  }

  // Clamp radial distance from [cx, 1, cz] into [minSafeDist, maxSafeDist]
  const dx = rawOffset[0]
  const dy = rawOffset[1] - 1
  const dz = rawOffset[2]
  const dist = Math.hypot(dx, dy, dz)
  let sx = rawOffset[0]
  let sy = rawOffset[1]
  let sz = rawOffset[2]
  if (dist > maxSafeDist && dist > 1e-4) {
    const k = maxSafeDist / dist
    sx = dx * k
    sy = 1 + dy * k
    sz = dz * k
  } else if (dist < minSafeDist && dist > 1e-4) {
    const k = minSafeDist / dist
    sx = dx * k
    sy = Math.max(2.2, 1 + dy * k)
    sz = dz * k
  }

  return {
    position: [cx + sx, Math.max(2.2, sy), cz + sz],
    target: [cx + targetShift[0], 1, cz + targetShift[2]],
  }
}

/** Single gate for the datacenter 3D thermal heatmap & legend (never active in edit mode or without telemetry). */
export function isSiteThermalActive(opts: {
  siteLens: SiteLens
  colorMode: ColorMode
  editModeActive: boolean
  telemetryAvailable: boolean
}): boolean {
  if (!opts.telemetryAvailable || opts.editModeActive) return false
  return opts.siteLens === 'thermal' || opts.colorMode === 'thermal'
}

/** Single gate for the datacenter 3D power mode & legend (never active in edit mode). */
export function isSitePowerActive(opts: {
  siteLens: SiteLens
  colorMode: ColorMode
  editModeActive: boolean
  powerTelemetryAvailable: boolean
  hasPowerInfra?: boolean
}): boolean {
  if (opts.editModeActive) return false
  if (opts.siteLens === 'power') return opts.powerTelemetryAvailable || Boolean(opts.hasPowerInfra)
  if (opts.colorMode === 'livePower') return opts.powerTelemetryAvailable
  return false
}

/**
 * Determine whether an overhead site link (internal tray, DC gateway, or BGP arc) should dim
 * under the active site lens. Actively alerting (DOWN/error) and hovered/selected links never dim.
 */
export function shouldDimSiteLinkForLens(
  siteLens: SiteLens,
  opts: {
    touchesBorder?: boolean
    highlighted: boolean
    alerting: boolean
    kind: 'internal' | 'dc' | 'bgp'
  },
): boolean {
  if (opts.highlighted || opts.alerting) return false
  if (siteLens === 'thermal' || siteLens === 'power') return true
  if (siteLens === 'dc' && opts.kind === 'internal' && !opts.touchesBorder) return true
  return false
}

/**
 * Resolve one 3D rack's fill color in SiteLevel.
 * Preserves continuous heatmap/thermal colors on focused hot-zone racks instead of replacing
 * them with cool steel-blue `rackHover`, while still dimming unrelated racks.
 */
export function resolveSiteRackColor(opts: {
  rackId: string
  hoveredRackId: string | null
  focusedRackIds: ReadonlySet<string> | null
  powerChainRackIds: ReadonlySet<string> | null
  dimByLens: boolean
  heatColorByRack: ReadonlyMap<string, string> | null
  highlightActive: boolean
  matchedRackIds: ReadonlySet<string>
  hasDcLink: boolean
}): string {
  const {
    rackId,
    hoveredRackId,
    focusedRackIds,
    powerChainRackIds,
    dimByLens,
    heatColorByRack,
    highlightActive,
    matchedRackIds,
    hasDcLink,
  } = opts
  const dimByFocus = focusedRackIds !== null && !focusedRackIds.has(rackId)
  const hiByFocus = focusedRackIds !== null && focusedRackIds.has(rackId)
  if (hoveredRackId === rackId) return theme.scene.rackHover
  if (hiByFocus) return heatColorByRack ? (heatColorByRack.get(rackId) ?? theme.heatmap.noData) : theme.scene.rackHover
  if (powerChainRackIds && !powerChainRackIds.has(rackId)) return theme.scene.rackDimmed
  if (dimByLens || dimByFocus) return theme.scene.rackDimmed
  if (heatColorByRack) return heatColorByRack.get(rackId) ?? theme.heatmap.noData
  if (highlightActive && !matchedRackIds.has(rackId)) return theme.scene.rackDimmed
  return hasDcLink ? '#6489a8' : theme.scene.rack
}

/** Active state for one button in the top-left Site Lens pill bar (mutually exclusive). */
export function isSiteLensButtonActive(
  buttonLens: SiteLens,
  siteLens: SiteLens,
  siteThermalActive: boolean,
  sitePowerActive = false,
): boolean {
  if (buttonLens === 'thermal') return siteThermalActive
  if (buttonLens === 'power') return !siteThermalActive && sitePowerActive
  return !siteThermalActive && !sitePowerActive && siteLens === buttonLens
}

/** Format live Prometheus PDU/device power line for the 3D rack hover tooltip. */
export function formatRackPowerTooltip(rackPower: RackLivePower | undefined): string | null {
  if (!hasRackPowerSignal(rackPower)) return null
  const parts: string[] = [formatKwCompact(rackPower.totalPowerW)]
  if (rackPower.source === 'pdu') {
    const legSum = rackPower.legAW + rackPower.legBW
    if (legSum > 0) {
      const aPct = Math.round((rackPower.legAW / legSum) * 100)
      parts.push(`A ${aPct}% / B ${100 - aPct}%`)
    }
    parts.push(`${rackPower.pduCount} PDU${rackPower.pduCount === 1 ? '' : 's'}`)
    if (rackPower.breakerTripped) parts.push('⚠ OCP TRIP')
  } else if (rackPower.measuredDeviceCount > 0) {
    parts.push(`${rackPower.measuredDeviceCount} device${rackPower.measuredDeviceCount === 1 ? '' : 's'}`)
  }
  return parts.join(' · ')
}

const formatLimit = (limitC: number) => `limit ${Number(limitC.toFixed(1))}°C`
const sensorTitle = (t: RackTightestTemp) => `${t.deviceName} ${t.label}`.trim()
const countRacks = (n: number, adjective = '') => `${n} ${adjective}rack${n === 1 ? '' : 's'}`

/** Chip-mode margin in words: 0 -> 'limit'; -12.4 -> '12° below'; 1.6 -> '2° over'. */
export function formatThermalMargin(valueC: number): string {
  const deg = Math.round(valueC)
  if (deg === 0) return 'limit'
  return deg < 0 ? `${-deg}° below` : `${deg}° over`
}

/** Name a hot zone after the rack and device that cause it, for the legend rows and the 3D pins. */
export function describeHotZone(
  zone: ThermalHotZone,
  metric: ThermalMetric,
  corridors: readonly ThermalCorridor[],
  scale: ThermalScale = 'ashrae',
): { title: string; value: string; detail: string } {
  if (metric === 'peak') {
    const t = zone.tightest
    const rack = `rack ${zone.peakRackName}`
    if (!t) return { title: zone.label, value: formatThermalMargin(zone.peakTempC), detail: rack }
    const limit = t.limitC === null ? 'no device limit' : formatLimit(t.limitC)
    // A relative zone is only this site's warmest part, which can be far below any limit.
    const where = scale === 'relative' ? 'in this zone' : 'near limit'
    const others = zone.rackCount > 1 ? ` · ${countRacks(zone.rackCount)} ${where}` : ''
    return { title: sensorTitle(t), value: `${t.tempC.toFixed(1)}°C`, detail: `${limit} · ${rack}${others}` }
  }
  const corridor = corridors.find((c) => c.id === zone.corridorId)
  return {
    title: `rack ${zone.peakRackName} intake`,
    value: `${zone.peakTempC.toFixed(1)}°C`,
    detail: corridor
      ? `${corridor.label} ${corridor.tempC.toFixed(1)}°C median · ${countRacks(zone.rackCount, 'warm ')}`
      : `${zone.label} · ${countRacks(zone.rackCount)} · avg ${zone.avgTempC.toFixed(1)}°C`,
  }
}

/** Format live power + ambient + closest-to-limit temperature line for the 3D rack hover tooltip. */
export function formatRackThermalTooltip(
  hoveredHw: RackHardwareRollup | undefined,
  hoveredThermal: RackThermalSummary | undefined,
): string | null {
  const parts: string[] = []
  if (hoveredHw && hoveredHw.livePowerDeviceCount > 0) {
    parts.push(`${formatWatts(hoveredHw.totalPowerW)} (${hoveredHw.livePowerDeviceCount} live)`)
  }
  if (hoveredThermal?.ambientTempC != null) {
    parts.push(
      `ambient ${hoveredThermal.ambientTempC.toFixed(1)}°C${hoveredThermal.ambientSource === 'inlet' ? ' (inlet)' : ''}`,
    )
  }
  const tightest = hoveredThermal?.tightest
  if (tightest) {
    const limit = tightest.limitC === null ? 'no device limit' : formatLimit(tightest.limitC)
    parts.push(`closest to limit ${sensorTitle(tightest)} ${tightest.tempC.toFixed(1)}°C (${limit})`)
  } else if (hoveredThermal?.peakTempC != null) {
    parts.push(`peak ${hoveredThermal.peakTempC.toFixed(1)}°C`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}
