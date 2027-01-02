import { create } from 'zustand'
import {
  DEFAULT_THRESHOLDS,
  initialNavMachine,
  stepNavigation,
  thresholdsForSpan,
} from '@net3d/shared'
import type {
  BgpCategory,
  LogicalLayer,
  PowerScale,
  ReliabilityWindow,
  ThermalMetric,
  ThermalScale,
  TracePath,
} from '@net3d/shared'
import type { SpecMetric } from '../lib/specsHeatmap'
import type { PowerSource } from '../lib/powerChain'
import type { Backend } from '../lib/api'
import type { FabricHighlightFilter } from '../lib/fabricHighlight'
import type { FabricPlane, FabricViewMode, SwimlaneLayer } from '../lib/fabricPlane'
import { hasSitesMenuChoice, loadSitesMenuOpen, saveSitesMenuOpen } from '../lib/sitesMenuStorage'
import { initialPanelOpenOnViewport, isCompactViewport } from '../lib/mobileLayout'
import { readIsMobile } from '../hooks/useIsMobile'
import {
  linkModeFlags,
  loadReliabilityWindow,
  saveReliabilityWindow,
  type LinkMode,
} from '../lib/linkMode'
import type { NavRoute } from '../lib/urlSync'

export type ViewLevel = 'map' | 'site' | 'rack'
export type ViewMode = 'physical' | 'logical'
export type RackView = 'iso' | 'front' | 'rear' | 'left' | 'right'
export type SiteView = 'iso' | 'top' | 'front' | 'side'
export type SiteLens = 'all' | 'dc' | 'internal' | 'thermal' | 'power'

/**
 * The single active "color by" dimension for device/rack boxes. Only one is live
 * at a time (the unified Layers panel is single-select); each dimension keeps its
 * own sub-state (highlightedRoles for 'role', specsHeatmapMetric for 'specs', …).
 */
export type ColorMode = 'none' | 'role' | 'specs' | 'capacity' | 'status' | 'subnet' | 'livePower' | 'thermal'

/** How cables are colored: by physical medium (fiber/copper/…), by line rate (rack view only), or by live gNMI utilisation (rack and site view). */
export type CableColorMode = 'medium' | 'speed' | 'live'

/** Map zoom to land on when exiting a site — just below the re-arm threshold. */
const MAP_RETURN_ZOOM = 13

export interface MapView {
  center: [number, number]
  zoom: number
}

/** A device the user asked to zoom to, resolved to its location in the index. */
export interface DeviceFocusTarget {
  siteName: string
  rackId: string
  deviceId: string
}

