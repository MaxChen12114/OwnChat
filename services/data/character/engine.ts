/**
 * The character engine: the active card, its per-card relation/emotion, the affection score, the
 * threshold-event queue and the one write path for cards.
 *
 * Why it is its own module: this is the stateful half — it keeps the active card and the score in
 * memory as a cache, re-reads the table on every mutation, and talks to the sibling domains only
 * through {@link CharacterPorts}. Every rule about what a save may erase, what a delete cascades and
 * when a band fires lives here; the host above it is assembly.
 *
 * Cards are opaque records. Other writers (agent tools, studio) own fields this module knows
 * nothing about, so a save normalizes only the owned fields and lets everything else ride along.
 * @module services/data/character/engine
 */
import type { AffectionTag, CharacterApi, CharacterCard, CharacterPorts, ExamplePair, RawCard } from "./types";
import { AFFECTION_INIT, AFFECTION_STAGES, EMOTIONS, RELATIONS } from "./affection";
import { cardArrOf, cardRecOf, cardStrOf, cardTrimmed } from "./values";
import { normalizeCardSpec } from "../../../core/card-spec";

const KEY_ACTIVE_ID = "tavern_active_char_id";
const KEY_RELATION = "tavern_active_relation";
const KEY_EMOTION = "tavern_active_emotion";
/** Queue of threshold instructions waiting to be injected; one shot each. */
const KEY_PENDING_EVENTS = "tavern_aff_pending_v1";
/** Per-card set of already-fired thresholds, so a band only fires once. */
const KEY_TRIGGERED_PREFIX = "tavern_aff_triggered_";
const KEY_CHAR_CAPS = "cfw_char_caps_v1";

/**
 * Strip a trailing hidden score tag `[好感+N]` / `[好感-N]` off a model reply.
 * Only the last match counts, the step is clamped to 0..50, and the stripped text loses the tag
 * plus any whitespace it left behind at the end.
 * @param text - the raw reply; anything that is not a non-empty string is returned untouched with `delta: 0`.
 * @returns The delta and the text with every tag removed, not just the last one.
 */
export function affectionTagOf(text: unknown): AffectionTag {
  if (!text || typeof text !== "string") return { delta: 0, stripped: text };
  const re = /\[\s*好感\s*([+\-])\s*(\d{1,2})\s*\]/g;
  let hit: RegExpExecArray | null = null;
  let m: RegExpExecArray | null = re.exec(text);
  while (m !== null) {
    hit = m;
    m = re.exec(text);
  }
  if (hit === null) return { delta: 0, stripped: text };
  const sign = hit[1] === "-" ? -1 : 1;
  const step = Math.min(50, Math.max(0, parseInt(hit[2], 10) || 0));
  return { delta: sign * step, stripped: text.replace(re, "").replace(/\s+$/, "") };
}

/**
 * Create the character layer. It keeps the active card and its affection score in memory as a
 * cache; the card table itself is re-read on every mutation, so a second tab's write wins.
 * @param ports - storage, card store, change event, clock and the sibling-domain hooks.
 * @returns The public surface. Reads never throw; a failed write rejects only when the caller
 * awaits it, and the change event still fires so listeners resync.
 */
