import { describe, expect, test } from 'vitest'
import { buildLogicalGraph, buildMapAlarms, type CircuitGroup, type LogicalEdge, type LogicalGraph, type LogicalLayer, type LogicalNode } from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { graphInput } from '../lib/logicalView'
import { fanUnroutedPhysicalLines } from './physicalOverlap'
import { circuitLines, endLabelLines, logicalLines, nodeAnchors, resolveSelectedLinkKey, resolveSelectedLinkKeys, resolveSelectedLines, selectionStyle, toggleKey, trimmedLines, type ArcLine, type LatLng } from './arcLines'
import { FIXTURE_DEVICES, FIXTURE_TOPOLOGY, FIXTURE_CIRCUIT_GROUPS } from './backboneFixture'

// ─────────────────────────────────────────────────────────────────────────────
// Test fixtures
// ─────────────────────────────────────────────────────────────────────────────

const site = (name: string, latitude: number | null, longitude: number | null): Site =>
  ({ name, latitude, longitude } as Site)

const SITES: Site[] = [
  site('AMS1', 52.37, 4.89),
  site('FRA1', 50.11, 8.68),
  site('DC1', 48.86, 2.35),
  site('MEL1', -37.8136, 144.9631),
  site('MIA1', 25.7617, -80.1918),
  site('NULL_SITE', null, null),
]

const circuitGroup = (
  siteA: string,
  siteZ: string,
  circuits: { id: string; cid: string; commitRate: number | null }[],
): CircuitGroup => ({
  siteA,
  siteZ,
  count: circuits.length,
  circuitIds: circuits.map((c) => c.id),
  circuits: circuits.map((c) => ({
    id: c.id,
    cid: c.cid,
    provider: 'test-provider',
    siteA,
    siteZ,
    commitRate: c.commitRate,
    status: 'active',
    description: null,
  })),
  maxCommitRate: circuits.reduce((max, c) => Math.max(max, c.commitRate ?? 0), 0) || null,
})

// ─────────────────────────────────────────────────────────────────────────────
// circuitLines tests
// ─────────────────────────────────────────────────────────────────────────────

