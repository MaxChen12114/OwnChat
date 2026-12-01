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
    const snapshotModel = customProviderSnapshot ? String(customProviderSnapshot.model) : deps.dom.modelSel.value;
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
      await deps.services.chatStream.readSse(res, (jsonStr: string) => {
        try {
          const parsed = JSON.parse(jsonStr);
          if (parsed.usage) exactUsage = parsed.usage;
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
