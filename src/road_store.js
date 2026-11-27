'use strict';
/**
 * Offline vector-road grid. Files in data/roads/*.json use 0.01° cells
 * so a HUD query (≈500 m ahead, 60 m behind, 350 m to each side) only
 * touches the few tiles that overlap the car's local window.
 *
 * Large city packs ship as data/roads/index.json + data/roads/tiles/*.json
 * (kind: "tile-index"). Those tiles are loaded on demand and evicted when
 * the car leaves them, so the head unit never holds the whole net in RAM.
 * Small files such as demo.json are still loaded in full at startup.
 *
 * File shape:
 * {
 *   "version": 1,
 *   "crs": "GCJ-02",
 *   "cell": 0.01,
 *   "roads": [ { "id", "class", "width", "name", "pts": [[lon,lat], [lon,lat]] } ],
 *   "cells": { "3123_12147": { "ids": ["r1"] } }   // optional index
 * }
 */
var fs = require('fs');
var path = require('path');
var coords = require('./coords.js');
var schematic = require('./schematic.js');

var DEFAULT_CELL = 0.01;
var AHEAD = 500;
var BEHIND = 60;
var SIDE = 350;

var CLASS_WIDTH = {
    motorway: 8.5,
    motorway_link: 5.2,
    trunk: 7.5,
    trunk_link: 5,
    primary: 6.5,
    primary_link: 4.8,
    secondary: 5.6,
    secondary_link: 4.5,
    tertiary: 5,
    tertiary_link: 4.2,
    residential: 4.4,
    unclassified: 4.2,
    service: 3.6,
    living_street: 4,
    ramp: 5,
    roundabout: 5.4,
    trunk_roundabout: 6,
};

function widthOf(road) {
    if (road && road.width > 0) return road.width;
    var c = road && road.class;
    return CLASS_WIDTH[c] || 4.4;
}

function candidates(explicit) {
    var list = [];
    if (explicit) list.push(explicit);
    if (process.env.BMW_HUD_NAV_ROADS) list.push(process.env.BMW_HUD_NAV_ROADS);
    list.push(path.join(__dirname, '..', 'data', 'roads'));
    list.push(path.join(__dirname, 'data', 'roads'));
    list.push('/var/opt/bmw_hud_nav/roads');
    return list;
}

function normalizeRoad(r, crs, opt) {
    if (!r || !r.pts || !r.pts.length) return null;
    var pts = [];
    var j;
    for (j = 0; j < r.pts.length; j++) {
        var p = r.pts[j];
        if (!p) continue;
        var lat, lon, elev = 0;
        if (Array.isArray(p)) {
            lon = Number(p[0]);
            lat = Number(p[1]);
            if (p.length > 2) elev = Number(p[2]) || 0;
        } else {
            lat = Number(p.lat);
            lon = Number(p.lon);
            elev = Number(p.y) || 0;
        }
        if (!isFinite(lat) || !isFinite(lon)) continue;
        var g = coords.toGcj(lat, lon, r.crs || crs);
        pts.push({ lat: g.lat, lon: g.lon, y: elev });
    }
    if (pts.length < 2) return null;
    var doBeautify = !opt || opt.beautify !== false;
    if (doBeautify && pts.length >= 3) {
        var mid = pts[Math.floor(pts.length / 2)];
        pts = schematic.beautifyGcj(pts, mid.lat, mid.lon, schematic.defaultsForClass(r.class || 'residential'));
    }
    return {
        id: r.id || 'r',
        class: r.class || 'residential',
        width: widthOf(r),
        name: r.name || '',
        pts: pts,
    };
}

function loadJson(file, opt) {
    var raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && raw.kind === 'tile-index') {
        raw.file = file;
        raw.dir = path.dirname(file);
        return raw;
    }
    var cell = raw.cell || DEFAULT_CELL;
    var crs = raw.crs || 'GCJ-02';
    var roads = [];
    var i;
    var src = raw.roads || [];
    var nopt = opt || { beautify: true };
    for (i = 0; i < src.length; i++) {
        var nr = normalizeRoad(src[i], crs, nopt);
        if (!nr) continue;
        if (!src[i].id) nr.id = 'r' + i;
        roads.push(nr);
    }
    return { version: raw.version || 1, crs: 'GCJ-02', cell: cell, roads: roads, cells: null, file: file };
}

