'use strict';
/**
 * bmw_hud_nav — OAP control panel and HUD renderer for iDrive 7.
 *
 * Opens a compact left-HUD schematic (green route + turn arrow + distance)
 * through cluster-render, and a one-page RHMI settings list on the center
 * display. Stays ACTIVE while the HUD is enabled so leaving the page does
 * not unload the overlay.
 */
var fs = require('fs');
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

var BOOT_LOG = process.env.BMW_HUD_NAV_BOOT_LOG || '/tmp/bmw_hud_nav_boot.log';
var BOOT_MAX_LINES = 80;

function boot(msg) {
    var line = new Date().toISOString() + ' ' + String(msg == null ? '' : msg);
    try { if (logger && logger.info) logger.info('boot: ' + msg); } catch (e0) { /* ignore */ }
    try {
        var prev = '';
        try { if (fs.existsSync(BOOT_LOG)) prev = fs.readFileSync(BOOT_LOG, 'utf8'); } catch (e1) { prev = ''; }
        var lines = prev ? prev.split('\n') : [];
        if (lines.length && lines[lines.length - 1] === '') lines.pop();
        lines.push(line);
        if (lines.length > BOOT_MAX_LINES) lines = lines.slice(lines.length - BOOT_MAX_LINES);
        fs.writeFileSync(BOOT_LOG, lines.join('\n') + '\n');
    } catch (e) { /* never block start */ }
}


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

        this._calledInitialized = false;
        this.on('initialized', function () {
            var self = this;
            try {
                Promise.resolve(this._appInitialized()).catch(function (err) {
                    logger.error('bmw_hud_nav init failed: ' + (err && err.message || err));
                    boot('init promise failed: ' + (err && err.message || err));
                    self._ensureInitialized('init-promise-fail');
                });
            } catch (err) {
                logger.error('bmw_hud_nav init threw: ' + (err && err.message || err));
                boot('init threw: ' + (err && err.message || err));
                self._ensureInitialized('init-threw');
            }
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
        var ver = (this._packageJson && this._packageJson.version) || '2.4.9';
        try {
            var loaded = settings.load(this);
            this._values = loaded.values;
            boot('settings ' + (loaded.file || 'defaults'));
        } catch (e) {
            this._values = Object.assign({}, settings.DEFAULTS);
            boot('settings load failed: ' + (e && e.message || e));
            logger.warn('settings load failed: ' + (e && e.message || e));
        }
        logger.info('bmw_hud_nav v' + ver + ' (vector 3D) starting');
        boot('bmw_hud_nav v' + ver + ' starting, foreground=' + this._startedForeground());

        var foregroundStart = this._startedForeground();

        function afterInitialized() {
            self._initializedFlag = true;
            self._keepAlive();
            self._startUiTick();
            self._startHudSafe();
            if (foregroundStart) {
                self._sawForeground = true;
                self._setPageVisible(true);
            }
            var lastUuid = self.getLastExecutedEntryPointUuid && self.getLastExecutedEntryPointUuid();
            return lastUuid ? self._onEntryPointExecute(lastUuid) : undefined;
        }

        function finish(reason) {
            boot(reason || 'ready for initialized()');
            if (foregroundStart || (self._values && self._values.enabled)) {
                try { self.registerActive(); boot('registerActive'); } catch (e) {
                    boot('registerActive failed: ' + (e && e.message || e));
                }
            }
            return self._ensureInitialized(reason).then(function () {
                return afterInitialized();
            }).catch(function (err) {
                boot('afterInitialized failed: ' + (err && err.message || err));
                logger.error('bmw_hud_nav afterInitialized failed: ' + (err && err.message || err));
            });
        }

        if (!this.rhmiApplication) {
            logger.info('no RhmiApplication for this start reason; initializing without a screen');
            boot('no RhmiApplication');
            return finish('no-rhmi');
        }

        return Promise.resolve()
            .then(function () { return self._setupRhmi(); })
            .then(function () {
                boot('RHMI ready');
                return self._registerEntryPoints();
            })
            .then(function () { boot('entry point registered'); })
            .catch(function (err) {
                var msg = err && err.message || err;
                boot('RHMI/entry setup failed: ' + msg);
                logger.error('bmw_hud_nav RHMI/entry setup failed: ' + msg);
            })
            .then(function () { return finish('rhmi-path'); });
    }

    _ensureInitialized(reason) {
        if (this._calledInitialized) return Promise.resolve();
        try {
            this._calledInitialized = true;
            boot('initialized() from ' + (reason || 'unknown'));
            return Promise.resolve(this.initialized());
        } catch (e) {
            boot('initialized() threw: ' + (e && e.message || e));
            logger.error('initialized() threw: ' + (e && e.message || e));
            this._calledInitialized = true;
            return Promise.resolve();
        }
    }

    _startHudSafe() {
        var self = this;
        try {
            this._guide = guidance.start(someipBuilders, logger, {
                wanted: function () { return !!(self._values && self._values.enabled && !self._values.demo); },
            });
            boot('guidance started');
        } catch (e) {
            logger.warn('guidance start failed: ' + (e && e.message || e));
            boot('guidance start failed: ' + (e && e.message || e));
            this._guide = null;
        }

        var sigs = null;
        try { sigs = signals.create(someipBuilders, logger); } catch (e) {
            logger.warn('signals create failed: ' + (e && e.message || e));
            boot('signals create failed: ' + (e && e.message || e));
        }

        var Controller = HudNavApp.Controller || HudController;
        try {
            this._hud = new Controller({
                log: logger,
                settings: this._values,
                guidance: this._guide,
                signals: sigs,
            });
            boot('HudController constructed');
            try {
                var snap = this._hud.status && this._hud.status();
                var tiles = snap && snap.roadTiles || {};
                var cg = snap && snap.carGps || {};
                boot('roads dir=' + (tiles.loadedDir || 'NONE') +
                    ' indexed=' + (tiles.indexedRoads || 0) +
                    ' err=' + (tiles.loadError || '') +
                    ' carGps configured=' + !!cg.configured +
                    ' file=' + (cg.configFile || ''));
            } catch (eSnap) {
                boot('status snapshot failed: ' + (eSnap && eSnap.message || eSnap));
            }
        } catch (e) {
            logger.error('HudController construct failed: ' + (e && e.message || e));
            boot('HudController construct failed: ' + (e && e.message || e));
            this._hud = null;
            return;
        }
        if (this._values && this._values.enabled && this._hud) {
            try {
                this._hud.start();
                boot('HUD started');
            } catch (e) {
                logger.warn('HUD start: ' + (e && e.message || e));
                boot('HUD start failed: ' + (e && e.message || e));
            }
        } else {
            boot('HUD not started (enabled=' + !!(this._values && this._values.enabled) + ')');
        }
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
                /* Official apps treat the stack as an object keyed by slot
                 * (ROOT_APP), not as an array. An object has no .length, so
                 * the old array walk would miss ROOT_APP and hide the page
                 * immediately after a tile click. */
                var keys = stack && typeof stack === 'object' ? Object.keys(stack) : [];
                if (!keys.length) return;
                if (Object.prototype.hasOwnProperty.call(stack, 'ROOT_APP')) {
                    self._sawForeground = true;
                    self._setPageVisible(true);
                } else if (self._sawForeground) {
                    self._setPageVisible(false);
                }
            } catch (e) {
                logger.warn('stack change: ' + (e && e.message || e));
            }
        });
        rhmi.on('restoreHmi', function () {
            logger.info('RESTORE_HMI: re-pushing page content');
            boot('restoreHmi');
            self._written = {};
            try { self._paint(); } catch (e) {
                logger.warn('restoreHmi paint: ' + (e && e.message || e));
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
            this._write(TITLE_NAME, 'HUD 导航');
            this._write(HEAD_HUD, '抬头显示');
            this._write(ENABLE_NAME, '开关：' + (v.enabled ? '已开启' : '已关闭'));
            this._write(DEMO_NAME, '演示模式：' + (v.demo ? '开' : '关') + '（无定位时预览路口简图）');
            this._write(CAL_NAME, '显示校准框：' + (v.calibrate ? '开' : '关'));
            this._write(CONTEND_NAME, '被原厂弹窗盖住时继续显示：' + (v.contend ? '开' : '关'));
            this._write(MODE_NAME, '显示模式：' + settings.modeLabel(v.mode));
            this._write(LOC_NAME, '定位来源：' + settings.locLabel(v.locSource, v.phonePort));
            this._setSelected(ENABLE_NAME, !!v.enabled);
            this._setSelected(DEMO_NAME, !!v.demo);
            this._setSelected(CAL_NAME, !!v.calibrate);
            this._setSelected(CONTEND_NAME, !!v.contend);

            this._write(HEAD_POS, '画面位置');
            var size = settings.layerSize(v);
            this._write(POS_NAME, 'X ' + size.x + '  Y ' + size.y + '  缩放 ' + v.scale.toFixed(2) +
                '  (' + size.w + '×' + size.h + ')');
            this._write(LEFT_NAME, '向左移');
            this._write(RIGHT_NAME, '向右移');
            this._write(UP_NAME, '向上移');
            this._write(DOWN_NAME, '向下移');
            this._write(CENTRE_NAME, '复位位置');
            this._write(SCALE_DOWN, '缩小');
            this._write(SCALE_UP, '放大');

            this._write(HEAD_STATUS, '运行状态');
            this._write(STATUS_NAME, oneRow(this._statusLine(), 110));
            this._write(HINT_NAME, oneRow(this._hintLine(), 110));
        } catch (e) {
            logger.warn('paint: ' + (e && e.message || e));
        }
    }

    _fmtFix(pose) {
        if (!pose || pose.lat == null || pose.lon == null) return '';
        return Number(pose.lat).toFixed(4) + ', ' + Number(pose.lon).toFixed(4);
    }

    _statusLine() {
        var st = this._hud ? this._hud.status() : {};
        var g = st.guidance || {};
        var tiles = st.roadTiles || {};
        var cg = st.carGps || {};
        var parts = [];
        if (st.pose && st.pose.lat != null) {
            var srcName = '定位';
            if (st.locActive === 'car' || (st.pose.source === 'car')) srcName = '车机定位';
            else if (st.locActive === 'phone' || st.pose.source === 'phone') srcName = '手机定位';
            else if (st.demo || st.locActive === 'demo') srcName = '演示定位';
            parts.push(srcName + '：' + (st.stale ? '已过期 ' : '已获取 ') + '(' + this._fmtFix(st.pose) + ')');
        } else if (cg.configured === false) {
            parts.push('未获取到车机定位，无法画出导航路线');
            parts.push('车机定位：未连接（找不到配置）');
        } else {
            parts.push('未获取到车机定位，无法画出导航路线');
            parts.push('车机定位：等待定位');
        }
        if (tiles.indexedRoads) {
            parts.push('路网索引：' + tiles.indexedRoads + ' 条');
        } else if (tiles.loadError) {
            parts.push('离线路网：未找到');
        } else {
            parts.push('路网索引：' + (st.roads || 0) + ' 条');
        }
        if (st.pose && st.pose.lat != null) {
            parts.push('附近道路：' + (st.visibleRoads != null ? st.visibleRoads : 0) + ' 条');
        } else {
            parts.push('附近道路：0 条');
        }
        if (st.routePoints > 0) parts.push('路线：已绘制 ' + st.routePoints + ' 点');
        else if (st.demo) parts.push('路线：演示中');
        else if (g.routing || g.carplay || g.androidauto) parts.push('路线：正在推算前方路线');
        else if (st.pose && st.pose.lat != null) parts.push('路线：等待导航（打开 CarPlay 高德）');
        else parts.push('路线：未绘制');
        parts.push('抬头显示：' + (st.connected ? '已连接' : '等待连接'));
        parts.push('显示模式：' + settings.modeLabel(st.mode || 'minimal'));
        if (st.demo && st.maneuver) {
            parts.push('演示 ' + (render.formatDistance(st.maneuver) || ''));
        } else if (g.show) {
            parts.push(g.describe || render.formatDistance(g.show) || '转向');
        }
        if (g.error) parts.push('错误 ' + String(g.error).slice(0, 30));
        return parts.join(' · ');
    }

    _hintLine() {
        var v = this._values || {};
        var st = null;
        try { st = this._hud && this._hud.status(); } catch (e0) { st = null; }
        if (!v.enabled) {
            return '抬头显示已关闭。打开「开关」后离开本页，画面仍会继续显示。';
        }
        if (!v.demo && !(st && st.pose && st.pose.lat != null)) {
            return '未获取到车机定位，无法画出导航路线。地下车库或刚启动时很常见。请打开「演示模式」先预览路口简图；把车开到开阔处后会自动用上车机 GPS。';
        }
        if (st && st.roadTiles && st.roadTiles.loadError && !(st.roadTiles.indexedRoads)) {
            return '离线道路数据没有找到，所以抬头显示只有自车标记。请重新从商店更新本应用。';
        }
        var addrs = '';
        try {
            var list = st && st.phone && st.phone.addresses;
            if (list && list.length) addrs = ' 手机推送：http://' + list[0] + ':' + (v.phonePort || 18777);
        } catch (e) { addrs = ''; }
        if (v.mode === 'arrow-only') {
            return '仅箭头模式：不画前方路线，只保留转向箭头和剩余距离。';
        }
        if (v.mode === 'vector-3d') {
            if (v.demo) return '演示模式已打开：正在预览路口简图（环岛与转弯）。关闭演示后会改用车机或手机定位。' + addrs;
            return '3D 路网模式会显示附近灰色街道。默认的「路口简图」只保留当前路口附近的参照路、发光路线和转向。' + addrs;
        }
        if (v.demo) {
            return '演示模式已打开：抬头显示正在预览路口简图。关闭演示后会改用车机或手机定位。' + addrs;
        }
        if (v.locSource === 'phone') {
            return '只用手机定位，请把位置推到端口 ' + (v.phonePort || 18777) + '。打开 CarPlay 高德导航后会画出前方路线。' + addrs;
        }
        if (v.locSource === 'car') {
            return '只用车机 GPS。开到开阔处等待定位，再打开 CarPlay 高德，抬头显示会画出前方路线。' + addrs;
        }
        return '路口简图：风挡左侧显示当前路口附近的浅色道路、发光路线、自车箭头和转向距离。自动定位优先用车机 GPS。打开 CarPlay 高德即可画出路线。' + addrs;
    }

    _startUiTick() {
        var self = this;
        if (this._uiTimer) return;
        this._uiTimer = setInterval(function () {
            try { if (self._visible) self._paint(); } catch (e) { /* ignore */ }
        }, UI_TICK_MS);
        /* Do not unref: together with the HUD timer this is what keeps Node
         * from exiting if every other handle (phone server, SDK sockets) is
         * unref'd or not yet open. */
    }

    _handleShutdown(reason) {
        logger.info('shutdown: ' + reason);
        boot('shutdown: ' + reason);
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

/* Official runner.js (and oap_link's LOADER) only require() the bundle.
 * robertn_waze_cluster and robertn_store therefore construct the app and
 * call start() at load time. Without this the process defines the class
 * and exits immediately, so a tap on the tile does nothing. */
if (!process.env.BMW_HUD_NAV_NO_AUTO_START) {
    var app = new HudNavApp();
    if (typeof app.start === 'function') {
        Promise.resolve(app.start()).catch(function (err) {
            try { logger.error('bmw_hud_nav failed to start: ' + (err && err.message || err)); } catch (e) { /* ignore */ }
            try { boot('start() failed: ' + (err && err.message || err)); } catch (e2) { /* ignore */ }
        });
    } else {
        try { boot('OnlineApp.start is missing; constructed only'); } catch (e3) { /* ignore */ }
    }
}
