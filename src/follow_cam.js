'use strict';
/**
 * Look-ahead, critically-damped heading spring for the Vector 3D HUD.
 *
 * The chevron stays snapped to the route, but the world yaw eases
 * toward a heading a few dozen metres ahead so corners are anticipated
 * instead of snapped. Node 8.16 compatible.
 */
var coords = require('./coords.js');
var schematic = require('./schematic.js');

function LookAheadSpring(opt) {
    opt = opt || {};
    this.heading = null;
    this.rate = 0;
    /* Natural frequency, rad/s. 5.2 ⇒ settle in ~0.8 s, no overshoot. */
    this.wn = opt.wn != null ? opt.wn : 5.2;
    this.lookAhead = opt.lookAhead != null ? opt.lookAhead : 34;
    this.maxRate = opt.maxRate != null ? opt.maxRate : 80;
}

LookAheadSpring.prototype.reset = function (heading) {
    this.heading = coords.wrapHeading(heading || 0);
    this.rate = 0;
    return this.heading;
};

LookAheadSpring.prototype.step = function (targetHeading, dt) {
    if (this.heading == null || !isFinite(this.heading)) return this.reset(targetHeading);
    if (!(dt > 0)) return this.heading;
    if (dt > 0.12) dt = 0.12;
    var err = coords.headingDelta(this.heading, targetHeading);
    var wn = this.wn;
    /* ẍ = -2 ζω ẋ - ω² x, ζ = 1, x = current-target = -err (degrees→rad). */
    var acc = -2 * wn * (this.rate * Math.PI / 180) + wn * wn * (err * Math.PI / 180);
    this.rate += acc * dt * 180 / Math.PI;
    if (this.rate > this.maxRate) this.rate = this.maxRate;
    if (this.rate < -this.maxRate) this.rate = -this.maxRate;
    this.heading = coords.wrapHeading(this.heading + this.rate * dt);
    return this.heading;
};

function gcjGetX(p) { return p.lon != null ? p.lon : (Array.isArray(p) ? p[0] : 0); }
function gcjGetY(p) { return p.lat != null ? p.lat : (Array.isArray(p) ? p[1] : 0); }

/**
 * Heading, in compass degrees, of a GCJ-02 polyline at `along` metres,
 * optionally looking `lookM` metres further ahead. `along` may be
 * omitted: then the closest point to (lat, lon) is used.
 */
function lookAheadHeadingGcj(route, lat, lon, lookM, along) {
    if (!route || route.length < 2) return null;
    var originLat = lat;
    var originLon = lon;
    if (originLat == null) {
        var p0 = route[0];
        originLat = p0.lat != null ? p0.lat : p0[1];
        originLon = p0.lon != null ? p0.lon : p0[0];
    }
    var m = coords.metresPerDeg(originLat);
    var xy = [];
    var i, plat, plon;
    for (i = 0; i < route.length; i++) {
        plon = gcjGetX(route[i]);
        plat = gcjGetY(route[i]);
        xy.push({
            x: (plon - originLon) * m.lon,
            y: (plat - originLat) * m.lat,
            z: (route[i].y || 0),
        });
    }
    var dist = along;
    if (dist == null && lat != null && lon != null) {
        var px = (lon - originLon) * m.lon;
        var py = (lat - originLat) * m.lat;
        var acc = 0, best = 0, bestD = 1e15, bestAlong = 0, j;
        for (j = 0; j < xy.length - 1; j++) {
            var vx = xy[j + 1].x - xy[j].x, vy = xy[j + 1].y - xy[j].y;
            var len2 = vx * vx + vy * vy;
            var t = len2 < 1e-12 ? 0 : ((px - xy[j].x) * vx + (py - xy[j].y) * vy) / len2;
            if (t < 0) t = 0;
            if (t > 1) t = 1;
            var qx = xy[j].x + vx * t, qy = xy[j].y + vy * t;
            var d = (px - qx) * (px - qx) + (py - qy) * (py - qy);
            var len = Math.sqrt(len2);
            if (d < bestD) { bestD = d; best = j; bestAlong = acc + len * t; }
            acc += len;
        }
        dist = bestAlong;
    }
    if (dist == null) dist = 0;
    var ahead = dist + (lookM != null ? lookM : 34);
    return schematic.headingAtLength(xy, ahead);
}

