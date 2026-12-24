import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { useAppStore } from '../store/useAppStore'
import type { Site } from '../hooks/useSites'
import { circuitLines } from './arcLines'
import { MapLegend } from './MapLegend'

test('test_MapLegend_shows_bgp_entries_only_when_bgp_visible', () => {
  const off = renderToStaticMarkup(createElement(MapLegend, { live: false, logical: false, bgp: false }))
  expect(off).not.toContain('Transit')
  expect(off).not.toContain('IXP peering')
  expect(off).not.toContain('DDoS scrub')

  const on = renderToStaticMarkup(createElement(MapLegend, { live: false, logical: false, bgp: true }))
  expect(on).toContain('Transit')
  expect(on).toContain('IXP peering')
  expect(on).toContain('Private peering')
  expect(on).toContain('DDoS scrub (orange = active)')
})

test('test_MapLegend_shows_down_link_entry_when_live_or_logical', () => {
  const off = renderToStaticMarkup(createElement(MapLegend, { live: false, logical: false }))
  expect(off).not.toContain('Line / adjacency down')

  const onLive = renderToStaticMarkup(createElement(MapLegend, { live: true, logical: false }))
  expect(onLive).toContain('Line / adjacency down')

  const onLogical = renderToStaticMarkup(createElement(MapLegend, { live: false, logical: true }))
  expect(onLogical).toContain('Line / adjacency down')

  const onAlerts = renderToStaticMarkup(createElement(MapLegend, { live: false, logical: false, hasAlerts: true }))
  expect(onAlerts).toContain('Line / adjacency down')
  expect(onAlerts).toContain('Errors / BFD / optic alert')
})

test('test_MapLegend_logicalPods_rendersRouterNodeSwatch', () => {
  const off = renderToStaticMarkup(createElement(MapLegend, { live: false, logical: true }))
  expect(off).not.toContain('Router node')

  const on = renderToStaticMarkup(createElement(MapLegend, { live: false, logical: true, logicalPods: true }))
  expect(on).toContain('Router node')
  expect(on).toContain('core / edge')
})

test('test_MapLegend_logicalWithReliabilityShown_omitsDuplicateDashedAdjacencyDown', () => {
  const logicalOnly = renderToStaticMarkup(
    createElement(MapLegend, { live: false, logical: true, reliabilityShown: false }),
  )
  expect(logicalOnly).toContain('dashed = adjacency down')

  const logicalReliability = renderToStaticMarkup(
    createElement(MapLegend, { live: false, logical: true, reliabilityShown: true, reliabilityWindow: '7d' }),
  )
  expect(logicalReliability).toContain('dashed = ≥3 flaps')
  expect(logicalReliability).not.toContain('dashed = adjacency down')
})

test('test_MapLegend_physicalWithGraph_keepsSourceKey', () => {
  const physicalHtml = renderToStaticMarkup(createElement(MapLegend, { live: true, logical: true, physical: true }))
  const logicalHtml = renderToStaticMarkup(createElement(MapLegend, { live: true, logical: true, physical: false }))
  expect(physicalHtml).toContain('Inferred')
  expect(logicalHtml).not.toContain('Inferred')
  expect(physicalHtml).toContain('KMZ path')
  expect(physicalHtml).toContain('No KMZ path')
  expect(physicalHtml).toContain('Source detail unavailable')
  expect(physicalHtml).toContain('Outer dashes')
  expect(physicalHtml).not.toContain('dashed = adjacency down')
  expect(physicalHtml).toContain('Topology')
})

test('test_MapLegend_physicalReliability_describesFlappingOutsideSourceStroke', () => {
  const html = renderToStaticMarkup(createElement(MapLegend, { live: false, physical: true, reliabilityShown: true }))
  expect(html).toContain('Inferred')
  expect(html).toContain('Outer dashes')
  expect(html).toContain('≥3 flaps')
  expect(html).not.toContain('dashed = ≥3 flaps')
})

test.each([true, false])('test_MapLegend_physicalMobile_reservesOpenSiteMenuWidthWithReliability=%s', (reliabilityShown) => {
  const { sitesMenuOpen } = useAppStore.getState()
  try {
    useAppStore.setState({ sitesMenuOpen: true })
    const html = renderToStaticMarkup(createElement(MapLegend, { live: true, physical: true, reliabilityShown }))
    // 390px viewport minus 220px menu and two 12px margins leaves 146px, including padding.
    expect(html).toContain('left:232px')
    expect(html).toContain('max-width:calc(100% - 244px)')
    expect(html).toContain('box-sizing:border-box')
    expect(html).toContain('overflow-wrap:anywhere')
  } finally {
    useAppStore.setState({ sitesMenuOpen })
  }
})

test('test_MapLegend_mixedPhysicalReliability_explainsTopologyFlapsEvenWithHealthyAdjacency', () => {
  const sites = [{ name: 'A', latitude: 0, longitude: 1 }, { name: 'Z', latitude: 0, longitude: 2 }] as Site[]
  const c = { id: '1', cid: 'C1', siteA: 'A', siteZ: 'Z', provider: null, status: 'active', description: null, commitRate: null }
  const [physical] = circuitLines(sites, [{ circuits: [c], siteA: 'A', siteZ: 'Z', count: 1, circuitIds: ['C1'], maxCommitRate: null }],
    {}, { routeStatus: 'success' })
  const topology = { ...physical!, key: 'A~Z', cids: [], circuits: [], coverage: undefined, dashed: false }
  const props = { live: false, logical: true, physical: true, lines: [physical!, topology] }
  const html = renderToStaticMarkup(createElement(MapLegend, { ...props, reliabilityShown: true }))
  expect(html).toContain('No KMZ path')
  expect(html).toContain('Outer dashes')
  expect(html).toMatch(/Topology only · center dashes[^<]*≥3 flaps/)
  expect(renderToStaticMarkup(createElement(MapLegend, props))).not.toContain('Topology only')
})
