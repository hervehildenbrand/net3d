## Requirements

- **Node.js ≥ 22** and [pnpm](https://pnpm.io) 11 (via `corepack enable`). Node 22 is
  required by pnpm 11; Node 20 will fail to install.
- A backend — **either**:
  - a **NetBox** instance, tested against **3.7.x and 4.x**, reachable over HTTP(S),
    with the **GraphQL API enabled** (NetBox's default) and a **read-only API token**; **or**
  - an **Infrahub** instance (set `SOT_BACKEND=infrahub`), reachable over HTTP(S) with an
    API token. NAPALM-backed live features are NetBox-only and hide automatically on Infrahub.
- Optional, for live data (NetBox only): [netbox-napalm-plugin](https://github.com/netbox-community/netbox-napalm-plugin)
  configured with platform → NAPALM driver mappings and device credentials.

No NetBox handy? Stand one up in minutes with
[netbox-docker](https://github.com/netbox-community/netbox-docker) and load the
[demo data](https://github.com/netbox-community/netbox-demo-data), or use the bundled
[`showcase/`](https://github.com/hervehildenbrand/net3d/tree/main/showcase) stack.

## Quickstart (development)

```sh
cp .env.example .env     # set NETBOX_URL + NETBOX_TOKEN (NETBOX_TLS_VERIFY=false for internal CAs)
pnpm install
pnpm dev                 # API proxy on :3001, app on http://localhost:5173
pnpm test                # vitest across all packages
pnpm test:coverage       # full source report; 80% gate on TypeScript logic
```

CI runs coverage, typechecking, and the production build. Cache coordination and
the shared LLDP queue enforce 100% coverage; the full report also includes TSX
components, which are outside the 80% core-logic gate.

The API token never reaches the browser: a small Fastify proxy holds it, queries
NetBox GraphQL, normalizes the data, and caches responses.

## Try the demo (no NetBox needed)

**Zero setup:** a hosted instance of this showcase is live at
**[net3d.routingstate.com](https://net3d.routingstate.com)**.

To run it locally instead, the bundled [`showcase/`](https://github.com/hervehildenbrand/net3d/tree/main/showcase) stack stands up a local
NetBox 4.x seeded with a fictional 20-site fabric. **Requires Docker (Compose v2) and
Python 3.** Full details in [`showcase/README.md`](https://github.com/hervehildenbrand/net3d/blob/main/showcase/README.md); the short path:

```sh
cd showcase && ./setup.sh        # clones netbox-docker, boots local NetBox on :8088 (~2–4 min first run)
# then create the demo API token: copy the command from showcase/README.md ("API token")
cd seed && python3 -m venv .venv && ./.venv/bin/pip install -r requirements.txt
./.venv/bin/python seed.py        # seeds the fabric (~10–20 min)
cd ../.. && pnpm install && pnpm dev:showcase   # app on http://localhost:5173
```

Run `pnpm dev:showcase-live` instead of `pnpm dev:showcase` to also see the optional live
telemetry views, fed by a bundled traffic simulator instead of real routers (see
[`showcase/README.md`](https://github.com/hervehildenbrand/net3d/blob/main/showcase/README.md#5-live-telemetry-optional)).
