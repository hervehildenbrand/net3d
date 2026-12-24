import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useAppStore } from '../store/useAppStore'
import { useEditStore } from '../store/useEditStore'
import { useLogicalEditStore } from '../store/useLogicalEditStore'
import { confirmLeave, confirmSiteChange, guardPopState } from './leaveGuard'

const editFloor = () => {
  useAppStore.getState().zoomToSite('AMS1')
  useEditStore.getState().enterEditMode('AMS1', [], [], { width: 20, depth: 20 })
}
const dirtyFloor = () => {
  editFloor()
  useEditStore.getState().setFloor({ width: 77, depth: 20 })
}
const dirtyRules = () => {
  useLogicalEditStore.getState().enter(null)
  useLogicalEditStore.getState().addRow()
}
const yes = () => vi.fn(() => true)
const no = () => vi.fn(() => false)

beforeEach(() => {
  useEditStore.getState().exitEditMode()
  useLogicalEditStore.getState().exit()
  useAppStore.getState().zoomToMap()
})
afterEach(() => vi.unstubAllGlobals())

describe('confirmLeave', () => {
  test('test_confirmLeave_nothingUnsaved_passesWithoutAsking', () => {
    editFloor()
    const ask = no()
    expect(confirmLeave(true, ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  test.each([['floor plan', dirtyFloor], ['role rules', dirtyRules]])(
    'test_confirmLeave_unsaved_%s_asksAndObeys',
    (_what, makeDirty) => {
      makeDirty()
      const refuse = no()
      expect(confirmLeave(true, refuse)).toBe(false)
      expect(refuse).toHaveBeenCalledTimes(1)
      expect(confirmLeave(true, yes())).toBe(true)
    },
  )

  test('test_confirmLeave_sandboxWithoutSaving_neverAsks', () => {
    dirtyFloor()
    expect(confirmLeave(false, no())).toBe(true)
  })

  test('test_confirmLeave_noAskGiven_usesTheBrowserDialog', () => {
    dirtyFloor()
    const confirm = no()
    vi.stubGlobal('window', { confirm })
    expect(confirmLeave(true)).toBe(false)
    expect(confirm).toHaveBeenCalledWith('Discard unsaved layout changes?')
  })
})

describe('leaving closes the editors', () => {
  const open = () => [useEditStore.getState().editModeActive, useLogicalEditStore.getState().active]
  const cleanRules = () => useLogicalEditStore.getState().enter(null)

  test.each([
    ['dirtyFloorPlan', dirtyFloor], ['cleanFloorPlan', editFloor], ['dirtyRules', dirtyRules], ['cleanRules', cleanRules],
  ])('test_confirmLeave_passed_%s_nothingIsLeftToComeBack', (_what, start) => {
    start()
    expect(confirmLeave(true, yes())).toBe(true)
    expect(open()).toEqual([false, false])
    const askAgain = no()
    expect(confirmLeave(true, askAgain)).toBe(true)
    expect(askAgain).not.toHaveBeenCalled()
  })

  test('test_confirmLeave_refused_keepsTheEditorOpen', () => {
    dirtyFloor()
    confirmLeave(true, no())
    expect(open()).toEqual([true, false])
  })

  test('test_confirmSiteChange_stayingPossible_keepsTheEditorOpen', () => {
    dirtyFloor()
    confirmSiteChange('AMS1', true, yes())
    expect(open()).toEqual([true, false])
    useEditStore.getState().exitEditMode()
    dirtyRules()
    confirmSiteChange('FRA1', true, yes())
    expect(open()).toEqual([false, true])
  })
})

describe('confirmSiteChange', () => {
  test('test_confirmSiteChange_otherSiteWithDirtyFloorPlan_asks', () => {
    dirtyFloor()
    expect(confirmSiteChange('FRA1', true, no())).toBe(false)
    expect(confirmSiteChange('FRA1', true, yes())).toBe(true)
  })

  test('test_confirmSiteChange_sameSite_keepsEditingWithoutAsking', () => {
    dirtyFloor()
    const ask = no()
    expect(confirmSiteChange('AMS1', true, ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  test('test_confirmSiteChange_roleRules_stayOpenAcrossSitesSoNoQuestion', () => {
    useAppStore.getState().zoomToSite('AMS1')
    dirtyRules()
    const ask = no()
    expect(confirmSiteChange('FRA1', true, ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })
})

describe('guardPopState', () => {
  test('test_popstate_dirtyAndRefused_restoresUrlAndKeepsDraft', () => {
    dirtyFloor()
    const history = { pushState: vi.fn() }
    expect(guardPopState(true, history, no())).toBe(false)
    expect(history.pushState).toHaveBeenCalledWith(null, '', '/site/AMS1')
    expect(useEditStore.getState()).toMatchObject({ editModeActive: true, dirty: true, floor: { width: 77 } })
  })

  test.each([['floor plan', dirtyFloor], ['role rules', dirtyRules]])(
    'test_popstate_agreed_leavesEditor_%s',
    (_what, makeDirty) => {
      makeDirty()
      const history = { pushState: vi.fn() }
      expect(guardPopState(true, history, yes())).toBe(true)
      expect(history.pushState).not.toHaveBeenCalled()
      expect(useEditStore.getState().editModeActive).toBe(false)
      expect(useLogicalEditStore.getState().active).toBe(false)
    },
  )
})
