import {
  compactCount,
  safeName,
  type LogicalGraph,
  type SiteFabricIndex,
  type SiteFabricIndexDevice,
} from '@net3d/shared'

export type FabricProtocol = 'ospf' | 'bgp' | 'evpn' | 'vxlan'

export type FabricHighlightFilter =
  | { kind: 'vrf'; value: string }
  | { kind: 'vni'; value: number }
  | { kind: 'vlan'; value: string }
  | { kind: 'esi'; value: string }
  | { kind: 'protocol'; value: FabricProtocol }
  | { kind: 'faults' }
  | null

export interface FabricNodeBadge {
  label: string
  tone: 'ok' | 'warn' | 'crit' | 'accent'
}

export interface FabricHighlightResult {
  /** Keyed by LogicalNode.id (which equals device name for site switches; also matches node.name). */
  matchedDevices: Map<string, FabricNodeBadge>
  /** Spine-tier node IDs bridging 2+ matched nodes via graph edges (stay un-dimmed without badges). */
  bridgingNodes: Set<string>
  /** Edge IDs connecting matched switches directly OR bridging matched switches through intermediate spines. */
  matchedEdgeIds: Set<string>
  summary: string
}

export interface FabricSearchOption {
  filter: NonNullable<FabricHighlightFilter>
  label: string
  meta: string
  hasFault: boolean
}

const PROTOCOL_ORDER: readonly FabricProtocol[] = ['evpn', 'vxlan', 'bgp', 'ospf']

/** Format switch count with singular/plural noun. */
export function formatSwitchCount(n: number): string {
  return `${n} ${n === 1 ? 'switch' : 'switches'}`
}

/** True when a non-stale VXLAN interface is not UP or reports a down VNI. */
export function isVxlanFault(vxlan: NonNullable<SiteFabricIndexDevice['vxlan']>): boolean {
  if (vxlan.stale) return false
  const oper = vxlan.operState?.trim()
  return (Boolean(oper) && oper!.toUpperCase() !== 'UP') || vxlan.vniDownCount > 0
}

/**
 * Highest-priority non-stale fabric fault badge for a device, or null when healthy/stale/absent.
 * Priority: VXLAN! > EVPN! > BGP! > OSPF!
 */
export function deviceFabricFaultBadge(dev: SiteFabricIndexDevice | undefined): FabricNodeBadge | null {
  if (!dev) return null
  if (dev.vxlan && isVxlanFault(dev.vxlan)) return { label: 'VXLAN!', tone: 'crit' }
  if (dev.evpn && !dev.evpn.stale && dev.evpn.esiDownCount > 0) return { label: 'EVPN!', tone: 'crit' }
  if (dev.bgp && !dev.bgp.stale && dev.bgp.down > 0) return { label: 'BGP!', tone: 'warn' }
  if (dev.ospf && !dev.ospf.stale && dev.ospf.down > 0) return { label: 'OSPF!', tone: 'warn' }
  return null
}

/** Format concise, IP-redacted single-line fabric rows for node hover tooltips. */
export function formatFabricTooltipRows(
  dev: SiteFabricIndexDevice | undefined,
  badge?: FabricNodeBadge | null,
): string[] {
  const rows: string[] = []
  if (badge) rows.push(`Fabric: ${badge.label}`)
  if (!dev) return rows
  if (dev.bgp) {
    const b = dev.bgp
    rows.push(
      `BGP: ${b.established}/${b.total} est${b.evpnTotal > 0 ? ` · EVPN ${b.evpnEstablished}/${b.evpnTotal}` : ''}${b.prefixesReceived != null ? ` · ${compactCount(b.prefixesReceived)} pfx` : ''}${b.down > 0 ? ` · ${b.down} down` : ''}${b.stale ? ' (stale)' : ''}`,
    )
  }
  if (dev.evpn) {
    const e = dev.evpn
    rows.push(
      `EVPN: ${e.eviCount} EVIs · ${e.l2VniCount} L2 / ${e.l3VniCount} L3${e.esiCount > 0 ? ` · ${e.esiCount} ESIs${e.esiDownCount > 0 ? ` (${e.esiDownCount} down)` : ''}` : ''}${e.stale ? ' (stale)' : ''}`,
    )
  }
  if (dev.vxlan) {
    const v = dev.vxlan
    const ifaceLabel = safeName(v.interface) ?? 'Vxlan1'
    const operLabel = safeName(v.operState) ?? '—'
    rows.push(
      `VXLAN: ${ifaceLabel} ${operLabel} · ${v.l2VniCount} L2 / ${v.l3VniCount} L3 · ${v.remoteVtepCount} VTEPs${v.vniDownCount > 0 ? ` · ${v.vniDownCount} down` : ''}${v.stale ? ' (stale)' : ''}`,
    )
  }
  if (dev.ospf) {
    const o = dev.ospf
    rows.push(`OSPF: ${o.up}/${o.total} FULL${o.down > 0 ? ` · ${o.down} down` : ''}${o.stale ? ' (stale)' : ''}`)
  }
  return rows
}

