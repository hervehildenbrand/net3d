import { describe, expect, test } from 'vitest'
import type { CableLive, CircuitLive, DeviceCableEnd, LiveIface, SiteTelemetry } from '@net3d/shared'
import { theme } from '../theme'
import {
  bundleColor,
  dcLinkRates,
  describedTooltipRows,
  deviceTooltipRows,
  dirLive,
  DOWN_ALERT_COLOR,
  ERROR_ALERT_COLOR,
  formatCableTooltip,
  formatPct,
  ifaceLive,
  liveColor,
  summarizeRackTelemetry,
  utilColor,
  utilT,
  type DirGroup,
} from './liveTelemetry'
import type { SiteCable, SiteRack } from '../hooks/useSiteDetail'

describe('utilT', () => {
  test('test_utilColor_log_anchors_low_mid_high', () => {
    // log10(0.01) = -2, so utilT = (-2 + 2) / 4 = 0
    expect(utilT(0.01)).toBeCloseTo(0, 6)
    // log10(1) = 0, so utilT = (0 + 2) / 4 = 0.5
    expect(utilT(1)).toBeCloseTo(0.5, 6)
    // log10(100) = 2, so utilT = (2 + 2) / 4 = 1
    expect(utilT(100)).toBeCloseTo(1, 6)
  })

  test('test_utilColor_zero_returns_low', () => {
    expect(utilT(0)).toBe(0)
    expect(utilColor(0)).toBe(theme.heatmap.low)
  })

  test('test_utilColor_monotonic_across_decades', () => {
    const vals = [0.01, 0.1, 1, 10, 100]
    const ts = vals.map(utilT)
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]).toBeGreaterThan(ts[i - 1]!)
    }
  })
})

describe('formatPct', () => {
  test('test_formatPct_precision_by_magnitude', () => {
    expect(formatPct(0)).toBe('0')
    expect(formatPct(0.003)).toBe('<0.01')
    expect(formatPct(0.01)).toBe('0.01')
    expect(formatPct(0.996)).toBe('1.0')
    expect(formatPct(9.96)).toBe('10')
    expect(formatPct(12.3)).toBe('12')
    expect(formatPct(99.5)).toBe('100')
  })
})

