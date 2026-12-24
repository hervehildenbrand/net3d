import { describe, expect, it } from 'vitest'
import {
  THERMAL_NO_DATA_HEX,
  buildSiteThermalModel,
  buildThermalPlumes,
  computeColdCorridors,
  computeRackThermal,
  detectThermalHotZones,
  PEAK_GENERIC_LIMIT_C,
  deviceAmbientTemp,
  deviceTightestTemp,
  evaluateThermalField,
  isValidTempC,
  partitionThermalCages,
  rackIntakeAnchor,
  rackThermalValue,
  renderRadialGlowRgba,
  renderThermalFieldRgba,
  renderUnmonitoredHatchRgba,
  tempMarginC,
  thermalDomain,
  thermalFloorY,
  thermalRampHex,
  thermalRampRgb,
  type RackThermalSummary,
  type ThermalSamplePoint,
} from '../src/thermal'
import type { DeviceHardwareSummary, SiteDevicesTelemetry } from '../src/devicehealth'
import type { RackPlacement } from '../src/layout'
import type { LayoutRoom } from '../src/sitelayout'

function hw(overrides: Partial<DeviceHardwareSummary> = {}): DeviceHardwareSummary {
  return {
    totalPowerW: null,
    powerCapacityW: null,
    maxTempC: null,
    psuFaultCount: 0,
    fanFaultCount: 0,
    tempAlarmCount: 0,
    psus: [],
    fans: [],
    tempSensors: [],
    stale: false,
    ...overrides,
  }
}

const sensor = (name: string, instantC: number) => ({ name, instantC, alarm: false })
const lim = (name: string, description: string, instantC: number, highWarnC?: number, highAlarmC?: number) =>
  ({ name, description, instantC, alarm: false, ...(highWarnC !== undefined ? { highWarnC } : {}), ...(highAlarmC !== undefined ? { highAlarmC } : {}) })

