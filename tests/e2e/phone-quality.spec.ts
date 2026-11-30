import { expect, test, type Page } from "@playwright/test";
import { requireWebGL } from "./webgl";

/*
 * MOB-02a (#102): a touch phone draws the low model in the mid tier — antialiased, at up to twice the CSS pixels — and
 * the frame monitor only ever lowers that pixel ratio, a step at a time, without leaving mid. The desktop keeps its
 * tiers (portfolio.spec: «a constrained device renders in the low tier at the low cadence»).
 */

const SCENE_TIMEOUT = 20_000;

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

async function enter(page: Page) {
  await page.addInitScript(() => window.sessionStorage.setItem("tb:entry-seen", "1"));
  await page.goto("/?lang=en");
  await expect(page.locator(".hud__readout")).toBeVisible();
  await requireWebGL(page);
  await expect(page.locator("[data-visual-ready]")).toBeAttached({ timeout: SCENE_TIMEOUT });
}

/** The drawing buffer over the canvas's CSS box, and the antialiasing the context really got. */
function readBuffer(page: Page) {
  return page.locator(".webgl-shell canvas").evaluate((canvas: HTMLCanvasElement) => {
    const box = canvas.getBoundingClientRect();
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    return { scale: canvas.width / box.width, antialias: gl?.getContextAttributes()?.antialias ?? null };
  });
}

test("a touch phone starts in mid: the low build, antialiased, at twice the CSS pixels", async ({ page }) => {
  // Reduced motion draws only on change: no continuous frames, so the monitor cannot lower anything meanwhile.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await enter(page);
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
  await expect(page.locator(".webgl-shell")).toHaveAttribute("data-quality", "mid");
  const buffer = await readBuffer(page);
  // A density-3 screen: low drew it at 1 (1/9 of the pixels, #97), mid stops at 2.
  expect(buffer.scale).toBeCloseTo(2, 2);
  expect(buffer.antialias).toBe(true);
});

test("slow frames lower the pixel ratio a step at a time, in mid, and it never comes back", async ({ page }) => {
  test.setTimeout(90_000);
  // While `slow` is on every animation frame lasts at least 150 ms: a sustained slow window (above the 100 ms of mid's
  // idle cadence), whatever the GPU. The frame is deferred up to 150 ms after the previous one, not delayed by a fixed
  // amount: fixed delays stack over the controller's and R3F's callbacks and over a slow runner's own frame time, and
  // a gap past FRAME_WINDOW.pauseMs is not a crawl. Deferred with a timer, not a busy loop: spinning a core starved
  // the other worker's scene on a 2-CPU runner.
  await page.addInitScript(() => {
    const native = window.requestAnimationFrame.bind(window);
    const state = { slow: false, frame: -1, due: 0 };
    Reflect.set(window, "__slowFrames", state);
    window.requestAnimationFrame = (callback) => native((time) => {
      if (!state.slow) { callback(time); return; }
      if (time !== state.frame) {
        state.frame = time;
        state.due = Math.max(performance.now(), state.due + 150);
      }
      const wait = state.due - performance.now();
      if (wait > 0) window.setTimeout(() => callback(performance.now()), wait);
      else callback(time);
    });
  });
  await enter(page);
  const shell = page.locator(".webgl-shell");
  await expect(shell).toHaveAttribute("data-quality", "mid");
  const steps = new Set([2, 1.5, 1]);
  const first = (await readBuffer(page)).scale;
  expect(steps.has(Math.round(first * 100) / 100)).toBe(true);

  await page.evaluate(() => { Reflect.get(window, "__slowFrames").slow = true; });
  // The idle cadence keeps frames coming: one slow window lowers the cap one step.
  await expect.poll(async () => (await readBuffer(page)).scale, { timeout: 60_000 }).toBeLessThan(first);
  await page.evaluate(() => { Reflect.get(window, "__slowFrames").slow = false; });

  const seen: number[] = [];
  for (let sample = 0; sample < 12; sample += 1) {
    seen.push(Math.round((await readBuffer(page)).scale * 100) / 100);
    if (sample === 4) await page.evaluate(() => window.scrollBy({ top: 900, behavior: "instant" }));
    await page.waitForTimeout(250);
  }
  for (const value of seen) expect(steps.has(value), `scale ${value}`).toBe(true);
  for (let index = 1; index < seen.length; index += 1) expect(seen[index]).toBeLessThanOrEqual(seen[index - 1]);
  expect(seen[0]).toBeLessThan(first);
  // Lowering the pixel ratio is not a tier change: the model is not rebuilt in low.
  await expect(shell).toHaveAttribute("data-quality", "mid");
  expect((await readBuffer(page)).antialias).toBe(true);
});
