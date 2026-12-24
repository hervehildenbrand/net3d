import { describe, expect, test } from 'vitest'
import {
  commitRateToSpeedBucket,
  compactBps,
  compactCount,
  formatBps,
  formatCommitRate,
  interfaceSpeedBucket,
  speedBucketToWidth,
} from '../src/capacity'

describe('interfaceSpeedBucket', () => {
  test('buckets the four seeded interface types', () => {
    expect(interfaceSpeedBucket('1000base-t')).toBe('1G')
    expect(interfaceSpeedBucket('10gbase-x-sfpp')).toBe('10G')
    expect(interfaceSpeedBucket('25gbase-x-sfp28')).toBe('25G')
    expect(interfaceSpeedBucket('100gbase-x-qsfp28')).toBe('100G')
  })

  test('handles 40G and 400G form factors', () => {
    expect(interfaceSpeedBucket('40gbase-x-qsfpp')).toBe('40G')
    expect(interfaceSpeedBucket('400gbase-x-qsfpdd')).toBe('400G')
  })

  test('is case-insensitive', () => {
    expect(interfaceSpeedBucket('100GBASE-X-QSFP28')).toBe('100G')
  })

  test('non-ethernet / unknown / null types have no bucket', () => {
    expect(interfaceSpeedBucket('virtual')).toBe(null)
    expect(interfaceSpeedBucket('lag')).toBe(null)
    expect(interfaceSpeedBucket(null)).toBe(null)
    expect(interfaceSpeedBucket(undefined)).toBe(null)
  })
})

describe('commitRateToSpeedBucket', () => {
  test('buckets the three seeded rates', () => {
    expect(commitRateToSpeedBucket(10_000_000)).toBe('10G')
    expect(commitRateToSpeedBucket(100_000_000)).toBe('100G')
    expect(commitRateToSpeedBucket(400_000_000)).toBe('400G')
  })

  test('rates in between round up to the next bucket', () => {
    expect(commitRateToSpeedBucket(25_000_000)).toBe('100G')
    expect(commitRateToSpeedBucket(200_000_000)).toBe('400G')
  })

  test('null/zero rates fall back to the smallest bucket', () => {
    expect(commitRateToSpeedBucket(null)).toBe('10G')
    expect(commitRateToSpeedBucket(0)).toBe('10G')
  })
})

describe('speedBucketToWidth', () => {
  test('width grows with capacity', () => {
    expect(speedBucketToWidth('10G')).toBeLessThan(speedBucketToWidth('100G'))
    expect(speedBucketToWidth('100G')).toBeLessThan(speedBucketToWidth('400G'))
  })
})

describe('labels', () => {
  test('formatCommitRate renders Kbps rates as G/M', () => {
    expect(formatCommitRate(400_000_000)).toBe('400 Gbps')
    expect(formatCommitRate(10_000_000)).toBe('10 Gbps')
    expect(formatCommitRate(500_000)).toBe('500 Mbps')
    expect(formatCommitRate(null)).toBe('unknown')
  })

  test('test_formatBps_scales_and_rounds', () => {
    expect(formatBps(0)).toBe('0 bps')
    expect(formatBps(950.4)).toBe('950 bps')
    expect(formatBps(999_950)).toBe('1 Mbps')
    expect(formatBps(1_250_000_000)).toBe('1.3 Gbps')
    expect(formatBps(12.3e9)).toBe('12.3 Gbps')
    expect(formatBps(4e11)).toBe('400 Gbps')
  })
})

describe('compactBps', () => {
  test('test_compactBps_underTen_oneDecimal', () => {
    expect(compactBps(1.1e9)).toBe('1.1G')
  })

  test('test_compactBps_tenOrMore_integer', () => {
    expect(compactBps(930.3e6)).toBe('930M')
    expect(compactBps(55.3e6)).toBe('55M')
    expect(compactBps(972_800)).toBe('973k')
  })

  test('test_compactBps_roundsUpToTen_integer', () => {
    expect(compactBps(9.96e9)).toBe('10G')
  })

  test('test_compactBps_roundsUpToThousand_nextUnit', () => {
    expect(compactBps(999.6e6)).toBe('1.0G')
  })

  test('test_compactBps_bits_integer', () => {
    expect(compactBps(512)).toBe('512b')
    expect(compactBps(0)).toBe('0b')
  })

  // the cases BGP labels used to format on their own, where 14.2 Gb/s read "14.2G"
  test.each([
    [500, '500b'], [12_400, '12k'], [450_000, '450k'], [1_500_000, '1.5M'], [132_400_000, '132M'],
    [1_820_000_000, '1.8G'], [14_200_000_000, '14G'], [120_000_000_000, '120G'],
  ])('test_compactBps_bgpRate_%d_reads_%s', (bps, text) => {
    expect(compactBps(bps)).toBe(text)
  })

  test.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY])('test_compactBps_missing_%s_isADash', (bps) => {
    expect(compactBps(bps)).toBe('—')
  })
})

describe('compactCount', () => {
  test('test_compactCount_belowThousand_plainInteger', () => {
    for (const [n, out] of [[0, '0'], [42, '42'], [999, '999']] as const) expect(compactCount(n)).toBe(out)
  })

  test('test_compactCount_thousands_oneDecimalUnderTen', () => {
    expect(compactCount(1000)).toBe('1.0k')
    expect(compactCount(9949)).toBe('9.9k')
    expect(compactCount(9950)).toBe('10k')
    expect(compactCount(148623)).toBe('149k')
    expect(compactCount(293382)).toBe('293k')
  })

  test('test_compactCount_millions_roundsUpAUnit', () => {
    expect(compactCount(999500)).toBe('1.0M')
    expect(compactCount(1_250_000)).toBe('1.3M')
    expect(compactCount(12_400_000)).toBe('12M')
  })

  test('test_compactCount_negative_clampedToZero', () => {
    expect(compactCount(-5)).toBe('0')
  })

  test('test_compactCount_nonFinite_zero', () => {
    for (const n of [NaN, Infinity, -Infinity]) expect(compactCount(n)).toBe('0')
  })
})
