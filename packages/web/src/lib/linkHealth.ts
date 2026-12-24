import { lineDownInfo, maxSeverity, type CircuitLive, type LinkHealthSeverity } from '@net3d/shared'
import type { ArcLine } from '../map/arcLines'
import { dirLive } from './liveTelemetry'

/** Rolled-up health of one map link across topology (IGP, IS-IS, LLDP) and its circuits' live port health. */
export function lineHealth(
  line: ArcLine,
  live: Map<string, CircuitLive> | undefined,
): { severity: LinkHealthSeverity; alerts: string[]; down: boolean } {
  const downInfo = lineDownInfo(line, live)
  let severity: LinkHealthSeverity = 'ok'
  const alerts: string[] = []
  if (!downInfo.allAdminDown) {
    if (line.isisOneWay) {
      severity = maxSeverity(severity, 'crit')
      alerts.push('One-way IS-IS adjacency in live LSDB')
    } else if (line.igpDown) {
      severity = maxSeverity(severity, 'crit')
      alerts.push('IGP adjacency DOWN')
    } else if (line.igpStale) {
      severity = maxSeverity(severity, 'warn')
      alerts.push('Stale IGP telemetry')
    }
  }
  if (line.isisAsymmetric && line.metric) {
    severity = maxSeverity(severity, 'warn')
    alerts.push(`Asymmetric IS-IS metric (${line.siteA}→${line.siteZ}: ${line.metric.a} vs ${line.siteZ}→${line.siteA}: ${line.metric.z})`)
  }
  if (line.lldpUnconfirmed) {
    severity = maxSeverity(severity, 'warn')
    alerts.push('LLDP unconfirmed between monitored endpoints')
  }
  for (const cid of line.cids) {
    const h = live?.get(cid)?.health
    if (!h) continue
    severity = maxSeverity(severity, h.severity)
    for (const a of h.alerts) {
      if (!alerts.includes(a)) alerts.push(a)
    }
  }
  return { severity, alerts, down: downInfo.down }
}

export function severityBadge(sev: LinkHealthSeverity): { label: string; bg: string; color: string; border: string } {
  if (sev === 'crit') return { label: 'ALERT', bg: '#fef2f2', color: '#b91c1c', border: '#dc2626' }
  if (sev === 'warn') return { label: 'WARN', bg: '#fffbeb', color: '#92400e', border: '#d97706' }
  return { label: 'HEALTHY', bg: '#f0fdf4', color: '#15803d', border: '#16a34a' }
}

export interface LinkSelectionSummary {
  count: number
  down: number
  worst: LinkHealthSeverity
  /** Sum of NetBox commit rates (kbps × 1000); null when no circuit has one. */
  capacityBps: number | null
  /** Highest directional utilisation across all lines; null without live data. */
  peakPct: number | null
}

/** Roll-up of several selected links for the comparison panel's summary. */
export function summarizeLinks(lines: readonly ArcLine[], live: Map<string, CircuitLive> | undefined): LinkSelectionSummary {
  let down = 0
  let worst: LinkHealthSeverity = 'ok'
  let commitKbps: number | null = null
  let peakPct: number | null = null
  for (const line of lines) {
    const h = lineHealth(line, live)
    if (h.down) down++
    worst = maxSeverity(worst, h.severity)
    for (const c of line.circuits) {
      if (c.commitRate != null) commitKbps = (commitKbps ?? 0) + c.commitRate
    }
    if (live?.size) {
      for (const site of [line.siteA, line.siteZ]) {
        const pct = dirLive(line.cids, live, site)?.pct
        if (pct != null) peakPct = Math.max(peakPct ?? 0, pct)
      }
    }
  }
  return { count: lines.length, down, worst, capacityBps: commitKbps != null && commitKbps > 0 ? commitKbps * 1000 : null, peakPct }
}
