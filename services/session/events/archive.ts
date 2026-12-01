/**
 * Archive and compact: move a cold transcript into the event log, deduping by message id.
 *
 * The archive queue (eviction) and the compactor both call in here; the per-conversation lock
 * serialises the read-then-write window. `archiveCompact` rides the summary event on the final
 * chunk's transaction, so a successful compact leaves the live projection and the summary anchor
 * describing the same seq range. `truncateToMessages` derives the rollback boundary from the kept
 * messages themselves, and fails closed when none of them is projected — truncating to 0 on a
 * mismatched id set would delete the whole archived transcript behind the caller's back.
 * @module services/session/events/archive
 */

import type { ArchiveResult, EventRecord, SessionEventType, SessionEventsDb } from "./types";
import type { EventRuntime } from "./ports";
import { nextSeq } from "./ports";
import type { ArchiveLock } from "./lock";
import type { EventWriter } from "./append";
import { MSG_INSERT, writeEvents } from "./projection";
import {
  errText,
  makeEvent,
  messageToEvent,
  numOr,
  recOf,
  rowOf,
  stableMessageId,
  strOf,
} from "./values";

export interface EventArchiver {
  archiveMessages(convId: string, messages: unknown): Promise<ArchiveResult>;
  archiveCompact(convId: string, messages: unknown, summaryText: unknown): Promise<ArchiveResult>;
  truncateToMessages(convId: string, messages: unknown, reason?: unknown): Promise<ArchiveResult>;
}

