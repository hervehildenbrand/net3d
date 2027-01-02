import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app'
import { ConnectionCheckError, preflightSources, runPreflightOrDegrade, verifyConnection } from './connection-check'
import { netboxFetch } from './netbox'
import { createSoTClient, getSoTConfigFromEnv, sourceChecks, sourcesCacheIdentity, usesComposite } from './sot/factory'
import type { Site } from './sot/types'
import { createDiskCacheStore } from './persistence'
import { createLayoutStore, createLogicalRulesStore } from './layout-store'
import { netstatexFromEnv } from './netstatex'
import { createReliabilityStore } from './reliability-store'
import { createWanOutageStore } from './wan-outages'
import { prometheusFromEnv } from './prometheus'
import { bgpPolicyFromEnv } from './bgp'
import { authFromEnv } from './auth/config'
import { loadCircuitRouteData } from './circuit-routes'
import { trustProxyFromEnv } from './trust-proxy'
import { unwritableDirs } from './writable'

const {
  PORT,
  PREWARM,
  PREWARM_INTERVAL_MS,
  PREWARM_CONCURRENCY,
  SKIP_NETBOX_CHECK,
  SKIP_SOT_CHECK,
  WEB_DIST,
  HOST,
  CACHE_PERSIST,
  CACHE_DIR,
  LAYOUT_DIR,
  LAYOUT_EDIT,
  LAYOUT_PREVIEW,
  FRAME_ANCESTORS,
  WEBHOOK_SECRET,
  TRUST_PROXY,
  NAPALM_CONCURRENCY,
  RATE_LIMIT_MAX,
  BGP_SCRUB_ACTIVE_BPS,
  RELIABILITY_DIR,
  OUTAGE_HISTORY_DIR,
} = process.env

/** A positive-integer env var, or undefined when unset; anything else fails the boot. */
function positiveInt(name: string, value: string | undefined): number | undefined {
  if (!value) return undefined
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`${name} must be a positive integer`)
  return Number(value)
}

// Which source of truth, and its connection details (NETBOX_* / INFRAHUB_*).
const config = getSoTConfigFromEnv()

// Set SKIP_SOT_CHECK=1 to boot without a preflight (e.g. CI, or the backend not
// up yet). SKIP_NETBOX_CHECK is kept as a back-compat alias.
const skipCheck = SKIP_SOT_CHECK === '1' || SKIP_NETBOX_CHECK === '1'

