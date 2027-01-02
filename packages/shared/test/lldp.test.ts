import { describe, expect, test } from 'vitest'
import { lldpDiff, portsConflict } from '../src/lldp'

const cables = [
  {
    id: 'c1',
    a: { deviceName: 'rt1', name: 'et-0/0/0' },
    b: { deviceName: 'rt2', name: 'et-0/0/0' },
  },
  {
    id: 'c2',
    a: { deviceName: 'sw1', name: 'ge-0/0/1' },
    b: { deviceName: 'rt1', name: 'et-0/0/1' },
  },
  { id: 'c3', a: { deviceName: 'rt1', name: 'console' }, b: { deviceName: 'con1', name: 'p3' } },
]

describe('lldpDiff', () => {
  test('confirms documented links seen by LLDP (FQDN hostnames match short names)', () => {
    const diff = lldpDiff(
      { 'et-0/0/0': [{ hostname: 'rt2.infra.example.net', port: 'et-0/0/0' }] },
      cables,
      'rt1',
    )
    expect(diff.matches).toEqual([
      { cableId: 'c1', localInterface: 'et-0/0/0', neighbor: 'rt2.infra.example.net', neighborPort: 'et-0/0/0' },
    ])
  })

  test('flags documented-but-unseen links as cableOnly, ignoring non-interface cables', () => {
    const diff = lldpDiff({}, cables, 'rt1')
    const ids = diff.cableOnly.map((c) => c.cableId)
    expect(ids).toContain('c1')
    expect(ids).toContain('c2')
    expect(ids).not.toContain('c3') // console runs never appear in LLDP
  })

  test('test_lldpDiff_powerCableEndWithAnyName_isNotAudited', () => {
    // A power port may be called PS1, PSU1 or anything else: its kind says it never speaks LLDP.
    const power = {
      id: 'p1',
      a: { deviceName: 'rt1', name: 'PS1', termType: 'other' },
      b: { deviceName: 'pdu1', name: 'OUT19', termType: 'other' },
    }
    const data = {
      id: 'd1',
      a: { deviceName: 'rt1', name: 'et-0/0/5', termType: 'interface' },
      b: { deviceName: 'rt2', name: 'et-0/0/5', termType: 'interface' },
    }
    expect(lldpDiff({}, [power, data], 'rt1').cableOnly.map((c) => c.cableId)).toEqual(['d1'])
  })

  test('flags LLDP neighbors with no documented cable as lldpOnly', () => {
    const diff = lldpDiff(
      { 'et-0/0/5': [{ hostname: 'mystery-switch', port: 'xe-0/0/9' }] },
      cables,
      'rt1',
    )
    expect(diff.lldpOnly).toEqual([
      { localInterface: 'et-0/0/5', neighbor: 'mystery-switch', neighborPort: 'xe-0/0/9' },
    ])
  })

  test('neighbor hostname mismatch counts as cableOnly AND lldpOnly', () => {
    const diff = lldpDiff(
      { 'et-0/0/0': [{ hostname: 'wrong-device', port: 'et-0/0/7' }] },
      cables,
      'rt1',
    )
    expect(diff.cableOnly.map((c) => c.cableId)).toContain('c1')
    expect(diff.lldpOnly.map((l) => l.neighbor)).toContain('wrong-device')
  })

  const cable = (id: string, port: string, remote: string, remotePort = 'ethernet1') => ({
    id, a: { deviceName: 'lf601', name: port }, b: { deviceName: remote, name: remotePort },
  })
  const ids = (d: ReturnType<typeof lldpDiff>) => ({
    ok: d.matches.map((m) => m.cableId),
    notSeen: d.cableOnly.map((c) => c.cableId),
    undocumented: d.lldpOnly.map((l) => l.localInterface),
  })

  test('test_lldpDiff_netboxAndEosPortNames_match', () => {
    const diff = lldpDiff(
      {
        'Ethernet49/1': [{ hostname: 'sp601', port: 'Ethernet1/1' }],
        Management1: [{ hostname: 'oob1', port: 'Ethernet7' }],
      },
      [cable('c1', 'ethernet49', 'sp601'), cable('c2', 'management1', 'oob1', 'ethernet7')],
      'lf601',
    )
    expect(ids(diff)).toEqual({ ok: ['c1', 'c2'], notSeen: [], undocumented: [] })
    expect(diff.matches[0]).toMatchObject({ localInterface: 'ethernet49', neighborPort: 'Ethernet1/1' })
  })

  test('test_lldpDiff_lanesOfOnePort_areNotMixedUp', () => {
    const lldp = {
      'Ethernet49/1': [{ hostname: 'sp601', port: 'Ethernet1/1' }],
      'Ethernet49/2': [{ hostname: 'sp602', port: 'Ethernet1/1' }],
    }
    const right = [cable('c1', 'ethernet49/1', 'sp601'), cable('c2', 'ethernet49/2', 'sp602')]
    expect(ids(lldpDiff(lldp, right, 'lf601'))).toEqual({ ok: ['c1', 'c2'], notSeen: [], undocumented: [] })
    const swapped = [cable('c1', 'ethernet49/1', 'sp602'), cable('c2', 'ethernet49/2', 'sp601')]
    expect(ids(lldpDiff(lldp, swapped, 'lf601'))).toEqual({
      ok: [], notSeen: ['c1', 'c2'], undocumented: ['Ethernet49/1', 'Ethernet49/2'],
    })
  })

  test('test_lldpDiff_neighbourReportsSitePrefix_matchesTheNetBoxName', () => {
    const lldp = { 'Ethernet49/1': [{ hostname: 'site1-pod1-sp601.example.net', port: 'Ethernet1/1' }] }
    expect(ids(lldpDiff(lldp, [cable('c1', 'ethernet49', 'sp601')], 'lf601')).ok).toEqual(['c1'])
    expect(ids(lldpDiff(lldp, [cable('c1', 'ethernet49', 'p601')], 'lf601')).ok).toEqual([])
  })

  test('test_lldpDiff_secondNeighbourOnACabledPort_isStillReported', () => {
    const lldp = { 'Ethernet49/1': [{ hostname: 'sp601', port: 'Ethernet1/1' }, { hostname: 'rogue', port: 'eth0' }] }
    const diff = lldpDiff(lldp, [cable('c1', 'ethernet49', 'sp601')], 'lf601')
    expect(diff.lldpOnly).toEqual([{ localInterface: 'Ethernet49/1', neighbor: 'rogue', neighborPort: 'eth0' }])
  })

  const fabric = [{ id: 'f1', a: { deviceName: 'lf1', name: 'Ethernet49' }, b: { deviceName: 'sp1', name: 'Ethernet7' } }]
  const seen = (port: string) => lldpDiff({ Ethernet49: [{ hostname: 'sp1', port }] }, fabric, 'lf1')

  test('test_lldpDiff_sameDeviceOtherPort_isPortMismatch', () => {
    const diff = seen('Ethernet8')
    expect(diff.portMismatches).toEqual([
      { cableId: 'f1', localInterface: 'Ethernet49', neighbor: 'sp1', neighborPort: 'Ethernet8', documentedPort: 'Ethernet7' },
    ])
    expect(diff.matches).toEqual([])
    expect(diff.cableOnly).toEqual([])
    expect(diff.lldpOnly).toEqual([])
  })

  test.each(['Ethernet7', 'ethernet7', 'Ethernet7/1'])('test_lldpDiff_samePortWrittenAs_%s_staysMatch', (port) => {
    expect(seen(port).matches).toHaveLength(1)
    expect(seen(port).portMismatches).toEqual([])
  })

  test.each(['', '00:1c:73:aa:bb:cc', '517', 'Et7', 'uplink to core'])(
    'test_lldpDiff_remotePortNotComparable_staysMatch (%s)',
    (port) => {
      expect(seen(port).matches).toHaveLength(1)
      expect(seen(port).portMismatches).toEqual([])
    },
  )

  test.each(['et-0/0/0.0', 'et-0/0/0:0'])('test_lldpDiff_junosUnitOrChannelSuffix_%s_staysMatch', (port) => {
    const diff = lldpDiff({ 'et-0/0/0': [{ hostname: 'rt2', port }] }, cables, 'rt1')
    expect(diff.matches).toHaveLength(1)
    expect(diff.portMismatches).toEqual([])
  })

  test('test_lldpDiff_otherLaneOfTheDocumentedPort_isPortMismatch', () => {
    expect(seen('Ethernet7/2').portMismatches).toHaveLength(1)
  })

  test('test_lldpDiff_twoNeighboursOneOnTheDocumentedPort_isMatch', () => {
    const diff = lldpDiff(
      { Ethernet49: [{ hostname: 'sp1', port: 'Ethernet8' }, { hostname: 'sp1', port: 'Ethernet7' }] },
      fabric,
      'lf1',
    )
    expect(diff.matches.map((m) => m.neighborPort)).toEqual(['Ethernet7'])
    expect(diff.portMismatches).toEqual([])
  })

  test('test_lldpDiff_portMismatchPlusStranger_reportsEachOnce', () => {
    const diff = lldpDiff(
      { Ethernet49: [{ hostname: 'sp1', port: 'Ethernet8' }, { hostname: 'rogue', port: 'eth0' }] },
      fabric,
      'lf1',
    )
    expect(diff.portMismatches).toHaveLength(1)
    expect(diff.lldpOnly).toEqual([{ localInterface: 'Ethernet49', neighbor: 'rogue', neighborPort: 'eth0' }])
  })

  test('test_portsConflict_table', () => {
    expect(portsConflict('Ethernet7', 'Ethernet8')).toBe(true)
    expect(portsConflict('et-0/0/7', 'et-0/0/8')).toBe(true)
    expect(portsConflict('ethernet49', 'Ethernet49/1')).toBe(false)
    expect(portsConflict('xe-0/0/1', 'ge-0/0/1')).toBe(false)
    expect(portsConflict('Ethernet7', '')).toBe(false)
    expect(portsConflict('et-0/0/7', 'et-0/0/7:0')).toBe(false)
    expect(portsConflict('et-0/0/7:0', 'et-0/0/7:1')).toBe(true)
  })
})
