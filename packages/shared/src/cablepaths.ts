import type { Vec3 } from './types'
import type { DeviceBox } from './devices'
import type { DeviceCableEnd } from './devicecables'

const SIDE_CHANNEL_M = 0.06
/** Lateral spacing between adjacent vertical cable lanes in the side channel. */
export const LANE_PITCH_M = 0.014
/** Offset from the right mounting post to the external intra-rack cable manager (m). */
export const RIGHT_MANAGER_OFFSET_M = 0.06
/** Offset from the left mounting post to the external outgoing trunk manager (m). */
export const LEFT_MANAGER_OFFSET_M = 0.06
/** Straight perpendicular exit standoff from a port jack before turning (m). */
export const PORT_STANDOFF_M = 0.045
/** Default fillet radius for rounded 3D cabinet cable corners (m). */
export const CABLE_CORNER_RADIUS_M = 0.025

export interface IntraRackOpts {
  /** Lane index; shifts the vertical run outward by lane*LANE_PITCH_M so parallel cables don't coincide. */
  lane?: number
  /** Override the A endpoint (e.g. fan to a per-cable attach point); missing axes fall back to the box center. */
  aAttach?: Partial<Vec3>
  /** Override the B endpoint; missing axes fall back to the box center. */
  bAttach?: Partial<Vec3>
  /** Depth (z) of the vertical run; defaults to the endpoint midpoint. Set to the rear plane to route cabling at the back of the rack. */
  channelZ?: number
  /** Absolute x of the vertical run; overrides the lane-based side channel. Use to keep cabling inside the rack footprint (hidden behind devices from the front). */
  channelX?: number
}

/** Vertical run down the rack's side channel between two devices in the same rack. */
export function intraRackCablePath(a: DeviceBox, b: DeviceBox, opts?: IntraRackOpts): Vec3[] {
  const start: Vec3 = { x: opts?.aAttach?.x ?? a.x, y: opts?.aAttach?.y ?? a.y, z: opts?.aAttach?.z ?? a.z }
  const end: Vec3 = { x: opts?.bAttach?.x ?? b.x, y: opts?.bAttach?.y ?? b.y, z: opts?.bAttach?.z ?? b.z }
  const sideX =
    opts?.channelX ??
    Math.max(a.x + a.w / 2, b.x + b.w / 2) + SIDE_CHANNEL_M + (opts?.lane ?? 0) * LANE_PITCH_M
  const z = opts?.channelZ ?? (start.z + end.z) / 2
  return [
    start,
    { x: sideX, y: start.y, z },
    { x: sideX, y: end.y, z },
    end,
  ]
}

/** Overhead cable-tray run between two racks. */
export function interRackCablePath(from: Vec3, to: Vec3, trayHeight: number): Vec3[] {
  return [
    from,
    { x: from.x, y: trayHeight, z: from.z },
    { x: to.x, y: trayHeight, z: to.z },
    to,
  ]
}

/**
 * Whether a cable termination sits in the given rack. Device ends match by
 * rack name OR by membership in the rack's device-name set (so a device with a
 * stale endpoint rackName, or one we know by name, still counts). Powerfeeds
 * match by rack name; circuits (rackName null) never belong.
 */
export function belongsToRack(
  end: DeviceCableEnd | null,
  rackName: string,
  deviceNamesInRack: Set<string>,
): boolean {
  if (!end) return false
  if (end.kind === 'device') {
    return end.rackName === rackName || (end.deviceName != null && deviceNamesInRack.has(end.deviceName))
  }
  return end.rackName === rackName
}

/**
 * Classify a cable relative to one rack: 'intra' (both ends in the rack),
 * 'outgoing' (exactly one end in the rack — it leaves toward elsewhere),
 * or 'external' (neither end here — not shown in this rack's view).
 */
export function classifyCableForRack(
  cable: { a: DeviceCableEnd | null; b: DeviceCableEnd | null },
  rackName: string,
  deviceNamesInRack: Set<string>,
): 'intra' | 'outgoing' | 'external' {
  const a = belongsToRack(cable.a, rackName, deviceNamesInRack)
  const b = belongsToRack(cable.b, rackName, deviceNamesInRack)
  if (a && b) return 'intra'
  if (a || b) return 'outgoing'
  return 'external'
}

/** A physical cable attachment point on a device's front or rear face. */
export interface PortAttach extends Vec3 {
  face: 'front' | 'rear'
}

