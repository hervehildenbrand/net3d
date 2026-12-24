import { useId, useMemo, useState } from 'react'
import {
  formatBps,
  HISTORY_RANGES,
  type HistoryRange,
  type OutageInterval,
  type SeriesStats,
  type TrafficHistoryResponse,
} from '@net3d/shared'
import { formatPct } from '../lib/liveTelemetry'
import {
  buildPathSegments,
  formatErrorRate,
  formatTimeTick,
  formatTooltipTime,
  nearestPointIndex,
  niceAxisMax,
} from '../lib/trafficChart'

export interface TrafficHistoryChartProps {
  data: TrafficHistoryResponse | undefined
  isLoading: boolean
  isFetching: boolean
  isError: boolean
  onRetry?: () => void
  range: HistoryRange
  onRangeChange: (range: HistoryRange) => void
  includeErrors: boolean
  onToggleErrors: () => void
  rxLabel?: string
  txLabel?: string
  capacityBps?: number | null
  compact?: boolean
  /** Optional IS-IS outage/maintenance intervals rendered as shaded vertical bands behind RX/TX curves. */
  outageBands?: readonly OutageInterval[]
}

const RX_COLOR = '#2563eb'
const TX_COLOR = '#059669'
const ERR_IN_COLOR = '#dc2626'
const ERR_OUT_COLOR = '#f97316'
const DISC_IN_COLOR = '#d97706'
const DISC_OUT_COLOR = '#9333ea'

const VB_W = 360
const PAD_L = 48
const PAD_R = 8
const PAD_T = 10
const PAD_B = 22

