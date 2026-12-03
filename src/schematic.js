'use strict';
/**
 * Metro-map / OEM-HUD geometric beautification.
 *
 * Keeps the real topology (endpoint order, forks, flyover elevation,
 * roundabout exits) but eases messy GPS/OSM polylines into long straight
 * runs joined by constant-curvature circular fillets, like a clean
 * schematic transit map. All work is done in planar metres.
 *
 * Node 8.16: no optional chaining, nullish coalescing or object spread.
 */

function hypot(dx, dy) {
    return Math.sqrt(dx * dx + dy * dy);
}

function copyXy(p) {
    return { x: p.x, y: p.y, z: p.z || 0 };
}

function distPtSeg(p, a, b) {
    var vx = b.x - a.x, vy = b.y - a.y;
    var len2 = vx * vx + vy * vy;
    if (len2 < 1e-12) return hypot(p.x - a.x, p.y - a.y);
    var t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    return hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function rdp(pts, eps) {
    if (!pts || pts.length <= 2) return (pts || []).map(copyXy);
    var stack = [[0, pts.length - 1]];
    var keep = [];
    var i;
    for (i = 0; i < pts.length; i++) keep[i] = 0;
    keep[0] = 1;
    keep[pts.length - 1] = 1;
    while (stack.length) {
        var seg = stack.pop();
        var a = seg[0], b = seg[1];
        var maxD = -1, maxI = -1;
        for (i = a + 1; i < b; i++) {
            var d = distPtSeg(pts[i], pts[a], pts[b]);
            if (d > maxD) { maxD = d; maxI = i; }
        }
        if (maxD > eps && maxI > a) {
            keep[maxI] = 1;
            stack.push([a, maxI], [maxI, b]);
        }
    }
    var out = [];
    for (i = 0; i < pts.length; i++) if (keep[i]) out.push(copyXy(pts[i]));
    return out;
}

function isClosed(pts, tol) {
    if (!pts || pts.length < 3) return false;
    var a = pts[0], b = pts[pts.length - 1];
    return hypot(a.x - b.x, a.y - b.y) <= (tol != null ? tol : 2.5);
}

function resampleXy(pts, spacing) {
    if (!pts || pts.length < 2) return (pts || []).map(copyXy);
    var space = spacing > 0 ? spacing : 5;
    var out = [copyXy(pts[0])];
    var i, remain = 0;
    for (i = 0; i < pts.length - 1; i++) {
        var ax = pts[i].x, ay = pts[i].y, az = pts[i].z || 0;
        var bx = pts[i + 1].x, by = pts[i + 1].y, bz = pts[i + 1].z || 0;
        var len = hypot(bx - ax, by - ay);
        if (len < 1e-6) continue;
        var ux = (bx - ax) / len, uy = (by - ay) / len;
        var t = remain;
        while (t <= len) {
            if (t > 1e-6) {
                var u = t / len;
                out.push({ x: ax + ux * t, y: ay + uy * t, z: az + (bz - az) * u });
            }
            t += space;
        }
        remain = t - len;
    }
    var last = pts[pts.length - 1];
    var tail = out[out.length - 1];
    if (hypot(tail.x - last.x, tail.y - last.y) > space * 0.25) out.push(copyXy(last));
    else {
        out[out.length - 1] = copyXy(last);
    }
    return out;
}

function polylineLength(pts, getX, getY) {
    var gx = getX || function (p) { return p.x; };
    var gy = getY || function (p) { return p.y; };
    var i, s = 0;
    for (i = 1; i < pts.length; i++) s += hypot(gx(pts[i]) - gx(pts[i - 1]), gy(pts[i]) - gy(pts[i - 1]));
    return s;
}

function headingDeg(dx, dy) {
    /* 0 = +y (north / "up"), 90 = +x (east / right), clockwise from north
       when y is north. For car-frame after mapping y←z, 0 is +z (behind),
       which is not what we want. Callers that need car-frame headings
       should use vector_mesh.tangentHeading instead. */
    return Math.atan2(dx, dy) * 180 / Math.PI;
}

function pointAtLength(pts, dist, getX, getY) {
    var gx = getX || function (p) { return p.x; };
    var gy = getY || function (p) { return p.y; };
    if (!pts || pts.length < 2) return null;
    if (dist <= 0) {
        return { x: gx(pts[0]), y: gy(pts[0]), z: pts[0].z || 0, along: 0, i: 0, t: 0,
            dx: gx(pts[1]) - gx(pts[0]), dy: gy(pts[1]) - gy(pts[0]) };
    }
    var i, acc = 0;
    for (i = 0; i < pts.length - 1; i++) {
        var dx = gx(pts[i + 1]) - gx(pts[i]);
        var dy = gy(pts[i + 1]) - gy(pts[i]);
        var len = hypot(dx, dy);
        if (acc + len >= dist || i === pts.length - 2) {
            var u = len < 1e-6 ? 0 : (dist - acc) / len;
            if (u < 0) u = 0;
            if (u > 1) u = 1;
            return {
                x: gx(pts[i]) + dx * u,
                y: gy(pts[i]) + dy * u,
                z: (pts[i].z || 0) + ((pts[i + 1].z || 0) - (pts[i].z || 0)) * u,
                along: acc + len * u,
                i: i,
                t: u,
                dx: dx,
                dy: dy,
            };
        }
        acc += len;
    }
    var n = pts.length;
    return {
        x: gx(pts[n - 1]), y: gy(pts[n - 1]), z: pts[n - 1].z || 0,
        along: acc, i: n - 2, t: 1,
        dx: gx(pts[n - 1]) - gx(pts[n - 2]),
        dy: gy(pts[n - 1]) - gy(pts[n - 2]),
    };
}

function headingAtLength(pts, dist, getX, getY) {
    /* Chord over a short window so heading is a smooth tangent, not
       the staircase of whatever segment `dist` happens to land on. */
    var window = 5;
    var a = pointAtLength(pts, dist > window ? dist - window : 0, getX, getY);
    var b = pointAtLength(pts, dist + window, getX, getY);
    if (!a || !b) return 0;
    var dx = b.x - a.x, dy = b.y - a.y;
    if (dx * dx + dy * dy < 1e-8 && a.dx != null) { dx = a.dx; dy = a.dy; }
    return headingDeg(dx, dy);
}

/**
 * Replace sharp interior corners with circular fillets of roughly
 * constant curvature. Endpoints are never moved (topology anchors).
 */
function fillet(pts, opt) {
    opt = opt || {};
    if (!pts || pts.length < 3) return (pts || []).map(copyXy);
    var minAngle = ((opt.minAngle != null) ? opt.minAngle : 8) * Math.PI / 180;
    var R0 = opt.radius != null ? opt.radius : 24;
    var spacing = opt.arcSpacing != null ? opt.arcSpacing : 3.5;
    var closed = isClosed(pts, opt.closeTol);
    var n = pts.length;
    var last = closed ? n - 1 : n; /* skip duplicate close point */
    if (closed && hypot(pts[0].x - pts[n - 1].x, pts[0].y - pts[n - 1].y) < 1e-6) last = n - 1;
    var out = [];
    var start = closed ? 0 : 0;
    if (!closed) out.push(copyXy(pts[0]));
    var i0 = closed ? 0 : 1;
    var i1 = closed ? last : last - 1;
    var i;
    for (i = i0; i < i1; i++) {
        var prv = pts[(i - 1 + n) % (closed ? last : n)];
        if (!closed && i === 0) prv = pts[0];
        var cur = pts[i];
        var nxt = pts[(i + 1) % (closed ? last : n)];
        if (!closed && i === last - 1) { out.push(copyXy(cur)); continue; }
        var ax = cur.x - prv.x, ay = cur.y - prv.y;
        var bx = nxt.x - cur.x, by = nxt.y - cur.y;
        var la = hypot(ax, ay), lb = hypot(bx, by);
        if (la < 1e-4 || lb < 1e-4) continue;
        var ux = ax / la, uy = ay / la;
        var vx = bx / lb, vy = by / lb;
        var cross = ux * vy - uy * vx;
        var dot = ux * vx + uy * vy;
        if (dot > 1) dot = 1;
        if (dot < -1) dot = -1;
        var ang = Math.atan2(cross, dot);
        var absA = Math.abs(ang);
        if (absA < minAngle || absA > Math.PI * 0.95) {
            if (!closed || i !== 0) out.push(copyXy(cur));
            continue;
        }
        var R = R0;
        var t = R * Math.tan(absA / 2);
        var maxT = Math.min(la, lb) * 0.45;
        if (t > maxT) {
            t = maxT;
            R = t / Math.tan(absA / 2);
        }
        if (R < 2 || t < 1.2) {
            if (!closed || i !== 0) out.push(copyXy(cur));
            continue;
        }
        var startP = { x: cur.x - ux * t, y: cur.y - uy * t, z: cur.z || 0 };
        var endP = { x: cur.x + vx * t, y: cur.y + vy * t, z: cur.z || 0 };
        var sign = cross >= 0 ? 1 : -1;
        var px = -uy * sign, py = ux * sign;
        var cx = startP.x + px * R;
        var cy = startP.y + py * R;
        var a0 = Math.atan2(startP.y - cy, startP.x - cx);
        var a1 = Math.atan2(endP.y - cy, endP.x - cx);
        var sweep = a1 - a0;
        while (sweep > Math.PI) sweep -= Math.PI * 2;
        while (sweep < -Math.PI) sweep += Math.PI * 2;
        /* The fillet must turn the same way as the corner. */
        if (sign > 0 && sweep < 0) sweep += Math.PI * 2;
        if (sign < 0 && sweep > 0) sweep -= Math.PI * 2;
        var steps = Math.max(3, Math.round(Math.abs(sweep) * R / spacing));
        var s;
        if (!closed || i !== 0) {
            /* startP may already be close to the last emitted point */
            var prevOut = out[out.length - 1];
            if (!prevOut || hypot(prevOut.x - startP.x, prevOut.y - startP.y) > 0.4) out.push(startP);
        }
        for (s = 1; s < steps; s++) {
            var a = a0 + sweep * (s / steps);
            out.push({
                x: cx + Math.cos(a) * R,
                y: cy + Math.sin(a) * R,
                z: cur.z || 0,
            });
        }
        out.push(endP);
    }
    if (!closed) out.push(copyXy(pts[pts.length - 1]));
    else {
        /* close the ring onto the first point */
        if (out.length && hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) > 0.4) {
            out.push(copyXy(out[0]));
        } else if (out.length) {
            out[out.length - 1] = copyXy(out[0]);
        }
    }
    return out.length >= 2 ? out : (pts || []).map(copyXy);
}


