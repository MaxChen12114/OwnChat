/**
 * OpenAI Chat Completions outbound translation: buildChat renders the IR into a Chat request
 * body, and the two exchange-mending helpers keep strict upstreams from refusing a broken
 * tool_call / tool_result sequence. Field order and fallbacks follow internal/gateway/chat.go.
 * @module services/gateway/chat-body
 */

import {
  type GatewayPorts, type Part, type Request, type Result, type Tool,
} from "./ir.ts";
import {
  arr, argsString, attachmentText, isNil, isRecord, joinSplitCalls, str, textOf,
} from "./ir-core.ts";
import {
  aiStudioThinking, inSystem, responseInstructions, signedID, googleExtra, skipSignature,
} from "./wire.ts";
import { usageChat } from "./chat-usage.ts";
import { isVideo } from "./chat.ts";

/** Detail as Chat takes it. Ported from internal/gateway/chat.go:chatDetail. */
export function chatDetail(detail: string): string {
  const d = detail.trim().toLowerCase();
  if (d === "low" || d === "high" || d === "auto") return d;
  if (d === "original") return "high";
  return "";
}

/** Detail as a Responses input_image takes it. Ported from internal/gateway/chat.go:responsesDetail. */
export function responsesDetail(detail: string): string {
  const d = detail.trim().toLowerCase();
  if (d === "low" || d === "high" || d === "auto" || d === "original") return d;
  return "auto";
}

/** An image as a Chat image_url part. Ported from internal/gateway/chat.go:chatImage. */
export function chatImage(p: Part): Readonly<Record<string, unknown>> {
  const u: Record<string, unknown> = { url: dataURL(p) };
  const d = chatDetail(p.Detail);
  if (d !== "") u.detail = d;
  return { type: "image_url", image_url: u };
}

/** A Part's URL, or its inline data URL. Ported from internal/gateway/chat.go:dataURL. */
export function dataURL(p: Part): string {
  if (p.URL !== "" && p.Data === "") return p.URL;
  return "data:" + p.MediaType + ";base64," + p.Data;
}

/** Join text parts once, at their joined size. Ported from internal/gateway/chat.go:joinTexts. */
export function joinTexts(content: readonly Readonly<Record<string, unknown>>[]): string {
  if (content.length === 1) return str(content[0]?.text);
  const texts = content.map((c) => str(c.text));
  let n = 0;
  for (const t of texts) n += t.length;
  return texts.join("");
}

/** One of the four official Moonshot or Kimi hosts. Ported from internal/gateway/chat.go:kimiOfficialHost. */
export function kimiOfficialHost(host: string): boolean {
  let h = host.trim().toLowerCase();
  const colon = h.indexOf(":");
  if (colon >= 0) {
    const port = h.slice(colon + 1);
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return false;
    h = h.slice(0, colon);
  } else if (h.includes(":")) {
    return false;
  }
  h = h.replace(/^\[|\]$/g, "");
  return h === "api.moonshot.ai" || h === "api.moonshot.cn" || h === "api.kimi.com" || h === "api.kimi.ai";
}

/** Whether a Chat upstream wants a turn's reasoning back. Ported from internal/gateway/chat.go:chatWantsReasoning. */
export function chatWantsReasoning(host: string, model: string): boolean {
  return host.includes("deepseek") || model.toLowerCase().includes("deepseek") ||
    host === "commandcode" || host === "qoder" || host === "qoder-cn" || kimiOfficialHost(host);
}

/** Whether a Chat upstream replays reasoning. Ported from internal/gateway/chat.go:chatReplaysReasoning. */
export function chatReplaysReasoning(host: string, model: string): boolean {
  return chatWantsReasoning(host, model) || host === "devin";
}

/** Google AI Studio's host. Ported from internal/gateway/chat.go:aiStudioHost. */
export const aiStudioHost = "generativelanguage.googleapis.com";

/** Whether a Chat upstream is Gemini's OpenAI-compatible API. Ported from internal/gateway/chat.go:geminiCompat. */
export function geminiCompat(host: string, model: string): boolean {
  if (host === aiStudioHost) return true;
  if (!model.toLowerCase().includes("gemini")) return false;
  let h = host;
  const port = h.indexOf(":");
  if (port >= 0) h = h.slice(0, port);
  h = h.replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".local") || isLocalAddress(h);
}

/** Loopback / private IPv4 and loopback IPv6, as net.ParseIP's IsLoopback/IsPrivate checks. */
function isLocalAddress(h: string): boolean {
  if (h === "::1" || h === "127.0.0.1") return true;
  const parts = h.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 127);
}

