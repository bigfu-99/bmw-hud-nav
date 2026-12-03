'use strict';
/**
 * Review stills for v2.4.9: compact junction card from a real Hangzhou
 * packed-road intersection, composited onto a 1:1 iDrive 7 HUD (800×480)
 * black plate and a daytime windshield.
 *
 *   node tools/preview_hud_review.js
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var mesh = require('../src/vector_mesh.js');
var world = require('../src/demo_world.js');
var RoadStore = require('../src/road_store.js').RoadStore;
var render = require('../src/render.js');

var ROOT = path.join(__dirname, '..');
var OUT = path.join(ROOT, 'preview');
var HUD_W = 800;
var HUD_H = 480;
var MESH_X = 100;
var MESH_Y = 230;
var MESH_W = mesh.MESH_W; /* 420 */
var MESH_H = mesh.MESH_H; /* 220 */

function crc32(buf) {
    var table = crc32._t;
    if (!table) {
        table = crc32._t = new Uint32Array(256);
        var n, c, k;
        for (n = 0; n < 256; n++) {
            c = n;
            for (k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            table[n] = c >>> 0;
        }
    }
    var crc = 0xffffffff, i;
    for (i = 0; i < buf.length; i++) crc = (table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
    return (crc ^ 0xffffffff) >>> 0;
}
function u32(n) {
    var b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0, 0);
    return b;
}
function chunk(type, data) {
    var typ = Buffer.from(type);
    var crc = crc32(Buffer.concat([typ, data]));
    return Buffer.concat([u32(data.length), typ, data, u32(crc)]);
}
function writePng(file, w, h, rgba) {
    var rows = [];
    var y;
    for (y = 0; y < h; y++) rows.push(Buffer.concat([Buffer.from([0]), rgba.slice(y * w * 4, (y + 1) * w * 4)]));
    var ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    var png = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 6 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
    fs.writeFileSync(file, png);
    console.log('wrote ' + file + ' (' + w + 'x' + h + ', ' + png.length + ' bytes)');
}

function dayWindshield(w, h) {
    var buf = Buffer.alloc(w * h * 4);
    var x, y;
    for (y = 0; y < h; y++) {
        var v = y / (h - 1);
        for (x = 0; x < w; x++) {
            var u = x / (w - 1);
            var r, g, b;
            if (v < 0.46) {
                var sky = 1 - v / 0.46;
                r = 118 + sky * 52 + (u * 8);
                g = 148 + sky * 48;
                b = 178 + sky * 42;
            } else if (v < 0.52) {
                var hz = (v - 0.46) / 0.06;
                r = 170 + hz * 30;
                g = 168 + hz * 16;
                b = 158 - hz * 20;
            } else {
                var t = (v - 0.52) / 0.48;
                var dash = Math.max(0, (v - 0.82) / 0.18);
                r = 62 + t * 28 + dash * 40;
                g = 66 + t * 24 + dash * 32;
                b = 68 + t * 18 + dash * 20;
                var lane = Math.abs(((u - 0.5) * 7) % 1 - 0.5);
                if (v > 0.62 && v < 0.80 && lane < 0.06) { r += 18; g += 16; b += 10; }
            }
            /* windscreen reflection */
            var sheen = Math.max(0, 1 - Math.abs(u - 0.38) * 3.0) * Math.max(0, 1 - Math.abs(v - 0.28) * 3.2) * 22;
            r += sheen; g += sheen; b += sheen * 0.9;
            var i = (y * w + x) * 4;
            buf[i] = Math.max(0, Math.min(255, r));
            buf[i + 1] = Math.max(0, Math.min(255, g));
            buf[i + 2] = Math.max(0, Math.min(255, b));
            buf[i + 3] = 255;
        }
    }
    return buf;
}

function over(dst, dw, dh, src, sw, sh, x0, y0) {
    var x, y;
    for (y = 0; y < sh; y++) {
        var dy = y0 + y;
        if (dy < 0 || dy >= dh) continue;
        for (x = 0; x < sw; x++) {
            var dx = x0 + x;
            if (dx < 0 || dx >= dw) continue;
            var si = (y * sw + x) * 4;
            var sa = src[si + 3] / 255;
            if (sa <= 0.002) continue;
            var di = (dy * dw + dx) * 4;
            var da = dst[di + 3] / 255;
            var outA = sa + da * (1 - sa);
            if (outA <= 0) continue;
            var inv = 1 / outA;
            dst[di] = Math.round((src[si] * sa + dst[di] * da * (1 - sa)) * inv);
            dst[di + 1] = Math.round((src[si + 1] * sa + dst[di + 1] * da * (1 - sa)) * inv);
            dst[di + 2] = Math.round((src[si + 2] * sa + dst[di + 2] * da * (1 - sa)) * inv);
            dst[di + 3] = Math.round(outA * 255);
        }
    }
}

function overAdditive(dst, dw, dh, src, sw, sh, x0, y0) {
    var x, y;
    for (y = 0; y < sh; y++) {
        var dy = y0 + y;
        if (dy < 0 || dy >= dh) continue;
        for (x = 0; x < sw; x++) {
            var dx = x0 + x;
            if (dx < 0 || dx >= dw) continue;
            var si = (y * sw + x) * 4;
            var sa = src[si + 3] / 255;
            if (sa <= 0.002) continue;
            var di = (dy * dw + dx) * 4;
            dst[di]     = Math.min(255, Math.round(dst[di]     + src[si]     * sa));
            dst[di + 1] = Math.min(255, Math.round(dst[di + 1] + src[si + 1] * sa));
            dst[di + 2] = Math.min(255, Math.round(dst[di + 2] + src[si + 2] * sa));
            dst[di + 3] = 255;
        }
    }
}

function renderView(w, h, pose, routePts, store) {
    var q = store.query(pose);
    var route = store.routeToLocal(pose, routePts);
    var cam = mesh.mergeCamera(null, 'minimal');
    var scene = mesh.buildScene(q.roads, route, { cam: cam, vh: h, style: 'minimal' });
    cam = (scene.window && scene.window.cam) || cam;
    var buf = Buffer.alloc(w * h * 4);
    mesh.rasterize(scene, cam, w, h, buf, null, { ssaa: 2 });
    return { buf: buf, roads: q.count, route: route.length, scene: scene };
}

function composeHud(drawn, maneuver, glass) {
    var aw = render.ARROW_W;
    var ah = render.ARROW_H;
    var arrow = render.renderFrame({ maneuver: maneuver, arrowOnly: true, w: aw, h: ah });
    var dst = glass ? dayWindshield(HUD_W, HUD_H) : Buffer.alloc(HUD_W * HUD_H * 4);
    var blit = glass ? overAdditive : over;
    blit(dst, HUD_W, HUD_H, drawn.buf, MESH_W, MESH_H, MESH_X, MESH_Y);
    blit(dst, HUD_W, HUD_H, arrow, aw, ah, HUD_W - aw - 18, Math.round((HUD_H - ah) * 0.40));
    return dst;
}


if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);

