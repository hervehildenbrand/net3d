import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import type { CircuitLive } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 5_000

interface CircuitTelemetryResponse {
  circuits: Record<string, CircuitLive>
  unavailable?: string[]
}

export interface CircuitTelemetryState {
  live: Map<string, CircuitLive> | undefined
  /** Parts the server could not read for this answer. */
  unavailable?: readonly string[]
  isLoading: boolean
  isError: boolean
}

export function circuitTelemetryQueryOptions(backend: Backend, paused = false) {
  return queryOptions({
    queryKey: ['circuit-telemetry', backend] as const,
    queryFn: async ({ signal }): Promise<CircuitTelemetryResponse> => {
      const res = await apiFetch(apiUrl(backend, '/telemetry/circuits'), { signal })
      if (!res.ok) throw new Error(`circuits telemetry: HTTP ${res.status}`)
      return res.json()
    },
    refetchInterval: paused ? false : POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

export function toCircuitTelemetryState(
  data: CircuitTelemetryResponse | undefined,
  isLoading: boolean,
  isError: boolean,
  retainOnError = false,
): CircuitTelemetryState {
  if (!data || (isError && !retainOnError)) {
    return { live: undefined, isLoading: !isError && isLoading, isError }
  }
  return {
    live: new Map(Object.entries(data.circuits)),
    unavailable: data.unavailable,
    isLoading: false,
    isError,
  }
}

/** Latest circuit telemetry + feed loading/error status. */
export function useCircuitTelemetryState(
  enabled: boolean,
  opts?: { paused?: boolean },
): CircuitTelemetryState {
  const backend = useAppStore((s) => s.backend)
  const paused = opts?.paused ?? false
  const query = useQuery({ ...circuitTelemetryQueryOptions(backend, paused), enabled })
  const retainOnError = useRetainOnTelemetryError(`circuit:${backend}`, query)
  return useMemo(
    () => toCircuitTelemetryState(enabled ? query.data : undefined, enabled && query.isLoading, enabled && query.isError, retainOnError),
    [enabled, query.data, query.isLoading, query.isError, retainOnError],
  )
}
