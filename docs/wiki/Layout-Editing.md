Two things can be edited in-app and saved on the server. Both are off by default and both are switched on by the same variable:

```sh
LAYOUT_EDIT=1                       # show the "Edit layout" buttons and allow saving
LAYOUT_DIR=/var/lib/net3d/layouts   # storage dir (default: packages/server/.data/net3d-layouts)
```

- **Floor plans** (Physical view, site level): drag and rotate racks, draw rooms and the floor outline. Saved per site as `<LAYOUT_DIR>/<site>.json`.
- **Logical layout** (Logical view, site level): choose where each device role is drawn: on a row of the site diagram, in its rack's tile, or folded into its rack's device count; add, rename, reorder and remove rows. These are **role rules for every site**: moving one device moves every device with the same role name, at all sites. Saved as one file, `<LAYOUT_DIR>/logical/rules.json`, shared by all users. A role without a saved rule keeps its built-in row; "reset to default" deletes the file.

`LAYOUT_PREVIEW=1` (with `LAYOUT_EDIT` off) opens both editors as a sandbox: changes stay in the browser tab and nothing is saved, which suits a public demo. Saved layouts are applied in every mode, including with both variables off.

**Storage.** The files are plain JSON and the server reads them on every request, so restoring a backup or deleting a file takes effect without a restart. Keep `LAYOUT_DIR` on a persistent volume and include it in your backups. The stock `docker-compose.yml` passes `LAYOUT_EDIT` and `LAYOUT_PREVIEW` through and keeps the files in the `net3d-layouts` volume, mounted at the server's default layout directory, so under Docker you set `LAYOUT_EDIT=1` in `.env` and leave `LAYOUT_DIR` unset.

**Who can save.** Without LDAP sign-in net3d has no user accounts: with `LAYOUT_EDIT=1`, anyone who can reach the app can save or delete layouts, and the logical layout changes the diagram of every site for every user. With LDAP sign-in, only members of the admin groups can. Saves are conditional: if someone else saved since you opened the editor, your save is refused with `412` and the editor offers "Discard mine, show theirs" or "Overwrite with mine". Every layout write is audit-logged with the client IP. Other open browsers pick up a logical-layout change when their tab becomes visible again (after being hidden or minimised) or they open a site diagram (checked at most once a minute), or on reload. Floor plans update on re-entering the site after a minute or on reload.

**Behind a read-only reverse proxy.** A proxy that only lets `GET` through answers a save with `405`. Allow `PUT` and `DELETE` on the two layout routes only:

```nginx
# A server-level `if ($request_method ...) { return 405; }` runs before location
# matching and cannot be relaxed per location, so the method check lives in the
# locations.
location / {
    if ($request_method !~ ^(GET|HEAD)$) { return 405; }
    proxy_pass http://127.0.0.1:8080;
    # ... your proxy_set_header and auth lines ...
}

# Floor plans (/api/layouts/<site>) and the logical layout (/api/logical-layout).
location ~ ^/api/(layouts/.+|logical-layout)$ {
    if ($request_method !~ ^(GET|HEAD|PUT|DELETE)$) { return 405; }
    # without LDAP sign-in net3d has no user accounts: put your own rule for who may write here, e.g.
    # limit_except GET { allow 10.0.0.0/8; deny all; }
    proxy_pass http://127.0.0.1:8080;   # no URI part: keeps %2F in site names intact
    # ... the same proxy_set_header and auth lines as above ...
}
```

**Limits of this first version:**

- Device count is set from the panel only (not a drop target).
- A role absent from the site in view and without a saved rule is not listed.
- No preview of other sites before saving (visit them in the same edit session).
- Last save wins; no undo.
