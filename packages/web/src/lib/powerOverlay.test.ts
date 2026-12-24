import { describe, expect, test } from 'vitest'
import type { RackPlacement } from '@net3d/shared'
import type { CableEndpoint, SiteCable, SiteDevice, SitePower, SiteRack } from '../hooks/useSiteDetail'
import { theme } from '../theme'
import {
  buildPduRails,
  buildPowerCords,
  buildRoomPduStrips,
  collectSitePower,
  deriveRedundancy,
  hasRoomPowerOverlays,
  hasSitePowerInfra,
  rackPowerLoad,
  sitePowerLoad,
  isPdu,
  isPowerCable,
  panelNodes,
  pduDevices,
  pduNameSet,
  pduSide,
  railColor,
} from './powerOverlay'

function dev(overrides: Partial<SiteDevice> = {}): SiteDevice {
  return {
    id: 'd1',
    name: 'dev',
    position: 1,
    face: 'FRONT',
    roleName: 'server',
    roleColor: '2196f3',
    uHeight: 1,
    model: 'm',
    manufacturer: 'mf',
    isFullDepth: true,
    status: 'active',
    ...overrides,
  }
}

function rack(devices: SiteDevice[], id = 'r1'): SiteRack {
  return { id, name: 'AMS1-SRV-01', uHeight: 42, location: null, devices }
}

function placement(overrides: Partial<RackPlacement> = {}): RackPlacement {
  return {
    rackId: 'r1',
    name: 'AMS1-SRV-01',
    location: null,
    x: 1,
    z: 2,
    width: 0.6,
    depth: 1.2,
    height: 42 * 0.0445,
    ...overrides,
  }
}

function end(
  deviceName: string | null,
  name = 'PSU1',
  kind: CableEndpoint['kind'] = 'device',
  rackName: string | null = 'AMS1-SRV-01',
): CableEndpoint {
  return { kind, name, deviceName, rackName, ifaceType: null }
}

function cable(a: CableEndpoint | null, b: CableEndpoint | null, id = 'c1'): SiteCable {
  return { id, type: null, status: 'CONNECTED', color: '', a, b }
}

const PDU_A = dev({ id: 'pa', name: 'AMS1-SRV-01-pdu-A', roleName: 'PDU', position: null })
const PDU_B = dev({ id: 'pb', name: 'AMS1-SRV-01-pdu-B', roleName: 'PDU', position: null })

describe('isPdu / pduSide', () => {
  test('detects PDU by role, case-insensitively', () => {
    expect(isPdu(dev({ roleName: 'PDU' }))).toBe(true)
    expect(isPdu(dev({ roleName: 'pdu' }))).toBe(true)
    expect(isPdu(dev({ roleName: 'leaf' }))).toBe(false)
  })

  test('reads the A/B feed side from the PDU name', () => {
    expect(pduSide('AMS1-SRV-01-pdu-A')).toBe('A')
    expect(pduSide('AMS1-SRV-01-pdu-B')).toBe('B')
    expect(pduSide('AMS1-SRV-01-leaf-1')).toBe(null)
  })

  test('test_pduSide_numericProdPduNames_infersOddAAndEvenB', () => {
    expect(pduSide('pdu401')).toBe('A')
    expect(pduSide('pdu402')).toBe('B')
    expect(pduSide('pdu403')).toBe('A')
    expect(pduSide('pdu404')).toBe('B')
    const srv = dev({ id: 'cn1', name: 'srv101', position: 10 })
    const p1 = dev({ id: 'p1', name: 'pdu401', roleName: 'pdu', position: null })
    const p2 = dev({ id: 'p2', name: 'pdu402', roleName: 'pdu', position: null })
    const prodRack = rack([srv, p1, p2], 'r-prod')
    const prodCables = [
      cable(end('srv101', 'PSU1'), end('pdu401', 'OUT34'), 'pc1'),
      cable(end('srv101', 'PSU2'), end('pdu402', 'OUT34'), 'pc2'),
    ]
    expect(deriveRedundancy('srv101', prodRack, prodCables)).toBe('dual')
  })
})

