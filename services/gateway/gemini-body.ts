/**
 * Gemini outbound translation: the unwrapped request inside Code Assist's envelope, the reply
 * parts, usageMetadata, grounding and the SSE encoder. Port of the outbound half of
 * internal/gateway/gemini.go.
 * @module services/gateway/gemini-body
 */

import {
  KError, KImage, KSearch, KStart, KStop, KText, KTextSig, KThink, KToolArgs, KToolStart, KUsage,
  newUsage, type GatewayPorts, type Hit, type Part, type Request, type Result,
  type SseWriter, type Usage,
} from "./ir.ts";
import { Collector, isNil, isRecord, jsonText, parseArgs, prompt } from "./ir-core.ts";
import { geminiParts } from "./gemini.ts";

/** A shared Stop value as Gemini's finishReason. Ported from internal/gateway/gemini.go:stopToGemini. */
export function stopToGemini(s: string): string {
  if (s === "length") return "MAX_TOKENS";
  if (s === "filter") return "SAFETY";
  return "STOP";
}

/** An IR Usage as Gemini usageMetadata. Ported from internal/gateway/gemini.go:Usage.gemini. */
export function usageGemini(u: Usage): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {
    promptTokenCount: prompt(u),
    candidatesTokenCount: Math.max(u.Output - u.Reasoning, 0),
    totalTokenCount: prompt(u) + u.Output,
  };
  if (u.CacheRead > 0) out.cachedContentTokenCount = u.CacheRead;
  if (u.Reasoning > 0) out.thoughtsTokenCount = u.Reasoning;
  return out;
}

/** A reply's searches as Gemini groundingMetadata. Ported from internal/gateway/gemini.go:grounding. */
export function grounding(parts: readonly Part[]): Readonly<Record<string, unknown>> | undefined {
  const queries: string[] = [];
  const chunks: Record<string, unknown>[] = [];
  const seen: Record<string, boolean> = {};
  let searched = false;
  for (const p of parts) {
    if (p.Kind !== "web_search") continue;
    searched = true;
    for (const q of p.Text.split("; ")) {
      const t = q.trim();
      if (t !== "" && !queries.includes(t)) queries.push(t);
    }
    for (const h of p.Hits) {
      if (h.url === "" || seen[h.url] === true) continue;
      seen[h.url] = true;
      chunks.push({ web: { uri: h.url, title: h.title !== "" ? h.title : h.url } });
    }
  }
  if (!searched) return undefined;
  const g: Record<string, unknown> = { groundingChunks: chunks };
  if (queries.length > 0) g.webSearchQueries = queries;
  return g;
}

/** A Gemini model in GET /v1beta/models shape. Ported from internal/gateway/gemini.go:geminiModel. */
export function geminiModel(id: string, name: string, description: string): Readonly<Record<string, unknown>> {
  return {
    name: "models/" + id, displayName: name, description,
    supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"],
  };
}

/** A Gemini request's tools, from the IR tools and GoogleTools. */
function geminiToolsOf(r: Request): Record<string, unknown>[] | undefined {
  const out: Record<string, unknown>[] = [];
  if (r.Tools.length > 0) {
    const declarations: Record<string, unknown>[] = [];
    for (const t of r.Tools) {
      const fn: Record<string, unknown> = { name: t.Name, description: t.Description };
      if (!isNil(t.Schema)) {
        if (t.Deferred) fn.parametersJsonSchema = t.Schema;
        else fn.parameters = t.Schema;
      }
      declarations.push(fn);
    }
    out.push({ functionDeclarations: declarations });
  }
  for (const g of r.GoogleTools) if (isRecord(g)) out.push(g);
  return out.length > 0 ? out : undefined;
}

