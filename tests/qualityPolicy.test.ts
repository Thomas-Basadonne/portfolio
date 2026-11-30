import { describe, expect, it } from "vitest";
import {
  capabilityQuality,
  createFrameMonitor,
  FRAME_WINDOW,
  lowerDprCap,
  MID_DPR_STEPS,
  QUALITY_TIERS,
  slowFrameMs,
  type CapabilitySignals,
} from "../src/lib/qualityPolicy";
import { MOTION_RATES } from "../src/lib/motionPolicy";

const capable: CapabilitySignals = { narrowViewport: false, saveData: false, deviceMemory: 8, hardwareConcurrency: 10 };

describe("capability tier", () => {
  it("starts high on a capable desktop and low on every constrained signal", () => {
    expect(capabilityQuality(capable)).toBe("high");
    for (const constrained of [
      { narrowViewport: true }, { saveData: true }, { deviceMemory: 4 }, { hardwareConcurrency: 4 },
    ]) expect(capabilityQuality({ ...capable, ...constrained }), JSON.stringify(constrained)).toBe("low");
  });

  it("never treats a signal the browser does not expose as constrained", () => {
    expect(capabilityQuality({ narrowViewport: false, saveData: false })).toBe("high");
    expect(capabilityQuality({ ...capable, hardwareConcurrency: 0 })).toBe("high");
  });

  it("documents the tiers statically, the low one strictly cheaper", () => {
    const { high, low } = QUALITY_TIERS;
    expect(low.dpr[1]).toBeLessThan(high.dpr[1]);
    expect(low.environmentSize).toBeLessThan(high.environmentSize);
    expect(low.antialias).toBe(false);
  });
});

/** Safari on every iPhone (#102): 4 cores whatever the chip, no deviceMemory. */
const iphone = (narrowViewport: boolean): CapabilitySignals =>
  ({ narrowViewport, saveData: false, hardwareConcurrency: 4, coarsePointer: true });

describe("touch tier (MOB-02a #102)", () => {
  it("starts a constrained touch device in mid, portrait or landscape, instead of low", () => {
    expect(capabilityQuality(iphone(true))).toBe("mid");
    expect(capabilityQuality(iphone(false))).toBe("mid");
    for (const constrained of [{ narrowViewport: true }, { deviceMemory: 4 }, { hardwareConcurrency: 4 }]) {
      expect(capabilityQuality({ ...capable, ...constrained, coarsePointer: true }), JSON.stringify(constrained)).toBe("mid");
    }
  });

  it("keeps save-data low on touch and leaves a capable touch device high", () => {
    expect(capabilityQuality({ ...iphone(true), saveData: true })).toBe("low");
    expect(capabilityQuality({ ...capable, coarsePointer: true })).toBe("high");
  });

  it("changes nothing for a fine pointer: the desktop keeps today's rules", () => {
    for (const constrained of [{ narrowViewport: true }, { deviceMemory: 4 }, { hardwareConcurrency: 4 }]) {
      expect(capabilityQuality({ ...capable, ...constrained, coarsePointer: false }), JSON.stringify(constrained)).toBe("low");
    }
  });

  it("draws mid sharper than low but builds it no heavier: low geometry, environment and cadence", () => {
    const { mid, low, high } = QUALITY_TIERS;
    expect(mid.dpr[1]).toBe(2);
    expect(mid.dpr[1]).toBeGreaterThan(low.dpr[1]);
    expect(mid.antialias).toBe(true);
    expect(mid.environmentSize).toBe(low.environmentSize);
    expect(mid.powerPreference).toBe(low.powerPreference);
    expect(mid.dpr[1]).toBeGreaterThan(high.dpr[1]);
    expect(MOTION_RATES.mid).toEqual(MOTION_RATES.low);
  });
});

describe("adaptive pixel ratio in mid (Q3, #102)", () => {
  it("starts at the top step and goes down one step per verdict, 2 → 1.5 → 1", () => {
    expect(MID_DPR_STEPS).toEqual([2, 1.5, 1]);
    expect(MID_DPR_STEPS[0]).toBe(QUALITY_TIERS.mid.dpr[1]);
    expect(lowerDprCap(2)).toBe(1.5);
    expect(lowerDprCap(1.5)).toBe(1);
  });

  it("stops at the floor and never goes back up", () => {
    expect(lowerDprCap(1)).toBeNull();
    let cap: number | null = MID_DPR_STEPS[0];
    const seen: number[] = [];
    while (cap !== null) { seen.push(cap); cap = lowerDprCap(cap); }
    expect(seen).toEqual([2, 1.5, 1]);
    for (let index = 1; index < seen.length; index += 1) expect(seen[index]).toBeLessThan(seen[index - 1]);
  });

  it("never lowers the cap below the tier's floor", () => {
    expect(MID_DPR_STEPS[MID_DPR_STEPS.length - 1]).toBe(QUALITY_TIERS.mid.dpr[0]);
  });
});

