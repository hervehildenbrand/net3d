import { useEffect, useMemo, useRef, useState } from 'react'
import {
  compactBps,
  formatBgpTimestamp,
  formatBps,
  formatCommitRate,
  formatDiscardRateCompact,
  formatErrorRateCompact,
  formatKwCompact,
  hasAnyDeviceDrift,
  hasRackPowerSignal,
  naturalCompare,
  rackDeviceHealthRollup,
  SKEW_WARN_RATIO,
  type CollectorEventEntry,
  type HistoryRange,
  type SiteDevicesTelemetry,
  type SitePowerTelemetry,
} from '@net3d/shared'
import type { SiteRack } from '../hooks/useSiteDetail'
import { useTelemetryEvents } from '../hooks/useTelemetryEvents'
import { useInterfaceHistory } from '../hooks/useTrafficHistory'
import { DOWN_ALERT_COLOR, ERROR_ALERT_COLOR, formatPct, utilT } from '../lib/liveTelemetry'
import { collectSiteRoles } from '../lib/roleHighlight'
import type {
  SiteCorridorSummary,
  SiteDcLinkSummary,
  SiteInternalTrunk,
  SiteRackSummary,
  SiteTelemetrySummary,
} from '../lib/siteTelemetry'
import { availableMetrics, type SpecMetric } from '../lib/specsHeatmap'
import { sortWithLoadHysteresis, updateLoadEma } from '../lib/stableSort'
import { subnetColor } from '../lib/subnetColoring'
import { formatWatts } from '../lib/units'
import { useAppStore, type CableColorMode, type ColorMode } from '../store/useAppStore'
import { theme } from '../theme'
import { RoleLegend } from './RoleLegend'
import { SpecsHeatmapLegend } from './SpecsHeatmapLegend'
import { ThermalLegend } from './ThermalLegend'
import { TrafficHistoryChart } from './TrafficHistoryChart'
import { UtilLegend } from './UtilLegend'

type SiteTab = 'all' | 'dc' | 'internal' | 'racks'
type InternalFilter = 'all' | 'down' | 'hot' | 'errors' | 'cross-room' | 'lldp'
type RackSort = 'load' | 'name'

const drawerStyle: React.CSSProperties = {
  position: 'absolute',
  top: 12,
  right: 12,
  bottom: 12,
  width: 340,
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
  fontSize: 10.5,
  fontWeight: 600,
  padding: '7px 4px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
})

const secLabelStyle: React.CSSProperties = {
  fontSize: 9.5,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: 0.6,
  color: theme.text.muted,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  marginTop: 4,
}

function InternalTrunkHistoryBox({ trunk }: { trunk: SiteInternalTrunk }) {
  const [range, setRange] = useState<HistoryRange>('24h')
  const [includeErrors, setIncludeErrors] = useState(false)

  const history = useInterfaceHistory(
    {
      targets: trunk.historyTargets,
      range,
      includeErrors,
    },
    trunk.historyTargets.length > 0,
  )

  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 9.5, fontWeight: 700, color: theme.text.muted, textTransform: 'uppercase', marginBottom: 4 }}>
        Traffic History
      </div>
      <TrafficHistoryChart
        data={history.data}
        isLoading={history.isLoading}
        isFetching={history.isFetching}
        isError={history.isError}
        onRetry={() => void history.refetch()}
        range={range}
        onRangeChange={setRange}
        includeErrors={includeErrors}
        onToggleErrors={() => setIncludeErrors((v) => !v)}
        txLabel={`${trunk.rackA} → ${trunk.rackB}`}
        rxLabel={`${trunk.rackB} → ${trunk.rackA}`}
        capacityBps={null}
      />
    </div>
  )
}

/** True when a collector event belongs in the site operations journal. */
export function isRelevantSiteEvent(e: CollectorEventEntry): boolean {
  return (
    e.type === 'bfd' ||
    e.type === 'alarm' ||
    e.type === 'ntp' ||
    e.type === 'hardware' ||
    e.type === 'qos' ||
    e.type === 'pipeline' ||
    e.type === 'evpn' ||
    e.type === 'vxlan' ||
    (e.type === 'forwarding' && e.change !== 'appeared') ||
    e.field === 'lag_degraded' ||
    (e.field === 'oper_state' && e.change !== 'appeared') ||
    e.field === 'boot_time' ||
    e.field === 'software_version' ||
    e.field === 'last_config_change'
  )
}

export interface SiteLivePanelProps {
  racks: SiteRack[]
  summary: SiteTelemetrySummary
  open: boolean
  onToggleOpen: () => void
  telemetryAvailable: boolean
  historyAvailable?: boolean
  cableColorMode: CableColorMode
  onCableColorMode: (mode: CableColorMode) => void
  colorMode: ColorMode
  onColorMode: (mode: ColorMode) => void
  highlightedRoles: Set<string>
  onToggleRole: (name: string) => void
  onClearRoles: () => void
  specsMetric: SpecMetric | null
  onSpecsMetric: (metric: SpecMetric | null) => void
  subnets: string[]
  dcLinksVisible: boolean
  onToggleDcLinks: () => void
  internalLinksVisible: boolean
  onToggleInternalLinks: () => void
  bgpVisible: boolean
  onToggleBgp: () => void
  siteThermalActive?: boolean
  onToggleSiteThermal?: () => void
  powerTelemetryAvailable?: boolean
  sitePowerAvailable?: boolean
  sitePowerActive?: boolean
  onToggleSitePower?: () => void
  sitePowerTelemetry?: SitePowerTelemetry
  hoveredRackId?: string | null
  onHoverRack: (rackId: string | null) => void
  hoveredSiteLinkKey?: string | null
  onHoverSiteLink: (key: string | null) => void
  selectedSiteInternalKey: string | null
  onSelectInternalLink: (key: string | null) => void
  onSelectDcLink: (dcKey: string) => void
  onSelectBgpStub: (stubId: string) => void
  onSelectRack: (rackId: string) => void
  onJumpToSite: (siteName: string) => void
  deviceTelemetry?: SiteDevicesTelemetry
  initialTab?: SiteTab
  initialLayersOpen?: boolean
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}

