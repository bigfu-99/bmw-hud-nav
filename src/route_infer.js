'use strict';
/**
 * Infer a short green preview route from CarPlay guidance (turn type +
 * remaining distance + optional street name) snapped onto the local
 * offline road net. Node 8.16 compatible.
 *
 * If a manual /api/route is still fresh, the caller should use that
 * instead. If the net cannot support a confident match, this module
 * returns null so the HUD can fall back to grey roads + the arrow.
 */
var coords = require('./coords.js');
var schematic = require('./schematic.js');
var render = require('./render.js');

var SNAP_M = 25;
var HEADING_OK = 58;
var JUNCTION_M = 22;
var DIST_TOL = 55;
var EXIT_EXTEND = 200;
var MIN_CONFIDENCE = 0.45;

function metresOf(maneuver) {
    if (!maneuver) return null;
    if (typeof render.metresOf === 'function') {
        var d = render.metresOf(maneuver);
        if (d != null && isFinite(d) && d >= 0) return d;
    }
    var n = Number(maneuver.distM != null ? maneuver.distM : maneuver.dist);
    if (!isFinite(n) || n < 0) return null;
    var unit = (maneuver.unit || 'm').toLowerCase();
    if (unit === 'km') n *= 1000;
    return n;
}

function turnTarget(maneuver) {
    if (!maneuver) return { angle: 0, kind: 'straight', loose: true };
    var kind = String(maneuver.kind || 'turn').toLowerCase();
    var dir = String(maneuver.dir || '').toUpperCase();
    if (kind === 'roundabout') {
        var a = maneuver.exitAngle;
        if (a != null && isFinite(Number(a))) {
            /* nav.js: degrees clockwise from straight on, 0–360. */
            var cw = Number(a) % 360;
            if (cw < 0) cw += 360;
            return { angle: cw > 180 ? cw - 360 : cw, kind: 'roundabout', loose: true, exit: maneuver.exit };
        }
        return { angle: 0, kind: 'roundabout', loose: true, exit: maneuver.exit };
    }
    var map = {
        STRAIGHT_ON: 0, NONE: 0, CENTER: 0,
        SLIGHT_LEFT: -40, BEAR_LEFT: -40, BRANCH_LEFT: -35, FORK_LEFT: -30,
        KEEP_LEFT: -20, HIGHWAY_OUT_LEFT: -30,
        LEFT: -90, HARD_LEFT: -135, SHARP_LEFT: -135, UTURN_LEFT: -180,
        SLIGHT_RIGHT: 40, BEAR_RIGHT: 40, BRANCH_RIGHT: 35, FORK_RIGHT: 30,
        KEEP_RIGHT: 20, HIGHWAY_OUT_RIGHT: 30,
        RIGHT: 90, HARD_RIGHT: 135, SHARP_RIGHT: 135, UTURN_RIGHT: 180,
        TRIPLE_FORK_STRAIGHT: 0, HIGHWAY_IN_RIGHT: 25, HIGHWAY_IN_LEFT: -25,
    };
    if (kind === 'keep' || kind === 'destination') {
        if (dir === 'LEFT') return { angle: -20, kind: 'keep', loose: true };
        if (dir === 'RIGHT') return { angle: 20, kind: 'keep', loose: true };
        return { angle: 0, kind: 'keep', loose: true };
    }
    if (map[dir] == null) return { angle: 0, kind: kind, loose: true };
    var loose = dir.indexOf('SLIGHT') >= 0 || dir.indexOf('FORK') >= 0 || dir.indexOf('BRANCH') >= 0 || dir.indexOf('HIGHWAY') >= 0 || dir === 'STRAIGHT_ON' || Math.abs(map[dir]) <= 40;
    return { angle: map[dir], kind: kind, loose: loose };
}

function isStraightish(target) {
    return !target || Math.abs(target.angle) <= 20 || target.kind === 'keep' && Math.abs(target.angle) <= 25;
}

