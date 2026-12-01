import * as THREE from "three";
import { afterAll, describe, expect, it } from "vitest";
import { createMachine } from "../src/experience/tb001/machine";
import { pose } from "../src/experience/tb001/pose";
import {
  blendViewer, createPresentation, viewerCycle, viewerExplode, viewerPoseOf, writePresentation,
} from "../src/experience/tb001/presentation";
import { boundsOnScreen } from "./helpers/tb001-probes";
import { hideUnframedOrbits } from "./helpers/tb001-framing";

/*
 * MOB-02b (#105): the full-screen viewer. Its pose runs along the mechanism (closed → operational → exploded), it
 * centres the model and fits the camera to the envelope's bounding sphere, so no turn the visitor gives it leaves the
 * frame or moves the camera.
 */

const input = { progress: 0, chapter: 0, stageProgress: 1, isMobile: true, reducedMotion: false, pointerX: 0, pointerY: 0 };
/** The viewer's box (viewport minus its two bars), measured in the prototype: portrait phones, iPad, a landscape phone. */
const VIEWER_ASPECTS = { "390x844": 0.56, "360x740": 0.6, "820x1180": 0.76, "844x390": 3.1 } as const;
const aspects = Object.values(VIEWER_ASPECTS);

const texture = () => new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
const machine = createMachine({ quality: "low", textures: { wear: texture(), panelBump: texture(), panels: texture(), oblo: texture() } });
afterAll(() => machine.dispose());

function viewerPlacement(chapter: number, viewerPose: number, aspect: number, yaw: number, pitch: number, zoom = 1) {
  const placement = writePresentation(createPresentation(), { ...input, chapter, aspect });
  blendViewer(placement, 1, viewerPose, aspect, zoom);
  placement.rotationX += pitch;
  placement.rotationY += yaw;
  return placement;
}

/** Projects the real geometry as CompilerMachine draws it; NDC extent of the silhouette. */
function extent(placement: ReturnType<typeof createPresentation>, aspect: number) {
  const state = pose(placement.cycle, placement.explode, 0);
  machine.update(state);
  machine.root.position.set(placement.x, placement.y, 0);
  machine.root.rotation.set(placement.rotationX, placement.rotationY, placement.rotationZ, "ZXY");
  machine.root.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), placement.spin));
  const camera = new THREE.PerspectiveCamera(38, aspect, 0.1, 70);
  camera.position.set(placement.cameraX, placement.cameraY, placement.cameraZ);
  camera.lookAt(0, placement.lookY, 0);
  camera.updateMatrixWorld();
  const restore = hideUnframedOrbits(machine.root, state.orbits.alpha);
  const { min, max } = boundsOnScreen(machine.root, camera);
  restore();
  return Math.max(-min[0], max[0], -min[1], max[1]);
}

describe("TB-001 full-screen viewer (#105)", () => {
  it("runs its pose along the mechanism: closed, operational, exploded, and never opens and tears down at once", () => {
    expect([viewerCycle(0), viewerExplode(0)]).toEqual([0, 0]);
    expect([viewerCycle(0.5), viewerExplode(0.5)]).toEqual([1, 0]);
    expect([viewerCycle(1), viewerExplode(1)]).toEqual([1, 1]);
    for (let step = 0; step <= 100; step += 1) {
      const k = step / 100;
      if (viewerExplode(k) > 0) expect(viewerCycle(k)).toBe(1);
    }
  });

  it("opens on the pose the page shows: every chapter state maps back to itself", () => {
    for (let chapter = 0; chapter <= 6; chapter += 1) {
      for (let step = 0; step <= 20; step += 1) {
        const page = writePresentation(createPresentation(), { ...input, chapter, stageProgress: step / 20 });
        const k = viewerPoseOf(page.cycle, page.explode);
        expect(viewerCycle(k)).toBeCloseTo(page.cycle, 9);
        expect(viewerExplode(k)).toBeCloseTo(page.explode, 9);
      }
    }
  });

  it("changes nothing while closed, and centres the model once open", () => {
    const page = writePresentation(createPresentation(), { ...input, chapter: 2, aspect: 1.44 });
    const closed = blendViewer({ ...page }, 0, 1, 0.56, 1);
    expect(closed).toEqual(page);
    const open = blendViewer({ ...page }, 1, 1, 0.56, 1);
    expect([open.x, open.y, open.cycle, open.explode]).toEqual([0, 0, 1, 1]);
  });

  it("keeps the camera still whatever turn the visitor gives the model", () => {
    for (const k of [0, 0.5, 1]) {
      const reference = viewerPlacement(3, k, 0.56, 0, 0).cameraZ;
      for (const yaw of [0.7, 2.1, -3]) {
        for (const pitch of [-1.1, 0.4, 1.1]) expect(viewerPlacement(3, k, 0.56, yaw, pitch).cameraZ).toBe(reference);
      }
    }
  });

  it("keeps the real geometry in frame for every pose, turn and viewer aspect at zoom 1", () => {
    let largest = 0;
    for (const aspect of aspects) {
      for (let step = 0; step <= 10; step += 1) {
        for (let turn = 0; turn < 8; turn += 1) {
          for (const pitch of [-1.1, 0, 1.1]) {
            const placement = viewerPlacement(3, step / 10, aspect, (turn * Math.PI) / 4, pitch);
            const value = extent(placement, aspect);
            largest = Math.max(largest, value);
            expect(value, `pose ${step / 10} yaw ${turn * 45}° pitch ${pitch} aspect ${aspect}`).toBeLessThanOrEqual(0.95);
          }
        }
      }
    }
    // And it is not a small object in an empty screen: the closest fit uses most of the narrow side.
    expect(largest).toBeGreaterThan(0.75);
  }, 120000);

  it("zooms by bringing the camera closer, by the zoom factor", () => {
    const fitted = viewerPlacement(0, 0, 0.56, 0, 0).cameraZ;
    expect(viewerPlacement(0, 0, 0.56, 0, 0, 2).cameraZ).toBeCloseTo(fitted / 2, 9);
  });
});
