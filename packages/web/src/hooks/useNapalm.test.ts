import { afterEach, describe, expect, test, vi } from 'vitest'
import type { DeviceLiveInfo, LiveIface } from '@net3d/shared'
import {
  BusyError,
  deviceNapalmTargets,
  fetchNapalm,
  gnmiCoversEnvironment,
  gnmiCoversFacts,
  gnmiCoversInterfaces,
  napalmQueryOptions,
  retryBusy,
  shouldDiscoverSiteLldp,
  UnreachableError,
} from './useNapalm'

afterEach(() => vi.unstubAllGlobals())

describe('gnmiCoversInterfaces', () => {
  test('test_gnmiCoversInterfaces_one_live_interface_covers', () => {
    expect(gnmiCoversInterfaces({ e1: { stale: true }, e2: { stale: false } })).toBe(true)
  })

  test('test_gnmiCoversInterfaces_missing_empty_or_all_stale_does_not_cover', () => {
    expect(gnmiCoversInterfaces(undefined)).toBe(false)
    expect(gnmiCoversInterfaces({})).toBe(false)
    expect(gnmiCoversInterfaces({ e1: { stale: true } })).toBe(false)
  })
})

describe('napalmQueryOptions', () => {
  test('test_napalmQueryOptions_get_interfaces_polls_10s_by_default', () => {
    expect(napalmQueryOptions('netbox', '1', 'get_interfaces').refetchInterval).toBe(10_000)
  })

  test('test_napalmQueryOptions_poll_false_disables_interface_polling', () => {
    expect(napalmQueryOptions('netbox', '1', 'get_interfaces', { poll: false }).refetchInterval).toBe(false)
  })

  test('test_napalmQueryOptions_other_methods_never_poll', () => {
    expect(napalmQueryOptions('netbox', '1', 'get_facts').refetchInterval).toBe(false)
  })

  test('test_napalmQueryOptions_retry_retriesBusyOnly', () => {
    expect(napalmQueryOptions('netbox', '1', 'get_facts').retry).toBe(retryBusy)
  })
})

describe('fetchNapalm', () => {
  test.each([502, 504])('test_fetchNapalm_http%i_throwsBusyError', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    await expect(fetchNapalm('netbox', '1', 'get_facts', new AbortController().signal)).rejects.toBeInstanceOf(
      BusyError,
    )
  })

  test('test_fetchNapalm_prefixedDeviceId_isEncodedInTheUrl', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ get_facts: { ok: true } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchNapalm('netbox', 'lab:42', 'get_facts', new AbortController().signal)).resolves.toEqual({ ok: true })
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/devices/lab%3A42/napalm/get_facts')
  })

  test('test_fetchNapalm_http503_throwsUnreachableError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    await expect(fetchNapalm('netbox', '1', 'get_facts', new AbortController().signal)).rejects.toBeInstanceOf(
      UnreachableError,
    )
  })
})

const FULL_GNMI_DEVICE: DeviceLiveInfo = {
  facts: {
    hostname: 'leaf-01',
    softwareVersion: '4.34.5M',
    bootTime: '2026-11-01T00:00:00Z',
    vendor: 'Arista',
    model: 'DCS-7050SX3',
    hardwareVersion: null,
    description: null,
    lastRebootReason: null,
    lastRebootTime: null,
    drift: { serialMismatch: false, modelDrift: false, recentlyRebooted: false },
  },
  resources: { cpuTotalPct: 12, componentCpus: [], memory: null, stale: false },
  hardware: {
    totalPowerW: 120,
    powerCapacityW: 500,
    maxTempC: 35,
    psuFaultCount: 0,
    fanFaultCount: 0,
    tempAlarmCount: 0,
    psus: [],
    fans: [],
    tempSensors: [],
    stale: false,
  },
}

const ACX_PARTIAL_GNMI_DEVICE: DeviceLiveInfo = {
  facts: {
    hostname: 'lis-pe-2',
    softwareVersion: null,
    bootTime: null,
    vendor: null,
    model: null,
    hardwareVersion: null,
    description: null,
    lastRebootReason: null,
    lastRebootTime: null,
    drift: { serialMismatch: false, modelDrift: false, recentlyRebooted: false },
  },
  resources: { cpuTotalPct: 5, componentCpus: [], memory: null, stale: false },
}

const LIVE_IFACES: Record<string, LiveIface> = {
  Ethernet1: { rxBps: 1000, txBps: 2000, capacityBps: 10e9, stale: false },
}

