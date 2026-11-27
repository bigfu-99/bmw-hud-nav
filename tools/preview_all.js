'use strict';
/**
 * Full style sheet + motion demo, both from the real render.js core.
 *
 *   node tools/preview_all.js
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var { spawnSync, spawn } = require('child_process');
var render = require('../src/render.js');

var ROOT = path.join(__dirname, '..');
var STYLES_PNG = path.join(ROOT, 'preview_all_styles.png');
var MOTION_MP4 = path.join(ROOT, 'preview_motion.mp4');

var STYLES = [
    { title: 'STRAIGHT  450m', maneuver: { kind: 'turn', dir: 'STRAIGHT_ON', dist: '450', unit: 'm' } },
    { title: 'LEFT  200m', maneuver: { kind: 'turn', dir: 'LEFT', dist: '200', unit: 'm' } },
    { title: 'RIGHT  200m', maneuver: { kind: 'turn', dir: 'RIGHT', dist: '200', unit: 'm' } },
    { title: 'SLIGHT LEFT  180m', maneuver: { kind: 'turn', dir: 'SLIGHT_LEFT', dist: '180', unit: 'm' } },
    { title: 'SLIGHT RIGHT  180m', maneuver: { kind: 'turn', dir: 'SLIGHT_RIGHT', dist: '180', unit: 'm' } },
    { title: 'HARD LEFT  80m', maneuver: { kind: 'turn', dir: 'HARD_LEFT', dist: '80', unit: 'm' } },
    { title: 'HARD RIGHT  80m', maneuver: { kind: 'turn', dir: 'HARD_RIGHT', dist: '80', unit: 'm' } },
    { title: 'UTURN LEFT  80m', maneuver: { kind: 'turn', dir: 'UTURN_LEFT', dist: '80', unit: 'm' } },
    { title: 'UTURN RIGHT  80m', maneuver: { kind: 'turn', dir: 'UTURN_RIGHT', dist: '80', unit: 'm' } },
    { title: 'ROUNDABOUT EXIT 1  80m', maneuver: { kind: 'roundabout', dir: 'RIGHT', exit: 1, exitAngle: 80, side: 'RIGHT', dist: '80', unit: 'm' } },
    { title: 'ROUNDABOUT EXIT 2  80m', maneuver: { kind: 'roundabout', dir: 'RIGHT', exit: 2, exitAngle: 150, side: 'RIGHT', dist: '80', unit: 'm' } },
    { title: 'ROUNDABOUT EXIT 3  80m', maneuver: { kind: 'roundabout', dir: 'RIGHT', exit: 3, exitAngle: 220, side: 'RIGHT', dist: '80', unit: 'm' } },
    { title: 'HIGHWAY EXIT LEFT  150m', maneuver: { kind: 'branch', dir: 'HIGHWAY_OUT_LEFT', dist: '150', unit: 'm' } },
    { title: 'HIGHWAY EXIT RIGHT  150m', maneuver: { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: '150', unit: 'm' } },
    { title: 'HIGHWAY ENTER  160m', maneuver: { kind: 'branch', dir: 'HIGHWAY_IN_RIGHT', dist: '160', unit: 'm' } },
    { title: 'FORK LEFT  140m', maneuver: { kind: 'branch', dir: 'FORK_LEFT', dist: '140', unit: 'm' } },
    { title: 'FORK RIGHT  140m', maneuver: { kind: 'branch', dir: 'FORK_RIGHT', dist: '140', unit: 'm' } },
    { title: 'LANE CHANGE LEFT  100m', maneuver: { kind: 'lanechange', dir: 'LEFT', dist: '100', unit: 'm' } },
    { title: 'LANE CHANGE RIGHT  100m', maneuver: { kind: 'lanechange', dir: 'RIGHT', dist: '100', unit: 'm' } },
    { title: 'DESTINATION  15m', maneuver: { kind: 'destination', dir: 'NONE', dist: '15', unit: 'm' } },
];

var MOTION = [
    { title: 'LEFT', from: 350, to: 10, seconds: 3.0, maneuver: { kind: 'turn', dir: 'LEFT', unit: 'm' } },
    { title: 'ROUNDABOUT EXIT 2', from: 250, to: 10, seconds: 3.0, maneuver: { kind: 'roundabout', dir: 'RIGHT', exit: 2, exitAngle: 150, side: 'RIGHT', unit: 'm' } },
    { title: 'HIGHWAY EXIT RIGHT', from: 300, to: 20, seconds: 3.0, maneuver: { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', unit: 'm' } },
    { title: 'UTURN LEFT', from: 180, to: 10, seconds: 2.5, maneuver: { kind: 'turn', dir: 'UTURN_LEFT', unit: 'm' } },
    { title: 'DESTINATION', from: 80, to: 0, seconds: 2.5, maneuver: { kind: 'destination', dir: 'NONE', unit: 'm' } },
];

/* ---------------- PNG + blit (same as tools/preview.js) ---------------- */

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
    var crc = 0xffffffff;
    var i;
    for (i = 0; i < buf.length; i++) crc = (table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
    return (crc ^ 0xffffffff) >>> 0;
}

