/**
 * The right-column panel host's dependency surface: every page-owned thing the host touches, plus
 * the one function in this slice allowed to read a page global.
 *
 * Why this file exists: the panel used to be one 1,140-line classic script in
 * `tooling/l0/wiring/panel-host.js` that called `window.panelSvcFrame`, `window.toolCatalog`,
 * `window.tauriSvc` and the tab-state bridge wherever it needed them. Nothing named a dependency,
 * so a new global could be invented silently and the wiring was the only place the seam existed.
 * The DOM factories under this directory now receive one {@link PanelHostDeps} object;
 * {@link resolvePanelHostDeps} — called by `tooling/l0/wiring/panel-host.js`, the adapter — is the
 * seam.
 *
 * Two choices are load-bearing:
 *  - the mutable services are getters. The frame host and the Tauri port are resolved when a
 *    pane mounts or a pop-out is clicked, exactly like the old `global.panelSvcFrame` reads; a
 *    snapshot taken at boot would freeze a frame host that mounts later (or a kernel remount).
 *  - tab-state's namespace and storage keys are immutable constants published by a product that
 *    loads earlier, so they are resolved once and handed over as values — same object identity the
 *    old bare-name reads returned. The tools-pages parser and icon table are getters instead: the
 *    old wiring read those bare names when a page was built or an icon rendered, so a snapshot here
 *    would freeze `null` on a page that booted before tools-pages.
 * @module services/panel/host/deps
 */

/** The tab-state namespace as it exists at runtime (serialize/deserialize included). */
export type PanelTabsPort = typeof import("../tab-state").panelTabs;
export type PanelPage = import("../tab-state").PanelPage;
export type PanelTab = import("../tab-state").PanelTab;
export type TabSet = import("../tab-state").TabSet;
export type TabContent = import("../tab-state").TabContent;

/** One frame mount request; `mode` decides the sandbox tier inside panel-frame. */
export interface PanelSpec {
  title?: string;
  mode?: string;
  url?: string;
  html?: string;
  text?: string;
  /** Page-owned chrome kind, carried by the mirror so the detached window paints the same bar. */
  chrome?: string;
}

/** One chrome-bar button a page declares through the `{__panel:1,type:"chrome"}` message. */
export interface ChromeItem {
  type?: string;
  items?: ChromeItem[];
  cmd?: string;
  val?: string;
  text?: string;
  toggle?: boolean;
}

/** The page-reported state panel-frame forwards (the bar reconciles two buttons with it). */
export interface FrameEventData {
  skin?: string;
  running?: boolean;
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: unknown;
  items?: ChromeItem[];
}

/** One message from panel-frame: `state`, `call-result` or `chrome`. */
export interface FrameEvent {
  type: string;
  data?: FrameEventData;
}

/** `services/panel/panel-frame.ts`'s browser product (tooling/l0/wiring/panel-frame.js). */
export interface PanelFramePort {
  v?: number;
  mount(box: HTMLElement, spec: PanelSpec): unknown;
  unmount(box: HTMLElement): void;
  /** Non-null while the box holds a live frame the host mounted itself. */
  current(box: HTMLElement): unknown;
  post(box: HTMLElement, message: unknown): boolean;
  resize(box: HTMLElement): void;
  setVisible(box: HTMLElement, visible: unknown): unknown;
  on(handler: (event: FrameEvent) => void): () => void;
}

/** The Tauri port slice the panel uses: capability probe, invoke, and the native window commands. */
export interface TauriPort {
  has(): boolean;
  invokeOrNull(): ((command: string, args?: Record<string, unknown>) => Promise<unknown>) | null;
}

/** Everything the panel host reads off the page in one object. */
export interface PanelHostDeps {
  readonly tabs: PanelTabsPort;
  /** Getter: the frame host may mount after this product (or be replaced by a kernel remount). */
  readonly frame: PanelFramePort | null;
  /** Getter: desktop only; null on the plain web. */
  readonly tauri: TauriPort | null;
  /** `caps().tauri` — the old page-level expression, including the `top`-window fallback. */
  readonly tauriAvailable: boolean;
  /** What the tab machine may inspect for `requires` capabilities (published by sandbox/views). */
  readonly sandboxViews: unknown;
  /** Getter: the left sidebar's renderer publishes it; the raw catalog block is the fallback. */
  readonly toolCatalog: { entries(): unknown[] } | null;
  /** Getter: the panel's own global, read only by the double-mount guard. */
  readonly panelSvc: { v?: number } | null;
  /** services/ui/tools-pages.ts: catalogue parser plus the icon table (values, not services). */
  readonly tools: {
    /** Null when the bootstrap product has not run (the catalogue block is then the only source). */
    parseCatalog: typeof import("../../ui/tools-pages").parseCatalog | null;
    /** Null when the icon table product has not run; `dom.ts` falls back to the neutral square. */
    svgOpen: string | null;
    iconPaths: Readonly<Record<string, string>>;
    fallbackIcon: string | null;
  };
  /** tab-state's storage keys and live-frame cap (published as constants by its bridge). */
  readonly keys: {
    readonly tabs: string;
    readonly mapUrl: string;
    readonly liveMax: number;
  };
}

