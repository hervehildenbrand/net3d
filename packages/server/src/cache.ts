import type { DiskCacheStore } from './persistence'

interface Entry {
  value: unknown
  expiresAt: number
}

export interface GetOrSetOptions {
  /**
   * Serve an expired entry immediately and refresh it in the background.
   * Entries are kept past expiry; a failed refresh keeps the stale value.
   */
  staleWhileRevalidate?: boolean
  /**
   * On foreground refresh failure, serve the expired entry if age past expiry <= staleOnErrorMs.
   * Unlike staleWhileRevalidate, refreshes run in the foreground without the MAX_BACKGROUND_REFRESHES cap.
   */
  staleOnErrorMs?: number
  /**
   * After a failed load with no stored value to serve, reject with the same error for this long
   * instead of asking a struggling backend again for every caller. Not combined with staleOnErrorMs.
   */
  failureTtlMs?: number
}

export interface TtlCacheOptions {
  /** When set, entries are written through to disk and can be hydrated on boot. */
  persist?: DiskCacheStore
  /** Which keys to persist (default: all). Used to skip volatile keys like napalm. */
  shouldPersist?: (key: string) => boolean
}

// ponytail: fixed cap, not a config knob — make it configurable only if a deployment needs more.
const MAX_BACKGROUND_REFRESHES = 2

/** In-memory TTL cache. Single-process; swap for redis if the app ever scales out. */
export class TtlCache {
  private store = new Map<string, Entry>()
  private loading = new Map<string, Promise<unknown>>()
  private generations = new Map<string, number>()
  private failures = new Map<string, { error: unknown; until: number }>()
  private readonly persist?: DiskCacheStore
  private readonly shouldPersist: (key: string) => boolean
  private backgroundRefreshes = 0

  constructor(opts?: TtlCacheOptions) {
    this.persist = opts?.persist
    this.shouldPersist = opts?.shouldPersist ?? (() => true)
  }

  /**
   * Load persisted entries into memory at startup, keeping their original
   * expiry. After a restart that expiry is in the past, so SWR routes serve
   * the value instantly and revalidate it in the background.
   */
  hydrate(): void {
    if (!this.persist) return
    for (const { key, value, expiresAt } of this.persist.loadAllSync()) {
      this.store.set(key, { value, expiresAt })
    }
  }

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key)
    // An expired entry stays: staleOnErrorMs readers of the same key may still need it, and
    // sweepExpired() clears it later.
    if (!entry || Date.now() > entry.expiresAt) return undefined
    return entry.value as T
  }

  /** Like get(), but returns expired entries too. */
  private getStale<T>(key: string): { value: T; fresh: boolean; expiresAt: number } | undefined {
    const entry = this.store.get(key)
    if (!entry) return undefined
    return { value: entry.value as T, fresh: Date.now() <= entry.expiresAt, expiresAt: entry.expiresAt }
  }

  /**
   * Read a value without enforcing its TTL or triggering a refresh: returns the
   * stored value even when stale. For assembling a derived
   * view (e.g. the device index) from whatever the prewarm loop has warmed —
   * get()'s hard TTL would punch sites out of the result between
   * refreshes; staleness is acceptable for an index the prewarm keeps current.
   */
  peek<T>(key: string): T | undefined {
    return this.getStale<T>(key)?.value
  }

  set(key: string, value: unknown, ttlMs: number): void {
    const expiresAt = Date.now() + ttlMs
    this.store.set(key, { value, expiresAt })
    // write-through: fire-and-forget; persistence never blocks or breaks a request
    if (this.persist && this.shouldPersist(key)) void this.persist.write(key, value, expiresAt)
  }

  /** Force-expire a key so the next getOrSet fetches fresh (no SWR stale-serve). */
  delete(key: string): void {
    this.store.delete(key)
    this.failures.delete(key)
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1)
    this.loading.delete(key)
    // ponytail: persisted disk copy left in place — rehydrate happens only at
    // boot and SWR revalidates it immediately; next set() overwrites the file.
  }

  /** Mark a key stale without removing its value, so peek() and SWR keep serving stale while refreshing. */
  expire(key: string): void {
    const entry = this.store.get(key)
    if (entry) entry.expiresAt = 0
    this.failures.delete(key)
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1)
    this.loading.delete(key)
  }

  /**
   * Drop expired volatile entries older than `graceMs` without growing `generations`.
   * Preserves keys matched by `keep` (e.g. persisted site topology) and keys with a load in flight.
   */
  sweepExpired(graceMs: number, keep: (key: string) => boolean): number {
    const now = Date.now()
    let removed = 0
    for (const [key, entry] of this.store) {
      if (entry.expiresAt + graceMs < now && !keep(key) && !this.loading.has(key)) {
        this.store.delete(key)
        removed++
      }
    }
    return removed
  }

  *keys(): IterableIterator<string> {
    yield* new Set([...this.store.keys(), ...this.loading.keys()])
  }

  /** Refresh a key even when its stored value is fresh, sharing any pending load. */
  refresh<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const pending = this.loading.get(key)
    if (pending) return pending as Promise<T>

    const generation = this.generations.get(key) ?? 0
    const promise = fn()
      .then((value) => {
        if ((this.generations.get(key) ?? 0) === generation) this.set(key, value, ttlMs)
        return value
      })
      .finally(() => {
        if (this.loading.get(key) === promise) this.loading.delete(key)
      })
    this.loading.set(key, promise)
    return promise
  }

  async getOrSet<T>(
    key: string,
    ttlMs: number,
    fn: () => Promise<T>,
    opts?: GetOrSetOptions,
  ): Promise<T> {
    if (opts?.staleWhileRevalidate) {
      const entry = this.getStale<T>(key)
      if (entry) {
        // A pending load (this SWR path or a prewarm refresh()) already dedupes
        // in refresh() and will update the cache; don't start or count another.
        if (!entry.fresh && !this.loading.has(key) && this.backgroundRefreshes < MAX_BACKGROUND_REFRESHES) {
          // refresh() first: if fn() throws synchronously, refresh() throws before
          // the increment below runs, so the budget is never claimed and never leaks.
          const load = this.refresh(key, ttlMs, fn)
          this.backgroundRefreshes++
          void load.catch(() => {}).finally(() => {
            this.backgroundRefreshes--
          })
        }
        return entry.value
      }
    } else if (opts?.staleOnErrorMs) {
      const entry = this.getStale<T>(key)
      if (entry?.fresh) return entry.value
      try {
        return await this.refresh(key, ttlMs, fn)
      } catch (err) {
        if (entry && Date.now() - entry.expiresAt <= opts.staleOnErrorMs) return entry.value
        throw err
      }
    } else {
      const hit = this.get<T>(key)
      if (hit !== undefined) return hit
    }
    if (!opts?.failureTtlMs) return this.refresh(key, ttlMs, fn)

    const failure = this.failures.get(key)
    if (failure && Date.now() < failure.until) throw failure.error
    this.failures.delete(key)
    try {
      return await this.refresh(key, ttlMs, fn)
    } catch (error) {
      this.failures.set(key, { error, until: Date.now() + opts.failureTtlMs })
      throw error
    }
  }
}