export interface CabinetRouteOpts {
  /** X coordinate of the external vertical cable manager lane (outside cabinet width). */
  channelX: number
  /** Z plane for front-side horizontal runs (proud of the front face). */
  frontChannelZ: number
  /** Z plane for rear-side horizontal runs (proud of the rear face). */
  rearChannelZ: number
  /** Optional dedicated X duct for short front-to-front patch cords; defaults to channelX. */
  frontDuctX?: number
  /** Perpendicular port standoff (m); defaults to PORT_STANDOFF_M. */
  standoff?: number
  /** Corner rounding radius (m); defaults to CABLE_CORNER_RADIUS_M. */
  cornerRadius?: number
}

export interface OutgoingRouteOpts {
  /** X coordinate of the left external trunk manager lane. */
  channelX: number
  /** Final exit anchor X (outer edge of trunk bay). */
  exitX: number
  /** Final de-overlapped exit anchor Y. */
  exitY: number
  /** Final exit anchor Z. */
  exitZ: number
  /** Perpendicular port standoff (m); defaults to PORT_STANDOFF_M. */
  standoff?: number
  /** Corner rounding radius (m); defaults to CABLE_CORNER_RADIUS_M. */
  cornerRadius?: number
}

function dedupePoints(points: Vec3[]): Vec3[] {
  const out: Vec3[] = []
  for (const p of points) {
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) > 1e-5) out.push(p)
  }
  return out
}

/**
 * Smooth sharp polyline corners with quadratic Bézier fillets, preserving exact endpoints.
 * Pure geometry helper (zero Three.js dependency) for realistic curved 3D cabinet cables.
 */
export function roundPolyline(
  points: Vec3[],
  radius = CABLE_CORNER_RADIUS_M,
  arcSegments = 4,
): Vec3[] {
  const pts = dedupePoints(points)
  if (pts.length < 3 || radius <= 0 || arcSegments < 1) return pts

  const out: Vec3[] = [pts[0]!]
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1]!
    const p1 = pts[i]!
    const p2 = pts[i + 1]!
    const v1x = p0.x - p1.x
    const v1y = p0.y - p1.y
    const v1z = p0.z - p1.z
    const v2x = p2.x - p1.x
    const v2y = p2.y - p1.y
    const v2z = p2.z - p1.z
    const l1 = Math.hypot(v1x, v1y, v1z)
    const l2 = Math.hypot(v2x, v2y, v2z)
    if (l1 < 1e-5 || l2 < 1e-5) {
      out.push(p1)
      continue
    }
    const r = Math.min(radius, l1 * 0.4, l2 * 0.4)
    const ax = p1.x + (v1x / l1) * r
    const ay = p1.y + (v1y / l1) * r
    const az = p1.z + (v1z / l1) * r
    const bx = p1.x + (v2x / l2) * r
    const by = p1.y + (v2y / l2) * r
    const bz = p1.z + (v2z / l2) * r
    for (let s = 0; s <= arcSegments; s++) {
      const t = s / arcSegments
      const u = 1 - t
      out.push({
        x: u * u * ax + 2 * u * t * p1.x + t * t * bx,
        y: u * u * ay + 2 * u * t * p1.y + t * t * by,
        z: u * u * az + 2 * u * t * p1.z + t * t * bz,
      })
    }
  }
  out.push(pts[pts.length - 1]!)
  return out
}

/**
 * Route an intra-rack 3D cable between two face-aware device ports through external
 * vertical cable managers with smooth rounded bends so cables never clip through chassis.
 */
export function routedCabinetCablePath(a: PortAttach, b: PortAttach, opts: CabinetRouteOpts): Vec3[] {
  const standoff = opts.standoff ?? PORT_STANDOFF_M
  const radius = opts.cornerRadius ?? CABLE_CORNER_RADIUS_M
  const aOutZ = a.face === 'front' ? a.z + standoff : a.z - standoff
  const bOutZ = b.face === 'front' ? b.z + standoff : b.z - standoff

  if (a.face === 'front' && b.face === 'front') {
    const ductX = opts.frontDuctX ?? opts.channelX
    const frontZ = Math.max(opts.frontChannelZ, aOutZ, bOutZ)
    return roundPolyline(
      [
        { x: a.x, y: a.y, z: a.z },
        { x: a.x, y: a.y, z: frontZ },
        { x: ductX, y: a.y, z: frontZ },
        { x: ductX, y: b.y, z: frontZ },
        { x: b.x, y: b.y, z: frontZ },
        { x: b.x, y: b.y, z: b.z },
      ],
      radius,
    )
  }

  if (a.face === 'rear' && b.face === 'rear') {
    const rearZ = Math.min(opts.rearChannelZ, aOutZ, bOutZ)
    return roundPolyline(
      [
        { x: a.x, y: a.y, z: a.z },
        { x: a.x, y: a.y, z: rearZ },
        { x: opts.channelX, y: a.y, z: rearZ },
        { x: opts.channelX, y: b.y, z: rearZ },
        { x: b.x, y: b.y, z: rearZ },
        { x: b.x, y: b.y, z: b.z },
      ],
      radius,
    )
  }

  // Cross-face (front <-> rear): traverse Z strictly outside the rack posts at channelX
  const zA = a.face === 'front' ? Math.max(opts.frontChannelZ, aOutZ) : Math.min(opts.rearChannelZ, aOutZ)
  const zB = b.face === 'front' ? Math.max(opts.frontChannelZ, bOutZ) : Math.min(opts.rearChannelZ, bOutZ)
  return roundPolyline(
    [
      { x: a.x, y: a.y, z: a.z },
      { x: a.x, y: a.y, z: zA },
      { x: opts.channelX, y: a.y, z: zA },
      { x: opts.channelX, y: a.y, z: zB },
      { x: opts.channelX, y: b.y, z: zB },
      { x: b.x, y: b.y, z: zB },
      { x: b.x, y: b.y, z: b.z },
    ],
    radius,
  )
}

