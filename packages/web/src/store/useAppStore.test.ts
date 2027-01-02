import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { LINK_MODES, linkModeFlags, linkModeOf, loadReliabilityWindow } from '../lib/linkMode'
import { useAppStore } from './useAppStore'

describe('siteViewDistance', () => {
  beforeEach(() => {
    // reset to the map baseline (clears level + siteViewDistance)
    useAppStore.getState().zoomToMap()
  })

  test('initializes to null', () => {
    expect(useAppStore.getState().siteViewDistance).toBe(null)
  })

  test('setSiteViewDistance updates the field', () => {
    useAppStore.getState().setSiteViewDistance(12.5)
    expect(useAppStore.getState().siteViewDistance).toBe(12.5)
  })

  test('zoomToSite resets it to null', () => {
    useAppStore.getState().setSiteViewDistance(10)
    useAppStore.getState().zoomToSite('ams1')
    expect(useAppStore.getState().siteViewDistance).toBe(null)
  })

  test('zoomToMap resets it to null', () => {
    useAppStore.getState().setSiteViewDistance(10)
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().siteViewDistance).toBe(null)
  })

  test('handleCameraSignals records the distance at site level', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().handleCameraSignals(15, null, null, 20)
    expect(useAppStore.getState().siteViewDistance).toBe(15)
  })

  test('handleCameraSignals does NOT touch siteViewDistance when not at site level', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setSiteViewDistance(99)
    useAppStore.getState().zoomToRack('rack-1') // level -> 'rack', does not reset distance
    useAppStore.getState().handleCameraSignals(5, 1, 'rack-1', 20)
    expect(useAppStore.getState().siteViewDistance).toBe(99)
  })
})

describe('highlightedRoles', () => {
  beforeEach(() => {
    // map baseline clears level, selectedSiteName, and highlightedRoles
    useAppStore.getState().zoomToMap()
  })

  test('initializes to an empty set', () => {
    expect(useAppStore.getState().highlightedRoles.size).toBe(0)
  })

  test('toggleHighlightedRole adds a role not yet present', () => {
    useAppStore.getState().toggleHighlightedRole('leaf')
    expect([...useAppStore.getState().highlightedRoles]).toEqual(['leaf'])
  })

  test('toggleHighlightedRole removes a role already present', () => {
    useAppStore.getState().toggleHighlightedRole('leaf')
    useAppStore.getState().toggleHighlightedRole('leaf')
    expect(useAppStore.getState().highlightedRoles.size).toBe(0)
  })

  test('toggleHighlightedRole leaves other roles intact', () => {
    useAppStore.getState().toggleHighlightedRole('leaf')
    useAppStore.getState().toggleHighlightedRole('spine')
    useAppStore.getState().toggleHighlightedRole('leaf') // remove leaf only
    expect([...useAppStore.getState().highlightedRoles]).toEqual(['spine'])
  })

  test('toggleHighlightedRole replaces the Set instance (immutable update)', () => {
    const before = useAppStore.getState().highlightedRoles
    useAppStore.getState().toggleHighlightedRole('leaf')
    expect(useAppStore.getState().highlightedRoles).not.toBe(before)
  })

  test('clearHighlightedRoles empties the set', () => {
    useAppStore.getState().toggleHighlightedRole('leaf')
    useAppStore.getState().toggleHighlightedRole('spine')
    useAppStore.getState().clearHighlightedRoles()
    expect(useAppStore.getState().highlightedRoles.size).toBe(0)
  })

  test('zoomToMap resets the set to empty', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().toggleHighlightedRole('leaf')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().highlightedRoles.size).toBe(0)
  })

  test('zoomToSite to a different site resets the set', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().toggleHighlightedRole('leaf')
    useAppStore.getState().zoomToSite('lon1')
    expect(useAppStore.getState().highlightedRoles.size).toBe(0)
  })

  test('zoomToSite to the same site preserves the set (rack<->site bounce)', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().toggleHighlightedRole('leaf')
    useAppStore.getState().zoomToSite('ams1') // e.g. exitToSite returning from a rack
    expect([...useAppStore.getState().highlightedRoles]).toEqual(['leaf'])
  })
})

describe('backend', () => {
  beforeEach(() => {
    // restore the default backend + map baseline between tests
    useAppStore.getState().setBackend('netbox')
    useAppStore.getState().zoomToMap()
  })

  test('initializes to netbox', () => {
    expect(useAppStore.getState().backend).toBe('netbox')
  })

  test('setBackend switches the active backend', () => {
    useAppStore.getState().setBackend('infrahub')
    expect(useAppStore.getState().backend).toBe('infrahub')
  })

  test('switching backend resets navigation to the map (selection may not exist in the other backend)', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().zoomToRack('rack-1')
    useAppStore.getState().selectDevice('dev-1')
    useAppStore.getState().setBackend('infrahub')
    const s = useAppStore.getState()
    expect(s.level).toBe('map')
    expect(s.selectedSiteName).toBe(null)
    expect(s.selectedRackId).toBe(null)
    expect(s.selectedDeviceId).toBe(null)
  })

  test('setBackend to the same backend leaves the current view intact', () => {
    useAppStore.getState().setBackend('infrahub')
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setBackend('infrahub') // no change
    expect(useAppStore.getState().level).toBe('site')
    expect(useAppStore.getState().selectedSiteName).toBe('ams1')
  })
})

describe('pendingDeviceFocus', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  const target = { siteName: 'lon1', rackId: 'r5', deviceId: 'd42' }

  test('initializes to null', () => {
    expect(useAppStore.getState().pendingDeviceFocus).toBe(null)
  })

  test('focusDevice from the map navigates to the site and records the pending focus', () => {
    useAppStore.getState().focusDevice(target)
    const s = useAppStore.getState()
    expect(s.pendingDeviceFocus).toEqual(target)
    expect(s.level).toBe('site')
    expect(s.selectedSiteName).toBe('lon1')
  })

  test('focusDevice for the site already in view does not leave that view', () => {
    useAppStore.getState().zoomToSite('lon1')
    useAppStore.getState().zoomToRack('r1') // already inside lon1, in a rack
    useAppStore.getState().focusDevice(target)
    const s = useAppStore.getState()
    expect(s.pendingDeviceFocus).toEqual(target)
    expect(s.selectedSiteName).toBe('lon1')
    expect(s.level).toBe('rack') // not bounced back out to site level
  })

  test('clearPendingFocus clears it', () => {
    useAppStore.getState().focusDevice(target)
    useAppStore.getState().clearPendingFocus()
    expect(useAppStore.getState().pendingDeviceFocus).toBe(null)
  })

  test('zoomToMap clears a pending focus (manual navigation cancels it)', () => {
    useAppStore.getState().focusDevice(target)
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().pendingDeviceFocus).toBe(null)
  })

  test('zoomToRack clears a pending focus', () => {
    useAppStore.getState().focusDevice(target)
    useAppStore.getState().zoomToRack('r5')
    expect(useAppStore.getState().pendingDeviceFocus).toBe(null)
  })

  test('a manual zoomToSite to a different site clears a pending focus', () => {
    useAppStore.getState().focusDevice(target) // pending for lon1, now at lon1
    useAppStore.getState().zoomToSite('fra1')
    expect(useAppStore.getState().pendingDeviceFocus).toBe(null)
  })
})

