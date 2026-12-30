import Fastify, { LogController, type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from 'fastify'
import { createHash } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import path from 'node:path'
import fastifyStatic from '@fastify/static'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import {
  circuitDirections,
  circuitEnds,
  circuitLinks,
  computeSeriesStats,
  describedPeer,
  emptyBgpExternalHistory,
  encodePolyline5,
  groupCircuitsBySitePair,
  HISTORY_RANGE_SPECS,
  isHistoryRange,
  isReliabilityWindow,
  lldpTargets,
  LOGICAL_RULES_VERSION,
  mapTelemetryToCables,
  projectRouteSources,
  shortName,
  Semaphore,
  SITE_LAYOUT_VERSION,
  validateLayoutInput,
  validateLogicalRules,
  type BgpMapResponse,
  type BgpStubSessionsResponse,
  type CircuitGroup,
  type CircuitHealthSummary,
  type CircuitRoutes,
  type CollectorTopology,
  type DeviceAlarmSummary,
  type DeviceBgpSummary,
  type DeviceEvpnSummary,
  type DeviceForwardingSummary,
  type DeviceHardwareSummary,
  type DeviceNtpSummary,
  type DeviceOpticsResponse,
  type DevicePipelineSummary,
  type DevicePortDescriptions,
  type DevicePowerSource,
  type DeviceQoSSummary,
  type DeviceResourcesSummary,
  type DeviceVxlanSummary,
  type FleetDeviceAlarmsResponse,
  type HistoryRange,
  type LinkOpticSummary,
  type LinkReliabilityDetailResponse,
  type LinkReliabilityResponse,
  type LldpNeighbor,
  type LogicalRules,
  type LogicalRulesInput,
  type PowerHistoryScope,
  type RouteSources,
  type SiteDevicesTelemetry,
  type SiteLayout,
  type SiteLldp,
  type SiteTelemetry,
  type TopologyCable,
  type TrafficHistoryResponse,
  type WanOutagesResponse,
} from '@net3d/shared'
import { historyTimeLimit, PrometheusBusyError, type HistoryTarget, type PrometheusClient } from './prometheus'
import { scopeTopology } from './topology'
import {
  buildBgpExternalHistoryResponse,
  buildBgpMap,
  mergeNapalmBgpPrefixes,
  resolveBgpDeviceSite,
  selectInternetBgp,
  type BgpIfaceSnapshot,
  type BgpPolicy,
} from './bgp'
import { buildCircuitHealthMap } from './circuit-health'
import { buildFleetDeviceAlarms, buildSiteDevicesTelemetry, buildSiteFabricIndex } from './device-facts'
import {
  collectSiteReferencedIfaces,
  compactSiteTelemetry,
  summarizeSiteDeviceHealth,
} from './telemetry-compact'
export { compactSiteTelemetry, summarizeSiteDeviceHealth } from './telemetry-compact'
import { TtlCache } from './cache'
import { NapalmUnreachableError } from './netbox'
import { isLiveQueryId, type SoTClient } from './sot/client'
import { splitSourceId } from './sot/composite'
import { buildDeviceOwners, type OwnerSite } from './device-owner'
import type { Site } from './sot/types'
import type { DiskCacheStore } from './persistence'
import { VersionConflictError, type LayoutStore, type LogicalRulesStore } from './layout-store'
import { allSiteDevices, loadSiteDetail, prewarmCaches, type SiteDetail } from './prewarm'
import { buildDeviceIndex } from './devices'
import {
  projectDeviceBgp,
  type CollectorDeviceRecord,
  type CollectorHealthSnapshot,
  type CollectorMetricDescriptor,
  type CollectorProtocolCounts,
  type NetstatexClient,
} from './netstatex'
import { createPerfSampler, type ParsedNetstatexPromMetrics, type PerfSampleResult } from './netstatex-metrics'
import {
  createReliabilityStore,
  evaluateBackboneIsisLinks,
  type ReliabilityStore,
} from './reliability-store'
import {
  collectWanOutageObservations,
  createWanOutageTracker,
  type WanOutageStore,
} from './wan-outages'
import { assembleSystemStatus, buildStatusSummary, type SotDeviceIdentity } from './status'
import type { AuthAppConfig } from './auth/config'
import { createSessionManager } from './auth/session'
import { isApiPath, registerAuthGuard, registerAuthRoutes } from './auth/routes'
import { SseBroadcaster, type InvalidateEvent } from './events'
import {
  parseNetboxWebhook,
  parseInfrahubWebhook,
  verifyNetboxSignature,
  verifyInfrahubSignature,
  type WebhookImpact,
} from './webhooks'

// Stale entries are served instantly and refreshed in the background, so a
// TTL here is "how old may data get before a refresh starts", not a hard cutoff.
const SWR = { staleWhileRevalidate: true }
/** For NetBox answers: while it fails, ask it once per 10 s, not once per viewer. */
const SWR_NETBOX = { ...SWR, failureTtlMs: 10_000 }

export const CACHE_TTL = {
  sites: 300_000,
  circuits: 300_000,
  siteDetail: 120_000,
} as const

export const NAPALM_METHODS = {
  get_facts: 30_000,
  get_environment: 15_000,
  get_interfaces: 10_000,
  // LLDP backs the cabling overlay — discovery is expensive (one SSH per
  // device through NetBox) and now runs site-wide from site entry; topology
  // changes slowly: cache for 60 minutes. The DevicePanel "live audit" shares
  // this cache, so audit answers can be up to an hour old — accepted.
  get_lldp_neighbors: 3_600_000,
} as const

export interface AppDeps {
  /** The active source-of-truth client (NetBox or Infrahub). */
  netbox: SoTClient
  /** Which backend `netbox` is; reported by /api/meta even when it's unreachable. */
  backend?: 'netbox' | 'infrahub'
  /** Max NAPALM calls in flight; more wait up to napalmWaitMs, then 429. */
  napalmConcurrency?: number
  /** How long a NAPALM call may wait for a free slot before 429. */
  napalmWaitMs?: number
  /**
   * Requests per minute per client IP on rate-limited /api routes. Behind a NAT
   * (a team on one VPN address) this is effectively a shared budget.
   */
  rateLimitMax?: number
  /** Pre-warm all caches at startup and refresh on an interval (0 = once only). */
  prewarm?: { intervalMs?: number; concurrency?: number }
  /** Absolute path to the built web UI; when set, serve it with an SPA fallback. */
  webDist?: string
  /** When set, /api/* (except /api/health) requires `Authorization: Bearer <token>`. */
  apiToken?: string
  /**
   * Origins allowed to embed net3d in an iframe (in addition to 'self'). Unset
   * keeps the default same-origin-only posture. When set, CSP frame-ancestors
   * lists these origins and the legacy X-Frame-Options header is dropped (it
   * can't express an arbitrary allowed origin; modern browsers honor the CSP).
   */
  frameAncestors?: string[]
  /** Fastify logger config; default false keeps tests quiet. */
  logger?: FastifyServerOptions['logger']
  /**
   * Which proxies to trust for X-Forwarded-For. 'loopback' suits nginx on the same
   * host: clients can't forge their IP, and a directly exposed app ignores the header.
   */
  trustProxy?: FastifyServerOptions['trustProxy']
  /** When set, the cache is persisted to disk and hydrated on boot (survives restarts). */
  persist?: DiskCacheStore
  /** Durable store for user-edited floor plans; when unset, layout routes are not registered. */
  layoutStore?: LayoutStore
  /** Durable store for the logical site diagram's role rules (one global document). */
  logicalRulesStore?: LogicalRulesStore
  /** Gate for layout writes. Off (default) keeps the read-only posture: PUT/DELETE → 403. */
  layoutEditable?: boolean
  /** Sandbox: editor UI available but changes never persist (Save disabled; writes still 403). */
  layoutPreview?: boolean
  /** Shared secret for SoT webhooks; unset = webhook + SSE routes disabled (404). */
  webhookSecret?: string
  /** gNMI telemetry collector (netstatex); unset = telemetry route absent. */
  netstatex?: NetstatexClient
  /** Prometheus client for historical traffic graphs; unset = history routes absent. */
  prometheus?: PrometheusClient
  /** Active traffic threshold (bps) for highlighting DDoS scrub links; default 100 kbps. */
  bgpScrubActiveBps?: number
  /** Which VRFs, peer groups and AS numbers the BGP map draws (BGP_* variables); unset = generic defaults. */
  bgpPolicy?: BgpPolicy
  /** Real fiber paths by circuit cid (CIRCUIT_ROUTES_FILE); unset = none, map draws arcs. */
  circuitRoutes?: CircuitRoutes
  circuitSources?: RouteSources
  /** Optional LDAP authentication & signed session config; unset = open (showcase / demo). */
  auth?: AuthAppConfig
  /** Durable store for backbone IS-IS link reliability history; defaults to in-memory when netstatex is set. */
  reliabilityStore?: ReliabilityStore
  /** Background reliability sampling interval in ms (default 15_000; 0 disables). */
  reliabilitySampleIntervalMs?: number
  /** Durable store for WAN outage tracking; defaults to in-memory when netstatex is set. */
  wanOutageStore?: WanOutageStore
  /** Background WAN outage polling interval in ms (default 30_000; 0 disables). */
  outagePollIntervalMs?: number
}

// Payloads worth persisting. LLDP is slow-changing and costs minutes of device queries on a large site after
// every restart, so it survives (its 1 h TTL is kept via the stored expiry). Other napalm:*
// is live device state (short TTL, evicting get()) and meta is tiny: both excluded.
const PERSISTABLE_KEYS = (key: string): boolean =>
  key === 'sites' ||
  key === 'circuits' ||
  key === 'meta' ||
  key.startsWith('site:') ||
  (key.startsWith('napalm:') && key.endsWith(':get_lldp_neighbors'))

class NapalmBusyError extends Error {}
/** Negative-cache short-circuit: no dial happened, so nothing worth logging. */
class NapalmRecentlyDownError extends NapalmUnreachableError {}
/** Thrown inside a cached builder so an outage becomes a 503 and is never cached. */
class TelemetryUnavailableError extends Error {}

/** If-Match: "<updatedAt>" -> that string; If-None-Match: * -> null (must not exist); neither -> undefined (unconditional). */
function expectedVersion(headers: IncomingHttpHeaders): string | null | undefined {
  const m = headers['if-match']
  if (typeof m === 'string') return m.replace(/^"(.*)"$/, '$1')
  return headers['if-none-match'] === '*' ? null : undefined
}

function audit(
  req: FastifyRequest,
  event: 'layout_saved' | 'layout_deleted',
  doc: 'floor-plan' | 'logical-rules',
  updatedAt: string | undefined,
  expected: string | null | undefined,
  site?: string,
): void {
  req.log.info(
    {
      audit: event,
      doc,
      site,
      ip: req.ip,
      ...(req.authUser ? { user: req.authUser.username } : {}),
      updatedAt,
      conditional: expected !== undefined,
    },
    'layout write',
  )
}

export function buildApp({
  netbox,
  backend = 'netbox',
  napalmConcurrency = 8,
  napalmWaitMs = 10_000,
  rateLimitMax = 300,
  prewarm,
  webDist,
  apiToken,
  frameAncestors,
  logger = false,
  trustProxy = 'loopback',
  persist,
  layoutStore,
  logicalRulesStore,
  layoutEditable = false,
  layoutPreview = false,
  webhookSecret,
  netstatex,
  prometheus,
  bgpScrubActiveBps,
  bgpPolicy,
  circuitRoutes = {},
  circuitSources,
  auth,
  reliabilityStore,
  reliabilitySampleIntervalMs = 15_000,
  wanOutageStore,
  outagePollIntervalMs = 30_000,
}: AppDeps): FastifyInstance {
  const app = Fastify({ logger, trustProxy, logController: new LogController({ disableRequestLogging: true }) })
  const cache = new TtlCache(persist ? { persist, shouldPersist: PERSISTABLE_KEYS } : undefined)
  // Seed memory from disk before serving so the first post-restart request hits
  // the persisted copy (then revalidates in the background like any stale entry).
  cache.hydrate()

  // Defense-in-depth headers. The CSP is permissive enough for the WebGL/map UI
  // (raster tiles, GL textures, inline styles from R3F/drei); tune in the browser
  // if violations appear. crossOriginEmbedderPolicy is off so cross-origin map
  // tiles/textures load without requiring CORP headers on every tile server.
  // When embedding is configured, allow those origins to frame us via CSP and
  // drop X-Frame-Options (it only knows DENY/SAMEORIGIN — no arbitrary origin).
  const frameAncestorsDirective =
    frameAncestors && frameAncestors.length ? ["'self'", ...frameAncestors] : undefined

  app.register(helmet, {
    crossOriginEmbedderPolicy: false,
    ...(frameAncestorsDirective ? { xFrameOptions: false } : {}),
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        ...(frameAncestorsDirective ? { frameAncestors: frameAncestorsDirective } : {}),
        // 'blob:' is required by @react-three/drei <Text> → troika-worker-utils,
        // which spawns a worker from a blob and importScripts(blob:) inside it.
        // importScripts is governed by script-src (not worker-src), so without this
        // the 3D room's text worker is CSP-blocked and racks fail to render.
        scriptSrc: ["'self'", 'blob:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'", 'https:'],
        workerSrc: ["'self'", 'blob:'],
        fontSrc: ["'self'", 'data:'],
      },
    },
  })
  app.register(rateLimit, {
    max: rateLimitMax,
    timeWindow: '1 minute',
    hook: 'preHandler',
    keyGenerator: (req) => req.authUser?.username ?? req.ip,
  })

  const sessions = auth
    ? createSessionManager({ secret: auth.sessionSecret, ttlSeconds: auth.sessionTtlSeconds })
    : undefined

  // Optional authentication + cross-origin write guard. When LDAP auth is configured,
  // every /api/* route (except /api/health, /api/auth/*, and HMAC webhooks) requires
  // an authorized session cookie (or optional apiToken). When unset, preserves the
  // existing open / apiToken-only posture.
  registerAuthGuard(app, { auth, apiToken, sessions })

  if (prewarm) {
    const ttl = { sites: CACHE_TTL.sites, circuits: CACHE_TTL.circuits, siteDetail: CACHE_TTL.siteDetail }
    // a full warm can take minutes on a dense instance — never let cycles overlap
    let warming = false
    const warm = async () => {
      if (warming) return
      warming = true
      try {
        await prewarmCaches(cache, netbox, ttl, prewarm.concurrency)
      } catch (err) {
        app.log.warn(err)
      } finally {
        warming = false
      }
    }
    void warm()
    if (prewarm.intervalMs && prewarm.intervalMs > 0) {
      const timer = setInterval(() => void warm(), prewarm.intervalMs)
      timer.unref()
      app.addHook('onClose', async () => clearInterval(timer))
    }
  }

  // Periodically drop expired volatile keys (history:*) so RSS stays bounded.
  const sweepTimer = setInterval(() => cache.sweepExpired(600_000, PERSISTABLE_KEYS), 60_000)
  sweepTimer.unref()
  app.addHook('onClose', async () => clearInterval(sweepTimer))

  // /api routes live in a child plugin registered AFTER rate-limit so that
  // @fastify/rate-limit's onRoute hook (it attaches the limiter as each route is
  // registered) actually sees them — routes added to the root before the deferred
  // plugin finishes loading would silently skip rate limiting. (helmet's global
  // onRequest hook applies regardless, which is why headers worked but limits didn't.)
  app.register(async function apiRoutes(app) {
    app.get('/api/health', async () => ({ status: 'ok' }))
    registerAuthRoutes(app, { auth, sessions })

    const canEditLayoutFor = (req: FastifyRequest): boolean =>
      layoutEditable && (!auth || Boolean(req.authUser?.isAdmin || req.authUser?.isSuperAdmin))

    const canViewPhysicalMapFor = (req: FastifyRequest): boolean =>
      !auth || Boolean(req.authBearer || req.authUser?.canViewPhysicalMap)

    app.get('/api/meta', async (req) => {
      const effectiveLayoutEditable = canEditLayoutFor(req)
      try {
        const status = await cache.getOrSet('meta', CACHE_TTL.sites, () => netbox.getStatus(), SWR)
        // layout flags are server-config, not SoT status — merge per response.
        return {
          ...status,
          layoutEditable: effectiveLayoutEditable,
          layoutPreview,
          liveUpdatesAvailable: !!webhookSecret,
          // present only with a collector: off, the payload matches a build without telemetry
          ...(netstatex && { telemetryAvailable: true }),
          ...(prometheus && { historyAvailable: true, powerTelemetryAvailable: true }),
        }
      } catch (err) {
        app.log.warn(err)
        // showcase degrades gracefully: no capabilities ≠ broken app
        return {
          backend,
          version: null,
          napalmAvailable: false,
          degraded: true,
          layoutEditable: effectiveLayoutEditable,
          layoutPreview,
          liveUpdatesAvailable: !!webhookSecret,
          ...(netstatex && { telemetryAvailable: true }),
          ...(prometheus && { historyAvailable: true, powerTelemetryAvailable: true }),
        }
      }
    })

    const loadSites = () => cache.getOrSet('sites', CACHE_TTL.sites, () => netbox.getSites(), SWR_NETBOX)

    // The same device name can exist in several sites (two inventories merged), while the
    // collector knows each name once. Each name has ONE owner site: every join on a bare
    // device name below asks these helpers, so live data never lands on the other device.

    /** Loads the collector's device list into the cache when a collector with `devices` is configured; never throws. */
    const ensureCollectorHosts = async (): Promise<void> => {
      if (!netstatex?.devices) return
      await cache
        .getOrSet('telemetry:devices-raw', 15_000, () => netstatex.devices!(), { staleOnErrorMs: 45_000 })
        .catch(() => undefined) // without the list the owner rule falls back to source order
    }
    /** Device name -> owning site, from cached sites and site details only (never loads an inventory). */
    const deviceOwners = (): Record<string, string> => {
      const hosts = new Map(
        (cache.peek<CollectorDeviceRecord[]>('telemetry:devices-raw') ?? []).map((d) => [d.name, d.mgmtHost]),
      )
      const sites: OwnerSite[] = []
      for (const s of cache.peek<Site[]>('sites') ?? []) {
        const detail = cache.peek<SiteDetail>(`site:${s.name}`)
        // a site of a source after the first carries that source's key in its id
        if (detail) sites.push({ site: s.name, secondary: splitSourceId(s.id).key !== null, devices: allSiteDevices(detail) })
      }
      return buildDeviceOwners(sites, (name) => hosts.get(name))
    }
    const bgpDeviceSites = (routers: Set<string>, sites: Site[]) => {
      // Only infer a site for routers we have never seen. A contradicted address rules out a name.
      const unseen = new Set(routers)
      for (const site of sites) {
        const detail = cache.peek<SiteDetail>(`site:${site.name}`)
        if (detail) for (const d of allSiteDevices(detail)) unseen.delete(d.name)
      }
      return resolveBgpDeviceSite(unseen, deviceOwners(), sites.map((s) => s.name))
    }
    const sourceAllowsNapalm = (source?: string) =>
      cache
        .getOrSet('meta', CACHE_TTL.sites, () => netbox.getStatus(), SWR)
        .then((s) => {
          if (!s.sources) return s.napalmAvailable
          const owner = s.sources.find((x) => x.key === source)
          return !!owner?.reachable && owner.napalmAvailable
        })
        .catch(() => false)
    /** Names of this site's devices that the site owns. */
    const ownedNames = (site: string, detail: SiteDetail): Set<string> => {
      const owners = deviceOwners()
      return new Set(allSiteDevices(detail).map((d) => d.name).filter((n) => owners[n] === site))
    }
    /** True when the site holds a device of this name but does not own it. */
    const isShadowed = (site: string, name: string): boolean => {
      const detail = cache.peek<SiteDetail>(`site:${site}`)
      return !!detail && allSiteDevices(detail).some((d) => d.name === name) && deviceOwners()[name] !== site
    }

    app.get('/api/sites', async (_req, reply) => {
      try {
        return await loadSites()
      } catch (err) {
        app.log.error(err)
        return reply.code(502).send({ error: 'netbox_unavailable' })
      }
    })

    app.get<{ Params: { name: string } }>('/api/sites/:name', async (req, reply) => {
      try {
        const { name } = req.params
        const cached = cache.peek<SiteDetail>(`site:${name}`)
        // Any other name would cost NetBox queries and stay in memory and on disk for ever.
        // Without the list a site loaded earlier is still served.
        const sites = await loadSites().catch((err: unknown) => {
          if (cached) return null
          throw err
        })
        if (sites && !sites.some((s) => s.name === name)) return reply.code(404).send({ error: 'unknown_site' })
        return await cache.getOrSet(
          `site:${name}`,
          CACHE_TTL.siteDetail,
          () => loadSiteDetail(netbox, name, cache.peek<SiteDetail>(`site:${name}`)),
          SWR_NETBOX,
        )
      } catch (err) {
        app.log.error(err)
        return reply.code(502).send({ error: 'netbox_unavailable' })
      }
    })

    const napalmSlots = new Semaphore(napalmConcurrency)
    const fetchNapalm = (id: string, method: string, ttl: number): Promise<unknown> =>
      cache.getOrSet(`napalm:${id}:${method}`, ttl, async () => {
        if (cache.get(`napalm-down:${id}`) || cache.get(`napalm-timeout:${id}:${method}`)) {
          throw new NapalmRecentlyDownError('recently unreachable')
        }
        let release: () => void
        try {
          // ponytail: an abandoned request still runs and fills the cache; wire
          // request-close aborts only if abandoned sweeps clog the queue.
          release = await napalmSlots.acquire(AbortSignal.timeout(napalmWaitMs))
        } catch {
          throw new NapalmBusyError()
        }
        try {
          return await netbox.napalm(id, method)
        } catch (err) {
          // Connection refused short-circuits all methods on the device for 60 s;
          // a single slow getter timing out backs off only that method so other getters stay usable.
          if (err instanceof NapalmUnreachableError) cache.set(`napalm-down:${id}`, true, 60_000)
          else if ((err as Error)?.name === 'TimeoutError') cache.set(`napalm-timeout:${id}:${method}`, true, 60_000)
          throw err
        } finally {
          release()
        }
      })

    app.get<{ Params: { id: string; method: string } }>(
      '/api/devices/:id/napalm/:method',
      // guarded by the NAPALM concurrency cap; a warm LLDP sweep is ~180 cache hits
      { config: { rateLimit: false } },
      async (req, reply) => {
        const { id, method } = req.params
        if (!isLiveQueryId(id)) return reply.code(400).send({ error: 'invalid_device_id' })
        // hasOwn: 'constructor' and the like exist on every object
        const ttl = Object.hasOwn(NAPALM_METHODS, method)
          ? NAPALM_METHODS[method as keyof typeof NAPALM_METHODS]
          : undefined
        if (ttl === undefined) {
          return reply.code(400).send({ error: 'method_not_allowed', allowed: Object.keys(NAPALM_METHODS) })
        }
        try {
          return await fetchNapalm(id, method, ttl)
        } catch (err) {
          if (err instanceof NapalmBusyError) {
            app.log.warn({ id, method }, 'napalm busy')
            return reply.code(429).send({ error: 'napalm_busy' })
          }
          if (err instanceof NapalmUnreachableError) {
            // err.message carries the device IP ("cannot connect to <ip>") — keep
            // it server-side only; clients get a generic, non-leaking detail.
            if (!(err instanceof NapalmRecentlyDownError)) app.log.warn(err)
            return reply.code(503).send({ error: 'unreachable', detail: 'device unreachable' })
          }
          app.log.error(err)
          return reply.code(502).send({ error: 'netbox_unavailable' })
        }
      },
    )

    // One NAPALM LLDP sweep per site, however many viewers ask; 2 lanes so 4 cold sites fill the 8 slots.
    const siteSweeps = new Map<string, Promise<void>>()
    const sweepSite = (site: string, ids: string[]): void => {
      if (siteSweeps.has(site)) return
      const queue = ids.map((id) => ({ id, tries: 0 }))
      const lane = async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          try {
            await fetchNapalm(job.id, 'get_lldp_neighbors', NAPALM_METHODS.get_lldp_neighbors)
          } catch (err) {
            // busy = the slot queue already waited napalmWaitMs: re-queue; after 3 tries it simply stays pending
            if (err instanceof NapalmBusyError) {
              if (++job.tries < 3) queue.push(job)
              continue
            }
            cache.set(`lldp-failed:${job.id}`, true, 600_000) // don't re-dial a broken device on every 3 s re-check
          }
        }
      }
      const run = Promise.all([lane(), lane()]).then(() => undefined)
      siteSweeps.set(
        site,
        run.finally(() => siteSweeps.delete(site)),
      )
    }

    // A whole site's LLDP in one request: collector first (devices whose lldp stream is LIVE),
    // cached NAPALM answers next, and a background NAPALM sweep for the rest.
    app.get<{ Params: { site: string }; Querystring: { rack?: string; retry?: string } }>(
      '/api/sites/:site/lldp',
      async (req, reply) => {
        // read-only view of what GET /api/sites/:name cached — never loads the SoT on demand
        const detail = cache.peek<SiteDetail>(`site:${req.params.site}`)
        if (!detail) return reply.code(404).send({ error: 'unknown_site' })
        const targets = lldpTargets(detail.racks, req.query.rack ?? null)

        let collector: { byDevice: Record<string, Record<string, LldpNeighbor[]>>; live: Set<string>; authoritative: boolean } | null = null
        if ((netstatex?.lldpSnapshot || netstatex?.lldp) && netstatex.devices) {
          try {
            const [snap, devices] = await Promise.all([
              netstatex.lldpSnapshot
                ? cache.getOrSet('lldp:collector:snap', 30_000, () => netstatex.lldpSnapshot!())
                : cache.getOrSet('lldp:collector', 30_000, () => netstatex.lldp!()).then((byDevice) => ({
                    available: false,
                    byDevice,
                  })),
              cache.getOrSet('telemetry:devices-raw', 15_000, () => netstatex.devices!()),
            ])
            collector = {
              byDevice: snap.byDevice,
              live: new Set(devices.filter((d) => d.lldpLive).map((d) => d.name)),
              authoritative: snap.available,
            }
          } catch (err) {
            app.log.warn(`netstatex lldp unavailable: ${(err as Error).message}`)
          }
        }

        // live queries of the inventory behind THIS site: a merged view can mix kinds
        const source = cache.peek<Site[]>('sites')?.find((s) => s.name === req.params.site)?.source
        const napalmAvailable = await sourceAllowsNapalm(source)
        await ensureCollectorHosts()
        const owned = ownedNames(req.params.site, detail)

        if (req.query.retry === '1') for (const d of targets) cache.delete(`lldp-failed:${d.id}`)
        const out: SiteLldp = { devices: {}, pending: [], failed: [], total: targets.length }
        for (const d of targets) {
          // When /api/v1/lldp answered 200 (authoritative), a LIVE device absent from byDevice genuinely has 0 neighbors.
          // When /api/v1/lldp returned 404 or a legacy client without lldpSnapshot is used, trust only explicit rows.
          // a name this site does not own is another device on the collector: never show its rows here
          const isLive = owned.has(d.name) && (collector?.live.has(d.name) ?? false)
          const rows = isLive
            ? collector!.authoritative
              ? (collector!.byDevice[d.name] ?? {})
              : collector!.byDevice[d.name]
            : undefined
          if (rows) {
            out.devices[d.name] = rows
            continue
          }
          if (!napalmAvailable) continue
          const hit = cache.get<{ get_lldp_neighbors?: Record<string, LldpNeighbor[]> }>(
            `napalm:${d.id}:get_lldp_neighbors`,
          )
          if (hit) out.devices[d.name] = hit.get_lldp_neighbors ?? {}
          else if (
            cache.get(`napalm-down:${d.id}`) ||
            cache.get(`napalm-timeout:${d.id}:get_lldp_neighbors`) ||
            cache.get(`lldp-failed:${d.id}`)
          ) {
            out.failed.push(d.id)
          } else out.pending.push(d.id)
        }
        if (!napalmAvailable) out.total = Object.keys(out.devices).length
        if (out.pending.length) sweepSite(req.params.site, out.pending)
        return out
      },
    )

    // A flat, backend-agnostic device index for the search box. Built ONLY from
    // per-site detail already in the cache (which the prewarm loop fills in the
    // background) — it never loads a site on demand. That keeps the request a
    // microsecond flatten and, crucially, non-blocking: one cold or slow site
    // (a known failure mode for a dense SoT) must not hang the whole index. The
    // index is complete in steady state and grows as prewarm warms sites after a
    // restart. Identical code serves NetBox and Infrahub (chosen by SOT_BACKEND).
    app.get<{ Querystring: { compact?: string } }>('/api/devices', async (req, reply) => {
      try {
        const sites = await loadSites()
        const details = new Map<string, SiteDetail>()
        for (const s of sites) {
          // peek (not get): include a site as long as it's ever been warmed —
          // its detail TTL (2 min) lapses faster than a full prewarm of a dense
          // SoT, and get()'s eviction would oscillate sites in/out of the index.
          const detail = cache.peek<SiteDetail>(`site:${s.name}`)
          if (detail) details.set(s.name, detail)
        }
        reply
          .header('X-Indexed-Sites', details.size)
          .header('X-Total-Sites', sites.length)
          .header('X-Prewarm-Enabled', Boolean(prewarm))
        await ensureCollectorHosts()
        const owners = deviceOwners()
        // A device whose name another site owns stays listed (the search finds it), but marked:
        // views that join sites by device name must not hang the owner's links on it.
        const full = buildDeviceIndex(details).map((d) => (owners[d.name] === d.siteName ? d : { ...d, shadowed: true }))
        if (req.query.compact === '1' || req.query.compact === 'true') {
          return full.map(({ position: _pos, status: _st, ...rest }) => rest)
        }
        return full
      } catch (err) {
        app.log.error(err)
        return reply.code(502).send({ error: 'netbox_unavailable' })
      }
    })

    app.get('/api/circuits', async (_req, reply) => {
      try {
        return await cache.getOrSet(
          'circuits',
          CACHE_TTL.circuits,
          async () => groupCircuitsBySitePair(await netbox.getCircuits()),
          SWR_NETBOX,
        )
      } catch (err) {
        app.log.error(err)
        return reply.code(502).send({ error: 'netbox_unavailable' })
      }
    })

    const sources = projectRouteSources(circuitRoutes, circuitSources)
    let encodedCircuitRoutes: Record<string, string> | null = null
    app.get<{ Querystring: { encoding?: string } }>('/api/circuit-routes', async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (!canViewPhysicalMapFor(req)) {
        req.log.warn(
          { audit: 'physical_map_denied', user: req.authUser?.username, ip: req.ip },
          'denied physical map circuit routes',
        )
        return reply.code(403).send({ error: 'physical_map_restricted' })
      }
      if (req.query.encoding === 'polyline5') {
        if (!encodedCircuitRoutes) {
          encodedCircuitRoutes = Object.fromEntries(
            Object.entries(circuitRoutes).map(([cid, coords]) => [cid, encodePolyline5(coords)]),
          )
        }
        return { encoding: 'polyline5' as const, routes: encodedCircuitRoutes, sources }
      }
      return { routes: circuitRoutes, sources }
    })

    // Shared helper: circuit links and site cables from cached site details (never loads SoT on demand)
    const cachedCircuitLinks = () => {
      const sites = cache.peek<Site[]>('sites') ?? []
      const owners = deviceOwners()
      const siteCables = sites.map((s) => {
        const detail = cache.peek<SiteDetail>(`site:${s.name}`)
        const held = new Set(detail ? allSiteDevices(detail).map((d) => d.name) : [])
        // a cable on a device this site holds but does not own would read another device's port
        const shadowed = (name: string | null | undefined) => !!name && held.has(name) && owners[name] !== s.name
        return {
          site: s.name,
          cables: (detail?.cables ?? []).filter((c) => !shadowed(c.a?.deviceName) && !shadowed(c.b?.deviceName)),
        }
      })
      return { links: circuitLinks(siteCables.flatMap((s) => s.cables)), siteCables }
    }

    const runOptional = async <T>(
      supported: unknown,
      fetcher: () => Promise<T>,
      label: string,
    ): Promise<PromiseSettledResult<T> | null> => {
      if (!supported) return null
      try {
        return { status: 'fulfilled', value: await fetcher() }
      } catch (err) {
        app.log.warn(`netstatex ${label} unavailable: ${err instanceof Error ? err.message : String(err)}`)
        return { status: 'rejected', reason: err }
      }
    }

    const fetchRawBgp = () =>
      cache.getOrSet('telemetry:bgp-raw', 5_000, () => netstatex!.bgp(), { staleOnErrorMs: 15_000 })
    const fetchBgpSummary = () =>
      cache.getOrSet('telemetry:bgp-summary', 5_000, () => netstatex!.bgpSummary!(), { staleOnErrorMs: 15_000 })
    const fetchProjectedBgp = (): Promise<Record<string, DeviceBgpSummary>> =>
      cache.getOrSet(
        'telemetry:bgp-projected',
        5_000,
        async () => projectDeviceBgp((await fetchRawBgp())?.neighbors),
        { staleOnErrorMs: 15_000 },
      )
    const fetchRawEvpn = (): Promise<Record<string, DeviceEvpnSummary>> =>
      cache.getOrSet('telemetry:evpn-raw', 30_000, () => netstatex!.evpn!(), { staleOnErrorMs: 90_000 })
    const fetchRawVxlan = (): Promise<Record<string, DeviceVxlanSummary>> =>
      cache.getOrSet('telemetry:vxlan-raw', 30_000, () => netstatex!.vxlan!(), { staleOnErrorMs: 90_000 })
    const fetchVxlanSummary = (): Promise<Record<string, DeviceVxlanSummary>> =>
      cache.getOrSet('telemetry:vxlan-summary', 30_000, () => netstatex!.vxlan!({ summary: true }), {
        staleOnErrorMs: 90_000,
      })

    let getBgpTelemetry: (() => Promise<BgpMapResponse>) | null = null

    if (netstatex) {
      // Shared helpers for telemetry routes — extracted so site and circuit routes
      // reuse the same device-list and per-device caches.
      const knownDevices = (): Promise<Set<string>> =>
        cache.getOrSet('telemetry:devices', 30_000, () => netstatex.deviceNames(), SWR).then((arr) => new Set(arr))

      const fetchRawOptics = async (names: string[]): Promise<Record<string, Record<string, LinkOpticSummary>>> => {
        if (!netstatex.optics || names.length === 0) return {}
        const results = await Promise.allSettled(
          names.map((n) => cache.getOrSet(`telemetry:optics:${n}`, 30_000, () => netstatex.optics!(n), { staleOnErrorMs: 60_000 })),
        )
        const out: Record<string, Record<string, LinkOpticSummary>> = {}
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') out[names[i]!] = r.value
        })
        return out
      }

      const fetchSnapshotsWithStatus = async (
        names: string[],
        ttlMs: number,
        what?: string,
      ): Promise<{
        snapshots: Record<string, Record<string, BgpIfaceSnapshot>>
        failed: boolean
        failedDevices: ReadonlySet<string>
      }> => {
        if (names.length === 0) {
          return { snapshots: {}, failed: false, failedDevices: new Set() }
        }
        const results = await Promise.allSettled(
          names.map((n) =>
            cache.getOrSet(`telemetry:bgp-if:${n}`, ttlMs, () => netstatex.interfaceSnapshots(n), {
              staleOnErrorMs: ttlMs >= 5_000 ? 15_000 : 6_000,
            }),
          ),
        )
        const snapshots: Record<string, Record<string, BgpIfaceSnapshot>> = {}
        const failedDevices = new Set<string>()
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') snapshots[names[i]!] = r.value
          else failedDevices.add(names[i]!)
        })
        const failed = failedDevices.size > 0
        if (failed && what) {
          app.log.warn(
            `telemetry: ${failedDevices.size}/${results.length} device fetches failed for ${what}`,
          )
        }
        return { snapshots, failed, failedDevices }
      }

      const fetchDevices = async (
        names: string[],
        what: string,
      ): Promise<{ devices: SiteTelemetry['devices']; failed: boolean }> => {
        const results = await Promise.allSettled(
          names.map((n) => cache.getOrSet(`telemetry:dev:${n}`, 2_500, () => netstatex.interfaces(n), { staleOnErrorMs: 6_000 })),
        )
        const devices = Object.fromEntries(
          results.flatMap((r, i) => (r.status === 'fulfilled' ? [[names[i]!, r.value] as const] : [])),
        )
        const failed = results.some((r) => r.status === 'rejected')
        if (failed) app.log.warn(`telemetry: ${results.filter((r) => r.status === 'rejected').length}/${results.length} device fetches failed for ${what}`)
        return { devices, failed }
      }

      app.get<{ Params: { site: string }; Querystring: { compact?: string } }>(
        '/api/telemetry/sites/:site',
        // 2 s polling per viewer would drain the shared 300/min bucket (every viewer is 127.0.0.1
        // behind nginx). Upstream cost is bounded by the caches below and NetBox is never touched.
        { config: { rateLimit: false } },
        async (req, reply) => {
          // read-only view of what GET /api/sites/:name cached (like /api/devices) — never loads on demand
          const detail = cache.peek<SiteDetail>(`site:${req.params.site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })
          try {
            // built once per site and shared by every viewer for 1.5 s (key bounded: site validated above)
            const full = await cache.getOrSet(`telemetry:site:${req.params.site}`, 1_500, async () => {
              let known: Set<string>
              try {
                known = await knownDevices()
              } catch (err) {
                app.log.warn(`netstatex unavailable: ${(err as Error).message}`)
                throw new TelemetryUnavailableError()
              }
              await ensureCollectorHosts()
              const owned = ownedNames(req.params.site, detail)
              const names = allSiteDevices(detail).map((d) => d.name).filter((n) => known.has(n) && owned.has(n))
              const { devices, failed } = await fetchDevices(names, `site ${req.params.site}`)
              // an empty answer tells the client to stop polling — never send it because of an outage
              if (!Object.keys(devices).length && failed) throw new TelemetryUnavailableError()
              return { devices } satisfies SiteTelemetry
            })
            if (req.query.compact === '1' || req.query.compact === 'true') {
              const topo = cache.peek<CollectorTopology>(`telemetry:topology:site:${req.params.site}`)
              return compactSiteTelemetry(full, collectSiteReferencedIfaces(detail, topo))
            }
            return full
          } catch (err) {
            if (err instanceof TelemetryUnavailableError) return reply.code(503).send({ error: 'telemetry_unavailable' })
            throw err
          }
        },
      )

      const fetchBfd = async (): Promise<{
        byDevice: Record<string, Record<string, import('@net3d/shared').BfdPortSummary>>
        failed: boolean
      }> => {
        if (!netstatex.bfd) return { byDevice: {}, failed: false }
        try {
          const byDevice = await cache.getOrSet('telemetry:bfd', 5_000, () => netstatex.bfd!(), { staleOnErrorMs: 15_000 })
          return { byDevice, failed: false }
        } catch (err) {
          app.log.warn(`netstatex bfd unavailable: ${(err as Error).message}`)
          return { byDevice: {}, failed: true }
        }
      }

      app.get<{ Querystring: { since?: string; device?: string; limit?: string } }>(
        '/api/telemetry/events',
        { config: { rateLimit: false } },
        async (req, reply) => {
          if (!netstatex.events) {
            return { events: [], oldest: 0, newest: 0, gap: false }
          }
          const since = req.query.since ? Number(req.query.since) : undefined
          const limit = req.query.limit ? Number(req.query.limit) : 50
          const device = req.query.device?.trim() || undefined
          if (
            (since !== undefined && (!Number.isFinite(since) || since < 0)) ||
            !Number.isFinite(limit) ||
            limit <= 0 ||
            (device !== undefined && device.length > 128)
          ) {
            return reply.code(400).send({ error: 'invalid_query' })
          }
          const clampedLimit = Math.min(200, Math.max(1, Math.floor(limit)))
          try {
            // Only cache the shared unfiltered tail query so TtlCache cardinality stays strictly bounded.
            if (since === undefined && !device) {
              return await cache.getOrSet(`telemetry:events:tail:${clampedLimit}`, 2_000, () =>
                netstatex.events!({ limit: clampedLimit }),
              )
            }
            return await netstatex.events!({ since, device, limit: clampedLimit })
          } catch (err) {
            app.log.warn(`netstatex events unavailable: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
        },
      )

      const emptyCircuitTelemetry = () => ({
        payload: { circuits: {}, unavailable: undefined as string[] | undefined },
        healthByCid: new Map<string, CircuitHealthSummary>(),
        snapshotsByDevice: {} as Record<string, Record<string, BgpIfaceSnapshot>>,
        circuitDevicesByCid: new Map<string, string[]>(),
        failedDevices: new Set<string>() as ReadonlySet<string>,
        linksCount: 0,
      })

      const computeCircuitTelemetry = async () => {
        // Collect circuit cables from all cached site details — never loads NetBox on demand.
        // Cold cache → empty result without poisoning the cache.
        await ensureCollectorHosts()
        const { links } = cachedCircuitLinks()
        if (!links.length) return emptyCircuitTelemetry()
        return cache.getOrSet(
          'telemetry:circuits',
          1_000,
          async () => {
            const { links: currentLinks, siteCables } = cachedCircuitLinks()
            if (!currentLinks.length) return emptyCircuitTelemetry()

            // Only fetch devices that appear in circuit links AND are monitored
            const known = await knownDevices()
            const names = [
              ...new Set(
                currentLinks.flatMap((l) =>
                  [l.a?.deviceName, l.b?.deviceName].filter((n): n is string => !!n && known.has(n)),
                ),
              ),
            ]

            const [devRes, snapRes, opticsByDevice, bfd] = await Promise.all([
              fetchDevices(names, 'circuits'),
              fetchSnapshotsWithStatus(names, 5_000),
              fetchRawOptics(names),
              fetchBfd(),
            ])
            const { devices } = devRes
            const { snapshots: snapshotsByDevice, failedDevices } = snapRes
            const failed = devRes.failed || snapRes.failed
            const bfdByDevice = bfd.byDevice
            const unavailable: string[] = []
            if (bfd.failed) unavailable.push('bfd')
            // every router failed: the endpoint itself, not one slow router
            if (netstatex.optics && names.length > 0 && Object.keys(opticsByDevice).length === 0) unavailable.push('optics')
            if (!Object.keys(devices).length && failed) {
              throw new Error('telemetry_unavailable')
            }

            // The circuit list names both sites, so a circuit seen from one site still gets both directions.
            const pairOf = new Map<string, readonly [string, string]>()
            for (const g of cache.peek<CircuitGroup[]>('circuits') ?? []) {
              for (const c of g.circuits ?? []) pairOf.set(c.cid, [c.siteA, c.siteZ])
            }
            const ends = circuitEnds(siteCables)
            const circuitDevicesByCid = new Map<string, string[]>()
            for (const e of ends) {
              const list = circuitDevicesByCid.get(e.cid)
              if (list) {
                if (!list.includes(e.deviceName)) list.push(e.deviceName)
              } else {
                circuitDevicesByCid.set(e.cid, [e.deviceName])
              }
            }
            const dirs = circuitDirections({ devices }, ends, pairOf)
            const healthByCid = buildCircuitHealthMap(
              snapshotsByDevice,
              opticsByDevice,
              ends,
              bfdByDevice,
            )
            const liveByCid = mapTelemetryToCables({ devices }, currentLinks)
            const allCids = new Set([...liveByCid.keys(), ...healthByCid.keys()])
            const payload = {
              circuits: Object.fromEntries(
                [...allCids].map((cid) => {
                  const health = healthByCid.get(cid)
                  const live = liveByCid.get(cid) ?? {
                    pct: null,
                    bps: null,
                    stale: health ? health.ends.length > 0 && health.ends.every((e) => e.stale) : false,
                  }
                  return [cid, { ...live, dirs: dirs.get(cid) ?? {}, ...(health ? { health } : {}) }]
                }),
              ),
              unavailable: unavailable.length > 0 ? unavailable : undefined, // undefined is left out of the JSON
            }
            return {
              payload,
              healthByCid,
              snapshotsByDevice,
              circuitDevicesByCid,
              failedDevices,
              linksCount: currentLinks.length,
            }
          },
          { staleOnErrorMs: 15_000 },
        )
      }

      app.get(
        '/api/telemetry/circuits',
        { config: { rateLimit: false } },
        async (_req, reply) => {
          try {
            return (await computeCircuitTelemetry()).payload
          } catch (err) {
            app.log.warn(`netstatex unavailable: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
        },
      )

      const hasAnyCachedSiteDevice = (): boolean => {
        const sites = cache.peek<Site[]>('sites') ?? []
        for (const site of sites) {
          const detail = cache.peek<SiteDetail>(`site:${site.name}`)
          if (detail && (detail.racks.some((r) => r.devices.length > 0) || (detail.unrackedDevices?.length ?? 0) > 0)) {
            return true
          }
        }
        return false
      }

      // Shared circuit -> topology cable conversion: reuse cachedCircuitLinks() which already
      // joins both device ends by cid via circuitLinks() (livestatus.ts)
      const buildCircuitCables = (): TopologyCable[] => cachedCircuitLinks().links

      // Scoped once per site (null = backbone) and shared by every viewer for 15 s; outages are never cached.
      const scopedTopology = (site: string | null) =>
        cache.getOrSet(site === null ? 'telemetry:topology:backbone' : `telemetry:topology:site:${site}`, 15_000, async () => {
          let topology: Awaited<ReturnType<typeof netstatex.topology>>
          try {
            topology = await cache.getOrSet('telemetry:topology', 30_000, () => netstatex.topology())
          } catch (err) {
            app.log.warn(`netstatex topology unavailable: ${(err as Error).message}`)
            throw new TelemetryUnavailableError()
          }
          await ensureCollectorHosts()
          const owners = deviceOwners()
          const scoped = scopeTopology(topology, buildCircuitCables(), owners, site)
          const detail = site === null ? undefined : cache.peek<SiteDetail>(`site:${site}`)
          // Names this site holds but does not own. What the collector reports under such a name is
          // another device's: the site diagram would draw its links and segment id on the local one.
          const shadowed = new Set((detail ? allSiteDevices(detail) : []).map((d) => d.name).filter((n) => owners[n] !== site))
          if (shadowed.size > 0) {
            scoped.facts = scoped.facts.filter((f) => !shadowed.has(f.device))
            for (const name of shadowed) delete scoped.nodeSids[name]
          }
          return {
            ...scoped,
            ...(topology.failedParts?.length ? { unavailable: topology.failedParts } : {}),
          }
        })

      app.get<{ Params: { site: string } }>(
        '/api/telemetry/topology/sites/:site',
        { config: { rateLimit: false } },
        async (req, reply) => {
          // read-only view of what GET /api/sites/:name cached (like /api/devices) — never loads on demand
          const detail = cache.peek<SiteDetail>(`site:${req.params.site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })
          try {
            return await scopedTopology(req.params.site)
          } catch (err) {
            if (err instanceof TelemetryUnavailableError) return reply.code(503).send({ error: 'telemetry_unavailable' })
            throw err
          }
        },
      )

      app.get(
        '/api/telemetry/topology/backbone',
        { config: { rateLimit: false } },
        async (_req, reply) => {
          const sites = cache.peek<Site[]>('sites')
          if (!sites || sites.length === 0) {
            // Cold cache: return empty arrays without loading SoT
            return { facts: [], nodeSids: {}, circuits: [] } satisfies CollectorTopology
          }
          try {
            return await scopedTopology(null)
          } catch (err) {
            if (err instanceof TelemetryUnavailableError) return reply.code(503).send({ error: 'telemetry_unavailable' })
            throw err
          }
        },
      )

      // Routers whose ports could not be read for the cached 'telemetry:bgp' answer (server-side only)
      let failedBgpDevices: ReadonlySet<string> = new Set()
      const computeBgpTelemetry = async (): Promise<BgpMapResponse> => {
        const sites = cache.peek<Site[]>('sites')
        if (!sites || sites.length === 0) {
          return { stubs: [], scrubActiveCount: 0, updatedAt: new Date().toISOString() }
        }
        return cache.getOrSet(
          'telemetry:bgp',
          5_000,
          async () => {
            // Select BEFORE computing device fan-out so fabric EVPN switches are never queried.
            const { neighbors: inetNeighbors, peerGroups: inetPeerGroups } = selectInternetBgp(await fetchRawBgp(), bgpPolicy)
            const rawDevices = new Set([
              ...inetNeighbors.map((n) => n.device),
              ...inetPeerGroups.map((g) => g.device),
            ])
            await ensureCollectorHosts()
            const deviceSite = bgpDeviceSites(rawDevices, sites)
            const bgpRouters = [...rawDevices].filter((d) => !!deviceSite[d])
            const [snapRes, opticsByDevice] = await Promise.all([
              fetchSnapshotsWithStatus(bgpRouters, 2_000),
              fetchRawOptics(bgpRouters),
            ])
            failedBgpDevices = snapRes.failedDevices
            return buildBgpMap({
              neighbors: inetNeighbors,
              peerGroups: inetPeerGroups,
              deviceSite,
              interfacesByDevice: snapRes.snapshots,
              opticsByDevice,
              scrubActiveBps: bgpScrubActiveBps,
              policy: bgpPolicy,
            })
          },
          { staleOnErrorMs: 15_000 },
        )
      }
      getBgpTelemetry = computeBgpTelemetry

      app.get(
        '/api/telemetry/bgp',
        { config: { rateLimit: false } },
        async (_req, reply) => {
          try {
            return await computeBgpTelemetry()
          } catch (err) {
            app.log.warn(`netstatex bgp unavailable: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
        },
      )

      // On-demand per-peer inbound prefix enrichment for multi-peer IXP stubs
      // where Junos VRF gNMI zeroes per-neighbor received counters. Joins NAPALM
      // `get_bgp_neighbors` by neighbor IP strictly server-side so neighbor IPs
      // never leave the server.
      app.get<{ Params: { stubId: string } }>(
        '/api/telemetry/bgp/stubs/:stubId/sessions',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const { stubId } = req.params
          const sites = cache.peek<Site[]>('sites')
          if (!sites || sites.length === 0) {
            return reply.code(404).send({ error: 'unknown_stub' })
          }

          let rawBgp: Awaited<ReturnType<typeof fetchRawBgp>>
          try {
            rawBgp = await fetchRawBgp()
          } catch (err) {
            app.log.warn(`netstatex bgp unavailable: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }

          const { neighbors: inetNeighbors, peerGroups: inetPeerGroups } = selectInternetBgp(rawBgp, bgpPolicy)
          const rawDevices = new Set([
            ...inetNeighbors.map((n) => n.device),
            ...inetPeerGroups.map((g) => g.device),
          ])
          await ensureCollectorHosts()
          const deviceSite = bgpDeviceSites(rawDevices, sites)
          const baseMap = buildBgpMap({
            neighbors: inetNeighbors,
            peerGroups: inetPeerGroups,
            deviceSite,
            interfacesByDevice: {},
            scrubActiveBps: bgpScrubActiveBps,
            policy: bgpPolicy,
          })
          const stub = baseMap.stubs.find((s) => s.id === stubId)
          if (!stub) {
            return reply.code(404).send({ error: 'unknown_stub' })
          }

          const needsNapalm = stub.sessions.some((s) => s.established && s.received === null)
          const source = sites.find((s) => s.name === stub.site)?.source
          if (!needsNapalm || (source && !(await sourceAllowsNapalm(source)))) {
            return {
              stubId,
              sessions: stub.sessions,
              source: 'gnmi',
              updatedAt: baseMap.updatedAt,
            } satisfies BgpStubSessionsResponse
          }

          // Resolve SoT numeric device IDs for the stub's routers (typically 1 router)
          let siteDetail = cache.peek<SiteDetail>(`site:${stub.site}`)
          if (!siteDetail) {
            try {
              siteDetail = await cache.getOrSet(
                `site:${stub.site}`,
                CACHE_TTL.siteDetail,
                () => loadSiteDetail(netbox, stub.site, cache.peek<SiteDetail>(`site:${stub.site}`)),
                SWR,
              )
            } catch (err) {
              app.log.warn(`bgp napalm site detail unavailable (${stub.site}): ${(err as Error).message}`)
            }
          }
          const idByName = new Map<string, string>()
          if (siteDetail) {
            // The first lookup can precede this site's load. Recheck ownership before a live query.
            const owned = ownedNames(stub.site, siteDetail)
            for (const dev of allSiteDevices(siteDetail)) if (owned.has(dev.name)) idByName.set(dev.name, dev.id)
          }

          const targets = stub.routers
            .map((router) => ({ router, id: idByName.get(router) }))
            .filter((t): t is { router: string; id: string } => !!t.id && isLiveQueryId(t.id))

          if (targets.length === 0) {
            return reply.code(503).send({ error: 'unreachable', detail: 'device not resolvable in SoT' })
          }

          const settled = await Promise.allSettled(
            targets.map((t) => fetchNapalm(t.id, 'get_bgp_neighbors', 60_000)),
          )
          const napalmByRouter: Record<string, unknown> = {}
          let firstErr: unknown = null
          settled.forEach((res, i) => {
            if (res.status === 'fulfilled') {
              napalmByRouter[targets[i]!.router] = res.value
            } else if (!firstErr) {
              firstErr = res.reason
            }
          })

          if (Object.keys(napalmByRouter).length === 0) {
            if (firstErr instanceof NapalmBusyError) {
              app.log.warn({ stubId }, 'bgp napalm busy')
              return reply.code(429).send({ error: 'napalm_busy' })
            }
            if (firstErr instanceof NapalmUnreachableError) {
              if (!(firstErr instanceof NapalmRecentlyDownError)) app.log.warn(firstErr)
              return reply.code(503).send({ error: 'unreachable', detail: 'device unreachable' })
            }
            app.log.error(firstErr)
            return reply.code(502).send({ error: 'netbox_unavailable' })
          }

          const enrichedNeighbors = mergeNapalmBgpPrefixes(inetNeighbors, napalmByRouter)
          const enrichedMap = buildBgpMap({
            neighbors: enrichedNeighbors,
            peerGroups: inetPeerGroups,
            deviceSite,
            interfacesByDevice: {},
            scrubActiveBps: bgpScrubActiveBps,
            policy: bgpPolicy,
          })
          const enrichedStub = enrichedMap.stubs.find((s) => s.id === stubId)
          return {
            stubId,
            sessions: enrichedStub ? enrichedStub.sessions : stub.sessions,
            source: 'napalm',
            updatedAt: enrichedMap.updatedAt,
          } satisfies BgpStubSessionsResponse
        },
      )

      app.get<{ Params: { site: string; device: string } }>(
        '/api/telemetry/sites/:site/devices/:device/descriptions',
        async (req, reply) => {
          const { site, device } = req.params
          // 1. read-only view of cached site detail — never loads the source of truth
          const detail = cache.peek<SiteDetail>(`site:${site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })

          // 2. device must belong to this site (racked or unracked)
          const siteDeviceList = allSiteDevices(detail)
          if (!siteDeviceList.some((d) => d.name === device)) {
            return reply.code(404).send({ error: 'unknown_device' })
          }

          // 3. device must be monitored by the collector
          let known: Set<string>
          try {
            known = await knownDevices()
          } catch (err) {
            app.log.warn(`netstatex unavailable: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
          await ensureCollectorHosts()
          // a name this site does not own is answered like a device the collector does not know
          if (!known.has(device) || !ownedNames(site, detail).has(device)) {
            return { described: false, interfaces: {} } satisfies DevicePortDescriptions
          }

          // 4. fetch descriptions from the collector, cached 60 s
          let raw: Record<string, string>
          let supported = false
          try {
            if (netstatex.descriptionsSnapshot) {
              const snap = await cache.getOrSet(`telemetry:desc-snap:${device}`, 60_000, () =>
                netstatex.descriptionsSnapshot!(device),
              )
              raw = snap.interfaces
              supported = snap.supported
            } else {
              raw = await cache.getOrSet(`telemetry:desc:${device}`, 60_000, () => netstatex.descriptions(device))
            }
          } catch (err) {
            app.log.warn(`netstatex descriptions unavailable: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }

          // 5. filter: keep only descriptions that name a device at this site
          const siteDevices = new Map([
            ...detail.racks.flatMap((r) => r.devices.map((d) => [shortName(d.name), { name: d.name, rackName: r.name }] as const)),
            ...(detail.unrackedDevices ?? []).map((d) => [shortName(d.name), { name: d.name, rackName: '' }] as const),
          ])
          const interfaces: Record<string, { description: string }> = {}
          for (const [iface, description] of Object.entries(raw)) {
            if (describedPeer(description, siteDevices)) {
              interfaces[iface] = { description }
            }
          }
          return { described: supported || Object.keys(raw).length > 0, interfaces } satisfies DevicePortDescriptions
        },
      )

      app.get<{ Params: { site: string; device: string } }>(
        '/api/telemetry/sites/:site/devices/:device/optics',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const { site, device } = req.params
          const detail = cache.peek<SiteDetail>(`site:${site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })

          if (!allSiteDevices(detail).some((d) => d.name === device)) {
            return reply.code(404).send({ error: 'unknown_device' })
          }

          let known: Set<string>
          try {
            known = await knownDevices()
          } catch (err) {
            app.log.warn(`netstatex unavailable: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
          await ensureCollectorHosts()
          if (!known.has(device) || !ownedNames(site, detail).has(device)) {
            return { optics: {} } satisfies DeviceOpticsResponse
          }

          let gnmiOptics: Record<string, LinkOpticSummary> = {}
          if (netstatex.optics) {
            try {
              gnmiOptics = await cache.getOrSet(`telemetry:optics:${device}`, 30_000, () => netstatex.optics!(device), { staleOnErrorMs: 60_000 })
            } catch (err) {
              app.log.warn(`netstatex optics unavailable for ${device}: ${(err as Error).message}`)
              return reply.code(503).send({ error: 'telemetry_unavailable' })
            }
          }

          return { optics: gnmiOptics } satisfies DeviceOpticsResponse
        },
      )

      const fetchRawDevices = (): Promise<CollectorDeviceRecord[]> =>
        cache.getOrSet('telemetry:devices-raw', 15_000, () => netstatex.devices!(), { staleOnErrorMs: 45_000 })
      const fetchRawHardware = (): Promise<Record<string, DeviceHardwareSummary>> =>
        cache.getOrSet('telemetry:hardware-raw', 15_000, () => netstatex.hardware!(), { staleOnErrorMs: 45_000 })
      const fetchRawAlarms = (): Promise<Record<string, DeviceAlarmSummary[]>> =>
        cache.getOrSet('telemetry:alarms-raw', 15_000, () => netstatex.alarms!(), { staleOnErrorMs: 45_000 })
      const fetchRawResources = (): Promise<Record<string, DeviceResourcesSummary>> =>
        cache.getOrSet('telemetry:resources-raw', 30_000, () => netstatex.resources!(), { staleOnErrorMs: 45_000 })
      const fetchRawNtp = (): Promise<Record<string, DeviceNtpSummary>> =>
        cache.getOrSet('telemetry:ntp-raw', 30_000, () => netstatex.ntp!(), { staleOnErrorMs: 45_000 })
      const fetchRawQoS = (): Promise<Record<string, DeviceQoSSummary>> =>
        cache.getOrSet('telemetry:qos-raw', 30_000, () => netstatex.qos!(), { staleOnErrorMs: 45_000 })
      const fetchRawPipeline = (): Promise<Record<string, DevicePipelineSummary>> =>
        cache.getOrSet('telemetry:pipeline-raw', 30_000, () => netstatex.pipeline!(), { staleOnErrorMs: 45_000 })
      const fetchRawForwarding = (): Promise<Record<string, DeviceForwardingSummary>> =>
        cache.getOrSet('telemetry:forwarding-raw', 30_000, () => netstatex.forwarding!(), { staleOnErrorMs: 45_000 })

      // The optional parts of a device answer. One that fails is named in `unavailable`, never shown as empty.
      const DEVICE_PARTS = {
        hardware: () => runOptional(netstatex.hardware, fetchRawHardware, 'hardware'),
        alarms: () => runOptional(netstatex.alarms, fetchRawAlarms, 'alarms'),
        resources: () => runOptional(netstatex.resources, fetchRawResources, 'resources'),
        ntp: () => runOptional(netstatex.ntp, fetchRawNtp, 'ntp'),
        qos: () => runOptional(netstatex.qos, fetchRawQoS, 'qos'),
        pipeline: () => runOptional(netstatex.pipeline, fetchRawPipeline, 'pipeline'),
        forwarding: () => runOptional(netstatex.forwarding, fetchRawForwarding, 'forwarding'),
        bgp: () => runOptional(netstatex.bgp, fetchProjectedBgp, 'bgp'),
        evpn: () => runOptional(netstatex.evpn, fetchRawEvpn, 'evpn'),
        vxlan: () => runOptional(netstatex.vxlan, fetchRawVxlan, 'vxlan'),
      }
      const rejectedNames = (results: Record<string, PromiseSettledResult<unknown> | null>): string[] =>
        Object.entries(results).flatMap(([name, res]) => (res?.status === 'rejected' ? [name] : []))
      const readDeviceParts = async () => {
        const [hardware, alarms, resources, ntp, qos, pipeline, forwarding, bgp, evpn, vxlan] = await Promise.all([
          DEVICE_PARTS.hardware(),
          DEVICE_PARTS.alarms(),
          DEVICE_PARTS.resources(),
          DEVICE_PARTS.ntp(),
          DEVICE_PARTS.qos(),
          DEVICE_PARTS.pipeline(),
          DEVICE_PARTS.forwarding(),
          DEVICE_PARTS.bgp(),
          DEVICE_PARTS.evpn(),
          DEVICE_PARTS.vxlan(),
        ])
        return {
          results: { hardware, alarms, resources, ntp, qos, pipeline, forwarding, bgp, evpn, vxlan },
          hardwareByDevice: hardware?.status === 'fulfilled' ? hardware.value : undefined,
          byDevice: {
            alarmsByDevice: alarms?.status === 'fulfilled' ? alarms.value : undefined,
            resourcesByDevice: resources?.status === 'fulfilled' ? resources.value : undefined,
            ntpByDevice: ntp?.status === 'fulfilled' ? ntp.value : undefined,
            qosByDevice: qos?.status === 'fulfilled' ? qos.value : undefined,
            pipelineByDevice: pipeline?.status === 'fulfilled' ? pipeline.value : undefined,
            forwardingByDevice: forwarding?.status === 'fulfilled' ? forwarding.value : undefined,
            bgpByDevice: bgp?.status === 'fulfilled' ? bgp.value : undefined,
            evpnByDevice: evpn?.status === 'fulfilled' ? evpn.value : undefined,
            vxlanByDevice: vxlan?.status === 'fulfilled' ? vxlan.value : undefined,
          },
        }
      }

      const loadSiteDevicesTelemetry = async (site: string, detail: SiteDetail): Promise<SiteDevicesTelemetry> => {
        const key = `telemetry:site-devices:${site}`
        // Within the 5 s an incomplete answer is shared like a complete one; only its missing parts are
        // asked again, and the answer is rebuilt once one of them is back.
        const cached = cache.get<SiteDevicesTelemetry>(key)
        if (cached?.unavailable) {
          const retried = await Promise.all(
            cached.unavailable.map((part) => DEVICE_PARTS[part as keyof typeof DEVICE_PARTS]()),
          )
          if (retried.some((res) => res?.status === 'fulfilled') && cache.peek(key) === cached) cache.delete(key)
        }
        return cache.getOrSet(key, 5_000, async (): Promise<SiteDevicesTelemetry> => {
          const [rawDevices, parts] = await Promise.all([fetchRawDevices(), readDeviceParts()])
          const unavailable = rejectedNames(parts.results)
          return {
            ...buildSiteDevicesTelemetry(
              detail,
              rawDevices,
              Date.now(),
              parts.hardwareByDevice ?? {},
              parts.byDevice,
              ownedNames(site, detail), // the device list above is cached by now, so the owner rule sees it
            ),
            ...(unavailable.length > 0 ? { unavailable } : {}),
          }
        })
      }

      app.get<{ Params: { site: string }; Querystring: { view?: string } }>(
        '/api/telemetry/sites/:site/devices',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const detail = cache.peek<SiteDetail>(`site:${req.params.site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })

          if (!netstatex.devices) {
            return { devices: {} }
          }

          try {
            if (req.query.view === 'summary') {
              const summaryKey = `telemetry:site-devices-summary:${req.params.site}`
              const summary = await cache.getOrSet(summaryKey, 5_000, async () =>
                summarizeSiteDeviceHealth(await loadSiteDevicesTelemetry(req.params.site, detail)),
              )
              return summary
            }
            return await loadSiteDevicesTelemetry(req.params.site, detail)
          } catch (err) {
            app.log.warn(`netstatex devices unavailable: ${err instanceof Error ? err.message : String(err)}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
        },
      )

      app.get<{ Params: { site: string; device: string } }>(
        '/api/telemetry/sites/:site/devices/:device',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const detail = cache.peek<SiteDetail>(`site:${req.params.site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })
          if (!netstatex.devices) return reply.code(404).send({ error: 'unknown_device' })

          try {
            const full = await loadSiteDevicesTelemetry(req.params.site, detail)
            const device = full.devices[req.params.device]
            if (!device) return reply.code(404).send({ error: 'unknown_device' })
            return { device }
          } catch (err) {
            app.log.warn(`netstatex device detail unavailable: ${err instanceof Error ? err.message : String(err)}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
        },
      )

      app.get<{ Params: { site: string } }>(
        '/api/telemetry/sites/:site/fabric-index',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const detail = cache.peek<SiteDetail>(`site:${req.params.site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })

          try {
            return await cache.getOrSet(`telemetry:site-fabric-index:${req.params.site}`, 30_000, async () => {
              const [bgpRes, evpnRes, vxlanRes, topoRes] = await Promise.all([
                runOptional(netstatex.bgp, fetchProjectedBgp, 'bgp'),
                runOptional(netstatex.evpn, fetchRawEvpn, 'evpn'),
                runOptional(netstatex.vxlan, fetchRawVxlan, 'vxlan'),
                runOptional(
                  netstatex.topology,
                  () => cache.getOrSet('telemetry:topology', 30_000, () => netstatex.topology()),
                  'topology',
                ),
              ])
              const invoked = [bgpRes, evpnRes, vxlanRes, topoRes].filter((r) => r !== null)
              if (invoked.length > 0 && invoked.every((r) => r.status === 'rejected')) {
                throw new TelemetryUnavailableError()
              }
              await ensureCollectorHosts()
              return buildSiteFabricIndex({
                site: req.params.site,
                siteDeviceNames: ownedNames(req.params.site, detail),
                bgpByDevice: bgpRes?.status === 'fulfilled' ? bgpRes.value : {},
                evpnByDevice: evpnRes?.status === 'fulfilled' ? evpnRes.value : {},
                vxlanByDevice: vxlanRes?.status === 'fulfilled' ? vxlanRes.value : {},
                ospfFacts: topoRes?.status === 'fulfilled' ? topoRes.value.facts : [],
              })
            })
          } catch (err) {
            if (err instanceof TelemetryUnavailableError) {
              return reply.code(503).send({ error: 'telemetry_unavailable' })
            }
            throw err
          }
        },
      )

      app.get(
        '/api/telemetry/alarms',
        { config: { rateLimit: false } },
        async (_req, reply) => {
          const cached = cache.get<FleetDeviceAlarmsResponse>('telemetry:fleet-alarms')
          if (cached) return cached
          if (!hasAnyCachedSiteDevice()) {
            return { alarms: [], updatedAt: new Date().toISOString() } satisfies FleetDeviceAlarmsResponse
          }
          try {
            return await cache.getOrSet('telemetry:fleet-alarms', 15_000, async () => {
              const [devices, parts] = await Promise.all([
                runOptional(netstatex.devices, fetchRawDevices, 'devices'),
                readDeviceParts(),
              ])
              const deviceSite = deviceOwners() // after the device list: the owner rule reads it from the cache
              const results = { devices, ...parts.results }
              const invoked = Object.values(results).filter((res) => res !== null)
              const unavailable = rejectedNames(results)
              if (invoked.length > 0 && unavailable.length === invoked.length) {
                throw new TelemetryUnavailableError()
              }
              return {
                ...buildFleetDeviceAlarms({
                  deviceSite,
                  collectorDevices: devices?.status === 'fulfilled' ? devices.value : undefined,
                  hardwareByDevice: parts.hardwareByDevice,
                  ...parts.byDevice,
                }),
                ...(unavailable.length > 0 ? { unavailable } : {}),
              }
            })
          } catch (err) {
            if (err instanceof TelemetryUnavailableError) {
              return reply.code(503).send({ error: 'telemetry_unavailable' })
            }
            throw err
          }
        },
      )

      const activeReliabilityStore =
        reliabilityStore ?? createReliabilityStore({ onWarn: (msg) => app.log.warn(msg) })
      const wanOutageTracker = createWanOutageTracker({
        store: wanOutageStore,
        onWarn: (msg) => app.log.warn(msg),
      })

      const RELIABILITY_SUMMARY_KEYS = [
        'telemetry:reliability:24h',
        'telemetry:reliability:7d',
        'telemetry:reliability:30d',
      ] as const
      const RELIABILITY_DETAIL_CACHE_MAX = 256
      const RELIABILITY_DETAIL_CACHE_TTL_MS = 15_000
      const reliabilityDetailCache = new Map<
        string,
        { expiresAt: number; value: LinkReliabilityDetailResponse }
      >()

      const invalidateReliabilityCache = (): void => {
        for (const k of RELIABILITY_SUMMARY_KEYS) cache.delete(k)
        reliabilityDetailCache.clear()
      }

      // One snapshot for the sampler, devices strictly before topology: a "synced" flag newer than the
      // adjacencies it vouches for would read a restarting collector as links going down.
      const fetchBackboneSample = () =>
        cache.getOrSet('telemetry:backbone-sample', 10_000, async () => {
          const devices = await runOptional(netstatex.devices, () => netstatex.devices!(), 'devices')
          const topology = await netstatex.topology()
          cache.set('telemetry:topology', topology, 30_000) // spares the map its own fetch
          return { deviceRecords: devices?.status === 'fulfilled' ? devices.value : undefined, topology }
        })

      let pollersClosed = false
      let reliabilitySampling = false
      const sampleReliability = async (): Promise<void> => {
        if (pollersClosed || reliabilitySampling) return
        if (!hasAnyCachedSiteDevice()) return
        reliabilitySampling = true
        try {
          await ensureCollectorHosts()
          const deviceSite = deviceOwners()
          if (Object.keys(deviceSite).length === 0) return

          const circuitGroups = cache.peek<CircuitGroup[]>('circuits') ?? []
          const [sampleRes, circRes] = await Promise.all([
            fetchBackboneSample().then(
              (value) => ({ status: 'fulfilled' as const, value }),
              (reason) => ({ status: 'rejected' as const, reason }),
            ),
            computeCircuitTelemetry().then(
              (value) => ({ status: 'fulfilled' as const, value }),
              (reason) => ({ status: 'rejected' as const, reason }),
            ),
          ])
          if (pollersClosed) return

          if (sampleRes.status === 'rejected') {
            app.log.warn(`netstatex topology unavailable: ${(sampleRes.reason as Error).message}`)
            activeReliabilityStore.recordCollectorOutage(Date.now())
            invalidateReliabilityCache()
            return
          }

          const { topology, deviceRecords } = sampleRes.value
          // An older IS-IS answer next to a fresh "synced" flag is the mismatch fetchBackboneSample avoids
          if (topology.failedParts?.includes('isis') || topology.reusedParts?.includes('isis')) {
            activeReliabilityStore.recordCollectorOutage(Date.now())
            invalidateReliabilityCache()
            return
          }
          const interfacesByDevice = circRes.status === 'fulfilled' ? circRes.value.snapshotsByDevice : {}
          const inventoryLoaded = (cache.peek<Site[]>('sites') ?? []).every((s) => cache.peek(`site:${s.name}`))

          const evaluated = evaluateBackboneIsisLinks(
            {
              facts: topology.facts, // unscoped: scoping drops adjacencies without a neighbour name
              circuits: buildCircuitCables(),
              circuitGroups,
              deviceSite,
              interfacesByDevice,
              deviceRecords,
              inventoryLoaded,
            },
            activeReliabilityStore.knownLinks(),
          )
          if (pollersClosed) return
          activeReliabilityStore.recordSample(evaluated, Date.now())
          invalidateReliabilityCache()
        } catch (err) {
          if (pollersClosed) return
          app.log.warn(`reliability sampler failed: ${err instanceof Error ? err.message : String(err)}`)
          activeReliabilityStore.recordCollectorOutage(Date.now())
          invalidateReliabilityCache()
        } finally {
          reliabilitySampling = false
        }
      }

      const reconcileWanOutages = async (): Promise<WanOutagesResponse> => {
        await ensureCollectorHosts() // the circuit check below already depends on who owns a name
        const sites = cache.peek<Site[]>('sites')
        const hasSites = Boolean(sites && sites.length > 0)
        const hasSiteDevices = hasSites && hasAnyCachedSiteDevice()
        const cachedCircuitGroups = cache.peek<CircuitGroup[]>('circuits')
        const flatCircuits = cachedCircuitGroups ? cachedCircuitGroups.flatMap((g) => g.circuits) : []
        const hasCircuitPrereq = flatCircuits.length > 0 && cachedCircuitLinks().links.length > 0
        const hasTopologyPrereq = hasSiteDevices
        const hasBgpPrereq = hasSites

        if (!hasCircuitPrereq && !hasTopologyPrereq && !hasBgpPrereq) {
          return wanOutageTracker.snapshot()
        }

        return cache.getOrSet('telemetry:wan-outages', 5_000, async () => {
          const deviceSite = deviceOwners()
          type SettledOrNull<T> = PromiseSettledResult<T> | null
          const [circuitsRes, topologyRes, bgpRes]: [
            SettledOrNull<Awaited<ReturnType<typeof computeCircuitTelemetry>>>,
            SettledOrNull<CollectorTopology>,
            SettledOrNull<BgpMapResponse>,
          ] = await Promise.all([
            hasCircuitPrereq
              ? computeCircuitTelemetry().then(
                  (value) => ({ status: 'fulfilled' as const, value }),
                  (reason) => ({ status: 'rejected' as const, reason }),
                )
              : Promise.resolve(null),
            hasTopologyPrereq
              ? scopedTopology(null).then(
                  (value) => ({ status: 'fulfilled' as const, value }),
                  (reason) => ({ status: 'rejected' as const, reason }),
                )
              : Promise.resolve(null),
            hasBgpPrereq
              ? computeBgpTelemetry().then(
                  (value) => ({ status: 'fulfilled' as const, value }),
                  (reason) => ({ status: 'rejected' as const, reason }),
                )
              : Promise.resolve(null),
          ])

          const attempted = [circuitsRes, topologyRes, bgpRes].filter((r) => r !== null)
          if (attempted.length > 0 && attempted.every((r) => r.status === 'rejected')) {
            throw new TelemetryUnavailableError()
          }

          const sample = collectWanOutageObservations({
            circuits: flatCircuits,
            circuitHealthByCid:
              circuitsRes?.status === 'fulfilled' ? circuitsRes.value.healthByCid : undefined,
            circuitDevicesByCid:
              circuitsRes?.status === 'fulfilled' ? circuitsRes.value.circuitDevicesByCid : undefined,
            failedCircuitDevices:
              circuitsRes?.status === 'fulfilled' ? circuitsRes.value.failedDevices : undefined,
            topologyFacts: topologyRes?.status === 'fulfilled' ? topologyRes.value.facts : undefined,
            deviceSite,
            bgpStubs: bgpRes?.status === 'fulfilled' ? bgpRes.value.stubs : undefined,
            failedBgpDevices,
            circuitsCovered:
              circuitsRes?.status === 'fulfilled' && circuitsRes.value.linksCount > 0,
            topologyCovered: topologyRes?.status === 'fulfilled',
            topologyPartial:
              topologyRes?.status === 'fulfilled' &&
              topologyRes.value.unavailable?.some((part) => part === 'isis' || part === 'ospf'),
            bgpCovered: bgpRes?.status === 'fulfilled',
          })
          return wanOutageTracker.reconcile(sample)
        })
      }

      app.get<{ Querystring: { window?: string } }>(
        '/api/telemetry/reliability',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const rawWindow = req.query.window ?? '30d'
          if (!isReliabilityWindow(rawWindow)) {
            return reply.code(400).send({ error: 'invalid_window' })
          }
          return cache.getOrSet<LinkReliabilityResponse>(
            `telemetry:reliability:${rawWindow}`,
            15_000,
            async () => activeReliabilityStore.querySummary(rawWindow),
          )
        },
      )

      app.get<{ Querystring: { ids?: string; window?: string } }>(
        '/api/telemetry/reliability/link',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const rawWindow = req.query.window ?? '30d'
          if (!isReliabilityWindow(rawWindow)) {
            return reply.code(400).send({ error: 'invalid_window' })
          }
          const rawIds = req.query.ids ?? ''
          const parsedIds = rawIds
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
          if (
            parsedIds.length === 0 ||
            parsedIds.length > 12 ||
            parsedIds.some((id) => id.length > 256)
          ) {
            return reply.code(400).send({ error: 'invalid_ids' })
          }
          const ids = [...new Set(parsedIds)]
          const detailKey = `${rawWindow}:${ids.join(',')}`
          const now = Date.now()
          const cached = reliabilityDetailCache.get(detailKey)
          if (cached && cached.expiresAt > now) {
            return cached.value
          }
          const value = activeReliabilityStore.queryDetail(ids, rawWindow)
          if (cached) {
            reliabilityDetailCache.delete(detailKey)
          } else if (reliabilityDetailCache.size >= RELIABILITY_DETAIL_CACHE_MAX) {
            for (const [k, entry] of reliabilityDetailCache) {
              if (entry.expiresAt <= now) reliabilityDetailCache.delete(k)
            }
            if (reliabilityDetailCache.size >= RELIABILITY_DETAIL_CACHE_MAX) {
              const oldestKey = reliabilityDetailCache.keys().next().value
              if (oldestKey !== undefined) reliabilityDetailCache.delete(oldestKey)
            }
          }
          reliabilityDetailCache.set(detailKey, {
            expiresAt: now + RELIABILITY_DETAIL_CACHE_TTL_MS,
            value,
          })
          return value
        },
      )

      app.get(
        '/api/telemetry/wan-outages',
        { config: { rateLimit: false } },
        async (_req, reply) => {
          try {
            return await reconcileWanOutages()
          } catch (err) {
            if (err instanceof TelemetryUnavailableError) {
              return reply.code(503).send({ error: 'telemetry_unavailable' })
            }
            throw err
          }
        },
      )

      let outagePolling = false
      const pollWanOutages = async (): Promise<void> => {
        if (pollersClosed || outagePolling) return
        outagePolling = true
        try {
          await reconcileWanOutages()
        } catch (err) {
          if (!(err instanceof TelemetryUnavailableError)) {
            app.log.warn(`wan-outages poller failed: ${err instanceof Error ? err.message : String(err)}`)
          }
        } finally {
          outagePolling = false
        }
      }

      const reliabilityTimer =
        reliabilitySampleIntervalMs > 0
          ? setInterval(() => void sampleReliability(), reliabilitySampleIntervalMs)
          : null
      reliabilityTimer?.unref()

      const outageTimer =
        outagePollIntervalMs > 0
          ? setInterval(() => void pollWanOutages(), outagePollIntervalMs)
          : null
      outageTimer?.unref()

      app.addHook('onClose', async () => {
        pollersClosed = true
        if (reliabilityTimer) clearInterval(reliabilityTimer)
        if (outageTimer) clearInterval(outageTimer)
        activeReliabilityStore.flush()
      })
    }

    if (prometheus) {
      const MAX_HISTORY_TARGETS = 12
      const MAX_IDENT_LEN = 128

      const validIdent = (s: unknown): s is string =>
        typeof s === 'string' && s.trim().length > 0 && s.trim().length <= MAX_IDENT_LEN

      const parseTargetPair = (raw: string): HistoryTarget | null => {
        const trimmed = raw.trim()
        const flip = trimmed.startsWith('~')
        const body = flip ? trimmed.slice(1) : trimmed
        const sep = body.indexOf(':')
        if (sep <= 0 || sep >= body.length - 1) return null
        const device = body.slice(0, sep).trim()
        const iface = body.slice(sep + 1).trim()
        if (!validIdent(device) || !validIdent(iface)) return null
        return { device, iface, flip }
      }

      const emptyHistory = (range: HistoryRange): TrafficHistoryResponse => ({
        available: false,
        range,
        stepSec: HISTORY_RANGE_SPECS[range].stepSec,
        source: null,
        points: [],
        rxStats: computeSeriesStats([]),
        txStats: computeSeriesStats([]),
      })

      const handlePromError = (err: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
        if (err instanceof PrometheusBusyError) {
          app.log.warn('prometheus busy')
          return reply.code(429).send({ error: 'history_busy' })
        }
        app.log.warn(`prometheus unavailable: ${(err as Error).message}`)
        return reply.code(503).send({ error: 'history_unavailable' })
      }

      app.get<{ Querystring: { range?: string } }>(
        '/api/telemetry/history/bgp-external',
        async (req, reply) => {
          const rawRange = req.query.range ?? '1h'
          if (!isHistoryRange(rawRange)) {
            return reply.code(400).send({ error: 'invalid_range', allowed: Object.keys(HISTORY_RANGE_SPECS) })
          }
          const range: HistoryRange = rawRange
          if (!getBgpTelemetry || !prometheus.queryBulkTrafficHistory) {
            return emptyBgpExternalHistory(range)
          }
          // Resolve BGP stubs before caching so cold-start empty stubs never poison the range cache.
          let bgp: BgpMapResponse
          try {
            bgp = await getBgpTelemetry()
          } catch (err) {
            app.log.warn(`netstatex bgp unavailable for history: ${(err as Error).message}`)
            return reply.code(503).send({ error: 'telemetry_unavailable' })
          }
          if (bgp.stubs.length === 0) return emptyBgpExternalHistory(range)

          const targets: HistoryTarget[] = []
          const seen = new Set<string>()
          const pushTarget = (device: string, iface: string) => {
            const d = device.trim()
            const i = iface.trim()
            if (!d || !i) return
            const k = `${d.toLowerCase()}:${i.toLowerCase()}`
            if (seen.has(k)) return
            seen.add(k)
            targets.push({ device: d, iface: i })
          }
          for (const stub of bgp.stubs) {
            if (stub.links.length > 0) {
              for (const lnk of stub.links) pushTarget(lnk.router, lnk.interface)
            } else {
              for (const raw of stub.interfaces) {
                const sep = raw.indexOf(':')
                if (sep > 0 && sep < raw.length - 1) pushTarget(raw.slice(0, sep), raw.slice(sep + 1))
              }
            }
          }
          if (targets.length === 0) return emptyBgpExternalHistory(range)

          const ttlMs = HISTORY_RANGE_SPECS[range].cacheTtlMs
          try {
            return await cache.getOrSet(`history:bgp-external:${range}`, ttlMs, async () => {
              const bulk = await prometheus.queryBulkTrafficHistory!(targets, { range })
              return buildBgpExternalHistoryResponse(bgp.stubs, bulk)
            })
          } catch (err) {
            return handlePromError(err, reply)
          }
        },
      )

      app.get<{
        Querystring: {
          device?: string
          interface?: string
          fallbackDevice?: string
          fallbackInterface?: string
          mirror?: string
          target?: string | string[]
          range?: string
          errors?: string
          /** The open site: a device it holds under a name another site owns has no history here. */
          site?: string
        }
      }>('/api/telemetry/history/interface', async (req, reply) => {
        const q = req.query
        const rawRange = q.range ?? '24h'
        if (!isHistoryRange(rawRange)) {
          return reply.code(400).send({ error: 'invalid_range', allowed: Object.keys(HISTORY_RANGE_SPECS) })
        }
        const range: HistoryRange = rawRange
        const includeErrors = q.errors === '1' || q.errors === 'true'
        const ttlMs = HISTORY_RANGE_SPECS[range].cacheTtlMs

        // The series belong to the owner of a device name. Asked for the open site, a device that site
        // holds under a name another site owns would get the other device's history: refuse it.
        const openSite = typeof q.site === 'string' ? q.site.trim() : ''
        if (openSite) await ensureCollectorHosts()

        // Multi-target mode (e.g. multi-link BGP stubs or trunks)
        if (q.target !== undefined) {
          const rawList = Array.isArray(q.target) ? q.target : q.target.split(',')
          const parsed = rawList.filter((s) => s.trim().length > 0).map(parseTargetPair)
          if (parsed.length === 0 || parsed.length > MAX_HISTORY_TARGETS || parsed.some((p) => !p)) {
            return reply.code(400).send({ error: 'invalid_targets' })
          }
          const targets = parsed as HistoryTarget[]
          if (openSite && targets.some((t) => isShadowed(openSite, t.device))) {
            return reply.code(404).send({ error: 'unknown_device' })
          }
          const keyParts = targets
            .map((t) => `${t.flip ? '~' : ''}${t.device.toLowerCase()}:${t.iface.toLowerCase()}`)
            .sort()
          const cacheKey = `history:multi:${range}:${includeErrors ? '1' : '0'}:${keyParts.join(',')}`
          try {
            return await cache.getOrSet(cacheKey, ttlMs, () =>
              prometheus.queryTargets(targets, { range, includeErrors }),
            )
          } catch (err) {
            return handlePromError(err, reply)
          }
        }

        // Single-port mode (with optional mirrored peer fallback for unmonitored servers)
        if (!validIdent(q.device) || !validIdent(q.interface)) {
          return reply.code(400).send({ error: 'invalid_interface' })
        }
        const device = q.device.trim()
        const iface = q.interface.trim()
        const mirror = q.mirror === '1' || q.mirror === 'true'
        if (openSite && isShadowed(openSite, device)) return reply.code(404).send({ error: 'unknown_device' })
        const fbName = validIdent(q.fallbackDevice) ? q.fallbackDevice.trim() : null
        const fbDev = fbName && !(openSite && isShadowed(openSite, fbName)) ? fbName : null
        const fbIf = validIdent(q.fallbackInterface) ? q.fallbackInterface.trim() : null

        const cacheKey = `history:if:${range}:${includeErrors ? '1' : '0'}:${device.toLowerCase()}:${iface.toLowerCase()}:${mirror ? '1' : '0'}:${fbDev?.toLowerCase() ?? ''}:${fbIf?.toLowerCase() ?? ''}`
        try {
          return await cache.getOrSet(cacheKey, ttlMs, async () => {
            const limit = historyTimeLimit() // for both ports together
            const primaryResolved = await prometheus.resolveDevice(device)
            if (primaryResolved) {
              const res = await prometheus.queryTargets([{ device, iface, flip: mirror }], {
                range,
                includeErrors,
                limit,
              })
              if (res.available || !fbDev || !fbIf) return res
            }
            if (fbDev && fbIf) {
              const fbResolved = await prometheus.resolveDevice(fbDev)
              if (fbResolved) {
                const res = await prometheus.queryTargets([{ device: fbDev, iface: fbIf, flip: !mirror }], {
                  range,
                  includeErrors,
                  limit,
                })
                if (res.available) return { ...res, resolvedFrom: `${fbDev}:${fbIf}` }
              }
            }
            return emptyHistory(range)
          })
        } catch (err) {
          return handlePromError(err, reply)
        }
      })

      app.get<{
        Querystring: {
          cids?: string
          fromSite?: string
          toSite?: string
          ends?: string
          range?: string
          errors?: string
        }
      }>('/api/telemetry/history/circuit', async (req, reply) => {
        const q = req.query
        const rawRange = q.range ?? '24h'
        if (!isHistoryRange(rawRange)) {
          return reply.code(400).send({ error: 'invalid_range', allowed: Object.keys(HISTORY_RANGE_SPECS) })
        }
        const range: HistoryRange = rawRange
        const includeErrors = q.errors === '1' || q.errors === 'true'
        const cids = (q.cids ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        const fallbackEnds = (q.ends ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map(parseTargetPair)

        if ((cids.length === 0 && fallbackEnds.length === 0) || cids.length > MAX_HISTORY_TARGETS || fallbackEnds.length > MAX_HISTORY_TARGETS || fallbackEnds.some((e) => !e)) {
          return reply.code(400).send({ error: 'invalid_circuit_query' })
        }

        const fromSite = q.fromSite?.trim() ?? ''
        const toSite = q.toSite?.trim() ?? ''
        const cacheKey = `history:cir:${range}:${includeErrors ? '1' : '0'}:${fromSite.toLowerCase()}:${toSite.toLowerCase()}:${[...cids].sort().join(',')}:${(q.ends ?? '').toLowerCase()}`
        const ttlMs = HISTORY_RANGE_SPECS[range].cacheTtlMs

        try {
          return await cache.getOrSet(cacheKey, ttlMs, async () => {
            const limit = historyTimeLimit() // includes loading the device list below
            await ensureCollectorHosts() // or the first request after a start picks a circuit end by source order alone
            const { siteCables } = cachedCircuitLinks()
            const allEnds = circuitEnds(siteCables)
            const targets: HistoryTarget[] = []

            for (const cid of cids) {
              const cidEnds = allEnds.filter((e) => e.cid === cid)
              const near = fromSite ? cidEnds.find((e) => e.site === fromSite) : cidEnds[0]
              const far = toSite
                ? cidEnds.find((e) => e.site === toSite)
                : cidEnds.find((e) => e !== near)

              if (near && (await prometheus.resolveDevice(near.deviceName))) {
                // a monitored router can still lack this one port: without its far end the circuit
                // would show no data or, next to other circuits, silently be missing from the sum
                targets.push({
                  device: near.deviceName,
                  iface: near.name,
                  flip: false,
                  ...(far ? { fallback: { device: far.deviceName, iface: far.name, flip: true } } : {}),
                })
              } else if (far && (await prometheus.resolveDevice(far.deviceName))) {
                targets.push({ device: far.deviceName, iface: far.name, flip: true })
              }
            }

            // Fallback to explicit router endpoints (e.g. LLDP-only backbone edges or cold site cache)
            if (targets.length === 0 && fallbackEnds.length > 0) {
              for (const end of fallbackEnds as HistoryTarget[]) {
                targets.push(end)
              }
            }

            if (targets.length === 0) return emptyHistory(range)
            return prometheus.queryTargets(targets, { range, includeErrors, limit })
          })
        } catch (err) {
          return handlePromError(err, reply)
        }
      })

      const POWER_SCOPES = new Set<PowerHistoryScope>(['site', 'rack', 'pdu', 'device'])
      const POWER_DEVICE_SOURCES = new Set<DevicePowerSource>(['netstatex', 'hwmon'])
      const POWER_SITE_CACHE_TTL_MS = 60_000

      // Another inventory can take ownership while a power response is still cached or in flight.
      const powerMembership = (names: string[], racks?: Map<string, string[]>) => {
        const byRack = racks && [...racks.keys()].sort().map((rack) => [rack, [...racks.get(rack)!].sort()])
        return createHash('sha256').update(JSON.stringify([[...names].sort(), byRack])).digest('base64url')
      }

      app.get<{ Params: { site: string } }>(
        '/api/telemetry/sites/:site/power',
        { config: { rateLimit: false } },
        async (req, reply) => {
          const site = req.params.site.trim()
          const detail = cache.peek<SiteDetail>(`site:${site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })
          if (!prometheus.querySitePower) return reply.code(503).send({ error: 'power_unavailable' })

          await ensureCollectorHosts()
          const owned = ownedNames(site, detail)
          const siteDeviceNames = [...owned]
          const rackDevicesByRack = new Map<string, string[]>()
          for (const rack of detail.racks) {
            rackDevicesByRack.set(
              rack.name,
              rack.devices.map((d) => d.name).filter((n) => owned.has(n)),
            )
          }

          const cacheKey = `telemetry:power:site:${site.toLowerCase()}:${powerMembership(siteDeviceNames, rackDevicesByRack)}`
          try {
            return await cache.getOrSet(cacheKey, POWER_SITE_CACHE_TTL_MS, () =>
              prometheus.querySitePower!(site, siteDeviceNames, rackDevicesByRack),
            )
          } catch (err) {
            return handlePromError(err, reply)
          }
        },
      )

      app.get<{
        Querystring: {
          scope?: string
          site?: string
          target?: string
          source?: string
          range?: string
        }
      }>('/api/telemetry/history/power', async (req, reply) => {
        const q = req.query
        const rawScope = (q.scope ?? '').trim() as PowerHistoryScope
        if (!POWER_SCOPES.has(rawScope)) {
          return reply.code(400).send({ error: 'invalid_scope', allowed: [...POWER_SCOPES] })
        }
        if (!validIdent(q.site)) {
          return reply.code(400).send({ error: 'invalid_site' })
        }
        const site = q.site.trim()
        const target = q.target?.trim() ?? ''
        if (rawScope !== 'site' && !validIdent(target)) {
          return reply.code(400).send({ error: 'invalid_target' })
        }
        const rawSource = q.source?.trim()
        let source: DevicePowerSource | undefined
        if (rawSource) {
          if (!POWER_DEVICE_SOURCES.has(rawSource as DevicePowerSource)) {
            return reply.code(400).send({ error: 'invalid_source', allowed: [...POWER_DEVICE_SOURCES] })
          }
          source = rawSource as DevicePowerSource
        }
        const rawRange = q.range ?? '24h'
        if (!isHistoryRange(rawRange)) {
          return reply.code(400).send({ error: 'invalid_range', allowed: Object.keys(HISTORY_RANGE_SPECS) })
        }
        const range: HistoryRange = rawRange
        if (!prometheus.queryPowerHistory) return reply.code(503).send({ error: 'power_unavailable' })

        await ensureCollectorHosts()
        let devices: string[] | undefined
        if (rawScope === 'site' || rawScope === 'rack') {
          const detail = cache.peek<SiteDetail>(`site:${site}`)
          if (!detail) return reply.code(404).send({ error: 'unknown_site' })
          const members =
            rawScope === 'site'
              ? allSiteDevices(detail)
              : detail.racks.find((r) => r.name.toLowerCase() === target.toLowerCase())?.devices
          if (!members) return reply.code(404).send({ error: 'unknown_rack' })
          const owned = ownedNames(site, detail)
          devices = members.map((d) => d.name).filter((n) => owned.has(n))
        } else if (isShadowed(site, target)) {
          // a device or PDU this site holds under a name another site owns: the series are not its own
          return reply.code(404).send({ error: 'unknown_device' })
        }

        const ttlMs = HISTORY_RANGE_SPECS[range].cacheTtlMs
        const membership = devices ? `:${powerMembership(devices)}` : ''
        const cacheKey = `history:power:${rawScope}:${site.toLowerCase()}:${target.toLowerCase()}:${source ?? ''}:${range}${membership}`
        try {
          return await cache.getOrSet(cacheKey, ttlMs, () =>
            prometheus.queryPowerHistory!({
              scope: rawScope,
              site,
              target: target || undefined,
              ...(devices ? { devices } : {}),
              ...(source ? { source } : {}),
              range,
            }),
          )
        } catch (err) {
          return handlePromError(err, reply)
        }
      })
    }

    // User-edited floor plans. Backend-agnostic (keyed by site name) and gated:
    // writes require layoutEditable so the default deploy stays a read-only viewer.
    if (layoutStore) {
      app.get<{ Params: { site: string } }>('/api/layouts/:site', async (req, reply) => {
        const layout = layoutStore.get(req.params.site)
        if (!layout) return reply.code(204).send()
        return layout
      })

      app.put<{ Params: { site: string }; Body: unknown }>('/api/layouts/:site', async (req, reply) => {
        if (!layoutEditable) return reply.code(403).send({ error: 'layout_readonly' })
        if (auth && !(req.authUser?.isAdmin || req.authUser?.isSuperAdmin)) {
          return reply.code(403).send({ error: 'admin_required' })
        }
        const invalid = validateLayoutInput(req.body)
        if (invalid) return reply.code(400).send({ error: 'invalid_payload', detail: invalid })
        const body = req.body as Pick<SiteLayout, 'racks' | 'rooms' | 'floor'>
        // Server stamps version + updatedAt authoritatively.
        const layout: SiteLayout = {
          version: SITE_LAYOUT_VERSION,
          updatedAt: new Date().toISOString(),
          racks: body.racks,
          rooms: body.rooms,
          floor: body.floor ?? null,
        }
        const expected = expectedVersion(req.headers)
        try {
          const saved = await layoutStore.put(req.params.site, layout, expected)
          audit(req, 'layout_saved', 'floor-plan', saved.updatedAt, expected, req.params.site)
          return saved
        } catch (err) {
          if (err instanceof VersionConflictError) return reply.code(412).send({ error: 'conflict', current: err.current })
          app.log.error(err)
          return reply.code(500).send({ error: 'save_failed' })
        }
      })

      app.delete<{ Params: { site: string } }>('/api/layouts/:site', async (req, reply) => {
        if (!layoutEditable) return reply.code(403).send({ error: 'layout_readonly' })
        if (auth && !(req.authUser?.isAdmin || req.authUser?.isSuperAdmin)) {
          return reply.code(403).send({ error: 'admin_required' })
        }
        const expected = expectedVersion(req.headers)
        try {
          if (!(await layoutStore.delete(req.params.site, expected))) return reply.code(404).send({ error: 'no_layout' })
        } catch (err) {
          if (err instanceof VersionConflictError) return reply.code(412).send({ error: 'conflict', current: err.current })
          throw err
        }
        audit(req, 'layout_deleted', 'floor-plan', undefined, expected, req.params.site)
        return { deleted: true }
      })
    }

    // Logical site diagram: ONE global document of role rules, applied to every
    // site. Same write gate as floor plans; reads are never gated, so a read-only
    // deploy still applies the saved rules.
    if (logicalRulesStore) {
      app.get('/api/logical-layout', async (_req, reply) => {
        const rules = logicalRulesStore.get()
        if (!rules) return reply.code(204).send()
        return rules
      })

      // 64 KiB: a real document is a few KB; the cap bounds an unauthenticated write.
      app.put<{ Body: unknown }>('/api/logical-layout', { bodyLimit: 65_536 }, async (req, reply) => {
        if (!layoutEditable) return reply.code(403).send({ error: 'layout_readonly' })
        if (auth && !(req.authUser?.isAdmin || req.authUser?.isSuperAdmin)) {
          return reply.code(403).send({ error: 'admin_required' })
        }
        const invalid = validateLogicalRules(req.body)
        if (invalid) return reply.code(400).send({ error: 'invalid_payload', detail: invalid })
        const body = req.body as LogicalRulesInput
        // Server stamps version + updatedAt; echoed values in the body are ignored.
        const rules: LogicalRules = {
          version: LOGICAL_RULES_VERSION,
          updatedAt: new Date().toISOString(),
          rows: body.rows.map(({ id, label }) => ({ id, label })),
          roles: body.roles,
        }
        const expected = expectedVersion(req.headers)
        try {
          const saved = await logicalRulesStore.put(rules, expected)
          audit(req, 'layout_saved', 'logical-rules', saved.updatedAt, expected)
          return saved
        } catch (err) {
          if (err instanceof VersionConflictError) return reply.code(412).send({ error: 'conflict', current: err.current })
          app.log.error(err)
          return reply.code(500).send({ error: 'save_failed' })
        }
      })

      app.delete('/api/logical-layout', async (req, reply) => {
        if (!layoutEditable) return reply.code(403).send({ error: 'layout_readonly' })
        if (auth && !(req.authUser?.isAdmin || req.authUser?.isSuperAdmin)) {
          return reply.code(403).send({ error: 'admin_required' })
        }
        const expected = expectedVersion(req.headers)
        try {
          if (!(await logicalRulesStore.delete(expected))) return reply.code(404).send({ error: 'no_layout' })
        } catch (err) {
          if (err instanceof VersionConflictError) return reply.code(412).send({ error: 'conflict', current: err.current })
          throw err
        }
        audit(req, 'layout_deleted', 'logical-rules', undefined, expected)
        return { deleted: true }
      })
    }

    // System & Telemetry Status routes (registered inside apiRoutes so registerAuthGuard applies).
    const perfSampler = createPerfSampler(20)
    const PROM_FRESH_MS = 60_000
    const PROM_MAX_STALE_MS = 300_000
    const PROM_COLD_GRACE_MS = 200
    const PROM_COLLECTING_REASON = 'Collecting /metrics…'
    const STATS_404_LATCH_MS = 300_000

    type PromSuccess = {
      available: true
      parsed: ParsedNetstatexPromMetrics
      sample: PerfSampleResult
      source: 'stats' | 'metrics'
    }
    type PromFailure = { available: false; reason: string; scrapeDurationMs: number }
    type PromSnapshot = PromSuccess | PromFailure

    let promLatest: PromSuccess | null = null
    let promLatestAt = 0
    let promLastErr: PromFailure | null = null
    let promInFlight: Promise<void> | null = null
    let statsNotFoundUntil = 0

    const triggerPromRefresh = (onSettled?: () => void): Promise<void> | null => {
      if (!netstatex?.collectorStats && !netstatex?.promMetrics) return null
      if (promInFlight) return promInFlight
      const run = (async () => {
        const tryStats = Boolean(netstatex?.collectorStats) && (Date.now() >= statsNotFoundUntil || !netstatex?.promMetrics)
        let triedMetrics = false
        try {
          let res:
            | { available: true; parsed: ParsedNetstatexPromMetrics; scrapeDurationMs: number; source: 'stats' | 'metrics' }
            | { available: false; reason: string; scrapeDurationMs: number }

          const statsRes = tryStats ? await netstatex!.collectorStats!() : null
          if (statsRes?.available) {
            statsNotFoundUntil = 0
            res = statsRes
          } else if (statsRes && (!statsRes.notFound || !netstatex?.promMetrics)) {
            res = statsRes
          } else {
            if (statsRes) statsNotFoundUntil = Date.now() + STATS_404_LATCH_MS
            triedMetrics = true
            const promRes = await netstatex!.promMetrics!()
            res = promRes.available ? { ...promRes, source: 'metrics' } : promRes
          }

          if (res.available) {
            const invalidateStatusCache = !promLatest || promLatest.source !== res.source
            const sample = perfSampler.record(res.parsed, Date.now(), res.scrapeDurationMs)
            promLatest = { available: true, parsed: res.parsed, sample, source: res.source }
            promLatestAt = Date.now()
            promLastErr = null
            if (invalidateStatusCache) {
              cache.delete('status:full')
            } else if (!onSettled) {
              cache.expire('status:full')
            }
            onSettled?.()
          } else {
            promLastErr = res
            if (promLatest && Date.now() - promLatestAt > PROM_MAX_STALE_MS) {
              promLatest = null
            }
          }
        } catch {
          promLastErr = {
            available: false,
            reason: triedMetrics || !tryStats ? 'metrics fetch failed' : 'stats fetch failed',
            scrapeDurationMs: 0,
          }
          if (promLatest && Date.now() - promLatestAt > PROM_MAX_STALE_MS) {
            promLatest = null
          }
        } finally {
          promInFlight = null
        }
      })()
      promInFlight = run
      return run
    }

    const readPromSnapshotNonBlocking = async (): Promise<{ snapshot: PromSnapshot | null; collecting: boolean }> => {
      if (!netstatex?.collectorStats && !netstatex?.promMetrics) return { snapshot: null, collecting: false }
      const now = Date.now()
      if (promLatest && now - promLatestAt < PROM_FRESH_MS) {
        return { snapshot: promLatest, collecting: false }
      }
      if (promLatest && now - promLatestAt <= PROM_MAX_STALE_MS) {
        // Stale-while-revalidate: serve last good immediately and refresh in background
        void triggerPromRefresh()
        return { snapshot: promLatest, collecting: false }
      }
      // Cold start (no prior sample): kick off single-flight scrape and wait at most PROM_COLD_GRACE_MS
      // so fast/dev/mock scrapes return in one round-trip while large scrapes never block the UI.
      const pending = triggerPromRefresh()
      if (pending) {
        let timer: NodeJS.Timeout | undefined
        await Promise.race([
          pending,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, PROM_COLD_GRACE_MS)
            timer.unref?.()
          }),
        ])
        if (timer) clearTimeout(timer)
      }
      if (promLatest) return { snapshot: promLatest, collecting: false }
      if (promInFlight) {
        return {
          snapshot: { available: false, reason: PROM_COLLECTING_REASON, scrapeDurationMs: 0 },
          collecting: true,
        }
      }
      return { snapshot: promLastErr, collecting: false }
    }

    const collectSotStatusAndDevices = async () => {
      let sotMeta: { backend: 'netbox' | 'infrahub'; version: string | null; napalmAvailable: boolean; reachable: boolean }
      try {
        const live = await cache.getOrSet('status:sot-health', 15_000, () => netbox.getStatus())
        sotMeta = {
          backend: live.backend,
          version: live.version ?? null,
          napalmAvailable: live.napalmAvailable,
          reachable: true,
        }
      } catch {
        const cached = cache.peek<{ backend?: 'netbox' | 'infrahub'; version?: string | null; napalmAvailable?: boolean }>('meta')
        sotMeta = {
          backend: cached?.backend ?? backend,
          version: cached?.version ?? null,
          napalmAvailable: cached?.napalmAvailable ?? false,
          reachable: false,
        }
      }
      const sites = cache.peek<Site[]>('sites') ?? []
      // peek only: the closed-page summary must never fetch the collector's device list
      const owners = deviceOwners()
      const sotDevices = new Map<string, SotDeviceIdentity>()
      let indexedSites = 0
      for (const s of sites) {
        const detail = cache.peek<SiteDetail>(`site:${s.name}`)
        if (!detail) continue
        indexedSites++
        for (const dev of allSiteDevices(detail)) {
          if (owners[dev.name] !== s.name) continue // a name's inventory record is its owner's
          sotDevices.set(dev.name, { site: s.name, serial: dev.serial ?? null, model: dev.model ?? null, partNumber: dev.partNumber ?? null })
        }
      }
      return {
        sotDevices,
        sot: {
          ...sotMeta,
          indexedSites,
          totalSites: sites.length,
          indexedDevices: sotDevices.size,
        },
      }
    }

    const fetchCollectorHealth = async (): Promise<CollectorHealthSnapshot | null> => {
      if (!netstatex?.health) return null
      try {
        return await netstatex.health()
      } catch (err) {
        app.log.warn(`netstatex health unavailable: ${err instanceof Error ? err.message : String(err)}`)
        return null
      }
    }

    class TransientUnavailableError extends Error {
      readonly reason: string
      readonly scrapeDurationMs: number | null
      constructor(reason: string, scrapeDurationMs: number | null = null) {
        super(reason)
        this.reason = reason
        this.scrapeDurationMs = scrapeDurationMs
      }
    }

    const buildFullSystemStatus = async () => {
      const nowMs = Date.now()
      await ensureCollectorHosts() // the full page may: which inventory record a shared name gets depends on it
      const { sot, sotDevices } = await collectSotStatusAndDevices()

      const useBgpSummary = Boolean(netstatex?.bgpSummary)
      const [
        healthRes,
        promRes,
        devicesRes,
        bgpRes,
        bgpProjRes,
        bgpSummaryRes,
        bfdRes,
        hwRes,
        resRes,
        alarmsRes,
        ntpRes,
        qosRes,
        pipeRes,
        fwdRes,
        evpnRes,
        vxlanRes,
        protoRes,
        eventsRes,
        catalogRes,
        promCatalogRes,
      ] = await Promise.allSettled([
        fetchCollectorHealth(),
        readPromSnapshotNonBlocking(),
        netstatex?.devices
          ? cache.getOrSet('telemetry:devices-raw', 15_000, () => netstatex.devices!())
          : Promise.resolve(null),
        !useBgpSummary && netstatex?.bgp ? fetchRawBgp() : Promise.resolve(null),
        !useBgpSummary && netstatex?.bgp ? fetchProjectedBgp() : Promise.resolve(null),
        useBgpSummary ? fetchBgpSummary() : Promise.resolve(null),
        netstatex?.bfd
          ? cache.getOrSet('telemetry:bfd', 5_000, () => netstatex.bfd!())
          : Promise.resolve(null),
        netstatex?.hardware
          ? cache.getOrSet('telemetry:hardware-raw', 15_000, () => netstatex.hardware!())
          : Promise.resolve(null),
        netstatex?.resources
          ? cache.getOrSet('telemetry:resources-raw', 30_000, () => netstatex.resources!())
          : Promise.resolve(null),
        netstatex?.alarms
          ? cache.getOrSet('telemetry:alarms-raw', 15_000, () => netstatex.alarms!())
          : Promise.resolve(null),
        netstatex?.ntp
          ? cache.getOrSet('telemetry:ntp-raw', 30_000, () => netstatex.ntp!())
          : Promise.resolve(null),
        netstatex?.qos
          ? cache.getOrSet('telemetry:qos-raw', 30_000, () => netstatex.qos!())
          : Promise.resolve(null),
        netstatex?.pipeline
          ? cache.getOrSet('telemetry:pipeline-raw', 30_000, () => netstatex.pipeline!())
          : Promise.resolve(null),
        netstatex?.forwarding
          ? cache.getOrSet('telemetry:forwarding-raw', 30_000, () => netstatex.forwarding!())
          : Promise.resolve(null),
        netstatex?.evpn
          ? runOptional(true, fetchRawEvpn, 'evpn').then((r) => (r?.status === 'fulfilled' ? r.value : null))
          : Promise.resolve(null),
        netstatex?.vxlan
          ? runOptional(true, fetchVxlanSummary, 'vxlan').then((r) => (r?.status === 'fulfilled' ? r.value : null))
          : Promise.resolve(null),
        netstatex?.protocolCounts
          ? cache
              .getOrSet<CollectorProtocolCounts>('status:protocol-counts', 15_000, async () => {
                const counts = await netstatex.protocolCounts!()
                if (!counts.lldp.available && !counts.links.available && !counts.isis.available && !counts.ospf.available) {
                  throw new TransientUnavailableError('protocol counts unavailable')
                }
                return counts
              })
              .catch(() => null)
          : Promise.resolve(null),
        netstatex?.events
          ? cache.getOrSet('telemetry:events:tail:30', 2_000, () => netstatex.events!({ limit: 30 }))
          : Promise.resolve(null),
        netstatex?.metricsCatalog
          ? cache.getOrSet<CollectorMetricDescriptor[]>('status:metrics-catalog', 300_000, () =>
              netstatex.metricsCatalog!(),
            )
          : Promise.resolve([]),
        prometheus?.catalogStats
          ? cache
              .getOrSet('status:prom-catalog', 60_000, async () => {
                const stats = await prometheus.catalogStats!()
                if (!stats) throw new TransientUnavailableError('prometheus catalog unavailable')
                return stats
              })
              .catch(() => null)
          : Promise.resolve(null),
      ])

      const collectorHealth = healthRes.status === 'fulfilled' ? healthRes.value : null
      const promValue = promRes.status === 'fulfilled' ? promRes.value.snapshot : null
      const collecting = promRes.status === 'fulfilled' && promRes.value.collecting
      const collectorPerf =
        !netstatex
          ? perfSampler.unavailable('NetStateX not configured')
          : promValue && promValue.available
            ? promValue.sample.perf
            : promValue && !promValue.available
              ? perfSampler.unavailable(promValue.reason, promValue.scrapeDurationMs)
              : perfSampler.unavailable('Metrics scrape unavailable')
      const parsedProm = promValue && promValue.available ? promValue.parsed : null
      const statsSource = promValue && promValue.available ? promValue.source : null
      const activeErrorDevices = promValue && promValue.available ? promValue.sample.activeErrorDevices : {}

      const promCatalog = promCatalogRes.status === 'fulfilled' ? promCatalogRes.value : null
      const mem = process.memoryUsage()
      const bgpCached = cache.peek<BgpMapResponse>('telemetry:bgp')

      const bgpRawVal = bgpRes.status === 'fulfilled' ? bgpRes.value : null
      const bgpByDevice = bgpProjRes.status === 'fulfilled' ? bgpProjRes.value : null
      const bgpSummaryVal = bgpSummaryRes.status === 'fulfilled' ? bgpSummaryRes.value : null

      const payload = assembleSystemStatus({
        nowMs,
        collectorConfigured: Boolean(netstatex),
        collectorHealth,
        collectorPerf,
        parsedProm,
        statsSource,
        activeErrorDevices,
        sot,
        prometheus: {
          configured: Boolean(prometheus),
          powerTelemetryAvailable: Boolean(prometheus?.querySitePower),
          devices: promCatalog?.devices ?? null,
        },
        server: {
          nodeVersion: process.version,
          uptimeSeconds: Math.floor(process.uptime()),
          rssBytes: mem.rss,
          heapUsedBytes: mem.heapUsed,
          cacheEntries: [...cache.keys()].length,
          diskCacheEnabled: Boolean(persist),
          prewarmEnabled: Boolean(prewarm),
          indexedSites: sot.indexedSites,
          totalSites: sot.totalSites,
          liveUpdatesAvailable: Boolean(webhookSecret),
        },
        sotDevices,
        collectorDevices: devicesRes.status === 'fulfilled' ? devicesRes.value : null,
        bgpRaw: bgpRawVal,
        bgpSummary: bgpSummaryVal,
        bgpScrubActiveCount: bgpCached?.scrubActiveCount ?? 0,
        bfdByDevice: bfdRes.status === 'fulfilled' ? bfdRes.value : null,
        hardwareByDevice: hwRes.status === 'fulfilled' ? hwRes.value : null,
        resourcesByDevice: resRes.status === 'fulfilled' ? resRes.value : null,
        alarmsByDevice: alarmsRes.status === 'fulfilled' ? alarmsRes.value : null,
        ntpByDevice: ntpRes.status === 'fulfilled' ? ntpRes.value : null,
        qosByDevice: qosRes.status === 'fulfilled' ? qosRes.value : null,
        pipelineByDevice: pipeRes.status === 'fulfilled' ? pipeRes.value : null,
        forwardingByDevice: fwdRes.status === 'fulfilled' ? fwdRes.value : null,
        bgpByDevice,
        evpnByDevice: evpnRes.status === 'fulfilled' ? evpnRes.value : null,
        vxlanByDevice: vxlanRes.status === 'fulfilled' ? vxlanRes.value : null,
        protocolCounts: protoRes.status === 'fulfilled' ? protoRes.value : null,
        recentEvents: eventsRes.status === 'fulfilled' && eventsRes.value ? eventsRes.value.events : [],
        metricsCatalog: catalogRes.status === 'fulfilled' ? catalogRes.value : [],
      })

      return { payload, collecting }
    }

    // When PREWARM is enabled, keep /api/v1/stats (or /metrics fallback) + status:full warm in the background every 60 s so
    // the Status page opens in <50 ms with live CPU/update rates and sparklines ready on click #1.
    if (prewarm && (netstatex?.collectorStats || netstatex?.promMetrics)) {
      const warmStatusSnapshot = () => {
        void triggerPromRefresh(() => {
          void cache.refresh('status:full', 10_000, async () => (await buildFullSystemStatus()).payload).catch(() => {})
        })
      }
      warmStatusSnapshot()
      if (prewarm.intervalMs !== 0) {
        const promTimer = setInterval(warmStatusSnapshot, PROM_FRESH_MS)
        promTimer.unref()
        app.addHook('onClose', async () => clearInterval(promTimer))
      }
    }

    app.get(
      '/api/status/summary',
      { config: { rateLimit: false } },
      async () =>
        cache.getOrSet('status:summary', 15_000, async () => {
          const [collectorHealth, { sot }] = await Promise.all([
            fetchCollectorHealth(),
            collectSotStatusAndDevices(),
          ])
          return buildStatusSummary({
            nowMs: Date.now(),
            collectorConfigured: Boolean(netstatex),
            collectorHealth,
            sot,
            prometheus: {
              configured: Boolean(prometheus),
              powerTelemetryAvailable: Boolean(prometheus?.querySitePower),
            },
          })
        }),
    )

    const projectStatusPayload = (
      payload: ReturnType<typeof assembleSystemStatus>,
      query: { includeDevices?: string; compact?: string },
    ) => {
      const deviceCount = payload.devices.length
      if (query.includeDevices === '0' || query.includeDevices === 'false') {
        return { ...payload, deviceCount, devices: [] }
      }
      if (query.compact === '1' || query.compact === 'true') {
        const compactDevices = payload.devices.map((d) => {
          const { ifStale: _s, memoryPct: _m, ntpSynced: _n, clockSkewMs: _c, domains, ...rest } = d
          const activeDomains: typeof domains = {}
          for (const [k, dm] of Object.entries(domains)) {
            if (dm.lastError || dm.state.toUpperCase() !== 'LIVE') activeDomains[k] = dm
          }
          return { ...rest, domains: activeDomains }
        })
        return { ...payload, deviceCount, devices: compactDevices }
      }
      return { ...payload, deviceCount }
    }

    app.get<{ Querystring: { includeDevices?: string; compact?: string } }>(
      '/api/status',
      { config: { rateLimit: false } },
      async (req) => {
        // When a cold /api/v1/stats or /metrics fetch is still in flight, bypass cache so the client's
        // 3 s poll sees the completed snapshot the instant it lands.
        if ((netstatex?.collectorStats || netstatex?.promMetrics) && !promLatest && promInFlight) {
          return projectStatusPayload((await buildFullSystemStatus()).payload, req.query)
        }
        // Once /metrics is warm, serve status:full with SWR so every open returns in <5 ms
        // even between 60 s prewarm ticks while revalidating REST endpoints in the background.
        if (promLatest && cache.peek('status:full')) {
          const full = await cache.getOrSet('status:full', 10_000, async () => (await buildFullSystemStatus()).payload, SWR)
          return projectStatusPayload(full, req.query)
        }
        const hit = cache.get<ReturnType<typeof assembleSystemStatus>>('status:full')
        if (hit) return projectStatusPayload(hit, req.query)
        const { payload, collecting } = await buildFullSystemStatus()
        if (!collecting) {
          cache.set('status:full', payload, 10_000)
        }
        return projectStatusPayload(payload, req.query)
      },
    )
  })

  // Live updates: SoT webhooks bust the SWR cache, SSE tells browsers to refetch.
  if (webhookSecret) {
    const sse = new SseBroadcaster(
      auth
        ? {
            isAuthorized: async (username) => (await auth.provider.resolveRoles(username)).authorized,
          }
        : undefined,
    )
    const unsubRevoke = sessions?.onRevoke((sid) => sse.disconnectSession(sid))

    // Debounce broadcasts so bulk edits/reseeds don't trigger refetch storms;
    // the cache keys are expired immediately, only refresh and SSE ping are delayed.
    const DEBOUNCE_MS = 1000
    const REFRESH_LIMIT_MS = 60_000
    const pending = new Map<string, NodeJS.Timeout>()

    // preClose, not onClose: the latter runs only after every open connection has ended
    app.addHook('preClose', async () => {
      unsubRevoke?.()
      for (const timer of pending.values()) clearTimeout(timer)
      sse.close()
    })

    // Two lanes for all events together, as in the prewarm: a bulk change marks every site.
    const refreshSlots = new Semaphore(2)
    /** Reload what browsers may already have, so that the refetch they are told to do gets the new data. */
    const refreshLoaded = async (sites: string[]): Promise<void> => {
      const limit = AbortSignal.timeout(REFRESH_LIMIT_MS)
      const refresh = async <T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<void> => {
        // Loaded before, and not loaded again since the change: a bulk change sends one event per
        // site, and the lists of all sites must not be fetched for each of them.
        const outdated = () => cache.peek(key) !== undefined && cache.get(key) === undefined
        if (!outdated()) return
        const release = await refreshSlots.acquire(limit)
        try {
          if (outdated()) await cache.refresh(key, ttlMs, load)
        } finally {
          release()
        }
      }
      // a failed or late refresh changes nothing: the old copy stays and the browsers are told anyway
      const done = Promise.allSettled([
        refresh('sites', CACHE_TTL.sites, () => netbox.getSites()),
        refresh('circuits', CACHE_TTL.circuits, async () => groupCircuitsBySitePair(await netbox.getCircuits())),
        ...sites.map((site) =>
          refresh(`site:${site}`, CACHE_TTL.siteDetail, () =>
            loadSiteDetail(netbox, site, cache.peek<SiteDetail>(`site:${site}`)),
          ),
        ),
      ])
      await Promise.race([done, new Promise((resolve) => limit.addEventListener('abort', resolve, { once: true }))])
    }

    const announce = (event: InvalidateEvent, sites: () => string[]): void => {
      const key = event.site ?? ''
      clearTimeout(pending.get(key))
      const timer = setTimeout(() => {
        pending.delete(key)
        void refreshLoaded(sites()).then(() => sse.broadcast(event))
      }, DEBOUNCE_MS)
      timer.unref?.()
      pending.set(key, timer)
    }

    const applyImpact = (impact: WebhookImpact): void => {
      cache.expire('sites')
      cache.expire('circuits')
      if ('scope' in impact) {
        const loadedSites = () => [...cache.keys()].flatMap((k) => (k.startsWith('site:') ? [k.slice('site:'.length)] : []))
        for (const site of loadedSites()) cache.expire(`site:${site}`)
        announce({ type: 'invalidate', scope: 'all' }, loadedSites)
        return
      }
      for (const site of impact.sites) {
        cache.expire(`site:${site}`)
        announce({ type: 'invalidate', scope: 'site', site }, () => [site])
      }
    }

    app.register(async function webhookRoutes(wh) {
      // signature verification needs the raw body — this parser is scoped to
      // THIS plugin only; every other route keeps Fastify's parsed JSON
      wh.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
        done(null, body),
      )

      wh.post('/api/webhooks/netbox', async (req, reply) => {
        const raw = req.body as string
        const sig = req.headers['x-hook-signature']
        if (typeof sig !== 'string' || !verifyNetboxSignature(raw, sig, webhookSecret)) {
          return reply.code(401).send({ error: 'invalid_signature' })
        }
        try {
          applyImpact(parseNetboxWebhook(JSON.parse(raw)))
        } catch {
          return reply.code(400).send({ error: 'invalid_payload' })
        }
        return reply.code(204).send()
      })

      wh.post('/api/webhooks/infrahub', async (req, reply) => {
        const raw = req.body as string
        const { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': sig } = req.headers
        if (
          typeof id !== 'string' ||
          typeof ts !== 'string' ||
          typeof sig !== 'string' ||
          !verifyInfrahubSignature(id, ts, raw, sig, webhookSecret)
        ) {
          return reply.code(401).send({ error: 'invalid_signature' })
        }
        try {
          applyImpact(parseInfrahubWebhook(JSON.parse(raw)))
        } catch {
          return reply.code(400).send({ error: 'invalid_payload' })
        }
        return reply.code(204).send()
      })
    })

    app.get('/api/events', (req, reply) => {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no', // nginx: don't buffer the stream
      })
      reply.raw.write(': connected\n\n')
      sse.addClient(
        reply,
        req.authSession && req.authUser
          ? { sid: req.authSession.sid, sub: req.authUser.username, expMs: req.authSession.expMs }
          : undefined,
      )
      // no reply.send(): the connection stays open until the client disconnects
    })
  }

  if (webDist) {
    // Serve the built UI from the same process so production is one container.
    // wildcard:false registers a route per built file; preCompressed serves build-time
    // .br/.gz sidecars without exposing them as raw URLs (globIgnore). Hashed /assets/*
    // are cached immutably while index.html always revalidates (`no-cache`).
    const assetsPrefix = path.resolve(webDist, 'assets') + path.sep
    app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      preCompressed: true,
      cacheControl: false,
      globIgnore: ['**/*.br', '**/*.gz'],
      setHeaders: (reply, filePath) => {
        reply.header('Vary', 'Accept-Encoding')
        const resolved = path.resolve(filePath)
        if (resolved.startsWith(assetsPrefix)) {
          reply.header('Cache-Control', 'public, max-age=31536000, immutable')
        } else {
          reply.header('Cache-Control', 'no-cache')
        }
      },
    })
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !isApiPath(req.url) && !req.url.startsWith('/assets/')) {
        return reply.sendFile('index.html')
      }
      return reply.code(404).send({ error: 'not_found' })
    })
  }

  return app
}
