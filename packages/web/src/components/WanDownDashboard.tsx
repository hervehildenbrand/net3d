import { memo, useDeferredValue, useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  countOutageFlapsInWindow,
  filterWanOutages,
  formatBgpTimestamp,
  formatCapacityShort,
  formatDurationCompact,
  outageDurationSeconds,
  wanCategoryLabel,
  type WanOutageCategory,
  type WanOutageRecord,
  type WanOutagesResponse,
} from '@net3d/shared'
import { useIsMobile } from '../hooks/useIsMobile'
import { wanCategoryBadgeStyle } from '../lib/wanOutageView'
import { theme } from '../theme'

export type DownDashboardTab = 'active' | 'admin_down' | 'history'
export type HistoryWindow = '24h' | '7d' | '30d' | 'all'
export type DashboardCategoryFilter = WanOutageCategory | 'all' | 'ixp_pni'

export interface WanDownDashboardProps {
  data: WanOutagesResponse
  isLoading: boolean
  isError: boolean
  onRefresh: () => void
  onClose: () => void
  onZoomOutage: (record: WanOutageRecord) => void
  onInspectOutage: (record: WanOutageRecord) => void
  initialTab?: DownDashboardTab
  nowMs?: number
}

const MS_DAY = 86_400_000
const FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'

const CATEGORY_CHIPS: ReadonlyArray<{ id: WanOutageCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'backbone', label: 'WAN' },
  { id: 'transit', label: 'Transit' },
  { id: 'ixp', label: 'IX' },
  { id: 'pni', label: 'PNI' },
  { id: 'scrub', label: 'Scrub' },
]

const HISTORY_WINDOWS: ReadonlyArray<{ id: HistoryWindow; label: string }> = [
  { id: '24h', label: '24h' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: 'all', label: 'All' },
]

/** Compute UTC epoch cutoff in ms for a Recovered History time-window selector, or null for `all`. */
export function historyWindowSinceMs(window: HistoryWindow, nowMs: number): number | null {
  switch (window) {
    case '24h':
      return nowMs - MS_DAY
    case '7d':
      return nowMs - 7 * MS_DAY
    case '30d':
      return nowMs - 30 * MS_DAY
    case 'all':
      return null
  }
}

/** Filter dashboard outage records, supporting the combined `ixp_pni` KPI card filter. */
export function filterDashboardOutages(
  records: readonly WanOutageRecord[],
  opts: { category?: DashboardCategoryFilter; query?: string; sinceMs?: number | null },
): WanOutageRecord[] {
  if (opts.category === 'ixp_pni') {
    return filterWanOutages(records, { query: opts.query, sinceMs: opts.sinceMs }).filter(
      (r) => r.category === 'ixp' || r.category === 'pni',
    )
  }
  return filterWanOutages(records, {
    category: opts.category,
    query: opts.query,
    sinceMs: opts.sinceMs,
  })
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

function KpiCard({
  label,
  value,
  sublabel,
  railColor,
  valueColor,
  onClick,
}: {
  label: string
  value: number
  sublabel?: string
  railColor: string
  valueColor: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        textAlign: 'left',
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        borderLeft: `3px solid ${railColor}`,
        borderRadius: 6,
        padding: '8px 10px',
        cursor: 'pointer',
        fontFamily: 'inherit',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
      }}
    >
      <span
        style={{
          fontSize: 9.5,
          fontWeight: 700,
          textTransform: 'uppercase',
          letterSpacing: 0.5,
          color: '#64748b',
        }}
      >
        {label}
      </span>
      <span style={{ fontSize: 18, fontWeight: 700, color: valueColor, lineHeight: 1.15 }}>
        {value}
      </span>
      {sublabel && <span style={{ fontSize: 9.5, color: '#64748b' }}>{sublabel}</span>}
    </button>
  )
}

