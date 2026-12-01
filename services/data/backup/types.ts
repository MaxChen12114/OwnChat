/**
 * The backup engine's declaration surface: ports, limits, progress and result shapes.
 *
 * `services/data/backup/deps.ts`, `facade.ts`, `card.ts` and `product.ts` import these from
 * `../backup`; the host re-exports them so that path stays the one contract. Types only — the
 * emitted classic artifact is unchanged by this file.
 * @module services/data/backup/types
 */

import type { DbPort } from "../../../core/db";

/** Where an export/import currently is; the card renders it verbatim. */
export type BackupPhase =
  | "count"
  | "dump"
  | "write"
  | "read"
  | "validate"
  | "snapshot"
  | "clear"
  | "insert"
  | "rebuild"
  | "rollback"
  | "done";

export interface BackupProgress {
  phase: BackupPhase;
  table?: string;
  done?: number;
  total?: number;
}

export type BackupProgressFn = (progress: BackupProgress) => void;

/** One archive entry as auctioned by `lib/zip-read`; only what this service reads is declared. */
export interface BackupZipEntryLike {
  name: string;
  size: number;
  data: Uint8Array | null;
}

export interface BackupZipReadPort {
  readZip(input: unknown, opts?: unknown): Promise<{ entries: BackupZipEntryLike[]; warnings?: unknown[] }>;
}

export interface BackupZipWritePort {
  writeZip(entries: unknown, opts?: unknown): Promise<Uint8Array>;
}

/** The slice of `sessionEventsSvc` the rebuild needs. `replay` derives and rewrites in one go. */
export interface BackupSessionEventsPort {
  replay(convId: string): Promise<{ ok: boolean; messages?: number; repaired?: number; error?: string }>;
}

export interface BackupPorts {
  /** Late-bound: the facade may pick its adapter after this script loads. */
  db(): DbPort;
  zipRead(): BackupZipReadPort | Promise<BackupZipReadPort>;
  zipWrite(): BackupZipWritePort | Promise<BackupZipWritePort>;
  /** Late-bound event truth; missing means "cannot rebuild the projection" (import refuses). */
  sessionEvents(): BackupSessionEventsPort | null | undefined;
  /** Optional user-visible refusal channel (the card renders its own status too). */
  alert?(message: string, level?: string): void;
  now?(): number;
}

export interface BackupLimits {
  /** Per-table row cap. Above this the operation refuses; it never truncates. */
  maxTableRows: number;
  /** Per-table uncompressed JSON cap. */
  maxTableBytes: number;
}

export interface BackupExportOptions {
  /** Include `native_kv` rows whose namespace does not look secret. Default false. */
  includeNativeKv?: boolean;
  /** Free-form tag recorded in the manifest (e.g. "pre-merge"). */
  reason?: string;
  onProgress?: BackupProgressFn;
  /** Test/tuning override; production defaults below. */
  limits?: unknown;
}

export interface BackupImportOptions {
  /** ZIP bytes (`Uint8Array` / `ArrayBuffer`). */
  bytes?: unknown;
  onProgress?: BackupProgressFn;
  /** Test/tuning override; production defaults below. */
  limits?: unknown;
}

export interface BackupTableCounts {
  [table: string]: number;
}

export interface BackupExportOk {
  ok: true;
  filename: string;
  createdAt: string;
  /** The finished archive; the wiring saves it, the service never touches the DOM. */
  archive: Uint8Array;
  size: number;
  tables: BackupTableCounts;
  rows: number;
  nativeKv: boolean;
  warnings: string[];
}

export interface BackupExportFail {
  ok: false;
  code: string;
  error: string;
}

export type BackupExportResult = BackupExportOk | BackupExportFail;

export interface BackupImportOk {
  ok: true;
  createdAt: string;
  tables: BackupTableCounts;
  rows: number;
  rebuilt: { conversations: number; messages: number; repaired: number };
  legacy: { conversations: number; messages: number };
  warnings: string[];
}

export interface BackupImportFail {
  ok: false;
  code: string;
  error: string;
  /** True when the pre-import rows were restored; false only if the restore itself failed. */
  rolledBack: boolean;
}

export type BackupImportResult = BackupImportOk | BackupImportFail;

export interface BackupSnapshotOk {
  ok: true;
  tables: BackupTableCounts;
  rows: number;
  missing: string[];
}

export interface BackupSnapshotFail {
  ok: false;
  code: string;
  error: string;
}

export type BackupSnapshotResult = BackupSnapshotOk | BackupSnapshotFail;

export interface BackupApi {
  v: 1;
  exportAll(options?: BackupExportOptions): Promise<BackupExportResult>;
  importAll(options?: BackupImportOptions): Promise<BackupImportResult>;
  snapshot(): Promise<BackupSnapshotResult>;
}
