/**
 * The ordinary chat send path: plan, compact, one streaming request, the bubble updates, the
 * reply clean-up pipeline and the stats line.
 *
 * The plan is a pure decision (services/chat/turn-plan.ts); this file executes it. Every write
 * goes through the conversation's own turn, so a background conversation keeps streaming while
 * the visible one changes.
 *
 * @module services/chat/app/send
 */
import type { AppDeps } from "./deps";
import type { AppState, PartialStream } from "./state";
import type { CoreApi } from "./core";
import type { TurnApi } from "./turn";
import type { UiApi } from "./ui";
import type { AgentApi } from "./agent";
import type { ChatMessage } from "../context";
import type { Turn } from "../../agent/turn-runtime";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/**
 * The studio model resolver, a sibling fragment in the same IIFE (services/chat/app/model-pick.ts).
 * Declared here because fragments do not import each other at runtime — so the wiring strips only
 * the type import and the value name must resolve inside the shared scope.
 */
declare const pickTurnModel: typeof import("./model-pick").pickTurnModel;


export interface SendRelaySlot {
  isGroupChatActive(): boolean;
  groupChatInjection(card: Record<string, unknown> | null): string;
}

export interface SendApi {
  sendOne(opts?: Record<string, unknown>): Promise<string | null | undefined>;
}

