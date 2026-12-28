import type { DeviceBox } from './devices'

/** Target spacing between port-slot centers across the device width (m). */
export const PORT_PITCH_M = 0.05

/** Physical cabinet face on which a port sits. */
export type PortFace = 'front' | 'rear'

/** A port's footprint on the device face: center (x,y,z) + its grid-cell size. */
export interface PortSlot {
  x: number
  y: number
  z: number
  w: number
  h: number
}

export interface PortSlotWithFace extends PortSlot {
  face: PortFace
}

const NON_NETWORK_PORT_NAME = /^(console|con\d|aux|power|psu|outlet)/i

/**
 * False for a cable end that carries no network traffic: a console or power port. The end's kind
 * decides when the inventory gives one (such a port can have any name); the name decides otherwise.
 */
export function isNetworkPortEnd(end: { name: string; termType?: string }): boolean {
  return end.termType !== 'other' && !NON_NETWORK_PORT_NAME.test(end.name)
}

/**
 * Determine which physical face of a device a cable termination sits on:
 * - explicit patch-panel front-port / rear-port wins,
 * - half-depth front-mounted devices (e.g. ToR / OOB switches) put interfaces on their front face,
 * - rear-mounted switches and full-depth servers put interfaces on their rear face.
 */
export function portFaceForEnd(
  end: { termType?: string } | null | undefined,
  device: { face: string | null; isFullDepth: boolean; position?: number | null },
): PortFace {
  if (end?.termType === 'front-port') return 'front'
  if (end?.termType === 'rear-port') return 'rear'
  if (device.position === null && !device.face) return 'rear'
  if (!device.isFullDepth && (device.face ?? '').toLowerCase() !== 'rear') return 'front'
  return 'rear'
}

/** Unique interface names from already-resolved device links, preserving order. */
export function portNamesFromLinks(links: { interfaceName: string }[]): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const link of links) {
    if (seen.has(link.interfaceName)) continue
    seen.add(link.interfaceName)
    names.push(link.interfaceName)
  }
  return names
}

/**
 * Lay the ports out as a grid on one face of the device (rear: z = box.z - box.d/2;
 * front: z = box.z + box.d/2). Columns are sized to PORT_PITCH_M across the box
 * width (>=1); remaining ports stack upward in rows. Deterministic for a given
 * (box, names, face) tuple, so rendered port markers and cable attach points agree.
 */
export function portSlotLayout(box: DeviceBox, portNames: string[], face: PortFace = 'rear'): Map<string, PortSlot> {
  const slots = new Map<string, PortSlot>()
  const n = portNames.length
  if (n === 0) return slots

  const cols = Math.max(1, Math.min(n, Math.floor(box.w / PORT_PITCH_M)))
  const rows = Math.ceil(n / cols)
  const cellW = box.w / cols
  const cellH = box.h / rows
  const left = box.x - box.w / 2
  const bottom = box.y - box.h / 2
  const z = face === 'front' ? box.z + box.d / 2 : box.z - box.d / 2

  portNames.forEach((name, i) => {
    const col = i % cols
    const row = Math.floor(i / cols)
    slots.set(name, {
      x: left + (col + 0.5) * cellW,
      y: bottom + (row + 0.5) * cellH,
      z,
      w: cellW,
      h: cellH,
    })
  })
  return slots
}

/**
 * Partition a device's connected ports onto their true physical front vs rear faces
 * and lay each face out independently so patch-panel front/rear jacks never collide.
 */
export function devicePortSlotLayout(
  box: DeviceBox,
  device: { face: string | null; isFullDepth: boolean; position?: number | null },
  ports: { name: string; termType?: string }[],
): Map<string, PortSlotWithFace> {
  const seen = new Set<string>()
  const front: string[] = []
  const rear: string[] = []
  for (const p of ports) {
    if (seen.has(p.name)) continue
    seen.add(p.name)
    if (portFaceForEnd(p, device) === 'front') front.push(p.name)
    else rear.push(p.name)
  }
  const out = new Map<string, PortSlotWithFace>()
  for (const [name, slot] of portSlotLayout(box, front, 'front')) {
    out.set(name, { ...slot, face: 'front' })
  }
  for (const [name, slot] of portSlotLayout(box, rear, 'rear')) {
    out.set(name, { ...slot, face: 'rear' })
  }
  return out
}
