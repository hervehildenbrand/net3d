/**
 * Server-side topology join: resolves system-ids and router-ids to device names
 * and emits flat TopologyFact[]. No id, chassis or IP ever leaves this module.
 */
import {
  buildDeviceNameIndex,
  canonicalPortName,
  resolveDeviceName,
  safeName,
  shortName,
  type TopologyFact,
  type TopologyCable,
  type CollectorTopology,
} from '@net3d/shared'
import { redactIpAddresses } from './netstatex-metrics'

// ─────────────────────────────────────────────────────────────────────────────
// Collector DTO types (private to this module)
// ─────────────────────────────────────────────────────────────────────────────

interface LinkEndDTO {
  device: string | null
  interface: string | null
  chassis_id: string | null
  port_id: string | null
  system_name: string | null
}

interface LinkDTO {
  a: LinkEndDTO
  b: LinkEndDTO
  state: 'PRESENT' | 'REMOVED'
  confirmed: boolean
}

interface IsisAdjacencyDTO {
  device: string
  interface: string
  level: number
  system_id: string
  state: string
  neighbor_hostname: string | null
  up_since?: string | null
  telemetry_state: string
}

interface IsisLsdbSourceDTO {
  device: string
  telemetry_state: string
}

interface PrefixSidDTO {
  prefix: string
  index: number
  label: number | null
  flags: string[]
  algorithm: number
}

interface AdjSidDTO {
  value: number
  label: number | null
  flags: string[]
  weight: number
}

interface IsisLsdbNodeDTO {
  level: number
  system_id: string
  hostname: string | null
  router_id: string | null
  srgb: { base: number; range: number }[]
  prefix_sids: PrefixSidDTO[]
}

interface IsisLsdbLinkEndDTO {
  system_id: string
  hostname: string | null
  metric: number | null
  adj_sids: AdjSidDTO[]
}

interface IsisLsdbLinkDTO {
  level: number
  two_way: boolean
  a: IsisLsdbLinkEndDTO
  b: IsisLsdbLinkEndDTO
}

interface IsisTopologyDTO {
  sources: IsisLsdbSourceDTO[]
  nodes: IsisLsdbNodeDTO[]
  links: IsisLsdbLinkDTO[]
}

interface OspfAdjacencyDTO {
  device: string
  network_instance?: string
  interface: string
  area: string
  neighbor_router_id: string
  remote_address?: string | null
  designated_router?: string | null
  backup_designated_router?: string | null
  state: string
  telemetry_state: string
}

export interface RawTopologyData {
  links: LinkDTO[]
  isisAdjacencies: IsisAdjacencyDTO[]
  isisTopology: IsisTopologyDTO
  ospfAdjacencies: OspfAdjacencyDTO[]
}

// ─────────────────────────────────────────────────────────────────────────────
// Id map for system-id -> device name resolution
// ─────────────────────────────────────────────────────────────────────────────

interface IdMapEntry {
  candidates: Set<string>
}

interface SystemNameIndex {
  knownDevices: Set<string>
  sysNameToDevices: Map<string, Set<string>>
}

/**
 * Index canonical collector device names and their LLDP-advertised short system names.
 * On EOS switches, inventory / netstatex uses short names (e.g. `bl411`) while LLDP
 * and the IS-IS Dynamic Hostname TLV advertise `<site>-<pod>-bl411`.
 */
function buildSystemNameIndex(
  links: LinkDTO[],
  isisAdjacencies: IsisAdjacencyDTO[],
): SystemNameIndex {
  const knownDevices = new Set<string>()
  const sysNameToDevices = new Map<string, Set<string>>()

  for (const link of links) {
    if (link.state !== 'PRESENT') continue
    for (const end of [link.a, link.b]) {
      if (!end.device) continue
      knownDevices.add(end.device)
      if (end.system_name) {
        const key = shortName(end.system_name)
        let set = sysNameToDevices.get(key)
        if (!set) {
          set = new Set()
          sysNameToDevices.set(key, set)
        }
        set.add(end.device)
      }
    }
  }
  for (const adj of isisAdjacencies) {
    knownDevices.add(adj.device)
  }

  return { knownDevices, sysNameToDevices }
}

