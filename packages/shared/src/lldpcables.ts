import { shortName } from './devices'
import type { LldpNeighbor } from './lldp'

export interface RackLocation {
  rackId: string
  rackName: string
}

interface CableSide {
  deviceName: string | null
  name: string
}

interface CableLike {
  id: string
  a: CableSide | null
  b: CableSide | null
}

export type LldpScope = 'intra-rack' | 'inter-rack' | 'external'

export interface LldpCableSegment {
  id: string
  localDeviceName: string
  localInterface: string
  remoteDeviceName: string
  remoteInterface: string
  localRackId: string
  remoteRackId: string | null
  scope: LldpScope
}

/**
 * Canonical port key for matching documented SoT cables against live collector LLDP/IGP
 * ports: strips Junos `.unit` suffixes, lowercases (`ethernet13` === `Ethernet13`), and
 * strips Arista EOS fixed-port lane-1 `/1` suffixes (`Ethernet49/1` === `ethernet49`).
 * Idempotent (`f(f(x)) === f(x)`); modular 3-part ports (`Ethernet2/1/1`) and non-Ethernet
 * ports (`et-0/0/1`, `xe-0/0/1`, `Gi1/0/1`) keep their slot/port numbers intact.
 */
export function canonicalPortName(name: string): string {
  return name
    .replace(/\.\d+$/, '')
    .toLowerCase()
    .replace(/^(ethernet\d+)\/1$/, '$1')
}

/**
 * Resolve an LLDP-reported hostname to a known device key. LLDP often reports
 * '<site>-<pod>-<name>.<domain>' while the SoT names the device just '<name>'
 * (e.g. 'site1-pod1-lf901.example.net' vs NetBox 'lf901'), so after
 * an exact short-name match, fall back to a '-<name>' suffix match.
 */
// ponytail: linear scan per neighbor; index the keys if sites grow past ~10k devices
export function resolveRemote(hostname: string, locations: Record<string, unknown>): string {
  const s = shortName(hostname)
  if (locations[s]) return s
  for (const key in locations) if (s.endsWith(`-${key}`)) return key
  return s
}

/**
 * Convert per-device LLDP answers into drawable cable segments:
 * - links already documented as NetBox cables are suppressed,
 * - the same physical link reported from both ends collapses to one segment,
 * - scope tells the renderer where the segment belongs.
 */
export function lldpToSegments(
  lldpByDevice: Record<string, Record<string, LldpNeighbor[]>>,
  deviceLocations: Record<string, RackLocation>,
  documentedCables: CableLike[],
): LldpCableSegment[] {
  // documented links indexed by (device|canonicalPortName) of either side
  const documented = new Set<string>()
  for (const c of documentedCables) {
    if (c.a?.deviceName) documented.add(`${shortName(c.a.deviceName)}|${canonicalPortName(c.a.name)}`)
    if (c.b?.deviceName) documented.add(`${shortName(c.b.deviceName)}|${canonicalPortName(c.b.name)}`)
  }

  const segments: LldpCableSegment[] = []
  const seenLinks = new Set<string>()

  for (const [localDeviceName, byInterface] of Object.entries(lldpByDevice)) {
    const localLoc = deviceLocations[shortName(localDeviceName)]
    if (!localLoc) continue
    for (const [localInterface, neighbors] of Object.entries(byInterface)) {
      if (documented.has(`${shortName(localDeviceName)}|${canonicalPortName(localInterface)}`)) continue
      for (const n of neighbors) {
        const remoteName = resolveRemote(n.hostname, deviceLocations)

        // canonical key so A→B and B→A collapse into one link
        const endA = `${shortName(localDeviceName)}|${canonicalPortName(localInterface)}`
        const endB = `${remoteName}|${canonicalPortName(n.port)}`
        const linkKey = [endA, endB].sort().join('~')
        if (seenLinks.has(linkKey)) continue
        seenLinks.add(linkKey)

        const remoteLoc = deviceLocations[remoteName] ?? null
        const scope: LldpScope = !remoteLoc
          ? 'external'
          : remoteLoc.rackId === localLoc.rackId
            ? 'intra-rack'
            : 'inter-rack'

        segments.push({
          id: `lldp:${shortName(localDeviceName)}:${localInterface}`,
          localDeviceName: shortName(localDeviceName),
          localInterface,
          remoteDeviceName: remoteName,
          remoteInterface: n.port,
          localRackId: localLoc.rackId,
          remoteRackId: remoteLoc?.rackId ?? null,
          scope,
        })
      }
    }
  }
  return segments
}
