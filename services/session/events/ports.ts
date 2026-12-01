/**
 * The service's two port lookups: the late-bound DbPort and the seq allocator.
 *
 * `port()` re-reads the facade on every call because the facade may not have selected an adapter
 * when this script loads. `seq` is allocated by reading `MAX(seq)+1` before the transaction (D1
 * has no interactive transactions), so the unique index is the real guard against a concurrent
 * append — the caller retries with a fresh read.
 * @module services/session/events/ports
 */

import type { SessionEventsDb, SessionEventsPorts } from "./types";
import { numOr, rowOf } from "./values";

export interface EventRuntime {
  /** The current adapter; throws a readable error when the facade has none. */
  port(): SessionEventsDb;
  /** Injected clock (tests) or the wall clock. */
  now(): number;
}

export function createEventRuntime(ports: SessionEventsPorts): EventRuntime {
  if (!ports || typeof ports.db !== "function") {
    throw new Error("session-events: 缺 db 端口（没有数据面就无法写事件真源）");
  }
  const now = typeof ports.now === "function" ? ports.now : function () { return Date.now(); };

  function port(): SessionEventsDb {
    const p = ports.db();
    if (!p || typeof p.exec !== "function" || typeof p.transaction !== "function") {
      throw new Error("session-events: db 端口不可用");
    }
    return p;
  }

  return { port: port, now: now };
}

/** MAX(seq)+1 for a conversation; the unique index is the real guard against races. */
export async function nextSeq(p: SessionEventsDb, convId: string): Promise<number> {
  const out = await p.exec("SELECT COALESCE(MAX(seq),0)+1 AS seq FROM session_events WHERE conv_id = ?", [convId]);
  const row = rowOf((out && out.rows && out.rows[0]) || {});
  const seq = Math.floor(numOr(row["seq"], 1));
  return seq > 0 ? seq : 1;
}
