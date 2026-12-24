import { describe, expect, test, vi, afterEach } from 'vitest'
import { resolveTopology } from '../src/topology'
import { createNetstatexClient } from '../src/netstatex'

afterEach(() => {
  vi.restoreAllMocks()
})

// ─────────────────────────────────────────────────────────────────────────────
// Collector DTO test fixtures
// These carry every addressed upstream field from the design notes to prove
// the join strips them: neighbor_ipv4, neighbor_ipv6, router_id, addresses,
// neighbor_addresses, prefix, neighbor_router_id, neighbor_address,
// designated_router, management_addresses, chassis_id, a MAC port_id, a dotted area.
// ─────────────────────────────────────────────────────────────────────────────

const LINK_PRESENT = {
  a: {
    device: 'edge-router-1',
    interface: 'et-0/0/0.0',
    chassis_id: '00:11:22:33:44:55',
    port_id: 'et-0/0/0',
    system_name: 'edge-router-1.example.net',
    management_addresses: ['192.0.2.1'],
  },
  b: {
    device: 'spine-01',
    interface: 'et-0/0/1.0',
    chassis_id: '00:11:22:33:44:66',
    port_id: 'et-0/0/1',
    system_name: 'spine-01.example.net',
    management_addresses: ['192.0.2.2'],
  },
  state: 'PRESENT' as const,
  confirmed: true,
  last_seen: '2026-09-04T09:00:00Z',
}

const LINK_REMOVED = {
  ...LINK_PRESENT,
  a: { ...LINK_PRESENT.a, device: 'r-removed', interface: 'et-1/0/0' },
  state: 'REMOVED' as const,
}

const LINK_UNMONITORED = {
  a: {
    device: 'edge-router-1',
    interface: 'et-0/0/2.0',
    chassis_id: '00:11:22:33:44:55',
    port_id: 'et-0/0/2',
    system_name: 'edge-router-1.example.net',
    management_addresses: ['192.0.2.1'],
  },
  b: {
    device: null,
    interface: null,
    chassis_id: '00:11:22:33:44:77',
    port_id: 'eth0',
    system_name: 'bmc-server-1',
    management_addresses: [],
  },
  state: 'PRESENT' as const,
  confirmed: false,
  last_seen: '2026-09-04T09:00:00Z',
}

const LINK_MAC_PORTID = {
  a: {
    device: 'edge-router-1',
    interface: 'et-0/0/3.0',
    chassis_id: '00:11:22:33:44:55',
    port_id: 'et-0/0/3',
    system_name: 'edge-router-1.example.net',
    management_addresses: [],
  },
  b: {
    device: null,
    interface: null,
    chassis_id: '00:11:22:33:44:88',
    port_id: '00:11:22:33:44:88',
    system_name: 'host-with-mac',
    management_addresses: [],
  },
  state: 'PRESENT' as const,
  confirmed: false,
  last_seen: '2026-09-04T09:00:00Z',
}

const LINK_NO_PORTID = {
  a: {
    device: 'edge-router-1',
    interface: 'et-0/0/4.0',
    chassis_id: '00:11:22:33:44:55',
    port_id: 'et-0/0/4',
    system_name: 'edge-router-1.example.net',
    management_addresses: [],
  },
  b: {
    device: null,
    interface: null,
    chassis_id: '00:11:22:33:44:99',
    port_id: null,
    system_name: 'host-no-port',
    management_addresses: [],
  },
  state: 'PRESENT' as const,
  confirmed: false,
  last_seen: '2026-09-04T09:00:00Z',
}

// Two different chassis with the same system_name
const LINK_SAME_SYSNAME_1 = {
  a: {
    device: 'edge-router-1',
    interface: 'et-0/0/5.0',
    chassis_id: '00:11:22:33:44:55',
    port_id: 'et-0/0/5',
    system_name: 'edge-router-1.example.net',
    management_addresses: [],
  },
  b: {
    device: null,
    interface: null,
    chassis_id: 'aa:bb:cc:dd:ee:01',
    port_id: 'eth0',
    system_name: 'dup-hostname',
    management_addresses: [],
  },
  state: 'PRESENT' as const,
  confirmed: false,
  last_seen: '2026-09-04T09:00:00Z',
}

const LINK_SAME_SYSNAME_2 = {
  a: {
    device: 'edge-router-1',
    interface: 'et-0/0/6.0',
    chassis_id: '00:11:22:33:44:55',
    port_id: 'et-0/0/6',
    system_name: 'edge-router-1.example.net',
    management_addresses: [],
  },
  b: {
    device: null,
    interface: null,
    chassis_id: 'aa:bb:cc:dd:ee:02',
    port_id: 'eth1',
    system_name: 'dup-hostname',
    management_addresses: [],
  },
  state: 'PRESENT' as const,
  confirmed: false,
  last_seen: '2026-09-04T09:00:00Z',
}

// IS-IS adjacency fixtures
const ISIS_ADJ_UP = {
  device: 'edge-router-1',
  interface: 'et-0/0/0.0',
  level: 2,
  system_id: '0000.0000.0001',
  state: 'UP',
  type: 'LEVEL_2',
  neighbor_ipv4: '198.51.100.1',
  neighbor_ipv6: '2001:db8::1',
  neighbor_hostname: null,
  area_addresses: ['49.0001'],
  up_since: '2026-09-02T00:00:04Z',
  telemetry_state: 'LIVE',
  last_update: '2026-09-02T00:00:04Z',
}

const ISIS_ADJ_STALE = {
  ...ISIS_ADJ_UP,
  interface: 'et-0/0/1.0',
  system_id: '0000.0000.0002',
  telemetry_state: 'STALE',
}

const ISIS_ADJ_DOWN = {
  ...ISIS_ADJ_UP,
  interface: 'et-0/0/7.0',
  system_id: '0000.0000.0003',
  state: 'DOWN',
}

const ISIS_ADJ_REMOVED = {
  ...ISIS_ADJ_UP,
  interface: 'et-0/0/8.0',
  system_id: '0000.0000.0004',
  state: 'REMOVED',
}

// LSDB fixtures
const LSDB_SOURCES_LIVE = [
  { device: 'edge-router-1', telemetry_state: 'LIVE', synced_at: '2026-09-25T00:00:01Z' },
]

const LSDB_SOURCES_STALE = [
  { device: 'edge-router-1', telemetry_state: 'STALE', synced_at: '2026-09-25T00:00:01Z' },
]

const LSDB_NODES = [
  {
    level: 2,
    system_id: '0000.0000.0001',
    hostname: 'spine-01',
    router_id: '192.0.2.10',
    srgb: [{ base: 900000, range: 65536 }],
    sr_flags: ['IPV4_MPLS'],
    sr_algorithms: ['SPF'],
    prefix_sids: [
      { prefix: '198.51.100.128/32', index: 128, label: 900128, flags: ['NODE'], algorithm: 0 },
    ],
    sources: ['edge-router-1'],
    last_update: '2026-09-25T00:00:01Z',
  },
  {
    level: 2,
    system_id: '0000.0000.0002',
    hostname: 'edge-router-1',
    router_id: '192.0.2.11',
    srgb: [{ base: 900000, range: 65536 }],
    sr_flags: ['IPV4_MPLS'],
    sr_algorithms: ['SPF'],
    prefix_sids: [
      { prefix: '198.51.100.129/32', index: 129, label: 900129, flags: ['NODE'], algorithm: 0 },
    ],
    sources: ['edge-router-1'],
    last_update: '2026-09-25T00:00:01Z',
  },
]

const LSDB_LINKS = [
  {
    level: 2,
    two_way: true,
    a: {
      system_id: '0000.0000.0001',
      hostname: 'spine-01',
      metric: 10,
      addresses: ['198.51.100.0'],
      neighbor_addresses: ['198.51.100.1'],
      adj_sids: [{ value: 34, label: 34, flags: ['VALUE', 'LOCAL'], weight: 0 }],
    },
    b: {
      system_id: '0000.0000.0002',
      hostname: 'edge-router-1',
      metric: 10,
      addresses: ['198.51.100.1'],
      neighbor_addresses: ['198.51.100.0'],
      adj_sids: [{ value: 23, label: 23, flags: ['VALUE', 'LOCAL'], weight: 0 }],
    },
  },
]

