import { describe, expect, it } from 'vitest'
import type { BgpExternalStub } from '../src/bgp'
import type { DeviceHealthAlarm } from '../src/devicehealth'
import type { CircuitLive } from '../src/livestatus'
import { circuitCritOpticAlert, summarizeOptic, type CircuitEndHealth, type PortHealthSnapshot } from '../src/linkhealth'
import {
  buildMapAlarms,
  classifyAlarmReason,
  computeLinkBounds,
  hasAnyBgpStubAdminDownLink,
  isBgpStubAdminDown,
  isBgpStubDown,
  lineDownInfo,
  summarizeMapAlarms,
  type MapAlarmLinkInput,
} from '../src/mapalarms'

function portHealth(overrides: Partial<PortHealthSnapshot> = {}): PortHealthSnapshot {
  return {
    rxPps: 10_000,
    txPps: 10_000,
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
    mtu: 9216,
    optic: null,
    ...overrides,
  }
}

function circuitEnd(overrides: Partial<CircuitEndHealth> = {}): CircuitEndHealth {
  return {
    ...portHealth(),
    site: 'ory',
    device: 'ory-core-1',
    iface: 'et-0/0/1',
    operState: 'UP',
    adminState: 'UP',
    capacityBps: 100e9,
    rxBps: 1e9,
    txBps: 1e9,
    stale: false,
    ...overrides,
  }
}

function makeLine(overrides: Partial<MapAlarmLinkInput> = {}): MapAlarmLinkInput {
  return {
    key: 'ory-core-1~fra2-core-1',
    siteA: 'ory',
    siteZ: 'fra2',
    title: 'ory-core-1 ↔ fra2-core-1',
    cids: ['CID-1'],
    paths: {
      whole: [
        [
          [48.86, 2.35],
          [50.11, 8.68],
        ],
      ],
    },
    layersPresent: ['physical', 'isis'],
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
    routers: ['tls-edge-1'],
    interfaces: ['tls-edge-1:et-0/0/1'],
    ipv4: { received: 900_000, installed: 900_000, sent: 120 },
    ipv6: null,
    sessionsUp: 2,
    sessionsTotal: 2,
    stale: false,
    scrubActive: false,
    live: { rxBps: 1e9, txBps: 500e6, capacityBps: 100e9, stale: false },
    links: [
      {
        router: 'tls-edge-1',
        interface: 'et-0/0/1',
        description: 'EXT:ISP:LUMEN',
        operState: 'UP',
        adminState: 'UP',
        capacityBps: 100e9,
        rxBps: 1e9,
        txBps: 500e6,
        stale: false,
      },
    ],
    exchanges: [],
    sessions: [],
    ...overrides,
  }
}

const SITES = [
  { name: 'ory', latitude: 48.86, longitude: 2.35 },
  { name: 'fra2', latitude: 50.11, longitude: 8.68 },
  { name: 'tls', latitude: 43.6, longitude: 1.44 },
  { name: 'nogeo', latitude: null, longitude: null },
]

