// Chooses and constructs the active source-of-truth client from configuration.
// This is the only place that knows both backends exist; everything downstream
// depends solely on the SoTClient interface.

import { verifyConnection, type SourceCheck } from '../connection-check'
import { createNetBoxClient, netboxFetch } from '../netbox'
import { createInfrahubClient } from '../infrahub/client'
import type { SoTClient } from './client'
import { createCompositeClient } from './composite'
import type { Site } from './types'

export type SoTBackend = 'netbox' | 'infrahub'

/** One inventory of the SOT_SOURCES_JSON list. */
export interface SoTSourceConfig {
  key: string
  backend: SoTBackend
  /** Trailing slashes removed. */
  url: string
  token: string
  tlsVerify: boolean
  /** Infrahub only. */
  branch: string
  /** Site names to take; undefined = all. */
  sites?: string[]
}

/** Words the code already uses as id prefixes: a source key must not be one of them. */
export const RESERVED_SOURCE_KEYS: ReadonlySet<string> = new Set([
  'desc', 'lldp', 'igp', 'ext', 'site', 'cid', 'port', 'pair', 'circuit', 'bgp', 'device',
])

const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/**
 * Parse SOT_SOURCES_JSON. The setting holds tokens, so no error message quotes
 * any part of it other than a source key.
 */
export function parseSourcesJson(raw: string | undefined): SoTSourceConfig[] {
  if (!raw?.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('SOT_SOURCES_JSON must be valid JSON')
  }
  if (!Array.isArray(parsed)) throw new Error('SOT_SOURCES_JSON must be a JSON array of sources')
  const sources: SoTSourceConfig[] = []
  const seen = new Set<string>()
  parsed.forEach((entry: unknown, i) => {
    const bad = (what: string): never => {
      throw new Error(`SOT_SOURCES_JSON: source #${i + 1}: ${what}`)
    }
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return bad('must be an object')
    const e = entry as Record<string, unknown>
    if (e.enabled === false) return
    const key = e.key
    if (typeof key !== 'string' || !/^[a-z0-9_-]+$/i.test(key)) {
      return bad('key must be made of letters, digits, "-" or "_"')
    }
    const lower = key.toLowerCase()
    if (RESERVED_SOURCE_KEYS.has(lower)) return bad(`key "${key}" is reserved`)
    if (seen.has(lower)) return bad(`key "${key}" is already used`)
    seen.add(lower)
    if (e.backend !== 'netbox' && e.backend !== 'infrahub') return bad('backend must be "netbox" or "infrahub"')
    if (!nonEmptyString(e.url)) return bad('url must be a non-empty string')
    if (!nonEmptyString(e.token)) return bad('token must be a non-empty string')
    if (e.sites !== undefined && !(Array.isArray(e.sites) && e.sites.every(nonEmptyString))) {
      return bad('sites must be a list of site names')
    }
    sources.push({
      key,
      backend: e.backend,
      url: e.url.trim().replace(/\/+$/, ''),
      token: e.token.trim(),
      tlsVerify: e.tlsVerify !== false,
      branch: nonEmptyString(e.branch) ? e.branch.trim() : 'main',
      ...(e.sites ? { sites: e.sites as string[] } : {}),
    })
  })
  if (sources.length === 0) throw new Error('SOT_SOURCES_JSON must contain at least one enabled source')
  return sources
}

/** True when the composite client is needed: two or more sources, or one source with a `sites` list. */
export function usesComposite(sources: readonly SoTSourceConfig[]): boolean {
  return sources.length > 1 || sources[0]?.sites !== undefined
}

export interface SoTConfig {
  backend: SoTBackend
  /** The SOT_SOURCES_JSON list in order (first = primary); empty when the setting is absent. */
  sources: SoTSourceConfig[]
  topologyTimeoutMs: number
  netbox: { url?: string; token?: string; tlsVerify: boolean }
  infrahub: { url?: string; token?: string; branch: string; tlsVerify: boolean }
}

