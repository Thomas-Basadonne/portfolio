import { useCallback, useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Quaternion, Vector3, type PerspectiveCamera, type Texture } from "three";
import { experienceStore, type RenderQuality } from "../lib/experienceStore";
import { createMachine } from "./tb001/machine";
import { createMachineTextures } from "./tb001/textures";
import { pose, writePose, type MachinePose } from "./tb001/pose";
import { createStudioEnvironment } from "./tb001/studio";
import { blendViewer, createPresentation, viewerPoseOf, writePresentation } from "./tb001/presentation";
import { createReadout, sameReadout, writeReadout } from "./tb001/readout";
import { CORE_FLASH_MS, CORE_NOTE_MS, coreFlash, coreHover, hitsCore, type CoreOnScreen } from "./tb001/coreTap";

type TB001ModelProps = {
  quality: RenderQuality;
  /** Mutates the preallocated pose. Its controller owns motion/pauses and calls invalidate. */
  drive: (target: MachinePose, delta: number) => void;
  /** Called once, after the first frame drawn with the model. */
  onBuilt?: () => void;
  /** A build step that throws: the build runs outside React's render, so the error boundary would not see it. */
  onFailure?: (error: unknown) => void;
};

type Built = { machine: ReturnType<typeof createMachine>; environment: ReturnType<typeof createStudioEnvironment> };

/** One build step per task: the input and the browser get a turn between them. */
const nextTask = () => new Promise<void>((resolve) => { window.setTimeout(resolve, 0); });

/**
 * Reusable R3F model. Allocates GPU resources only in committed effects (StrictMode safe).
 * The build is split into tasks (environment, textures, geometry, programs): done in one go it was a single long task
 * of ~200 ms at 4x CPU (110 ms of it the geometry), which landed in the first seconds once the gate preloads the scene
 * (#17) and pushed Lighthouse's mobile TBT to its limit. A rebuild (quality change) keeps the previous model on
 * screen until the new one is complete.
 */
export function TB001Model({ quality, drive, onBuilt, onFailure }: TB001ModelProps) {
  const { gl, scene, camera, invalidate } = useThree();
  const model = useRef<Built["machine"] | null>(null);
  const built = useRef<Built | null>(null);
  const announced = useRef(false);
  const readyFrame = useRef(0);
  const callbacks = useRef({ onBuilt, onFailure });
  callbacks.current = { onBuilt, onFailure };
  const currentPose = useMemo(() => pose(0, 0, 0), []);

  // Release committed resources on failure as well as unmount: a failed preload can remain on the entry gate.
  const disposeBuilt = useCallback(() => {
    window.cancelAnimationFrame(readyFrame.current);
    const current = built.current;
    if (!current) return;
    built.current = null;
    model.current = null;
    scene.remove(current.machine.root);
    current.machine.dispose();
    if (scene.environment === current.environment.texture) scene.environment = null;
    current.environment.dispose();
    invalidate();
  }, [scene, invalidate]);
  useEffect(() => disposeBuilt, [disposeBuilt]);

  useEffect(() => {
    let cancelled = false;
    let environment: Built["environment"] | null = null;
    let textures: Texture[] = [];
    let machine: Built["machine"] | null = null;
    const build = async () => {
      environment = createStudioEnvironment(gl, quality);
      await nextTask();
      if (cancelled) return;
      const set = createMachineTextures(quality);
      textures = [set.wear, set.panelBump, set.panels, set.oblo].filter((texture): texture is Texture => texture !== null);
      await nextTask();
      if (cancelled) return;
      machine = createMachine({ quality, textures: set });
      textures = []; // owned by the machine from here on
      machine.root.name = "TB-001";
      machine.update(currentPose);
      await nextTask();
      if (cancelled) return;
      const previous = built.current;
      if (previous) {
        scene.remove(previous.machine.root);
        previous.machine.dispose();
        previous.environment.dispose();
      }
      scene.environment = environment.texture;
      scene.environmentIntensity = 1.12;
      scene.add(machine.root);
      built.current = { machine, environment };
      model.current = machine;
      environment = null;
      machine = null;
      // Start linking every program now (hidden parts included: three walks the whole graph) so the driver can
      // build them in parallel instead of one after another on the first draw. `compileAsync` is deliberately
      // not used: its readiness poll cannot be cancelled and throws when the materials are disposed first.
      gl.compile(scene, camera);
      invalidate();
    };
    const disposePending = () => {
      for (const texture of textures) texture.dispose();
      textures = [];
      machine?.dispose();
      machine = null;
      environment?.dispose();
      environment = null;
    };
    build().catch((error: unknown) => {
      disposePending();
      if (!cancelled) {
        disposeBuilt();
        callbacks.current.onFailure?.(error);
      }
    });
    return () => {
      cancelled = true;
      // Parts of a build that never reached the scene.
      disposePending();
    };
  }, [quality, gl, scene, camera, invalidate, currentPose, disposeBuilt]);

  useFrame((_, delta) => {
    if (!model.current) return;
    drive(currentPose, Math.min(delta, 0.05));
    model.current.update(currentPose);
    if (!announced.current) {
      announced.current = true;
      // After this frame is on screen.
      readyFrame.current = window.requestAnimationFrame(() => callbacks.current.onBuilt?.());
    }
  });
  return null;
}