function emptyResult(summary = ''): FabricHighlightResult {
  return {
    matchedDevices: new Map(),
    bridgingNodes: new Set(),
    matchedEdgeIds: new Set(),
    summary,
  }
}

/** Map every node id, node name and device name to its node id. */
export function buildNodeIdLookup(graph: LogicalGraph | null | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!graph) return map
  for (const node of graph.nodes) {
    map.set(node.id, node.id)
    map.set(node.name, node.id)
    if (node.device?.name) map.set(node.device.name, node.id)
  }
  return map
}

function populateMatchedEdges(
  graph: LogicalGraph | null | undefined,
  matchedDevices: Map<string, FabricNodeBadge>,
  bridgingNodes: Set<string>,
  matchedEdgeIds: Set<string>,
): void {
  if (!graph || matchedDevices.size === 0) return

  for (const edge of graph.edges) {
    if (matchedDevices.has(edge.a) && matchedDevices.has(edge.b)) {
      matchedEdgeIds.add(edge.id)
    }
  }

  const spineIds = new Set(graph.nodes.filter((n) => n.tier === 'spine').map((n) => n.id))
  for (const spineId of spineIds) {
    const neighbors = new Set<string>()
    const incidentEdges: string[] = []
    for (const edge of graph.edges) {
      let other: string | null = null
      if (edge.a === spineId) other = edge.b
      else if (edge.b === spineId) other = edge.a
      if (!other || other === spineId || !matchedDevices.has(other)) continue
      neighbors.add(other)
      incidentEdges.push(edge.id)
    }
    if (neighbors.size >= 2) {
      bridgingNodes.add(spineId)
      for (const edgeId of incidentEdges) matchedEdgeIds.add(edgeId)
    }
  }
}

