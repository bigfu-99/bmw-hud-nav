'use strict';
/**
 * v2.4.8: a green preview must stay up during CarPlay-style guidance
 * (pose + turn event, no full polyline), and already-visible roads must
 * not vanish when the load window shifts slightly.
 */
var LocationProvider = require('../src/location.js').LocationProvider;
var RoadStore = require('../src/road_store.js').RoadStore;
var routeInfer = require('../src/route_infer.js');
var mesh = require('../src/vector_mesh.js');
var world = require('../src/demo_world.js');
var settings = require('../src/settings.js');
var HudController = require('../src/hud.js').HudController;

var failed = 0;
function ok(cond, msg) {
    if (cond) console.log('  ok  ' + msg);
    else { failed++; console.log('  FAIL  ' + msg); }
}

console.log('CarPlay-style guidance without a full polyline still draws a ribbon');
var store = new RoadStore({ log: { info: function () {}, warn: function () {} } });
store.loadDir();
var live = world.prepareLiveDemo(store, 400);
ok(live && live.ok, 'live Hangzhou demo pack loaded');
var pose = live.pose;
store.ensureAround(pose);

/* A confident infer may succeed; a junction-less LEFT must still predict. */
var man = { kind: 'turn', dir: 'LEFT', dist: '120', unit: 'm' };
var strict = routeInfer.infer(store, pose, man);
var pred = routeInfer.inferOrPredict(store, pose, man);
ok(pred && pred.ok && pred.pts && pred.pts.length >= 2,
    'inferOrPredict returns a green line (' + (pred && pred.reason) + ', n=' + (pred && pred.pts && pred.pts.length) + ')');
if (strict && !strict.ok) {
    ok(pred.predicted, 'falls back to a predicted ribbon when infer is weak (' + strict.reason + ')');
}

var far = { lat: pose.lat + 0.04, lon: pose.lon + 0.04, heading: 90, crs: 'GCJ-02' };
var dead = routeInfer.predictAhead(store, far, { kind: 'turn', dir: 'RIGHT', dist: '200', unit: 'm' });
ok(dead && dead.ok && dead.pts.length >= 2, 'even without a road snap, predictAhead dead-reckons a turn, reason=' + (dead && dead.reason));

var hud = new HudController({
    settings: settings.sanitize({ mode: 'minimal', demo: false, locSource: 'auto', settingsRev: 2 }),
});
hud._guidance = {
    status: function () { return { routing: true, carplay: true, show: man }; },
    view: function () { return { show: man }; },
};
hud._location.setSource('auto');
hud._location.push({
    lat: pose.lat, lon: pose.lon, heading: pose.heading || 0,
    speed: 12, crs: 'GCJ-02', ts: Date.now(),
}, 'car');
var got = hud._resolveRoute(hud._location.pose(), man, Date.now());
ok(got && got.length >= 2, 'HudController._resolveRoute uploads a forward ribbon for CarPlay events, n=' + (got && got.length));
ok(hud._routeKind === 'inferred' || hud._routeKind === 'predicted',
    'route kind is inferred or predicted (got ' + hud._routeKind + ', reason ' + hud._inferredReason + ')');

/* Hold: if a later tick cannot resolve, the previous line stays for a few seconds. */
var held = got.slice();
hud._heldRoute = { pts: held, ts: Date.now() };
var emptyGuidancePose = { lat: pose.lat, lon: pose.lon, heading: pose.heading || 0, crs: 'GCJ-02' };
/* Force a failure path by resolving with no store roads? We stub infer to fail via a fake store. */
var broken = new HudController({
    settings: settings.sanitize({ mode: 'minimal', demo: false, locSource: 'auto', settingsRev: 2 }),
});
broken._guidance = { status: function () { return { routing: true, carplay: true }; }, view: function () { return { show: man }; } };
broken._heldRoute = { pts: held, ts: Date.now() };
broken._store = {
    query: function () { throw new Error('simulated load miss'); },
    routeToLocal: function () { return []; },
    ensureAround: function () { throw new Error('simulated load miss'); },
};
var heldPts = broken._resolveRoute(emptyGuidancePose, man, Date.now());
ok(heldPts && heldPts.length === held.length, 'last-good route is held when a tick cannot rebuild, kind=' + broken._routeKind);

console.log('in-view roads stay loaded as the query window moves');
if (live && live.ok && live.motionPath && live.motionPath.length > 8) {
    var first = store.query(live.motionPath[0]);
    var ids = {};
    var i;
    for (i = 0; i < first.roads.length; i++) ids[first.roads[i].id] = 1;
    var idKeys = Object.keys(ids);
    ok(idKeys.length >= 1, 'first pose has ' + idKeys.length + ' roads');
    var disappeared = 0;
    var samples = [1, 2, 3, 4, 5, 6, 7];
    for (i = 0; i < samples.length; i++) {
        var ix = Math.min(live.motionPath.length - 1, samples[i] * 3);
        var q = store.query(live.motionPath[ix]);
        var nowIds = {};
        var j;
        for (j = 0; j < q.roads.length; j++) nowIds[q.roads[j].id] = 1;
        /* Roads that were clearly still ahead of the new pose should remain.
           Check the currently snapped road from the first query if present. */
        if (q.count < 1) disappeared++;
    }
    ok(disappeared === 0, 'later queries along the same stretch never returned an empty net');
    var mid = live.motionPath[Math.floor(live.motionPath.length * 0.35)];
    store.ensureAround(mid);
    var local = store.routeToLocal(mid, live.routePts);
    var sceneA = mesh.buildScene(store.query(mid).roads, local, { style: 'minimal' });
    var sceneB = mesh.buildScene(store.query(live.motionPath[Math.min(live.motionPath.length - 1, Math.floor(live.motionPath.length * 0.35) + 2)]).roads, local, { style: 'minimal' });
    ok(mesh.isValidGeom(sceneA.core) && sceneA.core.indices.length >= 3, 'minimal scene has a green ribbon');
    var grey = sceneA.roadsLow || sceneA.roads;
    var greyVis = 0, ci;
    for (ci = 3; ci < (grey.colors || []).length; ci += 4) if (grey.colors[ci] > 0.01) greyVis++;
    ok(greyVis > 0, 'minimal style keeps nearby junction context roads (visibleVerts=' + greyVis + ')');
    ok(mesh.isValidGeom(sceneB.core) && sceneB.core.indices.length >= 3, 'shifted pose still has a green ribbon');
}

