import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  backboneDrawGraph,
  buildMapAlarms,
  computeLinkBounds,
  type BackboneLinkReliability,
  type LogicalLayer,
  type MapAlarm,
  type WanOutageRecord,
} from '@net3d/shared'
import { MapLayer, type MapFocusRequest } from './map/MapLayer'
import { logicalLines, nodeAnchors, resolveSelectedLinkKey, resolveSelectedLines, toggleKey, trimmedLines, type ArcLine } from './map/arcLines'
import { filterVisibleBgpStubs, resolveMapRightDock } from './map/bgpStubs'
import { useBgpStubSessions, useBgpTelemetry } from './hooks/useBgpTelemetry'
import { useBgpLiveBuffer } from './hooks/useBgpExternalHistory'
import type { LldpDiscovery } from './hooks/useLldpDiscovery'
import { useCapabilities } from './hooks/useCapabilities'
import { useCircuitTelemetryState } from './hooks/useCircuitTelemetry'
import { resolveDeviceAlarmInspect, useFleetAlarms } from './hooks/useFleetAlarms'
import { useLinkReliability } from './hooks/useLinkReliability'
import { resolveWanOutageMapAlarm, useWanOutages } from './hooks/useWanOutages'
import {
  LazyBgpDetailPanel,
  LazyBgpExternalPanel,
  LazyLinkDetailPanel,
  LazyMultiLinkPanel,
  LazySiteWorkspace,
  LazyStatusPage,
  LazyWanDownDashboard,
  preloadSiteDiagram,
  preloadSiteScene,
} from './scene/lazySiteScene'
import { chunkForSwitchHover } from './lib/chunkForSwitchHover'
import { useSites } from './hooks/useSites'
import { connectionErrorMessage } from './connectionError'
import { useCircuits } from './hooks/useCircuits'
import { useCircuitRoutes } from './hooks/useCircuitRoutes'
import { useLayoutCapability } from './hooks/useSiteLayout'
import { ownedDeviceIndex, useDeviceIndex } from './hooks/useDeviceIndex'
import { useStatusSummary, useSystemStatus } from './hooks/useStatus'
import { useLiveUpdates } from './hooks/useLiveUpdates'
import { canAuthViewPhysicalMap, useAuth } from './hooks/useAuth'
import { useLogicalView } from './hooks/useLogicalTopology'
import { useInfrahubServer } from './hooks/useInfrahubServer'
import { useAppStore } from './store/useAppStore'
import type { DeviceIndexEntry } from './lib/deviceSearch'
import type { StatusTab } from './components/StatusPage'
import { MapAlarmsPanel, missingTelemetryParts, type TelemetryFeedStatus } from './components/MapAlarmsPanel'
import { SitesMenu, SITES_MENU_WIDTH, SITES_MENU_COLLAPSED_OFFSET } from './components/SitesMenu'
import { SiteSearch } from './components/SiteSearch'
import { DeviceSearch } from './components/DeviceSearch'
import { SourceSwitch, sourceSwitchVisible } from './components/SourceSwitch'
import { StatusButton } from './components/StatusButton'
import { UserMenu } from './components/UserMenu'
import { HelpControl } from './components/HelpControl'
import { helpContext } from './help/helpModel'
import { useEditStore } from './store/useEditStore'
import { useLogicalEditStore } from './store/useLogicalEditStore'
import { useIsMobile } from './hooks/useIsMobile'
import { MapLayersMenu, MapViewBar, resolveMapViewBarRightOffset } from './components/MapViewBar'
import { MAP_RIGHT_DRAWER_TOP } from './components/detailChrome'
import { MobileBottomSheet } from './components/MobileBottomSheet'
import { MobileControlStrip } from './components/MobileControlStrip'
import { MobileSearchModal } from './components/MobileSearchModal'
import { MobileTopBar } from './components/MobileTopBar'
import { HelpPanel } from './components/HelpPanel'
import { MapLegend } from './map/MapLegend'
import { confirmLeave, guardPopState } from './lib/leaveGuard'
import { linkModeOf } from './lib/linkMode'
import { viewFlags } from './lib/logicalView'
import {
  MOBILE_HEADER_CLEARANCE,
  canLocateReliabilityLink,
  isMobileBgpExternalAvailable,
  resolveMobileOverlay,
  shouldPauseLinkReliability,
} from './lib/mobileLayout'
import { currentNavUrl, parseNavRoute, resolveHistorySyncAction, serializeNavRoute } from './lib/urlSync'
import { computeDeviceSearchLayout, resolveSearchRightClearance, SOURCE_SWITCH_WIDTH } from './lib/topBarLayout'
import { theme } from './theme'

const hudStyle: React.CSSProperties = {
  position: 'absolute',
  top: 16,
  left: 16,
  color: '#475569',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 13,
  zIndex: 20,
}

/** Empty set for unfiltered map alarm scanning. */
const NO_HIDDEN: ReadonlySet<LogicalLayer | 'end'> = new Set()

/** Stable empty array for DeviceSearch so React.memo bails out before index loads. */
const EMPTY_DEVICES: DeviceIndexEntry[] = []
const NO_LINES: readonly ArcLine[] = []
/** Stable empty set for MapLayer external BGP hover highlighting so memoized MapLayer does not churn. */
const EMPTY_STUB_IDS: ReadonlySet<string> = new Set()

/** Stable empty LLDP handle used only at map level (site level owns its own useLldpDiscovery). */
const EMPTY_LLDP: LldpDiscovery = {
  byDevice: {},
  completed: 0,
  total: 0,
  successful: 0,
  failed: 0,
  pending: 0,
  failedDeviceIds: [],
  discovering: false,
  retryFailed: async () => undefined,
}

