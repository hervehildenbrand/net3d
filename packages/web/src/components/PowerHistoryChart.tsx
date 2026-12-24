import { useState } from 'react'
import {
  formatKwCompact,
  HISTORY_RANGES,
  type DevicePowerSource,
  type HistoryRange,
  type PowerHistoryResponse,
  type PowerHistoryScope,
} from '@net3d/shared'
import { usePowerHistory } from '../hooks/usePowerHistory'
import { theme } from '../theme'

const W = 236
const H = 64
const PAD_X = 4
const PAD_Y = 6

export function PowerHistoryChartView({
  range,
  onRangeChange,
  data,
  isLoading,
  isFetching = false,
  isError,
  height = H,
}: {
  range: HistoryRange
  onRangeChange: (r: HistoryRange) => void
  data?: PowerHistoryResponse
  isLoading: boolean
  isFetching?: boolean
  isError: boolean
  height?: number
}) {
  const pts = data?.points ?? []
  let polyline = ''
  let area = ''
  if (pts.length >= 2) {
    const tMin = pts[0]![0]
    const tMax = Math.max(tMin + 1, pts[pts.length - 1]![0])
    const vals = pts.map((p) => p[1])
    const vMin = Math.min(...vals)
    const vMax = Math.max(...vals)
    const span = Math.max(1, vMax - vMin)
    const yLo = Math.max(0, vMin - span * 0.1)
    const yHi = vMax + span * 0.1
    const ySpan = Math.max(1, yHi - yLo)

    const coords = pts.map(([ts, v]) => {
      const x = PAD_X + ((ts - tMin) / (tMax - tMin)) * (W - PAD_X * 2)
      const y = height - PAD_Y - ((v - yLo) / ySpan) * (height - PAD_Y * 2)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    polyline = coords.join(' ')
    area = `${PAD_X},${height - PAD_Y} ${polyline} ${W - PAD_X},${height - PAD_Y}`
  }

  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ display: 'flex', gap: 3, marginBottom: 5 }}>
        {HISTORY_RANGES.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => onRangeChange(r)}
            style={{
              flex: 1,
              border: `1px solid ${range === r ? theme.hud.accent : theme.hud.border}`,
              borderRadius: 4,
              background: range === r ? '#eff6ff' : '#ffffff',
              color: range === r ? theme.hud.accent : theme.text.secondary,
              fontFamily: 'inherit',
              fontSize: 9.5,
              fontWeight: range === r ? 700 : 500,
              padding: '2px 0',
              cursor: 'pointer',
            }}
          >
            {r}
          </button>
        ))}
      </div>

      {isLoading && !data ? (
        <div style={{ fontSize: 10, color: theme.text.muted, padding: '8px 0' }}>Loading power history…</div>
      ) : isError && !data ? (
        <div style={{ fontSize: 10, color: theme.alert.error, padding: '8px 0' }}>Power history unavailable</div>
      ) : !data?.available || pts.length < 2 ? (
        <div style={{ fontSize: 10, color: theme.text.muted, padding: '8px 0' }}>No power history</div>
      ) : (
        <div style={{ opacity: isFetching ? 0.65 : 1, transition: 'opacity 150ms ease' }}>
          <svg
            viewBox={`0 0 ${W} ${height}`}
            width="100%"
            height={height}
            style={{ display: 'block', background: '#f8fafc', borderRadius: 4, border: `1px solid ${theme.hud.border}` }}
            role="img"
            aria-label={`Power history (${range})`}
          >
            <polygon points={area} fill="rgba(249,115,22,0.16)" />
            <polyline points={polyline} fill="none" stroke="#ea580c" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: 4,
              marginTop: 4,
              fontSize: 9.5,
              color: theme.text.secondary,
            }}
          >
            <div>
              <div style={{ color: theme.text.muted }}>min</div>
              <div style={{ fontWeight: 600 }}>{data.stats.min !== null ? formatKwCompact(data.stats.min) : '—'}</div>
            </div>
            <div>
              <div style={{ color: theme.text.muted }}>avg</div>
              <div style={{ fontWeight: 600 }}>{data.stats.avg !== null ? formatKwCompact(data.stats.avg) : '—'}</div>
            </div>
            <div>
              <div style={{ color: theme.text.muted }}>p95</div>
              <div style={{ fontWeight: 600 }}>{data.stats.p95 !== null ? formatKwCompact(data.stats.p95) : '—'}</div>
            </div>
            <div>
              <div style={{ color: theme.text.muted }}>max</div>
              <div style={{ fontWeight: 600 }}>{data.stats.max !== null ? formatKwCompact(data.stats.max) : '—'}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function PowerHistoryChart({
  scope,
  site,
  target,
  source,
  initialRange = '24h',
  height = H,
}: {
  scope: PowerHistoryScope
  site: string | null
  target?: string | null
  source?: DevicePowerSource | null
  initialRange?: HistoryRange
  height?: number
}) {
  const [range, setRange] = useState<HistoryRange>(initialRange)
  const q = usePowerHistory({ scope, site, target, source, range }, true)
  return (
    <PowerHistoryChartView
      range={range}
      onRangeChange={setRange}
      data={q.data}
      isLoading={q.isLoading}
      isFetching={q.isFetching}
      isError={q.isError}
      height={height}
    />
  )
}
