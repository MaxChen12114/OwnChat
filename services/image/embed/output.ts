/**
 * The output half of the workshop: the status badge, the result list and the list's 清空 button.
 *
 * Everything lands in three fixed ids (`imgStatusBadge`, `imgOutput`, and the badge's `img-badge-*`
 * classes) because the self-injected shell in shell.ts is what draws them. New items are prepended,
 * so the newest picture is the first thing the user sees without scrolling.
 * @module services/image/embed/output
 */
import type { El, EmbedDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** One result card's ingredients; the module builds the rest of the markup. */
export interface OutputItem {
  title?: string;
  meta?: string;
  /** The `<img>` (or any node) shown in the card. */
  element?: El;
  /** The 下载 link; `filename` is optional like the old anchor's `download` attribute. */
  download?: { href: string; filename?: string };
}

/** The badge and the list, as the runs and the shell call them. */
export interface StudioOutput {
  setStatus(text: string, kind?: string): void;
  addOutput(opts: OutputItem): void;
  clearOutput(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @returns The output surface the shell and the runs share.
 */
export function createStudioOutput(deps: EmbedDeps): StudioOutput {
  const dom = deps.dom;

  function setStatus(text: string, kind?: string): void {
    const el = dom.byId("imgStatusBadge");
    if (!el) return;
    el.textContent = text || "";
    el.className = "img-badge" + (kind ? " img-badge-" + kind : "");
  }

  function addOutput(opts: OutputItem): El | null {
    const out = dom.byId("imgOutput");
    if (!out) return null;
    const box = dom.make("div");
    box.className = "img-item";
    const h = dom.make("h4");
    h.textContent = opts.title || "";
    box.appendChild(h);
    if (opts.meta) {
      const m = dom.make("div");
      m.className = "img-item-meta";
      m.textContent = opts.meta;
      box.appendChild(m);
    }
    if (opts.element) box.appendChild(opts.element);
    if (opts.download) {
      const row = dom.make("div");
      row.className = "img-item-row";
      const a = dom.make("a");
      a.className = "img-btn";
      a.textContent = "下载";
      a.href = opts.download.href;
      a.download = opts.download.filename || "";
      a.target = "_blank";
      a.rel = "noopener";
      row.appendChild(a);
      box.appendChild(row);
    }
    out.prepend(box);
    return box;
  }

  function clearOutput(): void {
    const o = dom.byId("imgOutput");
    if (o) domSvc.clear(o);
  }

  return { setStatus: setStatus, addOutput: addOutput, clearOutput: clearOutput };
}
