Two supported ways to run net3d against your own NetBox. Both serve the built UI and
the API from a single Fastify process.

## Docker (one command)

```sh
cp .env.example .env          # set NETBOX_URL + NETBOX_TOKEN
docker compose up --build     # then open http://localhost:8080
```

- Change the published port with `NET3D_PORT` (e.g. `NET3D_PORT=9000 docker compose up`).
- By default Docker publishes the port on `127.0.0.1` (this machine only). On a remote
  Docker host, set `NET3D_BIND` to publish it on another address (e.g.
  `NET3D_BIND=0.0.0.0`), and only behind a reverse proxy that handles sign-in.
- Pre-warm caches for snappier first loads with `PREWARM=1` in `.env`.
- Topology requests time out after 120 seconds by default. Override this for either
  backend with a positive integer `TOPOLOGY_TIMEOUT_MS` value in milliseconds.
- World-map tiles: CARTO requires a (free) API key for its basemaps; without one the
  map shows an "API KEY REQUIRED" watermark. Get a key at
  [carto.com/basemaps/apikey](https://carto.com/basemaps/apikey) and set
  `VITE_CARTO_KEY` in `.env` before building. It's baked into the UI bundle at build
  time (client-side by design, not a secret) and works for `pnpm dev` too.
- If NetBox runs on your **host** (e.g. the showcase on `localhost:8088`), point the
  container at it via `NETBOX_URL=http://host.docker.internal:8088`.

## Manual (Node)

```sh
pnpm install
pnpm build                                   # → packages/web/dist
WEB_DIST="$PWD/packages/web/dist" \
  NETBOX_URL=https://netbox.example.com \
  NETBOX_TOKEN=… HOST=0.0.0.0 PORT=8080 \
  pnpm start                                 # serves UI + API on :8080
```

`pnpm start` runs the Fastify server; with `WEB_DIST` set it also serves the built UI.
Put it behind your own TLS / reverse proxy.

## Upgrading

The container image now runs as the unprivileged `node` user (uid 1000, gid 1000) instead
of `root`. If your layout volume was created by an older image, its files are still owned
by `root` and need a one-time ownership fix before starting the new version:

```sh
docker compose run --rm --user root --entrypoint chown net3d -R 1000:1000 /app/packages/server/.data
```

The numeric IDs are used because a host usually has no `node` user. If you mount host
folders instead of a named volume (`LAYOUT_DIR`, `CACHE_DIR`), run `chown -R 1000:1000`
on those folders.

If you skip this step, the server still starts and answers `/api/health`, but logs
`cannot write` for each unwritable folder. Saving a layout then returns an error, and the
disk cache and history are not kept.

## Security

net3d never writes to your source of truth or to devices, and its API is **unauthenticated by default**. It binds to `127.0.0.1` and is meant to sit **behind a TLS reverse proxy that handles authentication** in production. Exposed without one, anyone who can reach it can read all NetBox data the server fetches (devices, IPs, topology, power, live NAPALM).

- Set `HOST=0.0.0.0` only when a proxy is in front of it.
- Optional `NET3D_API_TOKEN`: when set, every `/api/*` route (except `/api/health`)
  requires `Authorization: Bearer <token>`. A browser can't hold a secret, so use it
  for API clients or have the proxy inject the header after authenticating the user;
  leave it unset for the open read-only demo. Webhook routes are exempt (they carry
  their own HMAC auth), as is the `/api/events` stream (EventSource can't send
  headers; it only ever emits "something at site X changed" pings).
- `NETBOX_TLS_VERIFY=false` relaxes certificate checks **only** for NetBox calls.
- `LDAP_URL` and its companions turn on sign-in for the whole app; see
  [SECURITY.md](https://github.com/hervehildenbrand/net3d/blob/main/SECURITY.md).
- `LAYOUT_EDIT=1` adds the only write path: layout files under `LAYOUT_DIR`. Without LDAP
  sign-in anyone who can reach the app can save, and the logical layout applies to every
  site: restrict `PUT`/`DELETE` at the proxy.

See [SECURITY.md](https://github.com/hervehildenbrand/net3d/blob/main/SECURITY.md) for the full model and how to report vulnerabilities.
