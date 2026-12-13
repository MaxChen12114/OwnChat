/**
 * Gemini upstream reply decoding: Google's GenerateContentResponse (the reply Code Assist wraps
 * in `{response}`) read into the shared IR, streaming or whole. This is the reverse of
 * gemini-body.ts's renderGemini/GeminiEncoder: without it a Gemini-native provider can send a
 * request but never receives its answer.
 *
 * Everything here is a literal transcription of internal/gateway/codeassist.go's decoder half
 * (codeAssistDecoder and the helpers it calls) plus the part shape of
 * internal/gateway/gemini.go. Field names, case order and fallbacks are kept as Go wrote them.
 * @module services/gateway/gemini-decode
 */

import {
  KError, KImage, KSearch, KSig, KStart, KStop, KText, KTextSig, KThink, KToolArgs, KToolStart, KUsage,
  newEvent, newUsage, type Event, type GatewayPorts, type Hit, type Result, type Usage,
} from "./ir.ts";
import { Collector, fitPrompt, isNil, isRecord, jsonText, num, str, arr, type PromptCount } from "./ir-core.ts";
import { signedID } from "./wire.ts";

/** The namespace Gemini's own tools live in. Ported from internal/gateway/codeassist.go:1812. */
export const geminiNamespace = "default_api";

/** The tool call marker Gemini writes in its text: "call:" + geminiNamespace + ":". Ported from internal/gateway/codeassist.go:1810. */
export const callMarker = "call:" + geminiNamespace + ":";

/** What stands before a tool name Google would turn away. Ported from internal/gateway/codeassist.go:1815. */
const nameLead = "_x_";

/** Bounds a call written out as text: one that goes on longer is taken for text after all. Ported from internal/gateway/codeassist.go:1842. */
const maxHeld = 256 << 10;

/** Quotes a string in the calls Gemini writes out as text. Ported from internal/gateway/codeassist.go:1893. */
const ctrl46 = "<ctrl46>";

/** One Gemini content. Ported from internal/gateway/gemini.go:60. */
export interface GeminiContent {
  readonly role?: string;
  readonly parts?: readonly unknown[];
}

/**
 * One candidate of a GenerateContentResponse. Ported from internal/gateway/codeassist.go:2044.
 * Go's struct carries no index and no safetyRatings: neither is read, so neither is declared.
 */
export interface GeminiCandidate {
  readonly content?: GeminiContent;
  readonly finishReason?: string;
  readonly finishMessage?: string;
  readonly groundingMetadata?: Readonly<Record<string, unknown>>;
}

/** A GenerateContentResponse, the reply a Gemini upstream gives. Ported from internal/gateway/codeassist.go:2044. */
export interface GeminiChunk {
  readonly candidates?: readonly GeminiCandidate[];
  readonly usageMetadata?: Readonly<Record<string, unknown>>;
  readonly modelVersion?: string;
  readonly responseId?: string;
  readonly promptFeedback?: Readonly<Record<string, unknown>>;
}

/** One step of a decoded stream: the events an SSE frame made, and the reply as assembled so far. */
export interface ResultDelta {
  readonly events: readonly Event[];
  readonly result: Result;
  /** The stream ended: this delta's result is collector.finish()'s, the whole reply. */
  readonly done: boolean;
}

/** A fresh set of ports, for a caller that has none: ids only need to be unique within a process. */
let idSeq = 0;
function defaultPorts(): GatewayPorts {
  return {
    now: (): number => Date.now(),
    newID: (): string => {
      idSeq += 1;
      return idSeq.toString(16);
    },
    log: (): void => {},
  };
}

/** A call's tool name without Gemini's namespace. Ported from internal/gateway/codeassist.go:1830. */
export function toolOfCall(name: string): string {
  let out = name;
  for (const sep of [":", "."]) {
    const prefix = geminiNamespace + sep;
    if (out.startsWith(prefix) && out.length > prefix.length) {
      out = out.slice(prefix.length);
      break;
    }
  }
  return out.startsWith(nameLead) ? out.slice(nameLead.length) : out;
}

