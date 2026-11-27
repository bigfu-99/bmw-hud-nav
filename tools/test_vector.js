'use strict';
var assert = require('assert');
var coords = require('../src/coords.js');
var location = require('../src/location.js');
var RoadStore = require('../src/road_store.js').RoadStore;
var mesh = require('../src/vector_mesh.js');
var world = require('../src/demo_world.js');
var path = require('path');
var CarGps = require('../src/car_gps_stub.js');
var schematic = require('../src/schematic.js');
var followCam = require('../src/follow_cam.js');
var routeInfer = require('../src/route_infer.js');

var fails = 0;
function ok(cond, msg) {
    if (cond) console.log('  ok  ' + msg);
    else { console.error('  FAIL  ' + msg); fails++; }
}

console.log('coords');
var sh = { lat: 31.230416, lon: 121.473701 };
ok(!coords.outOfChina(sh.lat, sh.lon), 'Shanghai is in China');
var gcj = coords.wgsToGcj(sh.lat, sh.lon);
var back = coords.gcjToWgs(gcj.lat, gcj.lon);
ok(Math.abs(back.lat - sh.lat) < 1e-6 && Math.abs(back.lon - sh.lon) < 1e-6, 'WGS↔GCJ round-trip < 1e-6°');
ok(Math.abs(gcj.lat - sh.lat) > 1e-4 || Math.abs(gcj.lon - sh.lon) > 1e-4, 'GCJ is actually offset');
ok(coords.wrapHeading(-10) === 350, 'heading wrap');
ok(Math.abs(coords.headingDelta(350, 10) - 20) < 1e-9, 'heading delta crosses 0');
ok(Math.abs(coords.lerpHeading(350, 10, 0.5) - 0) < 1e-6, 'lerp heading across 0');
var poly = coords.parsePolyline('121.47,31.23;121.48,31.24');
ok(poly.length === 2 && poly[0].lon === 121.47 && poly[1].lat === 31.24, 'parse polyline string');
ok(coords.parsePolyline([[121.1, 31.2], [121.2, 31.3]]).length === 2, 'parse polyline array');
var nyc = coords.wgsToGcj(40.7, -74);
ok(nyc.lat === 40.7 && nyc.lon === -74, 'out-of-China unchanged');

console.log('location');
var loc = new location.LocationProvider();
loc.setSource('phone');
var p0 = loc.push({ lat: sh.lat, lon: sh.lon, heading: 350, speed: 10, crs: 'GCJ-02' });
ok(p0 && p0.crs === 'GCJ-02', 'push pose');
loc.push({ lat: sh.lat + 0.0002, lon: sh.lon, heading: 10, speed: 10, crs: 'GCJ-02', ts: Date.now() + 400 });
var t0 = Date.now();
var mid = loc.tick(t0);
ok(mid && mid.heading > 350 || mid.heading < 20, 'smoothed heading exists');
/* After several ticks heading should move toward 10 across 0. */
var i, last = mid;
for (i = 0; i < 30; i++) last = loc.tick(t0 + (i + 1) * 50);
ok(last.heading < 25 || last.heading > 345, 'heading interpolates across 0/360, got ' + last.heading);
ok(loc.setRoute([[121.47, 31.23], [121.48, 31.24]], 'test', 'GCJ-02') === 2, 'setRoute');
ok(loc.status().routePoints === 2, 'route in status');

console.log('car gps stub');
var stub = new CarGps.CarGpsStub({
    log: { info: function () {}, warn: function () {} },
    file: path.join(__dirname, 'no-such-car-gps.json'),
    config: { interfaceName: '', instance: '', field: '', backupField: '' },
});
ok(!stub.isConfigured(), 'empty config is not configured');
ok(stub.status().error, 'status explains it is not configured');
var live = new CarGps.CarGpsStub({ log: { info: function () {}, warn: function () {} } });
ok(live.isConfigured(), 'shipped car_gps.json is configured');