var store = new RoadStore({ log: { info: function () {}, warn: console.warn } });
store.loadDir();
var live = world.prepareLiveDemo(store, 600);
if (!live || !live.ok) {
    console.error('prepareLiveDemo failed: ' + ((live && live.reason) || 'unknown'));
    process.exit(1);
}

function frameFrom(pose, routePts, maneuver) {
    store.ensureAround(pose);
    var drawn = renderView(MESH_W, MESH_H, pose, routePts, store);
    return { pose: pose, maneuver: maneuver, drawn: drawn };
}

function badgeOf(man) {
    if (!man || !man.dir) return '?';
    return man.dir + ' ' + man.dist + (man.unit || '');
}

var rbtMan = world.maneuverFromRoute(live.routePts, live.pose, 120);
if (rbtMan && live.junctionKind === 'roundabout') rbtMan.kind = 'roundabout';
if (rbtMan && rbtMan.lanes) delete rbtMan.lanes;
var rbt = frameFrom(live.pose, live.routePts, rbtMan);
writePng(path.join(OUT, 'hud_black_800x480.png'), HUD_W, HUD_H, composeHud(rbt.drawn, rbt.maneuver, false));
writePng(path.join(OUT, 'hud_windshield_day_800x480.png'), HUD_W, HUD_H, composeHud(rbt.drawn, rbt.maneuver, true));
writePng(path.join(OUT, 'mesh_black_420x220.png'), MESH_W, MESH_H, rbt.drawn.buf);

