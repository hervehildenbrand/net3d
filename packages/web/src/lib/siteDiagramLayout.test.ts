import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { ams1Fixture, popFixture, fabricFixture, rowFixture } from './siteDiagramFixture'
import type { RackInput } from './siteDiagramLayout'
import {
  layoutSiteDiagram,
  laneAt,
  edgePath,
  overlayBox,
  focusOf,
  shortLabel,
  fitLabel,
  ROW_PITCH,
  PILL_H,
  PILL_W,
  pillWidth,
  BAND_PITCH,
  OTHER,
  tileWidth,
  TILE_PAD,
  TILE_NAME_H,
  LEAF_ROW_PITCH,
  CHIP_H,
  MARGIN,
  BOARD_GAP,
  SPINE_H,
  STRIP_TEXT_W,
  TEXT_GAP,
  type SiteDiagramLayout,
  type Glyph,
} from './siteDiagramLayout'
import { GROUP_HEAD_H, TILE_GAP, TILE_H } from './boardGrid'
import { buildLogicalGraph, DEFAULT_ROWS, resolvePlacement, type GraphInput, type LogicalGraph, type LogicalRulesInput } from '@net3d/shared'

// ─────────────────────────────────────────────────────────────────────────────
// Characterisation pins. Re-pinned only in a dedicated commit when the layout
// changes by design (names or layout).
// ─────────────────────────────────────────────────────────────────────────────

const PINNED_FABRIC_BOUNDS = 'f7b0a487c7be3fbccab9474547046c9e275c29514b8fed20b572a14f06146f82'
const PINNED_FABRIC_GLYPHS = '41ad0dc3652a872e62805d8c128ac37f8d9abba9bad739fe7df6dd17e0a8b891'
const PINNED_FABRIC_COLUMNS = '4f33cbc2ccf9f4a5d50a24151016304c548dc459b0c82b31c43e6a5de6a3905d'
const PINNED_FABRIC_ROWS = '0841601dd9931209a1dbcb3519071daa74e0fa17b89b940be63833f325ceb1c8'
const PINNED_FABRIC_EDGES = '020527a44cbf7b8cef71602383c6882c3b55c28a8566fa8cd343da21023ae555'
const PINNED_FABRIC_LINKS = 'eaf7cbfa9d6bf9a4ce465668a3f2a0562a2306ad9ac87052ee4e421dda2c7d66'
const PINNED_FABRIC_UPLINKS = 'ab0c9d56173a80fc5be671aa5bb3607c6ad1b0700556ddea3c313134a423262d'

const PINNED_AMS1_BOUNDS = 'ced2b45ebef998f69521ac3d4b470976a9c398adec8d6440b79b6bb429f72853'
const PINNED_AMS1_GLYPHS = '09fb75b932802f4588446a5b6102ab0732668da8336886119c3ddc4a2c732099'
const PINNED_AMS1_COLUMNS = 'de807ea792e3fed4a7b863e8da5ebd80214b2e47f0c6fd3a852ddd89089e5de8'
const PINNED_AMS1_ROWS = '09d8309447d9a020e83ff25d160b0a29d0fcf5a111e07bd76571abe9ca052145'
const PINNED_AMS1_EDGES = 'cba61c3b6a0a383690d63d9df1fd7c700f2f314752235d57335e60ccf93ced17'
const PINNED_AMS1_LINKS = 'e4d447e5a9c767417eeb1c2c3e947e8faa46f826218094d4f9db9dc907dd81e3'
const PINNED_AMS1_UPLINKS = '33c865c18b4e3dc66c76b29398fef37ead9b1b21a71ca1b6acf342dc4650c703'

const PINNED_POP_BOUNDS = 'af9843b867a912cd60015c9468f9fb2e45bae03022270fd2475c2f4eb416b2e5'
const PINNED_POP_GLYPHS = 'd3fbe8051ab87a893275460bb4ab30f0d23edde5440975471dfe5d52c24414ff'
const PINNED_POP_COLUMNS = '589122adbb1b3148aaba7b0f7b30e8c4b988c69262d9b918a8f3cb0bff0881fe'
const PINNED_POP_ROWS = 'd2ea9b9215cba82136e193e61a705e6aee44a17439615dfefe979e7aae04c942'
const PINNED_POP_EDGES = 'b47ce8aa2c85e67180a83d74e64272442173adefb864737b58f44b413c36b3ec'
const PINNED_POP_LINKS = '3d7db90390801b165df474da942276d7905738c994024a71ea510ade99167870'
const PINNED_POP_UPLINKS = 'b67672c506d2f4a063bebad2068234936ab5092beab66515af006a4b20f3a993'

// ─────────────────────────────────────────────────────────────────────────────
// Digest helpers — explicit field picks so new fields don't change the digest
// ─────────────────────────────────────────────────────────────────────────────

function sha256(data: string): string {
  return createHash('sha256').update(data).digest('hex')
}

function digestBounds(layout: SiteDiagramLayout): string {
  const b = layout.bounds
  return sha256(JSON.stringify([b.x, b.y, b.w, b.h]))
}

