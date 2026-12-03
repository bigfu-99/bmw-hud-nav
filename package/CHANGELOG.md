# Changelog

## 2.4.9 — 2026-12-03

- Default HUD mode is **路口简图** (`minimal`, `settingsRev` 3): a compact
  left-side 2.5D junction card, not the 2.4.8 first-person mint sash
  and not a dense city mesh. Existing 2.4.8 installs that still have
  the stock (100, 90) placement are moved down to y=230 once. 「3D 路网」
  and 「仅箭头」 are unchanged. Settings stay in Simplified Chinese.
- Context roads are drawn as filled light-grey pavement plates with a
  thin darker curb, not thin white line-art. A filled white chevron
  sits on the approach pavement. The highlighted route is `#10F078`.
- Nearby roads are filtered to the intersection and its arms. Coarse
  hook ramps that are not on the driven path are dropped so the card
  stays clean. Parallel motorways that only skim a rotary, and chords
  through a roundabout island, are still dropped.
- The junction camera is an oblique 2.5D view framed around the car,
  the approach, and the driven exit — not a top-down map of the whole
  intersection.
- Demo mode follows a real packed Hangzhou junction — 秋涛路环岛
  (`osm_4375910`, GCJ-02 30.27667, 120.19990), entry and exit both 秋涛路,
  with China-correct counterclockwise circulation. The green path uses
  the real approach, the eastern circulating kerb, and the north exit;
  the turn badge follows that curvature (a curved arrow + metres).
  Closed circular ways in the Zhejiang pack are still detected at load
  time and promoted to `roundabout`. Demo mode never invents a lane
  row; a lane-arrow row is drawn only when CarPlay or guidance provides
  lane data.
- Functional 2.4.8 behaviour is kept: pinned road-cache, 8-second route
  hold, `inferOrPredict` when CarPlay has no polyline, Chinese
  settings, and the no-pose status line.


## 2.4.8 — 2026-11-29

- Default HUD mode is now **极简路线**: a single glowing mint ribbon of
  the road ahead, the white self-car chevron, and the turn + distance
  badge. The dense grey street net is no longer the default (it remains
  available as 「3D 路网」). The old 「简图」 template mode is folded
  into 极简路线. Existing 2.4.7 installs are migrated once via
  `settingsRev`.
- CarPlay (Amap) navigation now keeps a stable green preview even when
  the head unit only reports a turn type and remaining distance, not a
  full polyline: the app follows the offline road ahead and turns at
  that distance. If the junction cannot be matched, it still draws a
  predicted ribbon instead of showing nothing. A last-good route is
  held for 8 seconds so the line does not blink out.
- Flickering “route boxes” from chunk/tile LRU evicting cells still in
  view is fixed: the current pose window is pinned, more chunks stay
  resident, and gzip rows are no longer reloaded every tick.
- Status bar: if there is no car/phone fix, it now says
  「未获取到车机定位，无法画出导航路线」. Demo mode still previews
  the minimal ribbon without a GPS fix.

## 2.4.7 — 2026-11-28

- Fixed the GLES2 viewport bug that cropped the 3D road net on the real
  HUD to a faint sliver: `ROAD_FS` / `GLOW_FS` no longer compute UV from
  `gl_FragCoord / u_res`. The vertex shader outputs `varying vec3 v_clip
  = gl_Position.xyw`, and the fragment shader computes
  `uv = (v_clip.xy / max(v_clip.z, 1e-4)) * 0.5 + 0.5`. Dividing in the
  FS (with a `1e-4` mediump-safe floor, not `1e-6`) keeps perspective
  interpolation correct and avoids discarding the near end of a triangle
  that crosses `w = 0`. The unused `u_res` uniform / IPC is gone.
  Fades stay correct wherever cluster-render places the layer (default
  `x=100, y=90, 420×220` on the 800×480 HUD).
