import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { SiteThermalModel } from '@net3d/shared'
import { SiteThermalLegend } from './SiteThermalLegend'

function makeModel(overrides: Partial<SiteThermalModel> = {}): SiteThermalModel {
  return {
    metric: 'ambient',
    scale: 'ashrae',
    domain: { minC: 18, maxC: 38, warnC: 27, critC: 32 },
    floorY: 0.032,
    rackThermalById: new Map(),
    rackColorById: new Map(),
    cages: [],
    plumes: [],
    hotZones: [
      {
        id: 'hz:c1:1',
        label: 'Cold Aisle S (East)',
        cageId: 'c1',
        cageName: 'Hall A',
        aisleName: 'Cold Aisle S',
        corridorId: null,
        centroid: [-2.5, 2.5],
        pinHeight: 3.8,
        peakTempC: 38.0,
        avgTempC: 32.4,
        rackIds: ['r1', 'r2'],
        rackCount: 2,
        peakRackId: 'r1',
        peakRackName: 'R1',
        tightest: null,
        severity: 'crit',
        color: '#dc2626',
      },
    ],
    corridors: [],
    totalRacks: 44,
    monitoredRacks: 32,
    unmonitoredCageCount: 1,
    ...overrides,
  }
}

describe('SiteThermalLegend', () => {
  test('test_SiteThermalLegend_ambientAshraeWithHotZones_rendersTicksZonesAndCoverage', () => {
    const html = renderToStaticMarkup(
      createElement(SiteThermalLegend, {
        model: makeModel(),
        focusedZoneId: null,
        onMetricChange: vi.fn(),
        onScaleChange: vi.fn(),
        onSelectZone: vi.fn(),
      }),
    )
    expect(html).toContain('Floor Ambient (°C)')
    expect(html).toContain('18–38°C')
    expect(html).toContain('27° rec')
    expect(html).toContain('32° max')
    expect(html).toContain('Ambient (inlet)')
    expect(html).toContain('Chip limits')
    expect(html).toContain('ASHRAE')
    expect(html).toContain('Relative')
    expect(html).toContain('rack R1 intake')
    expect(html).toContain('Cold Aisle S (East)')
    expect(html).not.toContain('Cold corridors')
    expect(html).toContain('38.0°C')
    expect(html).toContain('32/44 racks')
    expect(html).toContain('1 cage unmonitored')
  })

  test('test_SiteThermalLegend_allNominalZones_rendersAllClearMessage', () => {
    const html = renderToStaticMarkup(
      createElement(SiteThermalLegend, {
        model: makeModel({ hotZones: [], unmonitoredCageCount: 0 }),
        focusedZoneId: null,
        onMetricChange: vi.fn(),
        onScaleChange: vi.fn(),
        onSelectZone: vi.fn(),
      }),
    )
    expect(html).toContain('All monitored zones nominal (&lt;27°C)')
    expect(html).not.toContain('unmonitored')
  })

  test('test_SiteThermalLegend_noMonitoredRacks_rendersNoSensorsMessage', () => {
    const html = renderToStaticMarkup(
      createElement(SiteThermalLegend, {
        model: makeModel({ hotZones: [], monitoredRacks: 0, unmonitoredCageCount: 2 }),
        focusedZoneId: null,
        onMetricChange: vi.fn(),
        onScaleChange: vi.fn(),
        onSelectZone: vi.fn(),
      }),
    )
    expect(html).toContain('No thermal sensors reported')
    expect(html).toContain('2 cages unmonitored')
  })

  test('test_SiteThermalLegend_peakAndFocusedZone_rendersPeakHeaderAndClearButton', () => {
    const html = renderToStaticMarkup(
      createElement(SiteThermalLegend, {
        model: makeModel({
          metric: 'peak',
          scale: 'relative',
          domain: { minC: -35, maxC: -5, warnC: -15.5, critC: -9.5 },
        }),
        focusedZoneId: 'hz:c1:1',
        onMetricChange: vi.fn(),
        onScaleChange: vi.fn(),
        onSelectZone: vi.fn(),
        rightOffset: 364,
        bottomOffset: 16,
      }),
    )
    expect(html).toContain('Chip margin to limit')
    expect(html).toContain('>35° below<')
    expect(html).toContain('>20° below<')
    expect(html).toContain('>5° below<')
    expect(html).not.toContain(' – ') // a range beside the title does not fit on one line
    expect(html).toContain('clear')
    expect(html).toContain('right:364px')
  })

  test('test_SiteThermalLegend_orphanedFocusedZoneId_hidesClearButton', () => {
    const html = renderToStaticMarkup(
      createElement(SiteThermalLegend, {
        model: makeModel({ hotZones: [] }),
        focusedZoneId: 'hz:stale:99',
        onMetricChange: vi.fn(),
        onScaleChange: vi.fn(),
        onSelectZone: vi.fn(),
      }),
    )
    expect(html).not.toContain('>clear<')
  })

  const render = (overrides: Partial<SiteThermalModel>) =>
    renderToStaticMarkup(
      createElement(SiteThermalLegend, {
        model: makeModel(overrides),
        focusedZoneId: null,
        onMetricChange: vi.fn(),
        onScaleChange: vi.fn(),
        onSelectZone: vi.fn(),
      }),
    )
  const chipDomain = { minC: -40, maxC: 0, warnC: -10, critC: 0 }

  test('test_SiteThermalLegend_chipModeFixedScale_showsMarginWordingAndNamesTheSensor', () => {
    const html = render({
      metric: 'peak',
      domain: chipDomain,
      hotZones: [
        {
          ...makeModel().hotZones[0]!,
          label: 'Hall A · R1',
          peakTempC: -4.4,
          rackCount: 1,
          tightest: { deviceName: 'leaf-a', label: 'Cpu temp sensor', tempC: 85.6, limitC: 90 },
        },
      ],
    })
    expect(html).toContain('Chip margin to limit')
    expect(html).toContain('Chip limits')
    expect(html).toContain('>Fixed<')
    expect(html).not.toContain('ASHRAE')
    expect(html).toContain('>40° below<')
    expect(html).not.toContain(' – ')
    expect(html).toContain('>20° below<')
    expect(html).toContain('>limit<')
    expect(html).toContain('leaf-a Cpu temp sensor')
    expect(html).toContain('85.6°C')
    expect(html).toContain('title="leaf-a Cpu temp sensor · limit 90°C · rack R1"')
    expect(html).not.toContain('Hall A · R1')
  })

  test('test_SiteThermalLegend_chipModeRelativeScale_doesNotClaimRacksAreNearLimit', () => {
    const html = render({
      metric: 'peak',
      scale: 'relative',
      hotZones: [
        { ...makeModel().hotZones[0]!, tightest: { deviceName: 'leaf-a', label: 'Cpu', tempC: 61, limitC: 100 } },
      ],
    })
    expect(html).toContain('2 racks in this zone')
    expect(html).not.toContain('near limit')
  })

  test('test_SiteThermalLegend_chipModeNoHotZones_statesTheMargin', () => {
    expect(render({ metric: 'peak', domain: chipDomain, hotZones: [] })).toContain('No chip within 10°C of its limit')
    const over = render({ metric: 'peak', scale: 'relative', domain: { minC: -2, maxC: 4, warnC: 1.9, critC: 3.1 }, hotZones: [] })
    expect(over).toContain('>All monitored zones nominal<')
  })

  test('test_SiteThermalLegend_coldCorridors_listsMedianWithRangeOnHover', () => {
    const corridor = {
      id: 'a1', label: 'Hall A · Cold aisle (North)', cageId: 'c1', tempC: 27.4, minC: 24, maxC: 38,
      rackCount: 4, totalRacks: 5, color: '#a3e635',
    }
    const corridors = [corridor, { ...corridor, id: 'a2', label: 'Hall A · Cold aisle (South)', tempC: 22.1 }]
    for (const metric of ['ambient', 'peak'] as const) {
      const html = render({ metric, domain: metric === 'peak' ? chipDomain : makeModel().domain, corridors })
      expect(html).toContain('Cold corridors (2)')
      expect(html).toContain('Hall A · Cold aisle (North)')
      expect(html).toContain('27.4°C')
      expect(html).toContain('22.1°C')
      expect(html).toContain('title="Hall A · Cold aisle (North) · median of 4 of 5 racks · 24.0–38.0°C"')
    }
  })
})
