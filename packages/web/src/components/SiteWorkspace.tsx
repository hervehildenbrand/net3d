import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  buildCablePath,
  buildCablePathThrough,
  buildLogicalGraph,
  buildSiteThermalModel,
  computePowerDomain,
  documentedOnly,
  extractFrontRearPairs,
  isDescribedId,
  lldpToSegments,
  mapTelemetryToCables,
  shortName,
  type BgpExternalStub,
  type CircuitGroup,
  type CircuitLive,
  type GraphDevice,
  type LogicalLayer,
  type RackLocation,
  type TraceCable,
} from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import type { SiteCable, SiteDetailData } from '../hooks/useSiteDetail'
import { useSiteDetail } from '../hooks/useSiteDetail'
import { useComputedSiteLayout } from '../hooks/useComputedSiteLayout'
import { useSiteTelemetryState } from '../hooks/useSiteTelemetry'
import { shouldPollSiteDevices, useSiteDevicesTelemetry } from '../hooks/useSiteDevicesTelemetry'
import { isDatacenterFabricIndex, shouldPollSiteFabricIndex, useSiteFabricIndex } from '../hooks/useSiteFabricIndex'
import { shouldPollSitePower, useSitePowerTelemetry } from '../hooks/useSitePowerTelemetry'
import { useLldpDiscovery } from '../hooks/useLldpDiscovery'
import { shouldDiscoverSiteLldp } from '../hooks/useNapalm'
import { useDescribedCables } from '../hooks/useDescribedCables'
import { racksOnceRulesSettled, useLogicalRules } from '../hooks/useLogicalRules'
import { backboneTopologyQueryOptions, useLogicalView } from '../hooks/useLogicalTopology'
import { useBgpStubSessions } from '../hooks/useBgpTelemetry'
import { cableTraceAvailable, type Capabilities } from '../hooks/useCapabilities'
import type { DeviceIndexData } from '../hooks/useDeviceIndex'
import { useAppStore, type RackView, type SiteLens, type SiteView, type ViewLevel, type ViewMode } from '../store/useAppStore'
import { useEditStore } from '../store/useEditStore'
import { useLogicalEditStore } from '../store/useLogicalEditStore'
import {
  LazyBgpDetailPanel,
  LazyDevicePanel,
  LazyEditToolbar,
  LazyFabricMatrixView,
  LazyFabricSplitView,
  LazyFabricSwimlaneView,
  LazyLayersPanel,
  LazyLinkDetailPanel,
  LazyLogicalEditToolbar,
  LazyRackLivePanel,
  LazySiteDiagram,
  LazySiteLivePanel,
  LazySiteScene,
  preloadSiteDiagram,
  preloadSiteScene,
} from '../scene/lazySiteScene'
import { chunkForSwitchHover } from '../lib/chunkForSwitchHover'
import { LAYERS_PANEL_CLEARANCE, LOGICAL_RULES_PANEL_WIDTH } from '../lib/logicalLayoutConstants'
import { computeSpecsRange } from '../lib/specsHeatmap'
import { collectSubnets } from '../lib/subnetColoring'
import { tracePowerChain } from '../lib/powerChain'
import { hasSitePowerInfra } from '../lib/powerOverlay'
import {
  isSiteLensButtonActive,
  isSitePowerActive,
  isSiteThermalActive,
} from '../lib/siteHall'
import { summarizeRackTelemetry } from '../lib/liveTelemetry'
import { resolveSelectedSiteDcLink, summarizeSiteTelemetry } from '../lib/siteTelemetry'
import type { ArcLine } from '../map/arcLines'
import { confirmLeave, confirmSiteChange } from '../lib/leaveGuard'
import { effectiveRackCableMode, effectiveSiteCableMode, findDevice, graphInput, viewFlags } from '../lib/logicalView'
import { effectiveRules } from '../lib/logicalEdit'
import { effectiveFabricViewMode, filterFabricRacks } from '../lib/fabricRacks'
import { MOBILE_HEADER_CLEARANCE, mobileDiagramInsets, resolveMobileOverlay, shouldAutoExitEditOnMobile } from '../lib/mobileLayout'
import { serializeNavRoute } from '../lib/urlSync'
import { theme } from '../theme'
import { MobileBottomSheet } from './MobileBottomSheet'
import { MobileControlStrip } from './MobileControlStrip'
import { SceneErrorBoundary } from './SceneErrorBoundary'
import { SiteStatus } from './SiteStatus'
import { LldpHud } from './LldpHud'
import { DescribedHud } from './DescribedHud'
import { SitePowerLegend } from './SitePowerLegend'
import { SiteThermalLegend } from './SiteThermalLegend'
import { LogicalLayers, ViewModeSwitch } from './LogicalControls'

const hudStyle: React.CSSProperties = {
  position: 'absolute',
  top: 16,
  left: 16,
  color: '#475569',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 13,
  zIndex: 20,
}

/** Top inset of the alt fabric views: below the Physical/Logical switch (top 96, ~34 px tall). */
const ALT_VIEW_TOP = 140
const NO_ROLES: Set<string> = new Set<string>()
const NO_HIDDEN: ReadonlySet<LogicalLayer | 'end'> = new Set()
const FABRIC_ALT_VIEWS = { split: LazyFabricSplitView, matrix: LazyFabricMatrixView, swimlanes: LazyFabricSwimlaneView } as const
const NO_CABLES: SiteCable[] = []

/** Shrink-wrapped site status line so only the status text / retry button captures pointer events. */
export const SITE_STATUS_LINE_STYLE: React.CSSProperties = {
  display: 'inline-block',
  maxWidth: '100%',
  pointerEvents: 'auto',
}

/** Resolve selected device within the active rack at rack level, or across the site in logical site view. */
export function resolveSelectedSiteDevice(
  siteDetail: SiteDetailData | undefined,
  level: ViewLevel,
  viewMode: ViewMode,
  selectedRackId: string | null,
  selectedDeviceId: string | null,
) {
  if (!selectedDeviceId || !siteDetail) return undefined
  return findDevice(
    siteDetail.racks,
    selectedRackId,
    selectedDeviceId,
    level !== 'rack' && viewMode === 'logical',
    siteDetail.unrackedDevices,
  )
}

/** Right inset (px) for the site/rack sub-header HUD so LldpHud wraps clear of any open right panel. */
export function resolveSiteHudRightOffset(opts: {
  hasDetailDrawer: boolean
  hasDevicePanel: boolean
  showRackPanel: boolean
  showSitePanel: boolean
  showLogicalLayers: boolean
}): number {
  if (opts.hasDetailDrawer) return 466
  if (opts.hasDevicePanel) return 396
  if (opts.showRackPanel) return 344
  if (opts.showSitePanel) return 364
  if (opts.showLogicalLayers) return LAYERS_PANEL_CLEARANCE
  return 16
}

export interface MobileSiteSheetState {
  siteOverviewOpen: boolean
  rackOverviewOpen: boolean
  legendOpen: boolean
  layersOpen: boolean
}

export type MobileSiteSheetAction =
  | 'select-detail'
  | 'close-detail'
  | 'back-to-site-overview'
  | 'back-to-rack-overview'

/** Deterministic mobile sheet state transitions for Site/Rack views so Legend/Layers/Overview never get stuck open. */
export function nextMobileSiteSheetState(
  state: MobileSiteSheetState,
  action: MobileSiteSheetAction,
): MobileSiteSheetState {
  switch (action) {
    case 'select-detail':
      return { ...state, legendOpen: false, layersOpen: false }
    case 'close-detail':
      return { siteOverviewOpen: false, rackOverviewOpen: false, legendOpen: false, layersOpen: false }
    case 'back-to-site-overview':
      return { siteOverviewOpen: true, rackOverviewOpen: false, legendOpen: false, layersOpen: false }
    case 'back-to-rack-overview':
      return { siteOverviewOpen: false, rackOverviewOpen: true, legendOpen: false, layersOpen: false }
  }
}

export interface SiteWorkspaceProps {
  sites: Site[] | undefined
  circuitGroups: CircuitGroup[] | undefined
  circuitLive: Map<string, CircuitLive> | undefined
  bgpStubs: BgpExternalStub[]
  deviceIndex: DeviceIndexData | undefined
  capabilities: Capabilities
  layoutCanEdit: boolean
  layoutCanSave: boolean
  leftOffset: number
  authHudOffset: number
  statusOpen: boolean
  isMobile?: boolean
  mobileTopOverlayActive?: boolean
  onRackNameChange?: (rackName: string | null) => void
}

