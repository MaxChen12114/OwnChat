/**
 * The three exports: the two localStorage dumps and the full I/O record bundle.
 *
 * Why the download path is a factory and not the adapter's job: the Tauri branch is a correctness
 * rule, not a platform detail. An `<a download>.click()` in the Android shell usually writes nothing
 * while the toast claims success, so the shell path must go through the native export and report the
 * real path; the web path keeps the download and falls back to the clipboard. One module owns that
 * decision for both the panel buttons and the settings card buttons.
 * @module services/dev/console/export
 */
import type { DevDeps } from "./deps";
import type { DevLate } from "./state";
import type { CaptureEntry } from "../console";
import { captureAt, captureCount, exportBundle, stampName } from "../console";

/** What the rest of the slice calls on the exporters. */
export interface DevExport {
  exportCfwLs(): Record<string, string>;
  exportAllLs(): Record<string, string>;
  exportAllRecords(): Promise<void>;
}

/**
 * Build the exporters.
 * @param deps - platform ports (storage iteration, clipboard, object URLs, the desktop shell).
 * @param late - the toast channel.
 * @returns The three export entry points.
 */
export function createDevExport(deps: DevDeps, late: DevLate): DevExport {
  function exportCfwLs(): Record<string, string> {
    const obj: Record<string, string> = {};
    for (const pair of deps.storage.entries()) {
      if (pair[0].indexOf("cfw_") === 0) obj[pair[0]] = pair[1];
    }
    deps.win.clipboardWrite(JSON.stringify(obj, null, 2));
    return obj;
  }

  function exportAllLs(): Record<string, string> {
    const obj: Record<string, string> = {};
    for (const pair of deps.storage.entries()) obj[pair[0]] = pair[1];
    deps.win.clipboardWrite(JSON.stringify(obj, null, 2));
    return obj;
  }

  async function exportAllRecords(): Promise<void> {
    const entries: CaptureEntry[] = [];
    for (let i = 0; i < captureCount(); i++) {
      const e = captureAt(i);
      if (e) entries.push(e);
    }
    const toast = late.toast;
    if (!entries.length) {
      if (toast) toast("还没有可导出的记录", 1200);
      return;
    }
    const out = exportBundle(entries, new Date().toISOString());
    const json = JSON.stringify(out, null, 2);
    const fname = "ownchat-dev-records-" + stampName(new Date()) + ".json";
    // Desktop shell (Tauri): an <a download>.click() often never writes to disk while the toast
    // lies about success — so the shell path uses the native export and reports the real path;
    // the web path keeps the download; both fall back to the clipboard.
    const tauri = deps.services.tauri;
    const inv = tauri && tauri.invokeOrNull ? tauri.invokeOrNull() : null;
    async function clip(tip: string): Promise<void> {
      try {
        await deps.win.clipboardWrite(json);
        if (toast) toast(tip + " · 已复制到剪贴板(" + entries.length + "条)", 2600);
      } catch (_) {
        if (toast) toast("写盘+剪贴板都失败,请从控制台取 dev 数据", 3000);
      }
    }
    if (inv) {
      try {
        const savedPath = await inv("export_text_file", { suggestedName: fname, content: json });
        if (toast) {
          if (savedPath) toast("已写盘 " + entries.length + " 条 → " + String(savedPath), 2600);
          else toast("已取消保存(未写盘)", 1400);
        }
      } catch (e) {
        await clip("原生写盘失败:" + String(e).slice(0, 50));
      }
      return;
    }
    try {
      const blob = new Blob([json], { type: "application/json" });
      const a = deps.dom.make("a");
      a.href = deps.win.objectUrl(blob);
      a.download = fname;
      a.click();
      const href = a.href;
      deps.win.later(function () {
        deps.win.revokeUrl(href);
      }, 2000);
      if (toast) toast("已导出 " + entries.length + " 条记录", 1400);
    } catch (e) {
      await clip("下载失败:" + String(e).slice(0, 50));
    }
  }

  return { exportCfwLs: exportCfwLs, exportAllLs: exportAllLs, exportAllRecords: exportAllRecords };
}
