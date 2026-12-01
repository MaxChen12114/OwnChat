// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/choices.ts (the [选项]
// block parser, the bullet stripper, option normalization and the scan gate) plus the typed
// factories under services/ui/choices/: styles.ts (the stylesheet and the three fixed meta
// actions), panel.ts (mount anchor, send fallback chain, chip construction), scan.ts (bubble
// TreeWalker strip, latest-row scan, observer loop) and product.ts (the facade). deps.ts is the one
// file that reads the document, the timers, the observer and `appSvc.sendOne`.
//
// Shared by three entry paths: ① normal chat with agents off — a MutationObserver scans the latest
// finished AI bubble for [选项] tags (autoScan); ② agent mode / autopilot — the offer_choices tool
// or the pause exits call renderChoices explicitly; ③ anywhere — parseAndRender(raw, opts) parses
// and renders in one step. The "already mounted" guard is the old file's first line.
(function () {
  "use strict";
  if (window.hostApi.service("choicesSvc")) return;

  initChoices();
})();


declare const initChoices: () => void;
export type {};
