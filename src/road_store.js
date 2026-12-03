'use strict';
/**
 * Offline vector-road grid. Large city packs ship as data/roads/index.json
 * plus data/roads/chunks/c_*.json.gz (kind: "tile-index", version 2):
 * 0.25° gzip chunks of integer-delta coordinates, lazily gunzipped and
 * cached as 0.05° subtiles so the head unit never holds the whole net
 * in RAM. Small files such as demo.json are still loaded in full.
 *
 * Compact chunk shape (v2):
 * v2 chunk: integer scale plus compact rows (id, class code, name, delta pts).
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var coords = require('./coords.js');
var schematic = require('./schematic.js');
var appPaths = require('./app_paths.js');

var DEFAULT_CELL = 0.01;
var AHEAD = 500;
var BEHIND = 60;
var SIDE = 350;
var DEFAULT_MAX_TILES = 40;
var DEFAULT_MAX_CHUNKS = 6;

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

var CLASS_FROM_CODE = {
    mw: 'motorway',
    ml: 'motorway_link',
    tr: 'trunk',
    tl: 'trunk_link',
    pr: 'primary',
    pl: 'primary_link',
    se: 'secondary',
    sl: 'secondary_link',
    te: 'tertiary',
    el: 'tertiary_link',
    re: 'residential',
    un: 'unclassified',
    sv: 'service',
    lv: 'living_street',
    rp: 'ramp',
    ra: 'roundabout',
    tra: 'trunk_roundabout',
};

function widthOf(road) {
    if (road && road.width > 0) return road.width;
    var c = road && road.class;
    return CLASS_WIDTH[c] || 4.4;
}

var SKIP_RING_CLASS = {
    motorway: 1,
    motorway_link: 1,
    trunk_link: 1,
    primary_link: 1,
    secondary_link: 1,
    tertiary_link: 1,
    ramp: 1,
};

/**
 * OSM usually tags a circus as highway=primary (etc.) + junction=roundabout.
 * The packed Zhejiang extract kept only the highway class, so a real
 * Hangzhou ring would otherwise look like a nameless unclassified loop.
 * Detect a compact, nearly circular closed way (12–90 m radius) and
 * promote it so the junction card can follow real geometry.
 * pts are GCJ-02 {lat,lon} or [lon,lat].
 */
function looksLikeRoundabout(pts) {
    if (!pts || pts.length < 8) return false;
    var xy = [];
    var i, lat, lon, lat0, lon0;
    for (i = 0; i < pts.length; i++) {
        if (Array.isArray(pts[i])) { lon = pts[i][0]; lat = pts[i][1]; }
        else { lon = pts[i].lon; lat = pts[i].lat; }
        if (!isFinite(lat) || !isFinite(lon)) continue;
        if (lat0 == null) { lat0 = lat; lon0 = lon; }
        xy.push({ lat: lat, lon: lon });
    }
    if (xy.length < 8 || lat0 == null) return false;
    var m = coords.metresPerDeg(lat0);
    var ptsM = [];
    var cx = 0, cy = 0;
    for (i = 0; i < xy.length; i++) {
        var x = (xy[i].lon - lon0) * m.lon;
        var y = (xy[i].lat - lat0) * m.lat;
        ptsM.push({ x: x, y: y });
        cx += x; cy += y;
    }
    cx /= ptsM.length; cy /= ptsM.length;
    var rSum = 0, r2 = 0, plen = 0;
    for (i = 0; i < ptsM.length; i++) {
        var d = Math.sqrt((ptsM[i].x - cx) * (ptsM[i].x - cx) + (ptsM[i].y - cy) * (ptsM[i].y - cy));
        rSum += d; r2 += d * d;
        if (i) {
            var dx = ptsM[i].x - ptsM[i - 1].x;
            var dy = ptsM[i].y - ptsM[i - 1].y;
            plen += Math.sqrt(dx * dx + dy * dy);
        }
    }
    var r = rSum / ptsM.length;
    var sd = Math.sqrt(Math.max(0, r2 / ptsM.length - r * r));
    var close = Math.sqrt(
        (ptsM[0].x - ptsM[ptsM.length - 1].x) * (ptsM[0].x - ptsM[ptsM.length - 1].x)
        + (ptsM[0].y - ptsM[ptsM.length - 1].y) * (ptsM[0].y - ptsM[ptsM.length - 1].y)
    );
    if (close > 18) return false;
    if (r < 12 || r > 90) return false;
    if (sd > r * 0.25) return false;
    if (plen < 1.6 * Math.PI * r || plen > 2.8 * Math.PI * r) return false;
    return true;
}

