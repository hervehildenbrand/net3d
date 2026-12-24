import { describe, expect, it } from 'vitest'
import type { MapAlarm } from '../src/mapalarms'
import {
  WAN_OUTAGES_VERSION,
  canonicalIgpOutageId,
  countOutageFlapsInWindow,
  filterWanOutages,
  matchAlarmToWanOutage,
  outageDurationSeconds,
  summarizeWanOutages,
  wanAlarmCategory,
  wanCategoryLabel,
  type WanOutageRecord,
} from '../src/wanoutages'

function makeRecord(overrides: Partial<WanOutageRecord> = {}): WanOutageRecord {
  return {
    id: 'circuit:CID-100',
    category: 'backbone',
    status: 'down',
    title: 'ory ↔ fra2 · CID-100',
    subtitle: 'Telia · 100G',
    sites: ['ory', 'fra2'],
    devices: ['ory-core-1', 'fra2-core-1'],
    interfaces: ['ory-core-1:et-0/0/1', 'fra2-core-1:et-0/0/2'],
    cids: ['CID-100'],
    provider: 'Arelion',
    asn: null,
    capacityBps: 100e9,
    reasons: ['ory-core-1:et-0/0/1 Port DOWN', 'ory-core-1:et-0/0/1 RX LOS'],
    startedAt: '2026-12-08T10:00:00.000Z',
    lastSeenAt: '2026-12-08T10:15:00.000Z',
    recoveredAt: null,
    durationSec: null,
    target: { type: 'circuit', cid: 'CID-100', siteA: 'ory', siteZ: 'fra2' },
    ...overrides,
  }
}

