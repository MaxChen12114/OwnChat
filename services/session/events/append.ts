/**
 * Appends: one event, a batch, a summary, a truncate boundary.
 *
 * Every write goes through `writeEvents`, which puts the event and its projection in one
 * transaction. A concurrent append can pick the same seq (D1 has no interactive transaction to
 * reserve one); the unique `(conv_id, seq)` index rejects the loser and the append retries with a
 * fresh read — never with a guessed number.
 * @module services/session/events/append
 */

import type { AppendOptions, AppendResult, BatchResult, EventInput, EventRecord, SessionEventType, SessionEventsDb } from "./types";
import type { EventRuntime } from "./ports";
import { nextSeq } from "./ports";
import { MSG_INSERT, isEventType, writeEvents } from "./projection";
import { errText, isUniqueError, makeEvent, normalizePayload, numOr, recOf, strOf } from "./values";

export interface EventWriter {
  append(convId: string, type: string, payload?: Record<string, unknown>, opts?: AppendOptions): Promise<AppendResult>;
  appendBatch(convId: string, items: EventInput[]): Promise<BatchResult>;
  appendSummary(convId: string, text: string, from: unknown, to: unknown, dropped?: unknown): Promise<AppendResult>;
  truncate(convId: string, toSeq: unknown, reason?: unknown): Promise<AppendResult>;
}

export function createWriter(rt: EventRuntime): EventWriter {
  async function append(
    convId: string,
    type: string,
    payload?: Record<string, unknown>,
    opts?: AppendOptions,
  ): Promise<AppendResult> {
    const conv = strOf(convId);
    if (!conv) return { ok: false, error: "session-events: convId 不能为空" };
    if (!isEventType(type)) return { ok: false, error: "session-events: unknown type " + String(type) };
    let norm: Record<string, unknown>;
    try {
      norm = normalizePayload(type, payload || {});
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    let p: SessionEventsDb;
    try {
      p = rt.port();
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    const explicit = opts && opts.seq !== undefined ? Math.floor(numOr(opts.seq, 0)) : 0;
    const ts = opts && opts.ts !== undefined ? numOr(opts.ts, rt.now()) : rt.now();
    let lastError = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      let seq = explicit;
      if (!(seq > 0)) {
        try {
          seq = await nextSeq(p, conv);
        } catch (e) {
          return { ok: false, error: errText(e) };
        }
      }
      const evt = makeEvent(conv, type, norm, seq, ts);
      try {
        await writeEvents(p, [evt], MSG_INSERT);
        return { ok: true, seq: seq, id: evt.id };
      } catch (e) {
        lastError = errText(e);
        if (explicit > 0 || !isUniqueError(e)) break;
      }
    }
    return { ok: false, error: lastError || "session-events: append failed" };
  }

  async function appendBatch(convId: string, items: EventInput[]): Promise<BatchResult> {
    const conv = strOf(convId);
    if (!conv) return { ok: false, error: "session-events: convId 不能为空" };
    if (!Array.isArray(items) || !items.length) return { ok: true, seqs: [], appended: 0 };
    const prepared: Array<{ type: SessionEventType; payload: Record<string, unknown>; ts: number; seq: number }> = [];
    for (let i = 0; i < items.length; i++) {
      const item = recOf(items[i]);
      const type = strOf(item["type"]);
      if (!isEventType(type)) return { ok: false, error: "session-events: unknown type " + type };
      try {
        prepared.push({
          type: type,
          payload: normalizePayload(type, item["payload"]),
          ts: numOr(item["ts"], rt.now()) || rt.now(),
          seq: Math.floor(numOr(item["seq"], 0)),
        });
      } catch (e) {
        return { ok: false, error: errText(e) };
      }
    }
    let p: SessionEventsDb;
    let base: number;
    try {
      p = rt.port();
      base = await nextSeq(p, conv);
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    const seqs: Array<{ id: string; seq: number }> = [];
    let appended = 0;
    const CHUNK = 60; // 2 statements per message event; stays under the 200-statement tx cap
    for (let start = 0; start < prepared.length; start += CHUNK) {
      const slice = prepared.slice(start, start + CHUNK);
      const events: EventRecord[] = [];
      for (let i = 0; i < slice.length; i++) {
        const item = slice[i];
        const seq = item.seq > 0 ? item.seq : base + i;
        const evt = makeEvent(conv, item.type, item.payload, seq, item.ts);
        events.push(evt);
        seqs.push({ id: evt.id, seq: seq });
      }
      try {
        await writeEvents(p, events, MSG_INSERT);
        appended += events.length;
        const used = events.map(function (e) { return e.seq; });
        base = Math.max.apply(null, used) + 1;
      } catch (e) {
        return { ok: false, error: errText(e), appended: appended, seqs: seqs };
      }
    }
    return { ok: true, seqs: seqs, appended: appended };
  }

  async function appendSummary(convId: string, text: string, from: unknown, to: unknown, dropped?: unknown): Promise<AppendResult> {
    return append(convId, "summary", { text: text, from: from, to: to, dropped: dropped });
  }

  /**
   * Append a rollback boundary. The projection deletes the messages above it inside the same
   * transaction; the event keeps the decision replayable. `toSeq = 0` means "everything archived
   * before this point is gone", which is the honest answer for a restore to an empty transcript.
   */
  async function truncate(convId: string, toSeq: unknown, reason?: unknown): Promise<AppendResult> {
    const payload: Record<string, unknown> = { toSeq: toSeq };
    if (reason !== undefined) payload["reason"] = reason;
    return append(convId, "session/truncate", payload);
  }

  return { append: append, appendBatch: appendBatch, appendSummary: appendSummary, truncate: truncate };
}
