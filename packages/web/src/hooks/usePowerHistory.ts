import { queryOptions, useQuery } from '@tanstack/react-query'
import type { DevicePowerSource, HistoryRange, PowerHistoryResponse, PowerHistoryScope } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { isSameTarget } from '../lib/historyPlaceholder'
import { useAppStore } from '../store/useAppStore'

export interface PowerHistoryParams {
  scope: PowerHistoryScope
  site: string
  target?: string | null
  source?: DevicePowerSource | null
  range: HistoryRange
}

/** Returns true only when two power-history query keys address the same target (differing only in range). */
export function isSamePowerHistoryTarget(
  prevKey: readonly unknown[] | undefined,
  nextKey: readonly unknown[],
): boolean {
  return isSameTarget(prevKey, nextKey, 6)
}

export function powerHistoryQueryOptions(backend: Backend, params: PowerHistoryParams) {
  const qs = new URLSearchParams({
    scope: params.scope,
    site: params.site,
    range: params.range,
  })
  if (params.target) qs.set('target', params.target)
  if (params.source) qs.set('source', params.source)

  const queryKey = [
    'power-history',
    backend,
    params.scope,
    params.site,
    params.target ?? '',
    params.source ?? '',
    params.range,
  ] as const

  return queryOptions({
    queryKey,
    queryFn: async ({ signal }): Promise<PowerHistoryResponse> => {
      const res = await apiFetch(apiUrl(backend, `/telemetry/history/power?${qs.toString()}`), { signal })
      if (!res.ok) throw new Error(`power history ${params.scope}: HTTP ${res.status}`)
      return res.json()
    },
    placeholderData: (prev, prevQuery) =>
      isSamePowerHistoryTarget(prevQuery?.queryKey, queryKey) ? prev : undefined,
    staleTime: 60_000,
    retry: false,
  })
}

export function usePowerHistory(
  params: {
    scope: PowerHistoryScope
    site: string | null
    target?: string | null
    source?: DevicePowerSource | null
    range: HistoryRange
  },
  enabled: boolean,
) {
  const backend = useAppStore((s) => s.backend)
  const canQuery = !!enabled && !!params.site && (params.scope === 'site' || !!params.target)
  return useQuery({
    ...powerHistoryQueryOptions(backend, {
      scope: params.scope,
      site: params.site ?? '',
      target: params.target,
      source: params.source,
      range: params.range,
    }),
    enabled: canQuery,
  })
}
