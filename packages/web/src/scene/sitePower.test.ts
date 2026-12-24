import { describe, expect, test } from 'vitest'
import type { RackLivePower } from '@net3d/shared'
import {
  formatRackPowerTooltip,
  isSiteLensButtonActive,
  isSitePowerActive,
  resolveSiteRackColor,
  shouldDimSiteLinkForLens,
} from '../lib/siteHall'
import { theme } from '../theme'

describe('site power lens helpers', () => {
  test('test_isSitePowerActive_respectsEditModeAndAvailability', () => {
    expect(
      isSitePowerActive({ siteLens: 'power', colorMode: 'none', editModeActive: false, powerTelemetryAvailable: true }),
    ).toBe(true)
    expect(
      isSitePowerActive({ siteLens: 'all', colorMode: 'livePower', editModeActive: false, powerTelemetryAvailable: true }),
    ).toBe(true)
    expect(
      isSitePowerActive({ siteLens: 'power', colorMode: 'none', editModeActive: true, powerTelemetryAvailable: true }),
    ).toBe(false)
    expect(
      isSitePowerActive({ siteLens: 'power', colorMode: 'livePower', editModeActive: false, powerTelemetryAvailable: false }),
    ).toBe(false)
  })

  test('test_isSitePowerActive_netboxOnlyInfraAndGnmiFallback_behaveCorrectly', () => {
    // NetBox-only site: Power lens activates with hasPowerInfra
    expect(
      isSitePowerActive({
        siteLens: 'power',
        colorMode: 'none',
        editModeActive: false,
        powerTelemetryAvailable: false,
        hasPowerInfra: true,
      }),
    ).toBe(true)
    // gNMI-only fallback: colorMode='livePower' without Prometheus must NOT activate site Power mode
    expect(
      isSitePowerActive({
        siteLens: 'all',
        colorMode: 'livePower',
        editModeActive: false,
        powerTelemetryAvailable: false,
        hasPowerInfra: true,
      }),
    ).toBe(false)
    // Bare site: neither Prometheus nor NetBox infra
    expect(
      isSitePowerActive({
        siteLens: 'power',
        colorMode: 'none',
        editModeActive: false,
        powerTelemetryAvailable: false,
        hasPowerInfra: false,
      }),
    ).toBe(false)
    // Edit mode always suppresses
    expect(
      isSitePowerActive({
        siteLens: 'power',
        colorMode: 'none',
        editModeActive: true,
        powerTelemetryAvailable: false,
        hasPowerInfra: true,
      }),
    ).toBe(false)
  })

  test('test_shouldDimSiteLinkForLens_powerLensDimsHealthyKeepsAlerting', () => {
    expect(shouldDimSiteLinkForLens('power', { kind: 'internal', highlighted: false, alerting: false })).toBe(true)
    expect(shouldDimSiteLinkForLens('power', { kind: 'dc', highlighted: false, alerting: false })).toBe(true)
    expect(shouldDimSiteLinkForLens('power', { kind: 'internal', highlighted: false, alerting: true })).toBe(false)
    expect(shouldDimSiteLinkForLens('power', { kind: 'bgp', highlighted: true, alerting: false })).toBe(false)
  })

  test('test_isSiteLensButtonActive_thermalAndPowerMutuallyExclusive', () => {
    expect(isSiteLensButtonActive('power', 'power', false, true)).toBe(true)
    expect(isSiteLensButtonActive('all', 'all', false, true)).toBe(false)
    expect(isSiteLensButtonActive('thermal', 'power', false, true)).toBe(false)
    expect(isSiteLensButtonActive('power', 'thermal', true, false)).toBe(false)
    expect(isSiteLensButtonActive('thermal', 'thermal', true, false)).toBe(true)
  })

  test('test_formatRackPowerTooltip_formatsPduSplitTripAndDeviceFallback', () => {
    const pduRack: RackLivePower = {
      rackName: 'cabinet_1',
      totalPowerW: 6773.6,
      apparentPowerVA: 6900,
      legAW: 3500,
      legBW: 3273.6,
      imbalance: 0.033,
      maxBreakerCurrentA: 9.2,
      breakerTripped: true,
      pduCount: 4,
      pdus: [],
      source: 'pdu',
      measuredDevicePowerW: 180,
      measuredDeviceCount: 2,
    }
    const line = formatRackPowerTooltip(pduRack)
    expect(line).toContain('6.77 kW')
    expect(line).toContain('A 52% / B 48%')
    expect(line).toContain('4 PDUs')
    expect(line).toContain('OCP TRIP')

    const devRack: RackLivePower = {
      ...pduRack,
      totalPowerW: 1600,
      legAW: 0,
      legBW: 0,
      breakerTripped: false,
      pduCount: 0,
      source: 'devices',
      measuredDevicePowerW: 1600,
      measuredDeviceCount: 2,
    }
    expect(formatRackPowerTooltip(devRack)).toBe('1.60 kW · 2 devices')
    expect(formatRackPowerTooltip(undefined)).toBeNull()

    // Tripped breaker at 0W must still show OCP TRIP alert
    const trippedZero: RackLivePower = {
      ...pduRack,
      totalPowerW: 0,
      legAW: 0,
      legBW: 0,
      breakerTripped: true,
      pduCount: 2,
    }
    expect(formatRackPowerTooltip(trippedZero)).toBe('0 W · 2 PDUs · ⚠ OCP TRIP')
  })

  test('test_resolveSiteRackColor_focusPreservesHeat', () => {
    const heat = new Map([
      ['r1', '#f97316'],
      ['r2', '#38bdf8'],
    ])
    expect(
      resolveSiteRackColor({
        rackId: 'r1',
        hoveredRackId: null,
        focusedRackIds: new Set(['r1']),
        powerChainRackIds: null,
        dimByLens: false,
        heatColorByRack: heat,
        highlightActive: false,
        matchedRackIds: new Set(),
        hasDcLink: false,
      }),
    ).toBe('#f97316')
    expect(
      resolveSiteRackColor({
        rackId: 'r2',
        hoveredRackId: null,
        focusedRackIds: new Set(['r1']),
        powerChainRackIds: null,
        dimByLens: false,
        heatColorByRack: heat,
        highlightActive: false,
        matchedRackIds: new Set(),
        hasDcLink: false,
      }),
    ).toBe(theme.scene.rackDimmed)
  })
})
