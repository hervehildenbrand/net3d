import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MutationObserver, QueryClient, QueryClientProvider, type MutateOptions } from '@tanstack/react-query'
import {
  DEFAULT_ROWS,
  LOGICAL_RULES_VERSION,
  MAX_LOGICAL_ROWS,
  type LogicalRules,
  type LogicalRulesInput,
} from '@net3d/shared'
import { fabricFixture } from '../lib/siteDiagramFixture'
import {
  LogicalEditBar,
  LogicalRulesPanel,
  LogicalEditToolbar,
  LOGICAL_RULES_PANEL_WIDTH,
  logicalConflictActions,
  type LogicalEditBarProps,
} from './LogicalEditToolbar'
import {
  LOGICAL_RULES_KEY,
  resetMutationOptions,
  saveMutationOptions,
  type ResetRulesVars,
  type SaveRulesVars,
} from '../hooks/useLogicalRules'
import { useLogicalEditStore } from '../store/useLogicalEditStore'
import { defaultRules, sameRules } from '../lib/logicalEdit'

// -----------------------------------------------------------------------------
// LogicalEditBar props helper
// -----------------------------------------------------------------------------

function barProps(overrides: Partial<LogicalEditBarProps> = {}): LogicalEditBarProps {
  return {
    canSave: true,
    dirty: false,
    busy: false,
    canReset: true,
    message: null,
    conflict: null,
    helpOpen: false,
    onSave: vi.fn(),
    onRevert: vi.fn(),
    onReset: vi.fn(),
    onHelp: vi.fn(),
    onDone: vi.fn(),
    onDiscardMine: vi.fn(),
    onOverwrite: vi.fn(),
    ...overrides,
  }
}

// -----------------------------------------------------------------------------
// LogicalRulesPanel props helper
// -----------------------------------------------------------------------------

function defaultRulesInput(): LogicalRulesInput {
  return { rows: DEFAULT_ROWS.map(r => ({ ...r })), roles: {} }
}

function panelProps(overrides: Partial<ComponentProps<typeof LogicalRulesPanel>> = {}): ComponentProps<typeof LogicalRulesPanel> {
  const { racks, graph } = fabricFixture()
  return {
    rules: defaultRulesInput(),
    racks,
    graph,
    ...overrides,
  }
}

// -----------------------------------------------------------------------------
// LogicalEditBar tests
// -----------------------------------------------------------------------------

test('test_LogicalEditBar_canSave_titleAndSaveForAllSites', () => {
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ canSave: true })))
  expect(html).toContain('edit · logical layout · all sites')
  expect(html).toContain('save for all sites')
})

test('test_LogicalEditBar_sandbox_badgeAndNoSaveButton', () => {
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ canSave: false })))
  expect(html).toContain('sandbox')
  expect(html).toContain('not saved')
  expect(html).not.toContain('save for all sites')
})

test('test_LogicalEditBar_cleanOrBusy_saveDisabled', () => {
  // Clean (not dirty)
  const cleanHtml = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ canSave: true, dirty: false })))
  expect(cleanHtml).toMatch(/<button[^>]*disabled[^>]*>save for all sites<\/button>/)

  // Busy
  const busyHtml = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ canSave: true, dirty: true, busy: true })))
  expect(busyHtml).toMatch(/<button[^>]*disabled[^>]*>save for all sites<\/button>/)
})

test('test_LogicalEditBar_cleanOrBusy_revertAndDoneDisabled', () => {
  // Nothing to revert when clean
  const cleanHtml = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ dirty: false })))
  expect(cleanHtml).toMatch(/<button[^>]*disabled[^>]*>revert<\/button>/)
  expect(cleanHtml).not.toMatch(/<button[^>]*disabled[^>]*>done<\/button>/)

  // While a save or reset is in flight neither revert nor done may run
  const busyHtml = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ dirty: true, busy: true })))
  expect(busyHtml).toMatch(/<button[^>]*disabled[^>]*>revert<\/button>/)
  expect(busyHtml).toMatch(/<button[^>]*disabled[^>]*>done<\/button>/)
})

