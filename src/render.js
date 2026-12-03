'use strict';
/**
 * Software rasterizer for the HUD schematic: a compact RGBA canvas
 * (default 360x170) with a perspective grey road net, a glowing green
 * route, a white outlined car triangle, and a white turn arrow + distance.
 *
 * Pure Node 8.16: no optional chaining, nullish coalescing, object spread,
 * or Array.flat. Black pixels with alpha 0 stay transparent on the HUD
 * (cluster-render: black = transparent).
 */

var CANVAS_W = 360;
var CANVAS_H = 170;
var ARROW_W = 200;
var ARROW_H = 186;

var GREEN_R = 0x10;
var GREEN_G = 0xF0;
var GREEN_B = 0x78;
var GREEN_HOT_R = 0x20;
var GREEN_HOT_G = 0xFF;
var GREEN_HOT_B = 0x90;
var GREY_R = 115;
var GREY_G = 128;
var GREY_B = 142;

var fontAtlas = require('./font_atlas.js');

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function smoothstep(e0, e1, x) {
    var t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
}

function dist2(ax, ay, bx, by) {
    var dx = ax - bx;
    var dy = ay - by;
    return dx * dx + dy * dy;
}

function distToSeg(px, py, ax, ay, bx, by) {
    var abx = bx - ax;
    var aby = by - ay;
    var apx = px - ax;
    var apy = py - ay;
    var ab2 = abx * abx + aby * aby;
    var t = ab2 <= 1e-12 ? 0 : clamp((apx * abx + apy * aby) / ab2, 0, 1);
    var qx = ax + abx * t;
    var qy = ay + aby * t;
    return Math.sqrt((px - qx) * (px - qx) + (py - qy) * (py - qy));
}

/** Straight (unpremultiplied) over. a is 0..1. */
function blend(data, w, h, x, y, r, g, b, a) {
    if (a <= 0.002) return;
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    var i = (y * w + x) * 4;
    var sa = a > 1 ? 1 : a;
    var da = data[i + 3] / 255;
    var outA = sa + da * (1 - sa);
    if (outA <= 0) return;
    var inv = 1 / outA;
    data[i] = Math.round((r * sa + data[i] * da * (1 - sa)) * inv);
    data[i + 1] = Math.round((g * sa + data[i + 1] * da * (1 - sa)) * inv);
    data[i + 2] = Math.round((b * sa + data[i + 2] * da * (1 - sa)) * inv);
    data[i + 3] = Math.round(outA * 255);
}

function bboxOf(pts, pad, w, h) {
    var minX = w;
    var minY = h;
    var maxX = 0;
    var maxY = 0;
    var i;
    for (i = 0; i < pts.length; i++) {
        if (pts[i].x < minX) minX = pts[i].x;
        if (pts[i].y < minY) minY = pts[i].y;
        if (pts[i].x > maxX) maxX = pts[i].x;
        if (pts[i].y > maxY) maxY = pts[i].y;
    }
    return {
        x0: clamp(Math.floor(minX - pad), 0, w - 1),
        y0: clamp(Math.floor(minY - pad), 0, h - 1),
        x1: clamp(Math.ceil(maxX + pad), 0, w - 1),
        y1: clamp(Math.ceil(maxY + pad), 0, h - 1),
    };
}

function strokePolyline(data, w, h, pts, width, r, g, b, a, fadeFn) {
    if (!pts || pts.length < 2 || a <= 0 || width <= 0) return;
    var pad = width * 0.5 + 1.5;
    var box = bboxOf(pts, pad, w, h);
    var x;
    var y;
    var s;
    var d;
    var cov;
    var fa;
    var n = pts.length - 1;
    for (y = box.y0; y <= box.y1; y++) {
        for (x = box.x0; x <= box.x1; x++) {
            d = 1e9;
            for (s = 0; s < n; s++) {
                var dd = distToSeg(x + 0.5, y + 0.5, pts[s].x, pts[s].y, pts[s + 1].x, pts[s + 1].y);
                if (dd < d) d = dd;
            }
            cov = clamp(width * 0.5 + 0.55 - d, 0, 1);
            if (cov <= 0) continue;
            fa = a * cov;
            if (fadeFn) fa *= fadeFn(x + 0.5, y + 0.5);
            if (fa > 0.002) blend(data, w, h, x, y, r, g, b, fa);
        }
    }
}

function fillCircle(data, w, h, cx, cy, radius, r, g, b, a) {
    var pad = radius + 1.5;
    var x0 = clamp(Math.floor(cx - pad), 0, w - 1);
    var y0 = clamp(Math.floor(cy - pad), 0, h - 1);
    var x1 = clamp(Math.ceil(cx + pad), 0, w - 1);
    var y1 = clamp(Math.ceil(cy + pad), 0, h - 1);
    var x;
    var y;
    var cov;
    for (y = y0; y <= y1; y++) {
        for (x = x0; x <= x1; x++) {
            var d = Math.sqrt((x + 0.5 - cx) * (x + 0.5 - cx) + (y + 0.5 - cy) * (y + 0.5 - cy));
            cov = clamp(radius + 0.5 - d, 0, 1);
            if (cov > 0) blend(data, w, h, x, y, r, g, b, a * cov);
        }
    }
}

function fillTriangle(data, w, h, ax, ay, bx, by, cx, cy, r, g, b, a) {
    var minX = clamp(Math.floor(Math.min(ax, bx, cx) - 1.5), 0, w - 1);
    var minY = clamp(Math.floor(Math.min(ay, by, cy) - 1.5), 0, h - 1);
    var maxX = clamp(Math.ceil(Math.max(ax, bx, cx) + 1.5), 0, w - 1);
    var maxY = clamp(Math.ceil(Math.max(ay, by, cy) + 1.5), 0, h - 1);
    var area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-6) return;
    var sign = area < 0 ? -1 : 1;
    var x;
    var y;
    for (y = minY; y <= maxY; y++) {
        for (x = minX; x <= maxX; x++) {
            var px = x + 0.5;
            var py = y + 0.5;
            var w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * sign;
            var w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * sign;
            var w2 = ((ax - px) * (by - py) - (ay - py) * (bx - px)) * sign;
            // signed distance to edges for AA
            var l0 = Math.sqrt((bx - cx) * (bx - cx) + (by - cy) * (by - cy)) || 1;
            var l1 = Math.sqrt((cx - ax) * (cx - ax) + (cy - ay) * (cy - ay)) || 1;
            var l2 = Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by)) || 1;
            var d0 = w0 / l0;
            var d1 = w1 / l1;
            var d2 = w2 / l2;
            var d = Math.min(d0, d1, d2);
            var cov = clamp(d + 0.5, 0, 1);
            if (cov > 0) blend(data, w, h, x, y, r, g, b, a * cov);
        }
    }
}