/** Pure evaluator resolving a FabricHighlightFilter against the site fabric index and topology graph. */
export function evaluateFabricHighlight(
  filter: FabricHighlightFilter,
  index: SiteFabricIndex | null | undefined,
  graph: LogicalGraph | null | undefined,
): FabricHighlightResult {
  if (!filter || !index) return emptyResult()

  const nodeIdByDev = buildNodeIdLookup(graph)
  const resolveNodeId = (devName: string) => nodeIdByDev.get(devName) ?? devName
  const matchedDevices = new Map<string, FabricNodeBadge>()
  const bridgingNodes = new Set<string>()
  const matchedEdgeIds = new Set<string>()
  let summary = ''

  switch (filter.kind) {
    case 'vrf': {
      const target = filter.value.toLowerCase()
      const vrf = index.vrfs.find((v) => v.name.toLowerCase() === target)
      if (!vrf) return emptyResult(`VRF ${filter.value} · ${formatSwitchCount(0)}`)
      const bgpDownSet = new Set(vrf.bgpDownDevices)
      const l3VniEntry = vrf.l3Vni != null ? index.vnis.find((v) => v.vni === vrf.l3Vni) : undefined
      const l3DownSet = new Set(l3VniEntry?.downDevices ?? [])

      for (const dev of vrf.devices) {
        let badge: FabricNodeBadge
        if (l3DownSet.has(dev)) badge = { label: 'VNI DOWN', tone: 'crit' }
        else if (bgpDownSet.has(dev)) badge = { label: 'BGP DOWN', tone: 'warn' }
        else if (vrf.l3Vni != null) badge = { label: `VNI ${vrf.l3Vni}`, tone: 'accent' }
        else badge = { label: 'VRF', tone: 'accent' }
        matchedDevices.set(resolveNodeId(dev), badge)
      }
      summary = `VRF ${vrf.name}${vrf.l3Vni != null ? ` (L3 VNI ${vrf.l3Vni})` : ''} · ${formatSwitchCount(matchedDevices.size)}`
      break
    }

    case 'vni': {
      const vni = index.vnis.find((v) => v.vni === filter.value)
      if (!vni) return emptyResult(`VNI ${filter.value} · ${formatSwitchCount(0)}`)
      const downSet = new Set(vni.downDevices)
      for (const dev of vni.devices) {
        matchedDevices.set(
          resolveNodeId(dev),
          downSet.has(dev) ? { label: 'VNI DOWN', tone: 'crit' } : { label: 'VNI UP', tone: 'ok' },
        )
      }
      summary = `VNI ${vni.vni} (${vni.type.toUpperCase()}${vni.vlan ? ` · VLAN ${vni.vlan}` : ''}${vni.vrf ? ` · ${vni.vrf}` : ''}) · ${formatSwitchCount(matchedDevices.size)}`
      break
    }

    case 'vlan': {
      const target = filter.value.toLowerCase()
      const matchingVnis = index.vnis.filter((v) => v.vlan != null && v.vlan.toLowerCase() === target)
      for (const vni of matchingVnis) {
        const downSet = new Set(vni.downDevices)
        for (const dev of vni.devices) {
          const nodeId = resolveNodeId(dev)
          const prev = matchedDevices.get(nodeId)
          if (downSet.has(dev)) matchedDevices.set(nodeId, { label: 'VNI DOWN', tone: 'crit' })
          else if (!prev) matchedDevices.set(nodeId, { label: 'VNI UP', tone: 'ok' })
        }
      }
      summary = `VLAN ${filter.value} · ${formatSwitchCount(matchedDevices.size)}`
      break
    }

    case 'esi': {
      const target = filter.value.toLowerCase()
      const esi = index.esis.find((e) => e.esi.toLowerCase() === target)
      if (!esi) return emptyResult(`ESI ${filter.value} · ${formatSwitchCount(0)}`)
      for (const m of esi.members) {
        const nodeId = resolveNodeId(m.device)
        let badge: FabricNodeBadge
        if (!index.devices[m.device]?.evpn?.stale && m.operState && m.operState.trim().toUpperCase() !== 'UP') {
          badge = { label: 'ESI DOWN', tone: 'crit' }
        } else if (m.designatedForwarder === true) badge = { label: 'DF', tone: 'ok' }
        else if (m.designatedForwarder === false) badge = { label: 'NON-DF', tone: 'accent' }
        else badge = { label: 'ESI', tone: 'accent' }

        const prev = matchedDevices.get(nodeId)
        if (!prev || badge.tone === 'crit' || (prev.label !== 'ESI DOWN' && badge.label === 'DF')) {
          matchedDevices.set(nodeId, badge)
        }
      }
      summary = `ESI ${esi.esi} · ${formatSwitchCount(matchedDevices.size)}${esi.downCount > 0 ? ` (${esi.downCount} down)` : ''}`
      break
    }

    case 'protocol': {
      for (const [devName, dev] of Object.entries(index.devices)) {
        let badge: FabricNodeBadge | null = null
        if (filter.value === 'ospf' && dev.ospf) {
          const isFault = dev.ospf.down > 0 && !dev.ospf.stale
          badge = {
            label: isFault ? 'OSPF!' : `OSPF ${dev.ospf.up}/${dev.ospf.total}`,
            tone: isFault ? 'warn' : 'ok',
          }
        } else if (filter.value === 'bgp' && dev.bgp) {
          const isFault = dev.bgp.down > 0 && !dev.bgp.stale
          badge = {
            label: isFault ? 'BGP!' : `BGP ${dev.bgp.established}/${dev.bgp.total}`,
            tone: isFault ? 'warn' : 'ok',
          }
        } else if (filter.value === 'evpn' && dev.evpn) {
          const isFault = dev.evpn.esiDownCount > 0 && !dev.evpn.stale
          badge = {
            label: isFault ? 'EVPN!' : `${dev.evpn.eviCount} EVI`,
            tone: isFault ? 'crit' : 'accent',
          }
        } else if (filter.value === 'vxlan' && dev.vxlan) {
          const isFault = isVxlanFault(dev.vxlan)
          badge = {
            label: isFault ? 'VXLAN!' : `VXLAN ${dev.vxlan.l2VniCount + dev.vxlan.l3VniCount}`,
            tone: isFault ? 'crit' : 'ok',
          }
        }
        if (badge) matchedDevices.set(resolveNodeId(devName), badge)
      }
      summary = `${filter.value.toUpperCase()} · ${formatSwitchCount(matchedDevices.size)}`
      break
    }

    case 'faults': {
      for (const [devName, dev] of Object.entries(index.devices)) {
        const badge = deviceFabricFaultBadge(dev)
        if (badge) matchedDevices.set(resolveNodeId(devName), badge)
      }
      summary = `Fabric faults · ${formatSwitchCount(matchedDevices.size)}`
      break
    }
  }

  populateMatchedEdges(graph, matchedDevices, bridgingNodes, matchedEdgeIds)
  return { matchedDevices, bridgingNodes, matchedEdgeIds, summary }
}

