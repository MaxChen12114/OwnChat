/**
 * The autopilot run loop: exclusivity snapshot, the per-segment send, the TTS gate, the last-bubble
 * read and the half-auto pause with its choice chips.
 *
 * Invariants (from the old wiring's header, still true):
 *   · exactly one driver (fishbowl / agent loop / autopilot) may send at a time;
 *   · a streaming bubble is our own output and must not yield the wheel;
 *   · half-auto resumes through the choice panel, which must not auto-send the picked value.
 *
 * The two-way edge to the lifecycle (a pause exit resumes the product, the product's resume re-enters
 * this loop) is broken by the injected {@link AutopilotHooks} object: the product fills `resume` in
 * right after the loop exists. That keeps one direction explicit instead of hiding a module global.
 * @module services/agent/autopilot/loop
 */
import { apDirectorPrompt, apEndTag, apIsHalf, apOtherDriver, apShouldYield, apWrapReason, apStartPlan } from "../autopilot";
import type { AutopilotAppPort, AutopilotDeps } from "./deps";
import type { AutopilotSettings } from "./settings";
import type { AutopilotSnapshot, AutopilotState } from "./state";

/** Pause/resume options the chips and the product's `resume` exchange. */
export interface AutopilotResumeOptions {
  userText?: unknown;
}

/** The lifecycle the loop re-enters; filled in by the product right after construction. */
export interface AutopilotHooks {
  resume(options?: AutopilotResumeOptions): void;
}

/** What the product's start/stop/takeover drive. */
export interface AutopilotLoop {
  emit(): void;
  getState(): AutopilotSnapshot;
  whoElseDriving(): string | null;
  generateSegment(userText: unknown): Promise<void>;
  gateOnTts(): Promise<void>;
  waitForResume(): Promise<void>;
  renderPauseExits(): void;
  runLoop(): Promise<void>;
}

/** A record value; used to read facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Build the loop over one dependency object, its settings and the lifecycle hooks.
 * @param deps Platform and facade ports.
 * @param state The mutable run state (segment counter, abort flag, resume latch).
 * @param settings The storage-backed settings reader.
 * @param hooks The `resume` entry the pause exit calls (set by the product).
 * @returns The eight loop members.
 */
export function createAutopilotLoop(
  deps: AutopilotDeps,
  state: AutopilotState,
  settings: AutopilotSettings,
  hooks: AutopilotHooks,
): AutopilotLoop {
  function emit(): void {
    state._tickHandlers.forEach(function (fn) {
      try {
        fn(getState());
      } catch (e) {
        /* one observer must not stop the others */
      }
    });
  }

  function getState(): AutopilotSnapshot {
    return {
      state: state.state,
      seg: state.seg,
      endReason: state.endReason,
      mode: settings.modeRaw(),
      auto: settings.auto(),
    };
  }

  function whoElseDriving(): string | null {
    let fbState = "";
    try {
      const fb = deps.fishbowl();
      const snap: unknown = fb && fb.getState ? fb.getState() : null;
      if (isRecord(snap) && typeof snap["state"] === "string") fbState = snap["state"];
    } catch (e) {
      /* a broken fishbowl reads as "not driving" */
    }
    let kernelActive = false;
    try {
      const kernel = deps.kernel();
      if (kernel) {
        const running = kernel.isRunning ? kernel.isRunning() : false;
        kernelActive = !!(running || kernel.running === true || kernel.state === "running");
      }
    } catch (e) {
      /* same */
    }
    const streaming = deps.streaming();
    return apOtherDriver(fbState, kernelActive, streaming);
  }

  /** The frozen send exit; the engine's director prompt carries the three settings rules. */
  async function generateSegment(userText: unknown): Promise<void> {
    const app: AutopilotAppPort | null = deps.app();
    if (!app || typeof app.sendOne !== "function") throw new Error("window.hostApi.app.sendOne 不可用");
    await app.sendOne({
      // The chip value is a string; a missing continuation is "" so the engine composes its prompt.
      text: apDirectorPrompt(userText ? String(userText) : "", settings.address(), settings.choices()),
      allowEmptyText: true,
    });
  }

  async function gateOnTts(): Promise<void> {
    if (!settings.gateTts()) return;
    if (!deps.shellReady()) return;
    const tts = deps.tts();
    if (!tts) return;
    if (typeof tts.whenIdle === "function") {
      await tts.whenIdle();
      return;
    }
    for (let i = 0; i < 600 && !state._abort; i++) {
      if (!tts.isPlaying || !tts.isPlaying()) break;
      await deps.sleep(100);
    }
  }

  /**   parseChoices(text) → { clean, options:[{label] }
   *   renderChoices(options, { onPick(value,isMeta), metaActions, autoSend }) */
  function waitForResume(): Promise<void> {
    return new Promise(function (resolve) {
      state._resume = resolve;
    });
  }

  function renderPauseExits(): void {
    let options: unknown = [];
    try {
      const choices = deps.choices();
      if (choices && choices.getLastOptions) options = choices.getLastOptions() || [];
      const empty = !Array.isArray(options) || options.length === 0;
      if (empty && choices && choices.parseChoices) {
        const parsed: unknown = choices.parseChoices(deps.lastAiText()) || {};
        options = isRecord(parsed) ? parsed["options"] || [] : [];
      }
    } catch (e) {
      /* the chips are an exit hatch, not a requirement */
    }
    const choices = deps.choices();
    if (!choices || !choices.renderChoices) return;
    try {
      choices.renderChoices(options, {
        autoSend: false,
        metaActions: [
          { label: "▶ 继续", value: "__ap_continue__" },
          { label: "✍️ 自己写", value: "__compose__" },
        ],
        onPick: function (value: unknown): boolean {
          if (value === "__ap_continue__") {
            hooks.resume();
            return false;
          }
          hooks.resume({ userText: value });
          return false;
        },
      });
    } catch (e) {
      /* a failing chip renderer must not kill the run */
    }
  }

  async function runLoop(): Promise<void> {
    const maxSeg = settings.maxSegments();
    while (!state._abort && state.state === "running") {
      const userText = state._nextUserText;
      state._nextUserText = null;
      try {
        await generateSegment(userText);
      } catch (e) {
        state.endReason = "error:" + (e && isRecord(e) && e["message"] ? String(e["message"]) : String(e));
        break;
      }
      if (state._abort) break;

      await gateOnTts();
      if (state._abort) break;

      state.seg++;
      const text = deps.lastAiText();
      if (apEndTag(text)) {
        state.endReason = "end-tag";
        break;
      }
      if (state.seg >= maxSeg) {
        state.endReason = "max-seg";
        break;
      }
      const busy = whoElseDriving();
      if (apShouldYield(busy)) {
        state.endReason = "yield:" + String(busy);
        break;
      }

      emit();
      if (apIsHalf(settings.autoRaw())) {
        state.state = "paused";
        renderPauseExits();
        emit();
        await waitForResume();
        if (state._abort) break;
        state.state = "running";
        emit();
      } else {
        await deps.sleep(settings.pacingMs());
      }
    }
    state.endReason = apWrapReason(state.endReason, state._abort);
    state.state = "ended";
    try {
      const choices = deps.choices();
      if (choices && choices.clearChoices) choices.clearChoices();
    } catch (e) {
      /* chips cleanup is best-effort */
    }
    emit();
  }

  return { emit, getState, whoElseDriving, generateSegment, gateOnTts, waitForResume, renderPauseExits, runLoop };
}
