/**
 * Import: replace the local tables with the archive, then rebuild the projection from events.
 *
 * Full replacement, not a merge: two event logs cannot be merged without deciding whose seq space
 * wins. Before touching anything the service snapshots the rows it will replace; a failure
 * anywhere restores that image, so a rejected archive leaves the device as it was. The backup's
 * own `messages` / `summaries` files are only kept for conversations with no event truth (legacy
 * rows written before the event log existed) — everything else is rebuilt by
 * `sessionEventsSvc.replay()`.
 * @module services/data/backup/import
 */

import type { DbPort, DbRow } from "../../../core/db";
import type {
  BackupImportOptions,
  BackupImportResult,
  BackupPorts,
  BackupProgressFn,
} from "./types";
import type { BackupLimits } from "./types";
import { TABLES } from "./tables";
import type { BackupTableSpec } from "./tables";
import { parseArchive } from "./archive";
import type { ParsedArchive } from "./archive";
import { clearTables, countRows, dumpTable, insertRows } from "./dump";
import type { BackupRuntime } from "./values";
import {
  backupError,
  codeOf,
  emitProgress,
  errText,
  mergeLimits,
  numOf,
  progressOf,
  recOf,
  strOf,
} from "./values";

export interface BackupImporter {
  importAll(options?: BackupImportOptions): Promise<BackupImportResult>;
}

