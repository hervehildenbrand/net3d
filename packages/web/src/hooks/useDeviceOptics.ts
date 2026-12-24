import { queryOptions, useQuery } from '@tanstack/react-query'
import type { DeviceOpticsResponse, LinkOpticSummary } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 30_000

export function deviceOpticsQueryOptions(backend: Backend, siteName: string, deviceName: string) {
  return queryOptions({
    queryKey: ['telemetry-device-optics', backend, siteName, deviceName] as const,
    queryFn: async ({ signal }): Promise<DeviceOpticsResponse> => {
      const res = await apiFetch(
        apiUrl(
          backend,
          `/telemetry/sites/${encodeURIComponent(siteName)}/devices/${encodeURIComponent(deviceName)}/optics`,
        ),
        { signal },
      )
      if (!res.ok) throw new Error(`device optics ${deviceName}: HTTP ${res.status}`)
      return res.json()
    },
    staleTime: POLL_MS,
    // Allow one retry after a first empty response (the collector may still be connecting).
    refetchInterval: (q) =>
      q.state.data && Object.keys(q.state.data.optics).length === 0 && (q.state.dataUpdateCount ?? 2) >= 2
        ? false
        : POLL_MS,
    retry: false,
  })
}

/** Per-port live gNMI transceiver optics for one device (fetched only while DevicePanel is open). */
export function useDeviceOptics(
  siteName: string | null,
  deviceName: string | null,
  enabled: boolean,
): Record<string, LinkOpticSummary> | undefined {
  const backend = useAppStore((s) => s.backend)
  const query = useQuery({
    ...deviceOpticsQueryOptions(backend, siteName ?? '', deviceName ?? ''),
    enabled: !!enabled && !!siteName && !!deviceName,
  })
  const retain = useRetainOnTelemetryError(`device-optics:${backend}:${siteName ?? ''}:${deviceName ?? ''}`, query)
  return query.isError && !retain ? undefined : query.data?.optics
}