function matchRank(primary: string, q: string): number {
  if (!q) return 0
  if (primary === q) return 0
  if (primary.startsWith(q)) return 1
  return 2
}

/** Search across VRFs, VNIs, VLANs, and ESIs, sorted faults-first then exact/prefix matches. */
export function searchFabricOptions(
  index: SiteFabricIndex | null | undefined,
  query: string,
  limit = 12,
): FabricSearchOption[] {
  if (!index || limit <= 0) return []
  const q = query.trim().toLowerCase()
  const vniByNum = new Map(index.vnis.map((v) => [v.vni, v]))
  const candidates: (FabricSearchOption & { rank: number })[] = []

  for (const v of index.vrfs) {
    const l3Str = v.l3Vni != null ? String(v.l3Vni) : ''
    const matches = !q || v.name.toLowerCase().includes(q) || (l3Str !== '' && l3Str.includes(q))
    if (!matches) continue
    const l3Down = v.l3Vni != null ? (vniByNum.get(v.l3Vni)?.downDevices.length ?? 0) > 0 : false
    candidates.push({
      filter: { kind: 'vrf', value: v.name },
      label: `VRF ${v.name}`,
      meta: `${v.l3Vni != null ? `L3 VNI ${v.l3Vni} · ` : ''}${v.devices.length} sw`,
      hasFault: v.bgpDownDevices.length > 0 || l3Down,
      rank: matchRank(v.name.toLowerCase(), q),
    })
  }

  const vlanGroups = new Map<
    string,
    { vlan: string; vnis: number[]; devices: Set<string>; hasFault: boolean }
  >()

  for (const v of index.vnis) {
    if (v.vlan != null && v.vlan !== '') {
      const vlanKey = v.vlan.toLowerCase()
      let grp = vlanGroups.get(vlanKey)
      if (!grp) {
        grp = { vlan: v.vlan, vnis: [], devices: new Set(), hasFault: false }
        vlanGroups.set(vlanKey, grp)
      }
      grp.vnis.push(v.vni)
      for (const d of v.devices) grp.devices.add(d)
      if (v.downDevices.length > 0) grp.hasFault = true
    }

    const vniStr = String(v.vni)
    const matches =
      !q ||
      vniStr.includes(q) ||
      (v.vlan != null && v.vlan.toLowerCase().includes(q)) ||
      (v.vrf != null && v.vrf.toLowerCase().includes(q))
    if (!matches) continue
    candidates.push({
      filter: { kind: 'vni', value: v.vni },
      label: `VNI ${v.vni}`,
      meta: `${v.type.toUpperCase()}${v.vlan ? ` · VLAN ${v.vlan}` : ''}${v.vrf ? ` · ${v.vrf}` : ''} · ${v.devices.length} sw`,
      hasFault: v.downDevices.length > 0,
      rank: matchRank(vniStr, q),
    })
  }

  for (const grp of vlanGroups.values()) {
    const low = grp.vlan.toLowerCase()
    const matches = !q || low.includes(q) || `vlan ${low}`.includes(q) || `vlan${low}`.includes(q)
    if (!matches) continue
    candidates.push({
      filter: { kind: 'vlan', value: grp.vlan },
      label: `VLAN ${grp.vlan}`,
      meta: `VNI ${grp.vnis.join(', ')} · ${grp.devices.size} sw`,
      hasFault: grp.hasFault,
      rank: matchRank(low, q),
    })
  }

  for (const e of index.esis) {
    const matches =
      !q ||
      e.esi.toLowerCase().includes(q) ||
      e.members.some(
        (m) =>
          (m.interface != null && m.interface.toLowerCase().includes(q)) ||
          m.device.toLowerCase().includes(q),
      )
    if (!matches) continue
    candidates.push({
      filter: { kind: 'esi', value: e.esi },
      label: `ESI ${e.esi}`,
      meta: `${e.members.length} members${e.downCount > 0 ? ` · ${e.downCount} down` : ''}`,
      hasFault: e.downCount > 0,
      rank: matchRank(e.esi.toLowerCase(), q),
    })
  }

  candidates.sort(
    (a, b) =>
      Number(b.hasFault) - Number(a.hasFault) ||
      a.rank - b.rank ||
      a.label.localeCompare(b.label),
  )
  return candidates.slice(0, limit).map(({ rank: _rank, ...opt }) => opt)
}

