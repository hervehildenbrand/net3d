import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { HELP_CONTENT, KEY_NAMES } from './helpContent'
import { HELP_WORDS } from './helpWords'
import { visibleTopics, type HelpContext, type HelpLine } from './helpModel'
import type { ViewLevel } from '../store/useAppStore'

// Every help test file declares this same literal. Do not build it from helpContext: that sets netbox.
const ALL_OFF: HelpContext = {
  telemetry: false, history: false, napalm: false, power: false, discovery: false,
  anyPower: false, layoutEdit: false, physicalMap: false, netbox: false, signIn: false, sourceSwitch: false,
}

const ALL_ON: HelpContext = Object.fromEntries(Object.keys(ALL_OFF).map((k) => [k, true])) as HelpContext
const shown = (tab: ViewLevel, ctx: HelpContext) =>
  visibleTopics(HELP_CONTENT.topics[tab], ctx).flatMap((t) => [t.title, t.group ?? '', ...t.lines]).join('\n')
const ids = (tab: ViewLevel, ctx: HelpContext) => visibleTopics(HELP_CONTENT.topics[tab], ctx).map((t) => t.id)

const TABS = ['map', 'site', 'rack'] as const
const text = (l: string | HelpLine) => (typeof l === 'string' ? l : l.text)
const SRC = fileURLToPath(new URL('..', import.meta.url)) // packages/web/src

/** All app source under `dir` (no tests, no help text), joined into one string. */
function appSource(dir: string): string {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (p !== path.join(SRC, 'help')) out.push(appSource(p))
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
      out.push(readFileSync(p, 'utf8'))
    }
  }
  return out.join('\n')
}

describe('help content guards', () => {
  test('test_helpContent_everyTab_startsWithStartHere', () => {
    for (const tab of TABS) {
      const first = HELP_CONTENT.topics[tab][0]
      expect([first?.id, first?.title, first?.needs]).toEqual(['start', 'Start here', undefined])
    }
  })
  test('test_helpContent_allConditionsOff_startHereStillShown', () => {
    for (const tab of TABS) expect(visibleTopics(HELP_CONTENT.topics[tab], ALL_OFF)[0]?.id).toBe('start')
  })
  test('test_helpContent_topicIds_uniquePerTab', () => {
    for (const tab of TABS) {
      const ids = HELP_CONTENT.topics[tab].map((t) => t.id)
      expect(new Set(ids).size).toBe(ids.length)
    }
  })
  test('test_helpContent_everyTopic_hasTitleAndLines', () => {
    for (const tab of TABS) for (const t of HELP_CONTENT.topics[tab]) {
      expect(t.title.trim()).not.toBe('')
      expect(t.lines.length).toBeGreaterThan(0)
      for (const l of t.lines) expect(text(l).trim()).not.toBe('')
    }
  })
  test('test_helpContent_boldMarkers_areBalanced', () => {
    for (const tab of TABS) for (const t of HELP_CONTENT.topics[tab]) for (const l of t.lines) {
      expect((text(l).match(/\*\*/g) ?? []).length % 2, `${tab}/${t.id}: ${text(l)}`).toBe(0)
    }
  })
  test('test_helpContent_topic_atMost140Words', () => {
    for (const tab of TABS) for (const t of HELP_CONTENT.topics[tab]) {
      const words = t.lines.map(text).join(' ').replaceAll('**', '').split(/\s+/).filter(Boolean).length
      expect(words, `${tab}/${t.id}`).toBeLessThanOrEqual(140)
    }
  })
  test('test_helpContent_boldLabels_existInTheApp', () => {
    // Every control named in bold must be a literal string somewhere in the web app's own code.
    const source = appSource(SRC)
    const missing: string[] = []
    for (const tab of TABS) for (const t of HELP_CONTENT.topics[tab]) for (const l of t.lines) {
      for (const [, label] of text(l).matchAll(/\*\*(.+?)\*\*/g)) {
        if (label && !KEY_NAMES.includes(label) && !source.includes(label)) missing.push(`${tab}/${t.id}: ${label}`)
      }
    }
    expect(missing).toEqual([])
  })
})

