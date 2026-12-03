'use strict';
/**
 * Built-in demonstration world: a multi-level interchange, an S-curve
 * ramp, a five-exit roundabout, and a surrounding street grid. Coordinates
 * are authored in metres (east, north, optional elevation) around a GCJ-02
 * origin, then converted to the offline grid format.
 */
var coords = require('./coords.js');
var schematic = require('./schematic.js');
var followCam = require('./follow_cam.js');

/* Hangzhou, east of West Lake near Fengqi Rd / Zhonghe Elevated (GCJ-02).
   The built-in interchange is still authored in metres around this origin
   for unit tests; the in-car Demo mode prefers a live route on the real
   Zhejiang pack (see prepareLiveDemo). */
var ORIGIN_LAT = 30.2640;
var ORIGIN_LON = 120.1690;

function metresToGcj(east, north) {
    var m = coords.metresPerDeg(ORIGIN_LAT);
    return { lat: ORIGIN_LAT + north / m.lat, lon: ORIGIN_LON + east / m.lon };
}

function pt(east, north, y) {
    var g = metresToGcj(east, north);
    var row = [g.lon, g.lat];
    if (y) row.push(Math.round(y * 100) / 100);
    return row;
}

function lerp(a, b, t) { return a + (b - a) * t; }

function line(e0, n0, e1, n1, step, y0, y1) {
    var de = e1 - e0, dn = n1 - n0;
    var len = Math.sqrt(de * de + dn * dn) || 1;
    var n = Math.max(2, Math.ceil(len / (step || 8)));
    var i, out = [];
    for (i = 0; i <= n; i++) {
        var t = i / n;
        out.push(pt(lerp(e0, e1, t), lerp(n0, n1, t), y0 || y1 ? lerp(y0 || 0, y1 || 0, t) : 0));
    }
    return out;
}

function poly(list, step) {
    var out = [];
    var i, j;
    for (i = 0; i < list.length - 1; i++) {
        var a = list[i], b = list[i + 1];
        var seg = line(a[0], a[1], b[0], b[1], step || 8, a[2] || 0, b[2] || 0);
        if (i > 0) seg = seg.slice(1);
        for (j = 0; j < seg.length; j++) out.push(seg[j]);
    }
    return out;
}

function arc(ce, cn, r, a0, a1, step, y0, y1) {
    var span = Math.abs(a1 - a0);
    var n = Math.max(6, Math.ceil(r * span / (step || 6)));
    var i, out = [];
    for (i = 0; i <= n; i++) {
        var t = i / n;
        var a = lerp(a0, a1, t);
        out.push(pt(ce + r * Math.sin(a), cn + r * Math.cos(a), y0 || y1 ? lerp(y0 || 0, y1 || 0, t) : 0));
    }
    return out;
}

function ellipseArc(ce, cn, rx, ry, a0, a1, step, y0, yPeak) {
    var span = Math.abs(a1 - a0);
    var meanR = 0.5 * (rx + ry);
    var n = Math.max(12, Math.ceil(meanR * span / (step || 6)));
    var i, out = [];
    for (i = 0; i <= n; i++) {
        var t = i / n;
        var a = lerp(a0, a1, t);
        var y = (y0 || 0) + ((yPeak != null ? yPeak : 11) - (y0 || 0)) * Math.sin(t * Math.PI);
        out.push(pt(ce + rx * Math.sin(a), cn + ry * Math.cos(a), y));
    }
    return out;
}

function sCurveMetres() {
    var i, n = 48, out = [];
    for (i = 0; i <= n; i++) {
        var t = i / n;
        var east = -90 + 55 * Math.sin(2 * Math.PI * t);
        var north = -170 - 420 * t;
        var y = 1.8 * Math.sin(t * Math.PI);
        out.push([east, north, y]);
    }
    return out;
}

function flyoverSEMetres() {
    var i, out = [];
    /* Straight south approach, then a quarter-ellipse onto the eastbound deck. */
    for (i = 0; i <= 10; i++) {
        var t = i / 10;
        out.push([9.5, lerp(-280, -175, t), lerp(0, 2, t)]);
    }
    var n = 28;
    for (i = 1; i <= n; i++) {
        var t = i / n;
        var a = Math.PI * 1.5 + t * Math.PI * 0.5;
        var y = 2 + 9 * Math.sin(t * Math.PI);
        out.push([180 + 170.5 * Math.sin(a), -175 + 165.5 * Math.cos(a), y]);
    }
    return out;
}

function arcAround(cx, cy, radius, a0, a1, steps, includeStart) {
    var i, out = [];
    var start = includeStart ? 0 : 1;
    for (i = start; i <= steps; i++) {
        var a = a0 + (a1 - a0) * (i / steps);
        out.push([cx + radius * Math.sin(a), cy + radius * Math.cos(a), 0]);
    }
    return out;
}

function roundaboutRouteMetres() {
    /* A left-turning east-to-north path that kisses the circus:
       a larger entry flare, a brief ride on the 32 m ring, then a
       matching exit flare onto the north road. Both flares are
       externally tangent to the ring, so the green never cuts a
       chord through the interior and the heading changes smoothly
       from 90° to 0° instead of jumping 90° at the west point. */
    var rcE = 320, rcN = -10, rr = 32;
    var Re = 56;
    var Rx = 56;
    var eCx = rcE - Math.sqrt(64 * (Re + 16));
    var eCy = rcN + Re;
    var eDx = eCx - rcE, eDy = eCy - rcN;
    var eDist = Math.sqrt(eDx * eDx + eDy * eDy);
    var eTx = rcE + rr * eDx / eDist;
    var eTy = rcN + rr * eDy / eDist;
    var xCx = rcE - Rx;
    var xCy = rcN + Math.sqrt(64 * (Rx + 16));
    var xDx = xCx - rcE, xDy = xCy - rcN;
    var xDist = Math.sqrt(xDx * xDx + xDy * xDy);
    var xTx = rcE + rr * xDx / xDist;
    var xTy = rcN + rr * xDy / xDist;

    var out = [
        [200, -9.5, 0],
        [230, -9.5, 0],
        [eCx - 8, rcN, 0],
    ];
    var e0 = Math.PI;
    var e1 = Math.atan2(eTx - eCx, eTy - eCy);
    if (e1 > Math.PI) e1 -= Math.PI * 2;
    out = out.concat(arcAround(eCx, eCy, Re, e0, e1, 18, true));
    /* Skip the short clockwise ring segment (it would turn the heading
       the wrong way); Catmull-Rom blends the 8° difference between the
       two tangent headings into a single left curve that stays on the
       outside of the ring. */
    var x0 = Math.atan2(xTx - xCx, xTy - xCy);
    var x1 = Math.PI * 0.5;
    out = out.concat(arcAround(xCx, xCy, Rx, x0, x1, 18, false));
    out.push([320, 80, 0]);
    out.push([320, 130, 0]);
    out.push([320, 180, 0]);
    out.push([320, 240, 0]);
    return out;
}

/** South approach, ride the eastern (right-hand) arc, exit north.
    This is the junction-card pose: the circle sits ahead of the car
    and the green path stays on the ring, like the original windshield
    photo and typical HUD junction diagrams. */
function quadPt(a, b, c, t) {
    var u = 1 - t;
    return [
        u * u * a[0] + 2 * u * t * b[0] + t * t * c[0],
        u * u * a[1] + 2 * u * t * b[1] + t * t * c[1],
        0,
    ];
}

