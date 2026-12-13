/**
 * Anthropic Messages SSE decoding and usage conversion. Events from an Anthropic stream are
 * mapped one for one into the shared IR; a tool_use start that already carries its whole input
 * is emitted once, and server-side tool blocks are skipped by the wrapping decoder.
 * @module services/gateway/anthropic-decode
 */

import {
  KError, KSealed, KSig, KStart, KStop, KText, KThink, KThinkStart, KToolArgs, KToolStart, KUsage,
  newEvent, newUsage, sealAnthropic, type Event, type GatewayPorts, type Result, type Usage, type AdvisedUse,
} from "./ir.ts";
import { isNil, isRecord, num, optNum, parseJson, str } from "./ir-core.ts";
import { quotaModel } from "./wire.ts";

/** Cache writes split by how long they are kept. Ported from internal/gateway/anthropic.go:aCacheCreation. */
export interface ACacheCreation {
  readonly ephemeral_5m_input_tokens: number;
  readonly ephemeral_1h_input_tokens: number;
}

/** Thinking tokens among the output. Ported from internal/gateway/anthropic.go:aOutputDetails. */
export interface AOutputDetails {
  readonly thinking_tokens: number;
}

/** A private token count in Anthropic's names. Ported from internal/gateway/anthropic.go:aCounts. */
export interface ACounts {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_input_tokens: number;
  readonly cache_creation_input_tokens: number;
}

/** One usage.iterations entry. Ported from internal/gateway/anthropic.go:aIteration. */
export interface AIteration {
  readonly type: string;
  readonly model?: string;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_input_tokens: number;
  readonly cache_creation_input_tokens: number;
  readonly cache_creation?: ACacheCreation;
}

/** Anthropic's usage object. Ported from internal/gateway/anthropic.go:aUsage. */
export interface AUsage {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_input_tokens: number;
  readonly cache_creation_input_tokens: number;
  readonly cache_creation?: ACacheCreation;
  readonly magpie_cache_unknown?: boolean;
  readonly output_tokens_details?: AOutputDetails;
  readonly iterations?: readonly AIteration[];
  readonly quota?: unknown;
  readonly magpie_estimated?: ACounts;
  readonly magpie_deferred?: ACounts;
}

/** Mutable shape used while reading a usage object. */
interface MutableAUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cache_creation?: ACacheCreation;
  magpie_cache_unknown?: boolean;
  output_tokens_details?: AOutputDetails;
  iterations?: AIteration[];
  quota?: unknown;
  magpie_estimated?: ACounts;
  magpie_deferred?: ACounts;
}

/** Read an aUsage from an unknown JSON value. */
export function readAUsage(raw: unknown): AUsage {
  const u = isRecord(raw) ? raw : {};
  const cc = isRecord(u.cache_creation) ? u.cache_creation : undefined;
  const od = isRecord(u.output_tokens_details) ? u.output_tokens_details : undefined;
  const out: MutableAUsage = {
    input_tokens: num(u.input_tokens), output_tokens: num(u.output_tokens),
    cache_read_input_tokens: num(u.cache_read_input_tokens),
    cache_creation_input_tokens: num(u.cache_creation_input_tokens),
  };
  if (cc !== undefined) out.cache_creation = readCacheCreation(cc);
  if (typeof u.magpie_cache_unknown === "boolean") out.magpie_cache_unknown = u.magpie_cache_unknown;
  if (od !== undefined) out.output_tokens_details = { thinking_tokens: num(od.thinking_tokens) };
  const list: AIteration[] = [];
  for (const it of Array.isArray(u.iterations) ? u.iterations : []) {
    if (!isRecord(it)) continue;
    list.push({
      type: str(it.type), model: it.model === undefined ? undefined : str(it.model),
      input_tokens: num(it.input_tokens), output_tokens: num(it.output_tokens),
      cache_read_input_tokens: num(it.cache_read_input_tokens),
      cache_creation_input_tokens: num(it.cache_creation_input_tokens),
      cache_creation: isRecord(it.cache_creation) ? readCacheCreation(it.cache_creation) : undefined,
    });
  }
  if (list.length > 0) out.iterations = list;
  if (u.quota !== undefined) out.quota = u.quota;
  if (isRecord(u.magpie_estimated)) out.magpie_estimated = readCounts(u.magpie_estimated);
  if (isRecord(u.magpie_deferred)) out.magpie_deferred = readCounts(u.magpie_deferred);
  return out;
}

/** Read a cache_creation object. */
function readCacheCreation(v: Readonly<Record<string, unknown>>): ACacheCreation {
  return {
    ephemeral_5m_input_tokens: num(v.ephemeral_5m_input_tokens),
    ephemeral_1h_input_tokens: num(v.ephemeral_1h_input_tokens),
  };
}

/** Read a plugin's private count. */
function readCounts(v: Readonly<Record<string, unknown>>): ACounts {
  return {
    input_tokens: num(v.input_tokens), output_tokens: num(v.output_tokens),
    cache_read_input_tokens: num(v.cache_read_input_tokens),
    cache_creation_input_tokens: num(v.cache_creation_input_tokens),
  };
}