/** A Gemini finishReason as a shared Stop value. Ported from internal/gateway/codeassist.go:2071. */
export function stopFromGemini(s: string): string {
  switch (s) {
    case "MAX_TOKENS":
      return "length";
    case "STOP":
    case "FINISH_REASON_UNSPECIFIED":
    case "OTHER":
      return "stop";
    case "MALFORMED_FUNCTION_CALL":
    case "UNEXPECTED_TOOL_CALL":
      return "stop";
  }
  // SAFETY, RECITATION, BLOCKLIST, PROHIBITED_CONTENT, SPII, ...
  return "filter";
}

/**
 * The Stop a promptFeedback.blockReason means. Gemini reports a blocked prompt with no candidate
 * at all, so the finishReason path above never runs; Go's decoder has no promptFeedback branch
 * (internal/gateway/codeassist.go reads no such field), so this reads the reason through
 * stopFromGemini's own vocabulary instead of inventing a second one.
 */
export function blockReasonStop(reason: string): string {
  return reason === "" ? "" : stopFromGemini(reason);
}

/** Whether c is an identifier character in a written-out call. Ported from internal/gateway/codeassist.go:1922. */
function isIdent(c: string): boolean {
  return c === "_" || c === "-" || c === "." || ("0" <= c && c <= "9") || ("a" <= c && c <= "z") || ("A" <= c && c <= "Z");
}

/**
 * Where the brace open at s[i] closes, with braces inside <ctrl46> quotes left out; -1 where it
 * doesn't in s. Ported from internal/gateway/codeassist.go:1928.
 */
function closeBrace(s: string, i: number): number {
  let depth = 0;
  let at = i;
  while (at < s.length) {
    if (s.startsWith(ctrl46, at)) {
      const k = s.indexOf(ctrl46, at + ctrl46.length);
      if (k < 0) return -1;
      // Go advances 2*len(ctrl46)+k from the opening quote, which lands just past the closing one.
      at = k + ctrl46.length;
      continue;
    }
    const c = s[at];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return at;
    }
    at++;
  }
  return -1;
}

/** Where a bare value ends: at the "," of the next ",key:" outside brackets, or the end. Ported from internal/gateway/codeassist.go:2016. */
function nextKey(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === ",") {
      if (depth !== 0) continue;
      let k = i + 1;
      while (k < s.length && s[k] === " ") k++;
      const start = k;
      while (k < s.length && isIdent(s[k] ?? "")) k++;
      if (k > start && k < s.length && s[k] === ":") return i;
    }
  }
  return s.length;
}