console.log('demo world + road store');
var json = world.toJson();
ok(json.roads.length > 20, 'demo has many roads (' + json.roads.length + ')');
var store = new RoadStore();
store.addSet(json);
var vp = world.viewPose('interchange');
var q = store.query(vp);
ok(q.count >= 5, 'interchange query returns roads (' + q.count + ')');
ok(q.roads[0].pts[0].x != null && q.roads[0].pts[0].z != null, 'local frame points');
var route = store.routeToLocal(vp, world.routePts());
ok(route.length >= 5, 'route projected');

console.log('vector mesh');
var scene = mesh.buildScene(q.roads, route, {});
ok(mesh.isValidGeom(scene.roads), 'roads geom valid, v=' + (scene.roads.positions.length / 3));
ok(mesh.isValidGeom(scene.glow), 'glow geom valid');
ok(mesh.isValidGeom(scene.core), 'core geom valid');
ok(mesh.isValidGeom(scene.car), 'car geom valid');
ok(scene.roads.indices.length >= 3, 'roads have triangles');
ok(mesh.ROAD_VS.indexOf('#version 100') === 0, 'VS starts with #version 100');
ok(mesh.ROAD_FS.indexOf('#version 100') === 0, 'FS starts with #version 100');
ok(mesh.ROAD_VS.indexOf('attribute vec3 a_position') >= 0, 'VS uses a_position');
ok(mesh.ROAD_VS.indexOf('attribute vec2 a_texcoord') >= 0, 'VS uses a_texcoord');
ok(mesh.ROAD_VS.indexOf('uniform mat4 u_mvp') >= 0, 'VS uses u_mvp');
ok(mesh.vertexCount(scene) < 65535, 'total vertices under 16-bit cap');

var w = 200, h = 120;
var buf = mesh.rasterize(scene, mesh.DEFAULT_CAMERA, w, h);
ok(buf.length === w * h * 4, 'raster size');
var lit = 0, green = 0, corners = 0, k;
for (k = 0; k < buf.length; k += 4) {
    if (buf[k + 3] > 20) lit++;
    if (buf[k + 1] > buf[k] + 15 && buf[k + 1] > 40 && buf[k + 3] > 20) green++;
}
function cornerA(x, y) { return buf[(y * w + x) * 4 + 3]; }
corners += cornerA(0, 0) + cornerA(w - 1, 0) + cornerA(0, h - 1) + cornerA(w - 1, h - 1);
ok(lit > 200, 'scene has lit pixels (' + lit + ')');
ok(green > 20, 'scene has green route pixels (' + green + ')');
ok(corners < 80, 'corners stay near transparent (sum A=' + corners + ')');


console.log('spline + snap + follow');
var zig = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: -40 },
    { x: -40, y: 0, z: -80 },
    { x: -40, y: 0, z: -120 },
];
function maxTurn(pts) {
    var i, max = 0;
    for (i = 1; i < pts.length - 1; i++) {
        var ax = pts[i].x - pts[i - 1].x, az = pts[i].z - pts[i - 1].z;
        var bx = pts[i + 1].x - pts[i].x, bz = pts[i + 1].z - pts[i].z;
        var la = Math.sqrt(ax * ax + az * az) || 1;
        var lb = Math.sqrt(bx * bx + bz * bz) || 1;
        var dot = (ax * bx + az * bz) / (la * lb);
        if (dot > 1) dot = 1;
        if (dot < -1) dot = -1;
        var ang = Math.acos(dot);
        if (ang > max) max = ang;
    }
    return max;
}
var rawTurn = maxTurn(zig);
var sm = mesh.smoothPolyline(zig, 12);
var smTurn = maxTurn(sm);
ok(sm.length > zig.length, 'smoothPolyline densifies, n=' + sm.length);
ok(smTurn < rawTurn * 0.55, 'Catmull-Rom cuts peak turn ' + rawTurn.toFixed(3) + ' -> ' + smTurn.toFixed(3));

