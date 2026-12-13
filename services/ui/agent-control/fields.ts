/**
 * Shared field builders for the three agent-control panes: the pane header and the one model
 * picker every binding row uses.
 *
 * Why one picker: the work side and the role-play side bind different keys but the same choice —
 * one model id out of the top bar's pool, or "inherit". Two copies would drift exactly where a
 * stale option hurts most (a binding whose model left the pool). Keeping the picker here also
 * makes the two chains visibly separate: each pane passes its own key writer, so neither reads
 * the other's map.
 * @module services/ui/agent-control/fields
 */
import type { AgentControlDeps } from "./deps";
import { acIcon } from "./ui";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/**
 * The standard pane header: icon, name, and at most one short description under a rule.
 * Only the three surviving pages draw one.
 *
 * An empty string means "no subtitle": the owner's 2026-12-12 product ruling removed the long
 * explanations, and an empty `.ue-panel-desc` div would still paint its margins as a gap.
 * @param iconName - a key of the shared icon table.
 * @param name - the pane title.
 * @param desc - one short line, or `""` for none.
 * @returns A fragment with the standard nodes.
 */
export function paneHead(iconName: "characters" | "agents" | "flow", name: string, desc: string): DocumentFragment {
  const frag = domSvc.frag();
  const head = domSvc.el("div", { class: "ue-panel-head" });
  const icon = domSvc.el("span", { class: "ue-panel-icon" });
  icon.appendChild(acIcon(iconName));
  head.appendChild(icon);
  head.appendChild(domSvc.el("span", { class: "ue-panel-name" }, name));
  frag.appendChild(head);
  if (desc) frag.appendChild(domSvc.el("div", { class: "ue-panel-desc" }, desc));
  return frag;
}

export interface ModelSelectOpts {
  /** The stored binding ("" = inherit). */
  current: string;
  /** The inherit row's label, e.g. "跟随顶栏（默认）". */
  inheritLabel: string;
  /** Write the new value; "" clears the binding. */
  onChange(value: string): void;
}

/**
 * One model picker bound to the top bar's pool.
 *
 * A binding whose model left the pool keeps a row: opening the console must not silently rewrite
 * the user's choice to "". The extra option says so and stays selected until the user changes it.
 * @param deps - platform ports (the pool getter is live).
 * @param opts - the stored value, the inherit label and the writer.
 * @returns The `<select>` element.
 */
export function modelSelect(deps: AgentControlDeps, opts: ModelSelectOpts): HTMLSelectElement {
  const select = deps.dom.make("select");
  select.style.flex = "1";
  select.style.padding = "7px 9px";
  select.style.borderRadius = "8px";
  select.style.border = "1px solid var(--border,#333)";
  select.style.background = "transparent";
  select.style.color = "inherit";
  select.style.fontSize = "13px";
  select.appendChild(domSvc.el("option", { attrs: { value: "" } }, opts.inheritLabel));

  const pool = deps.services.modelPool;
  const ids = pool ? pool.ids : [];
  for (let i = 0; i < ids.length; i++) {
    select.appendChild(domSvc.el("option", { attrs: { value: ids[i] } }, ids[i]));
  }
  const listed = ids.indexOf(opts.current) >= 0;
  if (opts.current && !listed) {
    // Two text nodes, not one concatenation: the dictionary matches a rendered node exactly, so the
    // model id stays untranslated while "（已不在列表）" is its own key (→ " (not in list)").
    select.appendChild(domSvc.el("option", { attrs: { value: opts.current } }, opts.current, "（已不在列表）"));
  }
  select.value = opts.current;
  deps.dom.on(select, "change", function () {
    opts.onChange(select.value);
  });
  return select;
}

/**
 * A muted one-line message (empty state / unloaded service).
 * @param text - the sentence to show.
 * @returns The node.
 */
export function note(text: string): HTMLElement {
  return domSvc.el("div", { style: "font-size:12px;color:var(--muted);margin-top:6px;" }, text);
}

/**
 * One bordered group used by every conversation/card row.
 * @returns The empty box node.
 */
export function groupBox(): HTMLElement {
  return domSvc.el("div", { style: "padding:8px 10px;border-radius:8px;border:1px solid var(--border,#333);display:flex;flex-direction:column;gap:6px;" });
}