/** Whether text is one whole JSON value. Stands in for Go's json.Valid. */
function isJSON(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Make a written-out call's arguments a JSON object. They come as JSON's own members or as
 * key:value pairs, the value quoted with <ctrl46>, JSON, or bare text running to the next
 * ",key:" or the end. Ported from internal/gateway/codeassist.go:1956.
 */
function textArgs(body: string): { args: string; ok: boolean } {
  const trimmed = body.trim();
  if (trimmed === "") return { args: "{}", ok: true };
  if (isJSON("{" + trimmed + "}")) return { args: "{" + trimmed + "}", ok: true };
  let out = "{";
  let rest = trimmed;
  let first = true;
  while (rest !== "") {
    let k = 0;
    while (k < rest.length && isIdent(rest[k] ?? "")) k++;
    if (k === 0 || k === rest.length || rest[k] !== ":") return { args: "", ok: false };
    const key = JSON.stringify(rest.slice(0, k));
    rest = rest.slice(k + 1);
    let val = "";
    if (rest.startsWith(ctrl46)) {
      const after = rest.slice(ctrl46.length);
      const e = after.indexOf(ctrl46);
      if (e < 0) return { args: "", ok: false };
      val = JSON.stringify(after.slice(0, e));
      rest = after.slice(e + ctrl46.length).replace(/^ +/, "");
      if (rest !== "") {
        if (rest[0] !== ",") return { args: "", ok: false };
        rest = rest.slice(1).replace(/^ +/, "");
      }
    } else {
      const e = nextKey(rest);
      const v = rest.slice(0, e).trim();
      val = isJSON(v) ? v : JSON.stringify(v);
      rest = rest.slice(e);
      if (rest !== "") rest = rest.slice(1).replace(/^ +/, "");
    }
    if (!first) out += ",";
    out += key + ":" + val;
    first = false;
  }
  out += "}";
  return { args: out, ok: true };
}

/**
 * Read a call written out as text at the start of s, call:default_api:<tool>{<args>}: its tool,
 * its arguments as JSON and its length; a length of 0 where s may yet be one and isn't all here,
 * -1 where it isn't one. Ported from internal/gateway/codeassist.go:1899.
 */
function textCall(s: string): { name: string; args: string; n: number } {
  let j = callMarker.length;
  while (j < s.length && isIdent(s[j] ?? "")) j++;
  if (j === s.length) return { name: "", args: "", n: 0 };
  const name = s.slice(callMarker.length, j);
  if (name === "" || s[j] !== "{") return { name: "", args: "", n: -1 };
  const end = closeBrace(s, j);
  if (end < 0) return { name: "", args: "", n: 0 };
  const made = textArgs(s.slice(j + 1, end));
  if (!made.ok) return { name: "", args: "", n: -1 };
  return { name, args: made.args, n: end + 1 };
}

/**
 * A part of Google's codeExecution as text: the code in a fence named for its language, what it
 * printed in a plain one, and an outcome other than OUTCOME_OK said beside it. Ported from
 * internal/gateway/codeassist.go:1787.
 */
export function ranCode(p: Readonly<Record<string, unknown>>): string {
  if (isRecord(p.executableCode)) {
    const c = p.executableCode;
    return "\n```" + str(c.language).toLowerCase() + "\n" + str(c.code).replace(/\n+$/, "") + "\n```\n";
  }
  const r = isRecord(p.codeExecutionResult) ? p.codeExecutionResult : {};
  let out = "";
  const outcome = str(r.outcome);
  if (outcome !== "" && outcome !== "OUTCOME_OK") out += "\n" + outcome + ":";
  const printed = str(r.output).replace(/\n+$/, "");
  if (printed !== "") out += "\n```\n" + printed + "\n```\n";
  return out;
}

/** Parse JSON text; undefined when it isn't one. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** An error in a shape of its own, still the reply's end. Ported from internal/gateway/chat.go:carriedError, as chat-decode.ts carries it. */
function carriedError(data: string, ports: GatewayPorts): Event | undefined {
  const v = parse(data);
  if (!isRecord(v) || typeof v.error !== "string") return undefined;
  return { ...newEvent(KError), Text: str(v.error), Resets: ports.now() };
}

/** An error's status code from the body: Google's error.code. Ported from internal/gateway:sniff.go:namedStatus. */
function namedStatus(data: string): number {
  const v = parse(data);
  if (!isRecord(v) || !isRecord(v.error)) return 0;
  return num(v.error.code);
}

/** The error text when the body has no message. Ported from internal/gateway/chat.go:streamErrorText, as chat-decode.ts carries it. */
function streamErrorText(data: string): string {
  const v = parse(data);
  if (!isRecord(v) || !isRecord(v.error)) return data;
  return str(v.error.message);
}

/** A field Go reads as a string, or null. */
function optStringShape(v: unknown): boolean {
  return v === undefined || v === null || typeof v === "string";
}

/** A field Go reads as an int, or null. */
function optIntShape(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "number" && Number.isInteger(v));
}

/** A pointer to a struct of the named fields, each held to shape. */
function structShape(v: unknown, fields: (o: Readonly<Record<string, unknown>>) => boolean): boolean {
  if (v === undefined || v === null) return true;
  return isRecord(v) && fields(v);
}

