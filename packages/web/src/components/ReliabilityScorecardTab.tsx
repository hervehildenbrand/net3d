import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  FLAPPING_THRESHOLD,
  RELIABILITY_SLA_TARGET_PCT,
  RELIABILITY_WINDOWS,
  formatCapacityShort,
  formatDurationCompact,
  formatReliabilityPct,
  type BackboneLinkReliability,
  type LinkReliabilityResponse,
  type ReliabilityBucketStatus,
  type ReliabilityState,
  type ReliabilityWindow,
} from '@net3d/shared'
import { reliabilityColor } from '../lib/reliabilityView'
import { computeVirtualWindow } from '../lib/virtualWindow'
import { theme } from '../theme'

export type ReliabilityRowFilter = 'all' | 'below-sla' | 'flapping' | 'down' | 'maint'
export type ReliabilitySortKey = 'availability' | 'flaps' | 'downtime' | 'maint' | 'mttr' | 'link' | 'provider'
export type SortDir = 'asc' | 'desc'

export interface ReliabilityScorecardTabProps {
  reliability: LinkReliabilityResponse | undefined
  isLoading: boolean
  window: ReliabilityWindow
  onWindowChange?: (window: ReliabilityWindow) => void
  onLocateLink?: (link: BackboneLinkReliability) => void
}

const ROW_HEIGHT_PX = 34
const VIEWPORT_HEIGHT_PX = 480
const OVERSCAN_ROWS = 6

const BUCKET_COLORS: Record<ReliabilityBucketStatus, string> = {
  up: theme.reliability.fourNines,
  degraded: theme.reliability.degraded,
  down: theme.reliability.critical,
  maint: theme.reliability.maint,
  unknown: theme.reliability.noData,
}

const STATE_BADGES: Record<ReliabilityState, { label: string; bg: string; border: string; color: string }> = {
  up: { label: 'UP', bg: '#f0fdf4', border: '#bbf7d0', color: '#15803d' },
  down: { label: 'DOWN', bg: theme.alert.downBg, border: theme.alert.downBorder, color: theme.alert.downDark },
  maint: { label: 'MAINT', bg: '#f1f5f9', border: '#cbd5e1', color: '#475569' },
  unknown: { label: 'UNKNOWN', bg: '#f8fafc', border: '#e2e8f0', color: '#64748b' },
}

function normalizedProvider(provider: string | null | undefined): string {
  return provider && provider.trim().length > 0 ? provider.trim() : 'Unknown'
}

function compareNullableAsc(a: number | null, b: number | null, dir: SortDir): number {
  const aHas = a !== null && Number.isFinite(a)
  const bHas = b !== null && Number.isFinite(b)
  if (aHas && !bHas) return -1
  if (!aHas && bHas) return 1
  if (!aHas && !bHas) return 0
  if (a! === b!) return 0
  return dir === 'asc' ? a! - b! : b! - a!
}

/**
 * Filter and sort backbone link reliability rows for the StatusPage scorecard.
 * Defaults to worst-first: lowest `availabilityPct` first (`null` always last),
 * tie-broken by highest `flaps`, then highest `downSec`, then `id`.
 */