function isRec(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function mountSend(deps: AppDeps, state: AppState, core: CoreApi, turnApi: TurnApi, ui: UiApi, agent: AgentApi, relaySlot: SendRelaySlot): SendApi {
  async function sendOne(opts?: Record<string, unknown>) {
    const opts0 = opts || {};
    const isAuto = opts0.text != null;
    const text = isAuto ? String(opts0.text).trim() : deps.dom.inputEl.value.trim();
    const allowEmpty = !!opts0.allowEmptyText;
    const plan = deps.services.turnPlan.planSend({
      kind: "chat",
      isAuto,
      text,
      hasAttachments: !!core.attCount(),
      allowEmptyText: allowEmpty,
      convBusy: turnApi.isConvSending(core.activeConvId()),
      agentMode: ui.isAgentModeOn(),
      modelUsable: true,
      compact: core.compactGateSnapshot(state.session),
      agentMaxRounds: 0,
      toolMode: "full",
      visionOn: false,
      retry: core.retryPolicySnapshot(),
    });
    if (!plan.ok) return null;
    if (plan.delegate) return await agent.sendOneAgent(opts);
    state.discardPartialFlag = false;

    const turn = turnApi.beginTurn("chat");
    if (!turn) return null;
    const session = turn.session;
    const persistSessionIfEnabled = () => turn.persist();
    let partialStream: PartialStream | null = turn.partialStream;
    const turnActive = () => core.activeConvId() === turn.convId;
    const updateSpacer = () => { if (turnActive()) { try { core.updateSpacer(); } catch (e) { swallow("chat.app.send", e); } } };
    const scrollToBottom = () => { if (turnActive()) { try { core.realScrollToBottom(); } catch (e) { swallow("chat.app.send", e); } } };
    state.isSending = true;
    deps.dom.sendBtn.disabled = true;

    let chatTrace: { end(status: string, reason?: string): void } | null = null;
    try {
      chatTrace = deps.services.turnEvents.create({
        sink: () => deps.services.sessionEvents || null,
      }).begin({ convId: turn.convId, source: "chat", mode: state.currentMode, model: deps.dom.modelSel ? deps.dom.modelSel.value : "" });
    } catch (e) { chatTrace = null; }
    const endChatTrace = (status: string, reason?: string) => {
      if (!chatTrace) return;
      try { chatTrace.end(status, reason || ""); } catch (e) { swallow("chat.app.send", e); }
      chatTrace = null;
    };

    const chEarly = deps.services.character;
    const cardEarly = chEarly && chEarly.getActiveCard ? chEarly.getActiveCard() : null;
    const byoEarly = (deps.services.byoProvider && deps.services.byoProvider.get && deps.services.byoProvider.get()) || undefined;
    if (plan.compact.attempt) await turnApi.maybeCompact({
      session,
      convId: turn.convId,
      activeConvId: core.activeConvId(),
      priorSummary: state.priorSummary,
      characterName: cardEarly ? String(cardEarly.name) : "",
      customProvider: byoEarly,
      mode: state.currentMode,
      model: byoEarly ? String(byoEarly.model) : deps.dom.modelSel.value,
      providerId: ui.activeProviderIdPayload(),
      persist: persistSessionIfEnabled,
      removeRows: (n: number) => {
        if (core.activeConvId() !== turn.convId) return;
        const allRows = Array.from(deps.dom.chatEl.children).filter((row) => row !== deps.dom.spacerEl && row.classList && row.classList.contains("row"));
        const removeN = Math.min(n, allRows.length);
        for (let i = 0; i < removeN; i++) deps.dom.chatEl.removeChild(allRows[i]);
      },
    });

    partialStream = { full: "", fullReasoning: "", speakerId: "", speakerName: "", speakerIcon: "" };
    turn.partialStream = partialStream;
    if (core.activeConvId() === turn.convId) turnApi.setActivePartialStream(partialStream);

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
      try { userRow.rowEl.dataset.sidx = String(session.length - 1); } catch (e) { swallow("chat.app.send", e); }
      persistSessionIfEnabled();
      try { deps.services.convAutoname.local(turn.convId, text); } catch (e) { swallow("chat.app.send", e); }
    }
    if (plan.clearInput) {
      deps.dom.inputEl.value = "";
      deps.dom.inputEl.style.height = "auto";
      // One completion signal for every send entry point: the turn is accepted and the box is
      // actually empty, so the phone composer may collapse. A rejected plan never reaches here.
      try { core.composer.noteSendCommitted(); } catch (e) { swallow("chat.app.send", e); }
    }
    updateSpacer();
    scrollToBottom();

    const aiRow = core.makeRow("assistant", { side: opts0.side || null });
    turnApi.setStreamingUI(aiRow.rowEl, true);
    let outStartMs = 0;
    let outEndMs = 0;
    let full = "";
    let fullReasoning = "";
    let exactUsage: Record<string, unknown> | null = null;
    let customPrompt = "";
    let lastLiveRenderMs = 0;
    let lastThinkRenderMs = 0;

    if (!state.useBuiltin && state.promptEnabled) {
      customPrompt = localStorage.getItem("cfw_custom_prompt_v1") || "";
    }

    const ch = deps.services.character;
    const characterCard: Record<string, unknown> | null = isRec(opts0.asCard)
      ? opts0.asCard
      : (ch && ch.getActiveCard ? ch.getActiveCard() : null);
    if (ch && ch.decorateAiRow) {
      ch.decorateAiRow(aiRow.rowEl, characterCard);
    }
    const relation = ch && ch.getActiveRelation ? ch.getActiveRelation() : "default";
    const emotion = ch && ch.getActiveEmotion ? ch.getActiveEmotion() : "neutral";
    const affection = ch && ch.getActiveAffection ? ch.getActiveAffection() : null;
    const multi = deps.services.multi;
    const sceneOtherNames = (multi && multi.getSceneOtherNames) ? multi.getSceneOtherNames() : [];
    const summonActive = relaySlot.isGroupChatActive() || (opts0.fishbowlMode && opts0.fishbowlMode !== "orchestrate");
    const summonableNames = (summonActive && multi && multi.getSummonableNames)
      ? multi.getSummonableNames(characterCard ? String(characterCard.id) : "")
      : [];
    const thresholdEvents = (ch && ch.getPendingThresholdEvents) ? ch.getPendingThresholdEvents() : [];
    let lorebookEntries: Array<{ name: unknown; content: unknown }> = [];
    try {
      const lorebook = deps.services.lorebook;
      if (lorebook && lorebook.getActiveEntries) {
        const scanParts: unknown[] = [text];
        for (const m of session.slice(-6)) scanParts.push((m && m.content) || "");
        const scanText = scanParts.join("\n");
        lorebookEntries = lorebook.getActiveEntries({ text: scanText, cardId: characterCard ? String(characterCard.id) : "" })
          .map((e) => ({ name: e.name, content: e.content }));
      }
    } catch (e) { swallow("chat.app.send", e); }
    if (partialStream && characterCard) {
      partialStream.speakerId = String(characterCard.id || "");
      partialStream.speakerName = String(characterCard.name || "");
      partialStream.speakerIcon = String(characterCard.icon || "🙂");
    }

    const snapshotMode = state.currentMode;
    const byo = deps.services.byoProvider;
    const customProviderSnapshot = (byo && byo.get && byo.get()) || undefined;
    // Studio binding: an explicit conversation→agent model beats the page dropdown, but a custom
    // provider beats both (it is an endpoint+model pair, not a swappable id). See model-pick.ts.
    const snapshotModel = pickTurnModel({
      convId: turn.convId,
      agentKey: "",
      pageModel: deps.dom.modelSel.value,
      customProvider: customProviderSnapshot,
      agentTools: deps.services.agentTools,
    });
    if (!ui.ensureUsableModelBeforeSend(snapshotMode, snapshotModel, customProviderSnapshot)) {
      turnApi.endTurn(turn);
      deps.dom.sendBtn.disabled = false;
      core.updateSendBtnState();
      partialStream = null;
      endChatTrace("blocked", "model-unusable");
      return null;
    }
    const replyMeta = { model: snapshotModel, baseId: ui.promptProfile.baseIdPayload(characterCard).baseId || "" };

    let reqMessages: ChatMessage[] | null = null;
    // 提到 try 外面：catch/finally 之后的空回复诊断要读它。
    // 0 表示上游一个 data 帧都没给（body 不是 Chat SSE）；>0 表示流是好的，只是没内容。
    let streamFrames = 0;
    // 同一条链的另一半：finish_reason 由 SSE 帧解析写进来，try 之后的空回复诊断要读它。
    // 声明也必须留在 try 外面——在 try 内声明的 let 出了块就不可见，合并时丢的正是这一行
    // （空回复分支会直接 ReferenceError，不只是类型错误）。
    // 空回复诊断用：思考模型的输出预算若被 reasoning 全吃光，正文一个字符都写不出来，
    // 上游以 finish_reason:"length" 收尾，气泡会是空白。没有这个捕获，用户只看到空气泡，
    // 无从判断是"模型坏了"还是"预算不够"。2026-12-06 由 Tokenrouter/DeepSeek 实测促成。
    let streamFinishReason = "";
    try {
      const speakerCard = opts0.asCard || (ch && ch.getActiveCard ? ch.getActiveCard() : null);
      reqMessages = core.sanitizeToolProtocol(
        await core.expandAttachmentMessages(core.selectSpeakerView(session, { scope: core.currentScopeKey(), card: speakerCard })),
        { dropToolRounds: true }
      );
      let kbInjection = "";
      try {
        const charMemory = deps.services.charMemory;
        if (charMemory && typeof charMemory.buildInjection === "function") {
          let lastUser = "";
          for (let i = reqMessages.length - 1; i >= 0; i--) {
            if (reqMessages[i] && reqMessages[i].role === "user") { lastUser = String(reqMessages[i].content || ""); break; }
          }
          kbInjection = await charMemory.buildInjection(isRec(speakerCard) ? speakerCard : null, lastUser);
        }
      } catch (e) { swallow("chat.app.send", e); }
      const pay = ui.appMode.payload({
        genParams: ui.promptProfile.genParamPayload(),
        stateLayer: ui.promptProfile.stateLayerPayload(),
      });
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: turn.controller.signal,
        body: JSON.stringify({
          customProvider: customProviderSnapshot,
          mode: snapshotMode,
          model: snapshotModel,
          promptProfile: pay.promptProfile,
          use_builtin_persona: state.useBuiltin,
          custom_system_prompt: customPrompt,
          characterCard,
          relation,
          emotion,
          affection,
          sceneOtherNames,
          summonableNames,
          thresholdEvents,
          priorSummary: state.historyEnabled ? state.priorSummary : "",
          extraSystemPrompts: ui.getExtraSystemPrompts(snapshotMode, characterCard) + (kbInjection ? "\n\n" + kbInjection : "") + (deps.services.chatImageText && deps.services.chatImageText.getInjection ? deps.services.chatImageText.getInjection() : "") + relaySlot.groupChatInjection(characterCard) + ui.ambientDirectorPrompt(),
          ...ui.thinkControl.thinkRequestPayload(),
          ...pay.genParams,
          fishbowlMode: opts0.fishbowlMode || null,
          topic: opts0.topic || "",
          replyStyle: pay.replyStyle,
          lorebook: lorebookEntries,
          ...ui.promptProfile.baseIdPayload(characterCard),
          ...ui.promptProfile.neutralIdPayload(),
          ...pay.stateLayer,
          ...ui.promptProfile.webSearchPayload(),
          messages: reqMessages,
        }),
      });

      if (!res.ok) {
        const t = await res.text().catch(() => "");
        const errMsg = ui.formatChatErrorBody(t);
        aiRow.bubble.textContent = `Request failed (${res.status}):\n${errMsg}`;
        aiRow.stats.textContent = "";
        if (ui.looksLikeInvalidModel(res.status, errMsg)) ui.attachModelReselectButton(aiRow);
        endChatTrace("error", "http " + res.status);
        return;
      }

      const streamReplyStyle = localStorage.getItem("cfw_reply_style_v1") || "default";
      // readSse 回报真正投递的 data 帧数：0 帧意味着 upstream 虽然给了 200，但 body 根本不是
      // Chat SSE（错误 JSON、HTML 页、别的协议的 SSE），所有行都被前缀规则丢掉。
      // 这种形态以前会静默落一条空消息，刷新后连空气泡都看不到。
      streamFrames = await deps.services.chatStream.readSse(res, (jsonStr: string) => {
        try {
          const parsed = JSON.parse(jsonStr);
          if (parsed.usage) exactUsage = parsed.usage;
          const fr = parsed.choices?.[0]?.finish_reason;
          if (typeof fr === "string" && fr !== "") streamFinishReason = fr;
          const delta = parsed.choices?.[0]?.delta;
          const dReason = core.reasoningDelta(delta);
          if (dReason && aiRow.reasoning) {
            fullReasoning += dReason;
            if (partialStream) partialStream.fullReasoning = fullReasoning;
            turn.partialReasoning = fullReasoning;
            const nowR = performance.now();
            if (nowR - lastThinkRenderMs >= 70) {
              lastThinkRenderMs = nowR;
              const rt = aiRow.reasoning.querySelector(".reasoning-text");
              if (rt) rt.textContent = fullReasoning;
              if (core.getThinkDisplay() === "hide") {
                aiRow.reasoning.style.display = "none";
              } else {
                aiRow.reasoning.style.display = "";
                aiRow.reasoning.open = true;
              }
              if (core.isNearBottom()) scrollToBottom();
            }
          }
          const content = parsed.choices?.[0]?.delta?.content;
          if (content) {
            if (!outStartMs) outStartMs = performance.now();
            full += content;
            if (partialStream) partialStream.full = full;
            turn.partialText = full;
            if (streamReplyStyle === "wechat") {
              if (!aiRow.bubble.classList.contains("wechat-typing")) {
                aiRow.bubble.textContent = "正在输入···";
                aiRow.bubble.classList.add("wechat-typing");
              }
            } else {
              const now = performance.now();
              if (now - lastLiveRenderMs >= 70) {
                lastLiveRenderMs = now;
                aiRow.bubble.textContent = core.stripPhotoSignalLive(core.stripJailbreakPrefix(core.stripThinkBlocks(full)));
                if (core.isNearBottom()) scrollToBottom();
              }
            }
          }
        } catch (e) { swallow("chat.app.send", e); }
      });
    } catch (e) {
      if (e.name === "AbortError") {
        if (turn.alive && !turn.discard && turnApi.turnIsCurrent(turn)) {
          if (partialStream && partialStream.full) {
            const m: Record<string, unknown> = { role: "assistant", content: partialStream.full };
            if (partialStream.fullReasoning) m.reasoning_content = partialStream.fullReasoning;
            if (partialStream.speakerName) {
              m.speakerId = partialStream.speakerId;
              m.speakerName = partialStream.speakerName;
              m.speakerIcon = partialStream.speakerIcon;
            }
            m._meta = replyMeta;
            session.push(core.scopeTag(m));
            try { aiRow.rowEl.dataset.sidx = String(session.length - 1); } catch (e) { swallow("chat.app.send", e); }
            persistSessionIfEnabled();
          }
          partialStream = null;
        }
        turnApi.setStreamingUI(aiRow.rowEl, false);
        endChatTrace("aborted", "abort");
        return;
      }
      if (turn.alive) {
        aiRow.bubble.classList.remove("wechat-typing");
        aiRow.bubble.textContent = `网络错误: ${e.message}`;
      }
      endChatTrace("error", String((e && e.message) || e));
    } finally {
      if (turn.alive) {
        const isActive = core.activeConvId() === turn.convId;
        turnApi.endTurn(turn);
        if (isActive) {
          deps.dom.sendBtn.disabled = false;
          core.updateSendBtnState();
        }
      }
      turnApi.setStreamingUI(aiRow.rowEl, false);
    }

    if (!turn.alive || !turnApi.turnIsCurrent(turn)) { endChatTrace("aborted", "stale-turn"); return; }
    partialStream = null;

    outEndMs = performance.now();

    let reasonArchive = "";
    let photoSig: unknown = null;
    let photoKind: unknown = null;
    let replyForEngine = full;

    // 空回复诊断（2026-12-06 实测促成）：思考模型先写 reasoning 再写正文，两者共用输出预算。
    // 预算不够时 reasoning 把额度吃干，finish_reason 收成 "length"，正文为空——旧代码直接把
    // 空白交给 finalizeReply，气泡一片空白，用户以为模型坏了。这里把三种成因分别说清楚，
    // 并把模型已经想出来的思考内容指给用户（它在上方折叠块里，没有丢）。
    if (full.trim() === "") {
      const thoughtChars = fullReasoning.trim().length;
      // 最优先：一个 data 帧都没收到。这不是「模型没答」，而是「上游说的不是 Chat SSE」——
      // 常见于把 Anthropic / Responses 端点、或只回 JSON 错误体的中转填进自定义渠道。
      // 旧代码在这里会继续落一条空消息，刷新后被空壳判定隐藏，用户全程零提示。
      if (streamFrames === 0) {
        domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(
          core.renderMarkdownSafe(
            "> **上游返回了 200，但没有一个 SSE 数据帧。**\n\n" +
            "这通常意味着该端点不是 OpenAI Chat Completions 协议（可能是 Anthropic / Responses 端点，" +
            "或中转返回的是 JSON 错误体 / HTML 页面）。\n\n" +
            "请检查渠道的 Endpoint：应填 `…/v1/chat/completions` 或 `…/v1` 这类 OpenAI 兼容地址。"
          ),
          "sanitizer:renderMarkdownSafe"
        ));
        endChatTrace("empty-reply", "zero-sse-frames");
        return;
      }
      if (thoughtChars > 0) {
        domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(
          core.renderMarkdownSafe(
            "> **模型把输出预算全部用在了思考上，没能写出正文。**\n\n" +
            "这次它想了 " + thoughtChars + " 字，但输出长度上限先到了（`finish_reason: " + (streamFinishReason || "length") + "`）。" +
            "思考内容没有丢，在上方「思考过程」里可以展开查看。\n\n" +
            "可以这样处理：**调高最大输出长度**，或**把思考档位调低**，或**直接重新发送**（换个问法常常想得更短）。"
          ),
          "sanitizer:renderMarkdownSafe"
        ));
        // 思考内容要留下来：这条 assistant 消息 content 为空、只带 reasoning_content，
        // 刷新后折叠块里仍能回看这次它到底想了什么。不存的话，这次思考就白烧了。
        const emptyMsg: Record<string, unknown> = { role: "assistant", content: "" };
        emptyMsg.reasoning_content = fullReasoning;
        if (characterCard) {
          emptyMsg.speakerId = characterCard.id;
          emptyMsg.speakerName = characterCard.name;
          emptyMsg.speakerIcon = characterCard.icon || "🙂";
        }
        emptyMsg._meta = replyMeta;
        session.push(core.scopeTag(emptyMsg));
        try { aiRow.rowEl.dataset.sidx = String(session.length - 1); } catch (e) { swallow("chat.app.send", e); }
        persistSessionIfEnabled();
        // 上游确实产出了（只是全在 reasoning 里），token 账不能漏记。
        if (exactUsage && typeof exactUsage.completion_tokens === "number") {
          state.totalPromptTokens += Number(exactUsage.prompt_tokens) || 0;
          state.totalCompletionTokens += Number(exactUsage.completion_tokens) || 0;
        }
        endChatTrace("empty-reply", "thinking-exhausted-budget");
        return;
      }
      if (streamFinishReason === "length") {
        domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(
          core.renderMarkdownSafe(
            "> **上游在产出任何内容前就到达了长度上限。**\n\n" +
            "没有收到正文也没有收到思考（`finish_reason: length`）。通常是最大输出长度设得过小，调高后重试即可。"
          ),
          "sanitizer:renderMarkdownSafe"
        ));
        endChatTrace("empty-reply", "length-before-content");
        return;
      }
      // 兜底：收到了帧，但既没有正文也没有思考，且 finish_reason 不是 length。
      // 不管上游出于什么原因（内容过滤、策略拦截、上游自身故障），都不能让用户看到一条空气泡——
      // 那会被空壳判定隐藏，等于什么都没发生。宁可给一句含糊但真实的话。
      {
        const stopWord = streamFinishReason === "" ? "（上游未提供 finish_reason）" : "`finish_reason: " + streamFinishReason + "`";
        domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(
          core.renderMarkdownSafe(
            "> **上游正常结束了这一轮，但没有返回任何内容。**\n\n" +
            "收到了 " + streamFrames + " 个数据帧，正文与思考都是空的（" + stopWord + "）。\n\n" +
            "可能是上游内容过滤、策略拦截，或该模型此刻异常。可以直接重试；如果反复出现，换个模型或渠道排查。"
          ),
          "sanitizer:renderMarkdownSafe"
        ));
        endChatTrace("empty-reply", "unknown-empty");
        return;
      }
    }

    const isAutoFishbowl = opts0.fishbowlMode && opts0.fishbowlMode !== "orchestrate";
    {
      const fin = await deps.services.textFormat.finalizeReply(full, {
        fullReasoning,
        extractInlineThink: (t: string) => core.extractThinkText(t),
        buildArchive: (native: unknown, inline: unknown, sentinel: unknown) => core.buildReasoningArchive(native, inline, sentinel),
        parseAffectionTag: (ch && ch.parseAffectionTag) ? (t: string) => {
          const res = ch.parseAffectionTag(t);
          return { delta: res.delta, stripped: typeof res.stripped === "string" ? res.stripped : "" };
        } : null,
        affectionActive: affection !== null,
        adjustAffection: (ch && ch.adjustActiveAffection) ? (d: unknown) => ch.adjustActiveAffection(d) : null,
        stripGroupTags: !!isAutoFishbowl || relaySlot.isGroupChatActive(),
        onRender: (t: string) => { domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(t), "sanitizer:renderMarkdownSafe")); },
        onArchive: (archive: string) => {
          if (aiRow.reasoning) {
            const rt = aiRow.reasoning.querySelector(".reasoning-text");
            if (rt) rt.textContent = archive;
            core.applyThinkDisplay(aiRow.reasoning);
          }
        },
      });
      reasonArchive = fin.reasonArchive;
      full = fin.full;
      replyForEngine = fin.replyForEngine;
      photoSig = fin.photoSig;
      photoKind = fin.photoKind;
    }

    const replyStyle = localStorage.getItem("cfw_reply_style_v1") || "default";
    if (replyStyle === "wechat") {
      aiRow.bubble.classList.remove("wechat-typing");
      const split = deps.services.textFormat.splitWechatParts(full);
      if (split.text !== full) { full = split.text; domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(full), "sanitizer:renderMarkdownSafe")); }
      if (split.parts) {
        const parts = split.parts;
        const inFishbowl = !!opts0.fishbowlMode && opts0.fishbowlMode !== "orchestrate";
        domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(parts[0]), "sanitizer:renderMarkdownSafe"));
        if (core.isNearBottom()) scrollToBottom();
        const myTailGen = state.tailGen;
        const pushTail = async () => {
          for (let i = 1; i < parts.length; i++) {
            const minDelay = inFishbowl ? 800 : 300;
            const delay = Math.max(minDelay, parts[i - 1].length * (inFishbowl ? 80 : 60));
            await new Promise((r) => setTimeout(r, delay));
            if (myTailGen !== state.tailGen) return;
            const piece = parts[i];
            const row = core.makeRow("assistant", { side: opts0.side || null });
            domSvc.setHtml(row.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(piece), "sanitizer:renderMarkdownSafe"));
            row.stats.textContent = "";
            if (ch && ch.decorateAiRow) ch.decorateAiRow(row.rowEl, characterCard);
            turnApi.setStreamingUI(row.rowEl, false);
            if (core.isNearBottom()) scrollToBottom();
          }
        };
        await pushTail();
      } else {
        domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(full), "sanitizer:renderMarkdownSafe"));
      }
    } else {
      if (full.includes("||")) {
        const merged = full.split("||").map((s) => s.trim()).filter(Boolean).join("\n");
        if (merged !== full) { full = merged; domSvc.setHtml(aiRow.bubble, domSvc.htmlTrusted(core.renderMarkdownSafe(full), "sanitizer:renderMarkdownSafe")); }
      }
    }

    const asMsg: Record<string, unknown> = { role: "assistant", content: full };
    if (reasonArchive) asMsg.reasoning_content = reasonArchive;
    if (characterCard) {
      asMsg.speakerId = characterCard.id;
      asMsg.speakerName = characterCard.name;
      asMsg.speakerIcon = characterCard.icon || "🙂";
    }
    asMsg._meta = replyMeta;
    session.push(core.scopeTag(asMsg));
    try { aiRow.rowEl.dataset.sidx = String(session.length - 1); } catch (e) { swallow("chat.app.send", e); }
    persistSessionIfEnabled();
    try { deps.services.memCore.autoWriteTurn(full, characterCard, turn.convId); } catch (e) { swallow("chat.app.send", e); }
    try { deps.services.convAutoname.refine(turn.convId, session); } catch (e) { swallow("chat.app.send", e); }
    if (photoSig != null && deps.services.chatImageText && deps.services.chatImageText.handleSignal) {
      try { deps.services.chatImageText.handleSignal({ scene: photoSig, kind: photoKind, card: characterCard, afterRow: aiRow.rowEl }); } catch (e) { swallow("chat.app.send", e); }
    }
    if (thresholdEvents && thresholdEvents.length && ch && ch.clearPendingThresholdEvents) {
      try { ch.clearPendingThresholdEvents(); } catch (e) { swallow("chat.app.send", e); }
    }

    const ms = Math.round(outEndMs - (outStartMs || outEndMs));
    const seconds = Math.max(0.001, (outEndMs - (outStartMs || outEndMs)) / 1000);
    const costLedger = deps.services.costLedger;
    if (exactUsage && typeof exactUsage.completion_tokens === "number") {
      const p = Number(exactUsage.prompt_tokens) || 0;
      const c = Number(exactUsage.completion_tokens) || 0;
      state.totalPromptTokens += p;
      state.totalCompletionTokens += c;
      if (snapshotMode === "fast") {
        const cost = turnApi.calcCost(turnApi.pricingContext(snapshotMode, snapshotModel, customProviderSnapshot), p, c, Number(exactUsage.prompt_cache_hit_tokens) || 0);
        turnApi.addTotal(cost);
        turnApi.addCostToToday(cost, p, c, snapshotModel);
        turnApi.updateCostDisplay();
      }
      const stats = costLedger.formatTurnStats({
        usage: exactUsage, seconds, ms, at: Date.now(),
        mode: snapshotMode, model: snapshotModel,
        cumPrompt: state.totalPromptTokens, cumCompletion: state.totalCompletionTokens,
        fast: snapshotMode === "fast", cumCost: turnApi.getTotal(),
      });
      aiRow.stats.textContent = stats.statsText;
      state.lastReqStats = stats.lastReqStats;
    } else {
      const outEst = core.estimateTokens(full);
      state.totalOutEstimate += outEst;
      try {
        const pEst = core.estimateTokens((reqMessages || []).map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")).join("\n"));
        turnApi.addCostToToday(0, pEst, outEst, snapshotModel, { est: true });
      } catch (e) { swallow("chat.app.send", e); }
      const stats = costLedger.formatTurnStats({
        seconds, ms, at: Date.now(),
        mode: snapshotMode, model: snapshotModel,
        outEst, totalOutEstimate: state.totalOutEstimate,
      });
      aiRow.stats.textContent = stats.statsText;
      state.lastReqStats = stats.lastReqStats;
    }

    updateSpacer();
    scrollToBottom();
    endChatTrace("done", "");
    return replyForEngine;
  }

  return { sendOne };
}
