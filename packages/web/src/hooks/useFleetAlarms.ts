import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import type { DeviceHealthAlarm, FleetDeviceAlarmsResponse } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import type { DeviceIndexEntry } from '../lib/deviceSearch'
import { useAppStore, type DeviceFocusTarget } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 15_000

const EMPTY_RESPONSE: FleetDeviceAlarmsResponse = {
  alarms: [],
  updatedAt: '',
}

export interface FleetAlarmsState {
  alarms: DeviceHealthAlarm[]
  /** Parts the server could not read for this answer. */
  unavailable?: readonly string[]
  isLoading: boolean
  isError: boolean
}

export type DeviceAlarmInspectResolution =
  | { kind: 'device'; target: DeviceFocusTarget }
  | { kind: 'site'; siteName: string }

/** React Query options for consolidated fleet-wide device health alarms. */
export function fleetAlarmsQueryOptions(backend: Backend, paused = false) {
  return queryOptions({
    queryKey: ['fleet-alarms', backend] as const,
    queryFn: async ({ signal }): Promise<FleetDeviceAlarmsResponse> => {
      const res = await apiFetch(apiUrl(backend, '/telemetry/alarms'), { signal })
      if (res.status === 404) return EMPTY_RESPONSE
      if (!res.ok) throw new Error(`fleet alarms: HTTP ${res.status}`)
      return res.json()
    },
    refetchInterval: paused ? false : POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

/** Normalize raw fleet alarm query state into a stable panel-ready shape. */
export function toFleetAlarmsState(
  data: FleetDeviceAlarmsResponse | undefined,
  isLoading: boolean,
  isError: boolean,
  retainOnError = false,
): FleetAlarmsState {
  if (!data || (isError && !retainOnError)) {
    return { alarms: [], isLoading: !isError && isLoading, isError }
  }
  return {
    alarms: data.alarms,
    unavailable: data.unavailable,
    isLoading: false,
    isError,
  }
}

/** Resolve a map device alarm Inspect action to its device focus target (racked or unracked), or fall back to its site. */
export function resolveDeviceAlarmInspect(
  target: { device: string; site: string },
  devices: readonly DeviceIndexEntry[] | undefined,
): DeviceAlarmInspectResolution {
  const entry = devices?.find((d) => d.name === target.device && d.siteName === target.site)
  if (entry) {
    return {
      kind: 'device',
      target: { siteName: entry.siteName, rackId: entry.rackId ?? '', deviceId: entry.id },
    }
  }
  return { kind: 'site', siteName: target.site }
}

/** Polls /api/telemetry/alarms on the map when telemetry is available; degrades cleanly when absent. */
export function useFleetAlarms(enabled: boolean, opts?: { paused?: boolean }): FleetAlarmsState {
  const backend = useAppStore((s) => s.backend)
  const paused = opts?.paused ?? false
  const query = useQuery({ ...fleetAlarmsQueryOptions(backend, paused), enabled })
  const retainOnError = useRetainOnTelemetryError(`fleet-alarms:${backend}`, query)
  return useMemo(
    () => toFleetAlarmsState(enabled ? query.data : undefined, enabled && query.isLoading, enabled && query.isError, retainOnError),
    [enabled, query.data, query.isLoading, query.isError, retainOnError],
  )
}
