import { useEffect, useMemo, useRef } from 'react'
import { Billboard, Html, Instance, Instances, Text } from '@react-three/drei'
import { MeshBasicMaterial, MeshStandardMaterial } from 'three'
import {
  buildSiteThermalModel,
  compactBps,
  computePowerDomain,
  computeRackThermal,
  formatDiscardRateCompact,
  formatErrorRateCompact,
  powerRampHex,
  rackHardwareRollup,
  thermalColor,
  type CableLive,
  type LldpCableSegment,
  type PowerScale,
  type RackHardwareRollup,
  type RackLivePower,
  type RackPlacement,
  type RackThermalSummary,
  type SiteDevicesTelemetry,
  type SitePowerTelemetry,
  type SiteThermalModel,
} from '@net3d/shared'
import type { SiteCable, SitePower, SiteRack } from '../hooks/useSiteDetail'
import { theme } from '../theme'
import { useAppStore, type CableColorMode, type SiteLens } from '../store/useAppStore'
import { useEditStore } from '../store/useEditStore'
import { useComputedSiteLayout } from '../hooks/useComputedSiteLayout'
import { EditableRacks } from './EditableRacks'
import { Rooms } from './Rooms'
import { RoomDrawer } from './RoomDrawer'
import { SiteHall } from './SiteHall'
import { SiteCables } from './cables'
import { RoomPower } from './power'
import { SiteDcLinks } from './dclinks'
import { SiteThermalOverlay } from './SiteThermalOverlay'
import { buildRoleMarkers, racksWithRole, type RoleMarker } from '../lib/roleHighlight'
import { hasSitePowerInfra } from '../lib/powerOverlay'
import { rackAggregate, specsColor } from '../lib/specsHeatmap'
import { computeRackCapacity } from '../lib/rackCapacity'
import { collectSubnets, rackDominantSubnet, subnetColor } from '../lib/subnetColoring'
import { formatWatts } from '../lib/units'
import { DOWN_ALERT_COLOR, ERROR_ALERT_COLOR, formatPct } from '../lib/liveTelemetry'
import {
  buildRackFrontStrip,
  buildRackTopMeter,
  formatRackPowerTooltip,
  formatRackThermalTooltip,
  isSitePowerActive,
  isSiteThermalActive,
  rackEdgeBeaconPosition,
  resolveSiteRackColor,
  type RackTopMeter,
} from '../lib/siteHall'
import {
  shouldUseCorridorLod,
  type SiteRackSummary,
  type SiteTelemetrySummary,
} from '../lib/siteTelemetry'
import type { HeatmapView } from './RackLevel'
import { createEmissiveInstancedMaterial } from './emissiveInstancedMaterial'
import { usePulseMaterialRef } from './errorPulse'
import { PersistentInstances, type InstanceDatum } from './PersistentInstances'

/** Hide individual rack labels once the camera is farther than span * this. */
const RACK_LABEL_THRESHOLD = 0.9

const rackTipStyle: React.CSSProperties = {
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
  transform: 'translate(-50%, -115%)',
  background: 'rgba(255,255,255,0.97)',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  boxShadow: '0 3px 10px rgba(15,23,42,0.16)',
  padding: '6px 9px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 10.5,
  lineHeight: 1.4,
}

