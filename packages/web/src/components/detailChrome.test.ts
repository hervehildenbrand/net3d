import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { detailPanelStyle, detailPanelStyleAt, MAP_RIGHT_DRAWER_TOP, Row, Section } from './detailChrome'

it('Section renders its title, right slot and children', () => {
  const html = renderToStaticMarkup(
    createElement(Section, {
      title: 'Peers',
      right: createElement('b', null, '3'),
      children: createElement(Row, { k: 'ASN', v: '64512' }),
    }),
  )
  for (const s of ['Peers', '<b>3</b>', 'ASN', '64512']) expect(html).toContain(s)
})

it('the panel sits above the 3D canvas', () => {
  expect(detailPanelStyle.width).toBe(450)
  expect(detailPanelStyle.zIndex).toBe(35)
})

it('detailPanelStyleAt pins map drawers below Status and Find site', () => {
  const mapStyle = detailPanelStyleAt(MAP_RIGHT_DRAWER_TOP)
  expect(mapStyle.top).toBe(98)
  expect(mapStyle.borderTop).toBe('1px solid #cbd5e1')
  expect(detailPanelStyleAt(0).top).toBe(0)
})
