/**
 * Chat engine assembly: the three host-shell rules that predate the split, and `initApp`, the one
 * entry point the browser adapter calls.
 *
 * The engine is seven factories mounted in dependency order: core → turn → ui → agent → send →
 * relay → input. Each receives what it may use explicitly; the only `window` reader in this slice
 * is `deps.ts`. This file contains no DOM wiring and no service lookup — it only wires the
 * factories together and returns the handles the adapter publishes under the frozen names.
 *
 * @module services/chat/app
 */
import type { AppDeps } from "./app/deps";
import type { CoreLate } from "./app/core";
import type { SendRelaySlot } from "./app/send";
import { createAppState } from "./app/state";
import { mountCore } from "./app/core";
import { mountTurn } from "./app/turn";
import { mountUi } from "./app/ui";
import { mountAgent } from "./app/agent";
import { mountSend } from "./app/send";
import { mountRelay } from "./app/relay";
import { mountInput } from "./app/input";

/** @returns The summary as a string; null/undefined mean "no summary". */
export function normalizePriorSummary(text: unknown): string {
  return text == null ? "" : String(text);
}

/** The restore decision: a live turn or a non-array input means "refuse". */
export type RestoreSessionPlan<T> =
  | { readonly ok: false }
  | { readonly ok: true; readonly messages: T[] };

/**
 * Decide whether a checkpoint's message array may replace the live session.
 *
 * @param messages - Candidate array from the checkpoint.
 * @param activeTurn - Whether the active conversation has a turn in flight.
 * @param renderable - The context module's `toRenderableMessages`, applied to a copy.
 * @returns The refusal, or the renderable copy to install.
 */
export function restoreSessionPlan<T>(
  messages: unknown,
  activeTurn: boolean,
  renderable: (messages: unknown[]) => T[],
): RestoreSessionPlan<T> {
  if (!Array.isArray(messages)) return { ok: false };
  if (activeTurn) return { ok: false };
  return { ok: true, messages: renderable(messages.slice()) };
}

/**
 * @param last - Timestamp of the previous flush (0 when never).
 * @param now - Current timestamp.
 * @param windowMs - Coalescing window; defaults to the 2s used by the pagehide flush.
 * @returns Whether this flush should run.
 */
export function flushDue(last: number, now: number, windowMs: number = 2000): boolean {
  return now - last >= windowMs;
}

/**
 * Mount the whole engine. The adapter owns the frozen `window` names; this returns their values.
 */
export function initApp(deps: AppDeps) {
  const state = createAppState();
  const late: CoreLate = {};
  const core = mountCore(deps, state, late);
  const turn = mountTurn(deps, state, core);
  late.turn = turn;
  const ui = mountUi(deps, state, core, turn);
  late.ui = ui;
  const agent = mountAgent(deps, state, core, turn, ui);
  const relaySlot: SendRelaySlot = {
    isGroupChatActive: () => (late.relay ? late.relay.isGroupChatActive() : false),
    groupChatInjection: (card) => (late.relay ? late.relay.groupChatInjection(card) : ""),
  };
  const send = mountSend(deps, state, core, turn, ui, agent, relaySlot);
  late.send = send;
  const relay = mountRelay(deps, state, core, turn, ui, send);
  late.relay = relay;
  const input = mountInput(deps, state, core, turn, ui, send, relay);

  function init() {
    core.purgeLegacyConvs();
    core.dedupeDefaultConvs();
    ui.applyMode(state.currentMode);
    ui.setupResizeObserver();
    ui.setupViewportListener();
    core.setupScrollHide();
    core.setupTopbarOverflow();
    core.updateSpacer();
    core.restoreSessionIfEnabled();
    ui.renderSummaryChip();
    core.scrollToBottom();
    // In dev mode the topbar has extra buttons; scrolling to the far right pushes the mode pill
    // out of the desktop viewport, so the first paint keeps it on the left there.
    const topbar = document.getElementById("topbarScroll");
    const devOn = localStorage.getItem("cfw_dev_mode_v1") === "1";
    if (topbar && !devOn) topbar.scrollLeft = topbar.scrollWidth;
    deps.win.addEventListener("character:changed", () => {
      const key = core.currentSlotKey();
      try { core.setConvCharId(key, core.activeCardId()); } catch (e) { swallow("chat.app", e); }
      core.updateSpacer();
    });
  }

  return { init, state, core, turn, ui, agent, send, relay, input };
}
