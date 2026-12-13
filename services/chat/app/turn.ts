/**
 * Turn registry and the per-conversation mirrors: the sending/cancel state, the streaming
 * partials, the mode, the cost ledger and the compaction runner.
 *
 * A conversation owns its turn: switching conversations swaps the view without interrupting a
 * background reply, so every write goes through `turn.session`; only the visible turn updates the
 * DOM. `turn.alive` is cleared when a turn ends or is replaced; stopping uses `discard`/`stopped`
 * and still allows a half reply to be persisted.
 *
 * @module services/chat/app/turn
 */
import type { AppDeps } from "./deps";
import type { AppState } from "./state";
import type { CoreApi } from "./core";
import type { ChatMessage } from "../context";
import type { Turn } from "../../agent/turn-runtime";

export interface TurnApi {
  turns: import("../../agent/turn-runtime").TurnRuntimeApi;
  activeTurn(): Turn | null;
  isConvSending(convId: string): boolean;
  hasAnyTurnRunning(): boolean;
  syncActiveTurnGlobals(): void;
  setActivePartialStream(value: import("./state").PartialStream | null): void;
  setSummaryChipRenderer(fn: () => void): void;
  notifyConvTurns(): void;
  turnIsCurrent(turn: Turn | null): boolean;
  beginTurn(kind: string, opts?: { convId?: string; session?: ChatMessage[] }): Turn | null;
  endTurn(turn: Turn | null): void;
  hasActiveTurn(convId: string): boolean;
  getTurn(convId: string): Turn | null;
  discardTurn(convId: string): void;
  /** Stop one conversation's turn by id, keeping the partial reply (the tool-facing stop button). */
  interruptConv(convId: string): { ok: boolean; interrupted: boolean; convId: string };
  getThinkDisplay(): string;
  pcVisionOn(modelId: string): boolean;
  abortCurrent(discardPartial?: boolean): void;
  setStreamingUI(rowEl: unknown, streaming: boolean): void;
  getDeviceId(): string;
  getCustomPricing(): Record<string, unknown>;
  canonicalEndpoint(endpoint: unknown): string;
  pricingKeysFor(ctxOrModel: unknown): string[];
  getPricing(ctxOrModel: unknown): unknown;
  setCustomPricing(keyOrModel: unknown, pricing: unknown, ctx?: unknown): Record<string, unknown>;
  calcCost(modelOrCtx: unknown, promptTokens: number, completionTokens: number, cachedTokens?: number): number;
  pricingContext(mode?: string, model?: string, customProvider?: unknown): Record<string, unknown>;
  todayStr(): string;
  sumCostDay(entry: unknown): unknown;
  loadCostLog(): Record<string, unknown>;
  saveCostLog(log: Record<string, unknown>): void;
  addCostToToday(cost: number, promptTok?: number, completionTokens?: number, model?: string, opts?: { est?: boolean }): void;
  getCostStats(): unknown;
  addTotal(cost: number): number;
  getTotal(): number;
  getUsageStats(): unknown;
  updateCostDisplay(): void;
  maybeCompact(input: import("../compact").CompactCall): Promise<unknown>;
  costSvc: Record<string, unknown>;
  devSvc: Record<string, unknown>;
}

