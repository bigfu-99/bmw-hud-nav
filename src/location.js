'use strict';
/**
 * Pluggable location source. Every provider yields a GCJ-02 pose
 * { lat, lon, heading, speed, ts, source }. 20 Hz tick interpolates
 * sparse (1–5 Hz) samples, including 0/360 heading wrap, so the 3D
 * camera can move smoothly between 1 Hz mesh rebuilds.
 */
var coords = require('./coords.js');
var schematic = require('./schematic.js');

var TICK_HZ = 20;
var STALE_MS = 3000;
var COAST_MS = 2000;
var SMOOTH_TAU = 0.065;

function isDemoRouteName(name) {
    return typeof name === 'string' && name.indexOf('demo-') === 0;
}

function copyPose(p) {
    if (!p) return null;
    return {
        lat: p.lat,
        lon: p.lon,
        heading: coords.wrapHeading(p.heading == null ? 0 : p.heading),
        speed: p.speed == null || !isFinite(p.speed) ? 0 : p.speed,
        ts: p.ts || Date.now(),
        source: p.source || 'phone',
        crs: 'GCJ-02',
        stale: !!p.stale,
    };
}

function normalizeIncoming(raw, fallbackSource) {
    if (!raw || typeof raw !== 'object') return null;
    var lat = raw.lat != null ? Number(raw.lat) : Number(raw.latitude);
    var lon = raw.lon != null ? Number(raw.lon) : Number(raw.longitude);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    var gcj = coords.toGcj(lat, lon, raw.crs);
    var heading = raw.heading;
    if (heading == null) heading = raw.course;
    if (heading == null) heading = raw.bearing;
    heading = heading == null || !isFinite(Number(heading)) ? null : coords.wrapHeading(Number(heading));
    var speed = raw.speed;
    if (speed == null) speed = raw.speedKmh != null ? Number(raw.speedKmh) / 3.6 : null;
    if (speed != null) speed = Number(speed);
    if (!isFinite(speed)) speed = 0;
    /* If the caller sent km/h by mistake (> 80 m/s ≈ 288 km/h), scale down. */
    if (speed > 80) speed = speed / 3.6;
    return {
        lat: gcj.lat,
        lon: gcj.lon,
        heading: heading,
        speed: speed,
        ts: raw.ts ? Number(raw.ts) : Date.now(),
        source: raw.source || fallbackSource || 'phone',
        crs: 'GCJ-02',
    };
}

function LocationProvider(opts) {
    opts = opts || {};
    this._log = opts.log || { info: function () {}, warn: function () {}, error: function () {} };
    this._source = opts.source || 'phone';
    this._sample = null;
    this._smooth = null;
    this._carSample = null;
    this._phoneSample = null;
    this._demoSample = null;
    this._lastTick = 0;
    this._route = [];
    this._routeName = '';
    this._routeTs = 0;
    this._onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
    this._tau = opts.tau > 0 ? opts.tau : SMOOTH_TAU;
}

LocationProvider.prototype.setSmoothing = function (tau) {
    if (tau > 0.02) this._tau = tau;
    else this._tau = 0.02;
    return this._tau;
};

LocationProvider.prototype.smoothing = function () {
    return this._tau || SMOOTH_TAU;
};


LocationProvider.prototype.setSource = function (name) {
    var next = this._source;
    if (name === 'car' || name === 'demo' || name === 'phone' || name === 'auto') next = name;
    if (this._source === 'demo' && next !== 'demo') {
        this._demoSample = null;
        if (this._sample && this._sample.source === 'demo') this._sample = null;
        if (this._smooth && this._smooth.source === 'demo') this._smooth = null;
    }
    this._source = next;
    return this._source;
};

LocationProvider.prototype.activeSource = function (now) {
    var picked = this._pick(now || Date.now());
    return (picked && picked.source) || this._source;
};

var CAR_FRESH_MS = 2500;
var PHONE_FRESH_MS = 8000;

LocationProvider.prototype._pick = function (now) {
    now = now || Date.now();
    var src = this._source;
    if (src === 'demo') return this._demoSample || this._sample;
    if (src === 'car') return this._carSample || null;
    if (src === 'phone') return this._phoneSample || this._sample;
    /* auto: prefer a fresh native car fix, otherwise a recent phone push. */
    var car = this._carSample;
    var phone = this._phoneSample;
    if (car && (now - car.ts) <= CAR_FRESH_MS) return car;
    if (phone && (now - phone.ts) <= PHONE_FRESH_MS) return phone;
    if (car && phone) return (car.ts >= phone.ts) ? car : phone;
    if (car) return car;
    if (phone) return phone;
    /* Do not fall back to a leftover demo pose after leaving Demo mode. */
    if (this._sample && this._sample.source !== 'demo') return this._sample;
    return null;
};

LocationProvider.prototype.source = function () {
    return this._source;
};

LocationProvider.prototype.push = function (raw, source) {
    var tag = source || (raw && raw.source) || this._source;
    if (tag === 'auto') tag = 'phone';
    var pose = normalizeIncoming(raw, tag);
    if (!pose) return null;
    if (pose.source === 'auto') pose.source = tag;
    var prev = this._sample;
    if (pose.source === 'car') prev = this._carSample || prev;
    else if (pose.source === 'phone') prev = this._phoneSample || prev;
    else if (pose.source === 'demo') prev = this._demoSample || prev;
    if (pose.heading == null && prev) {
        var d = coords.distanceGcj(prev.lat, prev.lon, pose.lat, pose.lon);
        if (d > 1.5) pose.heading = coords.bearingGcj(prev.lat, prev.lon, pose.lat, pose.lon);
        else pose.heading = prev.heading;
    }
    if (pose.heading == null) pose.heading = this._smooth ? this._smooth.heading : 0;
    if (prev && pose.ts < prev.ts - 2000) pose.ts = Date.now();
    if (pose.source === 'car') this._carSample = pose;
    else if (pose.source === 'phone') this._phoneSample = pose;
    else if (pose.source === 'demo') this._demoSample = pose;
    this._sample = this._pick(pose.ts || Date.now()) || pose;
    if (!this._smooth) this._smooth = copyPose(this._sample);
    return pose;
};

