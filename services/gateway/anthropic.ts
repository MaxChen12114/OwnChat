/**
 * Anthropic Messages inbound translation. readAdvised is readAnthropic with Claude Code's
 * advisor calls admitted; advisor instructions are left as Claude Code wrote them. Block order,
 * cache marks and the output_config effort fallback follow internal/gateway/anthropic.go.
 * @module services/gateway/anthropic
 */

import { newRequest, sealAnthropic, type Message, type Part, type Request } from "./ir.ts";
import {
  effortOf, effortOfBudget, emptyPart, isNil, isRecord, num, optNum, parseArgs, parseJson,
  str, strings, stringOrText, toolOutput,
} from "./ir-core.ts";
import { videoPart } from "./chat.ts";
import { anthropicInID } from "./anthropic-ids.ts";
import { formatName } from "./wire.ts";

/** One block of an Anthropic message. Ported from internal/gateway/anthropic.go:aBlock. */
export interface ABlock {
  readonly Type: string;
  readonly Text?: string;
  readonly Source?: { readonly Type: string; readonly MediaType?: string; readonly Data?: string; readonly URL?: string };
  readonly ID?: string;
  readonly Name?: string;
  readonly Input?: unknown;
  readonly ToolUseID?: string;
  readonly Content?: unknown;
  readonly IsError?: boolean;
  readonly Thinking?: string;
  readonly Signature?: string;
  readonly CacheControl?: Readonly<Record<string, string>>;
  readonly sealed?: unknown;
}

/** An Anthropic request body. Ported from internal/gateway/anthropic.go:aRequest. */
export interface ARequest {
  readonly model: string;
  readonly system?: unknown;
  readonly cache_control?: unknown;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly {
    readonly type?: string; readonly name: string; readonly description?: string;
    readonly input_schema?: unknown; readonly cache_control?: unknown;
    readonly defer_loading?: boolean; readonly model?: string;
  }[];
  readonly tool_choice?: { readonly type: string; readonly name?: string; readonly disable_parallel_tool_use?: boolean };
  readonly max_tokens?: number;
  readonly temperature?: number;
  readonly top_p?: number;
  readonly stop_sequences?: readonly string[];
  readonly stream?: boolean;
  readonly thinking?: { readonly type: string; readonly budget_tokens?: number };
  readonly output_config?: { readonly effort?: string; readonly format?: { readonly type: string; readonly schema?: unknown } };
  readonly metadata?: unknown;
  readonly speed?: string;
  readonly safeguards?: unknown;
}

/** Mutable shape used while reading a request; assignable to the readonly ARequest. */
interface MutableARequest {
  model: string;
  system?: unknown;
  cache_control?: unknown;
  messages: { role: string; content: unknown }[];
  tools?: { type?: string; name: string; description?: string; input_schema?: unknown; cache_control?: unknown; defer_loading?: boolean; model?: string }[];
  tool_choice?: { type: string; name?: string; disable_parallel_tool_use?: boolean };
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
  thinking?: { type: string; budget_tokens?: number };
  output_config?: { effort?: string; format?: { type: string; schema?: unknown } };
  metadata?: unknown;
  speed?: string;
  safeguards?: unknown;
}