function classForRoad(cls, pts) {
    cls = cls || 'residential';
    if (cls === 'roundabout' || cls === 'trunk_roundabout') return cls;
    if (SKIP_RING_CLASS[cls]) return cls;
    if (looksLikeRoundabout(pts)) return cls === 'trunk' ? 'trunk_roundabout' : 'roundabout';
    return cls;
}

function candidates(explicit) {
    return appPaths.roadsCandidates(explicit);
}

function isGzipBuffer(buf) {
    return buf && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function readMaybeGzipJson(file) {
    var buf = fs.readFileSync(file);
    if (isGzipBuffer(buf) || /\.gz$/i.test(file)) {
        buf = zlib.gunzipSync(buf);
    }
    return JSON.parse(buf.toString('utf8'));
}

function decodeDeltaPts(flat, scale) {
    var pts = [];
    if (!flat || flat.length < 2) return pts;
    scale = scale || 100000;
    var lon = Number(flat[0]);
    var lat = Number(flat[1]);
    pts.push([lon / scale, lat / scale]);
    var i;
    for (i = 2; i + 1 < flat.length; i += 2) {
        lon += Number(flat[i]);
        lat += Number(flat[i + 1]);
        pts.push([lon / scale, lat / scale]);
    }
    return pts;
}

function expandCompactRoads(raw) {
    var scale = (raw && (raw.s || raw.scale)) || 100000;
    var list = (raw && (raw.r || raw.roads)) || [];
    var roads = [];
    var i;
    for (i = 0; i < list.length; i++) {
        var row = list[i];
        if (!row) continue;
        if (Array.isArray(row)) {
            if (!row[3] || row[3].length < 4) continue;
            roads.push({
                id: row[0],
                class: CLASS_FROM_CODE[row[1]] || row[1] || 'residential',
                name: row[2] || '',
                pts: decodeDeltaPts(row[3], scale),
            });
        } else if (row.pts && row.pts.length) {
            roads.push(row);
        }
    }
    return roads;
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
    var cls = classForRoad(r.class || 'residential', pts);
    if ((cls === 'roundabout' || cls === 'trunk_roundabout') && pts.length >= 4 && pts.length < 80
            && schematic.smoothClosedGcj) {
        var midR = pts[Math.floor(pts.length / 2)];
        pts = schematic.smoothClosedGcj(pts, midR.lat, midR.lon, 3);
    }
    var doBeautify = !opt || opt.beautify !== false;
    if (doBeautify && pts.length >= 3 && cls !== 'roundabout' && cls !== 'trunk_roundabout') {
        var mid = pts[Math.floor(pts.length / 2)];
        pts = schematic.beautifyGcj(pts, mid.lat, mid.lon, schematic.defaultsForClass(cls));
    }
    var widthSrc = { class: cls, width: r.width };
    return {
        id: r.id || 'r',
        class: cls,
        width: widthOf(widthSrc),
        name: r.name || '',
        pts: pts,
    };
}

function loadJson(file, opt) {
    var raw = readMaybeGzipJson(file);
    if (raw && raw.kind === 'tile-index') {
        raw.file = file;
        raw.dir = path.dirname(file);
        return raw;
    }
    if (raw && (raw.kind === 'chunk' || raw.v === 2) && (raw.r || raw.roads)) {
        raw = { version: 2, crs: raw.crs || 'GCJ-02', cell: raw.g || 0.05, roads: expandCompactRoads(raw), file: file };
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
            var p = r.pts[j];
            var lat, lon;
            if (Array.isArray(p)) { lon = p[0]; lat = p[1]; }
            else { lat = p.lat; lon = p.lon; }
            var k = coords.cellKey(lat, lon, cell);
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
    this._chunkCache = {};
    this._maxTiles = opts.maxTiles != null ? opts.maxTiles : DEFAULT_MAX_TILES;
    this._maxChunks = opts.maxChunks != null ? opts.maxChunks : DEFAULT_MAX_CHUNKS;
    this._loadedDir = '';
    this._loadError = '';
    this._triedDirs = [];
}

RoadStore.prototype.loadDir = function (dir) {
    var dirs = candidates(dir);
    this._triedDirs = dirs.slice();
    var i, j;
    var seen = {};
    var skip = { 'car_gps.json': 1, '_fetch_cache': 1, tiles: 1, chunks: 1, 'index.v1.json': 1 };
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
                if (skip[nm]) continue;
                if (/\.json$/.test(nm)) files.push(path.join(d, nm));
            }
        }
        for (j = 0; j < files.length; j++) {
            if (seen[files[j]]) continue;
            seen[files[j]] = 1;
            try {
                var loaded = loadJson(files[j]);
                if (loaded && loaded.kind === 'tile-index') {
                    if (!this._loadedDir) this._loadedDir = path.dirname(files[j]);
                    this._addIndex(loaded);
                } else this.addSet(loaded);
            } catch (err) {
                this._log.warn('road store: failed ' + files[j] + ': ' + (err && err.message || err));
            }
        }
    }
    if (!this._indexes.length && !this._loaded) {
        this._loadError = 'no roads found in ' + dirs.join(', ');
        this._log.warn && this._log.warn('road store: ' + this._loadError);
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
        cachedChunks: Object.keys(this._chunkCache).length,
        cachedRoads: this.cachedCount(),
        residentSets: this._sets.length,
        loadedDir: this._loadedDir || '',
        loadError: this._loadError || '',
        triedDirs: this._triedDirs || [],
    };
};