function strokeTriangle(data, w, h, ax, ay, bx, by, cx, cy, width, r, g, b, a) {
    strokePolyline(data, w, h, [{ x: ax, y: ay }, { x: bx, y: by }, { x: cx, y: cy }, { x: ax, y: ay }], width, r, g, b, a, null);
}

function cubic(p0, p1, p2, p3, n) {
    var pts = [];
    var i;
    var steps = n || 24;
    for (i = 0; i <= steps; i++) {
        var t = i / steps;
        var u = 1 - t;
        var uu = u * u;
        var tt = t * t;
        pts.push({
            u: uu * u * p0[0] + 3 * uu * t * p1[0] + 3 * u * tt * p2[0] + tt * t * p3[0],
            v: uu * u * p0[1] + 3 * uu * t * p1[1] + 3 * u * tt * p2[1] + tt * t * p3[1],
        });
    }
    return pts;
}

function concatPts() {
    var out = [];
    var i;
    var j;
    var arr;
    for (i = 0; i < arguments.length; i++) {
        arr = arguments[i];
        if (!arr) continue;
        for (j = 0; j < arr.length; j++) {
            if (out.length && j === 0 &&
                Math.abs(out[out.length - 1].u - arr[j].u) < 1e-6 &&
                Math.abs(out[out.length - 1].v - arr[j].v) < 1e-6) {
                continue;
            }
            out.push(arr[j]);
        }
    }
    return out;
}

function lineUV(u0, v0, u1, v1, n) {
    var pts = [];
    var i;
    var steps = n || 12;
    for (i = 0; i <= steps; i++) {
        var t = i / steps;
        pts.push({ u: lerp(u0, u1, t), v: lerp(v0, v1, t) });
    }
    return pts;
}

function arcUV(cu, cv, ru, rv, a0, a1, n) {
    var pts = [];
    var i;
    var steps = n || 28;
    for (i = 0; i <= steps; i++) {
        var t = i / steps;
        var a = a0 + (a1 - a0) * t;
        pts.push({ u: cu + Math.cos(a) * ru, v: cv + Math.sin(a) * rv });
    }
    return pts;
}

/**
 * progress 0 = junction far ahead (~500 m), 1 = almost on top of it.
 * Distance in metres; null treated as mid-range.
 */
function progressFromMetres(m) {
    if (m == null || !isFinite(m) || m < 0) return 0.45;
    var t = clamp(m / 500, 0, 1);
    // ease: more of the motion happens in the last 200 m
    return 1 - Math.pow(t, 0.62);
}

function layoutOf(w, h) {
    return {
        w: w,
        h: h,
        mapX: Math.round(w * 0.022),
        mapY: Math.round(h * 0.04),
        mapW: Math.round(w * 0.58),
        mapH: Math.round(h * 0.92),
        infoX: Math.round(w * 0.62),
        infoW: Math.round(w * 0.36),
    };
}

function project(layout, u, v) {
    var L = layout;
    var near = 1;
    var far = 0.10;
    var sc = lerp(near, far, clamp(v, 0, 1));
    var cx = L.mapX + L.mapW * 0.50;
    var bottom = L.mapY + L.mapH * 0.92;
    var top = L.mapY + L.mapH * 0.10;
    var y = lerp(bottom, top, clamp(v, 0, 1.15));
    var half = L.mapW * 0.46 * sc;
    return { x: cx + u * half, y: y };
}

function projectPath(layout, pts) {
    var out = [];
    var i;
    for (i = 0; i < pts.length; i++) {
        var p = project(layout, pts[i].u, pts[i].v);
        out.push(p);
    }
    return out;
}

function mapFade(layout) {
    var L = layout;
    var left = L.mapX + 4;
    var right = L.mapX + L.mapW - 4;
    var top = L.mapY + 2;
    var bot = L.mapY + L.mapH - 2;
    var horizon = L.mapY + L.mapH * 0.10;
    return function (x, y) {
        var ex = smoothstep(left - 4, left + 28, x) * smoothstep(right + 4, right - 28, x);
        var ey = smoothstep(top - 4, top + 18, y) * smoothstep(bot + 4, bot - 10, y);
        var hz = 0.06 + 0.94 * smoothstep(horizon - 2, horizon + 48, y);
        return clamp(ex * ey * hz, 0, 1);
    };
}

function greenFade(layout) {
    var L = layout;
    var left = L.mapX + 2;
    var right = L.mapX + L.mapW - 2;
    var top = L.mapY;
    var bot = L.mapY + L.mapH;
    var horizon = L.mapY + L.mapH * 0.10;
    return function (x, y) {
        var ex = smoothstep(left - 6, left + 10, x) * smoothstep(right + 6, right - 10, x);
        var ey = smoothstep(top - 4, top + 8, y) * smoothstep(bot + 4, bot - 4, y);
        var hz = 0.35 + 0.65 * smoothstep(horizon - 2, horizon + 22, y);
        return clamp(ex * ey * hz, 0, 1);
    };
}

function maneuverKey(m) {
    if (!m) return 'none';
    var k = m.kind || 'turn';
    var d = m.dir || 'NONE';
    var g = m.geom || '';
    var ex = m.exit != null ? String(m.exit) : '';
    var ang = m.exitAngle != null ? String(Math.round(m.exitAngle)) : '';
    var side = m.side || '';
    return k + ':' + d + ':' + g + ':' + ex + ':' + ang + ':' + side;
}

function classify(m) {
    if (!m) return { type: 'straight', sign: 0, exit: 2, angle: 90 };
    var kind = m.kind || 'turn';
    var dir = m.dir || 'NONE';
    var geom = m.geom || '';
    var type = 'straight';
    var sign = 0;
    if (kind === 'destination') type = 'destination';
    else if (kind === 'roundabout' || kind === 'offramp_roundabout') {
        type = 'roundabout';
        sign = (m.side === 'LEFT' || dir.indexOf('LEFT') >= 0) ? -1 : 1;
    } else if (kind === 'branch' || kind === 'keep') {
        if (dir.indexOf('HIGHWAY_OUT') >= 0 || geom.indexOf('EXIT_') === 0) {
            type = 'highway_out';
        } else if (dir.indexOf('HIGHWAY_IN') >= 0) {
            type = 'highway_in';
        } else {
            type = 'fork';
        }
        if (dir.indexOf('LEFT') >= 0 || geom.indexOf('LEFT') >= 0) sign = -1;
        else if (dir.indexOf('RIGHT') >= 0 || geom.indexOf('RIGHT') >= 0) sign = 1;
        else if (dir.indexOf('STRAIGHT') >= 0) {
            type = 'straight';
            sign = 0;
        }
    } else if (kind === 'lanechange') {
        type = 'lanechange';
        sign = dir.indexOf('LEFT') >= 0 ? -1 : 1;
    } else if (dir === 'UTURN_LEFT') { type = 'uturn'; sign = -1; }
    else if (dir === 'UTURN_RIGHT') { type = 'uturn'; sign = 1; }
    else if (dir === 'HARD_LEFT') { type = 'hard'; sign = -1; }
    else if (dir === 'HARD_RIGHT') { type = 'hard'; sign = 1; }
    else if (dir === 'SLIGHT_LEFT') { type = 'slight'; sign = -1; }
    else if (dir === 'SLIGHT_RIGHT') { type = 'slight'; sign = 1; }
    else if (dir === 'LEFT') { type = 'turn'; sign = -1; }
    else if (dir === 'RIGHT') { type = 'turn'; sign = 1; }
    else if (dir === 'STRAIGHT_ON' || dir === 'NONE') { type = 'straight'; sign = 0; }
    var exit = m.exit != null && isFinite(Number(m.exit)) ? Number(m.exit) : 2;
    var angle = m.exitAngle != null && isFinite(Number(m.exitAngle)) ? Number(m.exitAngle) : (exit * 90);
    return { type: type, sign: sign, exit: exit, angle: angle, dir: dir, kind: kind };
}

