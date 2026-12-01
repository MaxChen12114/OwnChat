/**
 * Preset import: the three file shapes the editor accepts (our own exported array, a SillyTavern
 * preset, a single `{name, content}`), plus the JSON-source textarea.
 *
 * Why the parse outcome is a tagged object instead of a throw: these run on user-picked files, and
 * the dialog quotes `parse` / `format` / `empty` differently. The import report is the whole point —
 * a rejected file must say what was wrong, not merely fail.
 * @module services/ui/prompt-editor/preset-import
 */
import type { PresetEntry } from "./preset-rules";
import { nextOrder } from "./preset-rules";
import type { Rec } from "./values";
import { arrOf, recOf, strOf } from "./values";

/** A row as parsed from a file, before it gets an id and a position. */
export interface ImportedPreset {
  name: string;
  content: string;
  enabled: boolean;
  group: string;
  lang: string;
  description: string;
  source: string;
  license: string;
  note: string;
}

function importedOf(raw: unknown): ImportedPreset | null {
  const r = recOf(raw);
  if (typeof r["name"] !== "string" || typeof r["content"] !== "string") return null;
  return {
    name: r["name"],
    content: r["content"],
    enabled: r["enabled"] === true,
    group: strOf(r["group"]),
    lang: strOf(r["lang"]),
    description: strOf(r["description"]),
    source: strOf(r["source"]),
    license: strOf(r["license"]),
    note: strOf(r["note"]),
  };
}

/**
 * SillyTavern preset → rows. Prompt entries flagged as markers are structural dividers, not content;
 * blank content is skipped. Enabled state comes from the last `prompt_order` group, which is the one
 * the ST UI writes; an identifier missing from it imports disabled.
 */
export function parseSillyTavernPreset(data: unknown, groupName: string): ImportedPreset[] {
  const d = recOf(data);
  const enabledMap: Record<string, boolean> = {};
  const promptOrder = arrOf(d["prompt_order"]);
  if (promptOrder.length) {
    const last = recOf(promptOrder[promptOrder.length - 1]);
    for (const o of arrOf(last["order"])) {
      const row = recOf(o);
      const ident = strOf(row["identifier"]);
      if (ident) enabledMap[ident] = row["enabled"] !== false;
    }
  }
  const out: ImportedPreset[] = [];
  for (const pr of arrOf(d["prompts"])) {
    const r = recOf(pr);
    if (r["marker"] === true) continue;
    const content = strOf(r["content"]);
    if (!content.trim()) continue;
    const name = strOf(r["name"]) || strOf(r["identifier"]) || "(未命名)";
    const ident = strOf(r["identifier"]);
    const enabled = ident && ident in enabledMap ? enabledMap[ident] : false;
    out.push({ name, content, enabled, group: groupName, lang: "", description: "", source: "", license: "", note: "" });
  }
  return out;
}

/** Parse outcome shared by the two file-text entry points. */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; code: "parse" | "format" | "empty"; message: string };

/** Accepts three shapes: our own exported array, a SillyTavern preset, a single {name, content}. */
export function parsePresetImport(text: string, fname: string): ParseResult<ImportedPreset[]> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, code: "parse", message: e instanceof Error ? e.message : String(e) };
  }
  const groupName = String(fname || "").replace(/\.json$/i, "") || "导入";
  let entries: ImportedPreset[] = [];
  if (Array.isArray(data)) {
    for (const x of data) {
      const row = importedOf(x);
      if (row) entries.push(row);
    }
  } else {
    const d = recOf(data);
    if (Array.isArray(d["prompts"])) {
      entries = parseSillyTavernPreset(data, groupName);
    } else if (typeof d["name"] === "string" && typeof d["content"] === "string") {
      entries = [{ name: d["name"], content: d["content"], enabled: d["enabled"] === true, group: "", lang: "", description: "", source: "", license: "", note: "" }];
    } else {
      return { ok: false, code: "format", message: "无法识别的预设格式（支持本应用数组 / SillyTavern 预设 / 单条 {name,content}）" };
    }
  }
  if (!entries.length) return { ok: false, code: "empty", message: "文件里没有可导入的有效条目" };
  return { ok: true, value: entries };
}

/** Append imported rows after the current tail; ids come from the caller, which owns the clock. */
export function appendImported(list: PresetEntry[], entries: ImportedPreset[], makeId: (i: number) => string): PresetEntry[] {
  const base = nextOrder(list);
  const out = list.slice();
  entries.forEach((p, i) => {
    out.push({
      id: makeId(i),
      name: p.name,
      content: p.content,
      enabled: p.enabled,
      order: base + i,
      group: p.group || "",
      lang: p.lang || "",
      description: p.description || "",
      source: p.source || "",
      license: p.license || "",
      note: p.note || "",
      file: "",
      fromLibrary: false,
    });
  });
  return out;
}

/**
 * JSON source mode: the textarea is authoritative. Rows need a string name and a string content;
 * everything else gets a default, and an id-less row gets one from `makeId` so the list stays
 * addressable. Metadata (source/license/note/lang/file) survives on purpose — a round trip through
 * this mode used to wipe provenance.
 */
export function normalizeJsonSource(text: string, makeId: (i: number) => string): ParseResult<PresetEntry[]> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, code: "parse", message: e instanceof Error ? e.message : String(e) };
  }
  if (!Array.isArray(data)) return { ok: false, code: "format", message: "JSON 顶层必须是数组" };
  const out: PresetEntry[] = [];
  data.forEach((x: unknown, i: number) => {
    const r: Rec = recOf(x);
    if (typeof r["name"] !== "string" || typeof r["content"] !== "string") return;
    out.push({
      id: strOf(r["id"]) || makeId(i),
      name: r["name"],
      content: r["content"],
      enabled: r["enabled"] === true,
      order: typeof r["order"] === "number" ? r["order"] : i,
      group: strOf(r["group"]),
      lang: strOf(r["lang"]),
      description: strOf(r["description"]),
      source: strOf(r["source"]),
      license: strOf(r["license"]),
      note: strOf(r["note"]),
      file: strOf(r["file"]),
      fromLibrary: r["fromLibrary"] === true,
    });
  });
  if (!out.length) return { ok: false, code: "empty", message: "没有有效 preset（需 name + content 字段）" };
  return { ok: true, value: out };
}
