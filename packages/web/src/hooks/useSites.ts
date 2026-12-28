import { useQuery } from '@tanstack/react-query'
import { apiFetch, apiUrl } from '../lib/api'
import { retryWhileFailed } from '../lib/retryWhileFailed'
import { useAppStore } from '../store/useAppStore'

export interface Site {
  id: string
  name: string
  latitude: number | null
  longitude: number | null
  region: string | null
  status: string
  physicalAddress: string | null
  facility: string | null
  role: 'compute' | 'pop' | null
  rackCount: number | null
  deviceCount: number | null
  /** Has at least one active device; null when the server could not tell. */
  hasActiveDevices: boolean | null
  /** Key of the inventory the site comes from; present only when several are merged. */
  source?: string
}

export function useSites() {
  const backend = useAppStore((s) => s.backend)
  return useQuery<Site[]>({
    queryKey: ['sites', backend],
    queryFn: async () => {
      const res = await apiFetch(apiUrl(backend, '/sites'))
      if (!res.ok) throw new Error(`sites: HTTP ${res.status}`)
      return res.json()
    },
    staleTime: 300_000,
    refetchInterval: retryWhileFailed,
  })
}