/** A private count as magpie counts it, nil when it counts nothing. Ported from internal/gateway/anthropic.go:aCounts.usage. */
export function countsUsage(c: ACounts | undefined): Usage | undefined {
  if (c === undefined) return undefined;
  const u: Usage = {
    ...newUsage(),
    Input: Math.max(c.input_tokens, 0), Output: Math.max(c.output_tokens, 0),
    CacheRead: Math.max(c.cache_read_input_tokens, 0), CacheWrite: Math.max(c.cache_creation_input_tokens, 0),
  };
  if (u.Input === 0 && u.Output === 0 && u.CacheRead === 0 && u.CacheWrite === 0) return undefined;
  return u;
}

/** Anthropic usage as the IR counts it. Ported from internal/gateway/anthropic.go:aUsage.usage. */
export function anthropicUsage(u: AUsage): Usage {
  let out: Usage = {
    ...newUsage(),
    Input: u.input_tokens, Output: u.output_tokens,
    CacheRead: u.cache_read_input_tokens, CacheWrite: u.cache_creation_input_tokens,
    cacheUnknown: u.magpie_cache_unknown === true, Counted: quotaModel(u.quota),
  };
  const c = u.cache_creation;
  if (c !== undefined) {
    const split = c.ephemeral_5m_input_tokens + c.ephemeral_1h_input_tokens;
    out = {
      ...out,
      cacheCreationReported: true,
      cacheCreationHasCounts: split > 0,
      CacheWrite: Math.max(out.CacheWrite, split),
      CacheWrite1h: c.ephemeral_1h_input_tokens,
    };
  }
  if (u.output_tokens_details !== undefined) out = { ...out, Reasoning: u.output_tokens_details.thinking_tokens };
  out = { ...out, Estimated: countsUsage(u.magpie_estimated), Deferred: countsUsage(u.magpie_deferred) };
  if (u.iterations !== undefined && u.iterations.length > 0) {
    const calls = [];
    for (const it of u.iterations) {
      if (it.type !== "advisor_message") continue;
      const use = countsUsage({
        input_tokens: it.input_tokens, output_tokens: it.output_tokens,
        cache_read_input_tokens: it.cache_read_input_tokens,
        cache_creation_input_tokens: it.cache_creation_input_tokens,
      });
      calls.push({ served: it.model ?? "", use: use === undefined ? newUsage() : use });
    }
    if (calls.length > 0) {
      const advised: AdvisedUse = { model: "", calls };
      out = { ...out, advised };
    }
  }
  return out;
}

/** The IR usage in Anthropic's shape. Ported from internal/gateway/anthropic.go:Usage.anthropic. */
export function toAnthropicUsage(u: Usage): AUsage {
  const out: MutableAUsage = {
    input_tokens: u.Input, output_tokens: u.Output,
    cache_read_input_tokens: u.CacheRead, cache_creation_input_tokens: u.CacheWrite,
  };
  const h = Math.min(u.CacheWrite1h, u.CacheWrite);
  if (u.cacheCreationReported || h > 0) {
    out.cache_creation = { ephemeral_5m_input_tokens: u.CacheWrite - h, ephemeral_1h_input_tokens: h };
  }
  if (u.Reasoning > 0) out.output_tokens_details = { thinking_tokens: u.Reasoning };
  return out;
}

/** An Anthropic stop reason as a shared Stop value. Ported from internal/gateway/anthropic.go:stopFromAnthropic. */
export function stopFromAnthropic(s: string): string {
  if (s === "max_tokens" || s === "model_context_window_exceeded" || s === "length") return "length";
  if (s === "tool_use" || s === "tool_calls" || s === "function_call") return "tool";
  if (s === "refusal" || s === "content_filter") return "filter";
  return "stop";
}

/** A shared Stop value as an Anthropic stop_reason. Ported from internal/gateway/anthropic.go:stopToAnthropic. */
export function stopToAnthropic(s: string): string {
  if (s === "length") return "max_tokens";
  if (s === "tool") return "tool_use";
  if (s === "filter") return "refusal";
  return "end_turn";
}

/** A Result's Messages stop_reason and stop_sequence. Ported from internal/gateway/anthropic.go:Result.anthropicStop. */
export function anthropicStop(res: Result): { stop: string; sequence: string | undefined } {
  let stop = stopToAnthropic(res.Stop);
  if (res.AnthropicStop === "stop_sequence" || res.AnthropicStop === "pause_turn" || res.AnthropicStop === "model_context_window_exceeded") {
    if (stopFromAnthropic(res.AnthropicStop) === res.Stop) stop = res.AnthropicStop;
  }
  return { stop, sequence: stop === "stop_sequence" ? res.StopSequence : undefined };
}

/** Whether a tool_use start carried the call's whole input. Ported from internal/gateway/anthropic.go:fullInput. */
export function fullInput(inRaw: unknown): boolean {
  const v: unknown = parseJson(jsonTextOf(inRaw));
  return isRecord(v) && Object.keys(v).length > 0;
}

/** JSON text of a value. */
function jsonTextOf(v: unknown): string {
  return JSON.stringify(v === undefined ? null : v);
}

