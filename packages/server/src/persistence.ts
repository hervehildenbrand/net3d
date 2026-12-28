import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

/**
 * On-disk NetBox cache: write-through persistence so the in-memory TtlCache
 * survives a server restart (tsx watch re-exec, branch switch). Site details
 * cost 30-75s to cold-fetch; persisting them turns a post-restart click from a
 * minute-long "loading racks…" hang into an instant stale serve + SWR refresh.
 *
 * Bump CACHE_VERSION whenever the persisted value shape changes — older records
 * are then discarded on load instead of being served as garbage.
 */
export const CACHE_VERSION = 3

/** Canonical form so trailing slashes / host casing don't fork the cache dir. */
function normalize(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return url.trim().replace(/\/+$/, '')
  }
}

/** Stable per-instance directory name; isolates showcase (:8088) from live (.env). */
export function hashNetboxUrl(url: string): string {
  return createHash('sha256').update(normalize(url)).digest('hex').slice(0, 16)
}

interface PersistedRecord {
  cacheVersion: number
  netboxUrl: string
  backend?: 'netbox' | 'infrahub'
  branch?: string
  key: string
  expiresAt: number
  value: unknown
}

export interface CacheEntry {
  key: string
  value: unknown
  expiresAt: number
}

export interface DiskCacheStore {
  /** Write-through one entry. Best-effort and atomic; never rejects. */
  write(key: string, value: unknown, expiresAt: number): Promise<void>
  /** Synchronously read every valid entry for this instance (for boot hydration). */
  loadAllSync(): CacheEntry[]
  /** Resolve once all in-flight writes have landed (test/shutdown determinism). */
  flush(): Promise<void>
}

export function createDiskCacheStore({
  baseDir,
  netboxUrl,
  backend = 'netbox',
  branch = 'main',
  identity,
}: {
  baseDir: string
  netboxUrl: string
  backend?: 'netbox' | 'infrahub'
  branch?: string
  /** A merged source list's identity: replaces the URL in the folder name and in each record's owner check. */
  identity?: string
}): DiskCacheStore {
  // what a record must carry to be ours
  const owner = identity ?? normalize(netboxUrl)
  // Keep NetBox's existing namespace; legacy Infrahub records are ambiguous.
  const namespace = identity === undefined && backend === 'infrahub'
    ? JSON.stringify([backend, owner, branch])
    : owner
  const dir = join(baseDir, hashNetboxUrl(namespace))
  const inFlight = new Set<Promise<void>>()

  // Hash the key so filesystem-hostile characters (the ':' in "site:AMS1") and
  // length limits never matter; the real key lives inside the record.
  const fileFor = (key: string) =>
    join(dir, `${createHash('sha256').update(key).digest('hex').slice(0, 16)}.json`)

  async function writeImpl(key: string, value: unknown, expiresAt: number): Promise<void> {
    let data: string
    try {
      data = JSON.stringify({
        cacheVersion: CACHE_VERSION,
        netboxUrl: owner,
        backend,
        branch: backend === 'infrahub' ? branch : undefined,
        key,
        expiresAt,
        value,
      } satisfies PersistedRecord)
    } catch {
      return // unserializable value — drop it rather than crash a request
    }
    const target = fileFor(key)
    const tmp = `${target}.${randomUUID()}.tmp`
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(tmp, data, 'utf8')
      await rename(tmp, target) // atomic on POSIX; concurrent writers are last-wins
    } catch {
      try {
        await unlink(tmp)
      } catch {
        // temp file may not exist; ignore
      }
    }
  }

  return {
    write(key, value, expiresAt) {
      const p = writeImpl(key, value, expiresAt).finally(() => inFlight.delete(p))
      inFlight.add(p)
      return p
    },

    async flush() {
      await Promise.all([...inFlight])
    },

    loadAllSync() {
      let files: string[]
      try {
        files = readdirSync(dir)
      } catch {
        return [] // missing/unreadable dir → empty cache
      }
      const out: CacheEntry[] = []
      for (const file of files) {
        if (!file.endsWith('.json')) continue // skip .tmp orphans and stray files
        try {
          const rec = JSON.parse(readFileSync(join(dir, file), 'utf8')) as unknown
          if (typeof rec !== 'object' || rec === null) continue
          const r = rec as Partial<PersistedRecord>
          if (r.cacheVersion !== CACHE_VERSION) continue // stale shape — discard
          if (r.netboxUrl !== owner) continue // foreign instance or source list — discard
          if (backend === 'infrahub' && (r.backend !== backend || r.branch !== branch)) continue
          if (typeof r.key !== 'string') continue
          if (typeof r.expiresAt !== 'number') continue
          out.push({ key: r.key, value: r.value, expiresAt: r.expiresAt })
        } catch {
          // corrupt/partial/unreadable file — skip, never break boot
        }
      }
      return out
    },
  }
}

/**
 * Keep a history file that could not be read (move) or only in part (copy) as `<file>.bad-<its own
 * time>`, before the next save replaces it. Never throws; returns what happened, for the log line.
 */
export function setAside(path: string, how: 'move' | 'copy'): string {
  try {
    const target = `${path}.bad-${statSync(path).mtime.toISOString().replace(/[:.]/g, '-')}`
    if (how === 'move') renameSync(path, target)
    else copyFileSync(path, target)
    return `kept as ${basename(target)}`
  } catch (err) {
    return `it could not be kept: ${(err as Error).message}`
  }
}
