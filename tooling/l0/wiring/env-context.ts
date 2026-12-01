// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation moved to services/agent/env-context.ts. Ports are the global reader plus the four
// platform probes it inspects (navigator / screen / location / fetch) and Storage.prototype.setItem,
// which the sync module is expected to have wrapped.
(function (g) {
  "use strict";
  var api = createEnvContext({
    // Service names arrive as `HostServiceName` literals from the typed module, and the registry owns
    // the read (its port already swallows a throwing getter) — same answer as the old `g[key]`, with
    // a mis-spelling now impossible to write.
    read: function (key) { return g.hostApi.service(key); },
    appVersion: function () {
      try { return document.documentElement.dataset.appVersion || ""; } catch (e) { return ""; }
    },
    fetch: function () { return g.fetch; },
    storageSetItem: function () { try { return g.Storage.prototype.setItem; } catch (e) { return null; } },
    navigator: function () { try { return g.navigator || null; } catch (e) { return null; } },
    screen: function () { try { return g.screen || null; } catch (e) { return null; } },
    location: function () { try { return g.location || null; } catch (e) { return null; } },
  });
  window.hostApi.provide("envContext", {
    build: api.build,
    loadOrderCheck: api.loadOrderCheck,
    snapshotText: api.snapshotText,
    defineTools: api.defineTools,
  });
})(window);

import type * as AgentEnvContext from "../../../services/agent/env-context.ts";
declare const createEnvContext: typeof AgentEnvContext.createEnvContext;
export type {};
