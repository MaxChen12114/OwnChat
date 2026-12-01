/**
 * The one page global the skills card needs that no other slice declares: the ZIP reader global the
 * lazy loader fetches (`/shared/lib/zip-read.js` → `window.ZipRead`). `feedbackSvc`, `slotRegistry`,
 * `cardShell` and `escapeSvc` are declared by the settings / attachments slices and hostApi is declared
 * by core/host-api.ts; they are not repeated here.
 * @module services/agent/skills/window
 */

declare global {
  interface Window {
    /** lib/zip-read.ts as the skill-pack importer sees it; absent until the lazy script loads. */
    ZipRead?: import("../../../lib/zip-read").ZipReadApi;
  }
}

export {};
