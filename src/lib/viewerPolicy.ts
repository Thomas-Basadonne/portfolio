/**
 * Full-screen viewer (MOB-02b #105): gesture and timing constants. The drag reuses the gate's response (#17), so the
 * Compiler turns the same under the finger before and after entry; the viewer adds a pitch limit instead of the
 * gate's spring back to upright, a zoom and a choice of pose.
 */
export const VIEWER = {
  /** Page ↔ full screen travel; instant under reduced motion. */
  travelMs: 700,
  /** Closed → exploded, the whole mechanism (half of it for closed → operational). */
  poseMs: 1800,
  yawPerPx: 0.0085,
  pitchPerPx: 0.0055,
  /** Inertia time constant after release (none under reduced motion). */
  inertiaTau: 0.32,
  /** ±63°: the hatch and the rear stay readable, the model is never seen from straight above or below. */
  pitchLimit: 1.1,
  zoom: [1, 3] as const,
  /** Keyboard: one step of turn (15°) and of zoom. */
  turnStep: Math.PI / 12,
  zoomStep: 1.25,
  /** «Reset view» springs back at this rate (1/s). */
  resetRate: 9,
} as const;

export const clampPitch = (pitch: number) => Math.max(-VIEWER.pitchLimit, Math.min(VIEWER.pitchLimit, pitch));
export const clampZoom = (zoom: number) => Math.max(VIEWER.zoom[0], Math.min(VIEWER.zoom[1], zoom));

/** Zoom of a pinch: the zoom it started at, scaled by the ratio of the fingers' distance now and at its start. */
export const pinchZoom = (startZoom: number, startDistance: number, distance: number) =>
  startDistance > 0 ? clampZoom((startZoom * distance) / startDistance) : startZoom;

/** Symmetric smootherstep, as the gate's travel: it leaves and arrives at rest. */
export function travelEase(t: number) {
  const u = Math.min(1, Math.max(0, t));
  return u * u * u * (u * (6 * u - 15) + 10);
}
