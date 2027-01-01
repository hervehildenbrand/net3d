import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { BgpExternalStub, CircuitGroup, CircuitLive, CollectorEventsPage, SiteDevicesTelemetry, SiteTelemetry } from '@net3d/shared'
import { telemetryEventsQueryOptions } from '../hooks/useTelemetryEvents'
import type { Site } from '../hooks/useSites'
import type { SiteCable, SiteRack } from '../hooks/useSiteDetail'
import { summarizeSiteTelemetry } from '../lib/siteTelemetry'
import { isRelevantSiteEvent, SiteLivePanel } from './SiteLivePanel'

const SITES: Site[] = [
  { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, region: 'EMEA', status: 'active', physicalAddress: null, facility: null, role: 'compute', rackCount: 2, deviceCount: 3, hasActiveDevices: null },
  { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, region: 'EMEA', status: 'active', physicalAddress: null, facility: null, role: 'compute', rackCount: 2, deviceCount: 3, hasActiveDevices: null },
]

const RACKS: SiteRack[] = [
  {
    id: 'r-net',
    name: 'AMS1-NET-01',
    uHeight: 42,
    location: 'network-core',
    devices: [
      { id: 'd1', name: 'ams1-cr-01', position: 40, face: 'FRONT', roleName: 'core-router', roleColor: 'dc2626', uHeight: 2, model: 'PTX', manufacturer: 'Juniper', isFullDepth: true, status: 'active', specs: { powerDrawW: 1500 } },
    ],
  },
  {
    id: 'r-srv',
    name: 'AMS1-SRV-01',
    uHeight: 42,
    location: 'server-hall-1',
    devices: [
      { id: 'd2', name: 'ams1-lf-01', position: 42, face: 'FRONT', roleName: 'leaf', roleColor: '2563eb', uHeight: 1, model: '7050SX', manufacturer: 'Arista', isFullDepth: false, status: 'active', specs: { powerDrawW: 400 } },
    ],
  },
]

const CABLES: SiteCable[] = [
  {
    id: 'c-int',
    type: 'smf',
    status: 'CONNECTED',
    color: '',
    a: { kind: 'device', name: 'et-0/0/1', deviceName: 'ams1-cr-01', rackName: 'AMS1-NET-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
    b: { kind: 'device', name: 'Ethernet49', deviceName: 'ams1-lf-01', rackName: 'AMS1-SRV-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
  },
  {
    id: 'c-dc',
    type: 'smf',
    status: 'CONNECTED',
    color: '',
    a: { kind: 'device', name: 'et-0/0/0', deviceName: 'ams1-cr-01', rackName: 'AMS1-NET-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
    b: { kind: 'circuit', name: 'CID-FRA-1', deviceName: null, rackName: null, ifaceType: null },
  },
]

const GROUPS: CircuitGroup[] = [
  {
    siteA: 'AMS1',
    siteZ: 'FRA1',
    count: 1,
    circuitIds: ['101'],
    maxCommitRate: 100_000_000,
    circuits: [
      { id: '101', cid: 'CID-FRA-1', provider: 'Telia', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null },
    ],
  },
]

const TEL: SiteTelemetry = {
  devices: {
    'ams1-cr-01': {
      'et-0/0/1': { rxBps: 24e9, txBps: 36e9, capacityBps: 100e9, stale: false, rxErrorsRate: 3.2 },
    },
  },
}

const CIRCUIT_LIVE = new Map<string, CircuitLive>([
  [
    'CID-FRA-1',
    {
      pct: 48,
      bps: 48e9,
      stale: false,
      dirs: { AMS1: { bps: 48e9, pct: 48 }, FRA1: { bps: 20e9, pct: 20 } },
    },
  ],
])

function makeProps(
  overrides: Partial<ComponentProps<typeof SiteLivePanel>> = {},
): ComponentProps<typeof SiteLivePanel> {
  const summary = summarizeSiteTelemetry({
    siteName: 'AMS1',
    sites: SITES,
    racks: RACKS,
    cables: CABLES,
    lldpSegments: [],
    circuitGroups: GROUPS,
    circuitLive: overrides.telemetryAvailable === false ? undefined : CIRCUIT_LIVE,
    telemetry: overrides.telemetryAvailable === false ? undefined : TEL,
  })
  return {
    racks: RACKS,
    summary,
    open: true,
    onToggleOpen: vi.fn(),
    telemetryAvailable: true,
    historyAvailable: true,
    cableColorMode: 'live',
    onCableColorMode: vi.fn(),
    colorMode: 'none',
    onColorMode: vi.fn(),
    highlightedRoles: new Set(),
    onToggleRole: vi.fn(),
    onClearRoles: vi.fn(),
    specsMetric: null,
    onSpecsMetric: vi.fn(),
    subnets: [],
    dcLinksVisible: true,
    onToggleDcLinks: vi.fn(),
    internalLinksVisible: true,
    onToggleInternalLinks: vi.fn(),
    bgpVisible: false,
    onToggleBgp: vi.fn(),
    hoveredRackId: null,
    onHoverRack: vi.fn(),
    hoveredSiteLinkKey: null,
    onHoverSiteLink: vi.fn(),
    selectedSiteInternalKey: null,
    onSelectInternalLink: vi.fn(),
    onSelectDcLink: vi.fn(),
    onSelectBgpStub: vi.fn(),
    onSelectRack: vi.fn(),
    onJumpToSite: vi.fn(),
    ...overrides,
  }
}

function renderPanel(props: ComponentProps<typeof SiteLivePanel>, eventsPage?: CollectorEventsPage) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (eventsPage) {
    qc.setQueryData(telemetryEventsQueryOptions('netbox', 80).queryKey, eventsPage)
  }
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(SiteLivePanel, props)),
  )
}

