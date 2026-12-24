import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) =>
    createElement('mock-line', { 'data-role': props.depthWrite === false ? 'halo' : 'core' }),
}))

vi.mock('./errorPulse', () => ({
  usePulseSubscriber: () => {},
  computePulseSample: () => ({
    coreOpacity: 1,
    coreColorHex: '#dc2626',
    haloOpacity: 0.4,
    haloColorHex: '#ef4444',
  }),
}))

import { PulsingLine } from './PulsingLine'

describe('PulsingLine stable root structure', () => {
  test('test_pulsingLine_pulseKindToggles_keepsCoreLineMounted', () => {
    const pts: [number, number, number][] = [
      [0, 0, 0],
      [1, 1, 1],
    ]
    const idleHtml = renderToStaticMarkup(createElement(PulsingLine, { points: pts, color: '#0ea5e9', pulseKind: null }))
    const alertHtml = renderToStaticMarkup(createElement(PulsingLine, { points: pts, color: '#dc2626', pulseKind: 'down' }))
    // Both states must wrap the core <Line> in <group> so toggling pulseKind never swaps root type
    expect(idleHtml).toMatch(/^<group><mock-line data-role="core"><\/mock-line><\/group>$/)
    expect(alertHtml).toMatch(/^<group><mock-line data-role="halo"><\/mock-line><mock-line data-role="core"><\/mock-line><\/group>$/)
  })
})
