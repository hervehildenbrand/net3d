import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, test } from 'vitest'
import { FIXED_POWER_DOMAIN, type SitePowerTelemetry } from '@net3d/shared'
import type { SiteCable, SiteDevice, SitePower, SiteRack } from '../hooks/useSiteDetail'
import { SitePowerLegend } from './SitePowerLegend'

function dev(overrides: Partial<SiteDevice> = {}): SiteDevice {
  return {
    id: 'd1',
    name: 'srv-1',
    position: 1,
    face: 'FRONT',
    roleName: 'server',
    roleColor: '2196f3',
    uHeight: 1,
    model: 'm',
    manufacturer: 'mf',
    isFullDepth: true,
    status: 'active',
    ...overrides,
  }
}

const SAMPLE_SITE_POWER: SitePowerTelemetry = {
  site: 'dc1',
  collectedAt: '2026-12-04T21:00:00.000Z',
  totalPowerW: 143950,
  legAW: 74000,
  legBW: 69950,
  imbalance: 0.028,
  monitoredRackCount: 2,
  pduCount: 6,
  measuredDeviceCount: 4,
  racks: {
    cabinet_1: {
      rackName: 'cabinet_1',
      totalPowerW: 8694.8,
      apparentPowerVA: 8900,
      legAW: 4400,
      legBW: 4294.8,
      imbalance: 0.012,
      maxBreakerCurrentA: 10.2,
      breakerTripped: true,
      pduCount: 4,
      pdus: [],
      source: 'pdu',
      measuredDevicePowerW: 180,
      measuredDeviceCount: 2,
    },
    cabinet_33: {
      rackName: 'cabinet_33',
      totalPowerW: 238.6,
      apparentPowerVA: 250,
      legAW: 120,
      legBW: 118.6,
      imbalance: 0.006,
      maxBreakerCurrentA: 0.6,
      breakerTripped: false,
      pduCount: 2,
      pdus: [],
      source: 'pdu',
      measuredDevicePowerW: 177,
      measuredDeviceCount: 2,
    },
  },
  pdus: {},
  devices: {},
}

const RACKS: SiteRack[] = [
  { id: 'r1', name: 'cabinet_1', uHeight: 42, location: 'hall_2', devices: [] },
  { id: 'r2', name: 'cabinet_33', uHeight: 42, location: 'hall_4', devices: [] },
  { id: 'r3', name: 'cabinet_25', uHeight: 42, location: 'hall_2', devices: [] },
]

function makeFeed(id: string, name: string, panelName: string, rackName: string): SitePower['feeds'][number] {
  return {
    id,
    name,
    status: 'active',
    voltage: 230,
    amperage: 32,
    phase: '3-phase',
    supply: 'ac',
    type: 'primary',
    maxUtilization: 80,
    panelName,
    rackName,
  }
}

function renderLegend(props: Parameters<typeof SitePowerLegend>[0]): string {
  const qc = new QueryClient()
  try {
    return renderToStaticMarkup(
      createElement(QueryClientProvider, { client: qc }, createElement(SitePowerLegend, props)),
    )
  } finally {
    qc.clear()
  }
}

