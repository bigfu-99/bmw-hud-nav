'use strict';
/**
 * Owns the cluster-render HUD: a Vector 3D mesh layer (real roads +
 * glowing route) plus an arrow/distance image overlay, with the v1
 * schematic and arrow-only image modes still available.
 */
var render = require('./render.js');
var settingsMod = require('./settings.js');
var coords = require('./coords.js');
var mesh = require('./vector_mesh.js');
var RoadStore = require('./road_store.js').RoadStore;
var LocationProvider = require('./location.js').LocationProvider;
var PhoneBridge = require('./phone_bridge.js').PhoneBridge;
var CarGpsStub = require('./car_gps_stub.js').CarGpsStub;
var world = require('./demo_world.js');
var followCam = require('./follow_cam.js');
var routeInfer = require('./route_infer.js');

try {
    var ClusterRenderMod = require('./cluster_render_client.js');
} catch (e) {
    ClusterRenderMod = null;
}

var TICK_MS = 50;
var GEOM_MS = 1000;
var ROUTE_HOLD_MS = 8000;
var DEMO = [
    { kind: 'turn', dir: 'STRAIGHT_ON', dist: '450', unit: 'm' },
    { kind: 'turn', dir: 'LEFT', dist: '200', unit: 'm' },
    { kind: 'roundabout', dir: 'LEFT', exit: 2, exitAngle: -60, side: 'LEFT', dist: '30', unit: 'm' },
    { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: '120', unit: 'm' },
    { kind: 'turn', dir: 'SLIGHT_RIGHT', dist: '80', unit: 'm' },
    { kind: 'turn', dir: 'UTURN_LEFT', dist: '40', unit: 'm' },
    { kind: 'destination', dir: 'NONE', dist: '15', unit: 'm' },
];
var DEMO_MS = 3500;

function copyManeuver(src, dist, unit) {
    var o = {};
    var k;
    if (!src) return { kind: 'turn', dir: 'STRAIGHT_ON', dist: dist, unit: unit };
    for (k in src) {
        if (Object.prototype.hasOwnProperty.call(src, k)) o[k] = src[k];
    }
    if (dist != null) o.dist = dist;
    if (unit != null) o.unit = unit;
    return o;
}

function HudController(opts) {
    this._log = (opts && opts.log) || { info: function () {}, warn: function () {}, error: function () {} };
    this._socketPath = (opts && opts.socketPath) || (ClusterRenderMod && ClusterRenderMod.DEFAULT_PATH) || '/dev/shm/cluster-render/render.sock';
    this._settings = (opts && opts.settings) || settingsMod.DEFAULTS;
    this._guidance = opts && opts.guidance ? opts.guidance : null;
    this._cr = null;
    this._imgRef = 0;
    this._meshRef = 0;
    this._partsReady = false;
    this._timer = null;
    this._lastKey = '';
    this._demoIndex = 0;
    this._demoStarted = 0;
    this._started = false;
    this._connected = false;
    this._lastManeuver = null;
    this._lastGeomAt = 0;
    this._geomOrigin = null;
    this._lastRoadCount = 0;
    this._lastRouteCount = 0;
    this._usingDemoLoc = false;

    this._location = new LocationProvider({ log: this._log });
    this._store = new RoadStore({ log: this._log });
    try {
        this._store.loadDir();
    } catch (e) {
        this._warn('road store load: ' + (e && e.message || e));
    }
    this._liveDemo = null;
    try {
        if (world.prepareLiveDemo) this._liveDemo = world.prepareLiveDemo(this._store, 600);
    } catch (eLive) {
        this._warn('live demo: ' + (eLive && eLive.message || eLive));
        this._liveDemo = null;
    }
    /* Only inject the authored fallback circus when the packed
       Zhejiang roads could not yield a real Hangzhou junction. */
    if (!(this._liveDemo && this._liveDemo.ok)) {
        try {
            this._store.addSet(world.toJson());
        } catch (e2) {
            this._warn('demo roads: ' + (e2 && e2.message || e2));
        }
    }
    var self = this;
    this._phone = new PhoneBridge({
        log: this._log,
        port: this._settings.phonePort || 18777,
        location: this._location,
        statusExtra: function () { return self._bridgeStatus(); },
    });
    this._car = new CarGpsStub({
        log: this._log,
        onPose: function (pose) {
            /* Always store the native fix; LocationProvider picks in Auto. */
            self._location.push(pose, 'car');
        },
        signals: opts && opts.signals,
    });
    this._demoPath = this._demoMotionPath();
    this._demoPathT0 = 0;
    this._applyLocSource();
    this._geomRoute = [];
    this._heldRoute = null;
}

