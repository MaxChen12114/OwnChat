/**
 * The chip-panel stylesheet, verbatim from the wiring that used to carry it.
 *
 * Three display fixes and two rewrites are recorded in the original comments and kept:
 *  - 2026-09-10: an uncapped bar pushed the composer off-screen (max-height + overflow-y), long CJK
 *    runs without spaces overflowed the chips (word-break/overflow-wrap), and a hardcoded lavender
 *    clashed on every non-default theme (theme variables).
 *  - 2026-09-12: translucent rgba fallbacks blended into themes without `--card`/`--accent`, so the
 *    panel became an opaque surface with a solid border, a shadow and a higher z-index.
 *  - 2026-11-10 (owner request, ZCode-style): the chip wrap became a panel with a title row,
 *    numbered full-width options and a bottom action bar.
 * @module services/ui/choices/styles
 */

/** The panel element id (also the "one bar at a time" key: `clearChoices` removes it). */
export const CH_BAR_ID = "omniChoicesBar";

/** The `<style>` element id; `ensureStyle` probes it so a re-render never injects twice. */
export const CH_STYLE_ID = "omniChoicesStyle";

/** The stylesheet body, assembled in the old array order so the cascade is unchanged. */
export function choicesCss(): string {
  return [
    // Rounded corners at 14px because 999px turns elliptical on multi-line chips.
    "#" + CH_BAR_ID + "{position:relative;z-index:30;flex:0 0 100%;width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:10px 10px 8px;margin:0 0 8px;border-radius:14px;background:var(--surface-2,#1c1c22);border:1px solid var(--border,rgba(127,127,127,.35));box-shadow:0 10px 30px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.04);max-height:38vh;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;animation:ocFade .18s ease;pointer-events:auto;}",
    "@keyframes ocFade{from{opacity:0;transform:translateY(4px);}to{opacity:1;transform:none;}}",
    "#" + CH_BAR_ID + " .oc-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px 4px;}",
    "#" + CH_BAR_ID + " .oc-title{font-size:11.5px;font-weight:650;letter-spacing:.04em;color:var(--muted,#9a9a9a);}",
    "#" + CH_BAR_ID + " .oc-hint{font-size:11px;opacity:.55;}",
    ".oc-chip{display:flex;align-items:center;gap:9px;width:100%;box-sizing:border-box;font-size:13px;line-height:1.4;padding:9px 10px;border-radius:10px;cursor:pointer;border:1px solid var(--border-soft,rgba(127,127,127,.3));background:rgba(127,127,127,.08);color:inherit;transition:background .15s,border-color .15s;text-align:left;white-space:normal;word-break:break-word;overflow-wrap:anywhere;pointer-events:auto;}",
    ".oc-chip:hover{background:rgba(127,127,127,.18);border-color:var(--accent,#7b82e8);}",
    ".oc-chip:active{transform:scale(.995);}",
    ".oc-idx{flex:none;width:18px;height:18px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:650;background:var(--accent-soft,rgba(127,127,127,.16));color:var(--accent,#7b82e8);}",
    "#" + CH_BAR_ID + " .oc-foot{display:flex;flex-wrap:wrap;gap:4px;padding-top:5px;margin-top:2px;border-top:1px solid var(--border-soft,rgba(127,127,127,.18));}",
    ".oc-chip.oc-meta{display:inline-flex;width:auto;gap:6px;padding:6px 10px;border-style:solid;border-color:transparent;background:transparent;font-size:12px;color:var(--muted,#9a9a9a);}",
    ".oc-chip.oc-meta:hover{background:rgba(127,127,127,.14);border-color:transparent;color:inherit;}",
    ".oc-chip .oc-ico{display:inline-flex;vertical-align:-2px;margin-right:6px;}",
    ".oc-chip .oc-ico svg{width:13px;height:13px;display:block;}",
    "html[data-theme=\"glass\"] #" + CH_BAR_ID + "{background:rgba(255,255,255,.90);border-color:rgba(255,255,255,.8);-webkit-backdrop-filter:blur(20px) saturate(170%);backdrop-filter:blur(20px) saturate(170%);box-shadow:0 14px 40px rgba(30,60,90,.18),inset 0 1px 0 rgba(255,255,255,.9);}",
    "html[data-theme=\"glass\"] .oc-chip{background:rgba(15,30,60,.05);border-color:rgba(15,30,60,.10);}",
    "html[data-theme=\"glass\"] .oc-chip:hover{background:rgba(63,111,143,.10);border-color:var(--accent,#3f6f8f);}",
    "html[data-theme=\"glass\"] #" + CH_BAR_ID + " .oc-title{color:#5a6b78;}",
  ].join("");
}

/** 2026-09-14: linear SVG icons for the three fixed actions — the old ✍️ (U+270D + FE0F) rendered
 * as emoji on most platforms, clashing with the site's linear-icon language. */
export const CH_META_ICONS: Record<string, string> = {
  "__compose__": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l4-1 9.6-9.6a2 2 0 0 0-2.8-2.8L5.4 16z"/><path d="M13.5 6.3l4.2 4.2"/></svg>',
  "__continue__": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13"/><path d="M13 7l5 5-5 5"/></svg>',
  "__another__": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h9a4 4 0 0 1 4 4v6"/><path d="M14 14l3 3 3-3"/></svg>',
};

/** One meta action row definition (`value` doubles as the icon key). */
export interface MetaAction {
  /** Prompt-time value; for the three built-ins it is also the text sent as the user's message. */
  label?: string;
  /** Catalog key for the visible label; the built-in bar carries keys, custom callers carry text. */
  labelKey?: string;
  value: string;
  icon?: string;
}

/** The default bottom action bar: continue / another direction / compose. */
export const CH_DEFAULT_META: MetaAction[] = [
  { labelKey: "choices.meta.continue", value: "继续", icon: CH_META_ICONS.__continue__ },
  { labelKey: "choices.meta.another", value: "换一个走向，给我新的发展", icon: CH_META_ICONS.__another__ },
  { labelKey: "choices.meta.compose", value: "__compose__", icon: CH_META_ICONS.__compose__ },
];