/** Green route in (u,v) road space. v=0 at the car, v=1 at the horizon. */
function greenPath(cls, progress) {
    var p = clamp(progress, 0, 1);
    var j = lerp(0.78, 0.28, p); // junction v
    var s = cls.sign || 0;
    var type = cls.type;
    var i;
    var pts;

    if (type === 'straight' || type === 'destination') {
        pts = [];
        for (i = 0; i <= 28; i++) {
            var t = i / 28;
            // a hint of life, not a ruler
            pts.push({ u: 0.03 * Math.sin(t * 1.2), v: t * 1.02 });
        }
        return pts;
    }

    if (type === 'slight') {
        return concatPts(
            lineUV(0, 0, 0.02 * s, j * 0.55, 10),
            cubic([0.02 * s, j * 0.55], [0.04 * s, j * 0.85], [0.22 * s, j + 0.04], [0.55 * s, j + 0.28], 22),
            lineUV(0.55 * s, j + 0.28, 0.78 * s, j + 0.52, 8)
        );
    }

    if (type === 'turn' || type === 'lanechange') {
        return concatPts(
            lineUV(0, 0, 0, j * 0.72, 12),
            cubic([0, j * 0.72], [0, j + 0.02], [0.18 * s, j + 0.06], [0.78 * s, j + 0.10], 24),
            lineUV(0.78 * s, j + 0.10, 1.15 * s, j + 0.16, 8)
        );
    }

    if (type === 'hard') {
        return concatPts(
            lineUV(0, 0, 0, j * 0.55, 10),
            cubic([0, j * 0.55], [0.05 * s, j * 0.85], [0.55 * s, j - 0.02], [0.72 * s, j - 0.22], 24),
            lineUV(0.72 * s, j - 0.22, 0.78 * s, j - 0.42, 8)
        );
    }

    if (type === 'uturn') {
        // Teardrop: go forward, loop to the indicated side, come back toward the car.
        var ru = 0.36;
        var rv = 0.30;
        var cv = Math.max(j + 0.06, ru + 0.18);
        var side = s === 0 ? -1 : s;
        var aStart = side < 0 ? 0 : Math.PI;           // start on the median
        var aEnd = side < 0 ? Math.PI : 0;             // CCW for left, clockwise for right
        var endU = side < 0 ? -2 * ru : 2 * ru;
        return concatPts(
            lineUV(0, 0, 0, cv, 12),
            arcUV(side * ru, cv, ru, rv, aStart, aEnd, 32),
            lineUV(endU, cv, endU * 0.85, 0.16, 10)
        );
    }

    if (type === 'roundabout') {
        // Enter at the south of the ring (closest to the car). Traffic goes
        // counter-clockwise (right-hand road): south -> east -> north -> west.
        var ru2 = 0.34;
        var rv2 = 0.28;
        var cv2 = Math.max(j, ru2 + 0.10);
        var sweep = (cls.exit && cls.exit > 0) ? (cls.exit * Math.PI * 0.55) : (Math.PI * 0.85);
        if (cls.angle && isFinite(cls.angle) && !(cls.exit && cls.exit > 0)) {
            sweep = cls.angle * Math.PI / 180;
        }
        if (sweep < 0.55) sweep = 0.55;
        if (sweep > Math.PI * 1.55) sweep = Math.PI * 1.55;
        var a0 = -Math.PI / 2;
        var a1 = a0 + sweep;
        var exU = Math.cos(a1) * ru2;
        var exV = cv2 + Math.sin(a1) * rv2;
        var leaveU = exU + Math.cos(a1) * 0.55;
        var leaveV = exV + Math.sin(a1) * 0.32;
        return concatPts(
            lineUV(0, 0, 0, cv2 - rv2, 10),
            arcUV(0, cv2, ru2, rv2, a0, a1, 36),
            lineUV(exU, exV, leaveU, leaveV, 8)
        );
    }

    if (type === 'highway_out' || type === 'fork') {
        var peel = type === 'highway_out' ? 0.92 : 0.70;
        return concatPts(
            lineUV(0, 0, 0, j * 0.7, 10),
            cubic([0, j * 0.7], [0.04 * (s || 1), j], [0.42 * (s || 1), j + 0.08], [peel * (s || 1), j + 0.36], 24),
            lineUV(peel * (s || 1), j + 0.36, 1.05 * (s || 1), j + 0.55, 8)
        );
    }

    if (type === 'highway_in') {
        // Driver is on the on-ramp (green starts at the car) and merges into
        // the main carriageway ahead, toward the opposite side of the ramp.
        var hs = s || 1;
        return concatPts(
            lineUV(0, 0, 0.05 * hs, j * 0.48, 10),
            cubic([0.05 * hs, j * 0.48], [0.08 * hs, j * 0.82], [-0.22 * hs, j + 0.12], [-0.18 * hs, 1.02], 24)
        );
    }

    return lineUV(0, 0, 0, 1.02, 24);
}

