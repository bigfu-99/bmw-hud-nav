'use strict';
/**
 * Proves the entry module constructs itself and calls start() when required,
 * matching robertn_waze_cluster / robertn_store. Official runner.js only
 * require()s the bundle.
 */
var fs = require('fs');
var path = require('path');
var os = require('os');
var assert = require('assert');
var Module = require('module');
var EventEmitter = require('events');

delete process.env.BMW_HUD_NAV_NO_AUTO_START;

var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-autostart-'));
process.env.BMW_HUD_NAV_BOOT_LOG = path.join(tmp, 'boot.log');
process.env.BMW_HUD_NAV_DATA = tmp;
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
    enabled: false,
    phoneListen: false,
    locSource: 'phone'
}));

var stubRoot = path.join(tmp, 'node_modules', 'oap-sdk', 'src');
['core', 'logging', 'someip'].forEach(function (d) {
    fs.mkdirSync(path.join(stubRoot, d), { recursive: true });
});

var started = 0;
var constructed = 0;

fs.writeFileSync(path.join(stubRoot, 'core', 'OnlineApp.js'), [
    "'use strict';",
    "var EventEmitter = require('events');",
    "class OnlineApp extends EventEmitter {",
    "    constructor() {",
    "        super();",
    "        this.rhmiApplication = null;",
    "        this.startReason = 'ENTRY_POINT';",
    "        this._packageJson = { version: '2.4.9', name: 'bmw_hud_nav' };",
    "        global.__hudNavConstructed = (global.__hudNavConstructed || 0) + 1;",
    "    }",
    "    start() {",
    "        var self = this;",
    "        global.__hudNavStarted = (global.__hudNavStarted || 0) + 1;",
    "        return Promise.resolve().then(function () { self.emit('initialized'); });",
    "    }",
    "    initialized() { global.__hudNavInitialized = (global.__hudNavInitialized || 0) + 1; return Promise.resolve(); }",
    "    registerActive() {}",
    "    registerInactive() {}",
    "    getStoragePath() { return process.env.BMW_HUD_NAV_DATA; }",
    "    getVisibilityData() { return { reason: 'ENTRY_POINT', visible: true }; }",
    "    getLastExecutedEntryPointUuid() { return null; }",
    "    getAppId() { return 'bmw_hud_nav'; }",
    "    getEntryPoints() { return []; }",
    "}",
    "module.exports = OnlineApp;",
    ""
].join('\n'));

fs.writeFileSync(path.join(stubRoot, 'logging', 'logging.js'),
    "'use strict';\nmodule.exports = { getSDKLogger: function () { return { info: function () {}, warn: function () {}, error: function () {}, debug: function () {} }; } };\n");
fs.writeFileSync(path.join(stubRoot, 'someip', 'someipBuilders.js'),
    "'use strict';\nmodule.exports = { buildTypedProxy: function () { return { init: function () { return Promise.resolve(this); } }; } };\n");
fs.writeFileSync(path.join(tmp, 'node_modules', 'oap-sdk', 'package.json'),
    JSON.stringify({ name: 'oap-sdk', version: '24.10.2' }));

var origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
    if (request.indexOf('oap-sdk') === 0) {
        var rest = request === 'oap-sdk' ? '' : request.slice('oap-sdk'.length);
        var mapped = path.join(tmp, 'node_modules', 'oap-sdk') + rest;
        if (!/\.js$/.test(mapped) && fs.existsSync(mapped + '.js')) mapped += '.js';
        return mapped;
    }
    return origResolve.call(this, request, parent, isMain, options);
};

global.__hudNavConstructed = 0;
global.__hudNavStarted = 0;
global.__hudNavInitialized = 0;

var HudNavApp = require(path.join(__dirname, '..', 'src', 'hud_nav_app.js'));
assert.strictEqual(typeof HudNavApp, 'function', 'module still exports the class');

setTimeout(function () {
    try {
        assert.ok(global.__hudNavConstructed >= 1, 'entry constructed HudNavApp on require, got ' + global.__hudNavConstructed);
        assert.ok(global.__hudNavStarted >= 1, 'entry called start() on require, got ' + global.__hudNavStarted);
        assert.ok(global.__hudNavInitialized >= 1, 'initialized() ran after start(), got ' + global.__hudNavInitialized);
        var log = fs.readFileSync(process.env.BMW_HUD_NAV_BOOT_LOG, 'utf8');
        assert.ok(/initialized\(\)/.test(log) || /no RhmiApplication/.test(log), 'boot log has start trace');
        console.log('test_autostart: ok (constructed=' + global.__hudNavConstructed +
            ' start=' + global.__hudNavStarted + ' initialized=' + global.__hudNavInitialized + ')');
        process.exit(0);
    } catch (e) {
        console.error(e && e.stack || e);
        process.exit(1);
    }
}, 400);
