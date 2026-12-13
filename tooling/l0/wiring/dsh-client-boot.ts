// tooling/l0/wiring/dsh-client-boot.ts — the page-side publisher for one-key DSH client mounting.
//
// All the logic is in services/plugin/dsh-client-boot.ts. This file supplies the four things only a
// page can: where the catalog lives, how to mount (through the sibling wiring), the real DOM, and a
// React renderer. It also owns WHEN to run — after DOMContentLoaded, never in the boot line.
(function (g) {
  "use strict";

  function log(message) {
    try { if (g.console) g.console.info("[dsh-client] " + message); } catch (e) { /* no console */ }
  }
  function warn(message) {
    try { if (g.console) g.console.warn("[dsh-client] " + message); } catch (e) { /* no console */ }
  }

  function fetchCatalog() {
    return fetch("/api/plugins/catalog", { credentials: "same-origin" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status + " for /api/plugins/catalog");
      return r.json();
    });
  }

  function mount(entryUrl) {
    var m = g.dshClientMount;
    if (!m || typeof m.mountDshClientPlugin !== "function") {
      return Promise.reject(new Error("dsh-client-mount 未接线"));
    }
    return m.mountDshClientPlugin(entryUrl, { locale: "zh", onWarn: warn });
  }

  // React roots are kept so a dispose can unmount them. React 18's createRoot requires an explicit
  // unmount; dropping the container without it leaks the root's subscriptions.
  var roots = [];
  function render(component, container) {
    var React = g.React;
    var ReactDOM = g.ReactDOM;
    if (!React || !ReactDOM || typeof ReactDOM.createRoot !== "function") {
      warn("React 未就绪，跳过渲染");
      return;
    }
    try {
      var root = ReactDOM.createRoot(container);
      // A DSH plugin registers a COMPONENT (a function), not an element — dsh-pet registers
      // `() => h(PetMulti, {})`. Elements are passed through as-is.
      var element = typeof component === "function"
        ? React.createElement(component, {})
        : component;
      root.render(element);
      roots.push(root);
    } catch (e) {
      warn("渲染失败：" + (e && e.message ? e.message : e));
    }
  }

  var state = { started: false, result: null };

  function boot() {
    if (state.started) return Promise.resolve(state.result);
    state.started = true;
    var mod = g.dshClientBoot;
    if (!mod || typeof mod.bootClientPlugins !== "function") {
      warn("dsh-client-boot 未接线");
      return Promise.resolve(null);
    }
    return mod.bootClientPlugins({
      fetchCatalog: fetchCatalog,
      mount: mount,
      dom: mod.createPageDom(g.document),
      render: render,
      log: log,
      warn: warn,
    }).then(function (result) {
      state.result = result;
      return result;
    }).catch(function (e) {
      // The whole subsystem must never break the page.
      warn("启动失败（页面按无插件继续运行）：" + (e && e.message ? e.message : e));
      return null;
    });
  }

  Reflect.set(g, "dshClientBootPage", {
    v: 1,
    boot: boot,
    status: function () { return state.result; },
    unmountRoots: function () {
      for (var i = roots.length - 1; i >= 0; i--) {
        try { roots[i].unmount(); } catch (e) { /* already gone */ }
      }
      roots.length = 0;
    },
  });

  if (typeof document === "undefined") return;
  // Order rule 1: never in the parser-blocking boot line.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { boot(); });
  else setTimeout(function () { boot(); }, 0);
})(window);

import type * as Boot from "../../../services/plugin/dsh-client-boot.ts";
declare const bootClientPlugins: typeof Boot.bootClientPlugins;
declare const createPageDom: typeof Boot.createPageDom;
export type {};
