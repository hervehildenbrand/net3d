import { queryOptions, useQuery } from '@tanstack/react-query'
import type { SiteFabricIndex } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 30_000

/**
 * Decide whether `/api/telemetry/sites/:site/fabric-index` (30s poll) should run.
 * Strictly disabled outside the 2D Logical Site Diagram, before siteDetail loads (avoids cold-site 404 latch), or while paused (e.g. StatusPage open).
 */
export function shouldPollSiteFabricIndex(
  telemetryAvailable: boolean,
  isSiteDiagram: boolean,
  paused = false,
  hasSiteDetail = true,
): boolean {
  return telemetryAvailable && isSiteDiagram && !paused && hasSiteDetail
}

/** True when a site fabric index contains any VRF, VNI, ESI, or per-device fabric summary. */
export function hasSiteFabricIndexData(index: SiteFabricIndex | null | undefined): boolean {
  if (!index) return false
  return (
    index.vrfs.length > 0 ||
    index.vnis.length > 0 ||
    index.esis.length > 0 ||
    Object.keys(index.devices).length > 0
  )
}

/**
 * True for a datacenter fabric: at least one VNI or VTEP. A WAN PoP whose index lists only routers
 * (BGP/OSPF summaries, maybe L3VPN VRFs) has fabric data but is not a fabric: it keeps the classic board.
 */
export function isDatacenterFabricIndex(index: SiteFabricIndex | null | undefined): boolean {
  if (!index) return false
  return index.vnis.length > 0 || Object.values(index.devices).some((d) => !!d.vxlan)
}

export function siteFabricIndexQueryOptions(backend: Backend, siteName: string) {
  return queryOptions({
    queryKey: ['telemetry-fabric-index', backend, siteName] as const,
    queryFn: async ({ signal }): Promise<SiteFabricIndex | null> => {
      const res = await apiFetch(
        apiUrl(backend, `/telemetry/sites/${encodeURIComponent(siteName)}/fabric-index`),
        { signal },
      )
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`fabric index ${siteName}: HTTP ${res.status}`)
      return (await res.json()) as SiteFabricIndex
    },
    refetchInterval: (q) => {
      const data = q.state.data
      if (data === null) return false
      if (data !== undefined && !hasSiteFabricIndexData(data)) return false
      return POLL_MS
    },
    retry: false,
  })
}

/** Lazy 30s site-scoped IP-redacted fabric overlay/underlay index for the 2D Logical Site Diagram. */
export function useSiteFabricIndex(siteName: string | null, enabled: boolean): SiteFabricIndex | undefined {
  const backend = useAppStore((s) => s.backend)
  const query = useQuery({
    ...siteFabricIndexQueryOptions(backend, siteName ?? ''),
    enabled: !!enabled && !!siteName,
  })
  const retain = useRetainOnTelemetryError(`site-fabric-index:${backend}:${siteName ?? ''}`, query)
  if (query.isError && !retain) return undefined
  return query.data ?? undefined
}
