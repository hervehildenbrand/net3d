import { describe, expect, test, vi } from 'vitest'
import { circuitDirections, circuitEnds, circuitLinks, linkDirections, liveIface, mapGnmiInterfacesToCables, mapInterfacesToCables, mapTelemetryToCables, sumDirs } from '../src/livestatus'
import type { LinkDirs, SiteTelemetry } from '../src/livestatus'

const cables = [
  {
    id: 'c1',
    a: { deviceName: 'rt1', name: 'et-0/0/0' },
    b: { deviceName: 'sw1', name: 'xe-0/0/5' },
  },
  {
    id: 'c2',
    a: { deviceName: 'sw1', name: 'ge-0/0/1' },
    b: { deviceName: 'rt1', name: 'et-0/0/1' },
  },
  { id: 'c3', a: { deviceName: 'other', name: 'eth0' }, b: null },
]

describe('mapInterfacesToCables', () => {
  test('marks cable up/down from the device interface state, either side', () => {
    const m = mapInterfacesToCables(
      { 'et-0/0/0': { is_up: true }, 'et-0/0/1': { is_up: false } },
      cables,
      'rt1',
    )
    expect(m.get('c1')).toBe('up')
    expect(m.get('c2')).toBe('down')
  })

  test('ignores cables not touching the device or with unknown interfaces', () => {
    const m = mapInterfacesToCables({ 'et-0/0/9': { is_up: true } }, cables, 'rt1')
    expect(m.size).toBe(0)
  })

  test('falls back to the base interface name when only a subinterface matches', () => {
    const m = mapInterfacesToCables({ 'et-0/0/0.0': { is_up: true } }, cables, 'rt1')
    expect(m.get('c1')).toBe('up')
  })
})

describe('mapGnmiInterfacesToCables', () => {
  test('test_mapGnmiInterfacesToCables_mapsUpDownAndAdminDownAndSkipsStale', () => {
    const m = mapGnmiInterfacesToCables(
      {
        'et-0/0/0': { rxBps: 100, txBps: 200, capacityBps: 100e9, stale: false },
        'et-0/0/1': { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, operState: 'DOWN' },
      },
      cables,
      'rt1',
    )
    expect(m.get('c1')).toBe('up')
    expect(m.get('c2')).toBe('down')

    const staleAndAdminDown = mapGnmiInterfacesToCables(
      {
        'et-0/0/0': { rxBps: null, txBps: null, capacityBps: null, stale: true },
        'et-0/0/1': { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, adminState: 'DOWN' },
      },
      cables,
      'rt1',
    )
    expect(staleAndAdminDown.has('c1')).toBe(false)
    expect(staleAndAdminDown.get('c2')).toBe('down')
  })
})

