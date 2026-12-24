import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAppStore } from '../store/useAppStore'
import { preloadSiteScene, preloadSiteDiagram } from '../scene/lazySiteScene'
import { logicalRulesQueryOptions } from './useLogicalRules'
import { siteDetailQueryOptions } from './useSiteDetail'

/**
 * Warm the site-detail query before the user commits to entering a site
 * (marker hover, zoom approaching the enter threshold), so the map→site
 * transition is a cache hit. The server pre-warms its own cache, so this
 * fetch is cheap.
 *
 * Preloads the right chunk: SiteDiagram in logical mode, SiteScene in physical.
 */
export function useSitePrefetch() {
  const queryClient = useQueryClient()
  const backend = useAppStore((s) => s.backend)
  const viewMode = useAppStore((s) => s.viewMode)

  return useCallback(
    (siteName: string) => {
      // Preload the right chunk based on view mode
      if (viewMode === 'logical') {
        void preloadSiteDiagram()
        // Also prefetch the logical rules so the diagram doesn't flash built-in rows
        void queryClient.prefetchQuery(logicalRulesQueryOptions())
      } else {
        void preloadSiteScene()
      }
      void queryClient.prefetchQuery(siteDetailQueryOptions(backend, siteName))
    },
    [queryClient, backend, viewMode],
  )
}
