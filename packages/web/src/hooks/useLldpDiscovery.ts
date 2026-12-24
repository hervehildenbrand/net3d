import { useCallback } from 'react'
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import type { LldpNeighbor, SiteLldp } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'

export interface LldpDiscovery {
  /** LLDP answers keyed by device NAME (matches cable terminations). */
  byDevice: Record<string, Record<string, LldpNeighbor[]>>
  completed: number
  total: number
  successful: number
  failed: number
  pending: number
  failedDeviceIds: string[]
  discovering: boolean
  retryFailed: () => Promise<void>
}

/** A whole site's LLDP in one request; `retry` re-dials the devices that failed recently. */
export async function fetchSiteLldp(
  backend: Backend,
  siteName: string,
  rackId: string | null,
  signal?: AbortSignal,
  retry = false,
): Promise<SiteLldp> {
  const qs = new URLSearchParams()
  if (rackId) qs.set('rack', rackId)
  if (retry) qs.set('retry', '1')
  const query = qs.size ? `?${qs}` : ''
  const res = await apiFetch(apiUrl(backend, `/sites/${encodeURIComponent(siteName)}/lldp${query}`), { signal })
  if (!res.ok) throw new Error(`lldp: HTTP ${res.status}`)
  return res.json()
}

export function siteLldpQueryOptions(backend: Backend, siteName: string, rackId: string | null) {
  return queryOptions({
    queryKey: ['lldp-site', backend, siteName, rackId] as const,
    queryFn: ({ signal }) => fetchSiteLldp(backend, siteName, rackId, signal),
    staleTime: 30_000,
    // the server is still sweeping some devices through NAPALM: re-check until it's done
    refetchInterval: (q) => (q.state.data?.pending.length ? 3_000 : false),
    refetchIntervalInBackground: false,
    retry: 2,
    // entering/switching racks only adds that rack's devices: keep the site's answer on screen meanwhile
    placeholderData: (prev, prevQuery) =>
      prevQuery?.queryKey[1] === backend && prevQuery.queryKey[2] === siteName ? prev : undefined,
  })
}

const NO_LLDP: LldpDiscovery['byDevice'] = {} // stable identity: consumers memoize on byDevice

export function siteLldpToDiscovery(data: SiteLldp | undefined, isFetching: boolean): Omit<LldpDiscovery, 'retryFailed'> {
  const total = data?.total ?? 0
  const pending = data?.pending.length ?? 0
  const failed = data?.failed.length ?? 0
  return {
    byDevice: data?.devices ?? NO_LLDP,
    completed: total - pending,
    total,
    successful: total - pending - failed,
    failed,
    pending,
    failedDeviceIds: data?.failed ?? [],
    discovering: pending > 0 || (!data && isFetching),
  }
}

/**
 * Site-wide LLDP for the cabling overlay: one request per site (the server answers from the
 * collector where it can and sweeps the rest through NAPALM once for every viewer). `rackId`
 * adds the selected rack's non-network devices, as rack view always did.
 */
export function useLldpDiscovery(siteName: string | null, rackId: string | null, enabled: boolean): LldpDiscovery {
  const backend = useAppStore((s) => s.backend)
  const queryClient = useQueryClient()
  const { data, isFetching } = useQuery({
    ...siteLldpQueryOptions(backend, siteName ?? '', rackId),
    enabled: enabled && !!siteName,
  })
  const retryFailed = useCallback(async () => {
    if (!siteName) return
    await fetchSiteLldp(backend, siteName, rackId, undefined, true)
    await queryClient.invalidateQueries({ queryKey: ['lldp-site', backend, siteName] })
  }, [queryClient, backend, siteName, rackId])
  return { ...siteLldpToDiscovery(data, isFetching), retryFailed }
}