describe('mapTelemetryToCables', () => {
  test('test_mapTelemetryToCables_both_ends_live_uses_tx_per_side_and_min_capacity', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: 30e9, rxBps: 12e9, capacityBps: 100e9, stale: false } },
        sw1: { 'xe-0/0/5': { txBps: 12e9, rxBps: 30e9, capacityBps: 40e9, stale: false } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: 75, bps: 30e9, stale: false })
  })

  test('test_mapTelemetryToCables_only_a_monitored_uses_a_tx_and_rx', () => {
    const telemetry: SiteTelemetry = {
      devices: { rt1: { 'et-0/0/0': { txBps: 8e9, rxBps: 2e9, capacityBps: 10e9, stale: false } } },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: 80, bps: 8e9, stale: false })
  })

  test('test_mapTelemetryToCables_only_b_monitored_uses_b_rx_and_tx', () => {
    const telemetry: SiteTelemetry = {
      devices: { sw1: { 'xe-0/0/5': { rxBps: 5e9, txBps: 1e9, capacityBps: 10e9, stale: false } } },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: 50, bps: 5e9, stale: false })
  })

  test('test_mapTelemetryToCables_null_tx_falls_back_to_peer_rx', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: null, rxBps: 1e9, capacityBps: 10e9, stale: false } },
        sw1: { 'xe-0/0/5': { txBps: 1e9, rxBps: 9e9, capacityBps: 10e9, stale: false } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: 90, bps: 9e9, stale: false })
  })

  test('test_mapTelemetryToCables_stale_end_ignored_uses_live_end', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: null, rxBps: null, capacityBps: null, stale: true } },
        sw1: { 'xe-0/0/5': { rxBps: 3e9, txBps: 1e9, capacityBps: 10e9, stale: false } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: 30, bps: 3e9, stale: false })
  })

  test('test_mapTelemetryToCables_all_known_ends_stale_marks_stale', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: null, rxBps: null, capacityBps: null, stale: true } },
        sw1: { 'xe-0/0/5': { txBps: null, rxBps: null, capacityBps: null, stale: true } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: null, bps: null, stale: true })
  })

  test('test_mapTelemetryToCables_unknown_capacity_gives_null_pct', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: 5e9, rxBps: 1e9, capacityBps: null, stale: false } },
        sw1: { 'xe-0/0/5': { txBps: 2e9, rxBps: 8e9, capacityBps: null, stale: false } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: null, bps: 5e9, stale: false })
  })

  test('test_mapTelemetryToCables_unmonitored_or_initializing_cables_absent', () => {
    const telemetry: SiteTelemetry = {
      devices: { rt1: { 'et-0/0/0': { rxBps: null, txBps: null, capacityBps: 10e9, stale: false } } },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'null-sides', a: null, b: null },
      { id: 'null-device-name', a: { deviceName: null, name: 'et-0/0/0' }, b: null },
      { id: 'unknown-iface', a: { deviceName: 'rt1', name: 'unknown-iface' }, b: null },
      { id: 'initializing', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: null },
    ])
    expect(m.has('null-sides')).toBe(false)
    expect(m.has('null-device-name')).toBe(false)
    expect(m.has('unknown-iface')).toBe(false)
    expect(m.has('initializing')).toBe(false)
  })

  test('test_mapTelemetryToCables_reports_peak_direction_bps', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: 30e9, rxBps: 12e9, capacityBps: 100e9, stale: false } },
        sw1: { 'xe-0/0/5': { txBps: 12e9, rxBps: 30e9, capacityBps: 40e9, stale: false } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    // ab = rt1.tx = 30e9, ba = sw1.tx = 12e9 => bps = max(30e9, 12e9) = 30e9
    expect(m.get('c1')?.bps).toBe(30e9)
  })

  test('test_mapTelemetryToCables_null_rates_stale_has_null_bps', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: null, rxBps: null, capacityBps: null, stale: true } },
        sw1: { 'xe-0/0/5': { txBps: null, rxBps: null, capacityBps: null, stale: true } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'sw1', name: 'xe-0/0/5' } },
    ])
    expect(m.get('c1')).toEqual({ pct: null, stale: true, bps: null })
  })

  test('test_mapTelemetryToCables_cross_site_devices_uses_each_ends_tx', () => {
    // When both ends are monitored, ab = a.tx, ba = b.tx (each device's own outbound)
    const telemetry: SiteTelemetry = {
      devices: {
        rt1: { 'et-0/0/0': { txBps: 5e9, rxBps: 8e9, capacityBps: 10e9, stale: false } },
        rt2: { 'et-0/0/0': { txBps: 8e9, rxBps: 5e9, capacityBps: 10e9, stale: false } },
      },
    }
    const m = mapTelemetryToCables(telemetry, [
      { id: 'c1', a: { deviceName: 'rt1', name: 'et-0/0/0' }, b: { deviceName: 'rt2', name: 'et-0/0/0' } },
    ])
    // ab = rt1.tx = 5e9, ba = rt2.tx = 8e9 => bps = max(5e9, 8e9) = 8e9
    expect(m.get('c1')?.bps).toBe(8e9)
  })
})

