import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  deviceDetailTelemetryQueryOptions,
  normalizeSiteDevicesTelemetry,
  shouldPollSiteDevices,
  siteDevicesTelemetryQueryOptions,
} from './useSiteDevicesTelemetry'

afterEach(() => vi.unstubAllGlobals())

describe('shouldPollSiteDevices', () => {
  test('test_siteDevicesGate_in2dDiagramWithoutSelectedDevice_disablesPolling', () => {
    // Physical Site 3D or Rack 3D: polls site devices normally
    expect(shouldPollSiteDevices(true, false, false)).toBe(true)
    // 2D Logical Site Diagram with NO selected device: stops unused 916 kB /devices polling
    expect(shouldPollSiteDevices(true, true, false)).toBe(false)
    // 2D Logical Site Diagram WITH selected device (DevicePanel open): polls device health
    expect(shouldPollSiteDevices(true, true, true)).toBe(true)
    // Site telemetry disabled overall: never polls
    expect(shouldPollSiteDevices(false, false, true)).toBe(false)
  })
})

describe('siteDevicesTelemetryQueryOptions & deviceDetailTelemetryQueryOptions', () => {
  test('test_siteDevicesTelemetryQueryOptions_requestsViewSummaryAndNormalizesArrays', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            devices: {
              r1: {
                hardware: {
                  totalPowerW: 250,
                  powerCapacityW: 800,
                  maxTempC: 44,
                  ambientTempC: 22,
                  ambientSource: 'inlet',
                  psuFaultCount: 0,
                  fanFaultCount: 0,
                  tempAlarmCount: 0,
                  stale: false,
                },
                qos: { totalDroppedPkts: 0, totalDroppedPps: 0, queuesWithDrops: 0, interfacesWithDrops: 0, stale: false },
                pipeline: { totalDropRate: 0, totalErrorRate: 0, maxResourceUtilizationPct: 12, stale: false },
                forwarding: {
                  vrfCount: 1,
                  totalIpv4Entries: 100,
                  totalIpv6Entries: 50,
                  totalMplsEntries: 0,
                  totalNextHops: 20,
                  allSynced: true,
                  fibAnomalies: 0,
                  stale: false,
                },
              },
            },
          }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const data = await client.fetchQuery(siteDevicesTelemetryQueryOptions('netbox', 'ams1'))
    expect(fetchMock).toHaveBeenCalledWith('/api/telemetry/sites/ams1/devices?view=summary', expect.anything())
    expect(data.devices.r1!.hardware!.psus).toEqual([])
    expect(data.devices.r1!.hardware!.tempSensors).toEqual([])
    expect(data.devices.r1!.qos!.queues).toEqual([])
    expect(data.devices.r1!.pipeline!.components).toEqual([])
    expect(data.devices.r1!.forwarding!.instances).toEqual([])
    client.clear()
  })

  test('test_deviceDetailTelemetryQueryOptions_fetchesSingleDeviceAndStopsOn404', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            device: {
              hardware: {
                totalPowerW: 250,
                powerCapacityW: 800,
                maxTempC: 44,
                psuFaultCount: 0,
                fanFaultCount: 0,
                tempAlarmCount: 0,
                psus: [{ name: 'PSU1', operStatus: 'ACTIVE', capacityW: 800, inputPowerW: 260, outputPowerW: 250, inputVoltageV: 230, outputVoltageV: 12, fault: false }],
                fans: [],
                tempSensors: [],
                stale: false,
              },
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unknown_device' }), { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const opts1 = deviceDetailTelemetryQueryOptions('netbox', 'ams1', 'ams1-r1')
    const dev1 = await client.fetchQuery(opts1)
    expect(fetchMock).toHaveBeenCalledWith('/api/telemetry/sites/ams1/devices/ams1-r1', expect.anything())
    expect(dev1?.hardware?.psus).toHaveLength(1)

    const opts2 = deviceDetailTelemetryQueryOptions('netbox', 'ams1', 'unmonitored-srv')
    const dev2 = await client.fetchQuery(opts2)
    expect(dev2).toBeNull()
    const q2 = client.getQueryCache().find({ queryKey: opts2.queryKey, exact: true })!
    const interval = opts2.refetchInterval
    expect(typeof interval === 'function' ? interval(q2 as never) : interval).toBe(false)
    client.clear()
  })

  test('test_normalizeSiteDevicesTelemetry_defaultsOmittedFabricArraysToEmpty', () => {
    const normalized = normalizeSiteDevicesTelemetry({
      devices: {
        'ams1-lf1': {
          bgp: {
            established: 2,
            total: 2,
            down: 0,
            evpnEstablished: 2,
            evpnTotal: 2,
            prefixesReceived: 100,
            stale: false,
          } as never,
          evpn: {
            eviCount: 4,
            l2VniCount: 3,
            l3VniCount: 1,
            macCount: 50,
            type2Routes: 100,
            type3Routes: 10,
            type5Routes: 20,
            esiCount: 1,
            esiDownCount: 0,
            stale: false,
          } as never,
          vxlan: {
            interface: 'Vxlan1',
            operState: 'UP',
            sourceInterface: 'Loopback1',
            udpPort: 4789,
            l2VniCount: 3,
            l3VniCount: 1,
            vniDownCount: 0,
            remoteVtepCount: 4,
            dropPkts: null,
            stale: false,
          } as never,
        },
      },
    })
    expect(normalized.devices['ams1-lf1']!.bgp!.vrfs).toEqual([])
    expect(normalized.devices['ams1-lf1']!.evpn!.esis).toEqual([])
    expect(normalized.devices['ams1-lf1']!.vxlan!.vnis).toEqual([])
  })
})