function OutageRow({
  mode,
  record,
  nowMs,
  flaps24h,
  onZoom,
  onInspect,
}: {
  mode: DownDashboardTab
  record: WanOutageRecord
  nowMs: number
  flaps24h: number
  onZoom: (record: WanOutageRecord) => void
  onInspect: (record: WanOutageRecord) => void
}) {
  const catStyle = wanCategoryBadgeStyle(record.category)
  const capLabel = formatCapacityShort(record.capacityBps)
  const durSec = outageDurationSeconds(record, nowMs)
  const durLabel = formatDurationCompact(durSec)
  const startedFmt = formatBgpTimestamp(record.startedAt, nowMs)
  const recoveredFmt = formatBgpTimestamp(record.recoveredAt, nowMs)
  const isAdminDown = mode === 'admin_down'
  const isHistory = mode === 'history'
  const unobservedFmt = mode === 'active' ? formatBgpTimestamp(record.unobservedSince ?? null, nowMs) : null
  // Closed without having been seen up: shut on purpose, or no data any more
  const closedUnseen = record.resolution === 'admin_down' || record.resolution === 'not_observed'

  const metaItems: string[] = []
  if (record.provider) metaItems.push(record.provider)
  if (record.asn !== null) metaItems.push(`AS${record.asn}`)
  if (capLabel) metaItems.push(capLabel)
  for (const cid of record.cids) {
    metaItems.push(cid)
  }

  return (
    <div
      style={{
        background: isAdminDown ? '#f8fafc' : '#ffffff',
        border: `1px solid ${mode === 'active' ? '#fca5a5' : '#cbd5e1'}`,
        borderLeft: `3px solid ${
          mode === 'active'
            ? theme.alert.down
            : isAdminDown
              ? '#64748b'
              : closedUnseen
                ? '#64748b'
                : theme.cable.up
        }`,
        borderRadius: 6,
        padding: '9px 11px',
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          {mode === 'active' && (
            <span
              className="link-down-blink-pill"
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1.5px 6px',
                borderRadius: 4,
                background: theme.alert.down,
                color: '#ffffff',
                border: `1px solid ${theme.alert.downDark}`,
              }}
            >
              DOWN
            </span>
          )}
          {isAdminDown && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1.5px 6px',
                borderRadius: 4,
                background: '#e2e8f0',
                color: '#475569',
                border: '1px solid #cbd5e1',
              }}
            >
              ADMIN DOWN
            </span>
          )}
          {isHistory && (
            <span
              style={
                closedUnseen
                  ? {
                      fontSize: 9.5,
                      fontWeight: 700,
                      padding: '1.5px 6px',
                      borderRadius: 4,
                      background: '#e2e8f0',
                      color: '#475569',
                      border: '1px solid #cbd5e1',
                    }
                  : {
                      fontSize: 9.5,
                      fontWeight: 700,
                      padding: '1.5px 6px',
                      borderRadius: 4,
                      background: '#f0fdf4',
                      color: '#15803d',
                      border: '1px solid #bbf7d0',
                    }
              }
            >
              {record.resolution === 'admin_down'
                ? '→ ADMIN DOWN'
                : record.resolution === 'not_observed'
                  ? 'NOT OBSERVED'
                  : 'RECOVERED'}
            </span>
          )}
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 700,
              padding: '1.5px 6px',
              borderRadius: 4,
              background: catStyle.bg,
              color: catStyle.color,
              border: `1px solid ${catStyle.border}`,
            }}
          >
            {wanCategoryLabel(record.category)}
          </span>
          {mode === 'active' && flaps24h > 1 && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1.5px 6px',
                borderRadius: 4,
                background: '#fef3c7',
                color: '#92400e',
                border: '1px solid #fcd34d',
              }}
            >
              {`${flaps24h}× / 24h`}
            </span>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => onZoom(record)}
            style={{
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              borderRadius: 4,
              padding: '2px 8px',
              cursor: 'pointer',
              color: '#0f172a',
              fontFamily: 'inherit',
              fontSize: 10.5,
              fontWeight: 600,
            }}
          >
            Zoom
          </button>
          <button
            type="button"
            onClick={() => onInspect(record)}
            style={{
              background: '#eff6ff',
              border: '1px solid #93c5fd',
              borderRadius: 4,
              padding: '2px 8px',
              cursor: 'pointer',
              color: '#1d4ed8',
              fontFamily: 'inherit',
              fontSize: 10.5,
              fontWeight: 600,
            }}
          >
            Inspect
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: isAdminDown ? '#334155' : '#0f172a', wordBreak: 'break-word' }}>
            {record.title}
          </div>
          {record.subtitle && (
            <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 1 }}>{record.subtitle}</div>
          )}
        </div>

        <div style={{ textAlign: 'right', fontSize: 10.5, flexShrink: 0 }}>
          {mode === 'active' && (
            <div
              title={startedFmt ? `Since ${startedFmt.fullUtc}` : undefined}
              style={{ fontWeight: 700, color: theme.alert.downDark }}
            >
              {`Down ${durLabel}`}
            </div>
          )}
          {isAdminDown && (
            <div
              title={startedFmt ? `Since ${startedFmt.fullUtc}` : undefined}
              style={{ fontWeight: 600, color: '#475569' }}
            >
              {`Shut ${durLabel}`}
            </div>
          )}
          {isHistory && (
            <div style={{ fontWeight: 700, color: '#0f172a' }}>{`Duration ${durLabel}`}</div>
          )}
        </div>
      </div>

      {metaItems.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 10, color: '#475569' }}>
          {metaItems.map((item, idx) => (
            <span
              key={`${idx}:${item}`}
              style={{
                padding: '1px 5px',
                borderRadius: 4,
                background: '#f1f5f9',
                border: '1px solid #e2e8f0',
                color: '#334155',
              }}
            >
              {item}
            </span>
          ))}
        </div>
      )}

      {isHistory ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 10, color: '#64748b' }}>
          <span>{`Started: ${startedFmt ? startedFmt.fullUtc : record.startedAt}`}</span>
          {record.recoveredAt && (
            <span>
              {`${
                record.resolution === 'admin_down'
                  ? 'Shut'
                  : record.resolution === 'not_observed'
                    ? 'Last known down'
                    : 'Recovered'
              }: ${
                recoveredFmt ? recoveredFmt.fullUtc : record.recoveredAt
              }`}
            </span>
          )}
        </div>
      ) : (
        startedFmt && (
          <div style={{ fontSize: 10, color: '#64748b' }}>
            {`Since ${startedFmt.fullUtc} (${startedFmt.relative})`}
          </div>
        )
      )}

      {unobservedFmt && (
        <div title={unobservedFmt.fullUtc} style={{ fontSize: 10.5, fontWeight: 600, color: theme.alert.errorDark }}>
          {`not observed since ${unobservedFmt.dateTime} UTC (${unobservedFmt.relative})`}
        </div>
      )}

      {record.reasons.length > 0 && (
        <div
          style={{
            fontSize: 10.5,
            color: mode === 'active' ? theme.alert.downDark : '#64748b',
            lineHeight: 1.35,
          }}
        >
          {record.reasons.map((reason, idx) => (
            <div key={`${idx}:${reason}`}>· {reason}</div>
          ))}
        </div>
      )}
    </div>
  )
}

