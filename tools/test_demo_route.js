'use strict';
/**
 * Leaving Demo mode must not lock the Hangzhou demo route as a 6-hour
 * manual route, and auto must not keep a leftover demo sample.
 */
var LocationProvider = require('../src/location.js').LocationProvider;
var locMod = require('../src/location.js');
var routeInfer = require('../src/route_infer.js');
var settingsMod = require('../src/settings.js');
var HudController = require('../src/hud.js').HudController;

var failed = 0;
function ok(cond, msg) {
    if (cond) console.log('  ok  ' + msg);
    else { failed++; console.log('  FAIL  ' + msg); }
}

var pts = [
    { lat: 30.2640, lon: 120.1690 },
    { lat: 30.2660, lon: 120.1690 },
    { lat: 30.2680, lon: 120.1710 },
];

console.log('demo-* names are tagged demo even without meta.source');
var loc = new LocationProvider();
loc.setSource('demo');
loc.setRoute(pts, 'demo-hangzhou', 'GCJ-02');
ok(loc.routeSource() === 'demo', 'demo-hangzhou without meta is source=demo (got ' + loc.routeSource() + ')');
ok(!loc.isManualRoute(Date.now(), 6 * 3600 * 1000), 'demo-hangzhou is not a manual 6h lock');
ok(!routeInfer.isFreshManual(loc, Date.now(), 6 * 3600 * 1000), 'isFreshManual is false for demo-hangzhou');

loc.setRoute(pts, 'demo-main', 'GCJ-02');
ok(loc.routeSource() === 'demo', 'demo-main is still source=demo');

loc.setRoute(pts, 'demo-hangzhou', 'GCJ-02', { source: 'demo' });
ok(loc.routeSource() === 'demo', 'explicit { source: "demo" } sticks');
ok(locMod.isDemoRouteName('demo-hangzhou') && locMod.isDemoRouteName('demo-main'), 'isDemoRouteName covers demo-*');
ok(!locMod.isDemoRouteName('user-route') && !locMod.isDemoRouteName(''), 'non-demo names are rejected');

console.log('leaving demo restores real / CarPlay inference');
loc.setSource('auto');
loc.clearRoute();
ok(loc.route().length === 0, 'demo route is cleared');
ok(!loc.isManualRoute(Date.now(), 6 * 3600 * 1000), 'no manual lock after clear');
ok(!routeInfer.isFreshManual(loc, Date.now()), 'isFreshManual false after leaving demo');

console.log('auto does not fall back to a leftover demo sample');
loc = new LocationProvider();
loc.setSource('demo');
loc.push({ lat: 30.264, lon: 120.169, heading: 90, speed: 12, crs: 'GCJ-02', ts: Date.now() }, 'demo');
ok(loc._demoSample, 'demo sample stored');
loc.setSource('auto');
ok(!loc._demoSample, 'demo sample dropped on setSource(auto)');
ok(!loc._sample, 'current sample is not a leftover demo pose');
var picked = loc._pick(Date.now());
ok(!picked, 'auto _pick returns null without car/phone (got ' + (picked && picked.source) + ')');

loc.push({ lat: 30.270, lon: 120.180, heading: 10, speed: 8, crs: 'GCJ-02', ts: Date.now() }, 'phone');
var autoPick = loc._pick(Date.now());
ok(autoPick && autoPick.source === 'phone', 'auto then uses a real phone/CarPlay fix');

console.log('HudController setSettings uses wanted source and restores tau');
var settings = {};
var k;
for (k in settingsMod.DEFAULTS) {
    if (Object.prototype.hasOwnProperty.call(settingsMod.DEFAULTS, k)) settings[k] = settingsMod.DEFAULTS[k];
}
settings.demo = false;
settings.locSource = 'auto';
var hud = new HudController({ settings: settings });
ok(hud._location.source() === 'auto', 'ctor without demo stays auto (got ' + hud._location.source() + ')');
ok(!hud._location.route() || !hud._location.route().length, 'ctor does not install a demo route when demo is off');
ok(Math.abs(hud._location.smoothing() - locMod.SMOOTH_TAU) < 1e-9,
    'ctor tau is SMOOTH_TAU=' + locMod.SMOOTH_TAU + ' (got ' + hud._location.smoothing() + ')');

settings.demo = true;
hud.setSettings(settings);
ok(hud._wantedLocSource() === 'demo', 'wanted source is demo when the toggle is on');
ok(hud._location.source() === 'demo', 'setSettings(demo) switches the provider');
ok(hud._location.routeSource() === 'demo', 'live/synthetic demo route is tagged source=demo');
ok(hud._location.routeName().indexOf('demo-') === 0, 'demo route name starts with demo-');
ok(!hud._location.isManualRoute(Date.now()), 'open demo does not create a manual lock');
ok(Math.abs(hud._location.smoothing() - 0.045) < 1e-9, 'demo uses tighter smoothing 0.045');

settings.demo = false;
settings.locSource = 'auto';
hud.setSettings(settings);
ok(hud._wantedLocSource() === 'auto', 'leaving demo returns wanted=auto');
ok(hud._location.source() === 'auto', 'provider source is auto again');
ok(!hud._location.route() || !hud._location.route().length, 'demo route cleared on the way out');
ok(!hud._location.isManualRoute(Date.now(), 6 * 3600 * 1000), 'no 6h manual lock after leaving demo');
ok(!routeInfer.isFreshManual(hud._location, Date.now(), 6 * 3600 * 1000), 'inference can resume from car / CarPlay');
ok(Math.abs(hud._location.smoothing() - 0.065) < 1e-9,
    'leaving demo restores tau 0.065 (got ' + hud._location.smoothing() + ')');

if (failed) {
    console.error('test_demo_route: ' + failed + ' failed');
    process.exit(1);
}
console.log('test_demo_route: all ok');
