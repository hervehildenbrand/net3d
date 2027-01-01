import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { MobileControlStrip } from './MobileControlStrip'

describe('MobileControlStrip', () => {
  test('test_MobileControlStrip_mapMode_rendersViewLinkModesAlarmsAndKey', () => {
    const html = renderToStaticMarkup(
      createElement(MobileControlStrip, {
        mode: 'map',
        showViewSwitch: true,
        viewMode: 'physical',
        onSetViewMode: vi.fn(),
        telemetryAvailable: true,
        linkMode: 'reliability',
        onSetLinkMode: vi.fn(),
        reliabilityWindow: '30d',
        onSetReliabilityWindow: vi.fn(),
        showLayers: true,
        layersOpen: false,
        onToggleLayers: vi.fn(),
        scrubActiveCount: 1,
        bgpVisible: true,
        alarmsCount: 3,
        alarmsOpen: false,
        onToggleAlarms: vi.fn(),
        externalOpen: false,
        onToggleExternal: vi.fn(),
        legendOpen: false,
        onToggleLegend: vi.fn(),
      }),
    )

    expect(html).toContain('net3d-scroll-strip')
    expect(html).toContain('role="toolbar"')
    expect(html).toContain('Physical')
    expect(html).toContain('Logical')
    expect(html).toContain('Traffic')
    expect(html).toContain('IS-IS')
    expect(html).toContain('Reliability')
    expect(html).toContain('Plain')
    expect(html).toContain('30d')
    expect(html).toContain('Layers')
    expect(html).toContain('SCRUB')
    expect(html).toContain('Alarms')
    expect(html).toContain('3')
    expect(html).toContain('External')
    expect(html).toContain('Key')
  })

  test('test_MobileControlStrip_sitePhysicalAndLogicalAndRack_rendersMatchingControls', () => {
    const physHtml = renderToStaticMarkup(
      createElement(MobileControlStrip, {
        mode: 'site-physical',
        showViewSwitch: true,
        viewMode: 'physical',
        onSetViewMode: vi.fn(),
        siteView: 'iso',
        onSetSiteView: vi.fn(),
        siteLens: 'thermal',
        onSetSiteLens: vi.fn(),
        showThermal: true,
        showPower: true,
        overviewOpen: false,
        onToggleOverview: vi.fn(),
        legendOpen: false,
        onToggleLegend: vi.fn(),
      }),
    )
    expect(physHtml).toContain('3/4')
    expect(physHtml).toContain('Top')
    expect(physHtml).toContain('Thermal')
    expect(physHtml).toContain('Power')
    expect(physHtml).toContain('Overview')
    expect(physHtml).toContain('Legend')

    const logHtml = renderToStaticMarkup(
      createElement(MobileControlStrip, {
        mode: 'site-logical',
        showViewSwitch: true,
        viewMode: 'logical',
        onSetViewMode: vi.fn(),
        isFabricSite: true,
        fabricViewMode: 'board',
        onSetFabricViewMode: vi.fn(),
        showLayers: true,
        layersOpen: false,
        onToggleLayers: vi.fn(),
      }),
    )
    expect(logHtml).toContain('Board')
    expect(logHtml).toContain('Split Clos')
    expect(logHtml).toContain('VRF Matrix')
    expect(logHtml).toContain('Swimlanes')
    expect(logHtml).toContain('Layers')

    const rackHtml = renderToStaticMarkup(
      createElement(MobileControlStrip, {
        mode: 'rack',
        rackView: 'front',
        onSetRackView: vi.fn(),
        overviewOpen: true,
        onToggleOverview: vi.fn(),
      }),
    )
    expect(rackHtml).toContain('3/4')
    expect(rackHtml).toContain('Front')
    expect(rackHtml).toContain('Rear')
    expect(rackHtml).toContain('Left')
    expect(rackHtml).toContain('Right')
    expect(rackHtml).toContain('Overview')
  })
})
