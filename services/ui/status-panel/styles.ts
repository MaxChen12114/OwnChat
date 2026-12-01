/**
 * The status panel's injected stylesheet, verbatim from the wiring that used to carry it.
 *
 * Kept as one template literal so the CSS stays byte-identical: the panel is injected at the end of
 * head, and it declares its own host display rather than relying on the old mobile bottom-sheet
 * rules. Two comment blocks document the decisions that still matter — the two display fixes from
 * 2026-09-10 and the killed spinner animation under reduced motion.
 * @module services/ui/status-panel/styles
 */

/** The `<style>` element id; mount probes it so a remount never injects twice. */
export const SP_STYLE_ID = "statusPanelStyles";

/** The refresh cadence: only recomputes while the host is visible. */
export const SP_REFRESH_MS = 2000;

/** The host element id (right rail; the mobile shell moves this whole rail into its console). */
export const SP_HOST_ID = "statusPanelDesktop";

export const SP_CSS_TEXT = `
/* The injected stylesheet sits at the end of head, so the host declares its own display rather
   than relying on the old mobile bottom-sheet rules. */
.sp-host{padding:10px 12px calc(12px + env(safe-area-inset-bottom,0px));box-sizing:border-box;font-family:var(--chat-font-family,ui-sans-serif,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif);}
#statusPanelDesktop{display:flex;flex-direction:column;gap:10px;}
.sp-card{background:var(--bubble-ai,#141414);border:1px solid var(--border,#222);border-radius:14px;padding:12px 14px;box-sizing:border-box;}
.sp-row{display:flex;align-items:center;justify-content:space-between;gap:8px;}
.sp-title{font-size:11px;font-weight:700;letter-spacing:.06em;color:var(--muted,#9a9a9a);text-transform:uppercase;white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis;}
.sp-head{margin-bottom:1px;}
.sp-pct{font-size:11px;font-weight:600;color:var(--muted,#9a9a9a);font-variant-numeric:tabular-nums;}
.sp-big{font-size:19px;font-weight:800;color:inherit;font-variant-numeric:tabular-nums;letter-spacing:.01em;margin:2px 0 0;white-space:nowrap;}
.sp-ctxline{display:flex;align-items:center;gap:6px;margin-top:11px;padding-top:10px;border-top:1px solid var(--border,rgba(127,127,127,.16));}
.sp-ctx-lb{flex:none;font-size:10.5px;color:var(--muted,#9a9a9a);}
.sp-ctxline .sp-ctx-input{flex:1;min-width:0;}
.sp-ctxline .sp-ctx-auto{flex:none;}
.sp-bar{height:8px;border-radius:6px;background:rgba(127,127,127,.16);overflow:hidden;margin:8px 0 10px;}
.sp-bar-fill{height:100%;border-radius:6px;background:var(--accent,#7fa4c9);width:0;transition:width .5s ease,background .3s ease;}
.sp-cat{display:flex;align-items:center;gap:8px;padding:3px 0;font-size:12px;line-height:1.4;}
.sp-dot{width:8px;height:8px;border-radius:50%;flex:none;}
.sp-cat-name{opacity:.92;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.sp-cat-val{margin-left:auto;color:var(--muted,#9a9a9a);font-variant-numeric:tabular-nums;white-space:nowrap;}
.sp-kv{display:flex;justify-content:space-between;gap:10px;padding:3px 0;font-size:12px;line-height:1.5;}
.sp-kv .k{color:var(--muted,#9a9a9a);white-space:nowrap;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;}
.sp-kv .v{font-variant-numeric:tabular-nums;text-align:right;word-break:break-word;flex:none;max-width:62%;}
.sp-note{font-size:10.5px;line-height:1.55;color:var(--muted,#9a9a9a);margin-top:9px;opacity:.85;}
.sp-ctx-auto{background:transparent;border:none;color:var(--muted,#9a9a9a);cursor:pointer;font:inherit;font-size:10.5px;padding:2px 4px;border-radius:5px;text-decoration:underline;text-underline-offset:2px;}
.sp-ctx-auto:hover{color:inherit;background:rgba(127,127,127,.14);}
.sp-note code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px;background:rgba(127,127,127,.14);padding:1px 4px;border-radius:4px;word-break:break-all;}
.sp-empty{font-size:12px;color:var(--muted,#9a9a9a);padding:6px 0 2px;line-height:1.6;}
.sp-warn{color:var(--danger,#e8607d);}
/* Usage statistics: numbers, heatmap and trend. */
.sp-range{display:flex;gap:0;border:1px solid var(--border,rgba(127,127,127,.18));border-radius:7px;overflow:hidden;flex:none;}
.sp-range-btn{border:0;background:transparent;color:var(--muted,#9a9a9a);font:inherit;font-size:9.5px;line-height:1;padding:4px 7px;cursor:pointer;}
.sp-range-btn.on{background:rgba(127,127,127,.16);color:inherit;}
.sp-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin-top:10px;}
.sp-stat{min-width:0;background:rgba(127,127,127,.08);border-radius:9px;padding:7px 8px;box-sizing:border-box;}
.sp-stat.wide{grid-column:1/-1;}
.sp-stat b{display:block;font-size:15px;font-weight:800;line-height:1.2;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.sp-stat span{display:block;margin-top:2px;font-size:9.5px;line-height:1.3;color:var(--muted,#9a9a9a);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.sp-heat{display:grid;grid-template-rows:repeat(7,4px);grid-auto-flow:column;grid-auto-columns:4px;gap:2px;margin-top:11px;overflow:hidden;}
.sp-heat-i{width:4px;height:4px;border-radius:1px;background:rgba(127,127,127,.13);}
.sp-heat-i.l1{background:var(--accent,#7fa4c9);opacity:.2;}
.sp-heat-i.l2{background:var(--accent,#7fa4c9);opacity:.4;}
.sp-heat-i.l3{background:var(--accent,#7fa4c9);opacity:.68;}
.sp-heat-i.l4{background:var(--accent,#7fa4c9);opacity:1;}
.sp-heat-legend{display:flex;align-items:center;justify-content:flex-end;gap:3px;margin-top:4px;font-size:9px;color:var(--muted,#9a9a9a);}
.sp-heat-legend i{width:4px;height:4px;border-radius:1px;background:var(--accent,#7fa4c9);}
.sp-trend{display:block;width:100%;height:92px;margin-top:8px;overflow:visible;}
.sp-trend-grid{stroke:var(--border,rgba(127,127,127,.18));stroke-width:1;opacity:.55;}
.sp-trend-x{display:flex;justify-content:space-between;margin-top:2px;font-size:9px;color:var(--muted,#9a9a9a);}
.sp-legend{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:4px;font-size:9.5px;color:var(--muted,#9a9a9a);}
.sp-legend i{display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:3px;vertical-align:middle;}
.sp-sys summary{cursor:pointer;list-style:none;font-size:10.5px;color:var(--muted,#9a9a9a);}
.sp-sys summary::-webkit-details-marker{display:none;}
.sp-sys summary:before{content:"▸ ";}
.sp-sys[open] summary:before{content:"▾ ";}
.sp-sys .sp-kv{padding:2px 0;font-size:11px;}

@media (prefers-reduced-motion:reduce){.sp-bar-fill{transition:none;}}
`;