HudController.prototype._applyLocSource = function () {
    var wanted = this._wantedLocSource();
    this._location.setSource(wanted);
    if (wanted === 'demo') {
        if (this._location.setSmoothing) this._location.setSmoothing(0.045);
        this._location.setRoute(this._demoRoutePts(), 'demo-main', 'GCJ-02', { source: 'demo' });
    } else {
        if (this._location.setSmoothing) this._location.setSmoothing(0.065);
        var src = this._location.routeSource ? this._location.routeSource() : '';
        var name = this._location.routeName ? this._location.routeName() : '';
        if (src === 'demo' || (typeof name === 'string' && name.indexOf('demo-') === 0)) {
            this._location.clearRoute();
        }
    }
};

HudController.prototype.setGuidance = function (g) {
    this._guidance = g;
};

HudController.prototype.setSignals = function (signals) {
    this._signals = signals || null;
    if (this._car && this._car.setSignals) this._car.setSignals(signals);
    if (this._started && this._shouldStartCarGps() && this._car && this._car.isConfigured()) {
        try { this._car.start(); } catch (e) { this._warn('car gps: ' + (e && e.message || e)); }
    }
};

HudController.prototype.setSettings = function (s) {
    var prev = this._settings || {};
    this._settings = s;
    this._applyLocSource();
    if (this._started) {
        if (s.phoneListen && !this._phone.listening()) this._phone.start();
        if (!s.phoneListen && this._phone.listening()) this._phone.stop();
        if (this._shouldStartCarGps() && this._car.isConfigured()) this._car.start();
        else if (this._car && this._car.stop) this._car.stop();
        this._applyLayers();
        this._lastKey = '';
        this._lastGeomAt = 0;
        this._tick();
    }
};

HudController.prototype.settings = function () {
    return this._settings;
};

HudController.prototype._wantedLocSource = function () {
    var s = this._settings || {};
    if (s.demo) return 'demo';
    return s.locSource || 'auto';
};

HudController.prototype._usesMesh = function () {
    var mode = (this._settings && this._settings.mode) || 'minimal';
    return settingsMod.usesMesh ? settingsMod.usesMesh(mode) : (mode !== 'arrow-only');
};

HudController.prototype._guidanceActive = function () {
    try {
        if (!this._guidance || typeof this._guidance.status !== 'function') return false;
        var g = this._guidance.status();
        if (!g) return false;
        if (g.routing || g.carplay === true || g.androidauto === true) return true;
        if (g.show) return true;
        return false;
    } catch (e) {
        return false;
    }
};

HudController.prototype._shouldStartCarGps = function () {
    var w = this._wantedLocSource();
    return w === 'car' || w === 'auto';
};

HudController.prototype._effectiveSource = function () {
    var wanted = this._wantedLocSource();
    if (wanted === 'demo') return 'demo';
    if (wanted === 'auto') {
        var active = this._location && this._location.activeSource && this._location.activeSource();
        if (active === 'car' || active === 'phone') return active;
        return 'auto';
    }
    return wanted;
};

HudController.prototype._bridgeStatus = function () {
    var loc = this._location.status();
    return {
        roads: this._store.count(),
        visibleRoads: this._lastRoadCount,
        routePoints: this._lastRouteCount || loc.routePoints,
        mode: (this._settings && this._settings.mode) || 'minimal',
        locSource: this._wantedLocSource(),
        locActive: this._effectiveSource(),
        clusterConnected: this._connected,
        carGps: this._car.status(),
    };
};

