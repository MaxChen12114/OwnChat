/**
 * Table I/O: paged dumps, bounded inserts and the undo copy.
 *
 * Gates are refusals, not truncation: a table over the configured row cap or byte cap stops the
 * operation with a message; silently dropping half a backup would be worse than failing. Inserts
 * are grouped under D1's 100-binding cap, 4 MB per statement and 8 MB / 120 statements per
 * transaction — a single oversized row still goes out alone (the caps gate the *groups*, never
 * the row).
 * @module services/data/backup/dump
 */

import type { DbPort, DbRow } from "../../../core/db";
import type { BackupLimits, BackupProgressFn } from "./types";
import type { BackupTableSpec } from "./tables";
import {
  MAX_PARAMS,
  MAX_STATEMENTS_PER_TX,
  MAX_STATEMENT_BYTES,
  MAX_TX_BYTES,
  PAGE_ROWS,
  insertHead,
  selectList,
} from "./tables";
import { backupError, emitProgress, errText, isPlainObject, numOf, recOf } from "./values";

/** Separate emit products bridged on globalThis by the emitter; declared instead of imported. */
declare const dbWire: Pick<typeof import("../../../core/db"), "encodeRow" | "decodeRow">;

/** Rows of one table, encoded for JSON (`{__b64}` for bytes), paged and capped. */
export async function dumpTable(
  port: DbPort,
  spec: BackupTableSpec,
  limits: BackupLimits,
  onProgress: BackupProgressFn | undefined,
  phase: "dump" | "snapshot",
): Promise<DbRow[]> {
  const rows: DbRow[] = [];
  const sql =
    "SELECT " + selectList(spec) + " FROM " + spec.name +
    " ORDER BY " + spec.order.join(", ") +
    " LIMIT " + PAGE_ROWS + " OFFSET ?";
  for (let offset = 0; ; offset += PAGE_ROWS) {
    let page: DbRow[];
    try {
      const res = await port.exec(sql, [offset]);
      page = Array.isArray(res.rows) ? res.rows : [];
    } catch (e) {
      throw backupError("TABLE_UNREADABLE", "读取表 " + spec.name + " 失败：" + errText(e));
    }
    for (let i = 0; i < page.length; i++) rows.push(dbWire.encodeRow(page[i]));
    if (rows.length > limits.maxTableRows) {
      throw backupError(
        "TABLE_TOO_MANY_ROWS",
        "表 " + spec.name + " 超过 " + limits.maxTableRows + " 行，备份已拒绝（不做截断）。请先清理或分批导出。",
      );
    }
    emitProgress(onProgress, { phase: phase, table: spec.name, done: rows.length });
    if (page.length < PAGE_ROWS) break;
  }
  return rows;
}

export async function countRows(port: DbPort, table: string): Promise<number> {
  try {
    const res = await port.exec("SELECT COUNT(*) AS n FROM " + table, []);
    const row = recOf((res.rows || [])[0]);
    return numOf(row["n"], 0);
  } catch (e) {
    throw backupError("TABLE_UNREADABLE", "读取表 " + table + " 失败：" + errText(e));
  }
}

/** Validate one decoded JSON row against the table spec. Strict: unknown/missing keys are errors. */
export function validateRow(spec: BackupTableSpec, row: unknown, index: number): void {
  if (!isPlainObject(row)) {
    throw backupError("BAD_ROW", "表 " + spec.name + " 第 " + (index + 1) + " 行不是对象");
  }
  const keys = Object.keys(row);
  for (let i = 0; i < keys.length; i++) {
    if (spec.columns.indexOf(keys[i]) < 0) {
      throw backupError("BAD_ROW", "表 " + spec.name + " 第 " + (index + 1) + " 行含未知列 " + keys[i]);
    }
  }
  for (let c = 0; c < spec.columns.length; c++) {
    const col = spec.columns[c];
    if (!Object.prototype.hasOwnProperty.call(row, col)) {
      throw backupError("BAD_ROW", "表 " + spec.name + " 第 " + (index + 1) + " 行缺少列 " + col);
    }
    const value = row[col];
    if (value === null) continue;
    const blob = spec.blobs !== undefined && spec.blobs.indexOf(col) >= 0;
    if (blob) {
      const obj = recOf(value);
      if (!isPlainObject(value) || typeof obj["__b64"] !== "string" || Object.keys(obj).length !== 1) {
        throw backupError("BAD_ROW", "表 " + spec.name + " 第 " + (index + 1) + " 行的二进制列 " + col + " 不是 {__b64} 形态");
      }
      continue;
    }
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) continue;
    throw backupError("BAD_ROW", "表 " + spec.name + " 第 " + (index + 1) + " 行的列 " + col + " 不是标量");
  }
}