function nameScore(roadName, hint) {
    if (!hint || !roadName) return 0;
    var a = String(roadName).replace(/\s+/g, '');
    var b = String(hint).replace(/\s+/g, '');
    if (!a || !b) return 0;
    if (a === b) return 28;
    if (a.indexOf(b) >= 0 || b.indexOf(a) >= 0) return 18;
    return 0;
}

function projectSeg(lat, lon, a, b, m) {
    var ax = (a.lon - lon) * m.lon, ay = (a.lat - lat) * m.lat;
    var bx = (b.lon - lon) * m.lon, by = (b.lat - lat) * m.lat;
    var vx = bx - ax, vy = by - ay;
    var len2 = vx * vx + vy * vy;
    var t = len2 < 1e-8 ? 0 : (-ax * vx + -ay * vy) / len2;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    var qx = ax + vx * t, qy = ay + vy * t;
    var d = Math.sqrt(qx * qx + qy * qy);
    var heading = coords.wrapHeading(Math.atan2(vx, vy) * 180 / Math.PI);
    return {
        t: t,
        d: d,
        lat: a.lat + (b.lat - a.lat) * t,
        lon: a.lon + (b.lon - a.lon) * t,
        heading: heading,
        len: Math.sqrt(len2),
    };
}

function ptOf(p) {
    if (!p) return null;
    if (Array.isArray(p)) return { lon: p[0], lat: p[1], y: p[2] || 0 };
    return { lat: p.lat, lon: p.lon, y: p.y || 0 };
}

function roadsFromStore(store, pose, window) {
    if (!store) return [];
    if (Array.isArray(store)) return store;
    if (typeof store.ensureAround === 'function') store.ensureAround(pose, window);
    var q = store.query(pose, window);
    var out = [];
    var i;
    for (i = 0; i < (q.roads || []).length; i++) {
        var id = q.roads[i].id;
        var full = store.road ? store.road(id) : null;
        out.push(full || q.roads[i]);
    }
    return out;
}

/**
 * Snap a pose onto the nearest road whose heading agrees with the car.
 */
function snapToRoads(roads, pose, opt) {
    opt = opt || {};
    var maxD = opt.snapM != null ? opt.snapM : SNAP_M;
    var maxH = opt.headingOk != null ? opt.headingOk : HEADING_OK;
    if (!pose || !roads || !roads.length) return null;
    var m = coords.metresPerDeg(pose.lat);
    var best = null;
    var i, j;
    for (i = 0; i < roads.length; i++) {
        var r = roads[i];
        var pts = r.pts || [];
        if (pts.length < 2) continue;
        for (j = 0; j < pts.length - 1; j++) {
            var a = ptOf(pts[j]), b = ptOf(pts[j + 1]);
            var hit = projectSeg(pose.lat, pose.lon, a, b, m);
            if (hit.d > maxD + 8) continue;
            var hFwd = hit.heading;
            var hRev = coords.wrapHeading(hFwd + 180);
            var dFwd = Math.abs(coords.headingDelta(pose.heading || 0, hFwd));
            var dRev = Math.abs(coords.headingDelta(pose.heading || 0, hRev));
            var fwd = dFwd <= dRev;
            var hErr = fwd ? dFwd : dRev;
            if (hErr > maxH) continue;
            var score = hit.d + hErr * 0.22;
            if (!best || score < best.score) {
                best = {
                    road: r,
                    index: j,
                    t: hit.t,
                    lat: hit.lat,
                    lon: hit.lon,
                    heading: fwd ? hFwd : hRev,
                    forward: fwd,
                    dist: hit.d,
                    headingErr: hErr,
                    segLen: hit.len,
                    score: score,
                };
            }
        }
    }
    return best;
}

function appendPoint(out, lat, lon) {
    if (!out.length) {
        out.push({ lat: lat, lon: lon });
        return;
    }
    var p = out[out.length - 1];
    var m = coords.metresPerDeg(lat);
    var de = (lon - p.lon) * m.lon, dn = (lat - p.lat) * m.lat;
    if (de * de + dn * dn < 1.2 * 1.2) return;
    out.push({ lat: lat, lon: lon });
}

