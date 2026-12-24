import { describe, expect, test } from 'vitest'
import { compactBps } from '@net3d/shared'
import {
  buildPathSegments,
  formatErrorRate,
  formatTimeTick,
  nearestPointIndex,
  niceAxisMax,
} from './trafficChart'

describe('niceAxisMax', () => {
  test('test_niceAxisMax_compactLabels_areExactOnFullAndHalfLines', () => {
    const unit = { k: 1e3, M: 1e6, G: 1e9, T: 1e12 }
    for (let peak = 1_100; peak < 1e12; peak *= 1.37) {
      for (const value of [niceAxisMax(peak), niceAxisMax(peak) / 2]) {
        const [, n, u] = /^([\d.]+)([kMGTb])$/.exec(compactBps(value))!
        expect(Number(n) * (unit[u as keyof typeof unit] ?? 1), compactBps(value)).toBeCloseTo(value, 3)
      }
    }
  })

  test('test_niceAxisMax_picks_clean_1_2_5_ceilings', () => {
    expect(niceAxisMax(0)).toBe(1)
    expect(niceAxisMax(-5)).toBe(1)
    expect(niceAxisMax(0.8)).toBe(1)
    expect(niceAxisMax(1.3e9)).toBe(2e9)
    expect(niceAxisMax(2.1e9)).toBe(5e9)
    expect(niceAxisMax(6.5e9)).toBe(10e9)
    expect(niceAxisMax(85e9)).toBe(100e9)
  })
})

describe('buildPathSegments', () => {
  test('test_buildPathSegments_splits_across_nulls_and_large_time_gaps', () => {
    const samples: Array<readonly [number, number | null]> = [
      [100, 10],
      [200, 20],
      [300, null], // explicit null gap
      [400, 40],
      [1000, 50], // Δts = 600 > maxGapSec(250) -> new segment!
      [1100, 60],
    ]
    const xOf = (ts: number) => ts - 100
    const yOf = (v: number) => 100 - v
    const res = buildPathSegments(samples, xOf, yOf, 100, 250)
    // Segment 1: (100,10)->(200,20); Segment 2: single point (400,40); Segment 3: (1000,50)->(1100,60)
    expect(res.lines).toHaveLength(3)
    expect(res.lines[0]).toBe('M0.0,90.0 L100.0,80.0')
    expect(res.lines[1]).toBe('M300.0,60.0 L300.0,60.0')
    expect(res.lines[2]).toBe('M900.0,50.0 L1000.0,40.0')
    // Area paths only emitted for multi-point segments
    expect(res.areas).toHaveLength(2)
    expect(res.areas[0]).toBe('M0.0,90.0 L100.0,80.0 L100.0,100.0 L0.0,100.0 Z')
  })
})

describe('formatErrorRate', () => {
  test('test_formatErrorRate_formats_zero_fractional_and_large_rates', () => {
    expect(formatErrorRate(0)).toBe('0/s')
    expect(formatErrorRate(0.004)).toBe('<0.01/s')
    expect(formatErrorRate(0.25)).toBe('0.25/s')
    expect(formatErrorRate(3.46)).toBe('3.5/s')
    expect(formatErrorRate(125.2)).toBe('125/s')
    expect(formatErrorRate(2500)).toBe('2.5k/s')
  })
})

describe('formatTimeTick', () => {
  test('test_formatTimeTick_uses_clock_for_short_ranges_and_date_for_multi_day', () => {
    // 2026-11-29T14:05:00Z
    const ts = Math.floor(Date.UTC(2026, 10, 29, 14, 5, 0) / 1000)
    expect(formatTimeTick(ts, '1h', true)).toBe('14:05')
    expect(formatTimeTick(ts, '24h', true)).toBe('14:05')
    expect(formatTimeTick(ts, '7d', true)).toBe('Nov 29')
    expect(formatTimeTick(ts, '30d', true)).toBe('Nov 29')
  })
})

describe('nearestPointIndex', () => {
  test('test_nearestPointIndex_finds_closest_timestamp_via_binary_search', () => {
    const pts = [
      [100, 1, 2],
      [200, 3, 4],
      [300, 5, 6],
      [400, 7, 8],
    ] as const
    expect(nearestPointIndex(pts, 50)).toBe(0)
    expect(nearestPointIndex(pts, 149)).toBe(0)
    expect(nearestPointIndex(pts, 151)).toBe(1)
    expect(nearestPointIndex(pts, 300)).toBe(2)
    expect(nearestPointIndex(pts, 999)).toBe(3)
    expect(nearestPointIndex([], 100)).toBe(-1)
  })
})
