import { describe, expect, it } from 'vitest'
import { formatBps, formatCommitRate, formatReliabilityPct, type CircuitLive, type LineDownInfo } from '@net3d/shared'
import { theme } from '../theme'
import { utilColor } from '../lib/liveColors'
import { reliabilityColor, type ArcLineReliabilityMatch } from '../lib/reliabilityView'
import { splitArc } from './arcHalves'
import type { ArcLine, LatLng } from './arcLines'
import { projectMercatorPx } from './logicalCurves'
import {
  buildOverlapRowSummary,
  computePickerPosition,
  createLineSpatialIndex,
  fanUnroutedPhysicalLines,
  filterOverlapRows,
  findOverlappingLines,
  rankOverlapHits,
  type OverlapHit,
} from './physicalOverlap'

const AMS: LatLng = [52.37, 4.9]
const FRA: LatLng = [50.11, 8.68]

function mkLine(key: string, positions: LatLng[], extra: Partial<ArcLine> = {}): ArcLine {
  const halves = splitArc(positions)
  return {
    key,
    siteA: 'AMS1',
    siteZ: 'FRA1',
    title: 'AMS1 ↔ FRA1',
    positions,
    halves,
    paths: { whole: [positions], a: [halves.a], z: [halves.z] },
    weight: 2,
    opacity: 0.6,
    circuits: [],
    cids: [],
    dashed: false,
    stale: false,
    rows: [],
    ends: [],
    metric: null,
    ...extra,
  }
}

/** Straight lat/lng samples from `a` to `z` (z may be unwrapped past ±180). */
const arc = (a: LatLng, z: LatLng, n = 16): LatLng[] =>
  Array.from({ length: n + 1 }, (_, i): LatLng => [a[0] + ((z[0] - a[0]) * i) / n, a[1] + ((z[1] - a[1]) * i) / n])

const px = (ll: LatLng, zoom = 6) => projectMercatorPx(ll, zoom)
const dist = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y)
const finite = (lines: ArcLine[]) =>
  lines.every(
    (l) =>
      l.positions.every(([la, ln]) => Number.isFinite(la) && Number.isFinite(ln)) &&
      l.paths.whole.every((p) => p.every(([la, ln]) => Number.isFinite(la) && Number.isFinite(ln))),
  )

function live(cid: string, from: string, bps: number, pct: number, to: string, bpsBack: number, pctBack: number): [string, CircuitLive] {
  return [
    cid,
    {
      stale: false,
      dirs: { [from]: { bps, pct }, [to]: { bps: bpsBack, pct: pctBack } },
    } as unknown as CircuitLive,
  ]
}

