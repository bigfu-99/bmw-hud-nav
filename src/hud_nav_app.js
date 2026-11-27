'use strict';
/**
 * bmw_hud_nav — OAP control panel and HUD renderer for iDrive 7.
 *
 * Opens a compact left-HUD schematic (green route + turn arrow + distance)
 * through cluster-render, and a one-page RHMI settings list on the center
 * display. Stays ACTIVE while the HUD is enabled so leaving the page does
 * not unload the overlay.
 */
var path = require('path');
var OnlineApp = require('oap-sdk/src/core/OnlineApp.js');
var logging = require('oap-sdk/src/logging/logging');
var someipBuilders = require('oap-sdk/src/someip/someipBuilders');
var settings = require('./settings.js');
var guidance = require('./guidance.js');
var signals = require('./signals.js');
var HudController = require('./hud.js').HudController;
var render = require('./render.js');

var logger = logging.getSDKLogger();

var STATE_NAME = 'ST_OnlineApps_HudNav';
var TITLE_NAME = 'hnTitle';
var HEAD_HUD = 'hnHeadHud';
var ENABLE_NAME = 'hnEnable';
var DEMO_NAME = 'hnDemo';
var CAL_NAME = 'hnCal';
var CONTEND_NAME = 'hnContend';
var MODE_NAME = 'hnMode';
var LOC_NAME = 'hnLoc';
var HEAD_POS = 'hnHeadPos';
var POS_NAME = 'hnPos';
var LEFT_NAME = 'hnLeft';
var RIGHT_NAME = 'hnRight';
var UP_NAME = 'hnUp';
var DOWN_NAME = 'hnDown';
var CENTRE_NAME = 'hnCentre';
var SCALE_DOWN = 'hnScaleDown';
var SCALE_UP = 'hnScaleUp';
var HEAD_STATUS = 'hnHeadStatus';
var STATUS_NAME = 'hnStatus';
var HINT_NAME = 'hnHint';

var ALL_NAMES = [
    TITLE_NAME, HEAD_HUD, ENABLE_NAME, DEMO_NAME, CAL_NAME, CONTEND_NAME, MODE_NAME, LOC_NAME,
    HEAD_POS, POS_NAME, LEFT_NAME, RIGHT_NAME, UP_NAME, DOWN_NAME, CENTRE_NAME,
    SCALE_DOWN, SCALE_UP, HEAD_STATUS, STATUS_NAME, HINT_NAME,
];

var PRESS_DEDUPE_MS = 400;
var UI_TICK_MS = 1000;
var FOREGROUND_REASONS = ['ENTRY_POINT', 'LUM', 'BOOKMARK', 'START_WIDGET', 'TRIGGER_HMI', 'SPEECH_COMMAND'];

function isTrue(raw) {
    return raw === true || raw === 'true' || raw === 1 || raw === '1';
}

function oneRow(line, max) {
    var n = max || 90;
    var flat = String(line == null ? '' : line).replace(/\s+/g, ' ');
    return flat.length > n ? flat.slice(0, n - 1) + '…' : flat;
}

class HudNavApp extends OnlineApp {
    constructor() {
        super();
        this._state = null;
        this._components = {};
        this._actionById = {};
        this._lastPress = {};
        this._written = {};
        this._visible = false;
        this._sawForeground = false;
        this._shutdownPromise = null;
        this._initializedFlag = false;
        this._uiTimer = null;
        this._values = settings.DEFAULTS;
        this._guide = null;
        this._hud = null;

        this.on('initialized', function () {
            var self = this;
            this._appInitialized().catch(function (err) {
                logger.error('bmw_hud_nav init failed: ' + (err && err.message || err));
            });
        }.bind(this));
        this.on('shutdown', function (reason) { this._handleShutdown(reason); }.bind(this));
        this.on('error', function (err) {
            logger.warn('OnlineApp error: ' + (err && err.message || err));
        }.bind(this));
        this.on('entryPointExecute', function (uuid) { this._onEntryPointExecute(uuid); }.bind(this));
        this.on('changeVisibility', function (data) {
            if (data && data.visible === false) this._setPageVisible(false);
        }.bind(this));
    }

