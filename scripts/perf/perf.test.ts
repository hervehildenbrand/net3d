import { describe, expect, test } from 'vitest'
import { encodePng, diffPngBuffers } from './visual-parity.mjs'
import { evaluateBudgets, BUDGETS } from './bundle-report.mjs'
import { detectFlickerEvents } from './cdp.mjs'

describe('visual-parity PNG diff engine', () => {
  test('test_diffPngBuffers_identicalPngs_returnsZeroDiff', () => {
    const width = 4
    const height = 4
    const rgba = Buffer.alloc(width * height * 4)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 12
      rgba[i + 1] = 34
      rgba[i + 2] = 56
      rgba[i + 3] = 255
    }
    const pngA = encodePng(width, height, rgba)
    const pngB = encodePng(width, height, Buffer.from(rgba))
    const diff = diffPngBuffers(pngA, pngB)
    expect(diff.width).toBe(4)
    expect(diff.height).toBe(4)
    expect(diff.diffPixels).toBe(0)
    expect(diff.maxChannelDelta).toBe(0)
  })

  test('test_diffPngBuffers_singlePixelDelta_reportsExactCountAndDelta', () => {
    const width = 4
    const height = 4
    const rgbaA = Buffer.alloc(width * height * 4, 100)
    const rgbaB = Buffer.from(rgbaA)
    // Mutate pixel (2, 1): index = (1 * 4 + 2) * 4 = 24
    rgbaB[24] = 100 + 27
    rgbaB[25] = 100 - 10
    const pngA = encodePng(width, height, rgbaA)
    const pngB = encodePng(width, height, rgbaB)
    const diff = diffPngBuffers(pngA, pngB)
    expect(diff.width).toBe(4)
    expect(diff.height).toBe(4)
    expect(diff.diffPixels).toBe(1)
    expect(diff.maxChannelDelta).toBe(27)
  })
})

describe('bundle and runtime budget evaluation', () => {
  test('test_evaluateBudgets_exceedsEntryBytesOrFlickers_returnsViolations', () => {
    const violations = evaluateBudgets({
      bundle: {
        commit: 'test',
        assets: {
          'assets/index-abc.js': {
            rawBytes: 1_100_000,
            gz5Bytes: BUDGETS.entryGz5Bytes + 10_000,
            br6Bytes: BUDGETS.entryBr6Bytes + 10_000,
            moduleCount: 200,
            groups: [],
          },
        },
      },
      views: {
        '1_Map_Physical': {
          flickers: 5,
          cls: 0.005,
          cspViolations: 1,
        },
      },
      soak: {
        'Site_3D_ams1': {
          bufNet: 42,
        },
      },
    })
    expect(violations.some((v: { metric: string }) => v.metric === 'entryGz5Bytes')).toBe(true)
    expect(violations.some((v: { metric: string }) => v.metric === 'entryBr6Bytes')).toBe(true)
    expect(violations.some((v: { metric: string }) => v.metric === '1_Map_Physical.flickers')).toBe(true)
    expect(violations.some((v: { metric: string }) => v.metric === '1_Map_Physical.cls')).toBe(true)
    expect(violations.some((v: { metric: string }) => v.metric === '1_Map_Physical.cspViolations')).toBe(true)
    expect(violations.some((v: { metric: string }) => v.metric === 'Site_3D_ams1.bufNet')).toBe(true)
  })
})

describe('stability flicker detector', () => {
  test('test_detectFlickerEvents_vanishAndReappear_recordsCountAndWorstGapMs', () => {
    const samples = [
      { ts: 1000, keys: ['alarm:1', 'arc:ams1-fra1'] },
      { ts: 2000, keys: ['arc:ams1-fra1'] }, // alarm:1 vanished at 2000
      { ts: 5000, keys: ['arc:ams1-fra1'] }, // still gone
      { ts: 7200, keys: ['alarm:1', 'arc:ams1-fra1'] }, // reappeared after 5200ms
    ]
    const result = detectFlickerEvents(samples)
    expect(result.count).toBe(1)
    expect(result.worstGapMs).toBe(5200)
    expect(result.byCategory.alarm).toBe(1)
  })
})