describe('shared/mapalarms', () => {
  it('test_isBgpStubDown_portDownSessionsDownStandbyScrubAndAdminDown', () => {
    const portDownStale = makeStub({
      links: [{ ...makeStub().links[0]!, operState: 'DOWN', adminState: 'UP', stale: true }],
    })
    expect(isBgpStubAdminDown(portDownStale)).toBe(false)
    expect(isBgpStubDown(portDownStale)).toBe(true)

    const zeroSessions = makeStub({ sessionsUp: 0, sessionsTotal: 2, stale: false, links: [] })
    expect(isBgpStubDown(zeroSessions)).toBe(true)

    const zeroSessionsStale = makeStub({ sessionsUp: 0, sessionsTotal: 2, stale: true, links: [] })
    expect(isBgpStubDown(zeroSessionsStale)).toBe(false)

    const standbyScrub = makeStub({
      id: 'tls:scrub:64400',
      category: 'scrub',
      label: 'SCRUB-NET',
      scrubActive: false,
      sessionsUp: 0,
      sessionsTotal: 2,
    })
    expect(isBgpStubDown(standbyScrub)).toBe(false)

    const standbyScrubPortDown = makeStub({
      ...standbyScrub,
      links: [{ ...standbyScrub.links[0]!, operState: 'DOWN', adminState: 'UP' }],
    })
    expect(isBgpStubDown(standbyScrubPortDown)).toBe(true)

    const allAdminDown = makeStub({
      sessionsUp: 0,
      sessionsTotal: 2,
      links: [{ ...makeStub().links[0]!, operState: 'DOWN', adminState: 'DOWN' }],
    })
    expect(isBgpStubAdminDown(allAdminDown)).toBe(true)
    expect(isBgpStubDown(allAdminDown)).toBe(false)

    const alarms = buildMapAlarms({ lines: [], circuitLive: undefined, bgpStubs: [allAdminDown], sites: SITES })
    expect(alarms).toEqual([])
  })

  it('test_lineDownInfo_singlePartialIgpOnlyAndAllAdminDown', () => {
    const downLive = new Map<string, CircuitLive>([
      [
        'CID-1',
        {
          pct: null,
          bps: null,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: ['ory-core-1:et-0/0/1 Port DOWN'],
            ends: [circuitEnd({ operState: 'DOWN', adminState: 'UP' })],
          },
        },
      ],
      [
        'CID-2',
        {
          pct: 12,
          bps: 12e9,
          stale: false,
          health: {
            severity: 'ok',
            mtuMismatch: false,
            alerts: [],
            ends: [circuitEnd({ iface: 'et-0/0/2', operState: 'UP', adminState: 'UP' })],
          },
        },
      ],
    ])

    expect(lineDownInfo(makeLine({ cids: ['CID-1'] }), downLive)).toEqual({
      down: true,
      badgeLabel: '⚠ DOWN',
      downCircuits: 1,
      totalCircuits: 1,
      allAdminDown: false,
    })

    expect(lineDownInfo(makeLine({ cids: ['CID-1', 'CID-2'] }), downLive)).toEqual({
      down: true,
      badgeLabel: '⚠ 1/2 DOWN',
      downCircuits: 1,
      totalCircuits: 2,
      allAdminDown: false,
    })

    expect(lineDownInfo(makeLine({ cids: ['CID-2'], igpDown: true }), downLive)).toEqual({
      down: true,
      badgeLabel: '⚠ IGP DOWN',
      downCircuits: 0,
      totalCircuits: 1,
      allAdminDown: false,
    })

    // All monitored circuit ends admin-down suppresses IGP down as well
    const adminLive = new Map<string, CircuitLive>([
      [
        'CID-1',
        {
          pct: null,
          bps: null,
          stale: false,
          health: {
            severity: 'ok',
            mtuMismatch: false,
            alerts: [],
            ends: [circuitEnd({ operState: 'DOWN', adminState: 'DOWN' })],
          },
        },
      ],
    ])
    expect(lineDownInfo(makeLine({ cids: ['CID-1'], igpDown: true }), adminLive)).toEqual({
      down: false,
      badgeLabel: null,
      downCircuits: 0,
      totalCircuits: 1,
      allAdminDown: true,
    })

    // Fully recovered
    expect(lineDownInfo(makeLine({ cids: ['CID-2'], igpDown: false }), downLive)).toEqual({
      down: false,
      badgeLabel: null,
      downCircuits: 0,
      totalCircuits: 1,
      allAdminDown: false,
    })
  })

  it('test_buildMapAlarms_consolidatesReasonsSortsBySeverityAndPopulatesRequiredLayers', () => {
    const fiberCutLine = makeLine({
      key: 'ory-core-1~fra2-core-1',
      title: 'ory-core-1 ↔ fra2-core-1',
      cids: ['CID-CUT'],
      igpDown: true,
      isisOneWay: true,
      layersPresent: ['physical', 'isis'],
    })
    const errLine = makeLine({
      key: 'ams~fra2',
      title: 'ams ↔ fra2',
      cids: ['CID-ERR'],
      layersPresent: ['physical'],
    })
    const opticCritLine = makeLine({
      key: 'lon~ory',
      title: 'lon ↔ ory',
      cids: ['CID-OPTIC'],
      layersPresent: ['physical'],
    })
    const warnStaleIgpLine = makeLine({
      key: 'mad~ory',
      title: 'mad ↔ ory',
      cids: [],
      igpStale: true,
      isisAsymmetric: true,
      metric: { a: 10, z: 100 },
      lldpUnconfirmed: true,
      layersPresent: ['isis', 'physical'],
    })
    const warnDiscardLine = makeLine({
      key: 'zrh~fra2',
      title: 'zrh ↔ fra2',
      cids: ['CID-WARN'],
      layersPresent: ['physical'],
    })
    const adminShutLine = makeLine({
      key: 'shut~fra2',
      title: 'shut ↔ fra2',
      cids: ['CID-SHUT'],
      igpDown: true,
      layersPresent: ['physical', 'isis'],
    })

    const circuitLive = new Map<string, CircuitLive>([
      [
        'CID-CUT',
        {
          pct: null,
          bps: null,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: ['ory-core-1:et-0/0/1 Port DOWN', 'ory-core-1:et-0/0/1 RX LOS'],
            ends: [
              circuitEnd({
                operState: 'DOWN',
                adminState: 'UP',
                optic: {
                  pmd: '100GBASE-LR4',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -40,
                  rxMaxDbm: -40,
                  txMinDbm: null,
                  txMaxDbm: null,
                  rxLos: true,
                  txFault: false,
                  severity: 'crit',
                },
              }),
            ],
          },
        },
      ],
      [
        'CID-ERR',
        {
          pct: 20,
          bps: 20e9,
          stale: false,
          errorRate: 5.5,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: ['ams-core-1:et-0/0/2 Active errors (5.5/s)'],
            ends: [circuitEnd({ device: 'ams-core-1', iface: 'et-0/0/2', rxErrorsRate: 5.5 })],
          },
        },
      ],
      [
        'CID-OPTIC',
        {
          pct: 5,
          bps: 5e9,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: ['lon-core-1:et-0/0/3 RX low alarm (-16.5 dBm ≤ -16.0)'],
            ends: [
              circuitEnd({
                device: 'lon-core-1',
                iface: 'et-0/0/3',
                optic: {
                  pmd: '100GBASE-LR4',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -16.5,
                  rxMaxDbm: -15,
                  txMinDbm: 0,
                  txMaxDbm: 0.5,
                  rxLos: false,
                  txFault: false,
                  thresholds: {
                    rxHighAlarmDbm: null,
                    rxHighWarnDbm: null,
                    rxLowWarnDbm: -13.0,
                    rxLowAlarmDbm: -16.0,
                    txHighAlarmDbm: null,
                    txHighWarnDbm: null,
                    txLowWarnDbm: null,
                    txLowAlarmDbm: null,
                  },
                  alarms: ['rx-low-alarm'],
                  severity: 'crit',
                },
              }),
            ],
          },
        },
      ],
      [
        'CID-WARN',
        {
          pct: 10,
          bps: 10e9,
          stale: false,
          health: {
            severity: 'warn',
            mtuMismatch: true,
            alerts: ['zrh-core-1:et-0/0/1 Active discards (3.0/s)', 'MTU mismatch (1514 vs 9216)'],
            ends: [circuitEnd({ device: 'zrh-core-1', rxDiscardsRate: 3 })],
          },
        },
      ],
      [
        'CID-SHUT',
        {
          pct: null,
          bps: null,
          stale: false,
          health: {
            severity: 'ok',
            mtuMismatch: false,
            alerts: [],
            ends: [circuitEnd({ operState: 'DOWN', adminState: 'DOWN' })],
          },
        },
      ],
    ])

    const scrubStub = makeStub({
      id: 'tls:scrub:64400',
      category: 'scrub',
      label: 'SCRUB-NET',
      scrubActive: true,
    })
    const partialBgpStub = makeStub({
      id: 'tls:ixp:FRANCE-IX',
      category: 'ixp',
      label: 'France-IX',
      sessionsUp: 1,
      sessionsTotal: 3,
    })
    const healthyStub = makeStub({ id: 'tls:transit:1299', label: 'Arelion' })

    const alarms = buildMapAlarms({
      lines: [warnDiscardLine, errLine, fiberCutLine, opticCritLine, warnStaleIgpLine, adminShutLine],
      circuitLive,
      bgpStubs: [partialBgpStub, healthyStub, scrubStub],
      sites: SITES,
    })

    // adminShutLine and healthyStub excluded; fiberCutLine consolidated into 1 card
    expect(alarms.map((a) => [a.id, a.kind, a.severity, a.isDown])).toEqual([
      ['link:ory-core-1~fra2-core-1', 'down', 'crit', true],
      ['bgp:tls:scrub:64400', 'scrub', 'crit', false],
      ['link:ams~fra2', 'error', 'crit', false],
      ['link:lon~ory', 'optic', 'crit', false],
      ['bgp:tls:ixp:FRANCE-IX', 'bgp', 'warn', false],
      ['link:mad~ory', 'igp', 'warn', false],
      ['link:zrh~fra2', 'warn', 'warn', false],
    ])

    const cutAlarm = alarms[0]!
    expect(cutAlarm.reasons).toContain('ory-core-1:et-0/0/1 Port DOWN')
    expect(cutAlarm.reasons).toContain('ory-core-1:et-0/0/1 RX LOS')
    expect(cutAlarm.opticTypes).toEqual(['100GBASE-LR4'])
    expect(alarms.find((a) => a.id === 'link:ams~fra2')?.opticTypes).toBeUndefined()
    expect(cutAlarm.reasons.some((r) => r.includes('One-way IS-IS'))).toBe(true)
    expect(cutAlarm.target.type === 'link' && cutAlarm.target.requiredLayers).toEqual(['physical', 'isis'])

    const scrubAlarm = alarms[1]!
    expect(scrubAlarm.target).toMatchObject({ type: 'bgp', stubId: 'tls:scrub:64400', latLng: [43.6, 1.44] })

    const staleIgpAlarm = alarms.find((a) => a.id === 'link:mad~ory')!
    expect(staleIgpAlarm.isDown).toBe(false)
    expect(staleIgpAlarm.reasons.some((r) => r.includes('Stale IGP'))).toBe(true)
    expect(staleIgpAlarm.reasons.some((r) => r.includes('Asymmetric IS-IS'))).toBe(true)
    expect(staleIgpAlarm.reasons.some((r) => r.includes('LLDP unconfirmed'))).toBe(true)

    expect(summarizeMapAlarms(alarms)).toEqual({
      total: 7,
      down: 1,
      crit: 4,
      warn: 3,
    })
  })

  it('test_computeLinkBounds_normalCoincidentAndAntimeridianSplit', () => {
    expect(computeLinkBounds([])).toBeNull()
    expect(computeLinkBounds([[]])).toBeNull()

    expect(
      computeLinkBounds([
        [
          [48.86, 2.35],
          [50.11, 8.68],
        ],
      ]),
    ).toEqual([
      [48.86, 2.35],
      [50.11, 8.68],
    ])

    // Antimeridian split: right piece spans 62 deg vs left 40 deg -> picks longer piece
    const splitBounds = computeLinkBounds([
      [
        [35, 140],
        [36, 180],
      ],
      [
        [36, -180],
        [34, -118],
      ],
    ])
    expect(splitBounds).toEqual([
      [34, -180],
      [36, -118],
    ])
  })

  it('test_buildMapAlarms_staleOpticAlarm_isInNeitherListNorArc', () => {
    const optic = (severity: 'crit' | 'warn') => ({
      pmd: null, vendorPart: null, lanes: 4, rxMinDbm: -30, rxMaxDbm: -30, txMinDbm: 0, txMaxDbm: 0, rxLos: false,
      txFault: false, thresholds: null, alarms: [severity === 'crit' ? 'rx-low-alarm' : 'rx-low-warn'], severity,
    })
    const alarms = (severity: 'crit' | 'warn', stale: boolean) => {
      const end = circuitEnd({ stale, optic: optic(severity) as CircuitEndHealth['optic'] })
      const health = { severity, alerts: [], mtuMismatch: false, ends: [end] }
      const list = buildMapAlarms({
        lines: [makeLine({ cids: ['C'] })],
        circuitLive: new Map([['C', { pct: null, bps: null, stale, health } as CircuitLive]]),
        bgpStubs: [makeStub({ links: [{ ...makeStub().links[0]!, stale, health: portHealth({ optic: end.optic }) }] })],
        sites: SITES,
      })
      return { list: list.map((a) => a.kind), arc: circuitCritOpticAlert(health) !== null }
    }
    expect(alarms('crit', false)).toEqual({ list: ['optic', 'optic'], arc: true })
    expect(alarms('crit', true)).toEqual({ list: [], arc: false })
    expect(alarms('warn', false).list).toEqual(['optic', 'optic'])
    expect(alarms('warn', true).list).toEqual([])
  })

  it('test_buildMapAlarms_bgpPortErrorsOpticsAndStaleErrorSuppression', () => {
    const bgpErrStub = makeStub({
      id: 'tls:transit:1299',
      label: 'Arelion',
      links: [{ ...makeStub().links[0]!, health: portHealth({ rxErrorsRate: 4.5 }) }],
    })
    const bgpOpticWarnStub = makeStub({
      id: 'tls:pni:13335',
      category: 'pni',
      label: 'Cloudflare',
      site: 'nogeo',
      links: [
        {
          ...makeStub().links[0]!,
          health: portHealth({
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -13.5,
              rxMaxDbm: -12,
              txMinDbm: 0,
              txMaxDbm: 0.5,
              rxLos: false,
              txFault: false,
              thresholds: {
                rxHighAlarmDbm: null,
                rxHighWarnDbm: null,
                rxLowWarnDbm: -13.0,
                rxLowAlarmDbm: -16.0,
                txHighAlarmDbm: null,
                txHighWarnDbm: null,
                txLowWarnDbm: null,
                txLowAlarmDbm: null,
              },
              alarms: ['rx-low-warn'],
              severity: 'warn',
            },
          }),
        },
      ],
    })
    const bgpDownZeroSessions = makeStub({
      id: 'ory:transit:2914',
      site: 'ory',
      label: 'NTT',
      sessionsUp: 0,
      sessionsTotal: 2,
      links: [],
    })
    const staleErrLink = makeLine({
      key: 'stale-err',
      title: 'stale ↔ err',
      cids: ['CID-STALE-ERR'],
      layersPresent: [],
    })
    const circuitLive = new Map<string, CircuitLive>([
      [
        'CID-STALE-ERR',
        {
          pct: null,
          bps: null,
          stale: true,
          health: {
            severity: 'crit',
            mtuMismatch: true,
            alerts: ['ory-core-1:et-0/0/1 Active errors (9.0/s)', 'MTU mismatch (1500 vs 9000)'],
            ends: [circuitEnd({ rxErrorsRate: 9, stale: true })],
          },
        },
      ],
    ])

    const alarms = buildMapAlarms({
      lines: [staleErrLink],
      circuitLive,
      bgpStubs: [bgpOpticWarnStub, bgpErrStub, bgpDownZeroSessions],
      sites: SITES,
    })

    expect(alarms.map((a) => [a.id, a.kind, a.severity, a.isDown])).toEqual([
      ['bgp:ory:transit:2914', 'down', 'crit', true],
      ['bgp:tls:transit:1299', 'error', 'crit', false],
      ['bgp:tls:pni:13335', 'optic', 'warn', false],
      ['link:stale-err', 'warn', 'warn', false],
    ])
    // Stale error must not escalate MTU warn to crit
    expect(alarms[3]!.reasons).toEqual(['MTU mismatch (1500 vs 9000)'])
    expect(alarms[2]!.target).toMatchObject({ type: 'bgp', latLng: null })
  })

  it('test_buildMapAlarms_classifiesDeviceTxAndRxHighLowOpticAlarms', () => {
    const txCritLine = makeLine({ key: 'tx-crit', title: 'tx ↔ crit', cids: ['CID-TX-CRIT'] })
    const txWarnStub = makeStub({
      id: 'ory:pni:64512',
      category: 'pni',
      label: 'PeerX',
      site: 'ory',
      links: [
        {
          ...makeStub().links[0]!,
          health: portHealth({
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -3,
              rxMaxDbm: -2,
              txMinDbm: -6.4,
              txMaxDbm: -5.9,
              rxLos: false,
              txFault: false,
              thresholds: {
                rxHighAlarmDbm: null,
                rxHighWarnDbm: null,
                rxLowWarnDbm: null,
                rxLowAlarmDbm: null,
                txHighAlarmDbm: null,
                txHighWarnDbm: null,
                txLowWarnDbm: -6.0,
                txLowAlarmDbm: -7.0,
              },
              alarms: ['tx-low-warn'],
              severity: 'warn',
            },
          }),
        },
      ],
    })
    const circuitLive = new Map<string, CircuitLive>([
      [
        'CID-TX-CRIT',
        {
          pct: 5,
          bps: 5e9,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: [],
            ends: [
              circuitEnd({
                device: 'bru-core-1',
                iface: 'et-0/0/2',
                optic: {
                  pmd: '100GBASE-ZR',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -22.5,
                  rxMaxDbm: -22.1,
                  txMinDbm: 7.2,
                  txMaxDbm: 7.8,
                  rxLos: false,
                  txFault: false,
                  thresholds: {
                    rxHighAlarmDbm: 5.89,
                    rxHighWarnDbm: 4.89,
                    rxLowWarnDbm: -32.21,
                    rxLowAlarmDbm: -33.01,
                    txHighAlarmDbm: 7.49,
                    txHighWarnDbm: 6.49,
                    txLowWarnDbm: -2.5,
                    txLowAlarmDbm: -3.5,
                  },
                  alarms: ['tx-high-alarm'],
                  severity: 'crit',
                },
              }),
            ],
          },
        },
      ],
    ])
    const alarms = buildMapAlarms({ lines: [txCritLine], circuitLive, bgpStubs: [txWarnStub], sites: SITES })
    expect(alarms.map((a) => [a.id, a.kind, a.severity, a.reasons])).toEqual([
      ['link:tx-crit', 'optic', 'crit', ['bru-core-1:et-0/0/2 TX high alarm (+7.8 dBm · thr: warn +6.5 / alm +7.5 dBm)']],
      ['bgp:ory:pni:64512', 'optic', 'warn', ['tls-edge-1:et-0/0/1 TX low warning (-6.4 dBm · thr: warn -6.0 / alm -7.0 dBm)']],
    ])
    expect(alarms[0]!.opticTypes).toEqual(['100GBASE-ZR'])
    expect(alarms[1]!.opticTypes).toEqual(['100GBASE-LR4'])
    expect(alarms[0]!.opticGauges).toEqual([
      {
        label: 'bru-core-1:et-0/0/2 TX',
        pmd: '100GBASE-ZR',
        axis: 'tx',
        minDbm: 7.2,
        maxDbm: 7.8,
        severity: 'crit',
        lowAlarmDbm: -3.5,
        lowWarnDbm: -2.5,
        highWarnDbm: 6.49,
        highAlarmDbm: 7.49,
      },
    ])
    expect(alarms[1]!.opticGauges).toEqual([
      {
        label: 'tls-edge-1:et-0/0/1 TX',
        pmd: '100GBASE-LR4',
        axis: 'tx',
        minDbm: -6.4,
        maxDbm: -5.9,
        severity: 'warn',
        lowAlarmDbm: -7.0,
        lowWarnDbm: -6.0,
        highWarnDbm: null,
        highAlarmDbm: null,
      },
    ])
  })

  it('test_buildMapAlarms_nonDomOpticAllZeroThresholds_producesNoAlarm', () => {
    const nonDomOptic = summarizeOptic({
      present: true,
      form_factor: 'SFP',
      ethernet_pmd: '1G SFP',
      thresholds: {
        rx_high_alarm_dbm: 0,
        rx_high_warn_dbm: 0,
        rx_low_warn_dbm: 0,
        rx_low_alarm_dbm: 0,
        tx_high_alarm_dbm: 0,
        tx_high_warn_dbm: 0,
        tx_low_warn_dbm: 0,
        tx_low_alarm_dbm: 0,
      },
      channels: [{ rx_power_dbm: 0, tx_power_dbm: 0, rx_los: false, tx_fault: false }],
    })
    const line = makeLine({
      key: 'rtr-pe-sof05~acp',
      siteA: 'sof',
      siteZ: 'acp',
      title: 'rtr-pe-sof05 ↔ acp',
      cids: ['CID-SOF-ACP'],
      layersPresent: ['physical'],
    })
    const circuitLive = new Map<string, CircuitLive>([
      [
        'CID-SOF-ACP',
        {
          pct: 1,
          bps: 10e6,
          stale: false,
          health: {
            severity: nonDomOptic?.severity ?? 'ok',
            mtuMismatch: false,
            alerts: [],
            ends: [
              circuitEnd({
                site: 'sof',
                device: 'rtr-pe-sof05',
                iface: 'GigabitEthernet0/0/0/6',
                capacityBps: 1e9,
                optic: nonDomOptic,
              }),
            ],
          },
        },
      ],
    ])
    const alarms = buildMapAlarms({
      lines: [line],
      circuitLive,
      bgpStubs: [],
      sites: SITES,
    })
    expect(alarms).toEqual([])
  })

  it('test_buildMapAlarms_deviceAlarms_rankedBelowDownAndErrorLinkAlarms', () => {
    const downLine = makeLine({ key: 'down-line', title: 'down ↔ line', cids: ['CID-DOWN'] })
    const errLine = makeLine({ key: 'err-line', title: 'err ↔ line', cids: ['CID-ERR'] })
    const circuitLive = new Map<string, CircuitLive>([
      [
        'CID-DOWN',
        {
          pct: null,
          bps: null,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: [],
            ends: [circuitEnd({ operState: 'DOWN', adminState: 'UP' })],
          },
        },
      ],
      [
        'CID-ERR',
        {
          pct: 20,
          bps: 20e9,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: [],
            ends: [circuitEnd({ device: 'ams-core-1', iface: 'et-0/0/2', rxErrorsRate: 4 })],
          },
        },
      ],
    ])
    const deviceAlarms: DeviceHealthAlarm[] = [
      {
        device: 'nogeo-rt-1',
        site: 'nogeo',
        severity: 'warn',
        criticalAlarmCount: 0,
        majorAlarmCount: 2,
        minorAlarmCount: 0,
        reasons: ['2 MAJOR alarms', 'NTP unsynchronized (0/4 reachable)'],
      },
      {
        device: 'ory-core-1',
        site: 'ory',
        severity: 'crit',
        criticalAlarmCount: 1,
        majorAlarmCount: 0,
        minorAlarmCount: 0,
        reasons: ['1 CRITICAL alarm', '1 PSU fault'],
      },
    ]

    const alarms = buildMapAlarms({
      lines: [errLine, downLine],
      circuitLive,
      bgpStubs: [],
      sites: SITES,
      deviceAlarms,
    })

    expect(alarms.map((a) => [a.id, a.kind, a.severity, a.isDown])).toEqual([
      ['link:down-line', 'down', 'crit', true],
      ['link:err-line', 'error', 'crit', false],
      ['device:ory-core-1', 'device', 'crit', false],
      ['device:nogeo-rt-1', 'device', 'warn', false],
    ])
    expect(alarms[2]!.target).toEqual({
      type: 'device',
      device: 'ory-core-1',
      site: 'ory',
      latLng: [48.86, 2.35],
    })
    expect(alarms[3]!.target).toEqual({
      type: 'device',
      device: 'nogeo-rt-1',
      site: 'nogeo',
      latLng: null,
    })
  })

  it('test_buildMapAlarms_extendedFcsCdrLolAndOpticFault_elevatedToCritErrorAndOptic', () => {
    const fcsLine = makeLine({ key: 'fcs-line', title: 'fcs ↔ line', cids: ['CID-FCS'] })
    const cdrLine = makeLine({ key: 'cdr-line', title: 'cdr ↔ line', cids: ['CID-CDR'] })
    const circuitLive = new Map<string, CircuitLive>([
      [
        'CID-FCS',
        {
          pct: 10,
          bps: 10e9,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: [],
            ends: [circuitEnd({ rxFcsErrorsRate: 1.5 })],
          },
        },
      ],
      [
        'CID-CDR',
        {
          pct: 10,
          bps: 10e9,
          stale: false,
          health: {
            severity: 'crit',
            mtuMismatch: false,
            alerts: [],
            ends: [
              circuitEnd({
                optic: {
                  pmd: '100GBASE-LR4',
                  vendorPart: null,
                  lanes: 4,
                  rxMinDbm: -4,
                  rxMaxDbm: -3,
                  txMinDbm: 0,
                  txMaxDbm: 1,
                  rxLos: false,
                  txFault: false,
                  rxCdrLol: true,
                  severity: 'crit',
                },
              }),
            ],
          },
        },
      ],
    ])

    const fcsBgpStub = makeStub({
      id: 'tls:transit:9999',
      label: 'FCS-Peer',
      links: [{ ...makeStub().links[0]!, health: portHealth({ rxFcsErrorsRate: 2.0 }) }],
    })
    const faultOpticStub = makeStub({
      id: 'tls:pni:8888',
      category: 'pni',
      label: 'OpticFault-Peer',
      links: [
        {
          ...makeStub().links[0]!,
          health: portHealth({
            optic: {
              pmd: '400GBASE-DR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -3,
              rxMaxDbm: -2,
              txMinDbm: 0,
              txMaxDbm: 1,
              rxLos: false,
              txFault: false,
              faultCondition: true,
              severity: 'crit',
            },
          }),
        },
      ],
    })

    const alarms = buildMapAlarms({
      lines: [cdrLine, fcsLine],
      circuitLive,
      bgpStubs: [faultOpticStub, fcsBgpStub],
      sites: SITES,
    })

    expect(alarms.map((a) => [a.id, a.kind, a.severity])).toEqual([
      ['link:fcs-line', 'error', 'crit'],
      ['bgp:tls:transit:9999', 'error', 'crit'],
      ['link:cdr-line', 'optic', 'crit'],
      ['bgp:tls:pni:8888', 'optic', 'crit'],
    ])
    expect(alarms[2]!.opticTypes).toEqual(['100GBASE-LR4'])
    expect(alarms[3]!.opticTypes).toEqual(['400GBASE-DR4'])
  })

  it('test_buildMapAlarms_preservesLinkCidsAndEdgeNodesAndDetectsPartialBgpAdminDown', () => {
    const lineWithMetadata = makeLine({
      key: 'ory-core-1~fra2-core-1',
      cids: ['CID-1', 'CID-2'],
      edgeNodes: ['ory-core-1', 'fra2-core-1'],
      igpDown: true,
    })
    const lineWithoutCidsOrEdge = makeLine({
      key: 'mad~zrh',
      title: 'mad ↔ zrh',
      cids: [],
      igpDown: true,
    })

    const alarms = buildMapAlarms({
      lines: [lineWithMetadata, lineWithoutCidsOrEdge],
      circuitLive: undefined,
      bgpStubs: [],
      sites: SITES,
    })

    const withMetaAlarm = alarms.find((a) => a.id === 'link:ory-core-1~fra2-core-1')!
    expect(withMetaAlarm.target).toMatchObject({
      type: 'link',
      cids: ['CID-1', 'CID-2'],
      edgeNodes: ['ory-core-1', 'fra2-core-1'],
    })

    const withoutMetaAlarm = alarms.find((a) => a.id === 'link:mad~zrh')!
    expect(withoutMetaAlarm.target.type).toBe('link')
    if (withoutMetaAlarm.target.type === 'link') {
      expect(withoutMetaAlarm.target.cids).toBeUndefined()
      expect(withoutMetaAlarm.target.edgeNodes).toBeUndefined()
    }

    // Partial admin-down BGP stub (1 of 2 links admin-down)
    const partialAdminDownStub = makeStub({
      links: [
        { ...makeStub().links[0]!, interface: 'et-0/0/1', operState: 'DOWN', adminState: 'DOWN' },
        { ...makeStub().links[0]!, interface: 'et-0/0/2', operState: 'UP', adminState: 'UP' },
      ],
    })
    expect(hasAnyBgpStubAdminDownLink(partialAdminDownStub)).toBe(true)
    expect(isBgpStubAdminDown(partialAdminDownStub)).toBe(false)

    // Healthy stub has no admin-down links
    expect(hasAnyBgpStubAdminDownLink(makeStub())).toBe(false)

    // Stub with no links has no admin-down links
    expect(hasAnyBgpStubAdminDownLink(makeStub({ links: [] }))).toBe(false)
  })
})