describe('thermal sensor extraction and ramp', () => {
  it('test_isValidTempC_filtersSentinelsAndNonFinite_returnsExpected', () => {
    expect(isValidTempC(24.5)).toBe(true)
    expect(isValidTempC(5)).toBe(true)
    expect(isValidTempC(125)).toBe(true)
    expect(isValidTempC(0)).toBe(false)
    expect(isValidTempC(-40)).toBe(false)
    expect(isValidTempC(140)).toBe(false)
    expect(isValidTempC(Number.NaN)).toBe(false)
    expect(isValidTempC(null)).toBe(false)
  })

  it('test_deviceAmbientTemp_namedInletPreferredOverMinAndExhaust_returnsMedianInlet', () => {
    const res = deviceAmbientTemp(
      hw({
        maxTempC: 68,
        tempSensors: [
          { name: 'CHASSIS0:CB0:INLET-0', instantC: 22, alarm: false },
          { name: 'CHASSIS0:CB0:INLET-1', instantC: 24, alarm: false },
          { name: 'CHASSIS0:CB0:TEMP_SENSOR_EXHAUST', instantC: 44, alarm: false },
          { name: 'CHASSIS0:CB0:TEMP_SENSOR_LEFT_0', instantC: 19, alarm: false },
        ],
      }),
    )
    expect(res).toEqual({ tempC: 23, source: 'inlet' })
  })

  it('test_deviceAmbientTemp_oddNamedInlets_returnsMiddleValue', () => {
    const res = deviceAmbientTemp(
      hw({
        tempSensors: [
          { name: 'Front Inlet 1', instantC: 21, alarm: false },
          { name: 'Front Inlet 2', instantC: 25, alarm: false },
          { name: 'Front Inlet 3', instantC: 23, alarm: false },
        ],
      }),
    )
    expect(res).toEqual({ tempC: 23, source: 'inlet' })
  })

  it('test_deviceAmbientTemp_numericSensorsAndStaleOrEmpty_fallsBackOrReturnsNull', () => {
    const arista = deviceAmbientTemp(
      hw({
        maxTempC: 77.5,
        tempSensors: [
          { name: 'TempSensor0', instantC: 0, alarm: false }, // sentinel ignored
          { name: 'TempSensorP1/1', instantC: 24.1, alarm: false },
          { name: 'TempSensor1', instantC: 59.5, alarm: false },
          { name: 'TempSensor8', instantC: 77.5, alarm: false },
        ],
      }),
    )
    expect(arista).toEqual({ tempC: 24.1, source: 'min-sensor' })
    expect(deviceAmbientTemp(hw({ maxTempC: 65, tempSensors: [] }))).toBeNull()
    expect(
      deviceAmbientTemp(hw({ stale: true, tempSensors: [{ name: 'TempSensor1', instantC: 25, alarm: false }] })),
    ).toBeNull()
    expect(deviceAmbientTemp(null)).toBeNull()
  })

  // Readings taken from rom-core-1 (PTX10001-36MR): its "inlet"-named sensors are internal board sensors.
  const ptxSensors = [
    { name: 'CHASSIS0:FPC0:XCVR-0/1/8', instantC: 23, alarm: false },
    { name: 'CHASSIS0:PSM0:TEMPERATURE', instantC: 33, alarm: false },
    { name: 'CHASSIS0:CB0:TEMP_SENSOR_PSM_INLET', instantC: 42, alarm: false },
    { name: 'CHASSIS0:CB0:INLET-1', instantC: 59, alarm: false },
    { name: 'CHASSIS0:CB0:TEMP_SENSOR_EXHAUST', instantC: 75, alarm: false },
    { name: 'CHASSIS0:SIB0:ASIC_TEMP_ZF0', instantC: 90, alarm: false },
  ]

  it('test_deviceAmbientTemp_inletNamedSensorsFarAboveCoolest_fallsBackToMinSensor', () => {
    expect(deviceAmbientTemp(hw({ maxTempC: 90, tempSensors: ptxSensors }))).toEqual({
      tempC: 23,
      source: 'min-sensor',
    })
  })

  it('test_deviceAmbientTemp_oneCredibleInletAmongInternalOnes_usesOnlyCredible', () => {
    const res = deviceAmbientTemp(
      hw({
        tempSensors: [
          { name: 'XCVR-0/0/0', instantC: 22, alarm: false },
          { name: 'CB0 Front Inlet', instantC: 24, alarm: false },
          { name: 'CB0 PSM Inlet', instantC: 42, alarm: false },
        ],
      }),
    )
    expect(res).toEqual({ tempC: 24, source: 'inlet' })
  })

  it('test_deviceAmbientTemp_hotRoomInletIsCoolestSensor_stillReported', () => {
    const res = deviceAmbientTemp(
      hw({
        tempSensors: [
          { name: 'CB 0 Top Left Inlet Sensor', instantC: 41, alarm: false },
          { name: 'PEM 0', instantC: 44, alarm: false },
          { name: 'FPC 0 EA0 Chip', instantC: 85, alarm: false },
        ],
      }),
    )
    expect(res).toEqual({ tempC: 41, source: 'inlet' })
  })

  it('test_deviceAmbientTemp_loneUnnamedSensor_returnsNull', () => {
    // MX204 over gNMI exposes only its routing-engine board sensor.
    expect(
      deviceAmbientTemp(hw({ maxTempC: 42, tempSensors: [{ name: 'Routing Engine0', instantC: 42, alarm: null }] })),
    ).toBeNull()
  })

  it('test_deviceAmbientTemp_storageSensorCoolerThanAir_ignoresStorage', () => {
    const r = deviceAmbientTemp(hw({ tempSensors: [
      { name: 'TempSensor20', description: 'SATA flash', instantC: 16, alarm: false },
      { name: 'TempSensor3', description: 'Back-panel temp sensor', instantC: 21, alarm: false },
      { name: 'TempSensor1', description: 'Cpu temp sensor', instantC: 40, alarm: false },
    ] }))
    expect(r).toEqual({ tempC: 21, source: 'min-sensor' })
  })

  it('test_deviceAmbientTemp_storagePlusOneOtherSensor_returnsNull', () => {
    const r = deviceAmbientTemp(hw({ tempSensors: [
      { name: 'RE0:SSD', instantC: 16, alarm: false },
      { name: 'Routing Engine0', instantC: 42, alarm: false },
    ] }))
    expect(r).toBeNull()
  })

  it('test_deviceTightestTemp_severalLimitedSensors_returnsSmallestMargin', () => {
    const r = deviceTightestTemp(hw({ tempSensors: [
      lim('TempSensor9', 'SwitchAsic center sensor', 60, 100, 110),
      lim('TempSensor1', 'Cpu temp sensor', 85.6, 90, 95),
      lim('TempSensor3', 'Front air temp sensor', 55.7, 63, 73),
    ] }))
    expect(r).toEqual({ label: 'Cpu temp sensor', tempC: 85.6, limitC: 90 })
  })

  it('test_deviceTightestTemp_hotterChipWithWiderLimit_losesToCoolerTighterSensor', () => {
    const r = deviceTightestTemp(hw({ tempSensors: [
      lim('TempSensor2', 'PhyChip', 82, 110, 125),
      lim('TempSensor3', 'Front air temp sensor', 56, 63, 73),
    ] }))
    expect(r).toEqual({ label: 'Front air temp sensor', tempC: 56, limitC: 63 })
  })

  it('test_deviceTightestTemp_alarmLimitOnly_usesAlarm', () => {
    expect(deviceTightestTemp(hw({ tempSensors: [lim('T1', 'Cpu', 70, undefined, 95)] })))
      .toEqual({ label: 'Cpu', tempC: 70, limitC: 95 })
  })

  it('test_deviceTightestTemp_noLimitsAnywhere_returnsHottestWithNullLimitAndNameAsLabel', () => {
    const r = deviceTightestTemp(hw({ tempSensors: [sensor('ASIC_TEMP_ZF0', 86), sensor('XCVR-0/2/0', 17)] }))
    expect(r).toEqual({ label: 'ASIC_TEMP_ZF0', tempC: 86, limitC: null })
  })

  it('test_deviceTightestTemp_unlimitedHotSensorBesideLimitedOne_ignoresUnlimited', () => {
    const r = deviceTightestTemp(hw({ tempSensors: [sensor('Hot', 99), lim('T1', 'Cpu', 50, 95, 115)] }))
    expect(r).toEqual({ label: 'Cpu', tempC: 50, limitC: 95 })
  })

  it('test_deviceTightestTemp_invertedOrZeroLimitsAndSentinelReadings_treatedAsUnlimitedOrSkipped', () => {
    const r = deviceTightestTemp(hw({ tempSensors: [
      lim('T1', 'Bad limits', 70, 95, 90),
      lim('T2', 'Zero limit', 60, 0),
      lim('T3', 'Sentinel', 0, 90, 95),
    ] }))
    expect(r).toEqual({ label: 'Bad limits', tempC: 70, limitC: null })
  })

  it('test_deviceTightestTemp_staleEmptyAndSummaryFallbacks_returnExpected', () => {
    expect(deviceTightestTemp(null)).toBeNull()
    expect(deviceTightestTemp(hw({ stale: true, tempSensors: [lim('T1', 'Cpu', 70, 90)] }))).toBeNull()
    expect(deviceTightestTemp(hw())).toBeNull()
    expect(deviceTightestTemp(hw({ maxTempC: 70 }))).toEqual({ label: '', tempC: 70, limitC: null })
    const pre = { label: 'Cpu temp sensor', tempC: 85.6, limitC: 90 }
    expect(deviceTightestTemp(hw({ maxTempC: 85.6, tightestTemp: pre }))).toEqual(pre)
  })

  it('test_tempMarginC_limitedAndUnlimited_returnsSignedDistance', () => {
    expect(tempMarginC({ tempC: 85.6, limitC: 90 })).toBeCloseTo(-4.4, 5)
    expect(tempMarginC({ tempC: 86, limitC: null })).toBe(1)
    expect(PEAK_GENERIC_LIMIT_C).toBe(85)
  })

  it('test_computeRackThermal_ptxAndMx204Rack_usesCoolestPtxSensorAndMaxPeak', () => {
    const tel: SiteDevicesTelemetry = {
      devices: {
        'ory-core-1': { hardware: hw({ maxTempC: 90, tempSensors: ptxSensors }) },
        'ory-edge-1': {
          hardware: hw({ maxTempC: 42, tempSensors: [{ name: 'Routing Engine0', instantC: 42, alarm: null }] }),
        },
      },
    }
    const sum = computeRackThermal([{ name: 'ory-core-1' }, { name: 'ory-edge-1' }], tel)
    expect(sum.ambientTempC).toBe(23)
    expect(sum.ambientSource).toBe('min-sensor')
    expect(sum.peakTempC).toBe(90)
    expect(sum.deltaTempC).toBe(67)
    expect(sum.sensorDeviceCount).toBe(2)
  })

  it('test_computeRackThermal_rackWithOnlySingleSensorDevice_noAmbientButKeepsPeak', () => {
    const tel: SiteDevicesTelemetry = {
      devices: {
        'ory-edge-1': {
          hardware: hw({ maxTempC: 42, tempSensors: [{ name: 'Routing Engine0', instantC: 42, alarm: null }] }),
        },
      },
    }
    const sum = computeRackThermal([{ name: 'ory-edge-1' }], tel)
    expect(sum.ambientTempC).toBeNull()
    expect(sum.ambientSource).toBe('none')
    expect(sum.peakTempC).toBe(42)
    expect(sum.sensorDeviceCount).toBe(1)
  })

  it('test_computeRackThermal_mixedSpineLeafOob_usesCoolestFreshAmbientAndMaxPeak', () => {
    const tel: SiteDevicesTelemetry = {
      devices: {
        'leaf-1': {
          hardware: hw({
            maxTempC: 46,
            tempSensors: [
              { name: 'TempSensorP1/2', instantC: 24.0, alarm: false },
              { name: 'TempSensor4', instantC: 46.0, alarm: false },
            ],
          }),
        },
        'spine-1': {
          hardware: hw({
            maxTempC: 81.4,
            tempSensors: [
              { name: 'TempSensor1/1', instantC: 24.6, alarm: false },
              { name: 'TempSensor1/9', instantC: 81.4, alarm: false },
            ],
          }),
        },
        'oob-1': {
          hardware: hw({
            maxTempC: 56,
            tempAlarmCount: 1,
            tempSensors: [{ name: 'TempSensor4', instantC: 34.2, alarm: false }],
          }),
        },
        'stale-sw': {
          hardware: hw({
            stale: true,
            maxTempC: 99,
            tempSensors: [{ name: 'TempSensor1', instantC: 10, alarm: false }],
          }),
        },
      },
    }
    const r = computeRackThermal(
      [{ name: 'leaf-1' }, { name: 'spine-1' }, { name: 'oob-1' }, { name: 'stale-sw' }, { name: 'unmonitored-srv' }],
      tel,
    )
    expect(r.ambientTempC).toBe(24.0)
    expect(r.ambientSource).toBe('min-sensor')
    expect(r.peakTempC).toBe(81.4)
    expect(r.deltaTempC).toBeCloseTo(57.4, 5)
    expect(r.sensorDeviceCount).toBe(3)
    expect(r.staleDeviceCount).toBe(1)
    expect(r.alarmCount).toBe(1)
    expect(rackThermalValue(r, 'ambient')).toBe(24.0)
    expect(rackThermalValue(r, 'peak')).toBeCloseTo(81.4 - 85, 5) // no device limit -> generic 85 °C
    expect(rackThermalValue(undefined, 'ambient')).toBeNull()
  })

  it('test_computeRackThermal_onlyMaxTempOrSensorPeakFallback_handlesPartialHardware', () => {
    const tel: SiteDevicesTelemetry = {
      devices: {
        'max-only': { hardware: hw({ maxTempC: 61.5, tempSensors: [] }) },
        'sensors-only': {
          hardware: hw({
            maxTempC: null,
            tempSensors: [
              { name: 'CHASSIS0:INLET-0', instantC: 22.5, alarm: false },
              { name: 'CHASSIS0:ASIC-0', instantC: 55.0, alarm: false },
            ],
          }),
        },
      },
    }
    const maxOnly = computeRackThermal([{ name: 'max-only' }], tel)
    expect(maxOnly.ambientTempC).toBeNull()
    expect(maxOnly.ambientSource).toBe('none')
    expect(maxOnly.peakTempC).toBe(61.5)
    expect(maxOnly.deltaTempC).toBeNull()
    expect(maxOnly.sensorDeviceCount).toBe(1)

    const sensorsOnly = computeRackThermal([{ name: 'sensors-only' }], tel)
    expect(sensorsOnly.ambientTempC).toBe(22.5)
    expect(sensorsOnly.ambientSource).toBe('inlet')
    expect(sensorsOnly.peakTempC).toBe(55.0)
    expect(sensorsOnly.deltaTempC).toBeCloseTo(32.5, 5)
  })

  it('test_computeRackThermal_tightestIsNotTheHottestChip_keepsBothValues', () => {
    const tel: SiteDevicesTelemetry = { devices: {
      'spine-a': { hardware: hw({ tempSensors: [lim('T2', 'PhyChip', 82, 110, 125), sensor('T9', 25)] }) },
      'oob-a': { hardware: hw({ tempSensors: [lim('T3', 'Front air temp sensor', 56, 63, 73), sensor('T4', 50)] }) },
    } }
    const s = computeRackThermal([{ name: 'spine-a' }, { name: 'oob-a' }], tel)
    expect(s.peakTempC).toBe(82)
    expect(s.tightest).toEqual({ deviceName: 'oob-a', label: 'Front air temp sensor', tempC: 56, limitC: 63 })
    expect(rackThermalValue(s, 'peak')).toBeCloseTo(-7, 5)
    expect(rackThermalValue({ ...s, tightest: null }, 'peak')).toBeNull()
  })

  it('test_thermalDomain_peakFixedAndRelativeWithNegativeMargins_returnsMarginBounds', () => {
    expect(thermalDomain([], 'peak', 'ashrae')).toEqual({ minC: -40, maxC: 0, warnC: -10, critC: 0 })
    const rel = thermalDomain([-35, -5], 'peak', 'relative')
    expect(rel.minC).toBe(-35)
    expect(rel.maxC).toBe(-5)
  })

  it('test_thermalDomain_ashraeAndRelativeMinSpanClamp_returnsExpectedBounds', () => {
    expect(thermalDomain([22, 34], 'ambient', 'ashrae')).toEqual({ minC: 18, maxC: 38, warnC: 27, critC: 32 })
    expect(thermalDomain([40, 80], 'peak', 'ashrae')).toEqual({ minC: -40, maxC: 0, warnC: -10, critC: 0 })
    const flat = thermalDomain([23.5, 24.2], 'ambient', 'relative')
    expect(flat.maxC - flat.minC).toBeCloseTo(4, 5)
    expect(flat.minC).toBeCloseTo(21.85, 5)
    expect(flat.warnC).toBeCloseTo(21.85 + 4 * 0.65, 5)
    expect(flat.critC).toBeCloseTo(21.85 + 4 * 0.85, 5)
    const wide = thermalDomain([20, 36], 'ambient', 'relative')
    expect(wide.minC).toBe(20)
    expect(wide.maxC).toBe(36)
    expect(wide.warnC).toBeCloseTo(20 + 16 * 0.65, 5)
    expect(wide.critC).toBeCloseTo(20 + 16 * 0.85, 5)
    expect(thermalDomain([], 'ambient', 'relative')).toEqual({ minC: 18, maxC: 38, warnC: 27, critC: 32 })
    expect(thermalDomain([], 'peak', 'relative')).toEqual({ minC: -40, maxC: 0, warnC: -10, critC: 0 })
  })

  it('test_thermalRampHexAndRgb_endpointsMidpointAndNoData_returnPinnedColors', () => {
    const dom = { minC: 18, maxC: 38, warnC: 27, critC: 32 }
    expect(thermalRampRgb(18, dom)).toEqual([56, 189, 248])
    expect(thermalRampRgb(10, dom)).toEqual([56, 189, 248])
    expect(thermalRampRgb(38, dom)).toEqual([220, 38, 38])
    expect(thermalRampRgb(50, dom)).toEqual([220, 38, 38])
    expect(thermalRampRgb(23, dom)).toEqual([45, 212, 191]) // t = 0.25 exact stop
    expect(thermalRampHex(18, dom)).toBe('#38bdf8')
    expect(thermalRampHex(38, dom)).toBe('#dc2626')
    expect(thermalRampHex(null, dom)).toBe(THERMAL_NO_DATA_HEX)
    expect(thermalRampHex(Number.NaN, dom)).toBe(THERMAL_NO_DATA_HEX)
  })
})

