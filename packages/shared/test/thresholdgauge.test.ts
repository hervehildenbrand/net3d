import { describe, expect, it } from 'vitest'
import { computeThresholdGauge } from '../src/thresholdgauge'

describe('thresholdgauge', () => {
  it('test_computeThresholdGauge_twoSidedWindow_mapsZonesAndMarkers', () => {
    const layout = computeThresholdGauge({
      minValue: -8.04,
      maxValue: -5.56,
      lowAlarm: -20.5,
      lowWarn: -19.5,
      highWarn: -7.02,
      highAlarm: -5.99,
      tailSpan: 2,
      openOkSpan: 12,
    })
    expect(layout).not.toBeNull()
    expect(layout!.zones.map((z) => [z.kind, z.startPct, z.endPct])).toEqual([
      ['crit', 0, 12],
      ['warn', 12, 24],
      ['ok', 24, 76],
      ['warn', 76, 88],
      ['crit', 88, 100],
    ])
    // minValue (-8.04) sits inside ok [24..76]; maxValue (-5.56) sits in high crit [88..100]
    expect(layout!.minPct).toBeGreaterThan(24)
    expect(layout!.minPct).toBeLessThan(76)
    expect(layout!.maxPct).toBeGreaterThan(88)
    expect(layout!.maxPct).toBeLessThanOrEqual(100)
  })

  it('test_computeThresholdGauge_upperOnlyTemperatureWithFloor_mapsOkWarnCritZones', () => {
    const layout = computeThresholdGauge({
      minValue: 42,
      maxValue: 42,
      lowAlarm: null,
      lowWarn: null,
      highWarn: 55,
      highAlarm: 65,
      tailSpan: 10,
      openOkFloor: 0,
    })
    expect(layout).not.toBeNull()
    expect(layout!.zones.map((z) => [z.kind, z.startPct, z.endPct])).toEqual([
      ['ok', 0, 76],
      ['warn', 76, 88],
      ['crit', 88, 100],
    ])
    // 42 / 55 * 76 = 58.04%
    expect(layout!.minPct).toBeCloseTo(58.04, 2)
    expect(layout!.maxPct).toBeCloseTo(58.04, 2)

    const inWarn = computeThresholdGauge({
      minValue: 60,
      maxValue: 60,
      lowAlarm: null,
      lowWarn: null,
      highWarn: 55,
      highAlarm: 65,
      tailSpan: 10,
      openOkFloor: 0,
    })
    expect(inWarn!.minPct).toBe(82)
  })

  it('test_computeThresholdGauge_singleHighAlarmOnly_mapsOkAndCritZones', () => {
    const layout = computeThresholdGauge({
      minValue: 50,
      maxValue: 50,
      lowAlarm: null,
      lowWarn: null,
      highWarn: null,
      highAlarm: 75,
      tailSpan: 10,
      openOkFloor: 0,
    })
    expect(layout).not.toBeNull()
    expect(layout!.zones.map((z) => [z.kind, z.startPct, z.endPct])).toEqual([
      ['ok', 0, 88],
      ['crit', 88, 100],
    ])
    // 50 / 75 * 88 = 58.67%
    expect(layout!.minPct).toBeCloseTo(58.67, 2)
  })

  it('test_computeThresholdGauge_noOrInvertedThresholds_returnsNull', () => {
    expect(
      computeThresholdGauge({
        minValue: 40,
        maxValue: 40,
        lowAlarm: null,
        lowWarn: null,
        highWarn: null,
        highAlarm: null,
      }),
    ).toBeNull()
    expect(
      computeThresholdGauge({
        minValue: 40,
        maxValue: 40,
        lowAlarm: null,
        lowWarn: null,
        highWarn: 70,
        highAlarm: 65,
      }),
    ).toBeNull()
    expect(
      computeThresholdGauge({
        minValue: 40,
        maxValue: 40,
        lowAlarm: -10,
        lowWarn: -20,
        highWarn: null,
        highAlarm: null,
      }),
    ).toBeNull()
    expect(
      computeThresholdGauge({
        minValue: 40,
        maxValue: 40,
        lowAlarm: null,
        lowWarn: 50,
        highWarn: 45,
        highAlarm: null,
      }),
    ).toBeNull()
    expect(
      computeThresholdGauge({
        minValue: Number.NaN,
        maxValue: 40,
        lowAlarm: null,
        lowWarn: null,
        highWarn: 55,
        highAlarm: 65,
      }),
    ).toBeNull()

    // Zero/negative tailSpan or openOkSpan must clamp defensively instead of dividing by 0 -> NaN
    const zeroSpan = computeThresholdGauge({
      minValue: 55,
      maxValue: 65,
      lowAlarm: null,
      lowWarn: null,
      highWarn: 55,
      highAlarm: 65,
      tailSpan: 0,
      openOkSpan: 0,
    })
    expect(zeroSpan).not.toBeNull()
    expect(Number.isFinite(zeroSpan!.minPct)).toBe(true)
    expect(Number.isFinite(zeroSpan!.maxPct)).toBe(true)
  })
})
