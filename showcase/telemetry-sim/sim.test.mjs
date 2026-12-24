import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { buildInventory, EDGE_PORTS, hardwareAt, occasionalErrorsAt } from './model.mjs'
import { collectorStatsAt, start } from './sim.mjs'

const port = (deviceName, name) => ({
  kind: 'device', name, deviceName, rackName: 'R1', ifaceType: '100gbase-x-qsfp28', termType: 'interface', pairedPort: null,
})
const circuit = (cid) => ({
  kind: 'circuit', name: cid, deviceName: null, rackName: null, ifaceType: null, termType: 'other', pairedPort: null,
})
const detail = (devices, cables) => ({
  racks: [{ id: 'r1', name: 'R1', uHeight: 42, location: null, devices: devices.map(([name, roleName]) => ({ name, roleName })) }],
  cables,
  power: { panels: [], feeds: [] },
})
const MODEL = { model: 'PTX10002-36QDD', manufacturer: 'Juniper' } // as net3d's site detail names it
const CID = 'ACME-AAA1-BBB1-001'
const SITES = [{ name: 'AAA1', longitude: 2.3 }, { name: 'BBB 1', longitude: -77 }] // the space exercises URL encoding
const DETAILS = {
  AAA1: detail([['AAA1-core-01', 'Core'], ['AAA1-spine-01', 'Spine'], ['AAA1-srv-01', 'Database']], [
    { id: '1', a: port('AAA1-spine-01', 'Core1'), b: port('AAA1-core-01', 'spine1-1') },
    { id: '2', a: port('AAA1-core-01', 'et-0/0/0'), b: circuit(CID) },
  ]),
  'BBB 1': detail([['BBB1-core-01', 'Core']], [{ id: '3', a: circuit(CID), b: port('BBB1-core-01', 'et-0/0/0') }]),
}

const EDGE_PORT_NAMES = Object.values(EDGE_PORTS).flat() // AAA1-core-01 is the first edge router

DETAILS.AAA1.racks[0].devices.forEach((d) => Object.assign(d, MODEL))

/** A net3d double serving /api/sites + /api/sites/:name; 503 while unhealthy, and once for each site name in failOnce. */
async function fakeNet3d(healthy, sites = SITES, details = DETAILS) {
  const state = { healthy, siteListCalls: 0, failOnce: new Set() }
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url)
    if (path === '/api/sites') state.siteListCalls++
    const site = path.replace('/api/sites/', '')
    const ok = state.healthy && !state.failOnce.delete(site)
    const body = !ok ? null : path === '/api/sites' ? sites : details[site]
    res.writeHead(body ? 200 : 503, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body ?? { error: 'netbox_unavailable' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { state, server, url: `http://127.0.0.1:${server.address().port}` }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
const simUrl = (sim, path) => `http://127.0.0.1:${sim.server.address().port}/api/v1${path}`
const deviceNames = async (sim) => (await (await fetch(simUrl(sim, '/devices'))).json()).map((d) => d.name).sort()

let fake, sim
before(async () => {
  fake = await fakeNet3d(true)
  sim = await start({ net3dUrls: [fake.url], port: 0 })
})
after(async () => {
  await sim.close()
  fake.server.close()
})

test('test_start_net3dUnavailable_bindsOnlyAfterDiscovery', async () => {
  const down = await fakeNet3d(false)
  let bound = false
  const pending = start({ net3dUrls: [down.url], port: 0, retryMs: 5 }).then((s) => {
    bound = true
    return s
  })
  while (down.state.siteListCalls < 3) await tick()
  assert.equal(bound, false)
  down.state.healthy = true
  const late = await pending
  assert.ok(late.server.listening)
  await late.close()
  down.server.close()
})

test('test_start_refreshFails_keepsLastGoodInventory', async () => {
  const flaky = await fakeNet3d(true)
  const s = await start({ net3dUrls: [flaky.url], port: 0, refreshMs: 10, retryMs: 5 })
  flaky.state.healthy = false
  const calls = flaky.state.siteListCalls
  while (flaky.state.siteListCalls < calls + 2) await tick()
  assert.equal((await deviceNames(s)).length, 3)
  await s.close()
  flaky.server.close()
})

test('test_start_oneSiteDetailFails_retriesUntilAllDevicesServed', async () => {
  const partial = await fakeNet3d(true)
  partial.state.failOnce.add('BBB 1')
  const s = await start({ net3dUrls: [partial.url], port: 0, retryMs: 5 }) // refreshMs stays at 10 min
  for (let i = 0; i < 200 && (await deviceNames(s)).length < 3; i++) await tick()
  assert.deepEqual(await deviceNames(s), ['AAA1-core-01', 'AAA1-spine-01', 'BBB1-core-01'])
  await s.close()
  partial.server.close()
})

test('test_start_getDevices_listsMonitoredDevices', async () => {
  const res = await fetch(simUrl(sim, '/devices'))
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).map((d) => d.name).sort(), ['AAA1-core-01', 'AAA1-spine-01', 'BBB1-core-01'])
})

test('test_start_getDevices_reportsTheCatalogueModel', async () => {
  const rows = await (await fetch(simUrl(sim, '/devices'))).json()
  const facts = rows.find((d) => d.name === 'AAA1-core-01').facts
  assert.equal(facts.model, MODEL.model)
  assert.equal(facts.vendor, MODEL.manufacturer)
})

test('test_start_getInterfaces_returnsContractRows', async () => {
  const rows = await (await fetch(simUrl(sim, `/devices/${encodeURIComponent('AAA1-core-01')}/interfaces`))).json()
  assert.deepEqual(rows.map((r) => r.interface).sort(), ['et-0/0/0', 'spine1-1', ...EDGE_PORT_NAMES].sort())
  for (const r of rows) {
    for (const k of ['capacity_bps', 'interface', 'rx_bps', 'telemetry_state', 'tx_bps']) {
      assert.ok(k in r, `missing base contract key ${k}`)
    }
    assert.equal(r.capacity_bps, r.interface.startsWith('xe-') ? 1e10 : 1e11)
    assert.ok(['LIVE', 'STALE'].includes(r.telemetry_state))
    if (r.telemetry_state === 'LIVE') {
      assert.equal(typeof r.rx_fcs_errors, 'number')
      assert.equal(typeof r.rx_pause_packets, 'number')
      assert.equal(typeof r.rx_unicast_pps, 'number')
    }
  }
})

