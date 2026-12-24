import { describe, expect, test } from 'vitest'
import { currentNavUrl, parseNavRoute, resolveHistorySyncAction, serializeNavRoute } from './urlSync'

describe('urlSync', () => {
  test('test_serializeNavRoute_allViewLevels_producesCanonicalUrls', () => {
    expect(
      serializeNavRoute({ level: 'map', viewMode: 'physical', selectedSiteName: null, selectedRackId: null, selectedDeviceId: null }),
    ).toBe('/')
    expect(
      serializeNavRoute({ level: 'map', viewMode: 'logical', selectedSiteName: null, selectedRackId: null, selectedDeviceId: null }),
    ).toBe('/?mode=logical')
    expect(
      serializeNavRoute({ level: 'site', viewMode: 'physical', selectedSiteName: 'ams', selectedRackId: null, selectedDeviceId: null }),
    ).toBe('/site/ams')
    expect(
      serializeNavRoute({ level: 'site', viewMode: 'logical', selectedSiteName: 'bud', selectedRackId: null, selectedDeviceId: 'd-3' }),
    ).toBe('/site/bud?mode=logical&device=d-3')
    expect(
      serializeNavRoute({ level: 'rack', viewMode: 'physical', selectedSiteName: 'ams', selectedRackId: '0501', selectedDeviceId: 'd-1' }),
    ).toBe('/site/ams/rack/0501?device=d-1')
    // Rack view ignores logical mode and encodes special chars; incomplete site/rack falls back safely
    expect(
      serializeNavRoute({ level: 'rack', viewMode: 'logical', selectedSiteName: 'AMS 1', selectedRackId: 'R/1', selectedDeviceId: null }),
    ).toBe('/site/AMS%201/rack/R%2F1')
    expect(
      serializeNavRoute({ level: 'site', viewMode: 'physical', selectedSiteName: null, selectedRackId: null, selectedDeviceId: 'd-1' }),
    ).toBe('/')
  })

  test('test_parseNavRoute_validEncodedAndMalformedInputs_handlesSafely', () => {
    expect(parseNavRoute('/site/AMS%201/rack/R%2F1', '?device=dev%201')).toEqual({
      level: 'rack',
      viewMode: 'physical',
      selectedSiteName: 'AMS 1',
      selectedRackId: 'R/1',
      selectedDeviceId: 'dev 1',
    })
    expect(parseNavRoute('/site/%E0%A4%A', '?mode=bogus')).toEqual({
      level: 'map',
      viewMode: 'physical',
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
    })
    expect(parseNavRoute('/site/ams/rack/%E0%A4%A', '')).toEqual({
      level: 'map',
      viewMode: 'physical',
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
    })
    expect(parseNavRoute('/', '?device=orphan')).toEqual({
      level: 'map',
      viewMode: 'physical',
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
    })
    expect(parseNavRoute('/', '?mode=logical')).toEqual({
      level: 'map',
      viewMode: 'logical',
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
    })
    expect(parseNavRoute('/site/bud', '?mode=logical&device=d-3')).toEqual({
      level: 'site',
      viewMode: 'logical',
      selectedSiteName: 'bud',
      selectedRackId: null,
      selectedDeviceId: 'd-3',
    })
    expect(parseNavRoute('/site/ams/rack/0501', '?mode=logical')).toEqual({
      level: 'rack',
      viewMode: 'physical',
      selectedSiteName: 'ams',
      selectedRackId: '0501',
      selectedDeviceId: null,
    })
    expect(parseNavRoute('/unknown/path', '?device=1')).toEqual({
      level: 'map',
      viewMode: 'physical',
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
    })
  })

  test('test_currentNavUrl_joinsPathnameAndSearch', () => {
    expect(currentNavUrl({ pathname: '/site/ams', search: '?mode=logical' })).toBe('/site/ams?mode=logical')
    expect(currentNavUrl({ pathname: '', search: '' })).toBe('/')
  })

  test('test_resolveHistorySyncAction_pendingFocusAndPopstate_neverPushDuplicate', () => {
    expect(
      resolveHistorySyncAction({ currentUrl: '/', nextUrl: '/site/ams', pendingDeviceFocus: true, isPopstate: false }),
    ).toBe('none')
    expect(
      resolveHistorySyncAction({ currentUrl: '/site/ams', nextUrl: '/site/ams', pendingDeviceFocus: false, isPopstate: false }),
    ).toBe('none')
    expect(
      resolveHistorySyncAction({ currentUrl: '/site/ams', nextUrl: '/site/ams/rack/r1', pendingDeviceFocus: false, isPopstate: true }),
    ).toBe('none')
    expect(
      resolveHistorySyncAction({ currentUrl: '/site/ams', nextUrl: '/site/ams/rack/r1', pendingDeviceFocus: false, isPopstate: false }),
    ).toBe('push')
  })

  test('test_parseAndSerializeNavRoute_physicalSiteDropsOrphanDeviceParam', () => {
    expect(parseNavRoute('/site/ams', '?device=d-1')).toEqual({
      level: 'site',
      viewMode: 'physical',
      selectedSiteName: 'ams',
      selectedRackId: null,
      selectedDeviceId: null,
    })
    expect(
      serializeNavRoute({
        level: 'site',
        viewMode: 'physical',
        selectedSiteName: 'ams',
        selectedRackId: null,
        selectedDeviceId: 'd-1',
      }),
    ).toBe('/site/ams')
  })
})
