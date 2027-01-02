import { shortName } from './devices'
import { canonicalPortName, resolveRemote } from './lldpcables'
import { isNetworkPortEnd } from './ports'

export interface LldpNeighbor {
  hostname: string
  port: string
}

/** GET /api/sites/:site/lldp — a whole site's LLDP in one answer. */
export interface SiteLldp {
  /** Answers keyed by device NAME (matches cable terminations). */
  devices: Record<string, Record<string, LldpNeighbor[]>>
  /** Device ids still being fetched via NAPALM. */
  pending: string[]
  /** Device ids whose NAPALM fetch failed recently. */
  failed: string[]
  /** Number of target devices. */
  total: number
}

interface CableSide {
  deviceName: string | null
  name: string
  termType?: string
}

interface CableLike {
  id: string
  a: CableSide | null
  b: CableSide | null
}

export interface LldpMatch {
  cableId: string
  localInterface: string
  neighbor: string
  neighborPort: string
}

export interface LldpPortMismatch {
  cableId: string
  localInterface: string
  neighbor: string
  /** The port the neighbour reports over LLDP. */
  neighborPort: string
  /** The port the inventory documents on that neighbour. */
  documentedPort: string
}

export interface LldpOnly {
  localInterface: string
  neighbor: string
  neighborPort: string
}

export interface CableOnly {
  cableId: string
  localInterface: string
  documentedNeighbor: string | null
}

export interface LldpDiffResult {
  matches: LldpMatch[]
  portMismatches: LldpPortMismatch[]
  lldpOnly: LldpOnly[]
  cableOnly: CableOnly[]
}

/** True only when both names are of the same kind and differ. */
export function portsConflict(documented: string, seen: string): boolean {
  const a = canonicalPortName(documented)
  const b = canonicalPortName(seen)
  if (!a || !b || a === b) return false
  const kindA = /^\D*/.exec(a)?.[0] ?? ''
  const kindB = /^\D*/.exec(b)?.[0] ?? ''
  if (!kindA || !kindB || kindA !== kindB) return false
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a]
  // Junos channel suffix (e.g. et-0/0/7:0) against its documented parent (et-0/0/7) cannot be judged.
  if (longer.startsWith(`${shorter}:`) && /^\d+$/.test(longer.slice(shorter.length + 1))) return false
  return true
}

/**
 * Compare LLDP-discovered neighbors against NetBox-documented cables for one device. Port and device
 * names follow the same rules as the site-wide cabling (lldpToSegments): NetBox `ethernet49` is the
 * switch's `Ethernet49/1`, and a neighbour reporting `<site>-<pod>-lf901` is NetBox `lf901`.
 */
export function lldpDiff(
  lldp: Record<string, LldpNeighbor[]>,
  cables: CableLike[],
  deviceName: string,
): LldpDiffResult {
  const matches: LldpMatch[] = []
  const portMismatches: LldpPortMismatch[] = []
  const cableOnly: CableOnly[] = []
  const neighborsByPort = new Map<string, LldpNeighbor[]>()
  for (const [port, neighbors] of Object.entries(lldp)) {
    const key = canonicalPortName(port)
    neighborsByPort.set(key, [...(neighborsByPort.get(key) ?? []), ...neighbors])
  }

  for (const c of cables) {
    const local = [c.a, c.b].find((s) => s?.deviceName === deviceName)
    // Console/power runs never show up in LLDP: leave them out of the audit. (mgmt ports DO speak LLDP.)
    if (!local || !isNetworkPortEnd(local)) continue
    const remote = c.a === local ? c.b : c.a
    const remoteName = remote?.deviceName ? shortName(remote.deviceName) : null
    const candidates = remoteName
      ? (neighborsByPort
          .get(canonicalPortName(local.name))
          ?.filter((n) => resolveRemote(n.hostname, { [remoteName]: true }) === remoteName) ?? [])
      : []
    const documentedPort = remote?.name ?? ''
    const match = candidates.find((n) => !portsConflict(documentedPort, n.port))
    if (match) {
      matches.push({
        cableId: c.id,
        localInterface: local.name,
        neighbor: match.hostname,
        neighborPort: match.port,
      })
    } else if (candidates.length > 0) {
      const first = candidates[0]!
      portMismatches.push({
        cableId: c.id,
        localInterface: local.name,
        neighbor: first.hostname,
        neighborPort: first.port,
        documentedPort,
      })
    } else {
      cableOnly.push({
        cableId: c.id,
        localInterface: local.name,
        // circuit ends have no device — fall back to the circuit id
        documentedNeighbor: remote?.deviceName ?? remote?.name ?? null,
      })
    }
  }

  const lldpOnly: LldpOnly[] = []
  for (const [localInterface, neighbors] of Object.entries(lldp)) {
    const portKey = canonicalPortName(localInterface)
    for (const n of neighbors) {
      const documented = [...matches, ...portMismatches].some(
        (m) =>
          canonicalPortName(m.localInterface) === portKey &&
          shortName(m.neighbor) === shortName(n.hostname),
      )
      if (!documented) {
        lldpOnly.push({ localInterface, neighbor: n.hostname, neighborPort: n.port })
      }
    }
  }

  return { matches, portMismatches, lldpOnly, cableOnly }
}
