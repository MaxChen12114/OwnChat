// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/status-panel.ts (the
// formatting, the window lookup, the manual-limit parser, the snapshot and the four section
// builders) plus the typed factories under services/ui/status-panel/: styles.ts (the injected
// stylesheet and its three constants), context.ts (manual > detected > default, and the snapshot
// sources) and render.ts (skeleton, mount, section signature cache, refresh loop). deps.ts is the
// one file that reads the document, the `cfw_ctx_window_v1` key and the sibling services.
//
// One host by design: #statusPanelDesktop lives in the right rail, and the mobile shell moves that
// whole rail into its console. The refresh strategy is the cost-widget pattern: a 2s interval that
// only recomputes while the host is visible, plus immediate refresh on storage/focus/visibility/tab
// changes. The estimation note stays honest: the client only sees the payload blocks it assembles.
(function () {
  "use strict";

  initStatusPanel();
})();


declare const initStatusPanel: () => void;
export type {};
