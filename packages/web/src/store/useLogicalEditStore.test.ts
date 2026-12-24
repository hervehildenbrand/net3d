import { describe, it, expect, beforeEach } from 'vitest'
import { useLogicalEditStore } from './useLogicalEditStore'
import {
  validateLogicalRules,
  DEFAULT_ROWS,
  MAX_LOGICAL_ROWS,
  type LogicalRulesInput,
  type LogicalRules,
} from '@net3d/shared'
import { sameRules, builtinPlacement, defaultRules } from '../lib/logicalEdit'

// Reset store between tests
beforeEach(() => {
  useLogicalEditStore.getState().exit()
})

describe('enter', () => {
  it('test_enter_nothingSaved_defaultRowsCleanAndActive', () => {
    useLogicalEditStore.getState().enter(null)
    const s = useLogicalEditStore.getState()
    expect(s.active).toBe(true)
    expect(s.dirty).toBe(false)
    expect(s.rules.rows).toHaveLength(2)
    expect(s.rules.rows[0]!.id).toBe('core')
    expect(s.rules.rows[1]!.id).toBe('spine')
    expect(Object.keys(s.rules.roles)).toHaveLength(0)
  })

  it('test_enter_savedRules_workingCopyEqualsSaved', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'custom' }],
      roles: { switch_spine: 'spine', router: 'core' },
    }
    useLogicalEditStore.getState().enter(saved)
    const s = useLogicalEditStore.getState()
    expect(s.active).toBe(true)
    expect(s.dirty).toBe(false)
    expect(sameRules(s.rules, saved)).toBe(true)
    expect(sameRules(s.seed, saved)).toBe(true)
  })

  it('test_enter_savedOrNothing_baseIsTheSavedVersion', () => {
    const saved: LogicalRules = { version: 1, updatedAt: '2026-11-14T09:00:00.000Z', rows: [...DEFAULT_ROWS], roles: {} }
    useLogicalEditStore.getState().enter(saved)
    expect(useLogicalEditStore.getState().baseUpdatedAt).toBe('2026-11-14T09:00:00.000Z')
    // Re-entering (the reseed path follows a colleague's save) moves the base with it
    useLogicalEditStore.getState().enter({ ...saved, updatedAt: '2026-11-14T09:30:00.000Z' })
    expect(useLogicalEditStore.getState().baseUpdatedAt).toBe('2026-11-14T09:30:00.000Z')
    useLogicalEditStore.getState().enter(null)
    expect(useLogicalEditStore.getState().baseUpdatedAt).toBeNull()
  })
})

describe('exit', () => {
  it('test_exit_savedSession_baseCleared', () => {
    useLogicalEditStore.getState().enter({ version: 1, updatedAt: 'T1', rows: [...DEFAULT_ROWS], roles: {} })
    useLogicalEditStore.getState().exit()
    expect(useLogicalEditStore.getState().baseUpdatedAt).toBeNull()
  })

  it('test_exit_afterEdits_inactiveDefaultsClean', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    expect(useLogicalEditStore.getState().dirty).toBe(true)
    useLogicalEditStore.getState().exit()
    const s = useLogicalEditStore.getState()
    expect(s.active).toBe(false)
    expect(s.dirty).toBe(false)
    expect(sameRules(s.rules, defaultRules())).toBe(true)
  })
})

