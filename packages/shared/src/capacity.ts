/** Circuit capacity tiers used by the showcase fabric and the map arc styling. */
export type SpeedBucket = '10G' | '100G' | '400G'

/** Ethernet interface speed tiers, derived from a device interface's form-factor type. */
export type EthSpeedBucket = '1G' | '10G' | '25G' | '40G' | '100G' | '400G'

/**
 * Bucket a NetBox/Infrahub interface type string (e.g. "100gbase-x-qsfp28",
 * "1000base-t") to its line rate. The leading number+unit carries the speed:
 * "<n>gbase…" is n Gbps; "<n>base…" (no g) is n Mbps. Non-ethernet types
 * (virtual, lag) and unknown/empty strings have no bucket → null.
 */
export function interfaceSpeedBucket(type: string | null | undefined): EthSpeedBucket | null {
  if (!type) return null
  const m = /^(\d+)(g?)base/i.exec(type)
  if (!m) return null
  const gbps = m[2]!.toLowerCase() === 'g' ? Number(m[1]) : Number(m[1]) / 1000
  if (gbps >= 400) return '400G'
  if (gbps >= 100) return '100G'
  if (gbps >= 40) return '40G'
  if (gbps >= 25) return '25G'
  if (gbps >= 10) return '10G'
  if (gbps >= 1) return '1G'
  return null
}

/** Bucket a NetBox commit_rate (Kbps); rates in between round up, null falls low. */
export function commitRateToSpeedBucket(kbps: number | null): SpeedBucket {
  if (!kbps || kbps <= 10_000_000) return '10G'
  if (kbps <= 100_000_000) return '100G'
  return '400G'
}

/** Leaflet polyline weight per capacity tier. */
export function speedBucketToWidth(bucket: SpeedBucket): number {
  switch (bucket) {
    case '10G':
      return 1.5
    case '100G':
      return 2.5
    case '400G':
      return 4
  }
}

/** Human-readable form of a commit_rate in Kbps (e.g. 400000000 -> "400 Gbps"). */
export function formatCommitRate(kbps: number | null): string {
  if (!kbps) return 'unknown'
  if (kbps >= 1_000_000) return `${kbps / 1_000_000} Gbps`
  return `${kbps / 1_000} Mbps`
}

/** Human-readable live rate in bits/sec (e.g. 12.3e9 -> "12.3 Gbps"). */
export function formatBps(bps: number): string {
  const units = ['bps', 'kbps', 'Mbps', 'Gbps', 'Tbps']
  let value = bps
  let i = 0
  while (value >= 999.95 && i < 4) {
    value /= 1000
    i++
  }
  const rounded = i === 0 ? Math.round(value) : +value.toFixed(1)
  return `${rounded} ${units[i]}`
}

/** "1.1G", "930M", "56k", "512b": 1000-based, one decimal under 10; below 999.5 T, at most three characters before the unit; "—" when not known. */
export function compactBps(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps)) return '—'
  const units = ['b', 'k', 'M', 'G', 'T']
  let value = bps
  let i = 0
  while (value >= 999.5 && i < 4) {
    // 999.5 rounds to 1000, so it moves up a unit (999.6e6 -> "1.0G")
    value /= 1000
    i++
  }
  const tenths = Math.round(value * 10)
  return `${i > 0 && tenths < 100 ? (tenths / 10).toFixed(1) : Math.round(value)}${units[i]}`
}

/** "149k", "1.3M", "42": compactBps without its bit unit; negatives and non-finite values give "0". */
export function compactCount(n: number): string {
  return compactBps(Number.isFinite(n) ? Math.max(0, n) : 0).replace(/b$/, '')
}
