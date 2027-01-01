import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'

interface TrackedEffect {
  deps: readonly unknown[] | undefined
  cleanup: (() => void) | void
}

const {
  setLookAtMock,
  effectControl,
  refStore,
  cbStore,
  appState,
  editState,
  siteDetailState,
  layoutState,
} = vi.hoisted(() => {
  const setLookAtMock = vi.fn(() => Promise.resolve())
  const effectControl: {
    cursor: number
    records: TrackedEffect[]
    pending: Array<{ idx: number; fn: () => (() => void) | void; deps: readonly unknown[] | undefined }>
  } = { cursor: 0, records: [], pending: [] }
  const refStore: { cursor: number; refs: Array<{ current: unknown }> } = { cursor: 0, refs: [] }
  const cbStore: { cursor: number; cbs: Array<{ fn: unknown; deps: readonly unknown[] }> } = {
    cursor: 0,
    cbs: [],
  }
  const appState = {
    level: 'site' as 'map' | 'site' | 'rack',
    selectedSiteName: 'ams1' as string | null,
    siteView: 'iso' as const,
    sitePanelOpen: true,
    selectedLinkKey: null as string | null,
    selectedBgpStubId: null as string | null,
    selectedRackId: null as string | null,
    rackView: 'iso' as const,
    rackPanelOpen: true,
    selectedDeviceId: null as string | null,
    sitesMenuOpen: false,
    handleCameraSignals: vi.fn(),
    setSiteViewDistance: vi.fn(),
  }
  const editState = {
    editModeActive: false,
    topDownView: false,
    setCameraControlsRef: vi.fn(),
  }
  const siteDetailState: { data: { name: string; racks: unknown[] } | undefined } = {
    data: { name: 'ams1', racks: [] },
  }
  const layoutState = {
    placements: [{ rackId: 'r1', name: 'R1', location: 'Hall A', x: 0, z: 0, width: 0.6, depth: 1.2, height: 2 }],
    bounds: { min: { x: -5, z: -5 }, max: { x: 5, z: 5 } },
    rooms: [],
    layoutFetched: true,
    hasSavedLayout: false,
  }
  return { setLookAtMock, effectControl, refStore, cbStore, appState, editState, siteDetailState, layoutState }
})

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useCallback: <T,>(fn: T, deps: readonly unknown[]) => {
      const idx = cbStore.cursor++
      const prev = cbStore.cbs[idx]
      if (
        prev &&
        prev.deps.length === deps.length &&
        deps.every((d, i) => Object.is(d, prev.deps[i]))
      ) {
        return prev.fn as T
      }
      cbStore.cbs[idx] = { fn, deps }
      return fn
    },
    useRef: <T,>(init: T) => {
      const idx = refStore.cursor++
      if (!refStore.refs[idx]) {
        // First ref in CameraRig is `controls`; wire it directly to our mock CameraControls instance.
        refStore.refs[idx] = {
          current: idx === 0 ? { setLookAt: setLookAtMock, camera: { position: { x: 0, y: 10, z: 10 } } } : init,
        }
      }
      return refStore.refs[idx] as { current: T }
    },
    useEffect: (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
      const idx = effectControl.cursor++
      const prev = effectControl.records[idx]
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps![i]))
      if (changed) {
        effectControl.pending.push({ idx, fn, deps })
      }
    },
  }
})

vi.mock('@react-three/drei', () => ({
  CameraControls: () => null,
}))
vi.mock('../store/useAppStore', () => ({
  useAppStore: Object.assign(
    (sel: (s: typeof appState) => unknown) => sel(appState),
    { getState: () => appState },
  ),
}))
vi.mock('../store/useEditStore', () => ({
  useEditStore: (sel: (s: typeof editState) => unknown) => sel(editState),
}))
vi.mock('../hooks/useSiteDetail', () => ({
  useSiteDetail: () => siteDetailState,
}))
vi.mock('../hooks/useComputedSiteLayout', () => ({
  useComputedSiteLayout: () => layoutState,
}))

import { CameraRig, resolveCameraDrawerOffsets } from './CameraRig'

function renderRig() {
  effectControl.cursor = 0
  refStore.cursor = 0
  cbStore.cursor = 0
  renderToStaticMarkup(createElement(CameraRig))
  for (const p of effectControl.pending) {
    const prev = effectControl.records[p.idx]
    if (prev && typeof prev.cleanup === 'function') prev.cleanup()
    const cleanup = p.fn()
    effectControl.records[p.idx] = { deps: p.deps, cleanup }
  }
  effectControl.pending = []
}

