/**
 * Google Gemini inbound translation. parseGemini reads a generateContent body into the IR,
 * including Gemini's own tools, thought signatures and function responses; geminiTools keeps
 * the tools Google runs itself. Port of the inbound half of internal/gateway/gemini.go.
 * @module services/gateway/gemini
 */

import { newRequest, type GatewayPorts, type Message, type Part, type Request, type Tool, type Format } from "./ir.ts";
import {
  arr, argsOf, bool, effortOf, effortOfBudget, emptyPart, isNil, isRecord, num, optNum, parseArgs,
  parseJson, str, strings,
} from "./ir-core.ts";
import { formatName, snakeToCamel, sortedKeys, unsignedID } from "./wire.ts";

/** One Gemini content part. Ported from internal/gateway/gemini.go:gPart. */
export interface GPart {
  readonly text?: string;
  readonly thought?: boolean;
  readonly thoughtSignature?: string;
  readonly inlineData?: { readonly mimeType: string; readonly data: string };
  readonly fileData?: { readonly mimeType: string; readonly fileUri: string };
  readonly executableCode?: { readonly language?: string; readonly code: string };
  readonly codeExecutionResult?: { readonly outcome?: string; readonly output?: string };
  readonly functionCall?: { readonly id?: string; readonly name: string; readonly args?: unknown };
  readonly functionResponse?: { readonly id?: string; readonly name: string; readonly response?: unknown; readonly parts?: readonly GPart[] };
}

/** One Gemini content. Ported from internal/gateway/gemini.go:gContent. */
export interface GContent {
  readonly role?: string;
  readonly parts: readonly GPart[];
}

/** A Gemini generateContent body. Ported from internal/gateway/gemini.go:gRequest. */
export interface GRequest {
  readonly model: string;
  readonly stream: boolean;
  readonly contents: readonly GContent[];
  readonly systemInstruction?: unknown;
  readonly tools?: readonly { readonly functionDeclarations?: readonly { readonly name: string; readonly description?: string; readonly parameters?: unknown; readonly parametersJsonSchema?: unknown }[] }[];
  readonly toolConfig?: { readonly functionCallingConfig?: { readonly mode: string; readonly allowedFunctionNames?: readonly string[] } };
  readonly generationConfig?: {
    readonly maxOutputTokens?: number; readonly temperature?: number; readonly topP?: number;
    readonly stopSequences?: readonly string[]; readonly responseMimeType?: string;
    readonly responseSchema?: unknown; readonly responseJsonSchema?: unknown;
    readonly thinkingConfig?: GThinking; readonly imageConfig?: unknown;
  };
}

/** generationConfig.thinkingConfig. Ported from internal/gateway/gemini.go:gThinking. */
export interface GThinking {
  readonly thinkingBudget?: number;
  readonly thinkingLevel?: string;
  readonly includeThoughts?: boolean;
}

/** The reasoning a thinkingConfig asks for. Ported from internal/gateway/gemini.go:gThinking.effort. */
export function thinkingEffort(tc: GThinking): string {
  if (tc.thinkingLevel !== undefined && tc.thinkingLevel !== "") return effortOf(tc.thinkingLevel);
  if (tc.thinkingBudget !== undefined && tc.thinkingBudget < 0) return "medium";
  if (tc.thinkingBudget !== undefined) return effortOfBudget(tc.thinkingBudget);
  return "";
}

/** The reasoning a Gemini body asks for through thinkingConfig. Ported from internal/gateway/gemini.go:geminiBodyEffort. */
export function geminiBodyEffort(body: string): string {
  const root: unknown = parseJson(body);
  if (!isRecord(root)) return "";
  const gc = root.generationConfig;
  if (!isRecord(gc)) return "";
  const tc = gc.thinkingConfig;
  if (!isRecord(tc)) return "";
  return thinkingEffort(readThinking(tc));
}

/** Read a thinkingConfig object, accepting both camelCase and snake_case spellings. */
function readThinking(o: Readonly<Record<string, unknown>>): GThinking {
  const budget = o.thinkingBudget !== undefined ? o.thinkingBudget : o.thinking_budget;
  const level = o.thinkingLevel !== undefined ? o.thinkingLevel : o.thinking_level;
  const thoughts = o.includeThoughts !== undefined ? o.includeThoughts : o.include_thoughts;
  return {
    thinkingBudget: typeof budget === "number" ? budget : undefined,
    thinkingLevel: typeof level === "string" ? level : undefined,
    includeThoughts: typeof thoughts === "boolean" ? thoughts : undefined,
  };
}