describe('SitePowerLegend', () => {
  test('test_SitePowerLegend_withLiveData_rendersTotalKwBalanceRoomsAndTopRacks', () => {
    const qc = new QueryClient()
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(SitePowerLegend, {
          siteName: 'dc1',
          sitePower: SAMPLE_SITE_POWER,
          racks: RACKS,
          scale: 'fixed',
          domain: FIXED_POWER_DOMAIN,
          focusedRoom: null,
          onScaleChange: () => {},
          onSelectRoom: () => {},
          onSelectRack: () => {},
        }),
      ),
    )
    expect(html).toContain('143.9 kW')
    expect(html).toContain('hall_2')
    expect(html).toContain('hall_4')
    expect(html).toContain('cabinet_1')
    expect(html).toContain('8.69 kW')
    expect(html).toContain('TRIP')
    expect(html).toContain('2/3 racks')
    expect(html).toContain('6 PDUs')
    expect(html).toContain('4 devices')
    qc.clear()
  })

  test('test_SitePowerLegend_withNoData_rendersEmptyCoverageNotice', () => {
    const qc = new QueryClient()
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(SitePowerLegend, {
          siteName: 'unknown',
          sitePower: undefined,
          racks: RACKS,
          scale: 'fixed',
          domain: FIXED_POWER_DOMAIN,
          focusedRoom: null,
          onScaleChange: () => {},
          onSelectRoom: () => {},
          onSelectRack: () => {},
        }),
      ),
    )
    expect(html).toContain('No power telemetry reported')
    qc.clear()
  })

  test('test_SitePowerLegend_zeroWattTrippedBreaker_stillDisplaysTripAlert', () => {
    const qc = new QueryClient()
    const trippedSite: SitePowerTelemetry = {
      ...SAMPLE_SITE_POWER,
      totalPowerW: 0,
      legAW: 0,
      legBW: 0,
      monitoredRackCount: 1,
      racks: {
        cabinet_1: {
          ...SAMPLE_SITE_POWER.racks.cabinet_1!,
          totalPowerW: 0,
          legAW: 0,
          legBW: 0,
          breakerTripped: true,
        },
      },
    }
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(SitePowerLegend, {
          siteName: 'dc1',
          sitePower: trippedSite,
          racks: RACKS,
          scale: 'fixed',
          domain: FIXED_POWER_DOMAIN,
          focusedRoom: null,
          onScaleChange: () => {},
          onSelectRoom: () => {},
          onSelectRack: () => {},
        }),
      ),
    )
    expect(html).toContain('cabinet_1')
    expect(html).toContain('TRIP')
    qc.clear()
  })

  test('test_SitePowerLegend_livePlusInfra_mergesBalanceSpecCountsAnd3dFeedsToggle', () => {
    const racksWithPdus: SiteRack[] = [
      {
        id: 'r1',
        name: 'cabinet_1',
        uHeight: 42,
        location: 'hall_2',
        devices: [
          dev({ id: 'pa1', name: 'cabinet_1-pdu-A', roleName: 'PDU', position: null }),
          dev({ id: 'pb1', name: 'cabinet_1-pdu-B', roleName: 'PDU', position: null }),
        ],
      },
      {
        id: 'r2',
        name: 'cabinet_33',
        uHeight: 42,
        location: 'hall_4',
        devices: [
          dev({ id: 'pa2', name: 'cabinet_33-pdu-A', roleName: 'PDU', position: null }),
          dev({ id: 'pb2', name: 'cabinet_33-pdu-B', roleName: 'PDU', position: null }),
        ],
      },
    ]
    const power: SitePower = {
      panels: [
        { id: 'p1', name: 'PANEL-A', location: null },
        { id: 'p2', name: 'PANEL-B', location: null },
      ],
      feeds: [
        makeFeed('f1', 'cabinet_1-feed-A', 'PANEL-A', 'cabinet_1'),
        makeFeed('f2', 'cabinet_1-feed-B', 'PANEL-B', 'cabinet_1'),
        makeFeed('f3', 'cabinet_33-feed-A', 'PANEL-A', 'cabinet_33'),
        makeFeed('f4', 'cabinet_33-feed-B', 'PANEL-B', 'cabinet_33'),
      ],
    }

    const html = renderLegend({
      siteName: 'dc1',
      sitePower: SAMPLE_SITE_POWER,
      powerTelemetryAvailable: true,
      racks: racksWithPdus,
      power,
      scale: 'fixed',
      domain: FIXED_POWER_DOMAIN,
      focusedRoom: null,
      feedsVisible: true,
      onToggleFeeds: () => {},
      onScaleChange: () => {},
      onSelectRoom: () => {},
      onSelectRack: () => {},
    })

    expect(html.match(/balanced/g)?.length).toBe(1)
    expect(html).toContain('143.9 kW')
    expect(html).toContain('230V 3-phase · 32A')
    expect(html).toContain('2 panels · 4 feeds · 4 PDUs')
    expect(html).toContain('A/B Feeds')
    expect(html).toContain('3D feeds')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('Click a panel in 3D to trace its power chain')
    expect(html).not.toContain('Power Load (Live)')
    expect(html).not.toContain('Power (A/B redundant)')
  })

  test('test_SitePowerLegend_prodPdusWithoutPanels_omitsZeroCountsAndDeadPanelHint', () => {
    const prodRacks: SiteRack[] = [
      {
        id: 'r1',
        name: 'cabinet_1',
        uHeight: 42,
        location: 'hall_2',
        devices: [
          dev({ id: 'p1', name: 'pdu401', roleName: 'pdu', position: null }),
          dev({ id: 'p2', name: 'pdu402', roleName: 'pdu', position: null }),
        ],
      },
    ]

    const html = renderLegend({
      siteName: 'dc1',
      sitePower: SAMPLE_SITE_POWER,
      powerTelemetryAvailable: true,
      racks: prodRacks,
      power: { panels: [], feeds: [] },
      scale: 'fixed',
      domain: FIXED_POWER_DOMAIN,
      focusedRoom: null,
      feedsVisible: true,
      onToggleFeeds: () => {},
      onScaleChange: () => {},
      onSelectRoom: () => {},
      onSelectRack: () => {},
    })

    expect(html).toContain('2 vertical PDUs')
    expect(html).toContain('3D feeds')
    expect(html).not.toContain('0 panels')
    expect(html).not.toContain('0 feeds')
    expect(html).not.toContain('Click a panel')
  })

  test('test_SitePowerLegend_netboxOnlyNoPrometheus_rendersStaticLoadSpecAndChainWithoutLiveControls', () => {
    const netboxRacks: SiteRack[] = [
      {
        id: 'r1',
        name: 'AMS1-SRV-01',
        uHeight: 42,
        location: null,
        devices: [
          dev({ id: 's1', name: 'srv1', position: 1, specs: { powerDrawW: 2400 } }),
          dev({ id: 'pa', name: 'AMS1-SRV-01-pdu-A', roleName: 'PDU', position: null }),
          dev({ id: 'pb', name: 'AMS1-SRV-01-pdu-B', roleName: 'PDU', position: null }),
        ],
      },
      {
        id: 'r2',
        name: 'AMS1-SRV-02',
        uHeight: 42,
        location: null,
        devices: [],
      },
    ]
    const cables: SiteCable[] = [
      {
        id: 'c1',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'PSU1', deviceName: 'srv1', rackName: 'AMS1-SRV-01', ifaceType: null },
        b: { kind: 'device', name: 'O1', deviceName: 'AMS1-SRV-01-pdu-A', rackName: 'AMS1-SRV-01', ifaceType: null },
      },
      {
        id: 'c2',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'PSU2', deviceName: 'srv1', rackName: 'AMS1-SRV-01', ifaceType: null },
        b: { kind: 'device', name: 'O1', deviceName: 'AMS1-SRV-01-pdu-B', rackName: 'AMS1-SRV-01', ifaceType: null },
      },
    ]
    const power: SitePower = {
      panels: [
        { id: 'p1', name: 'PANEL-A', location: null },
        { id: 'p2', name: 'PANEL-B', location: null },
      ],
      feeds: [
        makeFeed('f1', 'AMS1-SRV-01-feed-A', 'PANEL-A', 'AMS1-SRV-01'),
        makeFeed('f2', 'AMS1-SRV-01-feed-B', 'PANEL-B', 'AMS1-SRV-01'),
      ],
    }

    const html = renderLegend({
      siteName: 'AMS1',
      sitePower: undefined,
      powerTelemetryAvailable: false,
      racks: netboxRacks,
      power,
      cables,
      scale: 'fixed',
      domain: FIXED_POWER_DOMAIN,
      focusedRoom: null,
      feedsVisible: true,
      onToggleFeeds: () => {},
      chain: { sourceName: 'PANEL-A', rackCount: 2, deviceCount: 5 },
      onClearChain: () => {},
      onScaleChange: () => {},
      onSelectRoom: () => {},
      onSelectRack: () => {},
    })

    expect(html).toContain('2.40 kW')
    expect(html).toContain('rated')
    expect(html).toContain('balanced')
    expect(html).toContain('230V 3-phase · 32A')
    expect(html).toContain('2 panels · 2 feeds · 2 PDUs')
    expect(html).toContain('racks fed')
    expect(html).toContain('⚡ PANEL-A')
    expect(html).toContain('2 racks fed')
    expect(html).toContain('5 devices affected')
    expect(html).toContain('clear')
    expect(html).not.toContain('Fixed (0–10 kW)')
    expect(html).not.toContain('Relative')
    expect(html).not.toContain('Rooms / Decks')
    expect(html).not.toContain('Top Loaded Racks')
    expect(html).not.toContain('Site power trend')
    expect(html).not.toContain('3D feeds')
  })

  test('test_SitePowerLegend_prometheusZeroMonitoredWithNetboxPdus_showsEmptyTelemetryAndStaticInfra', () => {
    const racksWithPdus: SiteRack[] = [
      {
        id: 'r1',
        name: 'cabinet_1',
        uHeight: 42,
        location: null,
        devices: [dev({ id: 'pa', name: 'cabinet_1-pdu-A', roleName: 'PDU', position: null })],
      },
    ]
    const power: SitePower = {
      panels: [{ id: 'p1', name: 'PANEL-A', location: null }],
      feeds: [],
    }

    const html = renderLegend({
      siteName: 'dc1',
      sitePower: undefined,
      powerTelemetryAvailable: true,
      racks: racksWithPdus,
      power,
      scale: 'fixed',
      domain: FIXED_POWER_DOMAIN,
      focusedRoom: null,
      feedsVisible: true,
      onToggleFeeds: () => {},
      onScaleChange: () => {},
      onSelectRoom: () => {},
      onSelectRack: () => {},
    })

    expect(html).toContain('No power telemetry reported for this site')
    expect(html).toContain('A/B Feeds')
    expect(html).toContain('3D feeds')
  })

  test('test_SitePowerLegend_feedsHidden_omitsPanelTraceHintAndMarksToggleUnpressed', () => {
    const racksWithPdus: SiteRack[] = [
      {
        id: 'r1',
        name: 'cabinet_1',
        uHeight: 42,
        location: null,
        devices: [dev({ id: 'pa', name: 'cabinet_1-pdu-A', roleName: 'PDU', position: null })],
      },
    ]
    const power: SitePower = {
      panels: [{ id: 'p1', name: 'PANEL-A', location: null }],
      feeds: [],
    }

    const html = renderLegend({
      siteName: 'dc1',
      sitePower: SAMPLE_SITE_POWER,
      powerTelemetryAvailable: true,
      racks: racksWithPdus,
      power,
      scale: 'fixed',
      domain: FIXED_POWER_DOMAIN,
      focusedRoom: null,
      feedsVisible: false,
      onToggleFeeds: () => {},
      chain: null,
      onScaleChange: () => {},
      onSelectRoom: () => {},
      onSelectRack: () => {},
    })

    expect(html).toContain('3D feeds')
    expect(html).toContain('aria-pressed="false"')
    expect(html).not.toContain('Click a panel')
  })

  test('test_SitePowerLegend_deviceLivePowerAndZeroWattTripped_doNotMixStaticRatedWatts', () => {
    const racksWithRated: SiteRack[] = [
      {
        id: 'r1',
        name: 'cabinet_1',
        uHeight: 42,
        location: 'hall_2',
        devices: [
          dev({ id: 's1', name: 'srv1', position: 1, specs: { powerDrawW: 1200 } }),
          dev({ id: 'pa', name: 'cabinet_1-pdu-A', roleName: 'PDU', position: null }),
          dev({ id: 'pb', name: 'cabinet_1-pdu-B', roleName: 'PDU', position: null }),
        ],
      },
    ]
    const cords: SiteCable[] = [
      {
        id: 'c1',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'PSU1', deviceName: 'srv1', rackName: 'cabinet_1', ifaceType: null },
        b: { kind: 'device', name: 'O1', deviceName: 'cabinet_1-pdu-A', rackName: 'cabinet_1', ifaceType: null },
      },
      {
        id: 'c2',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'PSU2', deviceName: 'srv1', rackName: 'cabinet_1', ifaceType: null },
        b: { kind: 'device', name: 'O1', deviceName: 'cabinet_1-pdu-B', rackName: 'cabinet_1', ifaceType: null },
      },
    ]

    // 1. Device-only live power (legAW=0, legBW=0): must NOT render static 600 W A/B balance bar under a 5.00 kW live header
    const deviceOnlyLive: SitePowerTelemetry = {
      ...SAMPLE_SITE_POWER,
      totalPowerW: 5000,
      legAW: 0,
      legBW: 0,
      imbalance: 0,
      monitoredRackCount: 1,
      pduCount: 0,
      measuredDeviceCount: 2,
      racks: {
        cabinet_1: {
          ...SAMPLE_SITE_POWER.racks.cabinet_1!,
          totalPowerW: 5000,
          legAW: 0,
          legBW: 0,
          breakerTripped: false,
          pduCount: 0,
          source: 'devices',
        },
      },
    }
    const devHtml = renderLegend({
      siteName: 'dc1',
      sitePower: deviceOnlyLive,
      powerTelemetryAvailable: true,
      racks: racksWithRated,
      cables: cords,
      scale: 'fixed',
      domain: FIXED_POWER_DOMAIN,
      focusedRoom: null,
      onScaleChange: () => {},
      onSelectRoom: () => {},
      onSelectRack: () => {},
    })
    expect(devHtml).toContain('5.00 kW')
    expect(devHtml).toContain('Site power trend')
    expect(devHtml).toContain('>live<')
    expect(devHtml).not.toContain('600 W')
    expect(devHtml).not.toContain('balanced')
    expect(devHtml).toContain('Feed A')
    expect(devHtml).toContain('Feed B')

    // 2. Monitored 0 W tripped breaker site: must NOT fall back to static 'rated' 1.20 kW
    const trippedZeroLive: SitePowerTelemetry = {
      ...SAMPLE_SITE_POWER,
      totalPowerW: 0,
      legAW: 0,
      legBW: 0,
      monitoredRackCount: 1,
      racks: {
        cabinet_1: {
          ...SAMPLE_SITE_POWER.racks.cabinet_1!,
          totalPowerW: 0,
          legAW: 0,
          legBW: 0,
          breakerTripped: true,
        },
      },
    }
    const trippedHtml = renderLegend({
      siteName: 'dc1',
      sitePower: trippedZeroLive,
      powerTelemetryAvailable: true,
      racks: racksWithRated,
      cables: cords,
      scale: 'fixed',
      domain: FIXED_POWER_DOMAIN,
      focusedRoom: null,
      onScaleChange: () => {},
      onSelectRoom: () => {},
      onSelectRack: () => {},
    })
    expect(trippedHtml).toContain('TRIP')
    expect(trippedHtml).not.toContain('>rated<')
    expect(trippedHtml).not.toContain('1.20 kW')
  })
})
