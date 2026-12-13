/**
 * MaskJSON: the JSON-aware half of masking. A request body's strings are masked where they are
 * the agent's words, and left exactly as written where a vendor checks them against something it
 * wrote (a thinking block's signature, Gemini's thought signature, Responses' encrypted
 * reasoning), where they are an identifier the vendor matches across two places, and where they
 * are what the agent defines as structure rather than says to the model.
 *
 * Why this file exists: masking a body as one text put placeholders into `signature` values, and
 * Anthropic answers 400 "Invalid `signature` in `thinking` block". The Go gateway had this layer;
 * the TS port did not, so GatewayMasker.JSON/JSONHits called the text-level mask and the Worker
 * bridge inherited the bug.
 * @module services/gateway/redact/json
 *
 * Ported from internal/redact/json.go.
 */

import { mask, knownSpans, withModel } from "./mask.ts";
import type { MaskDeps } from "./mask.ts";
import { apply } from "./apply.ts";
import { restore } from "./restore.ts";
import { arr, isRecord, str } from "../ir-core.ts";
import type { Put } from "./tag.ts";
import type { Options } from "./types.ts";

/** Ported from internal/redact/json.go:kept — the keys whose strings are left alone. */
const kept: ReadonlySet<string> = new Set([
  "signature", "encrypted_content", "data", "thoughtSignature", "thought_signature",
  "model", "id", "tool_use_id", "call_id", "item_id", "type", "role",
  "name", "namespace", "server_label", "server_name", "previous_response_id",
  "prompt_cache_key", "media_type", "mime_type",
  "mimeType", "url", "image_url", "file_id", "reasoning_effort", "effort",
  "stop_reason", "finish_reason", "status", "object", "event",
]);

/** Ported from internal/redact/json.go:signatureKeys. */
const signatureKeys: readonly string[] = ["signature", "thoughtSignature", "thought_signature", "encrypted_content"];

/** Ported from internal/redact/json.go:defKeys — the request's own keys holding what the agent defines. */
const defKeys: readonly string[] = [
  "tools", "tool_choice", "functions", "function_call", "toolConfig", "tool_config",
  "response_format", "text", "reasoning", "include", "output_format", "output_config",
  "generationConfig", "generation_config", "stream_options", "client_metadata",
];

/** Ported from internal/redact/json.go:defItems — the Responses input items that carry tools. */
const defItems: ReadonlySet<string> = new Set(["additional_tools", "tool_search_output"]);

/** `path + "." + k`, or `k` at the root. Ported from internal/redact/json.go:join. */
function join(path: string, k: string): string {
  return path === "" ? k : path + "." + k;
}

/** Ported from internal/redact/json.go:under. */
function under(path: string, roots: readonly string[]): boolean {
  for (const r of roots) {
    if (r === "" || path === r || path.startsWith(r + ".")) return true;
  }
  return false;
}

/** Ported from internal/redact/json.go:isID. */
function isID(key: string): boolean {
  return key === "id" || key === "ids" || key.endsWith("_id") || key.endsWith("_ids")
    || key.endsWith("Id") || key.endsWith("Ids");
}

/** Ported from internal/redact/json.go:keepIn. */
function keepIn(path: string, key: string, s: string, args: readonly string[], defs: readonly string[]): boolean {
  if (s.startsWith("data:")) return true;
  if (under(path, args)) return false;
  if (under(path, defs)) return key !== "description";
  return kept.has(key) || isID(key);
}

/** Ported from internal/redact/json.go:toolArgs. */
function toolArgs(t: string, key: string, k: string): boolean {
  if (t.endsWith("tool_use")) return k === "input";
  if (t.endsWith("_call")) return k === "arguments" || k === "input" || k === "action" || k === "operation";
  if (key === "function" || key === "functionCall" || key === "function_call") return k === "arguments" || k === "args";
  return false;
}

