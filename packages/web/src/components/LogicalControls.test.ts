import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { LogicalLayer, SiteFabricIndex } from '@net3d/shared'
import { ViewModeSwitch, LogicalLayers } from './LogicalControls'
import { theme } from '../theme'

// -----------------------------------------------------------------------------
// ViewModeSwitch props helper
// -----------------------------------------------------------------------------

function switchProps(
  overrides: Partial<ComponentProps<typeof ViewModeSwitch>> = {},
): ComponentProps<typeof ViewModeSwitch> {
  return {
    available: true,
    viewMode: 'physical',
    level: 'site',
    leftOffset: 46,
    inEditMode: false,
    onSwitch: vi.fn(),
    onMouseEnter: vi.fn(),
    ...overrides,
  }
}

// -----------------------------------------------------------------------------
// LogicalLayers props helper
// -----------------------------------------------------------------------------

function layersProps(
  overrides: Partial<ComponentProps<typeof LogicalLayers>> = {},
): ComponentProps<typeof LogicalLayers> {
  return {
    level: 'site',
    layers: ['physical', 'isis'],
    hidden: new Set<LogicalLayer | 'end'>(),
    onToggle: vi.fn(),
    hasLive: false,
    isError: false,
    ...overrides,
  }
}

// -----------------------------------------------------------------------------
// ViewModeSwitch tests
// -----------------------------------------------------------------------------

test('test_ViewModeSwitch_unavailable_rendersNothing', () => {
  const html = renderToStaticMarkup(createElement(ViewModeSwitch, switchProps({ available: false })))
  expect(html).toBe('')
})

test('test_ViewModeSwitch_logical_marksLogicalPressed', () => {
  const html = renderToStaticMarkup(createElement(ViewModeSwitch, switchProps({ viewMode: 'logical' })))
  // Physical button should have aria-pressed=false
  expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Physical<\/button>/)
  // Logical button should have aria-pressed=true
  expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Logical<\/button>/)
})

// -----------------------------------------------------------------------------
// LogicalLayers tests
// -----------------------------------------------------------------------------

test('test_LogicalLayers_offersOnlyLayersPresent', () => {
  // Pass only 'physical' and 'isis' layers; 'ospf' and 'sr' should not appear
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ layers: ['physical', 'isis'] })))
  expect(html).toContain('>Physical<')
  expect(html).toContain('>IS-IS<')
  expect(html).not.toContain('>OSPF<')
  expect(html).not.toContain('>SR<')
  expect(html).toContain('>End devices<')
})

test('test_LogicalLayers_collectorError_showsStatusLine', () => {
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ isError: true })))
  expect(html).toContain('collector unreachable')
})

test('test_LogicalLayers_noLive_hidesLegend', () => {
  // Without hasLive, UtilLegend should not appear
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ hasLive: false })))
  expect(html).not.toContain('0.01')
  expect(html).not.toContain('100 %')
  expect(html).not.toContain('stale')
})

test('test_LogicalLayers_mapLevel_omitsEndDevices', () => {
  // At map level, the "End devices" row should not be rendered
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'map' })))
  expect(html).not.toContain('End devices')
})

test('test_LogicalLayers_noTopology_showsNoRoutingDataYet', () => {
  // When layers is empty and no error, show "no routing data yet"
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ layers: [], isError: false })))
  expect(html).toContain('no routing data yet')
})

test('test_LogicalLayers_mapLevel_hidesUtilLegend', () => {
  // Brief: 'no UtilLegend (MapLegend has one)' at map level
  const html = renderToStaticMarkup(
    createElement(LogicalLayers, layersProps({ level: 'map', hasLive: true })),
  )
  // UtilLegend shows '0.01' through '100 %' scale text; neither should appear at map
  expect(html).not.toContain('0.01')
  expect(html).not.toContain('100 %')
})

test('test_LogicalLayers_siteLevel_showsLinkLegend', () => {
  // At site level, legend line about link status should appear
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'site' })))
  expect(html).toContain('■ link known · □ = adjacency down')
  expect(html).not.toContain('dashed')
})

test('test_LogicalLayers_mapLevel_hidesLinkLegend', () => {
  // At map level, link legend should not appear
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'map' })))
  expect(html).not.toContain('link known')
})

