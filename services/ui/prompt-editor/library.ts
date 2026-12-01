/**
 * The prompt library alignment: `POST /api/presets`, the one-time merge on open, and the version
 * marker.
 *
 * Why the request lives here: the library used to be a static file under public/presets/, GET-able
 * by anyone — even a locked visitor got seeded with it. It is a POST now: a locked session gets 403
 * and not one character back. That makes "no token → no request at all" a rule of this module, not a
 * detail of the modal.
 * @module services/ui/prompt-editor/library
 */
import type { PromptEditorDeps } from "./deps";
import type { PromptEditorState } from "./state";
import type { PresetPort } from "./presets";
import type { LibraryMergeResult } from "../prompt-editor";
import { peMergeLibrary, peMergeLog } from "../prompt-editor";
import { recOf } from "./values";

/** The library version marker; the panel's "从库重载" writes the same key. */
export const LIB_VERSION_KEY = "cfw_prompt_lib_v1";

export interface EditorLibrary {
  fetchLibrary(): Promise<unknown[] | null>;
  syncLibraryIfNeeded(silent?: boolean): Promise<LibraryMergeResult | null>;
}

/**
 * Build the library client.
 * @param deps - platform ports (the live fetch, the unlock token, storage).
 * @param state - the version marker the fetch updates.
 * @param presets - the local list the merge reads and writes.
 * @returns The fetch and the boot alignment.
 */
export function createEditorLibrary(deps: PromptEditorDeps, state: PromptEditorState, presets: PresetPort): EditorLibrary {
  async function fetchLibrary(): Promise<unknown[] | null> {
    try {
      let tok = "";
      try {
        tok = deps.storage.get("cfw_unlock_token_v1") || "";
      } catch (e) {
        /* a storage-less context cannot be unlocked */
      }
      if (!tok) return null; // locked: no request at all (the server would answer 403 anyway)
      const resp = await deps.win.fetch("/api/presets", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unlockToken: tok }),
      });
      if (!resp.ok) return null;
      const data: unknown = await resp.json();
      const rec = recOf(data);
      const arr = Array.isArray(rec.presets) ? rec.presets : null;
      if (!arr || !arr.length) return null;
      const version = recOf(rec.version).presets;
      if (version) state.libraryVersion = String(version);
      return arr;
    } catch (e) {
      return null;
    }
  }

  function syncLibraryIfNeeded(silent?: boolean): Promise<LibraryMergeResult | null> {
    return fetchLibrary().then(function (pack) {
      if (!pack) return null; // locked or offline: nothing to do, and not an error
      const result = peMergeLibrary(presets.load(), pack);
      const changed = result.purged || result.added || result.orphanPurged || result.metaRefreshed;
      if (changed) {
        presets.save(result.list);
        try {
          if (state.libraryVersion) deps.storage.set(LIB_VERSION_KEY, state.libraryVersion);
        } catch (e) {
          /* the marker is an optimisation */
        }
      } else {
        try {
          if (state.libraryVersion && deps.storage.get(LIB_VERSION_KEY) !== state.libraryVersion) {
            deps.storage.set(LIB_VERSION_KEY, state.libraryVersion);
          }
        } catch (e) {
          /* the marker is an optimisation */
        }
      }
      if (!silent) {
        try {
          const line = peMergeLog(result);
          if (line) console.log(line);
        } catch (e) {
          /* console is optional */
        }
      }
      return result;
    });
  }

  return { fetchLibrary: fetchLibrary, syncLibraryIfNeeded: syncLibraryIfNeeded };
}
