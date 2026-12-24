import { describe, expect, test } from 'vitest'
import type {
  BgpExternalStub,
  CircuitGroup,
  CircuitLive,
  LldpCableSegment,
  LogicalGraph,
  SiteTelemetry,
} from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import type { SiteCable, SiteDevice, SiteRack } from '../hooks/useSiteDetail'
import { DOWN_ALERT_COLOR, ERROR_ALERT_COLOR } from './liveTelemetry'
import {
  formatCorridorTooltip,
  formatDcGatewayTooltip,
  formatInternalTrunkTooltip,
  shouldUseCorridorLod,
  summarizeSiteTelemetry,
} from './siteTelemetry'

const WT_DEV = (overrides: Partial<SiteDevice> & { id: string; name: string }): SiteDevice => ({
  position: 42,
  face: 'FRONT',
  roleName: 'switch',
  roleColor: '0ea5e9',
  uHeight: 1,
  model: '7050SX',
  manufacturer: 'Arista',
  isFullDepth: false,
  status: 'active',
  ...overrides,
})

const mkRack = (
  id: string,
  name: string,
  location: string | null,
  devices: SiteDevice[],
): SiteRack => ({ id, name, uHeight: 42, location, devices })

const SITES: Site[] = [
  { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, region: 'EMEA', status: 'active', physicalAddress: null, facility: null, role: 'compute', rackCount: 2, deviceCount: 4, hasActiveDevices: null },
  { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, region: 'EMEA', status: 'active', physicalAddress: null, facility: null, role: 'compute', rackCount: 2, deviceCount: 4, hasActiveDevices: null },
  { id: '3', name: 'LHR1', latitude: 51.51, longitude: -0.13, region: 'EMEA', status: 'active', physicalAddress: null, facility: null, role: 'compute', rackCount: 2, deviceCount: 4, hasActiveDevices: null },
]