describe('deriveRedundancy', () => {
  const server = dev({ id: 's1', name: 'srv1', position: 1 })
  const r = rack([server, PDU_A, PDU_B])

  test('dual when the device draws from both the A and B PDUs', () => {
    const cables = [
      cable(end('srv1', 'PSU1'), end('AMS1-SRV-01-pdu-A', 'Outlet-1'), 'c1'),
      cable(end('srv1', 'PSU2'), end('AMS1-SRV-01-pdu-B', 'Outlet-1'), 'c2'),
    ]
    expect(deriveRedundancy('srv1', r, cables)).toBe('dual')
  })

  test('single when only one feed side is connected', () => {
    const cables = [cable(end('srv1', 'PSU1'), end('AMS1-SRV-01-pdu-A', 'Outlet-1'), 'c1')]
    expect(deriveRedundancy('srv1', r, cables)).toBe('single')
  })

  test('none when the device has no power cabling', () => {
    expect(deriveRedundancy('srv1', r, [])).toBe('none')
  })

  test('ignores data cables (only PDU-bound power cords count)', () => {
    const cables = [cable(end('srv1', 'eth0'), end('AMS1-SRV-01-leaf-1', 'Server-1'), 'c1')]
    expect(deriveRedundancy('srv1', r, cables)).toBe('none')
  })
})

describe('rackPowerLoad', () => {
  const dual = (name: string, w: number) => cable(end(name, 'PSU1'), end('AMS1-SRV-01-pdu-A', 'O1'), `${name}-a`)
  const toB = (name: string) => cable(end(name, 'PSU2'), end('AMS1-SRV-01-pdu-B', 'O1'), `${name}-b`)

  test('a dual-fed device splits its draw evenly across the A and B legs', () => {
    const srv = dev({ name: 'srv1', specs: { powerDrawW: 800 } })
    const r = rack([srv, PDU_A, PDU_B])
    const load = rackPowerLoad(r, [dual('srv1', 800), toB('srv1')])
    expect(load).toEqual({ totalW: 800, legA: 400, legB: 400, imbalance: 0 })
  })

  test('a single-fed device loads only its one leg (full imbalance)', () => {
    const srv = dev({ name: 'srv1', specs: { powerDrawW: 800 } })
    const r = rack([srv, PDU_A, PDU_B])
    const load = rackPowerLoad(r, [dual('srv1', 800)]) // only the A cord
    expect(load).toEqual({ totalW: 800, legA: 800, legB: 0, imbalance: 1 })
  })

  test('sums draw across devices and reports leg imbalance', () => {
    const a = dev({ id: 'a', name: 'srv1', specs: { powerDrawW: 800 } })
    const b = dev({ id: 'b', name: 'srv2', position: 2, specs: { powerDrawW: 200 } })
    const r = rack([a, b, PDU_A, PDU_B])
    // srv1 dual (400/400), srv2 single-A (200/0) -> A=600, B=400, total=1000
    const load = rackPowerLoad(r, [dual('srv1', 800), toB('srv1'), dual('srv2', 200)])
    expect(load.totalW).toBe(1000)
    expect(load.legA).toBe(600)
    expect(load.legB).toBe(400)
    expect(load.imbalance).toBeCloseTo(0.2)
  })

  test('devices without a power draw contribute nothing', () => {
    const r = rack([dev({ name: 'srv1' }), PDU_A, PDU_B])
    expect(rackPowerLoad(r, [dual('srv1', 0)])).toEqual({ totalW: 0, legA: 0, legB: 0, imbalance: 0 })
  })

  test('sitePowerLoad aggregates legs across racks and recomputes imbalance', () => {
    const r1 = rack([dev({ name: 'srv1', specs: { powerDrawW: 800 } }), PDU_A, PDU_B], 'r1')
    const r2 = rack([dev({ name: 'srv2', position: 2, specs: { powerDrawW: 200 } }), PDU_A, PDU_B], 'r2')
    // srv1 dual (400/400), srv2 single-A (200/0): total 1000, A=600, B=400
    const load = sitePowerLoad([r1, r2], [dual('srv1', 800), toB('srv1'), dual('srv2', 200)])
    expect(load.totalW).toBe(1000)
    expect(load.legA).toBe(600)
    expect(load.legB).toBe(400)
    expect(load.imbalance).toBeCloseTo(0.2)
  })
})

describe('pduDevices / pduNameSet', () => {
  test('returns the two PDUs with their sides, ignoring powered devices', () => {
    const r = rack([dev({ name: 'srv-1' }), PDU_A, PDU_B])
    expect(pduDevices(r).map((p) => [p.device.name, p.side])).toEqual([
      ['AMS1-SRV-01-pdu-A', 'A'],
      ['AMS1-SRV-01-pdu-B', 'B'],
    ])
    expect([...pduNameSet(r)].sort()).toEqual(['AMS1-SRV-01-pdu-A', 'AMS1-SRV-01-pdu-B'])
  })
})

