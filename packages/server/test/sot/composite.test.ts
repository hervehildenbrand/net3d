import { describe, expect, test } from 'vitest'
import type { SiteCircuit } from '@net3d/shared'
import type { SiteCable } from '../../src/cables'
import type { SoTClient } from '../../src/sot/client'
import { createCompositeClient, splitSourceId } from '../../src/sot/composite'
import { NapalmUnreachableError } from '../../src/sot/errors'
import type { Site, SiteDevice, SiteRack } from '../../src/sot/types'

const site = (id: string, name: string): Site => ({
  id, name, latitude: null, longitude: null, region: null, status: 'active', physicalAddress: null,
  facility: null, role: null, rackCount: null, deviceCount: null, hasActiveDevices: true,
})
const fake = (over: Partial<SoTClient> = {}): SoTClient => ({
  getSites: async () => [],
  getCircuits: async () => [],
  getSiteRacks: async () => [],
  getSiteCables: async () => [],
  getSitePower: async () => ({ panels: [], feeds: [] }),
  napalm: async () => ({}),
  getStatus: async () => ({ backend: 'netbox', version: '4.2', napalmAvailable: false }),
  ...over,
})
const device = (id: string, name: string): SiteDevice => ({
  id, name, position: 1, face: 'front', roleName: 'leaf', roleColor: '', uHeight: 1, model: 'm', manufacturer: 'v',
  isFullDepth: true, status: 'active', serial: null, assetTag: null, description: null, platform: null,
  primaryIp: null, oobIp: null,
})
const rack = (id: string, devices: SiteDevice[]): SiteRack => ({ id, name: `r${id}`, uHeight: 42, location: null, devices })
const cable = (id: string): SiteCable => ({ id, type: null, status: 'connected', color: '', a: null, b: null })
const circuit = (id: string, cid: string): SiteCircuit => ({
  id, cid, provider: null, siteA: 'DC1', siteZ: 'LAB1', commitRate: null, status: 'active', description: null,
})

/** Two sources, one site each: `main` holds DC1, `lab` holds LAB1; every record id is '7'. */
function twoSources(over: { main?: Partial<SoTClient>; lab?: Partial<SoTClient> } = {}) {
  const calls: string[] = []
  const records = (key: string, siteName: string): Partial<SoTClient> => ({
    getSites: async () => [site('7', siteName)],
    getCircuits: async () => [circuit('7', `c-${key}`)],
    getSiteRacks: async (s) => { calls.push(`${key}.racks(${s})`); return [rack('7', [device('7', 'sw1')])] },
    getSiteUnrackedDevices: async (s) => { calls.push(`${key}.unracked(${s})`); return [device('7', 'core1')] },
    getSiteCables: async (s) => { calls.push(`${key}.cables(${s})`); return [cable('7')] },
    getSitePower: async (s) => {
      calls.push(`${key}.power(${s})`)
      return {
        panels: [{ id: '7', name: 'p', location: null }],
        feeds: [{
          id: '7', name: 'f', status: 'active', voltage: null, amperage: null, phase: null, supply: null, type: null,
          maxUtilization: null, panelName: 'p', rackName: null,
        }],
      }
    },
    napalm: async (id, method) => { calls.push(`${key}.napalm(${id},${method})`); return { from: key } },
  })
  const client = createCompositeClient([
    { key: 'main', backend: 'netbox', client: fake({ ...records('main', 'DC1'), ...over.main }) },
    { key: 'lab', backend: 'infrahub', client: fake({ ...records('lab', 'LAB1'), ...over.lab }) },
  ])
  return { client, calls }
}

describe('splitSourceId', () => {
  test('test_splitSourceId_prefixedId_returnsKeyAndRawId', () => {
    expect(splitSourceId('lab:42')).toEqual({ key: 'lab', id: '42' })
    expect(splitSourceId('lab:a:b')).toEqual({ key: 'lab', id: 'a:b' })
  })
  test('test_splitSourceId_bareId_hasNoKey', () => {
    expect(splitSourceId('42')).toEqual({ key: null, id: '42' })
    expect(splitSourceId(':42')).toEqual({ key: null, id: ':42' })
    expect(splitSourceId('lab:')).toEqual({ key: null, id: 'lab:' })
  })
})