export function filterAndSortReliabilityRows(
  links: readonly BackboneLinkReliability[],
  filter: ReliabilityRowFilter,
  carrierFilter: string | null,
  query: string,
  sortBy: ReliabilitySortKey = 'availability',
  sortDir: SortDir = 'asc',
): BackboneLinkReliability[] {
  const carrierNorm = carrierFilter?.trim().toLowerCase() || null
  const q = query.trim().toLowerCase()

  const filtered = links.filter((link) => {
    if (filter === 'below-sla') {
      if (
        link.availabilityPct === null ||
        !Number.isFinite(link.availabilityPct) ||
        link.availabilityPct >= RELIABILITY_SLA_TARGET_PCT
      ) {
        return false
      }
    } else if (filter === 'flapping') {
      if (link.flaps < FLAPPING_THRESHOLD) return false
    } else if (filter === 'down') {
      if (link.currentState !== 'down') return false
    } else if (filter === 'maint') {
      if (link.currentState !== 'maint') return false
    }

    if (carrierNorm && normalizedProvider(link.provider).toLowerCase() !== carrierNorm) {
      return false
    }

    if (!q) return true
    const endsText = link.ends.map((e) => `${e.device} ${e.port} ${e.site}`).join(' ')
    const hay = `${link.id} ${link.cid ?? ''} ${link.siteA} ${link.siteZ} ${link.provider ?? ''} ${endsText}`.toLowerCase()
    return hay.includes(q)
  })

  return [...filtered].sort((a, b) => {
    let cmp = 0
    switch (sortBy) {
      case 'availability':
        cmp = compareNullableAsc(a.availabilityPct, b.availabilityPct, sortDir)
        break
      case 'flaps':
        cmp = sortDir === 'asc' ? a.flaps - b.flaps : b.flaps - a.flaps
        break
      case 'downtime':
        cmp = sortDir === 'asc' ? a.downSec - b.downSec : b.downSec - a.downSec
        break
      case 'maint':
        cmp = sortDir === 'asc' ? a.maintSec - b.maintSec : b.maintSec - a.maintSec
        break
      case 'mttr':
        cmp = compareNullableAsc(a.mttrSec, b.mttrSec, sortDir)
        break
      case 'link': {
        const la = a.cid ?? a.id
        const lb = b.cid ?? b.id
        cmp = sortDir === 'asc' ? la.localeCompare(lb) : lb.localeCompare(la)
        break
      }
      case 'provider': {
        const pa = normalizedProvider(a.provider)
        const pb = normalizedProvider(b.provider)
        cmp = sortDir === 'asc' ? pa.localeCompare(pb) : pb.localeCompare(pa)
        break
      }
    }
    if (cmp !== 0) return cmp
    const availTie = compareNullableAsc(a.availabilityPct, b.availabilityPct, 'asc')
    if (availTie !== 0) return availTie
    if (a.flaps !== b.flaps) return b.flaps - a.flaps
    if (a.downSec !== b.downSec) return b.downSec - a.downSec
    return a.id.localeCompare(b.id)
  })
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

function sortHeaderBtnStyle(active: boolean, alignRight = false): CSSProperties {
  return {
    background: 'none',
    border: 'none',
    padding: 0,
    color: active ? '#0f172a' : '#64748b',
    fontFamily: 'inherit',
    fontSize: 9,
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: alignRight ? 'flex-end' : 'flex-start',
    gap: 3,
    width: '100%',
  }
}

export interface ReliabilityScorecardRowProps {
  link: BackboneLinkReliability
  onLocateLink?: (link: BackboneLinkReliability) => void
}

/** Single fixed-height row in the virtualized reliability scorecard table. */
export function ReliabilityScorecardRow({ link, onLocateLink }: ReliabilityScorecardRowProps) {
  const gradeColor = reliabilityColor(link.grade)
  const stateStyle = STATE_BADGES[link.currentState]
  const cap = formatCapacityShort(link.capacityBps)
  const label = link.cid ?? link.id
  const endsTitle = link.ends.map((e) => `${e.device}:${e.port}`).join(' ↔ ')
  const buckets = link.recentBuckets ?? []

  return (
    <tr
      data-reliability-row="1"
      data-link-id={link.id}
      title={endsTitle || `${link.siteA} ↔ ${link.siteZ}`}
      style={{ height: ROW_HEIGHT_PX }}
    >
      <td style={tdStyle}>
        <strong style={{ color: '#0f172a' }}>{label}</strong>{' '}
        <span style={{ color: '#64748b' }}>
          {link.siteA} ↔ {link.siteZ}
        </span>
        {cap && (
          <span
            style={{
              marginLeft: 5,
              fontSize: 9,
              fontWeight: 600,
              padding: '0.5px 4px',
              borderRadius: 3,
              background: '#f1f5f9',
              color: '#475569',
            }}
          >
            {cap}
          </span>
        )}
      </td>
      <td style={{ ...tdStyle, color: '#475569' }}>{normalizedProvider(link.provider)}</td>
      <td style={tdStyle}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '1px 5px',
            borderRadius: 4,
            fontSize: 9,
            fontWeight: 700,
            background: stateStyle.bg,
            border: `1px solid ${stateStyle.border}`,
            color: stateStyle.color,
          }}
        >
          {stateStyle.label}
        </span>
      </td>
      <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 700, color: gradeColor }}>
        {formatReliabilityPct(link.availabilityPct)}
      </td>
      <td
        style={{
          ...tdStyle,
          textAlign: 'right',
          fontWeight: link.flaps >= FLAPPING_THRESHOLD ? 700 : 500,
          color:
            link.flaps >= FLAPPING_THRESHOLD
              ? theme.alert.down
              : link.flaps > 0
                ? theme.alert.warnDark
                : '#94a3b8',
        }}
      >
        {link.flaps}
      </td>
      <td
        style={{
          ...tdStyle,
          textAlign: 'right',
          color: link.downSec > 0 ? theme.alert.downDark : '#64748b',
        }}
      >
        {link.downSec > 0 ? formatDurationCompact(link.downSec) : '0s'}
      </td>
      <td style={{ ...tdStyle, textAlign: 'right', color: '#64748b' }}>
        {link.maintSec > 0 ? formatDurationCompact(link.maintSec) : '—'}
      </td>
      <td style={{ ...tdStyle, textAlign: 'right', color: '#64748b' }}>
        {link.mttrSec !== null && link.mttrSec > 0 ? formatDurationCompact(link.mttrSec) : '—'}
      </td>
      <td style={tdStyle}>
        {buckets.length > 0 ? (
          <span
            aria-label={`${buckets.length} recent reliability buckets`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 1.5, height: 12 }}
          >
            {buckets.map((b, idx) => (
              <span
                key={`${b.startSec}-${idx}`}
                style={{
                  width: 5,
                  height: 12,
                  borderRadius: 1,
                  background: BUCKET_COLORS[b.status],
                  display: 'inline-block',
                }}
              />
            ))}
          </span>
        ) : (
          <span style={{ color: '#94a3b8' }}>—</span>
        )}
      </td>
      <td style={{ ...tdStyle, textAlign: 'right' }}>
        {onLocateLink ? (
          <button
            type="button"
            data-locate-link={link.id}
            onClick={() => onLocateLink(link)}
            style={{
              background: '#f0f9ff',
              color: theme.hud.accentText,
              border: '1px solid #bae6fd',
              borderRadius: 4,
              padding: '2px 7px',
              fontFamily: 'inherit',
              fontSize: 9.5,
              fontWeight: 700,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Locate →
          </button>
        ) : (
          <span style={{ color: '#94a3b8' }}>—</span>
        )}
      </td>
    </tr>
  )
}

