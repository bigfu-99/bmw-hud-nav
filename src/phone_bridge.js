'use strict';
/**
 * Lightweight HTTP bridge on the head unit. Default port 18777.
 * Phone on the car Wi-Fi opens http://172.16.222.97:18777 and either
 * streams Geolocation or POSTs /api/pose and /api/route (Shortcuts /
 * a companion app).
 *
 * iOS Safari usually refuses navigator.geolocation on plain HTTP (except
 * sometimes a local IP). If Start does nothing, use an iOS Shortcut to
 * POST JSON to /api/pose, or open the page via a local HTTPS reverse
 * proxy. The APIs themselves are plain HTTP and work from Shortcuts.
 */
var http = require('http');
var os = require('os');
var coords = require('./coords.js');

var DEFAULT_PORT = 18777;
var MAX_BODY = 1024 * 1024;

function localAddresses() {
    var out = [];
    var ifs;
    try { ifs = os.networkInterfaces(); } catch (e) { return ['172.16.222.97']; }
    Object.keys(ifs).forEach(function (name) {
        (ifs[name] || []).forEach(function (a) {
            if (a && a.family === 'IPv4' && !a.internal) out.push(a.address);
        });
    });
    if (out.indexOf('172.16.222.97') < 0) out.push('172.16.222.97');
    return out;
}

