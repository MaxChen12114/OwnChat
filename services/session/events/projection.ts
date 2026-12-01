/**
 * The event → message projection: one SQL shape per event type, one collected transaction.
 *
 * `session_events` is the truth; `messages` is its projection. Every write does both inside one
 * transaction (the collect-then-commit contract of core/db.ts), so a projection failure rolls the
 * event back with it — replay can never resurrect a message the UI never had, and no caller may
 * write `messages` alone. `session/truncate` projects as a DELETE, because a rollback is a
 * projection too.
 * @module services/session/events/projection
 */

import type { EventMessage, EventRecord, SessionEventType } from "./types";
import { contentText, messageIdOf, numOr, recOf, rowOf, strOf } from "./values";

/** Message-shaped event types (the ones with a `messages` projection). */
const MESSAGE_EVENT_TYPES: Record<string, 1> = {
  "user/message": 1,
  "assistant/message": 1,
  "tool/result": 1,
};

export const EVT_INSERT = "INSERT INTO session_events (id, conv_id, seq, type, payload, ts) VALUES (?,?,?,?,?,?)";
export const MSG_INSERT = "INSERT INTO messages (id, conv_id, seq, role, content, tool_calls, tool_call_id, reasoning_content, sc, speaker_name, ts) VALUES (?,?,?,?,?,?,?,?,?,?,?)";
export const SUMMARY_UPSERT = "INSERT INTO summaries (conv_id, text, ts) VALUES (?,?,?) ON CONFLICT(conv_id) DO UPDATE SET text=excluded.text, ts=excluded.ts";

/** The projection row for one message event; null for non-message types. */
function projectionOf(evt: EventRecord): Record<string, unknown> | null {
  if (!MESSAGE_EVENT_TYPES[evt.type]) return null;
  const p = evt.payload;
  const role = evt.type === "user/message" ? "user" : (evt.type === "assistant/message" ? "assistant" : "tool");
  const id = typeof p["id"] === "string" && p["id"] ? p["id"] : messageIdOf(evt.convId, evt.seq);
  const toolCalls = Array.isArray(p["tool_calls"]) ? JSON.stringify(p["tool_calls"]) : null;
  return {
    id,
    conv_id: evt.convId,
    seq: evt.seq,
    role,
    content: contentText(p["content"]),
    tool_calls: toolCalls,
    tool_call_id: typeof p["tool_call_id"] === "string" ? p["tool_call_id"] : null,
    reasoning_content: typeof p["reasoning_content"] === "string" ? p["reasoning_content"] : null,
    sc: typeof p["sc"] === "string" ? p["sc"] : null,
    speaker_name: typeof p["speakerName"] === "string" ? p["speakerName"] : null,
    ts: numOr(p["ts"], evt.ts) || evt.ts,
  };
}

/** Bind one projection row into the transaction. */
export function projectRow(tx: { exec(sql: string, params?: unknown[]): void }, evt: EventRecord, insertSql: string): void {
  // A rollback is a projection too: the truncated messages leave `messages` in the same
  // transaction as the event, so search and the archive dedupe cannot observe a stale tail.
  if (evt.type === "session/truncate") {
    tx.exec("DELETE FROM messages WHERE conv_id = ? AND seq > ?", [evt.convId, numOr(evt.payload["toSeq"], 0)]);
    return;
  }
  const row = projectionOf(evt);
  if (!row) {
    if (evt.type === "summary") {
      tx.exec(SUMMARY_UPSERT, [evt.convId, strOf(evt.payload["text"]), numOr(evt.payload["ts"], evt.ts) || evt.ts]);
    }
    return;
  }
  tx.exec(insertSql, [
    row["id"], row["conv_id"], row["seq"], row["role"], row["content"], row["tool_calls"],
    row["tool_call_id"], row["reasoning_content"], row["sc"], row["speaker_name"], row["ts"],
  ]);
}

/** Insert a list of events plus their projections in ONE collected transaction. */
export async function writeEvents(port: { transaction<T>(fn: (tx: { exec(sql: string, params?: unknown[]): void }) => Promise<T> | T): Promise<T> }, events: EventRecord[], insertSql: string): Promise<void> {
  await port.transaction(function (tx) {
    for (let i = 0; i < events.length; i++) {
      const evt = events[i];
      tx.exec(EVT_INSERT, [evt.id, evt.convId, evt.seq, evt.type, JSON.stringify(evt.payload), evt.ts]);
      projectRow(tx, evt, insertSql);
    }
  });
}

