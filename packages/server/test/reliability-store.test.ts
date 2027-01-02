import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CircuitGroup, TopologyCable, TopologyFact } from '@net3d/shared'
import type { BgpIfaceSnapshot } from '../src/bgp'
import type { CollectorDeviceRecord } from '../src/netstatex'
import {
  createReliabilityStore,
  evaluateBackboneIsisLinks,
  UNSEEN_RETIRE_MS,
  type BackboneEvaluationInput,
  type StoredLinkMeta,
} from '../src/reliability-store'
import { resolveTopology } from '../src/topology'

const tempDirs: string[] = []

function makeTempDir(prefix = 'net3d-reliability-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeDeviceRecord(
  name: string,
  opts: {
    stale?: boolean
    isisState?: string | null // null = omit domains.isis (older collector)
    isisSynced?: boolean // undefined = omit (collector predating the synced flag)
  } = {},
): CollectorDeviceRecord {
  const domains: CollectorDeviceRecord['domains'] =
    opts.isisState === null
      ? {}
      : {
          isis: {
            state: opts.isisState ?? 'LIVE',
            lastReceive: '2026-12-08T10:00:00Z',
            lastError: null,
            ...(opts.isisSynced === undefined ? {} : { synced: opts.isisSynced }),
          },
        }
  return {
    name,
    platform: 'junos',
    stale: opts.stale ?? false,
    lldpLive: true,
    ...(opts.isisState === null ? {} : { domains }),
    facts: {
      hostname: name,
      softwareVersion: '23.4R2',
      bootTime: null,
      lastConfigChange: null,
      clockSkewSeconds: null,
      vendor: 'Juniper',
      model: 'MX204',
      serialNo: 'SN-PRIVATE-99887766',
      hardwareVersion: null,
      description: null,
      lastRebootReason: null,
      lastRebootTime: null,
    },
  }
}

function makeIface(overrides: Partial<BgpIfaceSnapshot> = {}): BgpIfaceSnapshot {
  return {
    rxBps: 1_000_000,
    txBps: 1_000_000,
    capacityBps: 100_000_000_000,
    stale: false,
    operState: 'UP',
    adminState: 'UP',
    ...overrides,
  }
}

const BASE_DEVICE_SITE: Record<string, string> = {
  'ams-r1': 'AMS1',
  'ams-r2': 'AMS1',
  'fra-r1': 'FRA1',
  'par-r1': 'DC1',
}

const CID1_CABLE: TopologyCable = {
  id: 'CID-1',
  a: { deviceName: 'ams-r1', name: 'et-0/0/1' },
  b: { deviceName: 'fra-r1', name: 'et-0/0/2' },
}

