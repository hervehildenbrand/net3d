import { memo, useEffect, useMemo, useState } from 'react'
import {
  countOutageFlapsInWindow,
  formatBgpTimestamp,
  formatDurationCompact,
  matchAlarmToWanOutage,
  outageDurationSeconds,
  summarizeMapAlarms,
  wanAlarmCategory,
  wanCategoryLabel,
  type MapAlarm,
  type MapAlarmKind,
  type MapAlarmSeverity,
  type WanOutageCategory,
  type WanOutageRecord,
  type WanOutagesResponse,
} from '@net3d/shared'
import { wanCategoryBadgeStyle } from '../lib/wanOutageView'
import { theme } from '../theme'
import { OpticPowerGauge } from './OpticPowerGauge'
import { TemperatureGauge } from './ThresholdGauge'

export type FeedState = 'ok' | 'loading' | 'error'

export interface TelemetryFeedStatus {
  circuits: FeedState
  bgp: FeedState
  topology: FeedState
  devices?: FeedState
  outages?: FeedState
  /** Readable names of the parts missing from feeds that did answer (missingTelemetryParts). */
  missingParts?: readonly string[]
}

export type AlarmFilter = 'all' | 'down' | 'crit' | 'warn' | 'device'

export interface TelemetryStatusBanner {
  mode: 'ok' | 'loading' | 'unreachable' | 'partial'
  label: string | null
}

export interface MapAlarmsPanelProps {
  alarms: readonly MapAlarm[]
  feedStatus: TelemetryFeedStatus
  open: boolean
  onToggleOpen: () => void
  focusedAlarmId: string | null
  onZoomAlarm: (alarm: MapAlarm) => void
  onInspectAlarm: (alarm: MapAlarm) => void
  wanOutages?: WanOutagesResponse
  onOpenDownDashboard?: () => void
  onZoomOutage?: (record: WanOutageRecord) => void
  onInspectOutage?: (record: WanOutageRecord) => void
  initialFilter?: AlarmFilter
  initialShowAdminDown?: boolean
  nowMs?: number
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}

const PART_LABELS: Record<string, string> = {
  devices: 'device list',
  hardware: 'device hardware',
  alarms: 'device alarms',
  resources: 'device CPU and memory',
  ntp: 'NTP',
  qos: 'QoS drops',
  pipeline: 'packet pipeline',
  forwarding: 'forwarding tables',
  bgp: 'device BGP sessions',
  evpn: 'EVPN',
  vxlan: 'VXLAN',
  bfd: 'BFD',
  optics: 'optics',
  links: 'LLDP links',
  isis: 'IS-IS adjacencies',
  lsdb: 'IS-IS database',
  ospf: 'OSPF adjacencies',
}

/** Readable, unique names of everything the given answers list as `unavailable`. */
export function missingTelemetryParts(...answers: (readonly string[] | undefined)[]): string[] {
  return [...new Set(answers.flatMap((parts) => parts ?? []))].map((part) => PART_LABELS[part] ?? part)
}

/** Derive honest feed health banner so outages/initial loads never masquerade as "All clear". */
export function deriveTelemetryStatusBanner(feedStatus: TelemetryFeedStatus): TelemetryStatusBanner {
  const entries: Array<[string, FeedState]> = [
    ['circuits', feedStatus.circuits],
    ['bgp', feedStatus.bgp],
    ['topology', feedStatus.topology],
    ...(feedStatus.devices !== undefined ? ([['devices', feedStatus.devices]] as Array<[string, FeedState]>) : []),
    ...(feedStatus.outages !== undefined ? ([['outages', feedStatus.outages]] as Array<[string, FeedState]>) : []),
  ]
  const failed = entries.filter(([, s]) => s === 'error').map(([name]) => name)
  const loading = entries.filter(([, s]) => s === 'loading').map(([name]) => name)

  if (failed.length === entries.length) {
    return { mode: 'unreachable', label: '⚠ Telemetry unreachable' }
  }
  if (loading.length === entries.length) {
    return { mode: 'loading', label: 'Checking alarms…' }
  }
  const missing = [...failed, ...(feedStatus.missingParts ?? [])]
  if (missing.length > 0) {
    return { mode: 'partial', label: `⚠ Partial telemetry: ${missing.join(', ')} unavailable` }
  }
  if (loading.length > 0) {
    return { mode: 'loading', label: 'Checking alarms…' }
  }
  return { mode: 'ok', label: null }
}

