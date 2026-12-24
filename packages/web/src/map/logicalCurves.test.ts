import { describe, expect, test } from 'vitest'
import type { LogicalGraph, LogicalNode } from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { MARKER_RADIUS } from './arcLabels'
import { logicalLines, nodeAnchors, type LatLng } from './arcLines'
import {
  LOGICAL_POD_MIN_ZOOM,
  computeLogicalSagitta,
  corridorKey,
  curveLogicalLines,
  placeRouterPods,
  projectMercatorPx,
  sampleQuadBezierPx,
  shortRouterSuffix,
  stackSites,
  unprojectMercatorPx,
} from './logicalCurves'

const site = (name: string, latitude: number, longitude: number, role: Site['role'] = 'pop'): Site =>
  ({ id: `site-${name}`, name, latitude, longitude, role }) as Site

const routerNode = (id: string, siteName: string, roleName = 'Core Router', sid: number | null = null): LogicalNode => ({
  id,
  name: id,
  tier: 'core',
  siteName,
  device: { id: `dev-${id}`, name: id, siteName, roleName, roleColor: '0ea5e9' },
  sid,
})

describe('projectMercatorPx & unprojectMercatorPx', () => {
  test('test_projectMercatorPx_roundTrip_recoversLatLngAcrossHemispheres', () => {
    const samples: LatLng[] = [
      [52.37, 4.89],
      [-33.86, 151.21],
      [40.71, -74.01],
    ]
    for (const zoom of [4, 7, 10]) {
      for (const ll of samples) {
        const pt = projectMercatorPx(ll, zoom)
        const back = unprojectMercatorPx(pt, zoom)
        expect(back[0]).toBeCloseTo(ll[0], 5)
        expect(back[1]).toBeCloseTo(ll[1], 5)
      }
    }
  })
})

describe('corridorKey & shortRouterSuffix', () => {
  test('test_corridorKey_orderIndependent_returnsCanonicalKey', () => {
    expect(corridorKey('AMS1', 'FRA1')).toBe('AMS1|FRA1')
    expect(corridorKey('FRA1', 'AMS1')).toBe('AMS1|FRA1')
  })

  test('test_shortRouterSuffix_stripsLeadingSitePrefixAndKeepsShortHost', () => {
    expect(shortRouterSuffix('dc1-core-1', 'dc1')).toBe('core-1')
    expect(shortRouterSuffix('AMS1-core-01', 'AMS1')).toBe('core-01')
    expect(shortRouterSuffix('core-1', 'dc1')).toBe('core-1')
    expect(shortRouterSuffix('dc1', 'dc1')).toBe('dc1')
    expect(shortRouterSuffix('AMS1-core-01', null)).toBe('AMS1-core-01')
  })
})

