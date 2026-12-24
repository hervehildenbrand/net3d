#!/usr/bin/env python3
"""Write a KMZ with made-up cable paths for the showcase's circuits.

    python3 showcase/routes/demo_kmz.py --net3d http://localhost:3001 --out demo.kmz

The network is invented and drawn by hand: plausible landing stations, sea lanes and land corridors,
no operator's real cable. Each circuit takes a short way through it. scripts/kmz-routes turns the file
into map routes, as it does with a carrier's. Needs Python 3.9+, no packages. See showcase/README.md.
"""
from __future__ import annotations

import argparse
import hashlib
import heapq
import io
import json
import math
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path
from xml.sax.saxutils import escape

SEEDED = json.loads((Path(__file__).parent.parent / "seed" / "data" / "datacenters.json").read_text())
SITES = {dc["code"]: (dc["latitude"], dc["longitude"]) for dc in SEEDED}
STATIONS = {  # landing stations and junction cities, latitude first
    "Hillsboro": (45.52, -122.99), "PacificCity": (45.20, -123.96), "Sacramento": (38.58, -121.49), "Reno": (39.53, -119.81), "SaltLake": (40.76, -111.89),
    "Cheyenne": (41.14, -104.82), "Omaha": (41.26, -95.93), "Cleveland": (41.50, -81.69), "Buffalo": (42.89, -78.88), "Albany": (42.65, -73.75),
    "Philadelphia": (39.95, -75.17), "Pittsburgh": (40.44, -79.99), "Richmond": (37.54, -77.44), "VirginiaBeach": (36.80, -75.98), "Charlotte": (35.23, -80.84),
    "Atlanta": (33.75, -84.39), "Jacksonville": (30.33, -81.66), "BocaRaton": (26.35, -80.08), "Nashville": (36.16, -86.78), "Indianapolis": (39.77, -86.16),
    "StLouis": (38.63, -90.20), "KansasCity": (39.10, -94.58), "Memphis": (35.15, -90.05), "Houston": (29.76, -95.37), "NewOrleans": (29.95, -90.07),
    "Tallahassee": (30.44, -84.28), "ElPaso": (31.76, -106.49), "Phoenix": (33.45, -112.07), "LasVegas": (36.17, -115.14), "Fresno": (36.74, -119.79),
    "GroverBeach": (35.12, -120.63), "Denver": (39.74, -104.99), "Albuquerque": (35.08, -106.65), "OklahomaCity": (35.47, -97.52), "Shirley": (40.76, -72.87),
    "Bude": (50.83, -4.55), "Bristol": (51.45, -2.59), "Lowestoft": (52.47, 1.75), "Dover": (51.13, 1.31), "Calais": (50.95, 1.86), "Lille": (50.63, 3.06),
    "Brussels": (50.85, 4.35), "Zandvoort": (52.37, 4.54), "Cologne": (50.94, 6.96), "Strasbourg": (48.57, 7.75), "Reims": (49.26, 4.03), "Lyon": (45.76, 4.84),
    "Marseille": (43.30, 5.37), "Tours": (47.39, 0.69), "Bordeaux": (44.84, -0.58), "SaintHilaire": (46.72, -1.94), "Bilbao": (43.38, -3.01), "Madrid": (40.42, -3.70),
    "Sines": (37.96, -8.87), "Badajoz": (38.88, -6.97), "Alexandria": (31.20, 29.92), "Cairo": (30.04, 31.24), "Suez": (29.95, 32.57), "Fujairah": (25.13, 56.35),
    "Mumbai": (19.08, 72.85), "Songkhla": (7.20, 100.60), "Busan": (35.10, 129.05), "Daegu": (35.87, 128.60), "Daejeon": (36.35, 127.38), "Kitakyushu": (33.90, 130.93),
    "Hiroshima": (34.39, 132.46), "Osaka": (34.69, 135.50), "Nagoya": (35.18, 136.91), "Chikura": (34.95, 139.96), "Shima": (34.33, 136.87), "Guam": (13.48, 144.79),
    "Oahu": (21.45, -158.20), "Suva": (-18.14, 178.44), "Canberra": (-35.28, 149.13), "Albury": (-36.08, 146.92), "Adelaide": (-34.93, 138.60), "PortAugusta": (-32.49, 137.77),
    "Ceduna": (-32.13, 133.67), "Eucla": (-31.68, 128.88), "Norseman": (-32.20, 121.78), "Perth": (-31.95, 115.86), "Mtunzini": (-28.95, 31.76),
    "Bloemfontein": (-29.12, 26.22), "BeaufortWest": (-32.36, 22.58), "Melkbosstrand": (-33.72, 18.44), "Mombasa": (-4.05, 39.68),
    "Fortaleza": (-3.72, -38.54), "PraiaGrande": (-24.01, -46.41),
}
PLACES = {**STATIONS, **SITES}