/** Thin grey perspective net, with extra geometry that matches the maneuver. */
function greyNetwork(cls, progress) {
    var p = clamp(progress, 0, 1);
    var j = lerp(0.78, 0.28, p);
    var s = cls.sign || 0;
    var type = cls.type;
    var nets = [];
    var i;

    // few soft perspective lanes, slightly bowed, not a wire grid
    nets.push(cubic([-0.38, 0], [-0.30, 0.32], [-0.18, 0.68], [-0.11, 1.05], 18));
    nets.push(cubic([0.38, 0], [0.30, 0.32], [0.18, 0.68], [0.11, 1.05], 18));
    nets.push(cubic([-0.78, 0.02], [-0.58, 0.36], [-0.34, 0.72], [-0.22, 1.05], 16));
    nets.push(cubic([0.78, 0.02], [0.58, 0.36], [0.34, 0.72], [0.22, 1.05], 16));

    // organic side arms that fade at the edges
    nets.push(cubic([-1.20, 0.14], [-0.82, 0.26], [-0.48, 0.58], [-0.26, 1.02], 16));
    nets.push(cubic([1.20, 0.14], [0.82, 0.26], [0.48, 0.58], [0.26, 1.02], 16));
    nets.push(cubic([-1.15, 0.42], [-0.62, 0.36], [-0.10, 0.33], [0.22, 0.40], 14));
    nets.push(cubic([1.15, 0.42], [0.62, 0.36], [0.10, 0.33], [-0.22, 0.40], 14));

    // bowed laterals instead of hard horizontals
    nets.push(cubic([-1.05, 0.24], [-0.30, 0.20], [0.30, 0.20], [1.05, 0.24], 14));
    nets.push(cubic([-0.85, 0.52], [-0.22, 0.48], [0.22, 0.48], [0.85, 0.52], 14));
    nets.push(cubic([-0.62, 0.78], [-0.18, 0.82], [0.18, 0.82], [0.62, 0.78], 12));

    if (type === 'roundabout') {
        var ru = 0.32;
        nets.push(arcUV(0, j, ru, ru * 0.85, 0, Math.PI * 2, 40));
        nets.push(arcUV(0, j, ru * 1.42, ru * 1.22, 0, Math.PI * 2, 40));
        // radial exits
        var k;
        for (k = 0; k < 4; k++) {
            var a = -Math.PI / 2 + k * (Math.PI / 2);
            nets.push(lineUV(Math.cos(a) * ru, j + Math.sin(a) * ru * 0.85,
                Math.cos(a) * 0.95, j + Math.sin(a) * 0.42, 8));
        }
    } else if (type === 'turn' || type === 'hard' || type === 'slight') {
        var arm = s || -1;
        nets.push(cubic([0.08 * arm, j], [0.35 * arm, j + 0.02], [0.7 * arm, j + 0.08], [1.2 * arm, j + 0.16], 14));
        nets.push(cubic([0.08 * arm, j - 0.10], [0.4 * arm, j - 0.12], [0.75 * arm, j - 0.04], [1.2 * arm, j + 0.04], 14));
        // opposite unused arm, dimmer because it's just part of the net (same stroke, fade handles it)
        nets.push(lineUV(-0.1 * arm, j, -0.95 * arm, j + 0.08, 10));
    } else if (type === 'highway_out' || type === 'fork' || type === 'highway_in') {
        var hs = s || 1;
        // continuing main road
        nets.push(lineUV(0.08, j * 0.7, 0.04, 1.05, 10));
        nets.push(lineUV(-0.08, j * 0.7, -0.04, 1.05, 10));
        // exit ramp sibling
        nets.push(cubic([0.12 * hs, j * 0.75], [0.4 * hs, j + 0.05], [0.75 * hs, j + 0.22], [1.15 * hs, j + 0.45], 16));
    } else if (type === 'uturn') {
        var us = s || -1;
        nets.push(arcUV(us * 0.38, j + 0.02, 0.55, 0.48, Math.PI * 0.15, Math.PI * 1.15 * us + (us < 0 ? Math.PI : 0), 24));
    }

    return nets;
}

function drawGlowingPath(data, w, h, pts, fade) {
    // soft outer glow, then a bright core
    strokePolyline(data, w, h, pts, 15.0, GREEN_R, GREEN_G, GREEN_B, 0.10, fade);
    strokePolyline(data, w, h, pts, 9.0, GREEN_HOT_R, GREEN_HOT_G, GREEN_HOT_B, 0.20, fade);
    strokePolyline(data, w, h, pts, 5.2, GREEN_HOT_R, GREEN_HOT_G, GREEN_HOT_B, 0.55, fade);
    strokePolyline(data, w, h, pts, 2.4, 230, 255, 230, 0.95, fade);
}

function carHeading(pts) {
    if (!pts || pts.length < 2) return -Math.PI / 2;
    // first segment, from the car forward
    var a = pts[0];
    var b = pts[Math.min(3, pts.length - 1)];
    return Math.atan2(b.y - a.y, b.x - a.x);
}

function drawCar(data, w, h, layout, heading) {
    var p = project(layout, 0, 0.015);
    var ang = heading;
    var len = Math.min(layout.w, layout.h) * 0.100;
    var half = len * 0.50;
    var tipX = p.x + Math.cos(ang) * len * 0.72;
    var tipY = p.y + Math.sin(ang) * len * 0.72;
    var bx = p.x + Math.cos(ang + Math.PI * 0.82) * half * 1.15;
    var by = p.y + Math.sin(ang + Math.PI * 0.82) * half * 1.15;
    var cx = p.x + Math.cos(ang - Math.PI * 0.82) * half * 1.15;
    var cy = p.y + Math.sin(ang - Math.PI * 0.82) * half * 1.15;
    // thin black outline, then white fill (outline first so fill sits on top slightly inset)
    strokeTriangle(data, w, h, tipX, tipY, bx, by, cx, cy, 3.1, 0, 0, 0, 0.95);
    fillTriangle(data, w, h, tipX, tipY, bx, by, cx, cy, 255, 255, 255, 1);
}

/* ---------- vector glyphs (no CJK fonts) ---------- */

var GLYPHS = {
    '0': [[[1, 1], [5, 1], [5, 11], [1, 11], [1, 1]]],
    '1': [[[2, 2], [3.5, 1], [3.5, 11]], [[1.5, 11], [5.5, 11]]],
    '2': [[[1, 2.2], [1.5, 1], [5, 1], [5.4, 2.4], [5, 4], [1, 10.2], [1, 11], [5.4, 11]]],
    '3': [[[1.2, 1], [5, 1], [5.3, 2], [4.6, 5], [3, 5.5], [4.6, 6], [5.3, 8.5], [5, 11], [1.2, 11]]],
    '4': [[[4.6, 11], [4.6, 1], [1.1, 8.2], [5.6, 8.2]]],
    '5': [[[5.2, 1], [1.2, 1], [1.1, 5.4], [4.6, 5.2], [5.4, 6.4], [5.4, 9.6], [4.4, 11], [1.2, 11]]],
    '6': [[[4.8, 1], [2.2, 1], [1, 3.2], [1, 9.2], [2.2, 11], [4.6, 11], [5.4, 9.2], [5.4, 6.6], [4.4, 5.4], [1.15, 5.6]]],
    '7': [[[1.1, 1], [5.3, 1], [2.2, 11]]],
    '8': [
        [[3.2, 5.5], [1.3, 4.6], [1.1, 2.2], [2.2, 1], [4.2, 1], [5.3, 2.2], [5.1, 4.6], [3.2, 5.5]],
        [[3.2, 5.5], [1.2, 6.5], [1.1, 9.4], [2.2, 11], [4.2, 11], [5.3, 9.4], [5.2, 6.5], [3.2, 5.5]],
    ],
    '9': [[[1.4, 11], [4.2, 11], [5.3, 8.8], [5.3, 2.8], [4.2, 1], [2.0, 1], [1.1, 2.6], [1.1, 5.2], [2.0, 6.4], [5.2, 6.2]]],
    '.': null, // drawn as a dot
    'k': [[[1, 1], [1, 11]], [[5.2, 1], [1.15, 6.2], [5.3, 11]]],
    'm': [[[1, 11], [1, 4.2], [3.2, 8.2], [5.4, 4.2], [5.4, 11]]],
    'i': [[[3, 1], [3, 2.2]], [[3, 4.2], [3, 11]]],
    ' ': [],
};

