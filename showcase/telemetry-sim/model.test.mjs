import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  alarmsAt,
  backboneChangePoints,
  backboneLinkStateAt,
  bfdSessionsFor,
  bgpFor,
  buildInventory,
  capacityFromIfaceType,
  circuitRanks,
  deviceFactsAt,
  deviceMetaOf,
  EDGE_PORTS,
  edgePortsFor,
  eventsAt,
  evpnAt,
  forwardingAt,
  hardwareAt,
  hash,
  interfacesAt,
  isCoreDevice,
  isFabricSwitch,
  isisAdjacenciesAt,
  isStale,
  ntpAt,
  occasionalErrorsAt,
  opticsAt,
  pipelineAt,
  protocolsFor,
  qosAt,
  rateBps,
  resourcesAt,
  vxlanAt,
} from './model.mjs'

const T = Date.UTC(2026, 0, 1, 12) // fixed clock, aligned to the 10 min stale cycle
const port = (deviceName, name, ifaceType = '100gbase-x-qsfp28', termType = 'interface') => ({
  kind: 'device', name, deviceName, rackName: 'R1', ifaceType, termType, pairedPort: null,
})
const circuit = (cid) => ({
  kind: 'circuit', name: cid, deviceName: null, rackName: null, ifaceType: null, termType: 'other', pairedPort: null,
})
const site = (lon, devices, cables) => ({
  lon,
  detail: {
    racks: [{ id: 'r1', name: 'R1', uHeight: 42, location: null, devices: devices.map(([name, roleName]) => ({ name, roleName })) }],
    cables,
    power: { panels: [], feeds: [] },
  },
})
const row = (inv, device, iface, t = T) => interfacesAt(inv, device, t).find((r) => r.interface === iface)

test('test_hash_knownVectors_matchesFnv1a32', () => {
  assert.equal(hash(''), 0x811c9dc5)
  assert.equal(hash('a'), 0xe40c292c)
  assert.equal(hash('foobar'), 0xbf9cf968)
})

test('test_capacityFromIfaceType_slugTable_parsesLineRate', () => {
  const table = {
    '400gbase-x-qsfpdd': 4e11,
    '100gbase-x-qsfp28': 1e11,
    '25gbase-x-sfp28': 2.5e10,
    '10gbase-x-sfpp': 1e10,
    '1000base-t': 1e9,
    '100base-tx': null,
    virtual: null,
    lag: null,
  }
  for (const [type, bps] of Object.entries(table)) assert.equal(capacityFromIfaceType(type), bps, type)
  assert.equal(capacityFromIfaceType(null), null)
})

test('test_rateBps_manyLinksAllDay_deterministicPositiveWithinCapacity', () => {
  const cap = 1e11
  const pcts = []
  for (let k = 0; k < 300; k++) {
    for (let h = 0; h < 24; h++) {
      const t = T + h * 3.6e6
      const r = rateBps(`link${k}`, t, 0, cap)
      assert.equal(r, rateBps(`link${k}`, t, 0, cap))
      assert.ok(Number.isInteger(r) && r > 0 && r <= cap, `${k}@${h}h: ${r}`)
      pcts.push((r * 100) / cap)
    }
  }
  assert.ok(Math.min(...pcts) < 0.05 && Math.max(...pcts) > 30) // spans the 0.01–100 % colour scale
  assert.ok(rateBps('link0', T, 0, null) <= 1e9) // unknown capacity rates as 1G
})

test('test_rateBps_localAfternoonVsNight_busierInAfternoon', () => {
  const at = (utcHour, lon) => rateBps('link', Date.UTC(2026, 0, 1, utcHour), lon, 1e11)
  assert.ok(at(15, 0) > at(3, 0)) // 15:00 vs 03:00 local at Greenwich
  assert.ok(at(3, 180) > at(3, 0)) // same instant, half a world apart
})

test('test_rateBps_tenSecondsLater_moves', () => {
  assert.notEqual(rateBps('link', T, 0, 1e11), rateBps('link', T + 10_000, 0, 1e11))
})

test('test_isStale_2000Devices_fewStaleFor60sPer10min', () => {
  const staleSamples = (n) => Array.from({ length: 60 }, (_, k) => isStale(n, T + k * 10_000)).filter(Boolean).length
  const flaky = Array.from({ length: 2000 }, (_, i) => `dev${i}`).filter((n) => staleSamples(n) > 0)
  assert.ok(flaky.length >= 10 && flaky.length <= 60, `${flaky.length} of 2000`) // 0.5–3 %
  for (const n of flaky) assert.equal(staleSamples(n), 6, n) // 60 s of each 600 s cycle
})

test('test_buildInventory_directCable_endsMirror', () => {
  const inv = buildInventory([
    site(2, [['X-spine-01', 'Spine'], ['X-core-01', 'Core']], [
      { id: '7', a: port('X-spine-01', 'Core1'), b: port('X-core-01', 'spine1-1') },
    ]),
  ])
  for (const t of [T, T + 7_000, T + 3.6e6]) {
    const a = row(inv, 'X-spine-01', 'Core1', t)
    const b = row(inv, 'X-core-01', 'spine1-1', t)
    assert.equal(a.tx_bps, b.rx_bps)
    assert.equal(a.rx_bps, b.tx_bps)
    assert.notEqual(a.tx_bps, a.rx_bps) // the two directions are independent flows
  }
})

test('test_buildInventory_circuitSeenFromBothSites_endsMirrorInEitherOrder', () => {
  const cid = 'ACME-AAA1-BBB1-001'
  const aaa = site(2, [['AAA1-core-01', 'Core']], [{ id: '1', a: port('AAA1-core-01', 'et-0/0/0'), b: circuit(cid) }])
  const bbb = site(-74, [['BBB1-core-02', 'Core']], [{ id: '2', a: circuit(cid), b: port('BBB1-core-02', 'et-0/0/3') }])
  const ends = (inv) => [row(inv, 'AAA1-core-01', 'et-0/0/0'), row(inv, 'BBB1-core-02', 'et-0/0/3')]
  const [a, b] = ends(buildInventory([aaa, bbb]))
  assert.equal(a.telemetry_state, 'LIVE')
  assert.equal(a.tx_bps, b.rx_bps)
  assert.equal(a.rx_bps, b.tx_bps)
  assert.deepEqual(ends(buildInventory([bbb, aaa])), [a, b])
})

test('test_buildInventory_mixedRoles_onlySwitchAndRouterInterfaces', () => {
  const inv = buildInventory([
    site(0, [['L-leaf-1', 'Leaf'], ['L-oob', 'OOB'], ['L-pp-1', 'Patch-panel'], ['L-srv-01', 'Database'], ['L-pdu-a', 'PDU']], [
      { id: '1', a: port('L-leaf-1', 'Ethernet1'), b: port('L-pp-1', 'Front1', null, 'front-port') }, // panel-routed uplink
      { id: '2', a: port('L-srv-01', 'mgmt0', '1000base-t'), b: port('L-oob', 'Server-01', '1000base-t') },
      { id: '3', a: port('L-pdu-a', 'Outlet1', null, 'other'), b: port('L-leaf-1', 'PSU1', null, 'other') }, // power cord
    ]),
  ])
  assert.deepEqual([...inv.keys()].sort(), ['L-leaf-1', 'L-oob'])
  assert.deepEqual([...inv.get('L-leaf-1').keys()], ['Ethernet1'])
  const uplink = row(inv, 'L-leaf-1', 'Ethernet1')
  assert.equal(uplink.capacity_bps, 1e11)
  assert.notEqual(uplink.tx_bps, uplink.rx_bps)
  assert.equal(row(inv, 'L-oob', 'Server-01').capacity_bps, 1e9)
})

test('test_interfacesAt_staleOrUnknownDevice_nullRatesOrNull', () => {
  const name = Array.from({ length: 5000 }, (_, i) => `dev${i}`).find((n) => isStale(n, T))
  const sites = [site(0, [[name, 'Core']], [{ id: '9', a: port(name, 'et-0/0/0'), b: circuit('C-1') }])]
  const inv = buildInventory(sites)
  assert.deepEqual(interfacesAt(inv, name, T), [
    { interface: 'et-0/0/0', description: 'CORE: C-1', telemetry_state: 'STALE', capacity_bps: 1e11, rx_bps: null, tx_bps: null },
    ...edgePortsFor(sites).map((p) => ({
      interface: p.name, description: p.description, telemetry_state: 'STALE', capacity_bps: p.capBps, rx_bps: null, tx_bps: null,
    })),
  ])
  assert.equal(interfacesAt(inv, 'nope', T), null)
})

// ─────────────────────────────────────────────────────────────────────────────
// protocolsFor tests
// ─────────────────────────────────────────────────────────────────────────────

const rack = (name, devices) => ({
  id: `r${name}`, name, uHeight: 42, location: null, devices: devices.map(([n, roleName]) => ({ name: n, roleName })),
})
const siteWithRacks = (lon, racks, cables) => ({
  lon,
  detail: { racks, cables, power: { panels: [], feeds: [] } },
})

test('test_protocolsFor_confirmedPair_emittedOnceFromLowerEnd', () => {
  // Two monitored devices cabled together: link emitted once from alphabetically-first device
  const sites = [siteWithRacks(0, [rack('R1', [['AAA-core-01', 'Core'], ['ZZZ-core-02', 'Core']])], [
    { id: '1', a: port('AAA-core-01', 'et-0/0/0'), b: port('ZZZ-core-02', 'et-0/0/1') },
  ])]
  const { links } = protocolsFor(sites, { lsdb: true, ospf: true })
  const pair = links.filter((l) =>
    (l.a.device === 'AAA-core-01' && l.b.device === 'ZZZ-core-02') ||
    (l.a.device === 'ZZZ-core-02' && l.b.device === 'AAA-core-01')
  )
  assert.equal(pair.length, 1, 'confirmed pair should appear exactly once')
  assert.equal(pair[0].a.device, 'AAA-core-01', 'a side should be the alphabetically-first device')
  assert.equal(pair[0].b.device, 'ZZZ-core-02')
  assert.equal(pair[0].confirmed, true)
})

test('test_protocolsFor_panelRoutedUplink_lldpLinkPresent', () => {
  // Cable from leaf interface through a front-port (panel-routed): still generates an LLDP link
  const sites = [siteWithRacks(0, [
    rack('R1', [['site-a-leaf-01', 'Leaf'], ['site-a-pp-01', 'Patch-panel'], ['site-a-spine-01', 'Spine']]),
  ], [
    // leaf -> panel front-port
    { id: '1', a: port('site-a-leaf-01', 'Ethernet49', '100gbase-x-qsfp28', 'interface'),
              b: { kind: 'device', name: 'Front1', deviceName: 'site-a-pp-01', rackName: 'R1', ifaceType: null, termType: 'front-port', pairedPort: 'Rear1' } },
    // panel rear-port -> spine
    { id: '2', a: { kind: 'device', name: 'Rear1', deviceName: 'site-a-pp-01', rackName: 'R1', ifaceType: null, termType: 'rear-port', pairedPort: 'Front1' },
              b: port('site-a-spine-01', 'Core1', '100gbase-x-qsfp28') },
  ])]
  const { links } = protocolsFor(sites, { lsdb: true, ospf: true })
  // The leaf should see spine as LLDP neighbour (panel-routed uplink)
  const leafLink = links.find((l) => l.a.device === 'site-a-leaf-01' || l.b.device === 'site-a-leaf-01')
  assert.ok(leafLink, 'leaf should have an LLDP link')
  assert.equal(leafLink.state, 'PRESENT')
})

