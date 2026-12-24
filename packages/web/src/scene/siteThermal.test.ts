import { describe, expect, it } from 'vitest'
import type { RackThermalSummary, ThermalCorridor, ThermalHotZone } from '@net3d/shared'
import {
  describeHotZone,
  formatRackThermalTooltip,
  formatThermalMargin,
  isSiteLensButtonActive,
  isSiteThermalActive,
  resolveSiteRackColor,
  shouldDimSiteLinkForLens,
} from '../lib/siteHall'
import { theme } from '../theme'

describe('site thermal lens helpers', () => {
  it('test_isSiteThermalActive_gatesOnEditModeAndTelemetry_returnsExpected', () => {
    expect(isSiteThermalActive({ siteLens: 'thermal', colorMode: 'none', editModeActive: false, telemetryAvailable: true })).toBe(true)
    expect(isSiteThermalActive({ siteLens: 'all', colorMode: 'thermal', editModeActive: false, telemetryAvailable: true })).toBe(true)
    expect(isSiteThermalActive({ siteLens: 'thermal', colorMode: 'none', editModeActive: true, telemetryAvailable: true })).toBe(false)
    expect(isSiteThermalActive({ siteLens: 'thermal', colorMode: 'none', editModeActive: false, telemetryAvailable: false })).toBe(false)
    expect(isSiteThermalActive({ siteLens: 'all', colorMode: 'none', editModeActive: false, telemetryAvailable: true })).toBe(false)
  })

  it('test_shouldDimSiteLinkForLens_thermalDimsHealthyButNeverHidesAlertsOrHover', () => {
    expect(shouldDimSiteLinkForLens('thermal', { highlighted: false, alerting: false, kind: 'internal' })).toBe(true)
    expect(shouldDimSiteLinkForLens('thermal', { highlighted: false, alerting: false, kind: 'dc' })).toBe(true)
    expect(shouldDimSiteLinkForLens('thermal', { highlighted: false, alerting: false, kind: 'bgp' })).toBe(true)
    expect(shouldDimSiteLinkForLens('thermal', { highlighted: true, alerting: false, kind: 'internal' })).toBe(false)
    expect(shouldDimSiteLinkForLens('thermal', { highlighted: false, alerting: true, kind: 'internal' })).toBe(false)
    expect(shouldDimSiteLinkForLens('thermal', { highlighted: false, alerting: true, kind: 'dc' })).toBe(false)
    expect(shouldDimSiteLinkForLens('dc', { touchesBorder: false, highlighted: false, alerting: false, kind: 'internal' })).toBe(true)
    expect(shouldDimSiteLinkForLens('dc', { touchesBorder: true, highlighted: false, alerting: false, kind: 'internal' })).toBe(false)
    expect(shouldDimSiteLinkForLens('dc', { highlighted: false, alerting: false, kind: 'dc' })).toBe(false)
    expect(shouldDimSiteLinkForLens('all', { highlighted: false, alerting: false, kind: 'internal' })).toBe(false)
  })

  it('test_resolveSiteRackColor_focusedThermalZone_keepsThermalColorAndDimsOthers', () => {
    const heat = new Map([
      ['hot-1', '#dc2626'],
      ['cool-1', '#38bdf8'],
    ])
    // Focused hot-zone rack MUST keep its crimson thermal color, NOT turn cool steel-blue rackHover
    expect(
      resolveSiteRackColor({
        rackId: 'hot-1',
        hoveredRackId: null,
        focusedRackIds: new Set(['hot-1']),
        powerChainRackIds: null,
        dimByLens: false,
        heatColorByRack: heat,
        highlightActive: false,
        matchedRackIds: new Set(),
        hasDcLink: false,
      }),
    ).toBe('#dc2626')
    // Non-focused rack dims cleanly
    expect(
      resolveSiteRackColor({
        rackId: 'cool-1',
        hoveredRackId: null,
        focusedRackIds: new Set(['hot-1']),
        powerChainRackIds: null,
        dimByLens: false,
        heatColorByRack: heat,
        highlightActive: false,
        matchedRackIds: new Set(),
        hasDcLink: false,
      }),
    ).toBe(theme.scene.rackDimmed)
    // Link focus without heatColorByRack still uses rackHover highlight
    expect(
      resolveSiteRackColor({
        rackId: 'hot-1',
        hoveredRackId: null,
        focusedRackIds: new Set(['hot-1']),
        powerChainRackIds: null,
        dimByLens: false,
        heatColorByRack: null,
        highlightActive: false,
        matchedRackIds: new Set(),
        hasDcLink: false,
      }),
    ).toBe(theme.scene.rackHover)
  })

  it('test_isSiteLensButtonActive_onlyLightsUpThermalWhenThermalActive', () => {
    // When activated via colorMode='thermal' while siteLens='all', ONLY Thermal button is active
    expect(isSiteLensButtonActive('thermal', 'all', true)).toBe(true)
    expect(isSiteLensButtonActive('all', 'all', true)).toBe(false)
    expect(isSiteLensButtonActive('dc', 'dc', true)).toBe(false)
    expect(isSiteLensButtonActive('all', 'all', false)).toBe(true)
    expect(isSiteLensButtonActive('thermal', 'all', false)).toBe(false)
  })

  it('test_formatRackThermalTooltip_usesFilteredPeakAndHandlesUndefined_noSentinelLeak', () => {
    expect(formatRackThermalTooltip(undefined, undefined)).toBeNull()
    expect(
      formatRackThermalTooltip(
        { totalPowerW: 0, livePowerDeviceCount: 0, maxTempC: 0, faultCount: 0, faultReasons: [] },
        { ambientTempC: null, ambientSource: 'none', peakTempC: null, tightest: null, deltaTempC: null, sensorDeviceCount: 0, staleDeviceCount: 0, alarmCount: 0, devices: [] },
      ),
    ).toBeNull()
    expect(
      formatRackThermalTooltip(
        { totalPowerW: 1200, livePowerDeviceCount: 2, maxTempC: null, faultCount: 0, faultReasons: [] },
        { ambientTempC: 24.5, ambientSource: 'inlet', peakTempC: 55.2, tightest: null, deltaTempC: 30.7, sensorDeviceCount: 2, staleDeviceCount: 0, alarmCount: 0, devices: [] },
      ),
    ).toBe('1.2 kW (2 live) · ambient 24.5°C (inlet) · peak 55.2°C')
  })

  it('test_formatRackThermalTooltip_tightestSensor_namesDeviceSensorAndLimit', () => {
    const base: RackThermalSummary = {
      ambientTempC: null, ambientSource: 'none', peakTempC: 85.6, tightest: null, deltaTempC: null,
      sensorDeviceCount: 1, staleDeviceCount: 0, alarmCount: 0, devices: [],
    }
    const tightest = { deviceName: 'leaf-a', label: 'Cpu temp sensor', tempC: 85.6, limitC: 90 }
    expect(formatRackThermalTooltip(undefined, { ...base, tightest })).toBe('closest to limit leaf-a Cpu temp sensor 85.6°C (limit 90°C)')
    expect(formatRackThermalTooltip(undefined, { ...base, tightest: { ...tightest, limitC: null } })).toBe('closest to limit leaf-a Cpu temp sensor 85.6°C (no device limit)')
    expect(formatRackThermalTooltip(undefined, base)).toBe('peak 85.6°C')
  })

  it('test_formatThermalMargin_belowAtAndOver_returnsWords', () => {
    expect(formatThermalMargin(0)).toBe('limit')
    expect(formatThermalMargin(-0.4)).toBe('limit')
    expect(formatThermalMargin(-12.4)).toBe('12° below')
    expect(formatThermalMargin(1.6)).toBe('2° over')
    expect(formatThermalMargin(-40)).toBe('40° below')
  })
})

