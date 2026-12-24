import { useEffect, useMemo, useRef } from 'react'
import { Html, Line } from '@react-three/drei'
import type { MeshStandardMaterial } from 'three'
import {
  belongsToRack,
  cableMedium,
  classifyCableForRack,
  classifyCableKind,
  compactBps,
  devicePortSlotLayout,
  deviceTransform,
  formatErrorRateCompact,
  getCablesForDevice,
  interfaceSpeedBucket,
  interRackCablePath,
  intraRackCablePath,
  isDescribedId,
  LEFT_MANAGER_OFFSET_M,
  routedCabinetCablePath,
  routedOutgoingTrunkPath,
  shortName,
  spaceVertically,
  zeroUConsoleBoxes,
  type Bounds,
  type CableLive,
  type DeviceBox,
  type LldpCableSegment,
  type PortAttach,
  type RackPlacement,
} from '@net3d/shared'
import type { SiteCable, SiteDevice, SiteRack } from '../hooks/useSiteDetail'
import {
  bundleColor,
  DOWN_ALERT_COLOR,
  ERROR_ALERT_COLOR,
  formatCableTooltip,
  formatPct,
  liveColor,
  type OutgoingTrunkGroup,
  type RackLinkRow,
  type RackTelemetrySummary,
} from '../lib/liveTelemetry'
import { isPowerCable, pduNameSet } from '../lib/powerOverlay'
import { assignCableLanes, assignTrunkChannelX, selectVisibleTrunkBadges } from '../lib/rackCabinet'
import { buildSiteInternalTrays, shouldDimSiteLinkForLens } from '../lib/siteHall'
import {
  formatCorridorTooltip,
  formatInternalTrunkTooltip,
  type SiteTelemetrySummary,
} from '../lib/siteTelemetry'
import { useAppStore, type CableColorMode, type SiteLens } from '../store/useAppStore'
import { theme } from '../theme'
import { usePulseMaterialRef, type PulseKind } from './errorPulse'
import { PulsingLine } from './PulsingLine'

export const CABLE_FALLBACK = '#0ea5e9'
export const CABLE_LLDP = '#06b6d4'
const TRAY_CLEARANCE_M = 0.35
const TRUNK_MIN_GAP_M = 0.16

/** Collect unique port names with their termination type for one device (in natural port order). */
export function devicePortEnds(
  cables: SiteCable[],
  deviceName: string,
): { name: string; termType?: string }[] {
  const cableById = new Map(cables.map((c) => [c.id, c]))
  const links = getCablesForDevice(cables, deviceName)
  const seen = new Set<string>()
  const out: { name: string; termType?: string }[] = []
  for (const link of links) {
    if (seen.has(link.interfaceName)) continue
    seen.add(link.interfaceName)
    const raw = cableById.get(link.cableId)
    const end = raw?.a?.deviceName === deviceName ? raw.a : raw?.b?.deviceName === deviceName ? raw.b : null
    out.push({ name: link.interfaceName, termType: end?.termType })
  }
  return out
}

const cableTipStyle: React.CSSProperties = {
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
  transform: 'translate(-50%, -115%)',
  background: 'rgba(255,255,255,0.97)',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  boxShadow: '0 2px 8px rgba(15,23,42,0.16)',
  padding: '6px 9px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 11,
  lineHeight: 1.45,
}

function TrunkExitBlock({
  position,
  accent,
  hi,
  lo,
  pulseKind,
}: {
  position: [number, number, number]
  accent: string
  hi: boolean
  lo: boolean
  pulseKind: PulseKind | null
}) {
  const matRef = useRef<MeshStandardMaterial | null>(null)
  const baseOpacity = lo ? 0.12 : 0.95
  const restEmissiveIntensity = hi ? 0.7 : 0.25
  usePulseMaterialRef(matRef, pulseKind, baseOpacity, {
    color: accent,
    emissive: accent,
    emissiveIntensity: restEmissiveIntensity,
  })
  return (
    <mesh position={position} raycast={() => null}>
      <boxGeometry args={[0.028, 0.024, 0.024]} />
      <meshStandardMaterial
        ref={matRef}
        color={accent}
        emissive={accent}
        emissiveIntensity={pulseKind ? 0.85 : restEmissiveIntensity}
        transparent
        opacity={baseOpacity}
      />
    </mesh>
  )
}

const trunkTagStyle = (
  accent: string,
  highlighted: boolean,
  dimmed: boolean,
  extendRight: boolean,
  alertKind: PulseKind | null = null,
): React.CSSProperties => ({
  pointerEvents: 'auto',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  maxWidth: 195,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  transform: extendRight ? 'translate(0%, -50%)' : 'translate(-100%, -50%)',
  background:
    alertKind === 'down'
      ? theme.alert.downBg
      : alertKind === 'error'
        ? theme.alert.errorBg
        : highlighted
          ? '#fffbeb'
          : 'rgba(255,255,255,0.96)',
  border: `1px solid ${
    alertKind === 'down'
      ? DOWN_ALERT_COLOR
      : alertKind === 'error'
        ? ERROR_ALERT_COLOR
        : highlighted
          ? theme.cable.highlight
          : '#cbd5e1'
  }`,
  borderLeft: `3px solid ${accent}`,
  borderRadius: 5,
  boxShadow: highlighted
    ? '0 2px 8px rgba(245,158,11,0.28)'
    : alertKind === 'down'
      ? '0 2px 8px rgba(220,38,38,0.28)'
      : alertKind === 'error'
        ? '0 2px 8px rgba(234,88,12,0.24)'
        : '0 1px 4px rgba(15,23,42,0.12)',
  padding: '3px 7px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 10,
  lineHeight: 1.35,
  opacity: dimmed ? 0.16 : 1,
  transition: 'opacity 120ms, border-color 120ms',
})

/** Interface line rate carried by a cable (from either interface end); null if neither end is an interface. */
function cableSpeedBucket(c: SiteCable) {
  return interfaceSpeedBucket(c.a?.ifaceType ?? c.b?.ifaceType ?? null)
}

export function cableColor(c: SiteCable, mode: CableColorMode = 'medium'): string {
  if (isDescribedId(c.id)) return CABLE_LLDP
  if (c.status !== 'CONNECTED') return '#dc2626'
  if (mode === 'speed') {
    const bucket = cableSpeedBucket(c)
    if (bucket) return theme.cable.speed[bucket]
    // no line rate on this cable (power/console) — fall back to the medium grouping
  }
  // honor an explicit NetBox color, else group by physical medium
  if (c.color) return `#${c.color}`
  return theme.cable.medium[cableMedium(c.type)]
}