/**
 * Route an outgoing inter-rack cable from a front or rear port cleanly into the
 * left external trunk manager and out to its de-overlapped trunk anchor.
 */
export function routedOutgoingTrunkPath(attach: PortAttach, opts: OutgoingRouteOpts): Vec3[] {
  const standoff = opts.standoff ?? PORT_STANDOFF_M
  const radius = opts.cornerRadius ?? CABLE_CORNER_RADIUS_M
  const outZ = attach.face === 'front' ? attach.z + standoff : attach.z - standoff
  return roundPolyline(
    [
      { x: attach.x, y: attach.y, z: attach.z },
      { x: attach.x, y: attach.y, z: outZ },
      { x: opts.channelX, y: attach.y, z: outZ },
      { x: opts.channelX, y: attach.y, z: opts.exitZ },
      { x: opts.channelX, y: opts.exitY, z: opts.exitZ },
      { x: opts.exitX, y: opts.exitY, z: opts.exitZ },
    ],
    radius,
  )
}

/**
 * Vertically de-overlap outgoing trunk exit positions within [minY, maxY] while keeping
 * top-to-bottom order and enforcing at least `minGap` spacing between adjacent items.
 */
export function spaceVertically(
  items: { id: string; idealY: number }[],
  minY: number,
  maxY: number,
  minGap: number,
): Map<string, number> {
  const out = new Map<string, number>()
  if (items.length === 0) return out

  const sorted = [...items].sort((a, b) => b.idealY - a.idealY || a.id.localeCompare(b.id))
  const ys = sorted.map((it) => Math.max(minY, Math.min(maxY, it.idealY)))

  // Top-down pass: push lower items down to maintain minGap
  for (let i = 1; i < ys.length; i++) {
    if (ys[i]! > ys[i - 1]! - minGap) {
      ys[i] = ys[i - 1]! - minGap
    }
  }
  // Bottom-up pass: if the lowest item fell below minY, lift back up within [minY, maxY]
  if (ys[ys.length - 1]! < minY) {
    ys[ys.length - 1] = minY
    for (let i = ys.length - 2; i >= 0; i--) {
      if (ys[i]! < ys[i + 1]! + minGap) {
        ys[i] = Math.min(maxY, ys[i + 1]! + minGap)
      }
    }
  }

  sorted.forEach((it, i) => out.set(it.id, ys[i]!))
  return out
}

export interface SiteTrayRouteOpts {
  /** Base overhead tray elevation (m). */
  trayY: number
  /** Shared aisle Z coordinate used when connecting racks in different rows. */
  aisleZ: number
  /** Lateral lane offset along Z (m) to separate parallel bundles cleanly. */
  laneOffset?: number
  /** Vertical tier offset above trayY (m) to avoid z-fighting on overlapping trays. */
  elevationOffset?: number
  /** Fillet radius for rounded 90-degree bends (m); 0 disables rounding. */
  cornerRadius?: number
}

/**
 * Route an inter-rack overhead cable tray orthogonally (never cutting diagonally across the hall).
 * Same-row racks run along a clean row-adjacent busway; cross-row racks travel to `aisleZ` first.
 */
