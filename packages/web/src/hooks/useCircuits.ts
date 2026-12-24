import { useQuery } from '@tanstack/react-query'
import type { CircuitGroup } from '@net3d/shared'
import { apiFetch, apiUrl } from '../lib/api'
import { retryWhileFailed } from '../lib/retryWhileFailed'
import { useAppStore } from '../store/useAppStore'

export function useCircuits() {
  const backend = useAppStore((s) => s.backend)
  return useQuery<CircuitGroup[]>({
    queryKey: ['circuits', backend],
    queryFn: async () => {
      const res = await apiFetch(apiUrl(backend, '/circuits'))
      if (!res.ok) throw new Error(`circuits: HTTP ${res.status}`)
      return res.json()
    },
    staleTime: 300_000,
    refetchInterval: retryWhileFailed,
  })
}