it('classifyAlarmReason sorts a port-health reason into one class', () => {
  for (const r of ['Port DOWN', 'RX LOS', 'TX fault', 'BFD DOWN (isis)', 'LAG degraded (0/2)']) {
    expect(classifyAlarmReason(r)).toBe('crit')
  }
  expect(classifyAlarmReason('Active errors (1.0/s)')).toBe('errors')
  expect(classifyAlarmReason('Active errors (<0.1/s)')).toBe('errors')
  expect(classifyAlarmReason('Active FCS/CRC errors (1.5/s)')).toBe('errors')
  expect(classifyAlarmReason('RX low alarm (-18.2 dBm)')).toBe('critOptic')
  expect(classifyAlarmReason('RX CDR LOL')).toBe('critOptic')
  expect(classifyAlarmReason('Optic fault')).toBe('critOptic')
  expect(classifyAlarmReason('TX high warning (+3.1 dBm)')).toBe('warnOptic')
  expect(classifyAlarmReason('LAG degraded (1/2)')).toBe('warn')
  expect(classifyAlarmReason('MTU mismatch')).toBe('warn')
})

it('test_buildMapAlarms_propagatesDeviceTempGauges', () => {
  const devAlarm: DeviceHealthAlarm = {
    device: 'bl631',
    site: 'ams',
    severity: 'warn',
    criticalAlarmCount: 0,
    majorAlarmCount: 0,
    minorAlarmCount: 0,
    reasons: ['1 temp warning'],
    tempGauges: [
      {
        label: 'TempSensor1',
        description: 'Front-panel inlet',
        tempC: 47.5,
        severity: 'warn',
        lowAlarmC: null,
        lowWarnC: null,
        highWarnC: 45,
        highAlarmC: 55,
        highShutdownC: 65,
      },
    ],
  }
  const alarms = buildMapAlarms({
    lines: [],
    circuitLive: undefined,
    bgpStubs: [],
    sites: SITES,
    deviceAlarms: [devAlarm],
  })
  expect(alarms).toHaveLength(1)
  expect(alarms[0]!.tempGauges).toEqual(devAlarm.tempGauges)
})
