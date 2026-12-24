import {
  computeOpticGauge,
  fmtDbm,
  formatBfdTimers,
  formatBgpTimestamp,
  formatOpticPower,
  formatPacketBytes,
  formatPpsCompact,
  formatPrefixCount,
  isBfdRecentlyFlapped,
  isPortAdminDown,
  portHealthAlerts,
  type LacpSummary,
  type LinkHealthSeverity,
  type LinkOpticSummary,
  type OpticPowerAlarm,
  type OpticThresholds,
  type PortHealthSnapshot,
} from '@net3d/shared'
import { OpticPowerGauge } from './OpticPowerGauge'

const OPTIC_ALARM_BADGE: Record<OpticPowerAlarm, { label: string; bg: string; color: string }> = {
  'rx-low-alarm': { label: 'RX LOW ALM', bg: '#fee2e2', color: '#b91c1c' },
  'rx-high-alarm': { label: 'RX HIGH ALM', bg: '#fee2e2', color: '#b91c1c' },
  'tx-low-alarm': { label: 'TX LOW ALM', bg: '#fee2e2', color: '#b91c1c' },
  'tx-high-alarm': { label: 'TX HIGH ALM', bg: '#fee2e2', color: '#b91c1c' },
  'rx-low-warn': { label: 'RX LOW WARN', bg: '#fef3c7', color: '#92400e' },
  'rx-high-warn': { label: 'RX HIGH WARN', bg: '#fef3c7', color: '#92400e' },
  'tx-low-warn': { label: 'TX LOW WARN', bg: '#fef3c7', color: '#92400e' },
  'tx-high-warn': { label: 'TX HIGH WARN', bg: '#fef3c7', color: '#92400e' },
}

export function opticBadge(op: LinkOpticSummary): { label: string; bg: string; color: string } | null {
  if (op.rxLos) return { label: 'RX LOS', bg: '#fee2e2', color: '#b91c1c' }
  if (op.txFault) return { label: 'TX FAULT', bg: '#fee2e2', color: '#b91c1c' }
  if (op.rxCdrLol) return { label: 'CDR LOL', bg: '#fee2e2', color: '#b91c1c' }
  if (op.faultCondition) return { label: 'FAULT', bg: '#fee2e2', color: '#b91c1c' }
  const firstAlarm = op.alarms?.find((a) => a.endsWith('-alarm')) ?? op.alarms?.[0]
  if (firstAlarm) return OPTIC_ALARM_BADGE[firstAlarm]
  if (op.alarms === undefined) {
    if (op.severity === 'crit') return { label: 'OPTIC ALM', bg: '#fee2e2', color: '#b91c1c' }
    if (op.severity === 'warn') return { label: 'OPTIC WARN', bg: '#fef3c7', color: '#92400e' }
  }
  return null
}

export function formatOpticDomEnvParts(op: LinkOpticSummary): string[] {
  const parts: string[] = []
  if (op.temperatureC != null && Number.isFinite(op.temperatureC)) {
    parts.push(`${op.temperatureC.toFixed(1)}°C`)
  }
  if (op.supplyVoltageV != null && Number.isFinite(op.supplyVoltageV)) {
    parts.push(`${op.supplyVoltageV.toFixed(2)}V`)
  }
  return parts
}

function formatOpticFecSummary(
  op: LinkOpticSummary,
  opts: { includeStatus: boolean; includeZeroCounters: boolean },
): string | null {
  const head: string[] = []
  if (op.fecMode) head.push(op.fecMode)
  if (op.fecStatus && (opts.includeStatus || !op.fecMode || op.fecStatus !== 'FEC_STATUS_LOCKED')) {
    head.push(op.fecStatus)
  }
  const counts: string[] = []
  if (
    op.fecCorrectedBits != null &&
    Number.isFinite(op.fecCorrectedBits) &&
    (opts.includeZeroCounters ? op.fecCorrectedBits >= 0 : !op.fecMode && op.fecCorrectedBits > 0)
  ) {
    counts.push(`corr ${formatPrefixCount(op.fecCorrectedBits)}`)
  }
  if (
    op.fecUncorrectableBlocks != null &&
    Number.isFinite(op.fecUncorrectableBlocks) &&
    (opts.includeZeroCounters ? op.fecUncorrectableBlocks >= 0 : op.fecUncorrectableBlocks > 0)
  ) {
    counts.push(`uncorr ${formatPrefixCount(op.fecUncorrectableBlocks)}`)
  }
  if (head.length === 0 && counts.length === 0) return null
  if (head.length > 0 && counts.length > 0) return `${head.join(' · ')} (${counts.join(', ')})`
  if (head.length > 0) return head.join(' · ')
  return `FEC ${counts.join(', ')}`
}

