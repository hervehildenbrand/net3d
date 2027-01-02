# Security Policy

## Reporting a Vulnerability

Please report security issues **privately**; do not open a public issue.

- Preferred: **GitHub Security Advisories** → the repository's **Security** tab →
  *"Report a vulnerability"*.
- Or email **herve.hildenbrand@gmail.com**.

We aim to acknowledge reports within 7 days and will coordinate a fix and disclosure
timeline with you.

## Supported Versions

This project tracks `main`; security fixes land there. There is no separate LTS branch.

## Deployment security model

net3d never writes to your source of truth or to devices. The only state a user can change through it is its own layout files, and only when `LAYOUT_EDIT=1` (off by default); besides that it writes only its own disk cache (`CACHE_PERSIST`) and, with telemetry, its outage and reliability history. The bundled collector ([its own policy](services/netstatex/SECURITY.md)) only reads from devices: it never uses gNMI `Set`.

Its API and bundled UI are **unauthenticated by default**: it is meant to run on `127.0.0.1` (development) or **behind a TLS reverse proxy that handles authentication** (production). If you expose it without a proxy, anyone who can reach it can read all NetBox data the server is configured to fetch (sites, racks, devices, IPs, topology, power, and live NAPALM output).

Hardening built in:

- **Binds to `127.0.0.1`** unless `HOST` is set explicitly. The container sets
  `HOST=0.0.0.0` inside its own network, and Compose publishes it on `127.0.0.1`
  unless `NET3D_BIND` says otherwise.
- **Optional LDAP authentication (`LDAP_URL`)**: when configured with `LDAP_URL`,
  `LDAP_BASE_DN`, `LDAP_BIND_USER_DN`, `LDAP_BIND_USER_PASSWORD`, and `SESSION_SECRET`
  (plus optional `LDAP_SUPER_ADMIN_GROUPS` / `LDAP_ADMIN_GROUPS` for elevated roles),
  every `/api/*` route (including `/api/meta` and `/api/events`, excluding `/api/health`,
  `/api/auth/*`, and HMAC-verified `/api/webhooks/*`) requires an authenticated session.
  - Any valid, active LDAP account may sign in as a read-only viewer (`user` role);
    members of `LDAP_SUPER_ADMIN_GROUPS` / `LDAP_ADMIN_GROUPS` receive `super_admin` /
    `admin` privileges. Account status (`nsAccountLock` / existence) and group membership
    are re-verified against LDAP on a 5-minute TTL cache so account disabling/deletion
    and admin demotions take effect promptly without re-deploying.
  - Sessions use HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookies (`Secure` set
    automatically over HTTPS), with immediate server-side revocation on logout, a
    cross-origin `Origin` guard on unsafe methods (`POST`/`PUT`/`PATCH`/`DELETE`),
    and per-`(IP, username)` failed-login throttling (NAT-friendly).
  - The web UI gates on `/api/auth/session` and renders only the login screen until
    authenticated, clearing cached data immediately on logout or session expiry.
- **Optional bearer token**: set `NET3D_API_TOKEN` and every `/api/*` route (except
  `/api/health`) requires `Authorization: Bearer <token>`. Because a browser cannot
  hold a secret, use this when net3d is consumed as an API, or when an
  authenticating reverse proxy injects the header after authenticating the user.
- **Security headers** via `@fastify/helmet` (incl. a Content-Security-Policy).
- **Rate limiting** via `@fastify/rate-limit`.
- The **NetBox token stays server-side** and is never sent to the browser.
- `NETBOX_TLS_VERIFY=false` relaxes certificate verification **only for NetBox calls**
  (via a scoped dispatcher), not for the whole process.

### Fiber paths (`CIRCUIT_ROUTES_FILE`)

`GET /api/circuit-routes` gives the exact cable paths to everyone who can use net3d. With LDAP
sign-in only admins, `PHYSICAL_MAP_USERS` and holders of `NET3D_API_TOKEN` get them; without
it, load only paths that every viewer may see.

### Telemetry stack (`docker compose --profile telemetry`)

- The collector and Prometheus publish no port. Both answer without a password, so keep it
  that way: anyone who reaches them can read the state of your network, LLDP neighbours and
  BGP peers included.
- Give the collector a read-only account. Its password comes from the environment
  (`NETSTATEX_DEVICE_PASSWORD`), never from `collector.yaml`.
- gNMI certificates are checked against `collector-certs/ca.pem`. `skip_verify: true` turns
  that off and is for labs only.

**Do not expose net3d directly on a public IP without authentication at the proxy
layer.**

### Layout editing (`LAYOUT_EDIT=1`)

Off by default: `PUT` and `DELETE` on `/api/layouts/:site` and `/api/logical-layout` answer `403`. When enabled:

- **Without LDAP auth**, there is no per-user authentication, authorisation or audit trail: anyone who can reach the app can save or delete a layout. **With LDAP auth enabled**, layout writes require an authenticated `admin` or `super_admin` session (never `NET3D_API_TOKEN`), and every layout save/delete audit log records `user`.
- The **logical layout is one global document**: a single request changes, or resets, the site diagram of every site for every user. Floor plans are per site.
- `NET3D_API_TOKEN` is not an edit permission. It is one shared secret for the whole API; behind a proxy that injects it, every user the proxy lets in can also save.
- What limits the damage: payloads are validated and size-capped; writes are atomic files under `LAYOUT_DIR`, never the source of truth; the routes are rate limited; and browsers block cross-site `PUT`/`DELETE` because net3d sends no CORS headers.
- **Restrict writes at the proxy** to the people who should edit, and **back up `LAYOUT_DIR`**. `LAYOUT_PREVIEW=1` gives a sandbox with no write path at all.