/** Cables between devices inside one cabinet + spaced outgoing trunks on the left manager. */
export function RackCables({
  rack,
  placement,
  cables,
  liveStatus,
  cableLive,
  lldpSegments = [],
  showConnectivity = true,
  dimmedForPower = false,
  highlightDeviceName = null,
  effectiveCableMode,
  rackSummary,
  hoveredCableId = null,
  onHoverCable,
  onClickCable,
  onJumpToRack,
}: {
  rack: SiteRack
  placement: RackPlacement
  cables: SiteCable[]
  liveStatus?: Map<string, 'up' | 'down'>
  /** Live gNMI utilisation per cable id (propagated through patch panels). */
  cableLive?: Map<string, CableLive>
  /** LLDP-discovered intra-rack links — rendered dashed. */
  lldpSegments?: LldpCableSegment[]
  /** Render the documented intra-rack cabling (server↔leaf/OOB) at all. */
  showConnectivity?: boolean
  /** Softly dim data cabling when Power overlay is active instead of hiding it. */
  dimmedForPower?: boolean
  /** Device whose links get full emphasis while everything else dims. */
  highlightDeviceName?: string | null
  /** Effective cable color mode ('live' by default when telemetry available). */
  effectiveCableMode?: CableColorMode
  /** Memoized rack telemetry + outgoing trunk summary. */
  rackSummary?: RackTelemetrySummary
  /** Cable currently hovered in 3D or in RackLivePanel / DevicePanel. */
  hoveredCableId?: string | null
  onHoverCable?: (cableId: string | null) => void
  onClickCable?: (cableId: string) => void
  onJumpToRack?: (rackName: string) => void
}) {
  const storeCableColorMode = useAppStore((s) => s.cableColorMode)
  const rackView = useAppStore((s) => s.rackView)
  const rackPanelOpen = useAppStore((s) => s.rackPanelOpen)
  const toggleRackPanel = useAppStore((s) => s.toggleRackPanel)
  const cableColorMode = effectiveCableMode ?? storeCableColorMode
  const activeTrace = useAppStore((s) => s.activeTrace)
  const extendTrunkRight = rackView === 'rear'
  const tracedCableIds = useMemo(
    () => (activeTrace ? new Set(activeTrace.cableIds) : null),
    [activeTrace],
  )

  const linkById = useMemo(() => {
    const m = new Map<string, RackLinkRow>()
    for (const l of rackSummary?.links ?? []) m.set(l.cableId, l)
    return m
  }, [rackSummary])

  // Hovering a cable that belongs to a patch-panel chain illuminates the entire chain in 3D
  const hoveredChainIds = useMemo(() => {
    if (!hoveredCableId) return null
    const row = linkById.get(hoveredCableId)
    if (row) return new Set(row.chainCableIds)
    const trk = rackSummary?.outgoingTrunks.find((t) => t.id === hoveredCableId || t.cableIds.includes(hoveredCableId))
    if (trk) return new Set(trk.chainCableIds)
    return new Set([hoveredCableId])
  }, [hoveredCableId, linkById, rackSummary])

  const rearZ = placement.z - placement.depth / 2 - 0.045
  const rightMgrX = placement.x + placement.width / 2 + 0.08

  const lldpLines = useMemo(() => {
    const boxByShortName = new Map<string, DeviceBox>()
    for (const d of rack.devices) {
      const box = deviceTransform(placement, d)
      if (box) boxByShortName.set(shortName(d.name), box)
    }
    for (const { device, box } of zeroUConsoleBoxes(placement, rack.devices)) {
      boxByShortName.set(shortName(device.name), box)
    }
    return lldpSegments.flatMap((s) => {
      if (s.scope !== 'intra-rack') return []
      const a = boxByShortName.get(s.localDeviceName)
      const b = boxByShortName.get(s.remoteDeviceName)
      if (!a || !b) return []
      return [
        {
          id: s.id,
          points: intraRackCablePath(a, b, {
            channelX: rightMgrX + 0.03,
            channelZ: rearZ,
            aAttach: { z: a.z - a.d / 2 },
            bAttach: { z: b.z - b.d / 2 },
          }).map((p) => [p.x, p.y, p.z] as [number, number, number]),
        },
      ]
    })
  }, [rack, placement, lldpSegments, rearZ, rightMgrX])

  const prevVisibleBadgesRef = useRef<{ rackId: string; ids: string[] }>({ rackId: '', ids: [] })
  const trunkPointsCacheRef = useRef<Map<string, { sig: string; points: [number, number, number][] }>>(new Map())

  // Static intra-rack geometry + port attach points — completely decoupled from 2s rackSummary updates
  // so intra-rack `<Line>` points never reallocate or recreate LineGeometry on live telemetry polls.
  const staticRackGeom = useMemo(() => {
    if (!showConnectivity) {
      return {
        boxByDevice: new Map<string, DeviceBox>(),
        attach: new Map<string, PortAttach>(),
        outgoingByCableId: new Map<string, { cable: SiteCable; localName: string; localPort: string }>(),
        intraLines: [] as {
          id: string
          color: string
          mgmt: boolean
          described: boolean
          devices: [string, string]
          points: [number, number, number][]
          midpoint: [number, number, number]
        }[],
      }
    }
    const pdus = pduNameSet(rack)
    const dataCables = cables.filter((c) => !isPowerCable(c, pdus) && cableMedium(c.type) !== 'power')

    const boxByDevice = new Map<string, DeviceBox>()
    const devByName = new Map<string, SiteDevice>()
    for (const d of rack.devices) {
      devByName.set(d.name, d)
      const box = deviceTransform(placement, d)
      if (box) boxByDevice.set(d.name, box)
    }
    for (const { device, box } of zeroUConsoleBoxes(placement, rack.devices)) {
      boxByDevice.set(device.name, box)
    }
    const deviceNamesInRack = new Set(rack.devices.map((d) => d.name))

    // Face-aware port attach points for every mounted device (front-port -> +z, rear-port -> -z)
    const attach = new Map<string, PortAttach>() // key: `${cableId}:${deviceName}`
    for (const [deviceName, box] of boxByDevice) {
      const device = devByName.get(deviceName)!
      const links = getCablesForDevice(dataCables, deviceName)
      const slots = devicePortSlotLayout(box, device, devicePortEnds(dataCables, deviceName))
      for (const link of links) {
        const slot = slots.get(link.interfaceName)
        if (slot) {
          attach.set(`${link.cableId}:${deviceName}`, { x: slot.x, y: slot.y, z: slot.z, face: slot.face })
        }
      }
    }

    const intra: SiteCable[] = []
    const outgoingByCableId = new Map<string, { cable: SiteCable; localName: string; localPort: string }>()
    for (const c of dataCables) {
      const cls = classifyCableForRack(c, placement.name, deviceNamesInRack)
      if (cls === 'intra') {
        if (c.a?.deviceName && c.b?.deviceName && boxByDevice.has(c.a.deviceName) && boxByDevice.has(c.b.deviceName)) {
          intra.push(c)
        }
      } else if (cls === 'outgoing') {
        const aBelongs = belongsToRack(c.a, placement.name, deviceNamesInRack)
        const local = aBelongs ? c.a : c.b
        if (local?.deviceName && boxByDevice.has(local.deviceName)) {
          outgoingByCableId.set(c.id, { cable: c, localName: local.deviceName, localPort: local.name })
        }
      }
    }

    // Group intra-rack cables into clean switch-based lanes in the external right cable manager
    const laneInputs = intra.map((c) => {
      const aAtt = attach.get(`${c.id}:${c.a!.deviceName}`)
      const bAtt = attach.get(`${c.id}:${c.b!.deviceName}`)
      const frontOnly = aAtt?.face === 'front' && bAtt?.face === 'front'
      const aBox = boxByDevice.get(c.a!.deviceName!)!
      const bBox = boxByDevice.get(c.b!.deviceName!)!
      // Higher-mounted device (typically ToR switch) owns the lane band
      const groupKey = aBox.y >= bBox.y ? c.a!.deviceName! : c.b!.deviceName!
      return { id: c.id, groupKey, frontOnly }
    })
    const lanes = assignCableLanes(placement, laneInputs)

    const intraLines = intra.map((c) => {
      const aName = c.a!.deviceName!
      const bName = c.b!.deviceName!
      const aBox = boxByDevice.get(aName)!
      const bBox = boxByDevice.get(bName)!
      const aAtt: PortAttach = attach.get(`${c.id}:${aName}`) ?? { x: aBox.x, y: aBox.y, z: aBox.z - aBox.d / 2, face: 'rear' }
      const bAtt: PortAttach = attach.get(`${c.id}:${bName}`) ?? { x: bBox.x, y: bBox.y, z: bBox.z - bBox.d / 2, face: 'rear' }
      const lane = lanes.get(c.id)!
      const mgmt = classifyCableKind(c.a!.name) === 'mgmt' || classifyCableKind(c.b!.name) === 'mgmt'
      const described = isDescribedId(c.id)
      const rawPts = routedCabinetCablePath(aAtt, bAtt, lane)
      const pts = rawPts.map((p) => [p.x, p.y, p.z] as [number, number, number])
      const mid = pts[Math.floor(pts.length / 2)] ?? pts[0]!
      return {
        id: c.id,
        color: mgmt && cableColorMode !== 'speed' ? theme.cable.mgmt : cableColor(c, cableColorMode),
        mgmt,
        described,
        devices: [aName, bName] as [string, string],
        points: pts,
        midpoint: mid,
      }
    })

    return { boxByDevice, attach, outgoingByCableId, intraLines }
  }, [rack, placement, cables, showConnectivity, cableColorMode])

  const { intraLines } = staticRackGeom

  const { outgoingTrunks, overflowSummary, visibleBadgeIds } = useMemo(() => {
    if (!showConnectivity) {
      return { outgoingTrunks: [], overflowSummary: null, visibleBadgeIds: [] as string[] }
    }
    const { boxByDevice, attach, outgoingByCableId } = staticRackGeom

    // Cap visible 3D outgoing trunk badges on high-fanout spine/distribution racks so HTML pills
    // never pile up on top of each other; full list remains browsable in RackLivePanel.
    const mountedTrunks: OutgoingTrunkGroup[] = (rackSummary?.outgoingTrunks ?? []).filter((t) =>
      (t.localDevices ?? [t.localDevice]).some((name) => boxByDevice.has(name)),
    )
    const hasLiveTrunks = mountedTrunks.some((t) => t.rxBps !== null || t.txBps !== null)
    const prevVisibleOrder =
      hasLiveTrunks && prevVisibleBadgesRef.current.rackId === rack.id && prevVisibleBadgesRef.current.ids.length > 0
        ? prevVisibleBadgesRef.current.ids
        : undefined
    const badgeSelection = selectVisibleTrunkBadges(mountedTrunks, {
      maxBadges: 8,
      highlightDeviceName,
      hoveredChainIds,
      tracedCableIds,
      prevVisibleOrder,
    })
    const visibleBadgeIds = hasLiveTrunks ? badgeSelection.visible.map((t) => t.id) : []

    const idealYFor = (t: OutgoingTrunkGroup) => {
      const ys = (t.localDevices ?? [t.localDevice])
        .map((n) => boxByDevice.get(n)?.y)
        .filter((y): y is number => y !== undefined)
      return ys.length > 0 ? ys.reduce((a, b) => a + b, 0) / ys.length : placement.height * 0.5
    }

    const OVERFLOW_ID = '__overflow__'
    const badgeItems = badgeSelection.visible.map((t) => ({ id: t.id, idealY: idealYFor(t) }))
    if (badgeSelection.overflowCount > 0) {
      badgeItems.push({ id: OVERFLOW_ID, idealY: 0.24 })
    }
    const spacedY = spaceVertically(
      badgeItems,
      0.24,
      Math.max(0.45, placement.height - 0.1),
      TRUNK_MIN_GAP_M,
    )

    const leftChannelX = placement.x - placement.width / 2 - LEFT_MANAGER_OFFSET_M
    const exitX = placement.x - placement.width / 2 - LEFT_MANAGER_OFFSET_M - 0.14
    const exitZ = placement.z
    const visibleIds = new Set(badgeSelection.visible.map((t) => t.id))
    const overflowY = spacedY.get(OVERFLOW_ID) ?? 0.24

    const nextPointsCache = new Map<string, { sig: string; points: [number, number, number][] }>()
    const buildTrunkLines = (t: OutgoingTrunkGroup, exitY: number, channelX: number) =>
      t.cableIds.flatMap((cid) => {
        const item = outgoingByCableId.get(cid)
        if (!item) return []
        const box = boxByDevice.get(item.localName)!
        const localAttach: PortAttach = attach.get(`${cid}:${item.localName}`) ?? {
          x: box.x,
          y: box.y,
          z: box.z - box.d / 2,
          face: 'rear',
        }
        const isMgmt = classifyCableKind(item.localPort) === 'mgmt'
        const cacheKey = `${rack.id}:${t.id}:${cid}`
        const sig = `${localAttach.x},${localAttach.y},${localAttach.z},${localAttach.face},${channelX},${exitX},${exitY},${exitZ}`
        const cached = trunkPointsCacheRef.current.get(cacheKey)
        const points =
          cached && cached.sig === sig
            ? cached.points
            : routedOutgoingTrunkPath(localAttach, {
                channelX,
                exitX,
                exitY,
                exitZ,
              }).map((p) => [p.x, p.y, p.z] as [number, number, number])
        nextPointsCache.set(cacheKey, { sig, points })
        return [
          {
            id: cid,
            color: isMgmt && cableColorMode !== 'speed' ? theme.cable.mgmt : cableColor(item.cable, cableColorMode),
            mgmt: isMgmt,
            points,
          },
        ]
      })

    const channelXByTrunkId = assignTrunkChannelX(mountedTrunks, leftChannelX)
    const outgoingTrunks = mountedTrunks.map((t) => {
      const showBadge = visibleIds.has(t.id)
      const exitY = showBadge ? (spacedY.get(t.id) ?? idealYFor(t)) : overflowY
      const channelX = channelXByTrunkId.get(t.id) ?? leftChannelX
      return {
        trunk: t,
        showBadge,
        lines: buildTrunkLines(t, exitY, channelX),
        exitPos: [exitX, exitY, exitZ] as [number, number, number],
        tagPos: [exitX - 0.03, exitY, exitZ] as [number, number, number],
      }
    })
    trunkPointsCacheRef.current = nextPointsCache

    const overflowSummary =
      badgeSelection.overflowCount > 0
        ? {
            rackCount: badgeSelection.overflowCount,
            linkCount: badgeSelection.overflowLinkCount,
            exitPos: [exitX, overflowY, exitZ] as [number, number, number],
            tagPos: [exitX - 0.03, overflowY, exitZ] as [number, number, number],
          }
        : null

    return { outgoingTrunks, overflowSummary, visibleBadgeIds }
  }, [rack.id, placement, showConnectivity, cableColorMode, staticRackGeom, rackSummary, highlightDeviceName, hoveredChainIds, tracedCableIds])

  useEffect(() => {
    if (visibleBadgeIds.length > 0) {
      prevVisibleBadgesRef.current = { rackId: rack.id, ids: visibleBadgeIds }
    } else if (prevVisibleBadgesRef.current.rackId !== rack.id) {
      prevVisibleBadgesRef.current = { rackId: rack.id, ids: [] }
    }
  }, [rack.id, visibleBadgeIds])

  const hoveredIntra = hoveredCableId ? intraLines.find((l) => l.id === hoveredCableId) : undefined
  const hoveredRow = hoveredCableId ? linkById.get(hoveredCableId) : undefined
  const hoveredTip = hoveredRow ? formatCableTooltip(hoveredRow) : null

  return (
    <>
      {intraLines.map((l) => {
        const rawTel = cableLive?.get(l.id)
        const row = linkById.get(l.id)
        const isInfraDown = Boolean(row?.isInfraDown)
        const isServerDown = Boolean(row?.isDown && !row?.isInfraDown)
        const errActive = !isInfraDown && !isServerDown && !!(rawTel && !rawTel.stale && (rawTel.errorRate ?? 0) > 0)
        const pulseKind: PulseKind | null = isInfraDown ? 'down' : errActive ? 'error' : null
        const tel = cableColorMode === 'live' || isInfraDown || isServerDown || errActive ? rawTel : undefined
        const live = liveStatus?.get(l.id)
        const lit = !!(tel || live)
        const emphasis = tracedCableIds
          ? tracedCableIds.has(l.id)
            ? 'hi'
            : 'lo'
          : hoveredChainIds
            ? hoveredChainIds.has(l.id)
              ? 'hi'
              : 'lo'
            : highlightDeviceName
              ? l.devices.includes(highlightDeviceName)
                ? 'hi'
                : 'lo'
              : 'none'
        const hi = emphasis === 'hi'
        const lo = emphasis === 'lo'
        const color = isInfraDown || isServerDown
          ? DOWN_ALERT_COLOR
          : errActive
            ? ERROR_ALERT_COLOR
            : tracedCableIds && hi
              ? theme.cable.highlight
              : tel
                ? liveColor(tel)
                : live === 'up'
                  ? '#16a34a'
                  : live === 'down'
                    ? '#dc2626'
                    : hi
                      ? theme.cable.highlight
                      : l.color

        // Scale visual prominence by live load; infra-DOWN blinks crimson, errors breathe orange, server-down stays static crimson
        const busy = !!(tel && !tel.stale && (tel.pct ?? 0) >= 25)
        const lineWidth = pulseKind
          ? 4.2
          : hi
            ? 3.4
            : isServerDown
              ? 1.9
              : l.described
                ? lit
                  ? 1.8
                  : 1.1
                : busy
                  ? 2.6
                  : lit
                    ? 2.0
                    : 1.4
        let opacity = pulseKind
          ? 1
          : hi
            ? 1
            : lo
              ? 0.08
              : l.described
                ? lit
                  ? 0.78
                  : 0.32
                : busy
                  ? 0.94
                  : lit
                    ? 0.72
                    : 0.48
        if (dimmedForPower && !hi && !pulseKind) opacity *= 0.25

        return (
          <PulsingLine
            key={l.id}
            pulseKind={pulseKind}
            points={l.points}
            color={color}
            lineWidth={lineWidth}
            dashed={l.mgmt || l.described || isInfraDown || isServerDown}
            dashSize={l.described ? 0.02 : 0.035}
            gapSize={l.described ? 0.02 : 0.022}
            transparent
            opacity={opacity}
            onPointerOver={(e) => {
              e.stopPropagation()
              onHoverCable?.(l.id)
              document.body.style.cursor = 'pointer'
            }}
            onPointerOut={(e) => {
              e.stopPropagation()
              onHoverCable?.(null)
              document.body.style.cursor = 'auto'
            }}
            onClick={(e) => {
              e.stopPropagation()
              onClickCable?.(l.id)
            }}
          />
        )
      })}

      {/* Floating tooltip when directly hovering an intra-rack cable */}
      {hoveredIntra && hoveredTip && (
        <Html position={hoveredIntra.midpoint} zIndexRange={[110, 0]} style={{ pointerEvents: 'none' }}>
          <div style={cableTipStyle}>
            <div style={{ fontWeight: 700, color: theme.text.primary }}>{hoveredTip.title}</div>
            <div style={{ color: theme.text.secondary, fontSize: 10 }}>{hoveredTip.meta}</div>
            {hoveredTip.rate && (
              <div style={{ fontWeight: 600, color: hoveredTip.color, marginTop: 2 }}>{hoveredTip.rate}</div>
            )}
            {hoveredTip.alert && (
              <div
                style={{
                  fontWeight: 700,
                  color:
                    hoveredTip.alertSeverity === 'down'
                      ? theme.alert.downDark
                      : hoveredTip.alertSeverity === 'warn'
                        ? theme.alert.warnDark
                        : theme.alert.errorDark,
                  fontSize: 10,
                  marginTop: 2,
                }}
              >
                {`⚠ ${hoveredTip.alert}`}
              </div>
            )}
            <div style={{ color: theme.text.muted, fontSize: 9.5, marginTop: 1 }}>click cable to trace</div>
          </div>
        </Html>
      )}

      {/* De-overlapped outgoing inter-rack trunk bundles on the left cable manager */}
      {outgoingTrunks.map(({ trunk, showBadge, lines, exitPos, tagPos }) => {
        const trunkDown = trunk.downCount > 0
        const trunkErr = !trunkDown && trunk.errorRate > 0
        const trunkPulse: PulseKind | null = trunkDown ? 'down' : trunkErr ? 'error' : null
        const anyTraced = tracedCableIds ? trunk.chainCableIds.some((id) => tracedCableIds.has(id)) : false
        const anyHovered = hoveredChainIds ? trunk.chainCableIds.some((id) => hoveredChainIds.has(id)) : false
        const deviceMatch = highlightDeviceName
          ? (trunk.localDevices ?? [trunk.localDevice]).includes(highlightDeviceName) ||
            (trunk.viaLabel?.includes(highlightDeviceName) ?? false)
          : false
        const emphasis = tracedCableIds
          ? anyTraced
            ? 'hi'
            : 'lo'
          : hoveredChainIds
            ? anyHovered
              ? 'hi'
              : 'lo'
            : highlightDeviceName
              ? deviceMatch
                ? 'hi'
                : 'lo'
              : 'none'
        const hi = emphasis === 'hi'
        const lo = emphasis === 'lo' && !trunkPulse

        const liveBundleCol = cableColorMode === 'live' ? trunk.color : (lines[0]?.color ?? trunk.color)
        const accent = trunkDown
          ? DOWN_ALERT_COLOR
          : trunkErr
            ? ERROR_ALERT_COLOR
            : hi && tracedCableIds
              ? theme.cable.highlight
              : liveBundleCol
        const rateText = trunk.stale
          ? 'stale'
          : trunk.rxBps !== null || trunk.txBps !== null
            ? `↓${compactBps(trunk.rxBps ?? 0)} ↑${compactBps(trunk.txBps ?? 0)}${trunk.pct !== null ? ` · ${formatPct(trunk.pct)}%` : ''}`
            : null

        return (
          <group key={`trunk-${trunk.id}`}>
            {lines.map((ln) => {
              const rawTel = cableLive?.get(ln.id)
              const lineDown = !!(rawTel && !rawTel.stale && rawTel.down)
              const errActive = !lineDown && !!(rawTel && !rawTel.stale && (rawTel.errorRate ?? 0) > 0)
              const linePulse: PulseKind | null = lineDown ? 'down' : errActive ? 'error' : null
              const tel = cableColorMode === 'live' || linePulse ? rawTel : undefined
              const lineHi = tracedCableIds ? tracedCableIds.has(ln.id) : hi
              const lineLo = tracedCableIds ? !tracedCableIds.has(ln.id) : lo
              let lineOpacity = linePulse ? 1 : lineHi ? 1 : lineLo ? 0.08 : !showBadge ? 0.22 : tel ? 0.9 : 0.55
              if (dimmedForPower && !lineHi && !linePulse) lineOpacity *= 0.25
              return (
                <PulsingLine
                  key={ln.id}
                  pulseKind={linePulse}
                  points={ln.points}
                  color={
                    lineDown
                      ? DOWN_ALERT_COLOR
                      : errActive
                        ? ERROR_ALERT_COLOR
                        : tracedCableIds && lineHi
                          ? theme.cable.highlight
                          : tel
                            ? liveColor(tel)
                            : lineHi
                              ? theme.cable.highlight
                              : ln.color
                  }
                  lineWidth={linePulse ? 4.2 : lineHi ? 3.2 : tel ? 2.4 : showBadge ? 1.5 : 1.0}
                  dashed={ln.mgmt || lineDown}
                  dashSize={0.03}
                  gapSize={0.02}
                  transparent
                  opacity={lineOpacity}
                  onPointerOver={(e) => {
                    e.stopPropagation()
                    onHoverCable?.(ln.id)
                    document.body.style.cursor = 'pointer'
                  }}
                  onPointerOut={(e) => {
                    e.stopPropagation()
                    onHoverCable?.(null)
                    document.body.style.cursor = 'auto'
                  }}
                  onClick={(e) => {
                    e.stopPropagation()
                    onClickCable?.(ln.id)
                  }}
                />
              )
            })}

            {showBadge && (
              <>
                {/* Compact trunk exit terminal block */}
                <TrunkExitBlock
                  position={exitPos}
                  accent={accent}
                  hi={hi}
                  lo={lo}
                  pulseKind={trunkPulse}
                />

                {/* Non-overlapping outgoing trunk badge with destination & propagated live Gbps */}
                <Html position={tagPos} zIndexRange={[80, 0]}>
                  <button
                    type="button"
                    className={trunkDown ? 'link-down-blink-pill' : trunkErr ? 'link-error-pulse-pill' : undefined}
                    style={{ ...trunkTagStyle(accent, hi, lo, extendTrunkRight, trunkPulse), textAlign: 'left' }}
                    title={
                      trunk.destRack
                        ? `Click to jump to ${trunk.destRack}${trunk.viaLabel ? ` (${trunk.viaLabel})` : ''}`
                        : 'Click to trace trunk'
                    }
                    onMouseEnter={() => onHoverCable?.(trunk.cableIds[0] ?? trunk.id)}
                    onMouseLeave={() => onHoverCable?.(null)}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (trunk.destRack && onJumpToRack) onJumpToRack(trunk.destRack)
                      else if (trunk.cableIds[0]) onClickCable?.(trunk.cableIds[0])
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 700, color: theme.text.primary, minWidth: 0 }}>
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {`→ ${trunk.destRack ?? trunk.destLabel} (${trunk.count}${trunk.speedBucket ? `×${trunk.speedBucket}` : ''})`}
                      </span>
                      {trunkDown ? (
                        <span style={{ color: theme.alert.downDark, fontSize: 9.5, fontWeight: 700 }}>
                          {trunk.count > 1 ? `⚠ ${trunk.downCount}/${trunk.count} DOWN` : '⚠ DOWN'}
                        </span>
                      ) : (
                        trunkErr && (
                          <span style={{ color: theme.alert.errorDark, fontSize: 9.5, fontWeight: 700 }}>
                            {`⚠ ${formatErrorRateCompact(trunk.errorRate)}`}
                          </span>
                        )
                      )}
                    </div>
                    {rateText && <div style={{ fontWeight: 600, color: accent }}>{rateText}</div>}
                    {!rateText && trunk.viaLabel && (
                      <div style={{ color: theme.text.muted, fontSize: 9 }}>{trunk.viaLabel}</div>
                    )}
                  </button>
                </Html>
              </>
            )}
          </group>
        )
      })}

      {/* Single overflow summary badge on high-fanout racks instead of stacking 50+ HTML pills */}
      {overflowSummary && (
        <group>
          <mesh position={overflowSummary.exitPos} raycast={() => null}>
            <boxGeometry args={[0.028, 0.024, 0.024]} />
            <meshStandardMaterial color="#64748b" roughness={0.6} />
          </mesh>
          <Html position={overflowSummary.tagPos} zIndexRange={[75, 0]}>
            <button
              type="button"
              style={{
                ...trunkTagStyle('#64748b', false, !!(highlightDeviceName || hoveredChainIds || tracedCableIds), extendTrunkRight),
                textAlign: 'left',
                color: theme.text.secondary,
              }}
              title="See all outgoing trunks in the rack panel"
              onClick={(e) => {
                e.stopPropagation()
                if (!rackPanelOpen) toggleRackPanel()
              }}
            >
              <div style={{ fontWeight: 600 }}>
                {`+${overflowSummary.rackCount} more racks (${overflowSummary.linkCount} links)`}
              </div>
            </button>
          </Html>
        </group>
      )}

      {lldpLines.map((l) => (
        <Line
          key={l.id}
          points={l.points}
          color={CABLE_LLDP}
          lineWidth={2}
          dashed
          dashSize={0.05}
          gapSize={0.03}
          transparent
          opacity={0.95}
        />
      ))}
    </>
  )
}

