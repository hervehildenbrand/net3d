import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useSites } from './useSites'

/** One inventory of a merged view, as /api/meta reports it. */
export interface SourceStatus {
  key: string
  backend: 'netbox' | 'infrahub'
  version: string | null
  napalmAvailable: boolean
  reachable: boolean
}

export interface Capabilities {
  /** Which source of truth is serving data. */
  backend: 'netbox' | 'infrahub'
  /** Backend version string, or null if unknown. */
  version: string | null
  napalmAvailable: boolean
  liveUpdatesAvailable: boolean
  telemetryAvailable: boolean
  historyAvailable: boolean
  powerTelemetryAvailable: boolean
  layoutEditable?: boolean
  layoutPreview?: boolean
  /** True when the server returned fallback capabilities because the SoT status check failed. */
  degraded?: boolean
  /** Every inventory in order; present only when several are merged. */
  sources?: SourceStatus[]
}

const NO_CAPABILITIES: Capabilities = {
  backend: 'netbox',
  version: null,
  napalmAvailable: false,
  liveUpdatesAvailable: false,
  telemetryAvailable: false,
  historyAvailable: false,
  powerTelemetryAvailable: false,
  layoutEditable: false,
  layoutPreview: false,
}

export function capabilitiesQueryOptions(backend: Backend) {
  return queryOptions({
    queryKey: ['meta', backend] as const,
    queryFn: async (): Promise<Capabilities> => {
      const res = await apiFetch(apiUrl(backend, '/meta'))
      if (!res.ok) throw new Error(`meta: HTTP ${res.status}`)
      // A flag the server omits (telemetryAvailable when no collector is configured) reads as
      // false: callers hand these straight to react-query `enabled`, where undefined means on.
      return { ...NO_CAPABILITIES, ...(await res.json()) }
    },
    staleTime: Infinity,
    // Merged inventories: re-read every minute, so a source's "unreachable" tag appears and clears
    // on a page that stays open. One inventory: only while the answer is missing or degraded, as before.
    refetchInterval: (q) =>
      q.state.status === 'error' || q.state.data?.degraded ? 30_000 : q.state.data?.sources ? 60_000 : false,
  })
}

/** Capabilities as they apply to a site of the given source. */
export function capabilitiesForSite(caps: Capabilities, source: string | undefined): Capabilities {
  const entry = caps.sources?.find((s) => s.key === source)
  if (!entry) return caps
  return { ...caps, backend: entry.backend, version: entry.version, napalmAvailable: entry.napalmAvailable }
}

/**
 * Cable trace needs a NetBox inventory. In a merged view that is the inventory behind
 * the open site; otherwise the API the page talks to, as before.
 */
export function cableTraceAvailable(caps: Pick<Capabilities, 'backend' | 'sources'>, apiBackend: Backend): boolean {
  return (caps.sources ? caps.backend : apiBackend) === 'netbox'
}

/**
 * What the active backend can do — NAPALM/LLDP UI hides when live queries are absent.
 * With several inventories merged, these are the abilities of the one behind the open site.
 */
export function useCapabilities(): Capabilities {
  const backend = useAppStore((s) => s.backend)
  const openSite = useAppStore((s) => s.selectedSiteName)
  const caps = useQuery(capabilitiesQueryOptions(backend)).data ?? NO_CAPABILITIES
  const source = useSites().data?.find((s) => s.name === openSite)?.source
  return useMemo(() => capabilitiesForSite(caps, source), [caps, source])
}
