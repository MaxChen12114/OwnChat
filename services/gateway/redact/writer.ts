/**
 * Put the values back in a vendor's answer on its way to the agent. A stream is restored event
 * by event; anything else at Finish. A placeholder split between events is held until the next
 * one, by which text of the stream it is a piece of. Transcription of
 * internal/redact/writer.go; the HTTP writer is an injected port and the JSON walker is a
 * small raw-text parser so a reply's own formatting is kept.
 * @module services/gateway/redact/writer
 */

import type { PlaceholderStore } from "./tag.ts";
import { partialTail, restore, restoreJSON } from "./restore.ts";

/** The HTTP response writer, injected in place of net/http.ResponseWriter. */
export interface HttpResponsePort {
  header(name: string): string;
  deleteHeader(name: string): void;
  writeHeader(code: number): void;
  /** write bytes as text; returns how many were written */
  write(text: string): number;
  flush(): void;
}

/** How the reply is being handled. Ported from internal/redact/writer.go's mode constants. */
export const unknown: number = 0;
/** Ported from internal/redact/writer.go's mode constants. */
export const stream: number = 1;
/** Ported from internal/redact/writer.go's mode constants. */
export const whole: number = 2;
/** Ported from internal/redact/writer.go's mode constants. */
export const asIs: number = 3;

/** Keys whose text is sealed by the vendor. Reconstructed from redact.go:sealedText's call sites (signatureKeys is outside the snapshot). */
export const signatureKeys: readonly string[] = ["signature", "thoughtSignature", "thought_signature"];
/** Keys whose text is JSON inside JSON. Reconstructed from writer.go:asJSON's call sites (outside the snapshot). */
export const jsonKeys: readonly string[] = ["content", "text", "partialArgs", "partial_args", "arguments", "response", "output_text"];

/** Whether a string is sealed and goes on as it came. Ported from internal/redact/writer.go:sealedText. */
export function sealedText(key: string, s: string): boolean {
  return signatureKeys.includes(key) || s.startsWith("data:") || key === "data" && s.length >= 64 && !/[ \n]/.test(s);
}

/** Whether the reply mode is JSON text. Stands in for writer.go:asJSON. */
export function asJSON(key: string, typ: string): boolean {
  return key !== "text" && jsonKeys.includes(key) || typ === "function_call" && key === "arguments";
}

/** Events that say nothing while the model is slow. Ported from internal/redact/writer.go:waitEvents. */
export const waitEvents: readonly string[] = ["ping", "keepalive", "response.in_progress", "response.queued"];

/** The type of an event, as the proto names it. Stands in for writer.go:typeOf (outside the snapshot). */
export function typeOf(data: string): string {
  const tokens = tokensOf(data);
  for (const t of tokens) {
    if (t.path === "type" && t.value !== "") return t.value;
  }
  return "";
}

/** Whether an event is one of waitEvents. Ported from internal/redact/writer.go:waiting. */
export function waiting(name: string, data: string): boolean {
  const typ = typeOf(data);
  return waitEvents.includes(typ === "" ? name : typ);
}

/** A string or scalar in raw JSON, with its path and the key that led to it. */
interface Token {
  readonly path: string;
  readonly key: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
  readonly kind: "string" | "bare";
}

