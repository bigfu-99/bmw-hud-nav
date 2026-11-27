'use strict';
/**
 * Native iDrive 7 SOME/IP GPS.
 *
 * Subscribes through the same `signals.watch(interface, instance, handlers)`
 * adapter that `src/guidance.js` uses for GuidanceEventList: the adapter
 * builds a typed proxy, waits until it is available, then for each field
 * calls `.subscribe(cb)` and an initial `.getValue()`.
 *
 * Primary: Positioning.currentLocation on Main_Instance
 *   (WGS-84 Double latitude/longitude, Double heading, coordinatesValid).
 * Backup:  Positioning.rawPositionData on the same instance
 *   (fixType + position.Wgs84Coordinate3D). Used automatically when the
 *   primary is missing, invalid, or older than stalePrimaryMs.
 *
 * Inherited structs may arrive flattened or nested under position /
 * coordinate / coordinates / location. Invalid samples are dropped.
 */
var fs = require('fs');
var path = require('path');
var coords = require('./coords.js');
var appPaths = require('./app_paths.js');

var DEFAULT_FILE = appPaths.findCarGpsFile() || path.join(__dirname, '..', 'data', 'car_gps.json');
var DEFAULT_STALE_MS = 2000;

var DEFAULTS = {
    interfaceName: '',
    instance: '',
    field: '',
    backupField: '',
    members: { lat: 'latitude', lon: 'longitude', heading: 'heading', speed: 'speed' },
    scales: { lat: 1, lon: 1, heading: 1, speed: 1 },
    offsets: { lat: 0, lon: 0, heading: 0, speed: 0 },
    crs: 'WGS-84',
    stalePrimaryMs: DEFAULT_STALE_MS,
};

var NEST_KEYS = [
    'position', 'coordinate', 'coordinates', 'wgs84', 'geo', 'location', 'base', 'wgs84Coordinate',
    'currentLocation', 'rawPositionData',
    'guidableLocation', 'GuidableLocation',
    'geoLocation', 'GeoLocation',
    'baseLocation', 'BaseLocation',
    'wgs84Coordinate3D', 'Wgs84Coordinate3D',
];

function merge(a, b) {
    var o = {};
    var k;
    a = a || {};
    b = b || {};
    for (k in a) if (Object.prototype.hasOwnProperty.call(a, k)) o[k] = a[k];
    for (k in b) if (Object.prototype.hasOwnProperty.call(b, k)) {
        if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) {
            o[k] = merge(a[k], b[k]);
        } else {
            o[k] = b[k];
        }
    }
    return o;
}

function loadFile(file) {
    try {
        if (!file || !fs.existsSync(file)) return null;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return null;
    }
}

function loadConfig(opts) {
    opts = opts || {};
    var file = opts.file || appPaths.findCarGpsFile() || DEFAULT_FILE;
    var cfg = merge(DEFAULTS, merge(loadFile(file), opts.config));
    cfg._file = file && appPaths.exists(file) ? file : (loadFile(file) ? file : '');
    return cfg;
}

function num(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'object' && v.value != null) v = v.value;
    var n = Number(v);
    return isFinite(n) ? n : null;
}

function boolish(v) {
    if (v === true || v === false) return v;
    if (v == null) return null;
    if (v === 1 || v === '1' || v === 'true') return true;
    if (v === 0 || v === '0' || v === 'false') return false;
    return null;
}

function inChina(lat, lon) {
    return lat >= 15 && lat <= 55 && lon >= 70 && lon <= 140;
}

function wrapHeading(h) {
    if (h == null || h === '') return null;
    h = Number(h);
    if (!isFinite(h)) return null;
    h = h % 360;
    if (h < 0) h += 360;
    return h;
}

/**
 * Detect WGS-84 degrees, radians, or common integer scales (1e5–1e7).
 * Schema says Double degrees; the extra paths are diagnostic only.
 */