function formatOpticDomFecLine(op: LinkOpticSummary): string | null {
  const parts = formatOpticDomEnvParts(op)
  const fec = formatOpticFecSummary(op, { includeStatus: false, includeZeroCounters: false })
  if (fec) parts.push(fec)
  return parts.length > 0 ? parts.join(' · ') : null
}

export function formatOpticTooltip(op: LinkOpticSummary): string | undefined {
  const sections: string[] = []
  if (op.vendorPart && op.vendorPart !== op.pmd) {
    sections.push(`Part ${op.vendorPart}`)
  }
  sections.push(...formatOpticDomEnvParts(op))
  const fec = formatOpticFecSummary(op, { includeStatus: true, includeZeroCounters: true })
  if (fec) sections.push(fec)
  const thr = formatOpticThresholdTooltip(op.thresholds)
  if (thr) sections.push(thr)
  return sections.length > 0 ? sections.join(' · ') : undefined
}

function formatOpticThresholdTooltip(t: OpticThresholds | null | undefined): string | undefined {
  if (!t) return undefined
  const parts: string[] = []
  const pushAxis = (label: string, loAlm: number | null, loWarn: number | null, hiWarn: number | null, hiAlm: number | null) => {
    const segs: string[] = []
    if (loAlm !== null) segs.push(`low alm ${fmtDbm(loAlm)}`)
    if (loWarn !== null) segs.push(`low warn ${fmtDbm(loWarn)}`)
    if (hiWarn !== null) segs.push(`high warn ${fmtDbm(hiWarn)}`)
    if (hiAlm !== null) segs.push(`high alm ${fmtDbm(hiAlm)}`)
    if (segs.length > 0) parts.push(`${label} ${segs.join(', ')} dBm`)
  }
  pushAxis('RX', t.rxLowAlarmDbm, t.rxLowWarnDbm, t.rxHighWarnDbm, t.rxHighAlarmDbm)
  pushAxis('TX', t.txLowAlarmDbm, t.txLowWarnDbm, t.txHighWarnDbm, t.txHighAlarmDbm)
  return parts.length > 0 ? `Device DOM thresholds — ${parts.join(' · ')}` : undefined
}

function formatOpticThresholdLines(t: OpticThresholds | null | undefined): string[] {
  if (!t) return []
  const lines: string[] = []
  const fmtPair = (warn: number | null, alm: number | null): { text: string; paired: boolean } | null => {
    if (warn !== null && alm !== null) return { text: `${fmtDbm(warn)}/${fmtDbm(alm)}`, paired: true }
    if (warn !== null) return { text: `warn ${fmtDbm(warn)}`, paired: false }
    if (alm !== null) return { text: `alm ${fmtDbm(alm)}`, paired: false }
    return null
  }
  const pushAxis = (label: string, loWarn: number | null, loAlm: number | null, hiWarn: number | null, hiAlm: number | null) => {
    const low = fmtPair(loWarn, loAlm)
    const high = fmtPair(hiWarn, hiAlm)
    const segs: string[] = []
    if (low) segs.push(`low ${low.text}`)
    if (high) segs.push(`high ${high.text}`)
    if (segs.length === 0) return
    const tag = low?.paired || high?.paired ? `${label} thr (w/a)` : `${label} thr`
    lines.push(`${tag}: ${segs.join(' · ')} dBm`)
  }
  pushAxis('RX', t.rxLowWarnDbm, t.rxLowAlarmDbm, t.rxHighWarnDbm, t.rxHighAlarmDbm)
  pushAxis('TX', t.txLowWarnDbm, t.txLowAlarmDbm, t.txHighWarnDbm, t.txHighAlarmDbm)
  return lines
}

function opticAxisSeverity(op: LinkOpticSummary, axis: 'rx' | 'tx'): LinkHealthSeverity {
  if (axis === 'rx' && op.rxLos) return 'crit'
  if (axis === 'tx' && op.txFault) return 'crit'
  const prefix = `${axis}-`
  const axisAlarms = (op.alarms ?? []).filter((a) => a.startsWith(prefix))
  if (axisAlarms.some((a) => a.endsWith('-alarm'))) return 'crit'
  if (axisAlarms.length > 0) return 'warn'
  return 'ok'
}

