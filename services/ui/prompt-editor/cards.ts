/**
 * Character cards in both directions: the SillyTavern V1/V2/V3 import (with the "mapped / stored /
 * dropped" report), the V2 export, and the editor's save payload.
 *
 * Why the report is part of the mapping: the import must never silently lose fields. Whatever V2
 * maps onto our card is reported as "mapped", whatever is kept verbatim in `spec` is reported as
 * "stored, returned on export", and whatever is dropped is named. Putting the mapping and the report
 * in one module is what keeps those three lists honest.
 *
 * Cards are opaque records on the way in and out: callers hand over whatever the store returned and
 * get back a plain object. No storage, no `window`, no `document`.
 * @module services/ui/prompt-editor/cards
 */
import type { Rec } from "./values";
import { arrOf, firstStr, recOf, strOf } from "./values";

/** One example exchange. A half-parsed block keeps the side it found. */
export interface ExamplePair {
  user: string;
  character: string;
}

/** Example-dialogue parse outcome. `failed` counts blocks with neither side — reported, not hidden. */
export interface ExampleParse {
  qa: ExamplePair[];
  failed: number;
  empty: boolean;
}

/**
 * Parse `mes_example`. Three spellings are in the wild: `<START>` blocks with `{{user}}:` /
 * `{{char}}:` prefixes (the standard), blocks prefixed with the card name (old cards), and plain
 * prose. Only two exchanges are kept — the card editor shows two fields.
 */
