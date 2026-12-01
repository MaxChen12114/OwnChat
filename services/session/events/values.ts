/**
 * Value bridges and payload shaping for the event log.
 *
 * Payloads arrive as unknown JSON (a session row, an import, a caller's object) and must be
 * validated before they become the truth. Unknown types and malformed required fields are refused
 * here — a caller mistake must be loud, not a silently skipped message.
 * @module services/session/events/values
 */

import type { EventRecord, SessionEventType } from "./types";

export function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value)) out[k] = v;
  return out;
}

export function strOf(value: unknown): string {
  return value == null ? "" : String(value);
}

export function numOr(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function errText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String(e.message);
  return String(e);
}

/** Object view of a row; the drivers hand over null-prototype objects. */
export function rowOf(value: unknown): Record<string, unknown> {
  return recOf(value);
}

export function isUniqueError(e: unknown): boolean {
  return /unique|constraint/i.test(errText(e));
}

/** FNV-1a over UTF-16 code units. Only used to mint ids for legacy messages with none. */
function hash32(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Deterministic event id: `<conv>_<seq>` under an `evt_` prefix, matching the schema comment. */
export function eventIdOf(convId: string, seq: number): string {
  return "evt_" + convId + "_" + String(seq);
}

/** Deterministic message id for an event whose payload carried none. */
export function messageIdOf(convId: string, seq: number): string {
  return "m_evt_" + convId + "_" + String(seq);
}

/** The text a message event contributes to `messages.content` (arrays are vision payloads). */
export function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value);
  } catch (e) {
    return String(value);
  }
}

/** A payload value that must survive as JSON: arrays/objects pass, scalars pass, functions drop. */
function jsonSafe(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value;
  if (typeof value === "object") return value;
  return undefined;
}

/** Copy the whitelisted keys of `source` into a fresh payload; absent keys stay absent. */
function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = jsonSafe(source[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const USER_KEYS = [
  "id", "content", "files", "images", "speakerId", "speakerName", "speakerIcon",
  "sc", "to", "model", "baseId", "ts",
];
const ASSISTANT_KEYS = [
  "id", "content", "reasoning_content", "tool_calls", "agentPreamble", "files", "images",
  "speakerId", "speakerName", "speakerIcon", "sc", "to", "_meta", "_uiOnly", "model", "baseId", "ts",
];
const TOOL_KEYS = ["id", "content", "tool_call_id", "name", "_tool", "sc", "to", "ts"];
const TURN_START_KEYS = ["turnId", "source", "mode", "model", "ts"];
const TURN_END_KEYS = ["turnId", "status", "reason", "repair", "turnSeq", "ts"];
const SUMMARY_KEYS = ["text", "from", "to", "dropped", "ts"];
const TRUNCATE_KEYS = ["toSeq", "keep", "reason", "ts"];

/**
 * Validate and shape one payload. Unknown types and malformed required fields are refused here —
 * a caller mistake must be loud, not a silently skipped message.
 */
export function normalizePayload(type: string, payload: unknown): Record<string, unknown> {
  if (type !== "turn/start" && type !== "user/message" && type !== "assistant/message"
    && type !== "tool/result" && type !== "turn/end" && type !== "summary"
    && type !== "session/truncate") {
    throw new Error("session-events: unknown type " + String(type));
  }
  const p = recOf(payload);
  if (type === "user/message" || type === "assistant/message") {
    const keys = type === "user/message" ? USER_KEYS : ASSISTANT_KEYS;
    const out = pick(p, keys);
    const content = out["content"];
    if (content !== undefined && typeof content !== "string" && !Array.isArray(content)) {
      throw new Error("session-events: " + type + " content 必须是 string 或数组");
    }
    const toolCalls = out["tool_calls"];
    if (toolCalls !== undefined && !Array.isArray(toolCalls)) {
      throw new Error("session-events: assistant/message tool_calls 必须是数组");
    }
    if (typeof out["content"] !== "string" && !Array.isArray(out["content"])) out["content"] = "";
    return out;
  }
  if (type === "tool/result") {
    const out = pick(p, TOOL_KEYS);
    if (typeof out["tool_call_id"] !== "string" || !out["tool_call_id"]) {
      throw new Error("session-events: tool/result 缺 tool_call_id");
    }
    if (typeof out["content"] !== "string") out["content"] = contentText(p["content"]);
    return out;
  }
  if (type === "summary") {
    const out = pick(p, SUMMARY_KEYS);
    const text = typeof out["text"] === "string" ? out["text"].trim() : "";
    if (!text) throw new Error("session-events: summary 缺 text");
    const from = numOr(out["from"], 0);
    const to = numOr(out["to"], 0);
    if (from <= 0 || to < from) throw new Error("session-events: summary 的 from/to 非法");
    out["text"] = text;
    out["from"] = from;
    out["to"] = to;
    return out;
  }
  if (type === "session/truncate") {
    const out = pick(p, TRUNCATE_KEYS);
    if (!Object.prototype.hasOwnProperty.call(out, "toSeq")) {
      throw new Error("session-events: session/truncate 缺 toSeq");
    }
    const toSeq = Math.floor(numOr(out["toSeq"], -1));
    if (!isFinite(toSeq) || toSeq < 0) throw new Error("session-events: session/truncate 的 toSeq 非法");
    out["toSeq"] = toSeq;
    return out;
  }
  return pick(p, type === "turn/start" ? TURN_START_KEYS : TURN_END_KEYS);
}

/** Turn a session message into its event shape; null when the role has no projection. */
export function messageToEvent(message: unknown): { id: string; type: SessionEventType; payload: Record<string, unknown>; ts: number } | null {
  const m = recOf(message);
  const role = strOf(m["role"]);
  const type: SessionEventType | "" = role === "user" ? "user/message"
    : role === "assistant" ? "assistant/message"
      : role === "tool" ? "tool/result" : "";
  if (!type) return null;
  const payload = normalizePayload(type, m);
  const ts = numOr(m["ts"], 0);
  if (ts > 0) payload["ts"] = ts;
  return { id: "", type, payload, ts };
}

/** A stable id for a message that predates `ensureMessageIds`; identical input → identical id. */
export function stableMessageId(convId: string, event: { type: string; payload: Record<string, unknown> }): string {
  const p = event.payload;
  const seed = [
    convId,
    event.type,
    contentText(p["content"]),
    strOf(p["tool_call_id"]),
    strOf(p["ts"]),
    p["tool_calls"] === undefined ? "" : contentText(p["tool_calls"]),
  ].join("|");
  return "m_evt_h" + hash32(seed);
}

/** One event row with its deterministic id; the archive and replay paths share this builder. */
export function makeEvent(convId: string, type: SessionEventType, payload: Record<string, unknown>, seq: number, ts: number): EventRecord {
  return { id: eventIdOf(convId, seq), convId, seq, type, payload, ts };
}
