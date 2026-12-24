import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MutationObserver, QueryClient, type MutateOptions } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SITE_LAYOUT_VERSION, type RackPlacement, type SiteLayout } from '@net3d/shared'
import {
  collapseSitesMenuForEdit,
  ConflictNotice,
  editBarStackStyle,
  floorPlanConflictActions,
  openFloorPlan,
  reconcileEditSitesMenu,
  resolveEditKeyAction,
  saveWorkingLayout,
} from './EditToolbar'
import { EditHelpPanel } from './EditHelpPanel'
import { useAppStore } from '../store/useAppStore'
import { saveLayout, type SaveLayoutVars } from '../hooks/useSiteLayout'
import { useEditStore } from '../store/useEditStore'
import { hasDraft, saveDraft } from '../lib/draftStorage'

const placement = (rackId: string): RackPlacement => ({
  rackId,
  name: rackId,
  location: null,
  x: 0,
  z: 0,
  width: 0.6,
  depth: 1.2,
  height: 2,
})
const MINE: SiteLayout = {
  version: SITE_LAYOUT_VERSION,
  updatedAt: '2026-11-14T09:00:00.000Z',
  racks: [{ rackId: 'A1', x: 0, z: 0, rotationDeg: 0 }],
  rooms: [],
  floor: null,
}
const THEIRS: SiteLayout = { ...MINE, updatedAt: '2026-11-14T09:30:00.000Z', racks: [{ rackId: 'A1', x: 9, z: 9, rotationDeg: 0 }] }
/** The working copy of the edited session below, as the PUT body carries it */
const MY_PAYLOAD: SaveLayoutVars['layout'] = { racks: [{ rackId: 'A1', x: 3, z: 4, rotationDeg: 0 }], rooms: [], floor: null }

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

/** The real save mutation, driven the way useMutation drives it */
function saveMutation(qc: QueryClient) {
  const observer = new MutationObserver<SiteLayout, Error, SaveLayoutVars>(qc, { mutationFn: v => saveLayout(qc, v) })
  observer.subscribe(() => {}) // mutate-level callbacks only fire with a listener, as under useMutation
  return {
    observer,
    mutate: (vars: SaveLayoutVars, opts?: MutateOptions<SiteLayout, Error, SaveLayoutVars>) =>
      void observer.mutate(vars, opts).catch(() => {}),
    reset: () => observer.reset(),
  }
}

/** An AMS1 session based on MINE, with A1 moved and selected, whose save was just refused for THEIRS */
async function conflictedSession(qc: QueryClient) {
  qc.setQueryData(['layout', 'AMS1'], MINE)
  useEditStore.getState().enterEditMode('AMS1', [placement('A1')], [], null, MINE.updatedAt)
  useEditStore.getState().updateRackPosition('A1', 3, 4)
  useEditStore.getState().selectRack('A1')
  vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'conflict', current: THEIRS }, 412)))
  const save = saveMutation(qc)
  save.mutate({ siteName: 'AMS1', layout: useEditStore.getState().buildLayoutPayload(), baseUpdatedAt: MINE.updatedAt })
  await vi.waitFor(() => expect(save.observer.getCurrentResult().isError).toBe(true))
  return save
}