function walkRoad(road, snap, budget) {
    var pts = road.pts || [];
    var out = [];
    var travelled = 0;
    if (!pts.length) return { pts: out, travelled: 0, at: null, heading: snap.heading };
    appendPoint(out, snap.lat, snap.lon);
    var m = coords.metresPerDeg(snap.lat);
    var i;
    if (snap.forward) {
        /* from t along the rest of segment, then to the end */
        var a = ptOf(pts[snap.index]), b = ptOf(pts[snap.index + 1]);
        var first = { lat: a.lat + (b.lat - a.lat) * snap.t, lon: a.lon + (b.lon - a.lon) * snap.t };
        appendPoint(out, first.lat, first.lon);
        var cur = first;
        var chain = [b];
        for (i = snap.index + 2; i < pts.length; i++) chain.push(ptOf(pts[i]));
        for (i = 0; i < chain.length; i++) {
            var nxt = chain[i];
            var de = (nxt.lon - cur.lon) * m.lon, dn = (nxt.lat - cur.lat) * m.lat;
            var len = Math.sqrt(de * de + dn * dn);
            if (travelled + len >= budget && len > 1e-6) {
                var u = (budget - travelled) / len;
                var lat = cur.lat + (nxt.lat - cur.lat) * u;
                var lon = cur.lon + (nxt.lon - cur.lon) * u;
                appendPoint(out, lat, lon);
                travelled = budget;
                cur = { lat: lat, lon: lon };
                break;
            }
            travelled += len;
            appendPoint(out, nxt.lat, nxt.lon);
            cur = nxt;
        }
        var h = snap.heading;
        if (out.length >= 2) {
            var p0 = out[out.length - 2], p1 = out[out.length - 1];
            h = coords.wrapHeading(Math.atan2((p1.lon - p0.lon) * m.lon, (p1.lat - p0.lat) * m.lat) * 180 / Math.PI);
        }
        return { pts: out, travelled: travelled, at: cur, heading: h, endOfRoad: travelled < budget - 0.5 };
    }
    /* reverse: toward index 0 */
    var ar = ptOf(pts[snap.index]), br = ptOf(pts[snap.index + 1]);
    var firstR = { lat: ar.lat + (br.lat - ar.lat) * snap.t, lon: ar.lon + (br.lon - ar.lon) * snap.t };
    appendPoint(out, firstR.lat, firstR.lon);
    var curR = firstR;
    var chainR = [ar];
    for (i = snap.index - 1; i >= 0; i--) chainR.push(ptOf(pts[i]));
    for (i = 0; i < chainR.length; i++) {
        var nxtR = chainR[i];
        var deR = (nxtR.lon - curR.lon) * m.lon, dnR = (nxtR.lat - curR.lat) * m.lat;
        var lenR = Math.sqrt(deR * deR + dnR * dnR);
        if (travelled + lenR >= budget && lenR > 1e-6) {
            var uR = (budget - travelled) / lenR;
            var latR = curR.lat + (nxtR.lat - curR.lat) * uR;
            var lonR = curR.lon + (nxtR.lon - curR.lon) * uR;
            appendPoint(out, latR, lonR);
            travelled = budget;
            curR = { lat: latR, lon: lonR };
            break;
        }
        travelled += lenR;
        appendPoint(out, nxtR.lat, nxtR.lon);
        curR = nxtR;
    }
    var hR = snap.heading;
    if (out.length >= 2) {
        var q0 = out[out.length - 2], q1 = out[out.length - 1];
        hR = coords.wrapHeading(Math.atan2((q1.lon - q0.lon) * m.lon, (q1.lat - q0.lat) * m.lat) * 180 / Math.PI);
    }
    return { pts: out, travelled: travelled, at: curR, heading: hR, endOfRoad: travelled < budget - 0.5 };
}

function distM(a, b) {
    if (!a || !b) return 1e9;
    var m = coords.metresPerDeg(a.lat);
    var de = (b.lon - a.lon) * m.lon, dn = (b.lat - a.lat) * m.lat;
    return Math.sqrt(de * de + dn * dn);
}

