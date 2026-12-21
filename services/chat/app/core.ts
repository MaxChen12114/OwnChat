/**
 * Core shell of the chat engine: the DOM/service facades, the conversation/session/turn plumbing
 * and the message-list handles.
 *
 * Every factory below this one receives the object returned here. The facades stay one method deep
 * on purpose — the old file built them inline, and the call sites must keep the same lazy lookup
 * semantics, especially for modules that mount after this script.
 *
 * @module services/chat/app/core
 */
import type { AppDeps, AppRow } from "./deps";
import type { AppState } from "./state";
import type { ChatMessage, ContextApi } from "../context";
import type { ReasoningEl } from "../reasoning";
import type { CompactGate, RetryPolicy } from "../turn-plan";
import { normalizePriorSummary, restoreSessionPlan } from "../app";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** Late-bound siblings: core is mounted first, so these slots are filled by `initApp`. */
export interface CoreLate {
  turn?: {
    activeTurn(): { kind?: string; running?: boolean; stopping?: boolean } | null;
    getDeviceId(): string;
    getTurn(convId: string): unknown;
    discardTurn(convId: string): void;
    /** Stop one conversation's running turn by id, keeping whatever already arrived. */
    interruptConv(convId: string): { ok: boolean; interrupted: boolean; convId: string };
    hasActiveTurn(convId: string): boolean;
    isConvSending(convId: string): boolean;
    syncActiveTurnGlobals(): void;
    setStreamingUI(rowEl: unknown, streaming: boolean): void;
    getThinkDisplay(): string;
    setActivePartialStream(value: unknown): void;
    beginTurn(kind: string): unknown;
    endTurn(turn: unknown): void;
    turnIsCurrent(turn: unknown): boolean;
    getThinkDisplay(): string;
  };
  ui?: {
    appModeApplyConv(convId: string): void;
    renderSummaryChip(): void;
  };
  relay?: {
    runAutoRelay(reply: unknown, speaker: unknown): unknown;
    pushUserMessageOnly(text: string): void;
    parseAtMentions(text: string): unknown[];
    isGroupChatActive(): boolean;
    groupChatInjection(card: Record<string, unknown> | null): string;
  };
  send?: {
    sendOne(opts?: Record<string, unknown>): Promise<unknown>;
  };
}

