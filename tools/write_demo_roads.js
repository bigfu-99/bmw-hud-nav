'use strict';
var fs = require('fs');
var path = require('path');
var world = require('../src/demo_world.js');
var coords = require('../src/coords.js');

var outDir = path.join(__dirname, '..', 'data', 'roads');
var json = world.toJson();
/* Build a cell index so the head unit does not scan every road. */
var cell = json.cell || 0.01;
var cells = {};
json.roads.forEach(function (r) {
    var seen = {};
    (r.pts || []).forEach(function (p) {
        var k = coords.cellKey(p[1], p[0], cell);
        if (seen[k]) return;
        seen[k] = 1;
        if (!cells[k]) cells[k] = { ids: [] };
        cells[k].ids.push(r.id);
    });
});
json.cells = cells;
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
var file = path.join(outDir, 'demo.json');
fs.writeFileSync(file, JSON.stringify(json));
console.log('wrote ' + file + '  roads=' + json.roads.length + '  cells=' + Object.keys(cells).length +
    '  bytes=' + fs.statSync(file).size);