test('test_LogicalLayers_hasLive_showsStripLegend', () => {
  // At site level with hasLive, the strip legend lines should appear
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'site', hasLive: true })))
  const text = html.replaceAll('&#x27;', "'")
  expect(text).toContain('green = no live data')
  expect(text).toContain("cell = one spine link · ↑↓ = the switch's total over its spine links")
  expect(text).toContain('hover a switch for each link · hover a spine for its share')
  expect(text).not.toContain('riser')
})

test('test_LogicalLayers_mapLevel_noStripLegend', () => {
  // At map level with hasLive, the strip legend lines should NOT appear
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'map', hasLive: true })))
  expect(html).not.toContain('green = no live data')
  expect(html).not.toContain('cell = one spine link')
})

test('test_LogicalLayers_noLive_noStripLegend', () => {
  // At site level without hasLive, the strip legend lines should NOT appear
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'site', hasLive: false })))
  expect(html).not.toContain('green = no live data')
  expect(html).not.toContain('cell = one spine link')
  expect(html).not.toContain('hover a switch')
})

test('test_LogicalLayers_site_noLiveBandwidthRow', () => {
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'site' })))
  expect(html).not.toContain('Live bandwidth')
})

test('test_LogicalLayers_sortedLayers_physicalFirst', () => {
  // the hook hands them over alphabetically ('isis' < 'physical'); the panel reads Physical, IS-IS, ...
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ layers: ['isis', 'physical', 'sr'] })))
  expect(html.indexOf('>Physical<')).toBeGreaterThan(-1)
  expect(html.indexOf('>Physical<')).toBeLessThan(html.indexOf('>IS-IS<'))
  expect(html.indexOf('>IS-IS<')).toBeLessThan(html.indexOf('>SR<'))
})

test('test_LogicalLayers_site_noIsisMetricRow', () => {
  expect(renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'site' })))).not.toContain('IS-IS metric')
})

test('test_LogicalLayers_site_omitsBgpRow', () => {
  // BGP data arriving via stray props (no longer part of LogicalLayersProps) must still render no BGP row
  const bgpProps = { hasBgp: true, bgpVisible: true, scrubActiveCount: 1 }
  const html = renderToStaticMarkup(
    createElement(
      LogicalLayers,
      layersProps({ level: 'site', ...bgpProps }),
    ),
  )
  expect(html).not.toContain('BGP external')
  expect(html).not.toContain('SCRUB ACTIVE')
})

const sampleFabricIndex: SiteFabricIndex = {
  site: 'DC1',
  updatedAt: '2026-12-08T12:00:00Z',
  vrfs: [{ name: 'TENANT-PROD', l3Vni: 50001, devices: ['DC1-leaf-c1', 'DC1-leaf-c2'], bgpDownDevices: [] }],
  vnis: [{ vni: 10100, type: 'l2', vlan: '100', vrf: 'TENANT-PROD', devices: ['DC1-leaf-c1', 'DC1-leaf-c2'], downDevices: [] }],
  esis: [{ esi: '00:11:22:33:44:55:66:77:88:99', members: [{ device: 'DC1-leaf-c1', interface: 'Po10', operState: 'UP', designatedForwarder: true }], downCount: 0 }],
  devices: {
    'DC1-leaf-c1': {
      bgp: { established: 2, total: 2, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
      evpn: { eviCount: 2, l2VniCount: 1, l3VniCount: 1, esiCount: 1, esiDownCount: 0, stale: false },
      vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 1, l3VniCount: 1, vniDownCount: 0, remoteVtepCount: 2, stale: false },
    },
    'DC1-leaf-c2': {
      bgp: { established: 1, total: 2, down: 1, evpnEstablished: 1, evpnTotal: 2, stale: false },
      evpn: { eviCount: 2, l2VniCount: 1, l3VniCount: 1, esiCount: 1, esiDownCount: 0, stale: false },
      vxlan: { interface: 'Vxlan1', operState: 'DOWN', l2VniCount: 1, l3VniCount: 1, vniDownCount: 1, remoteVtepCount: 2, stale: false },
    },
  },
}

