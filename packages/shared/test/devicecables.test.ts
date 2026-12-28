import { describe, expect, test } from 'vitest'
import { classifyCableKind, getCablesForDevice, portLive, type DeviceCableEnd } from '../src/devicecables'
import type { SiteTelemetry, LiveIface } from '../src/livestatus'

interface TestCable {
  id: string
  a: DeviceCableEnd | null
  b: DeviceCableEnd | null
}

const end = (deviceName: string | null, name: string): DeviceCableEnd => ({
  kind: 'device',
  name,
  deviceName,
  rackName: 'R1',
})

const CABLES: TestCable[] = [
  { id: 'c1', a: end('srv-01', 'eth0'), b: end('leaf-1', 'Server-01') },
  { id: 'c2', a: end('leaf-2', 'Server-01'), b: end('srv-01', 'eth1') }, // reversed sides
  { id: 'c3', a: end('srv-01', 'mgmt0'), b: end('oob-01', 'Server-01') },
  { id: 'c4', a: end('srv-02', 'eth0'), b: end('leaf-1', 'Server-02') },
  { id: 'c5', a: null, b: end('leaf-1', 'Ethernet1') }, // dangling
]

describe('classifyCableKind', () => {
  test('mgmt interfaces are mgmt, everything else data', () => {
    expect(classifyCableKind('mgmt0')).toBe('mgmt')
    expect(classifyCableKind('Mgmt-spine-01')).toBe('mgmt')
    expect(classifyCableKind('eth0')).toBe('data')
    expect(classifyCableKind('Ethernet49')).toBe('data')
  })
})

describe('getCablesForDevice', () => {
  test('finds all cables touching the device, local interface first', () => {
    const links = getCablesForDevice(CABLES, 'srv-01')
    expect(links).toHaveLength(3)
    expect(links.map((l) => l.interfaceName).sort()).toEqual(['eth0', 'eth1', 'mgmt0'])
    const eth1 = links.find((l) => l.interfaceName === 'eth1')!
    expect(eth1.remoteDeviceName).toBe('leaf-2') // works when the device is on side b
    expect(eth1.remoteInterfaceName).toBe('Server-01')
    expect(eth1.cableId).toBe('c2')
  })

  test('classifies each link as data or mgmt by the local interface', () => {
    const links = getCablesForDevice(CABLES, 'srv-01')
    expect(links.find((l) => l.interfaceName === 'mgmt0')!.kind).toBe('mgmt')
    expect(links.find((l) => l.interfaceName === 'eth0')!.kind).toBe('data')
  })

  test('test_getCablesForDevice_powerAndConsoleEnds_areMarkedNonNetwork', () => {
    const cables: TestCable[] = [
      { id: 'p1', a: { ...end('sw-01', 'PS1'), termType: 'other' }, b: { ...end('pdu-01', 'OUT19'), termType: 'other' } },
      { id: 'k1', a: end('sw-01', 'console'), b: end('con-01', 'p3') }, // older answer: no kind, the name decides
      { id: 'd1', a: { ...end('sw-01', 'Ethernet1'), termType: 'interface' }, b: end('srv-01', 'eth0') },
    ]
    const byPort = Object.fromEntries(getCablesForDevice(cables, 'sw-01').map((l) => [l.interfaceName, l.nonNetwork]))
    expect(byPort).toEqual({ Ethernet1: undefined, PS1: true, console: true })
  })

  test('returns sorted, stable output (eth0, eth1, mgmt0)', () => {
    const names = getCablesForDevice(CABLES, 'srv-01').map((l) => l.interfaceName)
    expect(names).toEqual(['eth0', 'eth1', 'mgmt0'])
  })

  test('natural port order: Ethernet1, Ethernet2, Ethernet5/1, Ethernet10, ethernet49', () => {
    const cables: TestCable[] = [
      { id: 'c1', a: end('dev-1', 'Ethernet10'), b: end('x', 'x') },
      { id: 'c2', a: end('dev-1', 'Ethernet2'), b: end('x', 'x') },
      { id: 'c3', a: end('dev-1', 'ethernet49'), b: end('x', 'x') },
      { id: 'c4', a: end('dev-1', 'Ethernet1'), b: end('x', 'x') },
      { id: 'c5', a: end('dev-1', 'Ethernet5/1'), b: end('x', 'x') },
    ]
    const names = getCablesForDevice(cables, 'dev-1').map((l) => l.interfaceName)
    expect(names).toEqual(['Ethernet1', 'Ethernet2', 'Ethernet5/1', 'Ethernet10', 'ethernet49'])
  })

  test('unknown device or dangling ends yield no links', () => {
    expect(getCablesForDevice(CABLES, 'nope')).toEqual([])
  })
})