describe('setRolePlacement', () => {
  it('test_setRolePlacement_customRow_overrideStoredAndDirty', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'custom' }],
      roles: {},
    }
    useLogicalEditStore.getState().enter(saved)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'row-1')
    const s = useLogicalEditStore.getState()
    expect(s.rules.roles['switch_spine']).toBe('row-1')
    expect(s.dirty).toBe(true)
  })

  it('test_setRolePlacement_builtinPlacement_overrideRemoved', () => {
    // spine has builtin placement 'spine'
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS],
      roles: { switch_spine: 'core' }, // override exists
    }
    useLogicalEditStore.getState().enter(saved)
    expect(useLogicalEditStore.getState().rules.roles['switch_spine']).toBe('core')
    // Setting to builtin placement removes override
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'spine')
    const s = useLogicalEditStore.getState()
    expect(s.rules.roles['switch_spine']).toBeUndefined()
  })

  it('test_setRolePlacement_null_overrideRemoved', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS],
      roles: { switch_spine: 'core' },
    }
    useLogicalEditStore.getState().enter(saved)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', null)
    expect(useLogicalEditStore.getState().rules.roles['switch_spine']).toBeUndefined()
  })

  it('test_setRolePlacement_backToSeedValue_notDirty', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS],
      roles: { switch_spine: 'core' },
    }
    useLogicalEditStore.getState().enter(saved)
    // change it
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'spine')
    expect(useLogicalEditStore.getState().dirty).toBe(true)
    // change it back
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    expect(useLogicalEditStore.getState().dirty).toBe(false)
  })

  it('test_setRolePlacement_roleWithoutTableRule_countStoredAsOverride', () => {
    // console_server has no table rule (builtinPlacement returns null)
    expect(builtinPlacement('console_server')).toBeNull()
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().setRolePlacement('console_server', 'count')
    expect(useLogicalEditStore.getState().rules.roles['console_server']).toBe('count')
    // Setting to core should also be stored
    useLogicalEditStore.getState().setRolePlacement('console_server', 'core')
    expect(useLogicalEditStore.getState().rules.roles['console_server']).toBe('core')
  })

  it('test_setRolePlacement_unknownRow_ignored', () => {
    useLogicalEditStore.getState().enter(null)
    const rulesBefore = useLogicalEditStore.getState().rules
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'nonexistent-row')
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
    expect(useLogicalEditStore.getState().dirty).toBe(false)
  })

  it('test_setRolePlacement_emptyRole_ignored', () => {
    useLogicalEditStore.getState().enter(null)
    const rulesBefore = useLogicalEditStore.getState().rules
    useLogicalEditStore.getState().setRolePlacement('', 'core')
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
    expect(useLogicalEditStore.getState().dirty).toBe(false)
  })

  it('test_setRolePlacement_sameValue_rulesIdentityKept', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS],
      roles: { switch_spine: 'core' },
    }
    useLogicalEditStore.getState().enter(saved)
    const rulesBefore = useLogicalEditStore.getState().rules
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
  })
})

describe('addRow', () => {
  it('test_addRow_insertsRow1AboveSpines', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().addRow()
    const s = useLogicalEditStore.getState()
    expect(s.rules.rows).toHaveLength(3)
    // New row inserted before spine (core, row-1, spine)
    expect(s.rules.rows[1]!.id).toBe('row-1')
    expect(s.rules.rows[1]!.label).toBe('row 1')
    expect(s.rules.rows[2]!.id).toBe('spine')
    expect(s.dirty).toBe(true)
  })

  it('test_addRow_afterRemovingRow1_reusesRow1', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().addRow() // row-1
    useLogicalEditStore.getState().addRow() // row-2
    useLogicalEditStore.getState().removeRow('row-1')
    useLogicalEditStore.getState().addRow() // should be row-1 again
    const s = useLogicalEditStore.getState()
    const ids = s.rules.rows.map(r => r.id)
    expect(ids).toContain('row-1')
    expect(ids).toContain('row-2')
  })

  it('test_addRow_at12Rows_ignored', () => {
    const rows = [
      ...DEFAULT_ROWS,
      ...Array.from({ length: 10 }, (_, i) => ({ id: `row-${i + 1}`, label: `r${i + 1}` })),
    ]
    expect(rows.length).toBe(MAX_LOGICAL_ROWS)
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows,
      roles: {},
    }
    useLogicalEditStore.getState().enter(saved)
    const rulesBefore = useLogicalEditStore.getState().rules
    useLogicalEditStore.getState().addRow()
    // Should be ignored (13th row not allowed)
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
    expect(useLogicalEditStore.getState().rules.rows).toHaveLength(12)
  })
})

