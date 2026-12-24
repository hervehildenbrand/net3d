import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { BACKDROP_LINKS, BACKDROP_POPS, BACKDROP_SITES, LoginShell } from './LoginShell'

describe('LoginShell', () => {
  test('test_backdropLinks_everyLink_joinsTwoDistinctExistingPoints', () => {
    const pointCount = BACKDROP_SITES.length + BACKDROP_POPS.length
    const seen = new Set<string>()
    const linked = new Set<number>()
    for (const [a, b] of BACKDROP_LINKS) {
      expect(a).not.toBe(b)
      for (const i of [a, b]) {
        expect(Number.isInteger(i) && i >= 0 && i < pointCount).toBe(true)
        linked.add(i)
      }
      const key = [a, b].sort().join('-')
      expect(seen.has(key)).toBe(false)
      seen.add(key)
    }
    // no site or point of presence is left floating without a link
    expect(linked.size).toBe(pointCount)
  })

  test('test_loginShell_default_rendersDecorativeDrawingAndChildrenInPanel', () => {
    const html = renderToStaticMarkup(createElement(LoginShell, null, createElement('p', null, 'PANEL_BODY')))
    expect(html).toContain('PANEL_BODY')
    expect(html).toContain('net3d')
    // three racks per site, one drawn path per link plus its traffic twin
    expect(html.match(/login-rise/g)).toHaveLength(BACKDROP_SITES.length * 3)
    expect(html.match(/login-draw/g)).toHaveLength(BACKDROP_LINKS.length)
    expect(html.match(/login-flow/g)).toHaveLength(BACKDROP_LINKS.length)
    // decoration only: hidden from assistive tech and carries no labels
    expect(html.match(/<svg[^>]*>/g)!.every((tag) => tag.includes('aria-hidden="true"'))).toBe(true)
    expect(html).not.toContain('<text')
    expect(html).not.toContain('login-busy')
  })

  test('test_loginShell_busy_marksShellSoTrafficSpeedsUp', () => {
    const html = renderToStaticMarkup(createElement(LoginShell, { busy: true }, null))
    expect(html).toContain('login-busy')
  })
})
