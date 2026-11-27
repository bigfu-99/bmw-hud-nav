'use strict';
/**
 * Desktop tool: pull Pinghu + Hangzhou + Fuyang OSM roads (plus the
 * highway corridor that ties them together), convert WGS-84 → GCJ-02,
 * shard into 0.05° tiles and write data/roads/index.json.
 *
 *   node tools/build_zj_roads.js
 *   node tools/build_zj_roads.js --pack-only    (rebuild tiles from cache)
 */
var fs = require('fs');
var path = require('path');
var http = require('http');
var https = require('https');
var coords = require('../src/coords.js');

var ROOT = path.join(__dirname, '..');
var OUT_DIR = path.join(ROOT, 'data', 'roads');
var TILE_DIR = path.join(OUT_DIR, 'tiles');
var CACHE_DIR = path.join(OUT_DIR, '_fetch_cache');
var TILE_CELL = 0.05;

var ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
];

var URBAN = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
var ARTERIAL = 'motorway|trunk|primary|secondary|tertiary|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
var HWY = 'motorway|trunk|primary|motorway_link|trunk_link|primary_link';

function gcjAround(lon, lat, radiusM) {
    var wgs = coords.gcjToWgs(lat, lon);
    var m = coords.metresPerDeg(wgs.lat);
    var dLat = radiusM / m.lat, dLon = radiusM / m.lon;
    return { minLon: wgs.lon - dLon, minLat: wgs.lat - dLat, maxLon: wgs.lon + dLon, maxLat: wgs.lat + dLat };
}

function gcjBBox(minLon, minLat, maxLon, maxLat) {
    var a = coords.gcjToWgs(minLat, minLon);
    var b = coords.gcjToWgs(maxLat, maxLon);
    return {
        minLon: Math.min(a.lon, b.lon),
        minLat: Math.min(a.lat, b.lat),
        maxLon: Math.max(a.lon, b.lon),
        maxLat: Math.max(a.lat, b.lat),
    };
}

function corridorBoxes(waypoints, radiusM) {
    var out = [];
    var i;
    for (i = 0; i < waypoints.length - 1; i++) {
        var a = waypoints[i], b = waypoints[i + 1];
        var minLon = Math.min(a[0], b[0]);
        var minLat = Math.min(a[1], b[1]);
        var maxLon = Math.max(a[0], b[0]);
        var maxLat = Math.max(a[1], b[1]);
        var midLat = (minLat + maxLat) / 2;
        var m = coords.metresPerDeg(midLat);
        var padLat = radiusM / m.lat;
        var padLon = radiusM / m.lon;
        out.push(gcjBBox(minLon - padLon, minLat - padLat, maxLon + padLon, maxLat + padLat));
    }
    return out;
}

function splitBBox(bb, step) {
    var tiles = [];
    var lat0, lon0;
    for (lat0 = bb.minLat; lat0 < bb.maxLat - 1e-9; lat0 += step) {
        for (lon0 = bb.minLon; lon0 < bb.maxLon - 1e-9; lon0 += step) {
            tiles.push({
                minLat: lat0,
                minLon: lon0,
                maxLat: Math.min(bb.maxLat, lat0 + step),
                maxLon: Math.min(bb.maxLon, lon0 + step),
            });
        }
    }
    return tiles.length ? tiles : [bb];
}

function jobs() {
    var list = [];
    list.push({ name: 'pinghu', hw: URBAN, bb: gcjAround(121.02, 30.69, 14000), step: 0.12 });
    list.push({ name: 'fuyang', hw: URBAN, bb: gcjAround(119.96, 30.05, 12000), step: 0.12 });
    list.push({ name: 'hz-core', hw: URBAN, bb: gcjAround(120.16, 30.26, 13000), step: 0.12 });
    list.push({ name: 'hz-wide', hw: ARTERIAL, bb: gcjBBox(119.95, 30.10, 120.40, 30.45), step: 0.14 });
    var g60 = [
        [121.02, 30.69], [120.90, 30.72], [120.76, 30.77], [120.66, 30.70],
        [120.56, 30.63], [120.45, 30.52], [120.30, 30.42], [120.20, 30.35],
    ];
    var haiyan = [
        [121.02, 30.69], [120.95, 30.53], [120.85, 30.52], [120.69, 30.53],
        [120.55, 30.45], [120.40, 30.32], [120.25, 30.28],
    ];
    var fuyang = [
        [120.16, 30.26], [120.10, 30.18], [120.05, 30.12], [119.98, 30.07],
        [119.96, 30.05], [119.88, 30.04],
    ];
    var i;
    var boxes = corridorBoxes(g60, 4500)
        .concat(corridorBoxes(haiyan, 4500))
        .concat(corridorBoxes(fuyang, 4500));
    for (i = 0; i < boxes.length; i++) {
        list.push({ name: 'corridor-' + i, hw: HWY, bb: boxes[i], step: 0.16 });
    }
    return list;
}

function queryFor(bb, hw) {
    return '[out:json][timeout:180];(' +
        'way["highway"~"^(' + hw + ')$"](' +
        bb.minLat + ',' + bb.minLon + ',' + bb.maxLat + ',' + bb.maxLon + ');' +
        ');out geom;';
}

