/**
 * The workspace's platform exits: the conversation id, the content hash, the text-search port and
 * the two "export to real disk" channels.
 *
 * Why the export reports failure as failure: the old version called a cancelled save `ok:true`, so
 * the model announced a file that had landed nowhere. A null path from the desktop dialog (a cancel,
 * including Android's content:// answer) is `ok:false`, and so is a download that throws.
 * @module services/data/agent-workspace/platform
 */
import type { ExportOutcome, TextSearchPort } from "../agent-workspace";
import type { WorkspaceDeps } from "./deps";

/** The platform surface the data layer's ports are filled from. */
export interface WorkspacePlatform {
  convId(): string;
  now(): number;
  text(): TextSearchPort | null;
  /** SHA-256 of UTF-8 text; rejects (disabling history) when SubtleCrypto is unavailable. */
  digest(text: string): Promise<string>;
  /** Write to the real disk and report what actually happened. */
  exportFile(name: string, content: string): Promise<ExportOutcome>;
}

/**
 * @param deps - the resolved dependency object.
 * @returns The platform ports.
 */
export function createPlatform(deps: WorkspaceDeps): WorkspacePlatform {
  /** SHA-256 of UTF-8 text; history stays off when SubtleCrypto is unavailable. */
  function digest(text: string): Promise<string> {
    const c = deps.crypto();
    if (!c || !c.subtle || typeof c.subtle.digest !== "function" || typeof TextEncoder === "undefined") {
      return Promise.reject(new Error("crypto.subtle/TextEncoder 不可用"));
    }
    const bytes = new TextEncoder().encode(String(text == null ? "" : text));
    return c.subtle.digest("SHA-256", bytes).then(function (buf) {
      const arr = new Uint8Array(buf);
      let hex = "";
      for (let i = 0; i < arr.length; i++) hex += (arr[i] < 16 ? "0" : "") + arr[i].toString(16);
      return "sha256:" + hex;
    });
  }

  // Real disk: the Tauri save dialog on desktop, an <a download> on the web.
  // Return shape is the service's ExportOutcome — a null path means the user cancelled, not success.
  function exportFile(name: string, content: string): Promise<ExportOutcome> {
    const invoke = deps.tauriInvoke();
    const bytes = String(content == null ? "" : content).length;
    if (invoke) {
      return invoke("export_text_file", { suggestedName: name, content: content })
        .then(function (p): ExportOutcome {
          // Android may hand back a content:// URI with no path; treat it like a cancel (nothing written).
          if (!p) return { ok: false, error: "已取消保存（未写盘）" };
          return { ok: true, mode: "tauri", path: String(p), bytes: bytes };
        })
        .catch(function (e) {
          return { ok: false, error: "写盘失败: " + String((e && e.message) || e) };
        });
    }
    try {
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const el = deps.doc.createElement("a");
      el.href = url;
      el.download = name;
      el.click();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 2000);
      return Promise.resolve({ ok: true, mode: "browser-download", filename: name, bytes: bytes });
    } catch (e) {
      return Promise.resolve({ ok: false, error: "下载失败: " + String((e && e.message) || e) });
    }
  }

  return {
    convId: deps.convId,
    now: deps.now,
    text: deps.textSearch,
    digest: digest,
    exportFile: exportFile,
  };
}
