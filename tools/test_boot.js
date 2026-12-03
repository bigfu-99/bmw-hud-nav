'use strict';
process.env.BMW_HUD_NAV_NO_AUTO_START = '1';
/**
 * Stub-oap-sdk boot test: initialized() is always called, HUD starts after
 * it, a tile click opens ST_OnlineApps_HudNav, and a ROOT_APP stack object
 * does not immediately hide the page.
 */
var fs = require('fs');
var path = require('path');
var os = require('os');
var EventEmitter = require('events');
var assert = require('assert');
var Module = require('module');

var ENTRY_UUID = 'a5d0c8e1-2f47-4b93-9e16-08c3a7d54b12';
var STATE_NAME = 'ST_OnlineApps_HudNav';
var ALL_NAMES = [
    'hnTitle', 'hnHeadHud', 'hnEnable', 'hnDemo', 'hnCal', 'hnContend', 'hnMode', 'hnLoc',
    'hnHeadPos', 'hnPos', 'hnLeft', 'hnRight', 'hnUp', 'hnDown', 'hnCentre',
    'hnScaleDown', 'hnScaleUp', 'hnHeadStatus', 'hnStatus', 'hnHint',
];

var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-boot-'));
var bootLog = path.join(tmp, 'boot.log');
process.env.BMW_HUD_NAV_BOOT_LOG = bootLog;
process.env.BMW_HUD_NAV_DATA = tmp;
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
    enabled: true,
    phoneListen: true,
    phonePort: 18779,
    locSource: 'phone',
    mode: 'vector-3d'
}, null, 2));

var stubRoot = path.join(tmp, 'node_modules', 'oap-sdk', 'src');
['core', 'logging', 'someip'].forEach(function (d) {
    fs.mkdirSync(path.join(stubRoot, d), { recursive: true });
});

var order = [];
function mark(name) { order.push(name); }

fs.writeFileSync(path.join(stubRoot, 'core', 'OnlineApp.js'), [
    "'use strict';",
    "var EventEmitter = require('events');",
    "class OnlineApp extends EventEmitter {",
    "    constructor() {",
    "        super();",
    "        this.rhmiApplication = null;",
    "        this.startReason = 'ENTRY_POINT';",
    "        this._packageJson = { version: '2.4.9', name: 'bmw_hud_nav' };",
    "        this.appDescription = { application: { entryPoints: [{ uuid: '" + ENTRY_UUID + "', name: 'bmw_hud_nav' }] } };",
    "        this._lastUuid = '" + ENTRY_UUID + "';",
    "        this._initCalls = 0;",
    "        this._activeCalls = 0;",
    "    }",
    "    initialized() { this._initCalls++; return Promise.resolve(); }",
    "    registerActive() { this._activeCalls++; }",
    "    registerInactive() {}",
    "    registerHmiVisible() {}",
    "    unregisterHmiVisible() {}",
    "    getStoragePath() { return process.env.BMW_HUD_NAV_DATA; }",
    "    getVisibilityData() { return { reason: 'ENTRY_POINT', visible: true }; }",
    "    getLastExecutedEntryPointUuid() { return this._lastUuid; }",
    "    getAppId() { return 'bmw_hud_nav'; }",
    "    getEntryPoints() { return this._entryPoints || []; }",
    "}",
    "module.exports = OnlineApp;",
    ""
].join('\n'));

fs.writeFileSync(path.join(stubRoot, 'logging', 'logging.js'), [
    "'use strict';",
    "function getSDKLogger() {",
    "    return {",
    "        info: function () {},",
    "        warn: function () {},",
    "        error: function () {},",
    "        debug: function () {}",
    "    };",
    "}",
    "module.exports = { getSDKLogger: getSDKLogger };",
    ""
].join('\n'));

fs.writeFileSync(path.join(stubRoot, 'someip', 'someipBuilders.js'), [
    "'use strict';",
    "function buildTypedProxy() {",
    "    return { init: function () { return Promise.resolve(this); }, waitUntilAvailable: function () { return Promise.resolve(); } };",
    "}",
    "module.exports = { buildTypedProxy: buildTypedProxy };",
    ""
].join('\n'));
fs.writeFileSync(path.join(tmp, 'node_modules', 'oap-sdk', 'package.json'),
    JSON.stringify({ name: 'oap-sdk', version: '24.10.2', main: 'index.js' }));

