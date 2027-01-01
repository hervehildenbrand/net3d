import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type {
  BackboneLinkReliability,
  CircuitLive,
  LinkOpticSummary,
  LinkReliabilityDetailResponse,
  PortHealthSnapshot,
  TrafficHistoryResponse,
} from '@net3d/shared'
import { linkReliabilityDetailQueryOptions } from '../hooks/useLinkReliability'
import { circuitHistoryQueryOptions } from '../hooks/useTrafficHistory'
import type { ArcLine } from '../map/arcLines'
import { useAppStore } from '../store/useAppStore'
import { extractFallbackEnds, LinkDetailPanel, OverlapSiblingSwitcher } from './LinkDetailPanel'
import { formatOpticTooltip, opticBadge, PortHealthDetails } from './PortHealthDetails'

const SAMPLE_LINE: ArcLine = {
  key: 'ams-core-1~ory-core-1',
  siteA: 'ams',
  siteZ: 'ory',
  title: 'ams-core-1 ↔ ory-core-1',
  positions: [[52.37, 4.89], [48.85, 2.35]],
  halves: {
    a: [[52.37, 4.89], [50.61, 3.62]],
    z: [[50.61, 3.62], [48.85, 2.35]],
    mid: [50.61, 3.62],
    midIndex: 1,
    aLabel: [51.5, 4.25],
    zLabel: [49.7, 2.98],
  },
  paths: {
    whole: [[[52.37, 4.89], [48.85, 2.35]]],
    a: [[[52.37, 4.89], [50.61, 3.62]]],
    z: [[[50.61, 3.62], [48.85, 2.35]]],
  },
  weight: 3,
  opacity: 0.75,
  circuits: [
    {
      id: '100',
      cid: 'CID-100',
      provider: 'Telia',
      status: 'active',
      commitRate: 100_000_000,
      siteA: 'ams',
      siteZ: 'ory',
      description: null,
    },
  ],
  cids: ['CID-100'],
  dashed: false,
  stale: false,
  rows: ['Physical 1/1', 'IS-IS 2/2 · L2 UP · metric → 100 · ← 10 · asymmetric', 'SR 1/1 · adj-SID 16/24'],
  ends: [{ id: 'CID-100', a: 'ams-core-1 et-0/0/1', z: 'ory-core-1 et-0/0/0' }],
  metric: { a: 100, z: 10 },
  isisUpSince: '2026-08-19T22:06:06Z',
  isisAsymmetric: true,
  isisOneWay: false,
  lldpUnconfirmed: true,
  srLabel: 'adj-SID 16/24',
}

const SAMPLE_LIVE = new Map<string, CircuitLive>([
  [
    'CID-100',
    {
      pct: 12.5,
      bps: 12_500_000_000,
      stale: false,
      dirs: {
        ams: { bps: 12_500_000_000, pct: 12.5 },
        ory: { bps: 6_400_000_000, pct: 6.4 },
      },
      health: {
        severity: 'crit',
        mtuMismatch: true,
        alerts: ['ams-core-1:et-0/0/1 Active errors (2.5/s)', 'MTU mismatch (1514 vs 9216)'],
        ends: [
          {
            site: 'ams',
            device: 'ams-core-1',
            iface: 'et-0/0/1',
            operState: 'UP',
            capacityBps: 100_000_000_000,
            rxBps: 6_400_000_000,
            txBps: 12_500_000_000,
            stale: false,
            rxPps: 800_000,
            txPps: 1_200_000,
            avgRxPktBytes: 1000,
            avgTxPktBytes: 1302,
            rxErrors: 42,
            txErrors: 0,
            rxDiscards: 120,
            txDiscards: 0,
            rxErrorsRate: 2.5,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 2,
            mtu: 1514,
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: 'JNP-QSFP-100G-LR',
              lanes: 4,
              rxMinDbm: -12.8,
              rxMaxDbm: -12.1,
              txMinDbm: 0.4,
              txMaxDbm: 0.9,
              rxLos: false,
              txFault: false,
              thresholds: {
                rxHighAlarmDbm: 5.5,
                rxHighWarnDbm: 4.5,
                rxLowWarnDbm: -10.6,
                rxLowAlarmDbm: -13.6,
                txHighAlarmDbm: null,
                txHighWarnDbm: null,
                txLowWarnDbm: null,
                txLowAlarmDbm: null,
              },
              alarms: ['rx-low-warn'],
              severity: 'warn',
            },
          },
          {
            site: 'ory',
            device: 'ory-core-1',
            iface: 'et-0/0/0',
            operState: 'UP',
            capacityBps: 100_000_000_000,
            rxBps: 12_500_000_000,
            txBps: 6_400_000_000,
            stale: false,
            rxPps: 1_200_000,
            txPps: 800_000,
            avgRxPktBytes: 1302,
            avgTxPktBytes: 1000,
            rxErrors: 0,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 0,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 1,
            mtu: 9216,
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -1.2,
              rxMaxDbm: -0.4,
              txMinDbm: 0.2,
              txMaxDbm: 0.7,
              rxLos: false,
              txFault: false,
              severity: 'ok',
            },
          },
        ],
      },
    },
  ],
])

