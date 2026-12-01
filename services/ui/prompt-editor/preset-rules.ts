/**
 * The preset list's own rules: normalization, injection order, display buckets, row edits and the
 * library reconciliation. Pure functions over plain rows — no storage, no DOM, no clock.
 *
 * Why this is its own module: the editor's three rewrites that matter all start from these rows.
 * The merge is a three-rule contract — add what the library gained, drop only `rphub-*` legacy and
 * orphaned `lib-*` rows, and never touch anything the user edited — and it must be idempotent,
 * because it runs on every open.
 * @module services/ui/prompt-editor/preset-rules
 */
import type { Rec } from "./values";
import { arrOf, recOf, strOf } from "./values";

/** One instruction module. `order` is the injection order (0 first); `group` is the display bucket. */
export interface PresetEntry {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  order: number;
  group: string;
  lang: string;
  description: string;
  source: string;
  license: string;
  note: string;
  file: string;
  fromLibrary: boolean;
}

/** The library's copy of one entry, as POST /api/presets returns it. */
export type LibraryPack = unknown[];

/**
 * Coerce one stored row into a PresetEntry. Rows without a name are dropped by the caller: an
 * unnamed row cannot be addressed by any control in the editor.
 */
function presetOf(raw: unknown, index: number): PresetEntry | null {
  const r = recOf(raw);
  const name = strOf(r["name"]);
  if (!name) return null;
  const id = strOf(r["id"]) || "preset-" + String(index);
  return {
    id,
    name,
    content: strOf(r["content"]),
    enabled: r["enabled"] === true,
    order: typeof r["order"] === "number" ? r["order"] : index,
    group: strOf(r["group"]),
    lang: strOf(r["lang"]),
    description: strOf(r["description"]),
    source: strOf(r["source"]),
    license: strOf(r["license"]),
    note: strOf(r["note"]),
    file: strOf(r["file"]),
    fromLibrary: r["fromLibrary"] === true,
  };
}

/** Normalize a whole stored array. Missing/non-array input reads as "no presets", never as an error. */
export function presetsFrom(raw: unknown): PresetEntry[] {
  const out: PresetEntry[] = [];
  arrOf(raw).forEach((row, i) => {
    const p = presetOf(row, i);
    if (p) out.push(p);
  });
  return out;
}

/** Injection order, ascending. Copies: callers keep their own array intact. */
export function sortByOrder(list: PresetEntry[]): PresetEntry[] {
  const out = list.slice();
  out.sort((a, b) => (a.order || 0) - (b.order || 0));
  return out;
}

/** Display buckets in first-seen order. The empty group is a bucket too — it renders without a header. */
export interface PresetBucket {
  group: string;
  items: PresetEntry[];
}

export function groupBuckets(list: PresetEntry[]): PresetBucket[] {
  const order: string[] = [];
  const map: Record<string, PresetEntry[]> = {};
  for (const p of list) {
    const g = p.group || "";
    if (!(g in map)) {
      map[g] = [];
      order.push(g);
    }
    map[g].push(p);
  }
  return order.map((g) => ({ group: g, items: map[g] }));
}

/** Row preview: an 80-character slice with newlines squeezed, ellipsis when cut. */
export interface PresetPreview {
  text: string;
  truncated: boolean;
}

export function presetPreview(content: string): PresetPreview {
  const src = content || "";
  const cut = src.length > 80;
  return { text: cut ? src.slice(0, 80).replace(/\n/g, " ") + "…" : src.replace(/\n/g, " "), truncated: cut };
}

/** Next free order value. */
export function nextOrder(list: PresetEntry[]): number {
  return list.reduce((m, x) => Math.max(m, x.order || 0), -1) + 1;
}

/** Append a fresh, disabled preset at the end. The caller opens its editor straight away. */
export function presetCreate(list: PresetEntry[], id: string, name: string): { list: PresetEntry[]; created: PresetEntry } {
  const created: PresetEntry = {
    id,
    name,
    content: "",
    enabled: false,
    order: nextOrder(list),
    group: "",
    lang: "",
    description: "",
    source: "",
    license: "",
    note: "",
    file: "",
    fromLibrary: false,
  };
  return { list: list.concat([created]), created };
}