/** One gPart, held to the Go struct's types. Ported from internal/gateway/gemini.go:23. */
function partShapeOk(p: unknown): boolean {
  if (!isRecord(p)) return false;
  if (!optStringShape(p.text) || !optStringShape(p.thoughtSignature)) return false;
  if (p.thought !== undefined && p.thought !== null && typeof p.thought !== "boolean") return false;
  const response = p.functionResponse;
  if (response !== undefined && response !== null) {
    // FunctionResponse.Parts is Gemini 3's multimodal tool result (gemini.go:52-56).
    if (!isRecord(response) || !partsShapeOk(response.parts)) return false;
  }
  return structShape(p.inlineData, (o) => optStringShape(o.mimeType) && optStringShape(o.data))
    && structShape(p.fileData, (o) => optStringShape(o.mimeType) && optStringShape(o.fileUri))
    && structShape(p.executableCode, (o) => optStringShape(o.language) && optStringShape(o.code))
    && structShape(p.codeExecutionResult, (o) => optStringShape(o.outcome) && optStringShape(o.output))
    && structShape(p.functionCall, (o) => optStringShape(o.id) && optStringShape(o.name))
    && structShape(response, (o) => optStringShape(o.id) && optStringShape(o.name));
}

/** A []gPart, held to the Go type: an array of parts, or null. */
function partsShapeOk(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  return Array.isArray(v) && v.every(partShapeOk);
}

/**
 * One candidate, held to the Go struct's types. Ported from internal/gateway/codeassist.go:2044.
 * Go's candidate struct has no index member: candidate.index and safetyRatings are unknown fields
 * to it and are ignored whatever they hold, so they are not checked here either.
 */
function candidateShapeOk(c: unknown): boolean {
  if (!isRecord(c)) return false;
  if (!optStringShape(c.finishReason) || !optStringShape(c.finishMessage)) return false;
  if (c.content !== undefined && c.content !== null) {
    if (!isRecord(c.content) || !partsShapeOk(c.content.parts)) return false;
  }
  return structShape(c.groundingMetadata, (g) => {
    if (!optStringArrayShape(g.webSearchQueries)) return false;
    if (g.groundingChunks === undefined || g.groundingChunks === null) return true;
    if (!Array.isArray(g.groundingChunks)) return false;
    return g.groundingChunks.every((chunk) =>
      isRecord(chunk) && structShape(chunk.web, (w) => optStringShape(w.title) && optStringShape(w.uri)));
  });
}

/** A field Go reads as []string, or null. */
function optStringArrayShape(v: unknown): boolean {
  return v === undefined || v === null || (Array.isArray(v) && v.every((s) => typeof s === "string"));
}

/**
 * Whether parsed is what Go's json.Unmarshal into codeAssistDecoder.decode's anonymous struct
 * accepts. Go returns an error for a field of the wrong JSON type — {"error":"..."} is no error
 * object, so its decode fails and the body takes carriedError's path (#1933) — and the decoder
 * must fail the same way, or a shape it can't read becomes a reply that said nothing.
 */
function chunkShapeOk(parsed: Readonly<Record<string, unknown>>): boolean {
  if (!structShape(parsed.error, (e) => optStringShape(e.message))) return false;
  // The embedded geminiChunk's own fields, whichever branch c ends up read from.
  if (parsed.candidates !== undefined && parsed.candidates !== null) {
    if (!Array.isArray(parsed.candidates)) return false;
    if (!parsed.candidates.every(candidateShapeOk)) return false;
  }
  if (parsed.usageMetadata !== undefined && parsed.usageMetadata !== null) {
    if (!isRecord(parsed.usageMetadata)) return false;
    const u = parsed.usageMetadata;
    for (const k of ["promptTokenCount", "candidatesTokenCount", "thoughtsTokenCount", "cachedContentTokenCount"]) {
      if (!optIntShape(u[k])) return false;
    }
  }
  if (!optStringShape(parsed.modelVersion) || !optStringShape(parsed.responseId)) return false;
  // Response *geminiChunk: a wrong-typed value there fails the whole Unmarshal too.
  if (parsed.response === undefined || parsed.response === null) return true;
  return isRecord(parsed.response) && chunkShapeOk(parsed.response);
}

