// Several inventories behind the one SoTClient seam: list calls are merged,
// per-site calls go to the source that owns the site, and every id of a source
// after the first carries that source's key ("lab:42"). The first source keeps
// bare ids, so its saved floor layouts and warm cache stay valid.

import type { SiteCircuit } from '@net3d/shared'
import type { SoTClient } from './client'
import { NapalmUnreachableError } from './errors'
import type { Site, SiteDevice, SoTSourceStatus } from './types'

export interface CompositeSource {
  key: string
  backend: 'netbox' | 'infrahub'
  client: SoTClient
  /** Site names to take from this source; undefined = all. */
  sites?: readonly string[]
}

/** 'lab:42' -> { key: 'lab', id: '42' }; '42' -> { key: null, id: '42' }. */
export function splitSourceId(id: string): { key: string | null; id: string } {
  const m = /^([a-z0-9_-]+):(.+)$/i.exec(id)
  return m ? { key: m[1]!, id: m[2]! } : { key: null, id }
}

export function createCompositeClient(
  sources: readonly CompositeSource[],
  opts: {
    onWarn?: (msg: string) => void
    /** The site list of the warm cache: what each source listed before a restart. */
    seedSites?: readonly Site[]
  } = {},
): SoTClient {
  if (sources.length === 0) throw new Error('a merged inventory needs at least one source')

  const withId = <T extends { id: string }>(i: number, rec: T): T =>
    i === 0 ? rec : { ...rec, id: `${sources[i]!.key}:${rec.id}` }
  const devices = (i: number, list: SiteDevice[]): SiteDevice[] => list.map((d) => withId(i, d))

  // Last good answer per source, already filtered and prefixed: a source that
  // fails keeps its sites on the map instead of vanishing.
  const lastSites: (Site[] | undefined)[] = []
  const lastCircuits: (SiteCircuit[] | undefined)[] = []
  /** Whether each source's most recent getSites rejected. */
  const sitesFailed: boolean[] = []
  /** Site name -> index of the source that owns it, from the last merged list. */
  let owners = new Map<string, number>()
  const warned = new Set<string>()

  /** Ask every source at once; a source that fails falls back to `last`. Rejects only when all failed. */
  async function askAll<T>(ask: (c: SoTClient) => Promise<T[]>, keep: (i: number, list: T[]) => void): Promise<boolean[]> {
    const settled = await Promise.allSettled(sources.map((s) => ask(s.client)))
    if (settled.every((r) => r.status === 'rejected')) throw (settled[0] as PromiseRejectedResult).reason
    return settled.map((r, i) => {
      if (r.status === 'fulfilled') keep(i, r.value)
      return r.status === 'rejected'
    })
  }

  async function getSites(): Promise<Site[]> {
    const failed = await askAll(
      (c) => c.getSites(),
      (i, list) => {
        const wanted = sources[i]!.sites && new Set(sources[i]!.sites)
        lastSites[i] = list
          .filter((s) => !wanted || wanted.has(s.name))
          .map((s) => ({ ...withId(i, s), source: sources[i]!.key }))
      },
    )
    failed.forEach((f, i) => {
      // said once per change: a source served from its last list is otherwise invisible in the log
      if (f !== !!sitesFailed[i]) {
        const key = sources[i]!.key
        opts.onWarn?.(f ? `source "${key}" does not answer, showing its last known sites` : `source "${key}" answers again`)
      }
      sitesFailed[i] = f
    })
    return mergeSites()
  }

  /** The merged list from each source's last good list; also records who owns each site name. */
  function mergeSites(): Site[] {
    const taken = new Set<string>()
    const nextOwners = new Map<string, number>()
    const merged: Site[] = []
    sources.forEach((src, i) => {
      for (const s of lastSites[i] ?? []) {
        const lower = s.name.toLowerCase()
        if (taken.has(lower)) {
          const once = `${src.key}\0${lower}`
          if (!warned.has(once)) {
            warned.add(once)
            opts.onWarn?.(`source "${src.key}": site "${s.name}" is already provided by an earlier source, left out`)
          }
          continue
        }
        taken.add(lower)
        nextOwners.set(s.name, i)
        merged.push(s)
      }
    })
    owners = nextOwners
    return merged
  }

  // A restart must not forget what a source listed: one that is down at start would lose its
  // sites from the map, and calls for them would go to another inventory.
  for (const s of opts.seedSites ?? []) {
    const i = sources.findIndex((src) => src.key === s.source)
    if (i >= 0) (lastSites[i] ??= []).push(s)
  }
  mergeSites()

  let refreshing: Promise<void> | null = null
  /** One shared refresh of the merged site list (and so of `owners`); never rejects. */
  const refreshSites = (): Promise<void> =>
    (refreshing ??= getSites()
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => (refreshing = null)))

  /**
   * Index of the source owning a site. An unknown name refreshes the list once (shared), then
   * falls to the first source; unless a source has never listed its sites, where the name may be
   * its own and another inventory would answer "empty site" for it.
   */
  async function ownerOf(site: string): Promise<number> {
    if (!owners.has(site)) await refreshSites()
    const i = owners.get(site)
    if (i === undefined && sources.some((_, j) => !lastSites[j])) {
      throw new Error(`cannot tell yet which inventory holds site "${site}"`)
    }
    return i ?? 0
  }

  return {
    getSites,

    async getCircuits() {
      await askAll(
        (c) => c.getCircuits(),
        (i, list) => (lastCircuits[i] = list.map((c) => withId(i, c))),
      )
      if (owners.size === 0) await refreshSites()
      // A circuit between two sites that other inventories provide is theirs to report: without
      // this, two inventories that record the same ring would show every circuit twice.
      const elsewhere = (site: string, i: number) => (owners.get(site) ?? i) !== i
      // The same circuit id between the same two sites in a later inventory is the same circuit
      // recorded twice: the earlier inventory's copy is shown. (Inside one inventory nothing is merged.)
      const seenIn = new Map<string, number>()
      return lastCircuits.flatMap((list, i) =>
        (list ?? []).filter((c) => {
          if (elsewhere(c.siteA, i) && elsewhere(c.siteZ, i)) return false
          if (!c.cid) return true // no id recorded: nothing says it is the same circuit
          const key = JSON.stringify([c.cid, ...[c.siteA, c.siteZ].sort()])
          const first = seenIn.get(key) ?? i
          seenIn.set(key, first)
          return first === i
        }),
      )
    },

    async getSiteRacks(site) {
      const i = await ownerOf(site)
      const racks = await sources[i]!.client.getSiteRacks(site)
      return i === 0 ? racks : racks.map((r) => ({ ...withId(i, r), devices: devices(i, r.devices) }))
    },

    async getSiteUnrackedDevices(site) {
      const i = await ownerOf(site)
      return devices(i, (await sources[i]!.client.getSiteUnrackedDevices?.(site)) ?? [])
    },

    async getSiteCables(site) {
      const i = await ownerOf(site)
      return (await sources[i]!.client.getSiteCables(site)).map((c) => withId(i, c))
    },

    async getSitePower(site) {
      const i = await ownerOf(site)
      const power = await sources[i]!.client.getSitePower(site)
      return i === 0
        ? power
        : { panels: power.panels.map((p) => withId(i, p)), feeds: power.feeds.map((f) => withId(i, f)) }
    },

    async napalm(deviceId, method) {
      const { key, id } = splitSourceId(deviceId)
      const source = key === null ? sources[0] : sources.find((s) => s.key === key)
      if (!source) throw new NapalmUnreachableError('unknown source')
      return source.client.napalm(id, method)
    },

    async getStatus() {
      const settled = await Promise.allSettled(sources.map((s) => s.client.getStatus()))
      if (settled.every((r) => r.status === 'rejected')) throw (settled[0] as PromiseRejectedResult).reason
      const list: SoTSourceStatus[] = settled.map((r, i) => ({
        key: sources[i]!.key,
        backend: sources[i]!.backend,
        version: r.status === 'fulfilled' ? r.value.version : null,
        napalmAvailable: r.status === 'fulfilled' && r.value.napalmAvailable,
        reachable: r.status === 'fulfilled' && !sitesFailed[i],
      }))
      return {
        backend: sources[0]!.backend,
        version: list[0]!.version,
        napalmAvailable: list.some((s) => s.reachable && s.napalmAvailable),
        sources: list,
      }
    },
  }
}