/** A call id within the 64 characters an OpenAI-shaped upstream accepts. */
export function boundCallID(id: string): string {
  return id.length > 64 ? id.slice(0, 64) : id;
}

/** An host speaking OpenAI's own API. */
export function openAIHost(host: string): boolean {
  return host === "api.openai.com" || host.endsWith(".openai.com");
}

/** The prefill mode an upstream uses for a reply to continue from. */
function chatPrefill(host: string, model: string): string {
  if (host.includes("deepseek") || model.toLowerCase().includes("deepseek")) return "prefix";
  if (kimiOfficialHost(host)) return "partial";
  return "";
}

/** The reasoning_content a tool turn gets when the client kept none. */
const noReasoning = "none";

/** A Chat message as built for an upstream. */
type ChatMessage = Record<string, unknown>;

/** A Chat tool_call as built for an upstream. */
type ChatCall = Record<string, unknown>;

/** A tool message's tool_call_id. Ported from internal/gateway/chat.go:toolMsgID. */
export function toolMsgID(m: Readonly<Record<string, unknown>>): string {
  return str(m.tool_call_id);
}

/** A Chat message content's text. Ported from internal/gateway/chat.go:contentText. */
export function contentText(c: unknown): string {
  if (typeof c === "string") return c;
  const parts: string[] = [];
  for (const p of arr(c)) {
    if (!isRecord(p)) continue;
    const t = str(p.text);
    if (t !== "") parts.push(t);
  }
  return parts.join("\n");
}

/** Whether an assistant message carries nothing. Ported from internal/gateway/chat.go:emptyAssistant. */
export function emptyAssistant(m: Readonly<Record<string, unknown>>): boolean {
  const calls = arr(m.tool_calls);
  if (calls.length > 0) return false;
  if (str(m.reasoning_content).trim() !== "") return false;
  return str(m.content).trim() === "";
}

/** Whether an assistant turn says nothing. Ported from internal/gateway/chat.go:silentAssistant. */
export function silentAssistant(m: Readonly<Record<string, unknown>>): boolean {
  if (m.role !== "assistant") return false;
  if (m.prefix === true || m.partial === true || !isNil(m.function_call) || !isNil(m.audio)) return false;
  if (str(m.refusal) !== "") return false;
  const calls = arr(m.tool_calls);
  if (m.tool_calls !== undefined && calls.length > 0) return false;
  if (m.content === undefined || m.content === null) return true;
  if (typeof m.content === "string") return m.content.trim() === "";
  const content = arr(m.content);
  for (const p of content) {
    if (!isRecord(p)) return false;
    if (p.type !== "text" || str(p.text).trim() !== "") return false;
  }
  return true;
}

/** Two user messages' content as one. Ported from internal/gateway/chat.go:joinedUserContent. */
export function joinedUserContent(a: unknown, b: unknown): { value: unknown; ok: boolean } {
  if (typeof a === "string" && typeof b === "string") return { value: a + "\n\n" + b, ok: true };
  const parts = (c: unknown): { value: unknown[]; ok: boolean } => {
    if (typeof c === "string") {
      if (c.trim() === "") return { value: [], ok: true };
      return { value: [{ type: "text", text: c }], ok: true };
    }
    if (Array.isArray(c)) return { value: [...c], ok: true };
    return { value: [], ok: false };
  };
  const ap = parts(a);
  const bp = parts(b);
  if (!ap.ok || !bp.ok) return { value: undefined, ok: false };
  return { value: [...ap.value, ...bp.value], ok: true };
}

/** Drop silent assistant turns and join the user messages they stood between. Ported from internal/gateway/chat.go:withoutSilentAssistants. */
export function withoutSilentAssistants(msgs: readonly ChatMessage[]): ChatMessage[] {
  if (!msgs.some(silentAssistant)) return [...msgs];
  const out: ChatMessage[] = [];
  let dropped = false;
  for (const m of msgs) {
    if (silentAssistant(m)) {
      dropped = true;
      continue;
    }
    const n = out.length;
    if (dropped && n > 0 && m.role === "user" && out[n - 1]?.role === "user") {
      const prev = out[n - 1];
      if (prev !== undefined) {
        const joined = joinedUserContent(prev.content, m.content);
        if (joined.ok) {
          out[n - 1] = { ...prev, content: joined.value };
          continue;
        }
      }
    }
    dropped = false;
    out.push(m);
  }
  return out;
}