/**
 * Gemini's reply stream decoder: Gemini chunks, each wrapped in {response}. Ported from
 * internal/gateway/codeassist.go:1636, where the type is named codeAssistDecoder.
 *
 * It runs every candidate's parts into one answer, as Go does (internal/gateway/gemini.go:262:
 * "codeAssistDecoder runs every candidate's parts into it"). Candidate.index is not carried: the
 * IR has no place for it and Go never reads it.
 */
export class CodeAssistDecoder {
  private started = false;
  private tools = false;
  private stopped = false;
  /** A googleSearch's grounding told already: it is given again with each chunk after it. */
  private searched = false;
  private usage: Usage | undefined = undefined;
  private prompt: PromptCount = { prompt: 0, read: 0, write: 0 };
  /** Text that may be the start of a call the model wrote out as text, kept back until it is one or isn't. */
  private held = "";

  /** Decode one SSE data line (or one whole body). Ported from internal/gateway/codeassist.go:1650. */
  decode(data: string, emit: (ev: Event) => void, ports: GatewayPorts = defaultPorts()): void {
    const parsed = parse(data);
    if (!isRecord(parsed)) {
      // an error in a shape of its own is still the reply's end (#1933)
      const e = carriedError(data, ports);
      if (e !== undefined) emit(e);
      return;
    }
    // Go's json.Unmarshal fails on a field of the wrong type, and that failure is what sends a
    // body like {"error":"..."} down carriedError's path. Read the same way.
    if (!chunkShapeOk(parsed)) {
      const e = carriedError(data, ports);
      if (e !== undefined) emit(e);
      return;
    }
    if (isRecord(parsed.error)) {
      // at the status it names, Google's code: a 400 INVALID_ARGUMENT is the request's fault,
      // never asked again nor the account's (sse_bare.go)
      emit({
        ...newEvent(KError),
        Text: str(parsed.error.message) !== "" ? str(parsed.error.message) : streamErrorText(data),
        Status: namedStatus(data),
      });
      return;
    }
    const c: Readonly<Record<string, unknown>> = isRecord(parsed.response) ? parsed.response : parsed;
    const u = isRecord(c.usageMetadata) ? c.usageMetadata : undefined;
    if (u !== undefined) {
      this.usage = fitPrompt(
        this.prompt,
        {
          ...newUsage(),
          CacheRead: num(u.cachedContentTokenCount),
          Output: num(u.candidatesTokenCount) + num(u.thoughtsTokenCount),
          Reasoning: num(u.thoughtsTokenCount),
        },
        num(u.promptTokenCount),
      );
    }
    if (!this.started) {
      this.started = true;
      // the prompt's count rides on the first chunk: told at the start, as Anthropic's
      // message_start tells it, which Claude Code's context meter reads before the turn ends (#1887)
      let prompt: Usage = newUsage();
      if (this.usage !== undefined) {
        prompt = { ...newUsage(), Input: this.usage.Input, CacheRead: this.usage.CacheRead };
      }
      emit({ ...newEvent(KStart), MsgID: str(c.responseId), Model: str(c.modelVersion), Usage: prompt });
    }
    const candidates = arr(c.candidates);
    for (const raw of candidates) {
      if (!isRecord(raw)) continue;
      const cand = raw;
      const content = isRecord(cand.content) ? cand.content : {};
      for (const part of arr(content.parts)) {
        const p: Readonly<Record<string, unknown>> = isRecord(part) ? part : {};
        const fc = isRecord(p.functionCall) ? p.functionCall : undefined;
        const inline = isRecord(p.inlineData) ? p.inlineData : undefined;
        const text = str(p.text);
        const signature = str(p.thoughtSignature);
        if (fc !== undefined) {
          this.flush(emit);
          let id = str(fc.id);
          if (id === "") id = "call_" + ports.newID();
          // Args is json.RawMessage in Go: absent (len 0) and the literal null both become {}.
          const args = isNil(fc.args) || str(fc.args) === "null" ? "{}" : jsonText(fc.args);
          this.tools = true;
          // its signature rides in the id, and comes back off it (signedID, unsignCalls),
          // as on chat (#687, #1445)
          emit({ ...newEvent(KToolStart), ID: signedID(id, signature), Name: toolOfCall(str(fc.name)) });
          emit({ ...newEvent(KToolArgs), Text: args });
        } else if (p.thought === true) {
          this.flush(emit);
          if (text !== "") emit({ ...newEvent(KThink), Text: text });
          if (signature !== "") emit({ ...newEvent(KSig), Text: signature });
        } else if (inline !== undefined && str(inline.data) !== "") {
          // a picture an image model drew (gemini-*-image): its thought images, drafts on the
          // way, stay with the reasoning above (#620)
          this.flush(emit);
          emit({ ...newEvent(KImage), Name: str(inline.mimeType), Text: str(inline.data) });
        } else if (isRecord(p.executableCode) || isRecord(p.codeExecutionResult)) {
          // what Google's codeExecution ran and gave back, as text in the answer: no other API
          // has a part for code Google ran, and left out the answer read as if it had none
          this.text(ranCode(p), emit, ports);
        } else if (text !== "" || signature !== "") {
          this.text(text, emit, ports);
          if (signature !== "") {
            // Gemini's signature on its text, after it (#1445)
            this.flush(emit);
            emit({ ...newEvent(KTextSig), Text: signature });
          }
        }
      }
      const g = isRecord(cand.groundingMetadata) ? cand.groundingMetadata : undefined;
      if (g !== undefined && !this.searched) {
        // what googleSearch found: the pages, by their site's name and an address of Google's
        // that leads to them
        const hits: Hit[] = [];
        for (const chunk of arr(g.groundingChunks)) {
          if (!isRecord(chunk) || !isRecord(chunk.web)) continue;
          const uri = str(chunk.web.uri);
          if (uri === "") continue;
          const title = str(chunk.web.title);
          hits.push({ title: title !== "" ? title : uri, url: uri });
        }
        const queries = arr(g.webSearchQueries).filter((q): q is string => typeof q === "string");
        if (hits.length > 0 || queries.length > 0) {
          this.flush(emit);
          this.searched = true;
          emit({ ...newEvent(KSearch), Text: queries.join("; "), Hits: hits });
        }
      }
      const finish = str(cand.finishReason);
      if (finish !== "" && !this.stopped) {
        this.flush(emit);
        if (!this.tools && (finish === "MALFORMED_FUNCTION_CALL" || finish === "UNEXPECTED_TOOL_CALL")) {
          // the model made a call and Google would not take it as one ("Malformed function call:
          // call:default_api:Name{…}"): the call is in the message, whole, and the client can run
          // it. Left alone the reply read as empty, though it had cost tokens, and was asked again
          // for nothing (fwxkogaia on X)
          const message = str(cand.finishMessage);
          const at = message.indexOf(callMarker);
          if (at >= 0) {
            const call = textCall(message.slice(at));
            if (call.n > 0) {
              this.tools = true;
              emit({ ...newEvent(KToolStart), ID: "call_" + ports.newID(), Name: toolOfCall(call.name) });
              emit({ ...newEvent(KToolArgs), Text: call.args });
            }
          }
        }
        this.stopped = true;
        let stop = stopFromGemini(finish);
        if (this.tools && stop === "stop") stop = "tool";
        emit({ ...newEvent(KStop), Stop: stop });
      }
    }
    // A prompt Google blocked comes back with no candidate at all, its reason only in
    // promptFeedback. Go has no such branch (see blockReasonStop); without it a blocked prompt
    // would read as a reply that said nothing.
    if (!this.stopped && candidates.length === 0 && isRecord(c.promptFeedback)) {
      const stop = blockReasonStop(str(c.promptFeedback.blockReason));
      if (stop !== "") {
        this.stopped = true;
        emit({ ...newEvent(KStop), Stop: stop });
      }
    }
    if (this.stopped && this.usage !== undefined) {
      emit({ ...newEvent(KUsage), Usage: this.usage });
      this.usage = undefined;
    }
  }

