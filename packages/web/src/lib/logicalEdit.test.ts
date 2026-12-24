import { describe, it, expect } from 'vitest'
import {
  defaultRules,
  sameRules,
  nextRowId,
  cleanLabel,
  builtinPlacement,
  placementLabel,
  isBuiltinRow,
  effectiveRules,
  shouldReseed,
  DRAG_THRESHOLD,
} from './logicalEdit'
import {
  validateLogicalRules,
  DEFAULT_ROWS,
  MAX_ROW_LABEL,
  type LogicalRulesInput,
  type LogicalRules,
} from '@net3d/shared'

describe('defaultRules', () => {
  it('test_defaultRules_twoCalls_independentCopiesAndValid', () => {
    const a = defaultRules()
    const b = defaultRules()
    // independent copies
    expect(a).not.toBe(b)
    expect(a.rows).not.toBe(b.rows)
    expect(a.roles).not.toBe(b.roles)
    // valid
    expect(validateLogicalRules(a)).toBeNull()
    expect(validateLogicalRules(b)).toBeNull()
  })
})

describe('sameRules', () => {
  it('test_sameRules_roleKeyOrderDiffers_true', () => {
    const a: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: { foo: 'core', bar: 'spine' } }
    const b: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: { bar: 'spine', foo: 'core' } }
    expect(sameRules(a, b)).toBe(true)
  })

  it('test_sameRules_rowOrderDiffers_false', () => {
    const a: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: {} }
    const b: LogicalRulesInput = { rows: [...DEFAULT_ROWS].reverse(), roles: {} }
    expect(sameRules(a, b)).toBe(false)
  })

  it('test_sameRules_rolesDiffer_false', () => {
    // sameRules decides whether the editor has unsaved changes: every part counts
    const base: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: { switch_leaf: 'rack' } }
    expect(sameRules(base, { rows: base.rows, roles: { switch_leaf: 'count' } })).toBe(false)
    expect(sameRules(base, { rows: base.rows, roles: { switch_blade: 'rack' } })).toBe(false)
    expect(sameRules(base, { rows: base.rows, roles: {} })).toBe(false)
  })

  it('test_sameRules_rowIdDiffers_false', () => {
    const a: LogicalRulesInput = { rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'x' }], roles: {} }
    const b: LogicalRulesInput = { rows: [...DEFAULT_ROWS, { id: 'row-2', label: 'x' }], roles: {} }
    expect(sameRules(a, b)).toBe(false)
  })

  it('test_sameRules_labelDiffers_false', () => {
    const a: LogicalRulesInput = { rows: [{ id: 'core', label: 'core' }, { id: 'spine', label: 'spines' }], roles: {} }
    const b: LogicalRulesInput = { rows: [{ id: 'core', label: 'CORE' }, { id: 'spine', label: 'spines' }], roles: {} }
    expect(sameRules(a, b)).toBe(false)
  })
})

describe('nextRowId', () => {
  it('test_nextRowId_noCustomRows_row1', () => {
    expect(nextRowId([...DEFAULT_ROWS])).toBe('row-1')
  })

  it('test_nextRowId_gapInIds_lowestFree', () => {
    const rows = [
      ...DEFAULT_ROWS,
      { id: 'row-1', label: 'one' },
      { id: 'row-3', label: 'three' },
    ]
    expect(nextRowId(rows)).toBe('row-2')
  })

  it('test_nextRowId_result_passesValidator', () => {
    const rows = [...DEFAULT_ROWS]
    const id = nextRowId(rows)
    const doc: LogicalRulesInput = {
      rows: [...rows, { id, label: 'new' }],
      roles: {},
    }
    expect(validateLogicalRules(doc)).toBeNull()
  })

  it('test_nextRowId_12Rows_returnsRow11', () => {
    // A valid 12-row document (MAX_LOGICAL_ROWS) still returns an id
    // for the store guard to reject; it must not hang.
    const rows = [
      ...DEFAULT_ROWS,
      ...Array.from({ length: 10 }, (_, i) => ({ id: `row-${i + 1}`, label: `r${i + 1}` })),
    ]
    expect(rows.length).toBe(12)
    expect(validateLogicalRules({ rows, roles: {} })).toBeNull()
    // row-1 through row-10 are taken; next free is row-11
    expect(nextRowId(rows)).toBe('row-11')
  })
})