interface AppState {
  /** Active cable trace through patch panels; null when not tracing. */
  activeTrace: TracePath | null
  setTrace: (path: TracePath) => void
  clearTrace: () => void
  /** Active source of truth; switching it flips the API prefix and resets the view. */
  backend: Backend
  setBackend: (backend: Backend) => void
  /** Scene mode: 'physical' (3D rooms/racks) or 'logical' (topology graph). */
  viewMode: ViewMode
  setViewMode: (mode: ViewMode) => void
  /** Logical view: layers to hide in the topology graph. 'end' hides end devices. */
  hiddenLogical: Set<LogicalLayer | 'end'>
  toggleHiddenLogical: (layer: LogicalLayer | 'end') => void
  /** Unhide specific logical layers without disturbing other hidden layers. */
  unhideLogicalLayers: (layers: readonly LogicalLayer[]) => void
  /** Logical site view: active VRF/VNI/VLAN/ESI/protocol/faults highlight filter; null when off. */
  fabricHighlight: FabricHighlightFilter
  setFabricHighlight: (filter: FabricHighlightFilter) => void
  /** Logical site view layout for fabric sites (Board / Split Clos / VRF Matrix / Swimlanes). */
  fabricViewMode: FabricViewMode
  setFabricViewMode: (mode: FabricViewMode) => void
  /** Board view: which plane colours the leaf-to-spine links. */
  fabricPlane: FabricPlane
  setFabricPlane: (plane: FabricPlane) => void
  /** Board view: hide racks without fabric devices. */
  hideNonFabricRacks: boolean
  toggleHideNonFabricRacks: () => void
  /** Swimlanes view: enabled protocol lanes. */
  swimlaneLayers: Set<SwimlaneLayer>
  toggleSwimlaneLayer: (layer: SwimlaneLayer) => void
  /** World-map live rates (heat colours, beads, arrows) switched off from the Layers panel. */
  liveHidden: boolean
  /** Pick a link mode until reload or logout. */
  setLinkMode: (mode: LinkMode) => void
  /** World-map link labels show the IS-IS metric instead of the live rate. */
  metricShown: boolean
  /** World-map backbone link reliability overlay (mutually exclusive with metricShown). */
  reliabilityShown: boolean
  /** Time window for backbone link reliability summary and detail views. */
  reliabilityWindow: ReliabilityWindow
  setReliabilityWindow: (w: ReliabilityWindow) => void
  /** World-map BGP peering/transit/scrubbing external overlay (off by default). */
  bgpVisible: boolean
  toggleBgpVisible: () => void
  /** World-map BGP categories currently hidden when bgpVisible is on. */
  hiddenBgpCategories: Set<BgpCategory>
  toggleBgpCategories: (cats: readonly BgpCategory[]) => void
  /** Turn BGP overlay on and ensure a specific category is visible (used by Alarms zoom). */
  revealBgpCategory: (category: BgpCategory) => void
  /** World-map right-hand Alarms & Issues panel: expanded or collapsed chip. */
  alarmsPanelOpen: boolean
  toggleAlarmsPanel: () => void
  /** Whether the right-hand docked External Traffic panel is expanded (default true; collapses to a live pill). */
  bgpExternalPanelOpen: boolean
  toggleBgpExternalPanel: () => void
  /** Alarm currently focused on the world map via Zoom (draws focus halo without opening a drawer). */
  focusedAlarmId: string | null
  setFocusedAlarmId: (id: string | null) => void
  /** Selected BGP external stub shown in the detail drawer (null when closed). */
  selectedBgpStubId: string | null
  selectBgpStub: (id: string | null) => void
  /** Selected internal backbone/circuit map link shown in the detail drawer (null when closed). */
  selectedLinkKey: string | null
  selectLinkKey: (key: string | null) => void
  /** Multi-selected world-map links in pick order (deduped); `selectedLinkKey` is always the last one. */
  selectedLinkKeys: readonly string[]
  setSelectedLinkKeys: (keys: readonly string[]) => void
  level: ViewLevel
  selectedSiteName: string | null
  selectedRackId: string | null
  selectedDeviceId: string | null
  /**
   * In-flight request to zoom to a searched device. Set by focusDevice; an
   * effect in App consumes it once the target site's detail has loaded (the
   * rack/device only exist then). Manual navigation clears it.
   */
  pendingDeviceFocus: DeviceFocusTarget | null
  /** Last map position, restored when zooming back out of a site. */
  mapView: MapView | null
  zoomToSite: (siteName: string) => void
  zoomToRack: (rackId: string) => void
  zoomToMap: () => void
  applyNavRoute: (route: NavRoute) => void
  selectDevice: (deviceId: string | null) => void
  /** Begin staged navigation to a device: site → (await load) → rack → select. */
  focusDevice: (target: DeviceFocusTarget) => void
  /** Drop an in-flight device focus (once consumed, or on manual navigation). */
  clearPendingFocus: () => void
  /**
   * While true, handleCameraSignals ignores the camera so the distance-driven
   * nav machine can't fire mid programmatic fly. focusDevice sets it; an App
   * timer resumes it once the camera has settled. A cross-level focus fly passes
   * through far distances that would otherwise trip exitToSite/exitToMap.
   */
  navSuppressed: boolean
  setNavSuppressed: (suppressed: boolean) => void
  setMapView: (view: MapView) => void
  /** Rack view: render server↔leaf/OOB connectivity lines. */
  connectivityVisible: boolean
  toggleConnectivity: () => void
  /** Rack view power overlay: PDU rails + A/B power cords. */
  powerVisible: boolean
  togglePower: () => void
  /** Datacenter power view: render 3D A/B PDU strips and panel nodes alongside live load. */
  sitePowerFeedsVisible: boolean
  toggleSitePowerFeeds: () => void
  /** Power-chain root: a clicked panel/feed whose fed racks + devices are highlighted; null = none. */
  selectedPowerSource: PowerSource | null
  setPowerSource: (source: PowerSource | null) => void
  /** Site view: render labelled inter-DC circuit links radiating toward peer sites. */
  dcLinksVisible: boolean
  toggleDcLinks: () => void
  /** Site view: render overhead internal inter-rack cable trays / corridor busways. */
  internalLinksVisible: boolean
  toggleInternalLinks: () => void
  /** Site view camera preset: 'iso' (3/4 default), 'top', 'front', 'side'. */
  siteView: SiteView
  setSiteView: (view: SiteView) => void
  /** Site view traffic/thermal lens: 'all', 'dc', 'internal', or 'thermal' (3D plumes). */
  siteLens: SiteLens
  setSiteLens: (lens: SiteLens) => void
  /** Datacenter thermal heatmap sensor mode: 'ambient' (inlet proxy) or 'peak' (silicon max). */
  thermalMetric: ThermalMetric
  setThermalMetric: (metric: ThermalMetric) => void
  /** Datacenter thermal heatmap color scale: 'ashrae' (fixed) or 'relative' (site min..max). */
  thermalScale: ThermalScale
  setThermalScale: (scale: ThermalScale) => void
  /** Hot-zone cluster focused in 3D datacenter thermal view (dims unrelated racks); null = none. */
  focusedThermalZoneId: string | null
  setFocusedThermalZoneId: (id: string | null) => void
  /** Toggle datacenter Thermal lens without mutating Rack View colorMode. */
  toggleSiteThermal: () => void
  /** Datacenter power heatmap color scale: 'fixed' (0-10 kW) or 'relative' (site min..max). */
  powerScale: PowerScale
  setPowerScale: (scale: PowerScale) => void
  /** Focused DC room/location in 3D datacenter power view (dims other rooms); null = none. */
  focusedPowerRoom: string | null
  setFocusedPowerRoom: (room: string | null) => void
  /** Toggle datacenter Power lens cleanly (mutually exclusive with Thermal). */
  toggleSitePower: (currentlyActive?: boolean) => void
  /** Whether the right-hand SiteLivePanel drawer is expanded in physical site view. */
  sitePanelOpen: boolean
  toggleSitePanel: () => void
  /** Rack currently under the pointer in the 3D site hall or SiteLivePanel (bidirectional sync). */
  hoveredRackId: string | null
  setHoveredRack: (rackId: string | null) => void
  /** Site link key currently hovered in 3D or SiteLivePanel (dc:<peer>, cor:<a|b>, int:<a|b>, bgp:<id>). */
  hoveredSiteLinkKey: string | null
  setHoveredSiteLink: (key: string | null) => void
  /** Selected internal rack-to-rack trunk or corridor inspected inline in SiteLivePanel. */
  selectedSiteInternalKey: string | null
  selectSiteInternalLink: (key: string | null) => void
  /** Rack view camera preset: 'iso' (3/4 default), 'front', 'rear', 'left', 'right'. */
  rackView: RackView
  setRackView: (view: RackView) => void
  toggleRackView: () => void
  /** Camera distance from the site center (m) while at site level; null otherwise. Drives rack-label LOD. */
  siteViewDistance: number | null
  setSiteViewDistance: (distance: number | null) => void
  /** Device under the pointer in the rack view (drives cable highlighting). */
  hoveredDeviceId: string | null
  setHoveredDevice: (deviceId: string | null) => void
  /** Cable under the pointer in the 3D rack or RackLivePanel (bidirectional sync). */
  hoveredCableId: string | null
  setHoveredCable: (cableId: string | null) => void
  /** Whether the right-hand RackLivePanel drawer is expanded in rack view. */
  rackPanelOpen: boolean
  toggleRackPanel: () => void
  /** Room view: NetBox role names to highlight (per-device markers + rack dimming). Empty = off. */
  highlightedRoles: Set<string>
  toggleHighlightedRole: (name: string) => void
  clearHighlightedRoles: () => void
  /** Active "color by" dimension (unified Layers panel; single-select). 'none' = default box colors. */
  colorMode: ColorMode
  setColorMode: (mode: ColorMode) => void
  /** Status filter (rack view): device statuses to hide. Empty = show all. */
  hiddenStatuses: Set<string>
  toggleHiddenStatus: (status: string) => void
  /** Cable coloring (rack and site view): by physical medium (default), by interface line rate (rack view only), or by live gNMI utilisation. */
  cableColorMode: CableColorMode
  /** True once the user explicitly picked a cable color mode; false lets rack view default to 'live' when telemetry is available. */
  cableColorUserSet: boolean
  setCableColorMode: (mode: CableColorMode) => void
  /** Rack view: render each device's primary IP as a label. */
  ipLabelsVisible: boolean
  toggleIpLabels: () => void
  /** Specs heatmap: recolor devices (rack) and racks (room) by this metric; null = off. */
  specsHeatmapMetric: SpecMetric | null
  setSpecsMetric: (metric: SpecMetric | null) => void
  /** Left sites-menu (sites grouped by region): open or collapsed. Persisted. */
  sitesMenuOpen: boolean
  toggleSitesMenu: () => void
  /** Set sitesMenuOpen explicitly; pass persist=false for transient editor collapse. */
  setSitesMenuOpen: (open: boolean, persist?: boolean) => void
  /** Clear session-scoped navigation, selection, and view state on logout/expiry. */
  resetSession: () => void
  /** Leaflet zoomend/moveend feed: candidate site near the view center, if any. */
  handleMapSignals: (zoom: number, site: { name: string; lat: number; lng: number } | null) => void
  /** CameraControls feed at site/rack level; span sizes the exit thresholds. */
  handleCameraSignals: (
    distToSite: number | null,
    distToRack: number | null,
    nearestRackId: string | null,
    siteSpan?: number | null,
  ) => void
}

