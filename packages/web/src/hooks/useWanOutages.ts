import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import {
  WAN_OUTAGES_VERSION,
  type BgpExternalStub,
  type LogicalLayer,
  type MapAlarm,
  type WanOutageRecord,
  type WanOutagesResponse,
} from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import type { ArcLine } from '../map/arcLines'
import { useAppStore } from '../store/useAppStore'
import { useRetainOnTelemetryError } from './telemetryRetention'

const POLL_MS = 15_000
const IGP_REQUIRED_LAYERS: LogicalLayer[] = ['isis', 'ospf']

export const EMPTY_WAN_OUTAGES: WanOutagesResponse = {
  version: WAN_OUTAGES_VERSION,
  active: [],
  adminDown: [],
  history: [],
  summary: {
    activeTotal: 0,
    adminDownTotal: 0,
    recovered24h: 0,
    byCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
    adminDownByCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
  },
  lastPolledAt: null,
  updatedAt: '',
}

export interface WanOutagesState {
  data: WanOutagesResponse
  isLoading: boolean
  isError: boolean
  refetch: () => void
}

/** React Query options for `/api/telemetry/wan-outages` (15s poll; 404 degrades to empty response). */
export function wanOutagesQueryOptions(backend: Backend, paused = false) {
  return queryOptions({
    queryKey: ['wan-outages', backend] as const,
    queryFn: async ({ signal }): Promise<WanOutagesResponse> => {
      const res = await apiFetch(apiUrl(backend, '/telemetry/wan-outages'), { signal })
      if (res.status === 404) return EMPTY_WAN_OUTAGES
      if (!res.ok) throw new Error(`wan outages: HTTP ${res.status}`)
      return (await res.json()) as WanOutagesResponse
    },
    refetchInterval: paused ? false : POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

/** Normalize raw WAN outages query state into a stable panel-ready shape. */
export function toWanOutagesState(
  data: WanOutagesResponse | undefined,
  isLoading: boolean,
  isError: boolean,
  retainOnError = false,
): Omit<WanOutagesState, 'refetch'> {
  if (!data || (isError && !retainOnError)) {
    return { data: EMPTY_WAN_OUTAGES, isLoading: !isError && isLoading, isError }
  }
  return {
    data,
    isLoading: false,
    isError,
  }
}

function sitePairMatches(line: Pick<ArcLine, 'siteA' | 'siteZ'>, siteA: string, siteZ: string): boolean {
  return (
    (line.siteA === siteA && line.siteZ === siteZ) ||
    (line.siteA === siteZ && line.siteZ === siteA)
  )
}

function edgeNodesMatch(
  edgeNodes: readonly [string, string] | undefined,
  deviceA: string,
  deviceB: string,
): boolean {
  if (!edgeNodes) return false
  return (
    (edgeNodes[0] === deviceA && edgeNodes[1] === deviceB) ||
    (edgeNodes[0] === deviceB && edgeNodes[1] === deviceA)
  )
}

function findSiteCoords(
  sites: ReadonlyArray<{ name: string; latitude: number | null; longitude: number | null }>,
  siteName: string,
): [number, number] | null {
  const match = sites.find((s) => s.name === siteName)
  if (!match || match.latitude === null || match.longitude === null) return null
  return [match.latitude, match.longitude]
}

/**
 * Resolve a server-tracked WAN outage record into a `MapAlarm` usable by the map Zoom / Inspect
 * handlers across active, admin-down, and historical (recovered) records.
 */
export function resolveWanOutageMapAlarm(
  record: WanOutageRecord,
  lines: readonly ArcLine[],
  bgpStubs: readonly BgpExternalStub[],
  sites: ReadonlyArray<{ name: string; latitude: number | null; longitude: number | null }>,
): MapAlarm | null {
  const isDown = record.status === 'down'
  const severity = isDown ? 'crit' : 'warn'
  const target = record.target

  if (target.type === 'circuit') {
    const line =
      lines.find((l) => l.cids.includes(target.cid)) ??
      lines.find((l) => record.cids.some((c) => l.cids.includes(c))) ??
      lines.find((l) => sitePairMatches(l, target.siteA, target.siteZ))
    if (!line) return null
    const requiredLayers: LogicalLayer[] =
      line.layersPresent && line.layersPresent.length > 0 ? [...line.layersPresent] : ['physical']
    return {
      id: `link:${line.key}`,
      kind: isDown ? 'down' : 'warn',
      severity,
      isDown,
      title: record.title,
      subtitle: record.subtitle,
      reasons: record.reasons,
      target: {
        type: 'link',
        linkKey: line.key,
        siteA: line.siteA,
        siteZ: line.siteZ,
        paths: line.paths.whole,
        requiredLayers,
        cids: line.cids.length > 0 ? [...line.cids] : [target.cid],
        ...(line.edgeNodes ? { edgeNodes: line.edgeNodes } : {}),
      },
    }
  }

  if (target.type === 'igp') {
    const line =
      lines.find((l) => edgeNodesMatch(l.edgeNodes, target.deviceA, target.deviceB)) ??
      lines.find((l) => sitePairMatches(l, target.siteA, target.siteZ))
    if (!line) return null
    return {
      id: `link:${line.key}`,
      kind: isDown ? 'down' : 'igp',
      severity,
      isDown,
      title: record.title,
      subtitle: record.subtitle,
      reasons: record.reasons,
      target: {
        type: 'link',
        linkKey: line.key,
        siteA: line.siteA,
        siteZ: line.siteZ,
        paths: line.paths.whole,
        requiredLayers: [...IGP_REQUIRED_LAYERS],
        ...(line.cids.length > 0 ? { cids: [...line.cids] } : {}),
        edgeNodes: line.edgeNodes ?? [target.deviceA, target.deviceB],
      },
    }
  }

  const stub = bgpStubs.find((s) => s.id === target.stubId)
  const site = stub?.site ?? target.site
  const category = stub?.category ?? target.category
  const latLng = findSiteCoords(sites, site)
  if (!stub && !latLng) return null

  return {
    id: `bgp:${target.stubId}`,
    kind: isDown ? 'down' : 'bgp',
    severity,
    isDown,
    title: record.title,
    subtitle: record.subtitle,
    reasons: record.reasons,
    target: {
      type: 'bgp',
      stubId: target.stubId,
      site,
      category,
      latLng,
    },
  }
}

/** Polls `/api/telemetry/wan-outages` on the map when telemetry is available; degrades cleanly on 404. */
export function useWanOutages(enabled: boolean, opts?: { paused?: boolean }): WanOutagesState {
  const backend = useAppStore((s) => s.backend)
  const paused = opts?.paused ?? false
  const query = useQuery({ ...wanOutagesQueryOptions(backend, paused), enabled })
  const retainOnError = useRetainOnTelemetryError(`wan-outages:${backend}`, query)
  return useMemo(() => {
    const base = toWanOutagesState(
      enabled ? query.data : undefined,
      enabled && query.isLoading,
      enabled && query.isError,
      retainOnError,
    )
    return {
      ...base,
      refetch: () => {
        void query.refetch()
      },
    }
  }, [enabled, query.data, query.isLoading, query.isError, query.refetch, retainOnError])
}
