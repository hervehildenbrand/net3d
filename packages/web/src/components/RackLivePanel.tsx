import { useEffect, useMemo, useRef, useState } from 'react'
import {
  activeQosDropPps,
  BREAKER_WARN_AMPS,
  compactBps,
  CPU_CRIT_PCT,
  CPU_WARN_PCT,
  deviceBestLivePower,
  deviceHaFaultCount,
  faceLabel,
  formatBps,
  formatDiscardRateCompact,
  formatErrorRateCompact,
  formatKwCompact,
  hasAnyDeviceDrift,
  hasPipelineHardwareErrors,
  hasQosPfcWatchdog,
  hasRackPowerSignal,
  isCriticalDeviceAlarm,
  MEM_CRIT_PCT,
  MEM_WARN_PCT,
  PIPELINE_UTIL_CRIT_PCT,
  PIPELINE_UTIL_WARN_PCT,
  SKEW_WARN_RATIO,
  vxlanOperDownState,
  type DeviceLiveInfo,
  type SiteDevicesTelemetry,
  type SitePowerTelemetry,
} from '@net3d/shared'
import type { SiteCable, SiteRack } from '../hooks/useSiteDetail'
import {
  DOWN_ALERT_COLOR,
  ERROR_ALERT_COLOR,
  formatPct,
  utilT,
  type RackTelemetrySummary,
} from '../lib/liveTelemetry'
import { rackPowerLoad, railColor } from '../lib/powerOverlay'
import { collectSiteRoles } from '../lib/roleHighlight'
import { availableMetrics, type SpecMetric } from '../lib/specsHeatmap'
import { sortWithLoadHysteresis, updateLoadEma } from '../lib/stableSort'
import { collectStatuses, statusColor } from '../lib/statusColors'
import { subnetColor } from '../lib/subnetColoring'
import { formatWatts } from '../lib/units'
import { useAppStore, type CableColorMode, type ColorMode } from '../store/useAppStore'
import { theme } from '../theme'
import { PowerHistoryChart } from './PowerHistoryChart'
import { RoleLegend } from './RoleLegend'
import { SpecsHeatmapLegend } from './SpecsHeatmapLegend'
import { ThermalLegend } from './ThermalLegend'
import { UtilLegend } from './UtilLegend'

type PanelTab = 'links' | 'devices'
type LinkFilter = 'all' | 'down' | 'outgoing' | 'intra' | 'hot' | 'errors'

const drawerStyle: React.CSSProperties = {
  position: 'absolute',
  top: 12,
  right: 12,
  bottom: 12,
  width: 320,
  zIndex: 25,
  background: theme.hud.background,
  border: `1px solid ${theme.hud.border}`,
  borderRadius: 8,
  boxShadow: theme.hud.shadow,
  fontFamily: 'ui-monospace, monospace',
  fontSize: 11.5,
  color: theme.text.primary,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
}

const collapsedBtnStyle: React.CSSProperties = {
  position: 'absolute',
  top: 16,
  right: 16,
  zIndex: 25,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  background: theme.hud.background,
  color: theme.text.primary,
  border: `1px solid ${theme.hud.border}`,
  borderRadius: 8,
  boxShadow: theme.hud.shadow,
  padding: '6px 10px',
  cursor: 'pointer',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
}

const chipStyle = (on: boolean): React.CSSProperties => ({
  background: on ? theme.hud.accent : '#ffffff',
  color: on ? '#ffffff' : theme.text.secondary,
  border: `1px solid ${on ? theme.hud.accent : theme.hud.border}`,
  borderRadius: 5,
  padding: '2px 7px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 10.5,
})

const tabStyle = (active: boolean): React.CSSProperties => ({
  flex: 1,
  border: 0,
  borderBottom: `2px solid ${active ? theme.hud.accent : 'transparent'}`,
  background: active ? '#ffffff' : '#f8fafc',
  color: active ? theme.text.primary : theme.text.muted,
  fontFamily: 'inherit',
  fontSize: 11,
  fontWeight: 600,
  padding: '7px 6px',
  cursor: 'pointer',
})

const secLabelStyle: React.CSSProperties = {
  fontSize: 9.5,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: 0.6,
  color: theme.text.muted,
  display: 'flex',
  justifyContent: 'space-between',
  marginTop: 4,
}

function shortDevName(name: string, rackName: string): string {
  const prefix = `${rackName}-`
  return name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name
}

const healthBadgeStyle: React.CSSProperties = {
  fontSize: 8.5,
  fontWeight: 700,
  padding: '1px 4px',
  borderRadius: 3,
  flexShrink: 0,
}

interface DeviceHealthIndicators {
  alarmCount: number
  hasCritAlarm: boolean
  ntpUnsynced: boolean
  haFaults: number
  qosAlert: 'crit' | 'warn' | null
  pipelineAlert: 'crit' | 'warn' | null
  fibAlert: 'crit' | 'warn' | null
  bgpDownCount: number
  evpnDownCount: number
  vxlanFault: boolean
  cpuPct: number | null
  memPct: number | null
}

