/**
 * OpenAI Chat Completions inbound translation. readChat is a literal port of readChat in
 * internal/gateway/chat.go; every part a Chat body can carry is read into the shared IR with
 * the same order and the same fallbacks. The body is parsed into unknown JSON and narrowed by
 * the shared helpers — no assertions, no ambient state.
 * @module services/gateway/chat
 */

import {
  newRequest, type Message, type Part, type Request, type Tool,
} from "./ir.ts";
import {
  arr, bool, emptyPart, imagePart, isNil, isRecord, num, optNum, parseArgs, parseJson,
  str, stringOrText, strings, toolOutput,
} from "./ir-core.ts";
import {
  chatEffort, chatGoogleTool, googleSignature, liftMessageTools, openAIFormat,
  reasoningText, shapeChatTools, textSignature,
} from "./wire.ts";
import { googleTools } from "./gemini.ts";

/** Read a Chat body into the IR. Ported from internal/gateway/chat.go:parseChat. */
export function parseChat(body: string): Request {
  return readChat(body, false);
}

/** Read a Chat body, dropping what fact readers never look at. Ported from internal/gateway/chat.go:readChat. */
export function readChat(body: string, facts: boolean): Request {
  const parsed: unknown = parseJson(body);
  if (!isRecord(parsed)) throw new Error("invalid request: body is not a JSON object");
  const lifted: Readonly<Record<string, unknown>> = liftMessageTools(parsed);
  const c: Readonly<Record<string, unknown>> = shapeChatTools(lifted);
  const messages = arr(c.messages);

  let r: Request = {
    ...newRequest(),
    Model: str(c.model),
    MaxTokens: num(c.max_completion_tokens),
    Temp: optNum(c.temperature),
    TopP: optNum(c.top_p),
    Stream: bool(c.stream),
    Effort: chatEffort(c),
    Parallel: c.parallel_tool_calls === undefined ? undefined : bool(c.parallel_tool_calls),
    Fast: str(c.service_tier) === "priority" || str(c.service_tier) === "ultrafast",
    Ultrafast: str(c.service_tier) === "ultrafast",
    Tier: str(c.service_tier),
    CacheKey: str(c.prompt_cache_key),
    Format: openAIFormat(c.response_format),
    AccessPrograms: isNil(c.access_programs) ? undefined : c.access_programs,
  };
  if (r.MaxTokens === 0) r = { ...r, MaxTokens: num(c.max_tokens) };
  if (r.Effort !== "") r = { ...r, Thinking: true };
  r = { ...r, ThinkOff: str(c.reasoning_effort).trim().toLowerCase() === "none" };

  const stopRaw = c.stop;
  const singleStop = typeof stopRaw === "string" ? stopRaw : "";
  if (singleStop !== "") {
    r = { ...r, Stop: [singleStop] };
  } else if (Array.isArray(stopRaw)) {
    r = { ...r, Stop: strings(stopRaw) };
  }

  const sys: string[] = [];
  let replied = false;
  const msgs: Message[] = [];
  for (const item of messages) {
    if (!isRecord(item)) continue;
    const role = str(item.role);
    switch (role) {
      case "system":
      case "developer": {
        r = { ...r, systemRaw: [...r.systemRaw, item.content] };
        if (replied) {
          const t = stringOrText(item.content);
          if (t !== "") msgs.push({ Role: role, Parts: [{ ...emptyPart("text", t, "", "", ""), block: false }] });
          continue;
        }
        sys.push(stringOrText(item.content));
        break;
      }
      case "user":
        msgs.push({ Role: "user", Parts: chatParts(item.content) });
        break;
      case "assistant": {
        replied = true;
        if (facts) {
          msgs.push({ Role: "assistant", Parts: [] });
          continue;
        }
        const parts: Part[] = [];
        const think = reasoningText({
          reasoning_content: item.reasoning_content,
          reasoning: item.reasoning,
          reasoning_text: item.reasoning_text,
          reasoning_details: item.reasoning_details,
        });
        if (think !== "") parts.push({ ...emptyPart("thinking", think, "", "", ""), block: false });
        parts.push(...chatParts(item.content));
        const sig = textSignature(item.reasoning_details);
        if (sig !== "") {
          let at = -1;
          for (let j = 0; j < parts.length; j++) if (parts[j]?.Kind === "text") at = j;
          if (at >= 0) {
            const p = parts[at];
            if (p !== undefined) parts[at] = { ...p, Signature: sig };
          } else {
            parts.push({ ...emptyPart("text", "", "", "", ""), Signature: sig, block: false });
          }
        }
        for (const tc of arr(item.tool_calls)) {
          if (!isRecord(tc)) continue;
          const fn = isRecord(tc.function) ? tc.function : {};
          parts.push({
            ...emptyPart("tool_call", "", "", "", ""),
            ID: str(tc.id), Name: str(fn.name), Args: parseArgs(str(fn.arguments)),
            Signature: googleSignature(tc.extra_content), block: false,
          });
        }
        msgs.push({ Role: "assistant", Parts: parts });
        break;
      }
      case "tool": {
        replied = true;
        if (facts) {
          msgs.push({ Role: "user", Parts: [{ ...emptyPart("tool_result", "", "", "", ""), CallID: str(item.tool_call_id), block: false }] });
          continue;
        }
        const out = toolOutput(item.content);
        msgs.push({
          Role: "user",
          Parts: [{
            ...emptyPart("tool_result", out.text, "", "", ""),
            CallID: str(item.tool_call_id), Images: out.images, Audio: out.audio, block: false,
          }],
        });
        break;
      }
    }
  }
  r = { ...r, System: sys.join("\n\n"), Messages: msgs };
  r = { ...r, WebSearch: !isNil(c.web_search_options) && str(c.web_search_options) !== "null" };

  const tools: Tool[] = [];
  const googleToolList: unknown[] = [];
  const toolItems = arr(c.tools);
  for (let i = 0; i < toolItems.length; i++) {
    const t = toolItems[i];
    if (!isRecord(t)) continue;
    const type = str(t.type);
    if (type.startsWith("web_search")) r = { ...r, WebSearch: true };
    const fn = isRecord(t.function) ? t.function : {};
    if (str(fn.name) === "") {
      const wholeTool = parseJson(JSON.stringify(toolItems[i]));
      const got = chatGoogleTool(wholeTool, googleTools);
      if (got.ok) {
        r = { ...r, WebSearch: r.WebSearch || got.search };
        googleToolList.push(...got.kept);
        continue;
      }
    }
    if (type !== "" && type !== "function") continue;
    tools.push({
      Name: str(fn.name), Description: str(fn.description), Schema: isNil(fn.parameters) ? undefined : fn.parameters,
      Strict: fn.strict === undefined ? false : bool(fn.strict), Deferred: false,
    });
  }
  r = { ...r, Tools: tools, GoogleTools: googleToolList };

  const choiceRaw = c.tool_choice;
  if (typeof choiceRaw === "string") {
    r = { ...r, ToolChoice: choiceRaw };
  } else if (isRecord(choiceRaw)) {
    const fn = isRecord(choiceRaw.function) ? choiceRaw.function : {};
    if (str(fn.name) !== "") r = { ...r, ToolChoice: "name:" + str(fn.name) };
  }
  return r;
}

