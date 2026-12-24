import { describe, expect, test } from 'vitest'
import {
  DEFAULT_THRESHOLDS,
  thresholdsForSpan,
  type Bounds,
  type LayoutRoom,
  type RackPlacement,
} from '@net3d/shared'
import {
  buildFloorGridLines,
  buildRackFrontStrip,
  buildRackTopMeter,
  buildRoomFloorPlates,
  buildSavedRoomRenderables,
  buildSiteBgpPortals,
  buildSiteDcPortals,
  buildSiteInternalTrays,
  computeSiteCameraPose,
  rackEdgeBeaconPosition,
  rackFrontDirection,
} from './siteHall'
import type { SiteBgpSummary, SiteCorridorSummary, SiteDcLinkSummary, SiteInternalTrunk, SiteRackSummary } from './siteTelemetry'

const mkPlacement = (
  rackId: string,
  name: string,
  x: number,
  z: number,
  location: string | null = 'hall-1',
): RackPlacement => ({
  rackId,
  name,
  location,
  x,
  z,
  width: 0.6,
  depth: 1.2,
  height: 1.869,
})

const BOUNDS_MED: Bounds = {
  min: { x: -8, y: 0, z: -5 },
  max: { x: 8, y: 3, z: 5 },
}

describe('buildFloorGridLines & buildRoomFloorPlates', () => {
  test('test_buildFloorGridLines_generatesGridWithinFloorBounds', () => {
    const segs = buildFloorGridLines(BOUNDS_MED, 2)
    expect(segs.length).toBeGreaterThan(4)
    for (const [a, b] of segs) {
      expect(a[0]).toBeGreaterThanOrEqual(BOUNDS_MED.min.x - 1e-4)
      expect(a[0]).toBeLessThanOrEqual(BOUNDS_MED.max.x + 1e-4)
      expect(b[2]).toBeGreaterThanOrEqual(BOUNDS_MED.min.z - 1e-4)
      expect(b[2]).toBeLessThanOrEqual(BOUNDS_MED.max.z + 1e-4)
    }
  })

  test('test_buildRoomFloorPlates_derivesAutoLocationZonesWhenNoSavedRooms', () => {
    const placements = [
      mkPlacement('r1', 'NET-01', -2, -2, 'network-core'),
      mkPlacement('r2', 'NET-02', -1, -2, 'network-core'),
      mkPlacement('r3', 'SRV-01', -2, 2, 'server-hall-1'),
      mkPlacement('r4', 'SRV-02', 2, 2, 'server-hall-1'),
    ]
    const plates = buildRoomFloorPlates(placements, [])
    expect(plates).toHaveLength(2)
    expect(plates.map((p) => p.name).sort()).toEqual(['network-core', 'server-hall-1'])
    for (const pl of plates) {
      expect(pl.width).toBeGreaterThan(1)
      expect(pl.depth).toBeGreaterThan(1)
    }
    // When custom rooms are saved, auto-derived plates yield to saved rooms (empty)
    const saved: LayoutRoom[] = [
      { id: 'rm1', name: 'Cage A', bounds: { x: 0, z: 0, width: 4, depth: 4 } },
    ]
    expect(buildRoomFloorPlates(placements, saved)).toEqual([])
  })
})

describe('buildRackTopMeter', () => {
  const p = mkPlacement('r1', 'NET-01', 1, 2)

  test('test_buildRackTopMeter_returnsNullWhenNoTelemetryColor', () => {
    const summary: SiteRackSummary = {
      rackId: 'r1',
      rackName: 'NET-01',
      location: 'hall-1',
      deviceCount: 10,
      activeDeviceCount: 10,
      usedU: 20,
      uHeight: 42,
      powerW: 1500,
      hasDcLink: false,
      hasBgp: false,
      dcPeers: [],
      internalTrunkCount: 2,
      topPeers: [],
      rxBps: null,
      txBps: null,
      maxPct: null,
      stale: false,
      errorRate: 0,
      downCount: 0,
      discardRate: 0,
      color: null,
    }
    expect(buildRackTopMeter(p, summary)).toBeNull()
  })

  test('test_buildRackTopMeter_scalesFillAndMarksErrorsAndDown', () => {
    const summary: SiteRackSummary = {
      rackId: 'r1',
      rackName: 'NET-01',
      location: 'hall-1',
      deviceCount: 10,
      activeDeviceCount: 10,
      usedU: 20,
      uHeight: 42,
      powerW: 1500,
      hasDcLink: true,
      hasBgp: false,
      dcPeers: ['FRA1'],
      internalTrunkCount: 2,
      topPeers: ['SRV-01'],
      rxBps: 40e9,
      txBps: 50e9,
      maxPct: 50,
      stale: false,
      errorRate: 3,
      downCount: 0,
      discardRate: 0,
      color: '#ea580c',
    }
    const meter = buildRackTopMeter(p, summary)
    expect(meter).not.toBeNull()
    expect(meter!.y).toBeGreaterThan(p.height)
    expect(meter!.fillW).toBeGreaterThan(0)
    expect(meter!.fillW).toBeLessThanOrEqual(meter!.trackW)
    expect(meter!.erroring).toBe(true)
    expect(meter!.down).toBe(false)

    const downMeter = buildRackTopMeter(p, { ...summary, errorRate: 0, downCount: 1, color: '#dc2626' })
    expect(downMeter).not.toBeNull()
    expect(downMeter!.down).toBe(true)
    expect(downMeter!.erroring).toBe(false)
    expect(downMeter!.fillW).toBeCloseTo(downMeter!.trackW, 5)
  })
})

