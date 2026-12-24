export interface HysteresisSortOptions<T> {
  idOf: (item: T) => string
  /** Strict priority tier: higher severity ALWAYS wins immediately over lower severity. */
  severityOf: (item: T) => number
  /** Continuous traffic load in bps (or -1 when unknown), subject to hysteresis band. */
  loadOf: (item: T) => number
  /** Deterministic fallback comparator when severity and load are equal. */
  tieBreak: (a: T, b: T) => number
  /** Previous rendered item IDs; when omitted/empty, performs a pure initial sort. */
  prevOrder?: readonly string[]
  /** Multiplier rival load must meet over incumbent load to overtake (default 1.5). */
  overtakeRatio?: number
  /** Minimum absolute delta (bps) rival must exceed incumbent by (default 5 Mbps). */
  minDeltaBps?: number
  /** When true (e.g. pointer hovering the list), blocks load-based reordering while still promoting higher severity. */
  frozen?: boolean
}

const DEFAULT_OVERTAKE_RATIO = 1.5
const DEFAULT_MIN_DELTA_BPS = 5_000_000
const DEFAULT_EMA_ALPHA = 0.15

/**
 * Computes a new per-ID exponential moving average load map so single-poll 2s microbursts
 * cannot trigger repeated row swaps, while sustained load changes still converge smoothly.
 */
export function updateLoadEma<T>(
  prev: ReadonlyMap<string, number>,
  items: readonly T[],
  idOf: (item: T) => string,
  loadOf: (item: T) => number,
  alpha = DEFAULT_EMA_ALPHA,
): Map<string, number> {
  const next = new Map<string, number>()
  for (const item of items) {
    const id = idOf(item)
    const raw = loadOf(item)
    const old = prev.get(id)
    if (old === undefined || old < 0) {
      next.set(id, raw)
    } else if (raw < 0) {
      next.set(id, old)
    } else {
      next.set(id, old + alpha * (raw - old))
    }
  }
  return next
}

function canOvertake(
  rivalLoad: number,
  incumbentLoad: number,
  overtakeRatio: number,
  minDeltaBps: number,
): boolean {
  if (rivalLoad <= incumbentLoad) return false
  const base = Math.max(0, incumbentLoad)
  if (rivalLoad - base < minDeltaBps) return false
  if (base === 0) return true
  return rivalLoad >= base * overtakeRatio
}

/**
 * Sorts items strictly by descending severity, then by traffic load with a deadband
 * hysteresis relative to `prevOrder` so minor 2s telemetry jitter cannot reshuffle rows
 * or flip items across slice cutoffs. Always returns a deterministic total order.
 */
export function sortWithLoadHysteresis<T>(items: readonly T[], opts: HysteresisSortOptions<T>): T[] {
  if (items.length <= 1) return [...items]

  const {
    idOf,
    severityOf,
    loadOf,
    tieBreak,
    prevOrder,
    overtakeRatio = DEFAULT_OVERTAKE_RATIO,
    minDeltaBps = DEFAULT_MIN_DELTA_BPS,
    frozen = false,
  } = opts

  // Pure initial render: match exact severity -> load -> tieBreak order.
  if (!prevOrder || prevOrder.length === 0) {
    return [...items].sort(
      (a, b) => severityOf(b) - severityOf(a) || loadOf(b) - loadOf(a) || tieBreak(a, b),
    )
  }

  const prevRank = new Map<string, number>()
  for (let i = 0; i < prevOrder.length; i++) {
    const id = prevOrder[i]!
    if (!prevRank.has(id)) prevRank.set(id, i)
  }

  // Partition strictly by severity tier (descending).
  const tiers = new Map<number, T[]>()
  for (const item of items) {
    const sev = severityOf(item)
    const bucket = tiers.get(sev)
    if (bucket) bucket.push(item)
    else tiers.set(sev, [item])
  }

  const sortedSeverities = [...tiers.keys()].sort((a, b) => b - a)
  const out: T[] = []

  for (const sev of sortedSeverities) {
    const group = tiers.get(sev)!
    if (group.length === 1) {
      out.push(group[0]!)
      continue
    }

    const incumbents: { item: T; rank: number }[] = []
    const newcomers: T[] = []
    for (const item of group) {
      const r = prevRank.get(idOf(item))
      if (r !== undefined) incumbents.push({ item, rank: r })
      else newcomers.push(item)
    }

    incumbents.sort((a, b) => a.rank - b.rank)
    newcomers.sort((a, b) => loadOf(b) - loadOf(a) || tieBreak(a, b))

    if (incumbents.length === 0) {
      out.push(...newcomers)
      continue
    }

    const ordered: T[] = incumbents.map((x) => x.item)
    ordered.push(...newcomers)

    // Bubble rival items upward only when they exceed the incumbent by both overtakeRatio and minDeltaBps.
    if (!frozen) {
      for (let i = 1; i < ordered.length; i++) {
        let j = i
        while (j > 0 && canOvertake(loadOf(ordered[j]!), loadOf(ordered[j - 1]!), overtakeRatio, minDeltaBps)) {
          const tmp = ordered[j - 1]!
          ordered[j - 1] = ordered[j]!
          ordered[j] = tmp
          j--
        }
      }
    }

    out.push(...ordered)
  }

  return out
}