describe('computeLogicalSagitta', () => {
  const a = { x: 0, y: 0 }
  const b = { x: 200, y: 0 }

  test('test_computeLogicalSagitta_parallelEdges_fansSymmetricallyAroundChord', () => {
    const s2a = computeLogicalSagitta({ slot: -0.5, count: 2, chordPx: 200, a, b, obstacles: [], expandedEndpoints: false })
    const s2b = computeLogicalSagitta({ slot: 0.5, count: 2, chordPx: 200, a, b, obstacles: [], expandedEndpoints: false })
    expect(s2a).toBeLessThan(0)
    expect(s2b).toBeCloseTo(-s2a, 9)

    const s3a = computeLogicalSagitta({ slot: -1, count: 3, chordPx: 200, a, b, obstacles: [], expandedEndpoints: false })
    const s3m = computeLogicalSagitta({ slot: 0, count: 3, chordPx: 200, a, b, obstacles: [], expandedEndpoints: false })
    const s3b = computeLogicalSagitta({ slot: 1, count: 3, chordPx: 200, a, b, obstacles: [], expandedEndpoints: false })
    expect(s3m).toBe(0)
    expect(s3a).toBeLessThan(0)
    expect(s3b).toBeCloseTo(-s3a, 9)

    const s4 = [-1.5, -0.5, 0.5, 1.5].map((slot) =>
      computeLogicalSagitta({ slot, count: 4, chordPx: 200, a, b, obstacles: [], expandedEndpoints: false }),
    )
    expect(s4[0]!).toBeLessThan(s4[1]!)
    expect(s4[1]!).toBeLessThan(s4[2]!)
    expect(s4[2]!).toBeLessThan(s4[3]!)
    const maxBow = Math.min(200 * 0.26, 68)
    for (const s of s4) expect(Math.abs(s)).toBeLessThanOrEqual(maxBow)
  })

  test('test_computeLogicalSagitta_denseShortCorridor_keepsOuterLanesDistinct', () => {
    const shortB = { x: 100, y: 0 }
    const slots = [-3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5]
    const sagittas = slots.map((slot) =>
      computeLogicalSagitta({ slot, count: 8, chordPx: 100, a, b: shortB, obstacles: [], expandedEndpoints: false }),
    )
    for (let i = 1; i < sagittas.length; i++) {
      expect(sagittas[i]!).toBeGreaterThan(sagittas[i - 1]! + 1)
    }
    const maxBow = Math.min(100 * 0.26, 68)
    for (const s of sagittas) expect(Math.abs(s)).toBeLessThanOrEqual(maxBow + 1e-9)
  })

  test('test_computeLogicalSagitta_singleEdgeWithCollinearCity_bendsAwayFromObstacle', () => {
    const bent = computeLogicalSagitta({
      slot: 0,
      count: 1,
      chordPx: 200,
      a,
      b,
      obstacles: [{ x: 100, y: 5 }],
      expandedEndpoints: false,
    })
    expect(bent).toBe(-18)

    const straight = computeLogicalSagitta({
      slot: 0,
      count: 1,
      chordPx: 200,
      a,
      b,
      obstacles: [],
      expandedEndpoints: false,
    })
    expect(straight).toBe(0)

    const gentleLong = computeLogicalSagitta({
      slot: 0,
      count: 1,
      chordPx: 320,
      a,
      b: { x: 320, y: 0 },
      obstacles: [],
      expandedEndpoints: false,
    })
    expect(gentleLong).toBe(6)
  })

  test('test_computeLogicalSagitta_zeroLengthChord_returnsZeroWithoutNaN', () => {
    const pt = { x: 100, y: 100 }
    const s1 = computeLogicalSagitta({ slot: 0, count: 1, chordPx: 0, a: pt, b: pt, obstacles: [{ x: 100, y: 105 }], expandedEndpoints: false })
    const s2 = computeLogicalSagitta({ slot: -0.5, count: 2, chordPx: 0, a: pt, b: pt, obstacles: [], expandedEndpoints: false })
    expect(s1).toBe(0)
    expect(s2).toBe(0)
    expect(Number.isNaN(s1)).toBe(false)
    expect(Number.isNaN(s2)).toBe(false)
  })
})

describe('sampleQuadBezierPx', () => {
  test('test_sampleQuadBezierPx_midpointDisplacedByExactSagitta', () => {
    const pts = sampleQuadBezierPx({ x: 0, y: 0 }, { x: 100, y: 0 }, 15, 28)
    expect(pts).toHaveLength(29)
    expect(pts[0]).toEqual({ x: 0, y: 0 })
    expect(pts[28]).toEqual({ x: 100, y: 0 })
    expect(pts[14]!.x).toBeCloseTo(50, 9)
    expect(pts[14]!.y).toBeCloseTo(15, 9)
  })
})

