import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import { SitesMenu } from './SitesMenu'
import type { SourceStatus } from '../hooks/useCapabilities'
import type { Site } from '../hooks/useSites'
import { SOURCE_UNREACHABLE_HINT } from '../lib/sourceTag'
import { useAppStore } from '../store/useAppStore'

// renderToStaticMarkup reads Zustand's initial state; forward selectors to the live store (as SitesMenu.test.ts does).
vi.mock('../store/useAppStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/useAppStore')>()
  const bound = Object.assign(
    <T,>(selector: (state: ReturnType<typeof actual.useAppStore.getState>) => T) =>
      selector(actual.useAppStore.getState()),
    actual.useAppStore,
  )
  return { ...actual, useAppStore: bound }
})

const initialOpen = useAppStore.getState().sitesMenuOpen
afterEach(() => useAppStore.setState({ sitesMenuOpen: initialOpen }))

const site = (name: string, source?: string): Site => ({
  id: name, name, latitude: null, longitude: null, region: 'emea', status: 'active', physicalAddress: null,
  facility: null, role: null, rackCount: null, deviceCount: null, hasActiveDevices: true, source,
})
const sources: SourceStatus[] = [
  { key: 'main', backend: 'netbox', version: '4.2', napalmAvailable: true, reachable: true },
  { key: 'lab', backend: 'infrahub', version: null, napalmAvailable: false, reachable: false },
]
const menu = (props: { sites: Site[]; sources?: SourceStatus[] }) => {
  useAppStore.setState({ sitesMenuOpen: true })
  return renderToStaticMarkup(createElement(SitesMenu, props))
}

test('test_SitesMenu_twoSources_eachRowNamesItsSource', () => {
  const html = menu({ sites: [site('DC1', 'main'), site('LAB1', 'lab')], sources })
  // muted tag for an inventory that answers
  expect(html).toContain('DC1<span style="margin-left:6px;font-size:10px;color:#94a3b8">main</span>')
  // amber tag with the hint for one that does not
  expect(html).toContain(`LAB1<span style="margin-left:6px;font-size:10px;color:#b45309" title="${SOURCE_UNREACHABLE_HINT}">lab</span>`)
})

test('test_SitesMenu_oneInventory_rowsCarryNoTag', () => {
  expect(menu({ sites: [site('DC1')] })).toContain('>DC1</div>')
  expect(menu({ sites: [site('DC1', 'main')], sources: [sources[0]!] })).toContain('>DC1</div>')
})