test('test_LogicalEditBar_okMessage_statusRoleWithText', () => {
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ message: { kind: 'ok', text: 'saved for all sites' } })))
  expect(html).toMatch(/<span[^>]*role="status"[^>]*>saved for all sites<\/span>/)
})

test('test_LogicalEditBar_cannotReset_resetDisabled', () => {
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ canReset: false })))
  expect(html).toMatch(/<button[^>]*disabled[^>]*>reset to default<\/button>/)
})

test('test_LogicalEditBar_errorMessage_alertRoleWithText', () => {
  const html = renderToStaticMarkup(
    createElement(LogicalEditBar, barProps({ message: { kind: 'error', text: 'save failed: HTTP 403' } }))
  )
  expect(html).toMatch(/<span[^>]*role="alert"[^>]*>save failed: HTTP 403<\/span>/)
})

test('test_LogicalEditBar_conflict_bothButtonsAndTheirSaveTime', () => {
  const updatedAt = '2026-11-14T09:05:00.000Z'
  const current: LogicalRules = { version: LOGICAL_RULES_VERSION, updatedAt, rows: DEFAULT_ROWS.map(r => ({ ...r })), roles: {} }
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ dirty: true, conflict: { current } })))
  const hhmm = new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  expect(html).toMatch(
    new RegExp(`<span[^>]*role="alert"[^>]*>Someone else saved this rule set at ${hhmm} since you started editing.</span>`),
  )
  expect(html).toContain('>Discard mine, show theirs</button>')
  expect(html).toContain('>Overwrite with mine</button>')
})

test('test_LogicalEditBar_conflictDeleted_saysTheyDeletedIt', () => {
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ conflict: { current: null } })))
  expect(html).toContain('Someone else deleted this rule set since you started editing.')
  expect(html).toContain('>Overwrite with mine</button>')
})

test('test_LogicalEditBar_noConflict_noConflictButtons', () => {
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps()))
  expect(html).not.toContain('Discard mine')
  expect(html).not.toContain('Overwrite with mine')
})

