/** Roles worth an LLDP call. No 'tor': it would match 'monitor'. */
const NETWORK_ROLE = /switch|leaf|spine|router|firewall/i

export function isNetworkRole(roleName: string): boolean {
  return NETWORK_ROLE.test(roleName)
}

export interface LldpTargetDevice {
  id: string
  name: string
  status: string
  roleName: string
}

/**
 * Which devices a site's LLDP discovery covers — one rule for client and server.
 * Every active network-role device site-wide, plus every active device of rack
 * `rackId` when given. Only active devices: planned/staged ones are not deployed.
 */
export function lldpTargets<D extends LldpTargetDevice>(
  racks: { id: string; devices: D[] }[],
  rackId?: string | null,
): D[] {
  const out = new Map<string, D>()
  for (const r of racks)
    for (const d of r.devices) if (d.status === 'active' && isNetworkRole(d.roleName)) out.set(d.id, d)
  for (const d of racks.find((r) => r.id === rackId)?.devices ?? [])
    if (d.status === 'active' && !out.has(d.id)) out.set(d.id, d)
  return [...out.values()]
}