// Inlined (not ALL_SWIMLANE_LAYERS): fabricPlane imports the store at runtime, so a value import would be circular.
const DEFAULT_SWIMLANE_LAYERS: readonly SwimlaneLayer[] = ['isis', 'ospf', 'evpnBgp', 'borderBgp', 'vxlan']
/** Fabric layout state a session reset, a non-logical view or the map returns to. */
const fabricViewDefaults = () => ({
  fabricViewMode: 'board' as const,
  fabricPlane: 'underlay' as const,
  hideNonFabricRacks: false,
  swimlaneLayers: new Set<SwimlaneLayer>(DEFAULT_SWIMLANE_LAYERS),
})

/** Shared empty selection so clearing never hands subscribers a fresh array. */
const NO_LINK_KEYS: readonly string[] = []

// Hysteresis machine lives outside React state — stepping it must not re-render.
let navMachine = initialNavMachine()

export function resolveInitialSitesMenuOpen(): boolean {
  const win = typeof window !== 'undefined' ? window : undefined
  const compact = win !== undefined && isCompactViewport(win.innerWidth)
  // On compact viewports, start closed unless the user explicitly saved a choice.
  const desktopDefault = compact ? hasSitesMenuChoice() && loadSitesMenuOpen() : loadSitesMenuOpen()
  return initialPanelOpenOnViewport(desktopDefault, readIsMobile(win))
}