describe('buildSiteDcPortals', () => {
  const placements = [
    mkPlacement('r-net', 'AMS1-NET-01', -2, -2, 'network-core'),
    mkPlacement('r-srv', 'AMS1-SRV-01', 2, 2, 'server-hall-1'),
  ]

  const mkDc = (peerName: string, bearingDeg: number | null, borderRackIds: string[]): SiteDcLinkSummary => ({
    key: `dc:${peerName}`,
    peerName,
    bearingDeg,
    count: 2,
    bucket: '100G',
    commitRateKbps: 100_000_000,
    circuits: [],
    cids: ['C1'],
    borderRackIds,
    borderRackNames: borderRackIds.length ? ['AMS1-NET-01'] : [],
    localRouters: [],
    out: null,
    in: null,
    peakPct: null,
    stale: false,
    errorRate: 0,
    isDown: false,
    downBadgeLabel: null,
    bfdDown: false,
    critOpticLabel: null,
    severity: 'ok',
    alerts: [],
    color: '#0ea5e9',
    arcLine: {
      key: `AMS1|${peerName}`,
      siteA: 'AMS1',
      siteZ: peerName,
      title: `AMS1 ↔ ${peerName}`,
      positions: [],
      halves: { a: [], z: [], mid: [0, 0], midIndex: 0, aLabel: [0, 0], zLabel: [0, 0] },
      paths: { whole: [], a: [], z: [] },
      weight: 3,
      opacity: 0.8,
      circuits: [],
      cids: ['C1'],
      dashed: false,
      stale: false,
      rows: [],
      ends: [],
      metric: null,
    },
  })

  test('test_buildSiteDcPortals_anchorsMappedToBorderRackAndUnmappedToRoofCenter', () => {
    const portals = buildSiteDcPortals(
      [mkDc('FRA1', 120, ['r-net']), mkDc('LHR1', 121, [])],
      placements,
      BOUNDS_MED,
    )
    expect(portals).toHaveLength(2)
    const fra = portals.find((p) => p.dc.peerName === 'FRA1')!
    const lhr = portals.find((p) => p.dc.peerName === 'LHR1')!

    // FRA1 originates from AMS1-NET-01 (-2, h, -2)
    expect(fra.arcs[0]!.outPoints[0]![0]).toBeCloseTo(-2, 2)
    expect(fra.arcs[0]!.outPoints[0]![2]).toBeCloseTo(-2, 2)

    // Unmapped LHR1 gracefully originates from hall roof center (0, maxY, 0)
    expect(lhr.arcs[0]!.outPoints[0]![0]).toBeCloseTo(0, 2)
    expect(lhr.arcs[0]!.outPoints[0]![2]).toBeCloseTo(0, 2)

    // Clustered bearings (120° and 121°) were separated so portals never collide
    const dist = Math.hypot(
      fra.portalPos[0] - lhr.portalPos[0],
      fra.portalPos[2] - lhr.portalPos[2],
    )
    expect(dist).toBeGreaterThan(2.5)
  })
})

