export interface SiteCircuit {
  id: string
  cid: string
  provider: string | null
  siteA: string
  siteZ: string
  /** Committed data rate in Kbps (NetBox commit_rate); null when undocumented. */
  commitRate: number | null
  status: string
  description: string | null
}

/** Real fiber path per circuit `cid`, as [lat, lng] points (GET /api/circuit-routes). */
export type CircuitRoutes = Record<string, [number, number][]>

/** Half-open edge range [start, end). Edge i joins points i and i+1. */
export type InferredRun = { start: number, end: number, kind: 'gap' | 'site' }
/** An empty inferred list means complete KMZ coverage. A missing source means unknown. */
export type RouteSource = { pointCount: number, inferred: InferredRun[], ambiguous: boolean }
export type RouteSources = Record<string, RouteSource>
export type CircuitRouteData = { routes: CircuitRoutes, sources?: RouteSources }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function validRouteSource(value: unknown, pointCount: number): value is RouteSource {
  if (!isRecord(value) || !Number.isInteger(pointCount) || pointCount < 2 || value.pointCount !== pointCount) return false
  if (typeof value.ambiguous !== 'boolean' || !Array.isArray(value.inferred)) return false

  let previousEnd = 0
  let previousKind: InferredRun['kind'] | undefined
  for (const run of value.inferred) {
    if (!isRecord(run)) return false
    const { start, end, kind } = run
    if (typeof start !== 'number' || !Number.isInteger(start) || start < previousEnd) return false
    if (typeof end !== 'number' || !Number.isInteger(end) || end <= start || end > pointCount - 1) return false
    if (kind !== 'site' && kind !== 'gap') return false
    if (start === previousEnd && kind === previousKind) return false
    if (kind === 'site' && start !== 0 && end !== pointCount - 1) return false
    previousEnd = end
    previousKind = kind
  }
  return true
}

/** Match sources to accepted geometry and copy only fields in the public contract. */
export function projectRouteSources(routes: CircuitRoutes, value: unknown): RouteSources | undefined {
  if (!isRecord(value)) return undefined
  const sources: RouteSources = Object.create(null)
  for (const [cid, points] of Object.entries(routes)) {
    const source = value[cid]
    if (!validRouteSource(source, points.length)) continue
    sources[cid] = {
      pointCount: source.pointCount,
      inferred: source.inferred.map(({ start, end, kind }) => ({ start, end, kind })),
      ambiguous: source.ambiguous,
    }
  }
  return Object.keys(sources).length ? sources : undefined
}

export interface CircuitGroup {
  /** Alphabetically first site of the pair. */
  siteA: string
  siteZ: string
  count: number
  circuitIds: string[]
  /** Member circuits, for per-circuit tooltips. */
  circuits: SiteCircuit[]
  /** Highest commit rate (Kbps) of the pair; drives arc width. */
  maxCommitRate: number | null
}

/** Aggregate active circuits into undirected site pairs; same-site and non-active circuits are dropped. */
export function groupCircuitsBySitePair(circuits: SiteCircuit[]): CircuitGroup[] {
  const groups = new Map<string, CircuitGroup>()
  for (const c of circuits) {
    if (c.siteA === c.siteZ || c.status !== 'active') continue
    const [siteA, siteZ] = c.siteA < c.siteZ ? [c.siteA, c.siteZ] : [c.siteZ, c.siteA]
    const key = `${siteA}|${siteZ}`
    let g = groups.get(key)
    if (!g) {
      g = { siteA, siteZ, count: 0, circuitIds: [], circuits: [], maxCommitRate: null }
      groups.set(key, g)
    }
    g.count++
    g.circuitIds.push(c.id)
    g.circuits.push(c)
    if (c.commitRate !== null && (g.maxCommitRate === null || c.commitRate > g.maxCommitRate)) {
      g.maxCommitRate = c.commitRate
    }
  }
  return [...groups.values()]
}
