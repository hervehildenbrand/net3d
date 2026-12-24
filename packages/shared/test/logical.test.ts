import { describe, expect, test } from 'vitest'
import {
  baseInterface,
  canonicalPortName,
  safeName,
  classifyTier,
  sotLinks,
  factCable,
  resolvePlacement,
  isLayerDown,
  isLayerStaleOnly,
  isBackboneHiddenDevice,
  isExpectedAsymmetricIsisPair,
  backboneDrawGraph,
  type LogicalGraph,
  type LogicalNode,
  type LogicalEdge,
} from '../src/logical'
import { DEFAULT_ROWS, type LogicalRulesInput } from '../src/logicalrules'
import type { TraceCable } from '../src/cabletrace'
import type {
  SiteFabricIndex,
  SiteFabricIndexDevice,
  SiteFabricIndexEsi,
  SiteFabricIndexEsiMember,
  SiteFabricIndexVni,
  SiteFabricIndexVrf,
} from '../src/index'

describe('baseInterface', () => {
  test('test_baseInterface_junosUnit_stripsSuffix', () => {
    expect(baseInterface('et-0/0/0.0')).toBe('et-0/0/0')
    expect(baseInterface('xe-1/2/3.100')).toBe('xe-1/2/3')
    expect(baseInterface('ge-0/0/0.999')).toBe('ge-0/0/0')
    // no unit suffix -> unchanged
    expect(baseInterface('et-0/0/0')).toBe('et-0/0/0')
    expect(baseInterface('Ethernet1/1')).toBe('Ethernet1/1')
  })

  test('test_canonicalPortName_caseUnitAndEosLane1_normalizedWithoutBreakingJunos', () => {
    expect(canonicalPortName('ethernet49')).toBe('ethernet49')
    expect(canonicalPortName('Ethernet49/1')).toBe('ethernet49')
    expect(canonicalPortName('Ethernet13')).toBe('ethernet13')
    expect(canonicalPortName('ethernet13')).toBe('ethernet13')
    // Modular 3-part EOS ports stay intact and idempotent (case-normalized only)
    expect(canonicalPortName('Ethernet2/1/1')).toBe('ethernet2/1/1')
    expect(canonicalPortName('ethernet2/1/1')).toBe('ethernet2/1/1')
    expect(canonicalPortName('Ethernet4/12/2')).toBe('ethernet4/12/2')
    // Idempotency
    for (const p of ['Ethernet49/1', 'Ethernet2/1/1', 'et-0/0/1.0', 'Gi1/0/1']) {
      expect(canonicalPortName(canonicalPortName(p))).toBe(canonicalPortName(p))
    }
    // Junos / Cisco port numbers ending in /1 are NOT stripped
    expect(canonicalPortName('et-0/0/1.0')).toBe('et-0/0/1')
    expect(canonicalPortName('xe-0/0/1')).toBe('xe-0/0/1')
    expect(canonicalPortName('Gi1/0/1')).toBe('gi1/0/1')
  })
})

describe('safeName', () => {
  test('test_safeName_ipv4Anywhere_returnsNull', () => {
    // exact addresses
    expect(safeName('192.0.2.1')).toBeNull()
    expect(safeName('198.51.100.254')).toBeNull()
    expect(safeName('203.0.113.0')).toBeNull()
    // embedded in larger string
    expect(safeName('device-192.0.2.1.example.net')).toBeNull()
    expect(safeName('prefix-192.0.2.40-suffix')).toBeNull()
    // safe names pass through
    expect(safeName('edge-router-1')).toBe('edge-router-1')
    expect(safeName('site-a-leaf-01')).toBe('site-a-leaf-01')
    // null in, null out
    expect(safeName(null)).toBeNull()
  })

  test('test_safeName_ipv6OrMac_returnsNull', () => {
    // IPv6 (colon-separated hex)
    expect(safeName('2001:db8::1')).toBeNull()
    expect(safeName('fe80::1')).toBeNull()
    expect(safeName('::1')).toBeNull()
    // MAC colon notation
    expect(safeName('00:11:22:33:44:55')).toBeNull()
    expect(safeName('aa:bb:cc:dd:ee:ff')).toBeNull()
    // MAC dash notation
    expect(safeName('00-11-22-33-44-55')).toBeNull()
    expect(safeName('AA-BB-CC-DD-EE-FF')).toBeNull()
    // MAC dotted-quad-of-hex notation (Cisco-style)
    expect(safeName('0011.2233.4455')).toBeNull()
    expect(safeName('aabb.ccdd.eeff')).toBeNull()
    // safe: colons in port names are fine when not hex pattern
    expect(safeName('Ethernet1:1')).toBe('Ethernet1:1')
  })
})

describe('classifyTier', () => {
  test('test_classifyTier_showcaseAndFixtureRoles_expectedTiers', () => {
    // Showcase roles (from seed.py ROLE_COLORS)
    expect(classifyTier('spine', false)).toBe('spine')
    expect(classifyTier('Spine', false)).toBe('spine')  // case-insensitive
    expect(classifyTier('leaf', false)).toBe('leaf')
    expect(classifyTier('Leaf', false)).toBe('leaf')
    expect(classifyTier('core', false)).toBe('core')
    expect(classifyTier('Core', false)).toBe('core')
    expect(classifyTier('oob', false)).toBe('leaf')
    expect(classifyTier('server', false)).toBe('end')
    expect(classifyTier('patch-panel', false)).toBe('end')

    // Generic fixture roles
    expect(classifyTier('access', false)).toBe('leaf')
    expect(classifyTier('switch', false)).toBe('leaf')
    expect(classifyTier('router', false)).toBe('core')
    expect(classifyTier('edge', false)).toBe('core')
    expect(classifyTier('border', false)).toBe('core')
    expect(classifyTier('firewall', false)).toBe('leaf')
  })

  // Role names as snake_case composites that
  // match several patterns at once, so the table order decides each of them.
  test.each([
    ['router_core', 'core'],
    ['switch_border_leaf', 'core'], // border before leaf/switch
    ['Border Router', 'core'],
    ['switch_border_spine', 'core'], // border before spine
    ['switch_spine', 'spine'],
    ['switch_leaf', 'leaf'],
    ['switch_blade', 'leaf'],
    ['switch_san', 'leaf'],
    ['switch_backup', 'leaf'],
    ['switch_oob_console', 'leaf'],
    ['switch_oob_agg', 'leaf'],
    ['switch_oob_power', 'leaf'],
    ['switch_tor_oob', 'leaf'],
    ['router_oob', 'leaf'], // oob before router
    ['firewall_oob', 'leaf'],
    ['firewall_dmz', 'leaf'],
    ['firewall_internet', 'leaf'],
    ['firewall_vpn', 'leaf'],
    ['firewall-edge', 'leaf'], // firewall before edge
    ['Border Firewall', 'leaf'], // firewall before border
    ['console_server', 'end'],
    ['pdu', 'end'],
  ] as const)('test_classifyTier_%s_%s', (role, tier) => {
    expect(classifyTier(role, false)).toBe(tier)
    // An IGP adjacency only decides roles the table does not know
    if (tier !== 'end') expect(classifyTier(role, true)).toBe(tier)
  })

  test('test_classifyTier_monitorAndStorage_end', () => {
    // 'monitor' and 'storage' must NOT match the leaf regex (which uses word-bounded 'tor')
    expect(classifyTier('monitor', false)).toBe('end')
    expect(classifyTier('storage', false)).toBe('end')
    expect(classifyTier('storage-server', false)).toBe('end')
    // 'tor' as standalone word IS leaf
    expect(classifyTier('tor', false)).toBe('leaf')
    expect(classifyTier('tor-01', false)).toBe('leaf')
    expect(classifyTier('dc1-tor', false)).toBe('leaf')
    expect(classifyTier('dc1-tor-01', false)).toBe('leaf')
  })

  test('test_classifyTier_unknownRoleWithIgp_core', () => {
    // Unknown role without IGP is end
    expect(classifyTier('database', false)).toBe('end')
    expect(classifyTier('unknown-thing', false)).toBe('end')
    // Unknown role with IGP is core
    expect(classifyTier('database', true)).toBe('core')
    expect(classifyTier('unknown-thing', true)).toBe('core')
    // Named roles still win over hasIgp
    expect(classifyTier('leaf', true)).toBe('leaf')
    expect(classifyTier('spine', true)).toBe('spine')
  })
})

