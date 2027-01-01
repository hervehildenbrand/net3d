## Several inventories in one view

One net3d process can read a list of inventories and show them as one network: one world
map, one sites menu, one search. Each entry is NetBox or Infrahub. Set one variable, a
JSON array on one line:

```sh
SOT_SOURCES_JSON='[{"key":"main","backend":"netbox","url":"https://netbox.example.com","token":"…"},{"key":"lab","backend":"infrahub","url":"https://infrahub.example.com","token":"…","branch":"main","tlsVerify":false,"sites":["LAB1","LAB2"]}]'
```

- **Order matters.** The first entry is the main inventory. When the list is set,
  `SOT_BACKEND` and the single-inventory variables are ignored.
- **`key`** is a short name of your choice (letters, digits, `-`, `_`), shown as a small
  tag next to each site. A few words the app uses itself are refused (`site`, `device`,
  `circuit`, …); the start-up message says so. `tlsVerify` defaults to `true`, `branch`
  (Infrahub) to `main`, and `"enabled": false` skips an entry.
- **Record ids.** Records of the main inventory keep their ids, so its saved floor plans
  stay valid. Ids of every later inventory carry its key in front (`lab:42`).
- **Same site name twice.** The earlier inventory wins. The later site is left out and
  the log says so once.
- **`sites`** (optional) takes only the named sites from an inventory. Without it, all
  its sites are taken. Names are matched exactly, upper and lower case included.
- **Circuits.** An inventory's circuit between two sites that other inventories provide
  is left to them. When two inventories hold the same circuit id between the same two
  sites, the earlier inventory's copy is shown.
- **Start-up and outages.** The app starts when at least one inventory answers. One that
  stops answering keeps its sites on the map with their last known data, and within a few
  minutes its tag turns amber. Changing the list starts a fresh disk cache.
- **Docker.** The bundled `docker-compose.yml` hands the container only the variables it
  lists; add `SOT_SOURCES_JSON` there to use the list with Docker.
- **Abilities follow the open site.** Live device queries and the patch-panel cable trace
  are offered only when the inventory behind the open site supports them.
- Webhooks are unchanged: one shared `WEBHOOK_SECRET` for all inventories.

**The same device name in two inventories.** The telemetry collector knows each device
name once, so each name has one owner site, and only the owner shows live data, history
and alarms:

1. the device whose recorded address (primary or out-of-band) is the one the collector
   polls;
2. otherwise the device of the earlier inventory.

A device of a later inventory also gets no live data when its recorded address
contradicts the collector's, even if its name is unique. This protects the permanent
link and outage history. The owner rule also applies inside one inventory, when two of
its sites hold a device of the same name. Known limits:

- A device that shares its name with a device of an earlier inventory is shown in its own
  site, rack and site diagram, but not on views that join sites by device name (the world
  logical map, backbone links, link history).
- Right after a start with an empty cache, a later inventory's site can load before the
  site that holds the true owner. When the collector reports a host name instead of an
  IP address, the later site is treated as the owner until the other site is loaded.
- The recent-events list has no site: an event for a shared name belongs to the owner.
- A wrong address recorded in a later inventory hides that device's live data until the
  address is corrected.

Not covered: live data for the second of two same-named devices (the collector refuses a
name twice), and a circuit recorded half in one inventory and half in another.

To try it with both local showcases up and seeded: `pnpm dev:showcase-merged` (two sites
come from the Infrahub demo, the rest from the NetBox demo).

## NetBox and Infrahub side by side

Instead of one merged view, you can offer two inventories behind a switch. Run two
processes, one per source, and let your reverse proxy send `/api-infrahub/` to the second
one with the prefix rewritten to `/api/`:

```nginx
location /api-infrahub/ {
    rewrite ^/api-infrahub/(.*)$ /api/$1 break;
    proxy_pass http://127.0.0.1:8081;   # the net3d process with SOT_BACKEND=infrahub
    proxy_http_version 1.1;
    proxy_set_header Host              $host;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

The first process keeps serving the web page and `/api/`. The **NetBox / Infrahub** button
then appears by itself at the top right of the map: the page asks `/api-infrahub/meta` and
shows the button only when a net3d reading from Infrahub answers. Installs with one source
never see it.

- With LDAP sign-in, give both processes the same `SESSION_SECRET` and the same LDAP
  settings, so the session from the first is accepted by the second. Keep them identical:
  if the second process refuses a user the first one accepts, its answer clears the
  session cookie and the visitor is signed out.
- Saved floor plans and diagram rules live on the first process only.
- With live telemetry, each process needs its own collector when the two inventories are
  cabled differently.

To try it locally with both showcases seeded: `pnpm dev:showcase-dual-live`.