describe('shared/wanoutages', () => {
  it('test_canonicalIgpOutageId_sortsEndpointsDeterministically', () => {
    expect(WAN_OUTAGES_VERSION).toBe(1)
    expect(canonicalIgpOutageId('fra2-core-1', 'ory-core-1')).toBe('igp:fra2-core-1~ory-core-1')
    expect(canonicalIgpOutageId('ory-core-1', 'fra2-core-1')).toBe('igp:fra2-core-1~ory-core-1')
    expect(canonicalIgpOutageId('ams-core-1', 'ams-core-1')).toBe('igp:ams-core-1~ams-core-1')

    expect(wanCategoryLabel('backbone')).toBe('WAN')
    expect(wanCategoryLabel('transit')).toBe('TRANSIT')
    expect(wanCategoryLabel('ixp')).toBe('IX')
    expect(wanCategoryLabel('pni')).toBe('PNI')
    expect(wanCategoryLabel('scrub')).toBe('SCRUB')
  })

  it('test_summarizeWanOutages_countsActiveAdminDownAnd24hRecoveriesByCategory', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00.000Z')
    const active: WanOutageRecord[] = [
      makeRecord({ id: 'circuit:CID-1', category: 'backbone' }),
      makeRecord({ id: 'circuit:CID-2', category: 'backbone' }),
      makeRecord({
        id: 'bgp:tls:transit:3356',
        category: 'transit',
        target: { type: 'bgp', stubId: 'tls:transit:3356', site: 'tls', category: 'transit' },
      }),
      makeRecord({
        id: 'bgp:fra2:ixp:DE-CIX',
        category: 'ixp',
        target: { type: 'bgp', stubId: 'fra2:ixp:DE-CIX', site: 'fra2', category: 'ixp' },
      }),
      makeRecord({
        id: 'bgp:tls:scrub:64400',
        category: 'scrub',
        target: { type: 'bgp', stubId: 'tls:scrub:64400', site: 'tls', category: 'scrub' },
      }),
    ]
    const adminDown: WanOutageRecord[] = [
      makeRecord({ id: 'circuit:CID-ADMIN', category: 'backbone', status: 'admin_down' }),
      makeRecord({
        id: 'bgp:ory:pni:13335',
        category: 'pni',
        status: 'admin_down',
        target: { type: 'bgp', stubId: 'ory:pni:13335', site: 'ory', category: 'pni' },
      }),
      makeRecord({
        id: 'bgp:tls:transit:1299',
        category: 'transit',
        status: 'admin_down',
        target: { type: 'bgp', stubId: 'tls:transit:1299', site: 'tls', category: 'transit' },
      }),
    ]
    const history: WanOutageRecord[] = [
      // Recovered 2h ago -> inside 24h
      makeRecord({
        id: 'circuit:CID-REC-1',
        status: 'recovered',
        startedAt: '2026-12-08T09:00:00.000Z',
        recoveredAt: '2026-12-08T10:00:00.000Z',
        durationSec: 3600,
        resolution: 'recovered',
      }),
      // Recovered exactly 24h ago -> inside 24h
      makeRecord({
        id: 'circuit:CID-REC-2',
        status: 'recovered',
        startedAt: '2026-12-07T11:30:00.000Z',
        recoveredAt: '2026-12-07T12:00:00.000Z',
        durationSec: 1800,
        resolution: 'admin_down',
      }),
      // Recovered 25h ago -> excluded from recovered24h
      makeRecord({
        id: 'circuit:CID-OLD',
        status: 'recovered',
        startedAt: '2026-12-07T10:00:00.000Z',
        recoveredAt: '2026-12-07T11:00:00.000Z',
        durationSec: 3600,
        resolution: 'recovered',
      }),
    ]

    expect(summarizeWanOutages(active, adminDown, history, nowMs)).toEqual({
      activeTotal: 5,
      adminDownTotal: 3,
      recovered24h: 2,
      byCategory: { backbone: 2, transit: 1, ixp: 1, pni: 0, scrub: 1 },
      adminDownByCategory: { backbone: 1, transit: 1, ixp: 0, pni: 1, scrub: 0 },
    })
  })

  it('test_outageDurationSeconds_activeAndRecovered_computesExactSeconds', () => {
    const nowMs = Date.parse('2026-12-08T10:15:30.000Z')

    // Active outage: computes elapsed from startedAt to nowMs
    expect(
      outageDurationSeconds(
        { startedAt: '2026-12-08T10:00:00.000Z', recoveredAt: null, durationSec: null },
        nowMs,
      ),
    ).toBe(930)

    // Recovered outage with stored durationSec
    expect(
      outageDurationSeconds(
        {
          startedAt: '2026-12-08T08:00:00.000Z',
          recoveredAt: '2026-12-08T08:02:00.000Z',
          durationSec: 120,
        },
        nowMs,
      ),
    ).toBe(120)

    // Recovered outage without stored durationSec falls back to recoveredAt - startedAt
    expect(
      outageDurationSeconds(
        {
          startedAt: '2026-12-08T08:00:00.000Z',
          recoveredAt: '2026-12-08T08:05:00.000Z',
          durationSec: null,
        },
        nowMs,
      ),
    ).toBe(300)

    // Clock skew clamps to 0
    expect(
      outageDurationSeconds(
        { startedAt: '2026-12-08T10:20:00.000Z', recoveredAt: null, durationSec: null },
        nowMs,
      ),
    ).toBe(0)

    // Invalid timestamps return null
    expect(
      outageDurationSeconds({ startedAt: 'not-a-timestamp', recoveredAt: null, durationSec: null }, nowMs),
    ).toBeNull()
    expect(
      outageDurationSeconds(
        { startedAt: '2026-12-08T10:00:00.000Z', recoveredAt: 'invalid', durationSec: null },
        nowMs,
      ),
    ).toBeNull()
  })

  it('test_countOutageFlapsInWindow_countsMatchingEpisodesWithin24h', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00.000Z')
    const records = [
      { id: 'circuit:CID-1', startedAt: '2026-12-08T11:30:00.000Z' }, // active, inside 24h
      { id: 'circuit:CID-1', startedAt: '2026-12-08T02:00:00.000Z' }, // history, inside 24h
      { id: 'circuit:CID-1', startedAt: '2026-12-07T12:00:00.000Z' }, // exact 24h boundary -> included
      { id: 'circuit:CID-1', startedAt: '2026-12-07T11:59:59.000Z' }, // outside 24h
      { id: 'circuit:CID-2', startedAt: '2026-12-08T11:00:00.000Z' }, // different id
      { id: 'circuit:CID-1', startedAt: 'bad-date' }, // invalid timestamp ignored
    ]

    expect(countOutageFlapsInWindow('circuit:CID-1', records, nowMs)).toBe(3)
    expect(countOutageFlapsInWindow('circuit:CID-1', records, nowMs, 3_600_000)).toBe(1)
    expect(countOutageFlapsInWindow('circuit:CID-999', records, nowMs)).toBe(0)
  })

  it('test_filterWanOutages_filtersByCategoryQueryAndTimeWindow', () => {
    const backboneRec = makeRecord({
      id: 'circuit:CID-EU-42',
      category: 'backbone',
      title: 'ory ↔ fra2 · CID-EU-42',
      subtitle: 'EuNetworks · 100G',
      provider: 'EuNetworks',
      cids: ['CID-EU-42'],
      sites: ['ory', 'fra2'],
      devices: ['ory-core-1', 'fra2-core-1'],
      interfaces: ['ory-core-1:et-0/0/9'],
      reasons: ['RX LOS on fiber span'],
      startedAt: '2026-12-08T09:00:00.000Z',
      recoveredAt: '2026-12-08T10:00:00.000Z',
    })
    const transitRec = makeRecord({
      id: 'bgp:tls:transit:3356',
      category: 'transit',
      title: 'tls · Lumen · AS3356',
      subtitle: 'TRANSIT · 0/2 up',
      provider: 'Lumen',
      asn: 3356,
      cids: [],
      sites: ['tls'],
      devices: ['tls-edge-1'],
      interfaces: ['tls-edge-1:et-0/0/1'],
      reasons: ['BGP 0/2 sessions UP'],
      startedAt: '2026-12-07T06:00:00.000Z',
      recoveredAt: null,
      target: { type: 'bgp', stubId: 'tls:transit:3356', site: 'tls', category: 'transit' },
    })

    const all = [backboneRec, transitRec]

    // Category filter
    expect(filterWanOutages(all, { category: 'all' })).toHaveLength(2)
    expect(filterWanOutages(all, { category: 'transit' })).toEqual([transitRec])

    // Query matching across title, subtitle, provider, cids, sites, devices, interfaces, asn (AS3356 + 3356), reasons
    expect(filterWanOutages(all, { query: 'cid-eu-42' })).toEqual([backboneRec])
    expect(filterWanOutages(all, { query: 'eunetworks' })).toEqual([backboneRec])
    expect(filterWanOutages(all, { query: 'FRA2-CORE-1' })).toEqual([backboneRec])
    expect(filterWanOutages(all, { query: 'et-0/0/9' })).toEqual([backboneRec])
    expect(filterWanOutages(all, { query: 'fiber span' })).toEqual([backboneRec])
    expect(filterWanOutages(all, { query: 'AS3356' })).toEqual([transitRec])
    expect(filterWanOutages(all, { query: '3356' })).toEqual([transitRec])
    expect(filterWanOutages(all, { query: 'tls' })).toEqual([transitRec])
    expect(filterWanOutages(all, { query: '0/2 up' })).toEqual([transitRec])
    expect(filterWanOutages(all, { query: '   ' })).toHaveLength(2)

    // sinceMs time-window filter (uses recoveredAt ?? startedAt)
    const sinceMs = Date.parse('2026-12-08T00:00:00.000Z')
    expect(filterWanOutages(all, { sinceMs })).toEqual([backboneRec])
    expect(filterWanOutages(all, { sinceMs: null })).toHaveLength(2)
  })

  it('test_matchAlarmToWanOutage_matchesBgpCircuitAndIgpAlarmsAndPicksEarliest', () => {
    const bgpOutage = makeRecord({
      id: 'bgp:tls:transit:3356',
      category: 'transit',
      startedAt: '2026-12-08T09:00:00.000Z',
      target: { type: 'bgp', stubId: 'tls:transit:3356', site: 'tls', category: 'transit' },
    })
    const circuitLater = makeRecord({
      id: 'circuit:CID-2',
      cids: ['CID-2'],
      startedAt: '2026-12-08T10:30:00.000Z',
      target: { type: 'circuit', cid: 'CID-2', siteA: 'ory', siteZ: 'fra2' },
    })
    const circuitEarlier = makeRecord({
      id: 'circuit:CID-1',
      cids: ['CID-1'],
      startedAt: '2026-12-08T08:15:00.000Z',
      target: { type: 'circuit', cid: 'CID-1', siteA: 'ory', siteZ: 'fra2' },
    })
    const igpOutage = makeRecord({
      id: 'igp:ams-core-1~lon-core-1',
      cids: [],
      devices: ['ams-core-1', 'lon-core-1'],
      startedAt: '2026-12-08T11:00:00.000Z',
      target: {
        type: 'igp',
        deviceA: 'ams-core-1',
        deviceB: 'lon-core-1',
        siteA: 'ams',
        siteZ: 'lon',
      },
    })
    const active = [bgpOutage, circuitLater, circuitEarlier, igpOutage]

    // Exact BGP stub match
    const bgpAlarm: Pick<MapAlarm, 'id' | 'target'> = {
      id: 'bgp:tls:transit:3356',
      target: { type: 'bgp', stubId: 'tls:transit:3356', site: 'tls', category: 'transit', latLng: null },
    }
    expect(matchAlarmToWanOutage(bgpAlarm, active)).toBe(bgpOutage)

    // Multi-CID link picks earliest startedAt
    const multiCidAlarm: Pick<MapAlarm, 'id' | 'target'> = {
      id: 'link:ory~fra2',
      target: {
        type: 'link',
        linkKey: 'ory~fra2',
        siteA: 'ory',
        siteZ: 'fra2',
        paths: [],
        requiredLayers: ['physical'],
        cids: ['CID-2', 'CID-1'],
      },
    }
    expect(matchAlarmToWanOutage(multiCidAlarm, active)).toBe(circuitEarlier)

    // IGP link match works regardless of edgeNodes order
    const igpAlarm: Pick<MapAlarm, 'id' | 'target'> = {
      id: 'link:lon~ams',
      target: {
        type: 'link',
        linkKey: 'lon~ams',
        siteA: 'lon',
        siteZ: 'ams',
        paths: [],
        requiredLayers: ['isis'],
        edgeNodes: ['lon-core-1', 'ams-core-1'],
      },
    }
    expect(matchAlarmToWanOutage(igpAlarm, active)).toBe(igpOutage)

    // Device alarm and unmatched link alarm return null
    const deviceAlarm: Pick<MapAlarm, 'id' | 'target'> = {
      id: 'device:ory-core-1',
      target: { type: 'device', device: 'ory-core-1', site: 'ory', latLng: null },
    }
    expect(matchAlarmToWanOutage(deviceAlarm, active)).toBeNull()

    const unmatchedLinkAlarm: Pick<MapAlarm, 'id' | 'target'> = {
      id: 'link:mad~zrh',
      target: {
        type: 'link',
        linkKey: 'mad~zrh',
        siteA: 'mad',
        siteZ: 'zrh',
        paths: [],
        requiredLayers: ['physical'],
        cids: ['CID-OTHER'],
      },
    }
    expect(matchAlarmToWanOutage(unmatchedLinkAlarm, active)).toBeNull()
  })

  it('test_wanAlarmCategory_classifiesLinkBgpAndDeviceTargets', () => {
    expect(
      wanAlarmCategory({
        target: {
          type: 'link',
          linkKey: 'ory~fra2',
          siteA: 'ory',
          siteZ: 'fra2',
          paths: [],
          requiredLayers: ['physical'],
        },
      }),
    ).toBe('backbone')

    expect(
      wanAlarmCategory({
        target: { type: 'bgp', stubId: 'tls:transit:3356', site: 'tls', category: 'transit', latLng: null },
      }),
    ).toBe('transit')

    expect(
      wanAlarmCategory({
        target: { type: 'bgp', stubId: 'fra2:ixp:DE-CIX', site: 'fra2', category: 'ixp', latLng: null },
      }),
    ).toBe('ixp')

    expect(
      wanAlarmCategory({
        target: { type: 'bgp', stubId: 'tls:pni:13335', site: 'tls', category: 'pni', latLng: null },
      }),
    ).toBe('pni')

    expect(
      wanAlarmCategory({
        target: { type: 'bgp', stubId: 'tls:scrub:64400', site: 'tls', category: 'scrub', latLng: null },
      }),
    ).toBe('scrub')

    expect(
      wanAlarmCategory({
        target: { type: 'device', device: 'ory-core-1', site: 'ory', latLng: null },
      }),
    ).toBeNull()
  })
})
