/**
 * Pure helpers around the IR types: JSON narrowing in place of Go's decodeJSON, the event
 * collector that non-streaming encoders read, and the effort vocabulary shared by all four
 * protocols. Nothing here reaches the environment; time and ids come from injected ports.
 * @module services/gateway/ir-core
 */

import {
  Advice, File, Image, KAdvice, KAlive, KError, KImage, KSealed, KSearch, KSig, KStart, KStop, KText,
  KTextSig, KThink, KThinkStart, KToolArgs, KToolStart, KUsage, Search, Text, Thinking,
  ToolCall, ToolResult, sealResponses,
  type EventKind, type Kind, type Request,
  newEvent, newResult, newUsage,
  type AdvisedUse, type Event, type Hit, type Message, type Part, type Result, type Usage,
} from "./ir.ts";

/** Narrow an unknown JSON value to an object. Bridges Go's `map[string]any` and json.RawMessage reads. */
export function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Narrow an unknown JSON value to an array. Bridges Go's `[]any` reads. */
export function arr(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Read a JSON string, returning Go's zero value when it is one. */
export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Read a JSON number, returning Go's zero value when it is one. */
export function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Read a JSON boolean, returning Go's zero value when it is one. */
export function bool(v: unknown): boolean {
  return typeof v === "boolean" ? v : false;
}

/** Read an optional JSON number (Go's *float64 / *int). */
export function optNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** Read an optional JSON string (Go's *string). */
export function optStr(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** Read a JSON string array. */
export function strings(v: unknown): readonly string[] {
  return arr(v).filter((x): x is string => typeof x === "string");
}

/** Whether a raw JSON value is the literal null, or absent. */
export function isNil(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && v === "null");
}

/** Parse JSON text the way Go's json.Unmarshal into a value does; undefined means it failed. */
export function parseJson(text: string): unknown {
  if (text.trim() === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

/** Serialise an unknown JSON value the way Go's json.Marshal does for nil. */
export function jsonText(v: unknown): string {
  return JSON.stringify(v === undefined ? null : v);
}

/** Whether a parsed JSON object has any key (Go's len(m) > 0). */
export function hasKeys(v: unknown): boolean {
  return isRecord(v) && Object.keys(v).length > 0;
}

/** Read a data: URL into an inline image, or keep the URL. Ported from internal/gateway/chat.go:imagePart. */
export function imagePart(u: string): Part {
  if (u.startsWith("data:")) {
    const rest = u.slice("data:".length);
    const comma = rest.indexOf(",");
    if (comma >= 0) {
      const mt = rest.slice(0, comma).replace(/;base64$/, "");
      return { Kind: Image, Text: "", MediaType: mt, Data: rest.slice(comma + 1), URL: "", Detail: "", ID: "", Name: "", Args: undefined, CallID: "", IsError: false, Images: [], Standalone: undefined, Audio: [], Loads: [], Signature: "", SignedBy: "", Sealed: undefined, SealedBy: "", Hits: [] };
    }
  }
  return { Kind: Image, Text: "", MediaType: "", Data: "", URL: u, Detail: "", ID: "", Name: "", Args: undefined, CallID: "", IsError: false, Images: [], Standalone: undefined, Audio: [], Loads: [], Signature: "", SignedBy: "", Sealed: undefined, SealedBy: "", Hits: [] };
}

/** Media type of a Chat input_audio's format. Ported from internal/gateway/chat.go:audioType. */
export function audioType(format: string): string {
  const f = format.trim().toLowerCase();
  if (f === "") return "audio/wav";
  if (f.includes("/")) return f;
  if (f === "mpeg") return "audio/mp3";
  return "audio/" + f;
}

/** The fallback when a protocol cannot carry a Gemini file. Ported from internal/gateway/ir.go:attachmentText. */
export function attachmentText(p: Part): string {
  if (p.URL !== "") return "[attachment " + p.MediaType + ": " + p.URL + "]";
  return "[attachment " + p.MediaType + "]";
}

/** Whether p is reasoning api sealed. Ported from internal/gateway/ir.go:Part.sealedBy. */
export function sealedBy(p: Part, api: string): boolean {
  return p.Kind === Thinking && p.SealedBy === api && !isNil(p.Sealed);
}

/** Whether parts hold a tool call. Ported from internal/gateway/ir.go:hasCalls. */
export function hasCalls(parts: readonly Part[]): boolean {
  return parts.some((p) => p.Kind === ToolCall);
}

/** Join consecutive assistant messages when the first made calls. Ported from internal/gateway/ir.go:joinSplitCalls. */
export function joinSplitCalls(msgs: readonly Message[]): Message[] {
  const out: Message[] = [];
  for (const m of msgs) {
    const n = out.length;
    if (n > 0 && m.Role === "assistant" && out[n - 1]?.Role === "assistant" && hasCalls(out[n - 1]?.Parts ?? [])) {
      const prev = out[n - 1];
      out[n - 1] = { Role: prev.Role, Parts: [...prev.Parts, ...m.Parts] };
      continue;
    }
    out.push({ Role: m.Role, Parts: [...m.Parts] });
  }
  return out;
}

/** Whether a reply has more than thinking. Ported from internal/gateway/ir.go:saidAnything. */
export function saidAnything(parts: readonly Part[]): boolean {
  return parts.some((p) => p.Kind !== Thinking);
}

/** A tool call's arguments as a JSON object, never empty. Ported from internal/gateway/ir.go:argsOf. */
export function argsOf(p: Part): unknown {
  if (isNil(p.Args) || str(p.Args).trim() === "") return "{}";
  return p.Args;
}

/** argsOf as a string. Ported from internal/gateway/ir.go:argsString. */
export function argsString(p: Part): string {
  return str(argsOf(p));
}

/** The string form of arguments as an object; a non-JSON string is wrapped. Ported from internal/gateway/ir.go:parseArgs. */
export function parseArgs(s: string): unknown {
  const t = s.trim();
  if (t === "") return "{}";
  const parsed = parseJson(t);
  if (parsed !== undefined && isRecord(parsed) && t.startsWith("{")) return t;
  return { input: s };
}

/** Join the text parts of a message. Ported from internal/gateway/ir.go:text. */
export function textOf(parts: readonly Part[]): string {
  return parts.filter((p) => p.Kind === Text).map((p) => p.Text).join("");
}

/** Each block of the system prompt as the client sent it. Ported from internal/gateway/ir.go:Request.systemTexts. */
export function systemTexts(r: Request): string[] {
  const out = [...r.systemParts];
  for (const raw of r.systemRaw) {
    if (typeof raw === "string") {
      if (raw !== "") out.push(raw);
      continue;
    }
    const blocks = arr(raw);
    for (const b of blocks) {
      if (!isRecord(b)) continue;
      const t = str(b.text);
      if (t !== "" && (b.type === "text" || b.type === "input_text")) out.push(t);
    }
  }
  return out;
}

/** Each text of the request's last user message. Ported from internal/gateway/ir.go:lastUserTexts. */
export function lastUserTexts(r: Request): string[] {
  for (let i = r.Messages.length - 1; i >= 0; i--) {
    const m = r.Messages[i];
    if (m === undefined || m.Role !== "user") continue;
    const out: string[] = [];
    for (const p of m.Parts) if (p.Kind === Text && p.Text !== "") out.push(p.Text);
    return out;
  }
  return [];
}

/** A JSON value that is either a string or an array of text blocks. Ported from internal/gateway/ir.go:stringOrText. */
export function stringOrText(raw: unknown): string {
  if (isNil(raw)) return "";
  if (typeof raw === "string") return raw;
  const blocks = arr(raw);
  let out = "";
  for (const x of blocks) {
    if (!isRecord(x)) continue;
    switch (x.type) {
      case "text":
      case "input_text":
      case "output_text":
        out += str(x.text);
        break;
      case "tool_reference":
        // ToolSearch loads a deferred tool by naming it; the model is told it is there.
        if (out.length > 0) out += "\n";
        out += toolLoadedText(str(x.tool_name));
        break;
    }
  }
  return out;
}

/** What a tool_reference block says. The Go helper lives outside the reference snapshot; this is its call-site meaning in internal/gateway/ir.go:stringOrText. */
export function toolLoadedText(name: string): string {
  return "Tool " + name + " is loaded and available.";
}

/** The text, images and recordings of a tool's result. Ported from internal/gateway/ir.go:toolOutput. */
export function toolOutput(raw: unknown): { text: string; images: Part[]; audio: Part[] } {
  let text = stringOrText(raw);
  if (isNil(raw) || typeof raw !== "string" && !Array.isArray(raw)) {
    // A JSON array is required; a raw string is still read as text above.
    if (!(typeof raw === "string" && raw.trimStart().startsWith("["))) return { text, images: [], audio: [] };
  }
  const blocks = typeof raw === "string" ? parseJson(raw) : raw;
  if (!Array.isArray(blocks)) return { text, images: [], audio: [] };
  const images: Part[] = [];
  const audio: Part[] = [];
  for (const b of blocks) {
    if (!isRecord(b)) continue;
    switch (b.type) {
      case "image": {
        const s = isRecord(b.source) ? b.source : undefined;
        if (s !== undefined && str(s.data) !== "") {
          images.push(imagePartWithMedia(str(s.media_type), str(s.data), ""));
        } else if (s !== undefined && str(s.url) !== "") {
          images.push(imagePart(str(s.url)));
        }
        break;
      }
      case "input_image":
      case "image_url": {
        let u = "";
        let detail = str(b.detail);
        if (typeof b.image_url === "string") {
          u = b.image_url;
        } else if (isRecord(b.image_url)) {
          u = str(b.image_url.url);
          detail = str(b.image_url.detail);
        }
        if (u !== "") {
          const im = imagePart(u);
          images.push({ ...im, Detail: detail });
        }
        break;
      }
      case "input_audio": {
        const a = isRecord(b.input_audio) ? b.input_audio : undefined;
        if (a !== undefined && str(a.data) !== "") {
          audio.push(emptyPart(File, "", str(a.data), "", audioType(str(a.format))));
        }
        break;
      }
    }
  }
  for (const a of audio) {
    if (text !== "") text += "\n";
    text += attachmentText(a);
  }
  return { text, images, audio };
}

/** An image part with an explicit media type and data. Ported from internal/gateway/ir.go:toolOutput's image case. */
function imagePartWithMedia(mediaType: string, data: string, url: string): Part {
  return { ...emptyPart(Image, "", data, url, mediaType) };
}

/** A Part with Go's zero values and the given kind. */
export function emptyPart(kind: Kind, text: string, data: string, url: string, mediaType: string): Part {
  return { Kind: kind, Text: text, MediaType: mediaType, Data: data, URL: url, Detail: "", ID: "", Name: "", Args: undefined, CallID: "", IsError: false, Images: [], Standalone: undefined, Audio: [], Loads: [], Signature: "", SignedBy: "", Sealed: undefined, SealedBy: "", Hits: [] };
}

/** u with its advisor calls named by magpie's id. Ported from internal/gateway/ir.go:Usage.advisedAs. */
export function advisedAs(u: Usage, model: string): Usage {
  if (u.advised !== undefined && model !== "") {
    return { ...u, advised: { model, calls: u.advised.calls } };
  }
  return u;
}

/** Whether the vendor counted no cache for this usage. Ported from internal/gateway/ir.go:Usage.cacheNotCounted. */
export function cacheNotCounted(u: Usage): boolean {
  return u.cacheUnknown && u.CacheRead + u.CacheWrite === 0;
}

/** u without what a plugin estimated. Ported from internal/gateway/ir.go:Usage.real. */
export function real(u: Usage): Usage {
  const e = u.Estimated;
  if (e === undefined) return u;
  return {
    ...u,
    Input: Math.max(u.Input - e.Input, 0),
    Output: Math.max(u.Output - e.Output, 0),
    CacheRead: Math.max(u.CacheRead - e.CacheRead, 0),
    CacheWrite: Math.max(u.CacheWrite - e.CacheWrite, 0),
    CacheWrite1h: Math.min(u.CacheWrite1h, u.CacheWrite),
    Estimated: undefined,
  };
}

/** The request's own count plus what it counted of earlier ones. Ported from internal/gateway/ir.go:Usage.billed. */
export function billed(u: Usage): Usage {
  let out = real(u);
  const d = out.Deferred;
  if (d !== undefined) {
    out = {
      ...out,
      Input: out.Input + d.Input, Output: out.Output + d.Output,
      CacheRead: out.CacheRead + d.CacheRead, CacheWrite: out.CacheWrite + d.CacheWrite,
      CacheWrite1h: out.CacheWrite1h + d.CacheWrite1h, Reasoning: out.Reasoning + d.Reasoning,
      Deferred: undefined,
    };
  }
  return out;
}

/** Every token the prompt came to. Ported from internal/gateway/ir.go:Usage.prompt. */
export function prompt(u: Usage): number {
  return u.Input + u.CacheRead + u.CacheWrite;
}

/** A stream's prompt as one count. Ported from internal/gateway/ir.go:promptCount. */
export interface PromptCount {
  prompt: number;
  read: number;
  write: number;
}

/** A chunk's usage with its prompt counts as the reply's so far. Ported from internal/gateway/ir.go:promptCount.fit. */
export function fitPrompt(p: PromptCount, u: Usage, count: number): Usage {
  if (count > 0) p.prompt = count;
  if (u.CacheRead > 0) p.read = u.CacheRead;
  if (u.CacheWrite > 0) p.write = u.CacheWrite;
  return { ...u, Input: Math.max(p.prompt - p.read - p.write, 0), CacheRead: p.read, CacheWrite: p.write };
}

/** Fold one chunk's usage into the reply's. Ported from internal/gateway/ir.go:Usage.add. */
export function addUsage(u: Usage, v: Usage): Usage {
  let out = u;
  if (v.restart) {
    out = { ...out, Input: v.Input, CacheRead: v.CacheRead, CacheWrite: v.CacheWrite, CacheWrite1h: v.CacheWrite1h };
  }
  if (v.Input > 0) out = { ...out, Input: v.Input };
  if (v.Output > 0) out = { ...out, Output: v.Output };
  if (v.CacheRead > 0) out = { ...out, CacheRead: v.CacheRead };
  if (v.CacheWrite > 0) out = { ...out, CacheWrite: v.CacheWrite };
  if (v.CacheWrite1h > 0) out = { ...out, CacheWrite1h: v.CacheWrite1h };
  out = { ...out, cacheCreationReported: out.cacheCreationReported || v.cacheCreationReported, cacheUnknown: out.cacheUnknown || v.cacheUnknown, searches: Math.max(out.searches, v.searches) };
  if (v.Reasoning > 0) out = { ...out, Reasoning: v.Reasoning };
  if (v.Served !== "") out = { ...out, Served: v.Served };
  if (v.Upstream !== "") out = { ...out, Upstream: v.Upstream };
  if (v.Counted !== "") out = { ...out, Counted: v.Counted };
  if (v.Tier !== "") out = { ...out, Tier: v.Tier };
  if (v.RequestID !== "") out = { ...out, RequestID: v.RequestID };
  if (v.ResponseID !== "") out = { ...out, ResponseID: v.ResponseID };
  if (v.ErrType !== "") out = { ...out, ErrType: v.ErrType };
  if (v.Stop !== "") out = { ...out, Stop: v.Stop };
  if (v.Deferred !== undefined) out = { ...out, Deferred: v.Deferred };
  if (v.Estimated !== undefined) out = { ...out, Estimated: v.Estimated };
  if (v.Credits !== undefined) out = { ...out, Credits: v.Credits };
  if (v.advised !== undefined) out = { ...out, advised: v.advised };
  return out;
}

/** Assemble a Result from events. Ported from internal/gateway/ir.go:collector. */
export class Collector {
  private res: Result = newResult();
  private parts: Part[] = [];
  private args = "";
  private text = "";
  private textAt = 0;
  private fresh = false;
  private err = "";
  private errStatus = 0;
  private errCode = "";
  private errSaid: unknown = undefined;
  private errResets = 0;

  private last(k: Kind): number {
    const n = this.parts.length;
    return n > 0 && this.parts[n - 1]?.Kind === k ? n - 1 : -1;
  }

  private open(): number {
    if (this.fresh) return -1;
    const i = this.last(Thinking);
    if (i >= 0 && isNil(this.parts[i]?.Sealed)) return i;
    return -1;
  }

  private grow(i: number, s: string): void {
    if (this.textAt !== i + 1) {
      this.flush();
      this.text = this.parts[i]?.Text ?? "";
      this.textAt = i + 1;
    }
    this.text += s;
  }

  private flush(): void {
    if (this.textAt > 0) {
      const i = this.textAt - 1;
      const p = this.parts[i];
      if (p !== undefined) this.parts[i] = { ...p, Text: this.text };
      this.text = "";
      this.textAt = 0;
      this.res = { ...this.res, Parts: this.parts };
    }
  }

  private closeTool(): void {
    const i = this.last(ToolCall);
    const p = i >= 0 ? this.parts[i] : undefined;
    if (p !== undefined && isNil(p.Args)) {
      let s = this.args.trim();
      if (s === "") s = "{}";
      this.parts[i] = { ...p, Args: s };
      this.args = "";
      this.res = { ...this.res, Parts: this.parts };
    }
  }

  /** What has been said so far, without finish normalisation. */
  result(): Result {
    return this.res;
  }

  /** The error the stream last reported. */
  errorText(): string {
    return this.err;
  }

  /** Add one event. Ported from internal/gateway/ir.go:collector.add. */
  add(ev: Event): void {
    if (!isNil(ev.SafeguardResults)) this.res = { ...this.res, SafeguardResults: ev.SafeguardResults };
    if (!isNil(ev.StopDetails)) this.res = { ...this.res, StopDetails: ev.StopDetails };
    const push = (p: Part): void => {
      this.closeTool();
      this.parts.push(p);
      this.res = { ...this.res, Parts: this.parts };
    };
    const patch = (i: number, f: (p: Part) => Part): void => {
      const p = this.parts[i];
      if (p !== undefined) {
        this.parts[i] = f(p);
        this.res = { ...this.res, Parts: this.parts };
      }
    };
    switch (ev.Kind) {
      case KStart:
        this.res = { ...this.res, ID: ev.MsgID, Model: ev.Model, Usage: addUsage(this.res.Usage, ev.Usage) };
        break;
      case KText: {
        const i = this.last(Text);
        if (i >= 0) this.grow(i, ev.Text);
        else push({ ...emptyPart(Text, ev.Text, "", "", ""), block: false });
        break;
      }
      case KThinkStart:
        this.fresh = true;
        return;
      case KThink: {
        const i = this.open();
        if (i >= 0) this.grow(i, ev.Text);
        else push({ ...emptyPart(Thinking, ev.Text, "", "", ""), block: false });
        break;
      }
      case KSig: {
        const i = this.open();
        if (i >= 0) {
          const p = this.parts[i];
          if (p !== undefined) patch(i, (x) => ({ ...x, Signature: x.Signature + ev.Text, SignedBy: ev.Name !== "" ? ev.Name : x.SignedBy }));
        } else if (this.fresh) {
          push({ ...emptyPart(Thinking, "", "", "", ""), Signature: ev.Text, SignedBy: ev.Name, block: false });
        }
        break;
      }
      case KSealed: {
        const i = this.open();
        const p = i >= 0 ? this.parts[i] : undefined;
        if (p !== undefined && ev.Name === sealResponses && p.Signature === "") {
          patch(i, (x) => ({ ...x, Sealed: ev.Text, SealedBy: ev.Name }));
        } else {
          push({ ...emptyPart(Thinking, "", "", "", ""), Sealed: ev.Text, SealedBy: ev.Name, block: false });
        }
        break;
      }
      case KTextSig: {
        const i = this.last(Text);
        const p = i >= 0 ? this.parts[i] : undefined;
        if (p !== undefined && p.Signature === "") patch(i, (x) => ({ ...x, Signature: ev.Text }));
        else push({ ...emptyPart(Text, "", "", "", ""), Signature: ev.Text, block: false });
        break;
      }
      case KToolStart:
        push({ ...emptyPart(ToolCall, "", "", "", ""), ID: ev.ID, Name: ev.Name, block: false });
        break;
      case KToolArgs:
        this.args += ev.Text;
        break;
      case KStop:
        this.closeTool();
        this.res = { ...this.res, Stop: ev.Stop, AnthropicStop: ev.AnthropicStop, StopSequence: ev.StopSequence };
        break;
      case KUsage:
        this.res = { ...this.res, Usage: addUsage(addUsage(this.res.Usage, ev.Usage), { ...newUsage(), RequestID: ev.RequestID }) };
        if (ev.Model !== "") this.res = { ...this.res, Model: ev.Model };
        break;
      case KError:
        this.err = ev.Text;
        this.errStatus = ev.Status;
        this.errCode = ev.Code;
        this.errSaid = ev.Said;
        this.errResets = ev.Resets;
        break;
      case KSearch:
        push({ ...emptyPart(Search, ev.Text, "", "", ""), Hits: ev.Hits, block: false });
        break;
      case KImage:
        push({ ...emptyPart(Image, ev.Text, "", "", ev.Name), block: false });
        break;
      case KAdvice:
        push({ ...emptyPart(Advice, ev.Text, "", "", ""), ID: ev.ID, Name: ev.Code, block: false });
        break;
    }
    const k = ev.Kind;
    if (!(k === KStart || k === KUsage || k === KError || k === KAlive)) this.fresh = false;
  }

  /** Finish the reply, closing any open call and normalising the stop reason. Ported from internal/gateway/ir.go:collector.finish. */
  finish(): Result {
    this.flush();
    this.closeTool();
    if (this.res.Stop === "" || this.res.Stop === "stop") {
      let stop = "stop";
      for (const p of this.parts) if (p.Kind === ToolCall) stop = "tool";
      this.res = { ...this.res, Stop: stop };
    }
    return this.res;
  }
}

/** A new event with only the fields a caller set. Ported from internal/gateway/ir.go:Event. */
export function event(kind: EventKind, fields: Partial<Event>): Event {
  return { ...newEvent(kind), ...fields };
}

/** Normalise the effort names the APIs use. Ported from internal/gateway/ir.go:effortOf. */
export function effortOf(s: string): string {
  const lower = s.trim().toLowerCase();
  switch (lower) {
    case "minimal":
    case "none":
      return "low";
    case "low":
    case "medium":
    case "high":
    case "xhigh":
    case "max":
      return lower;
    case "ultra":
      return "max";
  }
  const alias = effortAliases[lower];
  return alias === undefined ? "" : alias;
}

/** Vendor words for reasoning levels. The Go table lives in internal/catalog (outside the reference snapshot). */
export const effortAliases: Readonly<Record<string, string>> = {
  light: "low", extra_high: "xhigh", ultra: "max",
};

/** Reasoning levels in order, weakest first. The Go table lives in internal/catalog. */
export const effortRank: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

/** Efforts weakest first; an unknown level keeps its place after its kind. Ported from internal/gateway/ir.go:ByStrength. */
export function byStrength(efforts: readonly string[]): string[] {
  const rankOf = (e: string): number => {
    const i = effortRank.indexOf(e);
    return i >= 0 ? i : effortRank.length;
  };
  return [...efforts].sort((a, b) => rankOf(a) - rankOf(b));
}

/** The nearest level the model has, a tie going up. catalog.NearestEffort is outside the reference snapshot. */
function nearestEffort(want: string, levels: readonly string[]): string {
  if (levels.length === 0 || levels.includes(want)) return want;
  const rank = effortRank.indexOf(want);
  const base = rank >= 0 ? rank : effortRank.length;
  let best = levels[0];
  let bestGap = Number.POSITIVE_INFINITY;
  for (const l of levels) {
    const i = effortRank.indexOf(l);
    const r = i >= 0 ? i : effortRank.length;
    const gap = Math.abs(r - base);
    if (gap < bestGap || (gap === bestGap && r > base)) {
      best = l;
      bestGap = gap;
    }
  }
  return best === undefined ? want : best;
}

/** The model's own level nearest the one asked for. Ported from internal/gateway/ir.go:fitEffort. */
export function fitEffort(want: string, levels: readonly string[]): string {
  let w = want;
  let ls = levels;
  if (w === "ultra") {
    w = "max";
    ls = levels.filter((l) => l !== "ultra");
  }
  return nearestEffort(w, ls);
}

/** The Anthropic thinking budget for an effort level. Ported from internal/gateway/ir.go:budgetOf. */
export function budgetOf(effort: string): number {
  switch (effort) {
    case "low": return 4096;
    case "medium": return 10000;
    case "high": return 24000;
    case "xhigh":
    case "max": return 32000;
  }
  return 10000;
}

/** The Anthropic thinking budget an effort string reads as. Ported from internal/gateway/ir.go:ThinkingBudget. */
export function thinkingBudget(effort: string): number {
  return budgetOf(effortOf(effort));
}

/** The effort nearest a thinking budget. Ported from internal/gateway/ir.go:effortOfBudget. */
export function effortOfBudget(n: number): string {
  if (n <= 0) return "";
  if (n <= 4096) return "low";
  if (n <= 12000) return "medium";
  if (n <= 24000) return "high";
  return "xhigh";
}