/** Mend a Chat request's tool exchange. Ported from internal/gateway/chat.go:pairToolMessages. */
export function pairToolMessages(msgs: readonly ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let pending: string[] = [];
  let order: Readonly<Record<string, number>> = {};
  let answered: Readonly<Record<string, boolean>> = {};
  let tools: ChatMessage[] = [];
  let held: ChatMessage[] = [];

  const flushTools = (): void => {
    if (tools.length === 0) return;
    tools = [...tools].sort((a, b) => (order[toolMsgID(a)] ?? 0) - (order[toolMsgID(b)] ?? 0));
    out.push(...tools);
    tools = [];
  };
  const flushPending = (): void => {
    flushTools();
    for (const id of pending) {
      if (answered[id] !== true) {
        out.push({ role: "tool", tool_call_id: id, content: "[The result of this tool call is unavailable: the turn was interrupted.]" });
      }
    }
    pending = [];
    order = {};
    answered = {};
    out.push(...held);
    held = [];
  };
  const toolAsUser = (m: ChatMessage): void => {
    let t = contentText(m.content);
    if (t.trim() === "") t = "Tool result received.";
    const n = out.length;
    const prev = n > 0 ? out[n - 1] : undefined;
    if (prev !== undefined && prev.role === "user" && typeof prev.content === "string") {
      out[n - 1] = { ...prev, content: prev.content + "\n\n" + t };
      return;
    }
    out.push({ role: "user", content: t });
  };

  for (const m of msgs) {
    switch (m.role) {
      case "assistant": {
        const calls = arr(m.tool_calls);
        if (calls.length === 0) {
          if (pending.length > 0 && emptyAssistant(m)) continue;
          flushPending();
          out.push(m);
          continue;
        }
        flushPending();
        out.push(m);
        const nextOrder: Record<string, number> = {};
        for (let i = 0; i < calls.length; i++) {
          const c = calls[i];
          const id = isRecord(c) ? str(c.id) : "";
          pending.push(id);
          nextOrder[id] = i;
        }
        order = nextOrder;
        break;
      }
      case "tool": {
        const id = toolMsgID(m);
        if (order[id] === undefined) {
          flushPending();
          toolAsUser(m);
          continue;
        }
        if (answered[id] === true) continue;
        answered = { ...answered, [id]: true };
        tools.push(m);
        break;
      }
      case "system":
      case "developer":
        if (pending.length > 0) {
          held.push(m);
          continue;
        }
        out.push(m);
        break;
      default:
        flushPending();
        out.push(m);
    }
  }
  flushPending();
  return out;
}

/** A Format in Chat's response_format shape. Reconstructed from format.go's callers. */
function formatChat(f: Request["Format"]): Readonly<Record<string, unknown>> | undefined {
  if (f === undefined) return undefined;
  if (f.Type === "json_schema" && f.Schema !== undefined) {
    return { type: "json_schema", json_schema: { name: f.Name, schema: f.Schema } };
  }
  return { type: f.Type === "" ? "json_object" : f.Type };
}