/** Reset hidden `device` filter back to `all` when no device alarms remain (unless devices feed is degraded). */
export function resolveEffectiveAlarmFilter(
  filter: AlarmFilter,
  deviceCount: number,
  feedDegraded = false,
): AlarmFilter {
  return filter === 'device' && deviceCount === 0 && !feedDegraded ? 'all' : filter
}

/** Filter active map alarms by severity/down/kind chip (counts match summarizeMapAlarms). */
export function filterMapAlarms(alarms: readonly MapAlarm[], filter: AlarmFilter): MapAlarm[] {
  if (filter === 'all') return [...alarms]
  if (filter === 'down') return alarms.filter((a) => a.isDown)
  if (filter === 'device') return alarms.filter((a) => a.kind === 'device')
  return alarms.filter((a) => a.severity === filter)
}

/** Filter down alarms by WAN outage category (device alarms return null and never enter WAN chips). */
export function filterDownAlarmsByCategory(
  alarms: readonly MapAlarm[],
  category: WanOutageCategory | 'all',
): MapAlarm[] {
  if (category === 'all') return [...alarms]
  return alarms.filter((a) => wanAlarmCategory(a) === category)
}

function kindBadge(
  kind: MapAlarmKind,
  severity: MapAlarmSeverity,
  isDown: boolean,
): { label: string; bg: string; color: string; border: string; pulse?: 'down' | 'error' } {
  if (isDown || kind === 'down') {
    return { label: 'DOWN', bg: '#dc2626', color: '#ffffff', border: '#991b1b', pulse: 'down' }
  }
  if (kind === 'scrub') {
    return { label: 'SCRUB', bg: '#ea580c', color: '#ffffff', border: '#c2410c', pulse: 'error' }
  }
  if (kind === 'error') {
    return { label: 'ERR', bg: '#fff7ed', color: '#c2410c', border: '#ea580c', pulse: 'error' }
  }
  if (kind === 'optic') {
    return severity === 'crit'
      ? { label: 'OPTIC', bg: '#fff7ed', color: '#c2410c', border: '#ea580c', pulse: 'error' }
      : { label: 'OPTIC', bg: '#fffbeb', color: '#92400e', border: '#d97706' }
  }
  if (kind === 'igp') {
    return severity === 'crit'
      ? { label: 'IGP', bg: '#fff7ed', color: '#c2410c', border: '#ea580c', pulse: 'error' }
      : { label: 'IGP', bg: '#fffbeb', color: '#92400e', border: '#d97706' }
  }
  if (kind === 'bgp') {
    return { label: 'BGP', bg: '#fffbeb', color: '#92400e', border: '#d97706' }
  }
  if (kind === 'device') {
    return severity === 'crit'
      ? { label: 'DEV', bg: '#fff7ed', color: '#c2410c', border: '#ea580c', pulse: 'error' }
      : { label: 'DEV', bg: '#fffbeb', color: '#92400e', border: '#d97706' }
  }
  return { label: 'WARN', bg: '#fffbeb', color: '#92400e', border: '#d97706' }
}

const DOCK_ANCHOR: React.CSSProperties = {
  position: 'absolute',
  top: 98,
  right: 16,
  zIndex: 25,
  fontFamily: 'ui-monospace, monospace',
  fontSize: 11.5,
}

/**
 * Right-hand docked Alarms & Issues panel on the world map, positioned below SiteSearch
 * and above LogicalLayers. Collapses cleanly to a status/count pill and never claims
 * "All clear" while telemetry is still loading or unreachable.
 */
