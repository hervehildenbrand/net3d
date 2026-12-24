import { expect, test } from 'vitest'
import type { Site } from '../hooks/useSites'
import type { RouteSource } from '@net3d/shared'
import { circuitLines, type LatLng } from './arcLines'
import { haversineKm, measureSource, orientSource, sourceStrokes } from './routeCoverage'

test('test_orientSource_firstSite_reversesToLastEdge', () => {
  const s: RouteSource = {pointCount: 4, inferred: [{start: 0, end: 1, kind: 'site'}], ambiguous: false}
  const rev = orientSource(s, true)
  expect(rev.inferred).toEqual([{start: 2, end: 3, kind: 'site'}])
  expect(orientSource(rev, true)).toEqual(s)
  const c = measureSource([[0,0],[0,1],[0,2],[0,3]], s)
  expect(c.inferredKm).toBeCloseTo(111.195, 2)
  expect(c.documentedKm).toBeCloseTo(222.39, 2)
})

test('test_measureSource_adjacentSpansAcrossDateLine_sameDistancesInBothDirections', () => {
  const points: LatLng[] = [[0, 177], [0, 178], [0, 179], [0, -179], [0, -175], [0, -170]]
  const source: RouteSource = {
    pointCount: 6,
    inferred: [{ start: 0, end: 1, kind: 'site' }, { start: 1, end: 3, kind: 'gap' }],
    ambiguous: true,
  }
  const reverse = orientSource(source, true)
  expect(reverse.inferred).toEqual([{ start: 2, end: 4, kind: 'gap' }, { start: 4, end: 5, kind: 'site' }])
  for (const result of [measureSource(points, source), measureSource([...points].reverse(), reverse)]) {
    expect(result.source.ambiguous).toBe(true)
    expect(result.inferredKm).toBeCloseTo(444.78, 2)
    expect(result.documentedKm).toBeCloseTo(1000.754, 2)
  }
})

test('test_measureSource_zeroLength_onlyReportsFiniteDistances', () => {
  const source = { pointCount: 2, inferred: [], ambiguous: false }
  expect(measureSource([[0, 1], [0, 1]], source)).toEqual({
    kind: 'source', source, documentedKm: 0, inferredKm: 0,
  })
})

test('test_measureSource_tinySiteJoin_retainsUnroundedDistance', () => {
  const source: RouteSource = { pointCount: 3, inferred: [{ start: 1, end: 2, kind: 'site' }], ambiguous: false }
  const result = measureSource([[0, 0], [0, 1], [0, 1.00001]], source)
  expect(result.inferredKm).toBeCloseTo(0.00111195, 8)
  expect(result.documentedKm).toBeCloseTo(111.195, 2)
})


function routeLine(points: LatLng[], inferred: RouteSource['inferred'], reverse = false, siteALng = points[0]![1]) {
  const sites = [
    { name: 'A', latitude: points[0]![0], longitude: siteALng },
    { name: 'Z', latitude: points.at(-1)![0], longitude: points.at(-1)![1] },
  ] as Site[]
  const c = { id: '1', cid: 'C1', siteA: 'A', siteZ: 'Z', provider: null, status: 'active', description: null, commitRate: null }
  return circuitLines(sites, [{ siteA: 'A', siteZ: 'Z', count: 1, circuits: [c], circuitIds: ['C1'], maxCommitRate: null }],
    { C1: reverse ? [...points].reverse() : points },
    { sources: { C1: { pointCount: points.length, inferred, ambiguous: false } } })[0]!
}

test('test_sourceStrokes_middleGap_splitsAtBoundaryAndMidpoint', () => {
  const line = routeLine([[0, 0], [1, 1], [1, 2], [1, 3]], [{ start: 1, end: 2, kind: 'gap' }])
  expect(sourceStrokes(line, true).map(s => [s.kind, s.side])).toEqual([
    ['kmz','a'], ['inferred','a'], ['kmz','z']
  ])
  expect(sourceStrokes(line, true).map(s => s.points)).toEqual([
    [[0, 0], [1, 1]], [[1, 1], [1, 2]], [[1, 2], [1, 3]],
  ])
  expect(sourceStrokes(line, true)[0]!.points).toBe(sourceStrokes(line, true)[0]!.points)
})

