import { describe, expect, it } from 'vitest'
import {
  buildDeviceHealthAlarm,
  CLOCK_SKEW_MAP_SECONDS,
  CLOCK_SKEW_WARN_SECONDS,
  computeDeviceDrift,
  CPU_CRIT_PCT,
  CPU_WARN_PCT,
  device3dFaultCount,
  deviceDataPlaneFaultCount,
  deviceEffectivePowerW,
  deviceHaFaultCount,
  deviceHardwareFaultCount,
  formatBytesCompact,
  formatClockSkew,
  formatNtpOffset,
  formatUptimeCompact,
  hasAnyDeviceDrift,
  hasFabricCritFault,
  hasFabricFault,
  hasRedundantController,
  MEM_CRIT_PCT,
  MEM_WARN_PCT,
  PIPELINE_UTIL_CRIT_PCT,
  PIPELINE_UTIL_WARN_PCT,
  rackDeviceHealthRollup,
  rackHardwareRollup,
  rankTempSensors,
  sanitizeTempSensorThresholds,
  switchoverNotReadyModules,
  tempSensorHeadroomC,
  tempSensorSeverity,
  thermalColor,
  type DeviceBgpSummary,
  type DeviceBgpVrfSummary,
  type DeviceEvpnEsiSummary,
  type DeviceEvpnSummary,
  type DeviceForwardingSummary,
  type DeviceHardwareSummary,
  type DeviceLiveInfo,
  type DevicePipelineSummary,
  type DeviceQoSSummary,
  type DeviceVxlanSummary,
  type DeviceVxlanVniSummary,
  type SiteDevicesTelemetry,
} from '../src/devicehealth'

