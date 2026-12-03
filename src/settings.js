'use strict';
/**
 * Persistent HUD settings. Written to the first writable candidate
 * directory so they survive a head-unit reboot when the path is on a
 * persistent volume, and still work with only /tmp.
 */
var fs = require('fs');
var path = require('path');
var os = require('os');

var DEFAULTS = {
    enabled: true,
    demo: false,
    calibrate: false,
    contend: false,
    mode: 'minimal',     /* 'minimal' | 'vector-3d' | 'arrow-only' */
    settingsRev: 3,
    locSource: 'auto',   /* 'auto' | 'car' | 'phone' | 'demo' */
    phonePort: 18777,
    phoneListen: true,
    x: 100,
    y: 230,
    scale: 1,
    schematicX: 120,
    schematicY: 100,
    arrowX: 540,
    arrowY: 120,
    meshX: 100,
    meshY: 230,
};

var MODE_DEFAULTS = {
    minimal: { x: 100, y: 230 },
    'vector-3d': { x: 100, y: 90 },
    schematic: { x: 100, y: 230 }, /* legacy alias of minimal */
    'arrow-only': { x: 540, y: 120 },
};

var MODES = ['minimal', 'vector-3d', 'arrow-only'];
var LOC_SOURCES = ['auto', 'car', 'phone', 'demo'];


var STEP_XY = 8;
var SCALE_MIN = 0.70;
var SCALE_MAX = 1.40;
var SCALE_STEP = 0.05;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function candidates(app) {
    var list = [];
    try { if (process.env.BMW_HUD_NAV_DATA) list.push(process.env.BMW_HUD_NAV_DATA); } catch (e) { /* ignore */ }
    try { if (process.env.OAP_PERSISTENT_DIR) list.push(process.env.OAP_PERSISTENT_DIR); } catch (e) { /* ignore */ }
    try {
        if (app && typeof app.getStoragePath === 'function') {
            var p = app.getStoragePath();
            if (p) list.push(p);
        }
    } catch (e) { /* ignore */ }
    list.push('/var/opt/bmw_hud_nav');
    try { list.push(path.join(os.homedir(), '.bmw_hud_nav')); } catch (e) { /* ignore */ }
    list.push('/tmp/bmw_hud_nav');
    return list;
}

function mkdirp(dir) {
    var parts = dir.split(path.sep);
    var cur = parts[0] === '' ? '/' : parts[0];
    var i = parts[0] === '' ? 1 : 1;
    if (parts[0] === '') cur = '/';
    else cur = parts[0];
    for (i = (parts[0] === '' ? 1 : 1); i < parts.length; i++) {
        if (!parts[i]) continue;
        cur = path.join(cur, parts[i]);
        try {
            if (!fs.existsSync(cur)) fs.mkdirSync(cur, 0o755);
        } catch (e) {
            // race or permission; let the caller notice on write
        }
    }
}

function sanitize(raw) {
    var s = Object.assign({}, DEFAULTS);
    if (!raw || typeof raw !== 'object') return s;
    if (typeof raw.enabled === 'boolean') s.enabled = raw.enabled;
    if (typeof raw.demo === 'boolean') s.demo = raw.demo;
    if (typeof raw.calibrate === 'boolean') s.calibrate = raw.calibrate;
    if (typeof raw.contend === 'boolean') s.contend = raw.contend;
    if (raw.mode === 'arrow-only' || raw.mode === 'schematic' || raw.mode === 'vector-3d' || raw.mode === 'minimal') {
        s.mode = raw.mode === 'schematic' ? 'minimal' : raw.mode;
    }
    var rev = typeof raw.settingsRev === 'number' ? raw.settingsRev : 0;
    if (rev < 2) {
        /* One-time move from the old default (dense 3D net) to the junction card. */
        if (s.mode === 'vector-3d' || s.mode === 'schematic') s.mode = 'minimal';
        s.settingsRev = 2;
        rev = 2;
    }
    if (rev < 3) {
        /* Drop the 2.4.8 first-person sash framing: sit the junction card
           lower on the windshield, but only if the user still has the
           stock (100, 90) placement. Explicit 3D stays 3D. */
        if (s.mode === 'minimal' && s.x === 100 && s.y === 90) {
            s.y = 230;
            s.meshY = 230;
        }
        s.settingsRev = 3;
    } else {
        s.settingsRev = rev;
    }
    if (raw.locSource === 'phone' || raw.locSource === 'car' || raw.locSource === 'demo' || raw.locSource === 'auto') s.locSource = raw.locSource;
    if (typeof raw.phoneListen === 'boolean') s.phoneListen = raw.phoneListen;
    if (typeof raw.phonePort === 'number' && isFinite(raw.phonePort)) {
        s.phonePort = Math.round(clamp(raw.phonePort, 1024, 65535));
    }
    if (typeof raw.meshX === 'number' && isFinite(raw.meshX)) s.meshX = Math.round(clamp(raw.meshX, 0, 800 - 80));
    if (typeof raw.meshY === 'number' && isFinite(raw.meshY)) s.meshY = Math.round(clamp(raw.meshY, 0, 480 - 60));
    if (typeof raw.x === 'number' && isFinite(raw.x)) s.x = Math.round(clamp(raw.x, 0, 800 - 80));
    if (typeof raw.y === 'number' && isFinite(raw.y)) s.y = Math.round(clamp(raw.y, 0, 480 - 60));
    if (typeof raw.schematicX === 'number' && isFinite(raw.schematicX)) s.schematicX = Math.round(clamp(raw.schematicX, 0, 800 - 80));
    if (typeof raw.schematicY === 'number' && isFinite(raw.schematicY)) s.schematicY = Math.round(clamp(raw.schematicY, 0, 480 - 60));
    if (typeof raw.arrowX === 'number' && isFinite(raw.arrowX)) s.arrowX = Math.round(clamp(raw.arrowX, 0, 800 - 80));
    if (typeof raw.arrowY === 'number' && isFinite(raw.arrowY)) s.arrowY = Math.round(clamp(raw.arrowY, 0, 480 - 60));
    if (typeof raw.scale === 'number' && isFinite(raw.scale)) {
        s.scale = Math.round(clamp(raw.scale, SCALE_MIN, SCALE_MAX) / SCALE_STEP) * SCALE_STEP;
        s.scale = Math.round(s.scale * 100) / 100;
    }
    /* Keep the per-mode remembered position in sync with the live x/y. */
    if (s.mode === 'arrow-only') {
        s.arrowX = s.x;
        s.arrowY = s.y;
    } else {
        s.meshX = s.x;
        s.meshY = s.y;
    }
    return s;
}

