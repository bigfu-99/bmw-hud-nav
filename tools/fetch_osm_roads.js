'use strict';
/**
 * Pull real roads from the public OSM Overpass API, convert WGS-84 →
 * GCJ-02, simplify, and pack a head-unit grid JSON into data/roads/.
 *
 *   node tools/fetch_osm_roads.js --bbox minLon,minLat,maxLon,maxLat --out data/roads/city.json
 *   node tools/fetch_osm_roads.js --around 121.47,31.23 --radius 2500 --out data/roads/jingan.json
 *
 * This tool is for a desktop Node, not the head unit.
 */
var fs = require('fs');
var path = require('path');
var http = require('http');
var https = require('https');
var coords = require('../src/coords.js');

var ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
];

var HW = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|roundabout';

function arg(name, def) {
    var i = process.argv.indexOf('--' + name);
    if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
    return def;
}

function parseBBox() {
    var around = arg('around');
    var radius = parseFloat(arg('radius', '2000'));
    if (around) {
        var ab = around.split(',');
        var lon = parseFloat(ab[0]), lat = parseFloat(ab[1]);
        var m = coords.metresPerDeg(lat);
        var dLat = radius / m.lat, dLon = radius / m.lon;
        /* around is accepted as lon,lat in WGS or GCJ; we query OSM in WGS. */
        var wgs = coords.gcjToWgs(lat, lon);
        if (arg('crs', 'GCJ-02').toUpperCase().indexOf('WGS') === 0) wgs = { lat: lat, lon: lon };
        return { minLon: wgs.lon - dLon, minLat: wgs.lat - dLat, maxLon: wgs.lon + dLon, maxLat: wgs.lat + dLat };
    }
    var bbox = arg('bbox');
    if (!bbox) {
        console.error('Usage: --bbox minLon,minLat,maxLon,maxLat   or  --around lon,lat --radius metres');
        process.exit(1);
    }
    var p = bbox.split(',').map(Number);
    if (p.length < 4 || p.some(function (n) { return !isFinite(n); })) {
        console.error('bad --bbox');
        process.exit(1);
    }
    var crs = arg('crs', 'WGS-84');
    if (coords.normalizeCrs(crs) === 'GCJ-02') {
        var a = coords.gcjToWgs(p[1], p[0]);
        var b = coords.gcjToWgs(p[3], p[2]);
        return { minLon: Math.min(a.lon, b.lon), minLat: Math.min(a.lat, b.lat), maxLon: Math.max(a.lon, b.lon), maxLat: Math.max(a.lat, b.lat) };
    }
    return { minLon: p[0], minLat: p[1], maxLon: p[2], maxLat: p[3] };
}

function queryFor(bb) {
    return '[out:json][timeout:90];(' +
        'way["highway"~"^(' + HW + ')$"](' +
        bb.minLat + ',' + bb.minLon + ',' + bb.maxLat + ',' + bb.maxLon + ');' +
        ');out geom;';
}

function get(url, body) {
    return new Promise(function (resolve, reject) {
        var u = new URL(url);
        var lib = u.protocol === 'https:' ? https : http;
        var req = lib.request({
            method: 'POST',
            hostname: u.hostname,
            path: u.pathname,
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }, function (res) {
            var chunks = [];
            res.on('data', function (c) { chunks.push(c); });
            res.on('end', function () {
                var raw = Buffer.concat(chunks).toString('utf8');
                if (res.statusCode >= 400) return reject(new Error('HTTP ' + res.statusCode + ' ' + raw.slice(0, 200)));
                try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
            });
        });
        req.on('error', reject);
        req.setTimeout(120000, function () { req.destroy(new Error('timeout')); });
        req.end('data=' + encodeURIComponent(body));
    });
}

function dist2(a, b) {
    var dx = a[0] - b[0], dy = a[1] - b[1];
    return dx * dx + dy * dy;
}

function perpendicular(p, a, b) {
    var abx = b[0] - a[0], aby = b[1] - a[1];
    var apx = p[0] - a[0], apy = p[1] - a[1];
    var ab2 = abx * abx + aby * aby;
    if (ab2 < 1e-20) return dist2(p, a);
    var t = (apx * abx + apy * aby) / ab2;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    var dx = p[0] - (a[0] + abx * t), dy = p[1] - (a[1] + aby * t);
    return dx * dx + dy * dy;
}

function simplify(pts, epsDeg) {
    if (pts.length <= 2) return pts;
    var eps2 = epsDeg * epsDeg;
    function rec(a, b) {
        var max = -1, idx = -1, i;
        for (i = a + 1; i < b; i++) {
            var d = perpendicular(pts[i], pts[a], pts[b]);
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

function pack(elements) {
    var roads = [];
    var cell = 0.01;
    var cells = {};
    (elements || []).forEach(function (el, i) {
        if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) return;
        var hw = (el.tags && el.tags.highway) || 'residential';
        var raw = el.geometry.map(function (g) {
            var gcj = coords.wgsToGcj(g.lat, g.lon);
            return [gcj.lon, gcj.lat];
        });
        var pts = simplify(raw, 0.00004);
        if (pts.length < 2) return;
        var id = 'osm_' + (el.id || i);
        roads.push({
            id: id,
            class: hw,
            name: (el.tags && (el.tags.name || el.tags['name:zh'] || '')) || '',
            pts: pts,
        });
        var seen = {};
        pts.forEach(function (p) {
            var k = coords.cellKey(p[1], p[0], cell);
            if (seen[k]) return;
            seen[k] = 1;
            if (!cells[k]) cells[k] = { ids: [] };
            cells[k].ids.push(id);
        });
    });
    return { version: 1, crs: 'GCJ-02', cell: cell, roads: roads, cells: cells, source: 'OSM Overpass' };
}

function tryEndpoints(q, i) {
    i = i || 0;
    if (i >= ENDPOINTS.length) return Promise.reject(new Error('all Overpass endpoints failed'));
    console.log('POST ' + ENDPOINTS[i]);
    return get(ENDPOINTS[i], q).catch(function (err) {
        console.warn(ENDPOINTS[i] + ' failed: ' + err.message);
        return tryEndpoints(q, i + 1);
    });
}

function main() {
    var bb = parseBBox();
    var out = arg('out', path.join(__dirname, '..', 'data', 'roads', 'osm.json'));
    var q = queryFor(bb);
    console.log('bbox WGS', bb);
    tryEndpoints(q).then(function (data) {
        var json = pack(data.elements || []);
        var dir = path.dirname(out);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(out, JSON.stringify(json));
        console.log('wrote ' + out + '  roads=' + json.roads.length + '  cells=' + Object.keys(json.cells).length);
    }).catch(function (err) {
        console.error(err && err.stack || err);
        process.exit(1);
    });
}

main();
