import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { TemperatureGauge } from './ThresholdGauge'

describe('ThresholdGauge / TemperatureGauge', () => {
  test('test_ThresholdGauge_rendersUpperOnlyTemperatureZonesAndLabels', () => {
    const html = renderToStaticMarkup(
      createElement(TemperatureGauge, {
        label: 'TempSensor1',
        description: 'Front-panel inlet',
        showHeader: true,
        tempC: 42.5,
        severity: 'ok',
        lowAlarmC: null,
        lowWarnC: null,
        highWarnC: 55,
        highAlarmC: 65,
        highShutdownC: 75,
      }),
    )
    expect(html).toContain('role="meter"')
    expect(html).toContain('#bbf7d0')
    expect(html).toContain('#fde68a')
    expect(html).toContain('#fca5a5')
    expect(html).toContain('55/65 °C')
    expect(html).toContain('aria-valuenow="42.5"')
    expect(html).toContain('data-threshold-pointer="true"')
    expect(html).toContain('Front-panel inlet')
    expect(html).toContain('shutdown 75°C')

    // Out-of-bounds readings clamp ARIA bounds so aria-valuemin <= aria-valuenow <= aria-valuemax
    const overheated = renderToStaticMarkup(
      createElement(TemperatureGauge, {
        label: 'ASIC',
        tempC: 105,
        severity: 'crit',
        lowAlarmC: null,
        lowWarnC: null,
        highWarnC: 85,
        highAlarmC: 95,
      }),
    )
    expect(overheated).toContain('aria-valuemax="105"')
    expect(overheated).toContain('aria-valuenow="105"')

    const freezing = renderToStaticMarkup(
      createElement(TemperatureGauge, {
        label: 'OutdoorInlet',
        tempC: -5,
        severity: 'ok',
        lowAlarmC: null,
        lowWarnC: null,
        highWarnC: 45,
        highAlarmC: 55,
      }),
    )
    expect(freezing).toContain('aria-valuemin="-5"')
    expect(freezing).toContain('aria-valuenow="-5"')
  })

  test('test_ThresholdGauge_returnsEmptyWhenNoThresholds', () => {
    const html = renderToStaticMarkup(
      createElement(TemperatureGauge, {
        label: 'TempSensor2',
        tempC: 48.0,
        severity: 'ok',
        lowAlarmC: null,
        lowWarnC: null,
        highWarnC: null,
        highAlarmC: null,
      }),
    )
    expect(html).toBe('')
  })
})