/** The Code Assist envelope's request body. buildCodeAssistSent lives outside the reference snapshot; this reproduces the fields geminiRequest reads back. */
export function buildCodeAssistSent(r: Request, model: string, agent: string): string {
  const req: Record<string, unknown> = {
    model,
    contents: r.Messages.map((m) => ({
      role: m.Role === "assistant" ? "model" : "user",
      parts: geminiParts(m.Parts),
    })),
  };
  if (r.System !== "") req.systemInstruction = { parts: [{ text: r.System }] };
  const tools = geminiToolsOf(r);
  if (tools !== undefined) req.tools = tools;
  if (r.ToolChoice !== "") {
    const mode = r.ToolChoice === "none" ? "NONE" : r.ToolChoice === "required" || r.ToolChoice.startsWith("name:") ? "ANY" : "AUTO";
    const config: Record<string, unknown> = { mode };
    if (r.ToolChoice.startsWith("name:")) config.allowedFunctionNames = [r.ToolChoice.slice("name:".length)];
    req.toolConfig = { functionCallingConfig: config };
  }
  const gen: Record<string, unknown> = {};
  if (r.MaxTokens > 0) gen.maxOutputTokens = r.MaxTokens;
  if (r.Temp !== undefined) gen.temperature = r.Temp;
  if (r.TopP !== undefined) gen.topP = r.TopP;
  if (r.Stop.length > 0) gen.stopSequences = [...r.Stop];
  if (r.Format !== undefined && !r.Format.told) {
    if (r.Format.Schema !== undefined) gen.responseJsonSchema = r.Format.Schema;
    else gen.responseMimeType = "application/json";
  }
  if (r.Thinking || r.Effort !== "" || r.ThinkOff) {
    const tc: Record<string, unknown> = { includeThoughts: !r.hideThoughts };
    if (r.ThinkOff && r.OffLevel !== "") tc.thinkingLevel = r.OffLevel;
    else if (r.Effort !== "") tc.thinkingLevel = r.Effort;
    gen.thinkingConfig = tc;
  }
  if (!isNil(r.ImageConfig)) gen.imageConfig = r.ImageConfig;
  if (r.GenConfig !== undefined) {
    for (const [k, v] of Object.entries(r.GenConfig)) if (gen[k] === undefined) gen[k] = v;
  }
  if (Object.keys(gen).length > 0) req.generationConfig = gen;
  req.stream = r.Stream;
  return JSON.stringify({ request: req, agent });
}

/** The request inside Code Assist's envelope, unwrapped for a Gemini upstream. Ported from internal/gateway/gemini.go:geminiRequest. */
export function geminiRequest(r: Request, model: string, agent: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(buildCodeAssistSent(r, model, agent));
  if (!isRecord(parsed) || !isRecord(parsed.request)) throw new Error("empty Gemini request");
  const out: Record<string, unknown> = { ...parsed.request };
  const si = out.systemInstruction;
  if (isRecord(si)) {
    const copy: Record<string, unknown> = { ...si };
    delete copy.role;
    out.systemInstruction = copy;
  }
  delete out.stream;
  if (r.GenConfig !== undefined && Object.keys(r.GenConfig).length > 0) {
    const gen = isRecord(out.generationConfig) ? { ...out.generationConfig } : {};
    for (const [k, v] of Object.entries(r.GenConfig)) if (gen[k] === undefined) gen[k] = v;
    out.generationConfig = gen;
  }
  return out;
}

/** A generateContent body for an upstream that speaks Gemini itself. Ported from internal/gateway/gemini.go:buildGemini. */
export function buildGemini(r: Request, model: string): string {
  const req = geminiRequest(r, model, "gemini");
  req.model = model;
  return JSON.stringify(req);
}

/** Encode events as a Gemini streamGenerateContent stream. Ported from internal/gateway/gemini.go:geminiEncoder. */
export class GeminiEncoder {
  private id = "";
  private started = false;
  private tool: Part | undefined;
  private args = "";
  private col = new Collector();

  /** Create an encoder writing to an injected SSE sink. */
  // Field assignments, not parameter properties: Node strip-only mode rejects them.
  private readonly w: SseWriter;
  private readonly ports: GatewayPorts;
  private model: string;

  constructor(w: SseWriter, ports: GatewayPorts, model: string) {
    this.w = w;
    this.ports = ports;
    this.model = model;
  }

  /** Write one chunk. Ported from internal/gateway/gemini.go:geminiEncoder.chunk. */
  private chunk(parts: readonly Record<string, unknown>[] | undefined, finish: string, usage: Readonly<Record<string, unknown>> | undefined): void {
    if ((parts === undefined || parts.length === 0) && finish === "" && usage === undefined) return;
    const cand: Record<string, unknown> = { content: { role: "model", parts: parts === undefined ? [] : [...parts] }, index: 0 };
    if (finish !== "") cand.finishReason = finish;
    const msg: Record<string, unknown> = { candidates: [cand], modelVersion: this.model, responseId: this.id };
    if (usage !== undefined) msg.usageMetadata = usage;
    this.w.event("", jsonText(msg));
  }

  /** Open the stream. Ported from internal/gateway/gemini.go:geminiEncoder.start. */
  private start(ev: import("./ir.ts").Event): void {
    if (this.started) return;
    this.started = true;
    this.id = ev.MsgID;
    if (this.id === "") this.id = this.ports.newID();
    if (ev.Model !== "") this.model = ev.Model;
    this.w.begin();
  }

  /** Send the tool call whose arguments were still arriving. Ported from internal/gateway/gemini.go:geminiEncoder.flushTool. */
  private flushTool(): void {
    if (this.tool === undefined) return;
    const tool: Part = { ...this.tool, Args: parseArgs(this.args) };
    this.chunk(geminiParts([tool]), "", undefined);
    this.tool = undefined;
    this.args = "";
  }