function pageHtml(port, addrs) {
    var urlList = addrs.map(function (a) {
        return 'http://' + a + ':' + port;
    }).join('  ·  ');
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/>' +
        '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/>' +
        '<title>HUD Nav 定位推送</title><style>' +
        'body{margin:0;background:#0b0d10;color:#e8edf1;font:16px/1.45 -apple-system,Helvetica,Arial,sans-serif}' +
        'main{max-width:520px;margin:0 auto;padding:20px 16px 48px}' +
        'h1{font-size:20px;font-weight:650;margin:0 0 8px}' +
        'p,li{color:#b7c0c8} .ok{color:#6BFFB8} .bad{color:#ff8a7a} .muted{color:#7d878f;font-size:13px}' +
        'button,textarea,input{font:inherit;border-radius:10px;border:0}' +
        'button{background:#1c8f5a;color:#fff;padding:12px 18px;margin:6px 8px 6px 0}' +
        'button.sec{background:#243038}' +
        'textarea,input{width:100%;box-sizing:border-box;background:#171d22;color:#e8edf1;padding:10px;margin:6px 0}' +
        'pre{background:#171d22;padding:10px;border-radius:10px;white-space:pre-wrap;font-size:13px}' +
        '</style></head><body><main>' +
        '<h1>BMW HUD Nav · 手机推定位</h1>' +
        '<p class="muted">本页由车机 ' + urlList + ' 提供。把手机连到车机 Wi-Fi / 热点后打开即可。</p>' +
        '<p><button id="btn">开始推送定位</button>' +
        '<button id="stop" class="sec">停止</button></p>' +
        '<pre id="st">尚未开始</pre>' +
        '<h1>粘贴高德路线 polyline（可选）</h1>' +
        '<p class="muted">格式 lon,lat;lon,lat;... 或 JSON 数组 [[lon,lat], [lon,lat]]。坐标系默认 GCJ-02。</p>' +
        '<input id="name" placeholder="目的地名称（可选）"/>' +
        '<textarea id="poly" rows="4" placeholder="121.47,31.23;121.48,31.24"></textarea>' +
        '<p><button id="send">发送路线</button><button id="clr" class="sec">清除路线</button></p>' +
        '<p class="muted">iOS 快捷指令或伴侣 App：<br/>' +
        'POST /api/pose　JSON { "lat", "lon", "heading", "speed", "crs": "WGS-84" 或 "GCJ-02" }<br/>' +
        'POST /api/route　JSON { "polyline": "...", "name": "...", "crs": "GCJ-02" }<br/>' +
        'GET /api/status　查看车机当前定位与路线。<br/>' +
        '注意：iOS Safari 在普通 HTTP 下常常禁止浏览器定位。若「开始」无效，请用快捷指令向 /api/pose 推送，或给本页套一层本机 HTTPS。Android Chrome 在局域网 HTTP 上通常可以直接定位。</p>' +
        '<script>' +
        '(function(){' +
        'var running=false,watch=null,ori=null,timer=null;' +
        'var st=document.getElementById("st");' +
        'function show(t, cls){ st.className=cls||""; st.textContent=t; }' +
        'function lastHeading(){ return ori; }' +
        'function onOri(e){' +
        '  if(e && typeof e.webkitCompassHeading==="number" && isFinite(e.webkitCompassHeading))' +
        '    ori=e.webkitCompassHeading;' +
        '  else if(e && typeof e.alpha==="number")' +
        '    ori=((360 - e.alpha)+360)%360;' +
        '}' +
        'function hookOri(){' +
        '  if(window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission){' +
        '    DeviceOrientationEvent.requestPermission().then(function(s){' +
        '      if(s==="granted") window.addEventListener("deviceorientation", onOri, true);' +
        '    }).catch(function(){});' +
        '  } else if(window.DeviceOrientationEvent){' +
        '    window.addEventListener("deviceorientation", onOri, true);' +
        '  }' +
        '}' +
        'function post(path, body, cb){' +
        '  var x=new XMLHttpRequest();' +
        '  x.open("POST", path, true);' +
        '  x.setRequestHeader("Content-Type","application/json");' +
        '  x.onreadystatechange=function(){ if(x.readyState===4 && cb) cb(x.status, x.responseText); };' +
        '  x.send(JSON.stringify(body));' +
        '}' +
        'function sendPose(pos){' +
        '  var c=pos.coords;' +
        '  var heading=c.heading;' +
        '  if(!(typeof heading==="number" && isFinite(heading))) heading=lastHeading();' +
        '  var body={ lat:c.latitude, lon:c.longitude, heading:heading, speed:c.speed, crs:"WGS-84", ts:Date.now() };' +
        '  post("/api/pose", body, function(code, text){' +
        '    var msg="lat "+c.latitude.toFixed(6)+"  lon "+c.longitude.toFixed(6);' +
        '    if(typeof heading==="number") msg+="\\nheading "+heading.toFixed(1)+"°";' +
        '    if(typeof c.speed==="number" && isFinite(c.speed)) msg+="  "+(c.speed*3.6).toFixed(1)+" km/h";' +
        '    msg+="\\nPOST /api/pose "+code;' +
        '    show(msg, code>=200 && code<300 ? "ok" : "bad");' +
        '  });' +
        '}' +
        'document.getElementById("btn").onclick=function(){' +
        '  hookOri();' +
        '  if(!navigator.geolocation){ show("此浏览器没有 Geolocation。请用快捷指令 POST /api/pose。","bad"); return; }' +
        '  running=true;' +
        '  show("正在请求定位权限…");' +
        '  watch=navigator.geolocation.watchPosition(function(pos){' +
        '    if(running) sendPose(pos);' +
        '  }, function(err){' +
        '    show("定位失败："+(err && err.message ? err.message : err)+"\\n若是 iOS HTTP 限制，请改用快捷指令。","bad");' +
        '  }, { enableHighAccuracy:true, maximumAge:500, timeout:8000 });' +
        '};' +
        'document.getElementById("stop").onclick=function(){' +
        '  running=false;' +
        '  if(watch!=null && navigator.geolocation.clearWatch) navigator.geolocation.clearWatch(watch);' +
        '  watch=null;' +
        '  show("已停止");' +
        '};' +
        'document.getElementById("send").onclick=function(){' +
        '  var poly=document.getElementById("poly").value;' +
        '  var name=document.getElementById("name").value;' +
        '  var body={ polyline:poly, name:name, crs:"GCJ-02" };' +
        '  try{ var j=JSON.parse(poly); if(j) body.polyline=j; }catch(e){}' +
        '  post("/api/route", body, function(code, text){ show("路线 "+code+" "+text, code>=200&&code<300?"ok":"bad"); });' +
        '};' +
        'document.getElementById("clr").onclick=function(){' +
        '  post("/api/route", { polyline:[], name:"" }, function(code,text){ show("已清除路线 "+code,"ok"); });' +
        '};' +
        '})();</script></main></body></html>';
}

function readBody(req, cb) {
    var chunks = [];
    var n = 0;
    req.on('data', function (c) {
        n += c.length;
        if (n > MAX_BODY) {
            cb(new Error('body too large'));
            req.destroy();
            return;
        }
        chunks.push(c);
    });
    req.on('end', function () {
        var raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return cb(null, {});
        try { cb(null, JSON.parse(raw)); } catch (e) { cb(e); }
    });
    req.on('error', cb);
}

function send(res, code, body, type) {
    var data = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(code, {
        'Content-Type': (type || 'application/json; charset=utf-8'),
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Cache-Control': 'no-store',
    });
    res.end(data);
}