describe('cleanLabel', () => {
  it('test_cleanLabel_paddedAndDoubleSpaced_trimmedSingleSpaced', () => {
    expect(cleanLabel('  hello   world  ')).toBe('hello world')
  })

  it('test_cleanLabel_blank_null', () => {
    expect(cleanLabel('')).toBeNull()
    expect(cleanLabel('   ')).toBeNull()
  })

  it('test_cleanLabel_cutInsideSurrogatePair_dropsTheWholeCharacter', () => {
    // An emoji is two UTF-16 units: cutting between them would save half a character
    const cut = cleanLabel('a'.repeat(23) + '\u{1F600}')
    expect(cut).toBe('a'.repeat(23))
    // One that fits is kept whole
    expect(cleanLabel('a'.repeat(22) + '\u{1F600}')).toBe('a'.repeat(22) + '\u{1F600}')
  })

  it('test_cleanLabel_tooLong_cutToMax', () => {
    const long = 'a'.repeat(MAX_ROW_LABEL + 10)
    const result = cleanLabel(long)
    expect(result).toBe('a'.repeat(MAX_ROW_LABEL))
  })

  it('test_cleanLabel_cutAfterSpace_noTrailingSpace', () => {
    // Input that, after trim + collapse, has a space near MAX_ROW_LABEL
    // e.g. 23 'a's + ' bcd' = 27 chars; collapse is no-op; slice(0,24) = 23 a's + space
    // Must return without trailing space
    const input = 'a'.repeat(23) + ' bcd'
    const result = cleanLabel(input)
    expect(result).toBe('a'.repeat(23))
    expect(result!.endsWith(' ')).toBe(false)
  })

  it('test_cleanLabel_onlyControlCharacters_null', () => {
    // Labels with only control/format characters have no visible character
    expect(cleanLabel('\u0001')).toBeNull()
    expect(cleanLabel('a\u0000b')).toBeNull() // has control char, validator refuses
    expect(cleanLabel('​')).toBeNull() // zero-width space only
  })
})

describe('builtinPlacement', () => {
  it('test_builtinPlacement_compositeRoles_tablePlacement', () => {
    // firewall -> rack (leaf)
    expect(builtinPlacement('firewall')).toBe('rack')
    expect(builtinPlacement('firewall_oob')).toBe('rack')
    // border -> core
    expect(builtinPlacement('switch_border_leaf')).toBe('core')
    expect(builtinPlacement('router_border')).toBe('core')
    // spine -> spine
    expect(builtinPlacement('spine')).toBe('spine')
    expect(builtinPlacement('switch_spine')).toBe('spine')
    // leaf/access/oob/switch/tor -> rack
    expect(builtinPlacement('leaf')).toBe('rack')
    expect(builtinPlacement('switch_access')).toBe('rack')
    expect(builtinPlacement('router_oob')).toBe('rack')
    expect(builtinPlacement('switch')).toBe('rack')
    expect(builtinPlacement('switch_tor')).toBe('rack')
    // core/router/edge -> core
    expect(builtinPlacement('core')).toBe('core')
    expect(builtinPlacement('router')).toBe('core')
    expect(builtinPlacement('router_edge')).toBe('core')
  })

  it('test_builtinPlacement_roleWithoutTableRule_null', () => {
    // Roles that don't match any TIER_RULES pattern
    expect(builtinPlacement('console_server')).toBeNull()
    expect(builtinPlacement('pdu')).toBeNull()
    expect(builtinPlacement('server')).toBeNull()
    expect(builtinPlacement('unknown_role')).toBeNull()
  })
})

