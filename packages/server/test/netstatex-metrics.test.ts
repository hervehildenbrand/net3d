import { describe, expect, test, vi } from 'vitest'
import {
  adaptCollectorStats,
  createPerfSampler,
  parsePromMetricsStream,
  redactIpAddresses,
  type RawCollectorStatsDTO,
} from '../src/netstatex-metrics'

function chunkedStream(text: string, chunkSize = 37): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close()
        return
      }
      controller.enqueue(bytes.slice(offset, offset + chunkSize))
      offset += chunkSize
    },
  })
}

describe('redactIpAddresses', () => {
  test('test_redactIpAddresses_ipv4AndPort_replacesWithToken', () => {
    expect(redactIpAddresses('dial tcp 10.1.3.38:32767: i/o timeout')).toBe(
      'dial tcp <redacted-addr>: i/o timeout',
    )
    expect(redactIpAddresses('peer 192.168.1.10 disconnected')).toBe(
      'peer <redacted-addr> disconnected',
    )
  })

  test('test_redactIpAddresses_ipv6BracketedAndBare_replacesWithToken', () => {
    expect(redactIpAddresses('dial tcp [2001:db8::1]:32767: connection refused')).toBe(
      'dial tcp <redacted-addr>: connection refused',
    )
    expect(redactIpAddresses('connect fe80::1a2b:3c4d: no route to host')).toBe(
      'connect <redacted-addr>: no route to host',
    )
    expect(redactIpAddresses('target 2001:0db8:85a3:0000:0000:8a2e:0370:7334 unreachable')).toBe(
      'target <redacted-addr> unreachable',
    )
  })

  test('test_redactIpAddresses_nonIpStrings_preservesTimestampsAndVersions', () => {
    const msg = 'EOF on stream at 2026-12-06T21:12:51Z (netstatex v0.2.0-81, code 14)'
    expect(redactIpAddresses(msg)).toBe(msg)
  })

  test('test_redactIpAddresses_plainStringsWithoutDotsOrColons_bypassRegexAndIpsStillRedact', () => {
    const replaceSpy = vi.spyOn(RegExp.prototype, Symbol.replace)
    try {
      expect(redactIpAddresses('UP')).toBe('UP')
      expect(redactIpAddresses('100')).toBe('100')
      expect(redactIpAddresses('TENANT-PROD')).toBe('TENANT-PROD')
      expect(replaceSpy).not.toHaveBeenCalled()
    } finally {
      replaceSpy.mockRestore()
    }

    expect(redactIpAddresses('192.0.2.1')).toBe('<redacted-addr>')
    expect(redactIpAddresses('RD 192.0.2.1:100')).toBe('RD <redacted-addr>')
    expect(redactIpAddresses('2001:db8::1')).toBe('<redacted-addr>')
  })
})