describe('navSuppressed', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('initializes to false', () => {
    expect(useAppStore.getState().navSuppressed).toBe(false)
  })

  test('focusDevice suppresses the distance-driven nav machine', () => {
    useAppStore.getState().focusDevice({ siteName: 'AMS1', rackId: 'r1', deviceId: 'd1' })
    expect(useAppStore.getState().navSuppressed).toBe(true)
  })

  test('handleCameraSignals is a no-op while suppressed (no programmatic-fly bounce)', () => {
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().zoomToRack('r1') // level=rack, arms the rack exit
    useAppStore.getState().setNavSuppressed(true)
    // A far rack distance would normally fire exitToSite; suppressed it must not.
    useAppStore.getState().handleCameraSignals(30, 30, 'r1', 20)
    expect(useAppStore.getState().level).toBe('rack')
  })

  test('once resumed, the nav machine reacts again', () => {
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().zoomToRack('r1')
    useAppStore.getState().setNavSuppressed(true)
    useAppStore.getState().handleCameraSignals(30, 30, 'r1', 20) // ignored
    useAppStore.getState().setNavSuppressed(false)
    useAppStore.getState().handleCameraSignals(30, 30, 'r1', 20) // now exits
    expect(useAppStore.getState().level).toBe('site')
  })

  test('zoomToMap clears suppression', () => {
    useAppStore.getState().focusDevice({ siteName: 'AMS1', rackId: 'r1', deviceId: 'd1' })
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().navSuppressed).toBe(false)
  })

  test('a rack click cannot be undone by a stale camera signal (auto-suppress)', () => {
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().setNavSuppressed(false) // the site fly has settled
    useAppStore.getState().zoomToRack('r1') // user clicks a rack; exit arms on entry
    // A damping onChange lands before CameraRig starts the fly: the camera is
    // still at site distance, far beyond rackExitDistance — must NOT bounce back.
    useAppStore.getState().handleCameraSignals(20, 18, null, 30)
    expect(useAppStore.getState().level).toBe('rack')
    expect(useAppStore.getState().selectedRackId).toBe('r1')
  })

  test('entering a site suppresses signals but LOD distance still records', () => {
    useAppStore.getState().zoomToSite('AMS1')
    expect(useAppStore.getState().navSuppressed).toBe(true)
    useAppStore.getState().handleCameraSignals(15, null, null, 20)
    expect(useAppStore.getState().siteViewDistance).toBe(15)
  })
})

describe('powerVisible', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('initializes to false', () => {
    expect(useAppStore.getState().powerVisible).toBe(false)
  })

  test('togglePower flips the flag', () => {
    useAppStore.getState().togglePower()
    expect(useAppStore.getState().powerVisible).toBe(true)
    useAppStore.getState().togglePower()
    expect(useAppStore.getState().powerVisible).toBe(false)
  })

  test('persists across site<->rack navigation', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().togglePower()
    useAppStore.getState().zoomToRack('rack-1')
    expect(useAppStore.getState().powerVisible).toBe(true)
    useAppStore.getState().zoomToSite('ams1')
    expect(useAppStore.getState().powerVisible).toBe(true)
  })

  test('zoomToMap resets it to false', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().togglePower()
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().powerVisible).toBe(false)
  })
})

describe('selectedPowerSource', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('initializes to null', () => {
    expect(useAppStore.getState().selectedPowerSource).toBe(null)
  })

  test('setPowerSource records and clears the source', () => {
    useAppStore.getState().setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    expect(useAppStore.getState().selectedPowerSource).toEqual({ kind: 'panel', name: 'PANEL-A' })
    useAppStore.getState().setPowerSource(null)
    expect(useAppStore.getState().selectedPowerSource).toBe(null)
  })

  test('turning site power off clears any selected source while rack togglePower stays isolated', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().toggleSitePower() // on
    useAppStore.getState().setPowerSource({ kind: 'feed', name: 'FEED1' })
    // Rack power toggle is independent and must not disturb site selectedPowerSource or siteLens
    useAppStore.getState().togglePower()
    expect(useAppStore.getState().powerVisible).toBe(true)
    expect(useAppStore.getState().selectedPowerSource).toEqual({ kind: 'feed', name: 'FEED1' })
    useAppStore.getState().togglePower()
    expect(useAppStore.getState().powerVisible).toBe(false)
    expect(useAppStore.getState().selectedPowerSource).toEqual({ kind: 'feed', name: 'FEED1' })
    // Turning site power off clears selectedPowerSource without affecting rack powerVisible
    useAppStore.getState().togglePower()
    useAppStore.getState().toggleSitePower() // off
    expect(useAppStore.getState().selectedPowerSource).toBe(null)
    expect(useAppStore.getState().powerVisible).toBe(true)
  })

  test('zoomToMap resets it to null', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().selectedPowerSource).toBe(null)
  })
})

describe('colorMode', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('initializes to none (no box coloring)', () => {
    expect(useAppStore.getState().colorMode).toBe('none')
  })

  test('setColorMode selects a dimension', () => {
    useAppStore.getState().setColorMode('specs')
    expect(useAppStore.getState().colorMode).toBe('specs')
  })

  test('is single-select: setting a new dimension replaces the previous one', () => {
    useAppStore.getState().setColorMode('specs')
    useAppStore.getState().setColorMode('role')
    expect(useAppStore.getState().colorMode).toBe('role')
  })

  test('setColorMode("none") turns box coloring off', () => {
    useAppStore.getState().setColorMode('role')
    useAppStore.getState().setColorMode('none')
    expect(useAppStore.getState().colorMode).toBe('none')
  })

  test('persists across site<->rack navigation', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setColorMode('specs')
    useAppStore.getState().zoomToRack('rack-1')
    expect(useAppStore.getState().colorMode).toBe('specs')
  })

  test('zoomToMap resets it to none', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setColorMode('role')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().colorMode).toBe('none')
  })
})

describe('ipLabelsVisible', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('initializes to false', () => {
    expect(useAppStore.getState().ipLabelsVisible).toBe(false)
  })

  test('toggleIpLabels flips the flag', () => {
    useAppStore.getState().toggleIpLabels()
    expect(useAppStore.getState().ipLabelsVisible).toBe(true)
    useAppStore.getState().toggleIpLabels()
    expect(useAppStore.getState().ipLabelsVisible).toBe(false)
  })

  test('zoomToMap resets it to false', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().toggleIpLabels()
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().ipLabelsVisible).toBe(false)
  })
})

describe('cableColorMode', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('defaults to medium (color cables by physical medium)', () => {
    expect(useAppStore.getState().cableColorMode).toBe('medium')
  })

  test('setCableColorMode switches to speed and back', () => {
    useAppStore.getState().setCableColorMode('speed')
    expect(useAppStore.getState().cableColorMode).toBe('speed')
    useAppStore.getState().setCableColorMode('medium')
    expect(useAppStore.getState().cableColorMode).toBe('medium')
  })

  test('zoomToMap resets it to medium', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setCableColorMode('speed')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().cableColorMode).toBe('medium')
  })

  test('test_setCableColorMode_live_sets_live', () => {
    useAppStore.getState().setCableColorMode('live')
    expect(useAppStore.getState().cableColorMode).toBe('live')
  })
})

describe('hiddenStatuses', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('initializes to an empty set (nothing filtered out)', () => {
    expect(useAppStore.getState().hiddenStatuses.size).toBe(0)
  })

  test('toggleHiddenStatus hides a status, then shows it again', () => {
    useAppStore.getState().toggleHiddenStatus('offline')
    expect([...useAppStore.getState().hiddenStatuses]).toEqual(['offline'])
    useAppStore.getState().toggleHiddenStatus('offline')
    expect(useAppStore.getState().hiddenStatuses.size).toBe(0)
  })

  test('toggleHiddenStatus replaces the Set instance (immutable update)', () => {
    const before = useAppStore.getState().hiddenStatuses
    useAppStore.getState().toggleHiddenStatus('planned')
    expect(useAppStore.getState().hiddenStatuses).not.toBe(before)
  })

  test('zoomToMap clears the filter', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().toggleHiddenStatus('offline')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().hiddenStatuses.size).toBe(0)
  })
})

