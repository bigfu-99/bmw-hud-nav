'use strict';
var path = require('path');
var fs = require('fs');
var coords = require('../src/coords.js');
var RoadStore = require('../src/road_store.js').RoadStore;
var mesh = require('../src/vector_mesh.js');
var routeInfer = require('../src/route_infer.js');
var location = require('../src/location.js');

var fails = 0;
function ok(cond, msg) {
    if (cond) console.log('  ok  ' + msg);
    else { console.error('  FAIL  ' + msg); fails++; }
}

var ROOT = path.join(__dirname, '..');
var indexFile = path.join(ROOT, 'data', 'roads', 'index.json');
if (!fs.existsSync(indexFile)) {
    console.error('test_zj_roads: missing data/roads/index.json');
    process.exit(1);
}

var index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
console.log('zj pack  roads=' + index.roads + ' cells=' + index.tileCount + ' chunks=' + index.chunkCount + ' crs=' + index.crs);

ok(index.kind === 'tile-index', 'index is a tile-index');
ok(index.crs === 'GCJ-02', 'tiles are GCJ-02');
ok(index.roads > 80000, 'pack has a province-scale road count (' + index.roads + ')');
ok(index.tileCount > 1000, 'logical 0.05° coverage is still sharded (' + index.tileCount + ' cells)');
ok(index.chunkCount > 50 && index.chunkCount < 500, 'roads ship as a few hundred gzip chunks (' + index.chunkCount + ')');
ok(index.encoding === 'delta-int-gzip' && index.chunk === 0.25, 'chunks are 0.25° delta-int gzip');

var store = new RoadStore({ log: { info: function () {}, warn: function () {}, error: function () {} }, maxTiles: 20 });
store.loadDir(path.join(ROOT, 'data', 'roads'));
ok(store.indexCount() === index.roads, 'loadDir registers the index without loading every tile (' + store.indexCount() + ')');
ok(store.cachedCount() === 0, 'no tiles resident at startup, cached=' + store.cachedCount());

var cities = [
    { name: 'Hangzhou', lat: 30.27, lon: 120.15, heading: 90 },
    { name: 'Pinghu', lat: 30.69, lon: 121.02, heading: 0 },
    { name: 'Pinghu-west', lat: 30.70, lon: 120.88, heading: 270 },
    { name: 'Pinghu-east', lat: 30.70, lon: 121.18, heading: 90 },
    { name: 'Jiaxing', lat: 30.76, lon: 120.75, heading: 0 },
    { name: 'Haining', lat: 30.53, lon: 120.68, heading: 90 },
    { name: 'Fuyang', lat: 30.05, lon: 119.96, heading: 45 },
    { name: 'Shaoxing', lat: 30.00, lon: 120.58, heading: 90 },
    { name: 'Ningbo-G92', lat: 30.0016, lon: 121.1556, heading: 90 },
];

var heap0 = process.memoryUsage().heapUsed;
cities.forEach(function (c) {
    console.log('query ' + c.name);
    var pose = { lat: c.lat, lon: c.lon, heading: c.heading, crs: 'GCJ-02' };
    var q = store.query(pose, { ahead: 800, behind: 200, side: 400 });
    ok(q.count >= 3, c.name + ' returns nearby roads (' + q.count + ')');
    if (q.count >= 1) {
        ok(q.roads[0].pts[0].x != null && q.roads[0].pts[0].z != null, c.name + ' points are in the car frame');
        var scene = mesh.buildScene(q.roads, [], {});
        ok(mesh.isValidGeom(scene.roads || scene.roadsLow), c.name + ' mesh is valid');
        var buf = mesh.rasterize(scene, mesh.mergeCamera(null), 160, 100, null, null, { ssaa: 1 });
        var lit = 0, i;
        for (i = 3; i < buf.length; i += 4) if (buf[i] > 20) lit++;
        ok(lit > 8, c.name + ' raster has road pixels (' + lit + ')');
    }
    var inferStraight = routeInfer.infer(store, pose, { kind: 'turn', dir: 'STRAIGHT_ON', dist: '200', unit: 'm' });
    if (inferStraight && inferStraight.ok) {
        ok(inferStraight.pts.length >= 2, c.name + ' straight infer has a green line, n=' + inferStraight.pts.length);
    } else {
        console.log('  note  ' + c.name + ' straight infer deferred: ' + (inferStraight && inferStraight.reason));
    }
});

