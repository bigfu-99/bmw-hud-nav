# bmw_hud_nav 2.4.9

v2.4.9 defaults to **路口简图**: a compact left-side 2.5D junction card with filled light-grey pavement, a modest green route (`#10F078`), a filled white chevron on the approach, and a curved turn badge + distance. Demo mode follows the real packed Hangzhou 秋涛路环岛. CarPlay guidance still keeps a green preview without a full polyline, and in-view road cells no longer flicker off. v2.4.8 stability is unchanged. v2.4.7 fixed the real HUD showing only a faint line (or a single point):
road/glow shaders now use NDC layer UVs instead of `gl_FragCoord`, grey
roads are brighter for the optical combiner, and Demo mode runs on real
Hangzhou streets. v2.4.6 localised the settings page to Simplified Chinese and fixed
the “only a point on the HUD” case: after `oap_link` packs `src/` into
`javascript/app.js`, the app now still finds `data/roads` and
`data/car_gps.json`, and it decodes the inherited `currentLocation`
WGS-84 struct (plus `{value:…}` wrappers) before converting to GCJ-02.
Turn on **演示模式** in a garage with no GPS to preview the Hangzhou /
Jiaxing road net. HUD distance text stays ASCII (`120m`, `1.2km`).

v2.4.5 fixed the hard start failure left in 2.4.4: the official runner
only `require()`s the bundle, so the entry module must construct the app
and call `start()` at load time. v2.4.4 fixed `initialized()`, the
`ROOT_APP` stack, and the boot log at `/tmp/bmw_hud_nav_boot.log`.

Custom iDrive 7 HUD navigation. The default **Vector 3D** mode redraws the
roads in front of the car as a real 3D vector mesh (thin grey net, glowing
green route, white chevron) and stacks the turn arrow + remaining distance
on the right. It is built for CarPlay + 高德: 高德 keeps speaking the
turns, while the head unit draws the map from real coordinates.

v2.4.3 keeps every road from the 2.4.1/2.4.2 Zhejiang pack but stores
them as gzip `0.25°` chunks so the package fits the head-unit disk
quota (the 2.4.2 install failed with `E_APP_MANAGER_MAX_DISK_USAGE_EXCEEDED`
because 3,474 small JSON files wasted 4 KB blocks and finished over 50 MB).

v2.4.2 is the installable store package. It keeps the 2.4.1 Zhejiang
road pack and native car GPS, and fixes the head-unit installer crash
(`NpmPackageManager` ENOENT) by shipping an official-style empty
`npm-shrinkwrap.json` and placing the road tiles inside the staged
`package/data/` tree so they survive `oap_link.build()`.

v2.4.0 reads the car's own GPS from the native SOME/IP interface
`de.bmw.infotainment.navigation.positioning.Positioning` (`currentLocation`,
with `rawPositionData` as automatic backup). The default location source
is **Auto (Car GPS → Phone)**: after install, open CarPlay 高德 and drive
— no phone pose push is required. If the native fix is missing, a phone
POST to port 18777 takes over seamlessly. Settings can still force
Car GPS or Phone only.

