import { describe, expect, test } from 'vitest'
import {
  computeErrorTotals,
  computeSeriesStats,
  flipErrorPoints,
  flipTrafficPoints,
  HISTORY_RANGE_SPECS,
  HISTORY_RANGES,
  isHistoryRange,
  mergeErrorSeries,
  mergeTrafficSeries,
  sanitizeRate,
  sumErrorSeries,
  sumTrafficSeries,
  type ErrorPoint,
  type TrafficPoint,
} from '../src/history'

describe('history ranges', () => {
  test('test_isHistoryRange_valid_and_invalid_values_match_allowlist', () => {
    for (const r of HISTORY_RANGES) {
      expect(isHistoryRange(r)).toBe(true)
      expect(HISTORY_RANGE_SPECS[r].spanSec).toBeGreaterThan(0)
      expect(HISTORY_RANGE_SPECS[r].stepSec).toBeGreaterThan(0)
      expect(HISTORY_RANGE_SPECS[r].cacheTtlMs).toBeGreaterThan(0)
    }
    expect(isHistoryRange('90d')).toBe(false)
    expect(isHistoryRange('')).toBe(false)
    expect(isHistoryRange(null)).toBe(false)
    expect(isHistoryRange(24)).toBe(false)
  })
})

describe('sanitizeRate', () => {
  test('test_sanitizeRate_valid_and_bad_inputs_clamps_correctly', () => {
    expect(sanitizeRate(0)).toBe(0)
    expect(sanitizeRate(123.45)).toBe(123.45)
    expect(sanitizeRate('9876.5')).toBe(9876.5)
    expect(sanitizeRate(-0.01)).toBeNull()
    expect(sanitizeRate(Number.NaN)).toBeNull()
    expect(sanitizeRate(Number.POSITIVE_INFINITY)).toBeNull()
    expect(sanitizeRate('NaN')).toBeNull()
    expect(sanitizeRate('Inf')).toBeNull()
    expect(sanitizeRate('')).toBeNull()
    expect(sanitizeRate(null)).toBeNull()
    expect(sanitizeRate(undefined)).toBeNull()
  })
})

describe('computeSeriesStats', () => {
  test('test_computeSeriesStats_empty_or_all_null_returns_nulls', () => {
    expect(computeSeriesStats([])).toEqual({ last: null, avg: null, p95: null, max: null })
    expect(computeSeriesStats([null, null])).toEqual({ last: null, avg: null, p95: null, max: null })
  })

  test('test_computeSeriesStats_twenty_values_computes_nearest_rank_p95_and_last_non_null', () => {
    // 1..20 with trailing null -> last should be 20, avg = 10.5, p95 = ceil(0.95*20)=19th -> 19, max = 20
    const vals: (number | null)[] = Array.from({ length: 20 }, (_, i) => i + 1)
    vals.push(null)
    const stats = computeSeriesStats(vals)
    expect(stats).toEqual({ last: 20, avg: 10.5, p95: 19, max: 20 })
  })

  test('test_computeSeriesStats_single_sample_returns_same_value_everywhere', () => {
    expect(computeSeriesStats([null, 42, null])).toEqual({ last: 42, avg: 42, p95: 42, max: 42 })
  })
})

describe('mergeTrafficSeries', () => {
  test('test_mergeTrafficSeries_aligns_timestamps_and_preserves_gaps', () => {
    const merged = mergeTrafficSeries(
      [
        [100, 1000],
        [300, 3000],
      ],
      [
        [200, 2000],
        [300, 4000],
        [400, -5],
      ],
    )
    expect(merged).toEqual([
      [100, 1000, null],
      [200, null, 2000],
      [300, 3000, 4000],
      [400, null, null],
    ])
  })
})

describe('sumTrafficSeries', () => {
  test('test_sumTrafficSeries_sums_members_and_preserves_mutual_nulls', () => {
    const a: TrafficPoint[] = [
      [100, 10, 20],
      [200, null, 30],
      [300, null, null],
    ]
    const b: TrafficPoint[] = [
      [100, 5, null],
      [200, 15, 40],
      [300, null, null],
      [400, 1, 2],
    ]
    expect(sumTrafficSeries([a, b])).toEqual([
      [100, 15, 20],
      [200, 15, 70],
      [300, null, null],
      [400, 1, 2],
    ])
  })

  test('test_sumTrafficSeries_empty_input_returns_empty', () => {
    expect(sumTrafficSeries([])).toEqual([])
  })
})

describe('flipTrafficPoints', () => {
  test('test_flipTrafficPoints_swaps_rx_and_tx', () => {
    expect(
      flipTrafficPoints([
        [100, 10, 20],
        [200, null, 5],
      ]),
    ).toEqual([
      [100, 20, 10],
      [200, 5, null],
    ])
  })
})

describe('error series helpers', () => {
  test('test_mergeErrorSeries_and_flip_and_sum_and_totals_work_consistently', () => {
    const e1 = mergeErrorSeries(
      [[100, 0.5], [200, 1.0]],
      [[100, 0], [200, 0.2]],
      [[100, 2.0]],
      [[200, 0.5]],
    )
    expect(e1).toEqual([
      [100, 0.5, 0, 2.0, null],
      [200, 1.0, 0.2, null, 0.5],
    ])

    const flipped = flipErrorPoints(e1)
    expect(flipped).toEqual([
      [100, 0, 0.5, null, 2.0],
      [200, 0.2, 1.0, 0.5, null],
    ])

    const e2: ErrorPoint[] = [[100, 0.5, 0.1, 1.0, 0.5]]
    expect(sumErrorSeries([e1, e2])).toEqual([
      [100, 1.0, 0.1, 3.0, 0.5],
      [200, 1.0, 0.2, null, 0.5],
    ])

    // stepSec = 60 -> inErr: (0.5+1.0)*60 = 90, outErr: 0.2*60 = 12, inDisc: 2*60 = 120, outDisc: 0.5*60 = 30
    expect(computeErrorTotals(e1, 60)).toEqual({
      inErr: 90,
      outErr: 12,
      inDisc: 120,
      outDisc: 30,
    })
  })
})