function roundaboutThruMetres() {
    /* South approach, then ride the eastern circulating carriageway
       (the ring itself) and leave at the north exit. The green stays
       on the kerb and never cuts a chord through the island. */
    var rcE = 320, rcN = -10, rr = 32;
    var ride = rr;
    var out = [
        [320, -160, 0],
        [320, -110, 0],
        [320, -70, 0],
        [320, rcN - ride - 2, 0],
    ];
    /* Angle π is south, 0 is north. Decreasing follows the eastern
       (counter-clockwise) arc of the ring. */
    out = out.concat(arcAround(rcE, rcN, ride, Math.PI, 0, 48, true));
    out.push([320, 50, 0]);
    out.push([320, 100, 0]);
    out.push([320, 170, 0]);
    out.push([320, 240, 0]);
    return out;
}

function straightLane(hi) {
    return { follow: 'STRAIGHT_ON', others: [], hi: !!hi, info: 'NONE' };
}

function roundaboutDemoManeuver() {
    /* Authored to match the windshield photo: left-circulation
       roundabout icon, short distance, four straight lane arrows. */
    return {
        kind: 'roundabout',
        dir: 'LEFT',
        exit: 2,
        exitAngle: -60,
        side: 'LEFT',
        dist: '4',
        unit: 'm',
        lanes: {
            lanes: [straightLane(false), straightLane(true), straightLane(false), straightLane(false)],
            rec: 1,
            markers: [],
        },
    };
}

function gcjToMetres(lat, lon) {
    var m = coords.metresPerDeg(ORIGIN_LAT);
    return {
        east: (lon - ORIGIN_LON) * m.lon,
        north: (lat - ORIGIN_LAT) * m.lat,
    };
}

function nearRoundabout(pose, maxM) {
    if (!pose || pose.lat == null || pose.lon == null) return false;
    var p = gcjToMetres(pose.lat, pose.lon);
    var dx = p.east - 320;
    var dn = p.north - (-10);
    var limit = maxM != null ? maxM : 90;
    return (dx * dx + dn * dn) <= limit * limit;
}

function mainRouteMetres() {
    var fly = flyoverSEMetres();
    var i, out = [[9.5, -420, 0], [9.5, -320, 0]];
    for (i = 0; i < fly.length; i++) out.push(fly[i]);
    /* Continue east along the deck toward the roundabout (start after the flyover end). */
    var last = out[out.length - 1];
    var mid = [];
    for (i = 1; i <= 6; i++) {
        var t = i / 6;
        mid.push([lerp(last[0], 200, t), lerp(last[1], -9.5, t), 0]);
    }
    for (i = 0; i < mid.length; i++) out.push(mid[i]);
    var rbt = roundaboutRouteMetres();
    /* skip first point of rbt if overlapping */
    for (i = 1; i < rbt.length; i++) out.push(rbt[i]);
    return out;
}

function join() {
    var out = [];
    var i, j, s;
    for (i = 0; i < arguments.length; i++) {
        s = arguments[i];
        if (!s || !s.length) continue;
        if (out.length) s = s.slice(1);
        for (j = 0; j < s.length; j++) out.push(s[j]);
    }
    return out;
}

function smooth(pts, rounds) {
    var r, i, a, b, out;
    var src = pts;
    for (r = 0; r < (rounds || 1); r++) {
        out = [src[0]];
        for (i = 0; i < src.length - 1; i++) {
            a = src[i];
            b = src[i + 1];
            out.push([
                a[0] * 0.75 + b[0] * 0.25,
                a[1] * 0.75 + b[1] * 0.25,
                (a[2] || 0) * 0.75 + (b[2] || 0) * 0.25,
            ]);
            out.push([
                a[0] * 0.25 + b[0] * 0.75,
                a[1] * 0.25 + b[1] * 0.75,
                (a[2] || 0) * 0.25 + (b[2] || 0) * 0.75,
            ]);
        }
        out.push(src[src.length - 1]);
        src = out;
    }
    return src;
}

function road(id, cls, width, pts, name) {
    return { id: id, class: cls, width: width, name: name || '', pts: pts };
}

function dualNS(id, east, n0, n1, width, cls, y0, y1) {
    return [
        road(id + 'n', cls, width, line(east, n0, east, n1, 10, y0, y1)),
        road(id + 's', cls, width, line(east, n1, east, n0, 10, y1, y0)),
    ];
}

function dualEW(id, north, e0, e1, width, cls, y0, y1) {
    return [
        road(id + 'e', cls, width, line(e0, north, e1, north, 10, y0, y1)),
        road(id + 'w', cls, width, line(e1, north, e0, north, 10, y1, y0)),
    ];
}

