// Backend-agnostic domain types — the contract every source-of-truth (SoT)
// adapter (NetBox, Infrahub, ...) must produce. These shapes are what the
// Fastify routes, cache/prewarm, and the web UI consume; they intentionally
// carry no backend-specific naming so a second backend plugs in unchanged.

export interface Site {
  id: string
  name: string
  latitude: number | null
  longitude: number | null
  region: string | null
  status: string
  physicalAddress: string | null
  facility: string | null
  /** Derived from the site's compute/pop tag; null when untagged. */
  role: 'compute' | 'pop' | null
  rackCount: number | null
  deviceCount: number | null
  /** Has at least one device with status active; null when unknown (lookup failed). */
  hasActiveDevices: boolean | null
  /** Key of the inventory the site comes from; absent when one plain inventory is configured. */
  source?: string
}

// Sites being torn down (or gone) aren't rendered. Covers NetBox (decommissioning,
// retired; 3.7 returns them UPPERCASE) and the Infrahub schema (decommissioned).
const HIDDEN_SITE_STATUSES = new Set(['decommissioning', 'decommissioned', 'retired'])
export const isHiddenSiteStatus = (status: string | null | undefined): boolean =>
  HIDDEN_SITE_STATUSES.has(status?.toLowerCase() ?? '')

export interface DeviceSpecs {
  cpuModel?: string
  cpuCores?: number
  ramGb?: number
  storageTb?: number
  /** Typical/allocated power draw in watts (from the device type); drives rack load. */
  powerDrawW?: number
}

export interface SiteDevice {
  id: string
  name: string
  /** U position; null for unpositioned (e.g. child/0U) devices. */
  position: number | null
  face: string | null
  roleName: string
  roleColor: string
  uHeight: number
  model: string
  /** Vendor part number of the device type; left out when the inventory records none. */
  partNumber?: string
  manufacturer: string
  isFullDepth: boolean
  status: string
  /** Hardware specs from device-type fields; undefined when not documented. */
  specs?: DeviceSpecs
  /** Inventory fields; null when not set. */
  serial: string | null
  assetTag: string | null
  description: string | null
  platform: string | null
  /** primary_ip4 address, with mask (e.g. "10.0.0.5/24"). */
  primaryIp: string | null
  /** out-of-band mgmt address, with mask. */
  oobIp: string | null
}

export interface SiteRack {
  id: string
  name: string
  uHeight: number
  location: string | null
  devices: SiteDevice[]
}

/** One inventory of a merged view, as reported by the status call. */
export interface SoTSourceStatus {
  key: string
  backend: 'netbox' | 'infrahub'
  version: string | null
  napalmAvailable: boolean
  reachable: boolean
}

/** Which source of truth is serving data, and its live capabilities. */
export interface SoTStatus {
  backend: 'netbox' | 'infrahub'
  /** Backend version string, or null if unknown. */
  version: string | null
  /** True only when live device queries (NAPALM) are available. */
  napalmAvailable: boolean
  /** Every inventory in order; present only with the merged client. */
  sources?: SoTSourceStatus[]
}