LAND, SEA = "land", "sea"
CORRIDORS = [  # name, kind, from, points on the way, to
    # North America
    ("Bay loop", LAND, "SJC1", [(37.8, -121.9)], "Sacramento"),
    ("Overland west", LAND, "Sacramento", [(39.3, -120.3)], "Reno"),
    ("Overland basin", LAND, "Reno", [(40.8, -117.7), (40.75, -114.0)], "SaltLake"),
    ("Overland divide", LAND, "SaltLake", [(41.4, -109.2), (41.75, -107.2)], "Cheyenne"),
    ("Platte", LAND, "Cheyenne", [(41.1, -102.0), (40.8, -99.0)], "Omaha"),
    ("Prairie", LAND, "Omaha", [(41.65, -93.5), (41.5, -90.5)], "ORD1"),
    ("Cascade", LAND, "Hillsboro", [(44.05, -123.0), (42.35, -122.8), (40.6, -122.4)], "Sacramento"),
    ("Coast stub", LAND, "PacificCity", [], "Hillsboro"),
    ("Columbia", LAND, "Hillsboro", [(45.7, -121.5), (45.6, -118.8), (43.6, -116.2), (42.6, -114.4)], "SaltLake"),
    ("Valley", LAND, "SJC1", [(37.0, -120.9)], "Fresno"),
    ("Grapevine", LAND, "Fresno", [(35.4, -119.0), (34.8, -118.8)], "LAX1"),
    ("Coast route", LAND, "SJC1", [(36.7, -121.6), (35.7, -120.7)], "GroverBeach"),
    ("Central coast", LAND, "GroverBeach", [(34.6, -120.2), (34.3, -119.2)], "LAX1"),
    ("Mojave", LAND, "LAX1", [(34.5, -117.3), (35.3, -116.0)], "LasVegas"),
    ("Virgin river", LAND, "LasVegas", [(37.1, -113.6), (38.7, -112.6)], "SaltLake"),
    ("Desert", LAND, "LAX1", [(33.9, -117.4), (33.7, -115.4)], "Phoenix"),
    ("Sunset", LAND, "Phoenix", [(32.2, -110.9), (32.3, -108.7)], "ElPaso"),
    ("Permian", LAND, "ElPaso", [(31.4, -103.5), (32.4, -99.8)], "DFW1"),
    ("Rio Grande", LAND, "Phoenix", [(35.1, -111.6), (35.5, -108.7)], "Albuquerque"),
    ("Panhandle", LAND, "Albuquerque", [(35.2, -101.8), (33.9, -98.5)], "DFW1"),
    ("Front range", LAND, "Denver", [(37.2, -104.5)], "Albuquerque"),
    ("Laramie", LAND, "Cheyenne", [], "Denver"),
    ("High plains", LAND, "Denver", [(39.3, -101.7), (38.9, -97.6)], "KansasCity"),
    ("Flint hills", LAND, "KansasCity", [(37.7, -97.3)], "OklahomaCity"),
    ("Red river", LAND, "OklahomaCity", [], "DFW1"),
    ("Missouri", LAND, "KansasCity", [(38.9, -92.3)], "StLouis"),
    ("Illinois", LAND, "StLouis", [(39.8, -89.6)], "ORD1"),
    ("Ozark", LAND, "StLouis", [(36.9, -89.6)], "Memphis"),
    ("Arkansas", LAND, "DFW1", [(33.4, -94.0), (34.7, -92.3)], "Memphis"),
    ("Tennessee", LAND, "Memphis", [], "Nashville"),
    ("Cumberland", LAND, "Nashville", [(35.05, -85.3)], "Atlanta"),
    ("Piedmont", LAND, "Atlanta", [(34.85, -82.4)], "Charlotte"),
    ("Carolina", LAND, "Charlotte", [(36.0, -79.0)], "Richmond"),
    ("Potomac", LAND, "Richmond", [(38.3, -77.5)], "IAD1"),
    ("Tidewater", LAND, "Richmond", [(37.25, -76.75), (36.85, -76.3)], "VirginiaBeach"),
    ("Chesapeake", LAND, "IAD1", [(39.29, -76.6)], "Philadelphia"),
    ("Jersey", LAND, "Philadelphia", [(40.3, -74.6)], "NYC1"),
    ("Long Island", LAND, "NYC1", [(40.75, -73.5)], "Shirley"),
    ("Allegheny", LAND, "IAD1", [(39.6, -78.8)], "Pittsburgh"),
    ("Ohio", LAND, "Pittsburgh", [], "Cleveland"),
    ("Lake shore", LAND, "Cleveland", [(41.65, -83.5), (41.65, -86.2)], "ORD1"),
    ("Erie", LAND, "Cleveland", [(42.1, -80.1)], "Buffalo"),
    ("Mohawk", LAND, "Buffalo", [(43.05, -76.1)], "Albany"),
    ("Hudson", LAND, "Albany", [(41.7, -73.9)], "NYC1"),
    ("Hoosier", LAND, "ORD1", [], "Indianapolis"),
    ("Bluegrass", LAND, "Indianapolis", [(38.25, -85.7)], "Nashville"),
    ("Keystone", LAND, "Pittsburgh", [(40.3, -76.9)], "Philadelphia"),
    ("Georgia", LAND, "Atlanta", [(32.8, -83.6)], "Jacksonville"),
    ("Florida coast", LAND, "Jacksonville", [(29.2, -81.2), (28.4, -80.9), (27.5, -80.5)], "BocaRaton"),
    ("Miami stub", LAND, "BocaRaton", [], "MIA1"),
    ("Gulf", LAND, "Houston", [(30.1, -93.2), (30.4, -91.2)], "NewOrleans"),
    ("Panhandle east", LAND, "NewOrleans", [(30.45, -89.1), (30.75, -88.1), (30.75, -86.0)], "Tallahassee"),
    ("Big Bend", LAND, "Tallahassee", [], "Jacksonville"),
    ("Trinity", LAND, "DFW1", [(31.5, -96.6)], "Houston"),
    ("Coastal plain", LAND, "Jacksonville", [(32.1, -81.3), (34.2, -79.8), (35.6, -78.0)], "Richmond"),
    # Europe
    ("Cornwall", LAND, "Bude", [(50.75, -3.6)], "Bristol"),
    ("Great West", LAND, "Bristol", [(51.5, -1.6)], "LHR1"),
    ("East Anglia", LAND, "LHR1", [(51.9, 0.9)], "Lowestoft"),
    ("Kent", LAND, "LHR1", [(51.3, 0.6)], "Dover"),
    ("North Sea", SEA, "Lowestoft", [(52.55, 2.6), (52.5, 3.6)], "Zandvoort"),
    ("Haarlem", LAND, "Zandvoort", [], "AMS1"),
    ("Channel", SEA, "Dover", [], "Calais"),
    ("Flanders", LAND, "Calais", [], "Lille"),
    ("Picardy", LAND, "Lille", [(49.7, 2.8)], "PAR1"),
    ("Hainaut", LAND, "Lille", [], "Brussels"),
    ("Rhine delta", LAND, "AMS1", [(51.9, 4.5)], "Brussels"),
    ("Ruhr", LAND, "AMS1", [(52.0, 5.9), (51.4, 6.7)], "Cologne"),
    ("Meuse", LAND, "Brussels", [(50.65, 5.6)], "Cologne"),
    ("Rhine", LAND, "Cologne", [(50.35, 7.6)], "FRA1"),
    ("Upper Rhine", LAND, "FRA1", [(49.0, 8.4)], "Strasbourg"),
    ("Champagne", LAND, "PAR1", [], "Reims"),
    ("Lorraine", LAND, "Reims", [(49.1, 6.2)], "Strasbourg"),
    ("Alsace", LAND, "Strasbourg", [(47.6, 7.0), (46.3, 4.9)], "Lyon"),
    ("Burgundy", LAND, "PAR1", [(47.8, 3.6), (47.0, 4.8)], "Lyon"),
    ("Rhone", LAND, "Lyon", [(44.9, 4.9), (43.95, 4.8)], "Marseille"),
    ("Loire", LAND, "PAR1", [(47.9, 1.9)], "Tours"),
    ("Aquitaine", LAND, "Tours", [(46.6, 0.3)], "Bordeaux"),
    ("Vendee", LAND, "Tours", [(47.2, -1.5)], "SaintHilaire"),
    ("Basque", LAND, "Bordeaux", [(43.6, -1.3), (43.27, -1.95), (43.2, -2.6)], "Bilbao"),
    ("Castile", LAND, "Bilbao", [(42.3, -3.7)], "Madrid"),
    ("Extremadura", LAND, "Madrid", [(39.9, -5.5)], "Badajoz"),
    ("Alentejo", LAND, "Badajoz", [(38.5, -7.9)], "Sines"),
    # Atlantic
    ("Atlantic North", SEA, "Shirley", [(40.1, -69.5), (41.8, -58), (45.5, -43), (49, -27), (50.4, -13), (50.5, -6.8)], "Bude"),
    ("Atlantic Celtic", SEA, "Shirley", [(39.6, -69.5), (40.5, -58), (44, -41), (47.2, -24), (47.4, -9)], "SaintHilaire"),
    ("Atlantic Channel", SEA, "VirginiaBeach", [(37.9, -70), (41, -56), (44.6, -40), (48, -24), (49.7, -11), (50.2, -6.6)], "Bude"),
    ("Atlantic Central", SEA, "VirginiaBeach", [(37.2, -71), (39.3, -57), (43.2, -38), (46, -20), (46.6, -7)], "SaintHilaire"),
    ("Atlantic Iberia", SEA, "VirginiaBeach", [(36.6, -70), (38.2, -55), (41.3, -36), (44.2, -17), (44.2, -6)], "Bilbao"),
    ("Atlantic South", SEA, "BocaRaton", [(27.7, -78.7), (29.5, -70), (32, -54), (34, -36.5), (35.2, -20), (37, -11)], "Sines"),
    ("Biscay", SEA, "Bude", [(50.0, -6.6), (48.2, -6.6), (45.8, -5)], "Bilbao"),
    ("Equator", SEA, "Fortaleza", [(-2.9, -37.6), (4, -32.5), (13, -27.5), (24, -22.5), (32, -15.5), (36.5, -10.8)], "Sines"),
    ("Americas East", SEA, "BocaRaton", [(27.6, -78.8), (27.3, -74.5), (22.5, -65.5), (16.5, -57), (8, -49.5), (1.8, -43)], "Fortaleza"),
    ("Brazil coast", SEA, "Fortaleza", [(-3.3, -37.3), (-5.2, -34.4), (-10, -34.6), (-17.5, -37), (-23.4, -40.6), (-24.6, -44.6)], "PraiaGrande"),
    ("Serra do Mar", LAND, "PraiaGrande", [], "GRU1"),
    ("Americas Direct", SEA, "VirginiaBeach", [(36, -73.5), (29, -64), (15, -52.5), (4, -42), (-2.7, -37.6)], "Fortaleza"),
    ("South Atlantic", SEA, "Fortaleza", [(-4, -35.5), (-10, -24), (-20, -7), (-29, 9)], "Melkbosstrand"),
    ("Cape Santos", SEA, "PraiaGrande", [(-25.5, -43), (-30, -28), (-33.5, -8), (-34, 8)], "Melkbosstrand"),
    ("West Africa", SEA, "Melkbosstrand", [(-31, 14.5), (-20, 8), (-8, 3.5), (1, -3), (3.4, -9), (8, -15.5), (14.5, -19), (21, -19.2), (27.5, -19.8), (33.5, -14)], "Sines"),
    # Mediterranean to Asia
    ("Mediterranean", SEA, "Marseille", [(42.6, 5.7), (40.2, 6.8), (38.2, 8.0), (37.75, 9.8), (37.4, 11.2), (36.4, 12.3), (35.3, 14.3), (34.2, 20), (32.9, 26), (31.6, 29.4)], "Alexandria"),
    ("Delta", LAND, "Alexandria", [(30.8, 30.9)], "Cairo"),
    ("Canal", LAND, "Cairo", [], "Suez"),
    ("Red Sea West", SEA, "Suez", [(29.2, 32.7), (28.2, 33.5), (27.2, 34.4), (23.6, 36.2), (19.6, 38.2), (15.7, 40.7), (13.7, 42.6), (12.5, 43.4), (12.1, 45.2), (13.6, 51.5), (16.5, 56.5), (20.2, 60.2), (23, 60.9), (24.7, 58.3)], "Fujairah"),
    ("Red Sea", SEA, "Suez", [(29.3, 32.65), (28.3, 33.4), (27.4, 34.3), (24, 36.5), (20, 38.6), (16, 40.9), (13.8, 42.7), (12.55, 43.35), (11.9, 45), (12.9, 49.5), (14.8, 54.5), (18.6, 59), (22.5, 60.6), (24.6, 58.4)], "Fujairah"),
    ("Hajar", LAND, "Fujairah", [(25.3, 55.9)], "DXB1"),
    ("Arabian Sea", SEA, "Fujairah", [(24.8, 57.8), (23, 62.5), (20, 69.5)], "Mumbai"),
    ("Lakshadweep", SEA, "Mumbai", [(17.5, 71), (11, 73.8), (6.8, 77.3), (5.3, 80.6), (5.9, 88), (6.1, 94.6), (5.8, 97.8), (3.9, 99.9), (2.55, 101.4), (1.55, 102.7), (1.15, 103.55)], "SIN1"),
    ("Indian Ocean Express", SEA, "Fujairah", [(24.4, 58.8), (21.5, 61.5), (12, 68.5), (5, 78), (5.2, 88), (6.2, 94.6), (5.6, 97.9), (3.7, 100.0), (2.4, 101.5), (1.45, 102.8), (1.12, 103.6)], "SIN1"),
    # Asia
    ("South China Sea", SEA, "SIN1", [(1.28, 104.12), (1.45, 104.55), (3.5, 105.6), (7.5, 109.6), (13, 111.9), (18.5, 113.6), (21.8, 114.35)], "HKG1"),
    ("Luzon", SEA, "HKG1", [(21.7, 114.9), (20.9, 118), (20.9, 120.9), (22.2, 123), (24.7, 127.2), (28.2, 132.8), (32.4, 137.8), (34.4, 140.1)], "Chikura"),
    ("East China Sea", SEA, "HKG1", [(21.8, 115.2), (21, 119.6), (21.6, 121.8), (24.8, 123.0), (28.7, 125.2), (32.2, 127.4), (34.0, 128.7)], "Busan"),
    ("Philippine Sea", SEA, "SIN1", [(1.28, 104.12), (1.45, 104.6), (4.2, 106.5), (9.5, 111.2), (15, 115.5), (19.7, 119.6), (20.7, 121.9), (25, 128.5), (30, 135), (33.7, 139.2)], "Chikura"),
    ("Boso", LAND, "Chikura", [(35.45, 140.1)], "NRT1"),
    ("Tokaido", LAND, "NRT1", [(35.2, 138.8)], "Nagoya"),
    ("Kinki", LAND, "Nagoya", [], "Osaka"),
    ("Sanyo", LAND, "Osaka", [(34.7, 133.9)], "Hiroshima"),
    ("Kanmon", LAND, "Hiroshima", [(34.05, 131.6)], "Kitakyushu"),
    ("Tsushima", SEA, "Kitakyushu", [(34.2, 130.3)], "Busan"),
    ("Gyeongbu south", LAND, "Busan", [], "Daegu"),
    ("Gyeongbu mid", LAND, "Daegu", [], "Daejeon"),
    ("Gyeongbu north", LAND, "Daejeon", [], "ICN1"),
    # Pacific
    ("Pacific North", SEA, "Chikura", [(35.3, 141.5), (38.5, 149), (43.5, 161), (47.2, 175), (48.6, -171), (48.8, -155), (47.6, -138), (45.7, -127)], "PacificCity"),
    ("Pacific South", SEA, "Chikura", [(34.1, 141.6), (33.6, 150), (35.6, 165), (36.9, 180), (37.2, -165), (36.6, -148), (34.9, -131), (34.6, -122.6)], "GroverBeach"),
    ("Pacific Central", SEA, "Chikura", [(34.6, 141.5), (36, 150), (39, 165), (40.7, 180), (40.6, -165), (39.2, -148), (36.8, -131), (35.2, -122.5)], "GroverBeach"),
    ("Marianas", SEA, "Chikura", [(33.5, 141), (27, 142.8), (20, 145.8)], "Guam"),
    ("Micronesia", SEA, "Guam", [(14.2, 150), (17.5, 168), (20.5, -175), (21.3, -162)], "Oahu"),
    ("Pacific East", SEA, "Oahu", [(21.75, -158.5), (22.2, -157.6), (24.8, -149), (30, -136), (34, -124)], "GroverBeach"),
    ("Southern Cross North", SEA, "Suva", [(-18.6, 177.6), (-16.2, 176.4), (-9, -178.5), (3, -169), (15, -161.5)], "Oahu"),
    ("Southern Cross West", SEA, "SYD1", [(-33.7, 153), (-31.5, 160), (-26, 169.5), (-20, 176)], "Suva"),
    ("Coral Sea", SEA, "SYD1", [(-33.2, 153.2), (-27, 157), (-17, 161), (-9.8, 163.9), (-3, 161.5), (5, 153), (11, 146.3)], "Guam"),
    ("Hume north", LAND, "SYD1", [(-34.7, 149.8)], "Canberra"),
    ("Hume", LAND, "Canberra", [], "Albury"),
    ("Hume south", LAND, "Albury", [(-36.75, 145.6)], "MEL1"),
    ("Wimmera", LAND, "MEL1", [(-37.5, 143.8), (-36.3, 140.9)], "Adelaide"),
    ("Gulf SA", LAND, "Adelaide", [], "PortAugusta"),
    ("Eyre", LAND, "PortAugusta", [(-32.5, 135.5)], "Ceduna"),
    ("Bight", LAND, "Ceduna", [(-31.45, 131)], "Eucla"),
    ("Nullarbor", LAND, "Eucla", [(-32.1, 125.7)], "Norseman"),
    ("Goldfields", LAND, "Norseman", [(-31.2, 119.3)], "Perth"),
    ("Sunda", SEA, "Perth", [(-31, 113.8), (-24, 109.8), (-14, 105.9), (-8.2, 104.4), (-6.35, 104.95), (-5.75, 105.95), (-4.6, 106.9), (-2.4, 107.3), (-0.3, 106.0), (1.05, 105.25), (1.5, 104.65), (1.28, 104.12)], "SIN1"),
    ("Oman Australia", SEA, "Perth", [(-31, 113), (-23, 102), (-10, 85), (2, 72), (14, 63.5), (22, 61), (24.6, 58.4)], "Fujairah"),
    # Africa
    ("Karoo", LAND, "Melkbosstrand", [(-33.6, 19.4)], "BeaufortWest"),
    ("Free State", LAND, "BeaufortWest", [(-30.7, 25.1)], "Bloemfontein"),
    ("Vaal", LAND, "Bloemfontein", [(-27.7, 27.2)], "JNB1"),
    ("Drakensberg", LAND, "JNB1", [(-27.8, 29.9)], "Mtunzini"),
    ("East Africa", SEA, "Mtunzini", [(-28, 34), (-23.5, 38.3), (-17, 41.5), (-11, 41.8), (-6, 41)], "Mombasa"),
    ("Horn", SEA, "Mombasa", [(-3.5, 42.5), (3, 49.5), (9, 53), (12.5, 56), (18, 58.8), (22.5, 60.8), (24.6, 58.4)], "Fujairah"),
    ("Mascarene", SEA, "Mtunzini", [(-29.5, 35), (-28.5, 46), (-23.8, 58.8), (-14, 72), (-3, 84), (4.8, 92.5), (6.3, 95.2), (5.5, 98), (3.6, 100.1), (2.3, 101.6), (1.4, 102.9), (1.1, 103.65)], "SIN1"),
]
KIND = {name: kind for name, kind, *_ in CORRIDORS}