function buildRoads() {
    var roads = [];
    var W = 8.4;
    var R = 5.2;

    /* North-south motorway, two carriageways, flies over the EW deck. */
    roads.push(road('ns_nb_a', 'motorway', W, join(
        line(-9.5, -480, -9.5, -90, 10, 0, 0),
        line(-9.5, -90, -9.5, 90, 8, 0, 9.5),
        line(-9.5, 90, -9.5, 480, 10, 9.5, 0)
    )));
    roads.push(road('ns_nb_b', 'motorway', W, join(
        line(9.5, -480, 9.5, -90, 10, 0, 0),
        line(9.5, -90, 9.5, 90, 8, 0, 9.5),
        line(9.5, 90, 9.5, 480, 10, 9.5, 0)
    )));
    roads.push(road('ns_sb_a', 'motorway', W, join(
        line(-9.5, 480, -9.5, 90, 10, 0, 9.5),
        line(-9.5, 90, -9.5, -90, 8, 9.5, 0),
        line(-9.5, -90, -9.5, -480, 10, 0, 0)
    ).reverse ? null : join(
        line(-28, 480, -28, 90, 10, 0, 9.5),
        line(-28, 90, -28, -90, 8, 9.5, 0),
        line(-28, -90, -28, -480, 10, 0, 0)
    )));
    /* rebuild southbound properly without the botched ternary */
    roads.pop();
    roads.push(road('ns_sb_a', 'motorway', W, join(
        line(-28, 480, -28, 90, 10, 0, 9.5),
        line(-28, 90, -28, -90, 8, 9.5, 0),
        line(-28, -90, -28, -480, 10, 0, 0)
    )));
    roads.push(road('ns_sb_b', 'motorway', W, join(
        line(-18.5, 480, -18.5, 90, 10, 0, 9.5),
        line(-18.5, 90, -18.5, -90, 8, 9.5, 0),
        line(-18.5, -90, -18.5, -480, 10, 0, 0)
    )));

    /* East-west motorway at grade, two carriageways.
       Split around the eastern circus so nothing punches through the ring. */
    roads.push(road('ew_eb_a_w', 'motorway', W, line(-480, 9.5, 290, 9.5, 10)));
    roads.push(road('ew_eb_a_e', 'motorway', W, line(350, 9.5, 520, 9.5, 10)));
    roads.push(road('ew_eb_b_w', 'motorway', W, line(-480, -9.5, 220, -9.5, 10)));
    roads.push(road('ew_eb_b_e', 'motorway', W, line(430, -9.5, 520, -9.5, 10)));
    roads.push(road('ew_wb_a', 'motorway', W, line(520, 28, -480, 28, 10)));
    roads.push(road('ew_wb_b_e', 'motorway', W, line(520, 18.5, 338, 18.5, 10)));
    roads.push(road('ew_wb_b_w', 'motorway', W, line(302, 18.5, -480, 18.5, 10)));

    /* Cloverleaf loops (four quadrants), climbing to the NS deck. */
    /* SE: southbound NS -> eastbound EW (loop at grade-to-grade around SE). */
    roads.push(road('ramp_se', 'motorway_link', R, smooth(join(
        line(9.5, -140, 36, -110, 8, 0, 1),
        arc(70, -70, 48, Math.PI, Math.PI * 0.5, 6, 1, 0),
        line(70, -22, 150, -9.5, 8, 0, 0)
    ), 1)));
    /* SW: westbound EW -> southbound NS */
    roads.push(road('ramp_sw', 'motorway_link', R, smooth(join(
        line(-150, -9.5, -70, -22, 8),
        arc(-70, -70, 48, Math.PI * 1.5, Math.PI, 6),
        line(-36, -110, -18.5, -140, 8)
    ), 1)));
    /* NW: northbound NS -> westbound EW, climbs then down */
    roads.push(road('ramp_nw', 'motorway_link', R, smooth(join(
        line(-9.5, 140, -36, 110, 8, 7, 5),
        arc(-70, 70, 48, 0, -Math.PI * 0.5, 6, 5, 1),
        line(-70, 22, -150, 18.5, 8, 1, 0)
    ), 1)));
    /* NE: eastbound EW -> northbound NS, climbs onto the deck */
    roads.push(road('ramp_ne', 'motorway_link', R, smooth(join(
        line(150, 9.5, 70, 22, 8, 0, 2),
        arc(70, 70, 48, Math.PI * 0.5, 0, 6, 2, 7),
        line(36, 110, 9.5, 160, 8, 7, 8)
    ), 1)));

    /* Directional flyovers (wider, higher) — south to east and west to north. */
    roads.push(road('fly_se', 'motorway_link', 5.6, poly(flyoverSEMetres(), 6), 'SE flyover'));
    roads.push(road('fly_wn', 'motorway_link', 5.6, smooth(join(
        line(-220, 18.5, -140, 20, 8, 0, 3),
        line(-140, 20, -60, 50, 8, 3, 11),
        line(-60, 50, -20, 110, 8, 11, 9),
        line(-20, 110, -9.5, 200, 8, 9, 4)
    ), 1)));

    /* S-curve highway ramp south-west of the interchange, joining the EW road. */
    var sCurve = poly(sCurveMetres(), 6);
    roads.push(road('scurve', 'motorway_link', 5.4, sCurve, 'S-curve ramp'));
    roads.push(road('scurve_join', 'motorway_link', 5.2, line(-40, -130, -90, -170, 8)));

    /* Five-exit roundabout east of the interchange. */
    var rcE = 320, rcN = -10, rr = 32;
    roads.push(road('rbt', 'roundabout', 6.2, arc(rcE, rcN, rr, Math.PI * 1.5, Math.PI * 1.5 + Math.PI * 2.02, 4), 'East circus'));
    var arms = [
        { id: 'rbt_w', a: Math.PI * 1.5, e: 220, n: -9.5 },
        { id: 'rbt_e', a: Math.PI * 0.5, e: 430, n: -10 },
        { id: 'rbt_n', a: 0, e: 320, n: 110 },
        { id: 'rbt_s', a: Math.PI, e: 320, n: -130 },
        { id: 'rbt_se', a: Math.PI * 0.75, e: 410, n: -90 },
        { id: 'rbt_nw', a: Math.PI * 1.75, e: 240, n: 70 },
    ];
    var i;
    for (i = 0; i < arms.length; i++) {
        var arm = arms[i];
        var ae = rcE + rr * Math.sin(arm.a);
        var an = rcN + rr * Math.cos(arm.a);
        roads.push(road(arm.id, 'secondary', 5.4, line(ae, an, arm.e, arm.n, 8)));
    }
    /* Connector from EW motorway to the roundabout. */
    roads.push(road('ew_to_rbt', 'primary', 6, line(200, -9.5, 220, -9.5, 8)));
    roads.push(road('rbt_to_n', 'secondary', 5.2, line(320, 110, 320, 220, 10)));
    roads.push(road('rbt_to_s', 'secondary', 5.2, line(320, -130, 320, -260, 10)));
    roads.push(road('rbt_to_e', 'secondary', 5.2, line(430, -10, 540, -10, 10)));
    roads.push(road('rbt_se_ext', 'residential', 4.4, line(410, -90, 500, -180, 10)));

    /* Local street grid around the north-east and south. */
    var ge, gn;
    for (ge = 80; ge <= 280; ge += 70) {
        roads.push(road('grid_n_' + ge, 'residential', 4.2, line(ge, 160, ge, 360, 12)));
    }
    for (gn = 180; gn <= 340; gn += 80) {
        roads.push(road('grid_e_' + gn, 'residential', 4.2, line(80, gn, 300, gn, 12)));
    }
    for (ge = -200; ge <= -80; ge += 60) {
        roads.push(road('grid_sw_' + ge, 'residential', 4.2, line(ge, -180, ge, -80, 12)));
    }
    for (gn = -180; gn <= -80; gn += 50) {
        roads.push(road('grid_sw2_' + gn, 'residential', 4.2, line(-200, gn, -80, gn, 12)));
    }
    /* A river-side frontage road along the S-curve, plus crossing
       collectors so the ramp does not sit alone in a black field. */
    roads.push(road('frontage', 'tertiary', 5, smooth(poly([
        [-200, -180], [-210, -250], [-200, -330], [-220, -410], [-210, -500], [-200, -590],
    ], 10), 1)));
    var sn;
    for (sn = -230; sn >= -550; sn -= 80) {
        roads.push(road('scross_' + (-sn), 'residential', 4.2, line(-200, sn, -20, sn, 12)));
    }
    roads.push(road('s_collect', 'tertiary', 4.8, line(-170, -180, -170, -600, 12)));

    return roads;
}

function toJson() {
    var roads = buildRoads();
    return {
        version: 1,
        crs: 'GCJ-02',
        cell: 0.01,
        name: 'demo-interchange',
        origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON },
        roads: roads,
    };
}

function poseAt(east, north, heading, speed) {
    var g = metresToGcj(east, north);
    return {
        lat: g.lat,
        lon: g.lon,
        heading: coords.wrapHeading(heading),
        speed: speed == null ? 16 : speed,
        ts: Date.now(),
        source: 'demo',
        crs: 'GCJ-02',
    };
}

/** Named cameras for the four preview panels, in metres / compass degrees. */
var VIEWS = {
    interchange: {
        east: 59.5,
        north: -58,
        heading: 46,
        speed: 18,
        maneuver: { kind: 'branch', dir: 'HIGHWAY_OUT_RIGHT', dist: '120', unit: 'm' },
        withRoute: true,
        route: 'main',
    },
    scurve: {
        east: -50,
        north: -330,
        heading: 211,
        speed: 14,
        maneuver: { kind: 'turn', dir: 'SLIGHT_LEFT', dist: '80', unit: 'm' },
        withRoute: true,
        route: 'scurve',
    },
    roundabout: {
        east: 320,
        north: -62,
        heading: 0,
        speed: 8,
        maneuver: roundaboutDemoManeuver(),
        withRoute: true,
        route: 'main',
    },
    cruise: {
        east: 150,
        north: 220,
        heading: 0,
        speed: 16,
        maneuver: null,
        withRoute: false,
        route: null,
    },
};

/**
 * A ~280 m demonstration drive used by the motion preview and in-car Demo
 * source: south NS approach, flyover onto the eastbound deck, toward the
 * S-curve, then (for the last third) a jump cut is avoided by continuing
 * along the EW road toward the roundabout.
 */
function sampleMetresPath(local, samples, speed0, speed1) {
    var n = samples || 360;
    var nice = schematic.beautifyEn(local || [], { simplify: 3, radius: 28, spacing: 3.5, minAngle: 6 });
    if (!nice || nice.length < 2) nice = local || [];
    var xy = [];
    var i;
    for (i = 0; i < nice.length; i++) xy.push({ x: nice[i][0], y: nice[i][1], z: nice[i][2] || 0 });
    var total = schematic.polylineLength(xy);
    if (total < 1e-3) total = 1;
    var out = [];
    var look = 34;
    for (i = 0; i < n; i++) {
        var t = n <= 1 ? 0 : i / (n - 1);
        var dist = t * total;
        var hit = schematic.pointAtLength(xy, dist);
        var e = hit ? hit.x : nice[0][0];
        var nn = hit ? hit.y : nice[0][1];
        var h = schematic.headingAtLength(xy, dist + look);
        var spd = lerp(speed0 == null ? 16 : speed0, speed1 == null ? 14 : speed1, t);
        var p = poseAt(e, nn, h, spd);
        p._t = t;
        p._east = e;
        p._north = nn;
        p._along = dist;
        out.push(p);
    }
    return out;
}