export const WanDownDashboard = memo(function WanDownDashboard({
  data,
  isLoading,
  isError,
  onRefresh,
  onClose,
  onZoomOutage,
  onInspectOutage,
  initialTab = 'active',
  nowMs,
}: WanDownDashboardProps) {
  const isMobile = useIsMobile()
  const [tab, setTab] = useState<DownDashboardTab>(initialTab)
  const [category, setCategory] = useState<DashboardCategoryFilter>('all')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [historyWindow, setHistoryWindow] = useState<HistoryWindow>('24h')
  const [tickNowMs, setTickNowMs] = useState<number>(() => nowMs ?? Date.now())

  useEffect(() => {
    if (nowMs !== undefined) return
    const id = setInterval(() => setTickNowMs(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [nowMs])
  const effectiveNowMs = nowMs ?? tickNowMs

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const allEpisodeRecords = useMemo(
    () => [...data.active, ...data.history],
    [data.active, data.history],
  )

  const sinceMs = useMemo(
    () => (tab === 'history' ? historyWindowSinceMs(historyWindow, effectiveNowMs) : null),
    [tab, historyWindow, effectiveNowMs],
  )

  const tabRecords = tab === 'active' ? data.active : tab === 'admin_down' ? data.adminDown : data.history

  const filteredRecords = useMemo(
    () => filterDashboardOutages(tabRecords, { category, query: deferredQuery, sinceMs }),
    [tabRecords, category, deferredQuery, sinceMs],
  )

  const polledFmt = formatBgpTimestamp(data.lastPolledAt, effectiveNowMs)
  const ixPniCount = data.summary.byCategory.ixp + data.summary.byCategory.pni
  const showScrubKpi = data.summary.byCategory.scrub > 0

  const headerBadge = isError
    ? { bg: theme.alert.downBg, border: theme.alert.downBorder, color: theme.alert.downDark, label: 'FEED DEGRADED' }
    : data.summary.activeTotal > 0
      ? { bg: theme.alert.downBg, border: theme.alert.downBorder, color: theme.alert.downDark, label: `${data.summary.activeTotal} ACTIVE DOWN` }
      : isLoading
        ? { bg: '#f1f5f9', border: '#cbd5e1', color: '#475569', label: 'LOADING' }
        : { bg: '#f0fdf4', border: '#bbf7d0', color: '#15803d', label: 'ALL CLEAR' }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="WAN Outages Dashboard"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        height: '100dvh',
        zIndex: 55,
        background: 'rgba(15, 23, 42, 0.42)',
        overflowY: 'auto',
        paddingTop: isMobile
          ? 'calc(10px + env(safe-area-inset-top, 0px))'
          : 'calc(16px + env(safe-area-inset-top, 0px))',
        paddingRight: isMobile ? 8 : 16,
        paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
        paddingLeft: isMobile ? 8 : 16,
        boxSizing: 'border-box',
        fontFamily: FONT,
        fontSize: 11.5,
        lineHeight: 1.4,
        color: '#1e293b',
      }}
    >
      <div
        style={{
          maxWidth: 1160,
          margin: '0 auto',
          background: '#f8fafc',
          border: '1px solid #cbd5e1',
          borderRadius: 10,
          boxShadow: '0 16px 40px rgba(15, 23, 42, 0.22)',
          padding: isMobile ? 10 : 14,
        }}
      >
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
              WAN Outages &amp; Down Links
            </h1>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '1.5px 7px',
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 700,
                background: headerBadge.bg,
                border: `1px solid ${headerBadge.border}`,
                color: headerBadge.color,
              }}
            >
              {headerBadge.label}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {polledFmt && (
              <span title={polledFmt.fullUtc} style={{ color: '#64748b', fontSize: 10 }}>
                {`polled ${polledFmt.dateTime} UTC (${polledFmt.relative})`}
              </span>
            )}
            <button type="button" style={ctrlBtnStyle(false)} onClick={onRefresh} disabled={isLoading}>
              {isLoading ? 'Refreshing…' : '↻ Refresh'}
            </button>
            <button type="button" style={ctrlBtnStyle(false)} onClick={onClose}>
              ✕ Close
            </button>
          </div>
        </div>

        {/* Honest degraded telemetry banner */}
        {isError && (
          <div
            role="alert"
            style={{
              background: theme.alert.downBg,
              border: `1px solid ${theme.alert.downBorder}`,
              borderLeft: `3px solid ${theme.alert.down}`,
              borderRadius: 6,
              padding: '9px 12px',
              marginBottom: 10,
              color: theme.alert.downDark,
              fontSize: 11,
            }}
          >
            ⚠ WAN outage telemetry feed is currently unavailable or degraded. Counts and rows below may be stale — click Refresh to retry.
          </div>
        )}

        {/* KPI Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(150px, 100%), 1fr))',
            gap: 8,
            marginBottom: 10,
          }}
        >
          <KpiCard
            label="Active Down"
            value={data.summary.activeTotal}
            railColor={data.summary.activeTotal > 0 ? theme.alert.down : theme.cable.up}
            valueColor={data.summary.activeTotal > 0 ? theme.alert.downDark : '#15803d'}
            onClick={() => {
              setTab('active')
              setCategory('all')
            }}
          />
          <KpiCard
            label="WAN Backbone"
            value={data.summary.byCategory.backbone}
            railColor={data.summary.byCategory.backbone > 0 ? theme.alert.down : '#3b82f6'}
            valueColor={data.summary.byCategory.backbone > 0 ? theme.alert.downDark : '#0f172a'}
            onClick={() => {
              setTab('active')
              setCategory('backbone')
            }}
          />
          <KpiCard
            label="Transit"
            value={data.summary.byCategory.transit}
            railColor={data.summary.byCategory.transit > 0 ? theme.alert.down : '#16a34a'}
            valueColor={data.summary.byCategory.transit > 0 ? theme.alert.downDark : '#0f172a'}
            onClick={() => {
              setTab('active')
              setCategory('transit')
            }}
          />
          <KpiCard
            label="IX / PNI"
            value={ixPniCount}
            sublabel={`IX ${data.summary.byCategory.ixp} · PNI ${data.summary.byCategory.pni}`}
            railColor={ixPniCount > 0 ? theme.alert.down : '#6d28d9'}
            valueColor={ixPniCount > 0 ? theme.alert.downDark : '#0f172a'}
            onClick={() => {
              setTab('active')
              setCategory('ixp_pni')
            }}
          />
          {showScrubKpi && (
            <KpiCard
              label="Scrub"
              value={data.summary.byCategory.scrub}
              railColor={data.summary.byCategory.scrub > 0 ? theme.alert.error : '#64748b'}
              valueColor={data.summary.byCategory.scrub > 0 ? theme.alert.errorDark : '#0f172a'}
              onClick={() => {
                setTab('active')
                setCategory('scrub')
              }}
            />
          )}
          <KpiCard
            label="Admin Down"
            value={data.summary.adminDownTotal}
            sublabel="Maintenance / shut"
            railColor="#64748b"
            valueColor="#475569"
            onClick={() => {
              setTab('admin_down')
              setCategory('all')
            }}
          />
          <KpiCard
            label="Recovered (24h)"
            value={data.summary.recovered24h}
            railColor={theme.cable.up}
            valueColor="#15803d"
            onClick={() => {
              setTab('history')
              setHistoryWindow('24h')
              setCategory('all')
            }}
          />
        </div>

        {/* Tabbed Panel */}
        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 8, overflow: 'hidden' }}>
          {/* Tab Bar */}
          <div
            role="tablist"
            className="net3d-scroll-strip"
            style={{
              display: 'flex',
              background: '#f8fafc',
              borderBottom: '1px solid #cbd5e1',
              overflowX: 'auto',
            }}
          >
            {(
              [
                ['active', `Active Down (${data.active.length})`],
                ['admin_down', `Admin Down (${data.adminDown.length})`],
                ['history', `Recovered History (${data.history.length})`],
              ] as const
            ).map(([id, label]) => {
              const active = tab === id
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(id)}
                  style={{
                    border: 0,
                    borderBottom: `2px solid ${active ? theme.hud.accent : 'transparent'}`,
                    background: active ? '#ffffff' : '#f8fafc',
                    color: active ? '#0f172a' : '#64748b',
                    fontFamily: 'inherit',
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '9px 14px',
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

          {/* Filter & Search Toolbar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              padding: '8px 12px',
              background: '#f8fafc',
              borderBottom: '1px solid #e2e8f0',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              {CATEGORY_CHIPS.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setCategory(chip.id)}
                  style={chipBtnStyle(
                    category === chip.id ||
                      (category === 'ixp_pni' && (chip.id === 'ixp' || chip.id === 'pni')),
                  )}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', maxWidth: '100%', flex: isMobile ? '1 1 100%' : undefined }}>
              {tab === 'history' && (
                <div role="group" aria-label="History time window" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  {HISTORY_WINDOWS.map((win) => (
                    <button
                      key={win.id}
                      type="button"
                      onClick={() => setHistoryWindow(win.id)}
                      style={chipBtnStyle(historyWindow === win.id)}
                    >
                      {win.label}
                    </button>
                  ))}
                </div>
              )}

              <input
                type="search"
                className="net3d-mobile-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search site, device, provider, ASN, CID…"
                aria-label="Search WAN outages"
                style={{
                  minWidth: 'min(220px, 100%)',
                  maxWidth: '100%',
                  flex: isMobile ? '1 1 100%' : undefined,
                  padding: '4px 8px',
                  borderRadius: 5,
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  color: '#0f172a',
                  fontFamily: 'inherit',
                  fontSize: 10.5,
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          {/* Records List */}
          <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filteredRecords.length === 0 ? (
              <div style={{ padding: '24px 12px', textAlign: 'center', color: '#64748b', fontSize: 11 }}>
                <div>
                  {tabRecords.length === 0
                    ? tab === 'active'
                      ? isError
                        ? 'Unable to load active outages while telemetry feed is degraded.'
                        : 'No active WAN outages.'
                      : tab === 'admin_down'
                        ? 'No admin-down WAN links or BGP sessions.'
                        : 'No recovered WAN outages recorded yet.'
                    : 'No outages match the current filter.'}
                </div>
                {tabRecords.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCategory('all')
                      setQuery('')
                      if (tab === 'history') setHistoryWindow('all')
                    }}
                    style={{ ...chipBtnStyle(false), marginTop: 8 }}
                  >
                    Reset filters
                  </button>
                )}
              </div>
            ) : (
              filteredRecords.map((record) => (
                <OutageRow
                  key={`${record.id}:${record.startedAt}`}
                  mode={tab}
                  record={record}
                  nowMs={effectiveNowMs}
                  flaps24h={
                    tab === 'active'
                      ? countOutageFlapsInWindow(record.id, allEpisodeRecords, effectiveNowMs)
                      : 0
                  }
                  onZoom={onZoomOutage}
                  onInspect={onInspectOutage}
                />
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  )
})