describe('circuitLines', () => {
  test('test_circuitLines_geocodedPair_oneArcKeyedBySitePairWith49Points', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = circuitLines(SITES, groups)
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1|FRA1')
    // greatCircleLatLngs with 48 segments produces 49 points
    expect(lines[0]!.positions).toHaveLength(49)
  })

  test('test_circuitLines_siteWithoutCoordinates_skipped', () => {
    const groups = [circuitGroup('AMS1', 'NULL_SITE', [{ id: '1', cid: 'C1', commitRate: null }])]
    const lines = circuitLines(SITES, groups)
    expect(lines).toHaveLength(0)
  })

  test('test_circuitLines_commitRateKbps_setsWeightAndOpacity', () => {
    // 400G = 400_000_000 kbps
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 400_000_000 }])]
    const lines = circuitLines(SITES, groups)
    expect(lines[0]!.weight).toBeGreaterThan(2) // 400G gets higher weight
    expect(lines[0]!.opacity).toBeCloseTo(0.9, 1) // 400G opacity
  })

  test('test_circuitLines_physical_onePiecePerHalfNotDashedNotStaleNoRows', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = circuitLines(SITES, groups)
    expect(lines[0]!.dashed).toBe(false)
    expect(lines[0]!.stale).toBe(false)
    expect(lines[0]!.rows).toEqual([])
    // paths has whole, a, and z (each as array of pieces)
    expect(lines[0]!.paths.whole).toHaveLength(1) // One piece (no antimeridian crossing)
    expect(lines[0]!.paths.a).toHaveLength(1)
    expect(lines[0]!.paths.z).toHaveLength(1)
  })

  test('test_circuitLines_antimeridianCrossing_staysOnePieceUnwrapped', () => {
    // MEL1 to MIA1 crosses the antimeridian but physical mode should NOT wrap
    const groups = [circuitGroup('MEL1', 'MIA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = circuitLines(SITES, groups)
    expect(lines).toHaveLength(1)
    // Physical mode: one piece (NOT split at antimeridian)
    expect(lines[0]!.paths.whole).toHaveLength(1)
    // Positions should include longitudes > 180 or < -180 (unwrapped great circle)
    const lngs = lines[0]!.positions.map(([, lng]) => lng)
    // At least some positions should be outside [-180, 180] range (unwrapped)
    const hasUnwrapped = lngs.some((lng) => lng > 180 || lng < -180)
    expect(hasUnwrapped).toBe(true)
  })

  // Real fiber path AMS1 → FRA1 (via a bend), as served by /api/circuit-routes.
  const ROUTE: LatLng[] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]

  test('test_circuitLines_routedCircuit_drawsRouteInsteadOfArc', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = circuitLines(SITES, groups, { C1: ROUTE })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1|FRA1#C1')
    expect(lines[0]!.positions).toEqual(ROUTE)
    expect(lines[0]!.cids).toEqual(['C1'])
    expect(lines[0]!.paths.whole).toEqual([ROUTE])
  })

  test('test_circuitLines_routeStoredZtoA_orientedFromSiteA', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    const lines = circuitLines(SITES, groups, { C1: [...ROUTE].reverse() })
    expect(lines[0]!.positions).toEqual(ROUTE)
  })

  test('test_circuitLines_mixedPair_routeLinePlusArcForTheRest', () => {
    const groups = [
      circuitGroup('AMS1', 'FRA1', [
        { id: '1', cid: 'C1', commitRate: 10_000_000 },
        { id: '2', cid: 'C2', commitRate: 100_000_000 },
      ]),
    ]
    const lines = circuitLines(SITES, groups, { C1: ROUTE })
    expect(lines.map((l) => l.key)).toEqual(['AMS1|FRA1#C1', 'AMS1|FRA1'])
    const arc = lines[1]!
    expect(arc.cids).toEqual(['C2'])
    expect(arc.positions).toHaveLength(49)
    expect(arc.title).toBe('AMS1 ↔ FRA1 — 1 circuit')
    // each line's width follows its own circuits, not the pair's max
    expect(lines[0]!.weight).toBeLessThan(arc.weight)
  })

  test('test_circuitLines_cidNamedLikeObjectBuiltin_staysArc', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'constructor', commitRate: null }])]
    expect(circuitLines(SITES, groups, {})).toEqual(circuitLines(SITES, groups))
  })

  test('test_circuitLines_routesForOtherCids_outputUnchanged', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    expect(circuitLines(SITES, groups, { OTHER: ROUTE })).toEqual(circuitLines(SITES, groups))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// logicalLines fixtures
// ─────────────────────────────────────────────────────────────────────────────

const mkNode = (id: string, site: string, sid: number | null = null, tier: LogicalNode['tier'] = 'remote'): LogicalNode => ({
  id,
  name: id,
  tier,
  siteName: site,
  device: tier === 'remote' ? { id: `dev-${id}`, name: id, siteName: site, roleName: 'router', roleColor: 'cccccc' } : null,
  sid,
})

const mkEdge = (
  a: string,
  b: string,
  layers: Partial<Record<LogicalLayer, { up: number; total: number; label: string }>>,
  members: { id: string; a: { deviceName: string; name: string } | null; b: { deviceName: string; name: string } | null }[] = [],
): LogicalEdge => ({
  id: `${a < b ? a : b}~${a < b ? b : a}`,
  a: a < b ? a : b,
  b: a < b ? b : a,
  layers,
  members,
})

// ─────────────────────────────────────────────────────────────────────────────
// nodeAnchors tests
// ─────────────────────────────────────────────────────────────────────────────

describe('selectionStyle', () => {
  const line = { key: 'A|B', weight: 3, opacity: 0.6 } as ArcLine

  test('test_selectionStyle_nothingSelected_lineKeepsOwnStyle', () => {
    expect(selectionStyle(line, null)).toEqual({ weight: 3, opacity: 0.6 })
  })

  test('test_selectionStyle_thisLineSelected_thickerAndOpaque', () => {
    expect(selectionStyle(line, new Set(['A|B']))).toEqual({ weight: 6, opacity: 1 })
  })

  test('test_selectionStyle_setOfTwo_emphasizesBothFadesRest', () => {
    const lineAB = { key: 'A~B', weight: 3, opacity: 0.6 } as ArcLine
    const lineCD = { key: 'C~D', weight: 4, opacity: 0.75 } as ArcLine
    const lineEF = { key: 'E~F', weight: 2, opacity: 0.9 } as ArcLine
    const sel = new Set(['A~B', 'C~D'])
    expect(selectionStyle(lineAB, sel)).toEqual({ weight: lineAB.weight + 3, opacity: 1 })
    expect(selectionStyle(lineCD, sel)).toEqual({ weight: lineCD.weight + 3, opacity: 1 })
    expect(selectionStyle(lineEF, sel)).toEqual({ weight: lineEF.weight, opacity: 0.15 })
  })

  test('test_selectionStyle_otherLineSelected_fadedSameWeight', () => {
    expect(selectionStyle(line, new Set(['X|Y']))).toEqual({ weight: 3, opacity: 0.15 })
  })
})

describe('nodeAnchors', () => {
  test('test_nodeAnchors_routersOfOneSite_allAtSiteCentre', () => {
    const graph: LogicalGraph = { nodes: [mkNode('AMS1-core-01', 'AMS1'), mkNode('AMS1-core-02', 'AMS1')], edges: [] }
    const anchors = nodeAnchors(graph, SITES)
    expect(anchors.get('AMS1-core-01')).toEqual([52.37, 4.89])
    expect(anchors.get('AMS1-core-02')).toEqual([52.37, 4.89])
  })

  test('test_nodeAnchors_siteNode_atSiteCentre', () => {
    const graph: LogicalGraph = { nodes: [mkNode('site:FRA1', 'FRA1', null, 'core')], edges: [] }
    expect(nodeAnchors(graph, SITES).get('site:FRA1')).toEqual([50.11, 8.68])
  })

  test('test_nodeAnchors_extNodeOrUngeocodedSite_noAnchor', () => {
    const graph: LogicalGraph = { nodes: [mkNode('ext:peer', 'AMS1'), mkNode('nowhere-core-01', 'NULL_SITE')], edges: [] }
    const anchors = nodeAnchors(graph, SITES)
    expect(anchors.has('ext:peer')).toBe(false)
    expect(anchors.has('nowhere-core-01')).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// logicalLines tests
// ─────────────────────────────────────────────────────────────────────────────

describe('logicalLines', () => {
  const tierOf = (nodes: LogicalNode[]) => new Map(nodes.map((n) => [n.id, n.tier]))

  test('test_logicalLines_routerEdge_endsAtBothSegmentAnchors', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1', 16001), mkNode('FRA1-core-01', 'FRA1', 16002)]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [
      { id: 'ARELION-AMS1-FRA1-025', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } },
    ])
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '101', cid: 'ARELION-AMS1-FRA1-025', commitRate: 100_000_000 }])]
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    const lines = logicalLines(graph, anchors, SITES, groups, new Set())
    expect(lines).toHaveLength(1)
    // Endpoints match anchors (using toBeCloseTo for floating point)
    expect(lines[0]!.positions[0]![0]).toBeCloseTo(52.37, 9)
    expect(lines[0]!.positions[0]![1]).toBeCloseTo(4.89, 9)
    expect(lines[0]!.positions.at(-1)![0]).toBeCloseTo(50.11, 9)
    expect(lines[0]!.positions.at(-1)![1]).toBeCloseTo(8.68, 9)
  })

  test('test_logicalLines_routerEdge_widthFromCidCommitRateNotCircuitIds', () => {
    // Edge member uses cid, circuit group id differs
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [
      { id: 'PROVIDER-AMS1-FRA1-001', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } },
    ])
    const graph: LogicalGraph = { nodes, edges: [edge] }
    // CircuitGroup.circuitIds holds numeric id '999', but cid is 'PROVIDER-AMS1-FRA1-001'
    const groups: CircuitGroup[] = [{
      siteA: 'AMS1',
      siteZ: 'FRA1',
      count: 1,
      circuitIds: ['999'], // Numeric NetBox id
      circuits: [{ id: '999', cid: 'PROVIDER-AMS1-FRA1-001', provider: 'test', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 400_000_000, status: 'active', description: null }],
      maxCommitRate: 400_000_000,
    }]
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    const lines = logicalLines(graph, anchors, SITES, groups, new Set())
    // Width should be set by the 400G commit rate
    expect(lines[0]!.weight).toBeGreaterThan(2)
    expect(lines[0]!.opacity).toBeCloseTo(0.9, 1)
  })

  test('test_logicalLines_routerEdge_siteNamesAndCidsForDirLive', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [
      { id: 'CID-001', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } },
    ])
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'CID-001', commitRate: 100_000_000 }])]
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    const lines = logicalLines(graph, anchors, SITES, groups, new Set())
    expect(lines[0]!.siteA).toBe('AMS1')
    expect(lines[0]!.siteZ).toBe('FRA1')
    expect(lines[0]!.cids).toContain('CID-001')
  })

  test('test_logicalLines_isisAdjacencyDown_dashed', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
      physical: { up: 1, total: 1, label: '' },
      isis: { up: 0, total: 1, label: 'L2 DOWN' },
    })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    const lines = logicalLines(graph, anchors, SITES, [], new Set())
    expect(lines[0]!.dashed).toBe(true)
  })

  test('test_logicalLines_downLayerHidden_notDashed', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
      physical: { up: 1, total: 1, label: '' },
      isis: { up: 0, total: 1, label: 'L2 DOWN' },
    })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    // ISIS is hidden
    const lines = logicalLines(graph, anchors, SITES, [], new Set(['isis']))
    expect(lines[0]!.dashed).toBe(false)
  })

  test('test_logicalLines_staleAdjacencyLabel_dashedWithStaleRowNotGrey', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
      physical: { up: 1, total: 1, label: '' },
      isis: { up: 1, total: 2, label: 'L2 stale' },
    })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    const lines = logicalLines(graph, anchors, SITES, [], new Set())
    // stale label means dashed (up < total)
    expect(lines[0]!.dashed).toBe(true)
    // The row should include 'stale' (tooltip shows it)
    expect(lines[0]!.rows.join(' ')).toContain('stale')
    // But stale flag should NOT be set (no grey override) - plan default
    expect(lines[0]!.stale).toBe(false)
  })

  test('test_logicalLines_allLayersHidden_edgeOmittedAndNoSiteArc', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    // All layers hidden
    const lines = logicalLines(graph, anchors, SITES, groups, new Set<LogicalLayer | 'end'>(['physical', 'isis', 'sr', 'ospf']))
    expect(lines).toHaveLength(0)
  })

  test('test_logicalLines_tooltipRows_visibleLayersUpTotalAndLabel', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
      physical: { up: 1, total: 1, label: '' },
      isis: { up: 2, total: 2, label: 'L2 UP' },
      sr: { up: 1, total: 1, label: 'adj-SID 24001/24002' },
    })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    const lines = logicalLines(graph, anchors, SITES, [], new Set())
    expect(lines[0]!.rows).toContain('Physical 1/1')
    expect(lines[0]!.rows).toContain('IS-IS 2/2 · L2 UP')
    expect(lines[0]!.rows).toContain('SR 1/1 · adj-SID 24001/24002')
  })

  test('test_logicalLines_rowsHiddenWhenLayerHidden', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
      physical: { up: 1, total: 1, label: '' },
      isis: { up: 2, total: 2, label: 'L2 UP' },
      sr: { up: 1, total: 1, label: 'adj-SID 24001/24002' },
    })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    // Hide IS-IS
    const lines = logicalLines(graph, anchors, SITES, [], new Set(['isis']))
    expect(lines[0]!.rows).toContain('Physical 1/1')
    expect(lines[0]!.rows.some(r => r.includes('IS-IS'))).toBe(false)
    expect(lines[0]!.rows).toContain('SR 1/1 · adj-SID 24001/24002')
  })

  test('test_logicalLines_emptyGraph_everyGroupAsSiteArcWithCids', () => {
    const graph: LogicalGraph = { nodes: [], edges: [] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const anchors = new Map<string, LatLng>()
    const lines = logicalLines(graph, anchors, SITES, groups, new Set())
    // Falls back to site-centre arcs
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1|FRA1') // site-pair key
    expect(lines[0]!.cids).toContain('C1')
  })

  test('test_logicalLines_endpointWithoutNode_cidFallsBackToSiteArc', () => {
    // Edge references AMS1-core-99 which doesn't exist in the anchor map
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-99', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [
      { id: 'C1', a: { deviceName: 'AMS1-core-99', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } },
    ])
    const graph: LogicalGraph = { nodes: [...nodes, mkNode('AMS1-core-99', 'AMS1')], edges: [edge] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
      // AMS1-core-99 missing from anchors
    ])
    const lines = logicalLines(graph, anchors, SITES, groups, new Set())
    // Should fall back to site arc since anchor is missing
    expect(lines.some((l) => l.key === 'AMS1|FRA1')).toBe(true)
  })

  test('test_logicalLines_routerToSiteNode_endsAtPeerSiteCentre', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), { id: 'site:MIA1', name: 'MIA1', tier: 'remote' as const, siteName: 'MIA1', device: null, sid: null }]
    const edge = mkEdge('AMS1-core-01', 'site:MIA1', { physical: { up: 1, total: 1, label: '' } }, [
      { id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: null },
    ])
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['site:MIA1', [25.7617, -80.1918]],
    ])
    const lines = logicalLines(graph, anchors, SITES, [], new Set())
    expect(lines).toHaveLength(1)
    // Ends at site:MIA1 centre
    const lastPos = lines[0]!.positions.at(-1)!
    expect(lastPos[0]).toBeCloseTo(25.7617, 4)
    expect(lastPos[1]).toBeCloseTo(-80.1918, 4)
  })

  test('test_logicalLines_physicalHidden_noFallbackSiteArcs', () => {
    const graph: LogicalGraph = { nodes: [], edges: [] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const anchors = new Map<string, LatLng>()
    // Physical hidden: no fallback site arcs
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(['physical']))
    expect(lines).toHaveLength(0)
  })

  test('test_logicalLines_physicalHidden_routerArcHasNoCidsNoCircuitRows', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
      physical: { up: 1, total: 1, label: '' },
      isis: { up: 2, total: 2, label: 'L2 UP' },
    }, [
      { id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } },
    ])
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 400_000_000 }])]
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    // Physical hidden: router arc keeps drawing but has no cids or circuit rows
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(['physical']))
    expect(lines).toHaveLength(1)
    expect(lines[0]!.cids).toEqual([])
    expect(lines[0]!.circuits).toEqual([])
    // No Physical row in tooltip
    expect(lines[0]!.rows.some((r) => r.startsWith('Physical'))).toBe(false)
    // Weight is arcWeight(null) - minimum
    expect(lines[0]!.weight).toBe(2)
  })

  test('test_logicalLines_mel1Mia1_splitIntoTwoPiecesTouchingAnchors', () => {
    const nodes = [mkNode('MEL1-core-01', 'MEL1'), mkNode('MIA1-core-01', 'MIA1')]
    const edge = mkEdge('MEL1-core-01', 'MIA1-core-01', { physical: { up: 1, total: 1, label: '' } })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['MEL1-core-01', [-37.8136, 144.9631]],
      ['MIA1-core-01', [25.7617, -80.1918]],
    ])
    const lines = logicalLines(graph, anchors, SITES, [], new Set())
    expect(lines).toHaveLength(1)
    // Should be split (2 pieces in paths.whole)
    expect(lines[0]!.paths.whole.length).toBeGreaterThan(1)
    // First piece starts at MEL1 anchor
    expect(lines[0]!.paths.whole[0]![0]![0]).toBeCloseTo(-37.8136, 6)
    expect(lines[0]!.paths.whole[0]![0]![1]).toBeCloseTo(144.9631, 6)
    // Last piece ends at MIA1 anchor
    const lastPiece = lines[0]!.paths.whole.at(-1)!
    expect(lastPiece.at(-1)![0]).toBeCloseTo(25.7617, 6)
    expect(lastPiece.at(-1)![1]).toBeCloseTo(-80.1918, 6)
  })

  test('test_logicalLines_sameSiteEdge_skipped', () => {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('AMS1-core-02', 'AMS1')]
    const edge = mkEdge('AMS1-core-01', 'AMS1-core-02', { physical: { up: 1, total: 1, label: '' } })
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['AMS1-core-02', [52.37, 4.89]],
    ])
    const lines = logicalLines(graph, anchors, SITES, [], new Set())
    expect(lines).toHaveLength(0)
  })

  test('test_logicalLines_parallelCircuitsOnDifferentRouters_oneLinePerRouterPairNoSiteArc', () => {
    // Two router pairs on the same site pair
    const nodes = [
      mkNode('AMS1-core-01', 'AMS1'),
      mkNode('AMS1-core-02', 'AMS1'),
      mkNode('FRA1-core-01', 'FRA1'),
      mkNode('FRA1-core-02', 'FRA1'),
    ]
    const edge1 = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [
      { id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } },
    ])
    const edge2 = mkEdge('AMS1-core-02', 'FRA1-core-02', { physical: { up: 1, total: 1, label: '' } }, [
      { id: 'C2', a: { deviceName: 'AMS1-core-02', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-02', name: 'et-0/0/0' } },
    ])
    const graph: LogicalGraph = { nodes, edges: [edge1, edge2] }
    const groups = [
      circuitGroup('AMS1', 'FRA1', [
        { id: '1', cid: 'C1', commitRate: 100_000_000 },
        { id: '2', cid: 'C2', commitRate: 100_000_000 },
      ]),
    ]
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['AMS1-core-02', [52.38, 4.90]],
      ['FRA1-core-01', [50.11, 8.68]],
      ['FRA1-core-02', [50.12, 8.69]],
    ])
    const lines = logicalLines(graph, anchors, SITES, groups, new Set())
    // 2 router arcs
    expect(lines).toHaveLength(2)
    // Keys are router-pair ids (contain ~)
    expect(lines.every((l) => l.key.includes('~'))).toBe(true)
    // Distinct keys
    expect(new Set(lines.map((l) => l.key)).size).toBe(2)
    // No site-pair arc
    expect(lines.some((l) => l.key === 'AMS1|FRA1')).toBe(false)
  })

  test('test_logicalLines_igpOnlyMember_noCircuitRowsAndMinimumWidth', () => {
    // Edge with only an igp: member (no physical cable)
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
      isis: { up: 2, total: 2, label: 'L2 UP' },
    }, [
      { id: 'igp:AMS1-core-01:et-0/0/9.0', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/9.0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/9.0' } },
    ])
    const graph: LogicalGraph = { nodes, edges: [edge] }
    const groups: CircuitGroup[] = []
    const anchors = new Map<string, LatLng>([
      ['AMS1-core-01', [52.37, 4.89]],
      ['FRA1-core-01', [50.11, 8.68]],
    ])
    const lines = logicalLines(graph, anchors, SITES, groups, new Set())
    expect(lines).toHaveLength(1)
    // igp: member is not a circuit
    expect(lines[0]!.circuits).toEqual([])
    expect(lines[0]!.cids).toEqual([])
    // Minimum weight (arcWeight(null))
    expect(lines[0]!.weight).toBe(2)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Real pipeline test
// ─────────────────────────────────────────────────────────────────────────────

describe('real pipeline', () => {
  test('test_realPipeline_graphInputAndBuildLogicalGraph_feedsLogicalLines', () => {
    // Run the real pipeline: graphInput('map') + buildLogicalGraph
    // Use fixture data with id != cid
    const fixtureInput = graphInput('map', null, [], FIXTURE_CIRCUIT_GROUPS, FIXTURE_TOPOLOGY)
    const graph = buildLogicalGraph(
      {
        devices: FIXTURE_DEVICES,
        links: [],
        circuits: fixtureInput.circuits,
        circuitSites: fixtureInput.circuitSites,
        lldp: {},
        topology: FIXTURE_TOPOLOGY,
      },
      null, // backbone mode
    )

    // Graph should have 4 nodes (2 routers at AMS1, 2 at FRA1)
    expect(graph.nodes).toHaveLength(4)
    // Graph should have 2 edges (one per router pair)
    expect(graph.edges).toHaveLength(2)

    // Build anchors
    const fixturesSites: Site[] = [
      { name: 'AMS1', latitude: 52.37, longitude: 4.89 } as Site,
      { name: 'FRA1', latitude: 50.11, longitude: 8.68 } as Site,
    ]
    const anchors = nodeAnchors(graph, fixturesSites)

    // Feed into logicalLines
    const lines = logicalLines(graph, anchors, fixturesSites, FIXTURE_CIRCUIT_GROUPS, new Set())

    // Should get 2 router arcs
    expect(lines).toHaveLength(2)

    // Each line should have router-pair key (containing ~)
    expect(lines.every((l) => l.key.includes('~'))).toBe(true)

    // Lines should have correct cids (not numeric ids)
    const allCids = lines.flatMap((l) => l.cids)
    expect(allCids).toContain('ARELION-AMS1-FRA1-025')
    expect(allCids).toContain('COGENT-AMS1-FRA1-017')
    // Should NOT contain numeric ids
    expect(allCids).not.toContain('101')
    expect(allCids).not.toContain('102')

    // Each line names the router port on both ends, oriented siteA → siteZ
    expect(lines.flatMap((l) => l.ends)).toEqual(
      expect.arrayContaining([
        { id: 'ARELION-AMS1-FRA1-025', a: 'AMS1-core-01 et-0/0/0', z: 'FRA1-core-01 et-0/0/0' },
        { id: 'COGENT-AMS1-FRA1-017', a: 'AMS1-core-02 et-0/0/1', z: 'FRA1-core-02 et-0/0/1' },
      ]),
    )

    // Lines should have tooltip rows with layer info
    for (const line of lines) {
      expect(line.rows.some((r) => r.includes('Physical'))).toBe(true)
      expect(line.rows.some((r) => r.includes('IS-IS'))).toBe(true)
      expect(line.rows.some((r) => r.includes('SR'))).toBe(true)
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// logicalLines + fiber routes (the one merged world map)
// ─────────────────────────────────────────────────────────────────────────────

describe('logicalLines with fiber routes', () => {
  const AF_ROUTE: LatLng[] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]
  const anchors = new Map<string, LatLng>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const port = (deviceName: string, name = 'et-0/0/0') => ({ deviceName, name })
  const member = (id: string) => ({ id, a: port('AMS1-core-01'), b: port('FRA1-core-01') })
  const isisUp = { physical: { up: 1, total: 1, label: '' }, isis: { up: 1, total: 1, label: 'L2 UP' } }
  // logical lines go through wrapLng, which adds float noise (4.89 → 4.889999999999986)
  const expectPath = (actual: LatLng[], expected: LatLng[]) => {
    expect(actual).toHaveLength(expected.length)
    actual.forEach(([lat, lng], i) => {
      expect(lat).toBeCloseTo(expected[i]![0], 9)
      expect(lng).toBeCloseTo(expected[i]![1], 9)
    })
  }

  test('test_logicalLines_routedEdgeMember_followsRouteKeyedByEdgeAndCid', () => {
    const graph: LogicalGraph = { nodes, edges: [mkEdge('AMS1-core-01', 'FRA1-core-01', isisUp, [member('C1')])] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(), { C1: AF_ROUTE })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1-core-01~FRA1-core-01#C1')
    expectPath(lines[0]!.positions, AF_ROUTE)
    expect(lines[0]!.cids).toEqual(['C1'])
    expect(lines[0]!.rows).toEqual(['Physical 1/1', 'IS-IS 1/1 · L2 UP'])
  })

  test('test_logicalLines_routeStoredZtoA_orientedFromEdgeSideA', () => {
    // edge.a is the smaller id: 'a-fra' sits at FRA1, so the line starts there
    const graph: LogicalGraph = {
      nodes: [mkNode('a-fra', 'FRA1'), mkNode('b-ams', 'AMS1')],
      edges: [mkEdge('a-fra', 'b-ams', isisUp, [{ id: 'C1', a: port('b-ams'), b: port('a-fra') }])],
    }
    const at = new Map<string, LatLng>([['a-fra', [50.11, 8.68]], ['b-ams', [52.37, 4.89]]])
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    const lines = logicalLines(graph, at, SITES, groups, new Set(), { C1: AF_ROUTE })
    expect(lines[0]!.siteA).toBe('FRA1')
    expectPath(lines[0]!.positions, [...AF_ROUTE].reverse())
  })

  test('test_logicalLines_edgeWithRoutedAndUnroutedMembers_routeLinePlusArc', () => {
    const graph: LogicalGraph = { nodes, edges: [mkEdge('AMS1-core-01', 'FRA1-core-01', isisUp, [member('C1'), member('C2')])] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }, { id: '2', cid: 'C2', commitRate: null }])]
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(), { C1: AF_ROUTE })
    expect(lines.map((l) => l.key)).toEqual(['AMS1-core-01~FRA1-core-01#C1', 'AMS1-core-01~FRA1-core-01'])
    expect(lines[0]!.cids).toEqual(['C1'])
    expect(lines[1]!.cids).toEqual(['C2'])
    expect(lines[1]!.positions).toHaveLength(49)
  })

  test('test_logicalLines_routedOrphanCircuit_followsRoute', () => {
    const graph: LogicalGraph = { nodes: [], edges: [] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    const lines = logicalLines(graph, new Map(), SITES, groups, new Set(), { C1: AF_ROUTE })
    expect(lines.map((l) => l.key)).toEqual(['AMS1|FRA1#C1'])
    expect(lines[0]!.positions).toEqual(AF_ROUTE)
  })

  test('test_logicalLines_routedFlag_trueOnKmzLinesAndFalsyOnGreatCircle', () => {
    const graph: LogicalGraph = { nodes, edges: [mkEdge('AMS1-core-01', 'FRA1-core-01', isisUp, [member('C1'), member('C2')])] }
    const groups = [
      circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }, { id: '2', cid: 'C2', commitRate: null }]),
      circuitGroup('AMS1', 'DC1', [{ id: '3', cid: 'C3', commitRate: null }, { id: '4', cid: 'C4', commitRate: null }]),
    ]
    const AP_ROUTE: LatLng[] = [[52.37, 4.89], [50.5, 3.5], [48.86, 2.35]]
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(), { C1: AF_ROUTE, C3: AP_ROUTE })
    const byKey = new Map(lines.map((l) => [l.key, l]))
    expect(byKey.get('AMS1-core-01~FRA1-core-01#C1')!.routed).toBe(true)
    expect(byKey.get('AMS1-core-01~FRA1-core-01')!.routed).toBeFalsy()
    expect(byKey.get('AMS1|DC1#C3')!.routed).toBe(true)
    expect(byKey.get('AMS1|DC1')!.routed).toBeFalsy()
  })

  test('test_logicalLines_noGraph_equalsCircuitLinesWithRoutes', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }, { id: '2', cid: 'C2', commitRate: null }])]
    const routes = { C1: AF_ROUTE }
    expect(logicalLines(null, new Map(), SITES, groups, new Set(), routes)).toEqual(circuitLines(SITES, groups, routes))
  })

  test('test_logicalLines_physicalVisible_everyActiveCircuitDrawnExactlyOnce', () => {
    // routed + unrouted circuit on one router edge, a cable-less orphan on the same pair, a routed orphan elsewhere
    const graph: LogicalGraph = { nodes, edges: [mkEdge('AMS1-core-01', 'FRA1-core-01', isisUp, [member('C1'), member('C2')])] }
    const groups = [
      circuitGroup('AMS1', 'FRA1', [
        { id: '1', cid: 'C1', commitRate: null },
        { id: '2', cid: 'C2', commitRate: null },
        { id: '3', cid: 'C3', commitRate: null },
      ]),
      circuitGroup('DC1', 'FRA1', [{ id: '4', cid: 'C4', commitRate: null }]),
    ]
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(), { C1: AF_ROUTE, C4: [[48.86, 2.35], [50.11, 8.68]] })
    expect(lines.flatMap((l) => l.circuits.map((c) => c.cid)).sort()).toEqual(['C1', 'C2', 'C3', 'C4'])
  })

  test('test_logicalLines_useRoutesFalse_ignoresKmzRoutesAndEmitsOneEdgeLineWithEdgeNodes', () => {
    const graph: LogicalGraph = {
      nodes: [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')],
      edges: [mkEdge('AMS1-core-01', 'FRA1-core-01', isisUp, [member('C1'), member('C2')])],
    }
    const groups = [circuitGroup('AMS1', 'FRA1', [
      { id: '1', cid: 'C1', commitRate: 100_000_000 },
      { id: '2', cid: 'C2', commitRate: 100_000_000 },
    ])]
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(), { C1: AF_ROUTE }, { useRoutes: false })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1-core-01~FRA1-core-01')
    expect(lines[0]!.edgeNodes).toEqual(['AMS1-core-01', 'FRA1-core-01'])
    expect(lines[0]!.cids).toEqual(['C1', 'C2'])
    expect(lines[0]!.positions).toHaveLength(49)
  })

  test('test_logicalLines_useRoutesFalse_orphanCircuitsIgnoreKmzRoutes', () => {
    const graph: LogicalGraph = { nodes: [], edges: [] }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = logicalLines(graph, new Map(), SITES, groups, new Set(), { C1: AF_ROUTE }, { useRoutes: false })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1|FRA1')
    expect(lines[0]!.edgeNodes).toBeUndefined()
    expect(lines[0]!.positions).toHaveLength(49)
  })

  test('test_logicalLines_useRoutesFalseWithNullGraph_ignoresKmzRoutes', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = logicalLines(null, new Map(), SITES, groups, new Set(), { C1: AF_ROUTE }, { useRoutes: false })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1|FRA1')
    expect(lines[0]!.positions).toHaveLength(49)
  })

  test('test_logicalLines_defaultOptions_identicalToPhysicalRoutes', () => {
    const graph: LogicalGraph = {
      nodes: [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')],
      edges: [mkEdge('AMS1-core-01', 'FRA1-core-01', isisUp, [member('C1')])],
    }
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = logicalLines(graph, anchors, SITES, groups, new Set(), { C1: AF_ROUTE })
    expect(lines[0]!.key).toBe('AMS1-core-01~FRA1-core-01#C1')
    expect(lines[0]!.edgeNodes).toEqual(['AMS1-core-01', 'FRA1-core-01'])
  })
})

