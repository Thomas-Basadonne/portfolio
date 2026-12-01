import { expect, test, type Page } from "@playwright/test";
import { drawsInSoftware, requireWebGL } from "./webgl";

/*
 * MOB-02b (#105): the Compiler at full screen on a touch phone. The way in is a control in the band's lower right
 * corner, only where the band is (touch, portrait). The viewer is a modal dialog over an inert page: drag, pinch,
 * keys and the pose choice change the view (`data-view` on the dialog: turn, pitch, zoom, pose); Close, Escape and the
 * phone's back button bring the page back where it was, focus on the way in.
 */

const SCENE_TIMEOUT = 20_000;

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

async function enter(page: Page, reducedMotion = true) {
  // Reduced motion: every travel and pose change is instant, so the states are read without waiting on animations.
  if (reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => window.sessionStorage.setItem("tb:entry-seen", "1"));
  await page.goto("/?lang=en");
  await expect(page.locator(".hud__readout")).toBeVisible();
  await requireWebGL(page);
  await expect(page.locator("[data-visual-ready]")).toBeAttached({ timeout: SCENE_TIMEOUT });
}

// By class: the same helpers serve both languages; the accessible names are asserted where they are in English.
const control = (page: Page) => page.locator(".viewer-control");
const viewer = (page: Page) => page.locator(".model-viewer");

/**
 * A tap, as on the phone. `locator.click()` first scrolls its target into view, and for a control in the sticky band
 * that moves the page (measured: 4317 → 3958 px): the test would see a scroll the viewer never made.
 */
async function openViewer(page: Page) {
  // After a scroll the band narrows on the controller's next frame, and the control rides its lower edge: tap it once
  // it has stopped moving.
  let box: Awaited<ReturnType<ReturnType<typeof control>["boundingBox"]>> = null;
  await expect.poll(async () => {
    const previous = box;
    box = await control(page).boundingBox();
    return previous !== null && box !== null && previous.y === box.y;
  }, { intervals: [150] }).toBe(true);
  if (!box) throw new Error("no way in");
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(viewer(page)).toBeVisible();
}

async function view(page: Page) {
  const value = await viewer(page).getAttribute("data-view");
  const [yaw, pitch, zoom, pose] = (value ?? "").split(" ").map(Number);
  return { yaw, pitch, zoom, pose };
}

test("the way in sits in the band's other corner, clear of the pause control and of the text", async ({ page }) => {
  await enter(page, false);
  const way = control(page);
  await expect(way).toBeVisible();
  const box = await way.boundingBox();
  const pause = await page.locator(".motion-control").boundingBox();
  const band = await page.locator("[data-scene-stage]").boundingBox();
  if (!box || !pause || !band) throw new Error("missing boxes");
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  // Inside the band, in its right corner, on the pause control's row.
  expect(box.x + box.width).toBeLessThanOrEqual(band.x + band.width);
  expect(box.x).toBeGreaterThan(band.x + band.width / 2);
  expect(Math.abs(box.y - pause.y)).toBeLessThan(1);
  // What is under its centre is the control itself: no text, no chrome over it.
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".viewer-control") !== null,
    [box.x + box.width / 2, box.y + box.height / 2]);
  expect(hit).toBe(true);
});

