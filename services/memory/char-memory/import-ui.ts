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
      deps.alertMsg("先挂一张角色卡（左栏角色面板）—— 知识库是「每个角色一套」的。");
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
        deps.alertMsg("读取文件失败");
        input.remove();
        return;
      }
      reader.onload = async function () {
        try {
          const r = await api.importText(card.id, f.name, String(reader.result || ""), "file");
          deps.alertMsg("已导入《" + f.name + "》到「" + card.name + "」的知识库：分 " + r.chunks + " 段，共 " + r.chars
            + " 字。\n发消息时会按话题自动命中注入；agent 也能用 kb_search / kb_read 深挖。");
        } catch (e) {
          deps.alertMsg("导入失败：" + String((e && e.message) || e));
        }
      };
      reader.readAsText(f);
      input.remove();
    });
    input.click();
  };
}
