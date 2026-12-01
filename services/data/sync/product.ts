/**
 * The sync product assembly: the engine over the platform ports and the frozen 44-member
 * `window.syncSvc` literal (plus the wiring-only `importJSON` file path).
 *
 * The member list is a contract: other scripts and the settings card call these names, and
 * `test/sync.test.mjs` asserts every mandatory member is a function. Order is the old literal's
 * order, grouped by channel, so a diff shows additions where a reader expects them.
 * @module services/data/sync/product
 */
import { createSync } from "../sync";
import type { Json, Sync } from "../sync";
import type { SyncDeps } from "./deps";
import { startSyncSideEffects } from "./patch";
import { createSyncPorts } from "./platform";

/** `syncSvc` plus the adapter-only file import; the plugin-lifetime members stay off the page global. */
export type SyncPublic = Omit<
  Sync,
  "importJSONText" | "bootstrap" | "flushAll" | "noteStorageWrite" | "noteStorageRemove" | "noteStorageEvent"
> & {
  /** Pick a JSON file, read it, and restore it through the engine. */
  importJSON(file: unknown): Promise<Json>;
};

/** What the wiring adapter publishes. */
export interface SyncProduct {
  readonly api: SyncPublic;
  /** Install the side effects, start the engine, and hand back the disposer. */
  start(): () => void;
}

/**
 * Build the sync product over one dependency object.
 * @param deps - platform and sibling-service ports resolved by the adapter.
 * @returns The frozen facade and the start/dispose pair.
 */
export function createSyncProduct(deps: SyncDeps): SyncProduct {
  const platform = createSyncPorts(deps);
  const sync: Sync = createSync(platform.ports);

  // Local file import needs a FileReader, which the engine deliberately cannot reach.
  function importFile(file: unknown): Promise<Json> {
    return deps.fileText(file).then(function (text) {
      return sync.importJSONText(text);
    });
  }

  const api: SyncPublic = {
    markDirty: sync.markDirty,
    pushNow: sync.pushNow,
    pullFromKV: sync.pullFromKV,
    pullOnStartup: sync.pullOnStartup,
    markCostDirty: sync.markCostDirty,
    pushCostNow: sync.pushCostNow,
    pullCostOnStartup: sync.pullCostOnStartup,
    wipeCloud: sync.wipeCloud,
    deleteMainFromKV: sync.deleteMainFromKV,
    deleteCostFromKV: sync.deleteCostFromKV,
    deleteChatFromKV: sync.deleteChatFromKV,
    deleteCharsFromKV: sync.deleteCharsFromKV,
    deleteExcludeFromKV: sync.deleteExcludeFromKV,
    deleteChatEventsFromKV: sync.deleteChatEventsFromKV,
    wipeCloudEntity: sync.wipeCloudEntity,
    restoreCloudEntity: sync.restoreCloudEntity,
    getExcluded: sync.getExcluded,
    addExclusion: sync.addExclusion,
    removeExclusion: sync.removeExclusion,
    pullExcludeOnStartup: sync.pullExcludeOnStartup,
    pushExcludeNow: sync.pushExcludeNow,
    getRegistry: sync.getRegistry,
    markChatDirty: sync.markChatDirty,
    pushChatNow: sync.pushChatNow,
    pullChatOnStartup: sync.pullChatOnStartup,
    pullChatNow: sync.pullChatNow,
    mergeChatSessions: sync.mergeChatSessions,
    getChatConflicts: sync.getChatConflicts,
    resolveChatConflict: sync.resolveChatConflict,
    withRemoteApply: sync.withRemoteApply,
    isExcludedSession: sync.isExcludedSession,
    setChatConflict: sync.setChatConflict,
    getChatSlotMeta: sync.getChatSlotMeta,
    getChatTomb: sync.getChatTomb,
    getConvMetaMap: sync.getConvMetaMap,
    getChatSynced: sync.getChatSynced,
    getDeviceId: sync.getDeviceId,
    authHeaders: sync.authHeaders,
    hashChat: sync.hashChat,
    markCharsDirty: sync.markCharsDirty,
    pushCharsNow: sync.pushCharsNow,
    pullCharsOnStartup: sync.pullCharsOnStartup,
    bumpCharMeta: sync.bumpCharMeta,
    tombChar: sync.tombChar,
    exportJSON: sync.exportJSON,
    importJSON: importFile,
    syncEnabled: sync.syncEnabled,
    setSyncEnabled: sync.setSyncEnabled,
    includeChat: sync.includeChat,
    setIncludeChat: sync.setIncludeChat,
    isPaused: sync.isPaused,
    pause: sync.pause,
    resume: sync.resume,
    dumpAll: sync.dumpAll,
    restoreAll: sync.restoreAll,
    onStatus: sync.onStatus,
    getStatus: sync.getStatus,
  };

  return {
    api: api,
    start() {
      return startSyncSideEffects(deps, sync, platform.timers);
    },
  };
}
