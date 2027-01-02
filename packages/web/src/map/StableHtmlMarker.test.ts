import { describe, expect, test, vi } from 'vitest'

vi.mock('leaflet', () => ({ divIcon: vi.fn((o: Record<string, unknown>) => o) }))
vi.mock('./leafletReact', () => ({ Marker: vi.fn(() => null) }))

import { patchMarkerHtmlInPlace } from './StableHtmlMarker'

describe('StableHtmlMarker', () => {
  test('test_stableHtmlMarker_htmlUpdate_mutatesInPlaceWithoutCallingSetIcon', () => {
    const setIcon = vi.fn()
    const inner = {
      tagName: 'DIV',
      className: 'link-error-pulse-pill',
      style: { cssText: 'color:red' },
      innerHTML: '1.2G',
    }
    const rootEl = {
      innerHTML: '<div class="link-error-pulse-pill" style="color:red">1.2G</div>',
      firstElementChild: inner,
    }
    const fakeMarker = {
      getElement: () => rootEl,
      setIcon,
    }

    // Identical html is a pure no-op
    const changedSame = patchMarkerHtmlInPlace(fakeMarker, rootEl.innerHTML, rootEl.innerHTML)
    expect(changedSame).toBe(false)
    expect(setIcon).not.toHaveBeenCalled()

    // Updated html mutates in place without ever calling marker.setIcon()
    const nextHtml = '<div class="link-error-pulse-pill" style="color:orange">1.4G</div>'
    const changed = patchMarkerHtmlInPlace(fakeMarker, rootEl.innerHTML, nextHtml)
    expect(changed).toBe(true)
    expect(setIcon).not.toHaveBeenCalled()
    expect(rootEl.innerHTML === nextHtml || inner.innerHTML === '1.4G').toBe(true)
  })
})