function coerceWgs84(rawLat, rawLon) {
    var lat = num(rawLat);
    var lon = num(rawLon);
    if (lat == null || lon == null) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        var scales = [1e7, 1e6, 1e5, 3600000];
        var i;
        for (i = 0; i < scales.length; i++) {
            var slat = lat / scales[i];
            var slon = lon / scales[i];
            /* Scaled integers are huge; reject results that collapse to
               (almost) 0,0 — e.g. raw 200,400 is out of range, not 1e7 µ°. */
            if (Math.abs(slat) <= 90 && Math.abs(slon) <= 180 &&
                (Math.abs(slat) >= 1 || Math.abs(slon) >= 1)) {
                return { lat: slat, lon: slon, unit: 'scaled:' + scales[i] };
            }
        }
        return null;
    }
    if (Math.abs(lat) <= Math.PI / 2 + 1e-6 && Math.abs(lon) <= Math.PI + 1e-6) {
        var dlat = lat * 180 / Math.PI;
        var dlon = lon * 180 / Math.PI;
        if (!inChina(lat, lon) && inChina(dlat, dlon)) {
            return { lat: dlat, lon: dlon, unit: 'radians' };
        }
    }
    return { lat: lat, lon: lon, unit: 'degrees' };
}

function unwrapValue(v, depth) {
    depth = depth || 0;
    if (v == null || typeof v !== 'object' || depth > 5) return v;
    if (v.latitude != null || v.longitude != null || v.lat != null || v.lon != null ||
        v.position != null || v.coordinate != null || v.coordinates != null ||
        v.guidableLocation != null || v.geoLocation != null || v.baseLocation != null) {
        return v;
    }
    var inner = null;
    if (v.value != null && typeof v.value === 'object') inner = v.value;
    else if (v._value != null && typeof v._value === 'object') inner = v._value;
    else if (v.data != null && typeof v.data === 'object' && !Buffer.isBuffer(v.data)) inner = v.data;
    else if (v.payload != null && typeof v.payload === 'object') inner = v.payload;
    if (inner) return unwrapValue(inner, depth + 1);
    return v;
}

function extractLatLon(obj, depth) {
    if (!obj || typeof obj !== 'object' || depth > 8) return null;
    var valid = boolish(obj.coordinatesValid);
    if (valid == null && obj.valid != null) valid = boolish(obj.valid);
    var lat = obj.latitude != null ? obj.latitude : obj.lat;
    var lon = obj.longitude != null ? obj.longitude : obj.lon;
    if (num(lat) != null && num(lon) != null) {
        return { lat: num(lat), lon: num(lon), valid: valid, from: 'direct' };
    }
    var i;
    var nested;
    for (i = 0; i < NEST_KEYS.length; i++) {
        if (obj[NEST_KEYS[i]] && typeof obj[NEST_KEYS[i]] === 'object') {
            nested = extractLatLon(obj[NEST_KEYS[i]], (depth || 0) + 1);
            if (nested) {
                if (nested.valid == null && valid != null) nested.valid = valid;
                if (!nested.from || nested.from === 'direct') nested.from = NEST_KEYS[i];
                return nested;
            }
        }
    }
    /* Deep walk inherited / vendor wrappers not in NEST_KEYS. Skip arrays
       (entrancePointList, bounding boxes) so we do not pick a side door. */
    var keys = Object.keys(obj);
    for (i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (NEST_KEYS.indexOf(k) >= 0) continue;
        var child = obj[k];
        if (!child || typeof child !== 'object' || Array.isArray(child)) continue;
        if (Buffer.isBuffer(child)) continue;
        nested = extractLatLon(child, (depth || 0) + 1);
        if (nested) {
            if (nested.valid == null && valid != null) nested.valid = valid;
            if (!nested.from || nested.from === 'direct') nested.from = k;
            return nested;
        }
    }
    return null;
}

function pickHeading(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var keys = ['heading', 'course', 'bearing', 'yaw'];
    var i;
    for (i = 0; i < keys.length; i++) {
        var n = num(obj[keys[i]]);
        if (n != null) return n;
    }
    for (i = 0; i < NEST_KEYS.length; i++) {
        if (obj[NEST_KEYS[i]] && typeof obj[NEST_KEYS[i]] === 'object') {
            var h = pickHeading(obj[NEST_KEYS[i]]);
            if (h != null) return h;
        }
    }
    return null;
}

function pickSpeed(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var n = num(obj.speed);
    if (n != null) return n;
    if (obj.velocity != null) {
        if (typeof obj.velocity === 'object') {
            n = num(obj.velocity.velocityHorizontal);
            if (n == null) n = num(obj.velocity.speed);
            if (n == null) n = num(obj.velocity.value);
        } else {
            n = num(obj.velocity);
        }
        if (n != null) return n;
    }
    return null;
}

function pickFixType(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var v = obj.fixType;
    if (v == null) return null;
    if (typeof v === 'string') {
        var s = v.toUpperCase();
        if (s === 'NO_FIX' || s === 'NONE') return 0;
        if (s === 'FIX_1D' || s === '1D') return 1;
        if (s === 'FIX_2D' || s === '2D') return 2;
        if (s === 'FIX_3D' || s === '3D') return 3;
        var asNum = num(v);
        return asNum != null ? asNum : null;
    }
    return num(v);
}