describe('renameRow', () => {
  it('test_renameRow_paddedLabel_storedTrimmed', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().renameRow('core', '  Core  Routers  ')
    expect(useLogicalEditStore.getState().rules.rows[0]!.label).toBe('Core Routers')
  })

  it('test_renameRow_blank_ignored', () => {
    useLogicalEditStore.getState().enter(null)
    const rulesBefore = useLogicalEditStore.getState().rules
    useLogicalEditStore.getState().renameRow('core', '   ')
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
    expect(useLogicalEditStore.getState().rules.rows[0]!.label).toBe('core')
  })
})

describe('moveRow', () => {
  it('test_moveRow_up_swapsWithPrevious', () => {
    useLogicalEditStore.getState().enter(null)
    // Default is [core, spine], move spine up
    useLogicalEditStore.getState().moveRow('spine', -1)
    const s = useLogicalEditStore.getState()
    expect(s.rules.rows[0]!.id).toBe('spine')
    expect(s.rules.rows[1]!.id).toBe('core')
    expect(s.dirty).toBe(true)
  })

  it('test_moveRow_topRowUp_unchanged', () => {
    useLogicalEditStore.getState().enter(null)
    const rulesBefore = useLogicalEditStore.getState().rules
    useLogicalEditStore.getState().moveRow('core', -1)
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
  })

  it('test_moveRow_builtinRowDown_moves', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().moveRow('core', 1)
    const s = useLogicalEditStore.getState()
    expect(s.rules.rows[0]!.id).toBe('spine')
    expect(s.rules.rows[1]!.id).toBe('core')
  })
})

describe('removeRow', () => {
  it('test_removeRow_customRow_rowAndItsRulesDropped', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'custom' }],
      roles: { switch_spine: 'row-1', router: 'row-1' },
    }
    useLogicalEditStore.getState().enter(saved)
    useLogicalEditStore.getState().removeRow('row-1')
    const s = useLogicalEditStore.getState()
    expect(s.rules.rows.some(r => r.id === 'row-1')).toBe(false)
    expect(s.rules.roles['switch_spine']).toBeUndefined()
    expect(s.rules.roles['router']).toBeUndefined()
    expect(s.dirty).toBe(true)
  })

  it('test_removeRow_builtinRow_ignored', () => {
    useLogicalEditStore.getState().enter(null)
    const rulesBefore = useLogicalEditStore.getState().rules
    useLogicalEditStore.getState().removeRow('core')
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
    useLogicalEditStore.getState().removeRow('spine')
    expect(useLogicalEditStore.getState().rules).toBe(rulesBefore)
  })
})

describe('revert', () => {
  it('test_revert_afterEdits_seedRestoredClean', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS],
      roles: { switch_spine: 'core' },
    }
    useLogicalEditStore.getState().enter(saved)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'spine')
    useLogicalEditStore.getState().addRow()
    expect(useLogicalEditStore.getState().dirty).toBe(true)
    useLogicalEditStore.getState().revert()
    const s = useLogicalEditStore.getState()
    expect(s.dirty).toBe(false)
    expect(sameRules(s.rules, saved)).toBe(true)
  })
})

