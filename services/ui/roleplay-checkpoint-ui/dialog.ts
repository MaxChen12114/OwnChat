/**
 * The two checkpoint surfaces the flow writes into: the transient toast under the composer and the
 * `#cpListDialog` overlay with one row per snapshot.
 *
 * Both are plain factories over {@link CheckpointUiDeps}; every string and style is the one the old
 * wiring used. The dialog closes on the X, on a row's "回退到此", and on a backdrop click.
 * @module services/ui/roleplay-checkpoint-ui/dialog
 */
import type { CheckpointView, ListActions } from "../roleplay-checkpoint-ui";
import type { CheckpointUiDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** A toast, bottom-centred above the composer; the caller supplies the duration hint. */
export function showCheckpointToast(deps: CheckpointUiDeps, msg: string, ms?: number): void {
  const t = deps.doc.createElement("div");
  t.textContent = msg;
  t.style.cssText = "position:fixed;left:50%;bottom:76px;transform:translateX(-50%);z-index:99999;background:var(--panel,#1c1c1c);color:var(--text,#eee);border:1px solid var(--border,#333);border-radius:8px;padding:8px 14px;font-size:12.5px;";
  deps.doc.body.appendChild(t);
  deps.setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, ms || 2600);
}

function closeList(box: HTMLElement): void {
  if (box && box.parentNode) box.parentNode.removeChild(box);
}

/** Render the list dialog; `actions.restore` continues the flow after a row is chosen. */
export function presentCheckpointList(
  deps: CheckpointUiDeps,
  rows: readonly CheckpointView[],
  actions: ListActions,
): void {
  const box = deps.doc.createElement("div");
  box.id = "cpListDialog";
  box.style.cssText = "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;";
  const panel = deps.doc.createElement("div");
  panel.style.cssText = "background:var(--panel,#1c1c1c);color:var(--text,#eee);border:1px solid var(--border,#333);border-radius:10px;padding:14px 16px;max-width:460px;width:92%;max-height:70vh;overflow:auto;font-size:12.5px;";
  const h = deps.doc.createElement("div");
  h.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;";
  const title = deps.doc.createElement("b");
  title.textContent = deps.t("checkpoint.listTitle", { count: rows.length });
  const x = deps.doc.createElement("button");
  x.className = "smallbtn";
  x.textContent = deps.t("checkpoint.close");
  x.addEventListener("click", function () { closeList(box); });
  h.appendChild(title);
  h.appendChild(x);
  panel.appendChild(h);
  if (!rows.length) {
    const empty = deps.doc.createElement("div");
    empty.style.cssText = "color:var(--muted,#888);padding:8px 0;";
    empty.textContent = deps.t("checkpoint.empty");
    panel.appendChild(empty);
  }
  for (let i = 0; i < rows.length; i++) {
    const view = rows[i];
    const line = deps.doc.createElement("div");
    line.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0;border-top:1px solid var(--border,#2a2a2a);";
    const left = deps.doc.createElement("span");
    domSvc.setHtml(
      left,
      view.isPreRestore
        ? domSvc.html`<b style="color:var(--muted,#888);">[${deps.t("checkpoint.preRestore")}]</b> ${view.time}`
        : domSvc.html`<b>[${view.tag}]</b> ${view.time}${view.subject ? " · " + view.subject : ""}`,
    );
    const btn = deps.doc.createElement("button");
    btn.className = "smallbtn";
    btn.textContent = deps.t("checkpoint.restoreHere");
    btn.dataset.cpTarget = view.id;
    btn.addEventListener("click", function () {
      const id = btn.dataset.cpTarget;
      closeList(box);
      actions.restore(id);
    });
    line.appendChild(left);
    line.appendChild(btn);
    panel.appendChild(line);
  }
  box.appendChild(panel);
  box.addEventListener("click", function (e) { if (e.target === box) closeList(box); });
  deps.doc.body.appendChild(box);
}