/**
 * Map an LSDB Dynamic Hostname TLV to its canonical monitored collector device name when
 * uniquely identified by a monitored device's own LLDP system_name or exact short name.
 */
function canonicalLsdbHostname(
  hostname: string | null,
  index: SystemNameIndex,
): string | null {
  if (!hostname) return null
  if (index.knownDevices.has(hostname)) return hostname

  const key = shortName(hostname)
  const bySysName = index.sysNameToDevices.get(key)
  if (bySysName && bySysName.size === 1) {
    return [...bySysName][0]!
  }

  let ciMatch: string | null = null
  for (const dev of index.knownDevices) {
    if (dev.toLowerCase() === key) {
      if (ciMatch !== null) return hostname
      ciMatch = dev
    }
  }
  return ciMatch ?? hostname
}

function buildIdMap(
  links: LinkDTO[],
  isisAdjacencies: IsisAdjacencyDTO[],
  lsdbNodes: IsisLsdbNodeDTO[],
  lsdbLive: boolean,
  nameIndex: SystemNameIndex,
): Map<string, IdMapEntry> {
  const idMap = new Map<string, IdMapEntry>()

  const addCandidate = (systemId: string, deviceName: string) => {
    let entry = idMap.get(systemId)
    if (!entry) {
      entry = { candidates: new Set() }
      idMap.set(systemId, entry)
    }
    entry.candidates.add(deviceName)
  }

  // Build indices for LLDP coincidence check
  // linkIndex: (device, canonicalPortName) -> array of links on that port
  const linkIndex = new Map<string, LinkDTO[]>()
  for (const link of links) {
    if (link.state !== 'PRESENT') continue
    if (link.a.device) {
      const key = `${link.a.device}|${canonicalPortName(link.a.interface ?? '')}`
      const arr = linkIndex.get(key) ?? []
      arr.push(link)
      linkIndex.set(key, arr)
    }
    if (link.b.device) {
      const key = `${link.b.device}|${canonicalPortName(link.b.interface ?? '')}`
      const arr = linkIndex.get(key) ?? []
      arr.push(link)
      linkIndex.set(key, arr)
    }
  }

  // adjIndex: (device, canonicalPortName) -> array of neighbour system_ids
  const adjIndex = new Map<string, Set<string>>()
  for (const adj of isisAdjacencies) {
    const key = `${adj.device}|${canonicalPortName(adj.interface)}`
    const set = adjIndex.get(key) ?? new Set()
    set.add(adj.system_id)
    adjIndex.set(key, set)
  }

  // LLDP coincidence: for each adjacency, check if port has exactly one PRESENT link
  // with a monitored far end, exactly one distinct neighbour id across its units,
  // and the far port carries an adjacency itself.
  for (const adj of isisAdjacencies) {
    const portKey = `${adj.device}|${canonicalPortName(adj.interface)}`
    const linksOnPort = linkIndex.get(portKey) ?? []
    const monitoredLinks = linksOnPort.filter(l => {
      // Find the "other" end of the link from this device's perspective
      if (l.a.device === adj.device) return l.b.device !== null
      if (l.b.device === adj.device) return l.a.device !== null
      return false
    })

    // Exactly one PRESENT link with a monitored far end
    if (monitoredLinks.length !== 1) continue

    // Exactly one distinct neighbour id across all units of this base interface
    const neighbourIds = adjIndex.get(portKey)
    if (!neighbourIds || neighbourIds.size !== 1) continue

    const link = monitoredLinks[0]!
    // Find the far end and check it carries an adjacency
    const isASide = link.a.device === adj.device
    const farDevice = isASide ? link.b.device : link.a.device
    const farIface = isASide ? link.b.interface : link.a.interface
    if (!farDevice || !farIface) continue

    const farPortKey = `${farDevice}|${canonicalPortName(farIface)}`
    const farAdjs = adjIndex.get(farPortKey)
    if (!farAdjs || farAdjs.size === 0) continue

    // LLDP coincidence holds: add candidate
    addCandidate(adj.system_id, farDevice)
  }

  // LSDB hostname resolution (only when live)
  if (lsdbLive) {
    for (const node of lsdbNodes) {
      if (!node.hostname) continue
      let resolved = canonicalLsdbHostname(node.hostname, nameIndex) ?? node.hostname
      // If LLDP coincidence already identified a single monitored device `d` for this
      // system_id and the LSDB dynamic hostname is `<prefix>-<d>` (even without LLDP
      // system_name), reconcile instead of flagging a false conflict.
      const existing = idMap.get(node.system_id)
      if (existing && existing.candidates.size === 1) {
        const [lldpDev] = existing.candidates
        if (lldpDev && shortName(resolved).endsWith(`-${lldpDev.toLowerCase()}`)) {
          resolved = lldpDev
        }
      }
      addCandidate(node.system_id, resolved)
    }
  }

  // ponytail: no address join — neighbour addresses are not matched to devices;
  // add it for LLDP-less links once the LSDB is on.

  return idMap
}