LocationProvider.prototype.setRoute = function (pts, name, crs, meta) {
    var list = [];
    var i;
    var raw = Array.isArray(pts) ? pts : coords.parsePolyline(pts);
    for (i = 0; i < raw.length; i++) {
        var p = raw[i];
        var g = coords.toGcj(p.lat, p.lon, crs || p.crs);
        list.push({ lat: g.lat, lon: g.lon });
    }
    if (list.length >= 3) {
        list = schematic.beautifyGcj(list, list[0].lat, list[0].lon, { simplify: 3, radius: 26, spacing: 4, minAngle: 6 });
    }
    this._route = list;
    this._routeName = name || this._routeName || '';
    this._routeTs = Date.now();
    if (meta && meta.source) this._routeSource = meta.source;
    else if (isDemoRouteName(name)) this._routeSource = 'demo';
    else this._routeSource = 'manual';
    return list.length;
};

LocationProvider.prototype.route = function () {
    return this._route;
};

LocationProvider.prototype.routeName = function () {
    return this._routeName;
};

LocationProvider.prototype.clearRoute = function () {
    this._route = [];
    this._routeName = '';
    this._routeTs = 0;
    this._routeSource = '';
};

LocationProvider.prototype.routeTs = function () {
    return this._routeTs || 0;
};

LocationProvider.prototype.routeSource = function () {
    return this._routeSource || '';
};

LocationProvider.prototype.isManualRoute = function (now, maxAgeMs) {
    if (this._routeSource !== 'manual') return false;
    if (!this._route || !this._route.length) return false;
    var age = (now || Date.now()) - (this._routeTs || 0);
    var maxAge = maxAgeMs != null ? maxAgeMs : 6 * 3600 * 1000;
    return age >= 0 && age < maxAge;
};

LocationProvider.prototype.sample = function () {
    return this._sample ? copyPose(this._sample) : null;
};

LocationProvider.prototype.pose = function () {
    return this._smooth ? copyPose(this._smooth) : null;
};

LocationProvider.prototype.tick = function (now) {
    now = now || Date.now();
    var dt = this._lastTick ? (now - this._lastTick) / 1000 : 1 / TICK_HZ;
    this._lastTick = now;
    if (dt < 0) dt = 0;
    if (dt > 0.25) dt = 0.25;
    var picked = this._pick(now);
    if (picked) this._sample = picked;
    var sample = this._sample;
    if (!sample) return null;
    var age = now - sample.ts;
    var stale = age > STALE_MS;
    var coast = Math.min(Math.max(age, 0), COAST_MS) / 1000;
    var predicted = {
        lat: sample.lat,
        lon: sample.lon,
        heading: sample.heading,
        speed: sample.speed,
        ts: now,
        source: sample.source,
        crs: 'GCJ-02',
        stale: stale,
    };
    if (sample.speed > 0.3 && sample.heading != null && coast > 0 && !stale) {
        var moved = coords.offsetGcj(sample.lat, sample.lon, sample.heading, sample.speed * coast);
        predicted.lat = moved.lat;
        predicted.lon = moved.lon;
    }
    if (!this._smooth) {
        this._smooth = copyPose(predicted);
        return this.pose();
    }
    var tau = this._tau || SMOOTH_TAU;
    var a = 1 - Math.exp(-dt / tau);
    if (a > 1) a = 1;
    if (stale) a *= 0.25;
    var s = this._smooth;
    var dist = coords.distanceGcj(s.lat, s.lon, predicted.lat, predicted.lon);
    /* Teleport if the fix jumped more than 80 m (new session / GPS lock). */
    if (dist > 80) {
        this._smooth = copyPose(predicted);
        return this.pose();
    }
    var mid = coords.bearingGcj(s.lat, s.lon, predicted.lat, predicted.lon);
    var step = dist * a;
    if (step > 0) {
        var n = coords.offsetGcj(s.lat, s.lon, mid, step);
        s.lat = n.lat;
        s.lon = n.lon;
    }
    s.heading = coords.lerpHeading(s.heading, predicted.heading, a);
    s.speed = s.speed + (predicted.speed - s.speed) * a;
    s.ts = now;
    s.source = predicted.source;
    s.stale = stale;
    s.crs = 'GCJ-02';
    return this.pose();
};

LocationProvider.prototype.status = function () {
    var p = this._smooth;
    var s = this._sample;
    return {
        source: this._source,
        activeSource: (s && s.source) || this._source,
        hasFix: !!s,
        stale: !!(p && p.stale),
        pose: p ? copyPose(p) : null,
        sampleAgeMs: s ? Date.now() - s.ts : null,
        routePoints: this._route.length,
        routeName: this._routeName,
    };
};

LocationProvider.prototype.reset = function () {
    this._sample = null;
    this._smooth = null;
    this._carSample = null;
    this._phoneSample = null;
    this._demoSample = null;
    this._lastTick = 0;
};

module.exports = {
    LocationProvider: LocationProvider,
    normalizeIncoming: normalizeIncoming,
    isDemoRouteName: isDemoRouteName,
    TICK_HZ: TICK_HZ,
    SMOOTH_TAU: SMOOTH_TAU,
};