describe('specsHeatmapMetric', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('initializes to null (heatmap off)', () => {
    expect(useAppStore.getState().specsHeatmapMetric).toBe(null)
  })

  test('setSpecsMetric selects a metric and back to null', () => {
    useAppStore.getState().setSpecsMetric('ramGb')
    expect(useAppStore.getState().specsHeatmapMetric).toBe('ramGb')
    useAppStore.getState().setSpecsMetric(null)
    expect(useAppStore.getState().specsHeatmapMetric).toBe(null)
  })

  test('persists across site<->rack navigation', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setSpecsMetric('cpuCores')
    useAppStore.getState().zoomToRack('rack-1')
    expect(useAppStore.getState().specsHeatmapMetric).toBe('cpuCores')
  })

  test('zoomToMap resets it to null', () => {
    useAppStore.getState().zoomToSite('ams1')
    useAppStore.getState().setSpecsMetric('storageTb')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().specsHeatmapMetric).toBe(null)
  })
})

describe('viewMode', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
    useAppStore.getState().setViewMode('physical')
    useAppStore.getState().setBackend('netbox')
  })

  test('test_setViewMode_logical_survivesZoomToSiteAndMap', () => {
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().zoomToSite('site-a')
    expect(useAppStore.getState().viewMode).toBe('logical')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().viewMode).toBe('logical')
  })

  test('test_setViewMode_change_clearsSelectionAndSuppressesNav', () => {
    useAppStore.getState().zoomToSite('site-a')
    useAppStore.getState().selectDevice('device-1')
    useAppStore.getState().setTrace({ hops: [], cableIds: ['c1'], complete: true, panelCount: 0 })
    useAppStore.getState().setNavSuppressed(false)
    useAppStore.getState().setViewMode('logical')
    const s = useAppStore.getState()
    expect(s.selectedDeviceId).toBe(null)
    expect(s.activeTrace).toBe(null)
    expect(s.navSuppressed).toBe(true)
  })

  test('test_setBackend_logical_resetsToPhysical', () => {
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().setBackend('infrahub')
    expect(useAppStore.getState().viewMode).toBe('physical')
  })

  test('test_handleCameraSignals_logicalAtSite_levelUnchanged', () => {
    useAppStore.getState().zoomToSite('site-a')
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().setNavSuppressed(false)
    // A close rack distance would normally fire enterRack; in logical mode it must not.
    useAppStore.getState().handleCameraSignals(5, 1, 'rack-1', 20)
    expect(useAppStore.getState().level).toBe('site')
  })

  test('test_handleCameraSignals_logicalAtRack_exitsToSite', () => {
    // Device search lands in physical rack; exitToSite returns to logical site.
    useAppStore.getState().zoomToSite('site-a')
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().zoomToRack('rack-1')
    useAppStore.getState().setNavSuppressed(false)
    // Far rack distance triggers exitToSite
    useAppStore.getState().handleCameraSignals(30, 30, 'rack-1', 20)
    expect(useAppStore.getState().level).toBe('site')
  })

  test('test_handleMapSignals_logical_neverEntersSite', () => {
    useAppStore.getState().setViewMode('logical')
    // High zoom + site under center would normally fire enterSite; in logical mode it must not.
    useAppStore.getState().handleMapSignals(15, { name: 'site-a', lat: 52, lng: 4 })
    expect(useAppStore.getState().level).toBe('map')
  })
})

describe('hiddenLogical', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('test_toggleHiddenLogical_addsThenRemoves', () => {
    useAppStore.getState().toggleHiddenLogical('isis')
    expect([...useAppStore.getState().hiddenLogical]).toEqual(['isis'])
    useAppStore.getState().toggleHiddenLogical('isis')
    expect(useAppStore.getState().hiddenLogical.size).toBe(0)
  })
})

describe('handleMapSignals logical guard', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
    useAppStore.getState().setViewMode('physical')
  })

  test('test_handleMapSignals_physicalAfterLogicalAtDeepZoom_waitsForRearm', () => {
    // Start in logical mode at deep zoom (15) - this disarms enterSite
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().handleMapSignals(15, { name: 'AMS1', lat: 52, lng: 4 })
    expect(useAppStore.getState().level).toBe('map') // logical guard blocks

    // Switch to physical at that same deep zoom
    useAppStore.getState().setViewMode('physical')
    // Still at zoom 15 - the nav machine needs to rearm (drop to 13, then back to 14+)
    useAppStore.getState().handleMapSignals(15, { name: 'AMS1', lat: 52, lng: 4 })
    expect(useAppStore.getState().level).toBe('map') // not armed yet

    // Drop to 13 (below enter threshold) to rearm
    useAppStore.getState().handleMapSignals(13, { name: 'AMS1', lat: 52, lng: 4 })
    expect(useAppStore.getState().level).toBe('map')

    // Now zoom to 14 - enters site
    useAppStore.getState().handleMapSignals(14, { name: 'AMS1', lat: 52, lng: 4 })
    expect(useAppStore.getState().level).toBe('site')
    expect(useAppStore.getState().selectedSiteName).toBe('AMS1')
  })
})

describe('BGP external map overlay state', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
    if (useAppStore.getState().bgpVisible) useAppStore.getState().toggleBgpVisible()
    for (const cat of [...useAppStore.getState().hiddenBgpCategories]) {
      useAppStore.getState().toggleBgpCategories([cat])
    }
  })

  test('test_bgpVisible_defaults_to_false', () => {
    expect(useAppStore.getState().bgpVisible).toBe(false)
    expect(useAppStore.getState().hiddenBgpCategories.size).toBe(0)
    expect(useAppStore.getState().selectedBgpStubId).toBe(null)
  })

  test('test_toggleBgpVisible_flips_and_clears_selection_when_hidden', () => {
    useAppStore.getState().toggleBgpVisible()
    expect(useAppStore.getState().bgpVisible).toBe(true)
    useAppStore.getState().selectBgpStub('ams:transit:1299')
    expect(useAppStore.getState().selectedBgpStubId).toBe('ams:transit:1299')

    useAppStore.getState().toggleBgpVisible()
    expect(useAppStore.getState().bgpVisible).toBe(false)
    expect(useAppStore.getState().selectedBgpStubId).toBe(null)
  })

  test('test_toggleBgpCategories_toggles_single_and_grouped_categories_immutably', () => {
    const before = useAppStore.getState().hiddenBgpCategories
    useAppStore.getState().toggleBgpCategories(['ixp', 'pni'])
    expect(useAppStore.getState().hiddenBgpCategories).not.toBe(before)
    expect([...useAppStore.getState().hiddenBgpCategories].sort()).toEqual(['ixp', 'pni'])

    // Toggling again when all are hidden reveals both
    useAppStore.getState().toggleBgpCategories(['ixp', 'pni'])
    expect(useAppStore.getState().hiddenBgpCategories.size).toBe(0)

    // Partial state: if only one of the pair is hidden, toggling hides both
    useAppStore.getState().toggleBgpCategories(['ixp'])
    expect([...useAppStore.getState().hiddenBgpCategories]).toEqual(['ixp'])
    useAppStore.getState().toggleBgpCategories(['ixp', 'pni'])
    expect([...useAppStore.getState().hiddenBgpCategories].sort()).toEqual(['ixp', 'pni'])
  })

  test('test_navigation_clears_selectedBgpStubId_but_preserves_bgpVisible', () => {
    useAppStore.getState().toggleBgpVisible()
    useAppStore.getState().selectBgpStub('fra2:ixp:DE-CIX')
    useAppStore.getState().zoomToSite('fra2')
    expect(useAppStore.getState().selectedBgpStubId).toBe(null)
    expect(useAppStore.getState().bgpVisible).toBe(true)

    useAppStore.getState().zoomToMap()
    useAppStore.getState().selectBgpStub('tls:scrub:64400')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().selectedBgpStubId).toBe(null)
    expect(useAppStore.getState().bgpVisible).toBe(true)
  })

  test('test_selectLinkKey_mutuallyExcludesBgpStubAndClearsOnNavigation', () => {
    expect(useAppStore.getState().selectedLinkKey).toBe(null)

    useAppStore.getState().selectBgpStub('fra2:ixp:DE-CIX')
    useAppStore.getState().selectLinkKey('rom-core-1|tls-core-1')
    expect(useAppStore.getState().selectedLinkKey).toBe('rom-core-1|tls-core-1')
    expect(useAppStore.getState().selectedBgpStubId).toBe(null)

    useAppStore.getState().selectBgpStub('ams:transit:1299')
    expect(useAppStore.getState().selectedBgpStubId).toBe('ams:transit:1299')
    expect(useAppStore.getState().selectedLinkKey).toBe(null)

    useAppStore.getState().selectLinkKey('bud|mlt')
    useAppStore.getState().zoomToSite('bud')
    expect(useAppStore.getState().selectedLinkKey).toBe(null)

    useAppStore.getState().zoomToMap()
    useAppStore.getState().selectLinkKey('bud|mlt')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().selectedLinkKey).toBe(null)
  })
})