function buildIndex(set) {
    if (set.cells) return;
    var cell = set.cell || DEFAULT_CELL;
    var map = {};
    var i, j;
    for (i = 0; i < set.roads.length; i++) {
        var r = set.roads[i];
        var seen = {};
        for (j = 0; j < r.pts.length; j++) {
            var k = coords.cellKey(r.pts[j].lat, r.pts[j].lon, cell);
            if (seen[k]) continue;
            seen[k] = 1;
            if (!map[k]) map[k] = { ids: [] };
            map[k].ids.push(r.id);
        }
    }
    set.cells = map;
}

function RoadStore(opts) {
    opts = opts || {};
    this._log = opts.log || { info: function () {}, warn: function () {}, error: function () {} };
    this._sets = [];
    this._byId = {};
    this._idRef = {};
    this._cell = DEFAULT_CELL;
    this._loaded = 0;
    this._indexed = 0;
    this._indexes = [];
    this._tileCache = {};
    this._maxTiles = opts.maxTiles != null ? opts.maxTiles : 20;
}

RoadStore.prototype.loadDir = function (dir) {
    var dirs = candidates(dir);
    var i, j;
    var seen = {};
    for (i = 0; i < dirs.length; i++) {
        var d = dirs[i];
        if (!d || !fs.existsSync(d)) continue;
        var st;
        try { st = fs.statSync(d); } catch (e) { continue; }
        var files = [];
        if (st.isFile()) files = [d];
        else {
            var names;
            try { names = fs.readdirSync(d); } catch (e2) { continue; }
            for (j = 0; j < names.length; j++) {
                var nm = names[j];
                if (nm === 'car_gps.json' || nm === '_fetch_cache' || nm === 'tiles') continue;
                if (/\.json$/.test(nm)) files.push(path.join(d, nm));
            }
        }
        for (j = 0; j < files.length; j++) {
            if (seen[files[j]]) continue;
            seen[files[j]] = 1;
            try {
                var loaded = loadJson(files[j]);
                if (loaded && loaded.kind === 'tile-index') this._addIndex(loaded);
                else this.addSet(loaded);
            } catch (err) {
                this._log.warn('road store: failed ' + files[j] + ': ' + (err && err.message || err));
            }
        }
    }
    return this._loaded;
};

RoadStore.prototype.addSet = function (set) {
    if (!set || !set.roads || !set.roads.length) return;
    var crs = set.crs || 'GCJ-02';
    var norm = [];
    var i;
    for (i = 0; i < set.roads.length; i++) {
        var nr = normalizeRoad(set.roads[i], set.roads[i].crs || crs);
        if (nr) norm.push(nr);
    }
    set = { version: set.version || 1, crs: 'GCJ-02', cell: set.cell || this._cell, roads: norm, cells: null, file: set.file };
    if (!set.roads.length) return;
    buildIndex(set);
    this._sets.push(set);
    var i;
    for (i = 0; i < set.roads.length; i++) {
        this._byId[set.roads[i].id] = set.roads[i];
        this._idRef[set.roads[i].id] = (this._idRef[set.roads[i].id] || 0) + 1;
    }
    this._loaded += set.roads.length;
    if (set.cell) this._cell = set.cell;
};

RoadStore.prototype.addRoads = function (roads, crs) {
    this.addSet({ version: 1, crs: crs || 'GCJ-02', cell: this._cell, roads: roads, cells: null });
};

RoadStore.prototype.count = function () {
    return this._indexed || this._loaded;
};

RoadStore.prototype.cachedCount = function () {
    var n = 0, k;
    for (k in this._tileCache) {
        if (this._tileCache[k] && this._tileCache[k].n) n += this._tileCache[k].n;
    }
    return n;
};

RoadStore.prototype.indexCount = function () {
    return this._indexed;
};

