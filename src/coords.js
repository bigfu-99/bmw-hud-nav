'use strict';
/**
 * WGS-84 ↔ GCJ-02 (China encrypted datum) and local metre frames.
 * Out-of-China points are returned unchanged. Conversion is the public
 * geodetic offset used by OpenStreetMap / public GIS tools, not a
 * third-party SDK.
 */

var PI = Math.PI;
var A = 6378245.0;
var EE = 0.00669342162296594323;
var DEG = PI / 180;
var RAD = 180 / PI;

function outOfChina(lat, lon) {
    return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
    var r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0;
    r += (160.0 * Math.sin(y / 12.0 * PI) + 320.0 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0;
    return r;
}

function transformLon(x, y) {
    var r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0;
    r += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0;
    return r;
}

function delta(lat, lon) {
    var dLat = transformLat(lon - 105.0, lat - 35.0);
    var dLon = transformLon(lon - 105.0, lat - 35.0);
    var radLat = lat * DEG;
    var magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
    dLon = (dLon * 180.0) / (A / sqrtMagic * Math.cos(radLat) * PI);
    return { dLat: dLat, dLon: dLon };
}

function wgsToGcj(lat, lon) {
    if (outOfChina(lat, lon)) return { lat: lat, lon: lon };
    var d = delta(lat, lon);
    return { lat: lat + d.dLat, lon: lon + d.dLon };
}

function gcjToWgs(lat, lon) {
    if (outOfChina(lat, lon)) return { lat: lat, lon: lon };
    /* Iterate: WGS + delta(WGS) ≈ GCJ. Two steps is centimetre-level. */
    var wgs = { lat: lat, lon: lon };
    var i;
    for (i = 0; i < 3; i++) {
        var d = delta(wgs.lat, wgs.lon);
        wgs = { lat: lat - d.dLat, lon: lon - d.dLon };
    }
    return wgs;
}

function normalizeCrs(crs) {
    var s = String(crs == null ? '' : crs).toLowerCase().replace(/[\s_\-]/g, '');
    if (s === 'wgs84' || s === 'wgs' || s === 'epsg4326' || s === '4326') return 'WGS-84';
    if (s === 'gcj02' || s === 'gcj' || s === 'mars' || s === 'amap' || s === 'gaode') return 'GCJ-02';
    return 'GCJ-02';
}

/** Convert a point to GCJ-02. Unknown CRS is treated as GCJ-02 (Amap). */
function toGcj(lat, lon, crs) {
    if (normalizeCrs(crs) === 'WGS-84') return wgsToGcj(lat, lon);
    return { lat: lat, lon: lon };
}

function toWgs(lat, lon, crs) {
    if (normalizeCrs(crs) === 'WGS-84') return { lat: lat, lon: lon };
    return gcjToWgs(lat, lon);
}

function metresPerDeg(lat) {
    var cl = Math.cos(lat * DEG);
    return {
        lat: 111132.92 - 559.82 * Math.cos(2 * lat * DEG) + 1.175 * Math.cos(4 * lat * DEG),
        lon: 111412.84 * cl - 93.5 * Math.cos(3 * lat * DEG),
    };
}

function wrapHeading(deg) {
    var h = deg % 360;
    if (h < 0) h += 360;
    return h;
}

/** Shortest signed turn from a to b, in (-180, 180]. */
function headingDelta(a, b) {
    var d = wrapHeading(b) - wrapHeading(a);
    if (d > 180) d -= 360;
    if (d <= -180) d += 360;
    return d;
}

function lerpHeading(a, b, t) {
    return wrapHeading(wrapHeading(a) + headingDelta(a, b) * t);
}

/**
 * Local metre frame around an origin (GCJ-02).
 * x = east, y = up, north = +north. Rotate into a car frame with
 * toCar() / fromCar(): +x right, +y up, -z ahead (cluster-render camera
 * looks down its -z; see PROTOCOL.md).
 */
function localFrame(lat0, lon0) {
    var m = metresPerDeg(lat0);
    return {
        lat0: lat0,
        lon0: lon0,
        mLat: m.lat,
        mLon: m.lon,
        toEastNorth: function (lat, lon) {
            return {
                east: (lon - lon0) * m.lon,
                north: (lat - lat0) * m.lat,
            };
        },
        fromEastNorth: function (east, north) {
            return {
                lat: lat0 + north / m.lat,
                lon: lon0 + east / m.lon,
            };
        },
    };
}

/**
 * headingDeg: 0 = north, 90 = east, clockwise from north (compass).
 * Returns { x, y, z } in the car frame (right, up, -ahead).
 */
function toCar(east, north, headingDeg, up) {
    var h = headingDeg * DEG;
    var sh = Math.sin(h);
    var ch = Math.cos(h);
    var fwd = north * ch + east * sh;
    var right = east * ch - north * sh;
    return { x: right, y: up || 0, z: -fwd };
}

function fromCar(x, z, headingDeg) {
    var h = headingDeg * DEG;
    var sh = Math.sin(h);
    var ch = Math.cos(h);
    var fwd = -z;
    var right = x;
    return {
        east: right * ch + fwd * sh,
        north: fwd * ch - right * sh,
    };
}

function offsetGcj(lat, lon, headingDeg, metres) {
    var m = metresPerDeg(lat);
    var h = headingDeg * DEG;
    var north = metres * Math.cos(h);
    var east = metres * Math.sin(h);
    return { lat: lat + north / m.lat, lon: lon + east / m.lon };
}

function distanceGcj(aLat, aLon, bLat, bLon) {
    var m = metresPerDeg((aLat + bLat) * 0.5);
    var dn = (bLat - aLat) * m.lat;
    var de = (bLon - aLon) * m.lon;
    return Math.sqrt(dn * dn + de * de);
}

function bearingGcj(aLat, aLon, bLat, bLon) {
    var m = metresPerDeg((aLat + bLat) * 0.5);
    var dn = (bLat - aLat) * m.lat;
    var de = (bLon - aLon) * m.lon;
    return wrapHeading(Math.atan2(de, dn) * RAD);
}

function cellKey(lat, lon, cell) {
    var c = cell || 0.01;
    var ilat = Math.floor(lat / c);
    var ilon = Math.floor(lon / c);
    return ilat + '_' + ilon;
}

function parsePolyline(raw) {
    var out = [];
    var i;
    if (raw == null) return out;
    if (typeof raw === 'string') {
        var parts = raw.split(';');
        for (i = 0; i < parts.length; i++) {
            var s = parts[i].replace(/^\s+|\s+$/g, '');
            if (!s) continue;
            var ab = s.split(',');
            if (ab.length < 2) continue;
            var lon = parseFloat(ab[0]);
            var lat = parseFloat(ab[1]);
            if (isFinite(lat) && isFinite(lon)) out.push({ lat: lat, lon: lon });
        }
        return out;
    }
    if (Array.isArray(raw)) {
        for (i = 0; i < raw.length; i++) {
            var p = raw[i];
            if (!p) continue;
            if (Array.isArray(p) && p.length >= 2) {
                var lon2 = parseFloat(p[0]);
                var lat2 = parseFloat(p[1]);
                if (isFinite(lat2) && isFinite(lon2)) out.push({ lat: lat2, lon: lon2 });
            } else if (typeof p.lat === 'number' && typeof p.lon === 'number') {
                out.push({ lat: p.lat, lon: p.lon });
            } else if (typeof p.latitude === 'number' && typeof p.longitude === 'number') {
                out.push({ lat: p.latitude, lon: p.longitude });
            }
        }
    }
    return out;
}


function projectOnGcjPolyline(lat, lon, route) {
    if (!route || route.length < 2) return null;
    var frame = localFrame(lat, lon);
    var best = null;
    var i;
    for (i = 0; i < route.length - 1; i++) {
        var a = frame.toEastNorth(route[i].lat, route[i].lon);
        var b = frame.toEastNorth(route[i + 1].lat, route[i + 1].lon);
        var dx = b.east - a.east, dn = b.north - a.north;
        var l2 = dx * dx + dn * dn;
        var t = l2 < 1e-9 ? 0 : ((0 - a.east) * dx + (0 - a.north) * dn) / l2;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        var e = a.east + t * dx, n = a.north + t * dn;
        var d = Math.sqrt(e * e + n * n);
        if (!best || d < best.d) {
            var g = frame.fromEastNorth(e, n);
            best = {
                lat: g.lat,
                lon: g.lon,
                heading: wrapHeading(Math.atan2(dx, dn) * RAD),
                d: d,
                t: t,
                i: i,
            };
        }
    }
    return best;
}

/**
 * Project a GCJ-02 pose onto a route polyline. If the nearest point is
 * within maxDist metres the returned pose sits on the centreline with
 * heading along the local tangent; otherwise the original pose is
 * copied and marked snapped=false.
 */
function snapPoseToRoute(pose, route, maxDist) {
    if (!pose) return pose;
    var hit = projectOnGcjPolyline(pose.lat, pose.lon, route);
    var out = {
        lat: pose.lat,
        lon: pose.lon,
        heading: pose.heading,
        speed: pose.speed,
        ts: pose.ts,
        source: pose.source,
        crs: pose.crs || 'GCJ-02',
        stale: pose.stale,
        snapped: false,
        snapDist: hit ? hit.d : null,
    };
    if (!hit || hit.d > (maxDist == null ? 25 : maxDist)) return out;
    out.lat = hit.lat;
    out.lon = hit.lon;
    out.heading = hit.heading;
    out.snapped = true;
    out.snapDist = hit.d;
    return out;
}

module.exports = {
    wgsToGcj: wgsToGcj,
    gcjToWgs: gcjToWgs,
    toGcj: toGcj,
    toWgs: toWgs,
    normalizeCrs: normalizeCrs,
    metresPerDeg: metresPerDeg,
    wrapHeading: wrapHeading,
    headingDelta: headingDelta,
    lerpHeading: lerpHeading,
    localFrame: localFrame,
    toCar: toCar,
    fromCar: fromCar,
    offsetGcj: offsetGcj,
    distanceGcj: distanceGcj,
    bearingGcj: bearingGcj,
    cellKey: cellKey,
    parsePolyline: parsePolyline,
    outOfChina: outOfChina,
    projectOnGcjPolyline: projectOnGcjPolyline,
    snapPoseToRoute: snapPoseToRoute,
};
