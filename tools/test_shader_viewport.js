'use strict';
/**
 * Regression for v2.4.7: road/glow shaders must not use gl_FragCoord,
 * clip-space v_clip must be divided in the FS (not the VS), UV must
 * cover 0..1 inside a shifted cluster-render viewport, and Demo mode
 * must hit real Hangzhou offline roads.
 */
var fs = require('fs');
var path = require('path');
var mesh = require('../src/vector_mesh.js');
var world = require('../src/demo_world.js');
var RoadStore = require('../src/road_store.js').RoadStore;

var failed = 0;
function ok(cond, msg) {
    if (cond) console.log('  ok  ' + msg);
    else { failed++; console.log('  FAIL  ' + msg); }
}

var ROOT = path.join(__dirname, '..');
var srcDir = path.join(ROOT, 'src');
var srcFiles = fs.readdirSync(srcDir).filter(function (n) { return /\.js$/.test(n); });

console.log('no gl_FragCoord in shipped shaders');
var i;
for (i = 0; i < srcFiles.length; i++) {
    var body = fs.readFileSync(path.join(srcDir, srcFiles[i]), 'utf8');
    ok(body.indexOf('gl_FragCoord') < 0, srcFiles[i] + ' has no gl_FragCoord');
}
ok(mesh.ROAD_VS.indexOf('v_clip = gl_Position.xyw') >= 0, 'ROAD_VS writes v_clip = gl_Position.xyw');
ok(mesh.ROAD_VS.indexOf('v_uv') < 0, 'ROAD_VS does not pre-divide a v_uv varying');
ok(mesh.ROAD_VS.indexOf('1e-6') < 0, 'ROAD_VS no longer uses a 1e-6 epsilon');
ok(mesh.ROAD_FS.indexOf('v_clip') >= 0, 'ROAD_FS reads v_clip');
ok(mesh.GLOW_FS.indexOf('v_clip') >= 0, 'GLOW_FS reads v_clip');
ok(mesh.ROAD_FS.indexOf('max(v_clip.z, 1e-4)') >= 0, 'ROAD_FS divides by max(w, 1e-4)');
ok(mesh.GLOW_FS.indexOf('max(v_clip.z, 1e-4)') >= 0, 'GLOW_FS divides by max(w, 1e-4)');
ok(mesh.ROAD_FS.indexOf('u_res') < 0, 'ROAD_FS no longer depends on u_res');
ok(mesh.GLOW_FS.indexOf('u_res') < 0, 'GLOW_FS no longer depends on u_res');
ok(mesh.ROAD_VS.indexOf('u_res') < 0, 'ROAD_VS has no u_res');

console.log('NDC v_uv covers 0..1 regardless of viewport offset');
/* NDC corners of the layer: clip.xy = ±w, so uv is 0 or 1. */
var bl = mesh.clipToLayerUv(-1, -1, 1);
var br = mesh.clipToLayerUv(1, -1, 1);
var tl = mesh.clipToLayerUv(-1, 1, 1);
var tr = mesh.clipToLayerUv(1, 1, 1);
var mid = mesh.clipToLayerUv(0, 0, 1);
ok(Math.abs(bl.x) < 1e-9 && Math.abs(bl.y) < 1e-9, 'NDC bottom-left → uv (0,0), got ' + bl.x + ',' + bl.y);
ok(Math.abs(tr.x - 1) < 1e-9 && Math.abs(tr.y - 1) < 1e-9, 'NDC top-right → uv (1,1)');
ok(Math.abs(br.x - 1) < 1e-9 && Math.abs(br.y) < 1e-9, 'NDC bottom-right → uv (1,0)');
ok(Math.abs(tl.x) < 1e-9 && Math.abs(tl.y - 1) < 1e-9, 'NDC top-left → uv (0,1)');
ok(Math.abs(mid.x - 0.5) < 1e-9 && Math.abs(mid.y - 0.5) < 1e-9, 'NDC centre → uv (0.5,0.5)');
var tiny = mesh.clipToLayerUv(0, 0, 1e-9);
ok(isFinite(tiny.x) && isFinite(tiny.y), 'near-zero clip w stays finite');