beforeEach(() => {
  useEditStore.getState().exitEditMode()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('openFloorPlan', () => {
  const RACKS = [{ id: 'A1', name: 'A1', uHeight: 42, location: null }]
  const serve = (body: SiteLayout | null, status = 200) =>
    vi.stubGlobal('fetch', vi.fn(async () => (body ? response(body, status) : new Response(null, { status: 204 }))))
  const a1 = () => useEditStore.getState().workingPlacements.find((p) => p.rackId === 'A1')

  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    })
    useAppStore.getState().zoomToSite('AMS1')
  })

  test('test_openFloorPlan_oldCopyCached_startsFromTheServerCopy', async () => {
    const qc = new QueryClient()
    qc.setQueryData(['layout', 'AMS1'], MINE)
    serve(THEIRS)
    expect(await openFloorPlan(qc, 'AMS1', RACKS, true)).toBe(true)
    expect(useEditStore.getState()).toMatchObject({ siteName: 'AMS1', baseUpdatedAt: THEIRS.updatedAt, dirty: false })
    expect(a1()).toMatchObject({ x: 9, z: 9 })
  })

  test('test_openFloorPlan_serverUnreadable_staysClosedUnlessSandbox', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['layout', 'AMS1'], MINE)
    serve(MINE, 500)
    await expect(openFloorPlan(qc, 'AMS1', RACKS, true)).rejects.toThrow('HTTP 500')
    expect(useEditStore.getState().editModeActive).toBe(false)
    expect(await openFloorPlan(qc, 'AMS1', RACKS, false)).toBe(true)
  })

  test('test_openFloorPlan_userMovedOnMeanwhile_opensNothing', async () => {
    serve(THEIRS)
    const pending = openFloorPlan(new QueryClient(), 'AMS1', RACKS, true)
    useAppStore.getState().zoomToSite('FRA1')
    expect(await pending).toBe(false)
    expect(useEditStore.getState().editModeActive).toBe(false)
  })

  test('test_openFloorPlan_outdatedDraft_isRestoredAndStillSendsItsOldVersion', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    useEditStore.getState().enterEditMode('AMS1', [placement('A1')], [], null, MINE.updatedAt)
    useEditStore.getState().updateRackPosition('A1', 3, 4)
    saveDraft('alice')
    useEditStore.getState().exitEditMode()

    serve(MINE, 500)
    await expect(openFloorPlan(qc, 'AMS1', RACKS, true, 'alice')).rejects.toThrow()
    expect(hasDraft('alice', 'AMS1')).toBe(true) // a failed start must not cost the draft

    serve(THEIRS)
    expect(await openFloorPlan(qc, 'AMS1', RACKS, true, 'alice')).toBe(true)
    expect(useEditStore.getState()).toMatchObject({ dirty: true, baseUpdatedAt: MINE.updatedAt })
    expect(a1()).toMatchObject({ x: 3, z: 4 })
    expect(hasDraft('alice', 'AMS1')).toBe(false)

    const fetchMock = vi.fn(async () => response({ error: 'conflict', current: THEIRS }, 412))
    vi.stubGlobal('fetch', fetchMock)
    const save = saveMutation(qc)
    saveWorkingLayout(save, 'AMS1', useEditStore.getState().baseUpdatedAt)
    await vi.waitFor(() => expect(save.observer.getCurrentResult().isError).toBe(true))
    expect(fetchMock).toHaveBeenCalledWith('/api/layouts/AMS1', expect.objectContaining({
      headers: expect.objectContaining({ 'If-Match': `"${MINE.updatedAt}"` }),
    }))
  })
})

describe('saveWorkingLayout', () => {
  test('test_saveWorkingLayout_otherSite_refusesAndSendsNothing', () => {
    useEditStore.getState().enterEditMode('AMS1', [], [], null, null)
    const save = { mutate: vi.fn(), reset: vi.fn() }
    expect(saveWorkingLayout(save, 'FRA1', null)).toBe(false)
    expect(save.mutate).not.toHaveBeenCalled()
    expect(saveWorkingLayout(save, 'AMS1', null)).toBe(true)
    expect(save.mutate).toHaveBeenCalledTimes(1)
  })

  test('test_saveWorkingLayout_answerAfterSwitchingSite_leavesTheNewDraftAlone', () => {
    const save = { mutate: vi.fn(), reset: vi.fn() }
    useEditStore.getState().enterEditMode('AMS1', [], [], null, null)
    saveWorkingLayout(save, 'AMS1', null)
    useEditStore.getState().enterEditMode('FRA1', [placement('F1')], [], null, null)
    useEditStore.getState().updateRackPosition('F1', 3, 4)
    save.mutate.mock.calls[0]![1].onSuccess(THEIRS)
    expect(useEditStore.getState()).toMatchObject({ dirty: true, baseUpdatedAt: null })
  })
})