  /** Encode one event. Ported from internal/gateway/gemini.go:geminiEncoder.event. */
  event(ev: import("./ir.ts").Event): void {
    if (ev.Kind !== KStart && !this.started) this.start({ ...ev, Kind: KStart, MsgID: "", Model: "" });
    switch (ev.Kind) {
      case KStart:
        this.start(ev);
        break;
      case KText:
        this.flushTool();
        this.chunk(geminiParts([{ ...emptyTextPart(), Text: ev.Text }]), "", undefined);
        break;
      case KThink:
        this.flushTool();
        this.chunk(geminiParts([{ ...emptyThoughtPart(), Text: ev.Text }]), "", undefined);
        break;
      case KTextSig:
        this.flushTool();
        this.chunk([{ text: "", thoughtSignature: ev.Text }], "", undefined);
        break;
      case KImage:
        this.flushTool();
        this.chunk(geminiParts([{ ...emptyImagePart(ev.Name), Data: ev.Text }]), "", undefined);
        break;
      case KToolStart:
        this.flushTool();
        this.tool = { ...emptyToolPart(), ID: ev.ID, Name: ev.Name };
        break;
      case KToolArgs:
        if (this.tool !== undefined) this.args += ev.Text;
        break;
      case KSearch: {
        this.flushTool();
        const g = grounding([{ ...emptySearchPart(), Text: ev.Text, Hits: ev.Hits }]);
        if (g !== undefined) {
          this.w.event("", jsonText({
            candidates: [{ content: { role: "model", parts: [] }, index: 0, groundingMetadata: g }],
            modelVersion: this.model, responseId: this.id,
          }));
        }
        break;
      }
      case KError: {
        const code = ev.Status === 0 ? 502 : ev.Status;
        const status = code >= 500 ? "INTERNAL" : code === 429 ? "RESOURCE_EXHAUSTED" : "INVALID_ARGUMENT";
        this.w.event("", jsonText({ error: { code, message: ev.Text, status } }));
        break;
      }
    }
    this.col.add(ev);
  }

  /** Google's SDK takes only data lines, so a keepalive sends nothing. Ported from internal/gateway/gemini.go:geminiEncoder.keepalive. */
  keepalive(): void {}

  /** Close the stream. Ported from internal/gateway/gemini.go:geminiEncoder.finish. */
  finish(): void {
    if (!this.started) this.start({ ...emptyEvent(), Kind: KStart });
    this.flushTool();
    const res = this.col.finish();
    this.chunk(undefined, stopToGemini(res.Stop), usageGemini(res.Usage));
  }
}

/** A Result in a non-streaming Gemini reply. Ported from internal/gateway/gemini.go:renderGemini. */
export function renderGemini(res: Result, model: string, ports: GatewayPorts): string {
  const usedModel = res.Model !== "" ? res.Model : model;
  const id = res.ID !== "" ? res.ID : ports.newID();
  const cand: Record<string, unknown> = {
    content: { role: "model", parts: geminiParts(res.Parts) },
    finishReason: stopToGemini(res.Stop), index: 0,
  };
  const g = grounding(res.Parts);
  if (g !== undefined) cand.groundingMetadata = g;
  return JSON.stringify({
    candidates: [cand], usageMetadata: usageGemini(res.Usage), modelVersion: usedModel, responseId: id,
  });
}

/** Part zero values used by the encoder's inline parts. */
function emptyTextPart(): Part {
  return { Kind: "text", Text: "", MediaType: "", Data: "", URL: "", Detail: "", ID: "", Name: "", Args: undefined, CallID: "", IsError: false, Images: [], Standalone: undefined, Audio: [], Loads: [], Signature: "", SignedBy: "", Sealed: undefined, SealedBy: "", Hits: [] };
}
/** A thinking part zero value. */
function emptyThoughtPart(): Part { return { ...emptyTextPart(), Kind: "thinking" }; }
/** An image part zero value. */
function emptyImagePart(mediaType: string): Part { return { ...emptyTextPart(), Kind: "image", MediaType: mediaType }; }
/** A tool-call part zero value. */
function emptyToolPart(): Part { return { ...emptyTextPart(), Kind: "tool_call" }; }
/** A search part zero value. */
function emptySearchPart(): Part { return { ...emptyTextPart(), Kind: "web_search" }; }
/** An empty event used to open a stream before any real event. */
function emptyEvent(): import("./ir.ts").Event {
  return {
    Kind: KStart, Status: 0, Text: "", ID: "", Name: "", MsgID: "", Model: "", Stop: "",
    AnthropicStop: "", StopSequence: undefined, Code: "", RequestID: "", Usage: newUsage(),
    Hits: [], SafeguardResults: undefined, StopDetails: undefined, Estimated: undefined,
    Wait: 0, Resets: 0, Said: undefined,
  };
}