const corridorPillStyle = (
  accent: string,
  highlighted: boolean,
  dimmed: boolean,
  alertKind: PulseKind | null,
): React.CSSProperties => ({
  pointerEvents: 'auto',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transform: 'translate(-50%, -50%)',
  background:
    alertKind === 'down'
      ? theme.alert.downBg
      : alertKind === 'error'
        ? theme.alert.errorBg
        : highlighted
          ? '#fffbeb'
          : 'rgba(255,255,255,0.95)',
  border: `1px solid ${
    alertKind === 'down'
      ? DOWN_ALERT_COLOR
      : alertKind === 'error'
        ? ERROR_ALERT_COLOR
        : highlighted
          ? theme.cable.highlight
          : '#cbd5e1'
  }`,
  borderLeft: `3px solid ${accent}`,
  borderRadius: 5,
  boxShadow:
    alertKind === 'down'
      ? '0 2px 8px rgba(220,38,38,0.28)'
      : alertKind === 'error'
        ? '0 2px 8px rgba(234,88,12,0.22)'
        : '0 2px 6px rgba(15,23,42,0.12)',
  padding: '3px 7px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 10,
  lineHeight: 1.3,
  textAlign: 'left',
  opacity: dimmed ? 0.16 : 1,
})

/**
 * Overhead internal site cabling: switches cleanly between Room-to-Room Corridor Busways
 * (Corridor LOD on large multi-room halls) and interactive orthogonal Rack-to-Rack Trays.
 */
