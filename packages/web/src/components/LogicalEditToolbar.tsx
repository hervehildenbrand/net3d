/**
 * Logical layout editor toolbar and rules panel.
 * LogicalEditBar and LogicalRulesPanel are props-only (testable with renderToStaticMarkup).
 * LogicalEditToolbar is the thin connected wrapper.
 */
import { useState, useEffect, useRef, type CSSProperties } from 'react'
import { useQueryClient, type QueryClient, type UseMutationResult } from '@tanstack/react-query'
import {
  MAX_LOGICAL_ROWS,
  MAX_ROW_LABEL,
  type LogicalGraph,
  type LogicalRules,
  type LogicalRulesInput,
} from '@net3d/shared'
import { bar, barRow, barStack, btn, activeBtn, ConflictNotice } from './EditToolbar'
import { handleHelpEscapeKey } from './HelpPanel'
import { LayoutConflictError } from '../lib/layoutConflict'
import { useLayoutCapability } from '../hooks/useSiteLayout'
import {
  useLogicalRules,
  fetchFreshLogicalRules,
  useSaveLogicalRules,
  useResetLogicalRules,
  LOGICAL_RULES_KEY,
  type ResetRulesVars,
  type SaveRulesVars,
} from '../hooks/useLogicalRules'
import { useLogicalEditStore } from '../store/useLogicalEditStore'
import {
  defaultRules,
  isBuiltinRow,
  sameRules,
  cleanLabel,
  placementLabel,
  builtinPlacement,
  siteRoleCounts,
  roleRows,
  nextRowId,
  type RoleRow,
  shouldReseed,
} from '../lib/logicalEdit'
import { useAppStore } from '../store/useAppStore'
import type { RackInput } from '../lib/siteDiagramLayout'

import { LOGICAL_RULES_PANEL_WIDTH } from '../lib/logicalLayoutConstants'
export { LOGICAL_RULES_PANEL_WIDTH } from '../lib/logicalLayoutConstants'

// -----------------------------------------------------------------------------
// Styles
// -----------------------------------------------------------------------------

const panelStyle: CSSProperties = {
  position: 'absolute',
  top: 16,
  right: 16,
  width: LOGICAL_RULES_PANEL_WIDTH,
  maxHeight: 'calc(100vh - 110px)',
  overflowY: 'auto',
  zIndex: 20,
  background: 'rgba(255,255,255,0.96)',
  border: '1px solid #cbd5e1',
  borderRadius: 8,
  padding: 12,
  boxShadow: '0 2px 10px rgba(0,0,0,0.12)',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
  color: '#1e293b',
}

const helpStyle: CSSProperties = {
  position: 'absolute',
  top: 64,
  left: '50%',
  transform: 'translateX(-50%)',
  width: 380,
  zIndex: 20,
  background: 'rgba(255,255,255,0.96)',
  border: '1px solid #cbd5e1',
  borderRadius: 8,
  padding: 16,
  boxShadow: '0 2px 10px rgba(0,0,0,0.12)',
  fontFamily: 'ui-sans-serif, system-ui, sans-serif',
  fontSize: 13,
  color: '#1e293b',
}

const rowItem: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  marginBottom: 4,
}

const rowInput: CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '3px 6px',
  border: '1px solid #cbd5e1',
  borderRadius: 4,
  fontFamily: 'inherit',
  fontSize: 'inherit',
}

const smallBtn: CSSProperties = {
  background: '#ffffff',
  border: '1px solid #cbd5e1',
  borderRadius: 4,
  padding: '2px 6px',
  cursor: 'pointer',
  fontSize: 11,
}

const roleItem: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  marginBottom: 4,
  flexWrap: 'wrap',
}

const roleSelect: CSSProperties = {
  padding: '2px 4px',
  border: '1px solid #cbd5e1',
  borderRadius: 4,
  fontFamily: 'inherit',
  fontSize: 'inherit',
  // Full width, so every role reads the same: name and count, then its select
  width: '100%',
}

