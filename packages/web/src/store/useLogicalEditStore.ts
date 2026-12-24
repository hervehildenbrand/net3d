import { create } from 'zustand'
import { validateLogicalRules, type LogicalRules, type LogicalRulesInput } from '@net3d/shared'
import {
  defaultRules,
  sameRules,
  nextRowId,
  cleanLabel,
  builtinPlacement,
  isBuiltinRow,
} from '../lib/logicalEdit'

interface LogicalEditState {
  active: boolean
  rules: LogicalRulesInput
  seed: LogicalRulesInput
  dirty: boolean
  /** updatedAt of the saved document this session is based on (null = none saved); sent as If-Match. */
  baseUpdatedAt: string | null
  enter(saved: LogicalRules | null): void
  exit(): void
  setRolePlacement(role: string, to: string | null): void
  addRow(): void
  renameRow(id: string, label: string): void
  moveRow(id: string, delta: -1 | 1): void
  removeRow(id: string): void
  resetToDefault(): void
  revert(): void
  /** `updatedAt` is the server's stamp of what was saved, null after a reset deleted it. */
  markSaved(sent: LogicalRulesInput, updatedAt: string | null): void
}

/** Is `to` a valid placement target given these rows? */
function isValidTarget(rows: readonly { id: string }[], to: string): boolean {
  return to === 'rack' || to === 'count' || rows.some(r => r.id === to)
}

export const useLogicalEditStore = create<LogicalEditState>((set, get) => {
  /**
   * Apply an edit action. Builds a candidate from the current rules,
   * validates it, and commits only if valid and different from current.
   * Returns the same state object if the action is a no-op.
   */
  const edit = (fn: (r: LogicalRulesInput) => LogicalRulesInput | null) =>
    set(s => {
      const draft = fn(s.rules)
      if (!draft || sameRules(draft, s.rules)) return s
      if (validateLogicalRules(draft) !== null) return s
      return { rules: draft, dirty: !sameRules(draft, s.seed) }
    })

  const initial = defaultRules()

  return {
    active: false,
    rules: initial,
    seed: initial,
    dirty: false,
    baseUpdatedAt: null,

    enter: saved => {
      const rules = saved
        ? { rows: saved.rows.map(r => ({ ...r })), roles: { ...saved.roles } }
        : defaultRules()
      const seed = { rows: rules.rows.map(r => ({ ...r })), roles: { ...rules.roles } }
      set({ active: true, rules, seed, dirty: false, baseUpdatedAt: saved?.updatedAt ?? null })
    },

    exit: () => {
      const def = defaultRules()
      set({ active: false, rules: def, seed: def, dirty: false, baseUpdatedAt: null })
    },

    setRolePlacement: (role, to) =>
      edit(r => {
        if (!role) return null
        if (to !== null && !isValidTarget(r.rows, to)) return null
        const roles = { ...r.roles }
        delete roles[role]
        // Store the override unless it equals the built-in placement
        if (to !== null && to !== builtinPlacement(role)) {
          roles[role] = to
        }
        return { rows: r.rows, roles }
      }),

    addRow: () =>
      edit(r => {
        const id = nextRowId(r.rows)
        const n = id.replace('row-', '')
        // Insert above spines (last row) so new rows appear between core and spine
        const spineIdx = r.rows.findIndex(x => x.id === 'spine')
        const at = spineIdx >= 0 ? spineIdx : r.rows.length
        const rows = [...r.rows.slice(0, at), { id, label: `row ${n}` }, ...r.rows.slice(at)]
        return { rows, roles: r.roles }
      }),

    renameRow: (id, label) =>
      edit(r => {
        const clean = cleanLabel(label)
        if (!clean) return null
        return { rows: r.rows.map(x => (x.id === id ? { ...x, label: clean } : x)), roles: r.roles }
      }),

    moveRow: (id, delta) =>
      edit(r => {
        const i = r.rows.findIndex(x => x.id === id)
        const j = i + delta
        if (i < 0 || j < 0 || j >= r.rows.length) return null
        const rows = [...r.rows]
        ;[rows[i], rows[j]] = [rows[j]!, rows[i]!]
        return { rows, roles: r.roles }
      }),

    removeRow: id =>
      edit(r => {
        if (isBuiltinRow(id)) return null
        return {
          rows: r.rows.filter(x => x.id !== id),
          roles: Object.fromEntries(Object.entries(r.roles).filter(([, p]) => p !== id)),
        }
      }),

    resetToDefault: () => edit(() => defaultRules()),

    revert: () => set(s => {
      const rules = { rows: s.seed.rows.map(r => ({ ...r })), roles: { ...s.seed.roles } }
      return { rules, dirty: false }
    }),

    markSaved: (sent, updatedAt) =>
      set(s => {
        if (!s.active) return s
        const seed = { rows: sent.rows.map(r => ({ ...r })), roles: { ...sent.roles } }
        return { seed, dirty: !sameRules(s.rules, seed), baseUpdatedAt: updatedAt }
      }),
  }
})

// dev-only handle for driving/inspecting the store from the console
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__logicalEditStore = useLogicalEditStore
}