/** Ported from internal/redact/json.go:sealed. */
function sealed(x: Readonly<Record<string, unknown>>): boolean {
  const t = str(x["type"]);
  for (const k of signatureKeys) {
    const s = x[k];
    if (typeof s !== "string" || s === "") continue;
    if (k === "thoughtSignature" || k === "thought_signature"
      || t === "thinking" || t === "reasoning" || t.startsWith("reasoning.")) return true;
  }
  return false;
}

/** Ported from internal/redact/json.go:definitions. */
function definitions(v: unknown): readonly string[] {
  if (!isRecord(v)) return [];
  const m = v;
  const defs: string[] = [];
  for (const k of defKeys) {
    if (!(k in m)) continue;
    if (k === "text") {
      // Responses' text is the output's settings; a prompt's text is a string
      if (!isRecord(m[k])) continue;
    }
    defs.push(k);
  }
  const items = arr(m["input"]);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!isRecord(it)) continue;
    const t = str(it["type"]);
    if (defItems.has(t)) defs.push(join(join("input", String(i)), "tools"));
  }
  return defs;
}

/** What `scan` found: the vendor-sealed paths, the tool-argument paths, the definition paths. */
export interface Scanned {
  readonly signed: readonly string[];
  readonly args: readonly string[];
  readonly defs: readonly string[];
}

/** Ported from internal/redact/json.go:scan. */
function scan(body: string): Scanned | null {
  let found = false;
  for (const k of [...signatureKeys, "functionCall", "function_call", "functionResponse", "function_response", "arguments"]) {
    if (body.includes('"' + k + '"')) { found = true; break; }
  }
  if (!found) found = body.includes('tool_use"') || body.includes('_call"');
  if (!found) {
    for (const k of defKeys) { if (body.includes('"' + k + '"')) { found = true; break; } }
  }
  if (!found) return null;

  let v: unknown;
  try { v = JSON.parse(body); } catch { return null; }

  const signed: string[] = [];
  const args: string[] = [];

  const visit = (path: string, key: string, node: unknown): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) visit(join(path, String(i)), key, node[i]);
      return;
    }
    if (!isRecord(node)) return;
    const x = node;
    if (sealed(x)) { signed.push(path); return; }
    const t = str(x["type"]);
    for (const k of Object.keys(x)) {
      if (toolArgs(t, key, k) || (k === "response" && (key === "functionResponse" || key === "function_response"))) {
        args.push(join(path, k));
        continue;
      }
      visit(join(path, k), k, x[k]);
    }
  };
  visit("", "", v);
  return { signed, args, defs: definitions(v) };
}

/** Ported from internal/redact/json.go:jsonEscape — s as it goes between a JSON string's quotes. */
function jsonEscape(s: string): string {
  const out = JSON.stringify(s);
  return out.slice(1, out.length - 1);
}

/**
 * Ported from internal/redact/json.go:typeOf — the type a JSON object says it is, wherever "type"
 * sits. Named jsonTypeOf because writer.ts already exports a `typeOf` of its own (its own
 * reconstruction, kept for the response writer); two exports of one name would be ambiguous.
 */
export function jsonTypeOf(data: string): string {
  let typ = "";
  walk(data, (path, _key, s) => {
    if (path === "type") typ = s;
    return s;
  });
  return typ;
}

/** Ported from internal/redact/json.go:asJSON. */
function asJSON(key: string, eventType: string): boolean {
  return key === "arguments" || key === "partial_json" || (key === "delta" && eventType.includes("arguments"));
}

/** Ported from internal/redact/json.go:namedSecret. */
function namedSecret(key: string, s: string): boolean {
  return key !== "" && s.length >= 8 && notAVariable(s) && !timestampValue(s) && secretName(key);
}

/** Ported from internal/redact/redact.go:notAVariable. */
function notAVariable(v: string): boolean {
  const t = v.trim();
  if (t === "") return false;
  if (t.startsWith("${")) return false;
  if (t.startsWith("{{")) return false;
  if (t.length >= 2 && t.startsWith("<") && t.endsWith(">")) return false;
  if (/^(?:\*+|[xX]+|-+|_+)$/.test(t)) return false;
  return true;
}

