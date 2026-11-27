#!/usr/bin/env python3
"""Extract Zhejiang roads from a local OSM PBF, convert WGS-84 → GCJ-02
(same formulas as src/coords.js), and write data/roads/index.json + tiles.

Coverage (GCJ-02):
  - Jiaxing prefecture + Hangzhou prefecture (full boxes): tertiary+ always;
    residential/unclassified in named urban cores, and across both boxes
    when the unpacked tile budget still fits.
  - Rest of Zhejiang: motorway/trunk/primary (+ secondary if budget allows)
    and their *_link ramps, so driving to Ningbo/Shaoxing/Huzhou/Wenzhou/…
    never hits a blank net.
"""
import json, math, os, sys
from collections import defaultdict

import osmium

PI = math.pi
A = 6378245.0
EE = 0.00669342162296594323
DEG = PI / 180
TILE_CELL = 0.05
OUT_DIR = "/workspace/bmw-hud-nav/data/roads"
TILE_DIR = os.path.join(OUT_DIR, "tiles")
PBF = "/workspace/bmw-hud-nav/data/roads/_fetch_cache/zhejiang-latest.osm.pbf"

# Target unpacked size of index + tiles (leave demo.json and the rest of the
# app outside this budget). Stay well under the 50 MB head-unit cap.
TARGET_TILE_BYTES = 32 * 1024 * 1024
HARD_TILE_BYTES = 40 * 1024 * 1024

CORE = {
    "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
    "residential", "motorway_link", "trunk_link", "primary_link",
    "secondary_link", "tertiary_link",
}
METRO = {
    "motorway", "trunk", "primary", "secondary", "tertiary",
    "motorway_link", "trunk_link", "primary_link",
    "secondary_link", "tertiary_link",
}
PROVINCE_WITH_SEC = {
    "motorway", "trunk", "primary", "secondary",
    "motorway_link", "trunk_link", "primary_link", "secondary_link",
}
PROVINCE_HWY = {
    "motorway", "trunk", "primary",
    "motorway_link", "trunk_link", "primary_link",
}

def out_of_china(lat, lon):
    return lon < 72.004 or lon > 137.8347 or lat < 0.8293 or lat > 55.8271

def transform_lat(x, y):
    r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
    r += (20.0 * math.sin(6.0 * x * PI) + 20.0 * math.sin(2.0 * x * PI)) * 2.0 / 3.0
    r += (20.0 * math.sin(y * PI) + 40.0 * math.sin(y / 3.0 * PI)) * 2.0 / 3.0
    r += (160.0 * math.sin(y / 12.0 * PI) + 320.0 * math.sin(y * PI / 30.0)) * 2.0 / 3.0
    return r

def transform_lon(x, y):
    r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
    r += (20.0 * math.sin(6.0 * x * PI) + 20.0 * math.sin(2.0 * x * PI)) * 2.0 / 3.0
    r += (20.0 * math.sin(x * PI) + 40.0 * math.sin(x / 3.0 * PI)) * 2.0 / 3.0
    r += (150.0 * math.sin(x / 12.0 * PI) + 300.0 * math.sin(x / 30.0 * PI)) * 2.0 / 3.0
    return r

def delta(lat, lon):
    dLat = transform_lat(lon - 105.0, lat - 35.0)
    dLon = transform_lon(lon - 105.0, lat - 35.0)
    radLat = lat * DEG
    magic = math.sin(radLat)
    magic = 1 - EE * magic * magic
    sqrtMagic = math.sqrt(magic)
    dLat = (dLat * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI)
    dLon = (dLon * 180.0) / (A / sqrtMagic * math.cos(radLat) * PI)
    return dLat, dLon

def wgs_to_gcj(lat, lon):
    if out_of_china(lat, lon):
        return lat, lon
    dLat, dLon = delta(lat, lon)
    return lat + dLat, lon + dLon

def gcj_to_wgs(lat, lon):
    if out_of_china(lat, lon):
        return lat, lon
    wlat, wlon = lat, lon
    for _ in range(3):
        dLat, dLon = delta(wlat, wlon)
        wlat, wlon = lat - dLat, lon - dLon
    return wlat, wlon

