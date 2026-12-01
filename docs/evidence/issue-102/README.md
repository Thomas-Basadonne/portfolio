# Issue #102 — phone quality, side-by-side captures

Feature commit: `a5c375b` (branch `feat/mob02a-phone-quality`). The three variants were rendered from one build of
that commit plus the prototype selector of branch `proto-mob02a-quality` (`?tier=low`, `?tier=q2`,
`?tier=q3&cap=1.5`), so the only difference between panels is the tier and its pixel ratio.

## How

- Chromium (Playwright 1.65) with the real GPU: `--use-angle=metal --enable-gpu --ignore-gpu-blocklist`, renderer
  `ANGLE Metal Renderer: Apple M4 Pro` (read from `WEBGL_debug_renderer_info`, in `captures.json`).
- A density-3 phone: viewport 390×844, `deviceScaleFactor: 3`, `isMobile`, `hasTouch`; entry gate skipped.
- Reduced motion, so each pose is the exact final pose of its place (hero, `#work`, `#method`) and the three
  variants are pixel-aligned.
- The canvas box is captured at device pixels (`page.screenshot` with a clip on the canvas): 1170×810 px for a
  390×270 CSS band. Drawing buffers read from the canvas: low **390×270** (1×, no antialias), Q2 **780×540** (2×,
  antialias), Q3 first step **585×405** (1.5×, antialias).

## Files

- `hero-band.png`, `work-band.png` — the whole band at 1:1 device pixels, low | Q2 | Q3 step.
- `hero-core-zoom.png`, `work-core-zoom.png`, `method-core-zoom.png` — a square around the core (position from the
  stage's `data-core`), cropped at device pixels and enlarged 2× nearest-neighbour so that single pixels stay visible.
- `captures.json` — per capture: tier, drawing buffer, CSS box, core position, renderer, probe text.

## Limits

A desktop GPU through emulation: the captures show what each pixel ratio and antialias setting draw, not what an
iPhone can sustain. Frame time and heat on a real iPhone are criterion 6 of #102, measured with the preview of
`proto-mob02a-quality` (`?probe=1`).

## iPhone test (30/11/2026)

Thomas, iPhone 14, current iOS (exact version not recorded), preview `e4dee57` of `proto-mob02a-quality`: the gain
over low is marked; with Q2+Q3 scrolling is fluid, the phone does not warm up, and the probe shows `steps down 0`.
Reported by Thomas; no panel screenshot or frame-time figures were collected. Decision: Q2+Q3 ships.
