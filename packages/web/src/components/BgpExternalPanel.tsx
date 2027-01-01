import { memo, useEffect, useMemo, useState } from 'react'
import {
  formatBps,
  compactBps,
  formatCapacityShort,
  formatPacketBytes,
  formatPpsCompact,
  rankBgpUpstreams,
  summarizeBgpExternalTraffic,
  type BgpExternalCategoryFilter,
  type BgpExternalGroupBy,
  type BgpExternalHistoryResponse,
  type BgpExternalStub,
  type BgpExternalTrafficCategory,
  type BgpUpstreamRow,
  type HistoryRange,
} from '@net3d/shared'
import {
  liveBufferToHistoryResponse,
  useBgpExternalHistory,
  type BgpExternalRange,
  type LiveBgpSnapshot,
} from '../hooks/useBgpExternalHistory'
import {
  CATEGORY_SERIES_META,
  UPSTREAM_SERIES_COLORS,
  resolveUpstreamBandColors,
  type BgpChartMode,
} from '../lib/bgpExternalChart'
import { theme } from '../theme'
import { BgpExternalChart } from './BgpExternalChart'

export interface BgpExternalHistoryQueryState {
  data?: BgpExternalHistoryResponse
  isLoading?: boolean
  isFetching?: boolean
  isError?: boolean
  refetch?: () => void
}

export interface BgpExternalPanelProps {
  stubs: readonly BgpExternalStub[]
  liveSamples: readonly LiveBgpSnapshot[]
  historyAvailable: boolean
  open: boolean
  onToggleOpen: () => void
  onHoverStubs: (stubIds: readonly string[]) => void
  onSelectStub: (stubId: string) => void
  /** Optional initial state overrides for deterministic SSR unit tests. */
  initialRange?: BgpExternalRange
  initialChartMode?: BgpChartMode
  initialGroupBy?: BgpExternalGroupBy
  /** Optional history override for deterministic SSR tests (skips hook fetch). */
  historyOverride?: BgpExternalHistoryQueryState
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}

/** Mounted only when Prometheus history is actively needed, so no-Prometheus/SSR paths never call useQuery. */
function BgpExternalHistoryBridge({
  range,
  children,
}: {
  range: HistoryRange
  children: (state: BgpExternalHistoryQueryState) => React.ReactNode
}) {
  const query = useBgpExternalHistory(range, true)
  return (
    <>
      {children({
        data: query.data,
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        isError: query.isError,
        refetch: () => {
          void query.refetch()
        },
      })}
    </>
  )
}

const filterChipStyle = (active: boolean): React.CSSProperties => ({
  border: `1px solid ${active ? '#0e7490' : '#cbd5e1'}`,
  background: active ? '#ecfeff' : '#ffffff',
  color: active ? '#0e7490' : '#475569',
  borderRadius: 5,
  padding: '2px 7px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 10,
  fontWeight: active ? 700 : 500,
  whiteSpace: 'nowrap',
})

const toggleChipStyle = (active: boolean): React.CSSProperties => ({
  border: `1px solid ${active ? '#2563eb' : '#cbd5e1'}`,
  background: active ? '#eff6ff' : '#ffffff',
  color: active ? '#1d4ed8' : '#475569',
  borderRadius: 4,
  padding: '1px 6px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 9.5,
  fontWeight: active ? 700 : 500,
})

