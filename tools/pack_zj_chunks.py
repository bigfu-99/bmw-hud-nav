#!/usr/bin/env python3
"""Merge 0.05° JSON tiles into 0.25° gzip chunks with integer delta coords.

Keeps every unique road (191,037). Output is data/roads/chunks/c_*.json.gz
plus a compact data/roads/index.json. The original tiles/ tree is left in
place as a rebuild input and is not packed into the OAP tgz.
"""
from __future__ import annotations

import gzip
import json
import math
import shutil
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROADS = ROOT / "data" / "roads"
TILES = ROADS / "tiles"
CHUNKS = ROADS / "chunks"
INDEX = ROADS / "index.json"
INDEX_BAK = ROADS / "index.v1.json"

SCALE = 100000
GRID = 0.05
CHUNK = 0.25
CLASS_CODE = {
    "motorway": "mw",
    "motorway_link": "ml",
    "trunk": "tr",
    "trunk_link": "tl",
    "primary": "pr",
    "primary_link": "pl",
    "secondary": "se",
    "secondary_link": "sl",
    "tertiary": "te",
    "tertiary_link": "el",
    "residential": "re",
    "unclassified": "un",
    "service": "sv",
    "living_street": "lv",
    "ramp": "rp",
    "roundabout": "ra",
    "trunk_roundabout": "tra",
}


def encode_delta(pts):
    if not pts:
        return []
    lon0 = int(round(pts[0][0] * SCALE))
    lat0 = int(round(pts[0][1] * SCALE))
    flat = [lon0, lat0]
    plon, plat = lon0, lat0
    for p in pts[1:]:
        lon = int(round(p[0] * SCALE))
        lat = int(round(p[1] * SCALE))
        flat.append(lon - plon)
        flat.append(lat - plat)
        plon, plat = lon, lat
    return flat


def pack_roads(roads):
    out = []
    for r in roads:
        out.append([
            r["id"],
            CLASS_CODE.get(r.get("class") or "residential", r.get("class") or "re"),
            r.get("name") or "",
            encode_delta(r.get("pts") or []),
        ])
    return out


def main():
    if not TILES.is_dir():
        print("missing", TILES, file=sys.stderr)
        return 1
    if INDEX.exists() and not INDEX_BAK.exists():
        shutil.copy2(INDEX, INDEX_BAK)

    old = json.loads(INDEX.read_text()) if INDEX.exists() else {}
    chunks = defaultdict(dict)
    meta = {}

    files = sorted(TILES.glob("t_*.json"))
    if not files:
        print("no tiles", file=sys.stderr)
        return 1
    for f in files:
        data = json.loads(f.read_text())
        tid = data.get("id") or f.stem[2:]
        parts = tid.split("_")
        ilat, ilon = int(parts[0]), int(parts[1])
        min_lat = ilat * GRID
        min_lon = ilon * GRID
        ck = (int(math.floor((min_lat + 1e-12) / CHUNK)), int(math.floor((min_lon + 1e-12) / CHUNK)))
        rec = meta.setdefault(
            ck,
            {
                "n_src": 0,
                "minLat": min_lat,
                "maxLat": min_lat + GRID,
                "minLon": min_lon,
                "maxLon": min_lon + GRID,
            },
        )
        rec["n_src"] += 1
        rec["minLat"] = min(rec["minLat"], min_lat)
        rec["minLon"] = min(rec["minLon"], min_lon)
        rec["maxLat"] = max(rec["maxLat"], min_lat + GRID)
        rec["maxLon"] = max(rec["maxLon"], min_lon + GRID)
        bucket = chunks[ck]
        for road in data.get("roads") or []:
            rid = road.get("id")
            if not rid or not road.get("pts"):
                continue
            prev = bucket.get(rid)
            if prev is None or len(road["pts"]) > len(prev.get("pts") or []):
                bucket[rid] = road

    if CHUNKS.exists():
        shutil.rmtree(CHUNKS)
    CHUNKS.mkdir(parents=True)

    unique_all = set()
    chunk_index = {}
    logical = 0
    gz_total = 0
    block = 4096
    du = 0

    for ck in sorted(chunks):
        roads = [chunks[ck][k] for k in sorted(chunks[ck])]
        for r in roads:
            unique_all.add(r["id"])
        cid = "%d_%d" % ck
        rel = "chunks/c_%s.json.gz" % cid
        payload = {
            "v": 2,
            "kind": "chunk",
            "crs": "GCJ-02",
            "s": SCALE,
            "c": CHUNK,
            "g": GRID,
            "id": cid,
            "r": pack_roads(roads),
        }
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        gz = gzip.compress(raw, compresslevel=9, mtime=0)
        dest = ROADS / rel
        dest.write_bytes(gz)
        logical += len(gz)
        gz_total += 1
        du += ((len(gz) + block - 1) // block) * block
        m = meta[ck]
        chunk_index[cid] = {
            "file": rel,
            "n": len(roads),
            "minLat": round(m["minLat"], 6),
            "maxLat": round(m["maxLat"], 6),
            "minLon": round(m["minLon"], 6),
            "maxLon": round(m["maxLon"], 6),
        }

    index = {
        "version": 2,
        "kind": "tile-index",
        "crs": "GCJ-02",
        "cell": GRID,
        "chunk": CHUNK,
        "scale": SCALE,
        "encoding": "delta-int-gzip",
        "name": old.get("name") or "zhejiang-jiaxing-hangzhou-plus-province",
        "roads": len(unique_all),
        "tileCount": len(files),
        "chunkCount": len(chunk_index),
        "chunks": chunk_index,
        "builtAt": "2026-11-28",
        "policy": old.get("policy"),
        "source": old.get("source") or "OSM Zhejiang extract, packed as 0.25° gzip chunks",
        "coverage": old.get("coverage"),
    }
    INDEX.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    index_size = INDEX.stat().st_size
    index_du = ((index_size + block - 1) // block) * block

    print("unique roads", len(unique_all), "source tiles", len(files), "chunks", len(chunk_index))
    print("chunks logical", logical, "bytes, 4k-du", du)
    print("index.json", index_size, "4k-du", index_du)
    print("chunks+index 4k-du MB", (du + index_du) / 1048576)
    if len(unique_all) != 191037 and old.get("roads") and len(unique_all) != old["roads"]:
        print("WARNING: unique road count changed", len(unique_all), "expected", old.get("roads"))
        return 1
    if len(unique_all) < 190000:
        print("WARNING: too few unique roads", len(unique_all))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