/** Spell a Gemini request's fields in camelCase. Ported from internal/gateway/gemini.go:geminiCamel. */
export function geminiCamel(body: string): string {
  if (!body.includes("_")) return body;
  const parsed: unknown = parseJson(body);
  if (parsed === undefined) return body;
  let changed = false;
  const v = camelKeys(parsed, (next) => { changed = changed || next; });
  if (!changed) return body;
  return JSON.stringify(v);
}

/** Fields whose values belong to the caller and keep their keys. Ported from internal/gateway/gemini.go:geminiOwn. */
const geminiOwn: Readonly<Record<string, boolean>> = {
  args: true, response: true, parameters: true, parametersJsonSchema: true,
  responseSchema: true, responseJsonSchema: true, labels: true,
};

/** Rename snake_case keys, leaving caller-owned values alone. Ported from internal/gateway/gemini.go:camelKeys. */
export function camelKeys(v: unknown, mark: (changed: boolean) => void): unknown {
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    for (const item of v) out.push(camelKeys(item, mark));
    return out;
  }
  if (!isRecord(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    let nk = k;
    if (k.includes("_")) nk = snakeToCamel(k);
    const next = geminiOwn[nk] === true ? val : camelKeys(val, mark);
    if (nk !== k) mark(true);
    if (out[nk] === undefined) out[nk] = next;
  }
  return out;
}

/** generationConfig keys magpie reads or rebuilds, not carried as they came. Ported from internal/gateway/gemini.go:genReadOrBuilt. */
export const genReadOrBuilt: Readonly<Record<string, boolean>> = {
  maxOutputTokens: true, temperature: true, topP: true, stopSequences: true,
  responseMimeType: true, responseSchema: true, responseJsonSchema: true,
  thinkingConfig: true, imageConfig: true, candidateCount: true,
};

/** Google's web search tool names. Ported from internal/gateway/gemini.go:googleSearchTools. */
export const googleSearchTools: Readonly<Record<string, boolean>> = { googleSearch: true, googleSearchRetrieval: true };

/** Google's other own tools. Ported from internal/gateway/gemini.go:googleToolNames. */
export const googleToolNames: Readonly<Record<string, boolean>> = {
  urlContext: true, codeExecution: true, googleMaps: true, fileSearch: true,
  enterpriseWebSearch: true, computerUse: true, retrieval: true,
};

/** Read one tool object: whether it offers googleSearch, and its other Google tools. Ported from internal/gateway/gemini.go:googleTools. */
export function googleTools(t: Readonly<Record<string, unknown>>, known: boolean): { search: boolean; kept: unknown[] } {
  let search = false;
  const kept: unknown[] = [];
  for (const name of sortedKeys(t)) {
    const k = snakeToCamel(name);
    const v = t[name];
    if (k === "functionDeclarations") continue;
    if (googleSearchTools[k] === true) {
      search = true;
      continue;
    }
    if (known && googleToolNames[k] !== true) continue;
    const value = isNil(v) ? {} : v;
    kept.push({ [k]: value });
  }
  return { search, kept };
}

/** Join the text parts of a Content, which may arrive as a bare string. Ported from internal/gateway/gemini.go:geminiText. */
export function geminiText(raw: unknown): string {
  if (isNil(raw)) return "";
  if (typeof raw === "string") return raw;
  const parts = readGParts(raw);
  const texts: string[] = [];
  for (const p of parts) {
    if (p.thought !== true && str(p.text) !== "") texts.push(str(p.text));
  }
  return texts.join("\n\n");
}

/** Read gPart values from a Content, a part array, or a bare part. */
function readGParts(raw: unknown): GPart[] {
  const root: unknown = parseJson(typeof raw === "string" ? raw : JSON.stringify(raw));
  if (root === undefined) return [];
  if (Array.isArray(root)) return root.filter(isPart);
  if (!isRecord(root)) return [];
  if (Array.isArray(root.parts)) return root.parts.filter(isPart);
  return [];
}

/** Narrow an unknown JSON value to a gPart. */
function isPart(v: unknown): v is GPart {
  return isRecord(v);
}

