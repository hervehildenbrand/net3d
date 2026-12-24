import { describe, expect, it } from 'vitest'
import {
  activeDiscardRate,
  activeErrorRate,
  activeFcsErrorRate,
  activePauseRate,
  avgPacketBytes,
  circuitActiveErrorRate,
  circuitBfdStatus,
  isBfdRecentlyFlapped,
  circuitCritOpticAlert,
  computeOpticGauge,
  fmtDbm,
  formatBfdTimers,
  formatErrorRateCompact,
  formatOpticPower,
  formatPacketBytes,
  formatPpsCompact,
  isCircuitAllAdminDown,
  isCircuitDown,
  isPortAdminDown,
  isPortLineDown,
  isPortOperDown,
  lookupOptic,
  maxSeverity,
  normalizeOpticPmd,
  portCritOpticLabels,
  portHealthAlerts,
  summarizeCircuitHealth,
  summarizeOptic,
  type BfdPortSummary,
  type CircuitEndHealth,
  type PortHealthSnapshot,
} from '../src/linkhealth'

describe('shared/linkhealth', () => {
  it('test_normalizeOpticPmd_formatsVendorStringsAndDropsUnknowns', () => {
    expect(normalizeOpticPmd('ETH_100GBASE_LR4', 'QSFP28')).toBe('100GBASE-LR4')
    expect(normalizeOpticPmd('100GBASE LR4', 'QSFP-100GBASE-LR4')).toBe('100GBASE-LR4')
    expect(normalizeOpticPmd('ETH_100GBASE_ER4', 'QSFP28')).toBe('100GBASE-ER4')
    expect(normalizeOpticPmd('10GBASE SR', 'SFP+')).toBe('10GBASE-SR')
    expect(normalizeOpticPmd('UNKNOWN CABLE', 'SFP+')).toBe('SFP+')
    expect(normalizeOpticPmd('ETH_UNDEFINED', null)).toBeNull()
    expect(normalizeOpticPmd(null, 'QSFP28')).toBe('QSFP28')
  })

  it('test_summarizeOptic_deviceThresholdsAndFlags_authoritativeWithZeroHardcodedGuesses', () => {
    // Healthy 4-lane 100GBASE-LR4 with device thresholds
    const healthyLr4 = summarizeOptic({
      present: true,
      ethernet_pmd: '100GBASE LR4',
      vendor_part: 'JNP-QSFP-100G-LR',
      thresholds: {
        rx_low_warn_dbm: -10.6,
        rx_low_alarm_dbm: -11.6,
        rx_high_warn_dbm: 4.5,
        rx_high_alarm_dbm: 5.5,
        tx_low_warn_dbm: -4.3,
        tx_low_alarm_dbm: -5.3,
        tx_high_warn_dbm: 4.5,
        tx_high_alarm_dbm: 5.5,
      },
      channels: [
        { rx_power_dbm: -2.81, tx_power_dbm: 1.67, rx_los: false, tx_fault: false },
        { rx_power_dbm: -2.35, tx_power_dbm: 1.29, rx_los: false, tx_fault: false },
        { rx_power_dbm: -2.8, tx_power_dbm: 0.82, rx_los: false, tx_fault: false },
        { rx_power_dbm: -3.68, tx_power_dbm: 2.19, rx_los: false, tx_fault: false },
      ],
    })
    expect(healthyLr4).toEqual({
      pmd: '100GBASE-LR4',
      vendorPart: 'JNP-QSFP-100G-LR',
      lanes: 4,
      rxMinDbm: -3.68,
      rxMaxDbm: -2.35,
      txMinDbm: 0.82,
      txMaxDbm: 2.19,
      rxLos: false,
      txFault: false,
      thresholds: {
        rxHighAlarmDbm: 5.5,
        rxHighWarnDbm: 4.5,
        rxLowWarnDbm: -10.6,
        rxLowAlarmDbm: -11.6,
        txHighAlarmDbm: 5.5,
        txHighWarnDbm: 4.5,
        txLowWarnDbm: -4.3,
        txLowAlarmDbm: -5.3,
      },
      alarms: [],
      severity: 'ok',
    })

    // Healthy ZR4 optic (-22.76 dBm) with EEPROM limits -32.21 / -33.01 -> OK!
    const healthyZr4 = summarizeOptic({
      present: true,
      form_factor: 'QSFP28',
      vendor_part: 'JNP-QSFP-100G-ZR',
      thresholds: {
        rx_low_warn_dbm: -32.21,
        rx_low_alarm_dbm: -33.01,
        rx_high_warn_dbm: 4.89,
        rx_high_alarm_dbm: 5.89,
      },
      channels: [
        { rx_power_dbm: -22.76, tx_power_dbm: 3.68, rx_los: false, rx_low_warn: false, rx_low_alarm: false },
      ],
    })
    expect(healthyZr4?.severity).toBe('ok')
    expect(healthyZr4?.alarms).toEqual([])

    // Healthy SFP+-10G-LR (-15.73 dBm) with EEPROM limits -16.0 / -17.01 -> OK!
    const healthyLr10g = summarizeOptic({
      present: true,
      form_factor: 'SFP+-10G-LR',
      thresholds: { rx_low_warn_dbm: -16.0, rx_low_alarm_dbm: -17.01 },
      channels: [{ rx_power_dbm: -15.73, tx_power_dbm: -2.71, rx_los: false, rx_low_warn: false, rx_low_alarm: false }],
    })
    expect(healthyLr10g?.severity).toBe('ok')
    expect(healthyLr10g?.alarms).toEqual([])

    // No device thresholds and no hardware alarm flags (e.g. EOS 4.28): NEVER guess hardcoded thresholds!
    const unthresholded = summarizeOptic({
      present: true,
      ethernet_pmd: '100GBASE LR4',
      channels: [{ rx_power_dbm: -18.5, tx_power_dbm: -9.5, rx_los: false, tx_fault: false }],
    })
    expect(unthresholded?.severity).toBe('ok')
    expect(unthresholded?.alarms).toEqual([])
    expect(unthresholded?.thresholds).toBeNull()

    // Device numeric EEPROM thresholds only (Arista EOS 4.34): triggers warn/crit strictly from EEPROM limits
    const eosRxWarn = summarizeOptic({
      present: true,
      ethernet_pmd: '100GBASE LR4',
      thresholds: { rx_low_warn_dbm: -13.0, rx_low_alarm_dbm: -16.0, tx_low_warn_dbm: -6.0, tx_high_alarm_dbm: 6.0 },
      channels: [
        { rx_power_dbm: -13.5, tx_power_dbm: 0.17 },
        { rx_power_dbm: -12.18, tx_power_dbm: 0.7 },
      ],
    })
    expect(eosRxWarn?.severity).toBe('warn')
    expect(eosRxWarn?.alarms).toEqual(['rx-low-warn'])

    const eosRxCritAndTxHigh = summarizeOptic({
      present: true,
      ethernet_pmd: '100GBASE LR4',
      thresholds: { rx_low_warn_dbm: -13.0, rx_low_alarm_dbm: -16.0, tx_high_warn_dbm: 5.0, tx_high_alarm_dbm: 6.0 },
      channels: [
        { rx_power_dbm: -16.5, tx_power_dbm: 6.2 },
        { rx_power_dbm: -13.5, tx_power_dbm: 5.2 },
      ],
    })
    expect(eosRxCritAndTxHigh?.severity).toBe('crit')
    // Alarm suppresses redundant warning on same axis + direction
    expect(eosRxCritAndTxHigh?.alarms).toEqual(['rx-low-alarm', 'tx-high-alarm'])

    // Hardware boolean flags take precedence over numeric comparison (Junos hysteresis boundary)
    const junosBoundaryOk = summarizeOptic({
      present: true,
      thresholds: { rx_low_warn_dbm: -16.0, rx_low_alarm_dbm: -17.0 },
      channels: [{ rx_power_dbm: -16.0, rx_low_warn: false, rx_low_alarm: false, rx_high_warn: false, rx_high_alarm: false }],
    })
    expect(junosBoundaryOk?.severity).toBe('ok')
    expect(junosBoundaryOk?.alarms).toEqual([])

    const junosTxLowAlarm = summarizeOptic({
      present: true,
      thresholds: { tx_low_alarm_dbm: -7.01 },
      channels: [{ rx_power_dbm: -5.0, tx_power_dbm: -7.5, tx_low_alarm: true, tx_low_warn: true }],
    })
    expect(junosTxLowAlarm?.severity).toBe('crit')
    expect(junosTxLowAlarm?.alarms).toEqual(['tx-low-alarm'])

    // Junos INT32_MIN/100 sentinel (-21474836) is ignored as invalid
    const sentinel = summarizeOptic({
      present: true,
      ethernet_pmd: '10GBASE SR',
      thresholds: { rx_low_alarm_dbm: -21474836 },
      channels: [{ rx_power_dbm: -21474836, tx_power_dbm: -21474836 }],
    })
    expect(sentinel?.rxMinDbm).toBeNull()
    expect(sentinel?.txMinDbm).toBeNull()
    expect(sentinel?.thresholds).toBeNull()
    expect(sentinel?.severity).toBe('ok')

    // RX LOS / TX fault always -> crit even without thresholds
    const los = summarizeOptic({
      present: true,
      ethernet_pmd: '10GBASE LR',
      channels: [{ rx_power_dbm: -4.2, rx_los: true }],
    })
    expect(los?.severity).toBe('crit')
    expect(los?.rxLos).toBe(true)

    // Absent optic returns null
    expect(summarizeOptic({ present: false, channels: [] })).toBeNull()
  })

  it('test_packetAndOpticFormatters_coverFullRanges', () => {
    expect(avgPacketBytes(100_000_000, 50_000)).toBe(250)
    expect(avgPacketBytes(100_000_000, 0)).toBeNull()
    expect(avgPacketBytes(null, 50_000)).toBeNull()

    expect(formatPpsCompact(null)).toBe('—')
    expect(formatPpsCompact(0)).toBe('0 pps')
    expect(formatPpsCompact(450)).toBe('450 pps')
    expect(formatPpsCompact(47_203)).toBe('47.2 kpps')
    expect(formatPpsCompact(183_594)).toBe('184 kpps')
    expect(formatPpsCompact(1_420_000)).toBe('1.4 Mpps')

    expect(formatPacketBytes(null)).toBeNull()
    expect(formatPacketBytes(64)).toBe('64 B')
    expect(formatPacketBytes(1108)).toBe('1.1 kB')

    expect(formatOpticPower(null, null)).toBe('—')
    expect(formatOpticPower(-4.26, -4.26)).toBe('-4.3 dBm')
    expect(formatOpticPower(-3.68, -2.35)).toBe('-3.7..-2.4 dBm')
    expect(formatOpticPower(1.2, 2.5)).toBe('+1.2..+2.5 dBm')

    expect(maxSeverity('ok', 'warn')).toBe('warn')
    expect(maxSeverity('warn', 'crit')).toBe('crit')
    expect(maxSeverity('crit', 'ok')).toBe('crit')
  })

  it('test_portHealthAlerts_and_summarizeCircuitHealth_detectActiveRatesOpticsAndMtuMismatch', () => {
    const cleanPort: PortHealthSnapshot = {
      rxPps: 47_200,
      txPps: 183_600,
      avgRxPktBytes: 247,
      avgTxPktBytes: 1108,
      rxErrors: 725_432, // historical cumulative errors only -> ok
      txErrors: 0,
      rxDiscards: 590_557_864,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 1,
      mtu: 9216,
      optic: null,
    }
    expect(portHealthAlerts(cleanPort)).toEqual({ severity: 'ok', reasons: [] })

    const activeErrPort: PortHealthSnapshot = {
      ...cleanPort,
      rxErrorsRate: 3.4,
      rxDiscardsRate: 12,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -13.5,
        rxMaxDbm: -12.18,
        txMinDbm: 0.17,
        txMaxDbm: 0.7,
        rxLos: false,
        txFault: false,
        thresholds: {
          rxHighAlarmDbm: 5.5,
          rxHighWarnDbm: 4.5,
          rxLowWarnDbm: -13.0,
          rxLowAlarmDbm: -16.0,
          txHighAlarmDbm: null,
          txHighWarnDbm: null,
          txLowWarnDbm: null,
          txLowAlarmDbm: null,
        },
        alarms: ['rx-low-warn'],
        severity: 'warn',
      },
    }
    const alerts = portHealthAlerts(activeErrPort, 'UP')
    expect(alerts.severity).toBe('crit')
    expect(alerts.reasons.some((r) => r.includes('errors'))).toBe(true)
    expect(alerts.reasons.some((r) => r.includes('discards'))).toBe(true)
    expect(alerts.reasons).toContain('RX low warning (-13.5 dBm · thr: warn -13.0 / alm -16.0 dBm)')

    // Healthy unthresholded dark-looking reading (-40 dBm without device alarm or RX LOS) does NOT false-alarm
    expect(
      portHealthAlerts(
        {
          ...cleanPort,
          optic: {
            pmd: '100GBASE-ZR',
            vendorPart: null,
            lanes: 4,
            rxMinDbm: -40,
            rxMaxDbm: -40,
            txMinDbm: 0,
            txMaxDbm: 0,
            rxLos: false,
            txFault: false,
            thresholds: null,
            alarms: [],
            severity: 'ok',
          },
        },
        'UP',
      ),
    ).toEqual({ severity: 'ok', reasons: [] })

    // Device-reported TX high alarm formats with threshold
    const txHigh = portHealthAlerts(
      {
        ...cleanPort,
        optic: {
          pmd: '100GBASE-LR4',
          vendorPart: null,
          lanes: 4,
          rxMinDbm: -2.0,
          rxMaxDbm: -1.5,
          txMinDbm: 5.1,
          txMaxDbm: 6.5,
          rxLos: false,
          txFault: false,
          thresholds: {
            rxHighAlarmDbm: null,
            rxHighWarnDbm: null,
            rxLowWarnDbm: null,
            rxLowAlarmDbm: null,
            txHighAlarmDbm: 6.0,
            txHighWarnDbm: 5.0,
            txLowWarnDbm: null,
            txLowAlarmDbm: null,
          },
          alarms: ['tx-high-alarm'],
          severity: 'crit',
        },
      },
      'UP',
    )
    expect(txHigh.severity).toBe('crit')
    expect(txHigh.reasons).toContain('TX high alarm (+6.5 dBm · thr: warn +5.0 / alm +6.0 dBm)')

    // Hardware flag latched inside SFF-8636 hysteresis band (e.g. -7.4 dBm with -7.02/-5.99 limits)
    const hystWarn = portHealthAlerts(
      {
        ...cleanPort,
        optic: {
          pmd: '100GBASE-ER4',
          vendorPart: 'JNP-QSFP-100G-ER',
          lanes: 4,
          rxMinDbm: -8.54,
          rxMaxDbm: -7.37,
          txMinDbm: 0.77,
          txMaxDbm: 2.18,
          rxLos: false,
          txFault: false,
          thresholds: {
            rxHighAlarmDbm: -5.99,
            rxHighWarnDbm: -7.02,
            rxLowWarnDbm: -19.5,
            rxLowAlarmDbm: -20.5,
            txHighAlarmDbm: null,
            txHighWarnDbm: null,
            txLowWarnDbm: null,
            txLowAlarmDbm: null,
          },
          alarms: ['rx-high-warn'],
          severity: 'warn',
        },
      },
      'UP',
    )
    expect(hystWarn.severity).toBe('warn')
    expect(hystWarn.reasons).toContain('RX high warning (-7.4 dBm · thr: warn -7.0 / alm -6.0 dBm)')

    const endA: CircuitEndHealth = {
      ...cleanPort,
      site: 'ory',
      device: 'ory-core-1',
      iface: 'et-0/0/0',
      operState: 'UP',
      capacityBps: 100_000_000_000,
      rxBps: 1_000_000_000,
      txBps: 2_000_000_000,
      stale: false,
      mtu: 9216,
    }
    const endZ: CircuitEndHealth = {
      ...endA,
      site: 'ams',
      device: 'ams-core-1',
      iface: 'et-0/0/1',
      mtu: 1514,
    }
    const summary = summarizeCircuitHealth([endA, endZ])
    expect(summary.mtuMismatch).toBe(true)
    expect(summary.severity).toBe('warn')
    expect(summary.alerts.some((a) => a.includes('MTU mismatch'))).toBe(true)
  })

  it('test_activeErrorRate_and_circuitActiveErrorRate_sumFreshPositiveRatesOnly', () => {
    expect(activeErrorRate(null)).toBe(0)
    expect(activeErrorRate({ rxErrorsRate: 0, txErrorsRate: null })).toBe(0)
    expect(activeErrorRate({ rxErrorsRate: -1, txErrorsRate: NaN })).toBe(0)
    expect(activeErrorRate({ rxErrorsRate: 2.5, txErrorsRate: 1.5 })).toBe(4)

    const baseEnd: CircuitEndHealth = {
      site: 'ory',
      device: 'ory-core-1',
      iface: 'et-0/0/0',
      operState: 'UP',
      capacityBps: 100e9,
      rxBps: 1e9,
      txBps: 1e9,
      stale: false,
      rxPps: null,
      txPps: null,
      avgRxPktBytes: null,
      avgTxPktBytes: null,
      rxErrors: 10,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 3.2,
      txErrorsRate: 0.8,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 0,
      mtu: 9216,
      optic: null,
    }
    expect(circuitActiveErrorRate(null)).toBe(0)
    expect(
      circuitActiveErrorRate({
        severity: 'crit',
        alerts: [],
        mtuMismatch: false,
        ends: [
          baseEnd,
          { ...baseEnd, site: 'ams', rxErrorsRate: 6, txErrorsRate: 0, stale: false },
          { ...baseEnd, site: 'fra2', rxErrorsRate: 99, txErrorsRate: 0, stale: true },
          { ...baseEnd, site: 'lhr1', rxErrorsRate: 42, txErrorsRate: 8, stale: false, adminState: 'DOWN' },
        ],
      }),
    ).toBeCloseTo(10, 5)

    // Admin-down ports suppress active error and discard alerts in portHealthAlerts
    expect(
      portHealthAlerts(
        { ...baseEnd, rxErrorsRate: 15, txErrorsRate: 2, rxDiscardsRate: 25, txDiscardsRate: 5 },
        'DOWN',
        'DOWN',
      ),
    ).toEqual({ severity: 'ok', reasons: [] })
  })

  it('test_circuitActiveErrorRate_foldsFcsWithoutDoubleCounting', () => {
    const end = (overrides: Partial<CircuitEndHealth>): CircuitEndHealth => ({
      site: 'ams1',
      device: 'ams1-core-01',
      iface: 'et-0/0/0',
      operState: 'UP',
      capacityBps: 100e9,
      rxBps: 1e9,
      txBps: 1e9,
      stale: false,
      rxPps: null,
      txPps: null,
      avgRxPktBytes: null,
      avgTxPktBytes: null,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 0,
      mtu: 9216,
      optic: null,
      ...overrides,
    })

    // FCS-only rate is folded in
    expect(
      circuitActiveErrorRate({
        severity: 'crit',
        alerts: [],
        mtuMismatch: false,
        ends: [end({ rxErrorsRate: 0, rxFcsErrorsRate: 1.5, txErrorsRate: 0.5 })],
      }),
    ).toBeCloseTo(2.0, 5)

    // Platform where rxErrorsRate already includes FCS: max(rxErrorsRate, rxFcsErrorsRate) + txErrorsRate
    expect(
      circuitActiveErrorRate({
        severity: 'crit',
        alerts: [],
        mtuMismatch: false,
        ends: [end({ rxErrorsRate: 3.0, rxFcsErrorsRate: 1.5, txErrorsRate: 0.5 })],
      }),
    ).toBeCloseTo(3.5, 5)

    // Platform where rxFcsErrorsRate exceeds rxErrorsRate
    expect(
      circuitActiveErrorRate({
        severity: 'crit',
        alerts: [],
        mtuMismatch: false,
        ends: [end({ rxErrorsRate: 1.0, rxFcsErrorsRate: 2.5, txErrorsRate: 0.5 })],
      }),
    ).toBeCloseTo(3.0, 5)

    // Stale and admin-down ends stay excluded
    expect(
      circuitActiveErrorRate({
        severity: 'crit',
        alerts: [],
        mtuMismatch: false,
        ends: [
          end({ rxFcsErrorsRate: 9.0, stale: true }),
          end({ rxFcsErrorsRate: 7.0, adminState: 'DOWN' }),
        ],
      }),
    ).toBe(0)
  })

  it('test_formatErrorRateCompact_formatsDecimalsIntegersAndThousands', () => {
    expect(formatErrorRateCompact(0.4)).toBe('0.4 err/s')
    expect(formatErrorRateCompact(3.45)).toBe('3.5 err/s')
    expect(formatErrorRateCompact(12.4)).toBe('12 err/s')
    expect(formatErrorRateCompact(1_460)).toBe('1.5k err/s')
  })

  it('test_formatErrorRateCompact_rareErrors_showsFloorInsteadOfZero', () => {
    expect(formatErrorRateCompact(1 / 1800)).toBe('<0.1 err/s')
    expect(formatErrorRateCompact(0.049)).toBe('<0.1 err/s')
    expect(formatErrorRateCompact(0.05)).toBe('0.1 err/s')
    expect(formatErrorRateCompact(0)).toBe('0.0 err/s')
  })

  it('test_isPortLineDown_operDownAndOpticFaults_respectsAdminDownAndStaleAfterDown', () => {
    expect(isPortAdminDown('DOWN')).toBe(true)
    expect(isPortAdminDown('down')).toBe(true)
    expect(isPortAdminDown('UP')).toBe(false)
    expect(isPortAdminDown(null)).toBe(false)

    expect(isPortOperDown('DOWN', 'UP')).toBe(true)
    expect(isPortOperDown('DOWN', null)).toBe(true)
    expect(isPortOperDown('DOWN', 'DOWN')).toBe(false)
    expect(isPortOperDown('NOT_PRESENT', 'UP')).toBe(true)
    expect(isPortOperDown('NOT_PRESENT', 'DOWN')).toBe(false)
    expect(isPortOperDown('UP', 'UP')).toBe(false)

    expect(portHealthAlerts(null, 'DOWN', 'UP')).toEqual({ severity: 'crit', reasons: ['Port DOWN'] })
    expect(portHealthAlerts(null, 'DOWN', null)).toEqual({ severity: 'crit', reasons: ['Port DOWN'] })
    expect(portHealthAlerts(null, 'NOT_PRESENT', 'UP')).toEqual({ severity: 'crit', reasons: ['Port DOWN'] })
    expect(isPortLineDown(null, 'DOWN', 'UP')).toBe(true)
    expect(isPortLineDown(null, 'NOT_PRESENT', 'UP')).toBe(true)

    expect(activeDiscardRate(null)).toBe(0)
    expect(activeDiscardRate({ rxDiscardsRate: 120.5, txDiscardsRate: 30 })).toBeCloseTo(150.5, 5)
    expect(activeDiscardRate({ rxDiscardsRate: -1, txDiscardsRate: NaN })).toBe(0)

    const losHealth: PortHealthSnapshot = {
      rxPps: 0,
      txPps: 0,
      avgRxPktBytes: null,
      avgTxPktBytes: null,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 2,
      mtu: 9216,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -40,
        rxMaxDbm: -40,
        txMinDbm: null,
        txMaxDbm: null,
        rxLos: true,
        txFault: true,
        severity: 'crit',
      },
    }
    expect(portHealthAlerts(losHealth, 'DOWN', 'DOWN')).toEqual({ severity: 'ok', reasons: [] })
    expect(isPortLineDown(losHealth, 'DOWN', 'DOWN')).toBe(false)
    expect(isPortLineDown(losHealth, 'UP', 'UP')).toBe(true)

    const staleDownEnd: CircuitEndHealth = {
      ...losHealth,
      optic: null,
      site: 'ory',
      device: 'ory-core-1',
      iface: 'et-0/0/0',
      operState: 'DOWN',
      adminState: 'UP',
      capacityBps: 100e9,
      rxBps: null,
      txBps: null,
      stale: true,
    }
    const summary = summarizeCircuitHealth([staleDownEnd])
    expect(summary.severity).toBe('crit')
    expect(summary.alerts).toContain('ory-core-1:et-0/0/0 Port DOWN')
    expect(isCircuitDown(summary)).toBe(true)
    expect(isCircuitAllAdminDown(summary)).toBe(false)

    const adminSummary = summarizeCircuitHealth([{ ...staleDownEnd, adminState: 'DOWN', stale: false }])
    expect(adminSummary.severity).toBe('ok')
    expect(adminSummary.alerts).toEqual([])
    expect(isCircuitDown(adminSummary)).toBe(false)
    expect(isCircuitAllAdminDown(adminSummary)).toBe(true)
    expect(isCircuitDown(null)).toBe(false)
    expect(isCircuitAllAdminDown(null)).toBe(false)
  })

  it('test_portHealthAlerts_flagsDegradedLagAndOutSyncLacp', () => {
    const base: PortHealthSnapshot = {
      rxPps: null,
      txPps: null,
      avgRxPktBytes: null,
      avgTxPktBytes: null,
      rxErrors: null,
      txErrors: null,
      rxDiscards: null,
      txDiscards: null,
      rxErrorsRate: null,
      txErrorsRate: null,
      rxDiscardsRate: null,
      txDiscardsRate: null,
      carrierTransitions: null,
      mtu: null,
      optic: null,
    }
    const lagWarn = portHealthAlerts(
      {
        ...base,
        lag: { type: 'LACP', speedBps: 25e9, minLinks: 2, members: ['Ethernet11', 'Ethernet12'], activeMembers: 1, degraded: true },
      },
      'UP',
    )
    expect(lagWarn.severity).toBe('warn')
    expect(lagWarn.reasons.some((r) => r.includes('LAG degraded') && r.includes('1/2'))).toBe(true)

    const lagCrit = portHealthAlerts(
      {
        ...base,
        lag: { type: 'LACP', speedBps: null, minLinks: 1, members: ['Ethernet11', 'Ethernet12'], activeMembers: 0, degraded: true },
      },
      'DOWN',
    )
    expect(lagCrit.severity).toBe('crit')

    const lacpFault = portHealthAlerts(
      {
        ...base,
        lacp: { bundle: 'Port-Channel11', syncState: 'OUT_SYNC', activity: 'ACTIVE', collecting: false, distributing: false },
      },
      'UP',
    )
    expect(lacpFault.severity).toBe('warn')
    expect(lacpFault.reasons.some((r) => r.includes('LACP') && r.includes('OUT_SYNC'))).toBe(true)
  })

  it('test_portHealthAlerts_and_circuitBfdStatus_detectDownAndRecentFlaps', () => {
    const nowMs = Date.parse('2026-11-30T12:00:00Z')
    const recentFail = new Date(nowMs - 5 * 60 * 1000).toISOString()
    const oldFail = new Date(nowMs - 3 * 60 * 60 * 1000).toISOString()

    const base: PortHealthSnapshot = {
      rxPps: null,
      txPps: null,
      avgRxPktBytes: null,
      avgTxPktBytes: null,
      rxErrors: null,
      txErrors: null,
      rxDiscards: null,
      txDiscards: null,
      rxErrorsRate: null,
      txErrorsRate: null,
      rxDiscardsRate: null,
      txDiscardsRate: null,
      carrierTransitions: null,
      mtu: null,
      optic: null,
    }

    const downBfd: BfdPortSummary = {
      state: 'DOWN',
      localDiag: 'CONTROL_DETECTION_TIME_EXPIRED',
      failureTransitions: 4,
      lastFailureTime: recentFail,
      protocols: ['ISIS'],
      stale: false,
    }
    const downAlert = portHealthAlerts({ ...base, bfd: downBfd }, 'UP', undefined, nowMs)
    expect(downAlert.severity).toBe('crit')
    expect(downAlert.reasons.some((r) => r.includes('BFD DOWN') && r.includes('CONTROL_DETECTION_TIME_EXPIRED'))).toBe(true)
    expect(portHealthAlerts({ ...base, bfd: downBfd }, 'DOWN', 'DOWN', nowMs)).toEqual({ severity: 'ok', reasons: [] })

    const flappedBfd: BfdPortSummary = {
      state: 'UP',
      localDiag: 'NO_DIAGNOSTIC',
      failureTransitions: 2,
      lastFailureTime: recentFail,
      protocols: ['ISIS', 'BGP'],
      stale: false,
    }
    const flapAlert = portHealthAlerts({ ...base, bfd: flappedBfd }, 'UP', undefined, nowMs)
    expect(flapAlert.severity).toBe('warn')
    expect(flapAlert.reasons.some((r) => r.includes('BFD flapped') && r.includes('2×'))).toBe(true)

    const quietBfd: BfdPortSummary = {
      state: 'UP',
      localDiag: 'NO_DIAGNOSTIC',
      failureTransitions: 2,
      lastFailureTime: oldFail,
      protocols: ['ISIS'],
      stale: false,
    }
    expect(portHealthAlerts({ ...base, bfd: quietBfd }, 'UP', undefined, nowMs)).toEqual({ severity: 'ok', reasons: [] })

    const makeEnd = (bfd: BfdPortSummary | null, stale = false, adminState: string | null = 'UP'): CircuitEndHealth => ({
      ...base,
      bfd,
      site: 'ams1',
      device: 'ams-rt1',
      iface: 'et-0/0/2',
      operState: 'UP',
      adminState,
      capacityBps: 100e9,
      rxBps: 1e9,
      txBps: 1e9,
      stale,
    })

    expect(circuitBfdStatus(summarizeCircuitHealth([makeEnd(downBfd)]), nowMs)).toBe('down')
    expect(circuitBfdStatus(summarizeCircuitHealth([makeEnd(downBfd, false, 'DOWN')]), nowMs)).toBeNull()
    expect(circuitBfdStatus(summarizeCircuitHealth([makeEnd(flappedBfd)]), nowMs)).toBe('flapped')
    expect(circuitBfdStatus(summarizeCircuitHealth([makeEnd(quietBfd)]), nowMs)).toBe('up')
    expect(circuitBfdStatus(summarizeCircuitHealth([makeEnd(null)]), nowMs)).toBeNull()
    expect(circuitBfdStatus(summarizeCircuitHealth([makeEnd(downBfd, true)]), nowMs)).toBeNull()
  })

  it('test_isBfdRecentlyFlapped_zeroTransitionsWithRecentFailure_countsAsFlap', () => {
    // IOS-XR re-creates a failed session: the new one keeps the failure time but restarts its counter at 0.
    const nowMs = Date.parse('2026-12-16T02:05:00Z')
    const bfd: BfdPortSummary = {
      state: 'UP', localDiag: 'NO_DIAGNOSTIC', failureTransitions: 0,
      lastFailureTime: '2026-12-16T02:01:50Z', protocols: [], stale: false,
    }
    expect(isBfdRecentlyFlapped(bfd, nowMs)).toBe(true)
    expect(isBfdRecentlyFlapped(bfd, nowMs + 15 * 60 * 1000)).toBe(false)
    expect(isBfdRecentlyFlapped({ ...bfd, lastFailureTime: null }, nowMs)).toBe(false)
  })

  it('test_computeOpticGauge_mapsZonesMarkersPartialThresholdsAndOverflow', () => {
    // Full 5-zone ER4 high-alarm overload (-8.04..-5.56 dBm vs -20.5/-19.5 .. -7.02/-5.99)
    const er4Overload = computeOpticGauge({
      minDbm: -8.04,
      maxDbm: -5.56,
      lowAlarmDbm: -20.5,
      lowWarnDbm: -19.5,
      highWarnDbm: -7.02,
      highAlarmDbm: -5.99,
    })
    expect(er4Overload).not.toBeNull()
    expect(er4Overload!.zones.map((z) => [z.kind, z.startPct, z.endPct])).toEqual([
      ['crit', 0, 12],
      ['warn', 12, 24],
      ['ok', 24, 76],
      ['warn', 76, 88],
      ['crit', 88, 100],
    ])
    // minDbm (-8.04) is inside the green ok zone (24..76); maxDbm (-5.56) is inside right crit zone (>88)
    expect(er4Overload!.minPct).toBeGreaterThan(24)
    expect(er4Overload!.minPct).toBeLessThan(76)
    expect(er4Overload!.maxPct).toBeGreaterThan(88)
    expect(er4Overload!.maxPct).toBeLessThanOrEqual(100)

    // DE-CIX LR4 in low-warn amber zone (-12.99..-12.13 vs -13.61/-10.6 .. +4.5/+5.5)
    const decixWarn = computeOpticGauge({
      minDbm: -12.99,
      maxDbm: -12.13,
      lowAlarmDbm: -13.61,
      lowWarnDbm: -10.6,
      highWarnDbm: 4.5,
      highAlarmDbm: 5.5,
    })
    expect(decixWarn!.minPct).toBeGreaterThan(12)
    expect(decixWarn!.maxPct).toBeLessThan(24)

    // Partial thresholds (low only: no high limits) -> 3 zones [crit 0..12, warn 12..24, ok 24..100]
    const lowOnly = computeOpticGauge({
      minDbm: -40,
      maxDbm: -40,
      lowAlarmDbm: -17.0,
      lowWarnDbm: -16.0,
      highWarnDbm: null,
      highAlarmDbm: null,
    })
    expect(lowOnly!.zones.map((z) => [z.kind, z.startPct, z.endPct])).toEqual([
      ['crit', 0, 12],
      ['warn', 12, 24],
      ['ok', 24, 100],
    ])
    // Extreme dark reading clamps cleanly to 0%
    expect(lowOnly!.minPct).toBe(0)
    expect(lowOnly!.maxPct).toBe(0)

    // Missing thresholds or malformed inverted limits -> null
    expect(
      computeOpticGauge({
        minDbm: -5,
        maxDbm: -5,
        lowAlarmDbm: null,
        lowWarnDbm: null,
        highWarnDbm: null,
        highAlarmDbm: null,
      }),
    ).toBeNull()
    expect(
      computeOpticGauge({
        minDbm: -5,
        maxDbm: -5,
        lowAlarmDbm: 5,
        lowWarnDbm: 6,
        highWarnDbm: -5,
        highAlarmDbm: -4,
      }),
    ).toBeNull()
  })

  it('test_portCritOptic_and_circuitCritOpticAlert_flagsUpCritAlarmsAndSuppressesDownStaleAdmin', () => {
    const base: PortHealthSnapshot = {
      rxPps: 1000,
      txPps: 1000,
      avgRxPktBytes: 500,
      avgTxPktBytes: 500,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 0,
      mtu: 9216,
      optic: null,
    }
    const rxLowAlarm: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -14.2,
        rxMaxDbm: -13.1,
        txMinDbm: -1.2,
        txMaxDbm: -0.9,
        rxLos: false,
        txFault: false,
        alarms: ['rx-low-alarm'],
        severity: 'crit',
      },
    }
    const txHighAlarm: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-ER4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -6.0,
        rxMaxDbm: -5.5,
        txMinDbm: 5.5,
        txMaxDbm: 6.2,
        rxLos: false,
        txFault: false,
        alarms: ['tx-high-alarm'],
        severity: 'crit',
      },
    }
    const rxWarnOnly: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -10.5,
        rxMaxDbm: -10.1,
        txMinDbm: -1.0,
        txMaxDbm: -0.8,
        rxLos: false,
        txFault: false,
        alarms: ['rx-low-warn'],
        severity: 'warn',
      },
    }
    const losOptic: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -40,
        rxMaxDbm: -40,
        txMinDbm: -1.0,
        txMaxDbm: -0.8,
        rxLos: true,
        txFault: false,
        alarms: ['rx-low-alarm'],
        severity: 'crit',
      },
    }
    const fallbackCritOptic: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -15,
        rxMaxDbm: -15,
        txMinDbm: null,
        txMaxDbm: null,
        rxLos: false,
        txFault: false,
        severity: 'crit',
      },
    }

    expect(portCritOpticLabels(rxLowAlarm, 'UP', 'UP')).toEqual(['RX LOW'])
    expect(portCritOpticLabels(txHighAlarm, 'UP', 'UP')).toEqual(['TX HIGH'])
    expect(
      portCritOpticLabels(
        {
          ...base,
          optic: { ...rxLowAlarm.optic!, alarms: ['rx-high-alarm', 'tx-low-alarm'] },
        },
        'UP',
        'UP',
      ),
    ).toEqual(['RX HIGH', 'TX LOW'])
    expect(portCritOpticLabels(rxWarnOnly, 'UP', 'UP')).toEqual([])
    expect(portCritOpticLabels(fallbackCritOptic, 'UP', 'UP')).toEqual(['OPTIC ALM'])

    // Suppressed when admin-down, oper-down, or RX LOS / TX fault (handled by DOWN tier)
    expect(portCritOpticLabels(rxLowAlarm, 'UP', 'DOWN')).toEqual([])
    expect(portCritOpticLabels(rxLowAlarm, 'DOWN', 'UP')).toEqual([])
    expect(portCritOpticLabels(losOptic, 'UP', 'UP')).toEqual([])
    expect(portCritOpticLabels(null, 'UP', 'UP')).toEqual([])

    const makeEnd = (snap: PortHealthSnapshot, opts: { stale?: boolean; adminState?: string | null; operState?: string | null } = {}): CircuitEndHealth => ({
      ...snap,
      site: 'AMS1',
      device: 'ams1-core-01',
      iface: 'et-0/0/1',
      operState: opts.operState ?? 'UP',
      adminState: opts.adminState ?? 'UP',
      capacityBps: 100e9,
      rxBps: 1e9,
      txBps: 1e9,
      stale: opts.stale ?? false,
    })

    expect(circuitCritOpticAlert(null)).toBeNull()
    expect(circuitCritOpticAlert(summarizeCircuitHealth([makeEnd(rxLowAlarm)]))).toBe('RX LOW')
    expect(circuitCritOpticAlert(summarizeCircuitHealth([makeEnd(rxLowAlarm, { stale: true })]))).toBeNull()
    expect(circuitCritOpticAlert(summarizeCircuitHealth([makeEnd(rxLowAlarm, { adminState: 'DOWN' })]))).toBeNull()
    expect(circuitCritOpticAlert(summarizeCircuitHealth([makeEnd(rxLowAlarm), makeEnd(txHighAlarm)]))).toBe('OPTIC ALM')
    expect(circuitCritOpticAlert(summarizeCircuitHealth([makeEnd(rxWarnOnly)]))).toBeNull()

    const cdrLolPort: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -3,
        rxMaxDbm: -2,
        txMinDbm: 0,
        txMaxDbm: 1,
        rxLos: false,
        txFault: false,
        rxCdrLol: true,
        alarms: [],
        severity: 'crit',
      },
    }
    const faultPort: PortHealthSnapshot = {
      ...base,
      optic: {
        ...cdrLolPort.optic!,
        rxCdrLol: false,
        faultCondition: true,
      },
    }
    expect(portCritOpticLabels(cdrLolPort, 'UP', 'UP')).toEqual(['CDR LOL'])
    expect(
      portCritOpticLabels(
        { ...cdrLolPort, optic: { ...cdrLolPort.optic!, alarms: undefined } },
        'UP',
        'UP',
      ),
    ).toEqual(['CDR LOL'])
    expect(portCritOpticLabels(faultPort, 'UP', 'UP')).toEqual(['OPTIC FAULT'])
    expect(
      portCritOpticLabels(
        { ...cdrLolPort, optic: { ...cdrLolPort.optic!, alarms: ['rx-low-alarm'] } },
        'UP',
        'UP',
      ),
    ).toEqual(['CDR LOL', 'RX LOW'])
    expect(portCritOpticLabels(cdrLolPort, 'UP', 'DOWN')).toEqual([])
    expect(portCritOpticLabels(cdrLolPort, 'DOWN', 'UP')).toEqual([])
    expect(portCritOpticLabels(faultPort, 'NOT_PRESENT', 'UP')).toEqual([])
    expect(
      portCritOpticLabels({ ...cdrLolPort, optic: { ...cdrLolPort.optic!, rxLos: true } }, 'UP', 'UP'),
    ).toEqual([])
    expect(circuitCritOpticAlert(summarizeCircuitHealth([makeEnd(cdrLolPort)]))).toBe('CDR LOL')
    expect(circuitCritOpticAlert(summarizeCircuitHealth([makeEnd(faultPort)]))).toBe('OPTIC FAULT')
  })

  it('test_summarizeOptic_nonDomAllZeroThresholds_ignoresAlarmsAndSentinelPowers', () => {
    // Exact IOS-XR 25.2.2 non-DOM SFP payload (e.g. rtr-pe-sof05:GigabitEthernet0/0/0/6)
    const nonDom = summarizeOptic({
      present: true,
      form_factor: 'SFP',
      ethernet_pmd: '1G SFP',
      vendor_part: 'GLC-TE',
      thresholds: {
        rx_high_alarm_dbm: 0,
        rx_high_warn_dbm: 0,
        rx_low_warn_dbm: 0,
        rx_low_alarm_dbm: 0,
        tx_high_alarm_dbm: 0,
        tx_high_warn_dbm: 0,
        tx_low_warn_dbm: 0,
        tx_low_alarm_dbm: 0,
      },
      channels: [{ rx_power_dbm: 0, tx_power_dbm: 0, rx_los: false, tx_fault: false }],
    })
    expect(nonDom).toEqual({
      pmd: '1G-SFP',
      vendorPart: 'GLC-TE',
      lanes: 1,
      rxMinDbm: null,
      rxMaxDbm: null,
      txMinDbm: null,
      txMaxDbm: null,
      rxLos: false,
      txFault: false,
      domSupported: false,
      thresholds: null,
      alarms: [],
      severity: 'ok',
    })

    const port: PortHealthSnapshot = {
      rxPps: 1000,
      txPps: 1000,
      avgRxPktBytes: 500,
      avgTxPktBytes: 500,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 0,
      mtu: 1500,
      optic: nonDom,
    }
    expect(portHealthAlerts(port, 'UP', 'UP')).toEqual({ severity: 'ok', reasons: [] })
    expect(portCritOpticLabels(port, 'UP', 'UP')).toEqual([])
    expect(
      circuitCritOpticAlert(
        summarizeCircuitHealth([
          {
            ...port,
            site: 'sof',
            device: 'rtr-pe-sof05',
            iface: 'GigabitEthernet0/0/0/6',
            operState: 'UP',
            adminState: 'UP',
            capacityBps: 1e9,
            rxBps: 1e6,
            txBps: 1e6,
            stale: false,
          },
        ]),
      ),
    ).toBeNull()
  })

  it('test_summarizeOptic_degenerateAndPartialThresholds_sanitizesPerAxisAndPreservesValidZeroPower', () => {
    // SFF-8472 0x0000 (-40 dBm) and unprogrammed 0xFFFF (+8.16 dBm) constant thresholds
    const minus40 = summarizeOptic({
      present: true,
      form_factor: 'SFP',
      thresholds: {
        rx_high_alarm_dbm: -40,
        rx_high_warn_dbm: -40,
        rx_low_warn_dbm: -40,
        rx_low_alarm_dbm: -40,
        tx_high_alarm_dbm: -40,
        tx_high_warn_dbm: -40,
        tx_low_warn_dbm: -40,
        tx_low_alarm_dbm: -40,
      },
      channels: [{ rx_power_dbm: -40, tx_power_dbm: -40 }],
    })
    expect(minus40).toMatchObject({
      rxMinDbm: null,
      txMinDbm: null,
      domSupported: false,
      thresholds: null,
      alarms: [],
      severity: 'ok',
    })

    const ffff = summarizeOptic({
      present: true,
      form_factor: 'SFP',
      thresholds: {
        rx_high_alarm_dbm: 8.16,
        rx_high_warn_dbm: 8.16,
        rx_low_warn_dbm: 8.16,
        rx_low_alarm_dbm: 8.16,
      },
      channels: [{ rx_power_dbm: 8.16 }],
    })
    expect(ffff).toMatchObject({
      rxMinDbm: null,
      domSupported: false,
      thresholds: null,
      alarms: [],
      severity: 'ok',
    })

    // Inverted thresholds (low > high) and within-side inverted (lowAlarm > lowWarn) rejected
    const inverted = summarizeOptic({
      present: true,
      thresholds: {
        rx_low_alarm_dbm: 5,
        rx_low_warn_dbm: 6,
        rx_high_warn_dbm: -5,
        rx_high_alarm_dbm: -4,
        tx_low_alarm_dbm: -10,
        tx_low_warn_dbm: -12,
        tx_high_warn_dbm: 2,
        tx_high_alarm_dbm: 3,
      },
      channels: [{ rx_power_dbm: -3.5, tx_power_dbm: -1.2 }],
    })
    expect(inverted?.thresholds).toBeNull()
    expect(inverted?.alarms).toEqual([])
    expect(inverted?.severity).toBe('ok')
    expect(inverted?.rxMinDbm).toBe(-3.5)
    expect(inverted?.txMinDbm).toBe(-1.2)
    expect(inverted?.domSupported).toBeUndefined()

    // Valid alarms (-13.9 / +2.0) with unpopulated 0 / 0 warnings -> keep valid alarms, drop 0/0 warnings
    const alarmOnly = summarizeOptic({
      present: true,
      thresholds: {
        rx_low_alarm_dbm: -13.9,
        rx_low_warn_dbm: 0,
        rx_high_warn_dbm: 0,
        rx_high_alarm_dbm: 2.0,
      },
      channels: [{ rx_power_dbm: -3.5 }],
    })
    expect(alarmOnly?.thresholds).toEqual({
      rxLowAlarmDbm: -13.9,
      rxLowWarnDbm: null,
      rxHighWarnDbm: null,
      rxHighAlarmDbm: 2.0,
      txLowAlarmDbm: null,
      txLowWarnDbm: null,
      txHighWarnDbm: null,
      txHighAlarmDbm: null,
    })
    expect(alarmOnly?.alarms).toEqual([])
    expect(alarmOnly?.severity).toBe('ok')

    // Asymmetric: valid RX thresholds + all-zero TX thresholds -> RX alarms work, TX ignored
    const asymmetric = summarizeOptic({
      present: true,
      thresholds: {
        rx_low_alarm_dbm: -14.0,
        rx_low_warn_dbm: -10.0,
        rx_high_warn_dbm: -1.0,
        rx_high_alarm_dbm: 2.0,
        tx_low_alarm_dbm: 0,
        tx_low_warn_dbm: 0,
        tx_high_warn_dbm: 0,
        tx_high_alarm_dbm: 0,
      },
      channels: [{ rx_power_dbm: -15.0, tx_power_dbm: 0 }],
    })
    expect(asymmetric?.thresholds).toEqual({
      rxLowAlarmDbm: -14.0,
      rxLowWarnDbm: -10.0,
      rxHighWarnDbm: -1.0,
      rxHighAlarmDbm: 2.0,
      txLowAlarmDbm: null,
      txLowWarnDbm: null,
      txHighWarnDbm: null,
      txHighAlarmDbm: null,
    })
    expect(asymmetric?.rxMinDbm).toBe(-15.0)
    expect(asymmetric?.txMinDbm).toBeNull()
    expect(asymmetric?.alarms).toEqual(['rx-low-alarm'])
    expect(asymmetric?.severity).toBe('crit')
    expect(asymmetric?.domSupported).toBeUndefined()

    // Real DOM optic with legitimate 0.0 dBm TX power retains 0.0 dBm and has no domSupported=false
    const validZeroTx = summarizeOptic({
      present: true,
      thresholds: {
        rx_low_alarm_dbm: -14.0,
        rx_high_alarm_dbm: 2.0,
        tx_low_alarm_dbm: -7.0,
        tx_high_alarm_dbm: 2.0,
      },
      channels: [{ rx_power_dbm: -2.5, tx_power_dbm: 0 }],
    })
    expect(validZeroTx?.txMinDbm).toBe(0)
    expect(validZeroTx?.alarms).toEqual([])
    expect(validZeroTx?.domSupported).toBeUndefined()

    // Unthresholded optic (EOS 4.28) with legitimate 0.0 dBm TX retains 0.0 dBm
    const eosZeroTx = summarizeOptic({
      present: true,
      channels: [{ rx_power_dbm: -3.0, tx_power_dbm: 0 }],
    })
    expect(eosZeroTx?.txMinDbm).toBe(0)
    expect(eosZeroTx?.alarms).toEqual([])
    expect(eosZeroTx?.domSupported).toBeUndefined()
  })

  it('test_summarizeOptic_explicitDomUnsupportedAndContradictoryFlags_preservesL1Pins', () => {
    // Explicit dom_supported: false suppresses power/thresholds/alarms but preserves hardware RX LOS
    const explicitNoDom = summarizeOptic({
      present: true,
      dom_supported: false,
      ethernet_pmd: '1000BASE LX',
      thresholds: {
        rx_low_alarm_dbm: -15.0,
        rx_high_alarm_dbm: 2.0,
      },
      channels: [{ rx_power_dbm: -40, tx_power_dbm: 0, rx_low_alarm: true, rx_los: true, tx_fault: false }],
    })
    expect(explicitNoDom).toMatchObject({
      pmd: '1000BASE-LX',
      rxMinDbm: null,
      txMinDbm: null,
      rxLos: true,
      txFault: false,
      domSupported: false,
      thresholds: null,
      alarms: [],
      severity: 'crit',
    })

    // Single-lane contradictory low + high flags (floating 0xFF non-DOM register) ignored
    const contradictory = summarizeOptic({
      present: true,
      channels: [
        {
          rx_power_dbm: 0,
          tx_power_dbm: 0,
          rx_low_alarm: true,
          rx_high_alarm: true,
          tx_low_warn: true,
          tx_high_warn: true,
        },
      ],
    })
    expect(contradictory?.alarms).toEqual([])
    expect(contradictory?.severity).toBe('ok')

    // Multi-lane non-contradictory (lane 0 low, lane 1 high) still reports both alarms
    const multiLane = summarizeOptic({
      present: true,
      channels: [
        { rx_power_dbm: -15.0, rx_low_alarm: true, rx_high_alarm: false },
        { rx_power_dbm: 6.0, rx_low_alarm: false, rx_high_alarm: true },
      ],
    })
    expect(multiLane?.alarms).toEqual(['rx-low-alarm', 'rx-high-alarm'])
    expect(multiLane?.severity).toBe('crit')

    // Hardware flags on an axis whose thresholds are degenerate (0/0/0/0) are ignored
    const flagsOnDegenerate = summarizeOptic({
      present: true,
      thresholds: {
        rx_low_alarm_dbm: 0,
        rx_low_warn_dbm: 0,
        rx_high_warn_dbm: 0,
        rx_high_alarm_dbm: 0,
      },
      channels: [{ rx_power_dbm: 0, rx_low_alarm: true, rx_high_alarm: false }],
    })
    expect(flagsOnDegenerate?.alarms).toEqual([])
    expect(flagsOnDegenerate?.severity).toBe('ok')
    expect(flagsOnDegenerate?.domSupported).toBe(false)
  })

  it('test_normalizeOpticPmd_vendorPartFallbackAndGenericDrop', () => {
    // Arista EOS & Junos Evo ETH_UNDEFINED optics recover real reach/type from vendor_part
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'SFP28', 'SFP-25G-SR')).toBe('SFP-25G-SR')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'QSFP28', 'QSFP-100G-SWDM4')).toBe('QSFP-100G-SWDM4')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'SFP28', 'SFP-25G-MR-XSR')).toBe('SFP-25G-MR-XSR')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'QSFP28', 'QSFP-100G-DR')).toBe('QSFP-100G-DR')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'SFP_PLUS', 'SFP-10G-LRL')).toBe('SFP-10G-LRL')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'QSFP28', 'QSFP-100G-LRL4')).toBe('QSFP-100G-LRL4')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'QSFP56_DD_TYPE1', 'QDD-400G-SRBD')).toBe('QDD-400G-SRBD')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'OTHER', 'SFP-1G-SX')).toBe('SFP-1G-SX')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'OTHER', 'SFP-1G-LX')).toBe('SFP-1G-LX')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'OTHER', 'SFP-1G-T')).toBe('SFP-1G-T')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'OTHER', 'SFP-T')).toBe('SFP-T')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'OTHER', 'SRX-SFP-1GE-SX-P')).toBe('SRX-SFP-1GE-SX-P')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'OTHER', 'ESFP-GE-SX-MM850')).toBe('ESFP-GE-SX-MM850')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'QSFP28', 'QSFP-100G-ZR4')).toBe('QSFP-100G-ZR4')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'QSFP28', 'QSFP-100G-ER4L')).toBe('QSFP-100G-ER4L')

    // Opaque SKUs fall back to meaningful form_factor and drop OTHER / UNSUPPORTED
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'QSFP28', '1G1QVA')).toBe('QSFP28')
    expect(normalizeOpticPmd('ETH_UNDEFINED', 'OTHER', '740-172665')).toBeNull()
    expect(normalizeOpticPmd('UNKNOWN CABLE', 'UNSUPPORTED', null)).toBeNull()

    // Explicit ethernet_pmd always wins over vendor_part
    expect(normalizeOpticPmd('ETH_100GBASE_LR4', 'QSFP28', 'JNP-QSFP-100G-LR')).toBe('100GBASE-LR4')

    // summarizeOptic forwards vendor_part into normalizeOpticPmd
    const zr4 = summarizeOptic({
      present: true,
      ethernet_pmd: 'ETH_UNDEFINED',
      form_factor: 'QSFP28',
      vendor_part: 'QSFP-100G-ZR4',
      channels: [{ rx_power_dbm: -18.4, tx_power_dbm: 2.1 }],
    })
    expect(zr4?.pmd).toBe('QSFP-100G-ZR4')
    expect(zr4?.vendorPart).toBe('QSFP-100G-ZR4')
  })

  it('test_lookupOptic_matchesExactCaseInsensitiveAndLane1Suffix', () => {
    const sample = summarizeOptic({
      present: true,
      ethernet_pmd: 'ETH_UNDEFINED',
      form_factor: 'QSFP28',
      vendor_part: 'QSFP-100G-SWDM4',
      channels: [{ rx_power_dbm: -2.5, tx_power_dbm: -1.1 }],
    })!
    const map = { 'Ethernet49/1': sample, 'TenGigE0/0/0/3': sample }
    expect(lookupOptic(undefined, 'Ethernet49/1')).toBeNull()
    expect(lookupOptic(map, 'Ethernet49/1')?.key).toBe('Ethernet49/1')
    expect(lookupOptic(map, 'ethernet49')?.key).toBe('Ethernet49/1')
    expect(lookupOptic(map, 'tengige0/0/0/3')?.key).toBe('TenGigE0/0/0/3')
    expect(lookupOptic(map, 'Ethernet50')).toBeNull()
  })

  it('fmtDbm puts a plus sign on positive values only', () => {
    expect(fmtDbm(1.23)).toBe('+1.2')
    expect(fmtDbm(-3.44)).toBe('-3.4')
    expect(fmtDbm(0)).toBe('0.0')
  })

  it('test_summarizeOptic_extendedDomTempVoltFecAndCdrLol_populatesAndElevatesSeverity', () => {
    const optic = summarizeOptic({
      present: true,
      ethernet_pmd: '100GBASE LR4',
      temperature_c: 38.4,
      supply_voltage_v: 3.31,
      fec_mode: 'FEC_RS',
      fec_status: 'FEC_STATUS_LOCKED',
      fec_corrected_bits: 1200,
      fec_uncorrectable_blocks: 5,
      channels: [{ rx_power_dbm: -2.1, rx_cdr_lol: true }],
    })
    expect(optic).not.toBeNull()
    expect(optic?.temperatureC).toBe(38.4)
    expect(optic?.supplyVoltageV).toBe(3.31)
    expect(optic?.fecMode).toBe('FEC_RS')
    expect(optic?.fecStatus).toBe('FEC_STATUS_LOCKED')
    expect(optic?.fecCorrectedBits).toBe(1200)
    expect(optic?.fecUncorrectableBlocks).toBe(5)
    expect(optic?.rxCdrLol).toBe(true)
    expect(optic?.severity).toBe('crit')

    // Cumulative FEC uncorrectable blocks alone must NOT raise a permanent optic alarm
    const fecOnly = summarizeOptic({
      present: true,
      ethernet_pmd: '100GBASE LR4',
      fec_mode: 'FEC_RS',
      fec_status: 'FEC_STATUS_LOCKED',
      fec_uncorrectable_blocks: 12,
      channels: [{ rx_power_dbm: -2.1 }],
    })
    expect(fecOnly?.fecUncorrectableBlocks).toBe(12)
    expect(fecOnly?.severity).toBe('ok')

    // Live hardware fault_condition elevates severity to crit
    const faulted = summarizeOptic({
      present: true,
      ethernet_pmd: '100GBASE LR4',
      fault_condition: true,
      channels: [{ rx_power_dbm: -2.1 }],
    })
    expect(faulted?.faultCondition).toBe(true)
    expect(faulted?.severity).toBe('crit')

    // Out-of-range sentinel temperature/voltage values are dropped to null
    const sentinels = summarizeOptic({
      present: true,
      temperature_c: -999,
      supply_voltage_v: 0,
      channels: [{ rx_power_dbm: -2.1 }],
    })
    expect(sentinels?.temperatureC).toBeNull()
    expect(sentinels?.supplyVoltageV).toBeNull()

    const highVoltSentinel = summarizeOptic({
      present: true,
      temperature_c: 130,
      supply_voltage_v: 99,
      channels: [{ rx_power_dbm: -2.1 }],
    })
    expect(highVoltSentinel?.temperatureC).toBeNull()
    expect(highVoltSentinel?.supplyVoltageV).toBeNull()
  })

  it('test_portHealthAlerts_fcsPauseCdrLolAndFaultCondition_producesExpectedSeverityAndReasons', () => {
    const base: PortHealthSnapshot = {
      rxPps: 1000,
      txPps: 1000,
      avgRxPktBytes: 500,
      avgTxPktBytes: 500,
      rxErrors: 0,
      txErrors: 0,
      rxDiscards: 0,
      txDiscards: 0,
      rxErrorsRate: 0,
      txErrorsRate: 0,
      rxDiscardsRate: 0,
      txDiscardsRate: 0,
      carrierTransitions: 0,
      mtu: 9216,
      optic: null,
    }

    expect(activeFcsErrorRate(null)).toBe(0)
    expect(activeFcsErrorRate({ rxFcsErrorsRate: 1.5 })).toBe(1.5)
    expect(activePauseRate(null)).toBe(0)
    expect(activePauseRate({ rxPausePps: 42, txPausePps: 8 })).toBe(50)

    const fcsAlert = portHealthAlerts({ ...base, rxFcsErrorsRate: 1.5 }, 'UP')
    expect(fcsAlert.severity).toBe('crit')
    expect(fcsAlert.reasons).toContain('Active FCS/CRC errors (1.5/s)')

    const rareError = portHealthAlerts({ ...base, rxErrorsRate: 1 / 1800 }, 'UP')
    expect(rareError.severity).toBe('crit')
    expect(rareError.reasons).toContain('Active errors (<0.1/s)')

    const erredThenDown = portHealthAlerts({ ...base, rxErrorsRate: 0.5, rxFcsErrorsRate: 0.5 }, 'DOWN')
    expect(erredThenDown).toEqual({ severity: 'crit', reasons: ['Port DOWN'] })

    const pauseAlert = portHealthAlerts({ ...base, rxPausePps: 42 }, 'UP')
    expect(pauseAlert.severity).toBe('warn')
    expect(pauseAlert.reasons).toContain('Pause frames (42/s)')

    const cdrLolOptic: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -2.1,
        rxMaxDbm: -2.1,
        txMinDbm: 0,
        txMaxDbm: 0,
        rxLos: false,
        txFault: false,
        rxCdrLol: true,
        alarms: [],
        severity: 'crit',
      },
    }
    const cdrUp = portHealthAlerts(cdrLolOptic, 'UP', 'UP')
    expect(cdrUp.severity).toBe('crit')
    expect(cdrUp.reasons).toContain('RX CDR LOL')
    expect(portHealthAlerts(cdrLolOptic, 'UP', 'DOWN')).toEqual({ severity: 'ok', reasons: [] })
    expect(portHealthAlerts(cdrLolOptic, 'DOWN', 'UP')).toEqual({ severity: 'crit', reasons: ['Port DOWN'] })

    const faultOptic: PortHealthSnapshot = {
      ...base,
      optic: {
        pmd: '100GBASE-LR4',
        vendorPart: null,
        lanes: 4,
        rxMinDbm: -2.1,
        rxMaxDbm: -2.1,
        txMinDbm: 0,
        txMaxDbm: 0,
        rxLos: false,
        txFault: false,
        faultCondition: true,
        alarms: [],
        severity: 'crit',
      },
    }
    const faultUp = portHealthAlerts(faultOptic, 'UP', 'UP')
    expect(faultUp.severity).toBe('crit')
    expect(faultUp.reasons).toContain('Optic fault')
  })

  it('test_formatBfdTimers_microsecondsAndMultiplier_formatsCompact', () => {
    expect(formatBfdTimers(null)).toBeNull()
    expect(
      formatBfdTimers({ desiredMinTxUs: 100_000, remoteMinRxUs: 100_000, detectionMultiplier: 3 }),
    ).toBe('100ms × 3')
    expect(
      formatBfdTimers({ desiredMinTxUs: 50_000, remoteMinRxUs: 150_000, detectionMultiplier: 3 }),
    ).toBe('tx 50ms / rx 150ms × 3')
    expect(
      formatBfdTimers({ desiredMinTxUs: null, remoteMinRxUs: null, detectionMultiplier: null }),
    ).toBeNull()
  })
})
