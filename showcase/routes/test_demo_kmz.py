#!/usr/bin/env python3
"""Tests for demo_kmz.py. Standard library only: run `python3 showcase/routes/test_demo_kmz.py`."""
import io
import json
import sys
import unittest
import zipfile
from itertools import combinations
from pathlib import Path

import demo_kmz as d

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parents[1] / "scripts" / "kmz-routes"))
import kmz_routes as k  # noqa: E402  the converter that has to accept the file

# one made-up circuit between every two showcase sites
CIRCUITS = [{"cid": f"ACME-{a}-{z}-{n:03}", "siteA": a, "siteZ": z} for n, (a, z) in enumerate(combinations(sorted(d.SITES), 2))]


def inside(ring, lng, lat):
    hit = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > lat) != (y2 > lat) and lng < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            hit = not hit
    return hit


class DemoKmz(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data, cls.skipped = d.demo_kmz(CIRCUITS)
        with zipfile.ZipFile(io.BytesIO(cls.data)) as z:
            cls.containers, cls.lines = k.parse_kml(io.BytesIO(z.read("doc.kml")))
        cls.found = k.match_circuits([c["cid"] for c in CIRCUITS], cls.containers, cls.lines)
        cls.routes = {
            c["cid"]: k.build_route([line.points for line in cls.found[c["cid"]].lines], d.SITES[c["siteA"]], d.SITES[c["siteZ"]])
            for c in CIRCUITS if c["cid"] in cls.found
        }

    def test_every_site_pair_has_a_plausible_path_except_the_few_left_out(self):
        self.assertEqual({c["cid"] for c in CIRCUITS} - set(self.routes), set(self.skipped))
        self.assertEqual(len(self.skipped), len(CIRCUITS) // 20)
        for c in CIRCUITS:
            if c["cid"] in self.routes:
                points = self.routes[c["cid"]][0]
                km = sum(map(k.haversine_km, points, points[1:]))
                direct = k.haversine_km(d.SITES[c["siteA"]], d.SITES[c["siteZ"]])
                self.assertTrue(direct * 0.99 <= km <= direct * 3, f'{c["cid"]}: {km:.0f} km for {direct:.0f} km')

    def test_same_circuits_same_file(self):
        self.assertEqual(d.demo_kmz(list(reversed(CIRCUITS)))[0], self.data)

    def test_no_sea_cable_runs_inland(self):
        rings = json.loads((HERE / "inland.json").read_text())
        for name, kind, *_ in d.CORRIDORS:
            if kind == d.SEA:
                for lat, lng in d.corridor(name)[5:-5]:  # the ends come ashore
                    self.assertFalse(any(inside(ring, lng, lat) for ring in rings), f"{name} at {lat:.1f}, {lng:.1f}")

    def test_inland_areas_catch_a_cable_across_spain(self):
        rings = json.loads((HERE / "inland.json").read_text())
        self.assertTrue(any(inside(ring, -3.7, 40.4) for ring in rings))
        self.assertFalse(any(inside(ring, -30.0, 40.0) for ring in rings))

    def test_some_paths_have_the_flaws_of_real_files(self):
        kinds = [{run["kind"] for run in source["inferred"]} for _, source in self.routes.values()]
        for kind in ("gap", "site"):
            share = sum(kind in found for found in kinds) / len(kinds)
            self.assertTrue(0.1 < share < 0.6, f"{kind}: {share:.0%}")

    def test_circuits_spread_over_parallel_cables(self):
        same_pair = [{"cid": f"ACME-NYC1-LHR1-{n:03}", "siteA": "NYC1", "siteZ": "LHR1"} for n in range(12)]
        seas = {tuple(n for n in hops if d.KIND[n] == d.SEA) for hops in d.pick_paths(same_pair).values()}
        self.assertGreaterEqual(len(seas), 3)

    def test_a_site_outside_the_showcase_is_reported_not_fatal(self):
        data, skipped = d.demo_kmz([*CIRCUITS[:3], {"cid": "ACME-XXX1-AMS1-999", "siteA": "XXX1", "siteZ": "AMS1"}])
        self.assertIn("ACME-XXX1-AMS1-999", skipped)
        self.assertTrue(data)


if __name__ == "__main__":
    unittest.main()