describe('parsePromMetricsStream', () => {
  test('test_parsePromMetricsStream_chunkedExposition_extractsSelfMetricsAndRollups', async () => {
    const sample = [
      '# HELP process_resident_memory_bytes Resident memory size in bytes.',
      '# TYPE process_resident_memory_bytes gauge',
      'process_start_time_seconds 1700000000',
      'process_resident_memory_bytes 358612992',
      'process_virtual_memory_bytes 1073741824',
      'process_open_fds 524',
      'process_max_fds 65536',
      'process_cpu_seconds_total 1200.5',
      'go_goroutines 1940',
      'go_threads 14',
      'go_memstats_heap_alloc_bytes 130000000',
      'go_memstats_heap_inuse_bytes 155189248',
      'go_memstats_heap_sys_bytes 210000000',
      'go_gc_duration_seconds_count 100',
      'go_gc_duration_seconds_sum 0.08',
      'netstatex_telemetry_updates_total{domain="interface"} 10000',
      'netstatex_telemetry_updates_total{domain="bgp"} 500',
      'netstatex_telemetry_decode_errors_total 2',
      'netstatex_telemetry_unmapped_total 300',
      'netstatex_telemetry_prefiltered_total 9000',
      'netstatex_ws_clients 3',
      'netstatex_gnmi_reconnects_total{device="dc3-lf414"} 8',
      'netstatex_gnmi_reconnects_total{device="ams1-oob-07"} 4',
      'network_interface_oper_state{device="dc3-lf414",interface="Ethernet1",neighbor_ip="10.0.0.1"} 1',
      'network_interface_oper_state{device="dc3-lf414",interface="Ethernet2"} 0',
      'network_interface_telemetry_live{device="dc3-lf414",interface="Ethernet2"} 0',
      'network_interface_rx_bps{device="dc3-lf414",interface="Ethernet1"} 1000000000',
      'network_interface_tx_bps{device="dc3-lf414",interface="Ethernet1"} 2000000000',
      'network_interface_capacity_bps{device="dc3-lf414",interface="Ethernet1"} 100000000000',
      'network_interface_rx_pps{device="dc3-lf414",interface="Ethernet1"} 150000',
      'network_interface_tx_pps{device="dc3-lf414",interface="Ethernet1"} 250000',
      'network_interface_lag_degraded{device="dc3-lf414",interface="Port-Channel1"} 1',
      'network_interface_lag_degraded{device="dc3-lf414",interface="Port-Channel2"} 0',
      'network_interface_rx_fcs_errors_per_second{device="dc3-lf414",interface="Ethernet1"} 2.5',
      'network_interface_rx_errors_total{device="dc3-lf414",interface="Ethernet1"} 50',
      'network_interface_tx_discards_total{device="dc3-lf414",interface="Ethernet1"} 10',
      'network_optics_present{device="dc3-lf414",interface="Ethernet1"} 1',
      'network_optics_rx_los{device="dc3-lf414",interface="Ethernet1"} 1',
      'network_optics_tx_fault{device="dc3-lf414",interface="Ethernet1"} 0',
      'network_optics_dom_alarm{device="dc3-lf414",interface="Ethernet1",channel="0"} 1',
      'network_optics_dom_warning{device="dc3-lf414",interface="Ethernet1",channel="0"} 1',
      'network_optics_temperature_celsius{device="dc3-lf414",interface="Ethernet1"} 54.2',
      'network_optics_fec_uncorrectable_blocks{device="dc3-lf414",interface="Ethernet1"} 4',
    ].join('\n')

    const parsed = await parsePromMetricsStream(chunkedStream(sample, 29))

    expect(parsed.rssBytes).toBe(358612992)
    expect(parsed.virtualBytes).toBe(1073741824)
    expect(parsed.openFds).toBe(524)
    expect(parsed.maxFds).toBe(65536)
    expect(parsed.cpuSecondsTotal).toBeCloseTo(1200.5)
    expect(parsed.goroutines).toBe(1940)
    expect(parsed.threads).toBe(14)
    expect(parsed.heapAllocBytes).toBe(130000000)
    expect(parsed.heapInuseBytes).toBe(155189248)
    expect(parsed.heapSysBytes).toBe(210000000)
    expect(parsed.gcCount).toBe(100)
    expect(parsed.gcAvgPauseMs).toBeCloseTo(0.8)
    expect(parsed.updatesTotal).toBe(10500)
    expect(parsed.decodeErrorsTotal).toBe(2)
    expect(parsed.unmappedTotal).toBe(300)
    expect(parsed.prefilteredTotal).toBe(9000)
    expect(parsed.wsClients).toBe(3)
    expect(parsed.reconnectsTotal).toBe(12)
    expect(parsed.reconnectsByDevice).toEqual({ 'dc3-lf414': 8, 'ams1-oob-07': 4 })
    expect(parsed.familySeriesCounts.network_interface_oper_state).toBe(2)
    expect(parsed.totalSeries).toBeGreaterThanOrEqual(38)

    const dev = parsed.byDevice['dc3-lf414']!
    expect(dev).toEqual({
      ifTotal: 2,
      ifOperUp: 1,
      ifStale: 1,
      rxBps: 1_000_000_000,
      txBps: 2_000_000_000,
      capacityBps: 100_000_000_000,
      rxPps: 150_000,
      txPps: 250_000,
      lagTotal: 2,
      lagDegraded: 1,
      fcsActivePorts: 1,
      errorSum: 50,
      discardSum: 10,
      opticsPresent: 1,
      opticsRxLos: 1,
      opticsTxFault: 0,
      opticsDomAlarms: 1,
      opticsDomWarnings: 1,
      opticsMaxTempC: 54.2,
      opticsFecUncorrectablePorts: 1,
    })

    // Privacy: interface names and neighbor_ip never appear anywhere in parsed output
    const serialized = JSON.stringify(parsed)
    expect(serialized).not.toContain('Ethernet1')
    expect(serialized).not.toContain('10.0.0.1')
  })

  test('test_parsePromMetricsStream_prodNetstatexMetricNames_extractsRatesAndOpticMetrics', async () => {
    const sample = [
      'network_interface_rx_bits_per_second{device="r1",interface="et-0/0/0"} 5000000000',
      'network_interface_tx_bits_per_second{device="r1",interface="et-0/0/0"} 4000000000',
      'network_interface_capacity_bits_per_second{device="r1",interface="et-0/0/0"} 100000000000',
      'network_interface_rx_packets_per_second{device="r1",interface="et-0/0/0"} 800000',
      'network_interface_tx_packets_per_second{device="r1",interface="et-0/0/0"} 700000',
      'network_optic_present{device="r1",interface="et-0/0/0"} 1',
      'network_optic_rx_los{device="r1",interface="et-0/0/0"} 1',
      'network_optic_tx_fault{device="r1",interface="et-0/0/0"} 1',
      'network_optic_rx_low_alarm{device="r1",interface="et-0/0/0"} 1',
      'network_optic_rx_high_warn{device="r1",interface="et-0/0/0"} 1',
      'network_optic_temperature_celsius{device="r1",interface="et-0/0/0"} 48.5',
      'network_optic_fec_uncorrectable_blocks_total{device="r1",interface="et-0/0/0"} 12',
    ].join('\n')

    const parsed = await parsePromMetricsStream(chunkedStream(sample, 41))
    expect(parsed.byDevice.r1).toMatchObject({
      rxBps: 5_000_000_000,
      txBps: 4_000_000_000,
      capacityBps: 100_000_000_000,
      rxPps: 800_000,
      txPps: 700_000,
      opticsPresent: 1,
      opticsRxLos: 1,
      opticsTxFault: 1,
      opticsDomAlarms: 1,
      opticsDomWarnings: 1,
      opticsMaxTempC: 48.5,
      opticsFecUncorrectablePorts: 1,
    })
  })
})

