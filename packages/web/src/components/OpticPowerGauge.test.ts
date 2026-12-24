import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { OpticPowerGauge } from './OpticPowerGauge'

describe('OpticPowerGauge', () => {
  test('test_OpticPowerGauge_rendersZonesMarkersAndThresholdLabels', () => {
    const html = renderToStaticMarkup(
      createElement(OpticPowerGauge, {
        label: 'RX',
        minDbm: -8.04,
        maxDbm: -5.56,
        severity: 'crit',
        lowAlarmDbm: -20.5,
        lowWarnDbm: -19.5,
        highWarnDbm: -7.02,
        highAlarmDbm: -5.99,
      }),
    )
    expect(html).toContain('role="meter"')
    expect(html).toContain('-20.5/-19.5')
    expect(html).toContain('-7.0/-6.0 dBm')
    expect(html).toContain('#fca5a5') // alarm zone
    expect(html).toContain('#fde68a') // warn zone
    expect(html).toContain('#bbf7d0') // ok zone
    expect(html).toContain('data-optic-pointer="true"')
    expect(html).toContain('#0f172a') // high-contrast pointer against colored zones
  })

  test('test_OpticPowerGauge_returnsEmptyWhenNoThresholds', () => {
    const html = renderToStaticMarkup(
      createElement(OpticPowerGauge, {
        label: 'RX',
        minDbm: -5.0,
        maxDbm: -5.0,
        severity: 'ok',
        lowAlarmDbm: null,
        lowWarnDbm: null,
        highWarnDbm: null,
        highAlarmDbm: null,
      }),
    )
    expect(html).toBe('')
  })

  test('test_OpticPowerGauge_rendersPmdBadgeInHeaderAndTooltip', () => {
    const html = renderToStaticMarkup(
      createElement(OpticPowerGauge, {
        label: 'bru-core-1:et-0/0/2 RX',
        pmd: 'QSFP-100G-ZR4',
        showHeader: true,
        minDbm: -22.5,
        maxDbm: -22.1,
        severity: 'ok',
        lowAlarmDbm: -33.0,
        lowWarnDbm: -32.2,
        highWarnDbm: 4.9,
        highAlarmDbm: 5.9,
      }),
    )
    expect(html).toContain('QSFP-100G-ZR4')
    expect(html).toContain('bru-core-1:et-0/0/2 RX (QSFP-100G-ZR4)')
  })
})
