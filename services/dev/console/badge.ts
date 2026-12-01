/**
 * The console's entry points in the page chrome: the unified toast, the mode toggle, the dev-only
 * visibility sweep, the topbar badge (short press opens the panel, 1.5s hold toggles the mode), the
 * GitHub-button easter egg and the sync-pause button.
 *
 * Why these belong together: four of the five are timer-driven gesture handlers on real page nodes,
 * and all five share the same toast. The wiring used to hold them; splitting them per node would
 * copy the toast three more times.
 * @module services/dev/console/badge
 */
import type { DevDeps } from "./deps";
import type { DevState } from "./state";
import type { DevHandle } from "./handle";
import type { DevLate } from "./state";
import { DEV_CONSOLE_MODE_KEY } from "../console";

/** What boot calls, in the original order. */
export interface DevBadge {
  toast(msg: string, ms?: number): unknown;
  toggleDev(): void;
  applyVisibility(): void;
  ensureBadge(): void;
  wireGithubLongPress(): void;
  wireSyncPauseBtn(): void;
}

/**
 * Build the chrome bindings.
 * @param deps - platform ports.
 * @param state - unused today, kept for the boot contract (the toggle has no state of its own).
 * @param handle - the mode read.
 * @param late - the toast is local; `late` is accepted so boot can hand one table around.
 * @returns The six bindings.
 */
