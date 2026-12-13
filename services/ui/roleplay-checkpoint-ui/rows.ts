/**
 * The message-row entry for checkpoints: two icon buttons appended to the row's existing action row
 * (`.my-action-btns`) and one document-level click router.
 *
 * The buttons used to be text buttons inside `.stats`. That put them on a second line, in a
 * different container from copy/delete, in a different visual language. Same container, same shell
 * now. New rows appear on every render/restore, so decoration is lazy (one `#chat` childList
 * observer) instead of a renderer hook.
 * @module services/ui/roleplay-checkpoint-ui/rows
 */
import type { CheckpointUiApi } from "../roleplay-checkpoint-ui";
import type { CheckpointUiDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** The row actions appended to each message. */
export interface CheckpointRows {
  decorateAll(): void;
  start(): void;
}

const CP_ICON_SAVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 4.2h11a1.3 1.3 0 0 1 1.3 1.3v15.2l-6.8-4.1-6.8 4.1V5.5a1.3 1.3 0 0 1 1.3-1.3Z"/></svg>';
const CP_ICON_RESTORE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h9.5a5.5 5.5 0 0 1 0 11H9"/><path d="m8.5 4.5-4.5 4.5 4.5 4.5"/></svg>';

/** A `closest`-speaking handle; the vm harnesses pass plain objects, not real Elements. */
interface ClosestHandle {
  closest(selector: string): HTMLElement | null;
}

/** Narrow an event target to a `closest` handle without naming the DOM constructors. */
function asClosest(target: unknown): ClosestHandle | null {
  if (!target || typeof target !== "object") return null;
  const closest = Reflect.get(target, "closest");
  if (typeof closest !== "function") return null;
  return {
    closest(selector: string) {
      return closest.call(target, selector);
    },
  };
}

/**
 * Build the row decorator.
 * @param deps - platform handles resolved by the adapter.
 * @param ui - the flow the buttons call into.
 */
export function createCheckpointRows(deps: CheckpointUiDeps, ui: CheckpointUiApi): CheckpointRows {
  // `.my-action-btns` is created by chat-ux on window load, i.e. after this observer first fires.
  // Retry briefly instead of leaving the row undecorated, and only mark it done once appended.
  function decorateRow(row: HTMLElement, attempt?: number): void {
    if (!row || row.dataset.cpDone === "1") return;
    const content = row.querySelector(".content");
    const wrap = content ? content.querySelector(".my-action-btns") : null;
    if (!wrap) {
      if ((attempt || 0) < 15) deps.setTimeout(function () { decorateRow(row, (attempt || 0) + 1); }, 150);
      return;
    }
    row.dataset.cpDone = "1";
    const save = deps.doc.createElement("button");
    save.className = "msg-action-btn icon-only";
    save.setAttribute("data-cp-act", "save");
    save.setAttribute("title", deps.t("checkpoint.saveTitle"));
    save.setAttribute("aria-label", deps.t("checkpoint.save"));
    domSvc.setHtml(save, domSvc.htmlTrusted(CP_ICON_SAVE, "icon:repository-table"));
    const restore = deps.doc.createElement("button");
    restore.className = "msg-action-btn icon-only";
    restore.setAttribute("data-cp-act", "restore");
    restore.setAttribute("data-sidx", row.dataset.sidx || "");
    restore.setAttribute("title", deps.t("checkpoint.restoreTitle"));
    restore.setAttribute("aria-label", deps.t("checkpoint.restore"));
    domSvc.setHtml(restore, domSvc.htmlTrusted(CP_ICON_RESTORE, "icon:repository-table"));
    wrap.appendChild(save);
    wrap.appendChild(restore);
  }

  function decorateAll(): void {
    const rows = deps.doc.querySelectorAll<HTMLElement>("#chat .row[data-sidx]");
    for (let i = 0; i < rows.length; i++) decorateRow(rows[i]);
  }

  function onClick(e: Event): void {
    const target = asClosest(e.target);
    const b = target ? target.closest("[data-cp-act]") : null;
    if (!b) return;
    e.preventDefault();
    if (b.dataset.cpAct === "save") { ui.saveHere(); return; }
    if (b.dataset.cpAct === "restore") { ui.openList(); }
  }

  function start(): void {
    const chat = deps.doc.getElementById("chat");
    if (!chat) { deps.setTimeout(start, 300); return; }
    decorateAll();
    deps.observe(chat, { childList: true, subtree: false }, decorateAll);
    deps.doc.addEventListener("click", onClick);
  }

  return { decorateAll: decorateAll, start: start };
}
