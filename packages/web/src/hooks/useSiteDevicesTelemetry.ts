import { queryOptions, useQuery } from '@tanstack/react-query'
import type { DeviceLiveInfo, SiteDevicesTelemetry } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { siteTelemetryPoll } from './useSiteTelemetry'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 15_000

/** Normalize `?view=summary` responses so omitted deep arrays default to empty arrays for typed consumers. */
export function normalizeSiteDevicesTelemetry(raw: SiteDevicesTelemetry): SiteDevicesTelemetry {
  const devices: Record<string, DeviceLiveInfo> = {}
  for (const [name, info] of Object.entries(raw.devices)) {
    devices[name] = {
      ...info,
      ...(info.hardware
        ? {
            hardware: {
              ...info.hardware,
              psus: info.hardware.psus ?? [],
              fans: info.hardware.fans ?? [],
              tempSensors: info.hardware.tempSensors ?? [],
            },
          }
        : {}),
      ...(info.resources
        ? {
            resources: {
              ...info.resources,
              componentCpus: info.resources.componentCpus ?? [],
            },
          }
        : {}),
      ...(info.qos
        ? {
            qos: {
              ...info.qos,
              queues: info.qos.queues ?? [],
              pfc: info.qos.pfc ?? [],
            },
          }
        : {}),
      ...(info.pipeline
        ? {
            pipeline: {
              ...info.pipeline,
              components: info.pipeline.components ?? [],
            },
          }
        : {}),
      ...(info.forwarding
        ? {
            forwarding: {
              ...info.forwarding,
              instances: info.forwarding.instances ?? [],
            },
          }
        : {}),
      ...(info.bgp
        ? {
            bgp: {
              ...info.bgp,
              vrfs: info.bgp.vrfs ?? [],
            },
          }
        : {}),
      ...(info.evpn
        ? {
            evpn: {
              ...info.evpn,
              esis: info.evpn.esis ?? [],
            },
          }
        : {}),
      ...(info.vxlan
        ? {
            vxlan: {
              ...info.vxlan,
              vnis: info.vxlan.vnis ?? [],
            },
          }
        : {}),
    }
  }
  return { devices }
}

export function siteDevicesTelemetryQueryOptions(backend: Backend, siteName: string) {
  return queryOptions({
    queryKey: ['telemetry-devices', backend, siteName] as const,
    queryFn: async ({ signal }): Promise<SiteDevicesTelemetry> => {
      const res = await apiFetch(
        apiUrl(backend, `/telemetry/sites/${encodeURIComponent(siteName)}/devices?view=summary`),
        { signal },
      )
      if (!res.ok) throw new Error(`device telemetry ${siteName}: HTTP ${res.status}`)
      return normalizeSiteDevicesTelemetry((await res.json()) as SiteDevicesTelemetry)
    },
    refetchInterval: (q) => (q.state.data && Object.keys(q.state.data.devices).length === 0 ? false : POLL_MS),
    retry: false,
  })
}

export function deviceDetailTelemetryQueryOptions(backend: Backend, siteName: string, deviceName: string) {
  return queryOptions({
    queryKey: ['telemetry-device-detail', backend, siteName, deviceName] as const,
    queryFn: async ({ signal }): Promise<DeviceLiveInfo | null> => {
      const res = await apiFetch(
        apiUrl(
          backend,
          `/telemetry/sites/${encodeURIComponent(siteName)}/devices/${encodeURIComponent(deviceName)}`,
        ),
        { signal },
      )
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`device telemetry ${siteName}/${deviceName}: HTTP ${res.status}`)
      const body = (await res.json()) as { device?: DeviceLiveInfo | null }
      return body.device ?? null
    },
    refetchInterval: (q) => (q.state.data === null ? false : POLL_MS),
    retry: false,
  })
}

/**
 * Decide whether `/api/telemetry/sites/:site/devices` (15s device-health poll) should run.
 * In 2D Logical Site Diagram (`isSiteDiagram`), skip the poll unless a device drawer is open.
 */
export function shouldPollSiteDevices(
  siteTelemetryEnabled: boolean,
  isSiteDiagram: boolean,
  hasSelectedDevice: boolean,
): boolean {
  return siteTelemetryEnabled && (!isSiteDiagram || hasSelectedDevice)
}

/** Live device-level gNMI facts, NetBox drift flags, and hardware health summary for a site. */
export function useSiteDevicesTelemetry(siteName: string | null, enabled: boolean): SiteDevicesTelemetry | undefined {
  const backend = useAppStore((s) => s.backend)
  const query = useQuery({
    ...siteDevicesTelemetryQueryOptions(backend, siteName ?? ''),
    enabled: !!enabled && !!siteName,
    refetchInterval: siteTelemetryPoll(POLL_MS),
  })
  const retain = useRetainOnTelemetryError(`site-devices:${backend}:${siteName ?? ''}`, query)
  return query.isError && !retain ? undefined : query.data
}

/** Full per-device gNMI hardware/QoS/pipeline/forwarding detail plus initial loading state for NAPALM gating. */
export function useDeviceDetailTelemetryState(
  siteName: string | null,
  deviceName: string | null,
  enabled: boolean,
): { data: DeviceLiveInfo | undefined; isPending: boolean } {
  const backend = useAppStore((s) => s.backend)
  const active = !!enabled && !!siteName && !!deviceName
  const query = useQuery({
    ...deviceDetailTelemetryQueryOptions(backend, siteName ?? '', deviceName ?? ''),
    enabled: active,
  })
  const retain = useRetainOnTelemetryError(
    `device-detail:${backend}:${siteName ?? ''}:${deviceName ?? ''}`,
    query,
  )
  const data = query.isError && !retain ? undefined : (query.data ?? undefined)
  return { data, isPending: active && query.isPending }
}
