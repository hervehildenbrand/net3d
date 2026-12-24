import { validateLayoutInput } from '@net3d/shared'
import { useEditStore, type LayoutPayload } from '../store/useEditStore'

/**
 * Keeps one unsaved floor plan in this browser tab when the session expires, so its author
 * can go on after signing in again. Best effort: without storage the draft is simply lost.
 */
const STORAGE_KEY = 'net3d:draft'

export interface SavedDraft {
  user: string
  siteName: string
  layout: LayoutPayload
  /** Version the edit started from; still sent on save, so a newer saved plan gives the usual conflict. */
  baseUpdatedAt: string | null
}

/** Store the open floor plan for `user`; does nothing when it has no unsaved changes. */
export function saveDraft(user: string, storage?: Storage): void {
  const { editModeActive, dirty, siteName, baseUpdatedAt, buildLayoutPayload } = useEditStore.getState()
  if (!editModeActive || !dirty || !siteName) return
  const draft: SavedDraft = { user, siteName, layout: buildLayoutPayload(), baseUpdatedAt }
  try {
    ;(storage ?? sessionStorage).setItem(STORAGE_KEY, JSON.stringify(draft))
  } catch {
    /* ignore (storage full or disabled) */
  }
}

function readDraft(user: string, siteName: string, storage?: Storage): SavedDraft | null {
  try {
    const draft = JSON.parse((storage ?? sessionStorage).getItem(STORAGE_KEY) ?? 'null') as SavedDraft | null
    if (draft?.user !== user || draft.siteName !== siteName) return null
    return validateLayoutInput(draft.layout) === null ? draft : null
  } catch {
    return null
  }
}

export function hasDraft(user: string, siteName: string, storage?: Storage): boolean {
  return readDraft(user, siteName, storage) !== null
}

/** The draft of this user for this site, removed from the tab; null for anyone else. */
export function takeDraft(user: string, siteName: string, storage?: Storage): SavedDraft | null {
  const draft = readDraft(user, siteName, storage)
  if (draft) clearDraft(storage)
  return draft
}

export function clearDraft(storage?: Storage): void {
  try {
    ;(storage ?? sessionStorage).removeItem(STORAGE_KEY)
  } catch {
    /* ignore (storage disabled) */
  }
}