def chance(*key) -> float:
    """A number in [0, 1) that is always the same for the same key."""
    return int.from_bytes(hashlib.sha256("|".join(map(str, key)).encode()).digest()[:6], "big") / 2**48


def km(p, q) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (*p, *q))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(min(1, h)))


def smooth(points: list, step_km: float) -> list:
    """A Catmull-Rom curve through the points."""
    p = [points[0], *points, points[-1]]
    out = []
    for a, b, c, d in zip(p, p[1:], p[2:], p[3:]):
        steps = max(1, round(km(b, c) / step_km))
        for t in (n / steps for n in range(steps)):
            out.append(tuple(
                0.5 * (2 * b[i] + (c[i] - a[i]) * t + (2 * a[i] - 5 * b[i] + 4 * c[i] - d[i]) * t**2
                       + (3 * b[i] - a[i] - 3 * c[i] + d[i]) * t**3)
                for i in (0, 1)))
    return [*out, points[-1]]


def roughen(points: list, seed: str, bend: float, shortest_km: float) -> list:
    """Halve the pieces and push each middle sideways: the small bends of a surveyed line."""
    for depth in range(8):
        if max(map(km, points, points[1:])) <= shortest_km:
            break
        out = [points[0]]
        for n, (a, b) in enumerate(zip(points, points[1:])):
            if km(a, b) > shortest_km:
                push = (chance(seed, depth, n) - 0.5) * 2 * bend
                squeeze = math.cos(math.radians(a[0]))  # a degree of longitude is shorter than one of latitude
                out.append(((a[0] + b[0]) / 2 + (b[1] - a[1]) * squeeze * push, (a[1] + b[1]) / 2 - (b[0] - a[0]) / squeeze * push))
            out.append(b)
        points = out
    return points


