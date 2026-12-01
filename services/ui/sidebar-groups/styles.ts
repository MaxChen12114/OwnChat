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
/* The group container must reproduce the nav's flex column and 4px gap: the buttons used to be
   direct children of the nav and got their spacing from its gap; inside a plain block they would
   collapse together. */
.sb-group{display:flex;flex-direction:column;gap:4px;}
/* The heading doubles as the fold switch, so it has to match the weight of the buttons it heads.
   It used to be 30px / 10.5px / #666 against 38px / 13px buttons (ratio 0.79) — too thin and too
   dim. Now 36px / 12.5px / 600, with the colour left to each theme's section-title rule instead of
   a hardcoded grey. The chevron is 15px at opacity .8 so it reads as clickable. */
.sidebar-section-title.sb-group-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:36px;padding:8px;font-size:12.5px;font-weight:600;letter-spacing:.3px;cursor:pointer;user-select:none;border-radius:9px;transition:background .15s;}
.sidebar-section-title.sb-group-head:hover{background:rgba(127,127,127,.12);}
.sidebar-section-title.sb-group-head:focus-visible{outline:2px solid var(--btn-bg,rgba(127,127,127,.5));outline-offset:1px;}
.sb-group-head .sb-chev{display:inline-flex;flex:none;align-items:center;justify-content:center;width:20px;height:20px;border-radius:6px;opacity:.8;transition:transform .18s ease,opacity .15s,background .15s;}
.sb-group-head .sb-chev svg{width:15px;height:15px;display:block;}
.sb-group-head:hover .sb-chev{opacity:1;background:rgba(127,127,127,.18);}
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
