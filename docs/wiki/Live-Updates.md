Without SSE, the browser refreshes active topology queries every 60 seconds while
the tab is visible; upstream cache TTLs still apply. To reflect SoT changes in
near-real-time, set a shared secret and register a webhook:

```sh
WEBHOOK_SECRET=<random string>   # enables POST /api/webhooks/{netbox,infrahub} + GET /api/events
```

Then point your backend at the receiver (net3d verifies the HMAC signature on every
delivery, so the endpoint is safe to expose alongside the API):

- **NetBox 4.x**: create a *Webhook* (URL `https://<net3d-host>/api/webhooks/netbox`,
  secret = `WEBHOOK_SECRET`) plus *Event Rules* for create/update/delete on sites,
  devices, racks, cables, power panels and power feeds — or run the idempotent
  [`showcase/seed/register_webhooks.py`](https://github.com/hervehildenbrand/net3d/blob/main/showcase/seed/register_webhooks.py) against
  your instance (`NETBOX_URL`/`NETBOX_TOKEN`/`WEBHOOK_SECRET`/`WEBHOOK_CALLBACK` env vars).
- **NetBox 3.7**: a single *Webhook* object carries the content types and events; same
  URL and secret.
- **Infrahub**: standard webhooks, one per event type × node kind — run
  [`showcase/infrahub/register_webhooks.py`](https://github.com/hervehildenbrand/net3d/blob/main/showcase/infrahub/register_webhooks.py).

The browser subscribes to `GET /api/events` (SSE) and refetches exactly what changed:
NetBox events invalidate per site, Infrahub events invalidate everything (its payloads
carry no site linkage). Broadcasts are debounced ~1 s so bulk imports coalesce instead
of stampeding clients. The status indicator shows `live`, `reconnecting`, or
`polling`. Reconnection refreshes affected caches to recover missed events. When
`WEBHOOK_SECRET` is unset, the webhook/SSE routes are disabled and the browser uses
the visible-tab refresh fallback instead.