- Optical HUD visual hierarchy: background roads are mid grey
  `rgb(115, 128, 142)` (links one step darker) at 1.45 px, and the
  highlighted route is a saturated low-R green `#10F078` at 1.8× that
  width so it stays distinct after additive compositing on a daytime
  sky. The self-car chevron is ~30% larger; the invisible black outline
  is gone, replaced by a 4–6 px transparent gap between the tip and the
  start of the green line. Turn-badge `120m` is lowered 5 px with a 4 px
  gap between the number and the unit (HUD atlas remains ASCII). Isolated
  short road fragments are dropped and the far / right fade is tighter.
- Demo route tagging: `setRoute(..., { source: 'demo' })` and any route
  name starting with `demo-` is a demo route, not a 6-hour manual lock.
  Leaving Demo mode restores `auto` / car / phone inference, clears the
  demo route and leftover `_demoSample`, and resets smoothing to 0.065.
  The Demo turn badge is derived from the green line ahead, so a right-
  turn `120m` icon only appears when the path actually bends right.
- In-car Demo mode now starts on real Hangzhou roads (Fengqi Rd /
  Zhonghe Elevated, east of West Lake) instead of a synthetic
  interchange stamped on Shanghai.


## 2.4.6 — 2026-11-28

- Settings page and every RHMI locale (including English fallbacks) are now
  Simplified Chinese. Button labels, mode/source names and the status line
  show GPS yes/no, a short lat/lon, how many nearby roads loaded, and
  whether a route is matched. The HUD raster atlas is still ASCII-only, so
  remaining-distance text stays `120m` / `1.2km`.
- Fixed “HUD only shows a single point” when the official runner bundles
  `src/` into `javascript/app.js`. Road tiles and `car_gps.json` are now
  resolved from `process.argv[1]`, `require.main`, `cwd` and parent
  `data/roads` folders, not just `__dirname`.
- `currentLocation` decode now unwraps `{value:…}` SOME/IP wrappers and
  walks the inherited GuidableLocation / GeoLocation / BaseLocation /
  Wgs84Coordinate3D nest, so a real car fix is not dropped. WGS-84 is
  still converted to GCJ-02 before the Zhejiang road query.
- The “演示模式” toggle is labelled clearly: with no GPS (typical in an
  underground garage) turning it on immediately plays the Hangzhou /
  Jiaxing preview net so the render path can be checked.


## 2.4.5 — 2026-11-28

