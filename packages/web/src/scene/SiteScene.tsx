import { Canvas } from '@react-three/fiber'
import type {
  CableLive,
  LldpCableSegment,
  PowerScale,
  RackPlacement,
  SiteDevicesTelemetry,
  SitePowerTelemetry,
  SiteTelemetry,
  SiteThermalModel,
} from '@net3d/shared'
import type { PowerSource } from '../lib/powerChain'
import type { SiteCable, SiteDetailData, SiteRack } from '../hooks/useSiteDetail'
import type { RackTelemetrySummary } from '../lib/liveTelemetry'
import type { SiteTelemetrySummary } from '../lib/siteTelemetry'
import type { CableColorMode, SiteLens, ViewLevel } from '../store/useAppStore'
import { SiteLevel } from './SiteLevel'
import { RackLevel, type HeatmapView } from './RackLevel'
import { CameraRig } from './CameraRig'
import { PulseClockProvider } from './errorPulse'
import type { DcLink } from './dclinks'

interface SiteSceneProps {
  level: ViewLevel
  selectedSiteName: string | null
  siteDetail: SiteDetailData | undefined
  lldpSegments: LldpCableSegment[]
  onRackClick: (rackId: string) => void
  onClickCable?: (cableId: string) => void
  onJumpToRack?: (rackName: string) => void
  highlightedRoles: Set<string>
  sitePowerFeedsVisible?: boolean
  heatmap: HeatmapView | null
  powerChainRackIds: Set<string> | null
  selectedPowerSource: PowerSource | null
  onPanelClick: (name: string) => void
  dcLinks?: DcLink[]
  dcLinksVisible: boolean
  internalLinksVisible?: boolean
  bgpVisible?: boolean
  siteSummary?: SiteTelemetrySummary
  siteLens?: SiteLens
  hoveredRackId?: string | null
  onHoverRack?: (rackId: string | null) => void
  hoveredSiteLinkKey?: string | null
  onHoverSiteLink?: (key: string | null) => void
  selectedLinkKey?: string | null
  selectedBgpStubId?: string | null
  selectedSiteInternalKey?: string | null
  onSelectDcLink?: (dcKey: string) => void
  onSelectInternalLink?: (key: string) => void
  onSelectBgpStub?: (stubId: string) => void
  selectedRack: SiteRack | undefined
  selectedPlacement: RackPlacement | undefined
  napalmAvailable: boolean
  onDeviceClick: (deviceId: string | null) => void
  selectedDeviceId: string | null
  siteSubnets: string[]
  /** Live gNMI utilisation per cable id (including patch-panel propagation). */
  cableLive?: Map<string, CableLive>
  /** All cables including described ones, for the rack level. */
  rackCables: SiteCable[]
  /** Live telemetry for the site, passed unconditionally to RackLevel. */
  telemetry?: SiteTelemetry
  /** True only while initial site telemetry is still pending (false on outage). */
  telemetryPending?: boolean
  /** Effective cable color mode for site and rack views ('live' by default when telemetry is up). */
  effectiveCableMode?: CableColorMode
  /** Precomputed rack live bandwidth & outgoing trunk summary. */
  rackSummary?: RackTelemetrySummary
  /** Live device facts and hardware (PSU/fan/temperature) telemetry for 3D heatmaps & fault beacons. */
  deviceTelemetry?: SiteDevicesTelemetry
  /** Whether a live telemetry collector is configured (gates datacenter thermal lens overlay). */
  telemetryAvailable?: boolean
  /** Live Prometheus PDU, rack, and per-device power telemetry. */
  sitePowerTelemetry?: SitePowerTelemetry
  /** Whether Prometheus power telemetry is configured. */
  powerTelemetryAvailable?: boolean
  powerScale?: PowerScale
  focusedPowerRoom?: string | null
  siteThermalModel?: SiteThermalModel | null
}

