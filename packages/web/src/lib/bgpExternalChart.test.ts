import { describe, expect, test } from 'vitest'
import {
  computeSeriesStats,
  type BgpCategory,
  type BgpExternalHistoryResponse,
  type BgpExternalHistorySeries,
  type TrafficPoint,
} from '@net3d/shared'
import {
  UPSTREAM_SERIES_COLORS,
  buildInOutExternalSeries,
  buildStackedExternalChart,
  resolveUpstreamBandColors,
} from './bgpExternalChart'

const G = 1_000_000_000

function makeBucket(points: TrafficPoint[]) {
  return {
    points,
    rxStats: computeSeriesStats(points.map((p) => p[1])),
    txStats: computeSeriesStats(points.map((p) => p[2])),
  }
}

function makeStubSeries(
  stubId: string,
  site: string,
  label: string,
  category: BgpCategory,
  asn: number | null,
  points: TrafficPoint[],
): BgpExternalHistorySeries {
  return {
    stubId,
    site,
    label,
    category,
    asn,
    ...makeBucket(points),
  }
}

const CHART_DIMS = { width: 336, height: 140, padL: 40, padR: 8, padT: 8, padB: 20 }

describe('lib/bgpExternalChart', () => {
  test('test_buildStackedExternalChart_upstreamMode_stacksTop5PlusOtherAndBreaksNullGaps', () => {
    expect(UPSTREAM_SERIES_COLORS.length).toBeGreaterThanOrEqual(6)

    const ts = [1700000000, 1700000060, 1700000120, 1700000180, 1700000240]
    const rates = [50, 40, 30, 20, 15, 10, 5] // 7 stubs → top 5 + Other (15G)
    const stubs: BgpExternalHistorySeries[] = rates.map((r, i) =>
      makeStubSeries(
        `ams:transit:${1000 + i}`,
        'ams',
        `Provider${i} · AS${1000 + i}`,
        i < 5 ? 'transit' : 'ixp',
        1000 + i,
        [
          [ts[0]!, r * G, 1 * G],
          [ts[1]!, r * G, 1 * G],
          [ts[2]!, null, null], // explicit gap in the middle
          [ts[3]!, r * G, 1 * G],
          [ts[4]!, r * G, 1 * G],
        ],
      ),
    )

    const sumPts: TrafficPoint[] = ts.map((t, idx) =>
      idx === 2 ? [t, null, null] : [t, 170 * G, 7 * G],
    )
    const data: BgpExternalHistoryResponse = {
      available: true,
      range: '1h',
      stepSec: 60,
      source: 'netstatex',
      matchedLinks: 7,
      totalLinks: 7,
      total: makeBucket(sumPts),
      byCategory: {
        transit: makeBucket(sumPts),
        ixp: makeBucket([]),
        pni: makeBucket([]),
        scrub: makeBucket([]),
      },
      stubs,
    }

    const model = buildStackedExternalChart({
      data,
      mode: 'upstream',
      filter: 'all',
      groupBy: 'pop',
      range: '1h',
      ...CHART_DIMS,
    })

    expect(model).not.toBeNull()
    expect(model!.bands).toHaveLength(6) // 5 top upstreams + Other
    expect(model!.bands[5]!.label).toBe('Other')
    expect(model!.bands[5]!.stubIds).toEqual(['ams:transit:1005', 'ams:transit:1006'])

    // Explicit null gap at index 2 must split paths into 2 disconnected segments
    expect(model!.bands[0]!.areaPaths).toHaveLength(2)
    expect(model!.bands[0]!.topLinePaths).toHaveLength(2)

    // Breakdown at index 0 sums all bands to 170G, and at index 2 (null gap) totalBps is null
    const b0 = model!.breakdownAt(0)
    expect(b0.totalBps).toBe(170 * G)
    expect(b0.items[0]!.bps).toBe(50 * G)
    expect(b0.items.find((it) => it.label === 'Other')?.bps).toBe(15 * G)
    const b2 = model!.breakdownAt(2)
    expect(b2.totalBps).toBeNull()
  })

  test('test_buildStackedExternalChart_providerMode_mergesMultiPopSeriesIntoOneBand', () => {
    const ts = [1700000000, 1700000060]
    const data: BgpExternalHistoryResponse = {
      available: true,
      range: '1h',
      stepSec: 60,
      source: 'netstatex',
      matchedLinks: 3,
      totalLinks: 3,
      total: makeBucket([
        [ts[0]!, 100 * G, 10 * G],
        [ts[1]!, 110 * G, 11 * G],
      ]),
      byCategory: {
        transit: makeBucket([]),
        ixp: makeBucket([]),
        pni: makeBucket([]),
        scrub: makeBucket([]),
      },
      stubs: [
        makeStubSeries('ams:transit:1299', 'ams', 'Arelion · AS1299', 'transit', 1299, [
          [ts[0]!, 50 * G, 5 * G],
          [ts[1]!, 55 * G, 5 * G],
        ]),
        makeStubSeries('fra2:transit:1299', 'fra2', 'Arelion · AS1299', 'transit', 1299, [
          [ts[0]!, 30 * G, 3 * G],
          [ts[1]!, 35 * G, 4 * G],
        ]),
        makeStubSeries('fra2:ixp:DE-CIX', 'fra2', 'DE-CIX', 'ixp', null, [
          [ts[0]!, 20 * G, 2 * G],
          [ts[1]!, 20 * G, 2 * G],
        ]),
      ],
    }

    const model = buildStackedExternalChart({
      data,
      mode: 'upstream',
      filter: 'all',
      groupBy: 'provider',
      range: '1h',
      ...CHART_DIMS,
    })

    expect(model).not.toBeNull()
    expect(model!.bands).toHaveLength(2)
    expect(model!.bands[0]!.label).toBe('Arelion · AS1299')
    expect(model!.bands[0]!.stubIds).toEqual(['ams:transit:1299', 'fra2:transit:1299'])

    const b1 = model!.breakdownAt(1)
    expect(b1.totalBps).toBe(110 * G)
    expect(b1.items[0]!.label).toBe('Arelion · AS1299')
    expect(b1.items[0]!.bps).toBe(90 * G)
  })

  test('test_buildStackedExternalChart_categoryMode_usesCategoryPaletteAndIncludesScrubLine', () => {
    const ts = [1700000000, 1700000060]
    const data: BgpExternalHistoryResponse = {
      available: true,
      range: '1h',
      stepSec: 60,
      source: 'netstatex',
      matchedLinks: 3,
      totalLinks: 3,
      total: makeBucket([
        [ts[0]!, 100 * G, 10 * G],
        [ts[1]!, 120 * G, 12 * G],
      ]),
      byCategory: {
        transit: makeBucket([
          [ts[0]!, 60 * G, 6 * G],
          [ts[1]!, 70 * G, 7 * G],
        ]),
        ixp: makeBucket([
          [ts[0]!, 30 * G, 3 * G],
          [ts[1]!, 40 * G, 4 * G],
        ]),
        pni: makeBucket([
          [ts[0]!, 10 * G, 1 * G],
          [ts[1]!, 10 * G, 1 * G],
        ]),
        scrub: makeBucket([
          [ts[0]!, 40 * G, 40 * G],
          [ts[1]!, 45 * G, 45 * G],
        ]),
      },
      stubs: [],
    }

    const model = buildStackedExternalChart({
      data,
      mode: 'category',
      filter: 'all',
      groupBy: 'pop',
      range: '1h',
      ...CHART_DIMS,
    })

    expect(model).not.toBeNull()
    expect(model!.bands.map((b) => [b.label, b.color])).toEqual([
      ['Transit', '#7c3aed'],
      ['IX', '#0d9488'],
      ['PNI', '#d97706'],
    ])
    expect(model!.scrubLinePaths.length).toBeGreaterThan(0)
    expect(model!.breakdownAt(1).scrubBps).toBe(45 * G)
  })

  test('test_buildInOutExternalSeries_categoryFilter_selectsFilteredCategoryOrTotal', () => {
    const totalPts: TrafficPoint[] = [[1700000000, 100 * G, 20 * G]]
    const transitPts: TrafficPoint[] = [[1700000000, 70 * G, 12 * G]]
    const data: BgpExternalHistoryResponse = {
      available: true,
      range: '1h',
      stepSec: 60,
      source: 'netstatex',
      matchedLinks: 2,
      totalLinks: 2,
      total: makeBucket(totalPts),
      byCategory: {
        transit: makeBucket(transitPts),
        ixp: makeBucket([]),
        pni: makeBucket([]),
        scrub: makeBucket([]),
      },
      stubs: [],
    }

    expect(buildInOutExternalSeries(data, 'all').points).toEqual(totalPts)
    expect(buildInOutExternalSeries(data, 'transit').points).toEqual(transitPts)
  })

  test('test_resolveUpstreamBandColors_mapsTop5AndOtherWithoutRebuildingGeometry', () => {
    const ts = [1700000000, 1700000060]
    const rates = [60, 50, 40, 30, 20, 10, 5]
    const stubs = rates.map((r, i) =>
      makeStubSeries(`ams:transit:${1000 + i}`, 'ams', `P${i}`, 'transit', 1000 + i, [
        [ts[0]!, r * G, 1 * G],
        [ts[1]!, r * G, 1 * G],
      ]),
    )
    const data: BgpExternalHistoryResponse = {
      available: true,
      range: '1h',
      stepSec: 60,
      source: 'netstatex',
      matchedLinks: 7,
      totalLinks: 7,
      total: makeBucket([]),
      byCategory: {
        transit: makeBucket([]),
        ixp: makeBucket([]),
        pni: makeBucket([]),
        scrub: makeBucket([]),
      },
      stubs,
    }

    const colors = resolveUpstreamBandColors(data, 'all', 'pop')
    expect(colors.size).toBe(5)
    expect(colors.get('ams:transit:1000')).toBe(UPSTREAM_SERIES_COLORS[0])
    expect(colors.get('ams:transit:1004')).toBe(UPSTREAM_SERIES_COLORS[4])
    expect(colors.has('ams:transit:1005')).toBe(false)
  })
})