v2.4.1 expands the offline GCJ-02 road pack to all of Jiaxing and
Hangzhou (no gaps while crossing Pinghu, Jiashan, Haining, Tongxiang,
Xiaoshan, Yuhang, Linping, Fuyang or Lin'an) plus a province-wide
motorway / trunk / primary / secondary net, so driving on to Ningbo,
Shaoxing, Huzhou, Jinhua, Taizhou or Wenzhou does not hit a blank map.
Tiles still load on demand around the car (at most ~20 resident tiles)
so the iDrive 7 never holds the whole province in RAM. When CarPlay 高德 is guiding and you have not pushed
a full `/api/route`, the HUD infers a short green preview from the
turn type, remaining distance and optional street name snapped onto
that local net. A manual route still wins while it is fresh; if the
net cannot support a confident match, only the grey roads and the
CarPlay arrow are shown.

v2.3.0 keeps the real road topology (junction order, forks, flyover
layers, roundabout exits) but lightly stylizes the geometry like a
metro map: messy GPS/OSM polylines are simplified and filleted into
long straights plus constant-curvature arcs. A look-ahead,
critically-damped heading spring turns the camera early and smoothly,
so corners no longer tick-tick-tick. Mesh geometry still rebuilds at
most once a second, and only when the car leaves a buffer; between
rebuilds the world is followed at 20 Hz with a stable origin.

v2.2.1 was the shippable OEM pass: the Inter `m` no longer grows a 1 px
hairline, the roundabout icon points the same way as the 3D green exit
(10 o'clock in the demo), and a soft black pill behind the arrow and
distance knocks out the road net so it never shows through the badge.

v2.2.0 raised the camera, added screen-space minimum line widths, a black
casing, Inter typography (`120m`) and a chevron sitting about 23% up from
the bottom with a fading grey tail.

Schematic (v1 template) and Arrow-only modes are still in the settings page.

## What you need on the car

- Rooted iDrive 7 / MGU with [mgu-store](https://github.com/robertnisipeanu/mgu-store)
- `cluster-render` already installed (it comes with Maps on cluster / HUD Widgets)
- This package: `bmw_hud_nav@2.4.9.tgz`, installed from a USB stick or
  `deploy/hu install --artifact …`

## First-run (native car GPS, Auto)

1. Install the package, open **HUD Nav** on the center display.
2. Confirm **显示模式：路口简图** and **Location: Auto (Car GPS → Phone)**. Enable HUD.
3. Turn on **演示模式** once to check the picture on the windshield (the packed
   Hangzhou 秋涛路环岛). Move X/Y and scale if needed, then turn Demo off.
4. Connect the iPhone to the car's Wi-Fi / hotspot. On the phone open
   `http://172.16.222.97:18777` (or the address shown on the status / hint
   line — it lists the head unit's current IPv4).
5. Tap **开始推送定位**. If Safari refuses Geolocation on plain HTTP
   (common on iOS), use an iOS Shortcut instead:

   `POST http://172.16.222.97:18777/api/pose`  
   JSON `{ "lat": 31.23, "lon": 121.47, "heading": 90, "speed": 12, "crs": "WGS-84" }`

   WGS-84 (iPhone) and GCJ-02 (Amap) are both accepted; the car converts
   everything to GCJ-02.
6. Optional green line: on the same page paste an Amap `polyline`
   (`lon,lat;lon,lat;…`) and tap 发送路线, or POST `/api/route`.
   CarPlay 高德 continues to provide the arrow and distance through
   `GuidanceEventList`.
7. `GET /api/status` shows the current fix, heading, loaded roads and route
   point count.

Low-rate phone fixes (1–5 Hz) are interpolated at 20 Hz, including heading
wrap at 0°/360°. The chase heading then looks ~34 m ahead and is eased
with a critically-damped spring so turns stay continuous at 20 Hz / 30 fps.

## Native car GPS

The package already talks to this unit's Positioning service
(`Main_Instance.currentLocation`, WGS-84 Double lat/lon + heading;
`rawPositionData` if the map-matched fix is invalid or stalls). Auto mode
prefers a fresh native fix and falls back to the phone bridge on port 18777.
`GET /api/status` exposes `carGps.source`, `carGps.rawLat`, `carGps.rawLon`,
`carGps.heading`, `carGps.lastUpdateMs` and `carGps.error` so a bad frame
is obvious. You can force **Car GPS** or **Phone (18777)** in settings.

The older scan command is no longer required on this car:

```
grep -iE "latitude|longitude|gnss|gps|heading" /etc/oap/someip/someip-interfaces.json
```

## Offline roads

Tiles live in `data/roads/` as GCJ-02. The package ships:

- `demo.json` — a built-in demonstration interchange / S-curve / roundabout
  (fallback geometry). Demo mode prefers a real packed Hangzhou junction
  (秋涛路环岛, `osm_4375910`) from the Zhejiang net
- `index.json` + `chunks/c_*.json.gz` — Jiaxing + Hangzhou in full, plus
  a Zhejiang-wide arterial net, loaded lazily around the car

Urban cores (Pinghu, Jiaxing city, Jiashan, Haiyan, Haining, Tongxiang,
Hangzhou core / Binjiang / Xiaoshan / Yuhang / Linping / Qiantang,
Fuyang, Lin'an) keep residential and unclassified streets. The rest of
those two prefectures keeps tertiary and above; the rest of Zhejiang
keeps motorway / trunk / primary / secondary and their ramps. Rebuild
a pack from a desktop with `tools/pack_zj_from_pbf.py` (a Zhejiang
`.osm.pbf`) or `tools/build_zj_roads.js` (Overpass). City roads change
slowly; updating about once a year is enough. A new unmapped slip road
simply means that short green preview is skipped — the CarPlay arrow
and distance stay correct.

The green line is, in order: a fresh manual `/api/route`, otherwise a
CarPlay-inferred preview on the local net, otherwise no green line.

To add a real city from a desktop:

```
node tools/fetch_osm_roads.js --around 121.47,31.23 --radius 4000 --out data/roads/city.json
```

The tool talks to the public OSM Overpass API, converts WGS-84 → GCJ-02,
simplifies polylines and writes the grid. Copy the file onto the head unit
(or rebuild the tarball).

## Render modes

| Mode        | What is drawn                                      |
|-------------|-----------------------------------------------------|
| Vector 3D   | `mesh` layer (real geometry) + arrow overlay        |
| Schematic   | v1 self-drawn template (turn type, not real shape)  |
| Arrow only  | Arrow and distance only                             |

cluster-render protocol used by Vector 3D (see upstream `PROTOCOL.md`):

- mesh geometry message `M`: `u32 ref, part, vertices, indices, u8 mask`,
  then float32 positions / optional normals / texcoords / colors, then u16
  indices. A part's geometry may be replaced **at most once a second**.
- camera via `set`: `cx,cy,cz,crx,cry,crz`, perspective `fov`, `near`, `far`.
  The camera looks down its −z, angles are right-handed degrees.
- shaders are **GLSL ES 1.00** (`#version 100`), with reserved `u_mvp` etc.
- 20 Hz `set` moves the camera between geometry rebuilds.

## Files

- `src/` — Node 8.16 app (no optional chaining, `??`, or object spread)
- `data/roads/demo.json` — built-in vector world
- `data/roads/index.json` + `data/roads/chunks/` — Zhejiang offline pack (lazy)
- `data/car_gps.json` — empty car-GPS hook
- `preview_vector3d.png` / `preview_vector3d_v23.png` / `preview_vector3d_v23_motion.mp4` — same mesh, camera
  and shading as the car (2× SSAA previews, additive windshield mix)
- `tools/check_node8.js`, `tools/test_vector.js`, `tools/test_render.js`, `tools/test_zj_roads.js`

MIT license. This is unofficial software; use it at your own risk, and keep
factory speed / speed-limit graphics unobstructed on the HUD.
