import type { RenderQuality } from "./experienceStore";

/**
 * Static render tiers. Design targets, not measurements: see docs/PERFORMANCE.md for what each one costs.
 * Geometry and texture sizes per tier live next to the code that builds them (machine.ts, textures.ts);
 * the cadence per tier lives in motionPolicy.ts.
 */
export const QUALITY_TIERS = {
  high: { dpr: [1, 1.5], antialias: true, powerPreference: "high-performance", environmentSize: 256 },
  /** Low geometry, maps and cadence at up to twice the pixels, antialiased (MOB-02a #102). */
  mid: { dpr: [1, 2], antialias: true, powerPreference: "default", environmentSize: 128 },
  low: { dpr: [0.65, 1], antialias: false, powerPreference: "default", environmentSize: 128 },
} as const satisfies Record<RenderQuality, {
  dpr: readonly [number, number];
  antialias: boolean;
  powerPreference: WebGLPowerPreference;
  environmentSize: number;
}>;

export type CapabilitySignals = {
  narrowViewport: boolean;
  saveData: boolean;
  deviceMemory?: number;
  hardwareConcurrency?: number;
  /** Primary pointer is touch: `(pointer: coarse)`. */
  coarsePointer?: boolean;
};

/**
 * The tier a device starts in. Unknown signals never count as constrained. A constrained touch device starts in mid,
 * not low (#102): Safari reports 4 cores on every iPhone and no memory, so the signals cannot tell a phone that can
 * draw sharper from one that cannot — the frame monitor decides that, by lowering the pixel ratio.
 */
export function capabilityQuality(signals: CapabilitySignals): RenderQuality {
  if (signals.saveData) return "low";
  const constrained =
    signals.narrowViewport ||
    (signals.deviceMemory !== undefined && signals.deviceMemory <= 4) ||
    (signals.hardwareConcurrency !== undefined && signals.hardwareConcurrency > 0 && signals.hardwareConcurrency <= 4);
  if (!constrained) return "high";
  return signals.coarsePointer ? "mid" : "low";
}

/**
 * Pixel-ratio cap of the mid tier (Q3, #102): it starts at the top and each slow window of the frame monitor lowers it
 * one step. It never rises in the session — the same no-upgrade rule as the tiers — and the model is never rebuilt.
 */
export const MID_DPR_STEPS = [2, 1.5, 1] as const;

/** The next cap below `cap`, or null at the floor. */
export function lowerDprCap(cap: number): number | null {
  return MID_DPR_STEPS.find((step) => step < cap) ?? null;
}

/**
 * Downgrade criterion, measured over continuously rendered frames. The scene renders on demand, so the time
 * between two frames after an idle stretch, a hidden tab or a closed drawer says nothing about the GPU; those
 * gaps are dropped, while a frame that takes long even when nothing moves still counts.
 */
export const FRAME_WINDOW = {
  /** Active frames per evaluation window. */
  frames: 45,
  /** A frame this far from the previous one is slow: 20 fps or less, below the 30 fps low-tier active target. */
  slowMs: 50,
  /** A gap this long is a pause or a resume, not a frame time: it is dropped and the window starts over. */
  pauseMs: 400,
  /** Share of slow frames in a full window that triggers the downgrade. */
  slowShare: 0.4,
  /**
   * Mid only (#102): while the controller asks for frames continuously a gap above `pauseMs` is a very slow frame, not a
   * pause — up to this long, beyond which it is a stall (debugger, frozen tab) and is dropped.
   */
  stallMs: 2000,
} as const;

/**
 * What counts as slow at a requested cadence (frames per second): half again its interval, never less than
 * `FRAME_WINDOW.slowMs`. The high tier keeps the #22 threshold (50 ms at 30 and 60 fps); a mid frame that just follows
 * the 15 fps idle cadence (67 ms) is not slow (#102).
 */
export function slowFrameMs(rate: number) {
  return Math.max(FRAME_WINDOW.slowMs, 1500 / rate);
}

export type FrameMonitor = {
  /** Feed the time since the previous rendered frame. Returns true once when a full window was sustained slow. */
  push(deltaMs: number, slowMs?: number, pauseMs?: number): boolean;
  /** Call whenever frames stop being continuous (idle, paused, hidden). */
  reset(): void;
};

export function createFrameMonitor(window: typeof FRAME_WINDOW = FRAME_WINDOW): FrameMonitor {
  let frames = 0;
  let slow = 0;
  const reset = () => { frames = 0; slow = 0; };
  return {
    reset,
    push(deltaMs, slowMs = window.slowMs, pauseMs = window.pauseMs) {
      if (!Number.isFinite(deltaMs) || deltaMs <= 0 || deltaMs > pauseMs) { reset(); return false; }
      frames += 1;
      if (deltaMs > slowMs) slow += 1;
      if (frames < window.frames) return false;
      const sustained = slow / frames >= window.slowShare;
      reset();
      return sustained;
    },
  };
}