describe('world map help', () => {
  test('test_mapHelp_allOn_topicsInOrder', () => {
    expect(ids('map', ALL_ON)).toEqual(['start', 'moving', 'sites', 'links', 'one-link', 'stacked',
      'view-switch', 'layers', 'internet', 'alarms', 'status', 'signing-out'])
  })
  test('test_mapHelp_allOff_keepsOnlyUngatedTopics', () => {
    expect(ids('map', ALL_OFF)).toEqual(['start', 'moving', 'sites', 'links', 'one-link', 'status'])
  })
  test('test_mapHelp_allOff_namesNoAbsentControl', () => {
    for (const label of ['Traffic', 'IS-IS metric', 'Reliability', 'Plain', 'BGP external',
      'Logout', 'Traffic History', 'Inspect', 'Physical', 'Logical']) {
      expect(shown('map', ALL_OFF), label).not.toContain(label)
    }
  })
  test('test_mapHelp_allOn_namesThoseControls', () => {
    for (const label of ['Traffic', 'IS-IS metric', 'Reliability', 'Plain', 'Layers', 'BGP external',
      'Logout', 'Traffic History', 'Inspect', 'find device…', 'find site…', 'Status']) {
      expect(shown('map', ALL_ON), label).toContain(label)
    }
  })
  test('test_mapHelp_noPhysicalMapAccess_hidesSwitchAndStackTopics', () => {
    const restricted = { ...ALL_ON, physicalMap: false }
    expect(ids('map', restricted)).not.toContain('stacked')
    expect(ids('map', restricted)).not.toContain('view-switch')
  })
  test('test_mapHelp_historyOff_hidesTheChartLine', () => {
    expect(shown('map', { ...ALL_ON, history: false })).not.toContain('Traffic History')
  })
  test('test_mapHelp_allOn_mentionsExternalTrafficPanel_andAllOff_omitsIt', () => {
    expect(shown('map', ALL_ON)).toContain('External Traffic')
    expect(shown('map', ALL_OFF)).not.toContain('External Traffic')
  })
})

describe('datacenter help', () => {
  test('test_siteHelp_allOn_topicsInOrder', () => {
    expect(ids('site', ALL_ON)).toEqual(['start', 'in-out', 'camera', 'racks', 'lens', 'color-racks', 'links',
      'site-panel', 'power', 'temperature', 'cabling-check', 'diagram', 'diagram-layers', 'fabric-layout',
      'layout-editing'])
  })
  test('test_siteHelp_allOff_keepsOnlyUngatedTopics', () => {
    expect(ids('site', ALL_OFF)).toEqual(['start', 'in-out', 'camera', 'racks', 'lens', 'color-racks', 'links',
      'site-panel', 'power'])
  })
  test('test_siteHelp_allOff_namesNoAbsentControl', () => {
    for (const label of ['Logical', 'Fabric Layout', 'Fabric Highlight', 'Edit layout', 'Retry failed',
      'Split Clos', 'Hot Zones']) {
      expect(shown('site', ALL_OFF), label).not.toContain(label)
    }
  })
  test('test_siteHelp_allOn_namesThoseControls', () => {
    for (const label of ['Logical', 'Fabric Layout', 'Fabric Highlight', 'Edit layout', 'Split Clos',
      'VRF Matrix', 'Swimlanes', '← map', 'Color racks by', 'DC & Edge']) {
      expect(shown('site', ALL_ON), label).toContain(label)
    }
  })
  test('test_siteHelp_napalmOnly_showsDiagramButNotFabricLayout', () => {
    const ctx = { ...ALL_OFF, napalm: true, discovery: true }
    expect(ids('site', ctx)).toContain('diagram')
    expect(ids('site', ctx)).not.toContain('fabric-layout')
  })
  test('test_siteHelp_groups_inOrder', () => {
    const groups = visibleTopics(HELP_CONTENT.topics.site, ALL_ON).map((t) => t.group)
    expect([...new Set(groups)]).toEqual([undefined, 'The room in 3D', 'The wiring diagram (Logical)', 'In both modes'])
  })
  test('test_siteHelp_powerTopic_usesUnifiedPowerControlNotSplitPwrLoad', () => {
    const allOn = shown('site', ALL_ON)
    const allOff = shown('site', ALL_OFF)
    expect(allOn).toContain('**Power**')
    expect(allOn).toContain('**3D feeds**')
    expect(allOn).not.toContain('**Pwr**')
    expect(allOn).not.toContain('**Load**')
    expect(allOff).toContain('**Power**')
    expect(allOff).not.toContain('**3D feeds**')
  })
})

describe('rack help', () => {
  test('test_rackHelp_allOn_topicsInOrder', () => {
    expect(ids('rack', ALL_ON)).toEqual(['start', 'in-out', 'devices', 'color-devices', 'cables', 'rack-panel',
      'power', 'device-panel', 'ports', 'cable-trace', 'lldp-audit'])
  })
  test('test_rackHelp_allOff_keepsOnlyUngatedTopics', () => {
    expect(ids('rack', ALL_OFF)).toEqual(['start', 'in-out', 'devices', 'color-devices', 'cables', 'rack-panel',
      'power', 'device-panel', 'ports'])
  })
  test('test_rackHelp_allOff_namesNoAbsentControl', () => {
    for (const label of ['↯', 'LLDP audit', 'Optics', 'Live Links', 'Active Alarms']) {
      expect(shown('rack', ALL_OFF), label).not.toContain(label)
    }
  })
  test('test_rackHelp_allOn_namesThoseControls', () => {
    for (const label of ['↯', 'LLDP audit', 'Optics', 'Live Links', 'Port allocation', '← site',
      'Color devices by', 'Cables', 'IPs']) {
      expect(shown('rack', ALL_ON), label).toContain(label)
    }
  })
  test('test_rackHelp_infrahub_hidesCableTrace', () => {
    expect(ids('rack', { ...ALL_ON, netbox: false })).not.toContain('cable-trace')
    expect(shown('rack', { ...ALL_ON, netbox: false })).not.toContain('↯')
  })
})