describe('createPerfSampler', () => {
  test('test_createPerfSampler_monotonicAndCounterReset_computesResetSafeRatesAndRing', async () => {
    const sampler = createPerfSampler(3)
    const makeParsed = (overrides: Partial<Awaited<ReturnType<typeof parsePromMetricsStream>>>) => ({
      startTimeSeconds: 1_700_000_000,
      rssBytes: 300_000_000,
      virtualBytes: 900_000_000,
      heapAllocBytes: 100_000_000,
      heapInuseBytes: 120_000_000,
      heapSysBytes: 180_000_000,
      goroutines: 1000,
      threads: 10,
      openFds: 200,
      maxFds: 65536,
      cpuSecondsTotal: 100,
      gcCount: 50,
      gcAvgPauseMs: 0.5,
      updatesTotal: 10_000,
      decodeErrorsTotal: 1,
      unmappedTotal: 500,
      prefilteredTotal: 8_000,
      wsClients: 2,
      reconnectsTotal: 4,
      reconnectsByDevice: { r1: 4 },
      familySeriesCounts: {},
      totalSeries: 100,
      byDevice: {
        r1: {
          ifTotal: 10,
          ifOperUp: 8,
          ifStale: 0,
          rxBps: 1000,
          txBps: 1000,
          capacityBps: 10_000,
          rxPps: 10,
          txPps: 10,
          lagTotal: 0,
          lagDegraded: 0,
          fcsActivePorts: 0,
          errorSum: 100,
          discardSum: 20,
          opticsPresent: 4,
          opticsRxLos: 0,
          opticsTxFault: 0,
          opticsDomAlarms: 0,
          opticsDomWarnings: 0,
          opticsMaxTempC: 40,
          opticsFecUncorrectablePorts: 0,
        },
      },
      ...overrides,
    })

    // First sample: rates are null, active error devices = 0
    const s1 = sampler.record(makeParsed({}), 1_700_010_000_000, 120)
    expect(s1.perf.cpuCores).toBeNull()
    expect(s1.perf.updatesPerSec).toBeNull()
    expect(s1.perf.decodeErrorsDelta).toBeNull()
    expect(s1.activeErrorDevices).toEqual({})
    expect(s1.perf.history).toHaveLength(1)

    // Second sample (+10s): monotonic increases produce rates and active error count
    const s2 = sampler.record(
      makeParsed({
        cpuSecondsTotal: 105,
        updatesTotal: 20_000,
        decodeErrorsTotal: 3,
        unmappedTotal: 1_500,
        prefilteredTotal: 16_000,
        byDevice: {
          r1: { ...makeParsed({}).byDevice.r1!, errorSum: 105, discardSum: 20 },
        },
      }),
      1_700_010_010_000,
      140,
    )
    expect(s2.perf.cpuCores).toBeCloseTo(0.5)
    expect(s2.perf.updatesPerSec).toBeCloseTo(1000)
    expect(s2.perf.unmappedPerSec).toBeCloseTo(100)
    expect(s2.perf.decodeErrorsDelta).toBe(2)
    expect(s2.perf.prefilteredRatio).toBeCloseTo(8_000 / (10_000 + 8_000))
    expect(s2.activeErrorDevices).toEqual({ r1: 1 })

    // Third sample (+10s): collector restarted -> counters reset -> null rates, 0 active errors
    const s3 = sampler.record(
      makeParsed({
        cpuSecondsTotal: 2,
        updatesTotal: 500,
        decodeErrorsTotal: 0,
        unmappedTotal: 20,
        prefilteredTotal: 400,
        byDevice: {
          r1: { ...makeParsed({}).byDevice.r1!, errorSum: 1, discardSum: 0 },
        },
      }),
      1_700_010_020_000,
      90,
    )
    expect(s3.perf.cpuCores).toBeNull()
    expect(s3.perf.updatesPerSec).toBeNull()
    expect(s3.perf.unmappedPerSec).toBeNull()
    expect(s3.perf.decodeErrorsDelta).toBeNull()
    expect(s3.activeErrorDevices).toEqual({})

    // Fourth sample (+10s): ring caps at maxSamples = 3
    const s4 = sampler.record(makeParsed({ cpuSecondsTotal: 4 }), 1_700_010_030_000, 100)
    expect(s4.perf.history).toHaveLength(3)
    expect(s4.perf.history[0]!.ts).toBe(1_700_010_010_000)
    expect(s4.perf.history[2]!.ts).toBe(1_700_010_030_000)
  })
})