/** A page global that answers `entries()` is the catalogue facade; nothing else is called on it. */
function isCatalog(value: unknown): value is { entries(): unknown[] } {
  if (value === null || typeof value !== "object") return false;
  if (!("entries" in value)) return false;
  return typeof value.entries === "function";
}

/** The frame host must carry the two functions every pane mount/unmount reaches for. */
function isFrame(value: unknown): value is PanelFramePort {
  if (value === null || typeof value !== "object") return false;
  if (!("mount" in value) || typeof value.mount !== "function") return false;
  if (!("post" in value) || typeof value.post !== "function") return false;
  return true;
}

/** The Tauri port answers both capability and invoke; a partial object is treated as absent. */
function isTauri(value: unknown): value is TauriPort {
  if (value === null || typeof value !== "object") return false;
  if (!("has" in value) || typeof value.has !== "function") return false;
  if (!("invokeOrNull" in value) || typeof value.invokeOrNull !== "function") return false;
  return true;
}

/** The panel's own published service is only read for its version tag. */
function isPanelSvc(value: unknown): value is { v?: number } {
  return value !== null && typeof value === "object";
}

/** Copy the string entries of the icon table; a missing/foreign table reads as empty. */
function iconTableOf(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (value === null || typeof value !== "object") return out;
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) {
    const key = entries[i][0];
    const path = entries[i][1];
    if (typeof path === "string") out[key] = path;
  }
  return out;
}

/**
 * Resolve the panel host dependency object from the page globals.
 *
 * Called once by the adapter at load. Getters keep the late-binding the old global reads had; the
 * constants are snapshotted because the products publishing them load before this one and never
 * replace them.
 * @returns The dependency object `initPanelHost` hands to the factories.
 */
export function resolvePanelHostDeps(): PanelHostDeps {
  const tools = {
    // `typeof` on the declared bridge names: a page that booted before tools-pages (the runtime
    // wiring test's fake page, a partial shell) reads them as absent instead of throwing. Getters
    // keep the old call-time lookup (the catalogue parser and icon table may land after this row).
    get parseCatalog() {
      return typeof parseCatalog === "function" ? parseCatalog : null;
    },
    get svgOpen() {
      return typeof SVG_OPEN === "string" ? SVG_OPEN : null;
    },
    get iconPaths() {
      return iconTableOf(typeof ICON_PATHS === "object" ? ICON_PATHS : null);
    },
    get fallbackIcon() {
      return typeof FALLBACK_ICON_PATH === "string" ? FALLBACK_ICON_PATH : null;
    },
  };
  const deps: PanelHostDeps = {
    tabs: panelTabs,
    get frame() {
      const value: unknown = window.hostApi.service("panelSvcFrame");
      return isFrame(value) ? value : null;
    },
    get tauri() {
      const value: unknown = window.hostApi.service("tauriSvc");
      return isTauri(value) ? value : null;
    },
    get tauriAvailable() {
      const shell = window.hostApi.service("tauriSvc");
      // `window.top` is another document's page: it keeps its own direct read (cross-document IPC
      // reads stay out of this document's registry), exactly as the old guard did.
      return !!(shell && shell.has()) || !!(window.top && window.top.tauriSvc && window.top.tauriSvc.has());
    },
    get sandboxViews() {
      return window.hostApi.service("sandboxViews");
    },
    get toolCatalog() {
      const value: unknown = window.hostApi.service("toolCatalog");
      return isCatalog(value) ? value : null;
    },
    get panelSvc() {
      const value: unknown = window.hostApi.service("panelSvc");
      return isPanelSvc(value) ? value : null;
    },
    tools: tools,
    keys: {
      tabs: PANEL_LS_TABS,
      mapUrl: PANEL_MAP_URL_KEY,
      liveMax: PANEL_TAB_LIVE_MAX,
    },
  };
  return deps;
}