describe('circuitLinks', () => {
  const mkCable = (
    id: string,
    a: { kind: string; name: string; deviceName: string } | null,
    b: { kind: string; name: string; deviceName: string } | null,
  ) => ({ id, a, b })

  test('test_circuitLinks_pairs_router_ends_from_two_sites', () => {
    // Two cables, each from a router to the same circuit "DC1-AMS1"
    const cables = [
      mkCable('c1', { kind: 'device', name: 'et-0/0/0', deviceName: 'dc1-rt1' }, { kind: 'circuit', name: 'DC1-AMS1', deviceName: '' }),
      mkCable('c2', { kind: 'circuit', name: 'DC1-AMS1', deviceName: '' }, { kind: 'device', name: 'et-0/0/0', deviceName: 'ams1-rt1' }),
    ]
    const links = circuitLinks(cables)
    expect(links).toHaveLength(1)
    expect(links[0]).toEqual({
      id: 'DC1-AMS1',
      a: { deviceName: 'dc1-rt1', name: 'et-0/0/0' },
      b: { deviceName: 'ams1-rt1', name: 'et-0/0/0' },
    })
  })

  test('test_circuitLinks_single_end_leaves_b_null', () => {
    const cables = [
      mkCable('c1', { kind: 'device', name: 'et-0/0/0', deviceName: 'dc1-rt1' }, { kind: 'circuit', name: 'DC1-AMS1', deviceName: '' }),
    ]
    const links = circuitLinks(cables)
    expect(links).toHaveLength(1)
    expect(links[0]).toEqual({
      id: 'DC1-AMS1',
      a: { deviceName: 'dc1-rt1', name: 'et-0/0/0' },
      b: null,
    })
  })

  test('test_circuitLinks_ignores_non_circuit_and_blank_cid', () => {
    const cables = [
      // Both ends device (normal cable, no circuit)
      mkCable('c1', { kind: 'device', name: 'et-0/0/0', deviceName: 'rt1' }, { kind: 'device', name: 'xe-0/0/0', deviceName: 'sw1' }),
      // Circuit end but blank name
      mkCable('c2', { kind: 'device', name: 'et-0/0/1', deviceName: 'rt1' }, { kind: 'circuit', name: '', deviceName: '' }),
      // Both ends circuit (malformed)
      mkCable('c3', { kind: 'circuit', name: 'CID1', deviceName: '' }, { kind: 'circuit', name: 'CID2', deviceName: '' }),
    ]
    const links = circuitLinks(cables)
    expect(links).toHaveLength(0)
  })

  test('test_circuitLinks_same_port_twice_is_deduped', () => {
    // Same device+port appearing twice for the same circuit (duplicate cables in data)
    const cables = [
      mkCable('c1', { kind: 'device', name: 'et-0/0/0', deviceName: 'rt1' }, { kind: 'circuit', name: 'CID1', deviceName: '' }),
      mkCable('c2', { kind: 'device', name: 'et-0/0/0', deviceName: 'rt1' }, { kind: 'circuit', name: 'CID1', deviceName: '' }),
    ]
    const links = circuitLinks(cables)
    expect(links).toHaveLength(1)
    expect(links[0]).toEqual({
      id: 'CID1',
      a: { deviceName: 'rt1', name: 'et-0/0/0' },
      b: null,
    })
  })

  test('test_circuitLinks_device_end_without_device_name_is_skipped', () => {
    // A device end with null deviceName (e.g. patch panel) should be skipped
    const cables = [
      // Device end has null deviceName — skip this cable for circuit linking
      { id: 'c1', a: { kind: 'device', name: 'port-1', deviceName: null }, b: { kind: 'circuit', name: 'CID1', deviceName: '' } },
      // Valid device end with deviceName
      { id: 'c2', a: { kind: 'device', name: 'et-0/0/0', deviceName: 'rt1' }, b: { kind: 'circuit', name: 'CID1', deviceName: '' } },
    ]
    const links = circuitLinks(cables as Parameters<typeof circuitLinks>[0])
    expect(links).toHaveLength(1)
    expect(links[0]).toEqual({
      id: 'CID1',
      a: { deviceName: 'rt1', name: 'et-0/0/0' },
      b: null,
    })
  })
})