test('test_start_unknownDevice_returns404', async () => {
  const res = await fetch(simUrl(sim, '/devices/nope/interfaces'))
  assert.equal(res.status, 404)
  assert.deepEqual(await res.json(), { error: { code: 'NOT_FOUND' } })
})

// ─────────────────────────────────────────────────────────────────────────────
// Topology routes
// ─────────────────────────────────────────────────────────────────────────────

test('test_start_failedSiteRound_keepsPreviousLinks', async () => {
  // After a failed refresh, /links still serves the last good set
  const flaky = await fakeNet3d(true)
  const s = await start({ net3dUrls: [flaky.url], port: 0, refreshMs: 10, retryMs: 5 })
  // Fetch links while healthy
  const before = await fetch(simUrl(s, '/links'))
  assert.equal(before.status, 200)
  const linksBefore = await before.json()
  assert.ok(Array.isArray(linksBefore) && linksBefore.length > 0, 'should have links initially')
  // Make net3d unavailable and wait for a failed refresh
  flaky.state.healthy = false
  const calls = flaky.state.siteListCalls
  while (flaky.state.siteListCalls < calls + 2) await tick()
  // Links should still be served
  const after = await fetch(simUrl(s, '/links'))
  assert.equal(after.status, 200)
  const linksAfter = await after.json()
  assert.deepEqual(linksAfter.length, linksBefore.length, 'links count unchanged after failed refresh')
  await s.close()
  flaky.server.close()
})

test('test_start_failedSiteRound_edgePortsStayOnTheirRouter', async () => {
  const flaky = await fakeNet3d(true)
  const s = await start({ net3dUrls: [flaky.url], port: 0, refreshMs: 10, retryMs: 5 })
  const ixp = async () =>
    (await (await fetch(simUrl(s, '/devices/BBB1-core-01/interfaces'))).json()).find((r) => r.interface === EDGE_PORTS.ixp).description
  assert.equal(await ixp(), 'IXP: DE-CIX-FRA')
  const calls = flaky.state.siteListCalls
  while (flaky.state.siteListCalls < calls + 3) {
    flaky.state.failOnce.add('AAA1') // alone, BBB 1 would look like the first edge site
    await tick()
  }
  assert.equal(await ixp(), 'IXP: DE-CIX-FRA')
  await s.close()
  flaky.server.close()
})

test('test_start_getLinks_servesProtocolEndpoints', async () => {
  // The simulator serves /links, /isis/adjacencies, /isis/topology
  const [links, isis, topo] = await Promise.all([
    fetch(simUrl(sim, '/links')).then((r) => r.json()),
    fetch(simUrl(sim, '/isis/adjacencies')).then((r) => r.json()),
    fetch(simUrl(sim, '/isis/topology')).then((r) => r.json()),
  ])
  assert.ok(Array.isArray(links), '/links should return an array')
  assert.ok(Array.isArray(isis) && isis.length > 0, '/isis/adjacencies should return a non-empty array')
  for (const adj of isis) {
    assert.ok(Math.abs(Date.now() - Date.parse(adj.last_update)) < 60_000, '/isis/adjacencies should emit dynamic last_update')
    if (adj.state === 'UP') {
      assert.equal(typeof adj.up_since, 'string')
      assert.notEqual(adj.up_since, '2026-01-01T00:00:00.000Z')
    } else {
      assert.equal(adj.state, 'DOWN')
      assert.equal(adj.up_since, null)
    }
  }
  assert.ok(topo.sources && topo.nodes && topo.links, '/isis/topology should have sources, nodes, links')
  // Check that the fixture data produces something meaningful
  const coreLinks = links.filter((l) => l.a.device?.includes('core') || l.b?.device?.includes('core'))
  assert.ok(coreLinks.length > 0, 'should have core device links')
})

test('test_start_ospfDisabled_returns404', async () => {
  // With SIM_OSPF=0, /ospf/adjacencies returns 404
  const down = await fakeNet3d(true)
  const s = await start({ net3dUrls: [down.url], port: 0, ospfEnabled: false })
  const res = await fetch(simUrl(s, '/ospf/adjacencies'))
  assert.equal(res.status, 404)
  assert.deepEqual(await res.json(), { error: { code: 'NOT_FOUND' } })
  await s.close()
  down.server.close()
})

test('test_start_sitesWithSameLongitude_bothSurviveMerge', async () => {
  // C-T12-4: site merge must be keyed by name, not longitude - two sites at same lon both survive
  // The bug: protocolsFor receives lastGoodSites which merges by lon, so one site overwrites the other
  const sameLonSites = [{ name: 'SITE-A', longitude: 0 }, { name: 'SITE-B', longitude: 0 }]
  const sameLonDetails = {
    'SITE-A': detail([['site-a-core-01', 'Core'], ['site-a-spine-01', 'Spine']], [
      { id: '1', a: port('site-a-core-01', 'et-0/0/0'), b: port('site-a-spine-01', 'Ethernet1') },
    ]),
    'SITE-B': detail([['site-b-core-01', 'Core'], ['site-b-spine-01', 'Spine']], [
      { id: '2', a: port('site-b-core-01', 'et-0/0/0'), b: port('site-b-spine-01', 'Ethernet1') },
    ]),
  }
  const sameLonNet3d = createServer((req, res) => {
    const path = decodeURIComponent(req.url)
    const site = path.replace('/api/sites/', '')
    const body = path === '/api/sites' ? sameLonSites : sameLonDetails[site]
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body ?? { error: 'not found' }))
  })
  await new Promise((resolve) => sameLonNet3d.listen(0, '127.0.0.1', resolve))
  const sameLonUrl = `http://127.0.0.1:${sameLonNet3d.address().port}`
  const s = await start({ net3dUrls: [sameLonUrl], port: 0 })
  // Check that /links has data from BOTH sites (if merged by lon, only one site's data survives)
  const links = await (await fetch(simUrl(s, '/links'))).json()
  const devicesInLinks = new Set(links.flatMap((l) => [l.a.device, l.b.device]).filter(Boolean))
  assert.ok(devicesInLinks.has('site-a-core-01'), 'links should include site-a devices')
  assert.ok(devicesInLinks.has('site-b-core-01'), 'links should include site-b devices')
  const bgpN = await (await fetch(simUrl(s, '/bgp/neighbors'))).json()
  const bgpPg = await (await fetch(simUrl(s, '/bgp/peer-groups'))).json()
  assert.ok(Array.isArray(bgpN) && bgpN.length > 0, 'should serve /api/v1/bgp/neighbors')
  assert.ok(Array.isArray(bgpPg) && bgpPg.length > 0, 'should serve /api/v1/bgp/peer-groups')
  await s.close()
  sameLonNet3d.close()
})