/** Read the strings and bare scalars of raw JSON, keeping their places. */
function tokensOf(data: string): readonly Token[] {
  const out: Token[] = [];
  let i = 0;
  const space = (): void => { while (i < data.length && /[ \t\r\n]/.test(data[i])) i++; };
  const stringAt = (): string => {
    const start = i;
    i++;
    while (i < data.length && data[i] !== '"') {
      if (data[i] === "\\") i++;
      i++;
    }
    if (i < data.length) i++;
    return JSON.parse(data.slice(start, i));
  };
  const value = (path: string, key: string): void => {
    space();
    if (data[i] === '"') {
      const start = i;
      const v = stringAt();
      out.push({ path, key, value: v, start, end: i, kind: "string" });
      return;
    }
    if (data[i] === "{") {
      i++;
      object(path);
      return;
    }
    if (data[i] === "[") {
      i++;
      array(path);
      return;
    }
    const start = i;
    while (i < data.length && !/[,}\]]/.test(data[i])) i++;
    out.push({ path, key, value: data.slice(start, i).trim(), start, end: i, kind: "bare" });
  };
  const object = (path: string): void => {
    space();
    if (data[i] === "}") { i++; return; }
    for (;;) {
      space();
      const key = stringAt();
      space();
      if (data[i] === ":") i++;
      const at = path === "" ? key : path + "." + key;
      value(at, key);
      space();
      if (data[i] === ",") { i++; continue; }
      if (i < data.length) i++;
      break;
    }
  };
  const array = (path: string): void => {
    space();
    if (data[i] === "]") { i++; return; }
    let n = 0;
    for (;;) {
      value(path + "." + n, "");
      n++;
      space();
      if (data[i] === ",") { i++; continue; }
      if (i < data.length) i++;
      break;
    }
  };
  value("", "");
  return out;
}

/** Apply fn to each string of raw JSON, keeping every other byte. Stands in for writer.go:walk. */
function walk(data: string, fn: (path: string, key: string, value: string) => string): string {
  let out = "";
  let last = 0;
  for (const t of tokensOf(data)) {
    if (t.kind !== "string") continue;
    out += data.slice(last, t.start) + JSON.stringify(fn(t.path, t.key, t.value));
    last = t.end;
  }
  return out + data.slice(last);
}

/** Which text of a stream each string of an event is a piece of. Ported from internal/redact/writer.go:pieces. */
class Pieces {
  readonly names: Map<string, string> = new Map();
  readonly strs: string[] = [];

  /** of is the text the string at path is a piece of. Ported from internal/redact/writer.go:pieces.of. */
  of(path: string): { readonly text: string; readonly piece: boolean; readonly more: boolean } {
    const segs = path.split(".");
    let b = "";
    let part = -1;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i] ?? "";
      const at = segs.slice(0, i + 1).join(".");
      let name = s;
      if (i < segs.length - 1 && isIndexSeg(s)) {
        if (this.has(at, "index")) name = "#" + (this.names.get(at + ".index") ?? "");
        else if (this.has(at, "jsonPath") || this.has(at, "json_path")) name = "@" + (this.names.get(at + ".jsonPath") ?? "") + (this.names.get(at + ".json_path") ?? "");
        else if (this.has(at, "id")) name = "$" + (this.names.get(at + ".id") ?? "");
        if (this.names.get(at + ".thought") === "true") name += "+thought";
        if (i > 0 && segs[i - 1] === "parts") part = i + 1;
      }
      if (i > 0) b += ".";
      b += name;
    }
    const text = b;
    if (part < 0) return { text, piece: true, more: true };
    const own = segs.slice(part);
    if (own.length === 1 && own[0] === "text") return { text, piece: true, more: true };
    if (own.length === 4 && (own[0] === "functionCall" || own[0] === "function_call") && (own[1] === "partialArgs" || own[1] === "partial_args") && isIndexSeg(own[2] ?? "") && (own[3] === "stringValue" || own[3] === "string_value")) {
      const at = segs.slice(0, part + 3).join(".");
      return { text, piece: true, more: this.names.get(at + ".willContinue") === "true" || this.names.get(at + ".will_continue") === "true" };
    }
    return { text, piece: false, more: false };
  }

  has(at: string, key: string): boolean {
    return this.names.has(at + "." + key);
  }

  /** A text two strings here could go on with goes on with neither. Ported from internal/redact/writer.go:pieces.on. */
  on(tails: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
    const at: Record<string, string> = {};
    const n: Record<string, number> = {};
    for (const path of this.strs) {
      const info = this.of(path);
      if (!info.piece) continue;
      if (tails[info.text] !== undefined) {
        at[info.text] = path;
        n[info.text] = (n[info.text] ?? 0) + 1;
      }
    }
    const out: Record<string, string> = {};
    for (const t of Object.keys(at)) {
      const path = at[t];
      if (path !== undefined && n[t] === 1) out[path] = t;
    }
    return out;
  }
}