describe('gnmiCoversFacts and gnmiCoversEnvironment', () => {
  test('test_gnmiCoversFacts_true_when_softwareVersion_or_bootTime_present', () => {
    expect(gnmiCoversFacts(FULL_GNMI_DEVICE)).toBe(true)
    expect(gnmiCoversFacts({ facts: { ...FULL_GNMI_DEVICE.facts!, bootTime: null } })).toBe(true)
    expect(gnmiCoversFacts({ facts: { ...FULL_GNMI_DEVICE.facts!, softwareVersion: null } })).toBe(true)
  })

  test('test_gnmiCoversFacts_false_for_acx_hostname_only_or_missing', () => {
    expect(gnmiCoversFacts(ACX_PARTIAL_GNMI_DEVICE)).toBe(false)
    expect(gnmiCoversFacts(undefined)).toBe(false)
  })

  test('test_gnmiCoversEnvironment_true_only_when_resources_and_hardware_present', () => {
    expect(gnmiCoversEnvironment(FULL_GNMI_DEVICE)).toBe(true)
    expect(gnmiCoversEnvironment(ACX_PARTIAL_GNMI_DEVICE)).toBe(false)
    expect(gnmiCoversEnvironment(undefined)).toBe(false)
  })
})

describe('deviceNapalmTargets', () => {
  test('test_deviceNapalmTargets_fullGnmiDevice_firesZeroNapalmCalls', () => {
    expect(
      deviceNapalmTargets({
        deviceId: '42',
        napalmAvailable: true,
        telemetryAvailable: true,
        telemetryPending: false,
        deviceDetailPending: false,
        liveDevice: FULL_GNMI_DEVICE,
        deviceIfaces: LIVE_IFACES,
      }),
    ).toEqual({
      factsId: null,
      envId: null,
      ifacesId: null,
      showFactsSection: false,
      showEnvSection: false,
      useGnmiIfaces: true,
    })
  })

  test('test_deviceNapalmTargets_whileGnmiInitialLoadPending_defersAllNapalmCalls', () => {
    expect(
      deviceNapalmTargets({
        deviceId: '42',
        napalmAvailable: true,
        telemetryAvailable: true,
        telemetryPending: true,
        deviceDetailPending: true,
        liveDevice: undefined,
        deviceIfaces: undefined,
      }),
    ).toEqual({
      factsId: null,
      envId: null,
      ifacesId: null,
      showFactsSection: false,
      showEnvSection: false,
      useGnmiIfaces: false,
    })
  })

  test('test_deviceNapalmTargets_telemetryOutage503_fallsBackToNapalmInterfaces', () => {
    expect(
      deviceNapalmTargets({
        deviceId: '42',
        napalmAvailable: true,
        telemetryAvailable: true,
        telemetryPending: false,
        deviceDetailPending: false,
        liveDevice: undefined,
        deviceIfaces: undefined,
      }),
    ).toEqual({
      factsId: '42',
      envId: '42',
      ifacesId: '42',
      showFactsSection: true,
      showEnvSection: true,
      useGnmiIfaces: false,
    })
  })

  test('test_deviceNapalmTargets_acxPartialGnmi_fallsBackFactsAndEnvOnly', () => {
    expect(
      deviceNapalmTargets({
        deviceId: '42',
        napalmAvailable: true,
        telemetryAvailable: true,
        telemetryPending: false,
        deviceDetailPending: false,
        liveDevice: ACX_PARTIAL_GNMI_DEVICE,
        deviceIfaces: LIVE_IFACES,
      }),
    ).toEqual({
      factsId: '42',
      envId: '42',
      ifacesId: null,
      showFactsSection: true,
      showEnvSection: true,
      useGnmiIfaces: true,
    })
  })

  test('test_deviceNapalmTargets_unmonitoredDeviceAfterSettle_fallsBackAllThree', () => {
    expect(
      deviceNapalmTargets({
        deviceId: '42',
        napalmAvailable: true,
        telemetryAvailable: true,
        telemetryPending: false,
        deviceDetailPending: false,
        liveDevice: undefined,
        deviceIfaces: undefined,
      }),
    ).toEqual({
      factsId: '42',
      envId: '42',
      ifacesId: '42',
      showFactsSection: true,
      showEnvSection: true,
      useGnmiIfaces: false,
    })
  })

  test('test_deviceNapalmTargets_napalmOff_disablesAllNapalmAndUsesGnmiIfaces', () => {
    expect(
      deviceNapalmTargets({
        deviceId: '42',
        napalmAvailable: false,
        telemetryAvailable: true,
        telemetryPending: false,
        deviceDetailPending: false,
        liveDevice: FULL_GNMI_DEVICE,
        deviceIfaces: LIVE_IFACES,
      }),
    ).toEqual({
      factsId: null,
      envId: null,
      ifacesId: null,
      showFactsSection: false,
      showEnvSection: false,
      useGnmiIfaces: true,
    })
  })
})

describe('shouldDiscoverSiteLldp', () => {
  test('test_shouldDiscoverSiteLldp_enabled_with_telemetryOnly_or_napalmOnly', () => {
    expect(shouldDiscoverSiteLldp({ napalmAvailable: false, telemetryAvailable: true }, true)).toBe(true)
    expect(shouldDiscoverSiteLldp({ napalmAvailable: true, telemetryAvailable: false }, true)).toBe(true)
    expect(shouldDiscoverSiteLldp({ napalmAvailable: false, telemetryAvailable: false }, true)).toBe(false)
    expect(shouldDiscoverSiteLldp({ napalmAvailable: true, telemetryAvailable: true }, false)).toBe(false)
  })
})
