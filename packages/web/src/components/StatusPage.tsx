import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  compactBps,
  formatBytesCompact,
  formatCountCompact,
  formatDurationCompact,
  formatRateCompact,
  PIPELINE_UTIL_CRIT_PCT,
  PIPELINE_UTIL_WARN_PCT,
  type BackboneLinkReliability,
  type CollectorEventEntry,
  type DeviceStatusRow,
  type LinkReliabilityResponse,
  type ReliabilityWindow,
  type SystemStatusResponse,
} from '@net3d/shared'
import { formatWatts } from '../lib/units'
import { sourceName } from '../lib/api'
import { computeVirtualWindow, type VirtualWindow } from '../lib/virtualWindow'
import { useIsMobile } from '../hooks/useIsMobile'
import { theme } from '../theme'
import { ReliabilityScorecardTab } from './ReliabilityScorecardTab'

export { computeVirtualWindow, type VirtualWindow } from '../lib/virtualWindow'

export type StatusTab = 'live' | 'devices' | 'reliability' | 'events' | 'registry'
export type DeviceFilter = 'all' | 'issues' | 'bgp' | 'igp' | 'fabric' | 'optics' | 'faults' | 'drift' | 'collectorOnly'

export interface StatusPageProps {
  status: SystemStatusResponse | undefined
  isLoading: boolean
  isFetching: boolean
  isError: boolean
  autoRefresh: boolean
  onToggleAutoRefresh: () => void
  onRefresh: () => void
  onClose: () => void
  onFocusDevice?: (deviceName: string) => void
  onTabChange?: (tab: StatusTab) => void
  initialTab?: StatusTab
  reliability?: LinkReliabilityResponse
  reliabilityLoading?: boolean
  reliabilityWindow?: ReliabilityWindow
  onReliabilityWindowChange?: (window: ReliabilityWindow) => void
  onLocateLink?: (link: BackboneLinkReliability) => void
}

const DEVICE_ROW_HEIGHT_PX = 28
const DEVICE_VIEWPORT_HEIGHT_PX = 540
const DEVICE_OVERSCAN_ROWS = 6

/** Build SVG `<polyline points="...">` string from nullable numeric samples. */
export function buildSparklinePoints(
  values: readonly (number | null)[],
  width = 280,
  height = 22,
): string {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (valid.length === 0) return ''
  if (valid.length === 1) {
    const mid = (height / 2).toFixed(1)
    return `0,${mid} ${width},${mid}`
  }
  const min = Math.min(...valid)
  const max = Math.max(...valid)
  const span = max - min
  const pad = 2
  const usableH = Math.max(1, height - pad * 2)
  return valid
    .map((v, idx) => {
      const x = (idx / (valid.length - 1)) * width
      const norm = span > 0 ? (v - min) / span : 0.5
      const y = height - pad - norm * usableH
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
}

export function filterDeviceRows(
  devices: readonly DeviceStatusRow[],
  filter: DeviceFilter,
  query: string,
): DeviceStatusRow[] {
  const q = query.trim().toLowerCase()
  return devices.filter((d) => {
    if (
      filter === 'issues' &&
      d.state === 'live' &&
      d.opticsAlerts === 0 &&
      d.hardwareFaults === 0 &&
      d.activeAlarms === 0 &&
      d.activeErrorPorts === 0 &&
      !(d.vxlanOperState != null && d.vxlanOperState.trim() !== '' && d.vxlanOperState.trim().toUpperCase() !== 'UP') &&
      (d.vxlanVniDown ?? 0) === 0 &&
      (d.evpnEsiDown ?? 0) === 0 &&
      (d.bgpDown ?? 0) === 0
    ) {
      return false
    }
    if (filter === 'bgp' && d.bgpTotal === null) return false
    if (filter === 'igp' && d.isisTotal === null && d.ospfTotal === null && d.bfdTotal === null) return false
    if (
      filter === 'fabric' &&
      d.evpnEviCount == null &&
      d.vxlanOperState == null &&
      d.vxlanVniCount == null &&
      d.vxlanVniDown == null &&
      d.evpnEsiDown == null
    ) {
      return false
    }
    if (filter === 'optics' && d.opticsAlerts === 0) return false
    if (filter === 'faults' && d.hardwareFaults === 0 && d.activeAlarms === 0) return false
    if (filter === 'drift' && d.drift.length === 0) return false
    if (filter === 'collectorOnly' && d.inSot) return false
    if (!q) return true
    const errText = Object.values(d.domains)
      .map((dm) => dm.lastError ?? '')
      .join(' ')
    const hay = `${d.name} ${d.site ?? 'unmatched'} ${d.platform ?? ''} ${d.softwareVersion ?? ''} ${errText} ${d.drift.join(' ')}`.toLowerCase()
    return hay.includes(q)
  })
}

export function filterEventRows(
  events: readonly CollectorEventEntry[],
  typeFilter: string,
): CollectorEventEntry[] {
  if (typeFilter === 'all') return [...events]
  return events.filter((e) => e.type.toLowerCase() === typeFilter.toLowerCase())
}

function formatTrafficCompact(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps) || bps < 0) return '—'
  return compactBps(bps)
}

function formatDecimalRate(val: number | null | undefined, unit: string): string {
  if (val == null || !Number.isFinite(val) || val < 0) return '—'
  if (val === 0) return `0${unit}`
  if (val < 0.1) return `<0.1${unit}`
  if (val < 100) return `${val.toFixed(1)}${unit}`
  return formatRateCompact(val, unit)
}

function formatTimeOnly(iso: string): string {
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(iso)
  return m ? m[1]! : iso
}

function formatEventTransition(ev: CollectorEventEntry): string {
  if (ev.field && (ev.from !== undefined || ev.to !== undefined)) {
    return `${ev.field} ${ev.from ?? '—'} → ${ev.to ?? '—'}`
  }
  return ev.change
}

export function eventSeverityColor(ev: CollectorEventEntry): string {
  const toUpper = ev.to?.trim().toUpperCase()
  const changeLower = ev.change.toLowerCase()
  if (
    toUpper === 'LIVE' ||
    toUpper === 'UP' ||
    /(?:->|→)\s*(?:live|up)\b/.test(changeLower)
  ) {
    return '#15803d'
  }
  const txt = `${changeLower} ${ev.to?.toLowerCase() ?? ''}`
  if (
    txt.includes('down') ||
    txt.includes('fault') ||
    txt.includes('crit') ||
    (txt.includes('true') && txt.includes('degraded')) ||
    (ev.field === 'pfc_watchdog_detected' && Number(ev.to) > 0) ||
    (ev.type === 'pipeline' && Boolean(ev.field?.includes('error')) && Number(ev.to) > 0) ||
    (ev.field === 'aft_state_synced' && ev.to === 'false')
  ) {
    return theme.alert.down
  }
  if (
    ev.field === 'vtep_disappeared' ||
    (ev.field === 'fib_anomalies' && Number(ev.to) > 0) ||
    txt.includes('stale') ||
    txt.includes('warn') ||
    txt.includes('unstable') ||
    txt.includes('reboot') ||
    txt.includes('transition')
  ) {
    return theme.alert.warnDark
  }
  return '#64748b'
}

const FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

const badgeBase: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '1.5px 6px',
  borderRadius: 4,
  fontSize: 10,
  fontWeight: 600,
  border: '1px solid #cbd5e1',
  background: '#f1f5f9',
  color: '#334155',
  whiteSpace: 'nowrap',
}

const badgeTones = {
  neutral: badgeBase,
  ok: { ...badgeBase, background: '#f0fdf4', borderColor: '#bbf7d0', color: '#15803d' },
  warn: { ...badgeBase, background: theme.alert.warnBg, borderColor: '#fde68a', color: theme.alert.warnDark },
  orange: { ...badgeBase, background: theme.alert.errorBg, borderColor: theme.alert.errorBorder, color: theme.alert.errorDark },
  err: { ...badgeBase, background: theme.alert.downBg, borderColor: theme.alert.downBorder, color: theme.alert.downDark },
  errSolid: { ...badgeBase, background: theme.alert.down, borderColor: theme.alert.downDark, color: '#ffffff' },
  cyan: { ...badgeBase, background: '#e0f2fe', borderColor: '#bae6fd', color: '#0369a1' },
} as const

function Dot({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: color,
        display: 'inline-block',
        flexShrink: 0,
      }}
    />
  )
}

function Sparkline({ values, color }: { values: readonly (number | null)[]; color: string }) {
  const pts = buildSparklinePoints(values, 280, 22)
  return (
    <div style={{ width: '100%', height: 22 }}>
      <svg viewBox="0 0 280 22" width="100%" height={22} preserveAspectRatio="none" aria-hidden="true">
        {pts ? (
          <polyline fill="none" stroke={color} strokeWidth={1.8} points={pts} />
        ) : (
          <line x1={0} y1={11} x2={280} y2={11} stroke="#e2e8f0" strokeWidth={1.2} strokeDasharray="3 3" />
        )}
      </svg>
    </div>
  )
}

function HealthBar({ livePct, stalePct, errPct }: { livePct: number; stalePct?: number; errPct?: number }) {
  return (
    <div style={{ height: 4, width: '100%', borderRadius: 99, background: '#e2e8f0', overflow: 'hidden', display: 'flex' }}>
      {livePct > 0 && <div style={{ width: `${livePct}%`, background: theme.cable.up }} />}
      {(stalePct ?? 0) > 0 && <div style={{ width: `${stalePct}%`, background: theme.alert.warn }} />}
      {(errPct ?? 0) > 0 && <div style={{ width: `${errPct}%`, background: theme.alert.down }} />}
    </div>
  )
}