describe('adaptCollectorStats', () => {
  const makeStatsDto = (overrides: Partial<RawCollectorStatsDTO> = {}): RawCollectorStatsDTO => ({
    version: 'v0.2.0-10',
    collected_at: '2026-12-09T14:00:00Z',
    process: {
      start_time_seconds: 1_700_000_000,
      rss_bytes: 358_612_992,
      virtual_bytes: 1_073_741_824,
      cpu_seconds_total: 1200.5,
      open_fds: 524,
      max_fds: 65_536,
    },
    runtime: {
      heap_alloc_bytes: 130_000_000,
      heap_inuse_bytes: 155_189_248,
      heap_sys_bytes: 210_000_000,
      goroutines: 1940,
      threads: 14,
      gc_count: 100,
      gc_avg_pause_ms: 0.8,
    },
    telemetry: {
      updates_total: 10_500,
      decode_errors_total: 2,
      unmapped_total: 300,
      prefiltered_total: 9_000,
      websocket_clients: 3,
      reconnects_total: 12,
      reconnects_by_device: { 'dc3-lf414': 8, 'ams1-oob-07': 4 },
    },
    devices: { total: 2, live: 1, stale: 1, unknown: 0 },
    entity_counts: { interface: 2, optics: 1, bgp: 10 },
    total_entities: 13,
    by_device: {
      'dc3-lf414': {
        if_total: 2,
        if_oper_up: 1,
        if_stale: 1,
        rx_bps: 1_000_000_000,
        tx_bps: 2_000_000_000,
        capacity_bps: 100_000_000_000,
        rx_pps: 150_000,
        tx_pps: 250_000,
        lag_total: 2,
        lag_degraded: 1,
        fcs_active_ports: 1,
        error_sum: 50,
        discard_sum: 10,
        optics_present: 1,
        optics_rx_los: 1,
        optics_tx_fault: 0,
        optics_dom_alarms: 1,
        optics_dom_warnings: 1,
        optics_max_temp_c: 54.2,
        optics_fec_uncorrectable_ports: 1,
      },
    },
    ...overrides,
  })

  test('test_adaptCollectorStats_fullDto_matchesPromMetricsAndSamplerRates', async () => {
    const promText = [
      'process_start_time_seconds 1700000000',
      'process_resident_memory_bytes 358612992',
      'process_virtual_memory_bytes 1073741824',
      'process_open_fds 524',
      'process_max_fds 65536',
      'process_cpu_seconds_total 1200.5',
      'go_goroutines 1940',
      'go_threads 14',
      'go_memstats_heap_alloc_bytes 130000000',
      'go_memstats_heap_inuse_bytes 155189248',
      'go_memstats_heap_sys_bytes 210000000',
      'go_gc_duration_seconds_count 100',
      'go_gc_duration_seconds_sum 0.08',
      'netstatex_telemetry_updates_total 10500',
      'netstatex_telemetry_decode_errors_total 2',
      'netstatex_telemetry_unmapped_total 300',
      'netstatex_telemetry_prefiltered_total 9000',
      'netstatex_ws_clients 3',
      'netstatex_gnmi_reconnects_total{device="dc3-lf414"} 8',
      'netstatex_gnmi_reconnects_total{device="ams1-oob-07"} 4',
      'network_interface_oper_state{device="dc3-lf414",interface="Ethernet1"} 1',
      'network_interface_oper_state{device="dc3-lf414",interface="Ethernet2"} 0',
      'network_interface_telemetry_live{device="dc3-lf414",interface="Ethernet2"} 0',
      'network_interface_rx_bps{device="dc3-lf414",interface="Ethernet1"} 1000000000',
      'network_interface_tx_bps{device="dc3-lf414",interface="Ethernet1"} 2000000000',
      'network_interface_capacity_bps{device="dc3-lf414",interface="Ethernet1"} 100000000000',
      'network_interface_rx_pps{device="dc3-lf414",interface="Ethernet1"} 150000',
      'network_interface_tx_pps{device="dc3-lf414",interface="Ethernet1"} 250000',
      'network_interface_lag_degraded{device="dc3-lf414",interface="Port-Channel1"} 1',
      'network_interface_lag_degraded{device="dc3-lf414",interface="Port-Channel2"} 0',
      'network_interface_rx_fcs_errors_per_second{device="dc3-lf414",interface="Ethernet1"} 2.5',
      'network_interface_rx_errors_total{device="dc3-lf414",interface="Ethernet1"} 50',
      'network_interface_tx_discards_total{device="dc3-lf414",interface="Ethernet1"} 10',
      'network_optics_present{device="dc3-lf414",interface="Ethernet1"} 1',
      'network_optics_rx_los{device="dc3-lf414",interface="Ethernet1"} 1',
      'network_optics_tx_fault{device="dc3-lf414",interface="Ethernet1"} 0',
      'network_optics_dom_alarm{device="dc3-lf414",interface="Ethernet1",channel="0"} 1',
      'network_optics_dom_warning{device="dc3-lf414",interface="Ethernet1",channel="0"} 1',
      'network_optics_temperature_celsius{device="dc3-lf414",interface="Ethernet1"} 54.2',
      'network_optics_fec_uncorrectable_blocks{device="dc3-lf414",interface="Ethernet1"} 4',
    ].join('\n')

    const fromProm = await parsePromMetricsStream(chunkedStream(promText, 64))
    const fromStats = adaptCollectorStats(makeStatsDto())

    expect(fromStats.totalSeries).toBe(0)
    expect(fromStats.familySeriesCounts).toEqual({})
    expect(fromStats.entityCounts).toEqual({ interface: 2, optics: 1, bgp: 10 })
    expect(fromStats.totalEntities).toBe(13)

    // Every runtime, telemetry, and per-device rollup field matches /metrics 1:1
    expect({
      ...fromStats,
      familySeriesCounts: {},
      totalSeries: 0,
      entityCounts: undefined,
      totalEntities: undefined,
    }).toEqual({
      ...fromProm,
      familySeriesCounts: {},
      totalSeries: 0,
      entityCounts: undefined,
      totalEntities: undefined,
    })

    // Feeding consecutive samples into PerfSampler yields identical rates and activeErrorDevices
    const promSampler = createPerfSampler(20)
    const statsSampler = createPerfSampler(20)
    const dto2 = makeStatsDto({
      process: {
        start_time_seconds: 1_700_000_000,
        rss_bytes: 358_612_992,
        virtual_bytes: 1_073_741_824,
        cpu_seconds_total: 1212.5,
        open_fds: 524,
        max_fds: 65_536,
      },
      telemetry: {
        updates_total: 20_500,
        decode_errors_total: 2,
        unmapped_total: 1_300,
        prefiltered_total: 19_000,
        websocket_clients: 3,
        reconnects_total: 12,
        reconnects_by_device: { 'dc3-lf414': 8, 'ams1-oob-07': 4 },
      },
      by_device: {
        'dc3-lf414': {
          ...makeStatsDto().by_device!['dc3-lf414']!,
          error_sum: 55,
        },
      },
    })
    const promText2 = promText
      .replace('process_cpu_seconds_total 1200.5', 'process_cpu_seconds_total 1212.5')
      .replace('netstatex_telemetry_updates_total 10500', 'netstatex_telemetry_updates_total 20500')
      .replace('netstatex_telemetry_unmapped_total 300', 'netstatex_telemetry_unmapped_total 1300')
      .replace('netstatex_telemetry_prefiltered_total 9000', 'netstatex_telemetry_prefiltered_total 19000')
      .replace('network_interface_rx_errors_total{device="dc3-lf414",interface="Ethernet1"} 50', 'network_interface_rx_errors_total{device="dc3-lf414",interface="Ethernet1"} 55')
    const fromProm2 = await parsePromMetricsStream(chunkedStream(promText2, 64))
    const fromStats2 = adaptCollectorStats(dto2)

    promSampler.record(fromProm, 1_700_010_000_000, 100)
    statsSampler.record(fromStats, 1_700_010_000_000, 100)
    const p2 = promSampler.record(fromProm2, 1_700_010_010_000, 20)
    const s2 = statsSampler.record(fromStats2, 1_700_010_010_000, 20)

    expect(s2.perf.cpuCores).toBeCloseTo(p2.perf.cpuCores!)
    expect(s2.perf.updatesPerSec).toBeCloseTo(p2.perf.updatesPerSec!)
    expect(s2.perf.unmappedPerSec).toBeCloseTo(p2.perf.unmappedPerSec!)
    expect(s2.perf.prefilteredRatio).toBeCloseTo(p2.perf.prefilteredRatio!)
    expect(s2.activeErrorDevices).toEqual(p2.activeErrorDevices)
    expect(s2.activeErrorDevices).toEqual({ 'dc3-lf414': 1 })
  })

  test('test_adaptCollectorStats_nullableProcessFieldsAndEmptyDevices_degradesCleanly', () => {
    const parsed = adaptCollectorStats(
      makeStatsDto({
        process: {
          start_time_seconds: null,
          rss_bytes: null,
          virtual_bytes: null,
          cpu_seconds_total: null,
          open_fds: null,
          max_fds: null,
        },
        runtime: {
          heap_alloc_bytes: 1000,
          heap_inuse_bytes: 2000,
          heap_sys_bytes: 3000,
          goroutines: 10,
          threads: 4,
          gc_count: 0,
          gc_avg_pause_ms: null,
        },
        telemetry: {
          updates_total: 0,
          decode_errors_total: 0,
          unmapped_total: 0,
          prefiltered_total: 0,
          websocket_clients: 0,
          reconnects_total: 0,
          reconnects_by_device: {},
        },
        entity_counts: {},
        total_entities: 0,
        by_device: {},
      }),
    )

    expect(parsed.startTimeSeconds).toBeNull()
    expect(parsed.rssBytes).toBeNull()
    expect(parsed.cpuSecondsTotal).toBeNull()
    expect(parsed.gcAvgPauseMs).toBeNull()
    expect(parsed.reconnectsByDevice).toEqual({})
    expect(parsed.byDevice).toEqual({})
    expect(parsed.entityCounts).toEqual({})
    expect(parsed.totalEntities).toBe(0)
  })

  test('test_perfSampler_computesAllocBytesPerSecAndPreservesByStream', () => {
    const sampler = createPerfSampler(5)
    const dto1 = makeStatsDto({
      runtime: {
        heap_alloc_bytes: 130_000_000,
        heap_inuse_bytes: 155_189_248,
        heap_sys_bytes: 210_000_000,
        heap_live_bytes: 95_000_000,
        total_alloc_bytes: 1_000_000_000,
        goroutines: 1940,
        threads: 14,
        gc_count: 100,
        gc_avg_pause_ms: 0.8,
      },
      telemetry: {
        updates_total: 10_500,
        decode_errors_total: 2,
        unmapped_total: 300,
        prefiltered_total: 9_000,
        websocket_clients: 1,
        reconnects_total: 0,
        reconnects_by_device: {},
        by_stream: {
          interface: { updates_total: 8_000, unmapped_total: 200, prefiltered_total: 7_500, decode_errors_total: 1 },
          optics: { updates_total: 2_500, unmapped_total: 100, prefiltered_total: 1_500, decode_errors_total: 1 },
        },
      },
    })

    const s1 = sampler.record(adaptCollectorStats(dto1), 1_700_010_000_000, 10)
    expect(s1.perf.heapLiveBytes).toBe(95_000_000)
    expect(s1.perf.totalAllocBytes).toBe(1_000_000_000)
    expect(s1.perf.allocBytesPerSec).toBeNull()
    expect(s1.perf.byStream).toEqual({
      interface: { updatesTotal: 8_000, unmappedTotal: 200, prefilteredTotal: 7_500, decodeErrorsTotal: 1 },
      optics: { updatesTotal: 2_500, unmappedTotal: 100, prefilteredTotal: 1_500, decodeErrorsTotal: 1 },
    })

    // +10 s monotonic increase -> 50 MB/s gross alloc rate
    const dto2 = makeStatsDto({
      runtime: {
        ...dto1.runtime,
        heap_live_bytes: 98_000_000,
        total_alloc_bytes: 1_500_000_000,
      },
    })
    const s2 = sampler.record(adaptCollectorStats(dto2), 1_700_010_010_000, 12)
    expect(s2.perf.heapLiveBytes).toBe(98_000_000)
    expect(s2.perf.totalAllocBytes).toBe(1_500_000_000)
    expect(s2.perf.allocBytesPerSec).toBeCloseTo(50_000_000)

    // +10 s counter reset (collector restart) -> null rate
    const dto3 = makeStatsDto({
      runtime: {
        ...dto1.runtime,
        heap_live_bytes: 40_000_000,
        total_alloc_bytes: 200_000_000,
      },
      telemetry: {
        ...dto1.telemetry,
        by_stream: undefined,
      },
    })
    const s3 = sampler.record(adaptCollectorStats(dto3), 1_700_010_020_000, 9)
    expect(s3.perf.allocBytesPerSec).toBeNull()
    expect(s3.perf.byStream).toBeUndefined()
  })
})
