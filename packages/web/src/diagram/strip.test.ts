import { describe, expect, test } from 'vitest'
import type { DirLive } from '@net3d/shared'
import type { EdgeStyle, RiserLive } from '../lib/logicalView'
import { stripOf } from './strip'

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────────────

const dir = (bps: number | null): DirLive => ({ bps, pct: bps === null ? null : bps / 1e9 })

const spines = ['s1', 's2']
const uplinks = [
  { edgeId: 'e1', spineId: 's1' },
  { edgeId: 'e2', spineId: 's2' },
]
const styles = new Map<string, EdgeStyle>([
  ['e1', { color: '#c1', width: 1, dashed: false }],
  ['e2', { color: '#c2', width: 1, dashed: false }],
])
const visible = new Set(['e1', 'e2'])

const live: RiserLive = {
  out: dir(1.1e9),
  in: dir(930.3e6),
  stale: false,
  perSpine: [
    { edgeId: 'e1', spineId: 's1', dirs: { out: dir(55.3e6), in: dir(512), stale: false } },
    { edgeId: 'e2', spineId: 's2', dirs: { out: dir(1.0e9), in: dir(900e6), stale: false } },
  ],
}

// ─────────────────────────────────────────────────────────────────────────────
// Cells
// ─────────────────────────────────────────────────────────────────────────────

describe('stripOf cells', () => {
  test('test_stripOf_bothLinksLive_twoLiveCellsWithStyleColours', () => {
    const s = stripOf(spines, uplinks, styles, visible, live, '↑', null)
    expect(s.cells).toEqual([
      { spineId: 's1', edgeId: 'e1', state: 'live', color: '#c1', dim: false, erroring: false, down: false },
      { spineId: 's2', edgeId: 'e2', state: 'live', color: '#c2', dim: false, erroring: false, down: false },
    ])
    expect(s.hasError).toBe(false)
    expect(s.hasDown).toBe(false)
    expect(s.text).toBe('↑1.1G ↓930M')
    expect(s.muted).toBe(false)
  })

  test('test_stripOf_noLinkToSpine_noneCell', () => {
    const s = stripOf(spines, [uplinks[0]!], styles, visible, live, '↑', null)
    expect(s.cells[1]).toEqual({ spineId: 's2', edgeId: null, state: 'none', color: null, dim: false, erroring: false, down: false })
  })

  test('test_stripOf_linkNotVisible_noneCell', () => {
    const s = stripOf(spines, uplinks, styles, new Set(['e1']), live, '↑', null)
    expect(s.cells[1]).toEqual({ spineId: 's2', edgeId: null, state: 'none', color: null, dim: false, erroring: false, down: false })
  })

  test('test_stripOf_dashedStyle_downCell', () => {
    const down = new Map(styles).set('e2', { color: '#c2', width: 1, dashed: true })
    const s = stripOf(spines, uplinks, down, visible, live, '↑', null)
    expect(s.cells[1]).toEqual({ spineId: 's2', edgeId: 'e2', state: 'down', color: '#c2', dim: false, erroring: false, down: false })
    expect(s.hasDown).toBe(false)
  })

  test('test_stripOf_operDownStyle_setsCellDownAndStripHasDown', () => {
    const downStyles = new Map(styles).set('e1', { color: '#dc2626', width: 3.5, dashed: true, down: true })
    const s = stripOf(spines, uplinks, downStyles, visible, live, '↑', null)
    expect(s.cells[0]).toEqual({ spineId: 's1', edgeId: 'e1', state: 'down', color: '#dc2626', dim: false, erroring: false, down: true })
    expect(s.cells[1]!.down).toBe(false)
    expect(s.hasDown).toBe(true)
  })

  test('test_stripOf_erroringStyle_setsCellErroringAndStripHasError', () => {
    const errStyles = new Map(styles).set('e1', { color: '#ea580c', width: 3.5, dashed: false, erroring: true, errorRate: 3.5 })
    const s = stripOf(spines, uplinks, errStyles, visible, live, '↑', null)
    expect(s.cells[0]!.erroring).toBe(true)
    expect(s.cells[1]!.erroring).toBe(false)
    expect(s.hasError).toBe(true)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Text
// ─────────────────────────────────────────────────────────────────────────────

describe('stripOf text', () => {
  test('test_stripOf_liveUndefined_textNull', () => {
    const s = stripOf(spines, uplinks, styles, visible, undefined, '↑', null)
    expect(s.text).toBeNull()
    expect(s.muted).toBe(false)
  })

  test('test_stripOf_bothDirectionsNull_textNull', () => {
    const s = stripOf(spines, uplinks, styles, visible, { ...live, out: dir(null), in: dir(null) }, '↑', null)
    expect(s.text).toBeNull()
    expect(s.muted).toBe(false)
  })

  test('test_stripOf_stale_mutedStale', () => {
    const s = stripOf(spines, uplinks, styles, visible, { ...live, stale: true }, '↑', null)
    expect(s.text).toBe('stale')
    expect(s.muted).toBe(true)
  })

  test('test_stripOf_outArrowDown_inWrittenFirst', () => {
    const s = stripOf(spines, uplinks, styles, visible, live, '↓', null)
    expect(s.text).toBe('↑930M ↓1.1G')
  })

  test('test_stripOf_nullDirection_enDash', () => {
    const s = stripOf(spines, uplinks, styles, visible, { ...live, out: dir(null) }, '↑', null)
    expect(s.text).toBe('↑– ↓930M')
    expect(s.muted).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Lens
// ─────────────────────────────────────────────────────────────────────────────

describe('stripOf lens', () => {
  test('test_stripOf_lens_textFromThatSpinesRow', () => {
    const s = stripOf(spines, uplinks, styles, visible, live, '↑', 's1')
    expect(s.text).toBe('↑55M ↓512b')
    expect(s.muted).toBe(false)
  })

  test('test_stripOf_lens_otherCellsDim', () => {
    const s = stripOf(spines, uplinks, styles, visible, live, '↑', 's1')
    expect(s.cells.map((c) => c.dim)).toEqual([false, true])
  })

  test('test_stripOf_lensWithoutLinkToThatSpine_mutedDash', () => {
    const s = stripOf(spines, [uplinks[1]!], styles, visible, live, '↑', 's1')
    expect(s.text).toBe('–')
    expect(s.muted).toBe(true)
  })
})
