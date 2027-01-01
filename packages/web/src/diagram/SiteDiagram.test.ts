import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { buildLogicalGraph, type GraphDevice, type LogicalEdge, type LogicalLayer, type LogicalRulesInput, type LogicalNode, type LinkDirs, type SiteFabricIndex, type SiteFabricIndexDevice, type TopologyCable } from '@net3d/shared'
import { ams1Fixture, fabricFixture } from '../lib/siteDiagramFixture'
import { layoutSiteDiagram, focusOf, OTHER, PEER_LANE, TILE_PAD, type RackInput, type SiteDiagramLayout } from '../lib/siteDiagramLayout'
import SiteDiagram, { Beads, Edges, ListOverlay, Chips, Lanes, Glyphs, Tiles, Strips, glyphOpacity, tooltipRowsFor, selectRetainedBeadMemory, selectStableRackAlertMap, type EdgesProps, type SiteDiagramProps } from './SiteDiagram'
import { edgeStyle, riserLive, siteEdgeLive, type EdgeStyle, type RiserLive } from '../lib/logicalView'
import { stripOf } from './strip'
import { FABRIC_FONT, textEm } from './FabricOverlays'
import { fitView, scaleOf } from '../lib/viewBox'
import { SITES_MENU_WIDTH } from '../components/SitesMenu'
import { LAYERS_PANEL_CLEARANCE } from '../lib/logicalLayoutConstants'
import { theme } from '../theme'
import { editableRole } from '../lib/logicalEdit'

// ─────────────────────────────────────────────────────────────────────────────
// Characterisation pins. Re-pinned only in a dedicated commit when the layout
// changes by design (names or layout).
// ─────────────────────────────────────────────────────────────────────────────

const PINNED_FABRIC_MARKUP = '5097e721879714eaebc10861115e9d0e9f3a7ccff82e55c1624e424329f61eb7'

// ─────────────────────────────────────────────────────────────────────────────
// Props helper
// ─────────────────────────────────────────────────────────────────────────────

const { graph: ams1Graph, racks: ams1Racks } = ams1Fixture()

function diagramProps(
  overrides: Partial<SiteDiagramProps> = {},
): SiteDiagramProps {
  return {
    siteName: 'AMS1',
    graph: ams1Graph,
    racks: ams1Racks,
    rules: null,
    telemetry: undefined,
    hidden: new Set<LogicalLayer | 'end'>(),
    selectedDeviceId: null,
    insets: { top: 280, right: 16, bottom: 16, left: 252 },
    onSelectDevice: vi.fn(),
    onSelectSite: vi.fn(),
    ...overrides,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Loading and empty states
// ─────────────────────────────────────────────────────────────────────────────

describe('SiteDiagram states', () => {
  test('test_SiteDiagram_racksNotLoaded_showsLoadingOnly', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ racks: undefined })),
    )
    expect(html).toContain('Loading AMS1')
    expect(html).not.toContain('<svg')
  })

  test('test_SiteDiagram_noNodes_showsEmptyState', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ graph: { nodes: [], edges: [] }, racks: [] })),
    )
    expect(html).toContain('No network devices documented at AMS1')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// AMS1 full diagram tests
// ─────────────────────────────────────────────────────────────────────────────

describe('SiteDiagram AMS1', () => {
  test('test_SiteDiagram_ams1_oobAggNodes_leafTierRackGlyphs', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps()))

    // The oob-aggs share racks with cores and spines but are plain leaf-tier nodes
    expect(html).not.toContain('data-tier="agg"')
    expect(html).toContain('data-node="AMS1-oob-agg-1" data-tier="leaf"')
    expect(html).toContain('data-node="AMS1-oob-agg-2" data-tier="leaf"')
  })

  test('test_SiteDiagram_ams1_dataLocationIsHallName', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps()))

    // data-location should be the hall name, not rack name
    // First 23 racks have server-hall-1, rest have server-hall-2
    const hall1Matches = html.match(/data-location="server-hall-1"/g)
    const hall2Matches = html.match(/data-location="server-hall-2"/g)

    expect(hall1Matches).toHaveLength(23)
    expect(hall2Matches).toHaveLength(23)
  })

  test('test_SiteDiagram_ams1_transcribesEveryBandAndRackLabel', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps()))

    // Peer band: 6 remote routers (keep full names — they belong to other sites)
    expect(html).toContain('>FRA1-core-01<')
    expect(html).toContain('>HKG1-core-01<')
    expect(html).toContain('>LHR1-core-02<')
    expect(html).toContain('>DFW1-core-02<')
    expect(html).toContain('>GRU1-core-02<')
    expect(html).toContain('>MIA1-core-01<')

    // Core band: 2 cores (short labels: strip site prefix)
    expect(html).toContain('>core-01<')
    expect(html).toContain('>core-02<')

    // Spine band: 8 spines (short labels: strip site prefix)
    for (let i = 1; i <= 8; i++) {
      expect(html).toContain(`>spine-0${i}<`)
    }

    // Hall headers
    expect(html).toContain('>network-core · 2 racks<')
    expect(html).toContain('>server-hall-1 · 23 racks<')
    expect(html).toContain('>server-hall-2 · 23 racks<')

    // The two network racks holding an oob-agg are columns; spine-only racks are not
    expect(html).toContain('>NET-01<')
    expect(html).toContain('>NET-02<')
    expect(html).not.toContain('>NET-03<')

    // Rack labels: SRV-01 to SRV-46 (site prefix stripped since AMS1- is the prefix)
    for (let i = 1; i <= 46; i++) {
      const rackName = `SRV-${String(i).padStart(2, '0')}`
      expect(html).toContain(`>${rackName}<`)
    }
  })

  test('test_SiteDiagram_ams1_fortySixChips18', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps()))

    // Each rack has a chip showing "18▸"
    const matches = html.match(/>18▸</g)
    expect(matches).toHaveLength(46)
  })

  test('test_SiteDiagram_endDevicesHidden_extrasChipsStayNoServerRows', () => {
    const hidden = new Set<LogicalLayer | 'end'>(['end'])
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps({ hidden })))

    // Extras chips (+N) should stay visible
    expect(html).toMatch(/\+\d+▸/)

    // Server chips (18▸) should be absent
    expect(html).not.toMatch(/>18▸/)

    // No server names (srv-01, srv-02, etc.)
    expect(html).not.toMatch(/>srv-\d/)
  })

  test('test_SiteDiagram_isisDown_trunkDashed', () => {
    // Create a graph with an IS-IS fact that has up < total
    const modifiedGraph = {
      nodes: [...ams1Graph.nodes],
      edges: ams1Graph.edges.map((e) => {
        // Find the peer edge for FRA1
        if (e.a.includes('FRA1') || e.b.includes('FRA1')) {
          return {
            ...e,
            layers: {
              ...e.layers,
              isis: { up: 0, total: 1, label: 'L2 DOWN' },
            },
          } satisfies LogicalEdge
        }
        return e
      }),
    }

    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ graph: modifiedGraph })),
    )

    // The FRA1 edge should have stroke-dasharray
    expect(html).toMatch(/stroke-dasharray/)
  })

  test('test_SiteDiagram_renderOrder_baseEdgesTilesGlyphsStripsChipsTopEdgesBeads', () => {
    const leaf = ams1Graph.nodes.find((n) => n.id === 'AMS1-SRV-01-leaf-1')!
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps({ telemetry: createTelemetry(), selectedDeviceId: leaf.device!.id })))
    const at = (s: string) => html.indexOf(s)
    const last = (s: string) => html.lastIndexOf(s)

    // DOM order is z order: tiles hide the base edges, the focused links lie above everything but the beads
    expect(at('data-kind="trunk"')).toBeGreaterThan(-1)
    expect(at('data-tile=')).toBeGreaterThan(last('data-kind="trunk"'))
    expect(at('data-node=')).toBeGreaterThan(last('data-tile='))
    expect(at('data-strip=')).toBeGreaterThan(last('data-node='))
    expect(at('data-chip=')).toBeGreaterThan(last('data-strip='))
    expect(at('data-kind="riser"')).toBeGreaterThan(last('data-chip='))
    expect(at('data-bead=')).toBeGreaterThan(last('data-kind="riser"'))
  })

  test('test_SiteDiagram_allLayersHidden_noEdgePathsStripsAllNone', () => {
    const hidden = new Set<LogicalLayer | 'end'>(['physical', 'isis', 'ospf', 'sr'])
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps({ hidden })))

    // No edges anywhere
    expect(html).not.toContain('data-edge=')
    // Every strip cell says "no visible link"; the 8 spine blocks are still drawn
    const states = [...html.matchAll(/data-state="([^"]*)"/g)].map((m) => m[1])
    expect(states.length).toBeGreaterThan(0)
    expect(new Set(states)).toEqual(new Set(['none']))
    expect(html.match(/data-tier="spine"/g)).toHaveLength(8)
  })

  test('test_SiteDiagram_physicalHidden_keepsOspfSpineLinksOfTheCores', () => {
    const liveStrips = (html: string) =>
      [...html.matchAll(/<g data-strip="([^"]*)">(.*?)<\/g>/g)]
        .map((m) => [m[1]!, m[2]!.match(/data-state="live"/g)?.length ?? 0] as const)
        .filter(([, n]) => n > 0)

    // ams1 with hidden {physical} -> the two cores keep their ospf links to the 8 spines
    const hiddenPhysical = new Set<LogicalLayer | 'end'>(['physical'])
    const htmlPhysical = renderToStaticMarkup(createElement(SiteDiagram, diagramProps({ hidden: hiddenPhysical })))
    expect(liveStrips(htmlPhysical)).toEqual([['AMS1-core-01', 8], ['AMS1-core-02', 8]])

    // ams1 with hidden {physical, ospf} -> no visible spine link
    const hiddenBoth = new Set<LogicalLayer | 'end'>(['physical', 'ospf'])
    const htmlBoth = renderToStaticMarkup(createElement(SiteDiagram, diagramProps({ hidden: hiddenBoth })))
    expect(liveStrips(htmlBoth)).toEqual([])

    // fabric with hidden {physical} -> no visible spine link (fabric has no ospf)
    const { graph: fabricGraph, racks: fabricRacks } = fabricFixture()
    const htmlFabric = renderToStaticMarkup(createElement(SiteDiagram, {
      ...diagramProps({ hidden: hiddenPhysical }),
      siteName: 'DC1',
      graph: fabricGraph,
      racks: fabricRacks,
    }))
    expect(liveStrips(htmlFabric)).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// RackOverlay
// ─────────────────────────────────────────────────────────────────────────────

describe('SiteDiagram accessibility', () => {
  test('test_SiteDiagram_glyphButtons_haveFullDeviceNameAriaLabel', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps()))

    // Glyphs should have aria-label with full device name
    // Check for a leaf glyph aria-label
    expect(html).toContain('aria-label="AMS1-SRV-01-leaf-1"')
    expect(html).toContain('aria-label="AMS1-spine-01"')
    expect(html).toContain('aria-label="AMS1-core-01"')
  })

  test('test_SiteDiagram_chips_areButtonsWithAriaLabel', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, diagramProps()))

    // Chips should have role="button" and aria-label
    expect(html).toContain('role="button"')
    expect(html).toContain('aria-label="SRV-01: 18 servers"')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Pure decision helpers (exported from SiteDiagram.tsx)
// ─────────────────────────────────────────────────────────────────────────────

import { listColumn, nextExpanded, showList } from './SiteDiagram'

describe('nextExpanded decision', () => {
  test('test_nextExpanded_sameKeyAndKind_closesChip', () => {
    const prev = { key: 'SRV-01', kind: 'ends' as const }
    expect(nextExpanded(prev, 'SRV-01', 'ends')).toBeNull()
  })

  test('test_nextExpanded_sameKeyDifferentKind_switchesList', () => {
    const prev = { key: 'SRV-01', kind: 'ends' as const }
    const result = nextExpanded(prev, 'SRV-01', 'extras')
    expect(result).toEqual({ key: 'SRV-01', kind: 'extras' })
  })

  test('test_nextExpanded_differentKey_opensNewChip', () => {
    const prev = { key: 'SRV-01', kind: 'ends' as const }
    const result = nextExpanded(prev, 'SRV-02', 'ends')
    expect(result).toEqual({ key: 'SRV-02', kind: 'ends' })
  })

  test('test_nextExpanded_prevNull_opensChip', () => {
    const result = nextExpanded(null, 'SRV-01', 'extras')
    expect(result).toEqual({ key: 'SRV-01', kind: 'extras' })
  })
})

describe('showList decision', () => {
  test('test_showList_extrasKind_shownEvenWithShowEndsFalse', () => {
    const expanded = { key: 'SRV-01', kind: 'extras' as const }
    expect(showList(expanded, false, false)).toBe(true)
  })

  test('test_showList_endsKindShowEndsTrue_shown', () => {
    const expanded = { key: 'SRV-01', kind: 'ends' as const }
    expect(showList(expanded, false, true)).toBe(true)
  })

  test('test_showList_endsKindShowEndsFalse_notShown', () => {
    const expanded = { key: 'SRV-01', kind: 'ends' as const }
    expect(showList(expanded, false, false)).toBe(false)
  })

  test('test_showList_editing_notShown', () => {
    const expanded = { key: 'SRV-01', kind: 'extras' as const }
    expect(showList(expanded, true, true)).toBe(false)
  })

  test('test_showList_null_notShown', () => {
    expect(showList(null, false, true)).toBe(false)
  })
})

