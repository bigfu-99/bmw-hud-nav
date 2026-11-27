'use strict';
/**
 * Unit tests for native SOME/IP GPS decode + Auto (Car GPS → Phone) selection.
 */
var path = require('path');
var CarGps = require('../src/car_gps_stub.js');
var Location = require('../src/location.js');
var coords = require('../src/coords.js');
var settings = require('../src/settings.js');

var failed = 0;
function ok(cond, msg) {
    if (cond) console.log('  ok  ' + msg);
    else { console.error('  FAIL  ' + msg); failed++; }
}
function close(a, b, eps, msg) {
    ok(Math.abs(a - b) <= (eps != null ? eps : 1e-4), msg + ' (' + a + ' vs ' + b + ')');
}

function mockSignals() {
    var handlers = {};
    var watched = null;
    return {
        watched: function () { return watched; },
        handlers: function () { return handlers; },
        emit: function (field, value) {
            if (typeof handlers[field] === 'function') handlers[field](value);
        },
        watch: function (iface, inst, h) {
            watched = { iface: iface, inst: inst, fields: Object.keys(h || {}) };
            handlers = h || {};
            return { shutdown: function () { handlers = {}; }, available: true, error: null };
        },
    };
}

var HANGZHOU_WGS = { lat: 30.2741, lon: 120.1551, heading: 45 };
/* Nested/raw sample used across tests. */
var RAW_OK = {
    fixType: 3,
    heading: 90,
    position: { latitude: 30.2741, longitude: 120.1551, coordinatesValid: true },
};

console.log('config');
var cfg = CarGps.loadConfig();
ok(cfg.interfaceName === 'de.bmw.infotainment.navigation.positioning.Positioning', 'interfaceName');
ok(cfg.instance === 'Main_Instance', 'instance');
ok(cfg.field === 'currentLocation', 'primary field');
ok(cfg.backupField === 'rawPositionData', 'backup field');
ok(cfg.crs === 'WGS-84', 'crs WGS-84');
var real = new CarGps.CarGpsStub({ log: { info: function () {}, warn: function () {} } });
ok(real.isConfigured(), 'shipped car_gps.json is configured');
var empty = new CarGps.CarGpsStub({
    log: { info: function () {}, warn: function () {} },
    file: path.join(__dirname, 'no-such-car-gps.json'),
    config: { interfaceName: '', instance: '', field: '', backupField: '' },
});
ok(!empty.isConfigured(), 'empty override is not configured');
ok(empty.status().error === 'not configured', 'empty status.error');

console.log('decode currentLocation flat');
var flat = CarGps.decodeCurrentLocation({
    latitude: HANGZHOU_WGS.lat,
    longitude: HANGZHOU_WGS.lon,
    coordinatesValid: true,
    heading: 405, /* should wrap to 45 */
    status: 1,
});
ok(flat.ok, 'flat ok');
close(flat.lat, HANGZHOU_WGS.lat, 1e-8, 'flat lat');
close(flat.lon, HANGZHOU_WGS.lon, 1e-8, 'flat lon');
close(flat.heading, 45, 1e-9, 'heading wrapped to [0,360)');
ok(flat.sourceField === 'currentLocation', 'flat sourceField');
ok(flat.unit === 'degrees', 'flat unit degrees');

console.log('decode currentLocation nested');
var nested = CarGps.decodeCurrentLocation({
    heading: 10,
    status: 'ON_ROAD',
    coordinate: { latitude: 30.2741, longitude: 120.1551, coordinatesValid: true },
});
ok(nested.ok, 'nested coordinate ok');
ok(nested.nest === 'coordinate', 'nested from coordinate');
close(nested.lat, 30.2741, 1e-8, 'nested lat');

var nestedPos = CarGps.decodeCurrentLocation({
    heading: 20,
    position: { latitude: 30.5, longitude: 120.2, coordinatesValid: true },
});
ok(nestedPos.ok && nestedPos.nest === 'position', 'nested position ok');

console.log('invalid filter');
ok(!CarGps.decodeCurrentLocation({ latitude: 30, longitude: 120, coordinatesValid: false }).ok, 'valid=false dropped');
ok(CarGps.decodeCurrentLocation({ latitude: 30, longitude: 120, coordinatesValid: false }).reason.indexOf('coordinatesValid') >= 0, 'valid=false reason');
ok(!CarGps.decodeCurrentLocation({ latitude: 0, longitude: 0, coordinatesValid: true }).ok, '0,0 dropped');
ok(!CarGps.decodeCurrentLocation({ latitude: 200, longitude: 400 }).ok, 'out of range dropped');
ok(!CarGps.decodeCurrentLocation(null).ok, 'null dropped');
ok(!CarGps.decodeCurrentLocation({ heading: 90 }).ok, 'missing coords dropped');

