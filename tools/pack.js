'use strict';
/**
 * Pack a mgu-store source package: mgu-app.json at the archive root,
 * src/ modules, and the staged tree under package/ (including
 * package/data, package/npm-shrinkwrap.json). README/LICENSE/icon at
 * the root are extras the linker ignores. After packing, the tree is
 * copied and a dummy javascript/ is added to confirm official
 * oap_pack.pack() (files[] expansion, flat OAP tgz) would succeed.
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var cp = require('child_process');
var os = require('os');

var ROOT = path.join(__dirname, '..');
var VERSION = '2.4.9';
var OUT = path.join(ROOT, 'dist', 'bmw_hud_nav@' + VERSION + '.tgz');
var SKIP_DATA = {
    _fetch_cache: true,
    '.git': true,
    '.DS_Store': true,
    'someip_gnss_extract.txt': true
};

var INCLUDE = [
    'mgu-app.json',
    'README.md',
    'LICENSE',
    'NOTICE',
    'icon.png',
    'preview.png',
    'preview_vector3d.png',
    'preview_vector3d_v23.png',
    'package',
    'src'
];

function skipName(name) {
    if (name === '.DS_Store' || name.indexOf('._') === 0) return true;
    if (SKIP_DATA[name]) return true;
    if (name === 'tiles' || name === 'index.v1.json') return true;
    if (name.indexOf('.osm.pbf') >= 0) return true;
    return false;
}

function walk(rel) {
    var full = path.join(ROOT, rel);
    var st = fs.statSync(full);
    if (st.isFile()) return [rel];
    var out = [];
    fs.readdirSync(full).sort().forEach(function (name) {
        if (skipName(name)) return;
        out = out.concat(walk(path.join(rel, name)));
    });
    return out;
}

function rmrf(p) {
    if (!fs.existsSync(p)) return;
    var st = fs.lstatSync(p);
    if (st.isDirectory()) {
        fs.readdirSync(p).forEach(function (n) { rmrf(path.join(p, n)); });
        fs.rmdirSync(p);
    } else {
        fs.unlinkSync(p);
    }
}

function mkdirp(d) {
    if (fs.existsSync(d)) return;
    mkdirp(path.dirname(d));
    fs.mkdirSync(d);
}

function copyFile(src, dest) {
    mkdirp(path.dirname(dest));
    fs.writeFileSync(dest, fs.readFileSync(src));
}

function syncDir(fromRel, toRel) {
    var from = path.join(ROOT, fromRel);
    if (!fs.existsSync(from)) return;
    function walkCopy(rel) {
        var src = path.join(from, rel);
        var st = fs.lstatSync(src);
        var name = path.basename(rel || from);
        if (skipName(name)) return;
        if (st.isDirectory()) {
            fs.readdirSync(src).sort().forEach(function (n) {
                walkCopy(rel ? path.join(rel, n) : n);
            });
            return;
        }
        if (st.isSymbolicLink()) {
            throw new Error('symlink not allowed in package tree: ' + fromRel + '/' + rel);
        }
        copyFile(src, path.join(ROOT, toRel, rel));
    }
    walkCopy('');
}

function syncPackageData() {
    var dest = path.join(ROOT, 'package', 'data');
    rmrf(dest);
    syncDir('data', path.join('package', 'data'));
    var index = path.join(dest, 'roads', 'index.json');
    if (!fs.existsSync(index)) {
        throw new Error('package/data/roads/index.json missing after sync');
    }
}

function ustar(name, data, mtime) {
    var buf = Buffer.alloc(512);
    var nam = name;
    if (nam.length > 100) throw new Error('name too long: ' + nam);
    buf.write(nam, 0, 'utf8');
    buf.write('0000644\0', 100, 'ascii');
    buf.write('0000000\0', 108, 'ascii');
    buf.write('0000000\0', 116, 'ascii');
    var size = data.length.toString(8);
    while (size.length < 11) size = '0' + size;
    buf.write(size + '\0', 124, 'ascii');
    var mt = mtime.toString(8);
    while (mt.length < 11) mt = '0' + mt;
    buf.write(mt + '\0', 136, 'ascii');
    buf.write('        ', 148, 'ascii');
    buf.write('0', 156, 'ascii');
    buf.write('ustar\0', 257, 'ascii');
    buf.write('00', 263, 'ascii');
    var sum = 0;
    var i;
    for (i = 0; i < 512; i++) sum += buf[i];
    var chk = sum.toString(8);
    while (chk.length < 6) chk = '0' + chk;
    buf.write(chk + '\0 ', 148, 'ascii');
    var pad = (512 - (data.length % 512)) % 512;
    return Buffer.concat([buf, data, Buffer.alloc(pad)]);
}


function measureDu(dir) {
    var logical = 0;
    var blocks = 0;
    var files = 0;
    (function walk(d) {
        fs.readdirSync(d).forEach(function (name) {
            if (name === '.DS_Store' || name.indexOf('._') === 0) return;
            var p = path.join(d, name);
            var st = fs.lstatSync(p);
            if (st.isDirectory()) { walk(p); return; }
            files += 1;
            logical += st.size;
            blocks += Math.ceil(st.size / 4096) * 4096;
        });
    }(dir));
    return { logical: logical, blocks: blocks, files: files };
}

function validateSourceList(files) {
    var need = [
        'mgu-app.json',
        'package/package.json',
        'package/npm-shrinkwrap.json',
        'package/data/roads/index.json',
        'package/data/car_gps.json',
        'package/npm-shrinkwrap.json',
        'src/hud_nav_app.js'
    ];
    need.forEach(function (n) {
        if (files.indexOf(n) < 0) throw new Error('source tgz missing ' + n);
    });
    var chunkFiles = files.filter(function (n) { return n.indexOf('package/data/roads/chunks/') === 0; });
    if (chunkFiles.length < 50) throw new Error('source tgz has too few chunks: ' + chunkFiles.length);
    if (files.some(function (n) { return n.indexOf('package/data/roads/tiles/') === 0; })) {
        throw new Error('source tgz must not include uncompressed tiles/');
    }
    if (files.some(function (n) { return n.indexOf('index.v1.json') >= 0; })) {
        throw new Error('source tgz must not include index.v1.json');
    }
    files.forEach(function (n) {
        if (n === 'data' || n.indexOf('data/') === 0) {
            throw new Error('root-level data/ must not be packed; use package/data/: ' + n);
        }
        if (n.indexOf('someip_gnss_extract') >= 0 || n.indexOf('.osm.pbf') >= 0) {
            throw new Error('secret/cache file packed: ' + n);
        }
    });
}

function validateAfterBuild(srcTgz) {
    var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-pack-'));
    try {
        cp.execFileSync('tar', ['-xzf', srcTgz, '-C', tmp]);
        var mgu = JSON.parse(fs.readFileSync(path.join(tmp, 'mgu-app.json'), 'utf8'));
        var pkg = JSON.parse(fs.readFileSync(path.join(tmp, mgu.tree, 'package.json'), 'utf8'));
        if (pkg.name !== mgu.id || pkg.version !== mgu.version) {
            throw new Error('mgu-app.json / package.json version mismatch');
        }
        if (pkg.version !== VERSION) throw new Error('expected version ' + VERSION + ', got ' + pkg.version);
        var wrap = JSON.parse(fs.readFileSync(path.join(tmp, mgu.tree, 'npm-shrinkwrap.json'), 'utf8'));
        if (wrap.lockfileVersion !== 1) throw new Error('shrinkwrap lockfileVersion');
        if (!wrap.dependencies || Object.keys(wrap.dependencies).length !== 0) {
            throw new Error('shrinkwrap must have empty dependencies, like official apps');
        }
        if (pkg.files.indexOf('npm-shrinkwrap.json') < 0) {
            throw new Error('files[] must list npm-shrinkwrap.json');
        }
        if (pkg.files.indexOf('data') < 0) {
            throw new Error('files[] must list data');
        }
        var work = path.join(tmp, 'built-tree');
        mkdirp(work);
        // copy tree as oap_link.build() does
        function copyTree(from, to) {
            function walkRel(rel) {
                var src = path.join(from, rel);
                var st = fs.statSync(src);
                if (st.isDirectory()) {
                    fs.readdirSync(src).forEach(function (n) {
                        if (n === '.DS_Store' || n.indexOf('._') === 0) return;
                        walkRel(rel ? path.join(rel, n) : n);
                    });
                    return;
                }
                var dest = path.join(to, rel);
                mkdirp(path.dirname(dest));
                fs.writeFileSync(dest, fs.readFileSync(src));
            }
            walkRel('');
        }
        copyTree(path.join(tmp, mgu.tree), work);
        mkdirp(path.join(work, 'javascript'));
        fs.writeFileSync(path.join(work, 'javascript', 'app.js'), 'module.exports = {};\n');
        fs.writeFileSync(path.join(work, 'javascript', 'runner.js'), 'require("./app.js");\n');
        fs.writeFileSync(path.join(work, 'javascript', 'build.json'), '{"name":"bmw_hud_nav","version":"' + VERSION + '"}\n');
        pkg.files.forEach(function (entry) {
            var full = path.join(work, entry);
            if (!fs.existsSync(full)) {
                throw new Error('after simulated oap_link.build, files[] entry missing: ' + entry);
            }
        });
        var officialPack = '/tmp/mgu-store-docs/oap_pack.js';
        if (fs.existsSync(officialPack)) {
            var pack = require(officialPack).pack;
            var built = path.join(tmp, 'bmw_hud_nav@' + VERSION + '.built.tgz');
            var packed = pack(work, built);
            if (packed.indexOf('npm-shrinkwrap.json') < 0) {
                throw new Error('official oap_pack omitted npm-shrinkwrap.json');
            }
            if (packed.indexOf('data/roads/index.json') < 0) {
                throw new Error('official oap_pack omitted data/roads/index.json');
            }
            if (packed.indexOf('javascript/app.js') < 0) {
                throw new Error('official oap_pack omitted javascript/app.js');
            }
            if (packed.some(function (n) { return n === 'package' || n.indexOf('package/') === 0; })) {
                throw new Error('built OAP tgz must be flat, no package/ prefix');
            }
            var listing = cp.execFileSync('tar', ['-tzf', built], { encoding: 'utf8' }).trim().split('\n');
            if (listing.indexOf('package.json') < 0) {
                throw new Error('built tgz has no root package.json');
            }
            if (listing.some(function (n) { return n.indexOf('data/roads/tiles/') === 0; })) {
                throw new Error('built tgz still contains uncompressed data/roads/tiles');
            }
            var chunkN = listing.filter(function (n) { return n.indexOf('data/roads/chunks/') === 0 && /\.json\.gz$/.test(n); }).length;
            if (chunkN < 50) throw new Error('built tgz has too few gzip chunks: ' + chunkN);
            var builtDir = path.join(tmp, 'built-unpacked');
            mkdirp(builtDir);
            cp.execFileSync('tar', ['-xzf', built, '-C', builtDir], { stdio: 'pipe' });
            var du = measureDu(builtDir);
            console.log('official oap_pack simulation ok: ' + packed.length + ' files, ' +
                chunkN + ' gzip chunks, shrinkwrap + data + javascript present, flat layout');
            console.log('built unpack logical ' + du.logical + ' B (' + (du.logical / 1048576).toFixed(2) +
                ' MB), 4k-du ' + du.blocks + ' B (' + (du.blocks / 1048576).toFixed(2) + ' MB), files ' + du.files);
            if (du.blocks > 8 * 1048576) {
                throw new Error('built 4k disk usage ' + du.blocks + ' exceeds 8 MB quota target');
            }
        } else {
            console.log('official oap_pack.js not found, skipped pack() simulation (files[] still checked)');
        }
    } finally {
        rmrf(tmp);
    }
}

function main() {
    syncPackageData();
    var files = [];
    INCLUDE.forEach(function (rel) {
        if (!fs.existsSync(path.join(ROOT, rel))) return;
        files = files.concat(walk(rel));
    });
    files.sort();
    validateSourceList(files);
    var mtime = Math.floor(Date.UTC(2026, 10, 28) / 1000); // 2026-11-28
    var parts = [];
    files.forEach(function (rel) {
        var data = fs.readFileSync(path.join(ROOT, rel));
        parts.push(ustar(rel.split(path.sep).join('/'), data, mtime));
    });
    parts.push(Buffer.alloc(1024));
    var tar = Buffer.concat(parts);
    var gz = zlib.gzipSync(tar, { level: 9 });
    gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0;
    gz[9] = 3;
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, gz);
    console.log('packed ' + files.length + ' files -> ' + OUT + ' (' + gz.length + ' bytes)');
    validateAfterBuild(OUT);
    // do not leave a 39 MB duplicate of the tiles in the source tree
    rmrf(path.join(ROOT, 'package', 'data'));
}

main();