export interface CoreApi {
  isJailbreakStripOn(): boolean;
  stripJailbreakPrefix(text: string): string;
  stripThinkBlocks(text: string): string;
  stripPhotoSignalLive(text: string): string;
  stripResidualMarkup(text: string): string;
  renderMarkdownSafe(text: string): string;
  getThinkDisplay(): string;
  applyThinkDisplay(el: ReasoningEl | null | undefined): void;
  extractThinkText(text: string): string;
  buildReasoningArchive(nativeReasoning: unknown, inlineThink: unknown, jailbreakThink: unknown): string;
  reasoningDelta(delta: unknown): string;
  context: ContextApi;
  currentScopeKey(): string;
  scopeTag<T extends ChatMessage>(obj: T): T;
  scopeLabel(scope: string): string;
  selectSpeakerView(msgs: ChatMessage[], opts?: Record<string, unknown>): ChatMessage[];
  sanitizeToolProtocol(msgs: ChatMessage[], opts?: Record<string, unknown>): ChatMessage[];
  estimateTokens(text: string): number;
  toRenderableMessages(arr: ChatMessage[]): ChatMessage[];
  memSlots: Record<string, ChatMessage[]>;
  applyRemoteChat(convId: string): unknown;
  handleRemoteConvDeleted(convId: string): unknown;
  restoreSessionIfEnabled(): void;
  listConversations(): unknown[];
  /** Whether one conversation currently has a live turn; exposed for cross-conversation tools. */
  isConvSending(convId: string): boolean;
  /** Stop one conversation's turn by id, keeping the partial reply (the tool-facing stop button). */
  interruptConv(convId: string): { ok: boolean; interrupted: boolean; convId: string };
  switchConversation(convId: string): void;
  createConversation(name: string): string;
  renameConversation(convId: string, name: string): void;
  deleteConversation(convId: string): unknown;
  LS_CHAT_SESSION: string;
  LS_CONV_META: string;
  LS_CONV_ACTIVE: string;
  sessionStore: ReturnType<AppDeps["services"]["sessionStore"]["create"]>;
  convStore: ReturnType<AppDeps["services"]["convStore"]["create"]>;
  loadAllSessions(): Record<string, unknown>;
  saveAllSessions(all: Record<string, unknown>): void;
  bumpSlotMeta(key: string): void;
  writeChatTombstone(key: string): void;
  purgeLegacyConvs(): void;
  persistSessionForConv(convId: string, arr: ChatMessage[]): void;
  persistSessionIfEnabled(): void;
  newConvId(): string;
  isConvId(id: string): boolean;
  loadActiveConvRaw(): string;
  setActiveConvId(id: string): void;
  loadConvMeta(): Record<string, unknown>;
  saveConvMeta(meta: Record<string, Record<string, unknown>>): void;
  touchConv(convId: string, patch: Record<string, unknown>): void;
  setConvCharId(convId: string, characterId: unknown): void;
  ensureDefaultConv(): string;
  dedupeDefaultConvs(): void;
  activeConvId(): string;
  currentSlotKey(): string;
  applyConvChar(convId: string): void;
  activeCardId(): unknown;
  buildConversationList(input: Record<string, unknown>): unknown;
  setupScrollHide(): void;
  setupTopbarOverflow(): void;
  pacingEnabled(): boolean;
  pacingBaseDelay(): number;
  groupOnlineMode(): string;
  showTyping(label: string): void;
  hideTyping(): void;
  queueSend(): unknown;
  fireReply(targets: unknown): unknown;
  composer: import("./deps").ComposerSvc;
  updateSendBtnState(): void;
  updateSpacer(): void;
  isNearBottom(): boolean;
  scrollToBottom(): void;
  realScrollToBottom(): void;
  makeRow(role: string, opts?: Record<string, unknown>): AppRow;
  clearUIRows(): void;
  renderSession(arr: unknown[]): void;
  takeAttachments(): { files?: unknown; images?: unknown; _memImages?: unknown[] };
  attCount(): number;
  clearPendingAttachments(): void;
  attHasAny(att: { files?: unknown[]; images?: unknown[] } | null): boolean;
  attMeta(att: unknown): Record<string, unknown>;
  attMaxChars(): number;
  attFileTokens(att: unknown): number;
  renderAttachmentsInto(bubble: HTMLElement, att: unknown): void;
  applyUserFold(bubble: HTMLElement): void;
  expandAttachmentMessages(msgs: unknown[]): Promise<ChatMessage[]>;
  setIcon(el: HTMLElement, name: string, label?: string): void;
  clearChoiceChips(): void;
  getSession(): ChatMessage[];
  setSession(next: ChatMessage[]): void;
  setSessionMessages(messages: unknown): Promise<boolean>;
  setPriorSummary(text: unknown): string;
  getContextInfo(): Record<string, unknown> | null;
  getRoleContextCount(card: { id?: unknown } | string | null): number | null;
  toastMsg(msg: string, ms?: number): void;
  compactGateSnapshot(sessionArr: unknown[]): CompactGate;
  retryPolicySnapshot(): RetryPolicy;
}

interface IconTable {
  [key: string]: () => DocumentFragment;
}

const ICONS: IconTable = {
  modeFree: () => domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6"/></svg>'),
  modeFast: () => domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 14h9l-1 8 10-12h-9z"/></svg>'),
  personaBuiltin: () => domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4.5h16v6.5a8 8 0 0 1-16 0z"/><path d="M9 8.5v.01M15 8.5v.01"/><path d="M9.2 12.6c.9.8 4.7.8 5.6 0"/></svg>'),
  personaCustom: () => domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l4-1 9.6-9.6a2 2 0 0 0-2.8-2.8L5.4 16z"/><path d="M13.5 6.3l4.2 4.2"/></svg>'),
  modeWork: () => domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h7M15 17h5"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="13" cy="17" r="2"/></svg>'),
  modeRp: () => domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5h16v7a6.5 6.5 0 0 1-6.5 6.5h-3A6.5 6.5 0 0 1 4 13.5z"/><path d="M9 10.5h.01M15 10.5h.01"/><path d="M9.5 14.2c1 .9 4 .9 5 0"/></svg>'),
};

/**
 * Mount the core shell. Order matters: context → lifecycle → session store (its boot runs on a
 * microtask) → conv registry → mobile shell → pacing → composer → message list. The late slots are
 * only dereferenced inside callbacks, never during this mount.
 */
