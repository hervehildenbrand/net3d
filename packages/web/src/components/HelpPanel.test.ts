import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { HelpContent, HelpContext } from '../help/helpModel'
import type { ViewLevel } from '../store/useAppStore'
import { handleHelpEscapeKey, HelpBody, HelpPanel, splitBold } from './HelpPanel'
import { HelpControl } from './HelpControl'

// Every help test file declares this same literal. Do not build it from helpContext: that sets netbox.
const ALL_OFF: HelpContext = {
  telemetry: false, history: false, napalm: false, power: false, discovery: false,
  anyPower: false, layoutEdit: false, physicalMap: false, netbox: false, signIn: false, sourceSwitch: false,
}

const FIXTURE: HelpContent = {
  topics: {
    map: [
      { id: 'start', title: 'Start here', lines: ['Click **← map** to go back.'] },
      { id: 'lookup', title: 'Lookup tool', needs: ['napalm'], lines: ['Find the path.'] },
      { id: 'g1', title: 'First grouped', group: 'Group G', lines: ['one'] },
      { id: 'g2', title: 'Second grouped', group: 'Group G', lines: ['two'] },
    ],
    site: [{ id: 'start', title: 'Start here', lines: ['The room.'] }],
    rack: [{ id: 'start', title: 'Start here', lines: ['The cabinet.'] }],
  },
  words: [{ term: 'BGP', meaning: 'How networks tell each other what they can reach.' }],
}

const html = (el: ReactElement) => renderToStaticMarkup(el)
const pressed = (s: string) => /<button[^>]*aria-pressed="true"[^>]*>([^<]*)</.exec(s)?.[1]
const panel = (level: ViewLevel, ctx = ALL_OFF) =>
  html(createElement(HelpPanel, { level, ctx, top: 84, onClose: () => {}, content: FIXTURE }))

describe('HelpPanel', () => {
  test('test_HelpPanel_eachLevel_selectsItsTab', () => {
    expect([pressed(panel('map')), pressed(panel('site')), pressed(panel('rack'))])
      .toEqual(['World map', 'Datacenter', 'Rack'])
  })
  test('test_HelpPanel_tabs_fourInOrder', () => {
    expect([...panel('map').matchAll(/aria-pressed="(?:true|false)"[^>]*>([^<]*)</g)].map((m) => m[1]))
      .toEqual(['World map', 'Datacenter', 'Rack', 'Words'])
  })
  test('test_HelpPanel_startTopic_onlyOneOpen', () => {
    const s = panel('map')
    expect(s.match(/<details[^>]* open=""/g)).toHaveLength(1)
    expect(s).toMatch(/<details[^>]* open=""[^>]*><summary[^>]*>Start here/)
  })
  test('test_HelpPanel_unmetNeed_hidesTopic', () => {
    expect(panel('map')).not.toContain('Lookup tool')
    expect(panel('map', { ...ALL_OFF, napalm: true })).toContain('Lookup tool')
  })
  test('test_HelpPanel_group_headingDrawnOnce', () => {
    expect(panel('map').match(/Group G/g)).toHaveLength(1)
  })
  test('test_HelpPanel_boldMarkers_becomeStrong', () => {
    const s = panel('map')
    expect(s).toContain('<strong>← map</strong>')
    expect(s).not.toContain('**')
  })
  test('test_HelpPanel_card_scrollsInsideWindow', () => {
    const s = panel('map')
    expect(s).toContain('overflow-y:auto')
    expect(s).toContain('max-height:calc(100vh - 172px)')
  })
  test('test_HelpPanel_region_isLabelledWithClose', () => {
    const s = panel('map')
    expect(s).toContain('role="region"')
    expect(s).toContain('aria-label="Help"')
    expect(s).toContain('aria-label="Close help"')
  })
  test('test_handleHelpEscapeKey_escapeClosesAndOtherKeysIgnore', () => {
    const onClose = vi.fn()
    const prevent = vi.fn()
    expect(handleHelpEscapeKey({ key: 'Enter', preventDefault: prevent }, onClose)).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    expect(prevent).not.toHaveBeenCalled()

    expect(handleHelpEscapeKey({ key: 'Escape', preventDefault: prevent }, onClose)).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(prevent).toHaveBeenCalledTimes(1)
  })
})

describe('HelpBody', () => {
  test('test_HelpBody_wordsTab_listsTermAndMeaning', () => {
    const s = html(createElement(HelpBody, { tab: 'words', ctx: ALL_OFF, content: FIXTURE }))
    expect(s).toContain('<strong>BGP</strong>')
    expect(s).toContain('How networks tell each other what they can reach.')
  })
})

describe('splitBold', () => {
  test('test_splitBold_mixedText_alternatesPlainAndBold', () => {
    expect(splitBold('a **b** c')).toEqual([
      { text: 'a ', bold: false }, { text: 'b', bold: true }, { text: ' c', bold: false },
    ])
  })
})

describe('HelpControl', () => {
  test('test_HelpControl_editing_rendersNothing', () => {
    expect(html(createElement(HelpControl, { level: 'site', ctx: ALL_OFF, editing: true }))).toBe('')
  })
  test('test_HelpControl_closed_showsOnlyTheButton', () => {
    const s = html(createElement(HelpControl, { level: 'map', ctx: ALL_OFF, editing: false }))
    expect(s).toContain('? Help')
    expect(s).toContain('aria-expanded="false"')
    expect(s).not.toContain('role="region"')
  })
})