describe('listColumn decision', () => {
  const columns = [{ key: 'SRV-01' }, { key: 'SRV-02' }]

  test('test_listColumn_openColumnPresent_returnsThatColumn', () => {
    expect(listColumn(columns, { key: 'SRV-02', kind: 'extras' }, false, false)).toBe(columns[1])
  })

  test('test_listColumn_columnGoneFromLayout_returnsNull', () => {
    // the rack of the open list was removed or renamed in the source of truth
    expect(listColumn(columns, { key: 'SRV-09', kind: 'ends' }, false, true)).toBeNull()
  })

  test('test_listColumn_listNotShown_returnsNull', () => {
    expect(listColumn(columns, { key: 'SRV-01', kind: 'ends' }, false, false)).toBeNull()
    expect(listColumn(columns, { key: 'SRV-01', kind: 'extras' }, true, true)).toBeNull()
    expect(listColumn(columns, null, false, true)).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Chips expanded state markup
// ─────────────────────────────────────────────────────────────────────────────

describe('Chips expanded state', () => {
  test('test_Chips_extrasExpanded_extrasChipMarkedEndsChipNot', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    const roleOf = (id: string) => graph.nodes.find(n => n.id === id)?.device?.roleName ?? null

    // SRV-01 has both an extras chip (+1 OOB) and an ends chip (18 servers)
    const column = layout.columns.find((c) => c.label === 'SRV-01')!
    const expanded = { key: column.key, kind: 'extras' as const }

    const html = renderToStaticMarkup(
      createElement(Chips, {
        layout,
        expanded,
        showEnds: true,
        roleOf,
        editing: false,
        onChipClick: vi.fn(),
      }),
    )

    // The extras chip for SRV-01 should have aria-expanded="true" and ▾ label
    expect(html).toContain('data-chip="extras"')
    expect(html).toContain('>+1▾<')
    expect(html).toMatch(/aria-label="SRV-01: 1 OOB"[^>]*aria-expanded="true"/)

    // The ends chip for SRV-01 should have aria-expanded="false"
    expect(html).toMatch(/aria-label="SRV-01: 18 servers"[^>]*aria-expanded="false"/)
  })
})

describe('ListOverlay', () => {
  test('test_ListOverlay_ams1Rack_eighteenRowsWithThreeLinks', () => {
    const layout = layoutSiteDiagram(ams1Graph, ams1Racks, 'AMS1')
    const column = layout.columns.find((c) => c.label === 'SRV-01')!
    const colors = new Map<string, { color: string; width: number; dashed: boolean }>()

    const html = renderToStaticMarkup(
      createElement(ListOverlay, {
        column,
        kind: 'ends',
        layout,
        graph: ams1Graph,
        colors,
        siteName: 'AMS1',
        onSelectDevice: vi.fn(),
      }),
    )

    // 18 server rows
    for (let i = 1; i <= 18; i++) {
      expect(html).toContain(`>srv-${String(i).padStart(2, '0')}<`)
    }

    // Each row has 3 link stubs: leaf-1, leaf-2, oob
    const leaf1Matches = html.match(/>leaf-1</g)
    const leaf2Matches = html.match(/>leaf-2</g)
    const oobMatches = html.match(/>oob</g)

    expect(leaf1Matches).toHaveLength(18)
    expect(leaf2Matches).toHaveLength(18)
    expect(oobMatches).toHaveLength(18)
  })

  test('test_ListOverlay_extrasKind_srv01OneRowWithUplinks', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    const column = layout.columns.find((c) => c.label === 'SRV-01')!
    const colors = new Map<string, { color: string; width: number; dashed: boolean }>()

    const html = renderToStaticMarkup(
      createElement(ListOverlay, {
        column,
        kind: 'extras',
        layout,
        graph,
        colors,
        siteName: 'AMS1',
        onSelectDevice: vi.fn(),
      }),
    )

    // One row for the oob switch
    expect(html).toContain('>oob<')
    expect(html).toContain('role="button"')
    expect(html).toContain('tabindex="0"')
    expect(html).toContain('aria-label="AMS1-SRV-01-oob"')

    // Link stubs: leaf-1, …-agg-1, …-agg-2
    expect(html).toContain('>leaf-1<')
    expect(html).toContain('>…-agg-1<')
    expect(html).toContain('>…-agg-2<')

    // Should NOT contain bare >1< or >2< (unlabelled numbers)
    expect(html).not.toMatch(/>1</)
    expect(html).not.toMatch(/>2</)
  })
})

describe('Edges hit lines', () => {
  test('test_Edges_uplinkAndTrunk_hitPathHasScreenConstantStroke', () => {
    // Without spines the base layer draws uplinks (pill-to-row links) at rest, beside the trunks
    const { racks } = ams1Fixture()
    const graph = withoutSpines(ams1Fixture().graph)
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    const visible = new Set(layout.edges.map(e => e.id))
    const edgeById = new Map(layout.edges.map(e => [e.id, graph.edges.find(ge => ge.id === e.id)!]))
    const colors = new Map<string, { color: string; width: number; dashed: boolean }>()

    // Confirm at least one uplink edge and one trunk edge exist
    const uplinkEdges = layout.edges.filter(e => e.kind === 'uplink')
    const trunkEdges = layout.edges.filter(e => e.kind === 'trunk')
    expect(uplinkEdges.length).toBeGreaterThan(0)
    expect(trunkEdges.length).toBeGreaterThan(0)

    const html = renderToStaticMarkup(
      createElement(Edges, {
        layout,
        edgeById,
        visible,
        colors,
        focus: null,
        onEdgeEnter: vi.fn(),
        onEdgeLeave: vi.fn(),
        layer: 'base',
      }),
    )

    // Find all hit paths (transparent stroke paths with stroke-width 8)
    const hitPathMatches = html.match(/<path[^>]*stroke="transparent"[^>]*stroke-width="8"[^>]*>/g) || []

    // Every visible trunk and uplink has a hit path (local edges are drawn only by the top layer)
    const drawnEdges = layout.edges.filter(e => (e.kind === 'trunk' || e.kind === 'uplink') && visible.has(e.id))
    expect(hitPathMatches.length).toBe(drawnEdges.length)

    // All hit paths must have vector-effect="non-scaling-stroke"
    for (const path of hitPathMatches) {
      expect(path).toContain('vector-effect="non-scaling-stroke"')
    }
  })
})

describe('Chips mounted with layoutSiteDiagram', () => {
  test('test_Chips_fabric_sixExtrasChips', () => {
    const { graph, racks } = fabricFixture()
    const layout = layoutSiteDiagram(graph, racks, 'DC1')
    const roleOf = (id: string) => graph.nodes.find(n => n.id === id)?.device?.roleName ?? null

    const html = renderToStaticMarkup(
      createElement(Chips, {
        layout,
        expanded: null,
        showEnds: true,
        roleOf,
        editing: false,
        onChipClick: vi.fn(),
      }),
    )

    // 6 extras chips with varying counts
    // NET-01: +2, NET-02: +2, NET-03: +6, NET-04: +5, SRV-01: +3, SRV-02: +3
    expect(html).toContain('>+2▸<')
    expect(html).toContain('>+6▸<')
    expect(html).toContain('>+5▸<')
    expect(html).toContain('>+3▸<')

    // Check data-chip='extras' attribute
    const extrasChipMatches = html.match(/data-chip="extras"/g)
    expect(extrasChipMatches).toHaveLength(6)
  })

  test('test_Chips_ams1_46extrasChips', () => {
    const { graph, racks } = ams1Fixture()
    const layout = layoutSiteDiagram(graph, racks, 'AMS1')
    const roleOf = (id: string) => graph.nodes.find(n => n.id === id)?.device?.roleName ?? null

    const html = renderToStaticMarkup(
      createElement(Chips, {
        layout,
        expanded: null,
        showEnds: true,
        roleOf,
        editing: false,
        onChipClick: vi.fn(),
      }),
    )

    // 46 extras chips with +1
    const plusOneMatches = html.match(/>(\+1▸)</g)
    expect(plusOneMatches).toHaveLength(46)

    // aria-label for SRV-01
    expect(html).toContain('aria-label="SRV-01: 1 OOB"')
    expect(html).toContain('<title>SRV-01: 1 OOB</title>')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Characterisation pins. Re-pinned only in a dedicated commit when the layout
// changes by design (names or layout).
// ─────────────────────────────────────────────────────────────────────────────

const { graph: fabricGraph, racks: fabricRacks } = fabricFixture()

function fabricDiagramProps(
  overrides: Partial<SiteDiagramProps> = {},
): SiteDiagramProps {
  return {
    siteName: 'DC1',
    graph: fabricGraph,
    racks: fabricRacks,
    rules: null,
    telemetry: undefined,
    hidden: new Set<LogicalLayer | 'end'>(),
    selectedDeviceId: null,
    insets: { top: 280, right: 16, bottom: 16, left: 252 },
    onSelectDevice: vi.fn(),
    onSelectSite: vi.fn(),
    ...overrides,
  }
}

describe('SiteDiagram pinned markup', () => {
  test('test_SiteDiagram_fabricViewMode_markupDigestPinned', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, fabricDiagramProps()))
    const digest = createHash('sha256').update(html).digest('hex')

    expect(digest).toBe(PINNED_FABRIC_MARKUP)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Saved rules tests
// ─────────────────────────────────────────────────────────────────────────────

describe('SiteDiagram saved rules', () => {
  // Canonical four-row document from siteDiagramLayout.test.ts — core labelled 'core',
  // so 'peers' can only come from the peer slot
  const fourRowRules: LogicalRulesInput = {
    rows: [
      { id: 'core', label: 'core' },           // slot 0 (peers go here via peer slot)
      { id: 'border', label: 'border leafs' }, // slot 1
      { id: 'spine', label: 'spines' },        // slot 2
      { id: 'fw', label: 'firewalls' },        // slot 3, y = 240
    ],
    roles: {
      switch_border_leaf: 'border',
      firewall_dmz: 'fw',
      firewall_internet: 'fw',
      firewall_vpn: 'fw',
      firewall_oob: 'fw',
    },
  }

  test('test_SiteDiagram_savedRules_borderLeafInCoreBand', () => {
    // Use the four-row rules document with the fabric fixture
    const { graph: rulesGraph, racks: rulesRacks } = fabricFixture(fourRowRules)
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({
        graph: rulesGraph,
        racks: rulesRacks,
        rules: fourRowRules,
      }))
    )

    // Border-leaf has role mapping 'border-leaf' -> 'core' in fourRowRules.
    // In the spine-bus layout, border-leafs placed in core band appear at y=80.
    // Firewalls are in extraIds (shown in chips), not as glyphs.
    expect(html).toMatch(/<g data-node="DC1-bleaf-01"[^>]*><rect[^>]* y="80"/)
  })

  test('test_SiteDiagram_savedRules_rowNamesDrawn', () => {
    const { graph: rulesGraph, racks: rulesRacks } = fabricFixture(fourRowRules)
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({
        graph: rulesGraph,
        racks: rulesRacks,
        rules: fourRowRules,
      }))
    )

    // Check order: peers (from peer slot), border leafs, spines, firewalls
    const rowNames = [...html.matchAll(/data-row-name="([^"]*)"/g)].map(m => m[1])
    expect(rowNames).toEqual(['peers', 'border leafs', 'spines', 'firewalls'])

    // Check for the actual text content
    expect(html).toContain('>border leafs<')

    // A row name never takes a click meant for the diagram background
    const rowNameTags = html.match(/<text[^>]*data-row-name="[^"]+"[^>]*>/g) ?? []
    expect(rowNameTags).toHaveLength(4)
    expect(rowNameTags.every(tag => tag.includes('pointer-events="none"'))).toBe(true)
  })

  test('test_SiteDiagram_rulesNull_noRowNames', () => {
    const html = renderToStaticMarkup(createElement(SiteDiagram, fabricDiagramProps()))

    // With rules === null, no row names should be drawn
    expect(html).not.toContain('data-row-name')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// C8 tests — editing mode
// ─────────────────────────────────────────────────────────────────────────────

// Rules with an empty custom row for testing lanes
const rulesWithEmptyRow: LogicalRulesInput = {
  rows: [
    { id: 'core', label: 'core' },
    { id: 'row-1', label: 'custom row' },
    { id: 'spine', label: 'spines' },
  ],
  roles: {},
}

describe('SiteDiagram editing', () => {
  test('test_SiteDiagram_editing_oneLanePerRowIncludingEmptyOnes', () => {
    const { graph, racks } = fabricFixture(rulesWithEmptyRow)
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({
        graph,
        racks,
        rules: rulesWithEmptyRow,
        editing: true,
      }))
    )

    // One lane per slot: peer, core, row-1 (empty), spine, rack
    const laneIds = [...html.matchAll(/data-lane="([^"]*)"/g)].map(m => m[1])
    expect(laneIds).toEqual(['peer', 'core', 'row-1', 'spine', 'rack'])
  })

  test('test_SiteDiagram_notEditing_noLanes', () => {
    const { graph, racks } = fabricFixture(rulesWithEmptyRow)
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({
        graph,
        racks,
        rules: rulesWithEmptyRow,
        editing: false,
      }))
    )

    // No lanes rendered when not editing
    expect(html).not.toContain('data-lane')
  })

  test('test_SiteDiagram_editing_glyphsAndChipsLeaveTabOrder', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ editing: true }))
    )

    // All glyph groups have tabIndex={-1} (escape the attribute)
    const glyphGroups = html.match(/<g[^>]*data-node="[^"]*"[^>]*>/g) ?? []
    expect(glyphGroups.length).toBeGreaterThan(0)
    expect(glyphGroups.every(g => g.includes('tabindex="-1"'))).toBe(true)

    // All chip groups have tabIndex={-1}
    const chipGroups = html.match(/<g[^>]*data-chip[^>]*>/g) ?? []
    expect(chipGroups.length).toBeGreaterThan(0)
    expect(chipGroups.every(g => g.includes('tabindex="-1"'))).toBe(true)
  })
})

describe('Lanes component', () => {
  test('test_Lanes_target_marksOnlyThatLane', () => {
    const { graph, racks } = fabricFixture(rulesWithEmptyRow)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', rulesWithEmptyRow, true)

    // With target = 'row-1', only that lane is marked
    const htmlTarget = renderToStaticMarkup(
      createElement(Lanes, { layout, target: 'row-1' })
    )
    const targetLanes = [...htmlTarget.matchAll(/data-lane="([^"]*)"[^>]*data-target="true"/g)]
      .map(m => m[1])
    expect(targetLanes).toEqual(['row-1'])

    // With target = null, no lane is marked
    const htmlNoTarget = renderToStaticMarkup(
      createElement(Lanes, { layout, target: null })
    )
    expect(htmlNoTarget).not.toContain('data-target="true"')
  })

  test('test_Lanes_markup_oneRackCaption_noDuplicatedRowNames_peerDistinguishable', () => {
    const { graph, racks } = fabricFixture(rulesWithEmptyRow)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', rulesWithEmptyRow, true)
    const html = renderToStaticMarkup(
      createElement(Lanes, { layout, target: null })
    )

    // Exactly one caption: 'rack tiles' for the rack lane
    const captions = [...html.matchAll(/>([^<]+)</g)].map(m => m[1])
    expect(captions).toEqual(['rack tiles'])

    // No duplicated row names (rowNames handles those separately)
    expect(html).not.toContain('>peers<')
    expect(html).not.toContain('>core<')
    expect(html).not.toContain('>spines<')

    // Peer lane is visually distinguishable: no dashed stroke
    const peerLane = html.match(/<g[^>]*data-lane="peer"[^>]*>[\s\S]*?<\/g>/)?.[0] ?? ''
    expect(peerLane).not.toContain('stroke-dasharray')
  })
})

describe('Glyphs component editing', () => {
  test('test_Glyphs_previewRole_marksEveryGlyphOfThatRole', () => {
    const { graph, racks } = fabricFixture(rulesWithEmptyRow)
    const layout = layoutSiteDiagram(graph, racks, 'DC1', rulesWithEmptyRow, true)

    // Build roleOf map for all nodes
    const roleOf = new Map<string, string>()
    for (const node of graph.nodes) {
      const role = editableRole(node)
      if (role) roleOf.set(node.id, role)
    }

    // With previewRole = 'switch_border_leaf', exactly 6 glyphs marked
    const htmlPreview = renderToStaticMarkup(
      createElement(Glyphs, {
        layout,
        focus: null,
        editing: true,
        roleOf,
        previewRole: 'switch_border_leaf',
        onNodeClick: () => {},
        onNodeEnter: () => {},
        onNodeLeave: () => {},
      })
    )
    const previewIds = [...htmlPreview.matchAll(/data-node="([^"]*)"[^>]*data-preview="true"/g)]
      .map(m => m[1]!)
    expect(previewIds.length).toBe(6)
    expect(previewIds.every(id => id.includes('bleaf'))).toBe(true)

    // With previewRole = null, no glyphs marked
    const htmlNoPreview = renderToStaticMarkup(
      createElement(Glyphs, {
        layout,
        focus: null,
        editing: true,
        roleOf,
        previewRole: null,
        onNodeClick: () => {},
        onNodeEnter: () => {},
        onNodeLeave: () => {},
      })
    )
    expect(htmlNoPreview).not.toContain('data-preview="true"')
  })

  test('test_Glyphs_editing_peersNotAllowedLocalGrab', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ editing: true }))
    )

    // Peer glyphs should NOT have data-draggable (they cannot be dragged)
    // Peer nodes have tier="remote" in their data-tier
    const peerGlyphs = html.match(/<g[^>]*data-node="[^"]*"[^>]*data-tier="remote"[^>]*>/g) ?? []
    expect(peerGlyphs.length).toBeGreaterThan(0)
    expect(peerGlyphs.every(g => !g.includes('data-draggable'))).toBe(true)

    // Local device glyphs should have data-draggable
    // Check for a leaf glyph (has an editable role)
    expect(html).toContain('data-draggable')

    // The cursor says the same thing: grab on what can be moved, not-allowed on peers
    const localGlyphs = html.match(/<g[^>]*data-draggable[^>]*>/g) ?? []
    // Spine-bus layout: 6 border-leaf glyphs + 2 spine pill glyphs + 6 rack-band pair glyphs = 14
    expect(localGlyphs.length).toBe(14)
    expect(localGlyphs.every(g => g.includes('cursor:grab'))).toBe(true)
    expect(peerGlyphs.every(g => g.includes('cursor:not-allowed'))).toBe(true)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Beads tests