describe('summarizeSiteTelemetry', () => {
  const netRack = mkRack('r-net', 'AMS1-NET-01', 'network-core', [
    WT_DEV({ id: 'd-cr1', name: 'ams1-cr-01', roleName: 'core-router', position: 40, uHeight: 2, specs: { powerDrawW: 1200 } }),
    WT_DEV({ id: 'd-sp1', name: 'ams1-sp-01', roleName: 'spine', position: 36, uHeight: 2, specs: { powerDrawW: 800 } }),
  ])
  const srvRack = mkRack('r-srv', 'AMS1-SRV-01', 'server-hall-1', [
    WT_DEV({ id: 'd-lf1', name: 'ams1-lf-01', roleName: 'leaf', position: 42, uHeight: 1, specs: { powerDrawW: 400 } }),
    WT_DEV({ id: 'd-pp1', name: 'ams1-pp-01', roleName: 'patch-panel', position: 39, uHeight: 1 }),
  ])

  const cables: SiteCable[] = [
    // Inter-rack link via passive patch panel: lf-01 -> pp-01 (front/rear) -> sp-01
    {
      id: 'c-patch',
      type: 'smf',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'Ethernet49', deviceName: 'ams1-lf-01', rackName: 'AMS1-SRV-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      b: { kind: 'device', name: 'Front1', deviceName: 'ams1-pp-01', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'front-port', pairedPort: 'Rear1' },
    },
    {
      id: 'c-trunk',
      type: 'smf',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'Rear1', deviceName: 'ams1-pp-01', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'rear-port', pairedPort: 'Front1' },
      b: { kind: 'device', name: 'Ethernet1', deviceName: 'ams1-sp-01', rackName: 'AMS1-NET-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
    },
    // Power cable must be excluded from internal data trunks
    {
      id: 'c-pwr',
      type: 'power',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'PSU1', deviceName: 'ams1-lf-01', rackName: 'AMS1-SRV-01', ifaceType: null },
      b: { kind: 'powerfeed', name: 'FEED-A', deviceName: null, rackName: 'AMS1-NET-01', ifaceType: null },
    },
    // NetBox circuit termination tying CID-FRA-1 to AMS1-NET-01 / ams1-cr-01
    {
      id: 'c-dc-fra',
      type: 'smf',
      status: 'CONNECTED',
      color: '',
      a: { kind: 'device', name: 'et-0/0/0', deviceName: 'ams1-cr-01', rackName: 'AMS1-NET-01', ifaceType: '100gbase-x-qsfp28' },
      b: { kind: 'circuit', name: 'CID-FRA-1', deviceName: null, rackName: null, ifaceType: null },
    },
  ]

  const circuitGroups: CircuitGroup[] = [
    {
      siteA: 'AMS1',
      siteZ: 'FRA1',
      count: 1,
      circuitIds: ['101'],
      maxCommitRate: 100_000_000,
      circuits: [
        { id: '101', cid: 'CID-FRA-1', provider: 'Telia', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: 'AMS-FRA primary' },
      ],
    },
    {
      // Unmapped circuit (no cable & no health.ends) -> borderRackIds must gracefully be empty
      siteA: 'AMS1',
      siteZ: 'LHR1',
      count: 1,
      circuitIds: ['102'],
      maxCommitRate: 10_000_000,
      circuits: [
        { id: '102', cid: 'CID-LHR-1', provider: 'Zayo', siteA: 'AMS1', siteZ: 'LHR1', commitRate: 10_000_000, status: 'active', description: null },
      ],
    },
  ]

  const telemetry: SiteTelemetry = {
    devices: {
      'ams1-lf-01': {
        Ethernet49: { rxBps: 18e9, txBps: 32e9, capacityBps: 100e9, stale: false },
      },
      'ams1-sp-01': {
        Ethernet1: { rxBps: 32e9, txBps: 18e9, capacityBps: 100e9, stale: false },
      },
    },
  }

  const circuitLive = new Map<string, CircuitLive>([
    [
      'CID-FRA-1',
      {
        pct: 44,
        bps: 44e9,
        stale: false,
        dirs: {
          AMS1: { bps: 44e9, pct: 44 },
          FRA1: { bps: 22e9, pct: 22 },
        },
        health: {
          severity: 'warn',
          alerts: ['Low Rx optic power (-18.5 dBm)'],
          mtuMismatch: false,
          ends: [
            {
              site: 'AMS1',
              device: 'ams1-cr-01',
              iface: 'et-0/0/0',
              operState: 'UP',
              capacityBps: 100e9,
              rxBps: 22e9,
              txBps: 44e9,
              stale: false,
              rxPps: 2e6,
              txPps: 4e6,
              avgRxPktBytes: 1375,
              avgTxPktBytes: 1375,
              rxErrors: 0,
              txErrors: 0,
              rxDiscards: 0,
              txDiscards: 0,
              rxErrorsRate: 0,
              txErrorsRate: 0,
              rxDiscardsRate: 0,
              txDiscardsRate: 0,
              carrierTransitions: 1,
              mtu: 9192,
              optic: null,
            },
          ],
        },
      },
    ],
  ])

  test('test_summarizeSiteTelemetry_internalTrunksAndCorridors_propagatesPatchPanelAndExcludesPower', () => {
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups,
      circuitLive,
      telemetry,
    })

    // Power cable excluded -> exactly 1 inter-rack trunk between AMS1-NET-01 and AMS1-SRV-01
    expect(sum.internalTrunks).toHaveLength(1)
    const trk = sum.internalTrunks[0]!
    expect(trk.key).toBe('int:AMS1-NET-01|AMS1-SRV-01')
    expect(trk.rackA).toBe('AMS1-NET-01')
    expect(trk.rackB).toBe('AMS1-SRV-01')
    expect(trk.isCrossRoom).toBe(true)
    // ab = AMS1-NET-01 -> AMS1-SRV-01 (sp-01 tx = 18G), ba = SRV -> NET (lf-01 tx = 32G)
    expect(trk.abBps).toBe(18e9)
    expect(trk.baBps).toBe(32e9)
    expect(trk.pct).toBeCloseTo(32, 1)
    expect(trk.historyTargets.length).toBeGreaterThan(0)

    // Cross-room corridor aggregates network-core <-> server-hall-1
    expect(sum.corridors).toHaveLength(1)
    expect(sum.corridors[0]!.key).toBe('cor:network-core|server-hall-1')
    expect(sum.corridors[0]!.linkCount).toBe(1)
    expect(sum.corridors[0]!.peakBps).toBe(32e9)
  })

  test('test_summarizeSiteTelemetry_dcLinks_resolvesBorderRackAndUnmappedFallback', () => {
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups,
      circuitLive,
      telemetry,
    })

    expect(sum.dcLinks).toHaveLength(2)
    // FRA1 has warn severity + 44G live traffic -> sorted ahead of idle unmapped LHR1
    const fra = sum.dcLinks[0]!
    expect(fra.peerName).toBe('FRA1')
    expect(fra.borderRackIds).toEqual(['r-net'])
    expect(fra.borderRackNames).toEqual(['AMS1-NET-01'])
    expect(fra.localRouters).toEqual(['ams1-cr-01'])
    expect(fra.out?.bps).toBe(44e9)
    expect(fra.in?.bps).toBe(22e9)
    expect(fra.severity).toBe('warn')
    expect(fra.alerts).toContain('Low Rx optic power (-18.5 dBm)')
    expect(fra.arcLine.siteA).toBe('AMS1')
    expect(fra.arcLine.siteZ).toBe('FRA1')
    expect(fra.arcLine.cids).toEqual(['CID-FRA-1'])

    // Unmapped LHR1 gracefully resolves empty borderRackIds without throwing
    const lhr = sum.dcLinks[1]!
    expect(lhr.peerName).toBe('LHR1')
    expect(lhr.borderRackIds).toEqual([])
    expect(lhr.bearingDeg).not.toBeNull()

    // Border rack summary flags hasDcLink and accumulates DC + internal totals
    const netSummary = sum.byRack.get('r-net')!
    expect(netSummary.hasDcLink).toBe(true)
    expect(netSummary.dcPeers).toEqual(['FRA1'])
    expect(netSummary.powerW).toBe(2000)
    expect(sum.totals.dcOutBps).toBe(44e9)
    expect(sum.totals.dcInBps).toBe(22e9)
    expect(sum.totals.dcAlertCount).toBe(1)
  })

  test('test_summarizeSiteTelemetry_activeErrors_surfacesCrimsonAndSortsFirst', () => {
    const errTel: SiteTelemetry = {
      devices: {
        'ams1-sp-01': {
          Ethernet1: { rxBps: 1e9, txBps: 1e9, capacityBps: 100e9, stale: false, rxErrorsRate: 5.5 },
        },
      },
    }
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups,
      circuitLive: undefined,
      telemetry: errTel,
    })

    expect(sum.internalTrunks[0]!.errorRate).toBeCloseTo(5.5, 2)
    expect(sum.internalTrunks[0]!.color).toBe(ERROR_ALERT_COLOR)
    expect(sum.corridors[0]!.color).toBe(ERROR_ALERT_COLOR)
    expect(sum.byRack.get('r-net')!.color).toBe(ERROR_ALERT_COLOR)
    expect(sum.totals.internalErrorCount).toBe(1)
  })

  test('test_summarizeSiteTelemetry_backboneIsisDiagnosticsAndBgpStubs_attachedToDcAndSite', () => {
    const backboneGraph: LogicalGraph = {
      nodes: [
        { id: 'ams1-cr-01', name: 'ams1-cr-01', tier: 'core', siteName: 'AMS1', device: null, sid: null },
        { id: 'fra1-cr-01', name: 'fra1-cr-01', tier: 'core', siteName: 'FRA1', device: null, sid: null },
      ],
      edges: [
        {
          id: 'e-ams-fra',
          a: 'ams1-cr-01',
          b: 'fra1-cr-01',
          layers: { isis: { up: 1, total: 1, label: 'L2' }, sr: { up: 1, total: 1, label: 'adj 24001' } },
          members: [{ id: 'CID-FRA-1', a: { deviceName: 'ams1-cr-01', name: 'et-0/0/0' }, b: { deviceName: 'fra1-cr-01', name: 'et-0/0/0' } }],
          isisMetric: { a: 100, b: 250 },
          isisOneWay: true,
        },
      ],
    }
    const bgpStubs: BgpExternalStub[] = [
      {
        id: 'ams1:transit:1299',
        site: 'AMS1',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        asns: [1299],
        routers: ['ams1-cr-01'],
        interfaces: ['ams1-cr-01:et-0/0/9'],
        ipv4: { received: 900000, installed: 900000, sent: 120 },
        ipv6: null,
        sessionsUp: 2,
        sessionsTotal: 2,
        stale: false,
        scrubActive: false,
        live: { rxBps: 30e9, txBps: 15e9, capacityBps: 100e9, stale: false },
        links: [],
        exchanges: [],
        sessions: [],
      },
      {
        id: 'fra1:ixp:DE-CIX',
        site: 'FRA1',
        category: 'ixp',
        label: 'DE-CIX',
        asn: null,
        asns: [],
        routers: ['fra1-cr-01'],
        interfaces: [],
        ipv4: null,
        ipv6: null,
        sessionsUp: 1,
        sessionsTotal: 1,
        stale: false,
        scrubActive: false,
        live: null,
        links: [],
        exchanges: [],
        sessions: [],
      },
    ]

    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups,
      circuitLive,
      telemetry,
      bgpStubs,
      backboneGraph,
    })

    const fra = sum.dcLinks.find((d) => d.peerName === 'FRA1')!
    expect(fra.severity).toBe('crit') // IS-IS one-way escalates severity to crit
    expect(fra.arcLine.isisOneWay).toBe(true)
    expect(fra.arcLine.isisAsymmetric).toBe(true)
    expect(fra.arcLine.metric).toEqual({ a: 100, z: 250 })
    expect(fra.arcLine.srLabel).toBe('adj 24001')

    // Only AMS1 BGP stub included, mapped onto AMS1-NET-01
    expect(sum.bgpLinks).toHaveLength(1)
    expect(sum.bgpLinks[0]!.rackIds).toEqual(['r-net'])
    expect(sum.byRack.get('r-net')!.hasBgp).toBe(true)
  })

  test('test_summarizeSiteTelemetry_lldpOnlyInterRackSegment_createsTrunkMarkedLldp', () => {
    const lldp: LldpCableSegment[] = [
      {
        id: 'lldp:1',
        scope: 'inter-rack',
        localRackId: 'r-net',
        remoteRackId: 'r-srv',
        localDeviceName: 'ams1-sp-01',
        remoteDeviceName: 'ams1-lf-01',
        localInterface: 'Ethernet2',
        remoteInterface: 'Ethernet50',
      },
    ]
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables: [],
      lldpSegments: lldp,
      circuitGroups: [],
      circuitLive: undefined,
      telemetry: undefined,
    })
    expect(sum.internalTrunks).toHaveLength(1)
    expect(sum.internalTrunks[0]!.hasLldp).toBe(true)
    expect(sum.internalTrunks[0]!.count).toBe(1)
  })

  test('test_tooltipFormatters_produceReadableRateAndMetaLines', () => {
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups,
      circuitLive,
      telemetry,
    })
    const intTip = formatInternalTrunkTooltip(sum.internalTrunks[0]!)
    expect(intTip.title).toContain('AMS1-NET-01')
    expect(intTip.title).toContain('AMS1-SRV-01')
    expect(intTip.rate).toContain('32')

    const corTip = formatCorridorTooltip(sum.corridors[0]!)
    expect(corTip.title).toContain('network-core')
    expect(corTip.title).toContain('server-hall-1')

    const dcTip = formatDcGatewayTooltip(sum.dcLinks[0]!)
    expect(dcTip.title).toContain('FRA1')
    expect(dcTip.rate).toContain('44')
  })

  test('test_summarizeSiteTelemetry_dcCircuitErrors_notDoubleCounted', () => {
    const errCircuitLive = new Map<string, CircuitLive>([
      [
        'CID-FRA-1',
        {
          pct: 20,
          bps: 20e9,
          stale: false,
          errorRate: 4.0,
          dirs: { AMS1: { bps: 20e9, pct: 20 }, FRA1: { bps: 10e9, pct: 10 } },
          health: {
            severity: 'crit',
            alerts: ['ams1-cr-01:et-0/0/0 Active errors (4.0/s)'],
            mtuMismatch: false,
            ends: [
              {
                site: 'AMS1',
                device: 'ams1-cr-01',
                iface: 'et-0/0/0',
                operState: 'UP',
                capacityBps: 100e9,
                rxBps: 10e9,
                txBps: 20e9,
                stale: false,
                rxPps: 1e6,
                txPps: 2e6,
                avgRxPktBytes: 1250,
                avgTxPktBytes: 1250,
                rxErrors: 100,
                txErrors: 0,
                rxDiscards: 0,
                txDiscards: 0,
                rxErrorsRate: 4.0,
                txErrorsRate: 0,
                rxDiscardsRate: 0,
                txDiscardsRate: 0,
                carrierTransitions: 0,
                mtu: 9192,
                optic: null,
              },
            ],
          },
        },
      ],
    ])
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups,
      circuitLive: errCircuitLive,
      telemetry,
    })
    const fra = sum.dcLinks.find((d) => d.peerName === 'FRA1')!
    expect(fra.errorRate).toBeCloseTo(4.0, 2)
  })

  test('test_summarizeSiteTelemetry_internalHistoryTargets_capsAt12AndPrefersMonitoredEnd', () => {
    const manyCables: SiteCable[] = Array.from({ length: 15 }, (_, i) => ({
      id: `c-many-${i}`,
      type: 'smf',
      status: 'CONNECTED',
      color: '',
      // endA is an unmonitored server in AMS1-NET-01 (alphabetically first), endB is monitored switch in AMS1-SRV-01
      a: { kind: 'device', name: `eth${i}`, deviceName: `unmon-srv-${i}`, rackName: 'AMS1-NET-01', ifaceType: '25gbase-x-sfp28', termType: 'interface' },
      b: { kind: 'device', name: `Ethernet${i + 1}`, deviceName: 'ams1-lf-01', rackName: 'AMS1-SRV-01', ifaceType: '25gbase-x-sfp28', termType: 'interface' },
    }))
    const leafTel: SiteTelemetry = {
      devices: {
        'ams1-lf-01': Object.fromEntries(
          Array.from({ length: 15 }, (_, i) => [
            `Ethernet${i + 1}`,
            { rxBps: (i + 1) * 1e9, txBps: 1e9, capacityBps: 25e9, stale: false },
          ]),
        ),
      },
    }
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables: manyCables,
      lldpSegments: [],
      circuitGroups: [],
      circuitLive: undefined,
      telemetry: leafTel,
    })
    const trk = sum.internalTrunks[0]!
    expect(trk.historyTargets.length).toBeLessThanOrEqual(12)
    // Should prefer the monitored switch end (prefixed with ~ since it is endB)
    expect(trk.historyTargets[0]).toMatch(/^~ams1-lf-01:Ethernet/)
    // Highest-traffic member (Ethernet15 at 15 Gbps) prioritized within the 12-target cap
    expect(trk.historyTargets).toContain('~ams1-lf-01:Ethernet15')
  })

  test('test_summarizeSiteTelemetry_multiRouterBackbone_mergesAllEdgesAndOrientsEndsBySite', () => {
    const backboneGraph: LogicalGraph = {
      nodes: [
        { id: 'ams1-cr-01', name: 'ams1-cr-01', tier: 'core', siteName: 'AMS1', device: null, sid: null },
        { id: 'ams1-cr-02', name: 'ams1-cr-02', tier: 'core', siteName: 'AMS1', device: null, sid: null },
        { id: 'fra1-cr-01', name: 'fra1-cr-01', tier: 'core', siteName: 'FRA1', device: null, sid: null },
        { id: 'fra1-cr-02', name: 'fra1-cr-02', tier: 'core', siteName: 'FRA1', device: null, sid: null },
      ],
      edges: [
        {
          id: 'e1',
          a: 'ams1-cr-01',
          b: 'fra1-cr-01',
          layers: { isis: { up: 1, total: 1, label: 'L2' } },
          // Member is ordered FRA1 -> AMS1 even though edge.a is AMS1!
          members: [{ id: 'CID-FRA-1', a: { deviceName: 'fra1-cr-01', name: 'et-0/0/1' }, b: { deviceName: 'ams1-cr-01', name: 'et-0/0/0' } }],
          isisMetric: { a: 100, b: 100 },
        },
        {
          id: 'e2',
          a: 'ams1-cr-02',
          b: 'fra1-cr-02',
          layers: { isis: { up: 0, total: 1, label: 'L2' } },
          members: [{ id: 'CID-FRA-2', a: { deviceName: 'ams1-cr-02', name: 'et-0/0/2' }, b: { deviceName: 'fra1-cr-02', name: 'et-0/0/2' } }],
          isisOneWay: true,
        },
      ],
    }
    const multiGroups: CircuitGroup[] = [
      {
        siteA: 'AMS1',
        siteZ: 'FRA1',
        count: 2,
        circuitIds: ['101', '102'],
        maxCommitRate: 100_000_000,
        circuits: [
          { id: '101', cid: 'CID-FRA-1', provider: 'Telia', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null },
          { id: '102', cid: 'CID-FRA-2', provider: 'Zayo', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null },
        ],
      },
    ]
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups: multiGroups,
      circuitLive: undefined,
      telemetry: undefined,
      backboneGraph,
    })
    const fra = sum.dcLinks[0]!
    // Second router edge's IS-IS one-way alert MUST be merged
    expect(fra.arcLine.isisOneWay).toBe(true)
    expect(fra.severity).toBe('crit')
    // Member CID-FRA-1 MUST be oriented with AMS1 on .a and FRA1 on .z regardless of raw member order
    const end1 = fra.arcLine.ends.find((e) => e.id === 'CID-FRA-1')!
    expect(end1.a).toBe('ams1-cr-01 et-0/0/0')
    expect(end1.z).toBe('fra1-cr-01 et-0/0/1')
  })

  test('test_summarizeSiteTelemetry_multiBorderRackCircuits_attributesTrafficAndErrorsPerRack', () => {
    const netRack2 = mkRack('r-net2', 'AMS1-NET-02', 'network-core', [
      WT_DEV({ id: 'd-cr2', name: 'ams1-cr-02', roleName: 'core-router', position: 40, uHeight: 2 }),
    ])
    const dualCables: SiteCable[] = [
      {
        id: 'c-dc-1',
        type: 'smf',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'et-0/0/0', deviceName: 'ams1-cr-01', rackName: 'AMS1-NET-01', ifaceType: '100gbase-x-qsfp28' },
        b: { kind: 'circuit', name: 'CID-FRA-1', deviceName: null, rackName: null, ifaceType: null },
      },
      {
        id: 'c-dc-2',
        type: 'smf',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'et-0/0/0', deviceName: 'ams1-cr-02', rackName: 'AMS1-NET-02', ifaceType: '100gbase-x-qsfp28' },
        b: { kind: 'circuit', name: 'CID-FRA-2', deviceName: null, rackName: null, ifaceType: null },
      },
    ]
    const dualGroups: CircuitGroup[] = [
      {
        siteA: 'AMS1',
        siteZ: 'FRA1',
        count: 2,
        circuitIds: ['101', '102'],
        maxCommitRate: 100_000_000,
        circuits: [
          { id: '101', cid: 'CID-FRA-1', provider: 'Telia', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null },
          { id: '102', cid: 'CID-FRA-2', provider: 'Zayo', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null },
        ],
      },
    ]
    const dualLive = new Map<string, CircuitLive>([
      ['CID-FRA-1', { pct: 20, bps: 20e9, stale: false, dirs: { AMS1: { bps: 20e9, pct: 20 }, FRA1: { bps: 10e9, pct: 10 } } }],
      ['CID-FRA-2', { pct: 80, bps: 80e9, stale: false, errorRate: 5, dirs: { AMS1: { bps: 80e9, pct: 80 }, FRA1: { bps: 40e9, pct: 40 } } }],
    ])
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, netRack2],
      cables: dualCables,
      lldpSegments: [],
      circuitGroups: dualGroups,
      circuitLive: dualLive,
      telemetry: undefined,
    })
    // Healthy NET-01 must NOT inherit NET-02's 80G load or 5 err/s!
    expect(sum.byRack.get('r-net')!.txBps).toBe(20e9)
    expect(sum.byRack.get('r-net')!.errorRate).toBe(0)
    expect(sum.byRack.get('r-net')!.color).not.toBe(ERROR_ALERT_COLOR)
    // Erroring NET-02 gets its own 80G and 5 err/s in crimson
    expect(sum.byRack.get('r-net2')!.txBps).toBe(80e9)
    expect(sum.byRack.get('r-net2')!.errorRate).toBe(5)
    expect(sum.byRack.get('r-net2')!.color).toBe(ERROR_ALERT_COLOR)
  })

  test('test_summarizeSiteTelemetry_blfToCoreAsymmetricDcLink_suppressesAsymmetricWarning', () => {
    const blfRack = mkRack('r-blf', 'A01', 'hall-1', [
      WT_DEV({ id: 'd-bl411', name: 'bl411', roleName: 'switch_border_leaf' }),
    ])
    const circuitGroups: CircuitGroup[] = [
      {
        siteA: 'AMS1',
        siteZ: 'FRA1',
        count: 1,
        circuitIds: ['c-blf-1'],
        maxCommitRate: 100_000_000,
        circuits: [
          {
            id: 'c-blf-1',
            cid: 'CID-BLF-1',
            provider: 'Internal',
            siteA: 'AMS1',
            siteZ: 'FRA1',
            commitRate: 100_000_000,
            status: 'active',
            description: null,
          },
        ],
      },
    ]
    const backboneGraph: LogicalGraph = {
      nodes: [
        {
          id: 'bl411',
          name: 'bl411',
          tier: 'core',
          siteName: 'AMS1',
          device: { id: '1', name: 'bl411', siteName: 'AMS1', roleName: 'switch_border_leaf', roleColor: '#000' },
          sid: 901011,
        },
        {
          id: 'ory-core-1',
          name: 'ory-core-1',
          tier: 'core',
          siteName: 'FRA1',
          device: { id: '2', name: 'ory-core-1', siteName: 'FRA1', roleName: 'router_core', roleColor: '#000' },
          sid: 900128,
        },
      ],
      edges: [
        {
          id: 'bl411~ory-core-1',
          a: 'bl411',
          b: 'ory-core-1',
          layers: { isis: { up: 2, total: 2, label: 'L2 UP' } },
          members: [{ id: 'CID-BLF-1', a: { deviceName: 'bl411', name: 'Ethernet53/1' }, b: { deviceName: 'ory-core-1', name: 'et-0/0/6' } }],
          isisMetric: { a: 10, b: 1 },
        },
      ],
    }

    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [blfRack],
      cables: [],
      lldpSegments: [],
      circuitGroups,
      circuitLive: new Map(),
      telemetry: undefined,
      bgpStubs: [],
      backboneGraph,
    })

    const dc = sum.dcLinks.find((d) => d.peerName === 'FRA1')!
    expect(dc.arcLine.metric).toEqual({ a: 10, z: 1 })
    expect(dc.arcLine.isisAsymmetric).toBeUndefined()
    expect(dc.alerts).not.toContain('Asymmetric IS-IS metric')
    expect(dc.severity).toBe('ok')

    // Mixed site-pair: if an core<->core edge is also asymmetric on the same DC link, it still warns
    const mixedGraph: LogicalGraph = {
      nodes: [
        ...backboneGraph.nodes,
        {
          id: 'ams-core-1',
          name: 'ams-core-1',
          tier: 'core',
          siteName: 'AMS1',
          device: { id: '3', name: 'ams-core-1', siteName: 'AMS1', roleName: 'router_core', roleColor: '#000' },
          sid: 900188,
        },
      ],
      edges: [
        ...backboneGraph.edges,
        {
          id: 'ams-core-1~ory-core-1',
          a: 'ams-core-1',
          b: 'ory-core-1',
          layers: { isis: { up: 2, total: 2, label: 'L2 UP' } },
          members: [],
          isisMetric: { a: 5, b: 1000 },
        },
      ],
    }
    const mixedSum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [blfRack],
      cables: [],
      lldpSegments: [],
      circuitGroups,
      circuitLive: new Map(),
      telemetry: undefined,
      bgpStubs: [],
      backboneGraph: mixedGraph,
    })
    const mixedDc = mixedSum.dcLinks.find((d) => d.peerName === 'FRA1')!
    expect(mixedDc.arcLine.isisAsymmetric).toBe(true)
    expect(mixedDc.alerts).toContain('Asymmetric IS-IS metric')
    expect(mixedDc.severity).toBe('warn')
  })

  test('test_summarizeSiteTelemetry_dcAndBgpTwoTierAlerts_downCrimsonVsErrorAndScrubOrange', () => {
    const endBase = {
      site: 'AMS1',
      device: 'ams1-cr-01',
      iface: 'et-0/0/0',
      operState: 'UP',
      adminState: 'UP',
      capacityBps: 100e9,
      rxBps: 10e9,
      txBps: 10e9,
      stale: false,
      rxPps: 1e6,
      txPps: 1e6,
      avgRxPktBytes: 1250,
      avgTxPktBytes: 1250,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 0,
      mtu: 9192,
      optic: null,
    }
    const twoTierLive = new Map<string, CircuitLive>([
      [
        'CID-FRA-1',
        {
          pct: 20,
          bps: 20e9,
          stale: false,
          dirs: { AMS1: { bps: 20e9, pct: 20 }, FRA1: { bps: 10e9, pct: 10 } },
          health: {
            severity: 'crit',
            alerts: ['BFD DOWN'],
            mtuMismatch: false,
            ends: [
              {
                ...endBase,
                optic: {
                  pmd: '100GBASE-LR4',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -14.2,
                  rxMaxDbm: -13.9,
                  txMinDbm: 0,
                  txMaxDbm: 0,
                  rxLos: false,
                  txFault: false,
                  alarms: ['rx-low-alarm'],
                  severity: 'crit',
                },
                bfd: { state: 'DOWN', localDiag: null, failureTransitions: 1, lastFailureTime: null, protocols: ['ISIS'], stale: false },
              },
            ],
          },
        },
      ],
      [
        'CID-LHR-1',
        {
          pct: 0,
          bps: 0,
          stale: false,
          dirs: { AMS1: { bps: 0, pct: 0 }, LHR1: { bps: 0, pct: 0 } },
          health: {
            severity: 'crit',
            alerts: ['Port DOWN'],
            mtuMismatch: false,
            ends: [{ ...endBase, iface: 'et-0/0/2', operState: 'DOWN', adminState: 'UP' }],
          },
        },
      ],
    ])

    const bgpStubs: BgpExternalStub[] = [
      {
        id: 'ams1:scrub:64400',
        site: 'AMS1',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        asns: [64400],
        routers: ['ams1-cr-01'],
        interfaces: ['ams1-cr-01:xe-0/1/7'],
        ipv4: null,
        ipv6: null,
        sessionsUp: 1,
        sessionsTotal: 1,
        stale: false,
        scrubActive: true,
        live: { rxBps: 5e9, txBps: 100e6, capacityBps: 10e9, stale: false },
        links: [],
        exchanges: [],
        sessions: [],
      },
      {
        id: 'ams1:transit:3356',
        site: 'AMS1',
        category: 'transit',
        label: 'Lumen',
        asn: 3356,
        asns: [3356],
        routers: ['ams1-cr-01'],
        interfaces: ['ams1-cr-01:et-0/0/8'],
        ipv4: null,
        ipv6: null,
        sessionsUp: 0,
        sessionsTotal: 2,
        stale: false,
        scrubActive: false,
        live: { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false },
        links: [
          {
            router: 'ams1-cr-01',
            interface: 'et-0/0/8',
            description: null,
            operState: 'DOWN',
            adminState: 'UP',
            capacityBps: 100e9,
            rxBps: 0,
            txBps: 0,
            stale: false,
          },
        ],
        exchanges: [],
        sessions: [],
      },
    ]

    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups,
      circuitLive: twoTierLive,
      telemetry,
      bgpStubs,
    })

    // DOWN DC link (LHR1) sorts first in crimson; error/BFD/crit-optic DC link (FRA1) stays warm orange
    expect(sum.dcLinks[0]!.peerName).toBe('LHR1')
    expect(sum.dcLinks[0]!.isDown).toBe(true)
    expect(sum.dcLinks[0]!.downBadgeLabel).toBe('⚠ DOWN')
    expect(sum.dcLinks[0]!.color).toBe(DOWN_ALERT_COLOR)

    expect(sum.dcLinks[1]!.peerName).toBe('FRA1')
    expect(sum.dcLinks[1]!.isDown).toBe(false)
    expect(sum.dcLinks[1]!.bfdDown).toBe(true)
    expect(sum.dcLinks[1]!.critOpticLabel).toBe('RX LOW')
    expect(sum.dcLinks[1]!.color).toBe(ERROR_ALERT_COLOR)

    // DOWN BGP sorts first in crimson; active SCRUB BGP uses warm orange
    expect(sum.bgpLinks[0]!.stub.id).toBe('ams1:transit:3356')
    expect(sum.bgpLinks[0]!.isDown).toBe(true)
    expect(sum.bgpLinks[0]!.color).toBe(DOWN_ALERT_COLOR)

    expect(sum.bgpLinks[1]!.stub.id).toBe('ams1:scrub:64400')
    expect(sum.bgpLinks[1]!.isDown).toBe(false)
    expect(sum.bgpLinks[1]!.color).toBe(ERROR_ALERT_COLOR)

    expect(sum.totals.dcDownCount).toBe(1)
    expect(sum.totals.dcCritCount).toBe(1)
    expect(sum.totals.bgpDownCount).toBe(1)
    expect(sum.totals.bgpAlertCount).toBe(2)
  })

  test('test_summarizeSiteTelemetry_staleDcHealthAndWarnOnlyAndMultiOpticAndErrorOnlyRack', () => {
    const endBase = {
      site: 'AMS1',
      device: 'ams1-cr-01',
      iface: 'et-0/0/0',
      operState: 'UP',
      adminState: 'UP',
      capacityBps: 100e9,
      rxBps: 10e9,
      txBps: 10e9,
      stale: false,
      rxPps: 1e6,
      txPps: 1e6,
      avgRxPktBytes: 1250,
      avgTxPktBytes: 1250,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 0,
      mtu: 9192,
      optic: null,
    }

    // 1. Stale DC circuit with cached health.severity === 'crit' (non-down) must stay grey/stale, NOT orange alert
    const staleCritLive = new Map<string, CircuitLive>([
      [
        'CID-FRA-1',
        {
          pct: 20,
          bps: 20e9,
          stale: true,
          dirs: { AMS1: { bps: 20e9, pct: 20 }, FRA1: { bps: 10e9, pct: 10 } },
          health: {
            severity: 'crit',
            alerts: ['ams1-cr-01:et-0/0/0 BFD DOWN'],
            mtuMismatch: false,
            ends: [
              {
                ...endBase,
                stale: true,
                bfd: { state: 'DOWN', localDiag: null, failureTransitions: 1, lastFailureTime: null, protocols: ['ISIS'], stale: true },
              },
            ],
          },
        },
      ],
    ])
    const staleSum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups: [circuitGroups[0]!],
      circuitLive: staleCritLive,
      telemetry: undefined,
    })
    const staleFra = staleSum.dcLinks[0]!
    expect(staleFra.stale).toBe(true)
    expect(staleFra.isDown).toBe(false)
    expect(staleFra.bfdDown).toBe(false)
    expect(staleFra.critOpticLabel).toBeNull()
    expect(staleFra.severity).toBe('ok')
    expect(staleFra.color).not.toBe(ERROR_ALERT_COLOR)
    expect(staleSum.totals.dcCritCount).toBe(0)
    expect(staleSum.totals.dcAlertCount).toBe(0)
    // Border rack mapping still works even when telemetry is stale
    expect(staleFra.borderRackIds).toContain('r-net')

    // 2. Warn-only DC circuit increments dcAlertCount but NOT dcCritCount or dcDownCount
    const warnOnlyLive = new Map<string, CircuitLive>([
      [
        'CID-FRA-1',
        {
          pct: 15,
          bps: 15e9,
          stale: false,
          dirs: { AMS1: { bps: 15e9, pct: 15 }, FRA1: { bps: 10e9, pct: 10 } },
          health: {
            severity: 'warn',
            alerts: ['ams1-cr-01:et-0/0/0 RX low warning'],
            mtuMismatch: false,
            ends: [
              {
                ...endBase,
                optic: {
                  pmd: '100GBASE-LR4',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -11.0,
                  rxMaxDbm: -10.8,
                  txMinDbm: 0,
                  txMaxDbm: 0,
                  rxLos: false,
                  txFault: false,
                  alarms: ['rx-low-warn'],
                  severity: 'warn',
                },
              },
            ],
          },
        },
      ],
    ])
    const warnSum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups: [circuitGroups[0]!],
      circuitLive: warnOnlyLive,
      telemetry: undefined,
    })
    expect(warnSum.dcLinks[0]!.severity).toBe('warn')
    expect(warnSum.totals.dcAlertCount).toBe(1)
    expect(warnSum.totals.dcCritCount).toBe(0)
    expect(warnSum.totals.dcDownCount).toBe(0)

    // 3. Multi-circuit DC link with distinct crit optic alarms consolidates to 'OPTIC ALM'
    const dualOpticGroups: CircuitGroup[] = [
      {
        siteA: 'AMS1',
        siteZ: 'FRA1',
        count: 2,
        circuitIds: ['101', '102'],
        maxCommitRate: 100_000_000,
        circuits: [
          { id: '101', cid: 'CID-FRA-1', provider: 'Telia', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null },
          { id: '102', cid: 'CID-FRA-2', provider: 'Zayo', siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null },
        ],
      },
    ]
    const dualOpticLive = new Map<string, CircuitLive>([
      [
        'CID-FRA-1',
        {
          pct: 10,
          bps: 10e9,
          stale: false,
          dirs: { AMS1: { bps: 10e9, pct: 10 }, FRA1: { bps: 10e9, pct: 10 } },
          health: {
            severity: 'crit',
            alerts: ['RX low alarm'],
            mtuMismatch: false,
            ends: [{ ...endBase, optic: { pmd: 'LR4', vendorPart: null, lanes: 4, rxMinDbm: -15, rxMaxDbm: -15, txMinDbm: 0, txMaxDbm: 0, rxLos: false, txFault: false, alarms: ['rx-low-alarm'], severity: 'crit' } }],
          },
        },
      ],
      [
        'CID-FRA-2',
        {
          pct: 10,
          bps: 10e9,
          stale: false,
          dirs: { AMS1: { bps: 10e9, pct: 10 }, FRA1: { bps: 10e9, pct: 10 } },
          health: {
            severity: 'crit',
            alerts: ['TX high alarm'],
            mtuMismatch: false,
            ends: [{ ...endBase, iface: 'et-0/0/1', optic: { pmd: 'LR4', vendorPart: null, lanes: 4, rxMinDbm: -3, rxMaxDbm: -3, txMinDbm: 6, txMaxDbm: 6, rxLos: false, txFault: false, alarms: ['tx-high-alarm'], severity: 'crit' } }],
          },
        },
      ],
    ])
    const dualOpticSum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups: dualOpticGroups,
      circuitLive: dualOpticLive,
      telemetry: undefined,
    })
    expect(dualOpticSum.dcLinks[0]!.critOpticLabel).toBe('OPTIC ALM')

    // 4. Rack with one stale DC sample and one fresh error-only (null bps/pct) trunk sets stale: false
    const errOnlyTel: SiteTelemetry = {
      devices: {
        'ams1-sp-01': {
          Ethernet1: { rxBps: null, txBps: null, capacityBps: 100e9, stale: false, rxErrorsRate: 2.5 },
        },
      },
    }
    const mixedRackSum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups: [circuitGroups[0]!],
      circuitLive: staleCritLive,
      telemetry: errOnlyTel,
    })
    expect(mixedRackSum.byRack.get('r-net')!.errorRate).toBeCloseTo(2.5, 4)
    expect(mixedRackSum.byRack.get('r-net')!.stale).toBe(false)
  })

  test('test_summarizeSiteTelemetry_internalDownAndDiscards_propagatesThroughTrunksCorridorsRacksAndTooltips', () => {
    // 1. Operational DOWN spine uplink (leaf to spine)
    const downTel: SiteTelemetry = {
      devices: {
        'ams1-lf-01': {
          Ethernet49: { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, operState: 'NOT_PRESENT' },
        },
        'ams1-sp-01': {
          Ethernet1: { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, operState: 'DOWN' },
        },
      },
    }
    const downSum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups: [],
      circuitLive: undefined,
      telemetry: downTel,
    })

    const trk = downSum.internalTrunks[0]!
    expect(trk.downCount).toBe(1)
    expect(trk.members[0]!.isDown).toBe(true)
    expect(trk.color).toBe(DOWN_ALERT_COLOR)
    expect(downSum.corridors[0]!.downCount).toBe(1)
    expect(downSum.corridors[0]!.color).toBe(DOWN_ALERT_COLOR)
    expect(downSum.byRack.get('r-srv')!.downCount).toBe(1)
    expect(downSum.byRack.get('r-srv')!.color).toBe(DOWN_ALERT_COLOR)
    expect(downSum.byRack.get('r-net')!.downCount).toBe(1)
    expect(downSum.totals.internalDownCount).toBe(1)
    expect(formatInternalTrunkTooltip(trk).alert).toContain('DOWN')
    expect(formatCorridorTooltip(downSum.corridors[0]!).alert).toContain('DOWN')

    // 2. Active discards without errors or down -> static amber Tier 3 warn
    const discTel: SiteTelemetry = {
      devices: {
        'ams1-sp-01': {
          Ethernet1: { rxBps: 1e9, txBps: 2e9, capacityBps: 100e9, stale: false, txDiscardsRate: 953 },
        },
      },
    }
    const discSum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [netRack, srvRack],
      cables,
      lldpSegments: [],
      circuitGroups: [],
      circuitLive: undefined,
      telemetry: discTel,
    })
    expect(discSum.internalTrunks[0]!.downCount).toBe(0)
    expect(discSum.internalTrunks[0]!.errorRate).toBe(0)
    expect(discSum.internalTrunks[0]!.discardRate).toBeCloseTo(953, 1)
    expect(discSum.internalTrunks[0]!.color).toBe('#d97706')
    expect(discSum.totals.internalDiscardCount).toBe(1)
    expect(formatInternalTrunkTooltip(discSum.internalTrunks[0]!).alert).toContain('953 disc/s')
  })
})

