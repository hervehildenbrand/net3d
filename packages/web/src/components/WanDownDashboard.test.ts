import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import {
  WAN_OUTAGES_VERSION,
  type WanOutageRecord,
  type WanOutagesResponse,
} from '@net3d/shared'
import {
  filterDashboardOutages,
  historyWindowSinceMs,
  WanDownDashboard,
} from './WanDownDashboard'

const NOW_MS = Date.parse('2026-12-08T12:00:00Z')

const ACTIVE_BACKBONE: WanOutageRecord = {
  id: 'circuit:CID-AMS-FRA-1',
  category: 'backbone',
  status: 'down',
  title: 'ams-core-1 ↔ fra-core-1',
  subtitle: 'AMS1 ↔ FRA1 · 100G',
  sites: ['AMS1', 'FRA1'],
  devices: ['ams-core-1', 'fra-core-1'],
  interfaces: ['ams-core-1:et-0/0/1'],
  cids: ['CID-AMS-FRA-1'],
  provider: 'Telia',
  asn: null,
  capacityBps: 100e9,
  reasons: ['Port DOWN (ams-core-1:et-0/0/1)', 'IS-IS adjacency down'],
  startedAt: '2026-12-08T09:45:00Z', // 2h 15m before NOW_MS
  lastSeenAt: '2026-12-08T12:00:00Z',
  recoveredAt: null,
  durationSec: null,
  target: { type: 'circuit', cid: 'CID-AMS-FRA-1', siteA: 'AMS1', siteZ: 'FRA1' },
}

const ACTIVE_TRANSIT: WanOutageRecord = {
  id: 'bgp:ams1:transit:1299',
  category: 'transit',
  status: 'down',
  title: 'ams1 · Arelion · AS1299',
  subtitle: 'TRANSIT · 0/2 up',
  sites: ['AMS1'],
  devices: ['ams-peering-1'],
  interfaces: ['ams-peering-1:et-0/0/3'],
  cids: [],
  provider: 'Arelion',
  asn: 1299,
  capacityBps: 400e9,
  reasons: ['All BGP sessions down (0/2)'],
  startedAt: '2026-12-08T11:30:00Z', // 30m before NOW_MS
  lastSeenAt: '2026-12-08T12:00:00Z',
  recoveredAt: null,
  durationSec: null,
  target: { type: 'bgp', stubId: 'ams1:transit:1299', site: 'AMS1', category: 'transit' },
}

const ACTIVE_IX: WanOutageRecord = {
  id: 'bgp:fra2:ixp:DE-CIX',
  category: 'ixp',
  status: 'down',
  title: 'fra2 · DE-CIX',
  subtitle: 'IXP · 0/2 up',
  sites: ['FRA2'],
  devices: ['fra-peering-1'],
  interfaces: ['fra-peering-1:et-0/0/2'],
  cids: [],
  provider: 'DE-CIX',
  asn: 6695,
  capacityBps: 100e9,
  reasons: ['Port DOWN (fra-peering-1:et-0/0/2)'],
  startedAt: '2026-12-08T11:50:00Z', // 10m before NOW_MS
  lastSeenAt: '2026-12-08T12:00:00Z',
  recoveredAt: null,
  durationSec: null,
  target: { type: 'bgp', stubId: 'fra2:ixp:DE-CIX', site: 'FRA2', category: 'ixp' },
}

const ADMIN_DOWN_CIRCUIT: WanOutageRecord = {
  id: 'circuit:CID-MAINT-1',
  category: 'backbone',
  status: 'admin_down',
  title: 'ams-core-2 ↔ lon-core-1',
  subtitle: 'AMS1 ↔ LON1 · 100G',
  sites: ['AMS1', 'LON1'],
  devices: ['ams-core-2', 'lon-core-1'],
  interfaces: ['ams-core-2:et-0/0/8'],
  cids: ['CID-MAINT-1'],
  provider: 'Zayo',
  asn: null,
  capacityBps: 100e9,
  reasons: ['Admin shut (maintenance window)'],
  startedAt: '2026-12-08T08:00:00Z', // 4h before NOW_MS
  lastSeenAt: '2026-12-08T12:00:00Z',
  recoveredAt: null,
  durationSec: null,
  target: { type: 'circuit', cid: 'CID-MAINT-1', siteA: 'AMS1', siteZ: 'LON1' },
}