console.log('radians + scaled integers');
var rad = CarGps.coerceWgs84(30.2741 * Math.PI / 180, 120.1551 * Math.PI / 180);
ok(rad && rad.unit === 'radians', 'radians detected for China');
close(rad.lat, 30.2741, 1e-6, 'radians lat');
close(rad.lon, 120.1551, 1e-6, 'radians lon');
var scaled = CarGps.coerceWgs84(30.2741 * 1e7, 120.1551 * 1e7);
ok(scaled && scaled.unit.indexOf('scaled') === 0, '1e7 scale detected');
close(scaled.lat, 30.2741, 1e-6, 'scaled lat');
var degKeep = CarGps.coerceWgs84(30.2741, 120.1551);
ok(degKeep.unit === 'degrees', 'plain degrees stay degrees');

console.log('decode rawPositionData');
var rawOk = CarGps.decodeRawPosition(RAW_OK);
ok(rawOk.ok, 'raw 3D fix ok');
ok(rawOk.sourceField === 'rawPositionData', 'raw sourceField');
close(rawOk.lat, 30.2741, 1e-8, 'raw lat');
close(rawOk.heading, 90, 1e-9, 'raw heading');
ok(rawOk.fixType === 3, 'raw fixType 3');
var rawNo = CarGps.decodeRawPosition({
    fixType: 'NO_FIX',
    heading: 0,
    position: { latitude: 30.2, longitude: 120.1, coordinatesValid: false },
});
ok(!rawNo.ok && rawNo.reason === 'no-fix', 'NO_FIX dropped');

console.log('WGS-84 → GCJ-02');
var gcj = coords.toGcj(HANGZHOU_WGS.lat, HANGZHOU_WGS.lon, 'WGS-84');
ok(Math.abs(gcj.lat - HANGZHOU_WGS.lat) > 1e-5 || Math.abs(gcj.lon - HANGZHOU_WGS.lon) > 1e-5, 'China offset applied');
/* Rough Hangzhou GCJ is a few hundred metres east/north of WGS. */
ok(gcj.lon > HANGZHOU_WGS.lon && Math.abs(gcj.lat - HANGZHOU_WGS.lat) + Math.abs(gcj.lon - HANGZHOU_WGS.lon) > 0.003, 'GCJ offset is east and on the order of hundreds of metres');

console.log('SOME/IP watch + backup switch');
var sig = mockSignals();
var poses = [];
var stub = new CarGps.CarGpsStub({
    log: { info: function () {}, warn: function () {} },
    signals: sig,
    onPose: function (p) { poses.push(p); },
});
ok(stub.isConfigured(), 'stub configured');
stub.start();
ok(stub.status().started, 'started');
ok(sig.watched().iface === 'de.bmw.infotainment.navigation.positioning.Positioning', 'watched iface');
ok(sig.watched().inst === 'Main_Instance', 'watched instance');
ok(sig.watched().fields.indexOf('currentLocation') >= 0, 'subscribed currentLocation');
ok(sig.watched().fields.indexOf('rawPositionData') >= 0, 'subscribed rawPositionData');

sig.emit('currentLocation', {
    latitude: 30.2741,
    longitude: 120.1551,
    coordinatesValid: true,
    heading: 30,
    status: 1,
});
ok(poses.length === 1, 'primary emitted a pose');
ok(poses[0].source === 'car' && poses[0].crs === 'WGS-84', 'pose tagged car / WGS-84');
close(poses[0].lat, 30.2741, 1e-8, 'emitted lat');
ok(stub.status().source === 'currentLocation', 'status.source currentLocation');
ok(stub.status().rawLat === 30.2741, 'status.rawLat');
ok(stub.status().rawLon === 120.1551, 'status.rawLon');
ok(stub.status().heading === 30, 'status.heading');
ok(stub.status().lastUpdateMs > 0, 'status.lastUpdateMs');
ok(!stub.status().error, 'status.error empty after fix');

/* Backup arrives while primary is still fresh — must not take over. */
sig.emit('rawPositionData', RAW_OK);
ok(stub.status().source === 'currentLocation', 'fresh primary keeps backup in reserve');
ok(poses.length === 1, 'no extra pose from reserved backup');

/* Invalid primary, then backup should take over. */
sig.emit('currentLocation', { latitude: 30, longitude: 120, coordinatesValid: false });
/* Primary is still fresh for stalePrimaryMs (2s), so backup may wait.
   Force the primary age by clearing _lastPrimaryAt. */
stub._lastPrimaryAt = Date.now() - 3000;
sig.emit('currentLocation', { latitude: 31, longitude: 121, coordinatesValid: false });
ok(poses.length >= 2, 'backup emitted after invalid/stale primary');
ok(stub.status().source === 'rawPositionData', 'status.source switched to rawPositionData');
close(poses[poses.length - 1].heading, 90, 1e-9, 'backup heading used');