function lookAheadHeadingEn(pts, east, north, lookM, along) {
    if (!pts || pts.length < 2) return null;
    var xy = [];
    var i;
    for (i = 0; i < pts.length; i++) {
        var p = pts[i];
        xy.push(Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] || 0 } : { x: p.x, y: p.y, z: p.z || 0 });
    }
    var dist = along;
    if (dist == null && east != null) {
        var acc = 0, bestD = 1e15, bestAlong = 0, j;
        for (j = 0; j < xy.length - 1; j++) {
            var vx = xy[j + 1].x - xy[j].x, vy = xy[j + 1].y - xy[j].y;
            var len2 = vx * vx + vy * vy;
            var t = len2 < 1e-12 ? 0 : ((east - xy[j].x) * vx + (north - xy[j].y) * vy) / len2;
            if (t < 0) t = 0;
            if (t > 1) t = 1;
            var qx = xy[j].x + vx * t, qy = xy[j].y + vy * t;
            var d = (east - qx) * (east - qx) + (north - qy) * (north - qy);
            var len = Math.sqrt(len2);
            if (d < bestD) { bestD = d; bestAlong = acc + len * t; }
            acc += len;
        }
        dist = bestAlong;
    }
    if (dist == null) dist = 0;
    return schematic.headingAtLength(xy, dist + (lookM != null ? lookM : 34));
}

/**
 * World-follow delta from a stable mesh origin to the current pose.
 * Position is in the origin's car frame; yaw is the wrapped heading
 * change so the 20 Hz transform can ease independently of 1 Hz rebuilds.
 */
function followFromOrigin(origin, pose) {
    if (!origin || !pose) return { dx: 0, dz: 0, dHeading: 0 };
    var frame = coords.localFrame(origin.lat, origin.lon);
    var en = frame.toEastNorth(pose.lat, pose.lon);
    var local = coords.toCar(en.east, en.north, origin.heading, 0);
    return {
        dx: local.x,
        dz: local.z,
        dHeading: coords.headingDelta(origin.heading, pose.heading),
    };
}

function needsRebuild(origin, pose, now, opt) {
    opt = opt || {};
    if (!origin || !pose) return true;
    var minDt = opt.minDt != null ? opt.minDt : 1.0;
    var last = origin.ts || 0;
    if (now && last && (now - last) / 1000 < minDt) return false;
    var rel = followFromOrigin(origin, pose);
    var ahead = -rel.dz;
    var side = Math.abs(rel.dx);
    var behind = rel.dz > 0 ? rel.dz : 0;
    var yaw = Math.abs(rel.dHeading);
    var maxAhead = opt.maxAhead != null ? opt.maxAhead : 160;
    var maxSide = opt.maxSide != null ? opt.maxSide : 110;
    var maxBehind = opt.maxBehind != null ? opt.maxBehind : 36;
    var maxYaw = opt.maxYaw != null ? opt.maxYaw : 55;
    if (ahead > maxAhead) return true;
    if (side > maxSide) return true;
    if (behind > maxBehind) return true;
    if (yaw > maxYaw) return true;
    var maxAge = opt.maxAge != null ? opt.maxAge : 2.4;
    if (now && last && (now - last) / 1000 >= maxAge) return true;
    return false;
}

module.exports = {
    LookAheadSpring: LookAheadSpring,
    lookAheadHeadingGcj: lookAheadHeadingGcj,
    lookAheadHeadingEn: lookAheadHeadingEn,
    followFromOrigin: followFromOrigin,
    needsRebuild: needsRebuild,
};
