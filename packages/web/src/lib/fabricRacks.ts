/**
 * The small part of the fabric model SiteWorkspace needs on every site entry: the effective view
 * mode and the non-fabric rack filter. Kept apart from fabricPlane so its weight (and that of
 * siteDiagramLayout) stays in the lazy diagram chunks.
 */
import type { LogicalGraph, SiteFabricIndex, SiteFabricIndexDevice } from '@net3d/shared'
import { isDatacenterFabricIndex } from '../hooks/useSiteFabricIndex'
import { buildNodeIdLookup } from './fabricHighlight'
import type { FabricViewMode } from './fabricPlane'
import type { RackInput } from './siteDiagramLayout'

export const FIREWALL = /firewall/i

/** The board view whenever the site is not a datacenter fabric or the layout is being edited. */
export function effectiveFabricViewMode(
  requested: FabricViewMode,
  fabricIndex: SiteFabricIndex | null | undefined,
  editing: boolean,
): FabricViewMode {
  return editing || !isDatacenterFabricIndex(fabricIndex) ? 'board' : requested
}

export interface FabricModel {
  /** Index device name -> graph node id. */
  id: (deviceName: string) => string
  dev: Map<string, SiteFabricIndexDevice>
  /** Node ids present anywhere in the index (device summaries, VRF or VNI members). */
  member: Set<string>
  /** Node id -> 'vrf:<name>' / 'vni:<n>' memberships. */
  keys: Map<string, Set<string>>
}

export function fabricModel(graph: LogicalGraph, index: SiteFabricIndex | null | undefined): FabricModel {
  const lookup = buildNodeIdLookup(graph)
  const id = (name: string) => lookup.get(name) ?? name
  const dev = new Map(Object.entries(index?.devices ?? {}).map(([name, d]) => [id(name), d]))
  const member = new Set(dev.keys())
  const keys = new Map<string, Set<string>>()
  const add = (name: string, key: string) => {
    const nodeId = id(name)
    member.add(nodeId)
    const set = keys.get(nodeId) ?? new Set<string>()
    set.add(key)
    keys.set(nodeId, set)
  }
  for (const v of index?.vrfs ?? []) for (const d of v.devices) add(d, `vrf:${v.name}`)
  for (const v of index?.vnis ?? []) for (const d of v.devices) add(d, `vni:${v.vni}`)
  return { id, dev, member, keys }
}

/** SoT device ids (RackInput device ids) of the graph nodes that belong to the fabric. */
export function fabricDeviceIds(graph: LogicalGraph, m: FabricModel): Set<string> {
  return new Set(graph.nodes.filter(n => n.device && m.member.has(n.id)).map(n => n.device!.id))
}

/**
 * Drop racks without any fabric device or firewall. A no-op when not asked, off a datacenter fabric,
 * or when it would hide every rack.
 */
export function filterFabricRacks(
  racks: RackInput[],
  graph: LogicalGraph,
  fabricIndex: SiteFabricIndex | null | undefined,
  hideNonFabric: boolean,
): { racks: RackInput[]; hiddenCount: number } {
  if (!hideNonFabric || !isDatacenterFabricIndex(fabricIndex)) return { racks, hiddenCount: 0 }
  const fabric = fabricDeviceIds(graph, fabricModel(graph, fabricIndex))
  // Firewalls keep their rack, but only a fabric device proves the index matches this site
  if (!racks.some(r => r.devices.some(d => fabric.has(d.id)))) return { racks, hiddenCount: 0 }
  const kept = racks.filter(r => r.devices.some(d => fabric.has(d.id) || FIREWALL.test(d.roleName)))
  // A rack without devices never gets a tile, so it is not counted as hidden
  const hiddenCount = racks.filter(r => r.devices.length > 0).length - kept.length
  return hiddenCount === 0 ? { racks, hiddenCount: 0 } : { racks: kept, hiddenCount }
}