describe('enhanced 3D cabinet store state', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('test_zoomToRack_landsOnIsoCameraAndClearsHoveredCable', () => {
    useAppStore.getState().setHoveredCable('c1')
    useAppStore.getState().zoomToRack('r1')
    const s = useAppStore.getState()
    expect(s.rackView).toBe('iso')
    expect(s.hoveredCableId).toBe(null)
  })

  test('test_setRackView_acceptsAllFiveCabinetPresets', () => {
    for (const v of ['iso', 'front', 'rear', 'left', 'right'] as const) {
      useAppStore.getState().setRackView(v)
      expect(useAppStore.getState().rackView).toBe(v)
    }
  })

  test('test_cableColorUserSet_tracksExplicitOverrideAndResetsOnMap', () => {
    expect(useAppStore.getState().cableColorUserSet).toBe(false)
    useAppStore.getState().setCableColorMode('speed')
    expect(useAppStore.getState().cableColorUserSet).toBe(true)
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().cableColorUserSet).toBe(false)
  })

  test('test_rackPanelOpen_defaultsTrueAndToggles', () => {
    expect(useAppStore.getState().rackPanelOpen).toBe(true)
    useAppStore.getState().toggleRackPanel()
    expect(useAppStore.getState().rackPanelOpen).toBe(false)
    useAppStore.getState().toggleRackPanel()
    expect(useAppStore.getState().rackPanelOpen).toBe(true)
  })
})

