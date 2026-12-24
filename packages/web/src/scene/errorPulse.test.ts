import { describe, expect, test, vi } from 'vitest'
import {
  applyPulseToMaterial,
  computePulseSample,
  createPulseClock,
  DOWN_PULSE_PERIOD_MS,
  ERROR_PULSE_PERIOD_MS,
  PULSE_TICK_MS,
  resetPulsedMaterial,
  type PulsableMaterial,
} from './errorPulse'

describe('computePulseSample', () => {
  test('test_computePulseSample_errorCadence_smoothCosineBoundsInWarmOrange', () => {
    expect(ERROR_PULSE_PERIOD_MS).toBe(1800)

    const atStart = computePulseSample(0, 'error')
    const atQuarter = computePulseSample(ERROR_PULSE_PERIOD_MS / 4, 'error')
    const atPeak = computePulseSample(ERROR_PULSE_PERIOD_MS / 2, 'error')
    const atEnd = computePulseSample(ERROR_PULSE_PERIOD_MS, 'error')

    expect(atStart.t).toBeCloseTo(0, 6)
    expect(atQuarter.t).toBeCloseTo(0.5, 6)
    expect(atPeak.t).toBeCloseTo(1, 6)
    expect(atEnd.t).toBeCloseTo(0, 6)

    // Calm breathing never vanishes
    expect(atStart.coreOpacity).toBeCloseTo(0.64, 5)
    expect(atPeak.coreOpacity).toBeCloseTo(1.0, 5)
    expect(atStart.haloOpacity).toBeCloseTo(0.10, 5)
    expect(atPeak.haloOpacity).toBeCloseTo(0.42, 5)
    expect(atStart.emissiveIntensity).toBeCloseTo(0.55, 5)
    expect(atPeak.emissiveIntensity).toBeCloseTo(1.30, 5)

    // Warm amber-orange palette
    expect(atStart.coreColorHex).toBe('#c2410c')
    expect(atPeak.coreColorHex).toBe('#fb923c')
    expect(atQuarter.haloColorHex).toBe('#f97316')
  })

  test('test_computePulseSample_downCadence_fasterUrgentCrimson', () => {
    expect(DOWN_PULSE_PERIOD_MS).toBe(900)
    expect(DOWN_PULSE_PERIOD_MS).toBeLessThan(ERROR_PULSE_PERIOD_MS)

    const atStart = computePulseSample(0, 'down')
    const atPeak = computePulseSample(DOWN_PULSE_PERIOD_MS / 2, 'down')

    expect(atStart.coreOpacity).toBeCloseTo(0.30, 5)
    expect(atPeak.coreOpacity).toBeCloseTo(1.0, 5)
    expect(atStart.haloOpacity).toBeCloseTo(0.08, 5)
    expect(atPeak.haloOpacity).toBeCloseTo(0.56, 5)
    expect(atStart.emissiveIntensity).toBeCloseTo(0.45, 5)
    expect(atPeak.emissiveIntensity).toBeCloseTo(1.60, 5)

    // Crimson palette distinct from warm orange error
    expect(atStart.coreColorHex).toBe('#991b1b')
    expect(atPeak.coreColorHex).toBe('#ef4444')
    expect(atPeak.haloColorHex).toBe('#dc2626')
  })

  test('test_computePulseSample_reducedMotion_returnsStaticNonOscillatingHighlight', () => {
    const errA = computePulseSample(0, 'error', true)
    const errB = computePulseSample(900, 'error', true)
    expect(errA).toEqual(errB)
    expect(errA.t).toBe(0.75)
    expect(errA.coreOpacity).toBeCloseTo(0.91, 5)

    const downA = computePulseSample(0, 'down', true)
    const downB = computePulseSample(450, 'down', true)
    expect(downA).toEqual(downB)
    expect(downA.t).toBe(0.75)
    expect(downA.haloColorHex).toBe('#dc2626')
  })
})