describe('floorPlanConflictActions', () => {
  test('test_onDiscardMine_conflict_cachesTheirsAndLeavesEditMode', async () => {
    const qc = new QueryClient()
    const save = await conflictedSession(qc)
    floorPlanConflictActions(qc, save, 'AMS1', THEIRS).onDiscardMine()

    expect(qc.getQueryData(['layout', 'AMS1'])).toEqual(THEIRS)
    const s = useEditStore.getState()
    expect(s.editModeActive).toBe(false)
    expect(s.workingPlacements).toEqual([])
    expect(s.baseUpdatedAt).toBeNull()
    expect(s.selectedRackId).toBeNull()
    // The refused save is cleared, so the notice does not come back on the next entry
    expect(save.observer.getCurrentResult().isIdle).toBe(true)
    qc.clear()
  })

  test('test_onDiscardMine_theyDeleted_cachesNoLayout', async () => {
    const qc = new QueryClient()
    const save = await conflictedSession(qc)
    floorPlanConflictActions(qc, save, 'AMS1', null).onDiscardMine()
    expect(qc.getQueryData(['layout', 'AMS1'])).toBeNull()
    expect(useEditStore.getState().editModeActive).toBe(false)
    qc.clear()
  })

  test('test_onOverwrite_conflict_resavesMyWorkingCopyOnTheirVersion', async () => {
    const qc = new QueryClient()
    const save = await conflictedSession(qc)
    const stamped: SiteLayout = { version: SITE_LAYOUT_VERSION, updatedAt: '2026-11-14T10:00:00.000Z', ...MY_PAYLOAD }
    const fetchMock = vi.fn(async () => response(stamped))
    vi.stubGlobal('fetch', fetchMock)

    floorPlanConflictActions(qc, save, 'AMS1', THEIRS).onOverwrite()

    await vi.waitFor(() => expect(useEditStore.getState().baseUpdatedAt).toBe(stamped.updatedAt))
    expect(fetchMock).toHaveBeenCalledWith('/api/layouts/AMS1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': `"${THEIRS.updatedAt}"` },
      body: JSON.stringify(MY_PAYLOAD),
    })
    expect(useEditStore.getState().editModeActive).toBe(true)
    expect(useEditStore.getState().dirty).toBe(false)
    expect(qc.getQueryData(['layout', 'AMS1'])).toEqual(stamped)
    qc.clear()
  })

  test('test_onOverwrite_theyDeleted_resavesExpectingNoLayout', async () => {
    const qc = new QueryClient()
    const save = await conflictedSession(qc)
    const fetchMock = vi.fn(async () => response({ ...MINE, updatedAt: '2026-11-14T10:00:00.000Z' }))
    vi.stubGlobal('fetch', fetchMock)

    floorPlanConflictActions(qc, save, 'AMS1', null).onOverwrite()

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock).toHaveBeenCalledWith('/api/layouts/AMS1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-None-Match': '*' },
      body: JSON.stringify(MY_PAYLOAD),
    })
    qc.clear()
  })
})

test('test_ConflictNotice_inNormalFlow_neverPositionedOnItsOwn', () => {
  // On its own (absolute, above the bar) a toolbar that wrapped to two lines covered it;
  // it is positioned only by the bar stack it sits in
  const html = renderToStaticMarkup(
    createElement(ConflictNotice, { what: 'floor plan', current: THEIRS, onDiscardMine: () => {}, onOverwrite: () => {} }),
  )
  expect(html).toContain('Someone else saved this floor plan')
  expect(html).not.toContain('position:')
})

test('test_editBarStackStyle_offsetsBySitesMenuWithoutTransformOverflow', () => {
  const s = editBarStackStyle(236)
  expect(s.left).toBe(236)
  expect(s.right).toBe(16)
  expect(s.pointerEvents).toBe('none')
})

