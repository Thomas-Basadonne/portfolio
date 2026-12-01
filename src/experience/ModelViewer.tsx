import { useEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import type { Locale } from "../content/portfolio";
import { experienceStore } from "../lib/experienceStore";
import { shortestAngle } from "../lib/gatePolicy";
import { measureHero, setGating } from "../lib/stageCover";
import { clampPitch, clampZoom, pinchZoom, travelEase, VIEWER } from "../lib/viewerPolicy";
import "./model-viewer.css";

/*
 * MOB-02b (#105): the Compiler at full screen, turned with a finger. An exception to MOB-01's decision B (#49), approved
 * as a prototype on 30/11/2026 and for good on 01/12/2026, after the iPhone test: the gesture lives only in this dialog,
 * never in the reading flow. Touch portrait only (the band layout); strings approved by Thomas on 01/12/2026.
 */
const TEXT = {
  en: {
    open: "Inspect the model full screen",
    title: "Instrument TB–001",
    note: "Drag to turn · pinch to zoom",
    keys: "Keyboard: the arrow keys turn it a step, + and − zoom, 0 resets the view.",
    close: "Close",
    pose: "Pose",
    closed: "Closed",
    exploded: "Exploded",
    reset: "Reset view",
  },
  it: {
    open: "Ispeziona il modello a tutto schermo",
    title: "Strumento TB–001",
    note: "Trascina per girare · due dita per lo zoom",
    keys: "Da tastiera: le frecce lo girano a passi, + e − per lo zoom, 0 ripristina la vista.",
    close: "Chiudi",
    pose: "Posa",
    closed: "Chiuso",
    exploded: "Esploso",
    reset: "Ripristina vista",
  },
} as const;

/** The way in: the band's lower right corner, opposite the pause control, with the same look. */
export function ViewerControl({ locale, onOpen, ref }: { locale: Locale; onOpen: () => void; ref?: Ref<HTMLButtonElement> }) {
  const label = TEXT[locale].open;
  return (
    <button ref={ref} className="viewer-control" type="button" aria-label={label} title={label} aria-haspopup="dialog" onClick={onOpen}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </button>
  );
}

type Pointer = { x: number; y: number };

export function ModelViewer({ locale, onClosed }: { locale: Locale; onClosed: () => void }) {
  const t = TEXT[locale];
  const root = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const finished = useRef(onClosed);
  finished.current = onClosed;
  // Which pose button is pressed: the end the viewer shows, none while it shows a chapter's state in between.
  const [pose, setPose] = useState<0 | 1 | null>(null);
  const [leaving, setLeaving] = useState(false);
  const actions = useRef({ close: () => {}, pose: (_target: 0 | 1) => {}, reset: () => {} });

  useEffect(() => {
    const store = experienceStore;
    const reduced = () => store.reducedMotion;
    const pointers = new Map<number, Pointer>();
    const s = {
      frame: 0, last: 0, startedAt: performance.now(), direction: 1, closing: false,
      poseTarget: -1, resetting: false, vx: 0, vy: 0, lastMove: 0, pinchFrom: 0, pinchZoom: 1,
    };
    const run = () => { if (!s.frame) s.frame = window.requestAnimationFrame(tick); };

    const measure = () => {
      const rect = box.current?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) store.viewerBox = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      measureHero();
      store.requestRender?.();
    };
    const finish = () => {
      s.frame = 0;
      store.viewer = 0;
      document.body.classList.remove("is-viewing");
      setGating(false);
      store.requestRender?.();
      finished.current();
    };

    function tick(now: number) {
      s.frame = 0;
      const dt = Math.min(0.05, Math.max(0, (now - (s.last || now)) / 1000));
      s.last = now;
      let moving = pointers.size > 0;
      if (s.direction !== 0) {
        const progress = reduced() ? 1 : (now - s.startedAt) / VIEWER.travelMs;
        const eased = travelEase(progress);
        store.viewer = s.direction > 0 ? eased : 1 - eased;
        if (progress >= 1) {
          if (s.direction < 0) return finish();
          s.direction = 0;
        } else moving = true;
      }
      if (s.poseTarget >= 0) {
        const step = reduced() ? 1 : dt / (VIEWER.poseMs / 1000);
        const left = s.poseTarget - store.viewerPose;
        store.viewerPose = Math.abs(left) <= step ? s.poseTarget : store.viewerPose + Math.sign(left) * step;
        if (store.viewerPose === s.poseTarget) s.poseTarget = -1;
        else moving = true;
      }
      if (s.resetting) {
        const k = reduced() ? 1 : 1 - Math.exp(-VIEWER.resetRate * dt);
        store.viewerYaw -= store.viewerYaw * k;
        store.viewerPitch -= store.viewerPitch * k;
        store.viewerZoom += (1 - store.viewerZoom) * k;
        if (Math.abs(store.viewerYaw) + Math.abs(store.viewerPitch) + Math.abs(store.viewerZoom - 1) < 0.003) {
          store.viewerYaw = 0;
          store.viewerPitch = 0;
          store.viewerZoom = 1;
          s.resetting = false;
        } else moving = true;
      } else if (!pointers.size && (s.vx || s.vy)) {
        // Inertia after a flick: a short coast, held inside the pitch limit.
        const decay = Math.exp(-dt / VIEWER.inertiaTau);
        store.viewerYaw += s.vx * dt;
        store.viewerPitch = clampPitch(store.viewerPitch + s.vy * dt);
        s.vx *= decay;
        s.vy *= decay;
        if (Math.abs(s.vx) + Math.abs(s.vy) < 0.01) { s.vx = 0; s.vy = 0; } else moving = true;
      }
      store.requestRender?.();
      // The view as drawn, for the dialog's own state (and the e2e): turn, pitch, zoom, pose.
      const view = [store.viewerYaw, store.viewerPitch, store.viewerZoom, store.viewerPose].map((value) => value.toFixed(2)).join(" ");
      if (root.current && root.current.dataset.view !== view) root.current.dataset.view = view;
      if (moving) run();
      else s.last = 0;
    }

    const close = (fromHistory = false) => {
      if (s.closing) return;
      s.closing = true;
      setLeaving(true);
      pointers.clear();
      s.vx = 0; s.vy = 0; s.poseTarget = -1; s.resetting = false;
      // Back to the page the short way round, from wherever the visitor left it.
      store.viewerYaw = shortestAngle(0, store.viewerYaw);
      s.direction = -1;
      s.startedAt = performance.now();
      if (!fromHistory && (window.history.state as { tbViewer?: boolean } | null)?.tbViewer) window.history.back();
      run();
    };
    const turn = (yaw: number, pitch: number) => {
      store.viewerYaw += yaw;
      store.viewerPitch = clampPitch(store.viewerPitch + pitch);
    };
    const stopMotion = () => { s.vx = 0; s.vy = 0; s.resetting = false; };
    actions.current = {
      close: () => close(),
      pose: (target) => { s.poseTarget = target; setPose(target); run(); },
      reset: () => { stopMotion(); s.resetting = true; run(); },
    };

    // Two fingers: the zoom follows the ratio of their distance (and a third finger is ignored).
    const spread = () => {
      const [a, b] = Array.from(pointers.values());
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    const node = surface.current;
    const down = (event: PointerEvent) => {
      if (s.closing || event.button > 0) return;
      node?.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      stopMotion();
      s.lastMove = event.timeStamp;
      s.pinchFrom = spread();
      s.pinchZoom = store.viewerZoom;
      run();
    };
    const move = (event: PointerEvent) => {
      const pointer = pointers.get(event.pointerId);
      if (!pointer) return;
      const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (pointers.size > 1) {
        store.viewerZoom = pinchZoom(s.pinchZoom, s.pinchFrom, spread());
      } else {
        const seconds = Math.max(1, event.timeStamp - s.lastMove) / 1000;
        turn(dx * VIEWER.yawPerPx, dy * VIEWER.pitchPerPx);
        // Release velocity: a short exponential average, so a flick coasts and a slow stop does not.
        s.vx = 0.6 * s.vx + 0.4 * ((dx * VIEWER.yawPerPx) / seconds);
        s.vy = 0.6 * s.vy + 0.4 * ((dy * VIEWER.pitchPerPx) / seconds);
      }
      s.lastMove = event.timeStamp;
      run();
    };
    const up = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      if (node?.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
      // The finger left on the glass carries on turning from where it is; a pointer held still does not throw it.
      if (pointers.size || reduced() || event.timeStamp - s.lastMove > 80) { s.vx = 0; s.vy = 0; }
      s.pinchFrom = spread();
      s.pinchZoom = store.viewerZoom;
      run();
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      store.viewerZoom = clampZoom(store.viewerZoom * Math.exp(-event.deltaY * 0.002));
      run();
    };
    // Safari zooms the page on a pinch over the bars: the dialog keeps the gesture.
    const gesture = (event: Event) => event.preventDefault();

    const keys = (event: KeyboardEvent) => {
      const step = VIEWER.turnStep;
      const action: Record<string, () => void> = {
        Escape: () => close(),
        ArrowLeft: () => turn(-step, 0),
        ArrowRight: () => turn(step, 0),
        ArrowUp: () => turn(0, -step),
        ArrowDown: () => turn(0, step),
        "+": () => { store.viewerZoom = clampZoom(store.viewerZoom * VIEWER.zoomStep); },
        "=": () => { store.viewerZoom = clampZoom(store.viewerZoom * VIEWER.zoomStep); },
        "-": () => { store.viewerZoom = clampZoom(store.viewerZoom / VIEWER.zoomStep); },
        "0": () => actions.current.reset(),
      };
      if (event.key === "Tab" && root.current) {
        // Focus stays in the dialog (the drawer's trap: Safari would let it leave by its own tabbing).
        const focusable = Array.from(root.current.querySelectorAll<HTMLElement>("button:not([disabled])"));
        const index = focusable.indexOf(document.activeElement as HTMLElement);
        const next = event.shiftKey ? (focusable[index - 1] ?? focusable.at(-1)) : (focusable[index + 1] ?? focusable[0]);
        event.preventDefault();
        next?.focus();
        return;
      }
      const act = action[event.key];
      if (!act || s.closing || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      stopMotion();
      act();
      run();
    };
    const back = () => close(true);

    // Open: the canvas covers the viewport (as on the gate) above the page, and the Compiler travels to the centre.
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    store.viewerYaw = 0;
    store.viewerPitch = 0;
    store.viewerZoom = 1;
    setPose(store.viewerPose <= 0 ? 0 : store.viewerPose >= 1 ? 1 : null);
    document.body.classList.add("is-viewing");
    setGating(true);
    measure();
    window.history.pushState({ ...(window.history.state as object | null), tbViewer: true }, "");
    closeButton.current?.focus({ preventScroll: true });
    run();

    node?.addEventListener("pointerdown", down);
    node?.addEventListener("pointermove", move);
    node?.addEventListener("pointerup", up);
    node?.addEventListener("pointercancel", up);
    node?.addEventListener("wheel", wheel, { passive: false });
    document.addEventListener("gesturestart", gesture);
    window.addEventListener("keydown", keys);
    window.addEventListener("popstate", back);
    window.addEventListener("resize", measure, { passive: true });
    return () => {
      window.cancelAnimationFrame(s.frame);
      node?.removeEventListener("pointerdown", down);
      node?.removeEventListener("pointermove", move);
      node?.removeEventListener("pointerup", up);
      node?.removeEventListener("pointercancel", up);
      node?.removeEventListener("wheel", wheel);
      document.removeEventListener("gesturestart", gesture);
      window.removeEventListener("keydown", keys);
      window.removeEventListener("popstate", back);
      window.removeEventListener("resize", measure);
      document.body.style.overflow = overflow;
      // Unmounted mid-way (scene failure): the canvas goes back to the page.
      if (store.viewer > 0 || document.body.classList.contains("is-viewing")) {
        store.viewer = 0;
        document.body.classList.remove("is-viewing");
        setGating(false);
      }
    };
  }, []);

  return createPortal(
    <div
      ref={root}
      className={`model-viewer${leaving ? " is-leaving" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="model-viewer-title"
      aria-describedby="model-viewer-note model-viewer-keys"
      inert={leaving || undefined}
    >
      <div ref={surface} className="model-viewer__surface" aria-hidden="true" />
      <header className="model-viewer__bar">
        <h2 id="model-viewer-title" className="mono-label">{t.title}</h2>
        {/* A cross, not a word: «Chiudi» beside «Chiuso» read as the same control. */}
        <button ref={closeButton} className="model-viewer__close" type="button" aria-label={t.close} title={t.close}
          onClick={() => actions.current.close()}>
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <div ref={box} className="model-viewer__box" />
      {/* One line on the phone: the touch gestures. The keys are for a screen reader or a tablet's keyboard. */}
      <p id="model-viewer-note" className="model-viewer__note mono-label">{t.note}</p>
      <p id="model-viewer-keys" className="visually-hidden">{t.keys}</p>
      <footer className="model-viewer__bar">
        <div className="model-viewer__pose" role="group" aria-label={t.pose}>
          <button type="button" aria-pressed={pose === 0} onClick={() => actions.current.pose(0)}>{t.closed}</button>
          <button type="button" aria-pressed={pose === 1} onClick={() => actions.current.pose(1)}>{t.exploded}</button>
        </div>
        <button type="button" onClick={() => actions.current.reset()}>{t.reset}</button>
      </footer>
    </div>,
    document.body,
  );
}