// ─────────────────────────────────────────────────────────────────────────────

import type { SiteTelemetry } from '@net3d/shared'

// Create a minimal telemetry fixture with rates for SRV-01-leaf-1 uplinks
// Device names: AMS1-SRV-01-leaf-1, AMS1-spine-01, etc.
// Uplink interfaces: et-0/1/0 (to spine-01), et-0/1/1 (to spine-02), etc.
function createTelemetry(): SiteTelemetry {
  return {
    devices: {
      'AMS1-SRV-01-leaf-1': {
        'et-0/1/0': { rxBps: 1e9, txBps: 2e9, capacityBps: 10e9, stale: false },
        'et-0/1/1': { rxBps: 500e6, txBps: 1e9, capacityBps: 10e9, stale: false },
      },
      'AMS1-spine-01': {
        'et-0/0/0': { rxBps: 2e9, txBps: 1e9, capacityBps: 10e9, stale: false },
      },
      'AMS1-spine-02': {
        'et-0/0/0': { rxBps: 1e9, txBps: 500e6, capacityBps: 10e9, stale: false },
      },
    },
  }
}

describe('SiteDiagram beads', () => {
  // The fixture telemetry covers only this leaf's spine links: at rest the board labels trunks
  // only, so every bead below comes from the focused leaf's links.
  const SRV01_LEAF = 'AMS1-SRV-01-leaf-1'
  const selected = ams1Graph.nodes.find((n) => n.id === SRV01_LEAF)!.device!.id
  const srv01Uplinks = layoutSiteDiagram(ams1Graph, ams1Racks, 'AMS1').uplinks.get(SRV01_LEAF)!.map((u) => u.edgeId)
  const beadKeys = (html: string) => [...html.matchAll(/data-bead="([^"]+)"/g)].map((m) => m[1]!)
  const riserIds = (html: string) => [...html.matchAll(/data-edge="([^"]+)" data-kind="riser"/g)].map((m) => m[1]!)

  test('test_SiteDiagram_withTelemetry_containsDataBeadGroups', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: createTelemetry(), selectedDeviceId: selected })),
    )
    // With telemetry, data-bead groups should exist
    expect(html).toContain('data-bead=')
    // Transform should include scale
    const beadGroups = html.match(/<g[^>]*data-bead="[^"]*"[^>]*>/g) ?? []
    expect(beadGroups.length).toBeGreaterThan(0)
    expect(beadGroups.every((g) => g.includes('scale('))).toBe(true)
  })

  test('test_SiteDiagram_withoutTelemetry_noDataBead', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: undefined })),
    )
    expect(html).not.toContain('data-bead=')
  })

  test('test_SiteDiagram_editingWithLeafSelected_noTopLayerNoBeadsStripsStay', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: createTelemetry(), selectedDeviceId: selected, editing: true })),
    )
    expect(html).not.toContain('data-bead=')
    expect(riserIds(html)).toEqual([])
    expect(html).toContain(`data-strip="${SRV01_LEAF}"`)
  })

  test('test_SiteDiagram_allLayersHidden_noDataBead', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({
        telemetry: createTelemetry(),
        hidden: new Set(['physical', 'isis', 'ospf', 'sr', 'end'] as const),
      })),
    )
    expect(html).not.toContain('data-bead=')
  })

  test('test_SiteDiagram_physicalHidden_selectedLeafNoLinksNoBeads', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({
        telemetry: createTelemetry(),
        hidden: new Set(['physical'] as const),
        selectedDeviceId: selected,
      })),
    )
    // Leaf uplinks are physical-only; hiding physical removes them from visible,
    // so the focused leaf has no drawn spine link and no bead on one.
    expect(riserIds(html)).toEqual([])
    expect(beadKeys(html).filter((k) => k.includes('-leaf-'))).toEqual([])
  })

  test('test_SiteDiagram_leafSelected_drawsItsSpineLinksAndBeadsOnlyThere', () => {
    const htmlUnselected = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: createTelemetry(), selectedDeviceId: null })),
    )
    expect(riserIds(htmlUnselected)).toEqual([])
    expect(beadKeys(htmlUnselected)).toEqual([])

    const htmlSelected = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: createTelemetry(), selectedDeviceId: selected })),
    )
    // every spine link of the leaf on the top layer, a bead on the ones with fresh rates
    expect(riserIds(htmlSelected).sort()).toEqual([...srv01Uplinks].sort())
    const beads = beadKeys(htmlSelected)
    expect(beads.length).toBeGreaterThan(0)
    expect(beads.every((k) => srv01Uplinks.includes(k))).toBe(true)
  })

  test('test_SiteDiagram_glyphRectsIdentical_withAndWithoutTelemetry', () => {
    const htmlWithout = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: undefined })),
    )
    const htmlWith = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: createTelemetry() })),
    )
    // Extract glyph rect elements (data-node groups contain rects)
    const glyphRectsWithout = htmlWithout.match(/<g[^>]*data-node="[^"]*"[^>]*>[\s\S]*?<rect[^>]*\/>/g) ?? []
    const glyphRectsWith = htmlWith.match(/<g[^>]*data-node="[^"]*"[^>]*>[\s\S]*?<rect[^>]*\/>/g) ?? []
    // The number of glyph rects should be the same
    expect(glyphRectsWithout.length).toBe(glyphRectsWith.length)
  })

  test('test_SiteDiagram_focusedLinkBead_oneCombinedRow', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, diagramProps({ telemetry: createTelemetry(), selectedDeviceId: selected })),
    )
    // A spine-link bead is one pill (one rect) carrying both directions, up first
    const groups = html.split('data-bead="').slice(1)
    expect(groups.length).toBeGreaterThan(0)
    for (const g of groups) {
      expect(g.match(/<rect/g)).toHaveLength(1)
      expect(g.slice(g.indexOf('>') + 1).replace(/<[^>]+>/g, '')).toMatch(/^↑.+ ↓.+$/)
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// tooltipRowsFor: pure function tests (tooltip state stores target, not rows)
// ─────────────────────────────────────────────────────────────────────────────

describe('tooltipRowsFor', () => {
  const leafNode: LogicalNode = {
    id: 'leaf-1',
    name: 'leaf-1',
    tier: 'leaf',
    siteName: 'DC1',
    device: { id: 'leaf-1-id', name: 'leaf-1', siteName: 'DC1', roleName: 'switch_leaf', roleColor: '#888' },
    sid: null,
  }

  const spineNode: LogicalNode = {
    id: 'spine-01',
    name: 'spine-01',
    tier: 'spine',
    siteName: 'DC1',
    device: { id: 'spine-01-id', name: 'spine-01', siteName: 'DC1', roleName: 'switch_spine', roleColor: '#888' },
    sid: null,
  }

  const trunkEdge: LogicalEdge = {
    id: 'edge-1',
    a: 'leaf-1',
    b: 'spine-01',
    layers: { physical: { up: 1, total: 1, label: 'Ethernet1' } },
    members: [],
  }

  const makeRiserLive = (outBps: number, inBps: number): RiserLive => ({
    out: { bps: outBps, pct: 10 },
    in: { bps: inBps, pct: 5 },
    stale: false,
    perSpine: [{ edgeId: 'edge-1', spineId: 'spine-01', dirs: { out: { bps: outBps, pct: 10 }, in: { bps: inBps, pct: 5 }, stale: false } }],
  })

  const makeLinkDirs = (abBps: number, baBps: number): LinkDirs => ({
    ab: { bps: abBps, pct: 10 },
    ba: { bps: baBps, pct: 5 },
    stale: false,
  })

  test('test_tooltipRowsFor_sameNodeDifferentRates_differentRows', () => {
    // Same node target, two different riser rate maps -> two different row sets
    const nodes = [leafNode, spineNode]
    const edges = [trunkEdge]
    const glyphs = new Map([['spine-01', { label: 'spine-01' }]])

    const rates1 = new Map([['leaf-1', makeRiserLive(1_000_000_000, 500_000_000)]])
    const rates2 = new Map([['leaf-1', makeRiserLive(2_000_000_000, 1_000_000_000)]])
    const emptyTrunks = new Map<string, LinkDirs>()

    const rows1 = tooltipRowsFor({ kind: 'node', id: 'leaf-1' }, nodes, edges, rates1, emptyTrunks, glyphs)
    const rows2 = tooltipRowsFor({ kind: 'node', id: 'leaf-1' }, nodes, edges, rates2, emptyTrunks, glyphs)

    expect(rows1).not.toEqual(rows2)
    expect(rows1.join(' ')).toContain('1 Gbps')
    expect(rows2.join(' ')).toContain('2 Gbps')
  })

  test('test_tooltipRowsFor_unknownId_noRows', () => {
    const nodes = [leafNode]
    const edges = [trunkEdge]
    const emptyRisers = new Map<string, RiserLive>()
    const emptyTrunks = new Map<string, LinkDirs>()
    const glyphs = new Map<string, { label: string }>()

    const rows = tooltipRowsFor({ kind: 'node', id: 'unknown-node' }, nodes, edges, emptyRisers, emptyTrunks, glyphs)
    expect(rows).toEqual([])
  })

  test('test_tooltipRowsFor_edgeWithoutRates_plainRows', () => {
    const nodes = [leafNode, spineNode]
    const edges = [trunkEdge]
    const emptyRisers = new Map<string, RiserLive>()
    const emptyTrunks = new Map<string, LinkDirs>()
    const glyphs = new Map<string, { label: string }>()

    const rows = tooltipRowsFor({ kind: 'edge', id: 'edge-1' }, nodes, edges, emptyRisers, emptyTrunks, glyphs)
    expect(rows.length).toBeGreaterThan(0)
    // Should have the layer info but no direction rows
    expect(rows.some(r => r.includes('Ethernet1'))).toBe(true)
    expect(rows.some(r => r.includes('→'))).toBe(false)
  })

  test('test_tooltipRowsFor_edgeWithRates_perDirectionRows', () => {
    const nodes = [leafNode, spineNode]
    const edges = [trunkEdge]
    const emptyRisers = new Map<string, RiserLive>()
    const trunkRates = new Map([['edge-1', makeLinkDirs(1_000_000_000, 500_000_000)]])
    const glyphs = new Map<string, { label: string }>()

    const rows = tooltipRowsFor({ kind: 'edge', id: 'edge-1' }, nodes, edges, emptyRisers, trunkRates, glyphs)
    expect(rows.length).toBeGreaterThan(0)
    // Should have direction rows with arrows
    expect(rows.some(r => r.includes('→'))).toBe(true)
    expect(rows.some(r => r.includes('1 Gbps'))).toBe(true)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Beads component
// ─────────────────────────────────────────────────────────────────────────────

describe('Beads', () => {
  test('test_Beads_textElement_usesSansSerifFontFamily', () => {
    const bead = {
      key: 'node-1',
      x: 100,
      y: 200,
      w: 60,
      rows: [{ text: '↑ 1 Gbps', color: '#22c55e' }],
      slot: 0,
    }
    const html = renderToStaticMarkup(
      createElement(Beads, { beads: [bead], scale: 1 }),
    )

    // The text element must use the diagram's sans-serif stack
    expect(html).toContain('font-family="ui-sans-serif, system-ui, sans-serif"')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Board layers: Tiles, Strips, Edges base / top
// ─────────────────────────────────────────────────────────────────────────────

const board = layoutSiteDiagram(fabricGraph, fabricRacks, 'DC1')
const [SPINE_1, SPINE_2] = board.spineOrder as [string, string]
const withoutSpines = (graph: typeof ams1Graph) => {
  const spine = new Set(graph.nodes.filter((n) => n.tier === 'spine').map((n) => n.id))
  return { ...graph, nodes: graph.nodes.filter((n) => !spine.has(n.id)), edges: graph.edges.filter((e) => !spine.has(e.a) && !spine.has(e.b)) }
}
const allFabricEdges = new Set(fabricGraph.edges.map((e) => e.id))
const fabricEdgeById = new Map(fabricGraph.edges.map((e) => [e.id, e]))

const attrs = (tag: string): Record<string, string> =>
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]))
/** Every tag carrying `attr`, as an attribute record. */
const tagsWith = (html: string, attr: string) =>
  (html.match(new RegExp(`<\\w+ [^>]*${attr}="[^"]*"[^>]*>`, 'g')) ?? []).map(attrs)
const stripMarkup = (html: string, id: string) => html.match(new RegExp(`<g data-strip="${id}">(.*?)</g>`))?.[1] ?? ''
/** The first text element: its attributes plus `text`. */
const textTag = (html: string): Record<string, string> | null => {
  const m = html.match(/<text([^>]*)>([^<]*)<\/text>/)
  return m ? { ...attrs(m[1]!), text: m[2]! } : null
}
/** [spineId, text] of every spine total. */
const spineTotals = (html: string) =>
  [...html.matchAll(/<text[^>]*data-spine-total="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]])
/** [spineId, opacity] of every spine total. */
const totalOpacities = (html: string) => tagsWith(html, 'data-spine-total').map((t) => [t['data-spine-total'], t.opacity])
/** The opacity in a glyph group's style. */
const glyphGroupOpacity = (html: string, id: string) =>
  tagsWith(html, 'data-node').find((g) => g['data-node'] === id)?.style?.match(/opacity:([\d.]+)/)?.[1]
const fabricRoleOf = new Map(fabricGraph.nodes.flatMap((n) => (editableRole(n) ? [[n.id, editableRole(n)!] as const] : [])))

/** Leaf-side rates on every spine link: toward spine 1 tx 1G rx 200M, toward spine 2 tx 500M rx 100M. */
function boardTelemetry(): SiteTelemetry {
  const devices: SiteTelemetry['devices'] = {}
  for (const edge of fabricGraph.edges) {
    const spine = [edge.a, edge.b].find((id) => board.spineOrder.includes(id))
    if (!spine) continue
    const [txBps, rxBps] = spine === SPINE_1 ? [1e9, 200e6] : [500e6, 100e6]
    for (const m of edge.members) {
      const leafEnd = m.a!.deviceName === spine ? m.b! : m.a!
      ;(devices[leafEnd.deviceName!] ??= {})[leafEnd.name] = { rxBps, txBps, capacityBps: 10e9, stale: false }
    }
  }
  return { devices }
}

/** The rates the board memo computes: per node over its visible uplinks, per spine over its visible risers. */
function boardRates(visible: ReadonlySet<string>, telemetry: SiteTelemetry) {
  const live = (nodeId: string, edgeIds: string[]) =>
    riserLive(nodeId, edgeIds.filter((id) => visible.has(id)).map((id) => fabricEdgeById.get(id)!), telemetry)
  const nodes = new Map<string, RiserLive>()
  for (const [nodeId, ups] of board.uplinks) {
    const l = live(nodeId, ups.map((u) => u.edgeId))
    if (l) nodes.set(nodeId, l)
  }
  const spines = new Map<string, RiserLive>()
  for (const spineId of board.spineOrder) {
    const l = live(spineId, board.edges.filter((e) => e.kind === 'riser' && (e.a === spineId || e.b === spineId)).map((e) => e.id))
    if (l) spines.set(spineId, l)
  }
  return { nodes, spines }
}

const boardColors = (telemetry: SiteTelemetry) =>
  new Map(fabricGraph.edges.map((e) => [e.id, edgeStyle(e, siteEdgeLive(e, telemetry))]))

function renderStrips(over: Partial<ComponentProps<typeof Strips>> = {}) {
  const telemetry = boardTelemetry()
  const visible = over.visible ?? allFabricEdges
  return renderToStaticMarkup(
    createElement(Strips, { layout: board, colors: boardColors(telemetry), visible, ...boardRates(visible, telemetry), lens: null, focus: null, ...over }),
  )
}

describe('Tiles', () => {
  const tiles = (layout: SiteDiagramLayout, editing = false) =>
    renderToStaticMarkup(createElement(Tiles, { layout, editing, onBackgroundClick: vi.fn() }))

  test('test_Tiles_fabric_oneTilePerColumnWithRackName', () => {
    const html = tiles(board)
    const rects = tagsWith(html, 'data-tile')
    expect(rects.map((r) => r['data-tile'])).toEqual(board.columns.map((c) => c.key))
    const c = board.columns[0]!
    expect(rects[0]).toMatchObject({
      x: `${c.x}`, y: `${c.y}`, width: `${c.w}`, height: `${c.h}`, rx: '3',
      fill: '#ffffff', 'fill-opacity': '1', stroke: theme.hud.border, 'vector-effect': 'non-scaling-stroke',
    })
    for (const name of ['NET-01', 'NET-02', 'NET-03', 'NET-04', 'SRV-01', 'SRV-02']) expect(html).toContain(`>${name}</text>`)
    expect(textTag(html)).toMatchObject({ x: `${c.x + 4}`, y: `${c.labelY}`, 'font-size': '10', fill: theme.text.primary, text: 'NET-01' })
    expect(html).not.toContain('tabindex')
  })

  test('test_Tiles_editing_fillOpacityPointSix', () => {
    expect(tagsWith(tiles(board, true), 'data-tile').map((r) => r['fill-opacity'])).toEqual(board.columns.map(() => '0.6'))
  })

  test('test_Tiles_unrackedLeaves_otherIsOneTileWithoutRepeatedName', () => {
    const layout = layoutSiteDiagram(fabricGraph, fabricRacks.filter((r) => r.name !== 'SRV-02'), 'DC1')
    const other = layout.columns.find((c) => c.key === OTHER)!
    const html = tiles(layout)
    const rects = tagsWith(html, 'data-tile').filter((r) => r['data-tile'] === OTHER)
    expect(rects).toHaveLength(1)
    expect(rects[0]).toMatchObject({ width: `${other.w}`, height: `${other.h}` })
    // its hall header already reads "other"
    expect(html).not.toContain('>other</text>')
  })
})

describe('Strips', () => {
  const leaf = 'DC1-leaf-c1'
  const pill = 'DC1-bleaf-05'

  test('test_Strips_fabric_oneStripPerUplinkNodeCellsInSpineOrder', () => {
    const html = renderStrips()
    // loose text for sight only: the device groups carry the accessible names
    expect(html.startsWith('<g pointer-events="none" aria-hidden="true">')).toBe(true)
    expect(tagsWith(html, 'data-strip').map((g) => g['data-strip'])).toEqual([...board.uplinks.keys()])
    for (const id of board.uplinks.keys()) {
      expect(tagsWith(stripMarkup(html, id), 'data-cell').map((c) => c['data-cell']), id).toEqual(board.spineOrder)
    }
  })

  test('test_Strips_leafRow_cellsFromRowLeftThenTotalText', () => {
    const html = renderStrips()
    const g = board.glyphs.get(leaf)!
    const strip = stripMarkup(html, leaf)
    // cellsW = tileWidth(2) - 2 * 4 - 4 - 66 = 92 - 78 = 14: two 6.5-wide cells, gap 1, 10 high in the 12-high row
    expect(tagsWith(strip, 'data-cell').map(({ x, y, width, height }) => ({ x, y, width, height }))).toEqual([
      { x: `${g.x}`, y: `${g.y + 1}`, width: '6.5', height: '10' },
      { x: `${g.x + 7.5}`, y: `${g.y + 1}`, width: '6.5', height: '10' },
    ])
    // text from cellsW + TEXT_GAP = 18
    expect(textTag(strip)).toMatchObject({
      x: `${g.x + 18}`, y: `${g.y + 6}`, 'font-size': '8', 'text-anchor': 'start', fill: theme.text.secondary, text: '↑1.5G ↓300M',
    })
  })

  test('test_Strips_everyRow_textEqualsStripOf', () => {
    const telemetry = boardTelemetry()
    const { nodes } = boardRates(allFabricEdges, telemetry)
    const html = renderStrips()
    for (const [id, ups] of board.uplinks) {
      const outArrow = board.glyphs.get(id)!.y < board.glyphs.get(SPINE_1)!.y ? '↓' : '↑'
      const expected = stripOf(board.spineOrder, ups, boardColors(telemetry), allFabricEdges, nodes.get(id), outArrow, null).text
      expect(textTag(stripMarkup(html, id))?.text, id).toBe(expected)
    }
  })

  test('test_Strips_noTelemetry_noTextCellsInNoDataColour', () => {
    // no colour entries at all: a visible uplink is still a live cell, drawn in the no-data green
    const html = renderStrips({ colors: new Map(), nodes: new Map(), spines: new Map() })
    expect(html).not.toContain('<text')
    const cells = tagsWith(html, 'data-cell')
    expect(cells).toHaveLength(board.uplinks.size * board.spineOrder.length)
    expect(cells.every((c) => c['data-state'] === 'live' && c.fill === theme.cable.up)).toBe(true)
  })

  test('test_Strips_borderLeafPill_stripUnderPillReadsInThenOut', () => {
    const g = board.glyphs.get(pill)!
    const strip = stripMarkup(renderStrips(), pill)
    const bottom = g.y + g.h
    // the leaf-row cellsW of 14, centred under the pill (from - 7), 3 below it; the second cell at - 7 + 6.5 + 1
    expect(tagsWith(strip, 'data-cell').map(({ x, y, height }) => ({ x, y, height }))).toEqual([
      { x: `${g.x + g.w / 2 - 7}`, y: `${bottom + 3}`, height: '10' },
      { x: `${g.x + g.w / 2 + 0.5}`, y: `${bottom + 3}`, height: '10' },
    ])
    const text = textTag(strip)!
    expect(text).toMatchObject({ x: `${g.x + g.w / 2}`, 'text-anchor': 'middle', 'font-size': '8', text: '↑300M ↓1.5G' })
    expect(Number(text.y) - 4).toBeGreaterThanOrEqual(bottom + 13)
    expect(Number(text.y) + 4).toBeLessThanOrEqual(bottom + 22)
  })

  test('test_Strips_hiddenUplink_cellNoneAndTotalLower', () => {
    const visible = new Set([...allFabricEdges].filter((id) => id !== `${leaf}~${SPINE_2}`))
    const strip = stripMarkup(renderStrips({ visible }), leaf)
    const g = board.glyphs.get(leaf)!
    const cells = tagsWith(strip, 'data-cell')
    expect(cells.map((c) => c['data-state'])).toEqual(['live', 'none'])
    // a 2x2 dot at the centre of the second cell (from 7.5, 6.5 wide)
    expect(cells[1]).toMatchObject({ x: `${g.x + 7.5 + 3.25 - 1}`, y: `${g.y + 1 + 5 - 1}`, width: '2', height: '2', fill: theme.hud.border })
    expect(textTag(strip)?.text).toBe('↑1.0G ↓200M')
  })

  test('test_Strips_downAdjacency_whiteCellWithDiagonal', () => {
    const colors = boardColors(boardTelemetry())
    colors.set(`${leaf}~${SPINE_1}`, { ...colors.get(`${leaf}~${SPINE_1}`)!, dashed: true })
    const strip = stripMarkup(renderStrips({ colors }), leaf)
    const [down, live] = tagsWith(strip, 'data-cell')
    expect(down).toMatchObject({ 'data-state': 'down', fill: '#ffffff', stroke: theme.cable.down })
    expect(live).toMatchObject({ 'data-state': 'live', fill: colors.get(`${leaf}~${SPINE_2}`)!.color })
    expect(strip.match(/<line /g)).toHaveLength(1)
  })

  test('test_Strips_spineTotals_outLeavesTheSpine', () => {
    const html = renderStrips()
    const s1 = board.glyphs.get(SPINE_1)!
    // 10 links per spine: out = the leaves' rx, in = their tx
    expect(spineTotals(html)).toEqual([
      [SPINE_1, 'out 2.0G · in 10G'],
      [SPINE_2, 'out 1.0G · in 5.0G'],
    ])
    expect(tagsWith(html, 'data-spine-total')[0]).toMatchObject({ x: `${s1.x + 8}`, y: `${s1.y + 24}`, 'font-size': '9' })
  })

  test('test_Strips_spineTotals_staleNullDirectionAndNoData', () => {
    const dirs = (out: number | null, inn: number | null, stale = false): RiserLive => ({
      out: { bps: out, pct: null }, in: { bps: inn, pct: null }, stale, perSpine: [],
    })
    const totals = (spines: Map<string, RiserLive>) => spineTotals(renderStrips({ spines }))
    expect(totals(new Map([[SPINE_1, dirs(1e9, 2e9, true)], [SPINE_2, dirs(null, null)]]))).toEqual([[SPINE_1, 'stale']])
    expect(totals(new Map([[SPINE_2, dirs(null, 2e9)]]))).toEqual([[SPINE_2, 'out – · in 2.0G']])
  })

  test('test_Strips_lens_perSpineTextsDimOtherSpineDashForUnlinked', () => {
    const visible = new Set([...allFabricEdges].filter((id) => id !== `${leaf}~${SPINE_2}`))
    const html = renderStrips({ visible, lens: SPINE_2 })
    expect(textTag(stripMarkup(html, 'DC1-leaf-c2'))?.text).toBe('↑500M ↓100M')
    expect(textTag(stripMarkup(html, pill))?.text).toBe('↑100M ↓500M')
    const unlinked = textTag(stripMarkup(html, leaf))
    expect(unlinked).toMatchObject({ text: '–', fill: theme.text.muted })
    const cells = tagsWith(html, 'data-cell')
    expect(cells.filter((c) => c['data-cell'] === SPINE_1).every((c) => c.opacity === '0.25')).toBe(true)
    expect(cells.filter((c) => c['data-cell'] === SPINE_2).every((c) => c.opacity === undefined)).toBe(true)
  })

  test('test_Strips_previewRole_spineTotalsTakeTheirBlocksOpacity', () => {
    const glyphs = (previewRole: string) => renderToStaticMarkup(createElement(Glyphs, {
      layout: board, focus: null, editing: true, roleOf: fabricRoleOf, previewRole, onNodeClick: vi.fn(), onNodeEnter: vi.fn(), onNodeLeave: vi.fn(),
    }))
    const spineRole = fabricRoleOf.get(SPINE_1)!
    const leafRole = fabricRoleOf.get(leaf)!
    for (const [previewRole, expected] of [[spineRole, '1'], [leafRole, '0.35']] as const) {
      const html = renderStrips({ previewRole, roleOf: fabricRoleOf })
      expect(totalOpacities(html), previewRole).toEqual([[SPINE_1, expected], [SPINE_2, expected]])
      expect([SPINE_1, SPINE_2].map((id) => glyphGroupOpacity(glyphs(previewRole), id)), previewRole).toEqual([expected, expected])
      // cells and leaf texts dim only by the lens
      expect(tagsWith(html, 'data-cell').every((c) => c.opacity === undefined)).toBe(true)
      expect(textTag(stripMarkup(html, leaf))).not.toHaveProperty('opacity')
    }
  })
})

describe('Edges board layers', () => {
  const renderEdges = (layout: SiteDiagramLayout, graph: typeof fabricGraph, over: Partial<EdgesProps> & Pick<EdgesProps, 'layer'>) =>
    renderToStaticMarkup(
      createElement(Edges, {
        layout,
        edgeById: new Map(graph.edges.map((e) => [e.id, e])),
        visible: new Set(graph.edges.map((e) => e.id)),
        colors: new Map<string, EdgeStyle>(),
        focus: null,
        onEdgeEnter: vi.fn(),
        onEdgeLeave: vi.fn(),
        ...over,
      }),
    )
  const kinds = (html: string) => tagsWith(html, 'data-kind').map((p) => p['data-kind'])
  const hitPaths = (html: string) => html.match(/stroke="transparent"/g)?.length ?? 0
  const top = (id: string, over: Partial<EdgesProps> = {}) =>
    renderEdges(board, fabricGraph, { layer: 'top', focusId: id, focus: focusOf(board, id), ...over })

  test('test_Edges_top_leafFocus_visibleRisersHaloedDashedNoHitPaths', () => {
    const leaf = 'DC1-leaf-c1'
    const visible = new Set([...allFabricEdges].filter((id) => id !== `${leaf}~${SPINE_1}`))
    const colors = new Map([[`${leaf}~${SPINE_2}`, { color: '#123456', width: 1, dashed: true }]])
    const html = top(leaf, { visible, colors })
    expect(html.startsWith('<g pointer-events="none"')).toBe(true)
    expect(hitPaths(html)).toBe(0)
    const lines = tagsWith(html, 'data-edge')
    expect(lines.map((p) => p['data-edge'])).toEqual([`${leaf}~${SPINE_2}`])
    expect(lines[0]).toMatchObject({ stroke: '#123456', 'stroke-width': '2', 'stroke-dasharray': '4 2' })
    const halos = tagsWith(html, 'stroke-opacity')
    expect(halos).toEqual([expect.objectContaining({ stroke: '#ffffff', 'stroke-width': '6', 'stroke-opacity': '0.85', 'vector-effect': 'non-scaling-stroke' })])
  })

  test('test_Edges_top_spineFocus_noRiserPaths', () => {
    expect(kinds(top(SPINE_1))).toEqual([])
  })

  test('test_Edges_top_borderLeafFocus_risersOnlyNoTrunks', () => {
    expect(kinds(top('DC1-bleaf-05'))).toEqual(['riser', 'riser'])
  })

  test('test_Edges_top_noFocus_rendersNothing', () => {
    expect(renderEdges(board, fabricGraph, { layer: 'top', focusId: null })).toBe('')
  })

  test('test_Edges_base_spineSite_trunksOnlyWithHitPaths', () => {
    const layout = layoutSiteDiagram(ams1Graph, ams1Racks, 'AMS1')
    const trunks = layout.edges.filter((e) => e.kind === 'trunk').length
    const atRest = renderEdges(layout, ams1Graph, { layer: 'base' })
    expect(new Set(kinds(atRest))).toEqual(new Set(['trunk']))
    expect(kinds(atRest)).toHaveLength(trunks)
    expect(hitPaths(atRest)).toBe(trunks)
    // a node's local and uplink edges stay off the base layer even when it is focused
    const local = layout.edges.find((e) => e.kind === 'local')!
    expect(new Set(kinds(renderEdges(layout, ams1Graph, { layer: 'base', focus: focusOf(layout, local.a) })))).toEqual(new Set(['trunk']))
  })

  test('test_Edges_base_noSpineSite_uplinksDrawnAtRest', () => {
    const graph = withoutSpines(ams1Graph)
    const layout = layoutSiteDiagram(graph, ams1Racks, 'AMS1')
    const uplinks = layout.edges.filter((e) => e.kind === 'uplink').length
    expect(uplinks).toBeGreaterThan(0)
    expect(kinds(renderEdges(layout, graph, { layer: 'base' })).filter((k) => k === 'uplink')).toHaveLength(uplinks)
  })
})

describe('glyphOpacity', () => {
  const focus = { nodes: new Set(['a']), edges: new Set<string>() }
  const roleOf = new Map([['a', 'leaf'], ['b', 'spine']])

  test('test_glyphOpacity_noFocusNoPreview_full', () => {
    expect(glyphOpacity('b', null, null, roleOf)).toBe(1)
  })

  test('test_glyphOpacity_focus_insideFullOutsideDimmed', () => {
    expect([glyphOpacity('a', focus, null, roleOf), glyphOpacity('b', focus, null, roleOf)]).toEqual([1, 0.35])
  })

  test('test_glyphOpacity_previewRole_winsOverFocus', () => {
    expect([glyphOpacity('a', focus, 'spine', roleOf), glyphOpacity('b', focus, 'spine', roleOf)]).toEqual([0.35, 1])
    // no role: never previewed
    expect(glyphOpacity('c', null, 'spine', roleOf)).toBe(0.35)
  })
})

describe('Glyphs board look', () => {
  const render = (over: Partial<ComponentProps<typeof Glyphs>> = {}) =>
    renderToStaticMarkup(createElement(Glyphs, { layout: board, focus: null, onNodeClick: vi.fn(), onNodeEnter: vi.fn(), onNodeLeave: vi.fn(), ...over }))
  const group = (html: string, id: string) => html.match(new RegExp(`<g data-node="${id}"[^>]*>(.*?)</g>`))?.[1] ?? ''
  const rects = (html: string) => tagsWith(html, 'height')

  test('test_Glyphs_rackRow_transparentRowAccentWhenFocusedOrPreviewed', () => {
    const leaf = 'DC1-leaf-c1'
    const g = board.glyphs.get(leaf)!
    expect(rects(group(render(), leaf))[0]).toMatchObject({ x: `${g.x}`, y: `${g.y}`, width: `${g.w}`, height: `${g.h}`, fill: 'transparent', stroke: 'none' })
    const focused = render({ focus: focusOf(board, leaf), focusId: leaf })
    expect(rects(group(focused, leaf))[0]).toMatchObject({ stroke: theme.hud.accent })
    // a neighbour in focus is not the focus node: no accent
    expect(rects(group(focused, 'DC1-leaf-c2'))[0]).toMatchObject({ stroke: 'none' })
    const roleOf = new Map([[leaf, 'switch_leaf']])
    const previewed = render({ editing: true, roleOf, previewRole: 'switch_leaf' })
    expect(rects(group(previewed, leaf))[0]).toMatchObject({ stroke: theme.hud.accent })
  })

  test('test_Glyphs_rackRow_labelOnlyWithoutUplinks', () => {
    const html = render()
    // a row with spine links shows its strip, not a label
    expect(group(html, 'DC1-leaf-c1')).not.toContain('<text')
    const bare = [...board.glyphs.values()].filter((g) => g.band === 'rack' && !board.uplinks.has(g.id))
    expect(bare.length).toBeGreaterThan(0)
    for (const g of bare) {
      // left-aligned: SVG's default anchor, from x + 2
      expect(textTag(group(html, g.id))).toMatchObject({ x: `${g.x + 2}`, 'font-size': '8', fill: theme.text.primary, text: g.label })
      expect(textTag(group(html, g.id))).not.toHaveProperty('text-anchor')
    }
  })

  test('test_Glyphs_rackRowWithoutUplinks_longNameFitsAsMiddleEllipsis', () => {
    const bare = [...board.glyphs.values()].find((g) => g.band === 'rack' && !board.uplinks.has(g.id))!
    const name = 'leaf-oob-mgmt-sw-01-ab' // 22 characters
    const layout = { ...board, glyphs: new Map(board.glyphs).set(bare.id, { ...bare, label: name }) }
    const html = render({ layout })
    // fitLabel(name, 16): six characters each side of the ellipsis
    expect(textTag(group(html, bare.id))?.text).toBe('leaf-o...-01-ab')
    // the group keeps the full id for assistive tech
    expect(tagsWith(html, 'data-node').find((g) => g['data-node'] === bare.id)?.['aria-label']).toBe(bare.id)
  })

  test('test_Glyphs_spineBlock_whiteBlockRoleSwatchNameLeftOnFirstLine', () => {
    const g = board.glyphs.get(SPINE_1)!
    const html = group(render(), SPINE_1)
    const [block, swatch] = rects(html)
    expect(block).toMatchObject({ x: `${g.x}`, y: `${g.y}`, width: `${g.w}`, height: `${g.h}`, fill: '#ffffff', stroke: theme.text.primary, 'stroke-width': '1.3' })
    expect(swatch).toMatchObject({ width: '7', height: '7', fill: g.roleColor ?? theme.tier.spine })
    const name = textTag(html)!
    expect(name).toMatchObject({ 'font-size': '12', text: g.label })
    expect(name).not.toHaveProperty('text-anchor')
    expect(Number(name.x)).toBeGreaterThan(Number(swatch!.x) + 7)
    expect(Number(name.y)).toBeLessThan(g.y + g.h / 2)
  })

  test('test_Glyphs_pill_unchangedWhiteRoleStrokeCentredLabel', () => {
    const pill = 'DC1-bleaf-05'
    const g = board.glyphs.get(pill)!
    const html = group(render(), pill)
    expect(rects(html)).toEqual([expect.objectContaining({ fill: '#ffffff', stroke: g.roleColor ?? theme.tier.core })])
    expect(textTag(html)).toMatchObject({ x: `${g.x + g.w / 2}`, 'text-anchor': 'middle', 'font-size': '12', text: g.label })
  })
})

describe('SiteDiagram board mounted', () => {
  const deviceOf = (id: string) => fabricGraph.nodes.find((n) => n.id === id)!.device!.id
  const render = (over: Partial<SiteDiagramProps> = {}) =>
    renderToStaticMarkup(createElement(SiteDiagram, fabricDiagramProps({ telemetry: boardTelemetry(), ...over })))
  const risers = (html: string) => [...html.matchAll(/data-edge="([^"]+)" data-kind="riser"/g)].map((m) => m[1]!)
  const beads = (html: string) => [...html.matchAll(/data-bead="([^"]+)"/g)].map((m) => m[1]!)

  test('test_SiteDiagram_mountsTilesWithHallAndStripsAtRest', () => {
    const html = render()
    expect(tagsWith(html, 'data-tile').map((t) => [t['data-tile'], t['data-location']])).toEqual(board.columns.map((c) => [c.key, c.location ?? '']))
    expect(tagsWith(html, 'data-strip').map((s) => s['data-strip'])).toEqual([...board.uplinks.keys()])
    expect(risers(html)).toEqual([])
    expect(beads(html)).toEqual([])
  })

  test('test_SiteDiagram_leafSelected_topLayerRisersAndOneBeadPerLink', () => {
    const leaf = 'DC1-leaf-c1'
    const links = board.uplinks.get(leaf)!.map((u) => u.edgeId).sort()
    const html = render({ selectedDeviceId: deviceOf(leaf) })
    expect(risers(html).sort()).toEqual(links)
    expect(beads(html).sort()).toEqual(links)
  })

  test('test_SiteDiagram_spineSelected_lensOnStripsNoRisersNoBeads', () => {
    const html = render({ selectedDeviceId: deviceOf(SPINE_1) })
    expect(risers(html)).toEqual([])
    expect(beads(html)).toEqual([])
    const cells = tagsWith(html, 'data-cell')
    expect(cells.filter((c) => c['data-cell'] === SPINE_2).every((c) => c.opacity === '0.25')).toBe(true)
    expect(cells.filter((c) => c['data-cell'] === SPINE_1).every((c) => c.opacity === undefined)).toBe(true)
    // the leaf's text is its share of the lens spine: tx 1G, rx 200M toward spine 1
    expect(textTag(stripMarkup(html, 'DC1-leaf-c1'))?.text).toBe('↑1.0G ↓200M')
  })

  test('test_SiteDiagram_liveTelemetry_spineTotalsLeafStripAndBeadReadRealRates', () => {
    // the component's own rates memo: 10 links per spine, leaf side toward spine 1 tx 1G rx 200M,
    // toward spine 2 tx 500M rx 100M; a spine's out is its leaves' rx
    const atRest = render()
    expect(spineTotals(atRest)).toEqual([[SPINE_1, 'out 2.0G · in 10G'], [SPINE_2, 'out 1.0G · in 5.0G']])
    expect(textTag(stripMarkup(atRest, 'DC1-leaf-c1'))?.text).toBe('↑1.5G ↓300M')
    // selected: a bead on each spine link, up (leaf tx) first
    const selected = render({ selectedDeviceId: deviceOf('DC1-leaf-c1') })
    const beadText = (id: string) => selected.match(new RegExp(`data-bead="${id}"[^>]*>(.*?)</text>`))?.[1]?.replace(/<[^>]+>/g, '')
    expect(beadText(`DC1-leaf-c1~${SPINE_1}`)).toBe('↑1 Gbps ↓200 Mbps')
  })

  test('test_SiteDiagram_leafSelected_totalOfAnUnlinkedSpineDimsWithItsBlock', () => {
    // leaf-c1 without its spine-2 link: spine 2 falls outside the leaf's focus
    const graph = { ...fabricGraph, edges: fabricGraph.edges.filter((e) => e.id !== `DC1-leaf-c1~${SPINE_2}`) }
    const html = render({ graph, selectedDeviceId: deviceOf('DC1-leaf-c1') })
    expect(totalOpacities(html)).toEqual([[SPINE_1, '1'], [SPINE_2, '0.35']])
    expect([SPINE_1, SPINE_2].map((id) => glyphGroupOpacity(html, id))).toEqual(['1', '0.35'])
    expect(tagsWith(html, 'data-cell').every((c) => c.opacity === undefined)).toBe(true)
  })

  test('test_SiteDiagram_editingLeafSelected_noTopLayerNoBeads', () => {
    const html = render({ selectedDeviceId: deviceOf('DC1-leaf-c1'), editing: true })
    expect(risers(html)).toEqual([])
    expect(beads(html)).toEqual([])
    expect(tagsWith(html, 'data-strip')).toHaveLength(board.uplinks.size)
  })

  test('test_SiteDiagram_editing_everyGlyphKeepsItsDataNodeGroupDraggableByRole', () => {
    const layout = layoutSiteDiagram(fabricGraph, fabricRacks, 'DC1', null, true)
    const groups = tagsWith(render({ editing: true }), 'data-node')
    expect(groups.map((g) => g['data-node']).sort()).toEqual([...layout.glyphs.keys()].sort())
    const draggable = fabricGraph.nodes.filter((n) => layout.glyphs.has(n.id) && editableRole(n)).map((n) => n.id).sort()
    expect(groups.filter((g) => g['data-draggable'] === 'true').map((g) => g['data-node']).sort()).toEqual(draggable)
    expect(groups.every((g) => g.role === 'button')).toBe(true)
  })
})

describe('SiteDiagram link error highlighting', () => {
  const leaf = 'DC1-leaf-c1'
  const errEdgeId = `${leaf}~${SPINE_1}`

  function telemetryWithLeafError(): SiteTelemetry {
    const t = boardTelemetry()
    const edge = fabricGraph.edges.find((e) => e.id === errEdgeId)!
    const m = edge.members[0]!
    const leafEnd = m.a!.deviceName === SPINE_1 ? m.b! : m.a!
    t.devices[leafEnd.deviceName!]![leafEnd.name] = {
      rxBps: 200e6,
      txBps: 1e9,
      capacityBps: 10e9,
      stale: false,
      rxErrorsRate: 5.5,
      txErrorsRate: 0,
    }
    return t
  }

  test('test_Edges_base_erroringTrunkDrawsOrangeHaloPulsesMainStrokeAndPaintsLast', () => {
    const layout = layoutSiteDiagram(ams1Graph, ams1Racks, 'AMS1')
    const trunks = layout.edges.filter((e) => e.kind === 'trunk')
    expect(trunks.length).toBeGreaterThan(1)
    const firstTrunk = trunks[0]!
    const colors = new Map<string, EdgeStyle>(
      layout.edges.map((e) => [
        e.id,
        e.id === firstTrunk.id
          ? { color: '#ea580c', width: 3.5, dashed: false, erroring: true, errorRate: 8 }
          : { color: '#22c55e', width: 2, dashed: false },
      ]),
    )
    const html = renderToStaticMarkup(
      createElement(Edges, {
        layout,
        edgeById: new Map(ams1Graph.edges.map((e) => [e.id, e])),
        visible: new Set(ams1Graph.edges.map((e) => e.id)),
        colors,
        focus: null,
        onEdgeEnter: vi.fn(),
        onEdgeLeave: vi.fn(),
        layer: 'base',
      }),
    )
    // Error halo is warm amber-orange (#f97316) and main stroke gets link-error-pulse-line
    expect(html).toContain('stroke="#f97316"')
    expect(html).toContain('class="link-error-pulse-halo"')
    const drawn = tagsWith(html, 'data-edge')
    // Erroring trunk must be painted last (highest z-order among base trunks)
    expect(drawn[drawn.length - 1]!['data-edge']).toBe(firstTrunk.id)
    expect(drawn[drawn.length - 1]!.class).toBe('link-error-pulse-line')
    expect(drawn[drawn.length - 1]!.stroke).toBe('#ea580c')

    // Editing mode suppresses error animations and halo
    const editHtml = renderToStaticMarkup(
      createElement(Edges, {
        layout,
        edgeById: new Map(ams1Graph.edges.map((e) => [e.id, e])),
        visible: new Set(ams1Graph.edges.map((e) => e.id)),
        colors,
        focus: null,
        onEdgeEnter: vi.fn(),
        onEdgeLeave: vi.fn(),
        layer: 'base',
        editing: true,
      }),
    )
    expect(editHtml).not.toContain('link-error-pulse-halo')
    expect(editHtml).not.toContain('link-error-pulse-line')
  })

  test('test_SiteDiagram_erroringLeafRiser_surfacesTopCurveOrangeBeadPulsingCellAndRackDot', () => {
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ telemetry: telemetryWithLeafError() })),
    )

    // Auto-surfaced erroring riser appears on top layer WITHOUT selecting/hovering any leaf
    const topRisers = tagsWith(html, 'data-kind').filter((t) => t['data-kind'] === 'riser')
    expect(topRisers.map((t) => t['data-edge'])).toEqual([errEdgeId])
    expect(topRisers[0]!.class).toBe('link-error-pulse-line')
    expect(topRisers[0]!.stroke).toBe('#ea580c')
    expect(html).toContain('class="link-error-pulse-halo"')

    // Strip cell for the erroring uplink pulses warm orange
    const leafStrip = stripMarkup(html, leaf)
    const [cell1, cell2] = tagsWith(leafStrip, 'data-cell')
    expect(cell1).toMatchObject({ fill: '#ea580c', stroke: '#c2410c', class: 'link-error-pulse-cell' })
    expect(cell2!.class).toBeUndefined()

    // Rack tile owning the erroring leaf gets warm orange border and pulsing error dot
    const leafCol = board.columns.find((c) => c.glyphIds.includes(leaf))!
    const tileRect = tagsWith(html, 'data-tile').find((t) => t['data-tile'] === leafCol.key)!
    expect(tileRect.stroke).toBe('#fdba74')
    expect(html).toContain(`data-tile-error="${leafCol.key}"`)

    // Orange error bead appears for the surfaced erroring riser
    expect(html).toContain(`data-bead="${errEdgeId}"`)
    expect(html.replace(/<[^>]+>/g, '')).toContain('⚠ 5.5 err/s')

    // Editing mode hides surfaced error risers, error beads, and rack error dot
    const editHtml = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ telemetry: telemetryWithLeafError(), editing: true })),
    )
    expect(editHtml).not.toContain('data-kind="riser"')
    expect(editHtml).not.toContain('data-bead=')
    expect(editHtml).not.toContain('data-tile-error=')
    expect(editHtml).not.toContain('link-error-pulse-cell')

    // Under spine lens on SPINE_2, the erroring cell on SPINE_1 stays full opacity (never dimmed to 0.25)
    const spine2Id = fabricGraph.nodes.find((n) => n.id === SPINE_2)!.device!.id
    const lensHtml = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ telemetry: telemetryWithLeafError(), selectedDeviceId: spine2Id })),
    )
    const lensLeafStrip = stripMarkup(lensHtml, leaf)
    const [lensCell1] = tagsWith(lensLeafStrip, 'data-cell')
    expect(lensCell1!.class).toBe('link-error-pulse-cell')
    expect(lensCell1!.opacity).toBeUndefined()
  })

  test('test_SiteDiagram_erroringLocalEdge_flagsOwningRackTile', () => {
    // Pick two leaf glyphs in different racks and add a local inter-leaf edge between them
    const leafA = 'DC1-leaf-c1'
    const leafB = 'DC1-leaf-c2'
    const localEdgeId = `${leafA}~${leafB}`
    const localGraph = {
      ...fabricGraph,
      edges: [
        ...fabricGraph.edges,
        {
          id: localEdgeId,
          a: leafA,
          b: leafB,
          layers: { physical: { up: 1, total: 1, label: '1/1' } },
          members: [
            {
              id: 'c-local-err',
              a: { deviceName: leafA, name: 'Ethernet47' },
              b: { deviceName: leafB, name: 'Ethernet47' },
            },
          ],
        },
      ],
    }
    const tel = boardTelemetry()
    tel.devices[leafA]!['Ethernet47'] = {
      rxBps: 500e6,
      txBps: 500e6,
      capacityBps: 10e9,
      stale: false,
      rxErrorsRate: 3.0,
      txErrorsRate: 0,
    }
    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ graph: localGraph, telemetry: tel })),
    )
    const colA = board.columns.find((c) => c.glyphIds.includes(leafA))!
    const colB = board.columns.find((c) => c.glyphIds.includes(leafB))!
    expect(html).toContain(`data-tile-error="${colA.key}"`)
    expect(html).toContain(`data-tile-error="${colB.key}"`)
  })

  test('test_SiteDiagram_downLeafRiser_surfacesCrimsonTopCurveDownBeadPulsingCellAndRackDot', () => {
    const t = boardTelemetry()
    const edge = fabricGraph.edges.find((e) => e.id === errEdgeId)!
    const m = edge.members[0]!
    const leafEnd = m.a!.deviceName === SPINE_1 ? m.b! : m.a!
    const spineEnd = m.a!.deviceName === SPINE_1 ? m.a! : m.b!
    t.devices[leafEnd.deviceName!]![leafEnd.name] = {
      rxBps: 0,
      txBps: 0,
      capacityBps: 100e9,
      stale: false,
      operState: 'NOT_PRESENT',
    }
    if (spineEnd && t.devices[spineEnd.deviceName!]) {
      t.devices[spineEnd.deviceName!]![spineEnd.name] = {
        rxBps: 0,
        txBps: 0,
        capacityBps: 100e9,
        stale: false,
        operState: 'DOWN',
      }
    }

    const html = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ telemetry: t })),
    )

    // Auto-surfaced DOWN riser appears on top layer with crimson blink classes
    const topRisers = tagsWith(html, 'data-kind').filter((tag) => tag['data-kind'] === 'riser')
    expect(topRisers.map((tag) => tag['data-edge'])).toEqual([errEdgeId])
    expect(topRisers[0]!.class).toBe('link-down-blink-line')
    expect(topRisers[0]!.stroke).toBe('#dc2626')
    expect(html).toContain('class="link-down-blink-halo"')

    // Strip cell for the DOWN uplink pulses crimson
    const leafStrip = stripMarkup(html, leaf)
    const [cell1, cell2] = tagsWith(leafStrip, 'data-cell')
    expect(cell1).toMatchObject({ 'data-state': 'down', fill: '#dc2626', stroke: '#b91c1c', class: 'link-down-blink-pill' })
    expect(cell2!.class).toBeUndefined()

    // Rack tile owning the DOWN leaf gets crimson border and pulsing down dot
    const leafCol = board.columns.find((c) => c.glyphIds.includes(leaf))!
    const tileRect = tagsWith(html, 'data-tile').find((tag) => tag['data-tile'] === leafCol.key)!
    expect(tileRect.stroke).toBe('#fca5a5')
    expect(html).toContain(`data-tile-down="${leafCol.key}"`)

    // Crimson DOWN bead appears for the surfaced riser
    expect(html).toContain(`data-bead="${errEdgeId}"`)
    expect(html).toContain('class="link-down-blink-pill"')
    expect(html.replace(/<[^>]+>/g, '')).toContain('⚠ DOWN')

    // Under spine lens on SPINE_2, the DOWN cell on SPINE_1 stays full opacity
    const spine2Id = fabricGraph.nodes.find((n) => n.id === SPINE_2)!.device!.id
    const lensHtml = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ telemetry: t, selectedDeviceId: spine2Id })),
    )
    const lensLeafStrip = stripMarkup(lensHtml, leaf)
    const [lensCell1] = tagsWith(lensLeafStrip, 'data-cell')
    expect(lensCell1!.class).toBe('link-down-blink-pill')
    expect(lensCell1!.opacity).toBeUndefined()

    // Editing mode hides DOWN risers, beads, and rack down dot
    const editHtml = renderToStaticMarkup(
      createElement(SiteDiagram, fabricDiagramProps({ telemetry: t, editing: true })),
    )
    expect(editHtml).not.toContain('data-kind="riser"')
    expect(editHtml).not.toContain('data-bead=')
    expect(editHtml).not.toContain('data-tile-down=')
    expect(editHtml).not.toContain('link-down-blink-pill')
  })

  test('test_siteDiagram_transientEmptyTelemetry_preservesPrevBeadSlots', () => {
    const prev = [
      { edgeId: 'e1', x: 10, y: 20, label: '1.2G', color: '#0ea5e9', alert: false, down: false },
    ] as never[]
    // When a transient poll drops all edges (activeRateCount === 0), retain previous bead slot memory
    expect(selectRetainedBeadMemory(prev, [], 0)).toBe(prev)
    // When telemetry is present (activeRateCount > 0), adopt the new placed beads
    const next = [
      { edgeId: 'e1', x: 12, y: 22, label: '1.3G', color: '#0ea5e9', alert: false, down: false },
    ] as never[]
    expect(selectRetainedBeadMemory(prev, next, 1)).toBe(next)
  })

  test('test_siteDiagramAlertHalo_errorEdge_setsOpacityDirectlyWithoutDoublingStrokeOpacity', () => {
    const t = boardTelemetry()
    const edge = fabricGraph.edges.find((e) => e.id === errEdgeId)!
    const m = edge.members[0]!
    const end = m.a!.deviceName === SPINE_1 ? m.b! : m.a!
    t.devices[end.deviceName!] ??= {}
    t.devices[end.deviceName!]![end.name] = {
      rxBps: 1e9,
      txBps: 1e9,
      capacityBps: 100e9,
      stale: false,
      rxErrorsRate: 5,
    }
    const html = renderToStaticMarkup(createElement(SiteDiagram, fabricDiagramProps({ telemetry: t })))
    const haloMatch = html.match(/<path[^>]*class="link-error-pulse-halo"[^>]*>/)
    expect(haloMatch).not.toBeNull()
    expect(haloMatch![0]).toContain('opacity="0.45"')
    expect(haloMatch![0]).not.toContain('stroke-opacity')
  })

  test('test_siteDiagram_2sTelemetryPoll_doesNotReattachWheelListenerOrRerenderChips', () => {
    const prev = new Map<string, 'down' | 'error'>([['R1', 'error']])
    const same = new Map<string, 'down' | 'error'>([['R1', 'error']])
    const diff = new Map<string, 'down' | 'error'>([['R1', 'down']])
    expect(selectStableRackAlertMap(prev, same)).toBe(prev)
    expect(selectStableRackAlertMap(prev, diff)).toBe(diff)

    const src = readFileSync(fileURLToPath(new URL('./SiteDiagram.tsx', import.meta.url)), 'utf8')
    // Non-passive wheel listener attaches once via ref-backed effect, never churning on poll/view updates
    expect(src).toMatch(/addEventListener\('wheel',\s*handleWheel,\s*\{\s*passive:\s*false\s*\}\)[\s\S]*?\},\s*\[\]\)/)
    // Chips receives a memoized O(1) roleOf callback rather than inline safeGraph.nodes.find(...)
    expect(src).not.toContain('roleOf={(id) => safeGraph.nodes.find')
    // Top Edges layer is skipped when unfocused and no alertTopEdges exist
    expect(src).toContain('!editing && (focus !== null || alertTopEdges.size > 0)')
  })
})