function headingFromTo(a, b) {
    var m = coords.metresPerDeg(a.lat);
    return coords.wrapHeading(Math.atan2((b.lon - a.lon) * m.lon, (b.lat - a.lat) * m.lat) * 180 / Math.PI);
}

function endpointHeading(pts, atStart) {
    if (!pts || pts.length < 2) return 0;
    var a = ptOf(atStart ? pts[0] : pts[pts.length - 2]);
    var b = ptOf(atStart ? pts[1] : pts[pts.length - 1]);
    return headingFromTo(a, b);
}

function collectExits(roads, at, incomingHeading, excludeId, radius) {
    var exits = [];
    var i, j;
    var rad = radius != null ? radius : JUNCTION_M;
    for (i = 0; i < roads.length; i++) {
        var r = roads[i];
        var pts = r.pts || [];
        if (pts.length < 2) continue;
        /* probe vertices (and a mid-edge sample) near `at` */
        for (j = 0; j < pts.length; j++) {
            var p = ptOf(pts[j]);
            if (distM(at, p) > rad) continue;
            var prev = j > 0 ? ptOf(pts[j - 1]) : null;
            var next = j < pts.length - 1 ? ptOf(pts[j + 1]) : null;
            if (next && distM(p, next) > 1) {
                exits.push({ road: r, from: p, to: next, heading: headingFromTo(p, next), back: false });
            }
            if (prev && distM(p, prev) > 1) {
                exits.push({ road: r, from: p, to: prev, heading: headingFromTo(p, prev), back: true });
            }
        }
    }
    /* drop the road we arrived on if the exit heads back at us */
    var out = [];
    for (i = 0; i < exits.length; i++) {
        var e = exits[i];
        var turn = coords.headingDelta(incomingHeading, e.heading);
        if (Math.abs(turn) > 155 && e.road.id === excludeId) continue;
        if (Math.abs(turn) > 165) continue; /* u-turn along the same carriageway, unless we want a u-turn later */
        out.push({
            road: e.road,
            from: e.from,
            to: e.to,
            heading: e.heading,
            turn: turn,
            back: e.back,
        });
    }
    return out;
}

function pickExit(exits, target, incomingHeading, nameHint, allowUturn) {
    if (!exits || !exits.length) return null;
    var i;
    var best = null, second = null;
    for (i = 0; i < exits.length; i++) {
        var e = exits[i];
        var turn = e.turn;
        if (allowUturn && Math.abs(target.angle) >= 160) {
            /* restore u-turns we filtered as "back" */
        }
        var err = Math.abs(coords.headingDelta(turn, target.angle));
        /* wrap already handled by headingDelta on signed degrees? turn is already a delta. */
        err = Math.abs(turn - target.angle);
        if (err > 180) err = 360 - err;
        var score = err;
        score -= nameScore(e.road && e.road.name, nameHint);
        var cls = (e.road && e.road.class) || '';
        if (/link$/.test(cls) && target && String(target.kind) === 'branch') score -= 6;
        e.err = err;
        e.score = score;
        if (!best || score < best.score) {
            second = best;
            best = e;
        } else if (!second || score < second.score) {
            second = e;
        }
    }
    if (!best) return null;
    var maxErr = target.loose ? 55 : 42;
    if (Math.abs(target.angle) >= 160) maxErr = 50;
    if (best.err > maxErr) return null;
    if (second && !nameScore(best.road && best.road.name, nameHint) && (second.score - best.score) < 8 && best.err > 18) {
        /* two similarly good exits and no name to break the tie — do not guess */
        return null;
    }
    return best;
}

function extendAlong(road, from, heading, metres) {
    var pts = road.pts || [];
    if (pts.length < 2) return [{ lat: from.lat, lon: from.lon }];
    /* snap `from` onto the road and walk in the direction of `heading` */
    var pose = { lat: from.lat, lon: from.lon, heading: heading };
    var snap = snapToRoads([road], pose, { snapM: 30, headingOk: 80 });
    if (!snap) return [{ lat: from.lat, lon: from.lon }];
    var walked = walkRoad(road, snap, metres);
    return walked.pts;
}