export function resolveInitialAlarmsPanelOpen(): boolean {
  const win = typeof window !== 'undefined' ? window : undefined
  const compact = win !== undefined && isCompactViewport(win.innerWidth)
  return initialPanelOpenOnViewport(!compact, readIsMobile(win))
}

export const useAppStore = create<AppState>((set, get) => ({
  activeTrace: null,
  setTrace: (path) => set({ activeTrace: path }),
  clearTrace: () => set({ activeTrace: null }),
  backend: 'netbox',
  setBackend: (backend) => {
    if (backend === get().backend) return
    // A site/rack selected against one backend need not exist in the other, so
    // return to the map. zoomToMap also clears overlays/selection cleanly.
    get().zoomToMap()
    set({ backend, viewMode: 'physical' })
  },
  resetSession: () => {
    navMachine = initialNavMachine()
    get().zoomToMap()
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/')
    }
    set({
      backend: 'netbox',
      viewMode: 'physical',
      hiddenLogical: new Set<LogicalLayer | 'end'>(),
      ...linkModeFlags('traffic'),
      reliabilityWindow: '30d',
      bgpVisible: false,
      hiddenBgpCategories: new Set<BgpCategory>(),
      bgpExternalPanelOpen: true,
      focusedAlarmId: null,
      selectedBgpStubId: null,
      selectedLinkKey: null,
      selectedLinkKeys: NO_LINK_KEYS,
      selectedSiteInternalKey: null,
      pendingDeviceFocus: null,
      activeTrace: null,
      mapView: null,
      fabricHighlight: null,
      ...fabricViewDefaults(),
    })
  },
  viewMode: 'physical',
  setViewMode: (mode) => {
    if (mode === get().viewMode) return
    const { level } = get()
    // Reset the nav machine so zoom gestures don't cause spurious transitions.
    // If already at site level, arm the exit so zoom-out-to-map still works.
    navMachine = { ...initialNavMachine(), exitSiteArmed: level === 'site' }
    const onMap = level === 'map'
    set({
      viewMode: mode,
      selectedDeviceId: null,
      // Keep world-map link/BGP inspection & alarm focus across Physical ↔ Logical toggles
      // (App.tsx resolves routed `#cid` keys to logical edge keys and back).
      ...(onMap ? {} : { selectedLinkKey: null, selectedLinkKeys: NO_LINK_KEYS, selectedBgpStubId: null, focusedAlarmId: null }),
      focusedThermalZoneId: null,
      selectedSiteInternalKey: null,
      hoveredRackId: null,
      hoveredSiteLinkKey: null,
      activeTrace: null,
      navSuppressed: true,
      ...(mode !== 'logical'
        ? {
            fabricHighlight: null,
            ...fabricViewDefaults(),
          }
        : {}),
    })
  },
  hiddenLogical: new Set<LogicalLayer | 'end'>(),
  fabricHighlight: null,
  setFabricHighlight: (filter) => set({ fabricHighlight: filter }),
  fabricViewMode: 'board',
  setFabricViewMode: (mode) => set({ fabricViewMode: mode }),
  fabricPlane: 'underlay',
  setFabricPlane: (plane) => set({ fabricPlane: plane }),
  hideNonFabricRacks: false,
  toggleHideNonFabricRacks: () => set((s) => ({ hideNonFabricRacks: !s.hideNonFabricRacks })),
  swimlaneLayers: new Set<SwimlaneLayer>(DEFAULT_SWIMLANE_LAYERS),
  toggleSwimlaneLayer: (layer) =>
    set((s) => {
      const next = new Set(s.swimlaneLayers)
      if (!next.delete(layer)) next.add(layer)
      return { swimlaneLayers: next }
    }),
  ...linkModeFlags('traffic'),
  setLinkMode: (mode) => set(linkModeFlags(mode)),
  reliabilityWindow: loadReliabilityWindow(),
  setReliabilityWindow: (w) => {
    saveReliabilityWindow(w)
    set({ reliabilityWindow: w })
  },
  bgpVisible: false,
  toggleBgpVisible: () =>
    set((s) => (s.bgpVisible ? { bgpVisible: false, selectedBgpStubId: null } : { bgpVisible: true })),
  hiddenBgpCategories: new Set<BgpCategory>(),
  toggleBgpCategories: (cats) =>
    set((s) => {
      const next = new Set(s.hiddenBgpCategories)
      const allHidden = cats.every((c) => next.has(c))
      for (const c of cats) {
        if (allHidden) next.delete(c)
        else next.add(c)
      }
      return { hiddenBgpCategories: next }
    }),
  revealBgpCategory: (category) =>
    set((s) => {
      const next = new Set(s.hiddenBgpCategories)
      next.delete(category)
      return { bgpVisible: true, hiddenBgpCategories: next }
    }),
  alarmsPanelOpen: resolveInitialAlarmsPanelOpen(),
  toggleAlarmsPanel: () => set((s) => ({ alarmsPanelOpen: !s.alarmsPanelOpen })),
  bgpExternalPanelOpen: true,
  toggleBgpExternalPanel: () => set((s) => ({ bgpExternalPanelOpen: !s.bgpExternalPanelOpen })),
  focusedAlarmId: null,
  setFocusedAlarmId: (id) => set({ focusedAlarmId: id }),
  selectedBgpStubId: null,
  selectBgpStub: (id) =>
    set((s) => ({
      selectedBgpStubId: id,
      selectedLinkKey: id ? null : s.selectedLinkKey,
      selectedLinkKeys: id ? NO_LINK_KEYS : s.selectedLinkKeys,
      selectedSiteInternalKey: id ? null : s.selectedSiteInternalKey,
      focusedAlarmId: null,
    })),
  selectedLinkKey: null,
  selectLinkKey: (key) => get().setSelectedLinkKeys(key ? [key] : NO_LINK_KEYS),
  selectedLinkKeys: NO_LINK_KEYS,
  setSelectedLinkKeys: (keys) =>
    set((s) => {
      const unique = keys.length ? [...new Set(keys)] : NO_LINK_KEYS
      const any = unique.length > 0
      return {
        selectedLinkKeys: unique,
        selectedLinkKey: unique.at(-1) ?? null,
        selectedBgpStubId: any ? null : s.selectedBgpStubId,
        selectedSiteInternalKey: any ? null : s.selectedSiteInternalKey,
        focusedAlarmId: null,
      }
    }),
  toggleHiddenLogical: (layer) =>
    set((s) => {
      const next = new Set(s.hiddenLogical)
      if (next.has(layer)) next.delete(layer)
      else next.add(layer)
      return { hiddenLogical: next }
    }),
  unhideLogicalLayers: (layers) =>
    set((s) => {
      let changed = false
      const next = new Set(s.hiddenLogical)
      for (const l of layers) {
        if (next.delete(l)) changed = true
      }
      return changed ? { hiddenLogical: next } : s
    }),
  level: 'map',
  selectedSiteName: null,
  selectedRackId: null,
  selectedDeviceId: null,
  pendingDeviceFocus: null,
  mapView: null,
  zoomToSite: (siteName) => {
    // Arm the site exit on entry so zoom-out-to-map is always reachable. The
    // nav-machine actions do this for zoom-driven entry; this also covers the
    // click paths (map-marker click) that bypass the machine. See navigation.ts.
    navMachine = { ...navMachine, exitSiteArmed: true }
    set((s) => ({
      level: 'site',
      selectedSiteName: siteName,
      selectedRackId: null,
      selectedDeviceId: null,
      selectedBgpStubId: null,
      selectedLinkKey: null,
      selectedLinkKeys: NO_LINK_KEYS,
      focusedAlarmId: null,
      focusedThermalZoneId: null,
      selectedSiteInternalKey: null,
      // A user-initiated site jump cancels any in-flight device focus. focusDevice
      // sets pendingDeviceFocus *after* calling this, so its own focus survives.
      pendingDeviceFocus: null,
      rackView: 'iso',
      hoveredCableId: null,
      hoveredRackId: null,
      hoveredSiteLinkKey: null,
      siteViewDistance: null,
      // Same stale-signal gap as zoomToRack: the camera may still sit next to a
      // rack when the level flips to 'site', and an onChange before the fly
      // starts would re-enter that rack. Suppress until the fly settles.
      navSuppressed: true,
      // Keep the legend selection & site camera/lens when bouncing back to the same room (rack->site
      // exit reuses this action); reset when entering a different site.
      highlightedRoles: siteName === s.selectedSiteName ? s.highlightedRoles : new Set<string>(),
      activeTrace: siteName === s.selectedSiteName ? s.activeTrace : null,
      siteView: siteName === s.selectedSiteName ? s.siteView : 'iso',
      siteLens: siteName === s.selectedSiteName ? s.siteLens : 'all',
      focusedPowerRoom: siteName === s.selectedSiteName ? s.focusedPowerRoom : null,
      selectedPowerSource: siteName === s.selectedSiteName ? s.selectedPowerSource : null,
      sitePowerFeedsVisible: siteName === s.selectedSiteName ? s.sitePowerFeedsVisible : true,
      fabricHighlight: siteName === s.selectedSiteName ? s.fabricHighlight : null,
    }))
  },
  zoomToRack: (rackId) => {
    // Arm the rack exit on entry (covers rack-click entry that bypasses the
    // nav machine) so zoom-out-to-room is always reachable. See navigation.ts.
    navMachine = { ...navMachine, exitRackArmed: true, enterRackArmed: false }
    // activeTrace survives rack hops — it's site-scoped, and following a traced
    // path rack-to-rack is exactly how the trace UI navigates.
    // navSuppressed: the exit above is armed while the camera still sits at SITE
    // distance; CameraRig only suppresses signals once its fly effect runs, so a
    // damping onChange in that gap would fire exitToSite and undo the click
    // ("clicking a rack sometimes does nothing"). Suppress synchronously here;
    // App's watchdog resumes the machine after the fly settles.
    set({
      level: 'rack',
      selectedRackId: rackId,
      selectedDeviceId: null,
      rackView: 'iso',
      hoveredCableId: null,
      hoveredRackId: null,
      hoveredSiteLinkKey: null,
      selectedSiteInternalKey: null,
      selectedLinkKey: null,
      selectedLinkKeys: NO_LINK_KEYS,
      selectedBgpStubId: null,
      focusedAlarmId: null,
      focusedThermalZoneId: null,
      focusedPowerRoom: null,
      selectedPowerSource: null,
      pendingDeviceFocus: null,
      navSuppressed: true,
      fabricHighlight: null,
    })
  },
  zoomToMap: () =>
    set({
      level: 'map',
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
      selectedBgpStubId: null,
      selectedLinkKey: null,
      selectedLinkKeys: NO_LINK_KEYS,
      focusedAlarmId: null,
      focusedThermalZoneId: null,
      focusedPowerRoom: null,
      selectedSiteInternalKey: null,
      pendingDeviceFocus: null,
      navSuppressed: false,
      siteViewDistance: null,
      siteView: 'iso',
      siteLens: 'all',
      thermalMetric: 'ambient',
      thermalScale: 'ashrae',
      powerScale: 'fixed',
      highlightedRoles: new Set<string>(),
      powerVisible: false,
      sitePowerFeedsVisible: true,
      selectedPowerSource: null,
      specsHeatmapMetric: null,
      colorMode: 'none',
      hiddenStatuses: new Set<string>(),
      cableColorMode: 'medium',
      cableColorUserSet: false,
      ipLabelsVisible: false,
      activeTrace: null,
      hoveredDeviceId: null,
      hoveredCableId: null,
      hoveredRackId: null,
      hoveredSiteLinkKey: null,
      fabricHighlight: null,
      ...fabricViewDefaults(),
    }),
  applyNavRoute: (route) => {
    navMachine = {
      ...initialNavMachine(),
      exitSiteArmed: route.level !== 'map',
      exitRackArmed: route.level === 'rack',
    }
    set((s) => {
      const leavingSite = route.level === 'map' || route.selectedSiteName !== s.selectedSiteName
      return {
        level: route.level,
        viewMode: route.viewMode,
        selectedSiteName: route.selectedSiteName,
        selectedRackId: route.selectedRackId,
        selectedDeviceId: route.selectedDeviceId,
        navSuppressed: route.level !== 'map',
        pendingDeviceFocus: null,
        activeTrace: null,
        hoveredDeviceId: null,
        hoveredCableId: null,
        hoveredRackId: null,
        hoveredSiteLinkKey: null,
        selectedBgpStubId: null,
        selectedLinkKey: null,
        selectedLinkKeys: NO_LINK_KEYS,
        selectedSiteInternalKey: null,
        focusedAlarmId: null,
        focusedThermalZoneId: null,
        focusedPowerRoom: null,
        selectedPowerSource: null,
        rackView: 'iso',
        siteViewDistance: null,
        ...(leavingSite
          ? {
              highlightedRoles: new Set<string>(),
              siteView: 'iso' as const,
              siteLens: 'all' as const,
              sitePowerFeedsVisible: true,
              fabricHighlight: null,
            }
          : {}),
        ...(route.level === 'map' || route.viewMode !== 'logical'
          ? {
              fabricHighlight: null,
              ...fabricViewDefaults(),
            }
          : {}),
      }
    })
  },
  selectDevice: (deviceId) => set({ selectedDeviceId: deviceId, activeTrace: deviceId ? get().activeTrace : null }),
  focusDevice: (target) => {
    const { level, selectedSiteName } = get()
    // From the map, or when the device lives in another site, fly to its site
    // first; the App effect finishes the hop (rack + select) once it loads. When
    // already viewing that site, stay put — the effect resolves it immediately.
    if (level === 'map' || selectedSiteName !== target.siteName) get().zoomToSite(target.siteName)
    // Suppress the distance-driven nav machine for the whole programmatic fly:
    // a map/site → rack hop sweeps through far distances that would otherwise
    // trip exitToSite/exitToMap. An App timer resumes it once the camera settles.
    set({ pendingDeviceFocus: target, navSuppressed: true })
  },
  clearPendingFocus: () => set({ pendingDeviceFocus: null }),
  navSuppressed: false,
  setNavSuppressed: (suppressed) => set({ navSuppressed: suppressed }),
  setMapView: (view) => set({ mapView: view }),
  connectivityVisible: true,
  toggleConnectivity: () => set({ connectivityVisible: !get().connectivityVisible }),
  powerVisible: false,
  togglePower: () => set((s) => ({ powerVisible: !s.powerVisible })),
  sitePowerFeedsVisible: true,
  toggleSitePowerFeeds: () =>
    set((s) =>
      s.sitePowerFeedsVisible
        ? { sitePowerFeedsVisible: false, selectedPowerSource: null }
        : { sitePowerFeedsVisible: true },
    ),
  selectedPowerSource: null,
  setPowerSource: (source) =>
    set((s) => ({
      selectedPowerSource: source,
      focusedPowerRoom: source !== null ? null : s.focusedPowerRoom,
    })),
  dcLinksVisible: true,
  toggleDcLinks: () => set({ dcLinksVisible: !get().dcLinksVisible }),
  internalLinksVisible: true,
  toggleInternalLinks: () => set({ internalLinksVisible: !get().internalLinksVisible }),
  siteView: 'iso',
  setSiteView: (view) => set({ siteView: view }),
  siteLens: 'all',
  setSiteLens: (lens) =>
    set((s) => ({
      siteLens: lens,
      focusedThermalZoneId: null,
      focusedPowerRoom: null,
      ...(lens !== 'power' ? { selectedPowerSource: null } : {}),
      ...(lens !== 'thermal' && s.colorMode === 'thermal' ? { colorMode: 'none' as const } : {}),
      ...(lens !== 'power' && s.colorMode === 'livePower' ? { colorMode: 'none' as const } : {}),
    })),
  thermalMetric: 'ambient',
  setThermalMetric: (metric) => set({ thermalMetric: metric, focusedThermalZoneId: null }),
  thermalScale: 'ashrae',
  setThermalScale: (scale) => set({ thermalScale: scale, focusedThermalZoneId: null }),
  focusedThermalZoneId: null,
  setFocusedThermalZoneId: (id) => set({ focusedThermalZoneId: id }),
  toggleSiteThermal: () =>
    set((s) => {
      const turningOff = s.siteLens === 'thermal' || s.colorMode === 'thermal'
      return turningOff
        ? {
            siteLens: 'all' as const,
            focusedThermalZoneId: null,
            ...(s.colorMode === 'thermal' ? { colorMode: 'none' as const } : {}),
          }
        : {
            siteLens: 'thermal' as const,
            focusedThermalZoneId: null,
            focusedPowerRoom: null,
            selectedPowerSource: null,
            ...(s.colorMode === 'livePower' ? { colorMode: 'none' as const } : {}),
          }
    }),
  powerScale: 'fixed',
  setPowerScale: (scale) => set({ powerScale: scale }),
  focusedPowerRoom: null,
  setFocusedPowerRoom: (room) =>
    set((s) => ({
      focusedPowerRoom: room,
      selectedPowerSource: room !== null ? null : s.selectedPowerSource,
    })),
  toggleSitePower: (currentlyActive) =>
    set((s) => {
      const turningOff = currentlyActive ?? (s.siteLens === 'power' || s.colorMode === 'livePower')
      return turningOff
        ? {
            siteLens: 'all' as const,
            focusedPowerRoom: null,
            selectedPowerSource: null,
            ...(s.colorMode === 'livePower' ? { colorMode: 'none' as const } : {}),
          }
        : {
            siteLens: 'power' as const,
            focusedPowerRoom: null,
            focusedThermalZoneId: null,
            selectedPowerSource: null,
            ...(s.colorMode === 'thermal' ? { colorMode: 'none' as const } : {}),
          }
    }),
  sitePanelOpen: true,
  toggleSitePanel: () => set((s) => ({ sitePanelOpen: !s.sitePanelOpen })),
  hoveredRackId: null,
  setHoveredRack: (rackId) => set({ hoveredRackId: rackId }),
  hoveredSiteLinkKey: null,
  setHoveredSiteLink: (key) => set({ hoveredSiteLinkKey: key }),
  selectedSiteInternalKey: null,
  selectSiteInternalLink: (key) =>
    set((s) => ({
      selectedSiteInternalKey: key,
      selectedLinkKey: key ? null : s.selectedLinkKey,
      selectedLinkKeys: key ? NO_LINK_KEYS : s.selectedLinkKeys,
      selectedBgpStubId: key ? null : s.selectedBgpStubId,
    })),
  rackView: 'iso',
  setRackView: (view) => set({ rackView: view }),
  toggleRackView: () => set({ rackView: get().rackView === 'rear' ? 'front' : 'rear' }),
  siteViewDistance: null,
  setSiteViewDistance: (distance) => set({ siteViewDistance: distance }),
  hoveredDeviceId: null,
  setHoveredDevice: (deviceId) => set({ hoveredDeviceId: deviceId }),
  hoveredCableId: null,
  setHoveredCable: (cableId) => set({ hoveredCableId: cableId }),
  rackPanelOpen: true,
  toggleRackPanel: () => set((s) => ({ rackPanelOpen: !s.rackPanelOpen })),
  highlightedRoles: new Set<string>(),
  toggleHighlightedRole: (name) =>
    set((s) => {
      const next = new Set(s.highlightedRoles)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return { highlightedRoles: next }
    }),
  clearHighlightedRoles: () => set({ highlightedRoles: new Set<string>() }),
  colorMode: 'none',
  setColorMode: (mode) =>
    set((s) => ({
      colorMode: mode,
      ...(mode !== 'thermal' && s.siteLens === 'thermal'
        ? { siteLens: 'all' as const, focusedThermalZoneId: null }
        : {}),
      ...(mode !== 'livePower' && (s.siteLens === 'power' || s.colorMode === 'livePower')
        ? {
            ...(s.siteLens === 'power' ? { siteLens: 'all' as const } : {}),
            focusedPowerRoom: null,
            selectedPowerSource: null,
          }
        : {}),
    })),
  hiddenStatuses: new Set<string>(),
  toggleHiddenStatus: (status) =>
    set((s) => {
      const next = new Set(s.hiddenStatuses)
      if (next.has(status)) next.delete(status)
      else next.add(status)
      return { hiddenStatuses: next }
    }),
  cableColorMode: 'medium',
  cableColorUserSet: false,
  setCableColorMode: (mode) => set({ cableColorMode: mode, cableColorUserSet: true }),
  ipLabelsVisible: false,
  toggleIpLabels: () => set((s) => ({ ipLabelsVisible: !s.ipLabelsVisible })),
  specsHeatmapMetric: null,
  setSpecsMetric: (metric) => set({ specsHeatmapMetric: metric }),
  sitesMenuOpen: resolveInitialSitesMenuOpen(),
  toggleSitesMenu: () => {
    const next = !get().sitesMenuOpen
    saveSitesMenuOpen(next)
    set({ sitesMenuOpen: next })
  },
  setSitesMenuOpen: (open, persist = true) => {
    if (persist) saveSitesMenuOpen(open)
    set({ sitesMenuOpen: open })
  },

  handleMapSignals: (zoom, site) => {
    const { level, zoomToSite, setMapView } = get()
    if (level !== 'map') return
    // NOTE: The caller (MapNavWatcher) receives the effective `logical` flag from MapLayer
    // and does NOT call this when logical mode is active. The raw viewMode check here is
    // removed to avoid the NAPALM-only dead end where physical map is shown but the guard
    // blocks zoom-to-site. The MapNavWatcher is the single gatekeeper now.
    const r = stepNavigation(
      navMachine,
      { level: 'map', mapZoom: zoom, siteUnderCenter: site?.name ?? null },
      DEFAULT_THRESHOLDS,
    )
    navMachine = r.machine
    if (r.action?.type === 'enterSite' && site) {
      setMapView({ center: [site.lat, site.lng], zoom: MAP_RETURN_ZOOM })
      zoomToSite(site.name)
    }
  },

  handleCameraSignals: (distToSite, distToRack, nearestRackId, siteSpan = null) => {
    const { level, selectedSiteName, zoomToSite, zoomToRack, zoomToMap, navSuppressed, viewMode } = get()
    if (level === 'map') return
    // Logical mode at site level: orbit the topology graph, never zoom-enter a rack.
    // Rack level (reached via device search) still allows exitToSite.
    if (viewMode === 'logical' && level === 'site') return
    // record camera distance only at site level — drives rack-label LOD; a passive
    // reading, so it records even while the nav machine is suppressed below
    if (level === 'site') set({ siteViewDistance: distToSite })
    // A programmatic fly (level change or zoom-to-device) is in flight: ignore the
    // camera so the machine can't bounce levels on a mid-flight far-distance reading.
    if (navSuppressed) return
    const r = stepNavigation(
      navMachine,
      {
        level,
        cameraDistToSite: distToSite,
        cameraDistToRack: distToRack,
        nearestRackId,
      },
      thresholdsForSpan(siteSpan),
    )
    navMachine = r.machine
    if (!r.action) return
    if (r.action.type === 'exitToMap') zoomToMap()
    else if (r.action.type === 'enterRack') zoomToRack(r.action.rackId)
    else if (r.action.type === 'exitToSite' && selectedSiteName) zoomToSite(selectedSiteName)
  },
}))

// dev-only handle for driving/inspecting navigation from the console and tests
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__appStore = useAppStore
}