describe('LinkDetailPanel', () => {
  test('test_LinkDetailPanel_renders_isisDiagnosticsOpticsMtuMismatchAndActiveErrors', () => {
    const html = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: SAMPLE_LINE,
        live: SAMPLE_LIVE,
        onClose: vi.fn(),
        nowMs: Date.parse('2026-11-29T22:00:00Z'),
      }),
    )

    expect(html).toContain('ams-core-1 ↔ ory-core-1')
    expect(html).toContain('ASYMMETRIC')
    expect(html).toContain('19 Aug 22:06')
    expect(html).toContain('101d ago')
    expect(html).toContain('adj-SID 16/24')
    expect(html).toContain('LLDP unconfirmed')
    expect(html).toContain('CID-100')
    expect(html).toContain('MTU MISMATCH')
    expect(html).toContain('100GBASE-LR4')
    expect(html).toContain('Part JNP-QSFP-100G-LR')
    expect(html).toContain('-12.8..-12.1 dBm')
    expect(html).toContain('RX LOW WARN')
    expect(html).toContain('role="meter"')
    expect(html).toContain('-13.6/-10.6')
    expect(html).toContain('+4.5/+5.5 dBm')
    expect(html).toContain('RX low warning (-12.8 dBm · thr: warn -10.6 / alm -13.6 dBm)')
    expect(html).toContain('Active errors (2.5/s)')
    expect(html).toContain('1.2 Mpps')
  })

  test('test_LinkDetailPanel_cleanLinkWithoutHealth_rendersOkAndFallbackEnds', () => {
    const cleanLine: ArcLine = {
      ...SAMPLE_LINE,
      metric: { a: 10, z: 10 },
      isisAsymmetric: false,
      isisOneWay: false,
      lldpUnconfirmed: false,
      isisUpSince: null,
      srLabel: null,
    }
    const html = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: cleanLine,
        live: undefined,
        onClose: vi.fn(),
      }),
    )
    expect(html).toContain('HEALTHY')
    expect(html).toContain('ams-core-1 et-0/0/1')
    expect(html).not.toContain('ASYMMETRIC')
    expect(html).not.toContain('MTU MISMATCH')
    expect(html).not.toContain('Traffic History')
  })

  test('test_LinkDetailPanel_with_historyAvailable_renders_traffic_history_and_extracts_ends', () => {
    expect(
      extractFallbackEnds([
        { id: 'CID-100', a: 'ams-core-1 et-0/0/1', z: 'ory-core-1 et-0/0/0' },
        { id: 'CID-200', a: null, z: 'ory-core-1 et-0/0/6' },
      ]),
    ).toEqual(['ams-core-1:et-0/0/1', '~ory-core-1:et-0/0/6'])

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(LinkDetailPanel, {
          line: SAMPLE_LINE,
          live: SAMPLE_LIVE,
          historyAvailable: true,
          onClose: vi.fn(),
        }),
      ),
    )
    expect(html).toContain('Traffic History')
    expect(html).toContain('24h')
    expect(html).toContain('Err/Disc')
    client.clear()
  })

  test('test_LinkDetailPanel_withSiteNavigationProps_rendersBackAndPeerSiteJump', () => {
    const html = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: SAMPLE_LINE,
        live: SAMPLE_LIVE,
        backLabel: '← Site overview',
        jumpPeerSite: 'ory',
        onJumpToSite: vi.fn(),
        onClose: vi.fn(),
      }),
    )
    expect(html).toContain('← Site overview')
    expect(html).toContain('Jump to ory →')
  })

  test('test_LinkDetailPanel_adminDownPort_showsAdminDownBadgeWithoutCriticalAlert', () => {
    const cleanLine: ArcLine = {
      ...SAMPLE_LINE,
      isisAsymmetric: false,
      isisOneWay: false,
      lldpUnconfirmed: false,
    }
    const adminDownLive = new Map<string, CircuitLive>([
      [
        'CID-100',
        {
          pct: 0,
          bps: 0,
          stale: false,
          health: {
            severity: 'ok',
            mtuMismatch: false,
            alerts: [],
            ends: [
              {
                site: 'ams',
                device: 'ams-core-1',
                iface: 'et-0/0/1',
                operState: 'DOWN',
                adminState: 'DOWN',
                capacityBps: 100_000_000_000,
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
                mtu: 9216,
                optic: {
                  pmd: '100GBASE-LR4',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -40,
                  rxMaxDbm: -40,
                  txMinDbm: -40,
                  txMaxDbm: -40,
                  rxLos: true,
                  txFault: false,
                  severity: 'crit',
                },
              },
            ],
          },
        },
      ],
    ])
    const html = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: cleanLine,
        live: adminDownLive,
        onClose: vi.fn(),
      }),
    )
    expect(html).toContain('ADMIN DOWN')
    expect(html).not.toContain('Port DOWN')
    expect(html).not.toContain('ALERT')
    expect(html).not.toContain('RX LOS')
  })

  test('test_LinkDetailPanel_igpDownAndIgpStale_showsAlertAndWarnInsteadOfHealthy', () => {
    const igpDownLine: ArcLine = {
      ...SAMPLE_LINE,
      metric: { a: 10, z: 10 },
      isisAsymmetric: false,
      isisOneWay: false,
      lldpUnconfirmed: false,
      igpDown: true,
      igpStale: false,
    }
    const downHtml = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: igpDownLine,
        live: undefined,
        onClose: vi.fn(),
      }),
    )
    expect(downHtml).toContain('ALERT')
    expect(downHtml).toContain('IGP adjacency DOWN')
    expect(downHtml).not.toContain('HEALTHY')

    const igpStaleLine: ArcLine = {
      ...igpDownLine,
      igpDown: false,
      igpStale: true,
    }
    const staleHtml = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: igpStaleLine,
        live: undefined,
        onClose: vi.fn(),
      }),
    )
    expect(staleHtml).toContain('WARN')
    expect(staleHtml).toContain('Stale IGP telemetry')
    expect(staleHtml).not.toContain('HEALTHY')

    // All monitored circuit ends admin-down suppresses IGP adjacency DOWN alert
    const adminDownLive = new Map<string, CircuitLive>([
      [
        'CID-100',
        {
          pct: 0,
          bps: 0,
          stale: false,
          health: {
            severity: 'ok',
            mtuMismatch: false,
            alerts: [],
            ends: [
              {
                ...SAMPLE_LIVE.get('CID-100')!.health!.ends[0]!,
                operState: 'DOWN',
                adminState: 'DOWN',
                rxErrorsRate: 0,
                optic: null,
              },
            ],
          },
        },
      ],
    ])
    const suppressedHtml = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: igpDownLine,
        live: adminDownLive,
        onClose: vi.fn(),
      }),
    )
    expect(suppressedHtml).toContain('HEALTHY')
    expect(suppressedHtml).not.toContain('IGP adjacency DOWN')
  })

  test('test_LinkDetailPanel_nonDomOptic_showsDomUnsupportedWithoutAlarmAndKeepsRxLos', () => {
    const cleanLine: ArcLine = {
      ...SAMPLE_LINE,
      metric: { a: 10, z: 10 },
      isisAsymmetric: false,
      isisOneWay: false,
      lldpUnconfirmed: false,
    }
    const baseEnd = SAMPLE_LIVE.get('CID-100')!.health!.ends[0]!
    const nonDomLive = new Map<string, CircuitLive>([
      [
        'CID-100',
        {
          pct: 1,
          bps: 10e6,
          stale: false,
          health: {
            severity: 'ok',
            mtuMismatch: false,
            alerts: [],
            ends: [
              {
                ...baseEnd,
                rxErrorsRate: 0,
                optic: {
                  pmd: '1G-SFP',
                  vendorPart: 'GLC-TE',
                  lanes: 1,
                  rxMinDbm: null,
                  rxMaxDbm: null,
                  txMinDbm: null,
                  txMaxDbm: null,
                  rxLos: false,
                  txFault: false,
                  domSupported: false,
                  thresholds: null,
                  alarms: [],
                  severity: 'ok',
                },
              },
            ],
          },
        },
      ],
    ])
    const html = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: cleanLine,
        live: nonDomLive,
        onClose: vi.fn(),
      }),
    )
    expect(html).toContain('HEALTHY')
    expect(html).toContain('1G-SFP')
    expect(html).toContain('DOM unsupported')
    expect(html).not.toContain('ALERT')
    expect(html).not.toContain('role="meter"')
    expect(html).not.toContain('0.0 dBm')

    // Non-DOM optical SFP with hardware RX LOS pin still alerts as RX LOS
    const nonDomLosLive = new Map<string, CircuitLive>([
      [
        'CID-100',
        {
          pct: 0,
          bps: 0,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: ['ams-core-1:et-0/0/1 RX LOS'],
            ends: [
              {
                ...baseEnd,
                rxErrorsRate: 0,
                optic: {
                  pmd: '1000BASE-LX',
                  vendorPart: null,
                  lanes: 1,
                  rxMinDbm: null,
                  rxMaxDbm: null,
                  txMinDbm: null,
                  txMaxDbm: null,
                  rxLos: true,
                  txFault: false,
                  domSupported: false,
                  thresholds: null,
                  alarms: [],
                  severity: 'crit',
                },
              },
            ],
          },
        },
      ],
    ])
    const losHtml = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: cleanLine,
        live: nonDomLosLive,
        onClose: vi.fn(),
      }),
    )
    expect(losHtml).toContain('DOM unsupported')
    expect(losHtml).toContain('RX LOS')
    expect(losHtml).toContain('ALERT')
  })

  test('test_PortHealthDetails_rendersFcsPauseCastBreakdownOpticDomFecAndBfdTimers', () => {
    const health: PortHealthSnapshot = {
      rxPps: 4635,
      txPps: 1200,
      avgRxPktBytes: 512,
      avgTxPktBytes: 800,
      rxErrors: 14,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 1,
      mtu: 9216,
      rxFcsErrors: 14,
      rxFcsErrorsRate: 0.5,
      rxPausePps: 12,
      txPausePps: 0,
      rxUnicastPps: 4500,
      rxMulticastPps: 120,
      rxBroadcastPps: 15,
      bfd: {
        state: 'UP',
        localDiag: 'NO_DIAGNOSTIC',
        failureTransitions: 0,
        lastFailureTime: null,
        protocols: ['ISIS'],
        stale: false,
        desiredMinTxUs: 100_000,
        remoteMinRxUs: 100_000,
        detectionMultiplier: 3,
      },
      lacp: {
        bundle: 'ae0',
        syncState: 'IN_SYNC',
        activity: 'ACTIVE',
        collecting: true,
        distributing: true,
        lacpErrors: 2,
        actorSyncTransitions: 3,
        partnerSyncTransitions: 1,
      },
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: 'QSFP-100G-LR4',
        lanes: 4,
        rxMinDbm: -2.1,
        rxMaxDbm: -1.8,
        txMinDbm: 0.3,
        txMaxDbm: 0.6,
        rxLos: false,
        txFault: false,
        alarms: [],
        severity: 'ok',
        temperatureC: 36.2,
        supplyVoltageV: 3.31,
        fecMode: 'FEC_RS',
        fecStatus: 'FEC_STATUS_LOCKED',
        fecCorrectedBits: 12_400,
        fecUncorrectableBlocks: 3,
        rxCdrLol: true,
      },
    }

    const html = renderToStaticMarkup(
      createElement(PortHealthDetails, {
        health,
        operState: 'UP',
        adminState: 'UP',
      }),
    )

    expect(html).toContain('FCS 14')
    expect(html).toContain('Pause')
    expect(html).toContain('UC')
    expect(html).toContain('MC')
    expect(html).toContain('BC')
    expect(html).toContain('36.2°C')
    expect(html).toContain('3.31V')
    expect(html).toContain('FEC_RS')
    expect(html).toContain('uncorr 3')
    expect(html).toContain('CDR LOL')
    expect(html).toContain('100ms × 3')
    expect(html).toContain('LACP err 2')
    expect(html).toContain('sync')

    const tooltip = formatOpticTooltip(health.optic!)
    expect(tooltip).toContain('36.2°C')
    expect(tooltip).toContain('3.31V')
    expect(tooltip).toContain('FEC_RS')
    expect(tooltip).toContain('FEC_STATUS_LOCKED')
    expect(tooltip).toContain('uncorr 3')
  })

  test('test_opticBadge_cdrLolAndFaultCondition_returnCriticalBadges', () => {
    const baseOptic: LinkOpticSummary = {
      pmd: '100GBASE-LR4',
      vendorPart: null,
      lanes: 4,
      rxMinDbm: -2.0,
      rxMaxDbm: -1.8,
      txMinDbm: 0.2,
      txMaxDbm: 0.5,
      rxLos: false,
      txFault: false,
      alarms: [],
      severity: 'ok',
    }

    expect(opticBadge({ ...baseOptic, rxCdrLol: true })?.label).toBe('CDR LOL')
    expect(opticBadge({ ...baseOptic, faultCondition: true })?.label).toBe('FAULT')
    expect(opticBadge({ ...baseOptic, rxCdrLol: true, faultCondition: true })?.label).toBe('CDR LOL')
    expect(opticBadge({ ...baseOptic, txFault: true, rxCdrLol: true })?.label).toBe('TX FAULT')
    expect(opticBadge({ ...baseOptic, rxLos: true, txFault: true })?.label).toBe('RX LOS')
    expect(opticBadge({ ...baseOptic, fecUncorrectableBlocks: 3 })).toBeNull()

    const healthyFecHtml = renderToStaticMarkup(
      createElement(PortHealthDetails, {
        health: {
          rxPps: 100,
          txPps: 100,
          avgRxPktBytes: 500,
          avgTxPktBytes: 500,
          rxErrors: 0,
          txErrors: 0,
          rxDiscards: 0,
          txDiscards: 0,
          rxErrorsRate: 0,
          txErrorsRate: 0,
          rxDiscardsRate: 0,
          txDiscardsRate: 0,
          carrierTransitions: 0,
          mtu: 9216,
          optic: { ...baseOptic, fecMode: 'FEC_RS', fecUncorrectableBlocks: 3 },
        },
        operState: 'UP',
        adminState: 'UP',
      }),
    )
    expect(healthyFecHtml).toContain('FEC_RS (uncorr 3)')
    expect(healthyFecHtml).not.toContain('OPTIC ALM')
    expect(healthyFecHtml).not.toContain('FAULT')
    expect(healthyFecHtml).not.toContain('⚠')
  })

  test('test_LinkDetailPanel_rendersLinkReliabilitySectionWhenBackboneIsisDataPresent', () => {
    const backend = useAppStore.getState().backend
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const reliabilityLinks: BackboneLinkReliability[] = [
      {
        id: 'cid:CID-100',
        cid: 'CID-100',
        edgeId: 'ams~ory',
        siteA: 'ams',
        siteZ: 'ory',
        provider: 'Telia',
        capacityBps: 100_000_000_000,
        ends: [
          { device: 'ams-core-1', port: 'et-0/0/1', site: 'ams' },
          { device: 'ory-core-1', port: 'et-0/0/0', site: 'ory' },
        ],
        currentState: 'up',
        availabilityPct: 99.95,
        grade: 'three-nines',
        observedSec: 604_800,
        upSec: 604_500,
        downSec: 300,
        maintSec: 0,
        unknownSec: 0,
        flaps: 2,
        mttrSec: 150,
        upSince: '2026-12-07T00:00:00Z',
        lastTransitionAt: '2026-12-07T00:00:00Z',
      },
    ]

    const detail7d: LinkReliabilityDetailResponse = {
      window: '7d',
      generatedAt: '2026-12-08T17:00:00Z',
      items: [
        {
          id: 'cid:CID-100',
          buckets: [
            {
              startSec: 1700000000,
              endSec: 1700021600,
              status: 'up',
              availabilityPct: 100,
              upSec: 21_600,
              downSec: 0,
              maintSec: 0,
              unknownSec: 0,
              flaps: 0,
            },
            {
              startSec: 1700021600,
              endSec: 1700043200,
              status: 'degraded',
              availabilityPct: 99.5,
              upSec: 21_492,
              downSec: 108,
              maintSec: 0,
              unknownSec: 0,
              flaps: 1,
            },
          ],
          outages: [{ startSec: 1700000100, endSec: 1700000300, kind: 'down' }],
        },
      ],
    }
    const detail30d: LinkReliabilityDetailResponse = {
      ...detail7d,
      window: '30d',
    }
    const historyResp: TrafficHistoryResponse = {
      available: true,
      range: '24h',
      stepSec: 300,
      source: 'netstatex',
      points: [
        [1700000000, 1_500_000_000, 2_200_000_000],
        [1700000300, 100_000_000, 100_000_000],
        [1700000600, 2_000_000_000, 3_500_000_000],
      ],
      rxStats: { last: 2_000_000_000, avg: 1_200_000_000, p95: 2_000_000_000, max: 2_000_000_000 },
      txStats: { last: 3_500_000_000, avg: 1_933_333_333, p95: 3_500_000_000, max: 3_500_000_000 },
    }

    client.setQueryData(
      linkReliabilityDetailQueryOptions(backend, ['cid:CID-100'], '7d').queryKey,
      detail7d,
    )
    client.setQueryData(
      linkReliabilityDetailQueryOptions(backend, ['cid:CID-100'], '30d').queryKey,
      detail30d,
    )
    client.setQueryData(
      circuitHistoryQueryOptions(backend, {
        cids: SAMPLE_LINE.cids,
        fromSite: SAMPLE_LINE.siteA,
        toSite: SAMPLE_LINE.siteZ,
        fallbackEnds: extractFallbackEnds(SAMPLE_LINE.ends, null),
        range: '24h',
        includeErrors: false,
      }).queryKey,
      historyResp,
    )

    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(LinkDetailPanel, {
          line: SAMPLE_LINE,
          live: SAMPLE_LIVE,
          historyAvailable: true,
          reliabilityLinks,
          reliabilityWindow: '7d',
          onClose: vi.fn(),
          nowMs: Date.parse('2026-12-08T17:00:00Z'),
        }),
      ),
    )

    expect(html).toContain('IS-IS Reliability')
    expect(html).toContain('99.95%')
    expect(html).toContain('2 flaps')
    expect(html).toContain('data-uptime-barcode="true"')
    expect(html).toContain('data-bucket-status="degraded"')
    // TrafficHistoryChart receives 30d outage bands from reliability detail
    expect(html).toContain('data-outage-kind="down"')
    expect(html).toContain('■ IS-IS DOWN')

    // Unmatched line omits the reliability section
    const unmatchedHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(LinkDetailPanel, {
          line: SAMPLE_LINE,
          live: SAMPLE_LIVE,
          reliabilityLinks: [{ ...reliabilityLinks[0]!, id: 'cid:OTHER', cid: 'OTHER', edgeId: 'lon~fra' }],
          reliabilityWindow: '7d',
          onClose: vi.fn(),
        }),
      ),
    )
    expect(unmatchedHtml).not.toContain('IS-IS Reliability')
    client.clear()
  })

  test('test_LinkDetailPanel_uncontrolledReliabilityWindow_disablesWindowSwitchToPreventDesync', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const reliabilityLinks: BackboneLinkReliability[] = [
      {
        id: 'cid:CID-100',
        cid: 'CID-100',
        edgeId: 'ams~ory',
        siteA: 'ams',
        siteZ: 'ory',
        provider: 'Telia',
        capacityBps: 100_000_000_000,
        ends: [{ device: 'ams-core-1', port: 'et-0/0/1', site: 'ams' }],
        currentState: 'up',
        availabilityPct: 99.99,
        grade: 'four-nines',
        observedSec: 604_800,
        upSec: 604_740,
        downSec: 60,
        maintSec: 0,
        unknownSec: 0,
        flaps: 1,
        mttrSec: 60,
        upSince: '2026-12-08T00:00:00Z',
        lastTransitionAt: '2026-12-08T00:00:00Z',
      },
    ]

    const uncontrolledHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(LinkDetailPanel, {
          line: SAMPLE_LINE,
          live: SAMPLE_LIVE,
          reliabilityLinks,
          reliabilityWindow: '7d',
          onClose: vi.fn(),
        }),
      ),
    )
    const uncontrolledGroup = uncontrolledHtml.match(/aria-label="Reliability window">.*?<\/div>/)?.[0] ?? ''
    expect(uncontrolledGroup).toContain('disabled=""')

    const controlledHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(LinkDetailPanel, {
          line: SAMPLE_LINE,
          live: SAMPLE_LIVE,
          reliabilityLinks,
          reliabilityWindow: '7d',
          onReliabilityWindowChange: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    )
    const controlledGroup = controlledHtml.match(/aria-label="Reliability window">.*?<\/div>/)?.[0] ?? ''
    expect(controlledGroup).toContain('24h')
    expect(controlledGroup).not.toContain('disabled')
    client.clear()
  })
})

