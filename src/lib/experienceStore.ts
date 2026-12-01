import type { ReadoutPart } from "../experience/tb001/readout";

/** `mid` (#102): the low build drawn sharper, for touch devices that would otherwise start low. */
export type RenderQuality = "low" | "mid" | "high";

export const experienceStore = {
  progress: 0,
  targetProgress: 0,
  pointerX: 0,
  pointerY: 0,
  reducedMotion: false,
  isMobile: false,
  entered: false,
  paused: true,
  userPaused: false,
  /** Continuous story position (chapter index + progress through it), spring-smoothed. */
  story: 0,
  /** Horizontal place of the model in the stage: 0 = left column, 1 = right column (spring-smoothed). */
  side: 0.5,
  /** Share of the stage width the model is framed in: one column (0.5) beside the text, or the whole band. */
  region: 1,
  /** Portrait reading band: 1 = full band, 0 = reading band (spring-smoothed, instant under reduced motion). */
  bandOpen: 1,
  /** Pixels of the band hidden from its bottom edge; the camera frames the model in what stays visible. */
  bandCut: 0,
  chapter: 0,
  stageProgress: 0,
  stageVisible: true,
  motionTime: 0,
  interacting: false,
  /**
   * Since when (rAF clock) the controller has been asking for frames without a break; Infinity while it draws only on
   * change or is blocked. The frame monitor (#102) tells a very slow frame from a pause with it.
   */
  askingSince: Number.POSITIVE_INFINITY,
  quality: "high" as RenderQuality,
  requestRender: null as null | (() => void),
  /**
   * Entry gate (#17). `gate` blends the framing: 1 = the Compiler centred in `gateBox` (viewport px), 0 = its hero
   * place. `gateYaw`/`gatePitch` are the visitor's drag on top of the hero orientation (radians).
   */
  gate: 0,
  gateYaw: 0,
  gatePitch: 0,
  gateBox: { x: 0, y: 0, size: 0 },
  /**
   * While `gating`, the canvas covers the viewport and the hero framing is computed for `heroBox`, the box the
   * canvas takes back in the page (viewport px). `settleCanvas` resizes and redraws the canvas in the same frame.
   */
  gating: false,
  heroBox: null as null | { x: number; y: number; width: number; height: number },
  settleCanvas: null as null | (() => void),
  /**
   * Model readout (#20), written by the frame loop only when a rounded value changes; `onReadout` re-renders the label
   * (an event, not a per-frame render). `readoutBox` is placed by the frame loop in stage pixels.
   */
  readout: { state: 0, metric: "cycle" as "cycle" | "explode", value: 0, part: null as ReadoutPart | null },
  onReadout: null as null | (() => void),
  readoutBox: null as null | HTMLElement,
  /** The core tap's note (#47): while true the fixed line replaces the three readings; `onReadout` re-renders it. */
  readoutNote: false,
  /** Work rows (#21): 1 while a case row has the pointer or keyboard focus; the frame loop springs the turn to it. */
  inspectTarget: 0,
  /**
   * Full-screen viewer (MOB-02b #105). `viewer` blends the framing like `gate`: 1 = the Compiler centred in
   * `viewerBox` (viewport px), 0 = its place in the page. On top of the chapter's orientation, the visitor's turn
   * (`viewerYaw`/`viewerPitch`, radians) and zoom; `viewerPose` runs closed (0) → operational (0.5) → exploded (1),
   * and follows the chapter's state while the viewer is closed, so it opens on the pose the page shows.
   */
  viewer: 0,
  viewerYaw: 0,
  viewerPitch: 0,
  viewerZoom: 1,
  viewerPose: 0,
  viewerBox: { x: 0, y: 0, width: 1, height: 1 },
};

export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export const smoothRange = (value: number, start: number, end: number) => {
  const normalized = clamp01((value - start) / (end - start));
  return normalized * normalized * (3 - 2 * normalized);
};
