import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { SiteStackChooser } from './SiteStackChooser'

test('test_SiteStackChooser_rendersOneButtonPerSite', () => {
  const html = renderToStaticMarkup(createElement(SiteStackChooser, { names: ['ORY', 'DC1'], onChoose: vi.fn() }))
  expect(html).toContain('Open ORY')
  expect(html).toContain('Open DC1')
  expect(html.match(/<button type="button"/g)).toHaveLength(2)
})

test('test_SiteStackChooser_buttonHover_callsOnHoverWithThatName', () => {
  const onHover = vi.fn()
  const el = SiteStackChooser({ names: ['ORY', 'DC1'], onChoose: vi.fn(), onHover })
  const buttons = el.props.children as Array<{ props: { onMouseEnter: () => void } }>
  buttons[1]!.props.onMouseEnter()
  expect(onHover).toHaveBeenCalledTimes(1)
  expect(onHover).toHaveBeenCalledWith('DC1')
})
