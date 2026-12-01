/**
 * The backup product's programmatic facade: export saves the archive, import clears the stale hot
 * cache, snapshot reports table sizes.
 *
 * The service (services/data/backup.ts) stays DOM-free and returns the archive bytes; this module
 * owns the two platform exits — a Tauri `export_binary_file` command or a Blob download — and the
 * one cache side effect an import needs. Everything platform-shaped arrives through
 * {@link BackupDeps}, so the same code runs in the browser, the desktop shell and the vm harness
 * that only exercises `createBackupService`.
 * @module services/data/backup/facade
 */
import type {
  BackupApi,
  BackupExportOptions,
  BackupExportResult,
  BackupImportOptions,
  BackupImportResult,
  BackupSnapshotResult,
} from "../backup";
import type { BackupDeps } from "./deps";

/** One successfully saved archive: the receipt a programmatic caller gets. */
export interface BackupExportSaved {
  ok: true;
  filename: string;
  path: string;
  mode: string;
  size: number;
  createdAt: string;
  tables: Record<string, number>;
  rows: number;
  nativeKv: boolean;
  warnings: string[];
}

/** A refused save (cancelled or failed): the service result already carries the reason. */
export interface BackupExportRefused {
  ok: false;
  code: string;
  error: string;
  cancelled?: boolean;
}

export type BackupExportReceipt = BackupExportSaved | BackupExportRefused;

/** The three members published as `window.backupSvc`. */
export interface BackupFacade {
  exportAll(options?: BackupExportOptions): Promise<BackupExportReceipt>;
  importAll(options?: BackupImportOptions): Promise<BackupImportResult>;
  snapshot(): Promise<BackupSnapshotResult>;
}

/** The save target the binary exit produces. */
interface SavedBinary {
  mode: string;
  path: string;
  cancelled: boolean;
}

/**
 * Build the facade over the service and one dependency object.
 * @param service - the ZIP export/import engine.
 * @param deps - platform ports resolved by the adapter.
 * @returns The programmatic surface.
 */
export function createBackupFacade(service: BackupApi, deps: BackupDeps): BackupFacade {
  /** Catalog access (see tooling/l0/wiring/i18n.js); a missing engine shows the key. */
  function T(key: string, params?: Record<string, unknown>): string {
    try {
      const i18n = deps.i18n();
      return i18n ? i18n.t(key, params) : key;
    } catch (e) {
      return key;
    }
  }

  function errText(e: unknown): string {
    if (e && typeof e === "object" && "message" in e && e.message) return String(e.message);
    return String(e);
  }

  /** Tauri writes through its own command; the browser clicks a download anchor. */
  function bytesToBase64(bytes: Uint8Array): string {
    const fromWire = deps.dbWireBase64(bytes);
    if (fromWire !== null) return fromWire;
    let out = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
    }
    return deps.btoa(out);
  }

  function saveBinary(name: string, bytes: Uint8Array): Promise<SavedBinary> {
    const invoke = deps.tauriInvoke();
    if (invoke) {
      return Promise.resolve(invoke("export_binary_file", {
        suggestedName: name,
        base64Data: bytesToBase64(bytes),
      })).then(function (path) {
        if (path) return { mode: "tauri", path: String(path), cancelled: false };
        return { mode: "tauri", path: "", cancelled: true };
      });
    }
    return new Promise(function (resolve, reject) {
      try {
        const blob = deps.createBlob(bytes);
        const url = deps.createObjectURL(blob);
        const doc = deps.dom.doc();
        if (!doc) throw new Error("当前环境没有 document，无法下载备份文件");
        const a = doc.createElement("a");
        a.href = url;
        a.download = name;
        a.rel = "noopener";
        a.style.position = "fixed";
        a.style.left = "-9999px";
        a.style.top = "-9999px";
        const body = deps.dom.body();
        if (body) body.appendChild(a);
        deps.clickAnchor(a);
        // The anchor and the object URL must outlive the click on a slow machine (save-file.js uses
        // the same 4 s schedule and learned this the hard way).
        deps.setTimeout(function () {
          try {
            if (a.parentNode) a.parentNode.removeChild(a);
          } catch (e) {
            // already detached
          }
          deps.revokeObjectURL(url);
        }, 4000);
        resolve({ mode: "browser", path: name, cancelled: false });
      } catch (e) {
        reject(e);
      }
    });
  }

  /** Hot-window keys only (services/session/store.ts owns their names). Never settings or keys. */
  const LS_CHAT_CACHE_KEYS = [
    "cfw_chat_session_v1",
    "cfw_chat_slot_meta_v1",
    "cfw_chat_tomb_v1",
    "cfw_chat_cold_pending_v1",
    "cfw_chat_archived_v1",
  ];

  function clearLocalChatCache(): void {
    for (let i = 0; i < LS_CHAT_CACHE_KEYS.length; i++) deps.storageRemove(LS_CHAT_CACHE_KEYS[i]);
  }

  function exportAll(options?: BackupExportOptions): Promise<BackupExportReceipt> {
    return Promise.resolve(service.exportAll(options)).then(function (result: BackupExportResult): Promise<BackupExportReceipt> | BackupExportReceipt {
      if (!result) {
        return { ok: false, code: "EXPORT_FAILED", error: "导出失败" };
      }
      if (result.ok !== true) return result;
      return saveBinary(result.filename, result.archive).then(function (saved) {
        if (saved.cancelled) {
          return { ok: false, code: "SAVE_CANCELLED", error: T("settings.backup.status.saveCancelled"), cancelled: true };
        }
        return {
          ok: true,
          filename: result.filename,
          path: saved.path,
          mode: saved.mode,
          size: result.size,
          createdAt: result.createdAt,
          tables: result.tables,
          rows: result.rows,
          nativeKv: result.nativeKv,
          warnings: result.warnings,
        };
      }, function (error: unknown): BackupExportRefused {
        return { ok: false, code: "SAVE_FAILED", error: T("settings.backup.status.saveFailed", { error: errText(error) }) };
      });
    }, function (error: unknown): BackupExportRefused {
      return { ok: false, code: "EXPORT_FAILED", error: errText(error) };
    });
  }

  function importAll(options?: BackupImportOptions): Promise<BackupImportResult> {
    return Promise.resolve(service.importAll(options)).then(function (result: BackupImportResult): BackupImportResult {
      // A successful import made the database equal the archive; the old hot window in localStorage
      // is now a stale overlay (hydrate() merges hot over cold by id). Drop it before the card
      // reloads, or the first page load after a restore would show pre-import tails and could
      // re-archive them as fresh events. Settings/conversation-list keys stay.
      if (result && result.ok === true) clearLocalChatCache();
      return result;
    }, function (error: unknown): BackupImportResult {
      return { ok: false, code: "IMPORT_FAILED", error: errText(error), rolledBack: false };
    });
  }

  function snapshot(): Promise<BackupSnapshotResult> {
    return Promise.resolve(service.snapshot());
  }

  return { exportAll: exportAll, importAll: importAll, snapshot: snapshot };
}
