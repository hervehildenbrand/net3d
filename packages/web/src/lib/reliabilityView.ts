import {
  formatReliabilityPct,
  rollupLinkReliability,
  type BackboneLinkReliability,
  type LinkReliabilityRollup,
  type ReliabilityGrade,
} from '@net3d/shared'
import type { ArcLine } from '../map/arcLines'
import { theme } from '../theme'

const GRADE_COLORS: Record<ReliabilityGrade, string> = {
  'four-nines': theme.reliability.fourNines,
  'three-nines': theme.reliability.threeNines,
  degraded: theme.reliability.degraded,
  poor: theme.reliability.poor,
  critical: theme.reliability.critical,
  nodata: theme.reliability.noData,
}

export interface ArcLineReliabilityMatch {
  links: BackboneLinkReliability[]
  rollup: LinkReliabilityRollup
}

/** Map a reliability grade to its canonical theme color token. */
export function reliabilityColor(grade: ReliabilityGrade): string {
  return GRADE_COLORS[grade]
}

/** Format a compact map pill label from availability percentage and flap count. */
export function reliabilityPillLabel(input: { availabilityPct: number | null; flaps: number }): string {
  const pct = formatReliabilityPct(input.availabilityPct)
  return input.flaps > 0 ? `${pct} · ${input.flaps}f` : pct
}

/**
 * Match a map ArcLine to its backbone reliability member(s):
 * - Physical `cid` match takes precedence so routed per-circuit lines reflect only their own circuit(s).
 * - Otherwise matches logical `edgeNodes` (canonicalized as `a~b`) and rolls up parallel members.
 */
export function matchArcLineReliability(
  line: Pick<ArcLine, 'cids' | 'edgeNodes'>,
  links: readonly BackboneLinkReliability[],
): ArcLineReliabilityMatch | null {
  if (links.length === 0) return null

  if (line.cids.length > 0) {
    const cidSet = new Set(line.cids)
    const matched = links.filter((l) => l.cid !== null && cidSet.has(l.cid))
    if (matched.length > 0) {
      return { links: matched, rollup: rollupLinkReliability(matched) }
    }
  }

  if (line.edgeNodes) {
    const [a, b] = line.edgeNodes
    const edgeId = a < b ? `${a}~${b}` : `${b}~${a}`
    const matched = links.filter((l) => l.edgeId === edgeId)
    if (matched.length > 0) {
      return { links: matched, rollup: rollupLinkReliability(matched) }
    }
  }

  return null
}