function glyphWidth(ch) {
    if (ch === '.') return 2.2;
    if (ch === ' ') return 2.4;
    if (ch === 'k' || ch === 'm') return 6.4;
    return 6.6;
}

function drawGlyph(data, w, h, ch, ox, oy, scale, lw, r, g, b, a) {
    if (ch === '.') {
        fillCircle(data, w, h, ox + 1.0 * scale, oy + 10.4 * scale, Math.max(1.1, lw * 0.7), r, g, b, a);
        return;
    }
    var gph = GLYPHS[ch];
    if (!gph) return;
    var i;
    var j;
    for (i = 0; i < gph.length; i++) {
        var src = gph[i];
        var pts = [];
        for (j = 0; j < src.length; j++) {
            pts.push({ x: ox + src[j][0] * scale, y: oy + src[j][1] * scale });
        }
        strokePolyline(data, w, h, pts, lw, r, g, b, a, null);
    }
}

function textWidth(str, scale) {
    var w = 0;
    var i;
    for (i = 0; i < str.length; i++) w += glyphWidth(str[i]) * scale;
    return w;
}

function drawText(data, w, h, str, x, y, scale, lw, r, g, b, a, align) {
    var s = String(str);
    var tw = textWidth(s, scale);
    var ox = x;
    if (align === 'center') ox = x - tw / 2;
    else if (align === 'right') ox = x - tw;
    var i;
    for (i = 0; i < s.length; i++) {
        var ch = s[i];
        drawGlyph(data, w, h, ch, ox, y, scale, lw, r, g, b, a);
        ox += glyphWidth(ch) * scale;
    }
    return tw;
}

var UNIT_M = { km: 1000, m: 1, mi: 1609.344, yd: 0.9144, ft: 0.3048 };

function metresOf(m) {
    if (!m || m.dist == null || !m.unit) return null;
    var t = String(m.dist).trim();
    var v = parseFloat(/^\d{1,3}([, ]\d{3})+$/.test(t) ? t.replace(/[, ]/g, '') : t.replace(',', '.'));
    var u = UNIT_M[m.unit];
    return isFinite(v) && u ? v * u : null;
}

function formatDistance(m) {
    if (!m) return '';
    var metres = metresOf(m);
    if (m.unit === 'mi' || m.unit === 'yd' || m.unit === 'ft') {
        if (m.dist == null) return '';
        return String(m.dist).replace(',', '.') + ' ' + m.unit;
    }
    if (metres == null) {
        if (m.dist != null && m.unit) return String(m.dist) + ' ' + m.unit;
        return '';
    }
    if (metres >= 1000) {
        var km = metres / 1000;
        var t = km >= 10 ? String(Math.round(km)) : (Math.round(km * 10) / 10).toFixed(1);
        return t + 'km';
    }
    return String(Math.round(metres)) + 'm';
}

/* ---------- turn arrows ---------- */


/**
 * Exit bearing in the heading-up icon, in degrees: 0 = 12 o'clock
 * (ahead), negative to the left, positive to the right. 10 o'clock
 * (the Vector 3D circus north exit in the demo) is -60.
 *
 * `exitAngle`, when provided, is this bearing. Otherwise a left-going
 * circulation is assumed from the exit index (exit 2 → -60).
 */
function roundaboutExitBearing(cls) {
    var ang = cls && cls.angle;
    if (ang != null && isFinite(ang)) {
        if (ang > 180) ang -= 360;
        if (ang < -180) ang += 360;
        return ang;
    }
    var ex = (cls && cls.exit > 0) ? cls.exit : 2;
    var sign = (cls && cls.sign < 0) ? -1 : ((cls && cls.sign > 0) ? 1 : -1);
    if (sign < 0) return clamp(-ex * 45, -180, 0);
    return clamp(ex * 45, 0, 180);
}

function canvasArcPts(cx, cy, radius, a0, a1) {
    var d = a1 - a0;
    while (d <= -Math.PI) d += Math.PI * 2;
    while (d > Math.PI) d -= Math.PI * 2;
    /* A 180° tie (straight through) goes via the left, 6 → 9 → 12. */
    if (Math.abs(Math.abs(d) - Math.PI) < 1e-6) d = Math.PI;
    var steps = Math.max(8, Math.round(Math.abs(d) / (Math.PI / 24)));
    var i, out = [];
    for (i = 0; i <= steps; i++) {
        var a = a0 + d * (i / steps);
        out.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
    }
    return out;
}

function drawRoundaboutIcon(data, w, h, cx, cy, size, cls) {
    var k = size / 52;
    var ringCy = cy - 3 * k;
    var R = 12 * k;
    var width = Math.max(2.6, size * 0.072);
    var bearing = roundaboutExitBearing(cls) * Math.PI / 180;
    var entryA = Math.PI / 2;
    var exitA = -Math.PI / 2 + bearing;
    var j, ring = [];
    for (j = 0; j <= 48; j++) {
        var ta = j / 48 * Math.PI * 2;
        ring.push({ x: cx + Math.cos(ta) * R, y: ringCy + Math.sin(ta) * R });
    }
    /* Full ring in dim grey (35% white) so the unused arc stays readable
       without competing with the highlighted path. */
    strokePolyline(data, w, h, ring, width * 0.95, 210, 214, 218, 0.35, null);
    var stemLen = 7.2 * k;
    var stem = [
        { x: cx, y: ringCy + R - width * 0.2 },
        { x: cx, y: ringCy + R + stemLen },
    ];
    strokePolyline(data, w, h, stem, width, 255, 255, 255, 1, null);
    var arc = canvasArcPts(cx, ringCy, R, entryA, exitA);
    strokePolyline(data, w, h, arc, width, 255, 255, 255, 1, null);
    var tipR = R + 10.5 * k;
    var baseR = R;
    var tip = { x: cx + Math.cos(exitA) * tipR, y: ringCy + Math.sin(exitA) * tipR };
    var base = { x: cx + Math.cos(exitA) * baseR, y: ringCy + Math.sin(exitA) * baseR };
    strokePolyline(data, w, h, [base, tip], width, 255, 255, 255, 1, null);
    var back = 7.4 * k;
    var wing = 6.2 * k;
    var bx = tip.x - Math.cos(exitA) * back;
    var by = tip.y - Math.sin(exitA) * back;
    var nx = -Math.sin(exitA);
    var ny = Math.cos(exitA);
    /* Soft black outline, then a solid white chevron (rounded feel from
       the thick stroke underneath). */
    fillTriangle(data, w, h,
        tip.x, tip.y,
        bx + nx * wing, by + ny * wing,
        bx - nx * wing, by - ny * wing,
        0, 0, 0, 0.9);
    fillTriangle(data, w, h,
        tip.x, tip.y,
        bx + nx * (wing - 1.4 * k), by + ny * (wing - 1.4 * k),
        bx - nx * (wing - 1.4 * k), by - ny * (wing - 1.4 * k),
        255, 255, 255, 1);
}