describe('utilColor', () => {
  test('test_utilColor_over_hundred_clamps_to_heatmap_high', () => {
    const c = utilColor(130)
    expect(c).toBe(theme.heatmap.high)
    expect(c).toMatch(/^#[0-9a-f]{6}$/)
  })
})

describe('liveColor', () => {
  test.each<[string, CableLive, string]>([
    ['stale_wins_over_pct_returns_noData', { pct: 70, bps: 7e9, stale: true }, theme.heatmap.noData],
    ['stale_wins_over_errorRate_returns_noData', { pct: 1, bps: 1e8, stale: true, errorRate: 5 }, theme.heatmap.noData],
    ['active_errorRate_wins_over_pct_returns_errorOrange', { pct: 1, bps: 1e8, stale: false, errorRate: 3.2 }, '#ea580c'],
    ['pct_null_not_stale_returns_cable_up', { pct: null, bps: null, stale: false }, theme.cable.up],
    ['pct_present_returns_utilColor', { pct: 40, bps: 4e9, stale: false }, utilColor(40)],
  ])('test_liveColor_%s', (_name, live, expected) => {
    expect(liveColor(live)).toBe(expected)
  })

  test('test_alertColorTokens_distinguishErrorOrangeFromDownCrimson', () => {
    expect(ERROR_ALERT_COLOR).toBe('#ea580c')
    expect(DOWN_ALERT_COLOR).toBe('#dc2626')
    expect(theme.alert.error).toBe('#ea580c')
    expect(theme.alert.down).toBe('#dc2626')
  })
})

describe('bundleColor', () => {
  test('test_bundleColor_max_member_pct_used', () => {
    const live = new Map<string, CableLive>([
      ['a', { pct: 30, bps: 3e9, stale: false }],
      ['b', { pct: 70, bps: 7e9, stale: false }],
    ])
    expect(bundleColor(['a', 'b'], live)).toBe(utilColor(70))
  })

  test('test_bundleColor_only_stale_members_returns_noData', () => {
    const live = new Map<string, CableLive>([
      ['a', { pct: null, bps: null, stale: true }],
      ['b', { pct: null, bps: null, stale: true }],
    ])
    expect(bundleColor(['a', 'b'], live)).toBe(theme.heatmap.noData)
  })

  test('test_bundleColor_no_member_in_map_returns_null', () => {
    const live = new Map<string, CableLive>()
    expect(bundleColor(['a', 'b'], live)).toBeNull()
  })

  test('test_bundleColor_live_without_pct_returns_cable_up', () => {
    const live = new Map<string, CableLive>([
      ['a', { pct: null, bps: null, stale: false }],
      ['b', { pct: null, bps: null, stale: false }],
    ])
    expect(bundleColor(['a', 'b'], live)).toBe(theme.cable.up)
  })

  test('test_bundleColor_stale_member_pct_excluded_from_max', () => {
    // a is stale but still carries a lingering pct (a third-party collector could send this);
    // the busiest *live* member (b, 20%) must win, not the stale one (90%).
    const live = new Map<string, CableLive>([
      ['a', { pct: 90, bps: 9e9, stale: true }],
      ['b', { pct: 20, bps: 2e9, stale: false }],
    ])
    expect(bundleColor(['a', 'b'], live)).toBe(utilColor(20))
  })

  test('test_bundleColor_active_errorRate_member_returns_errorOrange', () => {
    const live = new Map<string, CableLive>([
      ['a', { pct: 1, bps: 1e8, stale: false, errorRate: 4 }],
      ['b', { pct: 20, bps: 2e9, stale: false }],
    ])
    expect(bundleColor(['a', 'b'], live)).toBe('#ea580c')
  })
})

describe('ifaceLive', () => {
  test('test_ifaceLive_undefined_returns_null', () => {
    expect(ifaceLive(undefined)).toBeNull()
  })

  test('test_ifaceLive_stale_returns_noData_text', () => {
    const iface: LiveIface = { rxBps: 1, txBps: 1, capacityBps: 100, stale: true }
    expect(ifaceLive(iface)).toEqual({ text: 'stale', color: theme.heatmap.noData })
  })

  test('test_ifaceLive_both_rates_null_returns_null', () => {
    const iface: LiveIface = { rxBps: null, txBps: null, capacityBps: 100, stale: false }
    expect(ifaceLive(iface)).toBeNull()
  })

  test('test_ifaceLive_with_capacity_shows_percent_and_utilColor', () => {
    const iface: LiveIface = { rxBps: 1.5e6, txBps: 12.3e9, capacityBps: 100e9, stale: false }
    // 12.3% → formatPct → '12' (rounds down to integer for >= 10)
    expect(ifaceLive(iface)).toEqual({ text: '↓1.5 Mbps ↑12.3 Gbps 12%', color: utilColor(12.3) })
  })

  test('test_ifaceLive_without_capacity_omits_percent_and_uses_cable_up', () => {
    const iface: LiveIface = { rxBps: 1.5e6, txBps: 12.3e9, capacityBps: null, stale: false }
    expect(ifaceLive(iface)).toEqual({ text: '↓1.5 Mbps ↑12.3 Gbps', color: theme.cable.up })
  })

  test('test_ifaceLive_one_direction_null_defaults_to_zero', () => {
    const iface: LiveIface = { rxBps: null, txBps: 1e6, capacityBps: null, stale: false }
    expect(ifaceLive(iface)).toEqual({ text: '↓0 bps ↑1 Mbps', color: theme.cable.up })
  })

  test('test_ifaceLive_sub_one_percent_not_coloured_as_zero', () => {
    // 0.5% should use the log scale, not the same color as 0%
    const iface: LiveIface = { rxBps: 0, txBps: 5e7, capacityBps: 10e9, stale: false }
    const result = ifaceLive(iface)!
    expect(result.color).not.toBe(theme.heatmap.low) // not same as 0%
    expect(result.color).toBe(utilColor(0.5))
    expect(result.text).toMatch(/0\.50%$/)
  })

  test('test_ifaceLive_active_errorRate_highlights_errorOrange_with_rate_badge', () => {
    const iface: LiveIface = { rxBps: 5e7, txBps: 1e7, capacityBps: 10e9, stale: false, rxErrorsRate: 4.5 }
    const result = ifaceLive(iface)!
    expect(result.color).toBe('#ea580c')
    expect(result.text).toContain('⚠ 4.5 err/s')
  })
})

describe('dcLinkRates', () => {
  const dir = (bps: number): DirGroup => ({ color: '#fff', bps, pct: 50 })

  test('test_dcLinkRates_no_live_returns_null', () => {
    expect(dcLinkRates(undefined)).toBeNull()
    expect(dcLinkRates(null)).toBeNull()
  })

  test('test_dcLinkRates_both_directions_returns_combined_string', () => {
    expect(dcLinkRates({ out: dir(7.3e9), in: dir(2.1e9) })).toBe('out 7.3 Gbps · in 2.1 Gbps')
  })

  test('test_dcLinkRates_out_null_returns_in_only', () => {
    expect(dcLinkRates({ out: null, in: dir(915.6e6) })).toBe('in 915.6 Mbps')
  })

  test('test_dcLinkRates_in_null_returns_out_only', () => {
    expect(dcLinkRates({ out: dir(1.5e9), in: null })).toBe('out 1.5 Gbps')
  })

  test('test_dcLinkRates_both_null_returns_null', () => {
    expect(dcLinkRates({ out: null, in: null })).toBeNull()
  })
})

describe('dirLive', () => {
  const c = (dirs: CircuitLive['dirs'], stale = false): CircuitLive => ({ pct: null, bps: null, stale, dirs })

  test('test_dirLive_sums_rate_and_colours_by_busiest_circuit_in_that_direction', () => {
    const live = new Map<string, CircuitLive>([
      ['a', c({ AMS1: { bps: 3e9, pct: 30 }, FRA1: { bps: 1e9, pct: 10 } })],
      ['b', c({ AMS1: { bps: 7e9, pct: 70 }, FRA1: { bps: 2e9, pct: 20 } })],
    ])
    expect(dirLive(['a', 'b'], live, 'AMS1')).toEqual({ color: utilColor(70), bps: 10e9, pct: 70 })
    expect(dirLive(['a', 'b'], live, 'FRA1')).toEqual({ color: utilColor(20), bps: 3e9, pct: 20 })
  })

  test('test_dirLive_skips_stale_circuits', () => {
    const live = new Map<string, CircuitLive>([
      ['a', c({ AMS1: { bps: 3e9, pct: 30 } })],
      ['b', c({ AMS1: { bps: 9e9, pct: 90 } }, true)],
    ])
    expect(dirLive(['a', 'b'], live, 'AMS1')).toEqual({ color: utilColor(30), bps: 3e9, pct: 30 })
  })

  test('test_dirLive_all_stale_is_grey_without_rate', () => {
    const live = new Map<string, CircuitLive>([['a', c({ AMS1: { bps: 3e9, pct: 30 } }, true)]])
    expect(dirLive(['a'], live, 'AMS1')).toEqual({ color: theme.heatmap.noData, bps: null, pct: null })
  })

  test('test_dirLive_no_telemetry_for_the_link_returns_null', () => {
    expect(dirLive(['a'], new Map(), 'AMS1')).toBeNull()
  })

  test('test_dirLive_direction_unknown_is_up_green_without_rate', () => {
    const live = new Map<string, CircuitLive>([['a', c(undefined)]])
    expect(dirLive(['a'], live, 'AMS1')).toEqual({ color: theme.cable.up, bps: null, pct: null })
  })
})

describe('describedTooltipRows', () => {
  // Shared fixture: documented + 6 described cables from leaf-1 + 2 from leaf-2
  const documented: { id: string; a: DeviceCableEnd | null; b: DeviceCableEnd | null }[] = [
    { id: 'c1', a: { kind: 'device', name: 'ethernet49', deviceName: 'leaf-1', rackName: 'R1' }, b: { kind: 'device', name: 'Ethernet1', deviceName: 'spine-1', rackName: 'R2' } },
    { id: 'c2', a: { kind: 'device', name: 'ETH3', deviceName: 'srv-01', rackName: 'R1' }, b: { kind: 'device', name: 'Ethernet7', deviceName: 'oob-01', rackName: 'R1' } },
    { id: 'c3', a: { kind: 'device', name: 'PSU1', deviceName: 'srv-01', rackName: 'R1' }, b: { kind: 'device', name: 'out1', deviceName: 'pdu-a', rackName: 'R1' } },
  ]

  // Described cables (a = leaf end, b = server end)
  const described: { id: string; a: DeviceCableEnd | null; b: DeviceCableEnd | null }[] = [
    { id: 'desc:leaf-1:Ethernet1', a: { kind: 'device', name: 'Ethernet1', deviceName: 'leaf-1', rackName: 'R1' }, b: { kind: 'device', name: 'eth0', deviceName: 'srv-01', rackName: 'R1' } },
    { id: 'desc:leaf-1:Ethernet2', a: { kind: 'device', name: 'Ethernet2', deviceName: 'leaf-1', rackName: 'R1' }, b: { kind: 'device', name: 'eth2', deviceName: 'Srv-02', rackName: 'R1' } },
    { id: 'desc:leaf-1:Ethernet3', a: { kind: 'device', name: 'Ethernet3', deviceName: 'leaf-1', rackName: 'R1' }, b: { kind: 'device', name: 'eth0', deviceName: 'db_01', rackName: 'R1' } },
    { id: 'desc:leaf-1:Ethernet4', a: { kind: 'device', name: 'Ethernet4', deviceName: 'leaf-1', rackName: 'R1' }, b: { kind: 'device', name: 'eth0', deviceName: 'srv-99', rackName: 'R2' } },
    { id: 'desc:leaf-1:Ethernet5', a: { kind: 'device', name: 'Ethernet5', deviceName: 'leaf-1', rackName: 'R1' }, b: { kind: 'device', name: 'enp3s0f0', deviceName: 'stor-01', rackName: 'R1' } },
    { id: 'desc:leaf-1:Ethernet6', a: { kind: 'device', name: 'Ethernet6', deviceName: 'leaf-1', rackName: 'R1' }, b: { kind: 'device', name: 'eth0', deviceName: 'srv-01', rackName: 'R1' } },
    { id: 'desc:leaf-2:Ethernet1', a: { kind: 'device', name: 'Ethernet1', deviceName: 'leaf-2', rackName: 'R1' }, b: { kind: 'device', name: 'eth2', deviceName: 'srv-01', rackName: 'R1' } },
    { id: 'desc:leaf-2:Ethernet2', a: { kind: 'device', name: 'Ethernet2', deviceName: 'leaf-2', rackName: 'R1' }, b: { kind: 'device', name: 'eth3', deviceName: 'Srv-02', rackName: 'R1' } },
  ]

  const rackCables = [...documented, ...described]

  test('test_describedTooltipRows_lists_server_described_links_without_telemetry', () => {
    // srv-01 has 3 described links (eth0 x2, eth2)
    const rows = describedTooltipRows(rackCables, 'srv-01', undefined)
    expect(rows).toEqual([
      'eth0 ⇢ leaf-1:Ethernet1',
      'eth0 ⇢ leaf-1:Ethernet6',
      'eth2 ⇢ leaf-2:Ethernet1',
    ])
  })

  test('test_describedTooltipRows_shows_rates_when_telemetry_present', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Ethernet1: { rxBps: 2e9, txBps: 5e9, capacityBps: 25e9, stale: false },
          Ethernet6: { rxBps: null, txBps: null, capacityBps: 25e9, stale: true },
        },
      },
    }
    const rows = describedTooltipRows(rackCables, 'srv-01', telemetry)
    // Rates are from the leaf end, mirrored: server rx = leaf tx, server tx = leaf rx
    expect(rows).toEqual([
      'eth0 ⇢ leaf-1:Ethernet1 ↓5 Gbps ↑2 Gbps 20%',
      'eth0 ⇢ leaf-1:Ethernet6 stale',
      'eth2 ⇢ leaf-2:Ethernet1',
    ])
  })

  test('test_describedTooltipRows_Srv02_matches_case_insensitively', () => {
    const rows = describedTooltipRows(rackCables, 'Srv-02', undefined)
    expect(rows).toEqual([
      'eth2 ⇢ leaf-1:Ethernet2',
      'eth3 ⇢ leaf-2:Ethernet2',
    ])
  })

  test('test_describedTooltipRows_leaf_returns_empty', () => {
    // Leaves are the a end, never the b end, so they have no described links from their perspective
    const rows = describedTooltipRows(rackCables, 'leaf-1', undefined)
    expect(rows).toEqual([])
  })

  test('test_describedTooltipRows_truncates_at_max_with_more_suffix', () => {
    // Add two more links to srv-01 so it has 5 total
    const extra: { id: string; a: DeviceCableEnd | null; b: DeviceCableEnd | null }[] = [
      { id: 'desc:leaf-2:Ethernet8', a: { kind: 'device', name: 'Ethernet8', deviceName: 'leaf-2', rackName: 'R1' }, b: { kind: 'device', name: 'eth1', deviceName: 'srv-01', rackName: 'R1' } },
      { id: 'desc:leaf-2:Ethernet9', a: { kind: 'device', name: 'Ethernet9', deviceName: 'leaf-2', rackName: 'R1' }, b: { kind: 'device', name: 'eth10', deviceName: 'srv-01', rackName: 'R1' } },
    ]
    const allCables = [...rackCables, ...extra]
    const rows = describedTooltipRows(allCables, 'srv-01', undefined)
    expect(rows).toEqual([
      'eth0 ⇢ leaf-1:Ethernet1',
      'eth0 ⇢ leaf-1:Ethernet6',
      'eth1 ⇢ leaf-2:Ethernet8',
      '+2 more',
    ])
  })
})

