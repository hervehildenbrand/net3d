import { U_METERS, type RackPlacement } from './layout'

const RAIL_INSET_M = 0.04
const U_GAP_M = 0.004

// Rear-top 0U console pod dimensions (m): rests on top-rear collar (height + 0.026),
// clears the overhead waterfall bar (height + 0.070), stays inside rear-corner PDU rails.
const CONSOLE_POD_MAX_W_M = 0.16
const CONSOLE_POD_H_M = 0.036
const CONSOLE_POD_D_M = 0.075
const CONSOLE_POD_GAP_M = 0.02
const TOP_COLLAR_TOP_M = 0.026
const CONSOLE_POD_REAR_OFFSET_M = 0.015
const PDU_SIDE_CLEARANCE_M = 0.06

/** "AMS1-BLF-01.example.net" -> "ams1-blf-01": the key under which a host name from any source is matched. */
export const shortName = (host: string): string => host.split('.')[0]!.toLowerCase()

export interface DeviceForTransform {
  /** Lowest occupied U, 1-based; null when unracked/child device. */
  position: number | null
  face: string | null
  uHeight: number
  isFullDepth: boolean
}

export interface ZeroUConsoleCandidate {
  id: string
  name?: string
  position: number | null
  roleName: string
}

export interface DeviceBox {
  x: number
  y: number
  z: number
  w: number
  h: number
  d: number
}

/** World-space box for a device mounted in a placed rack. Front of rack faces +z. */
export function deviceTransform(
  rack: RackPlacement,
  device: DeviceForTransform,
): DeviceBox | null {
  if (device.position === null) return null

  const u = device.uHeight > 0 ? device.uHeight : 1
  const h = u * U_METERS - U_GAP_M
  const y = (device.position - 1 + u / 2) * U_METERS

  let d: number
  let z: number
  if (device.isFullDepth) {
    d = rack.depth * 0.9
    z = rack.z
  } else {
    d = rack.depth * 0.42
    const offset = rack.depth / 2 - d / 2 - 0.05
    z = device.face === 'REAR' ? rack.z - offset : rack.z + offset
  }

  return { x: rack.x, y, z, w: rack.width - RAIL_INSET_M, h, d }
}

/** True for unpositioned in-rack console servers (e.g. 0U Airconsole / Avocent pods). */
export function isZeroUConsoleServer(device: { position: number | null; roleName: string }): boolean {
  return device.position === null && device.roleName.toLowerCase() === 'console_server'
}

/** True for devices that render as inspectable 3D bodies in rack/site overlays. */
export function isRenderableInRack(device: { position: number | null; roleName: string }): boolean {
  return device.position !== null || isZeroUConsoleServer(device)
}

/** World-space boxes for a rack's 0U console servers on the rear-top collar, fanned between PDU rails. */
export function zeroUConsoleBoxes<T extends ZeroUConsoleCandidate>(
  rack: RackPlacement,
  devices: readonly T[],
): { device: T; box: DeviceBox }[] {
  const pods = devices
    .filter(isZeroUConsoleServer)
    .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id))
  const n = pods.length
  if (n === 0) return []

  const span = Math.max(0.1, rack.width - PDU_SIDE_CLEARANCE_M * 2)
  const w = Math.min(CONSOLE_POD_MAX_W_M, Math.max(0.02, (span - (n - 1) * CONSOLE_POD_GAP_M) / n))
  const totalW = n * w + (n - 1) * CONSOLE_POD_GAP_M
  const startX = rack.x - totalW / 2 + w / 2
  const y = rack.height + TOP_COLLAR_TOP_M + CONSOLE_POD_H_M / 2
  const z = rack.z - rack.depth / 2 - CONSOLE_POD_REAR_OFFSET_M

  return pods.map((device, i) => ({
    device,
    box: { x: startX + i * (w + CONSOLE_POD_GAP_M), y, z, w, h: CONSOLE_POD_H_M, d: CONSOLE_POD_D_M },
  }))
}