describe('createCompositeClient', () => {
  test('test_composite_firstSource_keepsItsIdsUnchanged', async () => {
    const { client } = twoSources()
    await client.getSites()
    expect((await client.getSiteRacks('DC1')).map((r) => [r.id, r.devices.map((d) => d.id)])).toEqual([['7', ['7']]])
    expect((await client.getSiteUnrackedDevices!('DC1')).map((d) => d.id)).toEqual(['7'])
    expect((await client.getSiteCables('DC1')).map((c) => c.id)).toEqual(['7'])
    const power = await client.getSitePower('DC1')
    expect([power.panels[0]!.id, power.feeds[0]!.id]).toEqual(['7', '7'])
    expect((await client.getCircuits())[0]!.id).toBe('7')
  })

  test('test_composite_laterSource_prefixesEveryId', async () => {
    const { client } = twoSources()
    expect((await client.getSites())[1]!.id).toBe('lab:7')
    const racks = await client.getSiteRacks('LAB1')
    expect(racks.map((r) => [r.id, r.devices.map((d) => d.id)])).toEqual([['lab:7', ['lab:7']]])
    expect((await client.getSiteUnrackedDevices!('LAB1')).map((d) => d.id)).toEqual(['lab:7'])
    expect((await client.getSiteCables('LAB1')).map((c) => c.id)).toEqual(['lab:7'])
    const power = await client.getSitePower('LAB1')
    expect([power.panels[0]!.id, power.feeds[0]!.id]).toEqual(['lab:7', 'lab:7'])
    expect((await client.getCircuits()).map((c) => [c.id, c.cid])).toEqual([['7', 'c-main'], ['lab:7', 'c-lab']])
    // only the id changes: names and the rest of the record are passed through
    expect(racks[0]!.devices[0]).toEqual({ ...device('7', 'sw1'), id: 'lab:7' })
  })

  test('test_composite_getSites_concatenatesInSourceOrderAndTagsTheSource', async () => {
    const order: string[] = []
    let releaseMain!: () => void
    const mainGate = new Promise<void>((r) => (releaseMain = r))
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({ getSites: async () => { await mainGate; order.push('main'); return [site('1', 'DC1')] } }) },
      { key: 'lab', backend: 'infrahub', client: fake({ getSites: async () => { order.push('lab'); releaseMain(); return [site('1', 'LAB1')] } }) },
    ])
    expect((await c.getSites()).map((s) => [s.id, s.name, s.source])).toEqual([['1', 'DC1', 'main'], ['lab:1', 'LAB1', 'lab']])
    // asked in parallel: the first source only answers once the second has been asked
    expect(order).toEqual(['lab', 'main'])
  })

  test('test_composite_sitesList_keepsOnlyTheNamedSites', async () => {
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', sites: ['DC2', 'dc3'], client: fake({ getSites: async () => [site('1', 'DC1'), site('2', 'DC2'), site('3', 'DC3')] }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSites: async () => [site('1', 'DC1'), site('4', 'LAB1')] }) },
    ])
    expect((await c.getSites()).map((s) => [s.id, s.name, s.source])).toEqual([
      ['2', 'DC2', 'main'],
      ['lab:1', 'DC1', 'lab'],
      ['lab:4', 'LAB1', 'lab'],
    ])
  })

  test('test_composite_siteNameTakenByEarlierSource_isDroppedAndWarnedOnce', async () => {
    const warns: string[] = []
    const dup = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({ getSites: async () => [site('1', 'DC1')] }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSites: async () => [site('9', 'dc1'), site('2', 'LAB1')] }) },
    ], { onWarn: (m) => warns.push(m) })
    expect((await dup.getSites()).map((s) => s.name)).toEqual(['DC1', 'LAB1'])
    await dup.getSites()
    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain('lab')
    expect(warns[0]).toContain('dc1')
  })

  test('test_composite_sourceFails_usesItsLastGoodLists', async () => {
    let fail = false
    const flaky = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({ getSites: async () => [site('1', 'DC1')], getCircuits: async () => [circuit('1', 'c-main')] }) },
      {
        key: 'lab', backend: 'netbox', client: fake({
          getSites: async () => { if (fail) throw new Error('down'); return [site('2', 'LAB1')] },
          getCircuits: async () => { if (fail) throw new Error('down'); return [circuit('2', 'c-lab')] },
        }),
      },
    ])
    await flaky.getSites()
    await flaky.getCircuits()
    fail = true
    expect((await flaky.getSites()).map((s) => s.name)).toEqual(['DC1', 'LAB1'])
    expect((await flaky.getCircuits()).map((c) => c.id)).toEqual(['1', 'lab:2'])
    expect((await flaky.getStatus()).sources?.map((s) => [s.key, s.reachable])).toEqual([['main', true], ['lab', false]])
  })

  test('test_composite_sourceFailsWithNoGoodList_contributesNothing', async () => {
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({ getSites: async () => { throw new Error('down') }, getCircuits: async () => { throw new Error('down') } }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSites: async () => [site('2', 'LAB1')], getCircuits: async () => [circuit('2', 'c-lab')] }) },
    ])
    expect((await c.getSites()).map((s) => s.id)).toEqual(['lab:2'])
    expect((await c.getCircuits()).map((x) => x.id)).toEqual(['lab:2'])
  })

  test('test_composite_everySourceFails_rejectsWithTheFirstSourcesError', async () => {
    let fail = false
    const down = (msg: string) => async () => { if (fail) throw new Error(msg); return [] }
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({ getSites: down('main down'), getCircuits: down('main down') }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSites: down('lab down'), getCircuits: down('lab down') }) },
    ])
    await c.getSites()
    await c.getCircuits()
    fail = true
    // a last good list exists for both, yet a call in which every source failed must fail
    await expect(c.getSites()).rejects.toThrow('main down')
    await expect(c.getCircuits()).rejects.toThrow('main down')
  })

  test('test_composite_perSiteCall_goesToTheSourceOwningTheSite', async () => {
    const { client, calls } = twoSources()
    await client.getSites()
    await client.getSiteRacks('LAB1')
    await client.getSiteUnrackedDevices!('LAB1')
    await client.getSiteCables('LAB1')
    await client.getSitePower('LAB1')
    await client.getSiteRacks('DC1')
    expect(calls).toEqual(['lab.racks(LAB1)', 'lab.unracked(LAB1)', 'lab.cables(LAB1)', 'lab.power(LAB1)', 'main.racks(DC1)'])
  })

  test('test_composite_unknownSite_refreshesTheSiteListOnceThenUsesTheFirstSource', async () => {
    let listed = 0
    const racksAsked: string[] = []
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({
        getSites: async () => { listed++; await new Promise((r) => setTimeout(r, 10)); return [site('1', 'DC1')] },
        getSiteRacks: async (s) => { racksAsked.push(`main:${s}`); return [] },
      }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSiteRacks: async (s) => { racksAsked.push(`lab:${s}`); return [] } }) },
    ])
    await c.getSites()
    const before = listed
    await Promise.all([c.getSiteRacks('NOPE1'), c.getSiteCables('NOPE2')])
    expect(listed - before).toBe(1)
    expect(racksAsked).toEqual(['main:NOPE1'])
  })

  test('test_composite_siteNotListedYet_isFoundByTheRefresh', async () => {
    const { client, calls } = twoSources()
    // no getSites() beforehand: the first per-site call has to learn who owns LAB1
    await client.getSiteRacks('LAB1')
    expect(calls).toEqual(['lab.racks(LAB1)'])
  })

  test('test_composite_unrackedDevices_ownerWithoutTheMethod_returnsEmptyList', async () => {
    const { client } = twoSources({ lab: { getSiteUnrackedDevices: undefined } })
    await client.getSites()
    expect(await client.getSiteUnrackedDevices!('LAB1')).toEqual([])
  })

  test('test_composite_napalm_routesByPrefixAndRefusesUnknownSources', async () => {
    const { client, calls } = twoSources()
    expect(await client.napalm('lab:42', 'get_facts')).toEqual({ from: 'lab' })
    expect(await client.napalm('42', 'get_facts')).toEqual({ from: 'main' })
    await expect(client.napalm('nope:42', 'get_facts')).rejects.toBeInstanceOf(NapalmUnreachableError)
    await expect(client.napalm('nope:42', 'get_facts')).rejects.toThrow('unknown source')
    expect(calls).toEqual(['lab.napalm(42,get_facts)', 'main.napalm(42,get_facts)'])
  })

  test('test_composite_getStatus_reportsTheFirstSourceAndAnyLiveQuerySupport', async () => {
    const { client } = twoSources({
      main: { getStatus: async () => { throw new Error('down') } },
      lab: { getStatus: async () => ({ backend: 'infrahub', version: '1.3', napalmAvailable: true }) },
    })
    const status = await client.getStatus()
    // backend comes from the first source's configuration, even while its status call fails
    expect([status.backend, status.version, status.napalmAvailable]).toEqual(['netbox', null, true])
  })

  test('test_composite_getStatus_liveQuerySupportOfAnUnreachableSource_doesNotCount', async () => {
    let fail = false
    const { client } = twoSources({
      main: { getStatus: async () => ({ backend: 'netbox', version: '4.2', napalmAvailable: false }) },
      lab: {
        getSites: async () => { if (fail) throw new Error('down'); return [site('7', 'LAB1')] },
        getStatus: async () => ({ backend: 'infrahub', version: '1.3', napalmAvailable: true }),
      },
    })
    await client.getSites()
    expect((await client.getStatus()).napalmAvailable).toBe(true)
    fail = true
    await client.getSites()
    expect((await client.getStatus()).napalmAvailable).toBe(false)
  })

  test('test_composite_getStatus_listsEverySourceInOrder', async () => {
    const { client } = twoSources({
      main: { getStatus: async () => ({ backend: 'netbox', version: '4.2', napalmAvailable: true }) },
      lab: { getStatus: async () => { throw new Error('down') } },
    })
    expect((await client.getStatus()).sources).toEqual([
      { key: 'main', backend: 'netbox', version: '4.2', napalmAvailable: true, reachable: true },
      { key: 'lab', backend: 'infrahub', version: null, napalmAvailable: false, reachable: false },
    ])
  })

  test('test_composite_getStatus_everySourceFails_rejects', async () => {
    const down = { getStatus: async () => { throw new Error('status down') } }
    const { client } = twoSources({ main: down, lab: down })
    await expect(client.getStatus()).rejects.toThrow('status down')
  })

  test('test_composite_circuitBetweenSitesOfOtherSources_isLeftToThem', async () => {
    // both inventories record the same ring; `main` is taken for DC1 and DC2, `lab` gives the rest
    const ring = (key: string) => [
      { ...circuit('1', `${key}-dc`), siteA: 'DC1', siteZ: 'DC2' },
      { ...circuit('2', `${key}-x`), siteA: 'DC1', siteZ: 'LAB1' },
      { ...circuit('3', `${key}-far`), siteA: 'LAB1', siteZ: 'ELSEWHERE' },
      { ...circuit('4', `${key}-unknown`), siteA: 'POP-A', siteZ: 'POP-B' },
    ]
    const all = [site('1', 'DC1'), site('2', 'DC2'), site('3', 'LAB1')]
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', sites: ['DC1', 'DC2'], client: fake({ getSites: async () => all, getCircuits: async () => ring('main') }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSites: async () => all, getCircuits: async () => ring('lab') }) },
    ])
    // no getSites() beforehand: the circuit call has to learn who provides which site
    expect((await c.getCircuits()).map((x) => x.cid)).toEqual([
      'main-dc', 'main-x', 'main-far', 'main-unknown',
      // DC1-DC2 are both main's sites: lab's copy is left out; a circuit with an end nobody lists is kept
      'lab-x', 'lab-far', 'lab-unknown',
    ])
  })

  test('test_composite_seededFromTheWarmCache_sourceDownAfterARestart_keepsItsSitesAndItsRouting', async () => {
    const asked: string[] = []
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({
        getSites: async () => [site('1', 'DC1')],
        getSiteRacks: async (s) => { asked.push(`main:${s}`); return [] },
      }) },
      { key: 'lab', backend: 'netbox', client: fake({
        getSites: async () => { throw new Error('down') },
        getSiteRacks: async (s) => { asked.push(`lab:${s}`); throw new Error('lab down') },
      }) },
    ], { seedSites: [{ ...site('1', 'DC1'), source: 'main' }, { ...site('lab:2', 'LAB1'), source: 'lab' }, site('9', 'OLD')] })
    // before any list call: LAB1 goes to `lab`, which fails; never to `main`, which would answer "an empty site"
    await expect(c.getSiteRacks('LAB1')).rejects.toThrow('lab down')
    expect(asked).toEqual(['lab:LAB1'])
    // and the list keeps what `lab` last listed; a cached site without a source is not taken over
    expect((await c.getSites()).map((s) => [s.id, s.name, s.source])).toEqual([['1', 'DC1', 'main'], ['lab:2', 'LAB1', 'lab']])
  })

  test('test_composite_unknownSiteWhileASourceHasNeverListed_isRefusedNotSentToTheFirstSource', async () => {
    const asked: string[] = []
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({
        getSites: async () => [site('1', 'DC1')],
        getSiteRacks: async (s) => { asked.push(`main:${s}`); return [] },
      }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSites: async () => { throw new Error('down') } }) },
    ])
    await expect(c.getSiteRacks('LAB1')).rejects.toThrow('LAB1')
    expect(asked).toEqual([])
    await c.getSiteRacks('DC1')
    expect(asked).toEqual(['main:DC1'])
  })

  test('test_composite_sourceStopsAndResumes_isLoggedOncePerChange', async () => {
    const warns: string[] = []
    let fail = false
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({ getSites: async () => [site('1', 'DC1')] }) },
      { key: 'lab', backend: 'netbox', client: fake({ getSites: async () => { if (fail) throw new Error('secret-detail'); return [site('2', 'LAB1')] } }) },
    ], { onWarn: (m) => warns.push(m) })
    await c.getSites()
    expect(warns).toEqual([])
    fail = true
    await c.getSites()
    await c.getSites()
    expect(warns).toEqual(['source "lab" does not answer, showing its last known sites'])
    fail = false
    await c.getSites()
    await c.getSites()
    expect(warns).toEqual(['source "lab" does not answer, showing its last known sites', 'source "lab" answers again'])
  })

  test('test_composite_sameCircuitInTwoSources_keepsTheEarlierSourcesCopy', async () => {
    const between = (id: string, cid: string, siteA: string, siteZ: string) => ({ ...circuit(id, cid), siteA, siteZ })
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({
        getSites: async () => [site('1', 'DC1')],
        // the same id twice inside ONE inventory is that inventory's business: both stay
        getCircuits: async () => [between('1', 'C1', 'DC1', 'LAB1'), between('2', 'C1', 'DC1', 'LAB1')],
      }) },
      { key: 'lab', backend: 'netbox', client: fake({
        getSites: async () => [site('1', 'LAB1'), site('2', 'LAB2')],
        getCircuits: async () => [
          between('1', 'C1', 'LAB1', 'DC1'), // same id, same two sites (written the other way round): main's copy is shown
          between('2', 'C1', 'LAB1', 'LAB2'), // same id between other sites: another circuit
          between('3', 'C3', 'DC1', 'LAB1'),
        ],
      }) },
    ])
    expect((await c.getCircuits()).map((x) => x.id)).toEqual(['1', '2', 'lab:2', 'lab:3'])
  })

  test('test_composite_circuitsWithoutAnId_areNeverTakenForTheSameCircuit', async () => {
    // an inventory can hold a circuit with no id recorded: two such circuits are not "the same one"
    const unnamed = (id: string) => ({ ...circuit(id, ''), siteA: 'DC1', siteZ: 'LAB1' })
    const c = createCompositeClient([
      { key: 'main', backend: 'netbox', client: fake({ getSites: async () => [site('1', 'DC1')], getCircuits: async () => [unnamed('1')] }) },
      { key: 'lab', backend: 'infrahub', client: fake({ getSites: async () => [site('1', 'LAB1')], getCircuits: async () => [unnamed('2')] }) },
    ])
    expect((await c.getCircuits()).map((x) => x.id)).toEqual(['1', 'lab:2'])
  })

  test('test_composite_noSource_isRefused', () => {
    expect(() => createCompositeClient([])).toThrow('at least one source')
  })
})
