import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Billboard, Edges, Html, Text } from '@react-three/drei'
import {
  BoxGeometry,
  Color,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three'
import {
  cableMedium,
  compactBps,
  device3dFaultCount,
  deviceBestLivePower,
  deviceHaFaultCount,
  devicePortSlotLayout,
  deviceTransform,
  faceLabel,
  faceMatchesView,
  formatBps,
  getCablesForDevice,
  isCriticalDeviceAlarm,
  mapGnmiInterfacesToCables,
  mapInterfacesToCables,
  thermalColor,
  zeroUConsoleBoxes,
  type CableLive,
  type LldpCableSegment,
  type RackPlacement,
  type SiteDevicesTelemetry,
  type SitePowerTelemetry,
  type SiteTelemetry,
} from '@net3d/shared'
import type { SiteCable, SiteDevice, SiteRack } from '../hooks/useSiteDetail'
import { useCapabilities } from '../hooks/useCapabilities'
import { gnmiCoversInterfaces, useNapalm } from '../hooks/useNapalm'
import type { NapalmInterface } from '../components/DevicePanel'
import { theme } from '../theme'
import { useAppStore, type CableColorMode } from '../store/useAppStore'
import { specsColor, type SpecMetric } from '../lib/specsHeatmap'
import { statusColor } from '../lib/statusColors'
import { deviceSubnet, subnetColor } from '../lib/subnetColoring'
import { findEmptySlots } from '../lib/rackCapacity'
import { isPowerCable, pduNameSet } from '../lib/powerOverlay'
import {
  deviceTooltipRows,
  DOWN_ALERT_COLOR,
  ERROR_ALERT_COLOR,
  formatPct,
  liveColor,
  summarizeRackTelemetry,
  type RackTelemetrySummary,
} from '../lib/liveTelemetry'
import {
  buildDeviceBezelMeter,
  createBezelMeterAnimState,
  stepBezelMeterAnim,
  type BezelMeterAnimState,
  type DeviceBezelMeter,
} from '../lib/rackCabinet'
import { getPrefersReducedMotion } from '../lib/reducedMotion'
import { RackCabinet } from './RackCabinet'
import { devicePortEnds, RackCables } from './cables'
import { createEmissiveInstancedMaterial } from './emissiveInstancedMaterial'
import { usePulseMaterialRef } from './errorPulse'
import { PersistentInstances, type InstanceDatum } from './PersistentInstances'
import { RackPower } from './power'

/** Active specs-heatmap metric + its site-wide range; null = recolor by role. */
export interface HeatmapView {
  metric: SpecMetric
  min: number
  max: number
}

interface PlacedDevice {
  device: SiteDevice
  box: { x: number; y: number; z: number; w: number; h: number; d: number }
  zeroUIndex?: number
}

interface PortMarker {
  position: [number, number, number]
  scale: [number, number, number]
  color: string
  down: boolean
  erroring: boolean
}

interface BezelMeterEntry {
  deviceId: string
  meter: DeviceBezelMeter
}

const NOOP_RAYCAST = () => {}
const _bmMat4 = new Matrix4()
const _bmPos = new Vector3()
const _bmQuat = new Quaternion()
const _bmScale = new Vector3()
const _bmColor = new Color()

function countNonWhitespaceGlyphs(text: string): number {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 32) n++
  }
  return n
}

/**
 * Guard troika-three-text@0.52.4 against leaking `aTroikaGlyphBounds` WebGLBuffers when the
 * non-whitespace glyph count changes: disposes prior geometry right before `sync()` allocates
 * a resized InstancedBufferAttribute.
 */
export function patchTroikaSyncDisposeOnResize(mesh: {
  text?: string
  geometry?: { dispose?: () => void }
  sync: (cb?: () => void) => void
}): void {
  const patched = mesh as typeof mesh & { __net3dSyncPatched?: boolean }
  if (patched.__net3dSyncPatched) return
  patched.__net3dSyncPatched = true
  const origSync = mesh.sync.bind(mesh)
  let lastGlyphCount: number | null = null
  mesh.sync = (cb?: () => void) => {
    const nextCount = countNonWhitespaceGlyphs(String(mesh.text ?? ''))
    if (lastGlyphCount !== null && nextCount !== lastGlyphCount) {
      mesh.geometry?.dispose?.()
    }
    lastGlyphCount = nextCount
    return origSync(cb)
  }
}

function patchTroikaRef(mesh: unknown): void {
  if (mesh && typeof (mesh as { sync?: unknown }).sync === 'function') {
    patchTroikaSyncDisposeOnResize(
      mesh as { text?: string; geometry?: { dispose?: () => void }; sync: (cb?: () => void) => void },
    )
  }
}

