## Connecting your NetBox

1. **Mint a token.** In NetBox, open your profile → **API Tokens** → **Add a token**.
   A read-only token is enough; you can untick *Write enabled*. Copy the key into
   `NETBOX_TOKEN` and set `NETBOX_URL` to the instance base URL (e.g.
   `https://netbox.example.com`, no trailing `/api`).
2. **Start the server.** On boot it verifies the connection and prints one of:
   - `✓ Connected to NetBox 4.0.5 at https://netbox.example.com, NAPALM available`
   - `✗ Cannot reach NetBox …` followed by a specific hint, then exits. The hint
     distinguishes a bad token, an unresolvable host, a refused connection, an
     untrusted TLS certificate, and a disabled GraphQL API.

   (Set `SKIP_NETBOX_CHECK=1` — or the backend-agnostic `SKIP_SOT_CHECK=1` — to boot
   without the preflight, e.g. when the backend isn't up yet.)

## Using Infrahub instead

net3d reads from [Infrahub](https://opsmill.com) through the same adapter; switch backends
with a few env vars (no code change):

```sh
SOT_BACKEND=infrahub
INFRAHUB_URL=https://infrahub.example.com   # base URL, no trailing /graphql
INFRAHUB_TOKEN=…                             # Infrahub API token
INFRAHUB_BRANCH=main                         # optional, defaults to "main"
```

The server's boot preflight then reports the Infrahub connection instead of NetBox.
NAPALM/LLDP live features stay hidden (they have no Infrahub equivalent), and the
patch-panel cable trace shows a "not available on this backend" note (Infrahub has no
front/rear-port model); everything else — map, sites, racks, cabling, specs heatmap,
power chains — works identically. A local
Infrahub demo stack lives in [`showcase/infrahub/`](https://github.com/hervehildenbrand/net3d/tree/main/showcase/infrahub); run it with
`pnpm dev:showcase-infrahub`.

## Optional enrichments

net3d runs on core NetBox data alone. These unlock extra detail when present, and are
silently ignored when not:

- **Device-type custom fields** `cpu_model` (text), `cpu_cores` (integer), `ram_gb`
  (integer), `storage_tb` (integer) → a hardware-specs section in the device panel and
  the per-rack **specs heatmap**.
- **Site tags** `compute` or `pop` → a role badge and marker color on the map.
- **netbox-napalm-plugin** → live facts/environment/interfaces and LLDP cabling
  discovery. Without it those features simply hide.
