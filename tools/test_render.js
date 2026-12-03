'use strict';
var assert = require('assert');
var render = require('../src/render.js');
var settings = require('../src/settings.js');

var cases = [
    { kind: 'turn', dir: 'STRAIGHT_ON', dist: '450', unit: 'm' },
    { kind: 'turn', dir: 'LEFT', dist: '200', unit: 'm' },
    { kind: 'roundabout', dir: 'LEFT', exit: 2, exitAngle: -60, side: 'LEFT', dist: '30', unit: 'm' },
    { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: '120', unit: 'm' },
    { kind: 'turn', dir: 'UTURN_LEFT', dist: '40', unit: 'm' },
    { kind: 'destination', dir: 'NONE', dist: '1.2', unit: 'km' },
];

assert.strictEqual(render.formatDistance(cases[0]), '450m');
assert.strictEqual(render.formatDistance(cases[1]), '200m');
assert.strictEqual(render.formatDistance({ dist: '4', unit: 'm' }), '4m');
assert.strictEqual(render.formatDistance(cases[5]), '1.2km');
assert.ok(Math.abs(render.metresOf(cases[5]) - 1200) < 1);
assert.ok(render.progressFromMetres(500) < render.progressFromMetres(30));

cases.forEach(function (m) {
    var buf = render.renderFrame({ maneuver: m, w: 360, h: 170 });
    assert.strictEqual(buf.length, 360 * 170 * 4);
    var i, lit = 0, aMax = 0;
    for (i = 3; i < buf.length; i += 4) {
        if (buf[i] > 0) lit++;
        if (buf[i] > aMax) aMax = buf[i];
    }
    assert.ok(lit > 200, 'expected drawn pixels for ' + m.dir);
    assert.ok(aMax > 200, 'expected solid marks for ' + m.dir);
    // background stays transparent black
    assert.strictEqual(buf[0] + buf[1] + buf[2] + buf[3], 0);
});

var a = render.frameKey({ maneuver: cases[0] });
var b = render.frameKey({ maneuver: cases[0] });
var c = render.frameKey({ maneuver: cases[1] });
assert.strictEqual(a, b);
assert.notStrictEqual(a, c);

var s = settings.sanitize({ x: 9.6, y: -4, scale: 2, enabled: true });
assert.strictEqual(s.y, 0);
assert.ok(s.scale <= 1.4);
var moved = settings.move(s, 'right');
assert.strictEqual(moved.x, s.x + settings.STEP_XY);

// arrow-only: narrower canvas, no left-side route ink, still a solid arrow
var ao = render.renderFrame({
    maneuver: cases[1],
    arrowOnly: true,
    w: render.ARROW_W,
    h: render.ARROW_H,
});
assert.strictEqual(ao.length, render.ARROW_W * render.ARROW_H * 4);
assert.strictEqual(ao[0] + ao[1] + ao[2] + ao[3], 0);
var j, litAo = 0, greenLeft = 0;
for (j = 0; j < ao.length; j += 4) {
    if (ao[j + 3] > 20) litAo++;
    var px = Math.floor((j / 4) % render.ARROW_W);
    if (px < 8 && ao[j + 1] > 80 && ao[j + 3] > 40) greenLeft++;
}
assert.ok(litAo > 200, 'arrow-only should draw the arrow and distance');
assert.ok(greenLeft < 20, 'arrow-only must not paint the schematic route on the left');

var kSchematic = render.frameKey({ maneuver: cases[1], arrowOnly: false });
var kArrow = render.frameKey({ maneuver: cases[1], arrowOnly: true });
assert.notStrictEqual(kSchematic, kArrow);

