import { useId, useMemo, useState } from 'react'
import {
  formatBps,
  compactBps,
  HISTORY_RANGES,
  type BgpExternalCategoryFilter,
  type BgpExternalGroupBy,
  type BgpExternalHistoryResponse,
  type SeriesStats,
} from '@net3d/shared'
import type { BgpExternalRange } from '../hooks/useBgpExternalHistory'
import {
  buildInOutExternalSeries,
  buildStackedExternalChart,
  formatExternalHoverTime,
  formatExternalTimeTick,
  type BgpChartMode,
} from '../lib/bgpExternalChart'
import {
  buildPathSegments,
  nearestPointIndex,
  niceAxisMax,
} from '../lib/trafficChart'

export interface BgpExternalChartProps {
  data: BgpExternalHistoryResponse | undefined
  isLoading: boolean
  isFetching: boolean
  isError: boolean
  onRetry?: () => void
  range: BgpExternalRange
  onRangeChange: (range: BgpExternalRange) => void
  mode: BgpChartMode
  onModeChange: (mode: BgpChartMode) => void
  filter: BgpExternalCategoryFilter
  groupBy: BgpExternalGroupBy
  historyAvailable: boolean
  capacityBps?: number | null
  liveSampleCount?: number
  onHoverBandStubs?: (stubIds: readonly string[]) => void
}

const VB_W = 336
const VB_H = 140
const PAD_L = 42
const PAD_R = 8
const PAD_T = 8
const PAD_B = 20

const RX_COLOR = '#2563eb'
const TX_COLOR = '#059669'
const SCRUB_COLOR = '#ea580c'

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
  lineHeight: 1.3,
})

function formatStat(val: number | null): string {
  return val === null ? '—' : formatBps(val)
}