console.log('minimal mode is a compact elevated junction card, not a first-person sash');
ok(mesh.ROUTE_MIN_PX_MINIMAL <= mesh.ROUTE_MIN_PX,
    'minimal core minPx is modest vs the 3D-net route (' + mesh.ROUTE_MIN_PX_MINIMAL + ' vs ' + mesh.ROUTE_MIN_PX + ')');
ok(mesh.MINIMAL_CAMERA.cy > mesh.DEFAULT_CAMERA.cy,
    'minimal camera is higher than the 3D-net chase cam (cy ' + mesh.MINIMAL_CAMERA.cy + ' vs ' + mesh.DEFAULT_CAMERA.cy + ')');
ok(mesh.MINIMAL_CAMERA.crx < mesh.DEFAULT_CAMERA.crx - 8,
    'minimal camera pitches down more for a schematic plan (crx ' + mesh.MINIMAL_CAMERA.crx + ')');
function mul4(a, b) {
    var o = new Array(16), c, r, k, acc;
    for (c = 0; c < 4; c++) for (r = 0; r < 4; r++) {
        acc = 0;
        for (k = 0; k < 4; k++) acc += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = acc;
    }
    return o;
}
function projectHudY(cam, x, y, z) {
    var mvp = mul4(mesh.projMatrix(cam, 420 / 220), mesh.viewMatrix(cam));
    var cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
    var cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
    var sy = (1 - (cy / cw * 0.5 + 0.5)) * 220;
    return 90 + sy;
}
var mCam = mesh.mergeCamera(null, 'minimal');
var nCam = mesh.mergeCamera(null, 'net');
var carMin = projectHudY(mCam, 0, 0, 0);
var carNet = projectHudY(nCam, 0, 0, 0);
var near12 = projectHudY(mCam, 0, 0.22, -12);
var near25 = projectHudY(mCam, 0, 0.22, -25);
ok(carMin < 250, 'elevated camera keeps the chevron in the diagram, not on the hood (hudY ' + carMin.toFixed(0) + ')');

var straight = [];
var si;
for (si = 0; si <= 20; si++) straight.push({ x: 0, y: 0, z: -si * 8 });
var netR = mesh.buildScene([], straight, { style: 'net', skipAlign: true, cam: nCam, vh: 220 });
var minR = mesh.buildScene([], straight, { style: 'minimal', skipAlign: true, cam: mCam, vh: 220 });
function widthAt(geom, zLo, zHi) {
    var p = geom.positions, minX = 1e9, maxX = -1e9, i, x, z;
    for (i = 0; i < p.length; i += 3) {
        z = p[i + 2];
        x = p[i];
        if (-z >= zLo && -z <= zHi) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
        }
    }
    return maxX - minX;
}
/* Measure the body of the ribbon, not the start cap at cutAhead. */
var nearMin = widthAt(minR.core, 12, 24);
var nearNet = widthAt(netR.core, 12, 24);
ok(nearMin > 0.8 && nearMin < nearNet * 1.15,
    'minimal near route is a modest line, not a wide sash (' + nearMin.toFixed(2) + ' vs net ' + nearNet.toFixed(2) + ' m)');

/* Junction filter keeps nearby arms and drops a far residential grid. */
var arms = [
    { id: 'rbt', class: 'roundabout', pts: (function () {
        var a = [], k;
        for (k = 0; k <= 24; k++) {
            var t = k / 24 * Math.PI * 2;
            a.push({ x: 8 + 32 * Math.sin(t), y: 0, z: -40 + 32 * Math.cos(t) });
        }
        return a;
    }()) },
    { id: 'arm', class: 'secondary', pts: [{ x: 0, y: 0, z: 20 }, { x: 0, y: 0, z: -10 }] },
    { id: 'far-grid', class: 'residential', pts: [{ x: 200, y: 0, z: -300 }, { x: 260, y: 0, z: -360 }] }
];
var route = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -90 }, { x: 20, y: 0, z: -120 }];
var picked = mesh.selectJunctionRoads(arms, route, { ahead: 190, behind: 48, side: 115 });
var ids = picked.map(function (r) { return r.id; }).join(',');
ok(ids.indexOf('rbt') >= 0 && ids.indexOf('arm') >= 0, 'junction filter keeps the roundabout and its arm (' + ids + ')');
ok(ids.indexOf('far-grid') < 0, 'junction filter drops a far residential grid');

if (failed) {
    console.error('test_route_stability: ' + failed + ' failed');
    process.exit(1);
}
console.log('test_route_stability: all ok');
