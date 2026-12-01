/**
 * Shared presentation pieces of the prompt editor: the linear icon set, the three tab descriptors,
 * the two escapers every generated fragment goes through, and the tab lookup.
 *
 * Why they are their own module: the shell builds the tab strip from {@link TABS}, each pane builds
 * its panel header from the same records, and every row/editor string is assembled with
 * {@link escapeHtml}. Three copies would drift the first time a label changes.
 * @module services/ui/prompt-editor/ui
 */

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** One tab as the shell and the panes need it. `desc` is rendered by the pane that owns it. */
export interface EditorTab {
  id: string;
  /** A key into {@link UE_ICON}; panes render it with {@link ueIcon}. */
  icon: keyof typeof UE_ICON;
  label: string;
  desc: string;
}

// 4.59 linear icons: the editor title and every tab use the site-wide currentColor SVG set
// (replacing emoji, dropping the v0 skeleton corner badge).
export function ueSvg(d: string, size?: number): string {
  return (
    '<svg viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) +
    '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-3px;flex:none;">' +
    d + "</svg>"
  );
}

/**
 * One authored icon as a node: the editor’s SVG table is repository markup, so it parses at the
 * one trusted sink instead of being concatenated into an HTML string.
 * @param name - a key of {@link UE_ICON} / {@link UE_A}.
 * @returns A detached fragment holding the SVG.
 */
export function ueIcon(name: keyof typeof UE_ICON | keyof typeof UE_A): DocumentFragment {
  return domSvc.htmlTrusted(UE_ICON[name] || UE_A[name], "icon:repository-table");
}

export const UE_ICON = {
  wrench: ueSvg('<path d="M4 7h10M18 7h2M4 12h2M10 12h10M4 17h7M15 17h5"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="13" cy="17" r="2"/>', 17),
  preset: ueSvg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/>'),
  character: ueSvg('<circle cx="12" cy="8.5" r="3.3"/><path d="M5.5 19.5a6.5 6.5 0 0 1 13 0"/>'),
  world: ueSvg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17"/><path d="M12 3.5c2.6 2.4 2.6 14.6 0 17M12 3.5c-2.6 2.4-2.6 14.6 0 17"/>'),
};

// 4.60 de-emoji: toolbar buttons, section titles and placeholders all use linear currentColor SVG.
export const UE_A = {
  plus: ueSvg('<path d="M12 5v14M5 12h14"/>', 15),
  reload: ueSvg('<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/>', 15),
  code: ueSvg('<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>', 15),
  folder: ueSvg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', 15),
  imp: ueSvg('<path d="M12 3v12"/><path d="M8 11l4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>', 15),
  exp: ueSvg('<path d="M12 15V3"/><path d="M8 7l4-4 4 4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>', 15),
  pencil: ueSvg('<path d="M4 20h4l10-10-4-4L4 16z"/><path d="M14 6l4 4"/>', 14),
  close: ueSvg('<path d="M6 6l12 12M18 6L6 18"/>', 14),
  grip: ueSvg('<circle cx="9" cy="6" r="1.3"/><circle cx="15" cy="6" r="1.3"/><circle cx="9" cy="12" r="1.3"/><circle cx="15" cy="12" r="1.3"/><circle cx="9" cy="18" r="1.3"/><circle cx="15" cy="18" r="1.3"/>', 14),
  chevron: ueSvg('<path d="M9 6l6 6-6 6"/>', 14),
  file: ueSvg('<path d="M7 3.5h7L18.5 8v12.5H7z"/><path d="M14 3.5V8h4.5"/>', 14),
};

export const TABS: EditorTab[] = [
  {
    id: "preset",
    icon: "preset",
    label: "指令模块",
    desc: "编辑每轮注入 system 的附加指令（基座提示词之后的语调/任务约束层）。带仓库文件名的条目来自 src/prompts/presets/（库），你可以改名、改内容、停用或新建；点「从库重载」把库里新增的条目拉进来（同名会被库原文覆盖）。",
  },
  {
    id: "character",
    icon: "character",
    label: "角色",
    desc: "编辑角色卡的完整字段（身份/背景、场景、性格、说话方式、行为铁则、示例对话），支持导入 SillyTavern V2 卡与 PNG 卡。与左栏「角色卡」是同一份数据（都存本机 IndexedDB）：左栏负责快速切换，这里负责集中管理与导入导出。",
  },
  {
    id: "world",
    icon: "world",
    label: "设定集",
    // The pane keeps its own inline description; duplicating it here would drift.
    desc: "",
  },
];

export function escapeHtml(s: unknown): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c);
}

export function escapeAttr(s: unknown): string {
  return escapeHtml(s);
}

export function findTab(id: string): EditorTab | null {
  for (const t of TABS) if (t.id === id) return t;
  return null;
}