describe('createPulseClock', () => {
  test('test_createPulseClock_refCountedTimer_zeroIdleFramesAndSingleInvalidatePerTick', () => {
    let nowMs = 1000
    let visible = true
    let reduced = false
    let intervalCb: (() => void) | null = null
    let timerStarts = 0
    let timerStops = 0
    const invalidate = vi.fn()

    const clock = createPulseClock({
      invalidate,
      now: () => nowMs,
      isVisible: () => visible,
      isReducedMotion: () => reduced,
      setIntervalFn: (cb, ms) => {
        expect(ms).toBe(PULSE_TICK_MS)
        timerStarts++
        intervalCb = cb
        return timerStarts as unknown as ReturnType<typeof setInterval>
      },
      clearIntervalFn: () => {
        timerStops++
        intervalCb = null
      },
    })

    // Zero subscribers -> zero timers, zero invalidations
    expect(timerStarts).toBe(0)
    expect(invalidate).not.toHaveBeenCalled()

    const sub1 = vi.fn()
    const sub2 = vi.fn()

    // First subscriber snaps immediately and starts ONE timer
    const unsub1 = clock.subscribe(sub1)
    expect(timerStarts).toBe(1)
    expect(sub1).toHaveBeenCalledTimes(1)
    expect(sub1).toHaveBeenLastCalledWith(1000, false)
    expect(invalidate).toHaveBeenCalledTimes(1)

    // Second subscriber reuses the same single timer
    const unsub2 = clock.subscribe(sub2)
    expect(timerStarts).toBe(1)
    expect(sub2).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledTimes(2)

    // One tick invokes BOTH subscribers and calls invalidate ONCE
    nowMs = 1033
    intervalCb!()
    expect(sub1).toHaveBeenLastCalledWith(1033, false)
    expect(sub2).toHaveBeenLastCalledWith(1033, false)
    expect(invalidate).toHaveBeenCalledTimes(3)

    // Tab hidden -> timer stops immediately
    visible = false
    clock.sync()
    expect(timerStops).toBe(1)
    expect(intervalCb).toBeNull()

    // Tab visible again -> timer resumes
    visible = true
    clock.sync()
    expect(timerStarts).toBe(2)

    // Reduced motion activates -> timer stops, subscribers snap to static reducedMotion=true once
    reduced = true
    clock.sync()
    expect(timerStops).toBe(2)
    expect(sub1).toHaveBeenLastCalledWith(1033, true)
    expect(sub2).toHaveBeenLastCalledWith(1033, true)
    expect(invalidate).toHaveBeenCalledTimes(4)

    // Back to normal motion, then unsubscribe both -> timer stops when last unsubscribes
    reduced = false
    clock.sync()
    expect(timerStarts).toBe(3)
    unsub1()
    expect(timerStops).toBe(2) // sub2 still active
    unsub2()
    expect(timerStops).toBe(3) // 0 subscribers -> stopped!
    expect(intervalCb).toBeNull()

    // Mid-tick visibility loss stops the timer cleanly without calling subscribers
    const sub3 = vi.fn()
    clock.subscribe(sub3)
    expect(timerStarts).toBe(4)
    const callsBeforeHide = sub3.mock.calls.length
    visible = false
    intervalCb!()
    expect(timerStops).toBe(4)
    expect(sub3).toHaveBeenCalledTimes(callsBeforeHide)

    // dispose() clears subscribers and stops any active timer; clock.invalidate() forwards
    visible = true
    clock.sync()
    expect(timerStarts).toBe(5)
    clock.dispose()
    expect(timerStops).toBe(5)
    const invBefore = invalidate.mock.calls.length
    clock.invalidate()
    expect(invalidate).toHaveBeenCalledTimes(invBefore + 1)
  })
})

describe('applyPulseToMaterial and resetPulsedMaterial', () => {
  test('test_applyAndResetPulsedMaterial_mutatesInPlaceAndRestoresRestingStateOnHeal', () => {
    const colorSet = vi.fn()
    const emissiveSet = vi.fn()
    const mat: PulsableMaterial = {
      opacity: 0.95,
      color: { set: colorSet },
      emissive: { set: emissiveSet },
      emissiveIntensity: 0.25,
    }

    applyPulseToMaterial(mat, 'error', ERROR_PULSE_PERIOD_MS / 2, false, 0.95)
    expect(colorSet).toHaveBeenLastCalledWith('#fb923c')
    expect(emissiveSet).toHaveBeenLastCalledWith('#fb923c')
    expect(mat.emissiveIntensity).toBeCloseTo(1.3, 5)
    expect(mat.opacity).toBeCloseTo(0.95, 5)

    // Transition to down reduced-motion highlight
    applyPulseToMaterial(mat, 'down', 0, true, 0.8)
    expect(colorSet).toHaveBeenLastCalledWith(computePulseSample(0, 'down', true).coreColorHex)
    expect(mat.opacity).toBeCloseTo(0.8 * computePulseSample(0, 'down', true).coreOpacity, 5)

    // Heal back to resting green state even when opacity prop would be unchanged in R3F
    resetPulsedMaterial(mat, 0.95, { color: '#16a34a', emissive: '#16a34a', emissiveIntensity: 0.25 })
    expect(mat.opacity).toBe(0.95)
    expect(colorSet).toHaveBeenLastCalledWith('#16a34a')
    expect(emissiveSet).toHaveBeenLastCalledWith('#16a34a')
    expect(mat.emissiveIntensity).toBe(0.25)
  })
})
