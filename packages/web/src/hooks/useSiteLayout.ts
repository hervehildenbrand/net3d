import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { SiteLayout } from '@net3d/shared'
import { preconditionHeaders, throwIfConflict } from '../lib/layoutConflict'
import { apiFetch } from '../lib/api'
import { capabilitiesQueryOptions } from './useCapabilities'

/**
 * Custom floor-plan layouts are backend-agnostic: a site's physical footprint is
 * the same whether the data comes from NetBox or Infrahub. They are therefore
 * keyed by site name and ALWAYS served via the `/api` prefix (NOT apiUrl(backend)),
 * so in the dual-backend deploy only the NetBox app instance stores them — no
 * shared volume and no second nginx write carve-out needed.
 */
const layoutUrl = (site: string): string => `/api/layouts/${encodeURIComponent(site)}`

/** Query options for a site's saved layout; null when none has been saved (204 or 404). */
export function siteLayoutQueryOptions(siteName: string | null) {
  return queryOptions<SiteLayout | null>({
    queryKey: ['layout', siteName],
    queryFn: async () => {
      const res = await apiFetch(layoutUrl(siteName!))
      if (res.status === 204 || res.status === 404) return null
      if (!res.ok) throw new Error(`layout ${siteName}: HTTP ${res.status}`)
      return res.json()
    },
    enabled: !!siteName,
    staleTime: 60_000,
  })
}

/** Fetch the saved layout for a site; null when none has been saved (204 or 404). */
export function useSiteLayoutQuery(siteName: string | null) {
  return useQuery(siteLayoutQueryOptions(siteName))
}

/** Forced refetch to start an edit session from the server's copy; REJECTS when it cannot be read. */
export function refetchSiteLayout(qc: QueryClient, siteName: string): Promise<SiteLayout | null> {
  return qc.fetchQuery({ ...siteLayoutQueryOptions(siteName), staleTime: 0 })
}

/** What this deployment allows: open the editor (canEdit) and/or persist (canSave). */
export interface LayoutCapability {
  /** Editor UI is available (full-edit OR sandbox/preview). */
  canEdit: boolean
  /** Changes can be persisted to the server (full-edit only). */
  canSave: boolean
}

/**
 * Layout capability for this deployment. Read from the NetBox-side /api/meta (the
 * instance that stores layouts), NOT the active-backend prefix — so it reflects
 * the real write capability regardless of which backend is shown. `layoutPreview`
 * opens the editor as a local sandbox (drag/rotate/rooms) with saving disabled.
 */
export function useLayoutCapability(): LayoutCapability {
  const qc = useQueryClient()
  const seeded = qc.getQueryData<LayoutCapability>(['layoutCapability'])
  const { data } = useQuery({
    ...capabilitiesQueryOptions('netbox'),
    enabled: !seeded,
  })
  if (seeded) return seeded
  return {
    canEdit: Boolean(data?.layoutEditable || data?.layoutPreview),
    canSave: Boolean(data?.layoutEditable),
  }
}

export interface SaveLayoutVars {
  siteName: string
  layout: Pick<SiteLayout, 'racks' | 'rooms' | 'floor'>
  /** updatedAt the edit started from; null = nothing was saved yet. */
  baseUpdatedAt: string | null
}

/**
 * PUT a site's layout, refused with LayoutConflictError (412) when someone else
 * saved since `baseUpdatedAt`. Caches the server's stamped copy so the scene
 * re-applies it and the next save is based on it.
 */
export async function saveLayout(
  qc: QueryClient,
  { siteName, layout, baseUpdatedAt }: SaveLayoutVars,
): Promise<SiteLayout> {
  const res = await apiFetch(layoutUrl(siteName), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...preconditionHeaders(baseUpdatedAt) },
    body: JSON.stringify(layout),
  })
  await throwIfConflict<SiteLayout>(res)
  if (!res.ok) throw new Error(`save layout ${siteName}: HTTP ${res.status}`)
  const saved = (await res.json()) as SiteLayout
  // a GET started before the PUT must not land on top of the saved copy
  await qc.cancelQueries({ queryKey: ['layout', siteName] })
  qc.setQueryData(['layout', siteName], saved)
  return saved
}

export function useSaveLayout() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (vars: SaveLayoutVars) => saveLayout(qc, vars) })
}
