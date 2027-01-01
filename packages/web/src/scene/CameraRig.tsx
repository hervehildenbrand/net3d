import { useCallback, useEffect, useRef } from 'react'
import { CameraControls } from '@react-three/drei'
import { thresholdsForSpan } from '@net3d/shared'
import { useAppStore } from '../store/useAppStore'
import { useEditStore } from '../store/useEditStore'
import { useIsMobile } from '../hooks/useIsMobile'
import { useSiteDetail } from '../hooks/useSiteDetail'
import { useComputedSiteLayout } from '../hooks/useComputedSiteLayout'
import { computeRackCameraPose } from '../lib/rackCabinet'
import { computeSiteCameraPose } from '../lib/siteHall'

const SIGNAL_INTERVAL_MS = 120

/** On mobile (< 768 px), panels use bottom sheets rather than side drawers so the 3D scene stays centered. */
export function resolveCameraDrawerOffsets(opts: {
  isMobile: boolean
  siteDrawerOpen: boolean
  rackDrawerOpen: boolean
  rackSitesMenuOpen: boolean
}): {
  siteDrawerOpen: boolean
  rackDrawerOpen: boolean
  rackSitesMenuOpen: boolean
} {
  if (opts.isMobile) {
    return { siteDrawerOpen: false, rackDrawerOpen: false, rackSitesMenuOpen: false }
  }
  return {
    siteDrawerOpen: opts.siteDrawerOpen,
    rackDrawerOpen: opts.rackDrawerOpen,
    rackSitesMenuOpen: opts.rackSitesMenuOpen,
  }
}

