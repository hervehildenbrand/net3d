import { memo, type CSSProperties } from 'react'
import { formatBps, type CircuitLive } from '@net3d/shared'
import type { ArcLine } from '../map/arcLines'
import { lineHealth, severityBadge, summarizeLinks } from '../lib/linkHealth'
import { dirLive, formatPct } from '../lib/liveTelemetry'
import { detailPanelStyleFor, Row, Section } from './detailChrome'

export interface MultiLinkPanelProps {
  /** Two or more selected links, in pick order. */
  lines: readonly ArcLine[]
  live: Map<string, CircuitLive> | undefined
  /** Open the single-link panel for this line. */
  onInspect: (key: string) => void
  onRemove: (key: string) => void
  onClear: () => void
  /** Optional top inset (px) to clear top-right map chrome. */
  topOffset?: number
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}

const badgeStyle = (bg: string, color: string, border: string): CSSProperties => ({
  fontSize: 10,
  fontWeight: 700,
  padding: '2px 6px',
  borderRadius: 4,
  background: bg,
  color,
  border: `1px solid ${border}`,
})

const buttonStyle: CSSProperties = {
  background: '#f8fafc',
  border: '1px solid #cbd5e1',
  borderRadius: 5,
  padding: '3px 8px',
  cursor: 'pointer',
  color: '#334155',
  fontFamily: 'inherit',
  fontSize: 11,
  fontWeight: 600,
}

function SeverityBadge({ severity }: { severity: Parameters<typeof severityBadge>[0] }) {
  const b = severityBadge(severity)
  return <span style={badgeStyle(b.bg, b.color, b.border)}>{b.label}</span>
}

/** `12.5 Gbps · 30%` for one direction of a link, or an em dash without live data. */
function rateText(line: ArcLine, live: Map<string, CircuitLive> | undefined, from: string): string {
  const d = live?.size ? dirLive(line.cids, live, from) : null
  if (d?.bps == null) return '—'
  return `${formatBps(d.bps)}${d.pct !== null ? ` · ${formatPct(d.pct)}%` : ''}`
}

function LinkCard({
  line,
  live,
  onInspect,
  onRemove,
}: {
  line: ArcLine
  live: Map<string, CircuitLive> | undefined
  onInspect: (key: string) => void
  onRemove: (key: string) => void
}) {
  const health = lineHealth(line, live)
  const providers = [...new Set(line.circuits.map((c) => c.provider).filter((p): p is string => !!p))]
  return (
    <div
      style={{
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: 6,
        padding: '8px 10px',
        marginBottom: 8,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div style={{ fontWeight: 700, color: '#0f172a' }}>{line.title}</div>
          <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
            {line.siteA} ↔ {line.siteZ}
          </div>
        </div>
        <SeverityBadge severity={health.severity} />
      </div>
      <div style={{ marginTop: 6 }}>
        <Row k={`${line.siteA} → ${line.siteZ}`} v={rateText(line, live, line.siteA)} />
        <Row k={`${line.siteZ} → ${line.siteA}`} v={rateText(line, live, line.siteZ)} />
        {line.metric && <Row k="IS-IS metric" v={`${line.metric.a ?? '?'} / ${line.metric.z ?? '?'}`} />}
        <Row
          k="Circuits"
          v={`${line.circuits.length}${providers.length ? ` · ${providers.join(', ')}` : ''}`}
        />
      </div>
      {health.alerts.length > 0 && (
        <div
          style={{
            marginTop: 6,
            fontSize: 11,
            lineHeight: 1.4,
            color: health.severity === 'crit' ? '#991b1b' : '#92400e',
          }}
        >
          ⚠ {health.alerts[0]}
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
        <button type="button" onClick={() => onRemove(line.key)} style={buttonStyle}>
          Remove
        </button>
        <button type="button" onClick={() => onInspect(line.key)} style={buttonStyle}>
          Details →
        </button>
      </div>
    </div>
  )
}

/** Right-side comparison drawer for two or more links selected on the world map. Fetches nothing. */
function MultiLinkPanelInner({ lines, live, onInspect, onRemove, onClear, topOffset = 0, mobile = false }: MultiLinkPanelProps) {
  const summary = summarizeLinks(lines, live)
  return (
    <aside aria-label="Selected links" style={detailPanelStyleFor({ topOffset, mobile })}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
        <span style={badgeStyle('#eff6ff', '#1d4ed8', '#3b82f6')}>{`${lines.length} LINKS SELECTED`}</span>
        {!mobile && (
          <button
            type="button"
            onClick={onClear}
            aria-label="Clear selection"
            style={{ ...buttonStyle, background: '#f1f5f9', borderRadius: 6, padding: '4px 8px', fontSize: 12, fontWeight: 400 }}
          >
            ×
          </button>
        )}
      </div>
      <Section title="Summary">
        <Row k="Links" v={summary.count} />
        <Row k="Down" v={summary.down} />
        <Row k="Worst health" v={<SeverityBadge severity={summary.worst} />} />
        {summary.capacityBps !== null && <Row k="Total capacity" v={formatBps(summary.capacityBps)} />}
        {summary.peakPct !== null && <Row k="Peak utilisation" v={`${formatPct(summary.peakPct)}%`} />}
      </Section>
      <Section title="Links">
        {lines.map((l) => (
          <LinkCard key={l.key} line={l} live={live} onInspect={onInspect} onRemove={onRemove} />
        ))}
      </Section>
    </aside>
  )
}

export const MultiLinkPanel = memo(MultiLinkPanelInner)