/**
 * Batched 3D live-bandwidth bezel meters across all mounted devices in a rack:
 * 1 static PersistentInstances mesh for all front+rear tracks and 1 InstancedMesh
 * (with emissive vColor shader patch) for all front+rear animated fills, driven by
 * a single `useFrame` loop that goes completely idle once every bar settles.
 */
function RackBezelMeters({ meters }: { meters: readonly BezelMeterEntry[] }) {
  const invalidate = useThree((s) => s.invalidate)
  const animMapRef = useRef<Map<string, BezelMeterAnimState>>(new Map())
  const metersRef = useRef(meters)
  metersRef.current = meters
  const settledRef = useRef(true)

  const trackMat = useMemo(() => new MeshStandardMaterial({ color: '#0f172a', roughness: 0.8 }), [])
  const fillMat = useMemo(
    () => createEmissiveInstancedMaterial({ emissiveIntensity: 0.65, toneMapped: false }),
    [],
  )
  const fillGeom = useMemo(() => new BoxGeometry(1, 1, 1), [])

  useEffect(() => {
    return () => {
      trackMat.dispose()
      fillMat.dispose()
      fillGeom.dispose()
    }
  }, [trackMat, fillMat, fillGeom])

  const trackItems = useMemo<InstanceDatum[]>(() => {
    const out: InstanceDatum[] = []
    for (const { meter: m } of meters) {
      out.push({ position: [m.x, m.y, m.frontZ], scale: [m.trackW, m.h, 0.002] })
      out.push({ position: [m.x, m.y, m.rearZ], scale: [m.trackW, m.h, 0.002] })
    }
    return out
  }, [meters])

  const instanceCount = meters.length * 2
  const capacityRef = useRef(Math.max(64, instanceCount))
  if (instanceCount > capacityRef.current) {
    capacityRef.current = Math.max(instanceCount, capacityRef.current * 2)
  }
  const capacity = capacityRef.current

  const fillMesh = useMemo(() => {
    const inst = new InstancedMesh(fillGeom, fillMat, capacity)
    inst.frustumCulled = false
    inst.raycast = NOOP_RAYCAST
    inst.count = 0
    const colors = new Float32Array(capacity * 3)
    colors.fill(1)
    inst.instanceColor = new InstancedBufferAttribute(colors, 3)
    return inst
  }, [fillGeom, fillMat, capacity])

  useEffect(() => {
    return () => {
      fillMesh.dispose()
    }
  }, [fillMesh])

  const writeFills = (list: readonly BezelMeterEntry[], animMap: Map<string, BezelMeterAnimState>) => {
    fillMesh.count = list.length * 2
    let idx = 0
    for (const { deviceId, meter: m } of list) {
      const st = animMap.get(deviceId) ?? createBezelMeterAnimState(m.fillW, m.color)
      const centerX = m.x - m.trackW / 2 + st.fillW / 2
      _bmColor.set(st.colorHex)

      _bmPos.set(centerX, m.y, m.frontZ + 0.001)
      _bmScale.set(st.fillW, m.h, 0.0025)
      _bmMat4.compose(_bmPos, _bmQuat, _bmScale)
      fillMesh.setMatrixAt(idx, _bmMat4)
      fillMesh.setColorAt(idx, _bmColor)
      idx++

      _bmPos.set(centerX, m.y, m.rearZ - 0.001)
      _bmMat4.compose(_bmPos, _bmQuat, _bmScale)
      fillMesh.setMatrixAt(idx, _bmMat4)
      fillMesh.setColorAt(idx, _bmColor)
      idx++
    }
    fillMesh.instanceMatrix.needsUpdate = true
    if (fillMesh.instanceColor) fillMesh.instanceColor.needsUpdate = true
  }

  useLayoutEffect(() => {
    const animMap = animMapRef.current
    const activeIds = new Set<string>()
    const reduced = getPrefersReducedMotion()
    let anyUnsettled = false

    for (const { deviceId, meter } of meters) {
      activeIds.add(deviceId)
      const prev = animMap.get(deviceId)
      if (!prev) {
        // First appearance: mount at target with no jump
        animMap.set(deviceId, createBezelMeterAnimState(meter.fillW, meter.color))
      } else if (reduced) {
        const snapped = stepBezelMeterAnim(prev, meter.fillW, meter.color, 0, true)
        animMap.set(deviceId, snapped.state)
      } else {
        const probe = stepBezelMeterAnim(prev, meter.fillW, meter.color, 0, false)
        if (probe.settled) {
          animMap.set(deviceId, probe.state)
        } else {
          anyUnsettled = true
        }
      }
    }
    for (const key of animMap.keys()) {
      if (!activeIds.has(key)) animMap.delete(key)
    }

    settledRef.current = !anyUnsettled
    writeFills(meters, animMap)
    invalidate()
  }, [meters, fillMesh, invalidate])

  useFrame((_, delta) => {
    if (settledRef.current) return
    const list = metersRef.current
    const animMap = animMapRef.current
    const reduced = getPrefersReducedMotion()
    let allSettled = true

    for (const { deviceId, meter } of list) {
      const cur = animMap.get(deviceId) ?? createBezelMeterAnimState(meter.fillW, meter.color)
      const next = stepBezelMeterAnim(cur, meter.fillW, meter.color, delta, reduced)
      animMap.set(deviceId, next.state)
      if (!next.settled) allSettled = false
    }

    settledRef.current = allSettled
    writeFills(list, animMap)
    if (!allSettled) invalidate()
  })

  return (
    <group raycast={NOOP_RAYCAST}>
      <PersistentInstances
        items={trackItems}
        capacityHint={Math.max(64, trackItems.length)}
        material={trackMat}
        useInstanceColor={false}
      />
      <primitive object={fillMesh} dispose={null} />
    </group>
  )
}