test('test_LogicalEditBar_conflict_noticeStackedInFlowAboveTheBar', () => {
  // ONE positioned container; the notice and the bar sit in normal flow in it, notice first,
  // so the bar can never cover the notice however either of them wraps
  const html = renderToStaticMarkup(createElement(LogicalEditBar, barProps({ conflict: { current: null } })))
  expect(html.match(/position:absolute/g)).toHaveLength(1)
  expect(html).toMatch(/^<div style="position:absolute;[^"]*z-index:20;[^"]*flex-direction:column/)
  expect(html.indexOf('Someone else deleted')).toBeLessThan(html.indexOf('edit · logical layout'))
})

// -----------------------------------------------------------------------------
// logicalConflictActions (the conflict buttons' handlers)
// -----------------------------------------------------------------------------

describe('logicalConflictActions', () => {
  const MINE: LogicalRules = {
    version: LOGICAL_RULES_VERSION,
    updatedAt: '2026-11-14T09:00:00.000Z',
    rows: DEFAULT_ROWS.map(r => ({ ...r })),
    roles: {},
  }
  const THEIRS: LogicalRules = { ...MINE, updatedAt: '2026-11-14T09:30:00.000Z', roles: { router: 'spine' } }
  /** The edited session's working copy, as the PUT body carries it */
  const MY_RULES = { rows: DEFAULT_ROWS.map(r => ({ ...r })), roles: { switch_spine: 'core' } }

  function response(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status })
  }

  /** A real mutation, driven the way useMutation drives it */
  function drive<TData, TVars>(observer: MutationObserver<TData, Error, TVars>) {
    observer.subscribe(() => {}) // mutate-level callbacks only fire with a listener, as under useMutation
    return {
      observer,
      mutate: (vars: TVars, opts?: MutateOptions<TData, Error, TVars>) => void observer.mutate(vars, opts).catch(() => {}),
      reset: () => observer.reset(),
    }
  }

  /** A session based on MINE with one rule changed (dirty), and the real save and reset mutations */
  function editedSession(qc: QueryClient) {
    qc.setQueryData(LOGICAL_RULES_KEY, MINE)
    useLogicalEditStore.getState().enter(MINE)
    useLogicalEditStore.getState().setRolePlacement('switch_spine', 'core')
    return {
      save: drive(new MutationObserver<LogicalRules, Error, SaveRulesVars>(qc, saveMutationOptions(qc))),
      reset: drive(new MutationObserver<void, Error, ResetRulesVars>(qc, resetMutationOptions(qc))),
    }
  }

  beforeEach(() => {
    useLogicalEditStore.getState().exit()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('test_onDiscardMine_saveConflict_cachesTheirsAndFollowsThemClean', async () => {
    const qc = new QueryClient()
    const { save, reset } = editedSession(qc)
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'conflict', current: THEIRS }, 412)))
    save.mutate({ input: useLogicalEditStore.getState().rules, base: MINE.updatedAt })
    await vi.waitFor(() => expect(save.observer.getCurrentResult().isError).toBe(true))

    logicalConflictActions(qc, save, reset, THEIRS, 'save').onDiscardMine()

    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(THEIRS)
    const s = useLogicalEditStore.getState()
    expect(s.active).toBe(true)
    expect(s.dirty).toBe(false)
    expect(sameRules(s.rules, THEIRS)).toBe(true)
    expect(s.baseUpdatedAt).toBe(THEIRS.updatedAt)
    // The refused save is cleared, so the notice goes away
    expect(save.observer.getCurrentResult().isIdle).toBe(true)
    qc.clear()
  })

  test('test_onDiscardMine_theyDeleted_builtinRowsNothingSaved', () => {
    const qc = new QueryClient()
    const { save, reset } = editedSession(qc)
    logicalConflictActions(qc, save, reset, null, 'reset').onDiscardMine()

    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toBeNull()
    const s = useLogicalEditStore.getState()
    expect(s.active).toBe(true)
    expect(s.dirty).toBe(false)
    expect(sameRules(s.rules, defaultRules())).toBe(true)
    expect(s.baseUpdatedAt).toBeNull()
    qc.clear()
  })

  test('test_onOverwrite_saveConflict_resavesMineOnTheirVersion', async () => {
    const qc = new QueryClient()
    const { save, reset } = editedSession(qc)
    const stamped: LogicalRules = { version: LOGICAL_RULES_VERSION, updatedAt: '2026-11-14T10:00:00.000Z', ...MY_RULES }
    const fetchMock = vi.fn(async () => response(stamped))
    vi.stubGlobal('fetch', fetchMock)

    logicalConflictActions(qc, save, reset, THEIRS, 'save').onOverwrite()

    await vi.waitFor(() => expect(useLogicalEditStore.getState().baseUpdatedAt).toBe(stamped.updatedAt))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': `"${THEIRS.updatedAt}"` },
      body: JSON.stringify(MY_RULES),
    })
    expect(useLogicalEditStore.getState().dirty).toBe(false)
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(stamped)
    qc.clear()
  })

  test('test_onOverwrite_resetConflict_deletesOnTheirVersion', async () => {
    const qc = new QueryClient()
    const { save, reset } = editedSession(qc)
    const fetchMock = vi.fn(async () => response({ deleted: true }))
    vi.stubGlobal('fetch', fetchMock)

    logicalConflictActions(qc, save, reset, THEIRS, 'reset').onOverwrite()

    await vi.waitFor(() => expect(qc.getQueryData(LOGICAL_RULES_KEY)).toBeNull())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', {
      method: 'DELETE',
      headers: { 'If-Match': `"${THEIRS.updatedAt}"` },
    })
    const s = useLogicalEditStore.getState()
    expect(sameRules(s.rules, defaultRules())).toBe(true)
    expect(s.dirty).toBe(false)
    expect(s.baseUpdatedAt).toBeNull()
    qc.clear()
  })

  test('test_onOverwrite_resetConflictTheyDeleted_deletesExpectingNothing', async () => {
    const qc = new QueryClient()
    const { save, reset } = editedSession(qc)
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    logicalConflictActions(qc, save, reset, null, 'reset').onOverwrite()

    await vi.waitFor(() => expect(qc.getQueryData(LOGICAL_RULES_KEY)).toBeNull())
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', { method: 'DELETE', headers: { 'If-None-Match': '*' } })
    qc.clear()
  })
})

