import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { DescribedHud } from './components/DescribedHud'
import type { DescribedLinks } from './hooks/useDescribedCables'

const cables = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `desc:leaf-1:Ethernet${i + 1}` })) as DescribedLinks['cables']

test('test_DescribedHud_discovering_shows_progress', () => {
  const html = renderToStaticMarkup(
    createElement(DescribedHud, {
      links: { total: 2, ok: 1, failed: 0, discovering: true, cables: [] },
    }),
  )
  expect(html).toContain('leaf ports 1/2')
  expect(html).toMatch(/◐/)
})

test('test_DescribedHud_done_shows_link_count', () => {
  const html = renderToStaticMarkup(
    createElement(DescribedHud, {
      links: { total: 2, ok: 2, failed: 0, discovering: false, cables: cables(8) },
    }),
  )
  expect(html).toContain('leaf ports 2/2')
  expect(html).toContain('8 described links')
  expect(html).toMatch(/▣/)
})

test('test_DescribedHud_done_with_failures_shows_both', () => {
  const html = renderToStaticMarkup(
    createElement(DescribedHud, {
      links: { total: 2, ok: 1, failed: 1, discovering: false, cables: cables(6) },
    }),
  )
  expect(html).toContain('leaf ports 1/2')
  expect(html).toContain('6 described links')
  expect(html).toContain('1 failed')
})

test('test_DescribedHud_all_failed_shows_failure_count_without_links', () => {
  const html = renderToStaticMarkup(
    createElement(DescribedHud, {
      links: { total: 2, ok: 0, failed: 2, discovering: false, cables: [] },
    }),
  )
  expect(html).toContain('leaf ports 0/2')
  expect(html).toContain('2 failed')
  expect(html).not.toContain('described link')
})

test('test_DescribedHud_singular_link_text', () => {
  const html = renderToStaticMarkup(
    createElement(DescribedHud, {
      links: { total: 1, ok: 1, failed: 0, discovering: false, cables: cables(1) },
    }),
  )
  expect(html).toContain('1 described link')
  expect(html).not.toContain('links')
})

test('test_DescribedHud_total_zero_renders_nothing', () => {
  const html = renderToStaticMarkup(
    createElement(DescribedHud, {
      links: { total: 0, ok: 0, failed: 0, discovering: false, cables: [] },
    }),
  )
  expect(html).toBe('')
})