/** Ported from internal/redact/json.go's namedSecret comment: a moment is left alone. */
function timestampValue(s: string): boolean {
  return /^\d{10}$/.test(s) || /^\d{13}$/.test(s);
}

/**
 * Ported from internal/redact/scrub.go:SecretName — the name half of a secret judgement.
 * scrub.go is not ported into this tree yet, so the negative list and the positive set below are
 * the subset MaskJSON's own doc comment names (cache/commit/object/blob/file/content/revision/
 * partition/shard/bucket/dedup/lookup/row/sort keys, serial numbers, *_id, cursor, request,
 * digest and cua-driver's element_token stay theirs; a bare `key` is not a credential).
 */
function secretName(key: string): boolean {
  const k = key.toLowerCase();
  if (k === "element_token") return false;
  if (k === "key") return false;
  if (k.includes("secret_id") || k.includes("secret_hash")) return false;
  if (k.includes("next_page_token") || k.includes("idempotency-key")) return false;
  for (const word of ["cache", "commit", "object", "blob", "file", "content", "revision",
    "partition", "shard", "bucket", "dedup", "lookup", "row", "sort", "serial", "cursor",
    "request", "digest", "id"]) {
    if (k.includes(word)) return false;
  }
  return /secret|passw|token|credential|api.?key|access.?key|private.?key|signing.?key|license.?key|auth/.test(k);
}

/** A byte-walking cursor over a JSON document; every byte outside a rewritten string is kept. */
interface Walker {
  readonly s: string;
  out: string;
  last: number;
  readonly fn: (path: string, key: string, v: string) => string;
  bare: ((path: string, key: string, raw: string) => void) | undefined;
}

/** Ported from internal/redact/json.go:walker.ws. */
function ws(s: string, i: number): number {
  while (i < s.length) {
    const c = s[i];
    if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") break;
    i++;
  }
  return i;
}

/** Ported from internal/redact/json.go:walker.str (named strEnd here) — the end of the string literal starting at i. */
function strEnd(s: string, i: number): readonly [number, boolean, boolean] {
  let escaped = false;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") { escaped = true; j++; continue; }
    if (c === '"') return [j + 1, escaped, true];
  }
  return [0, false, false];
}

/** Ported from internal/redact/json.go:walker.value. */
function value(w: Walker, start: number, path: string, key: string): readonly [number, boolean] {
  const s = w.s;
  if (start >= s.length) return [start, false];
  let i = start;
  const c = s[i];
  if (c === "{") {
    i = ws(s, i + 1);
    if (i < s.length && s[i] === "}") return [i + 1, true];
    for (;;) {
      if (i >= s.length || s[i] !== '"') return [i, false];
      const [end, esc, ok] = strEnd(s, i);
      if (!ok) return [i, false];
      let k = s.slice(i + 1, end - 1);
      if (esc) {
        try {
          const parsed: unknown = JSON.parse(s.slice(i, end));
          if (typeof parsed !== "string") return [i, false];
          k = parsed;
        } catch { return [i, false]; }
      }
      i = ws(s, end);
      if (i >= s.length || s[i] !== ":") return [i, false];
      const sub = value(w, ws(s, i + 1), join(path, k), k);
      i = sub[0];
      if (!sub[1]) return [i, false];
      i = ws(s, i);
      if (i < s.length && s[i] === ",") { i = ws(s, i + 1); continue; }
      if (i < s.length && s[i] === "}") return [i + 1, true];
      return [i, false];
    }
  }
  if (c === "[") {
    i = ws(s, i + 1);
    if (i < s.length && s[i] === "]") return [i + 1, true];
    for (let n = 0; ; n++) {
      // an array's strings are under the key the array is
      const sub = value(w, i, join(path, String(n)), key);
      i = sub[0];
      if (!sub[1]) return [i, false];
      i = ws(s, i);
      if (i < s.length && s[i] === ",") { i = ws(s, i + 1); continue; }
      if (i < s.length && s[i] === "]") return [i + 1, true];
      return [i, false];
    }
  }
  if (c === '"') {
    const [end, esc, ok] = strEnd(s, i);
    if (!ok) return [i, false];
    let lit = s.slice(i + 1, end - 1);
    if (esc) {
      try {
        const parsed: unknown = JSON.parse(s.slice(i, end));
        if (typeof parsed !== "string") return [i, false];
        lit = parsed;
      } catch { return [i, false]; }
    }
    const t = w.fn(path, key, lit);
    if (t !== lit) {
      w.out += s.slice(w.last, i) + '"' + jsonEscape(t) + '"';
      w.last = end;
    }
    return [end, true];
  }
  // a number, true, false or null
  let j = i;
  while (j < s.length && !",]} \t\r\n".includes(s.charAt(j))) j++;
  if (j === i) return [i, false];
  if (w.bare !== undefined) w.bare(path, key, s.slice(i, j));
  return [j, true];
}

