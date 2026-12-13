/**
 * The left-rail fold groups as a typed factory: one wrap pass over the nav children, the fold
 * repaint, the toggle write-back, the delegated click/key handlers and the childList observer that
 * adopts headings inserted later.
 *
 * The plan (what gets wrapped, what is folded, the toggle payload, the aria copy) stays in
 * `services/ui/sidebar-groups.ts`; this module only touches the DOM, through
 * {@link SidebarGroupsDeps}.
 *
 * Why a runtime wrapper instead of template markup: the rail is 800px tall and four sections of
 * 38px buttons take 696px, leaving no room for the conversation list. Folding the section headings
 * frees roughly 460px without touching the sidebar HTML, and any button added later joins a group
 * by itself.
 *
 * Idempotence: a pass skips everything already inside a group, so the observer below only ever
 * adopts the headings that a sibling module (the conversation list) inserts later. The wrap must
 * happen before the fold is applied, and a pass that wraps nothing must not repaint folds.
 * @module services/ui/sidebar-groups/groups
 */
import {
  SB_DEFAULT_EXPANDED,
  SB_LS_FOLDED,
  sbFoldRows,
  sbGroupPlan,
  sbIsToggleKey,
  sbParseFolded,
  sbToggled,
  sbTitleAria,
} from "../sidebar-groups";
import type { SbNavItem } from "../sidebar-groups";
import type { SidebarGroupsDeps } from "./deps";
import { ensureSidebarGroupStyles } from "./styles";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

/** A `closest`-speaking handle; the vm harnesses pass plain objects, not real Elements. */
interface ClosestHandle {
  readonly classList: DOMTokenList;
  readonly dataset: DOMStringMap;
  closest(selector: string): ClosestHandle | null;
}

/** Narrow an event target to a `closest` handle without naming the DOM constructors. */
function asClosest(target: unknown): ClosestHandle | null {
  if (!target || typeof target !== "object") return null;
  const closest = Reflect.get(target, "closest");
  if (typeof closest !== "function") return null;
  return {
    get classList() { return Reflect.get(target, "classList"); },
    get dataset() { return Reflect.get(target, "dataset"); },
    closest(selector: string) {
      const hit = closest.call(target, selector);
      return hit ? asClosest(hit) : null;
    },
  };
}

/**
 * Mount the grouping. A missing nav is a no-op; a document still loading registers the boot pass.
 * @param deps - platform handles resolved by the adapter.
 */
export function mountSidebarGroups(deps: SidebarGroupsDeps): void {
  function loadFolded(): Record<string, unknown> {
    return sbParseFolded(deps.lsGet(SB_LS_FOLDED));
  }
  function saveFolded(m: Record<string, unknown>): void {
    deps.lsSet(SB_LS_FOLDED, JSON.stringify(m));
  }

  // Re-parent the headings and their siblings into groups. Returns false when there was nothing to
  // wrap, which is the common case for every pass after the first.
  function wrapAll(): boolean {
    const nav = deps.nav();
    if (!nav) return false;
    const kids: Element[] = Array.prototype.slice.call(nav.children);
    const items: SbNavItem[] = kids.map(function (el) {
      return {
        title: !!(el.classList && el.classList.contains("sidebar-section-title")),
        grouped: !!el.closest(".sb-group"),
      };
    });
    const plan = sbGroupPlan(items);
    if (!plan) return false;
    // Wrap each group **in place**: inserting the container where its heading already sits keeps
    // the column's order when a heading arrives later (the conversation list mounts after the
    // first pass, and appending its group would push "对话" to the bottom). Moving the members
    // into the container preserves their order; references stay valid across groups.
    plan.groups.forEach(function (g) {
      const title = kids[g.start];
      const grp = deps.doc.createElement("div");
      grp.className = "sb-group";
      grp.dataset.sbGroup = (title.textContent || "").trim();
      if (!title.classList.contains("sb-group-head")) {
        title.classList.add("sb-group-head");
        title.setAttribute("role", "button");
        title.setAttribute("tabindex", "0");
        title.setAttribute("aria-label", sbTitleAria(grp.dataset.sbGroup));
        const chev = deps.doc.createElement("span");
        chev.className = "sb-chev";
        domSvc.setHtml(chev, domSvc.htmlTrusted(CHEV, "icon:repository-table"));
        title.appendChild(chev);
      }
      nav.insertBefore(grp, title);
      g.members.forEach(function (i) { grp.appendChild(kids[i]); });
    });
    return true;
  }

  function applyFold(): void {
    const nodes = deps.doc.querySelectorAll<HTMLElement>(".sb-group");
    const names: string[] = Array.prototype.map.call(nodes, function (g: HTMLElement) { return g.dataset.sbGroup || ""; });
    const rows = sbFoldRows(loadFolded(), names, SB_DEFAULT_EXPANDED);
    Array.prototype.forEach.call(nodes, function (g: HTMLElement, i: number) { g.classList.toggle("sb-folded", rows[i].folded); });
  }

  function toggle(g: ClosestHandle): void {
    const folded = !g.classList.contains("sb-folded");
    g.classList.toggle("sb-folded", folded);
    saveFolded(sbToggled(loadFolded(), g.dataset.sbGroup || "", !folded));
  }

  // Delegated on the nav, so headings adopted by a later pass are clickable without rebinding.
  function onClick(e: Event): void {
    const node = asClosest(e.target);
    const head = node ? node.closest(".sb-group-head") : null;
    if (!head) return;
    const g = head.closest(".sb-group");
    if (!g) return;
    e.preventDefault();
    e.stopPropagation();
    toggle(g);
  }
  function onKey(e: KeyboardEvent): void {
    if (!sbIsToggleKey(e.key)) return;
    const node = asClosest(e.target);
    const head = node ? node.closest(".sb-group-head") : null;
    if (!head) return;
    e.preventDefault();
    const g = head.closest(".sb-group");
    if (g) toggle(g);
  }

  function start(): void {
    ensureSidebarGroupStyles(deps);
    wrapAll();
    applyFold();
    const nav = deps.nav();
    if (nav) {
      nav.addEventListener("click", onClick);
      nav.addEventListener("keydown", onKey);
      // Headings inserted after boot (the conversation list adds its own section) get adopted here.
      deps.observe(nav, function (muts) {
        let need = false;
        muts.forEach(function (m) {
          const added = m.addedNodes;
          for (let i = 0; i < added.length; i++) {
            const n = added[i];
            if (n.nodeType !== 1) continue;
            const cls = Reflect.get(n, "classList");
            if (cls && typeof cls.contains === "function" && cls.contains("sidebar-section-title")) { need = true; continue; }
            const q = Reflect.get(n, "querySelector");
            if (typeof q === "function" && q.call(n, ".sidebar-section-title:not(.sb-group-head)")) need = true;
          }
        });
        if (!need) return;
        if (wrapAll()) applyFold();
      });
    }
  }

  if (deps.doc.readyState === "loading") deps.doc.addEventListener("DOMContentLoaded", start);
  else start();
}
