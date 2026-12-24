import { useQuery } from '@tanstack/react-query'
import { apiUrl } from '../lib/api'

/**
 * Does a net3d server reading from Infrahub answer behind `/api-infrahub`?
 * An install with only NetBox serves its own web page there with status 200, so the status
 * alone proves nothing: the body must say `backend: "infrahub"`.
 */
export function infrahubServerQueryOptions() {
  return {
    queryKey: ['infrahub-server'] as const,
    queryFn: async (): Promise<boolean> => {
      try {
        // Plain fetch, not apiFetch: a 401 from a second server that does not share the
        // session must not sign the visitor out of the first one.
        const res = await fetch(apiUrl('infrahub', '/meta'))
        if (!res.ok) return false
        const body = (await res.json()) as { backend?: unknown } | null
        return body?.backend === 'infrahub'
      } catch {
        return false
      }
    },
    retry: false as const,
    staleTime: 60_000,
    // Installs without Infrahub ask once per page load; a present one is re-checked every minute.
    refetchInterval: (query: { state: { data?: boolean } }): number | false => (query.state.data ? 60_000 : false),
  }
}

/** `false` until a real Infrahub server has answered. */
export function useInfrahubServer(): boolean {
  return useQuery(infrahubServerQueryOptions()).data ?? false
}
