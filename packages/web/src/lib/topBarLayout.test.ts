import { describe, expect, test } from 'vitest'
import { computeDeviceSearchLayout, resolveSearchRightClearance, SOURCE_SWITCH_WIDTH } from './topBarLayout'

describe('topBarLayout', () => {
  test('test_computeDeviceSearchLayout_wideViewport_staysCenteredAt320', () => {
    expect(computeDeviceSearchLayout({ viewportWidth: 1920, leftClearance: 516, rightClearance: 220 })).toEqual({
      left: 800,
      width: 320,
    })
    expect(computeDeviceSearchLayout({ viewportWidth: 1440, leftClearance: 516, rightClearance: 220 })).toEqual({
      left: 560,
      width: 320,
    })
  })

  test('test_computeDeviceSearchLayout_1250pxWithUserMenu_clearsSessionPillAndStatus', () => {
    const res = computeDeviceSearchLayout({ viewportWidth: 1250, leftClearance: 516, rightClearance: 220 })
    expect(res.left).toBeGreaterThanOrEqual(528)
    expect(res.left + res.width).toBeLessThanOrEqual(1250 - 220 - 12)
    expect(res.width).toBe(320)
  })

  test('test_computeDeviceSearchLayout_1024pxWithRightDrawer_shrinksWithoutOverlap', () => {
    const res = computeDeviceSearchLayout({ viewportWidth: 1024, leftClearance: 460, rightClearance: 380 })
    expect(res.left).toBeGreaterThanOrEqual(472)
    expect(res.left + res.width).toBeLessThanOrEqual(1024 - 380 - 12)
    expect(res.width).toBeGreaterThanOrEqual(140)
  })

  test('test_computeDeviceSearchLayout_1024pxTightSpanWithUserMenuAndDrawers_neverOverlaps', () => {
    // 1024px + SitesMenu (236) + compact UserMenu (266) = 502 left, DevicePanel = 380 right (142px span)
    const rackDevice = computeDeviceSearchLayout({ viewportWidth: 1024, leftClearance: 502, rightClearance: 380 })
    expect(rackDevice.left).toBeGreaterThanOrEqual(502)
    expect(rackDevice.left + rackDevice.width).toBeLessThanOrEqual(1024 - 380)
    expect(rackDevice.width).toBe(140)

    // 1024px + SitesMenu + compact UserMenu + 450px site LinkDetailPanel (72px span)
    const siteDrawer = computeDeviceSearchLayout({ viewportWidth: 1024, leftClearance: 502, rightClearance: 450 })
    expect(siteDrawer.left).toBeGreaterThanOrEqual(502)
    expect(siteDrawer.left + siteDrawer.width).toBeLessThanOrEqual(1024 - 450)
    expect(siteDrawer.width).toBe(72)
  })

  test('test_computeDeviceSearchLayout_customBoundsAndNarrowFloor_clampsSafely', () => {
    const narrow = computeDeviceSearchLayout({
      viewportWidth: 900,
      leftClearance: 460,
      rightClearance: 380,
      idealWidth: 300,
      minWidth: 140,
      gap: 10,
    })
    expect(narrow.left).toBe(460)
    expect(narrow.width).toBe(64)
  })

  test('test_resolveSearchRightClearance_accountsForSiteDrawerAndLogicalRulesPanel', () => {
    const base = {
      level: 'site' as const,
      logical: false,
      floorEditing: false,
      logicalEditing: false,
      hasSelectedDevice: false,
      hasSiteDetailDrawer: false,
    }
    expect(resolveSearchRightClearance({ ...base, level: 'map' })).toBe(226)
    expect(resolveSearchRightClearance({ ...base, hasSelectedDevice: true })).toBe(380)
    expect(resolveSearchRightClearance({ ...base, level: 'rack' })).toBe(332)
    expect(resolveSearchRightClearance({ ...base, logical: true })).toBe(240)
    expect(resolveSearchRightClearance({ ...base, logical: true, logicalEditing: true })).toBe(322)
    expect(resolveSearchRightClearance({ ...base, hasSiteDetailDrawer: true })).toBe(450)
    expect(resolveSearchRightClearance({ ...base, floorEditing: true, hasSiteDetailDrawer: true })).toBe(352)
    expect(resolveSearchRightClearance(base)).toBe(352)
  })

  test('test_resolveSearchRightClearance_sourceSwitch_addsItsWidthOnTheMapOnly', () => {
    const base = {
      level: 'site' as const,
      logical: false,
      floorEditing: false,
      logicalEditing: false,
      hasSelectedDevice: false,
      hasSiteDetailDrawer: false,
    }
    expect(SOURCE_SWITCH_WIDTH).toEqual({ full: 200, compact: 84 })
    expect(resolveSearchRightClearance({ ...base, level: 'map', sourceSwitchWidth: SOURCE_SWITCH_WIDTH.full })).toBe(426)
    expect(resolveSearchRightClearance({ ...base, level: 'map', sourceSwitchWidth: SOURCE_SWITCH_WIDTH.compact })).toBe(310)
    expect(resolveSearchRightClearance({ ...base, sourceSwitchWidth: SOURCE_SWITCH_WIDTH.full })).toBe(352)
    expect(resolveSearchRightClearance({ ...base, level: 'map' })).toBe(226)
  })
})
