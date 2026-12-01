// Browser wiring, appended by tooling/l0/emit.mjs. Engine: services/platform/storage.ts (the hot-window KV).
//
// Public API: window.storageSvc = { v, adapter, kv, ready, status, flush, namespaces, flushAll,
// dispose }. Non-`__` name on purpose: the frozen `window.__*` surface must not grow (check-contracts),
// and this is a port consumers will migrate onto, not a contract to preserve forever.
//
// What this file owns now: nothing but the publication and its idempotence guard. The shell probe,
// the native/localStorage choice, the extra namespaces, the flush listeners and the shell's
// `app-flush-now` bridge live in services/platform/storage/mount.ts; deps.ts is the only window
// reader in that directory.
(function (g) {
  "use strict";
  if (g.hostApi.service("storageSvc")) return;
  g.storageSvc = createStorageService(resolveStorageDeps(g));
})(window);

import type * as StorageMount from "../../../services/platform/storage/mount.ts";
import type * as StorageDeps from "../../../services/platform/storage/deps.ts";
declare const createStorageService: typeof StorageMount.createStorageService;
declare const resolveStorageDeps: typeof StorageDeps.resolveStorageDeps;
export type {};