describe('word list', () => {
  const REQUIRED = ['adjacency', 'admin down', 'anycast', 'ASN', 'backbone', 'BFD', 'BGP', 'bits per second',
    'border', 'core', 'leaf', 'spine', 'capacity', 'commit', 'circuit', 'collector', 'DAC', 'DDoS scrub',
    'discards', 'down', 'errors', 'EVPN', 'feed', 'IGP', 'IS-IS', 'IXP', 'LAG', 'LACP', 'link', 'LLDP',
    'metric', 'MPLS', 'NAPALM', 'NetBox', 'OCP', 'optic', 'OSPF', 'patch panel', 'PDU',
    'peering', 'PNI', 'PoP', 'prefix', 'rack', 'rack unit', 'reliability', 'segment routing', 'site', 'stale',
    'transit', 'undocumented link', 'utilisation', 'VNI', 'VRF', 'VTEP', 'VXLAN']
  const JARGON = ['BGP', 'IS-IS', 'OSPF', 'LLDP', 'VRF', 'VXLAN', 'EVPN', 'BFD', 'PDU', 'LAG', 'LACP', 'NAPALM',
    'gNMI', 'ASN', 'IXP', 'PNI', 'MPLS', 'VNI', 'VTEP', 'DAC', 'OCP', 'ASHRAE', 'dBm', 'SR']
  const terms = HELP_WORDS.map((w) => w.term)

  test('test_helpWords_requiredTerms_allPresent', () => {
    const lower = terms.map((t) => t.toLowerCase())
    expect(REQUIRED.filter((r) => !lower.some((t) => t.includes(r.toLowerCase())))).toEqual([])
  })
  test('test_helpWords_terms_sortedAndUnique', () => {
    expect(terms).toEqual([...terms].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })))
    expect(new Set(terms.map((t) => t.toLowerCase())).size).toBe(terms.length)
  })
  test('test_helpWords_meaning_presentAndAtMost45Words', () => {
    for (const w of HELP_WORDS) {
      const n = w.meaning.split(/\s+/).filter(Boolean).length
      expect(n, w.term).toBeGreaterThan(0)
      expect(n, w.term).toBeLessThanOrEqual(45)
    }
  })
  test('test_helpWords_acronymUsedInTopics_hasAnEntry', () => {
    const all = TABS.flatMap((tab) => HELP_CONTENT.topics[tab].flatMap((t) => [t.title, ...t.lines.map(text)])).join('\n')
    const used = JARGON.filter((j) => new RegExp(`(^|[^A-Za-z-])${j}([^A-Za-z-]|$)`).test(all))
    expect(used.filter((j) => !terms.some((t) => t.includes(j)))).toEqual([])
  })
})

describe('final review fixes', () => {
  test('test_siteHelp_allOff_omitsLiveOnlyLinkDetails', () => {
    const s = shown('site', ALL_OFF)
    expect(s).not.toContain('**BGP**')
    expect(s).not.toContain('thicker')
  })
  test('test_siteHelp_napalmOnly_diagramOmitsLiveStripsAndBlinking', () => {
    const s = shown('site', { ...ALL_OFF, napalm: true, discovery: true })
    expect(s).not.toContain('how busy each link to a spine')
    expect(s).not.toContain('blink')
  })
  test('test_rackHelp_allOff_omitsLiveRate', () => {
    expect(shown('rack', ALL_OFF)).not.toContain('its rate')
  })
  test('test_mapHelp_withLogicalSwitch_stackTopicSaysPhysicalOnly', () => {
    const stacked = visibleTopics(HELP_CONTENT.topics.map, ALL_ON).find((t) => t.id === 'stacked')
    expect(stacked?.lines.join(' ')).toContain('**Physical** view')
  })
  test('test_helpWords_plainWordsUsedInTopics_haveEntries', () => {
    const lower = HELP_WORDS.map((w) => w.term.toLowerCase())
    const need = ['dc', 'packet', 'routing protocol', 'clos', 'uplink', 'router', 'switch']
    expect(need.filter((n) => !lower.some((t) => t.includes(n)))).toEqual([])
  })
})
