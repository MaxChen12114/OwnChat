/**
 * The panel's self-injected stylesheet.
 *
 * One block, shared by the collapsed bubble capsule and the document transcript: the two differ only
 * in which child spans they show (`.ags-doc-sum` / `.ags-think-sum` are hidden in bubble mode), so a
 * single stylesheet keeps both presentations from drifting apart. The `@media (prefers-reduced-motion)`
 * block is part of the contract, not decoration: the running spinner is the only animation and it
 * must stop for users who asked it to.
 * @module services/agent/steps/css
 */
import type { StepsDeps } from "./deps";

/** The `<style>` id; also the "already injected" marker. */
export const STEPS_STYLE_ID = "agentStepsStyles";

/** The stylesheet text, verbatim from the classic wiring. */
export const STEPS_CSS_TEXT = `
.ags-wrap{display:flex;flex-direction:column;gap:6px;max-width:100%;margin:0 0 8px;}
.ags-panel{border:1px solid var(--border,rgba(127,127,127,.22));border-radius:12px;background:var(--ag-hover,rgba(127,127,127,.05));overflow:hidden;}
.ags-hd{display:flex;align-items:center;gap:8px;padding:8px 11px;cursor:pointer;user-select:none;font-size:12.5px;}
.ags-hd:hover{background:var(--ag-hover,rgba(127,127,127,.09));}
.ags-hico{flex:none;display:inline-flex;width:14px;height:14px;align-items:center;justify-content:center;}
.ags-hico svg{width:14px;height:14px;}
.ags-panel[data-state="run"] .ags-hico{color:#7fb3d5;animation:agsSpin 1.1s linear infinite;}
.ags-panel[data-state="done"] .ags-hico{color:#5ec98a;}
.ags-panel[data-state="err"] .ags-hico{color:#e8607d;}
.ags-panel[data-state="aborted"] .ags-hico{color:#f5a524;}
.ags-htx{flex:none;font-weight:600;color:inherit;}
/* Document presentation swaps the bubble summary for category counts; the base hides those
   document-only spans so the bubble capsule keeps its existing header. */
.ags-doc-sum,.ags-think-sum{display:none;}
.ags-hnames{flex:1;min-width:0;color:var(--muted,#9a9a9a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px;opacity:.9;}
.ags-hms{flex:none;color:var(--muted,#9a9a9a);font-size:11px;font-variant-numeric:tabular-nums;opacity:.9;}
.ags-hchev{flex:none;display:inline-flex;align-items:center;color:var(--muted,#9a9a9a);transition:transform .18s ease;}
.ags-hchev svg{width:12px;height:12px;display:block;}
.ags-panel.open .ags-hchev{transform:rotate(90deg);}
.ags-bd{display:none;padding:2px 11px 10px;border-top:1px solid var(--border,rgba(127,127,127,.16));}
.ags-panel.open .ags-bd{display:block;}
/* A round = one wrapper block: the round label, that round's thinking, preamble and tool rows, in
   timeline order. */
.ags-rw{padding:5px 0 2px;}
.ags-rw + .ags-rw{border-top:1px dashed var(--border,rgba(127,127,127,.16));margin-top:3px;}
.ags-round{font-size:10.5px;font-weight:600;letter-spacing:.06em;color:var(--muted,#9a9a9a);opacity:.7;text-transform:uppercase;}
/* Thinking: collapsible via its title row; open while running, collapsed by setPanelDone. */
.ags-think{padding:4px 0 2px;}
.ags-think-hd{display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;padding:3px 2px;border-radius:6px;}
.ags-think-hd:hover{background:var(--ag-hover,rgba(127,127,127,.09));}
.ags-think-lb{font-size:10.5px;font-weight:600;letter-spacing:.06em;color:var(--muted,#9a9a9a);opacity:.7;text-transform:uppercase;}
.ags-think-hd .ags-caret{flex:none;display:inline-flex;align-items:center;color:var(--muted,#9a9a9a);transition:transform .15s;}
.ags-think-hd .ags-caret svg{width:11px;height:11px;display:block;}
.ags-think.open .ags-think-hd .ags-caret{transform:rotate(90deg);}
.ags-think-tx{display:none;font-size:12.5px;line-height:1.62;color:inherit;opacity:.78;white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;padding:3px 2px 0;border-left:2px solid var(--border,rgba(127,127,127,.18));margin:2px 0 2px 3px;padding-left:9px;}
.ags-think.open .ags-think-tx{display:block;}
.ags-preamble{font-size:12.5px;line-height:1.62;color:inherit;opacity:.88;padding:5px 0 3px;white-space:pre-wrap;}
/* A tool call is one flat row (a bordered box here was the "bubble inside a bubble"); hover tint. */
.ags-step{border-radius:7px;font-size:12.5px;margin:2px 0;}
.ags-head{display:flex;align-items:center;gap:7px;padding:5px 6px;cursor:pointer;user-select:none;border-radius:7px;}
.ags-head:hover{background:var(--ag-surface,rgba(127,127,127,.10));}
.ags-ico{flex:none;display:inline-flex;width:13px;height:13px;align-items:center;justify-content:center;opacity:.85;}
.ags-ico svg{width:13px;height:13px;}
.ags-step[data-state="run"] .ags-ico{color:#7fb3d5;animation:agsSpin 1.1s linear infinite;}
.ags-step[data-state="done"] .ags-ico{color:#5ec98a;}
.ags-step[data-state="err"] .ags-ico{color:#e8607d;}
.ags-name{flex:none;font-weight:600;font-family:ui-monospace,Menlo,Consolas,monospace;}
.ags-brief{flex:1;min-width:0;color:var(--muted,#9a9a9a);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Menlo,Consolas,monospace;}
.ags-meta{flex:none;color:var(--muted,#9a9a9a);font-size:11px;font-variant-numeric:tabular-nums;opacity:.9;}
.ags-caret{flex:none;display:inline-flex;align-items:center;color:var(--muted,#9a9a9a);transition:transform .15s;}
.ags-caret svg{width:11px;height:11px;display:block;}
.ags-step.open .ags-caret{transform:rotate(90deg);}
/* Expanded detail: a thin left rule plus indent, still flat -- no nested box. */
.ags-body{display:none;padding:2px 0 6px 22px;}
.ags-step.open .ags-body{display:block;}
.ags-label{font-size:10.5px;font-weight:600;letter-spacing:.06em;color:var(--muted,#9a9a9a);opacity:.7;margin:7px 0 4px;text-transform:uppercase;}
.ags-body pre{margin:0;padding:8px 10px;border-radius:8px;background:var(--ag-surface,rgba(127,127,127,.10));max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:11.5px/1.6 ui-monospace,Menlo,Consolas,monospace;color:inherit;border-left:2px solid var(--border,rgba(127,127,127,.18));}
.ags-body pre code{background:none;border:0;padding:0;font:inherit;}
.ags-errtx{color:#e8607d;}
@keyframes agsSpin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.ags-panel[data-state="run"] .ags-ico,.ags-step[data-state="run"] .ags-ico{animation:none;}.ags-hchev,.ags-caret{transition:none;}}
`;

/**
 * Inject the stylesheet once; the panel may be built from three entry points (history, live,
 * replay), and each of them may be the first.
 * @param deps - the resolved dependency object.
 */
export function ensureStepsCss(deps: StepsDeps): void {
  const dom = deps.dom;
  if (dom.byId(STEPS_STYLE_ID)) return;
  const s = dom.make("style");
  s.id = STEPS_STYLE_ID;
  s.textContent = STEPS_CSS_TEXT;
  const head = dom.head() || dom.root();
  if (head) head.appendChild(s);
}