/* Speed from successive frames */
var t0 = Date.now();
stub._prevForSpeed = { lat: 30.2741, lon: 120.1551, ts: t0 - 1000, heading: 90 };
var d2 = CarGps.decodeCurrentLocation({
    latitude: 30.2741,
    longitude: 120.1551 + 0.0003, /* ~29 m east */
    coordinatesValid: true,
    heading: 90,
});
ok(d2.ok, 'second frame ok');
var spd = CarGps.estimateSpeed(stub._prevForSpeed, { lat: d2.lat, lon: d2.lon, ts: t0 });
ok(spd != null && spd > 15 && spd < 50, 'estimated speed in m/s range (~29 m in 1s), got ' + spd);

console.log('Auto (Car GPS → Phone) selection');
var loc = new Location.LocationProvider({ source: 'auto' });
ok(loc.source() === 'auto', 'source auto');
var now = Date.now();
loc.push({ lat: 30.27, lon: 120.15, heading: 80, speed: 10, crs: 'GCJ-02', ts: now }, 'phone');
ok(loc.sample().source === 'phone', 'auto uses phone when car is absent');
ok(loc.activeSource(now) === 'phone', 'activeSource phone');
loc.push({ lat: 30.271, lon: 120.151, heading: 85, speed: 12, crs: 'GCJ-02', ts: now + 100 }, 'car');
ok(loc.sample().source === 'car', 'auto prefers fresh car GPS');
ok(loc.activeSource(now + 100) === 'car', 'activeSource car');
/* Stale car, fresh phone → fall back. */
loc._carSample.ts = now - 4000;
loc.push({ lat: 30.272, lon: 120.152, heading: 88, speed: 8, crs: 'GCJ-02', ts: now + 200 }, 'phone');
ok(loc.sample().source === 'phone', 'auto falls back to phone when car is stale');
/* Fresh car returns and wins again. */
loc.push({ lat: 30.273, lon: 120.153, heading: 90, speed: 11, crs: 'GCJ-02', ts: now + 300 }, 'car');
ok(loc.sample().source === 'car', 'fresh car retakes auto');
/* Manual Phone source ignores car. */
loc.setSource('phone');
loc.push({ lat: 30.28, lon: 120.16, heading: 1, speed: 5, crs: 'GCJ-02', ts: now + 400 }, 'car');
ok(loc.sample().source === 'phone', 'forced Phone source keeps the phone sample');
loc.setSource('car');
ok(loc._pick(now + 400).source === 'car', 'forced Car GPS source uses car');

console.log('settings default Auto');
var s = settings.sanitize({});
ok(s.locSource === 'auto', 'DEFAULTS.locSource is auto');
ok(settings.locLabel('auto', 18777) === '自动（车机优先）', 'locLabel auto');
ok(settings.locLabel('car') === '仅车机 GPS', 'locLabel car');
ok(settings.modeLabel('vector-3d') === '3D 路网', 'modeLabel 3d');
ok(settings.modeLabel('schematic') === '简图', 'modeLabel schematic');
ok(settings.modeLabel('arrow-only') === '仅箭头', 'modeLabel arrow');
var cycled = settings.cycleLocSource(s);
ok(cycled.locSource === 'car', 'cycle auto → car');
cycled = settings.cycleLocSource(cycled);
ok(cycled.locSource === 'phone', 'cycle car → phone');
ok(settings.sanitize({ locSource: 'auto' }).locSource === 'auto', 'sanitize keeps auto');


console.log('wrapped and inherited CurrentLocation shapes');
var wrapped = CarGps.decodeCurrentLocation({
    value: { latitude: 30.2741, longitude: 120.1551, coordinatesValid: true, heading: 45 },
});
ok(wrapped.ok, 'unwrap {value: struct}');
close(wrapped.lat, 30.2741, 1e-8, 'wrapped lat');
close(wrapped.heading, 45, 1e-9, 'wrapped heading');

var inherited = CarGps.decodeCurrentLocation({
    heading: 12,
    status: 1,
    guidableLocation: {
        geoLocation: {
            baseLocation: {
                coordinatesValid: true,
                latitude: 30.2741,
                longitude: 120.1551,
            },
        },
    },
});
ok(inherited.ok, 'inherited GuidableLocation nest ok');
close(inherited.lat, 30.2741, 1e-8, 'inherited lat');
close(inherited.heading, 12, 1e-9, 'inherited heading from sibling field');

var deep = CarGps.decodeCurrentLocation({
    payload: { foo: { latitude: 30.4, longitude: 120.3, coordinatesValid: true } },
});
ok(deep.ok, 'deep unwrap+walk ok');
close(deep.lat, 30.4, 1e-8, 'deep lat');

var headingObj = CarGps.decodeCurrentLocation({
    latitude: 30.1,
    longitude: 120.1,
    coordinatesValid: true,
    heading: { value: 270 },
});
ok(headingObj.ok && headingObj.heading === 270, 'heading {value} unwrapped');

stub.stop();
ok(!stub.status().started, 'stopped');

if (failed) {
    console.error('test_car_gps: ' + failed + ' failed');
    process.exit(1);
}
console.log('test_car_gps: all ok');
