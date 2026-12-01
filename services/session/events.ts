/**
 * Session events: the append-only truth of a conversation.
 *
 * `session_events` is the only source; `messages` is its projection and the FTS surface
 * `history_search` reads. Every write does both inside one transaction (the collect-then-commit
 * contract), so a projection failure rolls the event back with it — replay can never resurrect a
 * message the UI never had, and no caller may write `messages` alone.
 *
 * Why `seq` is allocated by reading `MAX(seq)+1` before the transaction: D1 has no interactive
 * transactions and reads inside `transaction` are forbidden (see core/db.ts). A concurrent append
 * can therefore pick the same seq; the unique index `(conv_id, seq)` rejects the loser and the
 * append retries with a fresh read. That is the portable optimistic-concurrency shape for all
 * three runtimes.
 *
 * Projection semantics:
 *   · `deriveMessages` is the full projection (every message event, summarised or not). `replay`
 *     rebuilds the `messages` table from it, so archived originals stay searchable forever.
 *   · `deriveLiveMessages` drops the seq ranges covered by `summary` events — that is the
 *     transcript a reload should show. The originals remain in the event log for `history_search`.
 *   · `summary` events also project into the `summaries` table (the persistent copy of the hot
 *     summary the client reads from localStorage), in the same transaction.
 *
 * Missing `turn/end` repair is replay-only and happens once: each repair carries `turnSeq`, so a
 * second replay sees the turn closed and appends nothing. Detection keeps a list of open turn
 * starts (not a single flag) so two unterminated turns are both repaired exactly once.
 *
 * `session/truncate` is the rollback truth: a checkpoint restore replaces the live array, and the
 * event log must forget the messages after the restore point or the next boot's hydration brings
 * them back. The latest truncate governs (`toSeq` = highest message seq kept); its projection is a
 * same-transaction `DELETE FROM messages WHERE seq > toSeq`, so search and the archive dedupe see
 * the rollback immediately. Later appends have a higher seq and are unaffected, which is what makes
 * a second rollback to an older point (a lower `toSeq`) still work.
 *
 * Boundary: SQL and projection only. No DOM, no localStorage, no fetch — the host injects a
 * DbPort-shaped object.
 *
 * The phases live one directory down (services/session/events/): values.ts shapes payloads,
 * ports.ts resolves the late-bound adapter and seq allocator, projection.ts owns the event →
 * message SQL, append.ts writes, queries.ts reads, archive.ts compacts, replay.ts rebuilds and
 * maintenance.ts deletes. This host assembles them and publishes the same `createSessionEvents`.
 * @module services/session/events
 */

import type { SessionEventType, SessionEventsApi, SessionEventsPorts } from "./events/types";
import { createArchive } from "./events/archive";
import { createWriter } from "./events/append";
import { createArchiveLock } from "./events/lock";
import { createMaintenance } from "./events/maintenance";
import { createEventRuntime } from "./events/ports";
import { createQueries } from "./events/queries";
import { createReplay } from "./events/replay";

export type {
  AppendOptions,
  AppendResult,
  ArchiveResult,
  BatchResult,
  EventInput,
  EventMessage,
  EventRecord,
  RemoveResult,
  ReplayResult,
  SessionEventType,
  SessionEventsApi,
  SessionEventsDb,
  SessionEventsPorts,
} from "./events/types";

const SESSION_EVENT_TYPES: readonly SessionEventType[] = [
  "turn/start", "user/message", "assistant/message", "tool/result", "turn/end", "summary",
  "session/truncate",
];

export function createSessionEvents(ports: SessionEventsPorts): SessionEventsApi {
  const rt = createEventRuntime(ports);
  const lock = createArchiveLock();
  const queries = createQueries(rt);
  const writer = createWriter(rt);
  const archive = createArchive(rt, lock, writer);
  const replayer = createReplay(rt, queries.readEvents);
  const maintenance = createMaintenance(rt, lock);

  function coldPort() {
    return {
      load: function (convId: string) { return queries.deriveLiveMessages(convId); },
      archive: function (convId: string, messages: unknown) {
        return archive.archiveMessages(convId, messages).then(function (res) {
          return { ok: res.ok, known: res.known, appended: res.appended, error: res.error };
        });
      },
      remove: function (convId: string) { return maintenance.removeConv(convId); },
      clearAll: function () { return maintenance.clearAll(); },
    };
  }

  return {
    v: 1,
    SESSION_EVENT_TYPES: SESSION_EVENT_TYPES,
    append: writer.append,
    appendBatch: writer.appendBatch,
    readEvents: queries.readEvents,
    deriveMessages: queries.deriveMessages,
    deriveLiveMessages: queries.deriveLiveMessages,
    replay: replayer.replay,
    appendSummary: writer.appendSummary,
    archiveMessages: archive.archiveMessages,
    archiveCompact: archive.archiveCompact,
    archivedIds: queries.archivedIds,
    truncate: writer.truncate,
    truncateToMessages: archive.truncateToMessages,
    search: queries.search,
    removeConv: maintenance.removeConv,
    clearAll: maintenance.clearAll,
    coldPort: coldPort,
  };
}