HudController.prototype.status = function () {
    var g = null;
    try { g = this._guidance && this._guidance.status && this._guidance.status(); } catch (e) { g = null; }
    var loc = this._location.status();
    var phone = this._phone.status();
    return {
        connected: this._connected,
        started: this._started,
        enabled: !!(this._settings && this._settings.enabled),
        demo: !!(this._settings && this._settings.demo),
        calibrate: !!(this._settings && this._settings.calibrate),
        contend: !!(this._settings && this._settings.contend),
        mode: (this._settings && this._settings.mode) || 'minimal',
        locSource: this._wantedLocSource(),
        locActive: this._effectiveSource(),
        guidance: g,
        maneuver: this._lastManeuver,
        lastKey: this._lastKey,
        pose: loc.pose,
        stale: loc.stale,
        roads: this._store.count(),
        visibleRoads: this._lastRoadCount,
        routePoints: this._lastRouteCount || loc.routePoints,
        routeName: loc.routeName,
        routeKind: this._routeKind || loc.routeSource || '',
        inferredReason: this._inferredReason || null,
        roadTiles: this._store && this._store.tileStats ? this._store.tileStats() : null,
        phone: phone,
        carGps: this._car.status(),
    };
};

HudController.prototype.start = function () {
    if (this._started) return;
    this._started = true;
    var self = this;
    try { this._connect(); } catch (e) {
        this._warn('cluster-render connect failed: ' + (e && e.message || e));
    }
    if (this._settings && this._settings.phoneListen !== false) {
        try { this._phone.start(); } catch (e2) { this._warn('phone bridge: ' + (e2 && e2.message || e2)); }
    }
    if (this._shouldStartCarGps()) {
        try { this._car.start(); } catch (e3) { this._warn('car gps: ' + (e3 && e3.message || e3)); }
    }
    this._demoStarted = Date.now();
    this._demoPathT0 = Date.now();
    this._timer = setInterval(function () {
        try { self._tick(); } catch (e) { self._warn('tick: ' + (e && e.message || e)); }
    }, TICK_MS);
    /* Keep this timer referenced so the process cannot exit while the HUD
     * is enabled, even if the phone HTTP server is unref'd. */
    this._tick();
};

HudController.prototype.stop = function () {
    this._started = false;
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    this._dropLayers();
    this._close();
    try { this._phone.stop(); } catch (e) { /* ignore */ }
    try { this._car.stop(); } catch (e2) { /* ignore */ }
};

HudController.prototype._info = function (m) {
    try { this._log.info(m); } catch (e) { /* ignore */ }
};
HudController.prototype._warn = function (m) {
    try { this._log.warn(m); } catch (e) { /* ignore */ }
};

HudController.prototype._connect = function () {
    if (!ClusterRenderMod || !ClusterRenderMod.ClusterRender) {
        this._warn('cluster_render_client.js not available');
        return;
    }
    if (this._cr) return;
    var self = this;
    var cr = new ClusterRenderMod.ClusterRender('bmw_hud_nav', this._socketPath);
    this._cr = cr;
    cr.on('ready', function () {
        self._connected = true;
        self._imgRef = 0;
        self._meshRef = 0;
        self._partsReady = false;
        self._info('cluster-render ready');
        try {
            self._ensureLayers();
            self._lastKey = '';
            self._lastGeomAt = 0;
            self._tick();
        } catch (e) {
            self._warn('ready handler: ' + (e && e.message || e));
        }
    });
    cr.on('error', function (err) {
        self._connected = false;
        self._warn('cluster-render error: ' + (err && err.message || err));
    });
    cr.on('close', function () {
        self._connected = false;
        self._imgRef = 0;
        self._meshRef = 0;
        self._partsReady = false;
    });
    cr.connect();
};

HudController.prototype._close = function () {
    if (!this._cr) return;
    try { this._cr.close(); } catch (e) { /* ignore */ }
    this._cr = null;
    this._imgRef = 0;
    this._meshRef = 0;
    this._partsReady = false;
    this._connected = false;
};

