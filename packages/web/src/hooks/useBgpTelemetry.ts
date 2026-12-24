import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import type {
  BgpExternalStub,
  BgpMapResponse,
  BgpPeerSession,
  BgpStubSessionsResponse,
} from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 10_000
const NAPALM_SESSIONS_STALE_MS = 60_000

const EMPTY_RESPONSE: BgpMapResponse = {
  stubs: [],
  scrubActiveCount: 0,
  updatedAt: '',
}

export interface BgpTelemetryState {
  stubs: BgpExternalStub[]
  scrubActiveCount: number
  hasBgp: boolean
  isLoading: boolean
  isError: boolean
}

export function bgpTelemetryQueryOptions(backend: Backend, paused = false) {
  return queryOptions({
    queryKey: ['bgp-telemetry', backend] as const,
    queryFn: async ({ signal }): Promise<BgpMapResponse> => {
      const res = await apiFetch(apiUrl(backend, '/telemetry/bgp'), { signal })
      if (res.status === 404) return EMPTY_RESPONSE
      if (!res.ok) throw new Error(`bgp telemetry: HTTP ${res.status}`)
      return res.json()
    },
    refetchInterval: paused ? false : POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

export function toBgpTelemetryState(
  data: BgpMapResponse | undefined,
  isError: boolean,
  isLoading = false,
  retainOnError = false,
): BgpTelemetryState {
  if (!data || (isError && !retainOnError)) {
    return { stubs: [], scrubActiveCount: 0, hasBgp: false, isLoading: !isError && isLoading, isError }
  }
  return {
    stubs: data.stubs,
    scrubActiveCount: data.scrubActiveCount,
    hasBgp: data.stubs.length > 0,
    isLoading: false,
    isError,
  }
}

/** Polls /api/telemetry/bgp on the map when telemetry is available; degrades cleanly when absent. */
export function useBgpTelemetry(
  enabled: boolean,
  opts?: { paused?: boolean },
): BgpTelemetryState & { updatedAt: string } {
  const backend = useAppStore((s) => s.backend)
  const paused = opts?.paused ?? false
  const query = useQuery({ ...bgpTelemetryQueryOptions(backend, paused), enabled })
  const retainOnError = useRetainOnTelemetryError(`bgp:${backend}`, query)
  return useMemo(() => {
    const state = toBgpTelemetryState(
      enabled ? query.data : undefined,
      enabled && query.isError,
      enabled && query.isLoading,
      retainOnError,
    )
    return {
      ...state,
      updatedAt: enabled && query.data ? query.data.updatedAt : '',
    }
  }, [enabled, query.data, query.isError, query.isLoading, retainOnError])
}

export function bgpStubSessionsQueryOptions(backend: Backend, stubId: string) {
  return queryOptions({
    queryKey: ['bgp-stub-sessions', backend, stubId] as const,
    queryFn: async ({ signal }): Promise<BgpStubSessionsResponse> => {
      const res = await apiFetch(
        apiUrl(backend, `/telemetry/bgp/stubs/${encodeURIComponent(stubId)}/sessions`),
        { signal },
      )
      if (!res.ok) throw new Error(`bgp stub sessions: HTTP ${res.status}`)
      return res.json()
    },
    staleTime: NAPALM_SESSIONS_STALE_MS,
    retry: false,
  })
}

export interface BgpStubSessionsState {
  sessions: BgpPeerSession[] | null
  source: 'napalm' | 'gnmi' | null
  isLoading: boolean
  isError: boolean
  refetch: () => void
}

/** On-demand per-peer inbound prefix enrichment for multi-peer IXP stubs via server-side NAPALM. */
export function useBgpStubSessions(stubId: string | null, enabled: boolean): BgpStubSessionsState {
  const backend = useAppStore((s) => s.backend)
  const query = useQuery({
    ...bgpStubSessionsQueryOptions(backend, stubId ?? ''),
    enabled: enabled && Boolean(stubId),
  })
  return useMemo(
    () => ({
      sessions: enabled && query.data ? query.data.sessions : null,
      source: enabled && query.data ? query.data.source : null,
      isLoading: enabled && query.isFetching,
      isError: enabled && query.isError,
      refetch: () => {
        void query.refetch()
      },
    }),
    [enabled, query.data, query.isFetching, query.isError, query.refetch],
  )
}