export function SiteCables({
  placements,
  bounds,
  cables,
  lldpSegments = [],
  cableLive,
  siteSummary,
  useCorridorLod = false,
  effectiveCableMode = 'live',
  siteLens = 'all',
  internalLinksVisible = true,
  hoveredRackId = null,
  hoveredSiteLinkKey = null,
  selectedLinkKey = null,
  selectedBgpStubId = null,
  selectedSiteInternalKey = null,
  onHoverSiteLink,
  onSelectInternalLink,
}: {
  placements: RackPlacement[]
  bounds?: Bounds
  cables: SiteCable[]
  /** LLDP-discovered inter-rack links — rendered as dashed trays. */
  lldpSegments?: LldpCableSegment[]
  /** Live gNMI utilisation per cable id, when 'Color by: live' is active. */
  cableLive?: Map<string, CableLive>
  siteSummary?: SiteTelemetrySummary
  useCorridorLod?: boolean
  effectiveCableMode?: CableColorMode
  siteLens?: SiteLens
  internalLinksVisible?: boolean
  hoveredRackId?: string | null
  hoveredSiteLinkKey?: string | null
  selectedLinkKey?: string | null
  selectedBgpStubId?: string | null
  selectedSiteInternalKey?: string | null
  onHoverSiteLink?: (key: string | null) => void
  onSelectInternalLink?: (key: string) => void
}) {
  const activeTrace = useAppStore((s) => s.activeTrace)
  const effectiveBounds = useMemo<Bounds>(() => {
    if (bounds) return bounds
    return { min: { x: -4, y: 0, z: -4 }, max: { x: 4, y: 3, z: 4 } }
  }, [bounds])

  // Active trace inter-rack cables render as emphasized golden runs above the trays
  const traceLines = useMemo(() => {
    if (!activeTrace) return []
    const ids = new Set(activeTrace.cableIds)
    const byRack = new Map(placements.map((p) => [p.name, p]))
    const trayY = Math.max(...placements.map((p) => p.height), 2) + TRAY_CLEARANCE_M + 0.24
    return cables.flatMap((c) => {
      if (!ids.has(c.id)) return []
      const ra = c.a?.rackName
      const rb = c.b?.rackName
      if (!ra || !rb || ra === rb) return []
      const a = byRack.get(ra)
      const b = byRack.get(rb)
      if (!a || !b) return []
      return [
        {
          key: `trace-${c.id}`,
          points: interRackCablePath(
            { x: a.x, y: a.height, z: a.z },
            { x: b.x, y: b.height, z: b.z },
            trayY,
          ).map((p) => [p.x, p.y, p.z] as [number, number, number]),
        },
      ]
    })
  }, [activeTrace, placements, cables])

  // Decouple static 3D tray geometry (`points` / `midpoint`) from 2s live telemetry updates so
  // drei `<Line>` updates color/opacity uniforms in place instead of recreating LineGeometry + VAOs.
  const siteSummaryRef = useRef(siteSummary)
  siteSummaryRef.current = siteSummary

  const trayGeomSig = useMemo(() => {
    if (!internalLinksVisible || !siteSummary) return ''
    const hasLive = siteSummary.internalTrunks.some((t) => t.peakBps !== null) ? '1' : '0'
    const trunkSig = siteSummary.internalTrunks
      .map((t) => `${t.key}:${t.downCount > 0 || t.errorRate > 0 ? 1 : 0}`)
      .sort()
      .join(',')
    const corSig = siteSummary.corridors
      .map((c) => c.key)
      .sort()
      .join(',')
    return `${siteSummary.siteName}|${hasLive}|${trunkSig}|${corSig}`
  }, [internalLinksVisible, siteSummary])

  const staticTrays = useMemo(() => {
    const cur = siteSummaryRef.current
    if (!internalLinksVisible || !cur || !trayGeomSig) return []
    return buildSiteInternalTrays(
      cur.internalTrunks,
      cur.corridors,
      useCorridorLod,
      placements,
      effectiveBounds,
      hoveredRackId,
    )
  }, [internalLinksVisible, trayGeomSig, useCorridorLod, placements, effectiveBounds, hoveredRackId])

  const trays = useMemo(() => {
    if (staticTrays.length === 0 || !siteSummary) return staticTrays
    const trunkByKey = new Map(siteSummary.internalTrunks.map((t) => [t.key, t]))
    const corByKey = new Map(siteSummary.corridors.map((c) => [c.key, c]))
    return staticTrays.map((item) =>
      item.kind === 'corridor'
        ? { ...item, corridor: corByKey.get(item.key) ?? item.corridor }
        : { ...item, trunk: trunkByKey.get(item.key) ?? item.trunk },
    )
  }, [staticTrays, siteSummary])

  // Legacy fallback only when siteSummary is absent
  const legacyLines = useMemo(() => {
    if (!internalLinksVisible || siteSummary) return []
    const byRack = new Map(placements.map((p) => [p.name, p]))
    const pairs = new Map<string, { a: RackPlacement; b: RackPlacement; ids: string[] }>()
    for (const c of cables) {
      const ra = c.a?.rackName
      const rb = c.b?.rackName
      if (!ra || !rb || ra === rb) continue
      const pa = byRack.get(ra)
      const pb = byRack.get(rb)
      if (!pa || !pb) continue
      const key = [ra, rb].sort().join('|')
      const e = pairs.get(key)
      if (e) e.ids.push(c.id)
      else pairs.set(key, { a: pa, b: pb, ids: [c.id] })
    }
    const trayY = Math.max(...placements.map((p) => p.height), 2) + TRAY_CLEARANCE_M
    const maxCount = Math.max(1, ...[...pairs.values()].map((p) => p.ids.length))
    return [...pairs.entries()].map(([key, { a, b, ids }]) => ({
      key,
      ids,
      intensity: 0.35 + 0.65 * (ids.length / maxCount),
      points: interRackCablePath(
        { x: a.x, y: a.height, z: a.z },
        { x: b.x, y: b.height, z: b.z },
        trayY,
      ).map((p) => [p.x, p.y, p.z] as [number, number, number]),
    }))
  }, [internalLinksVisible, siteSummary, placements, cables])

  const borderRackIds = useMemo(() => {
    const s = new Set<string>()
    for (const dc of siteSummary?.dcLinks ?? []) for (const id of dc.borderRackIds) s.add(id)
    return s
  }, [siteSummary])

  const anyFocus = Boolean(
    hoveredSiteLinkKey || selectedSiteInternalKey || selectedLinkKey || selectedBgpStubId || hoveredRackId || activeTrace,
  )
  const hoveredTray = hoveredSiteLinkKey ? trays.find((t) => t.key === hoveredSiteLinkKey) : undefined
  const hoveredTip = hoveredTray
    ? hoveredTray.corridor
      ? formatCorridorTooltip(hoveredTray.corridor)
      : hoveredTray.trunk
        ? formatInternalTrunkTooltip(hoveredTray.trunk)
        : null
    : null

  return (
    <>
      {trays.map((item) => {
        const cor = item.corridor
        const trk = item.trunk
        const isDown = (cor?.downCount ?? trk?.downCount ?? 0) > 0
        const errActive = !isDown && (cor?.errorRate ?? trk?.errorRate ?? 0) > 0
        const pulseKind: PulseKind | null = isDown ? 'down' : errActive ? 'error' : null
        const pct = cor?.pct ?? trk?.pct ?? null
        const stale = cor?.stale ?? trk?.stale ?? false
        const hasLive =
          !stale &&
          (pct !== null ||
            (cor?.peakBps ?? trk?.peakBps ?? null) !== null ||
            isDown ||
            errActive ||
            (cor?.discardRate ?? trk?.discardRate ?? 0) > 0)
        const isLldpOnly = Boolean(trk && trk.cableIds.length === 0 && trk.hasLldp)

        const rackMatch = hoveredRackId ? item.rackIds.includes(hoveredRackId) : false
        const hi =
          hoveredSiteLinkKey === item.key ||
          selectedSiteInternalKey === item.key ||
          rackMatch
        const touchesBorder = item.rackIds.some((id) => borderRackIds.has(id))
        const dimmedByLens = shouldDimSiteLinkForLens(siteLens, {
          touchesBorder,
          highlighted: hi,
          alerting: pulseKind !== null,
          kind: 'internal',
        })
        const lo = (anyFocus && !hi && !pulseKind) || dimmedByLens

        let color: string
        if (isDown) {
          color = DOWN_ALERT_COLOR
        } else if (errActive) {
          color = ERROR_ALERT_COLOR
        } else if (hi) {
          color = theme.cable.highlight
        } else if (effectiveCableMode === 'live' && (hasLive || stale)) {
          color = cor?.color ?? trk?.color ?? CABLE_FALLBACK
        } else if (effectiveCableMode === 'speed') {
          const sp = cor?.speedBucket ?? trk?.speedBucket ?? null
          color = sp ? theme.cable.speed[sp] : CABLE_FALLBACK
        } else {
          color = isLldpOnly ? CABLE_LLDP : trk ? theme.cable.medium[trk.medium] : CABLE_FALLBACK
        }

        const busy = !stale && (pct ?? 0) >= 25
        const lineWidth = pulseKind
          ? 4.4
          : item.kind === 'corridor'
            ? hi
              ? 4.6
              : busy
                ? 3.8
                : 3.0
            : hi
              ? 3.4
              : busy
                ? 2.6
                : hasLive
                  ? 1.9
                  : 1.3
        const opacity = pulseKind
          ? 1
          : hi
            ? 1
            : lo
              ? 0.1
              : item.kind === 'corridor'
                ? 0.92
                : busy
                  ? 0.92
                  : hasLive
                    ? 0.72
                    : 0.42

        return (
          <group key={item.key}>
            <PulsingLine
              pulseKind={pulseKind}
              points={item.points}
              color={color}
              lineWidth={lineWidth}
              dashed={isLldpOnly}
              dashSize={0.25}
              gapSize={0.15}
              transparent
              opacity={opacity}
              onPointerOver={(e) => {
                e.stopPropagation()
                onHoverSiteLink?.(item.key)
                document.body.style.cursor = 'pointer'
              }}
              onPointerOut={(e) => {
                e.stopPropagation()
                onHoverSiteLink?.(null)
                document.body.style.cursor = 'auto'
              }}
              onClick={(e) => {
                e.stopPropagation()
                onSelectInternalLink?.(item.key)
              }}
            />

            {/* Compact corridor rate pill when Corridor LOD aggregates a large hall */}
            {item.kind === 'corridor' && cor && (
              <Html position={item.midpoint} zIndexRange={[78, 0]}>
                <button
                  type="button"
                  className={isDown ? 'link-down-blink-pill' : errActive ? 'link-error-pulse-pill' : undefined}
                  style={corridorPillStyle(isDown ? DOWN_ALERT_COLOR : errActive ? ERROR_ALERT_COLOR : cor.color, hi, lo, pulseKind)}
                  title="Click or zoom in to inspect rack-to-rack trays"
                  onMouseEnter={() => onHoverSiteLink?.(item.key)}
                  onMouseLeave={() => onHoverSiteLink?.(null)}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelectInternalLink?.(item.key)
                  }}
                >
                  <div style={{ fontWeight: 700, color: theme.text.primary }}>
                    {`${cor.locA} ⇄ ${cor.locB}`}
                  </div>
                  <div
                    style={{
                      fontSize: 9.5,
                      color: isDown ? theme.alert.downDark : errActive ? theme.alert.errorDark : cor.color,
                      fontWeight: 600,
                    }}
                  >
                    {`${cor.linkCount}${cor.speedBucket ? `×${cor.speedBucket}` : ''}`}
                    {cor.peakBps !== null ? ` · ${compactBps(cor.peakBps)}` : ''}
                    {cor.pct !== null && !cor.stale ? ` · ${formatPct(cor.pct)}%` : ''}
                    {isDown
                      ? ` · ⚠ ${cor.downCount}/${cor.linkCount} DOWN`
                      : errActive
                        ? ` · ⚠ ${formatErrorRateCompact(cor.errorRate)}`
                        : ''}
                  </div>
                </button>
              </Html>
            )}

            {/* Compact clickable DOWN/error badge on individual alerting rack-to-rack trunks (hidden while hovered tooltip is open) */}
            {item.kind === 'trunk' && trk && pulseKind && hoveredSiteLinkKey !== item.key && (
              <Html position={item.midpoint} zIndexRange={[79, 0]}>
                <button
                  type="button"
                  className={isDown ? 'link-down-blink-pill' : 'link-error-pulse-pill'}
                  style={{
                    pointerEvents: 'auto',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transform: 'translate(-50%, -115%)',
                    background: isDown ? theme.alert.downDark : theme.alert.errorDark,
                    color: '#ffffff',
                    border: '1.5px solid #ffffff',
                    borderRadius: 999,
                    padding: '2px 7px',
                    fontFamily: 'ui-monospace, monospace',
                    fontSize: 9.5,
                    fontWeight: 700,
                    lineHeight: 1.25,
                  }}
                  title={`${trk.rackA} ⇄ ${trk.rackB} · click to inspect ${isDown ? 'down' : 'erroring'} cables`}
                  onMouseEnter={() => onHoverSiteLink?.(item.key)}
                  onMouseLeave={() => onHoverSiteLink?.(null)}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelectInternalLink?.(item.key)
                  }}
                >
                  {isDown
                    ? trk.count > 1
                      ? `⚠ ${trk.downCount}/${trk.count} DOWN`
                      : '⚠ DOWN'
                    : `⚠ ${formatErrorRateCompact(trk.errorRate)}`}
                </button>
              </Html>
            )}
          </group>
        )
      })}

      {/* Floating tooltip when directly hovering an individual rack-to-rack tray */}
      {hoveredTray && hoveredTray.kind === 'trunk' && hoveredTip && (
        <Html position={hoveredTray.midpoint} zIndexRange={[110, 0]} style={{ pointerEvents: 'none' }}>
          <div style={cableTipStyle}>
            <div style={{ fontWeight: 700, color: theme.text.primary }}>{hoveredTip.title}</div>
            <div style={{ color: theme.text.secondary, fontSize: 10 }}>{hoveredTip.meta}</div>
            {hoveredTip.rate && (
              <div style={{ fontWeight: 600, color: hoveredTip.color, marginTop: 2 }}>{hoveredTip.rate}</div>
            )}
            {hoveredTip.alert && (
              <div
                style={{
                  fontWeight: 700,
                  color:
                    hoveredTip.alertSeverity === 'down'
                      ? theme.alert.downDark
                      : hoveredTip.alertSeverity === 'warn'
                        ? theme.alert.warnDark
                        : theme.alert.errorDark,
                  fontSize: 10,
                  marginTop: 2,
                }}
              >
                {`⚠ ${hoveredTip.alert}`}
              </div>
            )}
            <div style={{ color: theme.text.muted, fontSize: 9.5, marginTop: 1 }}>{hoveredTip.hint}</div>
          </div>
        </Html>
      )}

      {legacyLines.map((l) => {
        const c = cableLive ? bundleColor(l.ids, cableLive) : null
        const downActive = !!(
          cableLive &&
          l.ids.some((id) => {
            const m = cableLive.get(id)
            return m && !m.stale && Boolean(m.down)
          })
        )
        const errActive =
          !downActive &&
          !!(
            cableLive &&
            l.ids.some((id) => {
              const m = cableLive.get(id)
              return m && !m.stale && (m.errorRate ?? 0) > 0
            })
          )
        const legacyPulse: PulseKind | null = downActive ? 'down' : errActive ? 'error' : null
        return (
          <PulsingLine
            key={l.key}
            pulseKind={legacyPulse}
            points={l.points}
            color={downActive ? DOWN_ALERT_COLOR : errActive ? ERROR_ALERT_COLOR : (c ?? CABLE_FALLBACK)}
            lineWidth={legacyPulse ? 4.5 : c ? 2.5 : 1.5}
            transparent
            opacity={legacyPulse ? 1 : activeTrace ? l.intensity * 0.15 : c ? 1 : l.intensity}
          />
        )
      })}

      {traceLines.map((l) => (
        <Line
          key={l.key}
          points={l.points}
          color={theme.cable.highlight}
          lineWidth={3.2}
          transparent
          opacity={1}
        />
      ))}

      {/* Keep unused lldpSegments prop reference safe for callers that omit siteSummary */}
      {!siteSummary && lldpSegments.length > 0 && null}
    </>
  )
}