// adj-SID without label (uses value)
const LSDB_LINKS_NO_LABEL = [
  {
    level: 2,
    two_way: true,
    a: {
      system_id: '0000.0000.0001',
      hostname: 'spine-01',
      metric: 10,
      addresses: ['198.51.100.0'],
      neighbor_addresses: ['198.51.100.1'],
      adj_sids: [{ value: 55, label: null, flags: ['VALUE', 'LOCAL'], weight: 0 }],
    },
    b: {
      system_id: '0000.0000.0002',
      hostname: 'edge-router-1',
      metric: 10,
      addresses: ['198.51.100.1'],
      neighbor_addresses: ['198.51.100.0'],
      adj_sids: [{ value: 44, label: null, flags: ['VALUE', 'LOCAL'], weight: 0 }],
    },
  },
]

// OSPF adjacency fixtures
const OSPF_ADJ_FULL = {
  device: 'edge-router-1',
  network_instance: 'DEFAULT',
  process: '33',
  area: '10',
  interface: 'TenGigE0/0/0/3',
  neighbor_router_id: '198.51.100.106',
  state: 'FULL',
  neighbor_address: '198.51.100.107',
  priority: 1,
  designated_router: '0.0.0.0',
  backup_designated_router: '0.0.0.0',
  up_since: '2026-09-27T10:00:00Z',
  telemetry_state: 'LIVE',
  last_update: '2026-09-27T12:00:00Z',
}

// OSPF with dotted-quad area
const OSPF_ADJ_DOTTED_AREA = {
  ...OSPF_ADJ_FULL,
  area: '0.0.0.10',
}

// ─────────────────────────────────────────────────────────────────────────────
// resolveTopology tests
// ─────────────────────────────────────────────────────────────────────────────

