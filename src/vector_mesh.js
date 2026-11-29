'use strict';
var schematic = require('./schematic.js');
/**
 * 3D vector road / route / car meshes for cluster-render, plus a
 * software rasterizer that uses the same perspective camera and the
 * same GLSL ES 1.00 shading terms so previews match the head unit.
 *
 * Geometry is authored in the car frame: +x right, +y up, -z ahead.
 * A mesh layer's camera looks down its -z (PROTOCOL.md).
 *
 * Draw order (parts 1-7):
 *   1 grey roads at grade, 2 dark outline of elevated roads,
 *   3 elevated grey roads, 4 dark route underlay + faded grey tail,
 *   5 green glow, 6 mint-green core, 7 white nav chevron.
 *
 * Geometry is replaced at most once a second. Between rebuilds the
 * world parts are transformed so the chevron stays locked on the
 * route; the camera itself stays at DEFAULT_CAMERA (or
 * MINIMAL_CAMERA when the HUD is in the Li-style ribbon mode).
 */

var ROAD_VS =
    '#version 100\n' +
    'attribute vec3 a_position;\n' +
    'attribute vec2 a_texcoord;\n' +
    'attribute vec4 a_color;\n' +
    'uniform mat4 u_mvp;\n' +
    'varying float v_edge;\n' +
    'varying float v_fade;\n' +
    'varying vec4 v_color;\n' +
    'varying vec3 v_clip;\n' +
    'void main() {\n' +
    '    v_edge = a_texcoord.x;\n' +
    '    v_fade = a_texcoord.y;\n' +
    '    v_color = a_color;\n' +
    '    gl_Position = u_mvp * vec4(a_position, 1.0);\n' +
    '    v_clip = gl_Position.xyw;\n' +
    '}\n';

var ROAD_FS =
    '#version 100\n' +
    '#ifdef GL_FRAGMENT_PRECISION_HIGH\n' +
    'precision highp float;\n' +
    '#else\n' +
    'precision mediump float;\n' +
    '#endif\n' +
    'varying float v_edge;\n' +
    'varying float v_fade;\n' +
    'varying vec4 v_color;\n' +
    'varying vec3 v_clip;\n' +
    'void main() {\n' +
    '    float e = abs(v_edge);\n' +
    '    float aa = 1.0 - smoothstep(0.48, 1.0, e);\n' +
    '    aa *= aa * (3.0 - 2.0 * aa);\n' +
    '    vec2 uv = (v_clip.xy / max(v_clip.z, 1e-4)) * 0.5 + vec2(0.5, 0.5);\n' +
    '    vec2 c = uv - vec2(0.42, 0.38);\n' +
    '    c.x *= 1.08;\n' +
    '    float vig = 1.0 - smoothstep(0.55, 0.98, length(c));\n' +
    '    float rightFade = 1.0 - smoothstep(0.80, 0.96, uv.x);\n' +
    '    float topFade = 1.0 - smoothstep(0.93, 1.0, uv.y);\n' +
    '    float botFade = smoothstep(0.0, 0.04, uv.y);\n' +
    '    float a = v_color.a * v_fade * aa * vig * rightFade * topFade * botFade;\n' +
    '    if (a < 0.012) discard;\n' +
    '    gl_FragColor = vec4(v_color.rgb, a);\n' +
    '}\n';

var GLOW_FS =
    '#version 100\n' +
    '#ifdef GL_FRAGMENT_PRECISION_HIGH\n' +
    'precision highp float;\n' +
    '#else\n' +
    'precision mediump float;\n' +
    '#endif\n' +
    'varying float v_edge;\n' +
    'varying float v_fade;\n' +
    'varying vec4 v_color;\n' +
    'varying vec3 v_clip;\n' +
    'void main() {\n' +
    '    float e = abs(v_edge);\n' +
    '    float halo = 1.0 - smoothstep(0.22, 1.0, e);\n' +
    '    halo = halo * halo;\n' +
    '    vec2 uv = (v_clip.xy / max(v_clip.z, 1e-4)) * 0.5 + vec2(0.5, 0.5);\n' +
    '    vec2 c = uv - vec2(0.42, 0.38);\n' +
    '    c.x *= 1.08;\n' +
    '    float vig = 1.0 - smoothstep(0.55, 0.98, length(c));\n' +
    '    float rightFade = 1.0 - smoothstep(0.80, 0.96, uv.x);\n' +
    '    float topFade = 1.0 - smoothstep(0.93, 1.0, uv.y);\n' +
    '    float botFade = smoothstep(0.0, 0.04, uv.y);\n' +
    '    float a = v_color.a * v_fade * halo * vig * rightFade * topFade * botFade;\n' +
    '    if (a < 0.01) discard;\n' +
    '    gl_FragColor = vec4(v_color.rgb, a);\n' +
    '}\n';

var CAR_VS =
    '#version 100\n' +
    'attribute vec3 a_position;\n' +
    'attribute vec4 a_color;\n' +
    'uniform mat4 u_mvp;\n' +
    'varying vec4 v_color;\n' +
    'void main() {\n' +
    '    v_color = a_color;\n' +
    '    gl_Position = u_mvp * vec4(a_position, 1.0);\n' +
    '}\n';

var CAR_FS =
    '#version 100\n' +
    'precision mediump float;\n' +
    'varying vec4 v_color;\n' +
    'void main() {\n' +
    '    gl_FragColor = v_color;\n' +
    '}\n';

var PARTS = {
    roadsLow: 1,
    roadsHighStroke: 2,
    roadsHigh: 3,
    underlay: 4,
    glow: 5,
    core: 6,
    car: 7,
    roads: 1,
};

var FOLLOW_PARTS = [1, 2, 3, 4, 5, 6];
var ALL_PARTS = [1, 2, 3, 4, 5, 6, 7];
var UNIFORM_PARTS = [1, 2, 3, 4, 5, 6];

/* Elongated chase camera, slightly to the right so the car and
   road net sit left-of-centre and the arrow stack has air. */
var DEFAULT_CAMERA = {
    projection: 'perspective',
    fov: 34,
    near: 3.5,
    far: 820,
    cx: 6,
    cy: 62,
    cz: 87,
    crx: -26,
    cry: 0,
    crz: 0,
};

/* Closer, slightly less downward chase cam used only in `minimal`
   mode. Pulls the near ribbon down onto the pavement in front of the
   car so the path reads as a road coming from the bumper, not a line
   starting at the horizon and pointing into the sky. 3D-net mode
   keeps DEFAULT_CAMERA so the grey streets do not re-frame. */
var MINIMAL_CAMERA = {
    projection: 'perspective',
    fov: 36,
    near: 3.5,
    far: 820,
    cx: 6,
    cy: 47,
    cz: 66,
    crx: -21,
    cry: 0,
    crz: 0,
};

var MESH_W = 420;
var MESH_H = 220;

/* Mid grey so the net sits as spatial background on an additive optical HUD
   (black = transparent). rgb(115,128,142); links one step darker. The
   highlighted route is a saturated low-R green #10F078 that stays distinct
   after additive compositing on a daytime sky. */
var GREY = { r: 115 / 255, g: 128 / 255, b: 142 / 255, a: 0.88 };
var GREY_LINK = { r: 92 / 255, g: 104 / 255, b: 116 / 255, a: 0.78 };
var GREY_TAIL = { r: 100 / 255, g: 112 / 255, b: 124 / 255, a: 0.55 };
var STROKE = { r: 0, g: 0, b: 0, a: 0.94 };
var UNDERLAY = { r: 0, g: 0, b: 0, a: 0.94 };
var GLOW = { r: 0x00 / 255, g: 0xE8 / 255, b: 0x6C / 255, a: 0.30 };
var CORE = { r: 0x10 / 255, g: 0xF0 / 255, b: 0x78 / 255, a: 1 };
var ROAD_MIN_PX = 1.45;
var ROUTE_MIN_PX = 2.6;
var ROUTE_GLOW_MIN_PX = 3.4;
/* Minimal-mode floors. The 2.6 / 3.4 px pair was sized against a
   1.45 px grey net; once the net is gone the ribbon has to hold its
   own weight, especially the far segment against a daytime sky. */
