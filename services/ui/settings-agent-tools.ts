/**
 * Agent tools settings: access mode, tool profile and the tool-round ceiling.
 *
 * The write side lives in settings.js; the read side lives in services/agent/registry.ts, which
 * the kernel queries every turn. Both used to spell out the same legal-mode set and the same round
 * caps independently — a drift waiting to happen (change the ceiling in one place, forget the
 * other). The pure decisions now live here once, and `normalizeMode` / `parseRounds` are exported
 * so the registry read side can consume the exact same rule in a later cut. The selects, labels and
 * Tauri workdir block stay in the settings card.
 *
 * The two sides express "unlimited" differently on purpose: the writer deletes the key, the
 * registry reads a missing key as 1000 (the practical ceiling). This module preserves that shape;
 * unifying the read side is a separate, explicit cut.
 * @module services/ui/settings-agent-tools
 */

export const TOOLS_KEY = "cfw_agent_tools_v1";

/**
 * Per-agent model bindings. Two keys, because the two scenarios bind identity differently — the
 * owner's rule (2026-12-06):
 *
 *   · Role-play: identity is the CHARACTER, so the model rides with the card and follows it across
 *     scenes. Stored as a side map, not a card field: the card format is the Tavern standard and a
 *     private field would break import/export with other apps.
 *   · Work: identity is the CONVERSATION (one project, one studio), so the model is bound per
 *     conversation and every agent working in it inherits from there. A single collaborator may
 *     still be given an explicit exception — that is the "director picks a stronger model" case.
 *
 * Resolution order mirrors ZCode's subagent chain: most specific first, then the enclosing scope,
 * then whatever the page has selected. Empty/absent always means "inherit".
 */
export const CHAR_MODELS_KEY = "cfw_char_models_v1";
export const CONV_AGENT_MODELS_KEY = "cfw_conv_agent_models_v1";
/**
 * Which conversations are directors. A JSON array of conv ids, kept small on purpose: the list is
 * read on every claim call, and a map here would invite per-agent roles that the protocol does not
 * have yet (an employee is simply "not in this list").
 *
 * NOT the same thing as {@link AGENT_CHAIN_KEY}: a director is a PERMISSION bit (who may force-take
 * a claim), while the chain is a REPORTING order (who summarises whom). The two keys never read or
 * write each other — merging them would make "ordered first" silently grant force-takeover rights.
 */
export const DIRECTOR_CONVS_KEY = "cfw_director_convs_v1";
/**
 * The studio reporting chain, one ordered CARD-id list per conversation:
 * `{ [convId]: string[] }`. Index 0 is the supervisor (主管); the rest report to it and are
 * summarised by it. The entries are `services/agent/agent-cards.ts` ids — exactly what
 * `chainToWorkflow` compiles (`services/agent/agent-flow.ts`). Conversations are NOT valid entries:
 * a conversation id there names nothing runnable. (Phase 1 briefly stored conversation ids; the
 * flow canvas and the workflow compiler both forced the card unit, and the studio pane now ranks
 * cards.)
 *
 * Deliberately a separate key from {@link DIRECTOR_CONVS_KEY} — see the note above. It is also
 * separate from `cfw_conv_agent_models_v1`: the chain is order, the model map is choice.
 */
export const AGENT_CHAIN_KEY = "cfw_agent_chain_v1";

/** Which scenario a lookup belongs to. */
export type ModelScope = "rp" | "work";

/** Flat map for the role-play side: character id -> model id. */
export type CharModelMap = Record<string, string>;

/** Nested map for the work side: conversation id -> agent key -> model id. */
export type ConvAgentModelMap = Record<string, Record<string, string>>;

/** The reporting chain per conversation: `{ [convId]: ordered ids }`, index 0 = supervisor. */
export type AgentChainMap = Record<string, string[]>;

/** The agent key used for a conversation-wide default inside {@link ConvAgentModelMap}. */
export const CONV_DEFAULT_AGENT = "";