HudController.prototype._imageOpts = function (arrowOnly) {
    var s = this._settings || {};
    var scale = s.scale > 0 ? s.scale : 1;
    var iw = arrowOnly ? render.ARROW_W : render.CANVAS_W;
    var ih = arrowOnly ? render.ARROW_H : render.CANVAS_H;
    var x = s.x || 0;
    var y = s.y || 0;
    if (this._usesMesh()) {
        x = s.arrowX || 540;
        y = s.arrowY || 120;
        scale = 1;
        iw = render.ARROW_W;
        ih = render.ARROW_H;
    }
    return {
        target: 'hud',
        klass: 'overlay',
        z: 20,
        x: x,
        y: y,
        w: Math.round(iw * scale),
        h: Math.round(ih * scale),
        iw: iw,
        ih: ih,
        visible: !!s.enabled,
        exclusive: false,
        contend: !!s.contend,
        sampling: 'linear',
    };
};

HudController.prototype._meshOpts = function (cam) {
    var s = this._settings || {};
    var scale = s.scale > 0 ? s.scale : 1;
    var style = (s.mode === 'vector-3d') ? 'net' : 'minimal';
    var c = mesh.mergeCamera(cam, style);
    return {
        target: 'hud',
        klass: 'content',
        z: 10,
        x: s.x || 0,
        y: s.y || 0,
        w: Math.round(mesh.MESH_W * scale),
        h: Math.round(mesh.MESH_H * scale),
        visible: !!s.enabled && this._usesMesh(),
        exclusive: false,
        contend: !!s.contend,
        projection: 'perspective',
        fov: c.fov,
        near: c.near,
        far: c.far,
        cx: c.cx, cy: c.cy, cz: c.cz,
        crx: c.crx, cry: c.cry, crz: c.crz,
    };
};

HudController.prototype._ensureLayers = function () {
    if (!this._cr) return;
    var s = this._settings || {};
    if (this._usesMesh()) this._ensureMesh();
    else this._dropMesh();
    this._ensureImage();
};

HudController.prototype._ensureImage = function () {
    if (!this._cr || this._imgRef) return;
    try {
        var arrowOnly = !this._settings || this._settings.mode !== 'schematic';
        var ref = this._cr.image(this._imageOpts(arrowOnly));
        if (!ref) { this._warn('cluster-render image() returned 0'); return; }
        this._imgRef = ref;
        this._info('HUD image layer ref ' + ref);
    } catch (e) {
        this._warn('image layer: ' + (e && e.message || e));
    }
};

HudController.prototype._ensureMesh = function () {
    if (!this._cr || this._meshRef) return;
    try {
        var ref = this._cr.mesh(this._meshOpts(null));
        if (!ref) { this._warn('cluster-render mesh() returned 0'); return; }
        this._meshRef = ref;
        var ids = mesh.ALL_PARTS || [mesh.PARTS.roads, mesh.PARTS.glow, mesh.PARTS.core, mesh.PARTS.car];
        var i;
        for (i = 0; i < ids.length; i++) {
            this._cr.part(ref, ids[i], mesh.partLook(ids[i]));
        }
        this._partsReady = true;
        this._info('HUD mesh layer ref ' + ref);
    } catch (e) {
        this._warn('mesh layer: ' + (e && e.message || e));
    }
};

HudController.prototype._applyLayers = function () {
    if (!this._cr) return;
    try {
        this._ensureLayers();
        if (this._imgRef) {
            var arrowOnly = !this._settings || this._settings.mode !== 'schematic';
            this._cr.set(this._imgRef, this._imageOpts(arrowOnly));
        }
        if (this._meshRef) {
            this._cr.set(this._meshRef, this._meshOpts(null));
        }
    } catch (e) {
        this._warn('set layer: ' + (e && e.message || e));
    }
};

HudController.prototype._dropMesh = function () {
    if (!this._cr || !this._meshRef) return;
    try { this._cr.drop(this._meshRef); } catch (e) { /* ignore */ }
    this._meshRef = 0;
    this._partsReady = false;
};

HudController.prototype._dropLayers = function () {
    if (this._cr && this._imgRef) {
        try { this._cr.drop(this._imgRef); } catch (e) { /* ignore */ }
    }
    this._imgRef = 0;
    this._dropMesh();
};

HudController.prototype._liveDemoOk = function () {
    return this._liveDemo && this._liveDemo.ok ? this._liveDemo : null;
};

HudController.prototype._demoRoutePts = function () {
    var live = this._liveDemoOk();
    if (live && live.routePts && live.routePts.length >= 2) return live.routePts;
    return world.routePts();
};

