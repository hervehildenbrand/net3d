import { queryOptions, useQuery } from '@tanstack/react-query'
import {
  computeSeriesStats,
  HISTORY_RANGE_SPECS,
  type HistoryRange,
  type TrafficHistoryResponse,
} from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { sameTargetPlaceholder } from '../lib/historyPlaceholder'
import { useAppStore } from '../store/useAppStore'

function unavailable(range: HistoryRange): TrafficHistoryResponse {
  return {
    available: false,
    range,
    stepSec: HISTORY_RANGE_SPECS[range].stepSec,
    source: null,
    points: [],
    rxStats: computeSeriesStats([]),
    txStats: computeSeriesStats([]),
  }
}

export interface InterfaceHistoryParams {
  device?: string | null
  iface?: string | null
  fallbackDevice?: string | null
  fallbackIface?: string | null
  mirror?: boolean
  /** Multi-interface aggregate targets (`device:iface`, prefix `~` to flip direction). */
  targets?: readonly string[]
  /** The open site, for a single port: the server refuses a device that site holds under a name another site owns. */
  site?: string | null
  range: HistoryRange
  includeErrors: boolean
}

export function interfaceHistoryQueryOptions(backend: Backend, p: InterfaceHistoryParams) {
  const targetKey = p.targets?.length ? p.targets.join(',') : ''
  const site = !targetKey && p.site ? p.site : ''
  const queryKey = [
    'history-interface',
    backend,
    targetKey,
    p.device ?? '',
    p.iface ?? '',
    p.fallbackDevice ?? '',
    p.fallbackIface ?? '',
    p.mirror ? 1 : 0,
    site, // part of the target: the same port name in another site is another device
    p.range,
    p.includeErrors ? 1 : 0,
  ] as const
  return queryOptions({
    queryKey,
    queryFn: async ({ signal }): Promise<TrafficHistoryResponse> => {
      const qs = new URLSearchParams({ range: p.range })
      if (p.includeErrors) qs.set('errors', '1')
      if (p.targets && p.targets.length > 0) {
        qs.set('target', p.targets.join(','))
      } else if (p.device && p.iface) {
        qs.set('device', p.device)
        qs.set('interface', p.iface)
        if (p.mirror) qs.set('mirror', '1')
        if (p.fallbackDevice && p.fallbackIface) {
          qs.set('fallbackDevice', p.fallbackDevice)
          qs.set('fallbackInterface', p.fallbackIface)
        }
        if (site) qs.set('site', site)
      } else {
        return unavailable(p.range)
      }
      const res = await apiFetch(apiUrl(backend, `/telemetry/history/interface?${qs.toString()}`), {
        signal,
      })
      if (res.status === 404) return unavailable(p.range)
      if (!res.ok) throw new Error(`traffic history: HTTP ${res.status}`)
      return res.json()
    },
    staleTime: HISTORY_RANGE_SPECS[p.range].cacheTtlMs,
    placeholderData: sameTargetPlaceholder(queryKey, 9),
    retry: false,
  })
}

export interface CircuitHistoryParams {
  cids: readonly string[]
  fromSite: string
  toSite: string
  /** Optional `device:iface` (or `~device:iface`) fallback ends for LLDP-only edges. */
  fallbackEnds?: readonly string[]
  range: HistoryRange
  includeErrors: boolean
}

export function circuitHistoryQueryOptions(backend: Backend, p: CircuitHistoryParams) {
  const queryKey = [
    'history-circuit',
    backend,
    p.fromSite,
    p.toSite,
    p.cids.join(','),
    (p.fallbackEnds ?? []).join(','),
    p.range,
    p.includeErrors ? 1 : 0,
  ] as const
  return queryOptions({
    queryKey,
    queryFn: async ({ signal }): Promise<TrafficHistoryResponse> => {
      if (p.cids.length === 0 && (!p.fallbackEnds || p.fallbackEnds.length === 0)) {
        return unavailable(p.range)
      }
      const qs = new URLSearchParams({
        fromSite: p.fromSite,
        toSite: p.toSite,
        range: p.range,
      })
      if (p.cids.length > 0) qs.set('cids', p.cids.join(','))
      if (p.fallbackEnds && p.fallbackEnds.length > 0) qs.set('ends', p.fallbackEnds.join(','))
      if (p.includeErrors) qs.set('errors', '1')
      const res = await apiFetch(apiUrl(backend, `/telemetry/history/circuit?${qs.toString()}`), {
        signal,
      })
      if (res.status === 404) return unavailable(p.range)
      if (!res.ok) throw new Error(`circuit history: HTTP ${res.status}`)
      return res.json()
    },
    staleTime: HISTORY_RANGE_SPECS[p.range].cacheTtlMs,
    placeholderData: sameTargetPlaceholder(queryKey, 6),
    retry: false,
  })
}

export function useInterfaceHistory(params: InterfaceHistoryParams, enabled: boolean) {
  const backend = useAppStore((s) => s.backend)
  const site = useAppStore((s) => s.selectedSiteName)
  const hasTarget = (params.targets && params.targets.length > 0) || (!!params.device && !!params.iface)
  return useQuery({ ...interfaceHistoryQueryOptions(backend, { site, ...params }), enabled: enabled && hasTarget })
}

export function useCircuitHistory(params: CircuitHistoryParams, enabled: boolean) {
  const backend = useAppStore((s) => s.backend)
  const hasTarget = params.cids.length > 0 || (params.fallbackEnds?.length ?? 0) > 0
  return useQuery({ ...circuitHistoryQueryOptions(backend, params), enabled: enabled && hasTarget })
}