/** Structural test for a stored type; an unknown type is corrupt data, not a new event kind. */
export function isEventType(value: string): value is SessionEventType {
  return value === "turn/start" || value === "user/message" || value === "assistant/message"
    || value === "tool/result" || value === "turn/end" || value === "summary"
    || value === "session/truncate";
}

/** A message event rebuilt from a `session_events` row; payload corruption reads as `{}`. */
export function eventOfRow(rowValue: unknown): EventRecord | null {
  const row = rowOf(rowValue);
  const type = strOf(row["type"]);
  if (!type || !isEventType(type)) return null;
  let payload: Record<string, unknown> = {};
  try {
    payload = recOf(JSON.parse(strOf(row["payload"]) || "{}"));
  } catch (e) {
    payload = {};
  }
  return {
    id: strOf(row["id"]),
    convId: strOf(row["conv_id"]),
    seq: numOr(row["seq"], 0),
    type: type,
    payload: payload,
    ts: numOr(row["ts"], 0),
  };
}

/** Full projection: every message event, in seq order. Pure and repeatable. */
export function projectEvents(events: EventRecord[], liveOnly: boolean): EventMessage[] {
  // Summary events are appended after the originals they cover, so the ranges must be collected
  // in a first pass — filtering while walking would drop only messages after the summary.
  const ranges: Array<{ from: number; to: number }> = [];
  // The LATEST truncate governs: a later rollback to an older point has a lower toSeq and must not
  // be shadowed by the earlier, higher boundary. `at` is the truncate event's own seq — messages
  // appended AFTER it are new and stay live even though their seq is above `toSeq`.
  let truncateTo = -1;
  let truncateAt = -1;
  for (let i = 0; i < events.length; i++) {
    const evt = events[i];
    if (evt.type === "session/truncate") {
      truncateTo = Math.floor(numOr(evt.payload["toSeq"], -1));
      truncateAt = evt.seq;
      continue;
    }
    if (!liveOnly || evt.type !== "summary") continue;
    const from = numOr(evt.payload["from"], 0);
    const to = numOr(evt.payload["to"], 0);
    if (from > 0 && to >= from) ranges.push({ from, to });
  }
  const messages: EventMessage[] = [];
  for (let i = 0; i < events.length; i++) {
    const evt = events[i];
    if (evt.type === "summary" || evt.type === "session/truncate") continue;
    if (!MESSAGE_EVENT_TYPES[evt.type]) continue;
    // Both projections honour the rollback: deriveMessages feeds replay (which rebuilds the search
    // surface), deriveLiveMessages feeds boot hydration. A rolled-back message must not survive in
    // either, or it comes back to the transcript on the next reload. Only events that existed
    // before the truncate are covered (`evt.seq < truncateAt`); later appends are the new tail.
    if (truncateTo >= 0 && evt.seq > truncateTo && evt.seq < truncateAt) continue;
    const p = evt.payload;
    const role = evt.type === "user/message" ? "user" : (evt.type === "assistant/message" ? "assistant" : "tool");
    const out: EventMessage = {};
    for (const [k, v] of Object.entries(p)) out[k] = v;
    out["role"] = role;
    if (typeof out["id"] !== "string" || !out["id"]) out["id"] = messageIdOf(evt.convId, evt.seq);
    if (typeof out["content"] !== "string") out["content"] = contentText(p["content"]);
    if (!numOr(out["ts"], 0)) out["ts"] = evt.ts;
    out["seq"] = evt.seq;
    let covered = false;
    if (liveOnly) {
      for (let r = 0; r < ranges.length; r++) {
        if (evt.seq >= ranges[r].from && evt.seq <= ranges[r].to) { covered = true; break; }
      }
    }
    if (!covered) messages.push(out);
  }
  return messages;
}

/** Turn starts still open when the log ends — each needs exactly one repair event. */
export function missingTurnEnds(events: EventRecord[]): number[] {
  const open: number[] = [];
  for (let i = 0; i < events.length; i++) {
    const evt = events[i];
    if (evt.type === "turn/start") { open.push(evt.seq); continue; }
    if (evt.type !== "turn/end") continue;
    const turnSeq = numOr(evt.payload["turnSeq"], 0);
    if (turnSeq > 0) {
      const at = open.indexOf(turnSeq);
      if (at >= 0) open.splice(at, 1);
    } else if (open.length) {
      open.pop();
    }
  }
  return open;
}
