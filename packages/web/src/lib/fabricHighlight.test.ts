import { describe, expect, test } from 'vitest'
import type { LogicalGraph, SiteFabricIndex, SiteFabricIndexDevice } from '@net3d/shared'
import {
  deviceFabricFaultBadge,
  evaluateFabricHighlight,
  formatFabricTooltipRows,
  isSameFabricFilter,
  searchFabricOptions,
} from './fabricHighlight'

function makeGraph(): LogicalGraph {
  return {
    nodes: [
      { id: 'DC1-spine-01', name: 'DC1-spine-01', tier: 'spine', siteName: 'DC1', device: null, sid: null },
      { id: 'DC1-spine-02', name: 'DC1-spine-02', tier: 'spine', siteName: 'DC1', device: null, sid: null },
      { id: 'DC1-leaf-c1', name: 'DC1-leaf-c1', tier: 'leaf', siteName: 'DC1', device: null, sid: null },
      { id: 'DC1-leaf-c2', name: 'DC1-leaf-c2', tier: 'leaf', siteName: 'DC1', device: null, sid: null },
      { id: 'DC1-leaf-e1', name: 'DC1-leaf-e1', tier: 'leaf', siteName: 'DC1', device: null, sid: null },
      { id: 'bleaf-id-05', name: 'DC1-bleaf-05', tier: 'core', siteName: 'DC1', device: null, sid: null },
    ],
    edges: [
      { id: 'DC1-leaf-c1~DC1-spine-01', a: 'DC1-leaf-c1', b: 'DC1-spine-01', layers: { physical: { up: 1, total: 1, label: '1/1' } }, members: [] },
      { id: 'DC1-leaf-c1~DC1-spine-02', a: 'DC1-leaf-c1', b: 'DC1-spine-02', layers: { physical: { up: 1, total: 1, label: '1/1' } }, members: [] },
      { id: 'DC1-leaf-c2~DC1-spine-01', a: 'DC1-leaf-c2', b: 'DC1-spine-01', layers: { physical: { up: 1, total: 1, label: '1/1' } }, members: [] },
      { id: 'DC1-leaf-c2~DC1-spine-02', a: 'DC1-leaf-c2', b: 'DC1-spine-02', layers: { physical: { up: 1, total: 1, label: '1/1' } }, members: [] },
      { id: 'DC1-leaf-e1~DC1-spine-01', a: 'DC1-leaf-e1', b: 'DC1-spine-01', layers: { physical: { up: 1, total: 1, label: '1/1' } }, members: [] },
      { id: 'bleaf-id-05~DC1-spine-01', a: 'bleaf-id-05', b: 'DC1-spine-01', layers: { physical: { up: 1, total: 1, label: '1/1' } }, members: [] },
      { id: 'DC1-leaf-c1~DC1-leaf-c2', a: 'DC1-leaf-c1', b: 'DC1-leaf-c2', layers: { physical: { up: 1, total: 1, label: '1/1' } }, members: [] },
    ],
  }
}