function defaultSortDirFor(key: ReliabilitySortKey): SortDir {
  return key === 'flaps' || key === 'downtime' || key === 'maint' || key === 'mttr' ? 'desc' : 'asc'
}

function ReliabilityScorecardTabInner({
  reliability,
  isLoading,
  window,
  onWindowChange,
  onLocateLink,
}: ReliabilityScorecardTabProps) {
  const [filter, setFilter] = useState<ReliabilityRowFilter>('all')
  const [carrierFilter, setCarrierFilter] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  const [sortBy, setSortBy] = useState<ReliabilitySortKey>('availability')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(VIEWPORT_HEIGHT_PX)

  const handleSort = (key: ReliabilitySortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy(key)
      setSortDir(defaultSortDirFor(key))
    }
  }

  const rows = useMemo(
    () =>
      reliability
        ? filterAndSortReliabilityRows(
            reliability.links,
            filter,
            carrierFilter,
            deferredSearch,
            sortBy,
            sortDir,
          )
        : [],
    [reliability, filter, carrierFilter, deferredSearch, sortBy, sortDir],
  )

  useEffect(() => {
    setScrollTop(0)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [filter, carrierFilter, deferredSearch, sortBy, sortDir, window])

  const virtualWin = useMemo(
    () =>
      computeVirtualWindow({
        totalCount: rows.length,
        scrollTop,
        viewportHeight,
        rowHeight: ROW_HEIGHT_PX,
        overscan: OVERSCAN_ROWS,
      }),
    [rows.length, scrollTop, viewportHeight],
  )

  const visibleRows = useMemo(
    () => rows.slice(virtualWin.start, virtualWin.end),
    [rows, virtualWin.start, virtualWin.end],
  )

  const sortIndicator = (key: ReliabilitySortKey) =>
    sortBy === key ? (sortDir === 'asc' ? '▲' : '▼') : ''

  if (isLoading && !reliability) {
    return (
      <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>
        Loading IS-IS link reliability…
      </div>
    )
  }

  if (!reliability || reliability.links.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, color: '#0f172a', fontSize: 11 }}>
            IS-IS Backbone Link Reliability
          </span>
          <div role="group" aria-label="Reliability window" style={{ display: 'flex', gap: 4 }}>
            {RELIABILITY_WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={window === w}
                onClick={() => onWindowChange?.(w)}
                style={chipBtnStyle(window === w)}
              >
                {w}
              </button>
            ))}
          </div>
        </div>
        <div
          style={{
            background: '#f8fafc',
            border: '1px solid #cbd5e1',
            borderRadius: 6,
            padding: 16,
            textAlign: 'center',
            color: '#64748b',
          }}
        >
          No IS-IS backbone link reliability samples recorded yet.
        </div>
      </div>
    )
  }

  const { fleet, carriers } = reliability
  const belowSlaCount = Math.max(0, fleet.observedLinkCount - fleet.meetingFourNines)
  const fleetColor = reliabilityColor(fleet.grade)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Header + Window Switcher */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, color: '#0f172a', fontSize: 11.5 }}>
            IS-IS Backbone Link Reliability
          </span>
          <span style={{ fontSize: 9.5, color: '#64748b' }}>
            {fleet.observedLinkCount}/{fleet.linkCount} observed · {reliability.retentionDays}d retention
          </span>
        </div>
        <div role="group" aria-label="Reliability window" style={{ display: 'flex', gap: 4 }}>
          {RELIABILITY_WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={window === w}
              onClick={() => onWindowChange?.(w)}
              style={chipBtnStyle(window === w)}
            >
              {w}
            </button>
          ))}
        </div>
      </div>

      {/* Fleet KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
        <div
          style={{
            background: '#ffffff',
            border: '1px solid #cbd5e1',
            borderLeft: `3px solid ${fleetColor}`,
            borderRadius: 6,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: '#64748b' }}>
            Fleet Uptime
          </div>
          <div style={{ fontSize: 17, fontWeight: 700, color: fleetColor, lineHeight: 1.2, marginTop: 2 }}>
            {formatReliabilityPct(fleet.availabilityPct)}
          </div>
          <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 2 }}>
            {fleet.observedLinkCount}/{fleet.linkCount} links observed
          </div>
        </div>

        <button
          type="button"
          onClick={() => setFilter((prev) => (prev === 'below-sla' ? 'all' : 'below-sla'))}
          style={{
            background: filter === 'below-sla' ? '#f0f9ff' : '#ffffff',
            border: `1px solid ${filter === 'below-sla' ? theme.hud.accent : '#cbd5e1'}`,
            borderLeft: `3px solid ${belowSlaCount > 0 ? theme.alert.warn : theme.reliability.fourNines}`,
            borderRadius: 6,
            padding: '8px 10px',
            textAlign: 'left',
            fontFamily: 'inherit',
            cursor: 'pointer',
          }}
        >
          <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: '#64748b' }}>
            Meeting 99.99% SLA
          </div>
          <div style={{ fontSize: 17, fontWeight: 700, color: '#0f172a', lineHeight: 1.2, marginTop: 2 }}>
            {fleet.meetingFourNines} / {fleet.observedLinkCount}
          </div>
          <div style={{ fontSize: 9.5, color: belowSlaCount > 0 ? theme.alert.warnDark : '#64748b', marginTop: 2 }}>
            {belowSlaCount} below 99.99%
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFilter((prev) => (prev === 'flapping' ? 'all' : 'flapping'))}
          style={{
            background: filter === 'flapping' ? '#fef2f2' : '#ffffff',
            border: `1px solid ${filter === 'flapping' ? theme.alert.down : '#cbd5e1'}`,
            borderLeft: `3px solid ${fleet.flappingLinks > 0 ? theme.alert.down : theme.reliability.fourNines}`,
            borderRadius: 6,
            padding: '8px 10px',
            textAlign: 'left',
            fontFamily: 'inherit',
            cursor: 'pointer',
          }}
        >
          <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: '#64748b' }}>
            Flapping (≥{FLAPPING_THRESHOLD})
          </div>
          <div
            style={{
              fontSize: 17,
              fontWeight: 700,
              color: fleet.flappingLinks > 0 ? theme.alert.down : '#15803d',
              lineHeight: 1.2,
              marginTop: 2,
            }}
          >
            {fleet.flappingLinks}
          </div>
          <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 2 }}>
            links with ≥{FLAPPING_THRESHOLD} flaps in {window}
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            setFilter((prev) => {
              const target = fleet.downLinks > 0 ? 'down' : 'maint'
              return prev === target ? 'all' : target
            })
          }
          style={{
            background: filter === 'down' || filter === 'maint' ? '#fef2f2' : '#ffffff',
            border: `1px solid ${filter === 'down' || filter === 'maint' ? theme.alert.down : '#cbd5e1'}`,
            borderLeft: `3px solid ${fleet.downLinks > 0 ? theme.alert.down : fleet.maintLinks > 0 ? theme.reliability.maint : theme.reliability.fourNines}`,
            borderRadius: 6,
            padding: '8px 10px',
            textAlign: 'left',
            fontFamily: 'inherit',
            cursor: 'pointer',
          }}
        >
          <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: '#64748b' }}>
            Active Down / Maint
          </div>
          <div style={{ fontSize: 17, fontWeight: 700, color: '#0f172a', lineHeight: 1.2, marginTop: 2 }}>
            <span style={{ color: fleet.downLinks > 0 ? theme.alert.down : '#15803d' }}>
              {fleet.downLinks}
            </span>
            <span style={{ color: '#94a3b8', fontSize: 13 }}> / </span>
            <span style={{ color: '#475569' }}>{fleet.maintLinks}</span>
          </div>
          <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 2 }}>
            {fleet.downLinks} down · {fleet.maintLinks} admin maint
          </div>
        </button>

        <div
          style={{
            background: '#ffffff',
            border: '1px solid #cbd5e1',
            borderLeft: `3px solid ${fleet.totalFlaps > 0 ? theme.alert.warn : theme.reliability.fourNines}`,
            borderRadius: 6,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: '#64748b' }}>
            Total Flaps
          </div>
          <div
            style={{
              fontSize: 17,
              fontWeight: 700,
              color: fleet.totalFlaps > 0 ? theme.alert.warnDark : '#15803d',
              lineHeight: 1.2,
              marginTop: 2,
            }}
          >
            {fleet.totalFlaps}
          </div>
          <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 2 }}>
            UP → DOWN transitions ({window})
          </div>
        </div>
      </div>

      {/* Carrier SLA Rollup Strip */}
      {carriers.length > 0 && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 }}>
            <span style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: '#64748b' }}>
              Carrier SLA Rollup (click to filter)
            </span>
            {carrierFilter && (
              <button
                type="button"
                onClick={() => setCarrierFilter(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  color: theme.hud.accentText,
                  fontFamily: 'inherit',
                  fontSize: 9.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ✕ Clear carrier ({carrierFilter})
              </button>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 6 }}>
            {carriers.map((c) => {
              const active = carrierFilter === c.provider
              const color = reliabilityColor(c.grade)
              return (
                <button
                  key={c.provider}
                  type="button"
                  data-carrier-card={c.provider}
                  aria-pressed={active}
                  onClick={() => setCarrierFilter((prev) => (prev === c.provider ? null : c.provider))}
                  style={{
                    background: active ? '#f0f9ff' : '#ffffff',
                    border: `1px solid ${active ? theme.hud.accent : '#cbd5e1'}`,
                    borderLeft: `3px solid ${color}`,
                    borderRadius: 6,
                    padding: '6px 8px',
                    textAlign: 'left',
                    fontFamily: 'inherit',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <strong style={{ fontSize: 10.5, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {c.provider}
                    </strong>
                    <span style={{ fontSize: 11, fontWeight: 700, color, flexShrink: 0 }}>
                      {formatReliabilityPct(c.availabilityPct)}
                    </span>
                  </div>
                  <div style={{ fontSize: 9.5, color: '#64748b' }}>
                    {c.meetingFourNines}/{c.linkCount} 4-nines · {c.totalFlaps}f ·{' '}
                    {c.totalDownSec > 0 ? formatDurationCompact(c.totalDownSec) : '0s'} down
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Search + Filter Chips */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
        <input
          type="text"
          className="net3d-mobile-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter circuit, site, router, port, or carrier…"
          aria-label="Filter reliability links"
          style={{
            flex: 1,
            minWidth: 'min(180px, 100%)',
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
            ['all', `All (${reliability.links.length})`],
            ['below-sla', `Below 99.99% (${belowSlaCount})`],
            ['flapping', `Flapping ≥${FLAPPING_THRESHOLD} (${fleet.flappingLinks})`],
            ['down', `Down (${fleet.downLinks})`],
            ['maint', `Maint (${fleet.maintLinks})`],
          ] as Array<[ReliabilityRowFilter, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
            style={chipBtnStyle(filter === id)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Virtualized Scorecard Table */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          setScrollTop(el.scrollTop)
          if (el.clientHeight > 0 && el.clientHeight !== viewportHeight) {
            setViewportHeight(el.clientHeight)
          }
        }}
        style={{
          width: '100%',
          overflowX: 'auto',
          overflowY: 'auto',
          maxHeight: VIEWPORT_HEIGHT_PX,
          border: '1px solid #cbd5e1',
          borderRadius: 6,
        }}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10, background: '#ffffff' }}>
          <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
            <tr>
              <th style={thStyle}>
                <button type="button" onClick={() => handleSort('link')} style={sortHeaderBtnStyle(sortBy === 'link')}>
                  Link / Corridor {sortIndicator('link')}
                </button>
              </th>
              <th style={thStyle}>
                <button type="button" onClick={() => handleSort('provider')} style={sortHeaderBtnStyle(sortBy === 'provider')}>
                  Carrier {sortIndicator('provider')}
                </button>
              </th>
              <th style={thStyle}>State</th>
              <th style={{ ...thStyle, textAlign: 'right' }}>
                <button
                  type="button"
                  onClick={() => handleSort('availability')}
                  style={sortHeaderBtnStyle(sortBy === 'availability', true)}
                >
                  Uptime % {sortIndicator('availability')}
                </button>
              </th>
              <th style={{ ...thStyle, textAlign: 'right' }}>
                <button type="button" onClick={() => handleSort('flaps')} style={sortHeaderBtnStyle(sortBy === 'flaps', true)}>
                  Flaps {sortIndicator('flaps')}
                </button>
              </th>
              <th style={{ ...thStyle, textAlign: 'right' }}>
                <button
                  type="button"
                  onClick={() => handleSort('downtime')}
                  style={sortHeaderBtnStyle(sortBy === 'downtime', true)}
                >
                  Downtime {sortIndicator('downtime')}
                </button>
              </th>
              <th style={{ ...thStyle, textAlign: 'right' }}>
                <button type="button" onClick={() => handleSort('maint')} style={sortHeaderBtnStyle(sortBy === 'maint', true)}>
                  Maint {sortIndicator('maint')}
                </button>
              </th>
              <th style={{ ...thStyle, textAlign: 'right' }}>
                <button type="button" onClick={() => handleSort('mttr')} style={sortHeaderBtnStyle(sortBy === 'mttr', true)}>
                  MTTR {sortIndicator('mttr')}
                </button>
              </th>
              <th style={thStyle}>Recent</th>
              <th style={{ ...thStyle, textAlign: 'right' }}>Map</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={10} style={{ ...tdStyle, textAlign: 'center', color: '#64748b', padding: 14 }}>
                  No matching links
                </td>
              </tr>
            ) : (
              <>
                {virtualWin.topSpacerPx > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={10} style={{ height: virtualWin.topSpacerPx, padding: 0, border: 0 }} />
                  </tr>
                )}
                {visibleRows.map((link) => (
                  <ReliabilityScorecardRow key={link.id} link={link} onLocateLink={onLocateLink} />
                ))}
                {virtualWin.bottomSpacerPx > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={10} style={{ height: virtualWin.bottomSpacerPx, padding: 0, border: 0 }} />
                  </tr>
                )}
              </>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export const ReliabilityScorecardTab = memo(ReliabilityScorecardTabInner)
