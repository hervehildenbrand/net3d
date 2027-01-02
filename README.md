# net3d

[![CI](https://github.com/hervehildenbrand/net3d/actions/workflows/ci.yml/badge.svg)](https://github.com/hervehildenbrand/net3d/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Live demo](https://img.shields.io/badge/demo-net3d.routingstate.com-brightgreen)](https://net3d.routingstate.com)

**Zoom from the world map into a rack unit.** net3d turns your network source of truth,
[NetBox](https://netbox.dev) or [Infrahub](https://opsmill.com), into an explorable
visualization: a real-tile world map of your sites, 3D buildings with your racks, devices
at their true U-positions, connected by one continuous mouse-wheel journey.

> ### 🌐 [Live demo → net3d.routingstate.com](https://net3d.routingstate.com)
> Explore it in your browser: the bundled showcase fabric, no setup required.
>
> 📖 **[Documentation → GitHub Wiki](https://github.com/hervehildenbrand/net3d/wiki)**

<p align="center">
  <img src="docs/images/world.png" alt="World map of sites with inter-DC circuit arcs" width="32%" />
  <img src="docs/images/building.png" alt="3D site building with rows of racks" width="32%" />
  <img src="docs/images/rack.png" alt="Rack view: devices at true U-positions with cabling and power overlay" width="32%" />
</p>
<p align="center"><sub>World map → site building → rack, one continuous zoom (shown on the bundled <a href="showcase/">showcase</a> data).</sub></p>

## What you get

- 🗺 **A world map** of your sites, with the circuits between them.
- 🔍 **One continuous zoom**: map, 3D building, rack, device.
- 🗄 **Racks as they are**: devices at their real U-positions, with cables and power feeds.
- 🔌 **Cabling**: documented cables, links discovered over LLDP, and a trace through patch panels.
- 📡 **Live data** (optional): traffic, power, temperature, BGP, outages and device health.
- 🔀 **A logical view** (optional): routers, IS-IS, OSPF and EVPN fabric diagrams.
- 📐 **Editable floor plans** (optional), to match your real rooms.
- 🔐 **Read-only by design**: net3d never writes to your source of truth or to devices.

The full list is on the [Features](https://github.com/hervehildenbrand/net3d/wiki/Features) page.

## The collector: NetStateX

net3d bundles NetStateX in [`services/netstatex/`](services/netstatex/README.md), a read-only
gNMI telemetry collector written in Go that runs on its own and needs no net3d server. It
normalizes 18 telemetry domains across 6 platform adapters (Arista, Cisco, Juniper, and a
generic OpenConfig fallback) and serves REST, WebSocket, and Prometheus outputs. Every
vendor adapter is validated against real hardware rather than datasheets, backed by 84
recorded JSON fixtures in `services/netstatex/testdata/`. See the
[platform matrix](services/netstatex/docs/platforms.md) for tested OS versions and the
[limitations page](services/netstatex/docs/limitations.md) for known gaps before adopting it.

## Quick start

You need Docker, and a NetBox (3.7 or 4.x) or an Infrahub with a read-only API token.

```sh
cp .env.example .env          # set NETBOX_URL + NETBOX_TOKEN
docker compose up --build     # then open http://localhost:8080
```

No NetBox at hand? Open the [live demo](https://net3d.routingstate.com), or run the bundled
[showcase](showcase/): a local NetBox with a fictional 20-site network.

To work on the code (Node.js 22 or newer, pnpm 11):

```sh
pnpm install
pnpm dev                      # uses the same .env; app on http://localhost:5173
```

## Documentation

Everything else is in the **[wiki](https://github.com/hervehildenbrand/net3d/wiki)**:

| To… | Read |
|---|---|
| install it, or run the demo locally | [Getting Started](https://github.com/hervehildenbrand/net3d/wiki/Getting-Started) |
| connect your NetBox or Infrahub | [Connecting NetBox or Infrahub](https://github.com/hervehildenbrand/net3d/wiki/Connecting-NetBox-or-Infrahub) |
| show several inventories as one | [Multiple Inventories](https://github.com/hervehildenbrand/net3d/wiki/Multiple-Inventories) |
| run it for your team | [Self-Hosting](https://github.com/hervehildenbrand/net3d/wiki/Self-Hosting) |
| edit floor plans and diagrams | [Layout Editing](https://github.com/hervehildenbrand/net3d/wiki/Layout-Editing) |
| see changes within seconds | [Live Updates](https://github.com/hervehildenbrand/net3d/wiki/Live-Updates) |
| add traffic, power and device health | [Live Telemetry](https://github.com/hervehildenbrand/net3d/wiki/Live-Telemetry) |
| draw real cable routes | [Fiber Paths](https://github.com/hervehildenbrand/net3d/wiki/Fiber-Paths) |
| fix a problem | [Troubleshooting](https://github.com/hervehildenbrand/net3d/wiki/Troubleshooting) |
| understand the code | [Architecture](https://github.com/hervehildenbrand/net3d/wiki/Architecture) |
| understand why it is built this way | [Design Decisions](https://github.com/hervehildenbrand/net3d/wiki/Design-Decisions) |

The pages are kept in [`docs/wiki/`](docs/wiki/); to change one, open a pull request.

## Security

net3d's API is **unauthenticated by default**. The server binds to `127.0.0.1` unless `HOST`
is set. The container sets `HOST=0.0.0.0` inside its own network, and Compose publishes it on
`127.0.0.1` unless `NET3D_BIND` says otherwise. It is meant to sit **behind a TLS reverse
proxy that handles authentication**. Exposed without one, anyone who can reach it can read
all the data the server fetches. LDAP sign-in is optional. See
[Self-Hosting](https://github.com/hervehildenbrand/net3d/wiki/Self-Hosting#security) and [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

net3d is under the [MIT](LICENSE) licence. The bundled NetStateX collector in
[`services/netstatex/`](services/netstatex/) is under the
[Apache License 2.0](services/netstatex/LICENSE).

Third-party runtime dependencies and their licence notices are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (and
[`services/netstatex/THIRD_PARTY_NOTICES.md`](services/netstatex/THIRD_PARTY_NOTICES.md)
for the standalone collector image).
