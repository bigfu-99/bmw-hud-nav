'use strict';
/**
 * Thin adapter so nav.js can talk to the head unit the same way the kit
 * does (ctx.signals.watch / proxy / call), using oap-sdk someipBuilders.
 *
 * watch(iface, inst, handlers) -> Promise<{ shutdown, error, available }>
 * proxy(iface, inst) -> Promise<typedProxy>
 * call(proxy, method, args, timeoutMs) -> Promise<reply>
 */

function create(someipBuilders, log) {
    function note(msg) {
        try { if (log && log.info) log.info(msg); } catch (e) { /* ignore */ }
    }

    function watch(iface, inst, handlers) {
        if (!someipBuilders || typeof someipBuilders.buildTypedProxy !== 'function') {
            return Promise.resolve({ shutdown: function () {}, error: 'no someipBuilders', available: false });
        }
        var proxy = null;
        return Promise.resolve()
            .then(function () { return someipBuilders.buildTypedProxy(iface, inst); })
            .then(function (p) { proxy = p; return p.init ? p.init() : p; })
            .then(function () {
                if (proxy.waitUntilAvailable) {
                    return Promise.resolve(proxy.waitUntilAvailable()).catch(function () { return proxy; });
                }
                return proxy;
            })
            .then(function () {
                var unsub = [];
                Object.keys(handlers || {}).forEach(function (field) {
                    var attr = proxy[field];
                    if (!attr) {
                        note('signals: ' + iface + ' has no ' + field);
                        return;
                    }
                    var handler = handlers[field];
                    try {
                        if (typeof attr.subscribe === 'function') {
                            var sub = attr.subscribe(function (v) {
                                try { handler(v); } catch (e) { note('signals tap error: ' + e); }
                            });
                            unsub.push(function () {
                                try {
                                    if (typeof attr.unsubscribe === 'function') attr.unsubscribe();
                                    else if (sub && typeof sub.then === 'function') { /* subscription promise */ }
                                    else if (sub && typeof sub === 'function') sub();
                                } catch (e) { /* gone */ }
                            });
                        }
                        if (typeof attr.getValue === 'function') {
                            Promise.resolve(attr.getValue()).then(function (v) {
                                try { handler(v); } catch (e) { /* ignore */ }
                            }).catch(function () { /* no initial value */ });
                        }
                    } catch (e) {
                        note('signals subscribe ' + field + ' failed: ' + e);
                    }
                });
                return {
                    shutdown: function () {
                        unsub.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
                        try { if (proxy && proxy.shutdown) proxy.shutdown(); } catch (e) { /* ignore */ }
                    },
                    error: null,
                    available: true,
                };
            })
            .catch(function (err) {
                return { shutdown: function () {}, error: err, available: false };
            });
    }

    function proxy(iface, inst) {
        if (!someipBuilders || typeof someipBuilders.buildTypedProxy !== 'function') {
            return Promise.reject(new Error('no someipBuilders'));
        }
        return Promise.resolve()
            .then(function () { return someipBuilders.buildTypedProxy(iface, inst); })
            .then(function (p) { return p.init ? Promise.resolve(p.init()).then(function () { return p; }) : p; });
    }

    function call(p, method, args, timeoutMs) {
        if (!p || typeof p[method] !== 'function') {
            return Promise.reject(new Error('no method ' + method));
        }
        var result = p[method](args);
        if (timeoutMs && result && typeof result.then === 'function' && typeof Promise.race === 'function') {
            return Promise.race([
                result,
                new Promise(function (_, reject) {
                    setTimeout(function () { reject(new Error('timeout ' + method)); }, timeoutMs);
                }),
            ]);
        }
        return Promise.resolve(result);
    }

    return { watch: watch, proxy: proxy, call: call };
}

module.exports = { create: create };
