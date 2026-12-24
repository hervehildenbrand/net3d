import { describe, expect, test, vi } from 'vitest'
import {
  deviceMatchesRackView,
  formatRackDeviceLabel,
  formatRackDeviceRateSnippet,
  formatRackDeviceTooltipMeta,
  patchTroikaSyncDisposeOnResize,
  rackDeviceLabelY,
} from './RackLevel'

describe('RackLevel troika glyph resize guard', () => {
  test('test_troikaLabelResize_nonWhitespaceLengthChange_disposesPriorGeometryBeforeSync', () => {
    const events: string[] = []
    const mesh = {
      text: 'lf601 · U42 ↓9.8M ↑1.2M',
      geometry: {
        dispose: vi.fn(() => events.push('dispose')),
      },
      sync: vi.fn(() => events.push(`sync:${mesh.text}`)),
    }

    patchTroikaSyncDisposeOnResize(mesh)
    // Idempotent second patch does not double-wrap
    patchTroikaSyncDisposeOnResize(mesh)

    // Initial mount sync: no prior geometry to dispose
    mesh.sync()
    expect(mesh.geometry.dispose).toHaveBeenCalledTimes(0)

    // Same non-whitespace glyph count (spaces don't create glyphs): no dispose needed
    mesh.text = 'lf601 · U42 ↓8.7M ↑2.3M'
    mesh.sync()
    expect(mesh.geometry.dispose).toHaveBeenCalledTimes(0)

    // Non-whitespace glyph count changes -> must dispose BEFORE sync()
    events.length = 0
    mesh.text = 'lf601 · U42 ↓124.5M ↑10.2M'
    mesh.sync()
    expect(mesh.geometry.dispose).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['dispose', 'sync:lf601 · U42 ↓124.5M ↑10.2M'])
  })
})

describe('0U console server rack rendering helpers', () => {
  test('test_formatRackDeviceLabel_zeroU_shows0UInsteadOfUnull', () => {
    expect(formatRackDeviceLabel('con601', { position: null }, '')).toBe('con601 · 0U')
    expect(formatRackDeviceLabel('oob601', { position: 41 }, ' ↓1M')).toBe('oob601 · U41 ↓1M')
  })

  test('test_formatRackDeviceTooltipMeta_zeroUWithNullFace_defaultsToRear', () => {
    expect(
      formatRackDeviceTooltipMeta({
        position: null,
        face: null,
        roleName: 'console_server',
        manufacturer: 'getairconsole',
        model: 'airconsole_8t',
      }),
    ).toBe('0U (rear) · console_server · getairconsole airconsole_8t')

    expect(
      formatRackDeviceTooltipMeta({
        position: 41,
        face: 'REAR',
        roleName: 'switch_tor_oob',
        manufacturer: 'arista',
        model: 'arista_7010t',
      }),
    ).toBe('U41 · switch_tor_oob · arista arista_7010t')
  })

  test('test_deviceMatchesRackView_zeroUWithNullFace_matchesRearNotFront', () => {
    expect(deviceMatchesRackView({ position: null, face: null, isFullDepth: false }, 'rear')).toBe(true)
    expect(deviceMatchesRackView({ position: null, face: null, isFullDepth: false }, 'front')).toBe(false)
    expect(deviceMatchesRackView({ position: 10, face: null, isFullDepth: false }, 'front')).toBe(true)
  })

  test('test_rackDeviceLabelY_multiZeroU_staggersVertically', () => {
    expect(rackDeviceLabelY(2.09, 0)).toBeCloseTo(2.09, 6)
    expect(rackDeviceLabelY(2.09, 1)).toBeGreaterThan(2.11)
  })

  test('test_formatRackDeviceRateSnippet_usesAsciiGlyphsSupportedByTroikaFont', () => {
    const snippet = formatRackDeviceRateSnippet({ rxBps: 12_400_000_000, txBps: 8_100_000_000, stale: false })
    expect(snippet).toMatch(/rx .+ tx .+/)
    expect(snippet).not.toMatch(/[↓↑]/)
    expect(formatRackDeviceRateSnippet({ rxBps: null, txBps: null, stale: true })).toBe(' stale')
    expect(formatRackDeviceRateSnippet(undefined)).toBe('')
  })
})