var ROUTE_MIN_PX_MINIMAL = 4.0;
var ROUTE_GLOW_MIN_PX_MINIMAL = 6.0;
var MIN_ROAD_PART_M = 32;
/* Metres ahead of the car origin where the green line may start: enlarged
   chevron tip (~3.2 m) plus a 4–6 px optical gap (~0.7–1.0 m). */
var ROUTE_START_AHEAD = 4.2;

var HIGH_Y = 3.0;
var SNAP_ROUTE_M = 25;
var SNAP_ROAD_M = 12;
var MASK_RADIUS = 3.2;

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(e0, e1, x) {
    var t = clamp((e0 === e1) ? 1 : (x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
}
function hypot2(dx, dz) { return Math.sqrt(dx * dx + dz * dz); }

function emptyGeom() {
    return { positions: [], texcoords: [], colors: [], indices: [] };
}

function placeholderGeom() {
    var g = emptyGeom();
    g.positions.push(0, -20, 0, 0, -20, 0, 0, -20, 0);
    g.texcoords.push(0, 0, 0, 0, 0, 0);
    g.colors.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    g.indices.push(0, 1, 2);
    return g;
}

function ensureGeom(g) {
    if (g && g.indices && g.indices.length >= 3 && g.positions && g.positions.length >= 9) return g;
    return placeholderGeom();
}

function fadeAt(x, z, opt) {
    var ahead = -z;
    var aMax = opt.ahead != null ? opt.ahead : 480;
    var aFade = opt.aheadFade != null ? opt.aheadFade : 220;
    var back = opt.behind != null ? opt.behind : 52;
    var side = opt.side != null ? opt.side : 280;
    var sFade = opt.sideFade != null ? opt.sideFade : 120;
    var fa = smoothstep(aMax, aMax - aFade, ahead);
    var fb = smoothstep(-back, -back + 26, ahead);
    var fs = smoothstep(side, side - sFade, Math.abs(x));
    var radial = Math.sqrt(x * x + ahead * ahead);
    var fr = 1 - smoothstep(aMax * 0.78, aMax * 0.98, radial);
    var f = fa * fb * fs * fr;
    if (opt.fadeFloor != null && f > 0.02 && f < opt.fadeFloor) f = opt.fadeFloor;
    return f;
}

function copyPt(p) {
    return { x: p.x, y: p.y || 0, z: p.z };
}

function resample(pts, maxLen) {
    var out = [];
    var i;
    if (!pts || pts.length < 2) return pts || [];
    out.push(copyPt(pts[0]));
    for (i = 0; i < pts.length - 1; i++) {
        var a = pts[i], b = pts[i + 1];
        var dx = b.x - a.x, dy = (b.y || 0) - (a.y || 0), dz = b.z - a.z;
        var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        var n = Math.max(1, Math.ceil(len / (maxLen || 10)));
        var k;
        for (k = 1; k <= n; k++) {
            var t = k / n;
            out.push({
                x: lerp(a.x, b.x, t),
                y: lerp(a.y || 0, b.y || 0, t),
                z: lerp(a.z, b.z, t),
            });
        }
    }
    return out;
}

function chaikin(pts, rounds) {
    var src = pts, r, i, out, a, b;
    for (r = 0; r < (rounds || 1); r++) {
        if (src.length < 3) return src;
        out = [copyPt(src[0])];
        for (i = 0; i < src.length - 1; i++) {
            a = src[i];
            b = src[i + 1];
            out.push({
                x: a.x * 0.75 + b.x * 0.25,
                y: (a.y || 0) * 0.75 + (b.y || 0) * 0.25,
                z: a.z * 0.75 + b.z * 0.25,
            });
            out.push({
                x: a.x * 0.25 + b.x * 0.75,
                y: (a.y || 0) * 0.25 + (b.y || 0) * 0.75,
                z: a.z * 0.25 + b.z * 0.75,
            });
        }
        out.push(copyPt(src[src.length - 1]));
        src = out;
    }
    return src;
}

function atPt(pts, i) {
    if (i < 0) i = 0;
    if (i >= pts.length) i = pts.length - 1;
    return pts[i];
}

function lerpPt(a, b, ta, tb, t) {
    if (Math.abs(tb - ta) < 1e-9) return copyPt(a);
    var u = (t - ta) / (tb - ta);
    return {
        x: a.x + (b.x - a.x) * u,
        y: (a.y || 0) + ((b.y || 0) - (a.y || 0)) * u,
        z: a.z + (b.z - a.z) * u,
    };
}

function knotSpan(ti, a, b, alpha) {
    var dx = b.x - a.x, dy = (b.y || 0) - (a.y || 0), dz = b.z - a.z;
    var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return ti + Math.pow(Math.max(d, 1e-6), alpha);
}

/**
 * Centripetal Catmull-Rom (alpha 0.5): no cusps or loops, even on
 * tight S-bends and cloverleaf entries.
 */
function catmullRom(pts, samplesPerSeg) {
    if (!pts || pts.length < 2) return pts || [];
    if (pts.length === 2) return resample(pts, 5);
    var n = samplesPerSeg == null ? 6 : samplesPerSeg;
    if (n < 2) n = 2;
    var out = [copyPt(pts[0])];
    var i, s;
    var alpha = 0.5;
    for (i = 0; i < pts.length - 1; i++) {
        var p0 = atPt(pts, i - 1);
        var p1 = atPt(pts, i);
        var p2 = atPt(pts, i + 1);
        var p3 = atPt(pts, i + 2);
        var t0 = 0;
        var t1 = knotSpan(t0, p0, p1, alpha);
        var t2 = knotSpan(t1, p1, p2, alpha);
        var t3 = knotSpan(t2, p2, p3, alpha);
        for (s = 1; s <= n; s++) {
            var t = t1 + (t2 - t1) * (s / n);
            var a1 = lerpPt(p0, p1, t0, t1, t);
            var a2 = lerpPt(p1, p2, t1, t2, t);
            var a3 = lerpPt(p2, p3, t2, t3, t);
            var b1 = lerpPt(a1, a2, t0, t2, t);
            var b2 = lerpPt(a2, a3, t1, t3, t);
            out.push(lerpPt(b1, b2, t1, t2, t));
        }
    }
    return out;
}

function simplifyColinear(pts, minKeep) {
    if (!pts || pts.length < 3) return pts || [];
    var out = [copyPt(pts[0])];
    var i;
    var keep = minKeep == null ? 10 : minKeep;
    for (i = 1; i < pts.length - 1; i++) {
        var a = out[out.length - 1], b = pts[i], c = pts[i + 1];
        var dx1 = b.x - a.x, dz1 = b.z - a.z;
        var dx2 = c.x - b.x, dz2 = c.z - b.z;
        var l1 = hypot2(dx1, dz1) || 1;
        var l2 = hypot2(dx2, dz2) || 1;
        var dot = (dx1 * dx2 + dz1 * dz2) / (l1 * l2);
        if (dot > 0.998 && l1 < keep) continue;
        out.push(copyPt(b));
    }
    out.push(copyPt(pts[pts.length - 1]));
    return out;
}

function smoothPolyline(pts, spacing) {
    if (!pts || pts.length < 2) return pts || [];
    var simple = simplifyColinear(pts, spacing || 16);
    var spaced = resample(simple, spacing || 16);
    if (spaced.length < 3) return spaced;
    return resample(catmullRom(spaced, 6), 5);
}

function clipWindow(pts, opt) {
    var ahead = (opt.ahead || 540) + 40;
    var back = (opt.behind || 48) + 30;
    var side = (opt.side || 300) + 40;
    var keep = [];
    var i, p;
    for (i = 0; i < pts.length; i++) {
        p = pts[i];
        if (p.x < -side || p.x > side || -p.z < -back || -p.z > ahead) keep.push(0);
        else keep.push(1);
    }
    var out = [];
    for (i = 0; i < pts.length; i++) {
        if (keep[i]) out.push(pts[i]);
        else if (out.length && out[out.length - 1] !== null) out.push(null);
    }
    var parts = [];
    var cur = [];
    for (i = 0; i < out.length; i++) {
        if (!out[i]) {
            if (cur.length >= 2) parts.push(cur);
            cur = [];
        } else cur.push(out[i]);
    }
    if (cur.length >= 2) parts.push(cur);
    return parts;
}


function eyeDepth(cam, x, y, z) {
    var v = viewMatrix(cam || DEFAULT_CAMERA);
    return v[2] * x + v[6] * y + v[10] * z + v[14];
}

function minHalfW(cam, x, y, z, minPx, vh) {
    var fov = ((cam && cam.fov) || DEFAULT_CAMERA.fov) * Math.PI / 180;
    var depth = -eyeDepth(cam, x, y, z);
    if (depth < 2) depth = 2;
    return (minPx || 1) * Math.tan(fov * 0.5) * depth / (vh || MESH_H);
}

function appendRibbon(geom, pts, halfW, color, opt) {
    if (!pts || pts.length < 2) return;
    var n = pts.length;
    var i;
    var left = new Array(n);
    var i0 = geom.positions.length / 3;
    opt = opt || {};
    var cam = opt.cam || DEFAULT_CAMERA;
    for (i = 0; i < n; i++) {
        var prev = i > 0 ? pts[i - 1] : pts[i];
        var next = i < n - 1 ? pts[i + 1] : pts[i];
        var dx = next.x - prev.x;
        var dz = next.z - prev.z;
        var len = Math.sqrt(dx * dx + dz * dz);
        if (len < 1e-5) {
            if (i > 0) { left[i] = left[i - 1]; continue; }
            dx = 0; dz = -1; len = 1;
        }
        var nx = -dz / len;
        var nz = dx / len;
        var hw = halfW;
        if (opt.nearScale && opt.nearDist) {
            var aheadN = -pts[i].z;
            var nt = aheadN / opt.nearDist;
            if (nt < 0) nt = 0;
            if (nt > 1) nt = 1;
            nt = nt * nt * (3 - 2 * nt);
            hw = halfW * ((opt.nearScale || 1) * (1 - nt) + nt);
        }
        if (opt.padPx) hw += minHalfW(cam, pts[i].x, pts[i].y || 0, pts[i].z, opt.padPx, opt.vh);
        if (opt.minPx) {
            var mh = minHalfW(cam, pts[i].x, pts[i].y || 0, pts[i].z, opt.minPx, opt.vh);
            if (hw < mh) hw = mh;
        }
        var mx = nx, mz = nz, scale = hw;
        if (i > 0 && i < n - 1) {
            var dx0 = pts[i].x - pts[i - 1].x, dz0 = pts[i].z - pts[i - 1].z;
            var dx1 = pts[i + 1].x - pts[i].x, dz1 = pts[i + 1].z - pts[i].z;
            var l0 = Math.sqrt(dx0 * dx0 + dz0 * dz0) || 1;
            var l1 = Math.sqrt(dx1 * dx1 + dz1 * dz1) || 1;
            var n0x = -dz0 / l0, n0z = dx0 / l0;
            var n1x = -dz1 / l1, n1z = dx1 / l1;
            mx = n0x + n1x;
            mz = n0z + n1z;
            var ml = Math.sqrt(mx * mx + mz * mz);
            if (ml < 1e-5) { mx = nx; mz = nz; ml = 1; }
            mx /= ml; mz /= ml;
            var d = mx * n0x + mz * n0z;
            if (d < 0.28) d = 0.28;
            scale = hw / d;
            if (scale > hw * 2.8) scale = hw * 2.8;
        }
        left[i] = { x: mx * scale, z: mz * scale };
    }
    for (i = 0; i < n; i++) {
        var p = pts[i];
        var f = fadeAt(p.x, p.z, opt);
        var y = (p.y || 0) + (opt.yBias || 0);
        geom.positions.push(p.x + left[i].x, y, p.z + left[i].z);
        geom.texcoords.push(-1, f);
        geom.colors.push(color.r, color.g, color.b, color.a);
        geom.positions.push(p.x - left[i].x, y, p.z - left[i].z);
        geom.texcoords.push(1, f);
        geom.colors.push(color.r, color.g, color.b, color.a);
    }
    for (i = 0; i < n - 1; i++) {
        var a = i0 + i * 2;
        geom.indices.push(a, a + 1, a + 2);
        geom.indices.push(a + 1, a + 3, a + 2);
    }
}

function visualWidth(road) {
    var cls = (road && road.class) || '';
    if (cls === 'motorway' || cls === 'trunk') return 1.28;
    if (cls === 'roundabout' || cls === 'primary') return 1.08;
    if (/link|ramp/.test(cls)) return 0.90;
    return 0.78;
}

function classRank(cls) {
    cls = cls || '';
    if (cls === 'motorway' || cls === 'trunk') return 6;
    if (cls === 'primary' || cls === 'roundabout') return 5;
    if (cls === 'motorway_link' || cls === 'secondary') return 4;
    if (cls === 'tertiary') return 3;
    if (/link|ramp/.test(cls)) return 3;
    return 1;
}

function roadColor(road) {
    var cls = (road && road.class) || '';
    if (cls === 'motorway' || cls === 'trunk') {
        return { r: 128 / 255, g: 138 / 255, b: 150 / 255, a: 0.90 };
    }
    if (/link|ramp|service|residential/.test(cls)) return GREY_LINK;
    return GREY;
}

function distPointSeg(px, pz, ax, az, bx, bz) {
    var dx = bx - ax, dz = bz - az;
    var l2 = dx * dx + dz * dz;
    var t = l2 < 1e-9 ? 0 : ((px - ax) * dx + (pz - az) * dz) / l2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    var qx = ax + t * dx, qz = az + t * dz;
    var ex = px - qx, ez = pz - qz;
    return { d: Math.sqrt(ex * ex + ez * ez), t: t, x: qx, z: qz };
}

function projectOnPolyline(x, z, pts) {
    if (!pts || pts.length < 2) return null;
    var best = null;
    var i, acc = 0;
    for (i = 0; i < pts.length - 1; i++) {
        var a = pts[i], b = pts[i + 1];
        var dx = b.x - a.x, dz = b.z - a.z;
        var len = hypot2(dx, dz);
        var hit = distPointSeg(x, z, a.x, a.z, b.x, b.z);
        if (!best || hit.d < best.d) {
            var tx = dx, tz = dz;
            if (len < 1e-5 && i + 2 < pts.length) {
                tx = pts[i + 2].x - b.x;
                tz = pts[i + 2].z - b.z;
            }
            best = {
                d: hit.d,
                x: hit.x,
                y: lerp(a.y || 0, b.y || 0, hit.t),
                z: hit.z,
                tx: tx,
                tz: tz,
                i: i,
                t: hit.t,
                along: acc + hit.t * len,
                len: len,
            };
        }
        acc += len;
    }
    return best;
}

/** Heading in the car frame: 0 faces -z, 90 faces +x. */
function tangentHeading(tx, tz) {
    return Math.atan2(tx, -tz) * 180 / Math.PI;
}

function rotateTranslatePts(pts, ox, oz, heading) {
    var rad = (heading || 0) * Math.PI / 180;
    var c = Math.cos(rad), s = Math.sin(rad);
    var out = [];
    var i;
    for (i = 0; i < pts.length; i++) {
        var p = pts[i];
        var x = p.x - ox, z = p.z - oz;
        out.push({
            x: c * x + s * z,
            y: p.y || 0,
            z: -s * x + c * z,
        });
    }
    return out;
}

/**
 * Absolute part transform that takes geom-frame points into the
 * current car frame: translate by (-dx, -dz), then yaw by dHeading
 * so the snapped tangent becomes -z.
 */
function followTransform(dx, dz, dHeading) {
    var rad = (dHeading || 0) * Math.PI / 180;
    var c = Math.cos(rad), s = Math.sin(rad);
    dx = dx || 0;
    dz = dz || 0;
    return {
        tx: -c * dx - s * dz,
        ty: 0,
        tz: s * dx - c * dz,
        rx: 0,
        ry: dHeading || 0,
        rz: 0,
    };
}

function applyFollowPoint(x, y, z, xf) {
    if (!xf) return { x: x, y: y, z: z };
    var rad = (xf.ry || 0) * Math.PI / 180;
    var c = Math.cos(rad), s = Math.sin(rad);
    return {
        x: c * x + s * z + (xf.tx || 0),
        y: y + (xf.ty || 0),
        z: -s * x + c * z + (xf.tz || 0),
    };
}

function snapToRoute(routePts, maxDist) {
    if (!routePts || routePts.length < 2) {
        return { snapped: false, dx: 0, dz: 0, dHeading: 0, route: routePts || [], dist: null };
    }
    var hit = projectOnPolyline(0, 0, routePts);
    if (!hit || hit.d > (maxDist == null ? SNAP_ROUTE_M : maxDist)) {
        return { snapped: false, dx: 0, dz: 0, dHeading: 0, route: routePts, dist: hit ? hit.d : null, hit: hit };
    }
    return {
        snapped: true,
        kind: 'route',
        dx: hit.x,
        dz: hit.z,
        dHeading: tangentHeading(hit.tx, hit.tz),
        y: hit.y,
        along: hit.along,
        dist: hit.d,
        hit: hit,
        route: routePts,
    };
}

function snapToNearestRoad(roads, maxDist) {
    var best = null;
    var i;
    var list = roads || [];
    for (i = 0; i < list.length; i++) {
        var pts = list[i] && list[i].pts;
        if (!pts || pts.length < 2) continue;
        var hit = projectOnPolyline(0, 0, pts);
        if (hit && (!best || hit.d < best.d)) best = hit;
    }
    if (!best || best.d > (maxDist == null ? SNAP_ROAD_M : maxDist)) {
        return { snapped: false, dx: 0, dz: 0, dHeading: 0, dist: best ? best.d : null };
    }
    return {
        snapped: true,
        kind: 'road',
        dx: best.x,
        dz: best.z,
        dHeading: tangentHeading(best.tx, best.tz),
        y: best.y,
        dist: best.d,
        hit: best,
    };
}

function copyRoad(road, pts) {
    return {
        id: road.id,
        class: road.class,
        width: road.width,
        name: road.name,
        pts: pts,
    };
}

function alignWorld(roads, routePts) {
    var list = roads || [];
    var route = routePts || [];
    var snap = route.length >= 2 ? snapToRoute(route, SNAP_ROUTE_M) : { snapped: false };
    if (!snap.snapped) snap = snapToNearestRoad(list, SNAP_ROAD_M);
    if (!snap.snapped) {
        return { roads: list, route: route, snap: snap };
    }
    var ox = snap.dx, oz = snap.dz, h = snap.dHeading;
    var outRoads = [];
    var i;
    for (i = 0; i < list.length; i++) {
        outRoads.push(copyRoad(list[i], rotateTranslatePts(list[i].pts || [], ox, oz, h)));
    }
    var alignedRoute = route.length ? rotateTranslatePts(route, ox, oz, h) : [];
    if (alignedRoute.length >= 2) alignedRoute = insertSnapPoint(alignedRoute);
    return {
        roads: outRoads,
        route: alignedRoute,
        snap: snap,
    };
}

function angleUnsigned(ax, az, bx, bz) {
    var a = Math.atan2(az, ax);
    var b = Math.atan2(bz, bx);
    var d = Math.abs(a - b);
    while (d > Math.PI) d -= 2 * Math.PI;
    d = Math.abs(d);
    if (d > Math.PI / 2) d = Math.PI - d;
    return d;
}

function polylineLength(pts) {
    var i, s = 0;
    for (i = 0; i < pts.length - 1; i++) s += hypot2(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
    return s;
}

function meanY(pts) {
    if (!pts || !pts.length) return 0;
    var i, s = 0;
    for (i = 0; i < pts.length; i++) s += pts[i].y || 0;
    return s / pts.length;
}

/**
 * Drop almost-identical (or opposite-direction) road copies so a
 * dual carriageway stays as two thin lines, not four overlapping
 * ones, and inbound/outbound clones collapse to a single centreline.
 */
function dedupRoads(roads) {
    var list = (roads || []).slice();
    list.sort(function (a, b) {
        var ra = classRank(a.class) - classRank(b.class);
        if (ra) return -ra;
        var ya = meanY(a.pts) - meanY(b.pts);
        if (Math.abs(ya) > 0.2) return -ya;
        return polylineLength(b.pts || []) - polylineLength(a.pts || []);
    });
    var kept = [];
    var i, j;
    for (i = 0; i < list.length; i++) {
        var cand = list[i];
        if (!cand.pts || cand.pts.length < 2) continue;
        var mid = cand.pts[Math.floor(cand.pts.length / 2)];
        var a0 = cand.pts[0], a1 = cand.pts[cand.pts.length - 1];
        var adx = a1.x - a0.x, adz = a1.z - a0.z;
        var dup = false;
        for (j = 0; j < kept.length; j++) {
            var o = kept[j];
            var om = o.pts[Math.floor(o.pts.length / 2)];
            if (hypot2(mid.x - om.x, mid.z - om.z) > 4.0) continue;
            if (Math.abs((meanY(cand.pts) || 0) - (meanY(o.pts) || 0)) > 2.4) continue;
            var b0 = o.pts[0], b1 = o.pts[o.pts.length - 1];
            var bdx = b1.x - b0.x, bdz = b1.z - b0.z;
            if (angleUnsigned(adx, adz, bdx, bdz) > 18 * Math.PI / 180) continue;
            /* Midpoints close, nearly parallel: treat as a duplicate. */
            var d0 = hypot2(a0.x - b0.x, a0.z - b0.z) + hypot2(a1.x - b1.x, a1.z - b1.z);
            var d1 = hypot2(a0.x - b1.x, a0.z - b1.z) + hypot2(a1.x - b0.x, a1.z - b0.z);
            if (Math.min(d0, d1) < 14) { dup = true; break; }
        }
        if (!dup) kept.push(cand);
    }
    return kept;
}

function distToPolyline(x, z, pts) {
    var hit = projectOnPolyline(x, z, pts);
    return hit ? hit : { d: 1e9, tx: 0, tz: -1 };
}

/**
 * Hide grey segments that run along the green route so the mint
 * line sits in a clean dark corridor instead of stacking on a
 * grey centreline. Crossing streets are kept.
 */
function maskUnderRoute(pts, routePts, radius) {
    if (!routePts || routePts.length < 2 || !pts || pts.length < 2) return [pts];
    var r = radius == null ? MASK_RADIUS : radius;
    var flags = [];
    var i;
    for (i = 0; i < pts.length; i++) {
        var hit = distToPolyline(pts[i].x, pts[i].z, routePts);
        var par = false;
        if (hit.d <= r * 1.15) {
            var tx, tz;
            if (i < pts.length - 1) { tx = pts[i + 1].x - pts[i].x; tz = pts[i + 1].z - pts[i].z; }
            else { tx = pts[i].x - pts[i - 1].x; tz = pts[i].z - pts[i - 1].z; }
            par = angleUnsigned(tx, tz, hit.tx, hit.tz) < 28 * Math.PI / 180;
        }
        flags.push(par && hit.d <= r);
    }
    var parts = [];
    var cur = [];
    for (i = 0; i < pts.length; i++) {
        if (flags[i]) {
            if (cur.length >= 2) parts.push(cur);
            cur = [];
        } else {
            cur.push(pts[i]);
        }
    }
    if (cur.length >= 2) parts.push(cur);
    return parts;
}

function splitHighLow(pts, threshold) {
    var low = [], high = [];
    if (!pts || pts.length < 2) return { low: low, high: high };
    var th = threshold == null ? HIGH_Y : threshold;
    var i, cur = [], isHigh = null;
    function flush() {
        if (cur.length >= 2) {
            if (isHigh) high.push(cur);
            else low.push(cur);
        }
        cur = [];
    }
    for (i = 0; i < pts.length; i++) {
        var h = (pts[i].y || 0) >= th;
        if (isHigh === null) isHigh = h;
        if (h !== isHigh) {
            cur.push(pts[i]);
            flush();
            cur = [pts[i]];
            isHigh = h;
        } else {
            cur.push(pts[i]);
        }
    }
    flush();
    return { low: low, high: high };
}

function isAheadOf(p, zCut) {
    return -p.z >= zCut;
}

function interpolateAtAhead(a, b, zCut) {
    var aA = -a.z, aB = -b.z;
    if (Math.abs(aB - aA) < 1e-9) return { x: a.x, y: a.y || 0, z: -zCut };
    var t = (zCut - aA) / (aB - aA);
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    return {
        x: lerp(a.x, b.x, t),
        y: lerp(a.y || 0, b.y || 0, t),
        z: -zCut,
    };
}

function splitByAhead(pts, zCut) {
    var ahead = [], behind = [];
    if (!pts || pts.length < 2) return { ahead: ahead, behind: behind };
    /* Densify any segment that crosses the cut so the green starts
       exactly on the chevron and the grey tail ends there too. */
    var dense = [pts[0]];
    var i;
    for (i = 0; i < pts.length - 1; i++) {
        var a = pts[i], b = pts[i + 1];
        if (isAheadOf(a, zCut) !== isAheadOf(b, zCut)) {
            dense.push(interpolateAtAhead(a, b, zCut));
        }
        dense.push(b);
    }
    var curA = [], curB = [];
    function flushA() { if (curA.length >= 2) ahead.push(curA); curA = []; }
    function flushB() { if (curB.length >= 2) behind.push(curB); curB = []; }
    for (i = 0; i < dense.length; i++) {
        if (isAheadOf(dense[i], zCut)) {
            if (curB.length) {
                curB.push(dense[i]);
                flushB();
            }
            curA.push(dense[i]);
        } else {
            if (curA.length) {
                curA.push(dense[i]);
                flushA();
            }
            curB.push(dense[i]);
        }
    }
    flushA();
    flushB();
    return { ahead: ahead, behind: behind };
}

function insertSnapPoint(pts) {
    if (!pts || pts.length < 2) return pts || [];
    var hit = projectOnPolyline(0, 0, pts);
    if (!hit || hit.d > 8) return pts;
    var pin = { x: hit.x, y: hit.y || 0, z: hit.z };
    var out = [];
    var i;
    for (i = 0; i < pts.length - 1; i++) {
        out.push(pts[i]);
        if (i === hit.i) out.push(pin);
    }
    out.push(pts[pts.length - 1]);
    return out;
}

function partLength(pts) {
    var n = 0;
    var i;
    if (!pts || pts.length < 2) return 0;
    for (i = 1; i < pts.length; i++) {
        var dx = pts[i].x - pts[i - 1].x;
        var dz = pts[i].z - pts[i - 1].z;
        var dy = (pts[i].y || 0) - (pts[i - 1].y || 0);
        n += Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    return n;
}

function keepRoadPart(pts) {
    var len = partLength(pts);
    if (len < MIN_ROAD_PART_M) return false;
    var i, sx = 0, sa = 0, n = pts.length;
    for (i = 0; i < n; i++) {
        sx += pts[i].x;
        sa += -pts[i].z;
    }
    var mx = sx / n;
    var ma = sa / n;
    /* Far-right / far-ahead ribbons collapse to isolated hairlines after
       perspective and the top/right fade, regardless of 3D length. */
    if (mx > 70 && ma > 200) return false;
    if (mx > 110 && ma > 150) return false;
    if (len < 90 && ma > 180 && mx > 50) return false;
    return true;
}

function cutAheadOfCar(pts, minAhead) {
    if (!pts || pts.length < 2) return pts || [];
    var out = [];
    var i;
    for (i = 0; i < pts.length; i++) {
        var a = -pts[i].z;
        if (a >= minAhead) {
            if (i > 0 && -pts[i - 1].z < minAhead) {
                var a0 = -pts[i - 1].z;
                var t = (minAhead - a0) / (a - a0);
                out.push({
                    x: lerp(pts[i - 1].x, pts[i].x, t),
                    y: lerp(pts[i - 1].y || 0, pts[i].y || 0, t),
                    z: -minAhead,
                });
            }
            out.push(pts[i]);
        }
    }
    return out;
}

function appendRoadParts(lowG, strokeG, highG, road, windowOpt) {
    var half = visualWidth(road) * 0.5;
    var color = roadColor(road);
    var lowOpt = {
        ahead: windowOpt.ahead,
        aheadFade: windowOpt.aheadFade,
        behind: windowOpt.behind,
        side: windowOpt.side,
        sideFade: windowOpt.sideFade,
        cam: windowOpt.cam,
        vh: windowOpt.vh,
        minPx: ROAD_MIN_PX,
    };
    var pts = schematic.beautifyCar(road.pts || [], schematic.defaultsForClass(road.class));
    var clipped = clipWindow(pts, windowOpt);
    var i, j;
    for (i = 0; i < clipped.length; i++) {
        var chunks = windowOpt.routePts
            ? maskUnderRoute(clipped[i], windowOpt.routePts, MASK_RADIUS)
            : [clipped[i]];
        for (j = 0; j < chunks.length; j++) {
            if (chunks[j].length < 2) continue;
            if (!keepRoadPart(chunks[j])) continue;
            var split = splitHighLow(chunks[j], HIGH_Y);
            var k;
            for (k = 0; k < split.low.length; k++) {
                appendRibbon(lowG, split.low[k], half, color, lowOpt || windowOpt);
            }
            for (k = 0; k < split.high.length; k++) {
                var strokeOpt = {
                    ahead: windowOpt.ahead,
                    aheadFade: windowOpt.aheadFade,
                    behind: windowOpt.behind,
                    side: windowOpt.side,
                    sideFade: windowOpt.sideFade,
                    yBias: -0.10,
                    cam: windowOpt.cam,
                    vh: windowOpt.vh,
                    minPx: ROAD_MIN_PX,
                    padPx: 2.4,
                };
                appendRibbon(strokeG, split.high[k], half, STROKE, strokeOpt);
                appendRibbon(highG, split.high[k], half, color, windowOpt);
            }
        }
    }
}

function trimRoute(pts, opt) {
    var ahead = (opt.ahead || 540) + 20;
    var back = Math.max(28, opt.behind || 48);
    var out = [];
    var i, p, a;
    for (i = 0; i < pts.length; i++) {
        p = pts[i];
        a = -p.z;
        if (a < -back - 8 || a > ahead) continue;
        out.push(p);
    }
    return out;
}


/* Damp mid/far lateral jogs toward the heading established at
   `startAhead`. Near topology (upcoming turns inside that window)
   is left alone; far hooks at the vanishing point get a cleaner
   metro-map fade into the distance. */
function softenFarJog(pts, startAhead) {
    if (!pts || pts.length < 4) return pts || [];
    var start = startAhead != null ? startAhead : 150;
    var i0 = -1, i;
    for (i = 0; i < pts.length; i++) {
        if (-pts[i].z >= start) { i0 = i; break; }
    }
    if (i0 < 1 || i0 >= pts.length - 1) return pts;
    var ax = pts[i0].x, az = pts[i0].z;
    var dx = pts[i0].x - pts[i0 - 1].x, dz = pts[i0].z - pts[i0 - 1].z;
    var len = Math.sqrt(dx * dx + dz * dz) || 1;
    dx /= len; dz /= len;
    var out = [];
    for (i = 0; i < pts.length; i++) out.push(pts[i]);
    for (i = i0 + 1; i < pts.length; i++) {
        var ahead = -pts[i].z;
        var t = (ahead - start) / 180;
        if (t < 0) t = 0;
        if (t > 1) t = 1;
        t = t * t * (3 - 2 * t);
        var along = (pts[i].x - ax) * dx + (pts[i].z - az) * dz;
        var rx = ax + dx * along, rz = az + dz * along;
        out[i] = {
            x: pts[i].x * (1 - t) + rx * t,
            y: pts[i].y,
            z: pts[i].z * (1 - t) + rz * t,
        };
    }
    return out;
}

function appendRouteLayers(underG, glowG, coreG, routePts, opt) {
    if (!routePts || routePts.length < 2) return;
    var minimal = opt.style === 'minimal';
    var beautify = minimal
        ? { simplify: 3, radius: 40, spacing: 4, minAngle: 5 }
        : { simplify: 3, radius: 26, spacing: 4, minAngle: 6 };
    var pts = schematic.beautifyCar(routePts, beautify);
    if (minimal) pts = softenFarJog(pts, 150);
    pts = trimRoute(pts, opt);
    pts = cutAheadOfCar(pts, ROUTE_START_AHEAD);
    if (pts.length < 2) return;
    var parts = splitByAhead(pts, -0.9);
    var i;
    var underOpt = {
        ahead: opt.ahead,
        aheadFade: (opt.aheadFade || 220) + 10,
        behind: 10,
        side: opt.side,
        sideFade: opt.sideFade,
        yBias: 0.04,
        cam: opt.cam,
        vh: opt.vh,
        nearScale: minimal ? 2.15 : 1.5,
        nearDist: minimal ? 100 : 70,
        padPx: minimal ? 3.4 : 2.6,
        minPx: minimal ? ROUTE_GLOW_MIN_PX_MINIMAL : ROUTE_GLOW_MIN_PX,
    };
    var glowOpt = {
        ahead: opt.ahead,
        aheadFade: minimal ? (opt.aheadFade || 220) : (opt.aheadFade || 220) + 40,
        behind: 2,
        side: opt.side,
        sideFade: opt.sideFade,
        yBias: 0.12,
        cam: opt.cam,
        vh: opt.vh,
        nearScale: minimal ? 1.9 : 1.35,
        nearDist: minimal ? 100 : 70,
        minPx: minimal ? ROUTE_GLOW_MIN_PX_MINIMAL : ROUTE_GLOW_MIN_PX,
        fadeFloor: minimal ? 0.28 : undefined,
    };
    var coreOpt = {
        ahead: opt.ahead,
        aheadFade: minimal ? Math.max(160, (opt.aheadFade || 220) - 60) : opt.aheadFade,
        behind: 1,
        side: opt.side,
        sideFade: opt.sideFade,
        yBias: 0.22,
        cam: opt.cam,
        vh: opt.vh,
        nearScale: minimal ? 2.15 : 1.5,
        nearDist: minimal ? 100 : 70,
        minPx: minimal ? ROUTE_MIN_PX_MINIMAL : ROUTE_MIN_PX,
        fadeFloor: minimal ? 0.42 : undefined,
    };
    var tailOpt = {
        ahead: 10,
        aheadFade: 5,
        behind: 28,
        side: opt.side,
        sideFade: opt.sideFade,
        yBias: 0.04,
        cam: opt.cam,
        vh: opt.vh,
        minPx: 1.1,
    };
    var glowCol = GLOW;
    var coreHalf = 1.15;
    var glowHalf = 1.85;
    var underHalf = 1.10;
    if (minimal) {
        glowCol = { r: GLOW.r, g: GLOW.g, b: GLOW.b, a: 0.44 };
        coreHalf = 1.65;
        glowHalf = 2.75;
        underHalf = 1.45;
    }
    for (i = 0; i < parts.ahead.length; i++) {
        appendRibbon(underG, parts.ahead[i], underHalf, UNDERLAY, underOpt);
        appendRibbon(glowG, parts.ahead[i], glowHalf, glowCol, glowOpt);
        appendRibbon(coreG, parts.ahead[i], coreHalf, CORE, coreOpt);
    }
    for (i = 0; i < parts.behind.length; i++) {
        appendRibbon(underG, parts.behind[i], 0.78, GREY_TAIL, tailOpt);
    }
}

function carGeom() {
    var g = emptyGeom();
    function poly(pts, y, r, gc, b, a) {
        if (pts.length < 3) return;
        var i0 = g.positions.length / 3;
        var i;
        for (i = 0; i < pts.length; i++) {
            g.positions.push(pts[i][0], y, pts[i][1]);
            g.texcoords.push(0, 1);
            g.colors.push(r, gc, b, a);
        }
        for (i = 1; i < pts.length - 1; i++) {
            g.indices.push(i0, i0 + i, i0 + i + 1);
        }
    }
    /* Concave-base nav chevron, enlarged ~30%. No dark outline: on an
       additive optical HUD black is transparent, so separation from the
       green line comes from a 4–6 px optical gap (see ROUTE_START_AHEAD). */
    var S = 1.30;
    var body = [
        [0, -2.48 * S],
        [-1.18 * S, 0.52 * S],
        [-0.36 * S, 1.48 * S],
        [0.36 * S, 1.48 * S],
        [1.18 * S, 0.52 * S],
    ];
    poly(body, 0.52, 1, 1, 1, 1);
    poly([[0, -1.85 * S], [-0.36 * S, 0.22 * S], [0.36 * S, 0.22 * S]], 0.70, 0.94, 0.96, 0.98, 1);
    return g;
}

function capVertices(geom, maxV) {
    var v = geom.positions.length / 3;
    if (v <= maxV) return geom;
    var keep = maxV;
    geom.positions = geom.positions.slice(0, keep * 3);
    geom.texcoords = geom.texcoords.slice(0, keep * 2);
    geom.colors = geom.colors.slice(0, keep * 4);
    var idx = [];
    var i;
    for (i = 0; i < geom.indices.length; i += 3) {
        var a = geom.indices[i], b = geom.indices[i + 1], c = geom.indices[i + 2];
        if (a < keep && b < keep && c < keep) idx.push(a, b, c);
    }
    geom.indices = idx;
    return geom;
}

function buildScene(roads, routePts, opt) {
    opt = opt || {};
    var style = opt.style || 'net';
    var windowOpt = {
        ahead: opt.ahead != null ? opt.ahead : 480,
        aheadFade: opt.aheadFade != null ? opt.aheadFade : 220,
        behind: opt.behind != null ? opt.behind : 52,
        side: opt.side != null ? opt.side : 280,
        sideFade: opt.sideFade != null ? opt.sideFade : 120,
        cam: opt.cam || cameraForStyle(style),
        vh: opt.vh || MESH_H,
        minPx: ROAD_MIN_PX,
        style: style,
    };
    var aligned = opt.skipAlign ? { roads: roads || [], route: routePts || [], snap: { snapped: false } }
        : alignWorld(roads || [], routePts || []);
    var list = dedupRoads(aligned.roads);
    var route = aligned.route || [];
    windowOpt.routePts = route;
    var roadsLow = emptyGeom();
    var roadsHighStroke = emptyGeom();
    var roadsHigh = emptyGeom();
    var underlay = emptyGeom();
    var glowG = emptyGeom();
    var coreG = emptyGeom();
    var i;
    var minimal = opt.style === 'minimal';
    if (!minimal) {
        for (i = 0; i < list.length; i++) {
            appendRoadParts(roadsLow, roadsHighStroke, roadsHigh, list[i], windowOpt);
        }
    }
    appendRouteLayers(underlay, glowG, coreG, route, windowOpt);
    capVertices(roadsLow, 16000);
    capVertices(roadsHighStroke, 8000);
    capVertices(roadsHigh, 8000);
    capVertices(underlay, 6000);
    capVertices(glowG, 6000);
    capVertices(coreG, 6000);
    return {
        roadsLow: ensureGeom(roadsLow),
        roadsHighStroke: ensureGeom(roadsHighStroke),
        roadsHigh: ensureGeom(roadsHigh),
        underlay: ensureGeom(underlay),
        glow: ensureGeom(glowG),
        core: ensureGeom(coreG),
        car: carGeom(),
        roads: ensureGeom(roadsLow),
        window: windowOpt,
        snap: aligned.snap,
        routePts: route,
        follow: followTransform(0, 0, 0),
    };
}

function vertexCount(scene) {
    function n(g) { return g && g.positions ? g.positions.length / 3 : 0; }
    return n(scene.roadsLow) + n(scene.roadsHighStroke) + n(scene.roadsHigh) +
        n(scene.underlay) + n(scene.glow) + n(scene.core) + n(scene.car);
}

function isValidGeom(g) {
    if (!g || !g.positions || !g.indices) return false;
    var v = g.positions.length / 3;
    if (v < 1 || v > 65535 || g.positions.length % 3) return false;
    if (g.texcoords && g.texcoords.length !== v * 2) return false;
    if (g.colors && g.colors.length !== v * 4) return false;
    if (g.indices.length < 3 || g.indices.length % 3) return false;
    if (g.indices.length > 196605) return false;
    var i;
    for (i = 0; i < g.indices.length; i++) if (!(g.indices[i] < v)) return false;
    return true;
}

/* ---------- Camera / matrices (PROTOCOL: looks down -z, RH degrees) ---------- */

function deg() { return Math.PI / 180; }

function mul4(a, b) {
    var r = new Array(16);
    var i, j, k;
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            var s = 0;
            for (k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k];
            r[i * 4 + j] = s;
        }
    }
    return r;
}

function rotX(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [1, 0, 0, 0,  0, c, s, 0,  0, -s, c, 0,  0, 0, 0, 1];
}
function rotY(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [c, 0, -s, 0,  0, 1, 0, 0,  s, 0, c, 0,  0, 0, 0, 1];
}
function rotZ(a) {
    var c = Math.cos(a), s = Math.sin(a);
    return [c, s, 0, 0,  -s, c, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1];
}

/**
 * View matrix: camera at (cx,cy,cz), RH Euler applied as Rx * Ry * Rz
 * to the camera's axes (PROTOCOL right-handed, looks down its -z).
 * Column-major, matching GLSL / u_mvp.
 */
function viewMatrix(cam) {
    var rx = (cam.crx || 0) * deg();
    var ry = (cam.cry || 0) * deg();
    var rz = (cam.crz || 0) * deg();
    var R = mul4(rotZ(-rz), mul4(rotY(-ry), rotX(-rx)));
    var T = [1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  -(cam.cx || 0), -(cam.cy || 0), -(cam.cz || 0), 1];
    return mul4(R, T);
}

function projMatrix(cam, aspect) {
    var fov = (cam.fov || 32) * deg();
    var near = cam.near > 0 ? cam.near : 2;
    var far = cam.far > near ? cam.far : 680;
    var top = near * Math.tan(fov * 0.5);
    var right = top * (aspect > 0 ? aspect : 1);
    var n = near, f = far;
    return [
        n / right, 0, 0, 0,
        0, n / top, 0, 0,
        0, 0, -(f + n) / (f - n), -1,
        0, 0, -2 * f * n / (f - n), 0,
    ];
}

function xform(m, x, y, z, w) {
    return {
        x: m[0] * x + m[4] * y + m[8] * z + m[12] * w,
        y: m[1] * x + m[5] * y + m[9] * z + m[13] * w,
        z: m[2] * x + m[6] * y + m[10] * z + m[14] * w,
        w: m[3] * x + m[7] * y + m[11] * z + m[15] * w,
    };
}

function cameraWithDelta(base, dx, dy, dz, dHeading) {
    var c = {};
    var k;
    for (k in DEFAULT_CAMERA) if (Object.prototype.hasOwnProperty.call(DEFAULT_CAMERA, k)) c[k] = DEFAULT_CAMERA[k];
    if (base) for (k in base) if (Object.prototype.hasOwnProperty.call(base, k) && base[k] != null) c[k] = base[k];
    var h = (dHeading || 0) * deg();
    var ch = Math.cos(h), sh = Math.sin(h);
    var rx = dx || 0, rz = dz || 0;
    var cx = c.cx, cy = c.cy, cz = c.cz;
    c.cx = cx * ch + cz * sh + rx;
    c.cz = -cx * sh + cz * ch + rz;
    c.cy = cy + (dy || 0);
    c.cry = (c.cry || 0) + (dHeading || 0);
    return c;
}

/* ---------- Software rasterizer (same fade / edge AA as the shaders) ---------- */

function clipToLayerUv(clipX, clipY, clipW) {
    var w = clipW > 1e-4 ? clipW : 1e-4;
    return { x: clipX / w * 0.5 + 0.5, y: clipY / w * 0.5 + 0.5 };
}

/**
 * cluster-render places a mesh layer in a viewport whose origin is the
 * window's lower-left (PROTOCOL / RAMSES setViewport). Layer UV from
 * clip-space v_clip (xy / max(w, 1e-4)) is local to that viewport.
 */
function layerUvFromViewport(fragX, fragY, vp) {
    return {
        x: (fragX - vp.x) / vp.w,
        y: (fragY - vp.y) / vp.h,
    };
}

function screenFade(uvx, uvy) {
    var cx = (uvx - 0.42) * 1.08;
    var cy = uvy - 0.38;
    var vig = 1 - smoothstep(0.55, 0.98, Math.sqrt(cx * cx + cy * cy));
    var rightFade = 1 - smoothstep(0.80, 0.96, uvx);
    var topFade = 1 - smoothstep(0.93, 1.0, uvy);
    var botFade = smoothstep(0.0, 0.04, uvy);
    return vig * rightFade * topFade * botFade;
}

function screenVignette(sx, sy, w, h) {
    return screenFade(sx / w, 1 - sy / h);
}

function shadeRoad(edge, fade, cr, cg, cb, ca, glow) {
    var e = Math.abs(edge);
    var aa, a;
    if (glow) {
        aa = 1 - smoothstep(0.22, 1, e);
        aa = aa * aa;
        a = ca * fade * aa;
    } else {
        aa = 1 - smoothstep(0.48, 1, e);
        aa = aa * aa * (3 - 2 * aa);
        a = ca * fade * aa;
    }
    return { r: cr, g: cg, b: cb, a: a };
}

function drawTriangle(buf, depth, w, h, v0, v1, v2, mode) {
    var minX = Math.max(0, Math.floor(Math.min(v0.sx, v1.sx, v2.sx)));
    var maxX = Math.min(w - 1, Math.ceil(Math.max(v0.sx, v1.sx, v2.sx)));
    var minY = Math.max(0, Math.floor(Math.min(v0.sy, v1.sy, v2.sy)));
    var maxY = Math.min(h - 1, Math.ceil(Math.max(v0.sy, v1.sy, v2.sy)));
    if (minX > maxX || minY > maxY) return;
    var area = (v1.sx - v0.sx) * (v2.sy - v0.sy) - (v2.sx - v0.sx) * (v1.sy - v0.sy);
    if (Math.abs(area) < 1e-6) return;
    var inv = 1 / area;
    var x, y;
    for (y = minY; y <= maxY; y++) {
        var py = y + 0.5;
        for (x = minX; x <= maxX; x++) {
            var px = x + 0.5;
            var w0 = ((v1.sx - px) * (v2.sy - py) - (v2.sx - px) * (v1.sy - py)) * inv;
            var w1 = ((v2.sx - px) * (v0.sy - py) - (v0.sx - px) * (v2.sy - py)) * inv;
            var w2 = 1 - w0 - w1;
            if (w0 < -0.01 || w1 < -0.01 || w2 < -0.01) continue;
            if (w0 < 0) w0 = 0;
            if (w1 < 0) w1 = 0;
            if (w2 < 0) w2 = 0;
            var sum = w0 + w1 + w2;
            if (sum <= 0) continue;
            w0 /= sum; w1 /= sum; w2 /= sum;
            var z = w0 * v0.z + w1 * v1.z + w2 * v2.z;
            var di = y * w + x;
            if (mode !== 'add' && z > depth[di]) continue;
            var edge = w0 * v0.edge + w1 * v1.edge + w2 * v2.edge;
            var fade = w0 * v0.fade + w1 * v1.fade + w2 * v2.fade;
            var cr = w0 * v0.r + w1 * v1.r + w2 * v2.r;
            var cg = w0 * v0.g + w1 * v1.g + w2 * v2.g;
            var cb = w0 * v0.b + w1 * v1.b + w2 * v2.b;
            var ca = w0 * v0.a + w1 * v1.a + w2 * v2.a;
            var s;
            if (mode === 'car') s = { r: cr, g: cg, b: cb, a: ca };
            else s = shadeRoad(edge, fade, cr, cg, cb, ca, mode === 'add');
            if (mode !== 'car') s.a *= screenVignette(px, py, w, h);
            if (s.a < 0.012) continue;
            if (mode !== 'add') depth[di] = z;
            var off = di * 4;
            var sa = s.a > 1 ? 1 : s.a;
            if (mode === 'add') {
                buf[off] = Math.min(255, buf[off] + s.r * sa * 255);
                buf[off + 1] = Math.min(255, buf[off + 1] + s.g * sa * 255);
                buf[off + 2] = Math.min(255, buf[off + 2] + s.b * sa * 255);
                buf[off + 3] = Math.min(255, Math.max(buf[off + 3], sa * 255));
            } else {
                var da = buf[off + 3] / 255;
                var outA = sa + da * (1 - sa);
                if (outA <= 0) continue;
                var invA = 1 / outA;
                buf[off] = Math.round((s.r * 255 * sa + buf[off] * da * (1 - sa)) * invA);
                buf[off + 1] = Math.round((s.g * 255 * sa + buf[off + 1] * da * (1 - sa)) * invA);
                buf[off + 2] = Math.round((s.b * 255 * sa + buf[off + 2] * da * (1 - sa)) * invA);
                buf[off + 3] = Math.round(outA * 255);
            }
        }
    }
}

function projectVertex(mvp, px, py, pz, tw, th, edge, fade, r, g, b, a) {
    var c = xform(mvp, px, py, pz, 1);
    if (c.w <= 0.001) return null;
    var ndcX = c.x / c.w;
    var ndcY = c.y / c.w;
    var ndcZ = c.z / c.w;
    if (ndcZ < -1.2 || ndcZ > 1.2) return null;
    return {
        sx: (ndcX * 0.5 + 0.5) * tw,
        sy: (1 - (ndcY * 0.5 + 0.5)) * th,
        z: ndcZ,
        edge: edge,
        fade: fade,
        r: r, g: g, b: b, a: a,
    };
}

function drawGeom(buf, depth, w, h, mvp, geom, mode, xf) {
    if (!geom || !geom.indices || !geom.indices.length) return;
    var pos = geom.positions, uv = geom.texcoords, col = geom.colors, idx = geom.indices;
    var i, cache = {};
    function V(vi) {
        if (cache[vi]) return cache[vi];
        var p = vi * 3, t = vi * 2, c = vi * 4;
        var x = pos[p], y = pos[p + 1], z = pos[p + 2];
        if (xf) {
            var q = applyFollowPoint(x, y, z, xf);
            x = q.x; y = q.y; z = q.z;
        }
        var vert = projectVertex(
            mvp, x, y, z, w, h,
            uv ? uv[t] : 0, uv ? uv[t + 1] : 1,
            col[c], col[c + 1], col[c + 2], col[c + 3]
        );
        cache[vi] = vert || { skip: 1 };
        return cache[vi];
    }
    for (i = 0; i < idx.length; i += 3) {
        var a = V(idx[i]), b = V(idx[i + 1]), c3 = V(idx[i + 2]);
        if (!a || !b || !c3 || a.skip || b.skip || c3.skip) continue;
        drawTriangle(buf, depth, w, h, a, b, c3, mode);
    }
}

function downsample2(src, rw, rh, dst, w, h) {
    if (!dst) dst = Buffer.alloc(w * h * 4);
    var x, y;
    for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
            var r = 0, g = 0, b = 0, a = 0;
            var iy, ix;
            for (iy = 0; iy < 2; iy++) {
                for (ix = 0; ix < 2; ix++) {
                    var si = ((y * 2 + iy) * rw + (x * 2 + ix)) * 4;
                    var sa = src[si + 3] / 255;
                    r += src[si] * sa;
                    g += src[si + 1] * sa;
                    b += src[si + 2] * sa;
                    a += sa;
                }
            }
            var di = (y * w + x) * 4;
            if (a <= 0.0001) {
                dst[di] = dst[di + 1] = dst[di + 2] = dst[di + 3] = 0;
            } else {
                dst[di] = Math.round(r / a);
                dst[di + 1] = Math.round(g / a);
                dst[di + 2] = Math.round(b / a);
                dst[di + 3] = Math.round((a / 4) * 255);
            }
        }
    }
    return dst;
}

