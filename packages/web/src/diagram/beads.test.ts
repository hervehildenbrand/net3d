import { describe, expect, test } from 'vitest'
import type { DirLive, LinkDirs } from '@net3d/shared'
import { PILL_STRIP_H, type SiteDiagramLayout, type Glyph, type DiagramEdge } from '../lib/siteDiagramLayout'
import {
  BEAD_STICKY,
  PILL_INSET,
  flowArrow,
  placeDiagramBeads,
  type PlacedBead,
} from './beads'

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────────────

const dir = (bps: number | null): DirLive => ({ bps, pct: bps === null ? null : bps / 1e9 })

function baseLayout(opts: {
  glyphs?: Map<string, Glyph>
  edges?: DiagramEdge[]
  uplinks?: SiteDiagramLayout['uplinks']
} = {}): SiteDiagramLayout {
  return {
    bounds: { x: 0, y: 0, w: 1000, h: 600 },
    columns: [],
    rows: [],
    edges: opts.edges ?? [],
    links: new Map(),
    lanes: [],
    rowNames: [],
    spineOrder: ['s1', 's2'],
    uplinks: opts.uplinks ?? new Map(),
    glyphs: opts.glyphs ?? new Map(),
  }
}

/** The bead's painted box in px at scale k (fill + its 4-px white border, 26 px per row). */
const beadBox = (bead: PlacedBead, k: number) => {
  const h = 26 + 20 * (bead.rows.length - 1)
  return { x: k * bead.x - (bead.w + 8) / 2, y: k * bead.y - h / 2, w: bead.w + 8, h }
}

const hits = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

// ─────────────────────────────────────────────────────────────────────────────
// 1. flowArrow
// ─────────────────────────────────────────────────────────────────────────────

