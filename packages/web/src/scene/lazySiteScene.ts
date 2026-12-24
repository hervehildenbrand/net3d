import { lazy } from 'react'

const CHUNK_RELOAD_KEY = 'net3d:chunk-reload-ts'
const CHUNK_RELOAD_COOLDOWN_MS = 60_000
const OUTAGE_ERR_RE = /\b(502|503|504)\b|bad gateway|service unavailable|gateway timeout/i

let activeHoverPreloads = 0
let lastUserClickMs = 0
let recoveryInstalled = false

function trackHoverPreload<T>(promise: Promise<T>): Promise<T> {
  activeHoverPreloads += 1
  return promise.finally(() => {
    activeHoverPreloads = Math.max(0, activeHoverPreloads - 1)
  })
}

export interface PreloadErrorCheck {
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined
  error: unknown
  userInitiated: boolean
  nowMs?: number
}

/**
 * Pure policy for one-shot reload recovery on `vite:preloadError` after a deploy invalidates
 * older hashed chunks (Decision #2A):
 * - Never reload on hover/speculative preloads (`userInitiated === false`).
 * - Never reload on 502/503/504 gateway outages (let ErrorBoundary show retry).
 * - Guard against reload loops with a 60s `sessionStorage` timestamp.
 */
export function shouldReloadOnPreloadError({
  storage,
  error,
  userInitiated,
  nowMs = Date.now(),
}: PreloadErrorCheck): boolean {
  if (!userInitiated) return false
  const msg = error instanceof Error ? error.message : String(error ?? '')
  if (OUTAGE_ERR_RE.test(msg)) return false
  try {
    const prevRaw = storage?.getItem(CHUNK_RELOAD_KEY)
    const prevTs = prevRaw ? Number(prevRaw) : NaN
    if (Number.isFinite(prevTs) && nowMs - prevTs < CHUNK_RELOAD_COOLDOWN_MS) {
      return false
    }
    storage?.setItem(CHUNK_RELOAD_KEY, String(nowMs))
  } catch {
    // Private/restricted storage — still allow one reload on explicit user click
  }
  return true
}

/** Install click-only `vite:preloadError` one-shot reload recovery in the browser. */
export function installChunkReloadRecovery(): void {
  if (recoveryInstalled || typeof window === 'undefined') return
  recoveryInstalled = true

  const markUserActivation = () => {
    lastUserClickMs = Date.now()
  }
  window.addEventListener('pointerdown', markUserActivation, { passive: true, capture: true })
  window.addEventListener('click', markUserActivation, { passive: true, capture: true })
  window.addEventListener('keydown', markUserActivation, { passive: true, capture: true })

  window.addEventListener('vite:preloadError', (event) => {
    const nowMs = Date.now()
    const payload = event.payload
    // If only a hover preload is in flight and no recent click happened, swallow silently
    const userInitiated = activeHoverPreloads === 0 || nowMs - lastUserClickMs <= 2_500
    if (!userInitiated) {
      event.preventDefault()
      return
    }
    const storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null
    if (shouldReloadOnPreloadError({ storage, error: payload, userInitiated, nowMs })) {
      event.preventDefault()
      window.location.reload()
    }
  })
}

function makeCachedLoader<T>(importer: () => Promise<T>) {
  let cached: Promise<T> | undefined
  const load = (): Promise<T> => {
    if (cached) return cached
    const pending = importer()
    cached = pending
    void pending.catch(() => {
      if (cached === pending) cached = undefined
    })
    return pending
  }
  const preload = (): Promise<T> => {
    const pending = load()
    void trackHoverPreload(pending).catch(() => {})
    return pending
  }
  return { load, preload }
}

const siteWorkspace = makeCachedLoader(() =>
  import('../components/SiteWorkspace').then((m) => ({ default: m.SiteWorkspace })),
)
export const LazySiteWorkspace = lazy(siteWorkspace.load)

const siteScene = makeCachedLoader(() => import('./SiteScene'))
export const preloadSiteScene = () => {
  void siteWorkspace.preload()
  return siteScene.preload()
}
export const LazySiteScene = lazy(siteScene.load)

// Site diagram lazy loading (no three.js)
const siteDiagram = makeCachedLoader(() => import('../diagram/SiteDiagram'))
export const preloadSiteDiagram = () => {
  void siteWorkspace.preload()
  return siteDiagram.preload()
}
export const LazySiteDiagram = lazy(siteDiagram.load)

// Alternative fabric views (split, matrix, swimlanes): only fabric sites that switch to them load these
export const LazyFabricSplitView = lazy(() =>
  import('../diagram/FabricSplitView').then((m) => ({ default: m.FabricSplitView })),
)
export const LazyFabricMatrixView = lazy(() =>
  import('../diagram/FabricMatrixView').then((m) => ({ default: m.FabricMatrixView })),
)
export const LazyFabricSwimlaneView = lazy(() =>
  import('../diagram/FabricSwimlaneView').then((m) => ({ default: m.FabricSwimlaneView })),
)

// Off-initial UI panels split out of the blocking entry chunk
export const LazyStatusPage = lazy(() =>
  import('../components/StatusPage').then((m) => ({ default: m.StatusPage })),
)
export const LazyDevicePanel = lazy(() =>
  import('../components/DevicePanel').then((m) => ({ default: m.DevicePanel })),
)
export const LazySiteLivePanel = lazy(() =>
  import('../components/SiteLivePanel').then((m) => ({ default: m.SiteLivePanel })),
)
export const LazyRackLivePanel = lazy(() =>
  import('../components/RackLivePanel').then((m) => ({ default: m.RackLivePanel })),
)
export const LazyBgpDetailPanel = lazy(() =>
  import('../components/BgpDetailPanel').then((m) => ({ default: m.BgpDetailPanel })),
)
export const LazyBgpExternalPanel = lazy(() =>
  import('../components/BgpExternalPanel').then((m) => ({ default: m.BgpExternalPanel })),
)
export const LazyLinkDetailPanel = lazy(() =>
  import('../components/LinkDetailPanel').then((m) => ({ default: m.LinkDetailPanel })),
)
export const LazyMultiLinkPanel = lazy(() =>
  import('../components/MultiLinkPanel').then((m) => ({ default: m.MultiLinkPanel })),
)
export const LazyEditToolbar = lazy(() =>
  import('../components/EditToolbar').then((m) => ({ default: m.EditToolbar })),
)
export const LazyLogicalEditToolbar = lazy(() =>
  import('../components/LogicalEditToolbar').then((m) => ({ default: m.LogicalEditToolbar })),
)
export const LazyLayersPanel = lazy(() =>
  import('../components/LayersPanel').then((m) => ({ default: m.LayersPanel })),
)
export const LazyWanDownDashboard = lazy(() =>
  import('../components/WanDownDashboard').then((m) => ({ default: m.WanDownDashboard })),
)
export const LazyHelpPanel = lazy(() =>
  import('../components/HelpPanel').then((m) => ({ default: m.HelpPanel })),
)
