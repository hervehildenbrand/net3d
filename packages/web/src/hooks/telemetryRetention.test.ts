import { describe, expect, test } from 'vitest'
import {
  TELEMETRY_ERROR_GRACE_FAILURES,
  initialFailureTracker,
  shouldRetainCachedData,
  stepConsecutiveFailures,
} from './telemetryRetention'

describe('telemetryRetention', () => {
  test('test_shouldRetainCachedData_withinGraceWindow_returnsTrue', () => {
    expect(TELEMETRY_ERROR_GRACE_FAILURES).toBe(2)
    expect(shouldRetainCachedData(true, 1, 2)).toBe(true)
    expect(shouldRetainCachedData(true, 2, 2)).toBe(true)
    expect(shouldRetainCachedData(false, 1, 2)).toBe(false)
  })

  test('test_shouldRetainCachedData_beyondGraceWindow_returnsFalse', () => {
    expect(shouldRetainCachedData(true, 3, 2)).toBe(false)
    expect(shouldRetainCachedData(true, 5, 2)).toBe(false)
    expect(shouldRetainCachedData(true, 1, 0)).toBe(false)
  })

  test('test_stepConsecutiveFailures_incrementsAcrossRefetchErrorsAndResetsOnSuccess', () => {
    let s = initialFailureTracker('netbox:ams1')
    // Initial success
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:ams1', dataUpdatedAt: 100, errorUpdateCount: 0, isError: false })
    expect(s.consecutiveFailures).toBe(0)
    // 1st failed poll (retry:false keeps failureCount=1, errorUpdateCount increments to 1)
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:ams1', dataUpdatedAt: 100, errorUpdateCount: 1, isError: true })
    expect(s.consecutiveFailures).toBe(1)
    // Re-render during same failed poll must not double-count
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:ams1', dataUpdatedAt: 100, errorUpdateCount: 1, isError: true })
    expect(s.consecutiveFailures).toBe(1)
    // 2nd consecutive failed poll
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:ams1', dataUpdatedAt: 100, errorUpdateCount: 2, isError: true })
    expect(s.consecutiveFailures).toBe(2)
    // 3rd consecutive failed poll -> exceeds grace
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:ams1', dataUpdatedAt: 100, errorUpdateCount: 3, isError: true })
    expect(s.consecutiveFailures).toBe(3)
    // Recovery on new dataUpdatedAt resets count to 0
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:ams1', dataUpdatedAt: 200, errorUpdateCount: 3, isError: false })
    expect(s.consecutiveFailures).toBe(0)
    // Changing site/device resetKey resets count
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:ams1', dataUpdatedAt: 200, errorUpdateCount: 4, isError: true })
    expect(s.consecutiveFailures).toBe(1)
    s = stepConsecutiveFailures(s, { resetKey: 'netbox:fra1', dataUpdatedAt: 0, errorUpdateCount: 0, isError: false })
    expect(s.consecutiveFailures).toBe(0)
  })
})