describe('buildSiteInternalTrays', () => {
  const placements = [
    mkPlacement('r-net', 'AMS1-NET-01', -2, -2, 'network-core'),
    mkPlacement('r-srv', 'AMS1-SRV-01', 3, 2, 'server-hall-1'),
  ]
  const trunk: SiteInternalTrunk = {
    key: 'int:AMS1-NET-01|AMS1-SRV-01',
    rackA: 'AMS1-NET-01',
    rackB: 'AMS1-SRV-01',
    rackIdA: 'r-net',
    rackIdB: 'r-srv',
    locationA: 'network-core',
    locationB: 'server-hall-1',
    isCrossRoom: true,
    cableIds: ['c1'],
    count: 4,
    hasLldp: false,
    speedBucket: '100G',
    medium: 'fiber',
    abBps: 20e9,
    baBps: 30e9,
    peakBps: 30e9,
    pct: 30,
    stale: false,
    errorRate: 0,
    downCount: 0,
    discardRate: 0,
    color: '#22c55e',
    members: [],
    historyTargets: [],
  }
  const corridor: SiteCorridorSummary = {
    key: 'cor:network-core|server-hall-1',
    locA: 'network-core',
    locB: 'server-hall-1',
    trunkKeys: [trunk.key],
    rackIds: ['r-net', 'r-srv'],
    linkCount: 4,
    speedBucket: '100G',
    abBps: 20e9,
    baBps: 30e9,
    peakBps: 30e9,
    pct: 30,
    stale: false,
    errorRate: 0,
    downCount: 0,
    discardRate: 0,
    color: '#22c55e',
  }

  test('test_buildSiteInternalTrays_switchesBetweenCorridorBuswaysAndRackTrays', () => {
    const lod = buildSiteInternalTrays([trunk], [corridor], true, placements, BOUNDS_MED)
    expect(lod).toHaveLength(1)
    expect(lod[0]!.kind).toBe('corridor')
    expect(lod[0]!.points.length).toBeGreaterThan(4)

    const detailed = buildSiteInternalTrays([trunk], [corridor], false, placements, BOUNDS_MED)
    expect(detailed).toHaveLength(1)
    expect(detailed[0]!.kind).toBe('trunk')
    expect(detailed[0]!.points[0]![0]).toBeCloseTo(-2, 2)
    expect(detailed[0]!.points[detailed[0]!.points.length - 1]![0]).toBeCloseTo(3, 2)
  })

  test('test_buildSiteInternalTrays_corridorLodStillShowsIntraRoomErroringTrunksAndHoveredRackTrunks', () => {
    const intraErrTrunk: SiteInternalTrunk = {
      ...trunk,
      key: 'int:AMS1-SRV-01|AMS1-SRV-02',
      rackA: 'AMS1-SRV-01',
      rackB: 'AMS1-SRV-02',
      rackIdA: 'r-srv',
      rackIdB: 'r-srv2',
      locationA: 'server-hall-1',
      locationB: 'server-hall-1',
      isCrossRoom: false,
      errorRate: 3.5,
      color: '#dc2626',
    }
    const extPlacements = [...placements, mkPlacement('r-srv2', 'AMS1-SRV-02', 4, 2, 'server-hall-1')]
    const lod = buildSiteInternalTrays([trunk, intraErrTrunk], [corridor], true, extPlacements, BOUNDS_MED, 'r-net')
    // Corridor stays present AND intra-room erroring trunk AND hovered rack's trunk are overlaid!
    expect(lod.some((item) => item.kind === 'corridor')).toBe(true)
    expect(lod.some((item) => item.key === intraErrTrunk.key)).toBe(true)
    expect(lod.some((item) => item.key === trunk.key)).toBe(true)

    // Intra-room DOWN trunk is also overlaid under Corridor LOD even with 0 errors and no hover
    const intraDownTrunk: SiteInternalTrunk = { ...intraErrTrunk, errorRate: 0, downCount: 1 }
    const lodDown = buildSiteInternalTrays([trunk, intraDownTrunk], [corridor], true, extPlacements, BOUNDS_MED, null)
    expect(lodDown.some((item) => item.key === intraDownTrunk.key)).toBe(true)
  })
})

