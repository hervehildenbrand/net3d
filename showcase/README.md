# net3d showcase NetBox

A self-contained, anonymous NetBox **4.x** instance for demoing net3d without needing
your own NetBox. It models a fictional hyperscale operator:

- **20 real datacenters** worldwide (real coordinates → accurate Leaflet maps)
- **50 racks per site**: server racks packed with servers + ToR (leaf) switches,
  network racks with spine switches + core routers
- a **spine-leaf fabric** wired within each site (~18.6k devices total)
- **structured cabling through patch panels**: every server rack patches its leaf
  uplinks through a rack panel, trunked rear-to-rear to cross-connect panels in the
  network racks (front/rear ports), so NetBox's end-to-end cable trace has real
  pass-throughs to follow; in-rack runs (servers, mgmt) stay direct patch cords
- **inter-DC circuits** from a curated list of real transit providers (Arelion,
  Lumen, Colt, GTT, Telia, Cogent, Zayo, NTT, …) with fictional circuit IDs

Everything here is fake; no production data is used.

> Want to demo the **Infrahub** backend instead? A parallel stack with the same fabric
> lives in [`infrahub/`](infrahub/) — see [`infrahub/README.md`](infrahub/README.md) and
> run the app with `pnpm dev:showcase-infrahub`. With both seeded,
> `pnpm dev:showcase-dual-live` runs both with live data and a button to switch.

## Prerequisites

- **Docker Engine + Compose v2** (the stack runs in containers)
- **Python 3** with `venv` (the seed script uses [pynetbox](https://github.com/netbox-community/pynetbox))
- the net3d repo's usual toolchain (Node ≥ 22, pnpm 11) to run the app afterward

## 1. Bring up NetBox

```bash
showcase/setup.sh
```

This clones [netbox-docker](https://github.com/netbox-community/netbox-docker)
(pinned, into `showcase/netbox/`, git-ignored), overlays our customisations
(`docker-compose.override.yml`: host port **8088**, deterministic superuser),
pulls images, and starts the stack. First boot runs DB migrations (~2–4 min).

NetBox: <http://localhost:8088>  ·  login **admin / admin**

### API token

NetBox 4.6 uses "token v2"; `SUPERUSER_API_TOKEN` is not honoured, so create a
deterministic v1 token once (matches `.env.showcase` and the seed default):

```bash
cd showcase/netbox
docker compose exec -T netbox /opt/netbox/venv/bin/python \
  /opt/netbox/netbox/manage.py shell -c "
from users.models import Token, User
u = User.objects.get(username='admin')
Token.objects.filter(user=u).delete()
t = Token(user=u, version=1); t.token = 'abcdef0123456789abcdef0123456789abcdef01'; t.save()
print('token:', t.plaintext)"
```

## 2. Seed the data

```bash
cd showcase/seed
python3 -m venv .venv && ./.venv/bin/pip install -r requirements.txt
./.venv/bin/python seed.py
```

Idempotent and resumable — re-running skips sites whose racks already exist.
Full seed of all 20 sites takes ~10–20 min (bulk REST creates).

Each inter-DC circuit end is also cabled straight to its own WAN port on a core
router (`{SITE}-core-01/02`, `et-0/0/N`, typed by the circuit rate), so live
telemetry can colour the map arcs and DC links. To add those cables to an
instance seeded before this existed (idempotent, a few seconds):

```bash
python3 circuit_cables.py
```

### Tunables (env vars)

| Var | Default | Meaning |
|-----|---------|---------|
| `SERVER_RACKS` | 46 | server racks per site |
| `SERVERS_PER_RACK` | 18 | servers per server rack |
| `SPINES_PER_DC` / `CORES_PER_DC` | 8 / 2 | network-rack devices |
| `SPINE_UPLINKS` | 4 | leaf→spine uplinks per leaf |
| `SERVER_CABLING` | `sample` | `none` \| `sample` \| `full` server→ToR cabling |
| `ONLY_SITES` | (all) | comma list, e.g. `IAD1,FRA1` |

`SERVER_CABLING=full` produces ~33k cables (slow seed, heavy render); the default
`sample` keeps the fabric the visual centrepiece while racks still look wired.

## 3. Run net3d against it

```bash
pnpm dev:showcase   # server reads ../../.env.showcase (NETBOX_URL=:8088)
```

(`pnpm dev` targets whatever NetBox you configure in `.env`; `pnpm dev:showcase` targets
this local demo via `.env.showcase`.)

## 4. Live updates (optional)

With `WEBHOOK_SECRET` set (already in `.env.showcase`), the server exposes SoT webhook
receivers plus an SSE stream (`/api/events`) the UI listens on, so NetBox edits show up
in the 3D view within ~1–2 s instead of waiting out the caches. Register the webhook
once per NetBox instance (idempotent):

```bash
python3 showcase/seed/register_webhooks.py     # NetBox: Webhook + EventRules
python3 showcase/infrahub/register_webhooks.py # Infrahub (dual setup only, :3002 instance)
```

The callback defaults to `http://host.docker.internal:3001/api/webhooks/netbox` — the
NetBox container POSTing back to the dev server on the host. Broadcasts are debounced
~1 s, so bulk edits/reseeds coalesce instead of stampeding the browser with refetches.

## 5. Live telemetry (optional)

No real hardware needed: [`telemetry-sim/`](telemetry-sim/) fakes a telemetry collector
for the switches and routers net3d serves. Rack and site cables and the device panel's
per-port rates then show live utilisation. Where circuits are cabled to core-router
ports, map arcs and room DC links do too.

```bash
pnpm dev:showcase-live   # pnpm dev:showcase with NETSTATEX_URL=http://127.0.0.1:8090, plus the simulator
```

In a site or rack, pick **Cables → live** in the Layers panel. See
[`telemetry-sim/README.md`](telemetry-sim/README.md) for the rate model, the
dual-backend setup and its limits.

## 6. Fiber paths on the map (optional)

[`routes/demo_kmz.py`](routes/demo_kmz.py) writes a KMZ with a path for nearly every showcase
circuit, along an **invented** cable network: no operator's real cable. The converter described in
[Fiber Paths](../docs/wiki/Fiber-Paths.md) turns it into map routes, exactly as it does with a carrier's file. With
the showcase running:

```bash
python3 showcase/routes/demo_kmz.py --net3d http://localhost:3001 --out demo.kmz
python3 scripts/kmz-routes/kmz_routes.py demo.kmz --net3d http://localhost:3001
```

Then start net3d with `CIRCUIT_ROUTES_FILE` set to the absolute path of `routes/routes.json`. One
circuit in twenty has no path on purpose, and some have a gap or an end short of the site, so the map
shows every line style. `routes/inland.json`, used by the tests only, is derived from
[Natural Earth](https://www.naturalearthdata.com/) (public domain).

## Teardown

```bash
cd showcase/netbox && docker compose down         # keep data (volumes)
cd showcase/netbox && docker compose down -v      # wipe data
```
