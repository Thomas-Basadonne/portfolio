# Render tiers, frame monitor and warm-up — #22 (WOW-10), first slice

What this document records is implemented in `src/lib/qualityPolicy.ts`, `src/experience/ExperienceCanvas.tsx` and
`src/experience/CompilerMachine.tsx`. Values marked *design target* are proposals awaiting the owner's approval, not
benchmarks and not a promise of 60 fps. Measurements are local samples (Chromium 149, ANGLE Metal, Apple M4 Pro): no
phone, no weak integrated GPU, no statistics. SwiftShader/headless numbers are never compared with hardware ones.

**Current JS budget decision:** see [Runtime dependency budgets](DEPENDENCY_BUDGETS.md) (#77, approved 2026-11-13).
The measurements and limits below describe their original feature slices; #77 supersedes the JS ceilings only.

## Static tiers

| | high | mid (#102) | low |
|---|---|---|---|
| Starts when | none of the signals below | a primary touch pointer (`pointer: coarse`) with a low signal other than `saveData` | viewport ≤ 760 px, `saveData`, `deviceMemory` ≤ 4 or `hardwareConcurrency` ≤ 4 |
| Pixel ratio | 1 – 1.5 | 1 – 2, cap lowered 2 → 1.5 → 1 by the monitor | 0.65 – 1 |
| Antialiasing | on | on | off |
| Power preference | high-performance | default | default |
| Studio environment (PMREM) | 256 | 128 | 128 |
| Machine geometry / textures | `machine.ts`, `textures.ts` (`high ?` branches) | as low | half the segments, no wear map, no panel bump, no anisotropy |
| Cadence, idle / active | 30 / 60 | 15 / 30 | 15 / 30 (`motionPolicy.ts`) |
| Post-processing | none | none | none |

Unknown signals never count as constrained. Antialiasing is fixed when the WebGL context is created: a later
downgrade keeps the antialiased buffer and lowers everything else.

**Mid (MOB-02a #102, 30/11/2026).** Safari reports `hardwareConcurrency = 4` on every iPhone (WebKit clamps it to 4 or
8) and no `deviceMemory`; its renderer string is «Apple GPU». The signals cannot tell one iPhone from another, so every
iPhone started low — in portrait and in landscape — and drew a density-3 screen at 1, without antialiasing (#97: 1/9
of the physical pixels). A constrained touch device now starts in mid: the low build drawn sharper. Only the
measured frame time tells a phone that can afford it from one that cannot, so mid does not lower its tier: each slow
window lowers the pixel-ratio cap one step (2 → 1.5 → 1), through the `dpr` of the canvas, without rebuilding the
model, and never back up in the session. The desktop (fine pointer) keeps its rules. **Decision (Thomas, 30/11/2026):
Q2+Q3 ships**, after the iPhone test of #102: on an iPhone 14 (current iOS, exact version not recorded) the sharpness
gain is marked, scrolling stays fluid, the phone does not warm up, and the cap never stepped down (`steps down 0`).
Q2 without the adaptive cap was rejected: same picture on that phone, no safety net on a weaker one.

Measured on the actual model (same camera and pose, `pnpm test:lookdev`): 52–71 draw calls in both tiers; triangles
71,948–83,420 high vs 23,340–25,692 low; PMREM 17–23 ms (256) and 9–10 ms (128); resources stable across three
remounts (42 geometries / 4 textures in low) and 0 geometries after unmount.

## Downgrade

The scene renders on demand, so the time between two frames mostly measures the cadence policy and pauses, not the
GPU. The monitor counts every rendered frame — a 140 ms frame is slow whether or not the reader is scrolling — and
drops any gap above 400 ms (idle wake-up, hidden tab, closed drawer, resume). *Design target:* a window of 45 frames
with at least 40 % of them above 50 ms (20 fps or less) lowers the tier. A first version counted only frames rendered
while the controller was *interacting*; on the software renderer used by the E2E suite that never fired, the tier
stayed high and the page kept rendering 140 ms frames at 30 fps.

A slow frame is judged against the cadence asked for (`slowFrameMs`): half again its interval, never under 50 ms. The
high tier keeps 50 ms at 30 and 60 fps; at the 15 fps idle cadence of mid a frame comes every 67 ms by design, and
with a fixed 50 ms every idle phone would have reached the floor (#102).

In mid a long gap is not always a pause (#102). In the CI image on 2 CPUs (software rasterizer) mid at 2× drew a frame
every ~800 ms in Chromium and ~400 ms in WebKit, and the 400 ms pause rule dropped every one of those gaps: the cap
never moved on exactly the device it is for. While the controller has been asking for frames without a break since
before the previous frame (`experienceStore.askingSince`, reset by every block: drawer, hidden tab, entry gate,
reduced motion, pause), a gap up to `FRAME_WINDOW.stallMs` (2 s) counts as a frame time. The high tier keeps the 400 ms
rule of #22: a desktop rendering below 2.5 fps still never downgrades, a known limit outside this issue.

There is **no automatic upgrade**: every switch rebuilds the environment and the whole model, and an upgrade is the
step that makes a borderline device oscillate. A measured slowdown is final for the session; a viewport that turns
narrow lowers the tier, widening it again restores the capability tier only if no slowdown was measured.

The canvas is the only owner of the tier: it publishes it to the store that the motion controller reads (before this
change a 4-core desktop drew the low tier at the high cadence) and as `data-quality` on `.webgl-shell`.

## Warm-up and failure

After the model is added, `gl.compile(scene, camera)` starts linking every program, including the parts that are
hidden at rest (seams, orbits, pistons: three traverses the whole graph, not only visible objects). With
`KHR_parallel_shader_compile` the driver links them in parallel instead of one by one on the first draw. Text and CTAs
do not wait for it.

`compileAsync` was **not** used. It polls readiness with an uncancellable `setTimeout`; when the materials are
disposed first (quality switch, unmount) the poll throws `Uncaught TypeError: Cannot read properties of undefined
(reading 'isReady')` and never resolves. Reproduced on three 0.182 with a fixture that disposes the materials right
after the call. No installed-version private property is read.

A shader that fails to link calls `renderer.debug.onShaderError` → `reportClientError` → the same deterministic
fallback used for context loss or a failed visual chunk. Context loss, chunk abort, pause, drawer, reduced motion and
forced colors keep their existing E2E tests.

### Before / after, first useful frame (`pnpm test:lookdev`, 3 runs each, ms)

| Viewport | Entry → first draw | First draw → completed (`finish()`) | Entry → completed |
|---|---|---|---|
| 1440 base | 512 / 558 / 523 | 44 / 44 / 43 | 556 / 602 / 566 (mean 575) |
| 1440 now | 563 / 526 / 560 | 8 / 8 / 8 | 572 / 534 / 568 (mean 558) |
| 390 base | 530 / 500 / 514 | 37 / 33 / 34 | 566 / 533 / 547 (mean 549) |
| 390 now | 516 / 520 / 526 | 8 / 8 / 6 | 524 / 528 / 532 (mean 528) |

The consistent change is the stall after the first draw (about 40 → 8 ms). The total moves by about 20 ms, which is
inside the run-to-run spread of entry → draw: three runs do not prove more than that.

### Payload

Visual chunk 241,896 → 242,227 gzip bytes (+331, limit 250,000); entry unchanged at 78,275 (limit 90,000). Budgets
untouched.

## Shader ranges

`tests/shaderSources.test.ts` fails on any literal `smoothstep(edge0, edge1, …)` with reversed edges in
`src/experience/` and on a non-positive seam width. `ScanField.tsx`, named in the issue, no longer exists; the
current shaders (studio dome, seam) were checked and are ordered. NaN/precision/AO-clipping concerns were not
reproduced and were left untouched.

## Entry gate preload — #17

The entry gate shows the Compiler alive, so wherever WebGL runs (`src/lib/gatePolicy.ts`: not with reduced motion,
forced colors or `saveData`; phones and low tiers included, owner's decision of 12/11) the visual chunk is loaded and
the scene built **before** entry, under a full-page boot loader (`index.html` `#boot`, `src/lib/bootLoader.ts`). This
reverses «canvas only after entry» for those visits. The static poster (`public/gate/*.webp`) is used for the other
visits and when the loader has to leave before the scene: `BOOT_CAP_MS` = 5 s after hydration (owner, 13/11).

**Software rasterizers get the poster.** On CI (no GPU) Chrome renders WebGL with SwiftShader, and the live gate
measured performance 0.48–0.65 and TBT 125 s in Lighthouse. The gate's probe is `webglRenderer(true)`: a context with
`failIfMajorPerformanceCaveat`, which a browser falling back to software refuses at once (1 ms, instead of the
~0.7–0.9 s Chrome spends starting SwiftShader on the main thread for the first context), plus the renderer's name
(`isSoftwareRenderer`) for a rasterizer chosen explicitly, where the caveat does not refuse. After entry the scene
still loads on any WebGL, as before #17.

What keeps the first paint and the main thread where they were:

- **The chunk starts after the gate is painted** (`afterGatePaint` in `App.tsx`): the largest-paint entry for the
  gate, or 500 ms where the gate is not the largest paint (phones), then idle. Started on `load` + idle it was on the
  path of the gate's h2 in Lighthouse's simulation: mobile LCP 3.5 s in 4 runs of 6.
- **The poster is not requested by interactive visits**: the gate mode is `null` until the policy runs, so the first
  render no longer fetches it (−26 KB).
- **The scene is built in four tasks** (environment, textures, geometry, programs; `TB001Model`). In one go it was a
  single task of ~200 ms at 4× CPU; the longest is now ~130 ms at 4× on desktop (the program link, not split) and
  ~100 ms on a phone viewport.

### Measured (13/11, same machine and method as above)

Lighthouse, repo config, per-run reports (`lhci` asserts on the best run, so every run is read):

| | Performance | LCP (ms) | TBT (ms) | CLS | Weight |
|---|---|---|---|---|---|
| mobile, `main` before #17 | 99 | 1,974 | 0 | 0 | 160 KB |
| mobile, gate (12 runs) | 95–99 | 1,980–2,000 | 59–113, one run 213 | 0.002 | 397 KB |
| desktop, gate (3 runs) | 99–100 | 451–453 | 0 | 0.0006 | 397 KB |

The TBT is the scene build, now during loading instead of after entry; the limit is 200 and one run in twelve
exceeded it.

Same Lighthouse config with Chrome falling back to software (`--disable-gpu --enable-unsafe-swiftshader`, the CI
case): poster gate, no chunk before entry, mobile 99 / LCP 2,104–2,106 / TBT 0, desktop 100 / TBT 0, 186 KB. With
SwiftShader forced as the GPU (`--use-angle=swiftshader`, which needs the flag) the caveat does not refuse, the name
check still picks the poster, but the probe itself costs mobile TBT 739–909: not a configuration visitors run. Boot loader on screen (Playwright, median of 3, Chromium with GPU):

| | fast network | slow 4G + CPU 4× |
|---|---|---|
| desktop 1440×900 | 0.99 s | 3.55 s |
| phone 390×844 | 0.87 s | 3.86 s |

Click → hero readable: 1.20–1.30 s, with the Compiler already in the hero.

### Budgets

CSS raw 40,000 → **42,000** (`scripts/check-bundle.mjs`): the loader and the new gate add ~3.6 KB of rules; ~1.6 KB
of dead rules (old gate, the pre-#49 shell sizing) were removed. Historical measurement: 41,886.
Thomas explicitly confirmed the 42,000-byte CSS ceiling on **2026-11-14**, during review.
The reviewed gate with crash-fallback cleanup measures 41,901 CSS raw bytes, 88,156 entry
and 242,043 visual gzip bytes (330,199 total); compressor: `scripts/check-bundle.mjs`.
With the #77 runtime upgrades the separately confirmed JS ceilings will be applied by #77:
entry 98,000, visual 255,000 and total 350,000 gzip bytes. The gate-only #76 retains
90,000 / 250,000 / 331,000; Lighthouse and all other checks are unchanged.

CSS raw 42,000 → **42,500** (`scripts/check-bundle.mjs`, PR #87 / #81): Thomas explicitly confirmed the new ceiling on
**2026-11-18**. Measured with `pnpm run build` (raw bytes of `dist/assets/index-*.css`, Node 26.10.0, Vite 8.3.7):

| Tree | CSS raw | vs 42,000 |
|---|---:|---:|
| `main` `67a4b3a` | 41,944 | 56 B spare |
| PR #87 head `1975674` | 42,413 | 413 B over |

Where the +469 B goes: the portrait-phone first screens (hero stretched to the dock with two flexible spacers, splash
title set to its column, two-line gate legend) and the Work rows (status as the last line of the text column).
The coverage of Chromium over 13 viewports × staged/fallback/forced colors/reduced motion, drawer, hover and focus found
no dead rules to recover; the remaining «unused» rules belong to real states (crash fallback, focus, interactive gate,
pause control). Alternatives considered: dropping the flexible spacers (the hero would again leave a 340 px hole above
the dock without WebGL at 390×844) or the legend (the Italian labels wrap at 390 px). The decision covers only the CSS
ceiling: the JS ceilings and every other gate are unchanged, and it is not room for unrelated features. CI measures its
own output.

CSS raw 42,500 → **42,800** (`scripts/check-bundle.mjs`, #20 model readout): Thomas explicitly confirmed the new ceiling
on **2026-11-23**, after the coverage audit below. Measured with `pnpm run build` (raw bytes of `dist/assets/index-*.css`,
Node 26.10.0, Vite 8.3.8):

| Tree | CSS raw | vs 42,500 | Entry JS gzip | Visual JS gzip | Total JS gzip |
|---|---:|---:|---:|---:|---:|
| `main` `dcf9544` | 42,441 | 59 B spare | 97,110 | 248,231 | 345,341 |
| #20 readout | 42,736 | 236 B over | 97,624 | 249,112 | 346,736 |

Where the +295 B goes: the readout box (placed in the model's column by the frame loop) and the leader's SVG layer, in
`scene-stages.css`. The coverage of Chromium over 164 contexts (16 viewports × staged/fallback/chunk failure × normal,
reduced motion, forced colors dark and light, IT and EN, live WebGL on four viewports; gate, story, hover, focus, every
drawer, crash fallback, failed images) found **no recoverable bytes**: the 1,819 «unused» bytes are `@font-face` and
`@keyframes` (never counted), states of the live gate and the pause control, Firefox's `::-moz-progress-bar` and the
content-dependent `.item-link + .item-link` (a case with two links). The alternative considered, a readout without
border and background, would read worse over the model. The JS ceilings and every other gate are unchanged.

On the same day #21 removed the leader (Thomas: the readout stays alone) and added the Work rows' turn: CSS raw
**42,605**, entry JS **97,686** gzip, visual JS **248,760**, total JS **346,446**. The 42,800 ceiling stays as decided.

Entry JS 98,000 → **99,500** gzip, total JS 350,000 → **351,000** gzip and CSS 42,800 → **43,200** raw
(`scripts/check-bundle.mjs`, #47 Method chapter): Thomas explicitly confirmed the three ceilings on **2026-11-23**. The
entry ceiling is variant A of the AST-01 decision document, chosen after both variants were measured in a prototype on
`main` `9589a1c`; the total and CSS ceilings leave room after #47, which used almost all of the previous ones:

| Tree | CSS raw | Entry JS gzip | Visual JS gzip | Chapter chunk gzip | Total JS gzip |
|---|---:|---:|---:|---:|---:|
| `main` `9589a1c` | 42,605 | 97,686 | 248,760 | — | 346,446 |
| A: chapter text in the entry, log in a chunk (prototype) | 42,952 | 99,127 | 248,788 | 916 | 348,831 |
| B: the chapter body in the chunk (prototype) | 42,952 | 98,155 | 248,788 | 2,055 | 348,998 |
| #47 as shipped (A, flow chunk, core hover and tap) | **42,784** | **98,884** | **250,009** | **881** | **349,774** |

The bilingual chapter text costs ~1.2 KB gzip in the entry by itself; B would have saved ~1 KB but moved the body
after hydration, a layout shift on a page whose chapters the controller measures. The CSS reuses the timeline's
classes; the seven-chapter dock and the core's cursor ring are paid in part by shorter grid-row selectors. The core's
hover and tap add ~1.2 KB to the visual chunk. Margins after #47: CSS 416 B, entry 616 B, visual 4,991 B, total
1,226 B. Every other gate is unchanged.

#95 (24/11, reduced-motion transitions): CSS 42,784 → **42,780** raw (`transition-duration: 0s` instead of `.001ms`);
JS unchanged. No ceiling moves.

#99 (30/11, deep links when the scene fails on WebKit): entry JS 98,886 → **98,945** gzip (318,273 → 318,479 raw);
total JS 349,775 → **349,833**. Margins: entry 555 B, total 1,167 B. CSS unchanged. No ceiling moves.

#102 (30/11, mid tier on touch phones, adaptive pixel ratio): visual JS 250,007 → **250,287** gzip (927,780 → 928,316
raw); entry JS 98,945 → **98,981** gzip (318,479 → 318,594 raw: the controller publishes `askingSince`); total JS
349,833 → **350,149**. Margins: entry 519 B, visual 4,713 B, total 851 B. CSS unchanged (42,780). No ceiling moves.

#105 (01/12, full-screen viewer on touch phones, MOB-02b): visual JS 250,287 → **253,366** gzip; entry JS 98,981 →
**99,176** (the canvas cover the gate and the viewer share, the viewer's props); total JS 350,149 → **353,423**. Total JS
351,000 → **353,500** gzip (Thomas, 01/12/2026), with the bytes to win back in #106. The viewer's CSS is a file of its
own, loaded with the visual chunk (2,001 raw, its own 43,200 cap): the first screen does not pay for it. Entry CSS
42,780 → **43,000** raw: the compact header row and the lower Calibrate / Enter on phones (same branch). Margins: entry
324 B, visual 1,634 B, total 77 B, CSS 200 B.

The viewer draws about three times the band's pixels (390×844 against 390×270 CSS, density 2). It has a pixel-ratio
cap of its own: it starts from the band's, steps down only while the viewer is open and resets on close, so a slow
full screen does not leave the band blurred after it. On an iPhone 14 (Thomas, 01/12) the full screen was fluid; no
frame-time figures were kept for it.

#107 (01/12, CI of #105: SwiftShader held the page for seconds a frame at full screen): a software rasterizer draws the
viewer at density 1, and focus returns to the way in on the commit that lifts the page's inert. Visual JS 253,366 →
**253,468** gzip, entry JS 99,176 → **99,184**, total 353,423 → **353,533**. Total JS 353,500 → **353,600** (Thomas,
01/12/2026), the bytes added to #106. Margins: entry 316 B, visual 1,532 B, total 67 B.

#106 (01/12, the viewer's bytes won back): R3F's `<Canvas>` registered the whole THREE namespace as JSX elements
(`extend(THREE)`), and a namespace passed as a value keeps every export of three in the bundle. The scene builds its
objects by hand and renders no three element as JSX: a build plugin drops the call (`vite.config.ts`, stops the build
if R3F's code changes) and three is tree-shaken. Same build, same tree (`main` `d28091d`), with and without the call:

| Tree | Entry JS gzip | Visual JS gzip | Total JS gzip |
|---|---:|---:|---:|
| `main` `d28091d` | 99,248 | 253,468 | 353,597 |
| #106 | 99,207 | **205,184** | **305,272** |

Pixels identical on a real GPU (Chromium, ANGLE Metal, M4 Pro): six canvas captures, desktop 1440×900 and phone
390×844 at density 3, hero, Work and Method, 0 pixels apart, no console error. Visual JS 255,000 → **207,000** and total
JS 353,600 → **307,500** gzip (Thomas, 01/12/2026): just above the new sizes, so every growth shows again. Entry and CSS
ceilings unchanged. Margins: entry 293 B, visual 1,816 B, total 2,228 B. A three element written as JSX would now throw
at runtime («not part of the THREE namespace»): it is registered with R3F's `extend({ ... })`.

Total JS 330,000 → **331,000** gzip (owner, 13/11): the software-renderer probe took it to 330,116 (entry 88,118,
limit 90,000; visual chunk 241,998). The +0.3% is spent on #17; the next feature (#47) has to make its own room.

### Not verified

No real phone or weak GPU: the cost of 242 KB + the scene build before entry on a mid-range Android or an iPhone on
cellular is unknown. The 5 s cap bounds the wait, not the work.

## Still open on #22

- GPU table on an integrated GPU and at least one real phone (limit declared until then); Lighthouse and soak on the
  final build.
- A/B of contact shadow / AO / bloom against the reference. Bloom is in tension with `docs/CONCEPT.md` rule 4 and
  needs an explicit product decision; `@react-three/postprocessing` is not installed and no dependency was added.
- Approval of the design targets above (window, thresholds, cadences) and of the no-upgrade rule.
