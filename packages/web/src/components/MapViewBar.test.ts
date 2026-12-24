import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { detailPanelStyle } from './detailChrome'
import {
  MapViewBar,
  MapLayersMenu,
  mapViewBarZIndex,
  resolveLayersMenuAlign,
  resolveMapViewBarRightOffset,
} from './MapViewBar'

function barProps(overrides: Partial<ComponentProps<typeof MapViewBar>> = {}): ComponentProps<typeof MapViewBar> {
  return {
    leftOffset: 46,
    topOffset: 0,
    viewSwitch: true,
    viewMode: 'physical',
    onSwitchView: vi.fn(),
    onViewHover: vi.fn(),
    telemetry: true,
    linkMode: 'traffic',
    onLinkMode: vi.fn(),
    reliabilityWindow: '7d',
    onReliabilityWindow: vi.fn(),
    layers: ['physical', 'isis'],
    hidden: new Set(),
    onToggleLayer: vi.fn(),
    hasBgp: false,
    bgpVisible: false,
    onToggleBgp: vi.fn(),
    hiddenBgpCategories: new Set(),
    onToggleBgpCategories: vi.fn(),
    scrubActiveCount: 0,
    isError: false,
    ...overrides,
  }
}
const bar = (o: Partial<ComponentProps<typeof MapViewBar>> = {}) =>
  renderToStaticMarkup(createElement(MapViewBar, barProps(o)))
const menu = (o: Partial<ComponentProps<typeof MapLayersMenu>> = {}) => {
  const { layers, hidden, onToggleLayer, hasBgp, bgpVisible, onToggleBgp, hiddenBgpCategories, onToggleBgpCategories, scrubActiveCount, isError } = barProps()
  return renderToStaticMarkup(
    createElement(MapLayersMenu, { layers, hidden, onToggleLayer, hasBgp, bgpVisible, onToggleBgp, hiddenBgpCategories, onToggleBgpCategories, scrubActiveCount, isError, ...o }),
  )
}
const pressed = (html: string, label: string) =>
  new RegExp(`aria-pressed="(true|false)"[^>]*>${label}<`).exec(html)?.[1]

test('test_MapViewBar_linkSegments_markOnlyTheActiveModePressed', () => {
  const html = bar({ linkMode: 'metric' })
  expect(pressed(html, 'IS-IS metric')).toBe('true')
  for (const l of ['Traffic', 'Reliability', 'Plain']) expect(pressed(html, l)).toBe('false')
})

test('test_MapViewBar_reliabilityWindow_onlyWhenReliability', () => {
  const on = bar({ linkMode: 'reliability' })
  for (const w of ['24h', '7d', '30d']) expect(on).toContain(`>${w}<`)
  const off = bar({ linkMode: 'traffic' })
  for (const w of ['24h', '7d', '30d']) expect(off).not.toContain(`>${w}<`)
})

test('test_MapViewBar_noTelemetry_hidesLinksAndLayers', () => {
  const html = bar({ telemetry: false })
  expect(html).not.toContain('Links:')
  expect(html).not.toContain('Layers')
  expect(html).toContain('Physical')
})

test('test_MapViewBar_nothingAvailable_rendersNothing', () => {
  expect(bar({ viewSwitch: false, telemetry: false })).toBe('')
})

test('test_MapViewBar_layersButton_countsHiddenFamilies', () => {
  const two = bar({ layers: ['physical', 'isis', 'ospf'], hidden: new Set(['isis', 'ospf']) })
  expect(two).toContain('Layers (2 hidden)')
  const none = bar({ layers: ['physical', 'isis', 'ospf'] })
  expect(none).toContain('Layers')
  expect(none).not.toContain('Layers (')
})

test('test_MapViewBar_scrubActive_showsScrubChipEvenWhenBgpOff', () => {
  expect(bar({ scrubActiveCount: 1, bgpVisible: false })).toContain('>SCRUB<')
  expect(bar({ scrubActiveCount: 0 })).not.toContain('>SCRUB<')
})

test('test_MapViewBar_layersMenuClosed_atFirst', () => {
  expect(bar()).not.toContain('Draw links')
})

test('test_MapLayersMenu_familiesAndBgp_rendered', () => {
  const html = menu({ layers: ['isis', 'physical'], hasBgp: true, bgpVisible: true })
  expect(html).toContain('Draw links')
  expect(html.indexOf('>Physical<')).toBeLessThan(html.indexOf('>IS-IS<'))
  expect(html).toContain('Add to map')
  expect(html).toContain('BGP external')
  for (const l of ['Transit', 'Peering', 'Scrub']) expect(html).toContain(`>${l}<`)
})

test('test_MapLayersMenu_noBgpData_hidesBgpRow', () => {
  expect(menu({ hasBgp: false })).not.toContain('BGP external')
})

test('test_MapLayersMenu_collectorError_showsStatusLine', () => {
  expect(menu({ isError: true })).toContain('collector unreachable')
  const empty = menu({ layers: [], isError: false })
  expect(empty).toContain('no routing data yet')
  expect(empty).not.toContain('collector unreachable')
})

