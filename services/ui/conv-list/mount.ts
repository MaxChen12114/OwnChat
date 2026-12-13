/**
 * The sidebar mount: the "对话" section title plus the `#convList` element at the top of the nav.
 *
 * Backstory: the old "multi-open chat" was a modal and conversations were slotted per character card,
 * so only the current character's sessions were visible (none in multi-agent mode), and the sidebar
 * "new conversation" button just wiped all history. This module provides a proper, always-on list.
 * The foldable group wrapper is sidebar-groups.js's job — the mount only inserts a plain
 * `.sidebar-section-title` + content.
 * @module services/ui/conv-list/mount
 */
import type { ConvListDeps, ConvListEl } from "./deps";
import type { ConvListState } from "./state";
import { CL_LIST_ID, CL_STYLE_ID, convListCss } from "./styles";

/** The mount port: idempotent, and null while the sidebar itself is missing. */
export interface ConvListMount {
  mount(): ConvListEl | null;
}

/**
 * Build the mount over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @param state - the mounted list element lives here (a second mount is a no-op).
 * @returns The mount port.
 */
export function createConvListMount(deps: ConvListDeps, state: ConvListState): ConvListMount {
  function ensureCss(): void {
    if (deps.byId(CL_STYLE_ID)) return;
    const style = deps.make("style");
    style.id = CL_STYLE_ID;
    style.textContent = convListCss();
    const head = deps.doc.head || deps.doc.documentElement;
    head.appendChild(style);
  }

  function mount(): ConvListEl | null {
    ensureCss();
    if (state.listEl && state.listEl.parentNode) return state.listEl;
    const nav = deps.q("#leftSidebar .sidebar-nav") || deps.q(".sidebar-nav");
    if (!nav) return null;
    const title = deps.make("div");
    title.className = "sidebar-section-title";
    title.textContent = deps.t("convList.section.title");
    const list = deps.make("div");
    list.className = "conv-list";
    list.id = CL_LIST_ID;
    state.listEl = list;
    // Top of the nav: conversation switching is the most-used navigation; sidebar-groups.js wraps
    // it into the foldable group afterwards.
    nav.insertBefore(list, nav.firstChild);
    nav.insertBefore(title, list);
    return list;
  }

  return { mount: mount };
}
