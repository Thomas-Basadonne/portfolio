import { describe, expect, it } from "vitest";
import { clampPitch, clampZoom, pinchZoom, travelEase, VIEWER } from "../src/lib/viewerPolicy";

describe("full-screen viewer policy (#105)", () => {
  it("limits the pitch, so the Compiler is never seen from straight above or below", () => {
    expect(clampPitch(3)).toBe(VIEWER.pitchLimit);
    expect(clampPitch(-3)).toBe(-VIEWER.pitchLimit);
    expect(clampPitch(0.3)).toBe(0.3);
    expect(VIEWER.pitchLimit).toBeLessThan(Math.PI / 2);
  });

  it("zooms between the fitted view and three times closer", () => {
    expect(clampZoom(0.4)).toBe(1);
    expect(clampZoom(9)).toBe(3);
    expect(clampZoom(1.7)).toBe(1.7);
  });

  it("pinches by the ratio of the fingers' distance, from the zoom the pinch started at", () => {
    expect(pinchZoom(1, 100, 200)).toBe(2);
    expect(pinchZoom(2, 200, 100)).toBe(1);
    // A pinch that starts at 0 px (two pointers on the same spot) does not divide by zero.
    expect(pinchZoom(1.5, 0, 80)).toBe(1.5);
  });

  it("travels with a symmetric ease that starts and ends at rest", () => {
    expect(travelEase(0)).toBe(0);
    expect(travelEase(1)).toBe(1);
    expect(travelEase(0.5)).toBeCloseTo(0.5, 9);
    expect(travelEase(0.02)).toBeLessThan(0.001);
    expect(travelEase(-1)).toBe(0);
    expect(travelEase(2)).toBe(1);
  });
});