const HATCH_AXIS = new Vector3(0, 0, 1);
/**
 * Entry gate (#17) framing region relative to its box. The model scales with the region (setViewOffset maps the
 * frustum on `region` px): at 1 it spans ~87% of the box height (highlights included, measured), at 1.06 ~92%.
 */
const GATE_SCALE = 1.06;
const spin = new Quaternion();

const READOUT_PAD = 16;
const coreWorld = new Vector3();
const coreEdge = new Vector3();
/** Controls a click on the core must not steal. */
const INTERACTIVE = "a, button, input, select, textarea, label, [role=dialog], .case-overlay";
/** Spring rate of the Work rows' turn (1/s): ~0.3 s to settle. */
const INSPECT_RATE = 10;

/** Applies the chapter choreography in the persistent stage; scheduling belongs to the controller. */
export function CompilerMachine({ quality, onBuilt, onFailure }: {
  quality: RenderQuality;
  onBuilt?: () => void;
  onFailure?: (error: unknown) => void;
}) {
  const { camera, scene, gl, get, invalidate } = useThree();
  /** The core as drawn this frame (canvas px), for the tap (#47); `flashAt` starts the light pulse. */
  const core = useMemo<CoreTarget>(() => ({ x: 0, y: 0, r: 0, visible: false, flashAt: -Infinity, written: "", hover: false, mouse: null, refresh: () => {} }), []);
  useCoreTap(core, gl.domElement, invalidate);
  const placement = useMemo(createPresentation, []);
  const readout = useMemo(createReadout, []);
  const input = useMemo(() => ({
    progress: 0, chapter: 0, stageProgress: 0, isMobile: false, reducedMotion: false, userPaused: false,
    pointerX: 0, pointerY: 0, aspect: 1, time: 0, inspect: 0,
  }), []);
  const drive = (target: MachinePose, delta: number) => {
    // Before entry the story is paused, but the gate still drives the Compiler it shows.
    const gate = experienceStore.gate;
    if (experienceStore.paused && gate === 0) return;
    input.chapter = experienceStore.chapter;
    input.stageProgress = experienceStore.stageProgress;
    input.userPaused = experienceStore.userPaused;
    input.progress = experienceStore.progress;
    input.isMobile = experienceStore.isMobile;
    input.reducedMotion = experienceStore.reducedMotion;
    input.pointerX = experienceStore.pointerX;
    input.pointerY = experienceStore.pointerY;
    // The model is framed in its region (a column or the whole band) and the projection is shifted off-axis so
    // the region sits where the layout puts it: the canvas never resizes and the model never distorts. A narrowed
    // reading band hides the bottom of the canvas (clip on the stage): the model is framed in what stays visible.
    // The store's size, not the render's: the canvas may have been resized in this very frame (settleCanvas).
    const { size } = get();
    const width = Math.max(1, size.width), height = Math.max(1, size.height);
    // While the gate owns the canvas it covers the viewport; the hero framing is computed for the box the
    // canvas takes back in the page and placed at its offset, so both ends of the travel match the page exactly.
    const rect = experienceStore.gating ? gl.domElement.getBoundingClientRect() : null;
    const hero = rect && experienceStore.heroBox;
    const heroWidth = hero ? hero.width : width, heroHeight = hero ? hero.height : height;
    const offsetX = hero && rect ? hero.x - rect.left : 0, offsetY = hero && rect ? hero.y - rect.top : 0;
    const visible = Math.max(1, heroHeight - experienceStore.bandCut);
    let regionWidth = heroWidth * experienceStore.region;
    let regionHeight = visible;
    let centreX = offsetX + regionWidth / 2 + (heroWidth - regionWidth) * (Number.isFinite(experienceStore.side) ? experienceStore.side : 0.5);
    let centreY = offsetY + visible / 2;
    const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;
    if (gate > 0 && rect) {
      // The gate frames the Compiler in a square box at the centre of the viewport; the travel to the hero is a
      // blend of the two regions in one canvas, so the model never jumps.
      const box = experienceStore.gateBox;
      const gateRegion = box.size * GATE_SCALE;
      regionWidth = mix(regionWidth, gateRegion, gate);
      regionHeight = mix(regionHeight, gateRegion, gate);
      centreX = mix(centreX, box.x - rect.left, gate);
      centreY = mix(centreY, box.y - rect.top, gate);
    }
    // The full-screen viewer (#105) travels the same way, from the page to its own box.
    const viewer = experienceStore.viewer, view = experienceStore.viewerBox;
    if (viewer > 0 && rect) {
      regionWidth = mix(regionWidth, view.width, viewer);
      regionHeight = mix(regionHeight, view.height, viewer);
      centreX = mix(centreX, view.x - rect.left + view.width / 2, viewer);
      centreY = mix(centreY, view.y - rect.top + view.height / 2, viewer);
    }
    const lens = camera as PerspectiveCamera;
    lens.aspect = regionWidth / regionHeight;
    lens.setViewOffset(regionWidth, regionHeight, regionWidth / 2 - centreX, regionHeight / 2 - centreY, width, height);
    input.aspect = regionWidth / regionHeight;
    input.time = experienceStore.motionTime;
    // Work rows (#21): hover or keyboard focus turns the model a little about its own axis, the same for every case.
    // No reaction under reduced motion; a pause holds the turn where it is.
    if (experienceStore.reducedMotion) input.inspect = 0;
    else if (!experienceStore.userPaused) {
      input.inspect += (experienceStore.inspectTarget - input.inspect) * (1 - Math.exp(-INSPECT_RATE * delta));
      if (Math.abs(experienceStore.inspectTarget - input.inspect) < 0.002) input.inspect = experienceStore.inspectTarget;
    }
    writePresentation(placement, input);
    // The visitor's drag rides on the hero orientation and fades out with the gate: it returns the short way round.
    placement.rotationX += experienceStore.gatePitch * gate;
    placement.rotationY += experienceStore.gateYaw * gate;
    // Closed, the viewer follows the page's pose, so it opens on it; open, it takes over pose, framing and turn.
    if (viewer === 0) experienceStore.viewerPose = viewerPoseOf(placement.cycle, placement.explode);
    else {
      blendViewer(placement, viewer, experienceStore.viewerPose, view.width / view.height, experienceStore.viewerZoom);
      placement.rotationX += experienceStore.viewerPitch * viewer;
      placement.rotationY += experienceStore.viewerYaw * viewer;
    }
    writePose(target, placement.cycle, placement.explode, experienceStore.motionTime);
    // The core tap's light (#47): a pulse that eases out, or a plain on/off without motion.
    const flash = coreFlash(performance.now() - core.flashAt, experienceStore.reducedMotion || experienceStore.userPaused);
    if (flash > 0) {
      target.light.core += 0.9 * flash;
      if (!experienceStore.reducedMotion && !experienceStore.userPaused) invalidate();
    }
    // Under the mouse the core breathes and the cursor ring with it, so the click is discoverable (Thomas, 23/11/2026).
    if (core.hover) {
      const still = experienceStore.reducedMotion || experienceStore.userPaused;
      const breath = coreHover(performance.now(), still);
      target.light.core += breath;
      core.ring?.style.setProperty("--r", `${2.5 + 1.25 * breath}rem`);
      if (!still) invalidate();
    }
    const root = scene.getObjectByName("TB-001");
    if (root) {
      root.position.set(placement.x, placement.y, 0);
      root.rotation.set(placement.rotationX, placement.rotationY, placement.rotationZ, "ZXY");
      root.quaternion.multiply(spin.setFromAxisAngle(HATCH_AXIS, placement.spin));
    }
    // Crossing between columns the camera eases back a little: the model travels as a smaller object and
    // regains its size on arrival.
    const crossing = experienceStore.region < 1 ? 4 * experienceStore.side * (1 - experienceStore.side) * (1 - viewer) : 0;
    camera.position.set(placement.cameraX, placement.cameraY, placement.cameraZ * (1 + 0.18 * crossing));
    camera.lookAt(0, placement.lookY, 0);
    // R3F wraps the canvas in its own div: the stage offset is the shell's (below the band header on phones).
    const shell = gl.domElement.closest<HTMLElement>(".webgl-shell");
    const stage = shell?.closest<HTMLElement>("[data-scene-stage]");
    // The turn as drawn, for the stage's own state (and the e2e): set while the model is turned for a Work row.
    stage?.toggleAttribute("data-inspecting", input.inspect > 0.5);
    placeCore(stage, centreX - regionWidth / 2, regionWidth, visible);
    writeModelReadout(shell, centreX - regionWidth / 2, regionWidth);
  };
  /*
   * Model readout (#20). The label re-renders only when a rounded value changes; the box is placed directly (stage
   * px), never through a React render per frame: in the top corner of the model's column, where the stage sits beside
   * the text. Not shown in the portrait band. No leader to the model (Thomas, 23/11/2026: the readout stays alone).
   */
  /**
   * Where the core is drawn (canvas px) and how large, for the tap. Visible only inside the model's region and the
   * visible band; `data-core` mirrors it on the stage for the e2e.
   */
  const placeCore = (stage: HTMLElement | null | undefined, regionLeft: number, regionWidth: number, visibleHeight: number) => {
    const object = scene.getObjectByName("core");
    core.visible = false;
    if (object && !experienceStore.gating && experienceStore.gate === 0) {
      object.getWorldPosition(coreWorld);
      coreEdge.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(0.2).add(coreWorld);
      coreWorld.project(camera);
      coreEdge.project(camera);
      const canvas = gl.domElement;
      core.x = ((coreWorld.x + 1) / 2) * canvas.clientWidth;
      core.y = ((1 - coreWorld.y) / 2) * canvas.clientHeight;
      core.r = Math.hypot(((coreEdge.x - coreWorld.x) / 2) * canvas.clientWidth, ((coreEdge.y - coreWorld.y) / 2) * canvas.clientHeight);
      core.visible = coreWorld.z < 1 && core.x > regionLeft && core.x < regionLeft + regionWidth && core.y > 0 && core.y < visibleHeight;
    }
    core.refresh();
    const written = core.visible ? `${Math.round(core.x)} ${Math.round(core.y)} ${Math.round(core.r)}` : "";
    if (stage && written !== core.written) {
      core.written = written;
      stage.dataset.core = written;
    }
  };
  const writeModelReadout = (shell: HTMLElement | null, regionLeft: number, regionWidth: number) => {
    const store = experienceStore;
    writeReadout(readout, placement.cycle, placement.explode);
    if (!sameReadout(readout, store.readout)) {
      Object.assign(store.readout, readout);
      store.onReadout?.();
    }
    const box = store.readoutBox;
    if (!box) return;
    const dx = shell?.offsetLeft ?? 0, dy = shell?.offsetTop ?? 0;
    // Only where the stage sits beside the text (desktop, landscape): the portrait band has no room outside the model
    // (Thomas, 23/11/2026), so there the readout is not shown at all.
    box.style.visibility = store.gating || store.gate > 0 || store.region >= 1 ? "hidden" : "";
    box.style.transform = `translate(${Math.round(dx + regionLeft + READOUT_PAD)}px, ${Math.round(dy + READOUT_PAD)}px)`;
    // The core's note (#47) is one longer line: it wraps inside the model's column, never over the text.
    box.style.maxWidth = `${Math.round(regionWidth - 2 * READOUT_PAD)}px`;
  };
  return <TB001Model quality={quality} drive={drive} onBuilt={onBuilt} onFailure={onFailure} />;
}