function drawPillScrim(data, w, h, cx, cy, halfW, halfH) {
    /* Soft black capsule behind the badge. On the real HUD, black is
       optically transparent, so this knocks out the mesh behind the
       icon and distance without leaving a visible black plate. The
       falloff is kept inside the layer so the overlay corners stay
       fully transparent. */
    var feather = Math.max(14, Math.min(halfW, halfH) * 0.42);
    var roomX = Math.min(cx, w - 1 - cx);
    var roomY = Math.min(cy, h - 1 - cy);
    if (halfW + feather > roomX - 1) {
        var sx = (roomX - 1) / (halfW + feather);
        if (sx < 1 && sx > 0) {
            halfW *= sx;
            feather = roomX - 1 - halfW;
        }
    }
    if (halfH + feather > roomY - 1) {
        var sy = (roomY - 1) / (halfH + feather);
        if (sy < 1 && sy > 0) {
            halfH *= sy;
            if (halfH + feather > roomY - 1) feather = roomY - 1 - halfH;
        }
    }
    if (feather < 8) feather = 8;
    var rr = Math.min(halfW, halfH);
    var x0 = clamp(Math.floor(cx - halfW - feather), 0, w - 1);
    var x1 = clamp(Math.ceil(cx + halfW + feather), 0, w - 1);
    var y0 = clamp(Math.floor(cy - halfH - feather), 0, h - 1);
    var y1 = clamp(Math.ceil(cy + halfH + feather), 0, h - 1);
    var x, y;
    for (y = y0; y <= y1; y++) {
        for (x = x0; x <= x1; x++) {
            var px = x + 0.5 - cx;
            var py = y + 0.5 - cy;
            var ax = Math.abs(px) - (halfW - rr);
            var ay = Math.abs(py) - (halfH - rr);
            var qx = ax > 0 ? ax : 0;
            var qy = ay > 0 ? ay : 0;
            var inside = ax < 0 && ay < 0 ? Math.max(ax, ay) : 0;
            var sdf = Math.sqrt(qx * qx + qy * qy) + inside - rr;
            var a = 0.93 * (1 - smoothstep(0, feather, sdf));
            if (a > 0.01) blend(data, w, h, x, y, 0, 0, 0, a);
        }
    }
}

function arrowPts(cx, cy, size, cls) {
    var type = cls.type;
    var s = cls.sign || 0;
    if (s === 0 && (type === 'turn' || type === 'slight' || type === 'hard' || type === 'uturn' ||
        type === 'highway_out' || type === 'highway_in' || type === 'fork' || type === 'lanechange')) {
        s = 1;
    }
    var k = size / 52;
    function P(x, y) { return { x: cx + x * k, y: cy + y * k }; }
    function flip(p) { return s < 0 ? { x: cx - (p.x - cx), y: p.y } : p; }
    function flipAll(arr) {
        var i;
        var o = [];
        for (i = 0; i < arr.length; i++) o.push(flip(arr[i]));
        return o;
    }

    if (type === 'destination') {
        return { lines: [
            [P(0, 18), P(0, -8)],
            [P(0, -8), P(-9, 2)],
            [P(0, -8), P(9, 2)],
        ], rings: [{ x: cx, y: cy + 20 * k, r: 4.2 * k }] };
    }

    if (type === 'straight') {
        return { lines: [
            [P(0, 20), P(0, -16)],
            [P(0, -16), P(-11, -2)],
            [P(0, -16), P(11, -2)],
        ] };
    }

    if (type === 'slight') {
        /* Smooth curved shaft, clearly bent — a two-segment polyline
           with a shallow dog-leg was reading as a straight arrow. */
        var slight = [P(0, 20)];
        var si, sa, sR = 16;
        for (si = 0; si <= 14; si++) {
            sa = (si / 14) * Math.PI * 0.62;
            slight.push(P(
                (sR - Math.cos(sa) * sR),
                6 - Math.sin(sa) * sR
            ));
        }
        var sTip = slight[slight.length - 1];
        var sPrev = slight[slight.length - 3];
        var sdx = sTip.x - sPrev.x, sdy = sTip.y - sPrev.y;
        var sl = Math.sqrt(sdx * sdx + sdy * sdy) || 1;
        sdx /= sl; sdy /= sl;
        var snx = -sdy, sny = sdx;
        var sBackX = sTip.x - sdx * 11 * k;
        var sBackY = sTip.y - sdy * 11 * k;
        return { lines: [
            flipAll(slight),
            flipAll([{ x: sTip.x, y: sTip.y }, { x: sBackX + snx * 7.5 * k, y: sBackY + sny * 7.5 * k }]),
            flipAll([{ x: sTip.x, y: sTip.y }, { x: sBackX - snx * 7.5 * k, y: sBackY - sny * 7.5 * k }]),
        ] };
    }

    if (type === 'hard') {
        return { lines: [
            flipAll([P(-2, 20), P(-2, 2), P(14, 2)]),
            flipAll([P(14, 2), P(4, -8)]),
            flipAll([P(14, 2), P(4, 12)]),
        ] };
    }

    if (type === 'uturn') {
        var ring = [];
        var i;
        for (i = 0; i <= 18; i++) {
            var t = i / 18;
            var a = Math.PI + t * Math.PI;
            ring.push(P(Math.cos(a) * 12, -2 + Math.sin(a) * 12));
        }
        ring.unshift(P(12, 20));
        // the right/left stem goes down then around
        var stem = [];
        for (i = 0; i <= 20; i++) {
            var tt = i / 20;
            var aa = Math.PI * 0.5 + tt * Math.PI;
            stem.push(P(Math.cos(aa) * 12 * (s || -1) * -1 + 0, 6 + Math.sin(aa) * 11));
        }
        // simpler U: up the inner side, arc, down the outer side, arrow at the bottom of the return
        var u = [];
        u.push(P(-10 * (s || -1), 20));
        u.push(P(-10 * (s || -1), -2));
        for (i = 0; i <= 14; i++) {
            var t2 = i / 14;
            var a2 = Math.PI + t2 * Math.PI * (s || -1);
            // from west to east over the top if s=-1 (left uturn)
            var start = s < 0 ? Math.PI : 0;
            var a3 = start + t2 * Math.PI * (s < 0 ? 1 : -1);
            u.push(P(Math.cos(a3) * 10, -2 + Math.sin(a3) * 10));
        }
        u.push(P(10 * (s || -1) * -1, 8));
        var tip = P(10 * (s >= 0 ? -1 : 1), 18);
        return { lines: [
            u,
            [P(10 * (s >= 0 ? -1 : 1), 8), P(10 * (s >= 0 ? -1 : 1) - 9, 8)],
            [P(10 * (s >= 0 ? -1 : 1), 8), P(10 * (s >= 0 ? -1 : 1) + 2, -1)],
        ] };
    }

    if (type === 'roundabout') {
        /* Simple curved arrow like the windshield photo: a vertical
           stem that bends toward the exit, with a chevron at the tip.
           Not a ring-and-exit glyph. */
        var side = s < 0 ? -1 : 1;
        var R = 14;
        var shaft = [P(0, 20), P(0, 4)];
        var i, a, span;
        span = Math.PI * 0.70;
        for (i = 0; i <= 16; i++) {
            a = (i / 16) * span;
            shaft.push(P(
                side * (R - Math.cos(a) * R),
                4 - Math.sin(a) * R
            ));
        }
        var tip = shaft[shaft.length - 1];
        var prev = shaft[shaft.length - 3];
        var dx = tip.x - prev.x;
        var dy = tip.y - prev.y;
        var len = Math.sqrt(dx * dx + dy * dy) || 1;
        dx /= len; dy /= len;
        var nx = -dy, ny = dx;
        var backX = tip.x - dx * 12 * k;
        var backY = tip.y - dy * 12 * k;
        return { lines: [
            shaft,
            [{ x: tip.x, y: tip.y }, { x: backX + nx * 8 * k, y: backY + ny * 8 * k }],
            [{ x: tip.x, y: tip.y }, { x: backX - nx * 8 * k, y: backY - ny * 8 * k }],
        ] };
    }

    if (type === 'highway_out' || type === 'fork' || type === 'highway_in') {
        // faint through-road, bold ramp with a proper chevron
        return {
            dim: [
                flipAll([P(-7, 20), P(-7, -14)]),
                flipAll([P(-7, -14), P(-16, -4)]),
                flipAll([P(-7, -14), P(2, -4)]),
            ],
            lines: [
                flipAll([P(-7, 10), P(15, -16)]),
                flipAll([P(15, -16), P(3, -13)]),
                flipAll([P(15, -16), P(13, -3)]),
            ],
        };
    }

    // default left/right 90
    return { lines: [
        flipAll([P(0, 20), P(0, 0), P(16, 0)]),
        flipAll([P(16, 0), P(5, -10)]),
        flipAll([P(16, 0), P(5, 10)]),
    ] };
}