describe('SiteLivePanel', () => {
  test('test_SiteLivePanel_dualOverviewDefault_showsBothDcLinksAndInternalTrafficAtZeroClicks', () => {
    const html = renderPanel(makeProps())
    expect(html).toContain('AMS1')
    expect(html).toContain('DC')
    expect(html).toContain('FRA1')
    expect(html).toContain('48')
    expect(html).toContain('network-core')
    expect(html).toContain('server-hall-1')
    expect(html).toContain('AMS1-NET-01')
    expect(html).toContain('36')
  })

  test('test_SiteLivePanel_telemetryOff_hidesLiveBannerAndLiveModeWhileKeepingStaticLinks', () => {
    const html = renderPanel(makeProps({ telemetryAvailable: false, cableColorMode: 'medium' }))
    expect(html).not.toContain('waiting for telemetry')
    expect(html).not.toContain('>live<')
    expect(html).toContain('FRA1')
    expect(html).toContain('AMS1-NET-01')
    expect(html).toContain('medium')
  })

  test('test_SiteLivePanel_collapsedState_rendersCompactDualRatePill', () => {
    const html = renderPanel(makeProps({ open: false }))
    expect(html).toContain('AMS1')
    expect(html).toContain('DC')
    expect(html).toContain('Int')
  })

  test('test_SiteLivePanel_selectedInternalTrunk_rendersMemberCablesHistoryAndRackJumpButtons', () => {
    const html = renderPanel(
      makeProps({
        initialTab: 'internal',
        selectedSiteInternalKey: 'int:AMS1-NET-01|AMS1-SRV-01',
      }),
    )
    expect(html).toContain('ams1-cr-01:et-0/0/1')
    expect(html).toContain('ams1-lf-01:Ethernet49')
    expect(html).toContain('Open AMS1-NET-01')
    expect(html).toContain('Open AMS1-SRV-01')
    expect(html).toContain('Traffic History')
  })

  test('test_SiteLivePanel_racksTab_listsRoomsAndBorderRackBadge', () => {
    const html = renderPanel(makeProps({ initialTab: 'racks' }))
    expect(html).toContain('network-core')
    expect(html).toContain('server-hall-1')
    expect(html).toContain('DC BORDER')
    expect(html).toContain('AMS1-NET-01')
  })

  test('test_SiteLivePanel_twoTierAlerts_distinguishesCrimsonDownFromWarmOrangeErrorAndScrub', () => {
    const downCircuitLive = new Map<string, CircuitLive>([
      [
        'CID-FRA-1',
        {
          pct: 0,
          bps: 0,
          stale: false,
          dirs: { AMS1: { bps: 0, pct: 0 }, FRA1: { bps: 0, pct: 0 } },
          health: {
            severity: 'crit',
            alerts: ['Port DOWN'],
            mtuMismatch: false,
            ends: [
              {
                site: 'AMS1',
                device: 'ams1-cr-01',
                iface: 'et-0/0/0',
                operState: 'DOWN',
                adminState: 'UP',
                capacityBps: 100e9,
                rxBps: 0,
                txBps: 0,
                stale: false,
                rxPps: 0,
                txPps: 0,
                avgRxPktBytes: null,
                avgTxPktBytes: null,
                rxErrors: 0,
                txErrors: 0,
                rxDiscards: 0,
                txDiscards: 0,
                rxErrorsRate: 0,
                txErrorsRate: 0,
                rxDiscardsRate: 0,
                txDiscardsRate: 0,
                carrierTransitions: 1,
                mtu: 9192,
                optic: null,
              },
            ],
          },
        },
      ],
    ])
    const scrubBgp: BgpExternalStub[] = [
      {
        id: 'ams1:scrub:64400',
        site: 'AMS1',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        asns: [64400],
        routers: ['ams1-cr-01'],
        interfaces: [],
        ipv4: null,
        ipv6: null,
        sessionsUp: 1,
        sessionsTotal: 1,
        stale: false,
        scrubActive: true,
        live: { rxBps: 5e9, txBps: 100e6, capacityBps: 10e9, stale: false },
        links: [],
        exchanges: [],
        sessions: [],
      },
    ]
    const summary = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: RACKS,
      cables: CABLES,
      lldpSegments: [],
      circuitGroups: GROUPS,
      circuitLive: downCircuitLive,
      telemetry: TEL,
      bgpStubs: scrubBgp,
    })

    const allHtml = renderPanel(makeProps({ summary }))
    // DOWN DC link uses crimson DOWN pill; erroring internal trunk & SCRUB use warm orange tint
    expect(allHtml).toContain('link-down-blink-pill')
    expect(allHtml).toContain('⚠ DOWN')
    expect(allHtml).toContain('background:#fff7ed')
    expect(allHtml).toContain('#ea580c')

    const dcHtml = renderPanel(makeProps({ summary, initialTab: 'dc' }))
    expect(dcHtml).toContain('SCRUB-NET')
    expect(dcHtml).toContain('link-error-pulse-pill')
    expect(dcHtml).toContain('⚠ SCRUB')
  })

  test('test_SiteLivePanel_warnOnlyDc_rendersStaticAmberNoPulse_andBgpErrorShowsSummary', () => {
    const warnCircuitLive = new Map<string, CircuitLive>([
      [
        'CID-FRA-1',
        {
          pct: 15,
          bps: 15e9,
          stale: false,
          dirs: { AMS1: { bps: 15e9, pct: 15 }, FRA1: { bps: 10e9, pct: 10 } },
          health: {
            severity: 'warn',
            alerts: ['ams1-cr-01:et-0/0/0 RX low warning'],
            mtuMismatch: false,
            ends: [
              {
                site: 'AMS1',
                device: 'ams1-cr-01',
                iface: 'et-0/0/0',
                operState: 'UP',
                adminState: 'UP',
                capacityBps: 100e9,
                rxBps: 10e9,
                txBps: 15e9,
                stale: false,
                rxPps: 1e6,
                txPps: 1e6,
                avgRxPktBytes: 1000,
                avgTxPktBytes: 1000,
                rxErrors: 0,
                txErrors: 0,
                rxDiscards: 0,
                txDiscards: 0,
                rxErrorsRate: 0,
                txErrorsRate: 0,
                rxDiscardsRate: 0,
                txDiscardsRate: 0,
                carrierTransitions: 0,
                mtu: 9192,
                optic: {
                  pmd: '100GBASE-LR4',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -11.0,
                  rxMaxDbm: -10.8,
                  txMinDbm: 0,
                  txMaxDbm: 0,
                  rxLos: false,
                  txFault: false,
                  alarms: ['rx-low-warn'],
                  severity: 'warn',
                },
              },
            ],
          },
        },
      ],
    ])
    const warnOnlySummary = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: RACKS,
      cables: CABLES,
      lldpSegments: [],
      circuitGroups: GROUPS,
      circuitLive: warnCircuitLive,
      telemetry: undefined,
    })

    // Warn-only DC link uses static amber (#d97706) with NO blink/pulse classes anywhere
    const openWarnHtml = renderPanel(makeProps({ summary: warnOnlySummary }))
    expect(openWarnHtml).toContain('#d97706')
    expect(openWarnHtml).not.toContain('link-error-pulse-cell')
    expect(openWarnHtml).not.toContain('link-error-pulse-pill')
    expect(openWarnHtml).not.toContain('link-down-blink-pill')

    const collapsedWarnHtml = renderPanel(makeProps({ summary: warnOnlySummary, open: false }))
    expect(collapsedWarnHtml).toContain('#d97706')
    expect(collapsedWarnHtml).not.toContain('link-error-pulse-cell')
    expect(collapsedWarnHtml).not.toContain('link-down-blink-pill')

    // Non-scrub BGP error alert renders explicit err summary in External BGP overview banner
    const bgpErrStub: BgpExternalStub[] = [
      {
        id: 'ams1:transit:1299',
        site: 'AMS1',
        category: 'transit',
        label: 'Arelion',
        asn: 1299,
        asns: [1299],
        routers: ['ams1-cr-01'],
        interfaces: ['ams1-cr-01:et-0/0/9'],
        ipv4: null,
        ipv6: null,
        sessionsUp: 1,
        sessionsTotal: 1,
        stale: false,
        scrubActive: false,
        live: { rxBps: 5e9, txBps: 1e9, capacityBps: 100e9, stale: false },
        links: [
          {
            router: 'ams1-cr-01',
            interface: 'et-0/0/9',
            description: null,
            operState: 'UP',
            adminState: 'UP',
            capacityBps: 100e9,
            rxBps: 5e9,
            txBps: 1e9,
            stale: false,
            health: {
              rxPps: 1000,
              txPps: 1000,
              avgRxPktBytes: 500,
              avgTxPktBytes: 500,
              rxErrors: 10,
              txErrors: 0,
              rxDiscards: 0,
              txDiscards: 0,
              rxErrorsRate: 2.5,
              txErrorsRate: 0,
              rxDiscardsRate: 0,
              txDiscardsRate: 0,
              carrierTransitions: 0,
              mtu: 1514,
              optic: null,
            },
          },
        ],
        exchanges: [],
        sessions: [],
      },
    ]
    const bgpErrSummary = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: RACKS,
      cables: CABLES,
      lldpSegments: [],
      circuitGroups: GROUPS,
      circuitLive: CIRCUIT_LIVE,
      telemetry: undefined,
      bgpStubs: bgpErrStub,
    })
    const bgpErrHtml = renderPanel(makeProps({ summary: bgpErrSummary }))
    expect(bgpErrHtml).toContain('⚠ 1 err')
  })

  test('test_SiteLivePanel_internalDownDiscardsAndStaleDevice_rendersExpectedTierBadges', () => {
    // 1. Internal DOWN trunk (e.g. spine uplink down) + stale OOB device in rack
    const downTel: SiteTelemetry = {
      devices: {
        'ams1-cr-01': {
          'et-0/0/1': { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, operState: 'DOWN' },
        },
        'ams1-lf-01': {
          Ethernet49: { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, operState: 'NOT_PRESENT' },
        },
      },
    }
    const downSummary = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: RACKS,
      cables: CABLES,
      lldpSegments: [],
      circuitGroups: GROUPS,
      circuitLive: CIRCUIT_LIVE,
      telemetry: downTel,
    })
    const staleDevices = {
      devices: {
        'ams1-lf-01': { stale: true },
      },
    }

    const allHtml = renderPanel(makeProps({ summary: downSummary, deviceTelemetry: staleDevices }))
    expect(allHtml).toContain('⚠ 1 down')
    expect(allHtml).toContain('link-down-blink-pill')
    expect(allHtml).toContain('1 device stale')

    const collapsedHtml = renderPanel(makeProps({ summary: downSummary, open: false, deviceTelemetry: staleDevices }))
    expect(collapsedHtml).toContain('link-down-blink-pill')

    const racksHtml = renderPanel(makeProps({ summary: downSummary, initialTab: 'racks', deviceTelemetry: staleDevices }))
    expect(racksHtml).toContain('1 STALE')
    expect(racksHtml).toContain('⚠ 1 DOWN')

    // 2. Active discards only -> static amber without any blink/pulse classes
    const discTel: SiteTelemetry = {
      devices: {
        'ams1-cr-01': {
          'et-0/0/1': { rxBps: 1e9, txBps: 2e9, capacityBps: 100e9, stale: false, txDiscardsRate: 953 },
        },
      },
    }
    const discSummary = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: RACKS,
      cables: CABLES,
      lldpSegments: [],
      circuitGroups: GROUPS,
      circuitLive: CIRCUIT_LIVE,
      telemetry: discTel,
    })
    const discHtml = renderPanel(makeProps({ summary: discSummary }))
    expect(discHtml).toContain('953 disc/s')
    expect(discHtml).toContain('1 disc')
    expect(discHtml).not.toContain('link-down-blink-pill')
    expect(discHtml).not.toContain('link-error-pulse-cell')
    expect(discHtml).not.toContain('link-error-pulse-pill')
  })

  test('test_SiteLivePanel_telemetryAvailable_showsThermalQuickChipAndHidesWhenUnavailable', () => {
    const withTel = renderPanel(
      makeProps({
        telemetryAvailable: true,
        siteThermalActive: true,
        onToggleSiteThermal: vi.fn(),
      }),
    )
    expect(withTel).toContain('Toggle 3D thermal plume heatmap')
    expect(withTel).toContain('>Thermal<')

    const noTel = renderPanel(
      makeProps({
        telemetryAvailable: false,
        siteThermalActive: false,
        onToggleSiteThermal: vi.fn(),
      }),
    )
    expect(noTel).not.toContain('Toggle 3D thermal plume heatmap')
  })

  test('test_SiteLivePanel_thermalColorMode_doesNotRenderContradictoryLegacyThermalLegend', () => {
    const html = renderPanel(makeProps({ colorMode: 'thermal', initialLayersOpen: true }))
    expect(html).not.toContain('peak chassis temp (grey = no sensor)')
  })

  test('test_SiteLivePanel_powerTelemetryAvailable_showsPowerLensChipSiteKwAndRackKw', () => {
    const sitePower = {
      site: 'dc1',
      collectedAt: '2026-12-04T21:00:00.000Z',
      totalPowerW: 143960,
      legAW: 74000,
      legBW: 69960,
      imbalance: 0.028,
      monitoredRackCount: 1,
      pduCount: 4,
      measuredDeviceCount: 2,
      racks: {
        'AMS1-NET-01': {
          rackName: 'AMS1-NET-01',
          totalPowerW: 6773.6,
          apparentPowerVA: 6900,
          legAW: 3500,
          legBW: 3273.6,
          imbalance: 0.033,
          maxBreakerCurrentA: 9.2,
          breakerTripped: false,
          pduCount: 4,
          pdus: [],
          source: 'pdu' as const,
          measuredDevicePowerW: 160,
          measuredDeviceCount: 1,
        },
      },
      pdus: {},
      devices: {},
    }
    const html = renderPanel(
      makeProps({
        telemetryAvailable: false,
        powerTelemetryAvailable: true,
        sitePowerActive: true,
        onToggleSitePower: vi.fn(),
        sitePowerTelemetry: sitePower,
        initialTab: 'racks',
      }),
    )
    expect(html).toContain('Toggle 3D datacenter power view (live load &amp; A/B feeds)')
    expect(html).toContain('144.0 kW')
    expect(html).toContain('6.77 kW')

    const hidden = renderPanel(
      makeProps({
        telemetryAvailable: false,
        powerTelemetryAvailable: false,
        onToggleSitePower: vi.fn(),
      }),
    )
    expect(hidden).not.toContain('Toggle 3D datacenter power view (live load &amp; A/B feeds)')
  })

  test('test_SiteLivePanel_unifiedPowerChip_shownForTelemetryOrInfraAndOmitsOldSplitChips', () => {
    const withTelemetry = renderPanel(
      makeProps({
        telemetryAvailable: false,
        powerTelemetryAvailable: true,
        sitePowerActive: true,
        onToggleSitePower: vi.fn(),
      }),
    )
    expect(withTelemetry).toContain('>Power<')
    expect(withTelemetry).toContain('Toggle 3D datacenter power view (live load &amp; A/B feeds)')
    expect(withTelemetry).not.toContain('>Pwr<')
    expect(withTelemetry).not.toContain('>Load<')

    const netboxInfraOnly = renderPanel(
      makeProps({
        telemetryAvailable: false,
        powerTelemetryAvailable: false,
        sitePowerAvailable: true,
        sitePowerActive: false,
        onToggleSitePower: vi.fn(),
      }),
    )
    expect(netboxInfraOnly).toContain('>Power<')
    expect(netboxInfraOnly).not.toContain('>Pwr<')
    expect(netboxInfraOnly).not.toContain('>Load<')

    const bareSite = renderPanel(
      makeProps({
        telemetryAvailable: false,
        powerTelemetryAvailable: false,
        sitePowerAvailable: false,
        onToggleSitePower: vi.fn(),
      }),
    )
    expect(bareSite).not.toContain('>Power<')
    expect(bareSite).not.toContain('>Pwr<')
    expect(bareSite).not.toContain('>Load<')
  })

  test('test_SiteLivePanel_livePowerWithPrometheus_hidesContradictoryLegacyThermalLegend', () => {
    const html = renderPanel(
      makeProps({
        telemetryAvailable: false,
        powerTelemetryAvailable: true,
        colorMode: 'livePower',
        initialLayersOpen: true,
      }),
    )
    expect(html).not.toContain('live gNMI PSU draw')
  })

  test('test_SiteLivePanel_racksTab_rendersAlarmAndNtpBadgesFromDeviceTelemetry', () => {
    const devTel: SiteDevicesTelemetry = {
      devices: {
        'ams1-cr-01': {
          alarms: [
            {
              id: 'alm-1',
              resource: 'FPC 0',
              severity: 'MAJOR',
              text: 'PEM 0 fault',
              typeId: null,
              timeCreated: null,
              stale: false,
            },
            {
              id: 'alm-2',
              resource: 'Chassis',
              severity: 'MINOR',
              text: 'Backup PEM missing',
              typeId: null,
              timeCreated: null,
              stale: false,
            },
          ],
          ntp: {
            enabled: true,
            synchronized: false,
            stratum: null,
            offsetSeconds: null,
            rootDelaySeconds: null,
            rootDispersionSeconds: null,
            serversTotal: 2,
            serversReachable: 0,
            stale: false,
          },
        },
        'ams1-lf-01': {
          ntp: {
            enabled: true,
            synchronized: null,
            stratum: null,
            offsetSeconds: null,
            rootDelaySeconds: null,
            rootDispersionSeconds: null,
            serversTotal: 2,
            serversReachable: 0,
            stale: false,
          },
        },
      },
    }
    const html = renderPanel(makeProps({ initialTab: 'racks', deviceTelemetry: devTel }))
    expect(html).toContain('2 ALM')
    expect(html).toContain('1 NTP!')
    expect(html.match(/NTP!/g)?.length).toBe(1)

    const configOnlyOnlyTel: SiteDevicesTelemetry = {
      devices: {
        'ams1-lf-01': devTel.devices['ams1-lf-01']!,
      },
    }
    const nullNtpHtml = renderPanel(makeProps({ initialTab: 'racks', deviceTelemetry: configOnlyOnlyTel }))
    expect(nullNtpHtml).not.toContain('NTP!')
  })

  test('test_isRelevantSiteEvent_includesAlarmNtpAndLastConfigChange', () => {
    expect(
      isRelevantSiteEvent({
        seq: 1,
        timestamp: '2026-12-06T12:00:00Z',
        type: 'alarm',
        device: 'ams1-cr-01',
        change: 'appeared',
        to: 'CRITICAL',
      }),
    ).toBe(true)
    expect(
      isRelevantSiteEvent({
        seq: 2,
        timestamp: '2026-12-06T12:01:00Z',
        type: 'ntp',
        device: 'ams1-cr-01',
        change: 'changed',
        field: 'synchronized',
        from: 'true',
        to: 'false',
      }),
    ).toBe(true)
    expect(
      isRelevantSiteEvent({
        seq: 3,
        timestamp: '2026-12-06T12:02:00Z',
        type: 'device',
        device: 'ams1-cr-01',
        change: 'changed',
        field: 'last_config_change',
        to: '2026-12-06T12:02:00Z',
      }),
    ).toBe(true)
    expect(
      isRelevantSiteEvent({
        seq: 4,
        timestamp: '2026-12-06T12:03:00Z',
        type: 'hardware',
        device: 'ams1-cr-01',
        change: 'changed',
        field: 'switchover_ready',
        from: 'true',
        to: 'false',
      }),
    ).toBe(true)
    expect(
      isRelevantSiteEvent({
        seq: 5,
        timestamp: '2026-12-06T12:04:00Z',
        type: 'interface',
        device: 'ams1-cr-01',
        interface: 'et-0/0/0',
        change: 'appeared',
        field: 'oper_state',
        to: 'UP',
      }),
    ).toBe(false)
  })

  test('test_SiteLivePanel_recentEvents_rendersHealthAlarmNtpAndHaDetailsAndSeverityStyles', () => {
    const eventsPage: CollectorEventsPage = {
      oldest: 10,
      newest: 15,
      gap: false,
      events: [
        {
          seq: 10,
          timestamp: '2026-12-06T12:00:00Z',
          type: 'alarm',
          device: 'ams1-cr-01',
          change: 'appeared',
          to: 'CRITICAL',
        },
        {
          seq: 11,
          timestamp: '2026-12-06T12:01:00Z',
          type: 'alarm',
          device: 'ams1-lf-01',
          change: 'appeared',
          to: 'MINOR',
        },
        {
          seq: 12,
          timestamp: '2026-12-06T12:02:00Z',
          type: 'ntp',
          device: 'ams1-cr-01',
          change: 'changed',
          field: 'synchronized',
          from: 'true',
          to: 'false',
        },
        {
          seq: 13,
          timestamp: '2026-12-06T12:03:00Z',
          type: 'ntp',
          device: 'ams1-cr-01',
          change: 'changed',
          field: 'system_peer',
        },
        {
          seq: 14,
          timestamp: '2026-12-06T12:04:00Z',
          type: 'hardware',
          device: 'ams1-cr-01',
          change: 'changed',
          field: 'equipment_mismatch',
          from: 'false',
          to: 'true',
        },
        {
          seq: 15,
          timestamp: '2026-12-06T12:05:00Z',
          type: 'hardware',
          device: 'ams1-cr-01',
          change: 'changed',
          field: 'switchover_ready',
          from: 'true',
          to: 'false',
        },
        {
          seq: 16,
          timestamp: '2026-12-06T12:06:00Z',
          type: 'alarm',
          device: 'ams1-lf-01',
          change: 'appeared',
          field: 'CRITICAL',
          to: 'MINOR',
        },
      ],
    }

    const html = renderPanel(makeProps(), eventsPage)
    expect(html).toContain('Recent Events (7)')
    expect(html).toContain('appeared: CRITICAL')
    expect(html).toContain('appeared: MINOR')
    expect(html).toContain('synchronized: true → false')
    expect(html).toContain('system_peer: changed')
    expect(html).toContain('equipment_mismatch: false → true')
    expect(html).toContain('switchover_ready: true → false')

    // Verify per-severity card backgrounds & colors for each health event type without crossing card boundaries
    const cards = html.split('<div style="background:').slice(1)
    const findCard = (header: string, detailText: string) =>
      cards.find((c) => c.includes(header) && c.includes(detailText))

    const critAlarmCard = findCard('ALARM · ams1-cr-01', 'appeared: CRITICAL')
    expect(critAlarmCard).toBeDefined()
    expect(critAlarmCard).toContain('#fef2f2;border:1px solid #fecaca')
    expect(critAlarmCard).toContain('color:#b91c1c')

    const minorAlarmCard = findCard('ALARM · ams1-lf-01', 'appeared: MINOR')
    expect(minorAlarmCard).toBeDefined()
    expect(minorAlarmCard).toContain('#fffbeb;border:1px solid #fde68a')
    expect(minorAlarmCard).toContain('color:#92400e')

    const ntpUnsyncCard = findCard('NTP · ams1-cr-01', 'synchronized: true → false')
    expect(ntpUnsyncCard).toBeDefined()
    expect(ntpUnsyncCard).toContain('#fffbeb;border:1px solid #fde68a')
    expect(ntpUnsyncCard).toContain('color:#92400e')

    const ntpPeerCard = findCard('NTP · ams1-cr-01', 'system_peer: changed')
    expect(ntpPeerCard).toBeDefined()
    expect(ntpPeerCard).toContain('#f8fafc;')

    const hwMismatchCard = findCard('HARDWARE · ams1-cr-01', 'equipment_mismatch: false → true')
    expect(hwMismatchCard).toBeDefined()
    expect(hwMismatchCard).toContain('#fef2f2;border:1px solid #fecaca')
    expect(hwMismatchCard).toContain('color:#b91c1c')

    const hwSwitchoverCard = findCard('HARDWARE · ams1-cr-01', 'switchover_ready: true → false')
    expect(hwSwitchoverCard).toBeDefined()
    expect(hwSwitchoverCard).toContain('#fffbeb;border:1px solid #fde68a')
    expect(hwSwitchoverCard).toContain('color:#92400e')

    const fieldOnlyAlarmCard = findCard('ALARM · ams1-lf-01', 'CRITICAL: MINOR')
    expect(fieldOnlyAlarmCard).toBeDefined()
    expect(fieldOnlyAlarmCard).toContain('#fffbeb;border:1px solid #fde68a')
    expect(fieldOnlyAlarmCard).toContain('color:#92400e')
  })

  test('test_isRelevantSiteEvent_includesDataPlaneQosPipelineAndForwardingEvents', () => {
    for (const type of ['qos', 'pipeline', 'forwarding'] as const) {
      expect(
        isRelevantSiteEvent({
          seq: 20,
          timestamp: '2026-12-07T12:00:00Z',
          type,
          device: 'ams1-cr-01',
          change: 'changed',
          field: type === 'qos' ? 'pfc_watchdog_detected' : type === 'pipeline' ? 'resource_utilization_pct' : 'aft_state_synced',
          to: type === 'forwarding' ? 'false' : '1',
        }),
      ).toBe(true)
    }
    // Routine startup VRF discovery ('appeared') must not flood the 8-item site journal
    expect(
      isRelevantSiteEvent({
        seq: 21,
        timestamp: '2026-12-07T12:00:00Z',
        type: 'forwarding',
        device: 'ams1-lf-01',
        interface: 'VRF_001',
        change: 'appeared',
      }),
    ).toBe(false)
  })

  test('test_SiteLivePanel_racksTab_rendersDataPlaneFaultBadgeForDataPlaneFaults', () => {
    const devTel: SiteDevicesTelemetry = {
      devices: {
        'ams1-cr-01': {
          forwarding: {
            instances: [],
            vrfCount: 2,
            totalIpv4Entries: 1000,
            totalIpv6Entries: 100,
            totalMplsEntries: null,
            totalNextHops: 10,
            allSynced: false,
            fibAnomalies: 2,
            stale: false,
          },
        },
      },
    }
    const html = renderPanel(makeProps({ initialTab: 'racks', deviceTelemetry: devTel }))
    expect(html).toContain('1 DP!')

    const anomOnlyTel: SiteDevicesTelemetry = {
      devices: {
        'ams1-cr-01': {
          forwarding: {
            instances: [],
            vrfCount: 2,
            totalIpv4Entries: 1000,
            totalIpv6Entries: 100,
            totalMplsEntries: null,
            totalNextHops: 10,
            allSynced: true,
            fibAnomalies: 2,
            stale: false,
          },
        },
      },
    }
    const anomHtml = renderPanel(makeProps({ initialTab: 'racks', deviceTelemetry: anomOnlyTel }))
    expect(anomHtml).not.toContain('DP!')
  })

  test('test_SiteLivePanel_recentEvents_rendersFibAnomaliesAsWarnAndDesyncAsCrit', () => {
    const eventsPage: CollectorEventsPage = {
      oldest: 40,
      newest: 41,
      gap: false,
      events: [
        {
          seq: 40,
          timestamp: '2026-12-08T12:00:00Z',
          type: 'forwarding',
          device: 'ams1-cr-01',
          change: 'changed',
          field: 'fib_anomalies',
          from: '0',
          to: '3',
        },
        {
          seq: 41,
          timestamp: '2026-12-08T12:01:00Z',
          type: 'forwarding',
          device: 'ams1-cr-01',
          change: 'changed',
          field: 'aft_state_synced',
          from: 'true',
          to: 'false',
        },
      ],
    }
    const html = renderPanel(makeProps(), eventsPage)
    const cards = html.split('<div style="background:').slice(1)
    const findCard = (detailText: string) => cards.find((c) => c.includes(detailText))

    const anomCard = findCard('fib_anomalies: 0 → 3')
    expect(anomCard).toBeDefined()
    expect(anomCard).toContain('#fffbeb;border:1px solid #fde68a')
    expect(anomCard).toContain('color:#92400e')

    const desyncCard = findCard('aft_state_synced: true → false')
    expect(desyncCard).toBeDefined()
    expect(desyncCard).toContain('#fef2f2;border:1px solid #fecaca')
    expect(desyncCard).toContain('color:#b91c1c')
  })

  test('test_isRelevantSiteEvent_includesEvpnAndVxlanEvents', () => {
    expect(
      isRelevantSiteEvent({
        seq: 30,
        timestamp: '2026-12-08T12:00:00Z',
        type: 'evpn',
        device: 'ams1-lf-01',
        interface: 'Port-Channel10',
        domain: 'evpn',
        change: 'changed',
        field: 'esi_df',
        from: 'false',
        to: 'true',
      }),
    ).toBe(true)
    expect(
      isRelevantSiteEvent({
        seq: 31,
        timestamp: '2026-12-08T12:00:10Z',
        type: 'vxlan',
        device: 'ams1-lf-01',
        interface: 'Vxlan1',
        domain: 'vxlan',
        change: 'disappeared',
        field: 'vtep_disappeared',
      }),
    ).toBe(true)
  })

  test('test_SiteLivePanel_recentEvents_rendersFabricEvpnAndVxlanEventsAndRackDpBadge', () => {
    const eventsPage: CollectorEventsPage = {
      oldest: 40,
      newest: 41,
      gap: false,
      events: [
        {
          seq: 40,
          timestamp: '2026-12-08T12:00:00Z',
          type: 'evpn',
          device: 'ams1-lf-01',
          interface: 'Port-Channel10',
          domain: 'evpn',
          change: 'changed',
          field: 'oper_state',
          from: 'UP',
          to: 'DOWN',
        },
        {
          seq: 41,
          timestamp: '2026-12-08T12:00:10Z',
          type: 'vxlan',
          device: 'ams1-lf-01',
          interface: 'Vxlan1',
          domain: 'vxlan',
          change: 'disappeared',
          field: 'vtep_disappeared',
        },
      ],
    }

    const devTel: SiteDevicesTelemetry = {
      devices: {
        'ams1-lf-01': {
          evpn: {
            eviCount: 4,
            l2VniCount: 2,
            l3VniCount: 2,
            macCount: null,
            type2Routes: null,
            type3Routes: null,
            type5Routes: null,
            esiCount: 1,
            esiDownCount: 1,
            esis: [],
            stale: false,
          },
          vxlan: {
            interface: 'Vxlan1',
            operState: 'UP',
            sourceInterface: 'Loopback1',
            udpPort: 4789,
            l2VniCount: 2,
            l3VniCount: 2,
            vniDownCount: 1,
            remoteVtepCount: 3,
            dropPkts: null,
            vnis: [],
            stale: false,
          },
        },
      },
    }

    const allHtml = renderPanel(makeProps({ deviceTelemetry: devTel }), eventsPage)
    expect(allHtml).toContain('EVPN · ams1-lf-01 Port-Channel10')
    expect(allHtml).toContain('VXLAN · ams1-lf-01 Vxlan1')
    expect(allHtml).toContain('vtep_disappeared: disappeared')

    const racksHtml = renderPanel(makeProps({ initialTab: 'racks', deviceTelemetry: devTel }))
    expect(racksHtml).toContain('2 DP!')
  })

  test('test_SiteLivePanel_mobileMode_rendersFullWidthBody', () => {
    const html = renderPanel(makeProps({ open: true, mobile: true }))
    const asideTag = html.match(/^<aside\b[^>]*>/)?.[0] ?? ''
    expect(asideTag).toContain('width:100%')
    expect(asideTag).not.toContain('width:340px')
    expect(asideTag).not.toContain('position:absolute')
    expect(html).not.toContain('title="Collapse panel for full-screen 3D hall"')
  })

  test('test_SiteLivePanel_internalTab_marksFilterInputForMobileNoZoom', () => {
    const html = renderPanel(makeProps({ open: true, initialTab: 'internal', mobile: true }))
    const inputTag = html.match(/<input\b[^>]*aria-label="Filter internal trunks"[^>]*>/)?.[0] ?? ''
    expect(inputTag).toContain('class="net3d-mobile-input"')
  })
})
