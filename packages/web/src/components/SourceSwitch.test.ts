import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { SourceSwitchView, type SourceSwitchViewProps } from './SourceSwitch'

function render(props: Partial<SourceSwitchViewProps>): string {
  return renderToStaticMarkup(
    createElement(SourceSwitchView, { backend: 'netbox', infrahubUp: true, compact: false, onSwitch: () => {}, ...props }),
  )
}

/** The opening tag of the button whose accessible name is `name`. */
function buttonTag(markup: string, name: string): string {
  const tag = markup.match(/<button[^>]*>/g)?.find((t) => t.includes(`aria-label="${name}"`))
  if (!tag) throw new Error(`no button named ${name} in ${markup}`)
  return tag
}

describe('SourceSwitchView', () => {
  test('test_sourceSwitch_infrahubAbsent_rendersNothing', () => {
    expect(render({ backend: 'netbox', infrahubUp: false })).toBe('')
  })

  test('test_sourceSwitch_bothUp_marksTheActiveOne', () => {
    const markup = render({ backend: 'netbox', infrahubUp: true })
    expect(markup).toContain('role="group"')
    expect(markup).toContain('aria-label="Data source"')
    expect(buttonTag(markup, 'NetBox')).toContain('aria-pressed="true"')
    expect(buttonTag(markup, 'Infrahub')).toContain('aria-pressed="false"')
    expect(markup.replace(/<[^>]*>/g, '')).toBe('NetBoxInfrahub')
  })

  test('test_sourceSwitch_infrahubDownWhileOnIt_canStillGoBack', () => {
    const markup = render({ backend: 'infrahub', infrahubUp: false })
    expect(buttonTag(markup, 'Infrahub')).toContain('aria-pressed="true"')
    expect(buttonTag(markup, 'NetBox')).toContain('aria-pressed="false"')
    expect(buttonTag(markup, 'NetBox')).not.toContain('disabled')
  })

  test('test_sourceSwitch_compact_keepsAccessibleNames', () => {
    const markup = render({ compact: true })
    expect(markup.replace(/<[^>]*>/g, '')).toBe('')
    expect(buttonTag(markup, 'NetBox')).toBeTruthy()
    expect(buttonTag(markup, 'Infrahub')).toBeTruthy()
  })
})
