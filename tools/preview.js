'use strict';
/**
 * Local preview: run the real render core (no car, no cluster-render)
 * and write a montage PNG so the look can be judged on a desktop.
 *
 *   node tools/preview.js
 *   node tools/preview.js /tmp/out.png
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var render = require('../src/render.js');

var SCENES = [
    { title: 'Straight  450 m', maneuver: { kind: 'turn', dir: 'STRAIGHT_ON', dist: '450', unit: 'm' } },
    { title: 'Left  200 m', maneuver: { kind: 'turn', dir: 'LEFT', dist: '200', unit: 'm' } },
    { title: 'Roundabout exit  30 m', maneuver: { kind: 'roundabout', dir: 'RIGHT', exit: 2, exitAngle: 90, side: 'RIGHT', dist: '30', unit: 'm' } },
    { title: 'Right highway exit  120 m', maneuver: { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: '120', unit: 'm' } },
];

function crc32(buf) {
    var table = crc32._t;
    if (!table) {
        table = crc32._t = new Uint32Array(256);
        var n;
        var c;
        var k;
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
    ihdr[8] = 8;
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    var sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    var out = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
    fs.writeFileSync(file, out);
}

function blit(dst, dw, dh, src, sw, sh, dx, dy, opaqueBg) {
    var y;
    var x;
    for (y = 0; y < sh; y++) {
        var ty = dy + y;
        if (ty < 0 || ty >= dh) continue;
        for (x = 0; x < sw; x++) {
            var tx = dx + x;
            if (tx < 0 || tx >= dw) continue;
            var si = (y * sw + x) * 4;
            var sa = src[si + 3] / 255;
            if (sa <= 0 && !opaqueBg) continue;
            var di = (ty * dw + tx) * 4;
            if (opaqueBg && sa <= 0) continue;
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
    var y;
    var x;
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
                var sa = a;
                var da = dst[i + 3] / 255;
                var outA = sa + da * (1 - sa);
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
    var dw = sw * factor;
    var dh = sh * factor;
    var dst = Buffer.alloc(dw * dh * 4);
    var y;
    var x;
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
    var y;
    var x;
    for (y = 0; y < h; y++) {
        var t = y / (h - 1);
        var r = Math.round(10 + t * 22);
        var g = Math.round(12 + t * 20);
        var b = Math.round(16 + t * 18);
        for (x = 0; x < w; x++) {
            var cx = (x / (w - 1) - 0.5);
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

function labelBuf(text) {
    // tiny 5x7 labels via the same renderer, on a short strip
    return text;
}

function main() {
    var dest = process.argv[2] || path.join(__dirname, '..', 'preview.png');
    var W = render.CANVAS_W;
    var H = render.CANVAS_H;
    var scale = 2;
    var pad = 28;
    var gap = 18;
    var header = 64;
    var rowLabel = 28;
    var cols = SCENES.length;
    var cellW = W * scale;
    var cellH = H * scale;
    var width = pad * 2 + cols * cellW + (cols - 1) * gap;
    var rows = 2;
    var height = header + pad + rows * (rowLabel + cellH) + (rows - 1) * 36 + pad;
    var canvas = Buffer.alloc(width * height * 4);
    fillRect(canvas, width, height, 0, 0, width, height, 8, 8, 10, 1);

    var titleM = { kind: 'turn', dir: 'STRAIGHT_ON', dist: '', unit: 'm' };
    // title text drawn with the HUD font into a scratch buffer
    function stampLabel(str, x, y, sc, align) {
        var tw = Math.ceil((str.length + 1) * 7 * sc);
        var th = Math.ceil(16 * sc);
        var tmp = Buffer.alloc(tw * th * 4);
        // reuse render's draw by rendering a dummy? we export only formatDistance.
        // Draw via a private trick: renderFrame can't do labels only.
        // Use a local copy of drawText by requiring internals? not exported.
        // We'll paint labels with a minimal 3x5 bitmap font here.
        drawBitmapText(canvas, width, height, str, x, y, sc, 220, 224, 230, 1, align || 'left');
    }

    stampLabel('bmw-hud-nav  v1.0.0   real renderer   360x170 rgba8   black = HUD transparent', pad, 18, 2, 'left');
    stampLabel('TOP  pure black     BOTTOM  dark road backdrop (how it reads on a windshield)', pad, 38, 1.6, 'left');

    var i;
    for (i = 0; i < SCENES.length; i++) {
        var scene = SCENES[i];
        var frame = render.renderFrame({ maneuver: scene.maneuver, w: W, h: H });
        var up = scaleNearest(frame, W, H, scale);
        var x = pad + i * (cellW + gap);
        var y1 = header + rowLabel;
        stampLabel(scene.title, x, header + 6, 1.7, 'left');
        // black plate
        fillRect(canvas, width, height, x, y1, cellW, cellH, 0, 0, 0, 1);
        blit(canvas, width, height, up.data, up.w, up.h, x, y1, false);

        var y2 = y1 + cellH + 36 + rowLabel;
        stampLabel(scene.title + '  on road', x, y1 + cellH + 14, 1.7, 'left');
        var back = roadBackdrop(cellW, cellH);
        blit(canvas, width, height, back, cellW, cellH, x, y2, true);
        blit(canvas, width, height, up.data, up.w, up.h, x, y2, false);
    }

    writePng(dest, width, height, canvas);
    // also write a 1:1 contact sheet of just the four black frames for pixel inspection
    var rawPath = dest.replace(/\.png$/, '.frames.png');
    var rw = W * cols + gap * (cols - 1) + 16;
    var rh = H + 16;
    var raw = Buffer.alloc(rw * rh * 4);
    fillRect(raw, rw, rh, 0, 0, rw, rh, 0, 0, 0, 1);
    for (i = 0; i < SCENES.length; i++) {
        var fr = render.renderFrame({ maneuver: SCENES[i].maneuver, w: W, h: H });
        blit(raw, rw, rh, fr, W, H, 8 + i * (W + gap), 8, false);
    }
    writePng(rawPath, rw, rh, raw);
    console.log('wrote ' + dest + '  ' + width + 'x' + height);
    console.log('wrote ' + rawPath + '  ' + rw + 'x' + rh);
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

main();
