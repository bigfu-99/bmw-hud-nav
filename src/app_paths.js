'use strict';
/**
 * Resolve package data files after oap_link bundles src/*.js into
 * javascript/app.js. Browserify's default prelude is a closure inside
 * that file, so __dirname is usually .../javascript. A Function/vm
 * prelude, a '/' dirname, or a cwd of oap_N/data would miss
 * path.join(__dirname, '../data/roads'). Walk every plausible root
 * (argv[1], require.main, cwd, and parents) until index.json or
 * car_gps.json is found.
 */
var fs = require('fs');
var path = require('path');

function exists(p) {
    try { return !!(p && fs.existsSync(p)); } catch (e) { return false; }
}

function uniquePush(list, p) {
    if (!p || typeof p !== 'string') return;
    try { p = path.resolve(p); } catch (e) { return; }
    if (list.indexOf(p) < 0) list.push(p);
}

function isUselessDir(d) {
    return !d || d === '/' || d === '.' || d === '';
}

function basesFrom(fileOrDir) {
    var out = [];
    if (!fileOrDir || typeof fileOrDir !== 'string') return out;
    var dir = fileOrDir;
    try {
        if (exists(fileOrDir) && fs.statSync(fileOrDir).isFile()) {
            dir = path.dirname(fileOrDir);
        } else if (/\.[a-z0-9]+$/i.test(path.basename(fileOrDir))) {
            dir = path.dirname(fileOrDir);
        }
    } catch (e) {
        if (/\.[a-z0-9]+$/i.test(path.basename(fileOrDir))) {
            dir = path.dirname(fileOrDir);
        }
    }
    uniquePush(out, dir);
    uniquePush(out, path.join(dir, '..'));
    uniquePush(out, path.join(dir, '..', '..'));
    uniquePush(out, path.join(dir, '..', '..', '..'));
    return out;
}

function collectBases(extra) {
    var list = [];
    var i;
    if (extra) {
        if (Array.isArray(extra)) {
            for (i = 0; i < extra.length; i++) uniquePush(list, extra[i]);
        } else {
            uniquePush(list, extra);
        }
    }
    try {
        if (typeof __dirname === 'string' && !isUselessDir(__dirname)) {
            uniquePush(list, __dirname);
        }
    } catch (e0) { /* ignore */ }
    try {
        if (require.main && require.main.filename) {
            var mains = basesFrom(require.main.filename);
            for (i = 0; i < mains.length; i++) uniquePush(list, mains[i]);
        }
    } catch (e1) { /* ignore */ }
    try {
        if (process.argv && process.argv[1]) {
            var args = basesFrom(process.argv[1]);
            for (i = 0; i < args.length; i++) uniquePush(list, args[i]);
        }
    } catch (e2) { /* ignore */ }
    try { uniquePush(list, process.cwd()); } catch (e3) { /* ignore */ }

    var expanded = [];
    for (i = 0; i < list.length; i++) {
        var b = list[i];
        uniquePush(expanded, b);
        var name = path.basename(b);
        if (name === 'javascript' || name === 'src') {
            uniquePush(expanded, path.join(b, '..'));
        }
        uniquePush(expanded, path.join(b, 'source'));
        uniquePush(expanded, path.join(b, '..', 'source'));
        uniquePush(expanded, path.join(b, '..', '..', 'source'));
    }
    return expanded;
}

function findExisting(relatives, opts) {
    opts = opts || {};
    var bases = opts.bases || collectBases(opts.extra);
    var i;
    var j;
    var p;
    for (i = 0; i < bases.length; i++) {
        if (isUselessDir(bases[i]) && bases[i] !== '/') continue;
        for (j = 0; j < relatives.length; j++) {
            p = path.join(bases[i], relatives[j]);
            if (exists(p)) return path.resolve(p);
        }
    }
    return null;
}

var ROAD_INDEX_RELS = [
    path.join('data', 'roads', 'index.json'),
    path.join('..', 'data', 'roads', 'index.json'),
    path.join('source', 'data', 'roads', 'index.json'),
    path.join('..', 'source', 'data', 'roads', 'index.json'),
    path.join('..', '..', 'source', 'data', 'roads', 'index.json'),
];

var CAR_GPS_RELS = [
    path.join('data', 'car_gps.json'),
    path.join('..', 'data', 'car_gps.json'),
    path.join('source', 'data', 'car_gps.json'),
    path.join('..', 'source', 'data', 'car_gps.json'),
];

function findRoadsDir(explicit, opts) {
    opts = opts || {};
    if (explicit) {
        if (exists(path.join(explicit, 'index.json'))) return path.resolve(explicit);
        if (exists(explicit) && /\.json(\.gz)?$/.test(explicit)) {
            return path.dirname(path.resolve(explicit));
        }
        if (exists(explicit)) return path.resolve(explicit);
    }
    if (process.env.BMW_HUD_NAV_ROADS && !opts.ignoreEnv) {
        var env = process.env.BMW_HUD_NAV_ROADS;
        if (exists(path.join(env, 'index.json'))) return path.resolve(env);
        if (exists(env)) return path.resolve(env);
    }
    var hit = findExisting(ROAD_INDEX_RELS, opts);
    if (hit) return path.dirname(hit);
    if (exists('/var/opt/bmw_hud_nav/roads/index.json')) return '/var/opt/bmw_hud_nav/roads';
    return null;
}

function findCarGpsFile(explicit, opts) {
    if (explicit && exists(explicit)) return path.resolve(explicit);
    var hit = findExisting(CAR_GPS_RELS, opts || {});
    return hit;
}

function roadsCandidates(explicit, opts) {
    var list = [];
    var found = findRoadsDir(explicit, opts);
    if (found) uniquePush(list, found);
    if (explicit) uniquePush(list, explicit);
    if (process.env.BMW_HUD_NAV_ROADS) uniquePush(list, process.env.BMW_HUD_NAV_ROADS);
    try {
        if (typeof __dirname === 'string' && !isUselessDir(__dirname)) {
            uniquePush(list, path.join(__dirname, '..', 'data', 'roads'));
            uniquePush(list, path.join(__dirname, 'data', 'roads'));
        }
    } catch (e) { /* ignore */ }
    uniquePush(list, '/var/opt/bmw_hud_nav/roads');
    return list;
}

module.exports = {
    exists: exists,
    collectBases: collectBases,
    findExisting: findExisting,
    findRoadsDir: findRoadsDir,
    findCarGpsFile: findCarGpsFile,
    roadsCandidates: roadsCandidates,
    ROAD_INDEX_RELS: ROAD_INDEX_RELS,
    CAR_GPS_RELS: CAR_GPS_RELS,
};