/**
 * Calls fn with every string value in the document, its path and its key, and writes what fn
 * returns in its place. Everything else is kept byte for byte; a document that is not JSON comes
 * back unchanged with ok=false.
 * Ported from internal/redact/json.go:walk.
 */
export function walk(b: string, fn: (path: string, key: string, s: string) => string): readonly [string, boolean] {
  const w: Walker = { s: b, out: "", last: 0, fn, bare: undefined };
  const first = value(w, ws(b, 0), "", "");
  if (!first[1] || ws(b, first[0]) !== b.length) return [b, false];
  if (w.last === 0) return [b, true];
  return [w.out + b.slice(w.last), true];
}

/**
 * `walk` with an async fn: the callback's promise is awaited before the next string is visited, so
 * the document is rewritten in one order-preserving pass. Needed because this tree's `mask()` and
 * `apply()` are async where Go's are not.
 */
async function walkAsync(b: string, fn: (path: string, key: string, s: string) => Promise<string>): Promise<readonly [string, boolean]> {
  // The byte-walker is synchronous, so each string's replacement is resolved in a first pass —
  // in document order, because mask() keeps request-scoped state (the placeholder table, the
  // "sent before" memory) that a reordering would change — and the body is then rebuilt in one
  // synchronous pass over a lookup keyed by visit index.
  const pending: Promise<string>[] = [];
  const sites: { readonly path: string; readonly key: string; readonly s: string }[] = [];
  const collect = (path: string, key: string, s: string): string => {
    sites.push({ path, key, s });
    return s;
  };
  const [probe, ok] = walk(b, collect);
  if (!ok) return [probe, false];
  void probe;
  // Sequential await keeps the placeholder order stable.
  for (const site of sites) pending.push(fn(site.path, site.key, site.s));
  const resolved: string[] = [];
  for (const p of pending) resolved.push(await p);
  let cursor = 0;
  const [out, rebuilt] = walk(b, (path, key, s) => {
    const at = cursor++;
    const next = resolved[at];
    return next === undefined ? s : next;
  });
  return [out, rebuilt];
}

/**
 * Masks the strings of a request body and says how many values it masked. A body that isn't JSON
 * is masked as text.
 * Ported from internal/redact/json.go:MaskJSON.
 */
