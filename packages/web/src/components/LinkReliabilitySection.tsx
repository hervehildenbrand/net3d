import { useEffect, useMemo, useState } from 'react'
import {
  FLAPPING_THRESHOLD,
  RELIABILITY_WINDOWS,
  RELIABILITY_WINDOW_SPECS,
  formatDurationCompact,
  formatReliabilityPct,
  mergeReliabilityBuckets,
  rollupLinkReliability,
  type BackboneLinkReliability,
  type LinkReliabilityDetailItem,
  type LinkReliabilityRollup,
  type ReliabilityBucket,
  type ReliabilityBucketStatus,
  type ReliabilityGrade,
  type ReliabilityState,
  type ReliabilityWindow,
} from '@net3d/shared'
import { reliabilityColor } from '../lib/reliabilityView'
import { formatTooltipTime } from '../lib/trafficChart'
import { theme } from '../theme'
import { Section } from './detailChrome'

export interface LinkReliabilitySectionProps {
  links: readonly BackboneLinkReliability[]
  rollup?: LinkReliabilityRollup
  window: ReliabilityWindow
  onWindowChange?: (window: ReliabilityWindow) => void
  /** Optional full-window detail items from useLinkReliabilityDetail. */
  detailItems?: readonly LinkReliabilityDetailItem[]
  detailLoading?: boolean
  /** Clock override for deterministic streak calculation in tests. */
  nowMs?: number
}

const BUCKET_STATUS_COLORS: Record<ReliabilityBucketStatus, string> = {
  up: theme.reliability.fourNines,
  degraded: theme.reliability.degraded,
  down: theme.reliability.critical,
  maint: theme.reliability.maint,
  unknown: theme.reliability.noData,
}

const GRADE_BADGE_LABELS: Record<ReliabilityGrade, string> = {
  'four-nines': '4 NINES',
  'three-nines': '3 NINES',
  degraded: 'DEGRADED',
  poor: 'POOR',
  critical: 'CRITICAL',
  nodata: 'NO DATA',
}

const STATE_BADGE_STYLES: Record<ReliabilityState, { label: string; bg: string; color: string }> = {
  up: { label: 'UP', bg: '#dcfce7', color: '#15803d' },
  down: { label: 'DOWN', bg: '#fee2e2', color: '#b91c1c' },
  maint: { label: 'MAINT', bg: '#f1f5f9', color: '#475569' },
  unknown: { label: 'UNKNOWN', bg: '#f1f5f9', color: '#64748b' },
}

const windowChipStyle = (active: boolean): React.CSSProperties => ({
  border: `1px solid ${active ? '#2563eb' : '#cbd5e1'}`,
  background: active ? '#eff6ff' : '#ffffff',
  color: active ? '#1d4ed8' : '#475569',
  borderRadius: 4,
  padding: '1px 6px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 10,
  fontWeight: active ? 700 : 500,
  lineHeight: 1.35,
})

const KPI_PILL_BASE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 6px',
  borderRadius: 4,
  fontSize: 10,
}