describe('enhanced 3D physical site view store state', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
  })

  test('test_siteDefaults_dcAndInternalVisibleAndPanelOpenOnIsoAllLens', () => {
    const s = useAppStore.getState()
    expect(s.dcLinksVisible).toBe(true)
    expect(s.internalLinksVisible).toBe(true)
    expect(s.sitePanelOpen).toBe(true)
    expect(s.siteView).toBe('iso')
    expect(s.siteLens).toBe('all')
    expect(s.hoveredRackId).toBe(null)
    expect(s.hoveredSiteLinkKey).toBe(null)
    expect(s.selectedSiteInternalKey).toBe(null)
  })

  test('test_setSiteViewAndLens_updatesPresetsAndResetsOnSiteSwitchOrMap', () => {
    useAppStore.getState().zoomToSite('AMS1')
    for (const v of ['iso', 'top', 'front', 'side'] as const) {
      useAppStore.getState().setSiteView(v)
      expect(useAppStore.getState().siteView).toBe(v)
    }
    for (const l of ['all', 'dc', 'internal'] as const) {
      useAppStore.getState().setSiteLens(l)
      expect(useAppStore.getState().siteLens).toBe(l)
    }
    // Bouncing back to the same site preserves siteView & siteLens
    useAppStore.getState().zoomToRack('r1')
    useAppStore.getState().zoomToSite('AMS1')
    expect(useAppStore.getState().siteView).toBe('side')
    expect(useAppStore.getState().siteLens).toBe('internal')

    // Switching to another site resets both
    useAppStore.getState().zoomToSite('FRA1')
    expect(useAppStore.getState().siteView).toBe('iso')
    expect(useAppStore.getState().siteLens).toBe('all')
  })

  test('test_selectSiteInternalLink_mutuallyExcludesDcAndBgpAndClearsOnNav', () => {
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().selectLinkKey('dc:FRA1')
    useAppStore.getState().selectSiteInternalLink('int:R1|R2')
    expect(useAppStore.getState().selectedSiteInternalKey).toBe('int:R1|R2')
    expect(useAppStore.getState().selectedLinkKey).toBe(null)

    useAppStore.getState().selectLinkKey('dc:LHR1')
    expect(useAppStore.getState().selectedSiteInternalKey).toBe(null)

    useAppStore.getState().selectSiteInternalLink('int:R1|R2')
    useAppStore.getState().selectBgpStub('ams:transit:1299')
    expect(useAppStore.getState().selectedSiteInternalKey).toBe(null)

    useAppStore.getState().selectSiteInternalLink('int:R1|R2')
    useAppStore.getState().setHoveredRack('r1')
    useAppStore.getState().setHoveredSiteLink('dc:FRA1')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().selectedSiteInternalKey).toBe(null)
    expect(useAppStore.getState().hoveredRackId).toBe(null)
    expect(useAppStore.getState().hoveredSiteLinkKey).toBe(null)
  })

  test('test_toggleSitePanelAndInternalLinks_flipsBooleans', () => {
    useAppStore.getState().toggleSitePanel()
    useAppStore.getState().toggleInternalLinks()
    expect(useAppStore.getState().sitePanelOpen).toBe(false)
    expect(useAppStore.getState().internalLinksVisible).toBe(false)
    useAppStore.getState().toggleSitePanel()
    useAppStore.getState().toggleInternalLinks()
    expect(useAppStore.getState().sitePanelOpen).toBe(true)
    expect(useAppStore.getState().internalLinksVisible).toBe(true)
  })

  test('test_setViewMode_clearsSiteLinkBgpInternalAndHoverSelections', () => {
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().selectLinkKey('dc:FRA1')
    useAppStore.getState().setHoveredRack('r1')
    useAppStore.getState().setHoveredSiteLink('dc:FRA1')
    useAppStore.getState().setViewMode('logical')
    const s = useAppStore.getState()
    expect(s.selectedLinkKey).toBe(null)
    expect(s.selectedBgpStubId).toBe(null)
    expect(s.selectedSiteInternalKey).toBe(null)
    expect(s.hoveredRackId).toBe(null)
    expect(s.hoveredSiteLinkKey).toBe(null)
    useAppStore.getState().setViewMode('physical')
  })

  test('test_setViewMode_atMapLevel_preservesLinkBgpAndAlarmFocus', () => {
    useAppStore.getState().zoomToMap()
    useAppStore.getState().selectLinkKey('AMS1-core-01~FRA1-core-01#C1')
    useAppStore.getState().setFocusedAlarmId('link:AMS1-core-01~FRA1-core-01#C1')
    useAppStore.getState().setViewMode('logical')
    expect(useAppStore.getState().selectedLinkKey).toBe('AMS1-core-01~FRA1-core-01#C1')
    expect(useAppStore.getState().focusedAlarmId).toBe('link:AMS1-core-01~FRA1-core-01#C1')

    useAppStore.getState().selectBgpStub('tls:transit:3356')
    useAppStore.getState().setViewMode('physical')
    expect(useAppStore.getState().selectedBgpStubId).toBe('tls:transit:3356')
  })

  test('test_alarmsStoreActions_unhideLayersRevealBgpAndManageFocus', () => {
    useAppStore.getState().zoomToMap()
    // Ensure initial state
    expect(useAppStore.getState().alarmsPanelOpen).toBe(true)
    expect(useAppStore.getState().focusedAlarmId).toBe(null)

    useAppStore.getState().toggleAlarmsPanel()
    expect(useAppStore.getState().alarmsPanelOpen).toBe(false)
    useAppStore.getState().toggleAlarmsPanel()
    expect(useAppStore.getState().alarmsPanelOpen).toBe(true)

    // Hide physical, isis, ospf; unhide only physical + isis -> ospf stays hidden
    useAppStore.getState().toggleHiddenLogical('physical')
    useAppStore.getState().toggleHiddenLogical('isis')
    useAppStore.getState().toggleHiddenLogical('ospf')
    useAppStore.getState().unhideLogicalLayers(['physical', 'isis'])
    expect(useAppStore.getState().hiddenLogical.has('physical')).toBe(false)
    expect(useAppStore.getState().hiddenLogical.has('isis')).toBe(false)
    expect(useAppStore.getState().hiddenLogical.has('ospf')).toBe(true)
    useAppStore.getState().toggleHiddenLogical('ospf') // clean up

    // Hide transit + keep bgp off; revealBgpCategory turns bgp on and unhides transit
    useAppStore.getState().toggleBgpCategories(['transit'])
    expect(useAppStore.getState().bgpVisible).toBe(false)
    expect(useAppStore.getState().hiddenBgpCategories.has('transit')).toBe(true)
    useAppStore.getState().revealBgpCategory('transit')
    expect(useAppStore.getState().bgpVisible).toBe(true)
    expect(useAppStore.getState().hiddenBgpCategories.has('transit')).toBe(false)
    useAppStore.getState().toggleBgpVisible() // clean up

    // Focus alarm clears on zoomToSite and zoomToMap
    useAppStore.getState().setFocusedAlarmId('link:a~b')
    expect(useAppStore.getState().focusedAlarmId).toBe('link:a~b')
    useAppStore.getState().zoomToSite('AMS1')
    expect(useAppStore.getState().focusedAlarmId).toBe(null)

    useAppStore.getState().setFocusedAlarmId('bgp:tls:transit:3356')
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().focusedAlarmId).toBe(null)
  })

  test('test_toggleSiteThermal_togglesLensWithoutMutatingRackColorMode_isolatesRackView', () => {
    useAppStore.getState().zoomToSite('DC2')
    useAppStore.getState().toggleSiteThermal()
    expect(useAppStore.getState().siteLens).toBe('thermal')
    expect(useAppStore.getState().colorMode).toBe('none')

    // Drilling into a rack keeps Rack View colorMode untouched and clears focused zone
    useAppStore.getState().setFocusedThermalZoneId('hz:1')
    useAppStore.getState().zoomToRack('r1')
    expect(useAppStore.getState().colorMode).toBe('none')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)

    // Returning to same site preserves thermal lens; toggling off clears lens and focus
    useAppStore.getState().zoomToSite('DC2')
    expect(useAppStore.getState().siteLens).toBe('thermal')
    useAppStore.getState().setFocusedThermalZoneId('hz:1')
    useAppStore.getState().toggleSiteThermal()
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)
  })

  test('test_setSiteLens_leavingThermalClearsThermalColorModeAndFocus_resetsCleanly', () => {
    useAppStore.getState().zoomToSite('DC2')
    useAppStore.getState().setColorMode('thermal')
    useAppStore.getState().setSiteLens('thermal')
    useAppStore.getState().setFocusedThermalZoneId('hz:1')
    useAppStore.getState().setSiteLens('all')
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().colorMode).toBe('none')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)

    // Also turning off via toggleSiteThermal when activated only via colorMode='thermal'
    useAppStore.getState().setColorMode('thermal')
    useAppStore.getState().toggleSiteThermal()
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().colorMode).toBe('none')
  })

  test('test_thermalMetricAndScale_switchesClearFocusedZoneAndResetOnMapExit', () => {
    useAppStore.getState().zoomToSite('DC2')
    expect(useAppStore.getState().thermalMetric).toBe('ambient')
    expect(useAppStore.getState().thermalScale).toBe('ashrae')

    useAppStore.getState().setFocusedThermalZoneId('hz:1')
    useAppStore.getState().setThermalMetric('peak')
    expect(useAppStore.getState().thermalMetric).toBe('peak')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)

    useAppStore.getState().setFocusedThermalZoneId('hz:2')
    useAppStore.getState().setThermalScale('relative')
    expect(useAppStore.getState().thermalScale).toBe('relative')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)

    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().thermalMetric).toBe('ambient')
    expect(useAppStore.getState().thermalScale).toBe('ashrae')
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)
  })

  test('test_zoomToSite_differentSiteResetsThermalLensAndFocus', () => {
    useAppStore.getState().zoomToSite('DC2')
    useAppStore.getState().setSiteLens('thermal')
    useAppStore.getState().setFocusedThermalZoneId('hz:1')
    useAppStore.getState().zoomToSite('AMS1')
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)
  })

  test('test_setColorMode_pickingOtherModeExitsThermalLensAndFocus', () => {
    useAppStore.getState().zoomToSite('DC2')
    useAppStore.getState().setSiteLens('thermal')
    useAppStore.getState().setFocusedThermalZoneId('hz:1')
    useAppStore.getState().setColorMode('capacity')
    expect(useAppStore.getState().colorMode).toBe('capacity')
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)

    // Picking 'none' while in thermal lens also exits thermal lens cleanly
    useAppStore.getState().setSiteLens('thermal')
    useAppStore.getState().setColorMode('none')
    expect(useAppStore.getState().siteLens).toBe('all')
  })

  test('test_toggleSitePower_mutuallyExclusiveWithThermalAndResetsOnSiteSwitch', () => {
    useAppStore.getState().zoomToSite('dc1')
    useAppStore.getState().setSiteLens('thermal')
    useAppStore.getState().setColorMode('thermal')
    useAppStore.getState().setFocusedThermalZoneId('hz:1')

    useAppStore.getState().toggleSitePower()
    expect(useAppStore.getState().siteLens).toBe('power')
    expect(useAppStore.getState().colorMode).toBe('none')
    expect(useAppStore.getState().focusedThermalZoneId).toBe(null)

    useAppStore.getState().setPowerScale('relative')
    useAppStore.getState().setFocusedPowerRoom('hall_2')
    expect(useAppStore.getState().powerScale).toBe('relative')
    expect(useAppStore.getState().focusedPowerRoom).toBe('hall_2')

    // Returning to same site preserves siteLens='power'
    useAppStore.getState().zoomToRack('r1')
    expect(useAppStore.getState().focusedPowerRoom).toBe(null)
    useAppStore.getState().zoomToSite('dc1')
    expect(useAppStore.getState().siteLens).toBe('power')

    // Toggling off clears power lens and livePower colorMode
    useAppStore.getState().setColorMode('livePower')
    useAppStore.getState().toggleSitePower()
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().colorMode).toBe('none')

    // Toggling thermal on while in livePower clears livePower
    useAppStore.getState().setSiteLens('power')
    useAppStore.getState().setColorMode('livePower')
    useAppStore.getState().toggleSiteThermal()
    expect(useAppStore.getState().siteLens).toBe('thermal')
    expect(useAppStore.getState().colorMode).toBe('none')

    // Switching site resets power lens & room focus
    useAppStore.getState().setSiteLens('power')
    useAppStore.getState().setFocusedPowerRoom('hall_2')
    useAppStore.getState().zoomToSite('dc2')
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().focusedPowerRoom).toBe(null)

    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().powerScale).toBe('fixed')
  })

  test('test_sitePowerState_feedsToggleAndMutualFocusExclusion_cleanlyResets', () => {
    const s = useAppStore.getState()
    s.zoomToSite('dc1')
    expect(useAppStore.getState().sitePowerFeedsVisible).toBe(true)

    // Focus mutual exclusion: room vs panel source
    s.toggleSitePower()
    s.setFocusedPowerRoom('hall_2')
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    expect(useAppStore.getState().selectedPowerSource).toEqual({ kind: 'panel', name: 'PANEL-A' })
    expect(useAppStore.getState().focusedPowerRoom).toBe(null)

    s.setFocusedPowerRoom('hall_4')
    expect(useAppStore.getState().focusedPowerRoom).toBe('hall_4')
    expect(useAppStore.getState().selectedPowerSource).toBe(null)

    // Hiding 3D feeds clears active panel trace
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    s.toggleSitePowerFeeds()
    expect(useAppStore.getState().sitePowerFeedsVisible).toBe(false)
    expect(useAppStore.getState().selectedPowerSource).toBe(null)

    // Leaving site power via setSiteLens or setColorMode clears selectedPowerSource
    s.toggleSitePowerFeeds()
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    s.setSiteLens('dc')
    expect(useAppStore.getState().selectedPowerSource).toBe(null)

    s.setSiteLens('power')
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    s.setColorMode('role')
    expect(useAppStore.getState().selectedPowerSource).toBe(null)

    // Zooming to rack, switching to thermal, or switching sites clears source and resets feeds on site switch
    s.setSiteLens('power')
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    s.zoomToRack('r1')
    expect(useAppStore.getState().selectedPowerSource).toBe(null)

    s.zoomToSite('dc1')
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    s.toggleSiteThermal()
    expect(useAppStore.getState().selectedPowerSource).toBe(null)

    s.toggleSitePower()
    s.toggleSitePowerFeeds() // false
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    s.zoomToSite('dc2')
    expect(useAppStore.getState().selectedPowerSource).toBe(null)
    expect(useAppStore.getState().sitePowerFeedsVisible).toBe(true)

    s.toggleSitePowerFeeds() // false
    s.zoomToMap()
    expect(useAppStore.getState().sitePowerFeedsVisible).toBe(true)
  })

  test('test_toggleSitePower_explicitActiveFalseDuringGnmiLivePower_turnsPowerOn', () => {
    const s = useAppStore.getState()
    s.zoomToSite('showcase')
    s.setColorMode('livePower')
    s.toggleSitePower(false)
    expect(useAppStore.getState().siteLens).toBe('power')
    s.toggleSitePower(true)
    expect(useAppStore.getState().siteLens).toBe('all')
    expect(useAppStore.getState().colorMode).toBe('none')
  })

  test('test_setColorMode_exitingLivePowerWithAllLens_clearsPowerSourceAndRoomFocus', () => {
    const s = useAppStore.getState()
    s.zoomToSite('dc1')
    // Enter site Power via colorMode='livePower' while siteLens stays 'all'
    s.setColorMode('livePower')
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    expect(useAppStore.getState().selectedPowerSource).toEqual({ kind: 'panel', name: 'PANEL-A' })
    s.setColorMode('none')
    expect(useAppStore.getState().selectedPowerSource).toBe(null)

    s.setColorMode('livePower')
    s.setFocusedPowerRoom('hall_2')
    expect(useAppStore.getState().focusedPowerRoom).toBe('hall_2')
    s.setColorMode('capacity')
    expect(useAppStore.getState().focusedPowerRoom).toBe(null)

    // Turning site Power ON also clears any stale selectedPowerSource
    s.setPowerSource({ kind: 'panel', name: 'PANEL-A' })
    s.toggleSitePower(false)
    expect(useAppStore.getState().siteLens).toBe('power')
    expect(useAppStore.getState().selectedPowerSource).toBe(null)
  })
})