function drawArrow(data, w, h, cx, cy, size, cls) {
    var art = arrowPts(cx, cy, size, cls);
    if (art.roundabout) {
        drawRoundaboutIcon(data, w, h, cx, cy, size, cls);
        return;
    }
    var width = Math.max(2.6, size * 0.072);
    var i;
    if (art.dim) {
        for (i = 0; i < art.dim.length; i++) {
            strokePolyline(data, w, h, art.dim[i], width * 0.85, 255, 255, 255, 0.35, null);
        }
    }
    if (art.lines) {
        for (i = 0; i < art.lines.length; i++) {
            strokePolyline(data, w, h, art.lines[i], width, 255, 255, 255, 1, null);
        }
    }
    if (art.rings) {
        for (i = 0; i < art.rings.length; i++) {
            fillCircle(data, w, h, art.rings[i].x, art.rings[i].y, art.rings[i].r, 255, 255, 255, 1);
        }
    }
}

function drawCalFrame(data, w, h) {
    var pts = [{ x: 1, y: 1 }, { x: w - 2, y: 1 }, { x: w - 2, y: h - 2 }, { x: 1, y: h - 2 }, { x: 1, y: 1 }];
    strokePolyline(data, w, h, pts, 1.4, 0, 200, 255, 0.85, null);
    // safe-zone reminder: a faint cross at the map/info split
    var mid = Math.round(w * 0.60);
    strokePolyline(data, w, h, [{ x: mid, y: 4 }, { x: mid, y: h - 4 }], 1.0, 0, 200, 255, 0.35, null);
}

/**
 * Render one HUD frame into an RGBA Buffer (row-major, rgba8, unpremultiplied).
 * options:
 *   w, h            canvas size (default 360x170)
 *   maneuver        decoded guidance object { kind, dir, geom, exit, exitAngle, side, dist, unit }
 *   progress        0..1, or omitted and derived from remaining metres
 *   calibrate       draw the visible-area frame
 *   empty           no maneuver: draw nothing (or a faint idle mark if idleMark)
 *   idleMark        when empty, draw a very faint waiting triangle
 */

function laneList(m) {
    var row = m && m.lanes && m.lanes.lanes;
    if (!row || !row.length) return null;
    return row.length > 8 ? row.slice(0, 8) : row;
}

function laneKey(m) {
    var rows = laneList(m);
    if (!rows) return '';
    var i, s = '', l;
    for (i = 0; i < rows.length; i++) {
        l = rows[i] || {};
        if (i) s += ',';
        s += (l.hi ? '*' : '') + (l.follow || 'NONE');
    }
    return s;
}

function laneDirAngle(follow) {
    var d = follow || 'STRAIGHT_ON';
    if (d === 'SLIGHT_LEFT') return -28;
    if (d === 'LEFT') return -55;
    if (d === 'HARD_LEFT') return -90;
    if (d === 'UTURN_LEFT') return -150;
    if (d === 'SLIGHT_RIGHT') return 28;
    if (d === 'RIGHT') return 55;
    if (d === 'HARD_RIGHT') return 90;
    if (d === 'UTURN_RIGHT') return 150;
    return 0;
}

/** Flat icon-row arrow (not a 3D lane model). Bright when highlighted. */
function drawLaneArrow(data, w, h, cx, cy, size, follow, bright) {
    var ang = laneDirAngle(follow) * Math.PI / 180;
    var a = bright ? 1 : 0.90;
    var r = bright ? 255 : 168;
    var g = bright ? 255 : 168;
    var b = bright ? 255 : 172;
    var shaft = size * 0.42;
    var head = size * 0.38;
    var half = size * 0.13;
    var wing = size * 0.30;
    /* Screen y grows down; angle 0 points up. */
    var ux = Math.sin(ang);
    var uy = -Math.cos(ang);
    var px = -uy;
    var py = ux;
    var tipX = cx + ux * shaft;
    var tipY = cy + uy * shaft;
    var baseX = cx - ux * shaft * 0.72;
    var baseY = cy - uy * shaft * 0.72;
    var neckX = tipX - ux * head;
    var neckY = tipY - uy * head;
    strokePolyline(data, w, h,
        [{ x: baseX, y: baseY }, { x: neckX, y: neckY }],
        Math.max(2.2, size * 0.16), r, g, b, a, null);
    fillTriangle(data, w, h,
        tipX, tipY,
        neckX + px * wing, neckY + py * wing,
        neckX - px * wing, neckY - py * wing,
        r, g, b, a);
}

