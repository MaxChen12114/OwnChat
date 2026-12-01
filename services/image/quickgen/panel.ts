/**
 * The mount: the stylesheet, the sidebar injection, the two binders, the mode UI and the restore
 * pass. This is the half of the quick panel that only knows about elements.
 *
 * The binders are idempotent by element marker (`__qgMb` / `__qgBound` / `__qgDone`), so a late
 * re-injection — the mobile tab and the desktop sidebar render the same controls — cannot add a
 * second listener. `init` runs on DOMContentLoaded when the document is still loading, exactly like
 * the old script's tail.
 * @module services/image/quickgen/panel
 */
import type { QuickgenDeps } from "./deps";
import type { Quickgen } from "../quickgen";
import type { QuickKind } from "../quickgen";
import type { QuickgenActions } from "./actions";
import { QG_IC, ensureStyles, modeBar, panelInner, svgIcon } from "./markup";

/** The mount surface the adapter starts. */
export interface QuickgenPanel {
  init(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @param engine - the pure prompt engine (mode storage + last-image storage).
 * @param actions - the eight button actions.
 * @returns The one boot entry the adapter calls.
 */
export function createQuickgenPanel(deps: QuickgenDeps, engine: Quickgen, actions: QuickgenActions): QuickgenPanel {
  function llmMode(): string {
    return engine.mode();
  }

  function setLlmMode(m: string): void {
    engine.setMode(m);
    updateModeUI();
  }

  function updateModeUI(): void {
    const m = llmMode();
    deps.dom.all(deps.dom.doc(), "[data-qg-mode]").forEach(function (b) {
      const on = b.getAttribute("data-qg-mode") === m;
      b.style.fontWeight = on ? "700" : "400";
      b.style.opacity = on ? "1" : ".5";
    });
  }

  function bindMode(root: HTMLElement): void {
    deps.dom.all(root, "[data-qg-mode]").forEach(function (b) {
      if (b.__qgMb) return;
      b.__qgMb = true;
      deps.dom.on(b, "click", function () {
        setLlmMode(b.getAttribute("data-qg-mode") || "free");
      });
    });
  }

  function bindButtons(root: HTMLElement): void {
    deps.dom.all(root, "[data-qg]").forEach(function (btn) {
      const act = btn.getAttribute("data-qg") || "";
      if (!/^(gen|edit|fav|setbase|clear)-/.test(act) || btn.__qgBound) return;
      btn.__qgBound = true;
      deps.dom.on(btn, "click", function () {
        const parts = act.split("-");
        const kind: QuickKind = parts[1] === "character" ? "character" : "scene";
        if (parts[0] === "gen") actions.quickGenerate(kind);
        else if (parts[0] === "edit") actions.quickEdit(kind);
        else if (parts[0] === "setbase") actions.setAsBaseImg(kind);
        else if (parts[0] === "clear") actions.clearPanel(kind);
        else actions.favCurrent(kind);
      });
    });
  }

  function injectDesktop(): void {
    const ph = deps.dom.q(deps.dom.doc(), "#rightSidebar .sidebar-slot-placeholder");
    if (!ph || ph.__qgDone) return;
    ph.__qgDone = true;
    ph.innerHTML = modeBar() + '<div class="qg-sec">' + svgIcon(QG_IC.person) + "<span>角色形象</span></div>" +
      panelInner("character", "角色图") +
      '<div style="height:14px;"></div>' +
      '<div class="qg-sec">' + svgIcon(QG_IC.scene) + "<span>场景图</span></div>" +
      panelInner("scene", "场景图");
    bindButtons(ph);
    bindMode(ph);
    updateModeUI();
  }

  function restoreLast(): void {
    const kinds: QuickKind[] = ["character", "scene"];
    kinds.forEach(function (k) {
      const u = engine.lastImage(k);
      if (u) actions.placeIntoPanel(k, u);
    });
  }

  function init(): void {
    ensureStyles(deps.dom);
    injectDesktop();
    restoreLast();
    updateModeUI();
  }

  return { init: init };
}