async function main() {
  // Throws a clear, actionable message if the selected backend is misconfigured.
  // (A merged inventory is built further down: it is told what the warm cache last listed.)
  const plain = usesComposite(config.sources) ? undefined : createSoTClient(config)

  // Persist topology across restarts, isolated by backend instance and branch.
  const cacheKeyUrl = config.backend === 'netbox' ? config.netbox.url! : config.infrahub.url!
  // default lives next to the server package, stable across cwd + tsx-watch restarts
  const cacheDir = CACHE_DIR ? resolve(CACHE_DIR) : fileURLToPath(new URL('../.cache/net3d/', import.meta.url))
  const persist =
    CACHE_PERSIST === '0' || CACHE_PERSIST === 'false'
      ? undefined
      : createDiskCacheStore({
          baseDir: cacheDir,
          netboxUrl: cacheKeyUrl,
          backend: config.backend,
          branch: config.backend === 'infrahub' ? config.infrahub.branch : undefined,
          // a merged source list gets its own cache; undefined (one plain source) keeps the folder as it was
          identity: sourcesCacheIdentity(config.sources),
        })
  const warm = persist?.loadAllSync() ?? []
  const hasWarmCache = warm.length > 0
  const sot =
    plain ?? createSoTClient(config, { seedSites: warm.find((e) => e.key === 'sites')?.value as Site[] | undefined })

  // Fail fast on a cold unreachable/misconfigured backend, but keep booting when
  // a warm disk cache can already serve users while the backend recovers.
  if (!skipCheck) {
    if (usesComposite(config.sources)) {
      // several inventories: start when at least one answers (or a warm cache can serve)
      try {
        await preflightSources(sourceChecks(config.sources), hasWarmCache)
      } catch (err) {
        console.error(`✗ ${(err as Error).message}`)
        process.exit(1)
      }
    } else if (config.backend === 'netbox') {
      try {
        await runPreflightOrDegrade(async () => {
          const info = await verifyConnection(
            config.netbox.url!,
            config.netbox.token!,
            netboxFetch(config.netbox.tlsVerify),
          )
          console.log(
            `✓ Connected to NetBox ${info.version ?? '(unknown version)'} at ${config.netbox.url}, ` +
              `NAPALM ${info.napalmAvailable ? 'available' : 'not installed'}`,
          )
        }, hasWarmCache)
      } catch (err) {
        if (err instanceof ConnectionCheckError) {
          console.error(`✗ Cannot reach NetBox at ${config.netbox.url}: ${err.message}\n  → ${err.hint}`)
        } else {
          console.error(`✗ Cannot reach NetBox at ${config.netbox.url}:`, err)
        }
        process.exit(1)
      }
    } else {
      // Infrahub preflight: resolve the backend status. The adapter does the
      // full GraphQL ping.
      try {
        await runPreflightOrDegrade(async () => {
          await sot.getStatus()
          console.log(`✓ Using Infrahub at ${config.infrahub.url} (branch ${config.infrahub.branch})`)
        }, hasWarmCache)
      } catch (err) {
        console.error(`✗ Cannot reach Infrahub at ${config.infrahub.url}:`, err)
        process.exit(1)
      }
    }
  }

  // User-edited floor plans live OUTSIDE the cache dir (dev-restart wipes .cache),
  // so they survive restarts and reseeds. Backend-agnostic: keyed by site name, so
  // both the NetBox and Infrahub instances share one store when pointed at the same
  // LAYOUT_DIR (in the dual-backend deploy the UI routes all layout calls to /api).
  const layoutDir = LAYOUT_DIR
    ? resolve(LAYOUT_DIR)
    : fileURLToPath(new URL('../.data/net3d-layouts/', import.meta.url))
  const layoutStore = createLayoutStore(layoutDir)
  // The logical diagram's role rules are ONE global document: <layoutDir>/logical/rules.json.
  const logicalRulesStore = createLogicalRulesStore(layoutDir)
  // Off by default → PUT/DELETE 403, keeping the public demo a read-only viewer.
  const layoutEditable = LAYOUT_EDIT === '1' || LAYOUT_EDIT === 'true'
  // Sandbox: expose the editor for local play without persistence (Save disabled).
  const layoutPreview = LAYOUT_PREVIEW === '1' || LAYOUT_PREVIEW === 'true'

  // Live gNMI link telemetry via a netstatex collector; unset/blank = feature off.
  const netstatex = netstatexFromEnv(process.env, (msg) => console.warn(msg))
  // Durable disk-backed reliability & WAN outage history (enabled whenever netstatex is configured).
  const reliabilityDir = RELIABILITY_DIR ? resolve(RELIABILITY_DIR) : join(layoutDir, 'reliability')
  const outageHistoryDir = OUTAGE_HISTORY_DIR ? resolve(OUTAGE_HISTORY_DIR) : join(layoutDir, 'outages')
  for (const dir of unwritableDirs([
    layoutDir,
    ...(netstatex ? [reliabilityDir, outageHistoryDir] : []),
    ...(persist ? [cacheDir] : []),
  ])) {
    console.warn(
      `cannot write ${dir}: nothing will be saved there. If you upgraded from an image that ran as root, see Self-Hosting, "Upgrading".`,
    )
  }
  const reliabilityStore = netstatex
    ? createReliabilityStore({ dir: reliabilityDir, onWarn: (msg) => console.warn(msg) })
    : undefined
  const wanOutageStore = netstatex ? createWanOutageStore(outageHistoryDir, (msg) => console.warn(msg)) : undefined
  // Historical traffic graphs via Prometheus HTTP API (or Grafana proxy); unset/blank = feature off.
  const prometheus = prometheusFromEnv()
  // Optional LDAP authentication + signed session cookies; unset/blank = open (showcase/demo).
  const auth = authFromEnv()
  if (auth) {
    console.log(
      `✓ LDAP authentication enabled (${auth.ldap.url}, any valid LDAP user; ` +
        `${auth.ldap.superAdminGroups.length} super-admin group(s), ` +
        `${auth.ldap.adminGroups.length} admin group(s), ` +
        `${auth.physicalMapUsers.length} physical-map user override(s), ` +
        `session TTL ${auth.sessionTtlSeconds}s)`,
    )
  }

  const { routes, sources } = loadCircuitRouteData(process.env.CIRCUIT_ROUTES_FILE)
  const app = buildApp({
    netbox: sot,
    netstatex,
    reliabilityStore,
    wanOutageStore,
    prometheus,
    auth,
    bgpScrubActiveBps: positiveInt('BGP_SCRUB_ACTIVE_BPS', BGP_SCRUB_ACTIVE_BPS),
    bgpPolicy: bgpPolicyFromEnv(process.env),
    // real fiber paths for the map (operator-supplied file); unset = arcs only
    circuitRoutes: routes,
    circuitSources: sources,
    backend: config.backend,
    napalmConcurrency: positiveInt('NAPALM_CONCURRENCY', NAPALM_CONCURRENCY),
    // per-client requests/min on limited routes; unset keeps buildApp's 300
    rateLimitMax: positiveInt('RATE_LIMIT_MAX', RATE_LIMIT_MAX),
    layoutStore,
    logicalRulesStore,
    layoutEditable,
    layoutPreview,
    // when set (production/Docker), serve the built UI from this process too
    webDist: WEB_DIST ? resolve(WEB_DIST) : undefined,
    // optional shared-secret guard; unset = open (showcase / public demo)
    apiToken: process.env.NET3D_API_TOKEN || undefined,
    // SoT webhook receivers + SSE live updates; unset = TTL-only refresh
    webhookSecret: WEBHOOK_SECRET || undefined,
    // origins allowed to iframe net3d (space-separated); unset = same-origin only
    frameAncestors: FRAME_ANCESTORS?.split(/\s+/).filter(Boolean),
    trustProxy: trustProxyFromEnv(TRUST_PROXY),
    // structured logs in real runs; buildApp defaults to silent for tests
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    // persist the cache to disk so a restart doesn't wipe the warm cache
    persist,
    // opt-in: live instances can be slow (~25s/site); the showcase enables it
    prewarm:
      PREWARM === '1' || PREWARM === 'true'
        ? {
            intervalMs: Number(PREWARM_INTERVAL_MS ?? 60_000),
            concurrency: Number(PREWARM_CONCURRENCY ?? 2),
          }
        : undefined,
  })

  const port = Number(PORT ?? 3001)
  // default to loopback for local dev; containers set HOST=0.0.0.0 to be reachable
  const host = HOST ?? '127.0.0.1'
  await app.listen({ port, host })
  console.log(`net3d server on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`)

  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    const forceExit = setTimeout(() => process.exit(0), 5_000)
    forceExit.unref()
    void app.close().finally(() => process.exit(0))
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