def corridor(name: str) -> list:
    """The drawn line of one corridor, (latitude, longitude)."""
    _, kind, start, way, end = next(c for c in CORRIDORS if c[0] == name)
    points = [PLACES[start]]
    for lat, lng in [*way, PLACES[end]]:
        points.append((lat, lng + 360 * round((points[-1][1] - lng) / 360)))  # no jump at the 180° meridian
    points = roughen(smooth(points, 80), name, 0.05, 25) if kind == SEA else roughen(smooth(points, 30), name, 0.14, 6)
    return [(lat, (lng + 180) % 360 - 180) for lat, lng in points]


def pick_paths(circuits: list) -> dict:
    """Circuit ID -> corridor names from site A to site Z. None where the network does not reach a site."""
    length = {c[0]: sum(map(km, line, line[1:])) for c in CORRIDORS for line in [corridor(c[0])]}
    ways = defaultdict(list)
    for name, _, start, _, end in CORRIDORS:
        ways[start].append((end, name))
        ways[end].append((start, name))
    used: dict = defaultdict(int)
    paths = {}
    for c in sorted(circuits, key=lambda c: c["cid"]):
        carrier = c["cid"].split(f'-{c["siteA"]}-')[0]
        cost, before, heap = {c["siteA"]: 0.0}, {}, [(0.0, c["siteA"])]
        while heap:
            so_far, here = heapq.heappop(heap)
            if here == c["siteZ"]:
                break
            if so_far > cost[here]:
                continue
            for there, name in ways[here]:
                # carriers prefer different cables and avoid crowded ones, so the map does not stack them all
                total = so_far + length[name] * (1 + 0.3 * chance(carrier, name) + 0.12 * used[name])
                if total < cost.get(there, math.inf):
                    cost[there], before[there] = total, (here, name)
                    heapq.heappush(heap, (total, there))
        if c["siteZ"] not in before:
            paths[c["cid"]] = None
            continue
        names, here = [], c["siteZ"]
        while here != c["siteA"]:
            here, name = before[here]
            names.append(name)
            used[name] += 1
        paths[c["cid"]] = names[::-1]
    return paths


