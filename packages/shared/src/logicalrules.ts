// Logical layout rules document: schema, validator and read guard.
// Imports nothing from logical.ts to avoid cyclic dependencies.

export const LOGICAL_RULES_VERSION = 1
export const MAX_LOGICAL_ROWS = 12
export const MAX_ROW_LABEL = 24
export const MAX_ROLE_RULES = 300
export const BUILTIN_ROW_IDS = ['core', 'spine'] as const
export const RESERVED_ROW_IDS = ['peer', 'rack', 'count', 'default'] as const

export interface LogicalRow {
  id: string
  label: string
}

/** The editable part: editor working copy, PUT body, what graph and layout read. */
export interface LogicalRulesInput {
  rows: readonly LogicalRow[]
  roles: Readonly<Record<string, string>>
}

/** The stored document; version and updatedAt are stamped by the server. */
export interface LogicalRules extends LogicalRulesInput {
  version: typeof LOGICAL_RULES_VERSION
  updatedAt: string
}

export const DEFAULT_ROWS: readonly LogicalRow[] = [
  { id: 'core', label: 'core' },
  { id: 'spine', label: 'spines' },
]

const ROW_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
// A row name is shown to everyone: no control or format characters (newline,
// zero-width, direction overrides) and at least one character that draws ink
const LABEL_HIDDEN_RE = /[\p{Cc}\p{Cf}]/u
const LABEL_VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * First error as a string, or null. Validates { rows, roles };
 * tolerates and ignores version/updatedAt.
 */
export function validateLogicalRules(body: unknown): string | null {
  if (!isObject(body)) return 'body must be an object'

  for (const k of Object.keys(body)) {
    if (!['rows', 'roles', 'version', 'updatedAt'].includes(k)) {
      return `unknown property '${k}'`
    }
  }

  const { rows, roles } = body

  if (!Array.isArray(rows)) return 'rows must be an array'
  if (rows.length > MAX_LOGICAL_ROWS) return `at most ${MAX_LOGICAL_ROWS} rows`

  const ids = new Set<string>()
  for (const row of rows) {
    if (!isObject(row)) return 'each row must be an object'
    if (Object.keys(row).length !== 2) return 'a row has exactly id and label'

    const { id, label } = row

    if (typeof id !== 'string' || !ROW_ID_RE.test(id)) {
      return 'row.id must be 1-32 characters of a-z, 0-9 or -'
    }
    if ((RESERVED_ROW_IDS as readonly string[]).includes(id)) {
      return `row.id '${id}' is reserved`
    }
    if (ids.has(id)) return `duplicate row.id '${id}'`

    if (
      typeof label !== 'string' ||
      label.length > MAX_ROW_LABEL ||
      LABEL_HIDDEN_RE.test(label) ||
      !LABEL_VISIBLE_RE.test(label)
    ) {
      return `row.label must be 1-${MAX_ROW_LABEL} characters`
    }

    ids.add(id)
  }

  for (const id of BUILTIN_ROW_IDS) {
    if (!ids.has(id)) return `built-in row '${id}' is missing`
  }

  if (!isObject(roles)) return 'roles must be an object'

  const entries = Object.entries(roles)
  if (entries.length > MAX_ROLE_RULES) return `at most ${MAX_ROLE_RULES} role rules`

  for (const [role, to] of entries) {
    if (role === '' || role.length > 100 || role === '__proto__') {
      return 'role names must be 1-100 characters'
    }
    if (typeof to !== 'string' || (to !== 'rack' && to !== 'count' && !ids.has(to))) {
      return `roles['${role}'] must be a row id, 'rack' or 'count'`
    }
  }

  return null
}

/**
 * The ONE read guard (server store file and web fetch):
 * fully valid AND version === current AND updatedAt is a string, else null.
 */
export function asLogicalRules(parsed: unknown): LogicalRules | null {
  if (validateLogicalRules(parsed) !== null) return null
  const d = parsed as Partial<LogicalRules>
  if (d.version !== LOGICAL_RULES_VERSION) return null
  if (typeof d.updatedAt !== 'string') return null
  return d as LogicalRules
}
