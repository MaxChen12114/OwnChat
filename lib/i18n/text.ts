/**
 * The text pass: the DOM walk, the two skip predicates, the text-node rewrite, the attribute
 * rewrite and the coverage collector.
 *
 * Everything here is the old wiring's first half, unchanged: only CJK strings are looked up, the
 * skip lists are the two exported tables, and a rewrite flips `state.applying` so the observer does
 * not treat the pass's own writes as new content.
 *
 * The node types are used directly (`nodeType`, `nodeValue`, `closest`, `getAttribute`) — those are
 * DOM values, not page globals; only `document` appears in deps.ts.
 * @module lib/i18n/text
 */
import type { I18nApi } from "../i18n";
import type { I18nDeps } from "./deps";
import type { I18nUiState } from "./state";
import { ATTR_SKIP, ATTRS, CJK, TEXT_SKIP } from "./values";

/** The three passes the product and the observer share. */
export interface TextPass {
  doText(node: Node): void;
  doAttrs(el: Element): void;
  walk(node: Node): void;
  /** Translate-or-skip one subtree node (a walk that takes the element branch itself). */
  visit(node: Node): void;
  /** Keys still showing Chinese that the dictionary does not cover, most frequent first. */
  collect(): string[];
}

/**
 * Build the text pass.
 * @param deps - page ports (the body handle for the collector).
 * @param svc - the translation engine.
 * @param state - the applying flag the observer watches.
 * @returns The pass functions.
 */
export function createTextPass(deps: I18nDeps, svc: I18nApi, state: I18nUiState): TextPass {
  function elementOf(node: Node | null): Element | null {
    return node instanceof Element ? node : null;
  }

  function inSkipText(node: Node): boolean {
    const el = node.nodeType === 1 ? elementOf(node) : node.parentElement;
    if (!el || !el.closest) return false;
    try {
      return !!el.closest(TEXT_SKIP);
    } catch (e) {
      return false;
    }
  }

  function inSkipAttr(el: Element): boolean {
    if (!el || !el.closest) return false;
    try {
      return !!el.closest(ATTR_SKIP);
    } catch (e) {
      return false;
    }
  }

  function doText(node: Node): void {
    if (!node || node.nodeType !== 3) return;
    const v = node.nodeValue;
    if (!v || !CJK.test(v) || inSkipText(node)) return;
    const next = svc.tr(v);
    if (next !== v) {
      state.applying = true;
      node.nodeValue = next;
      state.applying = false;
    }
  }

  function doAttrs(el: Element): void {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    if (inSkipAttr(el)) return;
    for (let i = 0; i < ATTRS.length; i++) {
      const a = ATTRS[i];
      const v = el.getAttribute(a);
      if (!v || !CJK.test(v)) continue;
      const next = svc.tr(v);
      if (next !== v) {
        state.applying = true;
        el.setAttribute(a, next);
        state.applying = false;
      }
    }
  }

  function walk(node: Node): void {
    if (!node) return;
    svc.stats().nodes++;
    if (node.nodeType === 3) {
      doText(node);
      return;
    }
    if (node.nodeType !== 1) return;
    if (inSkipText(node)) return;
    const el = elementOf(node);
    if (!el) return;
    doAttrs(el);
    for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
  }

  function visit(node: Node): void {
    if (node.nodeType === 3) {
      doText(node);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = elementOf(node);
    if (!el) return;
    doAttrs(el);
    for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
  }

  // Collector: lists the nodes still showing Chinese that the dictionary does not cover, which is
  // how coverage is measured. Manual only — run hostApi.get("i18n").collect() in the console. It works
  // in the mobile app too, which is the point of having it.
  function collect(): string[] {
    const out: Record<string, number> = Object.create(null);
    const body = deps.body();
    if (!body) return [];
    (function w(n: Node) {
      if (n.nodeType === 3) {
        const s = (n.nodeValue || "").trim();
        if (s && CJK.test(s) && s.length <= 120 && !inSkipText(n) && !svc.has(s) && !svc.coveredByPattern(s)) {
          out[s] = (out[s] || 0) + 1;
        }
        return;
      }
      if (n.nodeType !== 1) return;
      const el = elementOf(n);
      if (!el || inSkipAttr(el)) return;
      for (let c = n.firstChild; c; c = c.nextSibling) w(c);
    })(body);
    return Object.keys(out).sort(function (a, b) { return out[b] - out[a]; });
  }

  return { doText: doText, doAttrs: doAttrs, walk: walk, visit: visit, collect: collect };
}
