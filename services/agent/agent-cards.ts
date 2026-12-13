/**
 * Agent cards — the reusable agent definitions the orchestration console edits.
 *
 * A card is DATA, not a running agent: a stable id, a display name, an optional model, an optional
 * tool whitelist, an optional scope (paths / topics / free note) and an optional system prompt.
 * Phase 3 compiles cards into workflow steps; this module only owns the stored shape and its rules.
 *
 * Why it mirrors `conv-claims.ts` instead of inventing a store: that module already establishes the
 * house pattern — pure parse/validate functions plus a factory over small ports, so the page wiring
 * supplies localStorage and every rule stays testable in Node. Nothing here reads `window`.
 *
 * Three rules that have bitten this repository before:
 *   · `read()` hands back the RAW STRING from localStorage (see settings-agent-tools.readJson), so
 *     {@link parseAgentCards} does its own JSON.parse and degrades garbage to an empty list. A
 *     corrupt value must never throw while the console is rendering.
 *   · `id` is the identity: non-empty, unique in the list, and a write with an existing id UPDATES
 *     that card instead of appending a second one.
 *   · a model that left the pool is KEPT and marked `stale`; a tool name that does not exist in the
 *     tool list is REJECTED with a reason. They differ because a stale model still describes what
 *     the owner chose (and may come back), while a typo in a capability is a defect that would
 *     silently never match a tool.
 * @module services/agent/agent-cards
 */

/** The one storage key. A literal, so the cfw_* registry scan can see it. */
export const AGENT_CARDS_KEY = "cfw_agent_cards_v1";

/** Bounds. Generous enough for real prompts, tight enough that one card cannot bloat localStorage. */
const MAX_ID_LEN = 120;
const MAX_NAME_LEN = 80;
const MAX_MODEL_LEN = 120;
const MAX_PATH_LEN = 200;
const MAX_TOPIC_LEN = 80;
const MAX_NOTE_LEN = 500;
const MAX_PROMPT_LEN = 20000;
const MAX_CAPABILITY = 64;
const MAX_PATHS = 32;
const MAX_TOPICS = 32;

/** The structured half of a card's scope; the free-text half is `note`. */
export interface AgentCardScope {
  /** Allowed path prefixes (read/write). */
  paths?: string[];
  /** Owned topics, as keywords. */
  topics?: string[];
  /** Free explanation, injected into the agent's system prompt. */
  note?: string;
}

/** One stored card. */
export interface AgentCard {
  /** Stable id; the identity every other structure references. */
  id: string;
  /** Display name; falls back to the id on read when blank. */
  name: string;
  /** "" = follow the conversation/top-bar chain (`resolveAgentModel`). */
  model?: string;
  /** Tool-name whitelist; empty/absent = every tool. */
  capability?: string[];
  /** Structured + free scope (owner's ruling: both, not either). */
  scope?: AgentCardScope;
  /** The agent's own system prompt. */
  prompt?: string;
}

/** A card as the UI reads it: the stored shape plus a derived verdict. */
export interface AgentCardView extends AgentCard {
  /**
   * True when `model` is non-empty and no longer exists in the current model pool. Derived on read,
   * never stored: persisting it would freeze a judgement that depends on today's pool.
   */
  stale: boolean;
}

/** The write verdict. `error` is a whole Chinese sentence, a dictionary key for the UI. */
export interface AgentCardWriteResult {
  ok: boolean;
  error?: string;
  card?: AgentCard;
}

/** The ports the page wiring supplies. Reads return the raw stored string on purpose. */
export interface AgentCardsPorts {
  /** The raw localStorage value (string) or null. */
  read(): unknown;
  /** Persist the JSON text. */
  write(raw: string): void;
  /**
   * The authoritative tool names, or null when the manifest is absent. Absent means "cannot
   * validate", not "no tools": rejecting every capability because the manifest script failed to
   * load would make the editor unusable for a reason unrelated to the card.
   */
  toolIds?(): readonly string[] | null;
  /** The current model pool ids, or null when the pool is not published. */
  modelIds?(): readonly string[] | null;
}

