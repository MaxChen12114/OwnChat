/**
 * The panel's DOM assembly: the view buttons, the expanded bar, the canvas section (tab strip,
 * chrome bar, frame box, empty state), the icon table lookup and the two small helpers every other
 * module shares (`esc`, `markNew`) plus the "+" menu placement.
 *
 * Nothing here decides what is visible — `view.ts` paints state onto these nodes and `panes.ts`
 * creates/fills one pane per tab. This module only knows the markup, which is why the fixed strip,
 * the expanded bar and the "⋯" menu can all render from `PANEL_VIEWS` without a second list.
 * @module services/panel/host/dom
 */
import { PANEL_VIEWS } from "../panel-host";
import type { PanelHostDeps } from "./deps";
import type { PanelHostState } from "./state";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** One DOM handle as the panel uses it: `HTMLElement` plus the optional control members. */
export interface El extends HTMLElement {
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  files?: FileList | null;
  open?: boolean;
  type?: string;
}

/** Narrow an `unknown` handle (query result, parent node, frame node) to {@link El}. */
export function of(value: unknown): El | null {
  return value instanceof HTMLElement ? value : null;
}

/**
 * The element a delegated event resolves from.
 *
 * A click on an inline SVG icon lands on `<svg>` or `<path>`: an `Element`, not an `HTMLElement`.
 * Narrowing `event.target` with `instanceof HTMLElement` (or {@link of}) therefore dropped every
 * icon hit and left only the button's empty padding clickable. Text nodes resolve through
 * `parentElement`; anything else answers null.
 * @param event - the delegated event (or any event-like object carrying a `target`).
 * @returns the target element, or null when the event has no element target.
 */
export function eventTarget(event: Event | null | undefined): Element | null {
  const raw: unknown = event ? event.target : null;
  if (raw instanceof Element) return raw;
  if (raw && typeof raw === "object" && "parentElement" in raw) {
    const parent: unknown = (raw as { parentElement?: unknown }).parentElement;
    if (parent instanceof Element) return parent;
  }
  return null;
}

/**
 * Run `closest` from an event target, the one shape every panel delegated handler uses.
 * @param event - the delegated event.
 * @param selector - the control selector to look up from the target.
 * @returns the matching HTML element widened to {@link El}, or null.
 */
export function closestFrom(event: Event | null | undefined, selector: string): El | null {
  const target = eventTarget(event);
  const hit = target ? target.closest(selector) : null;
  return hit instanceof HTMLElement ? hit : null;
}

/** `document.getElementById` with the hit widened to {@link El}. */
export function byId(id: string): El | null {
  return document.getElementById(id);
}

/** `root.querySelector` (document when no root) with the hit widened to {@link El}. */
export function q(selector: string, root?: ParentNode | null): El | null {
  const scope: ParentNode = root || document;
  return scope.querySelector<HTMLElement>(selector);
}

/** `root.querySelectorAll` as an array of {@link El}. */
export function all(selector: string, root?: ParentNode | null): El[] {
  const scope: ParentNode = root || document;
  const nodes = scope.querySelectorAll<HTMLElement>(selector);
  const out: El[] = [];
  for (let i = 0; i < nodes.length; i++) out.push(nodes[i]);
  return out;
}

/** `document.createElement` with the result widened to {@link El}. */
export function make(tag: string): El {
  return document.createElement(tag);
}

/**
 * The escape rule the strip, the menu and the chrome bar have always used.
 *
 * A char loop instead of a `.replace` chain: the bilingual coverage gate scans string literals
 * character by character, and a regex holding quote characters unbalances that scan for the rest of
 * the file. Same four entities, same order (`&` first).
 */
export function esc(value: unknown): string {
  const text = String(value == null ? "" : value);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else out += ch;
  }
  return out;
}

/** Icon key → the shared SVG path table; an unknown key falls back to the neutral square. */
export function iconSvg(deps: PanelHostDeps, name: unknown): string {
  const tools = deps.tools;
  const open = typeof tools.svgOpen === "string" ? tools.svgOpen : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  const table = tools.iconPaths || {};
  const fallback = typeof tools.fallbackIcon === "string" ? tools.fallbackIcon : '<rect x="4" y="4" width="16" height="16" rx="3"/>';
  const key = String(name || "");
  return open + (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : fallback) + "</svg>";
}
/**
 * The expanded bar's view buttons, generated from {@link PANEL_VIEWS} so the bar, the fixed strip
 * and the "⋯" menu cannot disagree about which views exist.
 */
export function viewBarButtons(deps: PanelHostDeps): DocumentFragment {
  const frag = domSvc.frag();
  PANEL_VIEWS.forEach(function (entry) {
    const btn = domSvc.el("button", { class: "pbtn", attrs: { type: "button", "data-pv": entry.id, title: entry.label + "（再点一次回画布）" } });
    btn.appendChild(domSvc.htmlTrusted(iconSvg(deps, entry.icon), "icon:repository-table"));
    frag.appendChild(btn);
  });
  return frag;
}

