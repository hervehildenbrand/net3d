import { afterEach, describe, expect, test, vi } from 'vitest'
import type { BfdPortSummary } from '@net3d/shared'
import { createNetstatexClient, mergeBfdSummary, type NetstatexClient } from '../src/netstatex'
import { buildCircuitHealthMap } from '../src/circuit-health'
import { buildApp } from '../src/app'
import type { NetBoxClient } from '../src/netbox'

afterEach(() => {
  vi.restoreAllMocks()
})

function makeFakeNetbox(): NetBoxClient {
  return {
    getStatus: async () => ({ backend: 'netbox', version: '4.1', napalmAvailable: false }),
    getSites: async () => [
      {
        id: '1',
        name: 'ams1',
        latitude: 52.3,
        longitude: 4.9,
        region: null,
        status: 'ACTIVE',
        physicalAddress: null,
        facility: null,
        role: null,
        rackCount: 1,
        deviceCount: 1,
        hasActiveDevices: null,
      },
      {
        id: '2',
        name: 'ory',
        latitude: 48.8,
        longitude: 2.3,
        region: null,
        status: 'ACTIVE',
        physicalAddress: null,
        facility: null,
        role: null,
        rackCount: 1,
        deviceCount: 1,
        hasActiveDevices: null,
      },
    ],
    getSiteRacks: async (site) => [
      {
        id: `r-${site}`,
        name: `R1-${site}`,
        uHeight: 42,
        location: null,
        devices: [
          {
            id: `d-${site}`,
            name: site === 'ams1' ? 'ams-rt1' : 'ory-rt1',
            position: 40,
            face: 'front',
            uHeight: 2,
            isFullDepth: true,
            roleName: 'Core Router',
            roleColor: '#3b82f6',
            manufacturer: 'Juniper',
            model: 'PTX10004',
            platform: 'juniper-junos-evo',
            status: 'active',
            primaryIp: null,
            oobIp: null,
            serial: null,
            assetTag: null,
            description: null,
          },
        ],
      },
    ],
    getSiteCables: async (site) => [
      {
        id: `c-${site}`,
        label: null,
        type: 'smf',
        status: 'connected',
        color: '',
        length: null,
        lengthUnit: null,
        a: {
          kind: 'device',
          name: 'et-0/0/2',
          deviceId: `d-${site}`,
          deviceName: site === 'ams1' ? 'ams-rt1' : 'ory-rt1',
          rackId: `r-${site}`,
          rackName: `R1-${site}`,
          ifaceType: null,
          termType: 'interface',
          pairedPort: null,
        },
        b: {
          kind: 'circuit',
          name: 'CID-AMS-ORY',
          deviceId: null,
          deviceName: null,
          rackId: null,
          rackName: null,
          ifaceType: null,
          termType: 'other',
          pairedPort: null,
        },
      },
    ],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    getCircuits: async () => [
      {
        id: '1',
        cid: 'CID-AMS-ORY',
        provider: 'Telia',
        type: 'Dark Fiber',
        status: 'active',
        description: null,
        commitRate: 100_000_000,
        siteA: 'ams1',
        siteZ: 'ory',
      },
    ],
    napalm: async () => ({}),
  }
}

