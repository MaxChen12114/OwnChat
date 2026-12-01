/**
 * Conversation removal and the full clear.
 *
 * Both take the archive lock so a queued archive cannot commit after the delete: a late commit
 * would resurrect rows the user just cleared. `clearAll` waits for every in-flight chain before
 * opening its transaction.
 * @module services/session/events/maintenance
 */

import type { RemoveResult } from "./types";
import type { EventRuntime } from "./ports";
import type { ArchiveLock } from "./lock";
import { errText, strOf } from "./values";

export interface EventMaintenance {
  removeConv(convId: string): Promise<RemoveResult>;
  clearAll(): Promise<RemoveResult>;
}

export function createMaintenance(rt: EventRuntime, lock: ArchiveLock): EventMaintenance {
  async function removeConv(convId: string): Promise<RemoveResult> {
    const conv = strOf(convId);
    if (!conv) return { ok: false, error: "session-events: convId 不能为空" };
    return lock.with(conv, async function () {
      try {
        const p = rt.port();
        await p.transaction(function (tx) {
          tx.exec("DELETE FROM session_events WHERE conv_id = ?", [conv]);
          tx.exec("DELETE FROM messages WHERE conv_id = ?", [conv]);
          tx.exec("DELETE FROM summaries WHERE conv_id = ?", [conv]);
        });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: errText(e) };
      }
    });
  }

  async function clearAll(): Promise<RemoveResult> {
    try {
      // Let every in-flight archive settle first; otherwise a late commit would resurrect rows
      // the user just cleared.
      await lock.settle();
      const p = rt.port();
      await p.transaction(function (tx) {
        tx.exec("DELETE FROM session_events", []);
        tx.exec("DELETE FROM messages", []);
        tx.exec("DELETE FROM summaries", []);
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  }

  return { removeConv: removeConv, clearAll: clearAll };
}