    _appInitialized() {
        var self = this;
        var loaded = settings.load(this);
        this._values = loaded.values;
        logger.info('bmw_hud_nav v' + ((this._packageJson && this._packageJson.version) || '2.0.0') +
            ' (vector 3D) starting, settings ' + (loaded.file || 'defaults'));

        try {
            this._guide = guidance.start(someipBuilders, logger, {
                wanted: function () { return !!(self._values && self._values.enabled && !self._values.demo); },
            });
        } catch (e) {
            logger.warn('guidance start failed: ' + (e && e.message || e));
            this._guide = null;
        }

        var sigs = null;
        try { sigs = signals.create(someipBuilders, logger); } catch (e) {
            logger.warn('signals create failed: ' + (e && e.message || e));
        }
        this._hud = new HudController({ log: logger, settings: this._values, guidance: this._guide, signals: sigs });
        if (this._values.enabled) {
            try { this._hud.start(); } catch (e) { logger.warn('HUD start: ' + (e && e.message || e)); }
        }

        if (!this.rhmiApplication) {
            logger.info('no RhmiApplication for this start reason; initializing without a screen');
            this._keepAlive();
            return this.initialized();
        }

        var foregroundStart = this._startedForeground();
        return this._setupRhmi()
            .then(function () { return self._registerEntryPoints(); })
            .then(function () {
                if (foregroundStart || (self._values && self._values.enabled)) {
                    self.registerActive();
                }
                return self.initialized();
            })
            .then(function () {
                self._initializedFlag = true;
                self._keepAlive();
                self._startUiTick();
                if (foregroundStart) {
                    self._sawForeground = true;
                    self._setPageVisible(true);
                }
                var lastUuid = self.getLastExecutedEntryPointUuid && self.getLastExecutedEntryPointUuid();
                return lastUuid ? self._onEntryPointExecute(lastUuid) : undefined;
            });
    }

    _startedForeground() {
        var data = this.getVisibilityData && this.getVisibilityData();
        var reason = (data && data.reason) || this.startReason;
        return FOREGROUND_REASONS.indexOf(reason) >= 0;
    }

    _keepAlive() {
        if (this._values && this._values.enabled) {
            try { this.registerActive(); } catch (e) { /* ignore */ }
        }
    }