describe('circuitEnds', () => {
  const dev = (deviceName: string, name = 'et-0/0/5') => ({ kind: 'device', name, deviceName })
  const cir = (cid: string) => ({ kind: 'circuit', name: cid, deviceName: null })

  test('test_circuitEnds_locates_each_end_by_the_site_whose_cables_reach_it', () => {
    const ends = circuitEnds([
      { site: 'ams1', cables: [{ a: cir('C1'), b: dev('r-ams') }] },
      { site: 'dc1', cables: [{ a: dev('r-par'), b: cir('C1') }] },
    ])
    expect(ends).toEqual([
      { cid: 'C1', site: 'ams1', deviceName: 'r-ams', name: 'et-0/0/5' },
      { cid: 'C1', site: 'dc1', deviceName: 'r-par', name: 'et-0/0/5' },
    ])
  })

  test('test_circuitEnds_keeps_first_port_per_circuit_and_site', () => {
    const ends = circuitEnds([
      { site: 'ams1', cables: [{ a: cir('C1'), b: dev('r-ams', 'et-0/0/5') }, { a: cir('C1'), b: dev('r-ams', 'et-0/0/6') }] },
    ])
    expect(ends).toEqual([{ cid: 'C1', site: 'ams1', deviceName: 'r-ams', name: 'et-0/0/5' }])
  })

  test('test_circuitEnds_ignores_cables_without_a_circuit_and_a_named_device_end', () => {
    const ends = circuitEnds([
      { site: 'ams1', cables: [{ a: dev('r-ams'), b: dev('sw-ams') }, { a: cir('C1'), b: { kind: 'device', name: 'p1', deviceName: null } }, { a: null, b: cir('C2') }] },
    ])
    expect(ends).toEqual([])
  })
})

describe('circuitDirections', () => {
  const ends = [
    { cid: 'C1', site: 'ams1', deviceName: 'r-ams', name: 'et-0/0/5' },
    { cid: 'C1', site: 'dc1', deviceName: 'r-par', name: 'et-0/0/5' },
  ]
  const port = (txBps: number | null, rxBps: number | null) => ({ 'et-0/0/5': { txBps, rxBps, capacityBps: 1e11, stale: false } })

  test('test_circuitDirections_both_ends_use_each_sites_own_tx', () => {
    const dirs = circuitDirections({ devices: { 'r-ams': port(2e9, 1e9), 'r-par': port(4e9, 3e9) } }, ends)
    expect(dirs.get('C1')).toEqual({ ams1: { bps: 2e9, pct: 2 }, dc1: { bps: 4e9, pct: 4 } })
  })

  test('test_circuitDirections_null_tx_falls_back_to_far_rx', () => {
    const dirs = circuitDirections({ devices: { 'r-ams': port(null, 1e9), 'r-par': port(4e9, 3e9) } }, ends)
    expect(dirs.get('C1')).toEqual({ ams1: { bps: 3e9, pct: 3 }, dc1: { bps: 4e9, pct: 4 } })
  })

  test('test_circuitDirections_one_end_monitored_uses_its_rx_for_the_far_site', () => {
    const dirs = circuitDirections({ devices: { 'r-ams': port(2e9, 1e9) } }, ends)
    expect(dirs.get('C1')).toEqual({ ams1: { bps: 2e9, pct: 2 }, dc1: { bps: 1e9, pct: 1 } })
  })

  test('test_circuitDirections_pair_names_the_far_site_when_only_one_end_is_located', () => {
    const one = [ends[0]!]
    const pairOf = new Map([['C1', ['ams1', 'dc1'] as const]])
    expect(circuitDirections({ devices: { 'r-ams': port(2e9, 1e9) } }, one, pairOf).get('C1')).toEqual({
      ams1: { bps: 2e9, pct: 2 },
      dc1: { bps: 1e9, pct: 1 },
    })
    // without the pair, only the located site's outbound direction is known
    expect(circuitDirections({ devices: { 'r-ams': port(2e9, 1e9) } }, one).get('C1')).toEqual({ ams1: { bps: 2e9, pct: 2 } })
  })

  test('test_circuitDirections_unmonitored_circuit_is_absent', () => {
    expect(circuitDirections({ devices: {} }, ends).has('C1')).toBe(false)
  })

  test('test_circuitDirections_unknown_capacity_gives_null_pct', () => {
    const noCap = { 'et-0/0/5': { txBps: 2e9, rxBps: 1e9, capacityBps: null, stale: false } }
    expect(circuitDirections({ devices: { 'r-ams': noCap } }, ends).get('C1')).toEqual({
      ams1: { bps: 2e9, pct: null },
      dc1: { bps: 1e9, pct: null },
    })
  })
})