describe('fanUnroutedPhysicalLines', () => {
  it('test_fanUnroutedPhysicalLines_routedLinesAndSingleUnroutedCorridor_returnedUnchangedByReference', () => {
    const r1 = mkLine('AMS1|FRA1#C1', arc(AMS, FRA), { routed: true })
    const r2 = mkLine('AMS1|FRA1#C2', arc(AMS, FRA), { routed: true })
    const single = mkLine('AMS1|DC1', arc(AMS, [48.86, 2.35]), { siteZ: 'DC1' })
    const out = fanUnroutedPhysicalLines([r1, r2, single], 6)
    expect(out).toHaveLength(3)
    expect(out[0]).toBe(r1)
    expect(out[1]).toBe(r2)
    expect(out[2]).toBe(single)
  })

  it('test_fanUnroutedPhysicalLines_parallelUnroutedCorridor_fansSymmetricallyWithDistinctMidpoints', () => {
    const e1 = mkLine('e1', arc(AMS, FRA), { cids: ['C1'], rows: ['IS-IS 1/1'], metric: { a: 10, z: 10 } })
    // opposite orientation in the same corridor must still fan to the other side
    const e2 = mkLine('e2', arc(FRA, AMS), { siteA: 'FRA1', siteZ: 'AMS1', cids: ['C2'] })
    const [f1, f2] = fanUnroutedPhysicalLines([e1, e2], 6)
    const m0 = px(e1.positions[8]!)
    const m1 = px(f1!.positions[8]!)
    const m2 = px(f2!.positions[8]!)
    expect(dist(m1, m2)).toBeGreaterThan(6)
    expect(Math.abs(dist(m1, m0) - dist(m2, m0))).toBeLessThan(0.5)
    expect((m1.x + m2.x) / 2).toBeCloseTo(m0.x, 0)
    expect((m1.y + m2.y) / 2).toBeCloseTo(m0.y, 0)
    expect(f1!.positions[0]![0]).toBeCloseTo(AMS[0], 6)
    expect(f1!.positions[0]![1]).toBeCloseTo(AMS[1], 6)
    expect(f1!.positions.at(-1)![0]).toBeCloseTo(FRA[0], 6)
    expect(f1!.positions.at(-1)![1]).toBeCloseTo(FRA[1], 6)
    expect(f1!.cids).toBe(e1.cids)
    expect(f1!.rows).toBe(e1.rows)
    expect(f1!.ends).toBe(e1.ends)
    expect(f1!.metric).toBe(e1.metric)
    expect(f2!.cids).toEqual(['C2'])
  })

  it('test_fanUnroutedPhysicalLines_antimeridianParallelUnrouted_unwrapsShortestPath', () => {
    const MEL: LatLng = [-37.81, 144.96]
    const MIA_UNWRAPPED: LatLng = [25.76, 279.81]
    const base = { siteA: 'MEL1', siteZ: 'MIA1', title: 'MEL1 ↔ MIA1' }
    const out = fanUnroutedPhysicalLines(
      [mkLine('m1', arc(MEL, MIA_UNWRAPPED, 48), base), mkLine('m2', arc(MEL, MIA_UNWRAPPED, 48), base)],
      3,
    )
    expect(finite(out)).toBe(true)
    for (const l of out) {
      expect(l.paths.whole).toHaveLength(2)
      // the Pacific crossing: never swings back across the prime meridian
      expect(l.positions.every(([, lng]) => lng >= 140 || lng <= -75)).toBe(true)
    }
    expect(dist(px(out[0]!.positions[24]!, 3), px(out[1]!.positions[24]!, 3))).toBeGreaterThan(6)
  })

  it('test_fanUnroutedPhysicalLines_colocatedZeroLength_returnsFiniteWithoutNaN', () => {
    const p: LatLng = [48.86, 2.35]
    const base = { siteA: 'DC1', siteZ: 'DC2' }
    const out = fanUnroutedPhysicalLines([mkLine('z1', [p, p, p], base), mkLine('z2', [p, p, p], base)], 6)
    expect(out).toHaveLength(2)
    expect(finite(out)).toBe(true)
  })
})

it('test_fanUnroutedPhysicalLines_nothingToFan_returnsSameArray', () => {
  // a fresh array per zoom would rebuild every ArcLayer memo and the hit index on each zoomend
  const lines = [mkLine('AMS1|DC1', arc(AMS, [48.86, 2.35]), { siteZ: 'DC1' })]
  expect(fanUnroutedPhysicalLines(lines, 6)).toBe(lines)
})