test('test_protocolsFor_serverCable_farEndUnmonitored', () => {
  // Cable from leaf to a server (Database role): server side is unmonitored (b.device = null)
  const sites = [siteWithRacks(0, [rack('R1', [['site-a-leaf-01', 'Leaf'], ['site-a-srv-01', 'Database']])], [
    { id: '1', a: port('site-a-leaf-01', 'Ethernet1'), b: port('site-a-srv-01', 'eth0', '25gbase-x-sfp28') },
  ])]
  const { links } = protocolsFor(sites, { lsdb: true, ospf: true })
  const leafLink = links.find((l) => l.a.device === 'site-a-leaf-01' && l.a.interface === 'Ethernet1')
  assert.ok(leafLink, 'leaf should emit link to server')
  assert.equal(leafLink.b.device, null, 'server is unmonitored: b.device should be null')
  assert.ok(leafLink.b.system_name, 'should have system_name for far end')
  assert.ok(leafLink.b.chassis_id, 'should have chassis_id for far end')
  assert.equal(leafLink.state, 'PRESENT')
  assert.equal(leafLink.confirmed, false, 'unconfirmed because far end is not monitored')
})

test('test_protocolsFor_bmc_lldpOnlyNeighbour', () => {
  // One BMC per server rack: appears on an uncabled leaf port with a hashed name
  const sites = [siteWithRacks(0, [
    rack('R1', [['site-a-leaf-01', 'Leaf']]),
    rack('Srv-Rack-A', [['site-a-srv-01', 'Database'], ['site-a-srv-02', 'Database']]), // server rack
  ], [])] // no cables, so leaf ports are uncabled
  const { links } = protocolsFor(sites, { lsdb: true, ospf: true })
  const bmcLinks = links.filter((l) => l.b.system_name?.includes('-bmc'))
  assert.equal(bmcLinks.length, 1, 'one BMC link per server rack')
  assert.ok(bmcLinks[0].b.system_name.endsWith('.example.net'), 'BMC name uses .example.net')
  assert.equal(bmcLinks[0].b.device, null, 'BMC is unmonitored')
})