var stats = store.tileStats();
ok(stats.cachedTiles > 0 && stats.cachedTiles <= 20, 'lazy cache holds a handful of tiles (' + stats.cachedTiles + ')');
ok(stats.cachedRoads < index.roads, 'cache is a subset of the pack (' + stats.cachedRoads + ' < ' + index.roads + ')');
var heap1 = process.memoryUsage().heapUsed;
ok(heap1 < 40 * 1024 * 1024, 'heap after coverage queries < 40 MB (' + Math.round(heap1 / 1048576) + ' MB, delta ' + Math.round((heap1 - heap0) / 1048576) + ' MB)');

console.log('route infer on Hangzhou net');
var hz = { lat: 30.27, lon: 120.15, heading: 90, crs: 'GCJ-02' };
store.ensureAround(hz, { ahead: 600, behind: 80, side: 160 });
var qh = store.query(hz, { ahead: 400, behind: 40, side: 80 });
ok(qh.count >= 5, 'Hangzhou window is dense (' + qh.count + ')');

/* Build a left/right test from a real snapped road: walk 80 m, invent a
   perpendicular test only if infer can snap. */
var left = routeInfer.infer(store, hz, { kind: 'turn', dir: 'LEFT', dist: '180', unit: 'm' });
var right = routeInfer.infer(store, hz, { kind: 'turn', dir: 'RIGHT', dist: '180', unit: 'm' });
var straight = routeInfer.infer(store, hz, { kind: 'turn', dir: 'STRAIGHT_ON', dist: '250', unit: 'm' });
console.log('  infer L=' + (left && left.ok ? left.reason : (left && left.reason)) +
    ' R=' + (right && right.ok ? right.reason : (right && right.reason)) +
    ' S=' + (straight && straight.ok ? straight.reason : (straight && straight.reason)));
ok(straight && (straight.ok || straight.reason), 'straight infer returns a structured result');

var cross = { lat: 30.25, lon: 120.165, heading: 0, crs: 'GCJ-02' };
var realL = routeInfer.infer(store, cross, { kind: 'turn', dir: 'LEFT', dist: '160', unit: 'm' });
var realR = routeInfer.infer(store, cross, { kind: 'turn', dir: 'RIGHT', dist: '160', unit: 'm' });
var realF = routeInfer.infer(store, cross, { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: '200', unit: 'm' });
ok(realL && realL.ok && realL.pts.length >= 3, 'real Hangzhou left infer, n=' + (realL && realL.pts && realL.pts.length) + ' exit=' + (realL && realL.exit));
ok(realR && realR.ok && realR.pts.length >= 3, 'real Hangzhou right infer, n=' + (realR && realR.pts && realR.pts.length) + ' exit=' + (realR && realR.exit));
ok(realL && realR && realL.exit && realR.exit && realL.exit !== realR.exit, 'left and right pick different exits');
ok(realF && realF.ok, 'real Hangzhou fork / highway-out infer, exit=' + (realF && realF.exit));
/* Safe fallback: a point well off the net must not invent a green line. */
var sea = { lat: 30.90, lon: 122.10, heading: 90 };
var miss = routeInfer.infer(store, sea, { kind: 'turn', dir: 'LEFT', dist: '120', unit: 'm' });
ok(miss && miss.ok === false, 'off-net pose fails safe (' + (miss && miss.reason) + ')');

console.log('manual route wins over infer');
var loc = new location.LocationProvider();
loc.setRoute([[120.15, 30.27], [120.16, 30.27], [120.17, 30.28]], 'phone-route', 'GCJ-02');
ok(loc.isManualRoute(Date.now()), 'setRoute from the phone is a fresh manual route');
ok(routeInfer.isFreshManual(loc, Date.now()), 'isFreshManual agrees');
ok(!routeInfer.isFreshManual(loc, Date.now() + 7 * 3600 * 1000), 'manual route expires after 6 hours');

if (fails) {
    console.error('test_zj_roads: ' + fails + ' failed');
    process.exit(1);
}
console.log('test_zj_roads: all ok');