function rasterize(scene, cam, w, h, buf, followXf, opt) {
    w = w || MESH_W;
    h = h || MESH_H;
    opt = opt || {};
    var ssaa = opt.ssaa || 1;
    if (ssaa >= 2) {
        var hi = rasterize(scene, cam, w * 2, h * 2, null, followXf, { ssaa: 1 });
        return downsample2(hi, w * 2, h * 2, buf, w, h);
    }
    if (!buf) buf = Buffer.alloc(w * h * 4);
    var depth = new Float32Array(w * h);
    var i;
    for (i = 0; i < depth.length; i++) depth[i] = 2;
    var aspect = w / h;
    var view = viewMatrix(cam || DEFAULT_CAMERA);
    var proj = projMatrix(cam || DEFAULT_CAMERA, aspect);
    var mvp = mul4(proj, view);
    var layers = [
        { g: scene.roadsLow || scene.roads, mode: 'alpha', follow: true },
        { g: scene.roadsHighStroke, mode: 'alpha', follow: true },
        { g: scene.roadsHigh, mode: 'alpha', follow: true },
        { g: scene.underlay, mode: 'alpha', follow: true },
        { g: scene.glow, mode: 'add', follow: true },
        { g: scene.core, mode: 'alpha', follow: true },
        { g: scene.car, mode: 'car', follow: false },
    ];
    for (i = 0; i < layers.length; i++) {
        if (!layers[i].g) continue;
        drawGeom(buf, depth, w, h, mvp, layers[i].g, layers[i].mode, layers[i].follow ? followXf : null);
    }
    return buf;
}

