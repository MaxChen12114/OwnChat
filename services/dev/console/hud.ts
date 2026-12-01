/**
 * The DEV HUD: the draggable mini overlay with the live request/model/memory/sync readout.
 *
 * Why it is not part of the panel: the HUD runs on its own two-second timer from boot, while the
 * panel only exists after a click. Keeping the timer, the drag gestures and the readout together is
 * what makes "the HUD is on" a property of one module instead of a flag two files have to agree on.
 * @module services/dev/console/hud
 */
import type { DevDeps } from "./deps";
import type { DevState } from "./state";
import { DEV_HUD_KEY } from "../console";
import { numOr } from "./values";

/** The two entry points the boot sequence and the settings card call. */
export interface DevHudApi {
  showHud(): void;
  updateHud(): void;
}

/** The escaper is a boot prerequisite (escape.js loads earlier); a missing one is fatal. */
function escOf(deps: DevDeps): (value: unknown) => string {
  const svc = deps.services.escape;
  if (!svc) throw new Error("dev console needs window.escapeSvc");
  return svc.esc;
}

/**
 * Build the HUD.
 * @param deps - platform ports (storage for the three readouts, the DOM for the overlay).
 * @param state - the overlay node and the live request numbers.
 * @returns show/update plus the running two-second refresh.
 */
export function createDevHud(deps: DevDeps, state: DevState): DevHudApi {
  const esc = escOf(deps);

  function hideHud(): void {
    deps.storage.set(DEV_HUD_KEY, "0");
    if (state.hudEl) state.hudEl.style.display = "none";
  }

  function dragify(el: HTMLElement): void {
    let sx = 0;
    let sy = 0;
    let ox = 0;
    let oy = 0;
    let on = false;
    el.addEventListener("pointerdown", function (e) {
      const hit = deps.dom.of(e.target);
      if (hit && hit.closest("[data-hud-x]")) return;
      on = true;
      sx = e.clientX;
      sy = e.clientY;
      const r = el.getBoundingClientRect();
      ox = r.left;
      oy = r.top;
      try {
        el.setPointerCapture(e.pointerId);
      } catch (_) {
        /* capture is an optimisation, not a requirement */
      }
    });
    el.addEventListener("pointermove", function (e) {
      if (!on) return;
      el.style.left = (ox + e.clientX - sx) + "px";
      el.style.top = (oy + e.clientY - sy) + "px";
      el.style.bottom = "auto";
    });
    el.addEventListener("pointerup", function () {
      on = false;
    });
  }

  function heapText(): string {
    try {
      const perf: unknown = performance;
      if (!perf || typeof perf !== "object" || !("memory" in perf)) return "—";
      const mem = perf.memory;
      if (!mem || typeof mem !== "object" || !("usedJSHeapSize" in mem)) return "—";
      const used = mem.usedJSHeapSize;
      if (typeof used !== "number" || !used) return "—";
      return Math.round(used / 1048576) + "MB";
    } catch (e) {
      return "—";
    }
  }

  function rowCount(): string | number {
    try {
      return deps.dom.all("#chat .row").length;
    } catch (e) {
      return "—";
    }
  }

  function updateHud(): void {
    if (!state.hudEl || state.hudEl.style.display === "none") return;
    const hud = state.hud;
    const nsf = deps.storage.get("cfw_nsfw_mode_v1") || "0";
    const th = deps.storage.get("cfw_theme_v1") || "minimal";
    const thinkEl = deps.dom.byId("thinkToggle");
    const think = (thinkEl && thinkEl.textContent) || "";
    let sync = "—";
    let push: string | number = "—";
    const st = deps.services.syncStatus();
    if (st) {
      sync = st.enabled ? (st.paused ? "暂停" : "开") : "关";
      push = st.pushCount;
    }
    const spd = hud.ms ? (Math.round(hud.bytes / 1024 / (hud.ms / 1000) * 10) / 10 + "KB/s") : "—";
    // Memory numbers are the JS-side reading the owner compares across "restart shell → baseline →
    // use it a while → check task manager"; GPU process numbers only exist in the system one.
    const mem = heapText();
    const rows = rowCount();
    state.hudEl.innerHTML = '<div style="display:flex;justify-content:space-between;gap:8px;"><b style="color:inherit;opacity:.65;letter-spacing:.04em;">DEV HUD</b><span data-hud-x style="cursor:pointer;color:#e8607d;">关闭</span></div><div>模型 ' + esc(hud.model || "—") + '</div><div>NSFW ' + nsf + ' · ' + esc(th) + '</div><div>' + esc(think) + '</div><div>同步 ' + sync + ' · push ' + push + '</div><div>堆 ' + mem + ' · 消息行 ' + rows + '</div><div>' + (hud.inflight ? '<span style="color:#fd6;">请求中…</span>' : ("上次 " + numOr(hud.ms, 0) + "ms · " + spd)) + "</div>" + (state.fault ? '<div style="color:#f66;">故障注入:' + state.fault + "</div>" : "");
    const x = deps.dom.of(state.hudEl.querySelector("[data-hud-x]"));
    if (x) x.onclick = hideHud;
  }

  function showHud(): void {
    let el = state.hudEl;
    if (!el) {
      const made = deps.dom.make("div");
      made.id = "dev-hud";
      made.style.cssText = "position:fixed;left:12px;bottom:72px;z-index:9000;background:var(--bg,#16161e);color:inherit;border:1px solid var(--border,rgba(127,127,127,.35));border-radius:12px;padding:9px 11px;font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;max-width:240px;box-shadow:0 8px 24px rgba(0,0,0,.4);backdrop-filter:blur(8px);cursor:move;";
      deps.dom.body().appendChild(made);
      dragify(made);
      state.hudEl = made;
      el = made;
    }
    deps.storage.set(DEV_HUD_KEY, "1");
    el.style.display = "block";
    updateHud();
  }

  deps.win.every(function () {
    try {
      updateHud();
    } catch (e) {
      /* the 2s refresh is cosmetic; a broken render must not spam the console */
    }
  }, 2000);

  return { showHud: showHud, updateHud: updateHud };
}
