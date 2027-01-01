import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { MobileBottomSheet, nextSheetSnap } from './MobileBottomSheet'

describe('MobileBottomSheet', () => {
  test('test_nextSheetSnap_dragUpDown_transitionsBetweenFullHalfAndClose', () => {
    expect(nextSheetSnap('half', -80, 800)).toBe('full')
    expect(nextSheetSnap('full', 80, 800)).toBe('half')
    expect(nextSheetSnap('half', 140, 800)).toBe('close')
    expect(nextSheetSnap('half', 20, 800)).toBe('half')
    expect(nextSheetSnap('full', -20, 800)).toBe('full')
    expect(nextSheetSnap('full', 320, 800)).toBe('close')
  })

  test('test_MobileBottomSheet_rendersTitleBackCloseAndSafeArea', () => {
    const html = renderToStaticMarkup(
      createElement(
        MobileBottomSheet,
        {
          title: 'Link details',
          subtitle: 'AMS1 ↔ FRA1',
          initialSnap: 'half',
          backLabel: 'Alarms',
          onBack: vi.fn(),
          onClose: vi.fn(),
        },
        createElement('div', null, 'Sheet body'),
      ),
    )

    expect(html).toContain('role="dialog"')
    expect(html).toContain('Link details')
    expect(html).toContain('AMS1 ↔ FRA1')
    expect(html).toContain('Alarms')
    expect(html).toContain('aria-label="Close"')
    expect(html).toContain('Expand')
    expect(html).toContain('safe-area-inset-bottom')
    expect(html).toContain('Sheet body')

    const fullHtml = renderToStaticMarkup(
      createElement(
        MobileBottomSheet,
        {
          title: 'Device',
          initialSnap: 'full',
          onClose: vi.fn(),
        },
        createElement('div', null, 'Details'),
      ),
    )
    expect(fullHtml).toContain('Compact')
    expect(fullHtml).toContain('data-sheet-backdrop="true"')
  })
})