/** Small face-aware studs on each device's front & rear faces marking connected port slots. */
function PortMarkers({ rackId: _rackId, markers }: { rackId: string; markers: PortMarker[] }) {
  const downMatRef = useRef<MeshStandardMaterial | null>(null)
  const errMatRef = useRef<MeshStandardMaterial | null>(null)

  const materials = useMemo(() => {
    const healthy = createEmissiveInstancedMaterial({ emissiveIntensity: 0.45, toneMapped: true })
    const down = new MeshStandardMaterial({
      color: DOWN_ALERT_COLOR,
      emissive: DOWN_ALERT_COLOR,
      emissiveIntensity: 1.1,
      toneMapped: false,
    })
    const err = new MeshStandardMaterial({
      color: ERROR_ALERT_COLOR,
      emissive: ERROR_ALERT_COLOR,
      emissiveIntensity: 0.85,
      toneMapped: false,
    })
    return { healthy, down, err }
  }, [])

  downMatRef.current = materials.down
  errMatRef.current = materials.err

  useEffect(() => {
    return () => {
      materials.healthy.dispose()
      materials.down.dispose()
      materials.err.dispose()
    }
  }, [materials])

  const { healthyItems, downItems, errorItems } = useMemo(() => {
    const healthy: InstanceDatum[] = []
    const downs: InstanceDatum[] = []
    const errs: InstanceDatum[] = []
    for (const m of markers) {
      if (m.down) {
        downs.push({ position: m.position, scale: m.scale })
      } else if (m.erroring) {
        errs.push({ position: m.position, scale: m.scale })
      } else {
        healthy.push({ position: m.position, scale: m.scale, color: m.color })
      }
    }
    return { healthyItems: healthy, downItems: downs, errorItems: errs }
  }, [markers])

  usePulseMaterialRef(downMatRef, downItems.length > 0 ? 'down' : null)
  usePulseMaterialRef(errMatRef, errorItems.length > 0 ? 'error' : null)

  const cap = Math.max(128, markers.length)
  return (
    <>
      <PersistentInstances
        items={healthyItems}
        capacityHint={cap}
        material={materials.healthy}
        useInstanceColor
      />
      <PersistentInstances
        items={downItems}
        capacityHint={32}
        material={materials.down}
        useInstanceColor={false}
      />
      <PersistentInstances
        items={errorItems}
        capacityHint={32}
        material={materials.err}
        useInstanceColor={false}
      />
    </>
  )
}

/** Translucent green boxes over the rack's free U spans, each labelled "NU free". */
function CapacityMarkers({ rack, placement }: { rack: SiteRack; placement: RackPlacement }) {
  const slots = useMemo(() => findEmptySlots(rack), [rack])
  if (slots.length === 0) return null
  return (
    <>
      {slots.map((slot) => {
        const box = deviceTransform(placement, {
          position: slot.start,
          face: null,
          uHeight: slot.size,
          isFullDepth: true,
        })
        if (!box) return null
        return (
          <group key={slot.start}>
            <mesh position={[box.x, box.y, box.z]} raycast={() => null}>
              <boxGeometry args={[box.w, box.h, box.d]} />
              <meshStandardMaterial
                color="#16a34a"
                emissive="#16a34a"
                emissiveIntensity={0.25}
                transparent
                opacity={0.16}
                depthWrite={false}
              />
            </mesh>
            <Billboard position={[box.x + box.w / 2 + 0.16, box.y, box.z]}>
              <Text fontSize={0.036} color="#15803d" anchorX="left" anchorY="middle">
                {`${slot.size}U free`}
              </Text>
            </Billboard>
          </group>
        )
      })}
    </>
  )
}