export function App() {
  const { authEnabled, user: authUser } = useAuth()
  const canViewPhysicalMap = canAuthViewPhysicalMap(authEnabled, authUser)
  const liveUpdateStatus = useLiveUpdates()
  const { data: sites, isLoading, error } = useSites()
  const { data: circuitGroups } = useCircuits()
  const { data: routeData, status: routeStatus } = useCircuitRoutes(canViewPhysicalMap)
  const circuitRoutes = routeData?.routes
  const level = useAppStore((s) => s.level)
  const selectedSiteName = useAppStore((s) => s.selectedSiteName)
  const selectedRackId = useAppStore((s) => s.selectedRackId)
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId)
  const pendingDeviceFocus = useAppStore((s) => s.pendingDeviceFocus)
  const zoomToMap = useAppStore((s) => s.zoomToMap)
  const zoomToSite = useAppStore((s) => s.zoomToSite)
  const applyNavRoute = useAppStore((s) => s.applyNavRoute)
  const focusDevice = useAppStore((s) => s.focusDevice)
  const sitesMenuOpen = useAppStore((s) => s.sitesMenuOpen)
  const setSitesMenuOpen = useAppStore((s) => s.setSitesMenuOpen)
  const viewMode = useAppStore((s) => s.viewMode)
  const setViewMode = useAppStore((s) => s.setViewMode)
  const hiddenLogical = useAppStore((s) => s.hiddenLogical)
  const toggleHiddenLogical = useAppStore((s) => s.toggleHiddenLogical)
  const unhideLogicalLayers = useAppStore((s) => s.unhideLogicalLayers)
  const liveHidden = useAppStore((s) => s.liveHidden)
  const metricShown = useAppStore((s) => s.metricShown)
  const reliabilityShown = useAppStore((s) => s.reliabilityShown)
  const reliabilityWindow = useAppStore((s) => s.reliabilityWindow)
  const setReliabilityWindow = useAppStore((s) => s.setReliabilityWindow)
  const setLinkMode = useAppStore((s) => s.setLinkMode)
  const bgpVisible = useAppStore((s) => s.bgpVisible)
  const toggleBgpVisible = useAppStore((s) => s.toggleBgpVisible)
  const hiddenBgpCategories = useAppStore((s) => s.hiddenBgpCategories)
  const toggleBgpCategories = useAppStore((s) => s.toggleBgpCategories)
  const revealBgpCategory = useAppStore((s) => s.revealBgpCategory)
  const alarmsPanelOpen = useAppStore((s) => s.alarmsPanelOpen)
  const toggleAlarmsPanel = useAppStore((s) => s.toggleAlarmsPanel)
  const bgpExternalPanelOpen = useAppStore((s) => s.bgpExternalPanelOpen)
  const toggleBgpExternalPanel = useAppStore((s) => s.toggleBgpExternalPanel)
  const focusedAlarmId = useAppStore((s) => s.focusedAlarmId)
  const setFocusedAlarmId = useAppStore((s) => s.setFocusedAlarmId)
  const selectedBgpStubId = useAppStore((s) => s.selectedBgpStubId)
  const selectBgpStub = useAppStore((s) => s.selectBgpStub)
  const selectedLinkKey = useAppStore((s) => s.selectedLinkKey)
  const selectLinkKey = useAppStore((s) => s.selectLinkKey)
  const selectedLinkKeys = useAppStore((s) => s.selectedLinkKeys)
  const setSelectedLinkKeys = useAppStore((s) => s.setSelectedLinkKeys)
  const backend = useAppStore((s) => s.backend)
  const infrahubUp = useInfrahubServer()
  // Extra vertical offset when UserMenu sits on its own row above the left HUD stack.
  const authHudOffset = authEnabled && authUser ? 40 : 0
  // Left-stacked HUD elements clear the sites menu (open) or its ☰ button (closed).
  const leftOffset = sitesMenuOpen ? SITES_MENU_WIDTH + 16 : SITES_MENU_COLLAPSED_OFFSET
  const { canEdit: layoutCanEdit, canSave: layoutCanSave } = useLayoutCapability()
  const capabilities = useCapabilities()
  const floorEditing = useEditStore((s) => s.editModeActive)
  const logicalEditing = useLogicalEditStore((s) => s.active)
  // Recomputed from live capabilities on every change, never copied into state. Layout editing comes
  // from the same NetBox-side check as the Edit layout buttons, not from the active backend.
  const helpCtx = useMemo(
    () =>
      helpContext(
        { ...capabilities, layoutEditable: layoutCanEdit, layoutPreview: false },
        { authEnabled, canViewPhysicalMap, sourceSwitch: sourceSwitchVisible(backend, infrahubUp) },
      ),
    [capabilities, layoutCanEdit, authEnabled, canViewPhysicalMap, backend, infrahubUp],
  )
  const [urlHydrated, setUrlHydrated] = useState(false)
  const popstateRef = useRef(false)
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440))
  const [userMenuWidth, setUserMenuWidth] = useState(0)
  const isMobile = useIsMobile()
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  const [mobileLayersOpen, setMobileLayersOpen] = useState(false)
  const [mobileLegendOpen, setMobileLegendOpen] = useState(false)
  const [mobileHelpOpen, setMobileHelpOpen] = useState(false)
  const [mobileMapDock, setMobileMapDock] = useState<'none' | 'alarms' | 'bgp-external'>('none')
  const [mobileTitleRackName, setMobileTitleRackName] = useState<string | null>(null)
  const prevIsMobileRef = useRef<boolean | null>(null)

  useEffect(() => {
    if (isMobile && prevIsMobileRef.current !== true) {
      setSitesMenuOpen(false, false)
    }
    if (!isMobile && prevIsMobileRef.current === true) {
      setMobileSearchOpen(false)
      setMobileLayersOpen(false)
      setMobileLegendOpen(false)
      setMobileHelpOpen(false)
      setMobileMapDock('none')
    }
    prevIsMobileRef.current = isMobile
  }, [isMobile, setSitesMenuOpen])

  useEffect(() => {
    setMobileLayersOpen(false)
    setMobileLegendOpen(false)
    setMobileMapDock('none')
    setMobileHelpOpen(false)
  }, [level])

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Hydrate initial route once on mount and normalize non-canonical/malformed URLs.
  useEffect(() => {
    const parsed = parseNavRoute(window.location.pathname, window.location.search)
    const canonical = serializeNavRoute(parsed)
    if (currentNavUrl(window.location) !== canonical) {
      window.history.replaceState(null, '', canonical)
    }
    if (serializeNavRoute(useAppStore.getState()) !== canonical) {
      applyNavRoute(parsed)
    }
    setUrlHydrated(true)
  }, [applyNavRoute])

  // Browser Back / Forward restores route state and exits any active layout editors, asking first if edits would be lost.
  useEffect(() => {
    const onPopState = () => {
      if (!guardPopState(layoutCanSave)) return
      const parsed = parseNavRoute(window.location.pathname, window.location.search)
      const canonical = serializeNavRoute(parsed)
      if (currentNavUrl(window.location) !== canonical) {
        window.history.replaceState(null, '', canonical)
      }
      if (serializeNavRoute(useAppStore.getState()) !== canonical) {
        popstateRef.current = true
        applyNavRoute(parsed)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [applyNavRoute, layoutCanSave])

  // Sync settled navigation state to browser history without duplicating focus hops or popstate.
  useEffect(() => {
    if (!urlHydrated) return
    const isPopstate = popstateRef.current
    popstateRef.current = false
    const nextUrl = serializeNavRoute({
      level,
      viewMode,
      selectedSiteName,
      selectedRackId,
      selectedDeviceId,
    })
    const action = resolveHistorySyncAction({
      currentUrl: currentNavUrl(window.location),
      nextUrl,
      pendingDeviceFocus: Boolean(pendingDeviceFocus),
      isPopstate,
    })
    if (action === 'push') {
      window.history.pushState(null, '', nextUrl)
    }
  }, [urlHydrated, level, viewMode, selectedSiteName, selectedRackId, selectedDeviceId, pendingDeviceFocus])

  // Fall back cleanly to the map when a deep-linked site does not exist in the loaded list.
  useEffect(() => {
    if (!urlHydrated || !sites || level === 'map' || !selectedSiteName) return
    if (!sites.some((s) => s.name === selectedSiteName)) {
      const fallbackUrl = serializeNavRoute({
        level: 'map',
        viewMode,
        selectedSiteName: null,
        selectedRackId: null,
        selectedDeviceId: null,
      })
      window.history.replaceState(null, '', fallbackUrl)
      zoomToMap()
    }
  }, [urlHydrated, sites, level, selectedSiteName, viewMode, zoomToMap])

  // Global device search index (backend-agnostic; refetched per backend).
  const { data: searchIndex, isLoading: deviceIndexLoading, isError: deviceIndexError } = useDeviceIndex()
  const deviceIndex = useMemo(() => ownedDeviceIndex(searchIndex), [searchIndex])

  // System & telemetry status pill (lightweight summary always on map) + mutually exclusive
  // fullscreen StatusPage and WanDownDashboard overlays.
  const [statusOpen, setStatusOpen] = useState(false)
  const [statusTab, setStatusTab] = useState<StatusTab>('live')
  const [statusAutoRefresh, setStatusAutoRefresh] = useState(true)
  const [statusIncludeDevices, setStatusIncludeDevices] = useState(false)
  const [downDashboardOpen, setDownDashboardOpen] = useState(false)
  const overlayOpen = statusOpen || downDashboardOpen
  const statusSummaryQuery = useStatusSummary({ paused: (!isMobile && level !== 'map') || overlayOpen })
  const systemStatusQuery = useSystemStatus(statusOpen, statusAutoRefresh, statusIncludeDevices)
  const handleToggleStatusAutoRefresh = useCallback(() => setStatusAutoRefresh((v) => !v), [])
  const handleCloseStatus = useCallback(() => {
    setStatusOpen(false)
    setStatusIncludeDevices(false)
    setStatusTab('live')
  }, [])
  const handleStatusTabChange = useCallback((nextTab: StatusTab) => {
    setStatusTab(nextTab)
    if (nextTab === 'devices') setStatusIncludeDevices(true)
  }, [])
  const handleOpenDownDashboard = useCallback(() => {
    setStatusOpen(false)
    setStatusIncludeDevices(false)
    setStatusTab('live')
    setDownDashboardOpen(true)
  }, [])
  const handleCloseDownDashboard = useCallback(() => {
    setDownDashboardOpen(false)
  }, [])
  const prevStatusLevelRef = useRef(level)
  useEffect(() => {
    const levelChanged = prevStatusLevelRef.current !== level
    prevStatusLevelRef.current = level
    if ((!isMobile && level !== 'map') || levelChanged) {
      setStatusOpen(false)
      setStatusIncludeDevices(false)
      setStatusTab('live')
      setDownDashboardOpen(false)
    }
  }, [level, isMobile])
  const handleSelectSearchDevice = useCallback(
    (e: DeviceIndexEntry) => {
      if (!confirmLeave(layoutCanSave)) return
      focusDevice({ siteName: e.siteName, rackId: e.rackId, deviceId: e.id })
    },
    [focusDevice, layoutCanSave],
  )
  const handleCloseBgpStub = useCallback(() => selectBgpStub(null), [selectBgpStub])
  const handleCloseLink = useCallback(() => selectLinkKey(null), [selectLinkKey])

  const handleFocusStatusDevice = useCallback(
    (deviceName: string) => {
      const entry = deviceIndex?.devices.find((d) => d.name === deviceName)
      if (!entry) return
      handleCloseStatus()
      focusDevice({ siteName: entry.siteName, rackId: entry.rackId, deviceId: entry.id })
    },
    [deviceIndex, focusDevice, handleCloseStatus],
  )

  // Compute map-level visibility and shared polling gates via viewFlags.
  const flags = useMemo(
    () =>
      viewFlags(
        {
          viewMode,
          level,
          siteDetail: null,
          selectedDevice: null,
          editModeActive: false,
          logicalEditActive: false,
          cableColorMode: 'medium',
          dcLinksVisible: true,
          colorMode: 'role',
          physicalMapAllowed: canViewPhysicalMap,
          isMobile,
        },
        capabilities,
      ),
    [viewMode, level, capabilities, canViewPhysicalMap, isMobile],
  )
  const inScene = flags.inScene

  // Map & physical site circuit telemetry: polled via flags.poll.circuits (paused while fullscreen overlays occlude map).
  const circuitTelemetryState = useCircuitTelemetryState(flags.poll.circuits, { paused: overlayOpen })
  const circuitLive = circuitTelemetryState.live
  // External BGP peering, transit, and DDoS scrubbing stubs (map + physical site view; paused behind fullscreen overlays).
  const bgpTelemetry = useBgpTelemetry(
    (level === 'map' || (level === 'site' && !flags.logical)) && capabilities.telemetryAvailable,
    { paused: overlayOpen },
  )
  const bgpLiveSamples = useBgpLiveBuffer(
    bgpTelemetry.stubs,
    bgpTelemetry.updatedAt,
    level === 'map' && capabilities.telemetryAvailable && !overlayOpen,
  )
  // Consolidated fleet-wide device health alarms (polled only on world map; paused behind fullscreen overlays).
  const fleetAlarms = useFleetAlarms(level === 'map' && capabilities.telemetryAvailable, { paused: overlayOpen })
  // Backbone IS-IS link reliability summary (ambient on map; fastPoll when lens or StatusPage Reliability tab is open).
  const linkReliability = useLinkReliability(
    reliabilityWindow,
    capabilities.telemetryAvailable && (level === 'map' || (statusOpen && statusTab === 'reliability')),
    {
      paused: shouldPauseLinkReliability({ inScene, downDashboardOpen, statusOpen, statusTab }),
      fastPoll: reliabilityShown || (statusOpen && statusTab === 'reliability'),
    },
  )
  // Server-tracked WAN outages (stays live while WanDownDashboard is open; paused only behind StatusPage).
  const wanOutages = useWanOutages(level === 'map' && capabilities.telemetryAvailable, {
    paused: statusOpen,
  })
  const handleRefreshStatus = useCallback(() => {
    void systemStatusQuery.refetch()
    if (statusTab === 'reliability') linkReliability.refetch()
  }, [systemStatusQuery.refetch, statusTab, linkReliability.refetch])
  const visibleBgpStubs = useMemo(
    () => filterVisibleBgpStubs(bgpTelemetry.stubs, hiddenBgpCategories),
    [bgpTelemetry.stubs, hiddenBgpCategories],
  )
  const mobileBgpExternalAvailable = isMobileBgpExternalAvailable(
    capabilities.telemetryAvailable,
    bgpVisible,
    bgpTelemetry.stubs.length,
  )
  useEffect(() => {
    if (!mobileBgpExternalAvailable && mobileMapDock === 'bgp-external') setMobileMapDock('none')
  }, [mobileBgpExternalAvailable, mobileMapDock])
  const selectedBgpStub = useMemo(() => {
    if (!selectedBgpStubId || level !== 'map' || !bgpVisible) return null
    return visibleBgpStubs.find((s) => s.id === selectedBgpStubId) ?? null
  }, [level, bgpVisible, selectedBgpStubId, visibleBgpStubs])

  // On-demand NAPALM per-peer inbound prefixes for multi-peer IXP stubs whose
  // established sessions still lack per-peer `received` from Junos VRF gNMI.
  const bgpSource = sites?.find((s) => s.name === selectedBgpStub?.site)?.source
  const canQueryBgp = capabilities.sources
    ? capabilities.sources.some((s) => s.key === bgpSource && s.reachable && s.napalmAvailable)
    : capabilities.napalmAvailable
  const selectedBgpNeedsNapalm = useMemo(
    () =>
      Boolean(
        canQueryBgp &&
          selectedBgpStub?.sessions.some((s) => s.established && s.received === null),
      ),
    [canQueryBgp, selectedBgpStub],
  )
  const bgpStubSessions = useBgpStubSessions(selectedBgpStub?.id ?? null, selectedBgpNeedsNapalm)

  // Map-level logical backbone view data (site-level logical view runs inside LazySiteWorkspace).
  const logicalView = useLogicalView({
    enabled: flags.logicalMap,
    level: 'map',
    backend,
    siteName: null,
    siteDetail: undefined,
    deviceIndex,
    circuitGroups,
    lldp: EMPTY_LLDP,
    telemetry: undefined,
    pollSiteTopology: false,
    pollBackboneTopology: flags.poll.backboneTopology,
    rules: null,
    paused: overlayOpen,
  })

  const mapGraph = flags.logicalMap ? (logicalView.data?.graph ?? null) : null
  const mapAnchors = useMemo(
    () => (level === 'map' && sites ? nodeAnchors(mapGraph, sites) : new Map<string, [number, number]>()),
    [level, mapGraph, sites],
  )
  const mapRoutes = flags.logical ? undefined : circuitRoutes
  const mapLineOpts = useMemo(
    () => ({ useRoutes: !flags.logical, sources: routeData?.sources, routeStatus }),
    [flags.logical, routeData?.sources, routeStatus],
  )
  const mapAllArcLines = useMemo(() => {
    if (level !== 'map' || !sites) return []
    return logicalLines(mapGraph, mapAnchors, sites, circuitGroups ?? [], NO_HIDDEN, mapRoutes, mapLineOpts)
  }, [level, mapGraph, mapAnchors, sites, circuitGroups, mapRoutes, mapLineOpts])
  // Logical draws the backbone only; alarms, outages and locate keep the full mapGraph.
  const mapDrawGraph = useMemo(() => (flags.logical ? backboneDrawGraph(mapGraph) : mapGraph), [flags.logical, mapGraph])
  // Selection may fall back only to links the backbone trim removed (an alarm Inspect on a border-leaf link).
  const mapTrimmedLines = useMemo(() => trimmedLines(mapAllArcLines, mapDrawGraph, mapGraph), [mapAllArcLines, mapDrawGraph, mapGraph])
  const mapArcLines = useMemo(() => {
    if (level !== 'map' || !sites) return []
    if (hiddenLogical.size === 0 && mapDrawGraph === mapGraph) return mapAllArcLines
    return logicalLines(mapDrawGraph, mapAnchors, sites, circuitGroups ?? [], hiddenLogical, mapRoutes, mapLineOpts)
  }, [level, mapGraph, mapDrawGraph, mapAnchors, sites, circuitGroups, hiddenLogical, mapRoutes, mapLineOpts, mapAllArcLines])

  // Map-level consolidated alarms across unfiltered links, external BGP stubs, and fleet devices.
  const mapAlarms = useMemo(
    () =>
      level === 'map' && capabilities.telemetryAvailable && sites
        ? buildMapAlarms({
            lines: mapAllArcLines,
            circuitLive,
            bgpStubs: bgpTelemetry.stubs,
            sites,
            deviceAlarms: fleetAlarms.alarms,
          })
        : [],
    [level, capabilities.telemetryAvailable, sites, mapAllArcLines, circuitLive, bgpTelemetry.stubs, fleetAlarms.alarms],
  )
  const alarmFeedStatus = useMemo<TelemetryFeedStatus>(
    () => ({
      circuits: circuitTelemetryState.isError ? 'error' : circuitTelemetryState.isLoading ? 'loading' : 'ok',
      bgp: bgpTelemetry.isError ? 'error' : bgpTelemetry.isLoading ? 'loading' : 'ok',
      topology: logicalView.isError ? 'error' : logicalView.isLoading ? 'loading' : 'ok',
      devices: fleetAlarms.isError ? 'error' : fleetAlarms.isLoading ? 'loading' : 'ok',
      ...(capabilities.telemetryAvailable
        ? {
            outages: wanOutages.isError ? 'error' : wanOutages.isLoading ? 'loading' : 'ok',
          }
        : {}),
      missingParts: missingTelemetryParts(
        fleetAlarms.unavailable,
        circuitTelemetryState.unavailable,
        logicalView.unavailable,
      ),
    }),
    [
      fleetAlarms.unavailable,
      circuitTelemetryState.unavailable,
      logicalView.unavailable,
      circuitTelemetryState.isError,
      circuitTelemetryState.isLoading,
      bgpTelemetry.isError,
      bgpTelemetry.isLoading,
      logicalView.isError,
      logicalView.isLoading,
      fleetAlarms.isError,
      fleetAlarms.isLoading,
      capabilities.telemetryAvailable,
      wanOutages.isError,
      wanOutages.isLoading,
    ],
  )
  const [focusRequest, setFocusRequest] = useState<MapFocusRequest | null>(null)
  const [detailOpenedFromAlarms, setDetailOpenedFromAlarms] = useState(false)
  const [detailOpenedFromExternal, setDetailOpenedFromExternal] = useState(false)
  const [hoveredExternalStubIds, setHoveredExternalStubIds] = useState<ReadonlySet<string>>(EMPTY_STUB_IDS)
  // links sharing the spot the open link was picked from (Physical overlap picker); ephemeral, not in the store
  const [overlapStackKeys, setOverlapStackKeys] = useState<string[] | null>(null)
  useEffect(() => {
    if (!selectedLinkKey || level !== 'map') setOverlapStackKeys(null)
  }, [selectedLinkKey, level])
  useEffect(() => {
    setOverlapStackKeys(null)
  }, [flags.logical, backend])
  useEffect(() => {
    if (!selectedLinkKey && !selectedBgpStubId) setDetailOpenedFromAlarms(false)
    if (!selectedBgpStubId) setDetailOpenedFromExternal(false)
  }, [selectedLinkKey, selectedBgpStubId])

  const handleZoomAlarm = useCallback(
    (alarm: MapAlarm, opts?: { inspect?: boolean }) => {
      setOverlapStackKeys(null)
      const inspect = Boolean(opts?.inspect)
      const mobileBottom =
        typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.52) : 400
      const paddingLeft = isMobile ? 16 : leftOffset
      const paddingRight = isMobile ? 16 : inspect ? 466 : 352
      const paddingTop = isMobile ? MOBILE_HEADER_CLEARANCE + 8 : undefined
      const paddingBottom = isMobile ? mobileBottom : undefined
      const focusPoint = (pt: [number, number] | null) => {
        if (!pt) return
        setFocusRequest((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          bounds: [pt, pt],
          maxZoom: 8,
          paddingLeft,
          paddingRight,
          paddingTop,
          paddingBottom,
        }))
      }
      if (alarm.target.type === 'link') {
        unhideLogicalLayers(alarm.target.requiredLayers)
        const bounds = computeLinkBounds(alarm.target.paths)
        if (bounds) {
          setFocusRequest((prev) => ({
            seq: (prev?.seq ?? 0) + 1,
            bounds,
            maxZoom: 11,
            paddingLeft,
            paddingRight,
            paddingTop,
            paddingBottom,
          }))
        }
        if (inspect) {
          setMobileLayersOpen(false)
          setMobileLegendOpen(false)
          setMobileHelpOpen(false)
          setDetailOpenedFromAlarms(true)
          selectLinkKey(alarm.target.linkKey)
        } else {
          setFocusedAlarmId(alarm.id)
        }
        return
      }
      if (alarm.target.type === 'device') {
        if (inspect) {
          setFocusedAlarmId(null)
          const resolved = resolveDeviceAlarmInspect(alarm.target, deviceIndex?.devices)
          if (resolved.kind === 'device') focusDevice(resolved.target)
          else zoomToSite(resolved.siteName)
          return
        }
        focusPoint(alarm.target.latLng)
        setFocusedAlarmId(alarm.id)
        return
      }
      revealBgpCategory(alarm.target.category)
      focusPoint(alarm.target.latLng)
      if (inspect) {
        setMobileLayersOpen(false)
        setMobileLegendOpen(false)
        setMobileHelpOpen(false)
        setDetailOpenedFromExternal(false)
        setDetailOpenedFromAlarms(true)
        selectBgpStub(alarm.target.stubId)
      } else {
        setFocusedAlarmId(alarm.id)
      }
    },
    [isMobile, leftOffset, unhideLogicalLayers, revealBgpCategory, selectLinkKey, selectBgpStub, setFocusedAlarmId, deviceIndex, focusDevice, zoomToSite],
  )
  const handleInspectAlarm = useCallback(
    (alarm: MapAlarm) => handleZoomAlarm(alarm, { inspect: true }),
    [handleZoomAlarm],
  )
  const handleLocateReliabilityLink = useCallback(
    (link: BackboneLinkReliability) => {
      handleCloseStatus()
      unhideLogicalLayers(['isis', 'physical'])
      const match =
        (link.cid ? mapAllArcLines.find((l) => l.cids.includes(link.cid!)) : undefined) ??
        mapAllArcLines.find((l) => {
          if (!l.edgeNodes) return false
          const [a, b] = l.edgeNodes
          const canonical = a < b ? `${a}~${b}` : `${b}~${a}`
          return canonical === link.edgeId
        }) ??
        mapAllArcLines.find(
          (l) =>
            (l.siteA === link.siteA && l.siteZ === link.siteZ) ||
            (l.siteA === link.siteZ && l.siteZ === link.siteA),
        )
      if (!match) return
      const bounds = computeLinkBounds(match.paths.whole)
      if (bounds) {
        const mobileBottom =
          typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.52) : 400
        setFocusRequest((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          bounds,
          maxZoom: 11,
          paddingLeft: isMobile ? 16 : leftOffset,
          paddingRight: isMobile ? 16 : 466,
          paddingTop: isMobile ? MOBILE_HEADER_CLEARANCE + 8 : undefined,
          paddingBottom: isMobile ? mobileBottom : undefined,
        }))
      }
      setMobileLayersOpen(false)
      setMobileLegendOpen(false)
      setMobileHelpOpen(false)
      setDetailOpenedFromAlarms(false)
      setOverlapStackKeys(null)
      selectLinkKey(match.key)
    },
    [handleCloseStatus, unhideLogicalLayers, mapAllArcLines, isMobile, leftOffset, selectLinkKey],
  )
  const handleZoomOutage = useCallback(
    (record: WanOutageRecord) => {
      setDownDashboardOpen(false)
      const alarm = resolveWanOutageMapAlarm(record, mapAllArcLines, bgpTelemetry.stubs, sites ?? [])
      if (!alarm) return
      handleZoomAlarm(alarm)
    },
    [mapAllArcLines, bgpTelemetry.stubs, sites, handleZoomAlarm],
  )
  const handleInspectOutage = useCallback(
    (record: WanOutageRecord) => {
      setDownDashboardOpen(false)
      const alarm = resolveWanOutageMapAlarm(record, mapAllArcLines, bgpTelemetry.stubs, sites ?? [])
      if (!alarm) return
      handleInspectAlarm(alarm)
    },
    [mapAllArcLines, bgpTelemetry.stubs, sites, handleInspectAlarm],
  )
  const rawFocusedLinkKey = focusedAlarmId?.startsWith('link:') ? focusedAlarmId.slice('link:'.length) : null
  const focusedLinkKey = useMemo(
    () => (level === 'map' ? resolveSelectedLinkKey(mapArcLines, rawFocusedLinkKey) : rawFocusedLinkKey),
    [level, mapArcLines, rawFocusedLinkKey],
  )
  const resolvedFocusedAlarmId = useMemo(() => {
    if (!focusedAlarmId || level !== 'map' || !rawFocusedLinkKey) return focusedAlarmId
    const resolved = resolveSelectedLinkKey(mapAllArcLines, rawFocusedLinkKey)
    return resolved ? `link:${resolved}` : focusedAlarmId
  }, [focusedAlarmId, level, mapAllArcLines, rawFocusedLinkKey])
  const focusedBgpStubId = focusedAlarmId?.startsWith('bgp:') ? focusedAlarmId.slice('bgp:'.length) : null

  const prevBackendRef = useRef(backend)
  useEffect(() => {
    if (prevBackendRef.current === backend) return
    prevBackendRef.current = backend
    setFocusRequest(null)
    setDetailOpenedFromAlarms(false)
    setDetailOpenedFromExternal(false)
    setHoveredExternalStubIds(EMPTY_STUB_IDS)
    setStatusOpen(false)
    setStatusIncludeDevices(false)
    setStatusTab('live')
    setDownDashboardOpen(false)
  }, [backend])

  const handleSelectMapBgpStub = useCallback(
    (id: string | null) => {
      setDetailOpenedFromAlarms(false)
      setDetailOpenedFromExternal(false)
      if (id) {
        setMobileLayersOpen(false)
        setMobileLegendOpen(false)
        setMobileHelpOpen(false)
      }
      selectBgpStub(id)
    },
    [selectBgpStub],
  )

  const handleHoverExternalStubs = useCallback((ids: readonly string[]) => {
    setHoveredExternalStubIds((prev) => {
      if (ids.length === 0) return prev.size === 0 ? prev : EMPTY_STUB_IDS
      return new Set(ids)
    })
  }, [])

  const handleSelectExternalStub = useCallback(
    (stubId: string) => {
      const stub = bgpTelemetry.stubs.find((s) => s.id === stubId)
      if (stub) revealBgpCategory(stub.category)
      setDetailOpenedFromAlarms(false)
      setDetailOpenedFromExternal(true)
      setMobileLayersOpen(false)
      setMobileLegendOpen(false)
      setMobileHelpOpen(false)
      setHoveredExternalStubIds(EMPTY_STUB_IDS)
      selectBgpStub(stubId)
    },
    [bgpTelemetry.stubs, revealBgpCategory, selectBgpStub],
  )

  // Selected keys resolved to this view's lines (Physical `edge#cid` ↔ Logical `edge`), deduped, in pick order.
  const selectedLinks = useMemo<readonly ArcLine[]>(() => {
    if (!selectedLinkKeys.length || selectedBgpStubId || level !== 'map' || !sites) return NO_LINES
    const out = resolveSelectedLines(mapArcLines, mapTrimmedLines, selectedLinkKeys)
    return out.length ? out : NO_LINES
  }, [level, selectedLinkKeys, selectedBgpStubId, sites, mapArcLines, mapTrimmedLines])
  const selectedLink = selectedLinks.length === 1 ? selectedLinks[0]! : null
  const resolvedLinkKeys = useMemo(() => selectedLinks.map((l) => l.key), [selectedLinks])
  const handleSelectMapLink = useCallback(
    (key: string | null, opts?: { additive?: boolean; overlapKeys?: readonly string[] | null }) => {
      setDetailOpenedFromAlarms(false)
      if (key) {
        setMobileLayersOpen(false)
        setMobileLegendOpen(false)
        setMobileHelpOpen(false)
      }
      if (key && opts?.additive) {
        setOverlapStackKeys(null)
        setSelectedLinkKeys(toggleKey(resolvedLinkKeys, key))
        return
      }
      setOverlapStackKeys(opts?.overlapKeys && opts.overlapKeys.length > 1 ? [...opts.overlapKeys] : null)
      selectLinkKey(key)
    },
    [resolvedLinkKeys, setSelectedLinkKeys, selectLinkKey],
  )
  const handleRemoveLink = useCallback(
    (key: string) => setSelectedLinkKeys(resolvedLinkKeys.filter((k) => k !== key)),
    [resolvedLinkKeys, setSelectedLinkKeys],
  )
  // the stack re-read against current lines: links gone after a refetch drop out, a lone survivor hides the switcher
  const overlapSiblings = useMemo(() => {
    if (!overlapStackKeys || !selectedLink) return undefined
    const byKey = new Map(mapArcLines.map((l) => [l.key, l]))
    const siblings = overlapStackKeys.flatMap((k) => byKey.get(k) ?? [])
    return siblings.length > 1 && siblings.some((s) => s.key === selectedLink.key) ? siblings : undefined
  }, [overlapStackKeys, selectedLink, mapArcLines])

  const mapOccluded = inScene || overlayOpen
  const mapDetailDrawerOpen = selectedLinks.length > 0 || Boolean(selectedBgpStub)
  const rightDock = resolveMapRightDock({
    onMap: level === 'map',
    telemetryAvailable: capabilities.telemetryAvailable,
    drawerOpen: mapDetailDrawerOpen,
    bgpVisible,
    hasBgpStubs: bgpTelemetry.stubs.length > 0,
  })
  const showAlarmsPanel = rightDock === 'alarms'
  const showBgpExternalPanel = rightDock === 'bgp-external'
  const mapViewBarRightOffset = resolveMapViewBarRightOffset({
    drawerOpen: mapDetailDrawerOpen,
    showAlarmsPanel,
    alarmsPanelOpen,
    hasAlarms: mapAlarms.length > 0,
    showBgpExternalPanel,
    bgpExternalPanelOpen,
  })

  useEffect(() => {
    if (!showBgpExternalPanel || level !== 'map' || selectedBgpStubId) {
      setHoveredExternalStubIds((prev) => (prev.size === 0 ? prev : EMPTY_STUB_IDS))
    }
  }, [showBgpExternalPanel, level, selectedBgpStubId])

  const sourceSwitchCompact = viewportWidth < 1380
  const leftSearchClearance = leftOffset + (authEnabled && authUser ? userMenuWidth || 280 : 230)
  const rightSearchClearance = resolveSearchRightClearance({
    level,
    logical: flags.logical,
    floorEditing,
    logicalEditing,
    hasSelectedDevice: Boolean(selectedDeviceId),
    hasSiteDetailDrawer: Boolean(selectedLinkKey || selectedBgpStubId),
    sourceSwitchWidth: sourceSwitchVisible(backend, infrahubUp)
      ? SOURCE_SWITCH_WIDTH[sourceSwitchCompact ? 'compact' : 'full']
      : undefined,
  })
  const deviceSearchLayout = useMemo(
    () =>
      computeDeviceSearchLayout({
        viewportWidth,
        leftClearance: leftSearchClearance,
        rightClearance: rightSearchClearance,
      }),
    [viewportWidth, leftSearchClearance, rightSearchClearance],
  )

  const mobileMapOverlay = resolveMobileOverlay({
    sitesOpen: sitesMenuOpen,
    searchOpen: mobileSearchOpen,
    detailOpen: level === 'map' && mapDetailDrawerOpen,
    helpOpen: mobileHelpOpen,
    legendOpen: level === 'map' && mobileLegendOpen,
    layersOpen: level === 'map' && mobileLayersOpen,
    dockOpen: level === 'map' ? mobileMapDock : 'none',
  })

  const closeMobileTransientSheets = useCallback(() => {
    setMobileSearchOpen(false)
    setMobileLayersOpen(false)
    setMobileLegendOpen(false)
    setMobileHelpOpen(false)
    setMobileMapDock('none')
  }, [])

  const handleToggleMobileSites = useCallback(() => {
    if (sitesMenuOpen) {
      setSitesMenuOpen(false, false)
    } else {
      closeMobileTransientSheets()
      setSitesMenuOpen(true, false)
    }
  }, [sitesMenuOpen, setSitesMenuOpen, closeMobileTransientSheets])

  const handleOpenMobileSearch = useCallback(() => {
    setSitesMenuOpen(false, false)
    closeMobileTransientSheets()
    setMobileSearchOpen(true)
  }, [setSitesMenuOpen, closeMobileTransientSheets])

  const handleMobileBack = useCallback(() => {
    if (level === 'rack' && selectedSiteName) {
      zoomToSite(selectedSiteName)
      return
    }
    if (!confirmLeave(layoutCanSave)) return
    zoomToMap()
  }, [level, selectedSiteName, zoomToSite, layoutCanSave, zoomToMap])

  const handleOpenStatusOverlay = useCallback(() => {
    setDownDashboardOpen(false)
    setStatusIncludeDevices(false)
    setStatusTab('live')
    setStatusOpen(true)
  }, [])

  const handleToggleMobileLayers = useCallback(() => {
    setMobileLayersOpen((v) => {
      const next = !v
      if (next) {
        setSitesMenuOpen(false, false)
        setMobileSearchOpen(false)
        setMobileLegendOpen(false)
        setMobileHelpOpen(false)
        setMobileMapDock('none')
      }
      return next
    })
  }, [setSitesMenuOpen])

  const handleToggleMobileLegend = useCallback(() => {
    setMobileLegendOpen((v) => {
      const next = !v
      if (next) {
        setSitesMenuOpen(false, false)
        setMobileSearchOpen(false)
        setMobileLayersOpen(false)
        setMobileHelpOpen(false)
        setMobileMapDock('none')
      }
      return next
    })
  }, [setSitesMenuOpen])

  const handleToggleMobileAlarms = useCallback(() => {
    setMobileLayersOpen(false)
    setMobileLegendOpen(false)
    setMobileHelpOpen(false)
    setMobileSearchOpen(false)
    setSitesMenuOpen(false, false)
    if (mobileMapOverlay === 'alarms') {
      setMobileMapDock('none')
    } else {
      if (mapDetailDrawerOpen) {
        selectLinkKey(null)
        selectBgpStub(null)
      }
      setMobileMapDock('alarms')
    }
  }, [mobileMapOverlay, mapDetailDrawerOpen, selectLinkKey, selectBgpStub, setSitesMenuOpen])

  const handleToggleMobileExternal = useCallback(() => {
    setMobileLayersOpen(false)
    setMobileLegendOpen(false)
    setMobileHelpOpen(false)
    setMobileSearchOpen(false)
    setSitesMenuOpen(false, false)
    if (mobileMapOverlay === 'bgp-external') {
      setMobileMapDock('none')
    } else {
      if (mapDetailDrawerOpen) {
        selectLinkKey(null)
        selectBgpStub(null)
      }
      setMobileMapDock('bgp-external')
    }
  }, [mobileMapOverlay, mapDetailDrawerOpen, selectLinkKey, selectBgpStub, setSitesMenuOpen])

  const handleOpenMobileHelp = useCallback(() => {
    setSitesMenuOpen(false, false)
    setMobileSearchOpen(false)
    setMobileLayersOpen(false)
    setMobileLegendOpen(false)
    setMobileMapDock('none')
    setMobileHelpOpen(true)
  }, [setSitesMenuOpen])

  const currentLinkMode = linkModeOf({ liveHidden, metricShown, reliabilityShown })

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative', background: '#fafbfc' }}>
      {/* Leaflet world map — always mounted so its state survives scene visits.
          Hidden (visibility + paused CSS animations + memo freeze) whenever occluded by
          a site/rack scene or a fullscreen overlay (StatusPage / WanDownDashboard). */}
      <div
        className={mapOccluded ? 'net3d-map-hidden' : undefined}
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 1,
          opacity: mapOccluded ? 0 : 1,
          visibility: mapOccluded ? 'hidden' : 'visible',
          transition: 'opacity 400ms ease',
          pointerEvents: mapOccluded ? 'none' : 'auto',
        }}
      >
        {sites && (
          <MapLayer
            sites={sites}
            circuitGroups={circuitGroups ?? []}
            circuitLive={circuitLive}
            liveHidden={liveHidden}
            circuitRoutes={circuitRoutes}
            onSiteSelect={zoomToSite}
            logical={flags.logical}
            // off the map logicalView holds the site's graph: the hidden map keeps plain circuits
            graph={mapDrawGraph}
            hidden={hiddenLogical}
            mapHidden={mapOccluded}
            metricShown={metricShown}
            reliabilityShown={capabilities.telemetryAvailable && reliabilityShown}
            reliabilityLinks={capabilities.telemetryAvailable ? linkReliability.data?.links : undefined}
            reliabilityWindow={reliabilityWindow}
            bgpStubs={visibleBgpStubs}
            bgpVisible={bgpVisible}
            selectedBgpStubId={selectedBgpStubId}
            focusedBgpStubId={focusedBgpStubId}
            onSelectBgpStub={handleSelectMapBgpStub}
            selectedLinkKeys={resolvedLinkKeys}
            focusedLinkKey={focusedLinkKey}
            onSelectLinkKey={handleSelectMapLink}
            onClearFocus={() => setFocusedAlarmId(null)}
            alarmsPanelOpen={!isMobile && showAlarmsPanel && alarmsPanelOpen && mapAlarms.length > 0}
            bgpPanelOpen={!isMobile && showBgpExternalPanel && bgpExternalPanelOpen}
            externalHighlightedStubIds={hoveredExternalStubIds}
            focusRequest={focusRequest}
            arcLines={mapArcLines}
            mobile={isMobile}
          />
        )}
      </div>

      {/* Site / Rack workspace (lazy chunk so site-only models, legends, and telemetry stay off cold map boot) */}
      {inScene && (
        <Suspense fallback={null}>
          <LazySiteWorkspace
            sites={sites}
            circuitGroups={circuitGroups}
            circuitLive={circuitLive}
            bgpStubs={bgpTelemetry.stubs}
            deviceIndex={deviceIndex}
            capabilities={capabilities}
            layoutCanEdit={layoutCanEdit}
            layoutCanSave={layoutCanSave}
            leftOffset={leftOffset}
            authHudOffset={authHudOffset}
            statusOpen={statusOpen}
            isMobile={isMobile}
            mobileTopOverlayActive={sitesMenuOpen || mobileSearchOpen || mobileHelpOpen}
            onRackNameChange={setMobileTitleRackName}
          />
        </Suspense>
      )}

      {/* Sites menu: slide-over on mobile, fixed left rail on desktop. */}
      {sites && (
        <SitesMenu
          sites={sites}
          canSaveLayout={layoutCanSave}
          sources={capabilities.sources}
          mobile={isMobile}
        />
      )}

      {isMobile ? (
        <>
          <MobileTopBar
            level={level}
            siteName={selectedSiteName}
            rackName={mobileTitleRackName}
            liveActive={liveUpdateStatus === 'live'}
            liveLabel={`data: ${liveUpdateStatus}`}
            statusSummary={statusSummaryQuery.data}
            statusLoading={statusSummaryQuery.isLoading}
            statusError={statusSummaryQuery.isError}
            sitesMenuOpen={sitesMenuOpen}
            canSaveLayout={layoutCanSave}
            onToggleSitesMenu={handleToggleMobileSites}
            onBack={handleMobileBack}
            onOpenSearch={handleOpenMobileSearch}
            onOpenStatus={handleOpenStatusOverlay}
            onOpenHelp={handleOpenMobileHelp}
          />

          {level === 'map' && (
            <MobileControlStrip
              mode="map"
              showViewSwitch={flags.viewSwitch}
              viewMode={viewMode}
              onSetViewMode={setViewMode}
              telemetryAvailable={capabilities.telemetryAvailable}
              linkMode={currentLinkMode}
              onSetLinkMode={setLinkMode}
              reliabilityWindow={reliabilityWindow}
              onSetReliabilityWindow={setReliabilityWindow}
              showLayers={flags.logicalLayers}
              layersOpen={mobileMapOverlay === 'layers'}
              onToggleLayers={handleToggleMobileLayers}
              scrubActiveCount={bgpTelemetry.scrubActiveCount}
              bgpVisible={mobileBgpExternalAvailable}
              alarmsCount={mapAlarms.length}
              alarmsOpen={mobileMapOverlay === 'alarms'}
              onToggleAlarms={handleToggleMobileAlarms}
              externalOpen={mobileMapOverlay === 'bgp-external'}
              onToggleExternal={handleToggleMobileExternal}
              legendOpen={mobileMapOverlay === 'legend'}
              onToggleLegend={handleToggleMobileLegend}
            />
          )}

          {level === 'map' && (isLoading || error) && (
            <div
              style={{
                position: 'absolute',
                top: `calc(${MOBILE_HEADER_CLEARANCE + 6}px + env(safe-area-inset-top, 0px))`,
                left: 12,
                right: 12,
                zIndex: 26,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'rgba(255, 255, 255, 0.96)',
                border: `1px solid ${theme.hud.border}`,
                fontFamily: 'ui-monospace, monospace',
                fontSize: 12,
                color: error ? '#b91c1c' : '#475569',
                boxShadow: theme.hud.shadow,
              }}
            >
              {isLoading && 'loading sites…'}
              {error && `⚠ ${connectionErrorMessage(error, backend === 'infrahub' ? 'infrahub' : capabilities.backend)}`}
            </div>
          )}

          <MobileSearchModal
            open={mobileSearchOpen}
            sites={sites ?? []}
            sources={capabilities.sources}
            devices={searchIndex?.devices ?? EMPTY_DEVICES}
            indexedSites={deviceIndex?.indexedSites ?? 0}
            totalSites={deviceIndex?.totalSites ?? 0}
            prewarmEnabled={deviceIndex?.prewarmEnabled ?? false}
            deviceIndexLoading={deviceIndexLoading}
            deviceIndexError={deviceIndexError}
            onSelectSite={(name) => {
              if (confirmLeave(layoutCanSave)) zoomToSite(name)
            }}
            onSelectDevice={handleSelectSearchDevice}
            onClose={() => setMobileSearchOpen(false)}
          />

          {mobileMapOverlay === 'help' && (
            <MobileBottomSheet title="Help" initialSnap="full" onClose={() => setMobileHelpOpen(false)}>
              <HelpPanel level={level} ctx={helpCtx} top={0} onClose={() => setMobileHelpOpen(false)} mobile />
            </MobileBottomSheet>
          )}

          {level === 'map' && mobileMapOverlay === 'legend' && (
            <MobileBottomSheet title="Map key" initialSnap="half" onClose={() => setMobileLegendOpen(false)}>
              <MapLegend
                live={!!circuitLive?.size && !liveHidden}
                hasAlerts={!!circuitLive?.size}
                logical={Boolean(mapDrawGraph)}
                physical={!flags.logical}
                lines={mapArcLines}
                bgp={bgpVisible}
                reliabilityShown={capabilities.telemetryAvailable && reliabilityShown}
                reliabilityWindow={reliabilityWindow}
                mobile
              />
            </MobileBottomSheet>
          )}

          {level === 'map' && mobileMapOverlay === 'layers' && (
            <MobileBottomSheet title="Map layers" initialSnap="half" onClose={() => setMobileLayersOpen(false)}>
              <MapLayersMenu
                layers={logicalView.data?.layers ?? []}
                hidden={hiddenLogical}
                onToggleLayer={toggleHiddenLogical}
                hasBgp={bgpTelemetry.hasBgp}
                bgpVisible={bgpVisible}
                onToggleBgp={toggleBgpVisible}
                hiddenBgpCategories={hiddenBgpCategories}
                onToggleBgpCategories={toggleBgpCategories}
                scrubActiveCount={bgpTelemetry.scrubActiveCount}
                isError={logicalView.isError}
                mobile
              />
            </MobileBottomSheet>
          )}

          {level === 'map' && mobileMapOverlay === 'detail' && selectedBgpStub && (
            <MobileBottomSheet
              title={selectedBgpStub.label}
              subtitle={`${selectedBgpStub.site} · BGP`}
              initialSnap="half"
              backLabel={detailOpenedFromAlarms ? 'Alarms' : detailOpenedFromExternal ? 'External' : undefined}
              onBack={detailOpenedFromAlarms || detailOpenedFromExternal ? handleCloseBgpStub : undefined}
              onClose={() => {
                handleCloseBgpStub()
                setMobileMapDock('none')
              }}
            >
              <Suspense fallback={null}>
                <LazyBgpDetailPanel
                  stub={selectedBgpStub}
                  historyAvailable={capabilities.historyAvailable}
                  onClose={handleCloseBgpStub}
                  sessionsOverride={bgpStubSessions.sessions}
                  sessionsSource={bgpStubSessions.source}
                  napalmLoading={bgpStubSessions.isLoading}
                  napalmError={bgpStubSessions.isError}
                  onRefreshNapalm={bgpStubSessions.refetch}
                  mobile
                />
              </Suspense>
            </MobileBottomSheet>
          )}

          {level === 'map' && mobileMapOverlay === 'detail' && selectedLink && (
            <MobileBottomSheet
              title={selectedLink.title}
              subtitle={`${selectedLink.siteA} ↔ ${selectedLink.siteZ}`}
              initialSnap="half"
              backLabel={detailOpenedFromAlarms ? 'Alarms' : undefined}
              onBack={detailOpenedFromAlarms ? handleCloseLink : undefined}
              onClose={() => {
                handleCloseLink()
                setMobileMapDock('none')
              }}
            >
              <Suspense fallback={null}>
                <LazyLinkDetailPanel
                  line={selectedLink}
                  live={circuitLive}
                  historyAvailable={capabilities.historyAvailable}
                  reliabilityLinks={capabilities.telemetryAvailable ? linkReliability.data?.links : undefined}
                  reliabilityWindow={reliabilityWindow}
                  onReliabilityWindowChange={setReliabilityWindow}
                  onClose={handleCloseLink}
                  overlapSiblings={overlapSiblings}
                  onSelectSibling={selectLinkKey}
                  mobile
                />
              </Suspense>
            </MobileBottomSheet>
          )}

          {level === 'map' && mobileMapOverlay === 'detail' && selectedLinks.length >= 2 && (
            <MobileBottomSheet
              title={`${selectedLinks.length} links selected`}
              initialSnap="half"
              onClose={() => {
                handleCloseLink()
                setMobileMapDock('none')
              }}
            >
              <Suspense fallback={null}>
                <LazyMultiLinkPanel
                  lines={selectedLinks}
                  live={circuitLive}
                  onInspect={selectLinkKey}
                  onRemove={handleRemoveLink}
                  onClear={handleCloseLink}
                  mobile
                />
              </Suspense>
            </MobileBottomSheet>
          )}

          {level === 'map' && mobileMapOverlay === 'alarms' && capabilities.telemetryAvailable && (
            <MobileBottomSheet
              title={`Alarms (${mapAlarms.length})`}
              initialSnap="half"
              onClose={() => setMobileMapDock('none')}
            >
              <MapAlarmsPanel
                alarms={mapAlarms}
                feedStatus={alarmFeedStatus}
                open={true}
                onToggleOpen={() => setMobileMapDock('none')}
                focusedAlarmId={resolvedFocusedAlarmId}
                onZoomAlarm={handleZoomAlarm}
                onInspectAlarm={handleInspectAlarm}
                wanOutages={wanOutages.data}
                onOpenDownDashboard={handleOpenDownDashboard}
                onZoomOutage={handleZoomOutage}
                onInspectOutage={handleInspectOutage}
                mobile
              />
            </MobileBottomSheet>
          )}

          {level === 'map' && mobileMapOverlay === 'bgp-external' && mobileBgpExternalAvailable && (
            <MobileBottomSheet
              title="External traffic"
              subtitle="BGP"
              initialSnap="half"
              onClose={() => setMobileMapDock('none')}
            >
              <Suspense fallback={null}>
                <LazyBgpExternalPanel
                  stubs={bgpTelemetry.stubs}
                  liveSamples={bgpLiveSamples}
                  historyAvailable={capabilities.historyAvailable}
                  open={true}
                  onToggleOpen={() => setMobileMapDock('none')}
                  onHoverStubs={handleHoverExternalStubs}
                  onSelectStub={handleSelectExternalStub}
                  mobile
                />
              </Suspense>
            </MobileBottomSheet>
          )}
        </>
      ) : (
        <>
          <UserMenu
            leftOffset={leftOffset}
            canSaveLayout={layoutCanSave}
            compact={viewportWidth < 1380}
            onWidthChange={setUserMenuWidth}
          />

          <div style={{ ...hudStyle, top: 16 + authHudOffset, left: leftOffset, pointerEvents: 'none' }}>
            <strong style={{ color: '#1e293b' }}>net3d</strong>
            <span style={{ marginLeft: 8, color: liveUpdateStatus === 'live' ? '#15803d' : '#64748b' }}>
              data: {liveUpdateStatus}
            </span>
            <HelpControl level={level} ctx={helpCtx} editing={floorEditing || logicalEditing} />
            <div>
              {isLoading && 'loading sites…'}
              {error && (
                <span style={{ color: '#b91c1c' }}>
                  {/* The store says `netbox` on an Infrahub-only install served at /api: trust the server there. */}
                  ⚠ {connectionErrorMessage(error, backend === 'infrahub' ? 'infrahub' : capabilities.backend)}
                </span>
              )}
              {sites &&
                level === 'map' &&
                `${sites.length} sites — ${sites.filter((s) => s.latitude !== null).length} on map — ${circuitGroups?.length ?? 0} DC links`}
            </div>
          </div>

          {/* Top right at map level: the source switch (when both sources answer), then the Status pill; opens full-screen StatusPage overlay on click. */}
          {level === 'map' && (
            <div
              style={{ position: 'absolute', top: 16, right: 16, zIndex: 20, display: 'flex', alignItems: 'center', gap: 8 }}
            >
              <SourceSwitch compact={sourceSwitchCompact} />
              <StatusButton
                summary={statusSummaryQuery.data}
                isLoading={statusSummaryQuery.isLoading}
                isError={statusSummaryQuery.isError}
                onOpen={handleOpenStatusOverlay}
              />
            </div>
          )}

          {/* Global device finder — persistent (top-center) so any device is reachable
              from any level. Selecting one stages a zoom to its rack. */}
          <DeviceSearch
            devices={searchIndex?.devices ?? EMPTY_DEVICES}
            indexedSites={deviceIndex?.indexedSites ?? 0}
            totalSites={deviceIndex?.totalSites ?? 0}
            prewarmEnabled={deviceIndex?.prewarmEnabled ?? false}
            isLoading={deviceIndexLoading}
            isError={deviceIndexError}
            onSelect={handleSelectSearchDevice}
            layout={deviceSearchLayout}
          />

          {selectedBgpStub && (
            <Suspense fallback={null}>
              <LazyBgpDetailPanel
                topOffset={MAP_RIGHT_DRAWER_TOP}
                stub={selectedBgpStub}
                historyAvailable={capabilities.historyAvailable}
                backLabel={
                  detailOpenedFromAlarms
                    ? '← Alarms'
                    : detailOpenedFromExternal
                      ? '← External'
                      : undefined
                }
                onClose={handleCloseBgpStub}
                sessionsOverride={bgpStubSessions.sessions}
                sessionsSource={bgpStubSessions.source}
                napalmLoading={bgpStubSessions.isLoading}
                napalmError={bgpStubSessions.isError}
                onRefreshNapalm={bgpStubSessions.refetch}
              />
            </Suspense>
          )}

          {selectedLink && (
            <Suspense fallback={null}>
              <LazyLinkDetailPanel
                topOffset={MAP_RIGHT_DRAWER_TOP}
                line={selectedLink}
                live={circuitLive}
                historyAvailable={capabilities.historyAvailable}
                reliabilityLinks={capabilities.telemetryAvailable ? linkReliability.data?.links : undefined}
                reliabilityWindow={reliabilityWindow}
                onReliabilityWindowChange={setReliabilityWindow}
                backLabel={detailOpenedFromAlarms ? '← Alarms' : undefined}
                onClose={handleCloseLink}
                overlapSiblings={overlapSiblings}
                onSelectSibling={selectLinkKey}
              />
            </Suspense>
          )}

          {selectedLinks.length >= 2 && (
            <Suspense fallback={null}>
              <LazyMultiLinkPanel
                topOffset={MAP_RIGHT_DRAWER_TOP}
                lines={selectedLinks}
                live={circuitLive}
                onInspect={selectLinkKey}
                onRemove={handleRemoveLink}
                onClear={handleCloseLink}
              />
            </Suspense>
          )}

          {sites && flags.siteSearch && (
            <SiteSearch sites={sites} onSelect={zoomToSite} sources={capabilities.sources} />
          )}

          {showAlarmsPanel && (
            <MapAlarmsPanel
              alarms={mapAlarms}
              feedStatus={alarmFeedStatus}
              open={alarmsPanelOpen}
              onToggleOpen={toggleAlarmsPanel}
              focusedAlarmId={resolvedFocusedAlarmId}
              onZoomAlarm={handleZoomAlarm}
              onInspectAlarm={handleInspectAlarm}
              wanOutages={wanOutages.data}
              onOpenDownDashboard={handleOpenDownDashboard}
              onZoomOutage={handleZoomOutage}
              onInspectOutage={handleInspectOutage}
            />
          )}

          {showBgpExternalPanel && (
            <div
              style={{
                position: 'absolute',
                top: 98,
                right: 16,
                bottom: 16,
                zIndex: 25,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-end',
                pointerEvents: 'none',
              }}
            >
              <Suspense fallback={null}>
                <LazyBgpExternalPanel
                  stubs={bgpTelemetry.stubs}
                  liveSamples={bgpLiveSamples}
                  historyAvailable={capabilities.historyAvailable}
                  open={bgpExternalPanelOpen}
                  onToggleOpen={toggleBgpExternalPanel}
                  onHoverStubs={handleHoverExternalStubs}
                  onSelectStub={handleSelectExternalStub}
                />
              </Suspense>
            </div>
          )}

          {/* Map-level view toolbar; site level owns its own inside LazySiteWorkspace. */}
          {level === 'map' && (
            <MapViewBar
              leftOffset={leftOffset}
              topOffset={authHudOffset}
              rightOffset={mapViewBarRightOffset}
              viewSwitch={flags.viewSwitch}
              viewMode={viewMode}
              onSwitchView={setViewMode}
              onViewHover={() => {
                if (chunkForSwitchHover(viewMode) === 'diagram') void preloadSiteDiagram()
                else void preloadSiteScene()
              }}
              telemetry={flags.logicalLayers}
              linkMode={currentLinkMode}
              onLinkMode={setLinkMode}
              reliabilityWindow={reliabilityWindow}
              onReliabilityWindow={setReliabilityWindow}
              layers={logicalView.data?.layers ?? []}
              hidden={hiddenLogical}
              onToggleLayer={toggleHiddenLogical}
              hasBgp={bgpTelemetry.hasBgp}
              bgpVisible={bgpVisible}
              onToggleBgp={toggleBgpVisible}
              hiddenBgpCategories={hiddenBgpCategories}
              onToggleBgpCategories={toggleBgpCategories}
              scrubActiveCount={bgpTelemetry.scrubActiveCount}
              isError={logicalView.isError}
              inspectorOpen={mapDetailDrawerOpen}
            />
          )}
        </>
      )}

      {statusOpen && !downDashboardOpen && (
        <Suspense fallback={null}>
          <LazyStatusPage
            status={systemStatusQuery.data}
            isLoading={systemStatusQuery.isLoading}
            isFetching={systemStatusQuery.isFetching}
            isError={systemStatusQuery.isError}
            autoRefresh={statusAutoRefresh}
            onToggleAutoRefresh={handleToggleStatusAutoRefresh}
            onRefresh={handleRefreshStatus}
            onClose={handleCloseStatus}
            onFocusDevice={handleFocusStatusDevice}
            onTabChange={handleStatusTabChange}
            reliability={linkReliability.data}
            reliabilityLoading={linkReliability.isLoading}
            reliabilityWindow={reliabilityWindow}
            onReliabilityWindowChange={setReliabilityWindow}
            onLocateLink={canLocateReliabilityLink(level) ? handleLocateReliabilityLink : undefined}
          />
        </Suspense>
      )}
      {downDashboardOpen && !statusOpen && capabilities.telemetryAvailable && (
        <Suspense fallback={null}>
          <LazyWanDownDashboard
            data={wanOutages.data}
            isLoading={wanOutages.isLoading}
            isError={wanOutages.isError}
            onRefresh={wanOutages.refetch}
            onClose={handleCloseDownDashboard}
            onZoomOutage={handleZoomOutage}
            onInspectOutage={handleInspectOutage}
          />
        </Suspense>
      )}
    </div>
  )
}