/** Render a request for a Chat Completions upstream. Ported from internal/gateway/chat.go:buildChat. */
export function buildChat(r: Request, model: string, host: string, rejectTemp: boolean, ports: GatewayPorts): string {
  let req = responseInstructions(r);
  if (req.Format !== undefined && formatSchemaOf(req.Format) === undefined) req = inSystem(req);
  const msgs: ChatMessage[] = [];
  if (req.System !== "") msgs.push({ role: "system", content: req.System });
  const replay = chatReplaysReasoning(host, model);
  const wants = chatWantsReasoning(host, model);
  const inlineThink = host.endsWith("minimax.io") || host.endsWith("minimaxi.com") || host.endsWith("minimax.cn");
  const gemini = geminiCompat(host, model) && !req.googleRefused;
  const names: Record<string, string> = {};
  let seen: Readonly<Record<string, unknown>>[] = [];
  const seeLater = (p: Part): void => {
    if (p.Images.length === 0) return;
    let of = "tool call " + boundCallID(p.CallID);
    const name = names[p.CallID];
    if (name !== undefined && name !== "") of = name + " (" + of + ")";
    else if (p.Name !== "") of = p.Name + " (" + of + ")";
    seen.push({ type: "text", text: "[From the result of " + of + ":]" });
    for (const im of p.Images) seen.push(chatImage(im));
  };
  const showSeen = (): void => {
    if (seen.length > 0) {
      msgs.push({ role: "user", content: [...seen] });
      seen = [];
    }
  };
  const turns = joinSplitCalls(req.Messages);
  let afterTool = false;
  for (let i = 0; i < turns.length; i++) {
    const m = turns[i];
    if (m === undefined) continue;
    if (m.Role === "assistant") {
      showSeen();
      const am: ChatMessage = { role: "assistant" };
      const calls: ChatCall[] = [];
      let think = "";
      let signed = false;
      for (const p of m.Parts) if (p.Kind === "tool_call" && p.Signature !== "") signed = true;
      for (const p of m.Parts) {
        if (p.Kind === "tool_call") {
          let id = p.ID;
          if (id === "") id = "call_" + ports.newID();
          names[id] = p.Name;
          const call: ChatMessage = {
            id: boundCallID(id), type: "function",
            function: { name: p.Name, arguments: argsString(p) },
          };
          const sig = p.Signature;
          const signer = unsignedSigner(sig);
          if (sig !== "" && (gemini || (req.signer !== "" && signer === req.signer))) {
            call.extra_content = googleExtra(sig);
          } else if (gemini && !signed) {
            call.extra_content = googleExtra(skipSignature);
          }
          calls.push(call);
        } else if (p.Kind === "thinking") {
          think += p.Text;
        }
      }
      let t = textOf(m.Parts);
      if (think !== "" && inlineThink && !(req.Resume && i === turns.length - 1)) {
        t = "<think>" + think + "</think>\n\n" + t;
      }
      if (t !== "" || calls.length === 0) am.content = t;
      if (calls.length > 0) am.tool_calls = calls;
      if (req.Resume && i === turns.length - 1) {
        const mode = chatPrefill(host, model);
        if (mode === "prefix") am.prefix = true;
        if (mode === "partial") am.partial = true;
        if (think !== "" && mode !== "") am.reasoning_content = think;
      } else if (think !== "" && replay) {
        am.reasoning_content = think;
      } else if (wants && (calls.length > 0 || afterTool)) {
        am.reasoning_content = noReasoning;
      }
      afterTool = false;
      msgs.push(am);
      continue;
    }
    let content: Readonly<Record<string, unknown>>[] = [];
    let plain = true;
    const flush = (): void => {
      if (content.length === 0) return;
      if (seen.length > 0) {
        content = [...seen, ...content];
        plain = false;
        seen = [];
      }
      msgs.push({ role: "user", content: plain ? joinTexts(content) : [...content] });
      content = [];
      plain = true;
    };
    const tools: ChatMessage[] = [];
    for (const p of m.Parts) {
      switch (p.Kind) {
        case "text":
          content = [...content, { type: "text", text: p.Text }];
          break;
        case "file":
          if (isVideo(p) && !req.videoOff) {
            plain = false;
            content = [...content, { type: "video_url", video_url: { url: dataURL(p) } }];
            break;
          }
          content = [...content, { type: "text", text: attachmentText(p) }];
          break;
        case "image":
          plain = false;
          content = [...content, chatImage(p)];
          break;
        case "tool_result": {
          let outText = p.Text;
          const n = p.Images.length;
          if (n > 0) {
            let note = "[The tool returned " + String(n) + " images; they follow in the next message.]";
            if (n === 1) note = "[The tool returned an image; it follows in the next message.]";
            if (outText.trim() !== "") outText += "\n\n";
            outText += note;
          }
          if (p.IsError && (host === "devin" || host === "qoder" || host === "qoder-cn")) outText = "Error: " + outText;
          const tool: ChatMessage = { role: "tool", tool_call_id: boundCallID(p.CallID), content: outText };
          if (p.IsError && host === "cursor") tool.is_error = true;
          tools.push(tool);
          seeLater(p);
          break;
        }
      }
    }
    msgs.push(...tools);
    afterTool = tools.length > 0 && content.length === 0 && seen.length === 0;
    flush();
  }
  showSeen();
  const body: Record<string, unknown> = {
    model,
    messages: pairToolMessages(withoutSilentAssistants(msgs)),
    stream: req.Stream,
  };
  if (req.CacheKey !== "") body.prompt_cache_key = req.CacheKey;
  if (req.Stream) body.stream_options = { include_usage: true };
  if (req.Fast && host === "cursor") body.service_tier = "priority";
  if (req.OwnTier && req.Tier !== "") body.service_tier = req.Tier;
  if (req.MaxTokens > 0) {
    if (openAIHost(host)) body.max_completion_tokens = req.MaxTokens;
    else body.max_tokens = req.MaxTokens;
  }
  if (!rejectTemp) {
    if (req.Temp !== undefined) body.temperature = req.Temp;
    if (req.TopP !== undefined) body.top_p = req.TopP;
  }
  if (req.Stop.length > 0) body.stop = [...req.Stop];
  if (req.GeminiCompat) {
    const tc = aiStudioThinking(req.Thinking, req.ThinkOff, req.Effort, model);
    if (tc !== undefined) body.extra_body = { google: { thinking_config: tc } };
    else if (req.ThinkOff) body.reasoning_effort = req.OffLevel !== "" ? req.OffLevel : "minimal";
    else if (req.Effort !== "") body.reasoning_effort = req.Effort;
  } else if (req.Effort !== "") {
    body.reasoning_effort = req.Effort;
  }
  if (req.Tools.length > 0) {
    const list: Record<string, unknown>[] = [];
    for (const t of req.Tools) {
      const fn: Record<string, unknown> = { name: t.Name, description: t.Description };
      if (!isNil(t.Schema)) fn.parameters = t.Schema;
      if (req.strictSaid) fn.strict = t.Strict;
      list.push({ type: "function", function: fn });
    }
    body.tools = list;
    if (req.ToolChoice === "auto" || req.ToolChoice === "none" || req.ToolChoice === "required") {
      body.tool_choice = req.ToolChoice;
    } else if (req.ToolChoice.startsWith("name:")) {
      body.tool_choice = { type: "function", function: { name: req.ToolChoice.slice("name:".length) } };
    }
    if (req.Parallel !== undefined) body.parallel_tool_calls = req.Parallel;
  }
  const format = formatChat(req.Format);
  if (format !== undefined) body.response_format = format;
  if (req.WebSearch && host === "openrouter.ai") body.plugins = [{ id: "web" }];
  return JSON.stringify(body);
}