describe('getCablesForDevice — remoteRackName', () => {
  const dev = (name: string, deviceName: string, rackName: string | null): DeviceCableEnd => ({
    kind: 'device',
    name,
    deviceName,
    rackName,
  })

  test('carries the remote device rack for an inter-rack link', () => {
    const cables = [{ id: 'c1', a: dev('et-0/0/1', 'leaf-1', 'R1'), b: dev('et-0/0/49', 'spine-1', 'R2') }]
    expect(getCablesForDevice(cables, 'leaf-1')[0]!.remoteRackName).toBe('R2')
  })

  test('reads the rack from a powerfeed end', () => {
    const cables = [
      { id: 'c2', a: dev('PSU1', 'leaf-1', 'R1'), b: { kind: 'powerfeed', name: 'feed-A', deviceName: null, rackName: 'R9' } as DeviceCableEnd },
    ]
    expect(getCablesForDevice(cables, 'leaf-1')[0]!.remoteRackName).toBe('R9')
  })

  test('is null for a circuit end (no rack)', () => {
    const cables = [
      { id: 'c3', a: dev('et-0/0/47', 'leaf-1', 'R1'), b: { kind: 'circuit', name: 'CID-7', deviceName: null, rackName: null } as DeviceCableEnd },
    ]
    expect(getCablesForDevice(cables, 'leaf-1')[0]!.remoteRackName).toBe(null)
  })

  test('is null for a dangling cable (no remote end)', () => {
    const cables = [{ id: 'c4', a: dev('et-0/0/0', 'leaf-1', 'R1'), b: null }]
    expect(getCablesForDevice(cables, 'leaf-1')[0]!.remoteRackName).toBe(null)
  })
})

describe('portLive', () => {
  // Telemetry fixture
  const telemetry: SiteTelemetry = {
    devices: {
      'leaf-1': {
        Ethernet1: { rxBps: 2e9, txBps: 5e9, capacityBps: 25e9, stale: false },
        'Ethernet49/1': { rxBps: 1e9, txBps: 3e9, capacityBps: 100e9, stale: false },
        Ethernet6: { rxBps: null, txBps: null, capacityBps: 25e9, stale: true },
      },
      'srv-09': {
        eth0: { rxBps: 1e6, txBps: 2e6, capacityBps: 1e9, stale: false },
      },
    },
  }

  test('own port wins', () => {
    const link = { interfaceName: 'eth0', remoteDeviceName: 'leaf-1', remoteInterfaceName: 'Ethernet1' }
    expect(portLive(telemetry, 'srv-09', link)).toEqual({
      rxBps: 1e6,
      txBps: 2e6,
      capacityBps: 1e9,
      stale: false,
    })
  })

  test('own stale reading wins over a fresh peer', () => {
    const staleReading: LiveIface = { rxBps: null, txBps: null, capacityBps: null, stale: true }
    const t: SiteTelemetry = {
      devices: {
        ...telemetry.devices,
        'srv-09': { eth0: staleReading },
      },
    }
    const link = { interfaceName: 'eth0', remoteDeviceName: 'leaf-1', remoteInterfaceName: 'Ethernet1' }
    expect(portLive(t, 'srv-09', link)).toBe(staleReading) // same object
  })

  test('mirrored: unmonitored device gets peer rates swapped', () => {
    const link = { interfaceName: 'eth0', remoteDeviceName: 'leaf-1', remoteInterfaceName: 'Ethernet1' }
    expect(portLive(telemetry, 'srv-01', link)).toEqual({
      rxBps: 5e9,
      txBps: 2e9,
      capacityBps: 25e9,
      stale: false,
    })
  })

  test('mirrored through the lane rule: ethernet49 matches Ethernet49/1', () => {
    const link = { interfaceName: 'eth0', remoteDeviceName: 'leaf-1', remoteInterfaceName: 'ethernet49' }
    expect(portLive(telemetry, 'srv-01', link)).toEqual({
      rxBps: 3e9,
      txBps: 1e9,
      capacityBps: 100e9,
      stale: false,
    })
  })

  test('stale peer reading is mirrored', () => {
    const link = { interfaceName: 'eth0', remoteDeviceName: 'leaf-1', remoteInterfaceName: 'Ethernet6' }
    expect(portLive(telemetry, 'srv-01', link)).toEqual({
      rxBps: null,
      txBps: null,
      capacityBps: 25e9,
      stale: true,
    })
  })

  test('undefined when telemetry is undefined', () => {
    const link = { interfaceName: 'eth0', remoteDeviceName: 'leaf-1', remoteInterfaceName: 'Ethernet1' }
    expect(portLive(undefined, 'srv-01', link)).toBe(undefined)
  })

  test('undefined when remoteDeviceName is null (circuit end)', () => {
    const link = { interfaceName: 'eth0', remoteDeviceName: null, remoteInterfaceName: null }
    expect(portLive(telemetry, 'srv-01', link)).toBe(undefined)
  })

  test('undefined when neither end monitored', () => {
    const link = { interfaceName: 'eth0', remoteDeviceName: 'leaf-9', remoteInterfaceName: 'Ethernet1' }
    expect(portLive(telemetry, 'srv-01', link)).toBe(undefined)
  })

})
