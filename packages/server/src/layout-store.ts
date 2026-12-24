import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { asLogicalRules, SITE_LAYOUT_VERSION, type LogicalRules, type SiteLayout } from '@net3d/shared'

/** A conditional write/delete found a different stored version; `current` is what is stored now. */
export class VersionConflictError<T> extends Error {
  constructor(readonly current: T | null) {
    super('version conflict')
  }
}

/**
 * Durable, per-site store for user-edited floor plans. Unlike DiskCacheStore
 * (a TTL write-through cache for upstream data), layouts are permanent user data:
 * no TTL, no eviction, one hand-editable pretty-printed JSON file per site,
 * keyed by site name. Backend-agnostic — a site's physical footprint is the same
 * whether the data comes from NetBox or Infrahub, so this is never keyed by SoT.
 *
 * `expected` on put/delete: undefined = unconditional, null = must not exist,
 * string = must equal the stored updatedAt.
 */
export interface LayoutStore {
  /** The saved layout for a site, or null if none / corrupt / wrong version. */
  get(siteName: string): SiteLayout | null
  /** Persist a layout atomically; resolves once written. */
  put(siteName: string, layout: SiteLayout, expected?: string | null): Promise<SiteLayout>
  /** Site names that currently have a saved layout. */
  list(): string[]
  /** Remove a layout; resolves to whether it existed. */
  delete(siteName: string, expected?: string | null): Promise<boolean>
}

/** The one global document of the logical site diagram (role rules for every site). */
export interface LogicalRulesStore {
  /** The saved rules, or null if none / corrupt / other version / invalid. */
  get(): LogicalRules | null
  put(rules: LogicalRules, expected?: string | null): Promise<LogicalRules>
  /** Resolves to whether a document existed. */
  delete(expected?: string | null): Promise<boolean>
}

// encodeURIComponent keeps the mapping reversible (so list() can recover the real
// name) and filesystem-safe — it escapes '/', spaces and other hostile chars.
const fileName = (siteName: string): string => `${encodeURIComponent(siteName)}.json`

/** Defensive read-time validation: a corrupt or stale file must never be served. */
function asSiteLayout(parsed: unknown): SiteLayout | null {
  if (typeof parsed !== 'object' || parsed === null) return null
  const l = parsed as Partial<SiteLayout>
  if (l.version !== SITE_LAYOUT_VERSION) return null
  if (typeof l.updatedAt !== 'string') return null
  if (!Array.isArray(l.racks) || !Array.isArray(l.rooms)) return null
  if (l.floor !== null && typeof l.floor !== 'object') return null
  return l as SiteLayout
}

/** Generic keyed JSON store with a validation guard. */
function createJsonStore<T extends { updatedAt: string }>(
  dir: string,
  guard: (parsed: unknown) => T | null,
): JsonStore<T> {
  const fileFor = (key: string) => join(dir, fileName(key))

  const get = (key: string): T | null => {
      let raw: string
      try {
        raw = readFileSync(fileFor(key), 'utf8')
      } catch {
        return null // missing/unreadable
      }
      try {
        return guard(JSON.parse(raw))
      } catch {
        return null // corrupt JSON
      }
  }

  // Compare-and-write is synchronous on purpose: no other request can interleave between
  // the version check and the write (writes are rare, files are KBs).
  const check = (key: string, expected: string | null | undefined) => {
    const current = get(key)
    if (expected !== undefined && (current?.updatedAt ?? null) !== expected) throw new VersionConflictError(current)
  }

  return {
    get,

    async put(key, value, expected) {
      check(key, expected)
      const target = fileFor(key)
      const tmp = `${target}.${randomUUID()}.tmp`
      const data = JSON.stringify(value, null, 2) // pretty for hand-editing
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(tmp, data, 'utf8')
        renameSync(tmp, target) // atomic on POSIX
      } catch (err) {
        try {
          unlinkSync(tmp)
        } catch {
          // temp file may not exist; ignore
        }
        throw err
      }
      return value
    },

    list() {
      let files: string[]
      try {
        files = readdirSync(dir)
      } catch {
        return [] // missing dir → nothing stored yet
      }
      const out: string[] = []
      for (const f of files) {
        if (!f.endsWith('.json')) continue
        try {
          out.push(decodeURIComponent(f.slice(0, -'.json'.length)))
        } catch {
          // undecodable filename — skip
        }
      }
      return out
    },

    async delete(key, expected) {
      check(key, expected)
      try {
        unlinkSync(fileFor(key))
        return true
      } catch (err) {
        // Only "not there" means nothing was saved; anything else is a failed delete
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw err
      }
    },
  }
}

// Generic store type for internal use
interface JsonStore<T extends { updatedAt: string }> {
  get(key: string): T | null
  put(key: string, value: T, expected?: string | null): Promise<T>
  list(): string[]
  delete(key: string, expected?: string | null): Promise<boolean>
}

export function createLayoutStore(dir: string): LayoutStore {
  return createJsonStore(dir, asSiteLayout)
}

/**
 * <layoutDir>/logical/rules.json. A subdirectory, so the per-site store's list()
 * never sees it and no site name can address or collide with it: a site called
 * "logical" is the FILE logical.json.
 */
export function createLogicalRulesStore(layoutDir: string): LogicalRulesStore {
  const store = createJsonStore(join(layoutDir, 'logical'), asLogicalRules)
  return {
    get: () => store.get('rules'),
    put: (rules, expected) => store.put('rules', rules, expected),
    delete: (expected) => store.delete('rules', expected),
  }
}
