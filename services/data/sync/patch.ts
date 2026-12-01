/**
 * The sync product's reversible side effects: the same-tab storage monkey-patch, the cross-tab
 * `storage` listener, the desktop shell's flush hook and the engine's own bootstrap.
 *
 * Why this is not in the adapter: it is behaviour with an inverse, and the runtime plugin contract
 * wants a disposer. Why it is not in the engine: the engine never touches `Storage.prototype` or the
 * window event bus. The adapter hands over the three install functions (deps.ts) and gets one
 * disposer back; the disposal order is the old wiring's — listeners, pending timers, the two
 * Storage methods, the shell hook.
 * @module services/data/sync/patch
 */
import type { Sync } from "../sync";
import type { SyncDeps } from "./deps";
import type { TrackedTimers } from "./platform";

/**
 * Install the side effects and start the engine.
 * @param deps - the three platform subscriptions.
 * @param sync - the engine whose storage routing and flush run behind them.
 * @param timers - the tracked debounce set to cancel on teardown.
 * @returns The disposer the runtime plugin returns.
 */
export function startSyncSideEffects(deps: SyncDeps, sync: Sync, timers: TrackedTimers): () => void {
  // Same-tab writes: the storage event only crosses tabs, so monkey-patch the two mutators. This
  // is what lets cards, presets, history and cost sync without touching any other file. The
  // originals are captured once and restored verbatim on teardown.
  const removeStoragePatch = deps.installStoragePatch(
    function (key: string) {
      sync.noteStorageWrite(key);
    },
    function (key: string) {
      sync.noteStorageRemove(key);
    },
  );
  const removeStorageListener = deps.onStorageEvent(function (key: string | null) {
    sync.noteStorageEvent(key);
  });
  // The desktop shell emits this from the tray "quit" and window-close paths, then waits ~1.2s.
  const removeFlushListener = deps.onAppFlush(function () {
    sync.flushAll();
  });

  sync.bootstrap();

  return function dispose(): void {
    try {
      removeStorageListener();
    } catch (e) {
      // one listener failing must not stop teardown
    }
    timers.clearAll();
    try {
      removeStoragePatch();
    } catch (e) {
      // frozen again
    }
    try {
      removeFlushListener();
    } catch (e) {
      // shell already closed
    }
  };
}
