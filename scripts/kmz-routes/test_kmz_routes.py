#!/usr/bin/env python3
"""Tests for kmz_routes.py. Standard library only: run `python3 scripts/kmz-routes/test_kmz_routes.py`."""
import contextlib
import io
import json
import os
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer

import kmz_routes as k

A, Z = (50.0, 8.0), (50.0, 9.0)  # two made-up sites, about 71 km apart


def line(*points, name="cable"):
    coords = " ".join(f"{lng},{lat},0" for lat, lng in points)
    return f"<Placemark><name>{name}</name><LineString><coordinates>{coords}</coordinates></LineString></Placemark>"


def folder(name, *inner):
    return f"<Folder><name>{name}</name>{''.join(inner)}</Folder>"


def kml(*inner):
    return f'<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>doc</name>{"".join(inner)}</Document></kml>'


STRAIGHT = line((50.0, 8.0), (50.02, 8.5), (50.0, 9.0))


class Files(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name

    def path(self, name):
        return os.path.join(self.dir, name)

    def kmz(self, *inner, entry="doc.kml"):
        with zipfile.ZipFile(self.path("in.kmz"), "w") as z:
            z.writestr("files/icon.png", b"x")
            z.writestr(entry, kml(*inner))
        return self.path("in.kmz")


class Parse(Files):
    def test_parse_kmzWithNestedFolders_keepsPathAndSwapsToLatLng(self):
        containers, lines = k.parse(self.kmz(folder("Net", folder("Link 1", STRAIGHT)), entry="my places.kml"))
        self.assertEqual(k.path_names(containers, lines[0].path[-1]), ["doc", "Net", "Link 1", "cable"])
        self.assertEqual(lines[0].points[1], (50.02, 8.5))

    def test_parse_plainKml_isAcceptedToo(self):
        with open(self.path("in.kml"), "w") as f:
            f.write(kml(STRAIGHT))
        self.assertEqual(len(k.parse(self.path("in.kml"))[1]), 1)

    def test_parse_polygonOutline_isALineAndBrokenPointsAreSkipped(self):
        ring = "<Placemark><name>p</name><Polygon><outerBoundaryIs><LinearRing><coordinates>8,50 8.1,50.1 bad 999,50 8.2,50</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>"
        self.assertEqual(k.parse(self.kmz(ring))[1][0].points, [(50.0, 8.0), (50.1, 8.1), (50.0, 8.2)])

    def test_parse_zipWithoutKml_saysSo(self):
        with zipfile.ZipFile(self.path("x.kmz"), "w") as z:
            z.writestr("readme.txt", "x")
        with self.assertRaisesRegex(SystemExit, "no .kml"):
            k.parse(self.path("x.kmz"))


class MatchCircuits(Files):
    def match(self, cids, *inner, **kw):
        containers, lines = k.parse(self.kmz(*inner))
        found = k.match_circuits(cids, containers, lines, **kw)
        return {cid: (containers[m.container].name, len(m.lines), len(m.also)) for cid, m in found.items()}

    def test_match_idInFolderName_ignoresCaseAndPunctuation(self):
        got = self.match(["ACME/AB-12345"], folder("Lit: acme ab 12345 (north)", STRAIGHT, STRAIGHT))
        self.assertEqual(got, {"ACME/AB-12345": ("Lit: acme ab 12345 (north)", 2, 0)})

    def test_match_siblingsSharingAPrefix_mostSpecificWins(self):
        got = self.match(["ORD-55555/W.02"], folder("ORD-55555 W.01", STRAIGHT), folder("ORD-55555/W.02", STRAIGHT))
        self.assertEqual(got["ORD-55555/W.02"][0], "ORD-55555/W.02")

    def test_match_twoEqualFolders_isAmbiguous(self):
        got = self.match(["ACME-12345"], folder("ACME-12345 old", STRAIGHT), folder("ACME-12345 new", STRAIGHT))
        self.assertEqual(got["ACME-12345"][2], 1)

    def test_match_shortId_isNeverGuessed(self):
        self.assertEqual(self.match(["C-12"], folder("Rack C-12", STRAIGHT)), {})

    def test_match_folderOption_searchesOnlyThere(self):
        inner = (folder("Mine", folder("ACME-12345", STRAIGHT)), folder("Offers", folder("ACME-12345", STRAIGHT), folder("ACME-99999", STRAIGHT)))
        got = self.match(["ACME-12345", "ACME-99999"], *inner, folders=["Mine"])
        self.assertEqual(got, {"ACME-12345": ("ACME-12345", 1, 0)})

    def test_match_overrides_pointAnywhereSkipAndExclude(self):
        inner = (folder("Mine", folder("ACME-12345", STRAIGHT)), folder("Offers", folder("North", STRAIGHT, folder("wrong", STRAIGHT))))
        got = self.match(["C-1", "ACME-12345"], *inner, folders=["Mine"], exclude=["wrong"],
                         overrides={"C-1": ["Offers", "North"], "ACME-12345": None})
        self.assertEqual(got, {"C-1": ("North", 1, 0)})


class BuildRoute(unittest.TestCase):
    def test_build_unorderedReversedPieces_runsFromAToZ(self):
        points, source = k.build_route([[(50.0, 9.0), (50.02, 8.5)], [(50.0, 8.0), (50.02, 8.5)]], A, Z)
        self.assertEqual(points, [[50.0, 8.0], [50.02, 8.5], [50.0, 9.0]])
        self.assertEqual(source, {"pointCount": 3, "ambiguous": False, "inferred": []})

    def test_build_smallGap_isBridgedAndMarked(self):
        points, source = k.build_route([[(50.0, 8.0), (50.02, 8.5)], [(50.02, 8.51), (50.0, 9.0)]], A, Z)
        self.assertEqual(source["inferred"], [{"start": 1, "end": 2, "kind": "gap"}])
        self.assertEqual(len(points), source["pointCount"])

    def test_build_wideGap_isRejectedUnlessAllowed(self):
        pieces = [[(50.0, 8.0), (50.0, 8.4)], [(50.0, 8.5), (50.0, 9.0)]]  # 7 km apart
        with self.assertRaisesRegex(k.Rejected, "do not connect"):
            k.build_route(pieces, A, Z)
        self.assertIsNotNone(k.build_route(pieces, A, Z, gap_km=10))

    def test_build_cableEndsNearTheSites_marksBothConnections(self):
        _, source = k.build_route([[(50.01, 8.01), (50.03, 8.5), (50.01, 8.99)]], A, Z)
        self.assertEqual([(r["start"], r["end"], r["kind"]) for r in source["inferred"]], [(0, 1, "site"), (3, 4, "site")])

    def test_build_cableEndsFarFromASite_isRejected(self):
        with self.assertRaisesRegex(k.Rejected, "from the site"):
            k.build_route([[(50.0, 8.0), (50.0, 8.4)]], A, Z)
        self.assertIsNotNone(k.build_route([[(50.0, 8.0), (50.0, 8.4)]], A, Z, end_km=50))

    def test_build_detourAndDirectCable_takesTheShorter(self):
        points, _ = k.build_route([[(50.0, 8.0), (50.3, 8.5), (50.0, 9.0)], [(50.0, 8.0), (49.99, 8.5), (50.0, 9.0)]], A, Z)
        self.assertIn([49.99, 8.5], points)


class FakeNet3d(BaseHTTPRequestHandler):
    token = None

    def do_GET(self):
        if self.token and self.headers.get("Authorization") != f"Bearer {self.token}":
            self.send_response(401)
            self.end_headers()
            return
        def site(name, at):
            return {"name": name, "latitude": at and at[0], "longitude": at and at[1]}
        def circuit(cid, z="BBB1"):
            return {"cid": cid, "siteA": "AAA1", "siteZ": z}
        body = {
            "/api/sites": [site("AAA1", A), site("BBB1", Z), site("CCC1", None)],
            "/api/circuits": [{"circuits": [circuit("ACME-12345"), circuit("ACME-77777"), circuit("ACME-88888", "CCC1")]}],
        }[self.path]
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def log_message(self, *_):
        pass


class CommandLine(Files):
    def setUp(self):
        super().setUp()
        server = HTTPServer(("127.0.0.1", 0), FakeNet3d)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(setattr, FakeNet3d, "token", None)
        self.url = f"http://127.0.0.1:{server.server_port}/"

    def run_cli(self, *inner, args=()):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            k.main([self.kmz(*inner), "--net3d", self.url, "--out", self.path("routes.json"), *args])
        return out.getvalue()

    def test_main_matchingFile_writesRoutesNet3dCanLoadAndReportsTheRest(self):
        report = self.run_cli(folder("ACME-12345", STRAIGHT), folder("ACME-88888", STRAIGHT), folder("Spare", STRAIGHT))
        with open(self.path("routes.json")) as f:
            data = json.load(f)
        self.assertEqual(list(data["routes"]), ["ACME-12345"])
        self.assertEqual(data["sources"]["ACME-12345"]["pointCount"], len(data["routes"]["ACME-12345"]))
        self.assertRegex(report, r"ACME-88888.*no coordinates")
        self.assertRegex(report, r"ACME-77777.*no folder")
        self.assertIn("doc / Spare", report)

    def test_main_nothingMatches_keepsTheOldFile(self):
        with open(self.path("routes.json"), "w") as f:
            f.write("old")
        with self.assertRaisesRegex(SystemExit, "No route"):
            self.run_cli(folder("Spare", STRAIGHT))
        with open(self.path("routes.json")) as f:
            self.assertEqual(f.read(), "old")

    def test_main_fileWithoutLines_saysSo(self):
        with self.assertRaisesRegex(SystemExit, "no lines"):
            self.run_cli(folder("ACME-12345"))

    def test_main_protectedNet3d_usesTheTokenFromTheEnvironment(self):
        FakeNet3d.token = "s3cret"
        with self.assertRaisesRegex(SystemExit, "NET3D_API_TOKEN"):
            self.run_cli(folder("ACME-12345", STRAIGHT))
        os.environ["NET3D_API_TOKEN"] = "s3cret"
        self.addCleanup(os.environ.pop, "NET3D_API_TOKEN")
        self.run_cli(folder("ACME-12345", STRAIGHT))

    def test_main_overridesFile_isApplied(self):
        with open(self.path("o.json"), "w") as f:
            json.dump({"circuits": {"ACME-77777": ["Spare"]}}, f)
        self.run_cli(folder("Spare", STRAIGHT), args=["--overrides", self.path("o.json")])
        with open(self.path("routes.json")) as f:
            self.assertEqual(list(json.load(f)["routes"]), ["ACME-77777"])


if __name__ == "__main__":
    unittest.main()