describe('devicehealth', () => {
  const nowMs = Date.parse('2026-11-30T12:00:00Z')

  it('test_computeDeviceDrift_matchingFactsNoDrift', () => {
    const drift = computeDeviceDrift(
      { serial: 'SN-TEST-0001', model: 'DCS-7050SX3-48YC8-R' },
      { serialNo: 'sn-test-0001', model: 'DCS-7050SX3-48YC8', description: null, bootTime: '2026-11-01T00:00:00Z' },
      nowMs,
    )
    expect(drift).toEqual({ serialMismatch: false, modelDrift: false, recentlyRebooted: false })
    expect(hasAnyDeviceDrift(drift)).toBe(false)
  })

  it('test_computeDeviceDrift_flagsSerialMismatchModelDriftAndRecentReboot', () => {
    const drift = computeDeviceDrift(
      { serial: 'SN-OLD-0001', model: 'DCS-7280SR3K' },
      { serialNo: 'SN-NEW-9999', model: 'DCS-7050SX3', description: '48x25G', bootTime: '2026-11-30T06:00:00Z' },
      nowMs,
    )
    expect(drift).toEqual({ serialMismatch: true, modelDrift: true, recentlyRebooted: true })
    expect(hasAnyDeviceDrift(drift)).toBe(true)
  })

  it('test_computeDeviceDrift_ignoresMissingSideAndAcceptsDescriptionModelMatch', () => {
    // MX204 reports model via description ("JNP204 [MX204]") with null part-no.
    const drift = computeDeviceDrift(
      { serial: null, model: 'MX204' },
      { serialNo: 'SN-MX-1', model: null, description: 'JNP204 [MX204]', bootTime: null },
      nowMs,
    )
    expect(drift).toEqual({ serialMismatch: false, modelDrift: false, recentlyRebooted: false })
  })

  it('test_computeDeviceDrift_typeNameDiffersButPartNumberMatches_noModelDrift', () => {
    // An inventory may name a type freely and keep the vendor part number in its own field.
    const drift = computeDeviceDrift(
      { model: 'leaf_48x25g', partNumber: 'DCS-7050SX3-48YC8-R' },
      { model: 'DCS-7050SX3-48YC8', description: '48x25GbE SFP + 8x100GbE QSFP Switch', bootTime: null },
      nowMs,
    )
    expect(drift.modelDrift).toBe(false)
  })

  it('test_computeDeviceDrift_neitherTypeNameNorPartNumberMatches_flagsModelDrift', () => {
    const drift = computeDeviceDrift(
      { model: 'leaf_48x10g', partNumber: 'DCS-7050SX3-48C8-R' },
      { model: 'DCS-7050SX3-48YC8', description: '48x25GbE SFP + 8x100GbE QSFP Switch', bootTime: null },
      nowMs,
    )
    expect(drift.modelDrift).toBe(true)
  })

  it('test_computeDeviceDrift_partNumberOnly_comparesAgainstPartNumber', () => {
    const live = { model: 'DCS-7050SX3-48YC8', description: null, bootTime: null }
    expect(computeDeviceDrift({ model: '', partNumber: 'DCS-7050SX3-48YC8-R' }, live, nowMs).modelDrift).toBe(false)
    expect(computeDeviceDrift({ model: '', partNumber: 'DCS-7280SR3K-48YC8-F' }, live, nowMs).modelDrift).toBe(true)
  })

  it('test_formatUptimeCompact_formatsDaysHoursAndMinutes', () => {
    expect(formatUptimeCompact('2026-11-30T11:30:00Z', nowMs)).toBe('30m')
    expect(formatUptimeCompact('2026-11-30T06:00:00Z', nowMs)).toBe('6h 0m')
    expect(formatUptimeCompact('2026-11-20T09:00:00Z', nowMs)).toBe('10d 3h')
    expect(formatUptimeCompact(null, nowMs)).toBeNull()
  })

  it('test_deviceEffectivePowerW_prefersLiveAndFallsBackToRated', () => {
    const liveHw: DeviceHardwareSummary = {
      totalPowerW: 856.6,
      powerCapacityW: 6000,
      maxTempC: 74,
      psuFaultCount: 0,
      fanFaultCount: 0,
      tempAlarmCount: 0,
      psus: [],
      fans: [],
      tempSensors: [],
      stale: false,
    }
    expect(deviceEffectivePowerW(liveHw, 1200)).toEqual({ watts: 856.6, source: 'live' })
    expect(deviceEffectivePowerW({ ...liveHw, stale: true }, 1200)).toEqual({ watts: 1200, source: 'rated' })
    expect(deviceEffectivePowerW({ ...liveHw, totalPowerW: null }, 1200)).toEqual({ watts: 1200, source: 'rated' })
    expect(deviceEffectivePowerW(undefined, undefined)).toEqual({ watts: null, source: 'none' })
  })

  it('test_rackHardwareRollup_and_thermalColor_aggregatePowerTempAndFaults', () => {
    const tel: SiteDevicesTelemetry = {
      devices: {
        'ptx-1': {
          hardware: {
            totalPowerW: 860,
            powerCapacityW: 6000,
            maxTempC: 74,
            psuFaultCount: 1,
            fanFaultCount: 0,
            tempAlarmCount: 0,
            psus: [],
            fans: [],
            tempSensors: [],
            stale: false,
          },
        },
        'mx-1': {
          hardware: {
            totalPowerW: null,
            powerCapacityW: null,
            maxTempC: 46,
            psuFaultCount: 0,
            fanFaultCount: 1,
            tempAlarmCount: 1,
            psus: [],
            fans: [],
            tempSensors: [],
            stale: false,
          },
        },
      },
    }
    expect(deviceHardwareFaultCount(tel.devices['ptx-1']!.hardware)).toBe(1)
    expect(deviceHardwareFaultCount(tel.devices['mx-1']!.hardware)).toBe(2)

    const rollup = rackHardwareRollup(
      [
        { name: 'ptx-1', specs: { powerDrawW: 1500 } },
        { name: 'mx-1', specs: { powerDrawW: 400 } },
        { name: 'srv-1', specs: { powerDrawW: 300 } },
      ],
      tel,
    )
    expect(rollup.totalPowerW).toBe(1560) // 860 live + 400 rated + 300 rated
    expect(rollup.livePowerDeviceCount).toBe(1)
    expect(rollup.maxTempC).toBe(74)
    expect(rollup.faultCount).toBe(3)
    expect(rollup.faultReasons.length).toBe(3)

    expect(thermalColor(null)).toBe('#cbd5e1')
    expect(thermalColor(22)).toBe('#3b82f6')
    expect(thermalColor(38)).toBe('#22c55e')
    expect(thermalColor(52)).toBe('#eab308')
    expect(thermalColor(68)).toBe('#f97316')
    expect(thermalColor(78)).toBe('#dc2626')
  })

  it('test_computeDeviceDrift_clockSkewThreshold_flagsOnlyAtOrAbove30s', () => {
    expect(CLOCK_SKEW_WARN_SECONDS).toBe(30)
    expect(CLOCK_SKEW_MAP_SECONDS).toBe(60)
    expect(CPU_WARN_PCT).toBe(85)
    expect(CPU_CRIT_PCT).toBe(95)
    expect(MEM_WARN_PCT).toBe(85)
    expect(MEM_CRIT_PCT).toBe(95)

    const belowWarn = computeDeviceDrift(
      { serial: 'SN-1', model: 'MX204' },
      { serialNo: 'SN-1', model: 'MX204', bootTime: '2026-11-01T00:00:00Z', clockSkewSeconds: -6.54 },
      nowMs,
    )
    expect(belowWarn).toEqual({ serialMismatch: false, modelDrift: false, recentlyRebooted: false })
    expect('clockSkew' in belowWarn).toBe(false)
    expect(hasAnyDeviceDrift(belowWarn)).toBe(false)

    const justBelow = computeDeviceDrift(
      { serial: 'SN-1', model: 'MX204' },
      { serialNo: 'SN-1', model: 'MX204', bootTime: '2026-11-01T00:00:00Z', clockSkewSeconds: 29.9 },
      nowMs,
    )
    expect('clockSkew' in justBelow).toBe(false)
    expect(hasAnyDeviceDrift(justBelow)).toBe(false)

    const atThresholdNeg = computeDeviceDrift(
      { serial: 'SN-1', model: 'MX204' },
      { serialNo: 'SN-1', model: 'MX204', bootTime: '2026-11-01T00:00:00Z', clockSkewSeconds: -30 },
      nowMs,
    )
    expect(atThresholdNeg.clockSkew).toBe(true)
    expect(hasAnyDeviceDrift(atThresholdNeg)).toBe(true)

    const largePos = computeDeviceDrift(
      { serial: 'SN-1', model: 'MX204' },
      { serialNo: 'SN-1', model: 'MX204', bootTime: '2026-11-01T00:00:00Z', clockSkewSeconds: 405.76 },
      nowMs,
    )
    expect(largePos.clockSkew).toBe(true)
    expect(hasAnyDeviceDrift(largePos)).toBe(true)
  })

  it('test_buildDeviceHealthAlarm_eos428NullMemoryAndJunosNullNtp_returnsNull', () => {
    const eos428Info: DeviceLiveInfo = {
      resources: {
        cpuTotalPct: 23,
        componentCpus: [],
        memory: {
          totalBytes: 4_078_034_944,
          reservedBytes: 3_887_943_680,
          usedBytes: null,
          freeBytes: null,
          utilizationPct: null,
        },
        stale: false,
      },
      ntp: {
        enabled: true,
        synchronized: null,
        stratum: null,
        offsetSeconds: null,
        rootDelaySeconds: null,
        rootDispersionSeconds: null,
        serversTotal: 3,
        serversReachable: 0,
        stale: false,
      },
    }
    expect(buildDeviceHealthAlarm('oob501', 'ams1', eos428Info)).toBeNull()

    const disabledNtpInfo: DeviceLiveInfo = {
      ntp: {
        enabled: false,
        synchronized: false,
        stratum: null,
        offsetSeconds: null,
        rootDelaySeconds: null,
        rootDispersionSeconds: null,
        serversTotal: 0,
        serversReachable: 0,
        stale: false,
      },
    }
    expect(buildDeviceHealthAlarm('lab-sw1', 'ams1', disabledNtpInfo)).toBeNull()
  })

  it('test_buildDeviceHealthAlarm_minorOnlyChassisAlarms_excludedFromGlobalMap', () => {
    const evoInfo: DeviceLiveInfo = {
      alarms: Array.from({ length: 6 }, (_, i) => ({
        id: `alarm-${i}`,
        resource: `FPC0:PIC${i}`,
        severity: 'MINOR' as const,
        text: 'Minor optical threshold',
        typeId: 'OPTIC',
        timeCreated: '2026-11-30T10:00:00Z',
        stale: false,
      })),
      resources: {
        cpuTotalPct: 18,
        componentCpus: [],
        memory: { totalBytes: 32e9, reservedBytes: 1e9, usedBytes: 8e9, freeBytes: 24e9, utilizationPct: 25 },
        stale: false,
      },
      ntp: {
        enabled: true,
        synchronized: true,
        stratum: 2,
        offsetSeconds: 0.0001,
        rootDelaySeconds: 0.002,
        rootDispersionSeconds: 0.001,
        serversTotal: 3,
        serversReachable: 3,
        stale: false,
      },
    }
    expect(buildDeviceHealthAlarm('ams-core-1', 'ams1', evoInfo)).toBeNull()
  })

  it('test_buildDeviceHealthAlarm_majorAlarmAndUnsyncedNtp_returnsConsolidatedWarnAlarm', () => {
    const xrInfo: DeviceLiveInfo = {
      facts: {
        hostname: 'rtr-pe-bru02',
        softwareVersion: '25.2.2',
        bootTime: '2026-10-01T00:00:00Z',
        vendor: 'Cisco',
        model: '8201',
        hardwareVersion: null,
        description: null,
        lastRebootReason: null,
        lastRebootTime: null,
        clockSkewSeconds: 405.8,
        drift: { serialMismatch: false, modelDrift: false, recentlyRebooted: false, clockSkew: true },
      },
      alarms: [
        {
          id: 'alm-1',
          resource: '0/RP0/CPU0',
          severity: 'MAJOR',
          text: 'SMART_LIC_COMM_FAIL',
          typeId: 'LIC',
          timeCreated: '2026-11-30T11:00:00Z',
          stale: false,
        },
        {
          id: 'alm-2',
          resource: '0/PM0',
          severity: 'MAJOR',
          text: 'Power input lost',
          typeId: 'EQPT',
          timeCreated: '2026-11-30T11:30:00Z',
          stale: false,
        },
        {
          id: 'alm-stale',
          resource: '0/RP0',
          severity: 'CRITICAL',
          text: 'Old critical alarm',
          typeId: 'SYS',
          timeCreated: '2026-11-29T00:00:00Z',
          stale: true,
        },
      ],
      ntp: {
        enabled: true,
        synchronized: false,
        stratum: null,
        offsetSeconds: null,
        rootDelaySeconds: null,
        rootDispersionSeconds: null,
        serversTotal: 4,
        serversReachable: 0,
        activeNode: '0/RP0/CPU0',
        stale: false,
      },
    }

    const alarm = buildDeviceHealthAlarm('rtr-pe-bru02', 'bru', xrInfo)
    expect(alarm).toEqual({
      device: 'rtr-pe-bru02',
      site: 'bru',
      severity: 'warn',
      criticalAlarmCount: 0,
      majorAlarmCount: 2,
      minorAlarmCount: 0,
      reasons: ['2 MAJOR alarms', 'NTP unsynchronized (0/4 reachable)', 'Clock skew +6m 46s'],
    })

    // Skew below 60s map threshold (59s) and stale NTP/facts do not produce map alarm
    const belowMapSkew: DeviceLiveInfo = {
      facts: { ...xrInfo.facts!, clockSkewSeconds: 59 },
      ntp: { ...xrInfo.ntp!, stale: true },
    }
    expect(buildDeviceHealthAlarm('rtr-pe-bru02', 'bru', belowMapSkew)).toBeNull()

    // Elevated CPU/mem (85-94%) produce warn alarm
    const highLoadWarn = buildDeviceHealthAlarm('sw-warn', 'ams1', {
      resources: {
        cpuTotalPct: 88,
        componentCpus: [],
        memory: { totalBytes: 100, reservedBytes: 0, usedBytes: 86, freeBytes: 14, utilizationPct: 86 },
        stale: false,
      },
    })
    expect(highLoadWarn?.severity).toBe('warn')
    expect(highLoadWarn?.reasons).toEqual(['Elevated CPU (88%)', 'Elevated memory (86%)'])
  })

  it('test_buildDeviceHealthAlarm_criticalAlarmOrHwFaultOr95PctCpu_returnsCrit', () => {
    const critAlarm = buildDeviceHealthAlarm('dev-1', 'ams1', {
      alarms: [
        {
          id: 'c1',
          resource: '0/RP0',
          severity: 'CRITICAL',
          text: 'Chassis overtemp',
          typeId: 'TEMP',
          timeCreated: null,
          stale: false,
        },
      ],
    })
    expect(critAlarm?.severity).toBe('crit')
    expect(critAlarm?.criticalAlarmCount).toBe(1)
    expect(critAlarm?.reasons).toContain('1 CRITICAL alarm')

    const psuFault = buildDeviceHealthAlarm('dev-2', 'ams1', {
      hardware: {
        totalPowerW: 500,
        powerCapacityW: 1500,
        maxTempC: 40,
        psuFaultCount: 1,
        fanFaultCount: 0,
        tempAlarmCount: 0,
        psus: [],
        fans: [],
        tempSensors: [],
        stale: false,
      },
    })
    expect(psuFault?.severity).toBe('crit')
    expect(psuFault?.reasons).toContain('1 PSU fault')

    const eqMismatch = buildDeviceHealthAlarm('dev-3', 'ams1', {
      hardware: {
        totalPowerW: 500,
        powerCapacityW: 1500,
        maxTempC: 40,
        psuFaultCount: 0,
        fanFaultCount: 0,
        tempAlarmCount: 0,
        psus: [],
        fans: [],
        tempSensors: [],
        modules: [{ name: 'FPC0', type: 'LINECARD', operStatus: 'ACTIVE', equipmentMismatch: true }],
        stale: false,
      },
    })
    expect(eqMismatch?.severity).toBe('crit')
    expect(eqMismatch?.reasons).toContain('Equipment mismatch')

    const cpuCrit = buildDeviceHealthAlarm('dev-4', 'ams1', {
      resources: {
        cpuTotalPct: 96,
        componentCpus: [],
        memory: null,
        stale: false,
      },
    })
    expect(cpuCrit?.severity).toBe('crit')
    expect(cpuCrit?.reasons).toContain('High CPU (96%)')

    // Boundary rounding consistency: 94.96 rounds to 95%, so severity must be crit (not warn 'Elevated CPU (95%)')
    const cpuBoundary = buildDeviceHealthAlarm('dev-4b', 'ams1', {
      resources: {
        cpuTotalPct: 94.96,
        componentCpus: [],
        memory: { totalBytes: 100, reservedBytes: 0, usedBytes: 95, freeBytes: 5, utilizationPct: 94.96 },
        stale: false,
      },
    })
    expect(cpuBoundary?.severity).toBe('crit')
    expect(cpuBoundary?.reasons).toEqual(['High CPU (95%)', 'High memory (95%)'])

    const warnBoundary = buildDeviceHealthAlarm('dev-4c', 'ams1', {
      resources: {
        cpuTotalPct: 84.96,
        componentCpus: [],
        memory: { totalBytes: 100, reservedBytes: 0, usedBytes: 85, freeBytes: 15, utilizationPct: 84.96 },
        stale: false,
      },
    })
    expect(warnBoundary?.severity).toBe('warn')
    expect(warnBoundary?.reasons).toEqual(['Elevated CPU (85%)', 'Elevated memory (85%)'])

    const staleHw = buildDeviceHealthAlarm('dev-5', 'ams1', {
      hardware: {
        totalPowerW: 500,
        powerCapacityW: 1500,
        maxTempC: 40,
        psuFaultCount: 2,
        fanFaultCount: 1,
        tempAlarmCount: 1,
        psus: [],
        fans: [],
        tempSensors: [],
        stale: true,
      },
    })
    expect(staleHw).toBeNull()
  })

  it('test_rackDeviceHealthRollup_countsAlarmsCpuMemNtpAndHaFaults', () => {
    const tel: SiteDevicesTelemetry = {
      devices: {
        'xr-1': {
          alarms: [
            { id: 'a1', resource: '0/RP0', severity: 'MAJOR', text: 'Lic fail', typeId: 'LIC', timeCreated: null, stale: false },
            { id: 'a2', resource: '0/PM0', severity: 'MAJOR', text: 'PSU', typeId: 'EQPT', timeCreated: null, stale: false },
            { id: 'a3', resource: '0/FT0', severity: 'MINOR', text: 'Fan warn', typeId: 'FAN', timeCreated: null, stale: false },
            { id: 'a4', resource: '0/RP1', severity: 'CRITICAL', text: 'Old', typeId: 'SYS', timeCreated: null, stale: true },
          ],
          resources: {
            cpuTotalPct: 45,
            componentCpus: [],
            memory: { totalBytes: 32e9, reservedBytes: 1e9, usedBytes: 6.88e9, freeBytes: 25.12e9, utilizationPct: 21.5 },
            stale: false,
          },
          ntp: {
            enabled: true,
            synchronized: false,
            stratum: null,
            offsetSeconds: null,
            rootDelaySeconds: null,
            rootDispersionSeconds: null,
            serversTotal: 4,
            serversReachable: 0,
            stale: false,
          },
          hardware: {
            totalPowerW: 800,
            powerCapacityW: 2000,
            maxTempC: 42,
            psuFaultCount: 0,
            fanFaultCount: 0,
            tempAlarmCount: 0,
            psus: [],
            fans: [],
            tempSensors: [],
            modules: [
              { name: '0/RP1/CPU0', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'BACKUP', switchoverReady: false },
            ],
            stale: false,
          },
        },
        'eos428-1': {
          resources: {
            cpuTotalPct: 91,
            componentCpus: [],
            memory: { totalBytes: 4_078_034_944, reservedBytes: 3_887_943_680, usedBytes: null, freeBytes: null, utilizationPct: null },
            stale: false,
          },
          ntp: {
            enabled: true,
            synchronized: true,
            stratum: 2,
            offsetSeconds: 0.0001,
            rootDelaySeconds: 0.002,
            rootDispersionSeconds: 0.001,
            serversTotal: 3,
            serversReachable: 3,
            stale: false,
          },
          hardware: {
            totalPowerW: 90,
            powerCapacityW: 300,
            maxTempC: 35,
            psuFaultCount: 0,
            fanFaultCount: 0,
            tempAlarmCount: 0,
            psus: [],
            fans: [],
            tempSensors: [],
            equipmentMismatchCount: 1,
            stale: false,
          },
        },
        'mx-1': {
          resources: {
            cpuTotalPct: 99,
            componentCpus: [],
            memory: { totalBytes: 16e9, reservedBytes: 0, usedBytes: 15e9, freeBytes: 1e9, utilizationPct: 99 },
            stale: true,
          },
          ntp: {
            enabled: true,
            synchronized: null,
            stratum: null,
            offsetSeconds: null,
            rootDelaySeconds: null,
            rootDispersionSeconds: null,
            serversTotal: 3,
            serversReachable: 0,
            stale: false,
          },
        },
      },
    }

    expect(
      rackDeviceHealthRollup([{ name: 'xr-1' }, { name: 'eos428-1' }, { name: 'mx-1' }], tel),
    ).toEqual({
      alarmCount: 3,
      critAlarmCount: 2,
      ntpUnsyncedCount: 1,
    })
  })

  it('test_formatNtpOffset_and_formatClockSkew_and_formatBytesCompact', () => {
    expect(formatNtpOffset(3.6e-5)).toBe('36 µs')
    expect(formatNtpOffset(-0.00042)).toBe('-0.4 ms')
    expect(formatNtpOffset(0.0018)).toBe('1.8 ms')
    expect(formatNtpOffset(1.25)).toBe('1.25 s')
    expect(formatNtpOffset(-1.25)).toBe('-1.25 s')
    expect(formatNtpOffset(0)).toBe('0 µs')
    expect(formatNtpOffset(null)).toBeNull()

    expect(formatClockSkew(405.76)).toBe('+6m 46s')
    expect(formatClockSkew(-405.76)).toBe('-6m 46s')
    expect(formatClockSkew(45.2)).toBe('+45.2s')
    expect(formatClockSkew(-0.85)).toBe('-0.9s')
    expect(formatClockSkew(0)).toBe('0.0s')
    expect(formatClockSkew(null)).toBeNull()

    expect(formatBytesCompact(4_078_034_944)).toBe('3.8 GiB')
    expect(formatBytesCompact(536_870_912)).toBe('512 MiB')
    expect(formatBytesCompact(65_536)).toBe('64 KiB')
    expect(formatBytesCompact(512)).toBe('512 B')
    expect(formatBytesCompact(null)).toBeNull()
  })

  it('test_device3dFaultCount_includesEquipmentMismatchAndCriticalMajorAlarmsOnly', () => {
    const info: DeviceLiveInfo = {
      hardware: {
        totalPowerW: 900,
        powerCapacityW: 3000,
        maxTempC: 50,
        psuFaultCount: 1,
        fanFaultCount: 0,
        tempAlarmCount: 0,
        psus: [],
        fans: [],
        tempSensors: [],
        modules: [
          { name: 'FPC0', type: 'LINECARD', operStatus: 'ACTIVE', equipmentMismatch: true, switchoverReady: false },
          { name: 'RP1', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'BACKUP', switchoverReady: false },
        ],
        stale: false,
      },
      alarms: [
        { id: 'c1', resource: '0/RP0', severity: 'CRITICAL', text: 'Crit', typeId: null, timeCreated: null, stale: false },
        { id: 'm1', resource: '0/PM0', severity: 'MAJOR', text: 'Maj 1', typeId: null, timeCreated: null, stale: false },
        { id: 'm2', resource: '0/PM1', severity: 'MAJOR', text: 'Maj 2', typeId: null, timeCreated: null, stale: false },
        { id: 'n1', resource: '0/FT0', severity: 'MINOR', text: 'Minor', typeId: null, timeCreated: null, stale: false },
        { id: 's1', resource: '0/RP1', severity: 'CRITICAL', text: 'Stale', typeId: null, timeCreated: null, stale: true },
      ],
    }

    expect(deviceHaFaultCount(info.hardware)).toBe(2)
    expect(deviceHardwareFaultCount(info.hardware)).toBe(3)
    expect(device3dFaultCount(info)).toBe(6)

    // Stale hardware zeroes hardware & HA faults; fallback equipmentMismatchCount works when modules absent
    expect(deviceHaFaultCount({ ...info.hardware!, stale: true })).toBe(0)
    expect(
      deviceHaFaultCount({ ...info.hardware!, modules: undefined, equipmentMismatchCount: 2 }),
    ).toBe(2)
  })

  it('test_deviceHealthAlarms_excludesFpdUpgradeAndSmartLicFromCriticalCounts', () => {
    const noisyAlarms: NonNullable<DeviceLiveInfo['alarms']> = [
      {
        id: 'fpd-1',
        resource: '0/RP0',
        severity: 'MAJOR',
        text: 'One Or More FPDs Need Upgrade Or Not In Current State',
        typeId: 'FPD_NEED_UPGRADE_ALARM',
        timeCreated: '2026-11-10T00:00:00Z',
        stale: false,
      },
      {
        id: 'lic-1',
        resource: '0/RP0/CPU0',
        severity: 'MAJOR',
        text: 'Communications Failure With Cisco Licensing Cloud',
        typeId: 'SMART_LIC_COMM_FAIL',
        timeCreated: '2026-11-10T00:00:00Z',
        stale: false,
      },
      {
        id: 'fpd-2',
        resource: '0/RP0',
        severity: 'MAJOR',
        text: 'One Or More FPDs Need Upgrade Or Not In Current State',
        typeId: 'FPD_NEED_UPGRADE_ALARM',
        timeCreated: '2026-11-10T00:00:00Z',
        stale: false,
      },
    ]

    expect(device3dFaultCount({ alarms: noisyAlarms })).toBe(0)
    expect(
      rackDeviceHealthRollup([{ name: 'xr-1' }], { devices: { 'xr-1': { alarms: noisyAlarms } } }),
    ).toEqual({
      alarmCount: 3,
      critAlarmCount: 0,
      ntpUnsyncedCount: 0,
    })

    // Even if reported as CRITICAL, these two alarm types never count as critical
    const critNoisy = buildDeviceHealthAlarm('xr-1', 'ams1', {
      alarms: [
        { ...noisyAlarms[0]!, severity: 'CRITICAL' },
        { ...noisyAlarms[1]!, severity: 'CRITICAL' },
      ],
    })
    expect(critNoisy?.severity).toBe('warn')
    expect(critNoisy?.criticalAlarmCount).toBe(0)
    expect(critNoisy?.majorAlarmCount).toBe(2)

    // Real MAJOR / CRITICAL alarms alongside them still count as critical
    const mixedAlarms = [
      ...noisyAlarms,
      {
        id: 'real-major',
        resource: '0/PM0',
        severity: 'MAJOR' as const,
        text: 'Power input lost',
        typeId: 'PSU_INPUT_LOST',
        timeCreated: '2026-11-30T00:00:00Z',
        stale: false,
      },
    ]
    expect(device3dFaultCount({ alarms: mixedAlarms })).toBe(1)
    expect(
      rackDeviceHealthRollup([{ name: 'xr-1' }], { devices: { 'xr-1': { alarms: mixedAlarms } } }),
    ).toEqual({
      alarmCount: 4,
      critAlarmCount: 1,
      ntpUnsyncedCount: 0,
    })
  })

  it('test_switchoverNotReadyModules_singleRpEvoAndEos_returnsEmptyWithoutFalseHaFault', () => {
    const singleReEvo: DeviceHardwareSummary = {
      totalPowerW: 900,
      powerCapacityW: 6000,
      maxTempC: 55,
      psuFaultCount: 0,
      fanFaultCount: 0,
      tempAlarmCount: 0,
      psus: [],
      fans: [],
      tempSensors: [],
      modules: [
        { name: 'CHASSIS0', type: 'CHASSIS', operStatus: 'ACTIVE', switchoverReady: false, equipmentMismatch: false },
        { name: 'FPC0', type: 'LINECARD', operStatus: 'ACTIVE', switchoverReady: false, equipmentMismatch: false },
        { name: 'RE0', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'PRIMARY', switchoverReady: false, equipmentMismatch: false },
        { name: 'SIB0', type: 'FABRIC', operStatus: 'ACTIVE', switchoverReady: false, equipmentMismatch: false },
        { name: 'RE0:CPU0', type: 'CPU', operStatus: null },
      ],
      stale: false,
    }
    const singleSupEos: DeviceHardwareSummary = {
      ...singleReEvo,
      modules: [
        { name: 'Chassis', type: 'CHASSIS', operStatus: 'ACTIVE' },
        { name: 'Linecard2', type: 'LINECARD', operStatus: 'ACTIVE' },
        { name: 'Supervisor1', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'PRIMARY', switchoverReady: false },
      ],
    }

    expect(hasRedundantController(singleReEvo.modules)).toBe(false)
    expect(switchoverNotReadyModules(singleReEvo.modules)).toEqual([])
    expect(deviceHaFaultCount(singleReEvo)).toBe(0)
    expect(buildDeviceHealthAlarm('ams-core-1', 'ams', { hardware: singleReEvo })).toBeNull()

    expect(hasRedundantController(singleSupEos.modules)).toBe(false)
    expect(deviceHaFaultCount(singleSupEos)).toBe(0)
    expect(buildDeviceHealthAlarm('sp601', 'ams1', { hardware: singleSupEos })).toBeNull()

    // Dual-controller chassis flags ONLY controller/role-bearing modules, ignoring non-controller CHASSIS0/FPC0
    const dualReEvo: DeviceHardwareSummary = {
      ...singleReEvo,
      modules: [
        { name: 'CHASSIS0', type: 'CHASSIS', operStatus: 'ACTIVE', switchoverReady: false },
        { name: 'FPC0', type: 'LINECARD', operStatus: 'ACTIVE', switchoverReady: false },
        { name: 'RE0', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'PRIMARY', switchoverReady: false },
        { name: 'RE1', type: 'CONTROLLER_CARD', operStatus: 'STANDBY', redundantRole: 'SECONDARY', switchoverReady: false },
      ],
    }
    expect(hasRedundantController(dualReEvo.modules)).toBe(true)
    expect(switchoverNotReadyModules(dualReEvo.modules).map((m) => m.name)).toEqual(['RE0', 'RE1'])
    expect(deviceHaFaultCount(dualReEvo)).toBe(2)
    expect(buildDeviceHealthAlarm('core-dual-1', 'ams', { hardware: dualReEvo })?.reasons).toEqual([
      '2 modules not switchover-ready',
    ])
  })

  it('test_buildDeviceHealthAlarm_dataPlaneQoSPipelineForwarding_thresholdsAndStaleNullSuppression', () => {
    expect(PIPELINE_UTIL_WARN_PCT).toBe(85)
    expect(PIPELINE_UTIL_CRIT_PCT).toBe(95)

    // Healthy/zero-rate QoS, below-threshold pipeline, null-route forwarding -> zero alarms
    const healthyQos: DeviceQoSSummary = {
      queues: [{ interface: 'Ethernet1', queue: 'UC0', droppedPkts: 50, droppedPps: 0 }],
      pfc: [{ interface: 'Ethernet1', priority: '3', rxPausePkts: 0, txPausePkts: 0, rxPausePps: 0, txPausePps: 0, watchdogDetected: 0 }],
      totalDroppedPkts: 50,
      totalDroppedPps: 0,
      queuesWithDrops: 1,
      interfacesWithDrops: 1,
      stale: false,
    }
    const healthyPipe: DevicePipelineSummary = {
      components: [
        {
          component: 'IC0',
          drops: [{ reason: 'no_route', count: 10, ratePerSec: 1.5 }],
          errors: [{ reason: 'parity_error', count: 0, ratePerSec: 0 }],
          controlPlane: [],
          fabric: [],
          resources: [{ resource: 'lpm', used: 80, max: 100, utilizationPct: 80 }],
        },
      ],
      totalDropRate: 1.5,
      totalErrorRate: 0,
      maxResourceUtilizationPct: 80,
      stale: false,
    }
    const nullRoutesFwd: DeviceForwardingSummary = {
      instances: [{ name: 'DEFAULT', aftStateSynced: null, ipv4UnicastEntries: null, ipv6UnicastEntries: null }],
      vrfCount: 1,
      totalIpv4Entries: null,
      totalIpv6Entries: null,
      totalMplsEntries: null,
      totalNextHops: null,
      allSynced: null,
      fibAnomalies: null,
      stale: false,
    }
    expect(
      buildDeviceHealthAlarm('bl631', 'ams1', { qos: healthyQos, pipeline: healthyPipe, forwarding: nullRoutesFwd }),
    ).toBeNull()
    expect(device3dFaultCount({ qos: healthyQos, pipeline: healthyPipe, forwarding: nullRoutesFwd })).toBe(0)

    // Warn cases: active QoS drop rate + pipeline util >= 85%
    const warnAlarm = buildDeviceHealthAlarm('bl631', 'ams1', {
      qos: { ...healthyQos, totalDroppedPps: 12.5 },
      pipeline: { ...healthyPipe, maxResourceUtilizationPct: 88.4 },
    })
    expect(warnAlarm?.severity).toBe('warn')
    expect(warnAlarm?.reasons).toEqual(
      expect.arrayContaining([expect.stringMatching(/QoS drops \(12\.5 pps\)/i), expect.stringMatching(/88\.4%/)]),
    )

    // Sub-integer positive QoS drop rate (e.g. 1 drop / 30s = 0.033 pps) never formats as "0 pps"
    const tinyDropAlarm = buildDeviceHealthAlarm('bl631', 'ams1', {
      qos: { ...healthyQos, totalDroppedPps: 0.033 },
    })
    expect(tinyDropAlarm?.severity).toBe('warn')
    expect(tinyDropAlarm?.reasons).toEqual(['QoS drops (<0.1 pps)'])

    // Crit cases: PFC watchdog, pipeline hardware errors, pipeline util >= 95%, FIB desync & anomalies
    const critInfo: DeviceLiveInfo = {
      qos: {
        ...healthyQos,
        pfc: [{ interface: 'Ethernet1', priority: '3', rxPausePkts: 10, txPausePkts: 0, rxPausePps: 1, txPausePps: 0, watchdogDetected: 2 }],
        pfcWatchdogDetectedCount: 2,
      },
      pipeline: {
        ...healthyPipe,
        components: [
          {
            component: 'IC0',
            drops: [],
            errors: [{ reason: 'lookup_memory_error', count: 3, ratePerSec: 0.1 }],
            controlPlane: [],
            fabric: [],
            resources: [{ resource: 'lpm', used: 96, max: 100, utilizationPct: 96 }],
          },
        ],
        totalErrorRate: 0.1,
        maxResourceUtilizationPct: 96,
      },
      forwarding: {
        ...nullRoutesFwd,
        allSynced: false,
        fibAnomalies: 4,
      },
    }
    const critAlarm = buildDeviceHealthAlarm('xr-1', 'ams1', critInfo)
    expect(critAlarm?.severity).toBe('crit')
    expect(critAlarm?.reasons).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/PFC watchdog/i),
        expect.stringMatching(/ASIC\/NPU hardware errors/i),
        expect.stringMatching(/96%/),
        expect.stringMatching(/FIB\/AFT out of sync/i),
        expect.stringMatching(/4 FIB anomalies/i),
      ]),
    )
    expect(device3dFaultCount(critInfo)).toBeGreaterThanOrEqual(4)
    expect(rackDeviceHealthRollup([{ name: 'xr-1' }], { devices: { 'xr-1': critInfo } }).dataPlaneFaultCount).toBeGreaterThanOrEqual(4)

    // FIB anomalies alone (with synced FIB) are a minor warning, not a critical 3D/data-plane fault
    const anomOnlyInfo: DeviceLiveInfo = {
      forwarding: {
        ...nullRoutesFwd,
        allSynced: true,
        fibAnomalies: 4,
      },
    }
    const anomOnlyAlarm = buildDeviceHealthAlarm('xr-anom', 'ams1', anomOnlyInfo)
    expect(anomOnlyAlarm?.severity).toBe('warn')
    expect(anomOnlyAlarm?.reasons).toEqual(['4 FIB anomalies'])
    expect(deviceDataPlaneFaultCount(anomOnlyInfo)).toBe(0)
    expect(device3dFaultCount(anomOnlyInfo)).toBe(0)
    expect(
      rackDeviceHealthRollup([{ name: 'xr-anom' }], { devices: { 'xr-anom': anomOnlyInfo } }).dataPlaneFaultCount,
    ).toBeUndefined()

    // FIB/AFT desync alone remains critical and counts as a 3D/data-plane fault
    const desyncOnlyInfo: DeviceLiveInfo = {
      forwarding: {
        ...nullRoutesFwd,
        allSynced: false,
        fibAnomalies: 0,
      },
    }
    const desyncOnlyAlarm = buildDeviceHealthAlarm('xr-desync', 'ams1', desyncOnlyInfo)
    expect(desyncOnlyAlarm?.severity).toBe('crit')
    expect(desyncOnlyAlarm?.reasons).toEqual(['FIB/AFT out of sync'])
    expect(deviceDataPlaneFaultCount(desyncOnlyInfo)).toBe(1)

    // Stale payloads NEVER trigger alarms or 3D faults
    const staleInfo: DeviceLiveInfo = {
      qos: { ...critInfo.qos!, stale: true },
      pipeline: { ...critInfo.pipeline!, stale: true },
      forwarding: { ...critInfo.forwarding!, stale: true },
    }
    expect(buildDeviceHealthAlarm('xr-1', 'ams1', staleInfo)).toBeNull()
    expect(device3dFaultCount(staleInfo)).toBe(0)
  })

  it('test_buildDeviceHealthAlarm_fabricBgpEvpnVxlan_alarmsAndStaleSuppression', () => {
    const vrf: DeviceBgpVrfSummary = {
      networkInstance: 'default',
      established: 4,
      total: 4,
      down: 0,
      prefixesReceived: 1200,
      prefixesInstalled: 1200,
      evpnEstablished: 2,
      evpnTotal: 2,
    }
    const healthyBgp: DeviceBgpSummary = {
      established: 4,
      total: 4,
      down: 0,
      evpnEstablished: 2,
      evpnTotal: 2,
      prefixesReceived: 1200,
      vrfs: [vrf],
      stale: false,
    }
    const esi: DeviceEvpnEsiSummary = {
      esi: '00:11:22:33:44:55:66:77:88:99',
      interface: 'Port-Channel10',
      operState: 'UP',
      designatedForwarder: true,
      redundancyMode: 'ALL_ACTIVE',
    }
    const healthyEvpn: DeviceEvpnSummary = {
      eviCount: 12,
      l2VniCount: 10,
      l3VniCount: 2,
      macCount: 420,
      type2Routes: 840,
      type3Routes: 40,
      type5Routes: 120,
      esiCount: 1,
      esiDownCount: 0,
      esis: [esi],
      stale: false,
    }
    const vni: DeviceVxlanVniSummary = {
      vni: 10100,
      type: 'l2',
      vlan: '100',
      vrf: null,
      operState: 'UP',
      floodVtepCount: 8,
    }
    const healthyVxlan: DeviceVxlanSummary = {
      interface: 'Vxlan1',
      operState: 'UP',
      sourceInterface: 'Loopback1',
      udpPort: 4789,
      l2VniCount: 10,
      l3VniCount: 2,
      vniDownCount: 0,
      remoteVtepCount: 8,
      dropPkts: 0,
      vnis: [vni],
      stale: false,
    }

    const healthyInfo: DeviceLiveInfo = { bgp: healthyBgp, evpn: healthyEvpn, vxlan: healthyVxlan }
    expect(buildDeviceHealthAlarm('lf601', 'ams1', healthyInfo)).toBeNull()
    expect(buildDeviceHealthAlarm('lf601', 'ams1', { vxlan: { ...healthyVxlan, operState: 'up' } })).toBeNull()
    expect(buildDeviceHealthAlarm('lf601', 'ams1', { vxlan: { ...healthyVxlan, operState: null } })).toBeNull()

    // Warn on non-stale bgp.down > 0
    const bgpDownInfo: DeviceLiveInfo = {
      bgp: { ...healthyBgp, established: 2, down: 2 },
      evpn: healthyEvpn,
      vxlan: healthyVxlan,
    }
    const bgpWarn = buildDeviceHealthAlarm('lf601', 'ams1', bgpDownInfo)
    expect(bgpWarn?.severity).toBe('warn')
    expect(bgpWarn?.reasons).toEqual(['2 BGP sessions down'])

    // Crit on non-stale vxlan.operState !== 'UP' (including null interface fallback)
    const vxlanDownInfo: DeviceLiveInfo = {
      vxlan: { ...healthyVxlan, operState: 'DOWN' },
    }
    const vxlanDownAlarm = buildDeviceHealthAlarm('lf601', 'ams1', vxlanDownInfo)
    expect(vxlanDownAlarm?.severity).toBe('crit')
    expect(vxlanDownAlarm?.reasons).toEqual(['Vxlan1 DOWN'])
    expect(
      buildDeviceHealthAlarm('lf601', 'ams1', {
        vxlan: { ...healthyVxlan, interface: null, operState: 'DOWN' },
      })?.reasons,
    ).toEqual(['VXLAN DOWN'])

    // Crit on non-stale evpn.esiDownCount > 0 and vxlan.vniDownCount > 0, combined with warn bgp.down > 0
    const multiFabricFault: DeviceLiveInfo = {
      bgp: { ...healthyBgp, established: 3, down: 1 },
      evpn: { ...healthyEvpn, esiDownCount: 2 },
      vxlan: { ...healthyVxlan, operState: 'DOWN', vniDownCount: 3 },
    }
    const multiAlarm = buildDeviceHealthAlarm('bl641', 'ams1', multiFabricFault)
    expect(multiAlarm?.severity).toBe('crit')
    expect(multiAlarm?.reasons).toEqual([
      'Vxlan1 DOWN',
      '3 VXLAN VNIs down',
      '2 EVPN ESIs down',
      '1 BGP session down',
    ])

    // Stale summaries NEVER false-alarm
    const staleFabric: DeviceLiveInfo = {
      bgp: { ...multiFabricFault.bgp!, stale: true },
      evpn: { ...multiFabricFault.evpn!, stale: true },
      vxlan: { ...multiFabricFault.vxlan!, stale: true },
    }
    expect(buildDeviceHealthAlarm('bl641', 'ams1', staleFabric)).toBeNull()
  })

  it('test_fabricFaultHelpers_rollup3dAndRackDataPlaneFaultsWithStaleSuppression', () => {
    const healthyInfo: DeviceLiveInfo = {
      bgp: {
        established: 4,
        total: 4,
        down: 0,
        evpnEstablished: 2,
        evpnTotal: 2,
        prefixesReceived: 1200,
        vrfs: [],
        stale: false,
      },
      evpn: {
        eviCount: 12,
        l2VniCount: 10,
        l3VniCount: 2,
        macCount: 420,
        type2Routes: 840,
        type3Routes: 40,
        type5Routes: 120,
        esiCount: 1,
        esiDownCount: 0,
        esis: [],
        stale: false,
      },
      vxlan: {
        interface: 'Vxlan1',
        operState: 'UP',
        sourceInterface: 'Loopback1',
        udpPort: 4789,
        l2VniCount: 10,
        l3VniCount: 2,
        vniDownCount: 0,
        remoteVtepCount: 8,
        dropPkts: 0,
        vnis: [],
        stale: false,
      },
    }
    expect(hasFabricCritFault(healthyInfo)).toBe(false)
    expect(hasFabricFault(healthyInfo)).toBe(false)
    expect(deviceDataPlaneFaultCount(healthyInfo)).toBe(0)
    expect(device3dFaultCount(healthyInfo)).toBe(0)

    const bgpDownInfo: DeviceLiveInfo = {
      ...healthyInfo,
      bgp: { ...healthyInfo.bgp!, established: 2, down: 2 },
    }
    expect(hasFabricCritFault(bgpDownInfo)).toBe(false)
    expect(hasFabricFault(bgpDownInfo)).toBe(true)
    expect(deviceDataPlaneFaultCount(bgpDownInfo)).toBe(0)
    expect(device3dFaultCount(bgpDownInfo)).toBe(0)

    const critFabricInfo: DeviceLiveInfo = {
      bgp: { ...healthyInfo.bgp!, established: 3, down: 1 },
      evpn: { ...healthyInfo.evpn!, esiDownCount: 2 },
      vxlan: { ...healthyInfo.vxlan!, operState: 'DOWN', vniDownCount: 3 },
    }
    expect(hasFabricCritFault(critFabricInfo)).toBe(true)
    expect(hasFabricFault(critFabricInfo)).toBe(true)
    expect(deviceDataPlaneFaultCount(critFabricInfo)).toBe(3)
    expect(device3dFaultCount(critFabricInfo)).toBe(3)
    expect(rackDeviceHealthRollup([{ name: 'bl641' }], { devices: { bl641: critFabricInfo } }).dataPlaneFaultCount).toBe(3)

    const staleFabric: DeviceLiveInfo = {
      bgp: { ...critFabricInfo.bgp!, stale: true },
      evpn: { ...critFabricInfo.evpn!, stale: true },
      vxlan: { ...critFabricInfo.vxlan!, stale: true },
    }
    expect(hasFabricCritFault(staleFabric)).toBe(false)
    expect(hasFabricFault(staleFabric)).toBe(false)
    expect(deviceDataPlaneFaultCount(staleFabric)).toBe(0)
    expect(device3dFaultCount(staleFabric)).toBe(0)
    expect(rackDeviceHealthRollup([{ name: 'bl641' }], { devices: { bl641: staleFabric } }).dataPlaneFaultCount).toBeUndefined()
  })

  it('test_sanitizeTempSensorThresholds_dropsZeroInvertedAndFallsBackToAlarmThresholdC', () => {
    expect(
      sanitizeTempSensorThresholds({
        name: 'TempSensor1',
        instantC: 42,
        alarm: false,
        alarmThresholdC: 75,
        highWarnC: 65,
      }),
    ).toEqual({
      lowAlarmC: null,
      lowWarnC: null,
      highWarnC: 65,
      highAlarmC: 75,
      highShutdownC: null,
    })

    // Zero sentinel, out-of-range, and inverted threshold sets must be dropped completely
    expect(
      sanitizeTempSensorThresholds({
        name: 'PTXSensor',
        instantC: 41,
        alarm: false,
        alarmThresholdC: 0,
        highWarnC: 0,
        highAlarmC: 0,
      }),
    ).toEqual({
      lowAlarmC: null,
      lowWarnC: null,
      highWarnC: null,
      highAlarmC: null,
      highShutdownC: null,
    })
    expect(
      sanitizeTempSensorThresholds({
        name: 'Inverted',
        instantC: 41,
        alarm: false,
        highWarnC: 80,
        highAlarmC: 70,
        lowAlarmC: -20,
        lowWarnC: -10,
      }),
    ).toEqual({
      lowAlarmC: null,
      lowWarnC: null,
      highWarnC: null,
      highAlarmC: null,
      highShutdownC: null,
    })
    expect(
      sanitizeTempSensorThresholds({
        name: 'ShutdownLow',
        instantC: 41,
        alarm: false,
        lowAlarmC: -50,
        highWarnC: 65,
        highAlarmC: 75,
        highShutdownC: 70,
      }),
    ).toEqual({
      lowAlarmC: null,
      lowWarnC: null,
      highWarnC: 65,
      highAlarmC: 75,
      highShutdownC: null,
    })
  })

  it('test_tempSensorSeverity_and_rankTempSensors_prioritizesTightHeadroomOverHotAsic', () => {
    const hotAsic = { name: 'ASIC', instantC: 78, alarm: false, highWarnC: 95, highAlarmC: 105 }
    const tightIntake = {
      name: 'Inlet',
      description: 'Front-panel inlet',
      instantC: 43,
      alarm: false,
      highWarnC: 45,
      highAlarmC: 50,
    }
    const warmCpu = { name: 'CPU', instantC: 68, alarm: false, highWarnC: 65, highAlarmC: 75 }
    const critMem = { name: 'Memory', instantC: 82, alarm: true, highWarnC: 70, highAlarmC: 80 }
    const unthreshHot = { name: 'BoardHot', instantC: 60, alarm: false }
    const unthreshCool = { name: 'BoardCool', instantC: 35, alarm: false }

    expect(tempSensorSeverity(critMem)).toBe('crit')
    expect(tempSensorSeverity(warmCpu)).toBe('warn')
    expect(tempSensorSeverity(tightIntake)).toBe('ok')
    expect(tempSensorSeverity(unthreshHot)).toBe('ok')

    expect(tempSensorHeadroomC(tightIntake)).toBe(2)
    expect(tempSensorHeadroomC(hotAsic)).toBe(17)
    expect(tempSensorHeadroomC(warmCpu)).toBe(-3)
    expect(tempSensorHeadroomC(unthreshHot)).toBeNull()

    const ranked = rankTempSensors([unthreshCool, hotAsic, unthreshHot, tightIntake, warmCpu, critMem])
    expect(ranked.map((s) => s.name)).toEqual([
      'Memory', // crit
      'CPU', // warn
      'Inlet', // ok thresholded headroom 2°C
      'ASIC', // ok thresholded headroom 17°C
      'BoardHot', // unthresholded 60°C
      'BoardCool', // unthresholded 35°C
    ])
  })

  it('test_buildDeviceHealthAlarm_attachesTempGaugesOnWarnOrCritAndIgnoresStale', () => {
    const baseHw: DeviceHardwareSummary = {
      totalPowerW: 200,
      powerCapacityW: 1000,
      maxTempC: 79,
      psuFaultCount: 0,
      fanFaultCount: 0,
      tempAlarmCount: 0,
      psus: [],
      fans: [],
      tempSensors: [
        { name: 'TempSensor1', description: 'Inlet 1', instantC: 46, alarm: false, highWarnC: 45, highAlarmC: 55 },
        { name: 'TempSensor2', description: 'Inlet 2', instantC: 48, alarm: false, highWarnC: 45, highAlarmC: 55 },
        { name: 'TempSensor3', description: 'MAC 1', instantC: 88, alarm: false, highWarnC: 85, highAlarmC: 95 },
        { name: 'TempSensor4', description: 'MAC 2', instantC: 91, alarm: false, highWarnC: 85, highAlarmC: 95 },
        { name: 'TempSensor5', description: 'Healthy', instantC: 40, alarm: false, highWarnC: 60, highAlarmC: 70 },
      ],
      stale: false,
    }

    const warnAlarm = buildDeviceHealthAlarm('bl631', 'ams1', { hardware: baseHw })
    expect(warnAlarm).not.toBeNull()
    expect(warnAlarm!.severity).toBe('warn')
    expect(warnAlarm!.reasons).toEqual(expect.arrayContaining([expect.stringMatching(/temp warning/i)]))
    expect(warnAlarm!.tempGauges).toHaveLength(3)
    expect(warnAlarm!.tempGauges!.map((g) => g.label)).toEqual(['TempSensor4', 'TempSensor2', 'TempSensor3'])
    expect(warnAlarm!.tempGauges![0]!.description).toBe('MAC 2')

    const critAlarm = buildDeviceHealthAlarm('bl631', 'ams1', {
      hardware: {
        ...baseHw,
        tempAlarmCount: 1,
        tempSensors: [
          ...baseHw.tempSensors,
          { name: 'TempSensor6', description: 'Core Hot', instantC: 97, alarm: true, highWarnC: 85, highAlarmC: 95, highShutdownC: 105 },
        ],
      },
    })
    expect(critAlarm!.severity).toBe('crit')
    expect(critAlarm!.tempGauges![0]).toMatchObject({
      label: 'TempSensor6',
      description: 'Core Hot',
      tempC: 97,
      severity: 'crit',
      highWarnC: 85,
      highAlarmC: 95,
      highShutdownC: 105,
    })

    // Stale hardware must never raise temp alarms or attach tempGauges
    expect(buildDeviceHealthAlarm('bl631', 'ams1', { hardware: { ...baseHw, stale: true } })).toBeNull()
  })
})