// Resolve oap-sdk and ./src from a cwd that has node_modules, while loading
// app sources from the repo. We hook Module._resolveFilename for oap-sdk only
// and chdir is unnecessary if we set NODE_PATH / module paths.
var srcDir = path.join(__dirname, '..', 'src');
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

function Component(name, id) {
    EventEmitter.call(this);
    this._name = name;
    this._id = id;
    this.values = [];
}
require('util').inherits(Component, EventEmitter);
Component.prototype.getId = function () { return this._id; };
Component.prototype.setValue = function () {
    this.values.push([].slice.call(arguments));
    return Promise.resolve();
};
Component.prototype.updateResources = function () { return Promise.resolve(); };

function makeRhmi(opts) {
    opts = opts || {};
    var ee = new EventEmitter();
    var comps = {};
    var id = 10;
    if (!opts.missingState) {
        comps[STATE_NAME] = new Component(STATE_NAME, 1);
    }
    ALL_NAMES.forEach(function (n) {
        if (opts.missingName === n) return;
        comps[n] = new Component(n, id++);
    });
    ee.getByName = function (name) { return comps[name] || null; };
    ee.mapEntryState = function (uuid, state) {
        ee.mapped = { uuid: uuid, state: state };
        return Promise.resolve();
    };
    ee.openEntryState = function (uuid) {
        ee.opened = uuid;
        return Promise.resolve();
    };
    ee._comps = comps;
    return ee;
}

function makeEntry() {
    return {
        getDescription: function () { return { uuid: ENTRY_UUID, name: 'bmw_hud_nav' }; },
        init: function () { return Promise.resolve(); },
        setAvailability: function () { return Promise.resolve(); }
    };
}

var HudNavApp = require(path.join(srcDir, 'hud_nav_app.js'));

function failed(n) { return n + ' failed'; }

function runCase(name, setup, check) {
    return new Promise(function (resolve, reject) {
        var app;
        try { app = setup(); } catch (e) { return reject(new Error(failed(name) + ': construct ' + e)); }
        var origInit = app.initialized.bind(app);
        var origActive = app.registerActive.bind(app);
        var origStartHud = app._startHudSafe.bind(app);
        app.initialized = function () {
            mark(name + ':initialized');
            return origInit();
        };
        app.registerActive = function () {
            mark(name + ':registerActive');
            return origActive();
        };
        app._startHudSafe = function () {
            mark(name + ':hud');
            return origStartHud();
        };
        Promise.resolve().then(function () {
            app.emit('initialized');
        }).then(function () {
            return new Promise(function (r) { setTimeout(r, 250); });
        }).then(function () {
            check(app);
            try { if (app._hud && app._hud.stop) app._hud.stop(); } catch (e) { /* ignore */ }
            try { if (app._uiTimer) clearInterval(app._uiTimer); } catch (e2) { /* ignore */ }
            resolve();
        }).catch(function (err) {
            try { if (app && app._hud && app._hud.stop) app._hud.stop(); } catch (e) { /* ignore */ }
            try { if (app && app._uiTimer) clearInterval(app._uiTimer); } catch (e2) { /* ignore */ }
            reject(new Error(failed(name) + ': ' + (err && err.stack || err)));
        });
    });
}

var tests = [];

tests.push(function () {
    return runCase('happy', function () {
        var app = new HudNavApp();
        app.rhmiApplication = makeRhmi();
        app._entryPoints = [makeEntry()];
        return app;
    }, function (app) {
        assert.strictEqual(app._initCalls, 1, 'initialized once');
        assert.ok(app._calledInitialized, 'flag set');
        assert.ok(app._hud, 'HudController created');
        assert.ok(app._hud.status().started, 'HUD started');
        assert.ok(app._state, 'RHMI state bound');
        assert.strictEqual(app.rhmiApplication.opened, ENTRY_UUID, 'openEntryState on click/start');
        assert.strictEqual(app._visible, true, 'page visible after foreground start');
        var seq = order.filter(function (s) { return s.indexOf('happy:') === 0; });
        var iInit = seq.indexOf('happy:initialized');
        var iHud = seq.indexOf('happy:hud');
        var iAct = seq.indexOf('happy:registerActive');
        assert.ok(iInit >= 0 && iHud > iInit, 'HUD starts after initialized(): ' + seq.join(','));
        assert.ok(iAct >= 0 && iAct < iInit, 'registerActive before initialized(): ' + seq.join(','));
    });
});