/** Case-insensitive equality check for toggling FabricHighlightFilter chips/items. */
export function isSameFabricFilter(a: FabricHighlightFilter, b: FabricHighlightFilter): boolean {
  if (a === null || b === null) return a === b
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case 'faults':
      return true
    case 'vni':
      return a.value === (b as typeof a).value
    case 'protocol':
      return a.value === (b as typeof a).value
    case 'vrf':
    case 'vlan':
    case 'esi':
      return a.value.toLowerCase() === (b as typeof a).value.toLowerCase()
  }
}

/** Count devices in the site fabric index with an active non-stale fabric fault. */
export function countSiteFabricFaultDevices(index: SiteFabricIndex | null | undefined): number {
  if (!index) return 0
  let count = 0
  for (const dev of Object.values(index.devices)) {
    if (deviceFabricFaultBadge(dev) !== null) count++
  }
  return count
}

/** Ordered list of fabric protocols present on at least one device in the site fabric index. */
export function availableFabricProtocols(index: SiteFabricIndex | null | undefined): FabricProtocol[] {
  if (!index) return []
  const devs = Object.values(index.devices)
  return PROTOCOL_ORDER.filter((p) => devs.some((d) => d[p] !== undefined))
}

/** Concise human-readable label for the active filter pill in LogicalLayers. */
export function formatFabricFilterLabel(filter: NonNullable<FabricHighlightFilter>): string {
  switch (filter.kind) {
    case 'vrf':
      return `VRF ${filter.value}`
    case 'vni':
      return `VNI ${filter.value}`
    case 'vlan':
      return `VLAN ${filter.value}`
    case 'esi':
      return `ESI ${filter.value}`
    case 'protocol':
      return filter.value.toUpperCase()
    case 'faults':
      return 'Faults'
  }
}