function makeFabricIndex(): SiteFabricIndex {
  return {
    site: 'DC1',
    updatedAt: '2026-12-08T12:00:00Z',
    vrfs: [
      {
        name: 'TENANT-PROD',
        l3Vni: 50001,
        devices: ['DC1-leaf-c1', 'DC1-leaf-c2', 'DC1-bleaf-05'],
        bgpDownDevices: ['DC1-bleaf-05'],
      },
      {
        name: 'TENANT-DEV',
        l3Vni: null,
        devices: ['DC1-leaf-e1'],
        bgpDownDevices: [],
      },
    ],
    vnis: [
      {
        vni: 50001,
        type: 'l3',
        vlan: null,
        vrf: 'TENANT-PROD',
        devices: ['DC1-leaf-c1', 'DC1-leaf-c2', 'DC1-bleaf-05'],
        downDevices: ['DC1-leaf-c2'],
      },
      {
        vni: 10100,
        type: 'l2',
        vlan: '100',
        vrf: 'TENANT-PROD',
        devices: ['DC1-leaf-c1', 'DC1-leaf-c2'],
        downDevices: [],
      },
      {
        vni: 10200,
        type: 'l2',
        vlan: '100',
        vrf: 'TENANT-PROD',
        devices: ['DC1-leaf-c1', 'DC1-leaf-c2'],
        downDevices: ['DC1-leaf-c2'],
      },
    ],
    esis: [
      {
        esi: '00:11:22:33:44:55:66:77:88:99',
        downCount: 0,
        members: [
          { device: 'DC1-leaf-c1', interface: 'Port-Channel10', operState: 'UP', designatedForwarder: true },
          { device: 'DC1-leaf-c2', interface: 'Port-Channel10', operState: 'UP', designatedForwarder: false },
        ],
      },
      {
        esi: '00:aa:bb:cc:dd:ee:ff:00:11:22',
        downCount: 1,
        members: [
          { device: 'DC1-leaf-e1', interface: 'Port-Channel20', operState: 'DOWN', designatedForwarder: null },
        ],
      },
    ],
    devices: {
      'DC1-spine-01': {
        ospf: { up: 4, total: 4, down: 0, stale: false },
        bgp: { established: 4, total: 4, down: 0, evpnEstablished: 4, evpnTotal: 4, stale: false },
      },
      'DC1-leaf-c1': {
        ospf: { up: 2, total: 2, down: 0, stale: false },
        bgp: { established: 4, total: 4, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
        evpn: { eviCount: 3, l2VniCount: 2, l3VniCount: 1, esiCount: 1, esiDownCount: 0, stale: false },
        vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 2, l3VniCount: 1, vniDownCount: 0, remoteVtepCount: 3, stale: false },
      },
      'DC1-leaf-c2': {
        ospf: { up: 2, total: 2, down: 0, stale: false },
        bgp: { established: 4, total: 4, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
        evpn: { eviCount: 3, l2VniCount: 2, l3VniCount: 1, esiCount: 1, esiDownCount: 0, stale: false },
        vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 2, l3VniCount: 1, vniDownCount: 1, remoteVtepCount: 3, stale: false },
      },
      'DC1-leaf-e1': {
        ospf: { up: 0, total: 1, down: 1, stale: false },
        bgp: { established: 2, total: 2, down: 0, evpnEstablished: 1, evpnTotal: 1, stale: false },
        evpn: { eviCount: 1, l2VniCount: 1, l3VniCount: 0, esiCount: 1, esiDownCount: 1, stale: false },
      },
      'DC1-bleaf-05': {
        bgp: { established: 1, total: 2, down: 1, evpnEstablished: 1, evpnTotal: 1, stale: false },
      },
    },
  }
}

describe('deviceFabricFaultBadge', () => {
  test('test_deviceFabricFaultBadge_priorityAndStaleHandling', () => {
    expect(deviceFabricFaultBadge(undefined)).toBeNull()

    // VXLAN beats EVPN, BGP, OSPF
    const allFaults: SiteFabricIndexDevice = {
      vxlan: { interface: 'Vxlan1', operState: 'DOWN', l2VniCount: 1, l3VniCount: 0, vniDownCount: 0, remoteVtepCount: 1, stale: false },
      evpn: { eviCount: 1, l2VniCount: 1, l3VniCount: 0, esiCount: 1, esiDownCount: 1, stale: false },
      bgp: { established: 0, total: 1, down: 1, evpnEstablished: 0, evpnTotal: 1, stale: false },
      ospf: { up: 0, total: 1, down: 1, stale: false },
    }
    expect(deviceFabricFaultBadge(allFaults)).toEqual({ label: 'VXLAN!', tone: 'crit' })

    // Stale VXLAN falls through to live EVPN
    expect(
      deviceFabricFaultBadge({ ...allFaults, vxlan: { ...allFaults.vxlan!, stale: true } }),
    ).toEqual({ label: 'EVPN!', tone: 'crit' })

    // Stale VXLAN + stale EVPN falls through to BGP
    expect(
      deviceFabricFaultBadge({
        ...allFaults,
        vxlan: { ...allFaults.vxlan!, stale: true },
        evpn: { ...allFaults.evpn!, stale: true },
      }),
    ).toEqual({ label: 'BGP!', tone: 'warn' })

    // Stale VXLAN/EVPN/BGP falls through to OSPF
    expect(
      deviceFabricFaultBadge({
        ...allFaults,
        vxlan: { ...allFaults.vxlan!, stale: true },
        evpn: { ...allFaults.evpn!, stale: true },
        bgp: { ...allFaults.bgp!, stale: true },
      }),
    ).toEqual({ label: 'OSPF!', tone: 'warn' })

    // Healthy -> null
    expect(
      deviceFabricFaultBadge({
        vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 1, l3VniCount: 1, vniDownCount: 0, remoteVtepCount: 2, stale: false },
        evpn: { eviCount: 2, l2VniCount: 1, l3VniCount: 1, esiCount: 1, esiDownCount: 0, stale: false },
        bgp: { established: 2, total: 2, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
        ospf: { up: 2, total: 2, down: 0, stale: false },
      }),
    ).toBeNull()
  })
})