test('test_sourceStrokes_reversedSiteAndGap_splitInferredAtMidpointOnlyForTraffic', () => {
  const line = routeLine([[0, 0], [1, 1], [1, 2], [1, 3], [1, 4]],
    [{ start: 0, end: 1, kind: 'site' }, { start: 1, end: 3, kind: 'gap' }], true)
  expect(sourceStrokes(line, false)).toEqual([
    { side: 'whole', kind: 'kmz', points: [[0, 0], [1, 1]] },
    { side: 'whole', kind: 'inferred', points: [[1, 1], [1, 2], [1, 3], [1, 4]] },
  ])
  expect(sourceStrokes(line, true).map(s => [s.kind, s.side])).toEqual([
    ['kmz','a'], ['inferred','a'], ['inferred','z'],
  ])
})

test.each([1, -1])('test_sourceStrokes_dateLineInGap_preservesBothHalvesAndHits (%s)', (sign) => {
  const line = routeLine([[0, 178 * sign], [1, 179 * sign], [3, -179 * sign], [4, -178 * sign]],
    [{ start: 1, end: 2, kind: 'gap' }])
  expect(line.paths.whole).toEqual([
    [[0, 178 * sign], [1, 179 * sign], [2, 180 * sign]],
    [[2, -180 * sign], [3, -179 * sign], [4, -178 * sign]],
  ])
  expect(sourceStrokes(line, false).map(s => [s.kind, s.points])).toEqual([
    ['kmz', [[0, 178 * sign], [1, 179 * sign]]],
    ['inferred', [[1, 179 * sign], [2, 180 * sign]]],
    ['inferred', [[2, -180 * sign], [3, -179 * sign]]],
    ['kmz', [[3, -179 * sign], [4, -178 * sign]]],
  ])
})

test('test_sourceStrokes_uniformSource_reusesOriginalPieces', () => {
  const line = routeLine([[0, 1], [1, 2], [1, 3]], [])
  expect(sourceStrokes(line, false)[0]!.points).toBe(line.paths.whole[0])
  expect(sourceStrokes(line, true)[1]!.points).toBe(line.paths.z[0])
  expect(sourceStrokes(routeLine([[0, 1], [1, 2]], [{ start: 0, end: 1, kind: 'gap' }]), false)[0]!.kind).toBe('inferred')
})

test('test_sourceStrokes_multipleGaps_reusesUncutCoordinatesForHitsAndSegments', () => {
  const line = routeLine([[0, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5]],
    [{ start: 0, end: 1, kind: 'site' }, { start: 3, end: 4, kind: 'gap' }])
  const strokes = sourceStrokes(line, false)
  expect(strokes.map(s => s.kind)).toEqual(['inferred', 'kmz', 'inferred', 'kmz'])
  expect(line.paths.whole[0]).toBe(line.positions)
  expect(strokes[1]!.points.at(-1)).toBe(strokes[2]!.points[0])
})

test.each([1, -1])('test_routedPath_siteNearOppositeDateLine_keepsInferredStartOnASide (%s)', sign => {
  const points: LatLng[] = [[0, -179.99 * sign], [0, -179.95 * sign], [0, 177 * sign], [0, 175 * sign]]
  for (const reverse of [false, true]) {
    const start = reverse ? 2 : 0
    const line = routeLine(points, [{ start, end: start + 1, kind: 'site' }], reverse, 179.99 * sign)
    expect(line.positions).toEqual(points)
    const strokes = sourceStrokes(line, true)
    expect(strokes[0]).toEqual({ side: 'a', kind: 'inferred', points: [[0, -179.99 * sign], [0, -179.95 * sign]] })
    expect(strokes.at(-1)).toEqual({ side: 'z', kind: 'kmz', points: [[0, 177 * sign], [0, 175 * sign]] })
  }
})

test('test_haversineKm_zeroAndEuropeanPopDistances', () => {
  expect(haversineKm([48.86, 2.35], [48.86, 2.35])).toBe(0)
  const zrhAms = haversineKm([47.37, 8.54], [52.37, 4.89])
  const zrhFra = haversineKm([47.37, 8.54], [50.11, 8.68])
  expect(zrhAms).toBeGreaterThan(580)
  expect(zrhAms).toBeLessThan(650)
  expect(zrhFra).toBeGreaterThan(280)
  expect(zrhFra).toBeLessThan(330)
  expect(zrhFra).toBeLessThan(0.5 * zrhAms)
})