describe('resolvePlacement', () => {
  // Roles from the tier-rules table, paired with hasIgp values
  test.each([
    ['router_core', false, 'core'],
    ['router_core', true, 'core'],
    ['switch_border_leaf', false, 'core'],
    ['switch_border_leaf', true, 'core'],
    ['switch_spine', false, 'spine'],
    ['switch_spine', true, 'spine'],
    ['switch_leaf', false, 'leaf'],
    ['switch_leaf', true, 'leaf'],
    ['switch_blade', false, 'leaf'],
    ['switch_san', false, 'leaf'],
    ['switch_tor_oob', false, 'leaf'],
    ['firewall_dmz', false, 'leaf'],
    ['firewall_internet', false, 'leaf'],
    ['console_server', false, 'end'],
    ['pdu', false, 'end'],
  ] as const)('test_resolvePlacement_noRules_sameTierAsClassifyTier_%s_%s', (role, hasIgp, tier) => {
    const place = resolvePlacement(role, hasIgp, null)
    expect(place.tier).toBe(classifyTier(role, hasIgp))
    expect(place.saved).toBe(false)
    // Check the mapping: core -> {to: 'core'}, spine -> {to: 'spine'}, leaf -> 'rack', end -> 'count'
    if (tier === 'core') expect(place.to).toBe('core')
    else if (tier === 'spine') expect(place.to).toBe('spine')
    else if (tier === 'leaf') expect(place.to).toBe('rack')
    else expect(place.to).toBe('count')
  })

  test('test_resolvePlacement_defaultRowsNoRoles_sameAsNoRules', () => {
    const defaultDoc: LogicalRulesInput = { rows: DEFAULT_ROWS, roles: {} }
    const roles = ['switch_spine', 'switch_leaf', 'console_server', 'router_core']
    for (const role of roles) {
      for (const hasIgp of [false, true]) {
        const withNull = resolvePlacement(role, hasIgp, null)
        const withDefault = resolvePlacement(role, hasIgp, defaultDoc)
        expect(withDefault).toEqual(withNull)
      }
    }
  })

  test('test_resolvePlacement_savedCustomRow_coreTierSaved', () => {
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'border', label: 'border leafs' }],
      roles: { switch_border_leaf: 'border' },
    }
    const place = resolvePlacement('switch_border_leaf', false, rules)
    expect(place.to).toBe('border')
    expect(place.tier).toBe('core')
    expect(place.saved).toBe(true)
  })

  test('test_resolvePlacement_savedSpineRow_spineTier', () => {
    // Moving a core-tier role to the spine row gives spine tier
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { router_core: 'spine' },
    }
    const place = resolvePlacement('router_core', false, rules)
    expect(place.to).toBe('spine')
    expect(place.tier).toBe('spine')
    expect(place.saved).toBe(true)
  })

  test('test_resolvePlacement_savedRack_leafTier', () => {
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { firewall_dmz: 'rack' },
    }
    const place = resolvePlacement('firewall_dmz', false, rules)
    expect(place.to).toBe('rack')
    expect(place.tier).toBe('leaf')
    expect(place.saved).toBe(true)
  })

  test('test_resolvePlacement_savedCount_endTier', () => {
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { switch_tor_oob: 'count' },
    }
    const place = resolvePlacement('switch_tor_oob', false, rules)
    expect(place.to).toBe('count')
    expect(place.tier).toBe('end')
    expect(place.saved).toBe(true)
  })

  test('test_resolvePlacement_ruleNamesRemovedRow_fallsBackToTableNotSaved', () => {
    // A rule that names a row no longer in the document falls back to the built-in table
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS, // no 'border' row
      roles: { switch_border_leaf: 'border' }, // rule points to missing row
    }
    const place = resolvePlacement('switch_border_leaf', false, rules)
    // Falls back to table: border roles go to core
    expect(place.tier).toBe('core')
    expect(place.to).toBe('core')
    expect(place.saved).toBe(false)
  })

  test('test_resolvePlacement_ruleIsExactAndCaseSensitive_otherRolesUntouched', () => {
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { switch_leaf: 'spine' },
    }
    // Exact match: switch_leaf moves
    expect(resolvePlacement('switch_leaf', false, rules).to).toBe('spine')
    // Case differs: Switch_Leaf uses table
    expect(resolvePlacement('Switch_Leaf', false, rules).to).toBe('rack')
    // Other roles untouched
    expect(resolvePlacement('switch_spine', false, rules).to).toBe('spine')
    expect(resolvePlacement('switch_spine', false, rules).saved).toBe(false)
  })

  test('test_resolvePlacement_savedRule_beatsIgpFallback', () => {
    // Unknown role 'database' with IGP would normally be core, but rule says count
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { database: 'count' },
    }
    const placeWithRule = resolvePlacement('database', true, rules)
    expect(placeWithRule.to).toBe('count')
    expect(placeWithRule.tier).toBe('end')
    expect(placeWithRule.saved).toBe(true)
    // Without the rule, IGP fallback kicks in
    const placeNoRule = resolvePlacement('database', true, null)
    expect(placeNoRule.tier).toBe('core')
    expect(placeNoRule.saved).toBe(false)
  })

  test('test_resolvePlacement_roleNamedConstructor_usesTable', () => {
    // Ensure Object.hasOwn is used, not 'in' or direct property access
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: {},
    }
    // 'constructor' is a built-in property on Object.prototype
    const place = resolvePlacement('constructor', false, rules)
    // No table match, no IGP -> end
    expect(place.tier).toBe('end')
    expect(place.to).toBe('count')
    expect(place.saved).toBe(false)
  })
})

// Test fixture helpers for cables
const iface = (dev: string, name: string, rack = 'R1'): NonNullable<TraceCable['a']> => ({
  kind: 'device', name, deviceName: dev, rackName: rack, termType: 'interface',
})
const front = (dev: string, name: string, rear: string, rack = 'R1'): NonNullable<TraceCable['a']> => ({
  kind: 'device', name, deviceName: dev, rackName: rack, termType: 'front-port', pairedPort: rear,
})
const rear = (dev: string, name: string, front_: string, rack = 'R1'): NonNullable<TraceCable['a']> => ({
  kind: 'device', name, deviceName: dev, rackName: rack, termType: 'rear-port', pairedPort: front_,
})
const power = (name: string, rack = 'R1'): NonNullable<TraceCable['a']> => ({
  kind: 'powerfeed', name, deviceName: null, rackName: rack,
})
const circuit = (name: string): NonNullable<TraceCable['a']> => ({
  kind: 'circuit', name, deviceName: null, rackName: null,
})

describe('sotLinks', () => {
  test('test_sotLinks_panelRouted_stableIdAcrossInputOrder', () => {
    // Panel-routed link id must not change based on input array order
    // (callers rely on stable member ids)
    const cables_order1: TraceCable[] = [
      { id: 'c1', a: iface('edge-router-1', 'et-0/0/0'), b: front('panel-01', 'P1', 'R1') },
      { id: 'c2', a: rear('panel-01', 'R1', 'P1'), b: iface('spine-01', 'Ethernet1/1') },
    ]
    const cables_order2: TraceCable[] = [
      { id: 'c2', a: rear('panel-01', 'R1', 'P1'), b: iface('spine-01', 'Ethernet1/1') },
      { id: 'c1', a: iface('edge-router-1', 'et-0/0/0'), b: front('panel-01', 'P1', 'R1') },
    ]
    const links1 = sotLinks(cables_order1)
    const links2 = sotLinks(cables_order2)
    expect(links1).toHaveLength(1)
    expect(links2).toHaveLength(1)
    // Both orderings must yield identical id
    expect(links1[0]!.id).toBe(links2[0]!.id)
    // And identical endpoints (a/b)
    expect(links1[0]!.a).toEqual(links2[0]!.a)
    expect(links1[0]!.b).toEqual(links2[0]!.b)
  })

  test('test_sotLinks_directCable_oneLink', () => {
    // Direct interface<->interface cable yields one link
    const cables: TraceCable[] = [
      { id: 'c1', a: iface('edge-router-1', 'et-0/0/0'), b: iface('spine-01', 'Ethernet1/1') },
    ]
    const links = sotLinks(cables)
    expect(links).toHaveLength(1)
    expect(links[0]).toEqual({
      id: 'c1',
      a: { deviceName: 'edge-router-1', name: 'et-0/0/0' },
      b: { deviceName: 'spine-01', name: 'Ethernet1/1' },
    })
  })

  test('test_sotLinks_panelRouted_joinsInterfaces', () => {
    // Cable through patch panel: interface -> front -> rear -> interface
    // Should collapse to one link between the two interfaces
    const cables: TraceCable[] = [
      { id: 'c1', a: iface('edge-router-1', 'et-0/0/0'), b: front('panel-01', 'P1', 'R1') },
      { id: 'c2', a: rear('panel-01', 'R1', 'P1'), b: iface('spine-01', 'Ethernet1/1') },
    ]
    const links = sotLinks(cables)
    expect(links).toHaveLength(1)
    // id must be deterministic - use first cable's id for consistency
    expect(links[0]!.a).toEqual({ deviceName: 'edge-router-1', name: 'et-0/0/0' })
    expect(links[0]!.b).toEqual({ deviceName: 'spine-01', name: 'Ethernet1/1' })
  })

  test('test_sotLinks_incompleteTrace_omitted', () => {
    // Incomplete trace (dangling cable, no far interface) should be omitted
    const cables: TraceCable[] = [
      { id: 'c1', a: iface('edge-router-1', 'et-0/0/0'), b: front('panel-01', 'P1', 'R1') },
      // No cable from rear port - incomplete trace
    ]
    const links = sotLinks(cables)
    expect(links).toHaveLength(0)
  })

  test('test_sotLinks_powerAndCircuitEnds_omitted', () => {
    // Power and circuit terminations should not yield links
    const cables: TraceCable[] = [
      { id: 'c1', a: iface('edge-router-1', 'et-0/0/0'), b: power('PDU-A-1') },
      { id: 'c2', a: iface('edge-router-1', 'et-0/0/1'), b: circuit('CID-001') },
      // Direct cable for comparison - this one should still work
      { id: 'c3', a: iface('edge-router-1', 'et-0/0/2'), b: iface('spine-01', 'Ethernet1/1') },
    ]
    const links = sotLinks(cables)
    expect(links).toHaveLength(1)
    expect(links[0]!.id).toBe('c3')
  })
})