test('test_MapViewBar_reliabilityWindow_marksOnlyTheSelectedWindowPressed', () => {
  const html = bar({ linkMode: 'reliability', reliabilityWindow: '7d' })
  expect(pressed(html, '7d')).toBe('true')
  for (const w of ['24h', '30d']) expect(pressed(html, w)).toBe('false')
})

test('test_MapLayersMenu_bgpHiddenWithBgp_showsRowButNotSubPills', () => {
  const html = menu({ hasBgp: true, bgpVisible: false })
  expect(html).toContain('BGP external')
  for (const l of ['Transit', 'Peering', 'Scrub']) expect(html).not.toContain(l)
})

test('test_resolveMapViewBarRightOffset_clearsActiveRightOverlays', () => {
  const none = {
    drawerOpen: false,
    showAlarmsPanel: false,
    alarmsPanelOpen: false,
    hasAlarms: false,
    showBgpExternalPanel: false,
    bgpExternalPanelOpen: false,
  }
  expect(resolveMapViewBarRightOffset(none)).toBe(262)
  expect(resolveMapViewBarRightOffset({ ...none, showAlarmsPanel: true, alarmsPanelOpen: true, hasAlarms: true })).toBe(352)
  expect(resolveMapViewBarRightOffset({ ...none, showAlarmsPanel: true, alarmsPanelOpen: true, hasAlarms: false })).toBe(262)
  expect(resolveMapViewBarRightOffset({ ...none, showAlarmsPanel: true, alarmsPanelOpen: false, hasAlarms: true })).toBe(262)
  expect(resolveMapViewBarRightOffset({ ...none, showBgpExternalPanel: true, bgpExternalPanelOpen: true })).toBe(392)
  expect(resolveMapViewBarRightOffset({ ...none, showBgpExternalPanel: true, bgpExternalPanelOpen: false })).toBe(262)
  expect(
    resolveMapViewBarRightOffset({
      ...none,
      drawerOpen: true,
      showBgpExternalPanel: true,
      bgpExternalPanelOpen: true,
      showAlarmsPanel: true,
      alarmsPanelOpen: true,
      hasAlarms: true,
    }),
  ).toBe(466)
})

test('test_mapViewBarZIndex_clearsRightDocksWhenClosedAndTraceAndDrawersWhenOpen', () => {
  const closedZ = mapViewBarZIndex(false)
  const openZ = mapViewBarZIndex(true)
  expect(closedZ).toBeGreaterThan(25)
  expect(closedZ).toBeLessThan(27)
  expect(openZ).toBeGreaterThan(28)
  expect(openZ).toBeGreaterThan(Number(detailPanelStyle.zIndex))
  expect(openZ).toBeLessThan(40)
})

test('test_MapViewBar_appliesRightOffsetBorderBoxZIndexAndWrappableGroups', () => {
  const html = bar({ leftOffset: 236, rightOffset: 392, linkMode: 'reliability' })
  expect(html).toContain('max-width:calc(100% - 628px)')
  expect(html).toContain('box-sizing:border-box')
  expect(html).toContain(`z-index:${mapViewBarZIndex(false)}`)
  expect(html).toMatch(/role="group" aria-label="link display" style="[^"]*flex-wrap:wrap/)
  expect(html).toMatch(/role="group" aria-label="Reliability window" style="[^"]*flex-wrap:wrap/)

  const defaultRight = bar({ leftOffset: 46 })
  expect(defaultRight).toContain('max-width:calc(100% - 308px)')
})

test('test_MapViewBar_toolsGroupedAndCompact_staysOnOneRow', () => {
  const html = bar({ telemetry: true, viewSwitch: true })
  expect(html).toMatch(/role="group" aria-label="map tools" style="[^"]*flex-wrap:nowrap/)
  expect(html).toContain('Layers')
})

test('test_resolveLayersMenuAlign_nearRightDock_alignsRightToAvoidAlarmsOverlap', () => {
  expect(
    resolveLayersMenuAlign({ buttonLeft: 780, menuWidth: 210, viewportWidth: 1250, rightOffset: 352, leftOffset: 236 }),
  ).toBe('right')
  expect(
    resolveLayersMenuAlign({ buttonLeft: 240, menuWidth: 210, viewportWidth: 1250, rightOffset: 352, leftOffset: 236 }),
  ).toBe('left')
})

test('test_MapLayersMenu_usesBorderBoxAndAvoidsLeftSidebarOverlapAt1024px', () => {
  expect(menu()).toContain('box-sizing:border-box')
  // Button wrapped near SitesMenu: right-aligning would place left edge at 418 - 210 = 208 < 236
  expect(
    resolveLayersMenuAlign({
      buttonLeft: 350,
      buttonRight: 418,
      menuWidth: 210,
      viewportWidth: 1024,
      rightOffset: 466,
      leftOffset: 236,
    }),
  ).toBe('left')
  // Enough room left of buttonRight: 498 - 210 = 288 >= 236
  expect(
    resolveLayersMenuAlign({
      buttonLeft: 430,
      buttonRight: 498,
      menuWidth: 210,
      viewportWidth: 1024,
      rightOffset: 466,
      leftOffset: 236,
    }),
  ).toBe('right')
})