def metres_per_deg_js(lat):
    rad = lat * DEG
    return {
        "lat": 111132.92 - 559.82 * math.cos(2 * rad) + 1.175 * math.cos(4 * rad),
        "lon": 111412.84 * math.cos(rad) - 93.5 * math.cos(3 * rad),
    }

def gcj_around_wgs(lon, lat, radius_m):
    wlat, wlon = gcj_to_wgs(lat, lon)
    m = metres_per_deg_js(wlat)
    return (wlon - radius_m / m["lon"], wlat - radius_m / m["lat"],
            wlon + radius_m / m["lon"], wlat + radius_m / m["lat"])

def gcj_box_wgs(min_lon, min_lat, max_lon, max_lat):
    # Convert all four GCJ corners so the WGS box is a safe outer bound.
    corners = [
        gcj_to_wgs(min_lat, min_lon),
        gcj_to_wgs(min_lat, max_lon),
        gcj_to_wgs(max_lat, min_lon),
        gcj_to_wgs(max_lat, max_lon),
    ]
    lats = [c[0] for c in corners]
    lons = [c[1] for c in corners]
    # small pad so the GCJ edge is never clipped
    return (min(lons) - 0.01, min(lats) - 0.01, max(lons) + 0.01, max(lats) + 0.01)

def inside(box, lon, lat):
    return box[0] <= lon <= box[2] and box[1] <= lat <= box[3]

def simplify(pts, eps):
    if len(pts) <= 2:
        return pts
    eps2 = eps * eps
    def rec(a, b):
        maxd, idx = -1, -1
        ax, ay = pts[a]; bx, by = pts[b]
        vx, vy = bx - ax, by - ay
        ab2 = vx * vx + vy * vy
        for i in range(a + 1, b):
            px, py = pts[i]
            if ab2 < 1e-20:
                d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = ((px - ax) * vx + (py - ay) * vy) / ab2
                t = 0 if t < 0 else (1 if t > 1 else t)
                dx, dy = px - (ax + vx * t), py - (ay + vy * t)
                d = dx * dx + dy * dy
            if d > maxd:
                maxd, idx = d, i
        if maxd > eps2 and idx > 0:
            left, right = rec(a, idx), rec(idx, b)
            return left[:-1] + right
        return [pts[a], pts[b]]
    return rec(0, len(pts) - 1)

# --- Regions in WGS (derived from GCJ boxes / circles) ---
# Urban cores: keep residential / unclassified.
CORES = [
    gcj_around_wgs(121.02, 30.69, 14000),   # Pinghu
    gcj_around_wgs(120.755, 30.77, 14000),  # Jiaxing Nanhu / Xiuzhou
    gcj_around_wgs(120.926, 30.831, 9000),  # Jiashan
    gcj_around_wgs(120.946, 30.526, 8000),  # Haiyan
    gcj_around_wgs(120.681, 30.526, 10000), # Haining
    gcj_around_wgs(120.565, 30.630, 10000), # Tongxiang
    gcj_around_wgs(120.16, 30.27, 16000),   # Hangzhou core / West Lake
    gcj_around_wgs(120.27, 30.18, 14000),   # Binjiang / Xiaoshan
    gcj_around_wgs(120.09, 30.42, 10000),   # Yuhang
    gcj_around_wgs(120.30, 30.42, 10000),   # Linping
    gcj_around_wgs(120.48, 30.32, 10000),   # Qiantang
    gcj_around_wgs(119.96, 30.05, 12000),   # Fuyang
    gcj_around_wgs(119.72, 30.23, 9000),    # Lin'an
]

# Full prefecture boxes (GCJ as specified).
JIAXING = gcj_box_wgs(120.30, 30.30, 121.35, 31.05)
HANGZHOU = gcj_box_wgs(119.45, 29.75, 120.75, 30.58)
ZHEJIANG = gcj_box_wgs(118.0, 27.1, 122.4, 31.2)

U = ZHEJIANG  # prefilter: whole province

def in_any(boxes, lon, lat):
    for b in boxes:
        if inside(b, lon, lat):
            return True
    return False

def in_metro(lon, lat):
    return inside(JIAXING, lon, lat) or inside(HANGZHOU, lon, lat)