describe('factCable', () => {
  test('test_factCable_resolvedObservation_bothEnds', () => {
    // factCable builds a TopologyCable from a resolved observation
    const cable = factCable({
      device: 'edge-router-1',
      iface: 'et-0/0/0',
      remote: 'spine-01',
      remoteIface: 'Ethernet1/1',
    })
    expect(cable).toEqual({
      id: 'lldp:edge-router-1:et-0/0/0',
      a: { deviceName: 'edge-router-1', name: 'et-0/0/0' },
      b: { deviceName: 'spine-01', name: 'Ethernet1/1' },
    })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// buildLogicalGraph tests
// ─────────────────────────────────────────────────────────────────────────────

import { buildLogicalGraph, type GraphInput, type GraphDevice, type TopologyFact, type TopologyCable } from '../src/logical'

// Test fixture helpers
const dev = (name: string, site = 'site-a', role = 'server'): GraphDevice => ({
  id: name, name, siteName: site, roleName: role, roleColor: '2196f3',
})

const link = (id: string, aDevice: string, aPort: string, bDevice: string, bPort: string): TopologyCable => ({
  id,
  a: { deviceName: aDevice, name: aPort },
  b: { deviceName: bDevice, name: bPort },
})

const emptyInput = (): GraphInput => ({
  devices: [],
  links: [],
  circuits: [],
  circuitSites: {},
  lldp: {},
})

describe('buildLogicalGraph', () => {
  test('test_buildLogicalGraph_cableAndLldpSamePort_oneEdgeOneMember', () => {
    // A cable and an LLDP observation on the same port yield one edge with one member
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'spine-01', port: 'Ethernet1/1' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]!.members).toHaveLength(1)
    expect(graph.edges[0]!.members[0]!.id).toBe('c1')
  })

  test('test_buildLogicalGraph_lldpFromBothEnds_oneMember', () => {
    // LLDP reported from both ends of a link collapses to one member
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'spine-01', port: 'Ethernet1/1' }] },
        'spine-01': { 'Ethernet1/1': [{ hostname: 'leaf-01', port: 'et-0/0/0' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]!.members).toHaveLength(1)
  })

  test('test_buildLogicalGraph_crossSiteFactOnCircuitPort_noExtraMember', () => {
    // A collector physical fact on a circuit port does not create an extra member
    const input: GraphInput = {
      devices: [dev('edge-router-1', 'site-a', 'core')],
      links: [],
      circuits: [{ id: 'CID-001', a: { deviceName: 'edge-router-1', name: 'et-0/0/0' }, b: null }],
      circuitSites: { 'CID-001': ['site-a', 'site-b'] },
      lldp: {},
      topology: {
        facts: [{ layer: 'physical', device: 'edge-router-1', iface: 'et-0/0/0', remote: 'edge-router-2', remoteIface: 'et-0/0/0', up: true, label: 'L2 UP' }],
        nodeSids: {},
        circuits: [{ id: 'CID-001', a: { deviceName: 'edge-router-1', name: 'et-0/0/0' }, b: { deviceName: 'edge-router-2', name: 'et-0/0/0' } }],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    // The circuit to site:site-b should exist with no extra member from the fact
    const circuitEdge = graph.edges.find(e => e.a === 'edge-router-1' || e.b === 'edge-router-1')
    expect(circuitEdge).toBeDefined()
    expect(circuitEdge!.members).toHaveLength(1)
    expect(circuitEdge!.members[0]!.id).toBe('CID-001')
  })

  test('test_buildLogicalGraph_panelRoutedCableAndFact_oneMember', () => {
    // A panel-routed cable (collapsed by sotLinks) and a matching LLDP fact yield one member
    // (The links array already contains the collapsed link from sotLinks)
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'spine-01', port: 'Ethernet1/1' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]!.members).toHaveLength(1)
  })

  test('test_buildLogicalGraph_lldpContradictsCable_observedReplacesDocumented', () => {
    // LLDP says leaf-01:et-0/0/0 connects to spine-02, cable says spine-01
    // When observed remote is a known device, observed wins
    const input: GraphInput = {
      devices: [
        dev('leaf-01', 'site-a', 'leaf'),
        dev('spine-01', 'site-a', 'spine'),
        dev('spine-02', 'site-a', 'spine'),
      ],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'spine-02', port: 'Ethernet1/2' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    // Should have edge to spine-02, not spine-01
    const edge = graph.edges.find(e => e.a === 'leaf-01' || e.b === 'leaf-01')
    expect(edge).toBeDefined()
    expect(edge!.a === 'spine-02' || edge!.b === 'spine-02').toBe(true)
    expect(edge!.a === 'spine-01' || edge!.b === 'spine-01').toBe(false)
  })

  test('test_buildLogicalGraph_unresolvedNameOnCabledPort_documentedKept', () => {
    // LLDP reports an unknown hostname on a cabled port; documented member is kept
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'unknown-box.example.net', port: 'Ethernet1' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const edge = graph.edges.find(e => e.a === 'leaf-01' || e.b === 'leaf-01')
    expect(edge).toBeDefined()
    expect(edge!.a === 'spine-01' || edge!.b === 'spine-01').toBe(true)
    expect(edge!.members[0]!.id).toBe('c1')
  })

  test('test_buildLogicalGraph_unknownLldpNeighbour_endNode', () => {
    // LLDP reports an unknown hostname; creates an ext: end node
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'server-42.example.net', port: 'eth0' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const extNode = graph.nodes.find(n => n.id.startsWith('ext:'))
    expect(extNode).toBeDefined()
    expect(extNode!.tier).toBe('end')
  })

  test('test_buildLogicalGraph_unnamedNeighbour_portKeyedNode', () => {
    // LLDP reports null/empty hostname; node id is ext:<device>:<iface>
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: '', port: 'eth0' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const extNode = graph.nodes.find(n => n.id === 'ext:leaf-01:et-0/0/0')
    expect(extNode).toBeDefined()
    expect(extNode!.tier).toBe('end')
  })

  test('test_buildLogicalGraph_suffixedSystemNames_distinctEndNodes', () => {
    // LLDP reports 'server-01' and 'server-01#2' on different ports; they are distinct end nodes
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': {
          'et-0/0/0': [{ hostname: 'server-01', port: 'eth0' }],
          'et-0/0/1': [{ hostname: 'server-01#2', port: 'eth0' }],
        },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const extNodes = graph.nodes.filter(n => n.id.startsWith('ext:'))
    expect(extNodes.length).toBeGreaterThanOrEqual(2)
    const ids = new Set(extNodes.map(n => n.id))
    expect(ids.size).toBe(extNodes.length) // all distinct
  })

  test('test_buildLogicalGraph_mixedCaseSotName_resolvedToExactName', () => {
    // LLDP reports 'SPINE-01' (uppercase), SoT has 'Spine-01' (mixed case)
    // Should resolve to the exact SoT name
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), { ...dev('Spine-01', 'site-a', 'spine'), name: 'Spine-01' }],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'SPINE-01', port: 'Ethernet1/1' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const spineNode = graph.nodes.find(n => n.id === 'Spine-01')
    expect(spineNode).toBeDefined()
    expect(graph.nodes.filter(n => n.id.startsWith('ext:')).length).toBe(0)
  })

  test('test_buildLogicalGraph_fqdnAndSitePrefixedHostname_resolved', () => {
    // LLDP reports 'site-a-spine-01.example.net', SoT has 'spine-01'
    // Should resolve via suffix match
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'site-a-spine-01.example.net', port: 'Ethernet1/1' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const edge = graph.edges.find(e => e.a === 'leaf-01' || e.b === 'leaf-01')
    expect(edge).toBeDefined()
    expect(edge!.a === 'spine-01' || edge!.b === 'spine-01').toBe(true)
  })

  test('test_buildLogicalGraph_isisFactOnCabledPort_layerAdded', () => {
    // IS-IS fact on a cabled port adds the isis layer to that edge
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [{ layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: 'Ethernet1/1', up: true, label: 'L2 UP metric 10' }],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]!.layers.isis).toBeDefined()
    expect(graph.edges[0]!.layers.isis!.up).toBe(1)
    expect(graph.edges[0]!.layers.isis!.total).toBe(1)
  })

  test('test_buildLogicalGraph_igpFactOnRemotePortOfFact_layerAdded', () => {
    // IGP fact references the remote port of another fact; layer is added correctly
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [
          { layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: 'Ethernet1/1', up: true, label: 'L2 UP' },
          { layer: 'isis', device: 'spine-01', iface: 'Ethernet1/1', remote: 'leaf-01', remoteIface: 'et-0/0/0', up: true, label: 'L2 UP' },
        ],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]!.layers.isis!.total).toBe(2)
    expect(graph.edges[0]!.layers.isis!.up).toBe(2)
  })

  test('test_buildLogicalGraph_isisMetricPerDirection_onEdgeOrientedAtoB', () => {
    // leaf-01 advertises 10 toward spine-01, spine-01 advertises 1 back; edge.a = leaf-01
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [
          { layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: null, up: true, label: 'L2 UP', metric: 10 },
          { layer: 'isis', device: 'spine-01', iface: 'Ethernet1/1', remote: 'leaf-01', remoteIface: null, up: true, label: 'L2 UP', metric: 1 },
        ],
        nodeSids: {},
        circuits: [],
      },
    }
    const [edge] = buildLogicalGraph(input, 'site-a').edges
    expect(edge!.a).toBe('leaf-01')
    expect(edge!.isisMetric).toEqual({ a: 10, b: 1 })
  })

  test('test_buildLogicalGraph_isisWithoutMetric_noIsisMetric', () => {
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [{ layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: null, up: true, label: 'L2 UP', metric: null }],
        nodeSids: {},
        circuits: [],
      },
    }
    expect(buildLogicalGraph(input, 'site-a').edges[0]!.isisMetric).toBeUndefined()
  })

  test('test_buildLogicalGraph_igpRemoteDiffersFromPortMember_ownEdge', () => {
    // IGP fact names a different remote than the port's member; gets its own edge
    const input: GraphInput = {
      devices: [
        dev('leaf-01', 'site-a', 'leaf'),
        dev('spine-01', 'site-a', 'spine'),
        dev('spine-02', 'site-a', 'spine'),
      ],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [{ layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-02', remoteIface: null, up: true, label: 'L2 UP' }],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    // Should have edges to both spine-01 (cable) and spine-02 (IGP)
    const spine01Edge = graph.edges.find(e => e.a === 'spine-01' || e.b === 'spine-01')
    const spine02Edge = graph.edges.find(e => e.a === 'spine-02' || e.b === 'spine-02')
    expect(spine01Edge).toBeDefined()
    expect(spine02Edge).toBeDefined()
    expect(spine02Edge!.layers.isis).toBeDefined()
  })

  test('test_buildLogicalGraph_igpLagWithPhysicalMembers_noExtraMember', () => {
    // IGP fact on a LAG interface; physical members exist; no extra member added
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [
        link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1'),
        link('c2', 'leaf-01', 'et-0/0/1', 'spine-01', 'Ethernet1/2'),
      ],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [{ layer: 'isis', device: 'leaf-01', iface: 'ae0', remote: 'spine-01', remoteIface: null, up: true, label: 'L2 UP' }],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const edge = graph.edges.find(e => e.a === 'leaf-01' || e.b === 'leaf-01')
    expect(edge).toBeDefined()
    // Physical members only; no igp:<device>:<iface> member
    expect(edge!.members.every(m => !m.id.startsWith('igp:'))).toBe(true)
    expect(edge!.layers.isis).toBeDefined()
  })

  test('test_buildLogicalGraph_parallelIsisOneDown_upBelowTotal', () => {
    // Two IS-IS adjacencies on parallel links, one down
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [
        link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1'),
        link('c2', 'leaf-01', 'et-0/0/1', 'spine-01', 'Ethernet1/2'),
      ],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [
          { layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: 'Ethernet1/1', up: true, label: 'L2 UP' },
          { layer: 'isis', device: 'leaf-01', iface: 'et-0/0/1', remote: 'spine-01', remoteIface: 'Ethernet1/2', up: false, label: 'L2 DOWN' },
        ],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]!.layers.isis!.up).toBe(1)
    expect(graph.edges[0]!.layers.isis!.total).toBe(2)
  })

  test('test_buildLogicalGraph_l1UpL2Down_deterministicState', () => {
    // Physical layer up, IS-IS layer down on same port; layers independent
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [
          { layer: 'physical', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: 'Ethernet1/1', up: true, label: 'L1 UP' },
          { layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: 'Ethernet1/1', up: false, label: 'L2 DOWN' },
        ],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]!.layers.physical!.up).toBe(1)
    expect(graph.edges[0]!.layers.isis!.up).toBe(0)
  })

  test('test_buildLogicalGraph_unresolvedFact_dropped', () => {
    // IGP fact with unresolved remote (device not in SoT); dropped
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [{ layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'unknown-device', remoteIface: null, up: true, label: 'L2 UP' }],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    // leaf-01 should be present (it's a leaf) but no edge to unknown-device
    expect(graph.nodes.find(n => n.id === 'leaf-01')).toBeDefined()
    expect(graph.edges.filter(e => e.layers.isis).length).toBe(0)
  })

  test('test_buildLogicalGraph_pairFactSr_layerAndSid', () => {
    // SR pair fact (iface null) adds sr layer and node SIDs
    const input: GraphInput = {
      devices: [dev('core-01', 'site-a', 'core'), dev('core-02', 'site-a', 'core')],
      links: [link('c1', 'core-01', 'et-0/0/0', 'core-02', 'et-0/0/0')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [{ layer: 'sr', device: 'core-01', iface: null, remote: 'core-02', remoteIface: null, up: true, label: 'adj-SID 34/23' }],
        nodeSids: { 'core-01': 100, 'core-02': 101 },
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const edge = graph.edges.find(e => (e.a === 'core-01' && e.b === 'core-02') || (e.a === 'core-02' && e.b === 'core-01'))
    expect(edge).toBeDefined()
    expect(edge!.layers.sr).toBeDefined()
    expect(edge!.layers.sr!.label).toBe('adj-SID 34/23')
    // Check SIDs on nodes
    const core01 = graph.nodes.find(n => n.id === 'core-01')
    const core02 = graph.nodes.find(n => n.id === 'core-02')
    expect(core01!.sid).toBe(100)
    expect(core02!.sid).toBe(101)
  })

  test('test_buildLogicalGraph_twoNeighboursOnePort_twoEdges', () => {
    // Two LLDP neighbours on one port (e.g., shared media); creates two edges
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': {
          'et-0/0/0': [
            { hostname: 'server-01', port: 'eth0' },
            { hostname: 'server-02', port: 'eth0' },
          ],
        },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    // leaf-01 should have edges to both ext:server-01 and ext:server-02
    const leafEdges = graph.edges.filter(e => e.a === 'leaf-01' || e.b === 'leaf-01')
    expect(leafEdges.length).toBe(2)
  })

  test('test_buildLogicalGraph_circuitEnds_memberIdIsCid', () => {
    // Circuit endpoint member id is the cid
    const input: GraphInput = {
      devices: [dev('edge-router-1', 'site-a', 'core')],
      links: [],
      circuits: [{ id: 'CID-001', a: { deviceName: 'edge-router-1', name: 'et-0/0/0' }, b: null }],
      circuitSites: { 'CID-001': ['site-a', 'site-b'] },
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const edge = graph.edges.find(e => e.members.some(m => m.id === 'CID-001'))
    expect(edge).toBeDefined()
    expect(edge!.members[0]!.id).toBe('CID-001')
  })

  test('test_buildLogicalGraph_circuitPeerUnknown_siteNodeRemoteTier', () => {
    // Circuit far end unknown; creates site:<peer> node with tier remote
    const input: GraphInput = {
      devices: [dev('edge-router-1', 'site-a', 'core')],
      links: [],
      circuits: [{ id: 'CID-001', a: { deviceName: 'edge-router-1', name: 'et-0/0/0' }, b: null }],
      circuitSites: { 'CID-001': ['site-a', 'site-b'] },
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const siteNode = graph.nodes.find(n => n.id === 'site:site-b')
    expect(siteNode).toBeDefined()
    expect(siteNode!.tier).toBe('remote')
  })

  test('test_buildLogicalGraph_neighbourOtherSite_remoteTier', () => {
    // LLDP neighbour is a known device in another site; tier is remote
    const input: GraphInput = {
      devices: [
        dev('leaf-01', 'site-a', 'leaf'),
        dev('edge-router-2', 'site-b', 'core'),
      ],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/0': [{ hostname: 'edge-router-2', port: 'et-0/0/0' }] },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const remoteNode = graph.nodes.find(n => n.id === 'edge-router-2')
    expect(remoteNode).toBeDefined()
    expect(remoteNode!.tier).toBe('remote')
  })

  test('test_buildLogicalGraph_noSite_backboneOnly', () => {
    // site === null: only devices with inter-site edges survive
    const input: GraphInput = {
      devices: [
        dev('core-01', 'site-a', 'core'),
        dev('core-02', 'site-b', 'core'),
        dev('leaf-01', 'site-a', 'leaf'),
      ],
      links: [],
      circuits: [{ id: 'CID-001', a: { deviceName: 'core-01', name: 'et-0/0/0' }, b: { deviceName: 'core-02', name: 'et-0/0/0' } }],
      circuitSites: { 'CID-001': ['site-a', 'site-b'] },
      lldp: {},
    }
    const graph = buildLogicalGraph(input, null)
    // core-01 and core-02 have inter-site edge; leaf-01 does not
    expect(graph.nodes.find(n => n.id === 'core-01')).toBeDefined()
    expect(graph.nodes.find(n => n.id === 'core-02')).toBeDefined()
    expect(graph.nodes.find(n => n.id === 'leaf-01')).toBeUndefined()
  })

  test('test_buildLogicalGraph_withoutTopology_cablesAndLldpOnly', () => {
    // No topology input; builds graph from cables and LLDP only
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': { 'et-0/0/1': [{ hostname: 'server-01', port: 'eth0' }] },
      },
      // no topology field
    }
    const graph = buildLogicalGraph(input, 'site-a')
    expect(graph.edges.length).toBeGreaterThanOrEqual(2) // cable + LLDP
    expect(graph.nodes.find(n => n.id === 'leaf-01')).toBeDefined()
    expect(graph.nodes.find(n => n.id === 'spine-01')).toBeDefined()
  })

  test('test_buildLogicalGraph_sameInput_sameOutput', () => {
    // Determinism: same input produces byte-for-byte identical output
    const input: GraphInput = {
      devices: [
        dev('leaf-01', 'site-a', 'leaf'),
        dev('spine-01', 'site-a', 'spine'),
        dev('spine-02', 'site-a', 'spine'),
      ],
      links: [
        link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1'),
        link('c2', 'leaf-01', 'et-0/0/1', 'spine-02', 'Ethernet1/1'),
      ],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': {
          'et-0/0/0': [{ hostname: 'spine-01', port: 'Ethernet1/1' }],
          'et-0/0/1': [{ hostname: 'spine-02', port: 'Ethernet1/1' }],
        },
      },
      topology: {
        facts: [
          { layer: 'isis', device: 'leaf-01', iface: 'et-0/0/0', remote: 'spine-01', remoteIface: 'Ethernet1/1', up: true, label: 'L2 UP' },
          { layer: 'isis', device: 'leaf-01', iface: 'et-0/0/1', remote: 'spine-02', remoteIface: 'Ethernet1/1', up: true, label: 'L2 UP' },
        ],
        nodeSids: { 'spine-01': 200, 'spine-02': 201 },
        circuits: [],
      },
    }
    const graph1 = buildLogicalGraph(input, 'site-a')
    const graph2 = buildLogicalGraph(input, 'site-a')
    expect(JSON.stringify(graph1)).toBe(JSON.stringify(graph2))
  })

  // T3-F1: ext: node id uses full lowercased hostname, not short name
  test('test_buildLogicalGraph_extNodeId_fullLowercasedName', () => {
    // Two hosts with same short name but different FQDNs must produce distinct ext: nodes
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf')],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {
        'leaf-01': {
          'et-0/0/0': [{ hostname: 'server-01.domain-a.example.net', port: 'eth0' }],
          'et-0/0/1': [{ hostname: 'server-01.domain-b.example.net', port: 'eth0' }],
        },
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const extNodes = graph.nodes.filter(n => n.id.startsWith('ext:'))
    // Should have two distinct ext: nodes with full lowercased names
    expect(extNodes).toHaveLength(2)
    expect(extNodes.find(n => n.id === 'ext:server-01.domain-a.example.net')).toBeDefined()
    expect(extNodes.find(n => n.id === 'ext:server-01.domain-b.example.net')).toBeDefined()
  })

  // T3-F4: IGP fact with remote=null uses port member's edge
  test('test_buildLogicalGraph_igpFactRemoteNull_usesPortMemberEdge', () => {
    const input: GraphInput = {
      devices: [dev('leaf-01', 'site-a', 'leaf'), dev('spine-01', 'site-a', 'spine')],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        facts: [{
          layer: 'isis',
          device: 'leaf-01',
          iface: 'et-0/0/0',
          remote: null,
          remoteIface: null,
          up: true,
          label: 'L2 UP',
        }],
        nodeSids: {},
        circuits: [],
      },
    }
    const graph = buildLogicalGraph(input, 'site-a')
    const edge = graph.edges.find(e =>
      (e.a === 'leaf-01' && e.b === 'spine-01') ||
      (e.a === 'spine-01' && e.b === 'leaf-01')
    )
    expect(edge).toBeDefined()
    expect(edge!.layers.isis).toBeDefined()
  })

  // T3-F5: Backbone mode excludes devices with only intra-site edges
  test('test_buildLogicalGraph_backboneMode_intraSiteEdge_devicesExcluded', () => {
    const input: GraphInput = {
      devices: [
        dev('leaf-01', 'site-a', 'leaf'),
        dev('spine-01', 'site-a', 'spine'),
      ],
      links: [link('c1', 'leaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, null)
    // Neither should appear in backbone mode (same site, no inter-site edge)
    expect(graph.nodes.find(n => n.id === 'leaf-01')).toBeUndefined()
    expect(graph.nodes.find(n => n.id === 'spine-01')).toBeUndefined()
  })

  // T3-F6: Circuit peer site uses device's actual site, not filter site
  test('test_buildLogicalGraph_backboneMode_circuitToUnknownFarEnd_peerSiteCorrect', () => {
    const input: GraphInput = {
      devices: [dev('core-01', 'site-a', 'core')],
      links: [],
      circuits: [{ id: 'CID-001', a: { deviceName: 'core-01', name: 'et-0/0/0' }, b: null }],
      circuitSites: { 'CID-001': ['site-a', 'site-b'] },
      lldp: {},
    }
    const graph = buildLogicalGraph(input, null)
    expect(graph.nodes.find(n => n.id === 'core-01')).toBeDefined()
    // Should create site:site-b (the peer), not site:site-a (device's own site)
    expect(graph.nodes.find(n => n.id === 'site:site-b')).toBeDefined()
    expect(graph.nodes.find(n => n.id === 'site:site-a')).toBeUndefined()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// buildLogicalGraph rules tests (B3)
// ─────────────────────────────────────────────────────────────────────────────

describe('buildLogicalGraph rules', () => {
  test('test_buildLogicalGraph_noRules_upperNodesCarryBuiltinRow', () => {
    // core-tier nodes get row: 'core', spine-tier nodes get row: 'spine'
    // leaf, end and remote nodes get no row
    const input: GraphInput = {
      devices: [
        dev('core-01', 'site-a', 'core'),
        dev('spine-01', 'site-a', 'switch_spine'),
        dev('leaf-01', 'site-a', 'leaf'),
        dev('server-01', 'site-a', 'server'),
        dev('remote-01', 'site-b', 'core'),
      ],
      links: [
        link('c1', 'core-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1'),
        link('c2', 'spine-01', 'Ethernet1/2', 'leaf-01', 'et-0/0/0'),
        link('c3', 'leaf-01', 'et-0/0/1', 'server-01', 'eth0'),
        link('c4', 'core-01', 'et-0/0/1', 'remote-01', 'et-0/0/0'),
      ],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a', null)
    const coreNode = graph.nodes.find(n => n.id === 'core-01')
    const spineNode = graph.nodes.find(n => n.id === 'spine-01')
    const leafNode = graph.nodes.find(n => n.id === 'leaf-01')
    const serverNode = graph.nodes.find(n => n.id === 'server-01')
    const remoteNode = graph.nodes.find(n => n.id === 'remote-01')

    expect(coreNode?.row).toBe('core')
    expect(spineNode?.row).toBe('spine')
    expect(leafNode?.row).toBeUndefined()
    expect(serverNode?.row).toBeUndefined()
    expect(remoteNode?.row).toBeUndefined()
  })

  test('test_buildLogicalGraph_roleMovedToCustomRow_rowAndCoreTier', () => {
    // A role moved to a custom row gets that row id and core tier
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'border', label: 'border leafs' }],
      roles: { switch_border_leaf: 'border' },
    }
    const input: GraphInput = {
      devices: [
        dev('bleaf-01', 'site-a', 'switch_border_leaf'),
        dev('spine-01', 'site-a', 'switch_spine'),
      ],
      links: [link('c1', 'bleaf-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1')],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a', rules)
    const bleafNode = graph.nodes.find(n => n.id === 'bleaf-01')
    expect(bleafNode?.row).toBe('border')
    expect(bleafNode?.tier).toBe('core')
  })

  test('test_buildLogicalGraph_roleMovedToRack_linklessDeviceKeptAsLeaf', () => {
    // A role moved to 'rack' keeps devices even if they have no links (as leaf tier)
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { console_server: 'rack' },
    }
    const input: GraphInput = {
      devices: [
        dev('console-01', 'site-a', 'console_server'),
        dev('spine-01', 'site-a', 'switch_spine'),
      ],
      links: [link('c1', 'spine-01', 'Ethernet1/1', 'spine-01', 'Ethernet1/2')], // self-link to make spine survive
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a', rules)
    const consoleNode = graph.nodes.find(n => n.id === 'console-01')
    expect(consoleNode).toBeDefined()
    expect(consoleNode?.tier).toBe('leaf')
    expect(consoleNode?.row).toBeUndefined() // rack placement = no row
  })

  test('test_buildLogicalGraph_savedCountRule_linklessLocalDeviceKeptAsEnd', () => {
    // A role with a SAVED 'count' rule keeps its link-less local devices as end nodes
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { switch_tor_oob: 'count' },
    }
    const input: GraphInput = {
      devices: [
        dev('oob-tor-01', 'site-a', 'switch_tor_oob'), // no links
        dev('spine-01', 'site-a', 'switch_spine'),
      ],
      links: [link('c1', 'spine-01', 'Ethernet1/1', 'spine-01', 'Ethernet1/2')], // self-link
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a', rules)
    const oobNode = graph.nodes.find(n => n.id === 'oob-tor-01')
    expect(oobNode).toBeDefined()
    expect(oobNode?.tier).toBe('end')
    expect(oobNode?.row).toBeUndefined()
  })

  test('test_buildLogicalGraph_builtinEndRole_linklessStillDropped', () => {
    // Built-in end roles (no saved rule) without links are still dropped
    const input: GraphInput = {
      devices: [
        dev('console-01', 'site-a', 'console_server'), // no links, built-in end
        dev('spine-01', 'site-a', 'switch_spine'),
      ],
      links: [link('c1', 'spine-01', 'Ethernet1/1', 'spine-01', 'Ethernet1/2')],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    // No rules, so console_server uses built-in table -> end, not saved
    const graph = buildLogicalGraph(input, 'site-a', null)
    const consoleNode = graph.nodes.find(n => n.id === 'console-01')
    expect(consoleNode).toBeUndefined()

    // A saved document changes nothing for a role it has no rule for
    const otherRole: LogicalRulesInput = { rows: DEFAULT_ROWS, roles: { switch_tor_oob: 'count' } }
    expect(buildLogicalGraph(input, 'site-a', otherRole).nodes.find(n => n.id === 'console-01')).toBeUndefined()
  })

  test('test_buildLogicalGraph_savedCountRule_linklessRemoteDeviceDropped', () => {
    // A saved 'count' rule does NOT keep link-less devices from other sites
    const rules: LogicalRulesInput = {
      rows: DEFAULT_ROWS,
      roles: { switch_tor_oob: 'count' },
    }
    const input: GraphInput = {
      devices: [
        dev('oob-tor-01', 'site-b', 'switch_tor_oob'), // different site, no links
        dev('spine-01', 'site-a', 'switch_spine'),
      ],
      links: [link('c1', 'spine-01', 'Ethernet1/1', 'spine-01', 'Ethernet1/2')],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a', rules)
    // site-b device without links should not appear
    const oobNode = graph.nodes.find(n => n.id === 'oob-tor-01')
    expect(oobNode).toBeUndefined()
  })

  test('test_buildLogicalGraph_ruleForRole_otherSiteDeviceStaysRemoteWithoutRow', () => {
    // A rule moves a role to a custom row, but other-site devices stay remote with no row
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'border', label: 'border leafs' }],
      roles: { switch_border_leaf: 'border' },
    }
    const input: GraphInput = {
      devices: [
        dev('bleaf-01', 'site-a', 'switch_border_leaf'),
        dev('bleaf-02', 'site-b', 'switch_border_leaf'),
      ],
      links: [link('c1', 'bleaf-01', 'et-0/0/0', 'bleaf-02', 'et-0/0/0')],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'site-a', rules)
    const localNode = graph.nodes.find(n => n.id === 'bleaf-01')
    const remoteNode = graph.nodes.find(n => n.id === 'bleaf-02')
    expect(localNode?.tier).toBe('core')
    expect(localNode?.row).toBe('border')
    expect(remoteNode?.tier).toBe('remote')
    expect(remoteNode?.row).toBeUndefined()
  })

  test('test_buildLogicalGraph_backboneMode_rulesChangeNothing', () => {
    // In backbone mode (site === null), rules have no effect
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'border', label: 'border leafs' }],
      roles: { switch_border_leaf: 'border' },
    }
    const input: GraphInput = {
      devices: [
        dev('bleaf-01', 'site-a', 'switch_border_leaf'),
        dev('bleaf-02', 'site-b', 'switch_border_leaf'),
      ],
      links: [],
      circuits: [{ id: 'CID-001', a: { deviceName: 'bleaf-01', name: 'et-0/0/0' }, b: { deviceName: 'bleaf-02', name: 'et-0/0/0' } }],
      circuitSites: { 'CID-001': ['site-a', 'site-b'] },
      lldp: {},
    }
    const graphNoRules = buildLogicalGraph(input, null, null)
    const graphWithRules = buildLogicalGraph(input, null, rules)
    expect(JSON.stringify(graphNoRules)).toBe(JSON.stringify(graphWithRules))
  })

  test('test_buildLogicalGraph_defaultDocument_sameJsonAsNoRules', () => {
    // A default document (DEFAULT_ROWS, no roles) produces the same graph as null rules
    const defaultDoc: LogicalRulesInput = { rows: DEFAULT_ROWS, roles: {} }
    const input: GraphInput = {
      devices: [
        dev('core-01', 'site-a', 'core'),
        dev('spine-01', 'site-a', 'switch_spine'),
        dev('leaf-01', 'site-a', 'leaf'),
      ],
      links: [
        link('c1', 'core-01', 'et-0/0/0', 'spine-01', 'Ethernet1/1'),
        link('c2', 'spine-01', 'Ethernet1/2', 'leaf-01', 'et-0/0/0'),
      ],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graphNoRules = buildLogicalGraph(input, 'site-a', null)
    const graphWithDefault = buildLogicalGraph(input, 'site-a', defaultDoc)
    expect(JSON.stringify(graphNoRules)).toBe(JSON.stringify(graphWithDefault))
  })

  test('test_buildLogicalGraph_propagatesIsisUpSinceOneWayAndLldpUnconfirmed', () => {
    const input: GraphInput = {
      devices: [
        dev('ory-core-1', 'ory', 'core'),
        dev('ams-core-1', 'ams', 'core'),
      ],
      links: [],
      circuits: [{ id: 'CID-1', a: { deviceName: 'ory-core-1', name: 'et-0/0/0' }, b: { deviceName: 'ams-core-1', name: 'et-0/0/1' } }],
      circuitSites: { 'CID-1': ['ory', 'ams'] },
      lldp: {},
      topology: {
        nodeSids: {},
        circuits: [{ id: 'CID-1', a: { deviceName: 'ory-core-1', name: 'et-0/0/0' }, b: { deviceName: 'ams-core-1', name: 'et-0/0/1' } }],
        facts: [
          {
            layer: 'physical',
            device: 'ory-core-1',
            iface: 'et-0/0/0',
            remote: 'ams-core-1',
            remoteIface: 'et-0/0/1',
            up: true,
            label: '',
            unconfirmed: true,
          },
          {
            layer: 'isis',
            device: 'ory-core-1',
            iface: 'et-0/0/0.0',
            remote: 'ams-core-1',
            remoteIface: null,
            up: true,
            label: 'L2 UP',
            metric: 10,
            upSince: '2026-08-19T22:06:06Z',
            oneWay: true,
          },
          {
            layer: 'isis',
            device: 'ams-core-1',
            iface: 'et-0/0/1.0',
            remote: 'ory-core-1',
            remoteIface: null,
            up: true,
            label: 'L2 UP',
            metric: 100,
            upSince: '2026-11-20T14:10:00Z',
          },
        ],
      },
    }
    const graph = buildLogicalGraph(input, null)
    expect(graph.edges).toHaveLength(1)
    const edge = graph.edges[0]!
    expect(edge.isisUpSince).toBe('2026-11-20T14:10:00Z') // latest flap timestamp across ends
    expect(edge.isisOneWay).toBe(true)
    expect(edge.lldpUnconfirmed).toBe(true)
    expect(edge.isisMetric).toEqual({ a: 100, b: 10 })
  })

  test('test_buildLogicalGraph_isisDownAndStale_distinguishesConfirmedDownFromStaleWhileUp', () => {
    const g = buildLogicalGraph(
      {
        devices: [
          dev('r1', 'S1', 'Core'),
          dev('r2', 'S2', 'Core'),
          dev('r3', 'S3', 'Core'),
        ],
        links: [],
        circuits: [],
        circuitSites: {},
        lldp: {},
        topology: {
          facts: [
            { layer: 'isis', device: 'r1', iface: 'et-0/0/0', remote: 'r2', remoteIface: null, up: false, down: true, stale: true, label: 'L2 DOWN stale' },
            { layer: 'isis', device: 'r1', iface: 'et-0/0/1', remote: 'r3', remoteIface: null, up: false, down: false, stale: true, label: 'L2 UP stale' },
          ],
          nodeSids: {},
          circuits: [],
        },
      },
      null,
    )
    const eDown = g.edges.find((e) => e.id === 'r1~r2')!.layers.isis!
    const eStale = g.edges.find((e) => e.id === 'r1~r3')!.layers.isis!
    expect(eDown.down).toBe(1)
    expect(eDown.stale ?? 0).toBe(0)
    expect(isLayerDown(eDown)).toBe(true)
    expect(isLayerStaleOnly(eDown)).toBe(false)

    expect(eStale.down ?? 0).toBe(0)
    expect(eStale.stale).toBe(1)
    expect(isLayerDown(eStale)).toBe(false)
    expect(isLayerStaleOnly(eStale)).toBe(true)

    expect(isLayerDown({ up: 0, total: 1, label: 'L2 DOWN' })).toBe(true)
    expect(isLayerDown({ up: 0, total: 1, label: 'L2 UP stale' })).toBe(false)
    expect(isLayerStaleOnly({ up: 0, total: 1, label: 'L2 UP stale' })).toBe(true)
    expect(isLayerDown({ up: 1, total: 1, label: 'L2 UP' })).toBe(false)
    expect(isLayerDown(undefined)).toBe(false)
    expect(isLayerStaleOnly(undefined)).toBe(false)
  })

  test('test_isExpectedAsymmetricIsisPair_borderLeafAndCoreRoles_returnsTrueOthersFalse', () => {
    for (const leaf of ['border_leaf', 'switch_border_leaf', 'Border-Leaf', 'Border Leaf']) {
      for (const core of ['core', 'router_core', 'Core Router']) {
        expect(isExpectedAsymmetricIsisPair(leaf, core), `${leaf} ${core}`).toBe(true)
        expect(isExpectedAsymmetricIsisPair(core, leaf), `${core} ${leaf}`).toBe(true)
      }
    }
    // Any other pair keeps its warning
    expect(isExpectedAsymmetricIsisPair('router_core', 'router_core')).toBe(false)
    expect(isExpectedAsymmetricIsisPair('router_core', 'router_pe')).toBe(false)
    expect(isExpectedAsymmetricIsisPair('switch_leaf', 'router_core')).toBe(false)
    expect(isExpectedAsymmetricIsisPair('switch_border_leaf', 'switch_spine')).toBe(false)
    expect(isExpectedAsymmetricIsisPair('switch_border_leaf', 'scored_host')).toBe(false)
    expect(isExpectedAsymmetricIsisPair(null, undefined)).toBe(false)
  })

  test('test_isBackboneHiddenDevice_genericRoles_hidesFabricOnly', () => {
    for (const role of ['border_leaf', 'Border Leaf', 'switch_spine', 'Spine', 'router_oob', 'Router OOB']) {
      expect(isBackboneHiddenDevice(role), role).toBe(true)
    }
    for (const role of ['core', 'router_pe', 'switch_oob', null, undefined]) {
      expect(isBackboneHiddenDevice(role), String(role)).toBe(false)
    }
  })

  test('test_buildLogicalGraph_eosCaseAndLane1PortMismatch_reusesDocumentedMemberWithoutDuplication', () => {
    const input: GraphInput = {
      devices: [
        dev('lf401', 'dc1', 'switch_leaf'),
        dev('lf402', 'dc1', 'switch_leaf'),
        dev('sp401', 'dc1', 'switch_spine'),
        dev('fwi401', 'dc1', 'firewall_internet'),
      ],
      links: [
        link('c-sp', 'lf401', 'ethernet49', 'sp401', 'Ethernet2/1/1'),
        link('c-mlag', 'lf401', 'ethernet55', 'lf402', 'ethernet55'),
        link('c-fw', 'lf401', 'ethernet13', 'fwi401', 'xe-7/0/0'),
      ],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: {
        nodeSids: {},
        circuits: [],
        facts: [
          { layer: 'physical', device: 'lf401', iface: 'Ethernet49/1', remote: 'sp401', remoteIface: 'Ethernet2/1/1', up: true, label: '' },
          { layer: 'physical', device: 'lf401', iface: 'Ethernet55/1', remote: 'lf402', remoteIface: 'Ethernet55/1', up: true, label: '' },
          { layer: 'physical', device: 'lf401', iface: 'Ethernet13', remote: 'dc1-room01-fwi401.infra.example.net', remoteIface: '538', up: true, label: '' },
        ],
      },
    }
    const g = buildLogicalGraph(input, 'dc1')
    for (const edgeKey of ['lf401~sp401', 'lf401~lf402', 'fwi401~lf401']) {
      const e = g.edges.find((x) => x.id === edgeKey)
      expect(e, `edge ${edgeKey}`).toBeDefined()
      expect(e!.members).toHaveLength(1)
      expect(e!.members[0]!.id.startsWith('lldp:')).toBe(false)
      expect(e!.layers.physical).toMatchObject({ up: 1, total: 1 })
    }
  })

  test('test_buildLogicalGraph_crossRegionForeignSitePrefix_doesNotFalseMatchLocalSpine', () => {
    const devices = [
      dev('fco-pe-2', 'fco', 'router_pe'),
      dev('ory-pe-2', 'ory', 'router_pe'),
      dev('sp402', 'dc1', 'switch_spine'),
      dev('sp502', 'dc2', 'switch_spine'),
    ]
    const facts = [
      { layer: 'physical' as const, device: 'fco-pe-2', iface: 'xe-0/0/41', remote: 'dc3-room02-sp402.au.example.net', remoteIface: 'Ethernet25/2', up: true, label: '' },
      { layer: 'physical' as const, device: 'ory-pe-2', iface: 'xe-0/0/39', remote: 'dc4-room02-sp502.au.example.net', remoteIface: 'Ethernet27/2', up: true, label: '' },
    ]
    const input: GraphInput = {
      devices,
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: { facts, nodeSids: {}, circuits: [] },
    }
    const bb = buildLogicalGraph(input, null)
    expect(bb.edges.some((e) => e.id === 'fco-pe-2~sp402')).toBe(false)
    expect(bb.edges.some((e) => e.id === 'ory-pe-2~sp502')).toBe(false)
    expect(bb.nodes.some((n) => n.id === 'ext:dc3-room02-sp402.au.example.net')).toBe(true)
    expect(bb.nodes.some((n) => n.id === 'ext:dc4-room02-sp502.au.example.net')).toBe(true)
  })

  test('test_buildLogicalGraph_interSiteUnmonitoredFqdnAndSitePrefixedRemote_resolvesToNetBoxDevice', () => {
    const devices = [
      dev('tls-edge-1', 'tls', 'router_edge'),
      { ...dev('DSW1-15', 'ory', 'switch_core'), name: 'DSW1-15' },
      dev('ory-pe-1', 'ory', 'router_pe'),
      dev('oob401', 'dc1', 'router_oob'),
      dev('bre-app01.prod.example.net', 'dc1', 'server_app'),
      dev('bre-app01.test.example.net', 'dc1', 'server_app'),
    ]
    const facts = [
      { layer: 'physical' as const, device: 'tls-edge-1', iface: 'xe-0/1/2', remote: 'DSW1-15.example.org', remoteIface: 'Eth1/1', up: true, label: '' },
      { layer: 'physical' as const, device: 'ory-pe-1', iface: 'xe-0/0/4', remote: 'dc1-room01-oob401.infra.example.net', remoteIface: 'Eth1/1', up: true, label: '' },
      { layer: 'physical' as const, device: 'tls-edge-1', iface: 'xe-0/1/9', remote: 'bre-app01.other.net', remoteIface: 'eth0', up: true, label: '' },
    ]
    const input: GraphInput = {
      devices,
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
      topology: { facts, nodeSids: {}, circuits: [] },
    }

    const tls = buildLogicalGraph(input, 'tls')
    expect(tls.edges.some((e) => e.id === 'DSW1-15~tls-edge-1')).toBe(true)
    expect(tls.nodes.find((n) => n.id === 'DSW1-15')?.siteName).toBe('ory')
    expect(tls.nodes.some((n) => n.id === 'ext:dsw1-15.example.org')).toBe(false)
    // Ambiguous short name must stay ext:
    expect(tls.nodes.some((n) => n.id === 'ext:bre-app01.other.net')).toBe(true)

    const ory = buildLogicalGraph(input, 'ory')
    expect(ory.edges.some((e) => e.id === 'oob401~ory-pe-1')).toBe(true)
    expect(ory.nodes.find((n) => n.id === 'oob401')?.siteName).toBe('dc1')

    const bb = buildLogicalGraph(input, null)
    expect(bb.edges.some((e) => e.id === 'oob401~ory-pe-1')).toBe(true)
    expect(bb.edges.some((e) => e.id === 'DSW1-15~tls-edge-1')).toBe(true)
  })

  test('test_buildLogicalGraph_sameSiteSuffixAllowsNonSitePrefixButRejectsOtherKnownSitePrefix', () => {
    const devices = [
      dev('ory-pe-2', 'ory', 'router_pe'),
      { ...dev('FW6', 'ory', 'firewall_internet'), name: 'FW6' },
      dev('lf465', 'dc1', 'switch_leaf'),
      dev('fwv402', 'dc1', 'firewall_vpn'),
      dev('lf565', 'dc2', 'switch_leaf'),
    ]
    const oryGraph = buildLogicalGraph(
      {
        devices,
        links: [],
        circuits: [],
        circuitSites: {},
        lldp: {},
        topology: {
          facts: [
            { layer: 'physical', device: 'ory-pe-2', iface: 'xe-0/0/43', remote: 'EDGE1-1-FW6', remoteIface: 'eth1', up: true, label: '' },
          ],
          nodeSids: {},
          circuits: [],
        },
      },
      'ory',
    )
    expect(oryGraph.edges.some((e) => e.id === 'FW6~ory-pe-2')).toBe(true)

    // dc2-room01-fwv402 carries known site prefix 'dc2', so must NOT falsely match fwv402 in 'dc1'
    const dc1Graph = buildLogicalGraph(
      {
        devices,
        links: [],
        circuits: [],
        circuitSites: {},
        lldp: {},
        topology: {
          facts: [
            { layer: 'physical', device: 'lf465', iface: 'Ethernet11', remote: 'dc2-room01-fwv402.infra.example.net', remoteIface: 'eth1', up: true, label: '' },
          ],
          nodeSids: {},
          circuits: [],
        },
      },
      'dc1',
    )
    expect(dc1Graph.edges.some((e) => e.id === 'fwv402~lf465')).toBe(false)
    expect(dc1Graph.nodes.some((n) => n.id === 'ext:dc2-room01-fwv402.infra.example.net')).toBe(true)
  })

  test('test_buildLogicalGraph_unrackedDeviceIncludedOnlyWhenLinked', () => {
    const devices: GraphDevice[] = [
      { ...dev('rtr-pe-bru02', 'bru', 'router_pe'), unracked: true },
      { ...dev('legacy-unracked-core', 'bru', 'router_pe'), unracked: true },
      dev('bru-pe-2', 'bru', 'router_pe'),
    ]
    const g = buildLogicalGraph(
      {
        devices,
        links: [],
        circuits: [],
        circuitSites: {},
        lldp: {},
        topology: {
          facts: [
            { layer: 'physical', device: 'rtr-pe-bru02', iface: 'TenGigE0/0/0/14', remote: 'bru-pe-2', remoteIface: 'xe-0/0/1', up: true, label: '' },
          ],
          nodeSids: {},
          circuits: [],
        },
      },
      'bru',
    )
    expect(g.nodes.some((n) => n.id === 'rtr-pe-bru02')).toBe(true)
    expect(g.nodes.some((n) => n.id === 'legacy-unracked-core')).toBe(false)
  })

  test('test_buildLogicalGraph_singleEndedCircuitCompletedByLldp_keepsCircuitCidAndDropsSitePlaceholder', () => {
    const devices: GraphDevice[] = [
      { ...dev('rtr-pe-rom03', 'rom', 'router_pe'), unracked: true },
      dev('rtr-pe-waw01', 'waw1', 'router_pe'),
    ]
    const g = buildLogicalGraph(
      {
        devices,
        links: [],
        circuits: [
          {
            id: 'ROM/WAW/DF-100002',
            a: { deviceName: 'rtr-pe-rom03', name: 'TenGigE0/0/0/4' },
            b: null,
          },
        ],
        circuitSites: { 'ROM/WAW/DF-100002': ['rom', 'waw1'] },
        lldp: {},
        topology: {
          facts: [
            {
              layer: 'physical',
              device: 'rtr-pe-rom03',
              iface: 'TenGigE0/0/0/4',
              remote: 'rtr-pe-waw01',
              remoteIface: 'TenGigE0/0/0/4',
              up: true,
              label: '',
            },
            {
              layer: 'ospf',
              device: 'rtr-pe-rom03',
              iface: 'TenGigE0/0/0/4',
              remote: 'rtr-pe-waw01',
              remoteIface: 'TenGigE0/0/0/4',
              up: true,
              label: 'area 10 FULL',
            },
          ],
          nodeSids: {},
          circuits: [],
        },
      },
      null,
    )
    expect(g.edges).toHaveLength(1)
    const edge = g.edges[0]!
    expect(edge.id).toBe('rtr-pe-rom03~rtr-pe-waw01')
    expect(edge.members).toEqual([
      {
        id: 'ROM/WAW/DF-100002',
        a: { deviceName: 'rtr-pe-rom03', name: 'TenGigE0/0/0/4' },
        b: { deviceName: 'rtr-pe-waw01', name: 'TenGigE0/0/0/4' },
      },
    ])
    expect(edge.layers.physical?.up).toBe(1)
    expect(edge.layers.ospf?.up).toBe(1)
    // Promoted site:waw1 placeholder must not linger as an orphan node.
    expect(g.nodes.some((n) => n.id === 'site:waw1')).toBe(false)
  })

  test('test_buildLogicalGraph_singleEndedCircuitOnFarPortCompletedByReverseLldp_keepsCircuitCid', () => {
    const devices: GraphDevice[] = [
      { ...dev('rtr-pe-rom03', 'rom', 'router_pe'), unracked: true },
      { ...dev('rtr-pe-sof03', 'sof', 'router_pe'), unracked: true },
    ]
    const g = buildLogicalGraph(
      {
        devices,
        links: [],
        circuits: [
          {
            id: 'CID-ROM-SOF',
            a: { deviceName: 'rtr-pe-rom03', name: 'TenGigE0/0/0/2' },
            b: null,
          },
        ],
        circuitSites: { 'CID-ROM-SOF': ['rom', 'sof'] },
        lldp: {},
        topology: {
          facts: [
            // Observation arrives from the uncabled sof03 end pointing back at rom03's cabled circuit port.
            {
              layer: 'physical',
              device: 'rtr-pe-sof03',
              iface: 'TenGigE0/0/0/2',
              remote: 'rtr-pe-rom03',
              remoteIface: 'TenGigE0/0/0/2',
              up: true,
              label: '',
            },
          ],
          nodeSids: {},
          circuits: [],
        },
      },
      null,
    )
    expect(g.edges).toHaveLength(1)
    expect(g.edges[0]!.id).toBe('rtr-pe-rom03~rtr-pe-sof03')
    expect(g.edges[0]!.members).toEqual([
      {
        id: 'CID-ROM-SOF',
        a: { deviceName: 'rtr-pe-rom03', name: 'TenGigE0/0/0/2' },
        b: { deviceName: 'rtr-pe-sof03', name: 'TenGigE0/0/0/2' },
      },
    ])
    expect(g.nodes.some((n) => n.id === 'site:sof')).toBe(false)
  })

  test('test_buildLogicalGraph_singleEndedCircuitWrongSiteLldp_observedReplacesCircuit', () => {
    const devices: GraphDevice[] = [
      dev('r-rom', 'rom', 'router_pe'),
      dev('r-fra', 'fra', 'router_pe'),
    ]
    const g = buildLogicalGraph(
      {
        devices,
        links: [],
        circuits: [
          {
            id: 'STALE-WAW1-CID',
            a: { deviceName: 'r-rom', name: 'TenGigE0/0/0/4' },
            b: null,
          },
        ],
        circuitSites: { 'STALE-WAW1-CID': ['rom', 'waw1'] },
        lldp: {},
        topology: {
          facts: [
            {
              layer: 'physical',
              device: 'r-rom',
              iface: 'TenGigE0/0/0/4',
              remote: 'r-fra',
              remoteIface: 'TenGigE0/0/0/4',
              up: true,
              label: '',
            },
          ],
          nodeSids: {},
          circuits: [],
        },
      },
      null,
    )
    expect(g.edges).toHaveLength(1)
    expect(g.edges[0]!.id).toBe('r-fra~r-rom')
    // Wrong-site stale circuit must NOT be attached onto r-fra.
    expect(g.edges[0]!.members[0]!.id).toBe('lldp:r-rom:TenGigE0/0/0/4')
  })

  test('test_siteFabricIndex_exportedContractFromSharedIndex', () => {
    const member: SiteFabricIndexEsiMember = {
      device: 'lf601',
      interface: 'Port-Channel10',
      operState: 'UP',
      designatedForwarder: true,
    }
    const esi: SiteFabricIndexEsi = {
      esi: '00:11:22:33:44:55:66:77:88:99',
      members: [member],
      downCount: 0,
    }
    const vni: SiteFabricIndexVni = {
      vni: 10100,
      type: 'l2',
      vlan: '100',
      vrf: null,
      devices: ['lf601'],
      downDevices: [],
    }
    const vrf: SiteFabricIndexVrf = {
      name: 'VRF_PROD',
      l3Vni: 50001,
      devices: ['lf601'],
      bgpDownDevices: [],
    }
    const dev: SiteFabricIndexDevice = {
      bgp: { established: 4, total: 4, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
      evpn: { eviCount: 10, l2VniCount: 8, l3VniCount: 2, esiCount: 1, esiDownCount: 0, stale: false },
      vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 8, l3VniCount: 2, vniDownCount: 0, remoteVtepCount: 4, stale: false },
      ospf: { up: 2, total: 2, down: 0, stale: false },
    }
    const idx: SiteFabricIndex = {
      site: 'ams1',
      updatedAt: '2026-12-08T12:00:00Z',
      vrfs: [vrf],
      vnis: [vni],
      esis: [esi],
      devices: { lf601: dev },
    }
    expect(idx.site).toBe('ams1')
    expect(idx.vrfs[0]?.l3Vni).toBe(50001)
    expect(idx.vnis[0]?.type).toBe('l2')
    expect(idx.esis[0]?.members[0]?.designatedForwarder).toBe(true)
    expect(idx.devices.lf601?.ospf?.up).toBe(2)
  })
})

describe('backboneDrawGraph', () => {
  const dev = (name: string, roleName: string, siteName = 'dc1'): LogicalNode => ({
    id: name,
    name,
    tier: 'core',
    siteName,
    device: { id: name, name, siteName, roleName, roleColor: '#fff' },
    sid: null,
  })
  const bare = (id: string): LogicalNode => ({ id, name: id, tier: 'remote', siteName: null, device: null, sid: null })
  const edge = (a: string, b: string): LogicalEdge => ({
    id: `${a}~${b}`,
    a,
    b,
    layers: { isis: { up: 1, total: 1, label: 'L2 UP' } },
    members: [],
  })
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort()

  test('test_backboneDrawGraph_fabricRoles_dropsNodesAndTheirEdges', () => {
    const g: LogicalGraph = {
      nodes: [
        dev('bl411', 'switch_border_leaf'),
        dev('sp401', 'switch_spine'),
        dev('oob401', 'router_oob'),
        dev('ory-core-1', 'router_core'),
        dev('ory-pe-1', 'router_pe'),
        dev('ams-core-1', 'router_core', 'ams1'),
        bare('site:ory'),
      ],
      edges: [
        edge('bl411', 'ory-core-1'),
        edge('site:ory', 'sp401'),
        edge('ory-pe-1', 'oob401'),
        edge('ams-core-1', 'ory-core-1'),
        edge('ams-core-1', 'ory-pe-1'),
      ],
    }
    const out = backboneDrawGraph(g)!
    expect(ids(out.nodes)).toEqual(['ams-core-1', 'ory-core-1', 'ory-pe-1'])
    expect(ids(out.edges)).toEqual(['ams-core-1~ory-core-1', 'ams-core-1~ory-pe-1'])
  })

  test('test_backboneDrawGraph_nodeLeftWithoutEdges_isDropped', () => {
    const g: LogicalGraph = {
      nodes: [
        dev('ory-pe-1', 'router_pe'),
        dev('ory-core-2', 'router_core'),
        bare('site:ory'),
        dev('oob401', 'router_oob'),
        dev('bl411', 'switch_border_leaf'),
        dev('sp401', 'switch_spine'),
      ],
      edges: [edge('ory-pe-1', 'oob401'), edge('ory-core-2', 'bl411'), edge('site:ory', 'sp401')],
    }
    expect(backboneDrawGraph(g)!.nodes).toEqual([])
  })

  test('test_backboneDrawGraph_borderLeafRole_isDroppedAndRoleDecidesNotTheName', () => {
    const graph = (role: string): LogicalGraph => ({
      nodes: [dev('dc1-pod1-border-leaf-1', role), dev('a-core-1', 'router_core'), dev('b-core-1', 'router_core')],
      edges: [edge('dc1-pod1-border-leaf-1', 'a-core-1'), edge('a-core-1', 'b-core-1')],
    })
    expect(ids(backboneDrawGraph(graph('Border Leaf'))!.nodes)).toEqual(['a-core-1', 'b-core-1'])
    expect(ids(backboneDrawGraph(graph(''))!.nodes)).toContain('dc1-pod1-border-leaf-1')
  })

  test('test_backboneDrawGraph_peAndOobFirewallRoles_areKept', () => {
    const roles = ['firewall_oob', 'router_mpls', 'router_pe', 'router_edge']
    const nodes = [...roles.map((r, i) => dev(`d${i}`, r)), ...roles.map((r, i) => dev(`e${i}`, r, 'ams1'))]
    const g: LogicalGraph = { nodes, edges: roles.map((_, i) => edge(`d${i}`, `e${i}`)) }
    expect(backboneDrawGraph(g)).toBe(g)
  })

  test('test_backboneDrawGraph_nothingHidden_returnsSameObject', () => {
    const g: LogicalGraph = {
      nodes: [dev('a-core-1', 'router_core'), dev('b-pe-1', 'router_pe')],
      edges: [edge('a-core-1', 'b-pe-1')],
    }
    expect(backboneDrawGraph(g)).toBe(g)
  })

  test('test_backboneDrawGraph_null_returnsNull', () => {
    expect(backboneDrawGraph(null)).toBeNull()
  })

  test('test_backboneDrawGraph_nodeWithoutEdgesInInput_isKept', () => {
    const lonely = dev('lonely-pe-1', 'router_pe')
    const g: LogicalGraph = {
      nodes: [lonely, dev('a-core-1', 'router_core'), dev('b-core-1', 'router_core')],
      edges: [edge('a-core-1', 'b-core-1')],
    }
    expect(backboneDrawGraph(g)).toBe(g)
    const withFabric: LogicalGraph = {
      nodes: [...g.nodes, dev('bl411', 'switch_border_leaf')],
      edges: [...g.edges, edge('bl411', 'a-core-1')],
    }
    expect(ids(backboneDrawGraph(withFabric)!.nodes)).toEqual(['a-core-1', 'b-core-1', 'lonely-pe-1'])
  })
})