/** Save an edit. A blank name is refused — the row would become unaddressable. */
export function presetEdit(list: PresetEntry[], id: string, name: string, content: string): { ok: boolean; list: PresetEntry[] } {
  const trimmed = (name || "").trim();
  if (!trimmed) return { ok: false, list };
  return { ok: true, list: list.map((p) => (p.id === id ? { ...p, name: trimmed, content } : p)) };
}

export function presetToggle(list: PresetEntry[], id: string, enabled: boolean): PresetEntry[] {
  return list.map((p) => (p.id === id ? { ...p, enabled } : p));
}

export function presetRemove(list: PresetEntry[], id: string): PresetEntry[] {
  return list.filter((p) => p.id !== id);
}

/**
 * Move one row up (-1) or down (+1) by swapping `order` values. Returns null when there is nowhere
 * to go: the wiring then skips the save, so an arrow click at the top of the list writes nothing.
 */
export function presetMove(list: PresetEntry[], id: string, dir: number): PresetEntry[] | null {
  const sorted = sortByOrder(list);
  const i = sorted.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const j = i + dir;
  if (j < 0 || j >= sorted.length) return null;
  const a = sorted[i];
  const b = sorted[j];
  sorted[i] = { ...a, order: b.order };
  sorted[j] = { ...b, order: a.order };
  return sorted;
}

/**
 * Drop one row onto another: the dragged row lands at the target's index, takes the target's group,
 * and every row is renumbered 0..n-1 (the list is now the order). An unknown target appends.
 */
export function presetDrop(list: PresetEntry[], dragId: string, targetId: string): PresetEntry[] {
  const sorted = sortByOrder(list);
  const di = sorted.findIndex((x) => x.id === dragId);
  if (di < 0) return sorted;
  const moved = sorted.splice(di, 1)[0];
  const ti = sorted.findIndex((x) => x.id === targetId);
  if (ti < 0) sorted.push(moved);
  else sorted.splice(ti, 0, { ...moved, group: sorted[ti].group || "" });
  return sorted.map((x, i) => ({ ...x, order: i }));
}

/** Delete a whole display bucket. The wiring asks for confirmation with the count first. */
export function groupRemove(list: PresetEntry[], group: string): PresetEntry[] {
  return list.filter((p) => (p.group || "") !== group);
}

/** How many rows a bucket holds (the confirmation prompt needs it). */
export function groupCount(list: PresetEntry[], group: string): number {
  return list.filter((p) => (p.group || "") === group).length;
}

/** What one library reconciliation changed. All zero means "library unchanged, nothing written". */
export interface LibraryMergeResult {
  list: PresetEntry[];
  purged: number;
  orphanPurged: number;
  added: number;
  metaRefreshed: number;
  total: number;
}

const LIB_PREFIX = "lib-";
const RP_HUB_IDS = /^rphub-/;

/**
 * Reconcile the local list with the library pack.
 *
 * Rules, all three needed: ① the library's new ids are appended disabled, so an update never changes
 * what gets injected; ② rows the library no longer has are dropped only when they are library-owned
 * (`lib-*`) — the RP-Hub starter set (`rphub-*`) is purged unconditionally because its files no
 * longer exist, while user rows keep their own ids and are never touched; ③ for ids present on both
 * sides only the provenance metadata is refreshed, so an edited row keeps its text and still learns
 * which repo file it came from.
 */
