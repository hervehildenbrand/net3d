import { describe, expect, test } from 'vitest'
import type { Capabilities } from '../hooks/useCapabilities'
import { HELP_CONTENT } from './helpContent'
import { activeHelpTab, helpContext, visibleTopics, type HelpContext, type HelpTopic } from './helpModel'

function caps(overrides: Partial<Capabilities> = {}): Capabilities {
  return {
    backend: 'netbox',
    version: null,
    napalmAvailable: false,
    liveUpdatesAvailable: false,
    telemetryAvailable: false,
    historyAvailable: false,
    powerTelemetryAvailable: false,
    layoutEditable: false,
    layoutPreview: false,
    degraded: false,
    ...overrides,
  }
}

describe('helpContext', () => {
  test('test_helpContext_allOff_onlyNetboxAndPhysicalMapTrue', () => {
    const ctx = helpContext(caps(), { authEnabled: false, canViewPhysicalMap: true })
    expect(Object.entries(ctx).filter(([, on]) => on).map(([k]) => k).sort()).toEqual(['netbox', 'physicalMap'])
  })
  test('test_helpContext_napalmOnly_discoveryTrueAnyPowerFalse', () => {
    const ctx = helpContext(caps({ napalmAvailable: true }), { authEnabled: false, canViewPhysicalMap: true })
    expect([ctx.napalm, ctx.discovery, ctx.telemetry, ctx.anyPower]).toEqual([true, true, false, false])
  })
  test('test_helpContext_powerOnly_anyPowerTrueDiscoveryFalse', () => {
    const ctx = helpContext(caps({ powerTelemetryAvailable: true }), { authEnabled: false, canViewPhysicalMap: true })
    expect([ctx.power, ctx.anyPower, ctx.discovery]).toEqual([true, true, false])
  })
  test('test_helpContext_telemetryOnly_discoveryAndAnyPowerTrue', () => {
    const ctx = helpContext(caps({ telemetryAvailable: true }), { authEnabled: false, canViewPhysicalMap: true })
    expect([ctx.telemetry, ctx.discovery, ctx.anyPower, ctx.history]).toEqual([true, true, true, false])
  })
  test('test_helpContext_layoutPreviewOnly_layoutEditTrue', () => {
    expect(helpContext(caps({ layoutPreview: true }), { authEnabled: false, canViewPhysicalMap: true }).layoutEdit).toBe(true)
  })
  test('test_helpContext_infrahubSignedInRestricted_flagsFollow', () => {
    const ctx = helpContext(caps({ backend: 'infrahub' }), { authEnabled: true, canViewPhysicalMap: false })
    expect([ctx.netbox, ctx.signIn, ctx.physicalMap]).toEqual([false, true, false])
  })
})

// Every help test file declares this same literal. Do not build it from helpContext: that sets netbox.
const ALL_OFF: HelpContext = {
  telemetry: false, history: false, napalm: false, power: false, discovery: false,
  anyPower: false, layoutEdit: false, physicalMap: false, netbox: false, signIn: false, sourceSwitch: false,
}
const topics: HelpTopic[] = [
  { id: 'start', title: 'Start here', lines: ['always', { text: 'live only', needs: ['telemetry'] }] },
  { id: 'lookup', title: 'Lookup', needs: ['napalm'], lines: ['x'] },
  { id: 'both', title: 'Both', needs: ['telemetry', 'physicalMap'], lines: ['y'] },
  { id: 'empty', title: 'Empty', lines: [{ text: 'z', needs: ['history'] }] },
]

describe('visibleTopics', () => {
  test('test_visibleTopics_allOff_keepsUngatedLinesOnly', () => {
    expect(visibleTopics(topics, ALL_OFF)).toEqual([{ id: 'start', title: 'Start here', lines: ['always'] }])
  })
  test('test_visibleTopics_lineNeedMet_keepsLineInOrder', () => {
    expect(visibleTopics(topics, { ...ALL_OFF, telemetry: true })[0]?.lines).toEqual(['always', 'live only'])
  })
  test('test_visibleTopics_twoNeedsOneMet_dropsTopic', () => {
    expect(visibleTopics(topics, { ...ALL_OFF, telemetry: true }).map((t) => t.id)).not.toContain('both')
  })
  test('test_visibleTopics_twoNeedsBothMet_keepsTopic', () => {
    expect(visibleTopics(topics, { ...ALL_OFF, telemetry: true, physicalMap: true }).map((t) => t.id)).toContain('both')
  })
  test('test_visibleTopics_everyLineHidden_dropsTopic', () => {
    expect(visibleTopics(topics, ALL_OFF).map((t) => t.id)).not.toContain('empty')
  })
  test('test_visibleTopics_group_isCarriedOver', () => {
    expect(visibleTopics([{ id: 'a', title: 'A', group: 'G', lines: ['l'] }], ALL_OFF)[0]?.group).toBe('G')
  })
})

describe('activeHelpTab', () => {
  test('test_activeHelpTab_nothingPicked_followsLevel', () => {
    expect((['map', 'site', 'rack'] as const).map((l) => activeHelpTab(l, null))).toEqual(['map', 'site', 'rack'])
  })
  test('test_activeHelpTab_pickedAtThisLevel_keepsPick', () => {
    expect(activeHelpTab('site', { tab: 'words', atLevel: 'site' })).toBe('words')
  })
  test('test_activeHelpTab_pickedAtAnotherLevel_followsLevel', () => {
    expect(activeHelpTab('rack', { tab: 'words', atLevel: 'site' })).toBe('rack')
  })
})

describe('source switch help', () => {
  const LINE = 'The **NetBox** and **Infrahub** buttons beside it choose which inventory the app shows.'
  const statusLines = (ctx: HelpContext) =>
    visibleTopics(HELP_CONTENT.topics.map, ctx).find((t) => t.id === 'status')?.lines ?? []

  test('test_helpTopics_sourceSwitch_lineOnlyWhenBothSourcesAnswer', () => {
    const auth = { authEnabled: false, canViewPhysicalMap: true }
    expect(helpContext(caps(), auth).sourceSwitch).toBe(false)
    expect(statusLines(helpContext(caps(), auth))).not.toContain(LINE)
    expect(statusLines(helpContext(caps(), { ...auth, sourceSwitch: true }))).toContain(LINE)
  })
})
