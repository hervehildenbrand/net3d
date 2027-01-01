import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { BgpExternalStub } from '@net3d/shared'
import { BgpDetailPanel, bgpHistoryTargets, shouldShowDownToggle } from './BgpDetailPanel'

const DECIX_STUB: BgpExternalStub = {
  id: 'fra2:ixp:DE-CIX',
  site: 'fra2',
  category: 'ixp',
  label: 'DE-CIX',
  asn: null,
  asns: [6695, 13335],
  routers: ['fra2-edge-2'],
  interfaces: ['fra2-edge-2:et-0/0/1'],
  ipv4: { received: 520_000, installed: 112_000, sent: 120 },
  ipv6: { received: 190_000, installed: 42_000, sent: 12 },
  sessionsUp: 1,
  sessionsTotal: 2,
  stale: false,
  scrubActive: false,
  live: { rxBps: 8_400_000_000, txBps: 1_200_000_000, capacityBps: 100_000_000_000, stale: false },
  links: [
    {
      router: 'fra2-edge-2',
      interface: 'et-0/0/1',
      description: 'EXT:IX:DE-CIX:100G',
      operState: 'UP',
      adminState: 'UP',
      capacityBps: 100_000_000_000,
      rxBps: 8_400_000_000,
      txBps: 1_200_000_000,
      stale: false,
    },
  ],
  exchanges: [
    {
      name: 'DE-CIX-FRA',
      router: 'fra2-edge-2',
      ipv4: { received: 420_000, installed: 90_000, sent: 120 },
      ipv6: { received: 160_000, installed: 35_000, sent: 12 },
      sessionsUp: 1,
      sessionsTotal: 1,
    },
    {
      name: 'DE-CIX-HAM',
      router: 'fra2-edge-2',
      ipv4: { received: 100_000, installed: 22_000, sent: 120 },
      ipv6: { received: 30_000, installed: 7_000, sent: 12 },
      sessionsUp: 0,
      sessionsTotal: 1,
    },
  ],
  sessions: [
    {
      router: 'fra2-edge-2',
      peerGroup: 'IPV4-DE-CIX-FRA',
      asn: 6695,
      name: 'DE-CIX Route Server',
      afi: 'ipv4',
      state: 'ESTABLISHED',
      established: true,
      lastEstablished: '2026-11-29T10:00:00Z',
      flaps: 0,
      received: null,
      sent: 120,
    },
    {
      router: 'fra2-edge-2',
      peerGroup: 'IPV4-DE-CIX-HAM',
      asn: 13335,
      name: 'Cloudflare',
      afi: 'ipv4',
      state: 'ACTIVE',
      established: false,
      lastEstablished: null,
      flaps: 3,
      received: 0,
      sent: 0,
    },
  ],
}

const ACTIVE_SCRUB_STUB: BgpExternalStub = {
  id: 'tls:scrub:64400',
  site: 'tls',
  category: 'scrub',
  label: 'SCRUB-NET',
  asn: 64400,
  asns: [64400],
  routers: ['tls-edge-1'],
  interfaces: ['tls-edge-1:xe-0/1/7'],
  ipv4: { received: 12, installed: 12, sent: 8 },
  ipv6: null,
  sessionsUp: 1,
  sessionsTotal: 1,
  stale: false,
  scrubActive: true,
  live: { rxBps: 14_200_000_000, txBps: 900_000_000, capacityBps: 100_000_000_000, stale: false },
  links: [
    {
      router: 'tls-edge-1',
      interface: 'xe-0/1/7',
      description: 'EXT:ISP:SCRUB-NET',
      operState: 'UP',
      adminState: 'UP',
      capacityBps: 10_000_000_000,
      rxBps: 14_200_000_000,
      txBps: 900_000_000,
      stale: false,
    },
  ],
  exchanges: [],
  sessions: [
    {
      router: 'tls-edge-1',
      peerGroup: 'IPV4-SCRUB-AS64400',
      asn: 64400,
      name: 'SCRUB-NET',
      afi: 'ipv4',
      state: 'ESTABLISHED',
      established: true,
      lastEstablished: '2026-11-29T15:00:00Z',
      flaps: 0,
      received: 12,
      sent: 8,
    },
  ],
}