/** The bound store the pane and (phase 3) the workflow runner call. */
export interface AgentCardsApi {
  readonly KEY: string;
  readAgentCards(): AgentCardView[];
  writeAgentCard(card: unknown): AgentCardWriteResult;
  deleteAgentCard(id: unknown): boolean;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** `unknown` → a plain record, or null for anything that is not an object. */
function recOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

/**
 * A string list: trim, drop empties and duplicates, cap the per-item length and the item count.
 * @param value - the raw field.
 * @param maxLen - per-item cap.
 * @param maxItems - item-count cap.
 * @returns The clean list, or null when the field is not an array at all.
 */
function stringListOf(value: unknown, maxLen: number, maxItems: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (let i = 0; i < value.length && out.length < maxItems; i++) {
    const item = textOf(value[i]).slice(0, maxLen);
    if (item && out.indexOf(item) < 0) out.push(item);
  }
  return out;
}

/**
 * Sanitize one raw card into the stored shape.
 *
 * Returns an error string instead of a partial card: a half-written card (an id with a dropped
 * capability) is worse than a refused save, because the owner cannot tell what was lost.
 * @param raw - one entry from the stored array (or a card the pane built).
 * @returns The canonical card, or a human-readable reason.
 */
export function sanitizeAgentCard(raw: unknown): { card: AgentCard } | { error: string } {
  const rec = recOf(raw);
  if (!rec) return { error: "卡片必须是一个对象" };
  const id = textOf(rec.id);
  if (!id) return { error: "id 不能为空（智能体卡片的稳定标识）" };
  const card: AgentCard = {
    id: id.slice(0, MAX_ID_LEN),
    name: textOf(rec.name).slice(0, MAX_NAME_LEN) || id.slice(0, MAX_ID_LEN),
  };
  const model = textOf(rec.model).slice(0, MAX_MODEL_LEN);
  if (model) card.model = model;
  if (rec.capability !== undefined) {
    const capability = stringListOf(rec.capability, MAX_NAME_LEN, MAX_CAPABILITY);
    if (!capability) return { error: "能力（capability）必须是工具名数组" };
    if (capability.length) card.capability = capability;
  }
  if (rec.scope !== undefined) {
    const scopeRec = recOf(rec.scope);
    if (!scopeRec) return { error: "负责范围（scope）必须是一个对象" };
    const scope: AgentCardScope = {};
    if (scopeRec.paths !== undefined) {
      const paths = stringListOf(scopeRec.paths, MAX_PATH_LEN, MAX_PATHS);
      if (!paths) return { error: "负责范围的路径（scope.paths）必须是字符串数组" };
      if (paths.length) scope.paths = paths;
    }
    if (scopeRec.topics !== undefined) {
      const topics = stringListOf(scopeRec.topics, MAX_TOPIC_LEN, MAX_TOPICS);
      if (!topics) return { error: "负责范围的话题（scope.topics）必须是字符串数组" };
      if (topics.length) scope.topics = topics;
    }
    if (scopeRec.note !== undefined) {
      const noteText = textOf(scopeRec.note).slice(0, MAX_NOTE_LEN);
      if (noteText) scope.note = noteText;
    }
    if (Object.keys(scope).length) card.scope = scope;
  }
  if (rec.prompt !== undefined) {
    const promptText = textOf(rec.prompt).slice(0, MAX_PROMPT_LEN);
    if (promptText) card.prompt = promptText;
  }
  return { card: card };
}

/**
 * Parse the raw stored value into cards.
 *
 * Total by construction: a non-string, bad JSON, a non-array top level, a non-object row, an empty
 * id and a duplicate id are all dropped — one bad row never takes the list down with it. The stored
 * order is preserved (the UI lists cards in creation order); duplicates keep the FIRST occurrence.
 * @param raw - the raw localStorage string (NOT a parsed array; see the module note).
 * @returns The usable cards, each in canonical shape.
 */
export function parseAgentCards(raw: unknown): AgentCard[] {
  if (typeof raw !== "string" || !raw) return [];
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: AgentCard[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < parsed.length; i++) {
    const result = sanitizeAgentCard(parsed[i]);
    if ("error" in result) continue;
    const card = result.card;
    if (seen.has(card.id)) continue;
    seen.add(card.id);
    out.push(card);
  }
  return out;
}

/**
 * Build the store over its ports. Every operation is read -> pure -> write, so two panes (and the
 * future workflow runner) always agree about what is stored instead of caching a copy.
 * @param ports - localStorage plus the two live pools used for validation.
 * @returns The store the console calls.
 */
export function createAgentCards(ports: AgentCardsPorts): AgentCardsApi {
  function readAll(): AgentCard[] {
    try {
      return parseAgentCards(ports.read());
    } catch (e) {
      return [];
    }
  }
  function writeAll(cards: AgentCard[]): void {
    try {
      ports.write(JSON.stringify(cards));
    } catch (e) {
      /* quota: this call's result still stands, the next save retries */
    }
  }
  function toolIdsNow(): readonly string[] | null {
    if (typeof ports.toolIds !== "function") return null;
    try {
      const ids = ports.toolIds();
      return Array.isArray(ids) ? ids : null;
    } catch (e) {
      return null;
    }
  }
  function modelIdsNow(): readonly string[] | null {
    if (typeof ports.modelIds !== "function") return null;
    try {
      const ids = ports.modelIds();
      return Array.isArray(ids) ? ids : null;
    } catch (e) {
      return null;
    }
  }

  return {
    KEY: AGENT_CARDS_KEY,
    readAgentCards: function (): AgentCardView[] {
      const models = modelIdsNow();
      const cards = readAll();
      const out: AgentCardView[] = [];
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        out.push({
          id: card.id,
          name: card.name,
          model: card.model,
          capability: card.capability ? card.capability.slice() : undefined,
          scope: card.scope ? Object.assign({}, card.scope) : undefined,
          prompt: card.prompt,
          stale: !!card.model && !!models && models.indexOf(card.model) < 0,
        });
      }
      return out;
    },
    writeAgentCard: function (card: unknown): AgentCardWriteResult {
      const result = sanitizeAgentCard(card);
      if ("error" in result) return { ok: false, error: result.error };
      const clean = result.card;
      const tools = toolIdsNow();
      if (tools && clean.capability) {
        for (let i = 0; i < clean.capability.length; i++) {
          const name = clean.capability[i];
          if (tools.indexOf(name) < 0) {
            return { ok: false, error: "工具名不在工具清单里：" + name };
          }
        }
      }
      const cards = readAll();
      let replaced = false;
      for (let i = 0; i < cards.length; i++) {
        if (cards[i].id === clean.id) {
          cards[i] = clean;
          replaced = true;
          break;
        }
      }
      if (!replaced) cards.push(clean);
      writeAll(cards);
      return { ok: true, card: clean };
    },
    deleteAgentCard: function (id: unknown): boolean {
      const key = textOf(id);
      if (!key) return false;
      const cards = readAll();
      const kept = cards.filter(function (card) { return card.id !== key; });
      if (kept.length === cards.length) return false;
      writeAll(kept);
      return true;
    },
  };
}
