import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, test, vi } from 'vitest'
import type { DeviceLiveInfo, LiveIface, SiteTelemetry } from '@net3d/shared'
import { DevicePanel, gnmiInterfacesForPanel, LldpAudit } from './DevicePanel'
import type { SiteCable, SiteDevice } from '../hooks/useSiteDetail'

const DEVICE: SiteDevice = {
  id: '42',
  name: 'leaf-01',
  roleName: 'switch_leaf',
  roleColor: '2563eb',
  manufacturer: 'Arista',
  model: 'DCS-7050SX3',
  position: 40,
  face: 'FRONT',
  uHeight: 1,
  isFullDepth: true,
  status: 'active',
  serial: 'JPE123456',
  assetTag: null,
  description: null,
  platform: 'arista-eos',
  primaryIp: null,
  oobIp: null,
}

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
  resources: {
    cpuTotalPct: 14,
    componentCpus: [],
    memory: { totalBytes: 8e9, reservedBytes: null, usedBytes: 2e9, freeBytes: 6e9, utilizationPct: 25 },
    stale: false,
  },
  hardware: {
    totalPowerW: 110,
    powerCapacityW: 500,
    maxTempC: 34,
    psuFaultCount: 0,
    fanFaultCount: 0,
    tempAlarmCount: 0,
    psus: [],
    fans: [],
    tempSensors: [{ name: 'Inlet', instantC: 26, alarm: false }],
    stale: false,
  },
}

const DEVICE_IFACES: Record<string, LiveIface> = {
  Ethernet1: { rxBps: 1_000_000, txBps: 500_000, capacityBps: 100e9, stale: false },
  Ethernet2: { rxBps: 0, txBps: 0, capacityBps: 25e9, stale: false, adminState: 'DOWN', operState: 'DOWN' },
  Ethernet10: { rxBps: 0, txBps: 0, capacityBps: 25e9, stale: false, operState: 'DOWN' },
  Vlan100: { rxBps: null, txBps: null, capacityBps: null, stale: false },
  Loopback0: { rxBps: null, txBps: null, capacityBps: null, stale: false },
  Vxlan1: { rxBps: null, txBps: null, capacityBps: null, stale: false },
  'et-0/0/0.100': { rxBps: 0, txBps: 0, capacityBps: null, stale: false },
  lo0: { rxBps: 0, txBps: 0, capacityBps: null, stale: false },
  fxp0: { rxBps: 0, txBps: 0, capacityBps: null, stale: false },
  'pfe-0/0/0': { rxBps: 0, txBps: 0, capacityBps: null, stale: false },
  cbp0: { rxBps: 0, txBps: 0, capacityBps: null, stale: false },
}

const TELEMETRY: SiteTelemetry = { devices: { 'leaf-01': DEVICE_IFACES } }

function renderPanel(props: Partial<Parameters<typeof DevicePanel>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(DevicePanel, {
        device: DEVICE,
        cables: [],
        napalmAvailable: true,
        onClose: vi.fn(),
        ...props,
      }),
    ),
  )
}

describe('gnmiInterfacesForPanel', () => {
  test('test_gnmiInterfacesForPanel_filtersLogicalAndPseudo_mapsStatesAndSortsNaturally', () => {
    expect(gnmiInterfacesForPanel(DEVICE_IFACES)).toEqual([
      { name: 'Ethernet1', status: 'up', capacityBps: 100e9 },
      { name: 'Ethernet2', status: 'disabled', capacityBps: 25e9 },
      { name: 'Ethernet10', status: 'down', capacityBps: 25e9 },
    ])
  })
})

describe('DevicePanel gNMI-first NAPALM gating', () => {
  test('test_DevicePanel_fullGnmiCovered_hidesDuplicateNapalmSectionsAndShowsGnmiInterfaces', () => {
    const html = renderPanel({
      napalmAvailable: true,
      liveDevice: FULL_GNMI_DEVICE,
      telemetry: TELEMETRY,
      gnmiLldp: { Ethernet1: [{ hostname: 'spine-01', port: 'Ethernet1' }] },
    })

    expect(html).toContain('Live Facts (gNMI)')
    expect(html).toContain('Live Hardware (gNMI)')
    expect(html).toContain('CPU &amp; Memory (gNMI)')
    expect(html).toContain('Interfaces (gNMI) (3)')
    expect(html).toContain('● up')
    expect(html).toContain('○ disabled')
    expect(html).toContain('● down')
    expect(html).toContain('run audit (live LLDP · gNMI)')
    expect(html).not.toContain('Facts (NAPALM)')
    expect(html).not.toContain('>Environment<')
    expect(html).not.toContain('run audit (live LLDP, ~30 s)')
  })

  test('test_DevicePanel_gnmiOnlyWithoutNapalm_hidesUnavailableBannerAndShowsGnmiSections', () => {
    const html = renderPanel({
      napalmAvailable: false,
      liveDevice: FULL_GNMI_DEVICE,
      telemetry: TELEMETRY,
      gnmiLldp: {},
    })

    expect(html).not.toContain('live data unavailable — NetBox NAPALM plugin not detected')
    expect(html).toContain('Interfaces (gNMI) (3)')
    expect(html).toContain('LLDP audit — NetBox vs reality')
    expect(html).toContain('run audit (live LLDP · gNMI)')
  })

  test('test_DevicePanel_unmonitoredWithNapalm_rendersNapalmSections', () => {
    const html = renderPanel({
      napalmAvailable: true,
      liveDevice: undefined,
      telemetry: { devices: {} },
      gnmiLldp: undefined,
    })

    expect(html).toContain('Facts (NAPALM)')
    expect(html).toContain('Environment')
    expect(html).toContain('Interfaces')
    expect(html).toContain('run audit (live LLDP, ~30 s)')
  })

  test('test_DevicePanel_whileTelemetryPending_hidesEmptyNapalmInterfacesSection', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['meta', 'netbox'], {
      backend: 'netbox',
      version: '3.7.8',
      napalmAvailable: true,
      telemetryAvailable: true,
    })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: [],
          napalmAvailable: true,
          telemetry: undefined,
          telemetryPending: true,
          liveDevice: undefined,
          onClose: vi.fn(),
        }),
      ),
    )

    expect(html).not.toContain('>Interfaces<')
  })
})

describe('LldpAudit gNMI-first diff', () => {
  test('test_LldpAudit_withGnmiLldpAndDefaultOpen_rendersDiffWithoutNapalm', () => {
    const cables: SiteCable[] = [
      {
        id: 'c1',
        type: 'mmf-om4',
        status: 'connected',
        color: '00bcd4',
        a: { kind: 'device', deviceName: 'leaf-01', name: 'Ethernet1', rackName: 'R1', termType: 'interface', ifaceType: null },
        b: { kind: 'device', deviceName: 'spine-01', name: 'Ethernet1', rackName: 'R2', termType: 'interface', ifaceType: null },
      },
    ]
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(LldpAudit, {
          device: DEVICE,
          cables,
          gnmiLldp: {
            Ethernet1: [{ hostname: 'spine-01.corp', port: 'Ethernet1' }],
            Ethernet2: [{ hostname: 'leaf-02', port: 'Ethernet2' }],
          },
          napalmAvailable: false,
          defaultOpen: true,
        }),
      ),
    )

    expect(html).toContain('✓ spine-01:Ethernet1')
    expect(html).toContain('LLDP sees leaf-02:Ethernet2 — no cable in NetBox')
  })
})
