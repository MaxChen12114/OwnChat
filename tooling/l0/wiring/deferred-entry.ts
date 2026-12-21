// Browser adapter for services/ui/deferred-entry.ts: bind the deferred-layer entries.
//
// The three click paths below are the user entries into the deferred modules. The other doors load
// the same named groups through the same loader at their own call sites: the model picker's
// "去设置" fallback (tooling/l0/wiring/model-catalog.ts), the agent tool `open_editor`
// (services/tools/agent/tools/settings.ts) and the first-connect deploy notice
// (services/ui/settings-deploy/first-connect.ts).
//
// Why capture phase + stopImmediatePropagation: without settings.js there is no openPanel listener,
// so the first click must be swallowed and replayed after the group lands. Replaying a synthetic
// click keeps every other gear listener (cost log, PC card, unlock gate) working in its normal
// target phase, exactly as if the user had clicked a fully loaded page.
(function (g) {
  "use strict";

  var doc = g.document;
  var busy = {};
  var replay = false;

  /** A registered service, or null (a read must never break the gate). */
  function port(name) {
    try {
      return g.hostApi.service(name);
    } catch (e) {
      return null;
    }
  }

  /** The deferred loader, or null on a page generated before the deferred layer existed. */
  function loader() {
    var l = port("deferredBoot");
    return l && typeof l.load === "function" ? l : null;
  }

  /** True when `el` sits inside (or is) the element with that id; SVG children are the normal case. */
  function hit(el, id) {
    for (var n = el; n; n = n.parentNode) {
      if (n.id === id) return true;
    }
    return false;
  }

  /** Load a group, then run `then`; a failed load is reported by the loader itself. */
  function ensure(group, then) {
    var l = loader();
    if (!l) {
      then();
      return;
    }
    l.load(group).then(then, function (e) {
      try {
        console.error("[deferred-entry] 延迟模块加载失败：", e);
      } catch (ignored) {
        /* console may be shadowed by the dev HUD; the loader already logged the URL */
      }
    });
  }

  /** First click on a deferred entry: swallow it, load the group, replay the action once. */
  function intercept(event, group, then) {
    var l = loader();
    if (!l || (typeof l.isLoaded === "function" && l.isLoaded(group))) return; // group already there
    event.preventDefault();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    if (busy[group]) return; // a second click during the same load must not replay twice
    busy[group] = true;
    ensure(group, function () {
      delete busy[group];
      then();
    });
  }

  /** Re-dispatch a real click on the static button (target phase = every bound listener). */
  function clickAgain(id) {
    var el = doc.getElementById(id);
    if (!el) return;
    replay = true;
    try {
      if (typeof el.click === "function") el.click();
    } finally {
      replay = false;
    }
  }

  function onClick(event) {
    if (replay) return;
    var el = event.target;
    if (!el || !el.nodeType) return;
    if (hit(el, "settingsBtn")) {
      intercept(event, DEFERRED_TRIGGER_GROUPS.settings, function () { clickAgain("settingsBtn"); });
      return;
    }
    if (hit(el, "promptEditorBtn")) {
      intercept(event, DEFERRED_TRIGGER_GROUPS.promptEditor, function () {
        var editor = port("promptEditor");
        if (editor && typeof editor.open === "function") editor.open();
      });
      return;
    }
    if (hit(el, "agentControlBtn")) {
      intercept(event, DEFERRED_TRIGGER_GROUPS.agentControl, function () {
        var control = port("agentControl");
        if (control && typeof control.open === "function") control.open();
      });
    }
  }

  // 2026-12-17（第二刀复验）：求值即绑，不等 DOMContentLoaded。
  // 这是 document 上的 capture 阶段委托 —— 目标元素晚出现也能捕获。等 DCL 会制造一个
  // 「壳已可见（~1s）、按钮点下去却没人加载」的窗口：壳在第 4 项，DCL 要等 200+ 脚本。
  // doc 省略时（非浏览器宿主）安全退出；重复求值只绑一次（脚本被二次包含时不叠监听）。
  if (!doc || typeof doc.addEventListener !== "function") return;
  var BOUND = "__deferredEntryBound";
  if (doc[BOUND]) return;
  doc[BOUND] = true;
  doc.addEventListener("click", onClick, true);
})(typeof window !== "undefined" ? window : globalThis);

declare const DEFERRED_TRIGGER_GROUPS: Readonly<Record<string, string>>;
export type {};
