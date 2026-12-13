/**
 * The backup settings card: progress line, status line, export/import buttons and the native file
 * picker. One card in the「数据」category (账号 · 数据 · 同步).
 *
 * Every interpolation goes through the unified escaper (`esc`) and every status string through the
 * catalog (`T`), exactly like the classic wiring: catalog copy is app-controlled, but one uniform
 * path keeps the audit trivial. All platform calls arrive through {@link BackupDeps}, so this module
 * never touches `document`, `window` or `localStorage` directly.
 * @module services/data/backup/card
 */
import type { BackupProgress } from "../backup";
import type { BackupDeps } from "./deps";
import type { BackupFacade } from "./facade";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** The mount entry the settings panel calls. */
export interface BackupCard {
  mount(): void;
}

/**
 * Build the settings card over one dependency object and the facade it drives.
 * @param deps - platform ports resolved by the adapter.
 * @param facade - export/import/snapshot surface.
 * @returns The card product.
 */
export function createBackupCard(deps: BackupDeps, facade: BackupFacade): BackupCard {
  const g = deps;

  /** The one HTML escaper (lib/escape.ts); the card interpolations all route through it. */
  /** Catalog access; a missing engine shows the key instead of breaking the card. */
  function T(key: string, params?: Record<string, unknown>): string {
    try {
      const i18n = g.i18n();
      return i18n ? i18n.t(key, params) : key;
    } catch (e) {
      return key;
    }
  }

  /** Paint now when the catalog is ready, else once it lands. */
  function copyReady(fn: () => void): void {
    try {
      const i18n = g.i18n();
      if (i18n && typeof i18n.whenReady === "function") {
        i18n.whenReady(fn);
        return;
      }
    } catch (e) {
      // paint with whatever the engine has
    }
    fn();
  }

  function errText(e: unknown): string {
    if (e && typeof e === "object" && "message" in e && e.message) return String(e.message);
    return String(e);
  }

  let busy = false;

  function setText(id: string, text: string): void {
    const el = g.dom.byId(id);
    if (el) el.textContent = text;
  }

  function setBusy(value: boolean): void {
    busy = value;
    const exportBtn = g.dom.byId("backupExportBtn");
    const importBtn = g.dom.byId("backupImportBtn");
    if (exportBtn) exportBtn.disabled = value;
    if (importBtn) importBtn.disabled = value;
  }

  function progressText(p: BackupProgress | undefined): string {
    if (!p) return "";
    const table = p.table ? " " + p.table : "";
    const count = p.done == null ? "" : T("settings.backup.progress.counter", { done: p.done, total: p.total == null ? "" : p.total });
    switch (p.phase) {
      case "count":
        return T("settings.backup.progress.count", { table: table, count: count });
      case "dump":
        return T("settings.backup.progress.dump", { table: table, count: count });
      case "write":
        return T("settings.backup.progress.write");
      case "read":
        return T("settings.backup.progress.read");
      case "validate":
        return T("settings.backup.progress.validate", { table: table, count: count });
      case "snapshot":
        return T("settings.backup.progress.snapshot", { table: table, count: count });
      case "clear":
        return T("settings.backup.progress.clear");
      case "insert":
        return T("settings.backup.progress.insert", { table: table, count: count });
      case "rebuild":
        return T("settings.backup.progress.rebuild", { count: count });
      case "rollback":
        return T("settings.backup.progress.rollback", { table: table, count: count });
      default:
        return T("settings.backup.progress.done");
    }
  }

  function onProgress(p: BackupProgress): void {
    setText("backupProgress", progressText(p));
  }

  function refreshSummary(): Promise<void> {
    return facade.snapshot().then(function (s) {
      if (!s) {
        setText("backupStatus", T("settings.backup.status.summaryFailed", { error: T("common.unknownError") }));
        return;
      }
      if (s.ok !== true) {
        setText("backupStatus", T("settings.backup.status.summaryFailed", { error: s.error ? s.error : T("common.unknownError") }));
        return;
      }
      let tables = 0;
      for (const k in s.tables) {
        if (Object.prototype.hasOwnProperty.call(s.tables, k)) tables++;
      }
      setText("backupStatus", T("settings.backup.status.summary", { tables: tables, rows: s.rows }));
    }, function (error: unknown) {
      setText("backupStatus", T("settings.backup.status.summaryFailed", { error: errText(error) }));
    });
  }

  function confirmImport(): Promise<boolean> {
    const message = T("settings.backup.confirm.message");
    const byFeedback = g.feedbackConfirm({
      title: T("settings.backup.confirm.title"),
      message: message,
      okText: T("settings.backup.confirm.ok"),
      cancelText: T("settings.backup.confirm.cancel"),
      danger: true,
    });
    if (byFeedback) return byFeedback;
    try {
      return Promise.resolve(!!g.confirm(message));
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  function alertDialog(message: string): Promise<void> {
    const byFeedback = g.feedbackAlert({ title: T("settings.backup.dialogTitle"), message: message });
    if (byFeedback) return byFeedback;
    g.alert(message);
    return Promise.resolve();
  }

  function doExport(): void {
    if (busy) return;
    setBusy(true);
    setText("backupProgress", "");
    const nativeToggle = g.dom.byId("backupNativeKv");
    const includeNativeKv = !!(nativeToggle && nativeToggle.checked);
    facade.exportAll({ includeNativeKv: includeNativeKv, reason: "manual", onProgress: onProgress }).then(function (result) {
      setBusy(false);
      setText("backupProgress", "");
      if (!result) {
        setText("backupStatus", T("settings.backup.status.exportFailed", { error: T("common.unknownError") }));
        return;
      }
      if (result.ok !== true) {
        setText("backupStatus", T("settings.backup.status.exportFailed", { error: result.error ? result.error : T("common.unknownError") }));
        return;
      }
      let tableCount = 0;
      for (const k in result.tables) {
        if (Object.prototype.hasOwnProperty.call(result.tables, k)) tableCount++;
      }
      const mb = (result.size / (1024 * 1024)).toFixed(2);
      setText("backupStatus", T("settings.backup.status.exported", {
        tables: tableCount,
        rows: result.rows,
        size: mb,
        target: result.mode === "tauri" ? result.path : result.filename,
      }));
      if (result.warnings && result.warnings.length) {
        setText("backupStatus", T("settings.backup.status.exportedWarnings", {
          count: result.warnings.length,
          warnings: result.warnings.join("；"),
        }));
      }
      refreshSummary();
    }, function (error: unknown) {
      setBusy(false);
      setText("backupStatus", T("settings.backup.status.exportFailed", { error: errText(error) }));
    });
  }

  function doImport(bytes: Uint8Array, filename: string): void {
    confirmImport().then(function (ok) {
      if (!ok) return;
      if (busy) return;
      setBusy(true);
      setText("backupStatus", T("settings.backup.status.importing", { file: filename }));
      facade.importAll({ bytes: bytes, onProgress: onProgress }).then(function (result) {
        if (!result) {
          setBusy(false);
          setText("backupStatus", T("settings.backup.status.importFailed", { error: T("common.unknownError") }));
          alertDialog(T("settings.backup.status.importFailed", { error: T("common.unknownError") }));
          return;
        }
        if (result.ok !== true) {
          setBusy(false);
          let message = result.error ? result.error : T("common.unknownError");
          if (result.rolledBack === false && result.code === "ROLLBACK_FAILED") {
            message += "\n\n" + T("settings.backup.status.importIncomplete");
          }
          setText("backupStatus", T("settings.backup.status.importFailed", { error: message }));
          alertDialog(T("settings.backup.status.importFailed", { error: message }));
          return;
        }
        setText("backupStatus", T("settings.backup.status.imported", {
          rows: result.rows,
          conversations: result.rebuilt.conversations,
          messages: result.rebuilt.messages,
        }));
        g.toast(T("settings.backup.status.importDone"), "ok");
        g.setTimeout(function () {
          g.reload();
        }, 900);
      }, function (error: unknown) {
        setBusy(false);
        setText("backupStatus", T("settings.backup.status.importFailed", { error: errText(error) }));
        alertDialog(T("settings.backup.status.importFailed", { error: errText(error) }));
      });
    });
  }

  function mountCard(): void {
    copyReady(mountCardNow);
  }

  function mountCardNow(): void {
    const slot = g.slotPick("setAccountSlot");
    if (slot) g.slotClaim("dataBackupCard", "setAccountSlot");
    if (!slot || g.dom.byId("dataBackupCard")) return;

    const doc = g.dom.doc();
    if (!doc) return;
    const card = doc.createElement("div");
    card.className = "card";
    card.id = "dataBackupCard";
    domSvc.setHtml(
      card,
      domSvc.html`<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7.5h15v12h-15z"/><path d="M8 7.5V5.5h8v2"/><path d="M12 10.5v5.5"/><path d="M9.5 13.5l2.5 2.5 2.5-2.5"/></svg>${T('settings.backup.card.title')}</h4><p>${T('settings.backup.card.intro')}</p><div class="rowline"><div class="toggle"><input type="checkbox" id="backupNativeKv"><label for="backupNativeKv">${T('settings.backup.card.includeKv')}</label></div></div><div class="btn-row"><button class="smallbtn" id="backupExportBtn" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15.5V5"/><path d="M8 8.5L12 4.5l4 4"/><path d="M5 14.5v3.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-3.5"/></svg>${T('settings.backup.card.export')}</button><button class="smallbtn danger" id="backupImportBtn" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.5V15"/><path d="M8 11l4 4 4-4"/><path d="M5 14.5v3.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-3.5"/></svg>${T('settings.backup.card.import')}</button><input type="file" id="backupImportFile" accept=".zip,application/zip" style="display:none"></div><div id="backupStatus" style="font-size:11px;color:var(--muted);margin-top:8px;">${T('settings.backup.card.reading')}</div><div id="backupProgress" style="font-size:11px;color:var(--muted);margin-top:4px;"></div><div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>${T('settings.backup.card.tip')}</span></div>`,
    );
    slot.appendChild(card);

    const exportBtn = g.dom.byId("backupExportBtn");
    const importBtn = g.dom.byId("backupImportBtn");
    const importFile = g.dom.byId("backupImportFile");

    if (exportBtn) g.dom.on(exportBtn, "click", doExport);
    if (importBtn && importFile) {
      g.dom.on(importBtn, "click", function () {
        if (!busy) importFile.click();
      });
      g.dom.on(importFile, "change", function () {
        const file = importFile.files && importFile.files[0];
        importFile.value = "";
        if (!file) return;
        const reader = g.fileReader();
        if (!reader) {
          setText("backupStatus", T("settings.backup.status.fileFailed", { error: "当前环境没有 FileReader" }));
          return;
        }
        reader.onload = function () {
          const buffer = reader.result;
          if (!buffer) {
            setText("backupStatus", T("settings.backup.status.fileEmpty"));
            return;
          }
          if (!(buffer instanceof ArrayBuffer)) {
            setText("backupStatus", T("settings.backup.status.fileEmpty"));
            return;
          }
          doImport(new Uint8Array(buffer), file.name || "backup.zip");
        };
        reader.onerror = function () {
          setText("backupStatus", T("settings.backup.status.fileFailed", { error: errText(reader.error) }));
        };
        reader.readAsArrayBuffer(file);
      });
    }
    refreshSummary();
  }

  return { mount: mountCard };
}
