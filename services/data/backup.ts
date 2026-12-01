/**
 * ZIP backup and restore over the unified SQLite store.
 *
 * The contract in one paragraph: export dumps every owned table into one ZIP, `session_events`
 * included; import replaces the local tables wholesale, then rebuilds the `messages` / `summaries`
 * projections from the event truth with `sessionEventsSvc.replay()` — the backup's own projection
 * files are never trusted as the answer. An import that fails anywhere restores an in-memory copy
 * of the pre-import rows, so a rejected archive leaves the device exactly as it was.
 *
 * Why full replacement and not a merge: two event logs cannot be merged without deciding whose
 * seq space wins, and a silent merge is how duplicate conversations appear. The user chose "restore
 * this backup"; the honest behaviour is to make the device equal the backup, and to say so before
 * starting (the card asks for confirmation).
 *
 * Transaction shape: `DbPort.transaction` is collect-then-commit (D1 has no interactive
 * transactions), and one request is capped at 200 statements. A whole database therefore cannot be
 * one atomic statement batch; the import uses bounded multi-row inserts per transaction and keeps an
 * in-memory undo image. A crash *between* those transactions can leave a partial database — the
 * archive is still on disk and a re-import is idempotent, which is the documented recovery path.
 *
 * Not included on purpose: API keys, `cfw_*` settings (localStorage, never touched) and sync
 * cursors. `native_kv` is opt-in and even then secret-looking namespaces are filtered out.
 *
 * Gates are refusals, not truncation: a table over 500 000 rows or a 200 MB table file stops the
 * operation with a message; silently dropping half a backup would be worse than failing.
 *
 * Boundary: no DOM, no localStorage, no fetch. Storage arrives as `DbPort`, ZIP as the two core
 * readers/writers, replay as the session-events service, user-visible refusals as the `alert` port.
 *
 * The engine phases live one directory down (services/data/backup/): tables.ts owns the table list
 * and SQL spellings, values.ts the untrusted-JSON bridges, dump.ts the paged read/bounded write,
 * archive.ts the ZIP/manifest validation, export.ts and import.ts the two operations. The save
 * exit, the settings card and the facade wrappers are also there; this host only assembles the
 * service and keeps the four exported names the artifact has always bridged.
 * @module services/data/backup
 */

import type { BackupApi, BackupPorts } from "./backup/types";
import { createExporter } from "./backup/export";
import { createImporter } from "./backup/import";
import { createBackupRuntime } from "./backup/values";
import { createBackupProduct } from "./backup/product";
import { resolveBackupDeps } from "./backup/deps";
import type { BackupProduct } from "./backup/product";

export type {
  BackupApi,
  BackupExportFail,
  BackupExportOk,
  BackupExportOptions,
  BackupExportResult,
  BackupImportFail,
  BackupImportOk,
  BackupImportOptions,
  BackupImportResult,
  BackupLimits,
  BackupPhase,
  BackupPorts,
  BackupProgress,
  BackupProgressFn,
  BackupSessionEventsPort,
  BackupSnapshotFail,
  BackupSnapshotOk,
  BackupSnapshotResult,
  BackupTableCounts,
  BackupZipEntryLike,
  BackupZipReadPort,
  BackupZipWritePort,
} from "./backup/types";

/** The archive format tag written into `manifest.json`. */
export const BACKUP_FORMAT = "ownchat-backup";
/** Schema version of the archive's own layout (not the SQLite migration number). */
export const BACKUP_VERSION = 1;

/** `ownchat-backup-YYYY-MM-DD.zip` in local time; the same day twice just overwrites. */
export function backupFilename(nowMs: number): string {
  const d = new Date(nowMs);
  const year = Number.isFinite(d.getFullYear()) ? d.getFullYear() : 1970;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return "ownchat-backup-" + year + "-" + mm + "-" + dd + ".zip";
}

/** Build the service. One instance per page; the wiring publishes it as `window.backupSvc`. */
export function createBackupService(ports: BackupPorts): BackupApi {
  if (!ports || typeof ports.db !== "function") throw new Error("backup: db 端口是必需的");
  const rt = createBackupRuntime(ports);
  const exporter = createExporter(rt, ports);
  const importer = createImporter(rt, ports);
  return { v: 1, exportAll: exporter.exportAll, importAll: importer.importAll, snapshot: exporter.snapshot };
}

/**
 * Assemble the backup product over the browser globals (services/data/backup/*.ts).
 *
 * The engine above stays DOM-free; the binary save exit, the programmatic facade and the settings
 * card are typed factories one directory down, and deps.ts is the one file that reads `dbSvc`,
 * `tauriSvc`, `feedbackSvc`, the slot registry, `document` and `localStorage`. The adapter
 * (tooling/l0/wiring/backup.js) publishes the result as the frozen `backupSvc` and `backupCard`.
 * @returns The frozen facade and the settings card.
 */
function initBackup(): BackupProduct {
  return createBackupProduct(resolveBackupDeps());
}