/** Schema of a Format, where a format told in words has none. */
function formatSchemaOf(f: NonNullable<Request["Format"]>): unknown {
  return f.told ? undefined : f.Schema;
}

/** The API that signed a signature, when the signature carries it. */
function unsignedSigner(sig: string): string {
  const at = sig.indexOf(":");
  return at < 0 ? "" : sig.slice(0, at);
}

/** A Result in a non-streaming Chat reply. Ported from internal/gateway/chat.go:renderChat. */
export function renderChat(res: Result, model: string, ports: GatewayPorts): string {
  const msg: Record<string, unknown> = { role: "assistant", content: undefined };
  const calls: Record<string, unknown>[] = [];
  const details: unknown[] = [];
  let think = "";
  for (const p of res.Parts) {
    switch (p.Kind) {
      case "text":
        if (p.Signature !== "") {
          details.push({ type: "text_signature", id: "reasoning_" + String(details.length), signature: p.Signature });
        }
        if (p.Text === "" && p.Signature !== "") continue;
        msg.content = str(msg.content) + p.Text;
        break;
      case "thinking":
        think += p.Text;
        break;
      case "tool_call": {
        let id = p.ID;
        if (id === "") id = "call_" + ports.newID();
        calls.push({ id, type: "function", function: { name: p.Name, arguments: argsString(p) } });
        break;
      }
    }
  }
  if (calls.length > 0) msg.tool_calls = calls;
  if (think !== "") msg.reasoning_content = think;
  if (details.length > 0) msg.reasoning_details = details;
  let id = res.ID;
  if (id === "") id = ports.newID();
  if (!id.startsWith("chatcmpl-")) id = "chatcmpl-" + id;
  const usedModel = res.Model !== "" ? res.Model : model;
  return JSON.stringify({
    id, object: "chat.completion", created: Math.floor(ports.now() / 1000), model: usedModel,
    choices: [{ index: 0, message: msg, finish_reason: stopToChat(res.Stop) }],
    usage: usageChat(res.Usage),
  });
}

/** A shared Stop value as a Chat finish_reason. Ported from internal/gateway/chat.go:stopToChat. */
export function stopToChat(s: string): string {
  switch (s) {
    case "length": return "length";
    case "tool": return "tool_calls";
    case "filter": return "content_filter";
  }
  return "stop";
}

/** A Chat finish_reason as a shared Stop value. Ported from internal/gateway/chat.go:stopFromChat. */
export function stopFromChat(s: string): string {
  switch (s) {
    case "length": return "length";
    case "tool_calls":
    case "function_call": return "tool";
    case "content_filter":
    case "sensitive": return "filter";
  }
  return "stop";
}