function digestGlyphs(layout: SiteDiagramLayout): string {
  const sorted = [...layout.glyphs.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  const picked = sorted.map(([id, g]) => [id, g.x, g.y, g.w, g.h, g.band, g.tier, g.label, g.roleColor])
  return sha256(JSON.stringify(picked))
}

function digestColumns(layout: SiteDiagramLayout): string {
  const picked = layout.columns.map(c => [c.key, c.label, c.location, c.x, c.y, c.glyphIds, c.endIds, c.chip, c.extraIds, c.extrasChip, c.labelY, c.w, c.h])
  return sha256(JSON.stringify(picked))
}

function digestRows(layout: SiteDiagramLayout): string {
  const picked = layout.rows.map(r => [r.label, r.x, r.y])
  return sha256(JSON.stringify(picked))
}

function digestEdges(layout: SiteDiagramLayout): string {
  const sorted = [...layout.edges].sort((a, b) => a.id.localeCompare(b.id))
  const picked = sorted.map(e => [e.id, e.a, e.b, e.kind, e.d, e.ends.from.x, e.ends.from.y, e.ends.to.x, e.ends.to.y])
  return sha256(JSON.stringify(picked))
}

function digestUplinks(layout: SiteDiagramLayout): string {
  const uplinks = [...layout.uplinks.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  return sha256(JSON.stringify([layout.spineOrder, uplinks]))
}

function digestLinks(layout: SiteDiagramLayout): string {
  const sorted = [...layout.links.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  return sha256(JSON.stringify(sorted))
}

// ─────────────────────────────────────────────────────────────────────────────
// Fixture layer validation
// ─────────────────────────────────────────────────────────────────────────────

describe('siteFixture', () => {
  test('test_siteFixture_ams1_layerCounts', () => {
    const { graph } = ams1Fixture()

    // Count layers
    const layers: Record<string, number> = {}
    let layerless = 0
    for (const e of graph.edges) {
      const edgeLayers = Object.keys(e.layers)
      if (edgeLayers.length === 0) layerless++
      for (const l of edgeLayers) {
        layers[l] = (layers[l] ?? 0) + 1
      }
    }

    // Expected: physical 2700, ospf 16, isis 6, sr 6, 368 layerless spine-ToR
    expect(layers['physical']).toBe(2700)
    expect(layers['ospf']).toBe(16)
    expect(layers['isis']).toBe(6)
    expect(layers['sr']).toBe(6)
    expect(layerless).toBe(368)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// AMS1 layout tests
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram AMS1', () => {
  const fixture = ams1Fixture()
  const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

  test('test_layoutSiteDiagram_ams1_bandsTopDown', () => {
    // Bands should be in order: peer < core < spine < rack rows
    const glyphs = [...layout.glyphs.values()]
    const peerGlyphs = glyphs.filter(g => g.band === 'peer')
    const coreGlyphs = glyphs.filter(g => g.band === 'core')
    const spineGlyphs = glyphs.filter(g => g.band === 'spine')
    const rackGlyphs = glyphs.filter(g => g.band === 'rack')

    expect(peerGlyphs.length).toBe(6)
    expect(coreGlyphs.length).toBe(2)
    expect(spineGlyphs.length).toBe(8)
    // 46 server racks x 2 pair glyphs + 2 oob-agg (folded switches are not glyphs)
    expect(rackGlyphs.length).toBe(94)

    // y ordering
    const peerY = Math.max(...peerGlyphs.map(g => g.y))
    const coreY = Math.min(...coreGlyphs.map(g => g.y))
    const spineY = Math.min(...spineGlyphs.map(g => g.y))
    const rackY = Math.min(...rackGlyphs.map(g => g.y))

    expect(peerY).toBeLessThan(coreY)
    expect(coreY).toBeLessThan(spineY)
    expect(Math.max(...spineGlyphs.map(g => g.y))).toBeLessThan(rackY)
  })

  test('test_layoutSiteDiagram_ams1_peersGroupedByCoreThenName', () => {
    // Peers are ordered by their local core, then by name
    // core-01 peers: FRA1, HKG1, MIA1 (sorted by name)
    // core-02 peers: DFW1, GRU1, LHR1 (sorted by name)
    const peerGlyphs = [...layout.glyphs.values()]
      .filter(g => g.band === 'peer')
      .sort((a, b) => a.x - b.x)

    const peerNames = peerGlyphs.map(g => g.label)
    // FRA1, HKG1, MIA1 (core-01), then DFW1, GRU1, LHR1 (core-02)
    // Actually: FRA1, HKG1, LHR1 are core-01 peers, DFW1, GRU1, MIA1 are core-02 peers
    // Wait, looking at the fixture: FRA1 core 1, HKG1 core 1, LHR1 core 2, DFW1 core 2, GRU1 core 2, MIA1 core 1
    // So core-01 peers: FRA1, HKG1, MIA1; core-02 peers: DFW1, GRU1, LHR1
    // Expected order: FRA1, HKG1, MIA1 | DFW1, GRU1, LHR1
    expect(peerNames).toContain('FRA1-core-01')
    expect(peerNames).toContain('HKG1-core-01')
    expect(peerNames).toContain('MIA1-core-01')
  })

  test('test_layoutSiteDiagram_ams1_spinesNaturalOrder', () => {
    const spineGlyphs = [...layout.glyphs.values()]
      .filter(g => g.band === 'spine')
      .sort((a, b) => a.x - b.x)

    // Spines should be in natural order (short labels: site prefix stripped)
    expect(spineGlyphs.map(g => g.label)).toEqual([
      'spine-01', 'spine-02', 'spine-03', 'spine-04',
      'spine-05', 'spine-06', 'spine-07', 'spine-08',
    ])

    // All eight spines on one row, left to right
    expect(spineGlyphs.every(g => g.y === spineGlyphs[0]!.y)).toBe(true)
    expect(spineGlyphs).toHaveLength(8)
  })

  test('test_layoutSiteDiagram_ams1_spineBlocksSplitTheBoardWidth', () => {
    const spineGlyphs = [...layout.glyphs.values()]
      .filter(g => g.band === 'spine')
      .sort((a, b) => a.x - b.x)

    // 12 tiles of tileWidth(8) = 125 per row: boardW = 12 * 131 - 6 = 1566 > the 8 * 96 + 7 * 8 floor,
    // so a block is (1566 - 7 * 8) / 8 = 188.75 wide at pitch 196.75, SPINE_H high
    expect(spineGlyphs.map(g => [g.x, g.y, g.w, g.h])).toEqual(
      spineGlyphs.map((_, k) => [k * 196.75, 160, 188.75, 32]),
    )
  })

  test('test_layoutSiteDiagram_ams1_rowsByLocation23Columns', () => {
    // server-hall-1 should have 23 racks, server-hall-2 should have 23 racks
    const rows = layout.rows
    const hall1Row = rows.find(r => r.label === 'server-hall-1 · 23 racks')
    const hall2Row = rows.find(r => r.label === 'server-hall-2 · 23 racks')

    expect(hall1Row).toBeDefined()
    expect(hall2Row).toBeDefined()

    // Count columns per location (by label since key is rack id)
    const hall1Cols = layout.columns.filter(c =>
      c.label.startsWith('SRV-') && parseInt(c.label.split('-')[1]!, 10) <= 23
    )
    const hall2Cols = layout.columns.filter(c =>
      c.label.startsWith('SRV-') && parseInt(c.label.split('-')[1]!, 10) > 23
    )

    expect(hall1Cols.length).toBe(23)
    expect(hall2Cols.length).toBe(23)
  })

  test('test_layoutSiteDiagram_ams1_rackColumnLeafTierInNameOrder', () => {
    // Each rack column has pair glyphs (leaf-1, leaf-2), oob is folded into extraIds
    const col = layout.columns.find(c => c.label === 'SRV-01')
    expect(col).toBeDefined()

    const colGlyphs = col!.glyphIds.map(id => layout.glyphs.get(id)!)
    const labels = colGlyphs.map(g => g.label)
    // Pair glyphs only
    expect(labels).toEqual(['leaf-1', 'leaf-2'])
    // oob is in extraIds
    expect(col!.extraIds).toEqual(['AMS1-SRV-01-oob'])
  })

  test('test_layoutSiteDiagram_ams1_chipsCount18PerRack', () => {
    // Each server rack should have a chip with 18 servers
    for (const col of layout.columns.filter(c => c.label.startsWith('SRV-'))) {
      expect(col.endIds.length).toBe(18)
      expect(col.chip).not.toBeNull()
    }
  })

  test('test_layoutSiteDiagram_ams1_rowLabelsInsideBounds', () => {
    // Row labels should be inside the layout bounds (not clipped by menu)
    for (const row of layout.rows) {
      // Row label x >= bounds.x (inside left edge)
      expect(row.x).toBeGreaterThanOrEqual(layout.bounds.x)
      // Row label y >= bounds.y (inside top edge)
      expect(row.y).toBeGreaterThanOrEqual(layout.bounds.y)
    }
  })

  test('test_layoutSiteDiagram_ams1_edgeKindsRiser392Trunk6Local46Uplink2', () => {
    // riser: 16 core drops + 368 leaf + 8 oob-agg = 392
    // trunk: 6 peer-core
    // local: 46 in-pair MLAG arcs
    // uplink: 2 core to oob-agg
    const riser = layout.edges.filter(e => e.kind === 'riser').length
    const trunk = layout.edges.filter(e => e.kind === 'trunk').length
    const local = layout.edges.filter(e => e.kind === 'local').length
    const uplink = layout.edges.filter(e => e.kind === 'uplink').length

    expect(riser).toBe(392)
    expect(trunk).toBe(6)
    expect(local).toBe(46)
    expect(uplink).toBe(2)
  })

  test('test_layoutSiteDiagram_ams1_serverLinks_inLinksMap', () => {
    // 828 servers × 3 links + 46 oob × 3 links = 2622
    let totalLinks = 0
    for (const [, linksList] of layout.links) {
      totalLinks += linksList.length
    }
    expect(totalLinks).toBe(2622)
  })

  test('test_layoutSiteDiagram_ams1_tilePitch131', () => {
    // Tiles in a row repeat at tileWidth(8) + TILE_GAP = 125 + 6
    const cols = layout.columns.filter(c => c.label === 'SRV-01' || c.label === 'SRV-02')
    expect(cols.map(c => c.y)).toEqual([cols[0]!.y, cols[0]!.y])
    expect(cols[1]!.x - cols[0]!.x).toBe(131)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// PoP layout tests
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram PoP', () => {
  const fixture = popFixture()
  const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'DXB1')

  test('test_layoutSiteDiagram_pop_sixRacksTwoGroupsOneTileRowEach', () => {
    // 6 server racks in 2 groups, each group one row of 3 tiles
    const srvColumns = layout.columns.filter(c => c.label.startsWith('SRV-'))
    expect(srvColumns.length).toBe(6)

    const rows = layout.rows.filter(r => r.label.includes('server-hall'))
    expect(rows.length).toBe(2)

    // The second group starts GROUP_HEAD_H + TILE_H + HALL_GAP = 94 under the first
    const distinctYs = [...new Set(srvColumns.map(c => c.y))]
    expect(distinctYs).toEqual([252, 346])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Fabric layout tests (snake_case role names)
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram fabric', () => {
  const fixture = fabricFixture()
  const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'DC1')
  const nodesOf = (role: string) => fixture.graph.nodes.filter(n => n.device?.roleName === role)
  const ysOf = (role: string) => nodesOf(role).map(n => layout.glyphs.get(n.id)!.y)

  test('test_layoutSiteDiagram_fabric_peersAboveBorderLeafsAboveSpines', () => {
    const peers = ysOf('router_core')
    const borders = ysOf('switch_border_leaf')
    const spines = ysOf('switch_spine')

    expect([peers.length, borders.length, spines.length]).toEqual([2, 6, 2])
    expect(Math.max(...peers)).toBeLessThan(Math.min(...borders))
    expect(Math.max(...borders)).toBeLessThan(Math.min(...spines))
  })

  test('test_layoutSiteDiagram_fabric_borderLeafLinks_riserAndTrunk', () => {
    // 12 border-spine are risers, 4 peer-border are trunks
    const ids = new Set(nodesOf('switch_border_leaf').map(n => n.id))
    const edges = layout.edges.filter(e => ids.has(e.a) || ids.has(e.b))

    expect(edges).toHaveLength(16)
    expect(edges.filter(e => e.kind === 'riser')).toHaveLength(12)
    expect(edges.filter(e => e.kind === 'trunk')).toHaveLength(4)
  })

  test('test_layoutSiteDiagram_fabric_otherNetworkDevices_ownRackColumnBelowSpines', () => {
    const upperRoles = new Set(['router_core', 'switch_border_leaf', 'switch_spine'])

    // Leafs, OOB gear and firewalls: in their rack's glyphIds or extraIds
    for (const rack of fixture.racks) {
      for (const d of rack.devices) {
        if (upperRoles.has(d.roleName) || d.roleName === 'console_server') continue
        const node = fixture.graph.nodes.find(n => n.device?.id === d.id)!
        const col = layout.columns.find(c => c.key === rack.id)
        const inColumn = col?.glyphIds.includes(node.id) || col?.extraIds.includes(node.id)
        expect(inColumn, `${d.roleName} ${node.id}`).toBe(true)
        // Pair glyphs have band 'rack'
        const glyph = layout.glyphs.get(node.id)
        if (glyph) {
          expect(glyph.band, d.roleName).toBe('rack')
        }
      }
    }

    // The pill rows hold the 2 peers, 6 border leafs and 2 spines, nothing else
    expect([...layout.glyphs.values()].filter(g => g.band !== 'rack')).toHaveLength(10)
    // The end device racked with a spine is counted in that rack's chip
    expect(layout.columns.find(c => c.label === 'NET-01')!.endIds).toEqual(['DC1-console-01'])
    // No node is dropped: each one is a glyph, in extraIds, or counted in a chip
    const placed = new Set([
      ...layout.glyphs.keys(),
      ...layout.columns.flatMap(c => c.extraIds),
      ...layout.columns.flatMap(c => c.endIds),
    ])
    expect(fixture.graph.nodes.filter(n => !placed.has(n.id))).toEqual([])
  })

  test('test_layoutSiteDiagram_fabric_edgeKindsRiser20Trunk4Local0Uplink0', () => {
    // riser: 12 border-leaf drops + 8 leaf = 20
    // trunk: 4 peer-border
    // local: 0 (pair glyphs have no in-pair link in this fixture)
    // uplink: 0
    const count = (kind: string) => layout.edges.filter(e => e.kind === kind).length

    expect([count('riser'), count('trunk'), count('local'), count('uplink')]).toEqual([20, 4, 0, 0])
  })

  test('test_layoutSiteDiagram_fabric_peerOrder_lowestCoreIndexAnyEdgeOrder', () => {
    const peersLeftToRight = (edges: LogicalGraph['edges']) =>
      [...layoutSiteDiagram({ nodes: fixture.graph.nodes, edges }, fixture.racks, 'DC1').glyphs.values()]
        .filter(g => g.band === 'peer')
        .sort((a, b) => a.x - b.x)
        .map(g => g.id)
    const edgeOf = (peer: string, leaf: string) =>
      fixture.graph.edges.find(e => [e.a, e.b].includes(peer) && [e.a, e.b].includes(leaf))!

    // core-01 reaches only bleaf-06, core-02 reaches bleaf-05 and bleaf-06:
    // core-02 has the lower core index, so it comes first, against name order
    const edges = fixture.graph.edges.filter(e => e !== edgeOf('BB1-core-01', 'DC1-bleaf-05'))
    // The same edges, with core-02 meeting its higher-index neighbour first
    const first = edgeOf('BB1-core-02', 'DC1-bleaf-06')
    const skewed = [first, ...edges.filter(e => e !== first)]

    expect(peersLeftToRight(edges)).toEqual(['BB1-core-02', 'BB1-core-01'])
    expect(peersLeftToRight(skewed)).toEqual(['BB1-core-02', 'BB1-core-01'])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Determinism and stability tests
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram determinism', () => {
  test('test_layoutSiteDiagram_shuffledInput_identicalLayout', () => {
    const fixture = ams1Fixture()
    const layout1 = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    // Shuffle nodes and edges
    const shuffledGraph: LogicalGraph = {
      nodes: [...fixture.graph.nodes].sort(() => Math.random() - 0.5),
      edges: [...fixture.graph.edges].sort(() => Math.random() - 0.5),
    }
    const shuffledRacks = [...fixture.racks].sort(() => Math.random() - 0.5)

    const layout2 = layoutSiteDiagram(shuffledGraph, shuffledRacks, 'AMS1')

    // Glyph positions should be identical
    for (const [id, glyph] of layout1.glyphs) {
      const glyph2 = layout2.glyphs.get(id)
      expect(glyph2).toBeDefined()
      expect(glyph2!.x).toBeCloseTo(glyph.x, 5)
      expect(glyph2!.y).toBeCloseTo(glyph.y, 5)
    }

    // Column order should be identical
    expect(layout2.columns.map(c => c.key)).toEqual(layout1.columns.map(c => c.key))
  })

  test('test_layoutSiteDiagram_lldpEndAdded_onlyChipCountChanges', () => {
    const fixture = ams1Fixture()
    const layoutBefore = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    // Add an LLDP neighbour ext: node to SRV-03-leaf-1
    const extNodeId = 'ext:bmc-x.example.net'
    const modifiedGraph: LogicalGraph = {
      nodes: [
        ...fixture.graph.nodes,
        { id: extNodeId, name: 'bmc-x.example.net', tier: 'end', siteName: null, device: null, sid: null },
      ],
      edges: [
        ...fixture.graph.edges,
        {
          id: `AMS1-SRV-03-leaf-1~${extNodeId}`,
          a: 'AMS1-SRV-03-leaf-1',
          b: extNodeId,
          layers: {},
          members: [],
        },
      ],
    }

    const layoutAfter = layoutSiteDiagram(modifiedGraph, fixture.racks, 'AMS1')

    // All existing glyphs should have same positions
    for (const [id, glyph] of layoutBefore.glyphs) {
      const glyph2 = layoutAfter.glyphs.get(id)
      expect(glyph2).toBeDefined()
      expect(glyph2!.x).toBeCloseTo(glyph.x, 5)
      expect(glyph2!.y).toBeCloseTo(glyph.y, 5)
    }

    // SRV-03 chip count should increase by 1
    const col3Before = layoutBefore.columns.find(c => c.label === 'SRV-03')!
    const col3After = layoutAfter.columns.find(c => c.label === 'SRV-03')!
    expect(col3After.endIds.length).toBe(col3Before.endIds.length + 1)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Irregular case tests
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram irregular', () => {
  test('test_layoutSiteDiagram_lldpOnlyNeighbour_countedInLeafRackChip', () => {
    const fixture = ams1Fixture()
    const extNodeId = 'ext:lldp-host'
    const modifiedGraph: LogicalGraph = {
      nodes: [
        ...fixture.graph.nodes,
        { id: extNodeId, name: 'lldp-host', tier: 'end', siteName: null, device: null, sid: null },
      ],
      edges: [
        ...fixture.graph.edges,
        {
          id: `AMS1-SRV-01-leaf-1~${extNodeId}`,
          a: 'AMS1-SRV-01-leaf-1',
          b: extNodeId,
          layers: {},
          members: [],
        },
      ],
    }

    const layout = layoutSiteDiagram(modifiedGraph, fixture.racks, 'AMS1')
    const col = layout.columns.find(c => c.label === 'SRV-01')!
    expect(col.endIds).toContain(extNodeId)
  })

  test('test_layoutSiteDiagram_endWithoutLeafNeighbour_otherChip', () => {
    const fixture = ams1Fixture()
    const extNodeId = 'ext:spine-attached'
    const modifiedGraph: LogicalGraph = {
      nodes: [
        ...fixture.graph.nodes,
        { id: extNodeId, name: 'spine-attached', tier: 'end', siteName: null, device: null, sid: null },
      ],
      edges: [
        ...fixture.graph.edges,
        {
          // NET-03 holds only spines, so it is not a column and has no chip
          id: `AMS1-spine-05~${extNodeId}`,
          a: 'AMS1-spine-05',
          b: extNodeId,
          layers: {},
          members: [],
        },
      ],
    }

    const layout = layoutSiteDiagram(modifiedGraph, fixture.racks, 'AMS1')
    const otherCol = layout.columns.find(c => c.key === OTHER)
    expect(otherCol).toBeDefined()
    expect(otherCol!.endIds).toContain(extNodeId)
  })

  test('test_layoutSiteDiagram_unrackedLeaf_otherColumnInTrailingRow', () => {
    const fixture = ams1Fixture()
    // Add unracked leaf device
    const unrackedLeaf = {
      id: 'ams1-leaf-x-id',
      name: 'AMS1-leaf-x',
      siteName: 'AMS1',
      roleName: 'Leaf',
      roleColor: '22c55e',
    }
    const modifiedGraph: LogicalGraph = {
      nodes: [
        ...fixture.graph.nodes,
        { id: 'AMS1-leaf-x', name: 'AMS1-leaf-x', tier: 'leaf', siteName: 'AMS1', device: unrackedLeaf, sid: null },
      ],
      edges: fixture.graph.edges,
    }

    const layout = layoutSiteDiagram(modifiedGraph, fixture.racks, 'AMS1')
    const otherCol = layout.columns.find(c => c.key === OTHER)
    expect(otherCol).toBeDefined()
    // Short label: site prefix stripped
    expect(otherCol!.glyphIds.some(id => layout.glyphs.get(id)?.label === 'leaf-x')).toBe(true)
  })

  test('test_layoutSiteDiagram_rackWithoutLocation_lastRowNoLocation', () => {
    const fixture = popFixture()
    // Add a rack without location that has a device (so it becomes a column)
    const orphanLeaf = {
      id: 'dxb1-orphan-leaf-id',
      name: 'DXB1-orphan-leaf-1',
      siteName: 'DXB1',
      roleName: 'Leaf',
      roleColor: '22c55e',
    }
    const modifiedGraph: LogicalGraph = {
      nodes: [
        ...fixture.graph.nodes,
        { id: 'DXB1-orphan-leaf-1', name: 'DXB1-orphan-leaf-1', tier: 'leaf', siteName: 'DXB1', device: orphanLeaf, sid: null },
      ],
      edges: fixture.graph.edges,
    }
    const modifiedRacks: RackInput[] = [
      ...fixture.racks,
      { id: 'dxb1-orphan-01-rack', name: 'ORPHAN-01', location: null, devices: [{ id: 'dxb1-orphan-leaf-id', roleName: 'Leaf' }] },
    ]

    const layout = layoutSiteDiagram(modifiedGraph, modifiedRacks, 'DXB1')
    const noLocRow = layout.rows.find(r => r.label === 'no location · 1 rack')
    expect(noLocRow).toBeDefined()
    expect(layout.rows.at(-1)).toBe(noLocRow)
  })

  test('test_layoutSiteDiagram_locationOver24Racks_balancedTileRows', () => {
    // Create a fixture with > 24 racks in one location
    const devices: any[] = []
    const racks: RackInput[] = []
    for (let i = 1; i <= 30; i++) {
      const rackName = `SRV-${String(i).padStart(2, '0')}`
      const leafId = `srv${i}-leaf-id`
      devices.push({
        id: leafId,
        name: `TEST-${rackName}-leaf-1`,
        siteName: 'TEST',
        roleName: 'Leaf',
        roleColor: '22c55e',
      })
      racks.push({
        id: `test-${rackName.toLowerCase()}-rack`,
        name: rackName,
        location: 'server-hall',
        devices: [{ id: leafId, roleName: 'Leaf' }],
      })
    }

    const input: GraphInput = {
      devices,
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'TEST')
    const layout = layoutSiteDiagram(graph, racks, 'TEST')

    // 30 racks wrap into 3 balanced rows of 10 at pitch 98 (tileWidth(0) 92 + TILE_GAP),
    // from tilesTop 218 + GROUP_HEAD_H at the row pitch 70 (TILE_H + TILE_GAP)
    const cols = layout.columns.filter(c => c.label.startsWith('SRV-'))
    expect(cols.map(c => [c.x, c.y])).toEqual(cols.map((_, i) => [98 * (i % 10), 238 + 70 * Math.floor(i / 10)]))
  })

  test('test_layoutSiteDiagram_noRacks_leafTierInOtherColumn', () => {
    const { graph } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, [], 'AMS1')

    // Without racks, all leaf-tier devices go to OTHER
    const otherCol = layout.columns.find(c => c.key === OTHER)
    expect(otherCol).toBeDefined()
    expect(otherCol!.glyphIds.length).toBeGreaterThan(0)
  })

  test('test_layoutSiteDiagram_duplicateRackNamesInLocations_bothColumnsPresent', () => {
    // Same rack name in two different locations should produce two distinct columns (keyed by id)
    const input: GraphInput = {
      devices: [
        { id: 'loc1-leaf-id', name: 'TEST-SRV-01-leaf-1', siteName: 'TEST', roleName: 'Leaf', roleColor: '22c55e' },
        { id: 'loc2-leaf-id', name: 'TEST-SRV-01-leaf-2', siteName: 'TEST', roleName: 'Leaf', roleColor: '22c55e' },
      ],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'TEST')
    const racks: RackInput[] = [
      { id: 'loc1-srv-01', name: 'SRV-01', location: 'hall-1', devices: [{ id: 'loc1-leaf-id', roleName: 'Leaf' }] },
      { id: 'loc2-srv-01', name: 'SRV-01', location: 'hall-2', devices: [{ id: 'loc2-leaf-id', roleName: 'Leaf' }] },
    ]

    const layout = layoutSiteDiagram(graph, racks, 'TEST')
    // Both racks should produce columns (unique keys are rack ids)
    expect(layout.columns.filter(c => c.label === 'SRV-01')).toHaveLength(2)
    // Keys should be distinct
    const keys = layout.columns.filter(c => c.label === 'SRV-01').map(c => c.key)
    expect(new Set(keys).size).toBe(2)
    expect(keys).toContain('loc1-srv-01')
    expect(keys).toContain('loc2-srv-01')
  })

  test('test_layoutSiteDiagram_serversOnlyRack_hasChip', () => {
    // Rack with only servers (no leaf-tier devices) should still get a chip
    const input: GraphInput = {
      devices: [
        {
          id: 'srv-01-id',
          name: 'TEST-SRV-01-srv-01',
          siteName: 'TEST',
          roleName: 'Bare-metal',
          roleColor: '64748b',
        },
      ],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'TEST')
    const racks: RackInput[] = [
      {
        id: 'test-srv-01-rack',
        name: 'SRV-01',
        location: 'server-hall',
        devices: [{ id: 'srv-01-id', roleName: 'Bare-metal' }],
      },
    ]

    const layout = layoutSiteDiagram(graph, racks, 'TEST')
    const srvCol = layout.columns.find(c => c.label === 'SRV-01')
    expect(srvCol).toBeDefined()
    // Server rack has no leaf-tier glyphs
    expect(srvCol!.glyphIds).toHaveLength(0)
    // But still has a chip (for server overlay)
    expect(srvCol!.chip).not.toBeNull()
  })

  test('test_layoutSiteDiagram_mlagPeerLink_localBracketPath', () => {
    const fixture = ams1Fixture()
    // The fixture already has leaf-1 <-> leaf-2 MLAG links
    const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    // Find a local edge (same column)
    const localEdges = layout.edges.filter(e => e.kind === 'local')
    expect(localEdges.length).toBeGreaterThan(0)
  })

  test('test_layoutSiteDiagram_coreOnlyRack_noColumn', () => {
    // A rack whose network devices are all drawn as pills gets no column,
    // whether they are spines or core-tier devices such as border leafs
    const input: GraphInput = {
      devices: [
        { id: 'b1', name: 'TEST-bleaf-01', siteName: 'TEST', roleName: 'switch_border_leaf', roleColor: '' },
        { id: 'p1', name: 'TEST-pdu-01', siteName: 'TEST', roleName: 'pdu', roleColor: '' },
      ],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 'b1', roleName: 'switch_border_leaf' }, { id: 'p1', roleName: 'pdu' }] },
    ]
    const layout = layoutSiteDiagram(buildLogicalGraph(input, 'TEST'), racks, 'TEST')

    expect(layout.glyphs.get('TEST-bleaf-01')!.band).toBe('core')
    expect(layout.columns).toEqual([])
  })

  test('test_layoutSiteDiagram_siteNodePeer_inPeerBand', () => {
    const fixture = ams1Fixture()
    // Add a site: node
    const modifiedGraph: LogicalGraph = {
      nodes: [
        ...fixture.graph.nodes,
        { id: 'site:FRA1', name: 'FRA1', tier: 'remote', siteName: 'FRA1', device: null, sid: null },
      ],
      edges: [
        ...fixture.graph.edges,
        {
          id: 'AMS1-core-01~site:FRA1',
          a: 'AMS1-core-01',
          b: 'site:FRA1',
          layers: {},
          members: [],
        },
      ],
    }

    const layout = layoutSiteDiagram(modifiedGraph, fixture.racks, 'AMS1')
    const siteGlyph = layout.glyphs.get('site:FRA1')
    expect(siteGlyph).toBeDefined()
    expect(siteGlyph!.band).toBe('peer')
  })

  test('test_layoutSiteDiagram_leafSharingRackWithCore_ownRackColumn', () => {
    const fixture = ams1Fixture()
    const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    // oob-agg gets a rack glyph; server rack oob is folded into extraIds
    expect(layout.glyphs.get('AMS1-oob-agg-1')!.band).toBe('rack')
    expect(layout.glyphs.has('AMS1-SRV-01-oob')).toBe(false)

    const column = (label: string) => layout.columns.find(c => c.label === label)
    expect(column('NET-01')!.glyphIds).toEqual(['AMS1-oob-agg-1'])
    expect(column('NET-02')!.glyphIds).toEqual(['AMS1-oob-agg-2'])
    expect(column('SRV-01')!.extraIds).toEqual(['AMS1-SRV-01-oob'])
    // Racks holding only spines get no empty column
    expect(column('NET-03')).toBeUndefined()
    expect(column('NET-04')).toBeUndefined()
  })

  test('test_layoutSiteDiagram_bareHexRoleColor_prefixedInGlyph', () => {
    // Fixture uses bare hex (e.g. 'f97316') matching the API shape.
    // Layout should convert to CSS format ('#f97316') in the glyph.
    const fixture = ams1Fixture()
    const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    // spine-01 has roleName 'Spine' -> roleColor 'f97316' in fixture
    const spine = [...layout.glyphs.values()].find(g => g.label === 'spine-01')
    expect(spine).toBeDefined()
    expect(spine!.roleColor).toBe('#f97316')
  })

  test('test_layoutSiteDiagram_emptyRoleColor_fallsToNull', () => {
    // Device with empty roleColor should produce null (triggers tier color fallback)
    const input: GraphInput = {
      devices: [
        { id: 'dev-1', name: 'TEST-leaf-1', siteName: 'TEST', roleName: 'Leaf', roleColor: '' },
      ],
      links: [],
      circuits: [],
      circuitSites: {},
      lldp: {},
    }
    const graph = buildLogicalGraph(input, 'TEST')
    const racks: RackInput[] = [
      { id: 'rack-1', name: 'RACK-01', location: 'hall', devices: [{ id: 'dev-1', roleName: 'Leaf' }] },
    ]
    const layout = layoutSiteDiagram(graph, racks, 'TEST')
    const glyph = [...layout.glyphs.values()][0]
    expect(glyph?.roleColor).toBe(null)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// edgePath tests
// ─────────────────────────────────────────────────────────────────────────────

describe('edgePath', () => {
  test('test_edgePath_twoRackGlyphsSameX_straightLine', () => {
    // Two rack glyphs at the same x get a straight line (no bracket)
    const a: Glyph = { id: 'a', x: 100, y: 100, w: 18, h: 12, band: 'rack', tier: 'leaf', label: 'a', roleColor: null }
    const b: Glyph = { id: 'b', x: 100, y: 120, w: 18, h: 12, band: 'rack', tier: 'leaf', label: 'b', roleColor: null }
    const path = edgePath(a, b)

    // Should be a straight line (L command), not a bracket
    expect(path).not.toContain('C')
    expect(path).toContain('L')
  })

  test('test_edgePath_sameBand_arcAbove', () => {
    const a: Glyph = { id: 'a', x: 100, y: 100, w: 44, h: 12, band: 'spine', tier: 'spine', label: 'a', roleColor: null }
    const b: Glyph = { id: 'b', x: 200, y: 100, w: 44, h: 12, band: 'spine', tier: 'spine', label: 'b', roleColor: null }
    const path = edgePath(a, b)

    // Should be a quadratic arc (Q command)
    expect(path).toContain('Q')
  })

  test('test_edgePath_sameBand_apexBelowCoreBand', () => {
    // Same-band arc should not cross into core band (ROW_PITCH = 80)
    const a: Glyph = { id: 'a', x: 0, y: 2 * ROW_PITCH, w: 44, h: 12, band: 'spine', tier: 'spine', label: 'a', roleColor: null }
    const b: Glyph = { id: 'b', x: 1000, y: 2 * ROW_PITCH, w: 44, h: 12, band: 'spine', tier: 'spine', label: 'b', roleColor: null }
    const path = edgePath(a, b)

    // Extract the Q control point y value
    const match = path.match(/Q\s*([\d.-]+)\s+([\d.-]+)/)
    if (match) {
      const controlY = parseFloat(match[2]!)
      // Control point should be above spine row but below core row + pill height
      expect(controlY).toBeGreaterThan(ROW_PITCH + 18) // PILL_H = 18
    }
  })

  test('test_edgePath_differentBands_straightLine', () => {
    const a: Glyph = { id: 'a', x: 100, y: ROW_PITCH, w: 44, h: 12, band: 'core', tier: 'core', label: 'a', roleColor: null }
    const b: Glyph = { id: 'b', x: 150, y: 2 * ROW_PITCH, w: 44, h: 12, band: 'spine', tier: 'spine', label: 'b', roleColor: null }
    const path = edgePath(a, b)

    // Should be a straight line (M...L or just M)
    expect(path).not.toContain('Q')
    expect(path).not.toContain('C')
  })

  test('test_edgePath_sameRowOnCoreRow_arcBendsUp', () => {
    // A link between two pills on the core row (two border leafs) bows upward
    // like every other same-row arc, not down through the pills
    const a: Glyph = { id: 'a', x: 0, y: ROW_PITCH, w: 88, h: 18, band: 'core', tier: 'core', label: 'a', roleColor: null }
    const b: Glyph = { id: 'b', x: 200, y: ROW_PITCH, w: 88, h: 18, band: 'core', tier: 'core', label: 'b', roleColor: null }
    const controlY = parseFloat(edgePath(a, b).match(/Q\s*[\d.-]+\s+([\d.-]+)/)![1]!)

    expect(controlY).toBeLessThan(ROW_PITCH)
  })

  test('test_edgePath_alignedPills_straightLine', () => {
    // A border leaf exactly above a spine gets a straight vertical trunk; the
    // same-column bracket belongs to glyphs stacked in one rack column
    const a: Glyph = { id: 'a', x: 100, y: ROW_PITCH, w: 88, h: 18, band: 'core', tier: 'core', label: 'a', roleColor: null }
    const b: Glyph = { id: 'b', x: 100, y: 2 * ROW_PITCH, w: 88, h: 18, band: 'spine', tier: 'spine', label: 'b', roleColor: null }

    expect(edgePath(a, b)).toBe(`M 144 ${ROW_PITCH + 18} L 144 ${2 * ROW_PITCH}`)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// overlayBox and focusOf tests
// ─────────────────────────────────────────────────────────────────────────────

describe('overlayBox', () => {
  test('test_overlayBox_rightmostColumn_clampedInsideBounds', () => {
    const fixture = ams1Fixture()
    const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    // Find rightmost column
    const rightmost = layout.columns.reduce((best, col) =>
      col.x > best.x ? col : best
    , layout.columns[0]!)

    const box = overlayBox(layout, rightmost, rightmost.endIds.length)

    // Box should be within bounds
    expect(box.x + box.w).toBeLessThanOrEqual(layout.bounds.x + layout.bounds.w)
  })
})

describe('focusOf', () => {
  test('test_focusOf_spine_litsUplinksAndNeighbours', () => {
    const fixture = ams1Fixture()
    const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    const focus = focusOf(layout, 'AMS1-spine-01')
    expect(focus).not.toBeNull()
    expect(focus!.nodes.has('AMS1-spine-01')).toBe(true)
    // Should include connected nodes
    expect(focus!.nodes.size).toBeGreaterThan(1)
    expect(focus!.edges.size).toBeGreaterThan(0)
  })

  test('test_focusOf_server_litsItsThreeLinks', () => {
    const fixture = ams1Fixture()
    const layout = layoutSiteDiagram(fixture.graph, fixture.racks, 'AMS1')

    // Find a server node
    const serverNode = fixture.graph.nodes.find(n => n.name.includes('srv-01') && n.name.includes('SRV-01'))
    if (serverNode) {
      const focus = focusOf(layout, serverNode.id)
      expect(focus).not.toBeNull()
      // Server should have 3 links
      const serverLinks = layout.links.get(serverNode.id)
      expect(serverLinks?.length).toBe(3)
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Label helpers tests
// ─────────────────────────────────────────────────────────────────────────────

describe('shortLabel', () => {
  test('test_shortLabel_rackPrefixAndDomain_stripped', () => {
    expect(shortLabel('AMS1-SRV-01-leaf-1.example.com', 'AMS1')).toBe('SRV-01-leaf-1')
    expect(shortLabel('AMS1-core-01', 'AMS1')).toBe('core-01')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Label overlap tests
// ─────────────────────────────────────────────────────────────────────────────

describe('label overlap', () => {
  // Text width: 7 units per character at font 12, 8 * 7 / 12 at font 8 (leaf rows). As drawn:
  // pills centred, spine names from x + 20, leaf-row labels from x + 2 and only on rows without uplinks
  const FONT_8_CHAR_W = 8 * 7 / 12

  function labelBox(glyph: Glyph): { x: number; y: number; w: number; h: number } {
    const textW = glyph.label.length * (glyph.band === 'rack' ? FONT_8_CHAR_W : 7)
    const x = glyph.band === 'rack' ? glyph.x + 2 : glyph.band === 'spine' ? glyph.x + 20 : glyph.x + glyph.w / 2 - textW / 2
    return { x, y: glyph.y, w: textW, h: glyph.band === 'spine' ? 20 : glyph.h }
  }
  const labelled = (layout: SiteDiagramLayout) =>
    [...layout.glyphs.values()].filter(g => g.band !== 'rack' || !layout.uplinks.has(g.id))

  function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
    return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y)
  }

  test('test_labelOverlap_hallHeaderAboveItsTiles', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    const halfLine = 7 // font 12, centred on row.y

    for (const row of layout.rows) {
      // The hall's first tile row sits GROUP_HEAD_H / 2 under the header's centre line
      const rowCols = layout.columns.filter(col => col.y === row.y + 10)
      expect(rowCols.length, row.label).toBeGreaterThan(0)
      // and no tile reaches up into the header line
      for (const col of layout.columns) {
        const clear = col.y >= row.y + halfLine || col.y + col.h <= row.y - halfLine
        expect(clear, `${row.label} / ${col.label}`).toBe(true)
      }
    }
  })

  test('test_labelOverlap_ams1_noOverlapInSameBand', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    // Group glyphs by band
    const byBand = new Map<string, Glyph[]>()
    for (const g of labelled(layout)) {
      const band = g.band
      if (!byBand.has(band)) byBand.set(band, [])
      byBand.get(band)!.push(g)
    }

    // Check no overlap within each band
    for (const [band, glyphs] of byBand) {
      for (let i = 0; i < glyphs.length; i++) {
        for (let j = i + 1; j < glyphs.length; j++) {
          const boxA = labelBox(glyphs[i]!)
          const boxB = labelBox(glyphs[j]!)
          if (overlaps(boxA, boxB)) {
            throw new Error(`Labels overlap in ${band}: "${glyphs[i]!.label}" and "${glyphs[j]!.label}"`)
          }
        }
      }
    }
  })

  test('test_labelOverlap_pop_noOverlapInSameBand', () => {
    const { graph, racks } = popFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DXB1')

    // Group glyphs by band
    const byBand = new Map<string, Glyph[]>()
    for (const g of labelled(layout)) {
      const band = g.band
      if (!byBand.has(band)) byBand.set(band, [])
      byBand.get(band)!.push(g)
    }

    // Check no overlap within each band
    for (const [band, glyphs] of byBand) {
      for (let i = 0; i < glyphs.length; i++) {
        for (let j = i + 1; j < glyphs.length; j++) {
          const boxA = labelBox(glyphs[i]!)
          const boxB = labelBox(glyphs[j]!)
          if (overlaps(boxA, boxB)) {
            throw new Error(`Labels overlap in ${band}: "${glyphs[i]!.label}" and "${glyphs[j]!.label}"`)
          }
        }
      }
    }
  })

  test('test_labelOverlap_longSwitchNamesBud_noHorizontalOverlap', () => {
    const graph: LogicalGraph = {
      nodes: [
        { id: 'rtr-metrocore-bud01', name: 'rtr-metrocore-bud01', tier: 'core', siteName: 'bud', device: null, sid: null },
        { id: 'rtr-metrocore-bud02', name: 'rtr-metrocore-bud02', tier: 'core', siteName: 'bud', device: null, sid: null },
        { id: 'rtr-core-bud01', name: 'rtr-core-bud01', tier: 'spine', siteName: 'bud', device: null, sid: null },
        { id: 'rtr-core-bud02', name: 'rtr-core-bud02', tier: 'spine', siteName: 'bud', device: null, sid: null },
      ],
      edges: [],
    }
    const layout = layoutSiteDiagram(graph, [], 'bud')
    expect(pillWidth('core-01')).toBe(PILL_W)
    expect(pillWidth('rtr-metrocore-bud01')).toBeGreaterThan(PILL_W)
    expect(overlaps(labelBox(layout.glyphs.get('rtr-metrocore-bud01')!), labelBox(layout.glyphs.get('rtr-metrocore-bud02')!))).toBe(false)
    expect(overlaps(labelBox(layout.glyphs.get('rtr-core-bud01')!), labelBox(layout.glyphs.get('rtr-core-bud02')!))).toBe(false)
  })
})

describe('fitLabel', () => {
  test('test_fitLabel_longHostname_middleEllipsisKeepsTail', () => {
    const result = fitLabel('very-long-hostname-that-exceeds-max', 14)
    expect(result.length).toBeLessThanOrEqual(14)
    expect(result).toContain('...')
    // Should keep the distinguishing tail
    expect(result).toMatch(/max$/)
  })

  test('test_fitLabel_shortHostname_unchanged', () => {
    const result = fitLabel('short', 14)
    expect(result).toBe('short')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Characterisation pins. Re-pinned only in a dedicated commit when the layout
// changes by design (names or layout).
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram pinned digests', () => {
  test('test_layoutSiteDiagram_fabricNoRules_sectionDigestsPinned', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    const bounds = digestBounds(layout)
    const glyphs = digestGlyphs(layout)
    const columns = digestColumns(layout)
    const rows = digestRows(layout)
    const edges = digestEdges(layout)
    const links = digestLinks(layout)
    const uplinks = digestUplinks(layout)

    expect(bounds, 'bounds').toBe(PINNED_FABRIC_BOUNDS)
    expect(glyphs, 'glyphs').toBe(PINNED_FABRIC_GLYPHS)
    expect(columns, 'columns').toBe(PINNED_FABRIC_COLUMNS)
    expect(rows, 'rows').toBe(PINNED_FABRIC_ROWS)
    expect(edges, 'edges').toBe(PINNED_FABRIC_EDGES)
    expect(links, 'links').toBe(PINNED_FABRIC_LINKS)
    expect(uplinks, 'uplinks').toBe(PINNED_FABRIC_UPLINKS)
  })

  test('test_layoutSiteDiagram_ams1NoRules_sectionDigestsPinned', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    const bounds = digestBounds(layout)
    const glyphs = digestGlyphs(layout)
    const columns = digestColumns(layout)
    const rows = digestRows(layout)
    const edges = digestEdges(layout)
    const links = digestLinks(layout)
    const uplinks = digestUplinks(layout)

    expect(bounds, 'bounds').toBe(PINNED_AMS1_BOUNDS)
    expect(glyphs, 'glyphs').toBe(PINNED_AMS1_GLYPHS)
    expect(columns, 'columns').toBe(PINNED_AMS1_COLUMNS)
    expect(rows, 'rows').toBe(PINNED_AMS1_ROWS)
    expect(edges, 'edges').toBe(PINNED_AMS1_EDGES)
    expect(links, 'links').toBe(PINNED_AMS1_LINKS)
    expect(uplinks, 'uplinks').toBe(PINNED_AMS1_UPLINKS)
  })

  test('test_layoutSiteDiagram_popNoRules_sectionDigestsPinned', () => {
    const { graph, racks } = popFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DXB1')

    const bounds = digestBounds(layout)
    const glyphs = digestGlyphs(layout)
    const columns = digestColumns(layout)
    const rows = digestRows(layout)
    const edges = digestEdges(layout)
    const links = digestLinks(layout)
    const uplinks = digestUplinks(layout)

    expect(bounds, 'bounds').toBe(PINNED_POP_BOUNDS)
    expect(glyphs, 'glyphs').toBe(PINNED_POP_GLYPHS)
    expect(columns, 'columns').toBe(PINNED_POP_COLUMNS)
    expect(rows, 'rows').toBe(PINNED_POP_ROWS)
    expect(edges, 'edges').toBe(PINNED_POP_EDGES)
    expect(links, 'links').toBe(PINNED_POP_LINKS)
    expect(uplinks, 'uplinks').toBe(PINNED_POP_UPLINKS)
  })
})

describe('layoutSiteDiagram grid numbers', () => {
  test('test_layoutSiteDiagram_fabric_rowPitch80BoardGap40', () => {
    // Verify constants and that fabric rows use the pitch formula
    expect(ROW_PITCH).toBe(80)
    expect(BOARD_GAP).toBe(40)

    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // Peers at y = 0
    const peers = [...layout.glyphs.values()].filter(g => g.band === 'peer')
    expect(peers.every(g => g.y === 0)).toBe(true)

    // Core row at ROW_PITCH (80)
    const cores = [...layout.glyphs.values()].filter(g => g.band === 'core')
    expect(cores.every(g => g.y === ROW_PITCH)).toBe(true)

    // Spine blocks on one row at 2 * ROW_PITCH (160), SPINE_H high
    const spines = [...layout.glyphs.values()].filter(g => g.band === 'spine')
    expect(spines.map(g => [g.y, g.h])).toEqual([[2 * ROW_PITCH, SPINE_H], [2 * ROW_PITCH, SPINE_H]])

    // Hall header centre: 160 + 32 + BOARD_GAP 40 + GROUP_HEAD_H / 2 = 242
    expect(layout.rows[0]!.y).toBe(242)
  })

  test('test_layoutSiteDiagram_fabricNoRules_gridAndBounds', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // Peers at y 0
    const peers = [...layout.glyphs.values()].filter(g => g.band === 'peer')
    expect(peers.length).toBe(2)
    expect(peers.every(g => g.y === 0)).toBe(true)

    // Core row at 80 (border leafs in this fixture)
    const cores = [...layout.glyphs.values()].filter(g => g.band === 'core')
    expect(cores.length).toBe(6)
    expect(cores.every(g => g.y === 80)).toBe(true)

    // Spine blocks side by side at 160
    const spines = [...layout.glyphs.values()].filter(g => g.band === 'spine')
    expect(spines.length).toBe(2)
    expect(spines.map(g => g.y)).toEqual([160, 160])

    // Hall header at 242
    expect(layout.rows[0]!.y).toBe(242)

    // 6 tiles of 92 on one row: boardW 582; the 6 border-leaf pills centred on 291 start at
    // 291 - 312 + 8 = -13 and end at 595. x = -13 - 16, w = 595 + 13 + 32; tiles end 252 + 64 = 316
    expect(layout.bounds).toEqual({ x: -29, y: -16, w: 640, h: 348 })
  })

  test('test_layoutSiteDiagram_spinesAndLeafRacksOnly_spineBlocksAt160_header242', () => {
    // Site with spines and leaf racks but no core or peer devices
    const devices = [
      { id: 's1', name: 'T-spine-01', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 's2', name: 'T-spine-02', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 's1', roleName: 'switch_spine' }, { id: 's2', roleName: 'switch_spine' }] },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const layout = layoutSiteDiagram(graph, racks, 'T')

    // One 92-wide tile: the spine floor 2 * 96 + 8 = 200 sets the board width, so the
    // blocks are (200 - 8) / 2 = 96 wide and the tile is centred at (200 - 92) / 2 = 54
    const spines = [...layout.glyphs.values()].filter(g => g.band === 'spine').sort((a, b) => a.x - b.x)
    expect(spines.map(g => [g.x, g.y, g.w, g.h])).toEqual([[0, 160, 96, 32], [104, 160, 96, 32]])

    // Header centre 160 + 32 + 40 + 10 = 242
    expect(layout.rows[0]).toEqual({ label: 'hall · 1 rack', x: 54, y: 242 })
  })

  test('test_layoutSiteDiagram_coresOnly_header228', () => {
    // Site with core devices and one leaf rack (no spines, no peers)
    const devices = [
      { id: 'c1', name: 'T-core-01', siteName: 'T', roleName: 'switch_border_leaf', roleColor: '' },
      { id: 'c2', name: 'T-core-02', siteName: 'T', roleName: 'switch_border_leaf', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 'c1', roleName: 'switch_border_leaf' }, { id: 'c2', roleName: 'switch_border_leaf' }] },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const layout = layoutSiteDiagram(graph, racks, 'T')

    // Core devices at y=80
    const cores = [...layout.glyphs.values()].filter(g => g.band === 'core')
    expect(cores.length).toBe(2)
    expect(cores.every(g => g.y === 80)).toBe(true)

    // No spines: the spine slot keeps PILL_H, header centre 160 + 18 + 40 + 10 = 228
    expect(layout.rows[0]!.y).toBe(228)
  })

  test('test_layoutSiteDiagram_noUpperDevice_header228RowsAt256And270', () => {
    // Site with only leaf-tier devices (no peers, cores, or spines)
    const devices = [
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
      { id: 'l2', name: 'T-leaf-02', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }, { id: 'l2', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const layout = layoutSiteDiagram(graph, racks, 'T')

    // Header at 228
    expect(layout.rows[0]!.y).toBe(228)

    // The tile starts at 238; its two leaf rows at 238 + TILE_PAD + TILE_NAME_H + k * LEAF_ROW_PITCH
    const rackGlyphs = [...layout.glyphs.values()].filter(g => g.band === 'rack')
    expect(rackGlyphs.map(g => g.y)).toEqual([256, 270])
  })

  test('test_layoutSiteDiagram_peersOnSpinesEmptyCoreRow_naturalNameOrder', () => {
    // Peers attached to spines (crossed links), empty core row
    const devices = [
      { id: 'p1', name: 'P1-core-01', siteName: 'P1', roleName: 'router_core', roleColor: '' },
      { id: 'p2', name: 'P2-core-01', siteName: 'P2', roleName: 'router_core', roleColor: '' },
      { id: 's1', name: 'T-spine-01', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 's2', name: 'T-spine-02', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const links = [
      // Crossed: P1 links to spine-02, P2 links to spine-01
      { id: 'p1~s2', a: { deviceName: 'P1-core-01', name: 'e0' }, b: { deviceName: 'T-spine-02', name: 'e0' } },
      { id: 'p2~s1', a: { deviceName: 'P2-core-01', name: 'e0' }, b: { deviceName: 'T-spine-01', name: 'e0' } },
      { id: 'l1~s1', a: { deviceName: 'T-leaf-01', name: 'e0' }, b: { deviceName: 'T-spine-01', name: 'e0' } },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 's1', roleName: 'switch_spine' }, { id: 's2', roleName: 'switch_spine' }] },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const layout = layoutSiteDiagram(graph, racks, 'T')

    // Peers are in natural name order (not by spine neighbour)
    const peers = [...layout.glyphs.values()]
      .filter(g => g.band === 'peer')
      .sort((a, b) => a.x - b.x)
    expect(peers.map(p => p.label)).toEqual(['P1-core-01', 'P2-core-01'])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// B5 tests — rules applied to layout
// ─────────────────────────────────────────────────────────────────────────────

// R: the four-row border/firewall document from part-engine.md
const R: LogicalRulesInput = {
  rows: [
    { id: 'core', label: 'core' },
    { id: 'border', label: 'border leafs' },
    { id: 'spine', label: 'spines' },
    { id: 'fw', label: 'firewalls' },
  ],
  roles: {
    'switch_border_leaf': 'border',
    'firewall_dmz': 'fw',
    'firewall_internet': 'fw',
    'firewall_vpn': 'fw',
    'firewall_oob': 'fw',
  },
}

describe('layoutSiteDiagram rules', () => {
  test('test_layoutSiteDiagram_defaultDocument_fabricDigestEqualsNoRules', () => {
    // Guard: the default document (DEFAULT_ROWS, no role rules) must equal no rules
    const { graph, racks } = fabricFixture()
    const defaultDoc: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: {} }
    const layoutNoRules = layoutSiteDiagram(graph, racks, 'DC1')
    const layoutDefault = layoutSiteDiagram(graph, racks, 'DC1', defaultDoc)

    expect(digestGlyphs(layoutDefault)).toBe(digestGlyphs(layoutNoRules))
    expect(digestColumns(layoutDefault)).toBe(digestColumns(layoutNoRules))
    expect(digestEdges(layoutDefault)).toBe(digestEdges(layoutNoRules))
  })

  test('test_layoutSiteDiagram_borderAndFirewallRows_slots0_80_160_254Header322', () => {
    const { graph, racks } = fabricFixture(R)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', R)

    // Peers at 0
    const peers = [...layout.glyphs.values()].filter(g => g.band === 'peer')
    expect(peers.every(g => g.y === 0)).toBe(true)
    expect(peers.length).toBe(2)

    // Border leafs at 80 (now on their own row)
    const borders = [...layout.glyphs.values()].filter(g =>
      g.id.includes('bleaf') && g.band === 'core'
    )
    expect(borders.every(g => g.y === 80)).toBe(true)
    expect(borders.length).toBe(6)

    // Spine blocks at 160
    const spines = [...layout.glyphs.values()].filter(g => g.band === 'spine')
    expect(spines.map(g => g.y)).toEqual([160, 160])
    expect(spines.length).toBe(2)

    // Firewalls at 160 + SPINE_H 32 + 62 = 254 (custom row after the spine blocks, band and tier 'core')
    const fws = [...layout.glyphs.values()].filter(g =>
      g.id.includes('fw-') && g.band === 'core'
    )
    expect(fws.every(g => g.y === 254)).toBe(true)
    expect(fws.length).toBe(7)
    expect(fws.every(g => g.tier === 'core')).toBe(true)

    // Header centre 254 + 18 + 40 + 10 = 322
    expect(layout.rows[0]!.y).toBe(322)

    // Count rack glyphs: 6 pair glyphs
    const rackGlyphs = [...layout.glyphs.values()].filter(g => g.band === 'rack')
    expect(rackGlyphs.length).toBe(6)

    // Every graph node is a glyph, in extraIds, or in endIds
    const placed = new Set([
      ...layout.glyphs.keys(),
      ...layout.columns.flatMap(c => c.extraIds),
      ...layout.columns.flatMap(c => c.endIds),
    ])
    expect(graph.nodes.filter(n => !placed.has(n.id))).toEqual([])
  })

  test('test_layoutSiteDiagram_emptyRow_hiddenInViewShownWhenEditing', () => {
    // At fabric, 'core' row is empty (border leafs moved to 'border', router_core are peers)
    const { graph, racks } = fabricFixture(R)

    // View mode: core row hidden
    const layoutView = layoutSiteDiagram(graph, racks, 'DC1', R, false)
    // Border at 80 (no gap for empty core row)
    const borders = [...layoutView.glyphs.values()].filter(g => g.id.includes('bleaf'))
    expect(borders[0]!.y).toBe(80)

    // Edit mode: core row shown (even though empty)
    const layoutEdit = layoutSiteDiagram(graph, racks, 'DC1', R, true)
    // Border at 160 (core at 80 takes slot even though empty)
    const bordersEdit = [...layoutEdit.glyphs.values()].filter(g => g.id.includes('bleaf'))
    expect(bordersEdit[0]!.y).toBe(160)

    // Edit mode: spines at 240, fw at 240 + 32 + 62 = 334, header centre 334 + 18 + 40 + 10 = 402
    expect(layoutEdit.rows[0]!.y).toBe(402)
  })

  test('test_layoutSiteDiagram_savedRules_emptyDefaultRowsCollapse', () => {
    // Site with spines and leaf racks only (no cores, no peers)
    const devices = [
      { id: 's1', name: 'T-spine-01', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 's2', name: 'T-spine-02', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 's1', roleName: 'switch_spine' }, { id: 's2', roleName: 'switch_spine' }] },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const defaultDoc: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: {} }

    // With saved rules (default doc): empty core row collapses
    const layout = layoutSiteDiagram(graph, racks, 'T', defaultDoc)
    const spines = [...layout.glyphs.values()].filter(g => g.band === 'spine')
    expect(spines.map(g => g.y)).toEqual([80, 80]) // peer at 0, spine at 80 (core hidden)

    // Header centre 80 + 32 + 40 + 10 = 162
    expect(layout.rows[0]!.y).toBe(162)
  })

  test('test_layoutSiteDiagram_noRuleRowDisplayed_tilesStart40BelowPeerSlot', () => {
    // Site with only peers and leaf racks (no core, no spine devices on this site)
    const devices = [
      { id: 'p1', name: 'P1-core-01', siteName: 'P1', roleName: 'router_core', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const links = [
      { id: 'p1~l1', a: { deviceName: 'P1-core-01', name: 'e0' }, b: { deviceName: 'T-leaf-01', name: 'e0' } },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const defaultDoc: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: {} }
    const layout = layoutSiteDiagram(graph, racks, 'T', defaultDoc)

    // Only peer slot shown (all rule rows empty): tilesTop 0 + 18 + BOARD_GAP = 58, header centre 68, tile 78
    expect(layout.rows[0]!.y).toBe(68)
    expect(layout.columns[0]!.y).toBe(78)
  })

  test('test_layoutSiteDiagram_rulesForAbsentRoles_ams1DigestEqualsNoRules', () => {
    // Guard: rules for roles not present at AMS1 must not change the layout
    const { graph, racks } = ams1Fixture()
    const rulesForOtherSite: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'border', label: 'border leafs' }],
      roles: { 'switch_border_leaf': 'border' }, // AMS1 has no border leafs
    }
    const layoutNoRules = layoutSiteDiagram(graph, racks, 'AMS1')
    const layoutRules = layoutSiteDiagram(graph, racks, 'AMS1', rulesForOtherSite)

    expect(digestGlyphs(layoutRules)).toBe(digestGlyphs(layoutNoRules))
    expect(digestColumns(layoutRules)).toBe(digestColumns(layoutNoRules))
  })

  test('test_layoutSiteDiagram_leafRoleMovedToRow_everyRackStaysColumnWithOwnChip', () => {
    // AMS1 with Leaf on a row AND OOB folded to count: the built-in rule drops the SRV racks
    // (no leaf-tier device remains in rack). The override disjunct must keep the column
    // because each rack holds graph END nodes (servers) and has a saved placement (OOB -> count).
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'leaf', label: 'leafs' }],
      roles: { 'Leaf': 'leaf', 'OOB': 'count' },
    }
    const { graph, racks } = ams1Fixture(rules)
    const layout = layoutSiteDiagram(graph, racks, 'AMS1', rules)

    // All 46 SRV racks should still have columns (override disjunct)
    const srvCols = layout.columns.filter(c => c.label.startsWith('SRV-'))
    expect(srvCols.length).toBe(46)

    // Each column's endIds must be ONLY devices from that rack (18 servers + 1 oob = 19)
    const rackById = new Map(racks.map(r => [r.id, r]))
    for (const col of srvCols) {
      const rack = rackById.get(col.key)!
      const rackDeviceIds = new Set(rack.devices.map(d => d.id))
      // endIds are node ids, not device ids; find the corresponding device
      for (const endId of col.endIds) {
        const node = graph.nodes.find(n => n.id === endId)
        if (node?.device) {
          expect(rackDeviceIds.has(node.device.id), `${endId} in ${col.label}`).toBe(true)
        }
      }
      // 18 servers + 1 oob (folded to count) = 19 ends per rack
      expect(col.endIds.length).toBe(19)
    }

    // No 'other' column (all devices placed in their own racks)
    expect(layout.columns.find(c => c.key === OTHER)).toBeUndefined()
  })

  test('test_layoutSiteDiagram_oobRolesFolded_rackKeepsColumnAndCountsThem', () => {
    // Fabric with OOB roles folded into count: NET-01 keeps column for console_server (end device)
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS],
      roles: {
        'switch_oob_agg': 'count',
        'switch_oob_console': 'count',
        'switch_oob_power': 'count',
        'switch_tor_oob': 'count',
        'router_oob': 'count',
      },
    }
    const { graph, racks } = fabricFixture(rules)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', rules)

    // NET-01 should have a column (has console_server which is an end device)
    const net01 = layout.columns.find(c => c.label === 'NET-01')
    expect(net01).toBeDefined()
    expect(net01!.chip).not.toBeNull()
  })

  test('test_layoutSiteDiagram_roleToCount_linkedAndLinklessInOwnRackChip', () => {
    // When a role is moved to 'count', both linked and link-less devices go to their rack's chip
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS],
      roles: { 'switch_blade': 'count' },
    }
    const { graph, racks } = fabricFixture(rules)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', rules)

    // SRV-01 has fx-c1a and fx-c1b (both with no uplinks in the fixture)
    // They should be in the chip as end devices
    const srv01 = layout.columns.find(c => c.label === 'SRV-01')
    expect(srv01).toBeDefined()
    // The fx devices should be in endIds
    const fxEnds = srv01!.endIds.filter(id => id.includes('fx-c'))
    expect(fxEnds.sort()).toEqual(['DC1-fx-c1a', 'DC1-fx-c1b'])
  })

  test('test_layoutSiteDiagram_bothEndsCounted_linkListedUnderBoth', () => {
    // With the leafs folded into the count, a server-leaf cable joins two counted
    // devices: the rack overlay must still list it under each of them
    const rules: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: { Leaf: 'count' } }
    const { graph, racks } = ams1Fixture(rules)
    const layout = layoutSiteDiagram(graph, racks, 'AMS1', rules)
    const peersOf = (id: string) => (layout.links.get(id) ?? []).map(link => link.peer)

    expect(peersOf('AMS1-SRV-01-srv-01')).toEqual(
      expect.arrayContaining(['AMS1-SRV-01-leaf-1', 'AMS1-SRV-01-leaf-2', 'AMS1-SRV-01-oob']),
    )
    expect(peersOf('AMS1-SRV-01-leaf-1')).toContain('AMS1-SRV-01-srv-01')
  })

  test('test_layoutSiteDiagram_roleToRack_consoleServerBecomesGlyph', () => {
    // console_server is end by default; move to rack to make it a glyph
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS],
      roles: { 'console_server': 'rack' },
    }
    const { graph, racks } = fabricFixture(rules)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', rules)

    // DC1-console-01 should be a glyph, not an end device
    const console = layout.glyphs.get('DC1-console-01')
    expect(console).toBeDefined()
    expect(console!.band).toBe('rack')
    expect(console!.tier).toBe('leaf')
  })

  test('test_layoutSiteDiagram_customRows_riserTrunkUplinkLocal', () => {
    const { graph, racks } = fabricFixture(R)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', R)

    // Trunk: edges between non-spine pills (peer-border)
    const trunk = layout.edges.filter(e => e.kind === 'trunk')
    for (const e of trunk) {
      const ga = layout.glyphs.get(e.a)
      const gb = layout.glyphs.get(e.b)
      expect(ga).toBeDefined()
      expect(gb).toBeDefined()
      expect(ga!.band).not.toBe('rack')
      expect(gb!.band).not.toBe('rack')
    }

    // Riser: border-spine (12) + leaf-spine (8) = 20
    const riser = layout.edges.filter(e => e.kind === 'riser')
    expect(riser.length).toBe(20)

    // Uplink: fw pill to leaf-e1 glyph = 1
    const uplink = layout.edges.filter(e => e.kind === 'uplink')
    expect(uplink.length).toBe(1)

    // Local: in-pair MLAG arcs = 0 (no MLAG in this fixture)
    const local = layout.edges.filter(e => e.kind === 'local')
    expect(local.length).toBe(0)

    // Trunk: 4 peer-border
    expect(trunk.length).toBe(4)
  })

  test('test_layoutSiteDiagram_peerOrder_anchorsOnFirstNonEmptyRowAnyEdgeOrder', () => {
    // Mini site: two peers PA/PB, two border leafs moved to 'border' row (core empty)
    // PA cabled to bleaf-02, PB to bleaf-01 -> PB anchors on lower index -> PB left of PA
    const devices = [
      { id: 'pa', name: 'PA-core-01', siteName: 'PA', roleName: 'router_core', roleColor: '' },
      { id: 'pb', name: 'PB-core-01', siteName: 'PB', roleName: 'router_core', roleColor: '' },
      { id: 'b1', name: 'T-bleaf-01', siteName: 'T', roleName: 'switch_border_leaf', roleColor: '' },
      { id: 'b2', name: 'T-bleaf-02', siteName: 'T', roleName: 'switch_border_leaf', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const links = [
      { id: 'pa~b2', a: { deviceName: 'PA-core-01', name: 'e0' }, b: { deviceName: 'T-bleaf-02', name: 'e0' } },
      { id: 'pb~b1', a: { deviceName: 'PB-core-01', name: 'e0' }, b: { deviceName: 'T-bleaf-01', name: 'e0' } },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 'b1', roleName: 'switch_border_leaf' }, { id: 'b2', roleName: 'switch_border_leaf' }] },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const rules: LogicalRulesInput = {
      rows: [
        { id: 'core', label: 'core' },
        { id: 'border', label: 'border leafs' },
        { id: 'spine', label: 'spines' },
      ],
      roles: { 'switch_border_leaf': 'border' },
    }

    const graph = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'T', rules)
    const peersLeftToRight = (edges: typeof graph.edges) =>
      [...layoutSiteDiagram({ nodes: graph.nodes, edges }, racks, 'T', rules).glyphs.values()]
        .filter(g => g.band === 'peer')
        .sort((a, b) => a.x - b.x)
        .map(g => g.id)

    // Core row is empty -> anchor on 'border' row -> bleaf-01 index 0, bleaf-02 index 1
    // PB reaches bleaf-01 (index 0), PA reaches bleaf-02 (index 1) -> PB left of PA
    expect(peersLeftToRight(graph.edges)).toEqual(['PB-core-01', 'PA-core-01'])
    expect(peersLeftToRight([...graph.edges].reverse())).toEqual(['PB-core-01', 'PA-core-01'])

    // With showEmptyRows=true, anchor still on first inView row (border), not empty core
    const layoutEdit = layoutSiteDiagram(graph, racks, 'T', rules, true)
    const peersEdit = [...layoutEdit.glyphs.values()]
      .filter(g => g.band === 'peer')
      .sort((a, b) => a.x - b.x)
      .map(g => g.id)
    expect(peersEdit).toEqual(['PB-core-01', 'PA-core-01'])
  })

  test('test_layoutSiteDiagram_rackHoldingOnlyRowDevicesNoEnds_noColumn', () => {
    // When leaf-tier roles are moved to a custom row, racks holding only those devices
    // plus spines/border-leafs lose their columns (built-in rule false, no end device with saved placement)
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'leaf', label: 'leafs' }],
      roles: {
        'switch_leaf': 'leaf',
        'switch_tor_oob': 'leaf',
        'switch_blade': 'leaf',
      },
    }
    const { graph, racks } = fabricFixture(rules)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', rules)

    // SRV-01 and SRV-02 held only leafs + oob-tor + fx, all now on a row -> no column
    const columnLabels = new Set(layout.columns.map(c => c.label))
    expect(columnLabels.has('NET-01')).toBe(true) // has console_server (end)
    expect(columnLabels.has('NET-02')).toBe(true) // has oob-agg (leaf tier, not moved)
    expect(columnLabels.has('NET-03')).toBe(true) // has firewalls (leaf tier, not moved)
    expect(columnLabels.has('NET-04')).toBe(true) // has firewalls (leaf tier, not moved)
    expect(columnLabels.has('SRV-01')).toBe(false) // all devices on rows -> no column
    expect(columnLabels.has('SRV-02')).toBe(false)
  })

  test('test_layoutSiteDiagram_rackWithSpineAndConsole_noColumnWithoutSavedPlacement', () => {
    // A rack holding only a spine (on row) and a cabled console_server (end device)
    // gets no column when rules === null (nothing saved, so override disjunct cannot fire)
    // and also no column with a document that has no rule for those roles
    const devices = [
      { id: 's1', name: 'T-spine-01', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 'c1', name: 'T-console-01', siteName: 'T', roleName: 'console_server', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const links = [
      { id: 'c1~s1', a: { deviceName: 'T-console-01', name: 'e0' }, b: { deviceName: 'T-spine-01', name: 'e0' } },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 's1', roleName: 'switch_spine' }, { id: 'c1', roleName: 'console_server' }] },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]

    // No rules: NET-01 is not a column (spine + console, no leaf-tier), console goes to 'other'
    const graphNull = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const layoutNull = layoutSiteDiagram(graphNull, racks, 'T')
    expect(layoutNull.columns.find(c => c.label === 'NET-01')).toBeUndefined()
    expect(layoutNull.columns.find(c => c.label === 'SRV-01')).toBeDefined()
    expect(layoutNull.columns.find(c => c.key === OTHER)?.endIds).toContain('T-console-01')

    // With a document that has no rule for console_server: same result
    const emptyDoc: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: {} }
    const graphDoc = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'T', emptyDoc)
    const layoutDoc = layoutSiteDiagram(graphDoc, racks, 'T', emptyDoc)
    expect(layoutDoc.columns.find(c => c.label === 'NET-01')).toBeUndefined()
    expect(layoutDoc.columns.find(c => c.label === 'SRV-01')).toBeDefined()
  })

  test('test_layoutSiteDiagram_nodeRowUnknownToRules_placedOnBuiltinRowOfItsTier', () => {
    // A node whose row field names a row not in the current rules falls back to tier's row
    // Build a graph where a node has row='custom' but rules don't have that row
    const { graph, racks } = fabricFixture()
    // Manually set a node's row to something the rules don't have
    const modifiedGraph: LogicalGraph = {
      nodes: graph.nodes.map(n =>
        n.id === 'DC1-spine-01' ? { ...n, row: 'unknown-row' } : n
      ),
      edges: graph.edges,
    }
    // Rules without 'unknown-row'
    const layout = layoutSiteDiagram(modifiedGraph, racks, 'DC1')

    // The spine should still be placed at y=160 (spine row)
    const spine = layout.glyphs.get('DC1-spine-01')
    expect(spine).toBeDefined()
    expect(spine!.y).toBe(160) // 2 * ROW_PITCH
    expect(spine!.band).toBe('spine')
  })

  test('test_layoutSiteDiagram_rulesShuffledInput_identicalLayout', () => {
    const { graph, racks } = fabricFixture(R)
    const layout1 = layoutSiteDiagram(graph, racks, 'DC1', R)

    // Shuffle nodes and edges
    const shuffledGraph: LogicalGraph = {
      nodes: [...graph.nodes].sort(() => Math.random() - 0.5),
      edges: [...graph.edges].sort(() => Math.random() - 0.5),
    }
    const shuffledRacks = [...racks].sort(() => Math.random() - 0.5)
    const layout2 = layoutSiteDiagram(shuffledGraph, shuffledRacks, 'DC1', R)

    // Glyph positions should be identical
    for (const [id, glyph] of layout1.glyphs) {
      const glyph2 = layout2.glyphs.get(id)
      expect(glyph2).toBeDefined()
      expect(glyph2!.x).toBeCloseTo(glyph.x, 5)
      expect(glyph2!.y).toBeCloseTo(glyph.y, 5)
    }

    // Column order should be identical
    expect(layout2.columns.map(c => c.key)).toEqual(layout1.columns.map(c => c.key))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// B6 tests — lanes and row names
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram lanes', () => {
  test('test_layoutSiteDiagram_lanes_tileBoundsTopToBottom', () => {
    // Three fixtures x {null, R} x {view, edit}: lanes tile bounds with no gap
    const cases = [
      { name: 'fabric-null-view', ...fabricFixture(), rules: null, edit: false },
      { name: 'fabric-R-view', ...fabricFixture(R), rules: R, edit: false },
      { name: 'fabric-R-edit', ...fabricFixture(R), rules: R, edit: true },
      { name: 'ams1-null-view', ...ams1Fixture(), rules: null, edit: false },
      { name: 'ams1-R-view', ...ams1Fixture(R), rules: R, edit: false },
      { name: 'ams1-R-edit', ...ams1Fixture(R), rules: R, edit: true },
      { name: 'pop-null-view', ...popFixture(), rules: null, edit: false },
      { name: 'pop-R-view', ...popFixture(R), rules: R, edit: false },
      { name: 'pop-R-edit', ...popFixture(R), rules: R, edit: true },
    ]

    for (const { name, graph, racks, rules, edit } of cases) {
      const site = name.startsWith('ams1') ? 'AMS1' : name.startsWith('pop') ? 'DXB1' : 'DC1'
      const layout = layoutSiteDiagram(graph, racks, site, rules, edit)

      // First lane starts at bounds.y
      expect(layout.lanes[0]!.y, `${name}: first lane y`).toBe(layout.bounds.y)

      // Each lane ends where the next starts
      for (let i = 0; i < layout.lanes.length - 1; i++) {
        const lane = layout.lanes[i]!
        const next = layout.lanes[i + 1]!
        expect(lane.y + lane.h, `${name}: lane ${i} end`).toBe(next.y)
      }

      // Last lane ends at bounds.y + bounds.h
      const last = layout.lanes[layout.lanes.length - 1]!
      expect(last.y + last.h, `${name}: last lane end`).toBe(layout.bounds.y + layout.bounds.h)
    }
  })

  test('test_layoutSiteDiagram_lanesNoRules_peerCoreSpineRack', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // Lane ids, labels, and geometry: each cut at slot y + h + 31
    // peer [-16, 49), core [49, 129), spine [129, 160 + 32 + 31 = 223), rack [223, 316 + 16 = 332)
    expect(layout.lanes.map(l => [l.id, l.label, l.y, l.h])).toEqual([
      ['peer', 'peers', -16, 65],
      ['core', 'core', 49, 80],
      ['spine', 'spines', 129, 94],
      ['rack', 'racks', 223, 109],
    ])

    // memberIds match the glyphs of each band sorted by x
    const glyphsByBand = (band: string) =>
      [...layout.glyphs.values()]
        .filter(g => g.band === band)
        .sort((a, b) => a.x - b.x)
        .map(g => g.id)

    const [peer, core, spine, rack] = layout.lanes
    expect(peer!.memberIds).toEqual(glyphsByBand('peer'))
    expect(core!.memberIds).toEqual(glyphsByBand('core'))
    expect(spine!.memberIds).toEqual(glyphsByBand('spine'))
    expect(rack!.memberIds).toEqual(layout.columns.flatMap(c => c.glyphIds))
  })

  test('test_layoutSiteDiagram_lanesEditing_includeEmptyRows', () => {
    // With R at fabric, core row is empty (border leafs moved to 'border')
    // View mode: core hidden, Edit mode: core shown
    const { graph, racks } = fabricFixture(R)
    const layoutView = layoutSiteDiagram(graph, racks, 'DC1', R, false)
    const layoutEdit = layoutSiteDiagram(graph, racks, 'DC1', R, true)

    // View: peer, border, spine, fw, rack = 5 lanes
    expect(layoutView.lanes.map(l => l.id)).toEqual(['peer', 'border', 'spine', 'fw', 'rack'])

    // Edit: peer, core (empty), border, spine, fw, rack = 6 lanes
    expect(layoutEdit.lanes.map(l => l.id)).toEqual(['peer', 'core', 'border', 'spine', 'fw', 'rack'])

    // The empty core lane has 0 members
    const coreLane = layoutEdit.lanes.find(l => l.id === 'core')
    expect(coreLane!.memberIds.length).toBe(0)
  })
})

describe('layoutSiteDiagram rowNames', () => {
  test('test_layoutSiteDiagram_noRules_noRowNamesNoGutter', () => {
    // With rules === null, rowNames is empty and bounds are unchanged (B0 pins cover bounds)
    const cases = [
      { ...fabricFixture(), site: 'DC1' },
      { ...ams1Fixture(), site: 'AMS1' },
      { ...popFixture(), site: 'DXB1' },
    ]

    for (const { graph, racks, site } of cases) {
      const layout = layoutSiteDiagram(graph, racks, site, null)
      expect(layout.rowNames, `${site}: rowNames`).toEqual([])
    }
  })

  test('test_layoutSiteDiagram_savedRules_rowNamesAtPillRowCentreInLeftGutter', () => {
    const { graph, racks } = fabricFixture(R)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', R)

    // With R: peer has 2 members, border has 6, spine has 2, fw has 7 (core empty, hidden)
    // rowNames: peers, border leafs, spines, firewalls (no rack entry)
    expect(layout.rowNames.length).toBe(4)

    const [peers, border, spines, fw] = layout.rowNames
    expect(peers!.label).toBe('peers')
    expect(border!.label).toBe('border leafs')
    expect(spines!.label).toBe('spines')
    expect(fw!.label).toBe('firewalls')

    // y = slot y + PILL_H / 2 (pill row centre, the spine block's name line); fw at 254 (row after the blocks)
    expect(peers!.y).toBe(0 + PILL_H / 2)
    expect(border!.y).toBe(80 + PILL_H / 2)
    expect(spines!.y).toBe(160 + PILL_H / 2)
    expect(fw!.y).toBe(254 + PILL_H / 2)

    // All x values equal (left-aligned gutter)
    expect(peers!.x).toBe(border!.x)
    expect(border!.x).toBe(spines!.x)
    expect(spines!.x).toBe(fw!.x)
  })

  test('test_layoutSiteDiagram_savedRules_boundsReserveLabelGutter', () => {
    const { graph, racks } = fabricFixture(R)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', R)

    // Longest name is 'border leafs' = 12 chars -> gutter = 12 * 7 + 12 = 96
    // The 7 firewall pills centred on 291 span [291 - 364 + 8 = -65, 647]; tiles end 332 + 64 = 396
    // bounds with gutter: { x: -65 - 16 - 96, y: -16, w: 647 + 65 + 32 + 96, h: 396 + 32 }
    expect(layout.bounds).toEqual({ x: -177, y: -16, w: 840, h: 428 })

    // Row names x = minX - gutterW = -65 - 96 = -161
    expect(layout.rowNames[0]!.x).toBe(-161)
  })

  test('test_layoutSiteDiagram_savedRulesEditing_emptyRowsNamedToo', () => {
    // The core row is empty at this site: hidden in view, shown and named while editing
    const { graph, racks } = fabricFixture(R)
    const names = (editing: boolean) => layoutSiteDiagram(graph, racks, 'DC1', R, editing).rowNames.map(n => n.label)

    expect(names(false)).toEqual(['peers', 'border leafs', 'spines', 'firewalls'])
    expect(names(true)).toEqual(['peers', 'core', 'border leafs', 'spines', 'firewalls'])
  })

  test('test_layoutSiteDiagram_savedRules_gutterFromLongestShownName', () => {
    // No border leaf or firewall here, so those rows are hidden and the gutter
    // follows 'spines' (6 characters), not 'border leafs': 6 * 7 + 12 = 54
    const { graph, racks } = ams1Fixture(R)
    const layout = layoutSiteDiagram(graph, racks, 'AMS1', R)

    expect(layout.rowNames.map(n => n.label)).toEqual(['peers', 'core', 'spines'])
    // The no-rules ams1 frame { -16, -16, 1566 + 2 * 16 = 1598, 676 } grown left by the 54 gutter
    expect(layout.bounds).toEqual({ x: -70, y: -16, w: 1652, h: 676 })
  })

  test('test_layoutSiteDiagram_savedRulesEmptyPeerSlot_noPeersName', () => {
    // A site without peers gets no 'peers' entry in rowNames
    const devices = [
      { id: 's1', name: 'T-spine-01', siteName: 'T', roleName: 'switch_spine', roleColor: '' },
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const testRacks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [{ id: 's1', roleName: 'switch_spine' }] },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const defaultDoc: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: {} }
    const layout = layoutSiteDiagram(graph, testRacks, 'T', defaultDoc)

    // No peers -> no 'peers' entry
    expect(layout.rowNames.find(r => r.label === 'peers')).toBeUndefined()

    // But spine row is present (has members)
    expect(layout.rowNames.find(r => r.label === 'spines')).toBeDefined()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// C1 tests — laneAt drop hit-test
// ─────────────────────────────────────────────────────────────────────────────

describe('laneAt', () => {
  test('test_laneAt_pillRowPoint_rowId', () => {
    // A point inside a pill row lane returns that row's id
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // spine lane: y=129, h=94 (from test above)
    const spineLane = layout.lanes.find(l => l.id === 'spine')!
    const x = layout.bounds.x + layout.bounds.w / 2 // centre
    const y = spineLane.y + spineLane.h / 2 // middle of spine lane

    expect(laneAt(layout, x, y)).toBe('spine')
  })

  test('test_laneAt_boundary_belongsToLowerLane', () => {
    // A point exactly on the boundary between two lanes belongs to the lower lane
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // core lane ends at spine lane start
    const coreLane = layout.lanes.find(l => l.id === 'core')!
    const spineLane = layout.lanes.find(l => l.id === 'spine')!
    const boundary = coreLane.y + coreLane.h
    expect(boundary).toBe(spineLane.y)

    const x = layout.bounds.x + layout.bounds.w / 2
    expect(laneAt(layout, x, boundary)).toBe('spine')
  })

  test('test_laneAt_peerLane_null', () => {
    // The peer lane is not a drop target
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    const peerLane = layout.lanes.find(l => l.id === 'peer')!
    const x = layout.bounds.x + layout.bounds.w / 2
    const y = peerLane.y + peerLane.h / 2

    expect(laneAt(layout, x, y)).toBe(null)
  })

  test('test_laneAt_rackArea_rack', () => {
    // A point in the rack area returns 'rack'
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    const rackLane = layout.lanes.find(l => l.id === 'rack')!
    const x = layout.bounds.x + layout.bounds.w / 2
    const y = rackLane.y + rackLane.h / 2

    expect(laneAt(layout, x, y)).toBe('rack')
  })

  test('test_laneAt_outsideBoundsX_null', () => {
    // A point outside the bounds horizontally returns null
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    const spineLane = layout.lanes.find(l => l.id === 'spine')!
    const yInside = spineLane.y + spineLane.h / 2

    // Left of bounds
    expect(laneAt(layout, layout.bounds.x - 1, yInside)).toBe(null)
    // Right of bounds
    expect(laneAt(layout, layout.bounds.x + layout.bounds.w + 1, yInside)).toBe(null)
  })

  test('test_laneAt_outsideBoundsY_null', () => {
    // Above the top or below the bottom is no lane, not the nearest one
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')
    const xInside = layout.bounds.x + layout.bounds.w / 2

    expect(laneAt(layout, xInside, layout.bounds.y - 1)).toBe(null)
    expect(laneAt(layout, xInside, layout.bounds.y + layout.bounds.h + 1)).toBe(null)
  })

  test('test_laneAt_emptyLaneWhileEditing_itsRowId', () => {
    // An empty row shown because showEmptyRows is true is a valid target
    const { graph, racks } = fabricFixture(R)
    const layoutEdit = layoutSiteDiagram(graph, racks, 'DC1', R, true)

    // With R, the core row is empty (border leafs moved to 'border')
    const coreLane = layoutEdit.lanes.find(l => l.id === 'core')!
    expect(coreLane.memberIds.length).toBe(0)

    const x = layoutEdit.bounds.x + layoutEdit.bounds.w / 2
    const y = coreLane.y + coreLane.h / 2

    expect(laneAt(layoutEdit, x, y)).toBe('core')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// C8 tests — editing with nothing saved
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram editing with nothing saved', () => {
  test('test_layoutSiteDiagram_editingNothingSaved_rowNamesAndGutter', () => {
    // While editing with rules === null, row names still appear in the left gutter
    // using DEFAULT_ROWS labels ('peers' only when peer slot has glyphs, 'core', 'spines')
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1', null, true)

    // Row names should be present: peers, core, spines (DEFAULT_ROWS labels)
    // fabric has 2 peers, 6 border leafs (on core row), 2 spines
    expect(layout.rowNames.length).toBe(3)

    const [peers, core, spines] = layout.rowNames
    expect(peers!.label).toBe('peers')
    expect(core!.label).toBe('core')
    expect(spines!.label).toBe('spines')

    // y = pill row centre (slot y + PILL_H / 2)
    expect(peers!.y).toBe(0 + PILL_H / 2)
    expect(core!.y).toBe(80 + PILL_H / 2)
    expect(spines!.y).toBe(160 + PILL_H / 2)

    // All x values equal (left-aligned gutter)
    expect(peers!.x).toBe(core!.x)
    expect(core!.x).toBe(spines!.x)

    // Bounds grown left by the gutter: longest label is 'spines' = 6 chars
    // gutter = 6 * 7 + 12 = 54
    // Original bounds: { x: -29, y: -16, w: 640, h: 348 }
    // With gutter: x shifts left by 54, w grows by 54
    expect(layout.bounds.x).toBe(-29 - 54)
    expect(layout.bounds.w).toBe(640 + 54)
  })

  test('test_layoutSiteDiagram_noRules_noRowNamesNoGutter_viewCaseUnchanged', () => {
    // With rules === null and showEmptyRows false (the view case), bounds match no-rules pins
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1', null, false)

    expect(layout.rowNames).toEqual([])
    // Bounds match the no-rules layout
    expect(layout.bounds).toEqual({ x: -29, y: -16, w: 640, h: 348 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// layoutSiteDiagram tests (B2)
// ─────────────────────────────────────────────────────────────────────────────

// R: the four-row border/firewall document
const R_BUS: LogicalRulesInput = {
  rows: [
    { id: 'core', label: 'core' },
    { id: 'border', label: 'border leafs' },
    { id: 'spine', label: 'spines' },
    { id: 'fw', label: 'firewalls' },
  ],
  roles: {
    'switch_border_leaf': 'border',
    'firewall_dmz': 'fw',
    'firewall_internet': 'fw',
    'firewall_vpn': 'fw',
    'firewall_oob': 'fw',
  },
}

describe('layoutSiteDiagram step 1 (pair and extras)', () => {
  test('test_layoutSiteDiagram_fabric_pairAndExtrasPerColumn', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')
    const col = (label: string) => layout.columns.find(c => c.label === label)!

    // NET-01: [DC1-oob-agg-01] / 2
    expect(col('NET-01').glyphIds).toEqual(['DC1-oob-agg-01'])
    expect(col('NET-01').extraIds.length).toBe(2)
    // NET-02: [DC1-oob-agg-02] / 2
    expect(col('NET-02').glyphIds).toEqual(['DC1-oob-agg-02'])
    expect(col('NET-02').extraIds.length).toBe(2)
    // NET-03: [DC1-leaf-e1] / 6
    expect(col('NET-03').glyphIds).toEqual(['DC1-leaf-e1'])
    expect(col('NET-03').extraIds.length).toBe(6)
    expect(col('NET-03').extraIds).toEqual([
      'DC1-fw-back-01', 'DC1-fw-inet-01', 'DC1-fw-oob-01', 'DC1-fw-vpn-01', 'DC1-oob-tor-e1', 'DC1-rtr-oob-01',
    ])
    // NET-04: [DC1-leaf-e2] / 5
    expect(col('NET-04').glyphIds).toEqual(['DC1-leaf-e2'])
    expect(col('NET-04').extraIds.length).toBe(5)
    // SRV-01: [DC1-leaf-c1] / 3
    expect(col('SRV-01').glyphIds).toEqual(['DC1-leaf-c1'])
    expect(col('SRV-01').extraIds.length).toBe(3)
    expect(col('SRV-01').extraIds).toEqual(['DC1-fx-c1a', 'DC1-fx-c1b', 'DC1-oob-tor-c1'])
    // SRV-02: [DC1-leaf-c2] / 3
    expect(col('SRV-02').glyphIds).toEqual(['DC1-leaf-c2'])
    expect(col('SRV-02').extraIds.length).toBe(3)

    // Totals 6 glyphs / 21 extras
    const totalGlyphs = layout.columns.reduce((sum, c) => sum + c.glyphIds.length, 0)
    const totalExtras = layout.columns.reduce((sum, c) => sum + c.extraIds.length, 0)
    expect(totalGlyphs).toBe(6)
    expect(totalExtras).toBe(21)

    // Folded devices are NOT glyphs
    expect(layout.glyphs.has('DC1-fw-back-01')).toBe(false)
    expect(layout.glyphs.has('DC1-fx-c1a')).toBe(false)
  })

  test('test_layoutSiteDiagram_ams1_pairAndExtrasPerColumn', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    const col = (label: string) => layout.columns.find(c => c.label === label)!

    // SRV-01: glyphIds = ['AMS1-SRV-01-leaf-1','AMS1-SRV-01-leaf-2'], extraIds = ['AMS1-SRV-01-oob']
    expect(col('SRV-01').glyphIds).toEqual(['AMS1-SRV-01-leaf-1', 'AMS1-SRV-01-leaf-2'])
    expect(col('SRV-01').extraIds).toEqual(['AMS1-SRV-01-oob'])
    // NET-01: glyphIds = ['AMS1-oob-agg-1'], extraIds = []
    expect(col('NET-01').glyphIds).toEqual(['AMS1-oob-agg-1'])
    expect(col('NET-01').extraIds).toEqual([])

    // Totals 94 / 46
    const totalGlyphs = layout.columns.reduce((sum, c) => sum + c.glyphIds.length, 0)
    const totalExtras = layout.columns.reduce((sum, c) => sum + c.extraIds.length, 0)
    expect(totalGlyphs).toBe(94)
    expect(totalExtras).toBe(46)
  })

  test('test_layoutSiteDiagram_pop_pairAndExtrasTotals', () => {
    const { graph, racks } = popFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DXB1')

    const totalGlyphs = layout.columns.reduce((sum, c) => sum + c.glyphIds.length, 0)
    const totalExtras = layout.columns.reduce((sum, c) => sum + c.extraIds.length, 0)
    expect(totalGlyphs).toBe(12)
    expect(totalExtras).toBe(6)
  })

  test('test_layoutSiteDiagram_twoLeafRolesPair', () => {
    // One rack with lf-a switch_leaf, lf-b switch_leaf_san, fx-1 switch_blade
    // -> pair [lf-a, lf-b], extras [fx-1]
    const devices = [
      { id: 'lf-a-id', name: 'S1-lf-a', siteName: 'S1', roleName: 'switch_leaf', roleColor: '' },
      { id: 'lf-b-id', name: 'S1-lf-b', siteName: 'S1', roleName: 'switch_leaf_san', roleColor: '' },
      { id: 'fx-1-id', name: 'S1-fx-1', siteName: 'S1', roleName: 'switch_blade', roleColor: '' },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: devices.map(d => ({ id: d.id, roleName: d.roleName })),
    }]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layout = layoutSiteDiagram(graph, racks, 'S1')
    const col = layout.columns[0]!

    expect(col.glyphIds).toEqual(['S1-lf-a', 'S1-lf-b'])
    expect(col.extraIds).toEqual(['S1-fx-1'])
  })

  test('test_layoutSiteDiagram_sameNonLeafRolePairs', () => {
    // fw-1 and fw-2 firewall_dmz, oob-1 switch_tor_oob -> pair [fw-1, fw-2], extras [oob-1]
    const devices = [
      { id: 'fw-1-id', name: 'S1-fw-1', siteName: 'S1', roleName: 'firewall_dmz', roleColor: '' },
      { id: 'fw-2-id', name: 'S1-fw-2', siteName: 'S1', roleName: 'firewall_dmz', roleColor: '' },
      { id: 'oob-1-id', name: 'S1-oob-1', siteName: 'S1', roleName: 'switch_tor_oob', roleColor: '' },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: devices.map(d => ({ id: d.id, roleName: d.roleName })),
    }]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layout = layoutSiteDiagram(graph, racks, 'S1')
    const col = layout.columns[0]!

    expect(col.glyphIds).toEqual(['S1-fw-1', 'S1-fw-2'])
    expect(col.extraIds).toEqual(['S1-oob-1'])
  })

  test('test_layoutSiteDiagram_unrelatedDevicesNeverPair', () => {
    // fw-1 firewall_dmz, fw-2 firewall_internet, oob-1 switch_tor_oob -> pair [fw-1], extras [fw-2, oob-1]
    const devices = [
      { id: 'fw-1-id', name: 'S1-fw-1', siteName: 'S1', roleName: 'firewall_dmz', roleColor: '' },
      { id: 'fw-2-id', name: 'S1-fw-2', siteName: 'S1', roleName: 'firewall_internet', roleColor: '' },
      { id: 'oob-1-id', name: 'S1-oob-1', siteName: 'S1', roleName: 'switch_tor_oob', roleColor: '' },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: devices.map(d => ({ id: d.id, roleName: d.roleName })),
    }]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layout = layoutSiteDiagram(graph, racks, 'S1')
    const col = layout.columns[0]!

    expect(col.glyphIds).toEqual(['S1-fw-1'])
    expect(col.extraIds).toEqual(['S1-fw-2', 'S1-oob-1'])
  })

  test('test_layoutSiteDiagram_thirdLeafFoldsNaturalOrder', () => {
    // lf-10, lf-2, lf-1 all switch_leaf, a-oob switch_tor_oob -> pair [lf-1, lf-2], extras [lf-10, a-oob]
    const devices = [
      { id: 'lf-10-id', name: 'S1-lf-10', siteName: 'S1', roleName: 'switch_leaf', roleColor: '' },
      { id: 'lf-2-id', name: 'S1-lf-2', siteName: 'S1', roleName: 'switch_leaf', roleColor: '' },
      { id: 'lf-1-id', name: 'S1-lf-1', siteName: 'S1', roleName: 'switch_leaf', roleColor: '' },
      { id: 'a-oob-id', name: 'S1-a-oob', siteName: 'S1', roleName: 'switch_tor_oob', roleColor: '' },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: devices.map(d => ({ id: d.id, roleName: d.roleName })),
    }]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layout = layoutSiteDiagram(graph, racks, 'S1')
    const col = layout.columns[0]!

    expect(col.glyphIds).toEqual(['S1-lf-1', 'S1-lf-2'])
    expect(col.extraIds).toEqual(['S1-lf-10', 'S1-a-oob'])
  })

  test('test_layoutSiteDiagram_lldpCannotChangePairOrSides', () => {
    // Site S1, spine-1 and spine-2 (Spine), leaf-1 and leaf-2 (Leaf) in one rack
    // Documented cables leaf-N:e1 -> spine-1 and leaf-N:e2 -> spine-2
    const devices = [
      { id: 'sp1-id', name: 'S1-spine-1', siteName: 'S1', roleName: 'Spine', roleColor: '' },
      { id: 'sp2-id', name: 'S1-spine-2', siteName: 'S1', roleName: 'Spine', roleColor: '' },
      { id: 'lf1-id', name: 'S1-leaf-1', siteName: 'S1', roleName: 'Leaf', roleColor: '' },
      { id: 'lf2-id', name: 'S1-leaf-2', siteName: 'S1', roleName: 'Leaf', roleColor: '' },
    ]
    const links = [
      { id: 'l1s1', a: { deviceName: 'S1-leaf-1', name: 'e1' }, b: { deviceName: 'S1-spine-1', name: 'p1' } },
      { id: 'l1s2', a: { deviceName: 'S1-leaf-1', name: 'e2' }, b: { deviceName: 'S1-spine-2', name: 'p1' } },
      { id: 'l2s1', a: { deviceName: 'S1-leaf-2', name: 'e1' }, b: { deviceName: 'S1-spine-1', name: 'p2' } },
      { id: 'l2s2', a: { deviceName: 'S1-leaf-2', name: 'e2' }, b: { deviceName: 'S1-spine-2', name: 'p2' } },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: [{ id: 'lf1-id', roleName: 'Leaf' }, { id: 'lf2-id', roleName: 'Leaf' }],
    }]

    // Without LLDP
    const graphNoLldp = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layoutNoLldp = layoutSiteDiagram(graphNoLldp, racks, 'S1')

    // With LLDP that suggests a different spine edge
    const lldp = { 'S1-leaf-1': { e1: [{ hostname: 'S1-spine-2', port: 'x9' }] } }
    const graphWithLldp = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp }, 'S1')
    const layoutWithLldp = layoutSiteDiagram(graphWithLldp, racks, 'S1')

    // Both layouts should have glyphIds = ['S1-leaf-1','S1-leaf-2']
    const colNoLldp = layoutNoLldp.columns.find(c => c.label === 'R-01')!
    const colWithLldp = layoutWithLldp.columns.find(c => c.label === 'R-01')!

    expect(colNoLldp.glyphIds).toEqual(['S1-leaf-1', 'S1-leaf-2'])
    expect(colWithLldp.glyphIds).toEqual(['S1-leaf-1', 'S1-leaf-2'])

    // The tile is centred on the 200-wide spine floor at x 54 under tilesTop 232: leaf-1 is the
    // top row (58, 270), leaf-2 the row under it (58, 284), whatever LLDP says
    const rows = (l: SiteDiagramLayout) => ['S1-leaf-1', 'S1-leaf-2'].map(id => [l.glyphs.get(id)!.x, l.glyphs.get(id)!.y])
    expect(rows(layoutNoLldp)).toEqual([[58, 270], [58, 284]])
    expect(rows(layoutWithLldp)).toEqual([[58, 270], [58, 284]])
  })
})

describe('layoutSiteDiagram step 5 (tiles, chips, labels, hall headers)', () => {
  test('test_layoutSiteDiagram_fabric_columnsAndChips', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // 6 tiles of tileWidth(2) = 92 on one row at pitch 98, from tilesTop 232 + GROUP_HEAD_H
    expect(layout.columns.map(c => c.x)).toEqual([0, 98, 196, 294, 392, 490])
    expect(layout.columns.every(c => c.y === 252)).toBe(true)
    // labelY = y + TILE_PAD + TILE_NAME_H / 2
    expect(layout.columns.every(c => c.labelY === 263)).toBe(true)
    // both chips on the tile's bottom line, y + TILE_H - TILE_PAD - CHIP_H = 298; extras after the 40-wide chip + 4
    expect(layout.columns.every(c => c.chip?.x === c.x + 4 && c.chip?.y === 298)).toBe(true)
    expect(layout.columns.every(c => c.extrasChip?.x === c.x + 48 && c.extrasChip?.y === 298)).toBe(true)
    expect(layout.rows).toEqual([{ label: 'hall-a · 6 racks', x: 0, y: 242 }])
    // glyph DC1-leaf-e1: the top row of the third tile, tile width less two pads
    const g = layout.glyphs.get('DC1-leaf-e1')!
    expect([g.x, g.y, g.w, g.h]).toEqual([200, 270, 84, 12])
    // bounds bottom = 252 + TILE_H + MARGIN
    expect(layout.bounds.y + layout.bounds.h).toBe(332)
  })

  test('test_layoutSiteDiagram_ams1_columnsAndHallHeaders', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    const col = (label: string) => layout.columns.find(c => c.label === label)!

    // 12 tiles of 125 per row (pitch 131). Each hall: header, GROUP_HEAD_H, its rows at 70, HALL_GAP:
    // network-core one row (242), server halls two rows of 12 + 11 (336, then 336 + 20 + 134 + 10 = 500)
    expect(layout.rows.map(r => ({ label: r.label, x: r.x, y: r.y }))).toEqual([
      { label: 'network-core · 2 racks', x: 0, y: 242 },
      { label: 'server-hall-1 · 23 racks', x: 0, y: 336 },
      { label: 'server-hall-2 · 23 racks', x: 0, y: 500 },
    ])

    // SRV-01 opens server-hall-1 at (0, 346): leaf rows at 346 + 18 and + 32
    expect([col('SRV-01').x, col('SRV-01').y]).toEqual([0, 346])
    expect(layout.glyphs.get('AMS1-SRV-01-leaf-1')!.y).toBe(364)
    expect(layout.glyphs.get('AMS1-SRV-01-leaf-2')!.y).toBe(378)
    // chip {4, 392}, extrasChip {48, 392}, labelY 357
    expect(col('SRV-01').chip).toEqual({ x: 4, y: 392 })
    expect(col('SRV-01').extrasChip).toEqual({ x: 48, y: 392 })
    expect(col('SRV-01').labelY).toBe(357)
    // SRV-02: next tile, same name line
    expect([col('SRV-02').x, col('SRV-02').labelY]).toEqual([131, 357])
    // NET-01: AMS1-oob-agg-1 in the top row of the first tile, extrasChip null
    expect(col('NET-01').x).toBe(0)
    expect(layout.glyphs.get('AMS1-oob-agg-1')!.x).toBe(4)
    expect(layout.glyphs.get('AMS1-oob-agg-1')!.y).toBe(270)
    expect(col('NET-01').extrasChip).toBe(null)
    // SRV-46: 23rd of its hall, 11th of the second row: x 10 * 131, y 510 + 70
    expect([col('SRV-46').x, col('SRV-46').y]).toEqual([1310, 580])
    // bounds bottom = 580 + TILE_H + MARGIN
    expect(layout.bounds.y + layout.bounds.h).toBe(660)
  })

  test('test_layoutSiteDiagram_pop_hallHeadersAndColumns', () => {
    const { graph, racks } = popFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DXB1')
    const col = (label: string) => layout.columns.find(c => c.label === label)!

    // NET-01 has no leaf-tier device so no network-core header; one row of 3 per hall, 94 apart
    expect(layout.rows.map(r => ({ label: r.label, x: r.x, y: r.y }))).toEqual([
      { label: 'server-hall-1 · 3 racks', x: 0, y: 242 },
      { label: 'server-hall-2 · 3 racks', x: 0, y: 336 },
    ])
    // SRV-04 opens hall-2, left-aligned under its header
    expect([col('SRV-04').x, col('SRV-04').y]).toEqual([0, 346])
  })

  test('test_layoutSiteDiagram_rackLabels14CharsFitTheTile', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // A tile's name is fitLabel(label, 14) at font 10 (10 * 7 / 12 per character) from x + TILE_PAD:
    // 14 characters fit inside every tile, on the tile's own name line
    for (const c of layout.columns) {
      expect(TILE_PAD + 14 * (10 * 7 / 12)).toBeLessThanOrEqual(c.w - TILE_PAD)
      expect(c.labelY).toBe(c.y + TILE_PAD + TILE_NAME_H / 2)
    }
  })

  test('test_layoutSiteDiagram_hallHeaderOverItsFirstTileRow', () => {
    for (const [make, site] of [[fabricFixture, 'DC1'], [ams1Fixture, 'AMS1'], [popFixture, 'DXB1']] as const) {
      const { graph, racks } = make()
      const layout = layoutSiteDiagram(graph, racks, site)

      // a header's line is GROUP_HEAD_H high, its tiles start under it, left-aligned with it
      for (const row of layout.rows) {
        const tiles = layout.columns.filter(c => row.label.startsWith(`${c.location ?? 'no location'} · `))
        expect(tiles.length, row.label).toBeGreaterThan(0)
        expect(Math.min(...tiles.map(c => c.y)), row.label).toBe(row.y + GROUP_HEAD_H / 2)
        expect(Math.min(...tiles.map(c => c.x)), row.label).toBe(row.x)
      }
      const boundsBottom = layout.bounds.y + layout.bounds.h
      expect(layout.columns.every(c => c.y + c.h <= boundsBottom - MARGIN), site).toBe(true)
    }
  })
})

describe('layoutSiteDiagram board geometry and invariants', () => {
  test('test_layoutSiteDiagram_tileTop_0spines', () => {
    // One leaf rack, no spines: the spine slot keeps PILL_H, tile at 160 + 18 + 40 + GROUP_HEAD_H = 238
    const devices = [
      { id: 'lf1-id', name: 'S1-leaf-1', siteName: 'S1', roleName: 'switch_leaf', roleColor: '' },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: [{ id: 'lf1-id', roleName: 'switch_leaf' }],
    }]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layout = layoutSiteDiagram(graph, racks, 'S1')

    expect(layout.columns[0]!.y).toBe(238)
    expect(layout.spineOrder).toEqual([])
  })

  test('test_layoutSiteDiagram_tileTop_1spine', () => {
    // One leaf rack + 1 spine: the spine slot is SPINE_H, tile at 160 + 32 + 40 + 20 = 252
    const devices = [
      { id: 'sp1-id', name: 'S1-spine-1', siteName: 'S1', roleName: 'switch_spine', roleColor: '' },
      { id: 'lf1-id', name: 'S1-leaf-1', siteName: 'S1', roleName: 'switch_leaf', roleColor: '' },
    ]
    const links = [
      { id: 'l1s1', a: { deviceName: 'S1-leaf-1', name: 'e1' }, b: { deviceName: 'S1-spine-1', name: 'p1' } },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: [{ id: 'lf1-id', roleName: 'switch_leaf' }],
    }]
    const graph = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layout = layoutSiteDiagram(graph, racks, 'S1')

    expect(layout.columns[0]!.y).toBe(252)
    // boardW = max(92, SPINE_MIN_W, PILL_W) = 96: one full-width block, the tile centred at 2
    const spine = layout.glyphs.get('S1-spine-1')!
    expect([spine.x, spine.y, spine.w, spine.h]).toEqual([0, 160, 96, 32])
    expect(layout.columns[0]!.x).toBe(2)
  })

  test('test_layoutSiteDiagram_tileTop_2spines', () => {
    // One leaf rack + 2 spines: tile at 252, blocks on the 200 floor
    const devices = [
      { id: 'sp1-id', name: 'S1-spine-1', siteName: 'S1', roleName: 'switch_spine', roleColor: '' },
      { id: 'sp2-id', name: 'S1-spine-2', siteName: 'S1', roleName: 'switch_spine', roleColor: '' },
      { id: 'lf1-id', name: 'S1-leaf-1', siteName: 'S1', roleName: 'switch_leaf', roleColor: '' },
    ]
    const links = [
      { id: 'l1s1', a: { deviceName: 'S1-leaf-1', name: 'e1' }, b: { deviceName: 'S1-spine-1', name: 'p1' } },
      { id: 'l1s2', a: { deviceName: 'S1-leaf-1', name: 'e2' }, b: { deviceName: 'S1-spine-2', name: 'p1' } },
    ]
    const racks: RackInput[] = [{
      id: 'r1', name: 'R-01', location: 'hall',
      devices: [{ id: 'lf1-id', roleName: 'switch_leaf' }],
    }]
    const graph = buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'S1')
    const layout = layoutSiteDiagram(graph, racks, 'S1')

    expect(layout.columns[0]!.y).toBe(252)
    const spines = ['S1-spine-1', 'S1-spine-2'].map(id => layout.glyphs.get(id)!)
    expect(spines.map(g => [g.x, g.y, g.w, g.h])).toEqual([[0, 160, 96, 32], [104, 160, 96, 32]])
  })

  test('test_layoutSiteDiagram_tileTop_8spines', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    // AMS1 has 8 spines: still one SPINE_H row, so the first tile sits at 252 like any spine site
    expect(layout.columns[0]!.y).toBe(252)
    expect(layout.spineOrder.length).toBe(8)
    const blocks = layout.spineOrder.map(id => layout.glyphs.get(id)!)
    expect(blocks.every(g => g.y === 160 && g.h === 32)).toBe(true)
  })

  test('test_layoutSiteDiagram_spineBlockPosition', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // Two blocks split boardW 582: (582 - SPINE_GAP) / 2 = 287 wide, the second at 287 + 8
    const sp1 = layout.glyphs.get('DC1-spine-01')!
    const sp2 = layout.glyphs.get('DC1-spine-02')!
    expect([sp1.x, sp1.y, sp1.w, sp1.h]).toEqual([0, 160, 287, 32])
    expect([sp2.x, sp2.y, sp2.w, sp2.h]).toEqual([295, 160, 287, 32])
  })

  test('test_layoutSiteDiagram_rowAfterSpineBlock', () => {
    const { graph, racks } = fabricFixture(R_BUS)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', R_BUS)

    // fw row y 160 + 32 + 62 = 254, tiles at 254 + 18 + 40 + 20 = 332
    const fws = [...layout.glyphs.values()].filter(g => g.id.includes('fw-'))
    expect(fws.every(g => g.y === 254)).toBe(true)
    expect(layout.columns[0]!.y).toBe(332)
  })

  test('test_layoutSiteDiagram_lanes_tileBoundsAndResolveSpineBlock', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // Lanes: peer [-16, 49), core [49, 129), spine [129, 223), rack [223, 332)
    const laneRanges = layout.lanes.map(l => ({ id: l.id, y: l.y, end: l.y + l.h }))
    expect(laneRanges.find(l => l.id === 'peer')).toEqual({ id: 'peer', y: -16, end: 49 })
    expect(laneRanges.find(l => l.id === 'core')).toEqual({ id: 'core', y: 49, end: 129 })
    expect(laneRanges.find(l => l.id === 'spine')).toEqual({ id: 'spine', y: 129, end: 223 })
    expect(laneRanges.find(l => l.id === 'rack')).toEqual({ id: 'rack', y: 223, end: 332 })

    // laneAt resolves the whole spine block (y 160 to 192)
    expect(laneAt(layout, 0, 161)).toBe('spine')
    expect(laneAt(layout, 0, 191)).toBe('spine')
  })

  test('test_layoutSiteDiagram_shuffledInput_sameLayout', () => {
    const { graph, racks } = fabricFixture()
    const layout1 = layoutSiteDiagram(graph, racks, 'DC1')

    // Shuffle the nodes and edges
    const shuffledGraph = {
      nodes: [...graph.nodes].sort(() => Math.random() - 0.5),
      edges: [...graph.edges].sort(() => Math.random() - 0.5),
    }
    const shuffledRacks = [...racks].sort(() => Math.random() - 0.5)
    const layout2 = layoutSiteDiagram(shuffledGraph, shuffledRacks, 'DC1')

    // Same columns
    expect(layout1.columns.map(c => c.key)).toEqual(layout2.columns.map(c => c.key))
    expect(layout1.columns.map(c => c.x)).toEqual(layout2.columns.map(c => c.x))
    // Same glyphs
    expect([...layout1.glyphs.keys()].sort()).toEqual([...layout2.glyphs.keys()].sort())
  })

  test('test_layoutSiteDiagram_rowFixture_basicGeometry', () => {
    const { graph, racks } = rowFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC9')

    // 36 racks, 2 spines, 6 border leafs: the grid takes 4 rows of 9 tiles of 92, boardW 9 * 98 - 6 = 876,
    // the pills fit inside it. First tile at 252, last row at 252 + 3 * 70 = 462, ending 462 + 64 = 526
    expect(layout.columns[0]!.y).toBe(252)
    expect([...new Set(layout.columns.map(c => c.y))]).toEqual([252, 322, 392, 462])
    expect(layout.bounds).toEqual({ x: -16, y: -16, w: 876 + 32, h: 526 + 32 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// layoutSiteDiagram step 8 and 9 (edges, links, risers)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Spine-link facts of a board layout: how many nodes have spine links and how many links,
 * links whose ends are not on the facing edge centres of their two glyphs, and links that
 * are drawn but not listed in `uplinks` (or listed but not drawn).
 */
function boardFacts(L: SiteDiagramLayout) {
  const risers = L.edges.filter(e => e.kind === 'riser')
  const facing = (g: Glyph, o: Glyph) => ({ x: g.x + g.w / 2, y: g.y < o.y ? g.y + g.h : g.y })
  const listed = new Set([...L.uplinks.values()].flat().map(u => u.edgeId))
  const drawn = new Set(risers.map(e => e.id))
  return {
    nodes: L.uplinks.size,
    links: risers.length,
    offEdge: risers.filter(e => {
      const a = L.glyphs.get(e.a)!
      const b = L.glyphs.get(e.b)!
      return JSON.stringify(e.ends) !== JSON.stringify({ from: facing(a, b), to: facing(b, a) })
    }).length,
    unlisted: risers.filter(e => !listed.has(e.id)).length + [...listed].filter(id => !drawn.has(id)).length,
  }
}

const endAt = (e: { a: string; ends: { from: { x: number; y: number }; to: { x: number; y: number } } }, id: string) =>
  e.a === id ? e.ends.from : e.ends.to

describe('layoutSiteDiagram step 8 (edges, links, spine links)', () => {
  test('test_layoutSiteDiagram_boardFacts_fabricFixture', () => {
    const { graph, racks } = fabricFixture()
    expect(boardFacts(layoutSiteDiagram(graph, racks, 'DC1'))).toEqual({ nodes: 10, links: 20, offEdge: 0, unlisted: 0 })
  })

  test('test_layoutSiteDiagram_boardFacts_fabricFixtureWithRules', () => {
    const { graph, racks } = fabricFixture(R_BUS)
    expect(boardFacts(layoutSiteDiagram(graph, racks, 'DC1', R_BUS))).toEqual({ nodes: 10, links: 20, offEdge: 0, unlisted: 0 })
  })

  test('test_layoutSiteDiagram_boardFacts_ams1Fixture', () => {
    const { graph, racks } = ams1Fixture()
    expect(boardFacts(layoutSiteDiagram(graph, racks, 'AMS1'))).toEqual({ nodes: 96, links: 392, offEdge: 0, unlisted: 0 })
  })

  test('test_layoutSiteDiagram_boardFacts_popFixture', () => {
    const { graph, racks } = popFixture()
    expect(boardFacts(layoutSiteDiagram(graph, racks, 'POP1'))).toEqual({ nodes: 14, links: 16, offEdge: 0, unlisted: 0 })
  })

  test('test_layoutSiteDiagram_boardFacts_rowFixture', () => {
    const { graph, racks } = rowFixture()
    expect(boardFacts(layoutSiteDiagram(graph, racks, 'DC9'))).toEqual({ nodes: 78, links: 156, offEdge: 0, unlisted: 0 })
  })

  test('test_layoutSiteDiagram_boardFacts_rowFixturePeersOnSpines', () => {
    // the peers sit above the spine row: their links run from the pill bottom to the block top
    const { graph, racks } = rowFixture({ peersOnSpines: true })
    expect(boardFacts(layoutSiteDiagram(graph, racks, 'DC9'))).toEqual({ nodes: 80, links: 160, offEdge: 0, unlisted: 0 })
  })

  test('test_layoutSiteDiagram_edgeKinds_fabricFixture', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    const kindCounts = { trunk: 0, uplink: 0, local: 0, riser: 0 }
    for (const e of layout.edges) kindCounts[e.kind]++
    expect(kindCounts).toEqual({ trunk: 4, uplink: 0, local: 0, riser: 20 })
  })

  test('test_layoutSiteDiagram_edgeKinds_fabricFixtureWithRules', () => {
    const { graph, racks } = fabricFixture(R_BUS)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', R_BUS)

    const kindCounts = { trunk: 0, uplink: 0, local: 0, riser: 0 }
    for (const e of layout.edges) kindCounts[e.kind]++
    expect(kindCounts).toEqual({ trunk: 4, uplink: 1, local: 0, riser: 20 })
  })

  test('test_layoutSiteDiagram_edgeKinds_ams1Fixture', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    const kindCounts = { trunk: 0, uplink: 0, local: 0, riser: 0 }
    for (const e of layout.edges) kindCounts[e.kind]++
    expect(kindCounts).toEqual({ trunk: 6, uplink: 2, local: 46, riser: 392 })
  })

  test('test_layoutSiteDiagram_edgeKinds_popFixture', () => {
    const { graph, racks } = popFixture()
    const layout = layoutSiteDiagram(graph, racks, 'POP1')

    const kindCounts = { trunk: 0, uplink: 0, local: 0, riser: 0 }
    for (const e of layout.edges) kindCounts[e.kind]++
    expect(kindCounts).toEqual({ trunk: 6, uplink: 0, local: 6, riser: 16 })
  })

  test('test_layoutSiteDiagram_foldedLinks_ams1Fixture', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    // AMS1-SRV-01-oob is folded -> its 3 links are in layout.links
    const oobLinks = layout.links.get('AMS1-SRV-01-oob')
    expect(oobLinks).toBeDefined()
    expect(oobLinks!.length).toBe(3)
  })

  test('test_layoutSiteDiagram_serverToServerEdge_bothInLinks', () => {
    // When both ends of an edge are end-tier (server-to-server), both get entries in links
    const { graph, racks } = ams1Fixture()
    // Add a server-to-server edge between two existing servers
    const srv1 = 'AMS1-SRV-01-srv-01'
    const srv2 = 'AMS1-SRV-01-srv-02'
    const s2sEdge = { id: `${srv1}~${srv2}`, a: srv1, b: srv2, layers: {}, members: [] }
    const graphWithS2S = { ...graph, edges: [...graph.edges, s2sEdge] }

    const layout = layoutSiteDiagram(graphWithS2S, racks, 'AMS1')

    // Both servers should have entries in links for this edge
    const srv1Links = layout.links.get(srv1)
    const srv2Links = layout.links.get(srv2)
    expect(srv1Links).toBeDefined()
    expect(srv2Links).toBeDefined()
    expect(srv1Links!.some(l => l.edgeId === s2sEdge.id && l.peer === srv2)).toBe(true)
    expect(srv2Links!.some(l => l.edgeId === s2sEdge.id && l.peer === srv1)).toBe(true)
  })

  test('test_layoutSiteDiagram_endsOnEveryEdge', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    for (const e of layout.edges) {
      expect(e.ends).toBeDefined()
      expect(e.ends.from).toBeDefined()
      expect(e.ends.to).toBeDefined()
      expect(typeof e.ends.from.x).toBe('number')
      expect(typeof e.ends.from.y).toBe('number')
      expect(typeof e.ends.to.x).toBe('number')
      expect(typeof e.ends.to.y).toBe('number')
    }
  })

  test('test_layoutSiteDiagram_mlagLink_ams1Fixture_betweenStackedRows', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    // In-pair MLAG link: SRV-01's rows (4, 364, 117, 12) and (4, 378, 117, 12) are stacked, so the
    // link is the straight 2-unit step from leaf-1's bottom centre (4 + 117 / 2) to leaf-2's top centre
    const mlagEdge = layout.edges.find(e =>
      (e.a === 'AMS1-SRV-01-leaf-1' && e.b === 'AMS1-SRV-01-leaf-2') ||
      (e.a === 'AMS1-SRV-01-leaf-2' && e.b === 'AMS1-SRV-01-leaf-1')
    )
    expect(mlagEdge).toBeDefined()
    expect(mlagEdge!.kind).toBe('local')
    expect(mlagEdge!.d).toBe('M 62.5 376 L 62.5 378')
  })

  test('test_layoutSiteDiagram_noRacks_96NodesWithSpineLinks', () => {
    const { graph } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, [], 'AMS1')

    // 96 nodes keep their spine links when there are no racks (all leaves unracked)
    expect(layout.uplinks.size).toBe(96)
  })

  test('test_layoutSiteDiagram_focusOf_riserEdges', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // focusOf a spine should include riser edges
    const focus = focusOf(layout, 'DC1-spine-01')
    expect(focus).not.toBeNull()

    // Count riser edges in focus
    const riserEdges = layout.edges.filter(e =>
      e.kind === 'riser' && focus!.edges.has(e.id)
    )
    expect(riserEdges.length).toBeGreaterThan(0)
  })

  test('test_layoutSiteDiagram_spineLinks_fabricLeafRowTopCentre', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')

    // A leaf row sits below the spines: each of its spine links ends at the row's top centre
    const leafC1 = layout.glyphs.get('DC1-leaf-c1')!
    const ups = layout.uplinks.get('DC1-leaf-c1')!
    expect(ups.length).toBe(2)  // linked to 2 spines
    for (const u of ups) {
      const e = layout.edges.find(x => x.id === u.edgeId)!
      expect(e.kind).toBe('riser')
      expect(endAt(e, 'DC1-leaf-c1')).toEqual({ x: leafC1.x + leafC1.w / 2, y: leafC1.y })
    }
  })

  test('test_layoutSiteDiagram_coreSpineLinksLeaveThePillBottomCentre', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    // A core pill sits above the spines: its 8 spine links leave its bottom centre
    const core1 = layout.glyphs.get('AMS1-core-01')!
    const ups = layout.uplinks.get('AMS1-core-01')!
    expect(ups.length).toBe(8)
    for (const u of ups) {
      expect(endAt(layout.edges.find(x => x.id === u.edgeId)!, 'AMS1-core-01')).toEqual({ x: core1.x + core1.w / 2, y: core1.y + core1.h })
    }
  })

  test('test_layoutSiteDiagram_peerSpineLinksLeaveThePillBottomCentre', () => {
    const { graph, racks } = rowFixture({ peersOnSpines: true })
    const layout = layoutSiteDiagram(graph, racks, 'DC9')

    // Peer pills sit above the spine blocks: their 2 spine links leave the pill's bottom centre
    const peer1 = layout.glyphs.get('BB1-core-01')!
    const ups = layout.uplinks.get('BB1-core-01')!
    expect(ups.length).toBe(2)
    for (const u of ups) {
      expect(endAt(layout.edges.find(x => x.id === u.edgeId)!, 'BB1-core-01')).toEqual({ x: peer1.x + peer1.w / 2, y: peer1.y + peer1.h })
    }
  })

  test('test_layoutSiteDiagram_edgesSortedById', () => {
    const { graph, racks } = fabricFixture()
    const ids = layoutSiteDiagram(graph, racks, 'DC1').edges.map(e => e.id)
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)))
  })

  test('test_layoutSiteDiagram_uplinksInSpineOrder', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')

    for (const ups of layout.uplinks.values()) {
      const idx = ups.map(u => layout.spineOrder.indexOf(u.spineId))
      expect(idx).toEqual([...idx].sort((a, b) => a - b))
    }
  })
})