describe('placementLabel', () => {
  it('test_placementLabel_renamedRow_usesCurrentLabel', () => {
    const rows = [
      { id: 'core', label: 'Core Routers' },
      { id: 'spine', label: 'Spine Switches' },
    ]
    expect(placementLabel('core', rows)).toBe('Core Routers')
    expect(placementLabel('spine', rows)).toBe('Spine Switches')
  })

  it('test_placementLabel_null_deviceDependentText', () => {
    expect(placementLabel(null, [...DEFAULT_ROWS])).toBe('device count · core if IGP')
  })

  it('test_placementLabel_rackAndCount_specialLabels', () => {
    expect(placementLabel('rack', [...DEFAULT_ROWS])).toBe('rack tile')
    expect(placementLabel('count', [...DEFAULT_ROWS])).toBe('device count')
  })
})

describe('isBuiltinRow', () => {
  it('test_isBuiltinRow_coreAndSpine_true', () => {
    expect(isBuiltinRow('core')).toBe(true)
    expect(isBuiltinRow('spine')).toBe(true)
    expect(isBuiltinRow('row-1')).toBe(false)
    expect(isBuiltinRow('rack')).toBe(false)
    expect(isBuiltinRow('peer')).toBe(false)
  })
})

describe('effectiveRules', () => {
  const working: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: { foo: 'core' } }
  const saved: LogicalRules = { version: 1, updatedAt: '2024-01-01', rows: [...DEFAULT_ROWS], roles: {} }

  it('test_effectiveRules_viewing_saved', () => {
    expect(effectiveRules(false, working, saved, false)).toBe(saved)
    expect(effectiveRules(false, working, null, false)).toBeNull()
  })

  it('test_effectiveRules_editingNothingSavedClean_null', () => {
    // Entering the editor with nothing saved seeds the default document:
    // nothing on screen may change until the first edit (keeps the built-in grid)
    expect(effectiveRules(true, defaultRules(), null, false)).toBeNull()
  })

  it('test_effectiveRules_editingNothingSavedDirty_working', () => {
    // editing, nothing saved, dirty -> working
    expect(effectiveRules(true, working, null, true)).toBe(working)
  })

  it('test_effectiveRules_editingSaved_working', () => {
    // editing with something saved -> always working
    expect(effectiveRules(true, working, saved, false)).toBe(working)
    expect(effectiveRules(true, working, saved, true)).toBe(working)
  })

  it('test_effectiveRules_editingCleanAfterSavedDocumentVanished_working', () => {
    // A colleague resets the rules while this clean session shows a saved,
    // non-default document: the diagram must keep showing what the panel shows
    const working: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'border leafs' }],
      roles: { switch_border_leaf: 'row-1' },
    }
    expect(effectiveRules(true, working, null, false)).toBe(working)
  })
})