test('test_sim_servesHealthAlarmsResourcesAndNtpEndpoints', async () => {
  const [alarmsRes, resourcesRes, ntpRes] = await Promise.all([
    fetch(simUrl(sim, '/alarms')),
    fetch(simUrl(sim, '/resources')),
    fetch(simUrl(sim, '/ntp')),
  ])
  assert.equal(alarmsRes.status, 200)
  assert.equal(resourcesRes.status, 200)
  assert.equal(ntpRes.status, 200)

  const [alarms, resources, ntp] = await Promise.all([alarmsRes.json(), resourcesRes.json(), ntpRes.json()])
  assert.ok(Array.isArray(alarms) && alarms.length > 0, '/api/v1/alarms returns non-empty array')
  assert.ok(Array.isArray(resources) && resources.length === 3, '/api/v1/resources returns one entry per device')
  assert.ok(Array.isArray(ntp) && ntp.length === 3, '/api/v1/ntp returns one entry per device')

  // Per-device variants
  const dev = encodeURIComponent('AAA1-core-01')
  const [devAlarmsRes, devResourcesRes, devNtpRes] = await Promise.all([
    fetch(simUrl(sim, `/devices/${dev}/alarms`)),
    fetch(simUrl(sim, `/devices/${dev}/resources`)),
    fetch(simUrl(sim, `/devices/${dev}/ntp`)),
  ])
  assert.equal(devAlarmsRes.status, 200)
  assert.equal(devResourcesRes.status, 200)
  assert.equal(devNtpRes.status, 200)
  assert.ok(Array.isArray(await devAlarmsRes.json()))
  assert.equal((await devResourcesRes.json()).device, 'AAA1-core-01')
  assert.equal((await devNtpRes.json()).device, 'AAA1-core-01')

  // Unknown device returns 404
  const [missingAlarms, missingRes, missingNtp] = await Promise.all([
    fetch(simUrl(sim, '/devices/nope/alarms')),
    fetch(simUrl(sim, '/devices/nope/resources')),
    fetch(simUrl(sim, '/devices/nope/ntp')),
  ])
  assert.equal(missingAlarms.status, 404)
  assert.equal(missingRes.status, 404)
  assert.equal(missingNtp.status, 404)
})

test('test_sim_servesOpticsAndEventsEndpoints', async () => {
  const [allOpticsRes, devOpticsRes, missingOpticsRes, eventsRes] = await Promise.all([
    fetch(simUrl(sim, '/optics')),
    fetch(simUrl(sim, `/devices/${encodeURIComponent('AAA1-core-01')}/optics`)),
    fetch(simUrl(sim, '/devices/nope/optics')),
    fetch(simUrl(sim, '/events')),
  ])
  assert.equal(allOpticsRes.status, 200)
  assert.equal(devOpticsRes.status, 200)
  assert.equal(missingOpticsRes.status, 404)
  assert.equal(eventsRes.status, 200)

  const allOptics = await allOpticsRes.json()
  const devOptics = await devOpticsRes.json()
  const eventsPage = await eventsRes.json()
  assert.ok(Array.isArray(allOptics) && allOptics.length > 0)
  assert.ok(Array.isArray(devOptics) && devOptics.length === 2 + EDGE_PORT_NAMES.length)
  assert.equal(typeof devOptics[0].temperature_c, 'number')
  assert.equal(typeof devOptics[0].fec_mode, 'string')
  assert.ok(Array.isArray(eventsPage.events) && eventsPage.events.some((e) => e.type === 'alarm'))
  assert.ok(eventsPage.events.some((e) => e.type === 'ntp'))
})

test('test_sim_monitoredRoles_filtersInventoryDevicesAlarmsResourcesAndNtp', async () => {
  const f = await fakeNet3d(true)
  const s = await start({ net3dUrls: [f.url], port: 0, monitoredRoles: new Set(['Core']) })
  try {
    const [devicesRes, alarmsRes, resourcesRes, ntpRes] = await Promise.all([
      fetch(simUrl(s, '/devices')),
      fetch(simUrl(s, '/alarms')),
      fetch(simUrl(s, '/resources')),
      fetch(simUrl(s, '/ntp')),
    ])
    assert.equal(devicesRes.status, 200)
    assert.equal(alarmsRes.status, 200)
    assert.equal(resourcesRes.status, 200)
    assert.equal(ntpRes.status, 200)

    const [devices, alarms, resources, ntp] = await Promise.all([
      devicesRes.json(),
      alarmsRes.json(),
      resourcesRes.json(),
      ntpRes.json(),
    ])
    const expectedCore = ['AAA1-core-01', 'BBB1-core-01']
    assert.deepEqual(devices.map((d) => d.name).sort(), expectedCore)
    assert.ok(alarms.length > 0)
    assert.ok(alarms.every((a) => expectedCore.includes(a.device)), `unexpected non-Core alarm device: ${JSON.stringify(alarms)}`)
    assert.deepEqual(resources.map((r) => r.device).sort(), expectedCore)
    assert.deepEqual(ntp.map((n) => n.device).sort(), expectedCore)
  } finally {
    await s.close()
    f.server.close()
  }
})