function RackTopMeters({ meters }: { meters: RackTopMeter[] }) {
  const downMatRef = useRef<MeshStandardMaterial | null>(null)
  const errMatRef = useRef<MeshStandardMaterial | null>(null)

  const materials = useMemo(() => {
    const track = new MeshBasicMaterial({ color: '#cbd5e1' })
    const healthy = createEmissiveInstancedMaterial({ emissiveIntensity: 0.85, toneMapped: false })
    const down = new MeshStandardMaterial({
      color: DOWN_ALERT_COLOR,
      emissive: DOWN_ALERT_COLOR,
      emissiveIntensity: 1.1,
      toneMapped: false,
    })
    const err = new MeshStandardMaterial({
      color: ERROR_ALERT_COLOR,
      emissive: ERROR_ALERT_COLOR,
      emissiveIntensity: 0.9,
      toneMapped: false,
    })
    return { track, healthy, down, err }
  }, [])

  downMatRef.current = materials.down
  errMatRef.current = materials.err

  useEffect(() => {
    return () => {
      materials.track.dispose()
      materials.healthy.dispose()
      materials.down.dispose()
      materials.err.dispose()
    }
  }, [materials])

  const { trackItems, healthyItems, downItems, errorItems } = useMemo(() => {
    const tracks: InstanceDatum[] = []
    const healthy: InstanceDatum[] = []
    const downs: InstanceDatum[] = []
    const errs: InstanceDatum[] = []
    for (const m of meters) {
      tracks.push({
        position: [m.x, m.y - 0.004, m.z],
        scale: [m.trackW, 0.018, m.trackD],
      })
      if (m.down) {
        downs.push({
          position: [m.fillCenterX, m.y, m.fillCenterZ],
          scale: [m.fillW, 0.03, m.fillD],
        })
      } else if (m.erroring) {
        errs.push({
          position: [m.fillCenterX, m.y, m.fillCenterZ],
          scale: [m.fillW, 0.028, m.fillD],
        })
      } else {
        healthy.push({
          position: [m.fillCenterX, m.y, m.fillCenterZ],
          scale: [m.fillW, 0.026, m.fillD],
          color: m.color,
        })
      }
    }
    return { trackItems: tracks, healthyItems: healthy, downItems: downs, errorItems: errs }
  }, [meters])

  usePulseMaterialRef(downMatRef, downItems.length > 0 ? 'down' : null)
  usePulseMaterialRef(errMatRef, errorItems.length > 0 ? 'error' : null)

  if (meters.length === 0) return null
  const cap = Math.max(64, meters.length)
  return (
    <>
      <PersistentInstances
        items={trackItems}
        capacityHint={cap}
        material={materials.track}
        useInstanceColor={false}
      />
      <PersistentInstances
        items={healthyItems}
        capacityHint={cap}
        material={materials.healthy}
        useInstanceColor
      />
      <PersistentInstances
        items={downItems}
        capacityHint={16}
        material={materials.down}
        useInstanceColor={false}
      />
      <PersistentInstances
        items={errorItems}
        capacityHint={16}
        material={materials.err}
        useInstanceColor={false}
      />
    </>
  )
}

