import { describe, expect, it } from 'vitest'
import {
  aggregateSitePowerTelemetry,
  computePowerDomain,
  deviceBestLivePower,
  FIXED_POWER_DOMAIN,
  formatKwCompact,
  hasRackPowerSignal,
  inferPduSide,
  POWER_NO_DATA_HEX,
  powerRampHex,
  roomPowerRollups,
} from './powertelemetry'

describe('powertelemetry', () => {
  it('test_inferPduSide_suffixAndNumericParity_returnsExpectedSide', () => {
    expect(inferPduSide('R1-PDU-A')).toBe('A')
    expect(inferPduSide('R1-PDU-b')).toBe('B')
    expect(inferPduSide('pdu401')).toBe('A')
    expect(inferPduSide('pdu402')).toBe('B')
    expect(inferPduSide('pdu690')).toBe('B')
    expect(inferPduSide('pdu403')).toBe('A')
    expect(inferPduSide('PDU541')).toBe('A')
    expect(inferPduSide('switch01')).toBeNull()
    expect(inferPduSide('pdu')).toBeNull()
  })

  it('test_aggregateSitePowerTelemetry_pduAndDeviceFallback_computesRackAndSiteRollups', () => {
    const site = aggregateSitePowerTelemetry({
      site: 'dc1',
      pdus: [
        {
          pduName: 'pdu401',
          rackName: 'cabinet_1',
          pduPair: 1,
          side: 'A',
          activePowerW: 1500,
          apparentPowerVA: 1550,
          currentA: 6.5,
          voltageV: 229,
          powerFactor: 0.97,
          breakers: [
            { label: 'C1', currentA: 3.1, tripped: false },
            { label: 'C2', currentA: 3.4, tripped: false },
          ],
          active: true,
        },
        {
          pduName: 'pdu402',
          rackName: 'cabinet_1',
          pduPair: 1,
          side: 'B',
          activePowerW: 2500,
          apparentPowerVA: 2550,
          currentA: 10.9,
          voltageV: 229,
          powerFactor: 0.98,
          breakers: [
            { label: 'C1', currentA: 5.5, tripped: false },
            { label: 'C2', currentA: 5.4, tripped: true },
          ],
          active: true,
        },
      ],
      devices: [
        { deviceName: 'lf401', source: 'netstatex', totalPowerW: 160, capacityW: null, psus: [] },
        { deviceName: 'ory-core-1', source: 'netstatex', totalPowerW: 800, capacityW: null, psus: [] },
      ],
      rackDevicesByRack: new Map([
        ['cabinet_1', ['pdu401', 'pdu402', 'lf401']],
        ['net_1', ['ory-core-1']],
      ]),
      collectedAt: '2026-12-04T21:00:00.000Z',
    })

    expect(site.racks['cabinet_1']?.source).toBe('pdu')
    expect(site.racks['cabinet_1']?.totalPowerW).toBe(4000)
    expect(site.racks['cabinet_1']?.legAW).toBe(1500)
    expect(site.racks['cabinet_1']?.legBW).toBe(2500)
    expect(site.racks['cabinet_1']?.imbalance).toBeCloseTo(0.25, 3)
    expect(site.racks['cabinet_1']?.breakerTripped).toBe(true)
    expect(site.racks['cabinet_1']?.maxBreakerCurrentA).toBeCloseTo(5.5, 2)
    expect(site.racks['cabinet_1']?.measuredDevicePowerW).toBe(160)
    expect(site.racks['cabinet_1']?.measuredDeviceCount).toBe(1)
    expect(site.racks['net_1']?.source).toBe('devices')
    expect(site.racks['net_1']?.totalPowerW).toBe(800)
    expect(site.totalPowerW).toBe(4800)
    expect(site.monitoredRackCount).toBe(2)
  })

  it('test_computePowerDomain_fixedAndRelative_clampsMinimumSpan', () => {
    expect(computePowerDomain([1000, 2000], 'fixed')).toEqual(FIXED_POWER_DOMAIN)
    const rel = computePowerDomain([235, 240], 'relative')
    expect(rel.maxW - rel.minW).toBeGreaterThanOrEqual(500)
    expect(rel.minW).toBeGreaterThanOrEqual(0)
    expect(powerRampHex(null, FIXED_POWER_DOMAIN)).toBe(POWER_NO_DATA_HEX)
    expect(powerRampHex(9000, FIXED_POWER_DOMAIN)).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('test_roomPowerRollups_groupsByLocationAndFormatsKw', () => {
    const site = aggregateSitePowerTelemetry({
      site: 'dc1',
      pdus: [
        { pduName: 'pdu401', rackName: 'cabinet_1', pduPair: 1, side: 'A', activePowerW: 3000, apparentPowerVA: null, currentA: null, voltageV: null, powerFactor: null, breakers: [], active: true },
        { pduName: 'pdu402', rackName: 'cabinet_1', pduPair: 1, side: 'B', activePowerW: 3000, apparentPowerVA: null, currentA: null, voltageV: null, powerFactor: null, breakers: [], active: true },
      ],
      devices: [],
    })
    const rooms = roomPowerRollups(
      [
        { id: 'r1', name: 'cabinet_1', location: 'hall_2' },
        { id: 'r2', name: 'cabinet_25', location: 'hall_2' },
        { id: 'r3', name: 'cabinet_33', location: 'hall_4' },
      ],
      site,
    )
    expect(rooms[0]).toMatchObject({ roomName: 'hall_2', totalPowerW: 6000, monitoredRacks: 1, totalRacks: 2 })
    expect(formatKwCompact(6773.6)).toBe('6.77 kW')
    expect(formatKwCompact(238.6)).toBe('239 W')
  })

  it('test_roomPowerRollups_zeroWattTrippedBreakerRack_keepsTripCountAndSignal', () => {
    const site = aggregateSitePowerTelemetry({
      site: 'dc1',
      pdus: [
        {
          pduName: 'pdu401',
          rackName: 'cabinet_1',
          pduPair: 1,
          side: 'A',
          activePowerW: 0,
          apparentPowerVA: 0,
          currentA: 0,
          voltageV: 229,
          powerFactor: 0,
          breakers: [{ label: 'C1', currentA: 0, tripped: true }],
          active: true,
        },
      ],
      devices: [],
    })
    expect(hasRackPowerSignal(site.racks['cabinet_1'])).toBe(true)
    expect(hasRackPowerSignal(undefined)).toBe(false)
    const rooms = roomPowerRollups([{ id: 'r1', name: 'cabinet_1', location: 'hall_2' }], site)
    expect(rooms[0]).toMatchObject({
      roomName: 'hall_2',
      totalPowerW: 0,
      monitoredRacks: 1,
      breakerTrippedCount: 1,
    })
  })

  it('test_deviceBestLivePower_priorityOrder_prefersPromThenGnmiThenRated', () => {
    const site = aggregateSitePowerTelemetry({
      site: 'dc1',
      pdus: [],
      devices: [{ deviceName: 'lf401', source: 'netstatex', totalPowerW: 160, capacityW: null, psus: [] }],
    })
    expect(deviceBestLivePower('lf401', site, null, 300)).toMatchObject({ watts: 160, source: 'prom-netstatex' })
    expect(
      deviceBestLivePower(
        'other',
        site,
        {
          totalPowerW: 410,
          powerCapacityW: 800,
          maxTempC: 40,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [],
          fans: [],
          tempSensors: [],
          stale: false,
        },
        300,
      ),
    ).toMatchObject({ watts: 410, source: 'gnmi', capacityW: 800 })
    expect(deviceBestLivePower('unmonitored', site, null, 300)).toMatchObject({ watts: 300, source: 'rated' })
    expect(deviceBestLivePower('unmonitored', site, null, null)).toMatchObject({ watts: null, source: 'none' })
  })

  it('test_deviceBestLivePower_gnmiHardwareWithOmittedPsus_returnsEmptyPsusWithoutThrowing', () => {
    const summaryHw = {
      totalPowerW: 315.4,
      powerCapacityW: 800,
      maxTempC: 42,
      psuFaultCount: 0,
      fanFaultCount: 0,
      tempAlarmCount: 0,
      stale: false,
    } as never
    expect(deviceBestLivePower('lf999', null, summaryHw, 300)).toEqual({
      watts: 315.4,
      source: 'gnmi',
      capacityW: 800,
      psus: [],
    })
  })
})
