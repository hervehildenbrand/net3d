import { queryOptions, useQuery } from '@tanstack/react-query'
import type { DeviceLiveInfo, LiveIface } from '@net3d/shared'
import { apiFetch, apiUrl } from '../lib/api'
import type { Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import type { Capabilities } from './useCapabilities'

export type NapalmMethod =
  | 'get_facts'
  | 'get_environment'
  | 'get_interfaces'
  | 'get_lldp_neighbors'

const STALE_MS: Record<NapalmMethod, number> = {
  get_facts: 30_000,
  get_environment: 15_000,
  get_interfaces: 10_000,
  get_lldp_neighbors: 15_000,
}

export class UnreachableError extends Error {}
export class BusyError extends Error {}

/** The server queues NAPALM calls, so a 429 means "still busy": retry those only. */
export const retryBusy = (failureCount: number, error: Error): boolean =>
  error instanceof BusyError && failureCount < 3

export const napalmQueryKey = (backend: Backend, deviceId: string | null, method: NapalmMethod) =>
  ['napalm', backend, deviceId, method] as const

export async function fetchNapalm<T>(
  backend: Backend,
  deviceId: string,
  method: NapalmMethod,
  signal: AbortSignal,
): Promise<T> {
  const res = await apiFetch(apiUrl(backend, `/devices/${encodeURIComponent(deviceId)}/napalm/${method}`), { signal })
  if (res.status === 429 || res.status === 502 || res.status === 504) throw new BusyError('napalm busy')
  if (res.status === 503) throw new UnreachableError('device unreachable')
  if (!res.ok) throw new Error(`napalm ${method}: HTTP ${res.status}`)
  const body = await res.json()
  return body[method] as T
}

/** gNMI is streaming this device's interfaces: at least one reported and not stale. */
export const gnmiCoversInterfaces = (live: Record<string, { stale: boolean }> | undefined): boolean =>
  !!live && Object.values(live).some((i) => !i.stale)

/** gNMI populates core system facts beyond hostname alone (EOS, PTX EVO, MX204, IOS-XR; false on ACX5448). */
export const gnmiCoversFacts = (liveDevice: DeviceLiveInfo | undefined): boolean =>
  Boolean(liveDevice?.facts && (liveDevice.facts.softwareVersion || liveDevice.facts.bootTime))

/** gNMI populates both CPU/memory resources and chassis hardware sensors (false on ACX5448 without /components). */
export const gnmiCoversEnvironment = (liveDevice: DeviceLiveInfo | undefined): boolean =>
  Boolean(liveDevice?.resources && liveDevice?.hardware)

export interface DeviceNapalmTargets {
  factsId: string | null
  envId: string | null
  ifacesId: string | null
  showFactsSection: boolean
  showEnvSection: boolean
  useGnmiIfaces: boolean
}

/**
 * Decide which NAPALM queries should fire for DevicePanel.
 * Defers SSH fallback while initial gNMI telemetry is still loading so gNMI-monitored devices never trigger a premature race call.
 */
export function deviceNapalmTargets(opts: {
  deviceId: string
  napalmAvailable: boolean
  telemetryAvailable: boolean
  telemetryPending: boolean
  deviceDetailPending: boolean
  liveDevice: DeviceLiveInfo | undefined
  deviceIfaces: Record<string, LiveIface> | undefined
}): DeviceNapalmTargets {
  const useGnmiIfaces = gnmiCoversInterfaces(opts.deviceIfaces)
  if (!opts.napalmAvailable) {
    return {
      factsId: null,
      envId: null,
      ifacesId: null,
      showFactsSection: false,
      showEnvSection: false,
      useGnmiIfaces,
    }
  }
  const waitingForDeviceDetail = opts.telemetryAvailable && opts.deviceDetailPending && !opts.liveDevice
  const waitingForSiteIfaces = opts.telemetryAvailable && opts.telemetryPending && !useGnmiIfaces
  const needFacts = !waitingForDeviceDetail && !gnmiCoversFacts(opts.liveDevice)
  const needEnv = !waitingForDeviceDetail && !gnmiCoversEnvironment(opts.liveDevice)
  const needIfaces = !waitingForSiteIfaces && !useGnmiIfaces
  return {
    factsId: needFacts ? opts.deviceId : null,
    envId: needEnv ? opts.deviceId : null,
    ifacesId: needIfaces ? opts.deviceId : null,
    showFactsSection: needFacts,
    showEnvSection: needEnv,
    useGnmiIfaces,
  }
}

/** Site LLDP discovery is useful whenever either gNMI telemetry or NetBox NAPALM is available. */
export const shouldDiscoverSiteLldp = (
  caps: Pick<Capabilities, 'napalmAvailable' | 'telemetryAvailable'>,
  hasSiteDetail: boolean,
): boolean => (caps.napalmAvailable || caps.telemetryAvailable) && hasSiteDetail

/** `poll: false` stops the 10 s get_interfaces refresh (e.g. when gNMI already streams the device). */
export function napalmQueryOptions<T = unknown>(
  backend: Backend,
  deviceId: string | null,
  method: NapalmMethod,
  opts?: { poll?: boolean },
) {
  return queryOptions({
    queryKey: napalmQueryKey(backend, deviceId, method),
    queryFn: ({ signal }) => fetchNapalm<T>(backend, deviceId!, method, signal),
    enabled: !!deviceId,
    staleTime: STALE_MS[method],
    // keep interface state fresh while a device is being watched
    refetchInterval: method === 'get_interfaces' && (opts?.poll ?? true) ? 10_000 : false,
    retry: retryBusy, // retry transient 429/502/504 (server restart or busy); never retry 503 unreachable
  })
}

export function useNapalm<T = unknown>(deviceId: string | null, method: NapalmMethod, opts?: { poll?: boolean }) {
  const backend = useAppStore((s) => s.backend)
  return useQuery(napalmQueryOptions<T>(backend, deviceId, method, opts))
}