describe('shouldUseCorridorLod', () => {
  test('test_shouldUseCorridorLod_smallOrSingleRoomSite_returnsFalse', () => {
    expect(
      shouldUseCorridorLod({
        corridorCount: 0,
        rackCount: 50,
        siteViewDistance: 30,
        span: 20,
        lens: 'all',
        focusedRackId: null,
        hoveredSiteLinkKey: null,
        selectedSiteInternalKey: null,
      }),
    ).toBe(false)

    expect(
      shouldUseCorridorLod({
        corridorCount: 2,
        rackCount: 6,
        siteViewDistance: 20,
        span: 10,
        lens: 'all',
        focusedRackId: null,
        hoveredSiteLinkKey: null,
        selectedSiteInternalKey: null,
      }),
    ).toBe(false)
  })

  test('test_shouldUseCorridorLod_largeMultiRoomOverview_returnsTrueAndSplitsOnZoomOrSelectionNotRackHover', () => {
    const base = {
      corridorCount: 2,
      rackCount: 50,
      siteViewDistance: null as number | null,
      span: 20,
      lens: 'all' as const,
      focusedRackId: null as string | null,
      hoveredSiteLinkKey: null as string | null,
      selectedSiteInternalKey: null as string | null,
    }
    expect(shouldUseCorridorLod(base)).toBe(true)
    // Zooming in splits into individual rack-to-rack trays
    expect(shouldUseCorridorLod({ ...base, siteViewDistance: 12 })).toBe(false)
    // Selecting an internal trunk OR a corridor expands rack trays in 3D
    expect(shouldUseCorridorLod({ ...base, selectedSiteInternalKey: 'int:A|B' })).toBe(false)
    expect(shouldUseCorridorLod({ ...base, selectedSiteInternalKey: 'cor:a|b' })).toBe(false)
    // Hovering a rack does NOT tear down the whole hall's corridors (avoids 50-rack flicker!)
    expect(shouldUseCorridorLod({ ...base, focusedRackId: 'r-net' })).toBe(true)
    // Hovering a corridor itself keeps corridor mode active so it doesn't flicker
    expect(shouldUseCorridorLod({ ...base, hoveredSiteLinkKey: 'cor:a|b' })).toBe(true)
    // DC lens shows border rack detail directly
    expect(shouldUseCorridorLod({ ...base, lens: 'dc' })).toBe(false)
  })
})