/** Object guard: read unknown JSON without a cast, the way the rest of this codebase does. */
function recOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** Read the role-play map; a corrupt value reads as empty rather than throwing at call time. */
export function parseCharModels(raw: unknown): CharModelMap {
  const out: CharModelMap = {};
  if (typeof raw !== "string" || !raw) return out;
  let parsed: unknown = null;
  try { parsed = JSON.parse(raw); } catch (e) { return out; }
  const obj = recOf(parsed);
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === "string" && v) out[k] = v;
  }
  return out;
}

/** Read the work-side map; same fail-soft rule, and one level of shape checking. */
export function parseConvAgentModels(raw: unknown): ConvAgentModelMap {
  const out: ConvAgentModelMap = {};
  if (typeof raw !== "string" || !raw) return out;
  let parsed: unknown = null;
  try { parsed = JSON.parse(raw); } catch (e) { return out; }
  const top = recOf(parsed);
  for (const convId of Object.keys(top)) {
    const inner = recOf(top[convId]);
    const row: Record<string, string> = {};
    for (const agentKey of Object.keys(inner)) {
      const v = inner[agentKey];
      if (typeof v === "string" && v) row[agentKey] = v;
    }
    if (Object.keys(row).length) out[convId] = row;
  }
  return out;
}

/**
 * Read the reporting-chain map. Fail-soft like the model maps: a corrupt value reads as empty
 * rather than throwing at render time. Per conversation, ids are trimmed, deduped and empty
 * entries dropped; a conversation left with no ids disappears.
 */
export function parseAgentChains(raw: unknown): AgentChainMap {
  const out: AgentChainMap = {};
  if (typeof raw !== "string" || !raw) return out;
  let parsed: unknown = null;
  try { parsed = JSON.parse(raw); } catch (e) { return out; }
  const top = recOf(parsed);
  for (const convId of Object.keys(top)) {
    const key = convId.trim();
    if (!key) continue;
    const ids = top[convId];
    if (!Array.isArray(ids)) continue;
    const row: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      const id = typeof ids[i] === "string" ? ids[i].trim() : "";
      if (id && row.indexOf(id) < 0) row.push(id);
    }
    if (row.length) out[key] = row;
  }
  return out;
}

/**
 * Pick the model for one agent call.
 *
 *   role-play: character binding -> page selection
 *   work:      this agent's binding -> conversation default -> page selection
 *
 * @returns The model id to send; "" means "let the request omit it".
 */
export function resolveAgentModel(opts: {
  scope: ModelScope;
  agentKey?: string;
  convId?: string;
  cid?: string;
  charModels?: CharModelMap;
  convModels?: ConvAgentModelMap;
  fallback?: string;
} = { scope: "rp" }): string {
  const o = opts;
  const clean = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  if (o.scope === "rp") {
    // Role-play binds the model to the character: no per-call override exists, because the
    // character IS the identity and she keeps her model in every scene.
    const byCid = o.cid ? clean((o.charModels || {})[o.cid]) : "";
    return byCid || clean(o.fallback);
  }
  // Work binds the model to the conversation. A specific collaborator may differ, but a studio
  // without an explicit exception shares one model — that is what keeps a project coherent.
  const conv = o.convId ? (o.convModels || {})[o.convId] : undefined;
  const own = conv && o.agentKey ? clean(conv[o.agentKey]) : "";
  if (own) return own;
  const convDefault = conv ? clean(conv[CONV_DEFAULT_AGENT]) : "";
  return convDefault || clean(o.fallback);
}
/**
 * One role-play capability group. The narrow `allow` list is the default a character agent gets;
 * ticking the box in Settings → Agent stores `"full"` and loads the group whole. Declared here
 * because both sides need the same list: the character agent reads it to build the registry, the
 * settings card reads it to draw the checkboxes. A second copy would drift.
 */