describe('resolveTopology', () => {
  test('test_resolveTopology_removedLink_omitted', () => {
    const raw = {
      links: [LINK_PRESENT, LINK_REMOVED],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // REMOVED link should not appear
    expect(facts.some(f => f.device === 'r-removed')).toBe(false)
    // PRESENT link should appear
    expect(facts.some(f => f.device === 'edge-router-1' && f.layer === 'physical')).toBe(true)
  })

  test('test_resolveTopology_unmonitoredFarEnd_systemName', () => {
    const raw = {
      links: [LINK_UNMONITORED],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // b.device is null, so remote should be derived from system_name
    const fact = facts.find(f => f.iface === 'et-0/0/2.0')
    expect(fact).toBeDefined()
    expect(fact!.remote).toBe('bmc-server-1')
    expect(fact!.remoteIface).toBe('eth0')
    // chassis_id must not leak
    expect(JSON.stringify(facts)).not.toContain('00:11:22:33:44:77')
  })

  test('test_resolveTopology_twoChassisSameSystemName_distinctRemotes', () => {
    const raw = {
      links: [LINK_SAME_SYSNAME_1, LINK_SAME_SYSNAME_2],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    const remotes = facts.filter(f => f.remote?.startsWith('dup-hostname')).map(f => f.remote)
    // Two distinct chassis with same system_name -> 'dup-hostname' and 'dup-hostname#2'
    expect(remotes).toHaveLength(2)
    expect(remotes.sort()).toEqual(['dup-hostname', 'dup-hostname#2'])
  })

  test('test_resolveTopology_macPortId_nulled', () => {
    const raw = {
      links: [LINK_MAC_PORTID],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    const fact = facts.find(f => f.iface === 'et-0/0/3.0')
    expect(fact).toBeDefined()
    // MAC port_id should be nulled
    expect(fact!.remoteIface).toBeNull()
    // chassis_id must not leak
    expect(JSON.stringify(facts)).not.toContain('00:11:22:33:44:88')
  })

  test('test_resolveTopology_missingPortId_nullRemoteIface', () => {
    const raw = {
      links: [LINK_NO_PORTID],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    const fact = facts.find(f => f.iface === 'et-0/0/4.0')
    expect(fact).toBeDefined()
    expect(fact!.remoteIface).toBeNull()
  })

  test('test_resolveTopology_isisNeighbour_resolvedByLldp', () => {
    // A link on the same port (base interface match) with exactly one PRESENT link,
    // one distinct neighbour id, and the far port carries an adjacency itself
    const linkForAdj = {
      a: {
        device: 'edge-router-1',
        interface: 'et-0/0/0.0',
        chassis_id: '00:11:22:33:44:55',
        port_id: 'et-0/0/0',
        system_name: 'edge-router-1.example.net',
        management_addresses: [],
      },
      b: {
        device: 'spine-01',
        interface: 'et-0/0/1.0',
        chassis_id: '00:11:22:33:44:66',
        port_id: 'et-0/0/1',
        system_name: 'spine-01.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-09-04T09:00:00Z',
    }
    // IS-IS adjacency on the A side
    const isisA = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    // IS-IS adjacency on the B side (reciprocal) to edge-router-1
    const isisB = {
      device: 'spine-01',
      interface: 'et-0/0/1.0',
      level: 2,
      system_id: '0000.0000.0002',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.2',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [linkForAdj],
      isisAdjacencies: [isisA, isisB],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // IS-IS fact for edge-router-1 should have remote resolved to spine-01
    const isisFact = facts.find(f => f.device === 'edge-router-1' && f.layer === 'isis')
    expect(isisFact).toBeDefined()
    expect(isisFact!.remote).toBe('spine-01')
    // system_id must not leak
    expect(JSON.stringify(facts)).not.toContain('0000.0000.0001')
    expect(JSON.stringify(facts)).not.toContain('0000.0000.0002')
  })

  test('test_resolveTopology_isisNeighbour_resolvedFromBSideOfLink', () => {
    // Link emitted from the B side (alphabetically first)
    const linkFromB = {
      a: {
        device: 'spine-01',
        interface: 'et-0/0/1.0',
        chassis_id: '00:11:22:33:44:66',
        port_id: 'et-0/0/1',
        system_name: 'spine-01.example.net',
        management_addresses: [],
      },
      b: {
        device: 'edge-router-1',
        interface: 'et-0/0/0.0',
        chassis_id: '00:11:22:33:44:55',
        port_id: 'et-0/0/0',
        system_name: 'edge-router-1.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-09-04T09:00:00Z',
    }
    const isisOnEdge = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    const isisOnSpine = {
      device: 'spine-01',
      interface: 'et-0/0/1.0',
      level: 2,
      system_id: '0000.0000.0002',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.2',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [linkFromB],
      isisAdjacencies: [isisOnEdge, isisOnSpine],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // edge-router-1 is in the B side of the link, should still resolve neighbor
    const isisFact = facts.find(f => f.device === 'edge-router-1' && f.layer === 'isis')
    expect(isisFact).toBeDefined()
    expect(isisFact!.remote).toBe('spine-01')
  })

  test('test_resolveTopology_subinterfacesDistinctNeighbours_notResolvedByLldp', () => {
    // Two subinterfaces on the same base interface with different neighbours -> no LLDP resolution
    const link = {
      a: {
        device: 'edge-router-1',
        interface: 'et-0/0/0.0',
        chassis_id: '00:11:22:33:44:55',
        port_id: 'et-0/0/0',
        system_name: 'edge-router-1.example.net',
        management_addresses: [],
      },
      b: {
        device: 'spine-01',
        interface: 'et-0/0/1.0',
        chassis_id: '00:11:22:33:44:66',
        port_id: 'et-0/0/1',
        system_name: 'spine-01.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-09-04T09:00:00Z',
    }
    // Two IS-IS adjacencies on subinterfaces with DIFFERENT neighbour system_ids
    const isisUnit0 = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    const isisUnit100 = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.100',
      level: 2,
      system_id: '0000.0000.0099',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.99',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    // Reciprocal adjacency on the B side but only for one system_id
    const isisOnSpine = {
      device: 'spine-01',
      interface: 'et-0/0/1.0',
      level: 2,
      system_id: '0000.0000.0002',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.2',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [link],
      isisAdjacencies: [isisUnit0, isisUnit100, isisOnSpine],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // With multiple distinct neighbour ids, LLDP coincidence doesn't apply
    // The IS-IS facts should have null remote (unresolved)
    const isisFacts = facts.filter(f => f.device === 'edge-router-1' && f.layer === 'isis')
    // Without LSDB, the system_ids stay unresolved
    expect(isisFacts.every(f => f.remote === null)).toBe(true)
  })

  test('test_resolveTopology_noReciprocalAdjacency_notResolvedByLldp', () => {
    // Link exists but far port has no adjacency -> no resolution
    const link = {
      a: {
        device: 'edge-router-1',
        interface: 'et-0/0/0.0',
        chassis_id: '00:11:22:33:44:55',
        port_id: 'et-0/0/0',
        system_name: 'edge-router-1.example.net',
        management_addresses: [],
      },
      b: {
        device: 'spine-01',
        interface: 'et-0/0/1.0',
        chassis_id: '00:11:22:33:44:66',
        port_id: 'et-0/0/1',
        system_name: 'spine-01.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-09-04T09:00:00Z',
    }
    // Adjacency only on edge-router-1, no adjacency on spine-01
    const isisOnEdge = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [link],
      isisAdjacencies: [isisOnEdge],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // Without reciprocal adjacency, LLDP coincidence doesn't resolve
    const isisFact = facts.find(f => f.device === 'edge-router-1' && f.layer === 'isis')
    expect(isisFact).toBeDefined()
    expect(isisFact!.remote).toBeNull()
  })

  test('test_resolveTopology_conflictingCandidates_unresolved', () => {
    // Two different sources (LLDP + LSDB) disagree on the mapping for a system_id
    const link = {
      a: {
        device: 'edge-router-1',
        interface: 'et-0/0/0.0',
        chassis_id: '00:11:22:33:44:55',
        port_id: 'et-0/0/0',
        system_name: 'edge-router-1.example.net',
        management_addresses: [],
      },
      b: {
        device: 'spine-01',
        interface: 'et-0/0/1.0',
        chassis_id: '00:11:22:33:44:66',
        port_id: 'et-0/0/1',
        system_name: 'spine-01.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-09-04T09:00:00Z',
    }
    const isisA = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    const isisB = {
      device: 'spine-01',
      interface: 'et-0/0/1.0',
      level: 2,
      system_id: '0000.0000.0002',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.2',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    // LSDB says system_id 0000.0000.0001 is "different-device"
    const conflictingNode = {
      level: 2,
      system_id: '0000.0000.0001',
      hostname: 'different-device',
      router_id: '192.0.2.100',
      srgb: [],
      sr_flags: [],
      sr_algorithms: [],
      prefix_sids: [],
      sources: ['edge-router-1'],
      last_update: '2026-09-25T00:00:01Z',
    }

    const raw = {
      links: [link],
      isisAdjacencies: [isisA, isisB],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: [conflictingNode],
        links: [],
      },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // LLDP says 0000.0000.0001 -> spine-01, LSDB says -> different-device
    // Conflict leaves it unresolved
    const isisFact = facts.find(f => f.device === 'edge-router-1' && f.layer === 'isis')
    expect(isisFact).toBeDefined()
    expect(isisFact!.remote).toBeNull()
  })

  test('test_resolveTopology_lagAdjacency_usesLearnedId', () => {
    // LAG member ports share an adjacency; LLDP resolution through the bundle
    const lagLink = {
      a: {
        device: 'edge-router-1',
        interface: 'ae0',
        chassis_id: '00:11:22:33:44:55',
        port_id: 'ae0',
        system_name: 'edge-router-1.example.net',
        management_addresses: [],
      },
      b: {
        device: 'spine-01',
        interface: 'ae0',
        chassis_id: '00:11:22:33:44:66',
        port_id: 'ae0',
        system_name: 'spine-01.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-09-04T09:00:00Z',
    }
    const isisOnLag = {
      device: 'edge-router-1',
      interface: 'ae0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    const isisOnSpineLag = {
      device: 'spine-01',
      interface: 'ae0.0',
      level: 2,
      system_id: '0000.0000.0002',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.2',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [lagLink],
      isisAdjacencies: [isisOnLag, isisOnSpineLag],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // ae0.0 -> ae0 (base interface), LLDP coincidence resolves
    const isisFact = facts.find(f => f.device === 'edge-router-1' && f.layer === 'isis')
    expect(isisFact).toBeDefined()
    expect(isisFact!.remote).toBe('spine-01')
  })

  test('test_resolveTopology_lsdbHostname_resolvesId', () => {
    const isisAdj = {
      device: 'edge-router-1',
      interface: 'et-0/0/10.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [],
      isisAdjacencies: [isisAdj],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: LSDB_NODES,
        links: [],
      },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // LSDB says 0000.0000.0001 -> spine-01
    const isisFact = facts.find(f => f.device === 'edge-router-1' && f.layer === 'isis')
    expect(isisFact).toBeDefined()
    expect(isisFact!.remote).toBe('spine-01')
    // router_id must not leak
    expect(JSON.stringify(facts)).not.toContain('192.0.2.10')
  })

  test('test_resolveTopology_staleAdjacency_notUp', () => {
    const raw = {
      links: [],
      isisAdjacencies: [ISIS_ADJ_STALE],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    const isisFact = facts.find(f => f.layer === 'isis')
    expect(isisFact).toBeDefined()
    expect(isisFact!.up).toBe(false)
    expect(isisFact!.label).toContain('stale')
  })

  test('test_resolveTopology_noLiveLsdbSource_noSrNoMetric', () => {
    const isisAdj = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [],
      isisAdjacencies: [isisAdj],
      isisTopology: {
        sources: LSDB_SOURCES_STALE,
        nodes: LSDB_NODES,
        links: LSDB_LINKS,
      },
      ospfAdjacencies: [],
    }
    const { facts, nodeSids } = resolveTopology(raw)
    // All LSDB sources are STALE -> no SR facts, no metrics, no node SIDs
    expect(facts.some(f => f.layer === 'sr')).toBe(false)
    expect(facts.every(f => !f.label.includes('metric'))).toBe(true)
    expect(Object.keys(nodeSids)).toHaveLength(0)
  })

  test('test_resolveTopology_lsdb_nodeSidAndAdjSid', () => {
    const isisAdj = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [],
      isisAdjacencies: [isisAdj],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: LSDB_NODES,
        links: LSDB_LINKS,
      },
      ospfAdjacencies: [],
    }
    const { facts, nodeSids } = resolveTopology(raw)
    // Node SIDs from LSDB (algorithm 0, NODE flag, lowest prefix)
    expect(nodeSids['spine-01']).toBe(900128)
    expect(nodeSids['edge-router-1']).toBe(900129)
    // SR pair fact
    const srFact = facts.find(f => f.layer === 'sr')
    expect(srFact).toBeDefined()
    expect(srFact!.iface).toBeNull()
    expect(srFact!.label).toContain('adj-SID')
    // prefix must not leak
    expect(JSON.stringify(facts)).not.toContain('198.51.100.128')
    expect(JSON.stringify(nodeSids)).not.toContain('198.51.100')
  })

  test('test_resolveTopology_liveLsdb_isisFactCarriesOwnDirectionMetric', () => {
    // LSDB link: spine-01 advertises 10 toward edge-router-1, edge-router-1 advertises 20 back
    const adj = (device: string, iface: string, systemId: string) => ({
      device,
      interface: iface,
      level: 2,
      system_id: systemId,
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: null,
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    })
    const links = [{ ...LSDB_LINKS[0]!, a: { ...LSDB_LINKS[0]!.a, metric: 10 }, b: { ...LSDB_LINKS[0]!.b, metric: 20 } }]
    const raw = {
      links: [],
      isisAdjacencies: [adj('edge-router-1', 'et-0/0/0.0', '0000.0000.0001'), adj('spine-01', 'et-0/0/1.0', '0000.0000.0002')],
      isisTopology: { sources: LSDB_SOURCES_LIVE, nodes: LSDB_NODES, links },
      ospfAdjacencies: [],
    }
    const isis = resolveTopology(raw).facts.filter((f) => f.layer === 'isis')
    expect(isis.find((f) => f.device === 'edge-router-1')).toMatchObject({ remote: 'spine-01', metric: 20 })
    expect(isis.find((f) => f.device === 'spine-01')).toMatchObject({ remote: 'edge-router-1', metric: 10 })
  })

  test('test_resolveTopology_sameRouterPairOnL2AndL1_l2MetricKept', () => {
    // the L2 link comes first: without the level guard, the L1 metric (99) would overwrite it
    const l2 = { ...LSDB_LINKS[0]!, level: 2, a: { ...LSDB_LINKS[0]!.a, metric: 10 }, b: { ...LSDB_LINKS[0]!.b, metric: 20 } }
    const l1 = { ...l2, level: 1, a: { ...l2.a, metric: 99 }, b: { ...l2.b, metric: 99 } }
    const raw = {
      links: [],
      isisAdjacencies: [{
        device: 'edge-router-1', interface: 'et-0/0/0.0', level: 2, system_id: '0000.0000.0001', state: 'UP',
        type: 'LEVEL_2', neighbor_ipv4: null, neighbor_ipv6: null, neighbor_hostname: null, area_addresses: [],
        up_since: '2026-09-02T00:00:04Z', telemetry_state: 'LIVE', last_update: '2026-09-02T00:00:04Z',
      }],
      isisTopology: { sources: LSDB_SOURCES_LIVE, nodes: LSDB_NODES, links: [l2, l1] },
      ospfAdjacencies: [],
    }
    expect(resolveTopology(raw).facts.find((f) => f.layer === 'isis')!.metric).toBe(20)
  })

  test('test_resolveTopology_staleLsdb_isisFactMetricNull', () => {
    const raw = {
      links: [],
      isisAdjacencies: [{
        device: 'edge-router-1', interface: 'et-0/0/0.0', level: 2, system_id: '0000.0000.0001', state: 'UP',
        type: 'LEVEL_2', neighbor_ipv4: null, neighbor_ipv6: null, neighbor_hostname: null, area_addresses: [],
        up_since: '2026-09-02T00:00:04Z', telemetry_state: 'LIVE', last_update: '2026-09-02T00:00:04Z',
      }],
      isisTopology: { sources: LSDB_SOURCES_STALE, nodes: LSDB_NODES, links: LSDB_LINKS },
      ospfAdjacencies: [],
    }
    expect(resolveTopology(raw).facts.find((f) => f.layer === 'isis')!.metric).toBeNull()
  })

  test('test_resolveTopology_adjSidWithoutLabel_usesValue', () => {
    const isisAdj = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }

    const raw = {
      links: [],
      isisAdjacencies: [isisAdj],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: LSDB_NODES,
        links: LSDB_LINKS_NO_LABEL,
      },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    const srFact = facts.find(f => f.layer === 'sr')
    expect(srFact).toBeDefined()
    // adj-SID uses value when label is null
    expect(srFact!.label).toContain('55')
    expect(srFact!.label).toContain('44')
  })

  test('test_resolveTopology_srBothLevels_onePairFact', () => {
    const isisAdjL1 = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 1,
      system_id: '0000.0000.0001',
      state: 'UP',
      type: 'LEVEL_1',
      neighbor_ipv4: '198.51.100.1',
      neighbor_ipv6: null,
      neighbor_hostname: null,
      area_addresses: ['49.0001'],
      up_since: '2026-09-02T00:00:04Z',
      telemetry_state: 'LIVE',
      last_update: '2026-09-02T00:00:04Z',
    }
    const isisAdjL2 = {
      ...isisAdjL1,
      level: 2,
      type: 'LEVEL_2',
    }
    // LSDB entries for both levels
    const lsdbNodesL1 = LSDB_NODES.map(n => ({ ...n, level: 1 }))
    const lsdbLinksL1 = LSDB_LINKS.map(l => ({ ...l, level: 1 }))

    const raw = {
      links: [],
      isisAdjacencies: [isisAdjL1, isisAdjL2],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: [...lsdbNodesL1, ...LSDB_NODES],
        links: [...lsdbLinksL1, ...LSDB_LINKS],
      },
      ospfAdjacencies: [],
    }
    const { facts } = resolveTopology(raw)
    // Only one SR pair fact (L2 preferred)
    const srFacts = facts.filter(f => f.layer === 'sr')
    expect(srFacts).toHaveLength(1)
  })

  test('test_resolveTopology_dottedQuadArea_labelHasNoDottedQuad', () => {
    const raw = {
      links: [],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [OSPF_ADJ_DOTTED_AREA],
    }
    const { facts } = resolveTopology(raw)
    const ospfFact = facts.find(f => f.layer === 'ospf')
    expect(ospfFact).toBeDefined()
    // Dotted-quad area "0.0.0.10" should be converted to integer "10"
    expect(ospfFact!.label).not.toContain('0.0.0.10')
    expect(ospfFact!.label).toContain('area 10')
  })

  test('test_resolveTopology_ospf_routerIdNeverEmitted', () => {
    const raw = {
      links: [],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [OSPF_ADJ_FULL],
    }
    const { facts } = resolveTopology(raw)
    // No router_id, neighbor_router_id, designated_router, backup_designated_router in output
    const output = JSON.stringify(facts)
    expect(output).not.toContain('198.51.100.106')
    expect(output).not.toContain('198.51.100.107')
    expect(output).not.toContain('0.0.0.0')
    expect(output).not.toContain('neighbor_router')
    expect(output).not.toContain('designated_router')
  })

  test('test_resolveTopology_ospfPhysicalUnambiguousLldp_resolvesRemoteFromEitherLinkSide', () => {
    const linkMonitored = {
      a: {
        device: 'rtr-pe-bru01',
        interface: 'TenGigE0/0/0/3',
        chassis_id: '00:aa:bb:cc:dd:01',
        port_id: 'TenGigE0/0/0/3',
        system_name: 'rtr-pe-bru01',
      },
      b: {
        device: 'rtr-pe-bru02',
        interface: 'TenGigE0/0/0/3',
        chassis_id: '00:aa:bb:cc:dd:02',
        port_id: 'TenGigE0/0/0/3',
        system_name: 'rtr-pe-bru02',
      },
      state: 'PRESENT' as const,
      confirmed: true,
    }
    const linkUnmonitored = {
      a: {
        device: 'rtr-pe-bru02',
        interface: 'TenGigE0/0/0/6',
        chassis_id: '00:aa:bb:cc:dd:02',
        port_id: 'TenGigE0/0/0/6',
        system_name: 'rtr-pe-bru02',
      },
      b: {
        device: null,
        interface: null,
        chassis_id: '00:aa:bb:cc:dd:03',
        port_id: 'TenGigE0/0/0/6',
        system_name: 'rtr-pe-bud03.example.net',
      },
      state: 'PRESENT' as const,
      confirmed: false,
    }
    const raw = {
      links: [linkMonitored, linkUnmonitored],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [
        {
          device: 'rtr-pe-bru02',
          interface: 'TenGigE0/0/0/3',
          area: '10',
          neighbor_router_id: '198.51.100.101',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        {
          device: 'rtr-pe-bru02',
          interface: 'TenGigE0/0/0/6',
          area: '10',
          neighbor_router_id: '198.51.100.102',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
      ],
    }
    const { facts } = resolveTopology(raw)
    const ospfFacts = facts.filter((f) => f.layer === 'ospf')
    expect(ospfFacts).toHaveLength(2)

    const p2pMonitored = ospfFacts.find((f) => f.iface === 'TenGigE0/0/0/3')
    expect(p2pMonitored?.remote).toBe('rtr-pe-bru01')
    expect(p2pMonitored?.remoteIface).toBe('TenGigE0/0/0/3')

    const p2pUnmonitored = ospfFacts.find((f) => f.iface === 'TenGigE0/0/0/6')
    expect(p2pUnmonitored?.remote).toBe('rtr-pe-bud03.example.net')
    expect(p2pUnmonitored?.remoteIface).toBe('TenGigE0/0/0/6')

    const serialized = JSON.stringify(facts)
    expect(serialized).not.toContain('198.51.100.101')
    expect(serialized).not.toContain('198.51.100.102')
  })

  test('test_resolveTopology_ospfSubinterfaceAndAmbiguousLldp_keepsRemoteNull', () => {
    const l2Trunk = {
      a: {
        device: 'rtr-pe-bru02',
        interface: 'TenGigE0/0/0/14',
        chassis_id: '00:aa:bb:cc:dd:02',
        port_id: 'TenGigE0/0/0/14',
        system_name: 'rtr-pe-bru02',
      },
      b: {
        device: 'bru-pe-2',
        interface: 'xe-0/0/10',
        chassis_id: '00:aa:bb:cc:dd:10',
        port_id: 'xe-0/0/10',
        system_name: 'bru-pe-2',
      },
      state: 'PRESENT' as const,
      confirmed: true,
    }
    const multiLldp1 = {
      a: {
        device: 'rtr-pe-bru02',
        interface: 'TenGigE0/0/0/8',
        chassis_id: '00:aa:bb:cc:dd:02',
        port_id: 'TenGigE0/0/0/8',
        system_name: 'rtr-pe-bru02',
      },
      b: {
        device: null,
        interface: null,
        chassis_id: '00:aa:bb:cc:dd:21',
        port_id: 'eth0',
        system_name: 'peer-a',
      },
      state: 'PRESENT' as const,
      confirmed: false,
    }
    const multiLldp2 = {
      ...multiLldp1,
      b: {
        device: null,
        interface: null,
        chassis_id: '00:aa:bb:cc:dd:22',
        port_id: 'eth1',
        system_name: 'peer-b',
      },
    }
    const broadcastLink = {
      a: {
        device: 'rtr-pe-bru02',
        interface: 'TenGigE0/0/0/9',
        chassis_id: '00:aa:bb:cc:dd:02',
        port_id: 'TenGigE0/0/0/9',
        system_name: 'rtr-pe-bru02',
      },
      b: {
        device: 'sw-lan-1',
        interface: 'Ethernet1',
        chassis_id: '00:aa:bb:cc:dd:30',
        port_id: 'Ethernet1',
        system_name: 'sw-lan-1',
      },
      state: 'PRESENT' as const,
      confirmed: true,
    }
    const raw = {
      links: [l2Trunk, multiLldp1, multiLldp2, broadcastLink],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [
        // Subinterface over L2 switch: must NOT inherit bru-pe-2
        {
          device: 'rtr-pe-bru02',
          interface: 'TenGigE0/0/0/14.3001',
          area: '10',
          neighbor_router_id: '198.51.100.110',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        // Ambiguous LLDP (2 peers on same physical port): must stay null
        {
          device: 'rtr-pe-bru02',
          interface: 'TenGigE0/0/0/8',
          area: '10',
          neighbor_router_id: '198.51.100.111',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        // Multiple OSPF peers on one physical interface (broadcast LAN): must stay null
        {
          device: 'rtr-pe-bru02',
          interface: 'TenGigE0/0/0/9',
          area: '10',
          neighbor_router_id: '198.51.100.112',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        {
          device: 'rtr-pe-bru02',
          interface: 'TenGigE0/0/0/9',
          area: '10',
          neighbor_router_id: '198.51.100.113',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
      ],
    }
    const { facts } = resolveTopology(raw)
    const ospfFacts = facts.filter((f) => f.layer === 'ospf')
    expect(ospfFacts).toHaveLength(4)
    for (const f of ospfFacts) {
      expect(f.remote, `expected null remote for ${f.iface}`).toBeNull()
      expect(f.remoteIface, `expected null remoteIface for ${f.iface}`).toBeNull()
    }
  })

  test('test_resolveTopology_inputPermutation_deterministicOutput', () => {
    // Constraint: Pure functions are deterministic (sorted output)
    // ISIS and OSPF adjacencies in different orders must produce identical facts
    const ISIS_A = {
      device: 'edge-router-1',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0001',
      state: 'UP',
      neighbor_hostname: null,
      telemetry_state: 'LIVE',
    }
    const ISIS_B = {
      device: 'edge-router-2',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0002',
      state: 'UP',
      neighbor_hostname: null,
      telemetry_state: 'LIVE',
    }
    const ISIS_C = {
      device: 'edge-router-3',
      interface: 'et-0/0/0.0',
      level: 2,
      system_id: '0000.0000.0003',
      state: 'UP',
      neighbor_hostname: null,
      telemetry_state: 'LIVE',
    }
    const OSPF_A = {
      device: 'edge-router-1',
      interface: 'TenGigE0/0/0/0',
      area: '0',
      neighbor_router_id: '198.51.100.1',
      state: 'FULL',
      telemetry_state: 'LIVE',
    }
    const OSPF_B = {
      device: 'edge-router-2',
      interface: 'TenGigE0/0/0/0',
      area: '0',
      neighbor_router_id: '198.51.100.2',
      state: 'FULL',
      telemetry_state: 'LIVE',
    }

    const order1 = {
      links: [],
      isisAdjacencies: [ISIS_A, ISIS_B, ISIS_C],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [OSPF_A, OSPF_B],
    }
    const order2 = {
      links: [],
      isisAdjacencies: [ISIS_C, ISIS_A, ISIS_B],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [OSPF_B, OSPF_A],
    }

    const r1 = resolveTopology(order1)
    const r2 = resolveTopology(order2)

    // Both permutations must produce identical JSON output (deterministic)
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2))
  })

  test('test_resolveTopology_lsdbPrefixedHostnameMatchesLldpSystemName_resolvesBothSidesMetricsSrAndNodeSid', () => {
    const link = {
      a: {
        device: 'bl411',
        interface: 'Ethernet53/1',
        chassis_id: '00:11:22:33:44:11',
        port_id: 'Ethernet53/1',
        system_name: 'dc1-room01-bl411.eu.example.net',
        management_addresses: [],
      },
      b: {
        device: 'ory-core-1',
        interface: 'et-0/0/6',
        chassis_id: '00:11:22:33:44:22',
        port_id: 'et-0/0/6',
        system_name: 'ory-core-1.eu.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-11-30T14:45:00Z',
    }
    const adjBlf = {
      device: 'bl411',
      interface: 'Ethernet53/1',
      level: 2,
      system_id: '0060.0001.0128',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: null,
      neighbor_ipv6: null,
      neighbor_hostname: 'ory-core-1',
      area_addresses: ['49.0001'],
      up_since: '2026-07-31T00:00:00Z',
      telemetry_state: 'LIVE',
      last_update: '2026-11-30T14:45:00Z',
    }
    const adjCore = {
      device: 'ory-core-1',
      interface: 'et-0/0/6.0',
      level: 2,
      system_id: '0100.0602.1211',
      state: 'UP',
      type: 'LEVEL_2',
      neighbor_ipv4: null,
      neighbor_ipv6: null,
      neighbor_hostname: 'dc1-room01-bl411',
      area_addresses: ['49.0001'],
      up_since: '2026-07-31T00:00:00Z',
      telemetry_state: 'LIVE',
      last_update: '2026-11-30T14:45:00Z',
    }
    const raw = {
      links: [link],
      isisAdjacencies: [adjBlf, adjCore],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: [
          {
            level: 2,
            system_id: '0060.0001.0128',
            hostname: 'ory-core-1',
            router_id: '10.1.1.128',
            srgb: [{ base: 900000, range: 65536 }],
            prefix_sids: [{ prefix: '10.1.1.128/32', index: 128, label: 900128, flags: ['NODE'], algorithm: 0 }],
          },
          {
            level: 2,
            system_id: '0100.0602.1211',
            hostname: 'dc1-room01-bl411',
            router_id: '10.6.22.211',
            srgb: [{ base: 900000, range: 65536 }],
            prefix_sids: [{ prefix: '10.6.21.211/32', index: 1011, label: 901011, flags: ['NODE'], algorithm: 0 }],
          },
        ],
        links: [
          {
            level: 2,
            two_way: true,
            a: {
              system_id: '0060.0001.0128',
              hostname: 'ory-core-1',
              metric: 1,
              adj_sids: [{ value: 29, label: 29, flags: ['VALUE', 'LOCAL'], weight: 0 }],
            },
            b: {
              system_id: '0100.0602.1211',
              hostname: 'dc1-room01-bl411',
              metric: 10,
              adj_sids: [{ value: 100000, label: 100000, flags: ['VALUE', 'LOCAL'], weight: 0 }],
            },
          },
        ],
      },
      ospfAdjacencies: [],
    }

    const { facts, nodeSids } = resolveTopology(raw)
    const isis = facts.filter((f) => f.layer === 'isis')
    expect(isis.find((f) => f.device === 'ory-core-1')).toMatchObject({ remote: 'bl411', metric: 1 })
    expect(isis.find((f) => f.device === 'bl411')).toMatchObject({ remote: 'ory-core-1', metric: 10 })
    expect(nodeSids['bl411']).toBe(901011)
    expect(nodeSids['dc1-room01-bl411']).toBeUndefined()
    const sr = facts.find((f) => f.layer === 'sr')
    expect(sr).toMatchObject({ device: 'bl411', remote: 'ory-core-1', label: 'adj-SID 100000/29' })
  })

  test('test_resolveTopology_lsdbNullHostnameWithLldpCoincidence_resolvesNodeSidAndSr', () => {
    const link = {
      a: {
        device: 'bl532',
        interface: 'Ethernet53/1',
        chassis_id: '00:11:22:33:44:31',
        port_id: 'Ethernet53/1',
        system_name: 'dc2-room12-bl532.eu.example.net',
        management_addresses: [],
      },
      b: {
        device: 'tls-core-1',
        interface: 'et-0/2/7',
        chassis_id: '00:11:22:33:44:32',
        port_id: 'et-0/2/7',
        system_name: 'tls-core-1.eu.example.net',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-11-30T14:45:00Z',
    }
    const raw = {
      links: [link],
      isisAdjacencies: [
        {
          device: 'bl532',
          interface: 'Ethernet53/1',
          level: 2,
          system_id: '0060.0001.0130',
          state: 'UP',
          neighbor_hostname: 'tls-core-1',
          telemetry_state: 'LIVE',
        },
        {
          device: 'tls-core-1',
          interface: 'et-0/2/7.0',
          level: 2,
          system_id: '0100.0702.1232',
          state: 'UP',
          neighbor_hostname: null,
          telemetry_state: 'LIVE',
        },
      ],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: [
          {
            level: 2,
            system_id: '0060.0001.0130',
            hostname: 'tls-core-1',
            router_id: '10.1.1.130',
            srgb: [{ base: 900000, range: 65536 }],
            prefix_sids: [{ prefix: '10.1.1.130/32', index: 130, label: 900130, flags: ['NODE'], algorithm: 0 }],
          },
          {
            level: 2,
            system_id: '0100.0702.1232',
            hostname: null,
            router_id: '10.7.22.232',
            srgb: [{ base: 900000, range: 65536 }],
            prefix_sids: [{ prefix: '10.7.21.232/32', index: 1232, label: 901232, flags: ['NODE'], algorithm: 0 }],
          },
        ],
        links: [
          {
            level: 2,
            two_way: true,
            a: {
              system_id: '0060.0001.0130',
              hostname: 'tls-core-1',
              metric: 1,
              adj_sids: [{ value: 16, label: 16, flags: ['VALUE', 'LOCAL'], weight: 0 }],
            },
            b: {
              system_id: '0100.0702.1232',
              hostname: null,
              metric: 10,
              adj_sids: [{ value: 100000, label: 100000, flags: ['VALUE', 'LOCAL'], weight: 0 }],
            },
          },
        ],
      },
      ospfAdjacencies: [],
    }

    const { facts, nodeSids } = resolveTopology(raw)
    const isis = facts.filter((f) => f.layer === 'isis')
    expect(isis.find((f) => f.device === 'tls-core-1')).toMatchObject({ remote: 'bl532', metric: 1 })
    expect(isis.find((f) => f.device === 'bl532')).toMatchObject({ remote: 'tls-core-1', metric: 10 })
    expect(nodeSids['bl532']).toBe(901232)
    const sr = facts.find((f) => f.layer === 'sr')
    expect(sr).toMatchObject({ device: 'bl532', remote: 'tls-core-1', label: 'adj-SID 100000/16' })
  })

  test('test_resolveTopology_lsdbPrefixedHostnameWithoutSystemName_reconcilesWithLldpSuffix', () => {
    const link = {
      a: {
        device: 'bl411',
        interface: 'Ethernet53/1',
        chassis_id: '00:11:22:33:44:11',
        port_id: 'Ethernet53/1',
        system_name: null,
        management_addresses: [],
      },
      b: {
        device: 'ory-core-1',
        interface: 'et-0/0/6',
        chassis_id: '00:11:22:33:44:22',
        port_id: 'et-0/0/6',
        system_name: null,
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-11-30T14:45:00Z',
    }
    const raw = {
      links: [link],
      isisAdjacencies: [
        {
          device: 'bl411',
          interface: 'Ethernet53/1',
          level: 2,
          system_id: '0060.0001.0128',
          state: 'UP',
          neighbor_hostname: 'ory-core-1',
          telemetry_state: 'LIVE',
        },
        {
          device: 'ory-core-1',
          interface: 'et-0/0/6.0',
          level: 2,
          system_id: '0100.0602.1211',
          state: 'UP',
          neighbor_hostname: 'dc1-room01-bl411',
          telemetry_state: 'LIVE',
        },
      ],
      isisTopology: {
        sources: LSDB_SOURCES_LIVE,
        nodes: [
          {
            level: 2,
            system_id: '0060.0001.0128',
            hostname: 'ory-core-1',
            router_id: '10.1.1.128',
            srgb: [],
            prefix_sids: [],
          },
          {
            level: 2,
            system_id: '0100.0602.1211',
            hostname: 'dc1-room01-bl411',
            router_id: '10.6.22.211',
            srgb: [],
            prefix_sids: [],
          },
        ],
        links: [
          {
            level: 2,
            two_way: true,
            a: { system_id: '0060.0001.0128', hostname: 'ory-core-1', metric: 1, adj_sids: [] },
            b: { system_id: '0100.0602.1211', hostname: 'dc1-room01-bl411', metric: 10, adj_sids: [] },
          },
        ],
      },
      ospfAdjacencies: [],
    }

    const { facts } = resolveTopology(raw)
    const isis = facts.filter((f) => f.layer === 'isis')
    expect(isis.find((f) => f.device === 'ory-core-1')).toMatchObject({ remote: 'bl411', metric: 1 })
    expect(isis.find((f) => f.device === 'bl411')).toMatchObject({ remote: 'ory-core-1', metric: 10 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// createNetstatexClient topology tests
// ─────────────────────────────────────────────────────────────────────────────

describe('createNetstatexClient topology', () => {
  test('test_createNetstatexClient_topology_ospf404_returnsRest', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/ospf/adjacencies')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
      }
      if (u.includes('/links')) {
        return Response.json([LINK_PRESENT])
      }
      if (u.includes('/isis/adjacencies')) {
        return Response.json([ISIS_ADJ_UP])
      }
      if (u.includes('/isis/topology')) {
        return Response.json({ sources: [], nodes: [], links: [] })
      }
      return Response.json({})
    })

    const client = createNetstatexClient('http://nsx:8090')
    const result = await client.topology!()
    // OSPF 404 -> layer dark, but rest of data present
    expect(result.facts.some(f => f.layer === 'physical')).toBe(true)
    expect(result.facts.some(f => f.layer === 'isis')).toBe(true)
    // No OSPF facts (404)
    expect(result.facts.some(f => f.layer === 'ospf')).toBe(false)
  })

  test('test_createNetstatexClient_topology_linksTimeout_reusesLastLinks', async () => {
    let callCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/links')) {
        callCount++
        if (callCount === 1) {
          // First call succeeds
          return Response.json([LINK_PRESENT])
        } else {
          // Second call fails
          throw new Error('timeout')
        }
      }
      if (u.includes('/isis/adjacencies')) {
        return Response.json([])
      }
      if (u.includes('/isis/topology')) {
        return Response.json({ sources: [], nodes: [], links: [] })
      }
      if (u.includes('/ospf/adjacencies')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
      }
      return Response.json({})
    })

    const client = createNetstatexClient('http://nsx:8090')
    // First call populates cache
    const result1 = await client.topology!()
    expect(result1.facts.some(f => f.layer === 'physical')).toBe(true)

    // Second call: /links fails, should reuse last good body
    const result2 = await client.topology!()
    expect(result2.facts.some(f => f.layer === 'physical')).toBe(true)
  })

  test('test_createNetstatexClient_topology_linksFailsNoPrior_rejects', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/links')) {
        throw new Error('connect ECONNREFUSED')
      }
      if (u.includes('/isis/adjacencies')) {
        return Response.json([])
      }
      if (u.includes('/isis/topology')) {
        return Response.json({ sources: [], nodes: [], links: [] })
      }
      if (u.includes('/ospf/adjacencies')) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
      }
      return Response.json({})
    })

    const client = createNetstatexClient('http://nsx:8090')
    // IS-IS endpoints still answer -> should not reject
    const result = await client.topology!()
    // No physical facts (links failed with no prior)
    expect(result.facts.some(f => f.layer === 'physical')).toBe(false)
    // But IS-IS was empty, so no facts at all from IS-IS either
    expect(result.facts.some(f => f.layer === 'isis')).toBe(false)
  })

  test('test_createNetstatexClient_topology_noEndpointAnswers_rejects', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('connect ECONNREFUSED')
    })

    const client = createNetstatexClient('http://nsx:8090')
    await expect(client.topology!()).rejects.toThrow()
  })

  test('test_createNetstatexClient_topology_usesFiveSecondTimeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/isis/topology')) {
        return Response.json({ sources: [], nodes: [], links: [] })
      }
      return Response.json([])
    })

    const client = createNetstatexClient('http://nsx:8090')
    await client.topology!()

    // topology() uses 5s timeout
    const topologyCalls = timeoutSpy.mock.calls.filter(([ms]) => ms === 5_000)
    expect(topologyCalls.length).toBeGreaterThan(0)
  })

  test('test_createNetstatexClient_topology_allFailAfterSuccess_rejects', async () => {
    // First call succeeds, second call ALL endpoints fail -> should reject (503 path)
    let callCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (callCount === 0) {
        // First round: all endpoints succeed
        if (u.includes('/links')) {
          return Response.json([LINK_PRESENT])
        }
        if (u.includes('/isis/adjacencies')) {
          return Response.json([ISIS_ADJ_UP])
        }
        if (u.includes('/isis/topology')) {
          callCount++ // increment on last endpoint of first round
          return Response.json({ sources: [], nodes: [], links: [] })
        }
        if (u.includes('/ospf/adjacencies')) {
          return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
        }
      }
      // Second round: all endpoints fail
      throw new Error('connect ECONNREFUSED')
    })

    const client = createNetstatexClient('http://nsx:8090')
    // First call succeeds
    const result1 = await client.topology!()
    expect(result1.facts.some(f => f.layer === 'physical')).toBe(true)

    // Second call: all endpoints fail. Even though we have cached data,
    // if no endpoint answered, we should reject -> routes 503
    await expect(client.topology!()).rejects.toThrow('no endpoint answered')
  })

  test('test_createNetstatexClient_topology_404DeletesLastGood', async () => {
    // First call succeeds for OSPF, second call 404 clears cache,
    // third call timeout should NOT reuse old cached data
    let ospfCallCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('/ospf/adjacencies')) {
        ospfCallCount++
        if (ospfCallCount === 1) {
          // First call succeeds
          return Response.json([OSPF_ADJ_FULL])
        }
        if (ospfCallCount === 2) {
          // Second call 404 - clears cache
          return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 })
        }
        // Third call timeout - should NOT reuse old cached data
        throw new Error('timeout')
      }
      if (u.includes('/links')) {
        return Response.json([LINK_PRESENT])
      }
      if (u.includes('/isis/adjacencies')) {
        return Response.json([])
      }
      if (u.includes('/isis/topology')) {
        return Response.json({ sources: [], nodes: [], links: [] })
      }
      return Response.json({})
    })

    const client = createNetstatexClient('http://nsx:8090')
    // First call: OSPF succeeds
    const result1 = await client.topology!()
    expect(result1.facts.some(f => f.layer === 'ospf')).toBe(true)

    // Second call: OSPF 404 -> layer dark, clears cache
    const result2 = await client.topology!()
    expect(result2.facts.some(f => f.layer === 'ospf')).toBe(false)

    // Third call: OSPF timeout - should NOT have any OSPF data (cache was cleared by 404)
    const result3 = await client.topology!()
    expect(result3.facts.some(f => f.layer === 'ospf')).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// scopeTopology tests