test('test_sim_servesHealthMetricsLldpAndPromMetrics', async () => {
  const base = `http://127.0.0.1:${sim.server.address().port}`
  const [healthRes, catalogRes, lldpRes, promRes] = await Promise.all([
    fetch(`${base}/api/v1/health`),
    fetch(`${base}/api/v1/metrics`),
    fetch(`${base}/api/v1/lldp`),
    fetch(`${base}/metrics`),
  ])

  assert.equal(healthRes.status, 200)
  assert.equal(catalogRes.status, 200)
  assert.equal(lldpRes.status, 200)
  assert.equal(promRes.status, 200)

  const [health, catalog, lldp, promText] = await Promise.all([
    healthRes.json(),
    catalogRes.json(),
    lldpRes.json(),
    promRes.text(),
  ])

  assert.equal(health.status, 'ok')
  assert.equal(health.devices_total, 3)
  assert.equal(health.devices_live, 3)
  assert.ok(Array.isArray(catalog) && catalog.length > 0 && typeof catalog[0].name === 'string')
  assert.ok(Array.isArray(lldp) && lldp.length > 0 && typeof lldp[0].device === 'string')
  assert.ok(promText.includes('process_resident_memory_bytes'))
  assert.ok(promText.includes('netstatex_telemetry_updates_total'))
  assert.ok(promText.includes('network_interface_oper_state{device="AAA1-core-01"'))
  assert.ok(promText.includes('network_optics_present{device="AAA1-core-01"'))
  assert.ok(promText.includes('network_qos_queue_dropped_packets_total{device="AAA1-core-01"'))
  assert.ok(promText.includes('network_pipeline_drops_total{device="AAA1-core-01"'))
  assert.ok(promText.includes('network_forwarding_vrf_count{device="AAA1-core-01"'))
  assert.ok(catalog.some((m) => m.name === 'qos.queue'))
  assert.ok(catalog.some((m) => m.name === 'pipeline.drops'))
  assert.ok(catalog.some((m) => m.name === 'forwarding.vrf'))
  assert.ok(catalog.some((m) => m.name === 'forwarding.summary'))
})

test('test_sim_servesDataPlaneQoSPipelineAndForwardingEndpoints', async () => {
  const [qosAllRes, qosDevRes, qosIfRes, qosMissingIfRes, pipeAllRes, pipeDevRes, fwdAllRes, fwdDevRes, missingRes] = await Promise.all([
    fetch(simUrl(sim, '/qos')),
    fetch(simUrl(sim, `/devices/${encodeURIComponent('AAA1-core-01')}/qos`)),
    fetch(simUrl(sim, `/devices/${encodeURIComponent('AAA1-core-01')}/interfaces/${encodeURIComponent('et-0/0/0')}/qos`)),
    fetch(simUrl(sim, `/devices/${encodeURIComponent('AAA1-core-01')}/interfaces/${encodeURIComponent('et-9/9/9')}/qos`)),
    fetch(simUrl(sim, '/pipeline')),
    fetch(simUrl(sim, `/devices/${encodeURIComponent('AAA1-core-01')}/pipeline`)),
    fetch(simUrl(sim, '/forwarding')),
    fetch(simUrl(sim, `/devices/${encodeURIComponent('AAA1-core-01')}/forwarding`)),
    fetch(simUrl(sim, '/devices/nope/forwarding')),
  ])
  assert.equal(qosAllRes.status, 200)
  assert.equal(qosDevRes.status, 200)
  assert.equal(qosIfRes.status, 200)
  assert.equal(qosMissingIfRes.status, 404)
  assert.equal(pipeAllRes.status, 200)
  assert.equal(pipeDevRes.status, 200)
  assert.equal(fwdAllRes.status, 200)
  assert.equal(fwdDevRes.status, 200)
  assert.equal(missingRes.status, 404)

  const [qosAll, qosDev, qosIf, pipeAll, pipeDev, fwdAll, fwdDev] = await Promise.all([
    qosAllRes.json(),
    qosDevRes.json(),
    qosIfRes.json(),
    pipeAllRes.json(),
    pipeDevRes.json(),
    fwdAllRes.json(),
    fwdDevRes.json(),
  ])
  assert.equal(qosAll.length, 3)
  assert.ok(qosAll.every((q) => typeof q.queues_total === 'number' && q.queues_total === q.queues.length))
  assert.equal(qosDev.device, 'AAA1-core-01')
  assert.equal(qosIf.interface, 'et-0/0/0')
  assert.ok(qosIf.queues.length > 0)

  const qosDropsRes = await fetch(simUrl(sim, '/qos?drops_only=true'))
  assert.equal(qosDropsRes.status, 200)
  const qosDrops = await qosDropsRes.json()
  assert.equal(qosDrops.length, 3)
  assert.ok(qosDrops.every((q, i) => q.queues_total === qosAll[i].queues_total && q.queues.length <= qosAll[i].queues.length))
  assert.ok(qosDrops.some((q) => q.queues.length < q.queues_total), 'drops_only=true omits zero-drop queues')

  assert.equal(pipeAll.length, 3)
  assert.equal(pipeDev.device, 'AAA1-core-01')
  assert.equal(fwdAll.length, 3)
  assert.equal(fwdDev.device, 'AAA1-core-01')
  assert.ok(fwdDev.vrf_count >= 1)
})

