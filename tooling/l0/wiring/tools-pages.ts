// Browser wiring for services/ui/tools-pages.ts: reads the build-injected catalog block, publishes
// it once for every consumer (`window.toolCatalog`, a non-`__` bridge), then renders one sidebar
// launcher per record. All parsing, sorting and icon choice live in the service; this file only
// touches the document.
//
// The launchers open a right-column tab, not a browser tab. Right-click (or a middle click) is the
// secondary "open in the browser" path: a launcher is a button, so the browser offers no context
// menu of its own and the listener supplies one.
(function () {
  "use strict";

  var raw = document.getElementById("toolsPageCatalog");
  var pages = sortPages(parseCatalog(raw ? raw.textContent || "" : null));

  // One parse, two hosts. panel-host and the mobile shell read this instead of re-reading the DOM
  // block; a second copy of the catalogue is exactly what the directory unification removed.
  window.toolCatalog = {
    version: 1,
    entries: function () { return pages.slice(); }
  };

  var host = document.getElementById("toolsPageList");
  if (!host) return;
  var titleEl = document.getElementById("toolsPageSection");

  var visible = [];
  for (var i = 0; i < pages.length; i++) {
    var entry = entryFor(pages[i]);
    if (!entry.sidebar) continue;
    visible.push(entry);
  }
  if (visible.length === 0) {
    // Empty catalogue: hide the whole section instead of leaving a dangling "工作台" heading.
    host.style.display = "none";
    if (titleEl) titleEl.style.display = "none";
    return;
  }

  /** pageId → launcher, so the open tool's row can carry the shared `.active` tint. */
  var rowOf: Record<string, HTMLButtonElement> = {};

  function syncActive() {
    var panel = window.hostApi.service("panelSvc");
    if (!panel || typeof panel.state !== "function") return;
    var st = null;
    try { st = panel.state(); } catch (e) { swallow("wiring.tools-pages", e); return; }
    var activeId = st && st.activeId ? String(st.activeId) : "";
    var pageId = "";
    var tabs = st && st.tabs;
    if (tabs && tabs.length) {
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i] && String(tabs[i].id) === activeId) { pageId = String(tabs[i].pageId || ""); break; }
      }
    }
    for (var id in rowOf) {
      if (!Object.prototype.hasOwnProperty.call(rowOf, id)) continue;
      rowOf[id].classList.toggle("active", id === pageId);
      rowOf[id].setAttribute("aria-current", id === pageId ? "page" : "false");
    }
  }

  // panelSvc mounts after this script (runtimeCore applies panel-host once db/transport are
  // ready), so subscribe on a short retry instead of snapshotting a null service.
  function wirePanelEvents() {
    var panel = window.hostApi.service("panelSvc");
    if (!panel || typeof panel.on !== "function") return false;
    panel.on(function (ev) {
      if (!ev) return;
      if (ev.type === "open" || ev.type === "tab" || ev.type === "close" || ev.type === "state") syncActive();
    });
    syncActive();
    return true;
  }
  var panelTries = 0;
  (function waitPanel() {
    if (wirePanelEvents()) return;
    if (typeof window.setTimeout !== "function") return;
    if (++panelTries < 100) window.setTimeout(waitPanel, 60);
  })();

  function openInBrowser(entry) {
    try { window.open(entry.href, "_blank", "noopener"); } catch (e) { swallow("wiring.tools-pages", e); }
  }

  function launch(entry) {
    var panel = window.hostApi.service("panelSvc");
    if (entry.page && entry.embed && panel && typeof panel.openPage === "function") {
      try {
        var r = panel.openPage(entry.id);
        if (!r || r.ok !== false) {
          // A collapsed right column would hide the page the user just clicked.
          if (typeof panel.expand === "function") panel.expand();
          syncActive();
          return;
        }
      } catch (e) { swallow("wiring.tools-pages", e); }
    }
    openInBrowser(entry);
  }

  function bind(entry) {
    return function (e) {
      if (e && e.type === "contextmenu") {
        e.preventDefault();
        openInBrowser(entry);
        return;
      }
      if (e && e.type === "auxclick") {
        if (e.button !== 1) return;
        e.preventDefault();
        openInBrowser(entry);
        return;
      }
      launch(entry);
    };
  }

  for (var v = 0; v < visible.length; v++) {
    var item = visible[v];
    var b = document.createElement("button");
    b.type = "button";
    b.className = "sb-row";
    b.id = item.id + "ToolBtn";
    b.title = item.title;
    var handler = bind(item);
    b.addEventListener("click", handler);
    b.addEventListener("contextmenu", handler);
    b.addEventListener("auxclick", handler);
    var icon = document.createElement("span");
    icon.className = "sb-row-icon";
    icon.innerHTML = item.iconHtml;
    var label = document.createElement("span");
    label.className = "sb-row-label";
    label.textContent = item.label;
    b.appendChild(icon);
    b.appendChild(label);
    rowOf[item.id] = b;
    host.appendChild(b);
  }
  syncActive();
})();

import type * as UiToolsPages from "../../../services/ui/tools-pages.ts";
declare const entryFor: typeof UiToolsPages.entryFor;
declare const sortPages: typeof UiToolsPages.sortPages;
export type {};