export interface RpCapGroup {
  /** Tool-group global name, e.g. `__localExecTools`. */
  group: string;
  /** Storage-key fragment; the key is built by {@link rpCapKey}. */
  key: string;
  /** Menu label. */
  label: string;
  /** The default read-only subset. */
  allow: readonly string[];
}

/** Default (narrow) role-play capability profile. Order is the settings-card order. */
export const RP_CAP_GROUPS: readonly RpCapGroup[] = [
  { group: "__agentWorkspace", key: "workspace", label: "工作区文件", allow: ["list_files", "read_file", "search_file"] },
  { group: "__sourceTools", key: "source", label: "源码浏览", allow: ["list_source", "read_source", "search_source", "list_artifact", "read_artifact"] },
  { group: "__localExecTools", key: "localexec", label: "本机文件与命令", allow: ["local_list_dir", "local_read_file"] },
  { group: "__stageTools", key: "stage", label: "右栏舞台", allow: ["stage_list", "stage_view"] },
];

/**
 * Storage keys holding `"full"` when the user widened a group. Listed as literals, not built by
 * concatenation: the cross-repo cfw_* registry (tooling/scripts/check-cfw-registry.mjs) scans for
 * literal keys, and a `"cfw_rp_caps_" + key` form is invisible to it — the key would ship unregistered.
 */
export const RP_CAP_KEYS: Readonly<Record<string, string>> = {
  workspace: "cfw_rp_caps_workspace_v1",
  source: "cfw_rp_caps_source_v1",
  localexec: "cfw_rp_caps_localexec_v1",
  stage: "cfw_rp_caps_stage_v1",
};

/** Storage key holding `"full"` when the user widened this group; "" for an unknown group. */
export function rpCapKey(key: string): string {
  return RP_CAP_KEYS[key] || "";
}
export const MODE_KEY = "cfw_agent_work_mode_v1";
export const ROUNDS_KEY = "cfw_agent_max_rounds_v1";
/** Hard ceiling for a typed round count; 1000 keeps a runaway loop from burning money. */
export const MAX_ROUNDS = 1000;

export type WorkMode = "confirm" | "auto" | "plan" | "full";
export type ToolProfile = "core" | "full";

