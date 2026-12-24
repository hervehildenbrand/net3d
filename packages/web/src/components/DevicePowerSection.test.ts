import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, test } from 'vitest'
import type { SitePowerTelemetry } from '@net3d/shared'
import type { SiteDevice, SiteRack } from '../hooks/useSiteDetail'
import { DevicePanel } from './DevicePanel'

const SAMPLE_SITE_POWER: SitePowerTelemetry = {
  site: 'dc1',
  collectedAt: '2026-12-04T21:00:00.000Z',
  totalPowerW: 3525,
  legAW: 1432,
  legBW: 2093,
  imbalance: 0.187,
  monitoredRackCount: 1,
  pduCount: 1,
  measuredDeviceCount: 2,
  racks: {},
  pdus: {
    pdu401: {
      pduName: 'pdu401',
      rackName: 'cabinet_1',
      pduPair: 1,
      side: 'A',
      activePowerW: 1432,
      apparentPowerVA: 1465,
      currentA: 6.3,
      voltageV: 228.5,
      powerFactor: 0.98,
      breakers: [
        { label: 'C1', currentA: 3.1, tripped: false },
        { label: 'C2', currentA: 13.4, tripped: true },
      ],
      active: true,
    },
  },
  devices: {
    lf401: {
      deviceName: 'lf401',
      source: 'netstatex',
      totalPowerW: 160.5,
      capacityW: null,
      psus: [
        { name: 'PowerSupply1', inputPowerW: 75, outputPowerW: 66.5, capacityW: null, fault: false },
        { name: 'PowerSupply2', inputPowerW: 85.5, outputPowerW: 75, capacityW: null, fault: false },
      ],
    },
  },
}

function makeDevice(overrides: Partial<SiteDevice>): SiteDevice {
  return {
    id: 'd1',
    name: 'pdu401',
    position: null,
    face: null,
    roleName: 'pdu',
    roleColor: '607d8b',
    uHeight: 0,
    model: 'px2_2886',
    manufacturer: 'Raritan',
    isFullDepth: false,
    status: 'active',
    ...overrides,
  }
}

const RACK: SiteRack = {
  id: 'r1',
  name: 'cabinet_1',
  uHeight: 42,
  location: 'hall_2',
  devices: [],
}

describe('DevicePanel Prometheus power telemetry', () => {
  test('test_DevicePanel_pduDevice_rendersLivePduMetricsAndBreakers', () => {
    const qc = new QueryClient()
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(DevicePanel, {
          device: makeDevice({ name: 'pdu401', roleName: 'pdu' }),
          cables: [],
          rack: RACK,
          napalmAvailable: false,
          sitePowerTelemetry: SAMPLE_SITE_POWER,
          onClose: () => {},
        }),
      ),
    )
    expect(html).toContain('Live PDU Power')
    expect(html).toContain('1.43 kW')
    expect(html).toContain('6.3 A')
    expect(html).toContain('228.5 V')
    expect(html).toContain('0.98')
    expect(html).toContain('C1')
    expect(html).toContain('C2')
    expect(html).toContain('TRIP')
    qc.clear()
  })

  test('test_DevicePanel_switchWithoutGnmi_rendersPrometheusPowerAndPsus', () => {
    const qc = new QueryClient()
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(DevicePanel, {
          device: makeDevice({ id: 'd2', name: 'lf401', roleName: 'switch_leaf', position: 41, uHeight: 1 }),
          cables: [],
          rack: RACK,
          napalmAvailable: false,
          sitePowerTelemetry: SAMPLE_SITE_POWER,
          onClose: () => {},
        }),
      ),
    )
    expect(html).toContain('Live Power (Prometheus · NetStateX)')
    expect(html).toContain('160.5 W')
    expect(html).toContain('PowerSupply1')
    expect(html).toContain('PowerSupply2')
    qc.clear()
  })

  test('test_DevicePanel_bothPromAndGnmiHardware_avoidsDuplicatePowerDraw', () => {
    const qc = new QueryClient()
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(DevicePanel, {
          device: makeDevice({ id: 'd2', name: 'lf401', roleName: 'switch_leaf', position: 41, uHeight: 1 }),
          cables: [],
          rack: RACK,
          napalmAvailable: false,
          sitePowerTelemetry: SAMPLE_SITE_POWER,
          liveDevice: {
            stale: false,
            hardware: {
              totalPowerW: 162,
              powerCapacityW: 500,
              maxTempC: 42.5,
              psuFaultCount: 0,
              fanFaultCount: 0,
              tempAlarmCount: 0,
              psus: [
                {
                  name: 'PSU1',
                  operStatus: 'OK',
                  inputPowerW: 81,
                  outputPowerW: 70,
                  usedPowerW: null,
                  capacityW: 250,
                  inputVoltageV: 230,
                  outputVoltageV: 12,
                  fault: false,
                },
              ],
              fans: [],
              tempSensors: [],
              stale: false,
            },
          },
          onClose: () => {},
        }),
      ),
    )
    expect(html).toContain('Live Power (Prometheus · NetStateX)')
    expect(html).toContain('160.5 W')
    expect(html).toContain('42.5 °C')
    expect(html).not.toContain('162.0 W')
    qc.clear()
  })
})
