/**
 * The v1 knowledge-base import UI: one hidden file input, one FileReader, one alert.
 *
 * Why it lives here and not in the service: a file picker is browser glue, exactly like the vector
 * loader in the memory-core wiring, and the engine's `importText` is the only thing it calls. The
 * strings (including the "hang a character card first" refusal) are verbatim from the old wiring.
 * @module services/memory/char-memory/import-ui
 */
import type { CharMemoryDeps } from "./deps";

/** The one service member the picker drives. */
export interface ImportUiApi {
  importText(
    cardId: unknown,
    title: unknown,
    text: unknown,
    src: unknown,
  ): Promise<{ ok: boolean; docId: string; chunks: number; chars: number; entities: number }>;
}

/**
 * Build the picker.
 * @param deps - the page ports (active card, input factory, reader).
 * @param api - the import entry point.
 * @returns A function that opens the picker; it answers nothing, like the old `ui()`.
 */
export function createImportUi(deps: CharMemoryDeps, api: ImportUiApi): () => void {
  return function ui(): void {
    const card = deps.activeCard() || null;
    if (!card || !card.id) {
      deps.alertMsg({ key: "memory.kb.needCard" });
      return;
    }
    const input = deps.makeFileInput();
    deps.appendToBody(input);
    input.addEventListener("change", function () {
      const f = input.files && input.files[0];
      if (!f) {
        input.remove();
        return;
      }
      const reader = deps.fileReader();
      if (!reader) {
        deps.alertMsg({ key: "memory.kb.readFailed" });
        input.remove();
        return;
      }
      reader.onload = async function () {
        try {
          const r = await api.importText(card.id, f.name, String(reader.result || ""), "file");
          deps.alertMsg({
            key: "memory.kb.imported",
            params: { name: f.name, character: card.name, chunks: r.chunks, chars: r.chars },
          });
        } catch (e) {
          deps.alertMsg({ key: "memory.kb.importFailed", params: { error: String((e && e.message) || e) } });
        }
      };
      reader.readAsText(f);
      input.remove();
    });
    input.click();
  };
}