test("the viewer covers the screen over an inert page and gives it back where it was", async ({ page }) => {
  await enter(page);
  await page.locator("#work").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 200));
  // Over the case index the band narrows to the reading band (#49), on the controller's next frame.
  await expect.poll(() => page.locator("[data-scene-stage]").evaluate((stage: HTMLElement) => parseFloat(stage.style.getPropertyValue("--band-cut")) || 0))
    .toBeGreaterThan(0);
  const scroll = await page.evaluate(() => window.scrollY);
  const before = await page.locator(".webgl-shell canvas").boundingBox();

  await expect(control(page)).toHaveAccessibleName("Inspect the model full screen");
  await openViewer(page);
  await expect(page.getByRole("dialog", { name: "Instrument TB–001" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close", exact: true })).toBeFocused();
  await expect(page.locator(".site-shell")).toHaveAttribute("inert", "");
  // One canvas, now over the whole viewport, at the mid tier's pixel ratio; at 1 on a software rasterizer, where 2 held
  // the page for seconds a frame (headless Chromium, SwiftShader: #107).
  const canvas = await page.locator(".webgl-shell canvas").evaluate((element: HTMLCanvasElement) => {
    const box = element.getBoundingClientRect();
    return { width: box.width, height: box.height, scale: element.width / box.width };
  });
  expect(canvas).toEqual({ width: 390, height: 844, scale: (await drawsInSoftware(page)) ? 1 : 2 });
  // Painted above the page's chrome: <main> (the stage's stacking context) rises over the HUD and the chapter dock,
  // and the band's own controls step aside.
  const layers = await page.evaluate(() => {
    // The z-index of the stacking context an element paints in: its own, or its nearest ancestor's.
    const z = (selector: string) => {
      for (let node: Element | null = document.querySelector(selector); node; node = node.parentElement) {
        const value = Number(getComputedStyle(node).zIndex);
        if (Number.isFinite(value)) return value;
      }
      return 0;
    };
    // (The pause control is not there under reduced motion.)
    const hidden = (selector: string) => {
      const node = document.querySelector(selector);
      return !node || getComputedStyle(node).visibility === "hidden";
    };
    return { main: z("main"), hud: z(".hud"), dock: z(".chapter-nav"), pause: hidden(".motion-control"), way: hidden(".viewer-control") };
  });
  expect(layers.main).toBeGreaterThan(Math.max(layers.hud, layers.dock));
  expect([layers.pause, layers.way]).toEqual([true, true]);

  // Focus moves in the commit that lifts the page's inert, not on a later frame: a busy main thread ran that frame
  // first, on a control that could not take focus yet, and focus was lost (CI, #107).
  await page.evaluate(() => {
    const shell = document.querySelector(".site-shell")!;
    const observer = new MutationObserver(() => {
      if (shell.hasAttribute("inert")) return;
      observer.disconnect();
      document.body.dataset.focusOnLift = document.activeElement?.className ?? "";
    });
    observer.observe(shell, { attributes: true, attributeFilter: ["inert"] });
  });
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-focus-on-lift", "viewer-control");
  await expect(control(page)).toBeFocused();
  await expect(page.locator(".site-shell")).not.toHaveAttribute("inert", "");
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  // The canvas leaves the viewport for its band box on the scene's next frame (the cover, as on the gate).
  await expect.poll(() => page.locator(".webgl-shell canvas").boundingBox()).toEqual(before);
  expect(await page.evaluate(() => document.body.classList.contains("is-gating") || document.body.classList.contains("is-viewing"))).toBe(false);
});

test("the phone's back button closes the viewer and stays on the page", async ({ page }) => {
  await enter(page);
  const url = page.url();
  await openViewer(page);
  await page.goBack();
  await expect(viewer(page)).toBeHidden();
  expect(page.url()).toBe(url);
  await expect(page.locator("[data-visual-ready]")).toBeAttached();
  // Closed with its own button, it leaves no extra history entry behind.
  await openViewer(page);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  expect(await page.evaluate(() => (window.history.state as { tbViewer?: boolean } | null)?.tbViewer ?? false)).toBe(false);
});

test("a drag turns the model within the pitch limit, and Reset view brings it back", async ({ page, browserName }) => {
  // Measured: Playwright's Firefox with touch emulation sends the mouse as mouse events only, no pointer events.
  test.skip(browserName === "firefox", "no pointer events from the emulated mouse in Firefox with touch");
  await enter(page);
  await openViewer(page);
  await expect(viewer(page)).toHaveAttribute("data-view", "0.00 0.00 1.00 0.00");
  await page.mouse.move(195, 420);
  await page.mouse.down();
  // Two moves a leg: on a software compositor each move waits for a frame of the full-viewport layer at the phone's
  // density 3 (~2 s on CI's 2 CPUs, at any canvas density: measured in Docker, #107). The turn is the same.
  await page.mouse.move(255, 420, { steps: 2 });
  await page.mouse.move(255, 820, { steps: 2 });
  await page.mouse.up();
  // 400 px down would be 2.2 rad: the pitch stops at its limit.
  await expect.poll(async () => (await view(page)).pitch).toBe(1.1);
  expect((await view(page)).yaw).toBeCloseTo(60 * 0.0085, 1);
  await page.getByRole("button", { name: "Reset view" }).click();
  await expect(viewer(page)).toHaveAttribute("data-view", "0.00 0.00 1.00 0.00");
});

test("keys turn and zoom the model a step, within the zoom limits, and 0 resets it", async ({ page }) => {
  await enter(page);
  await openViewer(page);
  await page.getByRole("button", { name: "Reset view" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("+");
  await expect.poll(() => view(page)).toMatchObject({ yaw: 0.26, pitch: -0.26, zoom: 1.25 });
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("+");
  await expect.poll(async () => (await view(page)).zoom).toBe(3);
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("-");
  await expect.poll(async () => (await view(page)).zoom).toBe(1);
  await page.keyboard.press("0");
  await expect(viewer(page)).toHaveAttribute("data-view", "0.00 0.00 1.00 0.00");
});

test("the pose choice runs the mechanism to closed or exploded, and the viewer reopens on the page's pose", async ({ page }) => {
  await enter(page);
  // The hero's pose is the closed end: its button is pressed.
  await openViewer(page);
  const closed = page.getByRole("button", { name: "Closed", exact: true }), exploded = page.getByRole("button", { name: "Exploded" });
  await expect(closed).toHaveAttribute("aria-pressed", "true");
  await expect(exploded).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await view(page)).pose).toBe(0);
  await exploded.click();
  await expect(exploded).toHaveAttribute("aria-pressed", "true");
  await expect(closed).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await view(page)).pose).toBe(1);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  // Closed, the viewer follows the page again: it reopens on the hero's pose.
  await openViewer(page);
  await expect.poll(async () => (await view(page)).pose).toBe(0);
});

