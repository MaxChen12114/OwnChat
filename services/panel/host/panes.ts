/**
 * Tabs and panes: the catalogue, the tab strip, one lazily created pane per tab, the "+" menu and
 * the four mutations the panel publishes (`open`, `openPage`, `activate`, `close`).
 *
 * The decisions (what a tab is, which one closes when the live-frame cap is hit, what survives a
 * reload) live in services/panel/tab-state.ts. This module is the DOM half the wiring used to own:
 * it creates the pane nodes, mounts frames through the frame host, sends the visibility pause and
 * keeps the strip's markup in step with the state record.
 *
 * `open` gets the view's `setView` through a port because the expanded canvas is painted by
 * `view.ts`, which is built after this module — the old wiring had the same forward call inside one
 * closure.
 * @module services/panel/host/panes
 */
import { loadPanelState } from "../panel-host";
import { PANEL_LS_STATE } from "../panel-host";
import { fmtClock } from "../panel-host";
import { byId, esc, iconSvg, make, markNew, paneElOf, placeMenu, q } from "./dom";
import type { El } from "./dom";
import type { PanelHostDeps, PanelPage, PanelSpec, PanelTab } from "./deps";
import type { PanelHostState } from "./state";
import { emitPanelEvent, geoMapUrl, readStored, trackListener, writeStored } from "./state";
import type { PanelChrome } from "./chrome";

/** The result every tab mutation answers with; the frozen `panelSvc` returns these verbatim. */
export interface PanelMutationResult {
  ok: boolean;
  error?: string;
  mode?: string;
  title?: string;
  id?: string;
}

/** Forward-declared calls owned by modules built after this one (the old closure order). */
export interface PanePorts {
  /** `publishCurrent` from detached.ts: mirrors the active tab to the detached window. */
  publishCurrent(): void;
  /** `setView` from view.ts: expanding lands on the canvas when a tab opens. */
  setView(name: unknown): void;
}

export interface PanelPanes {
  /** Catalogues plus the persisted tab set; the first boot step. */
  load(): void;
  /** Re-read the catalogue after a URL setting changed, keeping the tab records. */
  refreshPages(): void;
  open(spec: unknown): PanelMutationResult;
  openPage(id: unknown): PanelMutationResult;
  activate(id: unknown): boolean;
  close(id: unknown): PanelMutationResult;
  /** Push the active tab into the DOM; hidden panes stay mounted and receive the pause message. */
  syncPanes(): void;
  /** Mount one tab's pane even while collapsed (a `stage_call` may address a background tab). */
  ensurePaneFor(tab: PanelTab | null): El | null;
  destroyPane(id: unknown): void;
  renderTabStrip(): void;
  renderTabMenu(): void;
  toggleTabMenu(force?: boolean): void;
  bindTabStrip(): void;
  /** One tab by id, as the call table addresses panes. */
  byId(id: unknown): PanelTab | null;
  /** The active tab (null when the canvas is empty). */
  active(): PanelTab | null;
  /** The page catalogue the tab machine resolves ids against. */
  pages(): PanelPage[];
}