    _setupRhmi() {
        var self = this;
        var rhmi = this.rhmiApplication;
        this._state = rhmi.getByName(STATE_NAME);
        if (!this._state) {
            return Promise.reject(new Error('uiDescription has no ' + STATE_NAME));
        }
        var missing = [];
        ALL_NAMES.forEach(function (name) {
            self._components[name] = rhmi.getByName(name);
            if (!self._components[name]) missing.push(name);
        });
        if (missing.length) {
            return Promise.reject(new Error('uiDescription lacks ' + missing.join(', ')));
        }

        this._bind(ENABLE_NAME, function () { self._toggle('enabled'); });
        this._bind(DEMO_NAME, function () { self._toggle('demo'); });
        this._bind(CAL_NAME, function () { self._toggle('calibrate'); });
        this._bind(CONTEND_NAME, function () { self._toggle('contend'); });
        this._bind(MODE_NAME, function () { self._cycleMode(); });
        this._bind(LOC_NAME, function () { self._cycleLoc(); });
        this._bind(LEFT_NAME, function () { self._move('left'); });
        this._bind(RIGHT_NAME, function () { self._move('right'); });
        this._bind(UP_NAME, function () { self._move('up'); });
        this._bind(DOWN_NAME, function () { self._move('down'); });
        this._bind(CENTRE_NAME, function () { self._apply(settings.centre(self._values)); });
        this._bind(SCALE_DOWN, function () { self._apply(settings.bumpScale(self._values, -1)); });
        this._bind(SCALE_UP, function () { self._apply(settings.bumpScale(self._values, 1)); });

        rhmi.on('userEvent', function (ev) {
            var entry = ev && ev.eventType === 'ACTION' && self._actionById[Number(ev.sourceId)];
            if (entry) self._press(entry.name, entry.handler);
        });
        rhmi.on('applicationStackChanged', function (stack) {
            try {
                var hasRoot = false;
                if (stack && stack.length) {
                    var i;
                    for (i = 0; i < stack.length; i++) {
                        if (stack[i] && (stack[i].type === 'ROOT_APP' || stack[i] === 'ROOT_APP')) hasRoot = true;
                    }
                }
                if (hasRoot) {
                    self._sawForeground = true;
                    self._setPageVisible(true);
                } else if (self._sawForeground) {
                    self._setPageVisible(false);
                }
            } catch (e) {
                logger.warn('stack change: ' + (e && e.message || e));
            }
        });
        if (this._state.on) {
            this._state.on('visible', function (event) {
                self._setPageVisible(isTrue(event && event.visible));
            });
        }
        return Promise.resolve(this._state.updateResources && this._state.updateResources())
            .then(function () {
                self._paint();
                logger.info('RHMI page ready');
            });
    }

    _bind(name, handler) {
        var comp = this._components[name];
        var id = null;
        try { id = comp.getId(); } catch (e) { id = null; }
        if (id !== null) this._actionById[Number(id)] = { name: name, handler: handler };
        logger.info('BIND OK: ' + name + ' (id ' + id + ')');
        var self = this;
        comp.on('action', function () { self._press(name, handler); });
    }

    _press(name, handler) {
        var now = Date.now();
        if (now - (this._lastPress[name] || 0) < PRESS_DEDUPE_MS) return;
        this._lastPress[name] = now;
        logger.info('BUTTON ACTION ' + name);
        try { handler(); } catch (err) { logger.warn(name + ' failed: ' + (err && err.message || err)); }
    }

    _persist() {
        try {
            var saved = settings.save(this, this._values);
            this._values = saved.values;
        } catch (e) {
            logger.warn('settings save failed: ' + (e && e.message || e));
        }
    }

    _apply(next) {
        this._values = settings.sanitize(next);
        this._persist();
        if (this._hud) this._hud.setSettings(this._values);
        if (this._values.enabled) {
            if (this._hud && !this._hud.status().started) {
                try { this._hud.start(); } catch (e) { logger.warn('HUD start: ' + (e && e.message || e)); }
            }
            this._keepAlive();
        } else if (this._hud) {
            try { this._hud.stop(); } catch (e) { /* ignore */ }
            if (!this._visible) {
                try { this.registerInactive(); } catch (e) { /* ignore */ }
            }
        }
        this._paint();
    }

    _toggle(key) {
        var next = settings.sanitize(this._values);
        next[key] = !next[key];
        this._apply(next);
    }

    _cycleMode() {
        this._apply(settings.cycleMode(this._values));
    }

    _cycleLoc() {
        this._apply(settings.cycleLocSource(this._values));
    }

    _move(dir) {
        this._apply(settings.move(this._values, dir));
    }

    _registerEntryPoints() {
        var self = this;
        var descriptions = (this.appDescription && this.appDescription.application &&
            this.appDescription.application.entryPoints) || [];
        var ours = this.getEntryPoints().find(function (ep) {
            return descriptions.some(function (d) { return d.uuid === ep.getDescription().uuid; });
        });
        if (!ours) return Promise.reject(new Error('no entry point handed over by the manager'));
        var description = ours.getDescription();
        return ours.init()
            .then(function () { return self.rhmiApplication.mapEntryState(description.uuid, self._state); })
            .then(function () { return ours.setAvailability('ENABLED'); })
            .then(function () { logger.info('entry point ' + description.name + ' ENABLED'); });
    }

