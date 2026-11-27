'use strict';
/**
 * Render the four official Vector 3D scenes (and a motion sequence) with
 * the same mesh builder, camera and shading as the head unit.
 *
 *   node tools/preview_vector3d.js
 *   node tools/preview_vector3d.js --motion
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var mesh = require('../src/vector_mesh.js');
var world = require('../src/demo_world.js');
var RoadStore = require('../src/road_store.js').RoadStore;
var render = require('../src/render.js');
var followCam = require('../src/follow_cam.js');
var coords = require('../src/coords.js');
var spawnSync = require('child_process').spawnSync;

var ROOT = path.join(__dirname, '..');
var PANEL_W = 540;
var PANEL_H = 280;
var MOTION_W = 1120;
var MOTION_H = 430;
var FPS = 30;
var SECONDS = 12;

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
}

function fill(buf, w, h, r, g, b, a) {
    var i;
    for (i = 0; i < w * h; i++) {
        buf[i * 4] = r; buf[i * 4 + 1] = g; buf[i * 4 + 2] = b; buf[i * 4 + 3] = a;
    }
}

function windshield(w, h) {
    var buf = Buffer.alloc(w * h * 4);
    var x, y;
    for (y = 0; y < h; y++) {
        var v = y / (h - 1);
        var sky = 1 - Math.min(1, v / 0.42);
        for (x = 0; x < w; x++) {
            var u = x / (w - 1);
            var sheen = Math.max(0, 1 - Math.abs(u - 0.52) * 2.2) * Math.max(0, 1 - Math.abs(v - 0.55) * 2.4);
            var r, g, b;
            if (v < 0.40) {
                r = 8 + sky * 14;
                g = 10 + sky * 16;
                b = 14 + sky * 20;
            } else {
                var t = (v - 0.40) / 0.60;
                r = 10 + t * 22 + sheen * 18;
                g = 12 + t * 18 + sheen * 16;
                b = 14 + t * 14 + sheen * 12;
            }
            /* faint wet-road streaks */
            var streak = (Math.sin((u * 18 + v * 3) * 3.1) * 0.5 + 0.5) * (v > 0.45 ? (v - 0.45) * 10 : 0);
            r += streak; g += streak * 0.9; b += streak * 0.7;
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
    /* HUD optical mix: glass.rgb + hud.rgb * alpha. Pure-black scrim stays
       invisible (adds nothing) instead of punching a dark plate. */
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

function blit(dst, dw, dh, src, sw, sh, x0, y0) {
    over(dst, dw, dh, src, sw, sh, x0, y0);
}

function renderScene(store, pose, w, h, withRoute, viewName, originPose) {
    var buildPose = originPose || pose;
    var q = store.query(buildPose);
    var pts = withRoute ? (viewName && world.routeFor ? world.routeFor(viewName) : world.routePts()) : [];
    var route = pts && pts.length ? store.routeToLocal(buildPose, pts) : [];
    var cam = mesh.mergeCamera(null);
    var scene = mesh.buildScene(q.roads, route, { cam: cam, vh: h });
    var xf = null;
    if (originPose) {
        var rel = followCam.followFromOrigin(originPose, pose);
        xf = mesh.followTransform(rel.dx, rel.dz, rel.dHeading);
    }
    var buf = Buffer.alloc(w * h * 4);
    mesh.rasterize(scene, cam, w, h, buf, xf, { ssaa: 2 });
    return buf;
}

function arrowLayer(maneuver, w, h) {
    return render.renderFrame({
        maneuver: maneuver,
        arrowOnly: true,
        idleMark: !maneuver,
        w: w,
        h: h,
    });
}

function composePanel(map, w, h, maneuver, glass) {
    var out = glass ? windshield(w, h) : Buffer.alloc(w * h * 4);
    if (glass) overAdditive(out, w, h, map, w, h, 0, 0);
    else over(out, w, h, map, w, h, 0, 0);
    if (maneuver) {
        var aw = 200, ah = 130;
        var arrow = arrowLayer(maneuver, aw, ah);
        var ax = w - aw - 22, ay = Math.round((h - ah) * 0.38);
        if (glass) overAdditive(out, w, h, arrow, aw, ah, ax, ay);
        else over(out, w, h, arrow, aw, ah, ax, ay);
    }
    return out;
}