function nearestMetresIndex(local, east, north) {
    var best = 0, bd = 1e15, i;
    for (i = 0; i < local.length; i++) {
        var de = local[i][0] - east;
        var dn = local[i][1] - north;
        var d = de * de + dn * dn;
        if (d < bd) { bd = d; best = i; }
    }
    return best;
}

function cutRoute(local, startE, startN, endE, endN) {
    var a = nearestMetresIndex(local, startE, startN);
    var b = nearestMetresIndex(local, endE, endN);
    if (b <= a + 2) b = local.length - 1;
    return local.slice(a, b + 1);
}

function motionPath(samples) {
    /* Trim the long south approach and the long north runoff so a 12 s
       clip actually spends time on the flyover, the eastbound deck and
       the circus itself. */
    return sampleMetresPath(
        cutRoute(mainRouteMetres(), 70, -50, 320, 75),
        samples || 360, 16, 12
    );
}

/** Demo loop that stays on the east-to-north circus exit, so 演示模式
    shows a readable junction rather than a long straight deck. */
function junctionMotionPath(samples) {
    return sampleMetresPath(
        cutRoute(roundaboutThruMetres(), 320, -140, 320, 150),
        samples || 360, 10, 8
    );
}

function ptsToGcj(local) {
    return local.map(function (p) {
        var g = metresToGcj(p[0], p[1]);
        return { lat: g.lat, lon: g.lon };
    });
}

function routePts() {
    /* Green line: south approach, flyover SE, east to the roundabout, then north exit. */
    return ptsToGcj(mainRouteMetres());
}

function scurveRoutePts() {
    var lead = [[-40, -130, 0], [-90, -170, 0]];
    return ptsToGcj(lead.concat(sCurveMetres()));
}

function roundaboutThruRoutePts() {
    return ptsToGcj(roundaboutThruMetres());
}

function routeFor(name) {
    var v = VIEWS[name];
    if (!v || !v.withRoute) return [];
    if (v.route === 'scurve') return scurveRoutePts();
    if (name === 'roundabout') return roundaboutThruRoutePts();
    return routePts();
}

function viewPose(name) {
    var v = VIEWS[name];
    if (!v) return null;
    var p = poseAt(v.east, v.north, v.heading, v.speed);
    p.maneuver = v.maneuver;
    p.withRoute = v.withRoute;
    p.view = name;
    return p;
}

/**
 * Build a demonstration drive on the real Hangzhou offline roads.
 * Returns { ok, pose, routePts, motionPath, roadName, roadCount } or { ok:false }.
 */
function classScore(cls, name) {
    var c = cls || '';
    var n = name || '';
    var s = 0;
    if (/中河|文一|莫干山|环城|延安|体育场|凤起|湖滨|解放/.test(n)) s += 80;
    if (/motorway/.test(c) && !/link/.test(c)) s += 50;
    else if (/trunk/.test(c) && !/link/.test(c)) s += 40;
    else if (/primary/.test(c) && !/link/.test(c)) s += 30;
    else if (/secondary/.test(c)) s += 18;
    else if (/tertiary/.test(c)) s += 8;
    else s += 3;
    return s;
}

function polyLen(pts) {
    var n = 0, i;
    if (!pts) return 0;
    for (i = 1; i < pts.length; i++) {
        var dx = pts[i].x - pts[i - 1].x;
        var dz = pts[i].z - pts[i - 1].z;
        n += Math.sqrt(dx * dx + dz * dz);
    }
    return n;
}

function projectOnPts(pts) {
    var best = null, i;
    for (i = 0; i < pts.length - 1; i++) {
        var ax = pts[i].x, az = pts[i].z;
        var bx = pts[i + 1].x - ax, bz = pts[i + 1].z - az;
        var denom = bx * bx + bz * bz;
        var t = denom > 1e-8 ? (-ax * bx + -az * bz) / denom : 0;
        if (t < 0) t = 0;
        if (t > 1) t = 1;
        var px = ax + bx * t, pz = az + bz * t;
        var d = Math.sqrt(px * px + pz * pz);
        if (!best || d < best.d) best = { i: i, t: t, x: px, z: pz, d: d };
    }
    return best;
}

function walkLocal(pts, hit, behind, ahead) {
    var segs = [];
    var i;
    for (i = 0; i < pts.length - 1; i++) {
        var dx = pts[i + 1].x - pts[i].x;
        var dz = pts[i + 1].z - pts[i].z;
        segs.push(Math.sqrt(dx * dx + dz * dz));
    }
    var along = 0;
    for (i = 0; i < hit.i; i++) along += segs[i];
    along += segs[hit.i] * hit.t;
    var start = along - (behind || 80);
    var end = along + (ahead || 1100);
    if (start < 0) start = 0;
    var total = 0;
    for (i = 0; i < segs.length; i++) total += segs[i];
    if (end > total) end = total;
    if (end - start < 250) {
        start = Math.max(0, total * 0.05);
        end = Math.min(total, start + 1100);
    }
    var out = [];
    var acc = 0;
    function pushAt(dist) {
        var a = 0, k;
        for (k = 0; k < segs.length; k++) {
            if (a + segs[k] >= dist || k === segs.length - 1) {
                var u = segs[k] > 1e-6 ? (dist - a) / segs[k] : 0;
                if (u < 0) u = 0;
                if (u > 1) u = 1;
                out.push({
                    x: pts[k].x + (pts[k + 1].x - pts[k].x) * u,
                    y: (pts[k].y || 0) + ((pts[k + 1].y || 0) - (pts[k].y || 0)) * u,
                    z: pts[k].z + (pts[k + 1].z - pts[k].z) * u,
                });
                return;
            }
            a += segs[k];
        }
    }
    pushAt(start);
    acc = 0;
    for (i = 0; i < segs.length; i++) {
        acc += segs[i];
        if (acc > start && acc < end) out.push(pts[i + 1]);
    }
    pushAt(end);
    return out;
}

function densifyLocal(pts, spacing) {
    spacing = spacing || 22;
    if (!pts || pts.length < 2) return pts || [];
    var out = [{ x: pts[0].x, y: pts[0].y || 0, z: pts[0].z }];
    var i, k;
    for (i = 0; i < pts.length - 1; i++) {
        var dx = pts[i + 1].x - pts[i].x;
        var dy = (pts[i + 1].y || 0) - (pts[i].y || 0);
        var dz = pts[i + 1].z - pts[i].z;
        var len = Math.sqrt(dx * dx + dz * dz);
        var n = Math.max(1, Math.round(len / spacing));
        for (k = 1; k <= n; k++) {
            var u = k / n;
            out.push({
                x: pts[i].x + dx * u,
                y: (pts[i].y || 0) + dy * u,
                z: pts[i].z + dz * u,
            });
        }
    }
    return out;
}

function localToGcj(pts, origin, heading) {
    var frame = coords.localFrame(origin.lat, origin.lon);
    var out = [];
    var i;
    for (i = 0; i < pts.length; i++) {
        var en = coords.fromCar(pts[i].x, pts[i].z, heading || 0);
        var g = frame.fromEastNorth(en.east, en.north);
        out.push({ lat: g.lat, lon: g.lon });
    }
    return out;
}

function compassAlong(a, b) {
    var m = coords.metresPerDeg(a.lat);
    var east = (b.lon - a.lon) * m.lon;
    var north = (b.lat - a.lat) * m.lat;
    var deg = Math.atan2(east, north) * 180 / Math.PI;
    return coords.wrapHeading(deg);
}