    _onEntryPointExecute(uuid) {
        if (this._shutdownPromise || !this.rhmiApplication || !uuid) return Promise.resolve();
        this._sawForeground = true;
        this._setPageVisible(true);
        return Promise.resolve(this.rhmiApplication.openEntryState(uuid))
            .catch(function (err) { logger.warn('openEntryState failed: ' + (err && err.message)); });
    }

    _setPageVisible(visible) {
        if (this._shutdownPromise || this._visible === visible) return;
        this._visible = visible;
        logger.info('page ' + (visible ? 'visible' : 'hidden'));
        try {
            if (visible) {
                this.registerActive();
                if (this.registerHmiVisible) this.registerHmiVisible();
                this._paint();
            } else {
                if (this.unregisterHmiVisible) this.unregisterHmiVisible();
                // Stay ACTIVE while the HUD is still drawing so the manager
                // does not unload the process when the settings page closes.
                if (!(this._values && this._values.enabled)) {
                    if (this.registerInactive) this.registerInactive();
                }
            }
        } catch (e) {
            logger.warn('visibility report: ' + (e && e.message || e));
        }
    }

    _write(name, text) {
        if (this._written[name] === text) return;
        this._written[name] = text;
        var comp = this._components[name];
        if (!comp) return;
        Promise.resolve(comp.setValue(0, 'Text', text, 'Text'))
            .catch(function (err) { logger.warn(name + ' render failed: ' + (err && err.message)); });
    }

    _setSelected(name, selected) {
        var key = 'selected:' + name;
        if (this._written[key] === selected) return;
        this._written[key] = selected;
        var comp = this._components[name];
        if (!comp) return;
        Promise.resolve(comp.setValue(0, 'eParam_RowSelected', selected, 'Bool'))
            .catch(function (err) { logger.warn(name + ' select failed: ' + (err && err.message)); });
    }

    _paint() {
        if (!this._state || this._shutdownPromise) return;
        try {
            var v = this._values;
            this._write(HEAD_HUD, 'HUD');
            this._write(ENABLE_NAME, 'Enable HUD');
            this._write(DEMO_NAME, 'Demo mode');
            this._write(CAL_NAME, 'Show calibration frame');
            this._write(CONTEND_NAME, 'Keep over BMW pop-ups');
            this._write(MODE_NAME, 'Render: ' + settings.modeLabel(v.mode));
            this._write(LOC_NAME, 'Location: ' + settings.locLabel(v.locSource, v.phonePort));
            this._setSelected(ENABLE_NAME, !!v.enabled);
            this._setSelected(DEMO_NAME, !!v.demo);
            this._setSelected(CAL_NAME, !!v.calibrate);
            this._setSelected(CONTEND_NAME, !!v.contend);

            this._write(HEAD_POS, 'Position');
            var size = settings.layerSize(v);
            this._write(POS_NAME, 'X ' + size.x + '  Y ' + size.y + '  scale ' + v.scale.toFixed(2) +
                '  (' + size.w + 'x' + size.h + ')');
            this._write(LEFT_NAME, 'Move left');
            this._write(RIGHT_NAME, 'Move right');
            this._write(UP_NAME, 'Move up');
            this._write(DOWN_NAME, 'Move down');
            this._write(CENTRE_NAME, 'Reset position');
            this._write(SCALE_DOWN, 'Scale down');
            this._write(SCALE_UP, 'Scale up');

            this._write(HEAD_STATUS, 'Status');
            this._write(STATUS_NAME, oneRow(this._statusLine()));
            this._write(HINT_NAME, oneRow(this._hintLine()));
        } catch (e) {
            logger.warn('paint: ' + (e && e.message || e));
        }
    }