describe('isPowerCable', () => {
  const pduNames = new Set(['AMS1-SRV-01-pdu-A', 'AMS1-SRV-01-pdu-B'])

  test('true when an end terminates on a PDU device', () => {
    const c = cable(end('srv-1', 'PSU1'), end('AMS1-SRV-01-pdu-A', 'Outlet-3'))
    expect(isPowerCable(c, pduNames)).toBe(true)
  })

  test('true when an end is a power feed', () => {
    const c = cable(end('AMS1-SRV-01-pdu-A', 'Input'), end(null, 'AMS1-SRV-01-feed-A', 'powerfeed'))
    expect(isPowerCable(c, pduNames)).toBe(true)
  })

  test('false for a normal data cable', () => {
    const c = cable(end('srv-1', 'eth0'), end('AMS1-SRV-01-leaf-1', 'Server-1'))
    expect(isPowerCable(c, pduNames)).toBe(false)
  })
})

describe('buildPduRails', () => {
  test('returns one rail per PDU, A on the left and B on the right rear corner', () => {
    const rails = buildPduRails(placement(), pduDevices(rack([PDU_A, PDU_B])))
    expect(rails).toHaveLength(2)
    const a = rails.find((r) => r.side === 'A')!
    const b = rails.find((r) => r.side === 'B')!
    // rear corners: A at x = 1 - 0.3 + 0.02 = 0.72 ; B at x = 1 + 0.3 - 0.02 = 1.28
    expect(a.position[0]).toBeCloseTo(0.72, 5)
    expect(b.position[0]).toBeCloseTo(1.28, 5)
    // both at the rear (z = 2 - 0.6 + 0.02 = 1.42), full rack height, thin footprint
    expect(a.position[2]).toBeCloseTo(1.42, 5)
    expect(a.position[1]).toBeCloseTo((42 * 0.0445) / 2, 5)
    expect(a.scale[1]).toBeCloseTo(42 * 0.0445, 5)
    expect(a.color).toBe(theme.power.feedA)
    expect(b.color).toBe(theme.power.feedB)
  })

  test('returns [] when the rack has no PDUs', () => {
    expect(buildPduRails(placement(), [])).toEqual([])
  })
})

