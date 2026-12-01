/**
 * The pill: paint, apply, toggle, follow. Every decision is a call into `../channel-mode`; this
 * module owns the order of the side effects the old wiring performed (icon paint after the mode
 * write, deferred follow after a channel switch, the three refreshes on every apply).
 *
 * A channel switch fires `cfw:providers-changed` from inside `setActive`. Applying the mode on that
 * stack re-enters initModels and locks the topbar, so the follow is deferred one tick — and the
 * deferred callback re-checks the mode, because the click that triggered the event applies the same
 * mode itself.
 *
 * @module services/ui/channel-mode/pill
 */
import { cmFollowPlan, cmIsCustomActive, cmNextMode, cmPillPlan, cmPresetFor, type ActiveChannel } from "../channel-mode";
import { activeChannelInfo } from "./channel";
import type { ChannelEl, ChannelModeDeps } from "./deps";

/** The host ports one pill runs on; the host fills the old defaults before building this object. */
export interface ChannelPillPorts {
  getMode(): unknown;
  setMode(mode: string): void;
  setIcon(el: ChannelEl, name: string, label: string): void;
  refreshModels(): void;
  refreshCost(): void;
  refreshThink(): void;
  /** The host's own deferrer when supplied; `deps.defer` otherwise. */
  defer(fn: () => void): void;
  /** `host.lsModeKey` — the storage key the mode is written under. */
  lsModeKey?: string;
}

/** The pill's outward surface: what the adapter hands back from `create(host)`. */
export interface ChannelMode {
  activeChannelInfo(): ActiveChannel | null;
  paintModeToggle(): void;
  applyMode(mode: string): void;
  toggleMode(): void;
  followActiveChannel(): void;
  bind(): void;
}

/**
 * Build the pill over one page, one toggle element and one set of host ports.
 * @param deps - page ports.
 * @param modeToggle - the `#modeToggle` element captured at `create()` time (may be null).
 * @param ports - host ports.
 */
export function createChannelMode(
  deps: ChannelModeDeps,
  modeToggle: ChannelEl | null,
  ports: ChannelPillPorts,
): ChannelMode {
  function paintModeToggle(): void {
    if (!modeToggle) return;
    const plan = cmPillPlan({ mode: ports.getMode(), guest: deps.guest(), channel: activeChannelInfo(deps) });
    if (plan.text !== null) modeToggle.textContent = plan.text;
    ports.setIcon(modeToggle, plan.icon, plan.label);
    modeToggle.title = plan.title;
  }

  function applyMode(mode: string): void {
    ports.setMode(mode);
    deps.lsSet(ports.lsModeKey, mode);
    paintModeToggle();
    ports.refreshModels();
    ports.refreshCost();
    ports.refreshThink();
  }

  function toggleMode(): void {
    if (deps.guest()) {
      deps.alert("访客模式：请先在 设置 → 模型 API 新增自己的渠道并填写 Key。");
      return;
    }
    const next = cmNextMode(ports.getMode());
    // The pill doubles as a shortcut to the paired preset: a custom channel is switched back to
    // it, while "already following the pill" stays a follow (active id cleared).
    try {
      const P = deps.providers();
      if (P && P.setActive) {
        const st = P.read!();
        const cur = st && st.activeId;
        if (cmIsCustomActive(cur)) P.setActive(cmPresetFor(next));
        else P.setActive(null);
      }
    } catch (e) {
      /* a providers facade that cannot switch leaves the mode change in place, as before */
    }
    applyMode(next);
  }

  function followActiveChannel(): void {
    try {
      const P = deps.providers();
      const want = P && P.modeForActive && P.modeForActive();
      const target = cmFollowPlan(ports.getMode(), want);
      if (target) {
        // The click that triggered this event applies the same mode itself, so re-check before
        // switching — otherwise the deferred callback flips the mode back.
        ports.defer(function () {
          if (target !== ports.getMode()) applyMode(target);
        });
        return;
      }
      paintModeToggle();
      ports.refreshModels();
      ports.refreshThink();
    } catch (e) {
      /* same posture as the old wiring: a broken event never breaks the bus */
    }
  }

  function bind(): void {
    if (modeToggle) modeToggle.addEventListener("click", toggleMode);
    try {
      deps.onProvidersChanged(followActiveChannel);
    } catch (e) {
      /* a realm without the event bus keeps the manual toggle */
    }
  }

  return {
    activeChannelInfo: () => activeChannelInfo(deps),
    paintModeToggle,
    applyMode,
    toggleMode,
    followActiveChannel,
    bind,
  };
}