function cacheKey(q) {
    var s = 0, i;
    for (i = 0; i < q.length; i++) s = (s * 33 + q.charCodeAt(i)) >>> 0;
    return 'q_' + s.toString(16) + '_' + q.length + '.json';
}

function get(url, body, timeoutMs) {
    return new Promise(function (resolve, reject) {
        var u = new URL(url);
        var lib = u.protocol === 'https:' ? https : http;
        var req = lib.request({
            method: 'POST',
            hostname: u.hostname,
            path: u.pathname + (u.search || ''),
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': 'bmw-hud-nav/2.3.1 (offline tile builder)',
            },
        }, function (res) {
            var chunks = [];
            res.on('data', function (c) { chunks.push(c); });
            res.on('end', function () {
                var raw = Buffer.concat(chunks).toString('utf8');
                if (res.statusCode >= 400) return reject(new Error('HTTP ' + res.statusCode + ' ' + raw.slice(0, 180)));
                try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('bad json: ' + raw.slice(0, 120))); }
            });
        });
        req.on('error', reject);
        req.setTimeout(timeoutMs || 200000, function () { req.destroy(new Error('timeout')); });
        req.end('data=' + encodeURIComponent(body));
    });
}

function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function fetchQuery(q, attempt) {
    attempt = attempt || 0;
    var file = path.join(CACHE_DIR, cacheKey(q));
    if (fs.existsSync(file)) {
        try {
            var cached = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (cached && Array.isArray(cached.elements)) return Promise.resolve(cached);
        } catch (e) { /* refetch */ }
    }
    var ep = ENDPOINTS[attempt % ENDPOINTS.length];
    console.log('POST ' + ep + '  attempt=' + (attempt + 1));
    return get(ep, q, 200000).then(function (data) {
        if (!data || !Array.isArray(data.elements)) throw new Error('no elements');
        fs.writeFileSync(file, JSON.stringify({ elements: data.elements }));
        return data;
    }).catch(function (err) {
        console.warn('  fail: ' + (err && err.message || err));
        if (attempt >= 8) throw err;
        var wait = 4000 + attempt * 3000;
        return sleep(wait).then(function () { return fetchQuery(q, attempt + 1); });
    });
}

function simplify(pts, epsDeg) {
    if (pts.length <= 2) return pts;
    var eps2 = epsDeg * epsDeg;
    function rec(a, b) {
        var max = -1, idx = -1, i;
        for (i = a + 1; i < b; i++) {
            var d = perp(pts[i], pts[a], pts[b]);
            if (d > max) { max = d; idx = i; }
        }
        if (max > eps2 && idx > 0) {
            var l = rec(a, idx), r = rec(idx, b);
            return l.slice(0, -1).concat(r);
        }
        return [pts[a], pts[b]];
    }
    return rec(0, pts.length - 1);
}

function perp(p, a, b) {
    var abx = b[0] - a[0], aby = b[1] - a[1];
    var apx = p[0] - a[0], apy = p[1] - a[1];
    var ab2 = abx * abx + aby * aby;
    if (ab2 < 1e-20) return (p[0] - a[0]) * (p[0] - a[0]) + (p[1] - a[1]) * (p[1] - a[1]);
    var t = (apx * abx + apy * aby) / ab2;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    var dx = p[0] - (a[0] + abx * t), dy = p[1] - (a[1] + aby * t);
    return dx * dx + dy * dy;
}

function round6(n) { return Math.round(n * 1e6) / 1e6; }

function ingest(elements, roadsById) {
    var added = 0;
    (elements || []).forEach(function (el) {
        if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) return;
        var id = 'osm_' + el.id;
        if (roadsById[id]) return;
        var hw = (el.tags && el.tags.highway) || 'residential';
        if (hw === 'service' || hw === 'living_street' || hw === 'footway' || hw === 'path' || hw === 'cycleway') return;
        var raw = [];
        var i;
        for (i = 0; i < el.geometry.length; i++) {
            var g = el.geometry[i];
            var gcj = coords.wgsToGcj(g.lat, g.lon);
            raw.push([gcj.lon, gcj.lat]);
        }
        var eps = (hw === 'residential' || hw === 'unclassified') ? 0.000055 : 0.00004;
        var pts = simplify(raw, eps).map(function (p) { return [round6(p[0]), round6(p[1])]; });
        if (pts.length < 2) return;
        var name = (el.tags && (el.tags.name || el.tags['name:zh'] || el.tags.ref || '')) || '';
        roadsById[id] = { id: id, class: hw, name: name, pts: pts };
        added++;
    });
    return added;
}