const mutedText: CSSProperties = { color: '#64748b', fontStyle: 'italic' }
const accentText: CSSProperties = { color: '#0891b2', fontWeight: 'bold' }

// -----------------------------------------------------------------------------
// LogicalEditBar (props-only)
// -----------------------------------------------------------------------------

export interface LogicalEditBarProps {
  canSave: boolean
  dirty: boolean
  busy: boolean
  canReset: boolean
  message: { kind: 'error' | 'ok'; text: string } | null
  /** A save or reset was refused (412): what the server holds now, null = deleted. */
  conflict: { current: LogicalRules | null } | null
  helpOpen: boolean
  onSave(): void
  onRevert(): void
  onReset(): void
  onHelp(): void
  onDone(): void
  onDiscardMine(): void
  onOverwrite(): void
}

export function LogicalEditBar({
  canSave,
  dirty,
  busy,
  canReset,
  message,
  conflict,
  helpOpen,
  onSave,
  onRevert,
  onReset,
  onHelp,
  onDone,
  onDiscardMine,
  onOverwrite,
}: LogicalEditBarProps) {
  return (
    <div style={barStack}>
      {conflict && (
        <ConflictNotice
          what="rule set"
          current={conflict.current}
          onDiscardMine={onDiscardMine}
          onOverwrite={onOverwrite}
        />
      )}
      <div style={barRow}>
        <strong style={{ whiteSpace: 'nowrap' }}>edit · logical layout · all sites</strong>

        {!canSave && (
          <span
            style={{ color: '#0891b2', fontStyle: 'italic', whiteSpace: 'nowrap' }}
            title="Try it out — your changes are local and won't be saved"
          >
            sandbox · not saved
          </span>
        )}

        {canSave && (
          <button
            style={{ ...btn, opacity: !dirty || busy ? 0.5 : 1 }}
            onClick={onSave}
            disabled={!dirty || busy}
          >
            save for all sites
          </button>
        )}

        <button
          style={{ ...btn, opacity: dirty && !busy ? 1 : 0.5 }}
          onClick={onRevert}
          disabled={!dirty || busy}
        >
          revert
        </button>

        <button
          style={{ ...btn, opacity: canReset && !busy ? 1 : 0.5 }}
          onClick={onReset}
          disabled={!canReset || busy}
        >
          reset to default
        </button>

        <button style={helpOpen ? activeBtn : btn} onClick={onHelp} title="Editor help">
          ?
        </button>

        <button style={btn} onClick={onDone} disabled={busy}>
          done
        </button>

        {message && (
          <span
            role={message.kind === 'error' ? 'alert' : 'status'}
            style={{
              color: message.kind === 'error' ? '#b91c1c' : '#16a34a',
              maxWidth: 340,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={message.text}
          >
            {message.text}
          </span>
        )}
      </div>
    </div>
  )
}

// -----------------------------------------------------------------------------
// LogicalRulesPanel (props-only for data; handlers call store actions)
// -----------------------------------------------------------------------------

export function LogicalRulesPanel({
  rules,
  racks,
  graph,
}: {
  rules: LogicalRulesInput
  racks: RackInput[] | undefined
  graph: LogicalGraph | null
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const focusNext = useRef<string | null>(null)

  // Entering the editor unmounts the button that had the focus: land in the panel
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [])

  // Get store actions (stable references)
  const getActions = () => useLogicalEditStore.getState()

  // Computed role rows
  const counts = siteRoleCounts(racks ?? [], graph)
  const roles = roleRows(counts, rules)
  // Roles the built-in table places, or that have a rule, come first. The rest
  // (servers, PDUs, ...) are counted by default and would bury them: fold them.
  const isOther = (r: RoleRow) => r.value === '' && builtinPlacement(r.role) === null
  const mainRoles = roles.filter(r => !isOther(r))
  const otherRoles = roles.filter(isOther)

  // Focus management after actions
  useEffect(() => {
    if (focusNext.current && panelRef.current) {
      const el = panelRef.current.querySelector(`[data-focus="${focusNext.current}"]`) as HTMLElement
      if (el) el.focus()
      focusNext.current = null
    }
  })

  const handleRenameBlur = (e: React.FocusEvent<HTMLInputElement>, id: string, originalLabel: string) => {
    const clean = cleanLabel(e.target.value)
    if (clean && clean !== originalLabel) {
      getActions().renameRow(id, e.target.value)
    }
    // Always sync the input to the cleaned or restored value
    e.target.value = clean ?? originalLabel
  }

  const handleMoveRow = (id: string, delta: -1 | 1) => {
    const before = getActions().rules
    getActions().moveRow(id, delta)
    // Arm focus only when the move applied; otherwise the ref stays armed
    // and the next unrelated re-render steals focus to the arrow button
    if (getActions().rules !== before) {
      focusNext.current = `${id}:${delta === -1 ? 'up' : 'down'}`
    }
  }

  const handleRemoveRow = (id: string, label: string) => {
    const rulesPointingAtRow = Object.values(rules.roles).filter(to => to === id).length
    if (rulesPointingAtRow > 0) {
      if (!window.confirm(`Remove row "${label}"? ${rulesPointingAtRow} role rule(s) pointing at it go back to their default placement.`)) {
        return
      }
    }
    getActions().removeRow(id)
    // The remove button goes away with its row: park the focus on the panel
    panelRef.current?.focus()
  }

  const handleAddRow = () => {
    // Compute the id the store will assign BEFORE calling addRow
    const newId = nextRowId(rules.rows)
    getActions().addRow()
    focusNext.current = `${newId}:label`
  }

  const handleSetPlacement = (role: string, value: string) => {
    const before = getActions().rules
    getActions().setRolePlacement(role, value || null)
    // The role's row may move between the main list and the fold: keep the
    // keyboard focus on its select (armed only when something changed)
    if (getActions().rules !== before) focusNext.current = `role:${role}`
  }

  const canAddRow = rules.rows.length < MAX_LOGICAL_ROWS

  return (
    <div ref={panelRef} style={panelStyle} role="region" aria-label="Logical layout rules" tabIndex={-1}>
      <div style={{ marginBottom: 12 }}>
        <strong>Rows · top to bottom</strong>
        <div style={{ ...mutedText, fontSize: 11, marginTop: 4 }}>peers (other sites): always on top</div>
      </div>

      {rules.rows.map((row, i) => {
        const builtin = isBuiltinRow(row.id)
        const canMoveUp = i > 0
        const canMoveDown = i < rules.rows.length - 1

        return (
          <div key={row.id} style={rowItem}>
            <input
              key={row.label}
              defaultValue={row.label}
              maxLength={MAX_ROW_LABEL}
              aria-label={`Name of row ${row.label}`}
              data-focus={`${row.id}:label`}
              style={rowInput}
              onFocus={e => e.target.select()}
              onBlur={e => handleRenameBlur(e, row.id, row.label)}
              onKeyDown={e => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') {
                  e.currentTarget.value = row.label
                  e.currentTarget.blur()
                }
              }}
            />
            <button
              style={{ ...smallBtn, opacity: canMoveUp ? 1 : 0.4 }}
              onClick={() => handleMoveRow(row.id, -1)}
              aria-disabled={!canMoveUp}
              aria-label={`Move row ${row.label} up`}
              data-focus={`${row.id}:up`}
            >
              ↑
            </button>
            <button
              style={{ ...smallBtn, opacity: canMoveDown ? 1 : 0.4 }}
              onClick={() => handleMoveRow(row.id, 1)}
              aria-disabled={!canMoveDown}
              aria-label={`Move row ${row.label} down`}
              data-focus={`${row.id}:down`}
            >
              ↓
            </button>
            {builtin ? (
              <span
                style={{ width: 20, display: 'inline-block', textAlign: 'center' }}
                title="Built-in row: rename and move it; it cannot be removed"
              />
            ) : (
              <button
                style={smallBtn}
                onClick={() => handleRemoveRow(row.id, row.label)}
                aria-label={`Remove row ${row.label}`}
              >
                ×
              </button>
            )}
          </div>
        )
      })}

      <div style={{ ...mutedText, fontSize: 11, marginTop: 4, marginBottom: 8 }}>
        below the rows: rack tiles, each with a device count
      </div>

      <button style={smallBtn} onClick={handleAddRow} disabled={!canAddRow}>
        add row
      </button>

      <div style={{ marginTop: 16, marginBottom: 12 }}>
        <strong>Roles · every site</strong>
        <div style={{ ...mutedText, fontSize: 11, marginTop: 4 }}>
          A rule moves every device with that role, at every site.
        </div>
      </div>

      {mainRoles.map(renderRole)}
      {otherRoles.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary style={{ ...mutedText, cursor: 'pointer', marginBottom: 6 }}>
            Other device roles ({otherRoles.length}) · counted by default
          </summary>
          {otherRoles.map(renderRole)}
        </details>
      )}
    </div>
  )

  function renderRole(r: RoleRow) {
        const atSite = r.count > 0
        const hasOverride = r.value !== ''
        const builtinLabel = placementLabel(builtinPlacement(r.role), rules.rows)

        return (
          <div key={r.role} style={roleItem}>
            <span style={hasOverride ? accentText : undefined}>{r.role}</span>
            {atSite ? (
              <span style={mutedText}>×{r.count}</span>
            ) : (
              <span style={mutedText}>not at this site</span>
            )}
            <select
              style={roleSelect}
              value={r.value}
              aria-label={`Placement of ${r.role}`}
              data-focus={`role:${r.role}`}
              onChange={e => handleSetPlacement(r.role, e.target.value)}
            >
              <option value="">default · {builtinLabel}</option>
              {rules.rows.map(row => (
                <option key={row.id} value={row.id}>{row.label}</option>
              ))}
              <option value="rack">rack tile</option>
              <option value="count">device count</option>
            </select>
          </div>
        )
  }
}

