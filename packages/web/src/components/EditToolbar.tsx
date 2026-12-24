import { useEffect, useRef, useState } from 'react'
import { useQueryClient, type QueryClient, type UseMutationResult } from '@tanstack/react-query'
import {
  SITE_LAYOUT_VERSION,
  applyLayoutOverrides,
  validateLayoutInput,
  type RackForLayout,
  type SiteLayout,
} from '@net3d/shared'
import { useEditStore } from '../store/useEditStore'
import { useAppStore } from '../store/useAppStore'
import { refetchSiteLayout, useLayoutCapability, useSaveLayout, type SaveLayoutVars } from '../hooks/useSiteLayout'
import { useAuth } from '../hooks/useAuth'
import { hasDraft, takeDraft } from '../lib/draftStorage'
import { confirmLeave } from '../lib/leaveGuard'
import { LayoutConflictError, conflictMessage } from '../lib/layoutConflict'
import { PropertiesPanel } from './PropertiesPanel'
import { EditHelpPanel } from './EditHelpPanel'
import {
  fromMeters,
  formatLength,
  toMeters,
  unitLabel,
  METERS_PER_FOOT,
  type LengthUnit,
} from '../lib/units'

const barAnchor: React.CSSProperties = {
  position: 'absolute',
  bottom: 20,
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: 20, // above the R3F canvas (zIndex 2) so the controls receive clicks
}

/** An editor bar's look, unpositioned: for a bar inside a barStack. */
export const barRow: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  pointerEvents: 'auto',
  background: 'rgba(255,255,255,0.96)',
  border: '1px solid #cbd5e1',
  borderRadius: 8,
  padding: '8px 12px',
  boxShadow: '0 2px 10px rgba(0,0,0,0.12)',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 13,
  color: '#1e293b',
}

export const bar: React.CSSProperties = { ...barAnchor, ...barRow }

/**
 * Bottom-anchored column: an editor bar plus, above it in normal flow, its
 * conflict notice, so the bar can never cover the notice however either wraps.
 */
export const barStack: React.CSSProperties = {
  ...barAnchor,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
}

/** Bottom-anchored editor stack inset by `leftOffset` so wide toolbars wrap instead of clipping behind SitesMenu. */
export function editBarStackStyle(leftOffset: number): React.CSSProperties {
  return {
    position: 'absolute',
    bottom: 20,
    left: leftOffset,
    right: 16,
    zIndex: 20,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 8,
    pointerEvents: 'none',
  }
}

// Drawing affordance banner — top-center, click-through so it never eats the drag.
const hint: React.CSSProperties = {
  position: 'absolute',
  top: 20,
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: 20,
  background: 'rgba(8,145,178,0.95)',
  color: '#ffffff',
  borderRadius: 8,
  padding: '8px 14px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 13,
  boxShadow: '0 2px 10px rgba(0,0,0,0.12)',
  whiteSpace: 'nowrap',
  pointerEvents: 'none',
}

export const btn: React.CSSProperties = {
  background: '#ffffff',
  color: '#1e293b',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  padding: '6px 12px',
  cursor: 'pointer',
}

export const activeBtn: React.CSSProperties = { ...btn, background: '#0891b2', color: '#ffffff', borderColor: '#0891b2' }

// Grid-snap presets per display unit; values are stored in meters. "tile" is the
// standard 0.6 m raised-floor tile (replaces the old, arbitrary "rack" = 0.75 m).
const GRID_PRESETS: Record<LengthUnit, { label: string; value: number }[]> = {
  m: [
    { label: 'free', value: 0 },
    { label: '0.1 m', value: 0.1 },
    { label: '0.25 m', value: 0.25 },
    { label: '0.5 m', value: 0.5 },
    { label: 'tile (0.6 m)', value: 0.6 },
    { label: '1 m', value: 1 },
  ],
  ft: [
    { label: 'free', value: 0 },
    { label: '0.5 ft', value: 0.5 * METERS_PER_FOOT },
    { label: '1 ft', value: 1 * METERS_PER_FOOT },
    { label: '2 ft', value: 2 * METERS_PER_FOOT },
  ],
}

/**
 * Shown above an editor bar (both in a barStack) when a write was refused because
 * someone else saved or deleted the document since this session started. Shared by both editors.
 */