function concatPts(a, b) {
    var out = a.slice();
    var i;
    for (i = 0; i < b.length; i++) appendPoint(out, b[i].lat, b[i].lon);
    return out;
}

function followGraph(roads, snap, budget, used) {
    used = used || {};
    var walked = walkRoad(snap.road, snap, budget);
    used[snap.road.id] = 1;
    var pts = walked.pts;
    var left = budget - walked.travelled;
    var hops = 0;
    while (left > 8 && walked.endOfRoad && hops < 6 && walked.at) {
        hops++;
        var exits = collectExits(roads, walked.at, walked.heading, snap.road.id, 18);
        /* prefer continuing on a small heading change, possibly onto another id */
        var cont = pickExit(exits, { angle: 0, kind: 'keep', loose: true }, walked.heading, null, false);
        if (!cont || Math.abs(cont.turn) > 35) break;
        if (used[cont.road.id] && cont.road.id === snap.road.id) break;
        var more = extendAlong(cont.road, walked.at, cont.heading, left);
        pts = concatPts(pts, more);
        /* estimate leftover */
        var add = 0, k;
        for (k = 1; k < more.length; k++) add += distM(more[k - 1], more[k]);
        left -= add;
        walked = { at: more[more.length - 1], heading: cont.heading, endOfRoad: add < left, travelled: budget - left };
        used[cont.road.id] = 1;
        snap = { road: cont.road };
    }
    return { pts: pts, travelled: budget - Math.max(0, left), at: walked.at, heading: walked.heading, used: used };
}

/**
 * Build a car→junction→exit preview, or null when the match is weak.
 */
function infer(store, pose, maneuver, opt) {
    opt = opt || {};
    if (!pose || !isFinite(pose.lat) || !isFinite(pose.lon)) return null;
    var dist = metresOf(maneuver);
    if (dist == null) dist = opt.defaultDist != null ? opt.defaultDist : 180;
    if (dist > 900) dist = 900;
    if (dist < 25) dist = 25;
    var target = turnTarget(maneuver);
    var window = {
        ahead: Math.max(260, dist + 280),
        behind: 80,
        side: opt.side != null ? opt.side : 140,
    };
    var roads = roadsFromStore(store, pose, window);
    if (!roads.length) return { ok: false, reason: 'no-roads', pts: null };
    var snap = snapToRoads(roads, pose, opt);
    if (!snap) return { ok: false, reason: 'no-snap', pts: null };

    var searchLo = Math.max(20, dist - (opt.distTol != null ? opt.distTol : DIST_TOL));
    var searchHi = dist + (opt.distTol != null ? opt.distTol : DIST_TOL);
    var pre = followGraph(roads, snap, searchHi + 10, {});
    if (pre.travelled < searchLo * 0.55 && !isStraightish(target)) {
        return { ok: false, reason: 'short-approach', pts: null };
    }

    /* Find a junction in the [searchLo, searchHi] window along `pre.pts`. */
    var acc = 0, juncAt = null, juncHeading = snap.heading, juncI = -1, i;
    for (i = 1; i < pre.pts.length; i++) {
        acc += distM(pre.pts[i - 1], pre.pts[i]);
        if (acc < searchLo) continue;
        if (acc > searchHi) break;
        var exits = collectExits(roads, pre.pts[i], headingFromTo(pre.pts[i - 1], pre.pts[i]), snap.road.id, JUNCTION_M);
        var meaningful = [];
        var k;
        for (k = 0; k < exits.length; k++) {
            if (Math.abs(exits[k].turn) < 12 && exits[k].road.id === snap.road.id) continue;
            meaningful.push(exits[k]);
        }
        if (meaningful.length >= 1) {
            juncAt = pre.pts[i];
            juncHeading = headingFromTo(pre.pts[i - 1], pre.pts[i]);
            juncI = i;
            /* prefer the closest to dist */
            if (Math.abs(acc - dist) < 18) break;
        }
    }

    var approach = [];
    if (juncI >= 0) {
        approach = pre.pts.slice(0, juncI + 1);
    } else {
        /* no junction in the window */
        if (!isStraightish(target)) return { ok: false, reason: 'no-junction', pts: null };
        var straight = followGraph(roads, snap, dist + EXIT_EXTEND, {});
        if (straight.travelled < dist * 0.5) return { ok: false, reason: 'short-straight', pts: null };
        var niceS = beautifyPts(straight.pts);
        return { ok: true, reason: 'straight', pts: niceS, snap: snap, dist: dist };
    }

    var nameHint = maneuver && (maneuver.road || maneuver.roadName || maneuver.street || maneuver.nextRoad);
    var allowU = Math.abs(target.angle) >= 160;
    var exits2 = collectExits(roads, juncAt, juncHeading, snap.road.id, JUNCTION_M + 8);
    if (allowU) {
        /* re-add reverse of current road as a u-turn candidate */
        exits2.push({
            road: snap.road,
            from: juncAt,
            to: approach.length >= 2 ? approach[approach.length - 2] : juncAt,
            heading: coords.wrapHeading(juncHeading + 180),
            turn: 180,
            back: true,
        });
    }
    var chosen = pickExit(exits2, target, juncHeading, nameHint, allowU);
    if (!chosen) {
        if (isStraightish(target)) {
            var more = followGraph(roads, snap, dist + EXIT_EXTEND, {});
            return { ok: true, reason: 'straight-no-fork', pts: beautifyPts(more.pts), snap: snap, dist: dist };
        }
        return { ok: false, reason: 'no-exit', pts: null };
    }
    var tail = extendAlong(chosen.road, juncAt, chosen.heading, opt.extend != null ? opt.extend : EXIT_EXTEND);
    var pts = concatPts(approach, tail);
    if (pts.length < 2) return { ok: false, reason: 'short-result', pts: null };
    return {
        ok: true,
        reason: 'turn',
        pts: beautifyPts(pts),
        snap: snap,
        exit: chosen.road && chosen.road.id,
        dist: dist,
    };
}

