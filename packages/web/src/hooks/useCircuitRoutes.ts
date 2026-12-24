import { queryOptions, useQuery } from '@tanstack/react-query'
import { decodePolyline5, projectRouteSources, type CircuitRouteData, type CircuitRoutes } from '@net3d/shared'
import { apiFetch, apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'

interface RawCircuitRoutesResponse {
  encoding?: 'polyline5'
  routes: CircuitRoutes | Record<string, string>
  sources?: unknown
}

export function decodeCircuitRoutesResponse(body: RawCircuitRoutesResponse): CircuitRouteData {
  const routes: CircuitRoutes = body.encoding === 'polyline5'
    ? Object.fromEntries(Object.entries(body.routes).map(([cid, value]) => [
        cid, typeof value === 'string' ? decodePolyline5(value) : value,
      ]))
    : body.routes as CircuitRoutes
  const sources = projectRouteSources(routes, body.sources)
  return sources ? { routes, sources } : { routes }
}

/** Query options for `/api/circuit-routes`, gated by `enabled` so restricted users never fetch KMZ routes. */
export function circuitRoutesQueryOptions(backend: Backend, enabled = true) {
  return queryOptions({
    queryKey: ['circuit-routes', backend] as const,
    enabled,
    // On refresh, deep copying into {} loses a literal "__proto__" circuit ID.
    structuralSharing: false,
    queryFn: async (): Promise<CircuitRouteData> => {
      const res = await apiFetch(apiUrl(backend, '/circuit-routes?encoding=polyline5'))
      if (!res.ok) throw new Error(`circuit-routes: HTTP ${res.status}`)
      return decodeCircuitRoutesResponse((await res.json()) as RawCircuitRoutesResponse)
    },
    staleTime: Infinity, // a static file on the server; it only changes on redeploy
  })
}

/** Real fiber paths by circuit cid; empty unless the server has CIRCUIT_ROUTES_FILE. */
export function useCircuitRoutes(enabled = true) {
  const backend = useAppStore((s) => s.backend)
  const query = useQuery(circuitRoutesQueryOptions(backend, enabled))
  // Disabled and failed observers can still hold a previous successful response.
  const status = enabled ? query.status : 'pending'
  return { status, data: status === 'success' ? query.data : undefined }
}