describe('DRAG_THRESHOLD', () => {
  it('is exported', () => {
    expect(DRAG_THRESHOLD).toBe(3)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// C6: Role listing and drag helpers
// ─────────────────────────────────────────────────────────────────────────────

import {
  editableRole,
  siteRoleCounts,
  roleRows,
  startDrag,
  moveDrag,
  dropPlacement,
  type GlyphDrag,
  type RoleRow,
} from './logicalEdit'
import { fabricFixture } from './siteDiagramFixture'
import type { LogicalNode } from '@net3d/shared'

describe('editableRole', () => {
  it('test_editableRole_peerDevice_null', () => {
    const { graph } = fabricFixture()
    const peer = graph.nodes.find(n => n.tier === 'remote')!
    expect(peer).toBeDefined()
    expect(editableRole(peer)).toBeNull()
  })

  it('test_editableRole_localDevice_roleName', () => {
    const { graph } = fabricFixture()
    const local = graph.nodes.find(n => n.tier !== 'remote' && n.device?.roleName)!
    expect(local).toBeDefined()
    expect(editableRole(local)).toBe(local.device!.roleName)
  })

  it('test_editableRole_emptyRoleName_null', () => {
    const node: LogicalNode = {
      id: 'test',
      name: 'test',
      tier: 'leaf',
      siteName: 'DC1',
      device: { id: 'd1', name: 'dev1', siteName: 'DC1', roleName: '', roleColor: '' },
      sid: null,
    }
    expect(editableRole(node)).toBeNull()
  })
})

describe('siteRoleCounts', () => {
  it('test_siteRoleCounts_fabric_countsEveryLocalRole', () => {
    const { graph, racks } = fabricFixture()
    const counts = siteRoleCounts(racks, graph)
    // The fabric fixture has devices with these roles; all should be counted
    expect(counts.get('switch_spine')).toBe(2)
    expect(counts.get('switch_border_leaf')).toBe(6)
    expect(counts.get('switch_leaf')).toBe(4)
    expect(counts.get('switch_blade')).toBe(4)
    expect(counts.get('console_server')).toBe(1)
    // All roles from racks should be present
    for (const rack of racks) {
      for (const d of rack.devices) {
        expect(counts.has(d.roleName)).toBe(true)
      }
    }
    // Peer devices (remote tier) are excluded
    expect(counts.has('router_core')).toBe(false)
  })

  it('test_siteRoleCounts_graphOnly_countsLocalGraphNodes', () => {
    const { graph } = fabricFixture()
    // Empty racks -> counts come purely from graph nodes
    const counts = siteRoleCounts([], graph)
    expect(counts.get('switch_spine')).toBe(2)
    // Peers still excluded
    expect(counts.has('router_core')).toBe(false)
  })

  it('test_siteRoleCounts_deviceInRackAndGraph_countedOnce', () => {
    const { graph, racks } = fabricFixture()
    const counts = siteRoleCounts(racks, graph)
    // spine-01 and spine-02 are in racks AND in the graph; should each be counted once
    expect(counts.get('switch_spine')).toBe(2)
  })

  it('test_siteRoleCounts_nullGraph_countsRacksOnly', () => {
    const { racks } = fabricFixture()
    const counts = siteRoleCounts(racks, null)
    // Should still count all devices from racks
    expect(counts.get('switch_spine')).toBe(2)
    expect(counts.get('switch_border_leaf')).toBe(6)
    expect(counts.size).toBeGreaterThan(0)
  })
})

describe('roleRows', () => {
  it('test_roleRows_roleNamedLikeObjectMember_valueEmpty', () => {
    // Roles named like Object.prototype members must return value '' not the method
    const counts = new Map([['constructor', 1]])
    const rules = defaultRules()
    const rows = roleRows(counts, rules)
    expect(rows[0]!.value).toBe('')
    expect(typeof rows[0]!.value).toBe('string')
  })

  it('test_roleRows_roleOnlyInSavedRule_listedLastWithCountZero', () => {
    const { racks, graph } = fabricFixture()
    const counts = siteRoleCounts(racks, graph)
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS],
      roles: { 'nonexistent_role': 'core' },
    }
    const rows = roleRows(counts, rules)
    // The nonexistent role should be last with count 0
    const last = rows[rows.length - 1]!
    expect(last.role).toBe('nonexistent_role')
    expect(last.count).toBe(0)
    expect(last.value).toBe('core')
  })

  it('test_roleRows_fabric_sortedByRoleName', () => {
    const { racks, graph } = fabricFixture()
    const roles = roleRows(siteRoleCounts(racks, graph), { rows: [...DEFAULT_ROWS], roles: {} }).map(r => r.role)
    expect(roles.length).toBeGreaterThan(5)
    expect(roles).toEqual([...roles].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })))
    expect(roles[0]).toBe('console_server')
  })

  it('test_roleRows_overriddenRole_valueIsPlacement', () => {
    const { racks, graph } = fabricFixture()
    const counts = siteRoleCounts(racks, graph)
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS],
      roles: { 'switch_spine': 'core' },
    }
    const rows = roleRows(counts, rules)
    const spineRow = rows.find(r => r.role === 'switch_spine')!
    expect(spineRow.value).toBe('core')
  })

  it('test_roleRows_noOverride_valueEmptyAndBuiltinLabel', () => {
    const { racks, graph } = fabricFixture()
    const counts = siteRoleCounts(racks, graph)
    const rules: LogicalRulesInput = {
      rows: [...DEFAULT_ROWS],
      roles: {},
    }
    const rows = roleRows(counts, rules)
    const spineRow = rows.find(r => r.role === 'switch_spine')!
    expect(spineRow.value).toBe('')
    // builtinPlacement for switch_spine is 'spine', label should reflect that
    expect(spineRow.builtinLabel).toBe('spines')
  })
})