function sampleGcjPath(route, samples, speed0, speed1) {
    var n = samples || 600;
    if (!route || route.length < 2) return [];
    var i;
    var segs = [];
    var total = 0;
    for (i = 0; i < route.length - 1; i++) {
        var m = coords.metresPerDeg(route[i].lat);
        var de = (route[i + 1].lon - route[i].lon) * m.lon;
        var dn = (route[i + 1].lat - route[i].lat) * m.lat;
        var d = Math.sqrt(de * de + dn * dn);
        segs.push(d);
        total += d;
    }
    if (total < 1) total = 1;
    var out = [];
    var look = 34;
    function at(dist) {
        if (dist < 0) dist = 0;
        if (dist > total) dist = total;
        var acc = 0, k;
        for (k = 0; k < segs.length; k++) {
            if (acc + segs[k] >= dist || k === segs.length - 1) {
                var u = segs[k] > 1e-6 ? (dist - acc) / segs[k] : 0;
                if (u < 0) u = 0;
                if (u > 1) u = 1;
                return {
                    lat: route[k].lat + (route[k + 1].lat - route[k].lat) * u,
                    lon: route[k].lon + (route[k + 1].lon - route[k].lon) * u,
                };
            }
            acc += segs[k];
        }
        return route[route.length - 1];
    }
    for (i = 0; i < n; i++) {
        var t = n <= 1 ? 0 : i / (n - 1);
        var dist = t * total;
        var p = at(dist);
        var lookP = at(dist + look);
        var h = compassAlong(p, lookP);
        var spd = lerp(speed0 == null ? 16 : speed0, speed1 == null ? 14 : speed1, t);
        out.push({
            lat: p.lat,
            lon: p.lon,
            heading: h,
            speed: spd,
            ts: Date.now(),
            source: 'demo',
            crs: 'GCJ-02',
            _t: t,
            _along: dist,
        });
    }
    return out;
}


/** Preferred real Hangzhou seeds for Demo mode (GCJ-02). */
var LIVE_SEEDS = [
    { lat: 30.27667, lon: 120.19990, label: '秋涛路环岛' },
    { lat: ORIGIN_LAT, lon: ORIGIN_LON, label: '凤起路 / 中河高架' },
];

function localAngle(p) {
    return Math.atan2(p.x, -p.z);
}

function localLen(a, b) {
    var dx = b.x - a.x, dz = b.z - a.z;
    return Math.sqrt(dx * dx + dz * dz);
}

function minDistLocal(pts, qx, qz) {
    var best = 1e15, i;
    if (!pts) return best;
    for (i = 0; i < pts.length; i++) {
        var d = Math.sqrt((pts[i].x - qx) * (pts[i].x - qx) + (pts[i].z - qz) * (pts[i].z - qz));
        if (d < best) best = d;
    }
    return best;
}

function ringStatsLocal(pts, loose) {
    if (!pts || pts.length < 8) return null;
    var i, cx = 0, cz = 0;
    for (i = 0; i < pts.length; i++) { cx += pts[i].x; cz += pts[i].z; }
    cx /= pts.length; cz /= pts.length;
    var rSum = 0, r2 = 0, plen = 0;
    for (i = 0; i < pts.length; i++) {
        var d = Math.sqrt((pts[i].x - cx) * (pts[i].x - cx) + (pts[i].z - cz) * (pts[i].z - cz));
        rSum += d; r2 += d * d;
        if (i) plen += localLen(pts[i - 1], pts[i]);
    }
    var r = rSum / pts.length;
    var sd = Math.sqrt(Math.max(0, r2 / pts.length - r * r));
    var close = localLen(pts[0], pts[pts.length - 1]);
    if (close > 18) return null;
    if (r < 12 || r > (loose ? 120 : 90)) return null;
    if (!loose) {
        if (sd > r * 0.25) return null;
        if (plen < 1.6 * Math.PI * r || plen > 2.8 * Math.PI * r) return null;
    }
    return { r: r, sd: sd, cx: cx, cz: cz, close: close };
}

function classArmScore(cls, name) {
    var c = cls || '';
    var s = 0;
    if (/秋涛|萧绍|萧然|闻涛|江晖/.test(name || '')) s += 40;
    if (c === 'primary') s += 30;
    else if (c === 'trunk') s += 24;
    else if (c === 'secondary') s += 18;
    else if (c === 'tertiary') s += 10;
    else if (c === 'unclassified') s += 6;
    else s += 2;
    return s;
}


function walkToward(pts, startIdx, endIdx, keepM) {
    var dir = endIdx >= startIdx ? 1 : -1;
    var acc = 0;
    var i;
    var raw = [];
    raw.push(pts[startIdx]);
    for (i = startIdx; i !== endIdx; i += dir) {
        var a = pts[i], b = pts[i + dir];
        acc += localLen(a, b);
        raw.push(b);
    }
    if (acc <= keepM) return raw;
    var out = [raw[raw.length - 1]];
    var back = 0;
    for (i = raw.length - 2; i >= 0; i--) {
        var seg = localLen(raw[i], raw[i + 1]);
        if (back + seg >= keepM) {
            var u = (keepM - back) / (seg || 1);
            if (u < 0) u = 0;
            if (u > 1) u = 1;
            out.push({
                x: raw[i + 1].x + (raw[i].x - raw[i + 1].x) * u,
                y: (raw[i + 1].y || 0) + ((raw[i].y || 0) - (raw[i + 1].y || 0)) * u,
                z: raw[i + 1].z + (raw[i].z - raw[i + 1].z) * u,
            });
            break;
        }
        back += seg;
        out.push(raw[i]);
    }
    out.reverse();
    return out;
}

function closestOnPoly(pts, qx, qz) {
    var best = 1e15, bestI = 0, i, d;
    for (i = 0; i < pts.length; i++) {
        d = Math.sqrt((pts[i].x - qx) * (pts[i].x - qx) + (pts[i].z - qz) * (pts[i].z - qz));
        if (d < best) { best = d; bestI = i; }
    }
    return { d: best, i: bestI, p: pts[bestI] };
}

function angAbout(p, cx, cz) {
    return Math.atan2(p.x - cx, -(p.z - cz));
}

/** Resample a closed ring along its real radii so a 9-point OSM oval
 *  still hugs the circulating carriageway instead of faceted chords. */
function densifyRingRadial(pts, spacing) {
    var st = ringStatsLocal(pts);
    if (!st || pts.length < 4) return densifyLocal(pts, spacing || 4);
    spacing = spacing || 4;
    var tagged = [];
    var i, a, r;
    for (i = 0; i < pts.length; i++) {
        a = angAbout(pts[i], st.cx, st.cz);
        r = Math.sqrt((pts[i].x - st.cx) * (pts[i].x - st.cx) + (pts[i].z - st.cz) * (pts[i].z - st.cz));
        tagged.push({ a: a, r: r });
    }
    tagged.sort(function (p, q) { return p.a - q.a; });
    /* Close the loop one full turn later. */
    tagged.push({ a: tagged[0].a + Math.PI * 2, r: tagged[0].r });
    var out = [];
    for (i = 0; i < tagged.length - 1; i++) {
        var a0 = tagged[i].a, a1 = tagged[i + 1].a;
        var r0 = tagged[i].r, r1 = tagged[i + 1].r;
        var arc = Math.abs(a1 - a0) * ((r0 + r1) / 2);
        var n = Math.max(1, Math.round(arc / spacing));
        var k;
        for (k = 0; k < n; k++) {
            var u = k / n;
            var ang = a0 + (a1 - a0) * u;
            var rad = r0 + (r1 - r0) * u;
            out.push({
                x: st.cx + rad * Math.sin(ang),
                y: 0,
                z: st.cz - rad * Math.cos(ang),
            });
        }
    }
    if (out.length) out.push({ x: out[0].x, y: 0, z: out[0].z });
    return out.length >= 8 ? out : densifyLocal(pts, spacing);
}