describe('fabricHighlight', () => {
  beforeEach(() => {
    useAppStore.getState().resetSession()
  })

  test('test_fabricHighlight_defaultsNullAndClearsOnNavigationOrLeavingLogicalView', () => {
    expect(useAppStore.getState().fabricHighlight).toBeNull()

    useAppStore.getState().zoomToSite('DC1')
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().setFabricHighlight({ kind: 'vrf', value: 'TENANT-PROD' })
    expect(useAppStore.getState().fabricHighlight).toEqual({ kind: 'vrf', value: 'TENANT-PROD' })

    // Re-zooming to the same site preserves fabricHighlight
    useAppStore.getState().zoomToSite('DC1')
    expect(useAppStore.getState().fabricHighlight).toEqual({ kind: 'vrf', value: 'TENANT-PROD' })

    // Switching to another site clears it
    useAppStore.getState().zoomToSite('AMS1')
    expect(useAppStore.getState().fabricHighlight).toBeNull()

    // Leaving logical view clears it
    useAppStore.getState().setFabricHighlight({ kind: 'faults' })
    useAppStore.getState().setViewMode('physical')
    expect(useAppStore.getState().fabricHighlight).toBeNull()

    // Entering a rack clears it
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().setFabricHighlight({ kind: 'vni', value: 10100 })
    useAppStore.getState().zoomToRack('r1')
    expect(useAppStore.getState().fabricHighlight).toBeNull()

    // Zooming to map clears it
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().setFabricHighlight({ kind: 'protocol', value: 'evpn' })
    useAppStore.getState().zoomToMap()
    expect(useAppStore.getState().fabricHighlight).toBeNull()

    // resetSession clears it
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().setFabricHighlight({ kind: 'esi', value: '00:11' })
    useAppStore.getState().resetSession()
    expect(useAppStore.getState().fabricHighlight).toBeNull()
  })
})

describe('fabric view state', () => {
  const dirty = () => {
    const s = useAppStore.getState()
    s.setFabricViewMode('matrix')
    s.setFabricPlane('bgp')
    s.toggleHideNonFabricRacks()
    s.toggleSwimlaneLayer('vxlan')
  }
  const expectDefaults = () => {
    const s = useAppStore.getState()
    expect(s.fabricViewMode).toBe('board')
    expect(s.fabricPlane).toBe('underlay')
    expect(s.hideNonFabricRacks).toBe(false)
    expect([...s.swimlaneLayers].sort()).toEqual(['borderBgp', 'evpnBgp', 'isis', 'ospf', 'vxlan'])
  }

  beforeEach(() => {
    useAppStore.getState().resetSession()
  })

  test('test_fabricViewState_persistsAcrossSiteHopsAndResetsOnMapOrPhysical', () => {
    expectDefaults()
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().zoomToSite('DC1')
    dirty()
    useAppStore.getState().zoomToSite('DC2')
    const s = useAppStore.getState()
    expect(s.fabricViewMode).toBe('matrix')
    expect(s.fabricPlane).toBe('bgp')
    expect(s.hideNonFabricRacks).toBe(true)
    expect(s.swimlaneLayers.has('vxlan')).toBe(false)
    expect(s.swimlaneLayers.size).toBe(4)

    useAppStore.getState().zoomToMap()
    expectDefaults()

    useAppStore.getState().setViewMode('logical')
    dirty()
    useAppStore.getState().setViewMode('physical')
    expectDefaults()

    dirty()
    useAppStore.getState().resetSession()
    expectDefaults()
  })
})