function Racks({
  placements,
  onRackClick,
  span,
  highlightActive,
  matchedRackIds,
  heatColorByRack = null,
  powerChainRackIds = null,
  siteSummary,
  rackHardwareById,
  rackThermalById,
  rackPowerById,
  siteLens = 'all',
  focusedRackIds = null,
  hoveredRackId = null,
  onHoverRack,
}: {
  placements: RackPlacement[]
  onRackClick: (rackId: string) => void
  span: number
  highlightActive: boolean
  matchedRackIds: Set<string>
  heatColorByRack?: Map<string, string> | null
  powerChainRackIds?: Set<string> | null
  siteSummary?: SiteTelemetrySummary
  rackHardwareById?: Map<string, RackHardwareRollup>
  rackThermalById?: Map<string, RackThermalSummary>
  rackPowerById?: Map<string, RackLivePower>
  siteLens?: SiteLens
  /** Racks participating in the currently hovered/selected DC or internal link. */
  focusedRackIds?: Set<string> | null
  hoveredRackId?: string | null
  onHoverRack?: (rackId: string | null) => void
}) {
  const showRackLabels = useAppStore((s) =>
    s.siteViewDistance === null || s.siteViewDistance < span * RACK_LABEL_THRESHOLD,
  )

  const meters = useMemo<RackTopMeter[]>(() => {
    if (!siteSummary) return []
    const out: RackTopMeter[] = []
    for (const p of placements) {
      const m = buildRackTopMeter(p, siteSummary.byRack.get(p.rackId))
      if (m) out.push(m)
    }
    return out
  }, [placements, siteSummary])

  const frontStrips = useMemo(() => placements.map(buildRackFrontStrip), [placements])

  const dcBeaconPlacements = useMemo(() => {
    if (!siteSummary) return []
    return placements.filter((p) => siteSummary.byRack.get(p.rackId)?.hasDcLink)
  }, [placements, siteSummary])

  const hwFaultBeaconPlacements = useMemo(() => {
    if (!rackHardwareById) return []
    return placements.filter((p) => (rackHardwareById.get(p.rackId)?.faultCount ?? 0) > 0)
  }, [placements, rackHardwareById])

  const hoveredPlacement = hoveredRackId ? placements.find((p) => p.rackId === hoveredRackId) : undefined
  const hoveredSummary: SiteRackSummary | undefined = hoveredRackId
    ? siteSummary?.byRack.get(hoveredRackId)
    : undefined
  const hoveredHw: RackHardwareRollup | undefined = hoveredRackId
    ? rackHardwareById?.get(hoveredRackId)
    : undefined
  const hoveredPower: RackLivePower | undefined = hoveredRackId
    ? rackPowerById?.get(hoveredRackId)
    : undefined
  const hoveredThermal: RackThermalSummary | undefined = hoveredRackId
    ? rackThermalById?.get(hoveredRackId)
    : undefined

  const rackMaterials = useMemo(() => {
    const body = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.48, metalness: 0.35 })
    const front = new MeshStandardMaterial({ color: '#334155', roughness: 0.65, metalness: 0.25 })
    const dcBeacon = new MeshStandardMaterial({
      color: theme.map.circuit,
      emissive: theme.map.circuit,
      emissiveIntensity: 0.8,
      toneMapped: false,
    })
    const hwFault = new MeshStandardMaterial({
      color: '#ef4444',
      emissive: '#ef4444',
      emissiveIntensity: 1.4,
      toneMapped: false,
    })
    return { body, front, dcBeacon, hwFault }
  }, [])

  useEffect(() => {
    return () => {
      rackMaterials.body.dispose()
      rackMaterials.front.dispose()
      rackMaterials.dcBeacon.dispose()
      rackMaterials.hwFault.dispose()
    }
  }, [rackMaterials])

  const rackBodyItems = useMemo<InstanceDatum[]>(
    () =>
      placements.map((p) => {
        const sum = siteSummary?.byRack.get(p.rackId)
        const dimByLens = siteLens === 'dc' && !sum?.hasDcLink && !sum?.hasBgp
        const color = resolveSiteRackColor({
          rackId: p.rackId,
          hoveredRackId,
          focusedRackIds,
          powerChainRackIds,
          dimByLens,
          heatColorByRack,
          highlightActive,
          matchedRackIds,
          hasDcLink: Boolean(sum?.hasDcLink),
        })
        return {
          position: [p.x, p.height / 2, p.z],
          scale: [p.width, p.height, p.depth],
          color,
        }
      }),
    [
      placements,
      siteSummary,
      siteLens,
      hoveredRackId,
      focusedRackIds,
      powerChainRackIds,
      heatColorByRack,
      highlightActive,
      matchedRackIds,
    ],
  )

  const frontStripItems = useMemo<InstanceDatum[]>(
    () => frontStrips.map((s) => ({ position: s.position, scale: s.scale })),
    [frontStrips],
  )

  const dcBeaconItems = useMemo<InstanceDatum[]>(
    () =>
      dcBeaconPlacements.map((p) => ({
        position: rackEdgeBeaconPosition(p, 'rear', 0.04),
        scale: [0.14, 0.06, 0.14],
      })),
    [dcBeaconPlacements],
  )

  const hwFaultBeaconItems = useMemo<InstanceDatum[]>(
    () =>
      hwFaultBeaconPlacements.map((p) => ({
        position: rackEdgeBeaconPosition(p, 'front', 0.08),
        scale: [0.22, 0.12, 0.22],
      })),
    [hwFaultBeaconPlacements],
  )

  const handleRackClickIndex = (index: number) => {
    const p = placements[index]
    if (p) onRackClick(p.rackId)
  }

  const handleRackHoverIndex = (index: number | null) => {
    if (index === null) {
      onHoverRack?.(null)
      document.body.style.cursor = 'auto'
      return
    }
    const p = placements[index]
    if (p) {
      onHoverRack?.(p.rackId)
      document.body.style.cursor = 'pointer'
    }
  }

  const cap = Math.max(64, placements.length)

  return (
    <>
      <PersistentInstances
        items={rackBodyItems}
        capacityHint={cap}
        material={rackMaterials.body}
        useInstanceColor
        onClickIndex={handleRackClickIndex}
        onHoverIndex={handleRackHoverIndex}
      />

      {/* Flush front-door bezel panels so cold-aisle facing direction reads clearly in 3D */}
      <PersistentInstances
        items={frontStripItems}
        capacityHint={cap}
        material={rackMaterials.front}
        useInstanceColor={false}
      />

      {/* Top-rim live utilization strips across all monitored racks */}
      <RackTopMeters meters={meters} />

      {/* Subtle top-rear cyan beacon marking border racks that terminate inter-DC circuits */}
      <PersistentInstances
        items={dcBeaconItems}
        capacityHint={16}
        material={rackMaterials.dcBeacon}
        useInstanceColor={false}
      />

      {/* Always-visible 3D crimson hardware fault beacon atop racks with PSU/fan/thermal faults */}
      <PersistentInstances
        items={hwFaultBeaconItems}
        capacityHint={16}
        material={rackMaterials.hwFault}
        useInstanceColor={false}
      />

      {showRackLabels &&
        placements.map((p, i) => (
          <Billboard
            key={`label-${p.rackId}`}
            position={[p.x, p.height + 0.25 + (i % 3) * 0.34, p.z]}
          >
            <Text
              fontSize={0.16}
              color={hoveredRackId === p.rackId ? theme.text.primary : theme.text.onScene}
              anchorX="center"
              anchorY="bottom"
              raycast={() => null}
            >
              {p.name}
            </Text>
          </Billboard>
        ))}

      {/* Rich floating hover tooltip for the hovered 3D rack */}
      {hoveredPlacement && (
        <Html
          position={[hoveredPlacement.x, hoveredPlacement.height + 0.35, hoveredPlacement.z]}
          zIndexRange={[105, 0]}
          style={{ pointerEvents: 'none' }}
        >
          <div style={rackTipStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: theme.text.primary }}>
              <span>{hoveredPlacement.name}</span>
              {hoveredSummary?.hasDcLink && (
                <span
                  style={{
                    fontSize: 9,
                    padding: '1px 4px',
                    borderRadius: 3,
                    background: '#e0f2fe',
                    color: '#0369a1',
                  }}
                >
                  DC BORDER
                </span>
              )}
            </div>
            {hoveredSummary && (
              <>
                <div style={{ color: theme.text.secondary, fontSize: 9.5 }}>
                  {`${hoveredSummary.location} · ${hoveredSummary.usedU}/${hoveredSummary.uHeight}U · ${hoveredSummary.activeDeviceCount}/${hoveredSummary.deviceCount} dev`}
                  {hoveredSummary.powerW > 0 ? ` · ${formatWatts(hoveredSummary.powerW)}` : ''}
                </div>
                {(hoveredSummary.rxBps !== null || hoveredSummary.txBps !== null || hoveredSummary.stale) && (
                  <div style={{ fontWeight: 600, color: hoveredSummary.color ?? theme.text.primary, marginTop: 2 }}>
                    {hoveredSummary.stale
                      ? 'telemetry stale'
                      : `↓${compactBps(hoveredSummary.rxBps ?? 0)} ↑${compactBps(hoveredSummary.txBps ?? 0)}${hoveredSummary.maxPct !== null ? ` · peak ${formatPct(hoveredSummary.maxPct)}%` : ''}`}
                  </div>
                )}
                {hoveredSummary.downCount > 0 && (
                  <div style={{ fontWeight: 700, color: DOWN_ALERT_COLOR, fontSize: 9.5 }}>
                    {`⚠ ${hoveredSummary.downCount} link${hoveredSummary.downCount === 1 ? '' : 's'} DOWN`}
                  </div>
                )}
                {hoveredSummary.errorRate > 0 && (
                  <div style={{ fontWeight: 700, color: ERROR_ALERT_COLOR, fontSize: 9.5 }}>
                    {`⚠ Active errors ${formatErrorRateCompact(hoveredSummary.errorRate)}`}
                  </div>
                )}
                {hoveredSummary.downCount === 0 && hoveredSummary.errorRate === 0 && hoveredSummary.discardRate > 0 && (
                  <div style={{ fontWeight: 700, color: theme.alert.warnDark, fontSize: 9.5 }}>
                    {`⚠ Active discards ${formatDiscardRateCompact(hoveredSummary.discardRate)}`}
                  </div>
                )}
                {(() => {
                  const pwrLine = formatRackPowerTooltip(hoveredPower)
                  return pwrLine ? (
                    <div
                      style={{
                        color: hoveredPower?.breakerTripped ? ERROR_ALERT_COLOR : '#c2410c',
                        fontWeight: 600,
                        fontSize: 9.5,
                      }}
                    >
                      {`⚡ ${pwrLine}`}
                    </div>
                  ) : null
                })()}
                {(() => {
                  const hwLine = formatRackThermalTooltip(hoveredHw, hoveredThermal)
                  return hwLine ? (
                    <div style={{ color: theme.text.secondary, fontSize: 9.5 }}>{hwLine}</div>
                  ) : null
                })()}
                {hoveredHw && hoveredHw.faultCount > 0 && (
                  <div style={{ fontWeight: 700, color: ERROR_ALERT_COLOR, fontSize: 9.5 }}>
                    {`⚠ Hardware fault: ${hoveredHw.faultReasons.slice(0, 2).join(', ')}`}
                  </div>
                )}
                {hoveredSummary.dcPeers.length > 0 && (
                  <div style={{ color: '#0369a1', fontSize: 9.5 }}>
                    {`DC links: → ${hoveredSummary.dcPeers.join(', ')}`}
                  </div>
                )}
                {hoveredSummary.topPeers.length > 0 && (
                  <div style={{ color: theme.text.secondary, fontSize: 9.5 }}>
                    {`Trunks (${hoveredSummary.internalTrunkCount}): ${hoveredSummary.topPeers.join(', ')}`}
                  </div>
                )}
              </>
            )}
            <div style={{ color: theme.text.muted, fontSize: 9, marginTop: 1 }}>click to open 3D cabinet</div>
          </div>
        </Html>
      )}
    </>
  )
}