RoadStore.prototype.road = function (id) {
    return this._byId[id] || null;
};

RoadStore.prototype._addIndex = function (idx) {
    if (!idx || (!idx.tiles && !idx.chunks)) return;
    idx.dir = idx.dir || (idx.file ? path.dirname(idx.file) : '');
    this._indexes.push(idx);
    if (idx.cell) this._cell = Math.min(this._cell, idx.cell) || this._cell;
    this._indexed += idx.roads || 0;
    this._log.info && this._log.info('road store: tile index ' + (idx.name || idx.file) +
        ' roads=' + (idx.roads || 0) +
        ' chunks=' + (idx.chunkCount || (idx.chunks ? Object.keys(idx.chunks).length : 0)) +
        ' tiles=' + (idx.tileCount || (idx.tiles ? Object.keys(idx.tiles).length : 0)));
};

RoadStore.prototype._tilePath = function (idx, rec) {
    return path.join(idx.dir, rec.file);
};

RoadStore.prototype._entryInPin = function (ent) {
    var pin = this._pin;
    if (!pin || !ent) return false;
    var a0 = ent.minLat != null ? ent.minLat : ent.lat;
    var o0 = ent.minLon != null ? ent.minLon : ent.lon;
    if (a0 == null || o0 == null) return false;
    var a1 = ent.maxLat != null ? ent.maxLat : a0;
    var o1 = ent.maxLon != null ? ent.maxLon : o0;
    return !(a1 < pin.minLat || a0 > pin.maxLat || o1 < pin.minLon || o0 > pin.maxLon);
};

RoadStore.prototype._evictMap = function (cache, max) {
    var keys = Object.keys(cache);
    if (keys.length <= max) return [];
    var evictable = [];
    var i;
    for (i = 0; i < keys.length; i++) {
        var ent = cache[keys[i]];
        var rec = ent && (ent.rec || ent);
        if (this._entryInPin(rec) || this._entryInPin(ent)) continue;
        evictable.push(keys[i]);
    }
    evictable.sort(function (a, b) {
        return (cache[a].used || 0) - (cache[b].used || 0);
    });
    var need = keys.length - max;
    if (need <= 0) return [];
    /* Never evict tiles/chunks still inside the last pose window, even if
       that briefly overshoots max — popping a 0.05° cell looks like a
       flickering route box on the HUD. */
    return evictable.slice(0, Math.min(need, evictable.length));
};

function indexCompactCells(rows, scale, cell) {
    var map = {};
    var i, j, lon, lat, k, seen, flat;
    scale = scale || 100000;
    cell = cell || 0.05;
    for (i = 0; i < rows.length; i++) {
        flat = rows[i] && rows[i][3];
        if (!flat || flat.length < 4) continue;
        lon = Number(flat[0]);
        lat = Number(flat[1]);
        seen = {};
        k = coords.cellKey(lat / scale, lon / scale, cell);
        map[k] = map[k] || [];
        map[k].push(i);
        seen[k] = 1;
        for (j = 2; j + 1 < flat.length; j += 2) {
            lon += Number(flat[j]);
            lat += Number(flat[j + 1]);
            k = coords.cellKey(lat / scale, lon / scale, cell);
            if (seen[k]) continue;
            seen[k] = 1;
            if (!map[k]) map[k] = [];
            map[k].push(i);
        }
    }
    return map;
}