describe('formatFabricTooltipRows', () => {
  test('test_formatFabricTooltipRows_formatsConciseSingleLineRowsWithoutIpAddresses', () => {
    expect(formatFabricTooltipRows(undefined)).toEqual([])
    const dev: SiteFabricIndexDevice = {
      bgp: { established: 3, total: 4, down: 1, evpnEstablished: 2, evpnTotal: 2, stale: false },
      evpn: { eviCount: 5, l2VniCount: 3, l3VniCount: 2, esiCount: 2, esiDownCount: 1, stale: false },
      vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 3, l3VniCount: 2, vniDownCount: 1, remoteVtepCount: 6, stale: true },
      ospf: { up: 3, total: 4, down: 1, stale: false },
    }
    const rows = formatFabricTooltipRows(dev)
    expect(rows).toEqual([
      'BGP: 3/4 est · EVPN 2/2 · 1 down',
      'EVPN: 5 EVIs · 3 L2 / 2 L3 · 2 ESIs (1 down)',
      'VXLAN: Vxlan1 UP · 3 L2 / 2 L3 · 6 VTEPs · 1 down (stale)',
      'OSPF: 3/4 FULL · 1 down',
    ])
    for (const r of rows) {
      expect(r).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
    }
  })
  test('test_formatFabricTooltipRows_prefixCount_onTheBgpRow', () => {
    // The Board's narrow rack rows drop the prefix count: the tooltip keeps it
    const dev: SiteFabricIndexDevice = { bgp: { established: 2, total: 2, down: 0, evpnEstablished: 2, evpnTotal: 2, prefixesReceived: 1500, stale: false } }
    expect(formatFabricTooltipRows(dev)).toEqual(['BGP: 2/2 est · EVPN 2/2 · 1.5k pfx'])
  })
})