RoadStore.prototype.tileStats = function () {
    return {
        indexes: this._indexes.length,
        indexedRoads: this._indexed,
        cachedTiles: Object.keys(this._tileCache).length,
        cachedRoads: this.cachedCount(),
        residentSets: this._sets.length,
    };
};

RoadStore.prototype.road = function (id) {
    return this._byId[id] || null;
};

RoadStore.prototype._addIndex = function (idx) {
    if (!idx || !idx.tiles) return;
    idx.dir = idx.dir || (idx.file ? path.dirname(idx.file) : '');
    this._indexes.push(idx);
    if (idx.cell) this._cell = Math.min(this._cell, idx.cell) || this._cell;
    this._indexed += idx.roads || 0;
    this._log.info && this._log.info('road store: tile index ' + (idx.name || idx.file) +
        ' roads=' + (idx.roads || 0) + ' tiles=' + (idx.tileCount || Object.keys(idx.tiles).length));
};

RoadStore.prototype._tilePath = function (idx, rec) {
    return path.join(idx.dir, rec.file);
};

RoadStore.prototype._loadTile = function (idx, key, rec) {
    var cacheKey = (idx.name || idx.file || 'idx') + '::' + key;
    if (this._tileCache[cacheKey]) {
        this._tileCache[cacheKey].used = Date.now();
        return this._tileCache[cacheKey];
    }
    var file = this._tilePath(idx, rec);
    var raw;
    try {
        raw = loadJson(file, { beautify: false });
    } catch (err) {
        this._log.warn('road store: tile ' + file + ': ' + (err && err.message || err));
        return null;
    }
    if (!raw || !raw.roads) return null;
    var set = { version: 1, crs: 'GCJ-02', cell: raw.cell || idx.cell || this._cell, roads: raw.roads, cells: null, file: file };
    buildIndex(set);
    var i;
    for (i = 0; i < set.roads.length; i++) {
        this._byId[set.roads[i].id] = set.roads[i];
        this._idRef[set.roads[i].id] = (this._idRef[set.roads[i].id] || 0) + 1;
    }
    this._sets.push(set);
    var entry = { key: cacheKey, set: set, n: set.roads.length, used: Date.now(), lat: rec.minLat, lon: rec.minLon };
    this._tileCache[cacheKey] = entry;
    this._evictTiles();
    return entry;
};

RoadStore.prototype._evictTiles = function () {
    var keys = Object.keys(this._tileCache);
    if (keys.length <= this._maxTiles) return;
    keys.sort(function (a, b) {
        return (this._tileCache[a].used || 0) - (this._tileCache[b].used || 0);
    }.bind(this));
    var drop = keys.length - this._maxTiles;
    var i, j;
    for (i = 0; i < drop; i++) {
        var ent = this._tileCache[keys[i]];
        if (!ent || !ent.set) continue;
        var roads = ent.set.roads || [];
        for (j = 0; j < roads.length; j++) {
            var id = roads[j].id;
            this._idRef[id] = (this._idRef[id] || 1) - 1;
            if (this._idRef[id] <= 0) {
                delete this._idRef[id];
                delete this._byId[id];
            }
        }
        var si = this._sets.indexOf(ent.set);
        if (si >= 0) this._sets.splice(si, 1);
        delete this._tileCache[keys[i]];
    }
};

RoadStore.prototype.ensureAround = function (pose, window) {
    if (!pose || !this._indexes.length) return 0;
    window = window || {};
    var ahead = window.ahead != null ? window.ahead : AHEAD;
    var behind = window.behind != null ? window.behind : BEHIND;
    var side = window.side != null ? window.side : SIDE;
    var m = coords.metresPerDeg(pose.lat);
    /* pad generously so a 1 Hz rebuild does not miss a neighbouring tile */
    var padLat = (ahead + behind + 220) / m.lat;
    var padLon = (side + 220) / m.lon;
    var minLat = pose.lat - padLat, maxLat = pose.lat + padLat;
    var minLon = pose.lon - padLon, maxLon = pose.lon + padLon;
    var loaded = 0, s, k;
    for (s = 0; s < this._indexes.length; s++) {
        var idx = this._indexes[s];
        var tiles = idx.tiles || {};
        for (k in tiles) {
            if (!Object.prototype.hasOwnProperty.call(tiles, k)) continue;
            var rec = tiles[k];
            var a0 = rec.minLat != null ? rec.minLat : 90, a1 = rec.maxLat != null ? rec.maxLat : -90;
            var o0 = rec.minLon != null ? rec.minLon : 180, o1 = rec.maxLon != null ? rec.maxLon : -180;
            if (a1 < minLat || a0 > maxLat || o1 < minLon || o0 > maxLon) continue;
            if (this._loadTile(idx, k, rec)) loaded++;
        }
    }
    return loaded;
};