describe('LinkDetailPanel route coverage', () => {
  const render = (coverage: ArcLine['coverage'], circuits = SAMPLE_LINE.circuits) =>
    renderToStaticMarkup(createElement(LinkDetailPanel, {
      line: { ...SAMPLE_LINE, coverage, circuits }, live: undefined, onClose: vi.fn(),
    }))

  test('test_LinkDetailPanel_complete_showsFullDocumentedLength', () => {
    const html = render({
      kind: 'source', documentedKm: 31.7, inferredKm: 0,
      source: { pointCount: 2, inferred: [], ambiguous: false },
    })
    expect(html).toContain('Complete KMZ')
    expect(html).toMatch(/KMZ path.*31\.7 km.*100%/)
    expect(html).toMatch(/Inferred.*0 m.*0%/)
    expect(html).toContain('0 gaps · 0 site connections')
    expect(html).not.toContain('Review')
  })

  test('test_LinkDetailPanel_tiedRoute_sumsBeforeRoundingAndFlagsMatch', () => {
    const html = render({
      kind: 'source', documentedKm: 82.44, inferredKm: 5.33,
      source: {
        pointCount: 5, ambiguous: true,
        inferred: [{ start: 0, end: 1, kind: 'site' }, { start: 2, end: 3, kind: 'gap' }],
      },
    })
    // 87.77 km rounds to 87.8 km, while adding the displayed lengths would give 87.7 km.
    expect(html).toMatch(/Total.*87\.8 km/)
    expect(html).toMatch(/KMZ path.*82\.4 km.*93\.9%/)
    expect(html).toMatch(/Inferred.*5\.3 km.*6\.1%/)
    expect(html).toContain('stroke-dasharray="12 7"')
    expect(html).toContain('1 gap · 1 site connection')
    expect(html).toMatch(/Review.*equally/)
  })

  test('test_LinkDetailPanel_tinyJoin_preservesPartialCoverage', () => {
    const html = render({
      kind: 'source', documentedKm: 80, inferredKm: 0.025,
      source: { pointCount: 3, inferred: [{ start: 1, end: 2, kind: 'site' }], ambiguous: false },
    })
    expect(html).toContain('Partial KMZ')
    expect(html).toContain('25 m')
    expect(html).toContain('&gt;99.9%')
    expect(html).toContain('&lt;0.1%')
    expect(html).not.toContain('100%')
  })

  test('test_LinkDetailPanel_zeroLength_omitsUndefinedShares', () => {
    const html = render({
      kind: 'source', documentedKm: 0, inferredKm: 0,
      source: { pointCount: 2, inferred: [], ambiguous: false },
    })
    expect(html).toMatch(/Total.*0 m/)
    expect(html).not.toMatch(/NaN|Infinity|\d%/)
  })

  test('test_LinkDetailPanel_subMetreRun_keepsNonZeroLength', () => {
    const html = render({
      kind: 'source', documentedKm: 0.00025, inferredKm: 1,
      source: { pointCount: 3, inferred: [{ start: 0, end: 1, kind: 'gap' }], ambiguous: false },
    })
    expect(html).toMatch(/KMZ path.*&lt;1 m.*&lt;0\.1%/)
    expect(html).toMatch(/Inferred.*1\.0 km.*&gt;99\.9%/)
  })

  test('test_LinkDetailPanel_legacy_noEstimate', () => {
    const legacyHtml = render({ kind: 'unknown' })
    expect(legacyHtml).toContain('Source detail unavailable')
    expect(legacyHtml).not.toContain('Partial KMZ')
    expect(legacyHtml).not.toMatch(/Complete KMZ|No KMZ path|\d km|\d%/)
  })

  test('test_LinkDetailPanel_groupedFallback_sharesOneDirectDistance', () => {
    const circuit = SAMPLE_LINE.circuits[0]!
    const html = render({ kind: 'fallback', directKm: 47.14 }, [circuit, { ...circuit, id: '101', cid: 'CID-101' }])
    expect(html).toContain('Circuits (2)')
    expect(html).toContain('No KMZ path')
    expect(html).toMatch(/illustrative/i)
    expect(html.match(/Direct site distance/g)).toHaveLength(1)
    expect(html.match(/\d+\.\d km/g)).toEqual(['47.1 km'])
    expect(html).not.toMatch(/Total|Inferred|\d%/)
  })

  test('test_LinkDetailPanel_missingSiteDistance_omitsFallbackEstimate', () => {
    const html = render({ kind: 'fallback' })
    expect(html).toContain('No KMZ path')
    expect(html).not.toMatch(/Direct site distance|NaN|\d km/)
  })

  test.each([undefined, { kind: 'pending' }, { kind: 'error' }] as const)(
    'test_LinkDetailPanel_logicalOrUnresolved_noSourceClaims (%j)', coverage => {
      expect(render(coverage)).not.toMatch(/Route coverage|KMZ|Inferred|Direct site distance/)
    },
  )
})