describe('placeRouterPods', () => {
  test('test_placeRouterPods_belowMinZoom_keepsEmptyPodsAndFlagsMultiRouterSites', () => {
    const sites = [
      site('AMS1', 52.37, 4.89),
      site('FRA1', 50.11, 8.68),
      site('LUX1', 49.61, 6.13),
    ]
    const graph: LogicalGraph = {
      nodes: [
        routerNode('AMS1-core-01', 'AMS1'),
        routerNode('AMS1-core-02', 'AMS1'),
        routerNode('FRA1-core-01', 'FRA1'),
        routerNode('LUX1-edge-01', 'LUX1', 'Edge Router'),
      ],
      edges: [
        { id: 'AMS1-core-01~FRA1-core-01', a: 'AMS1-core-01', b: 'FRA1-core-01', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
        { id: 'AMS1-core-02~LUX1-edge-01', a: 'AMS1-core-02', b: 'LUX1-edge-01', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      ],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const res = placeRouterPods(graph, sites, lines, LOGICAL_POD_MIN_ZOOM - 1)
    expect(res.pods).toEqual([])
    expect(res.podSiteNames.size).toBe(0)
    expect(res.routerAnchors.size).toBe(0)
    expect(res.multiRouterSiteNames.has('AMS1')).toBe(true)
    expect(res.multiRouterSiteNames.has('LUX1')).toBe(false)
    expect(res.clearanceCircles).toHaveLength(3)
    expect(res.clearanceCircles.every((c) => c.r === MARKER_RADIUS)).toBe(true)
  })

  test('test_placeRouterPods_atRegionalZoom_ordersRoutersByNeighborBearingAndEmitsClearanceCircles', () => {
    const sites = [
      site('AMS1', 52.37, 4.89),
      site('FRA1', 50.11, 8.68),
      site('LON1', 51.51, -0.13),
    ]
    const graph: LogicalGraph = {
      nodes: [
        routerNode('ams-core-1', 'AMS1', 'Core Router', 16001),
        routerNode('ams-core-2', 'AMS1', 'Core Router', 16002),
        routerNode('fra-core-1', 'FRA1', 'Core Router', 16003),
        routerNode('lon-core-1', 'LON1', 'Core Router', 16004),
      ],
      edges: [
        { id: 'ams-core-1~fra-core-1', a: 'ams-core-1', b: 'fra-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
        { id: 'ams-core-2~lon-core-1', a: 'ams-core-2', b: 'lon-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      ],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const res = placeRouterPods(graph, sites, lines, 8)
    expect(res.pods).toHaveLength(1)
    const pod = res.pods[0]!
    expect(pod.primarySite).toBe('AMS1')
    expect(res.podSiteNames.has('AMS1')).toBe(true)

    const eastAnchor = res.routerAnchors.get('ams-core-1')!
    const westAnchor = res.routerAnchors.get('ams-core-2')!
    expect(eastAnchor[1]).toBeGreaterThan(4.89)
    expect(westAnchor[1]).toBeLessThan(4.89)

    const amsClearance = res.clearanceCircles.find((c) => Math.abs(c.at[0] - 52.37) < 1e-4 && Math.abs(c.at[1] - 4.89) < 1e-4)
    expect(amsClearance).toBeDefined()
    expect(amsClearance!.r).toBeGreaterThanOrEqual(pod.radiusPx + 4)
    expect(amsClearance!.r).toBeGreaterThan(MARKER_RADIUS)
    expect(pod.routers.every((r) => Number.isFinite(r.angleRad))).toBe(true)
  })

  test('test_placeRouterPods_adjacentMetroSites_mergeAtZ7AndSeparateAtZ8', () => {
    // Two metro sites ~16 px apart at z7 (e.g. ~18 km apart in Europe)
    const sites = [
      site('MET1', 52.37, 4.89),
      site('MET2', 52.27, 5.08),
      site('FRA1', 50.11, 8.68),
    ]
    const graph: LogicalGraph = {
      nodes: [
        routerNode('met1-core-1', 'MET1'),
        routerNode('met1-core-2', 'MET1'),
        routerNode('met2-core-1', 'MET2'),
        routerNode('met2-core-2', 'MET2'),
        routerNode('fra-core-1', 'FRA1'),
      ],
      edges: [
        { id: 'met1-core-1~fra-core-1', a: 'met1-core-1', b: 'fra-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
        { id: 'met1-core-2~fra-core-1', a: 'met1-core-2', b: 'fra-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
        { id: 'met2-core-1~fra-core-1', a: 'met2-core-1', b: 'fra-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
        { id: 'met2-core-2~fra-core-1', a: 'met2-core-2', b: 'fra-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      ],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    // At z7 they would overlap if drawn as two ~23px pods, so they merge cleanly into one pod
    const z7 = placeRouterPods(graph, sites, lines, 7)
    expect(z7.pods).toHaveLength(1)
    expect(z7.pods[0]!.sites).toEqual(['MET1', 'MET2'])
    // At z8 their separation doubles (~32px) so they unpack into two distinct pods
    const z8 = placeRouterPods(graph, sites, lines, 8)
    expect(z8.pods).toHaveLength(2)
  })

  test('test_placeRouterPods_largeMetroPod_scalesRadiusWideEnoughFor12Routers', () => {
    const sites = [site('DC1', 48.86, 2.35), site('FRA1', 50.11, 8.68)]
    const nodes: LogicalNode[] = [routerNode('fra-core-1', 'FRA1')]
    const edges = []
    for (let i = 1; i <= 12; i++) {
      const id = `dc1-r${i}`
      nodes.push(routerNode(id, 'DC1'))
      edges.push({ id: `fra-core-1~${id}`, a: 'fra-core-1', b: id, layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] })
    }
    const graph: LogicalGraph = { nodes, edges }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const res = placeRouterPods(graph, sites, lines, 9)
    expect(res.pods).toHaveLength(1)
    expect(res.pods[0]!.radiusPx).toBeGreaterThanOrEqual(40)
  })

  test('test_placeRouterPods_colocatedSites_unpackIntoSharedMetroPod', () => {
    const sites = [
      site('ORY', 48.86, 2.35),
      site('DC1', 48.86, 2.35),
    ]
    const graph: LogicalGraph = {
      nodes: [
        routerNode('ory-blf-1', 'ORY', 'Border Leaf'),
        routerNode('dc1-core-1', 'DC1', 'Core Router'),
      ],
      edges: [
        { id: 'dc1-core-1~ory-blf-1', a: 'dc1-core-1', b: 'ory-blf-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      ],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    expect(lines).toHaveLength(1)

    const res = placeRouterPods(graph, sites, lines, 8)
    expect(res.pods).toHaveLength(1)
    expect(res.pods[0]!.sites).toEqual(['DC1', 'ORY'])
    const a1 = res.routerAnchors.get('ory-blf-1')!
    const a2 = res.routerAnchors.get('dc1-core-1')!
    expect(a1).toBeDefined()
    expect(a2).toBeDefined()
    expect(Math.hypot(a1[0] - a2[0], a1[1] - a2[1])).toBeGreaterThan(0)

    const curved = curveLogicalLines(lines, sites, 8, { routerAnchors: res.routerAnchors, expandedEndpoints: true })
    expect(curved).toHaveLength(1)
    const start = curved[0]!.positions[0]!
    const end = curved[0]!.positions.at(-1)!
    expect(Math.hypot(start[0] - end[0], start[1] - end[1])).toBeGreaterThan(0)
    for (const [lat, lng] of curved[0]!.positions) {
      expect(Number.isFinite(lat)).toBe(true)
      expect(Number.isFinite(lng)).toBe(true)
    }
  })

  const isisEdge = (a: string, b: string) => ({ id: `${a}~${b}`, a, b, layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] })

  test('test_placeRouterPods_routerlessSiteUnderHalo_joinsPodLabelAndHidesItsDot', () => {
    const sites = [site('ORY', 48.8566, 2.3522), site('DC1', 48.8566, 2.3522), site('AMS', 52.3, 4.9)]
    const graph: LogicalGraph = {
      nodes: [routerNode('ory-core-1', 'ORY'), routerNode('ory-pe-1', 'ORY', 'Edge Router'), routerNode('ams-core-1', 'AMS')],
      edges: [isisEdge('ory-core-1', 'ams-core-1'), isisEdge('ory-pe-1', 'ams-core-1')],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const res = placeRouterPods(graph, sites, lines, 8)
    expect(res.pods).toHaveLength(1)
    expect(res.pods[0]!.sites).toEqual(['DC1', 'ORY'])
    expect(res.pods[0]!.label).toBe('DC1 / ORY')
    expect(res.pods[0]!.primarySite).toBe('ORY')
    expect(res.podSiteNames.has('DC1')).toBe(true)
  })

  test('test_placeRouterPods_nearbyRouterlessSite_absorbedWithinHalo', () => {
    // ~20 m apart: outside COLOCATED_DEG_EPS but well inside the halo at z8.
    const sites = [site('ROM', 41.9, 12.5), site('AMS1', 41.899806, 12.500041), site('AMS', 52.3, 4.9)]
    const graph: LogicalGraph = {
      nodes: [routerNode('rom-core-1', 'ROM'), routerNode('rom-core-2', 'ROM'), routerNode('ams-core-1', 'AMS')],
      edges: [isisEdge('rom-core-1', 'ams-core-1'), isisEdge('rom-core-2', 'ams-core-1')],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const res = placeRouterPods(graph, sites, lines, 8)
    expect(res.pods).toHaveLength(1)
    expect(res.pods[0]!.sites).toEqual(['AMS1', 'ROM'])
    expect(res.pods[0]!.primarySite).toBe('ROM')
  })

  test('test_placeRouterPods_routerlessSiteFarFromPod_keepsItsOwnDot', () => {
    const sites = [site('ORY', 48.8566, 2.3522), site('CBV', 49.0, 2.6), site('AMS', 52.3, 4.9)]
    const graph: LogicalGraph = {
      nodes: [routerNode('ory-core-1', 'ORY'), routerNode('ory-pe-1', 'ORY', 'Edge Router'), routerNode('ams-core-1', 'AMS')],
      edges: [isisEdge('ory-core-1', 'ams-core-1'), isisEdge('ory-pe-1', 'ams-core-1')],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const res = placeRouterPods(graph, sites, lines, 8)
    expect(res.pods).toHaveLength(1)
    expect(res.pods[0]!.sites).not.toContain('CBV')
    expect(res.podSiteNames.has('CBV')).toBe(false)
  })

  test('test_placeRouterPods_singleRouterAfterTrim_noPod', () => {
    const sites = [site('ORY', 48.8566, 2.3522), site('DC1', 48.8566, 2.3522), site('AMS', 52.3, 4.9)]
    const graph: LogicalGraph = {
      nodes: [routerNode('ory-core-1', 'ORY'), routerNode('ams-core-1', 'AMS')],
      edges: [isisEdge('ory-core-1', 'ams-core-1')],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const res = placeRouterPods(graph, sites, lines, 8)
    expect(res.pods).toEqual([])
    expect(res.podSiteNames.size).toBe(0)
  })
})

describe('curveLogicalLines', () => {
  test('test_curveLogicalLines_parallelRouterEdgesBetweenSameSites_distinctNonOverlappingMidpoints', () => {
    const sites = [site('AMS1', 52.37, 4.89), site('FRA1', 50.11, 8.68)]
    const graph: LogicalGraph = {
      nodes: [
        routerNode('AMS1-core-01', 'AMS1'),
        routerNode('AMS1-core-02', 'AMS1'),
        routerNode('FRA1-core-01', 'FRA1'),
        routerNode('FRA1-core-02', 'FRA1'),
      ],
      edges: [
        {
          id: 'AMS1-core-01~FRA1-core-01',
          a: 'AMS1-core-01',
          b: 'FRA1-core-01',
          layers: { physical: { up: 1, total: 1, label: '' }, isis: { up: 1, total: 1, label: 'L2 UP' } },
          isisMetric: { a: 10, b: 10 },
          members: [{ id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } }],
        },
        {
          id: 'AMS1-core-02~FRA1-core-02',
          a: 'AMS1-core-02',
          b: 'FRA1-core-02',
          layers: { physical: { up: 1, total: 1, label: '' }, isis: { up: 0, total: 1, down: 1, label: 'L2 DOWN' } },
          members: [{ id: 'C2', a: { deviceName: 'AMS1-core-02', name: 'et-0/0/1' }, b: { deviceName: 'FRA1-core-02', name: 'et-0/0/1' } }],
        },
      ],
    }
    const base = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const curved = curveLogicalLines(base, sites, 5)
    expect(curved).toHaveLength(2)

    const mid0 = projectMercatorPx(curved[0]!.halves.mid, 5)
    const mid1 = projectMercatorPx(curved[1]!.halves.mid, 5)
    expect(Math.hypot(mid0.x - mid1.x, mid0.y - mid1.y)).toBeGreaterThan(6)

    // Endpoints stay at site centres
    expect(curved[0]!.positions[0]![0]).toBeCloseTo(52.37, 5)
    expect(curved[0]!.positions[0]![1]).toBeCloseTo(4.89, 5)
    expect(curved[0]!.positions.at(-1)![0]).toBeCloseTo(50.11, 5)
    expect(curved[0]!.positions.at(-1)![1]).toBeCloseTo(8.68, 5)

    // Preserves metadata
    expect(curved[0]!.cids).toEqual(['C1'])
    expect(curved[0]!.ends).toEqual(base[0]!.ends)
    expect(curved[0]!.rows).toEqual(base[0]!.rows)
    expect(curved[0]!.metric).toEqual({ a: 10, z: 10 })
    expect(curved[1]!.igpDown).toBe(true)
  })

  test('test_curveLogicalLines_antimeridianSpan_unwrapsShortestPathAndSplitsCleanly', () => {
    const sites = [site('MEL1', -37.8136, 144.9631), site('MIA1', 25.7617, -80.1918)]
    const graph: LogicalGraph = {
      nodes: [routerNode('MEL1-core-01', 'MEL1'), routerNode('MIA1-core-01', 'MIA1')],
      edges: [
        { id: 'MEL1-core-01~MIA1-core-01', a: 'MEL1-core-01', b: 'MIA1-core-01', layers: { physical: { up: 1, total: 1, label: '' } }, members: [] },
      ],
    }
    const base = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const curved = curveLogicalLines(base, sites, 4)
    expect(curved).toHaveLength(1)
    expect(curved[0]!.paths.whole).toHaveLength(2)
    // Curves across the Pacific (±180°), never crossing 0° prime meridian
    for (const [lat, lng] of curved[0]!.positions) {
      expect(Number.isFinite(lat)).toBe(true)
      expect(Number.isFinite(lng)).toBe(true)
      expect(Math.abs(lng)).toBeGreaterThan(70)
    }
    // First piece reaches +180°, second starts at -180°
    expect(curved[0]!.paths.whole[0]!.at(-1)![1]).toBeCloseTo(180, 6)
    expect(curved[0]!.paths.whole[1]![0]![1]).toBeCloseTo(-180, 6)
  })

  test('test_curveLogicalLines_oppositeDirectionCorridorEdges_fanApartWithoutOverlap', () => {
    const sites = [site('AMS1', 52.37, 4.89), site('FRA1', 50.11, 8.68)]
    const graph: LogicalGraph = {
      nodes: [
        routerNode('a-ams', 'AMS1'),
        routerNode('a-fra', 'FRA1'),
        routerNode('z-ams', 'AMS1'),
        routerNode('z-fra', 'FRA1'),
      ],
      edges: [
        // edge.a is at AMS1, edge.b at FRA1 (siteA = AMS1, siteZ = FRA1)
        { id: 'a-ams~z-fra', a: 'a-ams', b: 'z-fra', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
        // edge.a is at FRA1, edge.b at AMS1 (siteA = FRA1, siteZ = AMS1 — reversed orientation!)
        { id: 'a-fra~z-ams', a: 'a-fra', b: 'z-ams', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      ],
    }
    const base = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    expect(base[0]!.siteA).toBe('AMS1')
    expect(base[1]!.siteA).toBe('FRA1')
    const curved = curveLogicalLines(base, sites, 5)
    const mid0 = projectMercatorPx(curved[0]!.halves.mid, 5)
    const mid1 = projectMercatorPx(curved[1]!.halves.mid, 5)
    expect(Math.hypot(mid0.x - mid1.x, mid0.y - mid1.y)).toBeGreaterThan(6)
  })

  test('test_curveLogicalLines_colocatedSitesBelowPodZoom_producesFiniteCoordinatesWithoutNaN', () => {
    const sites = [site('ORY', 48.86, 2.35), site('DC1', 48.86, 2.35)]
    const graph: LogicalGraph = {
      nodes: [routerNode('ory-blf-1', 'ORY'), routerNode('dc1-core-1', 'DC1')],
      edges: [
        { id: 'dc1-core-1~ory-blf-1', a: 'dc1-core-1', b: 'ory-blf-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      ],
    }
    const base = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const curved = curveLogicalLines(base, sites, 5)
    expect(curved).toHaveLength(1)
    for (const [lat, lng] of curved[0]!.positions) {
      expect(Number.isFinite(lat)).toBe(true)
      expect(Number.isFinite(lng)).toBe(true)
    }
  })

  test('test_curveLogicalLines_singleLinkWithCollinearIntermediateHub_bendsClearOfHub', () => {
    const sites = [
      site('DC1', 48.86, 2.35),
      site('BUD1', 50.85, 4.35),
      site('AMS1', 52.37, 4.89),
    ]
    const graph: LogicalGraph = {
      nodes: [routerNode('par-core-1', 'DC1'), routerNode('ams-core-1', 'AMS1')],
      edges: [
        { id: 'ams-core-1~par-core-1', a: 'ams-core-1', b: 'par-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      ],
    }
    const base = logicalLines(graph, nodeAnchors(graph, sites), sites, [], new Set(), undefined, { useRoutes: false })
    const curved = curveLogicalLines(base, sites, 6)
    const budPx = projectMercatorPx([50.85, 4.35], 6)
    const minDistPx = Math.min(
      ...curved[0]!.positions.map((p) => {
        const pt = projectMercatorPx(p, 6)
        return Math.hypot(pt.x - budPx.x, pt.y - budPx.y)
      }),
    )
    // Straight chord passes ~6 px from BUD1 at z6; bending away pushes it well clear
    expect(minDistPx).toBeGreaterThan(15)
  })
})

describe('stackSites', () => {
  test('test_stackSites_sameCoordinates_groupTogether', () => {
    const ory = site('ORY', 48.8566, 2.3522)
    const dc1 = site('DC1', 48.8566, 2.3522)
    const ams = site('AMS', 52.3, 4.9)
    expect(stackSites([ory, dc1, ams], 4)).toEqual([[ory, dc1], [ams]])
  })

  test('test_stackSites_nearbyButDistinct_regroupWithZoom', () => {
    const ory = site('ORY', 48.8566, 2.3522)
    const cbv = site('CBV', 49.0, 2.6)
    expect(stackSites([ory, cbv], 2)).toEqual([[ory, cbv]])
    expect(stackSites([ory, cbv], 8)).toEqual([[ory], [cbv]])
  })
})