function writeTiles(roadsById) {
    var tiles = {};
    var ids = Object.keys(roadsById);
    var i, j;
    for (i = 0; i < ids.length; i++) {
        var r = roadsById[i] ? roadsById[ids[i]] : roadsById[ids[i]];
        var seen = {};
        for (j = 0; j < r.pts.length; j++) {
            var k = coords.cellKey(r.pts[j][1], r.pts[j][0], TILE_CELL);
            if (seen[k]) continue;
            seen[k] = 1;
            if (!tiles[k]) tiles[k] = [];
            tiles[k].push(r);
        }
    }
    if (!fs.existsSync(TILE_DIR)) fs.mkdirSync(TILE_DIR, { recursive: true });
    /* drop old tiles */
    fs.readdirSync(TILE_DIR).forEach(function (n) {
        if (/\.json$/.test(n)) fs.unlinkSync(path.join(TILE_DIR, n));
    });
    var indexTiles = {};
    var keys = Object.keys(tiles).sort();
    keys.forEach(function (k) {
        var list = tiles[k];
        var minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
        list.forEach(function (r) {
            r.pts.forEach(function (p) {
                if (p[1] < minLat) minLat = p[1];
                if (p[1] > maxLat) maxLat = p[1];
                if (p[0] < minLon) minLon = p[0];
                if (p[0] > maxLon) maxLon = p[0];
            });
        });
        var compact = list.map(function (r) {
            var o = { id: r.id, class: r.class, pts: r.pts };
            if (r.name) o.name = r.name;
            return o;
        });
        var file = 'tiles/t_' + k + '.json';
        var payload = { version: 1, crs: 'GCJ-02', cell: TILE_CELL, id: k, roads: compact };
        fs.writeFileSync(path.join(OUT_DIR, file), JSON.stringify(payload));
        indexTiles[k] = {
            file: file,
            n: compact.length,
            minLat: round6(minLat), maxLat: round6(maxLat),
            minLon: round6(minLon), maxLon: round6(maxLon),
        };
    });
    var index = {
        version: 1,
        kind: 'tile-index',
        crs: 'GCJ-02',
        cell: TILE_CELL,
        name: 'zhejiang-pinghu-hangzhou-fuyang',
        roads: ids.length,
        tileCount: keys.length,
        tiles: indexTiles,
        builtAt: '2026-11-28',
        source: 'OSM Overpass, WGS-84 converted to GCJ-02',
    };
    fs.writeFileSync(path.join(OUT_DIR, 'index.json'), JSON.stringify(index));
    return index;
}

function loadCachedRoads() {
    var roadsById = {};
    if (!fs.existsSync(CACHE_DIR)) return roadsById;
    fs.readdirSync(CACHE_DIR).forEach(function (n) {
        if (!/\.json$/.test(n)) return;
        try {
            var raw = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, n), 'utf8'));
            ingest(raw.elements || [], roadsById);
        } catch (e) {
            console.warn('skip cache ' + n + ': ' + e.message);
        }
    });
    return roadsById;
}

function main() {
    var packOnly = process.argv.indexOf('--pack-only') >= 0;
    if (process.argv.indexOf('--count') >= 0) {
        var all0 = jobs();
        var n = 0;
        all0.forEach(function (job) { n += splitBBox(job.bb, job.step || 0.12).length; });
        console.log('jobs=' + all0.length + ' queries=' + n);
        return;
    }
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
    var roadsById = {};

    function packAndReport() {
        var index = writeTiles(roadsById);
        var tileBytes = 0;
        Object.keys(index.tiles).forEach(function (k) {
            tileBytes += fs.statSync(path.join(OUT_DIR, index.tiles[k].file)).size;
        });
        var indexBytes = fs.statSync(path.join(OUT_DIR, 'index.json')).size;
        console.log('packed roads=' + index.roads + ' tiles=' + index.tileCount +
            '  tiles_bytes=' + tileBytes + '  index_bytes=' + indexBytes);
    }

    if (packOnly) {
        roadsById = loadCachedRoads();
        console.log('pack-only from cache, unique roads=' + Object.keys(roadsById).length);
        packAndReport();
        return;
    }

    var all = jobs();
    var queries = [];
    all.forEach(function (job) {
        var parts = splitBBox(job.bb, job.step || 0.12);
        parts.forEach(function (bb, i) {
            queries.push({ name: job.name + '#' + i, hw: job.hw, bb: bb, q: queryFor(bb, job.hw) });
        });
    });
    console.log('jobs=' + all.length + ' queries=' + queries.length);

    var i = 0;
    function next() {
        if (i >= queries.length) {
            packAndReport();
            return Promise.resolve();
        }
        var cur = queries[i++];
        var file = path.join(CACHE_DIR, cacheKey(cur.q));
        var already = fs.existsSync(file);
        console.log('[' + i + '/' + queries.length + '] ' + cur.name + (already ? ' (cached)' : ''));
        return fetchQuery(cur.q).then(function (data) {
            var before = Object.keys(roadsById).length;
            var n = ingest(data.elements || [], roadsById);
            console.log('  elements=' + (data.elements || []).length + ' new=' + n + ' total=' + Object.keys(roadsById).length + ' (was ' + before + ')');
            if (!already) return sleep(1500);
        }).then(next);
    }

    next().catch(function (err) {
        console.error(err && err.stack || err);
        try { packAndReport(); } catch (e2) { /* ignore */ }
        process.exit(1);
    });
}

main();