function partLook(which) {
    if (which === PARTS.glow) return { vs: ROAD_VS, fs: GLOW_FS, depth: 0, cull: 'none', blend: 'add' };
    if (which === PARTS.car) return { vs: CAR_VS, fs: CAR_FS, depth: 1, cull: 'none', blend: 'alpha' };
    return { vs: ROAD_VS, fs: ROAD_FS, depth: 1, cull: 'none', blend: 'alpha' };
}

function cameraForStyle(style) {
    return (style === 'minimal') ? MINIMAL_CAMERA : DEFAULT_CAMERA;
}

function mergeCamera(base, style) {
    var src = cameraForStyle(style);
    var c = {};
    var k;
    for (k in src) if (Object.prototype.hasOwnProperty.call(src, k)) c[k] = src[k];
    if (base) for (k in base) if (Object.prototype.hasOwnProperty.call(base, k) && base[k] != null) c[k] = base[k];
    return c;
}

module.exports = {
    ROAD_VS: ROAD_VS,
    ROAD_FS: ROAD_FS,
    GLOW_FS: GLOW_FS,
    CAR_VS: CAR_VS,
    CAR_FS: CAR_FS,
    PARTS: PARTS,
    FOLLOW_PARTS: FOLLOW_PARTS,
    ALL_PARTS: ALL_PARTS,
    UNIFORM_PARTS: UNIFORM_PARTS,
    DEFAULT_CAMERA: DEFAULT_CAMERA,
    MINIMAL_CAMERA: MINIMAL_CAMERA,
    cameraForStyle: cameraForStyle,
    MESH_W: MESH_W,
    MESH_H: MESH_H,
    GREY: GREY,
    GREY_LINK: GREY_LINK,
    GLOW: GLOW,
    CORE: CORE,
    ROAD_MIN_PX: ROAD_MIN_PX,
    ROUTE_MIN_PX: ROUTE_MIN_PX,
    ROUTE_MIN_PX_MINIMAL: ROUTE_MIN_PX_MINIMAL,
    ROUTE_GLOW_MIN_PX: ROUTE_GLOW_MIN_PX,
    ROUTE_GLOW_MIN_PX_MINIMAL: ROUTE_GLOW_MIN_PX_MINIMAL,
    ROUTE_START_AHEAD: ROUTE_START_AHEAD,
    buildScene: buildScene,
    carGeom: carGeom,
    vertexCount: vertexCount,
    isValidGeom: isValidGeom,
    viewMatrix: viewMatrix,
    projMatrix: projMatrix,
    cameraWithDelta: cameraWithDelta,
    mergeCamera: mergeCamera,
    rasterize: rasterize,
    partLook: partLook,
    fadeAt: fadeAt,
    screenFade: screenFade,
    screenVignette: screenVignette,
    clipToLayerUv: clipToLayerUv,
    layerUvFromViewport: layerUvFromViewport,
    appendRibbon: appendRibbon,
    resample: resample,
    chaikin: chaikin,
    catmullRom: catmullRom,
    smoothPolyline: smoothPolyline,
    projectOnPolyline: projectOnPolyline,
    tangentHeading: tangentHeading,
    followTransform: followTransform,
    applyFollowPoint: applyFollowPoint,
    snapToRoute: snapToRoute,
    alignWorld: alignWorld,
    dedupRoads: dedupRoads,
    maskUnderRoute: maskUnderRoute,
    rotateTranslatePts: rotateTranslatePts,
    ensureGeom: ensureGeom,
};