var offsetRoute = [
    { x: 6, y: 0, z: 20 },
    { x: 6, y: 0, z: -10 },
    { x: 6, y: 0, z: -200 },
];
var snapped = mesh.alignWorld([], offsetRoute);
ok(snapped.snap.snapped, 'alignWorld snaps a 6 m offset route');
var near = mesh.projectOnPolyline(0, 0, snapped.route);
ok(near && near.d < 0.6, 'after snap the origin sits on the route (d=' + (near && near.d) + ')');
/* Green should run along -z (ahead). */
var end = snapped.route[snapped.route.length - 1];
ok(-end.z > 50 && Math.abs(end.x) < 8, 'snapped route heads forward, end=(' + end.x.toFixed(1) + ',' + end.z.toFixed(1) + ')');

var id = mesh.followTransform(0, 0, 0);
ok(id.tx === 0 && id.tz === 0 && id.ry === 0, 'identity follow transform');
var xf = mesh.followTransform(0, -12, 0);
var moved = mesh.applyFollowPoint(0, 0, -12, xf);
ok(Math.abs(moved.x) < 1e-6 && Math.abs(moved.z) < 1e-6, 'follow maps current car back to origin');

var sceneSnap = mesh.buildScene(store.query(vp).roads, store.routeToLocal(vp, world.routePts()), {});
ok(sceneSnap.snap && sceneSnap.snap.snapped, 'buildScene snaps interchange view onto the route');
ok(mesh.isValidGeom(sceneSnap.roadsLow) && mesh.isValidGeom(sceneSnap.underlay), 'new layered geoms valid');
ok(mesh.isValidGeom(sceneSnap.roadsHighStroke) && mesh.isValidGeom(sceneSnap.roadsHigh), 'elevated layers valid');
ok(mesh.PARTS.car === 7 && mesh.FOLLOW_PARTS.length === 6, 'seven-part layout with six follow parts');


console.log('schematic + follow cam');
/* Car-frame points use x / z (y is elevation). */
var corner = [{ x: 0, y: 0, z: 0 }, { x: 40, y: 0, z: 0 }, { x: 40, y: 0, z: 40 }];
var nice = schematic.beautifyCar(corner, { simplify: 2, radius: 12, spacing: 3, minAngle: 6 });
ok(nice.length > corner.length, 'fillet densifies a 90-degree corner, n=' + nice.length);
var startP = nice[0], endP = nice[nice.length - 1];
ok(Math.abs(startP.x) < 1e-6 && Math.abs(startP.z) < 1e-6, 'start locked at origin, got (' + startP.x + ',' + startP.z + ')');
ok(Math.abs(endP.x - 40) < 1e-6 && Math.abs(endP.z - 40) < 1e-6, 'end locked at (40,40), got (' + endP.x.toFixed(3) + ',' + endP.z.toFixed(3) + ')');
var midH = [];
var s;
var xyNice = nice.map(function (p) { return { x: p.x, y: p.z, z: p.y || 0 }; });
for (s = 0; s <= 80; s += 2) midH.push(schematic.headingAtLength(xyNice, s));
var hJumps = 0, hMax = 0, hi;
for (hi = 1; hi < midH.length; hi++) {
    var dh = Math.abs(coords.headingDelta(midH[hi - 1], midH[hi]));
    if (dh > hMax) hMax = dh;
    if (dh > 25) hJumps++;
}
ok(hJumps === 0 && hMax < 25, 'fillet heading is continuous, max step ' + hMax.toFixed(2) + ' over 2 m');

var spring = new followCam.LookAheadSpring({ wn: 5.2, lookAhead: 34, maxRate: 80 });
var path = world.motionPath(360);
spring.reset(path[0].heading);
var maxStep = 0, jumps15 = 0, fi, prevH = path[0].heading;
for (fi = 0; fi < path.length; fi++) {
    var hh = spring.step(path[fi].heading, 1 / 30);
    var step = Math.abs(coords.headingDelta(prevH, hh));
    if (step > maxStep) maxStep = step;
    if (step > 1.5) jumps15++;
    prevH = hh;
}
ok(maxStep < 1.8 && jumps15 === 0, '30 fps spring heading max ' + maxStep.toFixed(3) + ' deg/frame, jumps>1.5=' + jumps15);