export async function MaskJSON(
  body: string,
  o: Options,
  deps: MaskDeps,
  putIn?: Put,
): Promise<{ readonly body: string; readonly count: number }> {
  const put: Put = putIn !== undefined ? putIn : deps.store.put(deps.ports, undefined);
  const found = scan(body);
  const signed = found === null ? null : found.signed;
  const args = found === null ? [] : found.args;
  const defs = found === null ? [] : found.defs;

  const masked = (path: string, key: string, s: string): boolean =>
    !keepIn(path, key, s, args, defs) && (signed === null || !under(path, signed));

  // What the agent defines (its tools' and schemas' descriptions) is masked by the rules alone, as
  // with the model off: it is the agent's or a tool server's text, the same in every request.
  const defsO: Options = { ...o, Model: undefined };
  let opts: Options = o;
  if (o.Model !== undefined) {
    // the model is asked once, for all of the request's texts
    const texts: string[] = [];
    const [, ok] = walk(body, (path, key, s) => {
      if (masked(path, key, s) && !under(path, defs)) texts.push(s);
      return s;
    });
    if (ok) opts = await withModel(opts, texts);
  }

  let total = 0;
  const seen: string[] = []; // value, placeholder, value, placeholder…
  const seenPut: Put = async (kind, v) => {
    const p = await put(kind, v);
    seen.push(v, p);
    return p;
  };

  // the definitions after the rest, so a value the model found in what is said is masked in them too
  const [firstOut, firstOk] = await walkAsync(body, async (path, key, s) => {
    if (s.startsWith("data:") || (signed !== null && under(path, signed))) return s;
    if (opts.Secrets && under(path, args) && namedSecret(key, s)) {
      const p = await seenPut("SECRET", s);
      total++;
      return p;
    }
    if (!masked(path, key, s) || under(path, defs)) return s;
    const so: Options = { ...opts, args: under(path, args) || key === "arguments" };
    const t = await mask(s, so, seenPut, asJSON(key, ""), deps);
    total += t.count;
    return t.text;
  });
  if (!firstOk) {
    const t = await mask(body, opts, put, false, deps);
    return { body: t.text, count: t.count };
  }

  let out = firstOut;
  let ok = true;
  if (defs.length > 0) {
    const [defsOut, defsOk] = await walkAsync(out, async (path, key, s) => {
      if (!masked(path, key, s) || !under(path, defs)) return s;
      const t = await mask(s, defsO, seenPut, asJSON(key, ""), deps);
      total += t.count;
      return t.text;
    });
    out = defsOut;
    ok = defsOk;
  }
  if (!ok) {
    const t = await mask(body, opts, put, false, deps);
    return { body: t.text, count: t.count };
  }
  if (signed === null || signed.length === 0) return { body: out, count: total };

  const remask = seen.length > 0 ? replacerOf(seen) : null;
  const [sealedOut] = await walkAsync(out, async (path, key, s) => {
    if (keepIn(path, key, s, args, defs) || !under(path, signed)) return s;
    let t = s;
    if (remask !== null) {
      const r = remask(t);
      if (r !== s) { t = r; total++; }
    }
    // and a secret masked before, though nothing else in this request has it now: the vendor wrote
    // its placeholder there too. Not personal data: a number or an address the vendor wrote of its
    // own can be one masked in another conversation, and masked, its text would no longer match
    // its signature.
    const ko: Options = { ...opts, Personal: false, Words: [], Rules: [], Model: undefined, args: false, Seen: undefined };
    const spans = knownSpans(t, ko, deps);
    const applied = await apply(t, spans, seenPut, ko, deps.ports, deps.store, deps.allowed);
    total += applied.count;
    return applied.text;
  });
  return { body: sealedOut, count: total };
}

/**
 * Swaps each value of pairs (value, placeholder, …) for its placeholder, the longest value first
 * where two start at the same place.
 * Ported from internal/redact/json.go:replacerOf.
 */
function replacerOf(pairs: readonly string[]): (s: string) => string {
  const ps: { readonly v: string; readonly p: string }[] = [];
  const have = new Set<string>();
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const v = pairs[i] ?? "";
    if (have.has(v)) continue;
    have.add(v);
    ps.push({ v, p: pairs[i + 1] ?? "" });
  }
  ps.sort((a, b) => b.v.length - a.v.length);
  return (s: string): string => {
    let out = s;
    for (const p of ps) {
      if (p.v === "") continue;
      out = out.split(p.v).join(p.p);
    }
    return out;
  };
}

/**
 * Puts the values back in a response body.
 * Ported from internal/redact/json.go:RestoreJSON.
 */
export function RestoreJSON(body: string, store: Parameters<typeof restore>[2]): string {
  const typ = jsonTypeOf(body);
  const [out, ok] = walk(body, (path, key, s) => restore(s, asJSON(key, typ), store));
  if (!ok) return restore(body, false, store);
  return out;
}