// -----------------------------------------------------------------------------
// LogicalRulesPanel tests
// -----------------------------------------------------------------------------

test('test_LogicalRulesPanel_builtinRows_noRemoveButtonCustomRowHasOne', () => {
  const rulesWithCustom: LogicalRulesInput = {
    rows: [...DEFAULT_ROWS.map(r => ({ ...r })), { id: 'row-1', label: 'my row' }],
    roles: {},
  }
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps({ rules: rulesWithCustom })))

  // Built-in rows (core, spines) should NOT have a remove button
  // Custom row (my row) should have a remove button
  // Look for aria-label patterns
  expect(html).not.toContain('aria-label="Remove row core"')
  expect(html).not.toContain('aria-label="Remove row spines"')
  expect(html).toContain('aria-label="Remove row my row"')
})

test('test_LogicalRulesPanel_customRow_boundedNameLabelledMovesAndOptionByLabel', () => {
  const rulesWithCustom: LogicalRulesInput = {
    rows: [...DEFAULT_ROWS.map(r => ({ ...r })), { id: 'row-1', label: 'my row' }],
    roles: {},
  }
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps({ rules: rulesWithCustom })))

  expect(html).toMatch(/<input[^>]*maxLength="24"[^>]*value="my row"|<input[^>]*value="my row"[^>]*maxLength="24"/i)
  expect(html).toContain('aria-label="Move row my row up"')
  expect(html).toContain('aria-label="Move row my row down"')
  // A select offers a row by its current NAME; the id is only the value
  expect(html).toContain('<option value="row-1">my row</option>')
})

test('test_LogicalRulesPanel_fabric_networkRolesFirstOthersFolded', () => {
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps()))

  // Roles the built-in table places come first; the rest sit in a closed fold,
  // so servers, PDUs and the like do not bury the network roles
  const fold = html.indexOf('<details')
  expect(fold).toBeGreaterThan(-1)
  expect(html).not.toMatch(/<details[^>]*\sopen/)
  expect(html).toContain('Other device roles (1)')
  expect(html.indexOf('>switch_border_leaf<')).toBeLessThan(fold)
  expect(html.indexOf('>firewall_dmz<')).toBeLessThan(fold)
  expect(html.indexOf('>console_server<')).toBeGreaterThan(fold)
})

test('test_LogicalRulesPanel_otherRoleWithRule_listedWithTheNetworkRoles', () => {
  const rules: LogicalRulesInput = { ...defaultRulesInput(), roles: { console_server: 'rack' } }
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps({ rules })))

  // A role with its own rule is no longer "other": the fabric has no fold left
  expect(html).not.toContain('<details')
  expect(html).toContain('>console_server<')
})

test('test_LogicalRulesPanel_roleWithoutTableRule_defaultNamesBothOutcomes', () => {
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps()))
  expect(html).toContain('default · device count · core if IGP')
})

test('test_LogicalRulesPanel_roleSelect_carriesAFocusKey', () => {
  // Giving a folded role a rule moves its row to the main list; the key lets
  // the keyboard focus follow it
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps()))
  expect(html).toMatch(/<select[^>]*data-focus="role:switch_spine"/)
  expect(html).toMatch(/<select[^>]*data-focus="role:console_server"/)
})

test('test_LogicalRulesPanel_fabric_listsRolesWithCounts', () => {
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps()))

  // Fabric fixture: 2 switch_spine, 6 switch_border_leaf
  expect(html).toContain('switch_spine')
  expect(html).toContain('switch_border_leaf')
  // Assert exact counts next to each role
  expect(html).toMatch(/switch_spine<\/span><span[^>]*>×2</)
  expect(html).toMatch(/switch_border_leaf<\/span><span[^>]*>×6</)
})

