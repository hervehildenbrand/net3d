// The single seam between net3d's core (routes, cache, prewarm, UI) and any
// source of truth. NetBox and Infrahub each provide a createXClient() that
// returns this interface; nothing above it knows which backend is active.

import type { SiteCircuit } from '@net3d/shared'
import type { SiteCable } from '../cables'
import type { SitePower } from '../power'
import type { Site, SiteDevice, SiteRack, SoTStatus } from './types'

/** A live-query device id: digits, optionally prefixed by a source key and a colon. */
export function isLiveQueryId(id: string): boolean {
  return /^(?:[a-z0-9_-]+:)?\d+$/i.test(id)
}

export interface SoTClient {
  getSites(): Promise<Site[]>
  getCircuits(): Promise<SiteCircuit[]>
  getSiteRacks(site: string): Promise<SiteRack[]>
  /** Optional: devices assigned to a site with no rack (e.g. MPLS core routers). */
  getSiteUnrackedDevices?(site: string): Promise<SiteDevice[]>
  getSiteCables(site: string): Promise<SiteCable[]>
  getSitePower(site: string): Promise<SitePower>
  napalm(deviceId: string, method: string): Promise<unknown>
  getStatus(): Promise<SoTStatus>
}