/** Piece names that tell an object in an array apart. Ported from internal/redact/writer.go:pieceNames. */
export const pieceNames: Readonly<Record<string, boolean>> = {
  index: true, jsonPath: true, json_path: true, id: true,
  thought: true, willContinue: true, will_continue: true,
};

/** Read the pieces of an event. Ported from internal/redact/writer.go:piecesOf. */
function piecesOf(data: string): Pieces {
  const p = new Pieces();
  const note = (path: string, key: string, v: string): void => {
    if (pieceNames[key] === true) p.names.set(path, v);
  };
  for (const t of tokensOf(data)) {
    if (t.kind === "string") p.strs.push(t.path);
    note(t.path, t.key, t.value);
  }
  return p;
}

/** Whether s is an array index. Ported from internal/redact/writer.go:isIndexSeg. */
function isIndexSeg(s: string): boolean {
  if (s === "") return false;
  for (const c of s) if (c < "0" || c > "9") return false;
  return true;
}

/** An event held because one of its texts ended in the start of a placeholder. Ported from internal/redact/writer.go:held. */
interface Held {
  readonly ctx: string;
  readonly tails: Readonly<Record<string, string>>;
  readonly text: Readonly<Record<string, string>>;
  readonly cuts: Readonly<Record<string, string>>;
  readonly full: string;
  readonly pre: string;
  readonly post: string;
  readonly data: string;
}

/** The held event as it goes out ahead of the next one. Ported from internal/redact/writer.go:held.out. */
function heldOut(h: Held, on: Readonly<Record<string, boolean>>): string {
  if (Object.keys(on).length === 0) return h.full;
  const d = walk(h.data, (path, _key, s): string => {
    const cut = h.cuts[path];
    const t = h.text[path];
    if (cut !== undefined && t !== undefined && on[t] === true) return cut;
    return s;
  });
  return rebuild(h.pre, d, h.post);
}

/** How long the comment lines and blank lines at the start of b are. Ported from internal/redact/writer.go:commentLines. */
export function commentLines(b: string): number {
  let n = 0;
  while (n < b.length && (b[n] === ":" || b[n] === "\n" || b[n] === "\r")) {
    const i = b.indexOf("\n", n);
    if (i < 0 || b[n] === "\r" && i !== n + 1) break;
    n = i + 1;
  }
  return n;
}

/** Where the first complete SSE event ends, and the length of its blank line. Ported from internal/redact/writer.go:eventEnd. */
export function eventEnd(b: string): readonly [number, number] {
  const i = b.indexOf("\n\n");
  const j = b.indexOf("\r\n\r\n");
  if (i < 0 && j < 0) return [-1, 0];
  if (j >= 0 && (i < 0 || j < i)) return [j, 4];
  return [i, 2];
}

/** pre + data + post. Ported from internal/redact/writer.go:rebuild. */
function rebuild(pre: string, data: string, post: string): string {
  return pre + data + post;
}