function pointOnRingAtAngle(ringPts, st, ang) {
    var i, best = 1e15, bestI = 0, d, a;
    for (i = 0; i < ringPts.length; i++) {
        a = angAbout(ringPts[i], st.cx, st.cz);
        d = Math.abs(Math.atan2(Math.sin(a - ang), Math.cos(a - ang)));
        if (d < best) { best = d; bestI = i; }
    }
    return ringPts[bestI];
}

/**
 * Walk the circulating carriageway in true map-counterclockwise
 * (China / right-hand traffic: island on the left). localAngle
 * increases clockwise, so this decreases angle.
 */
function walkRingCcw(pts, st, fromAng, toAng) {
    var twoPi = Math.PI * 2;
    var span = (fromAng - toAng + twoPi * 4) % twoPi;
    if (span < 0.2) span += twoPi;
    var startA = fromAng;
    var endA = fromAng - span;
    var tagged = [];
    var i, a;
    for (i = 0; i < pts.length; i++) {
        a = angAbout(pts[i], st.cx, st.cz);
        tagged.push({ p: pts[i], a: a });
    }
    if (!tagged.length) return [];
    tagged.sort(function (p, q) { return p.a - q.a; });
    /* Duplicate a couple of turns so a wrap is a simple sweep. */
    var extra = [];
    for (i = 0; i < tagged.length; i++) extra.push({ p: tagged[i].p, a: tagged[i].a + twoPi });
    for (i = 0; i < tagged.length; i++) extra.push({ p: tagged[i].p, a: tagged[i].a - twoPi });
    tagged = extra.concat(tagged);
    tagged.sort(function (p, q) { return p.a - q.a; });
    var out = [];
    for (i = tagged.length - 1; i >= 0; i--) {
        if (tagged[i].a <= startA + 1e-3 && tagged[i].a >= endA - 1e-3) out.push(tagged[i].p);
    }
    /* Insert exact start / end samples so the green line meets the arms. */
    var head = pointOnRingAtAngle(pts, st, fromAng);
    var tail = pointOnRingAtAngle(pts, st, toAng);
    if (!out.length || localLen(out[0], head) > 0.4) out.unshift(head);
    if (localLen(out[out.length - 1], tail) > 0.4) out.push(tail);
    return out;
}

function pickBestRing(roads) {
    var best = null, i, st, score;
    for (i = 0; i < roads.length; i++) {
        var r = roads[i];
        var isR = r.class === 'roundabout' || r.class === 'trunk_roundabout';
        st = ringStatsLocal(r.pts, isR);
        if (!st) continue;
        if (!isR && r.class && /link|motorway/.test(r.class)) continue;
        score = (isR ? 80 : 40) + st.r * 0.4 - st.sd * 0.8;
        if (/秋涛|闻涛|萧绍/.test(r.name || '')) score += 30;
        if (!best || score > best.score) best = { score: score, road: r, stats: st };
    }
    return best;
}

function isPiercingArm(pts, rpts, st) {
    if (!pts || pts.length < 2) return true;
    var c0 = closestOnPoly(rpts, pts[0].x, pts[0].z);
    var c1 = closestOnPoly(rpts, pts[pts.length - 1].x, pts[pts.length - 1].z);
    /* Both ends sit on the ring: a diameter / chord through the island. */
    if (c0.d <= 22 && c1.d <= 22) return true;
    var i, d;
    for (i = 1; i < pts.length - 1; i++) {
        d = Math.sqrt((pts[i].x - st.cx) * (pts[i].x - st.cx) + (pts[i].z - st.cz) * (pts[i].z - st.cz));
        if (d < st.r * 0.75) return true;
    }
    return false;
}

function isFlyover(pts, rpts) {
    var c0 = closestOnPoly(rpts, pts[0].x, pts[0].z);
    var c1 = closestOnPoly(rpts, pts[pts.length - 1].x, pts[pts.length - 1].z);
    var mid = 1e15, i, d;
    for (i = 0; i < pts.length; i++) {
        d = closestOnPoly(rpts, pts[i].x, pts[i].z).d;
        if (d < mid) mid = d;
    }
    return mid < 22 && c0.d > 40 && c1.d > 40;
}



function unitHeading(a, b) {
    var dx = b.x - a.x, dz = b.z - a.z;
    var len = Math.sqrt(dx * dx + dz * dz) || 1;
    return { x: dx / len, z: dz / len };
}

function cutEndMetres(pts, metres) {
    if (!pts || pts.length < 2) return pts || [];
    var total = 0, i;
    for (i = 1; i < pts.length; i++) total += localLen(pts[i - 1], pts[i]);
    var keep = Math.max(10, total - metres);
    var acc = 0;
    var out = [pts[0]];
    for (i = 1; i < pts.length; i++) {
        var seg = localLen(pts[i - 1], pts[i]);
        if (acc + seg >= keep) {
            var u = (keep - acc) / (seg || 1);
            out.push({
                x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * u,
                y: pts[i - 1].y || 0,
                z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * u,
            });
            return out;
        }
        acc += seg;
        out.push(pts[i]);
    }
    return out;
}

function cutStartMetres(pts, metres) {
    if (!pts || pts.length < 2) return pts || [];
    var acc = 0, i;
    for (i = 1; i < pts.length; i++) {
        var seg = localLen(pts[i - 1], pts[i]);
        if (acc + seg >= metres) {
            var u = (metres - acc) / (seg || 1);
            var p = {
                x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * u,
                y: pts[i - 1].y || 0,
                z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * u,
            };
            return [p].concat(pts.slice(i));
        }
        acc += seg;
    }
    return pts;
}

function cubicBezier(p0, p1, p2, p3, n) {
    var out = [];
    var i, t, u;
    for (i = 0; i <= n; i++) {
        t = i / n;
        u = 1 - t;
        out.push({
            x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
            y: 0,
            z: u * u * u * p0.z + 3 * u * u * t * p1.z + 3 * u * t * t * p2.z + t * t * t * p3.z,
        });
    }
    return out;
}

function ctrlOutside(p, dir, handle, st) {
    var q = { x: p.x + dir.x * handle, y: 0, z: p.z + dir.z * handle };
    if (!st) return q;
    var dx = q.x - st.cx, dz = q.z - st.cz;
    var d = Math.sqrt(dx * dx + dz * dz) || 1;
    if (d < st.r * 1.10) {
        q.x = st.cx + dx / d * st.r * 1.12;
        q.z = st.cz + dz / d * st.r * 1.12;
    }
    return q;
}

/** Smooth curve from the end of `aPts` onto the start of `bPts`,
 *  kept outside the circulating island so it cannot knot or cut through. */
function curveJoin(aPts, bPts, st) {
    if (!aPts || !bPts || aPts.length < 2 || bPts.length < 2) {
        return (aPts || []).concat(bPts || []);
    }
    var p0 = aPts[aPts.length - 1];
    var p3 = bPts[0];
    var tIn = unitHeading(aPts[aPts.length - 2], p0);
    var tOut = unitHeading(p3, bPts[Math.min(1, bPts.length - 1)]);
    var dist = localLen(p0, p3);
    var h = Math.max(14, Math.min(28, dist * 0.55));
    var p1 = ctrlOutside(p0, tIn, h, st);
    var p2 = ctrlOutside(p3, { x: -tOut.x, z: -tOut.z }, h, st);
    var curve = cubicBezier(p0, p1, p2, p3, 16);
    return aPts.concat(curve.slice(1), bPts.slice(1));
}