describe("slow frame relative to the requested cadence (#102)", () => {
  it("keeps the #22 threshold for the high tier, idle and active", () => {
    expect(slowFrameMs(MOTION_RATES.high.idle)).toBe(FRAME_WINDOW.slowMs);
    expect(slowFrameMs(MOTION_RATES.high.active)).toBe(FRAME_WINDOW.slowMs);
    expect(slowFrameMs(MOTION_RATES.mid.active)).toBe(FRAME_WINDOW.slowMs);
  });

  it("does not call slow a frame that only follows the idle cadence of mid (15 fps)", () => {
    const idleInterval = 1000 / MOTION_RATES.mid.idle;
    expect(idleInterval).toBeGreaterThan(FRAME_WINDOW.slowMs);
    const monitor = createFrameMonitor();
    const verdicts = Array.from({ length: FRAME_WINDOW.frames * 4 }, () =>
      monitor.push(idleInterval + 2, slowFrameMs(MOTION_RATES.mid.idle)));
    expect(verdicts.some(Boolean)).toBe(false);
  });

  it("still calls slow an idle frame that takes half again its interval", () => {
    const monitor = createFrameMonitor();
    const threshold = slowFrameMs(MOTION_RATES.mid.idle);
    const verdicts = Array.from({ length: FRAME_WINDOW.frames }, () => monitor.push(threshold + 10, threshold));
    expect(verdicts.lastIndexOf(true)).toBe(FRAME_WINDOW.frames - 1);
  });
});

describe("a very slow device is not a paused one (#102)", () => {
  // Measured in the CI image on 2 CPUs: mid at 2× drew a frame every ~800 ms (Chromium) and ~400 ms (WebKit). With
  // the #22 rule every one of those gaps was dropped as a pause and the cap never moved.
  const crawling = Array.from({ length: FRAME_WINDOW.frames }, () => 800);

  it("keeps dropping long gaps by default: the high tier's #22 rule is unchanged", () => {
    const monitor = createFrameMonitor();
    expect(crawling.map((delta) => monitor.push(delta)).some(Boolean)).toBe(false);
  });

  it("counts them as slow frames while frames are asked for continuously, up to a stall", () => {
    expect(FRAME_WINDOW.stallMs).toBeGreaterThan(FRAME_WINDOW.pauseMs);
    const monitor = createFrameMonitor();
    const verdicts = crawling.map((delta) => monitor.push(delta, FRAME_WINDOW.slowMs, FRAME_WINDOW.stallMs));
    expect(verdicts.lastIndexOf(true)).toBe(FRAME_WINDOW.frames - 1);
    const stalled = createFrameMonitor();
    const withStall = [...crawling.slice(1), FRAME_WINDOW.stallMs + 1, 800];
    expect(withStall.map((delta) => stalled.push(delta, FRAME_WINDOW.slowMs, FRAME_WINDOW.stallMs)).some(Boolean)).toBe(false);
  });
});

describe("frame monitor", () => {
  const feed = (deltas: number[]) => {
    const monitor = createFrameMonitor();
    return deltas.map((delta) => monitor.push(delta)).lastIndexOf(true);
  };
  const smooth = (count: number) => Array.from({ length: count }, () => 16.7);
  const choppy = (count: number) => Array.from({ length: count }, () => 70);

  it("declines after one window of sustained slow frames, and only then", () => {
    expect(feed(choppy(FRAME_WINDOW.frames))).toBe(FRAME_WINDOW.frames - 1);
    expect(feed(choppy(FRAME_WINDOW.frames - 1))).toBe(-1);
  });

  it("keeps the tier through isolated hiccups", () => {
    const hiccups = smooth(FRAME_WINDOW.frames * 4).map((delta, index) => (index % 10 === 0 ? 120 : delta));
    expect(feed(hiccups)).toBe(-1);
  });

  it("does not read a pause or resume gap as a slow frame, but a slow still frame counts", () => {
    // The old rule fed raw deltas of a demand loop to its counter: every wake-up after idle was a "slow frame".
    const wakeUps = Array.from({ length: 200 }, (_, index) => (index % 3 === 0 ? 2500 : 16.7));
    expect(feed(wakeUps)).toBe(-1);
    expect(feed([...choppy(FRAME_WINDOW.frames - 1), FRAME_WINDOW.pauseMs + 1, ...choppy(1)])).toBe(-1);
  });

  it("starts a fresh window after reset and after a verdict", () => {
    const monitor = createFrameMonitor();
    for (const delta of choppy(FRAME_WINDOW.frames - 1)) monitor.push(delta);
    monitor.reset();
    expect(monitor.push(70)).toBe(false);
    const verdicts = choppy(FRAME_WINDOW.frames * 2).map((delta) => monitor.push(delta)).filter(Boolean);
    expect(verdicts.length).toBeGreaterThanOrEqual(1);
  });

  it("ignores non-finite or non-positive deltas", () => {
    expect(feed([Number.NaN, -5, 0, ...smooth(10)])).toBe(-1);
  });
});