/** Read an Anthropic body into an aRequest shape. */
export function readARequest(body: string): ARequest {
  const parsed: unknown = parseJson(body);
  if (!isRecord(parsed)) throw new Error("invalid request: body is not a JSON object");
  const out: MutableARequest = { model: str(parsed.model), messages: [] };
  if (Array.isArray(parsed.tools)) {
    const tools: NonNullable<MutableARequest["tools"]> = [];
    for (const t of parsed.tools) {
      if (!isRecord(t)) continue;
      tools.push({
        type: t.type === undefined ? undefined : str(t.type), name: str(t.name),
        description: t.description === undefined ? undefined : str(t.description),
        input_schema: t.input_schema, cache_control: t.cache_control,
        defer_loading: t.defer_loading === undefined ? undefined : boolOf(t.defer_loading),
        model: t.model === undefined ? undefined : str(t.model),
      });
    }
    out.tools = tools;
  }
  for (const m of Array.isArray(parsed.messages) ? parsed.messages : []) {
    if (!isRecord(m)) continue;
    out.messages.push({ role: str(m.role), content: m.content });
  }
  if (parsed.system !== undefined) out.system = parsed.system;
  if (parsed.cache_control !== undefined) out.cache_control = parsed.cache_control;
  if (isRecord(parsed.tool_choice)) {
    out.tool_choice = {
      type: str(parsed.tool_choice.type), name: parsed.tool_choice.name === undefined ? undefined : str(parsed.tool_choice.name),
      disable_parallel_tool_use: parsed.tool_choice.disable_parallel_tool_use === undefined ? undefined : boolOf(parsed.tool_choice.disable_parallel_tool_use),
    };
  }
  if (parsed.max_tokens !== undefined) out.max_tokens = num(parsed.max_tokens);
  if (parsed.temperature !== undefined) out.temperature = optNum(parsed.temperature);
  if (parsed.top_p !== undefined) out.top_p = optNum(parsed.top_p);
  if (Array.isArray(parsed.stop_sequences)) out.stop_sequences = [...strings(parsed.stop_sequences)];
  if (parsed.stream !== undefined) out.stream = boolOf(parsed.stream);
  if (isRecord(parsed.thinking)) {
    out.thinking = { type: str(parsed.thinking.type), budget_tokens: parsed.thinking.budget_tokens === undefined ? undefined : num(parsed.thinking.budget_tokens) };
  }
  if (isRecord(parsed.output_config)) {
    const oc = parsed.output_config;
    const fmt = isRecord(oc.format) ? { type: str(oc.format.type), schema: oc.format.schema } : undefined;
    out.output_config = { effort: oc.effort === undefined ? undefined : str(oc.effort), format: fmt };
  }
  if (parsed.metadata !== undefined) out.metadata = parsed.metadata;
  if (parsed.speed !== undefined) out.speed = str(parsed.speed);
  if (parsed.safeguards !== undefined) out.safeguards = parsed.safeguards;
  return out;
}

/** Read a boolean without an assertion. */
function boolOf(v: unknown): boolean {
  return v === true;
}

/** The longest TTL the client's cache marks ask for. Reconstructed from askedCacheTTL's call site. */
export function askedCacheTTL(a: ARequest): { askedTTL: string; bareTTL: boolean } {
  let asked = "";
  let bare = false;
  const marks: unknown[] = [];
  if (!isNil(a.system)) marks.push(a.system);
  for (const m of a.messages) marks.push(m.content);
  for (const raw of marks) {
    for (const b of readBlocks(raw)) {
      const ttl = cacheTTL(b);
      if (ttl === "") continue;
      if (ttl === "300s" || ttl === "5m") {
        if (asked === "") {
          asked = "300s";
          bare = true;
        }
      } else if (ttl === "1h" || ttl === "3600s") {
        asked = "1h";
        bare = false;
      }
    }
  }
  return { askedTTL: asked, bareTTL: bare };
}

/** A block's cache TTL, empty when it marks none. Reconstructed from cacheTTL's call site. */
export function cacheTTL(b: ABlock): string {
  if (!isRecord(b.CacheControl)) return "";
  const ttl = b.CacheControl.ttl;
  return typeof ttl === "string" ? ttl : "";
}

/** Whether a marked block survives the rebuild. Reconstructed from renderedCacheBlock's call site. */
function renderedCacheBlock(b: ABlock): boolean {
  return b.Type === "text" || b.Type === "image" || b.Type === "tool_use" || b.Type === "tool_result" || b.Type === "document";
}

/** The client's own cache marks; only their shape is kept, no subscription state. */
function clientCache(a: ARequest): unknown {
  let count = 0;
  for (const raw of [a.system, ...a.messages.map((m) => m.content)]) {
    if (!isNil(raw)) count += readBlocks(raw).filter((b) => cacheTTL(b) !== "").length;
  }
  return count > 0 ? { count, droppedMessages: 0, tail: "", system: [] } : undefined;
}