const RECOVERED_NORMAL: WanOutageRecord = {
  ...ACTIVE_BACKBONE,
  status: 'recovered',
  startedAt: '2026-12-08T06:00:00Z',
  lastSeenAt: '2026-12-08T06:45:00Z',
  recoveredAt: '2026-12-08T06:45:00Z',
  durationSec: 2700,
  resolution: 'recovered',
}

const RECOVERED_TO_ADMIN_DOWN: WanOutageRecord = {
  id: 'bgp:lon1:pni:13335',
  category: 'pni',
  status: 'recovered',
  title: 'lon1 · Cloudflare · AS13335',
  subtitle: 'PNI · 0/2 up',
  sites: ['LON1'],
  devices: ['lon-peering-1'],
  interfaces: ['lon-peering-1:et-0/0/6'],
  cids: [],
  provider: 'Cloudflare',
  asn: 13335,
  capacityBps: 100e9,
  reasons: ['Moved to maintenance shutdown'],
  startedAt: '2026-12-08T07:00:00Z',
  lastSeenAt: '2026-12-08T07:20:00Z',
  recoveredAt: '2026-12-08T07:20:00Z',
  durationSec: 1200,
  resolution: 'admin_down',
  target: { type: 'bgp', stubId: 'lon1:pni:13335', site: 'LON1', category: 'pni' },
}

function makeOutages(overrides: Partial<WanOutagesResponse> = {}): WanOutagesResponse {
  return {
    version: WAN_OUTAGES_VERSION,
    active: [ACTIVE_BACKBONE, ACTIVE_TRANSIT, ACTIVE_IX],
    adminDown: [ADMIN_DOWN_CIRCUIT],
    history: [RECOVERED_NORMAL, RECOVERED_TO_ADMIN_DOWN],
    summary: {
      activeTotal: 3,
      adminDownTotal: 1,
      recovered24h: 2,
      byCategory: { backbone: 1, transit: 1, ixp: 1, pni: 0, scrub: 0 },
      adminDownByCategory: { backbone: 1, transit: 0, ixp: 0, pni: 0, scrub: 0 },
    },
    lastPolledAt: '2026-12-08T11:59:30Z',
    updatedAt: '2026-12-08T11:59:30Z',
    ...overrides,
  }
}

describe('historyWindowSinceMs', () => {
  test('test_historyWindowSinceMs_computes24h7d30dAndAll', () => {
    expect(historyWindowSinceMs('24h', NOW_MS)).toBe(NOW_MS - 86_400_000)
    expect(historyWindowSinceMs('7d', NOW_MS)).toBe(NOW_MS - 7 * 86_400_000)
    expect(historyWindowSinceMs('30d', NOW_MS)).toBe(NOW_MS - 30 * 86_400_000)
    expect(historyWindowSinceMs('all', NOW_MS)).toBeNull()
  })
})

describe('filterDashboardOutages', () => {
  test('test_filterDashboardOutages_ixpPniCombinedFilter_includesBothIxpAndPni', () => {
    const activePni: WanOutageRecord = {
      ...RECOVERED_TO_ADMIN_DOWN,
      status: 'down',
      recoveredAt: null,
      durationSec: null,
      resolution: undefined,
    }
    const all = [ACTIVE_BACKBONE, ACTIVE_TRANSIT, ACTIVE_IX, activePni]

    const combined = filterDashboardOutages(all, { category: 'ixp_pni' })
    expect(combined.map((r) => r.id)).toEqual([ACTIVE_IX.id, activePni.id])

    // Single category filters still narrow cleanly
    expect(filterDashboardOutages(all, { category: 'ixp' }).map((r) => r.id)).toEqual([ACTIVE_IX.id])
    expect(filterDashboardOutages(all, { category: 'pni' }).map((r) => r.id)).toEqual([activePni.id])
  })
})

