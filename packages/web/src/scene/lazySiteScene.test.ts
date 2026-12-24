import { describe, expect, test } from 'vitest'
import { shouldReloadOnPreloadError } from './lazySiteScene'

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
  }
}

describe('click-only vite:preloadError reload recovery (Decision #2A)', () => {
  test('test_chunkReloadRecovery_clickPreloadError_reloadsOnceWithSessionGuard', () => {
    const storage = makeMemoryStorage()
    const first = shouldReloadOnPreloadError({
      storage,
      error: new Error('Failed to fetch dynamically imported module: /assets/SiteScene-old.js'),
      userInitiated: true,
      nowMs: 1_000_000,
    })
    expect(first).toBe(true)

    // Second failure within 60s cooldown must NOT trigger a reload loop
    const second = shouldReloadOnPreloadError({
      storage,
      error: new Error('Failed to fetch dynamically imported module: /assets/SiteScene-old.js'),
      userInitiated: true,
      nowMs: 1_010_000,
    })
    expect(second).toBe(false)

    // After cooldown expires (> 60s), a subsequent deploy mismatch can recover again
    const afterCooldown = shouldReloadOnPreloadError({
      storage,
      error: new Error('Failed to fetch dynamically imported module: /assets/SiteScene-v2.js'),
      userInitiated: true,
      nowMs: 1_070_000,
    })
    expect(afterCooldown).toBe(true)
  })

  test('test_chunkReloadRecovery_hoverPreloadError_neverReloads', () => {
    const storage = makeMemoryStorage()
    expect(
      shouldReloadOnPreloadError({
        storage,
        error: new Error('Failed to fetch dynamically imported module: /assets/SiteScene-old.js'),
        userInitiated: false,
        nowMs: 1_000_000,
      }),
    ).toBe(false)
  })

  test('test_chunkReloadRecovery_502OutageError_neverReloads', () => {
    const storage = makeMemoryStorage()
    for (const msg of ['HTTP 502 Bad Gateway', '503 Service Unavailable', '504 Gateway Timeout']) {
      expect(
        shouldReloadOnPreloadError({
          storage,
          error: new Error(msg),
          userInitiated: true,
          nowMs: 1_000_000,
        }),
      ).toBe(false)
    }
  })
})
