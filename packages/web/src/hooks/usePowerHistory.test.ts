import { describe, expect, test } from 'vitest'
import { isSamePowerHistoryTarget, powerHistoryQueryOptions } from './usePowerHistory'

describe('usePowerHistory target scoping', () => {
  test('test_isSamePowerHistoryTarget_differentRangeSameRack_returnsTrue', () => {
    const k24 = powerHistoryQueryOptions('netbox', {
      scope: 'rack',
      site: 'ams1',
      target: 'cabinet_1',
      range: '24h',
    }).queryKey
    const k7d = powerHistoryQueryOptions('netbox', {
      scope: 'rack',
      site: 'ams1',
      target: 'cabinet_1',
      range: '7d',
    }).queryKey
    expect(isSamePowerHistoryTarget(k24, k7d)).toBe(true)
  })

  test('test_isSamePowerHistoryTarget_differentRack_returnsFalse', () => {
    const rackA = powerHistoryQueryOptions('netbox', {
      scope: 'rack',
      site: 'ams1',
      target: 'cabinet_1',
      range: '24h',
    }).queryKey
    const rackB = powerHistoryQueryOptions('netbox', {
      scope: 'rack',
      site: 'ams1',
      target: 'cabinet_2',
      range: '24h',
    }).queryKey
    expect(isSamePowerHistoryTarget(rackA, rackB)).toBe(false)

    // Different backend or source also never reuses placeholder data
    const otherBackend = powerHistoryQueryOptions('infrahub', {
      scope: 'rack',
      site: 'ams1',
      target: 'cabinet_1',
      range: '24h',
    }).queryKey
    expect(isSamePowerHistoryTarget(rackA, otherBackend)).toBe(false)

    const collectorSrc = powerHistoryQueryOptions('netbox', {
      scope: 'device',
      site: 'ams1',
      target: 'lf601',
      source: 'netstatex',
      range: '24h',
    }).queryKey
    const hwmonSrc = powerHistoryQueryOptions('netbox', {
      scope: 'device',
      site: 'ams1',
      target: 'lf601',
      source: 'hwmon',
      range: '24h',
    }).queryKey
    expect(isSamePowerHistoryTarget(collectorSrc, hwmonSrc)).toBe(false)
  })
})