describe('buildPowerCords', () => {
  test('returns [] when the rack has no PDUs', () => {
    const r = rack([dev({ name: 'srv-1' })])
    expect(buildPowerCords(r, placement(), [])).toEqual([])
  })

  test('draws one A cord and one B cord for a dual-corded device', () => {
    const r = rack([dev({ id: 's1', name: 'srv-1', position: 1 }), PDU_A, PDU_B])
    const cables = [
      cable(end('srv-1', 'PSU1'), end('AMS1-SRV-01-pdu-A', 'Outlet-1'), 'c1'),
      cable(end('srv-1', 'PSU2'), end('AMS1-SRV-01-pdu-B', 'Outlet-1'), 'c2'),
    ]
    const cords = buildPowerCords(r, placement(), cables)
    expect(cords).toHaveLength(2)
    const a = cords.find((c) => c.side === 'A')!
    const b = cords.find((c) => c.side === 'B')!
    expect(a.color).toBe(theme.power.feedA)
    expect(b.color).toBe(theme.power.feedB)
    // each cord lands on its side's rail x
    expect(a.points.at(-1)![0]).toBeCloseTo(0.72, 5)
    expect(b.points.at(-1)![0]).toBeCloseTo(1.28, 5)
    expect(a.device).toBe('srv-1')
  })

  test('draws 4 cords (2 per side) for a spine', () => {
    const r = rack([dev({ id: 'sp', name: 'AMS1-spine-01', roleName: 'spine', position: 30 }), PDU_A, PDU_B])
    const cables = [
      cable(end('AMS1-spine-01', 'PSU1'), end('AMS1-SRV-01-pdu-A', 'Outlet-1'), 'c1'),
      cable(end('AMS1-spine-01', 'PSU2'), end('AMS1-SRV-01-pdu-A', 'Outlet-2'), 'c2'),
      cable(end('AMS1-spine-01', 'PSU3'), end('AMS1-SRV-01-pdu-B', 'Outlet-1'), 'c3'),
      cable(end('AMS1-spine-01', 'PSU4'), end('AMS1-SRV-01-pdu-B', 'Outlet-2'), 'c4'),
    ]
    const cords = buildPowerCords(r, placement(), cables)
    expect(cords).toHaveLength(4)
    expect(cords.filter((c) => c.side === 'A')).toHaveLength(2)
    expect(cords.filter((c) => c.side === 'B')).toHaveLength(2)
  })

  test('ignores PDU-input→feed cables (no powered device end)', () => {
    const r = rack([PDU_A, PDU_B])
    const cables = [
      cable(end('AMS1-SRV-01-pdu-A', 'Input'), end(null, 'AMS1-SRV-01-feed-A', 'powerfeed')),
    ]
    expect(buildPowerCords(r, placement(), cables)).toEqual([])
  })

  test('skips cords to an unplaceable (no U-position) device', () => {
    const r = rack([dev({ name: 'srv-x', position: null }), PDU_A, PDU_B])
    const cables = [cable(end('srv-x', 'PSU1'), end('AMS1-SRV-01-pdu-A', 'Outlet-1'))]
    expect(buildPowerCords(r, placement(), cables)).toEqual([])
  })

  test('test_buildPowerCords_zeroUConsoleServer_routesToPduRailWithinRailHeight', () => {
    const con = dev({
      id: 'c1',
      name: 'con601',
      roleName: 'console_server',
      position: null,
      face: 'REAR',
      uHeight: 0,
      isFullDepth: false,
    })
    const pduA = dev({ id: 'p1', name: 'pdu601', roleName: 'pdu', position: null, uHeight: 0 })
    const p = placement({ rackId: 'r1' })
    const cords = buildPowerCords(rack([con, pduA]), p, [
      cable(end('con601', 'PSU1'), end('pdu601', 'OUT5'), 'cab-4827'),
    ])
    expect(cords).toHaveLength(1)
    expect(cords[0]!.device).toBe('con601')
    expect(cords[0]!.side).toBe('A')
    const pts = cords[0]!.points
    expect(pts[0]![1]).toBeGreaterThan(p.height)
    expect(pts[pts.length - 1]![1]).toBeLessThanOrEqual(p.height)
  })
})

describe('railColor', () => {
  test('maps A/B to the theme feed colors', () => {
    expect(railColor('A')).toBe(theme.power.feedA)
    expect(railColor('B')).toBe(theme.power.feedB)
  })
})

describe('buildRoomPduStrips', () => {
  test('one A strip (left) and one B strip (right) per dual-fed rack', () => {
    const r = rack([dev({ name: 'srv-1' }), PDU_A, PDU_B], 'r1')
    const strips = buildRoomPduStrips([r], [placement({ rackId: 'r1' })])
    expect(strips).toHaveLength(2)
    const a = strips.find((s) => s.side === 'A')!
    const b = strips.find((s) => s.side === 'B')!
    expect(a.position[0]).toBeLessThan(1) // left of rack center x=1
    expect(b.position[0]).toBeGreaterThan(1) // right of center
    expect(a.scale[1]).toBeCloseTo(42 * 0.0445, 5) // full rack height
    expect(a.color).toBe(theme.power.feedA)
    expect(b.color).toBe(theme.power.feedB)
    expect(a.rackId).toBe('r1')
  })

  test('racks without PDUs produce no strips', () => {
    const r = rack([dev({ name: 'srv-1' })], 'r1')
    expect(buildRoomPduStrips([r], [placement({ rackId: 'r1' })])).toEqual([])
  })

  test('skips placements with no matching rack', () => {
    const r = rack([PDU_A, PDU_B], 'r1')
    expect(buildRoomPduStrips([r], [placement({ rackId: 'ghost' })])).toEqual([])
  })
})

describe('panelNodes', () => {
  const power: SitePower = {
    panels: [
      { id: '1', name: 'AMS1-PWR-A', location: null },
      { id: '2', name: 'AMS1-PWR-B', location: null },
    ],
    feeds: [],
  }

  test('places an A node and a B node at opposite room edges', () => {
    const placements = [placement({ rackId: 'r1', x: 0 }), placement({ rackId: 'r2', x: 4 })]
    const nodes = panelNodes(placements, power)
    expect(nodes).toHaveLength(2)
    const a = nodes.find((n) => n.side === 'A')!
    const b = nodes.find((n) => n.side === 'B')!
    expect(a.name).toBe('AMS1-PWR-A')
    expect(a.position[0]).toBeLessThan(b.position[0]) // A left of B
    expect(a.color).toBe(theme.power.feedA)
  })

  test('returns [] when there are no panels or no placements', () => {
    expect(panelNodes([], power)).toEqual([])
    expect(panelNodes([placement()], { panels: [], feeds: [] })).toEqual([])
  })
})