const CID1_GROUP: CircuitGroup = {
  siteA: 'AMS1',
  siteZ: 'FRA1',
  count: 1,
  circuitIds: ['101'],
  maxCommitRate: 100_000_000,
  circuits: [
    {
      id: '101',
      cid: 'CID-1',
      provider: 'Lumen',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      commitRate: 100_000_000,
      status: 'active',
      description: null,
    },
  ],
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      chmodSync(dir, 0o755)
    } catch {
      // ignore if already removed or inaccessible
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('evaluateBackboneIsisLinks', () => {
  it('test_evaluateBackboneIsisLinks_bothEndsUpAndTwoWay_reportsUpAndSkipsIntraSite', () => {
    const facts: TopologyFact[] = [
      // Intra-site IS-IS (AMS1 <-> AMS1) — must be excluded
      {
        layer: 'isis',
        device: 'ams-r1',
        iface: 'et-0/0/9.0',
        remote: 'ams-r2',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-08T01:00:00Z',
      },
      {
        layer: 'isis',
        device: 'ams-r2',
        iface: 'et-0/0/9.0',
        remote: 'ams-r1',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-08T01:00:05Z',
      },
      // Inter-site IS-IS matched to CID-1 via canonicalPortName (et-0/0/1.0 -> et-0/0/1)
      {
        layer: 'isis',
        device: 'ams-r1',
        iface: 'et-0/0/1.0',
        remote: 'fra-r1',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-08T08:00:00Z',
      },
      {
        layer: 'isis',
        device: 'fra-r1',
        iface: 'et-0/0/2.0',
        remote: 'ams-r1',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-08T09:15:30Z',
      },
      // Inter-site IS-IS without circuit, matched via bidirectional LLDP physical fact -> port:...
      {
        layer: 'physical',
        device: 'ams-r1',
        iface: 'et-0/0/5',
        remote: 'par-r1',
        remoteIface: 'et-0/0/6',
        up: true,
        label: '',
      },
      {
        layer: 'isis',
        device: 'ams-r1',
        iface: 'et-0/0/5.0',
        remote: 'par-r1',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-08T07:00:00Z',
      },
      {
        layer: 'isis',
        device: 'par-r1',
        iface: 'et-0/0/6.0',
        remote: 'ams-r1',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-08T07:05:00Z',
      },
      // Inter-site IS-IS without circuit or LLDP -> pair:...
      {
        layer: 'isis',
        device: 'fra-r1',
        iface: 'et-0/0/8.0',
        remote: 'par-r1',
        remoteIface: null,
        up: true,
        label: 'L2 UP',
        upSince: '2026-12-08T06:00:00Z',
      },
    ]

    const input: BackboneEvaluationInput = {
      facts,
      circuits: [CID1_CABLE],
      circuitGroups: [CID1_GROUP],
      deviceSite: BASE_DEVICE_SITE,
      interfacesByDevice: {
        'ams-r1': { 'et-0/0/1': makeIface({ capacityBps: 100_000_000_000 }) },
        'fra-r1': { 'et-0/0/2': makeIface({ capacityBps: 100_000_000_000 }) },
      },
      deviceRecords: [
        makeDeviceRecord('ams-r1'),
        makeDeviceRecord('ams-r2'),
        makeDeviceRecord('fra-r1'),
        makeDeviceRecord('par-r1'),
      ],
    }

    const result = evaluateBackboneIsisLinks(input, new Map())

    expect(result.map((l) => l.id)).toEqual([
      'cid:CID-1',
      'pair:fra-r1~par-r1:et-0/0/8',
      'port:ams-r1:et-0/0/5~par-r1:et-0/0/6',
    ])

    const cidLink = result.find((l) => l.id === 'cid:CID-1')!
    expect(cidLink).toMatchObject({
      id: 'cid:CID-1',
      cid: 'CID-1',
      edgeId: 'ams-r1~fra-r1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      provider: 'Lumen',
      capacityBps: 100_000_000_000,
      state: 'up',
      upSince: '2026-12-08T09:15:30Z',
    })
    expect(cidLink.ends).toEqual([
      { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
      { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
    ])

    const portLink = result.find((l) => l.id === 'port:ams-r1:et-0/0/5~par-r1:et-0/0/6')!
    expect(portLink.state).toBe('up')
    expect(portLink.upSince).toBe('2026-12-08T07:05:00Z')
    expect(portLink.edgeId).toBe('ams-r1~par-r1')

    const pairLink = result.find((l) => l.id === 'pair:fra-r1~par-r1:et-0/0/8')!
    expect(pairLink.state).toBe('up')
    expect(pairLink.edgeId).toBe('fra-r1~par-r1')
  })

  it('test_evaluateBackboneIsisLinks_purgedRemovedAdjacencyWithLiveIsisStream_reportsDown', () => {
    const previouslyKnown = new Map<string, StoredLinkMeta>([
      [
        'cid:CID-1',
        {
          id: 'cid:CID-1',
          cid: 'CID-1',
          edgeId: 'ams-r1~fra-r1',
          siteA: 'AMS1',
          siteZ: 'FRA1',
          provider: 'Lumen',
          capacityBps: 100_000_000_000,
          ends: [
            { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
            { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
          ],
        },
      ],
    ])

    // 1. Disappeared from facts (after 10-min netstatex purge) while isis domain stays LIVE -> down
    const livePurged = evaluateBackboneIsisLinks(
      {
        facts: [],
        circuits: [CID1_CABLE],
        circuitGroups: [CID1_GROUP],
        deviceSite: BASE_DEVICE_SITE,
        interfacesByDevice: {
          'ams-r1': { 'et-0/0/1': makeIface({ operState: 'DOWN', adminState: 'UP' }) },
          'fra-r1': { 'et-0/0/2': makeIface({ operState: 'DOWN', adminState: 'UP' }) },
        },
        deviceRecords: [
          makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
          makeDeviceRecord('fra-r1', { isisState: 'STALE', stale: true }),
        ],
      },
      previouslyKnown,
    )
    expect(livePurged).toHaveLength(1)
    expect(livePurged[0]!.state).toBe('down')
    expect(livePurged[0]!.upSince).toBeNull()

    // 2. Disappeared from facts while domains.isis is STALE / UNKNOWN -> unknown (never false-down)
    for (const badState of ['STALE', 'UNKNOWN'] as const) {
      const nonLivePurged = evaluateBackboneIsisLinks(
        {
          facts: [],
          circuits: [CID1_CABLE],
          circuitGroups: [CID1_GROUP],
          deviceSite: BASE_DEVICE_SITE,
          deviceRecords: [
            makeDeviceRecord('ams-r1', { isisState: badState, stale: badState === 'STALE' }),
            makeDeviceRecord('fra-r1', { isisState: badState, stale: badState === 'STALE' }),
          ],
        },
        previouslyKnown,
      )
      expect(nonLivePurged).toHaveLength(1)
      expect(nonLivePurged[0]!.state).toBe('unknown')
    }

    // 3. Disappeared from facts when older collector omitted domains.isis -> unknown (never false-down)
    const omittedDomainPurged = evaluateBackboneIsisLinks(
      {
        facts: [],
        circuits: [CID1_CABLE],
        circuitGroups: [CID1_GROUP],
        deviceSite: BASE_DEVICE_SITE,
        deviceRecords: [
          makeDeviceRecord('ams-r1', { isisState: null, stale: false }),
          makeDeviceRecord('fra-r1', { isisState: null, stale: false }),
        ],
      },
      previouslyKnown,
    )
    expect(omittedDomainPurged).toHaveLength(1)
    expect(omittedDomainPurged[0]!.state).toBe('unknown')

    // 4. Older collector omitting domains.isis on a non-stale device STILL evaluates active LIVE IS-IS facts normally
    const olderCollectorActive = evaluateBackboneIsisLinks(
      {
        facts: [
          {
            layer: 'isis',
            device: 'ams-r1',
            iface: 'et-0/0/1.0',
            remote: 'fra-r1',
            remoteIface: null,
            up: true,
            label: 'L2 UP',
            upSince: '2026-12-08T10:00:00Z',
          },
        ],
        circuits: [CID1_CABLE],
        circuitGroups: [CID1_GROUP],
        deviceSite: BASE_DEVICE_SITE,
        deviceRecords: [
          makeDeviceRecord('ams-r1', { isisState: null, stale: false }),
          makeDeviceRecord('fra-r1', { isisState: null, stale: false }),
        ],
      },
      previouslyKnown,
    )
    expect(olderCollectorActive).toHaveLength(1)
    expect(olderCollectorActive[0]!.state).toBe('up')
    expect(olderCollectorActive[0]!.upSince).toBe('2026-12-08T10:00:00Z')

    // 5. Removed from NetBox circuits AND no monitored router remains in deviceRecords -> cleanly stop tracking
    const decommissioned = evaluateBackboneIsisLinks(
      {
        facts: [],
        circuits: [],
        circuitGroups: [],
        deviceSite: BASE_DEVICE_SITE,
        deviceRecords: [makeDeviceRecord('par-r1', { isisState: 'LIVE' })],
      },
      previouslyKnown,
    )
    expect(decommissioned).toEqual([])
  })

  it('test_evaluateBackboneIsisLinks_liveIsisStreamBeforeInitialSync_reportsUnknownNotDown', () => {
    // netstatex marks a domain LIVE on its first update, seconds before the initial
    // sync delivers every adjacency (~30-45 s after a collector restart): absence
    // only means down once synced.
    const previouslyKnown = new Map<string, StoredLinkMeta>([
      [
        'cid:CID-1',
        {
          id: 'cid:CID-1',
          cid: 'CID-1',
          edgeId: 'ams-r1~fra-r1',
          siteA: 'AMS1',
          siteZ: 'FRA1',
          provider: 'Lumen',
          capacityBps: 100_000_000_000,
          ends: [
            { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
            { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
          ],
        },
      ],
    ])
    const evaluate = (isisSynced: boolean, facts: TopologyFact[] = []) =>
      evaluateBackboneIsisLinks(
        {
          facts,
          circuits: [CID1_CABLE],
          circuitGroups: [CID1_GROUP],
          deviceSite: BASE_DEVICE_SITE,
          deviceRecords: [
            makeDeviceRecord('ams-r1', { isisState: 'LIVE', isisSynced }),
            makeDeviceRecord('fra-r1', { isisState: 'LIVE', isisSynced }),
          ],
        },
        previouslyKnown,
      )

    // Re-evaluated known link, no adjacency yet
    expect(evaluate(false).map((l) => l.state)).toEqual(['unknown'])
    expect(evaluate(true).map((l) => l.state)).toEqual(['down'])

    // Active-facts path: the far end's adjacency is stale, the near end has not sent one yet
    const staleFarFact: TopologyFact = {
      layer: 'isis',
      device: 'fra-r1',
      iface: 'et-0/0/2.0',
      remote: 'ams-r1',
      remoteIface: null,
      up: false,
      stale: true,
      label: 'L2 UP stale',
    }
    expect(evaluate(false, [staleFarFact]).map((l) => l.state)).toEqual(['unknown'])
    expect(evaluate(true, [staleFarFact]).map((l) => l.state)).toEqual(['down'])
  })

  it('test_evaluateBackboneIsisLinks_missingOrEmptyDeviceRecords_doesNotRetirePurgedPortOrPairLink', () => {
    const store = createReliabilityStore({ gapThresholdMs: 90_000 })
    const baseMs = Date.parse('2026-12-08T10:00:00.000Z')
    const liveRecords = [
      makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
      makeDeviceRecord('fra-r1', { isisState: 'LIVE' }),
      makeDeviceRecord('par-r1', { isisState: 'LIVE' }),
    ]

    const upInput: BackboneEvaluationInput = {
      facts: [
        {
          layer: 'physical',
          device: 'ams-r1',
          iface: 'et-0/0/5',
          remote: 'par-r1',
          remoteIface: 'et-0/0/6',
          up: true,
          label: '',
        },
        {
          layer: 'isis',
          device: 'ams-r1',
          iface: 'et-0/0/5.0',
          remote: 'par-r1',
          remoteIface: null,
          up: true,
          label: 'L2 UP',
          upSince: '2026-12-08T09:00:00Z',
        },
        {
          layer: 'isis',
          device: 'par-r1',
          iface: 'et-0/0/6.0',
          remote: 'ams-r1',
          remoteIface: null,
          up: true,
          label: 'L2 UP',
          upSince: '2026-12-08T09:00:05Z',
        },
        {
          layer: 'isis',
          device: 'fra-r1',
          iface: 'et-0/0/8.0',
          remote: 'par-r1',
          remoteIface: null,
          up: true,
          label: 'L2 UP',
          upSince: '2026-12-08T09:00:00Z',
        },
      ],
      circuits: [],
      deviceSite: BASE_DEVICE_SITE,
      deviceRecords: liveRecords,
    }

    // t=0: Both port: and pair: links are tracked as UP
    const eval1 = evaluateBackboneIsisLinks(upInput, store.knownLinks())
    expect(eval1.map((l) => l.id).sort()).toEqual([
      'pair:fra-r1~par-r1:et-0/0/8',
      'port:ams-r1:et-0/0/5~par-r1:et-0/0/6',
    ])
    store.recordSample(eval1, baseMs)

    // t=60s: Purged from facts AND /api/v1/devices transiently fails (deviceRecords: undefined)
    // Neither port: nor pair: link may retire; admin-down port becomes 'maint', other becomes 'unknown'
    const evalMissingDevices = evaluateBackboneIsisLinks(
      {
        facts: [],
        circuits: [],
        deviceSite: BASE_DEVICE_SITE,
        interfacesByDevice: {
          'fra-r1': { 'et-0/0/8': makeIface({ operState: 'DOWN', adminState: 'DOWN' }) },
        },
        deviceRecords: undefined,
      },
      store.knownLinks(),
    )
    expect(evalMissingDevices.map((l) => l.id).sort()).toEqual([
      'pair:fra-r1~par-r1:et-0/0/8',
      'port:ams-r1:et-0/0/5~par-r1:et-0/0/6',
    ])
    expect(evalMissingDevices.find((l) => l.id === 'port:ams-r1:et-0/0/5~par-r1:et-0/0/6')!.state).toBe('unknown')
    expect(evalMissingDevices.find((l) => l.id === 'pair:fra-r1~par-r1:et-0/0/8')!.state).toBe('maint')
    store.recordSample(evalMissingDevices, baseMs + 60_000)
    expect(store.knownLinks().size).toBe(2)

    // t=90s: Empty deviceRecords ([]) also must NOT retire either link
    const evalEmptyDevices = evaluateBackboneIsisLinks(
      {
        facts: [],
        circuits: [],
        deviceSite: BASE_DEVICE_SITE,
        deviceRecords: [],
      },
      store.knownLinks(),
    )
    expect(evalEmptyDevices.map((l) => l.id).sort()).toEqual([
      'pair:fra-r1~par-r1:et-0/0/8',
      'port:ams-r1:et-0/0/5~par-r1:et-0/0/6',
    ])
    expect(evalEmptyDevices.every((l) => l.state === 'unknown')).toBe(true)
    store.recordSample(evalEmptyDevices, baseMs + 90_000)
    expect(store.knownLinks().size).toBe(2)

    // t=120s: /api/v1/devices recovers with LIVE IS-IS stream while port: link is still absent -> resumes tracking as 'down'
    const evalRecoveredDevices = evaluateBackboneIsisLinks(
      {
        facts: [],
        circuits: [],
        deviceSite: BASE_DEVICE_SITE,
        deviceRecords: liveRecords,
      },
      store.knownLinks(),
    )
    expect(evalRecoveredDevices.find((l) => l.id === 'port:ams-r1:et-0/0/5~par-r1:et-0/0/6')!.state).toBe('down')
    store.recordSample(evalRecoveredDevices, baseMs + 120_000)

    // t=180s: Adjacencies return UP -> tracked continuously without ever being retired
    const evalUpAgain = evaluateBackboneIsisLinks(upInput, store.knownLinks())
    store.recordSample(evalUpAgain, baseMs + 180_000)

    const summary = store.querySummary('24h', baseMs + 180_000)
    expect(summary.links).toHaveLength(2)
    const portSummary = summary.links.find((l) => l.id === 'port:ams-r1:et-0/0/5~par-r1:et-0/0/6')!
    expect(portSummary.currentState).toBe('up')
    expect(portSummary.upSec).toBeCloseTo(60, 3)
    expect(portSummary.downSec).toBeCloseTo(60, 3)
    expect(portSummary.observedSec).toBeCloseTo(120, 3)
    expect(portSummary.unknownSec).toBeCloseTo(86_400 - 120, 3)

    const pairSummary = summary.links.find((l) => l.id === 'pair:fra-r1~par-r1:et-0/0/8')!
    expect(pairSummary.currentState).toBe('up')
    expect(pairSummary.maintSec).toBeCloseTo(30, 3)
    expect(pairSummary.downSec).toBeCloseTo(60, 3)
  })

  it('test_evaluateBackboneIsisLinks_adminDownPort_reportsMaintNotDown', () => {
    const input: BackboneEvaluationInput = {
      facts: [
        {
          layer: 'isis',
          device: 'ams-r1',
          iface: 'et-0/0/1.0',
          remote: 'fra-r1',
          remoteIface: null,
          up: false,
          down: true,
          label: 'L2 DOWN',
        },
      ],
      circuits: [CID1_CABLE],
      circuitGroups: [CID1_GROUP],
      deviceSite: BASE_DEVICE_SITE,
      interfacesByDevice: {
        'ams-r1': { 'et-0/0/1': makeIface({ operState: 'DOWN', adminState: 'DOWN' }) },
        'fra-r1': { 'et-0/0/2': makeIface({ operState: 'DOWN', adminState: 'UP' }) },
      },
      deviceRecords: [
        makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
        makeDeviceRecord('fra-r1', { isisState: 'LIVE' }),
      ],
    }

    const activeAdminDown = evaluateBackboneIsisLinks(input, new Map())
    expect(activeAdminDown).toHaveLength(1)
    expect(activeAdminDown[0]!.state).toBe('maint')
    expect(activeAdminDown[0]!.upSince).toBeNull()

    // Also when adjacency has been purged from facts while port stays admin DOWN -> still maint
    const purgedAdminDown = evaluateBackboneIsisLinks(
      { ...input, facts: [] },
      new Map([[activeAdminDown[0]!.id, activeAdminDown[0]!]]),
    )
    expect(purgedAdminDown).toHaveLength(1)
    expect(purgedAdminDown[0]!.state).toBe('maint')
  })

  it('test_evaluateBackboneIsisLinks_oneWayLsdb_reportsDown', () => {
    const input: BackboneEvaluationInput = {
      facts: [
        {
          layer: 'isis',
          device: 'ams-r1',
          iface: 'et-0/0/1.0',
          remote: 'fra-r1',
          remoteIface: null,
          up: true,
          oneWay: true,
          label: 'L2 UP',
          upSince: '2026-12-08T08:00:00Z',
        },
        {
          layer: 'isis',
          device: 'fra-r1',
          iface: 'et-0/0/2.0',
          remote: 'ams-r1',
          remoteIface: null,
          up: true,
          label: 'L2 UP',
          upSince: '2026-12-08T08:00:00Z',
        },
      ],
      circuits: [CID1_CABLE],
      circuitGroups: [CID1_GROUP],
      deviceSite: BASE_DEVICE_SITE,
      deviceRecords: [
        makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
        makeDeviceRecord('fra-r1', { isisState: 'LIVE' }),
      ],
    }

    const result = evaluateBackboneIsisLinks(input, new Map())
    expect(result).toHaveLength(1)
    expect(result[0]!.state).toBe('down')
    expect(result[0]!.upSince).toBeNull()
  })

  it('test_evaluateBackboneIsisLinks_portLinkLosesLldpDuringOutage_preservesPortIdAndRecordsDowntime', () => {
    const store = createReliabilityStore({ gapThresholdMs: 90_000 })
    const baseMs = Date.parse('2026-12-08T10:00:00.000Z')
    const deviceRecords = [
      makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
      makeDeviceRecord('par-r1', { isisState: 'LIVE' }),
    ]

    const upInput: BackboneEvaluationInput = {
      facts: [
        {
          layer: 'physical',
          device: 'ams-r1',
          iface: 'et-0/0/5',
          remote: 'par-r1',
          remoteIface: 'et-0/0/6',
          up: true,
          label: '',
        },
        {
          layer: 'isis',
          device: 'ams-r1',
          iface: 'et-0/0/5.0',
          remote: 'par-r1',
          remoteIface: null,
          up: true,
          label: 'L2 UP',
          upSince: '2026-12-08T09:00:00Z',
        },
        {
          layer: 'isis',
          device: 'par-r1',
          iface: 'et-0/0/6.0',
          remote: 'ams-r1',
          remoteIface: null,
          up: true,
          label: 'L2 UP',
          upSince: '2026-12-08T09:00:05Z',
        },
      ],
      circuits: [],
      deviceSite: BASE_DEVICE_SITE,
      deviceRecords,
    }

    // t=0: UP with LLDP -> port:ams-r1:et-0/0/5~par-r1:et-0/0/6
    const eval1 = evaluateBackboneIsisLinks(upInput, store.knownLinks())
    expect(eval1.map((l) => l.id)).toEqual(['port:ams-r1:et-0/0/5~par-r1:et-0/0/6'])
    store.recordSample(eval1, baseMs)

    // t=60s: Fiber cut -> LLDP disappears while IS-IS emits DOWN before 10-min purge
    const outageInput: BackboneEvaluationInput = {
      facts: [
        {
          layer: 'isis',
          device: 'ams-r1',
          iface: 'et-0/0/5.0',
          remote: 'par-r1',
          remoteIface: null,
          up: false,
          down: true,
          label: 'L2 DOWN',
        },
        {
          layer: 'isis',
          device: 'par-r1',
          iface: 'et-0/0/6.0',
          remote: 'ams-r1',
          remoteIface: null,
          up: false,
          down: true,
          label: 'L2 DOWN',
        },
      ],
      circuits: [],
      deviceSite: BASE_DEVICE_SITE,
      deviceRecords,
    }
    const eval2 = evaluateBackboneIsisLinks(outageInput, store.knownLinks())
    expect(eval2.map((l) => l.id)).toEqual(['port:ams-r1:et-0/0/5~par-r1:et-0/0/6'])
    expect(eval2[0]!.state).toBe('down')
    store.recordSample(eval2, baseMs + 60_000)

    // t=120s & t=180s: Fiber recovers -> LLDP and IS-IS UP return
    const eval3 = evaluateBackboneIsisLinks(upInput, store.knownLinks())
    expect(eval3.map((l) => l.id)).toEqual(['port:ams-r1:et-0/0/5~par-r1:et-0/0/6'])
    expect(eval3[0]!.state).toBe('up')
    store.recordSample(eval3, baseMs + 120_000)
    store.recordSample(eval3, baseMs + 180_000)

    const summary = store.querySummary('24h', baseMs + 180_000)
    expect(summary.links).toHaveLength(1)
    expect(summary.links[0]!.id).toBe('port:ams-r1:et-0/0/5~par-r1:et-0/0/6')
    expect(summary.links[0]!.upSec).toBeCloseTo(120, 3)
    expect(summary.links[0]!.downSec).toBeCloseTo(60, 3)
    expect(summary.links[0]!.flaps).toBe(1)
    expect(summary.links[0]!.availabilityPct).toBeCloseTo((120 / 180) * 100, 5)
  })

  it('test_evaluateBackboneIsisLinks_oneEndDisappearsWithAdminDownOnPortAndPairLink_preservesEndsAndReportsMaint', () => {
    const previouslyKnown = new Map<string, StoredLinkMeta>([
      [
        'port:ams-r1:et-0/0/5~par-r1:et-0/0/6',
        {
          id: 'port:ams-r1:et-0/0/5~par-r1:et-0/0/6',
          cid: null,
          edgeId: 'ams-r1~par-r1',
          siteA: 'AMS1',
          siteZ: 'DC1',
          provider: null,
          capacityBps: 100_000_000_000,
          ends: [
            { device: 'ams-r1', port: 'et-0/0/5', site: 'AMS1' },
            { device: 'par-r1', port: 'et-0/0/6', site: 'DC1' },
          ],
        },
      ],
      [
        'pair:fra-r1~par-r1:et-0/0/8',
        {
          id: 'pair:fra-r1~par-r1:et-0/0/8',
          cid: null,
          edgeId: 'fra-r1~par-r1',
          siteA: 'FRA1',
          siteZ: 'DC1',
          provider: null,
          capacityBps: 100_000_000_000,
          ends: [
            { device: 'fra-r1', port: 'et-0/0/8', site: 'FRA1' },
            { device: 'par-r1', port: 'et-0/0/9', site: 'DC1' },
          ],
        },
      ],
    ])

    // Both ams-r1:et-0/0/5 and fra-r1:et-0/0/8 are put admin DOWN (their IS-IS facts disappear),
    // while par-r1 still emits IS-IS DOWN facts on its far-end ports.
    const result = evaluateBackboneIsisLinks(
      {
        facts: [
          {
            layer: 'isis',
            device: 'par-r1',
            iface: 'et-0/0/6.0',
            remote: 'ams-r1',
            remoteIface: null,
            up: false,
            down: true,
            label: 'L2 DOWN',
          },
          {
            layer: 'isis',
            device: 'par-r1',
            iface: 'et-0/0/9.0',
            remote: 'fra-r1',
            remoteIface: null,
            up: false,
            down: true,
            label: 'L2 DOWN',
          },
        ],
        circuits: [],
        deviceSite: BASE_DEVICE_SITE,
        interfacesByDevice: {
          'ams-r1': { 'et-0/0/5': makeIface({ operState: 'DOWN', adminState: 'DOWN' }) },
          'fra-r1': { 'et-0/0/8': makeIface({ operState: 'DOWN', adminState: 'DOWN' }) },
          'par-r1': {
            'et-0/0/6': makeIface({ operState: 'DOWN', adminState: 'UP' }),
            'et-0/0/9': makeIface({ operState: 'DOWN', adminState: 'UP' }),
          },
        },
        deviceRecords: [
          makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
          makeDeviceRecord('fra-r1', { isisState: 'LIVE' }),
          makeDeviceRecord('par-r1', { isisState: 'LIVE' }),
        ],
      },
      previouslyKnown,
    )

    const portLink = result.find((l) => l.id === 'port:ams-r1:et-0/0/5~par-r1:et-0/0/6')!
    expect(portLink).toBeDefined()
    expect(portLink.state).toBe('maint')
    expect(portLink.ends).toEqual([
      { device: 'ams-r1', port: 'et-0/0/5', site: 'AMS1' },
      { device: 'par-r1', port: 'et-0/0/6.0', site: 'DC1' },
    ])

    const pairLink = result.find((l) => l.id === 'pair:fra-r1~par-r1:et-0/0/8')!
    expect(pairLink).toBeDefined()
    expect(pairLink.state).toBe('maint')
    expect(pairLink.ends).toEqual([
      { device: 'fra-r1', port: 'et-0/0/8', site: 'FRA1' },
      { device: 'par-r1', port: 'et-0/0/9.0', site: 'DC1' },
    ])
  })

  it('test_evaluateBackboneIsisLinks_siblingSubinterfaceAdminDown_doesNotMarkBackboneMaint', () => {
    const baseInput: BackboneEvaluationInput = {
      facts: [
        {
          layer: 'isis',
          device: 'ams-r1',
          iface: 'et-0/0/1.10',
          remote: 'fra-r1',
          remoteIface: null,
          up: true,
          label: 'L2 UP',
          upSince: '2026-12-08T08:00:00Z',
        },
      ],
      circuits: [CID1_CABLE],
      circuitGroups: [CID1_GROUP],
      deviceSite: BASE_DEVICE_SITE,
      interfacesByDevice: {
        'ams-r1': {
          'et-0/0/1': makeIface({ operState: 'UP', adminState: 'UP' }),
          'et-0/0/1.10': makeIface({ operState: 'UP', adminState: 'UP' }),
          'et-0/0/1.20': makeIface({ operState: 'DOWN', adminState: 'DOWN' }),
        },
        'fra-r1': {
          'et-0/0/2': makeIface({ operState: 'UP', adminState: 'UP' }),
        },
      },
      deviceRecords: [
        makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
        makeDeviceRecord('fra-r1', { isisState: 'LIVE' }),
      ],
    }

    // Sibling subinterface et-0/0/1.20 admin DOWN must NOT mark et-0/0/1.10 backbone link as maint
    const withSiblingDown = evaluateBackboneIsisLinks(baseInput, new Map())
    expect(withSiblingDown).toHaveLength(1)
    expect(withSiblingDown[0]!.state).toBe('up')

    // Exact active subinterface et-0/0/1.10 admin DOWN MUST mark as maint
    const withExactSubifDown = evaluateBackboneIsisLinks(
      {
        ...baseInput,
        interfacesByDevice: {
          ...baseInput.interfacesByDevice,
          'ams-r1': {
            'et-0/0/1': makeIface({ operState: 'UP', adminState: 'UP' }),
            'et-0/0/1.10': makeIface({ operState: 'DOWN', adminState: 'DOWN' }),
          },
        },
      },
      new Map(),
    )
    expect(withExactSubifDown[0]!.state).toBe('maint')

    // Parent physical base port et-0/0/1 admin DOWN MUST mark as maint
    const withBaseDown = evaluateBackboneIsisLinks(
      {
        ...baseInput,
        interfacesByDevice: {
          ...baseInput.interfacesByDevice,
          'ams-r1': {
            'et-0/0/1': makeIface({ operState: 'DOWN', adminState: 'DOWN' }),
            'et-0/0/1.10': makeIface({ operState: 'DOWN', adminState: 'UP' }),
          },
        },
      },
      new Map(),
    )
    expect(withBaseDown[0]!.state).toBe('maint')
  })

  it('test_evaluateBackboneIsisLinks_repatchedCircuitWithOldPortAdminDown_replacesEndAndReportsUp', () => {
    // Previously CID-1 was on ams-r1:et-0/0/1 <-> fra-r1:et-0/0/2
    const previouslyKnown = new Map<string, StoredLinkMeta>([
      [
        'cid:CID-1',
        {
          id: 'cid:CID-1',
          cid: 'CID-1',
          edgeId: 'ams-r1~fra-r1',
          siteA: 'AMS1',
          siteZ: 'FRA1',
          provider: 'Lumen',
          capacityBps: 100_000_000_000,
          ends: [
            { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
            { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
          ],
        },
      ],
    ])

    // Circuit CID-1 is migrated on ams-r1 to et-0/0/3 (same edgeId), NetBox is updated,
    // and the old port ams-r1:et-0/0/1 is administratively shut down (adminState: 'DOWN').
    const migratedCable: TopologyCable = {
      id: 'CID-1',
      a: { deviceName: 'ams-r1', name: 'et-0/0/3' },
      b: { deviceName: 'fra-r1', name: 'et-0/0/2' },
    }

    const result = evaluateBackboneIsisLinks(
      {
        facts: [
          {
            layer: 'isis',
            device: 'ams-r1',
            iface: 'et-0/0/3.0',
            remote: 'fra-r1',
            remoteIface: null,
            up: true,
            label: 'L2 UP',
            upSince: '2026-12-08T11:00:00Z',
          },
          {
            layer: 'isis',
            device: 'fra-r1',
            iface: 'et-0/0/2.0',
            remote: 'ams-r1',
            remoteIface: null,
            up: true,
            label: 'L2 UP',
            upSince: '2026-12-08T11:00:05Z',
          },
        ],
        circuits: [migratedCable],
        circuitGroups: [CID1_GROUP],
        deviceSite: BASE_DEVICE_SITE,
        interfacesByDevice: {
          'ams-r1': {
            'et-0/0/1': makeIface({ operState: 'DOWN', adminState: 'DOWN', capacityBps: 10_000_000_000 }),
            'et-0/0/3': makeIface({ operState: 'UP', adminState: 'UP', capacityBps: 400_000_000_000 }),
          },
          'fra-r1': {
            'et-0/0/2': makeIface({ operState: 'UP', adminState: 'UP', capacityBps: 400_000_000_000 }),
          },
        },
        deviceRecords: [
          makeDeviceRecord('ams-r1', { isisState: 'LIVE' }),
          makeDeviceRecord('fra-r1', { isisState: 'LIVE' }),
        ],
      },
      previouslyKnown,
    )

    expect(result).toHaveLength(1)
    expect(result[0]!.id).toBe('cid:CID-1')
    expect(result[0]!.state).toBe('up')
    expect(result[0]!.capacityBps).toBe(400_000_000_000)
    expect(result[0]!.ends).toEqual([
      { device: 'ams-r1', port: 'et-0/0/3', site: 'AMS1' },
      { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
    ])
  })
})

describe('evaluateBackboneIsisLinks with missing input', () => {
  const NOW = Date.parse('2026-12-17T10:00:00Z')
  const DAY = 86_400_000
  const ENDS = [
    { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
    { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
  ]
  const known = (over: Partial<StoredLinkMeta> = {}) => {
    const meta: StoredLinkMeta = {
      id: 'cid:CID-1', cid: 'CID-1', edgeId: 'ams-r1~fra-r1', siteA: 'AMS1', siteZ: 'FRA1',
      provider: null, capacityBps: null, ends: ENDS, ...over,
    }
    return new Map([[meta.id, meta]])
  }
  const PORT_LINK = { id: 'port:ams-r1:et-0/0/1~fra-r1:et-0/0/2', cid: null }
  const synced = (...names: string[]) => names.map((n) => makeDeviceRecord(n, { isisSynced: true }))
  const evaluate = (over: Partial<BackboneEvaluationInput>, prev: Map<string, StoredLinkMeta>) =>
    evaluateBackboneIsisLinks(
      {
        facts: [], circuits: [], deviceSite: BASE_DEVICE_SITE, deviceRecords: synced('ams-r1', 'fra-r1'),
        inventoryLoaded: true, nowMs: NOW, ...over,
      },
      prev,
    )
  // Both adjacencies UP, but no LLDP and no link-state database yet to name the neighbours
  const unnamed = resolveTopology({
    links: [],
    isisAdjacencies: [['ams-r1', 'et-0/0/1.0', '0000.0000.0002'], ['fra-r1', 'et-0/0/2.0', '0000.0000.0001']].map(
      ([device, iface, sid]) => ({
        device: device!, interface: iface!, level: 2, system_id: sid!, state: 'UP', neighbor_hostname: null,
        telemetry_state: 'LIVE', up_since: null,
      }),
    ),
    isisTopology: { sources: [], nodes: [], links: [] },
    ospfAdjacencies: [],
  }).facts

  it('test_evaluateBackboneIsisLinks_upAdjacencyUnknownNeighbour_reportsUnknownNotDown', () => {
    expect(unnamed.map((f) => f.remote)).toEqual([null, null])
    expect(evaluate({ facts: unnamed }, known(PORT_LINK))).toMatchObject([{ state: 'unknown', lastSeenMs: NOW }])
    // on a circuit port NetBox names the neighbour
    expect(evaluate({ facts: unnamed, circuits: [CID1_CABLE] }, known())).toMatchObject([{ state: 'up' }])
  })

  it('test_evaluateBackboneIsisLinks_downAdjacencyUnknownNeighbour_staysDown', () => {
    const facts = unnamed.map((f) => ({ ...f, up: false, down: true }))
    expect(evaluate({ facts }, known(PORT_LINK))).toMatchObject([{ state: 'down' }])
  })

  it('test_evaluateBackboneIsisLinks_routerMissingFromInventory_reportsUnknownNotDown', () => {
    const facts = unnamed.map((f) => ({ ...f, remote: f.device === 'ams-r1' ? 'fra-r1' : 'ams-r1' }))
    const out = evaluate(
      { facts, circuits: [CID1_CABLE], deviceSite: { 'ams-r1': 'AMS1' }, inventoryLoaded: false },
      known(),
    )
    expect(out).toMatchObject([{ state: 'unknown' }])
  })

  it('test_evaluateBackboneIsisLinks_circuitGoneFromNetBox_retiresLink', () => {
    expect(evaluate({}, known())).toEqual([])
  })

  it('test_evaluateBackboneIsisLinks_circuitListedButUncabled_retiresOnlyWhenNotActive', () => {
    const offline = { ...CID1_GROUP, circuits: CID1_GROUP.circuits.map((c) => ({ ...c, status: 'offline' })) }
    expect(evaluate({ circuitGroups: [CID1_GROUP] }, known())).toMatchObject([{ state: 'down' }])
    expect(evaluate({ circuitGroups: [offline] }, known())).toEqual([])
  })

  it('test_evaluateBackboneIsisLinks_circuitMissingWhileInventoryPartial_keepsLink', () => {
    expect(evaluate({ inventoryLoaded: false }, known())).toMatchObject([{ id: 'cid:CID-1', state: 'unknown' }])
  })

  it('test_evaluateBackboneIsisLinks_portLinkUnseenEightDays_retires', () => {
    expect(UNSEEN_RETIRE_MS).toBe(7 * DAY)
    expect(evaluate({}, known({ ...PORT_LINK, lastSeenMs: NOW - 8 * DAY }))).toEqual([])
  })

  it('test_evaluateBackboneIsisLinks_portLinkUnseenSixDays_staysDown', () => {
    const lastSeenMs = NOW - 6 * DAY
    expect(evaluate({}, known({ ...PORT_LINK, lastSeenMs }))).toMatchObject([{ state: 'down', lastSeenMs }])
  })

  it('test_evaluateBackboneIsisLinks_linkFromOldFile_startsItsSevenDaysNow', () => {
    expect(evaluate({}, known(PORT_LINK))).toMatchObject([{ state: 'down', lastSeenMs: NOW }])
  })

  it('test_evaluateBackboneIsisLinks_routerRenamed_retiresOldLink', () => {
    const deviceSite = { 'ams-r1': 'AMS1', 'fra-r9': 'FRA1' }
    const deviceRecords = synced('ams-r1', 'fra-r9')
    expect(evaluate({ deviceSite, deviceRecords }, known(PORT_LINK))).toEqual([])
    expect(evaluate({ deviceSite: { ...BASE_DEVICE_SITE, 'fra-r1': 'DC1' } }, known(PORT_LINK))).toEqual([])
    expect(evaluate({ deviceSite, deviceRecords, inventoryLoaded: false }, known(PORT_LINK))).toHaveLength(1)
  })

  it('test_reliabilityStore_lastSeen_survivesRestartWithoutExtraTransitions', () => {
    const dir = makeTempDir()
    const store = createReliabilityStore({ dir })
    const link = { ...known(PORT_LINK).get(PORT_LINK.id)!, state: 'up' as const, upSince: null }
    store.recordSample([{ ...link, lastSeenMs: NOW }], NOW)
    store.recordSample([{ ...link, lastSeenMs: NOW + 15_000 }], NOW + 15_000)
    expect(readFileSync(join(dir, 'transitions.ndjson'), 'utf8').trim().split('\n')).toHaveLength(1)
    store.flush()
    expect(createReliabilityStore({ dir }).knownLinks().get(link.id)!.lastSeenMs).toBe(NOW + 15_000)
  })
})

describe('ReliabilityStore', () => {
  it('test_reliabilityStore_restartGapExceedsThreshold_insertsUnknownAndPersistsNoIpsOrSystemIds', () => {
    const dir = makeTempDir()
    const baseMs = Date.parse('2026-12-08T10:00:00.000Z')
    const linkUp = {
      id: 'cid:CID-1',
      cid: 'CID-1',
      edgeId: 'ams-r1~fra-r1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      provider: 'Lumen',
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
        { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
      ],
      state: 'up' as const,
      upSince: '2026-12-08T09:00:00Z',
    }

    const store1 = createReliabilityStore({ dir, gapThresholdMs: 90_000 })
    // Single sample at t=0 -> 0s observed -> availabilityPct must be null
    store1.recordSample([linkUp], baseMs)
    const initialSummary = store1.querySummary('24h', baseMs)
    expect(initialSummary.links).toHaveLength(1)
    expect(initialSummary.links[0]!.observedSec).toBe(0)
    expect(initialSummary.links[0]!.availabilityPct).toBeNull()
    expect(initialSummary.links[0]!.grade).toBe('nodata')

    // 2 minutes of healthy UP (via 30s samples), then 1 minute DOWN, then 1 minute UP
    store1.recordSample([linkUp], baseMs + 30_000)
    store1.recordSample([linkUp], baseMs + 60_000)
    store1.recordSample([linkUp], baseMs + 120_000)
    store1.recordSample([{ ...linkUp, state: 'down', upSince: null }], baseMs + 120_000)
    store1.recordSample([{ ...linkUp, state: 'down', upSince: null }], baseMs + 150_000)
    store1.recordSample([linkUp], baseMs + 180_000)
    store1.recordSample([linkUp], baseMs + 240_000)
    store1.flush()

    // Simulate 10-minute restart gap (600_000 ms > 90_000 ms)
    const afterRestartMs = baseMs + 240_000 + 600_000
    const store2 = createReliabilityStore({ dir, gapThresholdMs: 90_000 })
    store2.recordSample([linkUp], afterRestartMs)
    store2.recordSample([linkUp], afterRestartMs + 60_000)

    const summary = store2.querySummary('24h', afterRestartMs + 60_000)
    expect(summary.links).toHaveLength(1)
    const row = summary.links[0]!
    // Observed time: 120s UP + 60s DOWN + 60s UP (before gap) + 60s UP (after gap) = 240s UP + 60s DOWN
    expect(row.upSec).toBeCloseTo(240, 3)
    expect(row.downSec).toBeCloseTo(60, 3)
    expect(row.observedSec).toBeCloseTo(300, 3)
    expect(row.availabilityPct).toBeCloseTo((240 / 300) * 100, 5)
    expect(row.flaps).toBe(1)
    expect(row.mttrSec).toBeCloseTo(60, 3)
    // Gap of 600s MUST be accounted in unknownSec (along with pre-start part of 24h window)
    expect(row.unknownSec).toBeGreaterThanOrEqual(600)
    expect(summary.carriers).toHaveLength(1)
    expect(summary.carriers[0]!.provider).toBe('Lumen')
    expect(summary.fleet.linkCount).toBe(1)

    const detail = store2.queryDetail(['cid:CID-1'], '24h', afterRestartMs + 60_000)
    expect(detail.items).toHaveLength(1)
    expect(detail.items[0]!.buckets).toHaveLength(24)
    expect(detail.items[0]!.outages).toEqual([
      {
        startSec: (baseMs + 120_000) / 1000,
        endSec: (baseMs + 180_000) / 1000,
        kind: 'down',
      },
    ])

    // Flush and inspect persisted files + API responses for the privacy boundary
    store2.flush()
    const statePath = join(dir, 'state.json')
    const ndjsonPath = join(dir, 'transitions.ndjson')
    expect(existsSync(statePath)).toBe(true)

    const stateRaw = readFileSync(statePath, 'utf8')
    const ndjsonRaw = existsSync(ndjsonPath) ? readFileSync(ndjsonPath, 'utf8') : ''
    const allSerialized = [
      stateRaw,
      ndjsonRaw,
      JSON.stringify(summary),
      JSON.stringify(detail),
    ].join('\n')

    // Zero IPv4, IPv6, or IS-IS system_id (xxxx.xxxx.xxxx) strings anywhere
    expect(allSerialized).not.toMatch(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)
    expect(allSerialized).not.toMatch(/\b[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}\b/i)
    expect(allSerialized).not.toMatch(/\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}\b/i)
    expect(allSerialized).not.toContain('SN-PRIVATE')
  })

  it('test_reliabilityStore_corruptDiskAndWriteFailure_degradesToInMemoryWithoutCrashing', () => {
    const dir = makeTempDir()
    const baseMs = Date.parse('2026-12-08T10:00:00.000Z')
    const warnings: string[] = []

    // 1. Corrupt state.json + truncated transitions.ndjson on boot
    writeFileSync(join(dir, 'state.json'), '{not-valid-json', 'utf8')
    writeFileSync(
      join(dir, 'transitions.ndjson'),
      `${JSON.stringify({
        t: baseMs,
        op: 'tr',
        id: 'cid:CID-1',
        s: 'up',
        u: '2026-12-08T09:00:00Z',
        m: {
          id: 'cid:CID-1',
          cid: 'CID-1',
          edgeId: 'ams-r1~fra-r1',
          siteA: 'AMS1',
          siteZ: 'FRA1',
          provider: 'Lumen',
          capacityBps: 100_000_000_000,
          ends: [
            { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
            { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
          ],
        },
      })}\n{"t":1700000030000,"op":"tr","id":"truncated\n`,
      'utf8',
    )

    const store = createReliabilityStore({
      dir,
      onWarn: (msg) => warnings.push(msg),
    })

    // Boot warnings fired for corrupt state.json and truncated ndjson line, yet valid ndjson entry recovered!
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    expect(store.knownLinks().has('cid:CID-1')).toBe(true)

    // 1b. Wrong schema version in state.json warns via onWarn and starts fresh cleanly
    const badVerDir = makeTempDir('net3d-reliability-ver-')
    const verWarnings: string[] = []
    writeFileSync(
      join(badVerDir, 'state.json'),
      JSON.stringify({ version: 99, lastSampleAtMs: baseMs, links: {} }),
      'utf8',
    )
    const badVerStore = createReliabilityStore({
      dir: badVerDir,
      onWarn: (msg) => verWarnings.push(msg),
    })
    expect(verWarnings.length).toBe(1)
    expect(badVerStore.knownLinks().size).toBe(0)
  })

  // chmod does not deny root: this cannot fail for the right reason as root
  it.skipIf(process.getuid?.() === 0)('test_reliabilityStore_readOnlyDir_degradesToInMemoryWithoutCrashing', () => {
    const baseMs = Date.parse('2026-12-08T10:00:00.000Z')

    // Make directory read-only at runtime -> recordSample, recordCollectorOutage, flush, compact must not throw
    const roDir = makeTempDir('net3d-reliability-ro-')
    const roWarnings: string[] = []
    const roStore = createReliabilityStore({
      dir: roDir,
      compactEveryTransitions: 2,
      onWarn: (msg) => roWarnings.push(msg),
    })

    chmodSync(roDir, 0o555)
    try {
      const link = {
        id: 'cid:CID-1',
        cid: 'CID-1',
        edgeId: 'ams-r1~fra-r1',
        siteA: 'AMS1',
        siteZ: 'FRA1',
        provider: 'Lumen',
        capacityBps: 100_000_000_000,
        ends: [
          { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
          { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
        ],
        state: 'up' as const,
        upSince: '2026-12-08T09:00:00Z',
      }

      expect(() => roStore.recordSample([link], baseMs)).not.toThrow()
      expect(() => roStore.recordSample([{ ...link, state: 'down', upSince: null }], baseMs + 30_000)).not.toThrow()
      expect(() => roStore.recordCollectorOutage(baseMs + 60_000)).not.toThrow()
      expect(() => roStore.flush()).not.toThrow()
      expect(() => roStore.compact(baseMs + 60_000)).not.toThrow()

      // Still tracked accurately in memory despite write failures!
      expect(roWarnings.length).toBeGreaterThan(0)
      const summary = roStore.querySummary('24h', baseMs + 60_000)
      expect(summary.links).toHaveLength(1)
      expect(summary.links[0]!.upSec).toBeCloseTo(30, 3)
      expect(summary.links[0]!.downSec).toBeCloseTo(30, 3)
      expect(summary.links[0]!.currentState).toBe('unknown')
    } finally {
      chmodSync(roDir, 0o755)
    }
  })

  it('test_reliabilityStore_heartbeatAndRetentionCompaction_preservesShortRestartAndPrunesOldSegments', () => {
    const dir = makeTempDir()
    const baseMs = Date.parse('2026-11-01T00:00:00.000Z')
    const link = {
      id: 'cid:CID-1',
      cid: 'CID-1',
      edgeId: 'ams-r1~fra-r1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      provider: 'Lumen',
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
        { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
      ],
      state: 'up' as const,
      upSince: '2026-11-01T00:00:00Z',
    }

    const store1 = createReliabilityStore({
      dir,
      gapThresholdMs: 90_000,
      retentionMs: 31 * 86_400_000,
    })
    store1.recordSample([link], baseMs)
    // Steady state for 120s without transitions -> 60s heartbeat written to transitions.ndjson
    store1.recordSample([link], baseMs + 60_000)
    store1.recordSample([link], baseMs + 120_000)

    // Crash/restart (no flush!) 30s later (<= 90s gapThresholdMs) -> continuous UP via heartbeat replay
    const store2 = createReliabilityStore({
      dir,
      gapThresholdMs: 90_000,
      retentionMs: 31 * 86_400_000,
    })
    store2.recordSample([link], baseMs + 150_000)
    const afterShortRestart = store2.querySummary('24h', baseMs + 150_000)
    expect(afterShortRestart.links[0]!.upSec).toBeCloseTo(150, 3)
    expect(afterShortRestart.links[0]!.downSec).toBe(0)

    // 35 days later, compact prunes segments older than 31 days
    const laterMs = baseMs + 35 * 86_400_000
    store2.recordSample([link], laterMs)
    store2.recordSample([link], laterMs + 60_000)
    store2.compact(laterMs + 60_000)

    const persisted = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as {
      version: number
      links: Record<string, { segments: [number, number, string][] }>
    }
    expect(persisted.version).toBe(1)
    const cutoff = laterMs + 60_000 - 31 * 86_400_000
    for (const [start, end] of persisted.links['cid:CID-1']!.segments) {
      expect(end).toBeGreaterThan(cutoff)
      expect(start).toBeGreaterThanOrEqual(cutoff)
    }
  })

  it('test_reliabilityStore_retiredLinkWithRestartGaps_prunedAfterRetention', () => {
    const dir = makeTempDir('net3d-reliability-retire-')
    const baseMs = Date.parse('2026-10-01T00:00:00.000Z')
    const retentionMs = 31 * 86_400_000

    const retiredLink = {
      id: 'cid:CID-OLD',
      cid: 'CID-OLD',
      edgeId: 'ams-r1~fra-r1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      provider: 'Lumen',
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' },
        { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' },
      ],
      state: 'up' as const,
      upSince: '2026-10-01T00:00:00Z',
    }

    const activeLink = {
      id: 'cid:CID-ACTIVE',
      cid: 'CID-ACTIVE',
      edgeId: 'ams-r1~par-r1',
      siteA: 'AMS1',
      siteZ: 'DC1',
      provider: 'Arelion',
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'ams-r1', port: 'et-0/0/5', site: 'AMS1' },
        { device: 'par-r1', port: 'et-0/0/6', site: 'DC1' },
      ],
      state: 'up' as const,
      upSince: '2026-10-01T00:00:00Z',
    }

    const store = createReliabilityStore({ dir, gapThresholdMs: 90_000, retentionMs })
    store.recordSample([retiredLink, activeLink], baseMs)
    store.recordSample([retiredLink, activeLink], baseMs + 60_000)

    // Retire CID-OLD at t = +120s
    store.recordSample([activeLink], baseMs + 120_000)
    expect(store.knownLinks().has('cid:CID-OLD')).toBe(false)

    // Simulate periodic >90s restart gaps at day 10, day 20, and day 32 (past 31d retention)
    store.recordSample([activeLink], baseMs + 10 * 86_400_000)
    store.recordSample([activeLink], baseMs + 20 * 86_400_000)
    const day32Ms = baseMs + 32 * 86_400_000
    store.recordSample([activeLink], day32Ms)
    store.compact(day32Ms)

    const persisted = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as {
      links: Record<string, unknown>
    }
    expect(persisted.links['cid:CID-OLD']).toBeUndefined()
    expect(persisted.links['cid:CID-ACTIVE']).toBeDefined()
    expect(store.queryDetail(['cid:CID-OLD'], '30d', day32Ms).items).toEqual([])
  })
})

describe('damaged reliability history', () => {
  const T0 = Date.parse('2026-12-17T10:00:00Z')
  // As written by the version before lastSeenMs existed
  const link = (id: string) => ({
    meta: {
      id, cid: 'CID-1', edgeId: 'ams-r1~fra-r1', siteA: 'AMS1', siteZ: 'FRA1', provider: null, capacityBps: null,
      ends: [{ device: 'ams-r1', port: 'et-0/0/1', site: 'AMS1' }, { device: 'fra-r1', port: 'et-0/0/2', site: 'FRA1' }],
    },
    active: true, currentState: 'up', stateSinceMs: T0, lastTransitionAtMs: null, upSince: null,
    segments: [[T0 - 60_000, T0 - 30_000, 'down'], [T0 - 30_000, T0, 'up']] as unknown[],
  })
  /** Boot on this state.json, then save as a running server would. */
  function boot(state: unknown, transitions?: string) {
    const dir = makeTempDir()
    const raw = typeof state === 'string' ? state : JSON.stringify(state)
    writeFileSync(join(dir, 'state.json'), raw, 'utf8')
    if (transitions !== undefined) writeFileSync(join(dir, 'transitions.ndjson'), transitions, 'utf8')
    const warnings: string[] = []
    const store = createReliabilityStore({ dir, onWarn: (msg) => warnings.push(msg) })
    store.flush()
    const kept = (name: string) => {
      const files = readdirSync(dir).filter((f) => f.startsWith(`${name}.bad-`))
      return files.map((f) => readFileSync(join(dir, f), 'utf8'))
    }
    const saved = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as { links: Record<string, { segments: unknown[] }> }
    return { raw, warnings, kept, saved }
  }
  const file = (links: Record<string, unknown>) => ({ version: 1, lastSampleAtMs: T0, links })

  it('test_store_oneDamagedLink_losesOnlyThatLink', () => {
    const { raw, warnings, kept, saved } = boot(file({ a: link('a'), b: { ...link('b'), currentState: 5 }, c: null }))
    expect(Object.keys(saved.links)).toEqual(['a'])
    expect(saved.links.a!.segments).toEqual(link('a').segments)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/2 damaged.*b, c/)
    expect(kept('state.json')).toEqual([raw]) // the save has already replaced the file itself
  })

  it('test_store_oneDamagedSegment_keepsTheRestOfTheLink', () => {
    const damaged = { ...link('a'), segments: [...link('a').segments, [T0, 'x', 'up']] }
    const { warnings, saved } = boot(file({ a: damaged }))
    expect(saved.links.a!.segments).toEqual(link('a').segments)
    expect(warnings).toHaveLength(1)
  })

  it('test_store_unreadableFile_isRenamedNotOverwritten', () => {
    const transitions = `${JSON.stringify({ t: T0, op: 'hb' })}\n`
    const { raw, warnings, kept } = boot('{"version":1,"links":{"a":', transitions)
    expect(kept('state.json')).toEqual([raw])
    expect(kept('transitions.ndjson')).toEqual([transitions]) // they only make sense together
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/state\.json\.bad-2/)
  })

  it('test_store_unknownVersion_isRenamedNotOverwritten', () => {
    const { raw, warnings, kept } = boot({ ...file({ a: link('a') }), version: 2 })
    expect(kept('state.json')).toEqual([raw])
    expect(warnings).toHaveLength(1)
  })

  it('test_store_fileFromBeforeLastSeen_loadsCompletely', () => {
    const { warnings, kept, saved } = boot(file({ a: link('a'), b: link('b') }))
    expect(Object.keys(saved.links)).toEqual(['a', 'b'])
    expect([warnings, kept('state.json')]).toEqual([[], []])
  })
})