function knotSpanXy(ti, a, b, alpha) {
    var d = hypot(b.x - a.x, b.y - a.y);
    return ti + Math.pow(Math.max(d, 1e-6), alpha);
}

function lerpXy(a, b, ta, tb, t) {
    if (Math.abs(tb - ta) < 1e-9) return copyXy(a);
    var u = (t - ta) / (tb - ta);
    return {
        x: a.x + (b.x - a.x) * u,
        y: a.y + (b.y - a.y) * u,
        z: (a.z || 0) + ((b.z || 0) - (a.z || 0)) * u,
    };
}

/**
 * Closed centripetal Catmull-Rom. A 9-vertex OSM circus becomes one
 * continuous oval instead of long chords with tiny corner fillets.
 */
function smoothClosedXy(pts, spacing, alpha) {
    if (!pts || pts.length < 4) return (pts || []).map(copyXy);
    spacing = spacing > 0 ? spacing : 2.2;
    alpha = alpha == null ? 0.5 : alpha;
    var src = [];
    var i;
    for (i = 0; i < pts.length; i++) src.push(copyXy(pts[i]));
    if (isClosed(src, 2.5) && src.length > 1) src.pop();
    if (src.length < 4) return (pts || []).map(copyXy);
    var n = src.length;
    var out = [];
    var s, steps, t;
    for (i = 0; i < n; i++) {
        var p0 = src[(i - 1 + n) % n];
        var p1 = src[i];
        var p2 = src[(i + 1) % n];
        var p3 = src[(i + 2) % n];
        var t0 = 0;
        var t1 = knotSpanXy(t0, p0, p1, alpha);
        var t2 = knotSpanXy(t1, p1, p2, alpha);
        var t3 = knotSpanXy(t2, p2, p3, alpha);
        var seg = hypot(p2.x - p1.x, p2.y - p1.y);
        steps = Math.max(3, Math.round(seg / spacing));
        for (s = 0; s < steps; s++) {
            t = t1 + (t2 - t1) * (s / steps);
            var a1 = lerpXy(p0, p1, t0, t1, t);
            var a2 = lerpXy(p1, p2, t1, t2, t);
            var a3 = lerpXy(p2, p3, t2, t3, t);
            var b1 = lerpXy(a1, a2, t0, t2, t);
            var b2 = lerpXy(a2, a3, t1, t3, t);
            out.push(lerpXy(b1, b2, t1, t2, t));
        }
    }
    if (out.length) out.push(copyXy(out[0]));
    return out.length >= 8 ? out : (pts || []).map(copyXy);
}