describe('multi-link selection', () => {
  beforeEach(() => {
    useAppStore.getState().setBackend('netbox')
    useAppStore.getState().zoomToMap()
  })

  const seed = () => {
    useAppStore.getState().zoomToMap()
    useAppStore.getState().setSelectedLinkKeys(['a', 'b'])
    expect(useAppStore.getState().selectedLinkKeys).toEqual(['a', 'b'])
  }
  const expectCleared = () => {
    expect(useAppStore.getState().selectedLinkKeys).toEqual([])
    expect(useAppStore.getState().selectedLinkKey).toBe(null)
  }

  test('test_setSelectedLinkKeys_several_primaryIsLast', () => {
    useAppStore.getState().setSelectedLinkKeys(['a', 'b'])
    expect(useAppStore.getState().selectedLinkKeys).toEqual(['a', 'b'])
    expect(useAppStore.getState().selectedLinkKey).toBe('b')
  })

  test('test_setSelectedLinkKeys_duplicates_dedupedInPickOrder', () => {
    useAppStore.getState().setSelectedLinkKeys(['a', 'b', 'a'])
    expect(useAppStore.getState().selectedLinkKeys).toEqual(['a', 'b'])
    expect(useAppStore.getState().selectedLinkKey).toBe('b')
  })

  test('test_selectLinkKey_afterMultiSelect_replacesList', () => {
    useAppStore.getState().setSelectedLinkKeys(['a', 'b'])
    useAppStore.getState().selectLinkKey('c')
    expect(useAppStore.getState().selectedLinkKeys).toEqual(['c'])
    expect(useAppStore.getState().selectedLinkKey).toBe('c')
  })

  test('test_selectLinkKey_null_clearsList', () => {
    useAppStore.getState().setSelectedLinkKeys(['a', 'b'])
    useAppStore.getState().selectLinkKey(null)
    expectCleared()
  })

  test('test_setSelectedLinkKeys_nonEmpty_clearsBgpAndSiteInternal', () => {
    useAppStore.getState().selectBgpStub('fra2:ixp:DE-CIX')
    useAppStore.getState().setFocusedAlarmId('link:x')
    useAppStore.getState().setSelectedLinkKeys(['a', 'b'])
    expect(useAppStore.getState().selectedBgpStubId).toBe(null)
    expect(useAppStore.getState().focusedAlarmId).toBe(null)
    useAppStore.getState().selectSiteInternalLink('int:r1|r2')
    useAppStore.getState().setSelectedLinkKeys(['a', 'b'])
    expect(useAppStore.getState().selectedSiteInternalKey).toBe(null)
  })

  test('test_selectBgpStubAndSiteInternal_null_keepMultiSelection', () => {
    useAppStore.getState().setSelectedLinkKeys(['a', 'b'])
    useAppStore.getState().selectBgpStub(null)
    useAppStore.getState().selectSiteInternalLink(null)
    expect(useAppStore.getState().selectedLinkKeys).toEqual(['a', 'b'])
    expect(useAppStore.getState().selectedLinkKey).toBe('b')
  })

  test('test_clearingActions_withMultiSelection_emptyList', () => {
    const actions: [string, () => void][] = [
      ['selectBgpStub', () => useAppStore.getState().selectBgpStub('x')],
      ['selectSiteInternalLink', () => useAppStore.getState().selectSiteInternalLink('k')],
      ['zoomToSite', () => useAppStore.getState().zoomToSite('AMS1')],
      ['zoomToRack', () => useAppStore.getState().zoomToRack('rack-1')],
      ['zoomToMap', () => useAppStore.getState().zoomToMap()],
      ['setBackend', () => useAppStore.getState().setBackend('infrahub')],
      ['resetSession', () => useAppStore.getState().resetSession()],
    ]
    for (const [name, run] of actions) {
      seed()
      run()
      expect({ name, keys: useAppStore.getState().selectedLinkKeys }).toEqual({ name, keys: [] })
      expectCleared()
    }
    // setViewMode away from the map clears; at map level it keeps the selection
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.setState({ selectedLinkKeys: ['a', 'b'], selectedLinkKey: 'b' })
    useAppStore.getState().setViewMode('logical')
    expectCleared()
    useAppStore.getState().setViewMode('physical')
    seed()
    useAppStore.getState().setViewMode('logical')
    expect(useAppStore.getState().selectedLinkKeys).toEqual(['a', 'b'])
    useAppStore.getState().setViewMode('physical')
  })
})

describe('map link mode', () => {
  const store: Record<string, string> = {}
  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k]
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k in store ? store[k]! : null),
      setItem: (k: string, v: string) => {
        store[k] = v
      },
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    useAppStore.setState({ liveHidden: false, metricShown: false, reliabilityShown: false, reliabilityWindow: '30d' })
  })

  test('test_setLinkMode_switchingModes_neverLeavesTwoOn', () => {
    for (const m of ['metric', 'reliability', 'metric'] as const) {
      useAppStore.getState().setLinkMode(m)
      const s = useAppStore.getState()
      expect(s.metricShown && s.reliabilityShown).toBe(false)
      expect(s.metricShown).toBe(m === 'metric')
      expect(s.reliabilityShown).toBe(m === 'reliability')
    }
  })

  test('test_useAppStore_savedLinkMode_startsInPhysicalWithTraffic', async () => {
    store['net3d-link-mode'] = 'reliability'
    store['net3d-reliability-window'] = '7d'
    vi.resetModules()
    const { useAppStore: reloaded } = await import('./useAppStore')
    const s = reloaded.getState()
    expect(s.viewMode).toBe('physical')
    expect(linkModeOf(s)).toBe('traffic')
    expect(s.reliabilityWindow).toBe('7d')
  })

  test('test_setLinkMode_eachMode_setsFlagsWithoutSaving', () => {
    for (const m of LINK_MODES) {
      useAppStore.getState().setLinkMode(m)
      const s = useAppStore.getState()
      expect({ liveHidden: s.liveHidden, metricShown: s.metricShown, reliabilityShown: s.reliabilityShown }).toEqual(
        linkModeFlags(m),
      )
      expect(linkModeOf(s)).toBe(m)
      expect(store['net3d-link-mode']).toBeUndefined()
    }
  })

  test('test_setReliabilityWindow_saves', () => {
    useAppStore.getState().setReliabilityWindow('7d')
    expect(useAppStore.getState().reliabilityWindow).toBe('7d')
    expect(loadReliabilityWindow()).toBe('7d')
  })

  test('test_resetSession_afterLinkModeAndWindow_restoresDefaults', () => {
    useAppStore.getState().setViewMode('logical')
    useAppStore.getState().setLinkMode('reliability')
    useAppStore.getState().setReliabilityWindow('7d')
    useAppStore.getState().zoomToSite('AMS1')
    useAppStore.getState().zoomToMap()
    expect(linkModeOf(useAppStore.getState())).toBe('reliability')
    useAppStore.getState().resetSession()
    const s = useAppStore.getState()
    expect(s.viewMode).toBe('physical')
    expect({ liveHidden: s.liveHidden, metricShown: s.metricShown, reliabilityShown: s.reliabilityShown }).toEqual({
      liveHidden: false,
      metricShown: false,
      reliabilityShown: false,
    })
    expect(s.reliabilityWindow).toBe('30d')
  })

  test('test_bgpExternalPanelOpen_defaultsTrue_togglesAndResetsOnSessionReset', () => {
    useAppStore.getState().resetSession()
    expect(useAppStore.getState().bgpExternalPanelOpen).toBe(true)
    useAppStore.getState().toggleBgpExternalPanel()
    expect(useAppStore.getState().bgpExternalPanelOpen).toBe(false)
    useAppStore.getState().toggleBgpExternalPanel()
    expect(useAppStore.getState().bgpExternalPanelOpen).toBe(true)
    useAppStore.getState().toggleBgpExternalPanel()
    expect(useAppStore.getState().bgpExternalPanelOpen).toBe(false)
    useAppStore.getState().resetSession()
    expect(useAppStore.getState().bgpExternalPanelOpen).toBe(true)
  })

  test('test_revealBgpCategoryAndSelectBgpStub_hiddenCategory_unhidesCategoryAndSelectsStub', () => {
    useAppStore.getState().resetSession()
    useAppStore.getState().toggleBgpCategories(['ixp'])
    expect(useAppStore.getState().hiddenBgpCategories.has('ixp')).toBe(true)
    useAppStore.getState().revealBgpCategory('ixp')
    useAppStore.getState().selectBgpStub('fra2:ixp:DE-CIX')
    const s = useAppStore.getState()
    expect(s.hiddenBgpCategories.has('ixp')).toBe(false)
    expect(s.bgpVisible).toBe(true)
    expect(s.selectedBgpStubId).toBe('fra2:ixp:DE-CIX')
  })
})