export function parseExamples(mex: unknown, cardName: string): ExampleParse {
  const out: ExamplePair[] = [];
  let failed = 0;
  if (!mex || typeof mex !== "string") return { qa: out, failed, empty: !mex };
  const blocks = mex
    .split(/<START>/i)
    .map((x) => x.trim())
    .filter(Boolean);
  const nameRe = cardName ? new RegExp("^" + cardName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*[:：]", "i") : null;
  for (const blk of blocks) {
    if (out.length >= 2) break;
    let u = "";
    let c = "";
    const um = blk.match(/\{\{user\}\}\s*[:：]\s*([\s\S]*?)(?=\{\{char\}\}|$)/i);
    const cm = blk.match(/\{\{char\}\}\s*[:：]\s*([\s\S]*?)(?=\{\{user\}\}|$)/i);
    if (um || cm) {
      u = um ? um[1].trim() : "";
      c = cm ? cm[1].trim() : "";
    } else if (nameRe) {
      // "Luna: …\nMe: …" old spelling. Text before the first speaker line is context and is lost,
      // exactly as before: an untagged header must not leak into the user turn.
      let cur = "";
      for (const ln of blk.split("\n")) {
        if (nameRe.test(ln)) {
          if (cur === "user") u += (u ? "\n" : "") + ln.replace(nameRe, "").trim();
          else if (cur === "char") c += (c ? "\n" : "") + ln.replace(nameRe, "").trim();
          cur = "char";
        } else if (/^\s*(你|我|user|User|USER)\s*[:：]/.test(ln)) {
          if (cur === "user") u += (u ? "\n" : "") + ln.replace(/^\s*(你|我|user|User|USER)\s*[:：]/, "").trim();
          cur = "user";
        } else if (cur === "user") u += (u ? "\n" : "") + ln;
        else if (cur === "char") c += (c ? "\n" : "") + ln;
      }
    }
    if (u || c) out.push({ user: u, character: c });
    else failed++;
  }
  return { qa: out.slice(0, 2), failed, empty: false };
}

/** SillyTavern fields kept verbatim so an export can hand them back unchanged. */
export interface CardSpec {
  specVersion: string;
  creator: string;
  creatorNotes: string;
  characterVersion: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  alternateGreetings: unknown[];
  tags: unknown[];
  extensions: Rec;
  assets: unknown[];
}

/** The card we store. `spec` is the V2/V3 residue; the id is assigned by the data layer on save. */
export interface ImportedCard {
  id?: string;
  name: string;
  identity: string;
  scenario: string;
  personality: string;
  speakingStyle: string;
  openingLine: string;
  exampleQA: ExamplePair[];
  icon: string;
  avatar: string;
  gender: string;
  spec: CardSpec;
}

/** What the import dialog tells the user. Three buckets, no silent losses. */
export interface ImportReport {
  ok: boolean;
  reason?: string;
  used: string[];
  stored: string[];
  dropped: string[];
  failedExamples: number;
  assetsRaw: number;
}

function emptyReport(reason: string): ImportReport {
  return { ok: false, reason, used: [], stored: [], dropped: [], failedExamples: 0, assetsRaw: 0 };
}

/**
 * SillyTavern V1/V2/V3 card → our card plus the report above. V2/V3 live under `data`, V1 is flat;
 * V1's old field names are read as aliases. `description` and `scenario` stay separate on purpose —
 * the old code glued them into one "identity" and every imported card lost its situation.
 */
export function cardFromSillyTavern(raw: unknown): { card: ImportedCard | null; report: ImportReport } {
  const outer = recOf(raw);
  const inner = outer["data"];
  const d = inner && typeof inner === "object" && !Array.isArray(inner) ? recOf(inner) : outer;
  if (!Object.keys(d).length) return { card: null, report: emptyReport("不是角色卡对象") };
  const name = firstStr(d, ["name", "char_name"]);
  const desc = firstStr(d, ["description", "char_persona"]);
  const scenario = firstStr(d, ["scenario", "world_scenario"]);
  const opening = firstStr(d, ["first_mes", "char_greeting"]);
  const mex = firstStr(d, ["mes_example", "example_dialogue"]);
  if (!name && !opening && !desc) return { card: null, report: emptyReport("没有 name/description/first_mes（且不是数组）") };

  const ex = parseExamples(mex, name);
  const spec: CardSpec = {
    specVersion: firstStr(outer, ["spec_version", "spec"]),
    creator: firstStr(d, ["creator"]),
    creatorNotes: firstStr(d, ["creator_notes"]),
    characterVersion: firstStr(d, ["character_version"]),
    systemPrompt: firstStr(d, ["system_prompt"]),
    postHistoryInstructions: firstStr(d, ["post_history_instructions"]),
    alternateGreetings: arrOf(d["alternate_greetings"]),
    tags: arrOf(d["tags"]),
    extensions: recOf(d["extensions"]),
    assets: arrOf(d["assets"]),
  };
  const card: ImportedCard = {
    name: name || "导入角色",
    identity: desc,
    scenario,
    personality: strOf(d["personality"]),
    speakingStyle: "",
    openingLine: opening,
    exampleQA: ex.qa,
    icon: "🙂",
    avatar: "",
    // Network cards rarely carry a gender; leaving it blank keeps the gender line out of the prompt.
    // The old code hard-wrote female, which also mislabelled every male card.
    gender: "",
    spec,
  };
  const used: string[] = [];
  const stored: string[] = [];
  const dropped: string[] = [];
  const pairs: string[][] = [["name", name], ["description", desc], ["scenario", scenario], ["personality", card.personality], ["first_mes", opening]];
  for (const kv of pairs) {
    if (kv[1]) used.push(kv[0]);
  }
  if (ex.qa.length) used.push("mes_example(" + ex.qa.length + " 组)");
  else if (mex) dropped.push("mes_example(解析不出成对示例)");
  else if (ex.failed) dropped.push("mes_example");
  if (spec.systemPrompt) stored.push("system_prompt");
  if (spec.postHistoryInstructions) stored.push("post_history_instructions");
  if (spec.alternateGreetings.length) stored.push("alternate_greetings(" + spec.alternateGreetings.length + ")");
  if (spec.creatorNotes) stored.push("creator_notes");
  if (spec.tags.length) stored.push("tags(" + spec.tags.length + ")");
  if (Object.keys(spec.extensions).length) stored.push("extensions");
  if (d["character_book"]) stored.push("character_book(→世界书)");
  for (const k of ["nickname", "group_only_greetings", "source", "creation_date", "modification_date", "creator_notes_multilingual"]) {
    if (d[k] !== undefined) dropped.push(k + "(V3 专有，未存)");
  }
  return { card, report: { ok: true, used, stored, dropped, failedExamples: ex.failed, assetsRaw: spec.assets.length } };
}

/** One world-book row as the export needs it (already filtered down to this card). */
export interface BoundLoreRow {
  keywords?: unknown;
  content?: unknown;
  enabled?: unknown;
  priority?: unknown;
  name?: unknown;
  secondaryKeywords?: unknown;
  selective?: unknown;
  position?: unknown;
  depth?: unknown;
  probability?: unknown;
  useProbability?: unknown;
  selectiveLogic?: unknown;
}

/**
 * Our card → SillyTavern Card V2. Fields the other side does not know (rules, affection thresholds,
 * id) ride under `data.extensions.ownchat` and are written twice under the pre-rename key
 * `omnigent`, because exports made before the rename may be read through it by other tools.
 * `assets` and `character_book` are only written when non-empty: an old card must not gain empty keys.
 */
export function cardToV2(card: Rec, bound: BoundLoreRow[]): Rec {
  const sp = recOf(card["spec"]);
  const own = {
    gender: strOf(card["gender"]),
    age: strOf(card["age"]),
    speakingStyle: strOf(card["speakingStyle"]),
    rules: arrOf(card["rules"]).filter(Boolean),
    enableAffection: card["enableAffection"] !== false,
    affectionThresholds: arrOf(card["affectionThresholds"]),
    id: strOf(card["id"]),
  };
  const qa = arrOf(card["exampleQA"]).map((q) => recOf(q)).filter((q) => q["user"] || q["character"]);
  const data: Rec = {
    name: strOf(card["name"]),
    description: strOf(card["identity"]),
    personality: strOf(card["personality"]),
    scenario: strOf(card["scenario"]),
    first_mes: strOf(card["openingLine"]),
    mes_example: qa.map((q) => "<START>\n{{user}}: " + strOf(q["user"]) + "\n{{char}}: " + strOf(q["character"])).join("\n"),
    creator_notes: strOf(sp["creatorNotes"]),
    system_prompt: strOf(sp["systemPrompt"]),
    post_history_instructions: strOf(sp["postHistoryInstructions"]),
    alternate_greetings: arrOf(sp["alternateGreetings"]),
    tags: arrOf(sp["tags"]),
    creator: strOf(sp["creator"]) || "OwnChat",
    character_version: strOf(sp["characterVersion"]),
    extensions: { ...recOf(sp["extensions"]), ownchat: own, omnigent: own },
  };
  const assets = arrOf(sp["assets"]);
  if (assets.length) data["assets"] = assets;
  if (bound.length) {
    data["character_book"] = {
      name: strOf(card["name"]) + " 的世界书",
      extensions: {},
      entries: bound.map((e) => {
        const row: Rec = {
          keys: arrOf(e.keywords),
          content: strOf(e.content),
          enabled: e.enabled !== false,
          insertion_order: typeof e.priority === "number" ? e.priority : 0,
          extensions: {},
          name: strOf(e.name),
        };
        const secondary = arrOf(e.secondaryKeywords);
        if (secondary.length) {
          row["secondary_keys"] = secondary;
          row["selective"] = e.selective !== false;
        }
        if (e.position) row["position"] = e.position;
        const ex: Rec = {};
        if (typeof e.depth === "number") ex["depth"] = e.depth;
        if (typeof e.probability === "number") {
          ex["probability"] = e.probability;
          ex["useProbability"] = e.useProbability !== false;
        }
        if (e.selectiveLogic !== undefined && e.selectiveLogic !== null) ex["selectiveLogic"] = e.selectiveLogic;
        if (Object.keys(ex).length) row["extensions"] = ex;
        return row;
      }),
    };
  }
  return { spec: "chara_card_v2", spec_version: "2.0", data };
}

/** One pack of cards: singular or array, V1 flat or V2/V3 wrapped. Rejects are counted, not thrown. */
export interface CardPack {
  cards: ImportedCard[];
  reports: ImportReport[];
  rejected: number;
  isArray: boolean;
}

export function cardsFromAny(data: unknown): CardPack {
  const list = Array.isArray(data) ? data : [data];
  const cards: ImportedCard[] = [];
  const reports: ImportReport[] = [];
  let rejected = 0;
  for (const one of list) {
    const r = cardFromSillyTavern(one);
    if (r.card) {
      cards.push(r.card);
      reports.push(r.report);
    } else rejected++;
  }
  return { cards, reports, rejected, isArray: Array.isArray(data) };
}

/** Row subtitle for the card list. */
export function charSummary(card: Rec): string {
  const src = strOf(card["identity"]) || strOf(card["personality"]);
  return src.slice(0, 60).replace(/\n/g, " ");
}

/** How many cards in a pack carry an embedded world book (multi-card import skips binding them). */
export function cardsWithBook(data: unknown): number {
  const list = Array.isArray(data) ? data : [];
  return list.filter((x) => {
    const r = recOf(x);
    return r["character_book"] || recOf(r["data"])["character_book"];
  }).length;
}

/**
 * Build the save payload from the editor's field map. Fields come back as trimmed strings; rules and
 * example pairs drop empty rows, and fields the editor does not show (avatar, spec, affection) ride
 * along from the base card so a save never erases them.
 */
export function charSaveFields(base: Rec | null, fields: Record<string, string>): { ok: boolean; card: Rec } {
  const name = (fields["name"] || "").trim();
  if (!name) return { ok: false, card: {} };
  const g = (k: string) => (fields[k] === undefined ? "" : fields[k]);
  const rules = [g("r0"), g("r1"), g("r2")].filter((r) => r);
  const qa = [
    { user: g("q0u"), character: g("q0c") },
    { user: g("q1u"), character: g("q1c") },
  ].filter((q) => q.user || q.character);
  const b = base || {};
  return {
    ok: true,
    card: {
      id: strOf(b["id"]),
      name,
      gender: g("gender"),
      age: g("age"),
      identity: g("identity"),
      scenario: g("scenario"),
      icon: g("icon") || "🙂",
      personality: g("personality"),
      speakingStyle: g("speakingStyle"),
      rules,
      openingLine: g("opening"),
      exampleQA: qa,
      enableAffection: base ? b["enableAffection"] : undefined,
      affectionThresholds: base && Array.isArray(b["affectionThresholds"]) ? b["affectionThresholds"] : [],
      avatar: base ? strOf(b["avatar"]) : "",
      spec: base && b["spec"] ? b["spec"] : null,
    },
  };
}