test('test_sim_servesFabricEvpnVxlanOspfBgpDevicesEventsCatalogAndPromMetrics', async () => {
  const fabricSites = [{ name: 'FAB1', longitude: 4.9 }]
  const fabricDetails = {
    FAB1: detail([
      ['fab1-core-01', 'Core'],
      ['fab1-spine-01', 'Spine'],
      ['fab1-leaf-01', 'Leaf'],
      ['fab1-leaf-02', 'Leaf'],
      ['fab1-oob-01', 'OOB'],
    ], [
      { id: '1', a: port('fab1-core-01', 'et-0/0/0'), b: port('fab1-spine-01', 'Core1') },
      { id: '2', a: port('fab1-spine-01', 'Leaf1'), b: port('fab1-leaf-01', 'Ethernet49') },
      { id: '3', a: port('fab1-spine-01', 'Leaf2'), b: port('fab1-leaf-02', 'Ethernet49') },
      { id: '4', a: port('fab1-leaf-01', 'mgmt0', '1000base-t'), b: port('fab1-oob-01', 'Leaf-1', '1000base-t') },
    ]),
  }
  const fServer = createServer((req, res) => {
    const path = decodeURIComponent(req.url)
    const site = path.replace('/api/sites/', '')
    const body = path === '/api/sites' ? fabricSites : fabricDetails[site]
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body ?? { error: 'not found' }))
  })
  await new Promise((resolve) => fServer.listen(0, '127.0.0.1', resolve))
  const s = await start({ net3dUrls: [`http://127.0.0.1:${fServer.address().port}`], port: 0 })
  try {
    const base = `http://127.0.0.1:${s.server.address().port}`
    const [
      evpnRes,
      evpnAliasRes,
      evpnLeafRes,
      evpnCoreRes,
      evpnMissingRes,
      vxlanRes,
      vxlanAliasRes,
      vxlanLeafRes,
      vxlanCoreRes,
      vxlanMissingRes,
      devicesRes,
      catalogRes,
      promRes,
      eventsRes,
      ospfRes,
      bgpRes,
    ] = await Promise.all([
      fetch(`${base}/api/v1/evpn`),
      fetch(`${base}/evpn`),
      fetch(`${base}/api/v1/devices/${encodeURIComponent('fab1-leaf-01')}/evpn`),
      fetch(`${base}/api/v1/devices/${encodeURIComponent('fab1-core-01')}/evpn`),
      fetch(`${base}/api/v1/devices/nope/evpn`),
      fetch(`${base}/api/v1/vxlan`),
      fetch(`${base}/vxlan`),
      fetch(`${base}/api/v1/devices/${encodeURIComponent('fab1-leaf-01')}/vxlan`),
      fetch(`${base}/api/v1/devices/${encodeURIComponent('fab1-core-01')}/vxlan`),
      fetch(`${base}/api/v1/devices/nope/vxlan`),
      fetch(`${base}/api/v1/devices`),
      fetch(`${base}/api/v1/metrics`),
      fetch(`${base}/metrics`),
      fetch(`${base}/api/v1/events`),
      fetch(`${base}/api/v1/ospf/adjacencies`),
      fetch(`${base}/api/v1/bgp/neighbors`),
    ])

    assert.equal(evpnRes.status, 200)
    assert.equal(evpnAliasRes.status, 200)
    assert.equal(evpnLeafRes.status, 200)
    assert.equal(evpnCoreRes.status, 404)
    assert.equal(evpnMissingRes.status, 404)
    assert.equal(vxlanRes.status, 200)
    assert.equal(vxlanAliasRes.status, 200)
    assert.equal(vxlanLeafRes.status, 200)
    assert.equal(vxlanCoreRes.status, 404)
    assert.equal(vxlanMissingRes.status, 404)

    const [evpnList, evpnLeaf, vxlanList, vxlanLeaf, devices, catalog, promText, eventsPage, ospf, bgp] = await Promise.all([
      evpnRes.json(),
      evpnLeafRes.json(),
      vxlanRes.json(),
      vxlanLeafRes.json(),
      devicesRes.json(),
      catalogRes.json(),
      promRes.text(),
      eventsRes.json(),
      ospfRes.json(),
      bgpRes.json(),
    ])

    assert.deepEqual(evpnList.map((e) => e.device).sort(), ['fab1-leaf-01', 'fab1-leaf-02', 'fab1-spine-01'])
    assert.equal(evpnLeaf.device, 'fab1-leaf-01')
    assert.deepEqual(vxlanList.map((v) => v.device).sort(), ['fab1-leaf-01', 'fab1-leaf-02', 'fab1-spine-01'])
    assert.equal(vxlanLeaf.device, 'fab1-leaf-01')

    const coreDev = devices.find((d) => d.name === 'fab1-core-01')
    const leafDev = devices.find((d) => d.name === 'fab1-leaf-01')
    const oobDev = devices.find((d) => d.name === 'fab1-oob-01')
    assert.equal(coreDev.telemetry.isis?.state, 'LIVE')
    assert.equal(coreDev.telemetry.ospf?.state, 'LIVE')
    assert.equal(coreDev.telemetry.bgp?.state, 'LIVE')
    assert.equal(coreDev.telemetry.evpn, undefined)
    assert.equal(coreDev.telemetry.vxlan, undefined)
    assert.equal(leafDev.telemetry.isis, undefined)
    assert.equal(leafDev.telemetry.ospf?.state, 'LIVE')
    assert.equal(leafDev.telemetry.bgp?.state, 'LIVE')
    assert.equal(leafDev.telemetry.evpn?.state, 'LIVE')
    assert.equal(leafDev.telemetry.vxlan?.state, 'LIVE')
    assert.equal(oobDev.telemetry.isis, undefined)
    assert.equal(oobDev.telemetry.ospf, undefined)
    assert.equal(oobDev.telemetry.bgp, undefined)
    assert.equal(oobDev.telemetry.evpn, undefined)
    assert.equal(oobDev.telemetry.vxlan, undefined)

    for (const metricName of ['evpn.instance', 'evpn.esi', 'vxlan.tunnel', 'vxlan.vni']) {
      assert.ok(catalog.some((m) => m.name === metricName), `catalog missing ${metricName}`)
    }

    assert.ok(promText.includes('network_evpn_instances_total{device="fab1-leaf-01"}'))
    assert.ok(promText.includes('network_evpn_esi_up{device="fab1-leaf-01"'))
    assert.ok(promText.includes('network_vxlan_interface_up{device="fab1-leaf-01",interface="Vxlan1"} 1'))
    assert.ok(promText.includes('network_vxlan_vni_count{device="fab1-leaf-01",type="l2"}'))
    assert.ok(promText.includes('network_vxlan_vni_count{device="fab1-leaf-01",type="l3"}'))
    assert.ok(promText.includes('network_vxlan_remote_vteps{device="fab1-leaf-01"}'))
    assert.ok(promText.includes('network_ospf_adjacency_up{device="fab1-leaf-01"'))
    for (const line of promText.split('\n')) {
      if (line.startsWith('network_ospf_adjacency_up{')) {
        assert.ok(line.includes('neighbor_router_id="'), `OSPF Prom line must emit neighbor_router_id: ${line}`)
        assert.equal(line.includes(',neighbor="'), false, `OSPF Prom line must not emit legacy neighbor label: ${line}`)
      }
      if (line.startsWith('network_vxlan_')) {
        assert.equal(line.includes('192.0.2.'), false, `VXLAN Prom line must never leak VTEP IPs: ${line}`)
      }
    }

    assert.ok(eventsPage.events.some((e) => e.type === 'evpn'))
    assert.ok(eventsPage.events.some((e) => e.type === 'vxlan'))
    assert.ok(ospf.some((a) => a.device === 'fab1-leaf-01' && a.network_instance === 'default'))
    assert.ok(bgp.some((n) => n.device === 'fab1-leaf-01' && n.peer_group === 'EVPN-OVERLAY-PEERS'))
  } finally {
    await s.close()
    fServer.close()
  }
})

