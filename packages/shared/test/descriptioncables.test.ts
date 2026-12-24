import { describe, expect, test } from 'vitest'
import {
  descriptionCables,
  describedPeer,
  isDescribedId,
  documentedOnly,
  type DescribedCable,
  type PortDescriptions,
} from '../src/descriptioncables'
import { classifyCableForRack } from '../src/cablepaths'
import { lldpDiff } from '../src/lldp'
import { mapTelemetryToCables, type SiteTelemetry } from '../src/livestatus'

// Shared fixture
// R1: leaf-1 switch_leaf, leaf-2 switch_leaf, srv-01 server, Srv-02 server, db_01 server, stor-01 storage, fx-01 switch_blade, oob-01 switch_tor_oob
// R2: srv-99 server, leaf-3 switch_leaf (planned), leaf-4 Leaf, spine-1 switch_spine
// R3: srv-50 server, oob-02 switch_tor_oob

const targets = new Map([
  ['srv-01', { name: 'srv-01', rackName: 'R1' }],
  ['srv-02', { name: 'Srv-02', rackName: 'R1' }], // SoT name has capital S
  ['db_01', { name: 'db_01', rackName: 'R1' }],
  ['stor-01', { name: 'stor-01', rackName: 'R1' }],
  ['srv-99', { name: 'srv-99', rackName: 'R2' }],
  ['srv-50', { name: 'srv-50', rackName: 'R3' }],
])

const leaf1Interfaces: PortDescriptions = {
  Ethernet1: { description: 'srv-01_ETH0' },
  Ethernet2: { description: '  SRV-02_eth2 ' }, // whitespace, case
  Ethernet3: { description: 'db_01_eth0' },
  Ethernet4: { description: 'srv-99.example.net_eth0' }, // domain stripping
  Ethernet5: { description: 'stor-01_enp3s0f0' },
  Ethernet6: { description: 'srv-01_ETH0' }, // duplicate
  Ethernet7: { description: 'ghost-9_eth0' }, // unknown device
  Ethernet8: { description: 'srv-01-eth1' }, // no underscore
  Ethernet9: {}, // no description
  Ethernet10: { description: '' }, // empty
  Ethernet11: { description: 'fx-01_Ethernet1' }, // switch target
  Ethernet12: { description: 'srv-01_eth3' }, // will be suppressed by documented c2
  'Ethernet49/1': { description: 'srv-01_eth9' }, // will be suppressed by documented c1 (lane rule)
  'Ethernet50/1': { description: 'SPINE-1' }, // no underscore
  'Ethernet55/1': { description: 'PEERLINK:Eth55/1' }, // no underscore pattern
  'Ethernet56/1': { description: 'leaf-2_Ethernet56' }, // switch target
  'Ethernet57/1': { description: 'spine-1_Ethernet3' }, // switch target
  'Port-Channel12': { description: 'srv-01_eth0' }, // logical interface
  'Ethernet13.100': { description: 'srv-01_eth0' }, // subinterface
  Vlan100: { description: 'srv-01_eth0' }, // logical interface
}

const documented = [
  { id: 'c1', a: { deviceName: 'leaf-1', name: 'ethernet49' }, b: { deviceName: 'spine-1', name: 'Ethernet1' } },
  { id: 'c2', a: { deviceName: 'srv-01', name: 'ETH3' }, b: { deviceName: 'oob-01', name: 'Ethernet7' } },
  { id: 'c3', a: { deviceName: 'srv-01', name: 'PSU1' }, b: { deviceName: 'pdu-a', name: 'out1' } },
]

const leaf1 = { name: 'leaf-1', rackName: 'R1' }

