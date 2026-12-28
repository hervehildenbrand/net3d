import { describe, expect, test } from 'vitest'
import { lldpDiff } from '../src/lldp'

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

  const cable = (id: string, port: string, remote: string) => ({
    id, a: { deviceName: 'lf601', name: port }, b: { deviceName: remote, name: 'ethernet1' },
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
      [cable('c1', 'ethernet49', 'sp601'), cable('c2', 'management1', 'oob1')],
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
})