export function buildCharacter(ports: CharacterPorts): CharacterApi {
  const storage = ports.storage;
  const cards = ports.cards;

  let active: RawCard | null = null;
  let affection: number | null = null;
  let allCards: RawCard[] = [];

  /** Parse a stored JSON value; corrupt or missing data degrades to `null`, never to a throw. */
  function readJson(key: string): unknown {
    const raw = storage.getItem(key);
    if (raw === null || raw === "") return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  /** Same as {@link readJson}, but a non-array result collapses to an empty array. */
  function readJsonArray(key: string): unknown[] {
    return cardArrOf(readJson(key));
  }

  /** The card-id-keyed map used by relation and emotion; a bare string predates the map format. */
  function kvMap(key: string): Record<string, unknown> | null {
    return cardRecOf(readJson(key));
  }

  /** Pre-map format: a plain string, recognised by not starting with "{". */
  function kvLegacy(key: string): string | null {
    const v = storage.getItem(key);
    return v !== null && v !== "" && v.charAt(0) !== "{" ? v : null;
  }

  function currentCardId(): string {
    return storage.getItem(KEY_ACTIVE_ID) || "";
  }

  function findCard(id: string): RawCard | null {
    for (let i = 0; i < allCards.length; i++) {
      if (allCards[i]["id"] === id) return allCards[i];
    }
    return null;
  }

  function isAffectionOn(): boolean {
    return active !== null && active["enableAffection"] !== false;
  }

  async function refresh(): Promise<void> {
    allCards = await cards.all();
    const id = currentCardId();
    if (id === "") {
      active = null;
      affection = null;
      return;
    }
    active = findCard(id);
    if (active === null) {
      // The id points at a card that is gone; drop it so the next read does not repeat the lookup
      storage.removeItem(KEY_ACTIVE_ID);
      affection = null;
      return;
    }
    const stored = await cards.getAffection(active["id"]);
    affection = stored === null ? AFFECTION_INIT : stored;
  }

  function getActiveCard(): RawCard | null {
    return active;
  }

  /**
   * Switch the active card and notify. The multi-agent scene is told as well, because picking a
   * card in the panel is how a scene gets its first member.
   */
  function setActiveId(id: string): void {
    if (id !== "") {
      storage.setItem(KEY_ACTIVE_ID, id);
      ports.onSceneAdd(id);
    } else {
      storage.removeItem(KEY_ACTIVE_ID);
    }
    void refresh().then(ports.notify);
  }

  function getActiveRelation(): string {
    const map = kvMap(KEY_RELATION);
    const v = map !== null ? cardStrOf(map[currentCardId()]) : kvLegacy(KEY_RELATION) || "";
    return RELATIONS.indexOf(v) >= 0 ? v : "default";
  }

  /** Validates against the enum before writing; unknown input silently becomes `default`. */
  function setActiveRelation(key: string): void {
    const val = RELATIONS.indexOf(key) >= 0 ? key : "default";
    const map = kvMap(KEY_RELATION) || {};
    map[currentCardId()] = val;
    storage.setItem(KEY_RELATION, JSON.stringify(map));
    ports.notify();
  }

  function getActiveEmotion(): string {
    const map = kvMap(KEY_EMOTION);
    const v = map !== null ? cardStrOf(map[currentCardId()]) : kvLegacy(KEY_EMOTION) || "";
    return v !== "" ? v : "neutral";
  }

  /**
   * Store free-form emotion text for the active card. Unlike relation there is no enum gate: the
   * worker accepts any string, and only a blank one falls back to `neutral`.
   */
  function setActiveEmotion(emotion: unknown): void {
    const raw = emotion === null || emotion === undefined ? "neutral" : String(emotion);
    const v = raw.trim() !== "" ? raw.trim() : "neutral";
    const map = kvMap(KEY_EMOTION) || {};
    map[currentCardId()] = v;
    storage.setItem(KEY_EMOTION, JSON.stringify(map));
    ports.notify();
  }

  function getActiveAffection(): number | null {
    return isAffectionOn() ? affection : null;
  }

  function getPendingThresholdEvents(): unknown[] {
    return readJsonArray(KEY_PENDING_EVENTS);
  }

  function clearPendingThresholdEvents(): void {
    storage.removeItem(KEY_PENDING_EVENTS);
  }

  function resetThresholdTriggers(cardId: string): void {
    if (cardId !== "") storage.removeItem(KEY_TRIGGERED_PREFIX + cardId);
  }

  /**
   * Record a band crossing. A band fires once per card: the fired `at` values live in a per-card
   * key, and a reset is what clears them. A threshold without a usable `at` or `instruction` is
   * ignored rather than defaulted, because injecting an empty instruction is worse than silence.
   */
  function collectThresholdEvents(card: RawCard, before: number, after: number): void {
    const list = cardArrOf(card["affectionThresholds"]);
    if (list.length === 0) return;
    const cardId = String(card["id"]);
    const key = KEY_TRIGGERED_PREFIX + cardId;
    const fired = readJsonArray(key);
    const fresh: Record<string, unknown>[] = [];
    for (let i = 0; i < list.length; i++) {
      const th = cardRecOf(list[i]);
      if (th === null) continue;
      const at = th["at"];
      const instruction = cardTrimmed(th["instruction"]);
      if (typeof at !== "number" || instruction === "") continue;
      if (fired.indexOf(at) >= 0) continue;
      const dir = cardStrOf(th["dir"]) || "up";
      const upCross = before < at && after >= at;
      const downCross = before > at && after <= at;
      const crossed =
        (dir === "up" && upCross) || (dir === "down" && downCross) || (dir === "both" && (upCross || downCross));
      if (!crossed) continue;
      fresh.push({ cardId: cardId, at: at, instruction: instruction });
      fired.push(at);
    }
    if (fresh.length === 0) return;
    storage.setItem(key, JSON.stringify(fired));
    const pending = readJsonArray(KEY_PENDING_EVENTS);
    for (let i = 0; i < fresh.length; i++) pending.push(fresh[i]);
    storage.setItem(KEY_PENDING_EVENTS, JSON.stringify(pending));
  }

  /**
   * Set the active card's score. No-ops without an active card or with the affection system off,
   * so a stale panel cannot write to a card the user just switched away from.
   * @param value - coerced with `Number`, rounded and clamped to 0..100; junk lands on 0.
   */
  async function setActiveAffection(value: unknown): Promise<void> {
    if (active === null || !isAffectionOn()) return;
    const before = typeof affection === "number" ? affection : AFFECTION_INIT;
    const after = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    affection = after;
    await cards.putAffection(active["id"], after);
    ports.onCharsDirty();
    collectThresholdEvents(active, before, after);
    ports.notify();
  }

  async function adjustActiveAffection(delta: unknown): Promise<void> {
    if (!isAffectionOn()) return;
    const cur = typeof affection === "number" ? affection : AFFECTION_INIT;
    await setActiveAffection(cur + (Number(delta) || 0));
  }

  /** Back to the initial score, and the fired-band record is cleared so the story can replay. */
  async function resetActiveAffection(): Promise<void> {
    if (active === null || !isAffectionOn()) return;
    resetThresholdTriggers(String(active["id"]));
    await setActiveAffection(AFFECTION_INIT);
  }

  function listAllCards(): RawCard[] {
    return allCards.slice();
  }

  function getAllCards(): Promise<RawCard[]> {
    return cards.all();
  }

  /**
   * The single write path for cards, shared by the panel, the prompt editor, the agent tools and
   * studio. It normalizes the owned fields, keeps `rules` at three slots and `exampleQA` at two,
   * and re-reads the table afterwards so the in-memory copy matches disk.
   * @param input - an untrusted card-shaped value; a missing name rejects with a user-facing message.
   * @returns The card as written, including the generated `u_<base36>` id when none was supplied.
   */
  async function saveCard(input: unknown): Promise<CharacterCard> {
    const src = cardRecOf(input);
    if (src === null) throw new Error("invalid card");
    const name = cardTrimmed(src["name"]);
    if (name === "") throw new Error("角色名不能为空");
    const exampleQA: ExamplePair[] = [];
    const rawQA = cardArrOf(src["exampleQA"]);
    for (let i = 0; i < rawQA.length && i < 2; i++) {
      const pair = cardRecOf(rawQA[i]);
      exampleQA.push({
        user: pair === null ? "" : pair["user"] || "",
        character: pair === null ? "" : pair["character"] || "",
      });
    }
    const card: CharacterCard = {
      id: cardStrOf(src["id"]) || "u_" + ports.now().toString(36),
      name: name,
      gender: cardStrOf(src["gender"]),
      age: cardStrOf(src["age"]),
      identity: cardStrOf(src["identity"]),
      scenario: cardStrOf(src["scenario"]),
      icon: cardStrOf(src["icon"]) || "🙂",
      enableAffection: src["enableAffection"] !== false,
      personality: cardStrOf(src["personality"]),
      speakingStyle: cardStrOf(src["speakingStyle"]),
      rules: cardArrOf(src["rules"]).slice(0, 3),
      openingLine: cardStrOf(src["openingLine"]),
      exampleQA: exampleQA,
      affectionThresholds: cardArrOf(src["affectionThresholds"]),
      avatar: cardStrOf(src["avatar"]),
      spec: normalizeCardSpec(src["spec"]),
    };
    // The panel relies on fixed slots; a card with fewer would render empty inputs out of range
    while (card.rules.length < 3) card.rules.push("");
    while (card.exampleQA.length < 2) card.exampleQA.push({ user: "", character: "" });
    await cards.put(card);
    ports.onCardMetaBump(card.id);
    await refresh();
    ports.notify();
    return card;
  }

  /**
   * Remove everything the card left behind: the affection row, the fired-band record, queued
   * threshold events, its scene slot, its capability entry and its memory namespace.
   * Lorebook entries are unbound rather than deleted, because the text is usually worth keeping.
   */
  async function cascadeCleanupCard(id: string): Promise<void> {
    if (id === "") return;
    await cards.removeAffection(id);
    storage.removeItem(KEY_TRIGGERED_PREFIX + id);
    const pending = readJsonArray(KEY_PENDING_EVENTS);
    const left: unknown[] = [];
    for (let i = 0; i < pending.length; i++) {
      const ev = cardRecOf(pending[i]);
      if (ev === null || ev["cardId"] !== id) left.push(pending[i]);
    }
    if (left.length > 0) storage.setItem(KEY_PENDING_EVENTS, JSON.stringify(left));
    else storage.removeItem(KEY_PENDING_EVENTS);
    ports.onSceneRemove(id);
    const capsRaw = readJson(KEY_CHAR_CAPS);
    const caps = cardRecOf(capsRaw);
    if (caps !== null && Object.prototype.hasOwnProperty.call(caps, id)) {
      delete caps[id];
      storage.setItem(KEY_CHAR_CAPS, JSON.stringify(caps));
    }
    await ports.onCardMemoryRemove(id);
    ports.onLorebookUnbind(id);
  }

  /**
   * Delete a card and its dependants. Clearing the active card goes through {@link setActiveId}
   * so the "no active card" state reaches every listener by the same path as a manual clear.
   */
  async function deleteCard(id: string): Promise<void> {
    if (id === "") return;
    await cards.remove(id);
    ports.onCardTombstone(id);
    await cascadeCleanupCard(id);
    if (currentCardId() === id) setActiveId("");
    else {
      await refresh();
      ports.notify();
    }
  }

  /** Re-read and notify; the panel redraw is the wiring's business, since only it owns the DOM. */
  async function reload(): Promise<void> {
    await refresh();
    ports.notify();
  }

  return {
    refresh: refresh,
    getActiveCard: getActiveCard,
    setActiveId: setActiveId,
    getActiveRelation: getActiveRelation,
    setActiveRelation: setActiveRelation,
    getActiveEmotion: getActiveEmotion,
    setActiveEmotion: setActiveEmotion,
    getActiveAffection: getActiveAffection,
    setActiveAffection: setActiveAffection,
    adjustActiveAffection: adjustActiveAffection,
    resetActiveAffection: resetActiveAffection,
    parseAffectionTag: affectionTagOf,
    listAllCards: listAllCards,
    getAllCards: getAllCards,
    saveCard: saveCard,
    deleteCard: deleteCard,
    getPendingThresholdEvents: getPendingThresholdEvents,
    clearPendingThresholdEvents: clearPendingThresholdEvents,
    resetThresholdTriggers: resetThresholdTriggers,
    reload: reload,
    relations: RELATIONS,
    builtinEmotions: EMOTIONS,
    affectionStages: AFFECTION_STAGES,
    affectionInit: AFFECTION_INIT,
  };
}