function cellOwnerChunkId(cellKey, cell, chunk) {
    var parts = String(cellKey).split('_');
    if (parts.length < 2) return '';
    var step = Math.round((chunk || 0.25) / (cell || 0.05));
    if (!step) step = 5;
    return Math.floor(Number(parts[0]) / step) + '_' + Math.floor(Number(parts[1]) / step);
}

function cellOwnedByChunk(cellKey, rec, cell, chunkId, chunk) {
    return cellOwnerChunkId(cellKey, cell, chunk) === String(chunkId);
}

RoadStore.prototype._getDecodedChunk = function (idx, id, rec) {
    var cacheKey = (idx.name || idx.file || 'idx') + '::chunk::' + id;
    if (this._chunkCache[cacheKey]) {
        this._chunkCache[cacheKey].used = Date.now();
        return this._chunkCache[cacheKey];
    }
    var file = rec && rec.file ? this._tilePath(idx, rec) : (this._chunkCache[cacheKey] && this._chunkCache[cacheKey].file);
    var raw;
    try {
        raw = readMaybeGzipJson(file);
    } catch (err) {
        this._log.warn('road store: chunk ' + file + ': ' + (err && err.message || err));
        return null;
    }
    if (this._chunkCache[cacheKey] && this._chunkCache[cacheKey].cells) {
        this._chunkCache[cacheKey].rows = raw.r || raw.roads;
        this._chunkCache[cacheKey].used = Date.now();
        return this._chunkCache[cacheKey];
    }
    var rows = raw.r || raw.roads;
    if (!rows || !rows.length) return null;
    var scale = raw.s || raw.scale || idx.scale || 100000;
    var cell = idx.cell || raw.g || 0.05;
    var cells = indexCompactCells(rows, scale, cell);
    var entry = {
        key: cacheKey,
        rows: rows,
        scale: scale,
        cell: cell,
        crs: raw.crs || idx.crs || 'GCJ-02',
        cells: cells,
        n: rows.length,
        used: Date.now(),
        rec: rec,
        file: file,
    };
    this._chunkCache[cacheKey] = entry;
    this._evictChunks();
    return entry;
};

RoadStore.prototype._evictChunks = function () {
    var drop = this._evictMap(this._chunkCache, this._maxChunks);
    var i;
    for (i = 0; i < drop.length; i++) delete this._chunkCache[drop[i]];
};

RoadStore.prototype._ensureChunkRows = function (chunkEnt) {
    if (!chunkEnt || chunkEnt.rows) return chunkEnt;
    if (!chunkEnt.file) return chunkEnt;
    try {
        var raw = readMaybeGzipJson(chunkEnt.file);
        chunkEnt.rows = raw.r || raw.roads;
    } catch (err) {
        this._log.warn('road store: reload chunk ' + chunkEnt.file + ': ' + (err && err.message || err));
    }
    return chunkEnt;
};

