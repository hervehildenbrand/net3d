| Symptom | Likely cause & fix |
|---------|--------------------|
| Server exits at boot with `✗ …` | Follow the printed hint (token, URL, TLS, or GraphQL). |
| Map loads, then a red `⚠ Can't reach NetBox` | The proxy reached NetBox but a query failed; check the server logs. |
| `✗ … TLS certificate is not trusted` | Internal/self-signed CA: set `NETBOX_TLS_VERIFY=false`. |
| `✗ … GraphQL returned HTTP 4xx` | Enable the GraphQL API in NetBox (it is on by default). |
| `pnpm install` fails with `node:sqlite` | You're on Node < 22; pnpm 11 needs Node 22+. |
| Site view is empty or sparse | NetBox has no rack positions/faces there; devices without a U-position aren't drawn. |
| No live device data / no LLDP links | The NAPALM plugin isn't installed (optional). |
| A site is missing from the map | It has no latitude/longitude; reach it via the search box. |
| Map tiles say `API KEY REQUIRED` | Set `VITE_CARTO_KEY` in `.env` (free key: [carto.com/basemaps/apikey](https://carto.com/basemaps/apikey)) and rebuild/restart; force-refresh, tiles are cached. |
| Site loading fails | Use **Retry**; check the proxy/backend connection if the error persists. A failed background refresh keeps the last available topology visible. |
| Device search misses inventory | Check indexed-site coverage; enable `PREWARM=1` or visit the missing site's detail view. |
| LLDP discovery is incomplete | Check the failed-device count and use **Retry failed**; verify NAPALM reachability for those devices. |
| NetBox edits take minutes to appear | The 60-second browser fallback still observes upstream cache TTLs; set `WEBHOOK_SECRET` and register a webhook for prompt invalidation (see [Live Updates](Live-Updates.md)). |
| The logical editor says `save failed: HTTP 405` (the floor-plan editor shows only `save failed`) | A reverse proxy only allows GET. Allow PUT/DELETE on `/api/layouts/*` and `/api/logical-layout` (see [Layout Editing](Layout-Editing.md)). |
| The logical editor says `save failed: HTTP 403: layout_readonly` (the floor-plan editor shows only `save failed`) | `LAYOUT_EDIT` is off on the instance behind `/api` (or was switched off after the page loaded). Set `LAYOUT_EDIT=1` and restart; reload the page. |
| No "Edit layout" button | `LAYOUT_EDIT` (or `LAYOUT_PREVIEW`) is not set on the instance behind `/api`. |
| A hand-edited `logical/rules.json` is ignored | `GET /api/logical-layout` answers 404 for a file that is not valid JSON, has another `version`, or fails validation. It reads as nothing saved, and the next save from anyone overwrites it. Fix or delete it (keep a copy first). |