function defaultsForClass(cls) {
    if (cls === 'motorway') return { simplify: 6, radius: 36, spacing: 6 };
    if (cls === 'motorway_link' || cls === 'ramp' || cls === 'trunk_link') return { simplify: 4, radius: 28, spacing: 5 };
    if (cls === 'roundabout' || cls === 'trunk_roundabout') return { simplify: 1.4, radius: 18, spacing: 4, minAngle: 4 };
    if (cls === 'primary' || cls === 'trunk') return { simplify: 5, radius: 26, spacing: 5 };
    if (cls === 'secondary' || cls === 'tertiary') return { simplify: 4, radius: 20, spacing: 5 };
    return { simplify: 3.5, radius: 16, spacing: 4.5 };
}

function mergeOpt(base, extra) {
    var o = {}, k;
    for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) o[k] = base[k];
    if (extra) for (k in extra) if (Object.prototype.hasOwnProperty.call(extra, k) && extra[k] != null) o[k] = extra[k];
    return o;
}

function beautifyXy(pts, opt) {
    opt = opt || {};
    if (!pts || pts.length < 2) return (pts || []).map(copyXy);
    var closed = isClosed(pts, opt.closeTol);
    var eps = opt.simplify != null ? opt.simplify : (closed ? 1.4 : 4);
    var simple = rdp(pts, eps);
    if (simple.length < 2) return [copyXy(pts[0]), copyXy(pts[pts.length - 1])];
    if (closed && !isClosed(simple, opt.closeTol)) simple.push(copyXy(simple[0]));
    var filleted = fillet(simple, opt);
    var space = opt.spacing != null ? opt.spacing : 5;
    var out = resampleXy(filleted, space);
    if (closed && out.length && !isClosed(out, 1.5)) out.push(copyXy(out[0]));
    /* Keep original endpoints exactly, so junctions still meet. */
    if (!closed && out.length >= 2) {
        out[0] = copyXy(pts[0]);
        out[out.length - 1] = copyXy(pts[pts.length - 1]);
    }
    return out;
}