HudController.prototype._demoMotionPath = function () {
    var live = this._liveDemoOk();
    if (live && live.motionPath && live.motionPath.length >= 2) return live.motionPath;
    return (world.junctionMotionPath || world.motionPath)(600);
};

HudController.prototype._demoManeuver = function (now) {
    var pose = this._location && this._location.pose ? this._location.pose() : null;
    var route = (this._location && this._location.route ? this._location.route() : null)
        || this._demoRoutePts();
    if (route && route.length >= 2 && pose && world.maneuverFromRoute) {
        var derived = world.maneuverFromRoute(route, pose, 120);
        var live = this._liveDemoOk();
        if (derived && live && live.junctionKind === 'roundabout') derived.kind = 'roundabout';
        /* Never invent a lane row: only show one when real lane data exists. */
        if (derived && derived.lanes) delete derived.lanes;
        return derived;
    }
    if (!this._demoStarted) this._demoStarted = now;
    var elapsed = now - this._demoStarted;
    if (elapsed >= DEMO_MS) {
        this._demoIndex = (this._demoIndex + 1) % DEMO.length;
        this._demoStarted = now;
        elapsed = 0;
    }
    var src = DEMO[this._demoIndex];
    var start = parseFloat(src.dist);
    if (!isFinite(start) || start <= 0) start = 100;
    var left = Math.max(0, Math.round(start * (1 - elapsed / DEMO_MS)));
    return copyManeuver(src, String(left), src.unit || 'm');
};

HudController.prototype._liveManeuver = function () {
    try {
        if (!this._guidance || typeof this._guidance.view !== 'function') return null;
        var v = this._guidance.view('route');
        return v && v.show ? v.show : null;
    } catch (e) {
        this._warn('guidance view: ' + (e && e.message || e));
        return null;
    }
};

HudController.prototype._feedDemoLocation = function (now) {
    if (!this._demoPath || !this._demoPath.length) return;
    if (!this._demoPathT0) this._demoPathT0 = now;
    var span = 20000;
    var t = ((now - this._demoPathT0) % span) / span;
    var f = t * (this._demoPath.length - 1);
    var i0 = Math.floor(f);
    var i1 = Math.min(this._demoPath.length - 1, i0 + 1);
    var u = f - i0;
    var a = this._demoPath[i0];
    var b = this._demoPath[i1];
    var heading = coords.lerpHeading(a.heading, b.heading, u);
    if (this._location.setSmoothing) this._location.setSmoothing(0.045);
    this._location.push({
        lat: a.lat + (b.lat - a.lat) * u,
        lon: a.lon + (b.lon - a.lon) * u,
        heading: heading,
        speed: a.speed + (b.speed - a.speed) * u,
        crs: 'GCJ-02', source: 'demo', ts: now,
    }, 'demo');
    if (!this._location.route() || !this._location.route().length) {
        this._location.setRoute(this._demoRoutePts(), 'demo-main', 'GCJ-02', { source: 'demo' });
    }
};

HudController.prototype._smoothPose = function (pose, now) {
    if (!pose) return pose;
    var route = this._currentRoutePts || this._location.route() || [];
    var snapped = pose;
    if (route.length >= 2 && coords.snapPoseToRoute) {
        snapped = coords.snapPoseToRoute(pose, route, 25);
    }
    var tangent = snapped.heading;
    var target = tangent;
    var look = followCam.lookAheadHeadingGcj(route, snapped.lat, snapped.lon, 34);
    if (look != null && isFinite(look)) target = look;
    if (!this._yaw) this._yaw = new followCam.LookAheadSpring({ wn: 5.2, lookAhead: 34 });
    var dt = this._yawT ? (now - this._yawT) / 1000 : 0.05;
    if (this._yawLat != null && coords.metresPerDeg) {
        var mpd = coords.metresPerDeg(snapped.lat);
        var je = (snapped.lon - this._yawLon) * mpd.lon;
        var jn = (snapped.lat - this._yawLat) * mpd.lat;
        if (je * je + jn * jn > 40 * 40) dt = 1;
    }
    this._yawT = now || Date.now();
    this._yawLat = snapped.lat;
    this._yawLon = snapped.lon;
    if (dt > 0.25 || dt < 0) snapped.heading = this._yaw.reset(target);
    else snapped.heading = this._yaw.step(target, dt);
    snapped.tangent = tangent;
    return snapped;
};