test('test_sim_evpnAndVxlanDisabled_returns404AndOmitsDomains', async () => {
  const f = await fakeNet3d(true)
  const s = await start({ net3dUrls: [f.url], port: 0, evpnEnabled: false, vxlanEnabled: false })
  try {
    const base = `http://127.0.0.1:${s.server.address().port}`
    const [evpnAll, evpnDev, vxlanAll, vxlanDev, devicesRes, promRes] = await Promise.all([
      fetch(`${base}/api/v1/evpn`),
      fetch(`${base}/api/v1/devices/${encodeURIComponent('AAA1-spine-01')}/evpn`),
      fetch(`${base}/api/v1/vxlan`),
      fetch(`${base}/api/v1/devices/${encodeURIComponent('AAA1-spine-01')}/vxlan`),
      fetch(`${base}/api/v1/devices`),
      fetch(`${base}/metrics`),
    ])
    assert.equal(evpnAll.status, 404)
    assert.equal(evpnDev.status, 404)
    assert.equal(vxlanAll.status, 404)
    assert.equal(vxlanDev.status, 404)
    const devices = await devicesRes.json()
    const spine = devices.find((d) => d.name === 'AAA1-spine-01')
    assert.equal(spine.telemetry.evpn, undefined)
    assert.equal(spine.telemetry.vxlan, undefined)
    const promText = await promRes.text()
    assert.equal(promText.includes('network_evpn_'), false)
    assert.equal(promText.includes('network_vxlan_'), false)
  } finally {
    await s.close()
    f.server.close()
  }
})

test('test_sim_nrt1FabricSwitches_classifiedAsAristaWithEvpnVxlanWhileEdgeIsCore', async () => {
  const nrtSites = [{ name: 'NRT1', longitude: 139.7 }]
  const nrtDetails = {
    NRT1: detail([
      ['NRT1-spine-01', 'Spine'],
      ['NRT1-SRV-01-leaf-01', 'Leaf'],
      ['tls-core-1', 'Core'],
    ], [
      { id: '1', a: port('NRT1-spine-01', 'Leaf1'), b: port('NRT1-SRV-01-leaf-01', 'Ethernet1') },
      { id: '2', a: port('tls-core-1', 'et-0/0/0'), b: port('NRT1-spine-01', 'Core1') },
    ]),
  }
  const nrtServer = createServer((req, res) => {
    const path = decodeURIComponent(req.url)
    const site = path.replace('/api/sites/', '')
    const body = path === '/api/sites' ? nrtSites : nrtDetails[site]
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body ?? { error: 'not found' }))
  })
  await new Promise((resolve) => nrtServer.listen(0, '127.0.0.1', resolve))
  const s = await start({ net3dUrls: [`http://127.0.0.1:${nrtServer.address().port}`], port: 0 })
  try {
    const base = `http://127.0.0.1:${s.server.address().port}`
    const [devicesRes, evpnRes, vxlanRes, rtEvpnRes] = await Promise.all([
      fetch(`${base}/api/v1/devices`),
      fetch(`${base}/api/v1/evpn`),
      fetch(`${base}/api/v1/vxlan`),
      fetch(`${base}/api/v1/devices/${encodeURIComponent('tls-core-1')}/evpn`),
    ])
    const [devices, evpnList, vxlanList] = await Promise.all([devicesRes.json(), evpnRes.json(), vxlanRes.json()])
    assert.equal(rtEvpnRes.status, 404)

    const nrtSpine = devices.find((d) => d.name === 'NRT1-spine-01')
    const nrtLeaf = devices.find((d) => d.name === 'NRT1-SRV-01-leaf-01')
    const core = devices.find((d) => d.name === 'tls-core-1')
    assert.equal(nrtSpine.platform, 'arista-eos')
    assert.equal(nrtSpine.telemetry.isis, undefined)
    assert.equal(nrtSpine.telemetry.evpn?.state, 'LIVE')
    assert.equal(nrtSpine.telemetry.vxlan?.state, 'LIVE')
    assert.equal(nrtLeaf.platform, 'arista-eos')
    assert.equal(nrtLeaf.telemetry.isis, undefined)
    assert.equal(nrtLeaf.telemetry.evpn?.state, 'LIVE')
    assert.equal(core.platform, 'juniper-junos-evo')
    assert.equal(core.telemetry.isis?.state, 'LIVE')
    assert.equal(core.telemetry.evpn, undefined)
    assert.deepEqual(evpnList.map((e) => e.device), ['NRT1-SRV-01-leaf-01', 'NRT1-spine-01'])
    assert.deepEqual(vxlanList.map((v) => v.device), ['NRT1-SRV-01-leaf-01', 'NRT1-spine-01'])
  } finally {
    await s.close()
    nrtServer.close()
  }
})

