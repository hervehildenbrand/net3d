import { memo, useEffect, useMemo, useState } from 'react'
import {
  formatBgpTimestamp,
  formatBps,
  formatCapacityShort,
  formatPrefixCount,
  isPortAdminDown,
  type BgpAfiCount,
  type BgpExternalStub,
  type BgpLinkInfo,
  type BgpPeerSession,
  type HistoryRange,
} from '@net3d/shared'
import { useInterfaceHistory } from '../hooks/useTrafficHistory'
import { bgpLiveSummary } from '../map/bgpStubs'
import { utilColor } from '../lib/liveTelemetry'
import { detailPanelStyleFor, Row, Section } from './detailChrome'
import { PortHealthDetails } from './PortHealthDetails'
import { TrafficHistoryChart } from './TrafficHistoryChart'

interface BgpDetailPanelProps {
  stub: BgpExternalStub
  historyAvailable?: boolean
  onClose: () => void
  /** Optional back button label (e.g. "← Alarms"). */
  backLabel?: string
  /** Optional NAPALM-enriched sessions (replaces stub.sessions when loaded). */
  sessionsOverride?: BgpPeerSession[] | null
  sessionsSource?: 'napalm' | 'gnmi' | null
  napalmLoading?: boolean
  napalmError?: boolean
  onRefreshNapalm?: () => void
  /** Clock override for deterministic timestamp tests. */
  nowMs?: number
  /** Optional top inset (px) to clear top-right map chrome. */
  topOffset?: number
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}

function categoryBadgeStyle(stub: BgpExternalStub): { label: string; bg: string; color: string; border: string } {
  if (stub.category === 'scrub') {
    if (stub.scrubActive) {
      return { label: 'SCRUB ACTIVE', bg: '#ea580c', color: '#ffffff', border: '#c2410c' }
    }
    return { label: 'SCRUB STANDBY', bg: '#f1f5f9', color: '#475569', border: '#94a3b8' }
  }
  if (stub.category === 'transit') {
    return { label: 'TRANSIT', bg: '#f5f3ff', color: '#5b21b6', border: '#7c3aed' }
  }
  if (stub.category === 'ixp') {
    return { label: 'IXP', bg: '#f0fdfa', color: '#115e59', border: '#0d9488' }
  }
  return { label: 'PNI', bg: '#fffbeb', color: '#92400e', border: '#d97706' }
}

function formatExact(n: number | null): string {
  return n === null ? '—' : n.toLocaleString('en-US')
}

const NOTIF_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000

function isRecentNotification(iso: string | null | undefined, nowMs: number): boolean {
  if (!iso) return false
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return false
  const age = nowMs - ms
  return age >= 0 && age <= NOTIF_RECENT_WINDOW_MS
}

function formatNotificationCode(code: string | null | undefined, subcode: string | null | undefined): string | null {
  if (!code) return null
  return subcode ? `${code}/${subcode}` : code
}

function bgpSessionNotifications(
  s: BgpPeerSession,
  nowMs: number,
): { badge: string; tooltip: string; inlineCode: string | null } | null {
  const rx = s.notificationsReceived ?? 0
  const tx = s.notificationsSent ?? 0
  const rxCode = formatNotificationCode(s.lastNotificationErrorCodeReceived, s.lastNotificationErrorSubcodeReceived)
  const txCode = formatNotificationCode(s.lastNotificationErrorCodeSent, s.lastNotificationErrorSubcodeSent)
  if (rx <= 0 && tx <= 0 && !rxCode && !txCode) return null

  const tipParts: string[] = [`Notifications — rx: ${rx}, tx: ${tx}`]
  if (rxCode) {
    const rxTs = formatBgpTimestamp(s.lastNotificationTimeReceived, nowMs)
    tipParts.push(`Last RX: ${rxCode}${rxTs ? ` (${rxTs.fullUtc})` : ''}`)
  }
  if (txCode) {
    const txTs = formatBgpTimestamp(s.lastNotificationTimeSent, nowMs)
    tipParts.push(`Last TX: ${txCode}${txTs ? ` (${txTs.fullUtc})` : ''}`)
  }

  const recent =
    isRecentNotification(s.lastNotificationTimeReceived, nowMs) ||
    isRecentNotification(s.lastNotificationTimeSent, nowMs)
  let latestCode: string | null = rxCode ?? txCode
  if (rxCode && txCode) {
    const rxMs = s.lastNotificationTimeReceived ? Date.parse(s.lastNotificationTimeReceived) : NaN
    const txMs = s.lastNotificationTimeSent ? Date.parse(s.lastNotificationTimeSent) : NaN
    if (Number.isFinite(txMs) && (!Number.isFinite(rxMs) || txMs > rxMs)) {
      latestCode = txCode
    }
  }
  const inlineCode = !s.established || recent ? latestCode : null

  return {
    badge: `notif ${rx}/${tx}`,
    tooltip: tipParts.join(' · '),
    inlineCode,
  }
}

