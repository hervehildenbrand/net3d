let initialized = false
let cached = false
const listeners = new Set<(reduced: boolean) => void>()

function ensureInit(): void {
  if (initialized) return
  initialized = true
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    cached = false
    return
  }
  const mql = window.matchMedia('(prefers-reduced-motion: reduce)')
  cached = Boolean(mql.matches)
  const onChange = (e: MediaQueryListEvent) => {
    cached = Boolean(e.matches)
    for (const cb of listeners) cb(cached)
  }
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange)
  } else if (typeof mql.addListener === 'function') {
    mql.addListener(onChange)
  }
}

/** Cached `prefers-reduced-motion: reduce` query backed by a single `matchMedia` change listener. */
export function getPrefersReducedMotion(): boolean {
  ensureInit()
  return cached
}

/** Subscribe to `prefers-reduced-motion` changes; returns an unsubscribe callback. */
export function subscribePrefersReducedMotion(cb: (reduced: boolean) => void): () => void {
  ensureInit()
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** Reset cached media query state (for unit tests only). */
export function _resetReducedMotionForTest(): void {
  initialized = false
  cached = false
  listeners.clear()
}
