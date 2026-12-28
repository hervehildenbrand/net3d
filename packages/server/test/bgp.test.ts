import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildBgpMap,
  DEFAULT_SCRUB_ACTIVE_BPS,
  bgpPolicyFromEnv,
  isInternetBgpVrf,
  mergeNapalmBgpPrefixes,
  normalizeIpKey,
  selectInternetBgp,
  type RawBgpNeighborDTO,
  type RawBgpPeerGroupDTO,
} from '../src/bgp'
import { createNetstatexClient, type NetstatexClient } from '../src/netstatex'
import { buildApp } from '../src/app'
import { NapalmUnreachableError } from '../src/netbox'
import type { SoTClient } from '../src/sot/client'

afterEach(() => {
  vi.restoreAllMocks()
})

const ts = '2026-11-29T17:00:00Z'

describe('normalizeIpKey', () => {
  it.each([
    ['2001:DB8::1', '2001:db8::1'],
    ['2001:0db8:0:0::1', '2001:db8::1'],
    ['2001:db8::1/128', '2001:db8::1'],
    [' 192.0.2.1 ', '192.0.2.1'],
    ['192.0.2.1/32', '192.0.2.1'],
    ['', ''],
    ['Not An IP', 'not an ip'],
  ])('test_normalizeIpKey_%s_givesOneKey', (ip, key) => {
    expect(normalizeIpKey(ip)).toBe(key)
  })
})

function makeNeighbor(overrides: Partial<RawBgpNeighborDTO>): RawBgpNeighborDTO {
  return {
    device: 'tls-edge-1',
    network_instance: 'INET',
    neighbor_address: '203.0.113.250',
    peer_as: 51706,
    local_as: 65000,
    peer_type: 'EXTERNAL',
    peer_group: 'IPV4-FRANCE-IX',
    description: 'PEERING: AS51706 - FRANCE-IX ROUTE SERVER',
    session_state: 'ESTABLISHED',
    last_established: '2026-11-01T00:00:00Z',
    established_transitions: 1,
    afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 120 } },
    telemetry_state: 'LIVE',
    last_update: ts,
    ...overrides,
  }
}

function makeGroup(overrides: Partial<RawBgpPeerGroupDTO>): RawBgpPeerGroupDTO {
  return {
    device: 'tls-edge-1',
    network_instance: 'INET',
    peer_group: 'IPV4-FRANCE-IX',
    peer_type: 'EXTERNAL',
    peer_as: null,
    afi_safis: { IPV4_UNICAST: { received: 410424, accepted: 410424, installed: 90452, sent: 120 } },
    interfaces: ['et-0/0/1', 'irb', 'lo0', 'lsi'],
    telemetry_state: 'LIVE',
    last_update: ts,
    ...overrides,
  }
}