var switched = settings.setMode({ mode: 'minimal', x: 128, y: 104, settingsRev: 2 }, 'arrow-only');
assert.strictEqual(switched.mode, 'arrow-only');
assert.strictEqual(switched.x, settings.MODE_DEFAULTS['arrow-only'].x);
assert.strictEqual(switched.meshX, 128);
var back = settings.setMode(switched, 'minimal');
assert.strictEqual(back.mode, 'minimal');
assert.strictEqual(back.x, 128);
assert.strictEqual(back.arrowX, settings.MODE_DEFAULTS['arrow-only'].x);
assert.strictEqual(settings.DEFAULTS.mode, 'minimal');
assert.strictEqual(settings.modeLabel('minimal'), '路口简图');
assert.ok(settings.usesMesh('minimal') && settings.usesMesh('vector-3d') && !settings.usesMesh('arrow-only'));
var migrated = settings.sanitize({ mode: 'vector-3d' });
assert.strictEqual(migrated.mode, 'minimal');
assert.strictEqual(migrated.settingsRev, 3);
assert.strictEqual(migrated.y, 230);
var kept = settings.sanitize({ mode: 'vector-3d', settingsRev: 2 });
assert.strictEqual(kept.mode, 'vector-3d');
assert.strictEqual(kept.settingsRev, 3);

var sz = settings.layerSize({ mode: 'arrow-only', scale: 1, x: 540, y: 120 });
assert.strictEqual(sz.w, render.ARROW_W);
assert.strictEqual(sz.h, render.ARROW_H);

var bearing = render.roundaboutExitBearing({ type: 'roundabout', angle: -60, exit: 2, sign: -1 });
assert.strictEqual(bearing, -60);

// Inter 'm' must not grow a 1 px hairline from the neighbouring glyph
var font = require('../src/font_atlas.js');
var tw = 220, th = 80;
var fb = Buffer.alloc(tw * th * 4);
font.draw(fb, tw, th, '30m', 20, 55, 44, 255, 255, 255, 1, 'left');
var measured = font.measure('30m', 44);
var hair = 0, x, y;
for (y = 0; y < th; y++) {
    for (x = Math.ceil(20 + measured + 3); x < tw; x++) {
        if (fb[(y * tw + x) * 4 + 3] > 24) hair++;
    }
}
assert.ok(hair === 0, 'no detached hairline past the measured width of 30m, got ' + hair);

// Lane icon row: draw when guidance provides lanes, hide when it does not.
function countLitBelow(buf, w, h, y0) {
    var n = 0, y, x, i;
    for (y = y0; y < h; y++) {
        for (x = 0; x < w; x++) {
            i = (y * w + x) * 4;
            if (buf[i + 3] > 20) n++;
        }
    }
    return n;
}
var noLane = render.renderFrame({
    maneuver: { kind: 'roundabout', dir: 'LEFT', exit: 2, exitAngle: -60, side: 'LEFT', dist: '4', unit: 'm' },
    arrowOnly: true, w: render.ARROW_W, h: render.ARROW_H,
});
var withLane = render.renderFrame({
    maneuver: {
        kind: 'roundabout', dir: 'LEFT', exit: 2, exitAngle: -60, side: 'LEFT', dist: '4', unit: 'm',
        lanes: { lanes: [
            { follow: 'STRAIGHT_ON', hi: true },
            { follow: 'STRAIGHT_ON', hi: true },
            { follow: 'STRAIGHT_ON', hi: true },
            { follow: 'STRAIGHT_ON', hi: true },
        ] },
    },
    arrowOnly: true, w: render.ARROW_W, h: render.ARROW_H,
});
var yLane = Math.floor(render.ARROW_H * 0.70);
assert.ok(countLitBelow(withLane, render.ARROW_W, render.ARROW_H, yLane) > 80,
    'lane row adds ink in the lower overlay when lane data is present');
assert.ok(countLitBelow(noLane, render.ARROW_W, render.ARROW_H, yLane) < 20,
    'lane row stays hidden when guidance has no lane data');
var kNo = render.frameKey({ maneuver: { kind: 'turn', dir: 'LEFT', dist: '40', unit: 'm' }, arrowOnly: true });
var kYes = render.frameKey({
    maneuver: { kind: 'turn', dir: 'LEFT', dist: '40', unit: 'm', lanes: { lanes: [{ follow: 'STRAIGHT_ON', hi: true }] } },
    arrowOnly: true,
});
assert.notStrictEqual(kNo, kYes, 'frameKey changes when lanes appear');

console.log('test_render: ok (' + cases.length + ' scenes + arrow-only + typography + lanes)');