describe('collectSitePower', () => {
  const racks = [rack([dev({ name: 'srv-1' }), PDU_A, PDU_B], 'r1'), rack([dev({ name: 'srv-2' })], 'r2')]
  const power: SitePower = {
    panels: [
      { id: '1', name: 'AMS1-PWR-A', location: null },
      { id: '2', name: 'AMS1-PWR-B', location: null },
    ],
    feeds: [
      {
        id: '10', name: 'AMS1-SRV-01-feed-A', status: 'active', voltage: 415, amperage: 32,
        phase: 'three-phase', supply: 'ac', type: 'primary', maxUtilization: 80,
        panelName: 'AMS1-PWR-A', rackName: 'AMS1-SRV-01',
      },
    ],
  }

  test('summarizes panels, feed specs, PDU and rack counts', () => {
    const s = collectSitePower(racks, power)
    expect(s.pduCount).toBe(2) // two PDUs in r1
    expect(s.panelCount).toBe(2)
    expect(s.feedCount).toBe(1)
    expect(s.voltage).toBe(415)
    expect(s.phase).toBe('three-phase')
    expect(s.amperage).toBe(32)
  })

  test('works with no server power data (derives PDU count from racks)', () => {
    const s = collectSitePower(racks, undefined)
    expect(s.pduCount).toBe(2)
    expect(s.panelCount).toBe(0)
    expect(s.feedCount).toBe(0)
    expect(s.voltage).toBe(null)
  })

  test('returns zeros for a powerless site', () => {
    const s = collectSitePower([rack([dev()], 'r1')], { panels: [], feeds: [] })
    expect(s).toMatchObject({ pduCount: 0, panelCount: 0, feedCount: 0, voltage: null })
  })
})

describe('hasSitePowerInfra / hasRoomPowerOverlays', () => {
  const emptyRack = rack([dev({ name: 'srv-1' })], 'r-empty')
  const rackWithPduA = rack([dev({ name: 'srv-1' }), PDU_A], 'r-a')
  const rackWithUnresolvedPdu = rack(
    [dev({ id: 'pu', name: 'main-pdu', roleName: 'PDU', position: null })],
    'r-unresolved',
  )
  const rackWithNumericPdu101 = rack(
    [dev({ id: 'p1', name: 'pdu401', roleName: 'pdu', position: null })],
    'r-num',
  )
  const feedA: SitePower['feeds'][number] = {
    id: 'f1',
    name: 'AMS1-SRV-01-feed-A',
    status: 'active',
    voltage: 230,
    amperage: 32,
    phase: 'three-phase',
    supply: 'ac',
    type: 'primary',
    maxUtilization: 80,
    panelName: 'PANEL-A',
    rackName: 'AMS1-SRV-01',
  }

  test('test_hasSitePowerInfra_detectsPdusPanelsOrFeeds_falseWhenEmpty', () => {
    expect(hasSitePowerInfra([emptyRack], { panels: [], feeds: [] })).toBe(false)
    expect(hasSitePowerInfra([rackWithPduA], undefined)).toBe(true)
    expect(hasSitePowerInfra([emptyRack], { panels: [{ id: '1', name: 'PANEL-A', location: null }], feeds: [] })).toBe(true)
    expect(hasSitePowerInfra([emptyRack], { panels: [], feeds: [feedA] })).toBe(true)
  })

  test('test_hasRoomPowerOverlays_requiresSideResolvablePduOrPanel', () => {
    expect(hasRoomPowerOverlays([emptyRack], { panels: [], feeds: [feedA] })).toBe(false)
    expect(
      hasRoomPowerOverlays([rackWithUnresolvedPdu], { panels: [{ id: '1', name: 'MAIN', location: null }], feeds: [] }),
    ).toBe(false)
    expect(hasRoomPowerOverlays([rackWithNumericPdu101], undefined)).toBe(true)
    expect(
      hasRoomPowerOverlays([emptyRack], { panels: [{ id: '1', name: 'PANEL-A', location: null }], feeds: [] }),
    ).toBe(true)
  })
})
