import { describe, expect, it, vi } from 'vitest'
import { createPrometheusClient } from '../src/prometheus'
import { queryPowerHistoryFromProm, querySitePowerFromProm, type PromInstantRow } from '../src/prometheus-power'

const row = (metric: Record<string, string>, watts: string): PromInstantRow => ({ metric, value: [1700000000, watts] })

/** Answers each metric family by name; an Error makes that family fail. */
const families = (byMetric: Record<string, PromInstantRow[] | Error>) =>
  vi.fn(async (expr: string): Promise<PromInstantRow[]> => {
    const hit = Object.entries(byMetric).find(([name]) => expr.includes(name))?.[1] ?? []
    if (hit instanceof Error) throw hit
    return hit
  })

describe('querySitePowerFromProm', () => {
  const site = {
    site: 'dc1',
    siteDeviceNames: ['leaf-1', 'leaf-2', 'core-1', 'srv-1', 'tor-1'],
    rackDevicesByRack: new Map([
      ['cabinet_1', ['leaf-1', 'leaf-2', 'srv-1', 'tor-1']],
      ['net_1', ['core-1']],
    ]),
  }

  it('test_querySitePower_collectorAndHwmon_mergesDevicesAndStripsInternalLabels', async () => {
    const instantQuery = families({
      network_device_power_watts: [
        row({ device: 'LEAF-1', instance: '10.0.0.1:8080', job: 'secret-job' }, '162'),
        row({ device: 'core-1' }, '800'),
        row({ device: 'tor-1' }, '0'), // some models report 0 W for "not measured"
        row({ device: 'other-site-1' }, '999'),
      ],
      network_psu_power_watts: [
        row({ device: 'leaf-1', psu: 'PowerSupply2' }, '82'),
        row({ device: 'leaf-1', psu: 'PowerSupply1' }, '80'),
        row({ device: 'leaf-2', psu: 'PowerSupply1' }, '55.04'),
        row({ device: 'leaf-2', psu: 'PowerSupply2' }, '45'),
      ],
      node_hwmon_power_average_watt: [
        row({ instance: 'srv-1.example.net:9100', sensor: 'power1' }, '60'),
        row({ instance: 'srv-1.example.net:9100', sensor: 'power2' }, '51'),
        row({ instance: 'core-1:9100' }, '5'),
      ],
    })
    const res = await querySitePowerFromProm({ ...site, instantQuery, nowIso: '2026-12-04T21:00:00.000Z' })

    expect(Object.keys(res.devices).sort()).toEqual(['core-1', 'leaf-1', 'leaf-2', 'srv-1'])
    expect(res.devices['leaf-1']).toMatchObject({ source: 'netstatex', totalPowerW: 162, capacityW: null })
    expect(res.devices['leaf-1']!.psus.map((p) => [p.name, p.inputPowerW])).toEqual([['PowerSupply1', 80], ['PowerSupply2', 82]])
    // no device total: the power supplies add up
    expect(res.devices['leaf-2']).toMatchObject({ source: 'netstatex', totalPowerW: 100 })
    // the collector wins over the host's own sensors
    expect(res.devices['core-1']).toMatchObject({ source: 'netstatex', totalPowerW: 800 })
    expect(res.devices['srv-1']).toMatchObject({ source: 'hwmon', totalPowerW: 111 })
    expect(res.racks['cabinet_1']).toMatchObject({ source: 'devices', totalPowerW: 373 })
    expect(res.totalPowerW).toBe(1173)
    expect(JSON.stringify(res)).not.toMatch(/secret-job|10\.0\.0\.1/)
    expect(instantQuery.mock.calls.map(([q]) => q).sort()).toEqual([
      'network_device_power_watts > 0',
      'network_psu_power_watts > 0',
      'node_hwmon_power_average_watt > 0',
    ])
  })

  it('test_querySitePower_oneFamilyFails_returnsTheRestAndNamesThePart', async () => {
    const network_device_power_watts = [row({ device: 'core-1' }, '500')]
    const res = await querySitePowerFromProm({
      ...site,
      instantQuery: families({ network_device_power_watts, node_hwmon: new Error('timeout') }),
    })
    expect(res).toMatchObject({ totalPowerW: 500, unavailable: ['hwmon'] })
    expect(await querySitePowerFromProm({ ...site, instantQuery: families({ network_device_power_watts }) })).not.toHaveProperty('unavailable')
  })

  it('test_querySitePower_allFamiliesFail_rethrows', async () => {
    const down = new Error('prometheus unreachable')
    await expect(
      querySitePowerFromProm({ ...site, instantQuery: families({ network_: down, node_: down }) }),
    ).rejects.toThrow('prometheus unreachable')
  })

  it('test_querySitePower_partialFailureWithNoData_rethrowsInsteadOfAnEmptyAnswer', async () => {
    await expect(
      querySitePowerFromProm({ ...site, instantQuery: families({ network_device_power_watts: new Error('timed out') }) }),
    ).rejects.toThrow('timed out')
  })
})

