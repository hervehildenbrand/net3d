import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WAN_OUTAGES_VERSION,
  canonicalIgpOutageId,
  summarizeCircuitHealth,
  type BgpExternalStub,
  type BgpLinkInfo,
  type CircuitEndHealth,
  type CircuitHealthSummary,
  type LinkOpticSummary,
  type SiteCircuit,
  type TopologyFact,
} from '@net3d/shared'
import {
  collectWanOutageObservations,
  createWanOutageStore,
  createWanOutageTracker,
  type CollectedWanOutageSample,
  type WanOutagePersistedDoc,
  type WanOutageStore,
} from '../src/wan-outages'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'net3d-wan-outages-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeOptic(overrides: Partial<LinkOpticSummary> = {}): LinkOpticSummary {
  return {
    pmd: '100GBASE-LR4',
    vendorPart: 'QSFP28-LR4',
    lanes: 4,
    rxMinDbm: -3.2,
    rxMaxDbm: -2.8,
    txMinDbm: -1.1,
    txMaxDbm: -0.9,
    rxLos: false,
    txFault: false,
    thresholds: null,
    alarms: [],
    severity: 'ok',
    ...overrides,
  }
}

function makeEnd(overrides: Partial<CircuitEndHealth> = {}): CircuitEndHealth {
  return {
    site: 'ory',
    device: 'ory-core-1',
    iface: 'et-0/0/1',
    operState: 'UP',
    adminState: 'UP',
    capacityBps: 100e9,
    rxBps: 25e9,
    txBps: 22e9,
    stale: false,
    rxPps: 100_000,
    txPps: 100_000,
    avgRxPktBytes: 500,
    avgTxPktBytes: 500,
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
    optic: makeOptic(),
    ...overrides,
  }
}

function makeCircuit(overrides: Partial<SiteCircuit> = {}): SiteCircuit {
  return {
    id: 'c-1',
    cid: 'CID-1',
    provider: 'Arelion',
    siteA: 'ory',
    siteZ: 'fra2',
    commitRate: 100_000_000,
    status: 'active',
    description: null,
    ...overrides,
  }
}

function makeBgpLink(overrides: Partial<BgpLinkInfo> = {}): BgpLinkInfo {
  return {
    router: 'tls-core-1',
    interface: 'et-0/0/10',
    description: 'TRANSIT: AS3356',
    operState: 'UP',
    adminState: 'UP',
    capacityBps: 100e9,
    rxBps: 10e9,
    txBps: 12e9,
    stale: false,
    health: null,
    ...overrides,
  }
}

function makeStub(overrides: Partial<BgpExternalStub> = {}): BgpExternalStub {
  return {
    id: 'tls:transit:3356',
    site: 'tls',
    category: 'transit',
    label: 'Lumen · AS3356',
    asn: 3356,
    asns: [3356],
    routers: ['tls-core-1'],
    interfaces: ['tls-core-1:et-0/0/10'],
    ipv4: { received: 900_000, installed: 900_000, sent: 120 },
    ipv6: { received: 200_000, installed: 200_000, sent: 40 },
    sessionsUp: 2,
    sessionsTotal: 2,
    stale: false,
    scrubActive: false,
    live: { rxBps: 10e9, txBps: 12e9, capacityBps: 100e9, stale: false },
    links: [makeBgpLink()],
    exchanges: [],
    sessions: [],
    ...overrides,
  }
}