export function createDevBadge(deps: DevDeps, state: DevState, handle: DevHandle, late: DevLate): DevBadge {
  void state;
  void late;

  // Unified toast: forward to the shared themed component when present, fall back to a bare
  // fixed-position div so a page without the feedback bundle still gets feedback.
  function toast(msg: string, ms?: number): unknown {
    const feedback = deps.services.feedback;
    if (feedback && feedback.toast) return feedback.toast(msg, { ms: ms });
    const t = deps.dom.make("div");
    t.textContent = msg;
    t.style.cssText = "position:fixed;left:50%;top:24px;transform:translateX(-50%);padding:10px 18px;background:rgba(0,0,0,.88);color:#fff;border-radius:10px;font-size:13px;font-weight:600;z-index:99999;box-shadow:0 6px 20px rgba(0,0,0,.4);backdrop-filter:blur(8px);";
    deps.dom.body().appendChild(t);
    deps.win.later(function () {
      t.remove();
    }, ms || 1200);
    return t;
  }

  // Toggle with a 1s delayed reload so the toast is actually readable before the page goes away.
  function toggleDev(): void {
    const cur = handle.isOn();
    if (cur) deps.storage.remove(DEV_CONSOLE_MODE_KEY);
    else deps.storage.set(DEV_CONSOLE_MODE_KEY, "1");
    deps.win.vibrate([30, 60, 30]);
    toast((cur ? "[关] 开发者模式 OFF" : "[开] 开发者模式 ON") + " · 1 秒后刷新", 1000);
    deps.win.later(function () {
      deps.win.reload();
    }, 1000);
  }

  // Every [data-dev-only] element is hidden unless the mode is on; the html class carries the rest.
  function applyVisibility(): void {
    deps.dom.root().classList.toggle("dev-mode", handle.isOn());
    deps.dom.all("[data-dev-only]").forEach(function (el) {
      el.style.display = handle.isOn() ? "" : "none";
    });
  }

  // The badge is the topbar button (itself data-dev-only); short press opens the panel, a 1.5s
  // hold toggles the mode off. Any leftover fixed badge from the pre-4.18 layout is removed.
  function ensureBadge(): void {
    const old = deps.dom.byId("dev-badge");
    if (old) old.remove();
    const b = deps.dom.byId("devBadgeTopbar");
    if (!b) return;
    if (b.dataset.wired === "1") return;
    b.dataset.wired = "1";
    let t: ReturnType<typeof setTimeout> | null = null;
    let fired = false;
    b.addEventListener("pointerdown", function () {
      fired = false;
      if (t) clearTimeout(t);
      t = deps.win.later(function () {
        fired = true;
        toggleDev();
      }, 1500);
    });
    b.addEventListener("pointerup", function () {
      if (t) {
        clearTimeout(t);
        t = null;
      }
    });
    b.addEventListener("pointerleave", function () {
      if (t) {
        clearTimeout(t);
        t = null;
      }
    });
    b.addEventListener("pointercancel", function () {
      if (t) {
        clearTimeout(t);
        t = null;
      }
    });
    b.addEventListener("click", function (e) {
      if (fired) {
        fired = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (late.openPanel) late.openPanel();
    });
  }

  // Easter egg: hold the GitHub button 1.2s to toggle. Visual charge-up (scale + expanding glow)
  // and three-stage vibration exist because the original silent 2s hold read as "nothing happened".
  function wireGithubLongPress(): void {
    const g = deps.dom.byId("githubBtn");
    if (!g) return;
    let lpT: ReturnType<typeof setTimeout> | null = null;
    let vibT: ReturnType<typeof setTimeout> | null = null;
    let lpF = false;
    const HOLD_MS = 1200;
    function start(): void {
      lpF = false;
      if (lpT) clearTimeout(lpT);
      g.style.transition = "transform .15s ease, box-shadow .15s ease";
      g.style.transform = "scale(0.92)";
      g.style.boxShadow = "0 0 0 0 rgba(127,164,201,.6)";
      requestAnimationFrame(function () {
        g.style.transition = "transform .15s ease, box-shadow " + HOLD_MS + "ms ease";
        g.style.boxShadow = "0 0 0 18px rgba(127,164,201,0)";
      });
      deps.win.vibrate(15);
      vibT = deps.win.later(function () {
        deps.win.vibrate(25);
      }, 600);
      lpT = deps.win.later(function () {
        lpF = true;
        deps.win.vibrate([40, 30, 40, 30, 80]);
        toggleDev();
      }, HOLD_MS);
    }
    function cancel(): void {
      if (lpT) {
        clearTimeout(lpT);
        lpT = null;
      }
      if (vibT) {
        clearTimeout(vibT);
        vibT = null;
      }
      g.style.transform = "";
      g.style.boxShadow = "";
      g.style.transition = "";
    }
    g.addEventListener("pointerdown", start);
    g.addEventListener("pointerup", cancel);
    g.addEventListener("pointerleave", cancel);
    g.addEventListener("pointercancel", cancel);
    g.addEventListener("click", function (e) {
      if (lpF) {
        e.preventDefault();
        e.stopPropagation();
        lpF = false;
      }
    });
    g.addEventListener("contextmenu", function (e) {
      if (lpT || lpF) e.preventDefault();
    });
  }

  // Topbar sync-pause button (dev-only): mirrors the sync engine's paused state as icon + title.
  function wireSyncPauseBtn(): void {
    const btn = deps.dom.byId("syncPauseBtn");
    if (!btn) return;
    const PAUSE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>';
    const RESUME_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
    function refresh(): void {
      const paused = deps.services.syncAvailable() && deps.services.syncPaused();
      btn.innerHTML = paused ? RESUME_SVG : PAUSE_SVG;
      btn.title = paused ? "恢复同步(目前已暂停)" : "暂停同步(临时不推 KV,避免乱聊污染云端)";
      btn.style.background = paused ? "rgba(255,160,80,0.25)" : "";
    }
    btn.addEventListener("click", function () {
      if (!deps.services.syncAvailable()) return;
      deps.services.syncToggle();
      refresh();
      toast(deps.services.syncPaused() ? "⏸ 同步已暂停" : "▶ 同步已恢复", 1200);
    });
    refresh();
  }

  return { toast: toast, toggleDev: toggleDev, applyVisibility: applyVisibility, ensureBadge: ensureBadge, wireGithubLongPress: wireGithubLongPress, wireSyncPauseBtn: wireSyncPauseBtn };
}
