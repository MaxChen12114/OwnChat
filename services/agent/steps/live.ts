/**
 * The live controller: one handle per streaming reply, and the replay entry that feeds recorded
 * rounds back through the same methods.
 *
 * Three invariants users paid for:
 *  - thinking is NOT a standalone top block; it is split into the round it belongs to (the model's
 *    round-N thoughts show inside round N, next to the calls they precede).
 *  - one reply gets exactly ONE panel; rounds merge into it.
 *  - thinking / preambles / tool results go into the panel only, never into a content bubble.
 *
 * Council meetings and staged appearances flow through the same panel, so the whole process is
 * visible on the bubble without faking character bubbles into the timeline. `_peers` keys those
 * cards by who + round: created when the phase starts, filled when it ends.
 * @module services/agent/steps/live
 */
import type { ReplayHandle } from "../steps";
import { meetingLabel, peerStepKey, replayTurn } from "../steps";
import { ensureStepsCss } from "./css";
import { fillStep, makeRoundEl, makeStepEl, preambleEl, setRoundThinking } from "./cards";
import type { StepInfo } from "./cards";
import type { El, StepsDeps } from "./deps";
import { ensureWrap, makePanel, refreshDocSummary, setPanelDone } from "./panel";

/** One meeting/speaker/invite event as the live handle reads it. */
export interface PeerEvent {
  who?: string;
  round?: number;
  phase?: string;
  error?: unknown;
  text?: string;
  summary?: string;
  topic?: string;
  participants?: unknown[];
  rounds?: unknown;
}

/** The handle a live (or replayed) reply writes into; `replayTurn` calls the same method names. */
export interface LiveHandle extends ReplayHandle {
  element: El | null;
  model_call(): void;
  roundThinking(text: string): void;
  preamble(text: string): void;
  tool_run(name: string, args: unknown): void;
  tool_done(name: string, info: StepInfo | null): void;
  tool_error(name: string, info: StepInfo | null): void;
  tool_denied(name: string, args: unknown): void;
  meeting_start(ev: PeerEvent | null): void;
  meeting_speaker(ev: PeerEvent | null): void;
  peer_invite(ev: PeerEvent | null): void;
  finish(reason?: string): void;
  hasContent(): boolean;
}

/**
 * @param deps - the resolved dependency object.
 * @param anchor - the node the panel should land above (usually the reply bubble).
 * @returns The live handle; its methods are the one rendering path a replay also uses.
 */
export function mountLive(deps: StepsDeps, anchor: El | null): LiveHandle {
  const dom = deps.dom;
  ensureStepsCss(deps);
  const wrap = ensureWrap(deps, anchor);
  let panel: El | null = null;
  let body: El | null = null;
  let curRound: El | null = null;
  let curStep: El | null = null;
  let roundNo = 0;
  const started = Date.now();
  const peers: Record<string, El> = {}; // meeting/stage cards keyed by who+round: created on start, filled when done

  function ensurePanel(): El {
    if (panel) return panel;
    panel = makePanel(deps);
    body = dom.q(panel, ".ags-bd");
    if (wrap) wrap.appendChild(panel);
    return panel;
  }

  function ensureRound(): El {
    if (curRound) return curRound;
    ensurePanel();
    roundNo++;
    curRound = makeRoundEl(deps, roundNo);
    if (body) body.appendChild(curRound);
    return curRound;
  }

  return {
    element: wrap,
    // A new round begins (the kernel emits model_call before each model call).
    model_call() {
      curRound = null;
      curStep = null;
      ensureRound();
    },
    // This round's thinking (repeatedly called while streaming; split into the owning round).
    roundThinking(text: string) {
      setRoundThinking(deps, ensureRound(), text);
    },
    // The preamble: talking while calling tools in the same round.
    preamble(text: string) {
      if (!text || !String(text).trim()) return;
      const val = String(text).trim();
      if (deps.chatMode() === "doc") {
        ensurePanel();
        if (wrap && panel) wrap.insertBefore(preambleEl(deps, val, true), panel);
        return;
      }
      ensureRound().appendChild(preambleEl(deps, val, false));
    },
    tool_run(name: string, args: unknown) {
      const rw = ensureRound();
      curStep = makeStepEl(deps, name);
      fillStep(deps, curStep, { name: name, args: args });
      rw.appendChild(curStep);
      refreshDocSummary(deps, panel);
    },
    tool_done(name: string, info: StepInfo | null) {
      const rw = curRound || ensureRound();
      if (!curStep || curStep.dataset.tool !== name) curStep = dom.q(rw, '.ags-step[data-state="run"]');
      fillStep(deps, curStep, Object.assign({ name: name }, info || {}));
      curStep = null;
      refreshDocSummary(deps, panel);
    },
    tool_error(name: string, info: StepInfo | null) {
      const rw = curRound || ensureRound();
      if (!curStep || curStep.dataset.tool !== name) curStep = dom.q(rw, '.ags-step[data-state="run"]');
      fillStep(deps, curStep, Object.assign({ name: name, ok: false }, info || {}));
      curStep = null;
      refreshDocSummary(deps, panel);
    },
    tool_denied(name: string, args: unknown) {
      const el = makeStepEl(deps, name);
      fillStep(deps, el, { name: name, args: args, ok: false, denied: true, error: "你拒绝了这次操作" });
      ensureRound().appendChild(el);
      refreshDocSummary(deps, panel);
    },
    meeting_start(ev: PeerEvent | null) {
      const lb = dom.make("div");
      lb.className = "ags-preamble";
      lb.textContent = meetingLabel(ev);
      ensureRound().appendChild(lb);
    },
    meeting_speaker(ev: PeerEvent | null) {
      if (!ev) return;
      const key = peerStepKey("meeting", ev.who, ev.round);
      let el = peers[key];
      if (!el) {
        el = makeStepEl(deps, key);
        ensureRound().appendChild(el);
        peers[key] = el;
      }
      if (ev.phase === "start") {
        refreshDocSummary(deps, panel);
        return; // show it running first; fill the text when done
      }
      if (ev.phase === "error") fillStep(deps, el, { name: key, ok: false, error: String(ev.error || "出错") });
      else fillStep(deps, el, { name: key, ok: true, result: ev.text || ev.summary || "" });
      refreshDocSummary(deps, panel);
    },
    peer_invite(ev: PeerEvent | null) {
      if (!ev) return;
      const key = peerStepKey("stage", ev.who, undefined);
      let el = peers[key];
      if (!el) {
        el = makeStepEl(deps, key);
        ensureRound().appendChild(el);
        peers[key] = el;
      }
      if (ev.phase === "done") fillStep(deps, el, { name: key, ok: true, result: ev.text || "（无内容）" });
      refreshDocSummary(deps, panel);
    },
    // Round over: collapse to the summary line. reason: undefined=normal / "aborted" / "error".
    finish(reason?: string) {
      if (panel) setPanelDone(deps, panel, Date.now() - started, reason);
    },
    hasContent() {
      return !!(panel && dom.all(panel, ".ags-step").length);
    },
  };
}

/**
 * Replay recorded rounds onto a live handle. Returns the number of tool cards replayed (0 means
 * "nothing worth drawing"). Unknown event types are skipped, not fatal.
 */
export function replay(handle: ReplayHandle | null, rounds: unknown): number {
  return replayTurn(handle, rounds);
}
