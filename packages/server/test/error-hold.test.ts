import { afterEach, describe, expect, test, vi } from 'vitest'
import { createErrorHold, type ErrorCounterRow } from '../src/error-hold'
import { createNetstatexClient } from '../src/netstatex'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 24, 12)
const port = (over: Partial<ErrorCounterRow> = {}): ErrorCounterRow => ({
  interface: 'et-0/0/0',
  telemetry_state: 'LIVE',
  rx_errors: 100,
  tx_errors: 0,
  rx_fcs_errors: 0,
  rx_errors_rate: 0,
  tx_errors_rate: 0,
  rx_fcs_errors_rate: 0,
  ...over,
})

describe('createErrorHold', () => {
  const rate = (hold: ReturnType<typeof createErrorHold>, atMin: number, over: Partial<ErrorCounterRow> = {}) =>
    hold('r1', [port(over)], T0 + atMin * MIN)[0]!.rx_errors_rate

  test('test_errorHold_oneErrorBetweenPolls_flagsFor30Minutes', () => {
    const hold = createErrorHold()
    expect(rate(hold, 0)).toBe(0)
    expect(rate(hold, 1, { rx_errors: 101 })).toBeCloseTo(1 / 1800, 8)
    expect(rate(hold, 30, { rx_errors: 101 })).toBeCloseTo(1 / 1800, 8)
    expect(rate(hold, 32, { rx_errors: 101 })).toBe(0)
  })

  test('test_errorHold_firstSight_lifetimeTotalIsNotAnError', () => {
    expect(rate(createErrorHold(), 0, { rx_errors: 1234 })).toBe(0)
  })

  test('test_errorHold_firstSightDuringErrors_holdsAfterTheyStop', () => {
    const hold = createErrorHold()
    expect(rate(hold, 0, { rx_errors_rate: 5 })).toBe(5)
    expect(rate(hold, 5)).toBeCloseTo(1 / 1800, 8)
  })

  test('test_errorHold_liveRateAboveAverage_isShown', () => {
    const hold = createErrorHold()
    rate(hold, 0)
    expect(rate(hold, 1, { rx_errors: 150, rx_errors_rate: 5 })).toBe(5)
  })

  test('test_errorHold_counterReset_isNotAnError', () => {
    const hold = createErrorHold()
    rate(hold, 0)
    expect(rate(hold, 1, { rx_errors: 3 })).toBe(0)
  })

  test('test_errorHold_notSeenFor30Minutes_growthIsNotDated', () => {
    const hold = createErrorHold()
    rate(hold, 0)
    expect(rate(hold, 31, { rx_errors: 500 })).toBe(0)
  })

  test('test_errorHold_staleOrMissingCounters_leaveTheRowAlone', () => {
    const hold = createErrorHold()
    hold('r1', [port()], T0)
    const stale = port({ telemetry_state: 'STALE', rx_errors: 200, rx_errors_rate: null })
    const none = port({ rx_errors: null, tx_errors: undefined, rx_fcs_errors: null, rx_errors_rate: null })
    expect(hold('r1', [stale], T0 + MIN)[0]).toBe(stale)
    expect(hold('r1', [none], T0 + MIN)[0]).toBe(none)
  })

  test('test_errorHold_txAndFcs_heldPerPortAndDevice', () => {
    const hold = createErrorHold()
    hold('r1', [port()], T0)
    hold('r2', [port()], T0)
    const [r1] = hold('r1', [port({ tx_errors: 2, rx_fcs_errors: 1 })], T0 + MIN)
    expect(r1!.tx_errors_rate).toBeCloseTo(2 / 1800, 8)
    expect(r1!.rx_fcs_errors_rate).toBeCloseTo(1 / 1800, 8)
    expect(r1!.rx_errors_rate).toBe(0)
    expect(hold('r2', [port()], T0 + MIN)[0]!.tx_errors_rate).toBe(0)
  })
})

describe('collector client', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('test_interfacesAndSnapshots_errorSeenByOne_isHeldForBoth', async () => {
    vi.useFakeTimers({ now: T0, toFake: ['Date'] })
    let errors = 100
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json([{ ...port({ rx_errors: errors }), capacity_bps: 1e10, rx_bps: 1, tx_bps: 1 }]),
    )
    const client = createNetstatexClient('http://nsx:8090')
    await client.interfaces('r1')
    errors = 101
    vi.setSystemTime(T0 + MIN)
    await client.interfaceSnapshots('r1')
    vi.setSystemTime(T0 + 20 * MIN)
    expect((await client.interfaces('r1'))['et-0/0/0']!.rxErrorsRate).toBeCloseTo(1 / 1800, 8)
    expect((await client.interfaceSnapshots('r1'))['et-0/0/0']!.rxErrorsRate).toBeCloseTo(1 / 1800, 8)
  })
})
