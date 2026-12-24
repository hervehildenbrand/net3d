import { describe, expect, test } from 'vitest'
import { sortWithLoadHysteresis, updateLoadEma } from './stableSort'

interface SampleRow {
  id: string
  sev: number
  bps: number
}

const baseOpts = {
  idOf: (r: SampleRow) => r.id,
  severityOf: (r: SampleRow) => r.sev,
  loadOf: (r: SampleRow) => r.bps,
  tieBreak: (a: SampleRow, b: SampleRow) => a.id.localeCompare(b.id),
}

describe('sortWithLoadHysteresis', () => {
  test('test_sortWithLoadHysteresis_initialRender_matchesPureSeverityAndLoadOrder', () => {
    const rows: SampleRow[] = [
      { id: 'c', sev: 0, bps: 50_000_000 },
      { id: 'b', sev: 0, bps: 100_000_000 },
      { id: 'a', sev: 0, bps: 100_000_000 },
      { id: 'err', sev: 2, bps: 1_000 },
      { id: 'down', sev: 3, bps: 0 },
    ]
    const sorted = sortWithLoadHysteresis(rows, baseOpts)
    expect(sorted.map((r) => r.id)).toEqual(['down', 'err', 'a', 'b', 'c'])
  })

  test('test_sortWithLoadHysteresis_minorBpsJitter_preservesPreviousOrder', () => {
    const prevOrder = ['a', 'b', 'c']
    const rows: SampleRow[] = [
      { id: 'a', sev: 0, bps: 95_000_000 },
      { id: 'b', sev: 0, bps: 120_000_000 }, // 1.26x < 1.5x
      { id: 'c', sev: 0, bps: 130_000_000 }, // 1.08x over b, < 1.5x
    ]
    const sorted = sortWithLoadHysteresis(rows, { ...baseOpts, prevOrder })
    expect(sorted.map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  test('test_sortWithLoadHysteresis_belowMinDeltaBps_preservesPreviousOrder', () => {
    const prevOrder = ['a', 'b']
    const rows: SampleRow[] = [
      { id: 'a', sev: 0, bps: 500_000 }, // 0.5 Mbps
      { id: 'b', sev: 0, bps: 4_000_000 }, // 8x ratio, but delta = 3.5 Mbps < 5 Mbps
    ]
    const sorted = sortWithLoadHysteresis(rows, { ...baseOpts, prevOrder })
    expect(sorted.map((r) => r.id)).toEqual(['a', 'b'])
  })

  test('test_sortWithLoadHysteresis_significantOvertake_promotesRival', () => {
    const prevOrder = ['a', 'b', 'c']
    const rows: SampleRow[] = [
      { id: 'a', sev: 0, bps: 100_000_000 },
      { id: 'b', sev: 0, bps: 80_000_000 },
      { id: 'c', sev: 0, bps: 160_000_000 }, // >= 1.5x of both b and a, delta >= 5 Mbps
    ]
    const sorted = sortWithLoadHysteresis(rows, { ...baseOpts, prevOrder })
    expect(sorted.map((r) => r.id)).toEqual(['c', 'a', 'b'])
  })

  test('test_sortWithLoadHysteresis_severityEscalation_promotesImmediately', () => {
    const prevOrder = ['a', 'b', 'c']
    const rows: SampleRow[] = [
      { id: 'a', sev: 0, bps: 50_000_000_000 },
      { id: 'b', sev: 0, bps: 40_000_000_000 },
      { id: 'c', sev: 3, bps: 0 }, // went DOWN: must jump to #1 immediately
    ]
    const sorted = sortWithLoadHysteresis(rows, { ...baseOpts, prevOrder })
    expect(sorted.map((r) => r.id)).toEqual(['c', 'a', 'b'])
  })

  test('test_sortWithLoadHysteresis_frozenHover_blocksLoadReorderButAllowsSeverityPromotion', () => {
    const prevOrder = ['a', 'b', 'c']
    const rows: SampleRow[] = [
      { id: 'a', sev: 0, bps: 10_000_000 },
      { id: 'b', sev: 0, bps: 900_000_000 }, // huge bps jump, frozen while hovering
      { id: 'c', sev: 2, bps: 1_000 }, // severity escalation still promotes
    ]
    const sorted = sortWithLoadHysteresis(rows, { ...baseOpts, prevOrder, frozen: true })
    expect(sorted.map((r) => r.id)).toEqual(['c', 'a', 'b'])
  })

  test('test_updateLoadEma_singlePollBurstSpike_dampsTransientOvertakeThenTracksSustainedLoad', () => {
    const initRows: SampleRow[] = [
      { id: 'a', sev: 0, bps: 120_000_000 },
      { id: 'b', sev: 0, bps: 100_000_000 },
    ]
    let ema = updateLoadEma(new Map(), initRows, baseOpts.idOf, baseOpts.loadOf, 0.2)
    expect(ema.get('a')).toBe(120_000_000)
    expect(ema.get('b')).toBe(100_000_000)

    // Single 2s burst on b (300 Mbps): EMA rises only to 140 Mbps (< 1.5x of 120 Mbps = 180 Mbps)
    const burstRows: SampleRow[] = [
      { id: 'a', sev: 0, bps: 120_000_000 },
      { id: 'b', sev: 0, bps: 300_000_000 },
    ]
    ema = updateLoadEma(ema, burstRows, baseOpts.idOf, baseOpts.loadOf, 0.2)
    const afterBurst = sortWithLoadHysteresis(burstRows, {
      ...baseOpts,
      loadOf: (r) => ema.get(r.id) ?? r.bps,
      prevOrder: ['a', 'b'],
    })
    expect(afterBurst.map((r) => r.id)).toEqual(['a', 'b'])

    // Sustained 300 Mbps over 4 more polls: EMA exceeds 180 Mbps and promotes b cleanly
    for (let i = 0; i < 4; i++) {
      ema = updateLoadEma(ema, burstRows, baseOpts.idOf, baseOpts.loadOf, 0.2)
    }
    const afterSustained = sortWithLoadHysteresis(burstRows, {
      ...baseOpts,
      loadOf: (r) => ema.get(r.id) ?? r.bps,
      prevOrder: ['a', 'b'],
    })
    expect(afterSustained.map((r) => r.id)).toEqual(['b', 'a'])
  })
})
