import { describe, expect, test } from 'vitest'
import type { LinkOpticSummary } from '@net3d/shared'
import { deviceOpticsQueryOptions } from './useDeviceOptics'

describe('useDeviceOptics first empty answer', () => {
  test('test_deviceOpticsQueryOptions_firstEmptyResponse_retriesBeforeStopping', () => {
    const opts = deviceOpticsQueryOptions('netbox', 'ams1', 'acx-01')
    const refetch = opts.refetchInterval as (q: {
      state: { data?: { optics: Record<string, LinkOpticSummary> }; dataUpdateCount?: number }
    }) => number | false

    // First empty response (collector still connecting): must retry once instead of permanently stopping
    expect(refetch({ state: { data: { optics: {} }, dataUpdateCount: 1 } })).toBe(30_000)
    // Second consecutive empty response: stop polling (device truly has no optics)
    expect(refetch({ state: { data: { optics: {} }, dataUpdateCount: 2 } })).toBe(false)
  })
})
