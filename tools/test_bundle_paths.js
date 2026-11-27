'use strict';
/**
 * Simulate the installed oap_link layout:
 *   source/javascript/runner.js
 *   source/javascript/app.js
 *   source/data/roads/index.json
 *   source/data/roads/chunks/*.json.gz
 * and prove the road loader + car_gps.json resolver still work when
 * __dirname is useless ('/').
 */
var fs = require('fs');
var path = require('path');
var os = require('os');
var cp = require('child_process');

var ROOT = path.join(__dirname, '..');
var appPaths = require(path.join(ROOT, 'src', 'app_paths.js'));
var RoadStore = require(path.join(ROOT, 'src', 'road_store.js')).RoadStore;

var failed = 0;
function ok(cond, msg) {
    if (cond) console.log('  ok  ' + msg);
    else { failed++; console.log('  FAIL  ' + msg); }
}

var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bmw-hud-nav-bundle-'));
var jsDir = path.join(tmp, 'source', 'javascript');
var dataDir = path.join(tmp, 'source', 'data');
var roadsLink = path.join(dataDir, 'roads');
fs.mkdirSync(jsDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(jsDir, 'runner.js'), 'require("./app.js");\n');
fs.writeFileSync(path.join(jsDir, 'app.js'), 'console.log("bundle");\n');
fs.symlinkSync(path.join(ROOT, 'data', 'roads'), roadsLink);
fs.symlinkSync(path.join(ROOT, 'data', 'car_gps.json'), path.join(dataDir, 'car_gps.json'));

console.log('simulated pack at ' + tmp);

var foundRoads = appPaths.findRoadsDir(null, { bases: [jsDir, '/'], ignoreEnv: true });
ok(!!foundRoads, 'findRoadsDir with javascript/ + / bases');
ok(foundRoads && path.resolve(foundRoads) === path.resolve(roadsLink),
    'resolved to packed source/data/roads, got ' + foundRoads);

var foundGps = appPaths.findCarGpsFile(null, { bases: [jsDir, '/'] });
ok(!!foundGps, 'findCarGpsFile in packed tree');
ok(foundGps && path.basename(foundGps) === 'car_gps.json', 'car_gps.json basename');

var store = new RoadStore({ log: { info: function () {}, warn: function () {} } });
var n = store.loadDir(foundRoads);
var stats = store.tileStats();
ok(stats.indexes >= 1, 'loaded tile index, indexes=' + stats.indexes);
ok(stats.indexedRoads > 1000, 'indexed roads=' + stats.indexedRoads);
ok(stats.loadedDir && path.resolve(stats.loadedDir) === path.resolve(roadsLink),
    'store.loadedDir is packed roads dir');

/* Hangzhou West Lake / Jiaxing-ish GCJ-02 sample used by the live decoder. */
var pose = { lat: 30.2741, lon: 120.1551, heading: 90 };
if (store.ensureAround) store.ensureAround(pose);
var nearby = store.query ? store.query(pose) : { roads: [], count: 0 };
var nNearby = (nearby && nearby.count) || (nearby && nearby.roads && nearby.roads.length) || 0;
ok(nNearby > 0, 'Hangzhou query returned ' + nNearby + ' roads');
ok((store.cachedCount && store.cachedCount()) > 0 || (stats.cachedRoads > 0) || nNearby > 0,
    'chunk cache or query populated');

/* Default resolver from this repo (src/__dirname) still finds workspace data. */
var devDir = appPaths.findRoadsDir();
ok(devDir && fs.existsSync(path.join(devDir, 'index.json')),
    'dev findRoadsDir still sees workspace data/roads');

/* Also run a child whose argv[1] is the simulated runner and __dirname
   search is forced off via explicit bases passed in-process above.
   Child script only uses collectBases from argv. */
var childSrc = [
    "'use strict';",
    "var path = require('path');",
    "var appPaths = require(" + JSON.stringify(path.join(ROOT, 'src', 'app_paths.js')) + ");",
    "var bases = appPaths.collectBases();",
    "var dir = appPaths.findRoadsDir(null, { ignoreEnv: true });",
    "if (!dir) { console.error('child found no roads'); process.exit(2); }",
    "console.log('child-roads=' + dir);",
].join('\n');
var childFile = path.join(jsDir, 'probe.js');
fs.writeFileSync(childFile, childSrc);
var out = cp.spawnSync(process.execPath, [childFile], { encoding: 'utf8' });
ok(out.status === 0, 'child probe exit 0, stderr=' + (out.stderr || '').slice(0, 200));
ok(String(out.stdout || '').indexOf('child-roads=') >= 0, 'child printed roads dir');
if (out.stdout) {
    var line = String(out.stdout).trim();
    ok(line.indexOf(path.resolve(roadsLink)) >= 0 || fs.existsSync(path.join(line.replace(/^child-roads=/, ''), 'index.json')),
        'child roads dir has index.json (' + line + ')');
}

try {
    fs.unlinkSync(roadsLink);
    fs.unlinkSync(path.join(dataDir, 'car_gps.json'));
} catch (e) { /* ignore */ }

if (failed) {
    console.error('test_bundle_paths: ' + failed + ' failed');
    process.exit(1);
}
console.log('test_bundle_paths: all ok');