/** Per-device role markers — a glowing band on each matching rack's front face. */
function RoleMarkers({ markers }: { markers: RoleMarker[] }) {
  const byColor = useMemo(() => {
    const groups = new Map<string, RoleMarker[]>()
    for (const m of markers) {
      const g = groups.get(m.color)
      if (g) g.push(m)
      else groups.set(m.color, [m])
    }
    return [...groups.entries()]
  }, [markers])

  return (
    <>
      {byColor.map(([color, group]) => (
        <Instances key={color} frustumCulled={false} raycast={NOOP_RAYCAST}>
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.8} toneMapped={false} />
          {group.map((m, i) => (
            <Instance key={i} position={m.position} scale={m.scale} />
          ))}
        </Instances>
      ))}
    </>
  )
}

const NOOP_RAYCAST = () => null

/** Skip expensive SiteLevel rollups & SiteHall reconciliation when hidden in Rack View. */
export function shouldComputeSiteRollups(visible: boolean): boolean {
  return visible
}

/** Discrete boolean LOD threshold for Corridor LOD so camera orbit floats never re-render SiteLevel. */
export function selectCorridorLodZoomedOut(siteViewDistance: number | null, span: number): boolean {
  return siteViewDistance === null || siteViewDistance > span * 0.85
}

const EMPTY_HARDWARE_MAP = new Map<string, RackHardwareRollup>()
const EMPTY_POWER_MAP = new Map<string, RackLivePower>()
const EMPTY_THERMAL_MAP = new Map<string, RackThermalSummary>()