describe('liveIface', () => {
  const live = (txBps: number) => ({ txBps, rxBps: 0, capacityBps: 100e9, stale: false })

  test('test_liveIface_unlaned_sot_port_uses_the_lane_1_collector_name', () => {
    // NetBox models an Arista QSFP port as `ethernet49`; EOS streams it as `Ethernet49/1`
    expect(liveIface({ 'Ethernet49/1': live(5e9) }, 'ethernet49')).toEqual(live(5e9))
  })

  test('test_liveIface_exact_name_wins_over_the_fallback', () => {
    expect(liveIface({ 'Ethernet3/1': live(1e9), Ethernet3: live(2e9) }, 'Ethernet3')).toEqual(live(2e9))
  })

  test('test_liveIface_matches_case_insensitively', () => {
    expect(liveIface({ Management1: live(1e6) }, 'management1')).toEqual(live(1e6))
  })

  test('test_liveIface_other_lanes_and_longer_names_do_not_match', () => {
    expect(liveIface({ 'Ethernet49/2': live(1e9) }, 'ethernet49')).toBeUndefined()
    expect(liveIface({ 'et-0/0/11': live(1e9) }, 'et-0/0/1')).toBeUndefined()
  })

  test('test_mapTelemetryToCables_colours_an_arista_leaf_cable_named_without_its_lane', () => {
    const m = mapTelemetryToCables({ devices: { 'leaf-1': { 'Ethernet55/1': { txBps: 40e9, rxBps: 10e9, capacityBps: 100e9, stale: false } } } }, [
      { id: 'c1', a: { deviceName: 'leaf-1', name: 'ethernet55' }, b: { deviceName: 'leaf-2', name: 'ethernet55' } },
    ])
    expect(m.get('c1')).toEqual({ pct: 40, bps: 40e9, stale: false })
  })

  test('test_circuitDirections_uses_the_lane_1_collector_name', () => {
    const dirs = circuitDirections({ devices: { 'border-leaf-1': { 'Ethernet53/1': live(3e9) } } }, [
      { cid: 'C9', site: 'dc1', deviceName: 'border-leaf-1', name: 'ethernet53' },
    ])
    expect(dirs.get('C9')).toEqual({ dc1: { bps: 3e9, pct: 3 } })
  })

  test('test_liveIface_repeatedMissesOnSameDeviceSnapshot_usesWeakMapIndexWithoutLinearScan', () => {
    const snapshot: Record<string, { txBps: number; rxBps: number; capacityBps: number; stale: boolean }> = {}
    for (let i = 1; i <= 200; i++) {
      snapshot[`Ethernet${i}/1`] = live(i * 1e6)
    }
    const entriesSpy = vi.spyOn(Object, 'entries')
    try {
      expect(liveIface(snapshot, 'ethernet49')).toEqual(live(49e6))
      for (let i = 0; i < 50; i++) {
        expect(liveIface(snapshot, `missing-port-${i}`)).toBeUndefined()
      }
      // WeakMap normalized index builds at most once per device snapshot object, never scanning per miss
      expect(entriesSpy.mock.calls.length).toBeLessThanOrEqual(1)
    } finally {
      entriesSpy.mockRestore()
    }
  })
})

// Test helpers for linkDirections
const R = (txBps: number | null, rxBps: number | null, capacityBps: number | null = 10e9, stale = false) => ({ txBps, rxBps, capacityBps, stale })
const m = (id: string, ad: string, an: string, bd: string | null, bn = '') => ({ id, a: { deviceName: ad, name: an }, b: bd === null ? null : { deviceName: bd, name: bn } })
const D = (bps: number | null, pct: number | null) => ({ bps, pct })
const c1 = m('c1', 'leaf-1', 'p1', 'spine-1', 'p9')
const c2 = m('c2', 'leaf-1', 'p2', 'spine-1', 'p10')
const dup = [m('c1', 'leaf-1', 'ethernet49', 'spine-1', 'Ethernet3/1/1'), m('lldp:leaf-1:Ethernet49/1', 'leaf-1', 'Ethernet49/1', 'spine-1', 'Ethernet1/1')]
const dupT = { devices: { 'leaf-1': { 'Ethernet49/1': R(4e9, 1e9, 100e9) } } }