/** Read a message's content: a string, or an array of parts. Ported from internal/gateway/chat.go:chatParts. */
export function chatParts(raw: unknown): Part[] {
  if (typeof raw === "string") {
    if (raw === "") return [];
    return [{ ...emptyPart("text", raw, "", "", ""), block: false }];
  }
  const items = arr(raw);
  const out: Part[] = [];
  for (const it of items) {
    if (!isRecord(it)) continue;
    switch (str(it.type)) {
      case "text":
        out.push({ ...emptyPart("text", str(it.text), "", "", ""), block: false });
        break;
      case "image_url": {
        const u = isRecord(it.image_url) ? it.image_url : {};
        const im = imagePart(str(u.url));
        out.push({ ...im, Detail: str(u.detail) });
        break;
      }
      case "file": {
        const f = isRecord(it.file) ? it.file : {};
        const p = chatFile(str(f.file_data), str(f.file_id), str(f.filename));
        if (p !== undefined) {
          out.push(p);
        } else if (str(it.mediaType).toLowerCase().startsWith("video/")) {
          const v = videoPart(str(it.data), str(it.mediaType), str(it.filename));
          if (v !== undefined) out.push(v);
        }
        break;
      }
      case "video_url": {
        const v = videoPart(str(it.video_url && isRecord(it.video_url) ? it.video_url.url : ""), "", "");
        if (v !== undefined) out.push(v);
        break;
      }
      case "input_audio": {
        const a = isRecord(it.input_audio) ? it.input_audio : {};
        if (str(a.data) !== "") out.push(emptyPart("file", "", str(a.data), "", audioType(str(a.format))));
        break;
      }
    }
  }
  return out;
}

