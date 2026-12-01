// Browser wiring for services/memory/config.ts: localStorage as the injected port, and the API
// mounted on the existing memCore contract (no new window.__* contract). Must load after
// memory/core.js, which owns that facade object.
(function () {
  var api = createMemConfig({
    getItem: function (key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } },
    setItem: function (key, value) { try { window.localStorage.setItem(key, value); } catch (e) { swallow("wiring.memory-config", e); } },
  });
  var core = window.hostApi.get("memCore");
  if (core) core.config = api;
  else window.hostApi.provide("memCore", { config: api });
})();

import type * as MemoryConfig from "../../../services/memory/config.ts";
declare const createMemConfig: typeof MemoryConfig.createMemConfig;
export type {};