describe('resolveSelectedLinkKey', () => {
  test('test_resolveSelectedLinkKey_mapsRoutedKeyToLogicalEdgeAndBack', () => {
    const logical = [{ key: 'AMS1-core-01~FRA1-core-01', cids: ['C1', 'C2'] } as ArcLine]
    const physical = [
      { key: 'AMS1-core-01~FRA1-core-01#C1', cids: ['C1'] } as ArcLine,
      { key: 'AMS1-core-01~FRA1-core-01#C2', cids: ['C2'] } as ArcLine,
    ]
    expect(resolveSelectedLinkKey(logical, 'AMS1-core-01~FRA1-core-01#C1')).toBe('AMS1-core-01~FRA1-core-01')
    expect(resolveSelectedLinkKey(physical, 'AMS1-core-01~FRA1-core-01')).toBe('AMS1-core-01~FRA1-core-01#C1')
    expect(resolveSelectedLinkKey(physical, 'AMS1-core-01~FRA1-core-01#C2')).toBe('AMS1-core-01~FRA1-core-01#C2')
    expect(resolveSelectedLinkKey(logical, 'NOPE')).toBeNull()
    expect(resolveSelectedLinkKey(logical, null)).toBeNull()
  })
})

describe('logicalLines ends (router + interface on both sides)', () => {
  const anchors = new Map<string, LatLng>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
    ['site:MIA1', [25.7617, -80.1918]],
  ])
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const up = { physical: { up: 1, total: 1, label: '' } }

  test('test_logicalLines_edgeEnds_orientedSiteAtoZ', () => {
    // member stored FRA1 → AMS1, line runs AMS1 → FRA1
    const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', up, [
      { id: 'C1', a: { deviceName: 'FRA1-core-01', name: 'et-0/0/5' }, b: { deviceName: 'AMS1-core-01', name: 'et-0/0/3' } },
    ])
    const lines = logicalLines({ nodes, edges: [edge] }, anchors, SITES, [], new Set())
    expect(lines[0]!.ends).toEqual([{ id: 'C1', a: 'AMS1-core-01 et-0/0/3', z: 'FRA1-core-01 et-0/0/5' }])
  })

  test('test_logicalLines_circuitFarEndUnknown_zNull', () => {
    const siteNode: LogicalNode = { id: 'site:MIA1', name: 'MIA1', tier: 'remote', siteName: 'MIA1', device: null, sid: null }
    const edge = mkEdge('AMS1-core-01', 'site:MIA1', up, [{ id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: null }])
    const lines = logicalLines({ nodes: [...nodes, siteNode], edges: [edge] }, anchors, SITES, [], new Set())
    expect(lines[0]!.ends).toEqual([{ id: 'C1', a: 'AMS1-core-01 et-0/0/0', z: null }])
  })

  test('test_logicalLines_orphanOnRouterWithUnknownSite_noEnd', () => {
    // a router missing from the device index: the graph names the `site:` peer by
    // guessing (siteA when the router's site is unknown), so the side can't be told: no end
    const siteNode: LogicalNode = { id: 'site:AMS1', name: 'AMS1', tier: 'remote', siteName: 'AMS1', device: null, sid: null }
    const edge = mkEdge('rt-x', 'site:AMS1', up, [{ id: 'C1', a: { deviceName: 'rt-x', name: 'Gi0/0/0/8' }, b: null }])
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    const lines = logicalLines({ nodes: [siteNode], edges: [edge] }, anchors, SITES, groups, new Set())
    expect(lines.map((l) => l.key)).toEqual(['AMS1|FRA1'])
    expect(lines[0]!.ends).toEqual([])
  })

  test('test_logicalLines_orphanWithKnownRouter_endOriented', () => {
    // unanchored far router, but the near one is known: still oriented (Z side here)
    const edge = mkEdge('FRA1-core-01', 'rt-y', up, [
      { id: 'C1', a: { deviceName: 'FRA1-core-01', name: 'et-0/0/1' }, b: { deviceName: 'rt-y', name: 'Gi0/0/0/1' } },
    ])
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    const lines = logicalLines({ nodes, edges: [edge] }, anchors, SITES, groups, new Set())
    expect(lines[0]!.ends).toEqual([{ id: 'C1', a: 'rt-y Gi0/0/0/1', z: 'FRA1-core-01 et-0/0/1' }])
  })

  test('test_logicalLines_cablelessOrphan_noEnds', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    expect(logicalLines({ nodes, edges: [] }, anchors, SITES, groups, new Set())[0]!.ends).toEqual([])
  })

  test('test_circuitLines_physicalLine_noEnds', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    expect(circuitLines(SITES, groups)[0]!.ends).toEqual([])
  })
})

