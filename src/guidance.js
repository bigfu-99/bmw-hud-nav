'use strict';
/**
 * Live guidance reader for the HUD. Wraps nav.js (Redline / HUD Widgets
 * decoder) with a someipBuilders signals adapter, and keeps a small status
 * snapshot so the OAP page can show the current provider, turn and distance.
 */
var nav = require('./nav.js');
var signals = require('./signals.js');

function start(someipBuilders, log, opts) {
    var last = {
        provider: null,
        guidanceState: null,
        carplay: null,
        androidauto: null,
        eventError: null,
        eventsOk: false,
    };
    var T = nav.Tracker();
    var note = function (s) {
        try { if (log && log.info) log.info('guidance: ' + s); } catch (e) { /* ignore */ }
    };
    var tap = function (src, name, v, askedAt) {
        try {
            if (src === 'events') {
                if (name === 'reply') {
                    var r = T.events(v, nav.mono(), askedAt);
                    if (r && !r.stale) {
                        last.eventsOk = !!(r.ok);
                        last.eventError = r.ok ? null : (r.error || last.eventError);
                    }
                } else if (name === 'error') {
                    T.failed(v);
                    last.eventError = v;
                }
                return;
            }
            if (src === 'guidance' && name === 'guidingProvider') last.provider = v;
            if (src === 'guidance' && name === 'guidanceState') last.guidanceState = v;
            if (src === 'carplay' && name === 'projectedGuidanceActive') last.carplay = v;
            if (src === 'androidauto' && name === 'projectedGuidanceActive') last.androidauto = v;
            T.field(src, name, v, nav.mono());
        } catch (e) {
            note('tap error ' + e);
        }
    };
    var ctx = { signals: signals.create(someipBuilders, log) };
    var wanted = opts && opts.wanted ? opts.wanted : function () { return true; };
    var P = nav.probe(ctx, note, tap, {
        wanted: wanted,
        routing: function () { return T.routing(); },
    });

    function view(mode) {
        try {
            return T.view(mode || 'route', nav.mono());
        } catch (e) {
            return { show: null, giveWay: false };
        }
    }

    function status() {
        var v = view('route');
        var show = v && v.show ? v.show : null;
        var provider = last.provider;
        if (last.carplay === true) provider = provider || 'CAR_PLAY';
        else if (last.androidauto === true) provider = provider || 'ANDROID_AUTO';
        return {
            routing: !!T.routing(),
            provider: provider,
            guidanceState: last.guidanceState,
            carplay: last.carplay,
            androidauto: last.androidauto,
            show: show,
            giveWay: !!(v && v.giveWay),
            mismatch: !!(v && v.mismatch),
            describe: show ? nav.describe(show) : (v && v.mismatch ? 'provider mismatch' : (v && v.giveWay ? 'give way' : 'none')),
            error: last.eventError || (T.error && T.error()) || null,
            eventsOk: last.eventsOk,
        };
    }

    return {
        view: view,
        status: status,
        routing: function () { return T.routing(); },
        stop: function () { try { P.stop(); } catch (e) { /* ignore */ } },
    };
}

module.exports = {
    start: start,
    describe: nav.describe,
    metres: nav.metres,
    formatEvent: nav.describe,
};