tests.push(function () {
    return runCase('missing-rhmi-name', function () {
        var app = new HudNavApp();
        app.rhmiApplication = makeRhmi({ missingName: 'hnHint' });
        app._entryPoints = [makeEntry()];
        return app;
    }, function (app) {
        assert.strictEqual(app._initCalls, 1, 'initialized even if a component is missing');
        assert.ok(app._hud && app._hud.status().started, 'HUD still starts');
        var log = fs.readFileSync(bootLog, 'utf8');
        assert.ok(/RHMI\/entry setup failed/.test(log), 'boot log records RHMI failure');
    });
});

tests.push(function () {
    return runCase('no-entry', function () {
        var app = new HudNavApp();
        app.rhmiApplication = makeRhmi();
        app._entryPoints = [];
        return app;
    }, function (app) {
        assert.strictEqual(app._initCalls, 1, 'initialized even with no entry point');
        var log = fs.readFileSync(bootLog, 'utf8');
        assert.ok(/no entry point handed over/.test(log), 'boot log records missing entry');
    });
});

tests.push(function () {
    return runCase('hud-construct-fail', function () {
        HudNavApp.Controller = function () { throw new Error('boom-construct'); };
        var app = new HudNavApp();
        app.rhmiApplication = makeRhmi();
        app._entryPoints = [makeEntry()];
        return app;
    }, function (app) {
        HudNavApp.Controller = null;
        assert.strictEqual(app._initCalls, 1, 'initialized even if HudController throws');
        assert.strictEqual(app._hud, null, 'no HUD instance');
        var log = fs.readFileSync(bootLog, 'utf8');
        assert.ok(/HudController construct failed/.test(log), 'boot log records construct failure');
    });
});

tests.push(function () {
    return runCase('no-rhmi', function () {
        var app = new HudNavApp();
        app.rhmiApplication = null;
        return app;
    }, function (app) {
        assert.strictEqual(app._initCalls, 1, 'initialized without rhmiApplication');
        assert.ok(app._hud && app._hud.status().started, 'HUD starts without a screen');
    });
});

tests.push(function () {
    return runCase('stack-object', function () {
        var app = new HudNavApp();
        app.rhmiApplication = makeRhmi();
        app._entryPoints = [makeEntry()];
        return app;
    }, function (app) {
        // Simulate a later hide via object stack without ROOT_APP, then show.
        // First, a startup empty object must not hide the already-visible page.
        app.rhmiApplication.emit('applicationStackChanged', {});
        assert.strictEqual(app._visible, true, 'empty stack object does not hide the page');
        app.rhmiApplication.emit('applicationStackChanged', { SOME_OTHER: 1 });
        assert.strictEqual(app._visible, false, 'non-ROOT_APP object hides after we have seen foreground');
        app.rhmiApplication.emit('applicationStackChanged', { ROOT_APP: { type: 'ROOT_APP' } });
        assert.strictEqual(app._visible, true, 'ROOT_APP object shows the page');
        // The old array-shaped walk must not be required, but an array
        // with no ROOT_APP key should hide once we have seen foreground.
        // (Object.keys on ['a'] is ['0'] — no ROOT_APP.)
        app.rhmiApplication.emit('applicationStackChanged', [{ type: 'ROOT_APP' }]);
        assert.strictEqual(app._visible, false, 'array-shaped stack without ROOT_APP key hides (waze semantics)');
        app.rhmiApplication.emit('restoreHmi');
        assert.ok(app._components.hnStatus.values.length >= 1 || app._written.hnStatus, 'restoreHmi repaints');
    });
});

function next(i) {
    if (i >= tests.length) {
        var log = fs.existsSync(bootLog) ? fs.readFileSync(bootLog, 'utf8') : '';
        var lines = log.split('\n').filter(Boolean);
        assert.ok(lines.length > 0, 'boot log written');
        assert.ok(lines.length <= 80, 'boot log capped');
        console.log('test_boot: ' + tests.length + ' cases ok');
        console.log('boot log lines: ' + lines.length + ' at ' + bootLog);
        process.exit(0);
        return;
    }
    tests[i]().then(function () { next(i + 1); }).catch(function (err) {
        console.error(err && err.stack || err);
        process.exit(1);
    });
}

next(0);
