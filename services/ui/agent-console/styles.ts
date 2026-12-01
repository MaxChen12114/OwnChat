/**
 * The agent console's icons and stylesheet.
 *
 * Split from the apply loop because the CSS is 60 lines of presentation with no decisions in it,
 * and because the style element must be injected once per page no matter how often the console is
 * mounted. The class names are the contract with `public/styles.css` and the mobile shell (the
 * timeline rows are measured there), so the strings are byte-identical to the old wiring.
 * @module services/ui/agent-console/styles
 */
import type { ConsoleDom } from "./deps";
import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** One inline icon factory: a parsed SVG fragment, built when a row needs it. */
export type ConsoleIcon = () => DocumentFragment;

/**
 * Inline icons; stroke is currentColor so the console inherits the surrounding theme.
 *
 * Each entry is a factory, not a string: the markup is repository-authored and static, so it parses
 * through `htmlRaw`, and parsing happens at row-build time because the `domSvc` bridge only exists
 * after boot (a top-level parse would run before the page has the primitive).
 */
export const CONSOLE_SVG: Readonly<Record<"spin" | "check" | "cross" | "denied" | "caret" | "sub", ConsoleIcon>> = {
  spin: () => domSvc.htmlRaw('<svg class="ac-spin" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M7 1.5 A5.5 5.5 0 1 1 1.5 7" stroke-linecap="round"/></svg>'),
  check: () => domSvc.htmlRaw('<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="2.5,7.5 5.5,10.5 11.5,4" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  cross: () => domSvc.htmlRaw('<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="3.5" y1="3.5" x2="10.5" y2="10.5" stroke-linecap="round"/><line x1="10.5" y1="3.5" x2="3.5" y2="10.5" stroke-linecap="round"/></svg>'),
  denied: () => domSvc.htmlRaw('<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="5"/><line x1="3.5" y1="3.5" x2="10.5" y2="10.5"/></svg>'),
  caret: () => domSvc.htmlRaw('<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6"><polyline points="3,2 7,5 3,8" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  sub: () => domSvc.htmlRaw('<svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5"><polyline points="4,3 4,11 12,11"/><polyline points="9,8 12,11 9,14"/></svg>'),
};

/** One style element per page, no matter how many consoles mount. */
let styled = false;

/** The console's full stylesheet, verbatim from the classic wiring. */
const CONSOLE_CSS = `
.agent-console{font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;color:inherit;display:flex;flex-direction:column;gap:8px;padding:2px;flex:1 1 auto;min-height:0;max-height:100%}
.ac-header{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:9px;background:var(--bg,#1b1b1f);border-bottom:1px solid var(--border,rgba(127,127,127,.22))}
.ac-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:currentColor;opacity:.45}
.ac-dot--thinking{background:#4d8dff;opacity:1;animation:acPulse 1.1s ease-in-out infinite}
.ac-dot--tool{background:#f59f00;opacity:1;animation:acPulse 1.1s ease-in-out infinite}
.ac-dot--perm{background:#ffd43b;opacity:1;animation:acPulse 1.1s ease-in-out infinite}
.ac-dot--done{background:#51cf66;opacity:1}
.ac-dot--error{background:#ff6b6b;opacity:1}
.ac-dot--warn{background:#ffa94d;opacity:1}
@keyframes acPulse{0%,100%{opacity:1}50%{opacity:.25}}
.ac-status-label{flex:1 1 auto;min-width:0;font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ac-time{flex:0 0 auto;font-variant-numeric:tabular-nums;opacity:.55;font-size:12px}
.ac-stop{flex:0 0 auto;font-size:11.5px;padding:3px 10px;border-radius:7px;border:1px solid var(--ag-border,rgba(127,127,127,.35));background:transparent;color:inherit;cursor:pointer}
.ac-stop:hover{background:rgba(255,107,107,.15);border-color:#ff6b6b}
.ac-stop:disabled{opacity:.4;cursor:default}
.ac-timeline{display:flex;flex-direction:column;gap:5px;flex:1 1 auto;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch}
.ac-timeline > *{flex:0 0 auto}/* 2026-11-10: 时间线定高后子项默认会被 flex-shrink 压扁（步骤卡片 40px→3px，只剩 round 行）；禁止收缩，改成时间线内部滚动 */
.ac-round{font-size:11px;opacity:.45;text-align:center;letter-spacing:.04em;margin:2px 0}
.ac-step{border:1px solid rgba(127,127,127,.20);border-radius:9px;overflow:hidden}
.ac-step__head{display:flex;align-items:center;gap:8px;padding:7px 10px}
.ac-step--has-body>.ac-step__head{cursor:pointer}
.ac-step--has-body>.ac-step__head:hover{background:var(--ag-hover,rgba(127,127,127,.07))}
.ac-step__icon{display:inline-flex;align-items:center;flex:0 0 auto}
.ac-step--running .ac-step__icon{color:#f59f00}
.ac-step--done .ac-step__icon{color:#51cf66}
.ac-step--error .ac-step__icon{color:#ff6b6b}
.ac-step--denied .ac-step__icon{color:#adb5bd}
.ac-step__name{flex:1 1 auto;min-width:0;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ac-step__dur{flex:0 0 auto;font-size:11px;opacity:.55;font-variant-numeric:tabular-nums}
.ac-step__caret{flex:0 0 auto;display:inline-flex;opacity:.5;transition:transform .15s}
.ac-step.is-open .ac-step__caret{transform:rotate(90deg)}
.ac-step__body{display:none;padding:0 10px 10px}
.ac-step.is-open .ac-step__body{display:block}
.ac-step__body pre{margin:0;white-space:pre-wrap;word-break:break-word;font:11.5px/1.5 ui-monospace,Menlo,Consolas,monospace;background:var(--ag-surface,rgba(127,127,127,.10));padding:8px;border-radius:7px;max-height:180px;overflow:auto}
.ac-step__err{color:#ff8787}
.ac-sub{font-size:12px;opacity:.7;display:flex;align-items:center;gap:6px;padding:2px 4px}
.ac-sub__icon{display:inline-flex;flex:0 0 auto;opacity:.7}
.ac-perm{border:1px solid #ffd43b;background:rgba(255,212,59,.12);border-radius:9px;padding:9px 10px;transition:opacity .18s ease,transform .18s ease}
.ac-perm__title{font-weight:600;font-size:12.5px}
.ac-perm__args{margin:7px 0 0;white-space:pre-wrap;word-break:break-word;font:11.5px/1.5 ui-monospace,Menlo,Consolas,monospace;background:var(--ag-surface,rgba(127,127,127,.12));padding:8px;border-radius:7px;max-height:140px;overflow:auto}
.ac-perm__btns{display:flex;gap:8px;margin-top:9px}
.ac-perm__btns button{flex:1 1 0;padding:6px 0;border-radius:8px;border:0;cursor:pointer;font-weight:600;font-size:12.5px}
.ac-perm__yes{background:#ffd43b;color:#1a1d23}
.ac-perm__no{background:rgba(127,127,127,.22);color:inherit}
.ac-perm__note{margin-top:7px;font-size:11.5px;opacity:.65}
.ac-note{font-size:11.5px;opacity:.6;border-left:2px solid var(--border,rgba(127,127,127,.35));padding:2px 8px;margin:0 0 0 4px;white-space:pre-wrap;word-break:break-word;}
.ac-perm.is-resolved{opacity:.7}
.ac-perm.is-resolved.is-leaving{opacity:0;transform:translateY(-4px);pointer-events:none}
.ac-final{border-top:1px solid rgba(127,127,127,.20);padding:9px 4px 2px}
.ac-final__label{font-size:11px;opacity:.5;letter-spacing:.04em;margin-bottom:4px}
.ac-final__text{font-size:12.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.ac-spin{animation:acSpin .9s linear infinite}
@keyframes acSpin{to{transform:rotate(360deg)}}
`;

/**
 * Inject the stylesheet once per page.
 * @param dom - the document port; a missing `<head>` skips injection (the console still works).
 */
export function injectConsoleStyles(dom: ConsoleDom): void {
  if (styled) return;
  styled = true;
  const head = dom.head();
  if (!head) return;
  const styleEl = dom.make("style");
  styleEl.textContent = CONSOLE_CSS;
  head.appendChild(styleEl);
}