describe('server/bgp buildBgpMap', () => {
  const deviceSite = {
    'tls-edge-1': 'tls',
    'tls-edge-2': 'tls',
    'fra2-edge-1': 'fra2',
    'fra2-edge-2': 'fra2',
    'ams-edge-1': 'ams',
  }

  it('test_buildBgpMap_filtersInternalPrivateAndExcludedPeers_stripsNeighborIps', () => {
    const neighbors: RawBgpNeighborDTO[] = [
      makeNeighbor({ device: 'tls-edge-1', network_instance: 'DEFAULT', peer_type: 'INTERNAL', peer_as: 65000, peer_group: 'RR', description: 'TLS-RR-1' }),
      makeNeighbor({ device: 'tls-edge-1', network_instance: 'INET', peer_as: 64600, peer_group: 'FLOWSPEC', afi_safis: { IPV4_FLOW: { received: 0, accepted: 0, installed: 0, sent: 0 } } }),
      makeNeighbor({ device: 'tls-edge-1', network_instance: 'INET', peer_as: 64900, peer_group: 'FIREWALL-EDGE' }),
      makeNeighbor({ device: 'ams-edge-1', network_instance: 'INET', peer_as: 714, peer_group: 'MONITOR', description: 'MONITOR' }),
      makeNeighbor({ device: 'fra2-edge-1', network_instance: 'INET', peer_as: 16276, peer_group: 'IPV4-CUSTOMER-AS16276', description: 'CUSTOMER: AS16276 - ACME' }),
      makeNeighbor({ device: 'fra2-edge-1', network_instance: 'TENANT_HOSTING', peer_as: 16509, peer_group: 'TENANT_A', description: 'TENANT_A' }),
      // Valid external transit
      makeNeighbor({
        device: 'tls-edge-2',
        neighbor_address: '198.51.100.2',
        peer_as: 3356,
        peer_group: 'IPV4-AS3356-TRANSIT',
        description: 'TRANSIT: AS3356 - LUMEN TECHNOLOGIES',
        afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 120 } },
      }),
      makeNeighbor({
        device: 'tls-edge-2',
        neighbor_address: '2001:db8:1900::1',
        peer_as: 3356,
        peer_group: 'IPV6-AS3356-TRANSIT',
        description: 'TRANSIT: AS3356 - LUMEN TECHNOLOGIES',
        afi_safis: { IPV6_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } },
      }),
    ]
    const peerGroups: RawBgpPeerGroupDTO[] = [
      makeGroup({ device: 'tls-edge-2', peer_group: 'IPV4-AS3356-TRANSIT', peer_as: 3356, afi_safis: { IPV4_UNICAST: { received: 1, accepted: 1, installed: 1, sent: 120 } } }),
      makeGroup({ device: 'tls-edge-2', peer_group: 'IPV6-AS3356-TRANSIT', peer_as: 3356, afi_safis: { IPV6_UNICAST: { received: 240748, accepted: 240748, installed: 150, sent: 0 } } }),
    ]

    const res = buildBgpMap({
      neighbors,
      peerGroups,
      deviceSite,
      interfacesByDevice: {
        'tls-edge-2': {
          'et-0/0/1': { rxBps: 5_000_000_000, txBps: 2_000_000_000, capacityBps: 100_000_000_000, stale: false, description: 'EXT:ISP:LUMEN:100G' },
        },
      },
      policy: bgpPolicyFromEnv({ BGP_EXCLUDED_GROUPS: 'MONITOR,CUSTOMER-*' }),
      now: ts,
    })

    expect(res.stubs).toHaveLength(1)
    const lumen = res.stubs[0]!
    expect(lumen.site).toBe('tls')
    expect(lumen.category).toBe('transit')
    expect(lumen.label).toBe('Lumen · AS3356')
    expect(lumen.asn).toBe(3356)
    expect(lumen.ipv4).toEqual({ received: 1, installed: 1, sent: 120 })
    expect(lumen.ipv6).toEqual({ received: 240748, installed: 150, sent: 0 })
    expect(lumen.live?.rxBps).toBe(5_000_000_000)
    expect(lumen.interfaces).toEqual(['tls-edge-2:et-0/0/1'])
    // Single-peer groups (Transit/PNI/Scrub) fill In directly from the peer-group counter
    expect(lumen.sessions.find((s) => s.afi === 'ipv4')?.received).toBe(1)
    expect(lumen.sessions.find((s) => s.afi === 'ipv6')?.received).toBe(240748)
    // Privacy: no neighbor IPs anywhere in serialized output
    const json = JSON.stringify(res)
    expect(json).not.toContain('198.51.100.2')
    expect(json).not.toContain('2001:db8:1900::1')
  })

  it('test_buildBgpMap_groupsDeCixSubExchanges_keepsMaxSentAndSumsReceived', () => {
    const neighbors: RawBgpNeighborDTO[] = [
      makeNeighbor({ device: 'fra2-edge-2', peer_as: 13335, peer_group: 'IPV4-DE-CIX-FRA', description: 'PEERING: AS13335 - CLOUDFLARE', session_state: 'ESTABLISHED' }),
      makeNeighbor({ device: 'fra2-edge-2', neighbor_address: '203.0.113.103', peer_as: 714, peer_group: 'IPV4-DE-CIX-FRA', description: 'PEERING: AS714 - APPLE', session_state: 'ESTABLISHED' }),
      makeNeighbor({ device: 'fra2-edge-2', neighbor_address: '203.0.113.102', peer_as: 16509, peer_group: 'IPV4-DE-CIX-FRA', description: 'PEERING: AS16509 - AMAZON', session_state: 'ACTIVE' }),
      makeNeighbor({ device: 'fra2-edge-2', neighbor_address: '203.0.113.201', peer_as: 47228, peer_group: 'IPV4-DE-CIX-MUN', description: 'PEERING: AS47228 - DE-CIX ROUTE SERVER', session_state: 'ESTABLISHED' }),
      makeNeighbor({ device: 'fra2-edge-2', neighbor_address: '2001:db8::1', peer_as: 13335, peer_group: 'IPV6-DE-CIX-FRA', description: 'PEERING: AS13335 - CLOUDFLARE', session_state: 'ESTABLISHED', afi_safis: { IPV6_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } } }),
    ]
    const peerGroups: RawBgpPeerGroupDTO[] = [
      makeGroup({ device: 'fra2-edge-2', peer_group: 'IPV4-DE-CIX-FRA', afi_safis: { IPV4_UNICAST: { received: 700595, accepted: 700595, installed: 180063, sent: 120 } } }),
      makeGroup({ device: 'fra2-edge-2', peer_group: 'IPV4-DE-CIX-MUN', afi_safis: { IPV4_UNICAST: { received: 250918, accepted: 250918, installed: 5602, sent: 120 } } }),
      makeGroup({ device: 'fra2-edge-2', peer_group: 'IPV6-DE-CIX-FRA', afi_safis: { IPV6_UNICAST: { received: 200620, accepted: 200620, installed: 80331, sent: 0 } } }),
    ]

    const res = buildBgpMap({
      neighbors,
      peerGroups,
      deviceSite,
      interfacesByDevice: {
        'fra2-edge-2': {
          'et-0/0/1': { rxBps: 12_000_000_000, txBps: 8_000_000_000, capacityBps: 100_000_000_000, stale: false, description: 'EXT:IX:DE-CIX:100G' },
        },
      },
      now: ts,
    })

    expect(res.stubs).toHaveLength(1)
    const decix = res.stubs[0]!
    expect(decix.category).toBe('ixp')
    expect(decix.label).toBe('DE-CIX')
    expect(decix.exchanges.map((e) => e.name)).toEqual(['DE-CIX-FRA', 'DE-CIX-MUN'])
    // Received sums across sub-exchanges; sent takes max (same 120 prefixes advertised)
    expect(decix.ipv4).toEqual({ received: 700595 + 250918, installed: 180063 + 5602, sent: 120 })
    expect(decix.ipv6).toEqual({ received: 200620, installed: 80331, sent: 0 })
    expect(decix.sessionsUp).toBe(4)
    expect(decix.sessionsTotal).toBe(5)
    // Multi-peer UP sessions in DE-CIX-FRA remain null until NAPALM; DOWN session is 0; single-UP groups fill from peer-group
    expect(decix.sessions.find((s) => s.peerGroup === 'IPV4-DE-CIX-FRA' && s.asn === 13335)?.received).toBeNull()
    expect(decix.sessions.find((s) => s.peerGroup === 'IPV4-DE-CIX-FRA' && s.asn === 714)?.received).toBeNull()
    expect(decix.sessions.find((s) => s.peerGroup === 'IPV4-DE-CIX-FRA' && s.asn === 16509)?.received).toBe(0)
    expect(decix.sessions.find((s) => s.peerGroup === 'IPV4-DE-CIX-MUN')?.received).toBe(250918)
    expect(decix.live?.rxBps).toBe(12_000_000_000)
  })

  it('test_buildBgpMap_scrubLink_standbyAtZeroAndActiveOnTrafficOrPrefixes', () => {
    const scrubNeighbor = makeNeighbor({
      device: 'tls-edge-1',
      network_instance: 'VRF_SCRUB',
      neighbor_address: '198.51.100.57',
      peer_as: 64400,
      peer_group: 'IPV4-SCRUB-AS64400',
      description: 'TRANSIT: AS64400 - SCRUB-NET',
      afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } },
    })
    const scrubGroup = makeGroup({
      device: 'tls-edge-1',
      network_instance: 'VRF_SCRUB',
      peer_group: 'IPV4-SCRUB-AS64400',
      peer_as: 64400,
      afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } },
      interfaces: ['lo0', 'lsi', 'xe-0/1/7'],
    })

    // Standby (0 bps, 0 prefixes)
    const idle = buildBgpMap({
      neighbors: [scrubNeighbor],
      peerGroups: [scrubGroup],
      deviceSite,
      interfacesByDevice: {
        'tls-edge-1': {
          'xe-0/1/7': { rxBps: 0, txBps: 0, capacityBps: 10_000_000_000, stale: false, description: 'EXT:ISP:SCRUB-NET' },
        },
      },
      now: ts,
    })
    expect(idle.stubs[0]!.category).toBe('scrub')
    expect(idle.stubs[0]!.scrubActive).toBe(false)
    expect(idle.scrubActiveCount).toBe(0)
    expect(idle.stubs[0]!.interfaces).toEqual(['tls-edge-1:xe-0/1/7'])

    // Active DDoS traffic (>= DEFAULT_SCRUB_ACTIVE_BPS)
    const activeTraffic = buildBgpMap({
      neighbors: [scrubNeighbor],
      peerGroups: [scrubGroup],
      deviceSite,
      interfacesByDevice: {
        'tls-edge-1': {
          'xe-0/1/7': { rxBps: DEFAULT_SCRUB_ACTIVE_BPS * 50, txBps: 0, capacityBps: 10_000_000_000, stale: false, description: 'EXT:ISP:SCRUB-NET' },
        },
      },
      now: ts,
    })
    expect(activeTraffic.stubs[0]!.scrubActive).toBe(true)
    expect(activeTraffic.scrubActiveCount).toBe(1)

    // Active DDoS via BGP prefix announcement even before traffic ramps
    const activePrefix = buildBgpMap({
      neighbors: [scrubNeighbor],
      peerGroups: [{ ...scrubGroup, afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 2 } } }],
      deviceSite,
      interfacesByDevice: {
        'tls-edge-1': {
          'xe-0/1/7': { rxBps: 0, txBps: 0, capacityBps: 10_000_000_000, stale: false, description: 'EXT:ISP:SCRUB-NET' },
        },
      },
      now: ts,
    })
    expect(activePrefix.stubs[0]!.scrubActive).toBe(true)
    expect(activePrefix.scrubActiveCount).toBe(1)
  })

  it('test_buildBgpMap_classifiesPniAndTeliaAliasInterface', () => {
    const res = buildBgpMap({
      neighbors: [
        makeNeighbor({ device: 'fra2-edge-1', peer_as: 13335, peer_group: 'IPV4-PEER-AS13335', description: 'PEERING: AS13335 - CLOUDFLARE' }),
        makeNeighbor({ device: 'ams-edge-1', peer_as: 1299, peer_group: 'IPV4-AS1299-TRANSIT', description: 'TRANSIT: AS1299 - ARELION SWEDEN' }),
      ],
      peerGroups: [
        makeGroup({ device: 'fra2-edge-1', peer_group: 'IPV4-PEER-AS13335', peer_as: 13335, afi_safis: { IPV4_UNICAST: { received: 200, accepted: 200, installed: 40, sent: 10 } } }),
        makeGroup({ device: 'ams-edge-1', peer_group: 'IPV4-AS1299-TRANSIT', peer_as: 1299, afi_safis: { IPV4_UNICAST: { received: 1, accepted: 1, installed: 0, sent: 120 } } }),
      ],
      deviceSite,
      interfacesByDevice: {
        'fra2-edge-1': {
          'xe-0/1/5': { rxBps: 500_000_000, txBps: 400_000_000, capacityBps: 10_000_000_000, stale: false, description: 'EXT:PNI:CLOUDFLARE-FRA' },
        },
        'ams-edge-1': {
          'et-0/0/1': { rxBps: 9_000_000_000, txBps: 3_000_000_000, capacityBps: 100_000_000_000, stale: false, description: 'EXT:ISP:TELIA' },
        },
      },
      now: ts,
    })

    const pni = res.stubs.find((s) => s.category === 'pni')
    const arelion = res.stubs.find((s) => s.asn === 1299)
    expect(pni?.label).toBe('Cloudflare · AS13335')
    expect(pni?.interfaces).toEqual(['fra2-edge-1:xe-0/1/5'])
    expect(pni?.links).toEqual([
      {
        router: 'fra2-edge-1',
        interface: 'xe-0/1/5',
        description: 'EXT:PNI:CLOUDFLARE-FRA',
        operState: null,
        adminState: null,
        capacityBps: 10_000_000_000,
        rxBps: 500_000_000,
        txBps: 400_000_000,
        stale: false,
      },
    ])
    expect(arelion?.label).toBe('Arelion · AS1299')
    expect(arelion?.interfaces).toEqual(['ams-edge-1:et-0/0/1'])
    expect(arelion?.links[0]?.description).toBe('EXT:ISP:TELIA')
    expect(arelion?.links[0]?.capacityBps).toBe(100_000_000_000)
  })

  it('test_buildBgpMap_projectsNotificationsQueuesAndHoldTimeWithoutLeakingNeighborIp', () => {
    const res = buildBgpMap({
      neighbors: [
        makeNeighbor({
          device: 'tls-edge-2',
          neighbor_address: '198.51.100.99',
          peer_as: 3356,
          peer_group: 'IPV4-AS3356-TRANSIT',
          description: 'TRANSIT: AS3356 - LUMEN',
          notifications_received: 2,
          notifications_sent: 1,
          last_notification_error_code_received: 'CEASE',
          last_notification_error_subcode_received: 'ADMINISTRATIVE_RESET',
          last_notification_time_received: '2026-11-30T08:15:00Z',
          last_notification_error_code_sent: 'HOLD_TIMER_EXPIRED',
          last_notification_error_subcode_sent: 'UNSPECIFIC',
          last_notification_time_sent: '2026-11-29T07:00:00Z',
          queue_input: 4,
          queue_output: 12,
          negotiated_hold_time: 90,
          afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 120 } },
        }),
      ],
      peerGroups: [
        makeGroup({
          device: 'tls-edge-2',
          peer_group: 'IPV4-AS3356-TRANSIT',
          peer_as: 3356,
          afi_safis: { IPV4_UNICAST: { received: 950_000, accepted: 948_000, installed: 948_000, sent: 120 } },
        }),
      ],
      deviceSite,
      interfacesByDevice: {},
      now: ts,
    })

    const session = res.stubs[0]?.sessions[0]
    expect(session).toMatchObject({
      router: 'tls-edge-2',
      asn: 3356,
      notificationsReceived: 2,
      notificationsSent: 1,
      lastNotificationErrorCodeReceived: 'CEASE',
      lastNotificationErrorSubcodeReceived: 'ADMINISTRATIVE_RESET',
      lastNotificationTimeReceived: '2026-11-30T08:15:00Z',
      lastNotificationErrorCodeSent: 'HOLD_TIMER_EXPIRED',
      lastNotificationErrorSubcodeSent: 'UNSPECIFIC',
      lastNotificationTimeSent: '2026-11-29T07:00:00Z',
      queueInput: 4,
      queueOutput: 12,
      negotiatedHoldTime: 90,
    })
    const json = JSON.stringify(res)
    expect(json).not.toContain('198.51.100.99')
    expect(json).not.toContain('neighbor_address')
  })

  describe('a peer and its ports', () => {
    const portsOf = (asn: number, descriptions: string[], group = `IPV4-AS${asn}-TRANSIT`) => {
      const ports = descriptions.map((description, i) => [
        `et-0/0/${i}`, { rxBps: 1, txBps: 1, capacityBps: 1e11, stale: false, description },
      ])
      const { stubs } = buildBgpMap({
        neighbors: [makeNeighbor({ peer_as: asn, peer_group: group, description: `TRANSIT: AS${asn} - SOMEONE` })],
        peerGroups: [], deviceSite, interfacesByDevice: { 'tls-edge-1': Object.fromEntries(ports) }, now: ts,
      })
      return stubs[0]!.links.map((l) => l.description)
    }

    it('test_matchInterfaces_asNumber_isMatchedWhole', () => {
      const mine = ['EXT:ISP:AS174-COGENT', 'EXT:ISP:COGENT:AS174', 'EXT:ISP:174:LAG', 'EXT:ISP:ASN174-X', 'EXT:ISP:174GLOBAL']
      const others = ['EXT:ISP:AS1741-SWISSCOM', 'EXT:ISP:1741', 'EXT:ISP:OTHER:CID-9174', 'EXT:ISP:AS21740', 'EXT:ISP:ASN1741']
      expect(portsOf(174, [...others, ...mine])).toEqual(mine)
    })

    it('test_matchInterfaces_asNumberLikeASpeed_doesNotMatchTheSpeed', () => {
      const speeds = ['EXT:ISP:OTHER:100G', 'EXT:ISP:OTHER:100GE', 'EXT:ISP:100GBPS:OTHER']
      expect(portsOf(100, [...speeds, 'EXT:ISP:AS100:100G'])).toEqual(['EXT:ISP:AS100:100G'])
    })

    it('test_matchInterfaces_plainDescription_matchesByNameOrAsn', () => {
      expect(portsOf(3356, ['Lumen 100G to Paris', 'uplink AS3356', 'AS33561 other', 'spare port'])).toEqual([
        'Lumen 100G to Paris', 'uplink AS3356',
      ])
      expect(portsOf(51706, ['France-IX port 1', 'FRANCE-IXX'], 'IPV4-FRANCE-IX')).toEqual(['France-IX port 1'])
      expect(portsOf(13335, ['Cloudflare PNI', 'core link'], 'IPV4-PNI-AS13335')).toEqual(['Cloudflare PNI'])
    })

    it('test_buildBgpMap_exchangeLabelAndPorts_listedAndUnlistedExchange', () => {
      const exchange = (group: string, descriptions: string[]) => {
        const ports = descriptions.map((description, i) => [
          `et-0/0/${i}`, { rxBps: 1, txBps: 1, capacityBps: 1e11, stale: false, description },
        ])
        const { stubs } = buildBgpMap({
          neighbors: [makeNeighbor({ peer_group: group })], peerGroups: [], deviceSite, now: ts,
          interfacesByDevice: { 'tls-edge-1': Object.fromEntries(ports) },
        })
        return [stubs[0]!.label, stubs[0]!.links.map((l) => l.description)]
      }
      expect(exchange('IPV4-IX-BR', ['IX: IX.br Sao Paulo', 'IX: OTHER'])).toEqual(['IX.br', ['IX: IX.br Sao Paulo']])
      // An exchange the tables do not know keeps its group name, and its port is still found by it
      expect(exchange('IPV4-SOME-IX', ['IX: SOME-IX 100G', 'IX: OTHER'])).toEqual(['SOME-IX', ['IX: SOME-IX 100G']])
    })

    it('test_matchInterfaces_unlistedCarrier_matchesByNameAndAsn', () => {
      const { stubs } = buildBgpMap({
        neighbors: [makeNeighbor({ peer_as: 400000, peer_group: 'IPV4-AS400000-TRANSIT', description: 'TRANSIT: AS400000 - SOMECARRIER' })],
        peerGroups: [], deviceSite, now: ts,
        interfacesByDevice: { 'tls-edge-1': Object.fromEntries(['TRANSIT: SOMECARRIER', 'TRANSIT: AS400000', 'TRANSIT: OTHER'].map(
          (description, i) => [`et-0/0/${i}`, { rxBps: 1, txBps: 1, capacityBps: 1e11, stale: false, description }])) },
      })
      expect(stubs[0]!.label).toBe('SOMECARRIER · AS400000')
      expect(stubs[0]!.links.map((l) => l.description)).toEqual(['TRANSIT: SOMECARRIER', 'TRANSIT: AS400000'])
    })

    it('test_matchInterfaces_taggedPortExists_plainMentionsAreIgnored', () => {
      expect(portsOf(3356, ['TRANSIT:LUMEN:100G', 'backbone to FRA over Lumen fibre'])).toEqual(['TRANSIT:LUMEN:100G'])
    })

    it('test_matchInterfaces_portTaggedForAnotherCategory_isSkipped', () => {
      expect(portsOf(3356, ['PNI: Lumen 10G', 'NET:IX:LUMEN', 'EXT:ISP:LUMEN'])).toEqual(['EXT:ISP:LUMEN'])
      expect(portsOf(3356, ['PNI: Lumen 10G'])).toEqual([])
    })

    it('test_matchInterfaces_nameInsideAnotherWord_isNotAMatch', () => {
      expect(portsOf(2914, ['CUST IDENTTITY LTD', 'NTT GIN'])).toEqual(['NTT GIN'])
    })

    it('test_matchInterfaces_aliasNumber_isMatchedWhole', () => {
      const arelion = { peer_as: 1299, peer_group: 'IPV4-AS1299-TRANSIT', description: 'TRANSIT: AS1299 - ARELION' }
      const port = (description: string) => ({ rxBps: 1, txBps: 1, capacityBps: 1e11, stale: false, description })
      const { stubs } = buildBgpMap({
        neighbors: [makeNeighbor(arelion)], peerGroups: [], deviceSite, now: ts,
        interfacesByDevice: { 'tls-edge-1': { a: port('EXT:ISP:AS12990'), b: port('EXT:ISP:TELIA:100G') } },
      })
      expect(stubs[0]!.interfaces).toEqual(['tls-edge-1:b'])
    })
  })

  describe('prefix counts without a peer-group record', () => {
    const counts = (received: number | null, installed: number | null, sent: number | null) =>
      ({ received, accepted: received, installed, sent }) as RawBgpNeighborDTO['afi_safis'][string]
    const build = (neighbors: Partial<RawBgpNeighborDTO>[], peerGroups: RawBgpPeerGroupDTO[] = []) =>
      buildBgpMap({ neighbors: neighbors.map(makeNeighbor), peerGroups, deviceSite, interfacesByDevice: {}, now: ts }).stubs[0]!

    it('test_buildBgpMap_noGroupRecord_sumsTheSessionsPerAddressFamily', () => {
      const stub = build([
        { afi_safis: { IPV4_UNICAST: counts(900, 400, 120), IPV6_UNICAST: counts(70, 30, 12) } },
        { afi_safis: { IPV4_UNICAST: counts(100, null, 120) } },
        { afi_safis: { IPV4_UNICAST: counts(null, null, null) } },
        { afi_safis: { IPV4_UNICAST: counts(5_000, 5_000, 120) }, session_state: 'ACTIVE' }, // left over from before it went down
      ])
      // the same prefixes are sent to every peer, as in the group records
      expect(stub.ipv4).toEqual({ received: 1_000, installed: 400, sent: 120 })
      expect(stub.ipv6).toEqual({ received: 70, installed: 30, sent: 12 })
      expect(stub.exchanges[0]).toMatchObject({ ipv4: { received: 1_000 }, ipv6: { received: 70 } })
    })

    it('test_buildBgpMap_groupRecordExists_itsCountsWin', () => {
      const stub = build([{ afi_safis: { IPV4_UNICAST: counts(900, 400, 120) } }], [makeGroup({})])
      expect(stub.ipv4).toEqual({ received: 410424, installed: 90452, sent: 120 })
    })

    it('test_buildBgpMap_junosSessionsAllReportZero_countStaysUnknown', () => {
      const zero = { afi_safis: { IPV4_UNICAST: counts(0, 0, 120) } }
      expect(build([zero, zero]).ipv4).toEqual({ received: null, installed: null, sent: 120 })
      expect(build([{ ...zero, session_state: 'IDLE' }]).ipv4).toBeNull()
    })

    it('test_buildBgpMap_scrubSeenOnlyByItsSessions_isActive', () => {
      const stub = build([{
        network_instance: 'VRF_SCRUB', peer_as: 64400, peer_group: 'IPV4-SCRUB', description: 'SCRUB: AS64400 - CLEAN',
        afi_safis: { IPV4_UNICAST: counts(0, 0, 3) },
      }])
      expect(stub).toMatchObject({ category: 'scrub', scrubActive: true })
    })
  })

  it('test_isInternetBgpVrf_matchesDefaultInetAndScrub_rejectsTenants', () => {
    expect(isInternetBgpVrf('INET')).toBe(true)
    expect(isInternetBgpVrf(' inet ')).toBe(true)
    expect(isInternetBgpVrf('VRF_SCRUB')).toBe(true)
    expect(isInternetBgpVrf('scrub_vrf')).toBe(true)
    expect(isInternetBgpVrf('default')).toBe(true)
    expect(isInternetBgpVrf('DEFAULT')).toBe(true)
    expect(isInternetBgpVrf('global')).toBe(true)
    expect(isInternetBgpVrf('VRF_TENANT_ALPHA')).toBe(false)
    expect(isInternetBgpVrf('TENANT_HOSTING')).toBe(false)
    expect(isInternetBgpVrf('')).toBe(false)
  })

  it('test_bgpPolicyFromEnv_unsetOrBlank_isUndefined', () => {
    expect(bgpPolicyFromEnv({})).toBeUndefined()
    expect(bgpPolicyFromEnv({ BGP_INTERNET_VRFS: ' ', BGP_EXCLUDED_GROUPS: '', BGP_EXCLUDED_ASNS: ',' })).toBeUndefined()
  })

  it('test_bgpPolicyFromEnv_vrfsSet_replaceTheDefaultList', () => {
    const policy = bgpPolicyFromEnv({ BGP_INTERNET_VRFS: 'edge, *SCRUB*' })
    expect(isInternetBgpVrf('EDGE', policy)).toBe(true)
    expect(isInternetBgpVrf('VRF_SCRUB', policy)).toBe(true)
    expect(isInternetBgpVrf('default', policy)).toBe(false)
    expect(isInternetBgpVrf('edge2', policy)).toBe(false)
  })

  it('test_bgpPolicyFromEnv_badAsn_throwsNamingTheVariable', () => {
    expect(() => bgpPolicyFromEnv({ BGP_EXCLUDED_ASNS: '64500,oops' })).toThrow(/BGP_EXCLUDED_ASNS/)
  })

  it('test_buildBgpMap_defaultVrf_transitAppearsAndInternalOrPrivatePeersDoNot', () => {
    const map = buildBgpMap({
      neighbors: [
        makeNeighbor({ network_instance: 'DEFAULT', peer_as: 3356, peer_group: 'TRANSIT', description: 'TRANSIT: AS3356 - LUMEN' }),
        makeNeighbor({ network_instance: 'DEFAULT', peer_as: 2914, local_as: 2914, peer_type: null, peer_group: 'IBGP' }),
        makeNeighbor({ network_instance: 'DEFAULT', peer_as: 65001, peer_group: 'UNDERLAY' }),
      ],
      peerGroups: [], deviceSite, interfacesByDevice: {}, now: ts,
    })
    expect(map.stubs.map((s) => s.label)).toEqual(['Lumen · AS3356'])
  })

  it('test_buildBgpMap_excludedGroupsAndAsns_dropMatchingPeersOnly', () => {
    const neighbors = [
      makeNeighbor({ peer_as: 3356, peer_group: 'IPV4-AS3356-TRANSIT', description: 'TRANSIT: AS3356 - LUMEN' }),
      makeNeighbor({ peer_as: 13335, peer_group: 'IPV4-CUSTOMER-ACME', description: 'CUSTOMER: ACME' }),
      makeNeighbor({ peer_as: 714, peer_group: 'IPV4-PEER-MONITOR', description: 'MONITOR' }),
    ]
    const base = { neighbors, peerGroups: [], deviceSite, interfacesByDevice: {}, now: ts }
    expect(buildBgpMap(base).stubs).toHaveLength(3)
    const policy = bgpPolicyFromEnv({ BGP_EXCLUDED_GROUPS: 'customer-*', BGP_EXCLUDED_ASNS: 'AS714' })
    expect(buildBgpMap({ ...base, policy }).stubs.map((s) => s.asn)).toEqual([3356])
  })

  it('test_selectInternetBgp_fabricSwitchInDefaultVrf_isNotSelected', () => {
    const picked = selectInternetBgp({
      neighbors: [
        makeNeighbor({ peer_as: 3356, network_instance: 'DEFAULT', peer_group: 'TRANSIT' }),
        makeNeighbor({ device: 'leaf-1', peer_as: 65001, network_instance: 'DEFAULT', peer_group: 'UNDERLAY' }),
      ],
      peerGroups: [
        makeGroup({ network_instance: 'DEFAULT', peer_group: 'TRANSIT' }),
        makeGroup({ device: 'leaf-1', network_instance: 'DEFAULT', peer_group: 'UNDERLAY' }),
      ],
    })
    expect(picked.neighbors.map((n) => n.peer_as)).toEqual([3356])
    expect(picked.peerGroups.map((g) => g.peer_group)).toEqual(['TRANSIT'])
  })
})

