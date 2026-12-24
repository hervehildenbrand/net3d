/**
 * Test fixture shared by the alternative fabric view tests (split, matrix, swimlanes):
 * DC1 with 3 border-leaf pods, 2 spines, a firewall, a local and a remote WAN router,
 * an L2+L3 VTEP pair (hall-a), an L2-only pair and a single VTEP (hall-b), and a
 * non-fabric OOB rack. Plus small markup helpers for renderToStaticMarkup output.
 */
import { vi } from 'vitest'
import {
  buildLogicalGraph,
  type GraphDevice,
  type SiteFabricIndex,
  type SiteFabricIndexDevice,
  type SiteFabricIndexVrf,
  type SiteTelemetry,
  type TopologyCable,
} from '@net3d/shared'
import type { RackInput } from '../lib/siteDiagramLayout'
import type { FabricAltViewProps } from './FabricCanvasSvg'

export const SITE = 'DC1'
const RACKS: [string, string, Record<string, string>][] = [
  ['NET-01', 'hall-a', { 'blf-11': 'switch_border_leaf', 'blf-12': 'switch_border_leaf', 'sp-1': 'switch_spine', 'fw-01': 'firewall_internet' }],
  ['NET-02', 'hall-a', { 'blf-21': 'switch_border_leaf', 'blf-22': 'switch_border_leaf', 'sp-2': 'switch_spine' }],
  ['NET-03', 'hall-a', { 'blf-31': 'switch_border_leaf', 'blf-32': 'switch_border_leaf', 'rt-01': 'router_core' }],
  ['R-01', 'hall-a', { 'lf-01': 'switch_leaf', 'lf-02': 'switch_leaf' }],
  ['R-02', 'hall-b', { 'lf-03': 'switch_leaf', 'lf-04': 'switch_leaf' }],
  ['R-03', 'hall-b', { 'lf-05': 'switch_leaf', 'oob-01': 'switch_tor_oob' }],
  ['R-04', 'hall-b', { 'oob-02': 'switch_tor_oob' }],
]
const BLFS = ['blf-11', 'blf-12', 'blf-21', 'blf-22', 'blf-31', 'blf-32']
const LEAFS = ['lf-01', 'lf-02', 'lf-03', 'lf-04', 'lf-05']

const dev = (name: string, roleName: string, site = SITE): GraphDevice => ({ id: `${name}-id`, name, siteName: site, roleName, roleColor: '64748b' })

export function buildSite() {
  const devices: GraphDevice[] = [dev('core-01', 'router_core', 'BB1')]
  const racks: RackInput[] = RACKS.map(([name, location, roles]) => {
    const ds = Object.entries(roles).map(([n, r]) => dev(n, r))
    devices.push(...ds)
    return { id: `${name.toLowerCase()}-rack`, name, location, devices: ds.map((d) => ({ id: d.id, roleName: d.roleName })) }
  })
  const links: TopologyCable[] = []
  const cable = (a: string, b: string) =>
    links.push({ id: `${a}~${b}`, a: { deviceName: a, name: `p${links.length}` }, b: { deviceName: b, name: `p${links.length}` } })
  for (const s of ['sp-1', 'sp-2']) for (const n of [...BLFS, ...LEAFS]) cable(n, s)
  cable('core-01', 'blf-31')
  cable('rt-01', 'blf-31')
  cable('fw-01', 'blf-11')
  return { graph: buildLogicalGraph({ devices, links, circuits: [], circuitSites: {}, lldp: {} }, SITE, null), racks }
}

export const bgp = (est: number, tot: number, evpn = 2) => ({ established: est, total: tot, down: tot - est, evpnEstablished: evpn, evpnTotal: evpn, stale: false })
export const ospf = (up: number, total: number) => ({ up, total, down: total - up, stale: false })
export const vxlan = (l2: number, l3: number) => ({ interface: 'Vxlan1', operState: 'UP', l2VniCount: l2, l3VniCount: l3, vniDownCount: 0, remoteVtepCount: 9, stale: false })
export const vrf = (name: string, devices: string[]): SiteFabricIndexVrf => ({ name, l3Vni: null, devices, bgpDownDevices: [] })

export function buildIndex(): SiteFabricIndex {
  const devices: Record<string, SiteFabricIndexDevice> = {}
  for (const b of BLFS) devices[b] = { bgp: bgp(4, 4), ospf: ospf(2, 2), vxlan: vxlan(3, 12) }
  devices['sp-1'] = { bgp: bgp(11, 11, 11), ospf: ospf(11, 11) }
  devices['sp-2'] = { bgp: bgp(11, 11, 11), ospf: ospf(11, 11) }
  devices['lf-01'] = { bgp: bgp(2, 2), ospf: ospf(2, 2), vxlan: vxlan(12, 2) }
  devices['lf-02'] = { bgp: bgp(2, 2), ospf: ospf(2, 2), vxlan: vxlan(10, 2) }
  devices['lf-03'] = { bgp: bgp(2, 2), ospf: ospf(2, 2), vxlan: vxlan(7, 0) }
  devices['lf-04'] = { bgp: bgp(2, 2), ospf: ospf(2, 2), vxlan: vxlan(8, 0) }
  devices['lf-05'] = { bgp: bgp(2, 2), ospf: ospf(2, 2), vxlan: vxlan(4, 0) }
  return {
    site: SITE,
    updatedAt: '2026-12-08T00:00:00Z',
    vrfs: [
      vrf('VRF-ALPHA', ['blf-11', 'blf-12', 'lf-01', 'lf-02']),
      vrf('VRF-BETA', ['blf-21', 'blf-22', 'lf-03', 'lf-04']),
      vrf('VRF-GAMMA', ['blf-31', 'blf-32']),
    ],
    vnis: [],
    esis: [],
    devices,
  }
}

/**
 * Live rates on pod 3 (blf-31): its WAN trunks to core-01 (p22: 2G out, 1G in) and rt-01 (p23: 500M each way),
 * and its spine riser to sp-1 (p4: 7G out, 3G in). Ports are numbered in buildSite's cable order.
 */
export function fabricTelemetry(): SiteTelemetry {
  const port = (txBps: number, rxBps: number) => ({ txBps, rxBps, capacityBps: 100e9, stale: false })
  return { devices: { 'blf-31': { p22: port(2e9, 1e9), p23: port(5e8, 5e8), p4: port(7e9, 3e9) } } }
}

export function fabricViewProps(over: Partial<FabricAltViewProps> = {}): FabricAltViewProps {
  const { graph, racks } = buildSite()
  return {
    siteName: SITE,
    graph,
    racks,
    telemetry: undefined,
    fabricIndex: buildIndex(),
    insets: { top: 280, right: 16, bottom: 16, left: 252 },
    onSelectDevice: vi.fn(),
    onSelectSite: vi.fn(),
    fabricHighlightOverride: null,
    ...over,
  }
}

/** The markup of the first element carrying attr="value", up to its next sibling of the same attribute. */
export const section = (html: string, attr: string, value: string) => {
  const start = html.indexOf(`${attr}="${value}"`)
  if (start < 0) return ''
  const next = html.indexOf(`${attr}="`, start + attr.length + 2)
  return html.slice(start, next < 0 ? undefined : next)
}
/** The opening tag of the first element carrying attr="value" (value is a regex source). */
export const openTag = (html: string, attr: string, value: string) => html.match(new RegExp(`<\\w+ [^>]*${attr}="${value}"[^>]*>`))?.[0] ?? ''