# tier: 3 = urban core (may keep residential), 2 = Jiaxing/Hangzhou metro,
# 1 = rest of Zhejiang. A way gets the highest tier of any vertex.
def way_tier(pts_wgs):
    tier = 0
    for lon, lat in pts_wgs:
        if not inside(ZHEJIANG, lon, lat):
            continue
        if in_any(CORES, lon, lat):
            return 3
        if in_metro(lon, lat):
            tier = max(tier, 2)
        else:
            tier = max(tier, 1)
    return tier

def allowed_class(hw, tier, metro_residential, province_secondary):
    if tier >= 3:
        return hw in CORE
    if tier == 2:
        if metro_residential:
            return hw in CORE
        return hw in METRO
    if tier == 1:
        return hw in (PROVINCE_WITH_SEC if province_secondary else PROVINCE_HWY)
    return False

class HwyHandler(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.roads = {}  # id -> (hw, name, pts_wgs, tier)
        self.seen = 0
        self.kept = 0

    def way(self, w):
        hw = w.tags.get("highway")
        if not hw or hw not in CORE:
            return
        self.seen += 1
        pts = []
        try:
            for n in w.nodes:
                if not n.location.valid():
                    continue
                lon, lat = n.location.lon, n.location.lat
                pts.append((lon, lat))
        except osmium.InvalidLocationError:
            return
        if len(pts) < 2:
            return
        # cheap reject if the whole way is well outside the province pad
        if all(lon < U[0] - 0.05 or lon > U[2] + 0.05 or lat < U[1] - 0.05 or lat > U[3] + 0.05
               for lon, lat in pts):
            return
        tier = way_tier(pts)
        if tier == 0:
            return
        # Keep every candidate that could be needed under the most generous
        # policy; prune later against the byte budget.
        if not allowed_class(hw, tier, metro_residential=True, province_secondary=True):
            return
        name = w.tags.get("name") or w.tags.get("name:zh") or w.tags.get("ref") or ""
        self.roads[int(w.id)] = (hw, name, pts, tier)
        self.kept += 1
        if self.kept % 8000 == 0:
            print(f"  kept {self.kept} (scanned ways {self.seen})", flush=True)

def convert_and_simplify(raw_roads):
    out = []
    for wid, (hw, name, pts, tier) in raw_roads.items():
        gcj = []
        for lon, lat in pts:
            glat, glon = wgs_to_gcj(lat, lon)
            gcj.append([glon, glat])
        if hw in ("residential", "unclassified"):
            eps = 0.00006
        elif hw in ("secondary", "tertiary", "secondary_link", "tertiary_link"):
            eps = 0.00005
        else:
            eps = 0.00004
        simp = [[round(p[0], 6), round(p[1], 6)] for p in simplify(gcj, eps)]
        if len(simp) < 2:
            continue
        rec = {"id": f"osm_{wid}", "class": hw, "pts": simp, "_tier": tier}
        if name:
            rec["name"] = name
        out.append(rec)
    return out

def select_roads(all_roads, metro_residential, province_secondary):
    kept = []
    for r in all_roads:
        if allowed_class(r["class"], r["_tier"], metro_residential, province_secondary):
            kept.append(r)
    return kept

def write_tiles(roads, policy):
    tiles = defaultdict(list)
    for r in roads:
        rec = {k: v for k, v in r.items() if k != "_tier"}
        seen = set()
        for lon, lat in rec["pts"]:
            k = f"{math.floor(lat / TILE_CELL)}_{math.floor(lon / TILE_CELL)}"
            if k not in seen:
                seen.add(k)
                tiles[k].append(rec)

    os.makedirs(TILE_DIR, exist_ok=True)
    for name in os.listdir(TILE_DIR):
        if name.endswith(".json"):
            os.remove(os.path.join(TILE_DIR, name))

    index_tiles = {}
    tile_bytes = 0
    for k in sorted(tiles):
        lst = tiles[k]
        payload = {"version": 1, "crs": "GCJ-02", "cell": TILE_CELL, "id": k, "roads": lst}
        fn = f"tiles/t_{k}.json"
        path = os.path.join(OUT_DIR, fn)
        with open(path, "w") as f:
            json.dump(payload, f, separators=(",", ":"), ensure_ascii=False)
        tile_bytes += os.path.getsize(path)
        ilat, ilon = [int(x) for x in k.split("_")]
        index_tiles[k] = {
            "file": fn, "n": len(lst),
            "minLat": round(ilat * TILE_CELL, 6), "maxLat": round((ilat + 1) * TILE_CELL, 6),
            "minLon": round(ilon * TILE_CELL, 6), "maxLon": round((ilon + 1) * TILE_CELL, 6),
        }
    index = {
        "version": 1,
        "kind": "tile-index",
        "crs": "GCJ-02",
        "cell": TILE_CELL,
        "name": "zhejiang-jiaxing-hangzhou-plus-province",
        "roads": len(roads),
        "tileCount": len(index_tiles),
        "tiles": index_tiles,
        "builtAt": "2026-11-28",
        "policy": policy,
        "source": "OSM Zhejiang extract (openstreetmap.fr), WGS-84 converted to GCJ-02",
        "coverage": {
            "jiaxing": {"minLon": 120.30, "minLat": 30.30, "maxLon": 121.35, "maxLat": 31.05},
            "hangzhou": {"minLon": 119.45, "minLat": 29.75, "maxLon": 120.75, "maxLat": 30.58},
            "zhejiang": {"minLon": 118.0, "minLat": 27.1, "maxLon": 122.4, "maxLat": 31.2},
        },
    }
    ip = os.path.join(OUT_DIR, "index.json")
    with open(ip, "w") as f:
        json.dump(index, f, separators=(",", ":"), ensure_ascii=False)
    index_bytes = os.path.getsize(ip)
    return len(index_tiles), tile_bytes, index_bytes

def class_hist(roads):
    hist = defaultdict(int)
    tiers = defaultdict(int)
    for r in roads:
        hist[r["class"]] += 1
        tiers[r["_tier"]] += 1
    return dict(sorted(hist.items(), key=lambda x: -x[1])), dict(sorted(tiers.items()))

def main():
    pbf = sys.argv[1] if len(sys.argv) > 1 else PBF
    print("reading", pbf, "union WGS", U, flush=True)
    h = HwyHandler()
    h.apply_file(pbf, locations=True)
    print("raw kept", h.kept, "of", h.seen, "highway ways", flush=True)
    all_roads = convert_and_simplify(h.roads)
    print("simplified candidates", len(all_roads), flush=True)
    del h

    # Try the most generous policy first, then step down until we fit.
    policies = [
        # Full Jiaxing/Hangzhou residential overflows the 45 MB unpacked cap
        # (~44 MB tiles). Keep residential in urban cores, tertiary+ everywhere
        # in the two prefectures, and secondary+ on the rest of the province.
        {"metro_residential": False, "province_secondary": True,  "label": "core-residential + metro-tertiary + province-secondary"},
        {"metro_residential": False, "province_secondary": False, "label": "core-residential + metro-tertiary + province-primary"},
    ]
    chosen = None
    for pol in policies:
        roads = select_roads(all_roads, pol["metro_residential"], pol["province_secondary"])
        hist, tiers = class_hist(roads)
        print("policy", pol["label"], "roads", len(roads), "classes", hist, "tiers", tiers, flush=True)
        ntiles, tile_bytes, index_bytes = write_tiles(roads, pol)
        total = tile_bytes + index_bytes
        print("  wrote tiles=", ntiles, "tile_bytes=", tile_bytes,
              "index_bytes=", index_bytes, "sum=", total, flush=True)
        chosen = (pol, roads, ntiles, tile_bytes, index_bytes)
        if total <= TARGET_TILE_BYTES:
            break
        if total <= HARD_TILE_BYTES and not pol["metro_residential"]:
            # Accept a slightly larger pack if we already dropped metro residential.
            break

    pol, roads, ntiles, tile_bytes, index_bytes = chosen
    print("FINAL policy=", pol["label"], "roads=", len(roads), "tiles=", ntiles,
          "tile_bytes=", tile_bytes, "index_bytes=", index_bytes,
          "sum=", tile_bytes + index_bytes)

if __name__ == "__main__":
    main()
