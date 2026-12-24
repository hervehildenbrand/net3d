import { queryOptions, useQueries, type UseQueryResult } from '@tanstack/react-query'
import { useMemo } from 'react'
import {
  descriptionCables,
  isNetworkRole,
  Semaphore,
  shortName,
  type DescribedCable,
  type DevicePortDescriptions,
  type PortDescriptions,
} from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import type { Capabilities } from './useCapabilities'
import { fetchNapalm, napalmQueryKey, retryBusy } from './useNapalm'
import type { SiteCable, SiteDetailData, SiteDevice, SiteRack } from './useSiteDetail'

export interface DescribedLinks {
  cables: DescribedCable[]
  total: number
  ok: number
  failed: number
  discovering: boolean
}

type Settled<T> = { data: T | undefined; isError: boolean }

export interface LeafPorts {
  ports?: PortDescriptions
  state: 'ok' | 'pending' | 'failed' | 'skipped'
  wantsNapalm: boolean
}

/**
 * Decide which source answered and what state the leaf is in.
 * Rules (first match wins):
 * 1. collector?.data is an object (even {}) -> ok, uses collector
 * 2. collector defined, data === undefined, not isError -> pending
 * 3. Otherwise wantsNapalm: true, and:
 *    - napalm === undefined -> state = collector?.isError ? 'failed' : 'skipped'
 *    - napalm.data -> ok, uses napalm
 *    - napalm.isError -> failed
 *    - else pending
 */
export function leafPorts(
  collector: Settled<PortDescriptions | null> | undefined,
  napalm: Settled<PortDescriptions> | undefined,
): LeafPorts {
  // Rule 1: collector data is an object (including null means "ask NAPALM")
  if (collector?.data !== undefined && collector.data !== null) {
    return { ports: collector.data, state: 'ok', wantsNapalm: false }
  }

  // Rule 2: collector pending
  if (collector !== undefined && collector.data === undefined && !collector.isError) {
    return { state: 'pending', wantsNapalm: false }
  }

  // Rule 3: wantsNapalm is true from here on
  if (napalm === undefined) {
    // collector error or collector returned null (not watching) but napalm source off
    return { state: collector?.isError ? 'failed' : 'skipped', wantsNapalm: true }
  }
  if (napalm.data !== undefined) {
    return { ports: napalm.data, state: 'ok', wantsNapalm: true }
  }
  if (napalm.isError) {
    return { state: 'failed', wantsNapalm: true }
  }
  return { state: 'pending', wantsNapalm: true }
}

// ponytail: leaves by role name, active only; blade and oob switches are not read (a rack can hold dozens)
export function describedLeaves(rack: SiteRack | undefined, enabled: boolean): SiteDevice[] {
  return enabled && rack ? rack.devices.filter((d) => /leaf/i.test(d.roleName) && d.status === 'active') : []
}

export function describedTargets(racks: SiteRack[]): Map<string, { name: string; rackName: string }> {
  const targets = new Map<string, { name: string; rackName: string }>()
  for (const r of racks) {
    for (const d of r.devices) {
      if (d.name && !isNetworkRole(d.roleName)) {
        targets.set(shortName(d.name), { name: d.name, rackName: r.name })
      }
    }
  }
  return targets
}

export function combineDescribed(
  leaves: Pick<SiteDevice, 'name'>[],
  rackName: string,
  targets: ReadonlyMap<string, { name: string; rackName: string | null }>,
  documented: SiteCable[],
  perLeaf: LeafPorts[],
): DescribedLinks {
  const cables: DescribedCable[] = []
  let ok = 0,
    failed = 0,
    pending = 0
  perLeaf.forEach((p, i) => {
    if (p.state === 'ok') {
      ok++
      cables.push(...descriptionCables({ name: leaves[i]!.name, rackName }, p.ports!, targets, documented))
    } else if (p.state === 'failed') {
      failed++
    } else if (p.state === 'pending') {
      pending++
    }
    // 'skipped' counts nowhere
  })
  // ponytail: all or nothing, so faceplates re-grid once; an active leaf that never answers delays the other leaf's links until its call ends (45 s at most). Hold only first attempts if that hurts.
  return { cables: pending ? [] : cables, total: ok + failed + pending, ok, failed, discovering: pending > 0 }
}