export function SiteLivePanel({
  racks,
  summary,
  open,
  onToggleOpen,
  telemetryAvailable,
  historyAvailable = false,
  cableColorMode,
  onCableColorMode,
  colorMode,
  onColorMode,
  highlightedRoles,
  onToggleRole,
  onClearRoles,
  specsMetric,
  onSpecsMetric,
  subnets,
  dcLinksVisible,
  onToggleDcLinks,
  internalLinksVisible,
  onToggleInternalLinks,
  bgpVisible,
  onToggleBgp,
  siteThermalActive = false,
  onToggleSiteThermal,
  powerTelemetryAvailable = false,
  sitePowerAvailable,
  sitePowerActive = false,
  onToggleSitePower,
  sitePowerTelemetry,
  hoveredRackId: hoveredRackIdProp,
  onHoverRack,
  hoveredSiteLinkKey: hoveredSiteLinkKeyProp,
  onHoverSiteLink,
  selectedSiteInternalKey,
  onSelectInternalLink,
  onSelectDcLink,
  onSelectBgpStub,
  onSelectRack,
  onJumpToSite,
  deviceTelemetry,
  initialTab = 'all',
  initialLayersOpen = false,
  mobile = false,
}: SiteLivePanelProps) {
  const storeHoveredRackId = useAppStore((s) => s.hoveredRackId)
  const storeHoveredSiteLinkKey = useAppStore((s) => s.hoveredSiteLinkKey)
  const hoveredRackId = hoveredRackIdProp !== undefined ? hoveredRackIdProp : storeHoveredRackId
  const hoveredSiteLinkKey = hoveredSiteLinkKeyProp !== undefined ? hoveredSiteLinkKeyProp : storeHoveredSiteLinkKey
  const [tab, setTab] = useState<SiteTab>(initialTab)
  const [internalFilter, setInternalFilter] = useState<InternalFilter>('all')
  const [internalSearch, setInternalSearch] = useState('')
  const [rackSort, setRackSort] = useState<RackSort>('load')
  const [layersOpen, setLayersOpen] = useState(initialLayersOpen)
  const eventsPage = useTelemetryEvents(telemetryAvailable && open, 80, { paused: !open || tab !== 'all' })

  const siteEvents = useMemo<CollectorEventEntry[]>(() => {
    if (!eventsPage?.events.length) return []
    const siteDevs = new Set(racks.flatMap((r) => r.devices.map((d) => d.name)))
    const relevant = eventsPage.events.filter((e) => siteDevs.has(e.device) && isRelevantSiteEvent(e))
    return relevant.slice(-8).reverse()
  }, [eventsPage, racks])

  // Clicking a 3D internal trunk or corridor focuses the Internal tab automatically
  useEffect(() => {
    if (selectedSiteInternalKey) setTab('internal')
  }, [selectedSiteInternalKey])

  const { staleDeviceCount, staleCountByRack } = useMemo(() => {
    const byRack = new Map<string, number>()
    let total = 0
    if (!deviceTelemetry) return { staleDeviceCount: 0, staleCountByRack: byRack }
    for (const r of racks) {
      let n = 0
      for (const d of r.devices) {
        if (deviceTelemetry.devices[d.name]?.stale) n++
      }
      if (n > 0) {
        byRack.set(r.id, n)
        total += n
      }
    }
    return { staleDeviceCount: total, staleCountByRack: byRack }
  }, [racks, deviceTelemetry])

  const roles = useMemo(() => collectSiteRoles(racks), [racks])
  const metrics = useMemo(() => availableMetrics(racks), [racks])
  const cableModes: CableColorMode[] = telemetryAvailable ? ['live', 'medium', 'speed'] : ['medium', 'speed']
  const { totals } = summary
  const anyDown = totals.dcDownCount > 0 || totals.bgpDownCount > 0 || totals.internalDownCount > 0
  const anyCrit = totals.dcCritCount > 0 || totals.internalErrorCount > 0 || totals.bgpAlertCount > 0
  const anyWarn =
    !anyDown &&
    !anyCrit &&
    (totals.dcAlertCount > 0 || totals.internalDiscardCount > 0 || staleDeviceCount > 0)
  const anyAlert = anyDown || anyCrit || anyWarn
  const bgpOtherAlertCount = summary.bgpLinks.filter(
    (b) => !b.isDown && !b.stub.scrubActive && (b.errorRate > 0 || b.bfdDown || Boolean(b.critOpticLabel)),
  ).length

  const selectedCorridor: SiteCorridorSummary | undefined = selectedSiteInternalKey?.startsWith('cor:')
    ? summary.corridors.find((c) => c.key === selectedSiteInternalKey)
    : undefined
  const selectedTrunk: SiteInternalTrunk | undefined = selectedSiteInternalKey?.startsWith('int:')
    ? summary.internalTrunks.find((t) => t.key === selectedSiteInternalKey)
    : undefined

  const effectiveInternalFilter: InternalFilter =
    internalFilter === 'down' && totals.internalDownCount === 0 ? 'all' : internalFilter

  const listHoveredRef = useRef(false)
  const prevOrderRef = useRef<{
    siteName: string
    dcLinks: string[]
    corridors: string[]
    internalTrunks: string[]
    bgpLinks: string[]
    racksByRoom: Map<string, string[]>
    dcEma: Map<string, number>
    corridorEma: Map<string, number>
    internalEma: Map<string, number>
    bgpEma: Map<string, number>
    rackEma: Map<string, number>
  }>({
    siteName: '',
    dcLinks: [],
    corridors: [],
    internalTrunks: [],
    bgpLinks: [],
    racksByRoom: new Map(),
    dcEma: new Map(),
    corridorEma: new Map(),
    internalEma: new Map(),
    bgpEma: new Map(),
    rackEma: new Map(),
  })

  const dcSevRank = (s: SiteDcLinkSummary['severity']) => (s === 'crit' ? 2 : s === 'warn' ? 1 : 0)

  const hasLiveDc = useMemo(() => summary.dcLinks.some((d) => d.out !== null || d.in !== null), [summary.dcLinks])
  const hasLiveCorridors = useMemo(() => summary.corridors.some((c) => c.peakBps !== null), [summary.corridors])
  const hasLiveInternal = useMemo(() => summary.internalTrunks.some((t) => t.peakBps !== null), [summary.internalTrunks])
  const hasLiveBgp = useMemo(() => summary.bgpLinks.some((b) => b.rxBps !== null || b.txBps !== null), [summary.bgpLinks])
  const hasLiveRacks = useMemo(() => {
    for (const r of summary.byRack.values()) {
      if (r.rxBps !== null || r.txBps !== null) return true
    }
    return false
  }, [summary.byRack])

  const { stableDcLinks, nextDcEma } = useMemo(() => {
    const sameSite = prevOrderRef.current.siteName === summary.siteName
    const rawLoad = (d: SiteDcLinkSummary) => Math.max(d.out?.bps ?? -1, d.in?.bps ?? -1)
    const prevOrder = sameSite && hasLiveDc && prevOrderRef.current.dcLinks.length > 0 ? prevOrderRef.current.dcLinks : undefined
    const ema = hasLiveDc
      ? updateLoadEma(sameSite ? prevOrderRef.current.dcEma : new Map(), summary.dcLinks, (d) => d.key, rawLoad)
      : new Map<string, number>()
    const sorted = sortWithLoadHysteresis(summary.dcLinks, {
      idOf: (d) => d.key,
      severityOf: (d) => (d.isDown ? 10 : 0) + dcSevRank(d.severity),
      loadOf: (d) => (prevOrder ? (ema.get(d.key) ?? rawLoad(d)) : rawLoad(d)),
      tieBreak: (a, b) => b.count - a.count || naturalCompare(a.peerName, b.peerName),
      prevOrder,
      frozen: listHoveredRef.current,
    })
    return { stableDcLinks: sorted, nextDcEma: ema }
  }, [summary.dcLinks, summary.siteName, hasLiveDc])

  const { stableCorridors, nextCorridorEma } = useMemo(() => {
    const sameSite = prevOrderRef.current.siteName === summary.siteName
    const rawLoad = (c: SiteCorridorSummary) => c.peakBps ?? -1
    const prevOrder = sameSite && hasLiveCorridors && prevOrderRef.current.corridors.length > 0 ? prevOrderRef.current.corridors : undefined
    const ema = hasLiveCorridors
      ? updateLoadEma(sameSite ? prevOrderRef.current.corridorEma : new Map(), summary.corridors, (c) => c.key, rawLoad)
      : new Map<string, number>()
    const sorted = sortWithLoadHysteresis(summary.corridors, {
      idOf: (c) => c.key,
      severityOf: (c) => (c.downCount > 0 ? 3 : c.errorRate > 0 ? 2 : c.discardRate > 0 ? 1 : 0),
      loadOf: (c) => (prevOrder ? (ema.get(c.key) ?? rawLoad(c)) : rawLoad(c)),
      tieBreak: (a, b) => b.linkCount - a.linkCount || naturalCompare(a.key, b.key),
      prevOrder,
      frozen: listHoveredRef.current,
    })
    return { stableCorridors: sorted, nextCorridorEma: ema }
  }, [summary.corridors, summary.siteName, hasLiveCorridors])

  const { stableInternalTrunks, nextInternalEma } = useMemo(() => {
    const sameSite = prevOrderRef.current.siteName === summary.siteName
    const rawLoad = (t: SiteInternalTrunk) => t.peakBps ?? -1
    const prevOrder =
      sameSite && hasLiveInternal && prevOrderRef.current.internalTrunks.length > 0
        ? prevOrderRef.current.internalTrunks
        : undefined
    const ema = hasLiveInternal
      ? updateLoadEma(sameSite ? prevOrderRef.current.internalEma : new Map(), summary.internalTrunks, (t) => t.key, rawLoad)
      : new Map<string, number>()
    const sorted = sortWithLoadHysteresis(summary.internalTrunks, {
      idOf: (t) => t.key,
      severityOf: (t) => (t.downCount > 0 ? 3 : t.errorRate > 0 ? 2 : t.discardRate > 0 ? 1 : 0),
      loadOf: (t) => (prevOrder ? (ema.get(t.key) ?? rawLoad(t)) : rawLoad(t)),
      tieBreak: (a, b) => b.count - a.count || naturalCompare(a.key, b.key),
      prevOrder,
      frozen: listHoveredRef.current,
    })
    return { stableInternalTrunks: sorted, nextInternalEma: ema }
  }, [summary.internalTrunks, summary.siteName, hasLiveInternal])

  const { stableBgpLinks, nextBgpEma } = useMemo(() => {
    const sameSite = prevOrderRef.current.siteName === summary.siteName
    const rawLoad = (b: (typeof summary.bgpLinks)[number]) => Math.max(b.rxBps ?? -1, b.txBps ?? -1)
    const prevOrder = sameSite && hasLiveBgp && prevOrderRef.current.bgpLinks.length > 0 ? prevOrderRef.current.bgpLinks : undefined
    const ema = hasLiveBgp
      ? updateLoadEma(sameSite ? prevOrderRef.current.bgpEma : new Map(), summary.bgpLinks, (b) => b.key, rawLoad)
      : new Map<string, number>()
    const sorted = sortWithLoadHysteresis(summary.bgpLinks, {
      idOf: (b) => b.key,
      severityOf: (b) =>
        (b.isDown ? 4 : 0) +
        (b.stub.scrubActive ? 2 : 0) +
        (b.errorRate > 0 || b.bfdDown || Boolean(b.critOpticLabel) ? 1 : 0),
      loadOf: (b) => (prevOrder ? (ema.get(b.key) ?? rawLoad(b)) : rawLoad(b)),
      tieBreak: (a, b) => naturalCompare(a.key, b.key),
      prevOrder,
      frozen: listHoveredRef.current,
    })
    return { stableBgpLinks: sorted, nextBgpEma: ema }
  }, [summary.bgpLinks, summary.siteName, hasLiveBgp])

  // All hooks MUST run unconditionally before the collapsed early return (React Rules of Hooks)
  const filteredInternalTrunks = useMemo(() => {
    const q = internalSearch.trim().toLowerCase()
    const corridorKeys = selectedCorridor ? new Set(selectedCorridor.trunkKeys) : null
    return stableInternalTrunks.filter((t) => {
      if (corridorKeys && !corridorKeys.has(t.key)) return false
      if (effectiveInternalFilter === 'down' && t.downCount <= 0) return false
      if (effectiveInternalFilter === 'hot' && (t.stale || (t.pct ?? 0) < 10)) return false
      if (effectiveInternalFilter === 'errors' && t.errorRate <= 0) return false
      if (effectiveInternalFilter === 'cross-room' && !t.isCrossRoom) return false
      if (effectiveInternalFilter === 'lldp' && !t.hasLldp) return false
      if (q) {
        const hay = `${t.rackA} ${t.rackB} ${t.locationA} ${t.locationB}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [stableInternalTrunks, selectedCorridor, effectiveInternalFilter, internalSearch])

  const { racksByRoom, nextRackEma } = useMemo(() => {
    const sameSite = prevOrderRef.current.siteName === summary.siteName
    const allRacks = [...summary.byRack.values()]
    const rawLoad = (r: SiteRackSummary) => Math.max(r.rxBps ?? -1, r.txBps ?? -1)
    const ema = hasLiveRacks
      ? updateLoadEma(sameSite ? prevOrderRef.current.rackEma : new Map(), allRacks, (r) => r.rackId, rawLoad)
      : new Map<string, number>()
    const groups = new Map<string, SiteRackSummary[]>()
    for (const r of allRacks) {
      const list = groups.get(r.location)
      if (list) list.push(r)
      else groups.set(r.location, [r])
    }
    const entries = [...groups.entries()].sort((a, b) => naturalCompare(a[0], b[0]))
    const prevRooms = sameSite && hasLiveRacks ? prevOrderRef.current.racksByRoom : undefined
    const mapped = entries.map(([room, list]) => {
      if (rackSort === 'load') {
        const prevRoomOrder = prevRooms?.get(room)
        const sorted = sortWithLoadHysteresis(list, {
          idOf: (r) => r.rackId,
          severityOf: (r) =>
            (r.downCount > 0 ? 4 : 0) +
            (r.errorRate > 0 ? 2 : 0) +
            ((staleCountByRack.get(r.rackId) ?? 0) > 0 ? 1 : 0),
          loadOf: (r) => (prevRoomOrder && prevRoomOrder.length > 0 ? (ema.get(r.rackId) ?? rawLoad(r)) : rawLoad(r)),
          tieBreak: (a, b) => naturalCompare(a.rackName, b.rackName),
          prevOrder: prevRoomOrder,
          frozen: listHoveredRef.current,
        })
        return [room, sorted] as [string, SiteRackSummary[]]
      }
      return [room, [...list].sort((a, b) => naturalCompare(a.rackName, b.rackName))] as [
        string,
        SiteRackSummary[],
      ]
    })
    return { racksByRoom: mapped, nextRackEma: ema }
  }, [summary.byRack, summary.siteName, rackSort, staleCountByRack, hasLiveRacks])

  useEffect(() => {
    const sameSite = prevOrderRef.current.siteName === summary.siteName
    const nextRooms = new Map<string, string[]>()
    if (rackSort === 'load' && hasLiveRacks) {
      for (const [room, list] of racksByRoom) {
        nextRooms.set(room, list.map((r) => r.rackId))
      }
    }
    prevOrderRef.current = {
      siteName: summary.siteName,
      dcLinks: hasLiveDc ? stableDcLinks.map((d) => d.key) : sameSite ? prevOrderRef.current.dcLinks : [],
      corridors: hasLiveCorridors ? stableCorridors.map((c) => c.key) : sameSite ? prevOrderRef.current.corridors : [],
      internalTrunks: hasLiveInternal ? stableInternalTrunks.map((t) => t.key) : sameSite ? prevOrderRef.current.internalTrunks : [],
      bgpLinks: hasLiveBgp ? stableBgpLinks.map((b) => b.key) : sameSite ? prevOrderRef.current.bgpLinks : [],
      racksByRoom: hasLiveRacks ? nextRooms : sameSite ? prevOrderRef.current.racksByRoom : new Map(),
      dcEma: hasLiveDc ? nextDcEma : sameSite ? prevOrderRef.current.dcEma : new Map(),
      corridorEma: hasLiveCorridors ? nextCorridorEma : sameSite ? prevOrderRef.current.corridorEma : new Map(),
      internalEma: hasLiveInternal ? nextInternalEma : sameSite ? prevOrderRef.current.internalEma : new Map(),
      bgpEma: hasLiveBgp ? nextBgpEma : sameSite ? prevOrderRef.current.bgpEma : new Map(),
      rackEma: hasLiveRacks ? nextRackEma : sameSite ? prevOrderRef.current.rackEma : new Map(),
    }
  }, [
    summary.siteName,
    hasLiveDc,
    hasLiveCorridors,
    hasLiveInternal,
    hasLiveBgp,
    hasLiveRacks,
    stableDcLinks,
    stableCorridors,
    stableInternalTrunks,
    stableBgpLinks,
    racksByRoom,
    rackSort,
    nextDcEma,
    nextCorridorEma,
    nextInternalEma,
    nextBgpEma,
    nextRackEma,
  ])

  // Collapsed slim dual live-rate pill (desktop only)
  if (!mobile && !open) {
    const dcSummary =
      telemetryAvailable && (totals.dcOutBps !== null || totals.dcInBps !== null)
        ? `DC ↑${compactBps(totals.dcOutBps ?? 0)} ↓${compactBps(totals.dcInBps ?? 0)}`
        : totals.dcCount > 0
          ? `DC ${totals.dcCount}`
          : null
    const intSummary =
      telemetryAvailable && totals.internalBps !== null
        ? `Int ${compactBps(totals.internalBps)}`
        : totals.internalTrunkCount > 0
          ? `Int ${totals.internalTrunkCount}`
          : null

    return (
      <button type="button" onClick={onToggleOpen} style={collapsedBtnStyle} title="Expand site live DC & internal links panel">
        {telemetryAvailable && (totals.hasLive || anyAlert) && (
          <span
            className={anyDown ? 'link-down-blink-pill' : anyCrit ? 'link-error-pulse-cell' : undefined}
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: anyDown
                ? DOWN_ALERT_COLOR
                : anyCrit
                  ? ERROR_ALERT_COLOR
                  : anyWarn
                    ? '#d97706'
                    : totals.stale
                      ? theme.heatmap.noData
                      : theme.cable.up,
              display: 'inline-block',
            }}
          />
        )}
        <strong>{summary.siteName}</strong>
        {dcSummary && <span style={{ color: '#0369a1' }}>{dcSummary}</span>}
        {intSummary && <span style={{ color: theme.text.secondary }}>{intSummary}</span>}
        <span style={{ color: theme.text.muted }}>◂</span>
      </button>
    )
  }

  const colorOptions: { mode: ColorMode; label: string }[] = [{ mode: 'none', label: 'None' }]
  if (roles.length > 0) colorOptions.push({ mode: 'role', label: 'Role' })
  if (metrics.length > 0) colorOptions.push({ mode: 'specs', label: 'Specs' })
  colorOptions.push({ mode: 'capacity', label: 'Capacity' })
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

  const renderDcCard = (dc: SiteDcLinkSummary) => {
    const hovered = hoveredSiteLinkKey === dc.key
    const isDown = dc.isDown
    const errorAlert = !isDown && (dc.errorRate > 0 || dc.bfdDown || Boolean(dc.critOpticLabel))
    const warn = !isDown && !errorAlert && dc.severity === 'warn'
    const errParts = [
      dc.errorRate > 0 ? formatErrorRateCompact(dc.errorRate) : null,
      dc.bfdDown ? 'BFD DOWN' : null,
      dc.critOpticLabel,
    ].filter((p): p is string => Boolean(p))
    const errorBadgeText = errParts.length > 0 ? `⚠ ${errParts.join(' · ')}` : '⚠ ALERT'
    return (
      <div key={dc.key} style={{ display: 'flex', alignItems: 'stretch', gap: 4 }}>
        <button
          type="button"
          onMouseEnter={() => onHoverSiteLink(dc.key)}
          onMouseLeave={() => onHoverSiteLink(null)}
          onClick={() => onSelectDcLink(dc.key)}
          style={{
            flex: 1,
            minWidth: 0,
            textAlign: 'left',
            font: 'inherit',
            background: isDown ? theme.alert.downBg : errorAlert ? theme.alert.errorBg : hovered ? '#f1f5f9' : '#ffffff',
            border: `1px solid ${isDown ? DOWN_ALERT_COLOR : errorAlert ? ERROR_ALERT_COLOR : hovered ? theme.cable.highlight : theme.hud.border}`,
            borderLeft: `3px solid ${dc.color}`,
            borderRadius: 6,
            padding: '5px 8px',
            cursor: 'pointer',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 10.5 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {`→ ${dc.peerName}`}
              <span style={{ fontWeight: 500, color: theme.text.muted, marginLeft: 5, fontSize: 9.5 }}>
                {`${dc.count}×${dc.bucket}`}
              </span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
              {isDown ? (
                <span
                  className="link-down-blink-pill"
                  style={{
                    color: '#ffffff',
                    background: DOWN_ALERT_COLOR,
                    padding: '0 4px',
                    borderRadius: 3,
                    fontSize: 9,
                  }}
                >
                  {dc.downBadgeLabel ?? '⚠ DOWN'}
                </span>
              ) : errorAlert ? (
                <span
                  className="link-error-pulse-pill"
                  style={{
                    color: theme.alert.errorDark,
                    background: '#ffedd5',
                    border: `1px solid ${ERROR_ALERT_COLOR}`,
                    padding: '0 4px',
                    borderRadius: 3,
                    fontSize: 9,
                  }}
                >
                  {errorBadgeText}
                </span>
              ) : (
                warn && (
                  <span style={{ color: '#b45309', fontSize: 9.5 }}>
                    ⚠ WARN
                  </span>
                )
              )}
              {telemetryAvailable && dc.peakPct !== null && !dc.stale && (
                <span style={{ color: dc.color }}>{`${formatPct(dc.peakPct)}%`}</span>
              )}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {dc.borderRackNames.length > 0
                ? `via ${dc.borderRackNames.join(', ')}`
                : dc.commitRateKbps
                  ? formatCommitRate(dc.commitRateKbps)
                  : 'unmapped rack'}
            </span>
            {telemetryAvailable && (dc.out?.bps != null || dc.in?.bps != null || dc.stale) && (
              <span style={{ color: theme.text.secondary, whiteSpace: 'nowrap' }}>
                {dc.stale ? 'stale' : `↑${compactBps(dc.out?.bps ?? 0)} ↓${compactBps(dc.in?.bps ?? 0)}`}
              </span>
            )}
          </div>
        </button>
        <button
          type="button"
          title={`Jump to ${dc.peerName} site view`}
          aria-label={`Jump to ${dc.peerName}`}
          onClick={() => onJumpToSite(dc.peerName)}
          style={{
            flexShrink: 0,
            background: '#ffffff',
            border: `1px solid ${theme.hud.border}`,
            borderRadius: 6,
            padding: '0 7px',
            cursor: 'pointer',
            color: theme.text.secondary,
            fontFamily: 'inherit',
            fontSize: 11,
          }}
        >
          ↗
        </button>
      </div>
    )
  }

  const renderCorridorCard = (cor: SiteCorridorSummary) => {
    const hovered = hoveredSiteLinkKey === cor.key
    const selected = selectedSiteInternalKey === cor.key
    const isDown = cor.downCount > 0
    const errAlert = !isDown && cor.errorRate > 0
    const discWarn = !isDown && !errAlert && cor.discardRate > 0
    return (
      <button
        key={cor.key}
        type="button"
        onMouseEnter={() => onHoverSiteLink(cor.key)}
        onMouseLeave={() => onHoverSiteLink(null)}
        onClick={() => onSelectInternalLink(selected ? null : cor.key)}
        style={{
          textAlign: 'left',
          font: 'inherit',
          background: selected
            ? '#fef3c7'
            : isDown
              ? theme.alert.downBg
              : errAlert
                ? theme.alert.errorBg
                : discWarn
                  ? theme.alert.warnBg
                  : hovered
                    ? '#f1f5f9'
                    : '#ffffff',
          border: `1px solid ${
            isDown
              ? DOWN_ALERT_COLOR
              : errAlert
                ? ERROR_ALERT_COLOR
                : discWarn
                  ? theme.alert.warn
                  : selected || hovered
                    ? theme.cable.highlight
                    : theme.hud.border
          }`,
          borderLeft: `3px solid ${cor.color}`,
          borderRadius: 6,
          padding: '5px 8px',
          cursor: 'pointer',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 10.5 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {`${cor.locA} ⇄ ${cor.locB}`}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
            {isDown && (
              <span
                className="link-down-blink-pill"
                style={{
                  color: '#ffffff',
                  background: DOWN_ALERT_COLOR,
                  padding: '0 4px',
                  borderRadius: 3,
                  fontSize: 9,
                }}
              >
                {`⚠ ${cor.downCount}/${cor.linkCount} DOWN`}
              </span>
            )}
            {telemetryAvailable && cor.pct !== null && !cor.stale && (
              <span style={{ color: cor.color }}>{`${formatPct(cor.pct)}%`}</span>
            )}
          </span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
          <span>
            {`${cor.linkCount}${cor.speedBucket ? `×${cor.speedBucket}` : ''} · ${cor.trunkKeys.length} trunks`}
          </span>
          {telemetryAvailable && (cor.abBps !== null || cor.baBps !== null || cor.stale || isDown || errAlert || discWarn) && (
            <span
              style={{
                color: isDown
                  ? theme.alert.downDark
                  : errAlert
                    ? theme.alert.errorDark
                    : discWarn
                      ? theme.alert.warnDark
                      : theme.text.secondary,
                fontWeight: isDown || errAlert || discWarn ? 700 : undefined,
                whiteSpace: 'nowrap',
              }}
            >
              {errAlert
                ? `⚠ ${formatErrorRateCompact(cor.errorRate)}`
                : discWarn
                  ? `⚠ ${formatDiscardRateCompact(cor.discardRate)}`
                  : cor.stale
                    ? 'stale'
                    : `→${compactBps(cor.abBps ?? 0)} ←${compactBps(cor.baBps ?? 0)}`}
            </span>
          )}
        </div>
      </button>
    )
  }

  const renderTrunkCard = (trk: SiteInternalTrunk) => {
    const hovered = hoveredSiteLinkKey === trk.key
    const selected = selectedSiteInternalKey === trk.key
    const isDown = trk.downCount > 0
    const errAlert = !isDown && trk.errorRate > 0
    const discWarn = !isDown && !errAlert && trk.discardRate > 0
    return (
      <button
        key={trk.key}
        type="button"
        onMouseEnter={() => onHoverSiteLink(trk.key)}
        onMouseLeave={() => onHoverSiteLink(null)}
        onClick={() => onSelectInternalLink(selected ? null : trk.key)}
        style={{
          textAlign: 'left',
          font: 'inherit',
          background: selected
            ? '#fef3c7'
            : isDown
              ? theme.alert.downBg
              : errAlert
                ? theme.alert.errorBg
                : discWarn
                  ? theme.alert.warnBg
                  : hovered
                    ? '#f1f5f9'
                    : '#ffffff',
          border: `1px solid ${
            isDown
              ? DOWN_ALERT_COLOR
              : errAlert
                ? ERROR_ALERT_COLOR
                : discWarn
                  ? theme.alert.warn
                  : selected || hovered
                    ? theme.cable.highlight
                    : theme.hud.border
          }`,
          borderLeft: `3px solid ${trk.color}`,
          borderRadius: 5,
          padding: '5px 7px',
          cursor: 'pointer',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 10.5 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {`${trk.rackA} ⇄ ${trk.rackB}`}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
            {isDown && (
              <span
                className="link-down-blink-pill"
                style={{
                  color: '#ffffff',
                  background: DOWN_ALERT_COLOR,
                  padding: '0 4px',
                  borderRadius: 3,
                  fontSize: 9,
                }}
              >
                {trk.count > 1 ? `⚠ ${trk.downCount}/${trk.count} DOWN` : '⚠ DOWN'}
              </span>
            )}
            {telemetryAvailable && trk.pct !== null && !trk.stale && (
              <span style={{ color: trk.color }}>{`${formatPct(trk.pct)}%`}</span>
            )}
          </span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
          <span>
            {`${trk.count}${trk.speedBucket ? `×${trk.speedBucket}` : ''} ${trk.medium}${trk.hasLldp ? ' · LLDP' : ''}`}
          </span>
          {telemetryAvailable && (trk.abBps !== null || trk.baBps !== null || trk.stale || isDown || errAlert || discWarn) && (
            <span
              style={{
                color: isDown
                  ? theme.alert.downDark
                  : errAlert
                    ? theme.alert.errorDark
                    : discWarn
                      ? theme.alert.warnDark
                      : theme.text.secondary,
                fontWeight: isDown || errAlert || discWarn ? 700 : undefined,
                whiteSpace: 'nowrap',
              }}
            >
              {errAlert
                ? `⚠ ${formatErrorRateCompact(trk.errorRate)}`
                : discWarn
                  ? `⚠ ${formatDiscardRateCompact(trk.discardRate)}`
                  : trk.stale
                    ? 'stale'
                    : `→${compactBps(trk.abBps ?? 0)} ←${compactBps(trk.baBps ?? 0)}`}
            </span>
          )}
        </div>
      </button>
    )
  }

  return (
    <aside
      aria-label="Site live operations panel"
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
      {/* Header + dual live KPI banner + controls */}
      <div style={{ padding: '10px 11px 8px', borderBottom: `1px solid ${theme.hud.border}`, display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {summary.siteName}
            </div>
            <div style={{ fontSize: 10, color: theme.text.muted }}>
              {`${totals.rackCount} racks · ${totals.activeDeviceCount}/${totals.deviceCount} dev · ${totals.usedU}/${totals.totalU}U`}
              {totals.totalPowerW > 0 ? ` · ${formatWatts(totals.totalPowerW)}` : ''}
            </div>
          </div>
          {!mobile && (
            <button
              type="button"
              onClick={onToggleOpen}
              title="Collapse panel for full-screen 3D hall"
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

        {/* Dual Zero-Click Live Bandwidth Banner (strictly hidden when telemetryAvailable is false) */}
        {telemetryAvailable && (
          <div style={{ background: '#f8fafc', border: `1px solid ${theme.hud.border}`, borderRadius: 6, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {/* DC / WAN KPI row */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10.5 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700, color: '#0369a1' }}>
                <span
                  className={
                    totals.dcDownCount > 0
                      ? 'link-down-blink-pill'
                      : totals.dcCritCount > 0
                        ? 'link-error-pulse-cell'
                        : undefined
                  }
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background:
                      totals.dcDownCount > 0
                        ? DOWN_ALERT_COLOR
                        : totals.dcCritCount > 0
                          ? ERROR_ALERT_COLOR
                          : totals.dcAlertCount > 0
                            ? '#d97706'
                            : totals.dcOutBps !== null || totals.dcInBps !== null
                              ? theme.cable.up
                              : theme.text.muted,
                  }}
                />
                {totals.dcCount === 0
                  ? 'DC: no circuits'
                  : totals.dcOutBps !== null || totals.dcInBps !== null
                    ? `DC ↑${formatBps(totals.dcOutBps ?? 0)} ↓${formatBps(totals.dcInBps ?? 0)}`
                    : `DC: ${totals.dcCount} peer${totals.dcCount === 1 ? '' : 's'}`}
              </span>
              <span
                style={{
                  color:
                    totals.dcDownCount > 0
                      ? DOWN_ALERT_COLOR
                      : totals.dcCritCount > 0
                        ? theme.alert.errorDark
                        : totals.dcAlertCount > 0
                          ? '#b45309'
                          : theme.text.secondary,
                  fontWeight: 600,
                }}
              >
                {totals.dcDownCount > 0
                  ? `⚠ ${totals.dcDownCount} down`
                  : totals.dcAlertCount > 0
                    ? `⚠ ${totals.dcAlertCount} alert${totals.dcAlertCount === 1 ? '' : 's'}`
                    : totals.dcPeakPct !== null
                      ? `peak ${formatPct(totals.dcPeakPct)}%`
                      : ''}
              </span>
            </div>

            {/* Internal Fabric KPI row */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10.5 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700, color: theme.text.primary }}>
                <span
                  className={
                    totals.internalDownCount > 0
                      ? 'link-down-blink-pill'
                      : totals.internalErrorCount > 0
                        ? 'link-error-pulse-cell'
                        : undefined
                  }
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background:
                      totals.internalDownCount > 0
                        ? DOWN_ALERT_COLOR
                        : totals.internalErrorCount > 0
                          ? ERROR_ALERT_COLOR
                          : totals.internalDiscardCount > 0
                            ? theme.alert.warn
                            : totals.internalBps !== null
                              ? theme.cable.up
                              : theme.text.muted,
                  }}
                />
                {totals.internalBps !== null
                  ? `Internal ${formatBps(totals.internalBps)}`
                  : totals.hasLive
                    ? `Internal (${totals.internalTrunkCount} trunks)`
                    : 'waiting for telemetry…'}
              </span>
              <span
                style={{
                  color:
                    totals.internalDownCount > 0
                      ? DOWN_ALERT_COLOR
                      : totals.internalErrorCount > 0
                        ? theme.alert.errorDark
                        : totals.internalDiscardCount > 0
                          ? theme.alert.warnDark
                          : theme.text.secondary,
                  fontWeight: 600,
                }}
              >
                {totals.internalDownCount > 0
                  ? `⚠ ${totals.internalDownCount} down`
                  : totals.internalErrorCount > 0
                    ? `⚠ ${totals.internalErrorCount} err`
                    : totals.internalDiscardCount > 0
                      ? `⚠ ${totals.internalDiscardCount} disc`
                      : totals.internalPeakPct !== null
                        ? `peak ${formatPct(totals.internalPeakPct)}%`
                        : ''}
              </span>
            </div>

            {staleDeviceCount > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, color: theme.alert.warnDark }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: theme.alert.warn }} />
                  {`⚠ ${staleDeviceCount} device${staleDeviceCount === 1 ? '' : 's'} stale`}
                </span>
                <span style={{ color: theme.text.muted, fontSize: 9.5 }}>gNMI unreachable</span>
              </div>
            )}

            {cableColorMode === 'live' && (
              <div style={{ marginTop: 2 }}>
                <UtilLegend />
              </div>
            )}
          </div>
        )}

        {sitePowerTelemetry && sitePowerTelemetry.totalPowerW > 0 && (
          <div
            style={{
              background: '#fff7ed',
              border: '1px solid #fed7aa',
              borderRadius: 6,
              padding: '5px 8px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 6,
              fontSize: 10.5,
            }}
          >
            <span style={{ fontWeight: 700, color: '#c2410c' }}>
              {`⚡ ${formatKwCompact(sitePowerTelemetry.totalPowerW)}`}
            </span>
            <span style={{ color: theme.text.secondary, fontSize: 9.5 }}>
              {sitePowerTelemetry.legAW + sitePowerTelemetry.legBW > 0
                ? (() => {
                    const aPct = Math.round(
                      (sitePowerTelemetry.legAW / (sitePowerTelemetry.legAW + sitePowerTelemetry.legBW)) * 100,
                    )
                    return `A ${aPct}% / B ${100 - aPct}% · ${sitePowerTelemetry.pduCount} PDUs`
                  })()
                : `${sitePowerTelemetry.measuredDeviceCount} devices live`}
            </span>
          </div>
        )}

        {/* Quick Cable Mode + Overlay toggles */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 3 }}>
            {cableModes.map((m) => (
              <button key={m} type="button" onClick={() => onCableColorMode(m)} style={chipStyle(cableColorMode === m)}>
                {m}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 3 }}>
            <button type="button" onClick={onToggleDcLinks} style={chipStyle(dcLinksVisible)} title="Toggle 3D inter-DC gateways">
              DC
            </button>
            <button type="button" onClick={onToggleInternalLinks} style={chipStyle(internalLinksVisible)} title="Toggle 3D internal trays">
              Int
            </button>
            {summary.bgpLinks.length > 0 && (
              <button type="button" onClick={onToggleBgp} style={chipStyle(bgpVisible)} title="Toggle 3D external BGP gateways">
                BGP
              </button>
            )}
            {telemetryAvailable && onToggleSiteThermal && (
              <button
                type="button"
                onClick={onToggleSiteThermal}
                style={{
                  ...chipStyle(siteThermalActive),
                  ...(siteThermalActive ? { background: theme.alert.error, borderColor: theme.alert.error } : {}),
                }}
                title="Toggle 3D thermal plume heatmap"
              >
                Thermal
              </button>
            )}
            {(sitePowerAvailable ?? powerTelemetryAvailable) && onToggleSitePower && (
              <button
                type="button"
                onClick={onToggleSitePower}
                style={{
                  ...chipStyle(sitePowerActive),
                  ...(sitePowerActive ? { background: '#ea580c', borderColor: '#ea580c' } : {}),
                }}
                title="Toggle 3D datacenter power view (live load & A/B feeds)"
              >
                Power
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Color Racks By (absorbs LayersPanel cleanly) */}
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
          <span>{`Color racks by: ${colorMode}`}</span>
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
                <RoleLegend racks={racks} highlighted={highlightedRoles} onToggle={onToggleRole} onClear={onClearRoles} embedded />
              </div>
            )}
            {colorMode === 'specs' && (
              <div style={{ marginTop: 6 }}>
                <SpecsHeatmapLegend racks={racks} metric={specsMetric} onSelect={onSpecsMetric} embedded />
              </div>
            )}
            {colorMode === 'livePower' && !powerTelemetryAvailable && (
              <ThermalLegend mode="livePower" />
            )}
            {colorMode === 'capacity' && (
              <div style={{ marginTop: 6 }}>
                <div
                  style={{
                    height: 8,
                    borderRadius: 3,
                    background: `linear-gradient(to right, ${theme.heatmap.low}, ${theme.heatmap.mid}, ${theme.heatmap.high})`,
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', color: theme.text.muted, fontSize: 10, marginTop: 2 }}>
                  <span>empty</span>
                  <span>racks tinted by U-fill</span>
                  <span>full</span>
                </div>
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

      {/* 4 Tabs: All (0-click dual overview), DC, Internal, Racks */}
      <div style={{ display: 'flex', borderBottom: `1px solid ${theme.hud.border}` }}>
        <button type="button" onClick={() => setTab('all')} style={tabStyle(tab === 'all')}>
          All
        </button>
        <button type="button" onClick={() => setTab('dc')} style={tabStyle(tab === 'dc')}>
          {`DC (${summary.dcLinks.length})`}
        </button>
        <button type="button" onClick={() => setTab('internal')} style={tabStyle(tab === 'internal')}>
          {`Internal (${summary.internalTrunks.length})`}
        </button>
        <button type="button" onClick={() => setTab('racks')} style={tabStyle(tab === 'racks')}>
          {`Racks (${racks.length})`}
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
        {tab === 'all' && (
          <>
            <div style={secLabelStyle}>
              <span>{`DC & WAN Links (${stableDcLinks.length})`}</span>
              {stableDcLinks.length > 5 && (
                <button
                  type="button"
                  onClick={() => setTab('dc')}
                  style={{ background: 'none', border: 0, color: theme.hud.accent, cursor: 'pointer', font: 'inherit', fontSize: 9.5 }}
                >
                  View all →
                </button>
              )}
            </div>
            {stableDcLinks.length === 0 ? (
              <div style={{ color: theme.text.muted, fontSize: 10.5, padding: '2px 2px 4px' }}>
                No inter-DC circuits documented for {summary.siteName}
              </div>
            ) : (
              stableDcLinks.slice(0, 5).map(renderDcCard)
            )}

            {summary.bgpLinks.length > 0 && (
              <div
                style={{
                  background:
                    totals.bgpDownCount > 0
                      ? theme.alert.downBg
                      : totals.bgpAlertCount > 0
                        ? theme.alert.errorBg
                        : '#f8fafc',
                  border: `1px solid ${
                    totals.bgpDownCount > 0
                      ? DOWN_ALERT_COLOR
                      : totals.bgpAlertCount > 0
                        ? ERROR_ALERT_COLOR
                        : theme.hud.border
                  }`,
                  borderRadius: 6,
                  padding: '5px 8px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 10,
                }}
              >
                <span>
                  {`External BGP: ${summary.bgpLinks.length} peer${summary.bgpLinks.length === 1 ? '' : 's'}`}
                  {totals.bgpDownCount > 0 ? ` · ⚠ ${totals.bgpDownCount} DOWN` : ''}
                  {totals.bgpScrubActiveCount > 0 ? ` · ⚠ ${totals.bgpScrubActiveCount} SCRUB` : ''}
                  {bgpOtherAlertCount > 0 ? ` · ⚠ ${bgpOtherAlertCount} err` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setTab('dc')}
                  style={{ background: 'none', border: 0, color: theme.hud.accent, cursor: 'pointer', font: 'inherit', fontWeight: 600 }}
                >
                  Inspect →
                </button>
              </div>
            )}

            {stableCorridors.length > 0 && (
              <>
                <div style={secLabelStyle}>
                  <span>{`Room Corridors (${stableCorridors.length})`}</span>
                  <span>click to expand</span>
                </div>
                {stableCorridors.slice(0, 4).map(renderCorridorCard)}
              </>
            )}

            <div style={secLabelStyle}>
              <span>{`Internal Trunks (${stableInternalTrunks.length})`}</span>
              {stableInternalTrunks.length > 6 && (
                <button
                  type="button"
                  onClick={() => setTab('internal')}
                  style={{ background: 'none', border: 0, color: theme.hud.accent, cursor: 'pointer', font: 'inherit', fontSize: 9.5 }}
                >
                  View all →
                </button>
              )}
            </div>
            {stableInternalTrunks.length === 0 ? (
              <div style={{ color: theme.text.muted, fontSize: 10.5, padding: '2px 2px 4px' }}>
                No inter-rack internal cables found
              </div>
            ) : (
              stableInternalTrunks.slice(0, 6).map(renderTrunkCard)
            )}

            {telemetryAvailable && siteEvents.length > 0 && (
              <>
                <div style={secLabelStyle}>
                  <span>{`Recent Events (${siteEvents.length})`}</span>
                  <span>gNMI journal</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {siteEvents.map((ev) => {
                    const isAlarm = ev.type === 'alarm' && ev.change !== 'disappeared'
                    const isCrit =
                      (ev.type === 'bfd' && (ev.to === 'DOWN' || ev.change === 'disappeared')) ||
                      ev.to === 'DOWN' ||
                      (ev.type === 'hardware' &&
                        (Number(ev.to) > 0 || (ev.field === 'equipment_mismatch' && ev.to === 'true'))) ||
                      (isAlarm && (ev.to === 'CRITICAL' || ev.to === 'MAJOR')) ||
                      (ev.type === 'qos' && ev.field === 'pfc_watchdog_detected' && Number(ev.to) > 0) ||
                      (ev.type === 'pipeline' &&
                        ((Boolean(ev.field?.includes('error')) && Number(ev.to) > 0) ||
                          (Boolean(ev.field?.includes('util')) && Number(ev.to) >= 95))) ||
                      (ev.type === 'forwarding' && ev.field === 'aft_state_synced' && ev.to === 'false')
                    const isWarn =
                      !isCrit &&
                      (ev.field === 'failure_transitions' ||
                        ev.field === 'lag_degraded' ||
                        ev.field === 'boot_time' ||
                        (isAlarm && (ev.to === 'MINOR' || ev.to === 'WARNING')) ||
                        (ev.type === 'ntp' && ev.field === 'synchronized' && ev.to === 'false') ||
                        (ev.type === 'hardware' && ev.field === 'switchover_ready' && ev.to === 'false') ||
                        (ev.type === 'pipeline' && Boolean(ev.field?.includes('util')) && Number(ev.to) >= 85) ||
                        (ev.type === 'forwarding' && ev.field === 'fib_anomalies' && Number(ev.to) > 0) ||
                        ev.field === 'vtep_disappeared')
                    const ts = formatBgpTimestamp(ev.timestamp)
                    const detail =
                      ev.field && ev.from && ev.to
                        ? `${ev.field}: ${ev.from} → ${ev.to}`
                        : ev.field && ev.to
                          ? `${ev.field}: ${ev.to}`
                          : ev.field
                            ? `${ev.field}: ${ev.change}`
                            : ev.to
                              ? `${ev.change}: ${ev.to}`
                              : ev.change
                    return (
                      <div
                        key={ev.seq}
                        style={{
                          background: isCrit ? '#fef2f2' : isWarn ? '#fffbeb' : '#f8fafc',
                          border: `1px solid ${isCrit ? '#fecaca' : isWarn ? '#fde68a' : theme.hud.border}`,
                          borderRadius: 5,
                          padding: '4px 7px',
                          fontSize: 10,
                          lineHeight: 1.35,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                          <span style={{ fontWeight: 700, color: isCrit ? '#b91c1c' : isWarn ? '#92400e' : theme.text.primary }}>
                            {ev.type.toUpperCase()} · {ev.device}
                            {ev.interface ? ` ${ev.interface}` : ''}
                          </span>
                          {ts && <span style={{ color: theme.text.muted, whiteSpace: 'nowrap' }}>{ts.relative}</span>}
                        </div>
                        <div style={{ color: theme.text.secondary }}>{detail}</div>
                      </div>
                    )
                  })}
                </div>
              </>
            )}
          </>
        )}

        {tab === 'dc' && (
          <>
            <div style={secLabelStyle}>
              <span>{`Inter-DC Circuits (${stableDcLinks.length})`}</span>
              <span>click for optics &amp; history</span>
            </div>
            {stableDcLinks.length === 0 ? (
              <div style={{ color: theme.text.muted, fontSize: 10.5 }}>No active inter-DC circuits</div>
            ) : (
              stableDcLinks.map(renderDcCard)
            )}

            {stableBgpLinks.length > 0 && (
              <>
                <div style={{ ...secLabelStyle, marginTop: 10 }}>
                  <span>{`External BGP (${stableBgpLinks.length})`}</span>
                  <span>transit / IXP / PNI / scrub</span>
                </div>
                {stableBgpLinks.map((bgp) => {
                  const hovered = hoveredSiteLinkKey === bgp.key
                  const isDown = bgp.isDown
                  const errorAlert =
                    !isDown &&
                    (bgp.stub.scrubActive || bgp.errorRate > 0 || bgp.bfdDown || Boolean(bgp.critOpticLabel))
                  const badgeParts = [
                    bgp.stub.scrubActive ? 'SCRUB' : null,
                    bgp.errorRate > 0 ? formatErrorRateCompact(bgp.errorRate) : null,
                    bgp.bfdDown ? 'BFD DOWN' : null,
                    bgp.critOpticLabel,
                  ].filter((p): p is string => Boolean(p))
                  return (
                    <button
                      key={bgp.key}
                      type="button"
                      onMouseEnter={() => onHoverSiteLink(bgp.key)}
                      onMouseLeave={() => onHoverSiteLink(null)}
                      onClick={() => onSelectBgpStub(bgp.stub.id)}
                      style={{
                        textAlign: 'left',
                        font: 'inherit',
                        background: isDown
                          ? theme.alert.downBg
                          : errorAlert
                            ? theme.alert.errorBg
                            : hovered
                              ? '#f1f5f9'
                              : '#ffffff',
                        border: `1px solid ${
                          isDown
                            ? DOWN_ALERT_COLOR
                            : errorAlert
                              ? ERROR_ALERT_COLOR
                              : hovered
                                ? theme.cable.highlight
                                : theme.hud.border
                        }`,
                        borderLeft: `3px solid ${bgp.color}`,
                        borderRadius: 6,
                        padding: '5px 8px',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 10.5 }}>
                        <span>
                          <span style={{ color: bgp.color, textTransform: 'uppercase', fontSize: 9, marginRight: 5 }}>
                            {bgp.stub.category}
                          </span>
                          {bgp.stub.label}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                          {isDown ? (
                            <span
                              className="link-down-blink-pill"
                              style={{
                                color: '#ffffff',
                                background: DOWN_ALERT_COLOR,
                                padding: '0 4px',
                                borderRadius: 3,
                                fontSize: 9,
                              }}
                            >
                              ⚠ DOWN
                            </span>
                          ) : (
                            errorAlert && (
                              <span
                                className="link-error-pulse-pill"
                                style={{
                                  color: theme.alert.errorDark,
                                  background: '#ffedd5',
                                  border: `1px solid ${ERROR_ALERT_COLOR}`,
                                  padding: '0 4px',
                                  borderRadius: 3,
                                  fontSize: 9,
                                }}
                              >
                                {`⚠ ${badgeParts.join(' · ')}`}
                              </span>
                            )
                          )}
                          <span style={{ color: theme.text.muted, fontSize: 9.5 }}>
                            {`${bgp.stub.sessionsUp}/${bgp.stub.sessionsTotal} up`}
                          </span>
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
                        <span>{bgp.rackNames.length > 0 ? `via ${bgp.rackNames.join(', ')}` : bgp.stub.routers.join(', ')}</span>
                        {(bgp.rxBps !== null || bgp.txBps !== null) && (
                          <span style={{ color: theme.text.secondary }}>
                            {`↓${compactBps(bgp.rxBps ?? 0)} ↑${compactBps(bgp.txBps ?? 0)}`}
                          </span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </>
            )}
          </>
        )}

        {tab === 'internal' && (
          <>
            {/* Selected rack-to-rack internal trunk inline inspector */}
            {selectedTrunk && (
              <div
                style={{
                  background: '#f8fafc',
                  border: `1px solid ${theme.hud.accent}`,
                  borderRadius: 7,
                  padding: '8px 9px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ fontWeight: 700, fontSize: 11 }}>
                    {`${selectedTrunk.rackA} ⇄ ${selectedTrunk.rackB}`}
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectInternalLink(null)}
                    style={{
                      border: `1px solid ${theme.hud.border}`,
                      background: '#ffffff',
                      borderRadius: 4,
                      padding: '1px 6px',
                      cursor: 'pointer',
                      font: 'inherit',
                      fontSize: 10,
                    }}
                  >
                    ✕
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => onSelectRack(selectedTrunk.rackIdA)}
                    style={{ ...chipStyle(false), flex: 1, fontWeight: 600 }}
                  >
                    {`Open ${selectedTrunk.rackA}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectRack(selectedTrunk.rackIdB)}
                    style={{ ...chipStyle(false), flex: 1, fontWeight: 600 }}
                  >
                    {`Open ${selectedTrunk.rackB}`}
                  </button>
                </div>
                {historyAvailable && selectedTrunk.historyTargets.length > 0 && (
                  <InternalTrunkHistoryBox trunk={selectedTrunk} />
                )}
                <div style={secLabelStyle}>
                  <span>{`Member cables (${selectedTrunk.members.length})`}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 170, overflowY: 'auto' }}>
                  {selectedTrunk.members.map((m) => (
                    <div
                      key={m.cableId}
                      style={{
                        background: m.isDown ? theme.alert.downBg : m.errorRate > 0 ? theme.alert.errorBg : '#ffffff',
                        border: `1px solid ${m.isDown ? DOWN_ALERT_COLOR : m.errorRate > 0 ? ERROR_ALERT_COLOR : m.discardRate > 0 ? theme.alert.warn : theme.hud.border}`,
                        borderLeft: `3px solid ${m.color}`,
                        borderRadius: 4,
                        padding: '4px 6px',
                        fontSize: 9.5,
                      }}
                    >
                      <div style={{ fontWeight: 600, color: theme.text.primary, wordBreak: 'break-all' }}>
                        {`${m.deviceA}:${m.portA} ⇄ ${m.deviceB}:${m.portB}`}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: theme.text.muted, marginTop: 1 }}>
                        <span>{`${m.speedBucket ? `${m.speedBucket} ` : ''}${m.lldpOnly ? 'LLDP' : m.medium}`}</span>
                        {telemetryAvailable && (m.abBps !== null || m.baBps !== null || m.isDown || m.errorRate > 0 || m.discardRate > 0) && (
                          m.isDown ? (
                            <span
                              className="link-down-blink-pill"
                              style={{
                                color: '#ffffff',
                                background: DOWN_ALERT_COLOR,
                                padding: '0 4px',
                                borderRadius: 3,
                                fontSize: 9,
                                fontWeight: 700,
                              }}
                            >
                              ⚠ DOWN
                            </span>
                          ) : (
                            <span
                              style={{
                                color:
                                  m.errorRate > 0
                                    ? ERROR_ALERT_COLOR
                                    : m.discardRate > 0
                                      ? theme.alert.warnDark
                                      : theme.text.secondary,
                                fontWeight: 600,
                              }}
                            >
                              {m.errorRate > 0
                                ? `⚠ ${formatErrorRateCompact(m.errorRate)}`
                                : m.discardRate > 0
                                  ? `⚠ ${formatDiscardRateCompact(m.discardRate)}`
                                  : `→${compactBps(m.abBps ?? 0)} ←${compactBps(m.baBps ?? 0)}`}
                            </span>
                          )
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Selected corridor filter breadcrumb */}
            {selectedCorridor && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  background: '#eff6ff',
                  border: '1px solid #93c5fd',
                  borderRadius: 6,
                  padding: '5px 8px',
                  fontSize: 10,
                }}
              >
                <span style={{ fontWeight: 700, color: '#1e40af' }}>
                  {`Corridor: ${selectedCorridor.locA} ⇄ ${selectedCorridor.locB}`}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectInternalLink(null)}
                  style={{ background: 'none', border: 0, color: '#1d4ed8', cursor: 'pointer', font: 'inherit', fontWeight: 600 }}
                >
                  Show all
                </button>
              </div>
            )}

            <input
              type="search"
              className="net3d-mobile-input"
              value={internalSearch}
              onChange={(e) => setInternalSearch(e.target.value)}
              placeholder="Filter rack or room…"
              aria-label="Filter internal trunks"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '5px 8px',
                borderRadius: 5,
                border: `1px solid ${theme.hud.border}`,
                fontFamily: 'inherit',
                fontSize: 11,
                background: '#ffffff',
                color: theme.text.primary,
              }}
            />

            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {(
                [
                  ['all', 'All'],
                  ...(telemetryAvailable && totals.internalDownCount > 0
                    ? ([['down', `Down (${totals.internalDownCount})`]] as [InternalFilter, string][])
                    : []),
                  ...(telemetryAvailable ? ([['hot', 'Busy ≥10%'], ['errors', 'Errors']] as [InternalFilter, string][]) : []),
                  ['cross-room', 'Cross-room'],
                  ['lldp', 'LLDP'],
                ] as [InternalFilter, string][]
              ).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setInternalFilter(id)} style={chipStyle(effectiveInternalFilter === id)}>
                  {label}
                </button>
              ))}
            </div>

            {!selectedCorridor && !internalSearch && effectiveInternalFilter === 'all' && stableCorridors.length > 0 && (
              <>
                <div style={secLabelStyle}>
                  <span>{`Corridors (${stableCorridors.length})`}</span>
                  <span>click to scope</span>
                </div>
                {stableCorridors.map(renderCorridorCard)}
              </>
            )}

            <div style={secLabelStyle}>
              <span>{`Rack-to-Rack Trunks (${filteredInternalTrunks.length})`}</span>
              <span>hover glows 3D</span>
            </div>
            {filteredInternalTrunks.length === 0 ? (
              <div style={{ color: theme.text.muted, fontSize: 10.5, padding: '4px 2px' }}>No matching internal trunks</div>
            ) : (
              filteredInternalTrunks.slice(0, 80).map(renderTrunkCard)
            )}
            {filteredInternalTrunks.length > 80 && (
              <div style={{ color: theme.text.muted, fontSize: 10, textAlign: 'center' }}>
                {`+${filteredInternalTrunks.length - 80} more trunks (use filter above)`}
              </div>
            )}
          </>
        )}

        {tab === 'racks' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 9.5, color: theme.text.muted, textTransform: 'uppercase', fontWeight: 700 }}>
                {`${racks.length} racks in ${racksByRoom.length} room${racksByRoom.length === 1 ? '' : 's'}`}
              </span>
              <div style={{ display: 'flex', gap: 3 }}>
                <button type="button" onClick={() => setRackSort('load')} style={chipStyle(rackSort === 'load')}>
                  Load
                </button>
                <button type="button" onClick={() => setRackSort('name')} style={chipStyle(rackSort === 'name')}>
                  Name
                </button>
              </div>
            </div>
            {racksByRoom.map(([room, list]) => (
              <div key={room} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={secLabelStyle}>
                  <span>{`${room} (${list.length})`}</span>
                </div>
                {list.map((rk) => {
                  const hovered = hoveredRackId === rk.rackId
                  const rackObj = racks.find((r) => r.id === rk.rackId)
                  const driftCount = rackObj && deviceTelemetry
                    ? rackObj.devices.filter((d) => hasAnyDeviceDrift(deviceTelemetry.devices[d.name]?.facts?.drift)).length
                    : 0
                  const healthRollup =
                    rackObj && deviceTelemetry ? rackDeviceHealthRollup(rackObj.devices, deviceTelemetry) : null
                  const staleCount = staleCountByRack.get(rk.rackId) ?? 0
                  const hasDown = rk.downCount > 0
                  const hasErr = !hasDown && rk.errorRate > 0
                  const fillPct =
                    hasDown || hasErr
                      ? 100
                      : !rk.stale && rk.maxPct !== null
                        ? Math.max(8, Math.round(utilT(rk.maxPct) * 100))
                        : 0
                  return (
                    <button
                      key={rk.rackId}
                      type="button"
                      onMouseEnter={() => onHoverRack(rk.rackId)}
                      onMouseLeave={() => onHoverRack(null)}
                      onClick={() => onSelectRack(rk.rackId)}
                      style={{
                        textAlign: 'left',
                        font: 'inherit',
                        background: hasDown ? theme.alert.downBg : hasErr ? theme.alert.errorBg : hovered ? '#f1f5f9' : '#ffffff',
                        border: `1px solid ${hasDown ? DOWN_ALERT_COLOR : hasErr ? ERROR_ALERT_COLOR : hovered ? theme.cable.highlight : theme.hud.border}`,
                        borderLeft: `3px solid ${rk.color ?? (rk.hasDcLink ? theme.map.circuit : theme.scene.rack)}`,
                        borderRadius: 5,
                        padding: '5px 7px',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 10.5 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, flexWrap: 'wrap' }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rk.rackName}</span>
                          {hasDown && (
                            <span
                              className="link-down-blink-pill"
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: DOWN_ALERT_COLOR,
                                color: '#ffffff',
                                flexShrink: 0,
                              }}
                            >
                              {`⚠ ${rk.downCount} DOWN`}
                            </span>
                          )}
                          {rk.hasDcLink && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: '#e0f2fe',
                                color: '#0369a1',
                                flexShrink: 0,
                              }}
                            >
                              DC BORDER
                            </span>
                          )}
                          {staleCount > 0 && (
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
                              {`${staleCount} STALE`}
                            </span>
                          )}
                          {driftCount > 0 && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: '#fef3c7',
                                color: '#92400e',
                                flexShrink: 0,
                              }}
                            >
                              {`${driftCount} DRIFT`}
                            </span>
                          )}
                          {healthRollup && healthRollup.alarmCount > 0 && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: healthRollup.critAlarmCount > 0 ? '#fee2e2' : '#fef3c7',
                                color: healthRollup.critAlarmCount > 0 ? '#b91c1c' : '#92400e',
                                flexShrink: 0,
                              }}
                            >
                              {`${healthRollup.alarmCount} ALM`}
                            </span>
                          )}
                          {healthRollup && healthRollup.ntpUnsyncedCount > 0 && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: '#fef3c7',
                                color: '#92400e',
                                flexShrink: 0,
                              }}
                            >
                              {`${healthRollup.ntpUnsyncedCount} NTP!`}
                            </span>
                          )}
                          {healthRollup && (healthRollup.dataPlaneFaultCount ?? 0) > 0 && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1px 4px',
                                borderRadius: 3,
                                background: '#fee2e2',
                                color: '#b91c1c',
                                flexShrink: 0,
                              }}
                            >
                              {`${healthRollup.dataPlaneFaultCount} DP!`}
                            </span>
                          )}
                        </span>
                        {telemetryAvailable && rk.maxPct !== null && !rk.stale && (
                          <span style={{ color: rk.color ?? theme.text.secondary, whiteSpace: 'nowrap' }}>
                            {`${formatPct(rk.maxPct)}%`}
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: theme.text.muted, fontSize: 9.5, marginTop: 2 }}>
                        <span>
                          {`${rk.usedU}/${rk.uHeight}U · ${rk.activeDeviceCount}/${rk.deviceCount} dev`}
                          {(() => {
                            const rp = sitePowerTelemetry?.racks[rk.rackName]
                            if (hasRackPowerSignal(rp)) {
                              const warn = rp.breakerTripped
                                ? ' ⚠ TRIP'
                                : rp.imbalance > SKEW_WARN_RATIO && rp.source === 'pdu'
                                  ? ' ⚠ skew'
                                  : ''
                              return ` · ⚡ ${formatKwCompact(rp.totalPowerW)}${warn}`
                            }
                            return rk.powerW > 0 ? ` · ${formatWatts(rk.powerW)}` : ''
                          })()}
                        </span>
                        {telemetryAvailable && (rk.rxBps !== null || rk.txBps !== null || rk.stale) && (
                          <span style={{ color: hasDown ? DOWN_ALERT_COLOR : hasErr ? ERROR_ALERT_COLOR : theme.text.secondary, whiteSpace: 'nowrap' }}>
                            {rk.stale ? 'stale' : `↓${compactBps(rk.rxBps ?? 0)} ↑${compactBps(rk.txBps ?? 0)}`}
                          </span>
                        )}
                      </div>
                      {telemetryAvailable && fillPct > 0 && rk.color && (
                        <div style={{ height: 3, borderRadius: 2, background: '#e2e8f0', overflow: 'hidden', marginTop: 4 }}>
                          <div style={{ width: `${fillPct}%`, height: '100%', background: rk.color }} />
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>
            ))}
          </>
        )}
      </div>
    </aside>
  )
}
