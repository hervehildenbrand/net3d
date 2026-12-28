// NetBox 4.0 swapped Graphene for Strawberry, which changed how list queries are
// filtered: `rack_list(site: "x")` became `rack_list(filters: {site: {name: {exact: "x"}}})`.
// Unfiltered list queries (site_list, circuit_list) are unaffected. The field
// selections below are identical across versions — only the filter clause differs.

export type NetBoxMajor = 3 | 4

/** Major version driving the GraphQL dialect. Defaults to 3 (the existing instance). */
export function parseNetBoxMajor(version: string | null | undefined): NetBoxMajor {
  if (!version) return 3
  const m = /(\d+)/.exec(version)
  if (!m) return 3
  return Number(m[1]) >= 4 ? 4 : 3
}

/** `list(...)` filter clause for a single site name, per dialect. */
function siteFilter(site: string, version: NetBoxMajor): string {
  return version >= 4 ? `filters: {site: {name: {exact: "${site}"}}}` : `site: "${site}"`
}

/**
 * Every site with the statuses needed to tell whether it has an active device.
 * 3.x returns all nested rows; 4.x caps nested lists at 1000, so ask for one active row.
 */
export function activeDevicesQuery(version: NetBoxMajor): string {
  const devices =
    version >= 4 ? `devices(filters: {status: {exact: STATUS_ACTIVE}}, pagination: {limit: 1})` : 'devices'
  return `{
  site_list {
    id
    ${devices} { status }
  }
}`
}

const DEVICE_FIELDS = `id
      name
      position
      face
      status
      serial
      asset_tag
      description
      platform { name }
      primary_ip4 { address }
      oob_ip { address }
      role { name color }
      device_type { u_height model part_number is_full_depth manufacturer { name } custom_fields }`

export function siteRacksQuery(site: string, version: NetBoxMajor): string {
  return `{
  rack_list(${siteFilter(site, version)}) {
    id
    name
    u_height
    location { name }
    devices {
      ${DEVICE_FIELDS}
    }
  }
}`
}

/**
 * Devices belonging to a site, selecting `rack { id }` so unracked rows
 * (`rack == null`) can be filtered client-side across both NetBox 3.x and 4.x.
 * On 4.x, accepts offset pagination so dense sites (>1000 devices) never truncate.
 */
export function siteUnrackedDevicesQuery(
  site: string,
  version: NetBoxMajor,
  page?: CablePage,
): string {
  const filters = siteFilter(site, version)
  const args =
    version >= 4 && page ? `${filters}, pagination: {offset: ${page.offset}, limit: ${page.limit}}` : filters
  return `{
  device_list(${args}) {
      rack { id }
      ${DEVICE_FIELDS}
  }
}`
}

const DEVICE_TERM = `name device { name rack { name } }`
// Note: CircuitTerminationType.site exists in 3.7 but was removed in 4.x (scope).
// cables.ts only needs circuit.cid, so we never select site here — valid on both.
// `type` (interface form factor, e.g. "100gbase-x-qsfp28") drives bandwidth coloring;
// only InterfaceType carries it — patch-panel/console/power ports have no line rate.
// The front->rear pass-through pairing (patch-panel trace): 3.x exposes the
// flat rear_port FK; NetBox 4.6 replaced it with the multi-position mappings
// relation, and selecting the flat field there is a validation error.
function terminationFragments(version: NetBoxMajor): string {
  const frontRear = version >= 4 ? `mappings { rear_port { name } }` : `rear_port { name }`
  return `__typename
      ... on InterfaceType { ${DEVICE_TERM} type }
      ... on FrontPortType { ${DEVICE_TERM} ${frontRear} }
      ... on RearPortType { ${DEVICE_TERM} }
      ... on ConsolePortType { ${DEVICE_TERM} }
      ... on ConsoleServerPortType { ${DEVICE_TERM} }
      ... on PowerPortType { ${DEVICE_TERM} }
      ... on PowerOutletType { ${DEVICE_TERM} }
      ... on PowerFeedType { name rack { name } }
      ... on CircuitTerminationType { circuit { cid } }`
}

export interface CablePage {
  offset: number
  limit: number
}

// CableFilter has no direct site field in 4.x; filter via the termination's site.
// That matches once per termination (twice for an intra-site cable) and caps at
// 1000 rows, so DISTINCT is required to return unique, complete cables — and any
// site with >1000 cables must be fetched page by page (OffsetPaginationInput).
function cableFilter(site: string, version: NetBoxMajor, page?: CablePage): string {
  if (version < 4) return `site: "${site}"`
  const filters = `filters: {terminations: {site: {name: {exact: "${site}"}}}, DISTINCT: true}`
  return page ? `${filters}, pagination: {offset: ${page.offset}, limit: ${page.limit}}` : filters
}

export function siteCablesQuery(site: string, version: NetBoxMajor, page?: CablePage): string {
  return `{
  cable_list(${cableFilter(site, version, page)}) {
    id
    type
    status
    color
    a_terminations {
      ${terminationFragments(version)}
    }
    b_terminations {
      ${terminationFragments(version)}
    }
  }
}`
}

// Power panels filter by their own site; feeds have no direct site, so they
// filter via their panel's site. Field selections are identical across dialects.
export function sitePowerQuery(site: string, version: NetBoxMajor): string {
  const panelFilter = version >= 4 ? `filters: {site: {name: {exact: "${site}"}}}` : `site: "${site}"`
  const feedFilter =
    version >= 4 ? `filters: {power_panel: {site: {name: {exact: "${site}"}}}}` : `site: "${site}"`
  return `{
  power_panel_list(${panelFilter}) {
    id
    name
    location { name }
  }
  power_feed_list(${feedFilter}) {
    id
    name
    status
    voltage
    amperage
    phase
    supply
    type
    max_utilization
    power_panel { name }
    rack { name }
  }
}`
}

// circuit_list itself isn't filtered, but the per-termination site field moved:
// 3.7 exposes `site` directly; 4.x exposes it via the `termination` scope union.
export function circuitsQuery(version: NetBoxMajor): string {
  const termSite =
    version >= 4
      ? `termination { __typename ... on SiteType { name } }`
      : `site { name }`
  return `{
  circuit_list {
    id
    cid
    status
    commit_rate
    description
    provider { name }
    terminations { term_side ${termSite} }
  }
}`
}
