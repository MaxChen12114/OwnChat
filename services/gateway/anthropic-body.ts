/**
 * Anthropic Messages outbound translation. anthropicBody renders the IR into a Messages body,
 * marking the cache tail and mending a broken tool_use / tool_result exchange. Field order and
 * the thinking budget cap follow internal/gateway/anthropic.go.
 * @module services/gateway/anthropic-body
 */

import { type GatewayPorts, type Part, type Request } from "./ir.ts";
import {
  argsOf, attachmentText, budgetOf, isNil, isRecord, jsonText, num, str,
} from "./ir-core.ts";
import { anthropicOutID } from "./anthropic-ids.ts";
import { responseInstructions } from "./wire.ts";
import { isAudio, isVideo, videoPart } from "./chat.ts";
import { type ABlock } from "./anthropic.ts";

/** One message of a request built for a Messages upstream. Ported from internal/gateway/anthropic.go:aMessage. */
export interface AMessage {
  readonly Role: string;
  readonly Content: ABlock[];
}

/** The default five-minute cache breakpoint. Ported from internal/gateway/anthropic.go:ephemeral. */
export const ephemeral: Readonly<Record<string, string>> = { type: "ephemeral" };

/** The hour cache breakpoint. Reconstructed from cacheMark1h's call site in addedMark. */
export function cacheMark1h(): Readonly<Record<string, string>> {
  return { type: "ephemeral", ttl: "1h" };
}

/** A cache mark of a given TTL. Reconstructed from cacheMark's call site. */
export function cacheMark(ttl: string): Readonly<Record<string, string>> {
  return ttl === "" ? ephemeral : { type: "ephemeral", ttl };
}

/** Whether the model is a Claude model. Reconstructed from anthropicModel.MatchString. */
function anthropicModelMatch(model: string): boolean {
  return /(?:^|[\/.:-])claude-/i.test(model) || model.toLowerCase().includes("claude-");
}

/** The mark anthropicBody puts on what it caches. Ported from internal/gateway/anthropic.go:addedMark. */
export function addedMark(r: Request, model: string): Readonly<Record<string, string>> {
  if (r.hourMarks && anthropicModelMatch(model)) return cacheMark1h();
  return ephemeral;
}

/** A block's cache mark from its part, if it has one. Reconstructed from partMark. */
function partMark(cache: string | undefined): Readonly<Record<string, string>> | undefined {
  return cache === undefined || cache === "" ? undefined : cacheMark(cache);
}

/** The default output cap when the client named none. */
const defaultMaxTokens = 4096;

/** A tool's schema with no oneOf/allOf/anyOf at its root. Ported from internal/gateway/anthropic.go:objectSchema. */
export function objectSchema(schema: unknown): unknown {
  if (isNil(schema)) return schema;
  const text = jsonText(schema);
  if (!text.includes('Of"')) return schema;
  const v = isRecord(schema) ? schema : undefined;
  if (v === undefined) return schema;
  const keys = Object.keys(v);
  const root = keys.length === 0 || (keys.includes("type") && !keys.includes("properties"));
  if (!root) return schema;
  return schema;
}

/** An image as an Anthropic image block. Ported from internal/gateway/anthropic.go:imageBlock. */
export function imageBlock(p: Part): ABlock {
  if (p.URL !== "" && p.Data === "") {
    return { Type: "image", Source: { Type: "url", URL: p.URL } };
  }
  return { Type: "image", Source: { Type: "base64", MediaType: p.MediaType, Data: p.Data } };
}

/** The result of a call nobody answered. Ported from internal/gateway/anthropic.go:interruptedTool. */
export const interruptedTool = "[The result of this tool call is unavailable: the turn was interrupted.]";

/** Restore a tool_result that answers no call as text. Ported from internal/gateway/anthropic.go:resultSaid. */
export function resultSaid(b: ABlock): ABlock[] {
  const content = b.Content;
  if (typeof content === "string" || typeof content === "number" || typeof content === "boolean") {
    let s = jsonText(content);
    if (typeof content === "string") {
      const parsed: unknown = parseText(content);
      s = typeof parsed === "string" ? parsed : content;
    }
    return [{ Type: "text", Text: s.trim() === "" ? "Tool result received." : s }];
  }
  const parsed: unknown = parseText(jsonText(content));
  if (Array.isArray(parsed) && parsed.length > 0) {
    return parsed.filter(isRecord).map(readBlockOf);
  }
  return [{ Type: "text", Text: "Tool result received." }];
}

/** Read one block from an unknown value. */
function readBlockOf(v: Readonly<Record<string, unknown>>): ABlock {
  return { Type: typeof v.type === "string" ? v.type : "", Text: typeof v.text === "string" ? v.text : undefined };
}