describe('sumDirs', () => {
  test('test_sumDirs_noParts_null', () => {
    expect(sumDirs([])).toBeNull()
  })

  test('test_sumDirs_staleAndUnknownSkipped_sumsBpsTakesMaxPct', () => {
    const parts: LinkDirs[] = [
      { ab: D(3e9, 30), ba: D(1e9, 10), stale: false },
      { ab: D(7e9, 70), ba: D(7e9, 70), stale: true },
      { ab: D(2e9, null), ba: D(null, null), stale: false },
    ]
    expect(sumDirs(parts)).toEqual({ ab: D(5e9, 30), ba: D(1e9, 10), stale: false })
  })

  test('test_sumDirs_allStale_staleWithNullRates', () => {
    const parts: LinkDirs[] = [{ ab: D(7e9, 70), ba: D(7e9, 70), stale: true }]
    expect(sumDirs(parts)).toEqual({ ab: D(null, null), ba: D(null, null), stale: true })
  })
})

describe('linkDirections', () => {
  test('test_linkDirections_memberAlignedWithA_abIsATx', () => {
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': { p1: R(3e9, 1e9) },
        'spine-1': { p9: R(1.1e9, 2.9e9, 40e9) },
      },
    }
    expect(linkDirections(t, 'leaf-1', [c1])).toEqual({ ab: D(3e9, 30), ba: D(1.1e9, 11), stale: false })
  })

  test('test_linkDirections_observerInA_flipsToTheEdgeEnds', () => {
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': { p1: R(3e9, 1e9) },
        'spine-1': { p9: R(1.1e9, 2.9e9, 40e9) },
      },
    }
    const lldpMember = m('lldp:spine-1:p9', 'spine-1', 'p9', 'leaf-1', 'p1')
    expect(linkDirections(t, 'leaf-1', [lldpMember])).toEqual({ ab: D(3e9, 30), ba: D(1.1e9, 11), stale: false })
    expect(linkDirections(t, 'spine-1', [lldpMember])).toEqual({ ab: D(1.1e9, 11), ba: D(3e9, 30), stale: false })
  })

  test('test_linkDirections_onlyFarEndMonitored_usesItsRxThenTx', () => {
    const t: SiteTelemetry = { devices: { 'spine-1': { p9: R(1e9, 5e9) } } }
    expect(linkDirections(t, 'leaf-1', [c1])).toEqual({ ab: D(5e9, 50), ba: D(1e9, 10), stale: false })
  })

  test('test_linkDirections_staleMemberLeftOutOfTheSums', () => {
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': { p1: R(5e9, 2e9), p2: R(7e9, 7e9, 10e9, true) },
      },
    }
    expect(linkDirections(t, 'leaf-1', [c1, c2])).toEqual({ ab: D(5e9, 50), ba: D(2e9, 20), stale: false })
  })

  test('test_linkDirections_nothingMonitored_null', () => {
    expect(linkDirections({ devices: {} }, 'leaf-1', [c1])).toBeNull()
    expect(linkDirections({ devices: { 'leaf-1': { p1: R(3e9, 1e9) } } }, 'leaf-1', [])).toBeNull()
  })

  test('test_linkDirections_idlePort_null', () => {
    const t: SiteTelemetry = { devices: { 'leaf-1': { p1: R(null, null) } } }
    expect(linkDirections(t, 'leaf-1', [c1])).toBeNull()
  })

  test('test_linkDirections_oneDirectionUnknown_nullNotZero', () => {
    const t: SiteTelemetry = { devices: { 'leaf-1': { p1: R(null, 1e9) } } }
    expect(linkDirections(t, 'leaf-1', [c1])).toEqual({ ab: D(null, null), ba: D(1e9, 10), stale: false })
  })

  test('test_linkDirections_samePortInTwoMembers_countedOnce', () => {
    expect(linkDirections(dupT, 'leaf-1', dup)).toEqual({ ab: D(4e9, 4), ba: D(1e9, 1), stale: false })
    expect(linkDirections(dupT, 'leaf-1', [...dup].reverse())).toEqual({ ab: D(4e9, 4), ba: D(1e9, 1), stale: false })
  })

  test('test_linkDirections_memberWithoutFarEnd_orientedFromTheOtherEnd', () => {
    const t: SiteTelemetry = { devices: { 'core-1': { 'et-0/0/1': R(2e9, 6e9) } } }
    expect(linkDirections(t, 'site:PEER', [m('CID-1', 'core-1', 'et-0/0/1', null)])).toEqual({ ab: D(6e9, 60), ba: D(2e9, 20), stale: false })
  })

  test('test_linkDirections_unknownCapacity_nullPct', () => {
    const t: SiteTelemetry = { devices: { 'leaf-1': { p1: R(3e9, 1e9, null) } } }
    expect(linkDirections(t, 'leaf-1', [c1])).toEqual({ ab: D(3e9, null), ba: D(1e9, null), stale: false })
  })

  test('test_mapTelemetryToCables_and_linkDirections_propagateActiveErrorRates', () => {
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': {
          p1: { txBps: 2e9, rxBps: 1e9, capacityBps: 10e9, stale: false, rxErrorsRate: 4.5, txErrorsRate: 0.5 },
          p2: { txBps: 1e9, rxBps: 1e9, capacityBps: 10e9, stale: true, rxErrorsRate: 50 },
        },
        'spine-1': {
          p9: { txBps: 1e9, rxBps: 2e9, capacityBps: 10e9, stale: false, rxErrorsRate: 2 },
        },
      },
    }
    const cables = mapTelemetryToCables(t, [c1, c2])
    expect(cables.get('c1')).toEqual({ pct: 20, bps: 2e9, stale: false, errorRate: 7 })
    expect(cables.get('c2')).toEqual({ pct: 10, bps: 1e9, stale: true })

    const dirs = linkDirections(t, 'leaf-1', [c1, c2])
    expect(dirs).toEqual({ ab: D(2e9, 20), ba: D(1e9, 10), stale: false, errorRate: 7 })
  })

  test('test_mapTelemetryToCables_and_linkDirections_propagateDownNotPresentAndDiscardsRespectingAdminDown', () => {
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': {
          // EOS without a module: NOT_PRESENT on one end, DOWN on the other, at 0 bps
          p1: { txBps: 0, rxBps: 0, capacityBps: 100e9, stale: false, operState: 'NOT_PRESENT' },
          // Admin-shut on one end suppresses far-end DOWN false positive
          p2: { txBps: 0, rxBps: 0, capacityBps: 100e9, stale: false, operState: 'DOWN', adminState: 'DOWN' },
          // Active discards via LAG bundle propagation
          p3: { txBps: 2e6, rxBps: 2e6, capacityBps: 10e9, stale: false, aggregateId: 'Port-Channel131' },
          'Port-Channel131': { txBps: 2e6, rxBps: 2e6, capacityBps: 10e9, stale: false, txDiscardsRate: 952.6 },
        },
        'spine-1': {
          p9: { txBps: 0, rxBps: 0, capacityBps: 100e9, stale: false, operState: 'DOWN' },
          p10: { txBps: 0, rxBps: 0, capacityBps: 100e9, stale: false, operState: 'DOWN' },
        },
      },
    }
    const c3 = m('c3', 'leaf-1', 'p3', 'swmA', 'Eth9')
    const cables = mapTelemetryToCables(t, [c1, c2, c3])
    expect(cables.get('c1')).toMatchObject({ stale: false, down: true })
    expect(cables.get('c2')?.down).toBeUndefined()
    expect(cables.get('c3')).toMatchObject({ stale: false, discardRate: 952.6 })

    const dirsDown = linkDirections(t, 'leaf-1', [c1])
    expect(dirsDown).toMatchObject({ stale: false, down: true })
    const dirsAdminShut = linkDirections(t, 'leaf-1', [c2])
    expect(dirsAdminShut?.down).toBeUndefined()
    const dirsDiscard = linkDirections(t, 'leaf-1', [c3])
    expect(dirsDiscard?.discardRate).toBeCloseTo(952.6, 2)
  })
})
