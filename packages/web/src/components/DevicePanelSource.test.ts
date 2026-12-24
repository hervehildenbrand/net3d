import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, test, vi } from 'vitest'
import type { Capabilities } from '../hooks/useCapabilities'
import type { SiteDevice } from '../hooks/useSiteDetail'
import { DevicePanel } from './DevicePanel'

const DEVICE: SiteDevice = {
  id: '42',
  name: 'leaf-01',
  roleName: 'switch_leaf',
  roleColor: '2563eb',
  manufacturer: 'Arista',
  model: 'DCS-7050SX3',
  position: 40,
  face: 'FRONT',
  uHeight: 1,
  isFullDepth: true,
  status: 'active',
  serial: 'JPE123456',
  assetTag: null,
  description: null,
  platform: 'arista-eos',
  primaryIp: null,
  oobIp: null,
}

const INFRAHUB_CAPS: Capabilities = {
  backend: 'infrahub',
  version: '1.9.8',
  napalmAvailable: false,
  liveUpdatesAvailable: false,
  telemetryAvailable: true,
  historyAvailable: false,
  powerTelemetryAvailable: false,
  layoutEditable: false,
  layoutPreview: false,
  degraded: false,
}

/**
 * An install with only Infrahub is served at `/api`: the store still says `netbox`, the
 * server's own answer says `infrahub`. The panel must follow the server.
 */
function renderOnInfrahubData(props: Partial<Parameters<typeof DevicePanel>[0]>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['meta', 'netbox'], INFRAHUB_CAPS)
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(DevicePanel, { device: DEVICE, cables: [], napalmAvailable: false, onClose: vi.fn(), ...props }),
    ),
  )
}

describe('DevicePanel names the inventory its data comes from', () => {
  test('test_devicePanel_infrahubData_firstSectionSaysInfrahub', () => {
    const html = renderOnInfrahubData({ gnmiLldp: {} })
    expect(html).toContain('>Infrahub<')
    expect(html).toContain('LLDP audit — Infrahub vs reality')
    expect(html).not.toContain('NetBox')
  })

  test('test_devicePanel_infrahubNoLiveData_doesNotBlameNetBox', () => {
    const html = renderOnInfrahubData({})
    expect(html).toContain('live data unavailable')
    expect(html).not.toContain('NetBox')
  })
})
