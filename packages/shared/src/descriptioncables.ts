import { shortName } from './devices'

export interface DescribedEnd {
  kind: 'device'
  name: string
  deviceName: string
  rackName: string | null
  ifaceType: null
}

export interface DescribedCable {
  id: string
  type: null
  status: 'described'
  color: ''
  a: DescribedEnd
  b: DescribedEnd
}

/** The single discriminator: described cable ids start with `desc:` (SoT cable ids never do). */
export const isDescribedId = (cableId: string): boolean => cableId.startsWith('desc:')

export const documentedOnly = <T extends { id: string }>(cables: T[]): T[] => cables.filter((c) => !isDescribedId(c.id))

const LOGICAL_IFACE = /^(port-?channel|po\d|ae\d|bond|lag|vlan|irb|lo|vxlan|nve|tunnel)|\./i
const DESCRIPTION = /^(.+)_([a-z][a-z0-9]*)$/i

/** What a leaf reports per port. The only source-specific input of descriptionCables. */
export type PortDescriptions = Record<string, { description?: string }>

/** GET /api/telemetry/sites/:site/devices/:device/descriptions */
export interface DevicePortDescriptions {
  /** false: the collector does not watch this device, or reports no description for it. Ask another source. */
  described: boolean
  /** Only descriptions that name a device mounted at the same site. */
  interfaces: Record<string, { description: string }>
}

/** The device and NIC a port description names, or null. `devices` is keyed by shortName(device name). */
export function describedPeer<D extends { name: string }>(
  description: string | null | undefined,
  devices: ReadonlyMap<string, D>,
): { device: D; nic: string } | null {
  if (description == null) return null
  const m = DESCRIPTION.exec(description.trim())
  if (!m) return null
  const dev = devices.get(shortName(m[1]!))
  if (!dev) return null
  return { device: dev, nic: m[2]!.toLowerCase() }
}

type End = { name: string; deviceName: string | null }

export function descriptionCables(
  leaf: { name: string; rackName: string | null },
  interfaces: PortDescriptions,
  targets: ReadonlyMap<string, { name: string; rackName: string | null }>,
  documented: { a: End | null; b: End | null }[],
): DescribedCable[] {
  // Dedupe set: shortName(device) + '|' + interface.toLowerCase()
  const doc = new Set<string>()
  for (const c of documented) {
    if (c.a?.deviceName) doc.add(shortName(c.a.deviceName) + '|' + c.a.name.toLowerCase())
    if (c.b?.deviceName) doc.add(shortName(c.b.deviceName) + '|' + c.b.name.toLowerCase())
  }

  const cables: DescribedCable[] = []

  for (const [iface, { description }] of Object.entries(interfaces)) {
    // a. skip logical interfaces
    if (LOGICAL_IFACE.test(iface)) continue

    // b. match description pattern
    const peer = describedPeer(description, targets)
    if (!peer) continue

    // e. dedupe against documented cables (liveIface equivalence)
    const li = iface.toLowerCase()
    const leafKey = shortName(leaf.name) + '|'
    if (doc.has(leafKey + li) || doc.has(leafKey + li.replace(/\/1$/, '')) || doc.has(shortName(peer.device.name) + '|' + peer.nic)) {
      continue
    }

    // f. emit cable
    cables.push({
      id: 'desc:' + leaf.name + ':' + iface,
      type: null,
      status: 'described',
      color: '',
      a: { kind: 'device', name: iface, deviceName: leaf.name, rackName: leaf.rackName, ifaceType: null },
      b: { kind: 'device', name: peer.nic, deviceName: peer.device.name, rackName: peer.device.rackName, ifaceType: null },
    })
  }

  return cables
}