function MapAlarmsPanelInner({
  alarms,
  feedStatus,
  open,
  onToggleOpen,
  focusedAlarmId,
  onZoomAlarm,
  onInspectAlarm,
  wanOutages,
  onOpenDownDashboard,
  onZoomOutage,
  onInspectOutage,
  initialFilter = 'crit',
  initialShowAdminDown = false,
  nowMs,
  mobile = false,
}: MapAlarmsPanelProps) {
  const [filter, setFilter] = useState<AlarmFilter>(initialFilter)
  const [downCategory, setDownCategory] = useState<WanOutageCategory | 'all'>('all')
  const [showAdminDown, setShowAdminDown] = useState<boolean>(initialShowAdminDown)
  const [tickNowMs, setTickNowMs] = useState<number>(() => nowMs ?? Date.now())
  useEffect(() => {
    if (nowMs !== undefined) return
    const id = setInterval(() => setTickNowMs(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [nowMs])
  const effectiveNowMs = nowMs ?? tickNowMs

  const counts = useMemo(() => summarizeMapAlarms(alarms), [alarms])
  const deviceCount = useMemo(
    () => alarms.reduce((n, a) => (a.kind === 'device' ? n + 1 : n), 0),
    [alarms],
  )
  const deviceFeedDegraded = feedStatus.devices === 'error' || feedStatus.devices === 'loading'
  const effectiveFilter = resolveEffectiveAlarmFilter(filter, deviceCount, deviceFeedDegraded)
  useEffect(() => {
    if (filter === 'device' && deviceCount === 0 && !deviceFeedDegraded) setFilter('all')
  }, [filter, deviceCount, deviceFeedDegraded])

  const downAlarms = useMemo(() => filterMapAlarms(alarms, 'down'), [alarms])
  const downCategoryCounts = useMemo(() => {
    const out: Record<WanOutageCategory, number> = {
      backbone: 0,
      transit: 0,
      ixp: 0,
      pni: 0,
      scrub: 0,
    }
    for (const a of downAlarms) {
      const cat = wanAlarmCategory(a)
      if (cat) out[cat]++
    }
    return out
  }, [downAlarms])

  useEffect(() => {
    if ((downCategory === 'pni' || downCategory === 'scrub') && downCategoryCounts[downCategory] === 0) {
      setDownCategory('all')
    }
  }, [downCategory, downCategoryCounts])

  const allOutageRecords = useMemo(
    () => (wanOutages ? [...wanOutages.active, ...wanOutages.history] : []),
    [wanOutages],
  )
  const adminDownRecords = wanOutages?.adminDown ?? []
  const visibleAdminDown = useMemo(
    () =>
      downCategory === 'all'
        ? adminDownRecords
        : adminDownRecords.filter((r) => r.category === downCategory),
    [adminDownRecords, downCategory],
  )

  const nonDownCrit = Math.max(0, counts.crit - counts.down)
  const banner = useMemo(() => deriveTelemetryStatusBanner(feedStatus), [feedStatus])
  const visible = useMemo(() => {
    const base = filterMapAlarms(alarms, effectiveFilter)
    return effectiveFilter === 'down' ? filterDownAlarmsByCategory(base, downCategory) : base
  }, [alarms, effectiveFilter, downCategory])

  // Zero active alarms: render an honest compact pill (never expand an empty box)
  if (alarms.length === 0) {
    const pillStyle: React.CSSProperties = mobile
      ? {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          width: '100%',
          boxSizing: 'border-box',
          padding: '12px 14px',
          fontFamily: 'ui-monospace, monospace',
          fontSize: 12,
          background:
            banner.mode === 'unreachable'
              ? '#fef2f2'
              : banner.mode === 'partial'
                ? '#fffbeb'
                : '#ffffff',
          color:
            banner.mode === 'unreachable'
              ? '#b91c1c'
              : banner.mode === 'partial'
                ? '#92400e'
                : banner.mode === 'ok'
                  ? '#15803d'
                  : '#64748b',
          border: 'none',
          fontWeight: 600,
        }
      : {
          ...DOCK_ANCHOR,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '5px 10px',
          borderRadius: 999,
          background:
            banner.mode === 'unreachable'
              ? '#fef2f2'
              : banner.mode === 'partial'
                ? '#fffbeb'
                : theme.hud.background,
          border: `1px solid ${
            banner.mode === 'unreachable'
              ? '#fca5a5'
              : banner.mode === 'partial'
                ? '#fcd34d'
                : banner.mode === 'ok'
                  ? '#bbf7d0'
                  : theme.hud.border
          }`,
          color:
            banner.mode === 'unreachable'
              ? '#b91c1c'
              : banner.mode === 'partial'
                ? '#92400e'
                : banner.mode === 'ok'
                  ? '#15803d'
                  : '#64748b',
          boxShadow: theme.hud.shadow,
          fontWeight: 600,
        }

    const adminDownCount = wanOutages?.adminDown.length ?? 0
    const historyCount = wanOutages?.history.length ?? 0
    const recovered24h = wanOutages?.summary.recovered24h ?? 0
    if (banner.mode === 'ok' && onOpenDownDashboard && (adminDownCount > 0 || historyCount > 0)) {
      const secondaryParts: string[] = []
      if (adminDownCount > 0) secondaryParts.push(`· ${adminDownCount} shut`)
      const recDisplay = recovered24h > 0 ? recovered24h : historyCount
      if (recDisplay > 0) secondaryParts.push(`· ${recDisplay} rec`)
      return (
        <button
          type="button"
          onClick={onOpenDownDashboard}
          aria-label="Map alarms status — open WAN outages dashboard"
          title="Open WAN Outages & History Dashboard"
          style={{ ...pillStyle, cursor: 'pointer' }}
        >
          <span>✓ All clear</span>
          {secondaryParts.length > 0 && (
            <span style={{ color: '#64748b', fontWeight: 500, fontSize: 10.5 }}>
              {secondaryParts.join(' ')}
            </span>
          )}
        </button>
      )
    }

    const text =
      banner.mode === 'loading'
        ? 'Checking alarms…'
        : banner.mode === 'unreachable'
          ? '⚠ Telemetry unreachable'
          : banner.mode === 'partial'
            ? '⚠ Telemetry partial'
            : '✓ All clear'

    return (
      <div
        role="status"
        aria-label="Map alarms status"
        title={banner.label ?? undefined}
        style={pillStyle}
      >
        <span>{text}</span>
      </div>
    )
  }

  // Collapsed pill when alarms are present (desktop only)
  if (!mobile && !open) {
    const parts: string[] = []
    if (counts.down > 0) parts.push(`${counts.down} DOWN`)
    if (nonDownCrit > 0) parts.push(`${nonDownCrit} CRIT`)
    if (counts.warn > 0) parts.push(`${counts.warn} WARN`)
    return (
      <button
        type="button"
        onClick={onToggleOpen}
        aria-label="Expand map alarms"
        aria-expanded={false}
        style={{
          ...DOCK_ANCHOR,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 7,
          padding: '6px 11px',
          borderRadius: 999,
          background:
            counts.down > 0 ? '#fef2f2' : nonDownCrit > 0 ? '#fff7ed' : theme.hud.background,
          border: `1px solid ${counts.down > 0 ? '#dc2626' : nonDownCrit > 0 ? '#ea580c' : '#f59e0b'}`,
          color: counts.down > 0 ? '#991b1b' : nonDownCrit > 0 ? '#c2410c' : '#92400e',
          boxShadow: theme.hud.shadow,
          cursor: 'pointer',
          fontWeight: 700,
        }}
      >
        {counts.down > 0 ? (
          <span
            className="link-down-blink-pill"
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: '#dc2626',
              display: 'inline-block',
              flexShrink: 0,
            }}
          />
        ) : (
          nonDownCrit > 0 && (
            <span
              className="link-error-pulse-pill"
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: '#ea580c',
                display: 'inline-block',
                flexShrink: 0,
              }}
            />
          )
        )}
        <span>{parts.join(' · ')}</span>
        <span style={{ fontSize: 10, opacity: 0.75 }}>▾</span>
      </button>
    )
  }

  const chipStyle = (active: boolean): React.CSSProperties => ({
    border: `1px solid ${active ? '#2563eb' : '#cbd5e1'}`,
    background: active ? '#eff6ff' : '#ffffff',
    color: active ? '#1d4ed8' : '#475569',
    borderRadius: 4,
    padding: '2px 6px',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 10,
    fontWeight: active ? 700 : 500,
  })

  return (
    <aside
      aria-label="Map alarms"
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11.5,
              color: theme.text.primary,
            }
          : {
              ...DOCK_ANCHOR,
              width: 320,
              maxWidth: 'calc(100vw - 32px)',
              maxHeight: 'max(140px, calc(100vh - 440px))',
              display: 'flex',
              flexDirection: 'column',
              background: theme.hud.background,
              border: `1px solid ${counts.down > 0 ? '#f87171' : nonDownCrit > 0 ? '#fdba74' : theme.hud.border}`,
              borderRadius: 8,
              boxShadow: theme.hud.shadow,
              color: theme.text.primary,
              overflow: 'hidden',
            }
      }
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '8px 10px',
          borderBottom: '1px solid #e2e8f0',
          background: counts.down > 0 ? '#fef2f2' : nonDownCrit > 0 ? '#fff7ed' : '#f8fafc',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, fontSize: 10.5, letterSpacing: 0.8, color: '#0f172a' }}>
            ALARMS
          </span>
          {counts.down > 0 && (
            <span
              className="link-down-blink-pill"
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#dc2626',
                color: '#ffffff',
              }}
            >
              {counts.down} DOWN
            </span>
          )}
          {nonDownCrit > 0 && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#ffedd5',
                color: '#c2410c',
              }}
            >
              {nonDownCrit} CRIT
            </span>
          )}
          {counts.warn > 0 && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#fef3c7',
                color: '#92400e',
              }}
            >
              {counts.warn} WARN
            </span>
          )}
        </div>
        {!mobile && (
          <button
            type="button"
            onClick={onToggleOpen}
            aria-label="Collapse map alarms"
            aria-expanded={true}
            style={{
              background: '#ffffff',
              border: '1px solid #cbd5e1',
              borderRadius: 4,
              padding: '1px 6px',
              cursor: 'pointer',
              color: '#475569',
              fontFamily: 'inherit',
              fontSize: 10.5,
              lineHeight: 1.3,
            }}
          >
            ▴
          </button>
        )}
      </div>

      {/* Inline partial/degraded telemetry notice */}
      {banner.label && banner.mode !== 'ok' && (
        <div
          style={{
            padding: '5px 10px',
            fontSize: 10,
            fontWeight: 600,
            background: banner.mode === 'unreachable' ? '#fef2f2' : '#fffbeb',
            color: banner.mode === 'unreachable' ? '#991b1b' : '#92400e',
            borderBottom: '1px solid #fde68a',
            flexShrink: 0,
          }}
        >
          {banner.label}
        </div>
      )}

      {/* Filter chips */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '6px 10px',
          borderBottom: '1px solid #f1f5f9',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <button type="button" onClick={() => setFilter('all')} style={chipStyle(effectiveFilter === 'all')}>
          {`All (${counts.total})`}
        </button>
        <button type="button" onClick={() => setFilter('down')} style={chipStyle(effectiveFilter === 'down')}>
          {`Down (${counts.down})`}
        </button>
        <button type="button" onClick={() => setFilter('crit')} style={chipStyle(effectiveFilter === 'crit')}>
          {`Crit (${counts.crit})`}
        </button>
        <button type="button" onClick={() => setFilter('warn')} style={chipStyle(effectiveFilter === 'warn')}>
          {`Warn (${counts.warn})`}
        </button>
        {deviceCount > 0 && (
          <button
            type="button"
            onClick={() => setFilter('device')}
            style={chipStyle(effectiveFilter === 'device')}
          >
            {`Devices (${deviceCount})`}
          </button>
        )}
      </div>

      {/* Down-view category sub-filter toolbar + Dashboard launcher */}
      {effectiveFilter === 'down' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '5px 10px',
            borderBottom: '1px solid #f1f5f9',
            background: '#f8fafc',
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={() => setDownCategory('all')}
            style={chipStyle(downCategory === 'all')}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setDownCategory('backbone')}
            style={chipStyle(downCategory === 'backbone')}
          >
            {downCategoryCounts.backbone > 0 ? `WAN (${downCategoryCounts.backbone})` : 'WAN'}
          </button>
          <button
            type="button"
            onClick={() => setDownCategory('transit')}
            style={chipStyle(downCategory === 'transit')}
          >
            {downCategoryCounts.transit > 0 ? `Transit (${downCategoryCounts.transit})` : 'Transit'}
          </button>
          <button
            type="button"
            onClick={() => setDownCategory('ixp')}
            style={chipStyle(downCategory === 'ixp')}
          >
            {downCategoryCounts.ixp > 0 ? `IX (${downCategoryCounts.ixp})` : 'IX'}
          </button>
          {downCategoryCounts.pni > 0 && (
            <button
              type="button"
              onClick={() => setDownCategory('pni')}
              style={chipStyle(downCategory === 'pni')}
            >
              {`PNI (${downCategoryCounts.pni})`}
            </button>
          )}
          {downCategoryCounts.scrub > 0 && (
            <button
              type="button"
              onClick={() => setDownCategory('scrub')}
              style={chipStyle(downCategory === 'scrub')}
            >
              {`Scrub (${downCategoryCounts.scrub})`}
            </button>
          )}
          {onOpenDownDashboard && (
            <button
              type="button"
              onClick={onOpenDownDashboard}
              style={{
                marginLeft: 'auto',
                border: '1px solid #93c5fd',
                background: '#eff6ff',
                color: '#1d4ed8',
                borderRadius: 4,
                padding: '2px 6px',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              Dashboard ⤢
            </button>
          )}
        </div>
      )}

      {/* Scrollable alarm list */}
      <div style={{ overflowY: 'auto', flex: 1, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {visible.length === 0 ? (
          <div style={{ padding: '10px 6px', textAlign: 'center', color: '#64748b', fontSize: 10.5 }}>
            <div>
              {effectiveFilter === 'down' && downCategory !== 'all'
                ? `No ${wanCategoryLabel(downCategory)} down alarms`
                : `No ${effectiveFilter} alarms`}
            </div>
            <button
              type="button"
              onClick={() => {
                if (effectiveFilter === 'down' && downCategory !== 'all') {
                  setDownCategory('all')
                } else {
                  setFilter('all')
                }
              }}
              style={{ ...chipStyle(false), marginTop: 6 }}
            >
              {effectiveFilter === 'down' && downCategory !== 'all' ? 'Show all down' : 'Show all'}
            </button>
          </div>
        ) : (
          visible.map((alarm) => {
            const badge = kindBadge(alarm.kind, alarm.severity, alarm.isDown)
            const isFocused = focusedAlarmId === alarm.id
            const downCat = alarm.isDown ? wanAlarmCategory(alarm) : null
            const catStyle = downCat ? wanCategoryBadgeStyle(downCat) : null
            const matchedOutage =
              alarm.isDown && wanOutages ? matchAlarmToWanOutage(alarm, wanOutages.active) : null
            const downDurSec = matchedOutage ? outageDurationSeconds(matchedOutage, effectiveNowMs) : null
            const downStartedFmt = matchedOutage
              ? formatBgpTimestamp(matchedOutage.startedAt, effectiveNowMs)
              : null
            const flaps24h = matchedOutage
              ? countOutageFlapsInWindow(matchedOutage.id, allOutageRecords, effectiveNowMs)
              : 0

            return (
              <div
                key={alarm.id}
                onClick={() => onZoomAlarm(alarm)}
                style={{
                  background: isFocused ? '#eff6ff' : '#ffffff',
                  border: `1px solid ${
                    isFocused
                      ? '#2563eb'
                      : alarm.isDown
                        ? '#fca5a5'
                        : alarm.severity === 'crit'
                          ? '#fdba74'
                          : '#e2e8f0'
                  }`,
                  borderRadius: 6,
                  padding: '7px 8px',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}>
                    <span
                      className={
                        badge.pulse === 'down'
                          ? 'link-down-blink-pill'
                          : badge.pulse === 'error'
                            ? 'link-error-pulse-pill'
                            : undefined
                      }
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: badge.bg,
                        color: badge.color,
                        border: `1px solid ${badge.border}`,
                        flexShrink: 0,
                      }}
                    >
                      {badge.label}
                    </span>
                    {downCat && catStyle && (
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: catStyle.bg,
                          color: catStyle.color,
                          border: `1px solid ${catStyle.border}`,
                          flexShrink: 0,
                        }}
                      >
                        {wanCategoryLabel(downCat)}
                      </span>
                    )}
                    {alarm.opticTypes?.map((pmd) => (
                      <span
                        key={pmd}
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: '#eef2ff',
                          color: '#3730a3',
                          border: '1px solid #c7d2fe',
                          flexShrink: 0,
                        }}
                      >
                        {pmd}
                      </span>
                    ))}
                  </span>
                  <span style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onZoomAlarm(alarm)
                      }}
                      style={{
                        background: '#f8fafc',
                        border: '1px solid #cbd5e1',
                        borderRadius: 4,
                        padding: '1px 6px',
                        cursor: 'pointer',
                        color: '#0f172a',
                        fontFamily: 'inherit',
                        fontSize: 10,
                        fontWeight: 600,
                      }}
                    >
                      Zoom
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onInspectAlarm(alarm)
                      }}
                      style={{
                        background: '#eff6ff',
                        border: '1px solid #93c5fd',
                        borderRadius: 4,
                        padding: '1px 6px',
                        cursor: 'pointer',
                        color: '#1d4ed8',
                        fontFamily: 'inherit',
                        fontSize: 10,
                        fontWeight: 600,
                      }}
                    >
                      Inspect
                    </button>
                  </span>
                </div>
                <div
                  style={{
                    marginTop: 4,
                    fontWeight: 700,
                    fontSize: 11.5,
                    color: '#0f172a',
                    wordBreak: 'break-word',
                  }}
                >
                  {alarm.title}
                </div>
                <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>{alarm.subtitle}</div>
                {(downDurSec !== null || flaps24h > 1) && (
                  <div
                    style={{
                      marginTop: 3,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      flexWrap: 'wrap',
                      fontSize: 9.5,
                    }}
                  >
                    {downDurSec !== null && (
                      <span
                        title={downStartedFmt ? `Since ${downStartedFmt.fullUtc}` : undefined}
                        style={{ color: '#991b1b', fontWeight: 600 }}
                      >
                        {`Down ${formatDurationCompact(downDurSec)}`}
                      </span>
                    )}
                    {flaps24h > 1 && (
                      <span
                        style={{
                          padding: '0px 4px',
                          borderRadius: 3,
                          background: '#fef3c7',
                          color: '#92400e',
                          border: '1px solid #fcd34d',
                          fontWeight: 700,
                        }}
                      >
                        {`${flaps24h}× / 24h`}
                      </span>
                    )}
                  </div>
                )}
                {alarm.reasons.length > 0 && (
                  <div
                    style={{
                      marginTop: 4,
                      fontSize: 10,
                      color: alarm.isDown ? '#b91c1c' : alarm.severity === 'crit' ? '#c2410c' : '#92400e',
                      lineHeight: 1.35,
                    }}
                  >
                    {alarm.reasons.map((r) => (
                      <div key={r}>· {r}</div>
                    ))}
                  </div>
                )}
                {alarm.opticGauges && alarm.opticGauges.length > 0 && (
                  <div
                    style={{
                      marginTop: 5,
                      paddingTop: 4,
                      borderTop: '1px solid #f1f5f9',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    {alarm.opticGauges.map((g) => (
                      <OpticPowerGauge
                        key={g.label}
                        label={g.label}
                        pmd={g.pmd}
                        showHeader
                        minDbm={g.minDbm}
                        maxDbm={g.maxDbm}
                        severity={g.severity}
                        lowAlarmDbm={g.lowAlarmDbm}
                        lowWarnDbm={g.lowWarnDbm}
                        highWarnDbm={g.highWarnDbm}
                        highAlarmDbm={g.highAlarmDbm}
                      />
                    ))}
                  </div>
                )}
                {alarm.tempGauges && alarm.tempGauges.length > 0 && (
                  <div
                    style={{
                      marginTop: 5,
                      paddingTop: 4,
                      borderTop: '1px solid #f1f5f9',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    {alarm.tempGauges.map((g) => (
                      <TemperatureGauge
                        key={g.label}
                        label={g.label}
                        description={g.description}
                        showHeader
                        tempC={g.tempC}
                        severity={g.severity}
                        lowAlarmC={g.lowAlarmC}
                        lowWarnC={g.lowWarnC}
                        highWarnC={g.highWarnC}
                        highAlarmC={g.highAlarmC}
                        highShutdownC={g.highShutdownC}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })
        )}

        {/* Collapsible muted non-blinking Admin Down section in Down view */}
        {effectiveFilter === 'down' && visibleAdminDown.length > 0 && (
          <div
            style={{
              marginTop: visible.length > 0 ? 4 : 0,
              borderTop: visible.length > 0 ? '1px dashed #cbd5e1' : undefined,
              paddingTop: visible.length > 0 ? 6 : 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <button
              type="button"
              onClick={() => setShowAdminDown((prev) => !prev)}
              aria-expanded={showAdminDown}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                width: '100%',
                padding: '4px 7px',
                borderRadius: 5,
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                color: '#475569',
                fontFamily: 'inherit',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <span>{`Admin Down (${visibleAdminDown.length})`}</span>
              <span style={{ fontSize: 9.5, opacity: 0.75 }}>{showAdminDown ? '▾' : '▸'}</span>
            </button>
            {showAdminDown &&
              visibleAdminDown.map((record) => {
                const catStyle = wanCategoryBadgeStyle(record.category)
                const shutSec = outageDurationSeconds(record, effectiveNowMs)
                const startedFmt = formatBgpTimestamp(record.startedAt, effectiveNowMs)
                return (
                  <div
                    key={record.id}
                    onClick={onZoomOutage ? () => onZoomOutage(record) : undefined}
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      borderRadius: 6,
                      padding: '6px 8px',
                      cursor: onZoomOutage ? 'pointer' : 'default',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}
                      >
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 700,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: '#e2e8f0',
                            color: '#475569',
                            border: '1px solid #cbd5e1',
                            flexShrink: 0,
                          }}
                        >
                          ADMIN DOWN
                        </span>
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 700,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: catStyle.bg,
                            color: catStyle.color,
                            border: `1px solid ${catStyle.border}`,
                            flexShrink: 0,
                          }}
                        >
                          {wanCategoryLabel(record.category)}
                        </span>
                      </span>
                      {(onZoomOutage || onInspectOutage) && (
                        <span style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                          {onZoomOutage && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                onZoomOutage(record)
                              }}
                              style={{
                                background: '#ffffff',
                                border: '1px solid #cbd5e1',
                                borderRadius: 4,
                                padding: '1px 6px',
                                cursor: 'pointer',
                                color: '#334155',
                                fontFamily: 'inherit',
                                fontSize: 10,
                                fontWeight: 600,
                              }}
                            >
                              Zoom
                            </button>
                          )}
                          {onInspectOutage && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                onInspectOutage(record)
                              }}
                              style={{
                                background: '#eff6ff',
                                border: '1px solid #93c5fd',
                                borderRadius: 4,
                                padding: '1px 6px',
                                cursor: 'pointer',
                                color: '#1d4ed8',
                                fontFamily: 'inherit',
                                fontSize: 10,
                                fontWeight: 600,
                              }}
                            >
                              Inspect
                            </button>
                          )}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        fontWeight: 600,
                        fontSize: 11,
                        color: '#334155',
                        wordBreak: 'break-word',
                      }}
                    >
                      {record.title}
                    </div>
                    <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>{record.subtitle}</div>
                    {shutSec !== null && (
                      <div
                        title={startedFmt ? `Since ${startedFmt.fullUtc}` : undefined}
                        style={{ marginTop: 3, fontSize: 9.5, color: '#64748b', fontWeight: 600 }}
                      >
                        {`Shut ${formatDurationCompact(shutSec)}`}
                      </div>
                    )}
                    {record.reasons.length > 0 && (
                      <div style={{ marginTop: 3, fontSize: 9.5, color: '#64748b', lineHeight: 1.3 }}>
                        {record.reasons.map((r) => (
                          <div key={r}>· {r}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
          </div>
        )}
      </div>

      {/* Recovered 24h footer in Down view */}
      {effectiveFilter === 'down' && wanOutages && wanOutages.summary.recovered24h > 0 && onOpenDownDashboard && (
        <button
          type="button"
          onClick={onOpenDownDashboard}
          style={{
            width: '100%',
            padding: '6px 10px',
            border: 'none',
            borderTop: '1px solid #e2e8f0',
            background: '#f8fafc',
            color: '#1d4ed8',
            fontFamily: 'inherit',
            fontSize: 10,
            fontWeight: 600,
            cursor: 'pointer',
            textAlign: 'center',
            flexShrink: 0,
          }}
        >
          {`${wanOutages.summary.recovered24h} recovered (24h) · Open Dashboard ⤢`}
        </button>
      )}
    </aside>
  )
}

export const MapAlarmsPanel = memo(MapAlarmsPanelInner)
