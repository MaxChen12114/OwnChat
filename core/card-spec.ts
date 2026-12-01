/**
 * The SillyTavern `spec` block as stored on a card: the import-only fields the platform keeps so an
 * export can hand them back unchanged.
 *
 * Why this is its own module: the whitelist is enforced at two write boundaries — the character
 * engine's `saveCard` and the `/api/data/tx` data plane that studio and the backup importer write
 * through — and two copies of the field list drift the first time one gets a new field. This is the
 * single implementation: unknown keys are dropped, every string has a length cap, and a spec whose
 * fields all come back empty collapses to `null` so a card without extras stores no spec at all.
 *
 * Boundary: no imports, no DOM, no storage, no `window` reads. The character product inlines this
 * file as a source part of `services/data/character.ts`; the Worker imports it as a plain module.
 * @module core/card-spec
 */

/** The kept fields, declared in the exact order every writer serializes them. */
export interface CardSpec {
  specVersion: string;
  creator: string;
  creatorNotes: string;
  characterVersion: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  alternateGreetings: string[];
  tags: string[];
  extensions: Record<string, unknown>;
  /** V3 `assets` entries (icon / background / emotion / embedded app), kept verbatim. Stored, never executed or rendered by this layer. */
  assets: unknown[];
}

/**
 * Budget for the V3 `assets` payload: entries are opaque blobs (often megabyte data URIs) that ride
 * inside the card row and into the cloud-sync payload. The budget is bytes-first; whatever it drops
 * is visible in the import report, which reads the kept count back from the saved card.
 *
 * Over the HTTP data plane the same row is also bounded by the request-body cap (`/api/data/exec`
 * and `/api/data/tx`, 12 MiB), which this budget deliberately stays under: base64 URIs are ASCII,
 * so 4M characters add at most ~4 MB to the JSON body plus the rest of the card. A larger card
 * would need its assets moved out of the row, not a bigger budget.
 */
const ASSET_MAX_COUNT = 40;
const ASSET_MAX_URI_CHARS = 1_500_000;
const ASSET_MAX_TOTAL_CHARS = 4_000_000;

/**
 * `unknown` -> plain-object copy. Arrays, null and scalars all become null. Copied through
 * Object.entries rather than indexed, because `typeof x === "object"` only narrows to object and an
 * index read off that would be `any`.
 */
function specRecOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  return out;
}

/** `unknown` -> fresh array; anything else becomes an empty one. Elements are not inspected. */
function specArrOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  const out: unknown[] = [];
  for (let i = 0; i < value.length; i++) out.push(value[i]);
  return out;
}

/** Strings pass through; everything else becomes "". */
function specStrOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * An asset rides along whole once it proves to be an object with a usable `uri`; `type` / `name` /
 * `ext` are not inspected, because the consumers (image, sandbox import) re-check them anyway and
 * this layer only guarantees round-trip fidelity. Entries past the count or byte budget are
 * dropped rather than truncated: a half-kept data URI is worse than a missing one.
 */
function normalizeAssets(input: unknown): unknown[] {
  const raw = specArrOf(input);
  const out: unknown[] = [];
  let total = 0;
  for (let i = 0; i < raw.length && out.length < ASSET_MAX_COUNT; i++) {
    const rec = specRecOf(raw[i]);
    if (rec === null) continue;
    const uri = specStrOf(rec["uri"]);
    if (uri === "" || uri.length > ASSET_MAX_URI_CHARS) continue;
    if (total + uri.length > ASSET_MAX_TOTAL_CHARS) break;
    total += uri.length;
    out.push(rec);
  }
  return out;
}

/**
 * Whitelist the import-only fields, each with a length cap: this input comes from the open web and
 * is not to be trusted with arbitrary structure. The data plane calls this again for every card it
 * writes, so a second pass over an already-normalized spec returns an equivalent object.
 * @param input - an untrusted `spec` value.
 * @returns `null` when every field is empty, so an import without extras stores no `spec` at all.
 */
export function normalizeCardSpec(input: unknown): CardSpec | null {
  const src = specRecOf(input);
  if (src === null) return null;
  const spec: CardSpec = {
    specVersion: specStrOf(src["specVersion"]).slice(0, 16),
    creator: specStrOf(src["creator"]).slice(0, 200),
    creatorNotes: specStrOf(src["creatorNotes"]).slice(0, 4000),
    characterVersion: specStrOf(src["characterVersion"]).slice(0, 60),
    systemPrompt: specStrOf(src["systemPrompt"]).slice(0, 20000),
    postHistoryInstructions: specStrOf(src["postHistoryInstructions"]).slice(0, 20000),
    alternateGreetings: [],
    tags: [],
    extensions: {},
    assets: [],
  };
  const greetings = specArrOf(src["alternateGreetings"]);
  for (let i = 0; i < greetings.length && spec.alternateGreetings.length < 20; i++) {
    const g = greetings[i];
    if (typeof g === "string") spec.alternateGreetings.push(g);
  }
  const tags = specArrOf(src["tags"]);
  for (let i = 0; i < tags.length && spec.tags.length < 40; i++) {
    const t = tags[i];
    if (typeof t === "string") spec.tags.push(t);
  }
  const ext = specRecOf(src["extensions"]);
  if (ext !== null) spec.extensions = ext;
  spec.assets = normalizeAssets(src["assets"]);
  const any =
    spec.specVersion.length > 0 ||
    spec.creator.length > 0 ||
    spec.creatorNotes.length > 0 ||
    spec.characterVersion.length > 0 ||
    spec.systemPrompt.length > 0 ||
    spec.postHistoryInstructions.length > 0 ||
    spec.alternateGreetings.length > 0 ||
    spec.tags.length > 0 ||
    Object.keys(spec.extensions).length > 0 ||
    spec.assets.length > 0;
  return any ? spec : null;
}