describe('endLabelLines', () => {
  test('test_endLabelLines_uniqueKnownPortsPerSide', () => {
    const line = {
      ends: [
        { id: 'C1', a: 'r1 et-0/0/1', z: null },
        { id: 'C2', a: 'r1 et-0/0/1', z: 'r2 et-0/0/2' },
      ],
    } as ArcLine
    expect(endLabelLines(line)).toEqual({ a: ['r1 et-0/0/1'], z: ['r2 et-0/0/2'] })
  })
})

describe('logicalLines IS-IS metric', () => {
  const anchors = new Map<string, LatLng>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const isisEdge = (isisMetric?: LogicalEdge['isisMetric']): LogicalEdge => ({
    ...mkEdge('AMS1-core-01', 'FRA1-core-01', { isis: { up: 1, total: 1, label: 'L2 UP' } }),
    ...(isisMetric && { isisMetric }),
  })

  test('test_logicalLines_asymmetricMetric_rowShowsEachDirection', () => {
    const [line] = logicalLines({ nodes, edges: [isisEdge({ a: 1, b: 10 })] }, anchors, SITES, [], new Set())
    expect(line!.rows).toEqual(['IS-IS 1/1 · L2 UP · metric → 1 · ← 10'])
    expect(line!.metric).toEqual({ a: 1, z: 10 })
  })

  test('test_logicalLines_symmetricMetric_oneValue', () => {
    const [line] = logicalLines({ nodes, edges: [isisEdge({ a: 10, b: 10 })] }, anchors, SITES, [], new Set())
    expect(line!.rows).toEqual(['IS-IS 1/1 · L2 UP · metric 10'])
  })

  test('test_logicalLines_oneDirectionUnknown_questionMark', () => {
    const [line] = logicalLines({ nodes, edges: [isisEdge({ a: 10, b: null })] }, anchors, SITES, [], new Set())
    expect(line!.rows).toEqual(['IS-IS 1/1 · L2 UP · metric → 10 · ← ?'])
  })

  test('test_logicalLines_isisHidden_noMetric', () => {
    const edge = { ...isisEdge({ a: 1, b: 10 }), layers: { physical: { up: 1, total: 1, label: '' }, isis: { up: 1, total: 1, label: 'L2 UP' } } }
    const [line] = logicalLines({ nodes, edges: [edge] }, anchors, SITES, [], new Set(['isis']))
    expect(line!.metric).toBeNull()
    expect(line!.rows.join()).not.toContain('metric')
  })

  test('test_logicalLines_noLsdb_noMetric', () => {
    const [line] = logicalLines({ nodes, edges: [isisEdge()] }, anchors, SITES, [], new Set())
    expect(line!.metric).toBeNull()
    expect(line!.rows).toEqual(['IS-IS 1/1 · L2 UP'])
  })

  test('test_circuitLines_siteArc_noMetric', () => {
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: null }])]
    expect(circuitLines(SITES, groups)[0]!.metric).toBeNull()
  })

  test('test_logicalLines_propagatesIsisDiagnosticsAndSrLabel', () => {
    const edge: LogicalEdge = {
      ...mkEdge('AMS1-core-01', 'FRA1-core-01', {
        physical: { up: 1, total: 1, label: '' },
        isis: { up: 1, total: 1, label: 'L2 UP' },
        sr: { up: 1, total: 1, label: 'adj-SID 16/24' },
      }),
      isisMetric: { a: 1, b: 10 },
      isisUpSince: '2026-08-19T22:06:06Z',
      isisOneWay: true,
      lldpUnconfirmed: true,
    }
    const [line] = logicalLines({ nodes, edges: [edge] }, anchors, SITES, [], new Set())
    expect(line!.isisAsymmetric).toBe(true)
    expect(line!.isisUpSince).toBe('2026-08-19T22:06:06Z')
    expect(line!.isisOneWay).toBe(true)
    expect(line!.lldpUnconfirmed).toBe(true)
    expect(line!.srLabel).toBe('adj-SID 16/24')
  })

  test('test_logicalLines_blfToCoreAsymmetricMetric_keepsMetricAndSuppressesAsymmetricAlarm', () => {
    const blfNode: LogicalNode = {
      id: 'bl411',
      name: 'bl411',
      tier: 'core',
      siteName: 'DC1',
      device: { id: '1', name: 'bl411', siteName: 'DC1', roleName: 'switch_border_leaf', roleColor: '#000' },
      sid: 901011,
    }
    const coreNode: LogicalNode = {
      id: 'ory-core-1',
      name: 'ory-core-1',
      tier: 'core',
      siteName: 'FRA1',
      device: { id: '2', name: 'ory-core-1', siteName: 'FRA1', roleName: 'router_core', roleColor: '#000' },
      sid: 900128,
    }
    const blfAnchors = new Map<string, LatLng>([
      ['bl411', [48.86, 2.35]],
      ['ory-core-1', [50.11, 8.68]],
    ])
    const edge: LogicalEdge = {
      ...mkEdge('bl411', 'ory-core-1', {
        physical: { up: 1, total: 1, label: '' },
        isis: { up: 2, total: 2, label: 'L2 UP' },
      }),
      isisMetric: { a: 10, b: 1 },
    }
    const lines = logicalLines({ nodes: [blfNode, coreNode], edges: [edge] }, blfAnchors, SITES, [], new Set())
    expect(lines).toHaveLength(1)
    // Live directional metrics remain visible, but expected blf<->core asymmetry does not alarm
    expect(lines[0]!.metric).toEqual({ a: 10, z: 1 })
    expect(lines[0]!.rows).toContain('IS-IS 2/2 · L2 UP · metric → 10 · ← 1')
    expect(lines[0]!.isisAsymmetric).toBeUndefined()
    expect(buildMapAlarms({ lines, circuitLive: undefined, bgpStubs: [], sites: SITES })).toEqual([])

    // Genuine IGP fault (one-way / down) on blf<->core MUST still alarm
    const oneWayLines = logicalLines(
      { nodes: [blfNode, coreNode], edges: [{ ...edge, isisOneWay: true }] },
      blfAnchors,
      SITES,
      [],
      new Set(),
    )
    expect(oneWayLines[0]!.isisOneWay).toBe(true)
    expect(oneWayLines[0]!.igpDown).toBe(true)
    const faultAlarms = buildMapAlarms({ lines: oneWayLines, circuitLive: undefined, bgpStubs: [], sites: SITES })
    expect(faultAlarms).toHaveLength(1)
    expect(faultAlarms[0]!.kind).toBe('down')
  })

  test('test_logicalLines_coreToCoreAsymmetricMetric_stillRaisesAlarm', () => {
    const coreA: LogicalNode = {
      id: 'ams-core-1',
      name: 'ams-core-1',
      tier: 'core',
      siteName: 'AMS1',
      device: { id: '1', name: 'ams-core-1', siteName: 'AMS1', roleName: 'router_core', roleColor: '#000' },
      sid: 900188,
    }
    const coreB: LogicalNode = {
      id: 'bud-core-2',
      name: 'bud-core-2',
      tier: 'core',
      siteName: 'FRA1',
      device: { id: '2', name: 'bud-core-2', siteName: 'FRA1', roleName: 'router_core', roleColor: '#000' },
      sid: 900139,
    }
    const coreAnchors = new Map<string, LatLng>([
      ['ams-core-1', [52.37, 4.89]],
      ['bud-core-2', [50.11, 8.68]],
    ])
    const edge: LogicalEdge = {
      ...mkEdge('ams-core-1', 'bud-core-2', { isis: { up: 2, total: 2, label: 'L2 UP' } }),
      isisMetric: { a: 5, b: 1000 },
    }
    const lines = logicalLines({ nodes: [coreA, coreB], edges: [edge] }, coreAnchors, SITES, [], new Set())
    expect(lines[0]!.isisAsymmetric).toBe(true)
    const alarms = buildMapAlarms({ lines, circuitLive: undefined, bgpStubs: [], sites: SITES })
    expect(alarms).toHaveLength(1)
    expect(alarms[0]!.kind).toBe('igp')
    expect(alarms[0]!.reasons).toContain('Asymmetric IS-IS metric (→ 5 · ← 1000)')
  })
})