export function SiteWorkspace({
  sites,
  circuitGroups,
  circuitLive,
  bgpStubs,
  deviceIndex,
  capabilities,
  layoutCanEdit,
  layoutCanSave,
  leftOffset,
  authHudOffset,
  statusOpen,
  isMobile = false,
  mobileTopOverlayActive = false,
  onRackNameChange,
}: SiteWorkspaceProps) {
  const level = useAppStore((s) => s.level)
  const selectedSiteName = useAppStore((s) => s.selectedSiteName)
  const selectedRackId = useAppStore((s) => s.selectedRackId)
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId)
  const pendingDeviceFocus = useAppStore((s) => s.pendingDeviceFocus)
  const navSuppressed = useAppStore((s) => s.navSuppressed)
  const zoomToMap = useAppStore((s) => s.zoomToMap)
  const zoomToSite = useAppStore((s) => s.zoomToSite)
  const zoomToRack = useAppStore((s) => s.zoomToRack)
  const selectDevice = useAppStore((s) => s.selectDevice)
  const clearPendingFocus = useAppStore((s) => s.clearPendingFocus)
  const setNavSuppressed = useAppStore((s) => s.setNavSuppressed)
  const powerVisible = useAppStore((s) => s.powerVisible)
  const togglePower = useAppStore((s) => s.togglePower)
  const sitePowerFeedsVisible = useAppStore((s) => s.sitePowerFeedsVisible)
  const toggleSitePowerFeeds = useAppStore((s) => s.toggleSitePowerFeeds)
  const selectedPowerSource = useAppStore((s) => s.selectedPowerSource)
  const setPowerSource = useAppStore((s) => s.setPowerSource)
  const connectivityVisible = useAppStore((s) => s.connectivityVisible)
  const toggleConnectivity = useAppStore((s) => s.toggleConnectivity)
  const dcLinksVisible = useAppStore((s) => s.dcLinksVisible)
  const toggleDcLinks = useAppStore((s) => s.toggleDcLinks)
  const internalLinksVisible = useAppStore((s) => s.internalLinksVisible)
  const toggleInternalLinks = useAppStore((s) => s.toggleInternalLinks)
  const sitePanelOpen = useAppStore((s) => s.sitePanelOpen)
  const toggleSitePanel = useAppStore((s) => s.toggleSitePanel)
  const siteView = useAppStore((s) => s.siteView)
  const setSiteView = useAppStore((s) => s.setSiteView)
  const siteLens = useAppStore((s) => s.siteLens)
  const setSiteLens = useAppStore((s) => s.setSiteLens)
  const thermalMetric = useAppStore((s) => s.thermalMetric)
  const setThermalMetric = useAppStore((s) => s.setThermalMetric)
  const thermalScale = useAppStore((s) => s.thermalScale)
  const setThermalScale = useAppStore((s) => s.setThermalScale)
  const focusedThermalZoneId = useAppStore((s) => s.focusedThermalZoneId)
  const setFocusedThermalZoneId = useAppStore((s) => s.setFocusedThermalZoneId)
  const toggleSiteThermal = useAppStore((s) => s.toggleSiteThermal)
  const powerScale = useAppStore((s) => s.powerScale)
  const setPowerScale = useAppStore((s) => s.setPowerScale)
  const focusedPowerRoom = useAppStore((s) => s.focusedPowerRoom)
  const setFocusedPowerRoom = useAppStore((s) => s.setFocusedPowerRoom)
  const toggleSitePower = useAppStore((s) => s.toggleSitePower)
  const setHoveredRack = useAppStore((s) => s.setHoveredRack)
  const setHoveredSiteLink = useAppStore((s) => s.setHoveredSiteLink)
  const selectedSiteInternalKey = useAppStore((s) => s.selectedSiteInternalKey)
  const selectSiteInternalLink = useAppStore((s) => s.selectSiteInternalLink)
  const rackView = useAppStore((s) => s.rackView)
  const setRackView = useAppStore((s) => s.setRackView)
  const setHoveredDevice = useAppStore((s) => s.setHoveredDevice)
  const setHoveredCable = useAppStore((s) => s.setHoveredCable)
  const rackPanelOpen = useAppStore((s) => s.rackPanelOpen)
  const toggleRackPanel = useAppStore((s) => s.toggleRackPanel)
  const activeTrace = useAppStore((s) => s.activeTrace)
  const setTrace = useAppStore((s) => s.setTrace)
  const colorMode = useAppStore((s) => s.colorMode)
  const setColorMode = useAppStore((s) => s.setColorMode)
  const hiddenStatuses = useAppStore((s) => s.hiddenStatuses)
  const toggleHiddenStatus = useAppStore((s) => s.toggleHiddenStatus)
  const cableColorMode = useAppStore((s) => s.cableColorMode)
  const cableColorUserSet = useAppStore((s) => s.cableColorUserSet)
  const setCableColorMode = useAppStore((s) => s.setCableColorMode)
  const ipLabelsVisible = useAppStore((s) => s.ipLabelsVisible)
  const toggleIpLabels = useAppStore((s) => s.toggleIpLabels)
  const highlightedRoles = useAppStore((s) => s.highlightedRoles)
  const toggleHighlightedRole = useAppStore((s) => s.toggleHighlightedRole)
  const clearHighlightedRoles = useAppStore((s) => s.clearHighlightedRoles)
  const specsHeatmapMetric = useAppStore((s) => s.specsHeatmapMetric)
  const setSpecsMetric = useAppStore((s) => s.setSpecsMetric)
  const viewMode = useAppStore((s) => s.viewMode)
  const setViewMode = useAppStore((s) => s.setViewMode)
  const hiddenLogical = useAppStore((s) => s.hiddenLogical)
  const toggleHiddenLogical = useAppStore((s) => s.toggleHiddenLogical)
  const bgpVisible = useAppStore((s) => s.bgpVisible)
  const toggleBgpVisible = useAppStore((s) => s.toggleBgpVisible)
  const selectedBgpStubId = useAppStore((s) => s.selectedBgpStubId)
  const selectBgpStub = useAppStore((s) => s.selectBgpStub)
  const selectedLinkKey = useAppStore((s) => s.selectedLinkKey)
  const selectLinkKey = useAppStore((s) => s.selectLinkKey)
  const backend = useAppStore((s) => s.backend)

  const editModeActive = useEditStore((s) => s.editModeActive)
  const editDirty = useEditStore((s) => s.dirty)
  const editSiteName = useEditStore((s) => s.siteName)
  const exitEditMode = useEditStore((s) => s.exitEditMode)
  const logicalEditActive = useLogicalEditStore((s) => s.active)
  const logicalEditDirty = useLogicalEditStore((s) => s.dirty)
  const logicalEditRules = useLogicalEditStore((s) => s.rules)
  const exitLogicalEdit = useLogicalEditStore((s) => s.exit)

  const [mobileSiteOverviewOpen, setMobileSiteOverviewOpen] = useState(false)
  const [mobileRackOverviewOpen, setMobileRackOverviewOpen] = useState(false)
  const [mobileLogicalLayersOpen, setMobileLogicalLayersOpen] = useState(false)
  const [mobileSiteLegendOpen, setMobileSiteLegendOpen] = useState(false)

  useEffect(() => {
    if (shouldAutoExitEditOnMobile(editModeActive, editDirty, isMobile)) exitEditMode()
    if (shouldAutoExitEditOnMobile(logicalEditActive, logicalEditDirty, isMobile)) exitLogicalEdit()
  }, [isMobile, editModeActive, editDirty, exitEditMode, logicalEditActive, logicalEditDirty, exitLogicalEdit])

  useEffect(() => {
    setMobileSiteOverviewOpen(false)
    setMobileRackOverviewOpen(false)
    setMobileLogicalLayersOpen(false)
    setMobileSiteLegendOpen(false)
  }, [level, selectedSiteName, viewMode, isMobile])

  const {
    data: siteDetail,
    isLoading: siteLoading,
    isFetching: siteFetching,
    error: siteError,
    refetch: retrySite,
  } = useSiteDetail(selectedSiteName)
  const { placements, rooms: computedRooms } = useComputedSiteLayout(siteDetail?.racks)
  const canUseLogicalSite = capabilities.telemetryAvailable || capabilities.napalmAvailable
  const selectedRack = siteDetail?.racks.find((r) => r.id === selectedRackId)
  const selectedPlacement = placements.find((p) => p.rackId === selectedRackId)

  useEffect(() => {
    onRackNameChange?.(level === 'rack' ? (selectedRack?.name ?? null) : null)
  }, [level, selectedRack?.name, onRackNameChange])
  useEffect(() => () => onRackNameChange?.(null), [onRackNameChange])

  const selectedDeviceResult = useMemo(
    () => resolveSelectedSiteDevice(siteDetail, level, viewMode, selectedRackId, selectedDeviceId),
    [siteDetail, level, viewMode, selectedRackId, selectedDeviceId],
  )
  const selectedDevice = selectedDeviceResult?.device
  const selectedDeviceRack = selectedDeviceResult?.rack ?? selectedRack

  useEffect(() => {
    if (!pendingDeviceFocus || !siteDetail) return
    if (selectedSiteName !== pendingDeviceFocus.siteName) return
    const { rackId, deviceId } = pendingDeviceFocus
    if (rackId) {
      const rack = siteDetail.racks.find((r) => r.id === rackId)
      if (rack) {
        if (selectedRackId !== rackId) zoomToRack(rackId)
        if (rack.devices.some((d) => d.id === deviceId)) selectDevice(deviceId)
      }
    } else if (siteDetail.unrackedDevices?.some((d) => d.id === deviceId)) {
      if (level === 'rack') zoomToSite(selectedSiteName)
      if (canUseLogicalSite && viewMode !== 'logical') setViewMode('logical')
      selectDevice(deviceId)
    }
    clearPendingFocus()
  }, [
    pendingDeviceFocus,
    siteDetail,
    selectedSiteName,
    selectedRackId,
    level,
    viewMode,
    canUseLogicalSite,
    zoomToSite,
    zoomToRack,
    setViewMode,
    selectDevice,
    clearPendingFocus,
  ])

  useEffect(() => {
    if (!siteDetail || !selectedSiteName || level !== 'rack' || !selectedRackId) return
    if (pendingDeviceFocus) return
    if (!siteDetail.racks.some((r) => r.id === selectedRackId)) {
      const fallbackUrl = serializeNavRoute({
        level: 'site',
        viewMode,
        selectedSiteName,
        selectedRackId: null,
        selectedDeviceId: null,
      })
      window.history.replaceState(null, '', fallbackUrl)
      zoomToSite(selectedSiteName)
    }
  }, [siteDetail, selectedSiteName, level, selectedRackId, pendingDeviceFocus, viewMode, zoomToSite])

  useEffect(() => {
    if (!siteDetail || !selectedSiteName || !selectedDeviceId || selectedDevice) return
    if (pendingDeviceFocus) return
    if (level === 'rack' && (!selectedRackId || !siteDetail.racks.some((r) => r.id === selectedRackId))) return
    const fallbackUrl = serializeNavRoute({
      level,
      viewMode,
      selectedSiteName,
      selectedRackId: level === 'rack' ? selectedRackId : null,
      selectedDeviceId: null,
    })
    window.history.replaceState(null, '', fallbackUrl)
    selectDevice(null)
  }, [
    siteDetail,
    selectedSiteName,
    selectedDeviceId,
    selectedDevice,
    pendingDeviceFocus,
    level,
    selectedRackId,
    viewMode,
    selectDevice,
  ])

  useEffect(() => {
    if (editModeActive && (level !== 'site' || selectedSiteName !== editSiteName)) exitEditMode()
  }, [level, selectedSiteName, editSiteName, editModeActive, exitEditMode])

  // Whatever took the user to the map: an editor left open here would reopen with its old draft
  useEffect(
    () => () => {
      exitEditMode()
      exitLogicalEdit()
    },
    [exitEditMode, exitLogicalEdit],
  )

  useEffect(() => {
    if (!editModeActive) return
    selectLinkKey(null)
    selectBgpStub(null)
    selectSiteInternalLink(null)
  }, [editModeActive, selectLinkKey, selectBgpStub, selectSiteInternalLink])

  useEffect(() => {
    // an edit session keeps it: zooming in on a rack must not leave the editor and drop the draft
    if (!navSuppressed || editModeActive) return
    const id = setTimeout(() => setNavSuppressed(false), 1500)
    return () => clearTimeout(id)
  }, [navSuppressed, editModeActive, setNavSuppressed])

  const heatmap = useMemo(() => {
    if (colorMode !== 'specs' || !specsHeatmapMetric || !siteDetail) return null
    const { min, max } = computeSpecsRange(siteDetail.racks, specsHeatmapMetric)
    return { metric: specsHeatmapMetric, min, max }
  }, [colorMode, specsHeatmapMetric, siteDetail])

  const sceneRoles = colorMode === 'role' ? highlightedRoles : NO_ROLES
  const siteSubnets = useMemo(() => (siteDetail ? collectSubnets(siteDetail.racks) : []), [siteDetail])
  const siteHasPowerInfra = useMemo(
    () => (siteDetail ? hasSitePowerInfra(siteDetail.racks, siteDetail.power) : false),
    [siteDetail],
  )
  const sitePowerAvailable = capabilities.powerTelemetryAvailable || siteHasPowerInfra
  const sitePowerActive = isSitePowerActive({
    siteLens,
    colorMode,
    editModeActive,
    powerTelemetryAvailable: capabilities.powerTelemetryAvailable,
    hasPowerInfra: siteHasPowerInfra,
  })
  const showRoomPower = sitePowerActive && (!capabilities.powerTelemetryAvailable || sitePowerFeedsVisible)
  const handleToggleSitePower = useCallback(
    () => toggleSitePower(sitePowerActive),
    [toggleSitePower, sitePowerActive],
  )
  const powerChain = useMemo(
    () =>
      showRoomPower && selectedPowerSource && siteDetail
        ? tracePowerChain(siteDetail.racks, siteDetail.power, selectedPowerSource)
        : null,
    [showRoomPower, selectedPowerSource, siteDetail],
  )
  const onPanelClick = useCallback(
    (name: string) =>
      setPowerSource(
        selectedPowerSource?.kind === 'panel' && selectedPowerSource.name === name
          ? null
          : { kind: 'panel', name },
      ),
    [selectedPowerSource, setPowerSource],
  )

  const flags = useMemo(
    () =>
      viewFlags(
        {
          viewMode,
          level,
          siteDetail: siteDetail ?? null,
          selectedDevice: selectedDevice ?? null,
          editModeActive,
          logicalEditActive,
          cableColorMode,
          dcLinksVisible,
          colorMode,
          isMobile,
        },
        capabilities,
      ),
    [viewMode, level, siteDetail, selectedDevice, editModeActive, logicalEditActive, cableColorMode, dcLinksVisible, colorMode, isMobile, capabilities],
  )

  useEffect(() => {
    if (!flags.siteDiagram && logicalEditActive) exitLogicalEdit()
  }, [flags.siteDiagram, logicalEditActive, exitLogicalEdit])

  const rulesQ = useLogicalRules(flags.siteDiagram)
  const savedRules = rulesQ.data ?? null
  const logicalRules = effectiveRules(logicalEditActive, logicalEditRules, savedRules, logicalEditDirty)

  const selectedBgpStub = useMemo(() => {
    if (!selectedBgpStubId || level !== 'site' || flags.logical) return null
    return bgpStubs.find((s) => s.id === selectedBgpStubId) ?? null
  }, [selectedBgpStubId, level, flags.logical, bgpStubs])

  const selectedBgpNeedsNapalm = useMemo(
    () =>
      Boolean(
        capabilities.napalmAvailable &&
          selectedBgpStub?.sessions.some((s) => s.established && s.received === null),
      ),
    [capabilities.napalmAvailable, selectedBgpStub],
  )
  const bgpStubSessions = useBgpStubSessions(selectedBgpStub?.id ?? null, selectedBgpNeedsNapalm)
  const physicalSiteBackbone = useQuery({
    ...backboneTopologyQueryOptions(backend),
    enabled: level === 'site' && !flags.logical && capabilities.telemetryAvailable,
  })
  const siteBackboneGraph = useMemo(() => {
    if (level !== 'site' || flags.logical || !physicalSiteBackbone.data || !circuitGroups) return null
    const devices: GraphDevice[] = (deviceIndex?.devices ?? []).map((d) => ({
      id: d.id,
      name: d.name,
      siteName: d.siteName,
      roleName: d.roleName ?? '',
      roleColor: d.roleColor ?? '',
    }))
    const gi = graphInput('map', null, [], circuitGroups, physicalSiteBackbone.data)
    return buildLogicalGraph(
      {
        devices,
        links: [],
        circuits: gi.circuits,
        circuitSites: gi.circuitSites,
        lldp: {},
        topology: physicalSiteBackbone.data,
      },
      null,
      null,
    )
  }, [level, flags.logical, physicalSiteBackbone.data, circuitGroups, deviceIndex])

  const [initialHistoryPort, setInitialHistoryPort] = useState<string | null>(null)
  useEffect(() => {
    if (!selectedDeviceId) setInitialHistoryPort(null)
  }, [selectedDeviceId])

  const handleInspectPortHistory = useCallback(
    (deviceName: string, portName: string) => {
      const dev = selectedRack?.devices.find((d) => d.name === deviceName)
      if (!dev) return
      setInitialHistoryPort(portName)
      selectDevice(dev.id)
    },
    [selectedRack, selectDevice],
  )

  const { data: telemetry, isPending: telemetryPending } = useSiteTelemetryState(
    selectedSiteName,
    flags.poll.siteTelemetry,
  )
  const deviceTelemetry = useSiteDevicesTelemetry(
    selectedSiteName,
    shouldPollSiteDevices(flags.poll.siteTelemetry, flags.siteDiagram, Boolean(selectedDevice)),
  )
  const fabricIndex = useSiteFabricIndex(
    selectedSiteName,
    shouldPollSiteFabricIndex(capabilities.telemetryAvailable, flags.siteDiagram, statusOpen, Boolean(siteDetail)),
  )
  const sitePowerTelemetry = useSitePowerTelemetry(
    selectedSiteName,
    shouldPollSitePower({
      level,
      logical: flags.logical,
      powerTelemetryAvailable: capabilities.powerTelemetryAvailable,
      hasSiteDetail: Boolean(siteDetail),
    }),
  )
  const siteThermalActive = isSiteThermalActive({
    siteLens,
    colorMode,
    editModeActive,
    telemetryAvailable: capabilities.telemetryAvailable,
  })
  const powerDomain = useMemo(() => {
    if (!siteDetail) return computePowerDomain([], powerScale)
    return computePowerDomain(
      siteDetail.racks.map((r) => sitePowerTelemetry?.racks[r.name]?.totalPowerW ?? null),
      powerScale,
    )
  }, [siteDetail, sitePowerTelemetry, powerScale])
  const siteThermalModel = useMemo(() => {
    if (level !== 'site' || flags.logical || !siteThermalActive || !siteDetail) return null
    return buildSiteThermalModel({
      racks: siteDetail.racks,
      placements,
      savedRooms: computedRooms,
      deviceTelemetry,
      metric: thermalMetric,
      scale: thermalScale,
    })
  }, [level, flags.logical, siteThermalActive, siteDetail, placements, computedRooms, deviceTelemetry, thermalMetric, thermalScale])

  const described = useDescribedCables(selectedSiteName, siteDetail, level === 'rack' ? selectedRack : undefined, capabilities)
  const rackCables = useMemo(
    () => (siteDetail && described.cables.length ? [...siteDetail.cables, ...described.cables] : (siteDetail?.cables ?? NO_CABLES)),
    [siteDetail, described.cables],
  )
  const effectiveCableMode = useMemo(() => {
    if (level === 'rack') return effectiveRackCableMode(cableColorMode, cableColorUserSet, capabilities.telemetryAvailable)
    if (level === 'site' && !flags.logical) return effectiveSiteCableMode(cableColorMode, cableColorUserSet, capabilities.telemetryAvailable)
    return cableColorMode
  }, [level, flags.logical, cableColorMode, cableColorUserSet, capabilities.telemetryAvailable])
  const cableLive = useMemo(
    () =>
      !flags.siteDiagram && (level === 'site' || level === 'rack' || cableColorMode === 'live') && telemetry && siteDetail
        ? mapTelemetryToCables(telemetry, rackCables)
        : undefined,
    [flags.siteDiagram, level, cableColorMode, telemetry, siteDetail, rackCables],
  )
  const rackSummary = useMemo(
    () => (level === 'rack' && selectedRack ? summarizeRackTelemetry(selectedRack, rackCables, telemetry) : undefined),
    [level, selectedRack, rackCables, telemetry],
  )
  const activeTraceCableIds = useMemo(
    () => (activeTrace ? new Set(activeTrace.cableIds) : null),
    [activeTrace],
  )

  const jumpToSite = useCallback(
    (siteName: string) => {
      if (confirmSiteChange(siteName, layoutCanSave)) zoomToSite(siteName)
    },
    [layoutCanSave, zoomToSite],
  )
  const handleJumpToRack = useCallback(
    (rackName: string) => {
      const target = siteDetail?.racks.find((r) => r.name === rackName)
      if (target) zoomToRack(target.id)
    },
    [siteDetail, zoomToRack],
  )
  const handleSelectInternalLink = useCallback(
    (key: string | null) => {
      selectSiteInternalLink(key)
      if (isMobile) {
        if (key) {
          setMobileSiteLegendOpen(false)
          setMobileSiteOverviewOpen(true)
        }
        return
      }
      if (key && !useAppStore.getState().sitePanelOpen) toggleSitePanel()
    },
    [isMobile, selectSiteInternalLink, toggleSitePanel],
  )
  const handleRackCableClick = useCallback(
    (cableId: string) => {
      if (!selectedRack) return
      const raw = rackCables.find((c) => c.id === cableId)
      if (!raw) return
      const devNames = new Set(selectedRack.devices.map((d) => d.name))
      const localEnd =
        raw.a?.deviceName && devNames.has(raw.a.deviceName)
          ? raw.a
          : raw.b?.deviceName && devNames.has(raw.b.deviceName)
            ? raw.b
            : null
      if (!localEnd?.deviceName) return
      const dev = selectedRack.devices.find((d) => d.name === localEnd.deviceName)
      if (dev) selectDevice(dev.id)
      if (cableTraceAvailable(capabilities, backend) && !isDescribedId(cableId)) {
        const doc = documentedOnly(rackCables) as unknown as TraceCable[]
        const pairs = extractFrontRearPairs(doc)
        const tt = 'termType' in localEnd ? localEnd.termType : undefined
        const isPanel = tt === 'front-port' || tt === 'rear-port'
        const path = isPanel
          ? buildCablePathThrough(doc, pairs, localEnd.deviceName, localEnd.name)
          : buildCablePath(doc, pairs, localEnd.deviceName, localEnd.name)
        if (path) setTrace(path)
      }
    },
    [selectedRack, rackCables, backend, capabilities, selectDevice, setTrace],
  )

  const lldp = useLldpDiscovery(
    selectedSiteName,
    level === 'rack' ? (selectedRack?.id ?? null) : null,
    shouldDiscoverSiteLldp(capabilities, !!siteDetail),
  )
  const lldpSegments = useMemo(() => {
    if (!siteDetail) return []
    const locations: Record<string, RackLocation> = {}
    for (const r of siteDetail.racks)
      for (const d of r.devices)
        if (d.name)
          locations[shortName(d.name)] = { rackId: r.id, rackName: r.name }
    const segments = lldpToSegments(lldp.byDevice, locations, siteDetail.cables)
    if (import.meta.env.DEV) {
      ;(window as unknown as Record<string, unknown>).__lldpSegments = segments
    }
    return segments
  }, [lldp.byDevice, siteDetail])

  const logicalView = useLogicalView({
    enabled: flags.logical,
    level,
    backend,
    siteName: selectedSiteName,
    siteDetail,
    deviceIndex,
    circuitGroups,
    lldp,
    telemetry,
    pollSiteTopology: flags.poll.siteTopology,
    pollBackboneTopology: false,
    rules: logicalRules,
    paused: statusOpen,
  })

  const siteSummary = useMemo(
    () =>
      level === 'site' && !flags.logical && selectedSiteName && siteDetail
        ? summarizeSiteTelemetry({
            siteName: selectedSiteName,
            sites: sites ?? [],
            racks: siteDetail.racks,
            cables: siteDetail.cables,
            lldpSegments,
            circuitGroups: circuitGroups ?? [],
            circuitLive,
            telemetry,
            bgpStubs,
            backboneGraph: siteBackboneGraph,
          })
        : undefined,
    [level, flags.logical, selectedSiteName, siteDetail, sites, lldpSegments, circuitGroups, circuitLive, telemetry, bgpStubs, siteBackboneGraph],
  )

  const prevSelectedLinkRef = useRef<ArcLine | null>(null)
  const selectedLink = useMemo(() => {
    if (!selectedLinkKey || selectedBgpStubId || level !== 'site' || flags.logical) {
      prevSelectedLinkRef.current = null
      return null
    }
    const next = resolveSelectedSiteDcLink(
      selectedSiteName,
      circuitGroups,
      siteBackboneGraph,
      selectedLinkKey,
      prevSelectedLinkRef.current,
    )
    prevSelectedLinkRef.current = next
    return next
  }, [level, flags.logical, selectedLinkKey, selectedBgpStubId, selectedSiteName, circuitGroups, siteBackboneGraph])

  const handleCloseBgpStub = useCallback(() => selectBgpStub(null), [selectBgpStub])
  const handleCloseLink = useCallback(() => selectLinkKey(null), [selectLinkKey])
  const handleCloseDevice = useCallback(() => selectDevice(null), [selectDevice])

  const selectedSiteDcPeer = useMemo(() => {
    if (level !== 'site' || !selectedLink || !selectedSiteName) return undefined
    return selectedLink.siteA === selectedSiteName ? selectedLink.siteZ : selectedLink.siteA
  }, [level, selectedLink, selectedSiteName])

  const fabricViewMode = useAppStore((s) => s.fabricViewMode)
  const setFabricViewMode = useAppStore((s) => s.setFabricViewMode)
  const hideNonFabricRacks = useAppStore((s) => s.hideNonFabricRacks)
  const activeFabricViewMode = effectiveFabricViewMode(fabricViewMode, fabricIndex, logicalEditActive)
  const FabricAltView = activeFabricViewMode === 'board' ? null : FABRIC_ALT_VIEWS[activeFabricViewMode]
  const diagramRacks = racksOnceRulesSettled(rulesQ, siteDetail?.racks)
  const diagramGraph = logicalView.data?.graph ?? null
  // Same inputs as the board's own filter, so the panel counts exactly the racks it hides
  const hiddenNonFabricCount = useMemo(
    () =>
      diagramRacks && diagramGraph
        ? filterFabricRacks(diagramRacks, diagramGraph, fabricIndex, hideNonFabricRacks && !logicalEditActive).hiddenCount
        : 0,
    [diagramRacks, diagramGraph, fabricIndex, hideNonFabricRacks, logicalEditActive],
  )

  // A fabric board keeps clear of the Layers panel; a non-fabric or editing board keeps its baseline insets
  const fabricSite = isDatacenterFabricIndex(fabricIndex)
  const diagramInsets = useMemo(
    () =>
      isMobile
        ? mobileDiagramInsets(true)
        : logicalEditActive
          ? { top: 100 + authHudOffset, right: LOGICAL_RULES_PANEL_WIDTH + 32, bottom: 76, left: leftOffset + 8 }
          : { top: 280, right: fabricSite ? LAYERS_PANEL_CLEARANCE : 16, bottom: layoutCanEdit ? 60 : 16, left: leftOffset + 8 },
    [isMobile, logicalEditActive, authHudOffset, leftOffset, layoutCanEdit, fabricSite],
  )
  // The alt fabric views start just under the top-left HUD (view switch) and stop left of the Layers panel
  const altViewInsets = useMemo(
    () =>
      isMobile
        ? mobileDiagramInsets(true)
        : { ...diagramInsets, top: ALT_VIEW_TOP + authHudOffset, right: LAYERS_PANEL_CLEARANCE },
    [isMobile, diagramInsets, authHudOffset],
  )

  useEffect(() => {
    if (!siteThermalModel && !sitePowerActive) setMobileSiteLegendOpen(false)
  }, [siteThermalModel, sitePowerActive])

  const applyMobileSheetAction = useCallback((action: MobileSiteSheetAction) => {
    const next = nextMobileSiteSheetState(
      {
        siteOverviewOpen: mobileSiteOverviewOpen,
        rackOverviewOpen: mobileRackOverviewOpen,
        legendOpen: mobileSiteLegendOpen,
        layersOpen: mobileLogicalLayersOpen,
      },
      action,
    )
    setMobileSiteOverviewOpen(next.siteOverviewOpen)
    setMobileRackOverviewOpen(next.rackOverviewOpen)
    setMobileSiteLegendOpen(next.legendOpen)
    setMobileLogicalLayersOpen(next.layersOpen)
  }, [mobileSiteOverviewOpen, mobileRackOverviewOpen, mobileSiteLegendOpen, mobileLogicalLayersOpen])

  const mobileDetailOpen = Boolean(
    selectedDevice || (selectedLink && !editModeActive) || (selectedBgpStub && !editModeActive),
  )

  useEffect(() => {
    if (isMobile && mobileDetailOpen) {
      setMobileSiteLegendOpen(false)
      setMobileLogicalLayersOpen(false)
    }
  }, [isMobile, mobileDetailOpen])
  const mobileLegendAvailable = Boolean(
    siteThermalModel || (flags.powerLegend && !siteThermalModel && sitePowerActive && selectedSiteName && siteDetail),
  )
  const mobileSiteOverlay = resolveMobileOverlay({
    sitesOpen: mobileTopOverlayActive,
    searchOpen: false,
    helpOpen: false,
    detailOpen: mobileDetailOpen,
    legendOpen: mobileSiteLegendOpen && mobileLegendAvailable,
    layersOpen: mobileLogicalLayersOpen && Boolean(flags.logicalLayers && logicalView.data),
    dockOpen:
      level === 'site' && !flags.logical && mobileSiteOverviewOpen
        ? 'site-overview'
        : level === 'rack' && mobileRackOverviewOpen
          ? 'rack-overview'
          : 'none',
  })

  const mobileDirtyEditPreserved =
    isMobile && ((editModeActive && editDirty) || (logicalEditActive && logicalEditDirty))

  const handleDropRole = useCallback(
    (role: string, to: Parameters<ReturnType<typeof useLogicalEditStore.getState>['setRolePlacement']>[1]) =>
      useLogicalEditStore.getState().setRolePlacement(role, to),
    [],
  )

  const inScene = flags.inScene
  const legendRightOffset = selectedLink || selectedBgpStub ? 466 : sitePanelOpen ? 364 : 16
  const showSitePanel = Boolean(
    level === 'site' && !flags.logical && !editModeActive && siteDetail && siteSummary && !selectedLink && !selectedBgpStub && sitePanelOpen,
  )
  const showRackPanel = Boolean(
    level === 'rack' && selectedRack && siteDetail && rackSummary && !selectedDevice && rackPanelOpen,
  )
  const hudRightOffset = resolveSiteHudRightOffset({
    hasDetailDrawer: Boolean((selectedLink || selectedBgpStub) && !editModeActive),
    hasDevicePanel: Boolean(selectedDevice),
    showRackPanel,
    showSitePanel,
    showLogicalLayers: Boolean(flags.logicalLayers && logicalView.data),
  })

  return (
    <>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 2,
          opacity: inScene ? 1 : 0,
          visibility: inScene ? 'visible' : 'hidden',
          transition: inScene
            ? 'opacity 400ms ease, visibility 0s'
            : 'opacity 400ms ease, visibility 0s 400ms',
          pointerEvents: inScene ? 'auto' : 'none',
        }}
      >
        {inScene && !flags.siteDiagram && (
          <SceneErrorBoundary>
            <Suspense fallback={null}>
              <LazySiteScene
                level={level}
                selectedSiteName={selectedSiteName}
                siteDetail={siteDetail}
                lldpSegments={lldpSegments}
                onRackClick={zoomToRack}
                onClickCable={handleRackCableClick}
                onJumpToRack={handleJumpToRack}
                highlightedRoles={sceneRoles}
                sitePowerFeedsVisible={sitePowerFeedsVisible}
                heatmap={heatmap}
                powerChainRackIds={powerChain?.rackIds ?? null}
                selectedPowerSource={selectedPowerSource}
                onPanelClick={onPanelClick}
                dcLinksVisible={dcLinksVisible}
                internalLinksVisible={internalLinksVisible}
                bgpVisible={bgpVisible}
                siteSummary={siteSummary}
                siteLens={siteLens}
                onHoverRack={setHoveredRack}
                onHoverSiteLink={setHoveredSiteLink}
                selectedLinkKey={selectedLinkKey}
                selectedBgpStubId={selectedBgpStubId}
                selectedSiteInternalKey={selectedSiteInternalKey}
                onSelectDcLink={selectLinkKey}
                onSelectInternalLink={handleSelectInternalLink}
                onSelectBgpStub={selectBgpStub}
                selectedRack={selectedRack}
                selectedPlacement={selectedPlacement}
                napalmAvailable={capabilities.napalmAvailable}
                onDeviceClick={selectDevice}
                selectedDeviceId={selectedDeviceId}
                siteSubnets={siteSubnets}
                cableLive={cableLive}
                rackCables={rackCables}
                telemetry={telemetry}
                telemetryPending={telemetryPending}
                effectiveCableMode={effectiveCableMode}
                rackSummary={rackSummary}
                deviceTelemetry={deviceTelemetry}
                telemetryAvailable={capabilities.telemetryAvailable}
                sitePowerTelemetry={sitePowerTelemetry}
                powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
                powerScale={powerScale}
                focusedPowerRoom={focusedPowerRoom}
                siteThermalModel={siteThermalModel}
              />
            </Suspense>
          </SceneErrorBoundary>
        )}
        {flags.siteDiagram && (
          <SceneErrorBoundary>
            <Suspense fallback={null}>
              {FabricAltView ? (
                // Keyed by site so a hop resets popover, shard and drawer state
                <FabricAltView
                  key={selectedSiteName}
                  siteName={selectedSiteName ?? ''}
                  graph={diagramGraph}
                  racks={diagramRacks}
                  telemetry={telemetry}
                  fabricIndex={fabricIndex}
                  insets={altViewInsets}
                  onSelectDevice={selectDevice}
                  onSelectSite={zoomToSite}
                />
              ) : (
                <LazySiteDiagram
                  key={selectedSiteName}
                  siteName={selectedSiteName ?? ''}
                  graph={diagramGraph}
                  racks={diagramRacks}
                  rules={logicalRules}
                  telemetry={telemetry}
                  hidden={logicalEditActive ? NO_HIDDEN : hiddenLogical}
                  selectedDeviceId={selectedDeviceId}
                  insets={diagramInsets}
                  onSelectDevice={selectDevice}
                  onSelectSite={zoomToSite}
                  editing={logicalEditActive}
                  onDropRole={handleDropRole}
                  fabricIndex={fabricIndex}
                />
              )}
            </Suspense>
          </SceneErrorBoundary>
        )}
      </div>

      {isMobile ? (
        <>
          {level === 'rack' ? (
            <MobileControlStrip
              mode="rack"
              rackView={rackView}
              onSetRackView={setRackView}
              overviewOpen={mobileSiteOverlay === 'rack-overview'}
              onToggleOverview={() => {
                if (mobileSiteOverlay === 'rack-overview') {
                  setMobileRackOverviewOpen(false)
                } else {
                  if (selectedDevice) handleCloseDevice()
                  setMobileRackOverviewOpen(true)
                }
              }}
            />
          ) : flags.logical ? (
            <MobileControlStrip
              mode="site-logical"
              showViewSwitch={flags.viewSwitch}
              viewMode={viewMode}
              onSetViewMode={setViewMode}
              isFabricSite={fabricSite}
              fabricViewMode={activeFabricViewMode}
              onSetFabricViewMode={setFabricViewMode}
              showLayers={Boolean(flags.logicalLayers && logicalView.data)}
              layersOpen={mobileSiteOverlay === 'layers'}
              onToggleLayers={() => setMobileLogicalLayersOpen((v) => !v)}
            />
          ) : (
            <MobileControlStrip
              mode="site-physical"
              showViewSwitch={flags.viewSwitch}
              viewMode={viewMode}
              onSetViewMode={setViewMode}
              siteView={siteView}
              onSetSiteView={setSiteView}
              siteLens={siteThermalActive ? 'thermal' : sitePowerActive ? 'power' : siteLens}
              onSetSiteLens={(lens) => {
                if (lens === 'thermal') toggleSiteThermal()
                else if (lens === 'power') handleToggleSitePower()
                else setSiteLens(lens)
              }}
              showThermal={capabilities.telemetryAvailable}
              showPower={sitePowerAvailable}
              overviewOpen={mobileSiteOverlay === 'site-overview'}
              onToggleOverview={() => {
                setMobileSiteLegendOpen(false)
                if (mobileSiteOverlay === 'site-overview') {
                  setMobileSiteOverviewOpen(false)
                } else {
                  if (selectedLink) handleCloseLink()
                  if (selectedBgpStub) handleCloseBgpStub()
                  setMobileSiteOverviewOpen(true)
                }
              }}
              legendOpen={mobileSiteOverlay === 'legend'}
              onToggleLegend={() => {
                setMobileSiteOverviewOpen(false)
                setMobileSiteLegendOpen((v) => !v)
              }}
            />
          )}

          {(siteLoading || siteError) && selectedSiteName && (
            <div
              style={{
                position: 'absolute',
                top: `calc(${MOBILE_HEADER_CLEARANCE + 6}px + env(safe-area-inset-top, 0px))`,
                left: 12,
                right: 12,
                zIndex: 26,
                padding: '6px 10px',
                borderRadius: 8,
                background: 'rgba(255, 255, 255, 0.96)',
                border: `1px solid ${theme.hud.border}`,
                fontFamily: 'ui-monospace, monospace',
                fontSize: 12,
                boxShadow: theme.hud.shadow,
              }}
            >
              <SiteStatus
                siteName={selectedSiteName}
                loading={siteLoading}
                fetching={siteFetching}
                error={siteError}
                rackCount={siteDetail?.racks.length}
                onRetry={() => void retrySite()}
              />
            </div>
          )}

          {mobileDirtyEditPreserved && (
            <div
              role="status"
              style={{
                position: 'absolute',
                top: `calc(${MOBILE_HEADER_CLEARANCE + 6}px + env(safe-area-inset-top, 0px))`,
                left: 12,
                right: 12,
                zIndex: 27,
                padding: '7px 10px',
                borderRadius: 8,
                background: '#fffbeb',
                border: '1px solid #fcd34d',
                color: '#92400e',
                fontFamily: 'ui-monospace, monospace',
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              Unsaved layout edits preserved — widen window to ≥768 px to save or discard.
            </div>
          )}

          {mobileSiteOverlay === 'detail' && selectedDevice && (
            <MobileBottomSheet
              title={selectedDevice.name}
              subtitle={selectedDeviceRack ? `${selectedSiteName ?? ''} · ${selectedDeviceRack.name}` : selectedSiteName ?? undefined}
              initialSnap="full"
              backLabel={level === 'rack' && selectedDeviceRack ? 'Rack' : undefined}
              onBack={
                level === 'rack' && selectedDeviceRack
                  ? () => {
                      handleCloseDevice()
                      applyMobileSheetAction('back-to-rack-overview')
                    }
                  : undefined
              }
              onClose={() => {
                handleCloseDevice()
                applyMobileSheetAction('close-detail')
              }}
            >
              <Suspense fallback={null}>
                <LazyDevicePanel
                  device={selectedDevice}
                  cables={rackCables}
                  rack={selectedDeviceRack}
                  napalmAvailable={capabilities.napalmAvailable}
                  telemetry={telemetry}
                  telemetryPending={telemetryPending}
                  liveDevice={deviceTelemetry?.devices[selectedDevice.name]}
                  gnmiLldp={capabilities.telemetryAvailable ? lldp.byDevice[selectedDevice.name] : undefined}
                  sitePowerTelemetry={sitePowerTelemetry}
                  historyAvailable={capabilities.historyAvailable}
                  initialHistoryPort={initialHistoryPort}
                  onClose={() => {
                    handleCloseDevice()
                    applyMobileSheetAction('close-detail')
                  }}
                  mobile
                />
              </Suspense>
            </MobileBottomSheet>
          )}

          {mobileSiteOverlay === 'detail' && !selectedDevice && selectedBgpStub && !editModeActive && (
            <MobileBottomSheet
              title={selectedBgpStub.label}
              subtitle={`${selectedBgpStub.site} · BGP`}
              initialSnap="half"
              backLabel="Overview"
              onBack={() => {
                handleCloseBgpStub()
                applyMobileSheetAction('back-to-site-overview')
              }}
              onClose={() => {
                handleCloseBgpStub()
                applyMobileSheetAction('close-detail')
              }}
            >
              <Suspense fallback={null}>
                <LazyBgpDetailPanel
                  stub={selectedBgpStub}
                  historyAvailable={capabilities.historyAvailable}
                  onClose={() => {
                    handleCloseBgpStub()
                    applyMobileSheetAction('close-detail')
                  }}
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

          {mobileSiteOverlay === 'detail' && !selectedDevice && !selectedBgpStub && selectedLink && !editModeActive && (
            <MobileBottomSheet
              title={selectedLink.title}
              subtitle={`${selectedLink.siteA} ↔ ${selectedLink.siteZ}`}
              initialSnap="half"
              backLabel="Overview"
              onBack={() => {
                handleCloseLink()
                applyMobileSheetAction('back-to-site-overview')
              }}
              onClose={() => {
                handleCloseLink()
                applyMobileSheetAction('close-detail')
              }}
            >
              <Suspense fallback={null}>
                <LazyLinkDetailPanel
                  line={selectedLink}
                  live={circuitLive}
                  historyAvailable={capabilities.historyAvailable}
                  jumpPeerSite={selectedSiteDcPeer}
                  onJumpToSite={jumpToSite}
                  onClose={() => {
                    handleCloseLink()
                    applyMobileSheetAction('close-detail')
                  }}
                  mobile
                />
              </Suspense>
            </MobileBottomSheet>
          )}

          {mobileSiteOverlay === 'site-overview' &&
            level === 'site' &&
            !flags.logical &&
            !editModeActive &&
            siteDetail &&
            siteSummary && (
              <MobileBottomSheet
                title={selectedSiteName ?? 'Site overview'}
                initialSnap="half"
                onClose={() => setMobileSiteOverviewOpen(false)}
              >
                <Suspense fallback={null}>
                  <LazySiteLivePanel
                    key={selectedSiteName}
                    racks={siteDetail.racks}
                    summary={siteSummary}
                    open={true}
                    onToggleOpen={() => setMobileSiteOverviewOpen(false)}
                    telemetryAvailable={capabilities.telemetryAvailable}
                    historyAvailable={capabilities.historyAvailable}
                    cableColorMode={effectiveCableMode}
                    onCableColorMode={setCableColorMode}
                    colorMode={colorMode}
                    onColorMode={setColorMode}
                    highlightedRoles={highlightedRoles}
                    onToggleRole={toggleHighlightedRole}
                    onClearRoles={clearHighlightedRoles}
                    specsMetric={specsHeatmapMetric}
                    onSpecsMetric={setSpecsMetric}
                    subnets={siteSubnets}
                    dcLinksVisible={dcLinksVisible}
                    onToggleDcLinks={toggleDcLinks}
                    internalLinksVisible={internalLinksVisible}
                    onToggleInternalLinks={toggleInternalLinks}
                    bgpVisible={bgpVisible}
                    onToggleBgp={toggleBgpVisible}
                    siteThermalActive={siteThermalActive}
                    onToggleSiteThermal={toggleSiteThermal}
                    powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
                    sitePowerAvailable={sitePowerAvailable}
                    sitePowerActive={sitePowerActive}
                    onToggleSitePower={handleToggleSitePower}
                    sitePowerTelemetry={sitePowerTelemetry}
                    onHoverRack={setHoveredRack}
                    onHoverSiteLink={setHoveredSiteLink}
                    selectedSiteInternalKey={selectedSiteInternalKey}
                    onSelectInternalLink={selectSiteInternalLink}
                    onSelectDcLink={selectLinkKey}
                    onSelectBgpStub={selectBgpStub}
                    onSelectRack={zoomToRack}
                    onJumpToSite={jumpToSite}
                    deviceTelemetry={deviceTelemetry}
                    mobile
                  />
                </Suspense>
              </MobileBottomSheet>
            )}

          {mobileSiteOverlay === 'rack-overview' && level === 'rack' && selectedRack && siteDetail && rackSummary && (
            <MobileBottomSheet
              title={selectedRack.name}
              subtitle={selectedSiteName ?? undefined}
              initialSnap="half"
              onClose={() => setMobileRackOverviewOpen(false)}
            >
              <Suspense fallback={null}>
                <LazyRackLivePanel
                  rack={selectedRack}
                  allSiteRacks={siteDetail.racks}
                  cables={rackCables}
                  summary={rackSummary}
                  open={true}
                  onToggleOpen={() => setMobileRackOverviewOpen(false)}
                  telemetryAvailable={capabilities.telemetryAvailable}
                  historyAvailable={capabilities.historyAvailable}
                  onInspectPortHistory={handleInspectPortHistory}
                  cableColorMode={effectiveCableMode}
                  onCableColorMode={setCableColorMode}
                  colorMode={colorMode}
                  onColorMode={setColorMode}
                  highlightedRoles={highlightedRoles}
                  onToggleRole={toggleHighlightedRole}
                  onClearRoles={clearHighlightedRoles}
                  specsMetric={specsHeatmapMetric}
                  onSpecsMetric={setSpecsMetric}
                  hiddenStatuses={hiddenStatuses}
                  onToggleHiddenStatus={toggleHiddenStatus}
                  subnets={siteSubnets}
                  powerVisible={powerVisible}
                  onTogglePower={togglePower}
                  connectivityVisible={connectivityVisible}
                  onToggleConnectivity={toggleConnectivity}
                  ipLabelsVisible={ipLabelsVisible}
                  onToggleIpLabels={toggleIpLabels}
                  onHoverDevice={setHoveredDevice}
                  onHoverCable={setHoveredCable}
                  activeTraceCableIds={activeTraceCableIds}
                  onSelectDevice={selectDevice}
                  onClickCable={handleRackCableClick}
                  onJumpToRack={handleJumpToRack}
                  deviceTelemetry={deviceTelemetry}
                  siteName={selectedSiteName}
                  powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
                  sitePowerTelemetry={sitePowerTelemetry}
                  mobile
                />
              </Suspense>
            </MobileBottomSheet>
          )}

          {mobileSiteOverlay === 'layers' && flags.logicalLayers && logicalView.data && (
            <MobileBottomSheet
              title="Logical layers"
              initialSnap="half"
              onClose={() => setMobileLogicalLayersOpen(false)}
            >
              <LogicalLayers
                level={level}
                layers={logicalView.data.layers}
                hidden={hiddenLogical}
                onToggle={toggleHiddenLogical}
                hasLive={flags.siteDiagram && logicalView.live.hasLive}
                isError={logicalView.isError}
                fabricIndex={fabricIndex}
                fabricViewMode={activeFabricViewMode}
                hiddenNonFabricCount={hiddenNonFabricCount}
                mobile
              />
            </MobileBottomSheet>
          )}

          {mobileSiteOverlay === 'legend' && siteThermalModel && (
            <MobileBottomSheet
              title="Thermal legend"
              initialSnap="half"
              onClose={() => setMobileSiteLegendOpen(false)}
            >
              <SiteThermalLegend
                model={siteThermalModel}
                focusedZoneId={focusedThermalZoneId}
                onMetricChange={setThermalMetric}
                onScaleChange={setThermalScale}
                onSelectZone={setFocusedThermalZoneId}
                mobile
              />
            </MobileBottomSheet>
          )}

          {mobileSiteOverlay === 'legend' &&
            !siteThermalModel &&
            flags.powerLegend &&
            sitePowerActive &&
            selectedSiteName &&
            siteDetail && (
              <MobileBottomSheet
                title="Power legend"
                initialSnap="half"
                onClose={() => setMobileSiteLegendOpen(false)}
              >
                <SitePowerLegend
                  siteName={selectedSiteName}
                  sitePower={sitePowerTelemetry}
                  powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
                  racks={siteDetail.racks}
                  power={siteDetail.power}
                  cables={siteDetail.cables}
                  scale={powerScale}
                  domain={powerDomain}
                  focusedRoom={focusedPowerRoom}
                  feedsVisible={sitePowerFeedsVisible}
                  onToggleFeeds={toggleSitePowerFeeds}
                  chain={
                    powerChain && selectedPowerSource
                      ? {
                          sourceName: selectedPowerSource.name,
                          rackCount: powerChain.rackIds.size,
                          deviceCount: powerChain.deviceNames.size,
                        }
                      : null
                  }
                  onClearChain={() => setPowerSource(null)}
                  onScaleChange={setPowerScale}
                  onSelectRoom={setFocusedPowerRoom}
                  onSelectRack={zoomToRack}
                  mobile
                />
              </MobileBottomSheet>
            )}
        </>
      ) : (
        <>
          {/* Site/Rack sub-header HUD lines aligned directly beneath the net3d title */}
          <div style={{ ...hudStyle, top: 16 + authHudOffset, left: leftOffset, right: hudRightOffset, pointerEvents: 'none' }}>
            <strong style={{ visibility: 'hidden' }}>net3d</strong>
            <div>
              {selectedSiteName && (
                <div style={SITE_STATUS_LINE_STYLE}>
                  <SiteStatus
                    siteName={selectedSiteName}
                    loading={siteLoading}
                    fetching={siteFetching}
                    error={siteError}
                    rackCount={siteDetail?.racks.length}
                    onRetry={() => void retrySite()}
                  />
                  {level === 'rack' && selectedRack && ` / ${selectedRack.name}`}
                </div>
              )}
              <div style={{ marginLeft: 84 }}>
                <LldpHud discovery={lldp} undocumentedLinks={lldpSegments.length} />
                {level === 'rack' && <DescribedHud links={described} />}
              </div>
            </div>
          </div>

          {selectedBgpStub && !editModeActive && (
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
              />
            </Suspense>
          )}

          {selectedLink && !editModeActive && (
            <Suspense fallback={null}>
              <LazyLinkDetailPanel
                line={selectedLink}
                live={circuitLive}
                historyAvailable={capabilities.historyAvailable}
                backLabel="← Site overview"
                jumpPeerSite={selectedSiteDcPeer}
                onJumpToSite={jumpToSite}
                onClose={handleCloseLink}
              />
            </Suspense>
          )}

          {level === 'site' && !flags.logical && !editModeActive && siteDetail && siteSummary && !selectedLink && !selectedBgpStub && (
            <Suspense fallback={null}>
              <LazySiteLivePanel
                key={selectedSiteName}
                racks={siteDetail.racks}
                summary={siteSummary}
                open={sitePanelOpen}
                onToggleOpen={toggleSitePanel}
                telemetryAvailable={capabilities.telemetryAvailable}
                historyAvailable={capabilities.historyAvailable}
                cableColorMode={effectiveCableMode}
                onCableColorMode={setCableColorMode}
                colorMode={colorMode}
                onColorMode={setColorMode}
                highlightedRoles={highlightedRoles}
                onToggleRole={toggleHighlightedRole}
                onClearRoles={clearHighlightedRoles}
                specsMetric={specsHeatmapMetric}
                onSpecsMetric={setSpecsMetric}
                subnets={siteSubnets}
                dcLinksVisible={dcLinksVisible}
                onToggleDcLinks={toggleDcLinks}
                internalLinksVisible={internalLinksVisible}
                onToggleInternalLinks={toggleInternalLinks}
                bgpVisible={bgpVisible}
                onToggleBgp={toggleBgpVisible}
                siteThermalActive={siteThermalActive}
                onToggleSiteThermal={toggleSiteThermal}
                powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
                sitePowerAvailable={sitePowerAvailable}
                sitePowerActive={sitePowerActive}
                onToggleSitePower={handleToggleSitePower}
                sitePowerTelemetry={sitePowerTelemetry}
                onHoverRack={setHoveredRack}
                onHoverSiteLink={setHoveredSiteLink}
                selectedSiteInternalKey={selectedSiteInternalKey}
                onSelectInternalLink={selectSiteInternalLink}
                onSelectDcLink={selectLinkKey}
                onSelectBgpStub={selectBgpStub}
                onSelectRack={zoomToRack}
                onJumpToSite={jumpToSite}
                deviceTelemetry={deviceTelemetry}
              />
            </Suspense>
          )}

          {selectedDevice && (
            <Suspense fallback={null}>
              <LazyDevicePanel
                device={selectedDevice}
                cables={rackCables}
                rack={selectedDeviceRack}
                napalmAvailable={capabilities.napalmAvailable}
                telemetry={telemetry}
                telemetryPending={telemetryPending}
                liveDevice={deviceTelemetry?.devices[selectedDevice.name]}
                gnmiLldp={capabilities.telemetryAvailable ? lldp.byDevice[selectedDevice.name] : undefined}
                sitePowerTelemetry={sitePowerTelemetry}
                historyAvailable={capabilities.historyAvailable}
                initialHistoryPort={initialHistoryPort}
                onClose={handleCloseDevice}
              />
            </Suspense>
          )}

          {level === 'rack' && selectedRack && siteDetail && rackSummary && !selectedDevice && (
            <Suspense fallback={null}>
              <LazyRackLivePanel
                rack={selectedRack}
                allSiteRacks={siteDetail.racks}
                cables={rackCables}
                summary={rackSummary}
                open={rackPanelOpen}
                onToggleOpen={toggleRackPanel}
                telemetryAvailable={capabilities.telemetryAvailable}
                historyAvailable={capabilities.historyAvailable}
                onInspectPortHistory={handleInspectPortHistory}
                cableColorMode={effectiveCableMode}
                onCableColorMode={setCableColorMode}
                colorMode={colorMode}
                onColorMode={setColorMode}
                highlightedRoles={highlightedRoles}
                onToggleRole={toggleHighlightedRole}
                onClearRoles={clearHighlightedRoles}
                specsMetric={specsHeatmapMetric}
                onSpecsMetric={setSpecsMetric}
                hiddenStatuses={hiddenStatuses}
                onToggleHiddenStatus={toggleHiddenStatus}
                subnets={siteSubnets}
                powerVisible={powerVisible}
                onTogglePower={togglePower}
                connectivityVisible={connectivityVisible}
                onToggleConnectivity={toggleConnectivity}
                ipLabelsVisible={ipLabelsVisible}
                onToggleIpLabels={toggleIpLabels}
                onHoverDevice={setHoveredDevice}
                onHoverCable={setHoveredCable}
                activeTraceCableIds={activeTraceCableIds}
                onSelectDevice={selectDevice}
                onClickCable={handleRackCableClick}
                onJumpToRack={handleJumpToRack}
                deviceTelemetry={deviceTelemetry}
                siteName={selectedSiteName}
                powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
                sitePowerTelemetry={sitePowerTelemetry}
              />
            </Suspense>
          )}

          {flags.viewSwitch && (
            <ViewModeSwitch
              available={flags.viewSwitch}
              viewMode={viewMode}
              level={level}
              leftOffset={leftOffset}
              topOffset={authHudOffset}
              inEditMode={editModeActive}
              onSwitch={setViewMode}
              onMouseEnter={() => {
                if (chunkForSwitchHover(viewMode) === 'diagram') void preloadSiteDiagram()
                else void preloadSiteScene()
              }}
            />
          )}

          {flags.logicalLayers && logicalView.data && (
            <LogicalLayers
              level={level}
              layers={logicalView.data.layers}
              hidden={hiddenLogical}
              onToggle={toggleHiddenLogical}
              hasLive={flags.siteDiagram && logicalView.live.hasLive}
              isError={logicalView.isError}
              fabricIndex={fabricIndex}
              fabricViewMode={activeFabricViewMode}
              hiddenNonFabricCount={hiddenNonFabricCount}
            />
          )}

          {flags.layersPanel && siteDetail && (
            <Suspense fallback={null}>
              <LazyLayersPanel
                level={level}
                racks={level === 'rack' && selectedRack ? [selectedRack] : siteDetail.racks}
                metricRacks={siteDetail.racks}
                colorMode={colorMode}
                onColorMode={setColorMode}
                highlightedRoles={highlightedRoles}
                onToggleRole={toggleHighlightedRole}
                onClearRoles={clearHighlightedRoles}
                specsMetric={specsHeatmapMetric}
                onSpecsMetric={setSpecsMetric}
                hiddenStatuses={hiddenStatuses}
                onToggleHiddenStatus={toggleHiddenStatus}
                subnets={siteSubnets}
                cableColorMode={cableColorMode}
                onCableColorMode={setCableColorMode}
                powerVisible={powerVisible}
                onTogglePower={togglePower}
                connectivityVisible={connectivityVisible}
                onToggleConnectivity={toggleConnectivity}
                dcLinksVisible={dcLinksVisible}
                onToggleDcLinks={toggleDcLinks}
                ipLabelsVisible={ipLabelsVisible}
                onToggleIpLabels={toggleIpLabels}
                telemetryAvailable={capabilities.telemetryAvailable}
                powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
              />
            </Suspense>
          )}

          {siteThermalModel && (
            <SiteThermalLegend
              model={siteThermalModel}
              focusedZoneId={focusedThermalZoneId}
              onMetricChange={setThermalMetric}
              onScaleChange={setThermalScale}
              onSelectZone={setFocusedThermalZoneId}
              rightOffset={legendRightOffset}
            />
          )}

          {flags.powerLegend && !siteThermalModel && sitePowerActive && selectedSiteName && siteDetail && (
            <SitePowerLegend
              siteName={selectedSiteName}
              sitePower={sitePowerTelemetry}
              powerTelemetryAvailable={capabilities.powerTelemetryAvailable}
              racks={siteDetail.racks}
              power={siteDetail.power}
              cables={siteDetail.cables}
              scale={powerScale}
              domain={powerDomain}
              focusedRoom={focusedPowerRoom}
              feedsVisible={sitePowerFeedsVisible}
              onToggleFeeds={toggleSitePowerFeeds}
              chain={
                powerChain && selectedPowerSource
                  ? {
                      sourceName: selectedPowerSource.name,
                      rackCount: powerChain.rackIds.size,
                      deviceCount: powerChain.deviceNames.size,
                    }
                  : null
              }
              onClearChain={() => setPowerSource(null)}
              onScaleChange={setPowerScale}
              onSelectRoom={setFocusedPowerRoom}
              onSelectRack={zoomToRack}
              rightOffset={legendRightOffset}
            />
          )}

          {flags.editToolbar && selectedSiteName && siteDetail && (
            <Suspense fallback={null}>
              <LazyEditToolbar
                key={selectedSiteName}
                siteName={selectedSiteName}
                racks={siteDetail.racks}
                leftOffset={leftOffset}
                authHudOffset={authHudOffset}
              />
            </Suspense>
          )}

          {flags.logicalEditToolbar && (
            <Suspense fallback={null}>
              <LazyLogicalEditToolbar racks={siteDetail?.racks} graph={logicalView.data?.graph ?? null} />
            </Suspense>
          )}

          <button
            onClick={() => {
              if (!confirmLeave(layoutCanSave)) return
              level === 'rack' && selectedSiteName ? zoomToSite(selectedSiteName) : zoomToMap()
            }}
            style={{
              ...hudStyle,
              top: 56 + authHudOffset,
              left: leftOffset,
              background: '#ffffff',
              color: '#1e293b',
              border: '1px solid #cbd5e1',
              borderRadius: 6,
              padding: '6px 12px',
              cursor: 'pointer',
              boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
            }}
          >
            {level === 'rack' ? '← site' : '← map'}
          </button>

          {level === 'site' && !flags.logical && !editModeActive && siteDetail && (
            <>
              <div
                role="group"
                aria-label="Site camera presets"
                style={{
                  ...hudStyle,
                  top: (flags.viewSwitch ? 136 : 96) + authHudOffset,
                  left: leftOffset,
                  display: 'inline-flex',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                  overflow: 'hidden',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                }}
              >
                {(
                  [
                    ['iso', '3/4'],
                    ['top', 'Top'],
                    ['front', 'Front'],
                    ['side', 'Side'],
                  ] as [SiteView, string][]
                ).map(([view, label], idx) => {
                  const on = siteView === view
                  return (
                    <button
                      key={view}
                      type="button"
                      onClick={() => setSiteView(view)}
                      title={`Snap 3D site camera to ${label} view`}
                      style={{
                        background: on ? '#0891b2' : '#ffffff',
                        color: on ? '#ffffff' : '#1e293b',
                        border: 0,
                        borderRight: idx < 3 ? '1px solid #cbd5e1' : 0,
                        padding: '5px 9px',
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                        fontSize: 12,
                        fontWeight: on ? 600 : 400,
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              <div
                role="group"
                aria-label="Site traffic lens"
                style={{
                  ...hudStyle,
                  top: (flags.viewSwitch ? 136 : 96) + 36 + authHudOffset,
                  left: leftOffset,
                  display: 'inline-flex',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                  overflow: 'hidden',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                }}
              >
                {(
                  [
                    ['all', 'All'],
                    ['dc', 'DC & Edge'],
                    ['internal', 'Internal'],
                    ...(capabilities.telemetryAvailable ? ([['thermal', 'Thermal']] as [SiteLens, string][]) : []),
                    ...(sitePowerAvailable ? ([['power', 'Power']] as [SiteLens, string][]) : []),
                  ] as [SiteLens, string][]
                ).map(([lens, label], idx, list) => {
                  const on = isSiteLensButtonActive(lens, siteLens, siteThermalActive, sitePowerActive)
                  const activeBg = lens === 'thermal' ? theme.alert.error : lens === 'power' ? '#ea580c' : '#0891b2'
                  return (
                    <button
                      key={lens}
                      type="button"
                      onClick={() =>
                        lens === 'thermal'
                          ? toggleSiteThermal()
                          : lens === 'power'
                            ? handleToggleSitePower()
                            : setSiteLens(lens)
                      }
                      title={
                        lens === 'thermal'
                          ? 'Toggle 3D datacenter thermal plume heat map'
                          : lens === 'power'
                            ? 'Toggle 3D datacenter power view (live load & A/B feeds)'
                            : `Focus 3D site view on ${label}`
                      }
                      style={{
                        background: on ? activeBg : '#ffffff',
                        color: on ? '#ffffff' : '#1e293b',
                        border: 0,
                        borderRight: idx < list.length - 1 ? '1px solid #cbd5e1' : 0,
                        padding: '5px 9px',
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                        fontSize: 12,
                        fontWeight: on ? 600 : 400,
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {level === 'rack' && (
            <div
              role="group"
              aria-label="Cabinet camera presets"
              style={{
                ...hudStyle,
                top: 96 + authHudOffset,
                left: leftOffset,
                display: 'inline-flex',
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: 6,
                overflow: 'hidden',
                boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
              }}
            >
              {(
                [
                  ['iso', '3/4'],
                  ['front', 'Front'],
                  ['rear', 'Rear'],
                  ['left', 'Left'],
                  ['right', 'Right'],
                ] as [RackView, string][]
              ).map(([view, label], idx) => {
                const on = rackView === view
                return (
                  <button
                    key={view}
                    type="button"
                    onClick={() => setRackView(view)}
                    title={`Snap 3D cabinet camera to ${label} view`}
                    style={{
                      background: on ? '#0891b2' : '#ffffff',
                      color: on ? '#ffffff' : '#1e293b',
                      border: 0,
                      borderRight: idx < 4 ? '1px solid #cbd5e1' : 0,
                      padding: '6px 9px',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      fontSize: 12,
                      fontWeight: on ? 600 : 400,
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}
        </>
      )}
    </>
  )
}
