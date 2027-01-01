#!/usr/bin/env python3
"""Turn the cable paths of a KMZ or KML file into net3d's CIRCUIT_ROUTES_FILE.

    python3 scripts/kmz-routes/kmz_routes.py cables.kmz --net3d http://localhost:8080 --out routes/routes.json

Asks a running net3d for its sites and circuits, finds each circuit ID in the folder names of
the file, and follows the drawn lines from one site to the other. Prints what it matched and
what it did not. docs/wiki/Fiber-Paths.md explains the options. Needs Python 3.9+, no packages.
"""
from __future__ import annotations

import argparse
import heapq
import json
import math
import os
import re
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from dataclasses import dataclass, field

CONTAINERS = {"Document", "Folder", "Placemark"}
SNAP_LAT, SNAP_LNG = 4000, 2800  # grid cells per degree, about 25 m: joins line ends drawn almost on each other
GAP_KM = 2  # traces are often cut between folders: bridge pieces this close
END_KM = 30  # a cable ending further than this from its site is probably another cable
GAP_PENALTY = 2  # a bridged gap costs more than drawn cable, so real paths win when they exist
PIECE_TOL_M, ROUTE_TOL_M = 10, 30  # how far simplifying may move a line
MAX_LISTED = 200


class Rejected(Exception):
    """Why a circuit gets no route."""


@dataclass
class Container:
    name: str
    parent: int | None


@dataclass
class Line:
    path: tuple  # container indexes, root to innermost
    points: list  # (lat, lng)


@dataclass
class Match:
    container: int
    lines: list
    also: list = field(default_factory=list)  # equally good folders


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def id_keys(cid: str) -> set:
    """The normalised ID and its distinctive pieces ("ACME/AB-12345" also as "ab12345"). Short ones match by chance."""
    pieces = [norm(p) for p in re.split(r"[/\s]+", cid)]
    return {k for k in [norm(cid), *(p for p in pieces if re.search(r"\d{3}", p))] if len(k) >= 6}


def haversine_km(p, q) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (*p, *q))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


def parse_points(text: str | None) -> list:
    points = []
    for token in (text or "").split():
        try:
            lng, lat = map(float, token.split(",")[:2])
        except ValueError:
            continue
        if abs(lat) <= 90 and abs(lng) <= 180:
            points.append((lat, lng))
    return points


def parse(path: str) -> tuple[list, list]:
    """Every folder and every line of the file. A polygon's outline counts as a line: corridors are drawn that way."""
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if n.lower().endswith(".kml")]
            if not names:
                raise SystemExit(f"{path} holds no .kml file")
            with z.open(names[0]) as f:
                return parse_kml(f)
    with open(path, "rb") as f:
        return parse_kml(f)


def parse_kml(f) -> tuple[list, list]:
    containers: list[Container] = []
    lines: list[Line] = []
    stack: list[int] = []
    named: set[int] = set()
    for event, el in ET.iterparse(f, events=("start", "end")):
        tag = el.tag.rsplit("}", 1)[-1]
        if event == "start":
            if tag in CONTAINERS:
                containers.append(Container("", stack[-1] if stack else None))
                stack.append(len(containers) - 1)
        elif tag == "name" and stack and stack[-1] not in named:
            containers[stack[-1]].name = (el.text or "").strip()
            named.add(stack[-1])
        elif tag in ("LineString", "outerBoundaryIs"):
            points = parse_points(next((c.text for c in el.iter() if c.tag.endswith("coordinates")), ""))
            if len(points) >= 2:
                lines.append(Line(tuple(stack), points))
        elif tag in CONTAINERS:
            stack.pop()
            el.clear()  # a file can be hundreds of MB
    return containers, lines


def path_names(containers: list, c: int | None) -> list:
    out = []
    while c is not None:
        out.append(containers[c].name)
        c = containers[c].parent
    return out[::-1]


def match_circuits(cids, containers, lines, folders=(), overrides=None, exclude=()) -> dict:
    """Circuit ID -> Match: the outermost folder whose name holds the ID, or the one an override names."""
    overrides = overrides or {}
    holders = sorted({c for line in lines for c in line.path})
    paths = {c: path_names(containers, c) for c in holders}
    searched = {c: norm(containers[c].name) for c in holders if not folders or set(folders) & set(paths[c])}
    found = {}
    for cid in cids:
        if cid in overrides:
            want = overrides[cid]
            rank = {c: (len(paths[c]),) for c in holders if want and paths[c][-len(want):] == want}
        else:
            keys = id_keys(cid)
            hits = {c: max((len(key) for key in keys if key in name), default=0) for c, name in searched.items()}
            # the longest piece wins: ".../W.02" beats the part all wavelengths of one order share
            rank = {c: (-size, len(paths[c])) for c, size in hits.items() if size}
        if not rank:
            continue
        best = min(rank, key=lambda c: (rank[c], c))
        chosen = [
            line for line in lines
            if best in line.path and not any(word in containers[c].name for c in line.path for word in exclude)
        ]
        found[cid] = Match(best, chosen, [c for c in rank if c != best and rank[c] == rank[best]])
    return found