/** Decode one Anthropic SSE data line. Ported from internal/gateway/anthropic.go:decodeAnthropic. */
export function decodeAnthropic(data: string, emit: (ev: Event) => void, ports: GatewayPorts): void {
  const parsed: unknown = parseJson(data);
  if (!isRecord(parsed)) {
    const v: unknown = parseJson(data);
    if (isRecord(v) && isRecord(v.error)) {
      const e = v.error;
      emit({ ...newEvent(KError), Text: str(e.message) !== "" ? str(e.message) : str(e.type), Said: v.error, Resets: ports.now() });
    }
    return;
  }
  const ev: Readonly<Record<string, unknown>> = parsed;
  const msg = isRecord(ev.message) ? ev.message : {};
  const cb = isRecord(ev.content_block) ? ev.content_block : {};
  const delta = isRecord(ev.delta) ? ev.delta : {};
  const err = isRecord(ev.error) ? ev.error : {};
  const type = str(ev.type);
  switch (type) {
    case "message_start":
      emit({ ...newEvent(KStart), MsgID: str(msg.id), Model: str(msg.model), Usage: anthropicUsage(readAUsage(msg.usage)) });
      break;
    case "content_block_start":
      switch (str(cb.type)) {
        case "tool_use":
          emit({ ...newEvent(KToolStart), ID: str(cb.id), Name: str(cb.name) });
          break;
        case "text":
          if (str(cb.text) !== "") emit({ ...newEvent(KText), Text: str(cb.text) });
          break;
        case "thinking":
          emit(newEvent(KThinkStart));
          if (str(cb.thinking) !== "") emit({ ...newEvent(KThink), Text: str(cb.thinking) });
          if (str(cb.signature) !== "") emit({ ...newEvent(KSig), Name: sealAnthropic, Text: str(cb.signature) });
          break;
        case "redacted_thinking":
          if (!isNil(ev.content_block)) emit({ ...newEvent(KSealed), Name: sealAnthropic, Text: jsonTextOf(ev.content_block) });
          break;
      }
      break;
    case "content_block_delta":
      switch (str(delta.type)) {
        case "text_delta":
          emit({ ...newEvent(KText), Text: str(delta.text) });
          break;
        case "input_json_delta":
          emit({ ...newEvent(KToolArgs), Text: str(delta.partial_json) });
          break;
        case "thinking_delta":
          emit({ ...newEvent(KThink), Text: str(delta.thinking), Estimated: optNum(delta.estimated_tokens) });
          break;
        case "signature_delta":
          emit({ ...newEvent(KSig), Name: sealAnthropic, Text: str(delta.signature) });
          break;
      }
      break;
    case "message_delta":
      if (str(delta.stop_reason) !== "") {
        emit({
          ...newEvent(KStop), Stop: stopFromAnthropic(str(delta.stop_reason)),
          AnthropicStop: str(delta.stop_reason), StopSequence: delta.stop_sequence === undefined ? undefined : str(delta.stop_sequence),
        });
      }
      emit({
        ...newEvent(KUsage), Usage: anthropicUsage(readAUsage(ev.usage)),
        SafeguardResults: isNil(delta.safeguard_results) || str(delta.safeguard_results) === "null" ? undefined : delta.safeguard_results,
        StopDetails: isNil(delta.stop_details) || str(delta.stop_details) === "null" ? undefined : delta.stop_details,
      });
      break;
    case "error":
      emit({
        ...newEvent(KError),
        Text: str(err.message) !== "" ? str(err.message) : str(err.type) !== "" ? str(err.type) : data,
        Code: str(err.type), Resets: ports.now(), Said: ev.error,
      });
      break;
  }
}

/** An Anthropic decoder that drops server-side tool blocks and whole-input duplicates. Ported from internal/gateway/anthropic.go:anthropicDecoder. */
export class AnthropicDecoder {
  private server: Record<number, boolean> = {};
  private whole: Record<number, boolean> = {};

  /** Decode one line through the server/whole-input filters. Ported from internal/gateway/anthropic.go:anthropicDecoder.decode. */
  decode(data: string, emit: (ev: Event) => void, ports: GatewayPorts): void {
    const parsed: unknown = parseJson(data);
    if (isRecord(parsed)) {
      const ev = parsed;
      const index = num(ev.index);
      const cb = isRecord(ev.content_block) ? ev.content_block : {};
      const delta = isRecord(ev.delta) ? ev.delta : {};
      if (str(ev.type) === "content_block_start") {
        this.server[index] = str(cb.type) === "server_tool_use";
        this.whole[index] = false;
        if (str(cb.type) === "tool_use" && fullInput(cb.input)) {
          decodeAnthropic(data, emit, ports);
          this.whole[index] = true;
          emit({ ...newEvent(KToolArgs), Text: jsonTextOf(cb.input) });
          return;
        }
      } else if (str(ev.type) === "content_block_delta" || str(ev.type) === "content_block_stop") {
        if (this.server[index] === true) return;
        if (this.whole[index] === true && str(delta.type) === "input_json_delta") return;
      }
    }
    decodeAnthropic(data, emit, ports);
  }
}
