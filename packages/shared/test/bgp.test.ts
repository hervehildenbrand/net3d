import { describe, expect, it } from 'vitest'
import {
  formatBgpTimestamp,
  formatCapacityShort,
  formatPrefixCount,
  isPrivateAsn,
  parseBgpPeerName,
  formatStubPrefixSummary,
  type BgpExternalStub,
  type BgpStubSessionsResponse,
} from '../src/bgp'

describe('shared/bgp helpers', () => {
  it('test_formatPrefixCount_ranges_formatsHumanReadable', () => {
    expect(formatPrefixCount(null)).toBe('—')
    expect(formatPrefixCount(0)).toBe('0')
    expect(formatPrefixCount(1)).toBe('1')
    expect(formatPrefixCount(120)).toBe('120')
    expect(formatPrefixCount(999)).toBe('999')
    expect(formatPrefixCount(1000)).toBe('1.0k')
    expect(formatPrefixCount(1420)).toBe('1.4k')
    expect(formatPrefixCount(14200)).toBe('14.2k')
    expect(formatPrefixCount(99940)).toBe('99.9k')
    expect(formatPrefixCount(100000)).toBe('100k')
    expect(formatPrefixCount(410483)).toBe('410k')
    expect(formatPrefixCount(999900)).toBe('1.0M')
    expect(formatPrefixCount(1250000)).toBe('1.3M')
  })

  it('test_isPrivateAsn_rfc6996AndSpecialRanges_returnsTrue', () => {
    expect(isPrivateAsn(0)).toBe(true)
    expect(isPrivateAsn(23456)).toBe(true)
    expect(isPrivateAsn(64512)).toBe(true)
    expect(isPrivateAsn(64600)).toBe(true)
    expect(isPrivateAsn(64900)).toBe(true)
    expect(isPrivateAsn(65534)).toBe(true)
    expect(isPrivateAsn(65535)).toBe(true)
    expect(isPrivateAsn(4200000000)).toBe(true)
    expect(isPrivateAsn(4294967295)).toBe(true)

    expect(isPrivateAsn(64400)).toBe(false)
    expect(isPrivateAsn(1299)).toBe(false)
    expect(isPrivateAsn(3356)).toBe(false)
    expect(isPrivateAsn(15169)).toBe(false)
    expect(isPrivateAsn(400000)).toBe(false)
  })

  it('test_parseBgpPeerName_descriptions_extractsCleanLabel', () => {
    expect(parseBgpPeerName('TRANSIT: AS1299 - ARELION SWEDEN', 1299)).toBe('Arelion')
    expect(parseBgpPeerName('TRANSIT: AS3356 - LUMEN TECHNOLOGIES', 3356)).toBe('Lumen')
    expect(parseBgpPeerName('TRANSIT: AS2914 - NTT EUROPE', 2914)).toBe('NTT')
    expect(parseBgpPeerName('TRANSIT: AS8218 - ZAYO GROUP', 8218)).toBe('Zayo')
    expect(parseBgpPeerName('TRANSIT: AS174 - COGENT COMMUNICATIONS', 174)).toBe('Cogent')
    expect(parseBgpPeerName('TRANSIT: AS12956 - TELXIUS CABLE', 12956)).toBe('Telxius')
    expect(parseBgpPeerName('TRANSIT: AS6453 - TATA COMMUNICATIONS', 6453)).toBe('Tata')
    expect(parseBgpPeerName('TRANSIT: AS64400 - SCRUB-NET', 64400)).toBe('SCRUB-NET')
    // No operator-specific label is built in: an unlisted network keeps the name its description gives.
    expect(parseBgpPeerName('TRANSIT: AS64400 - OTHER NAME', 64400)).toBe('OTHER NAME')
    expect(parseBgpPeerName('PEERING: AS15169 - GOOGLE', 15169)).toBe('GOOGLE')
    expect(parseBgpPeerName('PEERING: AS13335 - CLOUDFLARE', 13335)).toBe('Cloudflare')
    expect(parseBgpPeerName('PEERING: AS51706 - FRANCE-IX ROUTE SERVER', 51706)).toBe('FRANCE-IX ROUTE SERVER')
    expect(parseBgpPeerName(null, 64500)).toBe('AS64500')
    expect(parseBgpPeerName('', null)).toBe('Unknown')
  })

  it('test_formatStubPrefixSummary_dualStackAndSingleAfi_showsInAndOut', () => {
    const dual: Pick<BgpExternalStub, 'ipv4' | 'ipv6'> = {
      ipv4: { received: 1, installed: 1, sent: 120 },
      ipv6: { received: 240748, installed: 150, sent: 0 },
    }
    expect(formatStubPrefixSummary(dual)).toBe('↓241k ↑120')

    const v4Only: Pick<BgpExternalStub, 'ipv4' | 'ipv6'> = {
      ipv4: { received: 0, installed: 0, sent: 0 },
      ipv6: null,
    }
    expect(formatStubPrefixSummary(v4Only)).toBe('↓0 ↑0')

    const unknown: Pick<BgpExternalStub, 'ipv4' | 'ipv6'> = {
      ipv4: { received: null, installed: null, sent: null },
      ipv6: null,
    }
    expect(formatStubPrefixSummary(unknown)).toBe('↓— ↑—')
  })

  it('test_formatCapacityShort_speeds_formatClearly', () => {
    expect(formatCapacityShort(null)).toBe(null)
    expect(formatCapacityShort(0)).toBe(null)
    expect(formatCapacityShort(100_000_000_000)).toBe('100G')
    expect(formatCapacityShort(10_000_000_000)).toBe('10G')
    expect(formatCapacityShort(1_000_000_000)).toBe('1G')
    expect(formatCapacityShort(100_000_000)).toBe('100M')
  })

  it('test_formatBgpTimestamp_rangesAndInvalid_formatsDateTimeAndRelative', () => {
    const now = Date.parse('2026-11-29T21:00:00Z')
    expect(formatBgpTimestamp(null, now)).toBeNull()
    expect(formatBgpTimestamp('', now)).toBeNull()
    expect(formatBgpTimestamp('not-a-date', now)).toBeNull()

    // Seconds ago & slight future clock skew
    expect(formatBgpTimestamp('2026-11-29T20:59:30Z', now)).toEqual({
      relative: 'just now',
      dateTime: '29 Nov 20:59',
      fullUtc: '2026-11-29 20:59:30 UTC',
    })
    expect(formatBgpTimestamp('2026-11-29T21:00:15Z', now)?.relative).toBe('just now')

    // Minutes ago
    expect(formatBgpTimestamp('2026-11-29T20:42:05Z', now)).toEqual({
      relative: '17m ago',
      dateTime: '29 Nov 20:42',
      fullUtc: '2026-11-29 20:42:05 UTC',
    })

    // Hours ago (<48h)
    expect(formatBgpTimestamp('2026-11-29T09:14:16Z', now)).toEqual({
      relative: '11h ago',
      dateTime: '29 Nov 09:14',
      fullUtc: '2026-11-29 09:14:16 UTC',
    })

    // Days ago (same year)
    expect(formatBgpTimestamp('2026-10-30T00:35:58Z', now)).toEqual({
      relative: '30d ago',
      dateTime: '30 Oct 00:35',
      fullUtc: '2026-10-30 00:35:58 UTC',
    })

    // Different year includes year in dateTime
    expect(formatBgpTimestamp('2025-12-05T08:03:09Z', now)).toEqual({
      relative: '359d ago',
      dateTime: '05 Dec 2025 08:03',
      fullUtc: '2025-12-05 08:03:09 UTC',
    })

    // Type smoke check for BgpStubSessionsResponse
    const resp: BgpStubSessionsResponse = {
      stubId: 'fra2:ixp:DE-CIX',
      sessions: [],
      source: 'napalm',
      updatedAt: '2026-11-29T21:00:00Z',
    }
    expect(resp.source).toBe('napalm')
  })

})