describe('createNetstatexClient bgp()', () => {
  it('test_netstatexClient_bgp_404ReturnsEmptyGracefully', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 404 }))
    const client = createNetstatexClient('http://nsx:8090')
    await expect(client.bgp()).resolves.toEqual({ neighbors: [], peerGroups: [] })
  })

  it('test_netstatexClient_bgp_fetchesNeighborsAndPeerGroups', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.endsWith('/bgp/neighbors')) return Response.json([makeNeighbor({})])
      if (u.endsWith('/bgp/peer-groups')) return Response.json([makeGroup({})])
      return Response.json({}, { status: 404 })
    })
    const client = createNetstatexClient('http://nsx:8090')
    const out = await client.bgp()
    expect(out.neighbors).toHaveLength(1)
    expect(out.peerGroups).toHaveLength(1)
  })
})

describe('GET /api/telemetry/bgp', () => {
  function fakeSoT(): SoTClient {
    return {
      getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: false }),
      getSites: async () => [
        { id: '1', name: 'tls', latitude: 48.86, longitude: 2.35, region: 'Paris', status: 'active', physicalAddress: null, facility: null, role: 'pop', rackCount: 1, deviceCount: 1, hasActiveDevices: null },
      ],
      getSiteRacks: async () => [
        {
          id: 'r1',
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: 'd1',
              name: 'tls-edge-1',
              position: 1,
              face: 'front',
              roleName: 'Core',
              roleColor: '3b82f6',
              uHeight: 1,
              model: 'MX204',
              manufacturer: 'Juniper',
              isFullDepth: true,
              status: 'active',
              serial: null,
              assetTag: null,
              description: null,
              platform: 'junos',
              primaryIp: null,
              oobIp: null,
            },
          ],
        },
      ],
      getSiteCables: async () => [],
      getSitePower: async () => ({ panels: [], feeds: [] }),
      getCircuits: async () => [],
      napalm: async () => ({}),
    }
  }

  it('test_bgpRoute_withoutNetstatex_returns404', async () => {
    const app = await buildApp({ netbox: fakeSoT() })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/bgp' })
    expect(res.statusCode).toBe(404)
    await app.close()
  })

  it('test_bgpRoute_warmCache_returnsBgpStubsAndStripsIps', async () => {
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['tls-edge-1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({
        'et-0/0/1': { rxBps: 4_000_000_000, txBps: 1_000_000_000, capacityBps: 100_000_000_000, stale: false, description: 'EXT:IX:FRANCE-IX:100G' },
        'xe-0/1/7': { rxBps: 2_500_000_000, txBps: 0, capacityBps: 10_000_000_000, stale: false, description: 'EXT:ISP:SCRUB-NET' },
      }),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          makeNeighbor({}),
          makeNeighbor({
            network_instance: 'VRF_SCRUB',
            neighbor_address: '198.51.100.57',
            peer_as: 64400,
            peer_group: 'IPV4-SCRUB-AS64400',
            description: 'TRANSIT: AS64400 - SCRUB-NET',
            afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } },
          }),
        ],
        peerGroups: [
          makeGroup({}),
          makeGroup({
            network_instance: 'VRF_SCRUB',
            peer_group: 'IPV4-SCRUB-AS64400',
            peer_as: 64400,
            afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } },
            interfaces: ['lo0', 'xe-0/1/7'],
          }),
        ],
      }),
    }
    const app = await buildApp({ netbox: fakeSoT(), netstatex })
    // Warm sites + site detail cache
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/tls' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/bgp' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.stubs).toHaveLength(2)
    expect(body.scrubActiveCount).toBe(1)
    expect(res.body).not.toContain('203.0.113.250')
    expect(res.body).not.toContain('198.51.100.57')
    await app.close()
  })

  it('test_bgpRoute_collectorError_returns503', async () => {
    const netstatex: NetstatexClient = {
      deviceNames: async () => [],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({}),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => {
        throw new Error('collector down')
      },
    }
    const app = await buildApp({ netbox: fakeSoT(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    const res = await app.inject({ method: 'GET', url: '/api/telemetry/bgp' })
    expect(res.statusCode).toBe(503)
    await app.close()
  })

  it('test_bgpRoute_coldSiteCache_fallsBackToHostnameSitePrefix', async () => {
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['tls-edge-1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({
        'et-0/0/1': { rxBps: 1_000_000_000, txBps: 500_000_000, capacityBps: 100_000_000_000, stale: false, description: 'EXT:IX:FRANCE-IX:100G' },
      }),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [makeNeighbor({})],
        peerGroups: [makeGroup({})],
      }),
    }
    const app = await buildApp({ netbox: fakeSoT(), netstatex })
    // Warm ONLY /api/sites (NOT /api/sites/tls) — simulates cold boot before prewarm reaches 'tls'
    await app.inject({ method: 'GET', url: '/api/sites' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/bgp' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.stubs).toHaveLength(1)
    expect(body.stubs[0].site).toBe('tls')
    expect(body.stubs[0].interfaces).toEqual(['tls-edge-1:et-0/0/1'])
    await app.close()
  })

  it('test_bgpRoute_isolatesExternalFanOut_neverQueriesFabricSwitches', async () => {
    const aristaSwitches = Array.from({ length: 50 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0')
      return idx < 40 ? `tls-lf30${n}` : `tls-bl30${n}`
    })
    const makeSoTDevice = (id: string, name: string, isArista: boolean) => ({
      id,
      name,
      position: 1,
      face: 'front' as const,
      roleName: isArista ? (name.includes('blf') ? 'switch_border_leaf' : 'switch_leaf') : 'Core',
      roleColor: '3b82f6',
      uHeight: 1,
      model: isArista ? 'DCS-7050SX3' : 'MX204',
      manufacturer: isArista ? 'Arista' : 'Juniper',
      isFullDepth: true,
      status: 'active',
      serial: null,
      assetTag: null,
      description: null,
      platform: isArista ? 'arista_eos' : 'junos',
      primaryIp: null,
      oobIp: null,
    })

    const sot: SoTClient = {
      ...fakeSoT(),
      getSiteRacks: async () => [
        {
          id: 'r1',
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            makeSoTDevice('d1', 'tls-edge-1', false),
            makeSoTDevice('d2', 'tls-edge-2', false),
            ...aristaSwitches.map((name, idx) => makeSoTDevice(`sw-${idx + 1}`, name, true)),
          ],
        },
      ],
    }

    const fabricNeighbors: RawBgpNeighborDTO[] = aristaSwitches.flatMap((sw, idx) => [
      makeNeighbor({
        device: sw,
        network_instance: 'default',
        neighbor_address: `198.51.100.${(idx % 200) + 1}`,
        peer_as: 65100,
        peer_type: 'INTERNAL',
        peer_group: 'EVPN-OVERLAY-PEERS',
        description: 'SPINE EVPN OVERLAY',
        afi_safis: { L2VPN_EVPN: { received: 500, accepted: 500, installed: 500, sent: 120 } },
      }),
      makeNeighbor({
        device: sw,
        network_instance: 'VRF_TENANT_ALPHA',
        neighbor_address: `203.0.113.${(idx % 200) + 1}`,
        peer_as: 65200 + idx,
        peer_type: 'EXTERNAL',
        peer_group: 'TENANT-ALPHA-PEERS',
        description: 'TENANT PEER',
        afi_safis: { IPV4_UNICAST: { received: 25, accepted: 25, installed: 25, sent: 10 } },
      }),
    ])
    const fabricPeerGroups: RawBgpPeerGroupDTO[] = aristaSwitches.flatMap((sw) => [
      makeGroup({
        device: sw,
        network_instance: 'default',
        peer_group: 'EVPN-OVERLAY-PEERS',
        peer_type: 'INTERNAL',
        peer_as: 65100,
        afi_safis: { L2VPN_EVPN: { received: 500, accepted: 500, installed: 500, sent: 120 } },
        interfaces: ['Ethernet49/1'],
      }),
      makeGroup({
        device: sw,
        network_instance: 'VRF_TENANT_ALPHA',
        peer_group: 'TENANT-ALPHA-PEERS',
        peer_type: 'EXTERNAL',
        peer_as: null,
        afi_safis: { IPV4_UNICAST: { received: 25, accepted: 25, installed: 25, sent: 10 } },
        interfaces: ['Vlan100'],
      }),
    ])

    const interfaceSnapshotsSpy = vi.fn(async (device: string) => ({
      'et-0/0/1': {
        rxBps: device === 'tls-edge-1' ? 3_000_000_000 : 1_000_000_000,
        txBps: 500_000_000,
        capacityBps: 100_000_000_000,
        stale: false,
        description: 'EXT:IX:FRANCE-IX:100G',
      },
    }))
    const opticsSpy = vi.fn(async (_device: string) => ({}))

    const netstatex: NetstatexClient = {
      deviceNames: async () => ['tls-edge-1', 'tls-edge-2', ...aristaSwitches],
      interfaces: async () => ({}),
      interfaceSnapshots: interfaceSnapshotsSpy,
      optics: opticsSpy,
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          makeNeighbor({ device: 'tls-edge-1', network_instance: 'INET' }),
          makeNeighbor({
            device: 'tls-edge-1',
            network_instance: 'default',
            neighbor_address: '192.0.2.10',
            peer_as: 65000,
            peer_type: 'INTERNAL',
            peer_group: 'RR',
            description: 'INTERNAL RR',
          }),
          makeNeighbor({
            device: 'tls-edge-2',
            network_instance: 'INET',
            neighbor_address: '192.0.2.2',
            peer_as: 3356,
            peer_group: 'IPV4-AS3356-TRANSIT',
            description: 'TRANSIT: AS3356 - LUMEN',
          }),
          ...fabricNeighbors,
        ],
        peerGroups: [
          makeGroup({ device: 'tls-edge-1', network_instance: 'INET' }),
          makeGroup({
            device: 'tls-edge-2',
            network_instance: 'INET',
            peer_group: 'IPV4-AS3356-TRANSIT',
            peer_as: 3356,
            afi_safis: { IPV4_UNICAST: { received: 900_000, accepted: 900_000, installed: 900_000, sent: 120 } },
          }),
          ...fabricPeerGroups,
        ],
      }),
    }

    const app = await buildApp({ netbox: sot, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/tls' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/bgp' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.stubs).toHaveLength(2)

    expect(interfaceSnapshotsSpy).toHaveBeenCalledTimes(2)
    expect(interfaceSnapshotsSpy.mock.calls.map((c) => c[0]).sort()).toEqual(['tls-edge-1', 'tls-edge-2'])
    expect(opticsSpy).toHaveBeenCalledTimes(2)
    expect(opticsSpy.mock.calls.map((c) => c[0]).sort()).toEqual(['tls-edge-1', 'tls-edge-2'])
    for (const sw of aristaSwitches) {
      expect(interfaceSnapshotsSpy).not.toHaveBeenCalledWith(sw)
      expect(opticsSpy).not.toHaveBeenCalledWith(sw)
    }

    await app.close()
  })

  it('test_mergeNapalmBgpPrefixes_canonicalIps_unwrapsPluginEnvelopeAndHandlesMinusOne', () => {
    const neighbors: RawBgpNeighborDTO[] = [
      makeNeighbor({
        device: 'fra2-edge-2',
        neighbor_address: '203.0.113.110',
        peer_as: 13335,
        peer_group: 'IPV4-DE-CIX-FRA',
        description: 'PEERING: AS13335 - CLOUDFLARE',
      }),
      makeNeighbor({
        device: 'fra2-edge-2',
        neighbor_address: '2001:0DB8:0054:0000:0000:0000:0000:0063',
        peer_as: 714,
        peer_group: 'IPV6-DE-CIX-FRA',
        description: 'PEERING: AS714 - APPLE',
        afi_safis: { IPV6_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } },
      }),
      makeNeighbor({
        device: 'fra2-edge-2',
        neighbor_address: '203.0.113.199',
        peer_as: 3209,
        peer_group: 'IPV4-DE-CIX-FRA',
        description: 'PEERING: AS3209 - VODAFONE',
        session_state: 'CONNECT',
      }),
      makeNeighbor({
        device: 'fra2-edge-2',
        neighbor_address: '203.0.113.177',
        peer_as: 9999,
        peer_group: 'IPV4-DE-CIX-FRA',
        description: 'PEERING: AS9999 - UNMATCHED',
      }),
    ]

    const napalmByRouter = {
      'fra2-edge-2': {
        get_bgp_neighbors: {
          INET: {
            router_id: '10.0.0.1',
            peers: {
              '203.0.113.110': {
                is_up: true,
                address_family: {
                  ipv4: { received_prefixes: 3500, accepted_prefixes: 3499, sent_prefixes: 120 },
                  ipv6: { received_prefixes: -1, accepted_prefixes: -1, sent_prefixes: -1 },
                },
              },
              '2001:db8:54::63': {
                is_up: true,
                address_family: {
                  ipv4: { received_prefixes: -1, accepted_prefixes: -1, sent_prefixes: -1 },
                  ipv6: { received_prefixes: 386, accepted_prefixes: 386, sent_prefixes: 0 },
                },
              },
              '203.0.113.199': {
                is_up: false,
                address_family: {
                  ipv4: { received_prefixes: -1, accepted_prefixes: -1, sent_prefixes: -1 },
                },
              },
            },
          },
        },
      },
    }

    const enriched = mergeNapalmBgpPrefixes(neighbors, napalmByRouter)
    // Does not mutate input
    expect(neighbors[0]!.afi_safis.IPV4_UNICAST?.received).toBe(0)
    expect(enriched[0]!.afi_safis.IPV4_UNICAST?.received).toBe(3500)
    expect(enriched[0]!.afi_safis.IPV4_UNICAST?.accepted).toBe(3499)
    // Canonical IPv6 matched
    expect(enriched[1]!.afi_safis.IPV6_UNICAST?.received).toBe(386)
    // Down peer with -1 stays 0 (not -1)
    expect(enriched[2]!.afi_safis.IPV4_UNICAST?.received).toBe(0)
    // Unmatched ESTABLISHED peer on NAPALM-queried router becomes null (not misleading 0)
    expect(enriched[3]!.afi_safis.IPV4_UNICAST?.received).toBeNull()
  })

  it('test_bgpStubSessionsRoute_enrichesMultiPeerIxpViaNapalm_cachesAndStripsIps', async () => {
    const napalmSpy = vi.fn(async (_deviceId: string, method: string) => {
      expect(method).toBe('get_bgp_neighbors')
      return {
        get_bgp_neighbors: {
          INET: {
            router_id: '198.51.100.1',
            peers: {
              '203.0.113.250': {
                is_up: true,
                address_family: {
                  ipv4: { received_prefixes: 420_100, accepted_prefixes: 420_000, sent_prefixes: 120 },
                  ipv6: { received_prefixes: -1, accepted_prefixes: -1, sent_prefixes: -1 },
                },
              },
              '203.0.113.10': {
                is_up: true,
                address_family: {
                  ipv4: { received_prefixes: 3500, accepted_prefixes: 3500, sent_prefixes: 120 },
                },
              },
            },
          },
        },
      }
    })
    const sot: SoTClient = {
      ...fakeSoT(),
      getSiteRacks: async () => [
        {
          id: 'r1',
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: '1769',
              name: 'tls-edge-1',
              position: 1,
              face: 'front',
              roleName: 'Core',
              roleColor: '3b82f6',
              uHeight: 1,
              model: 'MX204',
              manufacturer: 'Juniper',
              isFullDepth: true,
              status: 'active',
              serial: null,
              assetTag: null,
              description: null,
              platform: 'junos',
              primaryIp: null,
              oobIp: null,
            },
          ],
        },
      ],
      napalm: napalmSpy,
    }
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['tls-edge-1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({}),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          makeNeighbor({ neighbor_address: '203.0.113.250', peer_as: 51706, description: 'PEERING: AS51706 - FRANCE-IX RS' }),
          makeNeighbor({ neighbor_address: '203.0.113.10', peer_as: 16509, description: 'PEERING: AS16509 - AMAZON' }),
          makeNeighbor({
            neighbor_address: '198.51.100.2',
            peer_as: 3356,
            peer_group: 'IPV4-AS3356-TRANSIT',
            description: 'TRANSIT: AS3356 - LUMEN',
          }),
        ],
        peerGroups: [
          makeGroup({}),
          makeGroup({
            peer_group: 'IPV4-AS3356-TRANSIT',
            peer_as: 3356,
            afi_safis: { IPV4_UNICAST: { received: 1, accepted: 1, installed: 1, sent: 120 } },
          }),
        ],
      }),
    }

    const app = await buildApp({ netbox: sot, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })

    // 1. Single-peer Transit fast-path: returns gnmi without touching NAPALM
    const transitRes = await app.inject({
      method: 'GET',
      url: `/api/telemetry/bgp/stubs/${encodeURIComponent('tls:transit:3356')}/sessions`,
    })
    expect(transitRes.statusCode).toBe(200)
    expect(transitRes.json().source).toBe('gnmi')
    expect(transitRes.json().sessions[0].received).toBe(1)
    expect(napalmSpy).not.toHaveBeenCalled()

    // 2. Multi-peer IXP triggers NAPALM once (even on cold site cache), enriches In, and strips IPs
    const ixpUrl = `/api/telemetry/bgp/stubs/${encodeURIComponent('tls:ixp:FRANCE-IX')}/sessions`
    const res1 = await app.inject({ method: 'GET', url: ixpUrl })
    expect(res1.statusCode).toBe(200)
    const body1 = res1.json()
    expect(body1.source).toBe('napalm')
    expect(body1.sessions.find((s: { asn: number }) => s.asn === 16509)?.received).toBe(3500)
    expect(body1.sessions.find((s: { asn: number }) => s.asn === 51706)?.received).toBe(420_100)
    expect(res1.body).not.toContain('203.0.113.250')
    expect(res1.body).not.toContain('203.0.113.10')
    expect(res1.body).not.toContain('198.51.100.1')
    expect(napalmSpy).toHaveBeenCalledTimes(1)
    expect(napalmSpy).toHaveBeenCalledWith('1769', 'get_bgp_neighbors')

    // 3. Second request hits 60s NAPALM cache
    const res2 = await app.inject({ method: 'GET', url: ixpUrl })
    expect(res2.statusCode).toBe(200)
    expect(napalmSpy).toHaveBeenCalledTimes(1)

    // 4. Unknown stub returns 404
    const missing = await app.inject({
      method: 'GET',
      url: `/api/telemetry/bgp/stubs/${encodeURIComponent('tls:ixp:NOPE')}/sessions`,
    })
    expect(missing.statusCode).toBe(404)

    await app.close()
  })

  it('test_bgpStubSessionsRoute_napalmUnreachable_returns503WithoutLeakingIp', async () => {
    const sot: SoTClient = {
      ...fakeSoT(),
      getSiteRacks: async () => [
        {
          id: 'r1',
          name: 'R1',
          uHeight: 42,
          location: null,
          devices: [
            {
              id: '1769',
              name: 'tls-edge-1',
              position: 1,
              face: 'front',
              roleName: 'Core',
              roleColor: '3b82f6',
              uHeight: 1,
              model: 'MX204',
              manufacturer: 'Juniper',
              isFullDepth: true,
              status: 'active',
              serial: null,
              assetTag: null,
              description: null,
              platform: 'junos',
              primaryIp: null,
              oobIp: null,
            },
          ],
        },
      ],
      napalm: async () => {
        throw new NapalmUnreachableError('cannot connect to 172.16.0.62')
      },
    }
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['tls-edge-1'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({}),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          makeNeighbor({ neighbor_address: '203.0.113.250', peer_as: 51706 }),
          makeNeighbor({ neighbor_address: '203.0.113.10', peer_as: 16509 }),
        ],
        peerGroups: [makeGroup({})],
      }),
    }

    const app = await buildApp({ netbox: sot, netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    const res = await app.inject({
      method: 'GET',
      url: `/api/telemetry/bgp/stubs/${encodeURIComponent('tls:ixp:FRANCE-IX')}/sessions`,
    })
    expect(res.statusCode).toBe(503)
    expect(res.body).not.toContain('172.16.0.62')
    await app.close()
  })

  it('test_bgpStubSessionsRoute_excludesNonInternetFabricBgpNeighbors', async () => {
    const netstatex: NetstatexClient = {
      deviceNames: async () => ['tls-edge-1', 'tls-lf01'],
      interfaces: async () => ({}),
      interfaceSnapshots: async () => ({}),
      descriptions: async () => ({}),
      topology: async () => ({ facts: [], nodeSids: {} }),
      bgp: async () => ({
        neighbors: [
          makeNeighbor({
            device: 'tls-edge-1',
            network_instance: 'INET',
            neighbor_address: '203.0.113.250',
            peer_as: 51706,
            peer_group: 'IPV4-FRANCE-IX',
            description: 'PEERING: AS51706 - FRANCE-IX RS',
            afi_safis: { IPV4_UNICAST: { received: 1200, accepted: 1200, installed: 1200, sent: 10 } },
          }),
          // Non-Internet fabric BGP peers (default EVPN overlay & tenant VRF) must never appear in stub sessions
          makeNeighbor({
            device: 'tls-edge-1',
            network_instance: 'default',
            neighbor_address: '198.51.100.55',
            peer_as: 65100,
            peer_type: 'INTERNAL',
            peer_group: 'EVPN-OVERLAY-PEERS',
            description: 'EVPN OVERLAY',
            afi_safis: { L2VPN_EVPN: { received: 500, accepted: 500, installed: 500, sent: 50 } },
          }),
          makeNeighbor({
            device: 'tls-edge-1',
            network_instance: 'VRF_TENANT_ALPHA',
            neighbor_address: '203.0.113.88',
            peer_as: 65200,
            peer_type: 'EXTERNAL',
            peer_group: 'IPV4-PNI-AS65200',
            description: 'PNI: AS65200 - TENANT',
            afi_safis: { IPV4_UNICAST: { received: 25, accepted: 25, installed: 25, sent: 5 } },
          }),
          makeNeighbor({
            device: 'tls-lf01',
            network_instance: 'VRF_TENANT_ALPHA',
            neighbor_address: '203.0.113.89',
            peer_as: 65201,
            peer_type: 'EXTERNAL',
            peer_group: 'IPV4-AS65201-TRANSIT',
            description: 'TRANSIT: AS65201 - LEAF-TENANT',
            afi_safis: { IPV4_UNICAST: { received: 15, accepted: 15, installed: 15, sent: 3 } },
          }),
        ],
        peerGroups: [
          makeGroup({
            device: 'tls-edge-1',
            network_instance: 'INET',
            peer_group: 'IPV4-FRANCE-IX',
            peer_as: null,
            afi_safis: { IPV4_UNICAST: { received: 1200, accepted: 1200, installed: 1200, sent: 10 } },
          }),
          makeGroup({
            device: 'tls-lf01',
            network_instance: 'VRF_TENANT_ALPHA',
            peer_group: 'IPV4-AS65201-TRANSIT',
            peer_as: 65201,
          }),
        ],
      }),
    }

    const app = await buildApp({ netbox: fakeSoT(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })

    const ixpRes = await app.inject({
      method: 'GET',
      url: `/api/telemetry/bgp/stubs/${encodeURIComponent('tls:ixp:FRANCE-IX')}/sessions`,
    })
    expect(ixpRes.statusCode).toBe(200)
    const ixpBody = ixpRes.json()
    expect(ixpBody.sessions.map((s: { asn: number }) => s.asn)).toEqual([51706])
    expect(ixpRes.body).not.toContain('65100')
    expect(ixpRes.body).not.toContain('65200')
    expect(ixpRes.body).not.toContain('65201')
    expect(ixpRes.body).not.toContain('198.51.100.55')
    expect(ixpRes.body).not.toContain('203.0.113.88')

    // Direct lookup of a non-Internet fabric VRF stub id must return 404
    const tenantRes = await app.inject({
      method: 'GET',
      url: `/api/telemetry/bgp/stubs/${encodeURIComponent('tls:transit:65201')}/sessions`,
    })
    expect(tenantRes.statusCode).toBe(404)

    await app.close()
  })
})