  /** Pass a text part on, making any call written out in it a call. Ported from internal/gateway/codeassist.go:1845. */
  private text(s: string, emit: (ev: Event) => void, ports: GatewayPorts): void {
    s = this.held + s;
    this.held = "";
    const say = (t: string): void => {
      if (t !== "") emit({ ...newEvent(KText), Text: t });
    };
    for (;;) {
      const at = s.indexOf(callMarker);
      if (at < 0) {
        // a tail that may be the start of the marker waits for the next part
        let k = callMarker.length - 1;
        for (; k > 0 && !s.endsWith(callMarker.slice(0, k)); k--) {
          // shrink k until the tail could be the marker's start
        }
        say(s.slice(0, s.length - k));
        this.held = s.slice(s.length - k);
        return;
      }
      say(s.slice(0, at));
      s = s.slice(at);
      const call = textCall(s);
      if (call.n === 0 && s.length < maxHeld) {
        // not all here yet
        this.held = s;
        return;
      }
      if (call.n <= 0) {
        // not a call
        say(s.slice(0, callMarker.length));
        s = s.slice(callMarker.length);
        continue;
      }
      this.tools = true;
      emit({ ...newEvent(KToolStart), ID: "call_" + ports.newID(), Name: call.name });
      emit({ ...newEvent(KToolArgs), Text: call.args });
      s = s.slice(call.n);
    }
  }