export function createImporter(rt: BackupRuntime, ports: BackupPorts): BackupImporter {
  /** Undo image: encoded rows of every table the import will touch. */
  async function snapshotTables(
    port: DbPort,
    specs: readonly BackupTableSpec[],
    limits: BackupLimits,
    onProgress: BackupProgressFn | undefined,
  ): Promise<Record<string, DbRow[]>> {
    const out: Record<string, DbRow[]> = {};
    let done = 0;
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const count = await countRows(port, spec.name);
      if (count > limits.maxTableRows) {
        throw backupError(
          "UNDO_TOO_LARGE",
          "本机表 " + spec.name + " 有 " + count + " 行，超过回滚快照上限 " + limits.maxTableRows +
          "；为避免导入失败后无法恢复，本次导入已拒绝。",
        );
      }
      out[spec.name] = await dumpTable(port, spec, limits, onProgress, "snapshot");
      done++;
      emitProgress(onProgress, { phase: "snapshot", table: spec.name, done: done, total: specs.length });
    }
    return out;
  }

  async function restore(
    port: DbPort,
    undo: Record<string, DbRow[]>,
    specs: readonly BackupTableSpec[],
    onProgress: BackupProgressFn | undefined,
  ): Promise<void> {
    emitProgress(onProgress, { phase: "rollback", done: 0, total: specs.length });
    await clearTables(port, specs);
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const rows = undo[spec.name] || [];
      await insertRows(port, spec, rows, onProgress, "rollback");
      emitProgress(onProgress, { phase: "rollback", table: spec.name, done: i + 1, total: specs.length });
    }
  }

  async function importAll(options?: BackupImportOptions): Promise<BackupImportResult> {
    const opts = recOf(options);
    const limits = mergeLimits(opts["limits"]);
    const onProgress = progressOf(opts["onProgress"]);
    const bytes = opts["bytes"];

    let archive: ParsedArchive;
    try {
      const zip = await ports.zipRead();
      emitProgress(onProgress, { phase: "read" });
      archive = await parseArchive(zip, bytes, limits, onProgress);
    } catch (e) {
      return { ok: false, code: codeOf(e), error: errText(e), rolledBack: false };
    }

    const port = ports.db();
    const events = ports.sessionEvents();
    if (!events || typeof events.replay !== "function") {
      const error = "事件服务（sessionEventsSvc）未就绪：没有它就无法从事件真源重建消息投影，导入已拒绝。";
      rt.notify(error, "error");
      return { ok: false, code: "EVENTS_UNAVAILABLE", error: error, rolledBack: true };
    }

    const declared: Record<string, 1> = {};
    for (let i = 0; i < archive.tables.length; i++) declared[archive.tables[i].spec.name] = 1;
    const touched: BackupTableSpec[] = [];
    for (let i = 0; i < TABLES.length; i++) {
      const spec = TABLES[i];
      if (spec.optional && !Object.prototype.hasOwnProperty.call(declared, spec.name)) continue;
      touched.push(spec);
    }

    let undo: Record<string, DbRow[]>;
    try {
      undo = await snapshotTables(port, touched, limits, onProgress);
    } catch (e) {
      return { ok: false, code: codeOf(e), error: errText(e), rolledBack: true };
    }

    try {
      // Event-backed conversations: every conv id present in the imported event log.
      const eventRows = archive.tables.find(function (t) { return t.spec.name === "session_events"; });
      const eventConvs: Record<string, 1> = Object.create(null);
      let rows = 0;
      if (eventRows) {
        rows += eventRows.rows.length;
        for (let i = 0; i < eventRows.rows.length; i++) {
          const conv = strOf(eventRows.rows[i]["conv_id"]);
          if (conv) eventConvs[conv] = 1;
        }
      }
      for (let i = 0; i < archive.tables.length; i++) {
        if (archive.tables[i].spec.name !== "session_events") rows += archive.tables[i].rows.length;
      }

      emitProgress(onProgress, { phase: "clear", done: 0, total: touched.length });
      await clearTables(port, touched);

      const legacyConvs: Record<string, 1> = Object.create(null);
      let legacyMessages = 0;
      let doneTables = 0;
      for (let i = 0; i < archive.tables.length; i++) {
        const item = archive.tables[i];
        const spec = item.spec;
        let tableRows: readonly Record<string, unknown>[] = item.rows;
        if (spec.projection) {
          // Do not trust the archive's projection: keep only rows whose conversation has no event
          // truth at all (legacy rows the log never saw). Everything else is rebuilt below.
          const kept: DbRow[] = [];
          for (let k = 0; k < tableRows.length; k++) {
            const conv = strOf(tableRows[k]["conv_id"]);
            if (conv && Object.prototype.hasOwnProperty.call(eventConvs, conv)) continue;
            kept.push(tableRows[k]);
            if (spec.name === "messages") legacyMessages++;
            if (conv) legacyConvs[conv] = 1;
          }
          tableRows = kept;
        }
        await insertRows(port, spec, tableRows, onProgress, "insert");
        doneTables++;
        emitProgress(onProgress, { phase: "insert", table: spec.name, done: doneTables, total: archive.tables.length });
      }

      const convs: string[] = Object.keys(eventConvs).sort();
      let rebuiltMessages = 0;
      let repaired = 0;
      for (let i = 0; i < convs.length; i++) {
        const out = await events.replay(convs[i]);
        if (!out || out.ok !== true) {
          throw backupError(
            "REBUILD_FAILED",
            "会话 " + convs[i] + " 的投影重建失败：" + (out && out.error ? out.error : "replay 未返回 ok"),
          );
        }
        rebuiltMessages += numOf(out.messages, 0);
        repaired += numOf(out.repaired, 0);
        emitProgress(onProgress, { phase: "rebuild", table: "messages", done: i + 1, total: convs.length });
      }

      const warnings = archive.warnings.slice();
      const legacyConvCount = Object.keys(legacyConvs).length;
      if (legacyConvCount > 0) {
        warnings.push(
          "有 " + legacyConvCount + " 个会话只有消息投影、没有事件真源（旧格式数据），已按备份里的投影保留。",
        );
      }
      emitProgress(onProgress, { phase: "done", done: rows, total: rows });
      return {
        ok: true,
        createdAt: archive.manifest.createdAt,
        tables: archive.manifest.tables,
        rows: rows,
        rebuilt: { conversations: convs.length, messages: rebuiltMessages, repaired: repaired },
        legacy: { conversations: legacyConvCount, messages: legacyMessages },
        warnings: warnings,
      };
    } catch (e) {
      const original = codeOf(e) + "：" + errText(e);
      try {
        await restore(port, undo, touched, onProgress);
      } catch (restoreError) {
        const error = original + "；回滚也失败：" + errText(restoreError) + "（本机数据可能不完整，请重新导入备份）";
        rt.notify(error, "error");
        return { ok: false, code: "ROLLBACK_FAILED", error: error, rolledBack: false };
      }
      const error = original + "；已回滚到导入前的数据。";
      rt.notify(error, "error");
      return { ok: false, code: codeOf(e), error: error, rolledBack: true };
    }
  }

  return { importAll: importAll };
}