function buildRingPath(ring, roads) {
    var st = ring.stats;
    var rpts = (schematic.smoothClosedCar
        ? schematic.smoothClosedCar(ring.road.pts, 2.2)
        : densifyRingRadial(ring.road.pts, 3));
    st = ringStatsLocal(rpts) || st;
    var arms = [];
    var i;
    for (i = 0; i < roads.length; i++) {
        var a = roads[i];
        if (a.id === ring.road.id) continue;
        if (!a.pts || a.pts.length < 2) continue;
        if (/motorway|trunk/.test(a.class || '') && !/link/.test(a.class || '')) continue;
        if (isPiercingArm(a.pts, rpts, st)) continue;
        if (isFlyover(a.pts, rpts)) continue;
        var d0 = closestOnPoly(rpts, a.pts[0].x, a.pts[0].z);
        var d1 = closestOnPoly(rpts, a.pts[a.pts.length - 1].x, a.pts[a.pts.length - 1].z);
        var attachEnd = d0.d <= d1.d;
        var hit = attachEnd ? d0 : d1;
        if (hit.d > 22) continue;
        var att = attachEnd ? a.pts[0] : a.pts[a.pts.length - 1];
        var outward = polyLen(a.pts);
        arms.push({
            road: a,
            attachEnd: attachEnd,
            d: hit.d,
            ang: angAbout(att, st.cx, st.cz),
            att: att,
            ringHit: hit.p,
            score: classArmScore(a.class, a.name) + Math.min(80, outward) * 0.08 - hit.d * 0.2,
        });
    }
    if (arms.length < 2) return null;
    arms.sort(function (p, q) { return q.score - p.score; });
    var entry = arms[0];
    var exit = null;
    var k;
    for (k = 1; k < arms.length; k++) {
        var span = (entry.ang - arms[k].ang + Math.PI * 2) % (Math.PI * 2);
        /* True CCW span (decreasing localAngle). Prefer a through /
           second exit, 80–200°. Bonus for a named major road. */
        if (span >= 0.9 && span <= 3.6) {
            var sc = arms[k].score;
            if (/秋涛|闻涛|萧绍/.test(arms[k].road.name || '')) sc += 12;
            if (!exit || sc > exit.pick) exit = { arm: arms[k], pick: sc };
        }
    }
    if (!exit) exit = { arm: arms[1], pick: 0 };
    exit = exit.arm;
    var entryPts = walkToward(
        entry.road.pts,
        entry.attachEnd ? entry.road.pts.length - 1 : 0,
        entry.attachEnd ? 0 : entry.road.pts.length - 1,
        90
    );
    /* Leave the approach early and join the circulating carriageway
       part-way into the CCW arc, so the south entry is a smooth curve
       rather than a 90° kink at the southern tangent. */
    var mergeAng = entry.ang - 0.72;
    var leaveAng = exit.ang + 0.52;
    var ringWalk = walkRingCcw(rpts, st, mergeAng, leaveAng);
    var exitPts = walkToward(
        exit.road.pts,
        exit.attachEnd ? 0 : exit.road.pts.length - 1,
        exit.attachEnd ? exit.road.pts.length - 1 : 0,
        110
    );
    entryPts = cutEndMetres(entryPts, 26);
    if (exitPts.length >= 2) exitPts = cutStartMetres(exitPts, 22);
    var path = curveJoin(entryPts, ringWalk, st);
    path = curveJoin(path, exitPts, st);
    path = densifyLocal(path, 4);
    if (path.length < 16) return null;
    return {
        path: path,
        entry: entry,
        exit: exit,
        entryPts: entryPts,
        entryName: entry.road.name || '',
        exitName: exit.road.name || '',
    };
}

function poseOnPath(path, origin, heading0, alongM) {
    var acc = 0, i;
    for (i = 0; i < path.length - 1; i++) {
        var d = localLen(path[i], path[i + 1]);
        if (acc + d >= alongM || i === path.length - 2) {
            var u = d > 1e-6 ? (alongM - acc) / d : 0;
            if (u < 0) u = 0;
            if (u > 1) u = 1;
            var x = path[i].x + (path[i + 1].x - path[i].x) * u;
            var z = path[i].z + (path[i + 1].z - path[i].z) * u;
            var en = coords.fromCar(x, z, heading0 || 0);
            var frame = coords.localFrame(origin.lat, origin.lon);
            var g = frame.fromEastNorth(en.east, en.north);
            var nxt = path[Math.min(path.length - 1, i + 2)];
            var en2 = coords.fromCar(nxt.x, nxt.z, heading0 || 0);
            var g2 = frame.fromEastNorth(en2.east, en2.north);
            return {
                lat: g.lat,
                lon: g.lon,
                heading: compassAlong(g, g2),
                speed: 10,
                ts: Date.now(),
                source: 'demo',
                crs: 'GCJ-02',
            };
        }
        acc += d;
    }
    return null;
}

function prepareLiveDemoStraight(store, samples, seed) {
    seed = seed || { lat: ORIGIN_LAT, lon: ORIGIN_LON };
    var pose0 = {
        lat: seed.lat, lon: seed.lon, heading: 0, speed: 16,
        ts: Date.now(), source: 'demo', crs: 'GCJ-02',
    };
    if (store.ensureAround) store.ensureAround(pose0);
    var q = store.query(pose0);
    if (!q || !q.roads || q.roads.length < 5) {
        return { ok: false, reason: 'few-roads', roadCount: q && q.count || 0 };
    }
    var best = null;
    var i;
    for (i = 0; i < q.roads.length; i++) {
        var r = q.roads[i];
        var score = classScore(r.class, r.name) * 10 + Math.min(polyLen(r.pts), 2500) / 15;
        if (r.pts && r.pts.length >= 4 && (!best || score > best.score)) {
            best = { score: score, road: r };
        }
    }
    if (!best) return { ok: false, reason: 'no-candidate', roadCount: q.count };
    var hit = projectOnPts(best.road.pts);
    if (!hit) return { ok: false, reason: 'no-snap', roadCount: q.count };
    var walked = densifyLocal(walkLocal(best.road.pts, hit, 80, 1200), 22);
    if (walked.length < 8) return { ok: false, reason: 'short-path', roadCount: q.count };
    var routePts = localToGcj(walked, pose0, 0);
    var path = sampleGcjPath(routePts, samples || 600, 16, 13);
    if (path.length < 2) return { ok: false, reason: 'no-path', roadCount: q.count };
    return {
        ok: true,
        pose: {
            lat: path[0].lat, lon: path[0].lon, heading: path[0].heading,
            speed: path[0].speed, ts: Date.now(), source: 'demo', crs: 'GCJ-02',
        },
        routePts: routePts,
        motionPath: path,
        roadName: best.road.name || '',
        roadClass: best.road.class || '',
        roadCount: q.count,
        junctionKind: 'road',
        junctionName: best.road.name || '杭州道路',
        origin: { lat: pose0.lat, lon: pose0.lon },
    };
}

