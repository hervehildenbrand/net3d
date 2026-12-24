import { formatBps, type CircuitLive } from '@net3d/shared'
import { theme } from '../theme'
import { specsColor } from './specsHeatmap'

/**
 * Log10-based utilisation transform: maps [0.01, 100] to [0, 1] with 1% at midpoint.
 * 0 → 0 (before log), clipped to [0, 1].
 */
export const utilT = (pct: number): number => {
  if (pct <= 0) return 0
  return Math.max(0, Math.min(1, (Math.log10(pct) + 2) / 4))
}

/** Utilisation heatmap color via log scale; anchors: 0.01% → low, 1% → mid, 100% → high. */
export const utilColor = (pct: number): string => specsColor(utilT(pct), 0, 1)

/**
 * Format a percentage for display: no trailing zeros, precision by magnitude.
 * 0 → '0', <0.01 → '<0.01', <1 → 2 decimals, <10 → 1 decimal, else integer.
 */
export function formatPct(pct: number): string {
  if (pct === 0) return '0'
  if (pct < 0.005) return '<0.01'
  if (pct < 0.995) return pct.toFixed(2)
  if (pct < 9.95) return pct.toFixed(1)
  return String(Math.round(pct))
}

/** Warm amber-orange override used whenever a link has active errors, BFD down, critical optics, or active scrub. */
export const ERROR_ALERT_COLOR = theme.alert.error

/** Urgent crimson reserved strictly for DOWN links / outages. */
export const DOWN_ALERT_COLOR = theme.alert.down

/** One direction of a link (traffic leaving one site): busiest fresh circuit's colour, summed rate. */
export interface DirGroup {
  color: string
  bps: number | null
  pct: number | null
}

/**
 * Room-view DC-link rate string: combines both directions in ASCII for font compatibility.
 * "out 7.3 Gbps · in 2.1 Gbps" when both; one side if the other is null; null when both null or no live.
 */
export function dcLinkRates(live?: { out: DirGroup | null; in: DirGroup | null } | null): string | null {
  if (!live) return null
  const parts: string[] = []
  if (live.out?.bps != null) parts.push(`out ${formatBps(live.out.bps)}`)
  if (live.in?.bps != null) parts.push(`in ${formatBps(live.in.bps)}`)
  return parts.length > 0 ? parts.join(' · ') : null
}

/**
 * A link's live state in one direction (traffic leaving `from`) across its circuits: the busiest
 * fresh circuit's heat colour and the fresh circuits' summed rate. null when no circuit of the link
 * has telemetry (render as today); all stale reads grey.
 */
export function dirLive(ids: string[], live: Map<string, CircuitLive>, from: string): DirGroup | null {
  const members = ids.map((id) => live.get(id)).filter((m): m is CircuitLive => !!m)
  if (members.length === 0) return null
  const fresh = members.filter((m) => !m.stale)
  if (fresh.length === 0) return { color: theme.heatmap.noData, bps: null, pct: null }

  let bps: number | null = null
  let pct: number | null = null
  for (const m of fresh) {
    const d = m.dirs?.[from]
    if (d?.bps != null) bps = (bps ?? 0) + d.bps
    if (d?.pct != null) pct = Math.max(pct ?? 0, d.pct)
  }
  return { color: pct === null ? theme.cable.up : utilColor(pct), bps, pct }
}