test('test_LogicalLayers_fabricHighlight_hiddenOnMapOrEmptyOrAbsentFabricIndex', () => {
  const absent = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'site' })))
  expect(absent).not.toContain('Fabric Highlight')
  expect(absent).not.toContain('Search VRF, VNI, VLAN, or ESI')

  const empty = renderToStaticMarkup(
    createElement(
      LogicalLayers,
      layersProps({
        level: 'site',
        fabricIndex: { site: 'DC1', updatedAt: '2026-12-08T12:00:00Z', vrfs: [], vnis: [], esis: [], devices: {} },
      }),
    ),
  )
  expect(empty).not.toContain('Fabric Highlight')

  const onMap = renderToStaticMarkup(
    createElement(LogicalLayers, layersProps({ level: 'map', fabricIndex: sampleFabricIndex })),
  )
  expect(onMap).not.toContain('Fabric Highlight')
  expect(onMap).not.toContain('Search VRF, VNI, VLAN, or ESI')
})

test('test_LogicalLayers_fabricHighlight_rendersSearchAvailableProtocolChipsFaultCountAndSummary', () => {
  const html = renderToStaticMarkup(
    createElement(
      LogicalLayers,
      layersProps({
        level: 'site',
        fabricIndex: sampleFabricIndex,
        fabricHighlight: { kind: 'vrf', value: 'TENANT-PROD' },
        onFabricHighlight: vi.fn(),
      }),
    ),
  )
  expect(html).toContain('Fabric Highlight')
  expect(html).toContain('aria-label="Search VRF, VNI, VLAN, or ESI"')
  expect(html).toContain('Faults (1)')
  expect(html).toContain('>EVPN<')
  expect(html).toContain('>VXLAN<')
  expect(html).toContain('>BGP<')
  // Sample index has no ospf devices -> OSPF chip omitted
  expect(html).not.toContain('>OSPF<')
  // Active filter summary + Clear button
  expect(html).toContain('VRF TENANT-PROD')
  expect(html).toContain('2 switches')
  expect(html).toContain('✕ Clear')
})

test('test_LogicalLayers_fabricHighlight_collapsedShowsSummaryAndClearButton', () => {
  const html = renderToStaticMarkup(
    createElement(
      LogicalLayers,
      layersProps({
        level: 'site',
        fabricIndex: sampleFabricIndex,
        initialFabricOpen: false,
        fabricHighlight: { kind: 'protocol', value: 'evpn' },
        onFabricHighlight: vi.fn(),
      }),
    ),
  )
  expect(html).toContain('aria-expanded="false"')
  expect(html).not.toContain('aria-label="Search VRF, VNI, VLAN, or ESI"')
  expect(html).toContain('EVPN')
  expect(html).toContain('✕ Clear')

  const noFilter = renderToStaticMarkup(
    createElement(
      LogicalLayers,
      layersProps({
        level: 'site',
        fabricIndex: sampleFabricIndex,
        fabricHighlight: null,
        onFabricHighlight: vi.fn(),
      }),
    ),
  )
  expect(noFilter).toContain('Fabric Highlight')
  expect(noFilter).not.toContain('✕ Clear')

  const singleSwitch = renderToStaticMarkup(
    createElement(
      LogicalLayers,
      layersProps({
        level: 'site',
        fabricIndex: sampleFabricIndex,
        fabricHighlight: { kind: 'faults' },
        onFabricHighlight: vi.fn(),
      }),
    ),
  )
  expect(singleSwitch).toContain('1 switch')
  expect(singleSwitch).not.toContain('1 switches')
})

test('test_LogicalLayers_fabricLayoutSwitcher_shownOnlyOnFabricSites', () => {
  const site = renderToStaticMarkup(
    createElement(LogicalLayers, layersProps({ level: 'site', fabricIndex: sampleFabricIndex, fabricViewMode: 'board' })),
  )
  expect(site).toContain('Fabric Layout')
  expect(site).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Board<\/button>/)
  for (const l of ['Split Clos', 'VRF Matrix', 'Swimlanes']) {
    expect(site).toMatch(new RegExp(`<button[^>]*aria-pressed="false"[^>]*>${l}</button>`))
  }
  const nonFabric = renderToStaticMarkup(
    createElement(LogicalLayers, layersProps({ level: 'site', fabricIndex: null })),
  )
  expect(nonFabric).not.toContain('Fabric Layout')
  expect(nonFabric).not.toContain('Split Clos')
  const map = renderToStaticMarkup(
    createElement(LogicalLayers, layersProps({ level: 'map', fabricIndex: sampleFabricIndex })),
  )
  expect(map).not.toContain('Fabric Layout')
})