def flawed(cid: str, site: tuple, lines: list) -> list:
    """Real files have cuts and cables that stop short of a building: give some circuits one or the other."""
    if chance(cid, "cut") < 0.3:
        at = max(range(len(lines)), key=lambda n: len(lines[n]))
        line = lines[at]
        middle = len(line) // 2
        a, b = line[middle], line[middle + 1]
        t = min(0.5, 1.5 / km(a, b))  # leaves out 1.5 km; the converter bridges up to 2
        lines = [*lines[:at], line[:middle + 1], [(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), *line[middle + 1:]], *lines[at + 1:]]
    if chance(cid, "short") < 0.3:
        first = lines[0]
        if site == first[-1]:
            first = first[::-1]
        while len(first) > 2 and km(site, first[1]) < 20:  # the converter reaches up to 30 km
            first = first[1:]
        lines = [first[1:] if len(first) > 2 and km(site, first[1]) < 28 else first, *lines[1:]]
    return lines


def demo_kmz(circuits: list) -> tuple[bytes, list]:
    """The KMZ, and the IDs of the circuits it leaves out: one in twenty on purpose, and any the network cannot reach."""
    paths = pick_paths(circuits)
    starts = {c["cid"]: PLACES.get(c["siteA"]) for c in circuits}
    skipped = [cid for cid, names in paths.items() if names is None]
    reached = [cid for cid, names in paths.items() if names]
    skipped += sorted(reached, key=lambda cid: chance(cid, "left out"))[:len(reached) // 20]
    kml = ['<?xml version="1.0" encoding="UTF-8"?>', '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Made-up showcase cables</name>']
    for cid, names in paths.items():
        if cid in skipped:
            continue
        kml.append(f"<Folder><name>{escape(cid)}</name>")
        for line in flawed(cid, starts[cid], [corridor(name) for name in names]):
            coordinates = " ".join(f"{lng:.4f},{lat:.4f}" for lat, lng in line)
            kml.append(f"<Placemark><LineString><coordinates>{coordinates}</coordinates></LineString></Placemark>")
        kml.append("</Folder>")
    kml.append("</Document></kml>")
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:  # a fixed date keeps the file the same from run to run
        z.writestr(zipfile.ZipInfo("doc.kml"), "\n".join(kml), zipfile.ZIP_DEFLATED)
    return out.getvalue(), sorted(skipped)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--net3d", default="http://localhost:3001", help="address of the showcase's net3d (default: %(default)s)")
    ap.add_argument("--out", default="demo.kmz", help="file to write (default: %(default)s)")
    args = ap.parse_args()
    with urllib.request.urlopen(args.net3d.rstrip("/") + "/api/circuits", timeout=120) as response:
        circuits = [c for group in json.load(response) for c in group["circuits"]]
    data, skipped = demo_kmz(circuits)
    Path(args.out).write_bytes(data)
    print(f"{len(circuits) - len(skipped)} of {len(circuits)} circuits drawn in {args.out}; without a path: {', '.join(skipped) or 'none'}")


if __name__ == "__main__":
    main()