describe('BgpDetailPanel', () => {
  test('test_BgpDetailPanel_renders_exchanges_v4_v6_counts_down_first_and_vrf_footnote', () => {
    const html = renderToStaticMarkup(createElement(BgpDetailPanel, { stub: DECIX_STUB, onClose: vi.fn() }))
    expect(html).toContain('DE-CIX')
    expect(html).toContain('fra2')
    expect(html).toContain('fra2-edge-2:et-0/0/1')
    expect(html).toContain('EXT:IX:DE-CIX:100G')
    expect(html).toContain('100G')
    expect(html).toContain('8.4 Gbps')
    expect(html).toContain('DE-CIX-FRA')
    expect(html).toContain('DE-CIX-HAM')
    expect(html).toContain('520,000')
    expect(html).toContain('190,000')
    // Down session (Cloudflare / ACTIVE) must appear before Established session (DE-CIX Route Server)
    expect(html.indexOf('Cloudflare')).toBeGreaterThan(-1)
    expect(html.indexOf('Cloudflare')).toBeLessThan(html.indexOf('DE-CIX Route Server'))
    // Junos VRF quirk note when an established session has received === null
    expect(html).toContain('peer-group counter')
  })

  test('test_BgpDetailPanel_renders_active_scrub_alert_banner', () => {
    const html = renderToStaticMarkup(createElement(BgpDetailPanel, { stub: ACTIVE_SCRUB_STUB, onClose: vi.fn() }))
    expect(html).toContain('SCRUB ACTIVE')
    expect(html).toContain('background:#ea580c')
    expect(html).toContain('background:#fff7ed')
    expect(html).toContain('14.2 Gbps')
    expect(html).toContain('tls-edge-1:xe-0/1/7')
    expect(html).not.toContain('peer-group counter')
    expect(html).not.toContain('Traffic History')
  })

  test('test_BgpDetailPanel_with_historyAvailable_renders_traffic_history_section', () => {
    expect(bgpHistoryTargets(DECIX_STUB)).toEqual([
      { key: 'fra2-edge-2:et-0/0/1', capacityBps: 100_000_000_000 },
    ])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(BgpDetailPanel, { stub: DECIX_STUB, historyAvailable: true, onClose: vi.fn() }),
      ),
    )
    expect(html).toContain('Traffic History')
    expect(html).toContain('24h')
    expect(html).toContain('Err/Disc')
    client.clear()
  })

  test('test_BgpDetailPanel_renders_lastEstablished_dateTime_relative_and_down_label', () => {
    const stubWithTimestamps: BgpExternalStub = {
      ...DECIX_STUB,
      sessions: [
        { ...DECIX_STUB.sessions[0]!, flaps: 130, lastEstablished: '2026-11-29T10:00:00Z' },
        { ...DECIX_STUB.sessions[1]!, lastEstablished: '2026-10-30T00:35:58Z' },
      ],
    }
    const html = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: stubWithTimestamps,
        onClose: vi.fn(),
        nowMs: Date.parse('2026-11-29T21:00:00Z'),
      }),
    )
    expect(html).toContain('130 flaps')
    expect(html).toContain('29 Nov 10:00')
    expect(html).toContain('11h ago')
    expect(html).toContain('Last established: 2026-11-29 10:00:00 UTC')
    expect(html).toContain('last up 30 Oct 00:35')
  })

  test('test_BgpDetailPanel_renders_napalmLoading_enrichedInCounts_and_errorRetry', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: DECIX_STUB,
        onClose: vi.fn(),
        napalmLoading: true,
      }),
    )
    expect(loadingHtml).toContain('loading In via NAPALM')

    const enrichedHtml = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: DECIX_STUB,
        onClose: vi.fn(),
        sessionsOverride: [
          { ...DECIX_STUB.sessions[0]!, received: 420_000 },
          { ...DECIX_STUB.sessions[1]!, received: 0 },
        ],
        sessionsSource: 'napalm',
        onRefreshNapalm: vi.fn(),
      }),
    )
    expect(enrichedHtml).toContain('420k')
    expect(enrichedHtml).toContain('In via NAPALM')
    expect(enrichedHtml).not.toContain('peer-group counter')

    const errHtml = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: DECIX_STUB,
        onClose: vi.fn(),
        napalmError: true,
        onRefreshNapalm: vi.fn(),
      }),
    )
    expect(errHtml).toContain('NAPALM unavailable')
    expect(errHtml).toContain('Retry')
  })

  test('test_BgpDetailPanel_renders_gnmiPortHealthOpticsPpsErrorsFlapsAndMtu', () => {
    const stubWithHealth: BgpExternalStub = {
      ...DECIX_STUB,
      links: [
        {
          ...DECIX_STUB.links[0]!,
          health: {
            rxPps: 47_203,
            txPps: 183_594,
            avgRxPktBytes: 247,
            avgTxPktBytes: 1108,
            rxErrors: 725_432,
            txErrors: 0,
            rxDiscards: 590_557_864,
            txDiscards: 0,
            rxErrorsRate: 2.5,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 3,
            mtu: 1514,
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: 'JNP-QSFP-100G-LR',
              lanes: 4,
              rxMinDbm: -12.99,
              rxMaxDbm: -12.18,
              txMinDbm: 0.17,
              txMaxDbm: 0.7,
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
        },
      ],
    }
    const html = renderToStaticMarkup(createElement(BgpDetailPanel, { stub: stubWithHealth, onClose: vi.fn() }))
    expect(html).toContain('47.2 kpps')
    expect(html).toContain('247 B')
    expect(html).toContain('184 kpps')
    expect(html).toContain('1.1 kB')
    expect(html).toContain('100GBASE-LR4')
    expect(html).toContain('-13.0..-12.2 dBm')
    expect(html).toContain('RX LOW WARN')
    expect(html).toContain('role="meter"')
    expect(html).toContain('-13.6/-10.6')
    expect(html).toContain('+4.5/+5.5 dBm')
    expect(html).toContain('RX low warning (-13.0 dBm · thr: warn -10.6 / alm -13.6 dBm)')
    expect(html).toContain('MTU 1514')
    expect(html).toContain('3 flaps')
    expect(html).toContain('Active errors (2.5/s)')
  })

  test('test_BgpDetailPanel_backLabelAndAdminDownPort_rendersBackButtonAndMutedBadge', () => {
    const adminDownStub: BgpExternalStub = {
      ...DECIX_STUB,
      links: [
        {
          ...DECIX_STUB.links[0]!,
          operState: 'DOWN',
          adminState: 'DOWN',
          health: {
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
            carrierTransitions: 0,
            mtu: 9216,
            optic: null,
          },
        },
      ],
    }
    const html = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: adminDownStub,
        backLabel: '← Alarms',
        onClose: vi.fn(),
      }),
    )
    expect(html).toContain('← Alarms')
    expect(html).toContain('ADMIN DOWN')
    expect(html).not.toContain('Port DOWN')
  })

  test('test_BgpDetailPanel_rendersHoldTimeNotificationsAndQueueBadge', () => {
    const stubWithExtended: BgpExternalStub = {
      ...DECIX_STUB,
      sessions: [
        {
          ...DECIX_STUB.sessions[0]!,
          negotiatedHoldTime: 90,
          notificationsReceived: 2,
          notificationsSent: 0,
          lastNotificationErrorCodeReceived: 'CEASE',
          lastNotificationErrorSubcodeReceived: 'ADMINISTRATIVE_RESET',
          lastNotificationTimeReceived: '2026-11-29T09:59:00Z',
          queueInput: 0,
          queueOutput: 45,
        },
        {
          ...DECIX_STUB.sessions[1]!,
          negotiatedHoldTime: 60,
          notificationsReceived: 1,
          notificationsSent: 1,
          lastNotificationErrorCodeReceived: 'HOLD_TIMER_EXPIRED',
          queueInput: 10,
          queueOutput: 0,
        },
      ],
    }

    const html = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: stubWithExtended,
        onClose: vi.fn(),
        nowMs: Date.parse('2026-11-29T10:30:00Z'),
      }),
    )

    expect(html).toContain('hold 90s')
    expect(html).toContain('notif 2/0')
    expect(html).toContain('CEASE')
    expect(html).toContain('ADMINISTRATIVE_RESET')
    expect(html).toContain('Q 0/45')
    expect(html).toContain('hold 60s')
    expect(html).toContain('notif 1/1')
    expect(html).toContain('HOLD_TIMER_EXPIRED')
    expect(html).toContain('Q 10/0')
  })

  test('test_BgpDetailPanel_notifications_prefersNewerTxNotificationInlineOverStaleRx', () => {
    const nowMs = Date.parse('2026-11-29T10:30:00Z')
    const stubWithMixedTimes: BgpExternalStub = {
      ...DECIX_STUB,
      sessions: [
        {
          ...DECIX_STUB.sessions[0]!,
          established: true,
          notificationsReceived: 1,
          notificationsSent: 1,
          lastNotificationErrorCodeReceived: 'CEASE',
          lastNotificationTimeReceived: '2026-05-29T10:00:00Z', // 6 months old
          lastNotificationErrorCodeSent: 'HOLD_TIMER_EXPIRED',
          lastNotificationTimeSent: '2026-11-29T10:25:00Z', // 5 minutes old
        },
        {
          ...DECIX_STUB.sessions[1]!,
          established: false,
          notificationsReceived: 1,
          notificationsSent: 1,
          lastNotificationErrorCodeReceived: 'OPEN_MESSAGE_ERROR',
          lastNotificationTimeReceived: '2026-11-29T10:00:00Z',
          lastNotificationErrorCodeSent: 'FINITE_STATE_MACHINE_ERROR',
          lastNotificationTimeSent: '2026-11-29T10:00:00Z', // equal -> tie-break to rxCode
        },
      ],
    }

    const html = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: stubWithMixedTimes,
        onClose: vi.fn(),
        nowMs,
      }),
    )

    expect(html).toContain('>HOLD_TIMER_EXPIRED</span>')
    expect(html).not.toContain('>CEASE</span>')
    expect(html).toContain('>OPEN_MESSAGE_ERROR</span>')
    expect(html).not.toContain('>FINITE_STATE_MACHINE_ERROR</span>')
  })

  test('test_bgpDetailPanel_downCountDropsToZeroWhileDownOnly_keepsToggleClearable', () => {
    expect(shouldShowDownToggle(0, false)).toBe(false)
    expect(shouldShowDownToggle(2, false)).toBe(true)
    expect(shouldShowDownToggle(0, true)).toBe(true)
  })

  test('test_BgpDetailPanel_manySessions_marksFilterInputForMobileNoZoom', () => {
    const fourSessions = [
      DECIX_STUB.sessions[0]!,
      DECIX_STUB.sessions[1]!,
      { ...DECIX_STUB.sessions[0]!, asn: 64501, name: 'Peer 3' },
      { ...DECIX_STUB.sessions[0]!, asn: 64502, name: 'Peer 4' },
    ]
    const html = renderToStaticMarkup(
      createElement(BgpDetailPanel, {
        stub: { ...DECIX_STUB, sessions: fourSessions },
        onClose: vi.fn(),
        mobile: true,
      }),
    )
    const inputTag = html.match(/<input\b[^>]*aria-label="Filter BGP sessions"[^>]*>/)?.[0] ?? ''
    expect(inputTag).toContain('class="net3d-mobile-input"')
  })

})