describe('descriptionCables', () => {
  test('leaf-1 yields exactly 6 cables in expected order', () => {
    const cables = descriptionCables(leaf1, leaf1Interfaces, targets, documented)
    expect(cables).toHaveLength(6)
    expect(cables.map((c) => c.a!.name)).toEqual([
      'Ethernet1',
      'Ethernet2',
      'Ethernet3',
      'Ethernet4',
      'Ethernet5',
      'Ethernet6',
    ])
    // Check b-end device names
    expect(cables.map((c) => c.b!.deviceName)).toEqual([
      'srv-01',
      'Srv-02', // SoT name
      'db_01',
      'srv-99',
      'stor-01',
      'srv-01',
    ])
    // Check b-end NIC names (lowercased)
    expect(cables.map((c) => c.b!.name)).toEqual(['eth0', 'eth2', 'eth0', 'eth0', 'enp3s0f0', 'eth0'])
    // Check b-end rack names
    expect(cables.map((c) => c.b!.rackName)).toEqual(['R1', 'R1', 'R1', 'R2', 'R1', 'R1'])
  })

  test('first cable has expected shape', () => {
    const cables = descriptionCables(leaf1, leaf1Interfaces, targets, documented)
    expect(cables[0]).toEqual({
      id: 'desc:leaf-1:Ethernet1',
      type: null,
      status: 'described',
      color: '',
      a: { kind: 'device', name: 'Ethernet1', deviceName: 'leaf-1', rackName: 'R1', ifaceType: null },
      b: { kind: 'device', name: 'eth0', deviceName: 'srv-01', rackName: 'R1', ifaceType: null },
    })
  })

  // One named test per skip
  test('skips unknown device (Ethernet7)', () => {
    const cables = descriptionCables(leaf1, { Ethernet7: { description: 'ghost-9_eth0' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips no underscore (Ethernet8)', () => {
    const cables = descriptionCables(leaf1, { Ethernet8: { description: 'srv-01-eth1' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips no description (Ethernet9)', () => {
    const cables = descriptionCables(leaf1, { Ethernet9: {} }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips empty description (Ethernet10)', () => {
    const cables = descriptionCables(leaf1, { Ethernet10: { description: '' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips SPINE-1 (no underscore)', () => {
    const cables = descriptionCables(leaf1, { 'Ethernet50/1': { description: 'SPINE-1' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips PEERLINK:Eth55/1 (no underscore pattern)', () => {
    const cables = descriptionCables(leaf1, { 'Ethernet55/1': { description: 'PEERLINK:Eth55/1' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips fx-01 switch as target (Ethernet11)', () => {
    // fx-01 is not in targets (non-network devices only)
    const cables = descriptionCables(leaf1, { Ethernet11: { description: 'fx-01_Ethernet1' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips leaf-2 switch as target (Ethernet56/1)', () => {
    const cables = descriptionCables(leaf1, { 'Ethernet56/1': { description: 'leaf-2_Ethernet56' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips spine-1 switch as target (Ethernet57/1)', () => {
    const cables = descriptionCables(leaf1, { 'Ethernet57/1': { description: 'spine-1_Ethernet3' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips Port-Channel12 (logical interface)', () => {
    const cables = descriptionCables(leaf1, { 'Port-Channel12': { description: 'srv-01_eth0' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips Vlan100 (logical interface)', () => {
    const cables = descriptionCables(leaf1, { Vlan100: { description: 'srv-01_eth0' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips Ethernet13.100 (subinterface)', () => {
    const cables = descriptionCables(leaf1, { 'Ethernet13.100': { description: 'srv-01_eth0' } }, targets, [])
    expect(cables).toHaveLength(0)
  })

  test('skips Ethernet49/1 against documented ethernet49 (lane rule)', () => {
    // documented c1 has leaf-1:ethernet49; Ethernet49/1 should be suppressed
    const cables = descriptionCables(leaf1, { 'Ethernet49/1': { description: 'srv-01_eth9' } }, targets, documented)
    expect(cables).toHaveLength(0)
  })

  test('skips Ethernet12 against documented ETH3 (server end documented case-insensitively)', () => {
    // documented c2 has srv-01:ETH3; description srv-01_eth3 should be suppressed
    const cables = descriptionCables(leaf1, { Ethernet12: { description: 'srv-01_eth3' } }, targets, documented)
    expect(cables).toHaveLength(0)
  })

  test('with documented = [] yields 8 cables', () => {
    const cables = descriptionCables(leaf1, leaf1Interfaces, targets, [])
    expect(cables).toHaveLength(8)
    // The 6 from before plus Ethernet12 and Ethernet49/1
    expect(cables.map((c) => c.a!.name)).toEqual([
      'Ethernet1',
      'Ethernet2',
      'Ethernet3',
      'Ethernet4',
      'Ethernet5',
      'Ethernet6',
      'Ethernet12',
      'Ethernet49/1',
    ])
  })

  test('classifyCableForRack: Ethernet1 is intra, Ethernet4 is outgoing', () => {
    const cables = descriptionCables(leaf1, leaf1Interfaces, targets, documented)
    const ethernet1 = cables.find((c) => c.a!.name === 'Ethernet1')!
    const ethernet4 = cables.find((c) => c.a!.name === 'Ethernet4')!
    const namesOfR1 = new Set(['leaf-1', 'srv-01', 'Srv-02', 'db_01', 'stor-01'])

    expect(classifyCableForRack(ethernet1, 'R1', namesOfR1)).toBe('intra')
    expect(classifyCableForRack(ethernet4, 'R1', namesOfR1)).toBe('outgoing')
  })
})

describe('isDescribedId and documentedOnly', () => {
  test('isDescribedId recognizes desc: prefix', () => {
    expect(isDescribedId('desc:leaf-1:Ethernet1')).toBe(true)
    expect(isDescribedId('4711')).toBe(false)
    expect(isDescribedId('lldp:leaf-1:Ethernet1')).toBe(false)
  })

  test('documentedOnly filters out described cables', () => {
    const c1 = { id: 'c1', a: null, b: null }
    const described = { id: 'desc:leaf-1:Ethernet1', a: null, b: null }
    expect(documentedOnly([c1, described])).toEqual([c1])
  })
})

describe('lldpDiff with described cables', () => {
  test('documentedOnly(rackCables).cableOnly has length 0; rackCables.cableOnly has length 6', () => {
    const cables = descriptionCables(leaf1, leaf1Interfaces, targets, documented)
    const rackCables = [...documented, ...cables]
    const lldp = {
      Ethernet1: [{ hostname: 'aa:bb:cc:dd:ee:ff', port: 'aa:bb:cc:dd:ee:ff' }],
      ethernet49: [{ hostname: 'spine-1.example.net', port: 'Ethernet1' }],
    }

    const diffWithoutDescribed = lldpDiff(lldp, documentedOnly(rackCables), 'leaf-1')
    const diffWithDescribed = lldpDiff(lldp, rackCables, 'leaf-1')

    expect(diffWithoutDescribed.cableOnly).toHaveLength(0)
    expect(diffWithDescribed.cableOnly).toHaveLength(6)
  })
})

describe('describedPeer', () => {
  const devices = new Map([['srv-01', { name: 'srv-01', rackName: 'rack-a01' }]])

  test('parses srv-01_ETH0', () => {
    const result = describedPeer('srv-01_ETH0', devices)
    expect(result).toEqual({ device: { name: 'srv-01', rackName: 'rack-a01' }, nic: 'eth0' })
  })

  test('parses with whitespace and case: SRV-01_eth2', () => {
    const result = describedPeer(' SRV-01_eth2 ', devices)
    expect(result).toEqual({ device: { name: 'srv-01', rackName: 'rack-a01' }, nic: 'eth2' })
  })

  test('returns null for SPINE-1 (no underscore)', () => {
    expect(describedPeer('SPINE-1', devices)).toBe(null)
  })

  test('returns null for PEERLINK:Eth55/1', () => {
    expect(describedPeer('PEERLINK:Eth55/1', devices)).toBe(null)
  })

  test('returns null for empty string', () => {
    expect(describedPeer('', devices)).toBe(null)
  })

  test('returns null for null', () => {
    expect(describedPeer(null, devices)).toBe(null)
  })

  test('returns null for undefined', () => {
    expect(describedPeer(undefined, devices)).toBe(null)
  })

  test('returns null for unknown device srv-99', () => {
    expect(describedPeer('srv-99_eth0', devices)).toBe(null)
  })

  test('returns null for IP address pattern: to 198.51.100.1', () => {
    expect(describedPeer('to 198.51.100.1', devices)).toBe(null)
  })

  test('returns null for IP in device part: cust_198.51.100.1_eth0', () => {
    expect(describedPeer('cust_198.51.100.1_eth0', devices)).toBe(null)
  })
})

describe('mapTelemetryToCables with described cables', () => {
  // Telemetry fixture
  const telemetry: SiteTelemetry = {
    devices: {
      'leaf-1': {
        Ethernet1: { rxBps: 2e9, txBps: 5e9, capacityBps: 25e9, stale: false },
      },
    },
  }

  test('described cable live colour comes from the leaf port', () => {
    const describedCable = {
      id: 'desc:leaf-1:Ethernet1',
      a: { deviceName: 'leaf-1', name: 'Ethernet1' },
      b: { deviceName: 'srv-01', name: 'eth0' },
    }
    const result = mapTelemetryToCables(telemetry, [describedCable])
    expect(result.size).toBe(1)
    expect(result.get('desc:leaf-1:Ethernet1')).toEqual({
      pct: 20,
      bps: 5e9,
      stale: false,
    })
  })
})
