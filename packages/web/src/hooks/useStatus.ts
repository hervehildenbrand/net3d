import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { StatusSummaryResponse, SystemStatusResponse } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'

async function fetchStatusJson<T>(url: string): Promise<T> {
  const res = await apiFetch(url)
  if (!res.ok) throw new Error(`Status request failed: HTTP ${res.status}`)
  return (await res.json()) as T
}

export function statusSummaryQueryOptions(backend: Backend, paused = false) {
  return {
    queryKey: ['status', 'summary', backend] as const,
    queryFn: () => fetchStatusJson<StatusSummaryResponse>(apiUrl(backend, '/status/summary')),
    staleTime: 15_000,
    refetchInterval: paused ? (false as const) : (30_000 as const),
    retry: 1,
  }
}

export function systemStatusQueryOptions(
  backend: Backend,
  enabled: boolean,
  autoRefresh: boolean,
  includeDevices = true,
) {
  const path = includeDevices ? '/status?includeDevices=1&compact=1' : '/status?includeDevices=0'
  return {
    queryKey: ['status', 'full', backend, includeDevices ? 'with-devices' : 'no-devices'] as const,
    queryFn: () => fetchStatusJson<SystemStatusResponse>(apiUrl(backend, path)),
    enabled,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    refetchInterval: enabled
      ? (query: { state: { data?: SystemStatusResponse } }): number | false => {
          const d = query.state.data
          if (
            d?.collector.configured &&
            d.collector.reachable &&
            !d.collectorPerf.available &&
            d.collectorPerf.unavailableReason === 'Collecting /metrics…'
          ) {
            return 3_000
          }
          return autoRefresh ? 15_000 : false
        }
      : (false as const),
    retry: 1,
  }
}

export function useStatusSummary(opts?: { paused?: boolean }) {
  const backend = useAppStore((s) => s.backend)
  return useQuery(statusSummaryQueryOptions(backend, opts?.paused ?? false))
}

export function useSystemStatus(enabled: boolean, autoRefresh = true, includeDevices = true) {
  const backend = useAppStore((s) => s.backend)
  return useQuery(systemStatusQueryOptions(backend, enabled, autoRefresh, includeDevices))
}