test('test_LogicalRulesPanel_noOverride_defaultOptionSelectedWithBuiltinLabel', () => {
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps()))

  // The default option should be selected and show "default · <builtin label>"
  // For switch_spine, builtin is 'spines' row; assert the selected state
  expect(html).toMatch(/<option value="" selected="">default · spines<\/option>/)
  // For switch_border_leaf, builtin is 'core' row
  expect(html).toMatch(/<option value="" selected="">default · core<\/option>/)
})

test('test_LogicalRulesPanel_override_savedOptionSelected', () => {
  // Override switch_spine to 'core' row
  const rulesWithOverride: LogicalRulesInput = {
    rows: DEFAULT_ROWS.map(r => ({ ...r })),
    roles: { switch_spine: 'core' },
  }
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps({ rules: rulesWithOverride })))

  // The 'core' option should be selected for switch_spine
  expect(html).toMatch(/aria-label="Placement of switch_spine"[^>]*><option value="">default · spines<\/option><option value="core" selected="">core<\/option>/)
})

test('test_LogicalRulesPanel_ruleForRoleNotAtSite_markedNotAtThisSite', () => {
  const rulesWithAbsentRole: LogicalRulesInput = {
    rows: DEFAULT_ROWS.map(r => ({ ...r })),
    roles: { 'nonexistent_role': 'core' },
  }
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps({ rules: rulesWithAbsentRole })))

  expect(html).toContain('nonexistent_role')
  expect(html).toContain('not at this site')
})

test('test_LogicalRulesPanel_select_offersEveryRowRackAndCount', () => {
  const rulesWithCustom: LogicalRulesInput = {
    rows: [...DEFAULT_ROWS.map(r => ({ ...r })), { id: 'row-1', label: 'custom row' }],
    roles: {},
  }
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps({ rules: rulesWithCustom })))

  // Every select should offer: default option, each row, rack tile, device count
  expect(html).toContain('value="core"')
  expect(html).toContain('value="spine"')
  expect(html).toContain('value="row-1"')
  expect(html).toContain('value="rack"')
  expect(html).toContain('value="count"')
  expect(html).toContain('<option value="rack">rack tile</option>')
  expect(html).toContain('below the rows: rack tiles, each with a device count')
  expect(html).not.toContain('rack column')
  expect(html).toContain('device count')
})

test('test_LogicalRulesPanel_at12Rows_addRowDisabled', () => {
  // Create 12 rows (max)
  const rows = [...DEFAULT_ROWS.map(r => ({ ...r }))]
  for (let i = 1; rows.length < MAX_LOGICAL_ROWS; i++) {
    rows.push({ id: `row-${i}`, label: `row ${i}` })
  }
  const rules: LogicalRulesInput = { rows, roles: {} }
  const html = renderToStaticMarkup(createElement(LogicalRulesPanel, panelProps({ rules })))

  // Add row button should be disabled
  expect(html).toMatch(/<button[^>]*disabled[^>]*>add row<\/button>/)
})

// -----------------------------------------------------------------------------
// LogicalEditToolbar wrapper tests (smoke tests with seeded QueryClient)
// -----------------------------------------------------------------------------

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  })
}

test('test_LogicalEditToolbar_cannotEdit_rendersNothing', () => {
  const qc = createTestQueryClient()
  // Seed the capability cache to say we cannot edit
  qc.setQueryData(['layoutCapability'], { canEdit: false, canSave: false })
  qc.setQueryData(LOGICAL_RULES_KEY, null)

  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(LogicalEditToolbar, { racks: [], graph: null })
    )
  )
  expect(html).toBe('')
})

test('test_LogicalEditToolbar_inactive_editLayoutButton', () => {
  const qc = createTestQueryClient()
  // Seed the capability cache to say we can edit
  qc.setQueryData(['layoutCapability'], { canEdit: true, canSave: true })
  qc.setQueryData(LOGICAL_RULES_KEY, null)

  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(LogicalEditToolbar, { racks: [], graph: null })
    )
  )
  expect(html).toContain('Edit layout')
})

// -----------------------------------------------------------------------------
// Panel width constant export
// -----------------------------------------------------------------------------

test('test_LOGICAL_RULES_PANEL_WIDTH_is280', () => {
  expect(LOGICAL_RULES_PANEL_WIDTH).toBe(280)
})
