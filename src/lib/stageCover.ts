import { experienceStore } from "./experienceStore";

/** The canvas's place in the page (the stage probe), in viewport px: where the gate and the viewer hand it back. */
export function measureHero() {
  const rect = document.querySelector(".scene-stage__probe")?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    experienceStore.heroBox = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  }
}

/**
 * While the gate (#17) or the full-screen viewer (#105) owns the Compiler, the canvas covers the viewport
 * (`body.is-gating`), so each travel is one canvas with two framings. At either end the canvas changes box once, and is
 * redrawn in the same frame.
 */
export function setGating(on: boolean) {
  if (document.body.classList.contains("is-gating") === on) return;
  document.body.classList.toggle("is-gating", on);
  experienceStore.gating = on;
  measureHero();
  experienceStore.settleCanvas?.();
}
