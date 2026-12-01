// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/right-sidebar-tabs.ts; the
// DOM scan and the three automatic switches (boot pass, console mount, topbar button) live in the
// typed factory under services/ui/right-sidebar-tabs/ (deps.ts is the only window reader). No global
// is published: the strip's contract is the DOM.
//
// Read-side invariant kept from the old script: the buttons are rendered at runtime by
// tooling/l0/wiring/panel-host.js from PANEL_VIEWS (index.html ships an empty `#rsTabs`), so the strip
// re-queries `.rs-tab` on every use and clicks are delegated on `#rightSidebar`.
(function () {
  "use strict";
  mountRightSidebarTabs(resolveRightSidebarTabsDeps(window));
})();

import type * as RightSidebarTabsDeps from "../../../services/ui/right-sidebar-tabs/deps.ts";
declare const mountRightSidebarTabs: (deps: RightSidebarTabsDeps.RightSidebarTabsDeps) => void;
declare const resolveRightSidebarTabsDeps: (platform: Window) => RightSidebarTabsDeps.RightSidebarTabsDeps;
export type {};
