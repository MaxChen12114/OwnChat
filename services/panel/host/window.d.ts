/**
 * The page globals the panel-host slice reads, declared once so `deps.ts`'s resolver can name them
 * without an assertion.
 *
 * Two kinds of entry live here:
 *  - **bridge values** published by other emitted products (`panelTabs`, the three tab-state keys,
 *    the four tools-pages icon/catalog values). They are classic-script globals, not `window.*`
 *    members, because that is how the emitter's export bridge writes them (`globalThis.X = X`).
 *  - **page services** the slice still calls directly (`panelSvcFrame`, `panelSvc`). The panel is
 *    their only consumer in this slice; `deps.ts` reads them through getters so a remount is seen.
 *
 * `toolCatalog` / `sandboxViews` / the panel's own service global are declared in
 * tooling/typecheck/globals.d.ts and are not repeated here.
 * @module services/panel/host/window
 */
import type { PanelFramePort } from "./deps";
import type { PanelApi } from "../panel-host";

declare global {
  /** services/panel/tab-state.ts's emitted namespace (`public/services/panel/tab-state.js`). */
  const panelTabs: typeof import("../tab-state").panelTabs;
  /** tab-state's localStorage key for the tab set. */
  const PANEL_LS_TABS: typeof import("../tab-state").PANEL_LS_TABS;
  /** tab-state's live-frame cap. */
  const PANEL_TAB_LIVE_MAX: typeof import("../tab-state").PANEL_TAB_LIVE_MAX;
  /** tab-state's storage key for the configured sandbox root. */
  const PANEL_MAP_URL_KEY: typeof import("../tab-state").PANEL_MAP_URL_KEY;
  /** services/ui/tools-pages.ts's icon table and the catalogue parser (same bootstrap product). */
  const SVG_OPEN: typeof import("../../ui/tools-pages").SVG_OPEN;
  const ICON_PATHS: typeof import("../../ui/tools-pages").ICON_PATHS;
  const FALLBACK_ICON_PATH: typeof import("../../ui/tools-pages").FALLBACK_ICON_PATH;
  const parseCatalog: typeof import("../../ui/tools-pages").parseCatalog;

  interface Window {
    /** tooling/l0/wiring/panel-frame.js → services/panel/panel-frame.ts (the iframe host). */
    panelSvcFrame?: PanelFramePort | null;
    /** This slice publishes it (the mount's `session.api`); the kernel guard, external launchers
     *  and the right-sidebar strip read it. The declaration is the product's own `PanelApi`: the
     *  tools sidebar and the canvas tools call `openPage` / `expand` / `call` on this object. */
    panelSvc?: PanelApi | null;
  }
}

export {};