/** Build the tab/pane operations over the shared state. */
export function createPanelPanes(
  deps: PanelHostDeps,
  state: PanelHostState,
  chrome: PanelChrome,
  ports: PanePorts,
): PanelPanes {
  const tabs = deps.tabs;

  function origin(): string {
    try {
      return location.origin || "";
    } catch (e) {
      return "";
    }
  }

  // Capability bits for `requires` in tool.json. Only what the page itself can know; an unknown
  // required bit simply keeps the page out instead of mounting something half-broken.
  function caps(): Record<string, boolean> {
    return {
      panel: true,
      tauri: deps.tauriAvailable,
      unlocked: readStored("cfw_unlocked_v1") === "1",
      pcEnabled: readStored("cfw_pc_enabled_v1") === "1",
      pcBridge: false,
      localExec: false,
      sourceServer: false,
      multiAgent: true,
    };
  }

  // Single scan of #toolsPageCatalog: the left sidebar's renderer publishes `window.toolCatalog`;
  // falling back to the raw block keeps the panel working if that script has not run yet.
  function catalogEntries(): unknown[] {
    const catalog = deps.toolCatalog;
    if (catalog && typeof catalog.entries === "function") {
      try {
        return catalog.entries();
      } catch (e) {
        /* fall through to the raw block */
      }
    }
    const raw = byId("toolsPageCatalog");
    if (!raw) return [];
    const parse = deps.tools.parseCatalog;
    if (typeof parse !== "function") return [];
    return parse(raw.textContent || "");
  }

  function buildPages(): PanelPage[] {
    const fromCatalog = tabs.pagesFromCatalog(catalogEntries(), caps());
    const host = tabs.hostPages({ geoUrl: geoMapUrl(deps), views: deps.sandboxViews });
    return tabs.mergePages(fromCatalog, host);
  }

  function pageOfId(id: unknown): PanelPage | null {
    return tabs.findPageById(id, state.pages);
  }

  function saveTabs(): void {
    writeStored(deps.keys.tabs, tabs.serialize(state.tset));
  }

  // ---------- Pane management ----------
  function createPane(tab: PanelTab): El {
    const pane = make("div");
    pane.className = "ptab-pane";
    pane.setAttribute("data-tab-id", tab.id);
    pane.hidden = true;
    if (state.els.canvasBox) state.els.canvasBox.appendChild(pane);
    return pane;
  }

  function mountPane(pane: El | null, tab: PanelTab | null): unknown {
    if (!state.frame || !pane || !tab) return null;
    const c = tabs.contentOf(tab, state.pages);
    const spec: PanelSpec = { title: c.title || tab.title, mode: c.mode };
    if (c.url) spec.url = c.url;
    if (c.html) spec.html = c.html;
    if (c.text) spec.text = c.text;
    pane.dataset.chrome = c.chrome || "";
    return state.frame.mount(pane, spec);
  }

  function destroyPane(id: unknown): void {
    const pane = paneElOf(state, id);
    if (!pane) return;
    if (state.frame) state.frame.unmount(pane);
    try {
      if (pane.parentNode) pane.parentNode.removeChild(pane);
    } catch (e) {
      /* already detached */
    }
  }

  function mountedIds(): string[] {
    const out: string[] = [];
    if (!state.els.canvasBox) return out;
    const panes = state.els.canvasBox.querySelectorAll<HTMLElement>(".ptab-pane");
    for (let i = 0; i < panes.length; i++) {
      if (state.frame && state.frame.current(panes[i])) out.push(panes[i].getAttribute("data-tab-id"));
    }
    return out;
  }

  // Keep the live-frame count bounded. A page that ignores the pause message still costs one frame
  // per tab, so the host tears the oldest background pane down; the tab record stays and remounts
  // on its next activation.
  function trimLive(): void {
    const victims = tabs.liveToDestroy(state.tset, mountedIds(), deps.keys.liveMax);
    for (let i = 0; i < victims.length; i++) destroyPane(victims[i]);
  }

  // Push the active tab into the DOM. Panes are created on first activation; background panes stay
  // mounted but hidden and are sent the visibility pause. A tab that only exists in the strip has
  // no iframe yet — that is the lazy-create rule, not a bug.
  function syncPanes(): void {
    if (!state.els.canvasBox) return;
    const canvasVisible = state.st.expanded && state.st.view === "canvas";
    const activeId = state.tset.activeId;

    const panes = state.els.canvasBox.querySelectorAll<HTMLElement>(".ptab-pane");
    for (let p = 0; p < panes.length; p++) {
      const paneId = panes[p].getAttribute("data-tab-id");
      if (!tabs.byId(state.tset, paneId)) destroyPane(paneId);
    }

    for (let i = 0; i < state.tset.tabs.length; i++) {
      const tab = state.tset.tabs[i];
      const on = canvasVisible && tab.id === activeId;
      let pane = paneElOf(state, tab.id);
      if (on && !pane) pane = createPane(tab);
      if (!pane) continue;
      if (on && state.frame && !state.frame.current(pane)) mountPane(pane, tab);
      pane.hidden = !on;
      if (state.frame) {
        state.frame.setVisible(pane, on);
        if (on) state.frame.resize(pane);
      }
    }

    trimLive();
    updateEmptyState();
    chrome.updateChrome();
  }

  function ensurePaneFor(tab: PanelTab | null): El | null {
    if (!state.els.canvasBox || !tab) return null;
    const pane = paneElOf(state, tab.id) || createPane(tab);
    if (state.frame && !state.frame.current(pane)) {
      mountPane(pane, tab);
      // A call may target a background tab while the panel is collapsed: mount it paused so a page
      // that starts its own animation loop does not keep running off screen.
      if (state.frame && pane.hidden) state.frame.setVisible(pane, false);
    }
    return pane;
  }

  function updateEmptyState(): void {
    if (!state.els.canvasBox) return;
    state.els.canvasBox.classList.toggle("has-content", state.tset.tabs.length > 0);
  }

  // ---------- Tab strip ----------
  function renderTabStrip(): void {
    if (!state.els.strip) return;
    state.els.strip.innerHTML = state.tset.tabs.map(function (tab) {
      const on = tab.id === state.tset.activeId;
      return '<span class="ptab' + (on ? " on" : "") + '" data-ptab="' + esc(tab.id) + '" role="tab" aria-selected="' + (on ? "true" : "false") + '">' +
        '<button class="ptab-main" type="button" title="' + esc(tab.title) + '">' +
          iconSvg(deps, tab.icon) + '<span class="ptab-t">' + esc(tab.title) + "</span></button>" +
        '<button class="ptab-x" type="button" data-ptab-close="' + esc(tab.id) + '" title="关闭标签" aria-label="关闭标签">×</button>' +
        "</span>";
    }).join("");
    const on = q(".ptab.on", state.els.strip);
    if (on && on.scrollIntoView) {
      try {
        on.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch (e) {
        /* a hidden strip cannot scroll */
      }
    }
  }

  function renderTabMenu(): void {
    const menu = byId("panelTabMenu");
    if (!menu) return;
    const openRows = state.pages.map(function (p) {
      const missing = !p.href;
      return '<button class="pmenu-item' + (missing ? " is-off" : "") + '" type="button" data-page="' + esc(p.id) + '"' +
        (missing ? ' title="未配置地址，点开会给启动引导"' : "") + ">" +
        '<span class="pmenu-ico">' + iconSvg(deps, p.icon) + "</span>" +
        '<span class="pmenu-t">' + esc(p.label || p.id) + "</span>" +
        (missing ? '<span class="pmenu-time">未配置</span>' : "") + "</button>";
    }).join("");
    const closedRows = state.tset.closed.map(function (c, i) {
      return '<button class="pmenu-item" type="button" data-closed="' + i + '">' +
        '<span class="pmenu-ico">' + iconSvg(deps, c.icon) + "</span>" +
        '<span class="pmenu-t">' + esc(c.title || c.url) + "</span>" +
        '<span class="pmenu-time">' + esc(fmtClock(c.at)) + "</span></button>";
    }).join("");
    menu.innerHTML = '<div class="pmenu-sec">打开页面</div>' + openRows +
      (closedRows ? '<div class="pmenu-sec">最近关闭</div>' + closedRows : "");
  }

  function reopenClosed(index: number): void {
    const c = state.tset.closed[index];
    if (!c) return;
    const req = c.pageId ? { pageId: c.pageId, title: c.title } : { url: c.url, title: c.title };
    open(req);
    state.tset = tabs.forgetClosed(state.tset, c.pageId || c.url);
    saveTabs();
  }

  function toggleTabMenu(force?: boolean): void {
    const menu = byId("panelTabMenu");
    if (!menu) return;
    const show = force === undefined ? menu.hidden : !!force;
    menu.hidden = !show;
    if (show) {
      renderTabMenu();
      placeMenu(menu, byId("panelTabAdd"));
    }
  }

  function bindTabStrip(): void {
    const strip = byId("panelTabStrip");
    if (!strip) return;
    trackListener(state, strip, "click", function (e: MouseEvent) {
      const t: El | null = e.target instanceof HTMLElement ? e.target : null;
      if (!t) return;
      const closeBtn = t.closest("[data-ptab-close]");
      if (closeBtn) {
        close(closeBtn.getAttribute("data-ptab-close"));
        return;
      }
      const tabBtn = t.closest("[data-ptab]");
      if (tabBtn) {
        activate(tabBtn.getAttribute("data-ptab"));
        return;
      }
      if (t.closest("#panelTabAdd")) {
        toggleTabMenu();
        return;
      }
    });
    const menu = byId("panelTabMenu");
    if (menu) {
      trackListener(state, menu, "click", function (e: MouseEvent) {
        const t: El | null = e.target instanceof HTMLElement ? e.target : null;
        if (!t) return;
        const pageBtn = t.closest("[data-page]");
        if (pageBtn) {
          openPage(pageBtn.getAttribute("data-page"));
          toggleTabMenu(false);
          return;
        }
        const closedBtn = t.closest("[data-closed]");
        if (closedBtn) {
          reopenClosed(parseInt(closedBtn.getAttribute("data-closed"), 10));
          toggleTabMenu(false);
        }
      });
    }
    // A click anywhere outside the strip closes the menu.
    trackListener(state, document, "click", function (e: MouseEvent) {
      const m = byId("panelTabMenu");
      if (!m || m.hidden) return;
      const t: El | null = e.target instanceof HTMLElement ? e.target : null;
      if (t && (t.closest("#panelTabMenu") || t.closest("#panelTabAdd"))) return;
      toggleTabMenu(false);
    });
  }

  // ---------- Tabs ----------
  function openPage(id: unknown): PanelMutationResult {
    const p = pageOfId(id);
    if (!p) return { ok: false, error: "未知页面：" + String(id) };
    return open({ pageId: p.id });
  }

  function open(spec: unknown): PanelMutationResult {
    if (!state.frame) return { ok: false, error: "panel-frame 未加载" };
    if (!state.els.canvasBox) return { ok: false, error: "画布未装配" };
    const req = spec || {};
    state.tset = tabs.open(state.tset, req, state.pages, { now: Date.now(), origin: origin(), seq: ++state.idSeq });
    const tab = tabs.active(state.tset);
    if (!tab) return { ok: false, error: "至少给 url / html / text 之一。" };
    saveTabs();
    renderTabStrip();
    if (!state.st.expanded) {
      // Taking over the user's screen is not the agent's call: while collapsed, only a dot says
      // there is new content. The pane mounts on the first expansion.
      markNew(true);
    } else {
      ports.setView("canvas");
      syncPanes();
    }
    ports.publishCurrent();
    emitPanelEvent(state, "open", { title: tab.title, mode: tab.mode, id: tab.id });
    return { ok: true, mode: tab.mode, title: tab.title, id: tab.id };
  }

  function activate(id: unknown): boolean {
    const before = state.tset;
    state.tset = tabs.activate(state.tset, id);
    if (state.tset === before) return false;
    saveTabs();
    renderTabStrip();
    syncPanes();
    ports.publishCurrent();
    emitPanelEvent(state, "tab", { id: state.tset.activeId });
    return true;
  }

  function close(id: unknown): PanelMutationResult {
    const target = id ? String(id) : state.tset.activeId;
    if (!target) return { ok: true, id: "" };
    const before = state.tset;
    state.tset = tabs.close(state.tset, target, { now: Date.now() });
    if (state.tset === before) return { ok: false, error: "没有这个标签：" + target };
    destroyPane(target);
    saveTabs();
    renderTabStrip();
    syncPanes();
    ports.publishCurrent();
    emitPanelEvent(state, "close", { id: target });
    return { ok: true, id: target };
  }

  // Settings changed a URL: rebuild pages, keep tabs (page-backed tabs re-resolve at mount). The
  // active pane is torn down so a sandbox guide → real URL switch takes effect immediately.
  function refreshPages(): void {
    state.pages = buildPages();
    if (state.tset.activeId) destroyPane(state.tset.activeId);
    renderTabStrip();
    syncPanes();
  }

  /** Catalogues plus the persisted tab set; the first boot step. */
  function load(): void {
    state.st = loadPanelState(readStored(PANEL_LS_STATE));
    state.pages = buildPages();
    state.tset = tabs.deserialize(readStored(deps.keys.tabs), state.pages, { origin: origin(), now: Date.now() });
  }

  return {
    load: load,
    refreshPages: refreshPages,
    open: open,
    openPage: openPage,
    activate: activate,
    close: close,
    syncPanes: syncPanes,
    ensurePaneFor: ensurePaneFor,
    destroyPane: destroyPane,
    renderTabStrip: renderTabStrip,
    renderTabMenu: renderTabMenu,
    toggleTabMenu: toggleTabMenu,
    bindTabStrip: bindTabStrip,
    byId: function (id: unknown) {
      return tabs.byId(state.tset, id);
    },
    active: function () {
      return tabs.active(state.tset);
    },
    pages: function () {
      return state.pages;
    },
  };
}