function prepareLiveDemo(store, samples) {
    if (!store || typeof store.query !== 'function') return { ok: false, reason: 'no-store' };
    try {
        var i, found = null;
        for (i = 0; i < LIVE_SEEDS.length; i++) {
            var seed = LIVE_SEEDS[i];
            var pose0 = {
                lat: seed.lat, lon: seed.lon, heading: 0, speed: 12,
                ts: Date.now(), source: 'demo', crs: 'GCJ-02',
            };
            if (store.ensureAround) store.ensureAround(pose0, { ahead: 450, behind: 450, side: 450 });
            var q = store.query(pose0, { ahead: 450, behind: 450, side: 450 });
            if (!q || !q.roads || q.roads.length < 5) continue;
            var ring = pickBestRing(q.roads);
            if (!ring) continue;
            var built = buildRingPath(ring, q.roads);
            if (!built) continue;
            found = { seed: seed, pose0: pose0, q: q, ring: ring, built: built };
            break;
        }
        if (!found) return prepareLiveDemoStraight(store, samples, LIVE_SEEDS[LIVE_SEEDS.length - 1]);
        var routePts = localToGcj(found.built.path, found.pose0, 0);
        var motion = sampleGcjPath(routePts, samples || 600, 12, 10);
        if (motion.length < 2) return { ok: false, reason: 'no-path', roadCount: found.q.count };
        /* Stand on the approach, ~22 m before the ring, so the card
           shows the real circus ahead rather than a mid-ring pose. */
        var approachLen = 0, k;
        var entryPts = found.built.entryPts || [];
        for (k = 1; k < entryPts.length; k++) approachLen += localLen(entryPts[k - 1], entryPts[k]);
        var poseAlong = Math.max(6, approachLen - 36);
        var pose = poseOnPath(found.built.path, found.pose0, 0, poseAlong) || {
            lat: motion[Math.min(40, motion.length - 1)].lat,
            lon: motion[Math.min(40, motion.length - 1)].lon,
            heading: motion[Math.min(40, motion.length - 1)].heading,
            speed: 10, ts: Date.now(), source: 'demo', crs: 'GCJ-02',
        };
        var label = found.seed.label;
        var armName = found.built.entryName || found.built.exitName;
        if (armName && label.indexOf(armName) < 0) label = armName + '环岛';
        return {
            ok: true,
            pose: pose,
            routePts: routePts,
            motionPath: motion,
            roadName: found.ring.road.name || armName || '',
            roadClass: 'roundabout',
            roadCount: found.q.count,
            junctionKind: 'roundabout',
            junctionName: label,
            junctionId: found.ring.road.id,
            lat: found.seed.lat,
            lon: found.seed.lon,
            radius: found.ring.stats.r,
            entryName: found.built.entryName,
            exitName: found.built.exitName,
            origin: { lat: found.pose0.lat, lon: found.pose0.lon },
        };
    } catch (e) {
        return { ok: false, reason: (e && e.message) || String(e) };
    }
}

function pointAlongRoute(route, hit, metres) {
    if (!route || route.length < 2 || !hit) return null;
    var i = hit.i;
    var lat = hit.lat;
    var lon = hit.lon;
    var remaining = metres;
    var travelled = 0;
    var heading = hit.heading;
    while (i < route.length - 1) {
        var nxt = route[i + 1];
        var d = coords.distanceGcj(lat, lon, nxt.lat, nxt.lon);
        if (d < 1e-3) {
            i++;
            lat = nxt.lat;
            lon = nxt.lon;
            continue;
        }
        if (remaining <= d) {
            var t = remaining / d;
            return {
                lat: lat + (nxt.lat - lat) * t,
                lon: lon + (nxt.lon - lon) * t,
                heading: coords.bearingGcj(lat, lon, nxt.lat, nxt.lon),
                dist: travelled + remaining,
                i: i,
            };
        }
        heading = coords.bearingGcj(lat, lon, nxt.lat, nxt.lon);
        remaining -= d;
        travelled += d;
        lat = nxt.lat;
        lon = nxt.lon;
        i++;
    }
    if (travelled < 1) return null;
    return { lat: lat, lon: lon, heading: heading, dist: travelled, i: i, end: true };
}

function dirFromDelta(d) {
    var abs = Math.abs(d);
    if (abs >= 135) return d < 0 ? 'UTURN_LEFT' : 'UTURN_RIGHT';
    if (abs >= 50) return d > 0 ? 'RIGHT' : 'LEFT';
    if (abs >= 18) return d > 0 ? 'SLIGHT_RIGHT' : 'SLIGHT_LEFT';
    return 'STRAIGHT_ON';
}

function isRightish(dir) {
    return dir === 'RIGHT' || dir === 'SLIGHT_RIGHT' || dir === 'HIGHWAY_OUT_RIGHT';
}

function formatLookDist(metres) {
    if (metres >= 1000) {
        var km = metres / 1000;
        var s = km >= 10 ? String(Math.round(km)) : (Math.round(km * 10) / 10).toFixed(1).replace(/\.0$/, '');
        return { dist: s, unit: 'km' };
    }
    return { dist: String(Math.max(1, Math.round(metres))), unit: 'm' };
}

/**
 * Derive a turn badge from the actual route ahead of `pose`, so the
 * on-HUD arrow matches the green line (no canned right-turn when the
 * path bends left).
 */
function maneuverFromRoute(route, pose, lookAheadM) {
    lookAheadM = lookAheadM == null ? 120 : lookAheadM;
    var fallback = formatLookDist(lookAheadM);
    var straight = { kind: 'turn', dir: 'STRAIGHT_ON', dist: fallback.dist, unit: fallback.unit };
    if (!route || route.length < 2 || !pose) return straight;
    var hit = coords.projectOnGcjPolyline(pose.lat, pose.lon, route);
    if (!hit) return straight;
    var look;
    var last = null;
    for (look = 40; look <= 400; look += 10) {
        var tgt = pointAlongRoute(route, hit, look);
        if (!tgt) break;
        last = tgt;
        var d = coords.headingDelta(hit.heading, tgt.heading);
        if (Math.abs(d) >= 18) {
            var fd = formatLookDist(tgt.dist);
            return { kind: 'turn', dir: dirFromDelta(d), dist: fd.dist, unit: fd.unit, delta: d };
        }
        if (tgt.end) break;
    }
    if (last && last.end) {
        var fd2 = formatLookDist(last.dist);
        var d2 = coords.headingDelta(hit.heading, last.heading);
        return { kind: 'turn', dir: dirFromDelta(d2), dist: fd2.dist, unit: fd2.unit, delta: d2 };
    }
    return straight;
}

function findPoseWithTurn(route, motionPath, preferRight) {
    if (!motionPath || !motionPath.length) return null;
    var midI = Math.floor(motionPath.length * 0.35);
    var mid = {
        pose: motionPath[midI],
        maneuver: maneuverFromRoute(route, motionPath[midI], 120),
        index: midI,
    };
    if (!route || route.length < 2) return mid;
    var i, rec, m, metres, loose = null, anyTurn = null;
    for (i = 0; i < motionPath.length; i++) {
        m = maneuverFromRoute(route, motionPath[i], 120);
        rec = { pose: motionPath[i], maneuver: m, index: i };
        metres = (m.unit === 'km' ? parseFloat(m.dist) * 1000 : parseFloat(m.dist)) || 0;
        if (m.dir !== 'STRAIGHT_ON' && !anyTurn) anyTurn = rec;
        if (preferRight && isRightish(m.dir) && metres >= 80 && metres <= 200) return rec;
        if (preferRight && isRightish(m.dir) && !loose) loose = rec;
    }
    return loose || anyTurn || mid;
}

module.exports = {
    mainRouteMetres: mainRouteMetres,
    sCurveMetres: sCurveMetres,
    flyoverSEMetres: flyoverSEMetres,
    sampleMetresPath: sampleMetresPath,

    ORIGIN_LAT: ORIGIN_LAT,
    ORIGIN_LON: ORIGIN_LON,
    buildRoads: buildRoads,
    toJson: toJson,
    poseAt: poseAt,
    metresToGcj: metresToGcj,
    VIEWS: VIEWS,
    viewPose: viewPose,
    motionPath: motionPath,
    junctionMotionPath: junctionMotionPath,
    routePts: routePts,
    roundaboutThruMetres: roundaboutThruMetres,
    roundaboutThruRoutePts: roundaboutThruRoutePts,
    scurveRoutePts: scurveRoutePts,
    routeFor: routeFor,
    nearRoundabout: nearRoundabout,
    roundaboutDemoManeuver: roundaboutDemoManeuver,
    prepareLiveDemo: prepareLiveDemo,
    sampleGcjPath: sampleGcjPath,
    maneuverFromRoute: maneuverFromRoute,
    findPoseWithTurn: findPoseWithTurn,
    isRightish: isRightish,
};