describe('logicalLines unbacked observed-only (LLDP) edges', () => {
  const AF_ROUTE: LatLng[] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]
  const AF_ROUTE_2: LatLng[] = [[52.37, 4.89], [51.0, 7.2], [50.11, 8.68]]
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const anchors = new Map<string, LatLng>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const lldpMember = (dev: string, iface: string, remote: string, remoteIface: string) => ({
    id: `lldp:${dev}:${iface}`,
    a: { deviceName: dev, name: iface },
    b: { deviceName: remote, name: remoteIface },
  })

  test('test_logicalLines_lldpOnlyPhysicalEdgeWithoutCircuitOrRouting_omitted', () => {
    const edge = mkEdge(
      'AMS1-core-01',
      'FRA1-core-01',
      { physical: { up: 1, total: 1, label: '' } },
      [lldpMember('AMS1-core-01', 'et-0/0/4', 'FRA1-core-01', 'et-0/0/4')],
    )
    const lines = logicalLines({ nodes, edges: [edge] }, anchors, SITES, [], new Set())
    expect(lines).toEqual([])
  })

  test('test_logicalLines_lldpOnlyEdgeWithLiveIsis_kept', () => {
    const edge = mkEdge(
      'AMS1-core-01',
      'FRA1-core-01',
      {
        physical: { up: 1, total: 1, label: '' },
        isis: { up: 2, total: 2, label: 'L2 UP' },
      },
      [lldpMember('AMS1-core-01', 'et-0/0/2', 'FRA1-core-01', 'et-0/0/3')],
    )
    const lines = logicalLines({ nodes, edges: [edge] }, anchors, SITES, [], new Set())
    expect(lines).toHaveLength(1)
    expect(lines[0]!.key).toBe('AMS1-core-01~FRA1-core-01')
  })

  test('test_logicalLines_routedCircuitPlusLldpOnlyMember_omitsExtraStraightArc', () => {
    const edge = mkEdge(
      'AMS1-core-01',
      'FRA1-core-01',
      {
        physical: { up: 1, total: 1, label: '' },
        isis: { up: 2, total: 2, label: 'L2 UP' },
      },
      [
        { id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/2' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/2' } },
        lldpMember('AMS1-core-01', 'et-0/0/4', 'FRA1-core-01', 'et-0/0/4'),
      ],
    )
    const groups = [circuitGroup('AMS1', 'FRA1', [{ id: '1', cid: 'C1', commitRate: 100_000_000 }])]
    const lines = logicalLines({ nodes, edges: [edge] }, anchors, SITES, groups, new Set(), { C1: AF_ROUTE })
    expect(lines.map((l) => l.key)).toEqual(['AMS1-core-01~FRA1-core-01#C1'])
  })

  test('test_logicalLines_crossPatchedLldpEdge_omitsStraightArcAndKeepsActiveOrphanRoutes', () => {
    // End-to-end repro of cross-patched ports (e.g. bru-core-2 et-0/0/4 <-> lis-core-1 et-0/0/4):
    // NetBox has active circuits 1<->1 and 2<->2 with KML routes, while LLDP sees 1<->2 and 2<->1 (no IS-IS).
    const devices = [
      { id: 'd1', name: 'AMS1-core-01', siteName: 'AMS1', roleName: 'router', roleColor: 'cccccc' },
      { id: 'd2', name: 'AMS1-core-02', siteName: 'AMS1', roleName: 'router', roleColor: 'cccccc' },
      { id: 'd3', name: 'FRA1-core-01', siteName: 'FRA1', roleName: 'router', roleColor: 'cccccc' },
      { id: 'd4', name: 'FRA1-core-02', siteName: 'FRA1', roleName: 'router', roleColor: 'cccccc' },
    ]
    const groups = [
      circuitGroup('AMS1', 'FRA1', [
        { id: '1', cid: 'DEEP-1', commitRate: 100_000_000 },
        { id: '2', cid: 'DEEP-2', commitRate: 100_000_000 },
      ]),
    ]
    const topology = {
      facts: [
        { layer: 'physical' as const, device: 'AMS1-core-01', iface: 'et-0/0/4', remote: 'FRA1-core-02', remoteIface: 'et-0/0/4', up: true, label: '' },
        { layer: 'physical' as const, device: 'AMS1-core-02', iface: 'et-0/0/4', remote: 'FRA1-core-01', remoteIface: 'et-0/0/4', up: true, label: '' },
      ],
      nodeSids: {},
      circuits: [
        { id: 'DEEP-1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/4' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/4' } },
        { id: 'DEEP-2', a: { deviceName: 'AMS1-core-02', name: 'et-0/0/4' }, b: { deviceName: 'FRA1-core-02', name: 'et-0/0/4' } },
      ],
    }
    const { circuits, circuitSites } = graphInput('map', null, [], groups, topology)
    const graph = buildLogicalGraph({ devices, links: [], circuits, circuitSites, lldp: {}, topology }, null)
    const allAnchors = nodeAnchors(graph, SITES)
    const lines = logicalLines(graph, allAnchors, SITES, groups, new Set(), {
      'DEEP-1': AF_ROUTE,
      'DEEP-2': AF_ROUTE_2,
    })
    expect(lines.map((l) => l.key).sort()).toEqual(['AMS1|FRA1#DEEP-1', 'AMS1|FRA1#DEEP-2'])
  })

  test('test_logicalLines_singleEndedCircuitCompletedByLldp_keepsCidRouteAndNoOrphanArc', () => {
    const devices = [
      { id: '1', name: 'AMS1-core-01', siteName: 'AMS1', roleName: 'router_pe', roleColor: '' },
      { id: '2', name: 'FRA1-core-01', siteName: 'FRA1', roleName: 'router_pe', roleColor: '' },
    ]
    const groups = [
      circuitGroup('AMS1', 'FRA1', [{ id: '10', cid: 'W0000001', commitRate: 10_000_000 }]),
    ]
    const topology = {
      facts: [
        { layer: 'physical' as const, device: 'AMS1-core-01', iface: 'TenGigE0/0/0/4', remote: 'FRA1-core-01', remoteIface: 'TenGigE0/0/0/2', up: true, label: '' },
        { layer: 'ospf' as const, device: 'AMS1-core-01', iface: 'TenGigE0/0/0/4', remote: 'FRA1-core-01', remoteIface: 'TenGigE0/0/0/2', up: true, label: 'area 10 FULL' },
      ],
      nodeSids: {},
      circuits: [
        { id: 'W0000001', a: { deviceName: 'AMS1-core-01', name: 'TenGigE0/0/0/4' }, b: null },
      ],
    }
    const { circuits, circuitSites } = graphInput('map', null, [], groups, topology)
    const graph = buildLogicalGraph({ devices, links: [], circuits, circuitSites, lldp: {}, topology }, null)
    const allAnchors = nodeAnchors(graph, SITES)
    const lines = logicalLines(graph, allAnchors, SITES, groups, new Set(), { W0000001: AF_ROUTE })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.title).toBe('AMS1-core-01 ↔ FRA1-core-01')
    expect(lines[0]!.cids).toEqual(['W0000001'])
    expect(lines[0]!.circuits.map((c) => c.cid)).toEqual(['W0000001'])
    expect(lines[0]!.rows.some((r) => r.includes('OSPF'))).toBe(true)
    expect(lines[0]!.positions).toHaveLength(AF_ROUTE.length)
  })

  test('test_logicalLines_setsIgpDownIgpStaleAndLayersPresent', () => {
    const graph: LogicalGraph = {
      nodes: [
        { id: 'r-ams', name: 'r-ams', tier: 'core', siteName: 'AMS1', device: { id: '1', name: 'r-ams', siteName: 'AMS1', roleName: 'Core', roleColor: '' }, sid: null },
        { id: 'r-fra', name: 'r-fra', tier: 'core', siteName: 'FRA1', device: { id: '2', name: 'r-fra', siteName: 'FRA1', roleName: 'Core', roleColor: '' }, sid: null },
        { id: 'r-par', name: 'r-par', tier: 'core', siteName: 'DC1', device: { id: '3', name: 'r-par', siteName: 'DC1', roleName: 'Core', roleColor: '' }, sid: null },
      ],
      edges: [
        {
          id: 'r-ams~r-fra',
          a: 'r-ams',
          b: 'r-fra',
          layers: { isis: { up: 0, total: 1, down: 1, label: 'L2 DOWN' } },
          members: [],
        },
        {
          id: 'r-ams~r-par',
          a: 'r-ams',
          b: 'r-par',
          layers: { isis: { up: 0, total: 1, stale: 1, label: 'L2 UP stale' } },
          members: [],
        },
        {
          id: 'r-fra~r-par',
          a: 'r-fra',
          b: 'r-par',
          layers: { isis: { up: 1, total: 1, label: 'L2 UP' } },
          isisOneWay: true,
          members: [],
        },
      ],
    }
    const lines = logicalLines(graph, nodeAnchors(graph, SITES), SITES, [], new Set())
    const downLine = lines.find((l) => l.key === 'r-ams~r-fra')!
    const staleLine = lines.find((l) => l.key === 'r-ams~r-par')!
    const oneWayLine = lines.find((l) => l.key === 'r-fra~r-par')!

    expect(downLine.igpDown).toBe(true)
    expect(downLine.igpStale).toBeFalsy()
    expect(downLine.layersPresent).toContain('isis')

    expect(staleLine.igpStale).toBe(true)
    expect(staleLine.igpDown).toBeFalsy()

    expect(oneWayLine.igpDown).toBe(true)
  })
})

