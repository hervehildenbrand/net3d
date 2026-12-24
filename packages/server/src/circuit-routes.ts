import { readFileSync } from 'node:fs'
import { projectRouteSources, type CircuitRouteData, type CircuitRoutes } from '@net3d/shared'

const isPoint = (p: unknown): p is [number, number] =>
  Array.isArray(p) &&
  p.length === 2 &&
  typeof p[0] === 'number' &&
  typeof p[1] === 'number' &&
  Math.abs(p[0]) <= 90 &&
  Math.abs(p[1]) <= 180

/**
 * Operator-supplied fiber paths and optional source details keyed by circuit ID.
 * Unset, missing or unreadable → no routes (map keeps its arcs); malformed entries are dropped.
 */
export function loadCircuitRouteData(path: string | undefined): CircuitRouteData {
  if (!path) return { routes: {} }
  let raw: { routes?: unknown, sources?: unknown } | null
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    console.error(`✗ CIRCUIT_ROUTES_FILE ${path} unreadable, no circuit routes:`, (err as Error).message)
    return { routes: {} }
  }
  const entries = Object.entries(raw?.routes ?? {})
  const accepted = entries.filter((entry): entry is [string, [number, number][]] => {
    const pts = entry[1]
    return Array.isArray(pts) && pts.length >= 2 && pts.every(isPoint)
  })
  const routes = Object.fromEntries(accepted)
  const dropped = entries.length - accepted.length
  console.log(`✓ ${accepted.length} circuit routes from ${path}${dropped ? ` (${dropped} malformed dropped)` : ''}`)
  const sources = projectRouteSources(routes, raw?.sources)
  return sources ? { routes, sources } : { routes }
}

export function loadCircuitRoutes(path: string | undefined): CircuitRoutes {
  return loadCircuitRouteData(path).routes
}