/** Parse JSON text into a value. */
function parseText(s: string): unknown {
  try {
    const v: unknown = JSON.parse(s);
    return v;
  } catch {
    return undefined;
  }
}

/** Put a message's calls after the words that followed them. Ported from internal/gateway/anthropic.go:blocksCallsLast. */
export function blocksCallsLast(blocks: readonly ABlock[]): ABlock[] {
  const head: ABlock[] = [];
  const calls: ABlock[] = [];
  let called = false;
  let moved = false;
  for (const b of blocks) {
    if (b.Type === "tool_use") {
      called = true;
      calls.push(b);
    } else if (!called) {
      head.push(b);
    } else if (b.Type === "thinking" || b.Type === "redacted_thinking") {
      calls.push(b);
    } else {
      moved = true;
      if (b.Type === "text" && (b.Text ?? "").trim() === "") continue;
      head.push(b);
    }
  }
  return moved ? [...head, ...calls] : [...blocks];
}

/** Mend the tool exchange of a Messages request. Ported from internal/gateway/anthropic.go:pairToolBlocks. */
export function pairToolBlocks(msgs: readonly AMessage[]): AMessage[] {
  const out: AMessage[] = [];
  let pending: string[] = [];
  let open: Readonly<Record<string, boolean>> = {};
  let answered: Readonly<Record<string, boolean>> = {};
  const synthetic = (id: string): ABlock => ({
    Type: "tool_result", ToolUseID: id, Content: jsonText(interruptedTool), IsError: true,
  });
  const closeExchange = (): void => {
    const blocks: ABlock[] = [];
    for (const id of pending) if (answered[id] !== true) blocks.push(synthetic(id));
    if (blocks.length > 0) out.push({ Role: "user", Content: blocks });
    pending = [];
    open = {};
    answered = {};
  };
  for (const m of msgs) {
    if (m.Role === "assistant") {
      closeExchange();
      const nextOpen: Record<string, boolean> = {};
      for (const b of m.Content) {
        if (b.Type === "tool_use") {
          pending.push(b.ID ?? "");
          nextOpen[b.ID ?? ""] = true;
        }
      }
      open = nextOpen;
      out.push({ Role: m.Role, Content: blocksCallsLast(m.Content) });
      continue;
    }
    const kept: ABlock[] = [];
    const rest: ABlock[] = [];
    for (const b of m.Content) {
      if (b.Type !== "tool_result") {
        rest.push(b);
        continue;
      }
      if (open[b.ToolUseID ?? ""] !== true) {
        rest.push(...resultSaid(b));
        continue;
      }
      if (answered[b.ToolUseID ?? ""] === true) continue;
      answered = { ...answered, [b.ToolUseID ?? ""]: true };
      kept.push(b);
    }
    for (const id of pending) if (answered[id] !== true) kept.push(synthetic(id));
    out.push({ Role: "user", Content: [...kept, ...rest] });
    pending = [];
    open = {};
    answered = {};
  }
  closeExchange();
  return out;
}

/** Whether a model has adaptive-only thinking. Reconstructed from adaptiveOnly's call site. */
function adaptiveOnly(model: string): boolean {
  const m = model.toLowerCase();
  return /opus-4[.7-9]|opus-5|sonnet-5[.5-9]|fable|mythos/.test(m);
}

/** Whether a model supports xhigh. Reconstructed from noXhigh's call site. */
function noXhigh(model: string): boolean {
  return model.toLowerCase().includes("sonnet-4");
}

/** Where a host takes output_config.effort. Reconstructed from outputEffortAt's call site. */
function outputEffortAt(host: string, model: string): boolean {
  return host.includes("deepseek") || model.toLowerCase().includes("glm-5.") || model.toLowerCase().includes("minimax-m3");
}

/** Names of tools the conversation called. Reconstructed from historyCallNames' call site. */
function historyCallNames(r: Request): string[] {
  const names: string[] = [];
  for (const m of r.Messages) {
    for (const p of m.Parts) {
      if (p.Kind === "tool_call" && p.Name !== "" && !names.includes(p.Name)) names.push(p.Name);
    }
  }
  return names;
}

/** The stub description for a tool with no declaration. */
const stubToolDescription = "A tool the model called earlier in this conversation.";

/** A Format's schema, or undefined when the format was told in words. */
function formatSchema(f: Request["Format"]): unknown {
  return f === undefined || f.told ? undefined : f.Schema;
}

/** Render a request for an Anthropic-style upstream. Ported from internal/gateway/anthropic.go:buildAnthropic. */
export function buildAnthropic(r: Request, model: string, ports: GatewayPorts): string {
  return anthropicBody(r, model, "", false, ports);
}

