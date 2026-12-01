/**
 * Read-side queries: events, both projections, archived ids and FTS search.
 *
 * `deriveMessages` is the full projection (every message event, summarised or not); `deriveLive`
 * drops the seq ranges covered by `summary` events — that is the transcript a reload should show.
 * Both are pure over one `readEvents` snapshot, so replay and hydration can never disagree about
 * what the log says.
 * @module services/session/events/queries
 */

import type { EventMessage, EventRecord } from "./types";
import type { EventRuntime } from "./ports";
import { eventOfRow, projectEvents } from "./projection";
import { rowOf, strOf } from "./values";

export interface EventQueries {
  readEvents(convId: string): Promise<EventRecord[]>;
  deriveMessages(convId: string): Promise<EventMessage[]>;
  deriveLiveMessages(convId: string): Promise<EventMessage[]>;
  archivedIds(convId: string): Promise<string[]>;
  search(convId: string, q: string, limit?: number): Promise<Record<string, unknown>[]>;
}

export function createQueries(rt: EventRuntime): EventQueries {
  async function readEvents(convId: string): Promise<EventRecord[]> {
    const conv = strOf(convId);
    if (!conv) return [];
    const out = await rt.port().exec(
      "SELECT id, conv_id, seq, type, payload, ts FROM session_events WHERE conv_id = ? ORDER BY seq ASC",
      [conv],
    );
    const rows = (out && Array.isArray(out.rows)) ? out.rows : [];
    const list: EventRecord[] = [];
    for (let i = 0; i < rows.length; i++) {
      const evt = eventOfRow(rows[i]);
      if (evt) list.push(evt);
    }
    return list;
  }

  function deriveFrom(events: EventRecord[], liveOnly: boolean): EventMessage[] {
    return projectEvents(events, liveOnly);
  }

  async function deriveMessages(convId: string): Promise<EventMessage[]> {
    return deriveFrom(await readEvents(convId), false);
  }

  async function deriveLiveMessages(convId: string): Promise<EventMessage[]> {
    return deriveFrom(await readEvents(convId), true);
  }

  async function archivedIds(convId: string): Promise<string[]> {
    const conv = strOf(convId);
    if (!conv) return [];
    const out: string[] = [];
    const p = rt.port();
    const PAGE = 500;
    for (let offset = 0; ; offset += PAGE) {
      const res = await p.exec(
        "SELECT id FROM messages WHERE conv_id = ? ORDER BY seq ASC LIMIT " + PAGE + " OFFSET " + offset,
        [conv],
      );
      const rows = (res && Array.isArray(res.rows)) ? res.rows : [];
      for (let i = 0; i < rows.length; i++) {
        const id = strOf(rowOf(rows[i])["id"]);
        if (id) out.push(id);
      }
      if (rows.length < PAGE) break;
    }
    return out;
  }

  async function search(convId: string, q: string, limit?: number): Promise<Record<string, unknown>[]> {
    const conv = strOf(convId);
    if (!conv) return [];
    const query = strOf(q).trim();
    if (!query) return [];
    return rt.port().search("messages", { conv: conv }, query, limit);
  }

  return {
    readEvents: readEvents,
    deriveMessages: deriveMessages,
    deriveLiveMessages: deriveLiveMessages,
    archivedIds: archivedIds,
    search: search,
  };
}