describe('multi-link selection helpers', () => {
  test('test_toggleKey_absentKey_appends', () => expect(toggleKey(['a'], 'b')).toEqual(['a', 'b']))
  test('test_toggleKey_presentKey_removes', () => expect(toggleKey(['a', 'b'], 'a')).toEqual(['b']))
  test('test_resolveSelectedLinkKeys_physicalKeysInLogicalView_dedupesInPickOrder', () => {
    // lines carry logical keys 'e1', 'e2'
    const lines = [{ key: 'e1' }, { key: 'e2' }] as ArcLine[]
    expect(resolveSelectedLinkKeys(lines, ['e2#c1', 'e1#c1', 'e2#c2', 'gone'])).toEqual(['e2', 'e1'])
  })
  test('test_resolveSelectedLinkKeys_logicalKeyInPhysicalView_mapsToFirstMember', () => {
    const lines = [{ key: 'e1#c1' }, { key: 'e1#c2' }, { key: 'e2#c3' }] as ArcLine[]
    expect(resolveSelectedLinkKeys(lines, ['e2', 'e1'])).toEqual(['e2#c3', 'e1#c1'])
  })
  test('test_resolveSelectedLines_keyOnlyInAllLines_returnsTheUndrawnLine', () => {
    const [a, b] = [{ key: 'A|B' }, { key: 'C|D' }] as ArcLine[]
    expect(resolveSelectedLines([a!], [a!, b!], ['C|D'])).toEqual([b])
  })
  test('test_resolveSelectedLines_drawnWins_dedupedInPickOrder', () => {
    const [a, b] = [{ key: 'A|B' }, { key: 'C|D' }] as ArcLine[]
    expect(resolveSelectedLines([a!], [a!, b!], ['C|D', 'A|B', 'A|B'])).toEqual([b, a])
  })
  test('test_resolveSelectedLines_physicalHashKey_resolvesToLogicalBase', () => {
    const l = { key: 'x~y' } as ArcLine
    expect(resolveSelectedLines([l], [l], ['x~y#CID1'])).toEqual([l])
  })
})