describe('evaluateFabricHighlight', () => {
  test('test_evaluateFabricHighlight_vrfResolvesNodeIdsBadgesAndBridgingSpinePaths', () => {
    const graph = makeGraph()
    const index = makeFabricIndex()
    const res = evaluateFabricHighlight({ kind: 'vrf', value: 'tenant-prod' }, index, graph)

    expect(res.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: 'VNI 50001', tone: 'accent' })
    expect(res.matchedDevices.get('DC1-leaf-c2')).toEqual({ label: 'VNI DOWN', tone: 'crit' })
    // DC1-bleaf-05 maps to graph node id 'bleaf-id-05'
    expect(res.matchedDevices.get('bleaf-id-05')).toEqual({ label: 'BGP DOWN', tone: 'warn' })
    expect(res.matchedDevices.has('DC1-spine-01')).toBe(false)

    // Spine-01 connects 3 matched nodes; Spine-02 connects 2 matched nodes -> both are bridging nodes
    expect([...res.bridgingNodes].sort()).toEqual(['DC1-spine-01', 'DC1-spine-02'])
    expect(res.matchedEdgeIds.has('DC1-leaf-c1~DC1-spine-01')).toBe(true)
    expect(res.matchedEdgeIds.has('DC1-leaf-c2~DC1-spine-01')).toBe(true)
    expect(res.matchedEdgeIds.has('bleaf-id-05~DC1-spine-01')).toBe(true)
    expect(res.matchedEdgeIds.has('DC1-leaf-c1~DC1-spine-02')).toBe(true)
    expect(res.matchedEdgeIds.has('DC1-leaf-c2~DC1-spine-02')).toBe(true)
    // Direct matched-to-matched edge included
    expect(res.matchedEdgeIds.has('DC1-leaf-c1~DC1-leaf-c2')).toBe(true)
    // Unmatched leaf-e1 edge NOT included
    expect(res.matchedEdgeIds.has('DC1-leaf-e1~DC1-spine-01')).toBe(false)
    expect(res.summary).toBe('VRF TENANT-PROD (L3 VNI 50001) · 3 switches')
  })

  test('test_evaluateFabricHighlight_vrfWithoutL3Vni_usesVrfBadgeAndDoesNotBridgeSingleLeaf', () => {
    const graph = makeGraph()
    const index = makeFabricIndex()
    const res = evaluateFabricHighlight({ kind: 'vrf', value: 'TENANT-DEV' }, index, graph)

    expect(res.matchedDevices.get('DC1-leaf-e1')).toEqual({ label: 'VRF', tone: 'accent' })
    expect(res.bridgingNodes.size).toBe(0)
    expect(res.matchedEdgeIds.size).toBe(0)
    expect(res.summary).toBe('VRF TENANT-DEV · 1 switch')
  })

  test('test_evaluateFabricHighlight_vniAndVlan_aggregateDownStatusAcrossMatchingVnis', () => {
    const graph = makeGraph()
    const index = makeFabricIndex()

    const vniRes = evaluateFabricHighlight({ kind: 'vni', value: 10100 }, index, graph)
    expect(vniRes.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: 'VNI UP', tone: 'ok' })
    expect(vniRes.matchedDevices.get('DC1-leaf-c2')).toEqual({ label: 'VNI UP', tone: 'ok' })
    expect(vniRes.summary).toBe('VNI 10100 (L2 · VLAN 100 · TENANT-PROD) · 2 switches')

    // VLAN 100 spans VNI 10100 (UP on c2) and VNI 10200 (DOWN on c2) -> c2 must be VNI DOWN
    const vlanRes = evaluateFabricHighlight({ kind: 'vlan', value: '100' }, index, graph)
    expect(vlanRes.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: 'VNI UP', tone: 'ok' })
    expect(vlanRes.matchedDevices.get('DC1-leaf-c2')).toEqual({ label: 'VNI DOWN', tone: 'crit' })
    expect(vlanRes.summary).toBe('VLAN 100 · 2 switches')
  })

  test('test_evaluateFabricHighlight_esi_distinguishesDfNonDfAndEsiDown', () => {
    const graph = makeGraph()
    const index = makeFabricIndex()

    const resUp = evaluateFabricHighlight({ kind: 'esi', value: '00:11:22:33:44:55:66:77:88:99' }, index, graph)
    expect(resUp.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: 'DF', tone: 'ok' })
    expect(resUp.matchedDevices.get('DC1-leaf-c2')).toEqual({ label: 'NON-DF', tone: 'accent' })
    expect(resUp.matchedEdgeIds.has('DC1-leaf-c1~DC1-spine-01')).toBe(true)
    expect(resUp.summary).toBe('ESI 00:11:22:33:44:55:66:77:88:99 · 2 switches')

    const resDown = evaluateFabricHighlight({ kind: 'esi', value: '00:AA:BB:CC:DD:EE:FF:00:11:22' }, index, graph)
    expect(resDown.matchedDevices.get('DC1-leaf-e1')).toEqual({ label: 'ESI DOWN', tone: 'crit' })
    expect(resDown.summary).toBe('ESI 00:aa:bb:cc:dd:ee:ff:00:11:22 · 1 switch (1 down)')
  })

  test('test_evaluateFabricHighlight_esiWithStaleEvpnTelemetry_doesNotPaintEsiDownBadge', () => {
    const graph = makeGraph()
    const index = makeFabricIndex()
    index.esis.push({
      esi: '00:de:ad:be:ef:00:00:00:00:01',
      downCount: 0,
      members: [
        { device: 'DC1-leaf-c1', interface: 'Port-Channel30', operState: 'DOWN', designatedForwarder: true },
        { device: 'DC1-leaf-c2', interface: 'Port-Channel30', operState: 'DOWN', designatedForwarder: false },
      ],
    })
    index.devices['DC1-leaf-c1'] = {
      ...index.devices['DC1-leaf-c1'],
      evpn: { eviCount: 3, l2VniCount: 2, l3VniCount: 1, esiCount: 1, esiDownCount: 1, stale: true },
    }
    index.devices['DC1-leaf-c2'] = {
      ...index.devices['DC1-leaf-c2'],
      evpn: { eviCount: 3, l2VniCount: 2, l3VniCount: 1, esiCount: 1, esiDownCount: 1, stale: true },
    }

    const res = evaluateFabricHighlight({ kind: 'esi', value: '00:de:ad:be:ef:00:00:00:00:01' }, index, graph)
    expect(res.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: 'DF', tone: 'ok' })
    expect(res.matchedDevices.get('DC1-leaf-c2')).toEqual({ label: 'NON-DF', tone: 'accent' })
    expect(res.summary).toBe('ESI 00:de:ad:be:ef:00:00:00:00:01 · 2 switches')
  })

  test('test_evaluateFabricHighlight_vrfPrioritizesVniDownCritOverBgpDownWarn', () => {
    const graph = makeGraph()
    const index = makeFabricIndex()
    // DC1-leaf-c2 already has down L3 VNI 50001; also add it to bgpDownDevices -> VNI DOWN crit must beat BGP DOWN warn
    index.vrfs[0]!.bgpDownDevices.push('DC1-leaf-c2')

    const res = evaluateFabricHighlight({ kind: 'vrf', value: 'TENANT-PROD' }, index, graph)
    expect(res.matchedDevices.get('DC1-leaf-c2')).toEqual({ label: 'VNI DOWN', tone: 'crit' })
    expect(res.matchedDevices.get('bleaf-id-05')).toEqual({ label: 'BGP DOWN', tone: 'warn' })
  })

  test('test_evaluateFabricHighlight_protocolsAndFaults', () => {
    const graph = makeGraph()
    const index = makeFabricIndex()

    const ospf = evaluateFabricHighlight({ kind: 'protocol', value: 'ospf' }, index, graph)
    expect(ospf.matchedDevices.get('DC1-spine-01')).toEqual({ label: 'OSPF 4/4', tone: 'ok' })
    expect(ospf.matchedDevices.get('DC1-leaf-e1')).toEqual({ label: 'OSPF!', tone: 'warn' })

    const bgp = evaluateFabricHighlight({ kind: 'protocol', value: 'bgp' }, index, graph)
    expect(bgp.matchedDevices.get('bleaf-id-05')).toEqual({ label: 'BGP!', tone: 'warn' })
    expect(bgp.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: 'BGP 4/4', tone: 'ok' })

    const evpn = evaluateFabricHighlight({ kind: 'protocol', value: 'evpn' }, index, graph)
    expect(evpn.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: '3 EVI', tone: 'accent' })
    expect(evpn.matchedDevices.get('DC1-leaf-e1')).toEqual({ label: 'EVPN!', tone: 'crit' })

    const vxlan = evaluateFabricHighlight({ kind: 'protocol', value: 'vxlan' }, index, graph)
    expect(vxlan.matchedDevices.get('DC1-leaf-c1')).toEqual({ label: 'VXLAN 3', tone: 'ok' })
    expect(vxlan.matchedDevices.get('DC1-leaf-c2')).toEqual({ label: 'VXLAN!', tone: 'crit' })

    const faults = evaluateFabricHighlight({ kind: 'faults' }, index, graph)
    expect([...faults.matchedDevices.entries()]).toEqual([
      ['DC1-leaf-c2', { label: 'VXLAN!', tone: 'crit' }],
      ['DC1-leaf-e1', { label: 'EVPN!', tone: 'crit' }],
      ['bleaf-id-05', { label: 'BGP!', tone: 'warn' }],
    ])
    expect(faults.summary).toBe('Fabric faults · 3 switches')
  })
})