describe('server/wan-outages', () => {
  it('test_collectWanOutageObservations_backboneTransitIxPniAndStandbyScrub', () => {
    const circuits: SiteCircuit[] = [
      makeCircuit({ id: '1', cid: 'CID-DOWN', provider: 'Arelion', siteA: 'ory', siteZ: 'fra2' }),
      makeCircuit({ id: '2', cid: 'CID-ADMIN', provider: 'Zayo', siteA: 'ory', siteZ: 'lon' }),
      makeCircuit({ id: '3', cid: 'CID-UP', provider: 'EU Networks', siteA: 'ams', siteZ: 'fra2' }),
    ]
    const circuitHealthByCid = new Map<string, CircuitHealthSummary>([
      [
        'CID-DOWN',
        summarizeCircuitHealth([
          makeEnd({
            site: 'ory',
            device: 'ory-core-1',
            iface: 'et-0/0/1',
            operState: 'DOWN',
            adminState: 'UP',
            optic: makeOptic({ rxLos: true, severity: 'crit' }),
          }),
          makeEnd({
            site: 'fra2',
            device: 'fra2-core-1',
            iface: 'et-0/0/2',
            operState: 'DOWN',
            adminState: 'UP',
          }),
        ]),
      ],
      [
        'CID-ADMIN',
        summarizeCircuitHealth([
          makeEnd({
            site: 'ory',
            device: 'ory-core-1',
            iface: 'et-0/0/3',
            operState: 'DOWN',
            adminState: 'DOWN',
          }),
          makeEnd({
            site: 'lon',
            device: 'lon-core-1',
            iface: 'et-0/0/3',
            operState: 'DOWN',
            adminState: 'DOWN',
          }),
        ]),
      ],
      [
        'CID-UP',
        summarizeCircuitHealth([
          makeEnd({ site: 'ams', device: 'ams-core-1', iface: 'et-0/0/4', operState: 'UP', adminState: 'UP' }),
          makeEnd({ site: 'fra2', device: 'fra2-core-1', iface: 'et-0/0/4', operState: 'UP', adminState: 'UP' }),
        ]),
      ],
    ])

    const bgpStubs: BgpExternalStub[] = [
      // Transit stub with 0/2 BGP sessions UP -> down
      makeStub({
        id: 'tls:transit:3356',
        site: 'tls',
        category: 'transit',
        label: 'Lumen · AS3356',
        asn: 3356,
        sessionsUp: 0,
        sessionsTotal: 2,
        links: [makeBgpLink({ router: 'tls-core-1', interface: 'et-0/0/10', operState: 'UP', adminState: 'UP' })],
      }),
      // IXP stub with physical port oper DOWN -> down
      makeStub({
        id: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        label: 'DE-CIX',
        asn: null,
        asns: [6695],
        routers: ['fra2-core-1'],
        interfaces: ['fra2-core-1:et-0/0/20'],
        sessionsUp: 1,
        sessionsTotal: 2,
        links: [makeBgpLink({ router: 'fra2-core-1', interface: 'et-0/0/20', operState: 'DOWN', adminState: 'UP' })],
      }),
      // PNI stub with RX LOS on optic -> down
      makeStub({
        id: 'ory:pni:13335',
        site: 'ory',
        category: 'pni',
        label: 'Cloudflare · AS13335',
        asn: 13335,
        asns: [13335],
        routers: ['ory-core-1'],
        interfaces: ['ory-core-1:et-0/0/21'],
        sessionsUp: 2,
        sessionsTotal: 2,
        links: [
          makeBgpLink({
            router: 'ory-core-1',
            interface: 'et-0/0/21',
            operState: 'UP',
            adminState: 'UP',
            health: {
              ...makeEnd(),
              optic: makeOptic({ rxLos: true, severity: 'crit' }),
            },
          }),
        ],
      }),
      // Standby DDoS scrub stub: 0/2 BGP sessions UP, physical port UP -> NOT down, in observedUpIds
      makeStub({
        id: 'tls:scrub:64400',
        site: 'tls',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        asns: [64400],
        routers: ['tls-core-2'],
        interfaces: ['tls-core-2:et-0/0/30'],
        sessionsUp: 0,
        sessionsTotal: 2,
        scrubActive: false,
        links: [makeBgpLink({ router: 'tls-core-2', interface: 'et-0/0/30', operState: 'UP', adminState: 'UP' })],
      }),
      // DDoS scrub stub with physical port oper-down -> IS down
      makeStub({
        id: 'ams:scrub:64400',
        site: 'ams',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        asns: [64400],
        routers: ['ams-core-2'],
        interfaces: ['ams-core-2:et-0/0/31'],
        sessionsUp: 0,
        sessionsTotal: 2,
        scrubActive: false,
        links: [makeBgpLink({ router: 'ams-core-2', interface: 'et-0/0/31', operState: 'DOWN', adminState: 'UP' })],
      }),
      // Multi-port Transit stub with 1 of 2 ports admin-shut and other port UP -> admin_down naming shut port, NEVER active
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        asns: [1299],
        routers: ['ams-core-1', 'ams-core-2'],
        interfaces: ['ams-core-1:et-0/0/12', 'ams-core-2:et-0/0/12'],
        sessionsUp: 1,
        sessionsTotal: 2,
        links: [
          makeBgpLink({ router: 'ams-core-1', interface: 'et-0/0/12', operState: 'DOWN', adminState: 'DOWN' }),
          makeBgpLink({ router: 'ams-core-2', interface: 'et-0/0/12', operState: 'UP', adminState: 'UP' }),
        ],
      }),
    ]

    const sample = collectWanOutageObservations({
      circuits,
      circuitHealthByCid,
      bgpStubs,
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: true,
    })

    expect(sample.coveredPrefixes).toEqual({ circuit: true, igp: true, bgp: true })

    const byId = new Map(sample.observations.map((o) => [o.id, o]))

    // Backbone down
    const cidDown = byId.get('circuit:CID-DOWN')
    expect(cidDown).toBeDefined()
    expect(cidDown!.state).toBe('down')
    expect(cidDown!.record.category).toBe('backbone')
    expect(cidDown!.record.cids).toEqual(['CID-DOWN'])
    expect(cidDown!.record.reasons.some((r) => r.includes('Port DOWN'))).toBe(true)
    expect(cidDown!.record.reasons.some((r) => r.includes('RX LOS'))).toBe(true)

    // Backbone admin-down
    const cidAdmin = byId.get('circuit:CID-ADMIN')
    expect(cidAdmin).toBeDefined()
    expect(cidAdmin!.state).toBe('admin_down')
    expect(cidAdmin!.record.category).toBe('backbone')
    expect(cidAdmin!.record.reasons.some((r) => r.includes('Admin DOWN'))).toBe(true)

    // Healthy circuit in observedUpIds
    expect(byId.has('circuit:CID-UP')).toBe(false)
    expect(sample.observedUpIds.has('circuit:CID-UP')).toBe(true)

    // Transit / IXP / PNI down
    expect(byId.get('bgp:tls:transit:3356')?.state).toBe('down')
    expect(byId.get('bgp:tls:transit:3356')?.record.category).toBe('transit')
    expect(byId.get('bgp:tls:transit:3356')?.record.reasons.some((r) => r.includes('0/2'))).toBe(true)

    expect(byId.get('bgp:fra2:ixp:DE-CIX')?.state).toBe('down')
    expect(byId.get('bgp:fra2:ixp:DE-CIX')?.record.category).toBe('ixp')

    expect(byId.get('bgp:ory:pni:13335')?.state).toBe('down')
    expect(byId.get('bgp:ory:pni:13335')?.record.category).toBe('pni')
    expect(byId.get('bgp:ory:pni:13335')?.record.reasons.some((r) => r.includes('RX LOS'))).toBe(true)

    // Standby scrub is NOT down and IS in observedUpIds
    expect(byId.has('bgp:tls:scrub:64400')).toBe(false)
    expect(sample.observedUpIds.has('bgp:tls:scrub:64400')).toBe(true)

    // Scrub physical port down IS down
    expect(byId.get('bgp:ams:scrub:64400')?.state).toBe('down')
    expect(byId.get('bgp:ams:scrub:64400')?.record.category).toBe('scrub')

    // Partial 1-of-2 maintenance shut on multi-port Transit enters admin_down naming the shut port, NEVER active
    const partialMaint = byId.get('bgp:ams:transit:1299')
    expect(partialMaint).toBeDefined()
    expect(partialMaint!.state).toBe('admin_down')
    expect(partialMaint!.record.status).toBe('admin_down')
    expect(partialMaint!.record.reasons.some((r) => r.includes('ams-core-1:et-0/0/12'))).toBe(true)
    expect(partialMaint!.record.interfaces).toContain('ams-core-1:et-0/0/12')
  })

  it('test_collectWanOutageObservations_dedupesCircuitAndIgpDownAndSuppressesAdminDownIgp', () => {
    const circuits: SiteCircuit[] = [
      makeCircuit({ id: '1', cid: 'CID-1', siteA: 'ory', siteZ: 'fra2' }),
      makeCircuit({ id: '2', cid: 'CID-ADMIN', siteA: 'ory', siteZ: 'lon' }),
      makeCircuit({ id: '3', cid: 'CID-UP-IGP-DOWN', siteA: 'ams', siteZ: 'lon' }),
    ]
    const circuitHealthByCid = new Map<string, CircuitHealthSummary>([
      [
        'CID-1',
        summarizeCircuitHealth([
          makeEnd({ site: 'ory', device: 'ory-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
          makeEnd({ site: 'fra2', device: 'fra2-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
        ]),
      ],
      [
        'CID-ADMIN',
        summarizeCircuitHealth([
          makeEnd({ site: 'ory', device: 'ory-core-2', iface: 'et-0/0/2', operState: 'DOWN', adminState: 'DOWN' }),
          makeEnd({ site: 'lon', device: 'lon-core-2', iface: 'et-0/0/2', operState: 'DOWN', adminState: 'DOWN' }),
        ]),
      ],
      [
        'CID-UP-IGP-DOWN',
        summarizeCircuitHealth([
          makeEnd({ site: 'ams', device: 'ams-core-1', iface: 'et-0/0/5', operState: 'UP', adminState: 'UP' }),
          makeEnd({ site: 'lon', device: 'lon-core-1', iface: 'et-0/0/5', operState: 'UP', adminState: 'UP' }),
        ]),
      ],
    ])

    const deviceSite: Record<string, string> = {
      'ory-core-1': 'ory',
      'fra2-core-1': 'fra2',
      'ory-core-2': 'ory',
      'lon-core-2': 'lon',
      'ams-core-1': 'ams',
      'lon-core-1': 'lon',
      'mad-core-1': 'mad',
      'zrh-core-1': 'zrh',
      'ams-leaf-1': 'ams',
      'ams-spine-1': 'ams',
      'fra2-core-2': 'fra2',
      'mad-core-2': 'mad',
    }

    const topologyFacts: TopologyFact[] = [
      // Fiber cut IS-IS down between same pair as CID-1 -> fold into circuit:CID-1, no duplicate igp outage
      {
        layer: 'isis',
        device: 'ory-core-1',
        iface: 'et-0/0/1.0',
        remote: 'fra2-core-1',
        remoteIface: null,
        up: false,
        down: true,
        label: 'L2 DOWN',
      },
      // Admin-down circuit pair IS-IS down -> suppressed completely
      {
        layer: 'isis',
        device: 'ory-core-2',
        iface: 'et-0/0/2.0',
        remote: 'lon-core-2',
        remoteIface: null,
        up: false,
        down: true,
        label: 'L2 DOWN',
      },
      // Inter-site OSPF-only down with non-default VRF label while physical circuit is UP -> emits igp:<min>~<max>
      {
        layer: 'ospf',
        device: 'lon-core-1',
        iface: 'et-0/0/5',
        remote: 'ams-core-1',
        remoteIface: 'et-0/0/5',
        up: false,
        down: true,
        label: 'area 10 DOWN (CORP)',
      },
      // Inter-site IS-IS one-way without a documented circuit -> emits igp:<min>~<max>
      {
        layer: 'isis',
        device: 'zrh-core-1',
        iface: 'et-0/0/9',
        remote: 'mad-core-1',
        remoteIface: null,
        up: true,
        oneWay: true,
        label: 'L2 UP',
      },
      // Inter-site IGP UP -> observedUpIds
      {
        layer: 'isis',
        device: 'fra2-core-2',
        iface: 'et-0/0/8',
        remote: 'mad-core-2',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
      },
      // Same-site Arista fabric leaf-spine OSPF down -> ignored
      {
        layer: 'ospf',
        device: 'ams-leaf-1',
        iface: 'Ethernet1',
        remote: 'ams-spine-1',
        remoteIface: 'Ethernet1',
        up: false,
        down: true,
        label: 'area 0 DOWN',
      },
      // Unresolved SVI OSPF down (remote: null) -> ignored
      {
        layer: 'ospf',
        device: 'ams-leaf-1',
        iface: 'Vlan4093',
        remote: null,
        remoteIface: null,
        up: false,
        down: true,
        label: 'area 0 DOWN (CORP)',
      },
      // Stale inter-site IS-IS down -> ignored (neither outage nor up)
      {
        layer: 'isis',
        device: 'ory-core-1',
        iface: 'et-0/0/15',
        remote: 'mad-core-1',
        remoteIface: null,
        up: false,
        down: true,
        stale: true,
        label: 'L2 DOWN stale',
      },
    ]

    const sample = collectWanOutageObservations({
      circuits,
      circuitHealthByCid,
      topologyFacts,
      deviceSite,
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: false,
    })

    const byId = new Map(sample.observations.map((o) => [o.id, o]))

    // Fiber cut folded into circuit:CID-1, no duplicate igp outage
    expect(byId.has('circuit:CID-1')).toBe(true)
    expect(byId.get('circuit:CID-1')!.record.reasons.some((r) => r.includes('IS-IS') && r.includes('L2 DOWN'))).toBe(
      true,
    )
    expect(byId.has(canonicalIgpOutageId('ory-core-1', 'fra2-core-1'))).toBe(false)

    // All-admin-down circuits suppress IGP down
    expect(byId.get('circuit:CID-ADMIN')?.state).toBe('admin_down')
    expect(byId.has(canonicalIgpOutageId('ory-core-2', 'lon-core-2'))).toBe(false)

    // Inter-site OSPF-only down with non-default VRF label emits canonical igp id
    const ospfId = canonicalIgpOutageId('ams-core-1', 'lon-core-1')
    expect(ospfId).toBe('igp:ams-core-1~lon-core-1')
    const ospfObs = byId.get(ospfId)
    expect(ospfObs).toBeDefined()
    expect(ospfObs!.state).toBe('down')
    expect(ospfObs!.record.category).toBe('backbone')
    expect(ospfObs!.record.reasons.some((r) => r.includes('area 10 DOWN (CORP)'))).toBe(true)
    expect(ospfObs!.record.target).toEqual({
      type: 'igp',
      deviceA: 'ams-core-1',
      deviceB: 'lon-core-1',
      siteA: 'ams',
      siteZ: 'lon',
    })

    // Inter-site IS-IS one-way emits canonical igp id
    const oneWayId = canonicalIgpOutageId('mad-core-1', 'zrh-core-1')
    expect(byId.get(oneWayId)?.state).toBe('down')
    expect(byId.get(oneWayId)?.record.reasons.some((r) => r.toLowerCase().includes('one-way'))).toBe(true)

    // Inter-site UP IGP in observedUpIds
    expect(sample.observedUpIds.has(canonicalIgpOutageId('fra2-core-2', 'mad-core-2'))).toBe(true)

    // Same-site, unresolved SVI, and stale IGP facts are all ignored
    expect(byId.has(canonicalIgpOutageId('ams-leaf-1', 'ams-spine-1'))).toBe(false)
    expect(byId.has(canonicalIgpOutageId('ory-core-1', 'mad-core-1'))).toBe(false)
    expect(sample.observedUpIds.has(canonicalIgpOutageId('ory-core-1', 'mad-core-1'))).toBe(false)
  })

  it('test_createWanOutageTracker_lifecycleDownToRecoveredAndDownToAdminDown', () => {
    const tracker = createWanOutageTracker()

    const downObs = collectWanOutageObservations({
      circuits: [makeCircuit({ cid: 'CID-100', siteA: 'ory', siteZ: 'fra2' })],
      circuitHealthByCid: new Map([
        [
          'CID-100',
          summarizeCircuitHealth([
            makeEnd({ site: 'ory', device: 'ory-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
          ]),
        ],
      ]),
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: true,
    })

    // T0: goes down
    const t0 = '2026-12-08T10:00:00.000Z'
    const r0 = tracker.reconcile(downObs, t0)
    expect(r0.version).toBe(WAN_OUTAGES_VERSION)
    expect(r0.active).toHaveLength(1)
    expect(r0.active[0]!.id).toBe('circuit:CID-100')
    expect(r0.active[0]!.startedAt).toBe(t0)
    expect(r0.active[0]!.lastSeenAt).toBe(t0)
    expect(r0.active[0]!.recoveredAt).toBeNull()
    expect(r0.active[0]!.durationSec).toBeNull()
    expect(r0.summary.activeTotal).toBe(1)

    // T0 + 90s: still down -> startedAt preserved, lastSeenAt updated
    const t1 = '2026-12-08T10:01:30.000Z'
    const r1 = tracker.reconcile(downObs, t1)
    expect(r1.active).toHaveLength(1)
    expect(r1.active[0]!.startedAt).toBe(t0)
    expect(r1.active[0]!.lastSeenAt).toBe(t1)

    // T0 + 180s: recovers -> archived with resolution 'recovered' and durationSec 180
    const upSample: CollectedWanOutageSample = {
      observations: [],
      observedUpIds: new Set(['circuit:CID-100']),
      coveredPrefixes: { circuit: true, igp: true, bgp: true },
    }
    const t2 = '2026-12-08T10:03:00.000Z'
    const r2 = tracker.reconcile(upSample, t2)
    expect(r2.active).toHaveLength(0)
    expect(r2.history).toHaveLength(1)
    expect(r2.history[0]!.status).toBe('recovered')
    expect(r2.history[0]!.resolution).toBe('recovered')
    expect(r2.history[0]!.startedAt).toBe(t0)
    expect(r2.history[0]!.recoveredAt).toBe(t2)
    expect(r2.history[0]!.durationSec).toBe(180)
    expect(r2.summary.recovered24h).toBe(1)

    // Second episode: down -> admin_down -> up
    const t3 = '2026-12-08T11:00:00.000Z'
    tracker.reconcile(downObs, t3)

    const adminSample = collectWanOutageObservations({
      circuits: [makeCircuit({ cid: 'CID-100', siteA: 'ory', siteZ: 'fra2' })],
      circuitHealthByCid: new Map([
        [
          'CID-100',
          summarizeCircuitHealth([
            makeEnd({
              site: 'ory',
              device: 'ory-core-1',
              iface: 'et-0/0/1',
              operState: 'DOWN',
              adminState: 'DOWN',
            }),
          ]),
        ],
      ]),
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: true,
    })

    const t4 = '2026-12-08T11:02:00.000Z'
    const r4 = tracker.reconcile(adminSample, t4)
    expect(r4.active).toHaveLength(0)
    expect(r4.adminDown).toHaveLength(1)
    expect(r4.adminDown[0]!.id).toBe('circuit:CID-100')
    expect(r4.adminDown[0]!.status).toBe('admin_down')
    expect(r4.adminDown[0]!.startedAt).toBe(t4)
    expect(r4.history).toHaveLength(2)
    expect(r4.history[0]!.resolution).toBe('admin_down')
    expect(r4.history[0]!.durationSec).toBe(120)
    expect(r4.history[0]!.recoveredAt).toBe(t4)

    // admin_down -> up clears adminDown cleanly WITHOUT adding a fake history entry
    const t5 = '2026-12-08T11:10:00.000Z'
    const r5 = tracker.reconcile(upSample, t5)
    expect(r5.active).toHaveLength(0)
    expect(r5.adminDown).toHaveLength(0)
    expect(r5.history).toHaveLength(2)

    // admin_down -> down moves directly into active without creating a fake history entry
    const t6 = '2026-12-08T11:20:00.000Z'
    tracker.reconcile(adminSample, t6)
    const t7 = '2026-12-08T11:25:00.000Z'
    const r7 = tracker.reconcile(downObs, t7)
    expect(r7.adminDown).toHaveLength(0)
    expect(r7.active).toHaveLength(1)
    expect(r7.active[0]!.startedAt).toBe(t7)
    expect(r7.history).toHaveLength(2)

    // Recover the third episode to keep final snapshot clean
    const t8 = '2026-12-08T11:30:00.000Z'
    tracker.reconcile(upSample, t8)
    const snap = tracker.snapshot(t8)
    expect(snap.summary.activeTotal).toBe(0)
    expect(snap.summary.adminDownTotal).toBe(0)
    expect(snap.summary.recovered24h).toBe(3)
  })

  it('test_createWanOutageTracker_uncoveredScopeAndMissGrace_neverFalseRecovers', () => {
    const dir = makeTempDir()
    const store = createWanOutageStore(dir)

    // Seed tracker with active outages across all 3 prefixes (circuit, igp, bgp)
    const initialTracker = createWanOutageTracker({ store })
    const seedSample = collectWanOutageObservations({
      circuits: [makeCircuit({ cid: 'CID-1', siteA: 'ory', siteZ: 'fra2' })],
      circuitHealthByCid: new Map([
        [
          'CID-1',
          summarizeCircuitHealth([
            makeEnd({ site: 'ory', device: 'ory-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
          ]),
        ],
      ]),
      topologyFacts: [
        {
          layer: 'isis',
          device: 'ams-core-1',
          iface: 'et-0/0/9',
          remote: 'lon-core-1',
          remoteIface: null,
          up: false,
          down: true,
          label: 'L2 DOWN',
        },
      ],
      deviceSite: { 'ams-core-1': 'ams', 'lon-core-1': 'lon' },
      bgpStubs: [
        makeStub({
          id: 'tls:transit:3356',
          sessionsUp: 0,
          sessionsTotal: 2,
          stale: false,
        }),
      ],
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: true,
    })

    const t0 = '2026-12-08T10:00:00.000Z'
    initialTracker.reconcile(seedSample, t0)

    // Simulate server restart / cold boot: hydrate a brand-new tracker from disk
    const restarted = createWanOutageTracker({ store })
    expect(restarted.snapshot(t0).active.map((r) => r.id).sort()).toEqual([
      'bgp:tls:transit:3356',
      'circuit:CID-1',
      'igp:ams-core-1~lon-core-1',
    ])

    // Poll 1: collector 503 / all scopes uncovered -> NOTHING may recover!
    const t1 = '2026-12-08T10:01:00.000Z'
    const rUncovered = restarted.reconcile(
      {
        observations: [],
        observedUpIds: new Set(),
        coveredPrefixes: { circuit: false, igp: false, bgp: false },
      },
      t1,
    )
    expect(rUncovered.active).toHaveLength(3)
    expect(rUncovered.history).toHaveLength(0)

    // Poll 2: only bgp is covered, and bgp:tls:transit:3356 is a covered miss (neither down nor in observedUpIds)
    // -> 1st covered miss MUST hold active!
    const t2 = '2026-12-08T10:02:00.000Z'
    const rMiss1 = restarted.reconcile(
      {
        observations: [],
        observedUpIds: new Set(),
        coveredPrefixes: { circuit: false, igp: false, bgp: true },
      },
      t2,
    )
    expect(rMiss1.active).toHaveLength(3)
    expect(rMiss1.history).toHaveLength(0)

    // Poll 3: 2nd consecutive covered miss for bgp -> missing data is no recovery, it stays active as not observed
    const t3 = '2026-12-08T10:03:00.000Z'
    const rMiss2 = restarted.reconcile(
      {
        observations: [],
        observedUpIds: new Set(),
        coveredPrefixes: { circuit: false, igp: false, bgp: true },
      },
      t3,
    )
    expect(rMiss2.active.map((r) => r.id).sort()).toEqual([
      'bgp:tls:transit:3356',
      'circuit:CID-1',
      'igp:ams-core-1~lon-core-1',
    ])
    expect(rMiss2.active.find((r) => r.id === 'bgp:tls:transit:3356')!.unobservedSince).toBe(t2)
    expect(rMiss2.history).toHaveLength(0)

    // Verify miss count resets when re-observed down: 1st covered miss on circuit, then observed down, then 1st miss again -> still active!
    const t4 = '2026-12-08T10:04:00.000Z'
    restarted.reconcile(
      {
        observations: [],
        observedUpIds: new Set(),
        coveredPrefixes: { circuit: true, igp: false, bgp: false },
      },
      t4,
    )
    expect(restarted.snapshot(t4).active.some((r) => r.id === 'circuit:CID-1')).toBe(true)

    const circuitOnlyDown = seedSample.observations.filter((o) => o.id === 'circuit:CID-1')
    const t5 = '2026-12-08T10:05:00.000Z'
    restarted.reconcile(
      {
        observations: circuitOnlyDown,
        observedUpIds: new Set(),
        coveredPrefixes: { circuit: true, igp: false, bgp: false },
      },
      t5,
    )

    const t6 = '2026-12-08T10:06:00.000Z'
    const rResetMiss = restarted.reconcile(
      {
        observations: [],
        observedUpIds: new Set(),
        coveredPrefixes: { circuit: true, igp: false, bgp: false },
      },
      t6,
    )
    expect(rResetMiss.active.some((r) => r.id === 'circuit:CID-1')).toBe(true)
  })

  it('test_createWanOutageTracker_prunesHistoryByCountAndAge', () => {
    const tracker = createWanOutageTracker({
      maxHistory: 3,
      maxHistoryAgeMs: 3_600_000, // 1 hour
    })

    const mkDown = (cid: string): CollectedWanOutageSample =>
      collectWanOutageObservations({
        circuits: [makeCircuit({ cid, siteA: 'ory', siteZ: 'fra2' })],
        circuitHealthByCid: new Map([
          [
            cid,
            summarizeCircuitHealth([
              makeEnd({ site: 'ory', device: 'ory-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
            ]),
          ],
        ]),
        circuitsCovered: true,
        topologyCovered: false,
        bgpCovered: false,
      })

    const mkUp = (cid: string): CollectedWanOutageSample => ({
      observations: [],
      observedUpIds: new Set([`circuit:${cid}`]),
      coveredPrefixes: { circuit: true, igp: false, bgp: false },
    })

    // Outage 1: old (recovered 2 hours before final poll) -> pruned by age
    tracker.reconcile(mkDown('CID-OLD'), '2026-12-08T08:00:00.000Z')
    tracker.reconcile(mkUp('CID-OLD'), '2026-12-08T08:05:00.000Z')

    // Recover CID-R1 at 09:20 (>1h after CID-OLD's 08:05 recovery): total count would be 2 <= maxHistory(3),
    // isolating maxHistoryAgeMs pruning from maxHistory count pruning.
    tracker.reconcile(mkDown('CID-R1'), '2026-12-08T09:15:00.000Z')
    const afterR1 = tracker.reconcile(mkUp('CID-R1'), '2026-12-08T09:20:00.000Z')
    expect(afterR1.history.map((h) => h.id)).toEqual(['circuit:CID-R1'])

    // 3 more recent outages within the 1h window -> total 4 recent, capped to newest 3 by maxHistory
    const moreRecent = [
      ['CID-R2', '2026-12-08T09:25:00.000Z', '2026-12-08T09:30:00.000Z'],
      ['CID-R3', '2026-12-08T09:35:00.000Z', '2026-12-08T09:40:00.000Z'],
      ['CID-R4', '2026-12-08T09:45:00.000Z', '2026-12-08T09:50:00.000Z'],
    ] as const

    let last = afterR1
    for (const [cid, start, end] of moreRecent) {
      tracker.reconcile(mkDown(cid), start)
      last = tracker.reconcile(mkUp(cid), end)
    }

    expect(last.history.map((h) => h.id)).toEqual(['circuit:CID-R4', 'circuit:CID-R3', 'circuit:CID-R2'])
  })

  it('test_collectWanOutageObservations_staleOrNullCircuitAndStaleBgpLink_neverBypassMissGrace', () => {
    const tracker = createWanOutageTracker()
    const circuits: SiteCircuit[] = [
      makeCircuit({ id: '1', cid: 'CID-STALE', siteA: 'ory', siteZ: 'fra2' }),
      makeCircuit({ id: '2', cid: 'CID-NULL', siteA: 'ams', siteZ: 'lon' }),
    ]

    // T0: seed active circuit outages and a physical-port-down Transit stub outage
    const downSample = collectWanOutageObservations({
      circuits,
      circuitHealthByCid: new Map([
        [
          'CID-STALE',
          summarizeCircuitHealth([
            makeEnd({ site: 'ory', device: 'ory-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
          ]),
        ],
        [
          'CID-NULL',
          summarizeCircuitHealth([
            makeEnd({ site: 'ams', device: 'ams-core-1', iface: 'et-0/0/2', operState: 'DOWN', adminState: 'UP' }),
          ]),
        ],
      ]),
      bgpStubs: [
        makeStub({
          id: 'tls:transit:3356',
          sessionsUp: 1,
          sessionsTotal: 2,
          stale: false,
          links: [makeBgpLink({ router: 'tls-core-1', interface: 'et-0/0/10', operState: 'DOWN', adminState: 'UP', stale: false })],
        }),
      ],
      circuitsCovered: true,
      topologyCovered: false,
      bgpCovered: true,
    })
    tracker.reconcile(downSample, '2026-12-08T10:00:00.000Z')

    // T1: circuit ends become stale or report null operState; BGP stub stays fresh but its physical link is stale
    const stalePoll = collectWanOutageObservations({
      circuits,
      circuitHealthByCid: new Map([
        [
          'CID-STALE',
          summarizeCircuitHealth([
            makeEnd({
              site: 'ory',
              device: 'ory-core-1',
              iface: 'et-0/0/1',
              operState: 'UP',
              adminState: 'UP',
              stale: true,
            }),
          ]),
        ],
        [
          'CID-NULL',
          summarizeCircuitHealth([
            makeEnd({
              site: 'ams',
              device: 'ams-core-1',
              iface: 'et-0/0/2',
              operState: null,
              adminState: 'UP',
              stale: false,
            }),
          ]),
        ],
      ]),
      bgpStubs: [
        makeStub({
          id: 'tls:transit:3356',
          sessionsUp: 2,
          sessionsTotal: 2,
          stale: false,
          links: [
            makeBgpLink({
              router: 'tls-core-1',
              interface: 'et-0/0/10',
              operState: 'UP',
              adminState: 'UP',
              stale: true,
            }),
          ],
        }),
      ],
      circuitsCovered: true,
      topologyCovered: false,
      bgpCovered: true,
    })

    // None of them may enter observedUpIds
    expect(stalePoll.observedUpIds.has('circuit:CID-STALE')).toBe(false)
    expect(stalePoll.observedUpIds.has('circuit:CID-NULL')).toBe(false)
    expect(stalePoll.observedUpIds.has('bgp:tls:transit:3356')).toBe(false)

    // 1st stale/null poll MUST hold all 3 active via 2-miss grace (never immediate false recovery)
    const afterStale = tracker.reconcile(stalePoll, '2026-12-08T10:01:00.000Z')
    expect(afterStale.active.map((r) => r.id).sort()).toEqual([
      'bgp:tls:transit:3356',
      'circuit:CID-NULL',
      'circuit:CID-STALE',
    ])
    expect(afterStale.history).toHaveLength(0)
  })

  it('test_collectWanOutageObservations_igpNormalizesFqdnAndCasingAndIgnoresProtoKeys', () => {
    const circuits: SiteCircuit[] = [
      makeCircuit({ id: '1', cid: 'CID-FQDN', siteA: 'ory', siteZ: 'fra2' }),
    ]
    const circuitHealthByCid = new Map<string, CircuitHealthSummary>([
      [
        'CID-FQDN',
        summarizeCircuitHealth([
          makeEnd({ site: 'ory', device: 'ory-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
          makeEnd({ site: 'fra2', device: 'fra2-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
        ]),
      ],
    ])
    const deviceSite: Record<string, string> = {
      'ory-core-1': 'ory',
      'fra2-core-1': 'fra2',
      'ams-core-1': 'ams',
      'lon-core-1': 'lon',
    }
    const topologyFacts: TopologyFact[] = [
      // FQDN + uppercase casing on fiber-cut pair -> resolves to canonical names and folds into circuit:CID-FQDN
      {
        layer: 'isis',
        device: 'ORY-CORE-1.core.example.net',
        iface: 'et-0/0/1.0',
        remote: 'fra2-core-1.core.example.net',
        remoteIface: null,
        up: false,
        down: true,
        label: 'L2 DOWN',
      },
      // FQDN + uppercase casing on standalone inter-site OSPF down -> emits canonical igp:ams-core-1~lon-core-1
      {
        layer: 'ospf',
        device: 'LON-CORE-1.core.example.net',
        iface: 'et-0/0/5',
        remote: 'AMS-CORE-1.core.example.net',
        remoteIface: 'et-0/0/5',
        up: false,
        down: true,
        label: 'area 10 DOWN (CORP)',
      },
      // Prototype keys must never resolve via Object.prototype
      {
        layer: 'isis',
        device: 'constructor',
        iface: 'et-0/0/9',
        remote: 'toString',
        remoteIface: null,
        up: false,
        down: true,
        label: 'L2 DOWN',
      },
    ]

    const sample = collectWanOutageObservations({
      circuits,
      circuitHealthByCid,
      topologyFacts,
      deviceSite,
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: false,
    })

    const byId = new Map(sample.observations.map((o) => [o.id, o]))

    // Fiber cut folded into circuit:CID-FQDN, NO duplicate igp outage
    expect(byId.get('circuit:CID-FQDN')?.record.reasons.some((r) => r.includes('ory-core-1:et-0/0/1.0 IS-IS L2 DOWN'))).toBe(true)
    expect(byId.has(canonicalIgpOutageId('ory-core-1', 'fra2-core-1'))).toBe(false)

    // Standalone FQDN OSPF down resolved to canonical device names and sites
    const igpObs = byId.get('igp:ams-core-1~lon-core-1')
    expect(igpObs).toBeDefined()
    expect(igpObs!.state).toBe('down')
    expect(igpObs!.record.target).toEqual({
      type: 'igp',
      deviceA: 'ams-core-1',
      deviceB: 'lon-core-1',
      siteA: 'ams',
      siteZ: 'lon',
    })
    expect(igpObs!.record.reasons).toContain('lon-core-1:et-0/0/5 OSPF area 10 DOWN (CORP)')

    // Prototype keys ignored
    expect(byId.has('igp:constructor~toString')).toBe(false)
  })

  it('test_createWanOutageStore_roundTripAtomicCorruptFallbackAndWriteFailure', () => {
    const dir = makeTempDir()
    const store = createWanOutageStore(dir)
    expect(store.get()).toBeNull()

    // Spy on writes via wrapping store to verify immediate vs throttled heartbeat persistence
    let putCalls = 0
    const trackedStore: WanOutageStore = {
      get: () => store.get(),
      put: (doc) => {
        putCalls++
        store.put(doc)
      },
    }

    const tracker = createWanOutageTracker({
      store: trackedStore,
      heartbeatPersistMs: 300_000,
    })

    // Include IPv4 and IPv6 addresses in untrusted upstream fields to verify redaction
    const sampleWithIps = collectWanOutageObservations({
      circuits: [
        makeCircuit({
          cid: 'CID-SEC',
          provider: 'Carrier 192.0.2.42 / 2001:db8::1',
          siteA: 'ory',
          siteZ: 'fra2',
        }),
      ],
      circuitHealthByCid: new Map([
        [
          'CID-SEC',
          summarizeCircuitHealth([
            makeEnd({
              site: 'ory',
              device: 'ory-core-1',
              iface: 'et-0/0/1',
              operState: 'DOWN',
              adminState: 'UP',
            }),
          ]),
        ],
      ]),
      topologyFacts: [
        {
          layer: 'ospf',
          device: 'ams-core-1',
          iface: 'et-0/0/7',
          remote: 'lon-core-1',
          remoteIface: 'et-0/0/7',
          up: false,
          down: true,
          label: 'area 0 DOWN (VRF_10.10.20.1)',
        },
      ],
      deviceSite: { 'ams-core-1': 'ams', 'lon-core-1': 'lon' },
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: true,
    })

    // Structural change -> persists immediately
    tracker.reconcile(sampleWithIps, '2026-12-08T10:00:00.000Z')
    expect(putCalls).toBe(1)

    // Verify atomic file exists and no leftover .tmp files
    const targetPath = join(dir, 'wan-outages.json')
    expect(existsSync(targetPath)).toBe(true)
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])

    // Verify ZERO IPv4/IPv6 addresses in persisted JSON
    const rawJson = readFileSync(targetPath, 'utf8')
    expect(rawJson).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)
    expect(rawJson).not.toContain('2001:db8::1')
    expect(rawJson).not.toContain('192.0.2.42')
    expect(rawJson).not.toContain('10.10.20.1')

    // Heartbeat-only update within 300s -> throttled (no extra write)
    tracker.reconcile(sampleWithIps, '2026-12-08T10:02:00.000Z')
    expect(putCalls).toBe(1)

    // Reason change within 300s -> persists immediately (not throttled)
    const sampleWithAddedReason: CollectedWanOutageSample = {
      ...sampleWithIps,
      observations: sampleWithIps.observations.map((o) =>
        o.id === 'circuit:CID-SEC'
          ? { ...o, record: { ...o.record, reasons: [...o.record.reasons, 'ory-core-1:et-0/0/1 RX LOS'] } }
          : o,
      ),
    }
    tracker.reconcile(sampleWithAddedReason, '2026-12-08T10:03:00.000Z')
    expect(putCalls).toBe(2)

    // Heartbeat-only update within 300s of previous persist -> throttled
    tracker.reconcile(sampleWithAddedReason, '2026-12-08T10:04:00.000Z')
    expect(putCalls).toBe(2)

    // Heartbeat-only update after 300s -> persists
    tracker.reconcile(sampleWithAddedReason, '2026-12-08T10:08:01.000Z')
    expect(putCalls).toBe(3)

    // Round-trip reload from disk
    const reloaded = store.get()
    expect(reloaded).not.toBeNull()
    expect(reloaded!.version).toBe(WAN_OUTAGES_VERSION)
    expect(reloaded!.active).toHaveLength(2)
    expect(reloaded!.active[0]!.lastSeenAt).toBe('2026-12-08T10:08:01.000Z')

    // Corrupt JSON fallback -> returns null
    writeFileSync(targetPath, '{not valid json', 'utf8')
    expect(store.get()).toBeNull()

    // Wrong version fallback -> returns null
    const wrongVer: Record<string, unknown> = {
      ...(reloaded as WanOutagePersistedDoc),
      version: 99,
    }
    writeFileSync(targetPath, JSON.stringify(wrongVer), 'utf8')
    expect(store.get()).toBeNull()

    // Non-array fields fallback -> returns null
    writeFileSync(
      targetPath,
      JSON.stringify({
        version: WAN_OUTAGES_VERSION,
        active: 'bad',
        adminDown: [],
        history: [],
        lastPolledAt: null,
        updatedAt: '2026-12-08T10:00:00.000Z',
      }),
      'utf8',
    )
    expect(store.get()).toBeNull()

    // Store write failure is caught and logged via onWarn while tracker stays healthy in memory
    const onWarn = vi.fn()
    const failingStore: WanOutageStore = {
      get: () => null,
      put: () => {
        throw new Error('ENOSPC: no space left on device')
      },
    }
    const resilientTracker = createWanOutageTracker({ store: failingStore, onWarn })
    const resp = resilientTracker.reconcile(sampleWithIps, '2026-12-08T10:10:00.000Z')
    expect(resp.active).toHaveLength(2)
    expect(onWarn).toHaveBeenCalledTimes(1)
    expect(onWarn.mock.calls[0]![0]).toMatch(/ENOSPC/)
  })

  it('test_collectAndReconcile_failedSnapshotDevice_neverFalseRecoversCircuitAfterTwoPolls', () => {
    const tracker = createWanOutageTracker()
    const c1 = makeCircuit({ cid: 'CID-FAIL', siteA: 'ory', siteZ: 'fra2' })
    const c2 = makeCircuit({ cid: 'CID-HEALTHY', siteA: 'ams', siteZ: 'lon' })
    const circuitDevicesByCid = new Map<string, string[]>([
      ['CID-FAIL', ['ory-core-1', 'fra2-core-1']],
      ['CID-HEALTHY', ['ams-core-1', 'lon-core-1']],
    ])

    // T0: both CID-FAIL (ory-core-1 DOWN, fra2-core-1 UP) and CID-HEALTHY (ams-core-1 DOWN) go down
    const t0 = '2026-12-08T10:00:00.000Z'
    const seed = collectWanOutageObservations({
      circuits: [c1, c2],
      circuitHealthByCid: new Map([
        [
          'CID-FAIL',
          summarizeCircuitHealth([
            makeEnd({ site: 'ory', device: 'ory-core-1', iface: 'et-0/0/1', operState: 'DOWN', adminState: 'UP' }),
            makeEnd({ site: 'fra2', device: 'fra2-core-1', iface: 'et-0/0/1', operState: 'UP', adminState: 'UP' }),
          ]),
        ],
        [
          'CID-HEALTHY',
          summarizeCircuitHealth([
            makeEnd({ site: 'ams', device: 'ams-core-1', iface: 'et-0/0/2', operState: 'DOWN', adminState: 'UP' }),
          ]),
        ],
      ]),
      circuitDevicesByCid,
      circuitsCovered: true,
      topologyCovered: true,
      bgpCovered: true,
    })
    const r0 = tracker.reconcile(seed, t0)
    expect(r0.active.map((r) => r.id).sort()).toEqual(['circuit:CID-FAIL', 'circuit:CID-HEALTHY'])

    // T1..T3: ory-core-1 fails /interface-snapshots completely (CID-FAIL omitted from healthByCid on T1-T2,
    // and only healthy far-end fra2-core-1 present on T3), while CID-HEALTHY recovers cleanly on T1.
    const failedSet = new Set(['ory-core-1'])
    for (const [ts, healthMap] of [
      [
        '2026-12-08T10:01:00.000Z',
        new Map([
          [
            'CID-HEALTHY',
            summarizeCircuitHealth([
              makeEnd({ site: 'ams', device: 'ams-core-1', iface: 'et-0/0/2', operState: 'UP', adminState: 'UP' }),
            ]),
          ],
        ]),
      ],
      ['2026-12-08T10:02:00.000Z', new Map()],
      [
        '2026-12-08T10:03:00.000Z',
        new Map([
          [
            'CID-FAIL',
            summarizeCircuitHealth([
              makeEnd({ site: 'fra2', device: 'fra2-core-1', iface: 'et-0/0/1', operState: 'UP', adminState: 'UP' }),
            ]),
          ],
        ]),
      ],
    ] as const) {
      const sample = collectWanOutageObservations({
        circuits: [c1, c2],
        circuitHealthByCid: healthMap,
        circuitDevicesByCid,
        failedCircuitDevices: failedSet,
        circuitsCovered: true,
        topologyCovered: true,
        bgpCovered: true,
      })
      const resp = tracker.reconcile(sample, ts)
      expect(resp.active.map((r) => r.id)).toEqual(['circuit:CID-FAIL'])
      expect(resp.history.map((r) => r.id)).toEqual(['circuit:CID-HEALTHY'])
    }
  })
})

describe('an outage ends only when the link is seen up', () => {
  const T0 = Date.parse('2026-12-17T10:00:00Z')
  const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
  const DAY = 86_400
  const SITE = { 'ams-r1': 'AMS1', 'fra-r1': 'FRA1' }
  const fact = (over: Partial<TopologyFact> = {}): TopologyFact => ({
    layer: 'isis', device: 'ams-r1', iface: 'et-0/0/1', remote: 'fra-r1', remoteIface: null,
    up: false, down: true, label: 'L2 DOWN', ...over,
  })
  const igp = (facts: TopologyFact[]) =>
    collectWanOutageObservations({
      topologyFacts: facts, deviceSite: SITE, circuitsCovered: false, topologyCovered: true, bgpCovered: false,
    })
  const circuits = (end: Partial<CircuitEndHealth> | null, status = 'active', facts: TopologyFact[] = []) =>
    collectWanOutageObservations({
      circuits: [makeCircuit({ siteA: 'AMS1', siteZ: 'FRA1', status })],
      circuitHealthByCid: end
        ? new Map([['CID-1', summarizeCircuitHealth([
            makeEnd({ site: 'AMS1', device: 'ams-r1', ...end }), makeEnd({ site: 'FRA1', device: 'fra-r1', ...end }),
          ])]])
        : new Map(),
      topologyFacts: facts, deviceSite: SITE, circuitsCovered: true, topologyCovered: facts.length > 0, bgpCovered: false,
    })
  const scrub = (links: BgpLinkInfo[], failed: string[] = []) =>
    collectWanOutageObservations({
      bgpStubs: [makeStub({ id: 'ams1:scrub:64400', category: 'scrub', routers: ['r1'], sessionsUp: 0, sessionsTotal: 2, links })],
      failedBgpDevices: new Set(failed), circuitsCovered: false, topologyCovered: false, bgpCovered: true,
    })
  const SCRUB_DOWN = makeBgpLink({ router: 'r1', operState: 'DOWN' })

  it('test_reconcile_adjacencyDeletedByRouter_isNotARecovery', () => {
    const tr = createWanOutageTracker()
    tr.reconcile(igp([fact()]), at(0))
    tr.reconcile(igp([]), at(5))
    const r = tr.reconcile(igp([]), at(10))
    expect(r.history).toEqual([])
    expect(r.active).toMatchObject([{ startedAt: at(0), lastSeenAt: at(0), unobservedSince: at(5) }])
    expect(tr.reconcile(igp([fact({ up: true, down: undefined })]), at(15))).toMatchObject({
      active: [], history: [{ resolution: 'recovered', recoveredAt: at(15) }],
    })
  })

  it('test_collectWanOutageObservations_errorsBeforeTheCut_areNotStoredOnTheDownPort', () => {
    const sample = circuits({ operState: 'DOWN', rxErrorsRate: 0.5, rxFcsErrorsRate: 0.5 })
    expect(sample.observations.map((o) => o.record.reasons)).toEqual([['ams-r1:et-0/0/1 Port DOWN', 'fra-r1:et-0/0/1 Port DOWN']])
  })

  it('test_reconcile_circuitPortDataDisappears_isNotARecovery', () => {
    const tr = createWanOutageTracker()
    tr.reconcile(circuits({ operState: 'DOWN' }), at(0))
    tr.reconcile(circuits(null), at(5))
    expect(tr.reconcile(circuits(null), at(10))).toMatchObject({ active: [{ id: 'circuit:CID-1' }], history: [] })
  })

  it('test_reconcile_scrubPortWithoutInterfaceData_staysActive', () => {
    const tr = createWanOutageTracker()
    expect(tr.reconcile(scrub([SCRUB_DOWN]), at(0)).active).toHaveLength(1)
    expect(tr.reconcile(scrub([]), at(5)).active).toHaveLength(1)
    // the router's interface query failed: nothing was looked at, so nothing is "not observed"
    const held = createWanOutageTracker()
    held.reconcile(scrub([SCRUB_DOWN]), at(0))
    expect(held.reconcile(scrub([], ['r1']), at(5)).active[0]!.unobservedSince).toBeUndefined()
  })

  it('test_reconcile_collectorRestartDuringOutage_keepsStartedAt', () => {
    const tr = createWanOutageTracker()
    tr.reconcile(igp([fact()]), at(0))
    for (let i = 1; i <= 5; i++) tr.reconcile(igp([]), at(i * 5))
    const r = tr.reconcile(igp([fact()]), at(30))
    expect(r.active).toHaveLength(1)
    expect(r.active[0]).toMatchObject({ startedAt: at(0), lastSeenAt: at(30) })
    expect(r.active[0]!.unobservedSince).toBeUndefined()
    expect(r.history).toEqual([])
  })

  it('test_reconcile_unobservedSevenDays_closesAsNotObserved', () => {
    const tr = createWanOutageTracker()
    tr.reconcile(igp([fact()]), at(0))
    tr.reconcile(igp([]), at(60))
    expect(tr.reconcile(igp([]), at(6 * DAY)).active).toHaveLength(1)
    const r = tr.reconcile(igp([]), at(60 + 7 * DAY + 1))
    expect(r.active).toEqual([])
    expect(r.history).toMatchObject([{ resolution: 'not_observed', recoveredAt: at(60), durationSec: 60 }])
    expect(r.summary.recovered24h).toBe(0)
  })

  it('test_reconcile_circuitNoLongerActiveInNetBox_closesAsNotObserved', () => {
    const tr = createWanOutageTracker()
    tr.reconcile(circuits({ operState: 'DOWN' }), at(0))
    const r = tr.reconcile(circuits({ operState: 'DOWN' }, 'offline'), at(5))
    expect(r).toMatchObject({ active: [], history: [{ resolution: 'not_observed', recoveredAt: at(5) }] })
    expect(r.summary.recovered24h).toBe(0)
  })

  it('test_reconcile_igpOutageCoveredByItsCircuit_isNotListedTwiceOrRecovered', () => {
    const folded = createWanOutageTracker()
    folded.reconcile(circuits({}, 'active', [fact()]), at(0))
    expect(folded.reconcile(circuits({ operState: 'DOWN' }, 'active', [fact()]), at(5))).toMatchObject({
      active: [{ id: 'circuit:CID-1' }], history: [{ id: 'igp:ams-r1~fra-r1', resolution: 'not_observed' }],
    })
    const shut = createWanOutageTracker()
    shut.reconcile(circuits({}, 'active', [fact()]), at(0))
    expect(shut.reconcile(circuits({ adminState: 'DOWN', operState: 'DOWN' }, 'active', [fact()]), at(5))).toMatchObject({
      active: [], history: [{ id: 'igp:ams-r1~fra-r1', resolution: 'admin_down' }],
    })
  })

  it('test_reconcile_unobservedOutage_survivesRestart', () => {
    const store = createWanOutageStore(makeTempDir())
    const tr = createWanOutageTracker({ store })
    tr.reconcile(igp([fact()]), at(0))
    tr.reconcile(igp([]), at(5))
    expect(createWanOutageTracker({ store }).snapshot().active[0]!.unobservedSince).toBe(at(5))
  })

  it('test_reconcile_fileWithoutUnobservedSince_loads', () => {
    const dir = makeTempDir()
    createWanOutageTracker({ store: createWanOutageStore(dir) }).reconcile(igp([fact()]), at(0))
    expect(readFileSync(join(dir, 'wan-outages.json'), 'utf8')).not.toContain('unobservedSince')
    const tr = createWanOutageTracker({ store: createWanOutageStore(dir) })
    expect(tr.reconcile(igp([]), at(5)).active).toMatchObject([{ startedAt: at(0), unobservedSince: at(5) }])
  })

  // Only a part of the data disappears: what is left is up, but it is not what was down
  const onePort = (cidEnds: Partial<CircuitEndHealth>[]) =>
    collectWanOutageObservations({
      circuits: [makeCircuit({ siteA: 'AMS1', siteZ: 'FRA1' })],
      circuitHealthByCid: new Map([['CID-1', summarizeCircuitHealth(cidEnds.map((e) => makeEnd(e)))]]),
      deviceSite: SITE, circuitsCovered: true, topologyCovered: false, bgpCovered: false,
    })
  const AMS = { site: 'AMS1', device: 'ams-r1' }
  const FRA = { site: 'FRA1', device: 'fra-r1' }

  it('test_reconcile_onlyTheDownCircuitEndLosesData_isNotARecovery', () => {
    const tr = createWanOutageTracker()
    tr.reconcile(onePort([{ ...AMS, operState: 'DOWN' }, FRA]), at(0))
    for (const [i, ends] of [[FRA], [{ ...AMS, operState: null }, FRA]].entries()) {
      expect(tr.reconcile(onePort(ends), at(5 + i))).toMatchObject({ history: [], active: [{ unobservedSince: at(5) }] })
    }
    // repaired by moving the circuit to another port of the same router
    expect(tr.reconcile(onePort([{ ...AMS, iface: 'et-0/0/8' }, FRA]), at(20)).history).toMatchObject([{ resolution: 'recovered' }])
  })

  it('test_reconcile_downTransitPortMissingWhileSessionUp_isNotARecovery', () => {
    const transit = (links: BgpLinkInfo[]) =>
      collectWanOutageObservations({
        bgpStubs: [makeStub({ routers: ['r1'], sessionsUp: 1, sessionsTotal: 2, stale: false, links })],
        circuitsCovered: false, topologyCovered: false, bgpCovered: true,
      })
    const up = makeBgpLink({ router: 'r1', interface: 'et-0/0/2' })
    const tr = createWanOutageTracker()
    tr.reconcile(transit([makeBgpLink({ router: 'r1', interface: 'et-0/0/1', operState: 'DOWN' }), up]), at(0))
    expect(tr.reconcile(transit([]), at(5)).history).toEqual([])
    expect(tr.reconcile(transit([up]), at(10))).toMatchObject({ history: [], active: [{ startedAt: at(0) }] })
    expect(tr.reconcile(transit([makeBgpLink({ router: 'r1', interface: 'et-0/0/1' }), up]), at(15)).active).toEqual([])
  })

  it('test_reconcile_downAdjacencyDeletedWhileParallelLinkUp_isNotARecovery', () => {
    const parallel = fact({ iface: 'et-0/0/2', up: true, down: undefined, label: 'L2 UP' })
    const tr = createWanOutageTracker()
    tr.reconcile(igp([fact(), parallel]), at(0))
    expect(tr.reconcile(igp([parallel]), at(5))).toMatchObject({ history: [], active: [{ unobservedSince: at(5) }] })
    expect(tr.reconcile(igp([fact({ up: true, down: undefined }), parallel]), at(10)).active).toEqual([])
  })

  it('test_reconcile_oneWayFlagGoneWithoutLinkStateDatabase_isNotARecovery', () => {
    const adj = (over: Partial<TopologyFact>) => fact({ up: true, down: undefined, label: 'L2 UP', ...over })
    const tr = createWanOutageTracker()
    tr.reconcile(igp([adj({ oneWay: true, metric: 10 })]), at(0))
    expect(tr.reconcile(igp([adj({ metric: null })]), at(5))).toMatchObject({ history: [], active: [{ startedAt: at(0) }] })
    expect(tr.reconcile(igp([adj({ metric: 10 })]), at(10)).active).toEqual([])
  })

  it('test_reconcile_topologyPartUnread_opensOutagesButClosesNone', () => {
    const partial = (facts: TopologyFact[]) =>
      collectWanOutageObservations({
        topologyFacts: facts, deviceSite: SITE, circuitsCovered: false, topologyCovered: true, topologyPartial: true, bgpCovered: false,
      })
    const tr = createWanOutageTracker()
    expect(tr.reconcile(partial([fact()]), at(0)).active).toHaveLength(1)
    const r = tr.reconcile(partial([fact({ up: true, down: undefined })]), at(5))
    expect(r).toMatchObject({ history: [], active: [{ startedAt: at(0) }] })
    expect(r.active[0]!.unobservedSince).toBeUndefined()
  })

  it('test_wanOutageStore_notObservedRecord_staysReadableForThePreviousVersion', () => {
    const dir = makeTempDir()
    const tr = createWanOutageTracker({ store: createWanOutageStore(dir) })
    tr.reconcile(circuits({ operState: 'DOWN' }), at(0))
    tr.reconcile(circuits(null, 'offline'), at(5))
    // the previous version drops the whole file when a resolution is not one of its two
    const onDisk = JSON.parse(readFileSync(join(dir, 'wan-outages.json'), 'utf8')) as WanOutagePersistedDoc
    expect(onDisk.history.map((r) => r.resolution)).toEqual([undefined])
    expect(createWanOutageTracker({ store: createWanOutageStore(dir) }).snapshot().history).toMatchObject([
      { id: 'circuit:CID-1', resolution: 'not_observed' },
    ])
  })
})

describe('damaged outage file', () => {
  // As written by the version before unobservedSince existed
  const record = (id: string, over: object = {}) => ({
    id, category: 'backbone', status: 'recovered', title: 't', subtitle: 's', sites: [], devices: [], interfaces: [],
    cids: [], reasons: [], provider: null, asn: null, capacityBps: null, startedAt: '2026-12-16T00:00:00Z',
    lastSeenAt: '2026-12-16T00:00:00Z', recoveredAt: '2026-12-16T01:00:00Z', durationSec: 3600, resolution: 'recovered',
    target: { type: 'circuit', cid: '1', siteA: 'a', siteZ: 'b' }, ...over,
  })
  const ongoing = (id: string) => record(id, { status: 'down', recoveredAt: null, durationSec: null, resolution: undefined })
  const file = (over: object = {}) => ({
    version: 1, active: [ongoing('circuit:1')], adminDown: [], history: [record('circuit:2')], lastPolledAt: null,
    updatedAt: '2026-12-16T01:00:00Z', ...over,
  })
  /** Boot on this file, then save as a running server would. */
  function boot(content: unknown) {
    const dir = makeTempDir()
    const raw = typeof content === 'string' ? content : JSON.stringify(content)
    writeFileSync(join(dir, 'wan-outages.json'), raw, 'utf8')
    const warn = vi.fn()
    const store = createWanOutageStore(dir, warn)
    const { active, adminDown, history } = createWanOutageTracker({ store }).snapshot()
    store.put({ version: WAN_OUTAGES_VERSION, active, adminDown, history, lastPolledAt: null, updatedAt: '2026-12-17T00:00:00Z' })
    const kept = readdirSync(dir).filter((f) => f.startsWith('wan-outages.json.bad-')).map((f) => readFileSync(join(dir, f), 'utf8'))
    return { raw, warnings: warn.mock.calls.map(([msg]) => String(msg)), kept, ids: [active, adminDown, history].map((l) => l.map((r) => r.id)) }
  }

  it('test_wanOutageStore_damagedRecords_losesOnlyThose', () => {
    const { raw, warnings, kept, ids } = boot(
      file({ active: [ongoing('circuit:1'), null], history: [record('circuit:2'), record(''), record('circuit:3', { resolution: 'other' })] }),
    )
    expect(ids).toEqual([['circuit:1'], [], ['circuit:2']])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/3 damaged.*circuit:3/)
    expect(kept).toEqual([raw])
  })

  it.each([
    ['notJson', '{not valid'],
    ['unknownVersion', { ...file(), version: 2 }],
    ['listMissing', { ...file(), active: 'bad' }],
  ])('test_wanOutageStore_unreadableFile_%s_isRenamedNotOverwritten', (_name, content) => {
    const { raw, warnings, kept, ids } = boot(content)
    expect(ids).toEqual([[], [], []])
    expect(kept).toEqual([raw])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/wan-outages\.json\.bad-2/)
  })

  it('test_wanOutageStore_fileFromBeforeUnobserved_loadsCompletely', () => {
    const { warnings, kept, ids } = boot(file())
    expect(ids).toEqual([['circuit:1'], [], ['circuit:2']])
    expect([warnings, kept]).toEqual([[], []])
  })

  // chmod does not deny root: this cannot fail for the right reason as root
  it.skipIf(process.getuid?.() === 0)('test_wanOutageStore_fileCannotBeMoved_saysSoAndStartsEmpty', () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'wan-outages.json'), '{', 'utf8')
    chmodSync(dir, 0o555)
    try {
      const warn = vi.fn()
      expect(createWanOutageStore(dir, warn).get()).toBeNull()
      expect(warn.mock.calls[0]![0]).toMatch(/could not be kept/)
    } finally {
      chmodSync(dir, 0o755)
    }
  })
})
