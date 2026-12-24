import { queryOptions, useQuery } from '@tanstack/react-query'
import type { CollectorEventsPage } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 10_000

export function telemetryEventsQueryOptions(backend: Backend, limit = 50, paused = false) {
  return queryOptions({
    queryKey: ['telemetry-events', backend, limit] as const,
    queryFn: async ({ signal }): Promise<CollectorEventsPage> => {
      const res = await apiFetch(apiUrl(backend, `/telemetry/events?limit=${limit}`), { signal })
      if (!res.ok) throw new Error(`telemetry events: HTTP ${res.status}`)
      return res.json()
    },
    refetchInterval: paused ? false : POLL_MS,
    retry: false,
  })
}

/** Recent collector state transitions (BFD flaps/downs, LAG degradation, link state, reboots). */
export function useTelemetryEvents(
  enabled: boolean,
  limit = 50,
  opts?: { paused?: boolean },
): CollectorEventsPage | undefined {
  const backend = useAppStore((s) => s.backend)
  const paused = opts?.paused ?? false
  const query = useQuery({
    ...telemetryEventsQueryOptions(backend, limit, paused),
    enabled,
  })
  const retain = useRetainOnTelemetryError(`telemetry-events:${backend}:${limit}`, query)
  return query.isError && !retain ? undefined : query.data
}
