import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  _resetReducedMotionForTest,
  getPrefersReducedMotion,
  subscribePrefersReducedMotion,
} from './reducedMotion'

afterEach(() => {
  _resetReducedMotionForTest()
  vi.unstubAllGlobals()
})

describe('reducedMotion', () => {
  test('test_getPrefersReducedMotion_repeatedCalls_readsCachedListenerNotMatchMedia', () => {
    const handlers: Array<(e: { matches: boolean }) => void> = []
    const matchMedia = vi.fn(() => ({
      matches: false,
      addEventListener: (_event: string, fn: (e: { matches: boolean }) => void) => {
        handlers.push(fn)
      },
      removeEventListener: vi.fn(),
    }))
    vi.stubGlobal('window', { matchMedia })

    expect(getPrefersReducedMotion()).toBe(false)
    expect(getPrefersReducedMotion()).toBe(false)
    expect(getPrefersReducedMotion()).toBe(false)
    // Only queried ONCE across repeated calls (no per-frame matchMedia storm!)
    expect(matchMedia).toHaveBeenCalledTimes(1)

    const observed: boolean[] = []
    const unsub = subscribePrefersReducedMotion((v) => observed.push(v))
    handlers[0]?.({ matches: true })
    expect(getPrefersReducedMotion()).toBe(true)
    expect(observed).toEqual([true])
    expect(matchMedia).toHaveBeenCalledTimes(1)

    unsub()
    handlers[0]?.({ matches: false })
    expect(getPrefersReducedMotion()).toBe(false)
    expect(observed).toEqual([true])
  })
})
