/**
 * The preset storage seam: the three calls the editor makes against `window.presetStore`, with the
 * missing-store fallbacks the old adapter had inline.
 *
 * Why a port instead of calling the store directly: `presets.js` is a boot prerequisite but the
 * editor must survive a page where it is absent (its panes then render an empty list instead of
 * throwing). Normalisation is `pePresetsFrom`'s rule — the same one the store already applies — so
 * re-applying it here is idempotent and never invents a second reading of the stored shape.
 * @module services/ui/prompt-editor/presets
 */
import type { PromptEditorDeps } from "./deps";
import type { PresetEntry } from "../prompt-editor";
import { pePresetsFrom } from "../prompt-editor";

/** What the pane and the library alignment call. */
export interface PresetPort {
  load(): PresetEntry[];
  save(list: PresetEntry[]): void;
  uid(): string;
}

/**
 * Build the port.
 * @param deps - platform ports (the store is read through a getter, so a later mount still answers).
 * @returns load/save/uid with the original fallbacks.
 */
export function createPresetPort(deps: PromptEditorDeps): PresetPort {
  function load(): PresetEntry[] {
    try {
      const store = deps.services.presetStore;
      return store ? pePresetsFrom(store.load()) : [];
    } catch (e) {
      return [];
    }
  }

  function save(list: PresetEntry[]): void {
    try {
      const store = deps.services.presetStore;
      if (store) store.save(list);
    } catch (e) {
      /* a full storage only loses the save */
    }
  }

  function uid(): string {
    try {
      const store = deps.services.presetStore;
      return store ? store.uid() : "";
    } catch (e) {
      return "";
    }
  }

  return { load: load, save: save, uid: uid };
}