const tooltipStyle: React.CSSProperties = {
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
  transform: 'translateY(-100%)',
  background: 'rgba(255,255,255,0.97)',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  boxShadow: '0 2px 8px rgba(15,23,42,0.14)',
  padding: '6px 9px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 11,
  lineHeight: 1.45,
}

/** Shorten long rack-prefixed hostnames (e.g. "AMS1-SRV-01-leaf-1" -> "leaf-1") for crisp 3D labels. */
function compactDeviceLabel(deviceName: string, rackName: string): string {
  const prefix = `${rackName}-`
  return deviceName.startsWith(prefix) && deviceName.length > prefix.length
    ? deviceName.slice(prefix.length)
    : deviceName
}

export function formatRackDeviceLabel(
  shortName: string,
  device: { position: number | null },
  rateSnippet: string,
): string {
  const slot = device.position !== null ? `U${device.position}` : '0U'
  return `${shortName} · ${slot}${rateSnippet}`
}

/** Format live throughput suffix for 3D troika `<Text>` labels using ASCII rx/tx (no missing arrow glyphs). */
export function formatRackDeviceRateSnippet(
  devLive: { rxBps: number | null; txBps: number | null; stale?: boolean } | undefined,
): string {
  if (!devLive) return ''
  if (!devLive.stale && (devLive.rxBps !== null || devLive.txBps !== null)) {
    return ` rx ${compactBps(devLive.rxBps ?? 0)} tx ${compactBps(devLive.txBps ?? 0)}`
  }
  return devLive.stale ? ' stale' : ''
}

export function formatRackDeviceTooltipMeta(device: {
  position: number | null
  face: string | null
  roleName: string
  manufacturer: string
  model: string
}): string {
  const slot =
    device.position !== null ? `U${device.position}` : `0U (${faceLabel(device.face ?? 'REAR', false)})`
  return `${slot} · ${device.roleName} · ${device.manufacturer} ${device.model}`
}

export function deviceMatchesRackView(
  device: { position: number | null; face: string | null; isFullDepth: boolean },
  view: 'front' | 'rear',
): boolean {
  if (device.position === null) {
    return faceMatchesView({ face: device.face ?? 'REAR', isFullDepth: false }, view)
  }
  return faceMatchesView(device, view)
}

export function rackDeviceLabelY(boxY: number, zeroUIndex: number): number {
  return boxY + zeroUIndex * 0.032
}