/** The one data line of an event that has JSON in it. Ported from internal/redact/writer.go:splitEvent. */
export function splitEvent(ev: string): { readonly name: string; readonly data: string; readonly pre: string; readonly post: string; readonly ok: boolean } {
  const lines = ev.split("\n");
  let at = -1;
  let off = 0;
  let name = "";
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? "";
    const t = l.replace(/[\r\n]+$/, "");
    if (t.startsWith("event:")) name = t.slice(6).trim();
    else if (t.startsWith("data:")) {
      if (at >= 0) return { name: "", data: "", pre: "", post: "", ok: false };
      at = i;
    }
    if (at < 0) off += l.length + 1;
    lines[i] = t;
  }
  if (at < 0) return { name: "", data: "", pre: "", post: "", ok: false };
  const l = lines[at] ?? "";
  const start = l.length > 5 && l[5] === " " ? 6 : 5;
  const d = l.slice(start);
  if (d === "" || d[0] !== "{" && d[0] !== "[") return { name: "", data: "", pre: "", post: "", ok: false };
  return { name, data: d, pre: ev.slice(0, off + start), post: ev.slice(off + l.length), ok: true };
}

/** What says which text an event goes on with. Ported from internal/redact/writer.go:eventCtx. */
export function eventCtx(data: string): string {
  let b = "";
  const tokens = tokensOf(data);
  for (const t of tokens) {
    if (t.path === "type" || t.path === "item_id") b += t.path + "=" + t.value + ";";
  }
  for (const k of [`"index":`, `"output_index":`, `"content_index":`]) {
    const i = data.indexOf(k);
    if (i < 0) continue;
    let e = i + k.length;
    while (e < data.length && (/[0-9]/.test(data[e]) || data[e] === " ")) e++;
    b += k + data.slice(i + k.length, e) + ";";
  }
  return b;
}

/** Content types of bytes that aren't text. Ported from internal/redact/writer.go:binaryType. */
export function binaryType(ct: string): boolean {
  const lower = ct.toLowerCase();
  return ["audio/", "image/", "video/", "application/octet-stream", "application/pdf", "application/zip"].some((t) => lower.startsWith(t));
}

/** The writer, putting values back in what a vendor answers. Ported from internal/redact/writer.go:Writer. */
export class RedactWriter {
  private mode: number = unknown;
  private buf = "";
  private pending: Held | undefined;
  private done = false;
  private readonly put = new Map<string, number>();
  private readonly missedRef = { n: 0 };

  // Field assignments, not parameter properties: Node's strip-only TypeScript mode rejects them.
  private readonly w: HttpResponsePort;
  private readonly store: PlaceholderStore;

  constructor(w: HttpResponsePort, store: PlaceholderStore) {
    this.w = w;
    this.store = store;
  }