/**
 * Roads that intersect the car's local window (metres).
 * Returns { roads, origin, heading } where each road has local pts
 * {x,y,z} in the car frame at `pose`.
 */
RoadStore.prototype.query = function (pose, window) {
    window = window || {};
    if (pose) this.ensureAround(pose, window);
    var ahead = window.ahead != null ? window.ahead : AHEAD;
    var behind = window.behind != null ? window.behind : BEHIND;
    var side = window.side != null ? window.side : SIDE;
    var out = [];
    if (!pose || !isFinite(pose.lat) || !isFinite(pose.lon)) return { roads: out, count: 0 };
    var m = coords.metresPerDeg(pose.lat);
    var padLat = (ahead + behind + 40) / m.lat;
    var padLon = (side + 40) / m.lon;
    var minLat = pose.lat - padLat;
    var maxLat = pose.lat + padLat;
    var minLon = pose.lon - padLon;
    var maxLon = pose.lon + padLon;
    var ids = {};
    var i, j, s;
    for (s = 0; s < this._sets.length; s++) {
        var index = this._sets[s].cells || {};
        var cell = this._sets[s].cell || this._cell || 0.01;
        var ilat0 = Math.floor(minLat / cell);
        var ilat1 = Math.floor(maxLat / cell);
        var ilon0 = Math.floor(minLon / cell);
        var ilon1 = Math.floor(maxLon / cell);
        var ilat, ilon;
        for (ilat = ilat0; ilat <= ilat1; ilat++) {
            for (ilon = ilon0; ilon <= ilon1; ilon++) {
                var bucket = index[ilat + '_' + ilon];
                var list = bucket && bucket.ids;
                if (!list) continue;
                for (i = 0; i < list.length; i++) ids[list[i]] = 1;
            }
        }
    }
    var heading = pose.heading || 0;
    var frame = coords.localFrame(pose.lat, pose.lon);
    var keys = Object.keys(ids);
    for (i = 0; i < keys.length; i++) {
        var road = this._byId[keys[i]];
        if (!road) continue;
        var local = [];
        var keep = false;
        for (j = 0; j < road.pts.length; j++) {
            var en = frame.toEastNorth(road.pts[j].lat, road.pts[j].lon);
            var c = coords.toCar(en.east, en.north, heading, road.pts[j].y || 0);
            local.push(c);
            if (c.x > -side && c.x < side && -c.z > -behind && -c.z < ahead) keep = true;
        }
        if (!keep) continue;
        out.push({
            id: road.id,
            class: road.class,
            width: road.width,
            name: road.name,
            pts: local,
        });
    }
    return { roads: out, count: out.length, heading: heading, lat: pose.lat, lon: pose.lon };
};

RoadStore.prototype.routeToLocal = function (pose, routePts) {
    var local = [];
    var i;
    if (!pose || !routePts) return local;
    var heading = pose.heading || 0;
    var frame = coords.localFrame(pose.lat, pose.lon);
    for (i = 0; i < routePts.length; i++) {
        var p = routePts[i];
        var en = frame.toEastNorth(p.lat, p.lon);
        local.push(coords.toCar(en.east, en.north, heading, 0));
    }
    return local;
};

module.exports = {
    RoadStore: RoadStore,
    widthOf: widthOf,
    CLASS_WIDTH: CLASS_WIDTH,
    AHEAD: AHEAD,
    BEHIND: BEHIND,
    SIDE: SIDE,
    loadJson: loadJson,
    DEFAULT_CELL: DEFAULT_CELL,
};