function beautifyPts(pts) {
    if (!pts || pts.length < 2) return pts || [];
    if (pts.length >= 3 && schematic.beautifyGcj) {
        return schematic.beautifyGcj(pts, pts[0].lat, pts[0].lon, { simplify: 2.5, radius: 18, spacing: 4, minAngle: 6 });
    }
    return pts;
}

function isFreshManual(location, now, maxAgeMs) {
    if (!location) return false;
    if (typeof location.isManualRoute === 'function') return location.isManualRoute(now, maxAgeMs);
    var route = location.route && location.route();
    if (!route || !route.length) return false;
    var rname = location.routeName && location.routeName();
    if (typeof rname === 'string' && rname.indexOf('demo-') === 0) return false;
    var ts = location.routeTs ? location.routeTs() : 0;
    var age = (now || Date.now()) - ts;
    return age >= 0 && age < (maxAgeMs != null ? maxAgeMs : 6 * 3600 * 1000);
}


function headingPolyline(start, heading, metres, step) {
    step = step || 16;
    var out = [{ lat: start.lat, lon: start.lon }];
    var n = Math.max(1, Math.ceil(metres / step));
    var i;
    for (i = 1; i <= n; i++) {
        var p = coords.offsetGcj(start.lat, start.lon, heading, step * i);
        out.push({ lat: p.lat, lon: p.lon });
    }
    return out;
}

function syntheticTurn(at, heading, angle, metres) {
    var radius = 22;
    var abs = Math.abs(angle) || 0;
    var arcLen = Math.min(abs * Math.PI / 180 * radius, 48);
    if (arcLen < 8) arcLen = 8;
    var steps = Math.max(3, Math.round(arcLen / 6));
    var out = [];
    var lat = at.lat, lon = at.lon;
    var i;
    for (i = 1; i <= steps; i++) {
        var h = coords.wrapHeading(heading + angle * (i / steps));
        var p = coords.offsetGcj(lat, lon, h, arcLen / steps);
        lat = p.lat;
        lon = p.lon;
        out.push({ lat: lat, lon: lon });
    }
    var tail = headingPolyline({ lat: lat, lon: lon }, coords.wrapHeading(heading + angle), metres || 160, 16);
    return concatPts(out, tail.slice(1));
}

