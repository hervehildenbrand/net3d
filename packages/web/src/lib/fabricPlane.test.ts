import { describe, expect, test } from 'vitest'
import {
  buildLogicalGraph,
  type GraphDevice,
  type LogicalGraph,
  type SiteFabricIndex,
  type SiteFabricIndexDevice,
  type SiteFabricIndexVni,
  type SiteFabricIndexVrf,
  type TopologyCable,
} from '@net3d/shared'
import { layoutSiteDiagram, type RackInput, type SiteDiagramLayout } from './siteDiagramLayout'
import {
  buildMlagVtepPairs,
  classifyFabricSite,
  effectiveFabricViewMode,
  filterFabricRacks,
  groupBorderPods,
  leafPlaneRow,
  mlagPairRackKeys,
  rackVtepKind,
  summarizeFabricOverlay,
  summarizeSpineFabric,
} from './fabricPlane'

// ─────────────────────────────────────────────────────────────────────────────
// Fixture: site DC1 with 3 border-leaf pairs, 2 spines, a firewall, a local and a
// remote WAN core router, an L2+L3 VTEP rack, an L2-only VTEP rack, a single-VTEP
// rack mixed with an OOB switch, and a non-fabric OOB rack.
// ─────────────────────────────────────────────────────────────────────────────

const SITE = 'DC1'

const RACKS: Record<string, Record<string, string>> = {
  'NET-01': { 'blf-11': 'switch_border_leaf', 'blf-12': 'switch_border_leaf', 'sp-1': 'switch_spine', 'fw-01': 'firewall_internet' },
  'NET-02': { 'blf-21': 'switch_border_leaf', 'blf-22': 'switch_border_leaf', 'sp-2': 'switch_spine' },
  'NET-03': { 'blf-31': 'switch_border_leaf', 'blf-32': 'switch_border_leaf', 'rt-01': 'router_core' },
  'R-01': { 'lf-01': 'switch_leaf', 'lf-02': 'switch_leaf' },
  'R-02': { 'lf-03': 'switch_leaf', 'lf-04': 'switch_leaf' },
  'R-03': { 'lf-05': 'switch_leaf', 'oob-01': 'switch_tor_oob' },
  'R-04': { 'oob-02': 'switch_tor_oob' },
}

function dev(name: string, roleName: string, site = SITE): GraphDevice {
  return { id: `${name}-id`, name, siteName: site, roleName, roleColor: '64748b' }
}

function buildSite(): { graph: LogicalGraph; racks: RackInput[]; layout: SiteDiagramLayout } {
  const devices: GraphDevice[] = [dev('core-01', 'router_core', 'BB1')]
  const racks: RackInput[] = []
  for (const [rack, roles] of Object.entries(RACKS)) {
    const ds = Object.entries(roles).map(([n, r]) => dev(n, r))
    devices.push(...ds)
    racks.push({ id: `${rack.toLowerCase()}-rack`, name: rack, location: 'hall-a', devices: ds.map(d => ({ id: d.id, roleName: d.roleName })) })
  }
  const links: TopologyCable[] = []
  const cable = (a: string, b: string) =>
    links.push({ id: `${a}~${b}`, a: { deviceName: a, name: `p${links.length}` }, b: { deviceName: b, name: `p${links.length}` } })
  for (const s of ['sp-1', 'sp-2']) {
    for (const b of ['blf-11', 'blf-12', 'blf-21', 'blf-22', 'blf-31', 'blf-32']) cable(b, s)
    for (const l of ['lf-01', 'lf-02', 'lf-03', 'lf-04', 'lf-05']) cable(l, s)
  }
  cable('lf-01', 'lf-02')
  cable('core-01', 'blf-31')
  cable('core-01', 'blf-32')
  cable('rt-01', 'blf-31')
  cable('fw-01', 'blf-11')
  const graph = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, SITE, null)
  return { graph, racks, layout: layoutSiteDiagram(graph, racks, SITE) }
}