test('test_sim_prometheusApi_answersNativeTrafficAndPowerQueries', async () => {
  const base = `http://127.0.0.1:${sim.server.address().port}/prom/api/v1`
  const instant = async (query) =>
    (await (await fetch(`${base}/query?${new URLSearchParams({ query })}`)).json()).data.result
  const range = async (query) =>
    (await (await fetch(`${base}/query_range?${new URLSearchParams({ query, start: '1700000000', end: '1700000600', step: '300' })}`)).json())
      .data.result

  const devices = (await instant('count by (device) (network_interface_rx_bytes_total)')).map((r) => r.metric.device)
  assert.ok(devices.length > 0)
  const watts = await instant('network_device_power_watts > 0')
  assert.deepEqual(watts.map((r) => r.metric.device).sort(), [...devices].sort())
  const psus = await instant('network_psu_power_watts > 0')
  assert.ok(psus.every((r) => r.metric.device && r.metric.psu && Number(r.value[1]) > 0))
  assert.deepEqual(await instant('node_hwmon_power_average_watt > 0'), [])

  const [device] = devices
  const ifaces = await (await fetch(`${base.replace('/prom', '')}/devices/${encodeURIComponent(device)}/interfaces`)).json()
  const port = `{device="${device}",interface="${ifaces[0].interface}"}`
  const rx = await range(`rate(network_interface_rx_bytes_total${port}[5m]) * 8`)
  assert.equal(rx.length, 1)
  assert.deepEqual(rx[0].metric, { device, interface: ifaces[0].interface })
  assert.equal(rx[0].values.length, 3)

  const sum = await range(`sum(network_device_power_watts{device=~"(?i)^(${devices.join('|')})$"}) > 0`)
  const one = await range(`sum(network_device_power_watts{device=~"(?i)^${device}$"}) > 0`)
  assert.equal(sum.length, 1)
  assert.equal(sum[0].values.length, 3)
  assert.ok(Number(sum[0].values[0][1]) >= Number(one[0].values[0][1]))
  assert.deepEqual(await range('sum(node_hwmon_power_average_watt{instance=~"(?i)^x$"}) > 0'), [])
})

test('test_sim_prometheusRange_acrossACircuitOutage_dipsToZero', async () => {
  const cids = ['C-0', 'C-1', 'C-2'] // C-1 has rank 1: down for the first minute of every half hour
  const ring = (device, kind) => detail([[device, 'Core']], cids.map((cid, i) => ({ id: `${kind}${i}`, a: port(device, `et-0/0/${i}`), b: circuit(cid) })))
  const f = await fakeNet3d(true, [{ name: 'AAA1', longitude: 0 }, { name: 'BBB1', longitude: 0 }], { AAA1: ring('AAA1-core-01', 'a'), BBB1: ring('BBB1-core-01', 'b') })
  const s = await start({ net3dUrls: [f.url], port: 0 })
  const half = (20_001 * 86_400) + 1_800 // C-0 is in maintenance on day 20 001
  const q = encodeURIComponent('rate(network_interface_rx_bytes_total{device="AAA1-core-01",interface="et-0/0/1"}[1m])')
  const res = await fetch(`http://127.0.0.1:${s.server.address().port}/prom/api/v1/query_range?query=${q}&start=${half - 120}&end=${half + 180}&step=15`)
  const values = (await res.json()).data.result[0].values
  for (const [ts, v] of values) assert.equal(Number(v) === 0, ts >= half && ts < half + 60, `${ts - half} s: ${v}`)
  assert.ok(values.some(([, v]) => v === '0') && values.some(([, v]) => Number(v) > 0))

  // 30 days in 2 h steps: every step falls on the hour, inside a down minute, yet the circuit is up nearly all month
  const month = await fetch(`http://127.0.0.1:${s.server.address().port}/prom/api/v1/query_range?query=${q}&start=${half - 1_800 - 30 * 86_400}&end=${half - 1_800}&step=7200`)
  const points = (await month.json()).data.result[0].values
  const zero = points.filter(([, v]) => v === '0').length
  assert.equal(points.length, 361)
  assert.equal(zero, 10 * 12) // only its maintenance, one day in three
  await s.close()
  f.server.close()
})

test('test_sim_circuitOnTheTimetable_shownOnPortsAndAdjacenciesOnlyOnceEverySiteAnswered', async () => {
  const f = await fakeNet3d(true)
  f.state.failOnce.add('BBB 1')
  const s = await start({ net3dUrls: [f.url], port: 0, retryMs: 50 })
  const now = async () => {
    const [ports, adj] = await Promise.all(['/devices/AAA1-core-01/interfaces', '/isis/adjacencies'].map(async (p) => (await fetch(simUrl(s, p))).json()))
    return [ports.find((r) => r.interface === 'et-0/0/0').admin_state, adj.map((a) => a.state)]
  }
  assert.equal((await now())[0], 'UP')
  while ((await deviceNames(s)).length < 3) await tick()
  assert.deepEqual(await now(), ['DOWN', ['DOWN', 'DOWN']]) // the only circuit is always the one in maintenance
  await s.close()
  f.server.close()
})

test('test_start_beforeEverySiteAnswered_errorCountersAreMissingNotZero', async (t) => {
  // Zero first and the real total later would look like hundreds of new errors
  const f = await fakeNet3d(true)
  f.state.failOnce.add('BBB 1')
  const s = await start({ net3dUrls: [f.url], port: 0, retryMs: 50 })
  t.after(async () => {
    await s.close()
    f.server.close()
  })
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 }) // the router is not stale at this instant
  const counters = async () => (await (await fetch(simUrl(s, '/devices/AAA1-core-01/interfaces'))).json()).map((r) => r.rx_errors)
  const early = await counters()
  assert.ok(early.length > 0 && early.every((c) => c === null), JSON.stringify(early))
  while ((await deviceNames(s)).length < 3) await tick()
  assert.ok((await counters()).every((c) => typeof c === 'number'))
})