describe('LinkDetailPanel overlap sibling switcher', () => {
  const sib = (key: string): ArcLine => ({ ...SAMPLE_LINE, key, title: `AMS1 ↔ FRA1 — ${key}`, cids: [key], circuits: [] })
  const [l1, l2, l3] = ['C1', 'C2', 'C3'].map(sib) as [ArcLine, ArcLine, ArcLine]
  type El = { type?: unknown; props?: { children?: unknown; onClick?: () => void; 'aria-label'?: string } }
  const buttons = (node: unknown): El[] => {
    if (!node || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(buttons)
    const el = node as El
    return [...(el.type === 'button' ? [el] : []), ...buttons(el.props?.children)]
  }
  const click = (tree: unknown, label: string) => buttons(tree).find((b) => b.props?.['aria-label'] === label)!.props!.onClick!()

  test('test_LinkDetailPanel_overlapSiblings_hiddenWhenAbsentOrSingle', () => {
    const base = { line: l2, live: undefined, onClose: vi.fn() }
    expect(renderToStaticMarkup(createElement(LinkDetailPanel, base))).not.toContain('overlapping path')
    const single = renderToStaticMarkup(createElement(LinkDetailPanel, { ...base, overlapSiblings: [l2], onSelectSibling: vi.fn() }))
    expect(single).not.toContain('overlapping path')
    // the shown link is no longer in the stack (refetch): no switcher either
    const gone = renderToStaticMarkup(createElement(LinkDetailPanel, { ...base, overlapSiblings: [l1, l3], onSelectSibling: vi.fn() }))
    expect(gone).not.toContain('overlapping path')
  })

  test('test_LinkDetailPanel_overlapSiblings_rendersCounterPrevNextAndClickableRows', () => {
    const onSelectSibling = vi.fn()
    const html = renderToStaticMarkup(
      createElement(LinkDetailPanel, { line: l2, live: undefined, onClose: vi.fn(), overlapSiblings: [l1, l2, l3], onSelectSibling }),
    )
    expect(html).toContain('Path 2 of 3 here')
    const current = html.split('aria-current="true"')
    expect(current).toHaveLength(2)
    expect(current[1]!.split('</button>')[0]).toContain('C2')

    const tree = OverlapSiblingSwitcher({ line: l2, siblings: [l1, l2, l3], live: undefined, onSelectSibling })
    click(tree, 'Previous overlapping path')
    expect(onSelectSibling).toHaveBeenLastCalledWith('C1')
    click(tree, 'Next overlapping path')
    expect(onSelectSibling).toHaveBeenLastCalledWith('C3')
    click(OverlapSiblingSwitcher({ line: l3, siblings: [l1, l2, l3], live: undefined, onSelectSibling }), 'Next overlapping path')
    expect(onSelectSibling).toHaveBeenLastCalledWith('C1')
    click(OverlapSiblingSwitcher({ line: l1, siblings: [l1, l2, l3], live: undefined, onSelectSibling }), 'Previous overlapping path')
    expect(onSelectSibling).toHaveBeenLastCalledWith('C3')
    const rows = buttons(tree).filter((b) => !b.props?.['aria-label'])
    expect(rows).toHaveLength(3)
    rows[2]!.props!.onClick!()
    expect(onSelectSibling).toHaveBeenLastCalledWith('C3')
  })

  test('test_LinkDetailPanel_mobileMode_rendersEmbeddedFullWidthWithoutDesktopDrawer', () => {
    const html = renderToStaticMarkup(
      createElement(LinkDetailPanel, {
        line: SAMPLE_LINE,
        live: SAMPLE_LIVE,
        onClose: vi.fn(),
        nowMs: Date.parse('2026-11-29T22:00:00Z'),
        mobile: true,
      }),
    )
    const asideTag = html.match(/^<aside\b[^>]*>/)?.[0] ?? ''
    expect(asideTag).toContain('width:100%')
    expect(asideTag).not.toContain('width:450px')
    expect(asideTag).not.toContain('position:absolute')
    expect(html).not.toContain('aria-label="Close link details"')
    expect(html).toContain('ams-core-1 ↔ ory-core-1')
  })
})