describe('BFD telemetry & events server support', () => {
  test('test_netstatexClient_bfd_stripsPeerIpsAndNormalizesJunosSubinterfaces', async () => {
    const rawLocalIp = '10.255.99.1'
    const rawRemoteIp = '10.255.99.2'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/bfd/sessions')) {
        return Response.json([
          {
            device: 'ams-rt1',
            interface: 'et-0/0/2.0',
            local_discriminator: '1001',
            session_state: 'DOWN',
            local_diagnostic_code: 'CONTROL_DETECTION_TIME_EXPIRED',
            local_address: rawLocalIp,
            remote_address: rawRemoteIp,
            failure_transitions: 3,
            last_failure_time: '2026-11-30T11:55:00Z',
            subscribed_protocols: ['ISIS'],
            telemetry_state: 'LIVE',
          },
          {
            device: 'ams-rt1',
            interface: 'et-0/0/2.0',
            local_discriminator: '1002',
            session_state: 'REMOVED',
            telemetry_state: 'LIVE',
          },
        ])
      }
      return new Response('not found', { status: 404 })
    })

    const client = createNetstatexClient('http://nsx:8090')
    const bfdByDev = await client.bfd()
    const rawJson = JSON.stringify(bfdByDev)
    expect(rawJson).not.toContain(rawLocalIp)
    expect(rawJson).not.toContain(rawRemoteIp)
    expect(rawJson).not.toContain('local_address')
    expect(rawJson).not.toContain('remote_address')
    expect(rawJson).not.toContain('localAddress')
    expect(rawJson).not.toContain('remoteAddress')

    expect(bfdByDev['ams-rt1']?.['et-0/0/2.0']?.state).toBe('DOWN')

    // Circuit health join matches Junos .0 subinterface onto physical et-0/0/2!
    const healthMap = buildCircuitHealthMap(
      {
        'ams-rt1': {
          'et-0/0/2': {
            rxBps: 1e9,
            txBps: 2e9,
            capacityBps: 100e9,
            stale: false,
            description: null,
            operState: 'UP',
            adminState: 'UP',
            mtu: 9216,
          },
        },
      },
      {},
      [{ cid: 'CID-AMS-ORY', site: 'ams1', deviceName: 'ams-rt1', name: 'et-0/0/2' }],
      bfdByDev,
    )
    const sum = healthMap.get('CID-AMS-ORY')
    expect(sum?.severity).toBe('crit')
    expect(sum?.ends[0]?.bfd?.state).toBe('DOWN')
    expect(sum?.ends[0]?.bfd?.localDiag).toBe('CONTROL_DETECTION_TIME_EXPIRED')
  })

  test('test_telemetryCircuitsAndEventsRoutes_wireBfdAndNeverLeakPeerIps', async () => {
    const rawLocalIp = '172.31.254.1'
    const rawRemoteIp = '172.31.254.2'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/v1/devices')) {
        return Response.json([{ name: 'ams-rt1' }, { name: 'ory-rt1' }])
      }
      if (url.includes('/interfaces')) {
        return Response.json([
          {
            interface: 'et-0/0/2',
            telemetry_state: 'LIVE',
            capacity_bps: 100e9,
            rx_bps: 20e9,
            tx_bps: 15e9,
            oper_state: 'UP',
            mtu: 9216,
          },
        ])
      }
      if (url.includes('/optics')) return Response.json([])
      if (url.endsWith('/api/v1/bfd/sessions')) {
        return Response.json([
          {
            device: 'ams-rt1',
            interface: 'et-0/0/2.0',
            local_discriminator: '42',
            session_state: 'DOWN',
            local_diagnostic_code: 'PATH_DOWN',
            local_address: rawLocalIp,
            remote_address: rawRemoteIp,
            failure_transitions: 2,
            last_failure_time: new Date().toISOString(),
            subscribed_protocols: ['ISIS'],
            telemetry_state: 'LIVE',
          },
        ])
      }
      if (url.includes('/api/v1/events')) {
        return Response.json({
          events: [
            {
              seq: 10,
              timestamp: '2026-11-30T11:59:00Z',
              type: 'bfd',
              device: 'ams-rt1',
              interface: 'et-0/0/2.0',
              neighbor_id: '42',
              change: 'changed',
              field: 'session_state',
              from: 'UP',
              to: 'DOWN',
            },
          ],
          oldest: 1,
          newest: 10,
          gap: false,
        })
      }
      return new Response('not found', { status: 404 })
    })

    const netstatex: NetstatexClient = createNetstatexClient('http://nsx:8090')
    const app = buildApp({ netbox: makeFakeNetbox(), netstatex })
    await app.inject({ method: 'GET', url: '/api/sites' })
    await app.inject({ method: 'GET', url: '/api/sites/ams1' })
    await app.inject({ method: 'GET', url: '/api/sites/ory' })
    await app.inject({ method: 'GET', url: '/api/circuits' })

    const res = await app.inject({ method: 'GET', url: '/api/telemetry/circuits' })
    expect(res.statusCode).toBe(200)
    expect(res.body).not.toContain(rawLocalIp)
    expect(res.body).not.toContain(rawRemoteIp)
    expect(res.body).not.toContain('local_address')
    expect(res.body).not.toContain('remote_address')
    const body = res.json()
    expect(body.circuits['CID-AMS-ORY'].health.severity).toBe('crit')
    expect(body.circuits['CID-AMS-ORY'].health.ends[0].bfd.state).toBe('DOWN')

    const evRes = await app.inject({ method: 'GET', url: '/api/telemetry/events?device=ams-rt1&limit=20' })
    expect(evRes.statusCode).toBe(200)
    const evBody = evRes.json()
    expect(evBody.events).toHaveLength(1)
    expect(evBody.events[0]).toMatchObject({
      seq: 10,
      type: 'bfd',
      device: 'ams-rt1',
      interface: 'et-0/0/2.0',
      field: 'session_state',
      from: 'UP',
      to: 'DOWN',
    })

    // I-2: oversized device query param rejected with 400
    const badEv = await app.inject({ method: 'GET', url: `/api/telemetry/events?device=${'a'.repeat(130)}` })
    expect(badEv.statusCode).toBe(400)
    await app.close()
  })

  test('test_eventsTailAndLookupBfd_eosLaneSubinterfaceIsolationAndMerge', async () => {
    const requestedUrls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      requestedUrls.push(String(input))
      return Response.json({ events: [], oldest: 0, newest: 0, gap: false })
    })
    const client = createNetstatexClient('http://nsx:8090')
    await client.events({ limit: 40 })
    expect(requestedUrls[0]).toContain('tail=1')

    // I-6: EOS /1 match, subinterface isolation, and worst-state merge across subinterfaces
    const bfdByDev = {
      eos1: {
        'Ethernet53/1': {
          state: 'DOWN',
          localDiag: 'PATH_DOWN',
          failureTransitions: 1,
          lastFailureTime: null,
          protocols: ['ISIS'],
          stale: false,
        },
      },
      mx1: {
        'et-0/0/2.0': {
          state: 'UP',
          localDiag: 'NO_DIAGNOSTIC',
          failureTransitions: 0,
          lastFailureTime: null,
          protocols: ['ISIS'],
          stale: false,
        },
        'et-0/0/2.100': {
          state: 'DOWN',
          localDiag: 'CONTROL_DETECTION_TIME_EXPIRED',
          failureTransitions: 2,
          lastFailureTime: null,
          protocols: ['BGP'],
          stale: false,
        },
      },
    }
    const health = buildCircuitHealthMap(
      {},
      {},
      [
        { cid: 'CID-EOS', site: 'ams1', deviceName: 'eos1', name: 'Ethernet53' },
        { cid: 'CID-SUB-OTHER', site: 'ams1', deviceName: 'mx1', name: 'et-0/0/2.200' },
        { cid: 'CID-PHYS-MERGE', site: 'ams1', deviceName: 'mx1', name: 'et-0/0/2' },
      ],
      bfdByDev,
    )
    expect(health.get('CID-EOS')?.ends[0]?.bfd?.state).toBe('DOWN')
    expect(health.get('CID-SUB-OTHER')).toBeUndefined()
    expect(health.get('CID-PHYS-MERGE')?.ends[0]?.bfd?.state).toBe('DOWN')
    expect(health.get('CID-PHYS-MERGE')?.ends[0]?.bfd?.failureTransitions).toBe(2)
  })
})