var origin = { lat: path[0].lat, lon: path[0].lon, heading: path[0].heading, ts: 1000 };
var idRel = followCam.followFromOrigin(origin, origin);
ok(Math.abs(idRel.dx) < 1e-6 && Math.abs(idRel.dz) < 1e-6 && Math.abs(idRel.dHeading) < 1e-6, 'followFromOrigin identity');
ok(!followCam.needsRebuild(origin, origin, 1500, { minDt: 1.0 }), 'needsRebuild respects minDt');
ok(followCam.needsRebuild(origin, path[Math.floor(path.length * 0.7)], 4000, { minDt: 1.0 }), 'needsRebuild fires after leaving the buffer / maxAge');


console.log('route infer (synthetic Zhejiang grid)');
(function () {
    var olat = 30.27, olon = 120.15;
    var m = coords.metresPerDeg(olat);
    function pt(e, n) { return { lat: olat + n / m.lat, lon: olon + e / m.lon }; }
    function road(id, pts, name, cls) {
        return { id: id, class: cls || 'primary', name: name || '', pts: pts };
    }
    /* North-south stem + east-west cross at 200 m north, plus a slight-right fork. */
    var ns = [];
    var ew = [];
    var fork = [];
    var s;
    for (s = -80; s <= 420; s += 20) ns.push(pt(0, s));
    for (s = -220; s <= 220; s += 20) ew.push(pt(s, 200));
    for (s = 0; s <= 200; s += 20) fork.push(pt(s * 0.45, 200 + s));
    var roads = [
        road('ns', ns, '文三路'),
        road('ew', ew, '杨公堤'),
        road('fork', fork, '匝道', 'motorway_link'),
    ];
    var pose = { lat: olat, lon: olon, heading: 0 };
    var straight = routeInfer.infer(roads, pose, { kind: 'turn', dir: 'STRAIGHT_ON', dist: '200', unit: 'm' });
    ok(straight && straight.ok && straight.pts.length >= 3, 'straight infer draws a line, n=' + (straight && straight.pts && straight.pts.length) + ' reason=' + (straight && straight.reason));
    var left = routeInfer.infer(roads, pose, { kind: 'turn', dir: 'LEFT', dist: '200', unit: 'm', road: '杨公堤' });
    ok(left && left.ok, 'left infer succeeds (' + (left && left.reason) + ', exit=' + (left && left.exit) + ')');
    var right = routeInfer.infer(roads, pose, { kind: 'turn', dir: 'RIGHT', dist: '200', unit: 'm' });
    ok(right && right.ok, 'right infer succeeds (' + (right && right.reason) + ', exit=' + (right && right.exit) + ')');
    if (left && left.ok && right && right.ok) {
        var lEnd = left.pts[left.pts.length - 1], rEnd = right.pts[right.pts.length - 1];
        ok(lEnd.lon < olon && rEnd.lon > olon, 'left goes west and right goes east');
    }
    var slight = routeInfer.infer(roads, pose, { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: '200', unit: 'm' });
    ok(slight && slight.ok, 'fork / highway-out-right finds a branch (' + (slight && slight.reason) + ', exit=' + (slight && slight.exit) + ')');
    var miss = routeInfer.infer(roads, { lat: olat + 0.05, lon: olon + 0.05, heading: 90 }, { kind: 'turn', dir: 'LEFT', dist: '120', unit: 'm' });
    ok(miss && miss.ok === false, 'unmatched pose fails safe (' + (miss && miss.reason) + ')');
})();

if (fails) {
    console.error('test_vector: ' + fails + ' failed');
    process.exit(1);
}
console.log('test_vector: all ok');
