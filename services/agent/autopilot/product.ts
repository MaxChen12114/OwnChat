/**
 * The autopilot product assembly: the lifecycle (start / pause / resume / takeover / stop / panic),
 * the two page globals and the Shift+Escape hotkey.
 *
 * The old wiring built `window.autopilotCfg` and `window.autopilotSvc` inline at the bottom of its
 * IIFE. Both survive with the same members and the same order; `autopilotCfg` keeps carrying the six
 * storage keys and every clamp function, because the settings card reads them from here rather than
 * duplicating the defaults.
 * @module services/agent/autopilot/product
 */
import { AUTOPILOT_LS, apAddressOf, apAuto, apChoicesOf, apGateTts, apMaxSegments, apModeOf, apStartPlan } from "../autopilot";
import type { AutopilotDeps } from "./deps";
import { createAutopilotLoop } from "./loop";
import type { AutopilotHooks, AutopilotLoop, AutopilotResumeOptions } from "./loop";
import { createAutopilotSettings } from "./settings";
import { createAutopilotState } from "./state";
import type { AutopilotSnapshot, AutopilotTickHandler } from "./state";

/** A subscriber is any callable; `onTick` keeps the old `typeof fn === "function"` gate. */
function isTickHandler(value: unknown): value is AutopilotTickHandler {
  return typeof value === "function";
}

/** The settings card's non-frozen bridge (`window.autopilotCfg`). */
export interface AutopilotCfg {
  LS: typeof AUTOPILOT_LS;
  modeOf(raw: unknown): string;
  autoOf(raw: unknown): string;
  addressOf(raw: unknown): string;
  choicesOf(raw: unknown): string;
  maxSegments(raw: unknown): number;
  gateTts(raw: unknown): boolean;
  needsModeMigration(raw: unknown): boolean;
}

/** The frozen page facade (`window.autopilotSvc`). */
export interface AutopilotFacade {
  start(options?: { mode?: unknown; autoStopOthers?: unknown }): { ok: boolean; reason?: string };
  pause(): void;
  resume(options?: AutopilotResumeOptions): void;
  stop(reason?: unknown): void;
  takeover(): void;
  getState(): AutopilotSnapshot;
  setMode(mode?: unknown): void;
  onTick(fn: unknown): void;
  panic(): void;
}

/** What the wiring adapter publishes. */
export interface AutopilotProduct {
  readonly cfg: AutopilotCfg;
  readonly facade: AutopilotFacade;
}

/**
 * Build the autopilot product over one dependency object.
 * @param deps - platform and facade ports resolved by the adapter.
 * @returns The config bridge and the facade the adapter assigns to the two globals.
 */
export function createAutopilotProduct(deps: AutopilotDeps): AutopilotProduct {
  const state = createAutopilotState();
  const settings = createAutopilotSettings(deps);
  // Filled in below; the pause chips and the loop are mutually recursive by design (a chip resumes
  // the product, `resume` re-enters the loop), and one late-bound object keeps that explicit.
  const hooks: AutopilotHooks = {
    resume: function () {},
  };
  const loop: AutopilotLoop = createAutopilotLoop(deps, state, settings, hooks);

  function resume(options?: AutopilotResumeOptions): void {
    const opts = options || {};
    if (state.state !== "paused") return;
    state._nextUserText = opts.userText ? opts.userText : null;
    if (state._resume) {
      const release = state._resume;
      state._resume = null;
      release();
    } else {
      state.state = "running";
      loop.emit();
      loop.runLoop();
    }
  }
  hooks.resume = resume;

  function start(options?: { mode?: unknown; autoStopOthers?: unknown }): { ok: boolean; reason?: string } {
    const opts = options || {};
    const alreadyRunning = state.state === "running" || state.state === "paused";
    if (alreadyRunning) return { ok: false, reason: "already-running" };
    if (opts.mode) settings.write(AUTOPILOT_LS.mode, opts.mode);
    const plan = apStartPlan(settings.modeRaw(), loop.whoElseDriving(), !!opts.autoStopOthers, false);
    if (!plan.ok) return { ok: false, reason: plan.reason };
    if (plan.persistMode) settings.write(AUTOPILOT_LS.mode, plan.persistMode);
    if (plan.stopFishbowl) {
      try {
        const fb = deps.fishbowl();
        if (fb && fb.stop) fb.stop();
      } catch (e) {
        /* a fishbowl that refuses to stop must not block the takeover */
      }
    }
    state._abort = false;
    state.seg = 0;
    state.endReason = "";
    state._nextUserText = null;
    state.state = "running";
    loop.emit();
    loop.runLoop();
    return { ok: true };
  }

  function pause(): void {
    if (state.state === "running") {
      state.state = "paused";
      loop.renderPauseExits();
      loop.emit();
    }
  }

  function takeover(): void {
    if (state.state !== "idle" && state.state !== "ended") stop("takeover");
  }

  function stop(reason?: unknown): void {
    state._abort = true;
    state.endReason = state.endReason || String(reason || "user-stop");
    if (state._resume) {
      const release = state._resume;
      state._resume = null;
      release();
    }
    try {
      const app = deps.app();
      if (app && app.abortCurrent) app.abortCurrent(true);
    } catch (e) {
      /* the abort is best-effort; the state machine still stops */
    }
    try {
      const abort = deps.abortContract();
      if (abort) abort();
    } catch (e) {
      /* same */
    }
    state.state = "ended";
    try {
      const choices = deps.choices();
      if (choices && choices.clearChoices) choices.clearChoices();
    } catch (e) {
      /* same */
    }
    loop.emit();
  }

  function setMode(mode?: unknown): void {
    settings.write(AUTOPILOT_LS.mode, mode || "");
    loop.emit();
  }

  function onTick(fn: unknown): void {
    if (isTickHandler(fn)) state._tickHandlers.push(fn);
  }

  function panic(): void {
    stop("panic");
    try {
      const tts = deps.tts();
      if (tts && tts.stop) tts.stop();
    } catch (e) {
      /* speech is a side effect; the run is already stopped */
    }
    loop.emit();
  }

  deps.onKeydown(function (event) {
    if (event.key === "Escape" && event.shiftKey) {
      if (event.preventDefault) event.preventDefault();
      panic();
    }
  });

  const cfg: AutopilotCfg = {
    LS: AUTOPILOT_LS,
    modeOf: apModeOf,
    autoOf: apAuto,
    addressOf: apAddressOf,
    choicesOf: apChoicesOf,
    maxSegments: apMaxSegments,
    gateTts: apGateTts,
    needsModeMigration: function (raw: unknown): boolean {
      return raw === "rp";
    },
  };

  const facade: AutopilotFacade = {
    start,
    pause,
    resume,
    stop,
    takeover,
    getState: loop.getState,
    setMode,
    onTick,
    panic,
  };

  return { cfg: cfg, facade: facade };
}
