/**
 * The conversation list's stylesheet and its one layout constant.
 *
 * 2026-09-14 slimming: this used to be the visually heaviest part of the sidebar (dashed borders,
 * large text, 26px avatars, dark fills). Now one notch lighter — the "new conversation" row lost its
 * dashed border and went muted (brightens on hover); row height/avatar/font tightened.
 * @module services/ui/conv-list/styles
 */

/** The `<style>` element id; the mount probes it. */
export const CL_STYLE_ID = "convListStyles";

/** The list's max height inside the sidebar group. */
export const CL_LIST_MAX = "40vh";

/** The list element id (`#convList`; the group wrapper is sidebar-groups.js's job). */
export const CL_LIST_ID = "convList";

export function convListCss(): string {
  return `
/* 2026-12-12（所有者修正）：最近会话行不再画 1px 卡片描边 —— 只保留 hover/active 高亮。
   菜单按钮（工作台/资源/新建会话）继续走 .sb-row 的描边卡片，两种行分工明确。 */
.conv-list{display:flex;flex-direction:column;gap:6px;max-height:${CL_LIST_MAX};overflow-y:auto;overscroll-behavior:contain;padding:1px 0 3px;}
.conv-list::-webkit-scrollbar{width:6px;}
.conv-list::-webkit-scrollbar-thumb{background:var(--fill-subtle,rgba(127,127,127,.3));border-radius:3px;}
.conv-new{width:100%;box-sizing:border-box;color:inherit;font-size:15px;font-weight:600;text-align:left;}
.conv-new:hover{color:inherit;}
.conv-new svg{width:20px;height:20px;stroke-width:2;flex:none;opacity:.85;}
.conv-item{display:flex;align-items:center;gap:10px;min-height:46px;padding:5px 10px;border:0;border-radius:12px;background:transparent;cursor:pointer;transition:background-color .15s ease,color .15s ease;position:relative;}
.conv-item:hover:not(.active){background:var(--ctl-fill-hover,rgba(127,127,127,.09));}
.conv-item.active{background:var(--accent-soft,rgba(127,127,127,.13));}
.conv-item.active .conv-name,
.conv-item.active .conv-avatar{color:var(--dg-accent-text,var(--accent,#7fa4c9));}
.conv-item.active .conv-name{font-weight:700;}
.conv-avatar{flex:none;width:22px;height:22px;border-radius:50%;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;background:var(--fill-subtle,rgba(127,127,127,.14));font-size:12px;line-height:1;}
.conv-avatar img{width:100%;height:100%;object-fit:cover;display:block;}
.conv-avatar svg{width:12px;height:12px;opacity:.6;}
.conv-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;}
.conv-top{display:flex;align-items:baseline;gap:6px;min-width:0;}
.conv-name{flex:1;min-width:0;font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.conv-time{flex:none;font-size:10.5px;color:var(--muted,#9a9a9a);font-variant-numeric:tabular-nums;}
.conv-run{flex:none;width:6px;height:6px;border-radius:50%;background:var(--accent,#7fa4c9);box-shadow:0 0 0 3px var(--accent-soft,rgba(127,164,201,.14));}
.conv-prev{font-size:11.5px;color:var(--muted,#9a9a9a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.3;}
.conv-more{flex:none;width:22px;height:22px;border:none;border-radius:6px;background:transparent;color:inherit;cursor:pointer;font-size:13px;line-height:1;padding:0;opacity:0;transition:opacity .15s,background .15s;}
.conv-item:hover .conv-more{opacity:.55;}
.conv-more:hover{opacity:1 !important;background:var(--fill-subtle,rgba(127,127,127,.2));}
.conv-rename{width:100%;box-sizing:border-box;font:inherit;font-size:12px;font-weight:600;padding:2px 5px;border-radius:6px;border:1px solid var(--btn-bg,rgba(127,127,127,.4));background:var(--fill-subtle,rgba(127,127,127,.12));color:inherit;}
.conv-rename:focus{outline:none;}
.conv-empty{font-size:11px;color:var(--muted,#9a9a9a);padding:5px 8px;line-height:1.5;}
.conv-menu{position:fixed;z-index:9995;min-width:112px;padding:4px;border-radius:10px;background:var(--bubble-ai,#16161e);border:1px solid var(--border,rgba(127,127,127,.3));box-shadow:0 12px 32px rgba(0,0,0,.35);display:flex;flex-direction:column;gap:1px;}
.conv-menu button{display:block;width:100%;text-align:left;padding:7px 10px;border:none;border-radius:7px;background:transparent;color:inherit;font:inherit;font-size:12.5px;cursor:pointer;}
.conv-menu button:hover{background:var(--fill-subtle,rgba(127,127,127,.16));}
.conv-menu button.danger{color:#e8607d;}
.conv-menu button.danger:hover{background:rgba(232,96,125,.16);}
`;
}

/** The two inline linear icons the rows reuse. */
export const CL_ICON_NEW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
export const CL_ICON_CHAT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-9l-4.5 3.5V16.5H4A1.5 1.5 0 0 1 2.5 15V7A1.5 1.5 0 0 1 4 5.5z"/></svg>';
