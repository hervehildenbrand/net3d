const MINUTE_MS = 60_000
/** How long a port stays flagged after its last error. */
export const ERROR_HOLD_MS = 30 * MINUTE_MS

const COUNTERS = [
  ['rx_errors', 'rx_errors_rate'],
  ['tx_errors', 'tx_errors_rate'],
  ['rx_fcs_errors', 'rx_fcs_errors_rate'],
] as const

type CounterKey = (typeof COUNTERS)[number][number]
export type ErrorCounterRow = { interface: string; telemetry_state: string } & { [K in CounterKey]?: number | null }

interface Seen {
  count: number
  at: number
  /** Errors per minute of arrival; absent while the port is clean. */
  errors?: Map<number, number>
}

/**
 * Remembers which ports counted errors in the last 30 minutes, because the collector's own rate only
 * covers its newest sample. A held port reports its 30-minute average, never less than the live rate.
 */
export function createErrorHold(): <T extends ErrorCounterRow>(device: string, rows: T[], nowMs?: number) => T[] {
  const seen = new Map<string, Seen>()
  return (device, rows, nowMs = Date.now()) =>
    rows.map((row) => {
      if (row.telemetry_state === 'STALE') return row
      const held: Partial<Record<CounterKey, number>> = {}
      for (const [countKey, rateKey] of COUNTERS) {
        const count = row[countKey]
        if (typeof count !== 'number' || !Number.isFinite(count)) continue
        const rate = row[rateKey] ?? 0
        const key = `${device}|${row.interface}|${countKey}`
        const prev = seen.get(key)
        const known = prev !== undefined && nowMs - prev.at <= ERROR_HOLD_MS
        // First sight: the lifetime total says nothing about when, a live rate does
        const fresh = known ? Math.max(0, count - prev.count) : rate > 0 ? 1 : 0
        const errors = known ? prev.errors : undefined
        const minutes = fresh > 0 ? (errors ?? new Map<number, number>()) : errors
        if (minutes) {
          const minute = Math.floor(nowMs / MINUTE_MS)
          if (fresh > 0) minutes.set(minute, (minutes.get(minute) ?? 0) + fresh)
          for (const m of minutes.keys()) if (minute - m > ERROR_HOLD_MS / MINUTE_MS) minutes.delete(m)
          const average = [...minutes.values()].reduce((a, b) => a + b, 0) / (ERROR_HOLD_MS / 1000)
          if (average > rate) held[rateKey] = average
        }
        seen.set(key, { count, at: nowMs, ...(minutes?.size ? { errors: minutes } : {}) })
      }
      return Object.keys(held).length > 0 ? { ...row, ...held } : row
    })
}
