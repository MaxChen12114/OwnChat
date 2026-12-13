/**
 * Group relay, @-mentions and the peer-character actions: the loop that hands a reply to the next
 * character, the scheduled barge-in, and the three "other characters" operations the agent's tools
 * expose (meeting, whisper, stage invitation).
 *
 * The decisions (tag grammar, name matching, relay timing) live in services/conv and the peer
 * services; this file keeps the page state they need and the sendOne hand-off.
 *
 * @module services/chat/app/relay
 */
import type { AppDeps } from "./deps";
import type { AppState } from "./state";
import type { CoreApi } from "./core";
import type { TurnApi } from "./turn";
import type { UiApi } from "./ui";
import type { SendApi } from "./send";

type Card = Record<string, unknown>;

export interface RelayApi {
  isGroupChatActive(): boolean;
  matchSceneCardByName(hint: string): Card | null;
  parseAtMentions(text: string): unknown[];
  groupChatInjection(speakerCard: Card | null): string;
  runAutoRelay(seedReply: unknown, seedSpeaker: unknown): Promise<void>;
  continueGroupChat(reply: unknown, card: Card | null): Promise<void>;
  pushUserMessageOnly(text: string): void;
  runCharacterAgent(card: Card, brief: string, opts?: unknown): Promise<unknown>;
  oneShot(opts: Record<string, unknown>): Promise<unknown>;
  callPeerModel(card: Card, view: unknown, brief: string): Promise<unknown>;
  runPeerMeeting(opts: unknown): Promise<unknown>;
  whisperTo(opts: unknown): unknown;
  inviteCharacterToTimeline(opts: unknown): Promise<unknown>;
}