  /** How many places of each placeholder the answer had put back. */
  Put(): Readonly<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.put) out[k] = v;
    return out;
  }

  /** How many places had a placeholder this magpie no longer knows. */
  Unresolved(): number {
    return this.missedRef.n;
  }

  /** Read a response header from the wrapped writer. */
  header(name: string): string {
    return this.w.header(name);
  }

  /** Remove a response header from the wrapped writer. */
  deleteHeader(name: string): void {
    this.w.deleteHeader(name);
  }

  decide(first: string): void {
    const ct = this.w.header("Content-Type");
    const enc = this.w.header("Content-Encoding");
    if (enc !== "" && enc.toLowerCase() !== "identity") this.mode = asIs;
    else if (ct.includes("event-stream")) this.mode = stream;
    else if (ct === "" && (first.startsWith("event:") || first.startsWith("data:") || first.startsWith(":"))) this.mode = stream;
    else if (binaryType(ct)) this.mode = asIs;
    else this.mode = whole;
  }

  writeHeader(code: number): void {
    if (this.mode === unknown) {
      if (this.w.header("Content-Type") !== "") this.decide("");
      if (this.mode !== asIs) this.w.deleteHeader("Content-Length");
    }
    this.w.writeHeader(code);
  }

  write(p: string): number {
    if (this.mode === unknown) {
      this.decide(p);
      if (this.mode !== asIs) this.w.deleteHeader("Content-Length");
    }
    if (this.mode === asIs) return this.w.write(p);
    if (this.mode === whole) {
      this.buf += p;
      return p.length;
    }
    this.buf += p;
    for (;;) {
      const c = commentLines(this.buf);
      if (c > 0) {
        this.w.write(this.buf.slice(0, c));
        this.buf = this.buf.slice(c);
        continue;
      }
      const [i, n] = eventEnd(this.buf);
      if (i < 0) break;
      const ev = this.buf.slice(0, i + n);
      this.buf = this.buf.slice(i + n);
      this.event(ev);
    }
    return p.length;
  }

  flush(): void {
    if (this.mode !== whole) this.w.flush();
  }

  /** Write what is still held. Ported from internal/redact/writer.go:Finish. */
  finish(): void {
    if (this.done) return;
    this.done = true;
    if (this.mode === whole) {
      this.w.write(restoreJSON(this.buf, this.store, this.put, this.missedRef));
    } else if (this.mode === stream) {
      if (this.pending !== undefined) {
        this.w.write(this.pending.full);
        this.pending = undefined;
      }
      if (this.buf !== "") this.w.write(restore(this.buf, false, this.store, this.put, this.missedRef));
    }
    this.flush();
  }

  /** Put the values back in one event and write it, or hold it. Ported from internal/redact/writer.go:event. */
  private event(ev: string): void {
    if (this.pending === undefined && !this.store.holding()) {
      this.w.write(ev);
      return;
    }
    const split = splitEvent(ev);
    if (!split.ok) {
      this.release();
      this.w.write(restore(ev, false, this.store, this.put, this.missedRef));
      return;
    }
    const { name, data, pre, post } = split;
    if (this.pending !== undefined && waiting(name, data)) {
      this.w.write(rebuild(pre, restoreJSON(data, this.store, this.put, this.missedRef), post));
      return;
    }
    const ctx = name + "|" + eventCtx(data);
    let texts: Pieces | undefined;
    let carry: Record<string, string> | undefined;
    const p = this.pending;
    if (p !== undefined) {
      let on: Record<string, boolean> | undefined;
      if (p.ctx === ctx) {
        texts = piecesOf(data);
        const found = texts.on(p.tails);
        for (const path of Object.keys(found)) {
          const t = found[path];
          if (t === undefined) continue;
          if (carry === undefined) {
            carry = {};
            on = {};
          }
          carry[path] = p.tails[t] ?? "";
          on[t] = true;
        }
      }
      this.w.write(heldOut(p, on ?? {}));
      this.pending = undefined;
    }
    let typ = typeOf(data);
    if (typ === "") typ = name;
    const tails: Record<string, string> = {};
    const text: Record<string, string> = {};
    const cuts: Record<string, string> = {};
    let anyTail = false;
    const restored = walk(data, (path, key, s): string => {
      let value = s;
      const c = carry?.[path];
      if (c !== undefined) value = c + value;
      if (sealedText(key, value)) return value;
      this.missedRef.n += this.store.unresolvedIn(value);
      if (signatureKeys.includes(key) === false && key !== "obfuscation") {
        const n = partialTail(value, this.store);
        if (n > 0) {
          if (texts === undefined) texts = piecesOf(data);
          const info = texts.of(path);
          if (info.more && info.piece && tails[info.text] === undefined) {
            anyTail = true;
            tails[info.text] = value.slice(value.length - n);
            text[path] = info.text;
            cuts[path] = restore(value.slice(0, value.length - n), asJSON(key, typ), this.store);
          }
        }
      }
      return restore(value, asJSON(key, typ), this.store, this.put);
    });
    const full = rebuild(pre, restored, post);
    if (!anyTail) {
      this.w.write(full);
      return;
    }
    this.pending = { ctx, tails, text, cuts, full, pre, post, data: restored };
  }

  /** Let go of a held event without restoring it. Ported from internal/redact/writer.go:release. */
  private release(): void {
    const p = this.pending;
    if (p === undefined) return;
    this.pending = undefined;
    this.w.write(p.full);
  }
}