export function CameraRig() {
  const controls = useRef<CameraControls>(null)
  // Expose the controls to the edit store so a rack drag can pause orbit.
  const setCameraControlsRef = useEditStore((s) => s.setCameraControlsRef)
  useEffect(() => {
    setCameraControlsRef(controls)
    return () => setCameraControlsRef(null)
  }, [setCameraControlsRef])
  const level = useAppStore((s) => s.level)
  const siteName = useAppStore((s) => s.selectedSiteName)
  const siteView = useAppStore((s) => s.siteView)
  const sitePanelOpen = useAppStore((s) => s.sitePanelOpen)
  const selectedLinkKey = useAppStore((s) => s.selectedLinkKey)
  const selectedBgpStubId = useAppStore((s) => s.selectedBgpStubId)
  // Derive boolean outside the fly effect so clicking DC/BGP links while SiteLivePanel is
  // already open does not yank an orbited camera back to the default preset.
  const siteDrawerOpen = sitePanelOpen || !!selectedLinkKey || !!selectedBgpStubId
  const rackId = useAppStore((s) => s.selectedRackId)
  const rackView = useAppStore((s) => s.rackView)
  const rackPanelOpen = useAppStore((s) => s.rackPanelOpen)
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId)
  const sitesMenuOpen = useAppStore((s) => s.sitesMenuOpen)
  const rackDrawerOpen = rackPanelOpen || !!selectedDeviceId
  // Scope sidebar dependency to rack level so toggling SitesMenu never yanks an orbited site camera.
  const rackSitesMenuOpen = level === 'rack' && sitesMenuOpen
  const isMobile = useIsMobile()
  const {
    siteDrawerOpen: effectiveSiteDrawerOpen,
    rackDrawerOpen: effectiveRackDrawerOpen,
    rackSitesMenuOpen: effectiveRackSitesMenuOpen,
  } = resolveCameraDrawerOffsets({
    isMobile,
    siteDrawerOpen,
    rackDrawerOpen,
    rackSitesMenuOpen,
  })
  const editModeActive = useEditStore((s) => s.editModeActive)
  const topDownView = useEditStore((s) => s.topDownView)
  const { data: siteDetail } = useSiteDetail(level !== 'map' ? siteName : null)
  const { placements, bounds, layoutFetched, hasSavedLayout } = useComputedSiteLayout(siteDetail?.racks)
  const boundsRef = useRef(bounds)
  boundsRef.current = bounds
  const placementsRef = useRef(placements)
  placementsRef.current = placements

  // Track one-shot siteDetail arrival + initial saved-layout settlement per siteName so
  // background NetBox/layout refetches never yank an orbited 3D camera back to the default preset.
  const layoutSettlementRef = useRef<{ siteName: string | null; settled: boolean; key: string | null }>({
    siteName: null,
    settled: false,
    key: null,
  })
  const hasSiteDetail = Boolean(siteDetail)
  const activeSiteKey = level === 'map' ? null : siteName
  if (layoutSettlementRef.current.siteName !== activeSiteKey) {
    layoutSettlementRef.current = { siteName: activeSiteKey, settled: false, key: null }
  }
  if (activeSiteKey && hasSiteDetail && !layoutSettlementRef.current.settled) {
    if (!layoutFetched) {
      layoutSettlementRef.current.key = `${activeSiteKey}:initial`
    } else {
      layoutSettlementRef.current.settled = true
      if (hasSavedLayout) {
        layoutSettlementRef.current.key = `${activeSiteKey}:settled-saved`
      } else if (!layoutSettlementRef.current.key) {
        layoutSettlementRef.current.key = `${activeSiteKey}:settled-none`
      }
    }
  }
  const layoutKey = layoutSettlementRef.current.key
  const hasRackPlacement = Boolean(rackId && placements.some((pl) => pl.rackId === rackId))
  const handleCameraSignals = useAppStore((s) => s.handleCameraSignals)
  const lastSignal = useRef(0)
  // True while a *programmatic* fly-in/out is animating. The nav machine reads
  // the live camera position every frame; during a button-driven transition that
  // in-flight position is not user intent, so feeding it would let the machine
  // re-fire enterRack on whatever rack the path sweeps past ("← site" landing on
  // the neighbour rack). Suppress signals until the transition settles.
  const transitioning = useRef(false)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Identifies the latest transition so a stale (earlier) fly's promise can't
  // clear the flag for a newer one (e.g. rapid enter-rack → ← site).
  const txnId = useRef(0)

  const beginTransition = useCallback((p: Promise<unknown> | void) => {
    const id = ++txnId.current
    transitioning.current = true
    if (settleTimer.current) clearTimeout(settleTimer.current)
    // The setLookAt promise resolves on *rest* (camera settled at the target),
    // which is the correct moment to re-arm the nav machine: by then we're far
    // from any rack. Only clear if this is still the active transition.
    const done = () => {
      if (txnId.current !== id) return
      transitioning.current = false
      // Sync settled camera distance at site level so Corridor LOD & rack labels update immediately after preset flies
      const ctrl = controls.current
      const state = useAppStore.getState()
      if (ctrl && state.level === 'site') {
        const cam = ctrl.camera.position
        const b = boundsRef.current
        const cx = (b.max.x + b.min.x) / 2
        const cz = (b.max.z + b.min.z) / 2
        state.setSiteViewDistance(Math.hypot(cam.x - cx, cam.y - 1, cam.z - cz))
      }
    }
    if (p && typeof (p as Promise<unknown>).then === 'function') {
      void (p as Promise<unknown>).then(done)
    }
    // Fallback only — long enough to outlast even a big-building fly-out, so it
    // never clears mid-flight (the bug a short timeout caused). The promise is
    // the normal path.
    settleTimer.current = setTimeout(done, 4000)
  }, [])

  useEffect(() => () => clearTimeout(settleTimer.current), [])

  // Feed camera distances into the zoom navigation machine (throttled).
  const onControlsChange = useCallback(() => {
    const c = controls.current
    if (!c || placements.length === 0) return
    if (transitioning.current) return
    const now = performance.now()
    if (now - lastSignal.current < SIGNAL_INTERVAL_MS) return
    lastSignal.current = now

    const cam = c.camera.position
    const cx = (bounds.max.x + bounds.min.x) / 2
    const cz = (bounds.max.z + bounds.min.z) / 2
    const distToSite = Math.hypot(cam.x - cx, cam.y - 1, cam.z - cz)
    // same span the fly-in uses — sizes the exit thresholds for big buildings
    const span = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z, 4)

    const current = useAppStore.getState()
    let distToRack: number | null = null
    let nearestRackId: string | null = null
    if (current.level === 'rack' && current.selectedRackId) {
      const p = placements.find((pl) => pl.rackId === current.selectedRackId)
      if (p) distToRack = Math.hypot(cam.x - p.x, cam.y - p.height / 2, cam.z - p.z)
    } else {
      for (const p of placements) {
        const d = Math.hypot(cam.x - p.x, cam.y - p.height / 2, cam.z - p.z)
        if (distToRack === null || d < distToRack) {
          distToRack = d
          nearestRackId = p.rackId
        }
      }
    }
    handleCameraSignals(distToSite, distToRack, nearestRackId, span)
  }, [placements, bounds, handleCameraSignals])

  useEffect(() => {
    const c = controls.current
    if (!c) return

    if (level === 'site' && layoutKey && !editModeActive) {
      const pose = computeSiteCameraPose(boundsRef.current, siteView, effectiveSiteDrawerOpen)
      beginTransition(
        c.setLookAt(
          pose.position[0],
          pose.position[1],
          pose.position[2],
          pose.target[0],
          pose.target[1],
          pose.target[2],
          true,
        ),
      )
      return
    }

    if (level === 'rack' && rackId && hasRackPlacement) {
      const p = placementsRef.current.find((pl) => pl.rackId === rackId)
      if (!p) return
      const pose = computeRackCameraPose(p, rackView, effectiveRackDrawerOpen, effectiveRackSitesMenuOpen)
      beginTransition(
        c.setLookAt(
          pose.position[0],
          pose.position[1],
          pose.position[2],
          pose.target[0],
          pose.target[1],
          pose.target[2],
          true,
        ),
      )
    }
  }, [
    level,
    siteName,
    siteView,
    effectiveSiteDrawerOpen,
    editModeActive,
    rackId,
    rackView,
    effectiveRackDrawerOpen,
    effectiveRackSitesMenuOpen,
    layoutKey,
    hasRackPlacement,
    beginTransition,
  ])

  // Edit mode: snap between a straight-down (2D-style) view and the oblique site
  // view when the top-down toggle changes. Safe from the nav machine because edit
  // mode keeps navSuppressed true, and beginTransition suppresses signals too.
  useEffect(() => {
    const c = controls.current
    if (!c || level !== 'site' || !editModeActive || !layoutKey) return
    const b = boundsRef.current
    const cx = (b.max.x + b.min.x) / 2
    const cz = (b.max.z + b.min.z) / 2
    const span = Math.max(b.max.x - b.min.x, b.max.z - b.min.z, 4)
    if (topDownView) {
      beginTransition(c.setLookAt(cx, span * 1.3, cz, cx, 0, cz, true))
    } else {
      beginTransition(c.setLookAt(cx + span * 0.55, span * 0.7, cz + span * 0.95, cx, 1, cz, true))
    }
  }, [topDownView, editModeActive, level, layoutKey, beginTransition])

  const siteSpan = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z, 4)
  const maxCameraDistance = Math.max(60, thresholdsForSpan(siteSpan).siteExitDistance * 1.15)

  return (
    <CameraControls
      ref={controls}
      minDistance={0.05}
      maxDistance={maxCameraDistance}
      smoothTime={0.6}
      onChange={onControlsChange}
    />
  )
}