const bgp = (est: number, tot: number, extra: Partial<NonNullable<SiteFabricIndexDevice['bgp']>> = {}) => ({
  established: est, total: tot, down: tot - est, evpnEstablished: 2, evpnTotal: 2, stale: false, ...extra,
})
const ospf = (up: number, total: number, stale = false) => ({ up, total, down: total - up, stale })
const vxlan = (l2: number, l3: number, extra: Partial<NonNullable<SiteFabricIndexDevice['vxlan']>> = {}) => ({
  interface: 'Vxlan1', operState: 'UP', l2VniCount: l2, l3VniCount: l3, vniDownCount: 0, remoteVtepCount: 9, stale: false, ...extra,
})
const vrf = (name: string, devices: string[], extra: Partial<SiteFabricIndexVrf> = {}): SiteFabricIndexVrf => ({
  name, l3Vni: null, devices, bgpDownDevices: [], ...extra,
})
const vni = (n: number, type: 'l2' | 'l3', devices: string[], extra: Partial<SiteFabricIndexVni> = {}): SiteFabricIndexVni => ({
  vni: n, type, vlan: null, vrf: null, devices, downDevices: [], ...extra,
})

const PAIRS: readonly (readonly string[])[] = [['blf-11', 'blf-12'], ['blf-21', 'blf-22'], ['blf-31', 'blf-32']]

function buildIndex(pairs = PAIRS): SiteFabricIndex {
  const devices: Record<string, SiteFabricIndexDevice> = {}
  for (const b of PAIRS.flat()) devices[b] = { bgp: bgp(4, 4), ospf: ospf(2, 2), vxlan: vxlan(3, 12) }
  devices['sp-1'] = { bgp: bgp(11, 11, { evpnEstablished: 11, evpnTotal: 11, prefixesReceived: 12345 }), ospf: ospf(11, 11) }
  devices['sp-2'] = { bgp: bgp(11, 11, { evpnEstablished: 11, evpnTotal: 11 }), ospf: ospf(10, 11, true), vxlan: vxlan(3, 0) }
  devices['rt-01'] = { bgp: bgp(2, 2) } // WAN core router with fabric data: never a pod member
  devices['lf-01'] = { bgp: bgp(2, 2), ospf: ospf(3, 3), vxlan: vxlan(12, 2, { remoteVtepCount: 1234 }) }
  devices['lf-02'] = { bgp: bgp(2, 2), ospf: ospf(3, 3), vxlan: vxlan(10, 2) }
  devices['lf-03'] = { bgp: bgp(2, 2, { evpnEstablished: 1 }), ospf: ospf(2, 2), vxlan: vxlan(7, 0) }
  devices['lf-04'] = { bgp: bgp(1, 2, { prefixesReceived: 1500 }), ospf: ospf(2, 2), vxlan: vxlan(8, 0) }
  devices['lf-05'] = { bgp: bgp(2, 2), ospf: ospf(2, 2), vxlan: vxlan(4, 0, { operState: 'DOWN' }) }
  const vrfs: SiteFabricIndexVrf[] = [vrf('VRF-ALPHA', [...PAIRS.flat(), 'rt-01']), vrf('VRF-BETA', [...PAIRS.flat()])]
  pairs.forEach((pair, p) => {
    for (let i = 1; i <= 10; i++) vrfs.push(vrf(`VRF-${'ABC'[p]}${String(i).padStart(2, '0')}`, [...pair]))
  })
  return {
    site: SITE,
    updatedAt: '2026-12-08T00:00:00Z',
    vrfs,
    vnis: [
      vni(10001, 'l2', ['lf-01', 'lf-02', 'blf-11', 'blf-12']),
      vni(50001, 'l3', ['lf-01', 'lf-02', 'blf-11', 'blf-12']),
      vni(10002, 'l2', ['lf-03', 'lf-04', 'blf-21', 'blf-22']),
      vni(10003, 'l2', ['lf-05'], { downDevices: ['lf-05'] }),
    ],
    esis: [],
    devices,
  }
}

const EMPTY: SiteFabricIndex = { site: SITE, updatedAt: '', vrfs: [], vnis: [], esis: [], devices: {} }