function drawLaneRow(data, w, h, cx, cy, lanes) {
    if (!lanes || !lanes.length) return;
    var n = lanes.length;
    var size = Math.max(16, Math.min(26, w * 0.11));
    var gap = Math.max(6, size * 0.42);
    var total = n * size + (n - 1) * gap;
    var x0 = cx - total * 0.5 + size * 0.5;
    var i, l, follow, hi;
    for (i = 0; i < n; i++) {
        l = lanes[i] || {};
        follow = l.follow && l.follow !== 'NONE' ? l.follow : ((l.others && l.others[0]) || 'STRAIGHT_ON');
        hi = !!l.hi;
        drawLaneArrow(data, w, h, x0 + i * (size + gap), cy, size, follow, hi);
    }
}

function splitDistLabel(dist) {

    if (!dist) return { num: '', unit: '' };
    var m = String(dist).match(/^([0-9.]+)(.*)$/);
    if (!m) return { num: String(dist), unit: '' };
    return { num: m[1], unit: (m[2] || '').replace(/^\s+/, '') };
}

function drawManeuverBadge(data, w, h, cx, cy, cls, dist, arrowSize, digitPx) {
    var size = (arrowSize || Math.min(w, h) * 0.42) * 0.96;
    var px = digitPx || Math.max(22, size * 0.58);
    var parts = splitDistLabel(dist);
    var label = (parts.num || '') + (parts.unit || '');
    var textW = label ? fontAtlas.measure(label, px) : 0;
    var gap = Math.max(10, size * 0.18);
    var total = size + (textW ? gap + textW : 0);
    var left = cx - total * 0.5;
    var arrowCx = left + size * 0.52;
    var arrowCy = cy;
    var scrimW = total * 0.5 + Math.max(16, size * 0.22);
    var scrimH = Math.max(size * 0.52, px * 0.62) + Math.max(12, size * 0.22);
    drawPillScrim(data, w, h, cx, cy, scrimW, scrimH);
    drawArrow(data, w, h, arrowCx, arrowCy, size, cls);
    if (label) {
        var tx = left + size + gap;
        var baseline = cy + px * 0.28 + 5;
        fontAtlas.draw(data, w, h, label, tx, baseline, px, 255, 255, 255, 1, 'left');
    }
    return total;
}

function renderFrame(options) {
    var opt = options || {};
    var arrowOnly = !!opt.arrowOnly;
    var w = opt.w > 0 ? opt.w : (arrowOnly ? ARROW_W : CANVAS_W);
    var h = opt.h > 0 ? opt.h : (arrowOnly ? ARROW_H : CANVAS_H);
    var data = Buffer.alloc(w * h * 4); // zeros = transparent black
    var layout = layoutOf(w, h);
    try {
        if (opt.calibrate) drawCalFrame(data, w, h);
        var m = opt.maneuver;
        if (!m && !opt.idleMark) return data;
        if (!m && opt.idleMark && !arrowOnly) {
            var idlePts = projectPath(layout, lineUV(0, 0, 0, 0.55, 8));
            strokePolyline(data, w, h, idlePts, 2.0, GREEN_R, GREEN_G, GREEN_B, 0.25, greenFade(layout));
            drawCar(data, w, h, layout, -Math.PI / 2);
            return data;
        }
        var metres = metresOf(m);
        var progress = opt.progress != null ? clamp(opt.progress, 0, 1) : progressFromMetres(metres);
        var cls = classify(m);
        if (!arrowOnly) {
            var gFade = greenFade(layout);
            var nFade = mapFade(layout);
            var nets = greyNetwork(cls, progress);
            var ni;
            var scaleW = w / CANVAS_W;
            var greyW = Math.max(0.85, 1.05 * scaleW);
            for (ni = 0; ni < nets.length; ni++) {
                strokePolyline(data, w, h, projectPath(layout, nets[ni]), greyW, GREY_R, GREY_G, GREY_B, 0.34, nFade);
            }
            var gPath = projectPath(layout, greenPath(cls, progress));
            drawGlowingPath(data, w, h, gPath, gFade);
            drawCar(data, w, h, layout, carHeading(gPath));
        }

        var dist = formatDistance(m);
        var lanes = laneList(m);
        if (arrowOnly) {
            var badgeSize = Math.min(h * 0.42, 86);
            var digitPx = Math.max(28, Math.min(44, h * 0.24));
            var badgeCy = h * 0.36;
            drawManeuverBadge(data, w, h, w * 0.50, badgeCy, cls, dist, badgeSize, digitPx);
            if (lanes) drawLaneRow(data, w, h, w * 0.50, h * 0.78, lanes);
        } else {
            var infoCx = layout.infoX + layout.infoW * 0.50;
            var infoCy = layout.mapY + layout.mapH * (lanes ? 0.40 : 0.48);
            var arrowSize = Math.min(layout.infoW * 0.62, layout.mapH * 0.42, 70);
            var digitPx2 = Math.max(20, Math.min(32, layout.infoW * 0.26));
            drawManeuverBadge(data, w, h, infoCx, infoCy, cls, dist, arrowSize, digitPx2);
            if (lanes) {
                drawLaneRow(data, w, h, infoCx, infoCy + arrowSize * 0.72, lanes);
            }
        }
    } catch (err) {
        // never throw out of a render: a bad frame is better than a dead app
        try {
            strokePolyline(data, w, h, [{ x: 4, y: 4 }, { x: 12, y: 4 }], 2, 255, 40, 40, 0.8, null);
        } catch (e2) { /* ignore */ }
    }
    return data;
}

function frameKey(options) {
    var opt = options || {};
    var m = opt.maneuver;
    var metres = metresOf(m);
    var progress = opt.progress != null ? clamp(opt.progress, 0, 1) : progressFromMetres(metres);
    var bucket = Math.round(progress * 40); // 2.5 % steps
    return [
        opt.w || CANVAS_W,
        opt.h || CANVAS_H,
        opt.calibrate ? 1 : 0,
        opt.arrowOnly ? 1 : 0,
        m ? formatDistance(m) : '',
        maneuverKey(m),
        laneKey(m),
        bucket,
        opt.idleMark ? 1 : 0,
    ].join('|');
}

function createCanvas(w, h) {
    return Buffer.alloc((w || CANVAS_W) * (h || CANVAS_H) * 4);
}

module.exports = {
    CANVAS_W: CANVAS_W,
    CANVAS_H: CANVAS_H,
    ARROW_W: ARROW_W,
    ARROW_H: ARROW_H,
    renderFrame: renderFrame,
    frameKey: frameKey,
    formatDistance: formatDistance,
    roundaboutExitBearing: roundaboutExitBearing,
    metresOf: metresOf,
    progressFromMetres: progressFromMetres,
    classify: classify,
    maneuverKey: maneuverKey,
    laneKey: laneKey,
    createCanvas: createCanvas,
    layoutOf: layoutOf,
};
