/**
 * The passphrase dialog and its fallback toast: the only two visual pieces of the private-mode
 * gate. The flow (what a successful unlock writes, where the reload goes) stays in `gate.ts`; this
 * file owns the overlay node, the shake, the Enter/backdrop exits and the single POST to
 * `/api/unlock`.
 *
 * `createUnlockModal` keeps the one modal node for the page's lifetime, exactly like the old
 * closure's `var modal`: reopening reuses the element and clears the input instead of rebuilding.
 * @module services/auth/unlock/modal
 */
import { unlockWrites } from "../unlock";
import type { UnlockDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The modal the gate opens on the seventh version-tag tap. */
export interface UnlockModal {
  open(): void;
}

/** A toast through the shared feedback surface, or the bare-page fallback the old wiring kept. */
export function showUnlockToast(deps: UnlockDeps, msg: string): void {
  if (deps.feedbackToast(msg)) return;
  const t = deps.doc.createElement("div");
  t.textContent = msg;
  t.style.cssText = "position:fixed;left:50%;top:24px;transform:translateX(-50%);padding:10px 18px;background:rgba(0,0,0,.88);color:#fff;border-radius:10px;font-size:13px;font-weight:600;z-index:99999;";
  deps.doc.body.appendChild(t);
  deps.setTimeout(function () { t.remove(); }, 1400);
}

/**
 * Build the dialog factory. Nothing is created until `open()` runs.
 * @param deps - platform handles resolved by the adapter.
 * @param onUnlocked - runs after the writes, before the close and the reload (content-mode rewrite).
 */
export function createUnlockModal(deps: UnlockDeps, onUnlocked: () => void): UnlockModal {
  let modal: HTMLElement | null = null;

  function open(): void {
    if (modal) {
      modal.style.display = "flex";
      const ii = modal.querySelector("input");
      if (ii) { ii.value = ""; ii.focus(); }
      return;
    }
    modal = deps.doc.createElement("div");
    modal.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:99998;padding:20px;backdrop-filter:blur(6px);box-sizing:border-box;";
    const box = deps.doc.createElement("div");
    box.style.cssText = "box-sizing:border-box;width:100%;max-width:320px;background:var(--bg,#16161e);color:inherit;border:1px solid var(--border,rgba(127,127,127,.3));border-radius:16px;padding:22px 20px;box-shadow:0 24px 60px rgba(0,0,0,.5);";
    domSvc.setHtml(box, domSvc.htmlRaw('<div style="font-size:14px;font-weight:600;margin-bottom:12px;">访问码</div><input type="password" autocomplete="off" style="width:100%;box-sizing:border-box;padding:9px 11px;border-radius:9px;border:1px solid rgba(127,127,127,.3);background:rgba(127,127,127,.1);color:inherit;font-size:14px;"><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;"><button data-c style="padding:7px 14px;border-radius:8px;border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;font-size:13px;cursor:pointer;">取消</button><button data-k style="padding:7px 14px;border-radius:8px;border:none;background:#9aa3ff;color:#fff;font-size:13px;cursor:pointer;">确定</button></div>'));
    modal.appendChild(box);
    deps.doc.body.appendChild(modal);
    const input = box.querySelector<HTMLInputElement>("input");
    const ok = box.querySelector<HTMLButtonElement>("button[data-k]");
    const cancel = box.querySelector<HTMLButtonElement>("button[data-c]");

    function close(): void {
      if (modal) modal.style.display = "none";
    }
    function shake(): void {
      if (box.animate) box.animate([{ transform: "translateX(0)" }, { transform: "translateX(-8px)" }, { transform: "translateX(8px)" }, { transform: "translateX(0)" }], { duration: 280 });
    }
    function submit(): void {
      const v = (input.value || "").trim();
      if (!v) { shake(); return; }
      ok.disabled = true;
      const request = deps.fetch("/api/unlock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: v }) });
      // The old code called `r.json()` unconditionally; the resolve keeps that call site.
      request.then(function (r) {
        return r.json().catch(function () { return { ok: false }; });
      }).then(function (d) {
        ok.disabled = false;
        // Unlocking also opens the debug panel. It is a debugging surface, not a content gate, and
        // the settings page can close it again.
        if (d && d.ok) {
          try {
            const writes = unlockWrites(v);
            for (let wi = 0; wi < writes.length; wi++) deps.lsSet(writes[wi].key, writes[wi].value);
          } catch (e) { swallow("auth.unlock.modal", e); }
          onUnlocked();
          close();
          deps.reload();
        } else {
          input.value = "";
          shake();
        }
      }).catch(function () {
        ok.disabled = false;
        input.value = "";
        shake();
      });
    }
    ok.addEventListener("click", submit);
    cancel.addEventListener("click", close);
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); });
    modal.addEventListener("click", function (e) { if (e.target === modal) close(); });
    input.focus();
  }

  return { open: open };
}