describe('findOverlappingLines', () => {
  const r1 = mkLine('r1', [AMS, [50.5, 6.5], FRA])
  const r2 = mkLine('r2', [[52.0, 5.5], [50.5, 6.5], [49.0, 7.0]])
  const r3 = mkLine('r3', [[51.0, 6.5], [50.5, 6.5], [50.0, 6.5]])
  const near = mkLine('near', [[51.0, 7.0], [50.0, 7.0]]) // ~23 px east at z6
  const far = mkLine('far', [[45.0, 0.0], [44.0, 1.0]])

  it('test_findOverlappingLines_stackedCorridor_returnsAllWithinRadiusAndExcludesFar', () => {
    const index = createLineSpatialIndex([far, r3, near, r1, r2])
    const hits = findOverlappingLines(index, [50.5, 6.5], 6, { radiusPx: 9 })
    expect(hits.map((h) => h.line.key)).toEqual(['r1', 'r2', 'r3'])
    for (const h of hits) expect(h.distPx).toBeLessThan(0.01)
  })

  it('test_findOverlappingLines_antimeridianSeamClick_findsAcrossDateLine', () => {
    const seam = mkLine('seam', [[0, -179.99], [0, -170]])
    const hits = findOverlappingLines(createLineSpatialIndex([seam]), [0, 179.99], 4, { radiusPx: 9 })
    expect(hits.map((h) => h.line.key)).toEqual(['seam'])
    expect(hits[0]!.distPx).toBeLessThan(9)
  })

  it('test_findOverlappingLines_degenerateZeroLengthLine_computesPointDistanceWithoutNaN', () => {
    const p: LatLng = [48.86, 2.35]
    const index = createLineSpatialIndex([mkLine('dot', [p, p])])
    const hit = findOverlappingLines(index, p, 6, { radiusPx: 9 })
    expect(hit).toHaveLength(1)
    expect(hit[0]!.distPx).toBe(0)
    expect(findOverlappingLines(index, [49.86, 2.35], 6, { radiusPx: 9 })).toEqual([])
  })

  it('test_findOverlappingLines_primaryKeyOutsideRadius_alwaysRetained', () => {
    const index = createLineSpatialIndex([r1, near])
    const hits = findOverlappingLines(index, [50.5, 6.5], 6, { radiusPx: 9, primaryKey: 'near' })
    expect(hits.map((h) => h.line.key)).toEqual(['r1', 'near'])
    expect(hits[1]!.distPx).toBeGreaterThan(9)
    expect(Number.isFinite(hits[1]!.distPx)).toBe(true)
  })
})

describe('rankOverlapHits', () => {
  it('test_rankOverlapHits_ordersBySeverityThenPeakUtilThenDistanceAndKey', () => {
    const P: LatLng[] = [AMS, FRA]
    const hit = (key: string, distPx: number, extra: Partial<ArcLine> = {}): OverlapHit => ({ line: mkLine(key, P, extra), distPx })
    const hits = [
      hit('g-static-far', 3.7),
      hit('i-static-b', 0.2),
      hit('h-static-a', 0.9),
      hit('e-live5', 0, { cids: ['C5'] }),
      hit('f-live64', 0, { cids: ['C64'] }),
      hit('d-dashed', 0, { dashed: true }),
      hit('c-flap', 0),
      hit('b-err', 0),
      hit('a-down', 0),
    ]
    const ranked = rankOverlapHits(hits, {
      live: new Map([live('C5', 'AMS1', 5e8, 5, 'FRA1', 1e8, 1), live('C64', 'AMS1', 6.4e9, 64, 'FRA1', 1e9, 10)]),
      downMap: new Map([['a-down', { down: true } as LineDownInfo]]),
      errorRates: new Map([['b-err', 2]]),
      bfdAlerts: new Map([['c-flap', 'flapped' as const]]),
    })
    expect(ranked.map((h) => h.line.key)).toEqual([
      'a-down',
      'b-err',
      'c-flap',
      'd-dashed',
      'f-live64',
      'e-live5',
      'h-static-a',
      'i-static-b',
      'g-static-far',
    ])
  })
})