describe('buildSiteBgpPortals', () => {
  test('test_buildSiteBgpPortals_placesPortalsInOpenAngularGapsAwayFromDcPortals', () => {
    const placements = [mkPlacement('r-net', 'AMS1-NET-01', -2, -2, 'network-core')]
    const bgp: SiteBgpSummary[] = [
      {
        key: 'bgp:ams1:transit:1299',
        stub: {
          id: 'ams1:transit:1299',
          site: 'AMS1',
          category: 'transit',
          label: 'Arelion',
          asn: 1299,
          asns: [1299],
          routers: ['ams1-cr-01'],
          interfaces: [],
          ipv4: null,
          ipv6: null,
          sessionsUp: 1,
          sessionsTotal: 1,
          stale: false,
          scrubActive: false,
          live: null,
          links: [],
          exchanges: [],
          sessions: [],
        },
        rackIds: ['r-net'],
        rackNames: ['AMS1-NET-01'],
        rxBps: 10e9,
        txBps: 5e9,
        pct: 10,
        errorRate: 0,
        isDown: false,
        bfdDown: false,
        critOpticLabel: null,
        color: '#8b5cf6',
      },
    ]
    // DC portals at 90° and 180° — naive 180/2 = 90° would collide directly with the 90° DC portal!
    const dcAngles = [90, 180]
    const portals = buildSiteBgpPortals(bgp, dcAngles, placements, BOUNDS_MED)
    expect(portals).toHaveLength(1)
    const [px, , pz] = portals[0]!.portalPos
    const angleDeg = ((Math.atan2(px, -pz) * 180) / Math.PI + 360) % 360
    for (const d of dcAngles) {
      const diff = Math.min(Math.abs(angleDeg - d), 360 - Math.abs(angleDeg - d))
      expect(diff).toBeGreaterThan(25)
    }
  })
})

describe('computeSiteCameraPose', () => {
  test('test_computeSiteCameraPose_allPresetsStaySafelyInsideNavThresholdsForSmallMedLargeHalls', () => {
    const halls: Bounds[] = [
      { min: { x: -2, y: 0, z: -2 }, max: { x: 2, y: 3, z: 2 } }, // 4m PoP
      BOUNDS_MED, // 16m hall
      { min: { x: -30, y: 0, z: -20 }, max: { x: 30, y: 3.5, z: 20 } }, // 60m campus hall
    ]
    for (const bounds of halls) {
      const cx = (bounds.min.x + bounds.max.x) / 2
      const cz = (bounds.min.z + bounds.max.z) / 2
      const span = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z, 4)
      const t = thresholdsForSpan(span)

      for (const view of ['iso', 'top', 'front', 'side'] as const) {
        for (const panelOpen of [false, true]) {
          const pose = computeSiteCameraPose(bounds, view, panelOpen)
          const distToCenter = Math.hypot(pose.position[0] - cx, pose.position[1] - 1, pose.position[2] - cz)
          // Never accidentally triggers exitToMap
          expect(distToCenter).toBeLessThan(t.siteExitRearm)
          // Never accidentally drops inside rackEnterRearm
          expect(distToCenter).toBeGreaterThan(DEFAULT_THRESHOLDS.rackEnterRearm)
        }
      }
    }
  })

  test('test_computeSiteCameraPose_panelOpenShiftsTargetToKeepHallCenteredLeftOfDrawer', () => {
    const closed = computeSiteCameraPose(BOUNDS_MED, 'iso', false)
    const open = computeSiteCameraPose(BOUNDS_MED, 'iso', true)
    expect(Math.hypot(open.target[0] - closed.target[0], open.target[2] - closed.target[2])).toBeGreaterThan(0.5)
  })
})

describe('buildSavedRoomRenderables', () => {
  test('test_buildSavedRoomRenderables_nestedCageAndColdAisle_layersWithoutZFightingAndSeparatesLabels', () => {
    const placements = [
      mkPlacement('r1', 'cabinet_1', -2, -1.5, 'hall_2'),
      mkPlacement('r2', 'cabinet_2', -2, 1.5, 'hall_2'),
    ]
    const rooms: LayoutRoom[] = [
      // Deliberately list the small inner cold aisle BEFORE the outer hall cage
      { id: 'cold-1', name: 'Cold aisle', color: '#38bdf8', bounds: { x: -2, z: 0, width: 6, depth: 1.4 } },
      { id: 'cage-1', name: 'ORY Hall 2 Cage 1', color: '#0f766e', bounds: { x: -2, z: 0, width: 10, depth: 8 } },
    ]
    const out = buildSavedRoomRenderables(rooms, placements)
    expect(out).toHaveLength(2)

    const cage = out.find((r) => r.room.id === 'cage-1')!
    const aisle = out.find((r) => r.room.id === 'cold-1')!

    // Outer cage encloses racks and renders strictly below inner cold aisle
    expect(cage.enclosesRacks).toBe(true)
    expect(aisle.enclosesRacks).toBe(false)
    expect(cage.y).toBeLessThan(aisle.y)
    expect(cage.fillOpacity).toBeLessThan(aisle.fillOpacity)

    // Cage label anchors outside the front edge so it never collides with racks or aisle label
    expect(cage.labelPos[2]).toBeGreaterThan(cage.room.bounds.z + cage.room.bounds.depth / 2)
    expect(cage.labelAnchorY).toBe('top')

    // Cold aisle label stays centered inside the aisle
    expect(aisle.labelPos[0]).toBeCloseTo(-2, 5)
    expect(aisle.labelPos[2]).toBeCloseTo(0, 5)
    expect(aisle.labelAnchorY).toBe('middle')

    // Both rooms produce closed 5-point perimeter borders
    expect(cage.borderPoints).toHaveLength(5)
    expect(aisle.borderPoints).toHaveLength(5)
  })
})