/** A functionResponse's own parts: images with the result, other files after it. Ported from internal/gateway/gemini.go:functionResponseParts. */
export function functionResponseParts(parts: readonly GPart[], textRef: { value: string }): { images: Part[]; files: Part[] } {
  const images: Part[] = [];
  const files: Part[] = [];
  for (const p of parts) {
    if (p.inlineData !== undefined) {
      const mediaType = p.inlineData.mimeType;
      const data = p.inlineData.data;
      const part = mediaType.startsWith("image/")
        ? emptyPart("image", "", data, "", mediaType)
        : emptyPart("file", "", data, "", mediaType);
      if (part.Kind === "image") images.push(part);
      else files.push(part);
    } else if (p.fileData !== undefined) {
      const mediaType = p.fileData.mimeType;
      const part = mediaType.startsWith("image/")
        ? emptyPart("image", "", "", p.fileData.fileUri, mediaType)
        : emptyPart("file", "", "", p.fileData.fileUri, mediaType);
      if (part.Kind === "image") images.push(part);
      else files.push(part);
    } else if (str(p.text) !== "" && p.thought !== true) {
      if (textRef.value.trim() !== "") textRef.value += "\n\n";
      textRef.value += str(p.text);
    }
  }
  return { images, files };
}

/** What a tool said in Gemini's wrapper. Ported from internal/gateway/gemini.go:functionResponseText. */
export function functionResponseText(raw: unknown): { text: string; isError: boolean } {
  if (isNil(raw)) return { text: "", isError: false };
  const m: unknown = parseJson(typeof raw === "string" ? raw : JSON.stringify(raw));
  if (isRecord(m)) {
    const keys = Object.keys(m);
    if (keys.length === 1 && m.error !== undefined) {
      const e = m.error;
      return { text: typeof e === "string" ? e : JSON.stringify(e), isError: true };
    }
    if (keys.length === 1 && m.output !== undefined) {
      const o = m.output;
      return { text: typeof o === "string" ? o : JSON.stringify(o), isError: false };
    }
  }
  if (typeof raw === "string") return { text: raw, isError: false };
  return { text: JSON.stringify(raw), isError: false };
}

/** The first non-empty schema, as JSON Schema text. Ported from internal/gateway/gemini.go:firstJSON. */
export function firstJSON(xs: readonly unknown[]): string {
  for (const x of xs) if (!isNil(x)) return jsonTextOf(jsonSchema(x));
  return "";
}

/** Gemini's OpenAPI-flavoured schema as JSON Schema. Ported from internal/gateway/gemini.go:jsonSchema. */
export function jsonSchema(raw: unknown): unknown {
  if (isNil(raw)) return undefined;
  const v: unknown = parseJson(typeof raw === "string" ? raw : JSON.stringify(raw));
  if (v === undefined) return raw;
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (!isRecord(x)) return x;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(x)) {
      switch (k) {
        case "type":
          if (typeof val === "string") out[k] = val.toLowerCase();
          else if (Array.isArray(val)) out[k] = val.map((e) => typeof e === "string" ? e.toLowerCase() : e);
          else out[k] = val;
          break;
        case "nullable":
        case "propertyOrdering":
        case "example":
          break;
        case "default":
        case "const":
        case "enum":
        case "examples":
          out[k] = val;
          break;
        case "properties":
        case "patternProperties":
        case "$defs":
        case "definitions": {
          if (!isRecord(val)) {
            out[k] = val;
            break;
          }
          const schemas: Record<string, unknown> = {};
          for (const [name, s] of Object.entries(val)) schemas[name] = walk(s);
          out[k] = schemas;
          break;
        }
        default:
          out[k] = walk(val);
      }
    }
    if (x.nullable === true) {
      if (typeof out.type === "string" && out.type !== "null") out.type = [out.type, "null"];
      else if (Array.isArray(out.anyOf) && out.type === undefined) out.anyOf = [...out.anyOf, { type: "null" }];
    }
    return out;
  };
  return walk(v);
}

/** Text of a JSON value, treating nil as null. */
function jsonTextOf(v: unknown): string {
  return JSON.stringify(v === undefined ? null : v);
}

/** The code Google's codeExecution ran, as an earlier turn's text. RanCode is reconstructed from its call site in parseGemini. */
function ranCode(p: GPart): string {
  if (p.codeExecutionResult !== undefined) {
    const r = p.codeExecutionResult;
    return str(r.output);
  }
  if (p.executableCode !== undefined) {
    const c = p.executableCode;
    return "```" + str(c.language) + "\n" + str(c.code) + "\n```";
  }
  return "";
}