/** Parse the SoT configuration from an environment bag (defaults to process.env). */
export function getSoTConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SoTConfig {
  const sources = parseSourcesJson(env.SOT_SOURCES_JSON)
  const first = sources[0]
  // with a source list the first source decides the kind; SOT_BACKEND is ignored
  const raw = first?.backend ?? env.SOT_BACKEND ?? 'netbox'
  if (raw !== 'netbox' && raw !== 'infrahub') {
    throw new Error(`SOT_BACKEND must be "netbox" or "infrahub" (got "${raw}")`)
  }
  const topologyTimeoutMs = Number(env.TOPOLOGY_TIMEOUT_MS ?? 120_000)
  if (!Number.isSafeInteger(topologyTimeoutMs) || topologyTimeoutMs <= 0 || topologyTimeoutMs > 2_147_483_647) {
    throw new Error('TOPOLOGY_TIMEOUT_MS must be a positive integer no greater than 2147483647')
  }
  const netbox = {
    url: env.NETBOX_URL,
    token: env.NETBOX_TOKEN,
    // verification on unless explicitly disabled (scoped per-client via undici)
    tlsVerify: env.NETBOX_TLS_VERIFY !== 'false',
  }
  const infrahub = {
    url: env.INFRAHUB_URL,
    token: env.INFRAHUB_TOKEN,
    branch: env.INFRAHUB_BRANCH ?? 'main',
    tlsVerify: env.INFRAHUB_TLS_VERIFY !== 'false',
  }
  return {
    backend: raw,
    sources,
    topologyTimeoutMs,
    netbox: first?.backend === 'netbox' ? { url: first.url, token: first.token, tlsVerify: first.tlsVerify } : netbox,
    infrahub:
      first?.backend === 'infrahub'
        ? { url: first.url, token: first.token, branch: first.branch, tlsVerify: first.tlsVerify }
        : infrahub,
  }
}

/** Construct the SoT client for the configured backend (the merged one when the source list asks for it), or throw with a clear hint. */
export function createSoTClient(config: SoTConfig, opts: { seedSites?: readonly Site[] } = {}): SoTClient {
  if (usesComposite(config.sources)) {
    const { topologyTimeoutMs } = config
    return createCompositeClient(
      config.sources.map(({ key, backend, url, token, tlsVerify, branch, sites }) => ({
        key,
        backend,
        sites,
        client:
          backend === 'infrahub'
            ? createInfrahubClient(url, token, { branch, tlsVerify, topologyTimeoutMs })
            : createNetBoxClient(url, token, { tlsVerify, topologyTimeoutMs }),
      })),
      { onWarn: (msg) => console.warn(`net3d: ${msg}`), seedSites: opts.seedSites },
    )
  }
  if (config.backend === 'infrahub') {
    const { url, token, branch, tlsVerify } = config.infrahub
    if (!url || !token) {
      throw new Error('INFRAHUB_URL and INFRAHUB_TOKEN must be set when SOT_BACKEND=infrahub')
    }
    return createInfrahubClient(url, token, { branch, tlsVerify, topologyTimeoutMs: config.topologyTimeoutMs })
  }
  const { url, token, tlsVerify } = config.netbox
  if (!url || !token) {
    throw new Error('NETBOX_URL and NETBOX_TOKEN must be set (see .env.example)')
  }
  return createNetBoxClient(url, token, { tlsVerify, topologyTimeoutMs: config.topologyTimeoutMs })
}

/**
 * What the disk cache of a merged source list belongs to: the whole ordered list
 * without its tokens. Any change starts a fresh cache, so no entry of a removed
 * or reordered source is ever served. Undefined unless the merged client is used.
 */
export function sourcesCacheIdentity(sources: readonly SoTSourceConfig[]): string | undefined {
  if (!usesComposite(sources)) return undefined
  return JSON.stringify(sources.map((s) => [s.key, s.backend, s.url, s.branch, s.sites ? [...s.sites].sort() : null]))
}

/** One start-up check per source of the list; `fetchImpl` is injectable for testing. */
export function sourceChecks(sources: readonly SoTSourceConfig[], fetchImpl?: typeof fetch): SourceCheck[] {
  return sources.map((s) => ({
    key: s.key,
    check: async () => {
      if (s.backend === 'netbox') {
        const info = await verifyConnection(s.url, s.token, fetchImpl ?? netboxFetch(s.tlsVerify))
        return `NetBox ${info.version ?? '(unknown version)'}, NAPALM ${info.napalmAvailable ? 'available' : 'not installed'}`
      }
      const client = createInfrahubClient(s.url, s.token, { branch: s.branch, tlsVerify: s.tlsVerify, fetch: fetchImpl })
      return `Infrahub ${(await client.getStatus()).version ?? '(unknown version)'} (branch ${s.branch})`
    },
  }))
}