describe('summarizeRackTelemetry & deviceTooltipRows & formatCableTooltip', () => {
  const makeDev = (id: string, name: string, roleName: string, position: number | null) => ({
    id,
    name,
    position,
    face: 'FRONT',
    roleName,
    roleColor: '2563eb',
    uHeight: 1,
    model: 'Switch',
    manufacturer: 'Arista',
    isFullDepth: roleName === 'Server',
    status: 'active',
  })

  const rack: SiteRack = {
    id: 'r1',
    name: 'AMS1-SRV-01',
    uHeight: 42,
    location: 'Hall A',
    devices: [
      makeDev('d-l1', 'leaf-1', 'Leaf', 42),
      makeDev('d-pp', 'pp-1', 'Patch Panel', 39),
      makeDev('d-s1', 'srv-01', 'Server', 20),
      makeDev('d-pdu', 'pdu-A', 'PDU', null),
    ],
  }

  const cables: SiteCable[] = [
    // leaf-1 -> pp-1 front
    {
      id: 'c-patch',
      type: 'smf-os2',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'Ethernet1', deviceName: 'leaf-1', rackName: 'AMS1-SRV-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      b: { kind: 'device', name: 'Front1', deviceName: 'pp-1', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'front-port', pairedPort: 'Rear1' },
    },
    // pp-1 rear -> remote rack xc-1 -> spine-01
    {
      id: 'c-out',
      type: 'smf-os2',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'Rear1', deviceName: 'pp-1', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'rear-port' },
      b: { kind: 'device', name: 'Rear1', deviceName: 'xc-1', rackName: 'AMS1-NET-01', ifaceType: null, termType: 'rear-port' },
    },
    {
      id: 'c-far',
      type: 'smf-os2',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'Front1', deviceName: 'xc-1', rackName: 'AMS1-NET-01', ifaceType: null, termType: 'front-port', pairedPort: 'Rear1' },
      b: { kind: 'device', name: 'leaf1-1', deviceName: 'spine-01', rackName: 'AMS1-NET-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
    },
    // leaf-1 -> srv-01 intra-rack
    {
      id: 'c-srv',
      type: 'dac-passive',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'Server-01', deviceName: 'leaf-1', rackName: 'AMS1-SRV-01', ifaceType: '25gbase-x-sfp28', termType: 'interface' },
      b: { kind: 'device', name: 'eth0', deviceName: 'srv-01', rackName: 'AMS1-SRV-01', ifaceType: '25gbase-x-sfp28', termType: 'interface' },
    },
    // power cord to pdu-A (excluded from data link summary)
    {
      id: 'c-pwr',
      type: 'power',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'PSU1', deviceName: 'srv-01', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'other' },
      b: { kind: 'device', name: 'Outlet-1', deviceName: 'pdu-A', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'other' },
    },
  ]

  const telemetry: SiteTelemetry = {
    devices: {
      'leaf-1': {
        Ethernet1: { rxBps: 28e9, txBps: 19e9, capacityBps: 100e9, stale: false },
        'Server-01': { rxBps: 6e9, txBps: 14e9, capacityBps: 25e9, stale: false },
      },
    },
  }

  test('test_summarizeRackTelemetry_propagatesPatchPanelAndMirrorsServerRates', () => {
    const summary = summarizeRackTelemetry(rack, cables, telemetry)
    // Outgoing trunk from pp-1 carries leaf-1's propagated rates and resolves to AMS1-NET-01 / spine-01
    expect(summary.outgoingTrunks).toHaveLength(1)
    const trk = summary.outgoingTrunks[0]!
    expect(trk.destRack).toBe('AMS1-NET-01')
    expect(trk.rxBps).toBe(28e9)
    expect(trk.txBps).toBe(19e9)
    expect(trk.pct).toBeCloseTo(28, 4)
    expect(trk.cableIds).toEqual(['c-out'])

    // Rack boundary total sums outgoing trunks (does NOT double-count intra-rack leaf<->server)
    expect(summary.rackTotal.rxBps).toBe(28e9)
    expect(summary.rackTotal.txBps).toBe(19e9)

    // Unmonitored server mirrors leaf-1:Server-01 (server rx = leaf tx = 14G, server tx = leaf rx = 6G)
    const srv = summary.byDevice.get('srv-01')!
    expect(srv.rxBps).toBe(14e9)
    expect(srv.txBps).toBe(6e9)
    expect(srv.maxPct).toBeCloseTo(56, 4)

    // Patch panel reflects pass-through traffic
    expect(summary.byDevice.get('pp-1')?.rxBps).toBe(28e9)
  })

  test('test_deviceTooltipRows_includesDocumentedCablesSortedByLiveTraffic', () => {
    const rows = deviceTooltipRows(cables, 'leaf-1', telemetry)
    expect(rows.length).toBe(2)
    // Ethernet1 (28G) sorts ahead of Server-01 (14G)
    expect(rows[0]).toContain('Ethernet1')
    expect(rows[0]).toContain('28 Gbps')
    expect(rows[1]).toContain('Server-01')
    expect(rows[1]).toContain('14 Gbps')
  })

  test('test_formatCableTooltip_returnsStructuredLinesWithRateAndDestination', () => {
    const summary = summarizeRackTelemetry(rack, cables, telemetry)
    const srvLink = summary.links.find((l) => l.cableId === 'c-srv')!
    const tip = formatCableTooltip(srvLink)
    expect(tip.title).toContain('leaf-1:Server-01')
    expect(tip.title).toContain('srv-01:eth0')
    expect(tip.meta).toContain('25G')
    expect(tip.rate).toContain('14 Gbps')
  })

  test('test_summarizeRackTelemetry_handlesStaleIntraOnlyAndDanglingCircuitTrunks', () => {
    const extraCables: SiteCable[] = [
      {
        id: 'c-cir',
        type: 'smf-os2',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Ethernet2', deviceName: 'leaf-1', rackName: 'AMS1-SRV-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
        b: { kind: 'circuit', name: 'CID-99', deviceName: null, rackName: null, ifaceType: null },
      },
      {
        id: 'c-dang',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Ethernet3', deviceName: 'leaf-1', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'interface' },
        b: null,
      },
    ]
    const staleTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Ethernet2: { rxBps: null, txBps: null, capacityBps: 100e9, stale: true },
        },
      },
    }
    const summary = summarizeRackTelemetry(rack, extraCables, staleTel)
    expect(summary.rackTotal.stale).toBe(true)
    expect(summary.rackTotal.hasLive).toBe(true)
    const cir = summary.outgoingTrunks.find((t) => t.destLabel.includes('CID-99'))!
    expect(cir.stale).toBe(true)
    expect(cir.color).toBe(theme.heatmap.noData)
    expect(summary.outgoingTrunks.some((t) => t.destLabel === '(dangling)')).toBe(true)
    const staleLink = summary.links.find((l) => l.cableId === 'c-cir')!
    expect(formatCableTooltip(staleLink).rate).toBe('stale')
  })

  test('test_summarizeRackTelemetry_mergesMultipleLocalSwitchesTargetingSameDestRack', () => {
    const multiRack: SiteRack = {
      ...rack,
      devices: [
        makeDev('d-l1', 'lf625', 'Leaf', 43),
        makeDev('d-l2', 'lf626', 'Leaf', 42),
        makeDev('d-oob', 'oob613', 'OOB', 41),
      ],
    }
    const multiCables: SiteCable[] = [
      {
        id: 'u1',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'et49', deviceName: 'lf625', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'interface' },
        b: { kind: 'device', name: 'et1', deviceName: 'sp601', rackName: 'storage_1', ifaceType: null, termType: 'interface' },
      },
      {
        id: 'u2',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'et49', deviceName: 'lf626', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'interface' },
        b: { kind: 'device', name: 'et2', deviceName: 'sp601', rackName: 'storage_1', ifaceType: null, termType: 'interface' },
      },
      {
        id: 'u3',
        type: null,
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'et49', deviceName: 'oob613', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'interface' },
        b: { kind: 'device', name: 'et13', deviceName: 'oob655', rackName: 'storage_1', ifaceType: null, termType: 'interface' },
      },
    ]
    const summary = summarizeRackTelemetry(multiRack, multiCables, undefined)
    // All 3 switches targeting storage_1 merge into one clean destination-rack trunk
    expect(summary.outgoingTrunks).toHaveLength(1)
    const trk = summary.outgoingTrunks[0]!
    expect(trk.destRack).toBe('storage_1')
    expect(trk.count).toBe(3)
    expect(trk.localDevices).toEqual(['lf625', 'lf626', 'oob613'])
    expect(trk.destLabel).toBe('storage_1 / sp601 +1')
  })

  test('test_summarizeRackTelemetry_propagatesActiveErrorsToLinksTrunksDevicesTotalsAndTooltips', () => {
    const errTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Ethernet1: { rxBps: 1e9, txBps: 1e9, capacityBps: 100e9, stale: false, rxErrorsRate: 12.4 },
          'Server-01': { rxBps: 20e9, txBps: 20e9, capacityBps: 25e9, stale: false, txErrorsRate: 3.5 },
        },
      },
    }
    const summary = summarizeRackTelemetry(rack, cables, errTel)

    // Outgoing trunk picks up errorRate, colors warm orange, and sorts first
    expect(summary.outgoingTrunks).toHaveLength(1)
    const trk = summary.outgoingTrunks[0]!
    expect(trk.errorRate).toBeCloseTo(12.4, 4)
    expect(trk.color).toBe(ERROR_ALERT_COLOR)

    // Individual links carry errorRate & orange color, and tooltip surfaces alert string
    const outLink = summary.links.find((l) => l.cableId === 'c-out')!
    const srvLink = summary.links.find((l) => l.cableId === 'c-srv')!
    expect(outLink.errorRate).toBeCloseTo(12.4, 4)
    expect(outLink.color).toBe(ERROR_ALERT_COLOR)
    expect(srvLink.errorRate).toBeCloseTo(3.5, 4)
    expect(srvLink.color).toBe(ERROR_ALERT_COLOR)
    expect(formatCableTooltip(srvLink).alert).toContain('3.5 err/s')

    // Device & rack totals aggregate active errors (deduplicating c-patch pass-through cord in both count & rate)
    expect(summary.byDevice.get('leaf-1')!.errorRate).toBeCloseTo(15.9, 4)
    expect(summary.byDevice.get('leaf-1')!.color).toBe(ERROR_ALERT_COLOR)
    expect(summary.rackTotal.errorCount).toBe(2) // c-out (via c-patch) + c-srv (intra); pass-through cord not double-counted
    expect(summary.rackTotal.errorRate).toBeCloseTo(15.9, 4) // c-patch pass-through is not double-counted

    // Stale error readings never trigger active errors
    const staleErrTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Ethernet1: { rxBps: 1e9, txBps: 1e9, capacityBps: 100e9, stale: true, rxErrorsRate: 50 },
        },
      },
    }
    const staleSummary = summarizeRackTelemetry(rack, cables, staleErrTel)
    expect(staleSummary.outgoingTrunks[0]!.errorRate).toBe(0)
    expect(staleSummary.rackTotal.errorCount).toBe(0)
    expect(staleSummary.rackTotal.errorRate).toBe(0)
  })

  test('test_summarizeRackTelemetry_infraDownVsServerDownAndDiscards_filtersServerNoise', () => {
    // 1. Outgoing spine uplink DOWN (through patch panel) + powered-off server access port DOWN
    const downTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Ethernet1: { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, operState: 'NOT_PRESENT' },
          'Server-01': { rxBps: 0, txBps: 0, capacityBps: 25e9, stale: false, operState: 'DOWN' },
        },
      },
    }
    const summary = summarizeRackTelemetry(rack, cables, downTel)

    // Outgoing trunk & its pass-through patch cord are infra-down (alarming)
    expect(summary.outgoingTrunks[0]!.downCount).toBe(1)
    expect(summary.outgoingTrunks[0]!.color).toBe('#dc2626')
    const outLink = summary.links.find((l) => l.cableId === 'c-out')!
    const patchLink = summary.links.find((l) => l.cableId === 'c-patch')!
    const srvLink = summary.links.find((l) => l.cableId === 'c-srv')!
    expect(outLink.isDown).toBe(true)
    expect(outLink.isInfraDown).toBe(true)
    expect(patchLink.isDown).toBe(true)
    expect(patchLink.isInfraDown).toBe(true)

    // Powered-off server access port is isDown (static crimson) but NOT isInfraDown (no blinking alarm)
    expect(srvLink.isDown).toBe(true)
    expect(srvLink.isInfraDown).toBe(false)
    expect(srvLink.color).toBe('#dc2626')
    expect(formatCableTooltip(srvLink).alert).toBe('Link DOWN')

    // Rack total & leaf-1 count ONLY the 1 deduplicated infra-down uplink (not the server port, not double-counting c-patch)
    expect(summary.rackTotal.downCount).toBe(1)
    expect(summary.byDevice.get('leaf-1')!.downCount).toBe(1)
    expect(summary.byDevice.get('leaf-1')!.color).toBe('#dc2626')

    // 2. Server-only DOWN (uplink healthy): rackTotal.downCount === 0, leaf-1 stays healthy green/util
    const srvOnlyTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Ethernet1: { rxBps: 5e9, txBps: 5e9, capacityBps: 100e9, stale: false },
          'Server-01': { rxBps: 0, txBps: 0, capacityBps: 25e9, stale: false, operState: 'DOWN' },
        },
      },
    }
    const srvOnlySummary = summarizeRackTelemetry(rack, cables, srvOnlyTel)
    expect(srvOnlySummary.rackTotal.downCount).toBe(0)
    expect(srvOnlySummary.byDevice.get('leaf-1')!.downCount).toBe(0)
    expect(srvOnlySummary.byDevice.get('leaf-1')!.color).not.toBe('#dc2626')

    // 3. Active discards without errors/down -> Tier 3 static amber
    const discTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Ethernet1: { rxBps: 5e9, txBps: 5e9, capacityBps: 100e9, stale: false, txDiscardsRate: 953 },
        },
      },
    }
    const discSummary = summarizeRackTelemetry(rack, cables, discTel)
    expect(discSummary.outgoingTrunks[0]!.discardRate).toBeCloseTo(953, 1)
    expect(discSummary.outgoingTrunks[0]!.color).toBe('#d97706')
    expect(discSummary.rackTotal.discardCount).toBe(1)
    expect(formatCableTooltip(discSummary.links.find((l) => l.cableId === 'c-out')!).alert).toContain('953 disc/s')
  })

  test('test_outgoingTrunksSort_equalRateAndCount_breaksTieDeterministicallyById', () => {
    const tieRack: SiteRack = {
      id: 'r-tie',
      name: 'R-TIE',
      location: 'Hall A',
      uHeight: 42,
      devices: [makeDev('d-leaf', 'leaf-1', 'Leaf', 40)],
    }
    // Eth1 connects to R-Z and Eth2 connects to R-A, so links.sort (by localPort) puts R-Z first.
    // Without id tie-breaker on outgoingTrunks.sort, R-Z stays ahead of R-A!
    const tieCables: SiteCable[] = [
      {
        id: 'c-z',
        type: 'smf-os2',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Eth1', deviceName: 'leaf-1', rackName: 'R-TIE', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
        b: { kind: 'device', name: 'Eth1', deviceName: 'sp-z', rackName: 'R-Z', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      },
      {
        id: 'c-a',
        type: 'smf-os2',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Eth2', deviceName: 'leaf-1', rackName: 'R-TIE', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
        b: { kind: 'device', name: 'Eth1', deviceName: 'sp-a', rackName: 'R-A', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      },
    ]
    const eqTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Eth1: { rxBps: 10e9, txBps: 10e9, capacityBps: 100e9, stale: false },
          Eth2: { rxBps: 10e9, txBps: 10e9, capacityBps: 100e9, stale: false },
        },
      },
    }
    const sum1 = summarizeRackTelemetry(tieRack, tieCables, eqTel)
    expect(sum1.outgoingTrunks.map((t) => t.id)).toEqual(['R-A', 'R-Z'])

    // Minor bps flip (< 1.5x) with prevOrder keeps both outgoingTrunks and links stable
    const jitterTel: SiteTelemetry = {
      devices: {
        'leaf-1': {
          Eth1: { rxBps: 11e9, txBps: 11e9, capacityBps: 100e9, stale: false },
          Eth2: { rxBps: 10e9, txBps: 10e9, capacityBps: 100e9, stale: false },
        },
      },
    }
    const sum2 = summarizeRackTelemetry(tieRack, tieCables, jitterTel, {
      links: sum1.links.map((l) => l.cableId),
      outgoingTrunks: sum1.outgoingTrunks.map((t) => t.id),
    })
    expect(sum2.outgoingTrunks.map((t) => t.id)).toEqual(['R-A', 'R-Z'])
    expect(sum2.links.map((l) => l.cableId)).toEqual(sum1.links.map((l) => l.cableId))
  })
})