HudController.prototype._snapPose = function (pose) {
    return this._smoothPose(pose, Date.now());
};

HudController.prototype._followForPose = function (pose) {
    var rel = followCam.followFromOrigin(this._geomOrigin, pose);
    if (this._geomRoute && this._geomRoute.length >= 2 && mesh.projectOnPolyline && this._geomOrigin) {
        var frame = coords.localFrame(this._geomOrigin.lat, this._geomOrigin.lon);
        var en = frame.toEastNorth(pose.lat, pose.lon);
        var local = coords.toCar(en.east, en.north, this._geomOrigin.heading, 0);
        var hit = mesh.projectOnPolyline(local.x, local.z, this._geomRoute);
        if (hit && hit.d <= 28) {
            rel.dx = hit.x;
            rel.dz = hit.z;
        }
    }
    return mesh.followTransform(rel.dx, rel.dz, rel.dHeading);
};

HudController.prototype._applyFollow = function (xf) {
    if (!this._cr || !this._meshRef || !xf) return;
    var ids = mesh.FOLLOW_PARTS || [];
    var i;
    for (i = 0; i < ids.length; i++) {
        try { this._cr.transform(this._meshRef, ids[i], xf); } catch (e) { /* ignore */ }
    }
};

HudController.prototype._rebuildGeom = function (pose, now) {
    if (!this._cr || !this._meshRef || !this._partsReady || !pose) return false;
    var buildPose = {
        lat: pose.lat,
        lon: pose.lon,
        heading: pose.tangent != null ? pose.tangent : pose.heading,
        speed: pose.speed,
        ts: now || pose.ts,
        crs: pose.crs,
    };
    var q = this._store.query(buildPose);
    var routePts = this._currentRoutePts || this._location.route() || [];
    var localRoute = this._store.routeToLocal(buildPose, routePts);
    var style = ((this._settings && this._settings.mode) === 'vector-3d') ? 'net' : 'minimal';
    var cam = mesh.mergeCamera(null, style);
    var scene = mesh.buildScene(q.roads, localRoute, { style: style, cam: cam });
    this._sceneCam = (scene.window && scene.window.cam) || cam;
    this._lastRoadCount = q.count;
    this._lastRouteCount = localRoute.length;
    var uploads = [
        [mesh.PARTS.roadsLow || mesh.PARTS.roads, scene.roadsLow || scene.roads],
        [mesh.PARTS.roadsHighStroke, scene.roadsHighStroke],
        [mesh.PARTS.roadsHigh, scene.roadsHigh],
        [mesh.PARTS.underlay, scene.underlay],
        [mesh.PARTS.glow, scene.glow],
        [mesh.PARTS.core, scene.core],
        [mesh.PARTS.car, scene.car],
    ];
    var ok = true;
    var i;
    for (i = 0; i < uploads.length; i++) {
        if (uploads[i][0] == null || !uploads[i][1]) continue;
        ok = this._cr.geometry(this._meshRef, uploads[i][0], uploads[i][1]) && ok;
    }
    if (ok) {
        this._geomOrigin = { lat: buildPose.lat, lon: buildPose.lon, heading: buildPose.heading, ts: now || pose.ts || Date.now() };
        this._geomRoute = scene.routePts || localRoute;
        this._applyFollow(mesh.followTransform(0, 0, 0));
    }
    return ok;
};

