/**
 * The fold-group stylesheet: one `<style id="sbGroupStyles">` injected once, containing the group
 * container, the heading/chevron rules and the reduced-motion opt-out.
 *
 * Why a runtime stylesheet instead of template CSS: the sidebar markup is never edited (the rail is
 * built from index.html), so the grouping rules have to arrive with the wrapper itself. The id is
 * the idempotence key — a second pass finds the node and returns.
 * @module services/ui/sidebar-groups/styles
 */
import type { SidebarGroupsDeps } from "./deps";

const STYLE_ID = "sbGroupStyles";

const CSS_TEXT = `
/* The group container must reproduce the nav's flex column and 2px gap: the rows used to be
   direct children of the nav and got their spacing from its gap; inside a plain block they would
   collapse together. 2px is the drawer-row rhythm (2026-12-11 row-list pass). */
.sb-group{display:flex;flex-direction:column;gap:2px;}
/* The heading doubles as the fold switch. Geometry follows the shared section-title spec:
   12px/600, muted, 16/12/6 padding, no uppercase and no divider (the rule below only adds the
   chevron and hover affordance). */
.sidebar-section-title.sb-group-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:36px;padding:16px 12px 6px;font-size:12px;font-weight:600;letter-spacing:0;cursor:pointer;user-select:none;border-radius:9px;transition:background .15s;}
.sidebar-section-title.sb-group-head:hover{background:var(--ctl-fill-hover);}
.sidebar-section-title.sb-group-head:focus-visible{outline:2px solid var(--btn-bg,rgba(127,127,127,.5));outline-offset:1px;}
.sb-group-head .sb-chev{display:inline-flex;flex:none;align-items:center;justify-content:center;width:20px;height:20px;border-radius:6px;opacity:.8;transition:transform .18s ease,opacity .15s,background .15s;}
.sb-group-head .sb-chev svg{width:15px;height:15px;display:block;}
.sb-group-head:hover .sb-chev{opacity:1;background:var(--fill-subtle);}
.sb-group:not(.sb-folded) > .sb-group-head .sb-chev{transform:rotate(90deg);}
.sb-group.sb-folded > *:not(.sb-group-head){display:none !important;}
@media (prefers-reduced-motion:reduce){.sb-group-head .sb-chev{transition:none;}}
`;

/** Inject the stylesheet once; a missing `<head>` falls back to the document element. */
export function ensureSidebarGroupStyles(deps: SidebarGroupsDeps): void {
  if (deps.doc.getElementById(STYLE_ID)) return;
  const s = deps.doc.createElement("style");
  s.id = STYLE_ID;
  s.textContent = CSS_TEXT;
  (deps.doc.head || deps.doc.documentElement).appendChild(s);
}