/* Real iDrive 7 HUD: target 800×480, default layer 420×220 at (100,90)
   top-left. RAMSES viewport origin is lower-left: y = 480 - (90+220) = 170. */
var vp = { x: 100, y: 170, w: 420, h: 220 };
var centre = mesh.layerUvFromViewport(100 + 210, 170 + 110, vp);
ok(Math.abs(centre.x - 0.5) < 1e-9 && Math.abs(centre.y - 0.5) < 1e-9,
    'shifted viewport centre maps to 0.5,0.5 (got ' + centre.x + ',' + centre.y + ')');
var vpBl = mesh.layerUvFromViewport(100, 170, vp);
var vpTr = mesh.layerUvFromViewport(100 + 420, 170 + 220, vp);
ok(Math.abs(vpBl.x) < 1e-9 && Math.abs(vpBl.y) < 1e-9, 'viewport lower-left is uv 0,0');
ok(Math.abs(vpTr.x - 1) < 1e-9 && Math.abs(vpTr.y - 1) < 1e-9, 'viewport upper-right is uv 1,1');

/* Old gl_FragCoord / u_res path would have been (fx/420, fy/220) = (310/420, 280/220) ≈ (0.74, 1.27)
   and topFade would discard the centre. The new fade at uv 0.5,0.5 must stay bright. */
var oldUvX = (100 + 210) / 420;
var oldUvY = (170 + 110) / 220;
ok(oldUvY > 0.995, 'old gl_FragCoord path puts the layer centre past uv.y=1 (got ' + oldUvY.toFixed(3) + ')');
ok(mesh.screenFade(centre.x, centre.y) > 0.7,
    'new fade at layer centre stays high, got ' + mesh.screenFade(centre.x, centre.y).toFixed(3));
ok(mesh.screenFade(oldUvX, oldUvY) < 0.05,
    'the old (wrong) UV would still be faded out, got ' + mesh.screenFade(oldUvX, oldUvY).toFixed(3));

console.log('w<0 near-plane crossing keeps the near pavement');
/* Triangle with one vertex behind the camera (w=-1) and one in front (w=2).
   A fragment 70% toward the front vertex has interpolated w = 1.1 > 0.
   FS uv = xy / max(w, 1e-4) stays in range; interpolating a pre-divided
   v_uv from the behind vertex would be the (wrong) 1/w^2 path. */
var xa = 0.4, ya = 0.2, wa = -1;
var xb = 0.0, yb = 0.0, wb = 2;
var tVis = 0.7;
var xi = xa + (xb - xa) * tVis, yi = ya + (yb - ya) * tVis, wi = wa + (wb - wa) * tVis;
var uvVis = mesh.clipToLayerUv(xi, yi, wi);
ok(wi > 1, 'visible fragment interpolated w stays positive (' + wi.toFixed(3) + ')');
ok(uvVis.x > 0 && uvVis.x < 1 && uvVis.y > 0 && uvVis.y < 1,
    'near-side UV stays in 0..1, got ' + uvVis.x.toFixed(3) + ',' + uvVis.y.toFixed(3));
var fadeVis = mesh.screenFade(uvVis.x, uvVis.y);
ok(fadeVis > 0.2, 'near-side fragment is not discarded by the fade, fade=' + fadeVis.toFixed(3));
var tNear = (0.05 - wa) / (wb - wa);
var xn = xa + (xb - xa) * tNear, yn = ya + (yb - ya) * tNear, wn = wa + (wb - wa) * tNear;
var uvNear = mesh.clipToLayerUv(xn, yn, wn);
ok(wn > 0 && wn < 0.1, 'w just in front of the camera is ' + wn.toFixed(4));
ok(isFinite(uvNear.x) && isFinite(uvNear.y), 'w=0.05 UV is finite');
var behind = mesh.clipToLayerUv(0, 0, -0.5);
ok(isFinite(behind.x) && isFinite(behind.y), 'negative w is clamped to 1e-4, UV stays finite');
ok(Math.abs(mesh.clipToLayerUv(0, 0, 1).x - 0.5) < 1e-9 &&
    Math.abs(mesh.clipToLayerUv(0, 0, 1).y - 0.5) < 1e-9,
    'clip centre with w=1 is UV (0.5, 0.5) in the (100,170,420,220) mapping');

