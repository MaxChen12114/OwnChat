/**
 * Agent kernel path: the tool-use directive, the streaming model call and the host bridge the
 * kernel loop runs against.
 *
 * The loop itself (retry, watchdog, tool rounds, write-back) lives in services/agent/turn.ts. What
 * stays here is the page's half: who the turn belongs to, the DOM rows, request assembly, billing,
 * abort salvage and the stats line.
 *
 * @module services/chat/app/agent
 */
import type { AppDeps, AppRow } from "./deps";
import type { AppState } from "./state";
import type { CoreApi } from "./core";
import type { TurnApi } from "./turn";
import type { UiApi } from "./ui";
import type { ChatMessage } from "../context";
import type { Turn } from "../../agent/turn-runtime";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


type AgentUsage = { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number; [key: string]: unknown };

export interface AgentApi {
  sendOneAgent(opts?: Record<string, unknown>): Promise<string | null | undefined>;
}

/** Narrow an unknown card record without asserting. */
function isRec(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const AGENT_TOOL_USE_DIRECTIVE = "\n\n【工具使用纲领·必读】你已接入真实可用的联网与本地工具,默认就该主动调用,绝不能凭记忆臆测或编造结果。\n1. 需要网上的网页/文件/资料时:已知或能推断 URL → 必须真的调用 fetch_page 抓取原文后再作答;不知道 URL → 先用 web_search 找到链接,再 fetch_page 读取。严禁假装读过某页或杜撰其内容。\n2. 抓取或搜索失败时,如实说明失败,可改用 fetch_page / web_search,或调 reach_diagnose 自检后重试;不要假装成功,也不要用「我无法联网」搪塞——你确实能联网。\n3. 多步任务要连续多轮调用工具直到真正完成再收尾,中途不要糊弄或跳步。\n4. 仅在确有必要时才用付费深度搜索(web_search deep=true);一般信息用默认免费搜索即可。";

export function mountAgent(deps: AppDeps, state: AppState, core: CoreApi, turnApi: TurnApi, ui: UiApi): AgentApi {
  async function sendOneAgent(opts?: Record<string, unknown>) {
    const opts0 = opts || {};
    const isAuto = opts0.text != null;
    const text = isAuto ? String(opts0.text).trim() : deps.dom.inputEl.value.trim();
    const allowEmpty = !!opts0.allowEmptyText;
    const plan = deps.services.turnPlan.planSend({
      kind: "agent",
      isAuto,
      text,
      hasAttachments: !!core.attCount(),
      allowEmptyText: allowEmpty,
      convBusy: turnApi.isConvSending(core.activeConvId()),
      agentMode: true,
      modelUsable: true,
      compact: core.compactGateSnapshot(state.session),
      agentMaxRounds: ui.getAgentMaxRounds(),
      toolMode: (function () {
        try {
          const svc = deps.services.toolMode;
          return svc ? svc.readToolMode(localStorage.getItem("cfw_tool_mode_v1") || "") : "full";
        } catch (e) { return "full"; }
      })(),
      visionOn: false,
      retry: core.retryPolicySnapshot(),
    });
    if (!plan.ok) return null;

    const turn = turnApi.beginTurn("agent");
    if (!turn) return null;
    const session = turn.session;
    const persistSessionIfEnabled = () => turn.persist();
    state.discardPartialFlag = false;
    const turnActive = () => core.activeConvId() === turn.convId;
    const updateSpacer = () => { if (turnActive()) { try { core.updateSpacer(); } catch (e) { swallow("chat.app.agent", e); } } };
    const scrollToBottom = () => { if (turnActive()) { try { core.realScrollToBottom(); } catch (e) { swallow("chat.app.agent", e); } } };

    state.isSending = true;
    deps.dom.sendBtn.disabled = false;
    core.updateSendBtnState();

    const attachments = core.takeAttachments();
    if (plan.buildUserRow) {
      const userRow = core.makeRow("user");
      if (text) userRow.bubble.textContent = text;
      core.renderAttachmentsInto(userRow.bubble, attachments);
      core.applyUserFold(userRow.bubble);
      const inEst = core.estimateTokens(text) + core.attFileTokens(attachments);
      state.totalInEstimate += inEst;
      const totalInEstimate = state.totalInEstimate;
      userRow.stats.textContent = `Input(估算): ≈${inEst} | Total In(估算): ≈${totalInEstimate}`;
      session.push(core.scopeTag(Object.assign({ role: "user", content: text }, core.attMeta(attachments))));
      try { userRow.rowEl.dataset.sidx = String(session.length - 1); } catch (e) { swallow("chat.app.agent", e); }
      persistSessionIfEnabled();
    }
    if (plan.clearInput) {
      deps.dom.inputEl.value = "";
      deps.dom.inputEl.style.height = "auto";
      core.updateSendBtnState();
    }
    updateSpacer();
    scrollToBottom();

    const ch = deps.services.character;
    const characterCard: Record<string, unknown> | null = isRec(opts0.asCard)
      ? opts0.asCard
      : (ch && ch.getActiveCard ? ch.getActiveCard() : null);
    const relation = ch && ch.getActiveRelation ? ch.getActiveRelation() : "default";
    const emotion = ch && ch.getActiveEmotion ? ch.getActiveEmotion() : "neutral";
    const affection = ch && ch.getActiveAffection ? ch.getActiveAffection() : null;
    let customPrompt = "";
    if (!state.useBuiltin && state.promptEnabled) customPrompt = localStorage.getItem("cfw_custom_prompt_v1") || "";
    let agentPersonalize = "";
    try { agentPersonalize = deps.services.settingsPersonalize.read(); } catch (e) { swallow("chat.app.agent", e); }
    const snapshotMode = state.currentMode;
    const byo = deps.services.byoProvider;
    const customProviderSnapshot = (byo && byo.get && byo.get()) || undefined;
    const snapshotModel = customProviderSnapshot ? String(customProviderSnapshot.model) : deps.dom.modelSel.value;
    try {
      deps.contracts.setAgentVisionOn(turnApi.pcVisionOn(snapshotModel));
    } catch (e) {
      deps.contracts.setAgentVisionOn(false);
    }
    if (!ui.ensureUsableModelBeforeSend(snapshotMode, snapshotModel, customProviderSnapshot)) {
      turnApi.endTurn(turn);
      deps.dom.sendBtn.disabled = false;
      core.updateSendBtnState();
      return null;
    }
    if (plan.compact.attempt) await turnApi.maybeCompact({
      session,
      convId: turn.convId,
      activeConvId: core.activeConvId(),
      priorSummary: state.priorSummary,
      characterName: characterCard ? String(characterCard.name) : "",
      customProvider: customProviderSnapshot,
      mode: snapshotMode,
      model: snapshotModel,
      providerId: ui.activeProviderIdPayload(),
      persist: persistSessionIfEnabled,
      removeRows: (n: number) => {
        if (!turnActive()) return;
        const allRows = Array.from(deps.dom.chatEl.children).filter((row) => row !== deps.dom.spacerEl && row.classList && row.classList.contains("row"));
        const removeN = Math.min(n, allRows.length);
        for (let i = 0; i < removeN; i++) deps.dom.chatEl.removeChild(allRows[i]);
      },
    });
    const replyMeta = { model: snapshotModel, baseId: ui.promptProfile.baseIdPayload(characterCard).baseId || "" };

    const aiRow = core.makeRow("assistant", { side: opts0.side || null });
    turnApi.setStreamingUI(aiRow.rowEl, true);
    if (ch && ch.decorateAiRow) {
      ch.decorateAiRow(aiRow.rowEl, characterCard);
    }
    aiRow.bubble.textContent = "思考中…";

    const agentReasonLines: string[] = [];
    let curRoundReason = "";
    function renderAgentReasoning(thisRound: string) {
      const joined = agentReasonLines.join("\n");
      if (typeof thisRound === "string" && thisRound) curRoundReason = thisRound;
      try { const live = turn.stepsUI || stepsLive; if (live) { live.roundThinking(curRoundReason); return; } } catch (e) { swallow("chat.app.agent", e); }
      if (!aiRow.reasoning) return;
      const rt = aiRow.reasoning.querySelector(".reasoning-text");
      if (!rt) return;
      rt.textContent = joined;
      if (core.getThinkDisplay() === "hide") { aiRow.reasoning.style.display = "none"; return; }
      aiRow.reasoning.style.display = "";
      aiRow.reasoning.open = true;
    }

    let finalText = "";
    let lastAgentContent = "";
    let agentPreamble = "";
    let roundUsage = { p: 0, c: 0, n: 0 };
    let stepsEnd: string | undefined = undefined;
    let stepsLive: import("../../agent/turn-runtime").TurnStepsUi | null = null;
    let turnMeter: { add(usage: unknown): void; summary(): { p?: number; c?: number; n?: number } } | null = null;
    try {
      const pcOnImage = (url: unknown, meta: Record<string, unknown>, ctx: { __turn?: Turn | null } | null) => {
        const turnRef = (ctx && ctx.__turn) || null;
        const isActive = !turnRef || (core.activeConvId() === turnRef.convId && turnApi.turnIsCurrent(turnRef));
        try {
          if (url && typeof url === "string" && isActive) {
            const imgRow = document.createElement("div");
            imgRow.className = "row ai";
            const imgAv = document.createElement("div");
            imgAv.className = "avatar bot";
            imgAv.textContent = String((characterCard && characterCard.icon) || "🙂");
            const imgContent = document.createElement("div");
            imgContent.className = "content";
            const imgEl = document.createElement("img");
            imgEl.src = url;
            try { imgEl.loading = "lazy"; imgEl.decoding = "async"; } catch (e) { swallow("chat.app.agent", e); }
            imgEl.style.cssText = "max-width:280px;max-height:320px;border-radius:12px;display:block;object-fit:cover;cursor:pointer;margin:2px 0;";
            imgEl.onclick = function () { try { deps.win.open(url, "_blank"); } catch (e) { swallow("chat.app.agent", e); } };
            imgEl.onerror = function () { imgRow.style.display = "none"; };
            imgContent.appendChild(imgEl);
            imgRow.appendChild(imgAv);
            imgRow.appendChild(imgContent);
            const afterRef = (aiRow && aiRow.rowEl && aiRow.rowEl.nextSibling) || deps.dom.spacerEl;
            deps.dom.chatEl.insertBefore(imgRow, afterRef);
            if (core.isNearBottom()) scrollToBottom();
          }
        } catch (e) { swallow("chat.app.agent", e); }
        try {
          const galleryUrl = (typeof url === "string" ? url : null) || (meta && (String(meta.url || meta.imageUrl || meta.result_url || "")));
          if (galleryUrl) {
            const gallery = deps.services.gallery;
            if (gallery && typeof gallery.favorite === "function") {
              gallery.favorite(String(galleryUrl), { source: "agent", ts: Date.now() });
            }
          }
        } catch (e) { swallow("chat.app.agent", e); }
      };
      deps.contracts.setAgentImageBubble(pcOnImage);
      const reg = deps.services.agentRegistry.build({ onImage: pcOnImage });
      const registry = reg.registry;
      const envSnap = reg.envSnap;

      const retrySvc = deps.services.retry;
      const AGENT_EMPTY_STREAK_MAX = retrySvc.cfg.EMPTY_STREAK_MAX;
      const tagErr = (e: Error, code: string) => retrySvc.tag(e, code);
      const resetLiveView = () => {
        try { lastAgentContent = ""; } catch (e) { swallow("chat.app.agent", e); }
        try { if (aiRow && aiRow.bubble) aiRow.bubble.textContent = ""; } catch (e) { swallow("chat.app.agent", e); }
      };
      const injections = { kb: "", env: "" };
      const host = {
        getCharacterCard: () => characterCard,
        getToolsConfig: () => ({
          registry,
          envSnap,
          toolManifest: (function () {
            try {
              const api = deps.services.hostApi;
              return (api && api.tools && api.tools.manifest) || null;
            } catch (e) { return null; }
          })(),
          toolModeRaw: (function () { try { return localStorage.getItem("cfw_tool_mode_v1") || ""; } catch (e) { return ""; } })(),
        }),
        callModel: (messages: unknown[], schemas: unknown, ctx: { signal?: AbortSignal; armIdle(ms: number): void; idleMs: number }) => callModelOnce(messages, schemas, ctx),
        resetLive: () => resetLiveView(),
        onRetry: (attempt: number, code: string) => {
          try {
            const feedback = deps.services.feedback;
            if (feedback && typeof feedback.toast === "function") {
              const retryMax = (plan && plan.retry && plan.retry.max) ? plan.retry.max : retrySvc.cfg.RETRY_MAX;
              feedback.toast("上游" + retrySvc.whyText(code) + "，正在重试 " + (attempt + 1) + "/" + retryMax + "…", 2600);
            }
          } catch (e) { swallow("chat.app.agent", e); }
        },
        getStartMessages: async () => core.sanitizeToolProtocol(await core.expandAttachmentMessages(core.selectSpeakerView(session, { scope: core.currentScopeKey(), card: characterCard }))),
        getPriorSummary: () => state.priorSummary,
        getActiveConvId: () => core.activeConvId(),
        isCurrent: (t: Turn) => turnApi.turnIsCurrent(t),
        getSteps: () => agentSteps(),
        onRoundStart: () => { curRoundReason = ""; },
        isNearBottom: () => core.isNearBottom(),
        scrollToBottom: () => scrollToBottom(),
        requestPermission: (name: string, args: unknown) => ensurePermission(name, args),
        isSteered: (m: unknown) => !!m && typeof m === "object" && state.steerMsgs.has(m),
        persist: () => persistSessionIfEnabled(),
        getAgentMaxRounds: () => ui.getAgentMaxRounds(),
        setInjections: (kb: string, env: string) => { injections.kb = kb; injections.env = env; },
        bindUsage: (meter: { add(usage: unknown): void; summary(): { p?: number; c?: number; n?: number } }) => { turnMeter = meter; },
        getTurnMeta: () => ({ mode: snapshotMode, model: snapshotModel }),
      };
      let rootScope: unknown = null;
      try {
        const db = deps.services.db;
        rootScope = (db && db.context) || null;
      } catch (e) { rootScope = null; }
      let traceRecorder: unknown = null;
      try {
        traceRecorder = deps.services.turnEvents.create({ sink: () => deps.services.sessionEvents || null });
      } catch (e) { traceRecorder = null; }
      const agentTurn = deps.services.agentTurn.create({
        session,
        controller: turn.controller,
        turn,
        host,
        scope: rootScope,
        trace: traceRecorder,
      });

      const callModelOnce = async (messages: unknown[], schemas: unknown, ctx: { signal?: AbortSignal; armIdle(ms: number): void; idleMs: number }) => {
        const msgsToSend = core.sanitizeToolProtocol(await core.expandAttachmentMessages(messages));
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctx.signal,
          body: JSON.stringify(deps.services.request.agentBody({
            tools: schemas,
            mode: snapshotMode,
            model: snapshotModel,
            useBuiltin: state.useBuiltin,
            customPrompt,
            characterCard,
            thinkControl: ui.thinkControl,
            promptProfile: ui.promptProfile,
            extraSystemPrompts: ui.getExtraSystemPrompts(snapshotMode, characterCard) + (injections.kb ? "\n\n" + injections.kb : "") + (injections.env ? "\n\n" + injections.env : "") + AGENT_TOOL_USE_DIRECTIVE + (ui.getAgentWorkMode() === "plan" ? ui.getAgentPlanDirective() : "") + (deps.services.skills && deps.services.skills.buildCatalogPrompt ? deps.services.skills.buildCatalogPrompt((ui.promptProfile.charCap(characterCard) || {}).skillNames) : "") + ui.ambientDirectorPrompt() + (agentPersonalize ? "\n\n【用户个性化指令】\n" + agentPersonalize : ""),
            customProvider: customProviderSnapshot,
            providerId: ui.activeProviderIdPayload(),
            messages: msgsToSend,
          })),
        });
        if (!res.ok) {
          const t = await res.text().catch(() => "");
          const httpError: Error & { __httpStatus?: number } = new Error("Request failed (" + res.status + "): " + ui.formatChatErrorBody(t));
          httpError.__httpStatus = res.status;
          throw httpError;
        }
        let content = "";
        let reasoning = "";
        let usage: AgentUsage | null = null;
        const toolMap: Record<string, { id: string; type: string; function: { name: string; arguments: string } }> = {};
        let lastLiveMs = 0;
        const renderLive = () => {
          if (Object.keys(toolMap).length) return;
          const now = performance.now();
          if (now - lastLiveMs < 70) return;
          lastLiveMs = now;
          const disp = core.stripPhotoSignalLive(core.stripJailbreakPrefix(core.stripThinkBlocks(content)));
          if (disp) aiRow.bubble.textContent = disp;
          else aiRow.bubble.textContent = "";
        };
        let lastReasonLiveMs = 0;
        const renderLiveReasoning = () => {
          if (!reasoning) return;
          const now = performance.now();
          if (now - lastReasonLiveMs < 120) return;
          lastReasonLiveMs = now;
          const liveTxt = agentReasonLines.concat([reasoning]).join("\n");
          curRoundReason = reasoning;
          try { const live = turn.stepsUI || stepsLive; if (live) { live.roundThinking(curRoundReason); return; } } catch (e) { swallow("chat.app.agent", e); }
          if (!aiRow.reasoning) return;
          const rt = aiRow.reasoning.querySelector(".reasoning-text");
          if (!rt) return;
          rt.textContent = liveTxt;
          if (core.getThinkDisplay() === "hide") { aiRow.reasoning.style.display = "none"; return; }
          aiRow.reasoning.style.display = "";
          aiRow.reasoning.open = true;
        };
        const handleParsed = (parsed: Record<string, unknown>) => {
          let progress = false;
          if (isRec(parsed.usage)) usage = parsed.usage;
          const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
          const first = isRec(choices[0]) ? choices[0] : null;
          const d = first && isRec(first.delta) ? first.delta : null;
          if (!d) return progress;
          const dReason = core.reasoningDelta(d);
          if (dReason) {
            reasoning += dReason; turn.partialReasoning = reasoning; progress = true;
            try { const r = turn.rounds && turn.rounds[turn.rounds.length - 1]; if (r) r.thinking = reasoning; } catch (e) { swallow("chat.app.agent", e); }
            renderLiveReasoning();
          }
          if (typeof d.content === "string" && d.content) { content += d.content; lastAgentContent = content; turn.partialText = content; progress = true; renderLive(); }
          if (Array.isArray(d.tool_calls)) {
            for (const tc of d.tool_calls) {
              progress = true;
              const tcRec = isRec(tc) ? tc : {};
              const idx = (typeof tcRec.index === "number") ? tcRec.index : 0;
              const slot = toolMap[idx] || (toolMap[idx] = { id: "", type: "function", function: { name: "", arguments: "" } });
              if (tcRec.id) slot.id = String(tcRec.id);
              if (tcRec.type) slot.type = String(tcRec.type);
              const fn = isRec(tcRec.function) ? tcRec.function : null;
              if (fn) {
                if (fn.name) slot.function.name = String(fn.name);
                if (typeof fn.arguments === "string") slot.function.arguments += fn.arguments;
              }
            }
          }
          return progress;
        };
        let emptyStreak = 0;
        await deps.services.chatStream.readSse(res, (jsonStr: string, isTail?: boolean) => {
          if (!isTail) ctx.armIdle(ctx.idleMs);
          let parsedEvt = null;
          try { parsedEvt = JSON.parse(jsonStr); } catch (e) { swallow("chat.app.agent", e); }
          if (!parsedEvt) return;
          let progress = false;
          try { progress = handleParsed(parsedEvt); } catch (_he) { progress = true; }
          if (progress) { emptyStreak = 0; return; }
          if (isTail) return;
          if (++emptyStreak > AGENT_EMPTY_STREAK_MAX) {
            throw tagErr(new Error("上游连续 " + emptyStreak + " 个空事件（无正文/无思考/无工具调用），判定流已失效"), "TIMEOUT");
          }
        });
        const toolCalls = Object.keys(toolMap)
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => toolMap[k])
          .filter((t) => t && t.function && t.function.name)
          .map((t) => ({ id: t.id || ("call_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)), type: t.type || "function", function: { name: t.function.name, arguments: t.function.arguments || "" } }));
        try {
          if (usage) {
            const p = usage.prompt_tokens || 0;
            const c = usage.completion_tokens || 0;
            const cached = usage.prompt_cache_hit_tokens || 0;
            roundUsage.p += p; roundUsage.c += c; roundUsage.n += 1;
            try { if (turnMeter) turnMeter.add(usage); } catch (e) { swallow("chat.app.agent", e); }
            const priceCtx = turnApi.pricingContext(snapshotMode, snapshotModel, customProviderSnapshot);
            const cost = snapshotMode === "fast" ? turnApi.calcCost(priceCtx, p, c, cached) : 0;
            turnApi.addCostToToday(cost, p, c, snapshotModel);
            state.totalPromptTokens += p;
            state.totalCompletionTokens += c;
            if (cost > 0) { turnApi.addTotal(cost); turnApi.updateCostDisplay(); }
          }
        } catch (e) { swallow("chat.app.agent", e); }
        if (!toolCalls.length && !String(content || "").trim() && !String(reasoning || "").trim()) {
          throw tagErr(new Error("上游返回空响应（流正常结束，但无正文、无思考、无工具调用）"), "EMPTY_RESPONSE");
        }
        const msg: Record<string, unknown> = { role: "assistant", content };
        if (toolCalls.length) msg.tool_calls = toolCalls;
        if (toolCalls.length && content && content.trim()) {
          const pre = core.stripResidualMarkup(core.stripJailbreakPrefix(core.stripThinkBlocks(content)));
          if (pre && pre.trim()) {
            agentPreamble += (agentPreamble ? "\n\n" : "") + pre.trim();
            try { const live = agentSteps(); if (live) live.preamble(pre.trim()); } catch (e) { swallow("chat.app.agent", e); }
          }
        }
        if (reasoning) msg.reasoning_content = reasoning;
        try {
          const rc = (reasoning || "").trim();
          const inlineTh = core.extractThinkText(content || "");
          const piece = [rc, inlineTh].filter(Boolean).join("\n");
          if (piece) { agentReasonLines.push(piece); renderAgentReasoning(piece); }
        } catch (e) { swallow("chat.app.agent", e); }
        return msg;
      };

      function agentSteps() {
        try {
          const currentSteps = turn.stepsUI;
          if (currentSteps && currentSteps.element && document.contains(currentSteps.element)) {
            if (!turn.uiRow || currentSteps.element.closest(".row") === turn.uiRow.rowEl) {
              stepsLive = currentSteps;
              return stepsLive;
            }
          }
          const bubble = (turn.uiRow && turn.uiRow.bubble) || (aiRow && aiRow.bubble);
          stepsLive = (bubble) ? deps.services.agentSteps.mountLive(bubble) : null;
          turn.stepsUI = stepsLive;
          const rowEl = (turn.uiRow && turn.uiRow.rowEl) || (aiRow && aiRow.rowEl);
          if (stepsLive && rowEl) rowEl.dataset.agentProcess = "1";
        } catch (_) { stepsLive = null; }
        return stepsLive;
      }
      const consoleSvc = deps.services.agentConsole;
      const askBase = (consoleSvc && typeof consoleSvc.ensurePermission === "function") ? consoleSvc.ensurePermission : null;
      const permBase = ui.makeAgentPermission(ui.getAgentWorkMode(), askBase);
      const ensurePermission = async (name: string, args: unknown) => {
        if (!turnApi.turnIsCurrent(turn)) return false;
        if (core.activeConvId() !== turn.convId) {
          try { core.toastMsg("后台会话请求放行：" + name + " · 切回该会话后确认", 5000); } catch (e) { swallow("chat.app.agent", e); }
          await new Promise<void>((resolve) => {
            const started = Date.now();
            const interval = setInterval(() => {
              if (core.activeConvId() === turn.convId || Date.now() - started > 300000) { clearInterval(interval); resolve(); }
            }, 300);
          });
          if (core.activeConvId() !== turn.convId || !turnApi.turnIsCurrent(turn)) {
            try { if (consoleSvc && consoleSvc.note) consoleSvc.note("后台会话未切回，自动拒绝放行：" + name); } catch (e) { swallow("chat.app.agent", e); }
            return false;
          }
        }
        return permBase(name, args);
      };
      const runResult = await agentTurn.run();
      finalText = String(runResult.finalText || "");
    } catch (e) {
      if (e.name === "AbortError") {
        stepsEnd = "aborted";
        if (turn.alive && !turn.discard && turnApi.turnIsCurrent(turn)) {
          try {
            const salvBody = core.stripResidualMarkup(core.stripJailbreakPrefix(core.stripThinkBlocks(lastAgentContent || "")));
            const salv = agentPreamble ? (agentPreamble + (salvBody ? "\n\n" + salvBody : "")) : salvBody;
            if (salv && salv.trim()) {
              domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(salv), "sanitizer:renderMarkdownSafe"));
              const am: Record<string, unknown> = { role: "assistant", content: salv };
              if (agentReasonLines.length) am.reasoning_content = agentReasonLines.join("\n");
              if (characterCard) { am.speakerId = characterCard.id; am.speakerName = characterCard.name; am.speakerIcon = characterCard.icon || "🙂"; }
              am._meta = replyMeta;
              session.push(core.scopeTag(am));
              try { aiRow.rowEl.dataset.sidx = String(session.length - 1); } catch (e) { swallow("chat.app.agent", e); }
              persistSessionIfEnabled();
            } else if (turn.alive) {
              try { aiRow.bubble.textContent = "（已中断）"; } catch (e) { swallow("chat.app.agent", e); }
            }
          } catch (e) { swallow("chat.app.agent", e); }
        }
        turnApi.setStreamingUI(aiRow.rowEl, false);
        return;
      }
      if (turn.alive) {
        aiRow.bubble.textContent = "网络错误: " + e.message;
        const m = /Request failed \((\d+)\)/.exec(String(e.message || ""));
        if (m && ui.looksLikeInvalidModel(Number(m[1]), e.message)) ui.attachModelReselectButton(aiRow);
      }
      stepsEnd = "error";
      finalText = "";
    } finally {
      try { const live = turn.stepsUI || stepsLive; if (live && live.finish) live.finish(stepsEnd); } catch (e) { swallow("chat.app.agent", e); }
      if (turn.alive) {
        const isActive = core.activeConvId() === turn.convId;
        turnApi.endTurn(turn);
        if (isActive) {
          deps.dom.sendBtn.disabled = false;
          try { deps.contracts.setAgentVisionOn(false); } catch (e) { swallow("chat.app.agent", e); }
          core.updateSendBtnState();
        }
      }
      turnApi.setStreamingUI(aiRow.rowEl, false);
    }

    if (!turn.alive || !turnApi.turnIsCurrent(turn)) return;

    let finalBody = core.stripResidualMarkup(core.stripJailbreakPrefix(core.stripThinkBlocks(finalText)));
    let full = finalBody;
    if (full) { domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(full), "sanitizer:renderMarkdownSafe")); } else { aiRow.bubble.textContent = "(无内容)"; }
    if (aiRow.reasoning) core.applyThinkDisplay(aiRow.reasoning);

    if (ch && ch.parseAffectionTag) {
      const tagRes = ch.parseAffectionTag(full);
      if (tagRes.delta && affection !== null) { try { await ch.adjustActiveAffection(tagRes.delta); } catch (e) { swallow("chat.app.agent", e); } }
      if (typeof tagRes.stripped === "string" && tagRes.stripped !== full) { full = tagRes.stripped; domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(full), "sanitizer:renderMarkdownSafe")); }
    }

    {
      const ambClean = ui.applyAmbientTags(full);
      if (ambClean !== full) { full = ambClean; domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(full), "sanitizer:renderMarkdownSafe")); }
    }

    const asMsg: Record<string, unknown> = { role: "assistant", content: full };
    if (agentReasonLines.length) asMsg.reasoning_content = agentReasonLines.join("\n");
    if (characterCard) {
      asMsg.speakerId = characterCard.id;
      asMsg.speakerName = characterCard.name;
      asMsg.speakerIcon = characterCard.icon || "🙂";
    }
    asMsg._meta = replyMeta;
    session.push(core.scopeTag(asMsg));
    try { aiRow.rowEl.dataset.sidx = String(session.length - 1); } catch (e) { swallow("chat.app.agent", e); }
    persistSessionIfEnabled();
    try { deps.services.convAutoname.refine(turn.convId, session); } catch (e) { swallow("chat.app.agent", e); }

    try {
      let turnUsage = null;
      try { if (turnMeter) turnUsage = turnMeter.summary(); } catch (_tu) { turnUsage = null; }
      const usageForStats = (turnUsage && turnUsage.n > 0) ? { p: turnUsage.p, c: turnUsage.c, n: turnUsage.n } : roundUsage;
      const costLedger = deps.services.costLedger;
      if (usageForStats.n > 0) {
        aiRow.stats.textContent = costLedger.formatAgentRoundStats({ usage: usageForStats });
      } else {
        const outEst = core.estimateTokens(full || "");
        state.totalOutEstimate += outEst;
        aiRow.stats.textContent = costLedger.formatAgentRoundStats({ outEst, totalOutEstimate: state.totalOutEstimate });
      }
    } catch (e) { swallow("chat.app.agent", e); }

    updateSpacer();
    scrollToBottom();
    return full;
  }

  return { sendOneAgent };
}
