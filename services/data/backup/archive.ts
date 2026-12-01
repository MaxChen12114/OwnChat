/**
 * Archive reading: ZIP entries in, a validated manifest and table set out.
 *
 * Everything the archive declares must agree with this build: an unknown format/version, a
 * missing required table, an undeclared table file, a row-count mismatch or a row with an unknown
 * column is a refusal — importing the rest would silently drop data. Warnings the ZIP reader
 * raises are carried to the receipt instead of swallowed.
 * @module services/data/backup/archive
 */

import type { DbRow } from "../../../core/db";
import { BACKUP_FORMAT, BACKUP_VERSION } from "../backup";
import type { BackupLimits, BackupProgressFn, BackupTableCounts, BackupZipEntryLike, BackupZipReadPort } from "./types";
import { MAX_ENTRIES, TABLES, specOf } from "./tables";
import type { BackupTableSpec } from "./tables";
import { validateRow } from "./dump";
import { backupError, codeOf, emitProgress, errText, isPlainObject, numOf, recOf, strOf } from "./values";

/** UTF-8 encode without depending on a text encoder being injected as a port. */
export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function parseJson(bytes: Uint8Array | null, label: string): unknown {
  if (!bytes) throw backupError("BAD_ENTRY", label + " 没有数据（不支持的压缩方法或无内容）");
  let text: string;
  try {
    text = decodeUtf8(bytes);
  } catch (e) {
    throw backupError("BAD_JSON", label + " 不是合法的 UTF-8 文本");
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw backupError("BAD_JSON", label + " 不是合法 JSON：" + errText(e));
  }
}

export interface ParsedArchive {
  manifest: {
    format: string;
    version: number;
    createdAt: string;
    tables: BackupTableCounts;
  };
  /** Declared tables in TABLES order (insert order), already validated. */
  tables: Array<{ spec: BackupTableSpec; rows: DbRow[] }>;
  warnings: string[];
}