/** Storage port; the wiring wraps localStorage. */
export interface AgentToolsPorts {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AgentToolsApi {
  /** The capability-group declaration, carried on the instance so callers hold one object. */
  readonly RP_CAP_GROUPS: readonly RpCapGroup[];
  /** Role-play model binding for one character; "" = inherit the page selection. */
  readCharModel(cid: unknown): string;
  /** Bind (or clear, with "") the model for one character. */
  writeCharModel(cid: unknown, model: unknown): string;
  /** Work-side binding for one conversation+agent; "" = inherit. */
  readConvAgentModel(convId: unknown, agentKey: unknown): string;
  /** Bind (or clear) one conversation+agent model. */
  writeConvAgentModel(convId: unknown, agentKey: unknown, model: unknown): string;
  /** The whole role-play map, for the settings list. */
  readCharModels(): CharModelMap;
  /** The whole work map for one conversation, for the settings list. */
  readConvAgentModels(convId: unknown): Record<string, string>;
  /** Whether a role-play capability group was widened by the user. */
  readRpCap(key: string): boolean;
  /** Set (or clear) the widening flag for one group; returns the new state. */
  writeRpCap(key: unknown, full: unknown): boolean;
  /**
   * Whether one conversation is a director. A director may force-claim a scope that another agent
   * holds; an employee cannot. The claim tools read this through the page and never guess it.
   */
  isDirectorConv(convId: unknown): boolean;
  /** Mark (or unmark) one conversation as a director; returns the new state. */
  writeDirectorConv(convId: unknown, on: unknown): boolean;
  /** Every director conversation, for the settings list. */
  readDirectorConvs(): string[];
  /**
   * The reporting chain stored for one conversation, supervisor first. The chain is saved per
   * conversation, so `""` (no conversation open) has nowhere to live: it reads as empty and a write
   * is refused with an empty list. There is no browser-wide fallback chain. Never falls back to the
   * director list either: permission and order are two facts.
   */
  readAgentChain(convId: unknown): string[];
  /** Replace one conversation's chain (already ordered); "" clears it. Returns the stored list. */
  writeAgentChain(convId: unknown, ids: unknown): string[];
  readMode(): WorkMode;
  writeMode(value: unknown): WorkMode;
  readRounds(): number | null;
  writeRounds(raw: unknown): number | null;
  readTools(): ToolProfile;
  writeTools(value: unknown): ToolProfile;
}

/** Defensive copy of a storage read; null and non-strings read as empty. */
function rawText(v: string | null): string {
  return typeof v === "string" ? v : "";
}

/**
 * Legal work modes, identical to the registry's read predicate: only auto/plan/full are accepted
 * verbatim, everything else — including a missing value — falls back to confirm.
 */
export function normalizeMode(v: unknown): WorkMode {
  const m = rawText(typeof v === "string" ? v : null);
  return (m === "auto" || m === "plan" || m === "full") ? m : "confirm";
}

/**
 * Round ceiling from stored text: blank, non-numeric and non-positive all mean "unlimited" (null),
 * matching the registry's 1000 default; a typed value is clamped to MAX_ROUNDS.
 */
export function parseRounds(v: unknown): number | null {
  const raw = rawText(typeof v === "string" ? v : null).trim();
  if (!raw) return null;
  const n = parseInt(raw, 10);
  if (!isFinite(n) || n <= 0) return null;
  return Math.min(MAX_ROUNDS, n);
}

/** Only "full" opts into the full tool list; every other value stays on core. */
export function normalizeTools(v: unknown): ToolProfile {
  return typeof v === "string" && v === "full" ? "full" : "core";
}

export function createAgentTools(ports: AgentToolsPorts): AgentToolsApi {
  /** Read one stored JSON value; a throwing store reads as null. */
  function readJson(key: string): unknown {
    try { return ports.getItem(key); } catch (e) { return null; }
  }
  /** Write one JSON value; a full quota is dropped (the next write retries). */
  function writeJson(key: string, value: unknown): void {
    try { ports.setItem(key, JSON.stringify(value)); } catch (e) { /* quota */ }
  }
  const asText = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

  /** The director list, defensively read: non-arrays and non-strings are dropped, ids deduped. */
  function readDirectorConvs(): string[] {
    const out: string[] = [];
    try {
      // `readJson` hands back the raw STRING (see readCharModels' parse step); it is not decoded.
      const raw = readJson(DIRECTOR_CONVS_KEY);
      let held: unknown = null;
      try {
        held = typeof raw === "string" ? JSON.parse(raw) : null;
      } catch (e) {
        held = null;
      }
      const rows: unknown[] = Array.isArray(held) ? held : [];
      for (let i = 0; i < rows.length; i++) {
        const id = asText(rows[i]);
        if (id && out.indexOf(id) < 0) out.push(id);
      }
    } catch (e) {
      return [];
    }
    return out;
  }

  /**
   * The whole chain map, read through the same fail-soft parser as the model maps. Unlike
   * readDirectorConvs this one uses the exported parser directly, so the write side below cannot
   * drift from the read side.
   */
  function readAgentChains(): AgentChainMap {
    try {
      return parseAgentChains(readJson(AGENT_CHAIN_KEY));
    } catch (e) {
      return {};
    }
  }

  return {
    RP_CAP_GROUPS: RP_CAP_GROUPS,
    readCharModel: (cid) => parseCharModels(readJson(CHAR_MODELS_KEY))[asText(cid)] || "",
    writeCharModel: (cid, model) => {
      const k = asText(cid);
      const m = asText(model);
      if (!k) return "";
      const map = parseCharModels(readJson(CHAR_MODELS_KEY));
      if (m) map[k] = m; else delete map[k];
      writeJson(CHAR_MODELS_KEY, map);
      return m;
    },
    readConvAgentModel: (convId, agentKey) => {
      const row = parseConvAgentModels(readJson(CONV_AGENT_MODELS_KEY))[asText(convId)];
      return row ? row[asText(agentKey)] || "" : "";
    },
    writeConvAgentModel: (convId, agentKey, model) => {
      const c = asText(convId);
      if (!c) return "";
      const a = asText(agentKey);
      const m = asText(model);
      const map = parseConvAgentModels(readJson(CONV_AGENT_MODELS_KEY));
      const row = map[c] || {};
      if (m) row[a] = m; else delete row[a];
      if (Object.keys(row).length) map[c] = row; else delete map[c];
      writeJson(CONV_AGENT_MODELS_KEY, map);
      return m;
    },
    readCharModels: () => parseCharModels(readJson(CHAR_MODELS_KEY)),
    readConvAgentModels: (convId) => parseConvAgentModels(readJson(CONV_AGENT_MODELS_KEY))[asText(convId)] || {},
    // Only the literal "full" widens; anything else (missing, garbage) keeps the narrow default.
    readRpCap: (key) => rawText(ports.getItem(rpCapKey(rawText(key)))) === "full",
    writeRpCap: (key, full) => {
      const k = rpCapKey(rawText(typeof key === "string" ? key : ""));
      const on = full === true || rawText(typeof full === "string" ? full : "") === "full";
      if (on) ports.setItem(k, "full");
      else ports.removeItem(k);
      return on;
    },
    isDirectorConv: (convId) => readDirectorConvs().indexOf(rawText(typeof convId === "string" ? convId : "")) >= 0,
    writeDirectorConv: (convId, on) => {
      const id = rawText(typeof convId === "string" ? convId : "").trim();
      if (!id) return false;
      const flag = on === true || rawText(typeof on === "string" ? on : "") === "1";
      const list = readDirectorConvs().filter(function (x) { return x !== id; });
      if (flag) list.push(id);
      if (list.length) writeJson(DIRECTOR_CONVS_KEY, list);
      else ports.removeItem(DIRECTOR_CONVS_KEY);
      return flag;
    },
    readDirectorConvs: () => readDirectorConvs(),
    readAgentChain: (convId) => {
      const key = asText(convId);
      const map = readAgentChains();
      return map[key] ? map[key].slice() : [];
    },
    writeAgentChain: (convId, ids) => {
      const key = asText(convId);
      if (!key) return [];
      const row: string[] = [];
      const list: unknown[] = Array.isArray(ids) ? ids : [];
      for (let i = 0; i < list.length; i++) {
        const id = asText(list[i]);
        if (id && row.indexOf(id) < 0) row.push(id);
      }
      const map = readAgentChains();
      // An empty chain is a deletion, never an empty array left behind: a stale [] would let a
      // later reorder think this conversation was already configured.
      if (row.length) map[key] = row; else delete map[key];
      if (Object.keys(map).length) writeJson(AGENT_CHAIN_KEY, map);
      else ports.removeItem(AGENT_CHAIN_KEY);
      return row;
    },
    readMode: () => normalizeMode(ports.getItem(MODE_KEY)),
    writeMode: (value) => {
      const mode = normalizeMode(value);
      ports.setItem(MODE_KEY, mode);
      return mode;
    },
    readRounds: () => parseRounds(ports.getItem(ROUNDS_KEY)),
    writeRounds: (raw) => {
      const text = rawText(typeof raw === "string" ? raw : null).trim();
      const n = parseRounds(text);
      if (n === null) ports.removeItem(ROUNDS_KEY);
      else ports.setItem(ROUNDS_KEY, String(n));
      return n;
    },
    readTools: () => normalizeTools(ports.getItem(TOOLS_KEY)),
    writeTools: (value) => {
      const profile = normalizeTools(value);
      ports.setItem(TOOLS_KEY, profile);
      return profile;
    },
  };
}