function finiteResourcePct(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function summarizeDeviceHealth(info: DeviceLiveInfo | undefined): DeviceHealthIndicators {
  const activeAlarms = (info?.alarms ?? []).filter((a) => !a.stale)
  const hasCritAlarm = activeAlarms.some(isCriticalDeviceAlarm)
  const ntpUnsynced = Boolean(info?.ntp && !info.ntp.stale && info.ntp.enabled !== false && info.ntp.synchronized === false)
  const haFaults = deviceHaFaultCount(info?.hardware)
  const qos = info?.qos && !info.qos.stale ? info.qos : null
  const qosAlert: 'crit' | 'warn' | null = qos
    ? hasQosPfcWatchdog(qos)
      ? 'crit'
      : (activeQosDropPps(qos) ?? 0) > 0
        ? 'warn'
        : null
    : null
  const pipe = info?.pipeline && !info.pipeline.stale ? info.pipeline : null
  const rawPipeUtil = pipe ? finiteResourcePct(pipe.maxResourceUtilizationPct) : null
  const pipeUtil = rawPipeUtil !== null ? Math.round(rawPipeUtil * 10) / 10 : null
  const pipelineAlert: 'crit' | 'warn' | null = pipe
    ? hasPipelineHardwareErrors(pipe) || (pipeUtil !== null && pipeUtil >= PIPELINE_UTIL_CRIT_PCT)
      ? 'crit'
      : pipeUtil !== null && pipeUtil >= PIPELINE_UTIL_WARN_PCT
        ? 'warn'
        : null
    : null
  const fwd = info?.forwarding && !info.forwarding.stale ? info.forwarding : null
  const fibAlert: 'crit' | 'warn' | null = fwd
    ? fwd.allSynced === false
      ? 'crit'
      : fwd.fibAnomalies != null && fwd.fibAnomalies > 0
        ? 'warn'
        : null
    : null
  const bgpDownCount = info?.bgp && !info.bgp.stale && info.bgp.down > 0 ? info.bgp.down : 0
  const evpnDownCount = info?.evpn && !info.evpn.stale && info.evpn.esiDownCount > 0 ? info.evpn.esiDownCount : 0
  const vxlanFault =
    vxlanOperDownState(info?.vxlan) !== null ||
    Boolean(info?.vxlan && !info.vxlan.stale && info.vxlan.vniDownCount > 0)
  const res = info?.resources && !info.resources.stale ? info.resources : null
  const cpuPct = res ? finiteResourcePct(res.cpuTotalPct) : null
  // EOS 4.28 leaves memory.utilizationPct null; never infer a percentage from reservedBytes.
  const memPct = res ? finiteResourcePct(res.memory?.utilizationPct) : null
  return {
    alarmCount: activeAlarms.length,
    hasCritAlarm,
    ntpUnsynced,
    haFaults,
    qosAlert,
    pipelineAlert,
    fibAlert,
    bgpDownCount,
    evpnDownCount,
    vxlanFault,
    cpuPct,
    memPct,
  }
}

function renderDeviceHealthPills(health: DeviceHealthIndicators) {
  return (
    <>
      {health.alarmCount > 0 && (
        <span
          style={{
            ...healthBadgeStyle,
            background: health.hasCritAlarm ? '#fee2e2' : '#fef3c7',
            color: health.hasCritAlarm ? '#b91c1c' : '#92400e',
          }}
        >
          {`${health.alarmCount} ALM`}
        </span>
      )}
      {health.ntpUnsynced && (
        <span style={{ ...healthBadgeStyle, background: '#fef3c7', color: '#92400e' }}>NTP!</span>
      )}
      {health.haFaults > 0 && (
        <span style={{ ...healthBadgeStyle, background: '#fee2e2', color: '#b91c1c' }}>HA!</span>
      )}
      {health.qosAlert && (
        <span
          title={health.qosAlert === 'crit' ? 'PFC watchdog storm detected' : 'Active QoS queue packet drops'}
          style={{
            ...healthBadgeStyle,
            background: health.qosAlert === 'crit' ? '#fee2e2' : '#fef3c7',
            color: health.qosAlert === 'crit' ? '#b91c1c' : '#92400e',
          }}
        >
          QOS
        </span>
      )}
      {health.pipelineAlert && (
        <span
          title={
            health.pipelineAlert === 'crit'
              ? 'ASIC hardware errors or critical table utilization (>=95%)'
              : 'Elevated ASIC table utilization (>=85%)'
          }
          style={{
            ...healthBadgeStyle,
            background: health.pipelineAlert === 'crit' ? '#fee2e2' : '#fef3c7',
            color: health.pipelineAlert === 'crit' ? '#b91c1c' : '#92400e',
          }}
        >
          ASIC!
        </span>
      )}
      {health.fibAlert && (
        <span
          title={health.fibAlert === 'crit' ? 'FIB/AFT out of sync' : 'FIB anomalies detected'}
          style={{
            ...healthBadgeStyle,
            background: health.fibAlert === 'crit' ? '#fee2e2' : '#fef3c7',
            color: health.fibAlert === 'crit' ? '#b91c1c' : '#92400e',
          }}
        >
          FIB!
        </span>
      )}
      {health.bgpDownCount > 0 && (
        <span
          title={`${health.bgpDownCount} BGP session(s) down`}
          style={{ ...healthBadgeStyle, background: '#fef3c7', color: '#92400e' }}
        >
          BGP!
        </span>
      )}
      {health.evpnDownCount > 0 && (
        <span
          title={`${health.evpnDownCount} EVPN ESI(s) down`}
          style={{ ...healthBadgeStyle, background: '#fee2e2', color: '#b91c1c' }}
        >
          EVPN!
        </span>
      )}
      {health.vxlanFault && (
        <span
          title="VXLAN interface or VNI down"
          style={{ ...healthBadgeStyle, background: '#fee2e2', color: '#b91c1c' }}
        >
          VXLAN!
        </span>
      )}
    </>
  )
}

function pctToneStyle(pct: number, warnPct: number, critPct: number): React.CSSProperties | undefined {
  if (pct >= critPct) return { color: '#b91c1c', fontWeight: 700 }
  if (pct >= warnPct) return { color: '#c2410c', fontWeight: 700 }
  return undefined
}

export interface RackLivePanelProps {
  rack: SiteRack
  allSiteRacks: SiteRack[]
  cables: SiteCable[]
  summary: RackTelemetrySummary
  open: boolean
  onToggleOpen: () => void
  telemetryAvailable: boolean
  historyAvailable?: boolean
  onInspectPortHistory?: (deviceName: string, portName: string) => void
  cableColorMode: CableColorMode
  onCableColorMode: (mode: CableColorMode) => void
  colorMode: ColorMode
  onColorMode: (mode: ColorMode) => void
  highlightedRoles: Set<string>
  onToggleRole: (name: string) => void
  onClearRoles: () => void
  specsMetric: SpecMetric | null
  onSpecsMetric: (metric: SpecMetric | null) => void
  hiddenStatuses: Set<string>
  onToggleHiddenStatus: (status: string) => void
  subnets: string[]
  powerVisible: boolean
  onTogglePower: () => void
  connectivityVisible: boolean
  onToggleConnectivity: () => void
  ipLabelsVisible: boolean
  onToggleIpLabels: () => void
  hoveredDeviceId?: string | null
  onHoverDevice: (deviceId: string | null) => void
  hoveredCableId?: string | null
  onHoverCable: (cableId: string | null) => void
  activeTraceCableIds: ReadonlySet<string> | null
  onSelectDevice: (deviceId: string) => void
  onClickCable: (cableId: string) => void
  onJumpToRack: (rackName: string) => void
  deviceTelemetry?: SiteDevicesTelemetry
  siteName?: string | null
  powerTelemetryAvailable?: boolean
  sitePowerTelemetry?: SitePowerTelemetry
  initialTab?: PanelTab
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}

export function RackLivePanel({
  rack,
  allSiteRacks,
  cables,
  summary,
  open,
  onToggleOpen,
  telemetryAvailable,
  historyAvailable = false,
  onInspectPortHistory,
  cableColorMode,
  onCableColorMode,
  colorMode,
  onColorMode,
  highlightedRoles,
  onToggleRole,
  onClearRoles,
  specsMetric,
  onSpecsMetric,
  hiddenStatuses,
  onToggleHiddenStatus,
  subnets,
  powerVisible,
  onTogglePower,
  connectivityVisible,
  onToggleConnectivity,
  ipLabelsVisible,
  onToggleIpLabels,
  hoveredDeviceId: hoveredDeviceIdProp,
  onHoverDevice,
  hoveredCableId: hoveredCableIdProp,
  onHoverCable,
  activeTraceCableIds,
  onSelectDevice,
  onClickCable,
  onJumpToRack,
  deviceTelemetry,
  siteName = null,
  powerTelemetryAvailable = false,
  sitePowerTelemetry,
  initialTab = 'links',
  mobile = false,
}: RackLivePanelProps) {
  const storeHoveredDeviceId = useAppStore((s) => s.hoveredDeviceId)
  const storeHoveredCableId = useAppStore((s) => s.hoveredCableId)
  const hoveredDeviceId = hoveredDeviceIdProp !== undefined ? hoveredDeviceIdProp : storeHoveredDeviceId
  const hoveredCableId = hoveredCableIdProp !== undefined ? hoveredCableIdProp : storeHoveredCableId
  const [tab, setTab] = useState<PanelTab>(initialTab)
  const [filter, setFilter] = useState<LinkFilter>('all')
  const [layersOpen, setLayersOpen] = useState(false)
  const [powerOpen, setPowerOpen] = useState(false)
  const [showPowerHistory, setShowPowerHistory] = useState(false)
  const rackPower = sitePowerTelemetry?.racks[rack.name]

  const usedU = useMemo(
    () => rack.devices.reduce((s, d) => s + (d.position !== null ? d.uHeight : 0), 0),
    [rack.devices],
  )
  const powerLoad = useMemo(() => rackPowerLoad(rack, cables), [rack, cables])
  const mountedDevices = useMemo(
    () =>
      rack.devices
        .filter((d) => d.position !== null)
        .sort((a, b) => (b.position ?? 0) - (a.position ?? 0) || a.name.localeCompare(b.name)),
    [rack.devices],
  )
  const unpositionedDevices = useMemo(
    () => rack.devices.filter((d) => d.position === null).sort((a, b) => a.name.localeCompare(b.name)),
    [rack.devices],
  )

  const roles = useMemo(() => collectSiteRoles([rack]), [rack])
  const metrics = useMemo(() => availableMetrics(allSiteRacks), [allSiteRacks])
  const statuses = useMemo(() => collectStatuses([rack]), [rack])

  const cableModes: CableColorMode[] = telemetryAvailable ? ['live', 'medium', 'speed'] : ['medium', 'speed']
  const { rackTotal } = summary
  const listHoveredRef = useRef(false)
  const prevOrderRef = useRef<{
    rackId: string
    links: string[]
    trunks: string[]
    linkEma: Map<string, number>
    trunkEma: Map<string, number>
  }>({
    rackId: '',
    links: [],
    trunks: [],
    linkEma: new Map(),
    trunkEma: new Map(),
  })

  const hasLiveLinks = useMemo(
    () => summary.links.some((l) => l.rxBps !== null || l.txBps !== null),
    [summary.links],
  )
  const hasLiveTrunks = useMemo(
    () => summary.outgoingTrunks.some((t) => t.rxBps !== null || t.txBps !== null),
    [summary.outgoingTrunks],
  )

  const { stableLinks, nextLinkEma } = useMemo(() => {
    const sameRack = prevOrderRef.current.rackId === rack.id
    const rawLoad = (l: (typeof summary.links)[number]) =>
      l.rxBps !== null || l.txBps !== null ? Math.max(l.rxBps ?? 0, l.txBps ?? 0) : -1
    const prevOrder = sameRack && hasLiveLinks && prevOrderRef.current.links.length > 0 ? prevOrderRef.current.links : undefined
    const ema = hasLiveLinks
      ? updateLoadEma(
          sameRack ? prevOrderRef.current.linkEma : new Map(),
          summary.links,
          (l) => l.cableId,
          rawLoad,
        )
      : new Map<string, number>()
    const sorted = sortWithLoadHysteresis(summary.links, {
      idOf: (l) => l.cableId,
      severityOf: (l) => (l.isInfraDown ? 3 : l.errorRate > 0 ? 2 : l.discardRate > 0 ? 1 : 0),
      loadOf: (l) => (prevOrder ? (ema.get(l.cableId) ?? rawLoad(l)) : rawLoad(l)),
      tieBreak: (a, b) =>
        b.errorRate - a.errorRate ||
        (a.scope !== b.scope ? (a.scope === 'outgoing' ? -1 : 1) : 0) ||
        a.localDevice.localeCompare(b.localDevice) ||
        a.localPort.localeCompare(b.localPort) ||
        a.cableId.localeCompare(b.cableId),
      prevOrder,
      frozen: listHoveredRef.current,
    })
    return { stableLinks: sorted, nextLinkEma: ema }
  }, [summary.links, rack.id, hasLiveLinks])

  const { stableOutgoingTrunks, nextTrunkEma } = useMemo(() => {
    const sameRack = prevOrderRef.current.rackId === rack.id
    const rawLoad = (t: (typeof summary.outgoingTrunks)[number]) =>
      t.rxBps !== null || t.txBps !== null ? Math.max(t.rxBps ?? 0, t.txBps ?? 0) : -1
    const prevOrder = sameRack && hasLiveTrunks && prevOrderRef.current.trunks.length > 0 ? prevOrderRef.current.trunks : undefined
    const ema = hasLiveTrunks
      ? updateLoadEma(
          sameRack ? prevOrderRef.current.trunkEma : new Map(),
          summary.outgoingTrunks,
          (t) => t.id,
          rawLoad,
        )
      : new Map<string, number>()
    const sorted = sortWithLoadHysteresis(summary.outgoingTrunks, {
      idOf: (t) => t.id,
      severityOf: (t) =>
        t.downCount > 0 ? 1000 + t.downCount : t.errorRate > 0 ? 2 : t.discardRate > 0 ? 1 : 0,
      loadOf: (t) => (prevOrder ? (ema.get(t.id) ?? rawLoad(t)) : rawLoad(t)),
      tieBreak: (a, b) => b.errorRate - a.errorRate || b.count - a.count || a.id.localeCompare(b.id),
      prevOrder,
      frozen: listHoveredRef.current,
    })
    return { stableOutgoingTrunks: sorted, nextTrunkEma: ema }
  }, [summary.outgoingTrunks, rack.id, hasLiveTrunks])

  useEffect(() => {
    const sameRack = prevOrderRef.current.rackId === rack.id
    prevOrderRef.current = {
      rackId: rack.id,
      links: hasLiveLinks ? stableLinks.map((l) => l.cableId) : sameRack ? prevOrderRef.current.links : [],
      trunks: hasLiveTrunks ? stableOutgoingTrunks.map((t) => t.id) : sameRack ? prevOrderRef.current.trunks : [],
      linkEma: hasLiveLinks ? nextLinkEma : sameRack ? prevOrderRef.current.linkEma : new Map(),
      trunkEma: hasLiveTrunks ? nextTrunkEma : sameRack ? prevOrderRef.current.trunkEma : new Map(),
    }
  }, [rack.id, hasLiveLinks, hasLiveTrunks, stableLinks, stableOutgoingTrunks, nextLinkEma, nextTrunkEma])

  const downLinkRowCount = useMemo(() => stableLinks.filter((l) => l.isDown).length, [stableLinks])
  const errorLinkRowCount = useMemo(() => stableLinks.filter((l) => l.errorRate > 0).length, [stableLinks])
  const activeFilter: LinkFilter =
    (filter === 'down' && downLinkRowCount === 0) || (filter === 'errors' && errorLinkRowCount === 0)
      ? 'all'
      : filter

  const visibleLinks = useMemo(
    () =>
      stableLinks.filter((l) => {
        if (activeFilter === 'down') return l.isDown
        if (activeFilter === 'outgoing') return l.scope === 'outgoing'
        if (activeFilter === 'intra') return l.scope === 'intra'
        if (activeFilter === 'hot') return !l.stale && (l.pct ?? 0) >= 10
        if (activeFilter === 'errors') return l.errorRate > 0
        return true
      }),
    [stableLinks, activeFilter],
  )
  const visibleOutgoingTrunks = useMemo(
    () =>
      activeFilter === 'down'
        ? stableOutgoingTrunks.filter((t) => t.downCount > 0)
        : activeFilter === 'errors'
          ? stableOutgoingTrunks.filter((t) => t.errorRate > 0)
          : stableOutgoingTrunks,
    [stableOutgoingTrunks, activeFilter],
  )

  const staleDevicesInRack = useMemo(
    () => (deviceTelemetry ? rack.devices.filter((d) => deviceTelemetry.devices[d.name]?.stale).length : 0),
    [rack.devices, deviceTelemetry],
  )
  const hasDown = telemetryAvailable && rackTotal.downCount > 0
  const hasErrors = !hasDown && telemetryAvailable && rackTotal.errorCount > 0
  const hasWarn = !hasDown && !hasErrors && telemetryAvailable && (rackTotal.discardCount > 0 || staleDevicesInRack > 0)

  // Collapsed slim live-rate pill (desktop only)
  if (!mobile && !open) {
    const compactLive =
      telemetryAvailable && rackTotal.hasLive
        ? rackTotal.stale
          ? 'stale'
          : `↓${compactBps(rackTotal.rxBps ?? 0)} ↑${compactBps(rackTotal.txBps ?? 0)}`
        : null
    return (
      <button
        type="button"
        onClick={onToggleOpen}
        style={{
          ...collapsedBtnStyle,
          ...(hasDown
            ? { background: theme.alert.downBg, border: `1px solid ${DOWN_ALERT_COLOR}` }
            : hasErrors
              ? { background: theme.alert.errorBg, border: `1px solid ${ERROR_ALERT_COLOR}` }
              : hasWarn
                ? { background: theme.alert.warnBg, border: `1px solid ${theme.alert.warn}` }
                : {}),
        }}
        title="Expand rack overview & live links"
      >
        {(compactLive || hasDown || hasErrors || hasWarn) && (
          <span
            className={hasDown ? 'link-down-blink-pill' : hasErrors ? 'link-error-pulse-cell' : undefined}
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: hasDown
                ? DOWN_ALERT_COLOR
                : hasErrors
                  ? ERROR_ALERT_COLOR
                  : hasWarn
                    ? theme.alert.warn
                    : rackTotal.stale
                      ? theme.heatmap.noData
                      : theme.cable.up,
              display: 'inline-block',
            }}
          />
        )}
        <strong>{rack.name}</strong>
        {hasDown ? (
          <span style={{ color: theme.alert.downDark, fontWeight: 700, fontSize: 10.5 }}>
            {`⚠ ${rackTotal.downCount} down`}
          </span>
        ) : hasErrors ? (
          <span style={{ color: theme.alert.errorDark, fontWeight: 700, fontSize: 10.5 }}>
            {`⚠ ${rackTotal.errorCount} err`}
          </span>
        ) : (
          hasWarn && (
            <span style={{ color: theme.alert.warnDark, fontWeight: 700, fontSize: 10.5 }}>
              {rackTotal.discardCount > 0
                ? `⚠ ${rackTotal.discardCount} disc`
                : `⚠ ${staleDevicesInRack} stale`}
            </span>
          )
        )}
        {compactLive && <span style={{ color: theme.text.secondary }}>{compactLive}</span>}
        <span style={{ color: theme.text.muted }}>◂</span>
      </button>
    )
  }

  const colorOptions: { mode: ColorMode; label: string }[] = [{ mode: 'none', label: 'None' }]
  if (roles.length > 0) colorOptions.push({ mode: 'role', label: 'Role' })
  if (metrics.length > 0) colorOptions.push({ mode: 'specs', label: 'Specs' })
  colorOptions.push({ mode: 'capacity', label: 'Capacity' })
  if (statuses.length > 0) colorOptions.push({ mode: 'status', label: 'Status' })
  if (subnets.length > 0) colorOptions.push({ mode: 'subnet', label: 'Subnet' })
  if (telemetryAvailable || powerTelemetryAvailable) {
    colorOptions.push({ mode: 'livePower', label: 'Live power' })
  }
  if (telemetryAvailable) {
    colorOptions.push({ mode: 'thermal', label: 'Thermal' })
  }

  const selectColor = (mode: ColorMode) => {
    if (mode === 'specs' && !specsMetric && metrics.length > 0) onSpecsMetric(metrics[0]!)
    onColorMode(mode)
  }

  return (
    <aside
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11.5,
              color: theme.text.primary,
              display: 'flex',
              flexDirection: 'column',
            }
          : drawerStyle
      }
    >
      {/* Header + zero-click live aggregate banner + quick controls */}
      <div style={{ padding: '10px 11px 8px', borderBottom: `1px solid ${theme.hud.border}`, display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {rack.name}
            </div>
            <div style={{ fontSize: 10, color: theme.text.muted }}>
              {`${rack.devices.length}/${rack.devices.length} dev · ${usedU}/${rack.uHeight}U`}
              {hasRackPowerSignal(rackPower)
                ? ` · ⚡ ${formatKwCompact(rackPower.totalPowerW)}${rackPower.breakerTripped ? ' ⚠ TRIP' : ''}`
                : powerLoad.totalW > 0
                  ? ` · ${formatWatts(powerLoad.totalW)}`
                  : ''}
            </div>
          </div>
          {!mobile && (
            <button
              type="button"
              onClick={onToggleOpen}
              title="Collapse panel for full-screen 3D"
              style={{
                border: `1px solid ${theme.hud.border}`,
                background: '#f8fafc',
                color: theme.text.secondary,
                borderRadius: 4,
                padding: '2px 7px',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 11,
              }}
            >
              ▸
            </button>
          )}
        </div>

        {/* Zero-click live bandwidth banner (strictly hidden when telemetryAvailable is false) */}
        {telemetryAvailable && (
          <div
            style={{
              background: hasDown
                ? theme.alert.downBg
                : hasErrors
                  ? theme.alert.errorBg
                  : hasWarn
                    ? theme.alert.warnBg
                    : '#f8fafc',
              border: `1px solid ${
                hasDown
                  ? theme.alert.downBorder
                  : hasErrors
                    ? theme.alert.errorBorder
                    : hasWarn
                      ? theme.alert.warn
                      : theme.hud.border
              }`,
              borderRadius: 6,
              padding: '6px 8px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontWeight: 700, fontSize: 11 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span
                  className={hasDown ? 'link-down-blink-pill' : hasErrors ? 'link-error-pulse-cell' : undefined}
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: hasDown
                      ? DOWN_ALERT_COLOR
                      : hasErrors
                        ? ERROR_ALERT_COLOR
                        : hasWarn
                          ? theme.alert.warn
                          : rackTotal.hasLive
                            ? rackTotal.stale
                              ? theme.heatmap.noData
                              : theme.cable.up
                            : theme.text.muted,
                  }}
                />
                {rackTotal.hasLive
                  ? rackTotal.stale
                    ? 'telemetry stale'
                    : `↓${formatBps(rackTotal.rxBps ?? 0)}  ↑${formatBps(rackTotal.txBps ?? 0)}`
                  : 'waiting for telemetry…'}
              </span>
              {hasDown ? (
                <span style={{ color: theme.alert.downDark, fontSize: 10 }}>
                  {`⚠ ${rackTotal.downCount} down`}
                </span>
              ) : hasErrors ? (
                <span style={{ color: theme.alert.errorDark, fontSize: 10 }}>
                  {`⚠ ${rackTotal.errorCount} err (${formatErrorRateCompact(rackTotal.errorRate)})`}
                </span>
              ) : rackTotal.discardCount > 0 ? (
                <span style={{ color: theme.alert.warnDark, fontSize: 10 }}>
                  {`⚠ ${rackTotal.discardCount} disc`}
                </span>
              ) : (
                rackTotal.peakPct !== null && !rackTotal.stale && (
                  <span style={{ color: theme.text.secondary }}>{`peak ${formatPct(rackTotal.peakPct)}%`}</span>
                )
              )}
            </div>
            {staleDevicesInRack > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10, marginTop: 4 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, color: theme.alert.warnDark }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: theme.alert.warn }} />
                  {`⚠ ${staleDevicesInRack} device${staleDevicesInRack === 1 ? '' : 's'} stale`}
                </span>
                <span style={{ color: theme.text.muted, fontSize: 9.5 }}>gNMI unreachable</span>
              </div>
            )}
            {cableColorMode === 'live' && (
              <div style={{ marginTop: 6 }}>
                <UtilLegend />
              </div>
            )}
          </div>
        )}

        {/* Live Prometheus Rack Power Card (PDUs + A/B split + C1/C2 breakers + trend) */}
        {hasRackPowerSignal(rackPower) && (
          <div
            style={{
              background: rackPower.breakerTripped ? theme.alert.errorBg : '#fff7ed',
              border: `1px solid ${rackPower.breakerTripped ? theme.alert.errorBorder : '#fed7aa'}`,
              borderRadius: 6,
              padding: '6px 8px',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            {rackPower.source === 'pdu' ? (
              <button
                type="button"
                onClick={() => setPowerOpen((v) => !v)}
                style={{
                  background: 'none',
                  border: 0,
                  padding: 0,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  fontFamily: 'inherit',
                  fontSize: 11,
                  fontWeight: 700,
                  color: rackPower.breakerTripped ? theme.alert.errorDark : '#c2410c',
                }}
              >
                <span>
                  {`⚡ ${formatKwCompact(rackPower.totalPowerW)}`}
                  {rackPower.breakerTripped ? ' · ⚠ OCP TRIP' : ''}
                </span>
                <span style={{ fontSize: 9.5, fontWeight: 600, color: theme.text.secondary }}>
                  {`${rackPower.pduCount} PDU${rackPower.pduCount === 1 ? '' : 's'} ${powerOpen ? '▴' : '▾'}`}
                </span>
              </button>
            ) : (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  fontSize: 11,
                  fontWeight: 700,
                  color: '#c2410c',
                }}
              >
                <span>{`⚡ ${formatKwCompact(rackPower.totalPowerW)}`}</span>
                <span style={{ fontSize: 9.5, fontWeight: 600, color: theme.text.secondary }}>
                  {`${rackPower.measuredDeviceCount} dev`}
                </span>
              </div>
            )}
            {rackPower.legAW + rackPower.legBW > 0 && (() => {
              const aPct = Math.round((rackPower.legAW / (rackPower.legAW + rackPower.legBW)) * 100)
              return (
                <div>
                  <div style={{ display: 'flex', height: 6, borderRadius: 3, overflow: 'hidden', marginBottom: 2 }}>
                    <div style={{ width: `${aPct}%`, background: railColor('A') }} />
                    <div style={{ width: `${100 - aPct}%`, background: railColor('B') }} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: theme.text.muted }}>
                    <span>{`A ${aPct}% (${formatKwCompact(rackPower.legAW)})`}</span>
                    <span style={{ color: rackPower.imbalance > SKEW_WARN_RATIO ? '#b45309' : theme.text.muted }}>
                      {rackPower.imbalance > SKEW_WARN_RATIO ? `⚠ ${Math.round(rackPower.imbalance * 100)}% skew` : 'balanced'}
                    </span>
                    <span>{`B ${100 - aPct}%`}</span>
                  </div>
                </div>
              )
            })()}
            {powerOpen && rackPower.source === 'pdu' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, borderTop: `1px solid ${theme.hud.border}`, paddingTop: 5 }}>
                {rackPower.pdus.map((p) => (
                  <div key={p.pduName} style={{ fontSize: 9.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600, color: theme.text.primary }}>
                      <span>
                        {`${p.pduName}${p.side ? ` (${p.side}` : ''}${p.pduPair ? `${p.side ? ' · ' : ' ('}P${p.pduPair}` : ''}${p.side || p.pduPair ? ')' : ''}`}
                      </span>
                      <span style={{ color: '#c2410c' }}>{formatKwCompact(p.activePowerW)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: theme.text.muted, fontSize: 9 }}>
                      <span>
                        {[
                          p.currentA !== null ? `${p.currentA.toFixed(1)}A` : null,
                          p.voltageV !== null ? `${Math.round(p.voltageV)}V` : null,
                          p.powerFactor !== null ? `PF ${p.powerFactor.toFixed(2)}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <span>
                        {p.breakers
                          .map((b) => {
                            const flag = b.tripped ? ' TRIP' : b.currentA >= BREAKER_WARN_AMPS ? '!' : ''
                            return `${b.label} ${b.currentA.toFixed(1)}A${flag}`
                          })
                          .join(' / ')}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {siteName && (powerOpen || rackPower.source === 'devices') && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowPowerHistory((v) => !v)}
                  style={{
                    background: 'none',
                    border: 0,
                    padding: 0,
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: 9.5,
                    fontWeight: 600,
                    color: theme.hud.accent,
                  }}
                >
                  {showPowerHistory ? 'Hide rack power history ▴' : 'Show rack power history ▾'}
                </button>
                {showPowerHistory && <PowerHistoryChart scope="rack" site={siteName} target={rack.name} />}
              </div>
            )}
          </div>
        )}

        {/* Inline cable mode + overlays + collapsible Color by */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 3 }}>
            {cableModes.map((m) => (
              <button key={m} type="button" onClick={() => onCableColorMode(m)} style={chipStyle(cableColorMode === m)}>
                {m}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 3 }}>
            <button type="button" onClick={onToggleConnectivity} style={chipStyle(connectivityVisible)} title="Toggle data cabling">
              Cables
            </button>
            <button type="button" onClick={onTogglePower} style={chipStyle(powerVisible)} title="Toggle A/B power overlay (dims data cables)">
              Power
            </button>
            <button type="button" onClick={onToggleIpLabels} style={chipStyle(ipLabelsVisible)} title="Show primary IP labels in 3D">
              IPs
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setLayersOpen((v) => !v)}
          style={{
            background: 'none',
            border: 0,
            padding: 0,
            textAlign: 'left',
            cursor: 'pointer',
            color: theme.text.secondary,
            fontFamily: 'inherit',
            fontSize: 10.5,
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>{`Color devices by: ${colorMode}`}</span>
          <span>{layersOpen ? '▴' : '▾'}</span>
        </button>

        {layersOpen && (
          <div style={{ background: '#f8fafc', border: `1px solid ${theme.hud.border}`, borderRadius: 6, padding: 8 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {colorOptions.map((opt) => (
                <button key={opt.mode} type="button" onClick={() => selectColor(opt.mode)} style={chipStyle(colorMode === opt.mode)}>
                  {opt.label}
                </button>
              ))}
            </div>
            {colorMode === 'role' && (
              <div style={{ marginTop: 6 }}>
                <RoleLegend racks={[rack]} highlighted={highlightedRoles} onToggle={onToggleRole} onClear={onClearRoles} embedded />
              </div>
            )}
            {colorMode === 'specs' && (
              <div style={{ marginTop: 6 }}>
                <SpecsHeatmapLegend racks={allSiteRacks} metric={specsMetric} onSelect={onSpecsMetric} embedded />
              </div>
            )}
            {(colorMode === 'livePower' || colorMode === 'thermal') && (
              <ThermalLegend mode={colorMode} />
            )}
            {colorMode === 'status' && (
              <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {statuses.map((s) => {
                  const hidden = hiddenStatuses.has(s)
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => onToggleHiddenStatus(s)}
                      style={{
                        ...chipStyle(!hidden),
                        opacity: hidden ? 0.45 : 1,
                        borderLeft: `3px solid ${statusColor(s)}`,
                      }}
                    >
                      {s}
                    </button>
                  )
                })}
              </div>
            )}
            {colorMode === 'subnet' && (
              <div style={{ marginTop: 6, maxHeight: 110, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {subnets.map((s) => (
                  <div key={s} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10 }}>
                    <span style={{ width: 9, height: 9, borderRadius: 2, background: subnetColor(s, subnets), display: 'inline-block' }} />
                    <span>{s}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', borderBottom: `1px solid ${theme.hud.border}` }}>
        <button type="button" onClick={() => setTab('links')} style={tabStyle(tab === 'links')}>
          {`${telemetryAvailable ? 'Live Links' : 'Cables'} (${summary.links.length})`}
        </button>
        <button type="button" onClick={() => setTab('devices')} style={tabStyle(tab === 'devices')}>
          {`Devices (${rack.devices.length})`}
        </button>
      </div>

      {/* Scrollable Body */}
      <div
        onMouseEnter={() => {
          listHoveredRef.current = true
        }}
        onMouseLeave={() => {
          listHoveredRef.current = false
        }}
        style={{ flex: 1, overflowY: 'auto', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}
      >
        {tab === 'links' ? (
          <>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {(
                [
                  'all',
                  ...(telemetryAvailable && downLinkRowCount > 0 ? ['down'] : []),
                  'outgoing',
                  'intra',
                  ...(telemetryAvailable ? ['hot'] : []),
                  ...(telemetryAvailable && errorLinkRowCount > 0 ? ['errors'] : []),
                ] as LinkFilter[]
              ).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  style={
                    f === 'down'
                      ? {
                          ...chipStyle(activeFilter === f),
                          background: activeFilter === f ? DOWN_ALERT_COLOR : theme.alert.downBg,
                          color: activeFilter === f ? '#ffffff' : theme.alert.downDark,
                          border: `1px solid ${DOWN_ALERT_COLOR}`,
                          fontWeight: 700,
                        }
                      : f === 'errors'
                        ? {
                            ...chipStyle(activeFilter === f),
                            background: activeFilter === f ? ERROR_ALERT_COLOR : theme.alert.errorBg,
                            color: activeFilter === f ? '#ffffff' : theme.alert.errorDark,
                            border: `1px solid ${ERROR_ALERT_COLOR}`,
                            fontWeight: 700,
                          }
                        : chipStyle(activeFilter === f)
                  }
                >
                  {f === 'all'
                    ? 'All'
                    : f === 'down'
                      ? `Down (${downLinkRowCount})`
                      : f === 'outgoing'
                        ? 'Uplinks'
                        : f === 'intra'
                          ? 'Intra'
                          : f === 'errors'
                            ? `Errors (${errorLinkRowCount})`
                            : 'Busy ≥10%'}
                </button>
              ))}
            </div>

            {(activeFilter === 'all' || activeFilter === 'outgoing' || activeFilter === 'down' || activeFilter === 'errors') && visibleOutgoingTrunks.length > 0 && (
              <>
                <div style={secLabelStyle}>
                  <span>{`Outgoing trunks (${visibleOutgoingTrunks.length})`}</span>
                  <span>click to jump</span>
                </div>
                {visibleOutgoingTrunks.map((trk) => {
                  const hovered = hoveredCableId !== null && (trk.id === hoveredCableId || trk.cableIds.includes(hoveredCableId))
                  const traced = activeTraceCableIds ? trk.chainCableIds.some((id) => activeTraceCableIds.has(id)) : false
                  const isDown = trk.downCount > 0
                  const alerting = !isDown && trk.errorRate > 0
                  const discWarn = !isDown && !alerting && trk.discardRate > 0
                  return (
                    <button
                      key={trk.id}
                      type="button"
                      onMouseEnter={() => onHoverCable(trk.cableIds[0] ?? trk.id)}
                      onMouseLeave={() => onHoverCable(null)}
                      onClick={() => {
                        if (trk.destRack) onJumpToRack(trk.destRack)
                        else if (trk.cableIds[0]) onClickCable(trk.cableIds[0])
                      }}
                      style={{
                        textAlign: 'left',
                        font: 'inherit',
                        background: traced
                          ? '#fef3c7'
                          : isDown
                            ? theme.alert.downBg
                            : alerting
                              ? theme.alert.errorBg
                              : discWarn
                                ? theme.alert.warnBg
                                : hovered
                                  ? '#f1f5f9'
                                  : '#ffffff',
                        border: `1px solid ${
                          isDown
                            ? DOWN_ALERT_COLOR
                            : alerting
                              ? ERROR_ALERT_COLOR
                              : discWarn
                                ? theme.alert.warn
                                : hovered || traced
                                  ? theme.cable.highlight
                                  : theme.hud.border
                        }`,
                        borderLeft: `3px solid ${trk.color}`,
                        borderRadius: 6,
                        padding: '5px 8px',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 10.5 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {`→ ${trk.destLabel}`}
                        </span>
                        {isDown ? (
                          <span
                            className="link-down-blink-pill"
                            style={{
                              color: '#ffffff',
                              background: DOWN_ALERT_COLOR,
                              padding: '0 4px',
                              borderRadius: 3,
                              whiteSpace: 'nowrap',
                              fontSize: 9,
                            }}
                          >
                            {trk.count > 1 ? `⚠ ${trk.downCount}/${trk.count} DOWN` : '⚠ DOWN'}
                          </span>
                        ) : alerting ? (
                          <span style={{ color: theme.alert.errorDark, whiteSpace: 'nowrap', fontSize: 9.5 }}>
                            {`⚠ ${formatErrorRateCompact(trk.errorRate)}`}
                          </span>
                        ) : discWarn ? (
                          <span style={{ color: theme.alert.warnDark, whiteSpace: 'nowrap', fontSize: 9.5 }}>
                            {`⚠ ${formatDiscardRateCompact(trk.discardRate)}`}
                          </span>
                        ) : (
                          trk.pct !== null && !trk.stale && (
                            <span style={{ color: trk.color, whiteSpace: 'nowrap' }}>{`${formatPct(trk.pct)}%`}</span>
                          )
                        )}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
                        <span>
                          {`${trk.count}${trk.speedBucket ? `×${trk.speedBucket}` : ''} ${trk.medium}`}
                          {trk.viaLabel ? ` · ${trk.viaLabel}` : ''}
                        </span>
                        {(trk.rxBps !== null || trk.txBps !== null || trk.stale) && (
                          <span style={{ color: theme.text.secondary, whiteSpace: 'nowrap' }}>
                            {trk.stale ? 'stale' : `↓${compactBps(trk.rxBps ?? 0)} ↑${compactBps(trk.txBps ?? 0)}`}
                          </span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </>
            )}

            <div style={secLabelStyle}>
              <span>{`Links (${visibleLinks.length})`}</span>
              <span>hover glows 3D</span>
            </div>
            {visibleLinks.length === 0 && (
              <div style={{ color: theme.text.muted, fontSize: 10.5, padding: '6px 2px' }}>no matching links</div>
            )}
            {visibleLinks.slice(0, 60).map((lk) => {
              const hovered = hoveredCableId === lk.cableId
              const traced = !!activeTraceCableIds?.has(lk.cableId)
              const infraDown = lk.isInfraDown
              const serverDown = lk.isDown && !lk.isInfraDown
              const alerting = !lk.isDown && lk.errorRate > 0
              const discWarn = !lk.isDown && !alerting && lk.discardRate > 0
              const localShort = shortDevName(lk.localDevice, rack.name)
              const peerShort = lk.resolvedRemoteDevice
                ? shortDevName(lk.resolvedRemoteDevice, rack.name)
                : (lk.remotePort ?? '?')
              return (
                <div key={lk.cableId} style={{ display: 'flex', alignItems: 'stretch', gap: 4 }}>
                  <button
                    type="button"
                    onMouseEnter={() => onHoverCable(lk.cableId)}
                    onMouseLeave={() => onHoverCable(null)}
                    onClick={() => onClickCable(lk.cableId)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      textAlign: 'left',
                      font: 'inherit',
                      background: traced
                        ? '#fef3c7'
                        : infraDown
                          ? theme.alert.downBg
                          : alerting
                            ? theme.alert.errorBg
                            : discWarn
                              ? theme.alert.warnBg
                              : hovered
                                ? '#f1f5f9'
                                : '#ffffff',
                      border: `1px solid ${
                        infraDown
                          ? DOWN_ALERT_COLOR
                          : alerting
                            ? ERROR_ALERT_COLOR
                            : discWarn
                              ? theme.alert.warn
                              : hovered || traced
                                ? theme.cable.highlight
                                : theme.hud.border
                      }`,
                      borderLeft: `3px solid ${lk.color}`,
                      borderRadius: 5,
                      padding: '5px 7px',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 10 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {`${localShort}:${lk.localPort} ⇄ ${peerShort}${lk.remotePort && lk.resolvedRemoteDevice === lk.remoteDevice ? `:${lk.remotePort}` : ''}`}
                      </span>
                      {infraDown ? (
                        <span
                          className="link-down-blink-pill"
                          style={{
                            color: '#ffffff',
                            background: DOWN_ALERT_COLOR,
                            padding: '0 4px',
                            borderRadius: 3,
                            fontWeight: 700,
                            fontSize: 9,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          ⚠ DOWN
                        </span>
                      ) : serverDown ? (
                        <span
                          style={{
                            color: theme.alert.downDark,
                            background: theme.alert.downBg,
                            border: `1px solid ${theme.alert.downBorder}`,
                            padding: '0 4px',
                            borderRadius: 3,
                            fontWeight: 700,
                            fontSize: 9,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          DOWN
                        </span>
                      ) : alerting ? (
                        <span style={{ color: theme.alert.errorDark, fontWeight: 700, whiteSpace: 'nowrap' }}>
                          {`⚠ ${formatErrorRateCompact(lk.errorRate)}`}
                        </span>
                      ) : discWarn ? (
                        <span style={{ color: theme.alert.warnDark, fontWeight: 700, whiteSpace: 'nowrap' }}>
                          {`⚠ ${formatDiscardRateCompact(lk.discardRate)}`}
                        </span>
                      ) : (
                        lk.pct !== null && !lk.stale && (
                          <span style={{ color: lk.color, whiteSpace: 'nowrap' }}>{`${formatPct(lk.pct)}%`}</span>
                        )
                      )}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
                      <span>
                        {`${lk.speedBucket ? `${lk.speedBucket} ` : ''}${lk.described ? 'described' : lk.medium}`}
                      </span>
                      {(lk.rxBps !== null || lk.txBps !== null || lk.stale) && (
                        <span style={{ color: theme.text.secondary, whiteSpace: 'nowrap' }}>
                          {lk.stale ? 'stale' : `↓${compactBps(lk.rxBps ?? 0)} ↑${compactBps(lk.txBps ?? 0)}`}
                        </span>
                      )}
                    </div>
                  </button>
                  {historyAvailable && onInspectPortHistory && (
                    <button
                      type="button"
                      aria-label={`Traffic history for ${lk.localDevice}:${lk.localPort}`}
                      title={`View traffic history for ${lk.localDevice}:${lk.localPort}`}
                      onClick={() => onInspectPortHistory(lk.localDevice, lk.localPort)}
                      style={{
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: '#ffffff',
                        border: `1px solid ${theme.hud.border}`,
                        borderRadius: 5,
                        padding: '0 6px',
                        cursor: 'pointer',
                        color: theme.text.secondary,
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path
                          d="M1 9.5 L4 6 L6.5 7.8 L11 2.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  )}
                </div>
              )
            })}
            {visibleLinks.length > 60 && (
              <div style={{ color: theme.text.muted, fontSize: 10, textAlign: 'center' }}>
                {`+${visibleLinks.length - 60} more links (filter or click a device)`}
              </div>
            )}
          </>
        ) : (
          <>
            <div style={secLabelStyle}>
              <span>{`Mounted (U${rack.uHeight} → U1)`}</span>
              <span>live rx/tx</span>
            </div>
            {mountedDevices.map((d) => {
              const live = summary.byDevice.get(d.name)
              const liveInfo = deviceTelemetry?.devices[d.name]
              const health = summarizeDeviceHealth(liveInfo)
              const isStaleDev = Boolean(liveInfo?.stale)
              const drift = liveInfo?.facts?.drift
              const hovered = hoveredDeviceId === d.id
              const devDown = (live?.downCount ?? 0) > 0
              const alerting = !devDown && (live?.errorRate ?? 0) > 0
              const devDisc = !devDown && !alerting && (live?.discardRate ?? 0) > 0
              const fillPct =
                devDown || alerting
                  ? 100
                  : live && !live.stale && live.maxPct !== null
                    ? Math.max(6, Math.round(utilT(live.maxPct) * 100))
                    : 0
              return (
                <button
                  key={d.id}
                  type="button"
                  onMouseEnter={() => onHoverDevice(d.id)}
                  onMouseLeave={() => onHoverDevice(null)}
                  onClick={() => onSelectDevice(d.id)}
                  style={{
                    textAlign: 'left',
                    font: 'inherit',
                    background: devDown
                      ? theme.alert.downBg
                      : alerting
                        ? theme.alert.errorBg
                        : isStaleDev || devDisc
                          ? theme.alert.warnBg
                          : hovered
                            ? '#f1f5f9'
                            : '#ffffff',
                    border: `1px solid ${
                      devDown
                        ? DOWN_ALERT_COLOR
                        : alerting
                          ? ERROR_ALERT_COLOR
                          : isStaleDev || devDisc
                            ? theme.alert.warn
                            : hovered
                              ? theme.cable.highlight
                              : theme.hud.border
                    }`,
                    borderLeft: `3px solid ${devDown ? DOWN_ALERT_COLOR : alerting ? ERROR_ALERT_COLOR : `#${d.roleColor}`}`,
                    borderRadius: 5,
                    padding: '5px 7px',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 10.5 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0, flexWrap: 'wrap' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {`U${d.position} · ${shortDevName(d.name, rack.name)}`}
                      </span>
                      {isStaleDev && (
                        <span
                          style={{
                            fontSize: 8.5,
                            fontWeight: 700,
                            padding: '1px 4px',
                            borderRadius: 3,
                            background: theme.alert.warnBg,
                            border: `1px solid ${theme.alert.warn}`,
                            color: theme.alert.warnDark,
                            flexShrink: 0,
                          }}
                        >
                          STALE
                        </span>
                      )}
                      {drift && hasAnyDeviceDrift(drift) && (
                        <span
                          style={{
                            fontSize: 8.5,
                            fontWeight: 700,
                            padding: '1px 4px',
                            borderRadius: 3,
                            background: drift.serialMismatch ? '#fee2e2' : '#fef3c7',
                            color: drift.serialMismatch ? '#b91c1c' : '#92400e',
                            flexShrink: 0,
                          }}
                        >
                          {drift.serialMismatch ? 'DRIFT' : drift.recentlyRebooted ? 'REBOOT' : drift.modelDrift ? 'MODEL' : 'CLOCK'}
                        </span>
                      )}
                      {renderDeviceHealthPills(health)}
                    </span>
                    {devDown && live?.downCount ? (
                      <span
                        className="link-down-blink-pill"
                        style={{
                          color: '#ffffff',
                          background: DOWN_ALERT_COLOR,
                          padding: '0 4px',
                          borderRadius: 3,
                          fontWeight: 700,
                          fontSize: 9,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {`⚠ ${live.downCount} DOWN`}
                      </span>
                    ) : alerting && live?.errorRate ? (
                      <span style={{ color: theme.alert.errorDark, fontWeight: 700, fontSize: 9.5, whiteSpace: 'nowrap' }}>
                        {`⚠ ${formatErrorRateCompact(live.errorRate)}`}
                      </span>
                    ) : devDisc && live?.discardRate ? (
                      <span style={{ color: theme.alert.warnDark, fontWeight: 700, fontSize: 9.5, whiteSpace: 'nowrap' }}>
                        {`⚠ ${formatDiscardRateCompact(live.discardRate)}`}
                      </span>
                    ) : (
                      live?.maxPct !== null && live?.maxPct !== undefined && !live.stale && (
                        <span style={{ color: live.color ?? theme.text.secondary }}>{`${formatPct(live.maxPct)}%`}</span>
                      )
                    )}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
                    <span>
                      {`${d.roleName} · ${faceLabel(d.face, d.isFullDepth)}`}
                      {(() => {
                        const pdu = sitePowerTelemetry?.pdus[d.name]
                        if (pdu) return ` · ⚡ ${formatKwCompact(pdu.activePowerW)}`
                        const pw = deviceBestLivePower(d.name, sitePowerTelemetry, deviceTelemetry?.devices[d.name]?.hardware, null)
                        if (pw.watts === null || pw.source === 'rated' || pw.source === 'none') return ''
                        const tag =
                          pw.source === 'prom-netstatex' ? 'NetStateX' : pw.source === 'prom-hwmon' ? 'hwmon' : 'gNMI'
                        return ` · ⚡ ${Math.round(pw.watts)}W (${tag})`
                      })()}
                      {health.cpuPct !== null && (
                        <span style={pctToneStyle(health.cpuPct, CPU_WARN_PCT, CPU_CRIT_PCT)}>
                          {` · CPU ${Math.round(health.cpuPct)}%`}
                        </span>
                      )}
                      {health.memPct !== null && (
                        <span style={pctToneStyle(health.memPct, MEM_WARN_PCT, MEM_CRIT_PCT)}>
                          {` · MEM ${Math.round(health.memPct)}%`}
                        </span>
                      )}
                    </span>
                    {live && (live.rxBps !== null || live.txBps !== null || live.stale) && (
                      <span style={{ color: theme.text.secondary, whiteSpace: 'nowrap' }}>
                        {live.stale ? 'stale' : `↓${compactBps(live.rxBps ?? 0)} ↑${compactBps(live.txBps ?? 0)}`}
                      </span>
                    )}
                  </div>
                  {fillPct > 0 && live?.color && (
                    <div style={{ height: 3, borderRadius: 2, background: '#e2e8f0', overflow: 'hidden', marginTop: 4 }}>
                      <div
                        className="device-meter-fill"
                        style={{
                          width: '100%',
                          height: '100%',
                          background: live.color,
                          transformOrigin: 'left',
                          transform: `scaleX(${fillPct / 100})`,
                          transition: 'transform 600ms cubic-bezier(0.22, 1, 0.36, 1), background-color 600ms ease',
                        }}
                      />
                    </div>
                  )}
                </button>
              )
            })}

            {unpositionedDevices.length > 0 && (
              <>
                <div style={secLabelStyle}>
                  <span>{`0U / unpositioned (${unpositionedDevices.length})`}</span>
                  <span>click to inspect</span>
                </div>
                {unpositionedDevices.map((d) => {
                  const hovered = hoveredDeviceId === d.id
                  const liveInfo = deviceTelemetry?.devices[d.name]
                  const health = summarizeDeviceHealth(liveInfo)
                  const isStaleDev = Boolean(liveInfo?.stale)
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onMouseEnter={() => onHoverDevice(d.id)}
                      onMouseLeave={() => onHoverDevice(null)}
                      onClick={() => onSelectDevice(d.id)}
                      style={{
                        textAlign: 'left',
                        font: 'inherit',
                        background: isStaleDev ? theme.alert.warnBg : hovered ? '#f1f5f9' : '#ffffff',
                        border: `1px solid ${isStaleDev ? theme.alert.warn : hovered ? theme.cable.highlight : theme.hud.border}`,
                        borderLeft: `3px solid #${d.roleColor}`,
                        borderRadius: 5,
                        padding: '5px 7px',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 10.5 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                          <span>{`0U · ${shortDevName(d.name, rack.name)}`}</span>
                          {isStaleDev && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: theme.alert.warnBg,
                                border: `1px solid ${theme.alert.warn}`,
                                color: theme.alert.warnDark,
                              }}
                            >
                              STALE
                            </span>
                          )}
                          {renderDeviceHealthPills(health)}
                        </span>
                        <span style={{ color: theme.text.muted, fontSize: 9.5 }}>
                          {(() => {
                            const pdu = sitePowerTelemetry?.pdus[d.name]
                            if (pdu) return `⚡ ${formatKwCompact(pdu.activePowerW)}`
                            return d.roleName
                          })()}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