/**
 * Always produce a forward preview from a pose: snap and walk the
 * offline net, then turn by the guidance angle (or go straight). If
 * the net cannot be snapped, dead-reckon along the current heading.
 */
function predictAhead(store, pose, maneuver, opt) {
    opt = opt || {};
    if (!pose || !isFinite(pose.lat) || !isFinite(pose.lon)) {
        return { ok: false, reason: 'no-pose', pts: null };
    }
    var dist = metresOf(maneuver);
    if (dist == null) dist = opt.defaultDist != null ? opt.defaultDist : 180;
    if (dist > 900) dist = 900;
    if (dist < 40) dist = 40;
    var target = turnTarget(maneuver);
    var window = {
        ahead: Math.max(260, dist + 280),
        behind: 80,
        side: opt.side != null ? opt.side : 140,
    };
    var roads = store ? roadsFromStore(store, pose, window) : [];
    var snap = roads.length ? snapToRoads(roads, pose, opt) : null;
    var pts = null;
    var reason = 'predicted';
    var endH = pose.heading != null ? pose.heading : 0;
    if (snap) {
        var pre = followGraph(roads, snap, dist, {});
        if (pre.pts && pre.pts.length >= 2 && pre.travelled >= dist * 0.35) {
            pts = pre.pts;
            if (pre.heading != null) endH = pre.heading;
        }
    }
    if (!pts) {
        pts = headingPolyline(pose, endH, dist, 16);
        reason = 'dead-reckon';
    }
    var end = pts[pts.length - 1];
    if (pts.length >= 2) endH = headingFromTo(pts[pts.length - 2], end);
    var extend = opt.extend != null ? opt.extend : EXIT_EXTEND;
    if (!isStraightish(target)) {
        var exclude = snap && snap.road ? snap.road.id : null;
        var exits = roads.length ? collectExits(roads, end, endH, exclude, JUNCTION_M + 16) : [];
        var chosen = exits.length ? pickExit(exits, target, endH, null, Math.abs(target.angle) >= 160) : null;
        if (chosen) {
            pts = concatPts(pts, extendAlong(chosen.road, end, chosen.heading, extend));
            reason = 'predicted-exit';
        } else {
            pts = concatPts(pts, syntheticTurn(end, endH, target.angle, extend));
            reason = 'predicted-turn';
        }
    } else {
        var more = headingPolyline(end, endH, 90, 16);
        pts = concatPts(pts, more.slice(1));
    }
    if (!pts || pts.length < 2) return { ok: false, reason: 'short-predict', pts: null };
    return { ok: true, reason: reason, pts: beautifyPts(pts), snap: snap, dist: dist, predicted: true };
}

function inferOrPredict(store, pose, maneuver, opt) {
    var a = infer(store, pose, maneuver, opt);
    if (a && a.ok && a.pts && a.pts.length >= 2) return a;
    var b = predictAhead(store, pose, maneuver, opt);
    if (b && b.ok) {
        b.fallbackFrom = a && a.reason;
        return b;
    }
    return a || b || { ok: false, reason: 'no-route', pts: null };
}

module.exports = {
    infer: infer,
    predictAhead: predictAhead,
    inferOrPredict: inferOrPredict,
    headingPolyline: headingPolyline,
    snapToRoads: snapToRoads,
    pickExit: pickExit,
    turnTarget: turnTarget,
    metresOf: metresOf,
    collectExits: collectExits,
    isFreshManual: isFreshManual,
    SNAP_M: SNAP_M,
    DIST_TOL: DIST_TOL,
    EXIT_EXTEND: EXIT_EXTEND,
};