function AfiCard({ title, afi }: { title: string; afi: BgpAfiCount | null }) {
  return (
    <div
      style={{
        flex: 1,
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: 6,
        padding: '8px 10px',
      }}
    >
      <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>{title}</div>
      {afi ? (
        <>
          <Row k="Received" v={formatExact(afi.received)} />
          <Row k="Installed" v={formatExact(afi.installed)} />
          <Row k="Sent" v={formatExact(afi.sent)} />
        </>
      ) : (
        <div style={{ color: '#94a3b8' }}>not configured</div>
      )}
    </div>
  )
}

/** Extract `router:interface` targets for a BGP stub's historical traffic query. */
export function bgpHistoryTargets(stub: BgpExternalStub): Array<{ key: string; capacityBps: number | null }> {
  if (stub.links && stub.links.length > 0) {
    return stub.links.map((l) => ({
      key: `${l.router}:${l.interface}`,
      capacityBps: l.capacityBps,
    }))
  }
  return stub.interfaces
    .filter((s) => s.includes(':'))
    .map((key) => ({ key, capacityBps: stub.live?.capacityBps ?? null }))
}

const histChipStyle = (active: boolean): React.CSSProperties => ({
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

function BgpTrafficHistorySection({
  stub,
  selectedLinkKey,
  onSelectLinkKey,
}: {
  stub: BgpExternalStub
  selectedLinkKey: string | null
  onSelectLinkKey: (key: string | null) => void
}) {
  const [range, setRange] = useState<HistoryRange>('24h')
  const [includeErrors, setIncludeErrors] = useState(false)
  const items = useMemo(() => bgpHistoryTargets(stub), [stub])
  const activeItems = useMemo(
    () => (selectedLinkKey ? items.filter((i) => i.key === selectedLinkKey) : items),
    [items, selectedLinkKey],
  )
  const targets = useMemo(() => activeItems.map((i) => i.key), [activeItems])
  const capacityBps = useMemo(() => {
    const caps = activeItems.map((i) => i.capacityBps).filter((c): c is number => !!c && c > 0)
    return caps.length > 0 ? caps.reduce((a, b) => a + b, 0) : null
  }, [activeItems])

  const history = useInterfaceHistory(
    { targets, range, includeErrors },
    targets.length > 0,
  )

  if (items.length === 0) return null

  return (
    <Section title="Traffic History">
      {items.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
          <button type="button" onClick={() => onSelectLinkKey(null)} style={histChipStyle(selectedLinkKey === null)}>
            {`All (${items.length})`}
          </button>
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onSelectLinkKey(item.key)}
              style={histChipStyle(selectedLinkKey === item.key)}
            >
              {item.key}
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
        capacityBps={capacityBps}
      />
    </Section>
  )
}

function LinkCard({
  link,
  active = false,
  onClick,
}: {
  link: BgpLinkInfo
  active?: boolean
  onClick?: () => void
}) {
  const cap = formatCapacityShort(link.capacityBps)
  const adminDown = isPortAdminDown(link.adminState)
  const oper = link.operState?.toUpperCase() ?? null
  const peak = Math.max(link.rxBps ?? 0, link.txBps ?? 0)
  const hasCapacityMeter = Boolean(
    link.capacityBps && link.capacityBps > 0 && (link.rxBps !== null || link.txBps !== null),
  )
  const pct =
    !link.stale && hasCapacityMeter && link.capacityBps
      ? Math.min(100, (peak / link.capacityBps) * 100)
      : null
  const barColor = link.stale ? '#94a3b8' : pct !== null && pct > 0 ? utilColor(pct) : '#cbd5e1'

  return (
    <div
      onClick={onClick}
      style={{
        background: active ? '#eff6ff' : '#f8fafc',
        border: `1px solid ${active ? '#93c5fd' : '#e2e8f0'}`,
        borderRadius: 6,
        padding: '8px 10px',
        marginBottom: 6,
        cursor: onClick ? 'pointer' : undefined,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span style={{ fontWeight: 700, color: '#0f172a' }}>
          {link.router}:{link.interface}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {cap && (
            <span
              style={{
                fontSize: 10,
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
                fontSize: 10,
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
                  fontSize: 10,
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
        </span>
      </div>
      {link.description && (
        <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 3, wordBreak: 'break-all' }}>
          {link.description}
        </div>
      )}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 6,
          fontSize: 11,
          color: '#0f172a',
          fontWeight: 600,
        }}
      >
        <span>
          ↓ {link.rxBps !== null ? formatBps(link.rxBps) : '—'} · ↑ {link.txBps !== null ? formatBps(link.txBps) : '—'}
        </span>
        <span style={{ color: link.stale ? '#94a3b8' : '#475569', fontWeight: 500 }}>
          {link.stale ? 'stale' : pct !== null ? `${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%` : '—'}
        </span>
      </div>
      {hasCapacityMeter && (
        <div
          style={{
            marginTop: 5,
            height: 4,
            borderRadius: 2,
            background: '#e2e8f0',
            overflow: 'hidden',
          }}
        >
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
      <PortHealthDetails health={link.health} operState={link.operState} adminState={link.adminState} />
    </div>
  )
}

/** Keep the "Down (N)" filter toggle visible when downOnly is active so users are never trapped in an empty table. */
export function shouldShowDownToggle(downCount: number, downOnly: boolean): boolean {
  return downCount > 0 || downOnly
}

function BgpDetailPanelInner({
  stub,
  historyAvailable = false,
  onClose,
  backLabel,
  sessionsOverride = null,
  sessionsSource = null,
  napalmLoading = false,
  napalmError = false,
  onRefreshNapalm,
  nowMs,
  topOffset = 0,
  mobile = false,
}: BgpDetailPanelProps) {
  const [filter, setFilter] = useState('')
  const [downOnly, setDownOnly] = useState(false)
  const [selectedLinkKey, setSelectedLinkKey] = useState<string | null>(null)

  useEffect(() => {
    setSelectedLinkKey(null)
    setDownOnly(false)
  }, [stub.id])

  const badge = categoryBadgeStyle(stub)
  const liveLine = bgpLiveSummary(stub.live)
  const activeSessions = sessionsOverride ?? stub.sessions
  const downCount = stub.sessionsTotal - stub.sessionsUp
  const hasVrfQuirk = useMemo(
    () => activeSessions.some((s) => s.established && s.received === null),
    [activeSessions],
  )

  const sessions = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return [...activeSessions]
      .filter((s) => {
        if (downOnly && s.established) return false
        if (!q) return true
        return (
          s.name.toLowerCase().includes(q) ||
          String(s.asn).includes(q) ||
          s.router.toLowerCase().includes(q) ||
          s.peerGroup.toLowerCase().includes(q)
        )
      })
      .sort(
        (a, b) =>
          Number(a.established) - Number(b.established) ||
          a.asn - b.asn ||
          a.afi.localeCompare(b.afi) ||
          a.router.localeCompare(b.router),
      )
  }, [activeSessions, filter, downOnly])

  return (
    <aside aria-label="BGP external details" style={detailPanelStyleFor({ topOffset, mobile })}>
      {!mobile && backLabel && (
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
        </div>
      )}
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
                background: badge.bg,
                color: badge.color,
                border: `1px solid ${badge.border}`,
              }}
            >
              {badge.label}
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                padding: '2px 6px',
                borderRadius: 4,
                background: '#f1f5f9',
                color: '#334155',
              }}
            >
              {stub.site}
            </span>
            {stub.stale && (
              <span style={{ fontSize: 10, color: '#b45309', fontWeight: 600 }}>STALE</span>
            )}
          </div>
          <div style={{ fontSize: 15, fontWeight: 700, color: '#0f172a' }}>{stub.label}</div>
        </div>
        {!mobile && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close BGP details"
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

      {/* Active DDoS Scrubbing Banner */}
      {stub.scrubActive && (
        <div
          style={{
            marginBottom: 14,
            padding: '10px 12px',
            borderRadius: 6,
            background: '#fff7ed',
            border: '1px solid #ea580c',
            color: '#9a3412',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 3 }}>⚠ DDoS Scrubbing Active</div>
          <div style={{ fontSize: 11 }}>
            Traffic or BGP announcements detected on this mitigation link.
            {stub.live && (stub.live.rxBps !== null || stub.live.txBps !== null) && (
              <div style={{ marginTop: 4, fontWeight: 600 }}>
                Peak rate: {formatBps(Math.max(stub.live.rxBps ?? 0, stub.live.txBps ?? 0))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Link & Router overview */}
      <Section title={stub.links && stub.links.length > 0 ? `Physical Links (${stub.links.length})` : 'Link & Edge'}>
        {stub.links && stub.links.length > 0 ? (
          <>
            {stub.links.map((lnk) => {
              const key = `${lnk.router}:${lnk.interface}`
              const selectable = historyAvailable && stub.links!.length > 1
              return (
                <LinkCard
                  key={key}
                  link={lnk}
                  active={selectable && selectedLinkKey === key}
                  onClick={selectable ? () => setSelectedLinkKey((cur) => (cur === key ? null : key)) : undefined}
                />
              )
            })}
          </>
        ) : (
          <>
            <Row k="Routers" v={stub.routers.join(', ')} />
            <Row
              k="Interfaces"
              v={stub.interfaces.length > 0 ? stub.interfaces.join(', ') : 'not matched'}
            />
            <Row k="Live traffic" v={liveLine ?? 'no interface rate'} />
          </>
        )}
        <Row
          k="Sessions"
          v={
            <span style={{ color: downCount > 0 ? '#b45309' : '#15803d', fontWeight: 600 }}>
              {stub.sessionsUp}/{stub.sessionsTotal} established
            </span>
          }
        />
        {stub.asns.length > 0 && stub.asns.length <= 6 && (
          <Row k="Peer ASN(s)" v={stub.asns.map((a) => `AS${a}`).join(', ')} />
        )}
      </Section>

      {/* Historical traffic chart (shown only when Prometheus history is configured) */}
      {historyAvailable && (
        <BgpTrafficHistorySection
          stub={stub}
          selectedLinkKey={selectedLinkKey}
          onSelectLinkKey={setSelectedLinkKey}
        />
      )}

      {/* Prefixes */}
      <Section title="Prefixes (Inbound / Outbound)">
        <div style={{ display: 'flex', gap: 8 }}>
          <AfiCard title="IPv4" afi={stub.ipv4} />
          <AfiCard title="IPv6" afi={stub.ipv6} />
        </div>
      </Section>

      {/* Grouped sub-exchanges (e.g. DE-CIX-FRA/MUN) */}
      {stub.exchanges.length > 1 && (
        <Section title={`Exchanges (${stub.exchanges.length})`}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #cbd5e1', color: '#64748b', textAlign: 'left' }}>
                <th style={{ padding: '4px 4px 4px 0' }}>Exchange</th>
                <th style={{ padding: '4px' }}>Up</th>
                <th style={{ padding: '4px', textAlign: 'right' }}>IPv4 ↓/↑</th>
                <th style={{ padding: '4px 0 4px 4px', textAlign: 'right' }}>IPv6 ↓/↑</th>
              </tr>
            </thead>
            <tbody>
              {stub.exchanges.map((ex) => (
                <tr key={`${ex.router}:${ex.name}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '4px 4px 4px 0', fontWeight: 600, color: '#0f172a' }}>{ex.name}</td>
                  <td
                    style={{
                      padding: '4px',
                      color: ex.sessionsUp < ex.sessionsTotal ? '#b45309' : '#15803d',
                    }}
                  >
                    {ex.sessionsUp}/{ex.sessionsTotal}
                  </td>
                  <td style={{ padding: '4px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {ex.ipv4
                      ? `↓${formatPrefixCount(ex.ipv4.received)} ↑${formatPrefixCount(ex.ipv4.sent)}`
                      : '—'}
                  </td>
                  <td style={{ padding: '4px 0 4px 4px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {ex.ipv6
                      ? `↓${formatPrefixCount(ex.ipv6.received)} ↑${formatPrefixCount(ex.ipv6.sent)}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {/* Sessions table */}
      <Section
        title={`BGP Sessions (${sessions.length}/${activeSessions.length})`}
        right={
          napalmLoading ? (
            <span style={{ fontSize: 10, color: '#0f766e', fontWeight: 500 }}>
              loading In via NAPALM…
            </span>
          ) : sessionsSource === 'napalm' ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10, color: '#64748b' }}>
              <span>In via NAPALM</span>
              {onRefreshNapalm && (
                <button
                  type="button"
                  onClick={onRefreshNapalm}
                  title="Refresh per-peer inbound counts via NAPALM"
                  aria-label="Refresh per-peer inbound counts"
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: 4,
                    padding: '1px 5px',
                    cursor: 'pointer',
                    color: '#334155',
                    fontFamily: 'inherit',
                    fontSize: 10,
                  }}
                >
                  ↻
                </button>
              )}
            </span>
          ) : napalmError && hasVrfQuirk ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10, color: '#b45309' }}>
              <span>NAPALM unavailable</span>
              {onRefreshNapalm && (
                <button
                  type="button"
                  onClick={onRefreshNapalm}
                  style={{
                    background: '#fffbeb',
                    border: '1px solid #f59e0b',
                    borderRadius: 4,
                    padding: '1px 5px',
                    cursor: 'pointer',
                    color: '#92400e',
                    fontFamily: 'inherit',
                    fontSize: 10,
                  }}
                >
                  Retry
                </button>
              )}
            </span>
          ) : undefined
        }
      >
        {activeSessions.length > 3 && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <input
              type="text"
              className="net3d-mobile-input"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="filter peer, ASN, router…"
              aria-label="Filter BGP sessions"
              style={{
                flex: 1,
                padding: '4px 8px',
                border: '1px solid #cbd5e1',
                borderRadius: 4,
                fontFamily: 'inherit',
                fontSize: 11,
                color: '#0f172a',
              }}
            />
            {shouldShowDownToggle(downCount, downOnly) && (
              <button
                type="button"
                onClick={() => setDownOnly((v) => !v)}
                style={{
                  padding: '4px 8px',
                  borderRadius: 4,
                  border: `1px solid ${downOnly ? '#dc2626' : '#cbd5e1'}`,
                  background: downOnly ? '#fef2f2' : '#ffffff',
                  color: downOnly ? '#b91c1c' : '#475569',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  fontSize: 11,
                }}
              >
                Down ({downCount})
              </button>
            )}
          </div>
        )}

        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #cbd5e1', color: '#64748b', textAlign: 'left' }}>
              <th style={{ padding: '4px 4px 4px 0' }}>Peer</th>
              <th style={{ padding: '4px' }}>AFI</th>
              <th style={{ padding: '4px' }}>State</th>
              <th style={{ padding: '4px', textAlign: 'right' }}>In</th>
              <th style={{ padding: '4px 0 4px 4px', textAlign: 'right' }}>Out</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((s, idx) => {
              const effectiveNowMs = nowMs ?? Date.now()
              const ts = formatBgpTimestamp(s.lastEstablished, effectiveNowMs)
              const notif = bgpSessionNotifications(s, effectiveNowMs)
              const qIn = s.queueInput ?? 0
              const qOut = s.queueOutput ?? 0
              const hasQueue =
                (s.queueInput != null && Number.isFinite(s.queueInput) && s.queueInput > 0) ||
                (s.queueOutput != null && Number.isFinite(s.queueOutput) && s.queueOutput > 0)
              return (
                <tr
                  key={`${s.router}:${s.peerGroup}:${s.asn}:${s.afi}:${idx}`}
                  style={{
                    borderBottom: '1px solid #f1f5f9',
                    background: s.established ? undefined : '#fef2f2',
                  }}
                >
                  <td style={{ padding: '4px 4px 4px 0' }}>
                    <div style={{ fontWeight: 600, color: '#0f172a' }}>{s.name}</div>
                    <div style={{ fontSize: 10, color: '#64748b' }}>
                      AS{s.asn} · {s.router}
                    </div>
                  </td>
                  <td style={{ padding: '4px', color: '#475569' }}>{s.afi === 'ipv4' ? 'v4' : 'v6'}</td>
                  <td style={{ padding: '4px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <span style={{ color: s.established ? '#15803d' : '#b91c1c', fontWeight: 600 }}>
                        {s.established ? 'Up' : s.state}
                      </span>
                      {s.negotiatedHoldTime != null && Number.isFinite(s.negotiatedHoldTime) && s.negotiatedHoldTime > 0 && (
                        <span style={{ fontSize: 9.5, color: '#64748b', whiteSpace: 'nowrap' }}>
                          {`hold ${Math.round(s.negotiatedHoldTime)}s`}
                        </span>
                      )}
                      {hasQueue && (
                        <span
                          title={`BGP message queues — in: ${qIn}, out: ${qOut}`}
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: '0 4px',
                            borderRadius: 3,
                            background: '#fef3c7',
                            color: '#92400e',
                            border: '1px solid #fde68a',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {`Q ${qIn}/${qOut}`}
                        </span>
                      )}
                    </div>
                    {s.flaps !== null && s.flaps > 0 && (
                      <div style={{ fontSize: 10, color: '#b45309' }}>{s.flaps} flaps</div>
                    )}
                    {notif && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginTop: 1 }}>
                        <span
                          title={notif.tooltip}
                          style={{
                            fontSize: 9.5,
                            fontWeight: 600,
                            padding: '0 4px',
                            borderRadius: 3,
                            background: s.established ? '#f1f5f9' : '#fee2e2',
                            color: s.established ? '#475569' : '#b91c1c',
                            border: `1px solid ${s.established ? '#cbd5e1' : '#fecaca'}`,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {notif.badge}
                        </span>
                        {notif.inlineCode && (
                          <span style={{ fontSize: 9.5, color: s.established ? '#b45309' : '#b91c1c', fontWeight: 500 }}>
                            {notif.inlineCode}
                          </span>
                        )}
                      </div>
                    )}
                    {ts && (
                      <div
                        title={`Last established: ${ts.fullUtc}`}
                        style={{
                          fontSize: 9.5,
                          color: s.established ? '#64748b' : '#94a3b8',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {s.established ? `${ts.dateTime} · ${ts.relative}` : `last up ${ts.dateTime}`}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '4px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {formatPrefixCount(s.received)}
                  </td>
                  <td style={{ padding: '4px 0 4px 4px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {formatPrefixCount(s.sent)}
                  </td>
                </tr>
              )
            })}
            {sessions.length === 0 && (
              <tr>
                <td colSpan={5} style={{ padding: '8px 0', color: '#94a3b8', textAlign: 'center' }}>
                  no matching sessions
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {hasVrfQuirk && !napalmLoading && (
          <div style={{ marginTop: 8, fontSize: 10, color: '#64748b', lineHeight: 1.4 }}>
            Per-peer inbound prefixes show — when Junos VRF gNMI omits per-neighbor counters; inbound
            totals above come from the live peer-group counter.
          </div>
        )}
      </Section>
    </aside>
  )
}

export const BgpDetailPanel = memo(BgpDetailPanelInner)