HudController.prototype._resolveRoute = function (pose, maneuver, now) {
    now = now || Date.now();
    if (this._effectiveSource() === 'demo') return this._location.route() || [];
    if (routeInfer.isFreshManual(this._location, now)) {
        this._routeKind = 'manual';
        return this._location.route() || [];
    }
    var wantNav = !!(maneuver || this._guidanceActive());
    if (!pose || !wantNav) {
        this._routeKind = 'none';
        if (!wantNav) this._heldRoute = null;
        return [];
    }
    var man = maneuver || { kind: 'turn', dir: 'STRAIGHT_ON', dist: '180', unit: 'm' };
    try {
        var fn = routeInfer.inferOrPredict || routeInfer.infer;
        var inferred = fn.call(routeInfer, this._store, pose, man);
        this._inferredReason = inferred && inferred.reason;
        if (inferred && inferred.ok && inferred.pts && inferred.pts.length >= 2) {
            this._routeKind = inferred.predicted ? 'predicted' : 'inferred';
            this._heldRoute = { pts: inferred.pts, ts: now };
            return inferred.pts;
        }
    } catch (e) {
        this._warn('route infer: ' + (e && e.message || e));
    }
    if (this._heldRoute && this._heldRoute.pts && this._heldRoute.pts.length >= 2 &&
            (now - this._heldRoute.ts) < ROUTE_HOLD_MS) {
        this._routeKind = 'held';
        return this._heldRoute.pts;
    }
    this._routeKind = 'none';
    return [];
};

HudController.prototype._tickVector = function (now, maneuver) {
    this._ensureMesh();
    this._ensureImage();
    var pose = this._location.tick(now);
    if (pose && this._store && this._store.ensureAround) this._store.ensureAround(pose);
    var prevRoute = this._currentRoutePts || [];
    this._currentRoutePts = this._resolveRoute(pose, maneuver, now);
    var routeChanged = ((this._currentRoutePts && this._currentRoutePts.length) || 0) !== (prevRoute.length || 0);
    pose = this._smoothPose(pose, now);
    var needGeom = !this._geomOrigin || routeChanged ||
        followCam.needsRebuild(this._geomOrigin, pose, now, { minDt: GEOM_MS / 1000 });
    if (pose && needGeom) {
        if (this._rebuildGeom(pose, now)) this._lastGeomAt = now;
    }
    if (this._meshRef && pose) {
        try {
            this._applyFollow(this._followForPose(pose));
            var style = ((this._settings && this._settings.mode) === 'vector-3d') ? 'net' : 'minimal';
            this._cr.set(this._meshRef, this._meshOpts(this._sceneCam || mesh.mergeCamera(null, style)));
        } catch (e) {
            this._warn('mesh set: ' + (e && e.message || e));
        }
    }
    this._uploadArrow(now, maneuver, true);
};

HudController.prototype._uploadArrow = function (now, maneuver, arrowOnly) {
    var s = this._settings || {};
    var cw = arrowOnly ? render.ARROW_W : render.CANVAS_W;
    var ch = arrowOnly ? render.ARROW_H : render.CANVAS_H;
    var key = render.frameKey({
        maneuver: maneuver,
        calibrate: !!s.calibrate,
        idleMark: !maneuver && !s.demo,
        arrowOnly: arrowOnly,
        w: cw,
        h: ch,
    });
    if (key === this._lastKey) return;
    this._lastKey = key;
    var buf = render.renderFrame({
        maneuver: maneuver,
        calibrate: !!s.calibrate,
        idleMark: !maneuver,
        arrowOnly: arrowOnly,
        w: cw,
        h: ch,
    });
    if (!this._cr || !this._imgRef) return;
    try { this._cr.pixels(this._imgRef, null, buf); } catch (e) {
        this._warn('pixels: ' + (e && e.message || e));
    }
};

HudController.prototype._tick = function () {
    var s = this._settings || {};
    if (!s.enabled) {
        if (this._imgRef && this._cr) {
            try { this._cr.set(this._imgRef, { visible: false }); } catch (e) { /* ignore */ }
        }
        if (this._meshRef && this._cr) {
            try { this._cr.set(this._meshRef, { visible: false }); } catch (e2) { /* ignore */ }
        }
        this._lastKey = 'off';
        this._lastManeuver = null;
        return;
    }
    var now = Date.now();
    if (this._effectiveSource() === 'demo') this._feedDemoLocation(now);
    var maneuver = null;
    if (s.demo) maneuver = this._demoManeuver(now);
    else maneuver = this._liveManeuver();
    this._lastManeuver = maneuver;
    this._ensureLayers();
    if (this._usesMesh()) {
        this._tickVector(now, maneuver);
        return;
    }
    if (this._meshRef) this._dropMesh();
    this._location.tick(now);
    this._uploadArrow(now, maneuver, s.mode === 'arrow-only');
};

module.exports = {
    HudController: HudController,
    DEMO: DEMO,
};