console.log('optical HUD greys stay below the saturated green route');
ok(Math.abs(mesh.GREY.r - 115 / 255) < 1e-9 && Math.abs(mesh.GREY.g - 128 / 255) < 1e-9 &&
    Math.abs(mesh.GREY.b - 142 / 255) < 1e-9,
    'grey is rgb(115,128,142) (got ' + Math.round(mesh.GREY.r * 255) + ',' + Math.round(mesh.GREY.g * 255) + ',' + Math.round(mesh.GREY.b * 255) + ')');
ok(mesh.GREY_LINK.r < mesh.GREY.r && mesh.GREY_LINK.g < mesh.GREY.g, 'link roads are one step darker');
ok(Math.abs(mesh.CORE.r - 0x10 / 255) < 1e-9 && Math.abs(mesh.CORE.g - 0xF0 / 255) < 1e-9 &&
    Math.abs(mesh.CORE.b - 0x78 / 255) < 1e-9, 'core green is #10F078');
ok(mesh.CORE.g > mesh.GREY.g + 0.3, 'green channel outshines grey (G core=' + mesh.CORE.g.toFixed(3) + ' grey=' + mesh.GREY.g.toFixed(3) + ')');
ok(mesh.CORE.r < 0.12, 'core red channel stays low so daytime sky add keeps a saturated green');
ok(mesh.ROAD_MIN_PX >= 1.4 && mesh.ROAD_MIN_PX <= 1.5, 'background road min width is 1.4–1.5 px (' + mesh.ROAD_MIN_PX + ')');
ok(mesh.ROUTE_MIN_PX / mesh.ROAD_MIN_PX >= 1.6 && mesh.ROUTE_MIN_PX / mesh.ROAD_MIN_PX <= 2.05,
    'main route is 1.6–2× background width (' + (mesh.ROUTE_MIN_PX / mesh.ROAD_MIN_PX).toFixed(2) + '×)');

console.log('Hangzhou live demo hits real offline roads');
ok(world.ORIGIN_LAT > 30.2 && world.ORIGIN_LAT < 30.4, 'origin latitude is Hangzhou (' + world.ORIGIN_LAT + ')');
ok(world.ORIGIN_LON > 120.0 && world.ORIGIN_LON < 120.4, 'origin longitude is Hangzhou (' + world.ORIGIN_LON + ')');
ok(world.ORIGIN_LAT < 31.0, 'origin is no longer Shanghai');
var store = new RoadStore({ log: { info: function () {}, warn: function () {} } });
store.loadDir();
var live = world.prepareLiveDemo(store, 120);
ok(live && live.ok, 'prepareLiveDemo ok (' + (live && live.reason || '') + ')');
ok(live.roadCount >= 10, 'nearby real roads=' + (live && live.roadCount));
ok(live.routePts && live.routePts.length >= 20, 'live green route has ' + (live.routePts && live.routePts.length) + ' pts');
ok(live.motionPath && live.motionPath.length >= 50, 'motion path samples=' + (live.motionPath && live.motionPath.length));
if (live && live.ok && live.pose) {
    store.ensureAround(live.pose);
    var q = store.query(live.pose);
    ok(q.count >= 8, 'query at demo pose returns ' + q.count + ' real roads');
    var local = store.routeToLocal(live.pose, live.routePts);
    ok(local.length >= 20, 'route projects into the car frame (' + local.length + ')');
    var scene = mesh.buildScene(q.roads, local, {});
    ok(mesh.isValidGeom(scene.roadsLow || scene.roads), 'Hangzhou roads geom valid');
    ok(mesh.isValidGeom(scene.core), 'Hangzhou route core geom valid');
    ok(scene.roads && (scene.roadsLow || scene.roads).indices.length >= 3, 'Hangzhou roads have triangles');
}

if (failed) {
    console.error('test_shader_viewport: ' + failed + ' failed');
    process.exit(1);
}
console.log('test_shader_viewport: all ok');
