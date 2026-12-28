// Which site owns a device name. Two inventories can hold the same name, while
// the collector (and everything joined on its data) knows each name once: live
// data, history and alarms of that name must reach one device only.

import { isIP } from 'node:net'

/** Bare lower-case host of an address ("192.0.2.5/24", "[2001:db8::1]:6030", "Sw1.example.net:6030"), or null. */
export function bareHost(address: string | null | undefined): string | null {
  let host = (address ?? '').trim().toLowerCase().replace(/\/\d+$/, '') // inventory addresses carry a mask
  const bracketed = /^\[(.+)\](?::\d+)?$/.exec(host)
  if (bracketed) host = bracketed[1]!
  else if (isIP(host) === 0) host = host.replace(/:\d+$/, '') // a port; a bare IPv6 address keeps its colons
  if (isIP(host) === 6) {
    try {
      host = new URL(`http://[${host}]`).hostname.slice(1, -1) // one spelling per IPv6 address
    } catch {
      // not an address a URL can hold (e.g. a zone id): compare it as written
    }
  }
  return host || null
}

export interface OwnerSite {
  site: string
  /** True when the site comes from a source after the first. */
  secondary: boolean
  devices: Iterable<{ name: string; primaryIp: string | null; oobIp: string | null }>
}

/**
 * Device name -> owning site. Sites must be given in source order.
 * The device whose recorded address equals the collector's owns the name;
 * otherwise the first one that the collector's address does not contradict.
 * A later-source device is contradicted when the collector reports an IP
 * address, the device has an address, and none is equal. A name may have no owner.
 */
export function buildDeviceOwners(
  sites: Iterable<OwnerSite>,
  collectorHost?: (name: string) => string | null | undefined,
): Record<string, string> {
  const candidates = new Map<string, { site: string; secondary: boolean; hosts: string[] }[]>()
  for (const { site, secondary, devices } of sites) {
    for (const d of devices) {
      const hosts = [bareHost(d.primaryIp), bareHost(d.oobIp)].filter((h): h is string => h !== null)
      const list = candidates.get(d.name)
      if (list) list.push({ site, secondary, hosts })
      else candidates.set(d.name, [{ site, secondary, hosts }])
    }
  }
  const owners: Record<string, string> = {}
  for (const [name, list] of candidates) {
    const host = bareHost(collectorHost?.(name))
    const comparable = host !== null && isIP(host) !== 0 // a DNS name contradicts nothing
    const owner =
      (host !== null ? list.find((c) => c.hosts.includes(host)) : undefined) ??
      list.find((c) => !(c.secondary && comparable && c.hosts.length > 0))
    if (owner) owners[name] = owner.site
  }
  return owners
}