describe('WanDownDashboard', () => {
  test('test_WanDownDashboard_rendersKpiStripActiveDownBackboneTransitAndIx', () => {
    const html = renderToStaticMarkup(
      createElement(WanDownDashboard, {
        data: makeOutages(),
        isLoading: false,
        isError: false,
        onRefresh: vi.fn(),
        onClose: vi.fn(),
        onZoomOutage: vi.fn(),
        onInspectOutage: vi.fn(),
        nowMs: NOW_MS,
      }),
    )

    // Modal overlay positioning and ARIA dialog role
    expect(html).toContain('role="dialog"')
    expect(html).toContain('position:fixed')
    expect(html).toContain('z-index:55')

    // KPI strip cards
    expect(html).toContain('Active Down')
    expect(html).toContain('WAN Backbone')
    expect(html).toContain('Transit')
    expect(html).toContain('IX / PNI')
    expect(html).toContain('Admin Down')
    expect(html).toContain('Recovered (24h)')

    // Tab bar counts
    expect(html).toContain('Active Down (3)')
    expect(html).toContain('Admin Down (1)')
    expect(html).toContain('Recovered History (2)')

    // Active Down rows: category pills, titles, provider/ASN/CID/capacity, durations, flaps, actions
    expect(html).toContain('WAN')
    expect(html).toContain('TRANSIT')
    expect(html).toContain('IX')
    expect(html).toContain('ams-core-1 ↔ fra-core-1')
    expect(html).toContain('CID-AMS-FRA-1')
    expect(html).toContain('Telia')
    expect(html).toContain('100G')
    expect(html).toContain('2h 15m')
    expect(html).toContain('2× / 24h')
    expect(html).toContain('ams1 · Arelion · AS1299')
    expect(html).toContain('AS1299')
    expect(html).toContain('400G')
    expect(html).toContain('30m')
    expect(html).toContain('fra2 · DE-CIX')
    expect(html).toContain('10m')
    expect(html).toContain('Zoom')
    expect(html).toContain('Inspect')
  })

  test('test_WanDownDashboard_rendersAdminDownTabWithoutBlinkAnimation', () => {
    const html = renderToStaticMarkup(
      createElement(WanDownDashboard, {
        data: makeOutages(),
        isLoading: false,
        isError: false,
        onRefresh: vi.fn(),
        onClose: vi.fn(),
        onZoomOutage: vi.fn(),
        onInspectOutage: vi.fn(),
        initialTab: 'admin_down',
        nowMs: NOW_MS,
      }),
    )

    expect(html).toContain('ADMIN DOWN')
    expect(html).toContain('ams-core-2 ↔ lon-core-1')
    expect(html).toContain('CID-MAINT-1')
    expect(html).toContain('Zayo')
    expect(html).toContain('Admin shut (maintenance window)')
    expect(html).toContain('4h')
    expect(html).toContain('Zoom')
    expect(html).toContain('Inspect')
    // Strictly zero blinking or pulsing animation classes on Admin Down tab
    expect(html).not.toContain('link-down-blink-pill')
    expect(html).not.toContain('link-error-pulse-pill')
  })

  test('test_WanDownDashboard_rendersRecoveredHistoryTabWithTimestampsAndResolution', () => {
    const html = renderToStaticMarkup(
      createElement(WanDownDashboard, {
        data: makeOutages(),
        isLoading: false,
        isError: false,
        onRefresh: vi.fn(),
        onClose: vi.fn(),
        onZoomOutage: vi.fn(),
        onInspectOutage: vi.fn(),
        initialTab: 'history',
        nowMs: NOW_MS,
      }),
    )

    // Time window selector on History tab
    expect(html).toContain('24h')
    expect(html).toContain('7d')
    expect(html).toContain('30d')
    expect(html).toContain('All')

    // Resolution badges
    expect(html).toContain('RECOVERED')
    expect(html).toContain('→ ADMIN DOWN')

    // UTC timestamps and formatted durations
    expect(html).toContain('2026-12-08 06:00:00 UTC')
    expect(html).toContain('2026-12-08 06:45:00 UTC')
    expect(html).toContain('45m')
    expect(html).toContain('2026-12-08 07:00:00 UTC')
    expect(html).toContain('2026-12-08 07:20:00 UTC')
    expect(html).toContain('20m')

    // Record details + actions
    expect(html).toContain('lon1 · Cloudflare · AS13335')
    expect(html).toContain('Zoom')
    expect(html).toContain('Inspect')
  })

  test('test_WanDownDashboard_unobservedOutage_staysInDownTabAndSaysSinceWhen', () => {
    const unseen = { ...ACTIVE_BACKBONE, unobservedSince: '2026-12-08T10:42:00Z' }
    const closed: WanOutageRecord = { ...RECOVERED_NORMAL, resolution: 'not_observed' }
    const render = (initialTab: 'active' | 'history') =>
      renderToStaticMarkup(
        createElement(WanDownDashboard, {
          data: {
            version: WAN_OUTAGES_VERSION,
            active: [unseen],
            adminDown: [],
            history: [closed],
            summary: {
              activeTotal: 1, adminDownTotal: 0, recovered24h: 0,
              byCategory: { backbone: 1, transit: 0, ixp: 0, pni: 0, scrub: 0 },
              adminDownByCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
            },
            lastPolledAt: null,
            updatedAt: '2026-12-08T12:00:00Z',
          },
          isLoading: false, isError: false, onRefresh: vi.fn(), onClose: vi.fn(), onZoomOutage: vi.fn(),
          onInspectOutage: vi.fn(), initialTab, nowMs: NOW_MS,
        }),
      )
    expect(render('active')).toContain(unseen.title)
    expect(render('active')).toMatch(/not observed since [^<]*10:42/)
    expect(render('history')).toContain('NOT OBSERVED')
    expect(render('history')).not.toContain('RECOVERED')
  })

  test('test_WanDownDashboard_showsHonestDegradedBannerWhenFeedErrors', () => {
    const emptyData = makeOutages({
      active: [],
      adminDown: [],
      history: [],
      summary: {
        activeTotal: 0,
        adminDownTotal: 0,
        recovered24h: 0,
        byCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
        adminDownByCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
      },
      lastPolledAt: null,
    })

    const html = renderToStaticMarkup(
      createElement(WanDownDashboard, {
        data: emptyData,
        isLoading: false,
        isError: true,
        onRefresh: vi.fn(),
        onClose: vi.fn(),
        onZoomOutage: vi.fn(),
        onInspectOutage: vi.fn(),
        nowMs: NOW_MS,
      }),
    )

    expect(html).toContain('role="alert"')
    expect(html).toMatch(/unavailable|degraded|failed/i)
    expect(html).not.toContain('ALL CLEAR')
  })

  test('test_WanDownDashboard_mobileLayout_wrapsHeaderAndRespectsSafeArea', () => {
    const html = renderToStaticMarkup(
      createElement(WanDownDashboard, {
        data: makeOutages(),
        isLoading: false,
        isError: false,
        onRefresh: vi.fn(),
        onClose: vi.fn(),
        onZoomOutage: vi.fn(),
        onInspectOutage: vi.fn(),
        nowMs: NOW_MS,
      }),
    )

    expect(html).toContain('flex-wrap:wrap')
    expect(html).toContain('safe-area-inset-top')
    expect(html).toContain('safe-area-inset-bottom')
    expect(html).toContain('height:100dvh')
    expect(html).not.toMatch(/minmax\(\s*\d+px\s*,/i)
    expect(html).toContain('minmax(min(150px, 100%), 1fr)')
    expect(html).toContain('net3d-scroll-strip')
    expect(html).toContain('class="net3d-mobile-input"')
    expect(html).toContain('min-width:min(220px, 100%)')
  })
})