test("focus stays in the viewer", async ({ page }) => {
  await enter(page);
  await openViewer(page);
  const names: string[] = [];
  for (let step = 0; step < 5; step += 1) {
    await page.keyboard.press("Tab");
    names.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? ""));
  }
  expect(names).toEqual(["Closed", "Exploded", "Reset view", "Close", "Closed"]);
});

/*
 * Thomas, iPhone test (01/12/2026): the gestures' hint ran on two lines in Italian, over the pose row. It is one line,
 * centred, in both languages on the phones with Safari's bars shown (390×664, 375×548), and no row of the viewer
 * overlaps another.
 */
for (const viewport of [{ width: 390, height: 664 }, { width: 375, height: 548 }]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
  test.use({ viewport });
  for (const lang of ["en", "it"] as const) {
    test(`the viewer's rows stand apart and its hint is one line, ${lang}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(() => window.sessionStorage.setItem("tb:entry-seen", "1"));
      await page.goto(`/?lang=${lang}`);
      await requireWebGL(page);
      await expect(page.locator("[data-visual-ready]")).toBeAttached({ timeout: SCENE_TIMEOUT });
      await openViewer(page);
      const rows = await page.locator(".model-viewer").evaluate((dialog) => {
        const box = (selector: string) => dialog.querySelector(selector)!.getBoundingClientRect();
        const note = dialog.querySelector(".model-viewer__note")!;
        return {
          header: box("header"), stage: box(".model-viewer__box"), note: box(".model-viewer__note"), footer: box("footer"),
          lineHeight: parseFloat(getComputedStyle(note).lineHeight),
        };
      });
      expect(rows.note.height).toBeLessThanOrEqual(rows.lineHeight + 1);
      expect(rows.header.bottom).toBeLessThanOrEqual(rows.stage.top);
      expect(rows.stage.bottom).toBeLessThanOrEqual(rows.note.top);
      expect(rows.note.bottom).toBeLessThanOrEqual(rows.footer.top);
      expect(rows.footer.bottom).toBeLessThanOrEqual(viewport.height);
      // The pose row is one row: its buttons share a top edge.
      const tops = await page.locator(".model-viewer footer button").evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
      expect(new Set(tops).size).toBe(1);
    });
  }
  });
}

test("a pinch zooms between the fitted view and three times closer", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "two-finger touch is dispatched through the Chrome DevTools Protocol");
  await enter(page);
  await openViewer(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
  await touch("touchStart", [{ x: 165, y: 420 }, { x: 225, y: 420 }]);
  await touch("touchMove", [{ x: 135, y: 420 }, { x: 255, y: 420 }]);
  await touch("touchEnd", []);
  await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(2, 1);
  await touch("touchStart", [{ x: 95, y: 420 }, { x: 295, y: 420 }]);
  await touch("touchMove", [{ x: 195, y: 420 }, { x: 196, y: 420 }]);
  await touch("touchEnd", []);
  await expect.poll(async () => (await view(page)).zoom).toBe(1);
});

test.describe("without a touch screen", () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test("there is no way in: the desktop keeps its stage", async ({ page }) => {
    await enter(page);
    await expect(page.locator(".viewer-control")).toHaveCount(0);
  });
});