function BgpExternalPanelInner({
  stubs,
  liveSamples,
  historyAvailable,
  open,
  onToggleOpen,
  onHoverStubs,
  onSelectStub,
  initialRange,
  initialChartMode = 'upstream',
  initialGroupBy = 'pop',
  historyOverride,
  mobile = false,
}: BgpExternalPanelProps) {
  const [range, setRange] = useState<BgpExternalRange>(
    () => initialRange ?? (historyAvailable ? '1h' : 'live'),
  )
  const [chartMode, setChartMode] = useState<BgpChartMode>(initialChartMode)
  const [filter, setFilter] = useState<BgpExternalCategoryFilter>('all')
  const [groupBy, setGroupBy] = useState<BgpExternalGroupBy>(initialGroupBy)
  const [expandedProviders, setExpandedProviders] = useState<ReadonlySet<string>>(() => new Set())

  const effectiveRange: BgpExternalRange = historyAvailable ? range : 'live'
  useEffect(() => {
    if (!historyAvailable && range !== 'live') setRange('live')
  }, [historyAvailable, range])

  const summary = useMemo(() => summarizeBgpExternalTraffic(stubs), [stubs])

  const effectiveFilter: BgpExternalCategoryFilter =
    filter !== 'all' && summary.categoryStubCounts[filter] === 0 ? 'all' : filter

  const activeTotals = effectiveFilter === 'all' ? summary.total : summary.byCategory[effectiveFilter]

  const rows = useMemo(
    () => rankBgpUpstreams(stubs, { filter: effectiveFilter, groupBy }),
    [stubs, effectiveFilter, groupBy],
  )

  const liveHistoryData = useMemo(
    () => (effectiveRange === 'live' ? liveBufferToHistoryResponse(liveSamples, stubs) : undefined),
    [effectiveRange, liveSamples, stubs],
  )

  const hasActiveScrub = summary.scrub.activeCount > 0

  if (!mobile && !open) {
    return (
      <button
        type="button"
        onClick={onToggleOpen}
        aria-expanded={false}
        aria-label="Expand external traffic panel"
        style={{
          pointerEvents: 'auto',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '5px 10px',
          borderRadius: 999,
          background: theme.hud.background,
          border: `1.5px solid ${hasActiveScrub ? theme.alert.error : theme.hud.border}`,
          boxShadow: theme.hud.shadow,
          backdropFilter: 'blur(8px)',
          fontFamily: 'ui-monospace, monospace',
          fontSize: 11,
          color: theme.text.primary,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        <span style={{ fontWeight: 700, color: '#0e7490' }}>EXT</span>
        <span style={{ color: '#1d4ed8', fontWeight: 700 }}>↓ {compactBps(summary.total.rxBps)}</span>
        <span style={{ color: '#94a3b8' }}>·</span>
        <span style={{ color: '#047857', fontWeight: 600 }}>↑ {compactBps(summary.total.txBps)}</span>
        {hasActiveScrub && (
          <span
            style={{
              background: theme.alert.error,
              color: '#ffffff',
              borderRadius: 4,
              padding: '0 4px',
              fontSize: 9.5,
              fontWeight: 700,
            }}
          >
            SCRUB
          </span>
        )}
        <span style={{ color: '#64748b', fontSize: 10 }}>▾</span>
      </button>
    )
  }

  const toggleProviderExpand = (key: string) => {
    setExpandedProviders((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const renderCard = (promQuery: BgpExternalHistoryQueryState) => {
    const chartData = effectiveRange === 'live' ? liveHistoryData : promQuery.data
    const chartIsLoading = effectiveRange === 'live' ? false : Boolean(promQuery.isLoading)
    const chartIsFetching = effectiveRange === 'live' ? false : Boolean(promQuery.isFetching)
    const chartIsError = effectiveRange === 'live' ? false : Boolean(promQuery.isError)

    // Align ranked-row dot colors with stacked "By Upstream" bands without rebuilding chart geometry
    const bandColorByKey =
      chartMode === 'upstream'
        ? resolveUpstreamBandColors(chartData, effectiveFilter, groupBy)
        : new Map<string, string>()

    const otherSlate = UPSTREAM_SERIES_COLORS[UPSTREAM_SERIES_COLORS.length - 1]!
    const rowColor = (row: BgpUpstreamRow): string =>
      bandColorByKey.get(row.key) ??
      (chartMode === 'upstream' && bandColorByKey.size > 0
        ? otherSlate
        : CATEGORY_SERIES_META[row.category].color)

    const categoryChips: Array<{ id: BgpExternalCategoryFilter; label: string; rxBps: number | null }> = [
      { id: 'all', label: 'All', rxBps: null },
      ...(['transit', 'ixp', 'pni'] as const)
        .filter((cat) => summary.categoryStubCounts[cat] > 0)
        .map((cat: BgpExternalTrafficCategory) => ({
          id: cat as BgpExternalCategoryFilter,
          label: CATEGORY_SERIES_META[cat].label,
          rxBps: summary.byCategory[cat].rxBps,
        })),
    ]

    const capShort = formatCapacityShort(activeTotals.capacityBps)
    const pktBytesLabel = formatPacketBytes(activeTotals.avgRxPktBytes)

    return (
      <section
        aria-label="External Traffic"
        style={
          mobile
            ? {
                pointerEvents: 'auto',
                width: '100%',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                fontFamily: 'ui-monospace, monospace',
                fontSize: 11,
                color: theme.text.primary,
              }
            : {
                pointerEvents: 'auto',
                width: 360,
                maxWidth: 'calc(100vw - 32px)',
                flex: '0 1 auto',
                maxHeight: '100%',
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                background: theme.hud.background,
                border: `1px solid ${theme.hud.border}`,
                borderRadius: 10,
                boxShadow: theme.hud.shadow,
                backdropFilter: 'blur(8px)',
                fontFamily: 'ui-monospace, monospace',
                fontSize: 11,
                color: theme.text.primary,
                overflow: 'hidden',
              }
        }
      >
        {/* Fixed header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '7px 10px',
            borderBottom: '1px solid #e2e8f0',
            background: 'rgba(248, 250, 252, 0.9)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 700, letterSpacing: '0.03em', color: '#0f172a' }}>EXTERNAL TRAFFIC</span>
            <span style={{ fontSize: 9.5, color: '#64748b' }}>BGP</span>
            {activeTotals.staleLinks > 0 && (
              <span
                title={
                  activeTotals.allStale
                    ? 'All external gNMI port rates are stale (last known values shown)'
                    : `${activeTotals.staleLinks} of ${activeTotals.linksTotal} ports have stale gNMI rates`
                }
                style={{
                  fontSize: 9.5,
                  color: '#92400e',
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: 4,
                  padding: '0 4px',
                  fontWeight: 600,
                }}
              >
                {activeTotals.allStale ? 'stale' : `${activeTotals.staleLinks} stale`}
              </span>
            )}
          </div>
          {!mobile && (
            <button
              type="button"
              onClick={onToggleOpen}
              aria-expanded={true}
              aria-label="Collapse external traffic panel"
              title="Collapse External Traffic panel"
              style={{
                border: '1px solid #cbd5e1',
                background: '#ffffff',
                color: '#475569',
                borderRadius: 5,
                padding: '1px 6px',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 10,
              }}
            >
              ▴
            </button>
          )}
        </div>

        {/* Active DDoS Scrubbing alert banner (isolated from global total) */}
        {hasActiveScrub && (
          <div
            style={{
              background: theme.alert.errorBg,
              borderBottom: `1px solid ${theme.alert.errorBorder}`,
              padding: '5px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              flexShrink: 0,
            }}
          >
            {summary.scrub.activeStubs.map((s) => (
              <button
                key={s.id}
                type="button"
                onMouseEnter={() => onHoverStubs([s.id])}
                onMouseLeave={() => onHoverStubs([])}
                onClick={() => onSelectStub(s.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  fontSize: 10.5,
                  color: theme.alert.errorDark,
                  textAlign: 'left',
                  width: '100%',
                }}
              >
                <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  ⚠ SCRUB ACTIVE · {s.label} ({s.site})
                </span>
                <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                  {s.peakBps !== null ? compactBps(s.peakBps) : 'active'}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Global live counters + category filter chips */}
        <div style={{ padding: '8px 10px 7px', borderBottom: '1px solid #e2e8f0', flexShrink: 0 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 4 }}>
            <div>
              <div style={{ fontSize: 9.5, color: '#64748b', fontWeight: 600 }}>INBOUND (RX)</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#1d4ed8', lineHeight: 1.25 }}>
                ↓ {activeTotals.rxBps !== null ? formatBps(activeTotals.rxBps) : '—'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 9.5, color: '#64748b', fontWeight: 600 }}>OUTBOUND (TX)</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#047857', lineHeight: 1.25 }}>
                ↑ {activeTotals.txBps !== null ? formatBps(activeTotals.txBps) : '—'}
              </div>
            </div>
          </div>

          {/* Utilization / PPS / packet size sub-line */}
          <div style={{ fontSize: 10, color: '#475569', marginBottom: 6, display: 'flex', flexWrap: 'wrap', gap: '0 6px' }}>
            {activeTotals.utilPct !== null && capShort && (
              <span>
                {activeTotals.utilPct.toFixed(1)}% of {capShort}
              </span>
            )}
            {activeTotals.rxPps !== null && (
              <span>
                {activeTotals.utilPct !== null && capShort ? '· ' : ''}
                {formatPpsCompact(activeTotals.rxPps)}
              </span>
            )}
            {pktBytesLabel && <span>· {pktBytesLabel} avg</span>}
          </div>

          {/* Category filter chips */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {categoryChips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilter(chip.id)}
                style={filterChipStyle(effectiveFilter === chip.id)}
              >
                {chip.label}
                {chip.rxBps !== null ? ` ${compactBps(chip.rxBps)}` : ''}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable body: Chart + Ranked upstreams */}
        <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '8px 10px 10px' }}>
          <BgpExternalChart
            data={chartData}
            isLoading={chartIsLoading}
            isFetching={chartIsFetching}
            isError={chartIsError}
            onRetry={promQuery.refetch}
            range={effectiveRange}
            onRangeChange={setRange}
            mode={chartMode}
            onModeChange={setChartMode}
            filter={effectiveFilter}
            groupBy={groupBy}
            historyAvailable={historyAvailable}
            capacityBps={activeTotals.capacityBps}
            liveSampleCount={liveSamples.length}
            onHoverBandStubs={onHoverStubs}
          />

          {/* Ranked upstreams header */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 6,
            }}
          >
            <span style={{ fontSize: 10, fontWeight: 700, color: '#475569', letterSpacing: '0.03em' }}>
              UPSTREAMS BY INBOUND
            </span>
            <div style={{ display: 'flex', gap: 3 }}>
              <button type="button" onClick={() => setGroupBy('pop')} style={toggleChipStyle(groupBy === 'pop')}>
                PoP
              </button>
              <button
                type="button"
                onClick={() => setGroupBy('provider')}
                style={toggleChipStyle(groupBy === 'provider')}
              >
                Provider
              </button>
            </div>
          </div>

          {/* Ranked upstream rows */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {rows.map((row) => {
              const hasMultiPop = Boolean(row.subRows && row.subRows.length > 1)
              const isExpanded = hasMultiPop && expandedProviders.has(row.key)
              const dotColor = rowColor(row)
              const shareWidth =
                row.sharePct !== null && row.sharePct > 0 ? Math.min(100, Math.max(2, row.sharePct)) : 0
              const rowCap = formatCapacityShort(row.capacityBps)

              return (
                <div key={row.key}>
                  <button
                    type="button"
                    onMouseEnter={() => onHoverStubs(row.stubIds)}
                    onMouseLeave={() => onHoverStubs([])}
                    onClick={() => {
                      if (hasMultiPop) toggleProviderExpand(row.key)
                      else onSelectStub(row.primaryStubId)
                    }}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      background: '#ffffff',
                      border: `1px solid ${row.isDown ? theme.alert.downBorder : '#e2e8f0'}`,
                      borderRadius: 6,
                      padding: '5px 7px',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      color: theme.text.primary,
                      display: 'block',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          minWidth: 0,
                          overflow: 'hidden',
                        }}
                      >
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            background: dotColor,
                            flexShrink: 0,
                          }}
                        />
                        <span
                          style={{
                            fontWeight: 600,
                            fontSize: 11,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {row.label}
                        </span>
                        <span style={{ fontSize: 9.5, color: '#64748b', whiteSpace: 'nowrap' }}>
                          {hasMultiPop ? `${row.sites.length} PoPs ${isExpanded ? '▴' : '▾'}` : `(${row.sites[0]})`}
                        </span>
                        {row.isDown && (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              color: '#ffffff',
                              background: theme.alert.down,
                              borderRadius: 3,
                              padding: '0 4px',
                              flexShrink: 0,
                            }}
                          >
                            DOWN
                          </span>
                        )}
                        {row.stale && (
                          <span
                            style={{
                              fontSize: 9,
                              color: '#92400e',
                              background: '#fffbeb',
                              border: '1px solid #fde68a',
                              borderRadius: 3,
                              padding: '0 3px',
                              flexShrink: 0,
                            }}
                          >
                            stale
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <span style={{ fontWeight: 700, color: '#1d4ed8', fontSize: 11 }}>
                          ↓ {compactBps(row.rxBps)}
                        </span>
                        <span style={{ fontSize: 9.5, color: '#64748b', minWidth: 26, textAlign: 'right' }}>
                          {row.sharePct !== null ? `${Math.round(row.sharePct)}%` : '—'}
                        </span>
                      </div>
                    </div>

                    {/* Share bar */}
                    <div
                      style={{
                        height: 3,
                        background: '#f1f5f9',
                        borderRadius: 2,
                        marginTop: 4,
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${shareWidth}%`,
                          height: '100%',
                          background: dotColor,
                          borderRadius: 2,
                        }}
                      />
                    </div>

                    {/* Capacity / utilization / PPS sub-line */}
                    <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 3, display: 'flex', gap: 6 }}>
                      {rowCap && <span>{rowCap}</span>}
                      {row.utilPct !== null && <span>· {Math.round(row.utilPct)}% cap</span>}
                      {row.rxPps !== null && <span>· {formatPpsCompact(row.rxPps)}</span>}
                    </div>
                  </button>

                  {/* Expanded per-PoP sub-rows in Provider mode */}
                  {isExpanded && row.subRows && (
                    <div style={{ marginLeft: 12, marginTop: 3, display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {row.subRows.map((sub) => (
                        <button
                          key={sub.key}
                          type="button"
                          onMouseEnter={() => onHoverStubs(sub.stubIds)}
                          onMouseLeave={() => onHoverStubs([])}
                          onClick={() => onSelectStub(sub.primaryStubId)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            background: '#f8fafc',
                            border: '1px solid #e2e8f0',
                            borderRadius: 5,
                            padding: '4px 7px',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            fontSize: 10.5,
                            color: theme.text.primary,
                          }}
                        >
                          <span style={{ fontWeight: 600 }}>
                            {sub.sites[0]}
                            {sub.isDown ? ' · DOWN' : ''}
                          </span>
                          <span style={{ display: 'inline-flex', gap: 6 }}>
                            <strong style={{ color: '#1d4ed8' }}>↓ {compactBps(sub.rxBps)}</strong>
                            <span style={{ color: '#64748b' }}>
                              {sub.sharePct !== null ? `${Math.round(sub.sharePct)}%` : '—'}
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </section>
    )
  }

  if (historyOverride !== undefined) {
    return renderCard(historyOverride)
  }
  if (!historyAvailable || effectiveRange === 'live') {
    return renderCard({})
  }
  return <BgpExternalHistoryBridge range={effectiveRange}>{renderCard}</BgpExternalHistoryBridge>
}

export const BgpExternalPanel = memo(BgpExternalPanelInner)