describe('trimmedLines', () => {
  const full: LogicalGraph = { nodes: [mkNode('dc1-blf-01', 'DC1'), mkNode('dc1-core-01', 'DC1'), mkNode('ams1-core-01', 'AMS1')], edges: [] }
  const drawn: LogicalGraph = { nodes: full.nodes.slice(1), edges: [] }
  const blfLine = { key: 'blf~core', edgeNodes: ['dc1-blf-01', 'dc1-core-01'] } as Partial<ArcLine> as ArcLine
  const coreLine = { key: 'core~core', edgeNodes: ['dc1-core-01', 'ams1-core-01'] } as Partial<ArcLine> as ArcLine
  const orphan = { key: 'DC1|AMS1' } as ArcLine
  test('test_trimmedLines_sameGraph_returnsEmpty', () => {
    expect(trimmedLines([blfLine, coreLine], full, full)).toEqual([])
  })
  test('test_trimmedLines_nullGraph_returnsEmpty', () => {
    expect(trimmedLines([blfLine], null, full)).toEqual([])
  })
  test('test_trimmedLines_lineTouchingTrimmedNode_returned', () => {
    expect(trimmedLines([blfLine, coreLine, orphan], drawn, full)).toEqual([blfLine])
  })
  test('test_trimmedLines_lineWithAllNodesDrawn_notReturned', () => {
    // e.g. a core line hidden only by a Layers toggle: it must drop out of the selection as before
    expect(trimmedLines([coreLine], drawn, full)).toEqual([])
  })
})

