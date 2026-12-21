// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name.
// The implementation lives in services/model-router/model-catalog.ts. Every window bridge is
// resolved per call (APP_* / providersSvc / authSvc / __openSettingsCat), exactly as the old code
// read them.
// `document` and `alert` are probed with typeof and reached as bare globals: the vm test puts them
// on the context object, and in a browser the global scope is the same thing.
//
// Mounted as a runtime plugin. It injects `transport` and `key` — the catalog is where the
// first real "who supplies the network / who supplies the token" question is asked, and the answer
// must come from the container instead of a second `fetch` + `authSvc` lookup. The injected ports
// are used as fallbacks behind the existing bridges, so a page without them keeps its old path.
(function () {
  "use strict";
  var HOST = (typeof window !== "undefined" && window.hostApi.service("runtimeCore") && window.hostApi.service("runtimeCore").host) || null;

  function apply(ctx) {
    if (window.hostApi.has("modelCatalog")) return function () {};
    var transport = ctx && typeof ctx.get === "function" ? ctx.get("transport") : null;
    var key = ctx && typeof ctx.get === "function" ? ctx.get("key") : null;
    var ports = {
      storage: {
        getItem: function (key) { return window.localStorage.getItem(key); },
        setItem: function (key, value) { window.localStorage.setItem(key, value); },
      },
      providers: function () { return window.hostApi.service("providersSvc") || null; },
      // The secret port answers the session token; authSvc stays first so a shell that mounts it
      // late still wins (its getToken reflects sign-in/out immediately).
      auth: function () {
        if (window.hostApi.service("authSvc")) return window.hostApi.service("authSvc");
        if (!key || typeof key.get !== "function") return null;
        return { getToken: function () { return key.get("auth-token"); } };
      },
      appModelsFree: function () { return window.hostApi.service("APP_MODELS_FREE"); },
      appModelsFast: function () { return window.hostApi.service("APP_MODELS_FAST"); },
      appDefaultModelFree: function () { return window.hostApi.service("APP_DEFAULT_MODEL_FREE"); },
      appDefaultModelFast: function () { return window.hostApi.service("APP_DEFAULT_MODEL_FAST"); },
      openSettingsCat: function (cat) {
        try {
          var openCat = window.hostApi.get("openSettingsCat");
          if (typeof openCat === "function") { openCat(cat); return; }
          // 2026-12-16 boot 分层：设置面板是延迟层。模型池的「去设置」入口可能在用户从未打开
          // 设置时触发（例如拉取模型失败），所以这里也走同一个加载器；加载完再打开分类。
          var deferred = window.hostApi.service("deferredBoot");
          if (!deferred || typeof deferred !== "object") return;
          var load = Reflect.get(deferred, "load");
          if (typeof load !== "function") return;
          Promise.resolve(Reflect.apply(load, deferred, ["settings"])).then(function () {
            var late = window.hostApi.get("openSettingsCat");
            if (typeof late === "function") late(cat);
          }, function (e) { swallow("wiring.model-catalog", e); });
        } catch (e) { swallow("wiring.model-catalog", e); }
      },
      doc: function () { return (typeof document !== "undefined") ? document : null; },
      alertMsg: function (msg) { if (typeof alert === "function") alert(msg); },
      tCopy: function (copy) {
        try {
          var api = window.hostApi && window.hostApi.get ? window.hostApi.get("i18n") : null;
          return api && typeof api.tCopy === "function" ? api.tCopy(copy) : (copy && copy.key ? copy.key : "");
        } catch (e) {
          return "";
        }
      },
    };
    var api = {
      v: 1,
      groupModelsForSelect: groupModelsForSelect,
      create: function (host) { return createModelCatalog(ports, host); },
    };
    window.hostApi.provide("modelCatalog", api);
    if (ctx && typeof ctx.provide === "function") {
      ctx.provide("modelCatalog", {
        v: 1,
        create: api.create,
        groupModelsForSelect: groupModelsForSelect,
        transport: transport,
        key: key,
      });
    }
    return function dispose() {
      if (window.hostApi.get("modelCatalog") === api) {
        window.hostApi.provide("modelCatalog", undefined);
      }
    };
  }

  var mod = { name: "model-catalog", inject: ["transport", "key"], apply: apply };
  if (HOST) {
    HOST.define("model-catalog", mod);
    HOST.start("model-catalog");
    return;
  }
  apply({ get: function () { return null; }, provide: function () {} });
})();

import type * as ModelRouterModelCatalog from "../../../services/model-router/model-catalog.ts";
declare const createModelCatalog: typeof ModelRouterModelCatalog.createModelCatalog;
declare const groupModelsForSelect: typeof ModelRouterModelCatalog.groupModelsForSelect;
export type {};
