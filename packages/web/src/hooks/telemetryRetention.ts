import { useEffect, useRef } from 'react'

/** Retain last-known telemetry across 2 consecutive failed polls; revert on 3rd. */
export const TELEMETRY_ERROR_GRACE_FAILURES = 2

export interface FailureTrackerState {
  resetKey: string
  lastDataUpdatedAt: number
  lastErrorUpdateCount: number
  consecutiveFailures: number
}

export function initialFailureTracker(resetKey: string): FailureTrackerState {
  return {
    resetKey,
    lastDataUpdatedAt: 0,
    lastErrorUpdateCount: 0,
    consecutiveFailures: 0,
  }
}

/**
 * Pure transition counting consecutive failed polls even when TanStack Query uses `retry: false`
 * (where `failureCount` resets to 1 on each interval rather than accumulating).
 */
export function stepConsecutiveFailures(
  prev: FailureTrackerState,
  input: {
    resetKey: string
    dataUpdatedAt: number
    errorUpdateCount: number
    isError: boolean
  },
): FailureTrackerState {
  if (input.resetKey !== prev.resetKey) {
    return {
      resetKey: input.resetKey,
      lastDataUpdatedAt: input.dataUpdatedAt,
      lastErrorUpdateCount: input.errorUpdateCount,
      consecutiveFailures: input.isError && input.errorUpdateCount > 0 ? 1 : 0,
    }
  }
  if (input.dataUpdatedAt !== prev.lastDataUpdatedAt) {
    return {
      resetKey: input.resetKey,
      lastDataUpdatedAt: input.dataUpdatedAt,
      lastErrorUpdateCount: input.errorUpdateCount,
      consecutiveFailures: 0,
    }
  }
  if (input.errorUpdateCount !== prev.lastErrorUpdateCount) {
    const delta = Math.max(1, input.errorUpdateCount - prev.lastErrorUpdateCount)
    return {
      resetKey: input.resetKey,
      lastDataUpdatedAt: prev.lastDataUpdatedAt,
      lastErrorUpdateCount: input.errorUpdateCount,
      consecutiveFailures: prev.consecutiveFailures + delta,
    }
  }
  if (!input.isError && input.errorUpdateCount === 0 && prev.consecutiveFailures !== 0) {
    return { ...prev, consecutiveFailures: 0 }
  }
  return prev
}

/** Returns true when cached query data should remain displayed during transient refetch errors. */
export function shouldRetainCachedData(
  hasData: boolean,
  consecutiveFailures: number,
  maxGraceFailures: number = TELEMETRY_ERROR_GRACE_FAILURES,
): boolean {
  return hasData && maxGraceFailures > 0 && consecutiveFailures <= maxGraceFailures
}

/** Hook tracking whether a telemetry query with cached data is still within its transient error-grace window. */
export function useRetainOnTelemetryError(
  resetKey: string,
  query: { data: unknown; isError: boolean; dataUpdatedAt: number; errorUpdateCount: number },
  maxGraceFailures: number = TELEMETRY_ERROR_GRACE_FAILURES,
): boolean {
  const trackerRef = useRef<FailureTrackerState>(initialFailureTracker(resetKey))
  const next = stepConsecutiveFailures(trackerRef.current, {
    resetKey,
    dataUpdatedAt: query.dataUpdatedAt,
    errorUpdateCount: query.errorUpdateCount,
    isError: query.isError,
  })
  useEffect(() => {
    trackerRef.current = next
  }, [next])
  return shouldRetainCachedData(query.data !== undefined, next.consecutiveFailures, maxGraceFailures)
}