export function createArchive(rt: EventRuntime, lock: ArchiveLock, writer: EventWriter): EventArchiver {
  /** id → seq for messages already projected; the archive dedupe source. */
  async function existingSeqs(p: SessionEventsDb, conv: string, ids: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    const CHUNK = 100;
    for (let start = 0; start < ids.length; start += CHUNK) {
      const slice = ids.slice(start, start + CHUNK);
      const marks = slice.map(function () { return "?"; }).join(",");
      const out = await p.exec(
        "SELECT id, seq FROM messages WHERE conv_id = ? AND id IN (" + marks + ")",
        [conv].concat(slice),
      );
      const rows = (out && Array.isArray(out.rows)) ? out.rows : [];
      for (let i = 0; i < rows.length; i++) {
        const row = rowOf(rows[i]);
        const id = strOf(row["id"]);
        if (id) map.set(id, Math.floor(numOr(row["seq"], 0)));
      }
    }
    return map;
  }

  /** Prepare message events for archiving; unprojectable roles are skipped (count kept). */
  function prepareMessages(conv: string, messages: unknown): Array<{ id: string; type: SessionEventType; payload: Record<string, unknown>; ts: number }> {
    const list = Array.isArray(messages) ? messages : [];
    const out: Array<{ id: string; type: SessionEventType; payload: Record<string, unknown>; ts: number }> = [];
    for (let i = 0; i < list.length; i++) {
      const built = messageToEvent(list[i]);
      if (!built) continue;
      const declared = strOf(recOf(list[i])["id"]);
      const id = declared || stableMessageId(conv, built);
      built.payload["id"] = id;
      out.push({ id: id, type: built.type, payload: built.payload, ts: built.ts });
    }
    return out;
  }

  async function archiveMessagesNow(convId: string, messages: unknown): Promise<ArchiveResult> {
    const conv = strOf(convId);
    if (!conv) return { ok: false, error: "session-events: convId 不能为空" };
    const prepared = prepareMessages(conv, messages);
    if (!prepared.length) return { ok: true, appended: 0, known: [], seqs: [] };
    let p: SessionEventsDb;
    try {
      p = rt.port();
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    const ids = prepared.map(function (m) { return m.id; });
    let existing: Map<string, number>;
    try {
      existing = await existingSeqs(p, conv, ids);
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    const seqById = new Map<string, number>(existing);
    const missing = prepared.filter(function (m) { return !existing.has(m.id); });
    let appended = 0;
    const CHUNK = 60;
    for (let start = 0; start < missing.length; start += CHUNK) {
      const slice = missing.slice(start, start + CHUNK);
      let base: number;
      try {
        base = await nextSeq(p, conv);
      } catch (e) {
        return { ok: false, error: errText(e), appended: appended, known: ids };
      }
      const events: EventRecord[] = [];
      for (let i = 0; i < slice.length; i++) {
        const item = slice[i];
        const seq = base + i;
        seqById.set(item.id, seq);
        events.push(makeEvent(conv, item.type, item.payload, seq, item.ts || rt.now()));
      }
      try {
        await writeEvents(p, events, MSG_INSERT);
        appended += events.length;
      } catch (e) {
        return { ok: false, error: errText(e), appended: appended, known: ids };
      }
    }
    const seqs: Array<{ id: string; seq: number }> = [];
    let fromSeq = 0;
    let toSeq = 0;
    for (let i = 0; i < ids.length; i++) {
      const seq = seqById.get(ids[i]) || 0;
      seqs.push({ id: ids[i], seq: seq });
      if (!seq) continue;
      if (!fromSeq || seq < fromSeq) fromSeq = seq;
      if (seq > toSeq) toSeq = seq;
    }
    return { ok: true, appended: appended, known: ids, seqs: seqs, fromSeq: fromSeq, toSeq: toSeq };
  }

  /**
   * Compact archive: original messages + the summary event, projected in one transaction (the
   * summary rides the final chunk's transaction; earlier chunks are still per-chunk atomic). The
   * summary payload carries the seq range the anchor text quotes.
   */
  async function archiveCompactNow(convId: string, messages: unknown, summaryText: unknown): Promise<ArchiveResult> {
    const conv = strOf(convId);
    if (!conv) return { ok: false, error: "session-events: convId 不能为空" };
    const text = typeof summaryText === "string" ? summaryText.trim() : "";
    if (!text) return { ok: false, error: "session-events: 摘要为空" };
    const prepared = prepareMessages(conv, messages);
    if (!prepared.length) return { ok: false, error: "session-events: 没有可归档的原文" };
    let p: SessionEventsDb;
    try {
      p = rt.port();
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    const ids = prepared.map(function (m) { return m.id; });
    let existing: Map<string, number>;
    try {
      existing = await existingSeqs(p, conv, ids);
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    const seqById = new Map<string, number>(existing);
    const missing = prepared.filter(function (m) { return !existing.has(m.id); });
    const CHUNK = 60;
    let appended = 0;
    let summarySeq = 0;
    let summaryTs = 0;
    try {
      for (let start = 0; start < missing.length; start += CHUNK) {
        const slice = missing.slice(start, start + CHUNK);
        const isLast = start + CHUNK >= missing.length;
        const base = await nextSeq(p, conv);
        const events: EventRecord[] = [];
        for (let i = 0; i < slice.length; i++) {
          const item = slice[i];
          const seq = base + i;
          seqById.set(item.id, seq);
          events.push(makeEvent(conv, item.type, item.payload, seq, item.ts || rt.now()));
        }
        let fromSeq = 0;
        let toSeq = 0;
        for (let i = 0; i < ids.length; i++) {
          const seq = seqById.get(ids[i]) || 0;
          if (!seq) continue;
          if (!fromSeq || seq < fromSeq) fromSeq = seq;
          if (seq > toSeq) toSeq = seq;
        }
        summaryTs = rt.now();
        summarySeq = base + slice.length;
        if (isLast) {
          const summaryEvent = makeEvent(conv, "summary", {
            text: text, from: fromSeq, to: toSeq, dropped: prepared.length,
          }, summarySeq, summaryTs);
          events.push(summaryEvent);
        }
        await writeEvents(p, events, MSG_INSERT);
        appended += slice.length;
      }
      if (!missing.length) {
        const base = await nextSeq(p, conv);
        let fromSeq = 0;
        let toSeq = 0;
        for (let i = 0; i < ids.length; i++) {
          const seq = seqById.get(ids[i]) || 0;
          if (!seq) continue;
          if (!fromSeq || seq < fromSeq) fromSeq = seq;
          if (seq > toSeq) toSeq = seq;
        }
        summaryTs = rt.now();
        summarySeq = base;
        const summaryEvent = makeEvent(conv, "summary", {
          text: text, from: fromSeq, to: toSeq, dropped: prepared.length,
        }, summarySeq, summaryTs);
        await writeEvents(p, [summaryEvent], MSG_INSERT);
      }
    } catch (e) {
      return { ok: false, error: errText(e), appended: appended, known: ids };
    }
    let fromSeq = 0;
    let toSeq = 0;
    const seqs: Array<{ id: string; seq: number }> = [];
    for (let i = 0; i < ids.length; i++) {
      const seq = seqById.get(ids[i]) || 0;
      seqs.push({ id: ids[i], seq: seq });
      if (!seq) continue;
      if (!fromSeq || seq < fromSeq) fromSeq = seq;
      if (seq > toSeq) toSeq = seq;
    }
    return {
      ok: true, appended: appended, known: ids, seqs: seqs,
      fromSeq: fromSeq, toSeq: toSeq, summarySeq: summarySeq,
    };
  }

  function archiveMessages(convId: string, messages: unknown): Promise<ArchiveResult> {
    const conv = strOf(convId);
    if (!conv) return Promise.resolve({ ok: false, error: "session-events: convId 不能为空" });
    return lock.with(conv, function () { return archiveMessagesNow(conv, messages); });
  }

  function archiveCompact(convId: string, messages: unknown, summaryText: unknown): Promise<ArchiveResult> {
    const conv = strOf(convId);
    if (!conv) return Promise.resolve({ ok: false, error: "session-events: convId 不能为空" });
    return lock.with(conv, function () { return archiveCompactNow(conv, messages, summaryText); });
  }

  /**
   * Boundary from the kept messages: the highest projected seq among them, 0 when none of them has
   * been projected yet. The checkpoint flow calls this — it holds messages, not seqs.
   */
  async function truncateToMessages(convId: string, messages: unknown, reason?: unknown): Promise<ArchiveResult> {
    const conv = strOf(convId);
    if (!conv) return { ok: false, error: "session-events: convId 不能为空" };
    const prepared = prepareMessages(conv, messages);
    if (!prepared.length) return writer.truncate(conv, 0, reason);
    let p: SessionEventsDb;
    try {
      p = rt.port();
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    let existing: Map<string, number>;
    try {
      existing = await existingSeqs(p, conv, prepared.map(function (m) { return m.id; }));
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    let boundary = 0;
    let matched = 0;
    existing.forEach(function (seq) {
      matched++;
      if (seq > boundary) boundary = seq;
    });
    // Fail closed: a kept set with no projected message means the ids in the payload do not match
    // the projection (a checkpoint taken before ids existed). Truncating then would delete the whole
    // archived transcript while the caller believes it restored a prefix — refuse and report instead.
    if (prepared.length > 0 && matched === 0) {
      return { ok: false, error: "session-events: 回滚点无法定位（保留消息不在投影里），已拒绝截断以免误删原文" };
    }
    return writer.truncate(conv, boundary, reason);
  }

  return {
    archiveMessages: archiveMessages,
    archiveCompact: archiveCompact,
    truncateToMessages: truncateToMessages,
  };
}