def simplify(points: list, tol_m: float) -> list:
    """Douglas-Peucker in local metres; both ends stay."""
    # shortcut: a cable crossing the 180° meridian keeps too many points there, unwrap longitudes if one turns up
    if len(points) < 3:
        return list(points)
    k_lng = 111_320 * math.cos(math.radians(points[0][0]))
    xy = [(lng * k_lng, lat * 110_540) for lat, lng in points]
    keep = {0, len(points) - 1}
    todo = [(0, len(points) - 1)]
    while todo:
        i, j = todo.pop()
        (x1, y1), (x2, y2) = xy[i], xy[j]
        dx, dy = x2 - x1, y2 - y1
        length = math.hypot(dx, dy)
        worst, at = 0.0, None
        for n in range(i + 1, j):
            x, y = xy[n]
            d = abs(dy * (x - x1) - dx * (y - y1)) / length if length else math.hypot(x - x1, y - y1)
            if d > worst:
                worst, at = d, n
        if at is not None and worst > tol_m:
            keep.add(at)
            todo += [(i, at), (at, j)]
    return [points[n] for n in sorted(keep)]


def walk(pieces: list, a, z, gap_km: float) -> tuple[list, list]:
    """Shortest way along the pieces from a to z, and where each step comes from: "kmz", "gap" or "site"."""
    snap = lambda p: (round(p[0] * SNAP_LAT), round(p[1] * SNAP_LNG))  # noqa: E731
    at: dict = {}
    steps: dict = defaultdict(dict)
    parent: dict = {}

    def root(n):
        while parent.setdefault(n, n) != n:
            parent[n] = parent[parent[n]]
            n = parent[n]
        return n

    ends = set()
    for piece in pieces:
        piece = simplify(piece, PIECE_TOL_M)
        nodes = [snap(p) for p in piece]
        for n, p in zip(nodes, piece):
            at.setdefault(n, p)
        for u, v in zip(nodes, nodes[1:]):
            if u != v:
                steps[u][v] = steps[v][u] = (haversine_km(at[u], at[v]), "kmz")
                parent[root(u)] = root(v)
        ends.update((nodes[0], nodes[-1]))
    if not steps:
        raise Rejected("no usable line in the folder")

    # Bridge gaps: each piece end links to the nearest node of every other piece within gap_km.
    size = max(0.02, gap_km / 100)  # a cell is at least gap_km wide, so its neighbours hold every candidate
    # longitude degrees shrink towards the poles
    size_lng = size / max(0.1, math.cos(math.radians(max(abs(p[0]) for p in at.values()))))
    cell = lambda p: (math.floor(p[0] / size), math.floor(p[1] / size_lng))  # noqa: E731
    grid = defaultdict(list)
    for n in steps:
        grid[cell(at[n])].append(n)
    for end in ends & steps.keys():
        i, j = cell(at[end])
        nearest: dict = {}
        for n in (n for di in (-1, 0, 1) for dj in (-1, 0, 1) for n in grid.get((i + di, j + dj), ())):
            d = haversine_km(at[end], at[n])
            if root(n) != root(end) and d <= gap_km and d < nearest.get(root(n), (math.inf,))[0]:
                nearest[root(n)] = (d, n)
        for d, n in nearest.values():
            steps[end][n] = steps[n][end] = (d * GAP_PENALTY, "gap")

    start = min(steps, key=lambda n: haversine_km(at[n], a))
    goal = min(steps, key=lambda n: haversine_km(at[n], z))
    cost, before, heap = {start: 0.0}, {}, [(0.0, start)]
    while heap:
        c, n = heapq.heappop(heap)
        if n == goal:
            break
        if c > cost[n]:
            continue
        for m, (w, _) in steps[n].items():
            if c + w < cost.get(m, math.inf):
                cost[m], before[m] = c + w, n
                heapq.heappush(heap, (c + w, m))
    if goal not in cost:
        raise Rejected("the pieces do not connect the two sites (see gap_km)")
    nodes = [goal]
    while nodes[-1] != start:
        nodes.append(before[nodes[-1]])
    nodes.reverse()
    path = [at[n] for n in nodes]
    kinds = [steps[u][v][1] for u, v in zip(nodes, nodes[1:])]
    if a != path[0]:
        path.insert(0, a)
        kinds.insert(0, "site")
    if z != path[-1]:
        path.append(z)
        kinds.append("site")
    return path, kinds