describe('flowArrow', () => {
  test('(0,10)->(0,0) -> up', () => {
    expect(flowArrow({ x: 0, y: 10 }, { x: 0, y: 0 })).toBe('↑')
  })

  test('(0,0)->(0,10) -> down', () => {
    expect(flowArrow({ x: 0, y: 0 }, { x: 0, y: 10 })).toBe('↓')
  })

  test('(106,18)->(306,80) -> down (dx 200, dy 62)', () => {
    expect(flowArrow({ x: 106, y: 18 }, { x: 306, y: 80 })).toBe('↓')
  })

  test('(306,80)->(106,18) -> up', () => {
    expect(flowArrow({ x: 306, y: 80 }, { x: 106, y: 18 })).toBe('↑')
  })

  test('(106,80)->(206,80) -> right', () => {
    expect(flowArrow({ x: 106, y: 80 }, { x: 206, y: 80 })).toBe('→')
  })

  test('(206,80)->(106,80) -> left', () => {
    expect(flowArrow({ x: 206, y: 80 }, { x: 106, y: 80 })).toBe('←')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 2. Trunk
// ─────────────────────────────────────────────────────────────────────────────

describe('placeDiagramBeads trunk', () => {
  const peerPill: Glyph = { id: 'peer', label: 'peer-01', x: 62, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }
  const corePill: Glyph = { id: 'core', label: 'core-01', x: 262, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }
  const glyphs = new Map<string, Glyph>([['peer', peerPill], ['core', corePill]])
  const trunkEdge: DiagramEdge = {
    id: 'peer~core', a: 'peer', b: 'core', kind: 'trunk', d: '',
    ends: { from: { x: 106, y: 18 }, to: { x: 306, y: 80 } },
  }

  test('diagonal chord: correct position and text', () => {
    const layout = baseLayout({ glyphs, edges: [trunkEdge] })
    const trunkDirs = new Map<string, LinkDirs>([
      ['peer~core', { ab: dir(2e9), ba: dir(500e6), stale: false }],
    ])
    const beads = placeDiagramBeads(layout, trunkDirs, 1)

    expect(beads).toHaveLength(1)
    expect(beads[0]!.x).toBe(206)
    expect(beads[0]!.y).toBe(49)
    expect(beads[0]!.slot).toBe(0)
    expect(beads[0]!.w).toBe(134)
    // ab goes down (y 18 -> 80), ba goes up; up/right first
    expect(beads[0]!.rows[0]!.text).toBe('↑500 Mbps ↓2 Gbps')
  })

  test('test_placeDiagramBeads_reservedBox_beadSlidesOffIt', () => {
    const layout = baseLayout({ glyphs, edges: [trunkEdge] })
    const trunkDirs = new Map<string, LinkDirs>([['peer~core', { ab: dir(2e9), ba: dir(500e6), stale: false }]])
    // A pod header band across the chord's midpoint (diagram units)
    const header = { x: 150, y: 42, w: 120, h: 12 }
    for (const k of [1, 2]) {
      const beads = placeDiagramBeads(layout, trunkDirs, k, [], new Set(), new Set(), [header])
      expect(beads).toHaveLength(1)
      expect(hits(beadBox(beads[0]!, k), { x: k * header.x, y: k * header.y, w: k * header.w, h: k * header.h })).toBe(false)
    }
    // Without the reserved box it sits on the midpoint, over the band
    expect(hits(beadBox(placeDiagramBeads(layout, trunkDirs, 1)[0]!, 1), header)).toBe(true)
  })

  test('test_placeDiagramBeads_threeTrunksIntoThreePodHeaders_onlyOnTheirChordOffHeaders', () => {
    // Three WAN peers over three pods: the band between the peers and the reserved pod headers is too short for a bead
    const g = (id: string, x: number, y: number, band: Glyph['band']): Glyph => ({ id, label: id, x, y, w: 88, h: 18, band, tier: band === 'peer' ? 'remote' : 'core', roleColor: null })
    const peers = [g('rt-1', 100, 0, 'peer'), g('rt-2', 250, 0, 'peer'), g('rt-3', 400, 0, 'peer')]
    const pods = [g('blf-11', 100, 58, 'core'), g('blf-21', 250, 58, 'core'), g('blf-31', 400, 58, 'core')]
    const headers = pods.map((p) => ({ x: p.x, y: p.y - 18, w: p.w, h: 18 }))
    const trunk = (p: Glyph, q: Glyph): DiagramEdge => ({ id: `${p.id}~${q.id}`, a: p.id, b: q.id, kind: 'trunk', d: '', ends: { from: { x: p.x + 44, y: 18 }, to: { x: q.x + 44, y: 40 } } })
    const edges = peers.map((p, i) => trunk(p, pods[i]!))
    // A second, quieter trunk into the middle pod
    const extra = trunk(peers[0]!, pods[1]!)
    const layout = baseLayout({ glyphs: new Map([...peers, ...pods].map((x) => [x.id, x])), edges: [...edges, extra] })
    const dirs = new Map<string, LinkDirs>(edges.map((e, i) => [e.id, { ab: dir((i + 2) * 1e9), ba: dir(1.7e9), stale: false }]))
    dirs.set(extra.id, { ab: dir(1e8), ba: dir(1e8), stale: false })
    const glyphBoxes = [...peers, ...pods].map((x) => ({ x: x.x + PILL_INSET, y: x.y + PILL_INSET, w: x.w - 2 * PILL_INSET, h: x.h - 2 * PILL_INSET }))
    const beads = placeDiagramBeads(layout, dirs, 1, [], new Set(), new Set(), headers)
    // No off-chord fallback (a rate far from its pod reads as another pod's): a bead sits on its own chord or
    // not at all, and the pod header shows each pod's WAN rate instead
    for (const b of beads) {
      const e = [...edges, extra].find((x) => x.id === b.key)!
      const [lo, hi] = [Math.min(e.ends.from.x, e.ends.to.x), Math.max(e.ends.from.x, e.ends.to.x)]
      expect(b.x >= lo && b.x <= hi && b.y >= 18 && b.y <= 40, b.key).toBe(true)
    }
    // Off the headers, the pills and each other
    for (const b of beads) {
      const box = beadBox(b, 1)
      for (const r of [...headers, ...glyphBoxes]) expect(hits(box, r), b.key).toBe(false)
      for (const o of beads) if (o !== b) expect(hits(box, beadBox(o, 1)), `${b.key} vs ${o.key}`).toBe(false)
    }
  })

  test('test_placeDiagramBeads_trunkMidpointOverNeighbourPod_neverDrawnInItsHeaderColumn', () => {
    // Three pods; pod 3's trunk climbs to a peer over pod 1, so its chord midpoint lies over pod 2's column
    const g = (id: string, x: number, y: number, band: Glyph['band']): Glyph => ({ id, label: id, x, y, w: 88, h: 18, band, tier: band === 'peer' ? 'remote' : 'core', roleColor: null })
    const peers = [g('rt-1', 100, 0, 'peer'), g('rt-2', 250, 0, 'peer')]
    const pods = [g('blf-11', 100, 158, 'core'), g('blf-21', 250, 158, 'core'), g('blf-31', 400, 158, 'core')]
    const headers = pods.map((p, i) => ({ x: p.x, y: p.y - 18, w: p.w, h: 18, pod: `pod${i + 1}` }))
    const trunk = (p: Glyph, q: Glyph): DiagramEdge => ({ id: `${p.id}~${q.id}`, a: p.id, b: q.id, kind: 'trunk', d: '', ends: { from: { x: p.x + 44, y: 18 }, to: { x: q.x + 44, y: 140 } } })
    const cross = trunk(peers[0]!, pods[2]!)
    const own = trunk(peers[1]!, pods[1]!)
    const layout = baseLayout({ glyphs: new Map([...peers, ...pods].map((x) => [x.id, x])), edges: [cross, own] })
    const dirs = new Map<string, LinkDirs>([
      [cross.id, { ab: dir(2.4e9), ba: dir(2.3e9), stale: false }],
      [own.id, { ab: dir(1e9), ba: dir(1e9), stale: false }],
    ])
    const overColumn = (b: PlacedBead, col: { x: number; w: number }) => {
      const box = beadBox(b, 1)
      return box.x < col.x + col.w && box.x + box.w > col.x
    }
    // Without pod-tagged headers (no fabric pods) the bead sits on its chord midpoint, over pod 2: unchanged
    const plain = placeDiagramBeads(layout, dirs, 1, [], new Set(), new Set(), headers.map(({ pod: _, ...h }) => h))
    expect(overColumn(plain.find((b) => b.key === cross.id)!, headers[1]!)).toBe(true)

    const beads = placeDiagramBeads(layout, dirs, 1, [], new Set(), new Set(), headers)
    const crossBead = beads.find((b) => b.key === cross.id)
    if (crossBead) for (const h of [headers[0]!, headers[1]!]) expect(overColumn(crossBead, h)).toBe(false)
    // A trunk over its own pod keeps its bead
    const ownBead = beads.find((b) => b.key === own.id)!
    expect(overColumn(ownBead, headers[1]!)).toBe(true)
    // Deterministic
    expect(placeDiagramBeads(layout, dirs, 1, [], new Set(), new Set(), headers)).toEqual(beads)
  })

  test('reversed ends -> reversed arrows', () => {
    const reversed: DiagramEdge = { ...trunkEdge, ends: { from: { x: 306, y: 80 }, to: { x: 106, y: 18 } } }
    const layout = baseLayout({ glyphs, edges: [reversed] })
    const trunkDirs = new Map<string, LinkDirs>([
      ['peer~core', { ab: dir(2e9), ba: dir(500e6), stale: false }],
    ])
    const beads = placeDiagramBeads(layout, trunkDirs, 1)

    expect(beads[0]!.rows[0]!.text).toBe('↑2 Gbps ↓500 Mbps')
  })

  test('test_placeDiagramBeads_trunkOneDirectionNull_dashInItsPlace', () => {
    const layout = baseLayout({ glyphs, edges: [trunkEdge] })
    const trunkDirs = new Map<string, LinkDirs>([
      ['peer~core', { ab: dir(2e9), ba: dir(null), stale: false }],
    ])
    expect(placeDiagramBeads(layout, trunkDirs, 1)[0]!.rows[0]!.text).toBe('↑– ↓2 Gbps')
  })

  test('vertical chord thresholds', () => {
    const peerPill: Glyph = { id: 'peer', label: 'peer-01', x: 112, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }
    const corePill: Glyph = { id: 'core', label: 'core-01', x: 112, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }
    const glyphs = new Map<string, Glyph>([['peer', peerPill], ['core', corePill]])
    const trunkEdge: DiagramEdge = {
      id: 'peer~core', a: 'peer', b: 'core', kind: 'trunk', d: '',
      ends: { from: { x: 156, y: 18 }, to: { x: 156, y: 80 } },
    }
    const layout = baseLayout({ glyphs, edges: [trunkEdge] })
    const trunkDirs = new Map<string, LinkDirs>([
      ['peer~core', { ab: dir(2e9), ba: dir(500e6), stale: false }],
    ])

    // At k 0.37, 0.43, 0.5: one bead
    expect(placeDiagramBeads(layout, trunkDirs, 0.37)).toHaveLength(1)
    expect(placeDiagramBeads(layout, trunkDirs, 0.43)).toHaveLength(1)
    expect(placeDiagramBeads(layout, trunkDirs, 0.5)).toHaveLength(1)

    // At k 0.36: none
    expect(placeDiagramBeads(layout, trunkDirs, 0.36)).toHaveLength(0)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 3. Fan
// ─────────────────────────────────────────────────────────────────────────────

describe('placeDiagramBeads fan', () => {
  const peer1: Glyph = { id: 'p1', label: 'peer-01', x: 62, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }
  const peer2: Glyph = { id: 'p2', label: 'peer-02', x: 162, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }
  const core: Glyph = { id: 'core', label: 'core-01', x: 112, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }
  const glyphs = new Map<string, Glyph>([['p1', peer1], ['p2', peer2], ['core', core]])

  const trunk1: DiagramEdge = {
    id: 't1', a: 'p1', b: 'core', kind: 'trunk', d: '',
    ends: { from: { x: 106, y: 18 }, to: { x: 156, y: 80 } },
  }
  const trunk2: DiagramEdge = {
    id: 't2', a: 'p2', b: 'core', kind: 'trunk', d: '',
    ends: { from: { x: 206, y: 18 }, to: { x: 156, y: 80 } },
  }
  const layout = baseLayout({ glyphs, edges: [trunk1, trunk2] })
  const trunkDirs = new Map<string, LinkDirs>([
    ['t1', { ab: dir(2e9), ba: dir(500e6), stale: false }],
    ['t2', { ab: dir(1e9), ba: dir(500e6), stale: false }],
  ])

  test('k 0.6 and 1 -> only first trunk, slot 0', () => {
    const beads06 = placeDiagramBeads(layout, trunkDirs, 0.6)
    expect(beads06).toHaveLength(1)
    expect(beads06[0]!.key).toBe('t1')
    expect(beads06[0]!.slot).toBe(0)

    const beads1 = placeDiagramBeads(layout, trunkDirs, 1)
    expect(beads1).toHaveLength(1)
    expect(beads1[0]!.key).toBe('t1')
    expect(beads1[0]!.slot).toBe(0)
  })

  test('k 2 -> both, second at slot 3', () => {
    const beads = placeDiagramBeads(layout, trunkDirs, 2)
    expect(beads).toHaveLength(2)
    const t2 = beads.find((b) => b.key === 't2')!
    expect(t2.slot).toBe(3)
    expect(Math.round(t2.x)).toBe(169)
    expect(Math.round(t2.y)).toBe(64)
  })

  test('k 3 -> both at slot 0', () => {
    const beads = placeDiagramBeads(layout, trunkDirs, 3)
    expect(beads).toHaveLength(2)
    expect(beads.every((b) => b.slot === 0)).toBe(true)
    expect(Math.round(beads[0]!.x)).toBe(131)
    expect(Math.round(beads[1]!.x)).toBe(181)
    expect(beads.every((b) => Math.round(b.y) === 49)).toBe(true)
  })

  test('place(x, place(x, p)) deep-equals place(x, p)', () => {
    const p = placeDiagramBeads(layout, trunkDirs, 2)
    const p2 = placeDiagramBeads(layout, trunkDirs, 2, p)
    const p3 = placeDiagramBeads(layout, trunkDirs, 2, p2)
    expect(p2).toEqual(p3)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 4. Arc
// ─────────────────────────────────────────────────────────────────────────────

describe('placeDiagramBeads arc', () => {
  const core1: Glyph = { id: 'c1', label: 'core-01', x: 62, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }
  const core2: Glyph = { id: 'c2', label: 'core-02', x: 162, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }
  const peer: Glyph = { id: 'peer', label: 'peer-01', x: 112, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }
  const glyphs = new Map<string, Glyph>([['c1', core1], ['c2', core2], ['peer', peer]])

  // Arc: horizontal trunk with dy < 1
  const arcEdge: DiagramEdge = {
    id: 'c1~c2', a: 'c1', b: 'c2', kind: 'trunk', d: '',
    ends: { from: { x: 106, y: 80 }, to: { x: 206, y: 80 } },
  }

  test('k 1 -> correct position and text', () => {
    const layout = baseLayout({ glyphs, edges: [arcEdge] })
    const trunkDirs = new Map<string, LinkDirs>([
      ['c1~c2', { ab: dir(300e6), ba: dir(100e6), stale: false }],
    ])
    const beads = placeDiagramBeads(layout, trunkDirs, 1)

    expect(beads).toHaveLength(1)
    expect(beads[0]!.x).toBe(156)
    expect(beads[0]!.y).toBe(55) // apexY = 80 - min(100/4, 36)/2 = 80 - 25 = 55, then -13
    expect(beads[0]!.w).toBe(148)
    // ab goes right (x 106 -> 206), ba goes left; right/up first
    expect(beads[0]!.rows[0]!.text).toBe('→300 Mbps ←100 Mbps')
  })

  test('placed at k 0.49, not at 0.48', () => {
    const layout = baseLayout({ glyphs, edges: [arcEdge] })
    const trunkDirs = new Map<string, LinkDirs>([
      ['c1~c2', { ab: dir(300e6), ba: dir(100e6), stale: false }],
    ])

    expect(placeDiagramBeads(layout, trunkDirs, 0.49)).toHaveLength(1)
    expect(placeDiagramBeads(layout, trunkDirs, 0.48)).toHaveLength(0)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 5. Focused riser edges and trunk stickiness
// ─────────────────────────────────────────────────────────────────────────────

describe('placeDiagramBeads focusEdges', () => {
  // a leaf -> spine link drawn as a diagonal 'riser' edge, ends oriented a -> b
  const riserEdge: DiagramEdge = {
    id: 'lf~s1', a: 'lf', b: 's1', kind: 'riser', d: '',
    ends: { from: { x: 100, y: 400 }, to: { x: 300, y: 200 } },
  }
  const fresh = new Map<string, LinkDirs>([['lf~s1', { ab: dir(2e9), ba: dir(500e6), stale: false }]])

  test('test_placeDiagramBeads_focusedRiserWithFreshDirs_oneCombinedBeadOnChord', () => {
    const layout = baseLayout({ edges: [riserEdge] })
    const beads = placeDiagramBeads(layout, fresh, 1, [], new Set(['lf~s1']))

    expect(beads).toHaveLength(1)
    expect(beads[0]!.key).toBe('lf~s1')
    expect(beads[0]!.slot).toBe(0)
    expect(beads[0]!.x).toBe(200) // chord midpoint
    expect(beads[0]!.y).toBe(300)
    expect(beads[0]!.rows).toHaveLength(1)
    // ab leaves the leaf upwards; up first
    expect(beads[0]!.rows[0]!.text).toBe('↑2 Gbps ↓500 Mbps')
  })

  test('test_placeDiagramBeads_riserNotFocused_noBead', () => {
    const layout = baseLayout({ edges: [riserEdge] })
    expect(placeDiagramBeads(layout, fresh, 1)).toHaveLength(0)
    expect(placeDiagramBeads(layout, fresh, 1, [], new Set(['other']))).toHaveLength(0)
  })

  test('test_placeDiagramBeads_focusedRiserStaleOrDataless_noBead', () => {
    const layout = baseLayout({ edges: [riserEdge] })
    const focus = new Set(['lf~s1'])
    const stale = new Map<string, LinkDirs>([['lf~s1', { ab: dir(2e9), ba: dir(500e6), stale: true }]])
    const dead = new Map<string, LinkDirs>([['lf~s1', { ab: dir(null), ba: dir(null), stale: false }]])

    expect(placeDiagramBeads(layout, stale, 1, [], focus)).toHaveLength(0)
    expect(placeDiagramBeads(layout, dead, 1, [], focus)).toHaveLength(0)
    expect(placeDiagramBeads(layout, new Map(), 1, [], focus)).toHaveLength(0)
  })

  test('test_placeDiagramBeads_trunkRivalUnderStickyMargin_incumbentKeepsSlot', () => {
    // the fan of section 3: at k 1 only one of the two trunks fits
    const glyphs = new Map<string, Glyph>([
      ['p1', { id: 'p1', label: 'peer-01', x: 62, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }],
      ['p2', { id: 'p2', label: 'peer-02', x: 162, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }],
      ['core', { id: 'core', label: 'core-01', x: 112, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }],
    ])
    const edges: DiagramEdge[] = [
      { id: 't1', a: 'p1', b: 'core', kind: 'trunk', d: '', ends: { from: { x: 106, y: 18 }, to: { x: 156, y: 80 } } },
      { id: 't2', a: 'p2', b: 'core', kind: 'trunk', d: '', ends: { from: { x: 206, y: 18 }, to: { x: 156, y: 80 } } },
    ]
    const layout = baseLayout({ glyphs, edges })
    const dirs = (t1: number, t2: number) => new Map<string, LinkDirs>([
      ['t1', { ab: dir(t1), ba: dir(1e8), stale: false }],
      ['t2', { ab: dir(t2), ba: dir(1e8), stale: false }],
    ])
    const keys = (beads: PlacedBead[]) => beads.map((b) => `${b.key}@${b.slot}`)

    const poll1 = placeDiagramBeads(layout, dirs(2e9, 1.9e9), 1)
    expect(keys(poll1)).toEqual(['t1@0'])

    // t2 1.3x busier: under 2^BEAD_STICKY, so t1 keeps its slot
    expect(1.3).toBeLessThan(2 ** BEAD_STICKY)
    const poll2 = placeDiagramBeads(layout, dirs(2e9, 2.6e9), 1, poll1)
    expect(keys(poll2)).toEqual(['t1@0'])
    expect(keys(placeDiagramBeads(layout, dirs(2e9, 2.6e9), 1))).toEqual(['t2@0'])

    // t2 1.5x busier: over the margin, so it takes the slot
    const poll3 = placeDiagramBeads(layout, dirs(2e9, 3e9), 1, poll2)
    expect(keys(poll3)).toEqual(['t2@0'])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 6. Pills: no bead overlaps a non-rack glyph, nor the strip under one
// ─────────────────────────────────────────────────────────────────────────────

describe('placeDiagramBeads pills', () => {
  const pillBox = (g: Glyph, k: number, extraH = 0) => ({
    x: k * g.x + PILL_INSET,
    y: k * g.y + PILL_INSET,
    w: k * g.w - 2 * PILL_INSET,
    h: k * (g.h + extraH) - 2 * PILL_INSET,
  })

  test('no bead box intersects a non-rack glyph across scales', () => {
    const fanGlyphs = new Map<string, Glyph>([
      ['p1', { id: 'p1', label: 'peer-01', x: 62, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }],
      ['p2', { id: 'p2', label: 'peer-02', x: 162, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }],
      ['core', { id: 'core', label: 'core-01', x: 112, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }],
    ])
    const fanEdges: DiagramEdge[] = [
      { id: 't1', a: 'p1', b: 'core', kind: 'trunk', d: '', ends: { from: { x: 106, y: 18 }, to: { x: 156, y: 80 } } },
      { id: 't2', a: 'p2', b: 'core', kind: 'trunk', d: '', ends: { from: { x: 206, y: 18 }, to: { x: 156, y: 80 } } },
    ]
    const fanDirs = new Map<string, LinkDirs>([
      ['t1', { ab: dir(2e9), ba: dir(500e6), stale: false }],
      ['t2', { ab: dir(1e9), ba: dir(500e6), stale: false }],
    ])

    const arcGlyphs = new Map<string, Glyph>([
      ['c1', { id: 'c1', label: 'core-01', x: 62, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }],
      ['c2', { id: 'c2', label: 'core-02', x: 162, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }],
    ])
    const arcEdge: DiagramEdge = {
      id: 'c1~c2', a: 'c1', b: 'c2', kind: 'trunk', d: '',
      ends: { from: { x: 106, y: 80 }, to: { x: 206, y: 80 } },
    }
    const arcDirs = new Map<string, LinkDirs>([
      ['c1~c2', { ab: dir(300e6), ba: dir(100e6), stale: false }],
    ])

    let overlaps = 0
    for (let k = 0.3; k <= 4; k += 0.013) {
      const fanBeads = placeDiagramBeads(baseLayout({ glyphs: fanGlyphs, edges: fanEdges }), fanDirs, k)
      const arcBeads = placeDiagramBeads(baseLayout({ glyphs: arcGlyphs, edges: [arcEdge] }), arcDirs, k)

      for (const [beads, glyphs] of [[fanBeads, fanGlyphs], [arcBeads, arcGlyphs]] as const) {
        for (const bead of beads) {
          for (const g of glyphs.values()) {
            if (g.band !== 'rack' && hits(beadBox(bead, k), pillBox(g, k))) overlaps++
          }
        }
      }
    }
    expect(overlaps).toBe(0)
  })

  test('test_placeDiagramBeads_pillWithUplinks_trunkBeadNeverCoversItsStrip', () => {
    // A peer -> firewall trunk passes a border leaf whose strip hangs under it: the chord's
    // midpoint (206, 109) is inside that strip band (y 98 to 98 + PILL_STRIP_H + 3).
    const border: Glyph = { id: 'bl', label: 'border-01', x: 162, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }
    const glyphs = new Map<string, Glyph>([
      ['peer', { id: 'peer', label: 'peer-01', x: 62, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }],
      ['bl', border],
      ['fw', { id: 'fw', label: 'fw-01', x: 262, y: 200, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }],
    ])
    const edges: DiagramEdge[] = [
      { id: 'peer~fw', a: 'peer', b: 'fw', kind: 'trunk', d: '', ends: { from: { x: 106, y: 18 }, to: { x: 306, y: 200 } } },
    ]
    const uplinks = new Map([['bl', [{ edgeId: 'bl~s1', spineId: 's1' }]]])
    const layout = baseLayout({ glyphs, edges, uplinks })
    const dirs = new Map<string, LinkDirs>([['peer~fw', { ab: dir(2e9), ba: dir(500e6), stale: false }]])

    let placed = 0
    let covered = 0
    for (let k = 0.3; k <= 4; k += 0.013) {
      for (const bead of placeDiagramBeads(layout, dirs, k)) {
        placed++
        if (hits(beadBox(bead, k), pillBox(border, k, PILL_STRIP_H + 3))) covered++
      }
    }
    expect(placed).toBeGreaterThan(0)
    expect(covered).toBe(0)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 7. Error beads: burnt-orange error row, 0-bps / null-bps placement, priority, error risers
// ─────────────────────────────────────────────────────────────────────────────

describe('placeDiagramBeads error alerts', () => {
  const peer1: Glyph = { id: 'p1', label: 'peer-01', x: 62, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }
  const peer2: Glyph = { id: 'p2', label: 'peer-02', x: 162, y: 0, w: 88, h: 18, band: 'peer', tier: 'remote', roleColor: null }
  const core: Glyph = { id: 'core', label: 'core-01', x: 112, y: 80, w: 88, h: 18, band: 'core', tier: 'core', roleColor: null }
  const glyphs = new Map<string, Glyph>([['p1', peer1], ['p2', peer2], ['core', core]])
  const trunk1: DiagramEdge = {
    id: 't1', a: 'p1', b: 'core', kind: 'trunk', d: '',
    ends: { from: { x: 106, y: 18 }, to: { x: 156, y: 80 } },
  }
  const trunk2: DiagramEdge = {
    id: 't2', a: 'p2', b: 'core', kind: 'trunk', d: '',
    ends: { from: { x: 206, y: 18 }, to: { x: 156, y: 80 } },
  }

  test('test_placeDiagramBeads_erroringTrunk_addsOrangeErrorRowAndWinsCollisionPriority', () => {
    const layout = baseLayout({ glyphs, edges: [trunk1, trunk2] })
    // t1 is much busier (10G) than t2 (100M), but t2 has active errors -> t2 wins the slot at k=1
    const dirs = new Map<string, LinkDirs>([
      ['t1', { ab: dir(10e9), ba: dir(5e9), stale: false }],
      ['t2', { ab: dir(100e6), ba: dir(50e6), stale: false, errorRate: 4.5 }],
    ])
    const beads = placeDiagramBeads(layout, dirs, 1)
    expect(beads).toHaveLength(1)
    expect(beads[0]!.key).toBe('t2')
    expect(beads[0]!.alert).toBe('error')
    expect(beads[0]!.rows).toHaveLength(2)
    expect(beads[0]!.rows[1]).toEqual({ text: '⚠ 4.5 err/s', color: '#c2410c', alert: 'error' })
  })

  test('test_placeDiagramBeads_erroringTrunkWithNullBps_stillPlacesErrorBead', () => {
    const layout = baseLayout({ glyphs, edges: [trunk1] })
    const dirs = new Map<string, LinkDirs>([
      ['t1', { ab: dir(null), ba: dir(null), stale: false, errorRate: 12 }],
    ])
    const beads = placeDiagramBeads(layout, dirs, 1)
    expect(beads).toHaveLength(1)
    expect(beads[0]!.alert).toBe('error')
    expect(beads[0]!.rows).toEqual([{ text: '⚠ 12 err/s', color: '#c2410c', alert: 'error' }])
  })

  test('test_placeDiagramBeads_unfocusedErrorRiser_placesErrorBeadUnlessStale', () => {
    const riser: DiagramEdge = {
      id: 'lf~s1', a: 'lf', b: 's1', kind: 'riser', d: '',
      ends: { from: { x: 100, y: 400 }, to: { x: 300, y: 200 } },
    }
    const layout = baseLayout({ edges: [riser] })
    const freshErr = new Map<string, LinkDirs>([
      ['lf~s1', { ab: dir(1e9), ba: dir(200e6), stale: false, errorRate: 2.0 }],
    ])
    const beads = placeDiagramBeads(layout, freshErr, 1, [], new Set(), new Set(['lf~s1']))
    expect(beads).toHaveLength(1)
    expect(beads[0]!.key).toBe('lf~s1')
    expect(beads[0]!.alert).toBe('error')
    expect(beads[0]!.rows.some((r) => r.text === '⚠ 2.0 err/s' && r.color === '#c2410c')).toBe(true)

    const staleErr = new Map<string, LinkDirs>([
      ['lf~s1', { ab: dir(1e9), ba: dir(200e6), stale: true, errorRate: 2.0 }],
    ])
    expect(placeDiagramBeads(layout, staleErr, 1, [], new Set(), new Set(['lf~s1']))).toHaveLength(0)
  })

  test('test_placeDiagramBeads_downTrunk_crimsonRowBeatsErrorPriorityAndPlacesAtZeroBps', () => {
    const layout = baseLayout({ glyphs, edges: [trunk1, trunk2] })
    // t1 has active errors (10G), t2 is DOWN at 0 bps -> t2 wins collision slot at k=1
    const dirs = new Map<string, LinkDirs>([
      ['t1', { ab: dir(10e9), ba: dir(5e9), stale: false, errorRate: 5.0 }],
      ['t2', { ab: dir(0), ba: dir(0), stale: false, down: true }],
    ])
    const beads = placeDiagramBeads(layout, dirs, 1)
    expect(beads).toHaveLength(1)
    expect(beads[0]!.key).toBe('t2')
    expect(beads[0]!.alert).toBe('down')
    expect(beads[0]!.rows).toEqual([{ text: '⚠ DOWN', color: '#b91c1c', alert: 'down' }])
  })

  test('test_placeDiagramBeads_downRiserUnderPodColumns_placedAsWithoutPodTags', () => {
    // The keep-out-of-other-pods rule is for WAN-trunk rate beads only: an alert riser bead must never move or drop
    const riser: DiagramEdge = {
      id: 'lf~s1', a: 'lf', b: 's1', kind: 'riser', d: '',
      ends: { from: { x: 100, y: 400 }, to: { x: 300, y: 200 } },
    }
    const layout = baseLayout({ edges: [riser] })
    const dirs = new Map<string, LinkDirs>([['lf~s1', { ab: dir(null), ba: dir(null), stale: false, down: true }]])
    const headers = [
      { x: 60, y: 20, w: 80, h: 18, pod: 'pod1' },
      { x: 150, y: 20, w: 300, h: 18, pod: 'pod2' },
    ]
    const plain = placeDiagramBeads(layout, dirs, 1, [], new Set(), new Set(['lf~s1']), headers.map(({ pod: _, ...h }) => h))
    const tagged = placeDiagramBeads(layout, dirs, 1, [], new Set(), new Set(['lf~s1']), headers)
    expect(plain).toHaveLength(1)
    expect(tagged).toEqual(plain)
  })

  test('test_placeDiagramBeads_unfocusedDownRiser_placesDownBeadAtNullBps', () => {
    const riser: DiagramEdge = {
      id: 'lf~s1', a: 'lf', b: 's1', kind: 'riser', d: '',
      ends: { from: { x: 100, y: 400 }, to: { x: 300, y: 200 } },
    }
    const layout = baseLayout({ edges: [riser] })
    const dirs = new Map<string, LinkDirs>([
      ['lf~s1', { ab: dir(null), ba: dir(null), stale: false, down: true }],
    ])
    const beads = placeDiagramBeads(layout, dirs, 1, [], new Set(), new Set(['lf~s1']))
    expect(beads).toHaveLength(1)
    expect(beads[0]!.alert).toBe('down')
    expect(beads[0]!.rows).toEqual([{ text: '⚠ DOWN', color: '#b91c1c', alert: 'down' }])
  })
})