describe('summarizeSiteTelemetry stability & deterministic sorting', () => {
  test('test_corridorsSort_equalRateAndCount_breaksTieDeterministicallyByKey', () => {
    const rA = mkRack('r-a', 'R-A', 'Hall A', [WT_DEV({ id: 'd-a', name: 'sw-a', roleName: 'spine', position: 1, uHeight: 1 })])
    const rB = mkRack('r-b', 'R-B', 'Hall B', [WT_DEV({ id: 'd-b', name: 'sw-b', roleName: 'leaf', position: 1, uHeight: 1 })])
    const rC = mkRack('r-c', 'R-C', 'Hall C', [WT_DEV({ id: 'd-c', name: 'sw-c', roleName: 'spine', position: 1, uHeight: 1 })])
    const rD = mkRack('r-d', 'R-D', 'Hall D', [WT_DEV({ id: 'd-d', name: 'sw-d', roleName: 'leaf', position: 1, uHeight: 1 })])
    // Give cables in reverse order AND give sw-c slightly higher bps on poll 1? No: equal bps and count,
    // reverse input order so missing tie-breaker keeps cor:Hall C|Hall D first!
    // Even better: also give sw-c slightly higher bps on another trunk? Wait: equal peakBps (10G) and linkCount (1).
    const reversedCables: SiteCable[] = [
      {
        id: 'c-cd',
        type: 'smf',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Eth1', deviceName: 'sw-c', rackName: 'R-C', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
        b: { kind: 'device', name: 'Eth1', deviceName: 'sw-d', rackName: 'R-D', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      },
      {
        id: 'c-ab',
        type: 'smf',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Eth1', deviceName: 'sw-a', rackName: 'R-A', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
        b: { kind: 'device', name: 'Eth1', deviceName: 'sw-b', rackName: 'R-B', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      },
    ]
    // Give R-C->R-D and R-A->R-B identical corridor peakBps (10G) and linkCount (1),
    // but internalTrunks sorts R-A|R-B before R-C|R-D unless we make cor:Hall C|Hall D's trunk appear first via higher trunk count?
    // Wait: to test corridors.sort tie-breaking independently of internalTrunks key order, name the racks in Hall A|Hall B "R-Z1/R-Z2"
    // so internalTrunks puts R-A1|R-A2 (Hall C|Hall D) FIRST, while corridors key 'cor:Hall A|Hall B' < 'cor:Hall C|Hall D'!
    const rZ1 = mkRack('r-z1', 'R-Z1', 'Hall A', [WT_DEV({ id: 'd-z1', name: 'sw-z1', roleName: 'spine', position: 1, uHeight: 1 })])
    const rZ2 = mkRack('r-z2', 'R-Z2', 'Hall B', [WT_DEV({ id: 'd-z2', name: 'sw-z2', roleName: 'leaf', position: 1, uHeight: 1 })])
    const cables2: SiteCable[] = [
      {
        id: 'c-cd',
        type: 'smf',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Eth1', deviceName: 'sw-c', rackName: 'R-C', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
        b: { kind: 'device', name: 'Eth1', deviceName: 'sw-d', rackName: 'R-D', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      },
      {
        id: 'c-ab',
        type: 'smf',
        status: 'CONNECTED',
        color: '',
        a: { kind: 'device', name: 'Eth1', deviceName: 'sw-z1', rackName: 'R-Z1', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
        b: { kind: 'device', name: 'Eth1', deviceName: 'sw-z2', rackName: 'R-Z2', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
      },
    ]
    void rA
    void rB
    void reversedCables
    const sum = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [rC, rD, rZ1, rZ2],
      cables: cables2,
      lldpSegments: [],
      circuitGroups: [],
      circuitLive: undefined,
      telemetry: {
        devices: {
          'sw-c': { Eth1: { rxBps: 10e9, txBps: 10e9, capacityBps: 100e9, stale: false } },
          'sw-z1': { Eth1: { rxBps: 10e9, txBps: 10e9, capacityBps: 100e9, stale: false } },
        },
      },
    })
    expect(sum.corridors.map((c) => c.key)).toEqual(['cor:Hall A|Hall B', 'cor:Hall C|Hall D'])

    // Even when sw-c has slightly higher bps on poll 2 (< 1.5x), prevOrder preserves Hall A|Hall B first
    const sum2 = summarizeSiteTelemetry({
      siteName: 'AMS1',
      sites: SITES,
      racks: [rC, rD, rZ1, rZ2],
      cables: cables2,
      lldpSegments: [],
      circuitGroups: [],
      circuitLive: undefined,
      telemetry: {
        devices: {
          'sw-c': { Eth1: { rxBps: 11e9, txBps: 11e9, capacityBps: 100e9, stale: false } },
          'sw-z1': { Eth1: { rxBps: 10e9, txBps: 10e9, capacityBps: 100e9, stale: false } },
        },
      },
      prevOrder: {
        corridors: sum.corridors.map((c) => c.key),
        internalTrunks: sum.internalTrunks.map((t) => t.key),
      },
    })
    expect(sum2.corridors.map((c) => c.key)).toEqual(['cor:Hall A|Hall B', 'cor:Hall C|Hall D'])
  })
})