RoadStore.prototype._materializeSubtile = function (idx, cellKey, chunkEnt) {
    var cacheKey = (idx.name || idx.file || 'idx') + '::' + cellKey;
    if (this._tileCache[cacheKey]) {
        this._tileCache[cacheKey].used = Date.now();
        return this._tileCache[cacheKey];
    }
    this._ensureChunkRows(chunkEnt);
    var list = chunkEnt.cells && chunkEnt.cells[cellKey];
    if (!list || !list.length) return null;
    var roads = [];
    var i, seen = {};
    for (i = 0; i < list.length; i++) {
        var row = chunkEnt.rows[list[i]];
        if (!row) continue;
        var src = Array.isArray(row) ? {
            id: row[0],
            class: CLASS_FROM_CODE[row[1]] || row[1] || 'residential',
            name: row[2] || '',
            pts: decodeDeltaPts(row[3], chunkEnt.scale),
        } : row;
        if (!src.id || seen[src.id]) continue;
        seen[src.id] = 1;
        var nr = normalizeRoad(src, chunkEnt.crs || 'GCJ-02', { beautify: false });
        if (nr) roads.push(nr);
    }
    if (!roads.length) return null;
    var set = {
        version: 2,
        crs: 'GCJ-02',
        cell: chunkEnt.cell || 0.05,
        roads: roads,
        cells: null,
        file: chunkEnt.file,
    };
    buildIndex(set);
    for (i = 0; i < set.roads.length; i++) {
        this._byId[set.roads[i].id] = set.roads[i];
        this._idRef[set.roads[i].id] = (this._idRef[set.roads[i].id] || 0) + 1;
    }
    this._sets.push(set);
    var rec = chunkEnt.rec || {};
    var entry = { key: cacheKey, set: set, n: set.roads.length, used: Date.now(), lat: rec.minLat, lon: rec.minLon };
    this._tileCache[cacheKey] = entry;
    this._evictTiles();
    return entry;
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
    var drop = this._evictMap(this._tileCache, this._maxTiles);
    var i, j;
    for (i = 0; i < drop.length; i++) {
        var ent = this._tileCache[drop[i]];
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
        delete this._tileCache[drop[i]];
    }
};

function overlaps(rec, minLat, maxLat, minLon, maxLon) {
    var a0 = rec.minLat != null ? rec.minLat : 90, a1 = rec.maxLat != null ? rec.maxLat : -90;
    var o0 = rec.minLon != null ? rec.minLon : 180, o1 = rec.maxLon != null ? rec.maxLon : -180;
    return !(a1 < minLat || a0 > maxLat || o1 < minLon || o0 > maxLon);
}

RoadStore.prototype._ensureChunkWindow = function (idx, minLat, maxLat, minLon, maxLon) {
    var chunks = idx.chunks || {};
    var loaded = 0;
    var id, k;
    var cell = idx.cell || 0.05;
    for (id in chunks) {
        if (!Object.prototype.hasOwnProperty.call(chunks, id)) continue;
        var rec = chunks[id];
        if (!overlaps(rec, minLat, maxLat, minLon, maxLon)) continue;
        var chunkEnt = this._getDecodedChunk(idx, id, rec);
        if (!chunkEnt || !chunkEnt.cells) continue;
        var cells = chunkEnt.cells || {};
        for (k in cells) {
            if (!Object.prototype.hasOwnProperty.call(cells, k)) continue;
            if (!cellOwnedByChunk(k, rec, cell, id, idx.chunk || 0.25)) continue;
            var parts = k.split('_');
            if (parts.length < 2) continue;
            var cLat0 = Number(parts[0]) * cell;
            var cLon0 = Number(parts[1]) * cell;
            if (cLat0 + cell < minLat || cLat0 > maxLat || cLon0 + cell < minLon || cLon0 > maxLon) continue;
            if (this._materializeSubtile(idx, k, chunkEnt)) loaded++;
        }
        /* Drop raw rows after subtiles exist. _getDecodedChunk will reuse
           the cached cells without re-gunzipping until a new subtile is needed. */
        chunkEnt.rows = null;
    }
    return loaded;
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
    /* Keep a slightly larger pin than the query window so a 1 Hz rebuild
       never evicts a cell that is still on screen. */
    this._pin = {
        minLat: minLat - padLat * 0.35,
        maxLat: maxLat + padLat * 0.35,
        minLon: minLon - padLon * 0.35,
        maxLon: maxLon + padLon * 0.35,
    };
    var loaded = 0, s, k;
    for (s = 0; s < this._indexes.length; s++) {
        var idx = this._indexes[s];
        if (idx.chunks) {
            loaded += this._ensureChunkWindow(idx, minLat, maxLat, minLon, maxLon);
            continue;
        }
        var tiles = idx.tiles || {};
        for (k in tiles) {
            if (!Object.prototype.hasOwnProperty.call(tiles, k)) continue;
            var rec = tiles[k];
            if (!overlaps(rec, minLat, maxLat, minLon, maxLon)) continue;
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
    CLASS_FROM_CODE: CLASS_FROM_CODE,
    looksLikeRoundabout: looksLikeRoundabout,
    AHEAD: AHEAD,
    BEHIND: BEHIND,
    SIDE: SIDE,
    loadJson: loadJson,
    DEFAULT_CELL: DEFAULT_CELL,
};