/** Read a Gemini generateContent body into the IR. Ported from internal/gateway/gemini.go:parseGemini. */
export function parseGemini(body: string, ports: GatewayPorts): Request {
  const cabled = geminiCamel(body);
  const parsed: unknown = parseJson(cabled);
  if (!isRecord(parsed)) throw new Error("invalid request: body is not a JSON object");
  const g: GRequest = {
    model: str(parsed.model), stream: bool(parsed.stream), contents: arr(parsed.contents).filter(isPart).map(readContent),
    systemInstruction: parsed.systemInstruction,
  };
  let r: Request = { ...newRequest(), Model: g.model, Stream: g.stream, hideThoughts: true };
  r = { ...r, System: geminiText(g.systemInstruction) };
  if (r.System !== "") r = { ...r, systemParts: [r.System] };

  const gc = parsed.generationConfig;
  if (isRecord(gc)) {
    r = {
      ...r,
      MaxTokens: num(gc.maxOutputTokens), Temp: optNum(gc.temperature), TopP: optNum(gc.topP),
      Stop: strings(gc.stopSequences),
    };
    const tc = gc.thinkingConfig;
    if (isRecord(tc)) {
      const thinking = readThinking(tc);
      const effort = thinkingEffort(thinking);
      r = { ...r, Effort: effort, Thinking: effort !== "", hideThoughts: thinking.includeThoughts !== true };
    }
    if (!isNil(gc.imageConfig) && str(gc.imageConfig) !== "null") r = { ...r, ImageConfig: gc.imageConfig };
    if (str(gc.responseMimeType).startsWith("application/json")) {
      let ask = "Respond with a single JSON value and nothing else";
      let fmt: Format = { Type: "json_object", Name: "", Schema: undefined, told: true };
      const schema = firstJSON([gc.responseJsonSchema, gc.responseSchema]);
      if (schema !== "") {
        ask += ", matching this JSON schema:\n" + schema;
        fmt = { Type: "json_schema", Name: formatName, Schema: schema, told: false };
      }
      r = { ...r, Format: fmt, System: (r.System !== "" ? r.System + "\n\n" : "") + ask + "." };
    }
    const raw: unknown = parseJson(cabled);
    if (isRecord(raw) && isRecord(raw.generationConfig)) {
      const cfg: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw.generationConfig)) {
        if (genReadOrBuilt[k] !== true && !isNil(v)) cfg[k] = v;
      }
      if (Object.keys(cfg).length > 0) r = { ...r, GenConfig: cfg };
    }
  }

  const names: Record<string, string> = {};
  const open: Record<string, string[]> = {};
  const messages: Message[] = [];
  for (const c of g.contents) {
    let role = "user";
    if (c.role === "model" || c.role === "assistant") role = "assistant";
    let msg: Message = { Role: role, Parts: [] };
    let responseTurn = false;
    const turn = (wanted: string): void => {
      if (msg.Role !== wanted) {
        if (msg.Parts.length > 0) messages.push(msg);
        msg = { Role: wanted, Parts: [] };
      }
    };
    for (const p of c.parts) {
      if (p.functionResponse !== undefined) {
        responseTurn = true;
        turn("user");
      } else if (responseTurn && p.functionCall === undefined) {
        turn("user");
      } else {
        turn(role);
      }
      if (p.functionCall !== undefined) {
        const fc = p.functionCall;
        let id = str(fc.id);
        if (id === "") id = "call_" + ports.newID();
        names[fc.name] = id;
        const waiting = open[fc.name] === undefined ? [] : [...open[fc.name]];
        waiting.push(id);
        open[fc.name] = waiting;
        const parts = [...msg.Parts, {
          ...emptyPart("tool_call", "", "", "", ""), ID: id, Name: fc.name,
          Args: parseArgs(jsonTextOf(fc.args)), Signature: str(p.thoughtSignature), block: false,
        }];
        msg = { ...msg, Parts: parts };
      } else if (p.functionResponse !== undefined) {
        const fr = p.functionResponse;
        let id = str(fr.id);
        if (id === "") {
          id = names[fr.name] === undefined ? "" : names[fr.name];
          const waiting = open[fr.name];
          if (waiting !== undefined && waiting.length > 0) id = waiting[0] ?? id;
        }
        open[fr.name] = (open[fr.name] ?? []).filter((x) => x !== id);
        const got = functionResponseText(fr.response);
        const ref = { value: got.text };
        const media = functionResponseParts(fr.parts ?? [], ref);
        const parts = [...msg.Parts, {
          ...emptyPart("tool_result", ref.value, "", "", ""), CallID: id, Name: fr.name,
          Images: media.images, IsError: got.isError, block: false,
        }, ...media.files];
        msg = { ...msg, Parts: parts };
      } else if (p.inlineData !== undefined) {
        const d = p.inlineData;
        const kind = d.mimeType.startsWith("image/") ? "image" : "file";
        const parts = [...msg.Parts, { ...emptyPart(kind, "", d.data, "", d.mimeType), block: false }];
        msg = { ...msg, Parts: parts };
      } else if (p.fileData !== undefined) {
        const d = p.fileData;
        const kind = d.mimeType.startsWith("image/") ? "image" : "file";
        const parts = [...msg.Parts, { ...emptyPart(kind, "", "", d.fileUri, d.mimeType), block: false }];
        msg = { ...msg, Parts: parts };
      } else if (p.executableCode !== undefined || p.codeExecutionResult !== undefined) {
        const t = ranCode(p);
        if (t !== "") msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("text", t, "", "", ""), block: false }] };
      } else if (p.thought === true) {
        msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("thinking", str(p.text), "", "", ""), Signature: str(p.thoughtSignature), block: false }] };
      } else if (str(p.text) !== "" || str(p.thoughtSignature) !== "") {
        msg = { ...msg, Parts: [...msg.Parts, { ...emptyPart("text", str(p.text), "", "", ""), Signature: str(p.thoughtSignature), block: false }] };
      }
    }
    if (msg.Parts.length > 0) messages.push(msg);
  }
  r = { ...r, Messages: messages };

  let allowed: Record<string, boolean> | undefined;
  const fcConfig = isRecord(parsed.toolConfig) ? parsed.toolConfig.functionCallingConfig : undefined;
  if (isRecord(fcConfig)) {
    const mode = str(fcConfig.mode);
    if (mode.toLowerCase() === "any" || mode.toLowerCase() === "validated") {
      const namesAllowed = strings(fcConfig.allowedFunctionNames);
      if (namesAllowed.length > 0) {
        allowed = {};
        for (const name of namesAllowed) allowed[name] = true;
      }
    }
  }

  const rawTools: unknown = parseJson(cabled);
  if (isRecord(rawTools) && Array.isArray(rawTools.tools)) {
    const list: unknown[] = [];
    for (const t of rawTools.tools) {
      if (!isRecord(t)) continue;
      const got = googleTools(t, false);
      r = { ...r, WebSearch: r.WebSearch || got.search, GoogleTools: [...r.GoogleTools, ...got.kept] };
      list.push(t);
    }
  }
  const tools: Tool[] = [];
  for (const t of arr(parsed.tools)) {
    if (!isRecord(t)) continue;
    for (const f of arr(t.functionDeclarations)) {
      if (!isRecord(f)) continue;
      const name = str(f.name);
      if (allowed !== undefined && allowed[name] !== true) continue;
      let schema = f.parametersJsonSchema;
      if (isNil(schema) || str(schema) === "") schema = jsonSchema(f.parameters);
      tools.push({ Name: name, Description: str(f.description), Schema: schema, Strict: false, Deferred: false });
    }
  }
  r = { ...r, Tools: tools };
  if (isRecord(fcConfig)) {
    switch (str(fcConfig.mode).toUpperCase()) {
      case "NONE":
        r = { ...r, ToolChoice: "none" };
        break;
      case "ANY": {
        const only = strings(fcConfig.allowedFunctionNames);
        if (only.length === 1 && tools.length === 1 && tools[0]?.Name === only[0]) r = { ...r, ToolChoice: "name:" + only[0] };
        else r = { ...r, ToolChoice: "required" };
        break;
      }
      default:
        r = { ...r, ToolChoice: "auto" };
    }
  }
  return r;
}