/** A Chat file part as a file of the request. Ported from internal/gateway/chat.go:chatFile. */
export function chatFile(data: string, id: string, name: string): Part | undefined {
  const mt = mediaTypeOf(name);
  if (data.startsWith("data:")) {
    const p = imagePart(data);
    if (p.Data !== "") {
      return { ...emptyPart("file", "", p.Data, "", p.MediaType !== "" ? p.MediaType : mt !== "" ? mt : "application/octet-stream") };
    }
  } else if (data !== "") {
    return { ...emptyPart("file", "", data, "", mt !== "" ? mt : "application/octet-stream") };
  }
  if (id !== "") return { ...emptyPart("file", "", "", id, mt !== "" ? mt : "application/octet-stream") };
  return undefined;
}

/** A video part. The Go helper videoPart is outside the reference snapshot; this is its call-site shape. */
export function videoPart(urlOrData: string, mediaType: string, filename: string): Part | undefined {
  if (urlOrData === "") return undefined;
  const mt = mediaType !== "" ? mediaType : "video/mp4";
  if (urlOrData.startsWith("data:")) {
    const p = imagePart(urlOrData);
    return { ...emptyPart("file", "", p.Data, "", p.MediaType !== "" ? p.MediaType : mt) };
  }
  return { ...emptyPart("file", "", "", urlOrData, mt) };
}

/** Whether p carries a video. Reconstructed from its call sites in chat.go and anthropic.go. */
export function isVideo(p: Part): boolean {
  return p.Kind === "file" && p.MediaType.toLowerCase().startsWith("video/");
}

/** Whether p carries audio. Reconstructed from its call site in anthropic.go. */
export function isAudio(p: Part): boolean {
  return p.Kind === "file" && p.MediaType.toLowerCase().startsWith("audio/");
}

/** Media type from a filename's extension, matching mime.TypeByExtension's common cases. */
export function mediaTypeOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  const ext = name.slice(dot).toLowerCase();
  const table: Readonly<Record<string, string>> = {
    ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".txt": "text/plain", ".html": "text/html",
    ".json": "application/json", ".csv": "text/csv", ".mp3": "audio/mpeg", ".wav": "audio/x-wav",
    ".mp4": "video/mp4", ".webm": "video/webm", ".zip": "application/zip",
  };
  return table[ext] ?? "";
}

/** Media type of a Chat input_audio's format. Ported from internal/gateway/chat.go:audioType. */
export function audioType(format: string): string {
  const f = format.trim().toLowerCase();
  if (f === "") return "audio/wav";
  if (f.includes("/")) return f;
  if (f === "mpeg") return "audio/mp3";
  return "audio/" + f;
}

/** Part text as Chat content, including Gemini's thoughtSignature. */
export function partText(p: Part): string {
  return p.Text;
}
