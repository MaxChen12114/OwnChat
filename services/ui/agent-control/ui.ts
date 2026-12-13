/**
 * Shared presentation pieces of the agent control console: the linear icon set, the three tab
 * descriptors and the tab lookup.
 *
 * Why they are their own module: the shell builds the tab strip from {@link TABS}, and the pane
 * headers use the same records. Two copies would drift the first time a label changes. The SVG
 * strings are repository markup, so they parse through the one trusted icon sink.
 *
 * The owner's 2026-12-12 ruling made the console three pages with agents as the main line: the old
 * 工作会话 page folded into 智能体 (a conversation default model sits above the card library) and
 * 工作室协作 folded into 编排图 (the ordered chain and the director bits live beside the canvas).
 * @module services/ui/agent-control/ui
 */
import type { AgentControlTab } from "./state";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** One tab as the shell and the panes need it. */
export interface ControlTab {
  id: AgentControlTab;
  icon: keyof typeof AC_ICON;
  label: string;
}

/** Linear currentColor icons, the same visual family as the prompt editor. */
export function acSvg(d: string, size?: number): string {
  return (
    '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) +
    '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-3px;flex:none;">' +
    d + "</svg>"
  );
}

export const AC_ICON = {
  control: acSvg('<path d="M4 7h10M18 7h2M4 12h2M10 12h10M4 17h7M15 17h5"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="13" cy="17" r="2"/>', 17),
  characters: acSvg('<circle cx="12" cy="8.5" r="3.3"/><path d="M5.5 19.5a6.5 6.5 0 0 1 13 0"/>'),
  agents: acSvg('<rect x="4" y="6.5" width="16" height="13" rx="3"/><path d="M10 12h.01M14 12h.01"/><path d="M9.5 16h5"/><path d="M12 3.5v3"/>'),
  flow: acSvg('<rect x="3" y="4" width="6" height="5" rx="1.5"/><rect x="15" y="15" width="6" height="5" rx="1.5"/><path d="M9 6.5h4a2 2 0 0 1 2 2v6.5"/><path d="M15 17.5h-4a2 2 0 0 1-2-2V9"/>'),
  close: acSvg('<path d="M6 6l12 12M18 6L6 18"/>', 14),
};

/**
 * One authored icon as a node.
 * @param name - a key of {@link AC_ICON}.
 * @returns A detached fragment holding the SVG.
 */
export function acIcon(name: keyof typeof AC_ICON): DocumentFragment {
  return domSvc.htmlTrusted(AC_ICON[name], "icon:repository-table");
}

export const TABS: ControlTab[] = [
  { id: "agents", icon: "agents", label: "智能体" },
  { id: "characters", icon: "characters", label: "角色卡" },
  // The merged orchestration page: the canvas on wide screens, the reporting chain and the director
  // bits on every width. Order is the owner's 2026-12-12 ruling: agents → characters → flow.
  { id: "flow", icon: "flow", label: "编排图" },
];

/**
 * Resolve a tab id.
 * @param id - the requested tab id.
 * @returns The descriptor, or null when the id is unknown.
 */
export function findTab(id: string): ControlTab | null {
  for (let i = 0; i < TABS.length; i++) if (TABS[i].id === id) return TABS[i];
  return null;
}