export function portDescriptionsQueryOptions(backend: Backend, siteName: string, leafName: string) {
  return queryOptions({
    // not 'site…' (useLiveUpdates.ts:17 matches it) and not under ['telemetry', backend, site]
    queryKey: ['port-descriptions', backend, siteName, leafName] as const,
    queryFn: async ({ signal }): Promise<PortDescriptions | null> => {
      const res = await apiFetch(
        apiUrl(backend, `/telemetry/sites/${encodeURIComponent(siteName)}/devices/${encodeURIComponent(leafName)}/descriptions`),
        { signal },
      )
      if (!res.ok) throw new Error(`port descriptions ${leafName}: HTTP ${res.status}`)
      const body = (await res.json()) as DevicePortDescriptions
      return body.described ? body.interfaces : null // null = ask NAPALM
    },
    staleTime: 60_000,
    retry: false,
  })
}

// ──────────────────────────────────────────────────────────────────────────────
// NAPALM source for leaves the collector does not describe
// ──────────────────────────────────────────────────────────────────────────────

type LeafInterfaces = Record<string, { description?: string }>

// ponytail: the server's 8 NAPALM slots are shared by ALL users; extra callers queue there for up to 10 s, then get 429 (retried as BusyError). This client-side cap of 2 keeps one tab from flooding it; own queue because the LLDP FIFO holds the site sweep
const slots = new Semaphore(2)
// never aborted: an aborted browser request does not free the server's slot, and a started call should land in the 1 h cache
const NEVER = new AbortController().signal

export async function fetchLeafInterfaces(backend: Backend, deviceId: string): Promise<LeafInterfaces> {
  const release = await slots.acquire(NEVER)
  try {
    return await fetchNapalm<LeafInterfaces>(backend, deviceId, 'get_interfaces', NEVER)
  } finally {
    release()
  }
}

export function describedLeafQuery(backend: Backend, deviceId: string) {
  return queryOptions({
    queryKey: napalmQueryKey(backend, deviceId, 'get_interfaces'), // the DevicePanel's entry: one cache entry per leaf
    queryFn: () => fetchLeafInterfaces(backend, deviceId), // must not read the context's `signal`
    staleTime: 3_600_000,
    gcTime: 3_600_000,
    retry: retryBusy,
    retryDelay: 5_000,
  })
}

/** Keep only what the parser reads, so a poll that changes `last_flapped` or counters changes nothing here. */
export const descriptionsOf = (ifaces: LeafInterfaces): PortDescriptions =>
  Object.fromEntries(Object.entries(ifaces).map(([name, v]) => [name, { description: v.description }]))

export const pickCollector = (rs: Array<{ data: PortDescriptions | null | undefined; isError: boolean }>) =>
  rs.map(({ data, isError }) => ({ data, isError }))

export const pickNapalm = (rs: Array<{ data: LeafInterfaces | undefined; isError: boolean }>) =>
  rs.map(({ data, isError }) => ({ data: data && descriptionsOf(data), isError }))

export function useDescribedCables(
  siteName: string | null,
  siteDetail: SiteDetailData | undefined,
  rack: SiteRack | undefined,
  caps: Pick<Capabilities, 'telemetryAvailable' | 'napalmAvailable'>,
): DescribedLinks {
  const backend = useAppStore((s) => s.backend)
  const useCollector = caps.telemetryAvailable && !!siteName
  const leaves = useMemo(
    () => describedLeaves(rack, useCollector || caps.napalmAvailable),
    [rack, useCollector, caps.napalmAvailable],
  )
  const targets = useMemo(() => describedTargets(siteDetail?.racks ?? []), [siteDetail])
  const collector = useQueries({
    queries: useCollector ? leaves.map((l) => portDescriptionsQueryOptions(backend, siteName!, l.name)) : [],
    combine: pickCollector,
  })
  const napalm = useQueries({
    queries: leaves.map((l, i) => ({
      ...describedLeafQuery(backend, l.id),
      enabled: caps.napalmAvailable && leafPorts(useCollector ? collector[i] : undefined, undefined).wantsNapalm,
    })),
    combine: pickNapalm,
  })
  return useMemo(
    () =>
      combineDescribed(
        leaves,
        rack?.name ?? '',
        targets,
        siteDetail?.cables ?? [],
        leaves.map((_, i) => leafPorts(useCollector ? collector[i] : undefined, caps.napalmAvailable ? napalm[i] : undefined)),
      ),
    [leaves, rack, targets, siteDetail, collector, napalm, useCollector, caps.napalmAvailable],
  )
}
