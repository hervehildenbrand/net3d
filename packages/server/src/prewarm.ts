import { groupCircuitsBySitePair } from '@net3d/shared'
import type { TtlCache } from './cache'
import type { SoTClient } from './sot/client'
import type { SiteDevice, SiteRack } from './sot/types'
import type { SiteCable } from './cables'
import type { SitePower } from './power'

export interface PrewarmTtl {
  sites: number
  circuits: number
  siteDetail: number
}

export interface SiteDetail {
  racks: SiteRack[]
  cables: SiteCable[]
  /** Power panels + feeds for the room-view chain; empty when none/unsupported. */
  power: SitePower
  /** Active devices assigned to this site without a rack (omitted when empty). */
  unrackedDevices?: SiteDevice[]
}

/** Every device belonging to a site: racked devices first, followed by unracked site devices. */
export function allSiteDevices(detail: Pick<SiteDetail, 'racks' | 'unrackedDevices'>): SiteDevice[] {
  const out: SiteDevice[] = []
  for (const rack of detail.racks) {
    for (const d of rack.devices) out.push(d)
  }
  if (detail.unrackedDevices) {
    for (const d of detail.unrackedDevices) out.push(d)
  }
  return out
}

/**
 * The /api/sites/:name payload — shared by the route and the pre-warm loop.
 * Power and unracked devices are optional: when their query fails, `prev` (the
 * cached detail) supplies the last good list, or they stay empty without one.
 */
export async function loadSiteDetail(netbox: SoTClient, name: string, prev?: SiteDetail): Promise<SiteDetail> {
  const orPrevious = <T>(what: string, fallback: T) => (err: unknown): T => {
    console.warn(`net3d: ${what} of site ${name} unavailable, keeping the last known: ${(err as Error).message}`)
    return fallback
  }
  const [racks, cables, power, unrackedDevices] = await Promise.all([
    netbox.getSiteRacks(name),
    netbox.getSiteCables(name),
    // power is optional eye-candy: a NetBox without it (or v3) must not fail the load
    netbox.getSitePower(name).catch(orPrevious('power', prev?.power ?? { panels: [], feeds: [] })),
    // an empty list here would take unracked routers off the map and their links DOWN
    netbox.getSiteUnrackedDevices?.(name).catch(orPrevious('unracked devices', prev?.unrackedDevices ?? [])) ??
      Promise.resolve([]),
  ])
  return {
    racks,
    cables,
    power,
    ...(unrackedDevices.length > 0 ? { unrackedDevices } : {}),
  }
}

/**
 * Refresh the sites/circuits/site-detail caches in place so requests are
 * always served hot. Values are swapped atomically (no eviction window);
 * per-site failures are skipped. Intended to run at startup and on an
 * interval; routes serve stale-while-revalidate as the backstop.
 */
export async function prewarmCaches(
  cache: TtlCache,
  netbox: SoTClient,
  ttl: PrewarmTtl,
  concurrency = 2,
): Promise<void> {
  const sites = await cache.refresh('sites', ttl.sites, () => netbox.getSites())

  try {
    await cache.refresh('circuits', ttl.circuits, async () =>
      groupCircuitsBySitePair(await netbox.getCircuits()),
    )
  } catch {
    // circuits are optional eye-candy; keep warming site details
  }

  const names = sites.map((s) => s.name)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, names.length)) }, async () => {
    while (next < names.length) {
      const name = names[next++]
      if (name === undefined) break
      try {
        await cache.refresh(`site:${name}`, ttl.siteDetail, () =>
          loadSiteDetail(netbox, name, cache.peek<SiteDetail>(`site:${name}`)),
        )
      } catch {
        // site fetch failed (NetBox hiccup); leave any previous entry in place
      }
    }
  })
  await Promise.all(workers)
}