test('test_protocolsFor_circuit_isisInterfaceCarriesUnit', () => {
  // IS-IS adjacency on a circuit: interface has .0 unit suffix (requires both circuit ends to be Core)
  const cid = 'ACME-SITE-A-SITE-B-001'
  const siteA = siteWithRacks(0, [rack('R1', [['site-a-core-01', 'Core']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: circuit(cid) },
  ])
  const siteB = siteWithRacks(-74, [rack('R1', [['site-b-core-01', 'Core']])], [
    { id: '2', a: circuit(cid), b: port('site-b-core-01', 'et-0/0/1') },
  ])
  const { isisAdjacencies } = protocolsFor([siteA, siteB], { lsdb: true, ospf: true })
  const adj = isisAdjacencies.find((a) => a.device === 'site-a-core-01')
  assert.ok(adj, 'core should have IS-IS adjacency on circuit')
  assert.equal(adj.interface, 'et-0/0/0.0', 'interface should carry .0 unit suffix')
  assert.equal(adj.state, 'UP')
})

test('test_protocolsFor_lsdbOff_emptyTopologyAndNullHostnames', () => {
  // lsdb: false -> topology body is empty, adjacencies have null hostnames
  const sites = [siteWithRacks(0, [rack('R1', [['site-a-core-01', 'Core'], ['site-a-core-02', 'Core']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: port('site-a-core-02', 'et-0/0/1') },
  ])]
  const { isisAdjacencies, isisTopology } = protocolsFor(sites, { lsdb: false, ospf: true })
  assert.deepEqual(isisTopology, { sources: [], nodes: [], links: [] }, 'topology should be empty when lsdb=false')
  for (const adj of isisAdjacencies) {
    assert.equal(adj.neighbor_hostname, null, 'neighbor_hostname should be null when lsdb=false')
  }
})

test('test_protocolsFor_coreSpine_ospfFull', () => {
  // OSPF FULL adjacency on Core-to-Spine cables, area 0.0.0.0
  const sites = [siteWithRacks(0, [rack('R1', [['site-a-core-01', 'Core'], ['site-a-spine-01', 'Spine']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/5'), b: port('site-a-spine-01', 'Ethernet1') },
  ])]
  const { ospfAdjacencies } = protocolsFor(sites, { lsdb: true, ospf: true })
  const adj = ospfAdjacencies.find((a) => a.device === 'site-a-core-01')
  assert.ok(adj, 'core should have OSPF adjacency to spine')
  assert.equal(adj.state, 'FULL')
  assert.equal(adj.area, '0.0.0.0')
})

test('test_protocolsFor_monitoredCoreOnly_leafEndsUnmonitored', () => {
  // SIM_MONITORED=Core: only Core role is monitored, leaf ends are unmonitored
  const sites = [siteWithRacks(0, [rack('R1', [['site-a-core-01', 'Core'], ['site-a-leaf-01', 'Leaf']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: port('site-a-leaf-01', 'Ethernet49') },
  ])]
  const { links } = protocolsFor(sites, { lsdb: true, ospf: true }, new Set(['Core']))
  const coreLink = links.find((l) => l.a.device === 'site-a-core-01')
  assert.ok(coreLink, 'core should emit link')
  assert.equal(coreLink.b.device, null, 'leaf is unmonitored when SIM_MONITORED=Core')
})

// ─────────────────────────────────────────────────────────────────────────────
// Fix round 1 regression tests
// ─────────────────────────────────────────────────────────────────────────────

const isMacLike = (s) => /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(s)

test('test_protocolsFor_determinism_sameInputSameOutput', () => {
  // T12-F2: protocolsFor must be deterministic - no Date, no random
  const sites = [siteWithRacks(0, [rack('R1', [['site-a-core-01', 'Core'], ['site-a-spine-01', 'Spine']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: port('site-a-spine-01', 'Ethernet1') },
  ])]
  const run1 = protocolsFor(sites, { lsdb: true, ospf: true })
  const run2 = protocolsFor(sites, { lsdb: true, ospf: true })
  // Compare a link's timestamp field - must be identical
  const link1 = run1.links[0]
  const link2 = run2.links.find((l) => l.a.device === link1.a.device && l.a.interface === link1.a.interface)
  assert.equal(link1.last_seen, link2.last_seen, 'last_seen must be deterministic')
  // Compare OSPF timestamps
  const ospf1 = run1.ospfAdjacencies[0]
  const ospf2 = run2.ospfAdjacencies.find((a) => a.device === ospf1.device && a.interface === ospf1.interface)
  assert.equal(ospf1.up_since, ospf2.up_since, 'up_since must be deterministic')
  assert.equal(ospf1.last_update, ospf2.last_update, 'last_update must be deterministic')
})

test('test_protocolsFor_unmonitoredPortId_macLikeOrNull', () => {
  // T12-F3: unmonitored far end port_id should be MAC-like or null, not interface name
  const sites = [siteWithRacks(0, [rack('R1', [['site-a-leaf-01', 'Leaf'], ['site-a-srv-01', 'Database']])], [
    { id: '1', a: port('site-a-leaf-01', 'Ethernet1'), b: port('site-a-srv-01', 'eth0') },
  ])]
  const { links } = protocolsFor(sites, { lsdb: true, ospf: true })
  const link = links.find((l) => l.a.device === 'site-a-leaf-01')
  assert.equal(link.b.device, null, 'far end is unmonitored')
  // port_id must be MAC-like or null, NOT the interface name
  if (link.b.port_id !== null) {
    assert.ok(isMacLike(link.b.port_id), `port_id should be MAC-like or null, got: "${link.b.port_id}"`)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// Fix round 1 regression tests (findings C-T12-1 through C-T12-4)
// ─────────────────────────────────────────────────────────────────────────────

const isSystemId3Groups = (s) => /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/.test(s)

test('test_protocolsFor_systemId_threeGroupsOfFourHexDigits', () => {
  // C-T12-3: system_id must be three dot-separated groups of four hex digits (0000.0000.0001)
  const sites = [siteWithRacks(0, [rack('R1', [['site-a-core-01', 'Core'], ['site-a-core-02', 'Core']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: port('site-a-core-02', 'et-0/0/1') },
  ])]
  const { isisAdjacencies, isisTopology } = protocolsFor(sites, { lsdb: true, ospf: true })
  // Check adjacency system_id format
  for (const adj of isisAdjacencies) {
    assert.ok(isSystemId3Groups(adj.system_id), `adjacency system_id should be 3 groups, got: "${adj.system_id}"`)
  }
  // Check topology node system_id format
  for (const node of isisTopology.nodes) {
    assert.ok(isSystemId3Groups(node.system_id), `node system_id should be 3 groups, got: "${node.system_id}"`)
  }
  // Check topology link system_id format
  for (const link of isisTopology.links) {
    assert.ok(isSystemId3Groups(link.a.system_id), `link a.system_id should be 3 groups, got: "${link.a.system_id}"`)
    assert.ok(isSystemId3Groups(link.b.system_id), `link b.system_id should be 3 groups, got: "${link.b.system_id}"`)
  }
})

test('test_protocolsFor_circuitCores_linkRowAndIsisWithPeerHostname', () => {
  // C-T12-1: Two cores joined only by a circuit should:
  // - emit one /links row (confirmed pair from lower device)
  // - emit IS-IS adjacencies with peer's real system_id and hostname
  const cid = 'ACME-SITE-A-SITE-B-001'
  const siteA = siteWithRacks(2, [rack('R1', [['site-a-core-01', 'Core']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: circuit(cid) },
  ])
  const siteB = siteWithRacks(-74, [rack('R1', [['site-b-core-01', 'Core']])], [
    { id: '2', a: circuit(cid), b: port('site-b-core-01', 'et-0/0/1') },
  ])
  const { links, isisAdjacencies } = protocolsFor([siteA, siteB], { lsdb: true, ospf: true })

  // Should have exactly one link row for this circuit (confirmed pair)
  const circuitLinks = links.filter((l) =>
    (l.a.device === 'site-a-core-01' && l.b.device === 'site-b-core-01') ||
    (l.a.device === 'site-b-core-01' && l.b.device === 'site-a-core-01')
  )
  assert.equal(circuitLinks.length, 1, 'circuit should have exactly one link row')
  assert.equal(circuitLinks[0].a.device, 'site-a-core-01', 'emitted from alphabetically lower device')
  assert.equal(circuitLinks[0].b.device, 'site-b-core-01')
  assert.equal(circuitLinks[0].confirmed, true)

  // IS-IS adjacencies should have peer's real system_id and hostname
  const adjA = isisAdjacencies.find((a) => a.device === 'site-a-core-01')
  const adjB = isisAdjacencies.find((a) => a.device === 'site-b-core-01')
  assert.ok(adjA, 'site-a-core-01 should have IS-IS adjacency')
  assert.ok(adjB, 'site-b-core-01 should have IS-IS adjacency')
  // Each adjacency should point to the OTHER device's system_id
  assert.equal(adjA.neighbor_hostname, 'site-b-core-01', 'adjacency should have peer hostname')
  assert.equal(adjB.neighbor_hostname, 'site-a-core-01', 'adjacency should have peer hostname')
  // system_id should match the peer's deterministic id, not a fake circuit-peer id
  assert.notEqual(adjA.system_id, adjB.system_id, 'adjacencies should point to different peers')
})

test('test_protocolsFor_circuitCores_lsdbLinkWithAdjSids', () => {
  // C-T12-2: Two cores joined only by a circuit with LSDB on should produce one LSDB link with adj-SIDs
  const cid = 'ACME-SITE-A-SITE-B-001'
  const siteA = siteWithRacks(2, [rack('R1', [['site-a-core-01', 'Core']])], [
    { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: circuit(cid) },
  ])
  const siteB = siteWithRacks(-74, [rack('R1', [['site-b-core-01', 'Core']])], [
    { id: '2', a: circuit(cid), b: port('site-b-core-01', 'et-0/0/1') },
  ])
  const { isisTopology } = protocolsFor([siteA, siteB], { lsdb: true, ospf: true })

  // Should have nodes for both cores
  assert.equal(isisTopology.nodes.length, 2, 'should have two LSDB nodes')
  const nodeA = isisTopology.nodes.find((n) => n.hostname === 'site-a-core-01')
  const nodeB = isisTopology.nodes.find((n) => n.hostname === 'site-b-core-01')
  assert.ok(nodeA, 'should have node for site-a-core-01')
  assert.ok(nodeB, 'should have node for site-b-core-01')

  // Should have exactly one link between them
  assert.equal(isisTopology.links.length, 1, 'should have exactly one LSDB link')
  const link = isisTopology.links[0]
  assert.ok(link.a.adj_sids?.length > 0, 'link a side should have adj_sids')
  assert.ok(link.b.adj_sids?.length > 0, 'link b side should have adj_sids')
})

test('test_bgpFor_coreSites_emitsTransitIxpPniAndScrub', () => {
  const s1 = { name: 'AMS1', ...siteWithRacks(4.9, [rack('R1', [['ams1-core-01', 'Core']])], []) }
  const s2 = { name: 'FRA1', ...siteWithRacks(8.6, [rack('R1', [['fra1-core-01', 'Core']])], []) }
  const { bgpNeighbors, bgpPeerGroups } = bgpFor([s1, s2])
  assert.ok(bgpNeighbors.length > 0, 'should generate BGP neighbors')
  assert.ok(bgpPeerGroups.length > 0, 'should generate BGP peer groups')
  assert.ok(bgpPeerGroups.some((g) => g.peer_group.includes('TRANSIT')), 'should include transit peer group')
  assert.ok(bgpPeerGroups.some((g) => g.network_instance === 'VRF_SCRUB'), 'should include scrub VRF')
  assert.ok(bgpNeighbors.every((n) => n.neighbor_address.startsWith('198.51.100.') || n.neighbor_address.startsWith('2001:db8:')), 'only RFC 5737 / RFC 3849 doc IPs')
})

// Four edge PoPs in one ring of circuits, each with one core router cabled to one spine
const BGP_SITES = ['AMS1', 'FRA1', 'LHR1', 'NRT1'].map((name, i, all) => ({
  name,
  ...site(i * 10, [[`${name}-core-01`, 'Core'], [`${name}-spine-01`, 'Spine']], [
    { id: `${name}-1`, a: port(`${name}-core-01`, 'spine1-1'), b: port(`${name}-spine-01`, 'Core1') },
    { id: `${name}-2`, a: port(`${name}-core-01`, 'et-0/0/0'), b: circuit(`CIR-${i}`) },
    { id: `${name}-3`, a: circuit(`CIR-${(i + 1) % all.length}`), b: port(`${name}-core-01`, 'et-0/0/1') },
  ]),
}))
const EDGE_ROUTER = 'AMS1-core-01'
const T_LIVE = 1_700_000_000_000 // no fixture router is stale at this instant

test('test_edgePortsFor_edgeRouters_getATaggedPortForEachPeerKind', () => {
  const inv = buildInventory(BGP_SITES)
  const edge = edgePortsFor(BGP_SITES)
  assert.ok(edge.length >= 5)
  for (const p of edge) assert.equal(inv.get(p.device).has(p.name), true)
  const rows = interfacesAt(inv, edge[0].device, T_LIVE)
  const at = (name) => rows.find((r) => r.interface === name)
  assert.equal(at(EDGE_PORTS.transit[0]).description, 'TRANSIT: AS1299 - ARELION SWEDEN')
  assert.equal(at(EDGE_PORTS.transit[1]).description, 'TRANSIT: AS3356 - LUMEN TECHNOLOGIES')
  assert.equal(at(EDGE_PORTS.ixp).description, 'IXP: AMS-IX')
  assert.equal(at(EDGE_PORTS.pni).description, 'PNI: AS15169 - GOOGLE')
  assert.equal(at(EDGE_PORTS.scrub).description, 'TRANSIT: AS64400 - SCRUB-NET')
  assert.ok(at(EDGE_PORTS.transit[0]).rx_bps > 0)
  assert.equal(at(EDGE_PORTS.transit[0]).capacity_bps, 1e11)
  assert.equal(at(EDGE_PORTS.pni).capacity_bps, 1e10)
})

test('test_bgpFor_externalPeerGroups_namePortsThatExist', () => {
  const inv = buildInventory(BGP_SITES)
  const groups = bgpFor(BGP_SITES).bgpPeerGroups.filter((g) => g.peer_type === 'EXTERNAL')
  assert.ok(groups.length >= 20)
  for (const g of groups) {
    for (const ifn of g.interfaces.filter((n) => n !== 'lo0')) assert.equal(inv.get(g.device).has(ifn), true, `${g.device} ${ifn}`)
  }
  const transitPorts = groups.filter((g) => g.device === EDGE_ROUTER && /TRANSIT/.test(g.peer_group)).flatMap((g) => g.interfaces)
  assert.deepEqual([...new Set(transitPorts)], EDGE_PORTS.transit) // one port per provider
})

test('test_interfacesAt_cabledAndCircuitPorts_carryADescription', () => {
  const inv = buildInventory(BGP_SITES)
  assert.equal(row(inv, EDGE_ROUTER, 'et-0/0/0', T_LIVE).description, 'CORE: CIR-0')
  assert.equal(row(inv, EDGE_ROUTER, 'spine1-1', T_LIVE).description, 'AMS1-spine-01:Core1')
  assert.equal(row(inv, 'AMS1-spine-01', 'Core1', T_LIVE).description, 'AMS1-core-01:spine1-1')
})

test('test_interfacesAt_panelRoutedPort_hasNoDescription', () => {
  const inv = buildInventory([site(0, [['L-leaf-1', 'Leaf']], [
    { id: '1', a: port('L-leaf-1', 'Ethernet1'), b: port('L-pp-1', 'Front1', null, 'front-port') },
  ])])
  assert.equal('description' in row(inv, 'L-leaf-1', 'Ethernet1', T_LIVE), false)
})

test('test_buildInventory_cabledPortNamedLikeAnEdgePort_isKeptAsItIs', () => {
  const taken = { id: 'x', a: port(EDGE_ROUTER, 'et-0/2/0'), b: port('AMS1-spine-01', 'Core9') }
  const [ams, ...others] = BGP_SITES
  const sites = [{ ...ams, detail: { ...ams.detail, cables: [...ams.detail.cables, taken] } }, ...others]
  const rows = interfacesAt(buildInventory(sites), EDGE_ROUTER, T_LIVE).filter((r) => r.interface === 'et-0/2/0')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].description, 'AMS1-spine-01:Core9')
})

test('test_edgePortsFor_noCoreRouterMonitored_returnsNone', () => {
  const roles = new Set(['Leaf'])
  assert.deepEqual(edgePortsFor(BGP_SITES, roles), [])
  assert.equal(buildInventory(BGP_SITES, roles).size, 0)
})

test('test_buildInventory_oneSiteMissingThisRound_edgePortsStayWhereBgpPutsThem', () => {
  const inv = buildInventory(BGP_SITES.slice(1), undefined, BGP_SITES)
  assert.equal(inv.has(EDGE_ROUTER), false) // its last good ports are kept by the caller
  assert.equal(row(inv, 'FRA1-core-01', EDGE_PORTS.ixp, T_LIVE).description, 'IXP: DE-CIX-FRA')
})

test('test_model_healthGenerators_emitDeterministicAlarmsResourcesAndNtp', () => {
  const inv = buildInventory([
    site(4.9, [
      ['ams1-core-01', 'Core'],
      ['ams1-leaf-01', 'Leaf'],
      ['ams1-spine-01', 'Spine'],
      ['ams1-leaf-02', 'Leaf'],
    ], [
      { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-spine-01', 'Core1') },
      { id: '2', a: port('ams1-spine-01', 'Leaf1'), b: port('ams1-leaf-01', 'Ethernet49') },
      { id: '3', a: port('ams1-spine-01', 'Leaf2'), b: port('ams1-leaf-02', 'Ethernet49') },
    ]),
  ])

  const alarms1 = alarmsAt(inv, T)
  const alarms2 = alarmsAt(inv, T)
  assert.deepEqual(alarms1, alarms2, 'alarmsAt must be deterministic')
  assert.ok(Array.isArray(alarms1) && alarms1.length >= 2)
  assert.ok(alarms1.some((a) => a.state === 'ACTIVE' && a.severity === 'MAJOR'), 'must include at least one ACTIVE MAJOR alarm')
  const alarmsByDev = new Map()
  for (const a of alarms1) {
    if (a.state !== 'ACTIVE') continue
    const list = alarmsByDev.get(a.device) ?? []
    list.push(a.severity)
    alarmsByDev.set(a.device, list)
  }
  assert.ok(
    [...alarmsByDev.values()].some((sevs) => sevs.includes('MINOR') && !sevs.includes('MAJOR') && !sevs.includes('CRITICAL')),
    'must include at least one MINOR-only device',
  )

  const res1 = resourcesAt(inv, T)
  const res2 = resourcesAt(inv, T)
  assert.deepEqual(res1, res2, 'resourcesAt must be deterministic')
  assert.equal(res1.length, 4)
  assert.ok(
    res1.some(
      (r) =>
        r.memory &&
        r.memory.used_bytes === null &&
        r.memory.free_bytes === null &&
        r.memory.utilization_pct === null &&
        typeof r.memory.reserved_bytes === 'number' &&
        r.memory.reserved_bytes > 0,
    ),
    'must include an EOS 4.28-style null memory device with non-zero reserved_bytes',
  )
  assert.ok(
    res1.some((r) => Array.isArray(r.node_memory) && r.node_memory.length > 0 && typeof r.node_memory[0].node === 'string'),
    'must include an IOS-XR-style device with node_memory',
  )

  const ntp1 = ntpAt(inv, T)
  const ntp2 = ntpAt(inv, T)
  assert.deepEqual(ntp1, ntp2, 'ntpAt must be deterministic')
  assert.equal(ntp1.length, 4)
  assert.ok(ntp1.some((n) => n.enabled === true && n.synchronized === true), 'must include synced NTP device')
  assert.ok(ntp1.some((n) => n.enabled === true && n.synchronized === false), 'must include unsynced NTP device')
  assert.ok(ntp1.some((n) => n.enabled === true && n.synchronized === null), 'must include Junos config-only NTP device')
  for (const n of ntp1) {
    if (n.system_peer !== null) {
      assert.ok(n.system_peer.startsWith('192.0.2.'), `system_peer must use RFC 5737 doc IP, got ${n.system_peer}`)
    }
    assert.ok(Array.isArray(n.servers) && n.servers.length > 0)
    for (const srv of n.servers) {
      assert.ok(srv.address.startsWith('192.0.2.'), `server address must use RFC 5737 doc IP, got ${srv.address}`)
    }
  }
})

test('test_model_extendedFields_emitsInterfacesOpticsFactsHardwareBfdAndBgp', () => {
  const sites = [
    {
      name: 'AMS1',
      ...site(4.9, [
        ['ams1-core-01', 'Core'],
        ['ams1-spine-01', 'Spine'],
        ['ams1-leaf-01', 'Leaf'],
        ['ams1-leaf-02', 'Leaf'],
        ['ams1-leaf-03', 'Leaf'],
      ], [
        { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-spine-01', 'Core1') },
        { id: '2', a: port('ams1-core-01', 'et-0/0/1'), b: circuit('CIR-1') },
        { id: '3', a: port('ams1-spine-01', 'Leaf1'), b: port('ams1-leaf-01', 'Ethernet49') },
        { id: '4', a: port('ams1-spine-01', 'Leaf2'), b: port('ams1-leaf-02', 'Ethernet49') },
        { id: '5', a: port('ams1-spine-01', 'Leaf3'), b: port('ams1-leaf-03', 'Ethernet49') },
      ]),
    },
    {
      name: 'FRA1',
      ...site(8.6, [['fra1-core-01', 'Core']], [
        { id: '6', a: circuit('CIR-1'), b: port('fra1-core-01', 'et-0/0/0') },
      ]),
    },
  ]
  const inv = buildInventory(sites)

  // Interfaces: cast rates, FCS, pause, and LACP fields
  const ifRows = [...inv.keys()].flatMap((d) => interfacesAt(inv, d, T))
  const liveIfs = ifRows.filter((r) => r.telemetry_state === 'LIVE')
  assert.ok(liveIfs.length > 0)
  for (const r of liveIfs) {
    assert.equal(typeof r.rx_fcs_errors, 'number')
    assert.equal(typeof r.rx_fcs_errors_rate, 'number')
    assert.equal(typeof r.rx_pause_packets, 'number')
    assert.equal(typeof r.tx_pause_packets, 'number')
    assert.equal(typeof r.rx_pause_pps, 'number')
    assert.equal(typeof r.tx_pause_pps, 'number')
    assert.equal(typeof r.rx_unicast_pps, 'number')
    assert.equal(typeof r.tx_unicast_pps, 'number')
    assert.equal(typeof r.rx_multicast_pps, 'number')
    assert.equal(typeof r.tx_multicast_pps, 'number')
    assert.equal(typeof r.rx_broadcast_pps, 'number')
    assert.equal(typeof r.tx_broadcast_pps, 'number')
  }
  const lacpIf = liveIfs.find((r) => r.lacp)
  assert.ok(lacpIf, 'at least one interface should carry LACP counters/flags')
  assert.equal(typeof lacpIf.lacp.lacp_errors, 'number')
  assert.equal(typeof lacpIf.lacp.actor_sync_transitions, 'number')
  assert.equal(typeof lacpIf.lacp.selected, 'boolean')
  assert.equal(typeof lacpIf.lacp.timeout, 'string')

  // Optics: DOM temp/voltage/FEC/fault/rx_cdr_lol
  const optics = opticsAt(inv, 'ams1-core-01', T)
  assert.ok(Array.isArray(optics) && optics.length > 0)
  assert.equal(opticsAt(inv, 'unknown-dev', T), null)
  for (const o of optics) {
    assert.equal(typeof o.temperature_c, 'number')
    assert.equal(typeof o.supply_voltage_v, 'number')
    assert.equal(typeof o.fec_mode, 'string')
    assert.equal(typeof o.fec_status, 'string')
    assert.equal(typeof o.fec_corrected_bits, 'number')
    assert.equal(typeof o.fec_uncorrectable_blocks, 'number')
    assert.equal(typeof o.fault_condition, 'boolean')
    assert.ok(Array.isArray(o.channels) && o.channels.length > 0)
    assert.equal(typeof o.channels[0].rx_cdr_lol, 'boolean')
  }

  // Device facts: clock_skew_seconds & last_config_change
  const facts = deviceFactsAt('ams1-core-01', T)
  assert.equal(typeof facts.clock_skew_seconds, 'number')
  assert.equal(typeof facts.last_config_change, 'string')

  // Hardware: PSU currents + HA/memory modules
  const hw = hardwareAt(inv, T)
  assert.ok(hw.length >= 5)
  for (const h of hw) {
    for (const p of h.psus) {
      assert.equal(typeof p.input_current_a, 'number')
      assert.equal(typeof p.output_current_a, 'number')
    }
    assert.ok(Array.isArray(h.modules) && h.modules.length > 0)
    for (const m of h.modules) {
      assert.equal(typeof m.firmware_version, 'string')
      assert.equal(typeof m.memory_available_bytes, 'number')
      assert.equal(typeof m.memory_utilized_bytes, 'number')
      assert.equal(typeof m.redundant_role, 'string')
      assert.equal(typeof m.switchover_ready, 'boolean')
      assert.equal(typeof m.equipment_mismatch, 'boolean')
    }
  }
  assert.ok(hw.some((h) => h.modules.some((m) => m.switchover_ready === false)), 'should showcase switchover_ready=false')
  assert.ok(hw.some((h) => h.modules.some((m) => m.equipment_mismatch === true)), 'should showcase equipment_mismatch=true')
  for (const h of hw) {
    assert.ok(Array.isArray(h.temp_sensors) && h.temp_sensors.length > 0)
    for (const ts of h.temp_sensors) {
      assert.equal(typeof ts.description, 'string')
      assert.ok(ts.description.length > 0)
      assert.equal(typeof ts.high_warn_c, 'number')
      assert.equal(typeof ts.high_alarm_c, 'number')
      assert.ok(ts.high_warn_c < ts.high_alarm_c, `expected high_warn_c < high_alarm_c on ${h.device}:${ts.name}`)
    }
  }
  assert.ok(
    hw.some((h) => h.temp_sensors.some((ts) => ts.instant_c >= ts.high_warn_c && ts.instant_c < ts.high_alarm_c)),
    'should showcase at least one warm-warning sensor threshold breach',
  )

  // BFD: timers & multiplier
  const bfd = bfdSessionsFor(sites, T)
  assert.ok(bfd.length > 0)
  for (const s of bfd) {
    assert.equal(typeof s.desired_min_tx_interval, 'number')
    assert.equal(typeof s.remote_min_rx_interval, 'number')
    assert.equal(typeof s.detection_multiplier, 'number')
  }

  // BGP: notification counters, queues, hold time
  const { bgpNeighbors } = bgpFor(sites)
  assert.ok(bgpNeighbors.length > 0)
  for (const n of bgpNeighbors) {
    assert.equal(typeof n.notifications_received, 'number')
    assert.equal(typeof n.notifications_sent, 'number')
    assert.equal(typeof n.queue_input, 'number')
    assert.equal(typeof n.queue_output, 'number')
    assert.equal(typeof n.negotiated_hold_time, 'number')
  }
  assert.ok(
    bgpNeighbors.some((n) => n.last_notification_error_code_received && n.last_notification_time_received),
    'should include last_notification_* fields on peers with received notifications',
  )
})

test('test_deviceFactsAt_catalogueModelGiven_isReported', () => {
  const f = deviceFactsAt('AMS1-spine-01', T_LIVE, { model: '7280CR3-32P4', manufacturer: 'Arista' })
  assert.equal(f.model, '7280CR3-32P4')
  assert.equal(f.description, '7280CR3-32P4')
  assert.equal(f.vendor, 'Arista')
})

test('test_deviceFactsAt_manyDevices_aboutOneInAHundredReportsAnotherModel', () => {
  const names = Array.from({ length: 2000 }, (_, i) => `SITE-leaf-${i}`)
  const drifted = names.map((n) => deviceFactsAt(n, T_LIVE, { model: 'X1' })).filter((f) => f.model !== 'X1')
  assert.ok(drifted.length >= 5 && drifted.length <= 40, String(drifted.length))
  assert.ok(drifted.every((f) => f.model === 'SIM-REPLACED-UNIT' && f.description === 'SIM-REPLACED-UNIT'))
})

test('test_deviceFactsAt_manyDevices_largeClockSkewIsRare', () => {
  const names = Array.from({ length: 2000 }, (_, i) => `SITE-leaf-${i}`)
  const skewed = names.map((n) => Math.abs(deviceFactsAt(n, T_LIVE).clock_skew_seconds)).filter((s) => s > 30)
  assert.ok(skewed.length >= 1 && skewed.length <= 40, String(skewed.length))
  assert.ok(skewed.every((s) => s >= 60)) // net3d's map alarms from 60 s
})

test('test_deviceFactsAt_noCatalogueData_keepsTheFallbackModel', () => {
  assert.equal(deviceFactsAt('AMS1-core-01', T_LIVE).model, 'PTX10001-36MR')
  const names = Array.from({ length: 2000 }, (_, i) => `SITE-leaf-${i}`)
  assert.ok(names.every((n) => deviceFactsAt(n, T_LIVE).model === 'DCS-7050SX3-48YC8'))
})

test('test_deviceMetaOf_siteDetails_mapsEachDeviceToItsCatalogueModel', () => {
  const s = site(0, [['L-leaf-1', 'Leaf'], ['L-leaf-2', 'Leaf']], [])
  Object.assign(s.detail.racks[0].devices[0], { model: 'X1', manufacturer: 'Arista' })
  assert.deepEqual(deviceMetaOf([s]).get('L-leaf-1'), { model: 'X1', manufacturer: 'Arista' })
  assert.equal(deviceMetaOf([s]).get('L-leaf-2').model, undefined)
})

test('test_eventsAt_healthJournal_emitsAlarmAndNtpWithRfc5737PeerIp', () => {
  const sites = [
    {
      name: 'AMS1',
      ...site(4.9, [
        ['ams1-leaf-01', 'Leaf'], // uncabled monitored device: must NOT receive events
        ['ams1-core-01', 'Core'],
        ['ams1-spine-01', 'Spine'],
      ], [
        { id: '1', a: port('ams1-spine-01', 'Core1'), b: port('ams1-core-01', 'spine1-1') },
        { id: '2', a: port('ams1-core-01', 'et-0/0/0'), b: circuit('CIR-1') },
      ]),
    },
    {
      name: 'FRA1',
      ...site(8.6, [['fra1-core-01', 'Core'], ['fra1-leaf-01', 'Leaf']], [
        { id: '3', a: circuit('CIR-1'), b: port('fra1-core-01', 'et-0/0/0') },
        { id: '4', a: port('fra1-core-01', 'et-0/0/1'), b: port('fra1-leaf-01', 'Ethernet49') },
      ]),
    },
  ]
  const inv = buildInventory(sites)
  const alarms = alarmsAt(inv, T)
  const ntp = ntpAt(inv, T)
  const page = eventsAt(sites, T)
  assert.ok(page.events.some((e) => e.type === 'bfd'), 'keeps existing bfd events')
  const alarmEvt = page.events.find((e) => e.type === 'alarm' && e.change === 'appeared')
  assert.ok(alarmEvt, 'includes alarm event')
  const peerEvt = page.events.find((e) => e.type === 'ntp' && e.field === 'system_peer')
  assert.ok(peerEvt, 'includes ntp system_peer event')
  assert.ok(peerEvt.from?.startsWith('192.0.2.') && peerEvt.to?.startsWith('192.0.2.'), 'uses RFC 5737 test IP')
  const syncEvt = page.events.find((e) => e.type === 'ntp' && e.field === 'synchronized')
  assert.ok(syncEvt, 'includes ntp synchronized event')

  for (const e of page.events) {
    if (e.type === 'alarm' || e.type === 'ntp') {
      assert.ok(inv.has(e.device), `event device ${e.device} must exist in inventory`)
    }
  }
  const majorAlarm = alarms.find((a) => a.state === 'ACTIVE' && a.severity === 'MAJOR')
  const unsyncedNtp = ntp.find((n) => n.synchronized === false)
  assert.equal(alarmEvt.device, majorAlarm.device, 'alarm event device matches MAJOR alarm device in alarmsAt(inv)')
  assert.equal(alarmEvt.neighbor_id, majorAlarm.id, 'alarm event id matches MAJOR alarm id in alarmsAt(inv)')
  assert.equal(syncEvt.device, unsyncedNtp.device, 'ntp synchronized event device matches unsynced device in ntpAt(inv)')

  // Custom monitoredRoles excludes non-matching roles just like buildInventory
  const coreOnlyPage = eventsAt(sites, T, new Set(['Core']))
  const coreOnlyInv = buildInventory(sites, new Set(['Core']))
  assert.equal(coreOnlyInv.has('ams1-spine-01'), false)
  for (const e of coreOnlyPage.events) {
    if (e.type === 'alarm' || e.type === 'ntp') {
      assert.ok(coreOnlyInv.has(e.device), `core-only event device ${e.device} must exist in core-only inventory`)
    }
  }
})

test('test_dataPlaneModels_qosPipelineForwarding_produceDeterministicNormalizedShapes', () => {
  const sites = [
    {
      name: 'AMS1',
      ...site(4.9, [['ams1-core-01', 'Core'], ['ams1-leaf-01', 'Leaf']], [
        { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-leaf-01', 'Ethernet49') },
      ]),
    },
  ]
  const inv = buildInventory(sites)
  const qos = qosAt(inv, T)
  assert.equal(qos.length, 2)
  assert.ok(qos.every((d) => Array.isArray(d.queues) && d.queues.length > 0 && d.telemetry_state === 'LIVE'))
  assert.ok(qos.some((d) => d.queues_with_drops > 0))

  const pipe = pipelineAt(inv, T)
  assert.equal(pipe.length, 2)
  assert.ok(pipe.every((d) => Array.isArray(d.components) && d.components.length > 0 && d.telemetry_state === 'LIVE'))
  assert.ok(pipe.every((d) => d.components[0].resources.every((r) => typeof r.utilization_pct === 'number')))

  const fwd = forwardingAt(inv, T)
  assert.equal(fwd.length, 2)
  assert.ok(fwd.every((d) => d.vrf_count >= 1 && Array.isArray(d.instances) && d.telemetry_state === 'LIVE'))
  const coreFwd = fwd.find((d) => d.device === 'ams1-core-01')
  assert.ok(coreFwd && typeof coreFwd.total_ipv4_entries === 'number' && coreFwd.total_ipv4_entries > 0)
  const leafFwd = fwd.find((d) => d.device === 'ams1-leaf-01')
  // Mirrors EOS/Junos VRF-only devices where route counts remain null
  assert.equal(leafFwd?.total_ipv4_entries, null)
})

test('test_qosAt_2400Devices_fewReportDrops', () => {
  const inv = new Map(Array.from({ length: 2400 }, (_, i) => [`ams1-leaf-${i}`, new Map([1, 2, 3, 4].map((n) => [`Ethernet${n}`, {}]))]))
  const dropping = qosAt(inv, T).filter((d) => d.total_dropped_pps > 0)
  assert.ok(dropping.length >= 1 && dropping.length < 2400 * 0.05, `${dropping.length} of 2400 devices report drops`)
  // every dropping device keeps a consistent row: drops counted on a queue, not only in the total
  assert.ok(dropping.every((d) => d.queues_with_drops > 0 && d.interfaces_with_drops > 0))
})

test('test_protocolsFor_spineLeaf_ospfFullAndRespectsOspfFlag', () => {
  const sites = [
    {
      name: 'AMS1',
      ...site(4.9, [
        ['ams1-core-01', 'Core'],
        ['ams1-spine-01', 'Spine'],
        ['ams1-leaf-01', 'Leaf'],
        ['ams1-leaf-02', 'Leaf'],
      ], [
        { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-spine-01', 'Core1') },
        { id: '2', a: port('ams1-spine-01', 'Leaf1'), b: port('ams1-leaf-01', 'Ethernet49') },
        { id: '3', a: port('ams1-spine-01', 'Leaf2'), b: port('ams1-leaf-02', 'Ethernet49') },
      ]),
    },
  ]

  const { ospfAdjacencies } = protocolsFor(sites, { lsdb: true, ospf: true })
  const spineToLeaf = ospfAdjacencies.filter((a) => a.device === 'ams1-spine-01' && a.interface === 'Leaf1')
  const leafToSpine = ospfAdjacencies.filter((a) => a.device === 'ams1-leaf-01' && a.interface === 'Ethernet49')
  assert.equal(spineToLeaf.length, 1)
  assert.equal(leafToSpine.length, 1)
  for (const adj of [...spineToLeaf, ...leafToSpine]) {
    assert.equal(adj.network_instance, 'default')
    assert.equal(adj.process, '1')
    assert.equal(adj.area, '0.0.0.0')
    assert.equal(adj.state, 'FULL')
    assert.equal(adj.priority, 1)
    assert.equal(adj.designated_router, '0.0.0.0')
    assert.equal(adj.backup_designated_router, '0.0.0.0')
    assert.equal(adj.telemetry_state, 'LIVE')
    assert.ok(adj.neighbor_router_id.startsWith('192.0.2.'))
    assert.ok(adj.neighbor_address.startsWith('192.0.2.'))
    assert.equal(typeof adj.up_since, 'string')
    assert.equal(typeof adj.last_update, 'string')
  }
  const coreToSpine = ospfAdjacencies.find((a) => a.device === 'ams1-core-01' && a.interface === 'et-0/0/0')
  assert.equal(coreToSpine?.network_instance, 'DEFAULT')

  // ospf: false emits zero OSPF adjacencies
  const disabled = protocolsFor(sites, { lsdb: true, ospf: false })
  assert.equal(disabled.ospfAdjacencies.length, 0)

  // Unmonitored Leaf does not emit Spine<->Leaf OSPF
  const coreSpineOnly = protocolsFor(sites, { lsdb: true, ospf: true }, new Set(['Core', 'Spine']))
  assert.equal(coreSpineOnly.ospfAdjacencies.some((a) => a.device === 'ams1-leaf-01' || a.interface === 'Leaf1'), false)
})

test('test_bgpFor_fabricSpineLeaf_emitsEvpnOverlayAndTenantVrfs', () => {
  const sites = [
    // Five sites so fabric BGP must not stop at the 4-site Core cap
    { name: 'AMS1', ...site(4.9, [['ams1-core-01', 'Core'], ['ams1-spine-01', 'Spine'], ['ams1-leaf-01', 'Leaf'], ['ams1-leaf-02', 'Leaf']], []) },
    { name: 'FRA1', ...site(8.6, [['fra1-core-01', 'Core']], []) },
    { name: 'LON1', ...site(0.0, [['lon1-core-01', 'Core']], []) },
    { name: 'PAR1', ...site(2.3, [['par1-core-01', 'Core']], []) },
    { name: 'ZRH1', ...site(8.5, [['zrh1-spine-01', 'Spine'], ['zrh1-leaf-01', 'Leaf'], ['zrh1-leaf-02', 'Leaf']], []) },
  ]

  const { bgpNeighbors, bgpPeerGroups } = bgpFor(sites)
  assert.ok(bgpNeighbors.every((n) => n.neighbor_address.startsWith('198.51.100.') || n.neighbor_address.startsWith('2001:db8:')))
  for (const n of bgpNeighbors) {
    assert.equal(typeof n.notifications_received, 'number')
    assert.equal(typeof n.queue_input, 'number')
    assert.equal(typeof n.negotiated_hold_time, 'number')
  }

  for (const prefix of ['ams1', 'zrh1']) {
    const spineEvpn = bgpNeighbors.filter((n) => n.device === `${prefix}-spine-01` && n.network_instance === 'default')
    const leafEvpn = bgpNeighbors.filter((n) => n.device === `${prefix}-leaf-01` && n.network_instance === 'default')
    assert.ok(spineEvpn.length >= 1, `${prefix} spine should have EVPN overlay BGP`)
    assert.ok(leafEvpn.length >= 1, `${prefix} leaf should have EVPN overlay BGP`)
    for (const n of [...spineEvpn, ...leafEvpn]) {
      assert.equal(n.peer_group, 'EVPN-OVERLAY-PEERS')
      assert.equal(n.peer_type, 'INTERNAL')
      assert.equal(n.local_as, 65100)
      assert.equal(n.peer_as, 65100)
      assert.equal(n.afi_safis.L2VPN_EVPN?.active, true)
      assert.equal(n.afi_safis.IPV4_UNICAST?.active, false)
    }

    const leafTenant = bgpNeighbors.filter(
      (n) => n.device.startsWith(`${prefix}-leaf-`) && (n.network_instance === 'TENANT-PROD' || n.network_instance === 'TENANT-DEV'),
    )
    assert.ok(leafTenant.some((n) => n.network_instance === 'TENANT-PROD'))
    assert.ok(leafTenant.some((n) => n.network_instance === 'TENANT-DEV'))
    assert.ok(leafTenant.some((n) => n.session_state === 'ACTIVE'), `${prefix} should include one non-ESTABLISHED tenant peer`)
    for (const n of leafTenant) {
      assert.equal(n.peer_group, 'TENANT-PEERS')
      assert.equal(n.afi_safis.IPV4_UNICAST?.active, true)
      assert.equal(n.afi_safis.L2VPN_EVPN?.active, false)
    }
  }

  // Fabric BGP never uses INET or *SCRUB* VRFs
  const fabricDevs = bgpNeighbors.filter((n) => !n.device.includes('core'))
  assert.ok(fabricDevs.length > 0)
  assert.equal(fabricDevs.some((n) => n.network_instance === 'INET' || n.network_instance.includes('SCRUB')), false)

  assert.ok(bgpPeerGroups.some((g) => g.peer_group === 'EVPN-OVERLAY-PEERS' && g.telemetry_state === 'LIVE'))
  assert.ok(bgpPeerGroups.some((g) => g.peer_group === 'TENANT-PEERS' && g.telemetry_state === 'LIVE'))
})

test('test_evpnAt_fabricSwitches_emitsNormalizedDtoWithSharedVnisAndEsiFault', () => {
  const inv = buildInventory([
    {
      name: 'AMS1',
      ...site(4.9, [
        ['ams1-core-01', 'Core'],
        ['ams1-spine-01', 'Spine'],
        ['ams1-leaf-01', 'Leaf'],
        ['ams1-leaf-02', 'Leaf'],
        ['ams1-oob-01', 'OOB'],
      ], [
        { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-spine-01', 'Core1') },
        { id: '2', a: port('ams1-spine-01', 'Leaf1'), b: port('ams1-leaf-01', 'Ethernet49') },
        { id: '3', a: port('ams1-spine-01', 'Leaf2'), b: port('ams1-leaf-02', 'Ethernet49') },
        { id: '4', a: port('ams1-leaf-01', 'mgmt0', '1000base-t'), b: port('ams1-oob-01', 'Leaf-1', '1000base-t') },
      ]),
    },
  ])

  const evpn1 = evpnAt(inv, T)
  const evpn2 = evpnAt(inv, T)
  assert.deepEqual(evpn1, evpn2)
  assert.deepEqual(evpn1.map((e) => e.device).sort(), ['ams1-leaf-01', 'ams1-leaf-02', 'ams1-spine-01'])

  const spine = evpn1.find((e) => e.device === 'ams1-spine-01')
  const leaf1 = evpn1.find((e) => e.device === 'ams1-leaf-01')
  const leaf2 = evpn1.find((e) => e.device === 'ams1-leaf-02')
  assert.deepEqual(spine.esis, [])
  assert.equal(spine.esi_count, 0)
  assert.equal(spine.esi_down_count, 0)

  for (const row of evpn1) {
    assert.equal(row.telemetry_state, 'LIVE')
    assert.equal(row.vxlan_enabled, true)
    assert.equal(row.evi_count, row.instances.length)
    assert.equal(row.l2_vni_count, row.instances.filter((i) => i.vlan !== null).length)
    assert.equal(row.l3_vni_count, row.instances.filter((i) => i.vrf !== null).length)
    assert.equal(row.esi_count, row.esis.length)
    assert.equal(row.esi_down_count, row.esis.filter((e) => e.oper_state !== 'UP').length)
    assert.equal(row.mac_count, null)
    assert.equal(row.ip_count, null)
    assert.equal(row.type2_routes, null)
    assert.equal(row.type3_routes, null)
    assert.equal(row.type5_routes, null)
    assert.ok(row.instances.some((i) => i.vni === 10100 && i.vlan === '100'))
    assert.ok(row.instances.some((i) => i.vni === 50001 && i.vrf === 'TENANT-PROD'))
  }

  assert.ok(leaf1.esis.length >= 1 && leaf2.esis.length >= 1)
  assert.equal(leaf1.esis[0].esi, leaf2.esis[0].esi, 'paired leaves share ESI')
  assert.match(leaf1.esis[0].esi, /^[0-9a-f]{2}(:[0-9a-f]{2}){9}$/)
  assert.equal(leaf1.esis[0].redundancy_mode, 'ALL_ACTIVE')
  assert.notEqual(leaf1.esis[0].designated_forwarder, leaf2.esis[0].designated_forwarder, 'DF vs NON-DF')
  assert.equal(evpn1.reduce((acc, e) => acc + e.esi_down_count, 0), 1, 'exactly one deterministic DOWN ESI when >= 3 fabric devices')

  // Edge cases: empty inventory & single fabric switch
  assert.deepEqual(evpnAt(new Map(), T), [])
  assert.deepEqual(vxlanAt(new Map(), T), [])
  const singleSpineInv = buildInventory([
    { name: 'POP1', ...site(0, [['pop1-core-01', 'Core'], ['pop1-spine-01', 'Spine']], [{ id: '1', a: port('pop1-core-01', 'et-0/0/0'), b: port('pop1-spine-01', 'Core1') }]) },
  ])
  const singleEvpn = evpnAt(singleSpineInv, T)
  const singleVxlan = vxlanAt(singleSpineInv, T)
  assert.equal(singleEvpn.length, 1)
  assert.equal(singleEvpn[0].esi_down_count, 0)
  assert.equal(singleVxlan.length, 1)
  assert.equal(singleVxlan[0].remote_vtep_count, 0)
  assert.equal(singleVxlan[0].vni_down_count, 0)
  const singleBgp = bgpFor([{ name: 'POP1', ...site(0, [['pop1-spine-01', 'Spine']], []) }])
  assert.ok(singleBgp.bgpNeighbors.some((n) => n.device === 'pop1-spine-01' && n.peer_group === 'EVPN-OVERLAY-PEERS'))
})

test('test_vxlanAt_fabricSwitches_emitsNormalizedDtoWithRfc5737Vteps', () => {
  const inv = buildInventory([
    {
      name: 'AMS1',
      ...site(4.9, [
        ['ams1-core-01', 'Core'],
        ['ams1-spine-01', 'Spine'],
        ['ams1-leaf-01', 'Leaf'],
        ['ams1-leaf-02', 'Leaf'],
        ['ams1-oob-01', 'OOB'],
      ], [
        { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-spine-01', 'Core1') },
        { id: '2', a: port('ams1-spine-01', 'Leaf1'), b: port('ams1-leaf-01', 'Ethernet49') },
        { id: '3', a: port('ams1-spine-01', 'Leaf2'), b: port('ams1-leaf-02', 'Ethernet49') },
        { id: '4', a: port('ams1-leaf-01', 'mgmt0', '1000base-t'), b: port('ams1-oob-01', 'Leaf-1', '1000base-t') },
      ]),
    },
  ])

  const vx1 = vxlanAt(inv, T)
  const vx2 = vxlanAt(inv, T)
  assert.deepEqual(vx1, vx2)
  assert.deepEqual(vx1.map((v) => v.device).sort(), ['ams1-leaf-01', 'ams1-leaf-02', 'ams1-spine-01'])

  for (const v of vx1) {
    assert.equal(v.telemetry_state, 'LIVE')
    assert.equal(v.interface, 'Vxlan1')
    assert.equal(v.oper_state, 'UP')
    assert.equal(v.admin_state, 'UP')
    assert.equal(v.source_interface, 'Loopback1')
    assert.ok(v.source_vtep.startsWith('192.0.2.'))
    assert.equal(v.udp_port, 4789)
    assert.equal(v.remote_vtep_count, v.remote_vteps.length)
    assert.ok(v.remote_vteps.length >= 1)
    assert.ok(v.remote_vteps.every((ip) => ip.startsWith('192.0.2.') && ip !== v.source_vtep))
    assert.equal(v.tunnels.length, 1)
    assert.equal(v.l2_vni_count, v.vnis.filter((x) => x.type === 'l2').length)
    assert.equal(v.l3_vni_count, v.vnis.filter((x) => x.type === 'l3').length)
    assert.equal(v.vni_down_count, v.vnis.filter((x) => x.oper_state !== 'UP').length)
    assert.ok(v.vnis.some((x) => x.vni === 10100 && x.type === 'l2' && x.vlan === '100' && x.flood_vtep_count === v.remote_vtep_count))
    assert.ok(v.vnis.some((x) => x.vni === 50002 && x.type === 'l3' && x.vrf === 'TENANT-DEV' && x.flood_vtep_count === null))
  }
  assert.equal(vx1.reduce((acc, v) => acc + v.vni_down_count, 0), 1, 'one deterministic DOWN VNI when >= 3 fabric devices')
})

test('test_vxlanAt_thousandsOfSwitches_answersQuickly', () => {
  const names = Array.from({ length: 5000 }, (_, i) => `S${i % 20}-leaf-${i}`)
  const inv = new Map(names.map((n) => [n, new Map()]))
  const started = performance.now()
  const rows = vxlanAt(inv, T)
  // net3d gives the simulator 2 s to answer a health check, and one thread answers everything
  assert.ok(performance.now() - started < 1_000, `${Math.round(performance.now() - started)} ms`)
  assert.ok(rows.every((r) => r.remote_vteps.length === 4 && !r.remote_vteps.includes(r.source_vtep)))
})

test('test_eventsAt_fabricDevices_emitsEvpnAndVxlanEventsOnlyForInventoryDevices', () => {
  const sites = [
    {
      name: 'AMS1',
      ...site(4.9, [
        ['ams1-leaf-01', 'Leaf'], // uncabled: must NOT receive events
        ['ams1-core-01', 'Core'],
        ['ams1-spine-01', 'Spine'],
        ['ams1-leaf-02', 'Leaf'],
      ], [
        { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-spine-01', 'Core1') },
        { id: '2', a: port('ams1-spine-01', 'Leaf2'), b: port('ams1-leaf-02', 'Ethernet49') },
      ]),
    },
  ]
  const inv = buildInventory(sites)
  const page = eventsAt(sites, T)
  const evpnEvt = page.events.find((e) => e.type === 'evpn')
  const vxlanEvt = page.events.find((e) => e.type === 'vxlan')
  assert.ok(evpnEvt, 'emits evpn event')
  assert.equal(evpnEvt.domain, 'evpn')
  assert.equal(evpnEvt.change, 'changed')
  assert.equal(evpnEvt.field, 'esi_df')
  assert.equal(evpnEvt.from, 'false')
  assert.equal(evpnEvt.to, 'true')
  assert.ok(inv.has(evpnEvt.device))

  assert.ok(vxlanEvt, 'emits vxlan event')
  assert.equal(vxlanEvt.domain, 'vxlan')
  assert.equal(vxlanEvt.interface, 'Vxlan1')
  assert.equal(vxlanEvt.change, 'appeared')
  assert.equal(vxlanEvt.field, 'vtep_appeared')
  assert.equal(vxlanEvt.to, '192.0.2.50')
  assert.ok(inv.has(vxlanEvt.device))

  const coreOnlyPage = eventsAt(sites, T, new Set(['Core']))
  assert.equal(coreOnlyPage.events.some((e) => e.type === 'evpn' || e.type === 'vxlan'), false)
})

test('test_isFabricSwitch_nrt1VsRouterTokens_handlesDatacenterCodesAndOrderInvariance', () => {
  assert.equal(isFabricSwitch('NRT1-spine-01'), true)
  assert.equal(isFabricSwitch('NRT1-SRV-01-leaf-01'), true)
  assert.equal(isFabricSwitch('AAA1-core-01'), false)
  assert.equal(isFabricSwitch('tls-core-1'), false)
  assert.equal(isFabricSwitch('par1-rt-01'), false)
  assert.equal(isFabricSwitch('fra1-pe-01'), false)
  assert.equal(isFabricSwitch('ams1-rr-01'), false)
  assert.equal(isFabricSwitch('ams1-oob-01'), false)

  const nrtSite = {
    name: 'NRT1',
    ...site(139.7, [
      ['NRT1-spine-01', 'Spine'],
      ['NRT1-SRV-01-leaf-01', 'Leaf'],
      ['NRT1-SRV-01-leaf-02', 'Leaf'],
      ['tls-core-1', 'Core'],
      ['par1-rt-01', 'Core'],
    ], [
      { id: '1', a: port('NRT1-spine-01', 'Leaf1'), b: port('NRT1-SRV-01-leaf-01', 'Ethernet1') },
      { id: '2', a: port('NRT1-spine-01', 'Leaf2'), b: port('NRT1-SRV-01-leaf-02', 'Ethernet1') },
      { id: '3', a: port('tls-core-1', 'et-0/0/0'), b: port('NRT1-spine-01', 'Core1') },
      { id: '4', a: port('par1-rt-01', 'et-0/0/0'), b: port('NRT1-spine-01', 'Core2') },
    ]),
  }
  const invA = buildInventory([nrtSite])
  // Reverse cable/rack order to verify evpnAt/vxlanAt output is invariant to discovery insertion order
  const nrtSiteReversed = {
    name: 'NRT1',
    ...site(139.7, [
      ['par1-rt-01', 'Core'],
      ['tls-core-1', 'Core'],
      ['NRT1-SRV-01-leaf-02', 'Leaf'],
      ['NRT1-SRV-01-leaf-01', 'Leaf'],
      ['NRT1-spine-01', 'Spine'],
    ], [
      { id: '4', a: port('par1-rt-01', 'et-0/0/0'), b: port('NRT1-spine-01', 'Core2') },
      { id: '3', a: port('tls-core-1', 'et-0/0/0'), b: port('NRT1-spine-01', 'Core1') },
      { id: '2', a: port('NRT1-spine-01', 'Leaf2'), b: port('NRT1-SRV-01-leaf-02', 'Ethernet1') },
      { id: '1', a: port('NRT1-spine-01', 'Leaf1'), b: port('NRT1-SRV-01-leaf-01', 'Ethernet1') },
    ]),
  }
  const invB = buildInventory([nrtSiteReversed])

  const evpnA = evpnAt(invA, T)
  const evpnB = evpnAt(invB, T)
  assert.deepEqual(evpnA.map((e) => e.device), ['NRT1-SRV-01-leaf-01', 'NRT1-SRV-01-leaf-02', 'NRT1-spine-01'])
  assert.deepEqual(evpnA, evpnB, 'evpnAt must be invariant to inventory insertion order')

  const vxA = vxlanAt(invA, T)
  const vxB = vxlanAt(invB, T)
  assert.deepEqual(vxA.map((v) => v.device), ['NRT1-SRV-01-leaf-01', 'NRT1-SRV-01-leaf-02', 'NRT1-spine-01'])
  assert.deepEqual(vxA, vxB, 'vxlanAt must be invariant to inventory insertion order')
})

test('test_protocolsFor_panelRoutedSpineLeaf_emitsOspfFullAndRespectsOspfFlag', () => {
  // Two-panel structured cabling (matches showcase/seed/seed.py: leaf -> rp Front/Rear -> xc Rear/Front -> spine)
  // plus a one-panel Spine <-> Core link to verify deduplication and Core-Spine DEFAULT VRF.
  const panelEnd = (deviceName, name, termType, pairedPort = null) => ({
    kind: 'device', name, deviceName, rackName: 'R1', ifaceType: null, termType, pairedPort,
  })
  const sites = [
    siteWithRacks(0, [
      rack('R1', [
        ['ams1-leaf-01', 'Leaf'],
        ['ams1-pp-01', 'Patch-panel'],
        ['ams1-xc-01', 'Patch-panel'],
        ['ams1-spine-01', 'Spine'],
        ['ams1-core-01', 'Core'],
      ]),
    ], [
      { id: '1', a: port('ams1-leaf-01', 'Ethernet1'), b: panelEnd('ams1-pp-01', 'Front1', 'front-port', 'Rear1') },
      { id: '2', a: panelEnd('ams1-pp-01', 'Rear1', 'rear-port', null), b: panelEnd('ams1-xc-01', 'Rear1', 'rear-port', null) },
      { id: '3', a: panelEnd('ams1-xc-01', 'Front1', 'front-port', 'Rear1'), b: port('ams1-spine-01', 'leaf1-1') },
      { id: '4', a: port('ams1-core-01', 'et-0/0/0'), b: panelEnd('ams1-xc-01', 'Front2', 'front-port', 'Rear2') },
      { id: '5', a: panelEnd('ams1-xc-01', 'Rear2', 'rear-port', 'Front2'), b: port('ams1-spine-01', 'Core1') },
    ]),
  ]

  const { links, ospfAdjacencies } = protocolsFor(sites, { lsdb: true, ospf: true })
  const slLinks = links.filter(
    (l) => (l.a.device === 'ams1-leaf-01' && l.b.device === 'ams1-spine-01') ||
      (l.a.device === 'ams1-spine-01' && l.b.device === 'ams1-leaf-01'),
  )
  assert.equal(slLinks.length, 1, 'panel-routed leaf-spine emits one confirmed link')

  const leafAdj = ospfAdjacencies.filter((a) => a.device === 'ams1-leaf-01' && a.interface === 'Ethernet1')
  const spineAdj = ospfAdjacencies.filter((a) => a.device === 'ams1-spine-01' && a.interface === 'leaf1-1')
  assert.equal(leafAdj.length, 1, 'leaf side of panel-routed uplink gets one OSPF FULL adjacency')
  assert.equal(spineAdj.length, 1, 'spine side of panel-routed uplink gets one OSPF FULL adjacency')
  assert.equal(leafAdj[0].network_instance, 'default')
  assert.equal(leafAdj[0].state, 'FULL')
  assert.equal(spineAdj[0].network_instance, 'default')
  assert.equal(spineAdj[0].state, 'FULL')

  const coreAdj = ospfAdjacencies.filter((a) => a.device === 'ams1-core-01' && a.interface === 'et-0/0/0')
  assert.equal(coreAdj.length, 1)
  assert.equal(coreAdj[0].network_instance, 'DEFAULT')

  const disabled = protocolsFor(sites, { lsdb: true, ospf: false })
  assert.equal(disabled.ospfAdjacencies.length, 0)
})

test('test_protocolsAndBgp_borderLeafRole_classifiedConsistently', () => {
  const roles = new Set(['Core', 'Spine', 'Leaf', 'Border-Leaf'])
  const sites = [
    {
      name: 'NRT1',
      ...site(139.7, [['NRT1-spine-01', 'Spine'], ['NRT1-blf-01', 'Border-Leaf']], [
        { id: '1', a: port('NRT1-spine-01', 'Leaf1'), b: port('NRT1-blf-01', 'Ethernet1') },
      ]),
    },
  ]
  const { ospfAdjacencies } = protocolsFor(sites, { lsdb: true, ospf: true }, roles)
  assert.equal(ospfAdjacencies.filter((a) => a.device === 'NRT1-blf-01').length, 1)
  const { bgpNeighbors } = bgpFor(sites, roles)
  assert.ok(bgpNeighbors.some((n) => n.device === 'NRT1-blf-01' && n.peer_group === 'EVPN-OVERLAY-PEERS'))
  assert.ok(bgpNeighbors.some((n) => n.device === 'NRT1-blf-01' && n.network_instance === 'TENANT-PROD'))
})

test('test_showcaseIsisAdjacencies_deterministicVariedUpSinceAndPeriodicFlap', () => {
  const sites = [
    siteWithRacks(4.9, [rack('R1', [['ams1-core-01', 'Core'], ['ams1-core-02', 'Core']])], [
      { id: 'c0', a: port('ams1-core-01', 'et-0/0/9'), b: port('ams1-core-02', 'et-0/0/9') },
      { id: 'c1', a: port('ams1-core-01', 'et-0/0/0'), b: circuit('CIR-AMS-FRA') },
      { id: 'c2', a: port('ams1-core-01', 'et-0/0/1'), b: circuit('CIR-AMS-LON') },
    ]),
    siteWithRacks(8.6, [rack('R1', [['fra1-core-01', 'Core']])], [
      { id: 'c3', a: circuit('CIR-AMS-FRA'), b: port('fra1-core-01', 'et-0/0/0') },
      { id: 'c4', a: port('fra1-core-01', 'et-0/0/1'), b: circuit('CIR-FRA-LON') },
    ]),
    siteWithRacks(0.0, [rack('R1', [['lon1-core-01', 'Core']])], [
      { id: 'c5', a: circuit('CIR-AMS-LON'), b: port('lon1-core-01', 'et-0/0/0') },
      { id: 'c6', a: circuit('CIR-FRA-LON'), b: port('lon1-core-01', 'et-0/0/1') },
      { id: 'c7', a: port('lon1-core-01', 'et-0/0/2'), b: circuit('CIR-LON-PAR') },
    ]),
    siteWithRacks(2.3, [rack('R1', [['par1-core-01', 'Core']])], [
      { id: 'c8', a: circuit('CIR-LON-PAR'), b: port('par1-core-01', 'et-0/0/0') },
    ]),
  ]

  const base = protocolsFor(sites, { lsdb: true, ospf: true }).isisAdjacencies
  const baseNoLsdb = protocolsFor(sites, { lsdb: false, ospf: true }).isisAdjacencies
  assert.equal(base.length, 10, '5 Core-to-Core links -> 10 directional adjacencies')
  assert.deepEqual(isisAdjacenciesAt([], T), [])

  // Deterministic static snapshot at nowMs = 0 (all UP)
  const atZeroA = isisAdjacenciesAt(base, 0)
  const atZeroB = isisAdjacenciesAt(base, 0)
  assert.deepEqual(atZeroA, atZeroB)
  assert.ok(atZeroA.every((a) => a.state === 'UP' && typeof a.up_since === 'string'))

  // Varied deterministic up_since ages (64d, 19d, 18h, 4h) relative to nowMs
  const atT = isisAdjacenciesAt(base, T)
  const expectedAges = [64 * 86_400_000, 19 * 86_400_000, 18 * 3_600_000, 4 * 3_600_000]
  const observedAges = new Set(atT.map((a) => T - Date.parse(a.up_since)))
  for (const age of expectedAges) {
    assert.ok(observedAges.has(age), `expected up_since age ${age} ms in ${[...observedAges]}`)
  }

  // Invariant to input ordering
  const atTReversed = isisAdjacenciesAt([...base].reverse(), T)
  const byEnd = (rows) => new Map(rows.map((r) => [`${r.device}|${r.interface}`, r]))
  for (const [k, row] of byEnd(atT)) {
    assert.deepEqual(byEnd(atTReversed).get(k), row)
  }

  // Periodic 30 s flap every 300 s: UP (0s, 239s) -> DOWN (240s, 269s) -> UP (270s) -> DOWN (550s)
  const atBefore = isisAdjacenciesAt(base, T + 239_000)
  const atDownStart = isisAdjacenciesAt(base, T + 240_000)
  const atDownEnd = isisAdjacenciesAt(base, T + 269_000)
  const atRecovered = isisAdjacenciesAt(base, T + 270_000)
  const atNextCycleDown = isisAdjacenciesAt(base, T + 300_000 + 250_000)

  assert.ok(atBefore.every((a) => a.state === 'UP' && typeof a.up_since === 'string'))
  const downStart = atDownStart.filter((a) => a.state === 'DOWN')
  const downEnd = atDownEnd.filter((a) => a.state === 'DOWN')
  const downNext = atNextCycleDown.filter((a) => a.state === 'DOWN')
  assert.equal(downStart.length, 2, 'exactly both ends of one designated circuit flap DOWN')
  assert.equal(downEnd.length, 2)
  assert.equal(downNext.length, 2)
  assert.ok(downStart.every((a) => a.up_since === null))
  // Designated circuit must be an inter-site Core-to-Core backbone circuit (not the intra-site ams1-core-01 <-> ams1-core-02 cable)
  const downDevices = downStart.map((a) => a.device).sort()
  assert.notDeepEqual(downDevices, ['ams1-core-01', 'ams1-core-02'])
  assert.deepEqual(downEnd.map((a) => a.device).sort(), downDevices)
  assert.deepEqual(downNext.map((a) => a.device).sort(), downDevices)
  // Both ends point to each other
  assert.equal(downStart[0].neighbor_hostname, downStart[1].device)
  assert.equal(downStart[1].neighbor_hostname, downStart[0].device)
  // Unrelated circuits stay UP throughout the flap window
  const upDuringFlap = atDownStart.filter((a) => a.state === 'UP')
  assert.equal(upDuringFlap.length, base.length - 2)
  assert.ok(upDuringFlap.every((a) => typeof a.up_since === 'string'))
  // Recovers back to UP at 270s
  assert.ok(atRecovered.every((a) => a.state === 'UP' && typeof a.up_since === 'string'))

  // Preserves lsdb: false null hostnames while flapping the exact same circuit and ages
  const noLsdbUp = isisAdjacenciesAt(baseNoLsdb, T)
  const noLsdbDown = isisAdjacenciesAt(baseNoLsdb, T + 250_000)
  assert.ok(noLsdbUp.every((a) => a.neighbor_hostname === null))
  assert.ok(noLsdbDown.every((a) => a.neighbor_hostname === null))
  const noLsdbDownEnds = noLsdbDown.filter((a) => a.state === 'DOWN').map((a) => `${a.device}|${a.interface}`).sort()
  const lsdbDownEnds = downStart.map((a) => `${a.device}|${a.interface}`).sort()
  assert.deepEqual(noLsdbDownEnds, lsdbDownEnds)
  for (let i = 0; i < base.length; i++) {
    assert.equal(noLsdbUp[i].up_since, atT[i].up_since)
  }

  // Does not mutate base input
  assert.ok(base.every((a) => a.state === 'UP' && a.up_since === '2026-01-01T00:00:00.000Z'))
})

// ─────────────────────────────────────────────────────────────────────────────
// Failure timetable
// ─────────────────────────────────────────────────────────────────────────────
const D = 86_400_000
const H = 3_600_000
const M = 60_000
const N = 60
const T0 = 20_000 * D // a UTC midnight
const ranksIn = (state, t) => Array.from({ length: N }, (_, r) => r).filter((r) => backboneLinkStateAt(r, N, t) === state)

test('test_backboneLinkStateAt_timeZeroAndBefore_allUp', () => {
  for (const t of [0, -1, -5 * D]) assert.equal(ranksIn('up', t).length, N)
})

test('test_backboneLinkStateAt_maintenance_oneCircuitAllDayAnotherTheNextDay', () => {
  for (const t of [T0, T0 + 3 * H, T0 + D - 1]) assert.deepEqual(ranksIn('maint', t), [20_000 % N])
  assert.deepEqual(ranksIn('maint', T0 + D + 3 * H), [20_001 % N])
})

test('test_backboneLinkStateAt_eightDays_onlyOneCircuitInFiveOrTheFlapperGoesDown', () => {
  for (let t = T0; t < T0 + 8 * D; t += 7 * M) {
    for (const r of ranksIn('down', t)) assert.ok(r % 5 === 0 || r === 1, `rank ${r}`)
  }
})

test('test_backboneLinkStateAt_longCut_lastsThreeDaysOutOfFour', () => {
  const slot = Math.ceil(T0 / (4 * D)) * 4 * D
  const downAt = (offset) => ranksIn('down', slot + offset).filter((r) => r !== 1)
  // 10 min into a 6 h slot no short outage runs, so what is down is the cut
  const [cut] = downAt(2 * D + 6 * H + 10 * M)
  assert.equal(cut % 5, 0)
  for (const offset of [0, D + 5 * M, 3 * D - 1]) assert.deepEqual(downAt(offset), [cut])
  assert.deepEqual(downAt(3 * D), [])
  assert.deepEqual(downAt(4 * D - 1).filter((r) => r === cut), [])
})

test('test_backboneLinkStateAt_shortOutage_startsAfter30MinAndLasts5To45Min', () => {
  const lengths = []
  for (let slot = Math.ceil(T0 / (4 * D)) * 4 * D + 3 * D; lengths.length < 12; slot += 4 * D) {
    for (let q = 0; q < 4; q++) { // the fourth day has no long cut
      const start = slot + q * 6 * H
      const down = (min) => ranksIn('down', start + min * M + 90_000).filter((r) => r !== 1)
      assert.deepEqual(down(27), [])
      let min = 30
      while (down(min).length) min++
      lengths.push(min - 30)
    }
  }
  for (const len of lengths) assert.ok(len <= 45, `${len} min`)
  assert.ok(lengths.filter((len) => len >= 3).length >= 10, String(lengths)) // the rest fell on a circuit in maintenance
})

test('test_backboneLinkStateAt_flapper_dropsOneMinuteEveryHalfHour', () => {
  const t = T0 + 2 * D + 30 * M // rank 1 is not in maintenance on this day
  assert.equal(backboneLinkStateAt(1, N, t - 1), 'up')
  assert.equal(backboneLinkStateAt(1, N, t + 30_000), 'down')
  assert.equal(backboneLinkStateAt(1, N, t + 90_000), 'up')
})

test('test_backboneLinkStateAt_maintenanceDuringAnOutage_maintenanceWins', () => {
  for (let d = 0; d < N; d++) {
    const t = T0 + d * D + 30_000 // inside the flapper's down minute
    assert.equal(backboneLinkStateAt((20_000 + d) % N, N, t), 'maint')
  }
})

test('test_backboneChangePoints_twoDays_nothingMovesBetweenThem', () => {
  const pts = backboneChangePoints(T0, T0 + 2 * D)
  assert.deepEqual(pts, [...new Set(pts)].sort((a, b) => a - b))
  assert.ok(pts[0] >= T0 && pts.at(-1) <= T0 + 2 * D)
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let r = 0; r < N; r++) assert.equal(backboneLinkStateAt(r, N, pts[i]), backboneLinkStateAt(r, N, pts[i + 1] - 1))
  }
})

test('test_circuitRanks_inventory_followsTheSortedCircuitIds', () => {
  const inv = buildInventory([...BGP_SITES].reverse())
  assert.deepEqual([...circuitRanks(inv)], [['CIR-0', 0], ['CIR-1', 1], ['CIR-2', 2], ['CIR-3', 3]])
})

// The four circuits of BGP_SITES on the timetable, as the simulator applies it
const timetable = (inv, tMs) => (device, name) => {
  const ranks = circuitRanks(inv)
  const cid = inv.get(device)?.get(name)?.cid
  return cid ? backboneLinkStateAt(ranks.get(cid), ranks.size, tMs) : 'up'
}
const bothEndsAt = (tMs) => {
  const inv = buildInventory(BGP_SITES)
  // CIR-1 (rank 1, the flapper) runs from FRA1 to AMS1
  return [['FRA1-core-01', 'et-0/0/0'], ['AMS1-core-01', 'et-0/0/1']].map(([d, i]) =>
    interfacesAt(inv, d, tMs, timetable(inv, tMs)).find((r) => r.interface === i))
}

test('test_interfacesAt_circuitDown_bothPortsDownWithoutTrafficThenBack', () => {
  const t = T0 + 30 * M // day 20 000: rank 0 of 4 is in maintenance, rank 1 is not
  for (const r of bothEndsAt(t + 30_000)) {
    assert.equal(r.oper_state, 'DOWN')
    assert.equal(r.admin_state, 'UP')
    for (const [k, v] of Object.entries(r)) if (/_(bps|pps|rate)$/.test(k) && k !== 'capacity_bps') assert.equal(v, 0, k)
  }
  for (const r of bothEndsAt(t + 150_000)) {
    assert.equal(r.oper_state, 'UP')
    assert.ok(r.rx_bps > 0 && r.tx_bps > 0)
  }
})

test('test_interfacesAt_circuitInMaintenance_bothPortsAdminDown', () => {
  for (const r of bothEndsAt(T0 + D + 5 * H)) {
    assert.equal(r.admin_state, 'DOWN')
    assert.equal(r.oper_state, 'DOWN')
    assert.equal(r.rx_bps, 0)
  }
})

test('test_isisAdjacenciesAt_circuitDownOrInMaintenance_adjacencyDownOnBothEnds', () => {
  const inv = buildInventory(BGP_SITES)
  const base = protocolsFor(BGP_SITES, { lsdb: true, ospf: true }).isisAdjacencies
  for (const t of [T0 + 30 * M + 30_000, T0 + D + 5 * H]) {
    const rows = isisAdjacenciesAt(base, t, timetable(inv, t))
    const cir1 = rows.filter((a) => ['FRA1-core-01|et-0/0/0.0', 'AMS1-core-01|et-0/0/1.0'].includes(`${a.device}|${a.interface}`))
    assert.deepEqual(cir1.map((a) => [a.state, a.up_since]), [['DOWN', null], ['DOWN', null]])
    assert.ok(rows.some((a) => a.state === 'UP'))
  }
})

test('test_occasionalErrorsAt_rank2_threeErrorsAtEachFullHour', () => {
  const hour = Date.UTC(2026, 11, 24, 12)
  const before = occasionalErrorsAt(2, hour - 1)
  const start = occasionalErrorsAt(2, hour)
  assert.equal(start.count - before.count, 3)
  assert.equal(start.rate, 0.3)
  assert.deepEqual(occasionalErrorsAt(2, hour + 10_000), { count: start.count, rate: 0 })
  assert.deepEqual(occasionalErrorsAt(1, hour), { count: 0, rate: 0 })
  assert.deepEqual(occasionalErrorsAt(undefined, hour), { count: 0, rate: 0 })
})

test('test_interfacesAt_occasionalErrors_addToThePortCounters', () => {
  const inv = buildInventory(BGP_SITES)
  const plain = interfacesAt(inv, EDGE_ROUTER, T_LIVE)[0]
  const erring = interfacesAt(inv, EDGE_ROUTER, T_LIVE, undefined, () => ({ count: 3, rate: 0.3 }))[0]
  assert.equal(erring.rx_errors, plain.rx_errors + 3)
  assert.equal(erring.rx_errors_rate, 0.3)
})

const coreFirstInv = buildInventory([site(4.9, [['ams1-core-01', 'Core'], ['ams1-core-02', 'Core'], ['ams1-core-03', 'Core'], ['ams1-leaf-01', 'Leaf']], [
  { id: '1', a: port('ams1-core-01', 'et-0/0/0'), b: port('ams1-core-02', 'et-0/0/0') },
  { id: '2', a: port('ams1-core-02', 'et-0/0/1'), b: port('ams1-core-03', 'et-0/0/0') },
  { id: '3', a: port('ams1-core-03', 'et-0/0/1'), b: port('ams1-leaf-01', 'Ethernet49') },
])])

const leafFirstInv = buildInventory([site(4.9, [['ams1-leaf-01', 'Leaf'], ['ams1-core-01', 'Core'], ['ams1-leaf-02', 'Leaf']], [
  { id: '1', a: port('ams1-leaf-01', 'Ethernet49'), b: port('ams1-core-01', 'et-0/0/0') },
  { id: '2', a: port('ams1-core-01', 'et-0/0/1'), b: port('ams1-leaf-02', 'Ethernet49') },
])])

const onlyDevice = 'ams1-leaf-01'
const oneDeviceInv = buildInventory([site(4.9, [[onlyDevice, 'Leaf']], [
  { id: '1', a: port(onlyDevice, 'Ethernet1'), b: port(onlyDevice, 'Ethernet2') },
])])

test('test_alarmsAt_coreRouters_neverGetAristaOrXrNames', () => {
  assert.deepEqual([...coreFirstInv.keys()].slice(0, 3), ['ams1-core-01', 'ams1-core-02', 'ams1-core-03'])
  for (const a of alarmsAt(coreFirstInv, T).filter((a) => isCoreDevice(a.device))) {
    assert.doesNotMatch(a.resource, /^(Ethernet|PowerSupply|TempSensor|0\/)/, `${a.device}: ${a.resource}`)
    assert.doesNotMatch(a.id, /^0\/RP0/)
  }
})

test('test_alarmsAt_opticAlarm_namesAPortTheDeviceHas', () => {
  const optic = alarmsAt(coreFirstInv, T).find((a) => a.id === 'CHASSIS:OPTIC_WARN')
  assert.ok(coreFirstInv.get(optic.device).has(optic.resource))
})

test('test_alarmsAt_fabricSwitchSupplyAlarm_usesAristaSupplyName', () => {
  assert.equal([...leafFirstInv.keys()][0], 'ams1-leaf-01')
  assert.equal(alarmsAt(leafFirstInv, T)[0].resource, 'PowerSupply1')
})

test('test_alarmsAt_fabricSwitchTempAlarm_usesAristaSensorName', () => {
  assert.equal([...leafFirstInv.keys()][2], 'ams1-leaf-02')
  assert.equal(alarmsAt(leafFirstInv, T).find((a) => a.id === 'CHASSIS:TEMP_RESOLVED').resource, 'TempSensor1')
})

test('test_alarmsAt_singleDeviceInventory_returnsOnlyThatDevice', () => {
  const alarms = alarmsAt(oneDeviceInv, T)
  assert.ok(alarms.length > 0)
  assert.ok(alarms.every((a) => a.device === onlyDevice))
})