function MetricCard({
  title,
  railColor,
  dotColor,
  badge,
  headlineLeft,
  headlineRight,
  bar,
  stats,
  footerLeft,
  drillLabel,
  onDrill,
}: {
  title: string
  railColor: string
  dotColor: string
  badge: ReactNode
  headlineLeft: ReactNode
  headlineRight: ReactNode
  bar: ReactNode
  stats: Array<{ label: string; value: ReactNode }>
  footerLeft: string
  drillLabel: string
  onDrill: () => void
}) {
  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        borderLeft: `3px solid ${railColor}`,
        borderRadius: 6,
        padding: '9px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Dot color={dotColor} />
          <span style={{ fontSize: 11.5, fontWeight: 700, color: '#0f172a' }}>{title}</span>
        </div>
        {badge}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 14.5, fontWeight: 700, color: '#0f172a', lineHeight: 1.15 }}>{headlineLeft}</span>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: '#0f172a' }}>{headlineRight}</span>
      </div>
      {bar}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(150px, 100%), 1fr))',
          gap: '3px 10px',
          paddingTop: 5,
          borderTop: '1px solid #e2e8f0',
          fontSize: 10,
        }}
      >
        {stats.map((s) => (
          <div key={s.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 5 }}>
            <span style={{ color: '#64748b' }}>{s.label}</span>
            <strong style={{ fontWeight: 600, color: '#1e293b' }}>{s.value}</strong>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 9.5, color: '#64748b' }}>
        <span>{footerLeft}</span>
        <button
          type="button"
          onClick={onDrill}
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            color: theme.hud.accentText,
            fontFamily: 'inherit',
            fontSize: 9.5,
            fontWeight: 700,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          {drillLabel}
        </button>
      </div>
    </div>
  )
}

const thStyle: CSSProperties = {
  textAlign: 'left',
  padding: '6px 7px',
  background: '#f8fafc',
  color: '#64748b',
  fontSize: 9,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  borderBottom: '1px solid #cbd5e1',
  whiteSpace: 'nowrap',
}

const tdStyle: CSSProperties = {
  padding: '5px 7px',
  borderBottom: '1px solid #e2e8f0',
  verticalAlign: 'middle',
  whiteSpace: 'nowrap',
  color: '#1e293b',
}

const ctrlBtnStyle = (active = false): CSSProperties => ({
  background: active ? theme.hud.accent : '#ffffff',
  color: active ? '#ffffff' : '#475569',
  border: `1px solid ${active ? theme.hud.accent : '#cbd5e1'}`,
  borderRadius: 6,
  padding: '4px 9px',
  fontFamily: 'inherit',
  fontSize: 11,
  fontWeight: active ? 600 : 500,
  cursor: 'pointer',
})

const chipBtnStyle = (active: boolean): CSSProperties => ({
  background: active ? theme.hud.accent : '#ffffff',
  color: active ? '#ffffff' : '#475569',
  border: `1px solid ${active ? theme.hud.accent : '#cbd5e1'}`,
  borderRadius: 5,
  padding: '2.5px 7px',
  fontFamily: 'inherit',
  fontSize: 10,
  fontWeight: active ? 600 : 500,
  cursor: 'pointer',
})