function StatsRow({ label, color, stats }: { label: string; color: string; stats: SeriesStats }) {
  return (
    <tr>
      <td style={{ padding: '2px 4px 2px 0', whiteSpace: 'nowrap', color: '#0f172a', fontWeight: 600 }}>
        <span
          style={{
            display: 'inline-block',
            width: 7,
            height: 7,
            borderRadius: 2,
            background: color,
            marginRight: 4,
          }}
        />
        {label}
      </td>
      <td style={{ padding: '2px 3px', textAlign: 'right', whiteSpace: 'nowrap' }}>{formatStat(stats.last)}</td>
      <td style={{ padding: '2px 3px', textAlign: 'right', whiteSpace: 'nowrap' }}>{formatStat(stats.avg)}</td>
      <td style={{ padding: '2px 3px', textAlign: 'right', whiteSpace: 'nowrap' }}>{formatStat(stats.p95)}</td>
      <td style={{ padding: '2px 0 2px 3px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600 }}>
        {formatStat(stats.max)}
      </td>
    </tr>
  )
}

export function BgpExternalChart({
  data,
  isLoading,
  isFetching,
  isError,
  onRetry,
  range,
  onRangeChange,
  mode,
  onModeChange,
  filter,
  groupBy,
  historyAvailable,
  capacityBps,
  liveSampleCount = 0,
  onHoverBandStubs,
}: BgpExternalChartProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const plotW = VB_W - PAD_L - PAD_R
  const plotH = VB_H - PAD_T - PAD_B
  const baselineY = PAD_T + plotH

  const stackedModel = useMemo(() => {
    if (!data || !data.available || mode === 'inout') return null
    return buildStackedExternalChart({
      data,
      mode,
      filter,
      groupBy,
      range,
      width: VB_W,
      height: VB_H,
      padL: PAD_L,
      padR: PAD_R,
      padT: PAD_T,
      padB: PAD_B,
    })
  }, [data, mode, filter, groupBy, range])

  const inOutChart = useMemo(() => {
    if (!data || !data.available || mode !== 'inout') return null
    const series = buildInOutExternalSeries(data, filter)
    const points = series.points
    if (points.length === 0) return null
    const minTs = points[0]![0]
    const maxTs = points[points.length - 1]![0]
    const spanTs = Math.max(1, maxTs - minTs)
    let rawMax = 0
    for (const [, rx, tx] of points) {
      if (rx !== null && rx > rawMax) rawMax = rx
      if (tx !== null && tx > rawMax) rawMax = tx
    }
    const showCapLine =
      capacityBps !== null && capacityBps !== undefined && capacityBps > 0 && rawMax > 0 && capacityBps <= rawMax * 2.5
    const yMax = niceAxisMax(showCapLine ? Math.max(rawMax, capacityBps!) : Math.max(rawMax, 1000))
    const xOf = (ts: number) => (points.length === 1 ? PAD_L + plotW / 2 : PAD_L + ((ts - minTs) / spanTs) * plotW)
    const yOf = (val: number) => PAD_T + plotH - (Math.min(val, yMax) / yMax) * plotH
    const maxGapSec = range === 'live' ? 35 : Math.max(data.stepSec * 2.5, 60)

    const rxSegs = buildPathSegments(
      points.map(([ts, rx]) => [ts, rx] as const),
      xOf,
      yOf,
      baselineY,
      maxGapSec,
    )
    const txSegs = buildPathSegments(
      points.map(([ts, , tx]) => [ts, tx] as const),
      xOf,
      yOf,
      baselineY,
      maxGapSec,
    )
    const yTicks = [0, 0.5, 1].map((frac) => ({ val: yMax * frac, y: yOf(yMax * frac) }))
    const xTickCount = points.length === 1 ? 1 : 4
    const xTicks = Array.from({ length: xTickCount }, (_, i) => {
      const ts = xTickCount === 1 ? minTs : Math.round(minTs + (spanTs * i) / (xTickCount - 1))
      return { ts, x: xOf(ts), label: formatExternalTimeTick(ts, range) }
    })

    return {
      points,
      rxStats: series.rxStats,
      txStats: series.txStats,
      minTs,
      maxTs,
      spanTs,
      yMax,
      capY: showCapLine && capacityBps ? yOf(capacityBps) : null,
      xOf,
      yOf,
      rxSegs,
      txSegs,
      yTicks,
      xTicks,
    }
  }, [data, mode, filter, capacityBps, plotW, plotH, baselineY, range])

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const relX = ((e.clientX - rect.left) / rect.width) * VB_W
    const clamped = Math.max(PAD_L, Math.min(PAD_L + plotW, relX))
    if (stackedModel && stackedModel.totalRxPoints.length > 0) {
      const ts = stackedModel.minTs + ((clamped - PAD_L) / plotW) * stackedModel.spanTs
      setHoverIdx(nearestPointIndex(stackedModel.totalRxPoints, ts))
    } else if (inOutChart && inOutChart.points.length > 0) {
      const ts = inOutChart.minTs + ((clamped - PAD_L) / plotW) * inOutChart.spanTs
      setHoverIdx(nearestPointIndex(inOutChart.points, ts))
    }
  }

  const stackedHover =
    stackedModel && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < stackedModel.timestamps.length
      ? stackedModel.breakdownAt(hoverIdx)
      : null
  const inOutHover =
    inOutChart && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < inOutChart.points.length
      ? inOutChart.points[hoverIdx]!
      : null

  const ranges: readonly BgpExternalRange[] = historyAvailable ? ['live', ...HISTORY_RANGES] : ['live']
  const modes: ReadonlyArray<{ id: BgpChartMode; label: string }> = [
    { id: 'upstream', label: 'By Upstream' },
    { id: 'category', label: 'Transit / IX' },
    { id: 'inout', label: 'In / Out' },
  ]

  const partialCoverage =
    range !== 'live' && data && data.available && data.totalLinks > 0 && data.matchedLinks < data.totalLinks

  return (
    <div
      style={{
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: 6,
        padding: '7px 8px',
        marginBottom: 8,
      }}
    >
      {/* Range selector */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, marginBottom: 5 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
          {ranges.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => {
                setHoverIdx(null)
                onRangeChange(r)
              }}
              style={chipStyle(range === r)}
            >
              {r === 'live' ? 'Live' : r}
            </button>
          ))}
        </div>
        {isFetching && range !== 'live' && (
          <span style={{ fontSize: 9.5, color: '#64748b' }}>updating…</span>
        )}
      </div>

      {/* Mode selector */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, marginBottom: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setHoverIdx(null)
                onModeChange(m.id)
              }}
              style={chipStyle(mode === m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
        {partialCoverage && (
          <span
            title={`Prometheus history matched ${data.matchedLinks} of ${data.totalLinks} external BGP ports`}
            style={{
              fontSize: 9.5,
              color: '#92400e',
              background: '#fffbeb',
              border: '1px solid #fde68a',
              borderRadius: 4,
              padding: '1px 5px',
              whiteSpace: 'nowrap',
            }}
          >
            {data.matchedLinks}/{data.totalLinks} ports
          </span>
        )}
      </div>

      {/* Loading / error / empty states */}
      {isError && range !== 'live' && !data?.available ? (
        <div style={{ padding: '14px 4px', textAlign: 'center', color: '#b91c1c', fontSize: 10.5 }}>
          <div>History temporarily unavailable</div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              style={{ ...chipStyle(false), marginTop: 6, color: '#1d4ed8', borderColor: '#93c5fd' }}
            >
              Retry
            </button>
          )}
        </div>
      ) : isLoading && range !== 'live' && !data?.available ? (
        <div style={{ padding: '18px 4px', textAlign: 'center', color: '#64748b', fontSize: 10.5 }}>
          Loading {range} external traffic history…
        </div>
      ) : range === 'live' && liveSampleCount < 1 && !stackedModel && !inOutChart ? (
        <div style={{ padding: '18px 4px', textAlign: 'center', color: '#64748b', fontSize: 10.5 }}>
          Collecting live 10s samples…
        </div>
      ) : !stackedModel && !inOutChart ? (
        <div style={{ padding: '16px 4px', textAlign: 'center', color: '#64748b', fontSize: 10.5 }}>
          No traffic samples in this scope
        </div>
      ) : (
        <>
          {/* SVG Plot (readout sits below SVG so hovering never shifts plot geometry under cursor) */}
          <svg
            viewBox={`0 0 ${VB_W} ${VB_H}`}
            style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible', cursor: 'crosshair' }}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
            role="img"
            aria-label="Global BGP external traffic graph"
          >
            {inOutChart && (
              <defs>
                <linearGradient id={`bgp-rx-${uid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={RX_COLOR} stopOpacity={0.25} />
                  <stop offset="100%" stopColor={RX_COLOR} stopOpacity={0.03} />
                </linearGradient>
              </defs>
            )}

            {/* Gridlines & Y ticks */}
            {(stackedModel?.yTicks ?? inOutChart?.yTicks ?? []).map((t, idx) => (
              <g key={idx}>
                <line
                  x1={PAD_L}
                  y1={t.y}
                  x2={VB_W - PAD_R}
                  y2={t.y}
                  stroke={idx === 0 ? '#cbd5e1' : '#e2e8f0'}
                  strokeWidth={idx === 0 ? 1 : 0.75}
                />
                <text
                  x={PAD_L - 4}
                  y={t.y + 3}
                  textAnchor="end"
                  fontSize={8.5}
                  fill="#64748b"
                >
                  {t.val === 0 ? '0' : compactBps(t.val)}
                </text>
              </g>
            ))}

            {/* X ticks */}
            {(stackedModel?.xTicks ?? inOutChart?.xTicks ?? []).map((t, idx, arr) => (
              <text
                key={idx}
                x={t.x}
                y={VB_H - 5}
                textAnchor={arr.length === 1 ? 'middle' : idx === 0 ? 'start' : idx === arr.length - 1 ? 'end' : 'middle'}
                fontSize={8.5}
                fill="#64748b"
              >
                {t.label}
              </text>
            ))}

            {/* Stacked area bands */}
            {stackedModel &&
              stackedModel.bands.map((band) => (
                <g key={band.key}>
                  {band.areaPaths.map((d, i) => (
                    <path key={`a-${i}`} d={d} fill={band.color} fillOpacity={0.32} />
                  ))}
                  {band.topLinePaths.map((d, i) => (
                    <path
                      key={`l-${i}`}
                      d={d}
                      fill="none"
                      stroke={band.color}
                      strokeWidth={1.25}
                      strokeLinejoin="round"
                    />
                  ))}
                </g>
              ))}

            {/* Dashed scrub overlay in category mode */}
            {stackedModel &&
              stackedModel.scrubLinePaths.map((d, i) => (
                <path
                  key={`scrub-${i}`}
                  d={d}
                  fill="none"
                  stroke={SCRUB_COLOR}
                  strokeWidth={1.5}
                  strokeDasharray="4 2.5"
                />
              ))}

            {/* In / Out mode curves */}
            {inOutChart && (
              <>
                {inOutChart.capY !== null && (
                  <line
                    x1={PAD_L}
                    y1={inOutChart.capY}
                    x2={VB_W - PAD_R}
                    y2={inOutChart.capY}
                    stroke="#94a3b8"
                    strokeWidth={0.9}
                    strokeDasharray="3 3"
                  />
                )}
                {inOutChart.rxSegs.areas.map((d, i) => (
                  <path key={`rxa-${i}`} d={d} fill={`url(#bgp-rx-${uid})`} />
                ))}
                {inOutChart.rxSegs.lines.map((d, i) => (
                  <path
                    key={`rxl-${i}`}
                    d={d}
                    fill="none"
                    stroke={RX_COLOR}
                    strokeWidth={1.5}
                    strokeLinejoin="round"
                  />
                ))}
                {inOutChart.txSegs.lines.map((d, i) => (
                  <path
                    key={`txl-${i}`}
                    d={d}
                    fill="none"
                    stroke={TX_COLOR}
                    strokeWidth={1.35}
                    strokeLinejoin="round"
                  />
                ))}
              </>
            )}

            {/* Hover crosshair */}
            {stackedModel && stackedHover && (
              <g>
                <line
                  x1={stackedModel.xOf(stackedHover.ts)}
                  y1={PAD_T}
                  x2={stackedModel.xOf(stackedHover.ts)}
                  y2={baselineY}
                  stroke="#475569"
                  strokeWidth={0.9}
                  strokeDasharray="2 2"
                />
                {stackedHover.totalBps !== null && (
                  <circle
                    cx={stackedModel.xOf(stackedHover.ts)}
                    cy={stackedModel.yOf(stackedHover.totalBps)}
                    r={2.8}
                    fill="#1d4ed8"
                    stroke="#ffffff"
                    strokeWidth={1}
                  />
                )}
              </g>
            )}

            {inOutChart && inOutHover && (
              <g>
                <line
                  x1={inOutChart.xOf(inOutHover[0])}
                  y1={PAD_T}
                  x2={inOutChart.xOf(inOutHover[0])}
                  y2={baselineY}
                  stroke="#475569"
                  strokeWidth={0.9}
                  strokeDasharray="2 2"
                />
                {inOutHover[1] !== null && (
                  <circle
                    cx={inOutChart.xOf(inOutHover[0])}
                    cy={inOutChart.yOf(inOutHover[1])}
                    r={2.8}
                    fill={RX_COLOR}
                    stroke="#ffffff"
                    strokeWidth={1}
                  />
                )}
                {inOutHover[2] !== null && (
                  <circle
                    cx={inOutChart.xOf(inOutHover[0])}
                    cy={inOutChart.yOf(inOutHover[2])}
                    r={2.5}
                    fill={TX_COLOR}
                    stroke="#ffffff"
                    strokeWidth={1}
                  />
                )}
              </g>
            )}
          </svg>

          {/* Hover breakdown readout below SVG so hovering near the top never shifts the plot */}
          <div
            style={{
              minHeight: 18,
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '2px 8px',
              fontSize: 9.5,
              color: stackedHover || inOutHover ? '#334155' : '#94a3b8',
              background: stackedHover || inOutHover ? '#ffffff' : 'transparent',
              border: stackedHover || inOutHover ? '1px solid #e2e8f0' : '1px solid transparent',
              borderRadius: 4,
              padding: '2px 6px',
              marginTop: 3,
            }}
          >
            {stackedHover ? (
              <>
                <strong style={{ color: '#0f172a' }}>{formatExternalHoverTime(stackedHover.ts, range)}</strong>
                <span>
                  Total <strong>{stackedHover.totalBps !== null ? formatBps(stackedHover.totalBps) : '—'}</strong>
                </span>
                {stackedHover.items.slice(0, 3).map((it) => (
                  <span key={it.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 1, background: it.color }} />
                    {it.label}: {compactBps(it.bps)}
                  </span>
                ))}
                {stackedHover.scrubBps !== null && stackedHover.scrubBps > 0 && (
                  <span style={{ color: SCRUB_COLOR, fontWeight: 600 }}>
                    Scrub: {compactBps(stackedHover.scrubBps)}
                  </span>
                )}
              </>
            ) : inOutHover ? (
              <>
                <strong style={{ color: '#0f172a' }}>{formatExternalHoverTime(inOutHover[0], range)}</strong>
                <span style={{ color: RX_COLOR, fontWeight: 600 }}>
                  ↓ {inOutHover[1] !== null ? formatBps(inOutHover[1]) : '—'}
                </span>
                <span style={{ color: TX_COLOR, fontWeight: 600 }}>
                  ↑ {inOutHover[2] !== null ? formatBps(inOutHover[2]) : '—'}
                </span>
              </>
            ) : (
              <span>Hover graph for breakdown</span>
            )}
          </div>

          {/* Stacked legend swatches */}
          {stackedModel && stackedModel.bands.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px 8px', marginTop: 4, fontSize: 9.5, color: '#475569' }}>
              {stackedModel.bands.map((band) => (
                <span
                  key={band.key}
                  onMouseEnter={() => onHoverBandStubs?.(band.stubIds)}
                  onMouseLeave={() => onHoverBandStubs?.([])}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: band.stubIds.length ? 'pointer' : 'default' }}
                >
                  <span style={{ width: 7, height: 7, borderRadius: 2, background: band.color, flexShrink: 0 }} />
                  <span>{band.label}</span>
                </span>
              ))}
              {stackedModel.scrubLinePaths.length > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: SCRUB_COLOR }}>
                  <span style={{ width: 9, borderTop: `2px dashed ${SCRUB_COLOR}` }} />
                  <span>Scrub</span>
                </span>
              )}
            </div>
          )}

          {/* Live single-sample note */}
          {range === 'live' && liveSampleCount === 1 && (
            <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 3 }}>
              1 sample captured · updating every 10s
            </div>
          )}

          {/* Stats table */}
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 5, fontSize: 9.5, color: '#334155' }}>
            <thead>
              <tr style={{ color: '#64748b', borderBottom: '1px solid #e2e8f0' }}>
                <th style={{ textAlign: 'left', fontWeight: 500, paddingBottom: 2 }}>Series</th>
                <th style={{ textAlign: 'right', fontWeight: 500, paddingBottom: 2 }}>Last</th>
                <th style={{ textAlign: 'right', fontWeight: 500, paddingBottom: 2 }}>Avg</th>
                <th style={{ textAlign: 'right', fontWeight: 500, paddingBottom: 2 }}>95th</th>
                <th style={{ textAlign: 'right', fontWeight: 500, paddingBottom: 2 }}>Peak</th>
              </tr>
            </thead>
            <tbody>
              {stackedModel && <StatsRow label="↓ In" color={RX_COLOR} stats={stackedModel.rxStats} />}
              {inOutChart && (
                <>
                  <StatsRow label="↓ In" color={RX_COLOR} stats={inOutChart.rxStats} />
                  <StatsRow label="↑ Out" color={TX_COLOR} stats={inOutChart.txStats} />
                </>
              )}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}