const KPI_PILL_TONES: Record<'neutral' | 'warn' | 'crit' | 'maint', React.CSSProperties> = {
  crit: { fontWeight: 600, background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca' },
  warn: { fontWeight: 600, background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' },
  maint: { fontWeight: 600, background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1' },
  neutral: { fontWeight: 500, background: '#ffffff', color: '#334155', border: '1px solid #e2e8f0' },
}

const kpiPillStyle = (tone: 'neutral' | 'warn' | 'crit' | 'maint' = 'neutral'): React.CSSProperties => ({
  ...KPI_PILL_BASE,
  ...KPI_PILL_TONES[tone],
})

function formatBucketSummary(b: ReliabilityBucket): string {
  const range = `${formatTooltipTime(b.startSec)}–${formatTooltipTime(b.endSec)}`
  const parts = [`${range}`, b.status.toUpperCase()]
  if (b.availabilityPct !== null) parts.push(formatReliabilityPct(b.availabilityPct))
  if (b.downSec > 0) parts.push(`down ${formatDurationCompact(b.downSec)}`)
  if (b.maintSec > 0) parts.push(`maint ${formatDurationCompact(b.maintSec)}`)
  if (b.flaps > 0) parts.push(`${b.flaps}f`)
  return parts.join(' · ')
}

function computeStreakSec(links: readonly BackboneLinkReliability[], nowMs: number): number | null {
  let latestUpSinceMs: number | null = null
  for (const link of links) {
    if (link.currentState === 'down') return null
    if (link.currentState !== 'up' || !link.upSince) continue
    const parsed = Date.parse(link.upSince)
    if (!Number.isFinite(parsed)) continue
    if (latestUpSinceMs === null || parsed > latestUpSinceMs) {
      latestUpSinceMs = parsed
    }
  }
  if (latestUpSinceMs === null) return null
  return Math.max(0, Math.floor((nowMs - latestUpSinceMs) / 1000))
}

function computeWorstMttrSec(links: readonly BackboneLinkReliability[]): number | null {
  let worst: number | null = null
  for (const link of links) {
    if (link.mttrSec === null || !Number.isFinite(link.mttrSec) || link.mttrSec <= 0) continue
    if (worst === null || link.mttrSec > worst) worst = link.mttrSec
  }
  return worst
}

function sortCircuitsWorstFirst(links: readonly BackboneLinkReliability[]): BackboneLinkReliability[] {
  return [...links].sort((a, b) => {
    const aHas = a.availabilityPct !== null && Number.isFinite(a.availabilityPct)
    const bHas = b.availabilityPct !== null && Number.isFinite(b.availabilityPct)
    if (aHas && bHas && a.availabilityPct! !== b.availabilityPct!) {
      return a.availabilityPct! - b.availabilityPct!
    }
    if (aHas && !bHas) return -1
    if (!aHas && bHas) return 1
    if (a.flaps !== b.flaps) return b.flaps - a.flaps
    if (a.downSec !== b.downSec) return b.downSec - a.downSec
    return (a.cid ?? a.id).localeCompare(b.cid ?? b.id)
  })
}

/**
 * Link inspector IS-IS reliability summary card: window chips, headline SLA percentage + grade,
 * KPI pills (flaps, downtime, separate maintenance badge, streak, MTTR), hoverable segmented
 * uptime barcode, and worst-first per-circuit breakdown for multi-circuit corridors.
 */
export function LinkReliabilitySection({
  links,
  rollup,
  window,
  onWindowChange,
  detailItems,
  detailLoading = false,
  nowMs,
}: LinkReliabilitySectionProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [tickNowMs, setTickNowMs] = useState<number>(() => nowMs ?? Date.now())

  useEffect(() => {
    if (nowMs !== undefined) return
    const id = setInterval(() => setTickNowMs(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [nowMs])
  const effectiveNowMs = nowMs ?? tickNowMs

  const effectiveRollup = useMemo(
    () => rollup ?? rollupLinkReliability(links),
    [rollup, links],
  )

  const buckets = useMemo(() => {
    if (detailItems && detailItems.some((item) => item.buckets.length > 0)) {
      return mergeReliabilityBuckets(detailItems.map((item) => item.buckets))
    }
    return effectiveRollup.recentBuckets
  }, [detailItems, effectiveRollup.recentBuckets])

  const sortedCircuits = useMemo(
    () => (links.length > 1 ? sortCircuitsWorstFirst(links) : []),
    [links],
  )

  const spec = RELIABILITY_WINDOW_SPECS[window]
  const hasObserved = effectiveRollup.observedSec > 0 && effectiveRollup.availabilityPct !== null
  const avgObservedSec =
    links.length > 0
      ? Math.min(spec.durationSec, Math.round(effectiveRollup.observedSec / links.length))
      : 0
  const streakSec = useMemo(
    () => (effectiveRollup.currentState === 'up' ? computeStreakSec(links, effectiveNowMs) : null),
    [effectiveRollup.currentState, links, effectiveNowMs],
  )
  const mttrSec = useMemo(() => computeWorstMttrSec(links), [links])

  const gradeColor = reliabilityColor(effectiveRollup.grade)
  const stateBadge = STATE_BADGE_STYLES[effectiveRollup.currentState]
  const hoveredBucket =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < buckets.length ? buckets[hoverIdx]! : null

  return (
    <Section
      title="IS-IS Reliability"
      right={
        <div style={{ display: 'flex', gap: 3 }} role="group" aria-label="Reliability window">
          {RELIABILITY_WINDOWS.map((w) => {
            const active = window === w
            const interactive = Boolean(onWindowChange)
            return (
              <button
                key={w}
                type="button"
                aria-pressed={active}
                disabled={!interactive}
                onClick={interactive ? () => onWindowChange?.(w) : undefined}
                style={{
                  ...windowChipStyle(active),
                  cursor: interactive ? 'pointer' : 'default',
                  opacity: !interactive && !active ? 0.5 : 1,
                }}
              >
                {w}
              </button>
            )
          })}
        </div>
      }
    >
      <div
        style={{
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: 6,
          padding: '8px 10px',
        }}
      >
        {/* Headline availability + grade badge + observed coverage */}
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 18,
                fontWeight: 700,
                color: gradeColor,
                lineHeight: 1.1,
              }}
            >
              {hasObserved ? formatReliabilityPct(effectiveRollup.availabilityPct) : '—'}
            </span>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#ffffff',
                color: gradeColor,
                border: `1px solid ${gradeColor}`,
              }}
            >
              {GRADE_BADGE_LABELS[effectiveRollup.grade]}
            </span>
            {effectiveRollup.currentState !== 'up' && effectiveRollup.currentState !== 'unknown' && (
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: stateBadge.bg,
                  color: stateBadge.color,
                }}
              >
                {stateBadge.label}
              </span>
            )}
          </div>
          <span style={{ fontSize: 10, color: '#64748b' }}>
            {hasObserved
              ? avgObservedSec >= spec.durationSec
                ? `Observed full ${spec.label}`
                : `Observed ${formatDurationCompact(avgObservedSec)} / ${spec.label}`
              : `Observed 0s / ${spec.label}`}
          </span>
        </div>

        {/* Honest warming / no-data notice when observedSec === 0 */}
        {!hasObserved && (
          <div
            data-reliability-warming="true"
            style={{
              marginTop: 5,
              fontSize: 10.5,
              color: '#64748b',
              lineHeight: 1.4,
            }}
          >
            Warming up — no observed IS-IS data yet
          </div>
        )}

        {/* KPI pills */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 4,
            marginTop: 7,
          }}
        >
          {hasObserved && (
            <>
              <span
                style={kpiPillStyle(
                  effectiveRollup.flaps >= FLAPPING_THRESHOLD
                    ? 'crit'
                    : effectiveRollup.flaps > 0
                      ? 'warn'
                      : 'neutral',
                )}
              >
                {effectiveRollup.flaps} {effectiveRollup.flaps === 1 ? 'flap' : 'flaps'}
              </span>
              <span style={kpiPillStyle(effectiveRollup.downSec > 0 ? 'crit' : 'neutral')}>
                Down {effectiveRollup.downSec > 0 ? formatDurationCompact(effectiveRollup.downSec) : '0s'}
              </span>
              {streakSec !== null && (
                <span style={kpiPillStyle('neutral')}>
                  Streak {formatDurationCompact(streakSec)}
                </span>
              )}
              {mttrSec !== null && (
                <span style={kpiPillStyle('neutral')}>
                  MTTR {formatDurationCompact(mttrSec)}
                </span>
              )}
            </>
          )}
          {/* Maintenance surfaced separately, never folded into downtime or flaps */}
          {effectiveRollup.maintSec > 0 && (
            <span
              data-maint-badge="true"
              title="Admin down / maintenance time (excluded from downtime & flaps)"
              style={kpiPillStyle('maint')}
            >
              MAINT {formatDurationCompact(effectiveRollup.maintSec)}
            </span>
          )}
        </div>

        {/* Hoverable segmented uptime barcode */}
        {buckets.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <div
              data-uptime-barcode="true"
              role="group"
              aria-label={`IS-IS uptime barcode (${window})`}
              style={{
                display: 'flex',
                alignItems: 'stretch',
                gap: 1.5,
                height: 18,
              }}
            >
              {buckets.map((b, idx) => {
                const isHovered = hoverIdx === idx
                const summary = formatBucketSummary(b)
                return (
                  <button
                    key={`${b.startSec}-${idx}`}
                    type="button"
                    data-bucket-status={b.status}
                    data-bucket-index={idx}
                    title={summary}
                    aria-label={summary}
                    onMouseEnter={() => setHoverIdx(idx)}
                    onFocus={() => setHoverIdx(idx)}
                    onMouseLeave={() => setHoverIdx(null)}
                    onBlur={() => setHoverIdx(null)}
                    style={{
                      flex: 1,
                      minWidth: 3,
                      padding: 0,
                      border: isHovered ? '1px solid #0f172a' : 'none',
                      borderRadius: 2,
                      background: BUCKET_STATUS_COLORS[b.status],
                      cursor: 'pointer',
                      opacity: hoverIdx !== null && !isHovered ? 0.6 : 1,
                      transition: 'opacity 100ms ease',
                    }}
                  />
                )
              })}
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 6,
                marginTop: 4,
                minHeight: 14,
                fontSize: 9.5,
                color: '#64748b',
              }}
            >
              {hoveredBucket ? (
                <span style={{ color: '#0f172a', fontWeight: 600 }}>
                  {formatBucketSummary(hoveredBucket)}
                </span>
              ) : (
                <>
                  <span>{spec.label} ago</span>
                  {detailLoading && <span>loading detail…</span>}
                  <span>now</span>
                </>
              )}
            </div>
          </div>
        )}

        {/* Per-circuit breakdown for multi-circuit corridors */}
        {sortedCircuits.length > 1 && (
          <div
            style={{
              marginTop: 8,
              paddingTop: 7,
              borderTop: '1px solid #e2e8f0',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div
              style={{
                fontSize: 9.5,
                fontWeight: 600,
                color: '#64748b',
                textTransform: 'uppercase',
                letterSpacing: 0.6,
              }}
            >
              Per-circuit breakdown ({sortedCircuits.length})
            </div>
            {sortedCircuits.map((link) => {
              const label = link.cid ?? link.id
              const color = reliabilityColor(link.grade)
              const st = STATE_BADGE_STYLES[link.currentState]
              return (
                <div
                  key={link.id}
                  data-circuit-reliability-row={label}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    fontSize: 10.5,
                    padding: '3px 6px',
                    borderRadius: 4,
                    background: '#ffffff',
                    border: '1px solid #e2e8f0',
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      minWidth: 0,
                      overflow: 'hidden',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: color,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>
                      {label}
                    </span>
                    {link.provider && (
                      <span
                        style={{
                          fontSize: 9.5,
                          color: '#64748b',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {link.provider}
                      </span>
                    )}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    <span style={{ fontWeight: 700, color }}>
                      {formatReliabilityPct(link.availabilityPct)}
                    </span>
                    <span style={{ fontSize: 10, color: link.flaps > 0 ? '#b45309' : '#64748b' }}>
                      {link.flaps}f
                    </span>
                    {link.maintSec > 0 && (
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 600,
                          padding: '1px 4px',
                          borderRadius: 3,
                          background: '#f1f5f9',
                          color: '#475569',
                        }}
                      >
                        MAINT {formatDurationCompact(link.maintSec)}
                      </span>
                    )}
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: '1px 4px',
                        borderRadius: 3,
                        background: st.bg,
                        color: st.color,
                      }}
                    >
                      {st.label}
                    </span>
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Section>
  )
}