describe('markSaved', () => {
  it('test_markSaved_sentDraft_cleanAndRevertTargetsIt', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    const sent = { ...useLogicalEditStore.getState().rules }
    useLogicalEditStore.getState().markSaved(sent, 'T2')
    expect(useLogicalEditStore.getState().dirty).toBe(false)
    // Further edits dirty relative to the new seed
    useLogicalEditStore.getState().setRolePlacement('router', 'spine')
    expect(useLogicalEditStore.getState().dirty).toBe(true)
    // Revert goes to the newly saved state
    useLogicalEditStore.getState().revert()
    expect(sameRules(useLogicalEditStore.getState().rules, sent)).toBe(true)
  })

  it('test_markSaved_editedWhileSaving_staysDirty', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    const sent = { ...useLogicalEditStore.getState().rules }
    // More edits after sent was captured
    useLogicalEditStore.getState().setRolePlacement('router', 'spine')
    useLogicalEditStore.getState().markSaved(sent, 'T2')
    // Still dirty because rules != sent (which is now the seed)
    expect(useLogicalEditStore.getState().dirty).toBe(true)
  })

  it('test_markSaved_serverStamp_advancesBase', () => {
    useLogicalEditStore.getState().enter({ version: 1, updatedAt: 'T1', rows: [...DEFAULT_ROWS], roles: {} })
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    useLogicalEditStore.getState().markSaved({ ...useLogicalEditStore.getState().rules }, 'T2')
    expect(useLogicalEditStore.getState().baseUpdatedAt).toBe('T2')
  })

  it('test_markSaved_afterReset_baseNull', () => {
    // A reset deletes the document: the next save must create, not replace
    useLogicalEditStore.getState().enter({ version: 1, updatedAt: 'T1', rows: [...DEFAULT_ROWS], roles: {} })
    useLogicalEditStore.getState().markSaved(defaultRules(), null)
    expect(useLogicalEditStore.getState().baseUpdatedAt).toBeNull()
  })

  it('test_markSaved_afterExit_ignored', () => {
    useLogicalEditStore.getState().enter(null)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    const sent = { ...useLogicalEditStore.getState().rules }
    useLogicalEditStore.getState().exit()
    // markSaved after exit is a no-op
    const stateBefore = useLogicalEditStore.getState()
    useLogicalEditStore.getState().markSaved(sent, 'T2')
    expect(useLogicalEditStore.getState()).toBe(stateBefore)
  })
})

describe('resetToDefault', () => {
  it('test_resetToDefault_afterEdits_defaultRowsNoRules', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'custom' }],
      roles: { switch_spine: 'row-1' },
    }
    useLogicalEditStore.getState().enter(saved)
    useLogicalEditStore.getState().resetToDefault()
    const s = useLogicalEditStore.getState()
    expect(s.rules.rows).toHaveLength(2)
    expect(s.rules.rows[0]!.id).toBe('core')
    expect(s.rules.rows[1]!.id).toBe('spine')
    expect(Object.keys(s.rules.roles)).toHaveLength(0)
    expect(s.dirty).toBe(true)
  })
})

describe('actions', () => {
  it('test_actions_everyAction_workingCopyAlwaysValid', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'custom' }],
      roles: { switch_spine: 'row-1' },
    }
    useLogicalEditStore.getState().enter(saved)

    // Apply various actions and verify validity after each
    const checkValid = () => expect(validateLogicalRules(useLogicalEditStore.getState().rules)).toBeNull()

    checkValid()
    useLogicalEditStore.getState().setRolePlacement('router', 'core')
    checkValid()
    useLogicalEditStore.getState().addRow()
    checkValid()
    useLogicalEditStore.getState().renameRow('row-2', 'New Name')
    checkValid()
    useLogicalEditStore.getState().moveRow('row-2', -1)
    checkValid()
    useLogicalEditStore.getState().setRolePlacement('firewall', 'row-2')
    checkValid()
    useLogicalEditStore.getState().removeRow('row-1')
    checkValid()
    useLogicalEditStore.getState().revert()
    checkValid()
    useLogicalEditStore.getState().resetToDefault()
    checkValid()
  })

  it('test_actions_frozenSavedInput_neverMutated', () => {
    const saved: LogicalRules = {
      version: 1,
      updatedAt: '2024-01-01',
      rows: [...DEFAULT_ROWS, { id: 'row-1', label: 'custom' }],
      roles: { switch_spine: 'row-1' },
    }
    // Freeze the input deeply
    Object.freeze(saved)
    Object.freeze(saved.rows)
    saved.rows.forEach(r => Object.freeze(r))
    Object.freeze(saved.roles)

    // These should not throw (would throw if mutated)
    useLogicalEditStore.getState().enter(saved)
    useLogicalEditStore.getState().setRolePlacement('router', 'core')
    useLogicalEditStore.getState().addRow()
    useLogicalEditStore.getState().renameRow('core', 'Core Routers')
    useLogicalEditStore.getState().moveRow('spine', -1)
    useLogicalEditStore.getState().removeRow('row-1')
    useLogicalEditStore.getState().revert()
    useLogicalEditStore.getState().resetToDefault()

    // Original should be untouched
    expect(saved.rows).toHaveLength(3)
    expect(saved.roles['switch_spine']).toBe('row-1')
  })
})