export function mergeLibrary(list: PresetEntry[], pack: LibraryPack): LibraryMergeResult {
  const seen: Record<string, boolean> = {};
  for (const p of list) if (p.id) seen[p.id] = true;

  let cur = list.filter((p) => !RP_HUB_IDS.test(p.id));
  const purged = list.length - cur.length;

  const packIds: Record<string, boolean> = {};
  const packById: Record<string, Rec> = {};
  for (const e of pack) {
    const r = recOf(e);
    const id = strOf(r["id"]);
    if (!id) continue;
    packIds[id] = true;
    packById[id] = r;
  }

  const beforeOrphan = cur.length;
  cur = cur.filter((p) => !(p.id.indexOf(LIB_PREFIX) === 0 && !packIds[p.id]));
  const orphanPurged = beforeOrphan - cur.length;

  let metaRefreshed = 0;
  cur = cur.map((p) => {
    const e = packById[p.id];
    if (!e) return p;
    const next: PresetEntry = { ...p };
    const file = strOf(e["file"]);
    if (file && next.file !== file) {
      next.file = file;
      metaRefreshed++;
    }
    const source = strOf(e["source"]);
    if (source && next.source !== source) {
      next.source = source;
      metaRefreshed++;
    }
    const license = strOf(e["license"]);
    if (license && next.license !== license) {
      next.license = license;
      metaRefreshed++;
    }
    const note = strOf(e["note"]);
    if (note && next.note !== note) {
      next.note = note;
      metaRefreshed++;
    }
    const lang = strOf(e["lang"]);
    if (lang && next.lang !== lang) {
      next.lang = lang;
      metaRefreshed++;
    }
    const description = strOf(e["description"]);
    if (description && next.description !== description) {
      next.description = description;
      metaRefreshed++;
    }
    return next;
  });

  let added = 0;
  let maxOrder = cur.reduce((m, x) => Math.max(m, x.order || 0), -1);
  for (const e of pack) {
    const r = recOf(e);
    const id = strOf(r["id"]);
    if (!id || seen[id]) continue;
    cur.push({
      id,
      name: strOf(r["name"]) || id,
      content: strOf(r["content"]),
      enabled: r["enabled"] === true,
      order: typeof r["order"] === "number" ? r["order"] : ++maxOrder,
      group: strOf(r["group"]),
      lang: strOf(r["lang"]),
      description: strOf(r["description"]),
      source: strOf(r["source"]),
      license: strOf(r["license"]),
      note: strOf(r["note"]),
      file: strOf(r["file"]),
      fromLibrary: true,
    });
    seen[id] = true;
    added++;
  }

  return { list: cur, purged, orphanPurged, added, metaRefreshed, total: cur.length };
}

/**
 * "Reload from library" — the explicit, confirmed overwrite. Differs from the merge on rule ②: rows
 * the library still has are replaced with the file text, user rows are still kept untouched.
 */
export function reloadFromLibrary(list: PresetEntry[], pack: LibraryPack): { list: PresetEntry[]; overwritten: number; added: number } {
  const byId: Record<string, Rec> = {};
  for (const e of pack) {
    const r = recOf(e);
    const id = strOf(r["id"]);
    if (id) byId[id] = r;
  }
  let overwritten = 0;
  const next = list.map((p) => {
    const e = byId[p.id];
    if (!e) return p;
    overwritten++;
    return {
      ...p,
      name: strOf(e["name"]) || p.name,
      content: strOf(e["content"]) || p.content,
      group: strOf(e["group"]),
      description: strOf(e["description"]),
      source: strOf(e["source"]),
      license: strOf(e["license"]),
      note: strOf(e["note"]),
      lang: strOf(e["lang"]),
      file: strOf(e["file"]),
      fromLibrary: true,
    };
  });
  const have: Record<string, boolean> = {};
  for (const p of next) if (p.id) have[p.id] = true;
  let maxOrder = next.reduce((m, x) => Math.max(m, x.order || 0), -1);
  let added = 0;
  for (const e of pack) {
    const r = recOf(e);
    const id = strOf(r["id"]);
    if (!id || have[id]) continue;
    next.push({
      id,
      name: strOf(r["name"]) || id,
      content: strOf(r["content"]),
      enabled: r["enabled"] === true,
      order: typeof r["order"] === "number" ? r["order"] : ++maxOrder,
      group: strOf(r["group"]),
      lang: strOf(r["lang"]),
      description: strOf(r["description"]),
      source: strOf(r["source"]),
      license: strOf(r["license"]),
      note: strOf(r["note"]),
      file: strOf(r["file"]),
      fromLibrary: true,
    });
    have[id] = true;
    added++;
  }
  return { list: next, overwritten, added };
}

/** How many rows the library owns in this list — the reload confirmation quotes it. */
export function libraryOwnedCount(list: PresetEntry[], pack: LibraryPack): number {
  const ids: Record<string, boolean> = {};
  for (const e of pack) {
    const id = strOf(recOf(e)["id"]);
    if (id) ids[id] = true;
  }
  return list.filter((p) => ids[p.id]).length;
}
