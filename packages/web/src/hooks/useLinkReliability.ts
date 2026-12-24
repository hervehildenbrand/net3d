import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import type {
  LinkReliabilityDetailResponse,
  LinkReliabilityResponse,
  ReliabilityWindow,
} from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const FAST_POLL_MS = 30_000
const AMBIENT_POLL_MS = 60_000
const DETAIL_STALE_MS = 15_000
const MAX_DETAIL_IDS = 12

export interface LinkReliabilityState {
  data: LinkReliabilityResponse | undefined
  isLoading: boolean
  isError: boolean
  refetch: () => void
}

export interface LinkReliabilityDetailState {
  data: LinkReliabilityDetailResponse | undefined
  isLoading: boolean
  isError: boolean
  refetch: () => void
}

function normalizeDetailIds(ids: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const raw of ids) {
    const trimmed = raw.trim()
    if (trimmed) unique.add(trimmed)
  }
  return [...unique].sort().slice(0, MAX_DETAIL_IDS)
}

/**
 * React Query options for `/api/telemetry/reliability?window=<w>`.
 * Returns `null` on 404 (TanStack Query v5 forbids `undefined` from `queryFn`);
 * `useLinkReliability` exposes `undefined` to consumers.
 */
export function linkReliabilityQueryOptions(
  backend: Backend,
  window: ReliabilityWindow,
  opts?: { paused?: boolean; fastPoll?: boolean },
) {
  const paused = opts?.paused ?? false
  const fastPoll = opts?.fastPoll ?? false
  return queryOptions({
    queryKey: ['link-reliability', backend, window] as const,
    queryFn: async ({ signal }): Promise<LinkReliabilityResponse | null> => {
      const res = await apiFetch(
        apiUrl(backend, `/telemetry/reliability?window=${encodeURIComponent(window)}`),
        { signal },
      )
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`link reliability: HTTP ${res.status}`)
      return (await res.json()) as LinkReliabilityResponse
    },
    refetchInterval: paused ? false : fastPoll ? FAST_POLL_MS : AMBIENT_POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

/** Polls backbone IS-IS link reliability summary with ambient (60s) or active-overlay (30s) cadence. */
export function useLinkReliability(
  window: ReliabilityWindow,
  enabled: boolean,
  opts?: { paused?: boolean; fastPoll?: boolean },
): LinkReliabilityState {
  const backend = useAppStore((s) => s.backend)
  const query = useQuery({ ...linkReliabilityQueryOptions(backend, window, opts), enabled })
  const retainOnError = useRetainOnTelemetryError(`link-reliability:${backend}:${window}`, query)
  return useMemo(() => {
    const isError = enabled && query.isError
    const raw = enabled ? query.data : undefined
    const data = !raw || (isError && !retainOnError) ? undefined : raw
    return {
      data,
      isLoading: enabled && !isError && query.isLoading,
      isError,
      refetch: () => {
        void query.refetch()
      },
    }
  }, [enabled, query.data, query.isLoading, query.isError, query.refetch, retainOnError])
}

/**
 * React Query options for `/api/telemetry/reliability/link?ids=...&window=<w>`.
 * Deduplicates, sorts, and caps `ids` at 12; returns `null` on 404 or empty `ids`.
 */
export function linkReliabilityDetailQueryOptions(
  backend: Backend,
  ids: readonly string[],
  window: ReliabilityWindow,
) {
  const normalized = normalizeDetailIds(ids)
  const joined = normalized.join(',')
  return queryOptions({
    queryKey: ['link-reliability-detail', backend, window, joined] as const,
    queryFn: async ({ signal }): Promise<LinkReliabilityDetailResponse | null> => {
      if (normalized.length === 0) return null
      const res = await apiFetch(
        apiUrl(
          backend,
          `/telemetry/reliability/link?ids=${encodeURIComponent(joined)}&window=${encodeURIComponent(window)}`,
        ),
        { signal },
      )
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`link reliability detail: HTTP ${res.status}`)
      return (await res.json()) as LinkReliabilityDetailResponse
    },
    staleTime: DETAIL_STALE_MS,
    retry: false,
  })
}

/** On-demand full-window bucket & outage-interval detail for up to 12 selected backbone links. */
export function useLinkReliabilityDetail(
  ids: readonly string[],
  window: ReliabilityWindow,
  enabled: boolean,
): LinkReliabilityDetailState {
  const backend = useAppStore((s) => s.backend)
  const normalized = useMemo(() => normalizeDetailIds(ids), [ids])
  const active = enabled && normalized.length > 0
  const query = useQuery({
    ...linkReliabilityDetailQueryOptions(backend, normalized, window),
    enabled: active,
  })
  return useMemo(
    () => ({
      data: active && !query.isError && query.data ? query.data : undefined,
      isLoading: active && !query.isError && query.isLoading,
      isError: active && query.isError,
      refetch: () => {
        void query.refetch()
      },
    }),
    [active, query.data, query.isLoading, query.isError, query.refetch],
  )
}
