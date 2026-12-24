import { queryOptions, useQuery } from '@tanstack/react-query'
import type { SitePowerTelemetry } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore, type ViewLevel } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 60_000

/** Gate site power polling on physical site/rack view AND loaded siteDetail (prevents 404 cold-site race). */
export function shouldPollSitePower(opts: {
  level: ViewLevel
  logical: boolean
  powerTelemetryAvailable: boolean
  hasSiteDetail: boolean
}): boolean {
  return (opts.level === 'site' || opts.level === 'rack') && !opts.logical && opts.powerTelemetryAvailable && opts.hasSiteDetail
}

export function sitePowerTelemetryQueryOptions(backend: Backend, siteName: string) {
  return queryOptions({
    queryKey: ['telemetry-power', backend, siteName] as const,
    queryFn: async ({ signal }): Promise<SitePowerTelemetry> => {
      const res = await apiFetch(apiUrl(backend, `/telemetry/sites/${encodeURIComponent(siteName)}/power`), { signal })
      if (!res.ok) throw new Error(`power telemetry ${siteName}: HTTP ${res.status}`)
      return res.json()
    },
    refetchInterval: (q) =>
      q.state.data && q.state.data.pduCount === 0 && q.state.data.measuredDeviceCount === 0 ? false : POLL_MS,
    retry: false,
  })
}

/** Live Prometheus PDU, rack, and per-device power telemetry for a site (no gNMI required). */
export function useSitePowerTelemetry(siteName: string | null, enabled: boolean): SitePowerTelemetry | undefined {
  const backend = useAppStore((s) => s.backend)
  const query = useQuery({
    ...sitePowerTelemetryQueryOptions(backend, siteName ?? ''),
    enabled: !!enabled && !!siteName,
  })
  const retain = useRetainOnTelemetryError(`site-power:${backend}:${siteName ?? ''}`, query)
  return query.isError && !retain ? undefined : query.data
}