describe('buildOverlapRowSummary', () => {
  it('test_buildOverlapRowSummary_formatsDownErrorLiveMetricAndStaticRows', () => {
    const P: LatLng[] = [AMS, FRA]
    const circuit = (cid: string) => ({ id: 1, cid, provider: null, commitRate: 100_000_000, status: 'active' }) as never
    const relMatch = { links: [], rollup: { grade: 'poor', availabilityPct: 99.5 } } as unknown as ArcLineReliabilityMatch
    const ctx = {
      live: new Map([live('C64', 'AMS1', 6.4e9, 64, 'FRA1', 1e9, 10)]),
      downMap: new Map([['dn', { down: true } as LineDownInfo]]),
      errorRates: new Map([['err', 2]]),
    }

    const down = buildOverlapRowSummary(mkLine('dn', P, { title: 'AMS1 ↔ FRA1 — C1', cids: ['C1'] }), ctx)
    expect(down).toMatchObject({ key: 'dn', dotColor: theme.alert.down, routeLabel: 'AMS1 ↔ FRA1', cidLabel: 'C1' })
    expect(down.statusBadge).toEqual({ label: 'DOWN', tone: 'down' })

    const err = buildOverlapRowSummary(mkLine('err', P), ctx)
    expect(err.dotColor).toBe(theme.alert.error)
    expect(err.statusBadge).toEqual({ label: 'ERR', tone: 'error' })

    const hot = buildOverlapRowSummary(mkLine('hot', P, { cids: ['C64'], circuits: [circuit('C64')] }), ctx)
    expect(hot.dotColor).toBe(utilColor(64))
    expect(hot.statusBadge).toBeNull()
    expect(hot.trafficLabel).toContain(formatBps(6.4e9))
    expect(hot.trafficLabel).toContain('64%')
    expect(hot.metaLabel).toBe(formatCommitRate(100_000_000))
    expect(buildOverlapRowSummary(mkLine('hot', P, { cids: ['C64'] }), { ...ctx, liveHidden: true }).trafficLabel).toBeNull()

    const metric = buildOverlapRowSummary(mkLine('m', P, { metric: { a: 10, z: 20 } }), { metric: true })
    expect(metric.metaLabel).toBe('metric 10/20')
    expect(buildOverlapRowSummary(mkLine('m', P, { metric: { a: 10, z: 10 } }), { metric: true }).metaLabel).toBe('metric 10')

    const rel = buildOverlapRowSummary(mkLine('rel', P), { reliabilityShown: true, reliabilityMap: new Map([['rel', relMatch]]) })
    expect(rel.dotColor).toBe(reliabilityColor('poor'))
    expect(rel.statusBadge).toEqual({ label: formatReliabilityPct(99.5), tone: 'rel' })

    const stat = buildOverlapRowSummary(mkLine('s', P, { cids: ['C1', 'C2'] }), {})
    expect(stat).toMatchObject({ dotColor: theme.map.circuit, cidLabel: 'C1 +1', statusBadge: null, trafficLabel: null, metaLabel: null })
    expect(buildOverlapRowSummary(mkLine('s', P), {}).cidLabel).toBeNull()
  })
})

describe('filterOverlapRows', () => {
  const P: LatLng[] = [AMS, FRA]
  const circuit = (cid: string, provider: string) => ({ id: 1, cid, provider, commitRate: 100_000_000, status: 'active' }) as never
  const rows = [
    buildOverlapRowSummary(mkLine('a', P, { cids: ['C1', 'C9'], circuits: [circuit('C1', 'CarrierA')] }), { metric: true }),
    buildOverlapRowSummary(mkLine('b', P, { circuits: [circuit('C2', 'CarrierB')], metric: { a: 5, z: 5 } }), { metric: true }),
  ]

  it('test_filterOverlapRows_blankQuery_returnsSameArray', () => {
    expect(filterOverlapRows(rows, '   ')).toBe(rows)
  })
  it('test_filterOverlapRows_matchesRouteAnyCidCarrierAndMeta_caseInsensitive', () => {
    expect(rows[1]!.metaLabel).toBe('metric 5')
    expect(filterOverlapRows(rows, 'c9').map((r) => r.key)).toEqual(['a']) // second cid, hidden by the "C1 +1" label
    expect(filterOverlapRows(rows, 'CARRIERB').map((r) => r.key)).toEqual(['b'])
    expect(filterOverlapRows(rows, 'metric 5').map((r) => r.key)).toEqual(['b'])
    expect(filterOverlapRows(rows, 'ams1').map((r) => r.key)).toEqual(['a', 'b']) // order kept
  })
  it('test_filterOverlapRows_noMatch_returnsEmpty', () => {
    expect(filterOverlapRows(rows, 'zzz')).toEqual([])
  })
})

describe('computePickerPosition', () => {
  it('test_computePickerPosition_clampsAndFlipsNearViewportEdges', () => {
    const size = { w: 320, h: 200 }
    expect(computePickerPosition({ x: 100, y: 100 }, { x: 1000, y: 700 }, size)).toEqual({ left: 112, top: 112 })
    expect(computePickerPosition({ x: 900, y: 100 }, { x: 1000, y: 700 }, size)).toEqual({ left: 568, top: 112 })
    expect(computePickerPosition({ x: 100, y: 650 }, { x: 1000, y: 700 }, size)).toEqual({ left: 112, top: 438 })
    expect(computePickerPosition({ x: 100, y: 75 }, { x: 200, y: 150 }, size, 8)).toEqual({ left: 8, top: 8 })
  })
})