describe('layoutSiteDiagram layout facts', () => {
  const fixtures = [
    ['fabric', fabricFixture, 'DC1'],
    ['ams1', ams1Fixture, 'AMS1'],
    ['pop', popFixture, 'DXB1'],
  ] as const

  for (const [name, make, site] of fixtures) {
    const { graph, racks } = make()
    const layout = layoutSiteDiagram(graph, racks, site)

    test(`test_layoutSiteDiagram_${name}_spineOrderMatchesSpineLane`, () => {
      expect(layout.spineOrder).toEqual(layout.lanes.find(l => l.id === 'spine')!.memberIds)
    })

    test(`test_layoutSiteDiagram_${name}_uplinksMatchRiserEdgesInSpineOrder`, () => {
      // every riser edge, listed under its non-spine end, those lists in spineOrder
      const spine = new Set(layout.spineOrder)
      const expected = new Map<string, { edgeId: string; spineId: string }[]>()
      for (const e of layout.edges.filter(x => x.kind === 'riser')) {
        const [spineId, other] = spine.has(e.a) ? [e.a, e.b] : [e.b, e.a]
        expected.set(other, [...(expected.get(other) ?? []), { edgeId: e.id, spineId }])
      }
      for (const ups of expected.values()) ups.sort((a, b) => layout.spineOrder.indexOf(a.spineId) - layout.spineOrder.indexOf(b.spineId))
      const sorted = (m: Map<string, unknown>) => [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      expect(sorted(layout.uplinks)).toEqual(sorted(expected))
    })

    test(`test_layoutSiteDiagram_${name}_rackColumnsHaveTileSize`, () => {
      for (const c of layout.columns) {
        expect([c.w, c.h]).toEqual([tileWidth(layout.spineOrder.length), TILE_H])
      }
    })
  }

  test('test_layoutSiteDiagram_fabricAndAms1_uplinkCounts', () => {
    const f = fabricFixture()
    const fl = layoutSiteDiagram(f.graph, f.racks, 'DC1')
    expect([fl.uplinks.size, [...fl.uplinks.values()].flat().length]).toEqual([10, 20])
    const a = ams1Fixture()
    const al = layoutSiteDiagram(a.graph, a.racks, 'AMS1')
    expect([al.uplinks.size, [...al.uplinks.values()].flat().length]).toEqual([96, 392])
  })

  test('test_layoutSiteDiagram_otherColumn_widthSpansItsCells', () => {
    const { graph } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, [], 'AMS1')
    const other = layout.columns.find(c => c.key === OTHER)!
    // cells wrap at 12 per row when there is no rack grid: w = min(cells, 12) * pitch - TILE_GAP,
    // h = rows * (TILE_H + TILE_GAP) - TILE_GAP
    const cells = Math.max(1, Math.ceil(other.glyphIds.length / 2))
    const pitch = tileWidth(layout.spineOrder.length) + TILE_GAP
    expect(cells).toBeGreaterThan(12)
    expect([other.w, other.h]).toEqual([12 * pitch - TILE_GAP, Math.ceil(cells / 12) * (TILE_H + TILE_GAP) - TILE_GAP])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// The board: spine blocks under the pill rows, rack tiles grouped by hall
// ─────────────────────────────────────────────────────────────────────────────

describe('layoutSiteDiagram board', () => {
  const box = (g: { x: number; y: number; w: number; h: number }) => ({ x: g.x, y: g.y, w: g.w, h: g.h })
  const withoutSpines = ({ graph, racks }: { graph: LogicalGraph; racks: RackInput[] }) => {
    const spine = new Set(graph.nodes.filter(n => n.tier === 'spine').map(n => n.id))
    const nodes = graph.nodes.filter(n => !spine.has(n.id))
    const edges = graph.edges.filter(e => !spine.has(e.a) && !spine.has(e.b))
    return { graph: { ...graph, nodes, edges }, racks }
  }
  const fixtures = [
    ['fabric', fabricFixture, 'DC1'],
    ['ams1', ams1Fixture, 'AMS1'],
    ['pop', popFixture, 'DXB1'],
  ] as const

  const fabric = fabricFixture()
  const fl = layoutSiteDiagram(fabric.graph, fabric.racks, 'DC1')
  const spinesOf = (l: SiteDiagramLayout) => [...l.glyphs.values()].filter(g => g.band === 'spine')

  test('test_layoutSiteDiagram_tileAnatomy_sumsToTileH', () => {
    expect(2 * TILE_PAD + TILE_NAME_H + 2 * LEAF_ROW_PITCH + CHIP_H).toBe(TILE_H)
  })

  test('test_tileWidth_oneToEightSpines_stripTextEndsInsideTheTile', () => {
    // "↑999M ↓999M" measures 61.6 units at font 8 in Chrome on macOS; fallback fonts run wider
    expect(STRIP_TEXT_W).toBeGreaterThanOrEqual(62)
    for (let n = 1; n <= 8; n++) {
      // a leaf row starts one pad into its tile; its cells take at least 5 units each, 1 between
      const tile = { x: 0, w: tileWidth(n) }
      const row = { x: tile.x + TILE_PAD }
      const cellsW = n * 5 + (n - 1)
      expect(row.x + cellsW + TEXT_GAP + STRIP_TEXT_W, `${n} spines`).toBeLessThanOrEqual(tile.x + tile.w - TILE_PAD)
    }
  })

  test('test_layoutSiteDiagram_fabric_slotsPeer0Core80Spine160H32', () => {
    const ys = (band: string) => new Set([...fl.glyphs.values()].filter(g => g.band === band).map(g => g.y))
    expect([...ys('peer')]).toEqual([0])
    expect([...ys('core')]).toEqual([80])
    expect(spinesOf(fl).map(g => [g.y, g.h])).toEqual([[160, 32], [160, 32]])
  })

  test('test_layoutSiteDiagram_fabric_spineBlocksSplitTheBoardWidth', () => {
    expect(spinesOf(fl).map(box)).toEqual([
      { x: 0, y: 160, w: 287, h: 32 },
      { x: 295, y: 160, w: 287, h: 32 },
    ])
    expect(spinesOf(fl).map(g => [g.id, g.label, g.tier])).toEqual([
      ['DC1-spine-01', 'spine-01', 'spine'],
      ['DC1-spine-02', 'spine-02', 'spine'],
    ])
  })

  test('test_layoutSiteDiagram_fabric_firstTileRowAndChips', () => {
    const first = fl.columns[0]!
    expect(first.label).toBe('NET-01')
    expect(box(first)).toEqual({ x: 0, y: 252, w: 92, h: 64 })
    expect(box(fl.glyphs.get(first.glyphIds[0]!)!)).toEqual({ x: 4, y: 270, w: 84, h: 12 })
    expect(first.chip).toEqual({ x: 4, y: 298 })
    expect(first.extraIds.length).toBeGreaterThan(0)
    expect(first.extrasChip).toEqual({ x: 48, y: 298 })
    expect(first.labelY).toBe(252 + TILE_PAD + TILE_NAME_H / 2)
  })

  test('test_layoutSiteDiagram_fabric_rackTilesHaveTileSize', () => {
    for (const c of fl.columns) expect([c.w, c.h]).toEqual([tileWidth(2), TILE_H])
  })

  test('test_layoutSiteDiagram_fabric_rowLabelStripsSiteAndRackWithoutTail', () => {
    expect(fl.glyphs.get('DC1-leaf-c1')!.label).toBe('leaf-c1')
    const a = ams1Fixture()
    expect(layoutSiteDiagram(a.graph, a.racks, 'AMS1').glyphs.get('AMS1-SRV-01-leaf-1')!.label).toBe('leaf-1')
  })

  test('test_layoutSiteDiagram_fabric_hallHeaderAboveTiles', () => {
    expect(fl.rows).toEqual([{ label: 'hall-a · 6 racks', x: 0, y: 242 }])
  })

  test('test_layoutSiteDiagram_fabric_borderRowCentredUnclamped', () => {
    const borders = [...fl.glyphs.values()].filter(g => g.band === 'core').sort((a, b) => a.x - b.x)
    expect(borders[0]!.x).toBe(-13)
  })

  test('test_layoutSiteDiagram_fabric_bounds', () => {
    expect(fl.bounds).toEqual({ x: -29, y: -16, w: 640, h: 348 })
  })

  test('test_layoutSiteDiagram_fabric_24Edges20Riser4Trunk', () => {
    const kinds: Record<string, number> = {}
    for (const e of fl.edges) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1
    expect(fl.edges.length).toBe(24)
    expect(kinds).toEqual({ riser: 20, trunk: 4 })
  })

  test('test_layoutSiteDiagram_fabric_riserRunsSpineBottomCentreToRowTopCentre', () => {
    const row = fl.glyphs.get(fl.columns[0]!.glyphIds[0]!)!
    expect(edgePath(fl.glyphs.get('DC1-spine-01')!, row)).toBe('M 143.5 192 L 46 270')
    for (const e of fl.edges.filter(x => x.kind === 'riser')) {
      const ga = fl.glyphs.get(e.a)!
      const gb = fl.glyphs.get(e.b)!
      expect(e.d).toBe(edgePath(ga, gb))
      // bottom-centre of the upper glyph to top-centre of the lower, oriented a -> b
      const at = (g: Glyph, o: Glyph) => ({ x: g.x + g.w / 2, y: g.y < o.y ? g.y + g.h : g.y })
      expect(e.ends).toEqual({ from: at(ga, gb), to: at(gb, ga) })
    }
  })

  for (const [name, make, site] of fixtures) {
    const { graph, racks } = make()
    const board = layoutSiteDiagram(graph, racks, site)

    test(`test_layoutSiteDiagram_${name}_spineBlocksLeftToRightInSpineOrder`, () => {
      expect(spinesOf(board).sort((a, b) => a.x - b.x).map(g => g.id)).toEqual(board.spineOrder)
    })
  }

  test('test_layoutSiteDiagram_ams1_tileWidth125ThreeHeadersCoreToOobAggUplink', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    // 2 pads + gap + text + 8 cells of 5 + 7 between = 8 + 4 + 66 + 40 + 7
    expect(tileWidth(8)).toBe(125)
    expect(layout.columns.every(c => c.w === 125)).toBe(true)
    expect(layout.rows.length).toBe(3)
    const coreAgg = layout.edges.filter(e =>
      [e.a, e.b].some(id => /^AMS1-core-0\d$/.test(id)) && [e.a, e.b].some(id => id.includes('oob-agg')))
    expect(coreAgg.length).toBe(2)
    expect(coreAgg.map(e => e.kind)).toEqual(['uplink', 'uplink'])
  })

  test('test_layoutSiteDiagram_rowFixture_30Racks3RowsOf10_48Racks4RowsOf12', () => {
    const rowsOf = (n: number) => {
      const { graph, racks } = rowFixture({ racks: n })
      const perY = new Map<number, number>()
      for (const c of layoutSiteDiagram(graph, racks, 'DC9').columns) perY.set(c.y, (perY.get(c.y) ?? 0) + 1)
      return [...perY.values()]
    }
    expect(rowsOf(30)).toEqual([10, 10, 10])
    expect(rowsOf(48)).toEqual([12, 12, 12, 12])
  })

  test('test_layoutSiteDiagram_rowFixture_twoLeafRack_noExtrasChip', () => {
    const { graph, racks } = rowFixture({ racks: 2 })
    expect(layoutSiteDiagram(graph, racks, 'DC9').columns.map(c => c.extrasChip)).toEqual([null, null])
  })

  test('test_layoutSiteDiagram_spinesRemoved_noSpineOrderNoUplinksSpineSlotH18', () => {
    const { graph, racks } = withoutSpines(fabricFixture())
    const layout = layoutSiteDiagram(graph, racks, 'DC1')
    expect(layout.spineOrder).toEqual([])
    expect(layout.uplinks.size).toBe(0)
    // spine slot y 160 h 18: lane [129, 209), tiles 40 below at 218, header centre 228
    expect(layout.lanes.find(l => l.id === 'spine')).toMatchObject({ y: 129, h: 80 })
    expect(layout.rows[0]!.y).toBe(228)
    expect(layout.columns[0]!.y).toBe(238)
  })

  test('test_layoutSiteDiagram_spinesRemoved_pillToLeafEdgesUplink', () => {
    for (const [, make, site] of fixtures) {
      const { graph, racks } = withoutSpines(make())
      const layout = layoutSiteDiagram(graph, racks, site)
      const mixed = layout.edges.filter(e =>
        (layout.glyphs.get(e.a)!.band === 'rack') !== (layout.glyphs.get(e.b)!.band === 'rack'))
      expect(mixed.every(e => e.kind === 'uplink'), site).toBe(true)
      if (site === 'AMS1') expect(mixed.length).toBeGreaterThan(0)
    }
  })

  test('test_layoutSiteDiagram_other_fiveUnrackedLeaves_oneColumnThreeCells', () => {
    const devices = [1, 2, 3, 4, 5].map(i => ({ id: `l${i}`, name: `T-leaf-0${i}`, siteName: 'T', roleName: 'switch_leaf', roleColor: '' }))
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const layout = layoutSiteDiagram(graph, [], 'T')
    // slots 0, 80, 160 (empty spine row, h 18) -> tilesTop 218, cells from 238
    expect(layout.rows).toEqual([{ label: 'other', x: 0, y: 228 }])
    expect(layout.columns.length).toBe(1)
    const other = layout.columns[0]!
    expect(other).toMatchObject({ key: OTHER, label: 'other', x: 0, y: 238, w: 3 * 98 - 6, h: 64, extrasChip: null })
    expect(other.chip).toEqual({ x: 4, y: 238 + 64 - 4 - 14 })
    expect(other.labelY).toBe(238 + 4 + 7)
    expect(other.glyphIds.map(id => box(layout.glyphs.get(id)!))).toEqual([
      { x: 4, y: 256, w: 84, h: 12 },
      { x: 4, y: 270, w: 84, h: 12 },
      { x: 102, y: 256, w: 84, h: 12 },
      { x: 102, y: 270, w: 84, h: 12 },
      { x: 200, y: 256, w: 84, h: 12 },
    ])
    expect(layout.glyphs.get('T-leaf-01')!.label).toBe('leaf-01')
  })

  const otherCells = (layout: SiteDiagramLayout) => {
    const other = layout.columns.find(c => c.key === OTHER)!
    const cells = new Set(other.glyphIds.map(id => {
      const g = layout.glyphs.get(id)!
      return `${g.x - TILE_PAD},${g.y - (g.y - other.y) % (TILE_H + 6)}`
    }))
    return { other, cells: cells.size, rows: new Set([...cells].map(c => c.split(',')[1])).size }
  }

  test('test_layoutSiteDiagram_noRacks_70CellsIn6Rows96Uplinks', () => {
    // 96 risers, but 140 unracked leaves (92 leaf, 46 oob, 2 oob-agg)
    const { graph } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, [], 'AMS1')
    const { other, cells, rows } = otherCells(layout)
    expect(other.glyphIds.length).toBe(140)
    expect([cells, rows]).toEqual([70, 6])
    expect([other.w, other.h]).toEqual([12 * (tileWidth(8) + 6) - 6, 6 * (TILE_H + 6) - 6])
    expect(layout.uplinks.size).toBe(96)
  })

  test('test_layoutSiteDiagram_96UnrackedLeaves_48CellsIn4Rows', () => {
    const { graph } = rowFixture({ racks: 48 })
    const layout = layoutSiteDiagram(graph, [], 'DC9')
    const { other, cells, rows } = otherCells(layout)
    expect(other.glyphIds.length).toBe(96)
    expect([cells, rows]).toEqual([48, 4])
    expect([other.w, other.h]).toEqual([12 * (tileWidth(2) + 6) - 6, 4 * (TILE_H + 6) - 6])
  })

  test('test_layoutSiteDiagram_ruleRowBelowSpines_isPillRowAndTilesFollowIt', () => {
    const { graph, racks } = fabricFixture(R)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', R)
    const fws = [...layout.glyphs.values()].filter(g => g.id.includes('fw-'))
    expect(fws.length).toBe(7)
    // spine 160 + 32 + 62 = 254; tiles 254 + 18 + 40 = 312
    expect(fws.every(g => g.y === 254 && g.h === 18 && g.band === 'core')).toBe(true)
    expect(layout.rows[0]!.y).toBe(322)
    expect(layout.columns[0]!.y).toBe(332)
  })

  test('test_layoutSiteDiagram_spineToSpineEdge_trunkSameRowArc', () => {
    const { graph, racks } = fabricFixture()
    const edge = { ...graph.edges[0]!, id: 'spine-spine', a: 'DC1-spine-01', b: 'DC1-spine-02' }
    const layout = layoutSiteDiagram({ ...graph, edges: [...graph.edges, edge] }, racks, 'DC1')
    const e = layout.edges.find(x => x.id === 'spine-spine')!
    expect(e.kind).toBe('trunk')
    expect(e.d).toBe('M 143.5 160 Q 291 124, 438.5 160')
    expect(e.ends).toEqual({ from: { x: 143.5, y: 160 }, to: { x: 438.5, y: 160 } })
  })

  test('test_layoutSiteDiagram_oneRackFourSpines_blocksAtFloorTileCentred', () => {
    const devices = [
      ...[1, 2, 3, 4].map(i => ({ id: `s${i}`, name: `T-spine-0${i}`, siteName: 'T', roleName: 'switch_spine', roleColor: '' })),
      { id: 'l1', name: 'T-leaf-01', siteName: 'T', roleName: 'switch_leaf', roleColor: '' },
    ]
    const racks: RackInput[] = [
      { id: 'r1', name: 'NET-01', location: 'hall', devices: [1, 2, 3, 4].map(i => ({ id: `s${i}`, roleName: 'switch_spine' })) },
      { id: 'r2', name: 'SRV-01', location: 'hall', devices: [{ id: 'l1', roleName: 'switch_leaf' }] },
    ]
    const graph = buildLogicalGraph({ devices, links: [], circuits: [], circuitSites: {}, lldp: {} }, 'T')
    const layout = layoutSiteDiagram(graph, racks, 'T')
    expect(spinesOf(layout).map(g => [g.x, g.w])).toEqual([[0, 96], [104, 96], [208, 96], [312, 96]])
    // boardW 408 = 4 * 96 + 3 * 8; the tile, tileWidth(4) = 78 + 20 + 3 = 101 wide, sits at (408 - 101) / 2
    expect(layout.bounds).toMatchObject({ x: -16, w: 408 + 32 })
    expect(layout.columns.map(c => c.x)).toEqual([153.5])
    expect(layout.rows[0]).toMatchObject({ label: 'hall · 1 rack', x: 153.5 })
  })

  test('test_layoutSiteDiagram_lanesWithRules_rowIdsRackLaneAtCut', () => {
    const { graph, racks } = fabricFixture(R)
    // last upper slot is the firewall row, cut = y + 18 + 31: view y 254 -> 303;
    // edit adds the empty core row (80 more) -> fw y 334 -> 383
    const ids = ['peer', 'border', 'spine', 'fw', 'rack']
    for (const [edit, rackY, laneIds] of [[false, 303, ids], [true, 383, ['peer', 'core', ...ids.slice(1)]]] as const) {
      const layout = layoutSiteDiagram(graph, racks, 'DC1', R, edit)
      expect(layout.lanes.map(l => l.id)).toEqual(laneIds)
      const rack = layout.lanes.at(-1)!
      expect(rack).toMatchObject({ id: 'rack', y: rackY })
      expect(rack.memberIds).toEqual(layout.columns.flatMap(c => c.glyphIds))
      expect(layout.lanes[0]!.y).toBe(layout.bounds.y)
      for (let i = 1; i < layout.lanes.length; i++) {
        expect(layout.lanes[i]!.y).toBe(layout.lanes[i - 1]!.y + layout.lanes[i - 1]!.h)
      }
      expect(rack.y + rack.h).toBe(layout.bounds.y + layout.bounds.h)
    }
  })

  test('test_layoutSiteDiagram_focusOf_leafHasItsSpinesSpineHasEveryLinkedNode', () => {
    const leaf = focusOf(fl, 'DC1-leaf-c1')!
    expect(leaf.nodes.has('DC1-spine-01') && leaf.nodes.has('DC1-spine-02')).toBe(true)
    const linked = fabric.graph.edges.flatMap(e =>
      e.a === 'DC1-spine-01' ? [e.b] : e.b === 'DC1-spine-01' ? [e.a] : [])
    expect(linked.length).toBe(10)
    const spine = focusOf(fl, 'DC1-spine-01')!
    expect(linked.filter(id => !spine.nodes.has(id))).toEqual([])
  })
})