test('test_sim_servesStats_soNet3dNeedNotReadTheWholeMetricsPage', async () => {
  const res = await fetch(simUrl(sim, '/stats'))
  assert.equal(res.status, 200)
  const stats = await res.json()
  const ports = await (await fetch(simUrl(sim, '/devices/AAA1-core-01/interfaces'))).json()
  const core = stats.by_device['AAA1-core-01']
  assert.equal(core.if_total, ports.length)
  assert.equal(core.optics_present, ports.length)
  if (ports[0].telemetry_state === 'LIVE') {
    assert.equal(core.if_oper_up, ports.length - 1) // its only circuit is the one in maintenance
    assert.ok(core.rx_bps > 0 && core.capacity_bps > core.rx_bps)
  }
  assert.deepEqual(stats.devices, { total: 3, live: 3, stale: 0, unknown: 0 })
  assert.equal(stats.entity_counts.interface, Object.values(stats.by_device).reduce((n, d) => n + d.if_total, 0))
  assert.equal(stats.entity_counts.isis, 2)
  assert.ok(stats.process.start_time_seconds > 0 && stats.telemetry.updates_total > 0 && stats.runtime.goroutines > 0)
})

test('test_collectorStatsAt_manyDevices_letsOtherRequestsInBetween', async () => {
  const names = Array.from({ length: 300 }, (_, i) => `X-leaf-${i}`)
  const inv = buildInventory([{ lon: 0, detail: detail(names.map((n) => [n, 'Leaf']), names.map((n, i) => ({ id: `${i}`, a: port(n, 'Ethernet1'), b: circuit(`C-${i}`) }))) }])
  let turns = 0
  let done = false
  const count = () => {
    if (done) return
    turns++
    setImmediate(count)
  }
  setImmediate(count)
  const stats = await collectorStatsAt(inv, 0, 1_700_000_000_000, () => 'up', {})
  done = true
  assert.equal(Object.keys(stats.by_device).length, 300)
  assert.ok(turns >= 3, String(turns))
})

test('test_sim_powerHistory_onlyCountsTheDevicesAsked_andAnswersQuickly', async () => {
  const names = Array.from({ length: 2400 }, (_, i) => `AAA1-leaf-${i}`)
  const cables = names.map((n, i) => ({ id: `${i}`, a: port(n, 'Ethernet1'), b: circuit(`C-${i}`) }))
  const f = await fakeNet3d(true, [{ name: 'AAA1', longitude: 0 }], { AAA1: detail(names.map((n) => [n, 'Leaf']), cables) })
  const s = await start({ net3dUrls: [f.url], port: 0 })
  const base = `http://127.0.0.1:${s.server.address().port}`
  const chunks = Array.from({ length: 12 }, (_, i) => names.slice(i * 100, (i + 1) * 100)) // how net3d asks for one site
  const started = performance.now()
  const answers = await Promise.all(chunks.map(async (asked) => {
    const query = encodeURIComponent(`sum(network_device_power_watts{device=~"(?i)^(${asked.join('|')})$"}) > 0`)
    const res = await fetch(`${base}/prom/api/v1/query_range?query=${query}&start=1700000000&end=1700086400&step=300`)
    return (await res.json()).data.result[0].values
  }))
  const ms = performance.now() - started
  await s.close()
  f.server.close()
  for (const [i, values] of answers.entries()) {
    assert.equal(values.length, 289)
    const [ts, watts] = values[5]
    assert.equal(Number(watts), hardwareAt(new Map(chunks[i].map((n) => [n])), ts * 1000).reduce((sum, h) => sum + h.total_power_w, 0))
  }
  assert.ok(ms < 1_000, `${Math.round(ms)} ms`)
})

test('test_dualLiveScript_infrahubServer_keepsItsLinkHistoryInItsOwnFolder', async () => {
  // Both servers run from packages/server: with one shared folder each would overwrite the other's link history.
  const { readFile } = await import('node:fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  const servers = pkg.scripts['dev:showcase-dual-live'].split(' & ').filter((part) => part.includes('@net3d/server'))
  assert.equal(servers.length, 2)
  // Saved floor plans stay shared (LAYOUT_DIR); only the per-inventory link history moves.
  const folder = (cmd, name) => (cmd.match(new RegExp(`\\b${name}=(\\S+)`)) ?? [])[1]
  for (const name of ['RELIABILITY_DIR', 'OUTAGE_HISTORY_DIR']) {
    assert.equal(folder(servers[0], name), undefined)
    assert.ok(folder(servers[1], name), `the second server needs a ${name} of its own`)
  }
  assert.notEqual(folder(servers[1], 'RELIABILITY_DIR'), folder(servers[1], 'OUTAGE_HISTORY_DIR'))
})

test('test_start_thirdCircuit_servesTheOccasionalErrors', async (t) => {
  const ports = ['et-0/0/0', 'et-0/0/1', 'et-0/0/2']
  const cables = ports.map((name, i) => ({ id: `c${i}`, a: port('AAA1-core-01', name), b: circuit(`CID-${i}`) }))
  const net3d = await fakeNet3d(true, [SITES[0]], { AAA1: detail([['AAA1-core-01', 'Core']], cables) })
  const s = await start({ net3dUrls: [net3d.url], port: 0 })
  t.after(async () => {
    await s.close()
    net3d.server.close()
  })
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 }) // the router is not stale at this instant
  const rows = await (await fetch(simUrl(s, '/devices/AAA1-core-01/interfaces'))).json()
  const errors = Object.fromEntries(rows.map((r) => [r.interface, r.rx_errors]))
  assert.equal(errors['et-0/0/2'], occasionalErrorsAt(2, Date.now()).count)
  assert.ok(errors['et-0/0/2'] > 0)
  assert.equal(errors['et-0/0/1'], 0)
})