function isRec(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function mountRelay(deps: AppDeps, state: AppState, core: CoreApi, turn: TurnApi, ui: UiApi, send: SendApi): RelayApi {
  const groupChat = deps.services.groupChat;
  const LS_AUTO_RELAY = groupChat.LS_AUTO_RELAY;
  const LS_RANDOM_BARGE = groupChat.LS_RANDOM_BARGE;
  const MAX_AUTO_STREAK = groupChat.MAX_AUTO_STREAK;

  function autoRelayEnabled() { return groupChat.autoRelayOn(localStorage.getItem(LS_AUTO_RELAY)); }
  function randomBargeChance() { return groupChat.randomBargeChance(localStorage.getItem(LS_RANDOM_BARGE)); }

  function sceneCards(): Card[] {
    const multi = deps.services.multi;
    let cards: Card[] = [];
    try {
      if (multi && multi.getSceneCards) {
        for (const card of multi.getSceneCards()) if (isRec(card)) cards.push(card);
      }
    } catch (e) { swallow("chat.app.relay", e); }
    return cards;
  }

  function isGroupChatActive() {
    // Agent mode turns the group machinery off: the timeline still has one voice, and peers only
    // appear inside a meeting or an explicit stage invitation.
    const multi = deps.services.multi;
    let count = 0;
    try { count = (multi && multi.getSceneCards ? multi.getSceneCards() : []).length; } catch (e) { swallow("chat.app.relay", e); }
    const fishbowl = deps.services.fishbowl;
    return groupChat.isGroupChatActive({
      agentMode: ui.isAgentModeOn(),
      multi: !!(multi && multi.isMulti && multi.isMulti()),
      sceneCount: count,
      fishbowlMode: fishbowl && fishbowl.getMode ? fishbowl.getMode() : "orchestrate",
    });
  }

  function matchSceneCardByName(hint: string): Card | null {
    let cards: Card[] = [];
    try { cards = sceneCards(); } catch (e) { return null; }
    const hit = groupChat.matchCardByName(cards, hint);
    return isRec(hit) ? hit : null;
  }

  function parseAtMentions(text: string) {
    if (!text || !isGroupChatActive()) return [];
    return groupChat.parseMentions(text, sceneCards());
  }

  function groupChatInjection(speakerCard: Card | null) {
    if (!isGroupChatActive()) return "";
    let names: string[] = [];
    try { names = sceneCards().map((c) => String(c.name || "")).filter(Boolean); } catch (e) { swallow("chat.app.relay", e); }
    return groupChat.groupChatInjection(names, speakerCard ? String(speakerCard.name || "当前角色") : "当前角色");
  }

  async function runAutoRelay(seedReply: unknown, seedSpeaker: unknown) {
    if (state.autoBusy) return;
    if (!isGroupChatActive() || !autoRelayEnabled()) return;
    state.autoBusy = true;
    const subset = core.groupOnlineMode() === "subset";
    const autoRelay = deps.services.autoRelay;
    try {
      let reply = seedReply;
      let lastCard: Card | null = isRec(seedSpeaker) ? seedSpeaker : null;
      let streak = 0;
      while (streak < MAX_AUTO_STREAK) {
        if (!isGroupChatActive()) break;
        let nextCard: Card | null = null;
        try {
          const summon = reply ? autoRelay.summonName(reply) : null;
          const multi = deps.services.multi;
          if (summon && multi && multi.summonByName) {
            const sceneCard = multi.summonByName(summon);
            if (isRec(sceneCard) && (!lastCard || sceneCard.id !== lastCard.id)) nextCard = sceneCard;
          }
        } catch (e) { swallow("chat.app.relay", e); }
        try {
          const fishbowl = deps.services.fishbowl;
          const tags = (!nextCard && fishbowl && fishbowl.parseTags) ? fishbowl.parseTags(String(reply || "")) : null;
          if (tags && tags.next) {
            const hit = matchSceneCardByName(tags.next);
            if (hit && (!lastCard || hit.id !== lastCard.id)) nextCard = hit;
          }
        } catch (e) { swallow("chat.app.relay", e); }
        if (!nextCard && Math.random() * 100 < randomBargeChance()) {
          const picked = autoRelay.pickBargeCard(sceneCards(), lastCard && lastCard.id, Math.random());
          if (isRec(picked)) nextCard = picked;
        }
        if (!nextCard) break;
        streak++;
        if (subset) {
          if (autoRelay.subsetDrops(streak, Math.random())) break;
          if (core.pacingEnabled()) core.showTyping(String(nextCard.name || ""));
          await new Promise((r) => setTimeout(r, autoRelay.relayDelayMs({ subset: true, pacing: false, baseDelay: 0, random: Math.random() })));
          core.hideTyping();
        } else {
          if (core.pacingEnabled()) {
            core.showTyping(String(nextCard.name || ""));
            await new Promise((r) => setTimeout(r, autoRelay.relayDelayMs({ subset: false, pacing: true, baseDelay: core.pacingBaseDelay(), random: Math.random() })));
            core.hideTyping();
          } else {
            await new Promise((r) => setTimeout(r, autoRelay.relayDelayMs({ subset: false, pacing: false, baseDelay: 0, random: Math.random() })));
          }
        }
        if (!isGroupChatActive()) break;
        reply = await send.sendOne({ allowEmptyText: true, asCard: nextCard });
        if (reply == null) break;
        lastCard = nextCard;
      }
    } finally {
      state.autoBusy = false;
      core.hideTyping();
    }
  }
  function continueGroupChat(reply: unknown, card: Card | null) { return runAutoRelay(reply, card); }

  const peerCalls = deps.services.peerCalls.create({
    signal: () => state.currentController,
    mode: () => state.currentMode,
    modelFallback: () => (deps.dom.modelSel ? deps.dom.modelSel.value : undefined),
    useBuiltin: () => state.useBuiltin,
    promptEnabled: () => state.promptEnabled,
    customPrompt: () => { try { return localStorage.getItem("cfw_custom_prompt_v1") || ""; } catch (e) { return ""; } },
    extraPrompts: (mode: string, card: Card) => ui.getExtraSystemPrompts(mode, card),
    promptProfile: ui.promptProfile,
    providerId: () => ui.activeProviderIdPayload(),
    formatError: (t: string) => ui.formatChatErrorBody(t),
    usage: (p: number, c: number, ca: number, modelUsed: string, byo: unknown) => {
      const cost = turn.calcCost(turn.pricingContext(state.currentMode, modelUsed, isRec(byo) ? byo : undefined), p, c, ca);
      turn.addTotal(cost);
      turn.addCostToToday(cost, p, c, modelUsed);
      state.totalPromptTokens += p;
      state.totalCompletionTokens += c;
      if (cost > 0) turn.updateCostDisplay();
    },
  });
  const runCharacterAgent = (card: Card, brief: string, opts?: unknown) => peerCalls.runCharacterAgent(card, brief, opts);
  const oneShot = (opts: Record<string, unknown>) => peerCalls.oneShot(opts);
  const callPeerModel = (card: Card, view: unknown, brief: string) => peerCalls.callPeerModel(card, view, brief);

  const peerActions = deps.services.peerActions.create({
    cardByName: (name: unknown) => peerCalls.cardByName(name),
    cfg: () => peerCalls.cfg(),
    callPeerModel: (card: Card, view: unknown, brief: string) => peerCalls.callPeerModel(card, view, brief),
    runCharacterAgent: (card: Card, brief: string) => peerCalls.runCharacterAgent(card, brief),
    councilPush: (fn: string, args: unknown[]) => peerCalls.councilPush(fn, args),
    getSession: () => state.session,
    scopeKey: () => core.currentScopeKey(),
    // A tool call belongs to the turn that issued it. A background turn keeps running after the user
    // switches away, so reading the visible conversation wrote whispers/invites into the wrong
    // transcript (bytes, scope stamp and sidx all wrong). Prefer the turn's own session.
    resolveTarget: (ctx: unknown) => {
      const c = isRec(ctx) ? ctx : {};
      const turn = c.__turn as { session?: unknown[]; convId?: string } | undefined;
      if (turn && Array.isArray(turn.session)) {
        const convId = typeof turn.convId === "string" ? turn.convId : "";
        // Mirror currentScopeKey's group branch, but for the turn's own conversation instead of
        // whichever one is on screen.
        let scope = "";
        try { scope = convId && isGroupChatActive() ? "group:" + convId : ""; } catch (e) { scope = ""; }
        return { session: turn.session, scope: scope || core.currentScopeKey() };
      }
      return null;
    },
    scopeTagMsg: (m: Record<string, unknown>) => core.scopeTag(m),
    speakerView: (opts: { scope: string; card: Card | null }) => core.selectSpeakerView(state.session, opts),
    getSceneCards: () => sceneCards(),
    // Reads the button, not the storage switch: the two sources differ on purpose.
    agentStageMode: () => {
      try {
        const b = document.getElementById("agentModeBtn");
        return !!(b && b.getAttribute("aria-pressed") === "true");
      } catch (e) { return false; }
    },
    cleanText: (t: string) => core.stripResidualMarkup(core.stripJailbreakPrefix(core.stripThinkBlocks(t))),
    renderMarkdown: (t: string) => core.renderMarkdownSafe(t),
    makeRow: (role: string) => core.makeRow(role),
    decorateAiRow: (rowEl: unknown, card: Card) => {
      try {
        const svc = deps.services.character;
        if (svc && svc.decorateAiRow) svc.decorateAiRow(rowEl, card);
      } catch (e) { swallow("chat.app.relay", e); }
    },
    setStreaming: (rowEl: unknown, on: boolean) => turn.setStreamingUI(rowEl, on),
    persist: () => { try { core.persistSessionIfEnabled(); } catch (e) { swallow("chat.app.relay", e); } },
    updateSpacer: () => core.updateSpacer(),
    scrollToBottom: () => core.scrollToBottom(),
    memBuildInjection: async (cid: unknown, brief: string) => {
      try {
        const memory = deps.services.memCore;
        if (memory && typeof memory.buildInjection === "function") return (await memory.buildInjection(String(cid), brief)) || "";
      } catch (e) { swallow("chat.app.relay", e); }
      return "";
    },
    memEnabled: () => {
      try {
        const memory = deps.services.memCore;
        return !!(memory && memory.enabled && memory.enabled());
      } catch (e) { return false; }
    },
    memRemember: (text: string, opts?: Record<string, unknown>) => {
      try { deps.services.memCore.remember(text, opts); } catch (e) { swallow("chat.app.relay", e); }
    },
    memPutFacts: (cid: unknown, facts: unknown[], opts?: Record<string, unknown>) => {
      try { deps.services.memCore.putFacts(String(cid), facts, opts); } catch (e) { swallow("chat.app.relay", e); }
    },
  });
  const runPeerMeeting = (opts: unknown) => peerActions.runPeerMeeting(opts);
  const whisperTo = (opts: unknown) => peerActions.whisperTo(opts);
  const inviteCharacterToTimeline = (opts: unknown) => peerActions.inviteCharacterToTimeline(opts);

  function pushUserMessageOnly(text: string) {
    const attachments = core.takeAttachments();
    const userRow = core.makeRow("user");
    if (text) userRow.bubble.textContent = text;
    core.renderAttachmentsInto(userRow.bubble, attachments);
    core.applyUserFold(userRow.bubble);
    const inEst = core.estimateTokens(text) + core.attFileTokens(attachments);
    state.totalInEstimate += inEst;
    const totalInEstimate = state.totalInEstimate;
    userRow.stats.textContent = `Input(估算): ≈${inEst} | Total In(估算): ≈${totalInEstimate}`;
    state.session.push(core.scopeTag(Object.assign({ role: "user", content: text }, core.attMeta(attachments))));
    try { userRow.rowEl.dataset.sidx = String(state.session.length - 1); } catch (e) { swallow("chat.app.relay", e); }
    core.persistSessionIfEnabled();
    try { deps.services.convAutoname.local(core.activeConvId(), text); } catch (e) { swallow("chat.app.relay", e); }
  }

  return {
    isGroupChatActive,
    matchSceneCardByName,
    parseAtMentions,
    groupChatInjection,
    runAutoRelay,
    continueGroupChat,
    pushUserMessageOnly,
    runCharacterAgent,
    oneShot,
    callPeerModel,
    runPeerMeeting,
    whisperTo,
    inviteCharacterToTimeline,
  };
}