// -----------------------------------------------------------------------------
// LogicalEditHelpPanel
// -----------------------------------------------------------------------------

const HELP_SEEN_KEY = 'net3d-logical-edit-help-seen'

function LogicalEditHelpPanel({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      handleHelpEscapeKey(e, onClose)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div style={helpStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <strong>Logical layout editor</strong>
        <button style={smallBtn} onClick={onClose} aria-label="Close help" title="Close help">×</button>
      </div>
      <ol style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
        <li>Rules are per device role and apply to every site. Moving one device moves every device with the same role.</li>
        <li>Drag a pill or a rack glyph onto a row, or onto the rack area to draw the role in its rack's tile.</li>
        <li>The panel on the right does the same without dragging: pick a placement per role (a row, rack tile, device count or default; device count can only be chosen here), and add, rename, reorder or remove rows.</li>
        <li>The built-in core and spines rows can be renamed and moved but not removed.</li>
        <li>A row with no device at a site is hidden there when you are not editing.</li>
        <li>The session continues when you switch site, so check other sites before saving.</li>
        <li><strong>save for all sites</strong> stores one layout on the server for everybody. In sandbox mode changes stay in this tab. <strong>reset to default</strong> deletes the saved layout.</li>
        <li>Esc cancels a drag. Scroll to zoom, drag the background to pan.</li>
      </ol>
    </div>
  )
}

// -----------------------------------------------------------------------------
// Writes and the conflict buttons (store + mutations; testable without React)
// -----------------------------------------------------------------------------

type SaveRules = Pick<UseMutationResult<LogicalRules, Error, SaveRulesVars>, 'mutate' | 'reset'>
type ResetRules = Pick<UseMutationResult<void, Error, ResetRulesVars>, 'mutate' | 'reset'>

/** PUT the working copy on `base`; on success it is the seed and the server's stamp the new base. */
function saveRules(save: SaveRules, reset: ResetRules, base: string | null) {
  const { rules, markSaved } = useLogicalEditStore.getState()
  const sent = { rows: rules.rows, roles: rules.roles }
  reset.reset()
  save.mutate({ input: sent, base }, { onSuccess: saved => markSaved(sent, saved.updatedAt) })
}

/** DELETE the saved document on `base`; on success the session is back on the built-in rows, nothing saved. */
function resetRules(reset: ResetRules, base: string | null) {
  reset.mutate(
    { base },
    {
      onSuccess: () => {
        const { markSaved, resetToDefault } = useLogicalEditStore.getState()
        markSaved(defaultRules(), null)
        resetToDefault()
      },
    },
  )
}

/** The rule-set conflict buttons; `current` is the stored document (null = deleted), `refused` the write that got the 412. */
export function logicalConflictActions(
  qc: QueryClient,
  save: SaveRules,
  reset: ResetRules,
  current: LogicalRules | null,
  refused: 'save' | 'reset',
) {
  return {
    onDiscardMine: () => {
      qc.setQueryData(LOGICAL_RULES_KEY, current)
      useLogicalEditStore.getState().enter(current)
      save.reset()
      reset.reset()
    },
    // Still conditional, on THEIR version: a third write in between conflicts again
    onOverwrite: () => {
      const base = current?.updatedAt ?? null
      if (refused === 'save') saveRules(save, reset, base)
      else resetRules(reset, base)
    },
  }
}

// -----------------------------------------------------------------------------
// LogicalEditToolbar (connected wrapper)
// -----------------------------------------------------------------------------

export function LogicalEditToolbar({
  racks,
  graph,
}: {
  racks: RackInput[] | undefined
  graph: LogicalGraph | null
}) {
  const qc = useQueryClient()
  const { canEdit, canSave } = useLayoutCapability()
  const rulesQ = useLogicalRules(true)
  const save = useSaveLogicalRules()
  const reset = useResetLogicalRules()

  const active = useLogicalEditStore(s => s.active)
  const dirty = useLogicalEditStore(s => s.dirty)
  const rules = useLogicalEditStore(s => s.rules)
  const baseUpdatedAt = useLogicalEditStore(s => s.baseUpdatedAt)
  const { enter, exit, resetToDefault, revert } = useLogicalEditStore.getState()

  const [showHelp, setShowHelp] = useState(false)
  const [enterPending, setEnterPending] = useState(false)
  const [enterError, setEnterError] = useState<string | null>(null)
  const editBtnRef = useRef<HTMLButtonElement>(null)
  const wasActive = useRef(active)
  const mounted = useRef(true)

  // Track mounted state for async safety
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // First-run help: open once on first edit
  useEffect(() => {
    if (!active) return
    try {
      if (typeof localStorage !== 'undefined' && !localStorage.getItem(HELP_SEEN_KEY)) {
        setShowHelp(true)
        localStorage.setItem(HELP_SEEN_KEY, '1')
      }
    } catch {
      /* ignore storage failures */
    }
  }, [active])

  // Focus returns to the button after "done"
  useEffect(() => {
    if (wasActive.current && !active) editBtnRef.current?.focus()
    wasActive.current = active
  }, [active])

  // beforeunload guard
  useEffect(() => {
    if (!active || !dirty || !canSave) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [active, dirty, canSave])

  const busy = save.isPending || reset.isPending

  // A clean, idle session follows the saved document, so a colleague's save or
  // reset is shown here instead of being undone by this session's next save
  const seed = useLogicalEditStore(s => s.seed)
  const savedNow = rulesQ.data
  useEffect(() => {
    if (shouldReseed(active, dirty, busy, seed, savedNow)) useLogicalEditStore.getState().enter(savedNow ?? null)
  }, [active, dirty, busy, seed, savedNow])

  if (!canEdit) return null

  const saved = rulesQ.data ?? null

  // Whether we can reset: either something is saved OR we have local changes from the default
  const canReset = saved !== null || !sameRules(rules, defaultRules())

  const handleEnter = async () => {
    setEnterError(null)
    setEnterPending(true)
    try {
      const fresh = await fetchFreshLogicalRules(qc)
      if (!mounted.current) return
      useAppStore.getState().selectDevice(null)
      enter(fresh)
      save.reset()
      reset.reset()
    } catch (err) {
      if (!mounted.current) return
      if (canSave) {
        // Don't open, show error
        setEnterError((err as Error).message)
      } else {
        // Sandbox: fall back to cached or null
        useAppStore.getState().selectDevice(null)
        enter(qc.getQueryData(LOGICAL_RULES_KEY) ?? null)
      }
    } finally {
      if (mounted.current) setEnterPending(false)
    }
  }

  const handleSave = () => {
    if (!canSave) return
    saveRules(save, reset, baseUpdatedAt)
  }

  const handleRevert = () => {
    if (dirty && !window.confirm('Discard unsaved layout changes?')) return
    revert()
  }

  const handleReset = () => {
    const remote = canSave && saved !== null
    const msg = remote
      ? 'Delete the saved logical layout for ALL sites and go back to the built-in rows?'
      : 'Go back to the built-in rows? Your changes are dropped.'
    if (!window.confirm(msg)) return
    save.reset()
    if (!remote) {
      resetToDefault()
      return
    }
    resetRules(reset, baseUpdatedAt)
  }

  // 412 from either write: someone else saved or reset since this session's base
  const conflictOf = (err: Error | null) =>
    err instanceof LayoutConflictError ? (err as LayoutConflictError<LogicalRules>) : null
  const saveConflict = conflictOf(save.error)
  const conflict = saveConflict ?? conflictOf(reset.error)
  const conflictActions =
    conflict && logicalConflictActions(qc, save, reset, conflict.current, saveConflict ? 'save' : 'reset')

  const handleDone = () => {
    if (canSave && dirty && !window.confirm('Discard unsaved layout changes?')) return
    exit()
  }

  // Compute message
  let message: { kind: 'error' | 'ok'; text: string } | null = null
  if (save.isPending) {
    message = { kind: 'ok', text: 'saving…' }
  } else if (reset.isPending) {
    message = { kind: 'ok', text: 'resetting…' }
  } else if (conflict) {
    // ConflictNotice says it and offers the way out
  } else if (save.isError) {
    message = { kind: 'error', text: save.error.message }
  } else if (reset.isError) {
    message = { kind: 'error', text: reset.error.message }
  } else if (!dirty && save.isSuccess) {
    message = { kind: 'ok', text: 'saved for all sites' }
  } else if (!dirty && reset.isSuccess) {
    message = { kind: 'ok', text: 'reset to default' }
  }

  if (!active) {
    // Show the "Edit layout" button
    const loading = rulesQ.isPending || enterPending
    return (
      <>
        <button
          ref={editBtnRef}
          style={{ ...bar, ...btn, opacity: loading ? 0.5 : 1 }}
          disabled={loading}
          title={
            loading
              ? 'Loading the saved layout...'
              : enterError ?? 'Edit the rows of the logical diagram (all sites)'
          }
          onClick={handleEnter}
        >
          Edit layout
        </button>
        {enterError && (
          <span style={{ ...bar, bottom: 64, color: '#b91c1c', background: 'rgba(255,255,255,0.96)' }} role="alert">
            {enterError}
          </span>
        )}
      </>
    )
  }

  // Active: show help, panel and bar
  return (
    <>
      {showHelp && <LogicalEditHelpPanel onClose={() => setShowHelp(false)} />}
      <LogicalRulesPanel rules={rules} racks={racks} graph={graph} />
      <LogicalEditBar
        canSave={canSave}
        dirty={dirty}
        busy={busy}
        canReset={canReset}
        message={message}
        conflict={conflict}
        helpOpen={showHelp}
        onSave={handleSave}
        onRevert={handleRevert}
        onReset={handleReset}
        onHelp={() => setShowHelp(v => !v)}
        onDone={handleDone}
        onDiscardMine={() => conflictActions?.onDiscardMine()}
        onOverwrite={() => conflictActions?.onOverwrite()}
      />
    </>
  )
}