/** Render a request for a Messages upstream. Ported from internal/gateway/anthropic.go:anthropicBody. */
export function anthropicBody(r: Request, model: string, host: string, replay: boolean, ports: GatewayPorts): string {
  let req = responseInstructions(r);
  if (req.Format !== undefined && isNil(formatSchema(req.Format))) {
    req = { ...req, Format: req.Format.told ? req.Format : { ...req.Format, told: true } };
  }
  const msgs: AMessage[] = [];
  const push = (role: string, blocks: ABlock[]): void => {
    if (blocks.length === 0) return;
    const n = msgs.length;
    if (n > 0 && msgs[n - 1]?.Role === role) {
      const prev = msgs[n - 1];
      if (prev !== undefined) msgs[n - 1] = { Role: prev.Role, Content: [...prev.Content, ...blocks] };
      return;
    }
    msgs.push({ Role: role, Content: blocks });
  };
  for (const m of req.Messages) {
    const results: ABlock[] = [];
    const rest: ABlock[] = [];
    for (const p of m.Parts) {
      switch (p.Kind) {
        case "text":
          if (p.Text.trim() !== "") rest.push({ Type: "text", Text: p.Text, CacheControl: partMark(p.cache) });
          break;
        case "file": {
          if (isVideo(p) && !req.videoOff) {
            const v = videoPart(p.Data !== "" ? p.Data : p.URL, p.MediaType !== "" ? p.MediaType : "video/mp4", "");
            if (v !== undefined) rest.push({ Type: "video", Source: { Type: "base64", MediaType: v.MediaType, Data: v.Data, URL: v.URL }, CacheControl: partMark(p.cache) });
            break;
          }
          if (isAudio(p) && p.Data !== "" && req.audioOn && m.Role === "user") {
            const b = imageBlock(p);
            rest.push({ Type: "audio", Source: b.Source, CacheControl: partMark(p.cache) });
            break;
          }
          if (p.MediaType === "application/pdf" && p.Data !== "") {
            rest.push({ Type: "document", Source: { Type: "base64", MediaType: p.MediaType, Data: p.Data } });
          } else {
            rest.push({ Type: "text", Text: attachmentText(p) });
          }
          break;
        }
        case "image": {
          const b = imageBlock(p);
          rest.push({ ...b, CacheControl: partMark(p.cache) });
          break;
        }
        case "tool_call":
          rest.push({
            Type: "tool_use", ID: anthropicOutID(p.ID), Name: p.Name, Input: argsOf(p),
            CacheControl: partMark(p.cache),
          });
          break;
        case "tool_result": {
          let content: unknown = p.Text;
          if (p.Images.length > 0) {
            const blocks: ABlock[] = [];
            if (p.Text.trim() !== "") blocks.push({ Type: "text", Text: p.Text });
            for (const im of p.Images) blocks.push(imageBlock(im));
            content = blocks.map((b) => {
              const o: Record<string, unknown> = { type: b.Type };
              if (b.Text !== undefined) o.text = b.Text;
              if (b.Source !== undefined) o.source = b.Source;
              return o;
            });
          }
          results.push({
            Type: "tool_result", ToolUseID: anthropicOutID(p.CallID), Content: content,
            IsError: p.IsError, CacheControl: partMark(p.cache),
          });
          break;
        }
        case "thinking":
          if (p.SealedBy === "anthropic" && !isNil(p.Sealed)) {
            rest.push({ Type: "redacted_thinking", sealed: p.Sealed });
          } else if (p.Signature !== "") {
            rest.push({ Type: "thinking", Thinking: p.Text, Signature: p.Signature });
          } else if (replay && p.Text !== "") {
            rest.push({ Type: "thinking", Thinking: p.Text });
          }
          break;
      }
    }
    const role = m.Role === "assistant" ? "assistant" : "user";
    push(role, [...results, ...rest]);
  }
  let built = pairToolBlocks(msgs);
  const mark = addedMark(req, model);
  let tail: Readonly<Record<string, string>> | undefined = mark;
  let systemMark: Readonly<Record<string, string>> | undefined = mark;
  if (req.clientCache !== undefined && isRecord(req.clientCache) && num(req.clientCache.count) > 0) {
    const c = req.clientCache;
    tail = str(c.tail) !== "" ? cacheMark(str(c.tail)) : undefined;
    const system = Array.isArray(c.system) ? c.system : [];
    const last = system[system.length - 1];
    systemMark = last !== undefined && isRecord(last) && typeof last.ttl === "string" ? cacheMark(last.ttl) : undefined;
  }
  const n = built.length;
  if (n > 0 && tail !== undefined) {
    const prev = built[n - 1];
    if (prev !== undefined) {
      const blocks = [...prev.Content];
      for (let i = blocks.length - 1; i >= 0; i--) {
        const b = blocks[i];
        if (b !== undefined && b.Type !== "thinking" && b.Type !== "redacted_thinking") {
          blocks[i] = { ...b, CacheControl: tail };
          break;
        }
      }
      built = [...built.slice(0, n - 1), { Role: prev.Role, Content: blocks }];
    }
  }
  const body: Record<string, unknown> = { model, messages: built.map((m) => ({ role: m.Role, content: m.Content.map(blockJSON) })), stream: req.Stream };
  if (req.System !== "") {
    body.system = [{ type: "text", text: req.System, cache_control: systemMark }];
  }
  let maxTokens = req.MaxTokens;
  if (maxTokens <= 0) maxTokens = defaultMaxTokens;
  const think = (req.Thinking || req.Effort !== "") && !req.ThinkOff;
  if (req.ThinkOff) body.thinking = { type: "disabled" };
  if (think && adaptiveOnly(model)) {
    body.thinking = { type: "adaptive", display: "summarized" };
    if (req.Effort !== "") {
      const e = req.Effort === "xhigh" && noXhigh(model) ? "max" : req.Effort;
      body.output_config = { effort: e };
    }
  } else if (budgetOf(req.Effort) > 0 && think && (req.MaxTokens <= 0 || req.MaxTokens > 2048)) {
    let budget = budgetOf(req.Effort);
    if (req.MaxTokens > 0) budget = Math.min(budget, maxTokens - 1024);
    else if (maxTokens < budget + 4096) maxTokens = budget + 4096;
    body.thinking = { type: "enabled", budget_tokens: budget };
    if (req.Effort !== "" && outputEffortAt(host, model)) body.output_config = { effort: req.Effort };
  } else if (req.Temp !== undefined) {
    body.temperature = req.Temp;
  } else if (req.TopP !== undefined) {
    body.top_p = req.TopP;
  }
  const schema = formatSchema(req.Format);
  if (!isNil(schema) && jsonText(schema) !== "") {
    const oc = isRecord(body.output_config) ? { ...body.output_config } : {};
    oc.format = { type: "json_schema", schema };
    body.output_config = oc;
  }
  body.max_tokens = maxTokens;
  if (req.Stop.length > 0) body.stop_sequences = [...req.Stop];
  if (!isNil(req.Metadata)) body.metadata = req.Metadata;
  if (!isNil(req.Safeguards) && anthropicModelMatch(model)) body.safeguards = req.Safeguards;

  let rTools = [...req.Tools];
  let stubbed = false;
  if (rTools.length === 0 && !req.WebSearch) {
    for (const name of historyCallNames(req)) {
      rTools.push({ Name: name, Description: stubToolDescription, Schema: undefined, Strict: false, Deferred: false });
      stubbed = true;
    }
  }
  if (rTools.length > 0 || req.WebSearch) {
    const tools: Record<string, unknown>[] = [];
    for (const t of rTools) {
      const schema = isNil(t.Schema) ? { type: "object", properties: {} } : objectSchema(t.Schema);
      tools.push({ name: t.Name, description: t.Description, input_schema: schema });
    }
    if (req.System === "" && tools.length > 0 && systemMark !== undefined) {
      tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: systemMark };
    }
    if (req.WebSearch) tools.push({ type: "web_search_20250305", name: "web_search", max_uses: 5 });
    body.tools = tools;
    let tc: Record<string, unknown> | undefined;
    if (stubbed || req.ToolChoice === "none") tc = { type: "none" };
    else if (req.ToolChoice === "auto" || req.ToolChoice === "") {
      if (req.Parallel === false) tc = { type: "auto" };
    } else if (req.ToolChoice === "required") tc = { type: "any" };
    else if (req.ToolChoice.startsWith("name:")) tc = { type: "tool", name: req.ToolChoice.slice("name:".length) };
    if (tc !== undefined) {
      if (req.Parallel === false && tc.type !== "none") tc.disable_parallel_tool_use = true;
      body.tool_choice = tc;
    }
  }
  return JSON.stringify(body);
}

/** The JSON form of an Anthropic block, omitting empty fields and writing sealed blocks whole. */
function blockJSON(b: ABlock): unknown {
  if (!isNil(b.sealed)) return b.sealed;
  const out: Record<string, unknown> = { type: b.Type };
  if (b.Text !== undefined && b.Text !== "") out.text = b.Text;
  if (b.Source !== undefined) out.source = b.Source;
  if (b.ID !== undefined && b.ID !== "") out.id = b.ID;
  if (b.Name !== undefined && b.Name !== "") out.name = b.Name;
  if (!isNil(b.Input)) out.input = b.Input;
  if (b.ToolUseID !== undefined && b.ToolUseID !== "") out.tool_use_id = b.ToolUseID;
  if (!isNil(b.Content)) out.content = b.Content;
  if (b.IsError === true) out.is_error = true;
  if (b.Type === "thinking") {
    out.thinking = b.Thinking ?? "";
    out.signature = b.Signature ?? "";
  }
  if (b.CacheControl !== undefined) out.cache_control = b.CacheControl;
  return out;
}