function fail(reason, extra) {
    var o = { ok: false, reason: reason };
    var k;
    extra = extra || {};
    for (k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
    return o;
}

function finishDecode(obj, fieldName) {
    var hit = extractLatLon(obj, 0);
    if (!hit) return fail('no-coordinates', { sourceField: fieldName });
    var rawLat = hit.lat;
    var rawLon = hit.lon;
    if (hit.valid === false) {
        return fail('coordinatesValid=false', { rawLat: rawLat, rawLon: rawLon, sourceField: fieldName });
    }
    var coerced = coerceWgs84(rawLat, rawLon);
    if (!coerced) {
        return fail('out-of-range', { rawLat: rawLat, rawLon: rawLon, sourceField: fieldName });
    }
    if (coerced.lat === 0 && coerced.lon === 0) {
        return fail('zero', { rawLat: rawLat, rawLon: rawLon, unit: coerced.unit, sourceField: fieldName });
    }
    if (Math.abs(coerced.lat) > 90 || Math.abs(coerced.lon) > 180) {
        return fail('out-of-range', { rawLat: rawLat, rawLon: rawLon, unit: coerced.unit, sourceField: fieldName });
    }
    var heading = wrapHeading(pickHeading(obj));
    var speed = pickSpeed(obj);
    if (speed != null && speed > 80) speed = speed / 3.6;
    return {
        ok: true,
        reason: '',
        rawLat: rawLat,
        rawLon: rawLon,
        lat: coerced.lat,
        lon: coerced.lon,
        unit: coerced.unit,
        heading: heading,
        speed: speed != null && isFinite(speed) ? speed : null,
        valid: hit.valid !== false,
        sourceField: fieldName,
        nest: hit.from,
        status: obj && (obj.status != null ? obj.status : null),
        fixType: pickFixType(obj),
    };
}

function decodeCurrentLocation(value) {
    value = unwrapValue(value);
    if (value == null || typeof value !== 'object') return fail('empty', { sourceField: 'currentLocation' });
    return finishDecode(value, 'currentLocation');
}

function decodeRawPosition(value) {
    value = unwrapValue(value);
    if (value == null || typeof value !== 'object') return fail('empty', { sourceField: 'rawPositionData' });
    var fix = pickFixType(value);
    if (fix === 0) {
        var hit = extractLatLon(value, 0);
        return fail('no-fix', {
            sourceField: 'rawPositionData',
            fixType: 0,
            rawLat: hit ? hit.lat : null,
            rawLon: hit ? hit.lon : null,
        });
    }
    var d = finishDecode(value, 'rawPositionData');
    d.fixType = fix;
    return d;
}

function estimateSpeed(prev, next) {
    if (!prev || !next) return null;
    var dt = (next.ts - prev.ts) / 1000;
    if (!(dt > 0.15) || dt > 6) return null;
    var a = coords.toGcj(prev.lat, prev.lon, 'WGS-84');
    var b = coords.toGcj(next.lat, next.lon, 'WGS-84');
    var metres = coords.distanceGcj(a.lat, a.lon, b.lat, b.lon);
    var speed = metres / dt;
    if (!isFinite(speed) || speed < 0) return null;
    if (speed > 80) return null;
    return speed;
}

function isConfiguredCfg(cfg) {
    return !!(cfg && cfg.interfaceName && (cfg.field || cfg.backupField));
}

function CarGpsStub(opts) {
    opts = opts || {};
    this._log = opts.log || { info: function () {}, warn: function () {}, error: function () {} };
    this._cfg = loadConfig(opts);
    this._signals = opts.signals || null;
    this._onPose = typeof opts.onPose === 'function' ? opts.onPose : function () {};
    this._watch = null;
    this._watchHandle = null;
    this._started = false;
    this._lastPose = null;
    this._error = '';
    this._sourceField = '';
    this._rawLat = null;
    this._rawLon = null;
    this._heading = null;
    this._unit = '';
    this._fixType = null;
    this._matchStatus = null;
    this._lastUpdateMs = 0;
    this._lastPrimaryAt = 0;
    this._lastBackupAt = 0;
    this._lastBackupDecoded = null;
    this._prevForSpeed = null;
    this._error = this.isConfigured() ? '' : 'not configured';
}

CarGpsStub.prototype.setSignals = function (signals) {
    this._signals = signals || null;
};

CarGpsStub.prototype.isConfigured = function () {
    return isConfiguredCfg(this._cfg);
};

CarGpsStub.prototype._staleMs = function () {
    var n = Number(this._cfg && this._cfg.stalePrimaryMs);
    return n > 200 ? n : DEFAULT_STALE_MS;
};

CarGpsStub.prototype._primaryFresh = function (now) {
    now = now || Date.now();
    return this._sourceField === 'currentLocation' && this._lastPrimaryAt > 0 && (now - this._lastPrimaryAt) <= this._staleMs();
};

CarGpsStub.prototype._logMsg = function (level, msg) {
    try {
        if (this._log && typeof this._log[level] === 'function') this._log[level](msg);
    } catch (e) { /* ignore */ }
};

CarGpsStub.prototype._rememberDiag = function (d) {
    if (!d) return;
    if (d.rawLat != null) this._rawLat = d.rawLat;
    if (d.rawLon != null) this._rawLon = d.rawLon;
    if (d.heading != null) this._heading = d.heading;
    if (d.unit) this._unit = d.unit;
    if (d.fixType != null) this._fixType = d.fixType;
    if (d.status != null) this._matchStatus = d.status;
};

CarGpsStub.prototype._emitDecoded = function (d, now) {
    now = now || Date.now();
    this._rememberDiag(d);
    var heading = d.heading;
    if (heading == null && this._prevForSpeed && this._prevForSpeed.heading != null) {
        var moved = coords.distanceGcj(
            coords.toGcj(this._prevForSpeed.lat, this._prevForSpeed.lon, 'WGS-84').lat,
            coords.toGcj(this._prevForSpeed.lat, this._prevForSpeed.lon, 'WGS-84').lon,
            coords.toGcj(d.lat, d.lon, 'WGS-84').lat,
            coords.toGcj(d.lat, d.lon, 'WGS-84').lon
        );
        if (moved > 1.5) {
            heading = coords.bearingGcj(
                coords.toGcj(this._prevForSpeed.lat, this._prevForSpeed.lon, 'WGS-84').lat,
                coords.toGcj(this._prevForSpeed.lat, this._prevForSpeed.lon, 'WGS-84').lon,
                coords.toGcj(d.lat, d.lon, 'WGS-84').lat,
                coords.toGcj(d.lat, d.lon, 'WGS-84').lon
            );
        } else {
            heading = this._prevForSpeed.heading;
        }
    }
    heading = wrapHeading(heading);
    if (heading == null) heading = this._heading != null ? this._heading : 0;
    this._heading = heading;

    var candidate = { lat: d.lat, lon: d.lon, ts: now, heading: heading };
    var speed = d.speed;
    if (speed == null) speed = estimateSpeed(this._prevForSpeed, candidate);
    if (speed == null && this._lastPose && this._lastPose.speed != null) {
        /* Hold last speed when standing still so look-ahead does not snap to 0. */
        if (this._prevForSpeed) {
            var hold = estimateSpeed(this._prevForSpeed, candidate);
            if (hold == null) speed = this._lastPose.speed > 0.4 ? 0 : this._lastPose.speed;
        }
    }
    if (speed == null) speed = 0;

    var pose = {
        lat: d.lat,
        lon: d.lon,
        heading: heading,
        speed: speed,
        ts: now,
        source: 'car',
        crs: this._cfg.crs || 'WGS-84',
        rawLat: d.rawLat,
        rawLon: d.rawLon,
        sourceField: d.sourceField,
        unit: d.unit,
    };
    this._prevForSpeed = { lat: d.lat, lon: d.lon, ts: now, heading: heading };
    this._lastPose = pose;
    this._sourceField = d.sourceField;
    this._lastUpdateMs = now;
    this._error = '';
    try { this._onPose(pose); } catch (e) { this._logMsg('warn', 'car gps onPose: ' + (e && e.message || e)); }
    return pose;
};

CarGpsStub.prototype._tryBackup = function (why) {
    var now = Date.now();
    if (this._primaryFresh(now)) return null;
    var d = this._lastBackupDecoded;
    if (!d || !d.ok) {
        if (why && !this._lastPose) this._error = why;
        return null;
    }
    if (this._lastBackupAt && (now - this._lastBackupAt) > this._staleMs() * 2) return null;
    return this._emitDecoded(d, now);
};

CarGpsStub.prototype._onPrimary = function (value) {
    var d = decodeCurrentLocation(value);
    this._rememberDiag(d);
    if (d.ok) {
        this._lastPrimaryAt = Date.now();
        this._emitDecoded(d);
    } else {
        this._tryBackup('currentLocation ' + (d.reason || 'invalid'));
    }
};

CarGpsStub.prototype._onBackup = function (value) {
    var d = decodeRawPosition(value);
    this._lastBackupDecoded = d;
    this._rememberDiag(d);
    if (d.ok) this._lastBackupAt = Date.now();
    if (!this._primaryFresh()) {
        if (d.ok) this._emitDecoded(d);
        else if (!this._lastPose) this._error = 'rawPositionData ' + (d.reason || 'invalid');
    }
};

CarGpsStub.prototype.start = function () {
    if (this._started) return;
    if (!this.isConfigured()) {
        this._error = 'not configured';
        this._logMsg('warn', 'car GPS is not configured (need interfaceName + field in data/car_gps.json)');
        return;
    }
    if (!this._signals || typeof this._signals.watch !== 'function') {
        this._error = 'no signals adapter';
        this._logMsg('warn', 'car GPS has no signals adapter; not starting');
        return;
    }
    this._started = true;
    this._error = '';
    var self = this;
    var iface = this._cfg.interfaceName;
    var inst = this._cfg.instance || 'Main_Instance';
    var handlers = {};
    if (this._cfg.field) {
        handlers[this._cfg.field] = function (v) { self._onPrimary(v); };
    }
    if (this._cfg.backupField) {
        handlers[this._cfg.backupField] = function (v) { self._onBackup(v); };
    }
    try {
        var ret = this._signals.watch(iface, inst, handlers);
        this._watch = ret;
        if (ret && typeof ret.then === 'function') {
            ret.then(function (handle) {
                self._watchHandle = handle;
                if (handle && handle.error && handle.available === false && !self._lastPose) {
                    self._error = 'watch failed: ' + (handle.error && handle.error.message || handle.error);
                    self._logMsg('warn', 'car GPS ' + self._error);
                }
            }, function (err) {
                if (!self._lastPose) {
                    self._error = 'watch failed: ' + (err && err.message || err);
                    self._logMsg('warn', 'car GPS ' + self._error);
                }
            });
        } else {
            self._watchHandle = ret;
        }
        this._logMsg('info', 'car GPS watching ' + iface + ' ' + inst +
            ' fields ' + Object.keys(handlers).join(','));
    } catch (e) {
        this._error = 'watch failed: ' + (e && e.message || e);
        this._started = false;
        this._logMsg('warn', 'car GPS watch failed: ' + this._error);
    }
};

CarGpsStub.prototype.stop = function () {
    this._started = false;
    var h = this._watchHandle || this._watch;
    try {
        if (h && typeof h.shutdown === 'function') h.shutdown();
        else if (h && typeof h.stop === 'function') h.stop();
    } catch (e) { /* ignore */ }
    this._watchHandle = null;
    this._watch = null;
};

CarGpsStub.prototype.status = function () {
    var pose = this._lastPose;
    return {
        configured: this.isConfigured(),
        started: this._started,
        lastPose: pose,
        source: this._sourceField || (this.isConfigured() ? (this._cfg.field || '') : ''),
        rawLat: this._rawLat,
        rawLon: this._rawLon,
        heading: this._heading,
        lastUpdateMs: this._lastUpdateMs || 0,
        error: this._error || '',
        unit: this._unit || '',
        fixType: this._fixType,
        status: this._matchStatus,
        interfaceName: this._cfg && this._cfg.interfaceName || '',
        instance: this._cfg && this._cfg.instance || '',
        field: this._cfg && this._cfg.field || '',
        backupField: this._cfg && this._cfg.backupField || '',
        configFile: this._cfg && this._cfg._file || '',
    };
};

CarGpsStub.prototype.config = function () {
    return merge({}, this._cfg);
};

module.exports = {
    CarGpsStub: CarGpsStub,
    DEFAULTS: DEFAULTS,
    DEFAULT_FILE: DEFAULT_FILE,
    loadConfig: loadConfig,
    decodeCurrentLocation: decodeCurrentLocation,
    decodeRawPosition: decodeRawPosition,
    extractLatLon: extractLatLon,
    unwrapValue: unwrapValue,
    coerceWgs84: coerceWgs84,
    wrapHeading: wrapHeading,
    estimateSpeed: estimateSpeed,
    isConfiguredCfg: isConfiguredCfg,
};