describe('describeHotZone', () => {
  const zone = (o: Partial<ThermalHotZone> = {}): ThermalHotZone => ({
    id: 'hz:c1:r1', label: 'Hall A · R1', cageId: 'c1', cageName: 'Hall A', aisleName: null, corridorId: null,
    centroid: [0, 0], pinHeight: 3, peakTempC: -4.4, avgTempC: -5, rackIds: ['r1'], rackCount: 1,
    peakRackId: 'r1', peakRackName: 'R1', tightest: null, severity: 'warn', color: '#f97316', ...o,
  })
  const tightest = { deviceName: 'leaf-a', label: 'Cpu temp sensor', tempC: 85.6, limitC: 90 }
  const corridor: ThermalCorridor = {
    id: 'a1', label: 'Hall A · Cold aisle (North)', cageId: 'c1', tempC: 27.4, minC: 24, maxC: 39,
    rackCount: 4, totalRacks: 4, color: '#a3e635',
  }

  it('test_describeHotZone_chipWithLimit_namesDeviceSensorAndLimit', () => {
    expect(describeHotZone(zone({ tightest }), 'peak', [])).toEqual({
      title: 'leaf-a Cpu temp sensor', value: '85.6°C', detail: 'limit 90°C · rack R1',
    })
    expect(describeHotZone(zone({ tightest, rackCount: 3 }), 'peak', []).detail).toBe('limit 90°C · rack R1 · 3 racks near limit')
  })

  it('test_describeHotZone_chipWithoutLimit_saysNoDeviceLimit', () => {
    expect(describeHotZone(zone({ tightest: { ...tightest, label: '', limitC: null }, rackCount: 2 }), 'peak', [])).toEqual({
      title: 'leaf-a', value: '85.6°C', detail: 'no device limit · rack R1 · 2 racks near limit',
    })
  })

  it('test_describeHotZone_chipRelativeScale_doesNotClaimRacksAreNearLimit', () => {
    const z = zone({ tightest: { ...tightest, tempC: 61, limitC: 100 }, rackCount: 2 })
    expect(describeHotZone(z, 'peak', [], 'relative').detail).toBe('limit 100°C · rack R1 · 2 racks in this zone')
  })

  it('test_describeHotZone_chipModeWithoutSensor_fallsBackToZoneLabelAndMargin', () => {
    expect(describeHotZone(zone(), 'peak', [])).toEqual({ title: 'Hall A · R1', value: '4° below', detail: 'rack R1' })
  })

  it('test_describeHotZone_ambientInCorridor_showsCorridorMedian', () => {
    const z = zone({ peakTempC: 39, avgTempC: 31.2, rackCount: 3, corridorId: 'a1', tightest })
    expect(describeHotZone(z, 'ambient', [corridor])).toEqual({
      title: 'rack R1 intake', value: '39.0°C', detail: 'Hall A · Cold aisle (North) 27.4°C median · 3 warm racks',
    })
    expect(describeHotZone({ ...z, rackCount: 1 }, 'ambient', [corridor]).detail).toBe('Hall A · Cold aisle (North) 27.4°C median · 1 warm rack')
  })

  it('test_describeHotZone_ambientWithoutCorridor_showsZoneLabelAndAverage', () => {
    const z = zone({ label: 'Hall A (West)', peakTempC: 39, avgTempC: 31.2, rackCount: 3, corridorId: 'hot-aisle' })
    expect(describeHotZone(z, 'ambient', [corridor])).toEqual({
      title: 'rack R1 intake', value: '39.0°C', detail: 'Hall A (West) · 3 racks · avg 31.2°C',
    })
    expect(describeHotZone({ ...z, rackCount: 1 }, 'ambient', []).detail).toBe('Hall A (West) · 1 rack · avg 31.2°C')
  })
})