function u32(n) {
    var b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0, 0);
    return b;
}

function chunk(type, data) {
    var typ = Buffer.from(type, 'ascii');
    var crcSrc = Buffer.concat([typ, data]);
    return Buffer.concat([u32(data.length), typ, data, u32(crc32(crcSrc))]);
}

function writePng(file, w, h, rgba) {
    var stride = w * 4 + 1;
    var raw = Buffer.alloc(stride * h);
    var y;
    for (y = 0; y < h; y++) {
        raw[y * stride] = 0;
        rgba.copy(raw, y * stride + 1, y * w * 4, (y + 1) * w * 4);
    }
    var idat = zlib.deflateSync(raw, { level: 9 });
    var ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    var sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    fs.writeFileSync(file, Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]));
}

function blit(dst, dw, dh, src, sw, sh, dx, dy) {
    var y, x;
    for (y = 0; y < sh; y++) {
        var ty = dy + y;
        if (ty < 0 || ty >= dh) continue;
        for (x = 0; x < sw; x++) {
            var tx = dx + x;
            if (tx < 0 || tx >= dw) continue;
            var si = (y * sw + x) * 4;
            var sa = src[si + 3] / 255;
            if (sa <= 0) continue;
            var di = (ty * dw + tx) * 4;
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

function fillRect(dst, dw, dh, x0, y0, rw, rh, r, g, b, a) {
    var y, x;
    for (y = 0; y < rh; y++) {
        var ty = y0 + y;
        if (ty < 0 || ty >= dh) continue;
        for (x = 0; x < rw; x++) {
            var tx = x0 + x;
            if (tx < 0 || tx >= dw) continue;
            var i = (ty * dw + tx) * 4;
            if (a >= 0.999) {
                dst[i] = r; dst[i + 1] = g; dst[i + 2] = b; dst[i + 3] = 255;
            } else {
                var sa = a, da = dst[i + 3] / 255, outA = sa + da * (1 - sa);
                var inv = outA ? 1 / outA : 0;
                dst[i] = Math.round((r * sa + dst[i] * da * (1 - sa)) * inv);
                dst[i + 1] = Math.round((g * sa + dst[i + 1] * da * (1 - sa)) * inv);
                dst[i + 2] = Math.round((b * sa + dst[i + 2] * da * (1 - sa)) * inv);
                dst[i + 3] = Math.round(outA * 255);
            }
        }
    }
}

function scaleNearest(src, sw, sh, factor) {
    var dw = sw * factor, dh = sh * factor;
    var dst = Buffer.alloc(dw * dh * 4);
    var y, x;
    for (y = 0; y < dh; y++) {
        var sy = Math.floor(y / factor);
        for (x = 0; x < dw; x++) {
            var sx = Math.floor(x / factor);
            var si = (sy * sw + sx) * 4;
            var di = (y * dw + x) * 4;
            dst[di] = src[si];
            dst[di + 1] = src[si + 1];
            dst[di + 2] = src[si + 2];
            dst[di + 3] = src[si + 3];
        }
    }
    return { data: dst, w: dw, h: dh };
}

function roadBackdrop(w, h) {
    var buf = Buffer.alloc(w * h * 4);
    var y, x;
    for (y = 0; y < h; y++) {
        var t = y / Math.max(1, h - 1);
        var r = Math.round(10 + t * 22);
        var g = Math.round(12 + t * 20);
        var b = Math.round(16 + t * 18);
        for (x = 0; x < w; x++) {
            var cx = (x / Math.max(1, w - 1) - 0.5);
            var vignette = 1 - 0.35 * (cx * cx * 4);
            var i = (y * w + x) * 4;
            buf[i] = Math.round(r * vignette);
            buf[i + 1] = Math.round(g * vignette);
            buf[i + 2] = Math.round(b * vignette);
            buf[i + 3] = 255;
        }
    }
    return buf;
}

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
    '%': [0x11, 0x12, 0x04, 0x08, 0x08, 0x09, 0x11],
};

function drawBitmapText(dst, dw, dh, str, x, y, sc, r, g, b, a, align) {
    var s = String(str).toUpperCase();
    var i, cw = 6 * sc, tw = s.length * cw, ox = x;
    if (align === 'center') ox = x - tw / 2;
    else if (align === 'right') ox = x - tw;
    for (i = 0; i < s.length; i++) {
        var glyph = FONT[s[i]] || FONT[' '];
        var row, col, px, py;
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

function copyManeuver(src, dist) {
    var o = {}, k;
    for (k in src) {
        if (Object.prototype.hasOwnProperty.call(src, k)) o[k] = src[k];
    }
    o.dist = String(dist);
    if (!o.unit) o.unit = 'm';
    return o;
}

function compositeCell(frame, W, H, scale) {
    var up = scaleNearest(frame, W, H, scale);
    var back = roadBackdrop(up.w, up.h);
    blit(back, up.w, up.h, up.data, up.w, up.h, 0, 0);
    return up.w === back.length ? back : (function () { return back; }());
}

/* ---------------- all-styles sheet ---------------- */

function buildStyles() {
    var W = render.CANVAS_W, H = render.CANVAS_H;
    var scale = 2;
    var cols = 4;
    var rows = Math.ceil(STYLES.length / cols);
    var pad = 28, gapX = 20, gapY = 18, header = 70, rowLabel = 26;
    var cellW = W * scale, cellH = H * scale;
    var width = pad * 2 + cols * cellW + (cols - 1) * gapX;
    var height = header + pad + rows * (rowLabel + cellH) + (rows - 1) * gapY + pad;
    var canvas = Buffer.alloc(width * height * 4);
    fillRect(canvas, width, height, 0, 0, width, height, 8, 8, 10, 1);
    drawBitmapText(canvas, width, height, 'BMW-HUD-NAV  ALL STYLES   real render.js  360x170  on windshield backdrop', pad, 18, 2, 220, 224, 230, 1, 'left');
    drawBitmapText(canvas, width, height, STYLES.length + ' maneuvers   black = HUD transparent', pad, 40, 1.6, 160, 168, 176, 1, 'left');

    var i;
    for (i = 0; i < STYLES.length; i++) {
        var scene = STYLES[i];
        var col = i % cols;
        var row = Math.floor(i / cols);
        var x = pad + col * (cellW + gapX);
        var yLabel = header + row * (rowLabel + cellH + gapY);
        var yCell = yLabel + rowLabel;
        var frame = render.renderFrame({ maneuver: scene.maneuver, w: W, h: H });
        var up = scaleNearest(frame, W, H, scale);
        var back = roadBackdrop(cellW, cellH);
        blit(back, cellW, cellH, up.data, up.w, up.h, 0, 0);
        drawBitmapText(canvas, width, height, scene.title, x, yLabel + 4, 1.7, 220, 224, 230, 1, 'left');
        blit(canvas, width, height, back, cellW, cellH, x, yCell);
    }
    writePng(STYLES_PNG, width, height, canvas);
    console.log('wrote ' + STYLES_PNG + '  ' + width + 'x' + height + '  ' + STYLES.length + ' styles');
}

/* ---------------- motion video ---------------- */

function buildFrame(vw, vh, maneuver, title, subtitle) {
    var W = render.CANVAS_W, H = render.CANVAS_H;
    var canvas = roadBackdrop(vw, vh);
    var frame = render.renderFrame({ maneuver: maneuver, w: W, h: H });
    var up = scaleNearest(frame, W, H, 2); // 720x340
    var dx = Math.round((vw - up.w) / 2);
    var dy = Math.round((vh - up.h) / 2) + 10;
    blit(canvas, vw, vh, up.data, up.w, up.h, dx, dy);
    drawBitmapText(canvas, vw, vh, title, Math.round(vw / 2), 16, 3, 230, 235, 240, 1, 'center');
    if (subtitle) {
        drawBitmapText(canvas, vw, vh, subtitle, Math.round(vw / 2), vh - 28, 2, 170, 178, 186, 1, 'center');
    }
    return canvas;
}

function buildMotion() {
    var fps = 30;
    var vw = 960, vh = 450;
    var tmpDir = path.join('/tmp', 'bmw-hud-nav-motion');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    // clean old frames
    fs.readdirSync(tmpDir).forEach(function (n) {
        if (/\.(rgba|png)$/.test(n)) fs.unlinkSync(path.join(tmpDir, n));
    });

    var totalFrames = 0;
    var s;
    for (s = 0; s < MOTION.length; s++) {
        totalFrames += Math.round(MOTION[s].seconds * fps);
    }
    // raw rgba file streamed to ffmpeg is huge; write a concatenated raw and pipe
    var frameSize = vw * vh * 4;
    var rawPath = path.join(tmpDir, 'frames.rgba');
    var fd = fs.openSync(rawPath, 'w');
    var written = 0;
    var si;
    for (si = 0; si < MOTION.length; si++) {
        var scene = MOTION[si];
        var n = Math.round(scene.seconds * fps);
        var f;
        for (f = 0; f < n; f++) {
            var t = n <= 1 ? 1 : f / (n - 1);
            // constant-speed approach in metres (same input the car uses)
            var metres = scene.from + (scene.to - scene.from) * t;
            var dist = metres >= 10 ? Math.round(metres) : Math.round(metres * 10) / 10;
            if (dist < 0) dist = 0;
            // integer metres once at/above 1 m, matching formatDistance
            var distStr = (metres < 1 && scene.to === 0) ? String(Math.max(0, Math.round(metres))) : String(Math.round(metres));
            var man = copyManeuver(scene.maneuver, distStr);
            var subtitle = 'REMAINING  ' + render.formatDistance(man) + '    PROGRESS  ' +
                Math.round(render.progressFromMetres(render.metresOf(man)) * 100) + '%';
            var canvas = buildFrame(vw, vh, man, scene.title, subtitle);
            fs.writeSync(fd, canvas, 0, frameSize);
            written++;
        }
        console.log('  scene ' + scene.title + '  ' + scene.from + 'm -> ' + scene.to + 'm  ' + n + ' frames');
    }
    fs.closeSync(fd);
    console.log('wrote ' + written + ' frames (' + (written / fps).toFixed(2) + ' s) -> encoding');

    var ff = spawnSync('ffmpeg', [
        '-y',
        '-f', 'rawvideo',
        '-pix_fmt', 'rgba',
        '-s', vw + 'x' + vh,
        '-r', String(fps),
        '-i', rawPath,
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        '-crf', '18',
        '-preset', 'medium',
        MOTION_MP4,
    ], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    if (ff.status !== 0) {
        console.error(ff.stderr);
        throw new Error('ffmpeg failed with status ' + ff.status);
    }
    var st = fs.statSync(MOTION_MP4);
    console.log('wrote ' + MOTION_MP4 + '  ' + st.size + ' bytes');
    try { fs.unlinkSync(rawPath); } catch (e) { /* leave if busy */ }
    return { frames: written, fps: fps, seconds: written / fps, vw: vw, vh: vh };
}

function main() {
    nodeCheck();
    console.log('--- styles ---');
    buildStyles();
    console.log('--- motion ---');
    buildMotion();
}

function nodeCheck() {
    if (typeof render.renderFrame !== 'function') throw new Error('render.js missing renderFrame');
}

main();
