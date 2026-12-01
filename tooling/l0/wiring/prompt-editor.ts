/**
 * tooling/l0/wiring/prompt-editor.js — the prompt editor's single browser adapter.
 *
 * The editor (services/ui/prompt-editor.ts plus the factories under services/ui/prompt-editor/)
 * touches no `window` service, no `localStorage` token and no document root itself;
 * `resolvePromptEditorDeps` is the only reader. This file does the other half of the seam: resolve
 * the dependencies, mount the product, and publish the frozen facade the rest of the page opens.
 *
 * The `hostApi.has("promptEditor")` guard is the old idempotence rule: a second copy of this
 * script (a lazy re-include in the shell) must not mount a second modal over the live one.
 */
(function () {
  "use strict";

  if (window.hostApi.has("promptEditor")) return;

  var editor = initPromptEditor(resolvePromptEditorDeps());

  // Frozen facade: settings.js calls refresh() after writing localStorage, the sidebar opens a tab.
  window.hostApi.provide("promptEditor", {
    open: editor.open,
    close: editor.close,
    switchTab: editor.switchTab,
    // Force a redraw of the current pane (settings.js calls this after writing LS).
    refresh: editor.refresh,
  });
})();

import type * as PromptEditorDeps from "../../../services/ui/prompt-editor/deps.ts";
import type * as UiPromptEditor from "../../../services/ui/prompt-editor.ts";
declare const initPromptEditor: (deps: PromptEditorDeps.PromptEditorDeps) => UiPromptEditor.PromptEditorProduct;
declare const resolvePromptEditorDeps: typeof PromptEditorDeps.resolvePromptEditorDeps;
export type {};
