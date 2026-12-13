/**
 * Small wire helpers that the four protocol files share. Their Go originals live outside the
 * reference snapshot (format.go, gemini_signature.go, tool_args_cr.go and the error helpers), so
 * the pieces here reproduce exactly the behaviour the four transcribed files rely on at their
 * call sites — no more. Keeping them in one place makes the reconstruction explicit.
 * @module services/gateway/wire
 */

import { type Format } from "./ir.ts";
import { effortOf, effortOfBudget, isNil, isRecord, num, parseJson, str, strings, arr } from "./ir-core.ts";

/** Name given to an unnamed structured-output schema. */
export const formatName = "gateway_format";

/** The value a client sends to suppress Gemini's thought signature on a later call. */
export const skipSignature = "skip";

/** Read a Chat response_format as a Format (format.go's openAIFormat, reconstructed from its callers). */
export function openAIFormat(raw: unknown): Format | undefined {
  if (isNil(raw)) return undefined;
  const o = isRecord(raw) ? raw : parseJson(str(raw));
  if (!isRecord(o)) return undefined;
  const type = str(o.type);
  if (type === "json_object") return { Type: "json_object", Name: "", Schema: undefined, told: false };
  if (type === "json_schema") {
    const schema = o.json_schema !== undefined ? o.json_schema : o.schema;
    const name = isRecord(o.json_schema) ? str(o.json_schema.name) : "";
    return { Type: "json_schema", Name: name === "" ? formatName : name, Schema: schema, told: false };
  }
  return undefined;
}

/** Schema of a Format, or nil when the format was told in words. */
export function formatSchema(f: Format | undefined): unknown {
  return f === undefined ? undefined : f.Schema;
}

/** A Request whose format was told in the system prompt rather than in a field. */
export function inSystem(r: import("./ir.ts").Request): import("./ir.ts").Request {
  return { ...r, Format: r.Format === undefined ? undefined : { ...r.Format, told: true } };
}

/** The caller's instructions as the run's system prompt (responseInstructions, reconstructed from its callers). */
export function responseInstructions(r: import("./ir.ts").Request): import("./ir.ts").Request {
  if (!r.instructionsKept) return r;
  const blocks: string[] = [];
  const kept: import("./ir.ts").Message[] = [];
  for (const m of r.Messages) {
    if ((m.Role === "system" || m.Role === "developer") && m.Parts.length > 0) {
      for (const p of m.Parts) if (p.Text !== "") blocks.push(p.Text);
      continue;
    }
    kept.push(m);
  }
  if (blocks.length === 0) return r;
  const join = blocks.join("\n\n");
  return { ...r, System: r.System === "" ? join : r.System + "\n\n" + join, Messages: kept };
}

/** Join the reasoning a Chat turn carries in any of its spellings (messageReasoning, reconstructed). */
export function reasoningText(fields: Readonly<Record<string, unknown>>): string {
  let out = "";
  for (const key of ["reasoning_content", "reasoning", "reasoning_text"]) {
    const v = fields[key];
    if (typeof v === "string") out += v;
  }
  const details = fields.reasoning_details;
  if (Array.isArray(details)) {
    for (const d of details) {
      if (!isRecord(d)) continue;
      if (d.type === "text" || d.type === "output_text" || d.type === "reasoning") out += str(d.text);
    }
  }
  return out;
}

/** Gemini's thoughtSignature on a Chat turn's text, from reasoning_details (textSigDetail, reconstructed). */
export function textSignature(raw: unknown): string {
  for (const d of arr(raw)) {
    if (!isRecord(d)) continue;
    if (d.type === "text_signature" || d.type === "text") {
      const sig = str(d.signature);
      if (sig !== "") return sig;
    }
  }
  return "";
}

/** A reasoning_details entry carrying Gemini's signature on text (textSigDetail, reconstructed). */
export function textSigDetail(sig: string, n: number): Readonly<Record<string, unknown>> {
  return { type: "text_signature", id: "reasoning_" + String(n), signature: sig };
}

/** Gemini's thought signature from extra_content.google (gemini_signature.go, reconstructed). */
export function googleSignature(raw: unknown): string {
  if (!isRecord(raw)) return "";
  const g = raw.google;
  if (!isRecord(g)) return "";
  const sig = g.thought_signature !== undefined ? g.thought_signature : g.thoughtSignature;
  return typeof sig === "string" ? sig : "";
}

/** extra_content for a signed Gemini call. */
export function googleExtra(sig: string): Readonly<Record<string, unknown>> {
  return { google: { thought_signature: sig } };
}

/** A call id that carries a signature back to the provider that gave it (signedID, reconstructed). */
export function signedID(id: string, sig: string): string {
  if (sig === "" || sig === skipSignature) return id;
  return id + "__sig__" + sig;
}

/** Split a signed id into the upstream id and its signature (unsignedID, reconstructed). */
export function unsignedID(id: string): { id: string; sig: string } {
  const at = id.indexOf("__sig__");
  if (at < 0) return { id, sig: "" };
  return { id: id.slice(0, at), sig: id.slice(at + "__sig__".length) };
}