describe('fabricPlane', () => {
  test('test_effectiveFabricViewMode_forcesBoardWhenEmptyOrEditing', () => {
    const index = buildIndex()
    expect(effectiveFabricViewMode('matrix', index, false)).toBe('matrix')
    expect(effectiveFabricViewMode('split', index, true)).toBe('board')
    expect(effectiveFabricViewMode('swimlanes', EMPTY, false)).toBe('board')
    expect(effectiveFabricViewMode('matrix', null, false)).toBe('board')
    expect(effectiveFabricViewMode('split', undefined, false)).toBe('board')
  })

  test('test_effectiveFabricViewMode_routerOnlyIndex_board', () => {
    // WAN PoP: routers with BGP/OSPF and an L3VPN VRF, no VNI or VTEP
    const pop: SiteFabricIndex = {
      ...EMPTY,
      vrfs: [{ name: 'VRF-ALPHA', l3Vni: null, devices: ['rt-01'], bgpDownDevices: [] }],
      devices: { 'rt-01': { ospf: { up: 2, total: 2, down: 0, stale: false } } },
    }
    expect(effectiveFabricViewMode('split', pop, false)).toBe('board')
    expect(effectiveFabricViewMode('matrix', pop, false)).toBe('board')
  })

  test('test_groupBorderPods_threeDisjointVrfShards_pairsEachShardWithoutCrossPairing', () => {
    const { graph, racks, layout } = buildSite()
    const pods = groupBorderPods(layout, graph, buildIndex(), racks)
    expect(pods.map(p => p.glyphIds)).toEqual([...PAIRS.map(p => [...p])])
    expect(pods.flatMap(p => p.glyphIds)).not.toContain('rt-01')
    expect(pods.flatMap(p => p.glyphIds)).not.toContain('core-01')
    // VRF overlap, not name order or any shared VRF, decides the pairing
    const crossed = [['blf-11', 'blf-22'], ['blf-12', 'blf-21'], ['blf-31', 'blf-32']]
    expect(groupBorderPods(layout, graph, buildIndex(crossed), racks).map(p => p.glyphIds)).toEqual(crossed)
    const a = pods[0]!
    expect(a.label).toBe('blf-11 / blf-12')
    expect(a.vrfCount).toBe(12)
    expect(a.l2VniCount).toBe(1)
    expect(a.l3VniCount).toBe(1)
    expect([a.bgpEstablished, a.bgpTotal, a.bgpDown]).toEqual([8, 8, 0])
    expect([a.ospfUp, a.ospfTotal, a.ospfDown]).toEqual([4, 4, 0])
    expect([a.faultLabel, a.faultTone, a.vxlanDown]).toEqual([null, null, false])
    expect(a.hasFirewalls).toBe(true)
    expect(pods[1]!.hasFirewalls).toBe(false)
    // Geometry encloses both member pills and the strip under them
    const g11 = layout.glyphs.get('blf-11')!
    const g12 = layout.glyphs.get('blf-12')!
    expect(a.x).toBe(g11.x)
    expect(a.y).toBe(g11.y)
    expect(a.x + a.w).toBe(g12.x + g12.w)
    expect(a.h).toBeGreaterThan(g11.h)

    // Odd/even fallback for VRF-less border leafs: 11+12 pair, 12 never joins 21
    const bare: SiteFabricIndex = { ...EMPTY, devices: { 'blf-11': {}, 'blf-12': {}, 'blf-21': {} } }
    expect(groupBorderPods(layout, graph, bare, racks).map(p => p.glyphIds)).toEqual([['blf-11', 'blf-12'], ['blf-21']])
    expect(groupBorderPods(layout, graph, EMPTY, racks)).toEqual([])
    // The fallback is only for a VRF-less leaf: two leafs with disjoint VRFs stay apart
    const disjoint: SiteFabricIndex = {
      ...EMPTY,
      vrfs: [vrf('VRF-ALPHA', ['blf-11']), vrf('VRF-BETA', ['blf-12']), vrf('VRF-GAMMA', ['blf-21'])],
      devices: { 'blf-11': {}, 'blf-12': {}, 'blf-21': {}, 'blf-22': {} },
    }
    expect(groupBorderPods(layout, graph, disjoint, racks).map(p => p.glyphIds)).toEqual([['blf-11'], ['blf-12'], ['blf-21', 'blf-22']])
  })

  test('test_groupBorderPods_vrfHeatBucketsAndSorting_faultsFloatFirst', () => {
    const { graph, racks, layout } = buildSite()
    const pair = ['blf-11', 'blf-12']
    const make = (vniDown: boolean): SiteFabricIndex => {
      const vrfs = Array.from({ length: 25 }, (_, i) => vrf(`VRF-${String(i + 1).padStart(2, '0')}`, pair))
      vrfs[6] = vrf('VRF-07', pair, { bgpDownDevices: ['blf-12'] })
      vrfs[12] = vrf('VRF-13', pair, { l3Vni: 50013 })
      return {
        ...EMPTY,
        vrfs,
        vnis: [vni(50013, 'l3', pair, { downDevices: vniDown ? ['blf-11'] : [] })],
        devices: {
          'blf-11': { bgp: bgp(4, 4), vxlan: vxlan(0, 1, { vniDownCount: vniDown ? 1 : 0 }) },
          'blf-12': { bgp: bgp(3, 4) },
        },
      }
    }

    const [pod] = groupBorderPods(layout, graph, make(true), racks)
    expect(pod!.vrfs.map(v => v.name).slice(0, 3)).toEqual(['VRF-13', 'VRF-07', 'VRF-01'])
    expect(pod!.vrfs[0]).toEqual({ name: 'VRF-13', l3Vni: 50013, bgpDown: false, vniDown: true, memberCount: 2 })
    expect(pod!.vrfs[1]!.bgpDown).toBe(true)
    expect(pod!.vrfHeatBuckets).toHaveLength(10)
    expect(pod!.vrfHeatBuckets[0]).toBe('crit')
    expect(pod!.vrfHeatBuckets.slice(1)).toEqual(Array(9).fill('ok'))
    expect([pod!.faultLabel, pod!.faultTone, pod!.vxlanDown]).toEqual(['VXLAN!', 'crit', true])

    const [bgpOnly] = groupBorderPods(layout, graph, make(false), racks)
    expect(bgpOnly!.vrfHeatBuckets[0]).toBe('warn')
    expect([bgpOnly!.faultLabel, bgpOnly!.faultTone]).toEqual(['1 BGP DN', 'warn'])

    // Fewer than 10 VRFs: one bucket each, the rest empty
    const few: SiteFabricIndex = { ...EMPTY, vrfs: [vrf('VRF-ALPHA', pair), vrf('VRF-BETA', pair), vrf('VRF-GAMMA', pair)], devices: { 'blf-11': {}, 'blf-12': {} } }
    expect(groupBorderPods(layout, graph, few, racks)[0]!.vrfHeatBuckets).toEqual([...Array(3).fill('ok'), ...Array(7).fill('empty')])
  })

  test('test_summarizeSpineFabric_pureTransitRouteReflector_computesFlags', () => {
    const m = summarizeSpineFabric(['sp-1', 'sp-2', 'sp-3'], buildIndex())
    expect(m.get('sp-1')).toEqual({
      spineId: 'sp-1', ospfUp: 11, ospfTotal: 11, ospfDown: 0, evpnEstablished: 11, evpnTotal: 11,
      bgpDown: 0, prefixesReceived: 12345, isPureTransit: true, stale: false,
    })
    const s2 = m.get('sp-2')!
    expect([s2.isPureTransit, s2.stale, s2.ospfDown, s2.prefixesReceived]).toEqual([false, true, 1, null])
    expect(m.has('sp-3')).toBe(false)
    expect(summarizeSpineFabric(['sp-1'], null).size).toBe(0)
  })

  test('test_summarizeFabricOverlay_countsVtepsAndUniqueVnis', () => {
    const s = summarizeFabricOverlay(buildIndex())
    // 6 border leafs + sp-2 + 5 leafs carry VXLAN; lf-05 is DOWN
    expect(s).toEqual({ vtepsUp: 11, vtepsTotal: 12, l2VniCount: 3, l3VniCount: 1, vniDownCount: 1, anyStale: true })
    expect(summarizeFabricOverlay(EMPTY)).toBeNull()
    expect(summarizeFabricOverlay(undefined)).toBeNull()
  })

  test('test_leafPlaneRow_evpnAndBgpModes_formatsRowsAndReturnsNullForNonFabric', () => {
    const index = buildIndex()
    expect(leafPlaneRow('lf-01', 'evpn', index)).toEqual({
      nodeId: 'lf-01', mode: 'evpn', statusTone: 'ok', primaryText: 'L2+L3 VTEP · 12 L2 / 2 L3',
      secondaryText: '1.2k VTEPs', shortText: '12 L2 / 2 L3', rrDots: ['ok', 'ok'], isL3Vtep: true,
    })
    const l3 = leafPlaneRow('lf-03', 'evpn', index)!
    expect([l3.statusTone, l3.primaryText, l3.shortText, l3.rrDots, l3.isL3Vtep]).toEqual(['warn', 'L2 VTEP · 7 L2', '7 L2', ['ok', 'down'], false])
    expect(leafPlaneRow('lf-05', 'evpn', index)!.statusTone).toBe('crit')
    const noRr = { ...index, devices: { ...index.devices, 'lf-03': { ...index.devices['lf-03']!, bgp: bgp(2, 2, { evpnEstablished: 0 }) } } }
    expect(leafPlaneRow('lf-03', 'evpn', noRr)!.statusTone).toBe('crit')

    expect(leafPlaneRow('lf-04', 'bgp', index)).toEqual({
      nodeId: 'lf-04', mode: 'bgp', statusTone: 'warn', primaryText: 'BGP 1/2',
      secondaryText: 'EVPN 2/2 · 1.5k pfx', shortText: 'BGP 1/2', isL3Vtep: false,
    })
    expect(leafPlaneRow('lf-01', 'bgp', index)!.statusTone).toBe('ok')
    expect(leafPlaneRow('rt-01', 'evpn', index)).toBeNull() // BGP-only, not a VTEP
    expect(leafPlaneRow('oob-01', 'bgp', index)).toBeNull()
    expect(leafPlaneRow('lf-01', 'underlay', index)).toBeNull()
    expect(leafPlaneRow('lf-01', 'evpn', null)).toBeNull()
  })

  test('test_leafPlaneRow_rrDots_sizedByLeafEvpnSessionsNotSpineCount', () => {
    const withBgp = (b: ReturnType<typeof bgp>) => {
      const index = buildIndex()
      index.devices['lf-03'] = { ...index.devices['lf-03']!, bgp: b }
      return leafPlaneRow('lf-03', 'evpn', index)!.rrDots
    }
    // Healthy leaf peering with 2 of the site's spines: no false down dots
    expect(withBgp(bgp(2, 2, { evpnEstablished: 2, evpnTotal: 2 }))).toEqual(['ok', 'ok'])
    // More sessions than spines: every down session shows
    expect(withBgp(bgp(3, 3, { evpnEstablished: 1, evpnTotal: 3 }))).toEqual(['ok', 'down', 'down'])
    // Capped at 8 dots, down sessions kept visible
    expect(withBgp(bgp(20, 20, { evpnEstablished: 18, evpnTotal: 20 }))).toEqual([...Array(6).fill('ok'), 'down', 'down'])
    expect(withBgp(bgp(2, 2, { evpnEstablished: 1, evpnTotal: 2, stale: true }))).toEqual(['stale', 'stale'])
    expect(withBgp(bgp(2, 2, { evpnEstablished: 0, evpnTotal: 0 }))).toBeUndefined()
  })

  test('test_mlagPairRackKeys_identifiesPairedVtepRacks', () => {
    const { graph, layout } = buildSite()
    expect([...mlagPairRackKeys(layout, graph, buildIndex())].sort()).toEqual(['r-01-rack', 'r-02-rack'])
    expect(mlagPairRackKeys(layout, graph, EMPTY).size).toBe(0)
  })

  test('test_rackVtepKind_l3AndL2OnlyRacks_classifiesKind', () => {
    const index = buildIndex()
    expect(rackVtepKind({ glyphIds: ['lf-01', 'lf-02'] }, index)).toBe('l2l3')
    expect(rackVtepKind({ glyphIds: ['lf-03', 'lf-04'] }, index)).toBe('l2')
    expect(rackVtepKind({ glyphIds: ['oob-02'] }, index)).toBeNull()
    expect(rackVtepKind({ glyphIds: ['lf-01'] }, null)).toBeNull()
  })

  test('test_filterFabricRacks_hidesNonFabricRacksAndNoOpsWhenIndexEmpty', () => {
    const { graph, racks } = buildSite()
    const index = buildIndex()
    const hidden = filterFabricRacks(racks, graph, index, true)
    expect(hidden.hiddenCount).toBe(1)
    expect(hidden.racks.map(r => r.name)).toEqual(['NET-01', 'NET-02', 'NET-03', 'R-01', 'R-02', 'R-03'])
    expect(filterFabricRacks(racks, graph, index, false)).toEqual({ racks, hiddenCount: 0 })
    expect(filterFabricRacks(racks, graph, EMPTY, true)).toEqual({ racks, hiddenCount: 0 })
    expect(filterFabricRacks(racks, graph, null, true)).toEqual({ racks, hiddenCount: 0 })
    // A firewall-only rack is kept
    const fwRack: RackInput = { id: 'r-05-rack', name: 'R-05', location: 'hall-a', devices: [{ id: 'fw-02-id', roleName: 'firewall_dmz' }] }
    const withFw = filterFabricRacks([...racks, fwRack], graph, index, true)
    expect(withFw.hiddenCount).toBe(1)
    expect(withFw.racks.map(r => r.name)).toContain('R-05')
    // Never hide every rack
    const foreign: SiteFabricIndex = { ...EMPTY, devices: { 'elsewhere-01': {} } }
    expect(filterFabricRacks(racks, graph, foreign, true)).toEqual({ racks, hiddenCount: 0 })
  })

  test('test_filterFabricRacks_emptyRack_notCountedAsHiddenOrNonFabric', () => {
    const { graph, racks, layout } = buildSite()
    const index = buildIndex()
    const empty: RackInput = { id: 'r-09-rack', name: 'R-09', location: 'hall-a', devices: [] }
    expect(filterFabricRacks([...racks, empty], graph, index, true).hiddenCount).toBe(1)
    expect(classifyFabricSite(layout, graph, [...racks, empty], index).nonFabricRackCount).toBe(1)
  })

  test('test_buildMlagVtepPairs_computesFourProtocolTonesAndShardMembership', () => {
    const { graph, racks, layout } = buildSite()
    const index = buildIndex()
    const pods = groupBorderPods(layout, graph, index, racks)
    const pairs = buildMlagVtepPairs(layout, graph, index, pods)
    expect(pairs.map(p => p.deviceIds)).toEqual([['lf-01', 'lf-02'], ['lf-03', 'lf-04'], ['lf-05']])

    const [p1, p2, p3] = pairs
    expect(p1).toMatchObject({
      id: 'vtep:lf-01+lf-02', rackKey: 'r-01-rack', rackLabel: 'R-01', location: 'hall-a', label: 'lf-01 / lf-02',
      isL3: true, l2VniMax: 12, l3VniMax: 2, remoteVtepMax: 1234,
      ospfTone: 'ok', bgpTone: 'ok', vxlanTone: 'ok', mlagTone: 'ok', shardIds: [pods[0]!.id],
    })
    expect(p2).toMatchObject({ isL3: false, bgpTone: 'warn', vxlanTone: 'ok', mlagTone: 'ok', shardIds: [pods[1]!.id] })
    expect(p3).toMatchObject({ isL3: false, vxlanTone: 'crit', mlagTone: 'muted', shardIds: [] })
    // A VRF spanning every pod links a pair to no extra shard
    const shared = buildIndex()
    shared.vrfs[0]!.devices.push('lf-01', 'lf-02', 'lf-05')
    const sharedPairs = buildMlagVtepPairs(layout, graph, shared, groupBorderPods(layout, graph, shared, racks))
    expect(sharedPairs.map(p => p.shardIds)).toEqual([[pods[0]!.id], [pods[1]!.id], []])
    // Pod members and non-VTEP switches never appear as VTEP pairs
    expect(pairs.flatMap(p => p.deviceIds)).not.toContain('oob-01')
    expect(pairs.flatMap(p => p.deviceIds)).not.toContain('blf-11')
  })

  test('test_buildMlagVtepPairs_oneFaultedLeaf_perDeviceTonesKeepHealthyLeafOk', () => {
    const { graph, racks, layout } = buildSite()
    const index = buildIndex()
    index.devices['lf-02'] = { ...index.devices['lf-02']!, ospf: ospf(0, 3), vxlan: vxlan(10, 2, { operState: 'DOWN' }) }
    const [p1] = buildMlagVtepPairs(layout, graph, index, groupBorderPods(layout, graph, index, racks))
    expect([p1!.ospfTone, p1!.vxlanTone]).toEqual(['crit', 'crit'])
    expect(p1!.deviceTones).toEqual({
      'lf-01': { ospf: 'ok', bgp: 'ok', vxlan: 'ok' },
      'lf-02': { ospf: 'crit', bgp: 'ok', vxlan: 'crit' },
    })
  })

  test('test_classifyFabricSite_segmentsL3VsL2VtepsFirewallsAndNonFabricCount', () => {
    const { graph, racks, layout } = buildSite()
    const s = classifyFabricSite(layout, graph, racks, buildIndex())
    expect(s.wanPeers.map(n => n.id)).toEqual(['core-01', 'rt-01'])
    expect(s.borderPods).toHaveLength(3)
    expect(s.firewalls.map(n => n.id)).toEqual(['fw-01'])
    expect(s.spines.map(n => n.id)).toEqual(['sp-1', 'sp-2'])
    expect(s.l3VtepPairs.map(p => p.id)).toEqual(['vtep:lf-01+lf-02'])
    expect(s.l2VtepPairs.map(p => p.id)).toEqual(['vtep:lf-03+lf-04', 'vtep:lf-05'])
    expect(s.nonFabricRackCount).toBe(1)
    expect(s.nonFabricDevices).toHaveLength(2)
    expect([s.borderBgpEstablished, s.borderBgpTotal, s.borderBgpDown]).toEqual([24, 24, 0])
  })

  test('test_classifyFabricSite_firewallOnlyRack_notCountedAsNonFabric', () => {
    const { graph, racks, layout } = buildSite()
    const fwRack: RackInput = { id: 'r-05-rack', name: 'R-05', location: 'hall-a', devices: [{ id: 'fw-02-id', roleName: 'firewall_dmz' }] }
    const s = classifyFabricSite(layout, graph, [...racks, fwRack], buildIndex())
    // Same keep rule as filterFabricRacks: only R-04 (OOB only) is non-fabric
    expect(s.nonFabricRackCount).toBe(1)
    expect(s.nonFabricDevices.map(n => n.id)).toEqual(['oob-01', 'oob-02'])
  })

  test('test_classifyFabricSite_switchInNoView_landsInNonFabricDevices', () => {
    const { graph, racks, layout } = buildSite()
    const gone = ['blf-31', 'blf-32']
    const base = buildIndex()
    const index: SiteFabricIndex = {
      ...base,
      // (b) border-role switches missing from the index
      devices: Object.fromEntries(Object.entries(base.devices).filter(([n]) => !gone.includes(n))),
      vrfs: base.vrfs.map(v => ({ ...v, devices: v.devices.filter(d => !gone.includes(d)) })),
    }
    // (a) a leaf-tier switch in the index with OSPF but no VXLAN
    index.devices['oob-01'] = { ospf: ospf(1, 1) }
    const s = classifyFabricSite(layout, graph, racks, index)
    expect(s.borderPods).toHaveLength(2)
    expect(s.nonFabricDevices.map(n => n.id)).toEqual(['blf-31', 'blf-32', 'oob-01', 'oob-02'])
  })
})