/**
 * The core tap (#47, L1): a click or tap on the drawn core, anywhere the model is visible. Under a mouse the core
 * breathes and the cursor changes before the click, so it is discoverable. The click lights the core and,
 * where the readout is shown (beside the text, not in the portrait band), shows a fixed line on the method for a few
 * seconds; the timer stops while the tab is hidden. The accessible way to the same content is the
 * Method entry of the chapter navigation, so the core is not a focus stop.
 */
type CoreTarget = CoreOnScreen & {
  flashAt: number;
  written: string;
  /** The mouse is over the core: it breathes and the cursor shows the click. */
  hover: boolean;
  /** Last mouse position (viewport px) and the element under it; null when the pointer is not a mouse. */
  mouse: { x: number; y: number; target: EventTarget | null } | null;
  /** Re-checks the hover against the core as drawn this frame. */
  refresh: () => void;
  /** The custom cursor's ring while it is over the core. */
  ring?: HTMLElement | null;
};

/** Whether the core can take a click now: the scene is entered, running and past the gate. */
const coreLive = () => {
  const store = experienceStore;
  return store.entered && !store.paused && !store.gating && store.gate === 0;
};

function useCoreTap(core: CoreTarget, canvas: HTMLCanvasElement, invalidate: () => void) {
  useEffect(() => {
    let timer = 0, left = 0, shownAt = 0;
    /**
     * Hover (mouse only): the core breathes and so does the cursor ring (`.cursor.is-core`), or the system pointer
     * shows when the custom cursor is off (reduced motion, forced colours).
     */
    const setHover = (on: boolean) => {
      if (core.hover === on) return;
      core.hover = on;
      const ring = document.querySelector<HTMLElement>(".cursor");
      ring?.classList.toggle("is-core", on);
      if (!on) ring?.style.removeProperty("--r");
      core.ring = on ? ring : null;
      const custom = document.body.classList.contains("has-custom-cursor");
      document.body.style.cursor = on && !custom ? "pointer" : "";
      invalidate();
    };
    core.refresh = () => {
      const mouse = core.mouse;
      if (!mouse || !coreLive() || (mouse.target instanceof Element && mouse.target.closest(INTERACTIVE))) return setHover(false);
      const rect = canvas.getBoundingClientRect();
      setHover(hitsCore(mouse.x - rect.left, mouse.y - rect.top, core));
    };
    const onPointerMove = (event: PointerEvent) => {
      core.mouse = event.pointerType === "mouse" ? { x: event.clientX, y: event.clientY, target: event.target } : null;
      core.refresh();
    };
    const onPointerLeave = () => {
      core.mouse = null;
      setHover(false);
    };
    const clear = () => {
      window.clearTimeout(timer);
      timer = 0;
      if (!experienceStore.readoutNote) return;
      experienceStore.readoutNote = false;
      experienceStore.onReadout?.();
    };
    const start = (ms: number) => {
      window.clearTimeout(timer);
      left = ms;
      shownAt = performance.now();
      timer = window.setTimeout(clear, ms);
    };
    const onVisibility = () => {
      if (!experienceStore.readoutNote) return;
      if (document.hidden) {
        window.clearTimeout(timer);
        left = Math.max(0, left - (performance.now() - shownAt));
      } else start(left);
    };
    const onPointerDown = (event: PointerEvent) => {
      const store = experienceStore;
      if (!coreLive() || event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
      const rect = canvas.getBoundingClientRect();
      if (!hitsCore(event.clientX - rect.left, event.clientY - rect.top, core)) return;
      core.flashAt = performance.now();
      invalidate();
      // The light ends by itself only while frames run: without motion one more frame turns it off.
      window.setTimeout(() => store.requestRender?.(), CORE_FLASH_MS + 50);
      if (store.region >= 1) return;
      store.readoutNote = true;
      store.onReadout?.();
      start(CORE_NOTE_MS);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onPointerLeave);
      document.removeEventListener("visibilitychange", onVisibility);
      core.refresh = () => {};
      onPointerLeave();
      clear();
    };
  }, [core, canvas, invalidate]);
}