function resolveSystemId(systemId: string, idMap: Map<string, IdMapEntry>): string | null {
  const entry = idMap.get(systemId)
  if (!entry) return null
  if (entry.candidates.size !== 1) return null // conflict
  return [...entry.candidates][0]!
}

// ─────────────────────────────────────────────────────────────────────────────
// Far-end name resolution for unmonitored LLDP neighbours
// ─────────────────────────────────────────────────────────────────────────────

function farName(
  systemName: string | null,
  chassisId: string | null,
  chassisToName: Map<string, string>,
  nameCounts: Map<string, number>,
): string {
  const name = safeName(systemName) ?? 'unnamed'
  if (!chassisId) return name

  const chassisKey = chassisId.toLowerCase()

  // If this chassis was seen before, return its assigned name
  const existing = chassisToName.get(chassisKey)
  if (existing !== undefined) return existing

  // New chassis: assign a name (first occurrence gets no suffix, subsequent get #2, #3, ...)
  const count = nameCounts.get(name) ?? 0
  nameCounts.set(name, count + 1)
  const assignedName = count === 0 ? name : `${name}#${count + 1}`
  chassisToName.set(chassisKey, assignedName)
  return assignedName
}

// ─────────────────────────────────────────────────────────────────────────────
// Main join
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Join collector LLDP, IS-IS, OSPF and SR data into flat TopologyFacts.
 * Returns { facts, nodeSids } (circuits is added by scopeTopology).
 */