/** Read a gContent, keeping only the parts the IR reader knows. */
function readContent(v: unknown): GContent {
  const o = isRecord(v) ? v : {};
  return { role: typeof o.role === "string" ? o.role : undefined, parts: arr(o.parts).filter(isPart) };
}

/** Render reply parts as Gemini content parts. Ported from internal/gateway/gemini.go:geminiParts. */
export function geminiParts(parts: readonly Part[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const p of parts) {
    switch (p.Kind) {
      case "text":
        if (p.Text !== "" || p.Signature !== "") {
          const part: Record<string, unknown> = { text: p.Text };
          if (p.Signature !== "") part.thoughtSignature = p.Signature;
          out.push(part);
        }
        break;
      case "thinking":
        if (p.Text !== "") out.push({ text: p.Text, thought: true });
        break;
      case "image":
        if (p.Data !== "") out.push({ inlineData: { mimeType: p.MediaType, data: p.Data } });
        break;
      case "tool_call": {
        const id = unsignedID(p.ID);
        const callID = id.id === "" ? "call_" + String(out.length) : id.id;
        const part: Record<string, unknown> = { functionCall: { id: callID, name: p.Name, args: argsOf(p) } };
        if (id.sig !== "") part.thoughtSignature = id.sig;
        out.push(part);
        break;
      }
    }
  }
  return out;
}
