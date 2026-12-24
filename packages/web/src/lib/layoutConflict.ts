/**
 * Optimistic concurrency for the layout editors: every write names the version it
 * was based on, and the server answers 412 with what it stores now when that
 * version is no longer current (someone else saved or deleted in between).
 */
export class LayoutConflictError<T> extends Error {
  constructor(readonly current: T | null) { super('saved by someone else since you started editing') }
}

/** If-Match when editing a saved doc; If-None-Match: * when there is none yet. */
export const preconditionHeaders = (base: string | null): Record<string, string> =>
  base === null ? { 'If-None-Match': '*' } : { 'If-Match': `"${base}"` }

export async function throwIfConflict<T>(res: Response): Promise<void> {
  if (res.status !== 412) return
  const body = (await res.json().catch(() => ({}))) as { current?: T | null }
  throw new LayoutConflictError<T>(body.current ?? null)
}

/** What the conflict bar says; HH:MM in the viewer's local time. */
export function conflictMessage(what: 'floor plan' | 'rule set', current: { updatedAt: string } | null): string {
  if (!current) return `Someone else deleted this ${what} since you started editing.`
  const at = new Date(current.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `Someone else saved this ${what} at ${at} since you started editing.`
}
