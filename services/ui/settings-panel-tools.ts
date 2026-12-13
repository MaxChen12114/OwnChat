/**
 * Content-panel inventory rules: which records of the tool directory may mount in the right
 * column, and how one record is narrowed to the four fields the settings card paints.
 *
 * The source is the build-injected `#toolsPageCatalog` aggregate (`window.toolCatalog.entries()`),
 * the same single parse the left rail, the right-panel tab machine and the mobile shell consume.
 * The card must not keep a hand-written service list: adding `public/tools/<id>/tool.json` is the
 * only step that should make a row appear.
 *
 * `page:false` and `embed:false` are the tab machine's own admission rule — a record that can never
 * become a right-column tab is not a content service, so the card leaves it out. The filter is
 * restated here because this module may not import the panel product (that would drag panel-host
 * into the settings bundle); test/settings-panel-tools.test.mjs locks this rule against
 * services/panel/tab-state.ts so the two cannot drift.
 *
 * When the panel service is already up, the caller may pass `panel.tools()` so capability-gated
 * records that never actually mounted are dropped too. No panel means "not ready yet", not
 * "nothing mounted": the catalog rows still render and the open button resolves the service at
 * click time.
 * @module services/ui/settings-panel-tools
 */

/** One row the content-panel card paints; every string is already safe to hand to textContent. */
export interface PanelToolEntry {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  /** Directory description; used as the row's hover title, never as visible copy. */
  readonly desc: string;
}

/** The catalog facade the page publishes as `window.toolCatalog` / the `toolCatalog` service. */
export interface ToolCatalogLike {
  entries(): unknown[];
}

/** The panel members this card reads; the full `panelSvc` has more, none of it is needed here. */
export interface PanelServiceLike {
  tools?(): unknown;
  openPage?(id: string): unknown;
  expand?(): void;
}

function recOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  return out;
}

function textOf(value: unknown): string {
  return value === null || value === undefined ? "" : typeof value === "string" ? value : String(value);
}

/**
 * Narrow the catalog to the records that can mount in the right column.
 *
 * @param entries - Raw `toolCatalog.entries()` records (or any unknown-shaped array).
 * @returns Coerced rows in catalog order, deduped by id. Malformed records are skipped, never
 *   coerced into empty rows.
 */
export function mountablePanelTools(entries: unknown): PanelToolEntry[] {
  const out: PanelToolEntry[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(entries)) return out;
  for (let i = 0; i < entries.length; i++) {
    const rec = recOf(entries[i]);
    if (rec === null) continue;
    if (rec["page"] === false || rec["embed"] === false) continue;
    const id = textOf(rec["id"]).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id: id,
      label: textOf(rec["label"]).trim() || id,
      href: textOf(rec["href"]),
      desc: textOf(rec["desc"]),
    });
  }
  return out;
}

/**
 * Ids the panel host actually mounted. `null` means the panel service is not available (or does
 * not expose `tools()`), which the card treats as "do not filter" rather than "nothing mounted".
 *
 * @param tools - The return of `panelSvc.tools()`, unknown-shaped on purpose.
 */
export function mountedPanelToolIds(tools: unknown): Set<string> | null {
  if (!Array.isArray(tools)) return null;
  const ids = new Set<string>();
  for (let i = 0; i < tools.length; i++) {
    const rec = recOf(tools[i]);
    if (rec === null) continue;
    const id = textOf(rec["id"]).trim();
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * The rows the card paints: catalog order, optionally narrowed to what the panel actually mounted.
 *
 * @param entries - Raw catalog records.
 * @param panelTools - `panelSvc.tools()` when the panel is up; omit / pass an unavailable marker
 *   (`undefined` / `null` / a non-array) to keep every mountable catalog row.
 */
export function panelToolRows(entries: unknown, panelTools?: unknown): PanelToolEntry[] {
  const rows = mountablePanelTools(entries);
  const mounted = mountedPanelToolIds(panelTools);
  return mounted === null ? rows : rows.filter((row) => mounted.has(row.id));
}
