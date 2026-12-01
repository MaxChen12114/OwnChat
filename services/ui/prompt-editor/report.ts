/**
 * What the user is told after an import and an export: the report lines, the export filenames and
 * the one-shot library-alignment log line.
 *
 * Why the report is built after the saves settle: the asset count is read back from the stored card,
 * because the data layer's quota may have trimmed the list — reporting the raw count would claim
 * more than was kept. That is the one number in this module that depends on the save result.
 * @module services/ui/prompt-editor/report
 */
import type { ImportReport } from "./cards";
import type { LibraryMergeResult } from "./preset-rules";
import type { Rec } from "./values";
import { arrOf } from "./values";

/** Everything the report needs, gathered by the wiring after the saves settle. */
export interface ImportSummaryInput {
  saved: number;
  reports: ImportReport[];
  /** Saved card specs, index-aligned with `reports`; null where the save failed. */
  savedSpecs: (Rec | null)[];
  loreImported: number;
  loreSkipped: number;
  rejected: number;
}

/**
 * The import dialog's lines. The asset count is read back from the stored card because the data
 * layer's quota may have trimmed the list — reporting the raw count would claim more than was kept.
 */
export function importReportLines(input: ImportSummaryInput): string[] {
  const lore = input.loreImported ? "，及内嵌世界书 " + input.loreImported + " 条" : "";
  const lines: string[] = ["已导入 " + input.saved + " 张角色卡" + lore + "。"];
  if (input.rejected) lines.push("· 被拒 " + input.rejected + " 个（缺 name/description/first_mes）");
  const first = input.reports[0];
  if (first) {
    const stored = first.stored.slice();
    const dropped = first.dropped.slice();
    const spec = input.savedSpecs[0];
    if (first.assetsRaw && spec) {
      const kept = arrOf(spec["assets"]).length;
      stored.push("assets(" + kept + "/" + first.assetsRaw + ")");
      if (kept < first.assetsRaw) dropped.push("assets(" + (first.assetsRaw - kept) + " 条无效或超配额)");
    }
    if (first.used.length) lines.push("· 映射进卡：" + first.used.join(", "));
    if (stored.length) lines.push("· 原样存着（导出 V2 会还回去，本应用暂不使用）：" + stored.join(", "));
    if (dropped.length) lines.push("· 丢弃：" + dropped.join(", "));
    if (first.failedExamples) {
      lines.push("· 有 " + first.failedExamples + " 段示例对话没解析成对（可用 {{user}}: / {{char}}: 分隔，或手动补）");
    }
  }
  if (input.loreSkipped) {
    lines.push("· 有 " + input.loreSkipped + " 张卡自带世界书：多卡导入时不自动并（哪张绑哪本没法定），请单卡导入一次");
  }
  return lines;
}

/** Export filenames. `isoNow` is the caller's clock; the date part is what distinguishes two exports. */
export function exportName(kind: "presets" | "chars-v2" | "chars-internal" | "lorebook", isoNow: string): string {
  const day = isoNow.slice(0, 10);
  if (kind === "presets") return "ownchat-presets-" + day + ".json";
  if (kind === "chars-v2") return "ownchat-characters-v2-" + day + ".json";
  if (kind === "chars-internal") return "ownchat-characters-internal-" + day + ".json";
  return "ownchat-lorebook-" + day + ".json";
}

/** One-shot library-alignment log line, or "" when the merge changed nothing worth printing. */
export function mergeLog(result: LibraryMergeResult): string {
  if (!result.purged && !result.added) return "";
  return "[prompt-editor] 库已对齐：新增 " + result.added + " 条，清理旧 starter " + result.purged + " 条，清理孤儿 lib-* " + result.orphanPurged + " 条";
}