  /** Pass held text on as text: what comes next isn't more of it. Ported from internal/gateway/codeassist.go:1885. */
  private flush(emit: (ev: Event) => void): void {
    if (this.held !== "") {
      emit({ ...newEvent(KText), Text: this.held });
      this.held = "";
    }
  }
}

/** The Go name of CodeAssistDecoder, for a caller that knows the original. */
export const GeminiDecoder = CodeAssistDecoder;

/**
 * A whole GenerateContentResponse as the IR Result. Go's route turns a whole body into the stream
 * it stands for (internal/gateway/stream_off.go:109 geminiWholeEvents: one body is one data event,
 * a JSON array is one per member), the decoder reads it (codeassist.go:1650) and collector.finish
 * assembles the reply (internal/gateway/ir.go:990).
 */
export function decodeGemini(body: unknown, ports: GatewayPorts = defaultPorts()): Result {
  const decoder = new GeminiDecoder();
  const col = new Collector();
  // geminiWholeEvents: a body that is a JSON array gives one event per member; anything else is one.
  const chunks: readonly unknown[] = Array.isArray(body) ? body : [body];
  for (const chunk of chunks) {
    decoder.decode(typeof chunk === "string" ? chunk : jsonText(chunk), (ev) => col.add(ev), ports);
  }
  return col.finish();
}

/**
 * One chunk in isolation as the reply so far. A chunk carries neither the turn's start nor the
 * finish a whole reply needs, hence Partial; the streaming entry point is decodeGeminiStream.
 */
export function decodeGeminiChunk(chunk: unknown, ports: GatewayPorts = defaultPorts()): Partial<Result> {
  const decoder = new GeminiDecoder();
  const col = new Collector();
  decoder.decode(typeof chunk === "string" ? chunk : jsonText(chunk), (ev) => col.add(ev), ports);
  return col.result();
}

/** One SSE frame: its event name and its data lines joined. */
interface SseFrame {
  readonly event: string;
  readonly data: string;
}

/** Whether a value is a ReadableStream, told apart from an AsyncIterable of strings. */
function isReadableStream(source: unknown): source is ReadableStream<Uint8Array | string> {
  if (typeof source !== "object" || source === null) return false;
  const probe: { getReader?: unknown } = source;
  return typeof probe.getReader === "function";
}

/**
 * The frames of an SSE stream, one at a time. Data lines of one frame are joined with newlines
 * (internal/gateway/sse.go:readSSE); a comment or an unknown field is skipped; a blank line ends
 * the frame. An error the upstream wrote as a JSON value on a line of its own — no "data:" before
 * it — is handed on as the data event it means (internal/gateway/sse_bare.go:bareErrors).
 */
