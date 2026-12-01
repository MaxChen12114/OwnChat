/**
 * World-book rows as the editor shows and saves them: the list subtitle, the display order and the
 * save payload.
 *
 * Why the save payload lives here: it is the only place that decides what an edit may erase. Fields
 * the editor does not show (source, id) ride along from the base row, and `enabled` only ever turns
 * off — a new entry is enabled, an explicitly disabled one stays disabled through edits.
 * @module services/ui/prompt-editor/world
 */
import type { Rec } from "./values";
import { arrOf, strOf } from "./values";

/** Row subtitle: trigger mode, binding scope, then a slice of the text. */
export function worldSummary(entry: Rec): string {
  const tags: string[] = [];
  if (entry["alwaysOn"]) tags.push("常驻");
  else {
    const kw = arrOf(entry["keywords"]);
    tags.push(kw.length ? "关键词:" + kw.slice(0, 4).join("/") : "无触发词");
  }
  if (entry["scope"] === "perCard") tags.push("绑卡");
  const body = strOf(entry["content"]).slice(0, 50).replace(/\n/g, " ");
  return tags.join(" · ") + " · " + body;
}

/** Entries highest-priority-first for display; the injection order itself is the data layer's. */
export function worldSorted(entries: Rec[]): Rec[] {
  const out = entries.slice();
  out.sort((a, b) => {
    const pa = typeof a["priority"] === "number" ? a["priority"] : 0;
    const pb = typeof b["priority"] === "number" ? b["priority"] : 0;
    return pb - pa;
  });
  return out;
}

/**
 * Build the entry payload from the editor's field map. A blank name *and* a blank body is refused;
 * either alone is allowed, because renaming happens before the text is written. `enabled` only ever
 * turns off: a new entry is enabled, and an explicitly disabled one stays disabled through edits.
 */
export function worldSaveFields(base: Rec | null, fields: Record<string, string>): { ok: boolean; entry: Rec } {
  const name = (fields["name"] || "").trim();
  const content = fields["content"] || "";
  if (!name && !content.trim()) return { ok: false, entry: {} };
  const scope = fields["scope"] === "perCard" ? "perCard" : "global";
  const b = base || {};
  const priority = parseInt(fields["priority"] || "", 10);
  return {
    ok: true,
    entry: {
      id: strOf(b["id"]),
      name,
      keywords: fields["keywords"] || "",
      content,
      alwaysOn: fields["alwaysOn"] === "1",
      priority: Number.isFinite(priority) ? priority : 0,
      scope,
      boundCardId: scope === "perCard" ? fields["boundCardId"] || "" : "",
      enabled: base && b["enabled"] === false ? false : true,
      source: base ? b["source"] : "",
    },
  };
}
