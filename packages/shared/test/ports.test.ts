import { describe, expect, test } from 'vitest'
import type { DeviceBox } from '../src/devices'
import { devicePortSlotLayout, isNetworkPortEnd, PORT_PITCH_M, portFaceForEnd, portNamesFromLinks, portSlotLayout } from '../src/ports'

function box(overrides: Partial<DeviceBox> = {}): DeviceBox {
  return { x: 1, y: 2, z: 3, w: 0.56, h: 0.04, d: 1.0, ...overrides }
}

describe('isNetworkPortEnd', () => {
  test('test_isNetworkPortEnd_kindSaysNotAnInterface_isFalseWhateverTheName', () => {
    expect(isNetworkPortEnd({ name: 'PS1', termType: 'other' })).toBe(false)
    expect(isNetworkPortEnd({ name: 'Console', termType: 'other' })).toBe(false)
  })

  test('test_isNetworkPortEnd_interfaceOrUnknownKind_fallsBackToTheName', () => {
    expect(isNetworkPortEnd({ name: 'Ethernet49', termType: 'interface' })).toBe(true)
    expect(isNetworkPortEnd({ name: 'Port 12', termType: 'front-port' })).toBe(true) // a patch-panel port carries a link
    expect(isNetworkPortEnd({ name: 'con0', termType: 'interface' })).toBe(false) // a console modelled as an interface
    expect(isNetworkPortEnd({ name: 'et-0/0/0' })).toBe(true)
    expect(isNetworkPortEnd({ name: 'PSU1' })).toBe(false)
    expect(isNetworkPortEnd({ name: 'outlet7' })).toBe(false)
  })
})

describe('portNamesFromLinks', () => {
  test('returns [] for no links', () => {
    expect(portNamesFromLinks([])).toEqual([])
  })

  test('dedups interface names while preserving the incoming (sorted) order', () => {
    const links = [
      { interfaceName: 'Ethernet1' },
      { interfaceName: 'Ethernet1' },
      { interfaceName: 'Ethernet2' },
    ]
    expect(portNamesFromLinks(links)).toEqual(['Ethernet1', 'Ethernet2'])
  })
})

describe('portSlotLayout', () => {
  test('returns an empty map for no ports', () => {
    expect(portSlotLayout(box(), []).size).toBe(0)
  })

  test('places a single port at the center of the rear face', () => {
    const b = box()
    const slot = portSlotLayout(b, ['Ethernet1']).get('Ethernet1')!
    expect(slot.x).toBeCloseTo(b.x, 5) // centered across width
    expect(slot.y).toBeCloseTo(b.y, 5) // centered across height
    expect(slot.z).toBeCloseTo(b.z - b.d / 2, 5) // rear face, where cabling exits
  })

  test('is deterministic for the same box and port list', () => {
    const b = box()
    const names = ['Ethernet1', 'Ethernet2', 'Ethernet3']
    const a = portSlotLayout(b, names)
    const c = portSlotLayout(b, names)
    for (const n of names) expect(c.get(n)).toEqual(a.get(n))
  })

  test('wraps to a new row when ports exceed the column count', () => {
    // box.w = 0.1 -> floor(0.1 / 0.05) = 2 columns; 3 ports -> 2 rows
    const b = box({ w: PORT_PITCH_M * 2, h: 0.08 })
    const slots = portSlotLayout(b, ['p0', 'p1', 'p2'])
    const p0 = slots.get('p0')!
    const p1 = slots.get('p1')!
    const p2 = slots.get('p2')!
    expect(p1.x).toBeGreaterThan(p0.x) // p1 sits to the right of p0 (same row)
    expect(p0.y).toBeCloseTo(p1.y, 5) // p0 and p1 share a row
    expect(p2.y).toBeGreaterThan(p0.y) // p2 wrapped up to the next row
  })

  test('keeps every slot inside the device face bounds', () => {
    const b = box({ w: 0.4, h: 0.09 })
    const names = Array.from({ length: 20 }, (_, i) => `p${i}`)
    const left = b.x - b.w / 2
    const right = b.x + b.w / 2
    const bottom = b.y - b.h / 2
    const top = b.y + b.h / 2
    for (const slot of portSlotLayout(b, names).values()) {
      expect(slot.x).toBeGreaterThanOrEqual(left)
      expect(slot.x).toBeLessThanOrEqual(right)
      expect(slot.y).toBeGreaterThanOrEqual(bottom)
      expect(slot.y).toBeLessThanOrEqual(top)
    }
  })
})

describe('portFaceForEnd / devicePortSlotLayout', () => {
  test('test_devicePortSlotLayout_zeroUWithNullFace_placesPortsOnRearFace', () => {
    const dev = { position: null, face: null, isFullDepth: false }
    expect(portFaceForEnd({ termType: 'interface' }, dev)).toBe('rear')
    const b = box({ w: 0.16, h: 0.036, d: 0.075 })
    const slot = devicePortSlotLayout(b, dev, [{ name: 'Ethernet', termType: 'interface' }]).get('Ethernet')!
    expect(slot.face).toBe('rear')
    expect(slot.z).toBeCloseTo(b.z - b.d / 2, 5)
    // Positioned half-depth device with null face still defaults to front
    expect(portFaceForEnd({ termType: 'interface' }, { position: 10, face: null, isFullDepth: false })).toBe('front')
  })
})