export function mountCore(deps: AppDeps, state: AppState, late: CoreLate): CoreApi {
  const stripJailbreakPrefix = (text: string) => deps.services.textFormat.stripJailbreakPrefix(text);
  const stripThinkBlocks = (text: string) => deps.services.textFormat.stripThinkBlocks(text);
  const stripPhotoSignalLive = (text: string) => deps.services.textFormat.stripPhotoSignalLive(text);
  const stripResidualMarkup = (text: string) => deps.services.textFormat.stripResidualMarkup(text);
  const isJailbreakStripOn = () => deps.services.textFormat.isJailbreakStripOn();
  const renderMarkdownSafe = (text: string) => deps.services.markdown.safe(text);
  const getThinkDisplay = () => deps.services.reasoning.getThinkDisplay();
  const applyThinkDisplay = (el: ReasoningEl | null | undefined) => deps.services.reasoning.applyThinkDisplay(el);
  const extractThinkText = (text: string) => deps.services.reasoning.extractThinkText(text);
  const buildReasoningArchive = (nativeReasoning: unknown, inlineThink: unknown, jailbreakThink: unknown) =>
    deps.services.reasoning.buildReasoningArchive(nativeReasoning, inlineThink, jailbreakThink);
  const reasoningDelta = (delta: unknown) => deps.services.reasoning.reasoningDelta(delta);

  const context = deps.services.context.create({
    getActiveConvId: () => activeConvId(),
    getSession: () => state.session,
  });
  const currentScopeKey = () => context.currentScopeKey();
  const scopeTag = <T extends ChatMessage>(obj: T) => context.scopeTag(obj);
  const scopeLabel = (scope: string) => context.scopeLabel(scope);
  const selectSpeakerView = (msgs: ChatMessage[], opts?: Record<string, unknown>) => context.selectSpeakerView(msgs, opts);
  const sanitizeToolProtocol = (msgs: ChatMessage[], opts?: Record<string, unknown>) => context.sanitizeToolProtocol(msgs, opts);
  const estimateTokens = (text: string) => context.estimateTokens(text);
  const toRenderableMessages = (arr: ChatMessage[]) => context.toRenderableMessages(arr);

  const convLifecycle = deps.services.convLifecycle.create({
    getSession: () => state.session,
    setSession: (value: ChatMessage[]) => { state.session = value; },
    historyEnabled: () => state.historyEnabled,
    deviceId: () => late.turn.getDeviceId(),
    activeConvId: () => activeConvId(),
    setActiveConvId: (id: string) => setActiveConvId(id),
    isConvId: (id: string) => isConvId(id),
    newConvId: () => newConvId(),
    ensureDefaultConv: () => ensureDefaultConv(),
    loadActiveConvRaw: () => loadActiveConvRaw(),
    currentSlotKey: () => currentSlotKey(),
    touchConv: (convId: string, patch: Record<string, unknown>) => touchConv(convId, patch),
    activeCardId: () => activeCardId(),
    loadConvMeta: () => loadConvMeta(),
    saveConvMeta: (meta: Record<string, Record<string, unknown>>) => saveConvMeta(meta),
    loadAllSessions: () => loadAllSessions(),
    writeSessionBlob: (json: string) => { sessionStore.writeSessionBlob(json); },
    removeSessionBlob: () => { sessionStore.removeSessionBlob(); },
    writeChatTombstone: (key: string) => writeChatTombstone(key),
    bumpSlotMeta: (key: string) => bumpSlotMeta(key),
    buildConversationList: (input: Record<string, unknown>) => convStore.buildConversationList(input),
    recordConv: (convId: string, patch: unknown, kind: string) => {
      try {
        const svc = deps.services.chatRealtime;
        if (svc && typeof svc.recordConv === "function") svc.recordConv(convId, patch, kind);
      } catch (e) { swallow("chat.app.core", e); }
    },
    ensureMessageIds: (arr: ChatMessage[], convId: string) => {
      try { return deps.services.chatEvents.ensureMessageIds(arr, convId, late.turn.getDeviceId()); } catch (e) { return arr; }
    },
    listAllCards: () => {
      try {
        const svc = deps.services.character;
        return svc && svc.listAllCards ? (svc.listAllCards() || []) : [];
      } catch (e) { return []; }
    },
    agentWorkspaceRemove: (convId: string) => {
      try { deps.services.agentWorkspace.removeByConv(convId); } catch (e) { swallow("chat.app.core", e); }
    },
    getTurn: (id: string) => late.turn.getTurn(id),
    discardTurn: (convId: string) => late.turn.discardTurn(convId),
    hasActiveTurn: (id: string) => late.turn.hasActiveTurn(id),
    isConvSending: (id: string) => late.turn.isConvSending(id),
    interruptConv: (id: string) => late.turn.interruptConv(id),
    syncActiveTurnGlobals: () => late.turn.syncActiveTurnGlobals(),
    toRenderableMessages: (arr: ChatMessage[]) => context.toRenderableMessages(arr),
    renderSession: (arr: unknown[]) => messageList.renderSession(arr),
    clearUIRows: () => messageList.clearUIRows(),
    clearPendingAttachments: () => clearPendingAttachments(),
    clearChoiceChips: () => clearChoiceChips(),
    applyConvChar: (id: string) => applyConvChar(id),
    appModeApplyConv: (id: string) => late.ui.appModeApplyConv(id),
    renderSummaryChip: () => late.ui.renderSummaryChip(),
    restoreSummary: (id: string) => { state.priorSummary = deps.services.convSummary.load(id); },
    removeSummary: (id: string) => { deps.services.convSummary.remove(id); },
    removeColdSession: (id: string) => {
      try { deps.services.sessionEvents.removeConv(id); } catch (e) { swallow("chat.app.core", e); }
    },
    updateSpacer: () => updateSpacer(),
    scrollToBottom: () => scrollToBottom(),
    navHideReset: () => { if (deps.services.navHideReset) deps.services.navHideReset(); },
    makeRow: (role: string) => makeRow(role),
    setStreamingUI: (rowEl: unknown, streaming: boolean) => late.turn.setStreamingUI(rowEl, streaming),
    agentStepsAvailable: () => !!(deps.services.agentSteps && deps.services.agentSteps.mountLive && deps.services.agentSteps.replay),
    agentStepsMountLive: (bubble: HTMLElement) => deps.services.agentSteps.mountLive(bubble),
    agentStepsReplay: (ui: unknown, rounds: unknown) => deps.services.agentSteps.replay(ui, rounds),
    cleanPartialText: (txt: string) => stripResidualMarkup(stripJailbreakPrefix(stripThinkBlocks(txt))),
    t: (key: string, params?: Record<string, unknown>) => deps.services.t(key, params),
    getThinkDisplay: () => getThinkDisplay(),
    setTimer: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearTimer: (id: number) => clearInterval(id),
  });
  const memSlots = convLifecycle.memSlots;
  const applyRemoteChat = (convId: string) => convLifecycle.applyRemoteChat(convId);
  const handleRemoteConvDeleted = (convId: string) => convLifecycle.handleRemoteConvDeleted(convId);
  const restoreSessionIfEnabled = () => convLifecycle.restoreSessionIfEnabled();
  const listConversations = () => convLifecycle.listConversations();
  const switchConversation = (convId: string) => convLifecycle.switchConversation(convId);
  const createConversation = (name: string) => convLifecycle.createConversation(name);
  const renameConversation = (convId: string, name: string) => convLifecycle.renameConversation(convId, name);
  const deleteConversation = (convId: string) => convLifecycle.deleteConversation(convId);

  const sessionStore = deps.services.sessionStore.create({
    getDeviceId: () => late.turn.getDeviceId(),
    getHistoryEnabled: () => state.historyEnabled,
    getMemSlots: () => memSlots,
    getSession: () => state.session,
    currentSlotKey: () => currentSlotKey(),
    touchConv: (convId: string, patch: Record<string, unknown>) => touchConv(convId, patch),
    isConvId: (id: string) => isConvId(id),
    getConvMeta: () => loadConvMeta(),
    saveConvMeta: (meta: Record<string, Record<string, unknown>>) => saveConvMeta(meta),
    ensureMessageIds: (arr: ChatMessage[], convId: string, dev: string) => {
      try { return deps.services.chatEvents.ensureMessageIds(arr, convId, dev); } catch (e) { return arr; }
    },
    getChatSlotMeta: () => {
      try {
        const svc = deps.services.sync;
        return (svc && svc.getChatSlotMeta) ? svc.getChatSlotMeta() : {};
      } catch (e) { return {}; }
    },
    recordLocal: (convId: string, prev: unknown, next: unknown) => {
      try {
        const svc = deps.services.chatRealtime;
        if (svc && svc.recordLocal) svc.recordLocal(convId, prev, next);
      } catch (e) { swallow("chat.app.core", e); }
    },
    cold: () => {
      try {
        const svc = deps.services.sessionEvents;
        return svc && typeof svc.coldPort === "function" ? svc.coldPort() : null;
      } catch (e) { return null; }
    },
    onHydrated: (convId: string) => {
      try {
        if (convId === activeConvId() && !late.turn.hasActiveTurn(convId) && state.historyEnabled) restoreSessionIfEnabled();
      } catch (e) { swallow("chat.app.core", e); }
    },
    warn: (message: string, error: unknown) => { try { console.warn(message, error); } catch (e) { swallow("chat.app.core", e); } },
  });
  const LS_CHAT_SESSION = sessionStore.LS_CHAT_SESSION;
  const loadAllSessions = () => sessionStore.loadAllSessions();
  const saveAllSessions = (all: Record<string, unknown>) => sessionStore.saveAllSessions(all);
  const bumpSlotMeta = (key: string) => sessionStore.bumpSlotMeta(key);
  const writeChatTombstone = (key: string) => sessionStore.writeChatTombstone(key);
  const purgeLegacyConvs = () => sessionStore.purgeLegacyConvs();
  const persistSessionForConv = (convId: string, arr: ChatMessage[]) => sessionStore.persistSessionForConv(convId, arr);
  const persistSessionIfEnabled = () => sessionStore.persistSessionIfEnabled();
  try {
    Promise.resolve(deps.services.convSummary.hydrate()).then(function (res) {
      try {
        if (res && res.merged) {
          state.priorSummary = deps.services.convSummary.load(activeConvId());
          late.ui.renderSummaryChip();
        }
      } catch (e) { swallow("chat.app.core", e); }
    }).catch(function () {});
  } catch (e) { swallow("chat.app.core", e); }

  const convStore = deps.services.convStore.create({
    getDeviceId: () => late.turn.getDeviceId(),
    getAllSessions: () => loadAllSessions(),
    saveAllSessions: (all: Record<string, unknown>) => { sessionStore.saveAllSessions(all); },
    getMemSlots: () => memSlots,
    writeChatTombstone: (key: string) => writeChatTombstone(key),
    getActiveCard: () => (deps.services.character ? deps.services.character.getActiveCard() : null),
    setActiveCardId: (id: string) => {
      try { if (deps.services.character && deps.services.character.setActiveId) deps.services.character.setActiveId(id); } catch (e) { swallow("chat.app.core", e); }
    },
    toast: (message: unknown, ms: number) => { try { toastMsg(message, ms); } catch (e) { swallow("chat.app.core", e); } },
    recordMeta: (convId: string, patch: Record<string, unknown>, kind: string) => {
      try {
        const svc = deps.services.chatRealtime;
        if (svc && svc.recordConv) svc.recordConv(convId, patch, kind);
      } catch (e) { swallow("chat.app.core", e); }
    },
  });
  const newConvId = () => convStore.newConvId();
  const isConvId = (id: string) => convStore.isConvId(id);
  const loadActiveConvRaw = () => convStore.loadActiveConvRaw();
  const setActiveConvId = (id: string) => convStore.setActiveConvId(id);
  const loadConvMeta = () => convStore.loadConvMeta();
  const saveConvMeta = (meta: Record<string, Record<string, unknown>>) => convStore.saveConvMeta(meta);
  const touchConv = (convId: string, patch: Record<string, unknown>) => convStore.touchConv(convId, patch);
  const setConvCharId = (convId: string, characterId: unknown) => convStore.setConvCharId(convId, characterId);
  const ensureDefaultConv = () => convStore.ensureDefaultConv();
  const dedupeDefaultConvs = () => convStore.dedupeDefaultConvs();
  const activeConvId = () => convStore.activeConvId();
  const currentSlotKey = () => convStore.currentSlotKey();
  const applyConvChar = (convId: string) => convStore.applyConvChar(convId);
  const activeCardId = () => convStore.activeCardId();

  // Boot after the conversation registry exists: the store deliberately does not import the chat
  // engine, so the on-screen id is passed in. It still starts before `init()` restores the hot
  // window — the microtask runs once this mount returns, and hydrate's first lane is the active
  // conversation, so its cold history lands as soon as the network answers.
  try {
    Promise.resolve().then(function () {
      return sessionStore.boot({ activeConvId: activeConvId() });
    }).catch(function (e) {
      try { console.warn("[session] 启动水合失败（热窗口仍可用）", e); } catch (e) { swallow("chat.app.core", e); }
    });
  } catch (e) { swallow("chat.app.core", e); }

  const mobileShell = deps.services.mobileShell.create({ getHistory: () => deps.dom.historyWrap });
  const setupScrollHide = () => mobileShell.setupScrollHide();
  const setupTopbarOverflow = () => mobileShell.setupTopbarOverflow();

  // The pacing queue clears the box itself; the composer instance is built a few lines later, so
  // the callback is bound after creation instead of closing over a TDZ variable.
  let noteComposerSend = () => {};
  const pacing = deps.services.pacing.create({
    getInput: () => deps.dom.inputEl,
    attCount: () => attCount(),
    pushUser: (text: string) => late.relay.pushUserMessageOnly(text),
    afterQueue: () => {
      deps.dom.inputEl.value = "";
      deps.dom.inputEl.style.height = "auto";
      updateSpacer();
      scrollToBottom();
      noteComposerSend();
    },
    isGroupChatActive: () => late.relay.isGroupChatActive(),
    parseAtMentions: (text: string) => late.relay.parseAtMentions(text),
    getActiveCard: () => (deps.services.character ? deps.services.character.getActiveCard() : null),
    isConvBusy: (convId: string) => late.turn.isConvSending(convId),
    activeConvId: () => activeConvId(),
    sendOne: (opts: Record<string, unknown>) => late.send.sendOne(opts),
    runAutoRelay: (reply: unknown, speaker: unknown) => late.relay.runAutoRelay(reply, speaker),
    getChat: () => deps.dom.chatEl,
    getSpacer: () => deps.dom.spacerEl,
    isNearBottom: () => isNearBottom(),
    scrollToBottom: () => scrollToBottom(),
  });
  const pacingEnabled = () => pacing.pacingEnabled();
  const pacingBaseDelay = () => pacing.pacingBaseDelay();
  const groupOnlineMode = () => pacing.groupOnlineMode();
  const showTyping = (label: string) => pacing.showTyping(label);
  const hideTyping = () => pacing.hideTyping();
  const queueSend = () => pacing.queueSend();
  const fireReply = (targets: unknown) => pacing.fireReply(targets);

  const composer = deps.services.composer.create({
    getInput: () => deps.dom.inputEl,
    getComposer: () => deps.dom.composerEl,
    getSendBtn: () => deps.dom.sendBtn,
    sendIconHtml: deps.dom.sendBtnIconHtml,
    stopIconHtml: deps.dom.stopBtnIconHtml,
    isAgentRunning: () => {
      const turn = late.turn.activeTurn();
      return !!(turn && turn.kind === "agent" && turn.running && !turn.stopping);
    },
    onLayoutChange: () => {
      const stick = isNearBottom();
      updateSpacer();
      if (stick) scrollToBottom();
    },
    isGroupChatActive: () => late.relay.isGroupChatActive(),
    getSceneCards: () => { try { return deps.services.multi ? deps.services.multi.getSceneCards() : []; } catch (e) { return []; } },
  });
  const updateSendBtnState = () => composer.updateSendBtnState();
  noteComposerSend = () => {
    try { composer.noteSendCommitted(); } catch (e) { swallow("chat.app.core", e); }
  };

  const messageList = deps.services.messageList.create({
    getComposer: () => deps.dom.composerEl,
    getSpacer: () => deps.dom.spacerEl,
    getHistory: () => deps.dom.historyWrap,
    getChat: () => deps.dom.chatEl,
    renderMarkdown: (text: string) => renderMarkdownSafe(text),
    renderAttachments: (bubble: HTMLElement, att: unknown) => renderAttachmentsInto(bubble, att),
    applyUserFold: (bubble: HTMLElement) => applyUserFold(bubble),
    estimateTokens: (text: string) => estimateTokens(text),
    attFileTokens: (att: unknown) => attFileTokens(att),
    applyThinkDisplay: (el: ReasoningEl | null | undefined) => applyThinkDisplay(el),
    resetTotals: () => { state.totalInEstimate = 0; state.totalOutEstimate = 0; },
    addInEstimate: (n: number) => (state.totalInEstimate += n),
    addOutEstimate: (n: number) => (state.totalOutEstimate += n),
  });
  const updateSpacer = () => messageList.updateSpacer();
  const isNearBottom = () => messageList.isNearBottom();
  const scrollToBottom = () => messageList.scrollToBottom();
  const realScrollToBottom = () => messageList.scrollToBottom();
  const makeRow = (role: string, opts?: Record<string, unknown>) => messageList.makeRow(role, opts);
  const clearUIRows = () => messageList.clearUIRows();
  const renderSession = (arr: unknown[]) => messageList.renderSession(arr);

  const takeAttachments = () => {
    try { return deps.services.attach.takePending(); } catch (_) { return { files: undefined, images: undefined, _memImages: [] }; }
  };
  const attCount = () => { try { return deps.services.attach.count(); } catch (_) { return 0; } };
  const clearPendingAttachments = () => { try { deps.services.attach.clear(); } catch (e) { swallow("chat.app.core", e); } };
  const attHasAny = (att: { files?: unknown[]; images?: unknown[] } | null) => {
    try { return deps.services.attach.attHasAny(att); } catch (_) {
      return !!(att && ((att.files && att.files.length) || (att.images && att.images.length)));
    }
  };
  const attMeta = (att: unknown) => { try { return deps.services.attach.attMeta(att); } catch (_) { return {}; } };
  const attMaxChars = () => { try { return deps.services.attach.attMaxChars(); } catch (_) { return 100000; } };
  const attFileTokens = (att: unknown) => {
    try { return deps.services.attach.attFileTokens(att, estimateTokens); } catch (_) { return 0; }
  };
  const renderAttachmentsInto = (bubble: HTMLElement, att: unknown) => {
    try { deps.services.attach.renderAttachmentsInto(bubble, att); } catch (e) { swallow("chat.app.core", e); }
  };
  const applyUserFold = (bubble: HTMLElement) => {
    try { deps.services.attach.applyUserFold(bubble); } catch (e) { swallow("chat.app.core", e); }
  };
  const expandAttachmentMessages = (msgs: unknown[]) => deps.services.attach.expandAttachmentMessages(msgs);

  const setIcon = (el: HTMLElement, name: string, label?: string) => {
    if (!el) return;
    const icon = ICONS[name];
    const frag = domSvc.frag();
    if (icon) frag.appendChild(icon());
    if (label) frag.appendChild(domSvc.el("span", { class: "btn-text" }, label));
    domSvc.setHtml(el, frag);
  };

  function toastMsg(msg: unknown, ms?: number) {
    try {
      const svc = deps.services.feedback;
      if (svc && typeof svc.toast === "function") svc.toast(msg, ms || 2000);
    } catch (e) { swallow("chat.app.core", e); }
  }

  function clearChoiceChips() {
    try {
      const svc = deps.services.choices;
      if (svc && svc.clearChoices) svc.clearChoices();
    } catch (e) { swallow("chat.app.core", e); }
  }

  async function setSessionMessages(messages: unknown) {
    try {
      const plan = restoreSessionPlan(messages, late.turn.hasActiveTurn(activeConvId()), context.toRenderableMessages);
      if (!plan.ok) return false;
      const convId = activeConvId();
      const next = plan.messages;
      state.session = next;
      try { memSlots[convId] = next.slice(); } catch (e) { swallow("chat.app.core", e); }
      messageList.renderSession(next);
      persistSessionIfEnabled();
      late.ui.renderSummaryChip();
      updateSpacer();
      scrollToBottom();
      try {
        const svc = deps.services.sessionEvents;
        if (svc && typeof svc.truncateToMessages === "function") {
          // Boundary from the payload as captured (ids included), not from the renderable copy:
          // `toRenderableMessages` drops ids, and a replay-derived boundary would then miss the
          // projection. The keeper set decides what stays; the event log follows it.
          const res = await svc.truncateToMessages(convId, messages, "checkpoint");
          if (res && res.ok === false) {
            try { console.warn("[session] 回滚事件未写入真源（刷新后可能复现旧消息）", res.error); } catch (e) { swallow("chat.app.core", e); }
          }
        }
      } catch (e) {
        try { console.warn("[session] 回滚事件失败（刷新后可能复现旧消息）", e); } catch (e) { swallow("chat.app.core", e); }
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function setPriorSummary(text: unknown) {
    state.priorSummary = normalizePriorSummary(text);
    deps.services.convSummary.save(activeConvId(), state.priorSummary);
    try { late.ui.renderSummaryChip(); } catch (e) { swallow("chat.app.core", e); }
    return state.priorSummary;
  }

  function compactGateSnapshot(sessionArr: unknown[]) {
    const gate: CompactGate = { enabled: true, historyEnabled: true, sessionLength: 0, endsInToolExchange: false };
    try { gate.enabled = !!context.compactConfig().enabled; } catch (e) { swallow("chat.app.core", e); }
    try { gate.historyEnabled = !!state.historyEnabled; } catch (e) { swallow("chat.app.core", e); }
    gate.sessionLength = Array.isArray(sessionArr) ? sessionArr.length : 0;
    try {
      const probe = deps.services.endsInToolExchange;
      gate.endsInToolExchange = !!(probe && probe(sessionArr));
    } catch (e) { swallow("chat.app.core", e); }
    return gate;
  }

  function retryPolicySnapshot() {
    try {
      const cfg = deps.services.retry.cfg;
      return { max: cfg.RETRY_MAX, idleMs: cfg.IDLE_MS, emptyStreakMax: cfg.EMPTY_STREAK_MAX };
    } catch (e) {
      return { max: 0, idleMs: 0, emptyStreakMax: 0 };
    }
  }

  function getContextInfo() {
    try {
      const scope = currentScopeKey();
      const svc = deps.services.character;
      const card = (svc && svc.getActiveCard) ? svc.getActiveCard() : null;
      const included = selectSpeakerView(state.session, { scope, card }).length;
      return { scope, label: scopeLabel(scope), total: state.session.length, included, speaker: card ? card.name : "" };
    } catch (e) { return null; }
  }

  function getRoleContextCount(card: { id?: unknown } | string | null) {
    try {
      const id = typeof card === "string" ? card : (card && card.id);
      if (!id) return null;
      const obj = (typeof card === "object" ? card : null);
      return selectSpeakerView(state.session, { scope: "char:" + String(id), card: obj }).length;
    } catch (e) { return null; }
  }

  return {
    // Cross-conversation tools need to ask "is that other conversation still running?".
    isConvSending: (convId: string) => late.turn.isConvSending(convId),
    interruptConv: (convId: string) => late.turn.interruptConv(convId),
    isJailbreakStripOn,
    stripJailbreakPrefix,
    stripThinkBlocks,
    stripPhotoSignalLive,
    stripResidualMarkup,
    renderMarkdownSafe,
    getThinkDisplay,
    applyThinkDisplay,
    extractThinkText,
    buildReasoningArchive,
    reasoningDelta,
    context,
    currentScopeKey,
    scopeTag,
    scopeLabel,
    selectSpeakerView,
    sanitizeToolProtocol,
    estimateTokens,
    toRenderableMessages,
    memSlots,
    applyRemoteChat,
    handleRemoteConvDeleted,
    restoreSessionIfEnabled,
    listConversations,
    switchConversation,
    createConversation,
    renameConversation,
    deleteConversation,
    LS_CHAT_SESSION,
    LS_CONV_META: convStore.LS_CONV_META,
    LS_CONV_ACTIVE: convStore.LS_CONV_ACTIVE,
    sessionStore,
    convStore,
    loadAllSessions,
    saveAllSessions,
    bumpSlotMeta,
    writeChatTombstone,
    purgeLegacyConvs,
    persistSessionForConv,
    persistSessionIfEnabled,
    newConvId,
    isConvId,
    loadActiveConvRaw,
    setActiveConvId,
    loadConvMeta,
    saveConvMeta,
    touchConv,
    setConvCharId,
    ensureDefaultConv,
    dedupeDefaultConvs,
    activeConvId,
    currentSlotKey,
    applyConvChar,
    activeCardId,
    buildConversationList: (input: Record<string, unknown>) => convStore.buildConversationList(input),
    setupScrollHide,
    setupTopbarOverflow,
    pacingEnabled,
    pacingBaseDelay,
    groupOnlineMode,
    showTyping,
    hideTyping,
    queueSend,
    fireReply,
    composer,
    updateSendBtnState,
    updateSpacer,
    isNearBottom,
    scrollToBottom,
    realScrollToBottom,
    makeRow,
    clearUIRows,
    renderSession,
    takeAttachments,
    attCount,
    clearPendingAttachments,
    attHasAny,
    attMeta,
    attMaxChars,
    attFileTokens,
    renderAttachmentsInto,
    applyUserFold,
    expandAttachmentMessages,
    setIcon,
    clearChoiceChips,
    getSession: () => state.session,
    setSession: (next: ChatMessage[]) => { state.session = next; },
    setSessionMessages,
    setPriorSummary,
    getContextInfo,
    getRoleContextCount,
    toastMsg,
    compactGateSnapshot,
    retryPolicySnapshot,
  };
}
