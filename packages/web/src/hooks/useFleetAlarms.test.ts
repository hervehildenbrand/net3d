import { describe, expect, test } from 'vitest'
import { fleetAlarmsQueryOptions } from './useFleetAlarms'

describe('fleetAlarmsQueryOptions', () => {
  test('test_useFleetAlarms_pausedTrue_stopsRefetchIntervalWithoutClearingCachedAlarms', () => {
    const activeOpts = fleetAlarmsQueryOptions('netbox', false)
    const pausedOpts = fleetAlarmsQueryOptions('netbox', true)
    expect(activeOpts.refetchInterval).toBe(15_000)
    expect(pausedOpts.refetchInterval).toBe(false)
    expect(pausedOpts.queryKey).toEqual(activeOpts.queryKey)
  })
})