function carToXy(p) { return { x: p.x, y: p.z, z: p.y || 0 }; }
function xyToCar(p) { return { x: p.x, z: p.y, y: p.z || 0 }; }

function beautifyCar(pts, opt) {
    if (!pts || pts.length < 2) return pts || [];
    var xy = [];
    var i;
    for (i = 0; i < pts.length; i++) xy.push(carToXy(pts[i]));
    var nice = beautifyXy(xy, opt);
    var out = [];
    for (i = 0; i < nice.length; i++) out.push(xyToCar(nice[i]));
    return out;
}

function enToXy(p) {
    if (Array.isArray(p)) return { x: p[0], y: p[1], z: p[2] || 0 };
    return { x: p.east != null ? p.east : p.x, y: p.north != null ? p.north : p.y, z: p.yEl || p.z || 0 };
}
function xyToEn(p) { return [p.x, p.y, p.z || 0]; }

function beautifyEn(pts, opt) {
    if (!pts || pts.length < 2) return pts || [];
    var xy = [];
    var i;
    for (i = 0; i < pts.length; i++) xy.push(enToXy(pts[i]));
    var nice = beautifyXy(xy, opt);
    var out = [];
    for (i = 0; i < nice.length; i++) out.push(xyToEn(nice[i]));
    return out;
}

