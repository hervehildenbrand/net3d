import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  LINK_MODES,
  linkModeFlags,
  linkModeOf,
  loadReliabilityWindow,
  saveReliabilityWindow,
} from './linkMode'

const store: Record<string, string> = {}
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k]
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in store ? store[k]! : null),
    setItem: (k: string, v: string) => {
      store[k] = v
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

test('test_linkModeFlags_eachMode_setsTheThreeFlags', () => {
  expect(linkModeFlags('traffic')).toEqual({ liveHidden: false, metricShown: false, reliabilityShown: false })
  expect(linkModeFlags('metric')).toEqual({ liveHidden: false, metricShown: true, reliabilityShown: false })
  expect(linkModeFlags('reliability')).toEqual({ liveHidden: false, metricShown: false, reliabilityShown: true })
  expect(linkModeFlags('plain')).toEqual({ liveHidden: true, metricShown: false, reliabilityShown: false })
})

test('test_linkModeOf_roundTrip_returnsTheMode', () => {
  for (const m of LINK_MODES) expect(linkModeOf(linkModeFlags(m))).toBe(m)
})

test('test_loadReliabilityWindow_savedValue_returnsIt', () => {
  saveReliabilityWindow('24h')
  expect(store['net3d-reliability-window']).toBe('24h')
  expect(loadReliabilityWindow()).toBe('24h')
})

test('test_reliabilityWindow_noStorage_keepsDefault', () => {
  vi.stubGlobal('localStorage', undefined)
  saveReliabilityWindow('7d')
  expect(loadReliabilityWindow()).toBe('30d')
})

test('test_loadReliabilityWindow_storageThrows_returns30d', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('denied')
    },
  })
  expect(loadReliabilityWindow()).toBe('30d')
})

test('test_loadReliabilityWindow_garbageOrMissing_returns30d', () => {
  expect(loadReliabilityWindow()).toBe('30d')
  store['net3d-reliability-window'] = '99y'
  expect(loadReliabilityWindow()).toBe('30d')
  store['net3d-reliability-window'] = '7d'
  expect(loadReliabilityWindow()).toBe('7d')
})

test('test_saveReliabilityWindow_storageThrows_doesNotThrow', () => {
  vi.stubGlobal('localStorage', {
    setItem: () => {
      throw new Error('quota')
    },
  })
  expect(() => saveReliabilityWindow('7d')).not.toThrow()
})