export function routedSiteTrayPath(from: Vec3, to: Vec3, opts: SiteTrayRouteOpts): Vec3[] {
  const y = opts.trayY + (opts.elevationOffset ?? 0)
  const lane = opts.laneOffset ?? 0
  const radius = opts.cornerRadius ?? 0.14
  const sameRow = Math.abs(from.z - to.z) < 0.35
  const busZ = sameRow ? (from.z + to.z) / 2 + lane : opts.aisleZ + lane

  const raw: Vec3[] = [
    from,
    { x: from.x, y, z: from.z },
    { x: from.x, y, z: busZ },
    { x: to.x, y, z: busZ },
    { x: to.x, y, z: to.z },
    to,
  ]
  return radius > 0 ? roundPolyline(raw, radius, 4) : dedupePoints(raw)
}

/**
 * Smooth 3D quadratic Bézier arch connecting a site's terminating border rack (or roof center)
 * up to a perimeter inter-DC / WAN gateway portal.
 */
export function routedDcGatewayPath(
  from: Vec3,
  portal: Vec3,
  archLiftM = 1.1,
  segments = 12,
): Vec3[] {
  const count = Math.max(2, Math.round(segments))
  const ctrl: Vec3 = {
    x: (from.x + portal.x) / 2,
    y: Math.max(from.y, portal.y) + archLiftM,
    z: (from.z + portal.z) / 2,
  }
  const out: Vec3[] = []
  for (let i = 0; i <= count; i++) {
    const t = i / count
    const u = 1 - t
    out.push({
      x: u * u * from.x + 2 * u * t * ctrl.x + t * t * portal.x,
      y: u * u * from.y + 2 * u * t * ctrl.y + t * t * portal.y,
      z: u * u * from.z + 2 * u * t * ctrl.z + t * t * portal.z,
    })
  }
  out[0] = from
  out[out.length - 1] = portal
  return out
}

const normDeg = (deg: number) => ((deg % 360) + 360) % 360

/**
 * De-overlap compass bearings around a 360-degree circle so perimeter DC/BGP gateway portals
 * never stack on top of each other, preserving circular order and expanding clusters symmetrically.
 */
export function spaceRadialAngles(
  items: { id: string; idealDeg: number }[],
  minGapDeg: number,
): Map<string, number> {
  const out = new Map<string, number>()
  const n = items.length
  if (n === 0) return out
  if (n === 1) {
    out.set(items[0]!.id, normDeg(items[0]!.idealDeg))
    return out
  }

  const gap = Math.min(Math.max(0, minGapDeg), 360 / n)
  const sorted = items
    .map((it) => ({ id: it.id, deg: normDeg(it.idealDeg) }))
    .sort((a, b) => a.deg - b.deg || a.id.localeCompare(b.id))

  // Cut the circle at the widest empty wedge so clusters across 0°/360° stay contiguous
  let maxGap = -1
  let cutIdx = n - 1
  for (let i = 0; i < n; i++) {
    const next = sorted[(i + 1) % n]!.deg + (i === n - 1 ? 360 : 0)
    const diff = next - sorted[i]!.deg
    if (diff > maxGap) {
      maxGap = diff
      cutIdx = i
    }
  }

  const start = (cutIdx + 1) % n
  const ordered: { id: string; u: number }[] = []
  for (let k = 0; k < n; k++) {
    const item = sorted[(start + k) % n]!
    let u = item.deg
    if (k > 0 && u < ordered[k - 1]!.u) u += 360
    ordered.push({ id: item.id, u })
  }

  // Forward pass enforces at least `gap` between consecutive items
  const xs = ordered.map((o) => o.u)
  for (let i = 1; i < n; i++) {
    if (xs[i]! < xs[i - 1]! + gap) xs[i] = xs[i - 1]! + gap
  }

  // If total span exceeded 360 - gap, compress only surplus slack so every gap stays >= gap
  const maxSpan = 360 - gap
  const span = xs[n - 1]! - xs[0]!
  if (span > maxSpan) {
    const excess = span - maxSpan
    const totalSlack = span - (n - 1) * gap
    const scale = totalSlack > 1e-6 ? Math.max(0, (totalSlack - excess) / totalSlack) : 0
    let cur = xs[0]!
    const nextXs = [cur]
    for (let i = 1; i < n; i++) {
      const slack = Math.max(0, xs[i]! - xs[i - 1]! - gap)
      cur += gap + slack * scale
      nextXs.push(cur)
    }
    for (let i = 0; i < n; i++) xs[i] = nextXs[i]!
  }

  // Re-center symmetrically around the ideal centroid
  const meanShift = xs.reduce((acc, x, i) => acc + (x - ordered[i]!.u), 0) / n
  for (let i = 0; i < n; i++) {
    out.set(ordered[i]!.id, normDeg(xs[i]! - meanShift))
  }
  return out
}