    _statusLine() {
        var st = this._hud ? this._hud.status() : {};
        var g = st.guidance || {};
        var parts = [];
        parts.push(st.connected ? 'cluster-render ok' : 'cluster-render waiting');
        if (g.provider != null && g.provider !== '') parts.push('provider ' + String(g.provider));
        else parts.push('provider —');
        parts.push('mode ' + settings.modeLabel(st.mode || 'vector-3d'));
        parts.push('loc ' + settings.locLabel(st.locSource, this._values && this._values.phonePort));
        parts.push('roads ' + (st.visibleRoads != null ? st.visibleRoads : (st.roads || 0)));
        parts.push('route ' + (st.routePoints || 0) + ' pts');
        if (st.pose && st.pose.lat != null) {
            parts.push((st.stale ? 'stale ' : '') + 'fix ' + Number(st.pose.lat).toFixed(4) + ',' + Number(st.pose.lon).toFixed(4));
        } else {
            parts.push('no fix');
        }
        if (st.demo) {
            var m = st.maneuver;
            parts.push('demo ' + (m ? render.formatDistance(m) + ' ' + ((m.dir || m.kind) || '') : '…'));
        } else if (g.show) {
            parts.push(g.describe || render.formatDistance(g.show) || 'turn');
        } else if (g.routing) {
            parts.push('route, no turn yet');
        } else {
            parts.push('no route');
        }
        if (g.error) parts.push('err ' + String(g.error).slice(0, 40));
        return parts.join(' · ');
    }

    _hintLine() {
        var v = this._values || {};
        if (!v.enabled) {
            return 'HUD is off. Enable HUD, then leave this page — the overlay keeps running.';
        }
        if (v.mode === 'vector-3d') {
            var addrs = '';
            try {
                var st = this._hud && this._hud.status();
                var list = st && st.phone && st.phone.addresses;
                if (list && list.length) addrs = '  Open http://' + list[0] + ':' + (v.phonePort || 18777);
            } catch (e) { addrs = ''; }
            if (v.locSource === 'auto' || !v.locSource) {
                return 'Auto: uses the car\'s own GPS, and falls back to the phone on port ' + (v.phonePort || 18777) + ' if the native fix is missing.' + addrs + '  Open CarPlay Amap and drive.';
            }
            if (v.locSource === 'phone') {
                return 'Vector 3D: phone pushes GPS to port ' + (v.phonePort || 18777) + '.' + addrs + '  Paste an Amap polyline on that page for the green line.';
            }
            if (v.locSource === 'car') {
                return 'Car GPS: native Positioning.currentLocation (WGS-84). rawPositionData is the automatic backup. ' + addrs;
            }
            return 'Demo location drives the built-in interchange. Phone bridge stays on so you can still push a real pose.';
        }
        if (v.mode === 'arrow-only') {
            return 'Arrow only: leave the left free. Default X 540 Y 120.';
        }
        return 'Schematic mode draws a stylised template, not the real map. Switch back to Vector 3D for real geometry.';
    }

    _startUiTick() {
        var self = this;
        if (this._uiTimer) return;
        this._uiTimer = setInterval(function () {
            try { if (self._visible) self._paint(); } catch (e) { /* ignore */ }
        }, UI_TICK_MS);
        if (this._uiTimer.unref) this._uiTimer.unref();
    }

    _handleShutdown(reason) {
        logger.info('shutdown: ' + reason);
        if (this._shutdownPromise) return this._shutdownPromise;
        var self = this;
        this._shutdownPromise = Promise.resolve().then(function () {
            if (self._uiTimer) { clearInterval(self._uiTimer); self._uiTimer = null; }
            try { if (self._hud) self._hud.stop(); } catch (e) { /* ignore */ }
            try { if (self._guide) self._guide.stop(); } catch (e) { /* ignore */ }
        });
        return this._shutdownPromise;
    }
}

module.exports = HudNavApp;
