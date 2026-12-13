/**
 * Send entry points and browser events: the send button, Enter, steering into a live agent turn,
 * a moderator line, the pagehide/visibility flush and the idle memory release.
 *
 * @module services/chat/app/input
 */
import type { AppDeps } from "./deps";
import type { AppState } from "./state";
import type { CoreApi } from "./core";
import type { TurnApi } from "./turn";
import type { UiApi } from "./ui";
import type { SendApi } from "./send";
import type { RelayApi } from "./relay";
import { flushDue } from "../app";

export interface InputApi {
  send(): unknown;
  steerAgent(): unknown;
  sendImmediate(): Promise<unknown>;
  injectModeratorMsg(text: string): void;
  startMemoryIdleRelease(): void;
}

export function mountInput(deps: AppDeps, state: AppState, core: CoreApi, turn: TurnApi, ui: UiApi, sendApi: SendApi, relay: RelayApi): InputApi {
  function send() {
    const active = turn.activeTurn();
    if (active && active.running) {
      if (active.kind === "agent" && active.steerQueue) return steerAgent();
      return null;
    }
    if (core.pacingEnabled()) return core.queueSend();
    return sendImmediate();
  }

  function steerAgent() {
    const text = deps.dom.inputEl.value.trim();
    const active = turn.activeTurn();
    if (!text || !active || !active.steerQueue) return null;
    const isStop = /^(停|停止|停下来|停手|别动|别点了|别再点|stop\b|halt\b)/i.test(text);
    const row = core.makeRow("user");
    row.bubble.textContent = text;
    core.applyUserFold(row.bubble);
    deps.dom.inputEl.value = "";
    deps.dom.inputEl.style.height = "auto";
    core.updateSendBtnState();
    core.updateSpacer();
    core.scrollToBottom();
    try { core.composer.noteSendCommitted(); } catch (e) { swallow("chat.app.input", e); }

    if (isStop) {
      try {
        const svc = deps.services.agentConsole;
        if (svc && svc.note) svc.note("用户要求停止：" + text);
      } catch (e) { swallow("chat.app.input", e); }
      try { ui.stopCurrent(); } catch (e) { swallow("chat.app.input", e); }
      const pushStop = () => {
        if (turn.activeTurn() === active) {
          state.session.push(core.scopeTag({ role: "user", content: text }));
          try { row.rowEl.dataset.sidx = String(state.session.length - 1); } catch (e) { swallow("chat.app.input", e); }
          core.persistSessionIfEnabled();
        } else {
          active.session.push(core.scopeTag({ role: "user", content: text }));
          active.persist();
        }
      };
      const started = Date.now();
      const tick = () => {
        if (turn.activeTurn() !== active) { pushStop(); return; }
        const kernel = deps.services.agentKernel;
        const kernelBusy = !!(kernel && typeof kernel.isRunning === "function" && kernel.isRunning());
        if (!active.running && !kernelBusy) {
          // Let the half assistant reply land first, so "stop" is the last user message and the
          // next round answers it instead of continuing its own cut-off sentence.
          pushStop();
          try { sendApi.sendOne({ allowEmptyText: true }); } catch (e) { swallow("chat.app.input", e); }
          return;
        }
        if (Date.now() - started > 10000) { pushStop(); return; }
        setTimeout(tick, 250);
      };
      setTimeout(tick, 350);
      return null;
    }

    state.session.push(core.scopeTag({ role: "user", content: text }));
    try { row.rowEl.dataset.sidx = String(state.session.length - 1); } catch (e) { swallow("chat.app.input", e); }
    core.persistSessionIfEnabled();
    const message = { role: "user", content: text };
    state.steerMsgs.add(message);
    active.steerQueue.push(message);
    try {
      const svc = deps.services.agentConsole;
      if (svc && svc.note) svc.note("用户插话：" + text);
    } catch (e) { swallow("chat.app.input", e); }
    try {
      const svc = deps.services.agentConsole;
      if (svc && svc.cancelPending) svc.cancelPending("用户插话");
    } catch (e) { swallow("chat.app.input", e); }
    return null;
  }

  async function sendImmediate() {
    if (!relay.isGroupChatActive()) return sendApi.sendOne();
    const raw = deps.dom.inputEl.value.trim();
    const targets = relay.parseAtMentions(raw);
    if (raw && targets.length) {
      let reply = await sendApi.sendOne({ text: raw, asCard: targets[0] });
      for (let i = 1; i < targets.length; i++) {
        if (!relay.isGroupChatActive()) break;
        const r = await sendApi.sendOne({ allowEmptyText: true, asCard: targets[i] });
        if (r == null) break;
        reply = r;
      }
      if (reply != null) relay.runAutoRelay(reply, targets[targets.length - 1]);
      return reply;
    }
    const character = deps.services.character;
    const speaker = (character && character.getActiveCard) ? character.getActiveCard() : null;
    const reply = await sendApi.sendOne();
    if (reply != null) relay.runAutoRelay(reply, speaker);
    return reply;
  }

  function injectModeratorMsg(text: string) {
    if (!text) return;
    const content = "【主持人】" + String(text);
    const row = core.makeRow("user", { moderator: true });
    row.bubble.textContent = content;
    state.session.push(core.scopeTag({ role: "user", content }));
    try { row.rowEl.dataset.sidx = String(state.session.length - 1); } catch (e) { swallow("chat.app.input", e); }
    core.persistSessionIfEnabled();
    core.updateSpacer();
    core.scrollToBottom();
  }

  deps.dom.sendBtn.addEventListener("click", () => {
    const active = turn.activeTurn();
    if (active && active.running && !active.stopping && active.kind === "agent" && active.steerQueue) {
      if (deps.dom.inputEl.value.trim()) return steerAgent();
      try { ui.stopCurrent(); } catch (e) { swallow("chat.app.input", e); }
      return;
    }
    send();
  });

  // A streaming reply must not be lost on refresh/close: persist what already arrived.
  deps.win.addEventListener("beforeunload", () => {
    try {
      const activeConv = core.activeConvId();
      for (const t of turn.turns.values()) {
        if (!t.running || t.convId === activeConv) continue;
        const txt = String(t.partialText || "").trim();
        if (!txt) { t.persist(); continue; }
        const partial: Record<string, unknown> = { role: "assistant", content: txt };
        if (t.partialReasoning) partial.reasoning_content = t.partialReasoning;
        t.session.push(core.scopeTag(partial));
        t.persist();
      }
    } catch (e) { swallow("chat.app.input", e); }
    if (!state.partialStream || !state.partialStream.full) return;
    const message: Record<string, unknown> = { role: "assistant", content: state.partialStream.full };
    if (state.partialStream.fullReasoning) message.reasoning_content = state.partialStream.fullReasoning;
    if (state.partialStream.speakerName) {
      message.speakerId = state.partialStream.speakerId;
      message.speakerName = state.partialStream.speakerName;
      message.speakerIcon = state.partialStream.speakerIcon;
    }
    state.session.push(core.scopeTag(message));
    core.persistSessionIfEnabled();
  });

  // Mobile browsers often never fire beforeunload; flush the chat push on background/pagehide,
  // coalesced to one flush per two seconds.
  let lastFlush = 0;
  function flushChatToCloud() {
    try {
      const now = deps.now();
      if (!flushDue(lastFlush, now)) return;
      lastFlush = now;
      core.persistSessionIfEnabled();
      const sync = deps.services.sync;
      if (sync && sync.pushChatNow) sync.pushChatNow();
    } catch (e) { swallow("chat.app.input", e); }
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushChatToCloud(); });
  deps.win.addEventListener("pagehide", flushChatToCloud);

  core.composer.wireMention();

  deps.dom.inputEl.addEventListener("keydown", (e) => {
    if (core.composer.mentionKeydown(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  function startMemoryIdleRelease() {
    function enabled() {
      try {
        const v = localStorage.getItem("cfw_mem_idle_release_v1");
        if (v === "0") return false;
        if (v === "1") return true;
        return document.documentElement.classList.contains("android-app");
      } catch (e) { return false; }
    }
    const LIMIT_MS = 10 * 60 * 1000;
    let hiddenSince = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { if (!hiddenSince) hiddenSince = Date.now(); }
      else hiddenSince = 0;
    });
    setInterval(() => {
      try {
        if (!document.hidden || !hiddenSince) return;
        if (Date.now() - hiddenSince < LIMIT_MS) return;
        if (!enabled()) { hiddenSince = 0; return; }
        if (turn.hasAnyTurnRunning()) return;
        if (deps.dom.inputEl && deps.dom.inputEl.value && deps.dom.inputEl.value.trim()) return;
        if (core.attCount()) return;
        const kernel = deps.services.agentKernel;
        if (kernel && typeof kernel.isRunning === "function" && kernel.isRunning()) return;
        deps.win.reload();
      } catch (e) { swallow("chat.app.input", e); }
    }, 60 * 1000);
  }

  // Same tick as the old host IIFE: the interval exists before init() runs.
  startMemoryIdleRelease();

  return { send, steerAgent, sendImmediate, injectModeratorMsg, startMemoryIdleRelease };
}