function montage(panels, pw, ph, labels) {
    var cols = 4, rows = 2;
    var pad = 16, labelH = 28, titleH = 46;
    var W = cols * pw + (cols + 1) * pad;
    var H = titleH + rows * (ph + labelH) + (rows + 1) * pad;
    var out = Buffer.alloc(W * H * 4);
    fill(out, W, H, 8, 9, 12, 255);
    var i;
    for (i = 0; i < panels.length; i++) {
        var col = i % cols;
        var row = Math.floor(i / cols);
        var x = pad + col * (pw + pad);
        var y = titleH + pad + row * (ph + labelH + pad);
        blit(out, W, H, panels[i], pw, ph, x, y);
    }
    return { buf: out, w: W, h: H, labels: labels, titleH: titleH, pad: pad, pw: pw, ph: ph, labelH: labelH };
}

/* 5x7 bitmap font, caps + digits + a few punctuation */
var FONT = {
    ' ': [0, 0, 0, 0, 0, 0, 0],
    'A': [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
    'B': [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
    'C': [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
    'D': [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
    'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
    'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
    'G': [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0e],
    'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
    'I': [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
    'J': [0x01, 0x01, 0x01, 0x01, 0x11, 0x11, 0x0e],
    'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
    'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
    'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
    'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
    'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
    'P': [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
    'Q': [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
    'R': [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
    'S': [0x0e, 0x11, 0x10, 0x0e, 0x01, 0x11, 0x0e],
    'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
    'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
    'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
    'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
    'X': [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
    'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
    'Z': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
    '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
    '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
    '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
    '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
    '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
    '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
    '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
    '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
    '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
    '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
    '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04],
    ',': [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
    '-': [0x00, 0x00, 0x00, 0x0e, 0x00, 0x00, 0x00],
    '=': [0x00, 0x00, 0x0e, 0x00, 0x0e, 0x00, 0x00],
    ':': [0x00, 0x04, 0x00, 0x00, 0x04, 0x00, 0x00],
    '/': [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
    'x': [0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x00],
    '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
    '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
    ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
};

function drawBitmapText(dst, dw, dh, str, x, y, sc, r, g, b, a, align) {
    var s = String(str).toUpperCase();
    var i;
    var cw = 6 * sc;
    var tw = s.length * cw;
    var ox = x;
    if (align === 'center') ox = x - tw / 2;
    else if (align === 'right') ox = x - tw;
    for (i = 0; i < s.length; i++) {
        var glyph = FONT[s[i]] || FONT[' '];
        var row;
        var col;
        var px;
        var py;
        for (row = 0; row < 7; row++) {
            var bits = glyph[row];
            for (col = 0; col < 5; col++) {
                if (!(bits & (0x10 >> col))) continue;
                for (py = 0; py < sc; py++) {
                    for (px = 0; px < sc; px++) {
                        var tx = Math.round(ox + col * sc + px);
                        var ty = Math.round(y + row * sc + py);
                        if (tx < 0 || ty < 0 || tx >= dw || ty >= dh) continue;
                        var di = (ty * dw + tx) * 4;
                        dst[di] = r; dst[di + 1] = g; dst[di + 2] = b; dst[di + 3] = Math.round(a * 255);
                    }
                }
            }
        }
        ox += cw;
    }
}


function stamp(buf, w, h, str, x, y, sc, r, g, b) {
    drawBitmapText(buf, w, h, str, x, y, sc, r, g, b, 1, 'left');
}

function labelMontage(mon, title) {
    var buf = mon.buf, W = mon.w, H = mon.h;
    stamp(buf, W, H, title, mon.pad, 14, 2, 220, 224, 230);
    stamp(buf, W, H, 'TOP  pure black     BOTTOM  windshield glass     mint core + grey net + locked chevron', mon.pad, 32, 1, 150, 156, 164);
    var i;
    for (i = 0; i < mon.labels.length; i++) {
        var col = i % 4;
        var row = Math.floor(i / 4);
        var x = mon.pad + col * (mon.pw + mon.pad);
        var y = mon.titleH + mon.pad + row * (mon.ph + mon.labelH + mon.pad) + mon.ph + 8;
        stamp(buf, W, H, mon.labels[i], x, y, 1.6, 200, 206, 214);
    }
}

function main() {
    var doMotion = process.argv.indexOf('--motion') >= 0;
    var store = new RoadStore();
    store.addSet(world.toJson());
    console.log('roads loaded', store.count());

    var names = ['interchange', 'scurve', 'roundabout', 'cruise'];
    var labels = [
        '1  Multi-level interchange',
        '2  S-curve highway ramp',
        '3  Five-exit roundabout',
        '4  Cruise (roads only)',
        '1  On the windshield',
        '2  On the windshield',
        '3  On the windshield',
        '4  On the windshield',
    ];
    var panels = [];
    var i;
    var t0 = Date.now();
    for (i = 0; i < names.length; i++) {
        var pose = world.viewPose(names[i]);
        var map = renderScene(store, pose, PANEL_W, PANEL_H, pose.withRoute, names[i]);
        panels.push(composePanel(map, PANEL_W, PANEL_H, pose.maneuver, false));
        console.log('rendered ' + names[i] + ' (black) in ' + (Date.now() - t0) + ' ms');
        t0 = Date.now();
    }
    for (i = 0; i < names.length; i++) {
        var pose2 = world.viewPose(names[i]);
        var map2 = renderScene(store, pose2, PANEL_W, PANEL_H, pose2.withRoute, names[i]);
        panels.push(composePanel(map2, PANEL_W, PANEL_H, pose2.maneuver, true));
        console.log('rendered ' + names[i] + ' (glass) in ' + (Date.now() - t0) + ' ms');
        t0 = Date.now();
    }
    var mon = montage(panels, PANEL_W, PANEL_H, labels);
    labelMontage(mon, 'BMW-HUD-NAV  2.3.0   Vector 3D  -  metro-map roads, look-ahead spring');
    var outPng = path.join(ROOT, 'preview_vector3d_v23.png');
    writePng(outPng, mon.w, mon.h, mon.buf);
    writePng(path.join(ROOT, 'preview_vector3d.png'), mon.w, mon.h, mon.buf);
    console.log('wrote ' + outPng + ' ' + mon.w + 'x' + mon.h);

    if (!doMotion) return;

    var pathPoses = world.motionPath(FPS * SECONDS);
    var glass = windshield(MOTION_W, MOTION_H);
    var tmpDir = path.join('/tmp', 'bmw-hud-nav-v23-motion');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    var rawPath = path.join(tmpDir, 'frames.rgba');
    var fd = fs.openSync(rawPath, 'w');
    var frameSize = MOTION_W * MOTION_H * 4;
    var routeGcj = world.routeFor ? world.routeFor('interchange') : world.routePts();
    var spring = new followCam.LookAheadSpring({ wn: 5.2, lookAhead: 34, maxRate: 80 });
    var firstSnap = coords.snapPoseToRoute(pathPoses[0], routeGcj, 40) || pathPoses[0];
    var firstLook = followCam.lookAheadHeadingGcj(routeGcj, firstSnap.lat, firstSnap.lon, 34);
    spring.reset(firstLook != null ? firstLook : pathPoses[0].heading);
    var origin = null;
    var cached = null;
    var rebuilds = 0;
    var qaDir = path.join(tmpDir, 'qa');
    if (!fs.existsSync(qaDir)) fs.mkdirSync(qaDir);
    for (i = 0; i < pathPoses.length; i++) {
        var raw = pathPoses[i];
        var nowMs = 1000 + Math.round(i * (1000 / FPS));
        var snapped = coords.snapPoseToRoute(raw, routeGcj, 40) || raw;
        var targetH = followCam.lookAheadHeadingGcj(routeGcj, snapped.lat, snapped.lon, 34);
        if (targetH == null || !isFinite(targetH)) targetH = raw.heading;
        var p = {
            lat: snapped.lat,
            lon: snapped.lon,
            heading: spring.step(targetH, 1 / FPS),
            tangent: snapped.heading,
            speed: raw.speed,
            crs: raw.crs || 'GCJ-02',
            ts: nowMs,
            _t: raw._t,
        };
        var man;
        if (p._t < 0.45) man = { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: String(Math.max(0, Math.round(160 * (1 - p._t / 0.45)))), unit: 'm' };
        else if (p._t < 0.58) man = { kind: 'turn', dir: 'SLIGHT_LEFT', dist: String(Math.max(0, Math.round(80 * (1 - (p._t - 0.45) / 0.13)))), unit: 'm' };
        else man = { kind: 'roundabout', dir: 'LEFT', exit: 2, exitAngle: -60, side: 'LEFT', dist: String(Math.max(0, Math.round(70 * (1 - (p._t - 0.58) / 0.42)))), unit: 'm' };
        if (followCam.needsRebuild(origin, p, nowMs, { minDt: 1.0 })) {
            /* Build the mesh in the route-tangent frame so the green is
               snapped under the chevron. Spring heading only drives follow yaw. */
            origin = { lat: p.lat, lon: p.lon, heading: p.tangent != null ? p.tangent : p.heading, ts: nowMs };
            var q = store.query(origin);
            var rpts = world.routeFor ? world.routeFor('interchange') : world.routePts();
            var route = store.routeToLocal(origin, rpts);
            var cam = mesh.mergeCamera(null);
            cached = { scene: mesh.buildScene(q.roads, route, { cam: cam, vh: MOTION_H }), cam: cam };
            rebuilds++;
        }
        var rel = followCam.followFromOrigin(origin, p);
        var xf = mesh.followTransform(rel.dx, rel.dz, rel.dHeading);
        var mapF = Buffer.alloc(MOTION_W * MOTION_H * 4);
        mesh.rasterize(cached.scene, cached.cam, MOTION_W, MOTION_H, mapF, xf, { ssaa: 2 });
        var frame = Buffer.from(glass);
        overAdditive(frame, MOTION_W, MOTION_H, mapF, MOTION_W, MOTION_H, 0, 0);
        var aw = 200, ah = 130;
        overAdditive(frame, MOTION_W, MOTION_H, arrowLayer(man, aw, ah), aw, ah, MOTION_W - aw - 24, Math.round((MOTION_H - ah) * 0.38));
        fs.writeSync(fd, frame, 0, frameSize);
        if (i === 90 || i === 91 || i === 150 || i === 151 || i === 210 || i === 211 || i === 270 || i === 271) {
            writePng(path.join(qaDir, 'frame_' + i + '.png'), MOTION_W, MOTION_H, frame);
        }
        if (i % 30 === 0) console.log('motion frame ' + i + '/' + pathPoses.length + '  rebuilds=' + rebuilds + '  h=' + p.heading.toFixed(2));
    }
    fs.closeSync(fd);
    console.log('wrote ' + pathPoses.length + ' motion frames, mesh rebuilds=' + rebuilds + ', encoding');
    var mp4 = path.join(ROOT, 'preview_vector3d_v23_motion.mp4');
    var ff = spawnSync('ffmpeg', [
        '-y',
        '-f', 'rawvideo',
        '-pix_fmt', 'rgba',
        '-s', MOTION_W + 'x' + MOTION_H,
        '-r', String(FPS),
        '-i', rawPath,
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        '-crf', '18',
        '-preset', 'medium',
        mp4,
    ], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    if (ff.status !== 0) {
        console.error(ff.stderr);
        throw new Error('ffmpeg failed with status ' + ff.status);
    }
    try { fs.unlinkSync(rawPath); } catch (e) { /* ignore */ }
    console.log('wrote ' + mp4 + '  ' + fs.statSync(mp4).size + ' bytes');
}

main();
