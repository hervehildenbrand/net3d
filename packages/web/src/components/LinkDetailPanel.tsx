import { memo, useEffect, useMemo, useState } from 'react'
import {
  formatBgpTimestamp,
  formatBps,
  formatCapacityShort,
  formatCommitRate,
  isPortAdminDown,
  lineDownInfo,
  type BackboneLinkReliability,
  type CircuitEndHealth,
  type CircuitLive,
  type HistoryRange,
  type OutageInterval,
  type ReliabilityWindow,
} from '@net3d/shared'
import { useLinkReliabilityDetail } from '../hooks/useLinkReliability'
import { useCircuitHistory } from '../hooks/useTrafficHistory'
import type { ArcLine, LinkEnd } from '../map/arcLines'
import { SourceSwatch } from '../map/MapLegend'
import { sourceStyles, type Coverage, type StrokeKind } from '../map/routeCoverage'
import { lineHealth, severityBadge } from '../lib/linkHealth'
import { dirLive, formatPct, utilColor } from '../lib/liveTelemetry'
import { matchArcLineReliability, type ArcLineReliabilityMatch } from '../lib/reliabilityView'
import { buildOverlapRowSummary } from '../map/physicalOverlap'
import { detailPanelStyleFor, Row, Section } from './detailChrome'
import { LinkReliabilitySection } from './LinkReliabilitySection'
import { PortHealthDetails } from './PortHealthDetails'
import { TrafficHistoryChart } from './TrafficHistoryChart'

export interface LinkDetailPanelProps {
  line: ArcLine
  live: Map<string, CircuitLive> | undefined
  historyAvailable?: boolean
  reliabilityLinks?: readonly BackboneLinkReliability[]
  reliabilityWindow?: ReliabilityWindow
  onReliabilityWindowChange?: (window: ReliabilityWindow) => void
  onClose: () => void
  /** Optional site-level back action label (e.g. "← Site overview"). */
  backLabel?: string
  /** Optional peer site name to offer a 1-click jump button when opened from Site View. */
  jumpPeerSite?: string
  onJumpToSite?: (siteName: string) => void
  /** Clock override for deterministic timestamp tests. */
  nowMs?: number
  /** Links sharing the map spot this one was picked from (Physical overlap picker). */
  overlapSiblings?: readonly ArcLine[]
  onSelectSibling?: (key: string) => void
  /** Optional top inset (px) to clear top-right map chrome. */
  topOffset?: number
  /** Embedded inside MobileBottomSheet below 768 px (sheet owns chrome/close/back). */
  mobile?: boolean
}

const SWITCH_BTN = {
  background: '#f1f5f9',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  padding: '2px 8px',
  cursor: 'pointer',
  color: '#334155',
  fontFamily: 'inherit',
  fontSize: 11,
} as const