export function resolveTopology(raw: RawTopologyData): Pick<CollectorTopology, 'facts' | 'nodeSids'> {
  const facts: TopologyFact[] = []
  const nodeSids: Record<string, number> = {}

  const { links, isisAdjacencies, isisTopology, ospfAdjacencies } = raw
  const lsdbLive = isisTopology.sources.some(s => s.telemetry_state === 'LIVE')

  // Build system-name index & id map for system-id -> canonical collector device resolution
  const nameIndex = buildSystemNameIndex(links, isisAdjacencies)
  const idMap = buildIdMap(links, isisAdjacencies, isisTopology.nodes, lsdbLive, nameIndex)

  // Track chassis ids for distinct far-end naming
  // Sort links by (a.device, a.interface, chassis_id) for deterministic ordering
  const sortedLinks = [...links]
    .filter(l => l.state === 'PRESENT')
    .sort((x, y) => {
      const ax = `${x.a.device ?? ''}|${x.a.interface ?? ''}|${x.b.chassis_id ?? ''}`
      const bx = `${y.a.device ?? ''}|${y.a.interface ?? ''}|${y.b.chassis_id ?? ''}`
      return ax.localeCompare(bx)
    })

  // Maps for tracking distinct chassis with same system_name
  const chassisToName = new Map<string, string>()
  const nameCounts = new Map<string, number>()

  // Per-(device, canonicalPort) LLDP peers used by Phase 4 to resolve P2P OSPF remotes.
  const lldpPeersByPort = new Map<string, Map<string, string | null>>()
  const recordLldpPeer = (device: string, iface: string, peer: string, peerIface: string | null) => {
    const key = `${device}|${canonicalPortName(iface)}`
    let peers = lldpPeersByPort.get(key)
    if (!peers) {
      peers = new Map()
      lldpPeersByPort.set(key, peers)
    }
    const prev = peers.get(peer)
    if (prev === undefined) peers.set(peer, peerIface)
    else if (prev !== peerIface) peers.set(peer, null)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 1: Physical links from collector /links
  // ─────────────────────────────────────────────────────────────────────────
  for (const link of sortedLinks) {
    // Emit from a side
    if (link.a.device && link.a.interface) {
      let remote: string | null
      let remoteIface: string | null

      if (link.b.device) {
        remote = link.b.device
        remoteIface = link.b.interface
      } else {
        remote = farName(link.b.system_name, link.b.chassis_id, chassisToName, nameCounts)
        remoteIface = safeName(link.b.port_id)
      }

      if (link.b.device || safeName(link.b.system_name) !== null) {
        recordLldpPeer(link.a.device, link.a.interface, remote, remoteIface)
      } else {
        // Unnamed / IP-only LLDP peer still shares the physical port and must trigger
        // multi-peer ambiguity if a named peer also appears on the same port.
        recordLldpPeer(
          link.a.device,
          link.a.interface,
          `\0unnamed:${link.b.chassis_id || link.b.port_id || '?'}`,
          null,
        )
      }
      if (link.b.device && link.b.interface) {
        recordLldpPeer(link.b.device, link.b.interface, link.a.device, link.a.interface)
      }

      facts.push({
        layer: 'physical',
        device: link.a.device,
        iface: link.a.interface,
        remote,
        remoteIface,
        up: true, // PRESENT -> up
        label: '',
        ...(link.b.device && link.confirmed === false ? { unconfirmed: true } : {}),
      })
    }
  }

  // The metric each router advertises toward a neighbour, from a LIVE LSDB (L2 over L1).
  // Junos keeps one neighbour entry per router pair, so parallel links share one metric.
  const metricOf = new Map<string, { metric: number; level: number }>()
  const oneWayOf = new Set<string>()
  if (lsdbLive) {
    for (const link of isisTopology.links) {
      const a = resolveSystemId(link.a.system_id, idMap) ?? canonicalLsdbHostname(link.a.hostname, nameIndex)
      const b = resolveSystemId(link.b.system_id, idMap) ?? canonicalLsdbHostname(link.b.hostname, nameIndex)
      if (!a || !b) continue
      if (link.two_way === false) {
        oneWayOf.add(`${a}>${b}`)
        oneWayOf.add(`${b}>${a}`)
      }
      for (const [from, to, metric] of [[a, b, link.a.metric], [b, a, link.b.metric]] as const) {
        const prev = metricOf.get(`${from}>${to}`)
        if (metric === null || (prev && prev.level >= link.level)) continue
        metricOf.set(`${from}>${to}`, { metric, level: link.level })
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 2: IS-IS adjacencies
  // ─────────────────────────────────────────────────────────────────────────
  for (const adj of isisAdjacencies) {
    if (adj.state === 'REMOVED') continue

    const remote = resolveSystemId(adj.system_id, idMap)
    const stale = adj.telemetry_state === 'STALE'
    const down = adj.state !== 'UP'
    const up = !down && !stale
    const level = `L${adj.level}`
    let label = `${level} ${adj.state}`
    if (stale) {
      label += ' stale'
    }

    const pairKey = remote ? `${adj.device}>${remote}` : ''
    facts.push({
      layer: 'isis',
      device: adj.device,
      iface: adj.interface,
      remote,
      remoteIface: null,
      up,
      ...(down ? { down: true } : {}),
      ...(stale ? { stale: true } : {}),
      label,
      metric: remote ? (metricOf.get(pairKey)?.metric ?? null) : null,
      ...(adj.up_since ? { upSince: adj.up_since } : {}),
      ...(remote && oneWayOf.has(pairKey) ? { oneWay: true } : {}),
    })
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 3: LSDB (SR) - only when a source is LIVE
  // ─────────────────────────────────────────────────────────────────────────
  if (lsdbLive) {
    // Node SIDs: NODE prefix SID, algorithm 0, lowest prefix, non-null label
    for (const node of isisTopology.nodes) {
      const hostname = resolveSystemId(node.system_id, idMap) ?? canonicalLsdbHostname(node.hostname, nameIndex)
      if (!hostname) continue

      const nodePrefixSid = node.prefix_sids
        .filter(ps => ps.flags.includes('NODE') && ps.algorithm === 0 && ps.label !== null)
        .sort((a, b) => a.prefix.localeCompare(b.prefix))[0]

      if (nodePrefixSid?.label !== null && nodePrefixSid !== undefined) {
        nodeSids[hostname] = nodePrefixSid.label!
      }
    }

    // SR pair facts: one per device pair (L2 preferred)
    // Group LSDB links by device pair
    const pairFacts = new Map<string, { a: string; b: string; adjSidA: number; adjSidB: number; level: number }>()

    for (const link of isisTopology.links) {
      const aHostname = resolveSystemId(link.a.system_id, idMap) ?? canonicalLsdbHostname(link.a.hostname, nameIndex)
      const bHostname = resolveSystemId(link.b.system_id, idMap) ?? canonicalLsdbHostname(link.b.hostname, nameIndex)
      if (!aHostname || !bHostname) continue

      const pairKey = aHostname < bHostname ? `${aHostname}~${bHostname}` : `${bHostname}~${aHostname}`
      const existing = pairFacts.get(pairKey)

      // L2 preferred over L1
      if (existing && existing.level >= link.level) continue

      // Get adj-SIDs (label ?? value)
      const aAdjSid = link.a.adj_sids?.[0]
      const bAdjSid = link.b.adj_sids?.[0]
      const adjSidA = aAdjSid?.label ?? aAdjSid?.value ?? 0
      const adjSidB = bAdjSid?.label ?? bAdjSid?.value ?? 0

      pairFacts.set(pairKey, {
        a: aHostname < bHostname ? aHostname : bHostname,
        b: aHostname < bHostname ? bHostname : aHostname,
        adjSidA: aHostname < bHostname ? adjSidA : adjSidB,
        adjSidB: aHostname < bHostname ? adjSidB : adjSidA,
        level: link.level,
      })
    }

    for (const pair of pairFacts.values()) {
      facts.push({
        layer: 'sr',
        device: pair.a,
        iface: null,
        remote: pair.b,
        remoteIface: null,
        up: true,
        label: `adj-SID ${pair.adjSidA}/${pair.adjSidB}`,
      })
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 4: OSPF adjacencies
  // ─────────────────────────────────────────────────────────────────────────
  const ospfNeighborsByIface = new Map<string, Set<string>>()
  for (const adj of ospfAdjacencies) {
    if (adj.state === 'REMOVED') continue
    const key = `${adj.device}|${adj.interface}`
    let set = ospfNeighborsByIface.get(key)
    if (!set) {
      set = new Set()
      ospfNeighborsByIface.set(key, set)
    }
    set.add(adj.neighbor_router_id)
  }

  for (const adj of ospfAdjacencies) {
    if (adj.state === 'REMOVED') continue

    // Resolve remote via unambiguous physical LLDP only on non-subinterface P2P ports
    // with a single OSPF neighbor and a single LLDP peer. VLAN subinterfaces (e.g.
    // TenGigE0/0/0/14.3001) and SVIs (e.g. Vlan4093) traverse L2 switches and must stay unresolved (null).
    let remote: string | null = null
    let remoteIface: string | null = null
    const isLogicalOrSubinterface =
      /\.\d+$/.test(adj.interface) || /^(?:vlan|irb|bvi|loopback|lo(?:\d|$)|null)/i.test(adj.interface)
    if (!isLogicalOrSubinterface && ospfNeighborsByIface.get(`${adj.device}|${adj.interface}`)?.size === 1) {
      const peers = lldpPeersByPort.get(`${adj.device}|${canonicalPortName(adj.interface)}`)
      if (peers && peers.size === 1) {
        const entry = peers.entries().next().value
        if (entry && !entry[0].startsWith('\0unnamed:')) {
          ;[remote, remoteIface] = entry
        }
      }
    }

    const stale = adj.telemetry_state === 'STALE'
    const down = adj.state !== 'FULL' && adj.state !== 'TWO_WAY'
    const up = !down && !stale

    // Convert dotted-quad area to integer
    let areaLabel: string
    if (adj.area.includes('.')) {
      // Dotted-quad format: "0.0.0.10" -> 10
      const parts = adj.area.split('.').map(p => parseInt(p, 10))
      const areaInt = parts.reduce((acc, p) => acc * 256 + p, 0)
      areaLabel = String(areaInt)
    } else {
      areaLabel = adj.area
    }

    const vrfRaw = adj.network_instance?.trim()
    const vrf = vrfRaw && vrfRaw.toUpperCase() !== 'DEFAULT' ? redactIpAddresses(vrfRaw) : null
    let label = `area ${areaLabel} ${adj.state}${vrf ? ` (${vrf})` : ''}`
    if (stale) {
      label += ' stale'
    }

    facts.push({
      layer: 'ospf',
      device: adj.device,
      iface: adj.interface,
      remote,
      remoteIface,
      up,
      ...(down ? { down: true } : {}),
      ...(stale ? { stale: true } : {}),
      label,
    })
  }

  // Sort facts for deterministic output (constraint: pure functions are deterministic)
  facts.sort((a, b) => {
    const ka = `${a.layer}|${a.device}|${a.iface ?? ''}|${a.remote ?? ''}|${a.remoteIface ?? ''}|${a.label}`
    const kb = `${b.layer}|${b.device}|${b.iface ?? ''}|${b.remote ?? ''}|${b.remoteIface ?? ''}|${b.label}`
    return ka.localeCompare(kb)
  })

  return { facts, nodeSids }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scoping: filter topology to site or backbone
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Scope topology facts and circuits for a site or backbone view.
 * - site (non-null): keep facts where device OR remote is in the site, plus
 *   circuits with an end in the site.
 * - backbone (site === null): keep facts where both ends are known devices in
 *   DIFFERENT sites, plus all circuits.
 */
export function scopeTopology(
  topology: Pick<CollectorTopology, 'facts' | 'nodeSids'>,
  circuits: TopologyCable[],
  deviceSite: Record<string, string>,
  site: string | null,
): CollectorTopology {
  const { facts, nodeSids } = topology
  const nameIndex = buildDeviceNameIndex(Object.entries(deviceSite))
  const resolveRemoteDevice = (remote: string | null): string | null =>
    remote ? resolveDeviceName(remote, nameIndex, null) : null

  let scopedFacts: TopologyFact[]
  let scopedCircuits: TopologyCable[]
  const scopedSids: Record<string, number> = {}

  if (site !== null) {
    // Site scope: keep facts touching the site
    scopedFacts = facts.filter(f => {
      const deviceInSite = deviceSite[f.device] === site
      const remoteDev = resolveRemoteDevice(f.remote)
      const remoteInSite = remoteDev !== null && deviceSite[remoteDev] === site
      return deviceInSite || remoteInSite
    })

    // Circuits with an end in the site
    scopedCircuits = circuits.filter(c => {
      const aInSite = c.a?.deviceName && deviceSite[c.a.deviceName] === site
      const bInSite = c.b?.deviceName && deviceSite[c.b.deviceName] === site
      return aInSite || bInSite
    })

    // nodeSids for devices in facts
    for (const f of scopedFacts) {
      if (nodeSids[f.device] !== undefined) {
        scopedSids[f.device] = nodeSids[f.device]!
      }
      const remoteDev = resolveRemoteDevice(f.remote)
      if (remoteDev && nodeSids[remoteDev] !== undefined) {
        scopedSids[remoteDev] = nodeSids[remoteDev]!
      }
    }
  } else {
    // Backbone scope: keep facts where both ends are known and in different sites
    scopedFacts = facts.filter(f => {
      const remoteDev = resolveRemoteDevice(f.remote)
      if (remoteDev === null) return false
      const deviceSiteName = deviceSite[f.device]
      const remoteSiteName = deviceSite[remoteDev]
      // Both must be known and in different sites
      return deviceSiteName !== undefined && remoteSiteName !== undefined && deviceSiteName !== remoteSiteName
    })

    // All circuits for backbone
    scopedCircuits = circuits

    // nodeSids for inter-site devices
    for (const f of scopedFacts) {
      if (nodeSids[f.device] !== undefined) {
        scopedSids[f.device] = nodeSids[f.device]!
      }
      const remoteDev = resolveRemoteDevice(f.remote)
      if (remoteDev && nodeSids[remoteDev] !== undefined) {
        scopedSids[remoteDev] = nodeSids[remoteDev]!
      }
    }
  }

  return { facts: scopedFacts, nodeSids: scopedSids, circuits: scopedCircuits }
}