describe('rack orientation helpers', () => {
  test('test_rackFrontDirection_allFourRotations_returnsCardinalUnitVectors', () => {
    expect(rackFrontDirection(undefined)).toEqual({ dx: 0, dz: 1 })
    expect(rackFrontDirection(0)).toEqual({ dx: 0, dz: 1 })
    expect(rackFrontDirection(90)).toEqual({ dx: 1, dz: 0 })
    expect(rackFrontDirection(180)).toEqual({ dx: 0, dz: -1 })
    expect(rackFrontDirection(270)).toEqual({ dx: -1, dz: 0 })
  })

  test('test_buildRackFrontStrip_rotatedRacks_placesBezelOnTrueFrontFace', () => {
    const r0 = { ...mkPlacement('r0', 'R0', 0, 0), rotationDeg: 0 as const }
    const r180 = { ...mkPlacement('r180', 'R180', 0, 0), rotationDeg: 180 as const }
    const r90 = { ...mkPlacement('r90', 'R90', 0, 0), width: 1.2, depth: 0.6, rotationDeg: 90 as const }
    const r270 = { ...mkPlacement('r270', 'R270', 0, 0), width: 1.2, depth: 0.6, rotationDeg: 270 as const }

    expect(buildRackFrontStrip(r0).position[2]).toBeGreaterThan(0.59)
    expect(buildRackFrontStrip(r180).position[2]).toBeLessThan(-0.59)
    expect(buildRackFrontStrip(r90).position[0]).toBeGreaterThan(0.59)
    expect(buildRackFrontStrip(r270).position[0]).toBeLessThan(-0.59)
  })

  test('test_buildRackTopMeter_rotated180And90_anchorsBarToTrueFrontEdge', () => {
    const summary: SiteRackSummary = {
      rackId: 'r1',
      rackName: 'R1',
      location: 'hall-1',
      deviceCount: 1,
      activeDeviceCount: 1,
      usedU: 10,
      uHeight: 46,
      powerW: 500,
      hasDcLink: false,
      hasBgp: false,
      dcPeers: [],
      internalTrunkCount: 1,
      topPeers: [],
      rxBps: 10e9,
      txBps: 10e9,
      maxPct: 50,
      stale: false,
      errorRate: 0,
      downCount: 0,
      discardRate: 0,
      color: '#22c55e',
    }
    const r180 = { ...mkPlacement('r1', 'R1', 2, 4), rotationDeg: 180 as const }
    const m180 = buildRackTopMeter(r180, summary)!
    expect(m180.z).toBeLessThan(r180.z)
    expect(m180.trackW).toBeGreaterThan(m180.trackD)

    const r90 = { ...mkPlacement('r1', 'R1', 2, 4), width: 1.2, depth: 0.6, rotationDeg: 90 as const }
    const m90 = buildRackTopMeter(r90, summary)!
    expect(m90.x).toBeGreaterThan(r90.x)
    expect(m90.trackD).toBeGreaterThan(m90.trackW)
    expect(m90.fillD).toBeGreaterThan(0)
    expect(m90.fillD).toBeLessThanOrEqual(m90.trackD)
  })

  test('test_rackEdgeBeaconPosition_frontAndRear_followRackRotation', () => {
    const r180 = { ...mkPlacement('r1', 'R1', 1, 2), rotationDeg: 180 as const }
    const front = rackEdgeBeaconPosition(r180, 'front', 0.08)
    const rear = rackEdgeBeaconPosition(r180, 'rear', 0.04)
    expect(front[2]).toBeLessThan(r180.z)
    expect(rear[2]).toBeGreaterThan(r180.z)
    expect(front[1]).toBeCloseTo(r180.height + 0.08, 5)
    expect(rear[1]).toBeCloseTo(r180.height + 0.04, 5)
  })
})