/** `Path i of N here` with ◀ ▶ and a row per link sharing the clicked spot; hidden for one link or a vanished one. */
export function OverlapSiblingSwitcher({
  line,
  siblings,
  live,
  onSelectSibling,
}: {
  line: ArcLine
  siblings?: readonly ArcLine[]
  live: Map<string, CircuitLive> | undefined
  onSelectSibling?: (key: string) => void
}) {
  const idx = siblings ? siblings.findIndex((s) => s.key === line.key) : -1
  if (!siblings || siblings.length <= 1 || !onSelectSibling || idx < 0) return null
  const n = siblings.length
  const step = (d: number) => onSelectSibling(siblings[(idx + d + n) % n]!.key)
  const downMap = new Map(siblings.map((s) => [s.key, lineDownInfo(s, live)]))
  return (
    <div
      data-overlap-switcher="true"
      style={{ marginBottom: 10, padding: 6, borderRadius: 6, border: '1px solid #cbd5e1', background: '#f8fafc', fontSize: 11 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
        <button type="button" aria-label="Previous overlapping path" onClick={() => step(-1)} style={SWITCH_BTN}>
          ◀
        </button>
        <span style={{ flex: 1, textAlign: 'center', fontWeight: 600, color: '#334155' }}>{`Path ${idx + 1} of ${n} here`}</span>
        <button type="button" aria-label="Next overlapping path" onClick={() => step(1)} style={SWITCH_BTN}>
          ▶
        </button>
      </div>
      <div style={{ maxHeight: 112, overflowY: 'auto' }}>
        {siblings.map((s) => {
          const r = buildOverlapRowSummary(s, { live, downMap })
          const active = s.key === line.key
          return (
            <button
              key={s.key}
              type="button"
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelectSibling(s.key)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                width: '100%',
                padding: '3px 6px',
                border: 'none',
                borderRadius: 4,
                background: active ? '#e0f2fe' : 'transparent',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: 11,
                color: '#0f172a',
                textAlign: 'left',
              }}
            >
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: r.dotColor, flex: 'none' }} />
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {[r.routeLabel, r.cidLabel].filter(Boolean).join(' · ')}
              </span>
              <span style={{ color: '#475569', whiteSpace: 'nowrap' }}>{r.statusBadge?.label ?? r.trafficLabel ?? ''}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function routeDistance(km: number) {
  if (km > 0 && km < 0.001) return '<1 m'
  return km < 0.1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`
}

function routeShare(km: number, total: number) {
  if (!total) return '—'
  const pct = km / total * 100
  if (pct > 0 && pct < 0.1) return '<0.1%'
  if (pct > 99.9 && pct < 100) return '>99.9%'
  return `${Number(pct.toFixed(1))}%`
}

function SourceLabel({ kind }: { kind: StrokeKind }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <SourceSwatch kind={kind} />{sourceStyles[kind].label}
    </span>
  )
}

function RouteCoverageSection({ coverage }: { coverage: Coverage }) {
  if (coverage.kind === 'fallback') {
    return (
      <Section title="Route coverage">
        <SourceLabel kind="fallback" />
        <div>This arc is illustrative.</div>
        {coverage.directKm !== undefined && <Row k="Direct site distance" v={routeDistance(coverage.directKm)} />}
      </Section>
    )
  }
  if (coverage.kind === 'unknown') {
    return <Section title="Route coverage"><SourceLabel kind="unknown" /></Section>
  }
  if (coverage.kind !== 'source') return null

  const { source, documentedKm, inferredKm } = coverage
  const total = documentedKm + inferredKm
  const gaps = source.inferred.filter(run => run.kind === 'gap').length
  const sites = source.inferred.length - gaps
  const amount = (km: number) => (
    <>{routeDistance(km)}<span style={{ display: 'inline-block', width: '8ch' }}>{routeShare(km, total)}</span></>
  )
  return (
    <Section title="Route coverage" right={<strong>{source.inferred.length ? 'Partial KMZ' : 'Complete KMZ'}</strong>}>
      <Row k="Total" v={routeDistance(total)} />
      <Row k={<SourceLabel kind="kmz" />} v={amount(documentedKm)} />
      <Row k={<SourceLabel kind="inferred" />} v={amount(inferredKm)} />
      <div style={{ color: '#475569', fontSize: 11, marginTop: 4 }}>
        {gaps} gap{gaps === 1 ? '' : 's'} · {sites} site connection{sites === 1 ? '' : 's'}
      </div>
      {source.ambiguous && <div style={{ color: '#92400e', marginTop: 4 }}>Review this route. Multiple KMZ paths ranked equally.</div>}
    </Section>
  )
}

function EndPortCard({ end, mtuMismatch }: { end: CircuitEndHealth; mtuMismatch: boolean }) {
  const cap = formatCapacityShort(end.capacityBps)
  const adminDown = isPortAdminDown(end.adminState)
  const oper = end.operState?.toUpperCase() ?? null
  const peak = Math.max(end.rxBps ?? 0, end.txBps ?? 0)
  const hasCapacityMeter = Boolean(
    end.capacityBps && end.capacityBps > 0 && (end.rxBps !== null || end.txBps !== null),
  )
  const pct =
    !end.stale && hasCapacityMeter && end.capacityBps
      ? Math.min(100, (peak / end.capacityBps) * 100)
      : null
  const barColor = end.stale ? '#94a3b8' : pct !== null && pct > 0 ? utilColor(pct) : '#cbd5e1'

  return (
    <div
      style={{
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: 6,
        padding: '8px 10px',
        marginTop: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, color: '#0f172a' }}>
          {end.device}:{end.iface}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 600,
              padding: '1px 5px',
              borderRadius: 4,
              background: '#f1f5f9',
              color: '#475569',
            }}
          >
            {end.site}
          </span>
          {cap && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#e2e8f0',
                color: '#334155',
              }}
            >
              {cap}
            </span>
          )}
          {adminDown ? (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: '#f1f5f9',
                color: '#64748b',
              }}
            >
              ADMIN DOWN
            </span>
          ) : (
            oper && (
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: oper === 'UP' ? '#dcfce7' : '#fee2e2',
                  color: oper === 'UP' ? '#15803d' : '#b91c1c',
                }}
              >
                {oper}
              </span>
            )
          )}
          {mtuMismatch && (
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
              MTU MISMATCH
            </span>
          )}
        </span>
      </div>
      {(end.rxBps !== null || end.txBps !== null) && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: 5,
            fontSize: 11,
            color: '#0f172a',
            fontWeight: 600,
          }}
        >
          <span>
            ↓ {end.rxBps !== null ? formatBps(end.rxBps) : '—'} · ↑ {end.txBps !== null ? formatBps(end.txBps) : '—'}
          </span>
          <span style={{ color: end.stale ? '#94a3b8' : '#475569', fontWeight: 500 }}>
            {end.stale ? 'stale' : pct !== null ? `${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%` : '—'}
          </span>
        </div>
      )}
      {hasCapacityMeter && (
        <div style={{ marginTop: 4, height: 4, borderRadius: 2, background: '#e2e8f0', overflow: 'hidden' }}>
          <div
            style={{
              width: `${pct !== null ? Math.max(pct, pct > 0 ? 2 : 0) : 0}%`,
              height: '100%',
              background: barColor,
              borderRadius: 2,
            }}
          />
        </div>
      )}
      <PortHealthDetails health={end} operState={end.operState} adminState={end.adminState} />
    </div>
  )
}

/** Parse a `router iface` LinkEnd side into `device:iface`. */
function parseEndSide(text: string | null): string | null {
  if (!text) return null
  const trimmed = text.trim()
  const idx = trimmed.indexOf(' ')
  if (idx <= 0 || idx >= trimmed.length - 1) return null
  const dev = trimmed.slice(0, idx).trim()
  const iface = trimmed.slice(idx + 1).trim()
  return dev && iface ? `${dev}:${iface}` : null
}

/**
 * Extract fallback `device:iface` targets from ArcLine.ends oriented from siteA -> siteZ
 * (`~device:iface` tells the server to flip RX/TX when only siteZ's router is known).
 */
export function extractFallbackEnds(ends: readonly LinkEnd[], selectedCid?: string | null): string[] {
  const scoped = selectedCid ? ends.filter((e) => e.id === selectedCid) : ends
  const out: string[] = []
  for (const e of scoped) {
    const a = parseEndSide(e.a)
    if (a) {
      out.push(a)
      continue
    }
    const z = parseEndSide(e.z)
    if (z) out.push(`~${z}`)
  }
  return out
}

const histChipStyle = (active: boolean): React.CSSProperties => ({
  border: `1px solid ${active ? '#2563eb' : '#cbd5e1'}`,
  background: active ? '#eff6ff' : '#ffffff',
  color: active ? '#1d4ed8' : '#475569',
  borderRadius: 4,
  padding: '2px 7px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 10.5,
  fontWeight: active ? 700 : 500,
})

function mergeOutageIntervals(intervals: readonly OutageInterval[]): OutageInterval[] {
  if (intervals.length <= 1) return [...intervals]
  const byKind: Record<OutageInterval['kind'], OutageInterval[]> = { down: [], maint: [] }
  for (const iv of intervals) {
    if (!Number.isFinite(iv.startSec) || !Number.isFinite(iv.endSec) || iv.endSec <= iv.startSec) {
      continue
    }
    byKind[iv.kind].push(iv)
  }
  const out: OutageInterval[] = []
  for (const kind of ['down', 'maint'] as const) {
    const sorted = byKind[kind].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
    for (const iv of sorted) {
      const prev = out[out.length - 1]
      if (prev && prev.kind === kind && iv.startSec <= prev.endSec) {
        if (iv.endSec > prev.endSec) prev.endSec = iv.endSec
      } else {
        out.push({ startSec: iv.startSec, endSec: iv.endSec, kind })
      }
    }
  }
  out.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
  return out
}

function LinkReliabilityConnectedSection({
  match,
  window,
  onWindowChange,
  nowMs,
}: {
  match: ArcLineReliabilityMatch
  window: ReliabilityWindow
  onWindowChange?: (window: ReliabilityWindow) => void
  nowMs?: number
}) {
  const matchedIds = useMemo(() => match.links.map((l) => l.id), [match.links])
  const detail = useLinkReliabilityDetail(matchedIds, window, matchedIds.length > 0)

  return (
    <LinkReliabilitySection
      links={match.links}
      rollup={match.rollup}
      window={window}
      onWindowChange={onWindowChange}
      detailItems={detail.data?.items}
      detailLoading={detail.isLoading}
      nowMs={nowMs}
    />
  )
}

function LinkTrafficHistorySection({
  line,
  live,
  matchedReliabilityLinks,
}: {
  line: ArcLine
  live: Map<string, CircuitLive> | undefined
  matchedReliabilityLinks?: readonly BackboneLinkReliability[]
}) {
  const [range, setRange] = useState<HistoryRange>('24h')
  const [includeErrors, setIncludeErrors] = useState(false)
  const [selectedCid, setSelectedCid] = useState<string | null>(null)

  useEffect(() => {
    setSelectedCid(null)
  }, [line.key])

  const activeCids = useMemo(
    () => (selectedCid ? [selectedCid] : line.cids),
    [selectedCid, line.cids],
  )
  const fallbackEnds = useMemo(
    () => extractFallbackEnds(line.ends, selectedCid),
    [line.ends, selectedCid],
  )

  const capacityBps = useMemo(() => {
    const scoped = selectedCid
      ? line.circuits.filter((c) => c.cid === selectedCid)
      : line.circuits
    // Prefer gNMI port capacity when known, fall back to NetBox commit rate (kbps)
    let liveCap = 0
    for (const c of scoped) {
      const endCaps = (live?.get(c.cid)?.health?.ends ?? [])
        .map((e) => e.capacityBps)
        .filter((v): v is number => !!v && v > 0)
      if (endCaps.length > 0) liveCap += Math.min(...endCaps)
    }
    if (liveCap > 0) return liveCap
    const totalKbps = scoped.reduce((sum, c) => sum + (c.commitRate ?? 0), 0)
    return totalKbps > 0 ? totalKbps * 1000 : null
  }, [line.circuits, selectedCid, live])

  const history = useCircuitHistory(
    {
      cids: activeCids,
      fromSite: line.siteA,
      toSite: line.siteZ,
      fallbackEnds,
      range,
      includeErrors,
    },
    true,
  )

  const reliabilityIds = useMemo(
    () => (matchedReliabilityLinks ?? []).map((l) => l.id),
    [matchedReliabilityLinks],
  )
  const reliabilityDetail30d = useLinkReliabilityDetail(
    reliabilityIds,
    '30d',
    reliabilityIds.length > 0,
  )
  const outageBands = useMemo(() => {
    const items = reliabilityDetail30d.data?.items
    if (!items || items.length === 0) return undefined
    let scopedItems = items
    if (selectedCid && matchedReliabilityLinks) {
      const allowedIds = new Set(
        matchedReliabilityLinks.filter((l) => l.cid === selectedCid).map((l) => l.id),
      )
      scopedItems = items.filter((item) => allowedIds.has(item.id))
    }
    const raw: OutageInterval[] = []
    for (const item of scopedItems) {
      for (const o of item.outages) raw.push(o)
    }
    return raw.length > 0 ? mergeOutageIntervals(raw) : undefined
  }, [reliabilityDetail30d.data?.items, selectedCid, matchedReliabilityLinks])

  return (
    <Section title="Traffic History">
      {line.circuits.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
          <button type="button" onClick={() => setSelectedCid(null)} style={histChipStyle(selectedCid === null)}>
            {`All (${line.circuits.length})`}
          </button>
          {line.circuits.map((c) => (
            <button
              key={c.cid}
              type="button"
              onClick={() => setSelectedCid(c.cid)}
              style={histChipStyle(selectedCid === c.cid)}
            >
              {c.cid}
            </button>
          ))}
        </div>
      )}
      <TrafficHistoryChart
        data={history.data}
        isLoading={history.isLoading}
        isFetching={history.isFetching}
        isError={history.isError}
        onRetry={() => void history.refetch()}
        range={range}
        onRangeChange={setRange}
        includeErrors={includeErrors}
        onToggleErrors={() => setIncludeErrors((v) => !v)}
        txLabel={`${line.siteA} → ${line.siteZ}`}
        rxLabel={`${line.siteZ} → ${line.siteA}`}
        capacityBps={capacityBps}
        outageBands={outageBands}
      />
    </Section>
  )
}

/**
 * Right-side inspector drawer for a clicked internal backbone/circuit link,
 * surfacing pure-gNMI port health (optics DOM, PPS, errors/discards, flaps, MTU)
 * alongside IS-IS/SR/LLDP diagnostics and optional Prometheus traffic history.
 */
function LinkDetailPanelInner({
  line,
  live,
  historyAvailable = false,
  reliabilityLinks,
  reliabilityWindow,
  onReliabilityWindowChange,
  onClose,
  backLabel,
  jumpPeerSite,
  onJumpToSite,
  nowMs,
  overlapSiblings,
  onSelectSibling,
  topOffset = 0,
  mobile = false,
}: LinkDetailPanelProps) {
  const effectiveReliabilityWindow = reliabilityWindow ?? '7d'

  const reliabilityMatch = useMemo(
    () => (reliabilityLinks?.length ? matchArcLineReliability(line, reliabilityLinks) : null),
    [line, reliabilityLinks],
  )

  const dirA = live?.size ? dirLive(line.cids, live, line.siteA) : null
  const dirZ = live?.size ? dirLive(line.cids, live, line.siteZ) : null

  // Collect rolled-up health severity & alerts across topology + circuits
  const { severity: overallSeverity, alerts: allAlerts } = lineHealth(line, live)
  const badge = severityBadge(overallSeverity)
  const isisTs = formatBgpTimestamp(line.isisUpSince, nowMs)
  const hasTopologyInfo =
    line.rows.length > 0 || Boolean(line.metric) || Boolean(isisTs) || Boolean(line.srLabel) || Boolean(line.lldpUnconfirmed)

  return (
    <aside aria-label="Internal link details" style={detailPanelStyleFor({ topOffset, mobile })}>
      {((!mobile && backLabel) || (jumpPeerSite && onJumpToSite)) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            marginBottom: 10,
            paddingBottom: 8,
            borderBottom: '1px solid #e2e8f0',
          }}
        >
          {!mobile && backLabel ? (
            <button
              type="button"
              onClick={onClose}
              style={{
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: 5,
                padding: '3px 8px',
                cursor: 'pointer',
                color: '#334155',
                fontFamily: 'inherit',
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              {backLabel}
            </button>
          ) : (
            <span />
          )}
          {jumpPeerSite && onJumpToSite && (
            <button
              type="button"
              onClick={() => onJumpToSite(jumpPeerSite)}
              style={{
                background: '#0891b2',
                border: '1px solid #0891b2',
                borderRadius: 5,
                padding: '3px 9px',
                cursor: 'pointer',
                color: '#ffffff',
                fontFamily: 'inherit',
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              {`Jump to ${jumpPeerSite} →`}
            </button>
          )}
        </div>
      )}
      <OverlapSiblingSwitcher line={line} siblings={overlapSiblings} live={live} onSelectSibling={onSelectSibling} />
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 6px',
                borderRadius: 4,
                background: '#eff6ff',
                color: '#1d4ed8',
                border: '1px solid #3b82f6',
              }}
            >
              INTERNAL LINK
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 6px',
                borderRadius: 4,
                background: badge.bg,
                color: badge.color,
                border: `1px solid ${badge.border}`,
              }}
            >
              {badge.label}
            </span>
          </div>
          <div style={{ fontSize: 15, fontWeight: 700, color: '#0f172a' }}>{line.title}</div>
          <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
            {line.siteA} ↔ {line.siteZ}
          </div>
        </div>
        {!mobile && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close link details"
            style={{
              background: '#f1f5f9',
              border: '1px solid #cbd5e1',
              borderRadius: 6,
              padding: '4px 8px',
              cursor: 'pointer',
              color: '#334155',
              fontFamily: 'inherit',
              fontSize: 12,
            }}
          >
            ✕
          </button>
        )}
      </div>

      {/* Active alerts callout */}
      {allAlerts.length > 0 && (
        <div
          style={{
            marginBottom: 14,
            padding: '8px 10px',
            borderRadius: 6,
            background: overallSeverity === 'crit' ? '#fef2f2' : '#fffbeb',
            border: `1px solid ${overallSeverity === 'crit' ? '#dc2626' : '#f59e0b'}`,
            color: overallSeverity === 'crit' ? '#991b1b' : '#92400e',
            fontSize: 11,
            lineHeight: 1.45,
          }}
        >
          {allAlerts.map((msg) => (
            <div key={msg}>⚠ {msg}</div>
          ))}
        </div>
      )}

      {/* Routing & Topology Diagnostics (pure gNMI) */}
      {hasTopologyInfo && (
        <Section title="Routing & Topology (gNMI)">
          {line.metric && (
            <Row
              k="IS-IS metric"
              v={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <span>
                    {line.metric.a === line.metric.z
                      ? String(line.metric.a)
                      : `→ ${line.metric.a ?? '?'} · ← ${line.metric.z ?? '?'}`}
                  </span>
                  {line.isisAsymmetric && (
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
                      ASYMMETRIC
                    </span>
                  )}
                  {line.isisOneWay && (
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 700,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: '#fee2e2',
                        color: '#b91c1c',
                      }}
                    >
                      ONE-WAY
                    </span>
                  )}
                </span>
              }
            />
          )}
          {isisTs && (
            <Row
              k="IS-IS last flap"
              v={
                <span title={`IS-IS up since: ${isisTs.fullUtc}`}>
                  {isisTs.dateTime} · {isisTs.relative}
                </span>
              }
            />
          )}
          {line.srLabel && <Row k="SR-MPLS" v={line.srLabel} />}
          {line.lldpUnconfirmed && (
            <Row
              k="LLDP"
              v={<span style={{ color: '#b45309', fontWeight: 600 }}>LLDP unconfirmed</span>}
            />
          )}
          {line.rows.length > 0 && (
            <div style={{ marginTop: 4, fontSize: 10.5, color: '#64748b', lineHeight: 1.45 }}>
              {line.rows.map((r, i) => (
                <div key={i}>{r}</div>
              ))}
            </div>
          )}
        </Section>
      )}

      {/* IS-IS historical reliability & uptime barcode */}
      {reliabilityMatch && (
        <LinkReliabilityConnectedSection
          match={reliabilityMatch}
          window={effectiveReliabilityWindow}
          onWindowChange={onReliabilityWindowChange}
          nowMs={nowMs}
        />
      )}

      {/* Aggregate directional traffic */}
      {(dirA?.bps != null || dirZ?.bps != null) && (
        <Section title="Live Traffic">
          {dirA?.bps != null && (
            <Row
              k={`${line.siteA} → ${line.siteZ}`}
              v={`${formatBps(dirA.bps)}${dirA.pct !== null ? ` · ${formatPct(dirA.pct)}%` : ''}`}
            />
          )}
          {dirZ?.bps != null && (
            <Row
              k={`${line.siteZ} → ${line.siteA}`}
              v={`${formatBps(dirZ.bps)}${dirZ.pct !== null ? ` · ${formatPct(dirZ.pct)}%` : ''}`}
            />
          )}
        </Section>
      )}

      {/* Historical traffic chart (shown only when Prometheus history is configured) */}
      {historyAvailable && (
        <LinkTrafficHistorySection
          line={line}
          live={live}
          matchedReliabilityLinks={reliabilityMatch?.links}
        />
      )}

      {line.coverage && <RouteCoverageSection coverage={line.coverage} />}

      {/* Circuits & Monitored Port Cards */}
      {line.circuits.length > 0 && (
        <Section title={`Circuits (${line.circuits.length})`}>
          {line.circuits.map((c) => {
            const cl = live?.get(c.cid)
            const health = cl?.health
            const end = line.ends.find((e) => e.id === c.cid)
            return (
              <div key={c.id} style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                  <span style={{ fontWeight: 700, color: '#0f172a' }}>{c.cid}</span>
                  <span style={{ fontSize: 10.5, color: '#64748b' }}>
                    {c.provider ?? 'unknown'} · {formatCommitRate(c.commitRate)} · {c.status}
                  </span>
                </div>
                {health && health.ends.length > 0 ? (
                  health.ends.map((portEnd) => (
                    <EndPortCard
                      key={`${portEnd.device}:${portEnd.iface}`}
                      end={portEnd}
                      mtuMismatch={health.mtuMismatch}
                    />
                  ))
                ) : (
                  end && (
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 3 }}>
                      {end.a ?? '?'} ↔ {end.z ?? '?'}
                    </div>
                  )
                )}
              </div>
            )
          })}
        </Section>
      )}

      {/* Non-circuit LLDP/IGP endpoints fallback */}
      {line.ends.filter((e) => !line.circuits.some((c) => c.cid === e.id)).length > 0 && (
        <Section title="Observed Ports">
          {line.ends
            .filter((e) => !line.circuits.some((c) => c.cid === e.id))
            .map((e) => (
              <div key={e.id} style={{ fontSize: 11, color: '#334155', padding: '2px 0' }}>
                {e.a ?? '?'} ↔ {e.z ?? '?'}
              </div>
            ))}
        </Section>
      )}
    </aside>
  )
}

export const LinkDetailPanel = memo(LinkDetailPanelInner)