function placement(overrides: Partial<RackPlacement> & { rackId: string; name: string; x: number; z: number }): RackPlacement {
  return {
    width: 0.72,
    depth: 1.05,
    height: 2.05,
    rotationDeg: 0,
    location: 'Hall A',
    ...overrides,
  }
}

function rackSum(ambientTempC: number | null, peakTempC: number | null = ambientTempC !== null ? ambientTempC + 20 : null): RackThermalSummary {
  return {
    ambientTempC,
    ambientSource: ambientTempC !== null ? 'min-sensor' : 'none',
    peakTempC,
    tightest: null,
    deltaTempC: ambientTempC !== null && peakTempC !== null ? Math.max(0, peakTempC - ambientTempC) : null,
    sensorDeviceCount: ambientTempC !== null || peakTempC !== null ? 1 : 0,
    staleDeviceCount: 0,
    alarmCount: 0,
    devices: [],
  }
}

describe('thermal spatial fields, plumes, and hot zones', () => {
  it('test_thermalFloorY_scalesAboveSavedRooms_avoidsZFighting', () => {
    expect(thermalFloorY(0)).toBeGreaterThanOrEqual(0.024)
    expect(thermalFloorY(6)).toBeGreaterThan(0.008 + 6 * 0.004)
  })

  it('test_rackIntakeAnchor_shiftsAmbientTowardFrontFace_leavesPeakCentered', () => {
    expect(rackIntakeAnchor(placement({ rackId: 'r0', name: 'R0', x: 2, z: 3, rotationDeg: 0 }), 'ambient')).toEqual({ x: 2, z: 3.25 })
    expect(rackIntakeAnchor(placement({ rackId: 'r1', name: 'R1', x: 2, z: 3, rotationDeg: 90 }), 'ambient')).toEqual({ x: 2.25, z: 3 })
    expect(rackIntakeAnchor(placement({ rackId: 'r2', name: 'R2', x: 2, z: 3, rotationDeg: 180 }), 'ambient')).toEqual({ x: 2, z: 2.75 })
    expect(rackIntakeAnchor(placement({ rackId: 'r3', name: 'R3', x: 2, z: 3, rotationDeg: 270 }), 'ambient')).toEqual({ x: 1.75, z: 3 })
    expect(rackIntakeAnchor(placement({ rackId: 'r4', name: 'R4', x: 2, z: 3, rotationDeg: 180 }), 'peak')).toEqual({ x: 2, z: 3 })
  })

  it('test_partitionThermalCages_twoCagesWithOneUnmonitored_isolatesSamplesAndPreservesAisles', () => {
    const rooms: LayoutRoom[] = [
      { id: 'cA', name: 'Hall A', bounds: { x: -4, z: 0, width: 10, depth: 8 } },
      { id: 'a1', name: 'Cold aisle', bounds: { x: -4, z: 1.8, width: 8, depth: 1.3 } },
      { id: 'cB', name: 'Hall B', bounds: { x: 6, z: 0, width: 6, depth: 5 } },
      { id: 'a2', name: 'Cold aisle', bounds: { x: 6, z: 0, width: 4.5, depth: 1.3 } },
    ]
    const placements = [
      placement({ rackId: 'a-1', name: 'A1', x: -5, z: 0.7 }),
      placement({ rackId: 'a-2', name: 'A2', x: -3, z: 2.9, rotationDeg: 180 }),
      placement({ rackId: 'b-1', name: 'B1', x: 6, z: -1.4 }),
      placement({ rackId: 'b-2', name: 'B2', x: 6, z: 1.4, rotationDeg: 180 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['a-1', rackSum(24)],
      ['a-2', rackSum(36)],
      ['b-1', rackSum(null)],
      ['b-2', rackSum(null)],
    ])
    const { cages, aisles } = partitionThermalCages(placements, rooms, byId, 'ambient')
    expect(aisles.map((a) => a.id)).toEqual(['a1', 'a2'])
    expect(cages).toHaveLength(2)
    const hallA = cages.find((c) => c.id === 'cA')!
    const hallB = cages.find((c) => c.id === 'cB')!
    expect(hallA.monitoredRacks).toBe(2)
    expect(hallA.unmonitored).toBe(false)
    expect(hallA.minTempC).toBe(24)
    expect(hallA.maxTempC).toBe(36)
    expect(hallA.avgTempC).toBe(30)
    expect(hallB.monitoredRacks).toBe(0)
    expect(hallB.unmonitored).toBe(true)
    expect(hallB.samples).toEqual([])
    expect(hallB.avgTempC).toBeNull()
  })

  it('test_partitionThermalCages_noSavedRooms_autoDerivesByLocation', () => {
    const placements = [
      placement({ rackId: 'r1', name: 'R1', x: 0, z: 0, location: 'Room 1' }),
      placement({ rackId: 'r2', name: 'R2', x: 2, z: 0, location: 'Room 1' }),
      placement({ rackId: 'r3', name: 'R3', x: 8, z: 0, location: undefined }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['r1', rackSum(25)],
      ['r2', rackSum(29)],
      ['r3', rackSum(null)],
    ])
    const { cages, aisles } = partitionThermalCages(placements, [], byId, 'ambient')
    expect(aisles).toEqual([])
    expect(cages).toHaveLength(2)
    const room1 = cages.find((c) => c.name === 'Room 1')!
    expect(room1.bounds.width).toBeCloseTo(2 + 0.72 + 1.1, 3)
    expect(room1.monitoredRacks).toBe(2)
    const unassigned = cages.find((c) => c.name === 'unassigned')!
    expect(unassigned.unmonitored).toBe(true)
  })

  it('test_evaluateThermalField_respectsMaxRadiusAndSingleCageSamples_noBleedOver', () => {
    const samples: ThermalSamplePoint[] = [
      { rackId: 'r1', rackName: 'R1', x: 0, z: 0, anchorX: 0, anchorZ: 0, height: 2, tempC: 36, ambientTempC: 36, peakTempC: 60, tightest: null },
    ]
    const atOrigin = evaluateThermalField(0, 0, samples)!
    expect(atOrigin.tempC).toBeCloseTo(36, 4)
    expect(atOrigin.alpha).toBe(1)
    const mid = evaluateThermalField(2.45, 0, samples)!
    expect(mid.alpha).toBeGreaterThan(0)
    expect(mid.alpha).toBeLessThan(1)
    expect(evaluateThermalField(3.5, 0, samples)).toBeNull()
    expect(evaluateThermalField(0, 0, [])).toBeNull()
  })

  it('test_renderThermalFieldRgba_and_hatchAndGlow_produceValidRgbaBuffers', () => {
    const dom = thermalDomain([], 'ambient', 'ashrae')
    const monitoredCage = {
      id: 'c1',
      name: 'Hall A',
      bounds: { x: 0, z: 0, width: 6, depth: 3 },
      totalRacks: 1,
      monitoredRacks: 1,
      unmonitored: false,
      minTempC: 34,
      maxTempC: 34,
      avgTempC: 34,
      samples: [
        { rackId: 'r1', rackName: 'R1', x: 0, z: 0, anchorX: 0, anchorZ: 0, height: 2, tempC: 34, ambientTempC: 34, peakTempC: 60, tightest: null },
      ],
    }
    const field = renderThermalFieldRgba(monitoredCage, dom, 24)
    expect(field.width).toBe(24)
    expect(field.height).toBe(12)
    expect(field.data.length).toBe(24 * 12 * 4)
    const centerIdx = (6 * 24 + 12) * 4
    expect(field.data[centerIdx + 3]).toBeGreaterThan(0)

    const emptyField = renderThermalFieldRgba({ ...monitoredCage, monitoredRacks: 0, unmonitored: true, samples: [] }, dom, 16)
    expect(emptyField.data.every((v) => v === 0)).toBe(true)

    const hatch = renderUnmonitoredHatchRgba(16, 16)
    expect(hatch.data.length).toBe(16 * 16 * 4)
    const alphas = new Set<number>()
    for (let i = 3; i < hatch.data.length; i += 4) alphas.add(hatch.data[i]!)
    expect(alphas.size).toBe(2)

    const glow = renderRadialGlowRgba(16)
    expect(glow.data.length).toBe(16 * 16 * 4)
    const midA = glow.data[(8 * 16 + 8) * 4 + 3]!
    const cornerA = glow.data[3]!
    expect(midA).toBeGreaterThan(200)
    expect(cornerA).toBe(0)
  })

  it('test_buildThermalPlumes_onlyAboveWarnThresholdAndScalesWithExcess_returnsOrderedShells', () => {
    const dom = thermalDomain([], 'ambient', 'ashrae') // warnC=27, critC=32, maxC=38
    const pls = [
      placement({ rackId: 'cool', name: 'C', x: 0, z: 0 }),
      placement({ rackId: 'warm', name: 'W', x: 2, z: 0 }),
      placement({ rackId: 'hot', name: 'H', x: 4, z: 0 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['cool', rackSum(24)],
      ['warm', rackSum(29)],
      ['hot', rackSum(38)],
    ])
    const plumes = buildThermalPlumes(pls, byId, 'ambient', dom)
    expect(plumes.map((p) => p.rackId)).toEqual(['warm', 'hot'])
    const [warm, hot] = plumes as [typeof plumes[0], typeof plumes[0]]
    expect(warm.severity).toBe('warn')
    expect(hot.severity).toBe('crit')
    expect(hot.excess).toBeGreaterThan(warm.excess)
    expect(hot.shells[2].heightY).toBeGreaterThan(warm.shells[2].heightY)
    expect(hot.shells[0].opacity).toBeGreaterThan(hot.shells[1].opacity)
    expect(hot.shells[1].opacity).toBeGreaterThan(hot.shells[2].opacity)
    expect(hot.shells[2].heightY).toBeGreaterThan(hot.shells[0].heightY)
  })

  it('test_detectThermalHotZones_clustersAcrossColdAisleAndLabelsByAisle_sortsWarmestFirst', () => {
    const dom = thermalDomain([], 'ambient', 'ashrae')
    const rooms: LayoutRoom[] = [
      { id: 'cA', name: 'Hall A', bounds: { x: -4, z: 0, width: 12, depth: 8 } },
      { id: 'aisleS', name: 'Cold Aisle S', bounds: { x: -4, z: 1.85, width: 9, depth: 1.25 } },
    ]
    const pls = [
      placement({ rackId: 'r1', name: 'R1', x: -2.0, z: 0.7 }),
      placement({ rackId: 'r2', name: 'R2', x: -1.2, z: 0.7 }),
      placement({ rackId: 'r3', name: 'R3', x: -2.0, z: 3.0, rotationDeg: 180 }),
      placement({ rackId: 'r4', name: 'R4', x: -1.2, z: 3.0, rotationDeg: 180 }),
      placement({ rackId: 'rFar', name: 'R-FAR', x: -8.5, z: -2.2, rotationDeg: 180 }),
      placement({ rackId: 'rCool', name: 'R-COOL', x: -5.0, z: -2.2, rotationDeg: 180 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['r1', rackSum(29.5)],
      ['r2', rackSum(31.4)],
      ['r3', rackSum(38.0)],
      ['r4', rackSum(33.0)],
      ['rFar', rackSum(28.5)],
      ['rCool', rackSum(23.5)],
    ])
    const { cages, aisles } = partitionThermalCages(pls, rooms, byId, 'ambient')
    const zones = detectThermalHotZones(cages, aisles, dom)
    expect(zones).toHaveLength(2)
    expect(zones[0]!.severity).toBe('crit')
    expect(zones[0]!.peakTempC).toBe(38.0)
    expect(zones[0]!.rackCount).toBe(4)
    expect(zones[0]!.aisleName).toBe('Cold Aisle S')
    expect(zones[0]!.label).toContain('Cold Aisle S')
    expect(zones[0]!.label).toContain('East')
    expect(zones[1]!.severity).toBe('warn')
    expect(zones[1]!.rackCount).toBe(1)
    expect(zones[1]!.label).toContain('R-FAR')

    // All-cool hall produces zero hot zones
    const coolById = new Map(pls.map((p) => [p.rackId, rackSum(23)]))
    const cool = partitionThermalCages(pls, rooms, coolById, 'ambient')
    expect(detectThermalHotZones(cool.cages, cool.aisles, dom)).toEqual([])
  })

  it('test_buildSiteThermalModel_endToEndTwoCageSite_computesCoverageColorsPlumesAndZones', () => {
    const rooms: LayoutRoom[] = [
      { id: 'cA', name: 'Hall A', bounds: { x: -4, z: 0, width: 10, depth: 8 } },
      { id: 'aisleS', name: 'Cold Aisle S', bounds: { x: -4, z: 1.85, width: 8, depth: 1.25 } },
      { id: 'cB', name: 'Hall B', bounds: { x: 6, z: 0, width: 6, depth: 5 } },
    ]
    const racks = [
      { id: 'a1', name: 'A-01', devices: [{ name: 'sw-a1' }] },
      { id: 'a2', name: 'A-02', devices: [{ name: 'sw-a2' }] },
      { id: 'b1', name: 'B-01', devices: [{ name: 'srv-b1' }] },
    ]
    const placements = [
      placement({ rackId: 'a1', name: 'A-01', x: -3, z: 3.0, rotationDeg: 180 }),
      placement({ rackId: 'a2', name: 'A-02', x: -5, z: -2.0, rotationDeg: 180 }),
      placement({ rackId: 'b1', name: 'B-01', x: 6, z: 0 }),
    ]
    const tel: SiteDevicesTelemetry = {
      devices: {
        'sw-a1': { hardware: hw({ maxTempC: 84, tempSensors: [sensor('TempSensor1', 37.5), sensor('TempSensor2', 84)] }) },
        'sw-a2': { hardware: hw({ maxTempC: 80, tempSensors: [sensor('TempSensor1', 24.0), sensor('TempSensor2', 80)] }) },
      },
    }
    const model = buildSiteThermalModel({
      racks,
      placements,
      savedRooms: rooms,
      deviceTelemetry: tel,
      metric: 'ambient',
      scale: 'ashrae',
    })
    expect(model.totalRacks).toBe(3)
    expect(model.monitoredRacks).toBe(2)
    expect(model.unmonitoredCageCount).toBe(1)
    expect(model.rackColorById.get('b1')).toBe(THERMAL_NO_DATA_HEX)
    expect(model.rackColorById.get('a1')).not.toBe(THERMAL_NO_DATA_HEX)
    expect(model.plumes).toHaveLength(1)
    expect(model.plumes[0]!.rackId).toBe('a1')
    expect(model.hotZones).toHaveLength(1)
    expect(model.hotZones[0]!.severity).toBe('crit')
  })

  it('test_buildSiteThermalModel_peakMetric_flagsOnlyChipsNearTheirOwnLimit', () => {
    const rooms: LayoutRoom[] = [
      { id: 'cA', name: 'Hall A', bounds: { x: 0, z: 0, width: 12, depth: 6 } },
      { id: 'aisle', name: 'Cold aisle', bounds: { x: 0, z: 1.2, width: 10, depth: 1.25 } },
    ]
    const tel: SiteDevicesTelemetry = {
      devices: {
        'spine-a': { hardware: hw({ tempSensors: [lim('T1', 'PhyChip', 86, 110, 125), sensor('T9', 24)] }) },
        'leaf-a': { hardware: hw({ tempSensors: [lim('T1', 'Cpu temp sensor', 85.6, 90, 95), sensor('T9', 24)] }) },
        'router-a': { hardware: hw({ tempSensors: [sensor('ASIC_TEMP_ZF0', 86), sensor('XCVR-0', 24)] }) },
      },
    }
    const model = buildSiteThermalModel({
      racks: [
        { id: 'r1', name: 'R1', devices: [{ name: 'spine-a' }] },
        { id: 'r2', name: 'R2', devices: [{ name: 'leaf-a' }] },
        { id: 'r3', name: 'R3', devices: [{ name: 'router-a' }] },
      ],
      placements: [
        placement({ rackId: 'r1', name: 'R1', x: -3, z: 0 }),
        placement({ rackId: 'r2', name: 'R2', x: 0, z: 0 }),
        placement({ rackId: 'r3', name: 'R3', x: 3, z: 0 }),
      ],
      savedRooms: rooms,
      deviceTelemetry: tel,
      metric: 'peak',
      scale: 'ashrae',
    })
    expect(model.monitoredRacks).toBe(3)
    expect(model.plumes.map((p) => [p.rackId, p.severity])).toEqual([['r2', 'warn'], ['r3', 'crit']])
    expect(model.hotZones.map((z) => z.peakRackName)).toEqual(['R3', 'R2'])
    for (const z of model.hotZones) {
      expect(z.aisleName).toBeNull()
      expect(z.label).not.toContain('Cold aisle')
    }
    expect(model.hotZones[0]!.tightest).toEqual({ deviceName: 'router-a', label: 'ASIC_TEMP_ZF0', tempC: 86, limitC: null })
    expect(model.hotZones[1]!.tightest).toEqual({ deviceName: 'leaf-a', label: 'Cpu temp sensor', tempC: 85.6, limitC: 90 })
    expect(model.rackColorById.get('r1')).not.toBe('#dc2626')
    expect(model.rackColorById.get('r3')).toBe('#dc2626')
  })

  it('test_computeColdCorridors_twoSameNamedAislesInOneCage_returnsMedianRangeAndCompassLabels', () => {
    const rooms: LayoutRoom[] = [
      { id: 'cE', name: 'Hall E', bounds: { x: -4.4, z: 0, width: 10.33, depth: 8.76 } },
      { id: 'aS', name: 'Cold aisle', bounds: { x: -4.4, z: 1.9, width: 9.03, depth: 1.26 } },
      { id: 'aN', name: 'Cold aisle', bounds: { x: -4.4, z: -3.1, width: 9.03, depth: 1.26 } },
    ]
    const pls = [
      placement({ rackId: 'n1', name: 'N1', x: -6, z: -1.87 }),
      placement({ rackId: 'n2', name: 'N2', x: -5, z: -1.87 }),
      placement({ rackId: 'n3', name: 'N3', x: -4, z: -1.87 }),
      placement({ rackId: 'n4', name: 'N4', x: -6, z: -4.33 }),
      placement({ rackId: 's1', name: 'S1', x: -6, z: 0.67 }),
      placement({ rackId: 's2', name: 'S2', x: -5, z: 0.67 }),
      placement({ rackId: 's3', name: 'S3', x: -6, z: 3.13 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['n1', rackSum(24)],
      ['n2', rackSum(26)],
      ['n3', rackSum(38)],
      ['n4', rackSum(25)],
      ['s1', rackSum(28)],
      ['s2', rackSum(30)],
      ['s3', rackSum(null)],
    ])
    const { cages, aisles } = partitionThermalCages(pls, rooms, byId, 'ambient')
    const color = (t: number) => thermalRampHex(t, { minC: 18, maxC: 38, warnC: 27, critC: 32 })
    expect(computeColdCorridors(pls, aisles, cages, byId)).toEqual([
      { id: 'aN', label: 'Hall E · Cold aisle (North)', cageId: 'cE', tempC: 25.5, minC: 24, maxC: 38, rackCount: 4, totalRacks: 4, color: color(25.5) },
      { id: 'aS', label: 'Hall E · Cold aisle (South)', cageId: 'cE', tempC: 29, minC: 28, maxC: 30, rackCount: 2, totalRacks: 3, color: color(29) },
    ])
  })

  it('test_computeColdCorridors_hotAisleEmptyRoomCentredAisleAndNoReadings_handlesEach', () => {
    const rooms: LayoutRoom[] = [
      { id: 'cD', name: 'Hall D', bounds: { x: 0, z: 0, width: 10, depth: 8 } },
      { id: 'cold', name: 'Cold Aisle', bounds: { x: 0.2, z: 0, width: 8, depth: 1.2 } },
      { id: 'hot', name: 'Hot aisle', bounds: { x: 0, z: 2.5, width: 8, depth: 1.2 } },
      { id: 'store', name: 'Storage', bounds: { x: 0, z: -3, width: 2, depth: 1 } },
      { id: 'cF', name: 'Hall F', bounds: { x: 20, z: 0, width: 10, depth: 8 } },
      { id: 'blind', name: 'Cold aisle', bounds: { x: 20, z: 0, width: 8, depth: 1.2 } },
      { id: 'loose', name: 'Cold aisle W', bounds: { x: 40, z: 0, width: 1.2, depth: 4 } },
    ]
    const pls = [
      placement({ rackId: 'd1', name: 'D1', x: 0, z: 1.25 }),
      placement({ rackId: 'f1', name: 'F1', x: 20, z: 1.25 }),
      placement({ rackId: 'w1', name: 'W1', x: 41.2, z: 0 }),
      placement({ rackId: 'far', name: 'FAR', x: 0, z: 3.4 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['d1', rackSum(23)],
      ['f1', rackSum(null)],
      ['w1', rackSum(22)],
      ['far', rackSum(35)],
    ])
    const { cages, aisles } = partitionThermalCages(pls, rooms, byId, 'ambient')
    const corridors = computeColdCorridors(pls, aisles, cages.filter((c) => !c.id.startsWith('auto-cage:')), byId)
    expect(corridors.map((c) => [c.id, c.label, c.cageId, c.tempC, c.totalRacks])).toEqual([
      ['loose', 'Cold aisle W', null, 22, 1],
      ['cold', 'Hall D · Cold Aisle', 'cD', 23, 1],
    ])
  })

  it('test_computeColdCorridors_aisleOffsetSideways_labelsWestAndEast', () => {
    const rooms: LayoutRoom[] = [
      { id: 'c', name: 'Hall G', bounds: { x: 0, z: 0, width: 10, depth: 8 } },
      { id: 'e', name: 'Cold aisle', bounds: { x: 2.5, z: 0.6, width: 1.2, depth: 6 } },
      { id: 'w', name: 'Cold aisle', bounds: { x: -2.5, z: 0.6, width: 1.2, depth: 6 } },
    ]
    const pls = [
      placement({ rackId: 'e1', name: 'E1', x: 3.6, z: 0 }),
      placement({ rackId: 'w1', name: 'W1', x: -3.6, z: 0 }),
    ]
    const byId = new Map<string, RackThermalSummary>([['e1', rackSum(24)], ['w1', rackSum(25)]])
    const { cages, aisles } = partitionThermalCages(pls, rooms, byId, 'ambient')
    expect(computeColdCorridors(pls, aisles, cages, byId).map((c) => c.label)).toEqual([
      'Hall G · Cold aisle (East)',
      'Hall G · Cold aisle (West)',
    ])
  })

  it('test_computeColdCorridors_aislesOnTheSameSide_numbersThemInPositionOrder', () => {
    const aisle = (id: string, z: number): LayoutRoom => ({ id, name: 'Cold aisle', bounds: { x: 0, z, width: 8, depth: 1.2 } })
    const rooms: LayoutRoom[] = [
      { id: 'c', name: 'Hall H', bounds: { x: 0, z: 0, width: 10, depth: 16 } },
      aisle('n2', -2), aisle('s', 4), aisle('n1', -6),
    ]
    const pls = [-2, 4, -6].map((z, i) => placement({ rackId: `r${i}`, name: `R${i}`, x: 0, z: z + 1.2 }))
    const labels = (temps: (number | null)[]) => {
      const byId = new Map(pls.map((p, i) => [p.rackId, rackSum(temps[i]!)]))
      const { cages, aisles } = partitionThermalCages(pls, rooms, byId, 'ambient')
      return computeColdCorridors(pls, aisles, cages, byId).map((c) => [c.id, c.label])
    }
    expect(labels([23, 24, 25])).toEqual([
      ['n1', 'Hall H · Cold aisle (North) 1'],
      ['n2', 'Hall H · Cold aisle (North) 2'],
      ['s', 'Hall H · Cold aisle (South)'],
    ])
    // An aisle that loses its readings must not rename its neighbour.
    expect(labels([23, 24, null])[0]).toEqual(['n2', 'Hall H · Cold aisle (North) 2'])
  })

  it('test_buildSiteThermalModel_corridorsSameInBothMetrics_andAmbientZonesCarryCorridorId', () => {
    const build = (metric: 'ambient' | 'peak') =>
      buildSiteThermalModel({
        racks: [
          { id: 'r1', name: 'R1', devices: [{ name: 'leaf-a' }] },
          { id: 'r2', name: 'R2', devices: [{ name: 'leaf-b' }] },
        ],
        placements: [
          placement({ rackId: 'r1', name: 'R1', x: -1, z: 0 }),
          placement({ rackId: 'r2', name: 'R2', x: 3, z: 0 }),
        ],
        savedRooms: [
          { id: 'cA', name: 'Hall A', bounds: { x: 0, z: 0, width: 12, depth: 6 } },
          { id: 'aisle', name: 'Cold aisle', bounds: { x: 0, z: 1.2, width: 10, depth: 1.25 } },
        ],
        deviceTelemetry: {
          devices: {
            'leaf-a': { hardware: hw({ tempSensors: [lim('T1', 'Cpu temp sensor', 88, 90, 95), sensor('T9', 34)] }) },
            'leaf-b': { hardware: hw({ tempSensors: [lim('T1', 'Cpu temp sensor', 60, 90, 95), sensor('T9', 24)] }) },
          },
        },
        metric,
        scale: 'ashrae',
      })
    const ambient = build('ambient')
    const peak = build('peak')
    expect(ambient.corridors).toHaveLength(1)
    expect(ambient.corridors[0]).toMatchObject({ id: 'aisle', label: 'Hall A · Cold aisle (South)', tempC: 29, rackCount: 2 })
    expect(peak.corridors).toEqual(ambient.corridors)
    expect(ambient.hotZones.map((z) => z.corridorId)).toEqual(['aisle'])
    expect(peak.hotZones.map((z) => z.corridorId)).toEqual([null])
  })

  it('test_detectThermalHotZones_verticalAisleAndNonAisleMultiRackClusters_labelsSectorsCleanly', () => {
    const dom = thermalDomain([], 'ambient', 'ashrae')
    const rooms: LayoutRoom[] = [
      { id: 'tallCage', name: 'Tall Cage', bounds: { x: 0, z: 0, width: 6, depth: 12 } },
      { id: 'vAisle', name: 'Cold Aisle V', bounds: { x: 0, z: 0, width: 1.4, depth: 10 } },
    ]
    const pls = [
      placement({ rackId: 'n1', name: 'N1', x: -1.1, z: -3.5 }),
      placement({ rackId: 'n2', name: 'N2', x: 1.1, z: -3.5 }),
      placement({ rackId: 's1', name: 'S1', x: -1.1, z: 3.5 }),
      placement({ rackId: 's2', name: 'S2', x: 1.1, z: 3.5 }),
      placement({ rackId: 'c1', name: 'C1', x: -1.1, z: 0 }),
      placement({ rackId: 'c2', name: 'C2', x: 1.1, z: 0 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['n1', rackSum(33)],
      ['n2', rackSum(31)],
      ['s1', rackSum(30)],
      ['s2', rackSum(29)],
      ['c1', rackSum(28)],
      ['c2', rackSum(27.5)],
    ])
    const { cages, aisles } = partitionThermalCages(pls, rooms, byId, 'ambient')
    // Also exercise tall-aspect RGBA rendering (height > width)
    const tallRgba = renderThermalFieldRgba(cages[0]!, dom, 24)
    expect(tallRgba.height).toBe(24)
    expect(tallRgba.width).toBe(12)

    const zones = detectThermalHotZones(cages, aisles, dom)
    expect(zones.map((z) => z.label)).toEqual([
      'Cold Aisle V (North)',
      'Cold Aisle V (South)',
      'Cold Aisle V',
    ])

    // Multi-rack clusters without any aisles label by cage + West / Center
    const noAisleZones = detectThermalHotZones(
      [
        {
          id: 'wide',
          name: 'Wide Hall',
          bounds: { x: 0, z: 0, width: 12, depth: 4 },
          totalRacks: 4,
          monitoredRacks: 4,
          unmonitored: false,
          minTempC: 28,
          maxTempC: 34,
          avgTempC: 31,
          samples: [
            { rackId: 'w1', rackName: 'W1', x: -4.2, z: 0, anchorX: -4.2, anchorZ: 0, height: 2, tempC: 34, ambientTempC: 34, peakTempC: 60, tightest: null },
            { rackId: 'w2', rackName: 'W2', x: -3.4, z: 0, anchorX: -3.4, anchorZ: 0, height: 2, tempC: 32, ambientTempC: 32, peakTempC: 58, tightest: null },
            { rackId: 'm1', rackName: 'M1', x: -0.4, z: 0, anchorX: -0.4, anchorZ: 0, height: 2, tempC: 29, ambientTempC: 29, peakTempC: 50, tightest: null },
            { rackId: 'm2', rackName: 'M2', x: 0.4, z: 0, anchorX: 0.4, anchorZ: 0, height: 2, tempC: 28, ambientTempC: 28, peakTempC: 48, tightest: null },
          ],
        },
      ],
      [],
      dom,
    )
    expect(noAisleZones.map((z) => z.label)).toEqual(['Wide Hall (West)', 'Wide Hall'])
  })

  it('test_deviceAmbientTemp_and_computeRackThermal_allInvalidSentinels_ignoresDeviceCleanly', () => {
    const tel: SiteDevicesTelemetry = {
      devices: {
        'bad-sw': {
          hardware: hw({
            maxTempC: 0,
            tempSensors: [{ name: 'TempSensor1', instantC: -10, alarm: false }],
          }),
        },
      },
    }
    expect(deviceAmbientTemp(tel.devices['bad-sw']!.hardware)).toBeNull()
    const sum = computeRackThermal([{ name: 'bad-sw' }], tel)
    expect(sum.sensorDeviceCount).toBe(0)
    expect(sum.ambientTempC).toBeNull()
    expect(sum.peakTempC).toBeNull()
  })

  it('test_partitionThermalCages_nestedOuterHallWrapper_omitsZeroRackWrapperCage', () => {
    const rooms: LayoutRoom[] = [
      { id: 'outer', name: 'Outer Hall', bounds: { x: 0, z: 0, width: 20, depth: 12 } },
      { id: 'innerA', name: 'Cage A', bounds: { x: -4, z: 0, width: 8, depth: 8 } },
      { id: 'innerB', name: 'Cage B', bounds: { x: 5, z: 0, width: 6, depth: 8 } },
    ]
    const pls = [
      placement({ rackId: 'a1', name: 'A1', x: -4, z: 0 }),
      placement({ rackId: 'b1', name: 'B1', x: 5, z: 0 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['a1', rackSum(28)],
      ['b1', rackSum(null)],
    ])
    const { cages } = partitionThermalCages(pls, rooms, byId, 'ambient')
    expect(cages.map((c) => c.id)).toEqual(['innerA', 'innerB'])
    expect(cages.filter((c) => c.unmonitored).map((c) => c.id)).toEqual(['innerB'])
  })

  it('test_detectThermalHotZones_deterministicIdsStableWhenAnotherClusterCools', () => {
    const dom = thermalDomain([], 'ambient', 'ashrae')
    const rooms: LayoutRoom[] = [{ id: 'cA', name: 'Hall A', bounds: { x: 0, z: 0, width: 16, depth: 8 } }]
    const pls = [
      placement({ rackId: 'r-west', name: 'RW', x: -6, z: 0 }),
      placement({ rackId: 'r-east-1', name: 'RE1', x: 4, z: 0 }),
      placement({ rackId: 'r-east-2', name: 'RE2', x: 5, z: 0 }),
    ]
    const bothHot = partitionThermalCages(
      pls,
      rooms,
      new Map([
        ['r-west', rackSum(35)],
        ['r-east-1', rackSum(31)],
        ['r-east-2', rackSum(33)],
      ]),
      'ambient',
    )
    const zonesBefore = detectThermalHotZones(bothHot.cages, bothHot.aisles, dom)
    const eastIdBefore = zonesBefore.find((z) => z.rackIds.includes('r-east-1'))!.id

    // Now the west cluster cools below warnC on the next 15s poll
    const westCooled = partitionThermalCages(
      pls,
      rooms,
      new Map([
        ['r-west', rackSum(23)],
        ['r-east-1', rackSum(31)],
        ['r-east-2', rackSum(33)],
      ]),
      'ambient',
    )
    const zonesAfter = detectThermalHotZones(westCooled.cages, westCooled.aisles, dom)
    expect(zonesAfter).toHaveLength(1)
    expect(zonesAfter[0]!.id).toBe(eastIdBefore)
  })

  it('test_detectThermalHotZones_ignoresAisleInAdjacentCage_labelsOwnCage', () => {
    const dom = thermalDomain([], 'ambient', 'ashrae')
    const rooms: LayoutRoom[] = [
      { id: 'cA', name: 'Cage A', bounds: { x: -3.5, z: 0, width: 6, depth: 6 } },
      { id: 'cB', name: 'Cage B', bounds: { x: 3.5, z: 0, width: 6, depth: 6 } },
      // Cold aisle lives strictly inside Cage B, only 1.3m across the wall from Cage A's hot racks
      { id: 'aisleB', name: 'Cage B Cold Aisle', bounds: { x: 1.5, z: 0, width: 1.4, depth: 4 } },
    ]
    const pls = [
      placement({ rackId: 'a-edge', name: 'A-EDGE', x: -0.9, z: 0 }),
      placement({ rackId: 'a-edge2', name: 'A-EDGE2', x: -0.9, z: 1.1 }),
      placement({ rackId: 'b1', name: 'B1', x: 4, z: 0 }),
    ]
    const byId = new Map<string, RackThermalSummary>([
      ['a-edge', rackSum(34)],
      ['a-edge2', rackSum(32)],
      ['b1', rackSum(22)],
    ])
    const { cages, aisles } = partitionThermalCages(pls, rooms, byId, 'ambient')
    const zones = detectThermalHotZones(cages, aisles, dom)
    expect(zones).toHaveLength(1)
    expect(zones[0]!.aisleName).toBeNull()
    expect(zones[0]!.label).not.toContain('Cage B Cold Aisle')
    expect(zones[0]!.label).toContain('Cage A')
  })
})