/* A second real pose on the same packed route (or the first clear
   turn along the motion path). Never invent a lane row. */
var turnPick = world.findPoseWithTurn(live.routePts, live.motionPath, true);
var turnPose = (turnPick && turnPick.pose) || live.pose;
var turnMan = (turnPick && turnPick.maneuver) || rbtMan;
/* Prefer a closer turn (40–100 m) so the card still reads as a junction. */
if (live.motionPath && live.motionPath.length) {
    var i, rec, metres, along, hd, best = null, bestScore = 1e9;
    var startPt = live.routePts[0];
    var coords = require('../src/coords.js');
    for (i = 0; i < live.motionPath.length; i++) {
        rec = world.maneuverFromRoute(live.routePts, live.motionPath[i], 120);
        if (!rec || rec.dir === 'STRAIGHT_ON') continue;
        if (/UTURN/.test(rec.dir || '')) continue;
        if (rec.delta != null && Math.abs(rec.delta) > 120) continue;
        metres = (rec.unit === 'km' ? parseFloat(rec.dist) * 1000 : parseFloat(rec.dist)) || 0;
        along = coords.distanceGcj(startPt.lat, startPt.lon, live.motionPath[i].lat, live.motionPath[i].lon);
        hd = live.motionPath[i].heading || 0;
        /* Stay on the south approach (not mid-ring, not so far back
           that a side road sits under the chevron). */
        if (along > 80) continue;
        if (!(hd <= 20 || hd >= 340)) continue;
        if (metres < 40 || metres > 70) continue;
        var score = Math.abs(metres - 50);
        if (score < bestScore) { bestScore = score; best = { pose: live.motionPath[i], maneuver: rec }; }
    }
    if (best) { turnPose = best.pose; turnMan = best.maneuver; }
    else { turnPose = live.pose; turnMan = rbtMan; }
}

if (turnMan && turnMan.lanes) delete turnMan.lanes;
if (turnMan && live.junctionKind === 'roundabout') turnMan.kind = 'roundabout';
var turn = frameFrom(turnPose, live.routePts, turnMan);
writePng(path.join(OUT, 'hud_turn_black_800x480.png'), HUD_W, HUD_H, composeHud(turn.drawn, turn.maneuver, false));
writePng(path.join(OUT, 'hud_turn_windshield_day_800x480.png'), HUD_W, HUD_H, composeHud(turn.drawn, turn.maneuver, true));

console.log('junction: ' + (live.junctionName || live.roadName || '?')
    + '  id=' + (live.junctionId || '')
    + '  GCJ-02 ' + Number(live.lat).toFixed(5) + ', ' + Number(live.lon).toFixed(5)
    + (live.radius ? '  r=' + Number(live.radius).toFixed(1) + 'm' : '')
    + '  entry=' + (live.entryName || '?')
    + '  exit=' + (live.exitName || '?'));
console.log('roundabout: nearby=' + rbt.drawn.roads + ', route=' + rbt.drawn.route + ', badge=' + badgeOf(rbt.maneuver)
    + '  pose=' + Number(live.pose.lat).toFixed(5) + ',' + Number(live.pose.lon).toFixed(5)
    + '  h=' + Number(live.pose.heading).toFixed(1));
console.log('turn: nearby=' + turn.drawn.roads + ', route=' + turn.drawn.route + ', badge=' + badgeOf(turn.maneuver)
    + '  pose=' + Number(turn.pose.lat).toFixed(5) + ',' + Number(turn.pose.lon).toFixed(5)
    + '  h=' + Number(turn.pose.heading || 0).toFixed(1));
