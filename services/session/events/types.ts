/**
 * The session-events declaration surface: the seven event types, the row shape, the DbPort subset
 * and the published API.
 *
 * Host re-exports these so `services/session/store.ts`, the chat deps and the window declarations
 * keep importing from `services/session/events`. They are types only — erasing them leaves the
 * emitted classic artifact exactly as before.
 * @module services/session/events/types
 */

/**
 * The seven event types. A new one needs a projection rule and a test: six of them carry the
 * transcript, `session/truncate` carries the rollback boundary.
 */
export type SessionEventType =
  | "turn/start"
  | "user/message"
  | "assistant/message"
  | "tool/result"
  | "turn/end"
  | "summary"
  | "session/truncate";

/** A message as the session array carries it; values stay opaque here except `role`/`id`. */
export type EventMessage = Record<string, unknown>;

/** One event row, as read back. */
export interface EventRecord {
  id: string;
  convId: string;
  seq: number;
  type: SessionEventType;
  payload: Record<string, unknown>;
  ts: number;
}

/** The DbPort subset this service uses; the real port satisfies it structurally. */
export interface SessionEventsDb {
  exec(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  transaction<T>(fn: (tx: { exec(sql: string, params?: unknown[]): void }) => Promise<T> | T): Promise<T>;
  search(surface: "messages", scope: { conv?: string }, q: string, limit?: number): Promise<Record<string, unknown>[]>;
}

export interface SessionEventsPorts {
  /** Late lookup: the facade may not have selected an adapter when this script loads. */
  db(): SessionEventsDb;
  now?(): number;
}

export interface AppendOptions {
  /** Explicit seq (migration/import). Omit to allocate `MAX(seq)+1`. */
  seq?: number;
  ts?: number;
}

export interface AppendResult {
  ok: boolean;
  seq?: number;
  id?: string;
  error?: string;
}

export interface EventInput {
  type: string;
  payload: Record<string, unknown>;
  seq?: number;
  ts?: number;
}

export interface BatchResult {
  ok: boolean;
  seqs?: Array<{ id: string; seq: number }>;
  appended?: number;
  error?: string;
}

export interface ArchiveResult {
  ok: boolean;
  appended?: number;
  /** Every input message id now present in the projection (existing + just appended). */
  known?: string[];
  seqs?: Array<{ id: string; seq: number }>;
  fromSeq?: number;
  toSeq?: number;
  summarySeq?: number;
  error?: string;
}

export interface ReplayResult {
  ok: boolean;
  messages?: number;
  repaired?: number;
  lastSeq?: number;
  error?: string;
}

export interface RemoveResult {
  ok: boolean;
  error?: string;
}

export interface SessionEventsApi {
  v: 1;
  SESSION_EVENT_TYPES: readonly SessionEventType[];
  append(convId: string, type: string, payload?: Record<string, unknown>, opts?: AppendOptions): Promise<AppendResult>;
  appendBatch(convId: string, items: EventInput[]): Promise<BatchResult>;
  readEvents(convId: string): Promise<EventRecord[]>;
  deriveMessages(convId: string): Promise<EventMessage[]>;
  deriveLiveMessages(convId: string): Promise<EventMessage[]>;
  replay(convId: string): Promise<ReplayResult>;
  appendSummary(convId: string, text: string, from: unknown, to: unknown, dropped?: unknown): Promise<AppendResult>;
  archiveMessages(convId: string, messages: unknown): Promise<ArchiveResult>;
  archiveCompact(convId: string, messages: unknown, summaryText: unknown): Promise<ArchiveResult>;
  archivedIds(convId: string): Promise<string[]>;
  /**
   * Roll the transcript back to `toSeq` (messages with a higher seq stop being live and leave the
   * search projection in the same transaction). The latest truncate event governs; a later append
   * is unaffected because it gets a higher seq.
   */
  truncate(convId: string, toSeq: unknown, reason?: unknown): Promise<AppendResult>;
  /**
   * The checkpoint-restore entry: derive the boundary from the kept messages themselves so callers
   * never have to know seqs. Messages the projection never saw (still in the hot window) contribute
   * nothing; an all-hot kept set truncates to 0, which is a no-op when nothing was archived.
   */
  truncateToMessages(convId: string, messages: unknown, reason?: unknown): Promise<AppendResult>;
  search(convId: string, q: string, limit?: number): Promise<Record<string, unknown>[]>;
  removeConv(convId: string): Promise<RemoveResult>;
  clearAll(): Promise<RemoveResult>;
  /** Adapter for services/session/store.ts (cold projection + archive queue). */
  coldPort(): {
    load(convId: string): Promise<EventMessage[]>;
    archive(convId: string, messages: unknown): Promise<{ ok: boolean; known?: string[]; appended?: number; error?: string }>;
    remove(convId: string): Promise<unknown>;
    clearAll(): Promise<unknown>;
  };
}