describe('Physical circuit coverage', () => {
  const sites = [site('A', 0, 0), site('Z', 0, 3)]
  const nodes = [mkNode('a', 'A'), mkNode('z', 'Z')]
  const member = (id: string) => ({ id, a: null, b: null })
  const edge = (...ids: string[]) => mkEdge('a', 'z', { isis: { up: 1, total: 1, label: '' } }, ids.map(member))
  const groups = (ids: string[]) => [circuitGroup('A', 'Z', ids.map((cid) => ({ id: cid, cid, commitRate: null })))]
  const route: LatLng[] = [[0, 3], [0, 2], [0, 0]]
  const routes = { C1: route }
  const sources = { C1: { pointCount: 3, inferred: [{ start: 0, end: 1, kind: 'site' as const }], ambiguous: true } }
  const options = { routeStatus: 'success' as const, sources }
  const graph = { nodes, edges: [edge('C1', 'C2', 'C3')] }
  const orphanGraph = { nodes, edges: [] }

  test('test_logicalLines_physicalHiddenWithoutGraph_noCoverageLines', () => {
    expect(logicalLines(null, new Map(), sites, groups(['C1']), new Set(['physical']), routes, options)).toEqual([])
  })

  test('test_circuitLines_missingLongitude_keepsExistingArcWithoutDirectDistance', () => {
    const partial = [site('A', 0, null), site('Z', 0, 3)]
    const lines = circuitLines(partial, groups(['C2']), {}, options)
    expect(lines[0]?.coverage).toEqual({ kind: 'fallback' })
  })

  test.each([graph, orphanGraph, null])('test_logicalLines_physical_%#_orientsAndGroups', (g) => {
    const [routed, arc] = logicalLines(g, nodeAnchors(g, sites), sites, groups(['C1', 'C2', 'C3']), new Set(), routes, options)
    expect(routed!.positions).toEqual([[0, 0], [0, 2], [0, 3]])
    expect(routed!.coverage).toMatchObject({
      kind: 'source',
      source: { pointCount: 3, inferred: [{ start: 1, end: 2, kind: 'site' }], ambiguous: true },
      documentedKm: expect.closeTo(222.39, 2),
      inferredKm: expect.closeTo(111.195, 2),
    })
    expect(arc!.cids).toEqual(['C2', 'C3'])
    expect(arc!.coverage).toEqual({ kind: 'fallback', directKm: expect.closeTo(333.585, 2) })
  })

  test('test_logicalLines_parallelFallback_directDistanceUnaffectedByFan', () => {
    const g = { nodes, edges: [edge('C1')] }
    const lines = logicalLines(g, nodeAnchors(g, sites), sites, groups(['C1', 'C2']), new Set(), {}, options)
    const fanned = fanUnroutedPhysicalLines(lines, 8)
    expect(fanned[0]!.positions).not.toEqual(lines[0]!.positions)
    for (const l of fanned) expect(l.coverage).toEqual({ kind: 'fallback', directKm: expect.closeTo(333.585, 2) })
  })

  test.each(['pending', 'error'] as const)('test_logicalLines_%s_noFallbackOrCachedCoverage', (routeStatus) => {
    const lines = logicalLines(graph, nodeAnchors(graph, sites), sites, groups(['C1', 'C4']), new Set(), routes, {
      ...options, routeStatus,
    })
    expect(lines.map((l) => l.coverage)).toEqual([{ kind: routeStatus }, { kind: routeStatus }])
    expect(lines.some((l) => l.routed)).toBe(false)
  })

  test('test_circuitLines_specialIds_distinguishesMissingFromCompleteSource', () => {
    const lines = circuitLines(sites, groups(['constructor', '__proto__', 'toString']), {
      constructor: route, ['__proto__']: [...route].reverse(),
    }, { routeStatus: 'success', sources: { ['__proto__']: { pointCount: 3, inferred: [], ambiguous: false } } })
    expect(lines[0]!.coverage).toEqual({ kind: 'unknown' })
    expect(lines[1]!.coverage).toMatchObject({ kind: 'source', documentedKm: expect.closeTo(333.585, 2), inferredKm: 0 })
    expect(lines[2]!.coverage?.kind).toBe('fallback')
  })

  test.each([graph, orphanGraph, null])('test_logicalLines_logical_%#_omitsCoverage', (g) => {
    const lines = logicalLines(g, nodeAnchors(g, sites), sites, groups(['C1']), new Set(), routes, {
      ...options, useRoutes: false,
    })
    expect(lines[0]).not.toHaveProperty('coverage')
  })

  test('test_logicalLines_topologyOnly_omitsCoverage', () => {
    for (const id of ['lldp:a', 'igp:a']) {
      const g = { nodes, edges: [edge(id)] }
      const lines = logicalLines(g, nodeAnchors(g, sites), sites, [], new Set(), {}, options)
      expect(lines[0]).not.toHaveProperty('coverage')
    }
  })
})
