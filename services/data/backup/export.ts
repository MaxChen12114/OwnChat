/**
 * Export: every owned table into one JSON-per-table ZIP, plus the manifest, plus the size report.
 *
 * The service never touches the DOM: it returns the finished archive bytes and the wiring saves
 * them. Gates refuse rather than truncate (a table over the row/byte cap stops the export), and
 * `native_kv` is opt-in with secret-looking namespaces and keys filtered out on the way.
 * @module services/data/backup/export
 */

import { BACKUP_FORMAT, BACKUP_VERSION, backupFilename } from "../backup";
import type {
  BackupExportFail,
  BackupExportOptions,
  BackupExportResult,
  BackupPorts,
  BackupSnapshotResult,
  BackupTableCounts,
} from "./types";
import { TABLES } from "./tables";
import { countRows, dumpTable } from "./dump";
import { utf8 } from "./archive";
import type { BackupRuntime } from "./values";
import {
  codeOf,
  emitProgress,
  errText,
  isSecretKv,
  mergeLimits,
  progressOf,
  recOf,
  strOf,
} from "./values";

export interface BackupExporter {
  exportAll(options?: BackupExportOptions): Promise<BackupExportResult>;
  snapshot(): Promise<BackupSnapshotResult>;
}

export function createExporter(rt: BackupRuntime, ports: BackupPorts): BackupExporter {
  function fail(code: string, error: string): BackupExportFail {
    rt.notify(error, "error");
    return { ok: false, code: code, error: error };
  }

  async function exportAll(options?: BackupExportOptions): Promise<BackupExportResult> {
    const opts = recOf(options);
    const limits = mergeLimits(opts["limits"]);
    const includeNativeKv = opts["includeNativeKv"] === true;
    const reason = strOf(opts["reason"]);
    const onProgress = progressOf(opts["onProgress"]);
    const nowMs = rt.now();
    const createdAt = new Date(nowMs).toISOString();
    try {
      const port = ports.db();
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      const counts: BackupTableCounts = {};
      const warnings: string[] = [];
      let totalRows = 0;

      for (let i = 0; i < TABLES.length; i++) {
        const spec = TABLES[i];
        if (spec.optional && !includeNativeKv) continue;
        const count = await countRows(port, spec.name);
        emitProgress(onProgress, { phase: "count", table: spec.name, done: 0, total: count });
        if (count > limits.maxTableRows) {
          return fail(
            "TABLE_TOO_MANY_ROWS",
            "表 " + spec.name + " 有 " + count + " 行，超过 " + limits.maxTableRows + " 行上限；备份已拒绝（不做截断）。",
          );
        }
        let rows = await dumpTable(port, spec, limits, onProgress, "dump");
        if (spec.name === "native_kv") {
          const kept = rows.filter(function (row) {
            return !isSecretKv(strOf(row["namespace"]), strOf(row["key"]));
          });
          if (kept.length !== rows.length) {
            warnings.push("native_kv 跳过 " + (rows.length - kept.length) + " 行疑似密钥/设置/同步游标的记录");
          }
          rows = kept;
        }
        const json = JSON.stringify(rows);
        const bytes = utf8(json);
        if (bytes.length > limits.maxTableBytes) {
          return fail(
            "TABLE_TOO_LARGE",
            "表 " + spec.name + " 序列化后 " + bytes.length + " 字节，超过 " + limits.maxTableBytes + " 字节上限；备份已拒绝。",
          );
        }
        entries.push({ name: "tables/" + spec.name + ".json", data: bytes });
        counts[spec.name] = rows.length;
        totalRows += rows.length;
        emitProgress(onProgress, { phase: "dump", table: spec.name, done: rows.length, total: rows.length });
      }

      const manifest = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        createdAt: createdAt,
        app: "OwnChat",
        reason: reason,
        nativeKv: includeNativeKv,
        tables: counts,
      };
      entries.unshift({ name: "manifest.json", data: utf8(JSON.stringify(manifest, null, 2)) });

      emitProgress(onProgress, { phase: "write", done: entries.length, total: entries.length });
      const writer = await ports.zipWrite();
      const archive = await writer.writeZip(entries, { deflate: true, date: nowMs });
      emitProgress(onProgress, { phase: "done", done: totalRows, total: totalRows });
      return {
        ok: true,
        filename: backupFilename(nowMs),
        createdAt: createdAt,
        archive: archive,
        size: archive.length,
        tables: counts,
        rows: totalRows,
        nativeKv: includeNativeKv,
        warnings: warnings,
      };
    } catch (e) {
      return fail(codeOf(e), errText(e));
    }
  }

  async function snapshot(): Promise<BackupSnapshotResult> {
    try {
      const port = ports.db();
      const counts: BackupTableCounts = {};
      const missing: string[] = [];
      let rows = 0;
      for (let i = 0; i < TABLES.length; i++) {
        const spec = TABLES[i];
        try {
          const count = await countRows(port, spec.name);
          counts[spec.name] = count;
          rows += count;
        } catch (e) {
          missing.push(spec.name);
          counts[spec.name] = 0;
        }
      }
      return { ok: true, tables: counts, rows: rows, missing: missing };
    } catch (e) {
      return { ok: false, code: codeOf(e), error: errText(e) };
    }
  }

  return { exportAll: exportAll, snapshot: snapshot };
}