function formatCastBreakdown(health: PortHealthSnapshot): string | null {
  const fmtCast = (label: string, rx: number | null | undefined, tx: number | null | undefined): string | null => {
    const hasRx = typeof rx === 'number' && Number.isFinite(rx) && rx > 0
    const hasTx = typeof tx === 'number' && Number.isFinite(tx) && tx > 0
    if (!hasRx && !hasTx) return null
    if (hasRx && hasTx) return `${label} ↓${formatPpsCompact(rx)}/↑${formatPpsCompact(tx)}`
    if (hasRx) return `${label} ↓${formatPpsCompact(rx)}`
    return `${label} ↑${formatPpsCompact(tx)}`
  }
  const parts = [
    fmtCast('UC', health.rxUnicastPps, health.txUnicastPps),
    fmtCast('MC', health.rxMulticastPps, health.txMulticastPps),
    fmtCast('BC', health.rxBroadcastPps, health.txBroadcastPps),
  ].filter((p): p is string => p !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}

function formatLacpText(lacp: LacpSummary): string {
  const parts: string[] = [`LACP${lacp.bundle ? ` ${lacp.bundle}` : ''}`]
  if (lacp.activity) parts.push(lacp.activity)
  const errCount =
    lacp.lacpErrors ??
    (lacp.lacpRxErrors != null || lacp.lacpTxErrors != null
      ? (lacp.lacpRxErrors ?? 0) + (lacp.lacpTxErrors ?? 0)
      : null)
  if (errCount != null && Number.isFinite(errCount) && errCount > 0) {
    parts.push(`LACP err ${formatPrefixCount(errCount)}`)
  }
  const hasActorSync = lacp.actorSyncTransitions != null && Number.isFinite(lacp.actorSyncTransitions)
  const hasPartnerSync = lacp.partnerSyncTransitions != null && Number.isFinite(lacp.partnerSyncTransitions)
  const actorSync = hasActorSync ? lacp.actorSyncTransitions! : 0
  const partnerSync = hasPartnerSync ? lacp.partnerSyncTransitions! : 0
  if (actorSync > 0 || partnerSync > 0) {
    const syncText =
      hasActorSync && hasPartnerSync
        ? `${formatPrefixCount(actorSync)}/${formatPrefixCount(partnerSync)}`
        : formatPrefixCount(actorSync > 0 ? actorSync : partnerSync)
    parts.push(`sync transitions ${syncText}`)
  }
  return parts.join(' · ')
}

/**
 * Compact pure-gNMI L1/DOM health block rendered inside both external BGP link
 * cards and internal circuit/backbone port cards.
 */
export function PortHealthDetails({
  health,
  operState,
  adminState,
}: {
  health: PortHealthSnapshot | null | undefined
  operState?: string | null
  adminState?: string | null
}) {
  if (!health) return null
  const adminDown = isPortAdminDown(adminState)
  const { severity, reasons } = portHealthAlerts(health, operState, adminState)
  const hasPps = health.rxPps !== null || health.txPps !== null
  const castLine = formatCastBreakdown(health)
  const rxSz = formatPacketBytes(health.avgRxPktBytes)
  const txSz = formatPacketBytes(health.avgTxPktBytes)

  const op = health.optic
  const opBadge = op && !adminDown ? opticBadge(op) : null
  const opDomFecLine = op ? formatOpticDomFecLine(op) : null
  const opThr = op?.thresholds ?? null
  const hasRxGauge =
    op != null &&
    op.rxMinDbm !== null &&
    opThr != null &&
    computeOpticGauge({
      minDbm: op.rxMinDbm,
      maxDbm: op.rxMaxDbm ?? op.rxMinDbm,
      lowAlarmDbm: opThr.rxLowAlarmDbm,
      lowWarnDbm: opThr.rxLowWarnDbm,
      highWarnDbm: opThr.rxHighWarnDbm,
      highAlarmDbm: opThr.rxHighAlarmDbm,
    }) !== null
  const hasTxGauge =
    op != null &&
    op.txMinDbm !== null &&
    opThr != null &&
    computeOpticGauge({
      minDbm: op.txMinDbm,
      maxDbm: op.txMaxDbm ?? op.txMinDbm,
      lowAlarmDbm: opThr.txLowAlarmDbm,
      lowWarnDbm: opThr.txLowWarnDbm,
      highWarnDbm: opThr.txHighWarnDbm,
      highAlarmDbm: opThr.txHighAlarmDbm,
    }) !== null
  const opThresholdLines =
    op && !hasRxGauge && !hasTxGauge ? formatOpticThresholdLines(op.thresholds) : []

  const metaParts: string[] = []
  if (health.mtu !== null && health.mtu > 0) metaParts.push(`MTU ${health.mtu}`)
  if (health.carrierTransitions !== null) {
    metaParts.push(`${health.carrierTransitions} ${health.carrierTransitions === 1 ? 'flap' : 'flaps'}`)
  }
  if (health.rxErrors !== null || health.txErrors !== null) {
    metaParts.push(`Err ${formatPrefixCount(health.rxErrors ?? 0)}/${formatPrefixCount(health.txErrors ?? 0)}`)
  }
  if (health.rxDiscards !== null || health.txDiscards !== null) {
    metaParts.push(`Drop ${formatPrefixCount(health.rxDiscards ?? 0)}/${formatPrefixCount(health.txDiscards ?? 0)}`)
  }
  if (health.rxFcsErrors != null && Number.isFinite(health.rxFcsErrors) && health.rxFcsErrors > 0) {
    metaParts.push(`FCS ${formatPrefixCount(health.rxFcsErrors)}`)
  }
  const hasPause =
    (health.rxPausePps != null && Number.isFinite(health.rxPausePps) && health.rxPausePps > 0) ||
    (health.txPausePps != null && Number.isFinite(health.txPausePps) && health.txPausePps > 0)
  if (hasPause) {
    metaParts.push(`Pause ↓${formatPpsCompact(health.rxPausePps ?? 0)}/↑${formatPpsCompact(health.txPausePps ?? 0)}`)
  }
  const bfdTimers = formatBfdTimers(health.bfd)

  return (
    <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5 }}>
      {hasPps && (
        <div style={{ color: '#475569' }}>
          ↓ {formatPpsCompact(health.rxPps)}
          {rxSz ? ` (${rxSz})` : ''} · ↑ {formatPpsCompact(health.txPps)}
          {txSz ? ` (${txSz})` : ''}
        </div>
      )}
      {castLine && (
        <div style={{ color: '#64748b', fontSize: 9.5 }}>
          {castLine}
        </div>
      )}

      {op && (
        <div
          title={formatOpticTooltip(op)}
          style={{ display: 'flex', flexDirection: 'column', gap: 1 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ color: '#334155', display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {op.pmd && (
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    padding: '1px 5px',
                    borderRadius: 4,
                    background: '#eef2ff',
                    color: '#3730a3',
                    border: '1px solid #c7d2fe',
                  }}
                >
                  {op.pmd}
                </span>
              )}
              {op.domSupported === false ? (
                <span style={{ color: '#64748b' }}>DOM unsupported</span>
              ) : (
                <span>
                  RX {formatOpticPower(op.rxMinDbm, op.rxMaxDbm)}
                  {op.txMinDbm !== null && ` · TX ${formatOpticPower(op.txMinDbm, op.txMaxDbm)}`}
                </span>
              )}
            </span>
            {opBadge && (
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: opBadge.bg,
                  color: opBadge.color,
                }}
              >
                {opBadge.label}
              </span>
            )}
          </div>
          {opDomFecLine && (
            <div style={{ color: '#64748b', fontSize: 9.5 }}>
              {opDomFecLine}
            </div>
          )}
          {(hasRxGauge || hasTxGauge) && opThr && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
              {hasRxGauge && op.rxMinDbm !== null && (
                <OpticPowerGauge
                  label="RX"
                  inlineTag="RX"
                  minDbm={op.rxMinDbm}
                  maxDbm={op.rxMaxDbm ?? op.rxMinDbm}
                  severity={adminDown ? 'ok' : opticAxisSeverity(op, 'rx')}
                  lowAlarmDbm={opThr.rxLowAlarmDbm}
                  lowWarnDbm={opThr.rxLowWarnDbm}
                  highWarnDbm={opThr.rxHighWarnDbm}
                  highAlarmDbm={opThr.rxHighAlarmDbm}
                />
              )}
              {hasTxGauge && op.txMinDbm !== null && (
                <OpticPowerGauge
                  label="TX"
                  inlineTag="TX"
                  minDbm={op.txMinDbm}
                  maxDbm={op.txMaxDbm ?? op.txMinDbm}
                  severity={adminDown ? 'ok' : opticAxisSeverity(op, 'tx')}
                  lowAlarmDbm={opThr.txLowAlarmDbm}
                  lowWarnDbm={opThr.txLowWarnDbm}
                  highWarnDbm={opThr.txHighWarnDbm}
                  highAlarmDbm={opThr.txHighAlarmDbm}
                />
              )}
            </div>
          )}
          {opThresholdLines.map((line) => (
            <div key={line} style={{ color: '#64748b', fontSize: 9.5 }}>
              {line}
            </div>
          ))}
        </div>
      )}

      {health.lag && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ color: '#334155' }}>
            <strong style={{ color: '#0f172a' }}>{health.lag.type ?? 'LAG'}</strong>
            {` · ${health.lag.activeMembers}/${health.lag.members.length} active`}
            {health.lag.minLinks ? ` (min ${health.lag.minLinks})` : ''}
          </span>
          {health.lag.degraded && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: health.lag.activeMembers === 0 ? '#fee2e2' : '#fef3c7',
                color: health.lag.activeMembers === 0 ? '#b91c1c' : '#92400e',
              }}
            >
              LAG DEGRADED
            </span>
          )}
        </div>
      )}

      {health.lacp && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ color: '#475569' }}>
            {formatLacpText(health.lacp)}
          </span>
          {health.lacp.syncState && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background: health.lacp.syncState === 'IN_SYNC' ? '#dcfce7' : '#fef3c7',
                color: health.lacp.syncState === 'IN_SYNC' ? '#166534' : '#92400e',
              }}
            >
              {health.lacp.syncState}
            </span>
          )}
        </div>
      )}

      {health.bfd && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ color: '#334155' }}>
            <strong style={{ color: '#0f172a' }}>BFD</strong>
            {health.bfd.protocols.length > 0 ? ` (${health.bfd.protocols.join(', ')})` : ''}
            {bfdTimers ? ` · ${bfdTimers}` : ''}
            {health.bfd.localDiag && health.bfd.localDiag !== 'NO_DIAGNOSTIC' ? ` · ${health.bfd.localDiag}` : ''}
            {health.bfd.failureTransitions !== null && health.bfd.failureTransitions > 0
              ? ` · ${health.bfd.failureTransitions} ${health.bfd.failureTransitions === 1 ? 'flap' : 'flaps'}`
              : ''}
            {health.bfd.lastFailureTime
              ? (() => {
                  const ts = formatBgpTimestamp(health.bfd.lastFailureTime)
                  return ts ? ` (${ts.relative})` : ''
                })()
              : ''}
          </span>
          {health.bfd.state && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '1px 5px',
                borderRadius: 4,
                background:
                  health.bfd.state.toUpperCase() === 'DOWN'
                    ? '#fee2e2'
                    : isBfdRecentlyFlapped(health.bfd)
                      ? '#fef3c7'
                      : health.bfd.state.toUpperCase() === 'UP'
                        ? '#dcfce7'
                        : '#fef3c7',
                color:
                  health.bfd.state.toUpperCase() === 'DOWN'
                    ? '#b91c1c'
                    : isBfdRecentlyFlapped(health.bfd)
                      ? '#92400e'
                      : health.bfd.state.toUpperCase() === 'UP'
                        ? '#166534'
                        : '#92400e',
              }}
            >
              {health.bfd.state.toUpperCase() === 'UP' && isBfdRecentlyFlapped(health.bfd)
                ? 'FLAPPED'
                : health.bfd.state}
            </span>
          )}
        </div>
      )}

      {metaParts.length > 0 && (
        <div style={{ color: '#64748b', fontSize: 10 }}>{metaParts.join(' · ')}</div>
      )}

      {reasons.length > 0 && (
        <div
          style={{
            marginTop: 2,
            padding: '3px 6px',
            borderRadius: 4,
            fontSize: 10,
            fontWeight: 600,
            background: severity === 'crit' ? '#fef2f2' : '#fffbeb',
            color: severity === 'crit' ? '#b91c1c' : '#92400e',
            border: `1px solid ${severity === 'crit' ? '#fecaca' : '#fde68a'}`,
          }}
        >
          ⚠ {reasons.join(' · ')}
        </div>
      )}
    </div>
  )
}