function PhoneBridge(opts) {
    opts = opts || {};
    this._log = opts.log || { info: function () {}, warn: function () {}, error: function () {} };
    this._port = opts.port > 0 ? opts.port : DEFAULT_PORT;
    this._host = opts.host || '0.0.0.0';
    this._location = opts.location;
    this._statusExtra = typeof opts.statusExtra === 'function' ? opts.statusExtra : function () { return {}; };
    this._onPose = typeof opts.onPose === 'function' ? opts.onPose : null;
    this._onRoute = typeof opts.onRoute === 'function' ? opts.onRoute : null;
    this._server = null;
    this._lastPoseAt = 0;
    this._posts = 0;
    this._error = null;
}

PhoneBridge.prototype.port = function () { return this._port; };

PhoneBridge.prototype.listening = function () { return !!this._server; };

PhoneBridge.prototype.setLocation = function (loc) { this._location = loc; };

PhoneBridge.prototype._handle = function (req, res) {
    var self = this;
    var url = (req.url || '/').split('?')[0];
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
        return send(res, 200, pageHtml(this._port, localAddresses()), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url === '/api/status') {
        var loc = this._location ? this._location.status() : {};
        var extra = {};
        try { extra = this._statusExtra() || {}; } catch (e) { extra = {}; }
        var body = {
            ok: true,
            port: this._port,
            addresses: localAddresses(),
            lastPoseAt: this._lastPoseAt,
            posts: this._posts,
            location: loc,
        };
        Object.keys(extra).forEach(function (k) { body[k] = extra[k]; });
        return send(res, 200, body);
    }
    if (req.method === 'POST' && url === '/api/pose') {
        return readBody(req, function (err, json) {
            if (err) return send(res, 400, { ok: false, error: String(err.message || err) });
            var pose = null;
            try {
                if (self._location) pose = self._location.push(json, 'phone');
            } catch (e) {
                return send(res, 400, { ok: false, error: e && e.message || String(e) });
            }
            if (!pose) return send(res, 400, { ok: false, error: 'invalid lat/lon' });
            self._lastPoseAt = Date.now();
            self._posts += 1;
            if (self._onPose) try { self._onPose(pose); } catch (e2) { /* ignore */ }
            return send(res, 200, { ok: true, pose: pose });
        });
    }
    if (req.method === 'POST' && url === '/api/route') {
        return readBody(req, function (err, json) {
            if (err) return send(res, 400, { ok: false, error: String(err.message || err) });
            var raw = json.polyline != null ? json.polyline : json.route;
            if (raw == null) raw = json.path;
            var pts = coords.parsePolyline(raw);
            var n = 0;
            try {
                if (self._location) n = self._location.setRoute(pts, json.name || json.destination || '', json.crs);
                else n = pts.length;
            } catch (e) {
                return send(res, 400, { ok: false, error: e && e.message || String(e) });
            }
            if (self._onRoute) try { self._onRoute(pts, json.name); } catch (e2) { /* ignore */ }
            return send(res, 200, { ok: true, points: n, name: json.name || '' });
        });
    }
    send(res, 404, { ok: false, error: 'not found' });
};

PhoneBridge.prototype.start = function () {
    if (this._server) return this;
    var self = this;
    try {
        this._server = http.createServer(function (req, res) {
            try { self._handle(req, res); } catch (e) {
                try { send(res, 500, { ok: false, error: e && e.message || String(e) }); } catch (e2) { /* ignore */ }
            }
        });
        this._server.on('error', function (err) {
            self._error = err && err.message || String(err);
            self._log.warn('phone bridge: ' + self._error);
        });
        this._server.listen(this._port, this._host, function () {
            self._log.info('phone bridge listening on ' + self._host + ':' + self._port +
                '  try ' + localAddresses().map(function (a) { return 'http://' + a + ':' + self._port; }).join(', '));
        });
        if (this._server.unref) this._server.unref();
    } catch (e) {
        this._error = e && e.message || String(e);
        this._log.warn('phone bridge start: ' + this._error);
        this._server = null;
    }
    return this;
};

PhoneBridge.prototype.stop = function () {
    if (!this._server) return;
    try { this._server.close(); } catch (e) { /* ignore */ }
    this._server = null;
};

PhoneBridge.prototype.status = function () {
    return {
        listening: !!this._server,
        port: this._port,
        addresses: localAddresses(),
        lastPoseAt: this._lastPoseAt,
        posts: this._posts,
        error: this._error,
    };
};

module.exports = {
    PhoneBridge: PhoneBridge,
    DEFAULT_PORT: DEFAULT_PORT,
    localAddresses: localAddresses,
};