describe('queryPowerHistoryFromProm', () => {
  const base = { site: 'dc1', range: '24h' as const, nowSec: 1700003600 }
  /** Records the queries; `answer` gives the points for one. */
  const recorder = (answer: (expr: string) => Array<[number, number]>) => {
    const exprs: string[] = []
    return { exprs, rangeQuery: async (expr: string) => (exprs.push(expr), answer(expr)) }
  }

  it('test_queryPowerHistory_device_usesTotalAndStopsAtTheFirstAnswer', async () => {
    const { exprs, rangeQuery } = recorder(() => [[1700000000, 1400], [1700000300, 1600]])
    const res = await queryPowerHistoryFromProm({ ...base, scope: 'device', target: 'leaf"1', rangeQuery })
    expect(res).toMatchObject({ available: true, stats: { min: 1400, max: 1600 } })
    expect(exprs).toEqual(['sum(network_device_power_watts{device=~"(?i)^leaf\\"1$"}) > 0'])
  })

  it('test_queryPowerHistory_device_fallsBackToSuppliesThenHostSensors', async () => {
    const { exprs, rangeQuery } = recorder((q) => (q.includes('node_hwmon') ? [[1700000000, 120]] : []))
    const res = await queryPowerHistoryFromProm({ ...base, scope: 'device', target: 'srv-1', rangeQuery })
    expect(res.points).toEqual([[1700000000, 120]])
    expect(exprs).toEqual([
      'sum(network_device_power_watts{device=~"(?i)^srv-1$"}) > 0',
      'sum(network_psu_power_watts{device=~"(?i)^srv-1$"}) > 0',
      'sum(node_hwmon_power_average_watt{instance=~"(?i)^srv-1([:.].*)?$"}) > 0',
    ])
  })

  it('test_queryPowerHistory_deviceWithSource_queriesThatFamilyOnly', async () => {
    const { exprs, rangeQuery } = recorder(() => [])
    await queryPowerHistoryFromProm({ ...base, scope: 'device', target: 'srv-1', source: 'hwmon', rangeQuery })
    expect(exprs).toHaveLength(1)
    expect(exprs[0]).toContain('node_hwmon_power_average_watt')
  })

  it('test_queryPowerHistory_siteAndRack_sumTheirDevicesInBatches', async () => {
    const { exprs, rangeQuery } = recorder((q) => (q.includes('node_hwmon') ? [[1700000300, 5]] : [[1700000000, 100], [1700000300, 200]]))
    const devices = Array.from({ length: 150 }, (_, i) => `d${i}`)
    const res = await queryPowerHistoryFromProm({ ...base, scope: 'site', devices, rangeQuery })
    // two batches of at most 100 names, each for both families
    expect(exprs).toHaveLength(4)
    expect(exprs.filter((q) => q.startsWith('sum(network_device_power_watts{device=~"(?i)^('))).toHaveLength(2)
    expect(res.points).toEqual([[1700000000, 200], [1700000300, 410]])
  })

  it('test_queryPowerHistory_noDevicesOrPduScope_isUnavailableWithoutAsking', async () => {
    const { exprs, rangeQuery } = recorder(() => [[1, 1]])
    expect(await queryPowerHistoryFromProm({ ...base, scope: 'rack', target: 'r1', devices: [], rangeQuery })).toMatchObject({ available: false })
    expect(await queryPowerHistoryFromProm({ ...base, scope: 'pdu', target: 'pdu-a', rangeQuery })).toMatchObject({ available: false })
    expect(exprs).toEqual([])
  })
})

describe('createPrometheusClient power queries', () => {
  it('test_createPrometheusClient_querySitePower_capsBackgroundConcurrencyToHalfBudget', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const fakeFetch = vi.fn(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 15))
      inFlight--
      return new Response(JSON.stringify({ status: 'success', data: { result: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const client = createPrometheusClient('http://prom.local', { concurrency: 6, fetch: fakeFetch })
    await client.querySitePower!('dc1', [], new Map())
    expect(maxInFlight).toBeLessThanOrEqual(3)
  })
})
