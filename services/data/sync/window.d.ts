/**
 * The sync slice's page globals that no other slice declares: the session-store facade the chat
 * merge applies through and the character-card merge module.
 *
 * `dbSvc`, `authSvc`, `characterSvc`, `providersSvc`, `chatRealtimeSvc`, `feedbackSvc`,
 * `saveFileSvc` and `tauriSvc` are declared by the settings / attachments slices and `hostApi` by
 * core/host-api.ts; they are not repeated here (they are narrowed in deps.ts where the sync
 * engine's own port shape differs from the page's). `runtimeCore` is read by the adapter itself to
 * decide the plugin path, which is exactly the script's registration responsibility.
 * @module services/data/sync/window
 */
import type { SessionsPort } from "../sync";

declare global {
  interface Window {
    /** services/session/store.ts's facade: the chat merge applies its whole-map result through it. */
    sessionStoreSvc?: SessionsPort | null;
    /** services/sync/char-sync-merge.ts: the character-card conflict merge plus the hash the
     *  adapter republishes beside it (same product). */
    charSyncMerge?: {
      mergeCharsState: typeof import("../../sync/char-sync-merge").mergeCharsState;
      hash32(input: unknown): string;
    } | null;
  }
}

export {};