describe('applyNavRoute', () => {
  beforeEach(() => {
    useAppStore.getState().zoomToMap()
    useAppStore.getState().setViewMode('physical')
  })

  test('test_applyNavRoute_rackWithDevice_restoresStateAndArmsExitGuards', () => {
    useAppStore.getState().applyNavRoute({
      level: 'rack',
      viewMode: 'physical',
      selectedSiteName: 'ams',
      selectedRackId: '0501',
      selectedDeviceId: 'd-1',
    })
    const rackState = useAppStore.getState()
    expect(rackState.level).toBe('rack')
    expect(rackState.viewMode).toBe('physical')
    expect(rackState.selectedSiteName).toBe('ams')
    expect(rackState.selectedRackId).toBe('0501')
    expect(rackState.selectedDeviceId).toBe('d-1')
    expect(rackState.navSuppressed).toBe(true)
    // Once unsuppressed, exitRack is armed so zooming far out returns to site level
    useAppStore.getState().setNavSuppressed(false)
    useAppStore.getState().handleCameraSignals(30, 30, '0501', 20)
    expect(useAppStore.getState().level).toBe('site')

    // Apply logical site route
    useAppStore.getState().applyNavRoute({
      level: 'site',
      viewMode: 'logical',
      selectedSiteName: 'bud',
      selectedRackId: null,
      selectedDeviceId: 'd-3',
    })
    const siteState = useAppStore.getState()
    expect(siteState.level).toBe('site')
    expect(siteState.viewMode).toBe('logical')
    expect(siteState.selectedSiteName).toBe('bud')
    expect(siteState.selectedRackId).toBe(null)
    expect(siteState.selectedDeviceId).toBe('d-3')
    expect(siteState.navSuppressed).toBe(true)

    // Apply map route clears navSuppressed and selections
    useAppStore.getState().applyNavRoute({
      level: 'map',
      viewMode: 'physical',
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
    })
    const mapState = useAppStore.getState()
    expect(mapState.level).toBe('map')
    expect(mapState.selectedSiteName).toBe(null)
    expect(mapState.selectedRackId).toBe(null)
    expect(mapState.selectedDeviceId).toBe(null)
    expect(mapState.navSuppressed).toBe(false)
  })

  test('test_zoomToRack_clearsPreviousSelectedDeviceId', () => {
    useAppStore.getState().zoomToSite('ams')
    useAppStore.getState().zoomToRack('r-0501')
    useAppStore.getState().selectDevice('d-1')
    expect(useAppStore.getState().selectedDeviceId).toBe('d-1')

    useAppStore.getState().zoomToRack('r-0601')
    expect(useAppStore.getState().selectedRackId).toBe('r-0601')
    expect(useAppStore.getState().selectedDeviceId).toBeNull()
  })

  test('test_resolveInitialSitesMenuOpen_mobileViewport_startsClosedWithoutWritingStorage', async () => {
    const mod = await import('./useAppStore')
    const setItem = vi.fn()
    const prevWindow = globalThis.window
    const prevStorage = globalThis.localStorage
    Object.defineProperty(globalThis, 'window', {
      value: { innerWidth: 390 },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: () => 'true', setItem, removeItem: vi.fn() },
      configurable: true,
      writable: true,
    })
    try {
      expect(mod.resolveInitialSitesMenuOpen()).toBe(false)
      expect(setItem).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true })
      Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true })
    }
  })

  function withViewportAndStorage(
    width: number,
    stored: string | null,
    run: (setItem: ReturnType<typeof vi.fn>) => void,
  ): void {
    const setItem = vi.fn()
    const prevWindow = globalThis.window
    const prevStorage = globalThis.localStorage
    Object.defineProperty(globalThis, 'window', {
      value: { innerWidth: width },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: () => stored, setItem, removeItem: vi.fn() },
      configurable: true,
      writable: true,
    })
    try {
      run(setItem)
    } finally {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true })
      Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true })
    }
  }

  test('test_resolveInitialSitesMenuOpen_compactViewportNoSavedChoice_startsClosed', async () => {
    const mod = await import('./useAppStore')
    withViewportAndStorage(1024, null, () => {
      expect(mod.resolveInitialSitesMenuOpen()).toBe(false)
    })
  })

  test('test_resolveInitialSitesMenuOpen_compactViewportWithSavedChoice_keepsTheChoice', async () => {
    const mod = await import('./useAppStore')
    withViewportAndStorage(1024, 'true', () => {
      expect(mod.resolveInitialSitesMenuOpen()).toBe(true)
    })
    withViewportAndStorage(1024, 'false', () => {
      expect(mod.resolveInitialSitesMenuOpen()).toBe(false)
    })
  })

  test('test_resolveInitialSitesMenuOpen_wideViewportNoSavedChoice_startsOpen', async () => {
    const mod = await import('./useAppStore')
    withViewportAndStorage(1440, null, () => {
      expect(mod.resolveInitialSitesMenuOpen()).toBe(true)
    })
  })

  test('test_resolveInitialSitesMenuOpen_compactViewport_doesNotWriteStorage', async () => {
    const mod = await import('./useAppStore')
    withViewportAndStorage(1024, null, (setItem) => {
      mod.resolveInitialSitesMenuOpen()
      expect(setItem).not.toHaveBeenCalled()
    })
  })

  test('test_resolveInitialAlarmsPanelOpen_compactViewport_startsClosed', async () => {
    const mod = await import('./useAppStore')
    withViewportAndStorage(1024, null, () => {
      expect(mod.resolveInitialAlarmsPanelOpen()).toBe(false)
    })
  })

  test('test_resolveInitialAlarmsPanelOpen_wideViewport_startsOpen', async () => {
    const mod = await import('./useAppStore')
    withViewportAndStorage(1280, null, () => {
      expect(mod.resolveInitialAlarmsPanelOpen()).toBe(true)
    })
  })
})
