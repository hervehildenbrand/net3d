import { queryOptions, useQuery } from '@tanstack/react-query'
import type { LiveIface, SiteTelemetry } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 2_000 // Junos samples no faster than 2 s
// ponytail: every viewer polls every 2 s; move to server push (SSE fan-out) if viewer count loads netstatex

const EMPTY_POLL_MS = 60_000

/** Poll interval of the live site hooks: slow, not off, after an answer without devices (it may be one bad refresh). */
export const siteTelemetryPoll =
  (pollMs: number) =>
  (q: { state: { data?: { devices: object } } }): number =>
    q.state.data && Object.keys(q.state.data.devices).length === 0 ? EMPTY_POLL_MS : pollMs

/**
 * Restore compact wire defaults (`rxBps`/`txBps`/`capacityBps` omitted when null, `stale` omitted
 * when false) so downstream strict `=== null` and `!stale` checks stay bit-for-bit exact.
 */
export function normalizeCompactSiteTelemetry(raw: SiteTelemetry): SiteTelemetry {
  const devices: SiteTelemetry['devices'] = {}
  for (const [dev, ifaces] of Object.entries(raw.devices)) {
    const outIfaces: Record<string, LiveIface> = {}
    for (const [ifName, rawIface] of Object.entries(ifaces)) {
      outIfaces[ifName] = {
        ...rawIface,
        rxBps: rawIface.rxBps ?? null,
        txBps: rawIface.txBps ?? null,
        capacityBps: rawIface.capacityBps ?? null,
        stale: rawIface.stale === true,
      }
    }
    devices[dev] = outIfaces
  }
  return { devices }
}

export function siteTelemetryQueryOptions(backend: Backend, siteName: string) {
  return queryOptions({
    queryKey: ['telemetry', backend, siteName] as const, // must NOT start with 'site' (useLiveUpdates / subscribeToSiteSuccesses prefix-match 'site')
    queryFn: async ({ signal }): Promise<SiteTelemetry> => {
      const res = await apiFetch(
        apiUrl(backend, `/telemetry/sites/${encodeURIComponent(siteName)}?compact=1`),
        { signal },
      )
      if (!res.ok) throw new Error(`telemetry ${siteName}: HTTP ${res.status}`)
      return normalizeCompactSiteTelemetry((await res.json()) as SiteTelemetry)
    },
    // stop only once the server says the site has no monitored device; errors keep polling
    refetchInterval: (q) => (q.state.data && Object.keys(q.state.data.devices).length === 0 ? false : POLL_MS),
    retry: false,
  })
}

/** Latest site telemetry plus initial loading state (false once settled or on 503 outage, for NAPALM gating). */
export function useSiteTelemetryState(
  siteName: string | null,
  enabled: boolean,
): { data: SiteTelemetry | undefined; isPending: boolean } {
  const backend = useAppStore((s) => s.backend)
  const active = !!enabled && !!siteName
  const query = useQuery({
    ...siteTelemetryQueryOptions(backend, siteName ?? ''),
    enabled: active,
    refetchInterval: siteTelemetryPoll(POLL_MS),
  })
  const retain = useRetainOnTelemetryError(`site-telemetry:${backend}:${siteName ?? ''}`, query)
  const data = query.isError && !retain ? undefined : query.data
  return { data, isPending: active && query.isPending }
}