export function ConflictNotice({
  what,
  current,
  onDiscardMine,
  onOverwrite,
}: {
  what: 'floor plan' | 'rule set'
  current: { updatedAt: string } | null
  onDiscardMine(): void
  onOverwrite(): void
}) {
  return (
    <div style={barRow}>
      <span role="alert" style={{ color: '#b91c1c' }}>
        {conflictMessage(what, current)}
      </span>
      <button style={{ ...btn, whiteSpace: 'nowrap' }} onClick={onDiscardMine}>
        Discard mine, show theirs
      </button>
      <button style={{ ...btn, whiteSpace: 'nowrap' }} onClick={onOverwrite}>
        Overwrite with mine
      </button>
    </div>
  )
}

type SaveLayoutMutation = Pick<UseMutationResult<SiteLayout, Error, SaveLayoutVars>, 'mutate' | 'reset'>

/**
 * PUT the working copy on `base`; on success it is the new baseline and the server's stamp the new base.
 * False, with nothing sent, when the working copy belongs to another site.
 */
export function saveWorkingLayout(save: SaveLayoutMutation, siteName: string, base: string | null): boolean {
  const { siteName: draftSite, buildLayoutPayload, markSaved } = useEditStore.getState()
  if (draftSite !== siteName) return false
  save.mutate(
    { siteName, layout: buildLayoutPayload(), baseUpdatedAt: base },
    {
      onSuccess: (saved) => {
        // the answer can arrive after the user moved on to another site's draft
        if (useEditStore.getState().siteName === siteName) markSaved(saved.updatedAt)
      },
    },
  )
  return true
}

/** The floor-plan conflict buttons; `current` is the stored layout, null = deleted. */
export function floorPlanConflictActions(
  qc: QueryClient,
  save: SaveLayoutMutation,
  siteName: string,
  current: SiteLayout | null,
) {
  return {
    onDiscardMine: () => {
      qc.setQueryData(['layout', siteName], current)
      save.reset()
      useEditStore.getState().exitEditMode()
    },
    // Still conditional, on THEIR version: a third save in between conflicts again
    onOverwrite: () => saveWorkingLayout(save, siteName, current?.updatedAt ?? null),
  }
}

/**
 * Open the editor on the server's current plan, or, with `draftOf`, on that user's draft in this tab.
 * Rejects when the plan cannot be read (a sandbox falls back to the cached one); false when the user
 * has moved on meanwhile.
 */
export async function openFloorPlan(
  qc: QueryClient,
  siteName: string,
  racks: RackForLayout[],
  canSave: boolean,
  draftOf?: string,
): Promise<boolean> {
  const saved = await refetchSiteLayout(qc, siteName).catch((err: unknown) => {
    if (canSave) throw err
    return qc.getQueryData<SiteLayout | null>(['layout', siteName]) ?? null
  })
  const { level, selectedSiteName, viewMode } = useAppStore.getState()
  if (level !== 'site' || viewMode !== 'physical' || selectedSiteName !== siteName) return false
  const draft = draftOf ? takeDraft(draftOf, siteName) : null
  const { placements, rooms } = applyLayoutOverrides(racks, saved)
  const base = draft ? draft.baseUpdatedAt : (saved?.updatedAt ?? null)
  const { enterEditMode, importLayout } = useEditStore.getState()
  enterEditMode(siteName, placements, rooms, saved?.floor ?? null, base)
  if (draft) importLayout({ version: SITE_LAYOUT_VERSION, updatedAt: base ?? '', ...draft.layout })
  return true
}

/** Transiently collapse an open SitesMenu when entering floor-plan edit mode. */
export function collapseSitesMenuForEdit(
  store: Pick<ReturnType<typeof useAppStore.getState>, 'sitesMenuOpen' | 'setSitesMenuOpen'>,
): boolean {
  if (!store.sitesMenuOpen) return false
  store.setSitesMenuOpen(false, false)
  return true
}

/** Track manual mid-edit re-opens and restore transiently collapsed SitesMenu on edit exit. */
export function reconcileEditSitesMenu(opts: {
  autoCollapsed: boolean
  editModeActive: boolean
  sitesMenuOpen: boolean
  restore: () => void
}): boolean {
  if (!opts.autoCollapsed) return false
  if (opts.editModeActive && opts.sitesMenuOpen) return false
  if (!opts.editModeActive) {
    opts.restore()
    return false
  }
  return true
}

/** Resolve keyboard shortcuts while editing: 'R' rotates, 'Esc' cancels add-room before closing help. */
export function resolveEditKeyAction(opts: {
  key: string
  inInput: boolean
  defaultPrevented: boolean
  addRoomMode: boolean
  showHelp: boolean
}): 'rotate' | 'cancel-add-room' | 'close-help' | 'none' {
  if (opts.inInput || opts.defaultPrevented) return 'none'
  if (opts.key === 'r' || opts.key === 'R') return 'rotate'
  if (opts.key === 'Escape') {
    if (opts.addRoomMode) return 'cancel-add-room'
    if (opts.showHelp) return 'close-help'
  }
  return 'none'
}

