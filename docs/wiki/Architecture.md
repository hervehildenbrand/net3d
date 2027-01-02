```
packages/
├── shared/   pure, fully-tested logic: map bounds & geodesics, rack layout,
│             device U-transforms, cable paths, zoom-navigation state machine,
│             LLDP↔cable diffing
├── server/   Fastify proxy: a pluggable source-of-truth seam (sot/ → NetBox or
│             Infrahub client behind one SoTClient interface), connection preflight,
│             GraphQL queries, polymorphic cable-termination normalization, TTL +
│             disk-persistent caches, NAPALM method allowlist + load shedding,
│             optional static UI hosting
└── web/      Vite + React 19 + react-leaflet 5 + react-three-fiber 9 + zustand
services/
└── netstatex/  the gNMI telemetry collector (Go), a separate program with its own
                image, tests and licence; net3d talks to it over HTTP only
```

## Good to know

- **NetBox 3.7 ↔ 4.x differences are handled automatically**: the server detects the
  version at runtime and switches GraphQL dialect (filter syntax, enum casing,
  pagination, polymorphic terminations).
- **NAPALM calls are live SSH sessions** opened by NetBox (~25 s per device on real
  hardware). net3d bounds concurrency: in the browser at most 3 LLDP calls and 2
  leaf-interface calls run at a time, next to the 3 calls of an open device panel; the
  server sheds anything beyond 8 in flight with 429. A shed leaf-interface call is
  retried (3 times, 5 s apart); other shed calls are not. Unreachable devices count as
  failed discovery and can be retried. Leaving a site cancels queued browser requests;
  this does not guarantee that an SSH operation already started by NetBox is cancelled.
- **Device search indexes loaded sites**, rather than querying every device on each
  keystroke. With `PREWARM=1`, incomplete results refresh every 15 seconds while the
  tab is visible. Without prewarming, coverage stays partial until more sites are
  loaded; switching backends resets the displayed index coverage.
- **LLDP hostnames are matched to SoT device names** by stripping the domain and,
  when needed, a site/pod prefix (`site1-pod1-lf901.example.net` matches device
  `lf901`), so discovered links resolve even when naming conventions differ.
- Sites without latitude/longitude don't appear on the map but stay reachable through
  the search box.

For the reasoning behind these choices, see [Design Decisions](Design-Decisions.md).