export default function SiteScene({
  level, selectedSiteName, siteDetail, lldpSegments, onRackClick, onClickCable, onJumpToRack,
  highlightedRoles, sitePowerFeedsVisible = true, heatmap, powerChainRackIds,
  selectedPowerSource, onPanelClick, dcLinksVisible, internalLinksVisible = true, bgpVisible = false,
  siteSummary, siteLens = 'all', hoveredRackId, onHoverRack, hoveredSiteLinkKey,
  onHoverSiteLink, selectedLinkKey = null, selectedBgpStubId = null, selectedSiteInternalKey = null,
  onSelectDcLink, onSelectInternalLink, onSelectBgpStub, selectedRack,
  selectedPlacement, napalmAvailable, onDeviceClick, selectedDeviceId, siteSubnets,
  cableLive, rackCables, telemetry, telemetryPending, effectiveCableMode, rackSummary, deviceTelemetry, telemetryAvailable,
  sitePowerTelemetry, powerTelemetryAvailable, powerScale, focusedPowerRoom, siteThermalModel,
}: SiteSceneProps) {
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 2]}
      style={{ touchAction: 'none' }}
      camera={{ position: [8, 8, 12], fov: 50 }}
    >
        <ambientLight intensity={0.9} />
        <PulseClockProvider>
          {selectedSiteName && siteDetail && (
            <SiteLevel
              key={selectedSiteName}
              racks={siteDetail.racks}
              cables={siteDetail.cables}
              lldpSegments={lldpSegments}
              siteName={selectedSiteName}
              onRackClick={onRackClick}
              visible={level === 'site'}
              highlightedRoles={highlightedRoles}
              sitePowerFeedsVisible={sitePowerFeedsVisible}
              power={siteDetail.power}
              heatmap={heatmap}
              powerChainRackIds={powerChainRackIds}
              selectedPanel={selectedPowerSource?.kind === 'panel' ? selectedPowerSource.name : null}
              onPanelClick={onPanelClick}
              dcLinksVisible={dcLinksVisible}
              internalLinksVisible={internalLinksVisible}
              bgpVisible={bgpVisible}
              cableLive={cableLive}
              siteSummary={siteSummary}
              effectiveCableMode={effectiveCableMode}
              siteLens={siteLens}
              hoveredRackId={hoveredRackId}
              onHoverRack={onHoverRack}
              hoveredSiteLinkKey={hoveredSiteLinkKey}
              onHoverSiteLink={onHoverSiteLink}
              selectedLinkKey={selectedLinkKey}
              selectedBgpStubId={selectedBgpStubId}
              selectedSiteInternalKey={selectedSiteInternalKey}
              onSelectDcLink={onSelectDcLink}
              onSelectInternalLink={onSelectInternalLink}
              onSelectBgpStub={onSelectBgpStub}
              deviceTelemetry={deviceTelemetry}
              telemetryAvailable={telemetryAvailable}
              sitePowerTelemetry={sitePowerTelemetry}
              powerTelemetryAvailable={powerTelemetryAvailable}
              powerScale={powerScale}
              focusedPowerRoom={focusedPowerRoom}
              siteThermalModel={siteThermalModel}
            />
          )}
          {level === 'rack' && selectedRack && selectedPlacement && (
            <RackLevel
              rack={selectedRack}
              placement={selectedPlacement}
              cables={rackCables}
              lldpSegments={lldpSegments}
              napalmAvailable={napalmAvailable}
              onDeviceClick={onDeviceClick}
              onClickCable={onClickCable}
              onJumpToRack={onJumpToRack}
              selectedDeviceId={selectedDeviceId}
              visible
              heatmap={heatmap}
              highlightedRoles={highlightedRoles}
              siteSubnets={siteSubnets}
              cableLive={cableLive}
              telemetry={telemetry}
              telemetryPending={telemetryPending}
              effectiveCableMode={effectiveCableMode}
              rackSummary={rackSummary}
              deviceTelemetry={deviceTelemetry}
              sitePowerTelemetry={sitePowerTelemetry}
            />
          )}
        </PulseClockProvider>
        <CameraRig />
    </Canvas>
  )
}
