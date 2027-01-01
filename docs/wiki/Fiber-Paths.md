Carriers often deliver the path of a circuit as a KMZ or KML file (Google Earth). A script in
this repository turns such files into the one file net3d reads. It needs Python 3.9 or newer
and no packages.

1. Collect the paths in one file: in Google Earth, put them in a folder and choose
   *Save Place As…*. Each circuit's folder or line needs its **circuit ID from NetBox or
   Infrahub in its name**; case and punctuation do not matter.
2. With net3d running, convert it:

   ```sh
   python3 scripts/kmz-routes/kmz_routes.py cables.kmz --net3d http://localhost:8080
   ```

   This writes `routes/routes.json` and prints a report: the routes with their length, the
   circuits without one and why, and the folders no circuit uses. Read it: a length far above
   the direct distance, or a `CHECK` mark, deserves a look. If your net3d has an API token,
   set `NET3D_API_TOKEN` first.
3. Set `CIRCUIT_ROUTES_FILE=/data/routes/routes.json` in `.env` and run `docker compose up -d`
   (without Docker: the file's own path). The file is read at startup, so after converting
   again use `docker compose restart net3d`.

The script follows the drawn lines from one site to the other. It bridges cuts of up to 2 km
and connects cable ends up to 30 km from a site; the map marks both as *inferred*.

**Corrections.** `--folder "My network"` searches for IDs only inside that folder. For the
rest, pass `--overrides fixes.json`; every key is optional:

```json
{
  "circuits": { "C-12": ["Carrier A", "North route"], "ACME-12345": null },
  "exclude": ["old route"],
  "gap_km": { "C-12": 10 },
  "end_km": { "C-12": 60 }
}
```

- `circuits`: the folder to use for a circuit, as the last names of its path, or `null` for no
  route. IDs under 6 letters and digits always need this: they would match by accident.
- `exclude`: skip lines in any folder whose name contains one of these words.
- `gap_km`, `end_km`: other limits for one circuit.

**Without a KMZ**, write the file yourself, points in order along the cable as
`[latitude, longitude]`:

```json
{ "routes": { "ACME-12345": [[50.11, 8.68], [50.35, 7.59], [50.94, 6.96]] } }
```

**Keep these files private.** Carriers often forbid passing them on. Git ignores `*.kmz`,
`*.kml` and everything in `routes/`, and no image contains them. But everyone who can open
net3d can see the paths and download them, unless LDAP sign-in is on: then only admins and
`PHYSICAL_MAP_USERS` can.