async function* readSSE(source: AsyncIterable<string> | ReadableStream<Uint8Array | string>): AsyncIterable<SseFrame> {
  let buf = "";
  let held = "";
  let event = "";
  let data: string[] = [];
  const endFrame = (): SseFrame | undefined => {
    if (data.length === 0) {
      event = "";
      return undefined;
    }
    const frame: SseFrame = { event, data: data.join("\n") };
    event = "";
    data = [];
    return frame;
  };
  /** What a line that may be a bare error value comes to. */
  const bareFrame = (line: string): SseFrame | undefined => {
    let value: unknown = parse(held === "" ? line : held + "\n" + line);
    if (value === undefined) {
      if (held === "") held = line;
      else held += "\n" + line;
      return undefined;
    }
    held = "";
    if (Array.isArray(value) && value.length === 1) value = value[0];
    if (!isRecord(value) || (!isRecord(value.error) && value.type !== "error")) return undefined;
    return { event: "", data: JSON.stringify(value) };
  };
  /** Whether a line is SSE's own: a field or a comment. Ported from internal/gateway/sse_bare.go:sseField. */
  const isSseField = (t: string): boolean =>
    t.startsWith("data:") || t.startsWith("event:") || t.startsWith("id:") || t.startsWith("retry:") || t.startsWith(":");
  /** One line, as the frame it ends (or none). */
  const lineFrame = (raw: string): SseFrame | undefined => {
    const trimmed = raw.trim();
    if (held !== "") {
      // an event's line: what was held was no JSON of its own, and goes as it came (skipped)
      if (trimmed === "" || isSseField(trimmed)) held = "";
      else return bareFrame(raw);
    }
    if (raw === "") return endFrame();
    if (raw.startsWith(":")) return undefined;
    if (raw.startsWith("event:")) {
      event = raw.slice(6).trim();
      return undefined;
    }
    if (raw.startsWith("data:")) {
      data.push(raw.slice(5).replace(/^ /, ""));
      return undefined;
    }
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) return bareFrame(raw);
    // any other line is no SSE field: the reader skips it, as Go's scanner does
    return undefined;
  };
  const feed = function* (chunk: string): Generator<SseFrame> {
    buf += chunk;
    for (;;) {
      const at = buf.indexOf("\n");
      if (at < 0) return;
      // ScanLines drops a trailing carriage return
      const raw = buf.slice(0, at).replace(/\r$/, "");
      buf = buf.slice(at + 1);
      const made = lineFrame(raw);
      if (made !== undefined) yield made;
    }
  };
  if (isReadableStream(source)) {
    const reader = source.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = typeof value === "string" ? value : decoder.decode(value, { stream: true });
        yield* feed(text);
      }
      yield* feed(decoder.decode());
    } finally {
      reader.releaseLock();
    }
  } else {
    for await (const chunk of source) yield* feed(chunk);
  }
  if (buf !== "") {
    const made = lineFrame(buf.replace(/\r$/, ""));
    buf = "";
    if (made !== undefined) yield made;
  }
  if (held !== "") {
    // a held value that never parsed is released as it came, and read as no event
    held = "";
  }
  const last = endFrame();
  if (last !== undefined) yield last;
}

/**
 * A Gemini reply stream as IR deltas, one per SSE frame that said anything: the events it made,
 * and the reply as assembled so far. The final delta (done) carries collector.finish()'s result,
 * the whole reply. Ported from internal/gateway/sse.go:readSSE and
 * internal/gateway/codeassist.go:1650.
 */
export async function* decodeGeminiStream(
  source: AsyncIterable<string> | ReadableStream<Uint8Array | string>,
  ports: GatewayPorts = defaultPorts(),
): AsyncIterable<ResultDelta> {
  const decoder = new GeminiDecoder();
  const col = new Collector();
  for await (const frame of readSSE(source)) {
    const events: Event[] = [];
    decoder.decode(frame.data, (ev) => {
      events.push(ev);
      col.add(ev);
    }, ports);
    if (events.length > 0) yield { events, result: col.result(), done: false };
  }
  yield { events: [], result: col.finish(), done: true };
}