function StatusPageInner({
  status,
  isLoading,
  isFetching,
  isError,
  autoRefresh,
  onToggleAutoRefresh,
  onRefresh,
  onClose,
  onFocusDevice,
  onTabChange,
  initialTab = 'live',
  reliability,
  reliabilityLoading = false,
  reliabilityWindow = '30d',
  onReliabilityWindowChange,
  onLocateLink,
}: StatusPageProps) {
  const isMobile = useIsMobile()
  const [tab, setTab] = useState<StatusTab>(initialTab)
  const effectiveTab: StatusTab =
    tab === 'reliability' && status && !status.collector.configured ? 'live' : tab
  const [issuesOpen, setIssuesOpen] = useState(true)
  const [devFilter, setDevFilter] = useState<DeviceFilter>('all')
  const [devSearch, setDevSearch] = useState('')
  const deferredDevSearch = useDeferredValue(devSearch)
  const [eventFilter, setEventFilter] = useState('all')
  const [regSearch, setRegSearch] = useState('')
  const devScrollRef = useRef<HTMLDivElement | null>(null)
  const [devScrollTop, setDevScrollTop] = useState(0)
  const [devViewportHeight, setDevViewportHeight] = useState(DEVICE_VIEWPORT_HEIGHT_PX)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const selectTab = (next: StatusTab) => {
    setTab(next)
    onTabChange?.(next)
  }

  const jumpToDevices = (filter: DeviceFilter, search = '') => {
    setDevFilter(filter)
    setDevSearch(search)
    selectTab('devices')
  }

  const groupedIssues = useMemo(() => {
    if (!status) return []
    const byDev = new Map<string, { device: string; site: string | null; domains: string[]; error: string | null; stale: boolean }>()
    for (const iss of status.activeIssues) {
      let entry = byDev.get(iss.device)
      if (!entry) {
        entry = { device: iss.device, site: iss.site, domains: [], error: null, stale: false }
        byDev.set(iss.device, entry)
      }
      if (!entry.domains.includes(iss.domain)) entry.domains.push(iss.domain)
      if (iss.lastError && !entry.error) entry.error = iss.lastError
      if (iss.state.toUpperCase() === 'STALE') entry.stale = true
    }
    return [...byDev.values()]
  }, [status])

  const filteredDevices = useMemo(
    () => (tab === 'devices' && status ? filterDeviceRows(status.devices, devFilter, deferredDevSearch) : []),
    [tab, status, devFilter, deferredDevSearch],
  )

  useEffect(() => {
    setDevScrollTop(0)
    if (devScrollRef.current) devScrollRef.current.scrollTop = 0
  }, [devFilter, deferredDevSearch, tab])

  const deviceWindow = useMemo(
    () =>
      tab === 'devices'
        ? computeVirtualWindow({
            totalCount: filteredDevices.length,
            scrollTop: devScrollTop,
            viewportHeight: devViewportHeight,
            rowHeight: DEVICE_ROW_HEIGHT_PX,
            overscan: DEVICE_OVERSCAN_ROWS,
          })
        : { start: 0, end: 0, topSpacerPx: 0, bottomSpacerPx: 0 },
    [tab, filteredDevices.length, devScrollTop, devViewportHeight],
  )

  const visibleDevices = useMemo(
    () => filteredDevices.slice(deviceWindow.start, deviceWindow.end),
    [filteredDevices, deviceWindow.start, deviceWindow.end],
  )

  const filteredEvents = useMemo(
    () => (tab === 'events' && status ? filterEventRows(status.recentEvents, eventFilter) : []),
    [tab, status, eventFilter],
  )

  const filteredRegistry = useMemo(() => {
    if (tab !== 'registry' || !status) return []
    const q = regSearch.trim().toLowerCase()
    if (status.semanticMetrics.length > 0) {
      return status.semanticMetrics.filter(
        (m) => !q || `${m.name} ${m.domain} ${m.description}`.toLowerCase().includes(q),
      )
    }
    return status.promFamilies
      .filter((f) => !q || `${f.name} ${f.domain}`.toLowerCase().includes(q))
      .map((f) => ({
        name: f.name,
        domain: f.domain,
        kind: 'prom',
        unit: 'series',
        description: 'Exported Prometheus metric family',
        promSeriesCount: f.seriesCount,
      }))
  }, [tab, status, regSearch])

  const topFlappers = useMemo(() => {
    if (!status) return []
    return Object.entries(status.collectorPerf.reconnectsByDevice)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
  }, [status])

  const hasHealth = Boolean(
    status && (status.rollups.resources !== null || status.rollups.alarms !== null || status.rollups.ntp !== null),
  )

  const hasDataPlane = Boolean(
    status &&
      (status.rollups.qos != null || status.rollups.pipeline != null || status.rollups.forwarding != null),
  )

  const hasFabric = Boolean(status && (status.rollups.evpn != null || status.rollups.vxlan != null))
  const hasFabricRows = Boolean(
    status &&
      (hasFabric ||
        status.devices.some(
          (d) =>
            d.evpnEviCount != null ||
            d.vxlanOperState != null ||
            d.vxlanVniCount != null ||
            d.vxlanVniDown != null ||
            d.evpnEsiDown != null,
        )),
  )
  const devColSpan = hasFabricRows ? 11 : 10

  const overallBadge = (() => {
    if (!status) return { style: badgeTones.neutral, dot: '#94a3b8', label: isError ? 'UNREACHABLE' : 'LOADING' }
    if (status.overall === 'healthy') return { style: badgeTones.ok, dot: theme.cable.up, label: 'HEALTHY' }
    if (status.overall === 'disabled') return { style: badgeTones.neutral, dot: '#64748b', label: 'COLLECTOR DISABLED' }
    if (status.overall === 'unreachable') return { style: badgeTones.err, dot: theme.alert.down, label: 'COLLECTOR UNREACHABLE' }
    const stalePart = status.collector.devicesStale > 0 ? ` · ${status.collector.devicesStale} stale` : ''
    return { style: badgeTones.warn, dot: theme.alert.warn, label: `DEGRADED${stalePart}` }
  })()

  const domainByName = useMemo(() => {
    const map = new Map<string, { live: number; total: number; stale: number }>()
    for (const d of status?.domains ?? []) {
      map.set(d.domain, { live: d.live, total: d.devicesTotal, stale: d.stale })
    }
    return map
  }, [status])

  const isStatsSource = status?.collector.statsSource === 'stats'
  const formatDomainCount = (domains: readonly string[], promSeriesSum: number): string => {
    if (isStatsSource) {
      const entitySum = domains.reduce((sum, dom) => sum + (status?.collector.entityCounts?.[dom] ?? 0), 0)
      return `${entitySum.toLocaleString('en-US')} entities`
    }
    return `${promSeriesSum.toLocaleString('en-US')} series`
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="System and Telemetry Status"
      style={{
        position: 'fixed',
        inset: 0,
        height: '100dvh',
        zIndex: 45,
        background: '#f8fafc',
        color: '#1e293b',
        fontFamily: FONT,
        fontSize: 11.5,
        lineHeight: 1.4,
        overflowY: 'auto',
        paddingTop: isMobile
          ? 'calc(12px + env(safe-area-inset-top, 0px))'
          : 'calc(16px + env(safe-area-inset-top, 0px))',
        paddingRight: isMobile ? 10 : 16,
        paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
        paddingLeft: isMobile ? 10 : 16,
        boxSizing: 'border-box',
      }}
    >
      <div style={{ maxWidth: 1220, margin: '0 auto' }}>
        {/* Header Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            background: '#ffffff',
            border: '1px solid #cbd5e1',
            borderRadius: 8,
            boxShadow: '0 1px 3px rgba(15, 23, 42, 0.06)',
            padding: '10px 12px',
            marginBottom: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h1 style={{ fontSize: 13.5, fontWeight: 700, color: '#0f172a', margin: 0 }}>
              System &amp; Telemetry Status
            </h1>
            {status?.collector.version && <span style={badgeTones.neutral}>netstatex {status.collector.version}</span>}
            <span style={overallBadge.style}>
              <Dot color={overallBadge.dot} />
              {overallBadge.label}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            {status && (
              <span style={{ color: '#64748b', fontSize: 9.5 }}>
                {isFetching ? 'refreshing…' : `checked ${formatTimeOnly(status.checkedAt)}`}
              </span>
            )}
            <button type="button" style={ctrlBtnStyle(autoRefresh)} onClick={onToggleAutoRefresh}>
              Auto 15s
            </button>
            <button type="button" style={ctrlBtnStyle(false)} onClick={onRefresh}>
              ↻ Refresh
            </button>
            <button type="button" style={ctrlBtnStyle(false)} onClick={onClose}>
              ✕ Close
            </button>
          </div>
        </div>

        {isLoading && !status && (
          <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 8, padding: 24, textAlign: 'center', color: '#64748b' }}>
            Loading system &amp; telemetry status…
          </div>
        )}

        {isError && !status && (
          <div style={{ background: theme.alert.downBg, border: `1px solid ${theme.alert.downBorder}`, borderRadius: 8, padding: 14, color: theme.alert.downDark }}>
            Unable to load <code>/api/status</code>. Check server connectivity and click Refresh.
          </div>
        )}

        {status && (
          <>
            {/* 5-up Infrastructure & Data Sources Strip */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))',
                gap: 6,
                marginBottom: 12,
              }}
            >
              <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '7px 9px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700, fontSize: 10.5, color: '#0f172a' }}>
                  <span>NetStateX</span>
                  <Dot
                    color={
                      !status.collector.configured
                        ? '#64748b'
                        : !status.collector.reachable
                          ? theme.alert.down
                          : status.collector.devicesStale > 0
                            ? theme.alert.warn
                            : theme.cable.up
                    }
                  />
                </div>
                <div style={{ fontSize: 9.5, color: '#64748b' }}>
                  {!status.collector.configured
                    ? 'Not configured'
                    : !status.collector.reachable
                      ? 'Unreachable'
                      : `${status.collector.devicesLive} live · ${status.collector.devicesStale} stale`}
                </div>
              </div>

              <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '7px 9px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700, fontSize: 10.5, color: '#0f172a' }}>
                  <span>{sourceName(status.sot.backend)} SoT</span>
                  <Dot color={status.sot.reachable ? theme.cable.up : theme.alert.down} />
                </div>
                <div style={{ fontSize: 9.5, color: '#64748b' }}>
                  {status.sot.version ? `v${status.sot.version} · ` : ''}
                  {status.sot.indexedSites}/{status.sot.totalSites} sites · {status.sot.indexedDevices} dev
                </div>
              </div>

              <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '7px 9px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700, fontSize: 10.5, color: '#0f172a' }}>
                  <span>Prometheus</span>
                  <Dot color={status.prometheus.configured ? theme.cable.up : '#94a3b8'} />
                </div>
                <div style={{ fontSize: 9.5, color: '#64748b' }}>
                  {!status.prometheus.configured
                    ? 'Not configured'
                    : status.prometheus.devices !== null
                      ? `${status.prometheus.devices} devices`
                      : 'Connected'}
                </div>
              </div>

              <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '7px 9px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700, fontSize: 10.5, color: '#0f172a' }}>
                  <span>net3d Server</span>
                  <Dot color={theme.cable.up} />
                </div>
                <div style={{ fontSize: 9.5, color: '#64748b' }}>
                  {formatBytesCompact(status.server.rssBytes) ?? '—'} · {formatDurationCompact(status.server.uptimeSeconds)}
                  {status.server.liveUpdatesAvailable ? ' · SSE' : ''}
                </div>
              </div>
            </div>

            {/* Section 1: NetStateX Collector Performance */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
              <h2 style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#64748b', margin: 0 }}>
                NetStateX Collector Performance
              </h2>
              <span style={{ color: '#64748b', fontSize: 9.5 }}>
                {status.collectorPerf.available && isStatsSource
                  ? status.collector.totalEntities != null
                    ? `/api/v1/stats · 60s refresh · ${status.collector.totalEntities.toLocaleString('en-US')} entities`
                    : '/api/v1/stats · 60s refresh'
                  : status.collectorPerf.available && status.collector.promTotalSeries !== null
                    ? `/metrics streamed · 30s cache · ${status.collector.promTotalSeries.toLocaleString('en-US')} series`
                    : status.collectorPerf.unavailableReason ?? 'Metrics unavailable'}
              </span>
            </div>

            {!status.collector.configured ? (
              <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '10px 12px', marginBottom: 10, color: '#475569' }}>
                NetStateX telemetry collector is disabled (<code>NETSTATEX_URL</code> unset). Server runtime, SoT, and Prometheus status remain active above.
              </div>
            ) : !status.collectorPerf.available ? (
              status.collectorPerf.unavailableReason === 'Collecting /metrics…' ? (
                <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderLeft: `3px solid ${theme.hud.accent}`, borderRadius: 6, padding: '9px 12px', marginBottom: 10, color: '#0c4a6e' }}>
                  Collecting <code>/metrics</code> performance &amp; interface rollups in the background… Updating automatically as soon as the scrape finishes.
                </div>
              ) : (
                <div style={{ background: theme.alert.warnBg, border: '1px solid #fcd34d', borderLeft: `3px solid ${theme.alert.warn}`, borderRadius: 6, padding: '9px 12px', marginBottom: 10, color: '#92400e' }}>
                  Collector performance stats unavailable ({status.collectorPerf.unavailableReason ?? 'unavailable'}). API-derived protocol rollups below remain live.
                </div>
              )
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))', gap: 8, marginBottom: 10 }}>
                {/* KPI 1: Memory & Runtime */}
                <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: '#64748b' }}>
                    <span>Memory &amp; Runtime</span>
                    <span>uptime {formatDurationCompact(status.collectorPerf.uptimeSeconds)}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 16.5, fontWeight: 700, color: '#0f172a', lineHeight: 1.1 }}>
                      {formatBytesCompact(status.collectorPerf.rssBytes) ?? '—'}
                    </span>
                    <span style={{ fontSize: 10, color: '#64748b' }}>RSS</span>
                    <span style={badgeTones.neutral}>Heap {formatBytesCompact(status.collectorPerf.heapInuseBytes) ?? '—'}</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 9px', fontSize: 9.5, color: '#64748b' }}>
                    <span>Goroutines <strong style={{ color: '#1e293b' }}>{status.collectorPerf.goroutines?.toLocaleString('en-US') ?? '—'}</strong></span>
                    <span>
                      FDs{' '}
                      <strong style={{ color: '#1e293b' }}>
                        {status.collectorPerf.openFds ?? '—'} / {formatCountCompact(status.collectorPerf.maxFds)}
                      </strong>
                    </span>
                    <span>
                      GC{' '}
                      <strong style={{ color: '#1e293b' }}>
                        {status.collectorPerf.gcAvgPauseMs !== null ? `${status.collectorPerf.gcAvgPauseMs.toFixed(1)} ms` : '—'}
                      </strong>
                    </span>
                  </div>
                  <Sparkline values={status.collectorPerf.history.map((h) => h.rssBytes)} color={theme.hud.accent} />
                </div>

                {/* KPI 2: CPU & API Latency */}
                <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: '#64748b' }}>
                    <span>CPU &amp; API Latency</span>
                    <span>{status.collectorPerf.wsClients ?? '—'} WS clients</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 16.5, fontWeight: 700, color: '#0f172a', lineHeight: 1.1 }}>
                      {status.collectorPerf.cpuCores !== null ? status.collectorPerf.cpuCores.toFixed(2) : '—'}
                    </span>
                    <span style={{ fontSize: 10, color: '#64748b' }}>
                      {status.collectorPerf.cpuCores !== null
                        ? `cores (${Math.round(status.collectorPerf.cpuCores * 100)}%)`
                        : 'cores (warming)'}
                    </span>
                    <span style={badgeTones.ok}>
                      health {status.collector.healthLatencyMs !== null ? `${status.collector.healthLatencyMs} ms` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 9px', fontSize: 9.5, color: '#64748b' }}>
                    <span>Scrape <strong style={{ color: '#1e293b' }}>{status.collectorPerf.scrapeDurationMs !== null ? `${status.collectorPerf.scrapeDurationMs} ms` : '—'}</strong></span>
                    <span>Threads <strong style={{ color: '#1e293b' }}>{status.collectorPerf.threads ?? '—'}</strong></span>
                    <span>
                      CPU total{' '}
                      <strong style={{ color: '#1e293b' }}>
                        {status.collectorPerf.cpuSecondsTotal !== null
                          ? `${(status.collectorPerf.cpuSecondsTotal / 3600).toFixed(1)}h`
                          : '—'}
                      </strong>
                    </span>
                  </div>
                  <Sparkline values={status.collectorPerf.history.map((h) => h.cpuCores)} color={theme.cable.up} />
                </div>

                {/* KPI 3: gNMI Ingestion */}
                <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: '#64748b' }}>
                    <span>gNMI Ingestion</span>
                    <span style={(status.collectorPerf.decodeErrorsDelta ?? 0) > 0 ? badgeTones.err : badgeTones.ok}>
                      {status.collectorPerf.decodeErrorsDelta ?? status.collectorPerf.decodeErrorsTotal ?? 0} decode err
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 16.5, fontWeight: 700, color: '#0f172a', lineHeight: 1.1 }}>
                      {formatRateCompact(status.collectorPerf.updatesPerSec)}
                    </span>
                    <span style={{ fontSize: 10, color: '#64748b' }}>updates</span>
                    {status.collectorPerf.prefilteredRatio !== null && (
                      <span style={badgeTones.cyan}>{Math.round(status.collectorPerf.prefilteredRatio * 100)}% prefiltered</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 9px', fontSize: 9.5, color: '#64748b' }}>
                    <span>Total <strong style={{ color: '#1e293b' }}>{formatCountCompact(status.collectorPerf.updatesTotal)}</strong></span>
                    <span>Unmapped <strong style={{ color: '#1e293b' }}>{formatRateCompact(status.collectorPerf.unmappedPerSec)}</strong></span>
                    <span>Prefiltered <strong style={{ color: '#1e293b' }}>{formatCountCompact(status.collectorPerf.prefilteredTotal)}</strong></span>
                  </div>
                  <Sparkline values={status.collectorPerf.history.map((h) => h.updatesPerSec)} color="#2563eb" />
                </div>

                {/* KPI 4: Stream Reconnects */}
                <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: '#64748b' }}>
                    <span>Stream Reconnects</span>
                    <span>{topFlappers.length} flapping devices</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 7 }}>
                    <span style={{ fontSize: 16.5, fontWeight: 700, color: '#0f172a', lineHeight: 1.1 }}>
                      {status.collectorPerf.reconnectsTotal}
                    </span>
                    <span style={{ fontSize: 10, color: '#64748b' }}>total reconnects</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                    {topFlappers.length === 0 ? (
                      <span style={{ fontSize: 9.5, color: '#64748b' }}>No device stream reconnects recorded</span>
                    ) : (
                      topFlappers.map(([dev, count]) => (
                        <button
                          key={dev}
                          type="button"
                          onClick={() => jumpToDevices('all', dev)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            background: '#f8fafc',
                            border: '1px solid #cbd5e1',
                            borderRadius: 5,
                            padding: '2px 6px',
                            fontFamily: 'inherit',
                            fontSize: 9.5,
                            color: '#1e293b',
                            cursor: 'pointer',
                          }}
                        >
                          <span>{dev}</span>
                          <strong style={{ color: count >= 5 ? theme.alert.down : count >= 3 ? theme.alert.errorDark : theme.alert.warnDark }}>
                            {count}×
                          </strong>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Active Stream Issues Banner */}
            {groupedIssues.length > 0 && (
              <div
                style={{
                  background: theme.alert.warnBg,
                  border: '1px solid #fcd34d',
                  borderLeft: `3px solid ${theme.alert.warn}`,
                  borderRadius: 6,
                  padding: '8px 10px',
                  marginBottom: 10,
                }}
              >
                <button
                  type="button"
                  onClick={() => setIssuesOpen((v) => !v)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    cursor: 'pointer',
                    background: 'none',
                    border: 'none',
                    width: '100%',
                    padding: 0,
                    color: '#92400e',
                    fontFamily: 'inherit',
                    fontSize: 11,
                    fontWeight: 700,
                    textAlign: 'left',
                  }}
                >
                  <span>
                    ⚠ Active Collector Stream Issues ({groupedIssues.length} devices · {status.activeIssues.length} streams)
                  </span>
                  <span style={{ color: theme.alert.warnDark, fontWeight: 500 }}>{issuesOpen ? '▾ hide' : '▸ show'}</span>
                </button>
                {issuesOpen && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 7, paddingTop: 7, borderTop: '1px solid #fde68a' }}>
                    {groupedIssues.map((row) => (
                      <button
                        key={row.device}
                        type="button"
                        onClick={() => jumpToDevices('all', row.device)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                          background: '#ffffff',
                          border: '1px solid #e2e8f0',
                          borderRadius: 5,
                          padding: '4px 8px',
                          fontFamily: 'inherit',
                          fontSize: 10,
                          cursor: 'pointer',
                          color: '#1e293b',
                          width: '100%',
                          textAlign: 'left',
                        }}
                      >
                        <span>
                          <strong>{row.device}</strong>{' '}
                          <span style={{ color: '#64748b' }}>({row.site ?? 'no SoT'})</span> ·{' '}
                          <span style={{ color: row.error ? theme.alert.down : theme.alert.warnDark }}>
                            {row.domains.join(', ')}
                          </span>
                        </span>
                        <span style={{ color: row.error ? theme.alert.down : theme.alert.warnDark }}>
                          {row.error ?? 'STALE'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* NetBox <-> NetStateX Reconciliation & Drift Strip */}
            {status.collector.configured && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 6,
                  padding: '7px 10px',
                  marginBottom: 10,
                  fontSize: 10,
                  color: '#475569',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ color: '#0f172a' }}>
                    {sourceName(status.sot.backend)} ↔ NetStateX:
                  </strong>
                  <span>
                    <strong style={{ color: '#0f172a' }}>
                      {status.reconciliation.matchedInSot}/{status.reconciliation.collectorDevices}
                    </strong>{' '}
                    matched
                  </span>
                  {status.reconciliation.collectorOnly > 0 && (
                    <button
                      type="button"
                      onClick={() => jumpToDevices('collectorOnly')}
                      style={{ ...badgeTones.warn, cursor: 'pointer', fontFamily: 'inherit' }}
                    >
                      {status.reconciliation.collectorOnly} collector-only
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ color: '#64748b' }}>Drift:</span>
                  <button
                    type="button"
                    onClick={() => jumpToDevices('drift')}
                    style={{
                      ...(status.reconciliation.serialMismatch > 0 ? badgeTones.warn : badgeTones.neutral),
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {status.reconciliation.serialMismatch} serial mismatch
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpToDevices('drift')}
                    style={{
                      ...(status.reconciliation.modelDrift > 0 ? badgeTones.warn : badgeTones.neutral),
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {status.reconciliation.modelDrift} model drift
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpToDevices('drift')}
                    style={{
                      ...(status.reconciliation.recentlyRebooted > 0 ? badgeTones.cyan : badgeTones.neutral),
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {status.reconciliation.recentlyRebooted} rebooted &lt;24h
                  </button>
                </div>
              </div>
            )}

            {/* Tabbed Panel */}
            <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 8, overflow: 'hidden' }}>
              <div
                role="tablist"
                className="net3d-scroll-strip"
                style={{ display: 'flex', background: '#f8fafc', borderBottom: '1px solid #cbd5e1', overflowX: 'auto' }}
              >
                {(
                  [
                    ['live', `Device Metrics (${status.activeFamilies.length})`],
                    ['devices', `Per-Device (${status.deviceCount ?? status.devices.length})`],
                    ...(status.collector.configured
                      ? ([
                          [
                            'reliability',
                            `Link Reliability${reliability ? ` (${reliability.fleet.linkCount})` : ''}`,
                          ],
                        ] as Array<[StatusTab, string]>)
                      : []),
                    ['events', `Recent Events (${status.recentEvents.length})`],
                    [
                      'registry',
                      `Metric Registry (${status.semanticMetrics.length || status.promFamilies.length})`,
                    ],
                  ] as Array<[StatusTab, string]>
                ).map(([id, label]) => {
                  const active = effectiveTab === id
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => selectTab(id)}
                      style={{
                        border: 0,
                        borderBottom: `2px solid ${active ? theme.hud.accent : 'transparent'}`,
                        background: active ? '#ffffff' : '#f8fafc',
                        color: active ? '#0f172a' : '#64748b',
                        fontFamily: 'inherit',
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: '8px 12px',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>

              <div style={{ padding: 12 }}>
                {/* TAB 1: LIVE DEVICE METRICS */}
                {effectiveTab === 'live' && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: 8, marginBottom: 10 }}>
                      {status.rollups.interfaces && (() => {
                        const r = status.rollups.interfaces
                        const dom = domainByName.get('interface')
                        const hasIssue = r.lagDegraded > 0 || r.activeErrorPorts > 0 || r.stalePorts > 0
                        const utilPct =
                          r.totalCapacityBps > 0
                            ? (((r.rxBps + r.txBps) / 2 / r.totalCapacityBps) * 100).toFixed(1)
                            : null
                        const livePct = r.totalPorts > 0 ? ((r.totalPorts - r.stalePorts) / r.totalPorts) * 100 : 100
                        const stalePct = r.totalPorts > 0 ? (r.stalePorts / r.totalPorts) * 100 : 0
                        return (
                          <MetricCard
                            title="Interfaces"
                            railColor={r.lagDegraded > 0 ? theme.alert.down : hasIssue ? theme.alert.warn : theme.cable.up}
                            dotColor={hasIssue ? theme.alert.warn : theme.cable.up}
                            badge={
                              <span style={dom && dom.live < dom.total ? badgeTones.warn : badgeTones.ok}>
                                {dom ? `${dom.live}/${dom.total} live` : `${r.totalPorts} ports`}
                              </span>
                            }
                            headlineLeft={
                              <>
                                {r.totalPorts.toLocaleString('en-US')}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>ports</span>
                              </>
                            }
                            headlineRight={
                              <span style={{ color: theme.hud.accentText }}>
                                ↓ {formatTrafficCompact(r.rxBps)} · ↑ {formatTrafficCompact(r.txBps)}{' '}
                                <span style={{ color: '#64748b', fontWeight: 400 }}>
                                  ({formatRateCompact(r.rxPps + r.txPps, ' pps')})
                                </span>
                              </span>
                            }
                            bar={<HealthBar livePct={livePct} stalePct={stalePct} />}
                            stats={[
                              { label: 'Oper UP', value: <span style={{ color: '#15803d' }}>{r.operUp.toLocaleString('en-US')}</span> },
                              { label: 'Not UP / Shut', value: <span style={{ color: '#64748b' }}>{r.notUp.toLocaleString('en-US')}</span> },
                              {
                                label: 'LAGs',
                                value: (
                                  <>
                                    {r.lagTotal.toLocaleString('en-US')}
                                    {r.lagDegraded > 0 && (
                                      <> (<span style={{ color: theme.alert.down }}>{r.lagDegraded} deg</span>)</>
                                    )}
                                  </>
                                ),
                              },
                              {
                                label: 'Active Err/FCS',
                                value: (
                                  <span style={{ color: r.activeErrorPorts > 0 ? theme.alert.errorDark : '#15803d' }}>
                                    {r.activeErrorPorts} ports
                                  </span>
                                ),
                              },
                            ]}
                            footerLeft={`${utilPct !== null ? `${utilPct}% fleet util · ` : ''}${r.stalePorts} stale · ${formatDomainCount(['interface'], r.promSeriesCount)}`}
                            drillLabel="Devices →"
                            onDrill={() => jumpToDevices('all')}
                          />
                        )
                      })()}

                      {status.rollups.bgp && (() => {
                        const r = status.rollups.bgp
                        const estPct = r.totalPeers > 0 ? (r.established / r.totalPeers) * 100 : 100
                        const downPct = r.totalPeers > 0 ? (r.down / r.totalPeers) * 100 : 0
                        return (
                          <MetricCard
                            title="BGP"
                            railColor={r.scrubActiveCount > 0 || r.down > 0 ? theme.alert.warn : theme.cable.up}
                            dotColor={r.down > 0 ? theme.alert.warn : theme.cable.up}
                            badge={<span style={badgeTones.ok}>{r.routers} routers</span>}
                            headlineLeft={
                              <>
                                {r.totalPeers.toLocaleString('en-US')}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>
                                  {r.externalPeers !== null ? `peers (${r.externalPeers} ext)` : 'peers'}
                                </span>
                              </>
                            }
                            headlineRight={
                              <span style={{ color: theme.hud.accentText }}>
                                {formatCountCompact(r.prefixesReceived)} rx · {formatCountCompact(r.prefixesInstalled)} inst
                              </span>
                            }
                            bar={<HealthBar livePct={estPct} errPct={downPct} />}
                            stats={[
                              { label: 'Established', value: <span style={{ color: '#15803d' }}>{r.established}</span> },
                              { label: 'Down / Idle', value: <span style={{ color: r.down > 0 ? theme.alert.down : '#15803d' }}>{r.down}</span> },
                              {
                                label: 'DDoS Scrub',
                                value: (
                                  <span style={{ color: r.scrubActiveCount > 0 ? theme.alert.errorDark : '#15803d' }}>
                                    {r.scrubActiveCount} active
                                  </span>
                                ),
                              },
                              {
                                label: 'Notif / Queues',
                                value: (
                                  <>
                                    {r.notificationsTotal} /{' '}
                                    <span
                                      style={{
                                        color:
                                          r.nonZeroQueues === null
                                            ? '#64748b'
                                            : r.nonZeroQueues > 0
                                              ? theme.alert.warnDark
                                              : '#15803d',
                                      }}
                                    >
                                      {r.nonZeroQueues ?? '—'}
                                    </span>
                                  </>
                                ),
                              },
                            ]}
                            footerLeft={`${r.routers} routers · ${formatDomainCount(['bgp'], r.promSeriesCount)}`}
                            drillLabel="BGP routers →"
                            onDrill={() => jumpToDevices('bgp')}
                          />
                        )
                      })()}

                      {status.rollups.lldp && (() => {
                        const r = status.rollups.lldp
                        const dom = domainByName.get('lldp')
                        const livePct = dom && dom.total > 0 ? (dom.live / dom.total) * 100 : 100
                        const stalePct = dom && dom.total > 0 ? (dom.stale / dom.total) * 100 : 0
                        return (
                          <MetricCard
                            title="LLDP"
                            railColor={r.unstableNeighbors > 0 || (dom && dom.stale > 0) ? theme.alert.warn : theme.cable.up}
                            dotColor={r.unstableNeighbors > 0 ? theme.alert.warn : theme.cable.up}
                            badge={
                              <span style={dom && dom.stale > 0 ? badgeTones.warn : badgeTones.ok}>
                                {dom ? `${dom.live}/${dom.total} live` : `${r.devicesReporting} dev`}
                              </span>
                            }
                            headlineLeft={
                              <>
                                {r.neighborsPresent.toLocaleString('en-US')}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>neighbors</span>
                              </>
                            }
                            headlineRight={`${r.confirmedLinks.toLocaleString('en-US')} confirmed links`}
                            bar={<HealthBar livePct={livePct} stalePct={stalePct} />}
                            stats={[
                              { label: 'Confirmed', value: <span style={{ color: '#15803d' }}>{r.confirmedLinks}</span> },
                              { label: 'Unconfirmed', value: r.unconfirmedLinks },
                              {
                                label: 'Unstable/Flap',
                                value: (
                                  <span style={{ color: r.unstableNeighbors > 0 ? theme.alert.warnDark : '#15803d' }}>
                                    {r.unstableNeighbors} ports
                                  </span>
                                ),
                              },
                              { label: 'External', value: r.externalLinks },
                            ]}
                            footerLeft={formatDomainCount(['lldp'], r.promSeriesCount)}
                            drillLabel="Devices →"
                            onDrill={() => jumpToDevices('all')}
                          />
                        )
                      })()}

                      {status.rollups.optics && (() => {
                        const r = status.rollups.optics
                        const dom = domainByName.get('optics')
                        const hasCrit = r.rxLos > 0 || r.txFault > 0 || r.domAlarms > 0 || r.fecUncorrectablePorts > 0
                        return (
                          <MetricCard
                            title="Optics & DOM"
                            railColor={hasCrit ? theme.alert.down : r.domWarnings > 0 ? theme.alert.warn : theme.cable.up}
                            dotColor={hasCrit ? theme.alert.down : r.domWarnings > 0 ? theme.alert.warn : theme.cable.up}
                            badge={
                              <span style={hasCrit ? badgeTones.err : badgeTones.ok}>
                                {dom ? `${dom.live}/${dom.total} live` : `${r.devicesReporting} dev`}
                              </span>
                            }
                            headlineLeft={
                              <>
                                {r.transceiversPresent.toLocaleString('en-US')}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>optics</span>
                              </>
                            }
                            headlineRight={`${r.maxTempC !== null ? `max ${r.maxTempC.toFixed(1)} °C · ` : ''}${r.fecUncorrectablePorts} FEC`}
                            bar={<HealthBar livePct={hasCrit ? 96 : 100} errPct={hasCrit ? 4 : 0} />}
                            stats={[
                              { label: 'RX LOS', value: <span style={{ color: r.rxLos > 0 ? theme.alert.down : '#15803d' }}>{r.rxLos}</span> },
                              { label: 'TX Fault', value: <span style={{ color: r.txFault > 0 ? theme.alert.down : '#15803d' }}>{r.txFault}</span> },
                              { label: 'DOM Alarms', value: <span style={{ color: r.domAlarms > 0 ? theme.alert.down : '#15803d' }}>{r.domAlarms}</span> },
                              { label: 'DOM Warnings', value: <span style={{ color: r.domWarnings > 0 ? theme.alert.warnDark : '#15803d' }}>{r.domWarnings}</span> },
                            ]}
                            footerLeft={formatDomainCount(['optics'], r.promSeriesCount)}
                            drillLabel="Optics alm →"
                            onDrill={() => jumpToDevices('optics')}
                          />
                        )
                      })()}

                      {(status.rollups.isis || status.rollups.ospf) && (() => {
                        const isis = status.rollups.isis
                        const ospf = status.rollups.ospf
                        const totalAdj = (isis?.adjacenciesTotal ?? 0) + (ospf?.adjacenciesTotal ?? 0)
                        const upAdj = (isis?.adjacenciesUp ?? 0) + (ospf?.adjacenciesUp ?? 0)
                        const downAdj = (isis?.adjacenciesDown ?? 0) + (ospf?.adjacenciesDown ?? 0)
                        const upPct = totalAdj > 0 ? (upAdj / totalAdj) * 100 : 100
                        return (
                          <MetricCard
                            title="IS-IS / OSPF / LSDB"
                            railColor={downAdj > 0 ? theme.alert.warn : theme.cable.up}
                            dotColor={downAdj > 0 ? theme.alert.down : theme.cable.up}
                            badge={<span style={downAdj > 0 ? badgeTones.warn : badgeTones.ok}>{upAdj}/{totalAdj} up</span>}
                            headlineLeft={
                              <>
                                {totalAdj.toLocaleString('en-US')}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>IGP adj</span>
                              </>
                            }
                            headlineRight={
                              isis ? `${isis.lsdbNodes} nodes · ${isis.lsdbLinks} links` : `${ospf?.devicesReporting ?? 0} OSPF routers`
                            }
                            bar={<HealthBar livePct={upPct} errPct={100 - upPct} />}
                            stats={[
                              {
                                label: 'IS-IS UP',
                                value: isis ? (
                                  <span style={{ color: isis.adjacenciesDown > 0 ? theme.alert.warnDark : '#15803d' }}>
                                    {isis.adjacenciesUp} / {isis.adjacenciesTotal}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                              {
                                label: 'OSPF FULL',
                                value: ospf ? (
                                  <span style={{ color: ospf.adjacenciesDown > 0 ? theme.alert.warnDark : '#15803d' }}>
                                    {ospf.adjacenciesUp} / {ospf.adjacenciesTotal}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                              {
                                label: 'LSDB Sources',
                                value: isis ? `${isis.lsdbSourcesLive} / ${isis.lsdbSourcesTotal} live` : '—',
                              },
                              { label: 'SR Node-SIDs', value: isis ? isis.srNodeSids : '—' },
                            ]}
                            footerLeft="Junos/EVO/EOS IS-IS · IOS-XR/EOS OSPF"
                            drillLabel="IGP routers →"
                            onDrill={() => jumpToDevices('igp')}
                          />
                        )
                      })()}

                      {status.rollups.bfd && (() => {
                        const r = status.rollups.bfd
                        const upPct = r.sessionsTotal > 0 ? (r.sessionsUp / r.sessionsTotal) * 100 : 100
                        return (
                          <MetricCard
                            title="BFD Sessions"
                            railColor={r.sessionsDown > 0 ? theme.alert.warn : theme.cable.up}
                            dotColor={r.sessionsDown > 0 ? theme.alert.warn : theme.cable.up}
                            badge={<span style={r.sessionsDown > 0 ? badgeTones.warn : badgeTones.ok}>{r.devicesReporting} devices</span>}
                            headlineLeft={
                              <>
                                {r.sessionsTotal.toLocaleString('en-US')}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>sessions</span>
                              </>
                            }
                            headlineRight={`${r.failureTransitionsTotal} fail trans.`}
                            bar={<HealthBar livePct={upPct} errPct={100 - upPct} />}
                            stats={[
                              { label: 'BFD UP', value: <span style={{ color: '#15803d' }}>{r.sessionsUp}</span> },
                              { label: 'BFD DOWN', value: <span style={{ color: r.sessionsDown > 0 ? theme.alert.down : '#15803d' }}>{r.sessionsDown}</span> },
                              { label: 'Admin Down', value: r.sessionsAdminDown },
                              { label: 'Fail Trans.', value: r.failureTransitionsTotal },
                            ]}
                            footerLeft={formatDomainCount(['bfd'], r.promSeriesCount)}
                            drillLabel="BFD devices →"
                            onDrill={() => jumpToDevices('igp')}
                          />
                        )
                      })()}

                      {status.rollups.hardware && (() => {
                        const r = status.rollups.hardware
                        const faults = r.psuFaults + r.fanFaults + r.tempAlarms
                        return (
                          <MetricCard
                            title="Hardware & Power"
                            railColor={faults > 0 ? theme.alert.down : theme.cable.up}
                            dotColor={faults > 0 ? theme.alert.down : theme.cable.up}
                            badge={<span style={faults > 0 ? badgeTones.err : badgeTones.ok}>{r.devicesReporting} devices</span>}
                            headlineLeft={
                              <>
                                {formatWatts(r.totalPowerW)}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>live gNMI</span>
                              </>
                            }
                            headlineRight={r.maxTempC !== null ? `peak ${Math.round(r.maxTempC)} °C` : '—'}
                            bar={<HealthBar livePct={faults > 0 ? 96 : 100} errPct={faults > 0 ? 4 : 0} />}
                            stats={[
                              { label: 'PSU Faults', value: <span style={{ color: r.psuFaults > 0 ? theme.alert.down : '#15803d' }}>{r.psuFaults}</span> },
                              { label: 'Fan Faults', value: <span style={{ color: r.fanFaults > 0 ? theme.alert.down : '#15803d' }}>{r.fanFaults}</span> },
                              { label: 'Temp Alarms', value: <span style={{ color: r.tempAlarms > 0 ? theme.alert.down : '#15803d' }}>{r.tempAlarms}</span> },
                              { label: 'Sensors', value: (r.psuCount + r.fanCount + r.tempSensorCount).toLocaleString('en-US') },
                            ]}
                            footerLeft={formatDomainCount(['hardware'], r.promSeriesCount)}
                            drillLabel="Faults →"
                            onDrill={() => jumpToDevices('faults')}
                          />
                        )
                      })()}

                      {hasHealth && (() => {
                        const res = status.rollups.resources
                        const alm = status.rollups.alarms
                        const ntp = status.rollups.ntp
                        const seriesSum = (res?.promSeriesCount ?? 0) + (alm?.promSeriesCount ?? 0) + (ntp?.promSeriesCount ?? 0)
                        const hasAlert = (alm?.critical ?? 0) > 0 || (alm?.major ?? 0) > 0 || (ntp?.unsynced ?? 0) > 0
                        return (
                          <MetricCard
                            title="CPU / Mem / Alarms / NTP"
                            railColor={hasAlert ? theme.alert.warn : theme.hud.accent}
                            dotColor={hasAlert ? theme.alert.warn : theme.cable.up}
                            badge={<span style={badgeTones.cyan}>Health</span>}
                            headlineLeft={
                              <>
                                {res?.avgCpuPct !== null && res?.avgCpuPct !== undefined ? `${res.avgCpuPct}%` : '—'}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>CPU</span> ·{' '}
                                {res?.avgMemoryPct !== null && res?.avgMemoryPct !== undefined ? `${res.avgMemoryPct}%` : '—'}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>mem</span>
                              </>
                            }
                            headlineRight={alm ? `${alm.activeTotal} active alm` : '— alm'}
                            bar={<HealthBar livePct={hasAlert ? 95 : 100} stalePct={hasAlert ? 5 : 0} />}
                            stats={[
                              { label: 'Peak CPU', value: res?.maxCpuPct != null ? `${Math.round(res.maxCpuPct)}%` : '—' },
                              { label: 'Peak Mem', value: res?.maxMemoryPct != null ? `${Math.round(res.maxMemoryPct)}%` : '—' },
                              {
                                label: 'NTP Synced',
                                value: ntp ? (
                                  <span style={{ color: ntp.unsynced > 0 ? theme.alert.warnDark : '#15803d' }}>
                                    {ntp.synced} / {ntp.synced + ntp.unsynced}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                              {
                                label: 'Max Skew',
                                value:
                                  ntp?.maxClockSkewMs != null
                                    ? `${Math.round(ntp.maxClockSkewMs)} ms`
                                    : ntp?.maxOffsetMs != null
                                      ? `${ntp.maxOffsetMs} ms`
                                      : '—',
                              },
                            ]}
                            footerLeft={`${formatDomainCount(['resources', 'alarms', 'ntp'], seriesSum)} · auto-hidden on older nsx`}
                            drillLabel="Devices →"
                            onDrill={() => jumpToDevices('all')}
                          />
                        )
                      })()}

                      {hasDataPlane && (() => {
                        const qos = status.rollups.qos ?? null
                        const pipe = status.rollups.pipeline ?? null
                        const fwd = status.rollups.forwarding ?? null
                        const seriesSum =
                          (qos?.promSeriesCount ?? 0) + (pipe?.promSeriesCount ?? 0) + (fwd?.promSeriesCount ?? 0)
                        const hasCrit =
                          (qos?.pfcWatchdogDevices ?? 0) > 0 ||
                          (pipe?.devicesWithErrors ?? 0) > 0 ||
                          (pipe?.maxResourceUtilizationPct ?? 0) >= PIPELINE_UTIL_CRIT_PCT ||
                          (fwd?.desyncedDevices ?? 0) > 0
                        const hasWarn =
                          !hasCrit &&
                          ((qos?.totalDroppedPps ?? 0) > 0 ||
                            (pipe?.maxResourceUtilizationPct ?? 0) >= PIPELINE_UTIL_WARN_PCT ||
                            (fwd?.fibAnomaliesTotal ?? 0) > 0)
                        return (
                          <MetricCard
                            title="QoS / Pipeline / Forwarding"
                            railColor={hasCrit ? theme.alert.down : hasWarn ? theme.alert.warn : theme.hud.accent}
                            dotColor={hasCrit ? theme.alert.down : hasWarn ? theme.alert.warn : theme.cable.up}
                            badge={<span style={badgeTones.cyan}>Data plane</span>}
                            headlineLeft={
                              <>
                                {fwd ? fwd.vrfCountTotal.toLocaleString('en-US') : '—'}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>VRFs</span> ·{' '}
                                {qos ? qos.queuesTotal.toLocaleString('en-US') : '—'}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>queues</span>
                              </>
                            }
                            headlineRight={
                              pipe?.maxResourceUtilizationPct != null
                                ? `peak ${pipe.maxResourceUtilizationPct.toFixed(1)}% ASIC`
                                : '— ASIC'
                            }
                            bar={
                              <HealthBar
                                livePct={hasCrit ? 90 : hasWarn ? 95 : 100}
                                errPct={hasCrit ? 10 : 0}
                                stalePct={hasWarn ? 5 : 0}
                              />
                            }
                            stats={[
                              {
                                label: 'QoS Drops',
                                value: qos ? (
                                  <span
                                    style={{
                                      color:
                                        qos.pfcWatchdogDevices > 0
                                          ? theme.alert.down
                                          : (qos.totalDroppedPps ?? 0) > 0
                                            ? theme.alert.warnDark
                                            : '#15803d',
                                    }}
                                  >
                                    {qos.totalDroppedPps != null
                                      ? formatDecimalRate(qos.totalDroppedPps, ' pps')
                                      : '—'}
                                    {qos.pfcWatchdogDevices > 0 ? ` · ${qos.pfcWatchdogDevices} WD` : ''}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                              {
                                label: 'ASIC Drop / Err',
                                value: pipe ? (
                                  <span style={{ color: pipe.devicesWithErrors > 0 ? theme.alert.down : '#1e293b' }}>
                                    {pipe.totalDropRate != null ? formatDecimalRate(pipe.totalDropRate, '/s') : '—'}
                                    {pipe.devicesWithErrors > 0 ? ` · ${pipe.devicesWithErrors} err` : ''}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                              {
                                label: 'Peak Table Util',
                                value:
                                  pipe?.maxResourceUtilizationPct != null ? (
                                    <span
                                      style={{
                                        color:
                                          pipe.maxResourceUtilizationPct >= PIPELINE_UTIL_CRIT_PCT
                                            ? theme.alert.down
                                            : pipe.maxResourceUtilizationPct >= PIPELINE_UTIL_WARN_PCT
                                              ? theme.alert.warnDark
                                              : '#15803d',
                                      }}
                                    >
                                      {`${pipe.maxResourceUtilizationPct.toFixed(1)}%`}
                                    </span>
                                  ) : (
                                    '—'
                                  ),
                              },
                              {
                                label: 'FIB Sync / Anom',
                                value: fwd ? (
                                  <span
                                    style={{
                                      color:
                                        fwd.desyncedDevices > 0
                                          ? theme.alert.down
                                          : fwd.fibAnomaliesTotal > 0
                                            ? theme.alert.warnDark
                                            : '#15803d',
                                    }}
                                  >
                                    {fwd.desyncedDevices > 0 || fwd.fibAnomaliesTotal > 0
                                      ? `${fwd.desyncedDevices} desync · ${fwd.fibAnomaliesTotal} anom`
                                      : fwd.totalIpv4Entries != null
                                        ? `${formatCountCompact(fwd.totalIpv4Entries)} v4`
                                        : `${fwd.devicesReporting} dev`}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                            ]}
                            footerLeft={`${formatDomainCount(['qos', 'pipeline', 'forwarding'], seriesSum)} · opt-in`}
                            drillLabel="Devices →"
                            onDrill={() => jumpToDevices('all')}
                          />
                        )
                      })()}

                      {hasFabric && (() => {
                        const evpn = status.rollups.evpn ?? null
                        const vxlan = status.rollups.vxlan ?? null
                        const seriesSum = (evpn?.promSeriesCount ?? 0) + (vxlan?.promSeriesCount ?? 0)
                        const hasCrit =
                          (evpn?.esiDown ?? 0) > 0 || (vxlan?.tunnelsDown ?? 0) > 0 || (vxlan?.vniDown ?? 0) > 0
                        const totalTun = vxlan ? vxlan.tunnelsUp + vxlan.tunnelsDown : 0
                        const upPct =
                          totalTun > 0 && (vxlan?.tunnelsDown ?? 0) > 0
                            ? (vxlan!.tunnelsUp / totalTun) * 100
                            : hasCrit
                              ? 90
                              : 100
                        const vniSource = vxlan ?? evpn
                        const l2 = vniSource ? vniSource.l2VniTotal : null
                        const l3 = vniSource ? vniSource.l3VniTotal : null
                        const switchesReporting = Math.max(evpn?.devicesReporting ?? 0, vxlan?.devicesReporting ?? 0)
                        return (
                          <MetricCard
                            title="EVPN / VXLAN"
                            railColor={hasCrit ? theme.alert.down : theme.hud.accent}
                            dotColor={hasCrit ? theme.alert.down : theme.cable.up}
                            badge={
                              <span style={hasCrit ? badgeTones.err : badgeTones.cyan}>
                                {`${switchesReporting} switches`}
                              </span>
                            }
                            headlineLeft={
                              <>
                                {evpn ? evpn.eviTotal.toLocaleString('en-US') : '—'}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>EVIs</span> ·{' '}
                                {vniSource ? (vniSource.l2VniTotal + vniSource.l3VniTotal).toLocaleString('en-US') : '—'}{' '}
                                <span style={{ fontSize: 10, color: '#64748b', fontWeight: 400 }}>VNIs</span>
                              </>
                            }
                            headlineRight={
                              vxlan
                                ? `${vxlan.tunnelsUp}/${vxlan.tunnelsUp + vxlan.tunnelsDown} VXLAN up`
                                : `${evpn?.esiTotal ?? 0} ESIs`
                            }
                            bar={<HealthBar livePct={upPct} errPct={100 - upPct} />}
                            stats={[
                              {
                                label: 'L2 / L3 VNIs',
                                value: l2 !== null && l3 !== null ? `${l2} / ${l3}` : '—',
                              },
                              {
                                label: 'Tunnels / VNI Down',
                                value: vxlan ? (
                                  <span
                                    style={{
                                      color:
                                        vxlan.tunnelsDown > 0 || vxlan.vniDown > 0 ? theme.alert.down : '#15803d',
                                    }}
                                  >
                                    {`${vxlan.tunnelsDown} tun · ${vxlan.vniDown} VNI`}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                              {
                                label: 'ESIs (Down)',
                                value: evpn ? (
                                  <span style={{ color: evpn.esiDown > 0 ? theme.alert.down : '#15803d' }}>
                                    {`${evpn.esiTotal} (${evpn.esiDown} down)`}
                                  </span>
                                ) : (
                                  '—'
                                ),
                              },
                              {
                                label: 'Max Remote VTEPs',
                                value: vxlan ? vxlan.remoteVtepsMax : '—',
                              },
                            ]}
                            footerLeft={`${formatDomainCount(['evpn', 'vxlan'], seriesSum)} · opt-in EOS fabric`}
                            drillLabel="Fabric →"
                            onDrill={() => jumpToDevices('fabric')}
                          />
                        )
                      })()}
                    </div>

                    {/* Platform Telemetry Table */}
                    {status.platforms.length > 0 && (
                      <div style={{ width: '100%', overflowX: 'auto', border: '1px solid #cbd5e1', borderRadius: 6, marginBottom: 8 }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10, background: '#ffffff' }}>
                          <thead>
                            <tr>
                              <th style={thStyle}>Platform</th>
                              <th style={{ ...thStyle, textAlign: 'right' }}>Dev</th>
                              <th style={{ ...thStyle, textAlign: 'right' }}>Live</th>
                              <th style={{ ...thStyle, textAlign: 'right' }}>Stale</th>
                              <th style={thStyle}>Collected Domains</th>
                            </tr>
                          </thead>
                          <tbody>
                            {status.platforms.map((p) => (
                              <tr key={p.platform}>
                                <td style={tdStyle}><strong>{p.platform}</strong></td>
                                <td style={{ ...tdStyle, textAlign: 'right' }}>{p.devicesTotal}</td>
                                <td style={{ ...tdStyle, textAlign: 'right', color: '#15803d' }}>{p.live}</td>
                                <td style={{ ...tdStyle, textAlign: 'right', color: p.stale > 0 ? theme.alert.warnDark : '#64748b' }}>
                                  {p.stale}
                                </td>
                                <td style={{ ...tdStyle, color: '#64748b', whiteSpace: 'normal' }}>{p.domains.join(', ') || '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Non-gNMI Sources Strip */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: 6 }}>
                      {status.nonGnmiSources.map((src) => (
                        <div key={src.id} style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 6, padding: '7px 9px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, fontWeight: 700, fontSize: 10.5, color: '#0f172a' }}>
                            <span>{src.label}</span>
                            <span style={src.active ? badgeTones.ok : badgeTones.neutral}>
                              {src.active ? 'active' : 'off'}
                            </span>
                          </div>
                          <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 2 }}>{src.detail}</div>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {/* TAB 2: PER-DEVICE TABLE */}
                {effectiveTab === 'devices' && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
                      <input
                        type="text"
                        className="net3d-mobile-input"
                        value={devSearch}
                        onChange={(e) => setDevSearch(e.target.value)}
                        placeholder="Filter device, site, platform, error…"
                        aria-label="Filter devices"
                        style={{
                          flex: 1,
                          minWidth: 'min(160px, 100%)',
                          padding: '5px 9px',
                          border: '1px solid #cbd5e1',
                          borderRadius: 6,
                          background: '#ffffff',
                          color: '#1e293b',
                          fontFamily: 'inherit',
                          fontSize: 11,
                          boxSizing: 'border-box',
                        }}
                      />
                      {(
                        [
                          ['all', 'All'],
                          ['issues', 'Issues'],
                          ['bgp', 'BGP'],
                          ['igp', 'IGP/BFD'],
                          ...(hasFabricRows ? ([['fabric', 'EVPN/VXLAN']] as const) : []),
                          ['optics', 'Optics'],
                          ['faults', 'HW/Alm'],
                          ['drift', 'Drift'],
                          ['collectorOnly', 'No SoT'],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setDevFilter(id)}
                          style={chipBtnStyle(devFilter === id)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div
                      ref={devScrollRef}
                      onScroll={(e) => {
                        const el = e.currentTarget
                        setDevScrollTop(el.scrollTop)
                        if (el.clientHeight > 0 && el.clientHeight !== devViewportHeight) {
                          setDevViewportHeight(el.clientHeight)
                        }
                      }}
                      style={{
                        width: '100%',
                        overflowX: 'auto',
                        overflowY: 'auto',
                        maxHeight: DEVICE_VIEWPORT_HEIGHT_PX,
                        border: '1px solid #cbd5e1',
                        borderRadius: 6,
                      }}
                    >
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10, background: '#ffffff' }}>
                        <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                          <tr>
                            <th style={thStyle}>Device / Site</th>
                            <th style={thStyle}>Platform</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>Ifaces</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>Traffic</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>BGP</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>LLDP</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>Optics</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>IGP/BFD</th>
                            {hasFabricRows && <th style={{ ...thStyle, textAlign: 'right' }}>Fabric</th>}
                            <th style={{ ...thStyle, textAlign: 'right' }}>{hasHealth ? 'HW / CPU' : 'HW'}</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>Reconn</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredDevices.length === 0 ? (
                            <tr>
                              <td colSpan={devColSpan} style={{ ...tdStyle, textAlign: 'center', color: '#64748b', padding: 14 }}>
                                {status.devices.length === 0 && (status.deviceCount ?? 0) > 0 && isFetching
                                  ? 'Loading devices…'
                                  : 'No matching devices'}
                              </td>
                            </tr>
                          ) : (
                            <>
                              {deviceWindow.topSpacerPx > 0 && (
                                <tr aria-hidden="true">
                                  <td colSpan={devColSpan} style={{ height: deviceWindow.topSpacerPx, padding: 0, border: 0 }} />
                                </tr>
                              )}
                              {visibleDevices.map((d) => {
                                const errTip =
                                  Object.entries(d.domains)
                                    .filter(([, dm]) => dm.lastError || dm.state.toUpperCase() !== 'LIVE')
                                    .map(([k, dm]) => `${k}: ${dm.lastError ?? dm.state}`)
                                    .join(' | ') || 'All configured streams LIVE'
                                const igpParts: string[] = []
                                if (d.isisTotal !== null) igpParts.push(`ISIS ${d.isisUp}/${d.isisTotal}`)
                                if (d.ospfTotal !== null) igpParts.push(`OSPF ${d.ospfUp}/${d.ospfTotal}`)
                                if (d.bfdTotal !== null) igpParts.push(`BFD ${d.bfdUp}/${d.bfdTotal}`)
                                const hwParts: string[] = []
                                if (d.powerW !== null) hwParts.push(`${Math.round(d.powerW)}W`)
                                if (d.maxTempC !== null) hwParts.push(`${Math.round(d.maxTempC)}°C`)
                                if (hasHealth && d.cpuPct !== null) hwParts.push(`${Math.round(d.cpuPct)}%`)

                                return (
                                  <tr key={d.name} data-device-row="1" title={errTip} style={{ height: DEVICE_ROW_HEIGHT_PX }}>
                                  <td style={tdStyle}>
                                    <Dot color={d.state === 'live' ? theme.cable.up : theme.alert.warn} />{' '}
                                    {onFocusDevice && d.inSot ? (
                                      <button
                                        type="button"
                                        onClick={() => onFocusDevice(d.name)}
                                        style={{
                                          background: 'none',
                                          border: 'none',
                                          padding: 0,
                                          color: theme.hud.accentText,
                                          fontFamily: 'inherit',
                                          fontSize: 'inherit',
                                          fontWeight: 700,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        {d.name}
                                      </button>
                                    ) : (
                                      <strong>{d.name}</strong>
                                    )}{' '}
                                    <span style={{ color: '#64748b' }}>{d.site ?? '(no SoT)'}</span>
                                    {d.hardwareFaults > 0 && (
                                      <span style={{ ...badgeTones.errSolid, marginLeft: 4, fontSize: 8.5, padding: '0 4px' }}>HW</span>
                                    )}
                                    {d.activeAlarms > 0 && (
                                      <span style={{ ...badgeTones.orange, marginLeft: 4, fontSize: 8.5, padding: '0 4px' }}>ALM</span>
                                    )}
                                    {d.drift.map((tag) => (
                                      <span key={tag} style={{ ...badgeTones.warn, marginLeft: 3, fontSize: 8.5, padding: '0 4px' }}>
                                        {tag}
                                      </span>
                                    ))}
                                  </td>
                                  <td style={{ ...tdStyle, color: '#64748b' }}>
                                    {[d.platform, d.softwareVersion].filter(Boolean).join(' ') || '—'}
                                  </td>
                                  <td style={{ ...tdStyle, textAlign: 'right' }}>
                                    {d.ifTotal !== null ? (
                                      <>
                                        <strong>{d.ifOperUp}</strong>
                                        <span style={{ color: '#64748b' }}>/{d.ifTotal}</span>
                                      </>
                                    ) : (
                                      <span style={{ color: '#94a3b8' }}>—</span>
                                    )}
                                  </td>
                                  <td style={{ ...tdStyle, textAlign: 'right', color: theme.hud.accentText }}>
                                    {formatTrafficCompact(d.trafficBps)}
                                  </td>
                                  <td style={{ ...tdStyle, textAlign: 'right' }}>
                                    {d.bgpTotal === null ? (
                                      <span style={{ color: '#94a3b8' }}>—</span>
                                    ) : (
                                      <>
                                        <span style={{ color: (d.bgpEstablished ?? 0) < d.bgpTotal ? theme.alert.down : '#15803d' }}>
                                          {d.bgpEstablished}/{d.bgpTotal}
                                        </span>{' '}
                                        <span style={{ color: '#64748b' }}>{formatCountCompact(d.bgpPrefixesReceived)}</span>
                                      </>
                                    )}
                                  </td>
                                  <td style={{ ...tdStyle, textAlign: 'right' }}>
                                    {d.lldpNeighbors !== null ? d.lldpNeighbors : <span style={{ color: '#94a3b8' }}>—</span>}
                                  </td>
                                  <td style={{ ...tdStyle, textAlign: 'right' }}>
                                    {d.opticsPresent === null ? (
                                      <span style={{ color: '#94a3b8' }}>—</span>
                                    ) : (
                                      <>
                                        {d.opticsPresent}
                                        {d.opticsAlerts > 0 && (
                                          <span style={{ color: theme.alert.down }}> ({d.opticsAlerts}!)</span>
                                        )}
                                      </>
                                    )}
                                  </td>
                                  <td style={{ ...tdStyle, textAlign: 'right' }}>{igpParts.join(' · ') || '—'}</td>
                                  {hasFabricRows && (() => {
                                    const vxlanUpper = d.vxlanOperState?.trim().toUpperCase() || null
                                    const vxlanDown = vxlanUpper !== null && vxlanUpper !== 'UP'
                                    const vniDown = d.vxlanVniDown ?? 0
                                    const esiDown = d.evpnEsiDown ?? 0
                                    const hasFault = vxlanDown || vniDown > 0 || esiDown > 0
                                    return (
                                      <td style={{ ...tdStyle, textAlign: 'right' }}>
                                        {vxlanUpper !== null ? (
                                          <>
                                            <span style={{ color: hasFault ? theme.alert.down : '#15803d', fontWeight: hasFault ? 700 : 600 }}>
                                              {`VXLAN ${vxlanUpper}`}
                                            </span>
                                            {vniDown > 0 ? (
                                              <span style={{ color: theme.alert.down, fontWeight: 700 }}>{` · ${vniDown} VNI!`}</span>
                                            ) : d.vxlanVniCount != null ? (
                                              <span style={{ color: '#64748b' }}>{` · ${d.vxlanVniCount} VNI`}</span>
                                            ) : null}
                                            {esiDown > 0 && (
                                              <span style={{ color: theme.alert.down, fontWeight: 700 }}>{` · ${esiDown} ESI!`}</span>
                                            )}
                                          </>
                                        ) : d.vxlanVniCount != null ? (
                                          <>
                                            {vniDown > 0 ? (
                                              <span style={{ color: theme.alert.down, fontWeight: 700 }}>{`${vniDown} VNI down`}</span>
                                            ) : (
                                              <span>{`${d.vxlanVniCount} VNI`}</span>
                                            )}
                                            {esiDown > 0 && (
                                              <span style={{ color: theme.alert.down, fontWeight: 700 }}>{` · ${esiDown} ESI down`}</span>
                                            )}
                                          </>
                                        ) : esiDown > 0 ? (
                                          <span style={{ color: theme.alert.down, fontWeight: 700 }}>{`${esiDown} ESI down`}</span>
                                        ) : vniDown > 0 ? (
                                          <span style={{ color: theme.alert.down, fontWeight: 700 }}>{`${vniDown} VNI down`}</span>
                                        ) : d.evpnEviCount != null ? (
                                          <span>{`${d.evpnEviCount} EVI`}</span>
                                        ) : (
                                          <span style={{ color: '#94a3b8' }}>—</span>
                                        )}
                                      </td>
                                    )
                                  })()}
                                  <td style={{ ...tdStyle, textAlign: 'right', color: '#64748b' }}>{hwParts.join(' · ') || '—'}</td>
                                  <td
                                    style={{
                                      ...tdStyle,
                                      textAlign: 'right',
                                      color: d.reconnects >= 5 ? theme.alert.down : d.reconnects > 0 ? theme.alert.warnDark : '#94a3b8',
                                    }}
                                  >
                                    {d.reconnects}
                                  </td>
                                  </tr>
                                )
                              })}
                              {deviceWindow.bottomSpacerPx > 0 && (
                                <tr aria-hidden="true">
                                  <td colSpan={devColSpan} style={{ height: deviceWindow.bottomSpacerPx, padding: 0, border: 0 }} />
                                </tr>
                              )}
                            </>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}

                {/* TAB 2B: LINK RELIABILITY SCORECARD */}
                {effectiveTab === 'reliability' && status.collector.configured && (
                  <ReliabilityScorecardTab
                    reliability={reliability}
                    isLoading={reliabilityLoading}
                    window={reliabilityWindow}
                    onWindowChange={onReliabilityWindowChange}
                    onLocateLink={onLocateLink}
                  />
                )}

                {/* TAB 3: RECENT EVENTS */}
                {effectiveTab === 'events' && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
                      {['all', 'device', 'interface', 'bfd', 'hardware', 'lldp', 'alarm', 'ntp', 'qos', 'pipeline', 'forwarding', 'evpn', 'vxlan'].map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setEventFilter(t)}
                          style={chipBtnStyle(eventFilter === t)}
                        >
                          {t === 'all' ? `All (${status.recentEvents.length})` : t}
                        </button>
                      ))}
                    </div>
                    <div style={{ width: '100%', overflowX: 'auto', border: '1px solid #cbd5e1', borderRadius: 6 }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10, background: '#ffffff' }}>
                        <thead>
                          <tr>
                            <th style={thStyle}>Time</th>
                            <th style={thStyle}>Type</th>
                            <th style={thStyle}>Device</th>
                            <th style={thStyle}>Target</th>
                            <th style={thStyle}>Transition</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredEvents.length === 0 ? (
                            <tr>
                              <td colSpan={5} style={{ ...tdStyle, textAlign: 'center', color: '#64748b', padding: 14 }}>
                                No recent gNMI transition events
                              </td>
                            </tr>
                          ) : (
                            filteredEvents.map((ev) => (
                              <tr key={ev.seq}>
                                <td style={{ ...tdStyle, color: '#64748b' }}>{formatTimeOnly(ev.timestamp)}</td>
                                <td style={tdStyle}>
                                  <span style={{ ...badgeTones.neutral, fontSize: 9, padding: '0 5px' }}>{ev.type}</span>
                                </td>
                                <td style={tdStyle}><strong>{ev.device}</strong></td>
                                <td style={{ ...tdStyle, color: '#64748b' }}>{ev.interface ?? ev.domain ?? '—'}</td>
                                <td style={{ ...tdStyle, color: eventSeverityColor(ev), whiteSpace: 'normal' }}>
                                  {formatEventTransition(ev)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}

                {/* TAB 4: METRIC REGISTRY */}
                {effectiveTab === 'registry' && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                      <input
                        type="text"
                        className="net3d-mobile-input"
                        value={regSearch}
                        onChange={(e) => setRegSearch(e.target.value)}
                        placeholder="Filter metric name, domain, or description…"
                        aria-label="Filter metrics"
                        style={{
                          flex: 1,
                          minWidth: 'min(160px, 100%)',
                          padding: '5px 9px',
                          border: '1px solid #cbd5e1',
                          borderRadius: 6,
                          background: '#ffffff',
                          color: '#1e293b',
                          fontFamily: 'inherit',
                          fontSize: 11,
                          boxSizing: 'border-box',
                        }}
                      />
                      <span style={{ color: '#64748b', fontSize: 9.5 }}>
                        {status.semanticMetrics.length} semantic metrics ·{' '}
                        {isStatsSource && status.collector.totalEntities != null
                          ? `${status.collector.totalEntities.toLocaleString('en-US')} entities`
                          : status.collector.promTotalSeries !== null
                            ? `${status.collector.promTotalSeries.toLocaleString('en-US')} live series`
                            : 'series count unavailable'}
                      </span>
                    </div>
                    <div style={{ width: '100%', overflowX: 'auto', border: '1px solid #cbd5e1', borderRadius: 6 }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10, background: '#ffffff' }}>
                        <thead>
                          <tr>
                            <th style={thStyle}>Metric</th>
                            <th style={thStyle}>Domain</th>
                            <th style={thStyle}>Kind / Unit</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>Series</th>
                            <th style={thStyle}>Description</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredRegistry.length === 0 ? (
                            <tr>
                              <td colSpan={5} style={{ ...tdStyle, textAlign: 'center', color: '#64748b', padding: 14 }}>
                                No metrics available
                              </td>
                            </tr>
                          ) : (
                            filteredRegistry.map((m) => (
                              <tr key={m.name}>
                                <td style={tdStyle}><strong>{m.name}</strong></td>
                                <td style={tdStyle}>
                                  <span style={{ ...badgeTones.cyan, fontSize: 9, padding: '0 5px' }}>{m.domain}</span>
                                </td>
                                <td style={{ ...tdStyle, color: '#64748b' }}>
                                  {[m.kind, m.unit].filter(Boolean).join(' / ') || '—'}
                                </td>
                                <td style={{ ...tdStyle, textAlign: 'right' }}>
                                  {m.promSeriesCount !== null ? m.promSeriesCount.toLocaleString('en-US') : '—'}
                                </td>
                                <td style={{ ...tdStyle, color: '#64748b', whiteSpace: 'normal' }}>{m.description || '—'}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export const StatusPage = memo(StatusPageInner)
