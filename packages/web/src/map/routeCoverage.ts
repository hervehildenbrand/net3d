import { splitAtAntimeridian, type RouteSource } from '@net3d/shared'
import type { ArcLine, LatLng } from './arcLines'

const DEG = Math.PI / 180
const EARTH_RADIUS_KM = 6371

/** Great-circle distance between two [lat, lng] points. */
export function haversineKm(a: LatLng, b: LatLng): number {
  if (a[0] === b[0] && a[1] === b[1]) return 0
  const lat1 = a[0] * DEG
  const lat2 = b[0] * DEG
  const dLat = (b[0] - a[0]) * DEG
  const dLng = (b[1] - a[1]) * DEG
  const sinLat = Math.sin(dLat / 2)
  const sinLng = Math.sin(dLng / 2)
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)))
  return EARTH_RADIUS_KM * c
}

export type Coverage =
  | { kind: 'source', source: RouteSource, documentedKm: number, inferredKm: number }
  | { kind: 'fallback', directKm?: number }
  | { kind: 'unknown' | 'pending' | 'error' }

export function orientSource(source: RouteSource, reversed: boolean): RouteSource {
  if (!reversed) return source
  const edges = source.pointCount - 1
  const inferred = source.inferred.map(({ start, end, kind }) => ({
    start: edges - end, end: edges - start, kind,
  })).reverse()
  return { ...source, inferred }
}

/** Walk the sorted half-open spans once, before display simplification or wrapping. */
export function measureSource(points: LatLng[], source: RouteSource): Extract<Coverage, { kind: 'source' }> {
  let documentedKm = 0
  let inferredKm = 0
  let runIndex = 0
  for (let i = 0; i < points.length - 1; i++) {
    const km = haversineKm(points[i]!, points[i + 1]!)
    const run = source.inferred[runIndex]
    if (run && i >= run.start) {
      inferredKm += km
      if (i + 1 === run.end) runIndex++
    } else {
      documentedKm += km
    }
  }
  return { kind: 'source', source, documentedKm, inferredKm }
}

export type StrokeKind = 'kmz' | 'inferred' | 'fallback' | 'unknown'
export type Stroke = { points: LatLng[], side: 'whole' | 'a' | 'z', kind: StrokeKind }

export const HEALTH_DASH_ARRAY = '6 5'

export const sourceStyles = {
  kmz: { label: 'KMZ path', dashArray: undefined, lineCap: 'round' },
  inferred: { label: 'Inferred', dashArray: '12 7', lineCap: 'butt' },
  fallback: { label: 'No KMZ path', dashArray: '0.1 11', lineCap: 'round' },
  unknown: { label: 'Source detail unavailable', dashArray: '8 10 0.1 10', lineCap: 'round' },
} as const

/** The shared splitter expects continuous longitudes. KMZ coordinates can jump from +179 to -179. */
export function splitRoute(points: LatLng[]): LatLng[][] {
  if (!points.some(([, lng], i) => lng < -180 || lng >= 180 || (i > 0 && Math.abs(lng - points[i - 1]![1]) > 180))) {
    return [points]
  }
  let previous = points[0]![1]
  return splitAtAntimeridian(points.map(([lat, lng]) => {
    previous = lng + 360 * Math.round((previous - lng) / 360)
    return [lat, previous]
  }))
}

// Prepared lines are immutable. Reuse the same Leaflet vertices through telemetry and selection changes.
const wholeCache = new WeakMap<ArcLine, Stroke[]>()
const directionalCache = new WeakMap<ArcLine, Stroke[]>()

export function sourceStrokes(line: ArcLine, directional: boolean): Stroke[] {
  const cache = directional ? directionalCache : wholeCache
  const cached = cache.get(line)
  if (cached) return cached

  const result: Stroke[] = []
  const coverage = line.coverage
  const runs = coverage?.kind === 'source' ? coverage.source.inferred : []
  if (!runs.length) {
    const kind = coverage?.kind === 'source' ? 'kmz' : coverage?.kind === 'fallback' ? 'fallback' : 'unknown'
    for (const side of directional ? ['a', 'z'] as const : ['whole'] as const) {
      for (const points of line.paths[side]) result.push({ points, side, kind })
    }
  } else {
    const mid = line.halves.midIndex
    const emit = (start: number, end: number, kind: StrokeKind) => {
      if (start === end) return
      if (directional && start < mid && mid < end) {
        emit(start, mid, kind)
        emit(mid, end, kind)
        return
      }
      const side = directional ? (start < mid ? 'a' : 'z') : 'whole'
      for (const points of splitRoute(line.positions.slice(start, end + 1))) result.push({ points, side, kind })
    }
    let edge = 0
    for (let i = 0; i < runs.length; i++) {
      const start = runs[i]!.start
      emit(edge, start, 'kmz')
      edge = runs[i]!.end
      // Adjacent site and gap sections share a pattern. Don't restart the dash at their joint.
      while (runs[i + 1]?.start === edge) edge = runs[++i]!.end
      emit(start, edge, 'inferred')
    }
    emit(edge, line.positions.length - 1, 'kmz')
  }
  cache.set(line, result)
  return result
}
