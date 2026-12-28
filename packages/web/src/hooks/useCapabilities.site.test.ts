import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import {
  cableTraceAvailable,
  capabilitiesForSite,
  capabilitiesQueryOptions,
  useCapabilities,
  type Capabilities,
  type SourceStatus,
} from './useCapabilities'
import type { Site } from './useSites'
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

afterEach(() => useAppStore.setState({ selectedSiteName: null }))

const two: SourceStatus[] = [
  { key: 'main', backend: 'netbox', version: '4.2', napalmAvailable: true, reachable: true },
  { key: 'lab', backend: 'infrahub', version: null, napalmAvailable: false, reachable: false },
]
const base: Capabilities = {
  backend: 'netbox',
  version: '4.2',
  napalmAvailable: true,
  liveUpdatesAvailable: false,
  telemetryAvailable: true,
  historyAvailable: false,
  powerTelemetryAvailable: false,
  sources: two,
}
const site = (name: string, source?: string): Site => ({
  id: name, name, latitude: null, longitude: null, region: null, status: 'active', physicalAddress: null,
  facility: null, role: null, rackCount: null, deviceCount: null, hasActiveDevices: null, source,
})

test('test_capabilitiesForSite_siteOfAnotherSource_takesThatSourcesAbilities', () => {
  expect(capabilitiesForSite(base, 'lab')).toMatchObject({ backend: 'infrahub', version: null, napalmAvailable: false })
  // everything that is not per source stays as it was
  expect(capabilitiesForSite(base, 'lab')).toMatchObject({ telemetryAvailable: true, sources: two })
})

test('test_capabilitiesForSite_unknownOrNoSource_returnsTheSameObject', () => {
  expect(capabilitiesForSite(base, 'nope')).toBe(base)
  expect(capabilitiesForSite(base, undefined)).toBe(base)
  expect(capabilitiesForSite({ ...base, sources: undefined }, 'lab')).toMatchObject({ backend: 'netbox' })
})

test('test_cableTraceAvailable_mergedInventory_followsTheOpenSitesSource', () => {
  expect(cableTraceAvailable(capabilitiesForSite(base, 'main'), 'netbox')).toBe(true)
  expect(cableTraceAvailable(capabilitiesForSite(base, 'lab'), 'netbox')).toBe(false)
})

test('test_cableTraceAvailable_singleInventory_followsTheApiInUseAsBefore', () => {
  const single: Capabilities = { ...base, sources: undefined }
  expect(cableTraceAvailable(single, 'netbox')).toBe(true)
  expect(cableTraceAvailable(single, 'infrahub')).toBe(false)
  // an install that reads Infrahub behind the default API keeps the trace it has today
  expect(cableTraceAvailable({ ...single, backend: 'infrahub' }, 'netbox')).toBe(true)
})

function capabilitiesSeenWith(openSite: string | null, sites: Site[] | undefined): Capabilities | undefined {
  const client = new QueryClient()
  client.setQueryData(capabilitiesQueryOptions('netbox').queryKey, base)
  if (sites) client.setQueryData(['sites', 'netbox'], sites)
  useAppStore.setState({ selectedSiteName: openSite })
  let captured: Capabilities | undefined
  function Probe() {
    captured = useCapabilities()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
  client.clear()
  return captured
}

test('test_useCapabilities_openSiteOfAnotherSource_appliesThatSource', () => {
  const sites = [site('DC1', 'main'), site('LAB1', 'lab')]
  expect(capabilitiesSeenWith('LAB1', sites)).toMatchObject({ backend: 'infrahub', napalmAvailable: false })
  expect(capabilitiesSeenWith('DC1', sites)).toMatchObject({ backend: 'netbox', napalmAvailable: true })
})

test('test_useCapabilities_noSiteOpenOrSitesNotLoaded_keepsTheServerAnswer', () => {
  expect(capabilitiesSeenWith(null, [site('LAB1', 'lab')])).toBe(base)
  expect(capabilitiesSeenWith('LAB1', undefined)).toBe(base)
})

test('test_capabilitiesQueryOptions_mergedInventories_rereadsTheStatusEveryMinute', () => {
  // the amber "unreachable" tag has to appear, and clear, on a page that stays open
  const every = capabilitiesQueryOptions('netbox').refetchInterval as (q: unknown) => number | false
  expect(every({ state: { status: 'success', data: base } })).toBe(60_000)
  expect(every({ state: { status: 'success', data: { ...base, sources: undefined } } })).toBe(false)
  expect(every({ state: { status: 'success', data: { ...base, degraded: true } } })).toBe(30_000)
})