/**
 * Floor-plan editor toolbar (site level). Hidden entirely unless the server
 * advertises layoutEditable, so the default read-only deploy shows nothing.
 */
export function EditToolbar({
  siteName,
  racks,
  leftOffset = 16,
  authHudOffset = 0,
}: {
  siteName: string
  racks: RackForLayout[]
  leftOffset?: number
  authHudOffset?: number
}) {
  const qc = useQueryClient()
  const { canEdit, canSave } = useLayoutCapability()
  const editModeActive = useEditStore((s) => s.editModeActive)
  const dirty = useEditStore((s) => s.dirty)
  const gridSnap = useEditStore((s) => s.gridSnap)
  const setGridSnap = useEditStore((s) => s.setGridSnap)
  const lengthUnit = useEditStore((s) => s.lengthUnit)
  const setLengthUnit = useEditStore((s) => s.setLengthUnit)
  const topDownView = useEditStore((s) => s.topDownView)
  const toggleTopDownView = useEditStore((s) => s.toggleTopDownView)
  const selectedRackId = useEditStore((s) => s.selectedRackId)
  const rotateSelected = useEditStore((s) => s.rotateSelected)
  const addRoomMode = useEditStore((s) => s.addRoomMode)
  const setAddRoomMode = useEditStore((s) => s.setAddRoomMode)
  const selectedRoomId = useEditStore((s) => s.selectedRoomId)
  const deleteSelectedRoom = useEditStore((s) => s.deleteSelectedRoom)
  const workingFloor = useEditStore((s) => s.floor)
  const setFloor = useEditStore((s) => s.setFloor)
  const buildLayoutPayload = useEditStore((s) => s.buildLayoutPayload)
  const baseUpdatedAt = useEditStore((s) => s.baseUpdatedAt)
  const revert = useEditStore((s) => s.revert)
  const importLayout = useEditStore((s) => s.importLayout)
  const save = useSaveLayout()
  const username = useAuth().user?.username
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)
  const [draftOffered, setDraftOffered] = useState(() => Boolean(username && hasDraft(username, siteName)))
  const fileInput = useRef<HTMLInputElement>(null)
  const [showHelp, setShowHelp] = useState(false)
  const sitesMenuOpen = useAppStore((s) => s.sitesMenuOpen)
  const autoCollapsedMenuRef = useRef(false)

  // Track manual mid-edit re-opens and restore transiently collapsed SitesMenu on edit exit.
  useEffect(() => {
    autoCollapsedMenuRef.current = reconcileEditSitesMenu({
      autoCollapsed: autoCollapsedMenuRef.current,
      editModeActive,
      sitesMenuOpen,
      restore: () => useAppStore.getState().setSitesMenuOpen(true, false),
    })
  }, [editModeActive, sitesMenuOpen])

  // Also restore on unmount (e.g. clicking ← map directly while editing).
  useEffect(() => {
    return () => {
      if (autoCollapsedMenuRef.current) {
        autoCollapsedMenuRef.current = false
        useAppStore.getState().setSitesMenuOpen(true, false)
      }
    }
  }, [])

  // Open the help card automatically the first time a user enters the editor.
  useEffect(() => {
    if (!editModeActive) return
    try {
      if (typeof localStorage !== 'undefined' && !localStorage.getItem('net3d-edit-help-seen')) {
        setShowHelp(true)
        localStorage.setItem('net3d-edit-help-seen', '1')
      }
    } catch {
      /* ignore storage failures */
    }
  }, [editModeActive])

  // Keyboard while editing (ignored in text inputs): 'R' rotates the selected rack,
  // 'Esc' cancels add-room mode first, otherwise closes the help card.
  useEffect(() => {
    if (!editModeActive) return
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement
      const inInput = Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA'))
      const action = resolveEditKeyAction({
        key: e.key,
        inInput,
        defaultPrevented: e.defaultPrevented,
        addRoomMode,
        showHelp,
      })
      if (action === 'rotate') rotateSelected()
      else if (action === 'cancel-add-room') {
        e.preventDefault()
        setAddRoomMode(false)
      } else if (action === 'close-help') {
        e.preventDefault()
        setShowHelp(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editModeActive, rotateSelected, addRoomMode, setAddRoomMode, showHelp])

  // Warn before a tab close / reload drops unsaved layout edits (only when saving
  // is possible — in sandbox mode edits are ephemeral by design, no warning).
  useEffect(() => {
    if (!editModeActive || !dirty || !canSave) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [editModeActive, dirty, canSave])

  if (!canEdit) return null

  const onOpen = async (draftOf?: string) => {
    setOpenError(null)
    setOpening(true)
    try {
      if (!(await openFloorPlan(qc, siteName, racks, canSave, draftOf))) return
      if (draftOf) setDraftOffered(false)
      save.reset() // a conflict left over from the last session no longer applies
      autoCollapsedMenuRef.current = collapseSitesMenuForEdit(useAppStore.getState())
    } catch (err) {
      setOpenError((err as Error).message)
    } finally {
      setOpening(false)
    }
  }

  if (!editModeActive) {
    return (
      <div style={barStack}>
        {openError && (
          <span role="alert" style={{ ...barRow, color: '#b91c1c' }}>
            Cannot open the editor: {openError}
          </span>
        )}
        {canSave && username && draftOffered && (
          <div role="status" style={barRow}>
            <span>Your session expired before this floor plan was saved.</span>
            <button style={{ ...btn, whiteSpace: 'nowrap' }} disabled={opening} onClick={() => void onOpen(username)}>
              Restore my changes
            </button>
            <button
              style={{ ...btn, whiteSpace: 'nowrap' }}
              disabled={opening}
              onClick={() => {
                takeDraft(username, siteName)
                setDraftOffered(false)
              }}
            >
              Discard them
            </button>
          </div>
        )}
        <button style={{ ...barRow, ...btn, opacity: opening ? 0.5 : 1 }} disabled={opening} onClick={() => void onOpen()}>
          ✎ Edit layout
        </button>
      </div>
    )
  }

  // Floor dimensions are entered in the active unit but stored in meters.
  const floorDisplay = (m: number | undefined) =>
    m === undefined ? '' : String(Math.round(fromMeters(m, lengthUnit) * 100) / 100)

  const onFloorChange = (key: 'width' | 'depth', raw: string) => {
    const v = parseFloat(raw)
    const base = workingFloor ?? { width: 20, depth: 20 }
    if (!Number.isFinite(v) || v <= 0) return
    setFloor({ ...base, [key]: toMeters(v, lengthUnit) })
  }

  const onSave = () => saveWorkingLayout(save, siteName, baseUpdatedAt)

  // 412: someone else saved or deleted this site's plan since edit mode was entered
  const conflict = save.error instanceof LayoutConflictError ? (save.error as LayoutConflictError<SiteLayout>) : null

  const onDone = () => {
    confirmLeave(canSave) // closes the editor unless the user wants to stay
  }

  const onRevert = () => {
    if (!dirty || !window.confirm('Discard unsaved layout changes?')) return
    revert()
  }

  const onExport = () => {
    const layout: SiteLayout = {
      version: SITE_LAYOUT_VERSION,
      updatedAt: new Date().toISOString(),
      ...buildLayoutPayload(),
    }
    const blob = new Blob([JSON.stringify(layout, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${siteName}-layout.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const onImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-importing the same file
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as Partial<SiteLayout>
      const payload = {
        racks: parsed.racks,
        rooms: parsed.rooms,
        floor: parsed.floor ?? null,
      }
      const invalid = validateLayoutInput(payload)
      if (invalid) {
        window.alert(`Could not import: ${invalid}.`)
        return
      }
      importLayout({
        version: SITE_LAYOUT_VERSION,
        updatedAt: parsed.updatedAt ?? new Date().toISOString(),
        racks: payload.racks!,
        rooms: payload.rooms!,
        floor: payload.floor,
      })
    } catch {
      window.alert('Could not import: not a valid layout JSON file.')
    }
  }

  // Show the active unit's presets; if the current snap isn't one of them (e.g. after
  // a unit toggle), keep it selectable so the <select> never falls out of sync.
  const presets = GRID_PRESETS[lengthUnit]
  const gridOptions =
    gridSnap === 0 || presets.some((o) => o.value === gridSnap)
      ? presets
      : [{ label: formatLength(gridSnap, lengthUnit), value: gridSnap }, ...presets]

  return (
    <>
      {addRoomMode && (
        <div style={{ ...hint, top: 60 + authHudOffset }}>
          Drag on the floor to draw a room — refine the exact size in the panel · Esc to cancel
        </div>
      )}
      <PropertiesPanel />
      {showHelp && (
        <EditHelpPanel onClose={() => setShowHelp(false)} leftOffset={leftOffset} authHudOffset={authHudOffset} />
      )}
      <div style={editBarStackStyle(leftOffset)}>
      {conflict && (
        <ConflictNotice
          what="floor plan"
          current={conflict.current}
          {...floorPlanConflictActions(qc, save, siteName, conflict.current)}
        />
      )}
      <div
        style={{
          ...barRow,
          pointerEvents: 'auto',
          flexWrap: 'wrap',
          justifyContent: 'center',
          maxWidth: '100%',
          boxSizing: 'border-box',
        }}
      >
      <strong style={{ whiteSpace: 'nowrap' }}>edit · {siteName}</strong>
      {!canSave && (
        <span
          style={{ color: '#0891b2', fontStyle: 'italic', whiteSpace: 'nowrap' }}
          title="Try it out — your changes are local and won't be saved"
        >
          sandbox · not saved
        </span>
      )}
      <label style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Length unit (display only)">
        units
        <select
          value={lengthUnit}
          onChange={(e) => setLengthUnit(e.target.value as LengthUnit)}
          style={{ ...btn, padding: '4px 6px' }}
        >
          <option value="m">meters</option>
          <option value="ft">feet</option>
        </select>
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Snap pitch for dragging">
        grid
        <select
          value={gridSnap}
          onChange={(e) => setGridSnap(parseFloat(e.target.value))}
          style={{ ...btn, padding: '4px 6px' }}
        >
          {gridOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <button
        style={{ ...btn, opacity: selectedRackId ? 1 : 0.5 }}
        onClick={rotateSelected}
        disabled={!selectedRackId}
        title="Rotate the selected rack 90° (R)"
      >
        rotate
      </button>
      <button
        style={addRoomMode ? activeBtn : btn}
        onClick={() => setAddRoomMode(!addRoomMode)}
        title="Draw a room/zone rectangle on the floor"
      >
        {addRoomMode ? 'drawing…' : 'add room'}
      </button>
      {selectedRoomId && (
        <button style={btn} onClick={deleteSelectedRoom} title="Delete the selected room">
          delete room
        </button>
      )}
      <label
        style={{ display: 'flex', alignItems: 'center', gap: 4 }}
        title="Explicit floor size (blank = auto-fit)"
      >
        floor
        <input
          type="number"
          min={0.1}
          step={lengthUnit === 'm' ? 0.5 : 1}
          placeholder="auto"
          value={floorDisplay(workingFloor?.width)}
          onChange={(e) => onFloorChange('width', e.target.value)}
          style={{ ...btn, width: 52, padding: '4px 6px' }}
        />
        ×
        <input
          type="number"
          min={0.1}
          step={lengthUnit === 'm' ? 0.5 : 1}
          placeholder="auto"
          value={floorDisplay(workingFloor?.depth)}
          onChange={(e) => onFloorChange('depth', e.target.value)}
          style={{ ...btn, width: 52, padding: '4px 6px' }}
        />
        <span style={{ color: '#64748b' }}>{unitLabel(lengthUnit)}</span>
        {workingFloor && (
          <button style={{ ...btn, padding: '4px 6px' }} onClick={() => setFloor(null)} title="Auto-fit floor">
            auto
          </button>
        )}
      </label>
      <button style={topDownView ? activeBtn : btn} onClick={toggleTopDownView}>
        {topDownView ? 'top-down ✓' : 'top-down'}
      </button>
      {canSave && (
        <button style={{ ...btn, opacity: !dirty || save.isPending ? 0.5 : 1 }} onClick={onSave} disabled={!dirty || save.isPending}>
          {save.isPending ? 'saving…' : 'save'}
        </button>
      )}
      <button style={{ ...btn, opacity: dirty ? 1 : 0.5 }} onClick={onRevert} disabled={!dirty} title="Discard changes">
        revert
      </button>
      <button style={btn} onClick={onExport} title="Download this layout as JSON">
        export
      </button>
      <button style={btn} onClick={() => fileInput.current?.click()} title="Load a layout from a JSON file">
        import
      </button>
      <input
        ref={fileInput}
        type="file"
        accept="application/json,.json"
        onChange={onImportFile}
        style={{ display: 'none' }}
      />
      <button
        style={showHelp ? activeBtn : btn}
        onClick={() => setShowHelp((v) => !v)}
        title="Editor help"
      >
        ?
      </button>
      <button style={btn} onClick={onDone}>
        done
      </button>
      {save.isError && !conflict && <span style={{ color: '#b91c1c' }}>save failed</span>}
      </div>
      </div>
    </>
  )
}