function beautifyGcj(pts, originLat, originLon, opt) {
    var coords = require('./coords.js');
    if (!pts || pts.length < 2) return pts || [];
    var m = coords.metresPerDeg(originLat);
    var xy = [];
    var i, lat, lon, y;
    for (i = 0; i < pts.length; i++) {
        var p = pts[i];
        if (Array.isArray(p)) { lon = p[0]; lat = p[1]; y = p[2] || 0; }
        else { lon = p.lon; lat = p.lat; y = p.y || 0; }
        xy.push({ x: (lon - originLon) * m.lon, y: (lat - originLat) * m.lat, z: y });
    }
    var nice = beautifyXy(xy, opt);
    var out = [];
    for (i = 0; i < nice.length; i++) {
        out.push({
            lon: originLon + nice[i].x / m.lon,
            lat: originLat + nice[i].y / m.lat,
            y: nice[i].z || 0,
        });
    }
    return out;
}


function smoothClosedCar(pts, spacing) {
    if (!pts || pts.length < 4) return pts || [];
    var xy = [];
    var i;
    for (i = 0; i < pts.length; i++) xy.push(carToXy(pts[i]));
    var nice = smoothClosedXy(xy, spacing || 2.2);
    var out = [];
    for (i = 0; i < nice.length; i++) out.push(xyToCar(nice[i]));
    return out;
}

function smoothClosedGcj(pts, originLat, originLon, spacing) {
    var coords = require('./coords.js');
    if (!pts || pts.length < 4) return pts || [];
    var m = coords.metresPerDeg(originLat);
    var xy = [];
    var i, lat, lon, y;
    for (i = 0; i < pts.length; i++) {
        var p = pts[i];
        if (Array.isArray(p)) { lon = p[0]; lat = p[1]; y = p[2] || 0; }
        else { lon = p.lon; lat = p.lat; y = p.y || 0; }
        xy.push({ x: (lon - originLon) * m.lon, y: (lat - originLat) * m.lat, z: y });
    }
    var nice = smoothClosedXy(xy, spacing || 3);
    var out = [];
    for (i = 0; i < nice.length; i++) {
        out.push({
            lon: originLon + nice[i].x / m.lon,
            lat: originLat + nice[i].y / m.lat,
            y: nice[i].z || 0,
        });
    }
    return out;
}

function radiusForClass(cls) {
    return defaultsForClass(cls).radius;
}

module.exports = {
    rdp: rdp,
    fillet: fillet,
    resampleXy: resampleXy,
    beautifyXy: beautifyXy,
    beautifyCar: beautifyCar,
    beautifyEn: beautifyEn,
    beautifyGcj: beautifyGcj,
    smoothClosedXy: smoothClosedXy,
    smoothClosedCar: smoothClosedCar,
    smoothClosedGcj: smoothClosedGcj,
    defaultsForClass: defaultsForClass,
    radiusForClass: radiusForClass,
    isClosed: isClosed,
    polylineLength: polylineLength,
    pointAtLength: pointAtLength,
    headingAtLength: headingAtLength,
    headingDeg: headingDeg,
};
