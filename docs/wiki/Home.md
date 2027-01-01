net3d turns your network source of truth, NetBox or Infrahub, into a map you can zoom:
from the world, into a building, into a rack, down to one device.

**New here?** Try the [live demo](https://net3d.routingstate.com), then read
[Getting Started](Getting-Started.md).

| Page | What it covers |
|---|---|
| [Features](Features.md) | Everything net3d shows |
| [Getting Started](Getting-Started.md) | Requirements, a development setup, the local demo |
| [Connecting NetBox or Infrahub](Connecting-NetBox-or-Infrahub.md) | Tokens, the start-up check, optional fields and tags |
| [Multiple Inventories](Multiple-Inventories.md) | Several inventories as one network, or two behind a switch |
| [Self-Hosting](Self-Hosting.md) | Docker, a manual Node run, and what to secure |
| [Layout Editing](Layout-Editing.md) | Floor plans and diagram rows you can edit and save |
| [Live Updates](Live-Updates.md) | Webhooks, so changes appear within a second or two |
| [Live Telemetry](Live-Telemetry.md) | Traffic, power and device health from the bundled collector |
| [Telemetry Contract](Telemetry-Contract.md) | What a collector must serve, if you bring your own |
| [Fiber Paths](Fiber-Paths.md) | Real cable routes on the map, from KMZ files |
| [Architecture](Architecture.md) | How the code is organised, and behaviour worth knowing |
| [Troubleshooting](Troubleshooting.md) | Symptoms and their fixes |

Also in the repository: the [collector's own documentation](https://github.com/hervehildenbrand/net3d/tree/main/services/netstatex/docs),
the [showcase guide](https://github.com/hervehildenbrand/net3d/blob/main/showcase/README.md), the
[security policy](https://github.com/hervehildenbrand/net3d/blob/main/SECURITY.md), and every setting, with comments, in
[`.env.example`](https://github.com/hervehildenbrand/net3d/blob/main/.env.example).

These pages are copies of [`docs/wiki/`](https://github.com/hervehildenbrand/net3d/tree/main/docs/wiki) in the repository. To change
one, open a pull request there: an edit made on the wiki itself is overwritten.
