import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import {
  COMPACT_BREAKPOINT,
  MOBILE_BREAKPOINT,
  MOBILE_HEADER_CLEARANCE,
  MOBILE_TOP_BAR_HEIGHT,
  canLocateReliabilityLink,
  initialPanelOpenOnViewport,
  isCompactViewport,
  isMobileBgpExternalAvailable,
  isMobileViewport,
  mapHitSizes,
  mobileDiagramInsets,
  resolveMobileOverlay,
  shouldAutoExitEditOnMobile,
  shouldPauseLinkReliability,
} from './mobileLayout'
import { readIsMobile, subscribeIsMobile, useIsMobile } from '../hooks/useIsMobile'

describe('mobileLayout', () => {
  test('test_isMobileViewport_boundaryWidths_returnsTrueBelow768Only', () => {
    expect(isMobileViewport(320)).toBe(true)
    expect(isMobileViewport(MOBILE_BREAKPOINT - 1)).toBe(true)
    expect(isMobileViewport(MOBILE_BREAKPOINT)).toBe(false)
    expect(isMobileViewport(1440)).toBe(false)
  })

  test('test_isCompactViewport_boundaryWidths_trueBelow1280Only', () => {
    expect(isCompactViewport(1024)).toBe(true)
    expect(isCompactViewport(COMPACT_BREAKPOINT - 1)).toBe(true)
    expect(isCompactViewport(COMPACT_BREAKPOINT)).toBe(false)
  })

  test('test_initialPanelOpenOnViewport_mobileViewport_startsClosed', () => {
    expect(initialPanelOpenOnViewport(true, true)).toBe(false)
    expect(initialPanelOpenOnViewport(true, false)).toBe(true)
    expect(initialPanelOpenOnViewport(false, false)).toBe(false)
  })

  test('test_resolveMobileOverlay_precedenceAndMutualExclusion_returnsSingleWinner', () => {
    expect(
      resolveMobileOverlay({
        sitesOpen: true,
        searchOpen: false,
        detailOpen: true,
        helpOpen: false,
        legendOpen: false,
        layersOpen: false,
        dockOpen: 'alarms',
      }),
    ).toBe('sites')
    expect(
      resolveMobileOverlay({
        sitesOpen: false,
        searchOpen: true,
        detailOpen: true,
        helpOpen: false,
        legendOpen: false,
        layersOpen: false,
        dockOpen: 'alarms',
      }),
    ).toBe('search')
    expect(
      resolveMobileOverlay({
        sitesOpen: false,
        searchOpen: false,
        detailOpen: true,
        helpOpen: false,
        legendOpen: false,
        layersOpen: false,
        dockOpen: 'alarms',
      }),
    ).toBe('detail')
    expect(
      resolveMobileOverlay({
        sitesOpen: false,
        searchOpen: false,
        detailOpen: false,
        helpOpen: true,
        legendOpen: true,
        layersOpen: true,
        dockOpen: 'site-overview',
      }),
    ).toBe('help')
    expect(
      resolveMobileOverlay({
        sitesOpen: false,
        searchOpen: false,
        detailOpen: false,
        helpOpen: false,
        legendOpen: true,
        layersOpen: true,
        dockOpen: 'site-overview',
      }),
    ).toBe('legend')
    expect(
      resolveMobileOverlay({
        sitesOpen: false,
        searchOpen: false,
        detailOpen: false,
        helpOpen: false,
        legendOpen: false,
        layersOpen: true,
        dockOpen: 'site-overview',
      }),
    ).toBe('layers')
    expect(
      resolveMobileOverlay({
        sitesOpen: false,
        searchOpen: false,
        detailOpen: false,
        helpOpen: false,
        legendOpen: false,
        layersOpen: false,
        dockOpen: 'bgp-external',
      }),
    ).toBe('bgp-external')
    expect(
      resolveMobileOverlay({
        sitesOpen: false,
        searchOpen: false,
        detailOpen: false,
        helpOpen: false,
        legendOpen: false,
        layersOpen: false,
        dockOpen: 'none',
      }),
    ).toBe('none')
  })

  test('test_shouldAutoExitEditOnMobile_dirtyEdits_neverDiscardsDraft', () => {
    expect(shouldAutoExitEditOnMobile(true, false, true)).toBe(true)
    expect(shouldAutoExitEditOnMobile(true, true, true)).toBe(false)
    expect(shouldAutoExitEditOnMobile(true, false, false)).toBe(false)
    expect(shouldAutoExitEditOnMobile(false, false, true)).toBe(false)
  })

  test('test_mobileDiagramInsets_withAndWithoutStrip_leavesFullWidth', () => {
    expect(mobileDiagramInsets(true)).toEqual({ top: MOBILE_HEADER_CLEARANCE, right: 8, bottom: 16, left: 8 })
    expect(mobileDiagramInsets(false)).toEqual({ top: MOBILE_TOP_BAR_HEIGHT + 4, right: 8, bottom: 16, left: 8 })
    expect(mobileDiagramInsets(false).top).toBeLessThan(MOBILE_HEADER_CLEARANCE)
  })

  test('test_readIsMobile_matchMediaAndInnerWidthFallback_matchesBreakpoint', () => {
    const mqWin = { innerWidth: 1200, matchMedia: vi.fn(() => ({ matches: true } as MediaQueryList)) }
    expect(readIsMobile(mqWin)).toBe(true)
    expect(readIsMobile({ innerWidth: 390, matchMedia: undefined as never })).toBe(true)
    expect(readIsMobile({ innerWidth: 1024, matchMedia: undefined as never })).toBe(false)
    expect(readIsMobile(undefined)).toBe(false)
  })

  test('test_subscribeIsMobile_and_useIsMobile_tracksMediaQueryChanges', () => {
    let listener: ((ev: { matches: boolean }) => void) | undefined
    const addEventListener = vi.fn((_type: 'change', fn: (ev: { matches: boolean }) => void) => {
      listener = fn
    })
    const removeEventListener = vi.fn()
    const win = {
      innerWidth: 390,
      matchMedia: vi.fn(() => ({ matches: true, addEventListener, removeEventListener })),
    }
    const changes: boolean[] = []
    const unsub = subscribeIsMobile((v) => changes.push(v), win)
    expect(changes).toEqual([true])
    listener?.({ matches: false })
    expect(changes).toEqual([true, false])
    unsub()
    expect(removeEventListener).toHaveBeenCalledTimes(1)

    // Without matchMedia returns noop cleanup
    const noopUnsub = subscribeIsMobile(() => {}, undefined)
    expect(typeof noopUnsub).toBe('function')
    noopUnsub()

    // Hook renders cleanly in SSR (no window) and with stubbed window
    const Probe = () => createElement('span', null, String(useIsMobile()))
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>false</span>')

    const prevWindow = globalThis.window
    Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true })
    try {
      expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>true</span>')
    } finally {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true })
    }
  })

  test('test_statusPageMobileHelpers_siteAndRackReliabilityPollingAndLocate', () => {
    // Reliability polling stays active when StatusPage is opened on the Reliability tab from inside a site/rack
    expect(shouldPauseLinkReliability({ inScene: true, downDashboardOpen: false, statusOpen: true, statusTab: 'reliability' })).toBe(false)
    expect(shouldPauseLinkReliability({ inScene: true, downDashboardOpen: false, statusOpen: true, statusTab: 'live' })).toBe(true)
    expect(shouldPauseLinkReliability({ inScene: true, downDashboardOpen: false, statusOpen: false, statusTab: 'live' })).toBe(true)
    expect(shouldPauseLinkReliability({ inScene: false, downDashboardOpen: true, statusOpen: false, statusTab: 'reliability' })).toBe(true)
    expect(shouldPauseLinkReliability({ inScene: false, downDashboardOpen: false, statusOpen: false, statusTab: 'live' })).toBe(false)

    expect(canLocateReliabilityLink('map')).toBe(true)
    expect(canLocateReliabilityLink('site')).toBe(false)
    expect(canLocateReliabilityLink('rack')).toBe(false)
  })

  test('test_isMobileBgpExternalAvailable_requiresTelemetryBgpAndStubs', () => {
    expect(isMobileBgpExternalAvailable(true, true, 2)).toBe(true)
    expect(isMobileBgpExternalAvailable(false, true, 2)).toBe(false)
    expect(isMobileBgpExternalAvailable(true, false, 2)).toBe(false)
    expect(isMobileBgpExternalAvailable(true, true, 0)).toBe(false)
  })

  test('test_mapHitSizes_singleSourceOfTruth_enlargesOnMobileOnly', () => {
    expect(mapHitSizes(true)).toEqual({ markerHitRadius: 22, lineHitWeight: 26 })
    expect(mapHitSizes(false)).toEqual({ markerHitRadius: 16, lineHitWeight: 14 })
  })
})