// ─────────────────────────────────────────────────────────────────────────────

import { scopeTopology } from '../src/topology'
import type { CollectorTopology, TopologyFact, TopologyCable } from '@net3d/shared'

describe('scopeTopology', () => {
  const FACT_SITE_A: TopologyFact = {
    layer: 'isis',
    device: 'edge-router-1',
    iface: 'et-0/0/0.0',
    remote: 'spine-01',
    remoteIface: null,
    up: true,
    label: 'L2 UP',
  }

  const FACT_SITE_B: TopologyFact = {
    layer: 'isis',
    device: 'r-site-b',
    iface: 'et-0/0/0.0',
    remote: 's-site-b',
    remoteIface: null,
    up: true,
    label: 'L2 UP',
  }

  const FACT_INTER_SITE: TopologyFact = {
    layer: 'physical',
    device: 'edge-router-1',
    iface: 'et-0/0/1.0',
    remote: 'r-site-b',
    remoteIface: 'et-0/0/1.0',
    up: true,
    label: '',
  }

  // OSPF fact with null remote (router id not resolved - typical in practice)
  const FACT_OSPF_NULL_REMOTE: TopologyFact = {
    layer: 'ospf',
    device: 'edge-router-1',
    iface: 'et-0/0/2.0',
    remote: null,
    remoteIface: null,
    up: true,
    label: 'area 0 FULL',
  }

  const CIRCUIT_SITE_A: TopologyCable = {
    id: 'ACME-001',
    a: { deviceName: 'edge-router-1', name: 'et-0/0/5' },
    b: null,
  }

  const CIRCUIT_SITE_B: TopologyCable = {
    id: 'ACME-002',
    a: { deviceName: 'r-site-b', name: 'et-0/0/5' },
    b: null,
  }

  const deviceSite: Record<string, string> = {
    'edge-router-1': 'site-a',
    'spine-01': 'site-a',
    'r-site-b': 'site-b',
    's-site-b': 'site-b',
  }

  const topology: Pick<CollectorTopology, 'facts' | 'nodeSids'> = {
    facts: [FACT_SITE_A, FACT_SITE_B, FACT_INTER_SITE, FACT_OSPF_NULL_REMOTE],
    nodeSids: { 'edge-router-1': 900001, 'spine-01': 900002, 'r-site-b': 900003 },
  }

  const circuits: TopologyCable[] = [CIRCUIT_SITE_A, CIRCUIT_SITE_B]

  test('test_scopeTopology_site_keepsFactsTouchingSite', () => {
    const result = scopeTopology(topology, circuits, deviceSite, 'site-a')

    // Should include facts where device OR remote is in site-a
    expect(result.facts).toContainEqual(FACT_SITE_A)
    expect(result.facts).toContainEqual(FACT_INTER_SITE)
    // OSPF fact with null remote on device in site-a should be kept
    expect(result.facts).toContainEqual(FACT_OSPF_NULL_REMOTE)
    // Should NOT include facts where neither device nor remote is in site-a
    expect(result.facts).not.toContainEqual(FACT_SITE_B)
    // Should include circuits with an end in site-a
    expect(result.circuits).toContainEqual(CIRCUIT_SITE_A)
    expect(result.circuits).not.toContainEqual(CIRCUIT_SITE_B)
    // nodeSids for devices in scope
    expect(result.nodeSids['edge-router-1']).toBe(900001)
    expect(result.nodeSids['spine-01']).toBe(900002)
  })

  test('test_scopeTopology_backbone_keepsInterSiteOnly', () => {
    const result = scopeTopology(topology, circuits, deviceSite, null)

    // Backbone: only keep facts where both ends are known and in DIFFERENT sites
    expect(result.facts).toContainEqual(FACT_INTER_SITE)
    // Intra-site facts should be excluded
    expect(result.facts).not.toContainEqual(FACT_SITE_A)
    expect(result.facts).not.toContainEqual(FACT_SITE_B)
    // OSPF fact with null remote excluded (remote not a known device in different site)
    expect(result.facts).not.toContainEqual(FACT_OSPF_NULL_REMOTE)
    // All circuits included in backbone
    expect(result.circuits).toEqual(circuits)
    // nodeSids for inter-site devices
    expect(result.nodeSids['edge-router-1']).toBe(900001)
    expect(result.nodeSids['r-site-b']).toBe(900003)
  })

  test('test_scopeTopology_unmonitoredInterSiteFqdnAndSitePrefixed_scopedAndRejectsForeignSuffix', () => {
    const sites: Record<string, string> = {
      'tls-edge-1': 'tls',
      'DSW1-15': 'ory',
      'ory-pe-1': 'ory',
      oob401: 'dc1',
      'fco-pe-2': 'fco',
      sp402: 'dc1',
    }
    const fSwfe: TopologyFact = {
      layer: 'physical',
      device: 'tls-edge-1',
      iface: 'xe-0/1/2',
      remote: 'DSW1-15.example.org',
      remoteIface: 'Eth1/1',
      up: true,
      label: '',
    }
    const fRtro: TopologyFact = {
      layer: 'physical',
      device: 'ory-pe-1',
      iface: 'xe-0/0/4',
      remote: 'dc1-room01-oob401.infra.example.net',
      remoteIface: 'Eth1/1',
      up: true,
      label: '',
    }
    const fDc3: TopologyFact = {
      layer: 'physical',
      device: 'fco-pe-2',
      iface: 'xe-0/0/41',
      remote: 'dc3-room02-sp402.au.example.net',
      remoteIface: 'Ethernet25/2',
      up: true,
      label: '',
    }
    const topo = { facts: [fSwfe, fRtro, fDc3], nodeSids: {} }

    const dc1 = scopeTopology(topo, [], sites, 'dc1')
    expect(dc1.facts).toContainEqual(fRtro)
    expect(dc1.facts).not.toContainEqual(fDc3)

    const ory = scopeTopology(topo, [], sites, 'ory')
    expect(ory.facts).toContainEqual(fSwfe)
    expect(ory.facts).toContainEqual(fRtro)

    const bb = scopeTopology(topo, [], sites, null)
    expect(bb.facts).toContainEqual(fSwfe)
    expect(bb.facts).toContainEqual(fRtro)
    expect(bb.facts).not.toContainEqual(fDc3)
  })

  test('test_resolveTopology_ospfWithNamedAndUnnamedLldpPeer_staysUnresolved', () => {
    const namedPeer = {
      a: {
        device: 'xr-01',
        interface: 'TenGigE0/0/0/1',
        chassis_id: 'aa:bb:cc:dd:ee:01',
        port_id: 'TenGigE0/0/0/1',
        system_name: 'xr-01',
        management_addresses: [],
      },
      b: {
        device: 'xr-02',
        interface: 'TenGigE0/0/0/1',
        chassis_id: 'aa:bb:cc:dd:ee:02',
        port_id: 'TenGigE0/0/0/1',
        system_name: 'xr-02',
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: true,
      last_seen: '2026-12-01T18:00:00Z',
    }
    const unnamedPeer = {
      a: {
        device: 'xr-01',
        interface: 'TenGigE0/0/0/1',
        chassis_id: 'aa:bb:cc:dd:ee:01',
        port_id: 'TenGigE0/0/0/1',
        system_name: 'xr-01',
        management_addresses: [],
      },
      b: {
        device: null,
        interface: null,
        chassis_id: 'aa:bb:cc:dd:ee:99',
        port_id: 'Ethernet1',
        system_name: null,
        management_addresses: [],
      },
      state: 'PRESENT' as const,
      confirmed: false,
      last_seen: '2026-12-01T18:00:00Z',
    }
    const { facts } = resolveTopology({
      links: [namedPeer, unnamedPeer],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [
        {
          device: 'xr-01',
          interface: 'TenGigE0/0/0/1',
          area: '10',
          neighbor_router_id: '192.0.2.2',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
      ],
    })
    const ospf = facts.find((f) => f.layer === 'ospf' && f.device === 'xr-01')
    expect(ospf).toBeDefined()
    // Port has 2 LLDP peers (one named, one unnamed L2 device): must be treated as ambiguous.
    expect(ospf!.remote).toBeNull()
    expect(ospf!.remoteIface).toBeNull()
  })

  test('test_resolveTopology_aristaEosOspfP2pAndPortChannelResolve_sviStaysNullAndVrfInLabelWithoutLeakingIps', () => {
    const raw = {
      links: [
        {
          a: { device: 'bl631', interface: 'Ethernet49/1', chassis_id: 'aa:01', port_id: 'Ethernet49/1', system_name: 'bl631' },
          b: { device: 'sp1', interface: 'Ethernet1/1', chassis_id: 'bb:01', port_id: 'Ethernet1/1', system_name: 'sp1' },
          state: 'PRESENT' as const,
          confirmed: true,
        },
        // Port alias canonicalPortName('Ethernet50/1') === canonicalPortName('Ethernet50')
        {
          a: { device: 'bl631', interface: 'Ethernet50', chassis_id: 'aa:01', port_id: 'Ethernet50', system_name: 'bl631' },
          b: { device: 'sp2', interface: 'Ethernet1/1', chassis_id: 'bb:02', port_id: 'Ethernet1/1', system_name: 'sp2' },
          state: 'PRESENT' as const,
          confirmed: true,
        },
        {
          a: { device: 'bl631', interface: 'Port-Channel10', chassis_id: 'aa:01', port_id: 'Port-Channel10', system_name: 'bl631' },
          b: { device: 'bl632', interface: 'Port-Channel10', chassis_id: 'aa:02', port_id: 'Port-Channel10', system_name: 'bl632' },
          state: 'PRESENT' as const,
          confirmed: true,
        },
        // Even if a bogus link existed on an SVI name, SVI OSPF must stay remote: null
        {
          a: { device: 'bl631', interface: 'Vlan4093', chassis_id: 'aa:01', port_id: 'Vlan4093', system_name: 'bl631' },
          b: { device: 'bl632', interface: 'Vlan4093', chassis_id: 'aa:02', port_id: 'Vlan4093', system_name: 'bl632' },
          state: 'PRESENT' as const,
          confirmed: true,
        },
      ],
      isisAdjacencies: [],
      isisTopology: { sources: [], nodes: [], links: [] },
      ospfAdjacencies: [
        {
          device: 'bl631',
          network_instance: 'default',
          interface: 'Ethernet49/1',
          area: '0.0.0.0',
          neighbor_router_id: '192.0.2.1',
          remote_address: '198.51.100.1',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        {
          device: 'bl631',
          network_instance: 'DEFAULT',
          interface: 'Ethernet50/1',
          area: '0.0.0.0',
          neighbor_router_id: '192.0.2.2',
          remote_address: '198.51.100.2',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        {
          device: 'bl631',
          network_instance: 'VRF_UNDERLAY',
          interface: 'Port-Channel10',
          area: '0.0.0.10',
          neighbor_router_id: '192.0.2.3',
          remote_address: '198.51.100.3',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        {
          device: 'bl631',
          network_instance: 'VRF-10.99.99.1',
          interface: 'Vlan4093',
          area: '0.0.0.0',
          neighbor_router_id: '192.0.2.4',
          remote_address: '198.51.100.4',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        {
          device: 'bl631',
          interface: 'Ethernet49/1.100',
          area: '0.0.0.0',
          neighbor_router_id: '192.0.2.5',
          remote_address: '198.51.100.5',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
        {
          device: 'bl631',
          interface: 'lo',
          area: '0.0.0.0',
          neighbor_router_id: '192.0.2.6',
          remote_address: '198.51.100.6',
          state: 'FULL',
          telemetry_state: 'LIVE',
        },
      ],
    }

    const { facts } = resolveTopology({
      ...raw,
      links: [
        ...raw.links,
        {
          a: { device: 'bl631', interface: 'lo', chassis_id: '01', port_id: 'lo', system_name: 'bl631' },
          b: { device: 'sp3', interface: 'lo', chassis_id: '02', port_id: 'lo', system_name: 'sp3' },
          state: 'PRESENT' as const,
          confirmed: true,
        },
      ],
    })
    const ospfFacts = facts.filter((f) => f.layer === 'ospf')
    expect(ospfFacts).toHaveLength(6)

    const eth49 = ospfFacts.find((f) => f.iface === 'Ethernet49/1')!
    expect(eth49.remote).toBe('sp1')
    expect(eth49.remoteIface).toBe('Ethernet1/1')
    expect(eth49.label).toBe('area 0 FULL')

    const eth50 = ospfFacts.find((f) => f.iface === 'Ethernet50/1')!
    expect(eth50.remote).toBe('sp2')
    expect(eth50.remoteIface).toBe('Ethernet1/1')
    expect(eth50.label).toBe('area 0 FULL')

    const pc10 = ospfFacts.find((f) => f.iface === 'Port-Channel10')!
    expect(pc10.remote).toBe('bl632')
    expect(pc10.remoteIface).toBe('Port-Channel10')
    expect(pc10.label).toContain('VRF_UNDERLAY')
    expect(pc10.label).toContain('area 10 FULL')

    const svi = ospfFacts.find((f) => f.iface === 'Vlan4093')!
    expect(svi.remote).toBeNull()
    expect(svi.remoteIface).toBeNull()
    expect(svi.label).not.toContain('10.99.99.1')

    const subif = ospfFacts.find((f) => f.iface === 'Ethernet49/1.100')!
    expect(subif.remote).toBeNull()
    expect(subif.remoteIface).toBeNull()

    const bareLo = ospfFacts.find((f) => f.iface === 'lo')!
    expect(bareLo.remote).toBeNull()
    expect(bareLo.remoteIface).toBeNull()

    const serialized = JSON.stringify(ospfFacts)
    expect(serialized).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)
  })
})