export function mountTurn(deps: AppDeps, state: AppState, core: CoreApi): TurnApi {
  // Mode lives here because the cost ledger's fallback reads it and the topbar paints it.
  const LS_MODE = "cfw_mode";
  state.currentMode = localStorage.getItem(LS_MODE) === "fast" ? "fast" : "free";

  const turns = deps.services.turnRuntime.create({
    getActiveConvId: () => core.activeConvId(),
    getSession: () => state.session,
    persistSession: (convId: string, arr: ChatMessage[]) => core.persistSessionForConv(convId, arr),
    onChange: () => { syncActiveTurnGlobals(); notifyConvTurns(); },
    afterEnd: () => {
      try {
        const svc = deps.services.chatRealtime;
        if (svc && typeof svc.applyPending === "function") svc.applyPending().catch(() => {});
      } catch (e) { swallow("chat.app.turn", e); }
    },
  });
  const activeTurn = () => turns.activeTurn();
  const isConvSending = (id: string) => turns.isSending(id);
  const hasAnyTurnRunning = () => turns.hasAnyRunning();
  function syncActiveTurnGlobals() {
    const turn = activeTurn();
    state.isSending = !!(turn && turn.running);
    state.agentSteerQueue = turn ? turn.steerQueue : null;
    state.agentImageQueue = turn ? turn.imageQueue : null;
    state.currentController = turn ? turn.controller : null;
    state.partialStream = turn ? turn.partialStream : null;
    try {
      if (deps.dom.sendBtn) {
        // Ordinary turn: the button is disabled. Agent turn: it stays clickable (steer or stop).
        deps.dom.sendBtn.disabled = !!(turn && turn.running && !turn.stopping && turn.kind !== "agent");
        core.updateSendBtnState();
      }
    } catch (e) { swallow("chat.app.turn", e); }
  }
  function setActivePartialStream(value: import("./state").PartialStream | null) { state.partialStream = value; }
  function notifyConvTurns() {
    try { deps.win.dispatchEvent(new CustomEvent("cfw:conv-turns")); } catch (e) { swallow("chat.app.turn", e); }
  }
  const turnIsCurrent = (turn: Turn | null) => turns.isCurrent(turn);
  /**
   * Begin a turn. Without `opts` it lands on the visible conversation, exactly as before.
   *
   * `opts.convId` + `opts.session` let a caller start a turn on a conversation the user is not
   * looking at — the cross-conversation drain does this. The caller owns the array it passes;
   * see `TurnRuntimeApi.begin`.
   */
  const beginTurn = (kind: string, opts?: { convId?: string; session?: ChatMessage[] }) => turns.begin(kind, opts);
  const endTurn = (turn: Turn | null) => turns.end(turn);
  const hasActiveTurn = (convId: string) => turns.hasActive(convId);
  const getTurn = (convId: string) => turns.get(convId);
  function discardTurn(convId: string) {
    const t = turns.get(convId);
    if (!t) return;
    t.deleted = true;
    t.discard = true;
    t.running = false;
    try { t.controller.abort(); } catch (e) { swallow("chat.app.turn", e); }
    turns.remove(convId);
    if (t.uiTimer) { try { clearInterval(t.uiTimer); } catch (e) { swallow("chat.app.turn", e); } t.uiTimer = null; }
    t.uiRow = null;
  }

  function pcVisionOn(modelId: string) {
    let raw = null;
    try { raw = localStorage.getItem("cfw_pc_vision_v1"); } catch (e) { swallow("chat.app.turn", e); }
    return deps.services.modelCaps.pcVisionOn(raw, modelId);
  }

  /**
   * Interrupt one conversation's running turn by id, from outside that conversation.
   *
   * This is the tool-facing counterpart of the stop button: it keeps the partial reply so the
   * AbortError handler can persist what already arrived (the same choice the stop button makes when
   * discardPartial is false), but aimed at an arbitrary conversation instead of the visible one.
   *
   * `discardTurn` is NOT the right primitive here: it marks the turn deleted and removes it, which
   * throws away the partial reply. Deleting is for "this conversation is gone", interrupting is for
   * "stop spending, keep what we have".
   */
  function interruptConv(convId: string): { ok: boolean; interrupted: boolean; convId: string } {
    const id = typeof convId === "string" ? convId : "";
    if (!id) return { ok: false, interrupted: false, convId: "" };
    const turn = turns.get(id);
    if (!turn || !turn.running) return { ok: true, interrupted: false, convId: id };
    turn.stopped = true;
    turn.discard = false; // keep the half that arrived
    try { turn.controller.abort(); } catch (e) { swallow("chat.app.turn", e); }
    return { ok: true, interrupted: true, convId: id };
  }

  // discardPartial=true clears the partial stream (retry/delete: throw the received half away);
  // the default keeps it so the AbortError handler can persist what already arrived (stop button).
  function abortCurrent(discardPartial?: boolean) {
    try {
      const svc = deps.services.agentConsole;
      if (svc && svc.cancelPending) svc.cancelPending("已中断");
    } catch (e) { swallow("chat.app.turn", e); }
    state.tailGen++;
    const planSvc = deps.services.turnPlan;
    const cancel = (planSvc && planSvc.planCancel)
      ? planSvc.planCancel({ discardPartial: !!discardPartial })
      : { abort: true, discard: !!discardPartial, keepPartial: !discardPartial, clearPartialStream: !!discardPartial, clearPartialText: !!discardPartial, markDiscardFlag: !!discardPartial };
    const turn = activeTurn();
    if (turn) {
      turn.discard = cancel.discard;
      turn.stopped = true;
      if (cancel.clearPartialStream) turn.partialStream = null;
      if (cancel.clearPartialText) turn.partialText = "";
      try { turn.controller.abort(); } catch (e) { swallow("chat.app.turn", e); }
    }
    if (cancel.clearPartialStream) state.partialStream = null;
    if (cancel.markDiscardFlag) state.discardPartialFlag = true;
    if (!turn && state.currentController) {
      try { state.currentController.abort(); } catch (e) { swallow("chat.app.turn", e); }
      state.currentController = null;
    }
  }

  function setStreamingUI(row: { dataset?: Record<string, string>; querySelector?: (sel: string) => HTMLElement | null; removeAttribute?(name: string): void } | null, streaming: boolean) {
    if (!row) return;
    if (streaming) {
      if (row.dataset) row.dataset.streaming = "1";
    } else {
      try { if (row.dataset) delete row.dataset.streaming; } catch (e) { if (row.removeAttribute) row.removeAttribute("data-streaming"); }
    }
    const btn = row.querySelector ? row.querySelector(".my-stop-btn") : null;
    if (btn) btn.style.display = streaming ? "" : "none";
  }

  const ledger = deps.services.costLedger.create({ getMode: () => state.currentMode });
  const getCustomPricing = () => ledger.getCustomPricing();
  const canonicalEndpoint = (endpoint: unknown) => ledger.canonicalEndpoint(endpoint);
  const pricingKeysFor = (ctxOrModel: unknown) => ledger.pricingKeysFor(ctxOrModel);
  const getPricing = (ctxOrModel: unknown) => ledger.getPricing(ctxOrModel);
  const setCustomPricing = (keyOrModel: unknown, pricing: unknown, ctx?: unknown) => ledger.setCustomPricing(keyOrModel, pricing, ctx);
  const calcCost = (modelOrCtx: unknown, promptTokens: number, completionTokens: number, cachedTokens = 0) =>
    ledger.calcCost(modelOrCtx, promptTokens, completionTokens, cachedTokens);
  const pricingContext = (mode?: string, model?: string, customProvider?: { endpoint?: string; model?: string } | null) =>
    ledger.pricingContext(mode, model, customProvider || undefined);
  const todayStr = () => ledger.todayStr();
  const getDeviceId = () => ledger.getDeviceId();
  const sumCostDay = (entry: unknown) => ledger.sumCostDay(entry);
  const loadCostLog = () => ledger.loadCostLog();
  const saveCostLog = (log: Record<string, unknown>) => ledger.saveCostLog(log);
  const addCostToToday = (cost: number, promptTok?: number, completionTok?: number, model?: string, opts?: { est?: boolean }) =>
    ledger.addCostToToday(cost, promptTok, completionTok, model, opts);
  const getCostStats = () => ledger.getCostStats();
  const addTotal = (cost: number) => ledger.addTotal(cost);
  const getTotal = () => ledger.getTotal();

  function getUsageStats() {
    try { return deps.services.usageStats.build(loadCostLog()); } catch (e) { return null; }
  }

  const updateCostDisplay = () => {
    try {
      const svc = deps.services.topbarCost;
      if (svc && svc.refresh) svc.refresh();
    } catch (e) { swallow("chat.app.turn", e); }
  };

  const chatCompact = deps.services.chatCompact.create({
    context: core.context,
    historyEnabled: () => state.historyEnabled,
    applySummary: (text: string) => { state.priorSummary = text; },
    renderChip: () => renderSummaryChip(),
    busy: (on: boolean) => {
      if (!deps.dom.costDisplayEl) return;
      if (on) {
        state.compactPrevCostText = deps.dom.costDisplayEl.textContent;
        deps.dom.costDisplayEl.textContent = "正在压缩早期历史…";
      } else {
        deps.dom.costDisplayEl.textContent = state.compactPrevCostText;
        state.compactPrevCostText = "";
        updateCostDisplay();
      }
    },
  });
  function renderSummaryChip() {
    // Filled by the UI factory below; this local forward keeps the compact host callback writable
    // before the UI mount has happened (it only fires on a real compaction, i.e. later).
    if (lateUiRender) lateUiRender();
  }
  let lateUiRender: (() => void) | null = null;
  function setSummaryChipRenderer(fn: () => void) { lateUiRender = fn; }

  const costSvc = {
    loadCostLog,
    saveCostLog,
    getCostStats,
    addTotal,
    getTotal,
    getUsageStats,
    todayStr,
    sumCostDay,
    getDeviceId,
    refreshTopbar: updateCostDisplay,
  };

  const devSvc = {
    isJailbreakStripOn: () => core.isJailbreakStripOn(),
    setJailbreakStripOn(on: boolean) {
      deps.services.textFormat.setJailbreakStripOn(on);
    },
    getReplyStyle() {
      return localStorage.getItem("cfw_reply_style_v1") || "default";
    },
    setReplyStyle(s: string) {
      const v = (s === "wechat" || s === "verbose") ? s : "default";
      localStorage.setItem("cfw_reply_style_v1", v);
    },
    getNsfwLevel() {
      return parseInt(localStorage.getItem("cfw_nsfw_mode_v1") || "0", 10) || 0;
    },
    setNsfwLevel(n: unknown) {
      const lv = Math.max(0, Math.min(3, parseInt(String(n), 10) || 0));
      localStorage.setItem("cfw_nsfw_mode_v1", String(lv));
    },
    isDevMode() {
      return localStorage.getItem("cfw_dev_mode_v1") === "1";
    },
    setDevMode(on: boolean) {
      localStorage.setItem("cfw_dev_mode_v1", on ? "1" : "0");
    },
    getReplyPacing() { return (localStorage.getItem("cfw_reply_pacing_v1") ?? "1") === "1"; },
    setReplyPacing(on: boolean) { localStorage.setItem("cfw_reply_pacing_v1", on ? "1" : "0"); },
    getPacingDelay() { return parseInt(localStorage.getItem("cfw_reply_pacing_delay_v1") || "2200", 10) || 2200; },
    setPacingDelay(ms: unknown) { localStorage.setItem("cfw_reply_pacing_delay_v1", String(Math.max(0, Math.min(15000, parseInt(String(ms), 10) || 0)))); },
    getGroupOnlineMode() { return localStorage.getItem("cfw_group_online_mode_v1") === "subset" ? "subset" : "all"; },
    setGroupOnlineMode(m: string) { localStorage.setItem("cfw_group_online_mode_v1", m === "subset" ? "subset" : "all"); },
    isAgentMode() { return (localStorage.getItem("cfw_agent_mode_v1") ?? "0") === "1"; },
    setAgentMode(on: boolean) { localStorage.setItem("cfw_agent_mode_v1", on ? "1" : "0"); },
  };

  return {
    turns,
    activeTurn,
    isConvSending,
    hasAnyTurnRunning,
    syncActiveTurnGlobals,
    setActivePartialStream,
    setSummaryChipRenderer,
    notifyConvTurns,
    turnIsCurrent,
    beginTurn,
    endTurn,
    hasActiveTurn,
    getTurn,
    discardTurn,
    interruptConv,
    getThinkDisplay: () => core.getThinkDisplay(),
    pcVisionOn,
    abortCurrent,
    setStreamingUI,
    getDeviceId,
    getCustomPricing,
    canonicalEndpoint,
    pricingKeysFor,
    getPricing,
    setCustomPricing,
    calcCost,
    pricingContext,
    todayStr,
    sumCostDay,
    loadCostLog,
    saveCostLog,
    addCostToToday,
    getCostStats,
    addTotal,
    getTotal,
    getUsageStats,
    updateCostDisplay,
    maybeCompact: (input: import("../compact").CompactCall) => chatCompact.maybeCompact(input),
    costSvc,
    devSvc,
  };
}