/** A request-handle transform that lifts a tool list out of a message (liftMessageTools, outside the snapshot). */
export function liftMessageTools(body: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return body;
}

/** A request-handle transform that reshapes another API's tools (shapeChatTools, outside the snapshot). */
export function shapeChatTools(body: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return body;
}

/** The effort a Chat request asks, in reasoning_effort or a relay's other spellings (chatEffort). */
export function chatEffort(c: Readonly<Record<string, unknown>>): string {
  const reasoningEffort = str(c.reasoning_effort);
  const e = effortOf(reasoningEffort);
  if (e !== "" || reasoningEffort.trim() !== "") return e;
  for (const key of ["reasoning", "output_config"]) {
    const raw = c[key];
    if (isNil(raw)) continue;
    const o = isRecord(raw) ? raw : parseJson(str(raw));
    if (!isRecord(o)) continue;
    const found = effortOf(str(o.effort));
    if (found !== "") return found;
  }
  const th = isRecord(c.thinking) ? c.thinking : parseJson(str(c.thinking));
  if (isRecord(th) && str(th.type) === "enabled") return effortOfBudget(num(th.budget_tokens));
  return "";
}

/** Whether a Chat request carries a Gemini thinking_config (aiStudioThinking, reconstructed). */
export function aiStudioThinking(thinking: boolean, thinkOff: boolean, effort: string, model: string): Readonly<Record<string, unknown>> | undefined {
  if (!thinking || thinkOff || effort === "none") return undefined;
  const tc: Record<string, unknown> = { include_thoughts: true };
  const m = model.toLowerCase();
  let level = effort;
  const gen = /gemini-(\d+)/.exec(m);
  const major = gen === null ? 0 : Number(gen[1]);
  switch (level) {
    case "xhigh":
    case "max":
      level = major >= 4 ? "xhigh" : "high";
      break;
    case "minimal":
    case "low":
    case "medium":
    case "high":
      break;
    default:
      return tc;
  }
  if (m.includes("gemini-2")) {
    const budgets: Readonly<Record<string, number>> = { minimal: 1024, low: 1024, medium: 8192, high: 24576 };
    tc.thinking_budget = budgets[level];
  } else {
    tc.thinking_level = level;
  }
  return tc;
}

/** Read Google's own tools from one Chat tool object (chatGoogleTool, reconstructed from googleTools). */
export function chatGoogleTool(t: unknown, googleTools: (t: Readonly<Record<string, unknown>>, known: boolean) => { search: boolean; kept: unknown[] }): { search: boolean; kept: unknown[]; ok: boolean } {
  if (!isRecord(t)) return { search: false, kept: [], ok: false };
  const typ = snakeToCamel(str(t.type));
  if (typ !== "") {
    const searchNames: Readonly<Record<string, boolean>> = { googleSearch: true, googleSearchRetrieval: true };
    const googleNames: Readonly<Record<string, boolean>> = { urlContext: true, codeExecution: true, googleMaps: true, fileSearch: true, enterpriseWebSearch: true, computerUse: true, retrieval: true };
    if (searchNames[typ] !== true && googleNames[typ] !== true) return { search: false, kept: [], ok: false };
    let v = t[typ];
    if (isNil(v)) v = t[str(t.type)];
    if (isNil(v)) v = {};
    const got = googleTools({ [typ]: v }, true);
    return { search: got.search, kept: got.kept, ok: true };
  }
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(t)) if (k !== "type") rest[k] = v;
  const got = googleTools(rest, true);
  return { search: got.search, kept: got.kept, ok: got.search || got.kept.length > 0 };
}

/** snake_case to camelCase. Ported from internal/gateway/gemini.go:snakeToCamel. */
export function snakeToCamel(s: string): string {
  const parts = s.split("_");
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p !== undefined && p !== "") parts[i] = p.slice(0, 1).toUpperCase() + p.slice(1);
  }
  return parts.join("");
}

/** String values of a JSON object, in sorted key order (Go's maps.Keys + slices.Sorted). */
export function sortedKeys(v: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(v).sort();
}

/** Read a quota object's model, as quotaModel does for cUsage and aUsage. */
export function quotaModel(raw: unknown): string {
  const q = isRecord(raw) ? raw : parseJson(str(raw));
  if (!isRecord(q)) return "";
  const model = q.model;
  return typeof model === "string" ? model : "";
}

/** Read a Chat choice index: a number, a numeric string, or neither. Ported from internal/gateway/chat.go:chatChoiceIndex. */
export function chatChoiceIndex(raw: unknown): string | undefined {
  if (isNil(raw)) return undefined;
  let value = raw;
  if (typeof value === "string") {
    const parsed = parseJson(value);
    if (parsed !== undefined) value = parsed;
  }
  const n = typeof value === "number" ? value : undefined;
  if (n === undefined || !Number.isFinite(n) || n < 0 || n !== Math.trunc(n)) return undefined;
  return String(n);
}

/** Read a list of strings from a possibly absent field. */
export function readStrings(v: unknown): readonly string[] {
  return strings(v);
}