describe('moveDrag', () => {
  it('test_moveDrag_underThreshold_sameObject', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    // Move by less than DRAG_THRESHOLD (3px)
    const result = moveDrag(drag, 101, 101, { x: 50, y: 50 }, 'core')
    expect(result).toBe(drag) // Same object reference
    expect(result.moved).toBe(false)
  })

  it('test_moveDrag_exactlyAtThreshold_moved', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    expect(moveDrag(drag, 100 + DRAG_THRESHOLD, 100, { x: 1, y: 2 }, 'spine').moved).toBe(true)
    expect(moveDrag(drag, 100 + DRAG_THRESHOLD - 0.01, 100, { x: 1, y: 2 }, 'spine')).toBe(drag)
  })

  it('test_moveDrag_pastThreshold_movedWithPointAndLane', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    // Move by more than DRAG_THRESHOLD (3px)
    const at = { x: 150, y: 200 }
    const result = moveDrag(drag, 105, 105, at, 'spine')
    expect(result).not.toBe(drag) // New object
    expect(result.moved).toBe(true)
    expect(result.x).toBe(150)
    expect(result.y).toBe(200)
    expect(result.lane).toBe('spine')
  })
})

describe('dropPlacement', () => {
  it('test_dropPlacement_click_null', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    // Not moved -> click
    expect(dropPlacement(drag, 'spine')).toBeNull()
    // Still a click even if a lane was recorded: only a moved drag commits
    expect(dropPlacement({ ...drag, lane: 'core' }, 'spine')).toBeNull()
  })

  it('test_dropPlacement_noLane_null', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    const moved = moveDrag(drag, 200, 200, { x: 300, y: 300 }, null)
    expect(dropPlacement(moved, 'spine')).toBeNull()
  })

  it('test_dropPlacement_sameLaneAsSource_null', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    const moved = moveDrag(drag, 200, 200, { x: 300, y: 300 }, 'spine')
    // sourceLane is also 'spine'
    expect(dropPlacement(moved, 'spine')).toBeNull()
  })

  it('test_dropPlacement_rowLane_rowId', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    const moved = moveDrag(drag, 200, 200, { x: 300, y: 300 }, 'core')
    // Source lane is 'spine', target lane is 'core'
    expect(dropPlacement(moved, 'spine')).toBe('core')
  })

  it('test_dropPlacement_rackLane_rack', () => {
    const drag = startDrag('node1', 'switch_spine', 1, 100, 100)
    const moved = moveDrag(drag, 200, 200, { x: 300, y: 300 }, 'rack')
    expect(dropPlacement(moved, 'spine')).toBe('rack')
  })
})

describe('shouldReseed', () => {
  const seed: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: { switch_leaf: 'rack' } }
  const colleague: LogicalRules = { version: 1, updatedAt: '2026-10-09', rows: [...DEFAULT_ROWS], roles: { switch_leaf: 'count' } }
  const same: LogicalRules = { version: 1, updatedAt: '2026-10-09', rows: [...DEFAULT_ROWS], roles: { switch_leaf: 'rack' } }

  it('test_shouldReseed_cleanIdleSessionSavedChanged_true', () => {
    // A colleague saved while this session sat open and unchanged: follow them,
    // or this session's next save would silently undo their work
    expect(shouldReseed(true, false, false, seed, colleague)).toBe(true)
    // ...and likewise when they reset to the default
    expect(shouldReseed(true, false, false, seed, null)).toBe(true)
  })

  it('test_shouldReseed_savedEqualsSeed_false', () => {
    expect(shouldReseed(true, false, false, seed, same)).toBe(false)
    expect(shouldReseed(true, false, false, defaultRules(), null)).toBe(false)
  })

  it('test_shouldReseed_dirtyBusyInactiveOrUnknown_false', () => {
    // Never under the user's unsaved edits, during a save, outside a session,
    // or before the saved rules are known
    expect(shouldReseed(true, true, false, seed, colleague)).toBe(false)
    expect(shouldReseed(true, false, true, seed, colleague)).toBe(false)
    expect(shouldReseed(false, false, false, seed, colleague)).toBe(false)
    expect(shouldReseed(true, false, false, seed, undefined)).toBe(false)
  })
})