- Fixed the actual reason a tap on the HUD Nav tile did nothing: the
  official `javascript/runner.js` (and oap_link's fallback LOADER) only
  `require()`s the bundle. `robertn_waze_cluster` and `robertn_store`
  construct the app and call `start()` at the bottom of the entry module.
  2.4.4 still only exported the class (`module.exports = HudNavApp`), so
  the process defined the class and exited immediately. The entry now
  does `new HudNavApp(); app.start()` the same way the working apps do.
- The 2.4.4 start-order, `initialized()` fallback, ROOT_APP stack fix
  and boot log are unchanged.


## 2.4.4 — 2026-11-28

- Fixed the head-unit start path that made a tap on the HUD Nav tile do
  nothing (no `oap_12231` process). `initialized()` is now always called,
  even when RHMI binding or entry-point registration fails, so
  OAPController no longer kills the process before the settings page can
  open. `new HudController(...)` and HUD start are wrapped in `try/catch`
  and run only *after* `registerActive()` + `initialized()`, matching
  `robertn_waze_cluster`.
- Fixed `applicationStackChanged`: the HMI delivers the stack as an
  object keyed by `ROOT_APP`, not as an array. The old array walk missed
  the slot and could hide the page immediately after a tile click. Also
  handles `restoreHmi` like the reference apps.
- The HUD and UI timers are no longer `unref()`'d, so Node cannot exit
  because every handle was unref'd before the SDK sockets were up. The
  phone HTTP server may still unref.
- Start steps and exceptions are appended to `/tmp/bmw_hud_nav_boot.log`
  (last 80 lines, all writes in try/catch). Map pack, shrinkwrap and
  disk-quota size from 2.4.3 are unchanged.


## 2.4.3 — 2026-11-28

- Fixed `E_APP_MANAGER_MAX_DISK_USAGE_EXCEEDED` on the head unit. The
  2.4.2 pack kept all 191,037 roads as 3,474 small uncompressed JSON
  tiles (~38.5 MB logical, and well over 50 MB once each file is rounded
  to a 4 KB flash block), which overflowed the OAP app disk quota.
- The same road net is now stored as 208 gzip `0.25°` chunks with
  integer-delta coordinates (`×1e5`, `zlib` level 9). After install the
  pack is about 4.7 MB of 4 KB blocks — roughly an 8–10× shrink — and
  the file count drops from thousands to a few hundred. `road_store.js`
  gunzips a chunk on demand and still caches only the overlapping
  `0.05°` subtiles (LRU 20) so heap stays low.
- Install packaging from 2.4.2 is unchanged: empty `npm-shrinkwrap.json`
  in `files[]`, tiles live inside `package/data/`. Map coverage, native
  car GPS, Auto location and CarPlay green-line inference are unchanged.


## 2.4.2 — 2026-11-28

- Fixed head-unit install: `NpmPackageManager::installDependencies` failed
  with `ENOENT` in `source_tmp` because the 2.4.1 source package was missing
  `npm-shrinkwrap.json`. After `oap_link.build()` the app manager saw
  `dependencies: { "oap-sdk": "24.10.2" }` with no lockfile and no
  `node_modules/oap-sdk`, then crashed reading a missing package.json.
  The package now ships the same empty shrinkwrap official mgu-store apps
  use (`lockfileVersion: 1`, `dependencies: {}`) and lists it in `files[]`,
  so npm does not try to fetch oap-sdk.
- The Zhejiang road tiles and `car_gps.json` now live inside the staged
  tree (`package/data/`) and are listed in `files[]`. `oap_link.build()`
  only copies the tree folder into the installed app, so a root-level
  `data/` in 2.4.1 would have been dropped after a successful install.
- Map coverage, native car GPS, Auto location and CarPlay green-line
  inference are unchanged from 2.4.1.



## 2.4.1 — 2026-11-28

- Expanded the offline GCJ-02 road pack to the whole of Jiaxing and
  Hangzhou (no coverage gaps across Pinghu, Jiashan, Haiyan, Haining,
  Tongxiang, Xiaoshan, Yuhang, Linping, Qiantang, Fuyang and Lin'an)
  plus a province-wide motorway / trunk / primary / secondary net so
  trips onward to Ningbo, Shaoxing, Huzhou, Jinhua, Taizhou or Wenzhou
  still have a grey net. Urban cores keep residential streets; rural
  parts of the two prefectures keep tertiary and above.
- Tiles remain lazy-loaded (LRU cap 20). Native car GPS, Auto location
  and CarPlay green-line inference from 2.4.0 are unchanged.


## 2.4.0 — 2026-11-28

- Native iDrive 7 GPS: subscribe to
  `de.bmw.infotainment.navigation.positioning.Positioning` / `Main_Instance`
  with the same `signals.watch` + `subscribe` / `getValue` path as
  GuidanceEventList. Primary field is `currentLocation` (WGS-84 Double
  lat/lon + heading + `coordinatesValid`); `rawPositionData` takes over
  automatically when the primary is invalid or stale. Flat and nested
  (`position` / `coordinate`) layouts are both accepted. Out-of-range,
  `(0,0)` and `coordinatesValid === false` frames are dropped. Heading
  is wrapped to `[0, 360)`. Speed is taken from the frame when present,
  otherwise estimated from successive positions.
- Default location is **Auto (Car GPS → Phone)**. A live native fix is
  preferred; a phone POST to `/api/pose` fills in when the car has no
  signal. Settings can still pin Car GPS or Phone. `/api/status` reports
  `carGps.source`, `rawLat`, `rawLon`, `heading`, `lastUpdateMs`, `error`.
- `package/manifest.json` now declares the Positioning attributes so the
  head unit grants the subscription.
- Zhejiang offline tiles, Demo world and CarPlay green-line inference
  from 2.3.1 are unchanged.


## 2.3.1 — 2026-11-28

- Offline Zhejiang road pack (GCJ-02) covering Pinghu, Hangzhou core +
  Binjiang / Xiaoshan / Yuhang, Fuyang, and the motorway / trunk / primary
  corridor between them. Roads are sharded into 0.05° tiles and loaded on
  demand (`src/road_store.js`), with a small LRU so the head unit does not
  read every `data/roads/*.json` into memory at startup. `demo.json` is
  still loaded in full for Demo mode.
- When CarPlay 高德 is guiding and no fresh manual `/api/route` has been
  posted, `src/route_infer.js` snaps the car onto the local net, walks
  ahead by the remaining distance, and picks the exit that best matches
  the turn type (and street name when present). Ambiguous or unmapped
  junctions fail safe: grey net + arrow only, never a guessed green line
  through a block.
- Desktop rebuild: `tools/build_zj_roads.js` (Overpass) or
  `tools/pack_zj_from_pbf.py` from a Zhejiang OSM extract.

## 2.3.0 — 2026-11-28

- Diagnosed the "stuttering on turns" as a heading staircase: the path
  sampler and snap-to-route used each polyline segment's raw tangent, so
  heading jumped a few degrees at every vertex, and the preview rebuilt
  the whole world from that heading every frame.
- Metro-map / schematic beautification (`src/schematic.js`): Douglas-Peucker
  simplify + circular fillets + even resampling, endpoints locked so
  topology (forks, flyovers, roundabout exits) stays exact. Applied to
  the demo path, stored roads, posted routes and the mesh builder (in
  place of Catmull-Rom, which would have warped the fillets).
- Look-ahead critically-damped heading spring (`src/follow_cam.js`,
  ωn ≈ 5.2, look-ahead 34 m, max 80°/s). Camera / world yaw eases toward
  a point ahead of the car. Mesh rebuilds only when the pose leaves a
  buffer and at most once a second; between rebuilds the six world parts
  follow at 20 Hz from a stable origin.
- Demo motion interpolates between path samples instead of floor-indexing.
  Offline windshield previews use additive mixing (`glass + hud.rgb * α`)
  so the black badge scrim is optically transparent, as on the real HUD.

## 2.2.1 — 2026-11-27

- Font atlas samples are clamped to each glyph box, so bilinear scaling
  can no longer pick up a 1 px hairline from the next character (visible
  on the right of `m` in 2.2.0).
- The roundabout icon now has a short entry stem at the bottom, a 35%
  grey full ring, a white highlight on the travelled arc, and a rounded
  exit arrow that follows `exitAngle` (degrees from 12 o'clock, negative
  to the left). The demo circus uses `-60` so the arrow points to
  10 o'clock, matching the 3D green exit.
- A soft black pill/radial scrim sits behind the turn icon and distance
  on the overlay. On the real HUD black is optically transparent, so this
  knocks out the mesh behind the badge without leaving a black plate.

## 2.2.0 — 2026-11-27

- Steeper oblique camera (pitch about −26°, chevron at ~23% up from the
  bottom of the viewport) so interchanges, S-bends and the roundabout stay
  readable, with a fading grey tail under the marker.
- Screen-space minimum widths (green ≥ 1.8 px, grey ≥ 1.1 px) plus a soft
  top / radial / right / bottom fade, so distant lines dissolve to black
  instead of breaking into dotted fragments. The right fade keeps the net
  out from behind the arrow and distance.
- Near-end green is 1.5× thicker, with a solid mint core (`#42E890`) and a
  tight glow, plus a 2–3 px black casing on the route and elevated roads.
  Roundabout arms now stop at the ring instead of crossing the interior, and the demo route uses tangent entry/exit flares so the green joins the circus without a 90-degree corner.
  The onboard fragment shader uses a softer `v_edge` falloff; offline
  previews are 2× supersampled.
- Chevron is slightly taller (about 1.35:1, concave base, 1.5 px black
  outline) and leaves the green along the spline tangent.
- Distance typography is a pre-rendered Inter SemiBold atlas (`0-9 . m k`)
  so the head unit needs no font files. Distances read `120m` / `1.2km`
  (unit at ~68% size, same baseline) with the turn icon to the left.
  Unused fork / highway arrows sit at 35% opacity.
- Ordinary roads are a cooler mid-grey (about 58–65% luminance) so cruise
  horizontals stay visible on a dark windshield.
- Demo world: east–west motorways are clipped at the circus, and the
  S-curve scene has extra frontage, laterals and a collector.

## 2.1.0 — 2026-11-27

- Visual polish for Vector 3D: centripetal Catmull-Rom smoothing on every
  road and the green route, so S-bends, flyovers and roundabout entries no
  longer show hard corners.
- Strict draw order with a dark outline on elevated roads and a black
  underlay under the mint-green core (`#4DF5A5` with a restrained `#1ED682`
  glow). Duplicate / opposite-direction centreline copies are dropped, and
  grey segments that run along the route are masked so the green sits in a
  clean corridor.
- The chevron is a concave-base white nav arrow with a black outline. When
  a route is present the pose is snapped to the centreline, the green starts
  under the marker, and a short fading grey tail is all that remains behind
  the car. Between 1 Hz mesh rebuilds the world parts are transformed at
  20 Hz so the marker stays locked and the camera no longer drags.
- Location smoothing tau is shorter (0.065 s, 0.045 s in Demo). The chase
  camera is a little longer and slightly right of the car so the net has
  room on the left and the arrow stack has air on the right.

## 2.0.0 — 2026-11-27

- **Vector 3D** is the default render mode: real road geometry is rebuilt as
  a cluster-render `mesh` (GLSL ES 1.00, 1 Hz geometry, 20 Hz camera) with a
  thin grey net, a glowing green route and a white car chevron. The right
  side still draws the turn arrow and distance on the same HUD target.
- Pluggable location: **Phone (port 18777)** is the default. A phone on the
  car Wi-Fi opens `http://172.16.222.97:18777` (or the head unit's own
  address) to stream Geolocation / compass, or an iOS Shortcut POSTs
  `/api/pose` and `/api/route`. Coordinates are converted to GCJ-02.
- **Car GPS** is reserved: fill `data/car_gps.json` after scanning
  `/etc/oap/someip/someip-interfaces.json`, then switch the location source.
- Offline road grid in `data/roads/` (0.01° cells). A built-in interchange +
  S-curve + roundabout demo world ships for Demo mode. `tools/fetch_osm_roads.js`
  pulls a city from the OSM Overpass API and packs GCJ-02 tiles.
- Schematic and Arrow-only modes from 1.x remain, switchable from the
  center-display settings page.

## 1.1.0 — 2026-11-27

- New **Arrow only (live map)** mode: draws just the turn arrow and remaining
  distance on the right of the HUD (`160×170`, default `x: 540, y: 120`),
  leaving the left side free for a real-map video layer from Maps on cluster
  / `waze-on-cluster`.
- Schematic mode is unchanged (self-drawn green route + arrow). The two
  modes remember their own X/Y positions and can be switched from the
  center-display settings page.
- cluster-render layer class is now a valid stack class (`overlay`, `z: 20`,
  `exclusive: false`) so the overlay composites on top of a live map instead
  of fighting it. Transparent pixels use alpha 0, not opaque black.
- Companion YUV stylizer patch for `waze-on-cluster` lives in
  `waze-hud-style/` (day/night keying, chrome crop, glowing green route).
  It is not inside this tarball; build it separately against idrive-apps.

## 1.0.0 — 2026-11-27

- First release: self-drawn HUD navigation schematic for iDrive 7.
- Reads CarPlay / projected guidance through GuidanceEventList.queryContent.
- Center-screen settings: enable, demo, calibration frame, position, scale, contend.