/** Advisor tool name. Reconstructed from advisorTool's call sites in anthropic.go. */
export const advisorTool = "advisor_20260301";

/** Advisor tool type prefix. */
const advisorPrefix = "advisor_";

/** Placeholder tool that only keeps deferred loading on. */
const placeholderTool = "tool_search";

/** An advisor model id as the request names it. */
function advisorID(model: string | undefined): string {
  return model === undefined ? "" : model;
}

/** An advisor call id as the client sent it. */
function adviceInID(id: string): string {
  return id;
}

/** What an advisor's result said. */
function adviceOf(content: unknown): { text: string; failed: boolean } {
  const text = stringOrText(content);
  const blocks = readBlocks(content);
  const failed = blocks.some((b) => b.Type === "advisor_tool_result_error" || b.IsError === true);
  return { text, failed };
}

/** An assistant message with advisor blocks, as Claude Code wrote it. */
function adviceApart(msg: Message): Message[] {
  return [msg];
}

/** Claude Code's advisor instructions, left as they were. */
function advisorGoneIn(t: string): string {
  return t;
}

/** A block's tool_reference names. */
function toolRefs(content: unknown): string[] {
  const out: string[] = [];
  for (const b of readBlocks(content)) {
    if (b.Type !== "tool_reference") continue;
    const name = str(b.Name);
    if (name !== "") out.push(name);
  }
  return out;
}

/** Read the blocks of an Anthropic content value. */
function readBlocks(raw: unknown): ABlock[] {
  if (isNil(raw)) return [];
  if (typeof raw === "string") {
    const parsed: unknown = parseJson(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecord).map(readBlock);
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map(readBlock);
}

/** Mutable shape used while reading a block. */
interface MutableABlock {
  Type: string;
  Text?: string;
  Source?: { Type: string; MediaType?: string; Data?: string; URL?: string };
  ID?: string;
  Name?: string;
  Input?: unknown;
  ToolUseID?: string;
  Content?: unknown;
  IsError?: boolean;
  Thinking?: string;
  Signature?: string;
  CacheControl?: Record<string, string>;
  sealed?: unknown;
}

/** Read one content block. */
function readBlock(o: Readonly<Record<string, unknown>>): ABlock {
  const source = isRecord(o.source) ? o.source : undefined;
  const b: MutableABlock = { Type: str(o.type) };
  if (typeof o.text === "string") b.Text = o.text;
  if (source !== undefined) {
    b.Source = {
      Type: str(source.type),
      MediaType: source.media_type === undefined ? undefined : str(source.media_type),
      Data: source.data === undefined ? undefined : str(source.data),
      URL: source.url === undefined ? undefined : str(source.url),
    };
  }
  if (typeof o.id === "string") b.ID = o.id;
  if (typeof o.name === "string") b.Name = o.name;
  if (o.input !== undefined) b.Input = o.input;
  if (typeof o.tool_use_id === "string") b.ToolUseID = o.tool_use_id;
  if (o.content !== undefined) b.Content = o.content;
  if (typeof o.is_error === "boolean") b.IsError = o.is_error;
  if (typeof o.thinking === "string") b.Thinking = o.thinking;
  if (typeof o.signature === "string") b.Signature = o.signature;
  if (isRecord(o.cache_control)) {
    const cc: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.cache_control)) if (typeof v === "string") cc[k] = v;
    b.CacheControl = cc;
  }
  return b;
}

/** The last effort carried in the request's own output_config messages. Ported from internal/gateway/anthropic.go:turnEffort. */
export function turnEffort(body: string): string {
  if (!body.includes("output_config")) return "";
  const parsed: unknown = parseJson(body);
  if (!isRecord(parsed) || !Array.isArray(parsed.messages)) return "";
  let last = "";
  for (const m of parsed.messages) {
    if (!isRecord(m) || str(m.role) !== "system") continue;
    const text = stringOrText(m.content);
    const inner: unknown = parseJson(text);
    if (!isRecord(inner)) continue;
    const oc = inner.output_config;
    if (!isRecord(oc)) continue;
    const e = effortOf(str(oc.effort));
    if (e !== "") last = e;
  }
  return last;
}

