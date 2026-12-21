/**
 * UI shell of the chat engine: the model picker, the work/roleplay mode, thinking level, the
 * summary chip, the history/prompt controls and the debug entry points external modules call.
 *
 * This factory is also where the switches are loaded. Their order matters because later mounts
 * read them (the mode is read by the cost ledger, the persona switch by request assembly); the
 * loads stay in the same sequence as the old fragments.
 *
 * @module services/chat/app/ui
 */
import type { AppDeps, AppRow } from "./deps";
import type { AppState } from "./state";
import type { CoreApi } from "./core";
import type { TurnApi } from "./turn";
import type { ChatMessage } from "../context";
import type { Turn } from "../../agent/turn-runtime";
import type { PermissionFn, WorkMode } from "../../agent/registry";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


export interface UiApi {
  sessionTruncateTo(n: number): void;
  sessionDeleteAt(start: number, count: number): void;
  updateSendBtnState(): void;
  resetSending(): void;
  stopCurrent(): void;
  agentPushImage(dataUrl: string, meta: Record<string, unknown>, ctx: unknown): boolean;
  pcAppendImage(meta: Record<string, unknown>, ctx: unknown): boolean;
  renderSummaryChip(): void;
  refreshCachedFlags(): void;
  initModels(): void;
  fitModelSelectWidth(): void;
  applyMode(mode: string): void;
  appModeApplyConv(convId: string): void;
  isAgentModeOn(): boolean;
  getExtraSystemPrompts(mode: string, card: unknown): string;
  ambientDirectorPrompt(): string;
  applyAmbientTags(text: string): string;
  modelCatalog: ReturnType<typeof import("../../model-router/model-catalog").createModelCatalog>;
  promptProfile: ReturnType<typeof import("../../data/prompt-profile").createPromptProfile>;
  appMode: ReturnType<typeof import("../../conv/app-mode").createAppMode>;
  thinkControl: import("./deps").ThinkControlSvc;
  channelMode: import("./deps").ChannelModeSvc;
  getAgentWorkMode(): WorkMode;
  makeAgentPermission(mode: WorkMode, askBase: PermissionFn | null): PermissionFn;
  getAgentMaxRounds(): number;
  getAgentPlanDirective(): string;
  isPlaceholderModel(id: unknown): boolean;
  getRuntimeModels(mode: string): unknown[];
  runtimeDefaultModel(mode: string, models: unknown[]): string;
  autoFetchModelsForMode(mode: string): void;
  ensureUsableModelBeforeSend(mode: string, model: string, customProvider: unknown): boolean;
  activeProviderIdPayload(): unknown;
  formatChatErrorBody(text: string): string;
  looksLikeInvalidModel(status: number, text: string): boolean;
  attachModelReselectButton(row: AppRow): void;
  wireHistoryUI(): void;
  setupResizeObserver(): void;
  setupViewportListener(): void;
}