function load(app) {
    var dirs = candidates(app);
    var i;
    for (i = 0; i < dirs.length; i++) {
        var file = path.join(dirs[i], 'settings.json');
        try {
            if (fs.existsSync(file)) {
                return { values: sanitize(JSON.parse(fs.readFileSync(file, 'utf8'))), dir: dirs[i], file: file };
            }
        } catch (e) { /* try next */ }
    }
    return { values: Object.assign({}, DEFAULTS), dir: null, file: null };
}

function save(app, values) {
    var clean = sanitize(values);
    var dirs = candidates(app);
    var lastErr = null;
    var i;
    for (i = 0; i < dirs.length; i++) {
        try {
            mkdirp(dirs[i]);
            var file = path.join(dirs[i], 'settings.json');
            var tmp = file + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
            try { fs.renameSync(tmp, file); } catch (e) { fs.writeFileSync(file, JSON.stringify(clean, null, 2)); }
            return { values: clean, dir: dirs[i], file: file };
        } catch (e) {
            lastErr = e;
        }
    }
    if (lastErr) throw lastErr;
    return { values: clean, dir: null, file: null };
}

function move(values, dir) {
    var s = sanitize(values);
    if (dir === 'left') s.x -= STEP_XY;
    else if (dir === 'right') s.x += STEP_XY;
    else if (dir === 'up') s.y -= STEP_XY;
    else if (dir === 'down') s.y += STEP_XY;
    return sanitize(s);
}

function centre(values) {
    var s = sanitize(values);
    var d = MODE_DEFAULTS[s.mode] || MODE_DEFAULTS.schematic;
    s.x = d.x;
    s.y = d.y;
    return s;
}

function bumpScale(values, delta) {
    var s = sanitize(values);
    s.scale = s.scale + (delta < 0 ? -SCALE_STEP : SCALE_STEP);
    return sanitize(s);
}

function rememberXY(s) {
    if (s.mode === 'arrow-only') { s.arrowX = s.x; s.arrowY = s.y; }
    else { s.meshX = s.x; s.meshY = s.y; }
}

function applyModeXY(s) {
    if (s.mode === 'arrow-only') { s.x = s.arrowX; s.y = s.arrowY; }
    else { s.x = s.meshX; s.y = s.meshY; }
}

function setMode(values, mode) {
    var s = sanitize(values);
    var next = MODES.indexOf(mode) >= 0 ? mode : 'minimal';
    rememberXY(s);
    s.mode = next;
    applyModeXY(s);
    return sanitize(s);
}

function cycleMode(values) {
    var s = sanitize(values);
    var i = MODES.indexOf(s.mode);
    if (i < 0) i = 0;
    return setMode(s, MODES[(i + 1) % MODES.length]);
}

function setLocSource(values, src) {
    var s = sanitize(values);
    if (LOC_SOURCES.indexOf(src) >= 0) s.locSource = src;
    return sanitize(s);
}

function cycleLocSource(values) {
    var s = sanitize(values);
    var i = LOC_SOURCES.indexOf(s.locSource);
    if (i < 0) i = 0;
    return setLocSource(s, LOC_SOURCES[(i + 1) % LOC_SOURCES.length]);
}

function modeLabel(mode) {
    if (mode === 'arrow-only') return '仅箭头';
    if (mode === 'vector-3d') return '3D 路网';
    return '路口简图';
}

function usesMesh(mode) {
    return mode === 'minimal' || mode === 'vector-3d' || mode === 'schematic';
}

function locLabel(src, port) {
    if (src === 'auto') return '自动（车机优先）';
    if (src === 'car') return '仅车机 GPS';
    if (src === 'demo') return '演示路线';
    return '仅手机（端口 ' + (port || 18777) + '）';
}

function layerSize(values) {
    var s = sanitize(values);
    var mesh = usesMesh(s.mode);
    var bw = s.mode === 'arrow-only' ? 200 : (mesh ? 420 : 360);
    var bh = s.mode === 'arrow-only' ? 186 : (mesh ? 220 : 170);
    return {
        x: s.x,
        y: s.y,
        w: Math.round(bw * s.scale),
        h: Math.round(bh * s.scale),
        mode: s.mode,
    };
}

module.exports = {
    DEFAULTS: DEFAULTS,
    STEP_XY: STEP_XY,
    load: load,
    save: save,
    sanitize: sanitize,
    move: move,
    centre: centre,
    bumpScale: bumpScale,
    layerSize: layerSize,
    setMode: setMode,
    cycleMode: cycleMode,
    setLocSource: setLocSource,
    cycleLocSource: cycleLocSource,
    modeLabel: modeLabel,
    usesMesh: usesMesh,
    locLabel: locLabel,
    MODES: MODES,
    LOC_SOURCES: LOC_SOURCES,
    MODE_DEFAULTS: MODE_DEFAULTS,
};