describe('searchFabricOptions & isSameFabricFilter', () => {
  test('test_searchFabricOptions_prioritizesFaultsAndMatchesAcrossTypes', () => {
    const index = makeFabricIndex()
    const all = searchFabricOptions(index, '', 12)
    expect(all.length).toBeGreaterThan(0)
    // Faulty items sorted ahead of healthy ones
    const firstNonFaultIdx = all.findIndex((o) => !o.hasFault)
    if (firstNonFaultIdx > 0) {
      expect(all.slice(0, firstNonFaultIdx).every((o) => o.hasFault)).toBe(true)
    }

    const vlanHits = searchFabricOptions(index, '100', 8)
    expect(vlanHits.some((o) => o.filter.kind === 'vlan' && o.filter.value === '100')).toBe(true)
    expect(vlanHits.some((o) => o.filter.kind === 'vni' && o.filter.value === 10100)).toBe(true)

    const esiIfaceHits = searchFabricOptions(index, 'Port-Channel20', 8)
    expect(esiIfaceHits).toHaveLength(1)
    expect(esiIfaceHits[0]!.filter).toEqual({ kind: 'esi', value: '00:aa:bb:cc:dd:ee:ff:00:11:22' })
    expect(esiIfaceHits[0]!.hasFault).toBe(true)
  })

  test('test_isSameFabricFilter_handlesAllKinds', () => {
    expect(isSameFabricFilter(null, null)).toBe(true)
    expect(isSameFabricFilter({ kind: 'faults' }, { kind: 'faults' })).toBe(true)
    expect(isSameFabricFilter({ kind: 'vrf', value: 'PROD' }, { kind: 'vrf', value: 'prod' })).toBe(true)
    expect(isSameFabricFilter({ kind: 'vni', value: 10100 }, { kind: 'vni', value: 10100 })).toBe(true)
    expect(isSameFabricFilter({ kind: 'vni', value: 10100 }, { kind: 'vni', value: 10200 })).toBe(false)
    expect(isSameFabricFilter({ kind: 'protocol', value: 'evpn' }, { kind: 'protocol', value: 'vxlan' })).toBe(false)
  })
})