/** Values of one row in column order, decoded from the wire shape. */
export function rowParams(spec: BackupTableSpec, row: Record<string, unknown>): unknown[] {
  const decoded = dbWire.decodeRow(row);
  const out: unknown[] = [];
  for (let c = 0; c < spec.columns.length; c++) out.push(decoded[spec.columns[c]]);
  return out;
}

/** Conservative wire-size estimate for one row's bindings (UTF-8 ×3 per UTF-16 unit, base64 ×4/3). */
export function paramsBytes(params: readonly unknown[]): number {
  let total = 0;
  for (let i = 0; i < params.length; i++) {
    const value = params[i];
    if (typeof value === "string") total += value.length * 3 + 8;
    else if (value instanceof Uint8Array) total += Math.ceil((value.length * 4) / 3) + 16;
    else total += 24;
  }
  return total;
}

/**
 * Bounded multi-row inserts: ≤100 bindings per statement (D1's cap), ≤4 MB per statement and
 * ≤8 MB per transaction, ≤120 statements per transaction. A single oversized row still goes out
 * alone (the caps gate the *groups*, never the row) — the 500 000-row / 200 MB gates bound the
 * archive long before a row can be too large.
 */
export async function insertRows(
  port: DbPort,
  spec: BackupTableSpec,
  rows: readonly Record<string, unknown>[],
  onProgress: BackupProgressFn | undefined,
  phase: "insert" | "rollback",
): Promise<void> {
  if (!rows.length) return;
  const perRow = spec.columns.length;
  const maxRowsPerStmt = Math.max(1, Math.floor(MAX_PARAMS / perRow));
  const placeholders = "(" + new Array(perRow).fill("?").join(",") + ")";
  const head = insertHead(spec);
  let values: string[] = [];
  let params: unknown[] = [];
  let stmtBytes = 0;
  let statements: Array<{ sql: string; params: unknown[] }> = [];
  let txBytes = 0;
  let written = 0;

  async function flushStatements(): Promise<void> {
    if (!statements.length) return;
    const batch = statements;
    statements = [];
    txBytes = 0;
    try {
      await port.transaction(function (tx) {
        for (let i = 0; i < batch.length; i++) tx.exec(batch[i].sql, batch[i].params);
      });
    } catch (e) {
      throw backupError("WRITE_FAILED", "写入表 " + spec.name + " 失败（约第 " + written + " 行）：" + errText(e));
    }
  }

  async function flushStatement(): Promise<void> {
    if (!values.length) return;
    statements.push({ sql: head + values.join(","), params: params });
    values = [];
    params = [];
    stmtBytes = 0;
    if (statements.length >= MAX_STATEMENTS_PER_TX || txBytes >= MAX_TX_BYTES) await flushStatements();
  }

  for (let i = 0; i < rows.length; i++) {
    const p = rowParams(spec, rows[i]);
    const bytes = paramsBytes(p);
    if (values.length >= maxRowsPerStmt || (values.length > 0 && stmtBytes + bytes > MAX_STATEMENT_BYTES)) {
      await flushStatement();
    }
    values.push(placeholders);
    for (let k = 0; k < p.length; k++) params.push(p[k]);
    stmtBytes += bytes;
    txBytes += bytes;
    written = i + 1;
    if (written === rows.length || written % 5000 === 0) {
      emitProgress(onProgress, { phase: phase, table: spec.name, done: written, total: rows.length });
    }
  }
  await flushStatement();
  await flushStatements();
  emitProgress(onProgress, { phase: phase, table: spec.name, done: written, total: rows.length });
}

export async function clearTables(port: DbPort, specs: readonly BackupTableSpec[]): Promise<void> {
  await port.transaction(function (tx) {
    // Reverse order: children before parents (kb_chunks before kb_docs), the projection last.
    for (let i = specs.length - 1; i >= 0; i--) tx.exec("DELETE FROM " + specs[i].name, []);
  });
}