/** Build the expanded bar and attach it to the sidebar header; null when the page lacks the header. */
export function buildBar(deps: PanelHostDeps, state: PanelHostState): El | null {
  const header = q("#rightSidebar .rs-header");
  if (!header) return null;
  const bar = make("div");
  // The tab strip owns content navigation, so the bar keeps only the panel-level switches:
  // 活动 / 群聊 / 状态 + 拉出 + 收起. The old page-shortcut row, the "内容" title dropdown and
  // the "..." menu were duplicates of the tab strip and are gone.
  bar.className = "pbar";
  bar.id = "panelBar";
  bar.hidden = true;
  // The acts span is one element and the buttons are appended into it: a markup string split
  // across two fragments would be parsed separately (the closing tag would be dropped).
  const acts = domSvc.el("span", { class: "pbar-acts" });
  acts.appendChild(viewBarButtons(deps));
  acts.appendChild(domSvc.htmlRaw("<button class=\"pbtn\" type=\"button\" data-pa=\"pop\" title=\"把当前标签拉出为独立窗口\"><svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M14 5h5v5M19 5l-8 8\"/><path d=\"M19 14v5H5V5h5\"/></svg></button><button class=\"pbtn pbtn-close\" type=\"button\" data-pa=\"close\" title=\"收起面板\"><svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" aria-hidden=\"true\"><path d=\"M6 6l12 12M18 6L6 18\"/></svg></button>"));
  domSvc.setHtml(bar, acts);
  header.appendChild(bar);
  state.created.push(bar);
  return bar;
}

/** Build the canvas section (strip + chrome bar + frame box + empty state) inside the sidebar body. */
export function buildCanvas(state: PanelHostState): El | null {
  const body = q("#rightSidebar .rs-body");
  if (!body) return null;
  const header = q("#rightSidebar .rs-header");
  const sec = make("section");
  sec.className = "rs-panel rs-canvas";
  sec.setAttribute("data-rs-panel", "canvas");
  sec.setAttribute("role", "tabpanel");

  // Tab strip: horizontal scroll on the left, "+" on the right. The menu drops from the "+".
  // 2026-11-30 (owner): the strip lives in .rs-header, not inside the canvas panel — it shares
  // one row with the panel-level buttons (activity / chat / status, pop-out, collapse) so the
  // expanded panel spends a single row on chrome instead of two. It is hidden while an overlay
  // view owns the body (paint() toggles it), exactly like the canvas it navigates.
  const strip = make("div");
  strip.className = "ptab-strip";
  strip.id = "panelTabStrip";
  strip.hidden = true;
  domSvc.setHtml(strip, domSvc.htmlRaw("<div class=\"ptab-scroll\" id=\"panelTabScroll\" role=\"tablist\" aria-label=\"内容标签\"></div><button class=\"ptab-add\" id=\"panelTabAdd\" type=\"button\" title=\"打开页面\"><svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" aria-hidden=\"true\"><path d=\"M12 5v14M5 12h14\"/></svg></button><div class=\"pbar-menu ptab-menu\" id=\"panelTabMenu\" hidden></div>"));
  const chrome = make("div");
  chrome.className = "chrome-bar";
  chrome.id = "panelChrome";
  chrome.hidden = true;

  const box = make("div");
  box.className = "pframe-box";
  box.id = "panelCanvasBox";
  // Empty state: says what this area is for when no tab is open.
  const empty = make("div");
  empty.className = "pframe-empty";
  domSvc.setHtml(empty, domSvc.htmlRaw("<div class=\"pframe-empty-t\">还没有打开内容</div><div class=\"pframe-empty-d\">点上方 + 选一个页面，或让 agent 在对话里打开内容；<br>每个页面都是一个标签，切走会暂停。</div>"));
  box.appendChild(empty);

  // 2026-11-30: the strip is header chrome now (it shares the row with #panelBar). Insert it
  // before the bar so DOM order matches the visual order: tabs → "+" → panel buttons. The bar
  // must be visible even when the strip is not (overlay views), so it stays a sibling.
  if (header) header.insertBefore(strip, byId("panelBar"));
  else sec.appendChild(strip);
  state.created.push(strip);
  sec.appendChild(chrome);
  sec.appendChild(box);
  body.appendChild(sec);
  state.created.push(sec);
  return sec;
}

/** The "new content while collapsed" dot on the topbar toggle. */
export function markNew(on: boolean): void {
  const btn = byId("panelToggle") || byId("stageToggle");
  if (!btn) return;
  btn.classList.toggle("has-new", !!on);
}

/** One tab's pane node by id (quote-stripped, the way the old host addressed it). */
export function paneElOf(state: PanelHostState, id: unknown): El | null {
  if (!state.els.canvasBox) return null;
  const clean = String(id).split('"').join("");
  return q('.ptab-pane[data-tab-id="' + clean + '"]', state.els.canvasBox);
}

/** Place the "+" menu under its button, clamped to the parent's width. */
export function placeMenu(menu: El | null, btn: El | null): void {
  if (!menu || !btn) return;
  const host = of(menu.parentNode);
  if (!host) return;
  const b = btn.getBoundingClientRect();
  const p = host.getBoundingClientRect();
  const w = Math.max(180, Math.min(240, Math.round(p.width - 8)));
  let left = Math.round(b.right - p.left - w);
  left = Math.max(0, Math.min(left, Math.round(p.width - w)));
  menu.style.left = left + "px";
  menu.style.top = Math.round(b.bottom - p.top + 4) + "px";
  menu.style.width = w + "px";
}