export function SiteLevel({
  racks,
  cables,
  lldpSegments = [],
  onRackClick,
  visible,
  highlightedRoles,
  sitePowerFeedsVisible = true,
  power,
  heatmap = null,
  powerChainRackIds = null,
  selectedPanel = null,
  onPanelClick,
  dcLinksVisible = true,
  internalLinksVisible = true,
  bgpVisible = false,
  cableLive,
  siteSummary,
  effectiveCableMode = 'live',
  siteLens = 'all',
  hoveredRackId: hoveredRackIdProp,
  onHoverRack,
  hoveredSiteLinkKey: hoveredSiteLinkKeyProp,
  onHoverSiteLink,
  selectedLinkKey = null,
  selectedBgpStubId = null,
  selectedSiteInternalKey = null,
  onSelectDcLink,
  onSelectInternalLink,
  onSelectBgpStub,
  deviceTelemetry,
  telemetryAvailable,
  sitePowerTelemetry,
  powerTelemetryAvailable,
  powerScale = 'fixed',
  focusedPowerRoom = null,
  siteThermalModel: siteThermalModelProp,
}: {
  racks: SiteRack[]
  cables: SiteCable[]
  lldpSegments?: LldpCableSegment[]
  siteName?: string
  onRackClick: (rackId: string) => void
  visible: boolean
  highlightedRoles: Set<string>
  sitePowerFeedsVisible?: boolean
  power?: SitePower
  heatmap?: HeatmapView | null
  powerChainRackIds?: Set<string> | null
  selectedPanel?: string | null
  onPanelClick?: (name: string) => void
  dcLinksVisible?: boolean
  internalLinksVisible?: boolean
  bgpVisible?: boolean
  cableLive?: Map<string, CableLive>
  siteSummary?: SiteTelemetrySummary
  effectiveCableMode?: CableColorMode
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
  deviceTelemetry?: SiteDevicesTelemetry
  telemetryAvailable?: boolean
  sitePowerTelemetry?: SitePowerTelemetry
  powerTelemetryAvailable?: boolean
  powerScale?: PowerScale
  focusedPowerRoom?: string | null
  siteThermalModel?: SiteThermalModel | null
}) {
  const colorMode = useAppStore((s) => s.colorMode)
  const storeHoveredRackId = useAppStore((s) => s.hoveredRackId)
  const storeHoveredSiteLinkKey = useAppStore((s) => s.hoveredSiteLinkKey)
  const hoveredRackId = hoveredRackIdProp !== undefined ? hoveredRackIdProp : storeHoveredRackId
  const hoveredSiteLinkKey = hoveredSiteLinkKeyProp !== undefined ? hoveredSiteLinkKeyProp : storeHoveredSiteLinkKey
  const thermalMetric = useAppStore((s) => s.thermalMetric)
  const thermalScale = useAppStore((s) => s.thermalScale)
  const focusedThermalZoneId = useAppStore((s) => s.focusedThermalZoneId)
  const setFocusedThermalZoneId = useAppStore((s) => s.setFocusedThermalZoneId)
  const editModeActive = useEditStore((s) => s.editModeActive)
  const workingPlacements = useEditStore((s) => s.workingPlacements)
  const workingRooms = useEditStore((s) => s.workingRooms)
  const addRoomMode = useEditStore((s) => s.addRoomMode)
  const selectedRoomId = useEditStore((s) => s.selectedRoomId)
  const selectRoom = useEditStore((s) => s.selectRoom)
  const editFloor = useEditStore((s) => s.floor)
  const { placements, bounds, rooms } = useComputedSiteLayout(racks)

  const size = {
    x: bounds.max.x - bounds.min.x,
    y: bounds.max.y - bounds.min.y,
    z: bounds.max.z - bounds.min.z,
  }
  const center = {
    x: (bounds.max.x + bounds.min.x) / 2,
    z: (bounds.max.z + bounds.min.z) / 2,
  }
  const span = Math.max(size.x, size.z, 4)
  // Discrete boolean LOD selector: avoids re-rendering SiteLevel on every continuous orbit float update
  const corridorLodZoomedOut = useAppStore((s) => selectCorridorLodZoomedOut(s.siteViewDistance, span))
  const computeRollups = shouldComputeSiteRollups(visible)

  const floorEdit = editModeActive && editFloor
  const floorSizeX = floorEdit ? editFloor!.width : size.x
  const floorSizeZ = floorEdit ? editFloor!.depth : size.z
  const floorCx = floorEdit ? 0 : center.x
  const floorCz = floorEdit ? 0 : center.z

  const highlightActive = highlightedRoles.size > 0
  const matchedRackIds = useMemo(
    () => racksWithRole(racks, highlightedRoles),
    [racks, highlightedRoles],
  )
  const markers = useMemo(
    () => buildRoleMarkers(racks, placements, highlightedRoles),
    [racks, placements, highlightedRoles],
  )
  const heatColorByRack = useMemo(() => {
    if (!heatmap) return null
    const m = new Map<string, string>()
    for (const r of racks) {
      m.set(r.id, specsColor(rackAggregate(r, heatmap.metric, 'mean'), heatmap.min, heatmap.max))
    }
    return m
  }, [racks, heatmap])
  const capacityColorByRack = useMemo(() => {
    if (colorMode !== 'capacity') return null
    const m = new Map<string, string>()
    for (const r of racks) m.set(r.id, specsColor(computeRackCapacity(r).fill * 100, 0, 100))
    return m
  }, [colorMode, racks])
  const subnetColorByRack = useMemo(() => {
    if (colorMode !== 'subnet') return null
    const subnets = collectSubnets(racks)
    const m = new Map<string, string>()
    for (const r of racks) {
      const s = rackDominantSubnet(r)
      if (s) m.set(r.id, subnetColor(s, subnets))
    }
    return m
  }, [colorMode, racks])
  const rackHardwareById = useMemo(() => {
    if (!computeRollups) return EMPTY_HARDWARE_MAP
    const m = new Map<string, RackHardwareRollup>()
    for (const r of racks) {
      m.set(r.id, rackHardwareRollup(r.devices, deviceTelemetry))
    }
    return m
  }, [computeRollups, racks, deviceTelemetry])
  const rackPowerById = useMemo(() => {
    if (!computeRollups || !sitePowerTelemetry) return EMPTY_POWER_MAP
    const m = new Map<string, RackLivePower>()
    for (const r of racks) {
      const rp = sitePowerTelemetry.racks[r.name]
      if (rp) m.set(r.id, rp)
    }
    return m
  }, [computeRollups, racks, sitePowerTelemetry])
  const hasPowerInfra = useMemo(() => hasSitePowerInfra(racks, power), [racks, power])
  const effectivePowerTelemetryAvailable = powerTelemetryAvailable ?? Boolean(sitePowerTelemetry)
  const sitePowerActive = isSitePowerActive({
    siteLens,
    colorMode,
    editModeActive,
    powerTelemetryAvailable: effectivePowerTelemetryAvailable,
    hasPowerInfra,
  })
  const promPowerColorByRack = useMemo(() => {
    if (!computeRollups || !sitePowerActive || !sitePowerTelemetry) return null
    const domain = computePowerDomain(
      racks.map((r) => rackPowerById.get(r.id)?.totalPowerW ?? null),
      powerScale,
    )
    const m = new Map<string, string>()
    for (const r of racks) {
      const w = rackPowerById.get(r.id)?.totalPowerW ?? null
      m.set(r.id, powerRampHex(w, domain))
    }
    return m
  }, [computeRollups, sitePowerActive, sitePowerTelemetry, racks, rackPowerById, powerScale])
  const livePowerColorByRack = useMemo(() => {
    if (!computeRollups) return null
    if (promPowerColorByRack) return promPowerColorByRack
    if (colorMode !== 'livePower') return null
    const vals: number[] = []
    for (const r of racks) {
      const w = rackHardwareById.get(r.id)?.totalPowerW ?? 0
      if (w > 0) vals.push(w)
    }
    const minW = vals.length ? Math.min(...vals) : 0
    const maxW = vals.length ? Math.max(...vals) : 1
    const m = new Map<string, string>()
    for (const r of racks) {
      const w = rackHardwareById.get(r.id)?.totalPowerW ?? 0
      m.set(r.id, w > 0 ? specsColor(w, minW, maxW) : theme.heatmap.noData)
    }
    return m
  }, [computeRollups, promPowerColorByRack, colorMode, racks, rackHardwareById])
  const rackThermalById = useMemo(() => {
    if (!computeRollups) return EMPTY_THERMAL_MAP
    const m = new Map<string, RackThermalSummary>()
    for (const r of racks) {
      m.set(r.id, computeRackThermal(r.devices, deviceTelemetry))
    }
    return m
  }, [computeRollups, racks, deviceTelemetry])
  const siteThermalActive = isSiteThermalActive({
    siteLens,
    colorMode,
    editModeActive,
    telemetryAvailable: telemetryAvailable ?? Boolean(deviceTelemetry),
  })
  const effectiveSiteLens: SiteLens = siteThermalActive ? 'thermal' : sitePowerActive ? 'power' : siteLens
  const siteThermalModel = useMemo(() => {
    if (!computeRollups || !siteThermalActive) return null
    if (siteThermalModelProp !== undefined) return siteThermalModelProp
    return buildSiteThermalModel({
      racks,
      placements,
      savedRooms: rooms,
      deviceTelemetry,
      metric: thermalMetric,
      scale: thermalScale,
    })
  }, [computeRollups, siteThermalActive, siteThermalModelProp, racks, placements, rooms, deviceTelemetry, thermalMetric, thermalScale])
  const thermalColorByRack = useMemo(() => {
    if (!computeRollups) return null
    if (siteThermalModel) return siteThermalModel.rackColorById
    if (colorMode !== 'thermal') return null
    const m = new Map<string, string>()
    for (const r of racks) {
      m.set(r.id, thermalColor(rackHardwareById.get(r.id)?.maxTempC ?? null))
    }
    return m
  }, [computeRollups, siteThermalModel, colorMode, racks, rackHardwareById])
  const rackColors = siteThermalModel
    ? siteThermalModel.rackColorById
    : (promPowerColorByRack ?? heatColorByRack ?? capacityColorByRack ?? subnetColorByRack ?? livePowerColorByRack ?? thermalColorByRack)

  // Adaptive Room-Corridor LOD: collapses large multi-room halls at overview distance, splits on zoom/hover
  const useCorridorLod = useMemo(
    () =>
      shouldUseCorridorLod({
        corridorCount: siteSummary?.corridors.length ?? 0,
        rackCount: racks.length,
        siteViewDistance: corridorLodZoomedOut ? null : 0,
        span,
        lens: effectiveSiteLens,
        focusedRackId: hoveredRackId,
        hoveredSiteLinkKey,
        selectedSiteInternalKey,
      }),
    [siteSummary, racks.length, corridorLodZoomedOut, span, effectiveSiteLens, hoveredRackId, hoveredSiteLinkKey, selectedSiteInternalKey],
  )

  // Racks participating in the currently hovered/selected DC, BGP, corridor, or internal trunk
  const focusedRackIds = useMemo<Set<string> | null>(() => {
    const activeKey =
      hoveredSiteLinkKey ??
      selectedSiteInternalKey ??
      selectedLinkKey ??
      (selectedBgpStubId ? `bgp:${selectedBgpStubId}` : null)
    if (activeKey && siteSummary) {
      if (activeKey.startsWith('dc:')) {
        const dc = siteSummary.dcLinks.find((d) => d.key === activeKey)
        return dc && dc.borderRackIds.length > 0 ? new Set(dc.borderRackIds) : null
      }
      if (activeKey.startsWith('bgp:')) {
        const bgp = siteSummary.bgpLinks.find((b) => b.key === activeKey)
        return bgp && bgp.rackIds.length > 0 ? new Set(bgp.rackIds) : null
      }
      if (activeKey.startsWith('cor:')) {
        const cor = siteSummary.corridors.find((c) => c.key === activeKey)
        return cor ? new Set(cor.rackIds) : null
      }
      if (activeKey.startsWith('int:')) {
        const trk = siteSummary.internalTrunks.find((t) => t.key === activeKey)
        return trk ? new Set([trk.rackIdA, trk.rackIdB]) : null
      }
    }
    if (siteThermalModel && focusedThermalZoneId) {
      const zone = siteThermalModel.hotZones.find((z) => z.id === focusedThermalZoneId)
      return zone ? new Set(zone.rackIds) : null
    }
    if (sitePowerActive && focusedPowerRoom) {
      const matching = racks.filter((r) => (r.location?.trim() || 'Unassigned') === focusedPowerRoom).map((r) => r.id)
      return matching.length > 0 ? new Set(matching) : null
    }
    return null
  }, [hoveredSiteLinkKey, selectedSiteInternalKey, selectedLinkKey, selectedBgpStubId, siteSummary, siteThermalModel, focusedThermalZoneId, sitePowerActive, focusedPowerRoom, racks])

  return (
    <group visible={visible}>
      <directionalLight position={[center.x + 6, 12, center.z + 8]} intensity={1.3} />
      <directionalLight position={[center.x - 6, 8, center.z - 8]} intensity={0.5} />

      {visible && (
        <SiteHall
          bounds={bounds}
          floorCx={floorCx}
          floorCz={floorCz}
          floorSizeX={floorSizeX}
          floorSizeZ={floorSizeZ}
          racks={racks}
          placements={placements}
          savedRooms={rooms}
          editModeActive={editModeActive}
        />
      )}

      {visible && !editModeActive && (
        <Racks
          placements={placements}
          onRackClick={onRackClick}
          span={span}
          highlightActive={highlightActive}
          matchedRackIds={matchedRackIds}
          heatColorByRack={rackColors}
          powerChainRackIds={powerChainRackIds}
          siteSummary={siteSummary}
          rackHardwareById={rackHardwareById}
          rackThermalById={rackThermalById}
          rackPowerById={rackPowerById}
          siteLens={effectiveSiteLens}
          focusedRackIds={focusedRackIds}
          hoveredRackId={hoveredRackId}
          onHoverRack={onHoverRack}
        />
      )}

      {visible && siteThermalModel && (
        <SiteThermalOverlay
          model={siteThermalModel}
          focusedZoneId={focusedThermalZoneId}
          onSelectZone={setFocusedThermalZoneId}
        />
      )}

      {visible && editModeActive && <EditableRacks placements={workingPlacements} />}

      {visible && editModeActive && (
        <>
          <Rooms
            rooms={workingRooms}
            placements={workingPlacements}
            interactive={!addRoomMode}
            selectedId={selectedRoomId}
            onSelect={selectRoom}
          />
          {addRoomMode && <RoomDrawer />}
        </>
      )}
      {visible && !editModeActive && rooms.length > 0 && <Rooms rooms={rooms} placements={placements} />}
      {visible && !editModeActive && markers.length > 0 && <RoleMarkers markers={markers} />}
      {visible && !editModeActive && sitePowerActive && (!effectivePowerTelemetryAvailable || sitePowerFeedsVisible) && (
        <RoomPower
          racks={racks}
          placements={placements}
          power={power}
          onPanelClick={onPanelClick}
          selectedPanel={selectedPanel}
        />
      )}
      {visible &&
        !editModeActive &&
        siteSummary &&
        (dcLinksVisible || bgpVisible || siteSummary.totals.bgpAlertCount > 0) && (
          <SiteDcLinks
            dcLinks={siteSummary.dcLinks}
            dcLinksVisible={dcLinksVisible}
            bgpLinks={siteSummary.bgpLinks}
            bgpVisible={bgpVisible}
            placements={placements}
            bounds={bounds}
            cableColorMode={effectiveCableMode}
            siteLens={effectiveSiteLens}
            hoveredSiteLinkKey={hoveredSiteLinkKey}
            selectedLinkKey={selectedLinkKey}
            selectedBgpStubId={selectedBgpStubId}
            hoveredRackId={hoveredRackId}
            onHoverSiteLink={onHoverSiteLink}
            onSelectDcLink={onSelectDcLink}
            onSelectBgpStub={onSelectBgpStub}
          />
        )}
      {visible && !editModeActive && (
        <SiteCables
          placements={placements}
          bounds={bounds}
          cables={cables}
          lldpSegments={lldpSegments}
          cableLive={cableLive}
          siteSummary={siteSummary}
          useCorridorLod={useCorridorLod}
          effectiveCableMode={effectiveCableMode}
          siteLens={effectiveSiteLens}
          internalLinksVisible={internalLinksVisible}
          hoveredRackId={hoveredRackId}
          hoveredSiteLinkKey={hoveredSiteLinkKey}
          selectedLinkKey={selectedLinkKey}
          selectedBgpStubId={selectedBgpStubId}
          selectedSiteInternalKey={selectedSiteInternalKey}
          onHoverSiteLink={onHoverSiteLink}
          onSelectInternalLink={onSelectInternalLink}
        />
      )}
    </group>
  )
}
