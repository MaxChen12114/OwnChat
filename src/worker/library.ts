// src/worker/library.ts — 指令模块库 + 技能库：解锁态才下发库文本。
import { resp } from "./http.ts";
import { isUnlocked } from "./auth.ts";
import { libraryVersions, presetEntries, skillEntries } from "../prompts/registry.ts";

// 两库下发。只回 {version, presets, skills}；库文本本身就是提示词，

// 所以与 bases/neutrals 同一条纪律：**必须** isUnlocked 才回（锁定态 403，一个字符都不给）。

export async function handlePresetLibrary(request: Request, env: Env): Promise<Response> {
  let payload = null;
  try { payload = await request.json(); } catch { payload = null; }
  if (!isUnlocked(request, env, payload)) {
    return resp(JSON.stringify({ error: "Unauthorized" }), "application/json; charset=utf-8", 403);
  }
  const versions = libraryVersions();
  return resp(JSON.stringify({
    version: versions,
    presets: presetEntries().map((e) => ({ id: e.id, name: e.name, group: e.group, order: e.order, enabled: e.enabled, lang: e.lang, description: e.description, source: e.source, license: e.license, note: e.note, file: e.file, content: e.text })),
    skills: skillEntries().map((e) => ({ id: e.id, name: e.name, order: e.order, enabled: e.enabled, lang: e.lang, description: e.description, source: e.source, license: e.license, note: e.note, file: e.file, content: e.text })),
  }), "application/json; charset=utf-8", 200, { "Cache-Control": "no-store" });
}