const chipStyle = (active: boolean, tone?: 'warn'): React.CSSProperties => ({
  border: `1px solid ${active ? (tone === 'warn' ? '#dc2626' : '#2563eb') : '#cbd5e1'}`,
  background: active ? (tone === 'warn' ? '#fef2f2' : '#eff6ff') : '#ffffff',
  color: active ? (tone === 'warn' ? '#b91c1c' : '#1d4ed8') : '#475569',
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

function StatsRow({
  label,
  color,
  stats,
}: {
  label: string
  color: string
  stats: SeriesStats
}) {
  return (
    <tr>
      <td style={{ padding: '2px 4px 2px 0', whiteSpace: 'nowrap', color: '#0f172a', fontWeight: 600 }}>
        <span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: 2, background: color, marginRight: 5 }} />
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

export function TrafficHistoryChart({
  data,
  isLoading,
  isFetching,
  isError,
  onRetry,
  range,
  onRangeChange,
  includeErrors,
  onToggleErrors,
  rxLabel = '↓ In',
  txLabel = '↑ Out',
  capacityBps,
  compact = false,
  outageBands,
}: TrafficHistoryChartProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const vbH = compact ? 132 : 168
  const plotW = VB_W - PAD_L - PAD_R
  const plotH = vbH - PAD_T - PAD_B
  const baselineY = PAD_T + plotH

  const points = data?.points ?? []
  const stepSec = data?.stepSec ?? 300
  const maxGapSec = Math.max(stepSec * 2.5, 180)
  const capBps = capacityBps ?? data?.capacityBps ?? null

  const chart = useMemo(() => {
    if (points.length === 0) return null
    const minTs = points[0]![0]
    const maxTs = points[points.length - 1]![0]
    const spanTs = Math.max(1, maxTs - minTs)
    let rawMax = 0
    for (const [, rx, tx] of points) {
      if (rx !== null && rx > rawMax) rawMax = rx
      if (tx !== null && tx > rawMax) rawMax = tx
    }
    const showCapLine = capBps !== null && capBps > 0 && rawMax > 0 && capBps <= rawMax * 2.5
    const yMax = niceAxisMax(showCapLine ? Math.max(rawMax, capBps!) : Math.max(rawMax, 1000))
    const xOf = (ts: number) => PAD_L + ((ts - minTs) / spanTs) * plotW
    const yOf = (val: number) => PAD_T + plotH - (Math.min(val, yMax) / yMax) * plotH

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

    const yTicks = [0, 0.5, 1].map((frac) => ({
      val: yMax * frac,
      y: yOf(yMax * frac),
    }))
    const xTickCount = 4
    const xTicks = Array.from({ length: xTickCount }, (_, i) => {
      const ts = minTs + (spanTs * i) / (xTickCount - 1)
      return { ts, x: xOf(ts), label: formatTimeTick(ts, range) }
    })

    return {
      minTs,
      maxTs,
      spanTs,
      yMax,
      showCapLine,
      capY: showCapLine && capBps ? yOf(capBps) : null,
      xOf,
      yOf,
      rxSegs,
      txSegs,
      yTicks,
      xTicks,
    }
  }, [points, capBps, plotW, plotH, baselineY, maxGapSec, range])

  const visibleOutageBands = useMemo(() => {
    if (!chart || !outageBands || outageBands.length === 0) return []
    const plotRight = PAD_L + plotW
    const out: Array<{ x: number; width: number; kind: OutageInterval['kind'] }> = []
    for (const band of outageBands) {
      if (!Number.isFinite(band.startSec) || !Number.isFinite(band.endSec) || band.endSec <= band.startSec) {
        continue
      }
      if (band.endSec <= chart.minTs || band.startSec >= chart.maxTs) continue
      const clampedStart = Math.max(band.startSec, chart.minTs)
      const clampedEnd = Math.min(band.endSec, chart.maxTs)
      const x1 = chart.xOf(clampedStart)
      const x2 = chart.xOf(clampedEnd)
      const width = Math.max(1.5, x2 - x1)
      const x = Math.min(x1, plotRight - width)
      out.push({
        x: Number(x.toFixed(1)),
        width: Number(Math.min(width, plotW).toFixed(1)),
        kind: band.kind,
      })
    }
    return out
  }, [chart, outageBands, plotW])

  const hasDownBand = visibleOutageBands.some((b) => b.kind === 'down')
  const hasMaintBand = visibleOutageBands.some((b) => b.kind === 'maint')

  const errChart = useMemo(() => {
    const errPoints = data?.errors?.points
    if (!includeErrors || !errPoints || errPoints.length === 0 || !chart) return null
    const errH = 74
    const ePlotH = errH - 8 - 14
    const eBaseY = 8 + ePlotH
    let maxE = 0
    for (const [, ie, oe, id, od] of errPoints) {
      for (const v of [ie, oe, id, od]) {
        if (v !== null && v > maxE) maxE = v
      }
    }
    const yMax = maxE > 0 ? niceAxisMax(maxE) : 1
    const yOf = (v: number) => 8 + ePlotH - (Math.min(v, yMax) / yMax) * ePlotH
    return {
      vbH: errH,
      eBaseY,
      yMax,
      yOf,
      inErr: buildPathSegments(errPoints.map(([ts, v]) => [ts, v] as const), chart.xOf, yOf, eBaseY, maxGapSec),
      outErr: buildPathSegments(errPoints.map(([ts, , v]) => [ts, v] as const), chart.xOf, yOf, eBaseY, maxGapSec),
      inDisc: buildPathSegments(errPoints.map(([ts, , , v]) => [ts, v] as const), chart.xOf, yOf, eBaseY, maxGapSec),
      outDisc: buildPathSegments(errPoints.map(([ts, , , , v]) => [ts, v] as const), chart.xOf, yOf, eBaseY, maxGapSec),
    }
  }, [includeErrors, data?.errors?.points, chart, maxGapSec])

  const activePoint =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length ? points[hoverIdx]! : null

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!chart || points.length === 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const relX = ((e.clientX - rect.left) / rect.width) * VB_W
    const clamped = Math.max(PAD_L, Math.min(PAD_L + plotW, relX))
    const ts = chart.minTs + ((clamped - PAD_L) / plotW) * chart.spanTs
    setHoverIdx(nearestPointIndex(points, ts))
  }

  const errTotals = data?.errors?.totals
  const totalErr = errTotals ? errTotals.inErr + errTotals.outErr : 0
  const totalDisc = errTotals ? errTotals.inDisc + errTotals.outDisc : 0

  return (
    <div
      style={{
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: 6,
        padding: compact ? '7px 8px' : '8px 10px',
        fontFamily: 'ui-monospace, monospace',
        fontSize: 10.5,
        color: '#334155',
      }}
    >
      {/* Controls bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
        <div style={{ display: 'flex', gap: 3 }}>
          {HISTORY_RANGES.map((r) => (
            <button key={r} type="button" onClick={() => onRangeChange(r)} style={chipStyle(range === r)}>
              {r}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {isFetching && !isLoading && (
            <span style={{ fontSize: 9.5, color: '#64748b' }}>updating…</span>
          )}
          {isError && data && !isFetching && (
            <span role="status" style={{ fontSize: 9.5, color: '#b91c1c' }}>refresh failed</span>
          )}
          <button
            type="button"
            onClick={onToggleErrors}
            style={chipStyle(includeErrors, 'warn')}
            title="Show interface errors and discards rate"
          >
            Err/Disc
          </button>
        </div>
      </div>

      {/* Loading / Error / Empty states */}
      {isLoading && !data && (
        <div style={{ padding: '24px 0', textAlign: 'center', color: '#64748b', fontSize: 11 }}>
          loading {range} history…
        </div>
      )}

      {isError && !data && (
        <div style={{ padding: '16px 6px', textAlign: 'center', color: '#b91c1c', fontSize: 11 }}>
          <div>History telemetry unavailable</div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              style={{
                marginTop: 6,
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: 4,
                padding: '3px 8px',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 10.5,
                color: '#334155',
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {data && !data.available && !isLoading && (
        <div style={{ padding: '16px 6px', textAlign: 'center', color: '#64748b', fontSize: 11 }}>
          No historical telemetry for this interface in Prometheus
        </div>
      )}

      {/* Main traffic SVG chart */}
      {data?.available && chart && (
        <div style={{ opacity: isFetching ? 0.65 : 1, transition: 'opacity 150ms ease' }}>
          {/* Hover readout strip */}
          <div
            style={{
              minHeight: 16,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 6,
              fontSize: 10,
              color: '#475569',
              marginBottom: 2,
              flexWrap: 'wrap',
            }}
          >
            {activePoint ? (
              <>
                <span style={{ fontWeight: 600, color: '#0f172a' }}>{formatTooltipTime(activePoint[0])}</span>
                <span>
                  <span style={{ color: RX_COLOR, fontWeight: 600 }}>
                    {rxLabel} {activePoint[1] !== null ? formatBps(activePoint[1]) : '—'}
                  </span>
                  {' · '}
                  <span style={{ color: TX_COLOR, fontWeight: 600 }}>
                    {txLabel} {activePoint[2] !== null ? formatBps(activePoint[2]) : '—'}
                  </span>
                  {capBps && capBps > 0 && (activePoint[1] !== null || activePoint[2] !== null) && (
                    <span style={{ color: '#64748b' }}>
                      {` (${formatPct((Math.max(activePoint[1] ?? 0, activePoint[2] ?? 0) * 100) / capBps)}%)`}
                    </span>
                  )}
                </span>
              </>
            ) : (
              <>
                <span style={{ color: '#64748b' }}>
                  NetStateX
                  {data.resolvedFrom ? ` · via peer ${data.resolvedFrom}` : ''}
                </span>
                {capBps && capBps > 0 && (
                  <span style={{ color: '#64748b' }}>cap {formatBps(capBps)}</span>
                )}
              </>
            )}
          </div>

          <svg
            viewBox={`0 0 ${VB_W} ${vbH}`}
            style={{ width: '100%', height: 'auto', display: 'block', userSelect: 'none' }}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
            role="img"
            aria-label={`Traffic history over ${range}`}
          >
            <defs>
              <linearGradient id={`rx-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={RX_COLOR} stopOpacity={0.22} />
                <stop offset="100%" stopColor={RX_COLOR} stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id={`tx-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={TX_COLOR} stopOpacity={0.18} />
                <stop offset="100%" stopColor={TX_COLOR} stopOpacity={0.02} />
              </linearGradient>
            </defs>

            {/* Horizontal gridlines + Y labels */}
            {chart.yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={PAD_L}
                  x2={VB_W - PAD_R}
                  y1={t.y}
                  y2={t.y}
                  stroke={i === 0 ? '#cbd5e1' : '#e2e8f0'}
                  strokeDasharray={i === 0 ? undefined : '2 3'}
                  strokeWidth={1}
                />
                <text
                  x={PAD_L - 5}
                  y={t.y + 3}
                  textAnchor="end"
                  fontSize={8.5}
                  fill="#64748b"
                >
                  {t.val === 0 ? '0' : formatBps(t.val)}
                </text>
              </g>
            ))}

            {/* Optional capacity reference line */}
            {chart.capY !== null && (
              <line
                x1={PAD_L}
                x2={VB_W - PAD_R}
                y1={chart.capY}
                y2={chart.capY}
                stroke="#dc2626"
                strokeDasharray="4 3"
                strokeWidth={1}
                opacity={0.65}
              />
            )}

            {/* Clamped IS-IS outage / maintenance bands behind traffic curves */}
            {visibleOutageBands.map((b, i) => (
              <rect
                key={`ob-${b.kind}-${i}`}
                data-outage-kind={b.kind}
                x={b.x}
                y={PAD_T}
                width={b.width}
                height={plotH}
                fill={b.kind === 'down' ? '#dc2626' : '#64748b'}
                fillOpacity={b.kind === 'down' ? 0.16 : 0.14}
                pointerEvents="none"
              />
            ))}

            {/* Area fills */}
            {chart.rxSegs.areas.map((d, i) => (
              <path key={`rxa-${i}`} d={d} fill={`url(#rx-${uid})`} />
            ))}
            {chart.txSegs.areas.map((d, i) => (
              <path key={`txa-${i}`} d={d} fill={`url(#tx-${uid})`} />
            ))}

            {/* Lines */}
            {chart.rxSegs.lines.map((d, i) => (
              <path key={`rxl-${i}`} d={d} fill="none" stroke={RX_COLOR} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {chart.txSegs.lines.map((d, i) => (
              <path key={`txl-${i}`} d={d} fill="none" stroke={TX_COLOR} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
            ))}

            {/* X-axis time ticks */}
            {chart.xTicks.map((t, i) => (
              <text
                key={i}
                x={t.x}
                y={vbH - 5}
                textAnchor={i === 0 ? 'start' : i === chart.xTicks.length - 1 ? 'end' : 'middle'}
                fontSize={8.5}
                fill="#64748b"
              >
                {t.label}
              </text>
            ))}

            {/* Interactive crosshair */}
            {activePoint && (
              <g pointerEvents="none">
                <line
                  x1={chart.xOf(activePoint[0])}
                  x2={chart.xOf(activePoint[0])}
                  y1={PAD_T}
                  y2={baselineY}
                  stroke="#475569"
                  strokeDasharray="2 2"
                  strokeWidth={1}
                />
                {activePoint[1] !== null && (
                  <circle cx={chart.xOf(activePoint[0])} cy={chart.yOf(activePoint[1])} r={3} fill={RX_COLOR} stroke="#ffffff" strokeWidth={1.2} />
                )}
                {activePoint[2] !== null && (
                  <circle cx={chart.xOf(activePoint[0])} cy={chart.yOf(activePoint[2])} r={3} fill={TX_COLOR} stroke="#ffffff" strokeWidth={1.2} />
                )}
              </g>
            )}
          </svg>

          {(hasDownBand || hasMaintBand) && (
            <div
              data-outage-legend="true"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 9.5,
                marginTop: 3,
              }}
            >
              {hasDownBand && (
                <span style={{ color: '#b91c1c', fontWeight: 600 }}>■ IS-IS DOWN</span>
              )}
              {hasMaintBand && (
                <span style={{ color: '#475569', fontWeight: 600 }}>■ MAINT</span>
              )}
            </div>
          )}

          {/* Summary stats table */}
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10, marginTop: 4 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #e2e8f0', color: '#64748b', textAlign: 'right' }}>
                <th style={{ textAlign: 'left', fontWeight: 500, padding: '2px 4px 2px 0' }}>Dir</th>
                <th style={{ fontWeight: 500, padding: '2px 3px' }}>Last</th>
                <th style={{ fontWeight: 500, padding: '2px 3px' }}>Avg</th>
                <th style={{ fontWeight: 500, padding: '2px 3px' }}>95th</th>
                <th style={{ fontWeight: 600, padding: '2px 0 2px 3px' }}>Peak</th>
              </tr>
            </thead>
            <tbody>
              <StatsRow label={rxLabel} color={RX_COLOR} stats={data.rxStats} />
              <StatsRow label={txLabel} color={TX_COLOR} stats={data.txStats} />
            </tbody>
          </table>

          {/* Optional Errors / Discards sub-chart */}
          {includeErrors && data.errors && (
            <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid #e2e8f0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10, marginBottom: 4 }}>
                <span style={{ color: '#475569', fontWeight: 600 }}>Errors &amp; Discards</span>
                <span
                  style={{
                    fontWeight: 600,
                    color: totalErr > 0 ? '#b91c1c' : totalDisc > 0 ? '#b45309' : '#15803d',
                  }}
                >
                  {`${totalErr.toLocaleString('en-US')} err · ${totalDisc.toLocaleString('en-US')} disc`}
                </span>
              </div>
              {errChart && (
                <svg
                  viewBox={`0 0 ${VB_W} ${errChart.vbH}`}
                  style={{ width: '100%', height: 'auto', display: 'block' }}
                  role="img"
                  aria-label={`Interface errors and discards over ${range}`}
                >
                  <line x1={PAD_L} x2={VB_W - PAD_R} y1={errChart.eBaseY} y2={errChart.eBaseY} stroke="#cbd5e1" strokeWidth={1} />
                  <line x1={PAD_L} x2={VB_W - PAD_R} y1={8} y2={8} stroke="#e2e8f0" strokeDasharray="2 3" strokeWidth={1} />
                  <text x={PAD_L - 5} y={11} textAnchor="end" fontSize={8} fill="#64748b">
                    {formatErrorRate(errChart.yMax)}
                  </text>
                  <text x={PAD_L - 5} y={errChart.eBaseY + 3} textAnchor="end" fontSize={8} fill="#64748b">
                    0
                  </text>
                  {errChart.inErr.lines.map((d, i) => (
                    <path key={`ie-${i}`} d={d} fill="none" stroke={ERR_IN_COLOR} strokeWidth={1.4} />
                  ))}
                  {errChart.outErr.lines.map((d, i) => (
                    <path key={`oe-${i}`} d={d} fill="none" stroke={ERR_OUT_COLOR} strokeWidth={1.4} />
                  ))}
                  {errChart.inDisc.lines.map((d, i) => (
                    <path key={`id-${i}`} d={d} fill="none" stroke={DISC_IN_COLOR} strokeWidth={1.3} strokeDasharray="3 2" />
                  ))}
                  {errChart.outDisc.lines.map((d, i) => (
                    <path key={`od-${i}`} d={d} fill="none" stroke={DISC_OUT_COLOR} strokeWidth={1.3} strokeDasharray="3 2" />
                  ))}
                </svg>
              )}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 9.5, color: '#64748b', marginTop: 2 }}>
                <span><span style={{ color: ERR_IN_COLOR }}>━</span> in err ({errTotals?.inErr ?? 0})</span>
                <span><span style={{ color: ERR_OUT_COLOR }}>━</span> out err ({errTotals?.outErr ?? 0})</span>
                <span><span style={{ color: DISC_IN_COLOR }}>┄</span> in disc ({errTotals?.inDisc ?? 0})</span>
                <span><span style={{ color: DISC_OUT_COLOR }}>┄</span> out disc ({errTotals?.outDisc ?? 0})</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