beforeEach(() => {
  setLookAtMock.mockClear()
  effectControl.cursor = 0
  effectControl.records = []
  effectControl.pending = []
  refStore.cursor = 0
  refStore.refs = []
  cbStore.cursor = 0
  cbStore.cbs = []
  appState.level = 'site'
  appState.selectedSiteName = 'ams1'
  appState.sitePanelOpen = true
  appState.selectedRackId = null
  appState.sitesMenuOpen = false
  editState.editModeActive = false
  editState.topDownView = false
  siteDetailState.data = { name: 'ams1', racks: [] }
  layoutState.bounds = { min: { x: -5, z: -5 }, max: { x: 5, z: 5 } }
  layoutState.placements = [
    { rackId: 'r1', name: 'R1', location: 'Hall A', x: 0, z: 0, width: 0.6, depth: 1.2, height: 2 },
  ]
  layoutState.layoutFetched = true
  layoutState.hasSavedLayout = false
})

describe('CameraRig stability guards', () => {
  test('test_cameraRig_backgroundSiteDetailRefresh_doesNotYankCamera', () => {
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(1)

    // 60s background NetBox refresh delivers brand-new siteDetail, bounds, and placements object identities
    siteDetailState.data = { name: 'ams1', racks: [] }
    layoutState.bounds = { min: { x: -5, z: -5 }, max: { x: 5, z: 5 } }
    layoutState.placements = [
      { rackId: 'r1', name: 'R1', location: 'Hall A', x: 0, z: 0, width: 0.6, depth: 1.2, height: 2 },
    ]
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(1)
  })

  test('test_cameraRig_initialSavedLayoutArrival_reframesOnce', () => {
    // 1. siteDetail arrives before saved custom floor plan finishes loading
    layoutState.layoutFetched = false
    layoutState.hasSavedLayout = false
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(1)

    // 2. Saved custom floor plan arrives with wider bounds -> reframes ONCE
    layoutState.layoutFetched = true
    layoutState.hasSavedLayout = true
    layoutState.bounds = { min: { x: -20, z: -15 }, max: { x: 20, z: 15 } }
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(2)

    // 3. Subsequent background refreshes after initial saved-layout settlement NEVER yank camera
    siteDetailState.data = { name: 'ams1', racks: [] }
    layoutState.bounds = { min: { x: -20, z: -15 }, max: { x: 20, z: 15 } }
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(2)
  })

  test('test_cameraRig_togglingSitesMenuAtSiteLevel_doesNotYankCamera', () => {
    appState.level = 'site'
    appState.sitesMenuOpen = false
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(1)

    appState.sitesMenuOpen = true
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(1)

    appState.sitesMenuOpen = false
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(1)
  })

  test('test_cameraRig_togglingSitesMenuAtRackLevel_reframesWithShiftedTarget', () => {
    appState.level = 'rack'
    appState.selectedRackId = 'r1'
    appState.sitesMenuOpen = false
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(1)
    const closedCall = setLookAtMock.mock.calls[0] as unknown as number[]

    appState.sitesMenuOpen = true
    renderRig()
    expect(setLookAtMock).toHaveBeenCalledTimes(2)
    const openCall = setLookAtMock.mock.calls[1] as unknown as number[]
    expect(openCall[3]).toBeLessThan(closedCall[3]!)
  })

  test('test_resolveCameraDrawerOffsets_mobileViewport_centersCameraIgnoringPanels', () => {
    expect(
      resolveCameraDrawerOffsets({
        isMobile: true,
        siteDrawerOpen: true,
        rackDrawerOpen: true,
        rackSitesMenuOpen: true,
      }),
    ).toEqual({
      siteDrawerOpen: false,
      rackDrawerOpen: false,
      rackSitesMenuOpen: false,
    })

    expect(
      resolveCameraDrawerOffsets({
        isMobile: false,
        siteDrawerOpen: true,
        rackDrawerOpen: false,
        rackSitesMenuOpen: true,
      }),
    ).toEqual({
      siteDrawerOpen: true,
      rackDrawerOpen: false,
      rackSitesMenuOpen: true,
    })
  })
})