export async function parseArchive(
  zip: BackupZipReadPort,
  bytes: unknown,
  limits: BackupLimits,
  onProgress: BackupProgressFn | undefined,
): Promise<ParsedArchive> {
  let result: { entries: BackupZipEntryLike[]; warnings?: unknown[] };
  try {
    result = await zip.readZip(bytes, {
      maxEntries: MAX_ENTRIES,
      maxSingle: limits.maxTableBytes,
      maxTotal: Math.min(0xffffffff, limits.maxTableBytes * TABLES.length),
      maxRatio: 100000,
    });
  } catch (e) {
    const code = codeOf(e);
    if (code === "ENTRY_TOO_LARGE" || code === "TOTAL_TOO_LARGE") {
      throw backupError("TABLE_TOO_LARGE", "备份内有表超过 " + limits.maxTableBytes + " 字节，已拒绝（不做截断）：" + errText(e));
    }
    throw backupError("BAD_ZIP", "读取备份 ZIP 失败：" + errText(e));
  }
  const entries = Array.isArray(result.entries) ? result.entries : [];
  // Null-prototype name maps: entry names and conv ids come from the archive, and `__proto__`
  // must stay an ordinary key (never this object's prototype).
  const byName: Record<string, BackupZipEntryLike> = Object.create(null);
  for (let i = 0; i < entries.length; i++) byName[entries[i].name] = entries[i];

  const manifestEntry = byName["manifest.json"];
  if (!manifestEntry) throw backupError("MANIFEST_MISSING", "备份里没有 manifest.json，不是 OwnChat 备份");
  const rawManifest = parseJson(manifestEntry.data, "manifest.json");
  if (!isPlainObject(rawManifest)) throw backupError("BAD_MANIFEST", "manifest.json 不是对象");

  const format = strOf(rawManifest["format"]);
  if (format !== BACKUP_FORMAT) {
    throw backupError("UNSUPPORTED_FORMAT", "这不是 OwnChat 备份（format=" + (format || "空") + "）");
  }
  const version = numOf(rawManifest["version"], 0);
  if (version !== BACKUP_VERSION) {
    throw backupError(
      "UNSUPPORTED_VERSION",
      "备份格式版本 " + version + " 不受支持（本版本只认 " + BACKUP_VERSION + "）；请升级后再导入。",
    );
  }
  const manifestTables = recOf(rawManifest["tables"]);
  const declaredNames = Object.keys(manifestTables);
  if (!declaredNames.length) throw backupError("BAD_MANIFEST", "manifest.json 的 tables 为空");

  const declared: Record<string, number> = {};
  for (let i = 0; i < declaredNames.length; i++) {
    const name = declaredNames[i];
    const spec = specOf(name);
    if (!spec) {
      throw backupError("UNKNOWN_TABLE", "备份包含本版本不认识的表 " + name + "，导入会丢数据；已拒绝。");
    }
    const count = numOf(manifestTables[name], -1);
    if (count < 0) throw backupError("BAD_MANIFEST", "manifest 里表 " + name + " 的行数无效");
    if (count > limits.maxTableRows) {
      throw backupError(
        "TABLE_TOO_MANY_ROWS",
        "备份里表 " + name + " 有 " + count + " 行，超过 " + limits.maxTableRows + " 行上限，已拒绝（不做截断）。",
      );
    }
    declared[name] = count;
  }
  for (let i = 0; i < TABLES.length; i++) {
    const spec = TABLES[i];
    if (spec.optional) continue;
    if (!Object.prototype.hasOwnProperty.call(declared, spec.name)) {
      throw backupError("MISSING_TABLE", "备份缺少表 " + spec.name + "，不是完整的备份");
    }
  }

  // Any table file the manifest did not declare is a schema mismatch, not something to ignore:
  // importing the rest would silently drop it.
  for (let i = 0; i < entries.length; i++) {
    const name = entries[i].name;
    if (name.indexOf("tables/") !== 0 || name.slice(-5) !== ".json") continue;
    const table = name.slice("tables/".length, -5);
    if (!Object.prototype.hasOwnProperty.call(declared, table)) {
      throw backupError("UNDECLARED_TABLE", "备份里有未在 manifest 声明的表文件 " + name + "；已拒绝以免静默丢数据。");
    }
  }

  const warnings: string[] = [];
  const archiveWarnings = Array.isArray(result.warnings) ? result.warnings : [];
  for (let i = 0; i < archiveWarnings.length; i++) {
    const w = recOf(archiveWarnings[i]);
    warnings.push("ZIP 警告 " + strOf(w["code"]) + (w["name"] ? "：" + strOf(w["name"]) : ""));
  }

  const tables: Array<{ spec: BackupTableSpec; rows: DbRow[] }> = [];
  let validated = 0;
  for (let i = 0; i < TABLES.length; i++) {
    const spec = TABLES[i];
    if (!Object.prototype.hasOwnProperty.call(declared, spec.name)) continue;
    const entry = byName["tables/" + spec.name + ".json"];
    if (!entry) throw backupError("MISSING_TABLE", "备份缺少表文件 tables/" + spec.name + ".json");
    if (entry.size > limits.maxTableBytes) {
      throw backupError("TABLE_TOO_LARGE", "表 " + spec.name + " 的解压大小超过 " + limits.maxTableBytes + " 字节，已拒绝。");
    }
    const parsed = parseJson(entry.data, "tables/" + spec.name + ".json");
    if (!Array.isArray(parsed)) throw backupError("BAD_JSON", "表 " + spec.name + " 的文件不是数组");
    if (parsed.length !== declared[spec.name]) {
      throw backupError(
        "COUNT_MISMATCH",
        "表 " + spec.name + " 实际 " + parsed.length + " 行，manifest 声明 " + declared[spec.name] + " 行",
      );
    }
    const rows: DbRow[] = [];
    for (let k = 0; k < parsed.length; k++) {
      validateRow(spec, parsed[k], k);
      rows.push(recOf(parsed[k]));
    }
    tables.push({ spec: spec, rows: rows });
    validated++;
    emitProgress(onProgress, { phase: "validate", table: spec.name, done: validated, total: declaredNames.length });
  }
  return {
    manifest: {
      format: format,
      version: version,
      createdAt: strOf(rawManifest["createdAt"]),
      tables: declared,
    },
    tables: tables,
    warnings: warnings,
  };
}
