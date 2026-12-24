import { describe, expect, test } from 'vitest'
import { bearingToGroundOffset, compassBearing } from '../src/geo'

describe('compassBearing', () => {
  test('due north is 0°', () => {
    expect(compassBearing(0, 0, 10, 0)).toBeCloseTo(0, 4)
  })

  test('due east is 90°', () => {
    expect(compassBearing(0, 0, 0, 10)).toBeCloseTo(90, 4)
  })

  test('due south is 180°', () => {
    expect(compassBearing(0, 0, -10, 0)).toBeCloseTo(180, 4)
  })

  test('due west is 270°', () => {
    expect(compassBearing(0, 0, 0, -10)).toBeCloseTo(270, 4)
  })

  test('result is always normalised to [0, 360)', () => {
    const b = compassBearing(51.5, -0.1, 48.85, 2.35) // London → Paris (roughly SE)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(b).toBeLessThan(360)
    expect(b).toBeGreaterThan(90)
    expect(b).toBeLessThan(180)
  })
})

describe('bearingToGroundOffset', () => {
  test('north (0°) points toward -z', () => {
    const o = bearingToGroundOffset(0, 5)
    expect(o.x).toBeCloseTo(0, 6)
    expect(o.z).toBeCloseTo(-5, 6)
  })

  test('east (90°) points toward +x', () => {
    const o = bearingToGroundOffset(90, 5)
    expect(o.x).toBeCloseTo(5, 6)
    expect(o.z).toBeCloseTo(0, 6)
  })

  test('south (180°) points toward +z', () => {
    const o = bearingToGroundOffset(180, 3)
    expect(o.x).toBeCloseTo(0, 6)
    expect(o.z).toBeCloseTo(3, 6)
  })
})