/** Narrow an unknown model record without asserting. */
function isRec(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function mountUi(deps: AppDeps, state: AppState, core: CoreApi, turn: TurnApi): UiApi {
  const LS_MODEL = "cfw_model";
  const LS_USE_BUILTIN = "cfw_use_builtin";
  const LS_PROMPT_ENABLED = "cfw_prompt_enabled";
  const LS_CUSTOM_PROMPT = "cfw_custom_prompt_v1";
  const LS_PROMPT_PRESETS = deps.services.systemPrompts.PROMPT_PRESETS_KEY;
  const LS_THINKING = "cfw_thinking";

  // ── switch loads (order is part of the contract: mode → persona → prompts → thinking) ──
  state.useBuiltin = (localStorage.getItem(LS_USE_BUILTIN) ?? "1") === "1";
  state.historyEnabled = true;
  state.promptEnabled = (localStorage.getItem(LS_PROMPT_ENABLED) ?? "1") === "1";
  state.thinkingOn = (localStorage.getItem(LS_THINKING) ?? "0") === "1";
  try { deps.services.convSummary.migrate(core.activeConvId()); } catch (e) { console.warn("summary legacy migration failed:", e); }
  state.priorSummary = deps.services.convSummary.load(core.activeConvId());

  const modelCatalog = deps.services.modelCatalog.create({
    getMode: () => state.currentMode,
    refreshModels: () => initModels(),
    toast: (msg: string, ms: number) => core.toastMsg(msg, ms),
    lsModelKey: LS_MODEL,
  });
  const isPlaceholderModel = (id: unknown) => modelCatalog.isPlaceholderModel(id);
  const getRuntimeModels = (mode: string) => modelCatalog.getRuntimeModels(mode);
  const runtimeDefaultModel = (mode: string, models: unknown[]) => modelCatalog.runtimeDefaultModel(mode, models);
  const autoFetchModelsForMode = (mode: string) => modelCatalog.autoFetchModelsForMode(mode);
  const ensureUsableModelBeforeSend = (mode: string, model: string, customProvider: unknown) =>
    modelCatalog.ensureUsableModelBeforeSend(mode, model, customProvider);
  const activeProviderIdPayload = () => modelCatalog.activeProviderIdPayload();
  const formatChatErrorBody = (text: string) => modelCatalog.formatChatErrorBody(text);
  const looksLikeInvalidModel = (status: number, text: string) => modelCatalog.looksLikeInvalidModel(status, text);
  const attachModelReselectButton = (row: AppRow) => modelCatalog.attachModelReselectButton(row);

  function renderSummaryChip() {
    let chip = document.getElementById("summaryChip");
    const hidden = localStorage.getItem("cfw_summary_chip_hidden_v1") === "1";
    // The summary rides the history switch: history off means no display, no injection, no generation.
    if (!state.historyEnabled || !state.priorSummary || hidden) {
      if (chip && chip.parentNode) chip.parentNode.removeChild(chip);
      return;
    }
    if (!chip) {
      chip = document.createElement("div");
      chip.id = "summaryChip";
      chip.className = "summary-chip";
      deps.dom.chatEl.insertBefore(chip, deps.dom.chatEl.firstChild);
    }
    const theme = deps.services.theme;
    const isLight = (theme && typeof theme.is === "function") ? theme.is("light") : (localStorage.getItem("my-theme") === "light");
    chip.style.cssText = "margin:8px auto;padding:8px 12px;border-radius:8px;font-size:11px;line-height:1.5;max-width:80%;border:1px dashed " + (isLight ? "#bbb" : "#444") + ";background:" + (isLight ? "#f5f5f5" : "#1a1a1a") + ";color:" + (isLight ? "#666" : "#888") + ";display:flex;align-items:center;justify-content:space-between;gap:8px;";
    domSvc.clear(chip);
    const txt = document.createElement("span");
    txt.style.cssText = "flex:1;cursor:pointer;text-align:center;";
    txt.title = "点击查看完整剧情摘要";
    txt.textContent = `早期对话已压缩为剧情摘要（${state.priorSummary.length} 字），点击查看`;
    txt.onclick = () => deps.ui.alert("【先前剧情摘要】\n\n" + state.priorSummary);
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "✕";
    closeBtn.title = "隐藏提示(不删摘要数据,清除历史/生成新摘要时会重新显示)";
    closeBtn.style.cssText = "background:transparent;border:none;color:inherit;font-size:13px;line-height:1;cursor:pointer;padding:2px 6px;opacity:0.55;flex-shrink:0;";
    closeBtn.onmouseover = () => closeBtn.style.opacity = "1";
    closeBtn.onmouseout = () => closeBtn.style.opacity = "0.55";
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      localStorage.setItem("cfw_summary_chip_hidden_v1", "1");
      chip.remove();
    };
    chip.appendChild(txt);
    chip.appendChild(closeBtn);
  }
  turn.setSummaryChipRenderer(renderSummaryChip);

  const promptProfile = deps.services.promptProfile.create({
    isUseBuiltin: () => state.useBuiltin,
    setIcon: (el: HTMLElement, name: string, label: string) => core.setIcon(el, name, label),
  });

  const appMode = deps.services.appMode.create({
    storage: {
      getItem: (key: string) => { try { return localStorage.getItem(key); } catch (e) { return null; } },
      setItem: (key: string, value: string) => { try { localStorage.setItem(key, value); } catch (e) { swallow("chat.app.ui", e); } },
    },
    activeConvId: () => core.activeConvId(),
    touchConv: (id: string, patch: Record<string, unknown>) => core.touchConv(id, patch),
    loadConvMeta: () => core.loadConvMeta(),
    setIcon: (el: HTMLElement, name: string, label: string) => core.setIcon(el, name, label),
    emit: () => { try { deps.win.dispatchEvent(new CustomEvent("cfw:app-mode-changed")); } catch (e) { swallow("chat.app.ui", e); } },
    button: () => deps.dom.personaToggle,
  });

  const thinkControl = deps.services.thinkControl.create({
    getMode: () => state.currentMode,
    getModel: () => (deps.dom.modelSel && deps.dom.modelSel.value) || "",
    isThinkingOn: () => state.thinkingOn,
    setThinkingOn: (on: boolean) => { state.thinkingOn = !!on; },
    lsThinkingKey: LS_THINKING,
  });
  thinkControl.bind();

  const channelMode = deps.services.channelMode.create({
    getMode: () => state.currentMode,
    setMode: (mode: string) => { state.currentMode = mode; },
    lsModeKey: "cfw_mode",
    setIcon: (el: HTMLElement, name: string, label: string) => core.setIcon(el, name, label),
    refreshModels: () => initModels(),
    refreshCost: () => turn.updateCostDisplay(),
    refreshThink: () => thinkControl.updateThinkToggleUI(),
  });
  const applyMode = (mode: string) => channelMode.applyMode(mode);
  channelMode.bind();

  const getAgentWorkMode = () => deps.services.agentRegistry.getWorkMode();
  const makeAgentPermission = (mode: WorkMode, askBase: PermissionFn | null) => deps.services.agentRegistry.makePermission(mode, askBase || undefined);
  const AGENT_PLAN_DIRECTIVE = deps.services.agentRegistry.PLAN_DIRECTIVE;
  const getAgentMaxRounds = () => deps.services.agentRegistry.getMaxRounds();
  const getAgentPlanDirective = () => AGENT_PLAN_DIRECTIVE;

  function initModels() {
    const MODELS = getRuntimeModels(state.currentMode);
    const DEFAULT = runtimeDefaultModel(state.currentMode, MODELS);
    // Publish the pool the top bar just built. Settings → Agent's two model pickers (the studio
    // card and the character-card editor) read this instead of re-deriving the chain: one
    // authority means a picker can never offer a model the send path would refuse.
    try {
      const ids: string[] = [];
      for (const m of MODELS) {
        const id = isRec(m) ? String(m.id || "") : "";
        if (id && ids.indexOf(id) < 0) ids.push(id);
      }
      deps.contracts.publishModelPool(state.currentMode, ids);
    } catch (e) { /* a picker without a pool falls back to its inherit row */ }

    domSvc.clear(deps.dom.modelSel);
    if (!MODELS.length) {
      const opt = document.createElement("option");
      opt.value = state.currentMode === "fast" ? "__fast_placeholder__" : "__free_placeholder__";
      opt.textContent = state.currentMode === "fast" ? "快速模型，正在等待拉取" : "免费模型，正在等待拉取";
      deps.dom.modelSel.appendChild(opt);
      deps.dom.modelSel.value = opt.value;
      // Nothing cached: keep the historical retry-on-every-paint (a transient failure recovers
      // on the next switch) instead of the once-per-mode kick.
      setTimeout(function () { autoFetchModelsForMode(state.currentMode); }, 0);
      return;
    }
    const mkOpt = (m: unknown) => {
      const rec = isRec(m) ? m : {};
      const opt = document.createElement("option");
      opt.value = String(rec.id);
      opt.textContent = String(rec.label || rec.id);
      return opt;
    };
    const groups = deps.services.modelCatalog.groupModelsForSelect(MODELS);
    if (groups.length <= 1) {
      for (const m of MODELS) deps.dom.modelSel.appendChild(mkOpt(m));
    } else {
      for (const g of groups) {
        if (!g.vendor) { for (const m of g.models) deps.dom.modelSel.appendChild(mkOpt(m)); continue; }
        const og = document.createElement("optgroup");
        og.label = g.vendor;
        for (const m of g.models) og.appendChild(mkOpt(m));
        deps.dom.modelSel.appendChild(og);
      }
    }
    const saved = localStorage.getItem(LS_MODEL);
    const savedInList = saved && !isPlaceholderModel(saved) && MODELS.some((m) => isRec(m) && m.id === saved);
    deps.dom.modelSel.value = savedInList ? saved : DEFAULT;
    if ((!saved || isPlaceholderModel(saved)) && DEFAULT) localStorage.setItem(LS_MODEL, DEFAULT);
    // The list is on screen; refresh it once in the background (cache paint must not wait for it).
    // The once-per-mode policy belongs to the catalog that owns the cache, not to this shell.
    modelCatalog.kickModelRefresh(state.currentMode);
    fitModelSelectWidth();
  }

  function fitModelSelectWidth() {
    if (!deps.dom.modelSel) return;
    try {
      const desktop = deps.win.matchMedia("(min-width: 769px)").matches;
      if (!desktop) { deps.dom.modelSel.style.width = ""; return; }
      const opt = deps.dom.modelSel.selectedOptions && deps.dom.modelSel.selectedOptions[0];
      deps.dom.modelSel.style.width = "auto";
      if (!opt) return;
      const cs = getComputedStyle(deps.dom.modelSel);
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.font = (cs.fontWeight || "600") + " " + (cs.fontSize || "13px") + " " + (cs.fontFamily || "sans-serif");
      const textW = ctx.measureText(opt.textContent || "").width;
      const chrome = 44;
      const w = Math.max(130, Math.min(230, Math.ceil(textW + chrome)));
      deps.dom.modelSel.style.width = w + "px";
    } catch (e) { swallow("chat.app.ui", e); }
  }
  try {
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    deps.win.addEventListener("resize", function () {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(fitModelSelectWidth, 120);
    });
  } catch (e) { swallow("chat.app.ui", e); }

  deps.dom.modelSel.addEventListener("change", () => {
    localStorage.setItem(LS_MODEL, deps.dom.modelSel.value);
    try {
      const svc = deps.services.providers;
      if (svc) {
        const st = svc.read();
        if (st && st.activeId && String(st.activeId).indexOf("custom:") === 0 && svc.setSelectedModel) {
          svc.setSelectedModel(String(st.activeId), deps.dom.modelSel.value);
        }
      }
    } catch (e) { swallow("chat.app.ui", e); }
    thinkControl.updateThinkToggleUI();
    fitModelSelectWidth();
  });

  appMode.bind(deps.dom.personaToggle);
  try { appMode.applyConv(core.activeConvId()); } catch (e) { swallow("chat.app.ui", e); }

  function wireHistoryUI() {
    const clrBtn = document.getElementById("clearHistory");
    const prmEl = document.querySelector<HTMLInputElement>("#promptKeep");
    const custEl = document.querySelector<HTMLTextAreaElement>("#customPrompt");
    const saveBtn = document.getElementById("savePrompt");
    const clrPBtn = document.getElementById("clearPrompt");
    if (clrBtn) {
      clrBtn.addEventListener("click", () => {
        if (!deps.ui.confirm("确定清空【全部】会话？\n将删除本设备上所有会话的对话记录与剧情摘要,并同步删除云端备份。\n（只想丢开当前这条、重新开始,请用左栏「对话」里的「+ 新建」。）此操作不可撤销。")) return;
        try {
          const all = core.loadAllSessions();
          const metaKeys = Object.keys(core.loadConvMeta());
          const allIds = new Set([...Object.keys(all), ...metaKeys].filter(core.isConvId));
          for (const key of allIds) {
            core.writeChatTombstone(key);
            try {
              const svc = deps.services.chatRealtime;
              if (svc && typeof svc.recordConv === "function") svc.recordConv(key, null, "delete");
            } catch (e) { swallow("chat.app.ui", e); }
          }
        } catch (e) { swallow("chat.app.ui", e); }
        try { core.sessionStore.reset(); } catch (_r) { localStorage.removeItem(core.LS_CHAT_SESSION); }
        try { deps.services.sessionEvents.clearAll(); } catch (e) { swallow("chat.app.ui", e); }
        try { localStorage.removeItem(core.LS_CONV_META); } catch (e) { swallow("chat.app.ui", e); }
        try { localStorage.removeItem(core.LS_CONV_ACTIVE); } catch (e) { swallow("chat.app.ui", e); }
        try { deps.services.convSummary.clear(); } catch (e) { swallow("chat.app.ui", e); }
        localStorage.removeItem("cfw_summary_chip_hidden_v1");
        state.priorSummary = "";
        for (const t of turn.turns.values()) {
          t.deleted = true;
          t.discard = true;
          t.running = false;
          try { t.controller.abort(); } catch (e) { swallow("chat.app.ui", e); }
          if (t.uiTimer) { try { clearInterval(t.uiTimer); } catch (e) { swallow("chat.app.ui", e); } t.uiTimer = null; }
          t.uiRow = null;
        }
        turn.turns.clear();
        state.session = [];
        turn.syncActiveTurnGlobals();
        core.clearUIRows();
        core.clearPendingAttachments();
        core.clearChoiceChips();
        try { deps.services.agentWorkspace.clearAll(); } catch (e) { swallow("chat.app.ui", e); }
        renderSummaryChip();
        core.updateSpacer();
        core.scrollToBottom();
      });
    }
    if (prmEl) {
      prmEl.checked = state.promptEnabled;
      prmEl.addEventListener("change", () => {
        state.promptEnabled = !!prmEl.checked;
        localStorage.setItem(LS_PROMPT_ENABLED, state.promptEnabled ? "1" : "0");
        if (!state.promptEnabled) localStorage.removeItem(LS_CUSTOM_PROMPT);
      });
    }
    if (saveBtn) {
      saveBtn.addEventListener("click", () => {
        const val = (custEl && custEl.value) || "";
        if (state.promptEnabled) localStorage.setItem(LS_CUSTOM_PROMPT, val);
        else localStorage.removeItem(LS_CUSTOM_PROMPT);
        if (deps.dom.settingsMask) deps.dom.settingsMask.style.display = "none";
      });
    }
    if (clrPBtn) {
      clrPBtn.addEventListener("click", () => {
        if (!deps.ui.confirm("确定清除网页自定义人物模板？")) return;
        localStorage.removeItem(LS_CUSTOM_PROMPT);
        if (custEl) custEl.value = "";
      });
    }
  }
  document.addEventListener("DOMContentLoaded", () => setTimeout(wireHistoryUI, 0));

  core.composer.wireInput();
  core.composer.setupWindowResize();

  function getExtraSystemPrompts(mode: string, card: unknown) {
    try {
      const raw = localStorage.getItem(LS_PROMPT_PRESETS);
      const cap = promptProfile.charCap(card);
      const presetIds = cap && Array.isArray(cap.presetIds) ? cap.presetIds : null;
      return deps.services.systemPrompts.buildExtra(raw, mode, presetIds);
    } catch (e) { return ""; }
  }

  function ambientDirectorPrompt() {
    try {
      const ambient = deps.services.ambientTags;
      return (ambient && typeof ambient.directorPrompt === "function")
        ? "\n\n" + ambient.directorPrompt()
        : "";
    } catch (e) { return ""; }
  }
  function applyAmbientTags(text: string) {
    try {
      const ambient = deps.services.ambientTags;
      if (!ambient || typeof ambient.apply !== "function") return text;
      const r = ambient.apply(text);
      return (r && typeof r.clean === "string") ? r.clean : text;
    } catch (e) { return text; }
  }

  function isAgentModeOn() {
    return deps.services.systemPrompts.agentModeOn(
      localStorage.getItem("cfw_agent_mode_v1"),
      !!(deps.services.agentKernel && deps.services.ownChatTools),
    );
  }

  function refreshCachedFlags() {
    try { state.useBuiltin = (localStorage.getItem(LS_USE_BUILTIN) ?? "1") === "1"; } catch (e) { swallow("chat.app.ui", e); }
    try { state.promptEnabled = (localStorage.getItem(LS_PROMPT_ENABLED) ?? "1") === "1"; } catch (e) { swallow("chat.app.ui", e); }
    try { state.thinkingOn = (localStorage.getItem(LS_THINKING) ?? "0") === "1"; } catch (e) { swallow("chat.app.ui", e); }
    try { thinkControl.updateThinkToggleUI(); } catch (e) { swallow("chat.app.ui", e); }
    try { appMode.paint(); } catch (e) { swallow("chat.app.ui", e); }
    try {
      const el = document.querySelector<HTMLInputElement>("#promptKeep");
      if (el) el.checked = state.promptEnabled;
    } catch (e) { swallow("chat.app.ui", e); }
  }
  deps.win.addEventListener("cfw:external-settings", refreshCachedFlags);

  function sessionTruncateTo(n: number) {
    if (n >= 0 && n <= state.session.length) {
      state.session.splice(n);
      core.persistSessionIfEnabled();
    }
  }
  function sessionDeleteAt(start: number, count: number) {
    if (start >= 0 && start < state.session.length) {
      state.session.splice(start, count);
      core.persistSessionIfEnabled();
    }
  }

  function resetSending() {
    const active = turn.activeTurn();
    if (active) {
      active.stopping = true;
      active.running = false;
      if (active.uiTimer) { try { clearInterval(active.uiTimer); } catch (e) { swallow("chat.app.ui", e); } active.uiTimer = null; }
      active.uiRow = null;
    }
    turn.syncActiveTurnGlobals();
    state.isSending = false;
    deps.dom.sendBtn.disabled = false;
    deps.dom.sendBtn.classList.remove("is-stop");
    if (deps.dom.sendBtnIconHtml) domSvc.setHtml(deps.dom.sendBtn, domSvc.htmlTrusted(deps.dom.sendBtnIconHtml, "snapshot:element-markup"));
    else deps.dom.sendBtn.textContent = "发送";
    core.updateSendBtnState();
    turn.notifyConvTurns();
  }

  function stopCurrent() {
    try {
      const svc = deps.services.agentConsole;
      if (svc && svc.cancelPending) svc.cancelPending("已中断");
    } catch (e) { swallow("chat.app.ui", e); }
    turn.abortCurrent();
    resetSending();
  }

  function agentPushImage(dataUrl: string, meta: Record<string, unknown>, ctx: { __turn?: Turn | null } | null) {
    const queue = (ctx && ctx.__turn && ctx.__turn.imageQueue) || state.agentImageQueue;
    if (!queue || !dataUrl) return false;
    if (queue.length >= 6) queue.shift();
    queue.push({ dataUrl: String(dataUrl), meta: meta || {} });
    return true;
  }

  function pcAppendImage(meta: Record<string, unknown>, ctx: { __turn?: Turn | null; __card?: Record<string, unknown> | null } | null) {
    try {
      if (!meta || !meta.id) return false;
      const activeTurn = ctx && ctx.__turn ? ctx.__turn : null;
      if (activeTurn && !turn.turnIsCurrent(activeTurn)) return false;
      const arr = activeTurn ? activeTurn.session : state.session;
      const convId = activeTurn ? activeTurn.convId : core.currentSlotKey();
      const isActive = core.activeConvId() === convId;
      const msg: Record<string, unknown> = { role: "assistant", content: "", _uiOnly: true, images: [{ id: String(meta.id), name: String(meta.name || "PC 截图"), w: meta.w || 0, h: meta.h || 0, source: "pc" }] };
      try {
        const svc = deps.services.character;
        const card = (ctx && ctx.__card) || (svc && svc.getActiveCard ? svc.getActiveCard() : null);
        if (card && card.id) { msg.speakerId = card.id; msg.speakerName = card.name; msg.speakerIcon = card.icon || "🙂"; }
      } catch (e) { swallow("chat.app.ui", e); }
      arr.push(core.scopeTag(msg));
      if (activeTurn) activeTurn.persist(); else core.persistSessionIfEnabled();
      if (!isActive) return true;
      const row = core.makeRow("assistant");
      row.bubble.style.display = "none";
      if (row.stats) row.stats.textContent = "";
      core.renderAttachmentsInto(row.bubble, { images: msg.images });
      const svc = deps.services.character;
      if (msg.speakerName && svc && svc.decorateAiRow) {
        try {
          svc.decorateAiRow(row.rowEl, { id: msg.speakerId || "", name: msg.speakerName, icon: msg.speakerIcon || "🙂" });
        } catch (e) { swallow("chat.app.ui", e); }
      }
      try { row.rowEl.dataset.sidx = String(arr.length - 1); } catch (e) { swallow("chat.app.ui", e); }
      if (core.isNearBottom()) core.scrollToBottom();
      return true;
    } catch (e) {
      try { deps.contracts.setPcAppendImageError(String((e && e.stack) || e)); console.warn("[pc-image] append failed:", e); } catch (e) { swallow("chat.app.ui", e); }
      return false;
    }
  }

  return {
    sessionTruncateTo,
    sessionDeleteAt,
    updateSendBtnState: core.updateSendBtnState,
    resetSending,
    stopCurrent,
    agentPushImage,
    pcAppendImage,
    renderSummaryChip,
    refreshCachedFlags,
    initModels,
    fitModelSelectWidth,
    applyMode,
    appModeApplyConv: (id: string) => appMode.applyConv(id),
    isAgentModeOn,
    getExtraSystemPrompts,
    ambientDirectorPrompt,
    applyAmbientTags,
    modelCatalog,
    promptProfile,
    appMode,
    thinkControl,
    channelMode,
    getAgentWorkMode,
    makeAgentPermission,
    getAgentMaxRounds,
    getAgentPlanDirective,
    isPlaceholderModel,
    getRuntimeModels,
    runtimeDefaultModel,
    autoFetchModelsForMode,
    ensureUsableModelBeforeSend,
    activeProviderIdPayload,
    formatChatErrorBody,
    looksLikeInvalidModel,
    attachModelReselectButton,
    wireHistoryUI,
    setupResizeObserver: () => core.composer.setupResizeObserver(),
    setupViewportListener: () => core.composer.setupViewportListener(),
  };
}
