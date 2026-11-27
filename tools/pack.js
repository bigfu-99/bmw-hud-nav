'use strict';
/**
 * Pack a mgu-store source package: mgu-app.json at the archive root,
 * plus package/, src/, README, LICENSE, NOTICE, icon, preview.
 * ustar, owner 0:0, no macOS junk, gzip.
 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');

var ROOT = path.join(__dirname, '..');
var OUT = path.join(ROOT, 'dist', 'bmw_hud_nav@2.4.1.tgz');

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
    'src',
    'data',
];

function walk(rel) {
    var full = path.join(ROOT, rel);
    var st = fs.statSync(full);
    if (st.isFile()) return [rel];
    var out = [];
    fs.readdirSync(full).sort().forEach(function (name) {
        if (name === '.DS_Store' || name.indexOf('._') === 0) return;
        if (name === '_fetch_cache' || name === '.git') return;
        if (name === 'someip_gnss_extract.txt') return;
        if (name.indexOf('.osm.pbf') >= 0) return;
        out = out.concat(walk(path.join(rel, name)));
    });
    return out;
}

function ustar(name, data, mtime) {
    var buf = Buffer.alloc(512);
    var nam = name;
    if (nam.length > 100) throw new Error('name too long: ' + nam);
    buf.write(nam, 0, 'utf8');
    buf.write('0000644\0', 100, 'ascii'); // mode
    buf.write('0000000\0', 108, 'ascii'); // uid
    buf.write('0000000\0', 116, 'ascii'); // gid
    var size = data.length.toString(8);
    while (size.length < 11) size = '0' + size;
    buf.write(size + '\0', 124, 'ascii');
    var mt = mtime.toString(8);
    while (mt.length < 11) mt = '0' + mt;
    buf.write(mt + '\0', 136, 'ascii');
    buf.write('        ', 148, 'ascii'); // chksum placeholder
    buf.write('0', 156, 'ascii'); // typefile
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

function main() {
    var files = [];
    INCLUDE.forEach(function (rel) {
        if (!fs.existsSync(path.join(ROOT, rel))) return;
        files = files.concat(walk(rel));
    });
    files.sort();
    var mtime = Math.floor(Date.UTC(2026, 10, 28) / 1000); // 2026-11-27
    var parts = [];
    files.forEach(function (rel) {
        var data = fs.readFileSync(path.join(ROOT, rel));
        // tar members should use forward slashes
        parts.push(ustar(rel.split(path.sep).join('/'), data, mtime));
    });
    parts.push(Buffer.alloc(1024)); // two zero blocks
    var tar = Buffer.concat(parts);
    var gz = zlib.gzipSync(tar, { level: 9 });
    // force gzip OS byte to Unix (3) and zero mtime for a stabler artifact
    gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0;
    gz[9] = 3;
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, gz);
    console.log('packed ' + files.length + ' files -> ' + OUT + ' (' + gz.length + ' bytes)');
}

main();
