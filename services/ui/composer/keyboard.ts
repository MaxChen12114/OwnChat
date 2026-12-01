/**
 * The keyboard inset: one CSS variable (`--kb`) and the three listeners that keep it current.
 *
 * The inset is clamped at 0 and rounded in the host rule (`composerKbInset`): an unbounded negative
 * value would lift the composer off-screen on the WebViews that shrink the layout viewport instead of
 * the visual one. Writes are skipped on an unchanged value — each write invalidates the root style
 * and forces a full recompute, and the scroll handler can fire dozens of times per gesture.
 * @module services/ui/composer/keyboard
 */
import { composerKbInset } from "../composer";
import type { ComposerDeps, El } from "./deps";

/** The keyboard surface the shell returns to its caller. */
export interface KeyboardApi {
  syncKbVar(): void;
  setupResizeObserver(): void;
  setupViewportListener(): void;
  setupWindowResize(): void;
  /** The last written inset, for the `_debugKb` diagnostic. */
  lastKb(): number;
}

/** The host port the layout follow needs. */
export interface KeyboardPorts {
  composer: El | null;
  onLayoutChange(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @param ports - the composer element and the layout callback.
 * @returns The inset sync and its listeners.
 */
export function mountKeyboard(deps: ComposerDeps, ports: KeyboardPorts): KeyboardApi {
  const composerEl = ports.composer;
  const onLayoutChange = ports.onLayoutChange;
  const doc = deps.doc;

  // Writes are skipped on an unchanged value: each write invalidates the root style and forces a
  // full recompute, and the scroll handler can fire dozens of times per gesture.
  let lastKb = -1;
  function syncKbVar(): void {
    try {
      const vv = deps.visualViewport();
      const kb = composerKbInset(deps.innerHeight(), vv.height, vv.offsetTop || 0);
      if (kb === lastKb) return;
      lastKb = kb;
      doc.documentElement.style.setProperty("--kb", kb + "px");
    } catch (e) { swallow("ui.composer.keyboard", e); }
  }

  function setupResizeObserver(): void {
    if (!composerEl) return;
    const ro = deps.makeResizeObserver(function () {
      onLayoutChange();
    });
    if (!ro) return;
    ro.observe(composerEl);
  }

  function setupViewportListener(): void {
    const vv = deps.visualViewport();
    if (!vv) return;
    vv.addEventListener("resize", function () {
      syncKbVar();
      onLayoutChange();
    });
    vv.addEventListener("scroll", syncKbVar);
    syncKbVar();
  }

  function setupWindowResize(): void {
    deps.onWindowResize(function () {
      syncKbVar();
      onLayoutChange();
    });
  }

  return {
    syncKbVar: syncKbVar,
    setupResizeObserver: setupResizeObserver,
    setupViewportListener: setupViewportListener,
    setupWindowResize: setupWindowResize,
    lastKb() {
      return lastKb;
    },
  };
}
