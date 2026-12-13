/**
 * The agent control console's pure rules: how a raw facade result becomes the rows the panes draw.
 *
 * Why they live apart from the DOM: `listConversations()` returns `unknown[]`, the model maps are
 * JSON out of localStorage and the claim table is another facade's `unknown`. The old settings
 * cards parsed all three inline, which is why a broken shape showed "no conversations" instead of
 * a diagnosable row. Each projection here is total — bad rows are dropped, never thrown — and the
 * port lock calls them with the same two fixtures a browser would produce, so a misnamed service
 * port cannot pass as a green test.
 *
 * The two binding chains stay separate on purpose: {@link conversationRows} and {@link agentKeys}
 * read the work side (`convId`), {@link charBindingKeys} reads the role-play side (`cid`).
 * `resolveAgentModel` never reads across, and neither does this module.
 * @module services/ui/agent-control/rules
 */

/** One work conversation row. */
export interface ConversationRow {
  convId: string;
  name: string;
  charName: string;
}

/** One role-play card row. */
export interface CharacterRow {
  cid: string;
  name: string;
}

/** One claim row, already normalized for display. */
export interface ClaimRow {
  scope: string;
  convId: string;
  agentKey: string;
  /** True when a director took the scope over (the pane prints the marker). */
  forced: boolean;
  /** Whole minutes left, floored at zero. */
  remainMin: number;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** `unknown` → a plain record, the same shape guard the rest of the repo uses. */
function recOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** `unknown` → the object rows of an array, skipping primitives. */
function objectRows(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < value.length; i++) {
    const row = value[i];
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(Object.fromEntries(Object.entries(row)));
  }
  return out;
}

/**
 * Project `appSvc.listConversations()` into rows.
 *
 * Both spellings the sidebar uses are accepted (`convId`, then the older `id`), because the
 * facade's return type is `unknown[]` and a missing conversation id is the one field that makes a
 * row useless.
 * @param raw - the facade result.
 * @returns Usable rows in the facade's order; duplicates by convId keep the first.
 */
export function conversationRows(raw: unknown): ConversationRow[] {
  const out: ConversationRow[] = [];
  const seen = new Set<string>();
  const rows = objectRows(raw);
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const convId = textOf(rec.convId) || textOf(rec.id);
    if (!convId || seen.has(convId)) continue;
    seen.add(convId);
    out.push({
      convId: convId,
      name: textOf(rec.name) || convId,
      charName: textOf(rec.charName),
    });
  }
  return out;
}

/**
 * Project `characterSvc.listAllCards()` into rows.
 * @param raw - the facade result.
 * @returns Usable rows; a card without an id is dropped.
 */
export function characterRows(raw: unknown): CharacterRow[] {
  const out: CharacterRow[] = [];
  const seen = new Set<string>();
  const rows = objectRows(raw);
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const cid = textOf(rec.id) || textOf(rec.cid);
    if (!cid || seen.has(cid)) continue;
    seen.add(cid);
    out.push({ cid: cid, name: textOf(rec.name) || cid });
  }
  return out;
}

/**
 * The per-agent keys stored under one conversation (`""` is the conversation default, not an agent).
 * @param raw - `settingsAgentTools.readConvAgentModels(convId)`.
 * @returns Non-empty keys, first-seen order.
 */
export function agentKeys(raw: unknown): string[] {
  const rec = recOf(raw);
  const out: string[] = [];
  for (const key of Object.keys(rec)) {
    const clean = key.trim();
    if (clean && textOf(rec[key]) && out.indexOf(clean) < 0) out.push(clean);
  }
  return out;
}

/**
 * The character ids that already have a role-play binding.
 * @param raw - `settingsAgentTools.readCharModels()`.
 * @returns Bound character ids, first-seen order; a binding with an empty model is dropped.
 */
export function charBindingKeys(raw: unknown): string[] {
  const rec = recOf(raw);
  const out: string[] = [];
  for (const key of Object.keys(rec)) {
    const clean = key.trim();
    if (clean && textOf(rec[key]) && out.indexOf(clean) < 0) out.push(clean);
  }
  return out;
}

/**
 * Project the live claim table into display rows.
 *
 * The table is bounded by the engine (`MAX_CLAIMS`), but the pane still caps the list so one
 * runaway agent cannot push the director checklist off screen. Expiry is shown as whole minutes,
 * matching the engine's 30-minute default rather than pretending to be precise.
 * @param raw - `convClaims.create().list()`.
 * @param cap - rows to show; the remainder is reported as a count.
 * @returns The visible rows plus how many were hidden.
 */