def build_route(pieces, a, z, gap_km=GAP_KM, end_km=END_KM, ambiguous=False) -> tuple[list, dict]:
    """The points of the route and net3d's note on which stretches are not drawn in the file."""
    path, kinds = walk(pieces, a, z, gap_km)
    for n, kind in ((0, kinds[0]), (len(kinds) - 1, kinds[-1])):
        away = haversine_km(path[n], path[n + 1])
        if kind == "site" and away > end_km:
            raise Rejected(f"the cable ends {away:.0f} km from the site (see end_km)")
    points = [[round(v, 5) for v in path[0]]]
    inferred: list[dict] = []
    start = 0
    for end in range(1, len(path)):
        kind = kinds[end - 1]
        if end < len(kinds) and kinds[end] == kind:
            continue  # simplify each run of one kind on its own, so its limits stay exact
        first = len(points) - 1
        for p in simplify(path[start:end + 1], ROUTE_TOL_M)[1:]:
            point = [round(v, 5) for v in p]
            if point != points[-1]:
                points.append(point)
        start, last = end, len(points) - 1
        if kind == "kmz" or first == last:
            continue
        if inferred and inferred[-1]["kind"] == kind and inferred[-1]["end"] == first:
            inferred[-1]["end"] = last
        else:
            inferred.append({"start": first, "end": last, "kind": kind})
    if len(points) < 2:
        raise Rejected("the route is a single point")
    return points, {"pointCount": len(points), "ambiguous": ambiguous, "inferred": inferred}


def fetch(base: str, path: str):
    token = os.environ.get("NET3D_API_TOKEN")
    request = urllib.request.Request(base.rstrip("/") + path, headers={"Authorization": f"Bearer {token}"} if token else {})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return json.load(response)
    except urllib.error.HTTPError as err:
        hint = ": set NET3D_API_TOKEN to the server's token" if err.code == 401 else ""
        raise SystemExit(f"net3d answered HTTP {err.code} for {path}{hint}") from None
    except (urllib.error.URLError, ValueError) as err:
        raise SystemExit(f"cannot read {path} from net3d at {base}: {err}") from None


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", help="the .kmz or .kml file")
    ap.add_argument("--net3d", default="http://localhost:8080", help="address of your net3d (default: %(default)s)")
    ap.add_argument("--out", default="routes/routes.json", help="file to write (default: %(default)s)")
    ap.add_argument("--folder", action="append", default=[], help="look for circuit IDs only inside this folder; repeatable")
    ap.add_argument("--overrides", help="JSON file with corrections, see docs/wiki/Fiber-Paths.md")
    args = ap.parse_args(argv)

    fixes = {}
    if args.overrides:
        with open(args.overrides) as f:
            fixes = json.load(f)
    sites = {s["name"]: (s["latitude"], s["longitude"]) for s in fetch(args.net3d, "/api/sites") if s["latitude"] is not None and s["longitude"] is not None}
    circuits = {c["cid"]: c for group in fetch(args.net3d, "/api/circuits") for c in group["circuits"]}
    containers, lines = parse(args.file)
    if not lines:
        raise SystemExit(f"{args.file} holds no lines, only places or links to other files")
    found = match_circuits(circuits, containers, lines, args.folder, fixes.get("circuits"), fixes.get("exclude", ()))

    routes, sources, written, missing = {}, {}, [], []
    for cid, c in sorted(circuits.items()):
        label = f'{cid}  {c["siteA"]} - {c["siteZ"]}'
        try:
            a, z = sites.get(c["siteA"]), sites.get(c["siteZ"])
            if not a or not z:
                raise Rejected("a site has no coordinates in net3d")
            if cid not in found:
                raise Rejected("no folder name holds this circuit ID")
            match = found[cid]
            routes[cid], sources[cid] = build_route(
                [line.points for line in match.lines], a, z,
                gap_km=fixes.get("gap_km", {}).get(cid, GAP_KM), end_km=fixes.get("end_km", {}).get(cid, END_KM),
                ambiguous=bool(match.also))
        except Rejected as why:
            missing.append(f"{label}: {why}")
            continue
        km = sum(haversine_km(p, q) for p, q in zip(routes[cid], routes[cid][1:]))
        others = f"  CHECK: {len(match.also)} more folders match equally well" if match.also else ""
        written.append(f'{label}  {km:.0f} km, {km / max(haversine_km(a, z), 0.001):.1f} x direct  [{" / ".join(path_names(containers, match.container))}]{others}')

    used = {id(line) for match in found.values() for line in match.lines}
    spare = sorted({" / ".join(path_names(containers, containers[line.path[-1]].parent if len(line.path) > 1 else line.path[-1]))
                    for line in lines if line.path and id(line) not in used})
    for title, rows in ((f"ROUTES ({len(written)})", written), (f"CIRCUITS WITHOUT A ROUTE ({len(missing)})", missing),
                        (f"FOLDERS NO CIRCUIT USES ({len(spare)})", spare)):
        print(title, *(f"  {row}" for row in rows[:MAX_LISTED]), sep="\n")
        if len(rows) > MAX_LISTED:
            print(f"  ... and {len(rows) - MAX_LISTED} more")
    if not routes:
        raise SystemExit(f"No route found, {args.out} is not written.")
    with open(args.out, "w") as f:
        json.dump({"routes": routes, "sources": sources}, f, separators=(",", ":"))
    print(f"{len(routes)} routes written to {args.out}. Restart net3d to load them.")


if __name__ == "__main__":
    main()
