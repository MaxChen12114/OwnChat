/**
 * The editor's export exit: the copyable JSON box and the download attempt.
 *
 * Why one module: three panes export (presets, characters, world book) and every one of them ends in
 * the same two-step result — try the platform write, then always show the text so a blocked download
 * or a cancelled native save still leaves the user something usable. The Tauri branch is a
 * correctness rule (Android WebView ignores `<a download>`), not a detail of one pane.
 * @module services/ui/prompt-editor/export
 */
import type { PromptEditorDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface EditorExport {
  showExportBox(filename: string, json: string, msg?: string): void;
  downloadJson(filename: string, json: string, copiedMsg?: string, silent?: boolean): void;
}

/**
 * Build the exporters.
 * @param deps - platform ports (dialogs, clipboard, the shell exit, object URLs).
 * @returns The two entry points the panes call.
 */
export function createEditorExport(deps: PromptEditorDeps): EditorExport {
  function showExportBox(filename: string, json: string, msg?: string): void {
    const slot = deps.dom.byId("uePresetEditor") || deps.dom.byId("ueCharEditor") || deps.dom.byId("ueWorldEditor");
    if (!slot) {
      try {
        deps.ui.prompt("复制 JSON：", json);
      } catch (e) {
        deps.ui.alert("导出失败：当前环境不允许下载或显示复制框");
      }
      return;
    }
    const card = domSvc.el("div", { class: "ue-editor-card" });
    card.appendChild(domSvc.el("div", { class: "ue-editor-head" }, String(msg || "JSON 已生成")));
    const desc = domSvc.el("p", { class: "ue-panel-desc" });
    desc.appendChild(domSvc.text("如果浏览器/手机 App 没有弹出保存窗口，请复制下面内容，手动保存为 "));
    desc.appendChild(domSvc.el("b", {}, filename));
    desc.appendChild(domSvc.text("。"));
    card.appendChild(desc);
    card.appendChild(domSvc.el("textarea", { class: "ue-textarea ue-mono", attrs: { id: "ueExportJsonText", rows: 14 } }, json));
    const foot = domSvc.el("div", { class: "ue-editor-foot" });
    foot.appendChild(domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { id: "ueExportCopy" } }, "复制 JSON"));
    foot.appendChild(domSvc.el("button", { class: "ue-btn", attrs: { id: "ueExportRetry" } }, "重新下载"));
    foot.appendChild(domSvc.el("button", { class: "ue-btn", attrs: { id: "ueExportClose" } }, "关闭"));
    card.appendChild(foot);
    domSvc.setHtml(slot, card);
    try {
      slot.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (e) {
      /* a detached node has no scroll box */
    }
    const ta = deps.dom.area("ueExportJsonText");
    const copyBtn = deps.dom.byId("ueExportCopy");
    const retryBtn = deps.dom.byId("ueExportRetry");
    const closeBtn = deps.dom.byId("ueExportClose");
    if (copyBtn) {
      copyBtn.addEventListener("click", function () {
        const text = ta ? ta.value : json;
        if (deps.clipboard.available()) {
          deps.clipboard.write(text).then(
            function () {
              deps.ui.alert("已复制 JSON");
            },
            function () {
              if (ta) {
                ta.focus();
                ta.select();
              }
            },
          );
        } else if (ta) {
          ta.focus();
          ta.select();
        }
      });
    }
    if (retryBtn) retryBtn.addEventListener("click", function () { downloadJson(filename, json, msg, true); });
    if (closeBtn) closeBtn.addEventListener("click", function () {
      domSvc.clear(slot);
    });
  }

  function downloadJson(filename: string, json: string, copiedMsg?: string, silent?: boolean): void {
    const msg = copiedMsg || "JSON 已导出";
    // The Tauri shell writes through its own native call: Android WebView ignores <a download>, so the
    // old button did nothing there. save-file.js is the single exit; the copyable box still shows up so
    // the write path (or the cancel reason) stays visible.
    const saveFile = deps.services.saveFile;
    if (saveFile && saveFile.isTauri()) {
      saveFile.saveTextFile(json, filename).then(function (r) {
        if (silent) return;
        if (r.ok) showExportBox(filename, json, msg + "；已写盘 " + (r.path || ""));
        else showExportBox(filename, json, msg + "；" + (r.error || "未写盘"));
      });
      return;
    }
    let ok = false;
    try {
      const file = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = deps.win.objectUrl(file);
      const a = deps.dom.make("a");
      a.href = url;
      a.download = filename;
      a.rel = "noopener";
      a.target = "_blank";
      a.style.position = "fixed";
      a.style.left = "-9999px";
      a.style.top = "-9999px";
      deps.dom.body().appendChild(a);
      // Must stay inside the click's synchronous stack; do not wait on a clipboard promise here.
      a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      ok = true;
      setTimeout(function () {
        try {
          if (a && a.parentNode) a.parentNode.removeChild(a);
        } catch (e) {
          /* already detached */
        }
        try {
          deps.win.revokeUrl(url);
        } catch (e) {
          /* already revoked */
        }
      }, 4000);
    } catch (e) {
      ok = false;
    }
    // A blocked download usually throws nothing, so the copyable box always appears: "button does
    // nothing" on desktop and "no file dialog" on Android both end with a visible result.
    if (!silent) {
      showExportBox(filename, json, msg + (ok ? "；已尝试下载文件" : "；当前环境未允许直接下载"));
      try {
        const ta = deps.dom.area("ueExportJsonText");
        if (ta) {
          ta.focus();
          ta.select();
        }
      } catch (e) {
        /* focus is best-effort */
      }
    }
  }

  return { showExportBox: showExportBox, downloadJson: downloadJson };
}
