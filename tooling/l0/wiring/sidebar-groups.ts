// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/sidebar-groups.ts; the DOM
// half — nav scan, wrapper nodes, stylesheet, delegated listeners and the childList observer — lives
// in the typed factories under services/ui/sidebar-groups/ (deps.ts is the only window reader).
//
// Why a runtime wrapper instead of template markup: the rail is 800px tall and four sections of
// 38px buttons take 696px, leaving no room for the conversation list. Folding the section headings
// frees roughly 460px without touching the sidebar HTML, and any button added later joins a group
// by itself.
(function () {
  "use strict";
  mountSidebarGroups(resolveSidebarGroupsDeps(window));
})();

import type * as SidebarGroupsDeps from "../../../services/ui/sidebar-groups/deps.ts";
declare const mountSidebarGroups: (deps: SidebarGroupsDeps.SidebarGroupsDeps) => void;
declare const resolveSidebarGroupsDeps: (platform: Window) => SidebarGroupsDeps.SidebarGroupsDeps;
export type {};