export function claimRows(raw: unknown, cap?: number): { rows: ClaimRow[]; hidden: number } {
  const limit = typeof cap === "number" && cap > 0 ? Math.floor(cap) : 20;
  const all: ClaimRow[] = [];
  const rows = objectRows(raw);
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const scope = textOf(rec.scope);
    if (!scope) continue;
    const remaining = typeof rec.remainingMs === "number" && isFinite(rec.remainingMs) ? Math.max(0, rec.remainingMs) : 0;
    all.push({
      scope: scope,
      convId: textOf(rec.convId) || "?",
      agentKey: textOf(rec.agentKey),
      forced: textOf(rec.forcedBy) !== "",
      remainMin: Math.round(remaining / 60000),
    });
  }
  return { rows: all.slice(0, limit), hidden: Math.max(0, all.length - limit) };
}

/**
 * Read the director list out of the stored value, defensively (the real facade already parses it;
 * this keeps a hand-made fixture honest).
 * @param raw - `settingsAgentTools.readDirectorConvs()`.
 * @returns Unique non-empty conversation ids.
 */
export function directorIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const id = textOf(raw[i]);
    if (id && out.indexOf(id) < 0) out.push(id);
  }
  return out;
}

/**
 * Read one stored reporting chain, defensively: trim, drop empties and dedupe.
 *
 * The chain is ORDER, not a set — first occurrence wins and later duplicates are dropped, because a
 * participant listed twice would render as two rows that move independently and then fight over the
 * one slot in storage.
 * @param raw - `settingsAgentTools.readAgentChain(convId)`.
 * @returns The ordered ids.
 */
export function agentChainIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const id = textOf(raw[i]);
    if (id && out.indexOf(id) < 0) out.push(id);
  }
  return out;
}

/**
 * Project the chain onto the rows the pane actually has: chain order first, then every remaining
 * row in the facade's own order. Unknown ids in the chain (a deleted conversation) are dropped.
 *
 * Keeping the projection total is what makes a stale chain harmless: it can never hide a
 * conversation, it can only decide the order of the ones that still exist.
 * @param chain - the stored order (may name rows that no longer exist).
 * @param ids - the live row ids, in display order.
 * @returns Every live id exactly once, chain-first.
 */
export function orderByChain(chain: readonly string[], ids: readonly string[]): string[] {
  const live = new Set<string>();
  for (let i = 0; i < ids.length; i++) {
    const id = textOf(ids[i]);
    if (id) live.add(id);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < chain.length; i++) {
    const id = textOf(chain[i]);
    if (!id || !live.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  for (let i = 0; i < ids.length; i++) {
    const id = textOf(ids[i]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Move one row by `delta` (-1 up, +1 down). Out-of-range moves return a copy unchanged, so the
 * caller can write unconditionally without special-casing the ends.
 * @param chain - the current order.
 * @param index - the row to move.
 * @param delta - -1 or +1; any other value is clamped to zero movement.
 * @returns A new array; the input is never mutated.
 */
export function moveInChain(chain: readonly string[], index: number, delta: number): string[] {
  const out = chain.slice();
  const step = delta < 0 ? -1 : delta > 0 ? 1 : 0;
  if (!step) return out;
  const from = Math.floor(index);
  if (!isFinite(from) || from < 0 || from >= out.length) return out;
  const to = from + step;
  if (to < 0 || to >= out.length) return out;
  const tmp = out[from];
  out[from] = out[to];
  out[to] = tmp;
  return out;
}

/**
 * One agent card, normalized for the 智能体 pane.
 *
 * `stale` is copied from the store's read verdict — this projection must not re-decide it against a
 * second copy of the model pool. Everything else is data the editor needs as plain fields.
 */
export interface AgentCardRow {
  id: string;
  name: string;
  model: string;
  stale: boolean;
  capability: string[];
  scopePaths: string[];
  scopeTopics: string[];
  scopeNote: string;
  prompt: string;
}

function stringListOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = textOf(value[i]);
    if (item && out.indexOf(item) < 0) out.push(item);
  }
  return out;
}

/**
 * Project `agentCardsSvc.readAgentCards()` into rows the pane draws.
 *
 * Total like every other projection here: the store already parses and validates, but the port is
 * `unknown`, and a row that lost its id cannot be edited or deleted — dropping it beats rendering a
 * ghost the owner can never remove. Duplicates keep the first.
 * @param raw - the store result.
 * @returns Usable rows in stored order.
 */
export function agentCardRows(raw: unknown): AgentCardRow[] {
  const out: AgentCardRow[] = [];
  const seen = new Set<string>();
  const rows = objectRows(raw);
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const id = textOf(rec.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const scope = recOf(rec.scope);
    out.push({
      id: id,
      name: textOf(rec.name) || id,
      model: textOf(rec.model),
      stale: rec.stale === true,
      capability: stringListOf(rec.capability),
      scopePaths: stringListOf(scope.paths),
      scopeTopics: stringListOf(scope.topics),
      scopeNote: textOf(scope.note),
      prompt: textOf(rec.prompt),
    });
  }
  return out;
}