const s = (over: Partial<BfdPortSummary>): BfdPortSummary => ({
  state: 'UP', localDiag: null, failureTransitions: null, lastFailureTime: null, protocols: ['isis'], stale: false, ...over,
})

describe('client.bfd re-created sessions', () => {
  const rec = (over: Record<string, unknown>) => ({
    device: 'rt1', interface: 'Gi0/0/0/6', local_discriminator: '1', session_state: 'UP',
    local_diagnostic_code: 'NO_DIAGNOSTIC', local_address: '192.0.2.1', remote_address: '192.0.2.2',
    failure_transitions: 0, last_failure_time: null, subscribed_protocols: [], telemetry_state: 'LIVE',
    last_update: '2026-12-16T02:02:02.829914941Z', ...over,
  })
  const oldDown = rec({
    session_state: 'DOWN', local_diagnostic_code: 'DETECTION_TIMEOUT', failure_transitions: 1,
    last_failure_time: '2026-12-16T02:01:50Z', last_update: '2026-12-16T02:01:50.427996179Z',
  })
  const port = async (list: unknown[]) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(list))
    return (await createNetstatexClient('http://nsx:8090').bfd())['rt1']?.['Gi0/0/0/6']
  }

  test('takes the state from the last-updated record of a peer, whatever the list order', async () => {
    const current = rec({ local_discriminator: '2' })
    for (const list of [[oldDown, current], [current, oldDown]]) {
      expect(await port(list)).toMatchObject({ state: 'UP', localDiag: 'NO_DIAGNOSTIC' })
    }
  })
  test('trusts the update time over the discriminator, which routers reuse', async () => {
    const reused = { ...oldDown, local_discriminator: '1', last_update: '2026-12-16T03:00:00Z' }
    expect((await port([reused, rec({ local_discriminator: '9' })]))?.state).toBe('DOWN')
  })
  test('keeps the failure history of the replaced sessions so a recent flap still shows', async () => {
    expect(await port([oldDown, rec({ local_discriminator: '2' })])).toMatchObject({
      failureTransitions: 1, lastFailureTime: '2026-12-16T02:01:50Z',
    })
  })
  test('still reports DOWN when another peer on the same port is down', async () => {
    expect((await port([{ ...oldDown, remote_address: '192.0.2.3' }, rec({})]))?.state).toBe('DOWN')
  })
  test('does not treat sessions without a peer address as one peer', async () => {
    const list = [{ ...oldDown, remote_address: null }, rec({ local_discriminator: '2', remote_address: null })]
    expect((await port(list))?.state).toBe('DOWN')
  })
})

describe('mergeBfdSummary', () => {
  test('keeps the worse state, sums flaps and unions protocols', () => {
    const m = mergeBfdSummary(s({ failureTransitions: 2 }), s({ state: 'DOWN', failureTransitions: 3, protocols: ['bgp'] }))
    expect(m.state).toBe('DOWN')
    expect(m.failureTransitions).toBe(5)
    expect(m.protocols).toEqual(['bgp', 'isis'])
  })
  test('keeps the later of two valid failure times', () => {
    const m = mergeBfdSummary(s({ lastFailureTime: '2026-12-02T10:00:00Z' }), s({ lastFailureTime: '2026-12-01T10:00:00Z' }))
    expect(m.lastFailureTime).toBe('2026-12-02T10:00:00Z')
  })
  test('prefers a valid newer failure time over a malformed older one', () => {
    const m = mergeBfdSummary(s({ lastFailureTime: 'garbage' }), s({ lastFailureTime: '2026-12-01T10:00:00Z' }))
    expect(m.lastFailureTime).toBe('2026-12-01T10:00:00Z')
  })
})