test('test_EditHelpPanel_clearsSitesMenuAndBackButton', () => {
  const html = renderToStaticMarkup(createElement(EditHelpPanel, { onClose: () => {}, leftOffset: 236, authHudOffset: 40 }))
  expect(html).toContain('left:236px')
  expect(html).toContain('top:152px')
})

test('test_setSitesMenuOpen_transientFalse_doesNotPersistToStorage', () => {
  const store: Record<string, string> = { 'net3d-sites-menu-open': 'true' }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in store ? store[k]! : null),
    setItem: (k: string, v: string) => {
      store[k] = v
    },
  })
  useAppStore.getState().setSitesMenuOpen(false, false)
  expect(useAppStore.getState().sitesMenuOpen).toBe(false)
  expect(store['net3d-sites-menu-open']).toBe('true')
  useAppStore.getState().setSitesMenuOpen(true, false)
  expect(useAppStore.getState().sitesMenuOpen).toBe(true)
})

test('test_resolveEditKeyAction_escapePrioritizesAddRoomModeOverHelp', () => {
  expect(
    resolveEditKeyAction({ key: 'Escape', inInput: false, defaultPrevented: false, addRoomMode: true, showHelp: true }),
  ).toBe('cancel-add-room')
  expect(
    resolveEditKeyAction({ key: 'Escape', inInput: false, defaultPrevented: false, addRoomMode: false, showHelp: true }),
  ).toBe('close-help')
  expect(
    resolveEditKeyAction({ key: 'Escape', inInput: false, defaultPrevented: true, addRoomMode: false, showHelp: true }),
  ).toBe('none')
  expect(
    resolveEditKeyAction({ key: 'Escape', inInput: true, defaultPrevented: false, addRoomMode: true, showHelp: true }),
  ).toBe('none')
  expect(
    resolveEditKeyAction({ key: 'r', inInput: false, defaultPrevented: false, addRoomMode: false, showHelp: false }),
  ).toBe('rotate')
  expect(
    resolveEditKeyAction({ key: 'R', inInput: false, defaultPrevented: false, addRoomMode: false, showHelp: false }),
  ).toBe('rotate')
})

test('test_editToolbar_transientSitesMenuCollapseManualReopenAndRestore', () => {
  const restore = vi.fn()
  // Entering edit mode with menu open collapses transiently without persisting
  useAppStore.getState().setSitesMenuOpen(true, false)
  let autoCollapsed = collapseSitesMenuForEdit(useAppStore.getState())
  expect(autoCollapsed).toBe(true)
  expect(useAppStore.getState().sitesMenuOpen).toBe(false)

  // Staying in edit mode with menu closed preserves the autoCollapsed flag
  autoCollapsed = reconcileEditSitesMenu({ autoCollapsed, editModeActive: true, sitesMenuOpen: false, restore })
  expect(autoCollapsed).toBe(true)
  expect(restore).not.toHaveBeenCalled()

  // Exiting edit mode restores the menu once
  autoCollapsed = reconcileEditSitesMenu({ autoCollapsed, editModeActive: false, sitesMenuOpen: false, restore })
  expect(autoCollapsed).toBe(false)
  expect(restore).toHaveBeenCalledTimes(1)

  // If user manually re-opens SitesMenu mid-edit, exiting edit mode does not override their choice
  restore.mockClear()
  useAppStore.getState().setSitesMenuOpen(true, false)
  autoCollapsed = collapseSitesMenuForEdit(useAppStore.getState())
  autoCollapsed = reconcileEditSitesMenu({ autoCollapsed, editModeActive: true, sitesMenuOpen: true, restore })
  expect(autoCollapsed).toBe(false)
  autoCollapsed = reconcileEditSitesMenu({ autoCollapsed, editModeActive: false, sitesMenuOpen: false, restore })
  expect(restore).not.toHaveBeenCalled()

  // Entering edit mode when menu is already closed never schedules a restore
  useAppStore.getState().setSitesMenuOpen(false, false)
  expect(collapseSitesMenuForEdit(useAppStore.getState())).toBe(false)
})