test('test_LogicalLayers_routerOnlyIndex_hidesFabricLayoutKeepsHighlight', () => {
  // A WAN PoP index: routers (and their L3VPN VRFs) only, no VNI or VTEP
  const pop = {
    ...sampleFabricIndex,
    vnis: [],
    esis: [],
    devices: { 'rt-01': { bgp: { established: 4, total: 4, down: 0, evpnEstablished: 0, evpnTotal: 0, stale: false } } },
  }
  const html = renderToStaticMarkup(createElement(LogicalLayers, layersProps({ level: 'site', fabricIndex: pop, fabricViewMode: 'split' })))
  expect(html).not.toContain('Fabric Layout')
  expect(html).not.toContain('Split Clos')
  expect(html).toContain('Fabric Highlight')
})

test('test_LogicalLayers_contextualSubControls_matchActiveFabricViewMode', () => {
  const render = (o: Partial<ComponentProps<typeof LogicalLayers>>) =>
    renderToStaticMarkup(
      createElement(LogicalLayers, layersProps({ level: 'site', fabricIndex: sampleFabricIndex, ...o })),
    )
  const board = render({
    fabricViewMode: 'board',
    fabricPlane: 'evpn',
    hideNonFabricRacks: true,
    hiddenNonFabricCount: 4,
  })
  expect(board).toContain('Underlay')
  expect(board).toMatch(/<button[^>]*aria-pressed="true"[^>]*>EVPN<\/button>/)
  expect(board).toContain('Hide non-fabric racks')
  expect(board).toContain('(4 hidden)')
  expect(board).not.toContain('BGP EVPN')
  expect(render({ fabricViewMode: 'board', hideNonFabricRacks: false, hiddenNonFabricCount: 4 })).not.toContain('hidden)')

  const lanes = render({ fabricViewMode: 'swimlanes', swimlaneLayers: new Set(['isis'] as const) })
  for (const l of ['IS-IS', 'OSPF', 'BGP EVPN', 'Border BGP', 'VXLAN']) expect(lanes).toContain(`>${l}</button>`)
  expect(lanes).toMatch(/<button[^>]*aria-pressed="true"[^>]*>IS-IS<\/button>/)
  for (const l of ['OSPF', 'BGP EVPN', 'Border BGP', 'VXLAN']) {
    expect(lanes).toMatch(new RegExp(`<button[^>]*aria-pressed="false"[^>]*>${l}</button>`))
  }
  expect(lanes).not.toContain('Hide non-fabric racks')

  for (const mode of ['split', 'matrix'] as const) {
    const h = render({ fabricViewMode: mode })
    expect(h).toContain('Fabric Highlight')
    expect(h).not.toContain('Hide non-fabric racks')
    expect(h).not.toContain('Border BGP')
  }
})

test('test_LogicalLayers_swimlaneToggles_useTheColoursTheViewDraws', () => {
  const html = renderToStaticMarkup(
    createElement(LogicalLayers, layersProps({ level: 'site', fabricIndex: sampleFabricIndex, fabricViewMode: 'swimlanes' })),
  )
  const labels = { isis: 'IS-IS', ospf: 'OSPF', evpnBgp: 'BGP EVPN', borderBgp: 'Border BGP', vxlan: 'VXLAN' } as const
  for (const [layer, label] of Object.entries(labels)) {
    const button = html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? ''
    expect(button, layer).toContain(`background:${theme.swimlane[layer as keyof typeof labels]}`)
  }
})

test('test_LogicalLayers_mobileMode_rendersFullWidthInsideSheet', () => {
  const html = renderToStaticMarkup(
    createElement(LogicalLayers, layersProps({ level: 'site', fabricIndex: sampleFabricIndex, mobile: true })),
  )
  const rootTag = html.match(/^<div\b[^>]*>/)?.[0] ?? ''
  expect(rootTag).toContain('width:100%')
  expect(rootTag).not.toContain('position:absolute')
  expect(rootTag).not.toContain('width:210px')
  expect(html).toContain('Physical')
  expect(html).toContain('Fabric Highlight')
})