export function RackLevel({
  rack,
  placement,
  cables,
  lldpSegments = [],
  napalmAvailable = true,
  onDeviceClick,
  onClickCable,
  onJumpToRack,
  selectedDeviceId,
  visible,
  heatmap = null,
  highlightedRoles,
  siteSubnets = [],
  cableLive,
  telemetry,
  telemetryPending = false,
  effectiveCableMode,
  rackSummary: rackSummaryProp,
  deviceTelemetry,
  sitePowerTelemetry,
}: {
  rack: SiteRack
  placement: RackPlacement
  cables: SiteCable[]
  lldpSegments?: LldpCableSegment[]
  napalmAvailable?: boolean
  onDeviceClick: (deviceId: string) => void
  onClickCable?: (cableId: string) => void
  onJumpToRack?: (rackName: string) => void
  selectedDeviceId: string | null
  visible: boolean
  heatmap?: HeatmapView | null
  highlightedRoles: Set<string>
  siteSubnets?: string[]
  cableLive?: Map<string, CableLive>
  telemetry?: SiteTelemetry
  telemetryPending?: boolean
  effectiveCableMode?: CableColorMode
  rackSummary?: RackTelemetrySummary
  deviceTelemetry?: SiteDevicesTelemetry
  sitePowerTelemetry?: SitePowerTelemetry
}) {
  const [hovered, setHovered] = useState<string | null>(null)
  const connectivityVisible = useAppStore((s) => s.connectivityVisible)
  const powerVisible = useAppStore((s) => s.powerVisible)
  const rackView = useAppStore((s) => s.rackView)
  const storeHoveredDeviceId = useAppStore((s) => s.hoveredDeviceId)
  const setHoveredDevice = useAppStore((s) => s.setHoveredDevice)
  const hoveredCableId = useAppStore((s) => s.hoveredCableId)
  const setHoveredCable = useAppStore((s) => s.setHoveredCable)
  const colorMode = useAppStore((s) => s.colorMode)
  const hiddenStatuses = useAppStore((s) => s.hiddenStatuses)
  const ipLabelsVisible = useAppStore((s) => s.ipLabelsVisible)
  const storeCableMode = useAppStore((s) => s.cableColorMode)
  const activeCableMode = effectiveCableMode ?? storeCableMode

  const rackSummary = useMemo(
    () => rackSummaryProp ?? summarizeRackTelemetry(rack, cables, telemetry),
    [rackSummaryProp, rack, cables, telemetry],
  )

  const { telemetryAvailable } = useCapabilities()
  const selectedDevice = rack.devices.find((d) => d.id === selectedDeviceId)
  // Both 3D pointer hover AND RackLivePanel row hover emphasize the same device
  const activeHoverId = hovered ?? storeHoveredDeviceId
  const hoveredDevice = rack.devices.find((d) => d.id === activeHoverId)
  const highlightDeviceName = hoveredDevice?.name ?? selectedDevice?.name ?? null

  const selectedGnmiIfaces = selectedDevice ? telemetry?.devices[selectedDevice.name] : undefined
  const selectedCoveredByGnmi = gnmiCoversInterfaces(selectedGnmiIfaces)
  const waitingForTelemetry = telemetryAvailable && telemetryPending && !selectedCoveredByGnmi
  // Reads DevicePanel's NAPALM cache only for devices not covered by gNMI (after initial site telemetry settles)
  const { data: liveIfaces } = useNapalm<Record<string, NapalmInterface>>(
    napalmAvailable && !selectedCoveredByGnmi && !waitingForTelemetry ? selectedDeviceId : null,
    'get_interfaces',
    { poll: false },
  )
  const liveStatus = useMemo(
    () =>
      selectedDevice
        ? selectedCoveredByGnmi && selectedGnmiIfaces
          ? mapGnmiInterfacesToCables(selectedGnmiIfaces, cables, selectedDevice.name)
          : liveIfaces
            ? mapInterfacesToCables(liveIfaces, cables, selectedDevice.name)
            : undefined
        : undefined,
    [selectedDevice, selectedCoveredByGnmi, selectedGnmiIfaces, liveIfaces, cables],
  )

  const placed = useMemo<PlacedDevice[]>(() => {
    const mounted = rack.devices
      .map((device) => ({ device, box: deviceTransform(placement, device) }))
      .filter((p): p is PlacedDevice => p.box !== null)
    const pods = zeroUConsoleBoxes(placement, rack.devices).map((p, zeroUIndex) => ({ ...p, zeroUIndex }))
    return [...mounted, ...pods]
  }, [rack, placement])

  const visibleDevices = useMemo<PlacedDevice[]>(() => {
    if (colorMode !== 'status' || hiddenStatuses.size === 0) return placed
    return placed.filter((p) => !hiddenStatuses.has(p.device.status.toLowerCase()))
  }, [placed, colorMode, hiddenStatuses])

  // Static per-device port slot layout (depends only on rack/cables, never re-computed on 2s polls)
  const staticPortLayouts = useMemo(() => {
    const pdus = pduNameSet(rack)
    const dataCables = cables.filter((c) => !isPowerCable(c, pdus) && cableMedium(c.type) !== 'power')
    const cableById = new Map(dataCables.map((c) => [c.id, c]))
    return visibleDevices.map(({ device, box }) => ({
      links: getCablesForDevice(dataCables, device.name),
      slots: [...devicePortSlotLayout(box, device, devicePortEnds(dataCables, device.name)).entries()].map(
        ([iface, slot]) => ({
          iface,
          position: [slot.x, slot.y, slot.z + (slot.face === 'front' ? 0.004 : -0.004)] as [number, number, number],
          scale: [Math.max(slot.w * 0.58, 0.004), Math.max(slot.h * 0.55, 0.004), 0.008] as [number, number, number],
        }),
      ),
      cableById,
    }))
  }, [rack, visibleDevices, cables])

  // Render face-aware port studs on BOTH front and rear faces so orbiting reveals real port topology
  const portMarkers = useMemo<PortMarker[]>(() => {
    const linkById = new Map(rackSummary.links.map((l) => [l.cableId, l]))
    const out: PortMarker[] = []
    for (const { links, slots, cableById } of staticPortLayouts) {
      const colorByIface = new Map<string, string>()
      const downByIface = new Set<string>()
      const errByIface = new Set<string>()
      for (const link of links) {
        const rawTel = cableLive?.get(link.cableId)
        const row = linkById.get(link.cableId)
        const isInfraDown = Boolean(row?.isInfraDown)
        const isAnyDown = Boolean(row?.isDown)
        const errActive = !isAnyDown && !!(rawTel && !rawTel.stale && (rawTel.errorRate ?? 0) > 0)
        if (isInfraDown) downByIface.add(link.interfaceName)
        else if (errActive) errByIface.add(link.interfaceName)
        const tel = activeCableMode === 'live' || isAnyDown || errActive ? rawTel : undefined
        const col = isAnyDown
          ? DOWN_ALERT_COLOR
          : errActive
            ? ERROR_ALERT_COLOR
            : tel
              ? liveColor(tel)
              : theme.cable.medium[cableMedium(cableById.get(link.cableId)?.type ?? null)]
        colorByIface.set(link.interfaceName, col)
      }
      for (const slot of slots) {
        out.push({
          position: slot.position,
          scale: slot.scale,
          color: colorByIface.get(slot.iface) ?? theme.cable.medium.other,
          down: downByIface.has(slot.iface),
          erroring: errByIface.has(slot.iface),
        })
      }
    }
    return out
  }, [staticPortLayouts, activeCableMode, cableLive, rackSummary])

  // Devices touched by the currently hovered cable also get subtle highlight
  const cableTouchedDevices = useMemo(() => {
    if (!hoveredCableId) return null
    const row = rackSummary.links.find((l) => l.cableId === hoveredCableId)
    if (!row) return null
    return new Set([row.localDevice, ...(row.remoteDevice ? [row.remoteDevice] : [])])
  }, [hoveredCableId, rackSummary])

  const livePowerRange = useMemo(() => {
    if (colorMode !== 'livePower') return { min: 0, max: 1 }
    const vals: number[] = []
    for (const d of rack.devices) {
      const eff = deviceBestLivePower(d.name, sitePowerTelemetry, deviceTelemetry?.devices[d.name]?.hardware, d.specs?.powerDrawW)
      if (eff.watts !== null) vals.push(eff.watts)
    }
    return {
      min: vals.length ? Math.min(...vals) : 0,
      max: vals.length ? Math.max(...vals) : 1,
    }
  }, [colorMode, rack.devices, sitePowerTelemetry, deviceTelemetry])

  const bezelMeters = useMemo<BezelMeterEntry[]>(() => {
    const out: BezelMeterEntry[] = []
    for (const { device, box } of visibleDevices) {
      const meter = buildDeviceBezelMeter(box, rackSummary.byDevice.get(device.name))
      if (meter) out.push({ deviceId: device.id, meter })
    }
    return out
  }, [visibleDevices, rackSummary])

  const labelRightX = placement.x + placement.width / 2 + 0.215
  const labelLeftX = placement.x - placement.width / 2 - 0.215
  const viewingRear = rackView === 'rear'

  return (
    <group visible={visible}>
      {/* Balanced 3-point cabinet lighting for crisp depth readability */}
      <directionalLight position={[placement.x + 2.5, placement.height + 2.2, placement.z + 4]} intensity={1.15} />
      <directionalLight position={[placement.x - 3.0, placement.height * 0.8, placement.z - 3.2]} intensity={0.55} />

      <RackCabinet
        rack={rack}
        placement={placement}
        powerVisible={powerVisible}
        selectedDeviceId={selectedDeviceId}
        hoveredDeviceId={activeHoverId}
        onDeviceClick={onDeviceClick}
        onHoverDevice={(id) => {
          setHovered(id)
          setHoveredDevice(id)
        }}
      />

      {visibleDevices.map(({ device, box, zeroUIndex }) => {
        const active = device.id === selectedDeviceId
        const hover = device.id === activeHoverId || (cableTouchedDevices?.has(device.name) ?? false)
        const matchesView =
          rackView === 'front' || rackView === 'rear' ? deviceMatchesRackView(device, rackView) : true
        const highlightActive = highlightedRoles.size > 0
        const roleMatch = !highlightActive || highlightedRoles.has(device.roleName)
        const dimmed = !active && !hover && (highlightActive ? !roleMatch : !matchesView)
        const emphasized = highlightActive && roleMatch && !active && !hover
        const devInfo = deviceTelemetry?.devices[device.name]
        const devHw = devInfo?.hardware
        const devFaults = device3dFaultCount(devInfo)
        const boxColor =
          colorMode === 'status'
            ? statusColor(device.status)
            : colorMode === 'subnet'
              ? subnetColor(deviceSubnet(device) ?? '', siteSubnets)
              : colorMode === 'thermal'
                ? thermalColor(devHw && !devHw.stale ? devHw.maxTempC : null)
                : colorMode === 'livePower'
                  ? specsColor(
                      deviceBestLivePower(device.name, sitePowerTelemetry, devHw, device.specs?.powerDrawW).watts ?? undefined,
                      livePowerRange.min,
                      livePowerRange.max,
                    )
                  : heatmap
                    ? specsColor(device.specs?.[heatmap.metric], heatmap.min, heatmap.max)
                    : `#${device.roleColor}`

        const devLive = rackSummary.byDevice.get(device.name)
        const short = compactDeviceLabel(device.name, rack.name)
        const rateSnippet = formatRackDeviceRateSnippet(devLive)
        const showRateInLabel =
          active || hover || /leaf|spine|core|oob|panel|patch/i.test(device.roleName) || (devLive?.maxPct ?? 0) >= 20

        return (
          <group key={device.id}>
            <mesh
              position={[box.x, box.y, box.z]}
              onClick={(e) => {
                e.stopPropagation()
                onDeviceClick(device.id)
              }}
              onPointerOver={(e) => {
                e.stopPropagation()
                setHovered(device.id)
                setHoveredDevice(device.id)
                document.body.style.cursor = 'pointer'
              }}
              onPointerOut={() => {
                setHovered(null)
                setHoveredDevice(null)
                document.body.style.cursor = 'auto'
              }}
            >
              <boxGeometry args={[box.w, box.h, box.d]} />
              <meshStandardMaterial
                color={boxColor}
                emissive={boxColor}
                emissiveIntensity={
                  active ? 0.75 : hover ? 0.5 : emphasized ? 0.65 : dimmed ? 0.1 : 0.2
                }
                roughness={0.5}
                metalness={0.28}
                transparent
                opacity={dimmed ? 0.35 : 1}
              />
              <Edges color={active || hover ? theme.cable.highlight : '#334155'} />
            </mesh>

            {/* Always-visible 3D crimson hardware/alarm fault LED strips on front & rear bezel */}
            {devFaults > 0 && (
              <group raycast={() => null}>
                <mesh position={[box.x - box.w / 2 + 0.025, box.y, box.z + box.d / 2 + 0.004]} raycast={() => null}>
                  <boxGeometry args={[0.024, Math.max(box.h * 0.65, 0.016), 0.006]} />
                  <meshStandardMaterial color="#ef4444" emissive="#ef4444" emissiveIntensity={1.5} toneMapped={false} />
                </mesh>
                <mesh position={[box.x - box.w / 2 + 0.025, box.y, box.z - box.d / 2 - 0.004]} raycast={() => null}>
                  <boxGeometry args={[0.024, Math.max(box.h * 0.65, 0.016), 0.006]} />
                  <meshStandardMaterial color="#ef4444" emissive="#ef4444" emissiveIntensity={1.5} toneMapped={false} />
                </mesh>
              </group>
            )}

            {/* Concise, non-overlapping label anchored cleanly outside the right vertical cable manager */}
            <Billboard position={[labelRightX, rackDeviceLabelY(box.y, zeroUIndex ?? 0), box.z]}>
              <Text
                ref={patchTroikaRef}
                fontSize={0.023}
                color={active || hover ? theme.text.primary : theme.text.secondary}
                anchorX={viewingRear ? 'right' : 'left'}
                anchorY="middle"
                fillOpacity={dimmed ? 0.35 : 1}
              >
                {formatRackDeviceLabel(short, device, showRateInLabel ? rateSnippet : '')}
              </Text>
            </Billboard>

            {ipLabelsVisible && device.primaryIp && (
              <Billboard position={[labelLeftX, rackDeviceLabelY(box.y, zeroUIndex ?? 0), box.z]}>
                <Text
                  fontSize={0.022}
                  color={theme.hud.accent}
                  anchorX={viewingRear ? 'left' : 'right'}
                  anchorY="middle"
                >
                  {device.primaryIp.split('/')[0]}
                </Text>
              </Billboard>
            )}
          </group>
        )
      })}

      {/* Batched front + rear live-bandwidth bezel meters (2 draw calls total across all devices) */}
      <RackBezelMeters meters={bezelMeters} />

      {/* Rich device hover tooltip: aggregate live Rx/Tx + top 5 documented & described links */}
      {(() => {
        const hp = visibleDevices.find((p) => p.device.id === hovered)
        if (!hp) return null
        const d = hp.device
        const devLive = rackSummary.byDevice.get(d.name)
        const devInfo = deviceTelemetry?.devices[d.name]
        const devHw = devInfo?.hardware
        const devFaults = device3dFaultCount(devInfo)
        const haFaults = deviceHaFaultCount(devHw)
        const critMajorAlarms = (devInfo?.alarms ?? []).filter(isCriticalDeviceAlarm).length
        const faultSummaryParts = [
          devHw && !devHw.stale && devHw.psuFaultCount ? `${devHw.psuFaultCount} PSU fault` : null,
          devHw && !devHw.stale && devHw.fanFaultCount ? `${devHw.fanFaultCount} fan fault` : null,
          devHw && !devHw.stale && devHw.tempAlarmCount ? `${devHw.tempAlarmCount} temp alarm` : null,
          haFaults > 0 ? `${haFaults} HA fault${haFaults === 1 ? '' : 's'}` : null,
          critMajorAlarms > 0 ? `${critMajorAlarms} alarm${critMajorAlarms === 1 ? '' : 's'}` : null,
        ].filter(Boolean)
        const portRows = deviceTooltipRows(cables, d.name, telemetry, 5)
        return (
          <Html
            position={[hp.box.x, hp.box.y + hp.box.h / 2 + 0.04, hp.box.z]}
            center
            zIndexRange={[100, 0]}
            style={{ pointerEvents: 'none' }}
          >
            <div style={tooltipStyle}>
              <div style={{ fontWeight: 700, color: theme.text.primary }}>{d.name}</div>
              <div style={{ color: theme.text.secondary }}>
                {formatRackDeviceTooltipMeta(d)}
              </div>
              {d.primaryIp && <div style={{ color: theme.text.secondary }}>{d.primaryIp.split('/')[0]}</div>}
              {(() => {
                const pduW = sitePowerTelemetry?.pdus[d.name]?.activePowerW ?? null
                const best = pduW !== null ? { watts: pduW, source: 'prom-pdu' } : deviceBestLivePower(d.name, sitePowerTelemetry, devHw, null)
                const liveWatts = best.watts !== null && best.source !== 'rated' && best.source !== 'none' ? best.watts : null
                const tempC = devHw && !devHw.stale ? devHw.maxTempC : null
                if (liveWatts === null && tempC === null) return null
                return (
                  <div style={{ color: theme.text.secondary, marginTop: 2 }}>
                    {[
                      liveWatts !== null ? `${Math.round(liveWatts)} W live` : null,
                      tempC !== null ? `${tempC.toFixed(1)}°C` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )
              })()}
              {devFaults > 0 && faultSummaryParts.length > 0 && (
                <div style={{ fontWeight: 700, color: '#dc2626', marginTop: 2 }}>
                  {`⚠ ${faultSummaryParts.join(' · ')}`}
                </div>
              )}
              {deviceTelemetry?.devices[d.name]?.stale && (
                <div style={{ fontWeight: 700, color: theme.alert.warnDark, marginTop: 2 }}>
                  ⚠ Telemetry stale (gNMI unreachable)
                </div>
              )}
              {(devLive?.downCount ?? 0) > 0 && (
                <div style={{ fontWeight: 700, color: DOWN_ALERT_COLOR, marginTop: 2 }}>
                  {`⚠ ${devLive!.downCount} uplink${devLive!.downCount === 1 ? '' : 's'} DOWN`}
                </div>
              )}
              {devLive && (devLive.rxBps !== null || devLive.txBps !== null || devLive.stale) && (
                <div style={{ fontWeight: 600, color: devLive.color ?? theme.text.primary, marginTop: 2 }}>
                  {devLive.stale
                    ? 'live: stale'
                    : `live: ↓${formatBps(devLive.rxBps ?? 0)} ↑${formatBps(devLive.txBps ?? 0)}${devLive.maxPct !== null ? ` · peak ${formatPct(devLive.maxPct)}%` : ''}`}
                </div>
              )}
              {portRows.length > 0 && (
                <div style={{ borderTop: '1px solid #e2e8f0', marginTop: 4, paddingTop: 3 }}>
                  {portRows.map((row, i) => (
                    <div key={i} style={{ color: theme.text.secondary, fontSize: 10 }}>
                      {row}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Html>
        )
      })()}

      {portMarkers.length > 0 && <PortMarkers rackId={rack.id} markers={portMarkers} />}

      {colorMode === 'capacity' && <CapacityMarkers rack={rack} placement={placement} />}

      <RackCables
        rack={rack}
        placement={placement}
        cables={cables}
        liveStatus={liveStatus}
        cableLive={cableLive}
        lldpSegments={lldpSegments}
        showConnectivity={connectivityVisible}
        dimmedForPower={powerVisible}
        highlightDeviceName={highlightDeviceName}
        effectiveCableMode={activeCableMode}
        rackSummary={rackSummary}
        hoveredCableId={hoveredCableId}
        onHoverCable={setHoveredCable}
        onClickCable={onClickCable}
        onJumpToRack={onJumpToRack}
      />

      {powerVisible && (
        <RackPower
          rack={rack}
          placement={placement}
          cables={cables}
          highlightDeviceName={highlightDeviceName}
        />
      )}
    </group>
  )
}