describe('SiteDiagram fabric overlay and highlighter', () => {
  const sampleIndex: SiteFabricIndex = {
    site: 'DC1',
    updatedAt: '2026-12-08T12:00:00Z',
    vrfs: [
      {
        name: 'TENANT-PROD',
        l3Vni: 50001,
        devices: ['DC1-leaf-c1', 'DC1-leaf-c2'],
        bgpDownDevices: [],
      },
    ],
    vnis: [
      {
        vni: 50001,
        type: 'l3',
        vlan: null,
        vrf: 'TENANT-PROD',
        devices: ['DC1-leaf-c1', 'DC1-leaf-c2'],
        downDevices: ['DC1-leaf-c2'],
      },
      {
        vni: 10100,
        type: 'l2',
        vlan: '100',
        vrf: 'TENANT-PROD',
        devices: ['DC1-leaf-c1', 'DC1-leaf-c2'],
        downDevices: [],
      },
    ],
    esis: [
      {
        esi: '00:11:22:33:44:55:66:77:88:99',
        downCount: 0,
        members: [
          { device: 'DC1-leaf-c1', interface: 'Port-Channel10', operState: 'UP', designatedForwarder: true },
          { device: 'DC1-leaf-c2', interface: 'Port-Channel10', operState: 'UP', designatedForwarder: false },
        ],
      },
    ],
    devices: {
      'DC1-leaf-c1': {
        bgp: { established: 2, total: 2, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
        evpn: { eviCount: 2, l2VniCount: 1, l3VniCount: 1, esiCount: 1, esiDownCount: 0, stale: false },
        vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 1, l3VniCount: 1, vniDownCount: 0, remoteVtepCount: 2, stale: false },
      },
      'DC1-leaf-c2': {
        bgp: { established: 2, total: 2, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
        evpn: { eviCount: 2, l2VniCount: 1, l3VniCount: 1, esiCount: 1, esiDownCount: 0, stale: false },
        vxlan: { interface: 'Vxlan1', operState: 'DOWN', l2VniCount: 1, l3VniCount: 1, vniDownCount: 1, remoteVtepCount: 2, stale: false },
      },
      'DC1-bleaf-05': {
        bgp: { established: 1, total: 2, down: 1, evpnEstablished: 1, evpnTotal: 1, stale: false },
      },
      'DC1-bleaf-06': {
        evpn: { eviCount: 2, l2VniCount: 1, l3VniCount: 1, esiCount: 1, esiDownCount: 1, stale: false },
      },
    },
  }

  test('test_SiteDiagram_emptyFabricIndexAndNullHighlight_preservesPinnedDigest', () => {
    const html = renderToStaticMarkup(
      createElement(
        SiteDiagram,
        fabricDiagramProps({
          fabricIndex: { site: 'DC1', updatedAt: '2026-12-08T12:00:00Z', vrfs: [], vnis: [], esis: [], devices: {} },
          fabricHighlightOverride: null,
        }),
      ),
    )
    expect(createHash('sha256').update(html).digest('hex')).toBe(PINNED_FABRIC_MARKUP)
  })

  test('test_SiteDiagram_fabricFaultBadges_rendersVxlanEvpnBgpWithoutHighlightAndHidesInEditMode', () => {
    const html = renderToStaticMarkup(
      createElement(
        SiteDiagram,
        fabricDiagramProps({ fabricIndex: sampleIndex, fabricHighlightOverride: null }),
      ),
    )
    expect(html).toContain('data-fabric-fault="VXLAN!"')
    expect(html).toContain('data-fabric-fault="EVPN!"')
    expect(html).toContain('data-fabric-fault="BGP!"')
    expect(html).not.toContain('data-fabric-match="1"')

    const editHtml = renderToStaticMarkup(
      createElement(
        SiteDiagram,
        fabricDiagramProps({ fabricIndex: sampleIndex, fabricHighlightOverride: null, editing: true }),
      ),
    )
    expect(editHtml).not.toContain('data-fabric-fault=')
    expect(editHtml).not.toContain('data-fabric-match=')
  })

  test('test_SiteDiagram_fabricHighlight_dimsNonMatchingShowsEsiPillsAndSurfacesBridgingTopEdges', () => {
    const html = renderToStaticMarkup(
      createElement(
        SiteDiagram,
        fabricDiagramProps({
          fabricIndex: sampleIndex,
          fabricHighlightOverride: { kind: 'esi', value: '00:11:22:33:44:55:66:77:88:99' },
        }),
      ),
    )
    expect(html).toContain('data-fabric-match="1"')
    expect(html).toContain('data-fabric-badge="DF"')
    expect(html).toContain('data-fabric-badge="NON-DF"')
    expect(html).not.toContain('data-fabric-fault=')

    // Matched leaves and bridging spines stay opacity 1; unrelated leaf dims to 0.22
    expect(glyphGroupOpacity(html, 'DC1-leaf-c1')).toBe('1')
    expect(glyphGroupOpacity(html, 'DC1-leaf-c2')).toBe('1')
    expect(glyphGroupOpacity(html, SPINE_1)).toBe('1')
    expect(glyphGroupOpacity(html, SPINE_2)).toBe('1')
    expect(glyphGroupOpacity(html, 'DC1-leaf-e1')).toBe('0.22')

    // Spine-bridging riser edges surface on top layer
    const topRisers = tagsWith(html, 'data-kind').filter((t) => t['data-kind'] === 'riser').map((t) => t['data-edge'])
    expect(topRisers).toContain(`DC1-leaf-c1~${SPINE_1}`)
    expect(topRisers).toContain(`DC1-leaf-c2~${SPINE_1}`)
    expect(topRisers).not.toContain(`DC1-leaf-e1~${SPINE_1}`)

    // VNI highlight shows VNI UP and VNI DOWN pills
    const vniHtml = renderToStaticMarkup(
      createElement(
        SiteDiagram,
        fabricDiagramProps({
          fabricIndex: sampleIndex,
          fabricHighlightOverride: { kind: 'vni', value: 50001 },
        }),
      ),
    )
    expect(vniHtml).toContain('data-fabric-badge="VNI UP"')
    expect(vniHtml).toContain('data-fabric-badge="VNI DOWN"')
  })

  test('test_Edges_base_fabricActive_lightsMatchedEdgesDimsOthersAndPreservesDownEdges', () => {
    const layout = layoutSiteDiagram(ams1Graph, ams1Racks, 'AMS1')
    const trunks = layout.edges.filter((e) => e.kind === 'trunk')
    expect(trunks.length).toBeGreaterThan(2)
    const matchedTrunk = trunks[0]!
    const downTrunk = trunks[1]!
    const otherTrunk = trunks[2]!
    const colors = new Map<string, EdgeStyle>([
      [downTrunk.id, { color: '#dc2626', width: 3.5, dashed: true, down: true }],
    ])
    const html = renderToStaticMarkup(
      createElement(Edges, {
        layout,
        edgeById: new Map(ams1Graph.edges.map((e) => [e.id, e])),
        visible: new Set(ams1Graph.edges.map((e) => e.id)),
        colors,
        focus: null,
        onEdgeEnter: vi.fn(),
        onEdgeLeave: vi.fn(),
        layer: 'base',
        fabricActive: true,
        fabricEdges: new Set([matchedTrunk.id]),
      }),
    )
    const drawn = tagsWith(html, 'data-edge')
    expect(drawn.find((e) => e['data-edge'] === matchedTrunk.id)).toMatchObject({
      'stroke-opacity': '1',
      'stroke-width': '2',
    })
    expect(drawn.find((e) => e['data-edge'] === otherTrunk.id)).toMatchObject({
      'stroke-opacity': '0.15',
      'stroke-width': '1',
    })
    expect(drawn.find((e) => e['data-edge'] === downTrunk.id)).toMatchObject({
      'stroke-opacity': '1',
    })
  })

  test('test_SiteDiagram_zeroMatchHighlight_doesNotDimBaseTrunkEdges', () => {
    const healthyIndex: SiteFabricIndex = {
      site: 'AMS1',
      updatedAt: '2026-12-08T12:00:00Z',
      vrfs: [],
      vnis: [],
      esis: [],
      devices: {
        'AMS1-core-01': {
          bgp: { established: 2, total: 2, down: 0, evpnEstablished: 0, evpnTotal: 0, stale: false },
        },
      },
    }
    const html = renderToStaticMarkup(
      createElement(
        SiteDiagram,
        diagramProps({
          fabricIndex: healthyIndex,
          fabricHighlightOverride: { kind: 'faults' },
        }),
      ),
    )
    const trunks = tagsWith(html, 'data-edge').filter((e) => e['data-kind'] === 'trunk')
    expect(trunks.length).toBeGreaterThan(0)
    expect(trunks.every((e) => e['stroke-opacity'] === '1')).toBe(true)
  })

  test('test_tooltipRowsFor_appendsFabricRowsWithoutIpAddresses', () => {
    const node: LogicalNode = {
      id: 'DC1-leaf-c1',
      name: 'DC1-leaf-c1',
      tier: 'leaf',
      siteName: 'DC1',
      device: { id: 'd1', name: 'DC1-leaf-c1', siteName: 'DC1', roleName: 'switch_leaf', roleColor: '#22c55e' },
      sid: null,
    }
    const rows = tooltipRowsFor(
      { kind: 'node', id: 'DC1-leaf-c1' },
      [node],
      [],
      new Map(),
      new Map(),
      new Map(),
      sampleIndex,
    )
    expect(rows.some((r) => r.startsWith('BGP: 2/2 est · EVPN 2/2'))).toBe(true)
    expect(rows.some((r) => r.startsWith('EVPN: 2 EVIs'))).toBe(true)
    expect(rows.some((r) => r.startsWith('VXLAN: Vxlan1 UP'))).toBe(true)
  })

  test('test_SiteWorkspace_isolatesFabricHighlightAndPreservesShouldPollSiteDevices', () => {
    const wsSrc = readFileSync(fileURLToPath(new URL('../components/SiteWorkspace.tsx', import.meta.url)), 'utf8')
    expect(wsSrc).not.toContain('fabricHighlight')
    expect(wsSrc).toContain('shouldPollSiteDevices(flags.poll.siteTelemetry, flags.siteDiagram, Boolean(selectedDevice))')
    expect(wsSrc).toContain('shouldPollSiteFabricIndex(capabilities.telemetryAvailable, flags.siteDiagram, statusOpen, Boolean(siteDetail))')
  })

  test('test_SiteWorkspace_dispatchesOnEffectiveFabricViewModeAndShowsItInLayers', () => {
    const wsSrc = readFileSync(fileURLToPath(new URL('../components/SiteWorkspace.tsx', import.meta.url)), 'utf8')
    // Board whenever there is no fabric data or the layout is being edited, not the raw stored mode
    expect(wsSrc).toContain('effectiveFabricViewMode(fabricViewMode, fabricIndex, logicalEditActive)')
    expect(wsSrc).toContain("activeFabricViewMode === 'board' ? null : FABRIC_ALT_VIEWS[activeFabricViewMode]")
    expect(wsSrc).toContain('{FabricAltView ? (')
    // The switcher shows the rendered mode, and the hidden-rack count comes from the board's own filter
    expect(wsSrc).toContain('fabricViewMode={activeFabricViewMode}')
    expect(wsSrc).toContain('hiddenNonFabricCount={hiddenNonFabricCount}')
  })

  test('test_SiteWorkspace_altViewInsets_clearHudAndLayersPanelBaselineBoardUnchanged', () => {
    const wsSrc = readFileSync(fileURLToPath(new URL('../components/SiteWorkspace.tsx', import.meta.url)), 'utf8')
    // The alt views get a small top inset and a right inset clearing the Layers panel
    expect(wsSrc).toContain('insets={altViewInsets}')
    expect(wsSrc).toContain('top: ALT_VIEW_TOP + authHudOffset, right: LAYERS_PANEL_CLEARANCE')
    expect(wsSrc).toMatch(/const ALT_VIEW_TOP = (\d+)/)
    expect(Number(wsSrc.match(/const ALT_VIEW_TOP = (\d+)/)![1])).toBeLessThan(280)
    // The board keeps its baseline insets off a datacenter fabric and while editing
    expect(wsSrc).toContain('right: fabricSite ? LAYERS_PANEL_CLEARANCE : 16')
    expect(wsSrc).toContain('const fabricSite = isDatacenterFabricIndex(fabricIndex)')
    expect(wsSrc).toContain('right: LOGICAL_RULES_PANEL_WIDTH + 32')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Multi-plane fabric board (pods, spine badges, plane lenses)
// ─────────────────────────────────────────────────────────────────────────────

describe('SiteDiagram fabric board planes', () => {
  const bgpOf = (est: number, tot: number, over: Partial<NonNullable<SiteFabricIndexDevice['bgp']>> = {}) => ({
    established: est, total: tot, down: tot - est, evpnEstablished: 2, evpnTotal: 2, stale: false, ...over,
  })
  const vxlanOf = (l2: number, l3: number) => ({
    interface: 'Vxlan1', operState: 'UP', l2VniCount: l2, l3VniCount: l3, vniDownCount: 0, remoteVtepCount: 4, stale: false,
  })
  const ospfOf = (up: number, total: number) => ({ up, total, down: total - up, stale: false })
  // bleaf-01/02 and bleaf-03/04 form two pods; leaf-c1 is an L2+L3 VTEP, leaf-e1 an L2 VTEP;
  // leaf-e2 (NET-04) and leaf-c2 (SRV-02) are not in the index, SRV-02 holds no fabric device
  const boardIndex: SiteFabricIndex = {
    site: 'DC1',
    updatedAt: '2026-12-08T12:00:00Z',
    vrfs: [
      { name: 'VRF-ALPHA', l3Vni: 50001, devices: ['DC1-bleaf-01', 'DC1-bleaf-02', 'DC1-leaf-c1'], bgpDownDevices: [] },
      { name: 'VRF-BETA', l3Vni: null, devices: ['DC1-bleaf-03', 'DC1-bleaf-04'], bgpDownDevices: ['DC1-bleaf-03'] },
    ],
    vnis: [
      { vni: 50001, type: 'l3', vlan: null, vrf: 'VRF-ALPHA', devices: ['DC1-bleaf-01', 'DC1-bleaf-02', 'DC1-leaf-c1'], downDevices: [] },
      { vni: 10100, type: 'l2', vlan: '100', vrf: null, devices: ['DC1-leaf-c1', 'DC1-leaf-e1'], downDevices: [] },
    ],
    esis: [],
    devices: {
      'DC1-spine-01': { bgp: bgpOf(6, 6, { evpnEstablished: 6, evpnTotal: 6, prefixesReceived: 12345 }), ospf: ospfOf(6, 6) },
      'DC1-spine-02': { bgp: bgpOf(6, 6, { evpnEstablished: 6, evpnTotal: 6 }), ospf: ospfOf(6, 6) },
      'DC1-bleaf-01': { bgp: bgpOf(4, 4), ospf: ospfOf(2, 2), vxlan: vxlanOf(1, 1) },
      'DC1-bleaf-02': { bgp: bgpOf(4, 4), ospf: ospfOf(2, 2), vxlan: vxlanOf(1, 1) },
      'DC1-bleaf-03': { bgp: bgpOf(2, 4), ospf: ospfOf(2, 2) },
      'DC1-bleaf-04': { bgp: bgpOf(4, 4), ospf: ospfOf(2, 2) },
      'DC1-leaf-c1': { bgp: bgpOf(2, 2, { prefixesReceived: 1500 }), ospf: ospfOf(2, 2), vxlan: vxlanOf(1, 1) },
      'DC1-leaf-e1': { bgp: bgpOf(2, 2, { evpnEstablished: 1 }), ospf: ospfOf(2, 2), vxlan: vxlanOf(1, 0) },
    },
  }
  const render = (over: Partial<SiteDiagramProps> = {}) =>
    renderToStaticMarkup(createElement(SiteDiagram, fabricDiagramProps({ fabricIndex: boardIndex, fabricHighlightOverride: null, ...over })))
  const EMPTY_INDEX: SiteFabricIndex = { site: 'DC1', updatedAt: '', vrfs: [], vnis: [], esis: [], devices: {} }
  const POD_A = 'pod:DC1-bleaf-01+DC1-bleaf-02'
  const POD_B = 'pod:DC1-bleaf-03+DC1-bleaf-04'

  test('test_SiteDiagram_evpnPlane_rendersVxlanRibbonL3TagsVtepRowsAndNonVtepFallback', () => {
    const html = render({ fabricPlaneOverride: 'evpn' })
    expect(tagsWith(html, 'data-vxlan-ribbon')).toHaveLength(1)
    expect(html).toContain('VXLAN overlay · 4/4 VTEPs up')
    expect(Object.fromEntries([...html.matchAll(/data-rack-vtep="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]))).toEqual({
      'dc1-srv-01-rack': 'L2+L3',
      'dc1-net-03-rack': 'L2',
    })
    // VTEP rows replace the strip; a non-VTEP leaf keeps its strip
    expect(tagsWith(html, 'data-plane-row').map((t) => t['data-plane-row']).sort()).toEqual(['DC1-leaf-c1', 'DC1-leaf-e1'])
    // A rack row is too narrow for 'L2+L3 VTEP · …' at the sub font: the counts only (the tile tag names the kind)
    expect(html.match(/data-plane-row="DC1-leaf-c1".*?<\/g>/)![0]).toMatch(/>1 L2 \/ 1 L3<\/text>/)
    expect(html).not.toContain('data-strip="DC1-leaf-c1"')
    expect(html).toContain('data-strip="DC1-leaf-e2"')
    // Pod members lose their strips to the pod footer; non-members keep theirs
    for (const id of ['DC1-bleaf-01', 'DC1-bleaf-02', 'DC1-bleaf-03', 'DC1-bleaf-04']) expect(html).not.toContain(`data-strip="${id}"`)
    expect(html).toContain('data-strip="DC1-bleaf-05"')
    expect(tagsWith(html, 'data-pod-footer').map((t) => t['data-pod-footer'])).toEqual([POD_A, POD_B])
    expect(tagsWith(html, 'data-spine-line2')).toHaveLength(2)

    // Underlay with the same index: pods and spine pills only, every strip stays
    const underlay = render({ fabricPlaneOverride: 'underlay' })
    for (const attr of ['data-vxlan-ribbon', 'data-rack-vtep', 'data-plane-row', 'data-pod-footer', 'data-spine-line2', 'data-mlag-bracket']) {
      expect(underlay).not.toContain(attr)
    }
    expect(tagsWith(underlay, 'data-pod-header').map((t) => t['data-pod-header'])).toEqual([POD_A, POD_B])
    expect(underlay).toContain('data-spine-rr-pill')
    expect(underlay).toContain('data-strip="DC1-bleaf-01"')
    expect(underlay).toContain('data-strip="DC1-leaf-c1"')
  })

  test('test_SiteDiagram_fabricBoard_svgUnselectableBlockNonFabricUnchanged', () => {
    // A double-click refit must not select a bead or label, and the svg must not overflow the page
    const styleOf = (html: string) => html.match(/<svg [^>]*data-diagram="true"[^>]*style="([^"]*)"/)?.[1] ?? ''
    expect(styleOf(render())).toContain('user-select:none')
    expect(styleOf(render())).toContain('display:block')
    for (const html of [render({ fabricIndex: EMPTY_INDEX }), render({ editing: true })]) {
      expect(styleOf(html)).not.toContain('user-select')
      expect(styleOf(html)).not.toContain('display')
    }
  })

  test('test_SiteDiagram_borderPodWithWanTrunks_showsItsRateInItsHeader', () => {
    // bleaf-05/06 form a third pod; their trunks to the BB1 cores carry 1G out and 200M in per member
    const index: SiteFabricIndex = {
      ...boardIndex,
      vrfs: [...boardIndex.vrfs, { name: 'VRF-GAMMA', l3Vni: null, devices: ['DC1-bleaf-05', 'DC1-bleaf-06'], bgpDownDevices: [] }],
      devices: { ...boardIndex.devices, 'DC1-bleaf-05': { bgp: bgpOf(4, 4), vxlan: vxlanOf(1, 1) }, 'DC1-bleaf-06': { bgp: bgpOf(4, 4), vxlan: vxlanOf(1, 1) } },
    }
    const devices: SiteTelemetry['devices'] = {}
    for (const edge of fabricGraph.edges) {
      if (!edge.a.startsWith('BB1-') && !edge.b.startsWith('BB1-')) continue
      for (const m of edge.members) {
        const local = m.a!.deviceName!.startsWith('DC1-') ? m.a! : m.b!
        ;(devices[local.deviceName!] ??= {})[local.name] = { rxBps: 200e6, txBps: 1e9, capacityBps: 10e9, stale: false }
      }
    }
    const html = render({ fabricIndex: index, telemetry: { devices } })
    const pod = 'pod:DC1-bleaf-05\\+DC1-bleaf-06'
    expect(html).toMatch(new RegExp(`data-pod-header="${pod}"[^>]*>.*?POD · 1 VRFs · ↑4\\.0G ↓800M ▸`))
    // Pods without a WAN trunk keep the bare title
    expect(html).toMatch(new RegExp(`data-pod-header="${POD_A.replace('+', '\\+')}"[^>]*>.*?POD · 1 VRFs ▸`))
  })

  test('test_fabricBoardText_fortyEightRackFit_mainAtSwitchPillSizeSubAtLeastEightPx', () => {
    // A 48-rack board: 5 WAN peers, 6 border leafs, 2 spines, 96 leafs in two halls
    const dev = (name: string, roleName: string, site = 'DC1'): GraphDevice => ({ id: `${name}-id`, name, siteName: site, roleName, roleColor: '64748b' })
    const blfs = ['blf-11', 'blf-12', 'blf-21', 'blf-22', 'blf-31', 'blf-32']
    const net = [dev('sp-1', 'switch_spine'), dev('sp-2', 'switch_spine'), ...blfs.map((b) => dev(b, 'switch_border_leaf'))]
    const devices = [...[1, 2, 3, 4, 5].map((i) => dev(`rt-${i}`, 'router_core', 'BB1')), ...net]
    const racks48: RackInput[] = [{ id: 'net-rack', name: 'NET-01', location: 'hall-a', devices: net.map((d) => ({ id: d.id, roleName: d.roleName })) }]
    const links: TopologyCable[] = []
    const cable = (a: string, b: string) => links.push({ id: `${a}~${b}`, a: { deviceName: a, name: `p${links.length}` }, b: { deviceName: b, name: `p${links.length}` } })
    for (let r = 1; r <= 48; r++) {
      const ds = [dev(`lf-${r}a`, 'switch_leaf'), dev(`lf-${r}b`, 'switch_leaf')]
      devices.push(...ds)
      racks48.push({ id: `r-${r}`, name: `compute-${r}`, location: r <= 36 ? 'hall-a' : 'hall-b', devices: ds.map((d) => ({ id: d.id, roleName: d.roleName })) })
    }
    for (const d of devices.filter((x) => x.roleName === 'switch_leaf' || x.roleName === 'switch_border_leaf')) for (const sp of ['sp-1', 'sp-2']) cable(d.name, sp)
    blfs.forEach((b, i) => i < 5 && cable(`rt-${i + 1}`, b))
    const layout48 = layoutSiteDiagram(buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, 'DC1', null), racks48, 'DC1')
    // The worst real fabric-board frame at 1600 x 1000: sites menu open, Layers panel, layout-editing bar
    const viewport = { w: 1600, h: 1000 }
    const insets = { top: 280, right: LAYERS_PANEL_CLEARANCE, bottom: 60, left: SITES_MENU_WIDTH + 16 + 8 }
    const scale = scaleOf(fitView(layout48.bounds, viewport, insets), viewport)
    expect(FABRIC_FONT.sub * scale).toBeGreaterThanOrEqual(8)

    // Every new overlay text: titles at the switch-pill font, stat lines at least the sub font
    const fontsOf = (html: string, attr: string) =>
      html.split(`${attr}="`).slice(1).map((chunk) => Number(chunk.slice(0, chunk.indexOf('</text>')).match(/font-size="([\d.]+)"/)?.[1]))
    const pillFont = fontsOf(render(), 'data-node')[0]!
    expect(pillFont).toBe(12)
    const evpn = render({ fabricPlaneOverride: 'evpn' })
    const bgp = render({ fabricPlaneOverride: 'bgp' })
    const main: [string, string][] = [[evpn, 'data-pod-header'], [evpn, 'data-vxlan-ribbon'], [evpn, 'data-spine-rr-pill'], [evpn, 'data-spine-ospf-pill']]
    const sub: [string, string][] = [[evpn, 'data-pod-fault'], [evpn, 'data-pod-footer'], [bgp, 'data-pod-footer'], [evpn, 'data-spine-line2'], [bgp, 'data-spine-line2'], [evpn, 'data-plane-row'], [bgp, 'data-plane-row'], [evpn, 'data-rack-vtep']]
    for (const [html, attr] of main) {
      const fonts = fontsOf(html, attr)
      expect(fonts.length, attr).toBeGreaterThan(0)
      for (const f of fonts) expect(f, attr).toBeGreaterThanOrEqual(pillFont)
    }
    for (const [html, attr] of sub) {
      const fonts = fontsOf(html, attr)
      expect(fonts.length, attr).toBeGreaterThan(0)
      for (const f of fonts) expect(f, attr).toBeGreaterThanOrEqual(FABRIC_FONT.sub)
    }
  })

  test('test_Tiles_mlagRackKeys_drawsLeftBracketOnlyOnThoseRacks', () => {
    const html = renderToStaticMarkup(
      createElement(Tiles, { layout: board, editing: false, mlagRackKeys: new Set(['dc1-srv-01-rack']), onBackgroundClick: vi.fn() }),
    )
    expect(tagsWith(html, 'data-mlag-bracket').map((t) => t['data-mlag-bracket'])).toEqual(['dc1-srv-01-rack'])
    const col = board.columns.find((c) => c.key === 'dc1-srv-01-rack')!
    expect(tagsWith(html, 'data-mlag-bracket')[0]).toMatchObject({ x: String(col.x), width: '2', 'pointer-events': 'none' })
  })

  test('test_SiteDiagram_bgpPlane_rendersRrDotsPrefixesAndPurpleFocusEdges', () => {
    const leafC1 = fabricGraph.nodes.find((n) => n.id === 'DC1-leaf-c1')!.device!.id
    const html = render({ fabricPlaneOverride: 'bgp', selectedDeviceId: leafC1 })
    // A rack row keeps the BGP count; EVPN sessions are its RR dots, prefixes are in the switch tooltip
    expect(html.match(/data-plane-row="DC1-leaf-c1".*?<\/g>/)![0]).toMatch(/>BGP 2\/2<\/text>/)
    // One dot per spine RR, counting established EVPN sessions: leaf-e1 has 1 of 2
    const dots = (id: string) => (html.match(new RegExp(`data-plane-row="${id}".*?</g>`))?.[0].match(/data-rr-dot="(\w+)"/g) ?? [])
    expect(dots('DC1-leaf-c1')).toEqual(['data-rr-dot="ok"', 'data-rr-dot="ok"'])
    expect(dots('DC1-leaf-e1')).toEqual(['data-rr-dot="ok"', 'data-rr-dot="down"'])
    expect(html).toContain('12k pfx')
    expect(html).toMatch(/data-pod-footer="pod:DC1-bleaf-03\+DC1-bleaf-04"[^>]*>.*?BGP 6\/8 · EVPN 4\/4/)

    const topRisers = tagsWith(html, 'data-kind').filter((t) => t['data-kind'] === 'riser')
    expect(topRisers.map((t) => t['data-edge']).sort()).toEqual([`DC1-leaf-c1~${SPINE_1}`, `DC1-leaf-c1~${SPINE_2}`])
    for (const t of topRisers) expect(t).toMatchObject({ stroke: '#7c3aed', 'stroke-dasharray': '5 3' })

    // DOWN keeps priority over the plane colour
    const focus = focusOf(board, 'DC1-leaf-c1')
    const downId = `DC1-leaf-c1~${SPINE_1}`
    const top = renderToStaticMarkup(
      createElement(Edges, {
        layout: board, edgeById: fabricEdgeById, visible: allFabricEdges,
        colors: new Map<string, EdgeStyle>([[downId, { color: theme.alert.down, width: 2, dashed: true, down: true }]]),
        focus, onEdgeEnter: vi.fn(), onEdgeLeave: vi.fn(), layer: 'top', focusId: 'DC1-leaf-c1', plane: 'bgp',
      }),
    )
    const drawn = tagsWith(top, 'data-edge')
    expect(drawn.find((t) => t['data-edge'] === downId)).toMatchObject({ stroke: theme.alert.down, 'stroke-dasharray': '4 2' })
    expect(drawn.find((t) => t['data-edge'] === `DC1-leaf-c1~${SPINE_2}`)).toMatchObject({ stroke: '#7c3aed' })

    // EVPN: highlighted fabric paths dashed cyan
    const evpnTop = renderToStaticMarkup(
      createElement(Edges, {
        layout: board, edgeById: fabricEdgeById, visible: allFabricEdges, colors: new Map(),
        focus: null, onEdgeEnter: vi.fn(), onEdgeLeave: vi.fn(), layer: 'top', plane: 'evpn',
        fabricActive: true, fabricEdges: new Set([`DC1-leaf-c1~${SPINE_1}`]),
      }),
    )
    expect(tagsWith(evpnTop, 'data-edge')[0]).toMatchObject({ stroke: theme.hud.accent, 'stroke-dasharray': '5 3' })
  })

  test('test_SiteDiagram_hideNonFabricRacks_filtersAndBypassesInEditMode', () => {
    const tiles = (html: string) => tagsWith(html, 'data-tile').map((t) => t['data-tile'])
    const hidden = render({ hideNonFabricRacksOverride: true })
    expect(tiles(hidden)).not.toContain('dc1-srv-02-rack')
    // Its devices leave the board instead of falling into the unracked cell
    expect(tiles(hidden)).not.toContain(OTHER)
    expect(hidden).not.toContain('data-node="DC1-leaf-c2"')
    // NET-04 keeps its tile for its firewalls; its non-VTEP leaf still draws
    expect(tiles(hidden)).toContain('dc1-net-04-rack')
    expect(tiles(render({ hideNonFabricRacksOverride: false }))).toContain('dc1-srv-02-rack')

    // Editing: the full rack set, and no fabric markup at all
    const editing = render({ hideNonFabricRacksOverride: true, fabricPlaneOverride: 'evpn', editing: true })
    expect(tiles(editing)).toContain('dc1-srv-02-rack')
    expect(editing).toBe(renderToStaticMarkup(createElement(SiteDiagram, fabricDiagramProps({ editing: true }))))

    // No fabric data: never hides, byte-identical to the pinned board
    for (const fabricIndex of [EMPTY_INDEX, null]) {
      const html = render({ fabricIndex, hideNonFabricRacksOverride: true, fabricPlaneOverride: 'bgp' })
      expect(createHash('sha256').update(html).digest('hex')).toBe(PINNED_FABRIC_MARKUP)
    }
  })

  test('test_SiteDiagram_routerOnlyIndex_keepsPinnedBoard', () => {
    // A WAN PoP index (healthy routers and an L3VPN VRF, no VNI or VTEP) draws no fabric overlay
    const pop: SiteFabricIndex = {
      ...EMPTY_INDEX,
      vrfs: [{ name: 'VRF-ALPHA', l3Vni: null, devices: ['DC1-bleaf-05'], bgpDownDevices: [] }],
      devices: { 'DC1-bleaf-05': { bgp: { established: 2, total: 2, down: 0, evpnEstablished: 0, evpnTotal: 0, stale: false } } },
    }
    const html = render({ fabricIndex: pop, hideNonFabricRacksOverride: true, fabricPlaneOverride: 'evpn' })
    expect(createHash('sha256').update(html).digest('hex')).toBe(PINNED_FABRIC_MARKUP)
  })

  test('test_SiteDiagram_hideNonFabricRacks_dropsEndNodesOfHiddenRacks', () => {
    // An end device hanging off a leaf of the hidden SRV-02 rack, and one off a kept leaf
    const end = (id: string): LogicalNode => ({ id, name: id.split(':')[2]!, tier: 'end', siteName: null, device: null, sid: null })
    const graph = {
      nodes: [...fabricGraph.nodes, end('ext:DC1-leaf-c2:eth9'), end('ext:DC1-leaf-c1:eth9')],
      edges: [
        ...fabricGraph.edges,
        { ...fabricGraph.edges[0]!, id: 'end-hidden', a: 'DC1-leaf-c2', b: 'ext:DC1-leaf-c2:eth9' },
        { ...fabricGraph.edges[0]!, id: 'end-kept', a: 'DC1-leaf-c1', b: 'ext:DC1-leaf-c1:eth9' },
      ],
    }
    const tiles = (html: string) => tagsWith(html, 'data-tile').map((t) => t['data-tile'])
    const hidden = render({ graph, hideNonFabricRacksOverride: true })
    // No unlabelled 'other' tile left holding an orphan end-device chip
    expect(tiles(hidden)).not.toContain(OTHER)
    expect(hidden).not.toContain('eth9" ')
    expect(hidden).not.toContain('ext:DC1-leaf-c2:eth9')
    // Shown again when the racks come back
    // The end device of a kept leaf stays, counted on its rack's server chip
    const servers = (html: string): Record<string, number> => Object.fromEntries([...html.matchAll(/aria-label="([^"]+): (\d+) servers"/g)].map((m) => [m[1], Number(m[2])]))
    const before = servers(render({ hideNonFabricRacksOverride: true }))
    const after = servers(hidden)
    expect(Object.values(after).reduce((a, b) => a + b, 0)).toBe(Object.values(before).reduce((a, b) => a + b, 0) + 1)
  })

  test('test_Tiles_vtepTagWithAlertDot_keepsTheRackNameReadable', () => {
    const board = layoutSiteDiagram(fabricGraph, fabricRacks, 'DC1')
    const col = { ...board.columns.find((c) => c.key !== OTHER)!, label: 'compute-rack-042' }
    const nameOf = (html: string) => html.match(/<text x="[^"]*" y="[^"]*" dominant-baseline="central" fill="[^"]*" font-size="10"[^>]*>([^<]*)<\/text>/)![1]!
    const tiles = (alert: 'down' | 'error' | null) =>
      renderToStaticMarkup(
        createElement(Tiles, {
          layout: { ...board, columns: [col] },
          editing: false,
          vtepKinds: new Map([[col.key, 'l2l3' as const]]),
          rackAlerts: alert ? new Map([[col.key, alert]]) : undefined,
          onBackgroundClick: vi.fn(),
        }),
      )
    // The long name keeps the same 10 characters with or without the alert dot (was cut to 'co...11')
    expect(nameOf(tiles(null))).toBe('com...042')
    for (const alert of ['down', 'error'] as const) {
      const html = tiles(alert)
      expect(nameOf(html), alert).toBe('com...042')
      // The L2+L3 tag keeps its place at the right pad; the dot moves to the tile's top-right corner, above the name line
      const tagX = Number(html.match(/data-rack-vtep="[^"]*" x="([\d.]+)"/)![1])
      expect(tagX, alert).toBe(col.x + col.w - TILE_PAD)
      const dot = html.match(new RegExp(`data-tile-${alert}="[^"]*" cx="([\\d.]+)" cy="([\\d.]+)" r="([\\d.]+)"`))!.slice(1).map(Number)
      const [cx, cy, r] = dot as [number, number, number]
      // The tag (font 7, centred on the name line) starts 3.5 units above labelY: the dot ends above it
      expect(cy + r, alert).toBeLessThanOrEqual(col.labelY - 3.5)
      expect(cx + r, alert).toBeLessThanOrEqual(col.x + col.w)
    }
    // Without a VTEP tag the dot stays on the name line (non-fabric markup unchanged)
    const plain = renderToStaticMarkup(createElement(Tiles, { layout: { ...board, columns: [col] }, editing: false, rackAlerts: new Map([[col.key, 'down' as const]]), onBackgroundClick: vi.fn() }))
    expect(plain).toContain(`cy="${col.labelY}"`)
  })

  test('test_Tiles_vtepTag_subFontAndAVisibleGapBeforeIt', () => {
    const board = layoutSiteDiagram(fabricGraph, fabricRacks, 'DC1')
    const base = board.columns.find((c) => c.key !== OTHER)!
    for (const label of ['compute-26', 'cabinet_26', 'compute-rack-042', 'r1']) {
      const col = { ...base, label }
      const html = renderToStaticMarkup(
        createElement(Tiles, { layout: { ...board, columns: [col] }, editing: false, vtepKinds: new Map([[col.key, 'l2l3' as const]]), onBackgroundClick: vi.fn() }),
      )
      const tag = html.match(/<text data-rack-vtep="[^"]*" x="([\d.]+)"[^>]*font-size="([\d.]+)"[^>]*>([^<]*)</)!
      expect(Number(tag[2]), label).toBe(FABRIC_FONT.sub)
      const name = html.match(/<text x="([\d.]+)" y="[^"]*" dominant-baseline="central" fill="[^"]*" font-size="10"([^>]*)>([^<]*)<\/text>/)!
      const nameW = Number(name[2]!.match(/textLength="([\d.]+)"/)?.[1] ?? textEm(name[3]!) * 10)
      // At least 4 units of air between the name's end and the right-aligned tag
      expect(Number(name[1]) + nameW, label).toBeLessThanOrEqual(Number(tag[1]) - textEm(tag[3]!) * FABRIC_FONT.sub - 4)
    }
  })

  test('test_SiteDiagram_borderPods_keepIndividualPillsClickableAndHideWhileEditing', () => {
    const html = render()
    expect(tagsWith(html, 'data-pod-header').map((t) => t['data-pod-header'])).toEqual([POD_A, POD_B])
    expect(tagsWith(html, 'data-pod-fault')).toEqual([expect.objectContaining({ 'data-pod-fault': '2 BGP DN' })])
    // The pod box never takes the pointer, and the member pills stay buttons drawn above it
    for (const box of tagsWith(html, 'data-pod-box')) expect(box['pointer-events']).toBe('none')
    for (const id of ['DC1-bleaf-01', 'DC1-bleaf-02']) {
      expect(tagsWith(html, 'data-node').find((g) => g['data-node'] === id)).toMatchObject({ role: 'button', tabindex: '0' })
    }
    expect(html.indexOf('data-pod-box')).toBeLessThan(html.indexOf('data-node="DC1-bleaf-01"'))
    // No popover until a pod header is clicked
    expect(html).not.toContain('data-pod-popover')

    const editing = render({ editing: true })
    for (const attr of ['data-pod', 'data-spine-rr-pill', 'data-spine-ospf-pill']) expect(editing).not.toContain(attr)
  })

  test('test_SiteDiagram_mobileClassic_setsBlockDisplayToAvoidScrollGap', () => {
    const prevWindow = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      value: { innerWidth: 390 },
      configurable: true,
      writable: true,
    })
    try {
      const html = render({ fabricIndex: undefined })
      const svgTag = html.match(/<svg\b[^>]*data-diagram[^>]*>/)?.[0] ?? ''
      expect(svgTag).toContain('display:block')
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: prevWindow,
        configurable: true,
        writable: true,
      })
    }
  })
})
