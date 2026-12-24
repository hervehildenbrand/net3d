import { useAppStore } from '../store/useAppStore'
import { useEditStore } from '../store/useEditStore'
import { useLogicalEditStore } from '../store/useLogicalEditStore'
import { serializeNavRoute } from './urlSync'

type Ask = (msg: string) => boolean
const askInBrowser: Ask = (msg) => window.confirm(msg)

/**
 * True when nothing would be lost or the user agrees to lose it; both editors are closed then, so
 * that what was discarded cannot come back. Edits of a deployment that cannot save (sandbox) are
 * throw-away by design and never ask.
 */
export function confirmLeave(canSave: boolean, ask: Ask = askInBrowser): boolean {
  const floor = useEditStore.getState()
  const rules = useLogicalEditStore.getState()
  const unsaved = (floor.editModeActive && floor.dirty) || (rules.active && rules.dirty)
  if (canSave && unsaved && !ask('Discard unsaved layout changes?')) return false
  floor.exitEditMode()
  rules.exit()
  return true
}

/** confirmLeave for a jump to a site. The role-rules editor covers every site and stays open, so it loses nothing. */
export function confirmSiteChange(siteName: string, canSave: boolean, ask?: Ask): boolean {
  if (siteName === useAppStore.getState().selectedSiteName || useLogicalEditStore.getState().active) return true
  return confirmLeave(canSave, ask)
}

/**
 * Browser Back / Forward: true when the navigation may go on, with both editors closed.
 * On "no" the address, which the browser has already changed, is put back.
 */
export function guardPopState(
  canSave: boolean,
  history: Pick<History, 'pushState'> = window.history,
  ask?: Ask,
): boolean {
  if (confirmLeave(canSave, ask)) return true
  history.pushState(null, '', serializeNavRoute(useAppStore.getState()))
  return false
}