/** Read Anthropic with Claude Code's advisor calls admitted. Ported from internal/gateway/anthropic.go:readAdvised. */
export function readAdvised(body: string, clientMarks: boolean, facts: boolean, advised: boolean): Request {
  const a = readARequest(body);
  let r: Request = {
    ...newRequest(),
    Model: a.model, System: stringOrText(a.system), MaxTokens: a.max_tokens ?? 0,
    Temp: a.temperature, TopP: a.top_p, Stop: a.stop_sequences ?? [], Stream: a.stream ?? false,
    Fast: a.speed === "fast",
  };
  if (!isNil(a.system)) r = { ...r, systemRaw: [a.system] };
  if (!facts) {
    const got = askedCacheTTL(a);
    r = { ...r, askedTTL: got.askedTTL, bareTTL: got.bareTTL };
  }
  if (clientMarks) r = { ...r, clientCache: clientCache(a) };
  r = { ...r, Safeguards: str(a.safeguards) === "null" ? undefined : a.safeguards };
  if (!isNil(a.metadata) && str(a.metadata) !== "null") r = { ...r, Metadata: a.metadata };
  const oc = a.output_config;
  if (oc !== undefined && oc.format !== undefined && oc.format.type === "json_schema" && !isNil(oc.format.schema)) {
    r = { ...r, Format: { Type: "json_schema", Name: formatName, Schema: oc.format.schema, told: false } };
  }

  const messages: Message[] = [];
  for (let mi = 0; mi < a.messages.length; mi++) {
    const m = a.messages[mi];
    if (m === undefined) continue;
    let msg: Message = { Role: m.role, Parts: [] };
    if (facts && m.role === "assistant") {
      messages.push(msg);
      continue;
    }
    if (typeof m.content === "string") {
      if (m.content !== "") msg = { ...msg, Parts: [{ ...emptyPart("text", m.content, "", "", ""), block: false }] };
    } else {
      const blocks = readBlocks(m.content);
      const raws: unknown[] = Array.isArray(m.content) ? m.content : [];
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b === undefined) continue;
        const before = msg.Parts.length;
        switch (b.Type) {
          case "text":
            msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("text", b.Text ?? "", "", "", ""), block: true }] };
            break;
          case "image":
            if (b.Source !== undefined) {
              msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("image", "", b.Source.Data ?? "", b.Source.URL ?? "", b.Source.MediaType ?? ""), block: true }] };
            }
            break;
          case "video":
            if (b.Source !== undefined) {
              const v = videoPart(b.Source.Data !== "" ? b.Source.Data ?? "" : b.Source.URL ?? "", b.Source.MediaType !== "" ? b.Source.MediaType ?? "" : "video/mp4", "");
              if (v !== undefined) msg = { ...msg, Parts: [...msg.Parts, { ...v, block: true }] };
            }
            break;
          case "document": {
            const s = b.Source;
            if (s !== undefined) {
              if (s.Type === "text") msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("text", s.Data ?? "", "", "", ""), block: true }] };
              else if (s.Type === "base64" && s.Data !== "") msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("file", "", s.Data, "", s.MediaType ?? ""), block: true }] };
              else if (s.URL !== "") msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("file", "", "", s.URL, s.MediaType ?? ""), block: true }] };
            }
            break;
          }
          case "tool_use":
            msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("tool_call", "", "", "", ""), ID: anthropicInID(b.ID ?? ""), Name: b.Name ?? "", Args: b.Input, block: true }] };
            break;
          case "tool_result": {
            if (facts) {
              msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("tool_result", "", "", "", ""), CallID: anthropicInID(b.ToolUseID ?? ""), block: false }] };
              break;
            }
            const out = toolOutput(b.Content);
            msg = {
              ...msg,
              Parts: [...msg.Parts, {
                ...emptyPart("tool_result", out.text, "", "", ""), CallID: anthropicInID(b.ToolUseID ?? ""),
                Images: out.images, Audio: out.audio, IsError: b.IsError ?? false, Loads: toolRefs(b.Content), block: true,
              }],
            };
            break;
          }
          case "thinking":
            msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("thinking", b.Thinking ?? "", "", "", ""), Signature: b.Signature ?? "", block: true }] };
            break;
          case "server_tool_use":
            if (advised && b.Name === advisorTool) {
              msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("tool_call", "", "", "", ""), ID: adviceInID(b.ID ?? ""), Name: advisorTool, Args: "{}", block: true }] };
            }
            break;
          case "advisor_tool_result":
          case "advisor_tool_result_error":
            if (advised) {
              const got = adviceOf(b.Content);
              msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("tool_result", got.text, "", "", ""), CallID: adviceInID(b.ToolUseID ?? ""), IsError: got.failed, block: true }] };
            }
            break;
          case "redacted_thinking": {
            const raw = raws[i];
            if (raw !== undefined) {
              msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("thinking", "", "", "", ""), Sealed: raw, SealedBy: sealAnthropic, block: true }] };
            }
            break;
          }
        }
        if (clientMarks && !(mi === a.messages.length - 1 && i === blocks.length - 1)) {
          const ttl = cacheTTL(b);
          if (ttl !== "" && msg.Parts.length > before && renderedCacheBlock(b)) {
            const parts = [...msg.Parts];
            const last = parts[parts.length - 1];
            if (last !== undefined) parts[parts.length - 1] = { ...last, cache: ttl };
            msg = { ...msg, Parts: parts };
          }
        }
      }
    }
    if (advised && msg.Role === "assistant") {
      messages.push(...adviceApart(msg));
      continue;
    }
    messages.push(msg);
  }
  r = { ...r, Messages: messages };

  let advisor = "";
  for (const t of a.tools ?? []) {
    if (t.type !== "" && t.type !== "custom" && isNil(t.input_schema)) {
      if (t.type.startsWith("web_search")) r = { ...r, WebSearch: true };
      if (t.type.startsWith(advisorPrefix)) {
        if (advised) {
          advisor = advisor !== "" ? advisor : advisorID(t.model);
          continue;
        }
        const msgs = r.Messages.map((m) => ({
          Role: m.Role,
          Parts: m.Parts.map((p) => p.Kind === "text" ? { ...p, Text: advisorGoneIn(p.Text) } : p),
        }));
        r = { ...r, Messages: msgs };
      }
      continue;
    }
    if (t.name === placeholderTool) continue;
    r = { ...r, Tools: [...r.Tools, { Name: t.name, Description: t.description ?? "", Schema: t.input_schema, Strict: false, Deferred: t.defer_loading ?? false }] };
  }
  if (advisor !== "") r = { ...r, Advisor: advisor };

  const tc = a.tool_choice;
  if (tc !== undefined) {
    switch (tc.type) {
      case "auto":
      case "none":
        r = { ...r, ToolChoice: tc.type };
        break;
      case "any":
        r = { ...r, ToolChoice: "required" };
        break;
      case "tool":
        r = { ...r, ToolChoice: "name:" + (tc.name ?? "") };
        break;
    }
    if (tc.disable_parallel_tool_use === true) r = { ...r, Parallel: false };
  }

  const th = a.thinking;
  if (th !== undefined && (th.type === "disabled" || th.type === "between_tools")) {
    r = { ...r, ThinkOff: true };
  } else if (th !== undefined && (th.type === "enabled" || th.type === "adaptive")) {
    let effort = effortOfBudget(th.budget_tokens ?? 0);
    if (oc !== undefined && effortOf(oc.effort ?? "") !== "") effort = effortOf(oc.effort ?? "");
    else {
      const e = turnEffort(body);
      if (e !== "") effort = e;
    }
    r = { ...r, Thinking: true, Effort: effort };
  }
  return r;
}

/** parseAnthropic is readAdvised without the advisor. Ported from internal/gateway/anthropic.go:parseAnthropic. */
export function parseAnthropic(body: string): Request {
  return readAdvised(body, false, false, false);
}

/** Read one Anthropic content block from an unknown JSON value. */
export { readBlock };
