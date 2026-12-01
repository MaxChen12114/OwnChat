/**
 * The SQL card store over the DbPort facade: one `chars(id, name, data)` row per card, with the
 * affection score riding in the row's reserved bag.
 *
 * Why the score lives in the card row: the schema has no affections table, and `char_kv` is the
 * notebook the character can read and write through `char_db_*`, so a second row there would surface
 * as a notebook entry. Keeping it in the row's reserved bag makes a card one row and deletion one
 * `DELETE`.
 *
 * Why the row mapping is here too: `cardRowOf` and the bag split are the only two translations
 * between "a card" and "a row", and every writer of the table goes through them.
 * @module services/data/character/store
 */
import type { CardSqlPort, CardStore, RawCard, SqlCardStoreOptions } from "./types";
import { cardRecOf, cardStrOf } from "./values";

/**
 * Reserved top-level key inside `chars.data` for state that belongs to the row but is not card
 * content. The schema has no affections table and `char_kv` is the user-visible notebook, so the
 * score rides in the card's own row; reading strips the bag before anyone sees a card.
 */
const ROW_STATE_KEY = "__ownchat";
/** Sub-key of the reserved bag holding `{value, updatedAt}` for the affection score. */
const ROW_AFFECTION_KEY = "affection";

/**
 * `chars.data` → its two halves: the card record as stored, and the reserved state bag (empty when
 * the row never carried one). `null` means the column is not a JSON object — a corrupt row, which
 * the caller reports instead of coercing.
 */
function splitRowData(text: unknown): { card: RawCard; state: Record<string, unknown> } | null {
  if (typeof text !== "string" || text === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return null;
  }
  const card = cardRecOf(parsed);
  if (card === null) return null;
  const state = cardRecOf(card[ROW_STATE_KEY]) || {};
  delete card[ROW_STATE_KEY];
  return { card: card, state: state };
}

/**
 * One card → its `chars` row. `id` and `name` are copied out of the JSON because the table indexes
 * them; `data` keeps the whole record so fields this module does not own survive the round trip.
 * A card without an id throws: the store could not address it, and the old keyPath rejected it too.
 */
export function cardRowOf(card: unknown): { id: string; name: string; data: string } {
  const rec = cardRecOf(card);
  if (rec === null) throw new Error("character: card must be an object");
  const id = cardStrOf(rec["id"]);
  if (id === "") throw new Error("character: card has no id");
  return { id: id, name: cardStrOf(rec["name"]), data: JSON.stringify(rec) };
}

/**
 * SQL-backed {@link CardStore} over the unified `chars` table.
 *
 * Where the score lives: the schema has no affections table, and `char_kv` is the notebook the
 * character can read and write through `char_db_*`, so a second row there would surface as a
 * notebook entry. Keeping it in the card row's reserved bag makes a card one row and deletion one
 * `DELETE`.
 *
 * Write shape: the port has no interactive transaction, so a write that must keep the bag reads the
 * row first and then upserts. `putAffection` on a missing row is a documented no-op: the caller's
 * active card is stale and `refresh()` drops it, while inventing a row here would show a ghost card
 * in the panel. `all()` orders by id, which is the key order IndexedDB returned.
 * @param port - `exec(sql, params)`; the DbPort facade is the production implementation.
 * @param options - clock and the corrupt-row sink.
 */
export function sqlCardStore(port: CardSqlPort, options?: SqlCardStoreOptions): CardStore {
  if (!port || typeof port.exec !== "function") throw new Error("character: a SQL port is required");
  const opts = options || {};
  const clock = typeof opts.now === "function" ? opts.now : Date.now;
  const onCorrupt = typeof opts.onCorruptRow === "function" ? opts.onCorruptRow : null;

  /** Rows as the table holds them; `data` stays the raw text so a corrupt row can be reported. */
  async function rows(sql: string, params?: unknown[]): Promise<{ id: string; name: string; data: unknown }[]> {
    const res = await port.exec(sql, params);
    const raw = res && Array.isArray(res.rows) ? res.rows : [];
    const out: { id: string; name: string; data: unknown }[] = [];
    for (let i = 0; i < raw.length; i++) {
      const rec = cardRecOf(raw[i]);
      if (rec === null) continue;
      out.push({ id: cardStrOf(rec["id"]), name: cardStrOf(rec["name"]), data: rec["data"] });
    }
    return out;
  }

  async function rowOf(id: string): Promise<{ id: string; name: string; data: unknown } | null> {
    const found = await rows("SELECT id, name, data FROM chars WHERE id = ?", [id]);
    return found.length > 0 ? found[0] : null;
  }

  /** Read the bag, hand it to `mutate`, write the row back. No row means nothing to attach to. */
  async function updateState(cardId: string, mutate: (state: Record<string, unknown>) => boolean): Promise<void> {
    const row = await rowOf(cardId);
    if (row === null) return;
    const split = splitRowData(row.data);
    const card = split !== null ? split.card : { id: row.id, name: row.name };
    const state = split !== null ? split.state : {};
    if (!mutate(state)) return;
    if (Object.keys(state).length > 0) card[ROW_STATE_KEY] = state;
    else delete card[ROW_STATE_KEY];
    await port.exec("UPDATE chars SET data = ? WHERE id = ?", [JSON.stringify(card), cardId]);
  }

  return {
    async all(): Promise<RawCard[]> {
      const list = await rows("SELECT id, name, data FROM chars ORDER BY id");
      const out: RawCard[] = [];
      for (let i = 0; i < list.length; i++) {
        const split = splitRowData(list[i].data);
        if (split === null) {
          if (onCorrupt !== null) onCorrupt(list[i].id, new Error("chars.data is not a JSON object"));
          continue;
        }
        out.push(split.card);
      }
      return out;
    },

    async put(card: unknown): Promise<void> {
      const row = cardRowOf(card);
      const existing = await rowOf(row.id);
      const split = existing !== null ? splitRowData(existing.data) : null;
      const rec = cardRecOf(card);
      let data = row.data;
      if (rec !== null && split !== null && Object.keys(split.state).length > 0) {
        rec[ROW_STATE_KEY] = split.state;
        data = JSON.stringify(rec);
      }
      await port.exec(
        "INSERT INTO chars (id, name, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, data = excluded.data",
        [row.id, row.name, data]
      );
    },

    async remove(id: unknown): Promise<void> {
      const cardId = cardStrOf(id);
      if (cardId === "") return;
      await port.exec("DELETE FROM chars WHERE id = ?", [cardId]);
    },

    async getAffection(cardId: unknown): Promise<number | null> {
      const id = cardStrOf(cardId);
      if (id === "") return null;
      const row = await rowOf(id);
      if (row === null) return null;
      const split = splitRowData(row.data);
      if (split === null) return null;
      const aff = cardRecOf(split.state[ROW_AFFECTION_KEY]);
      return aff !== null && typeof aff["value"] === "number" ? aff["value"] : null;
    },

    async putAffection(cardId: unknown, value: number): Promise<void> {
      const id = cardStrOf(cardId);
      if (id === "" || typeof value !== "number" || !isFinite(value)) return;
      await updateState(id, function (state) {
        state[ROW_AFFECTION_KEY] = { value: value, updatedAt: clock() };
        return true;
      });
    },

    async removeAffection(cardId: unknown): Promise<void> {
      const id = cardStrOf(cardId);
      if (id === "") return;
      await updateState(id, function (state) {
        if (!Object.prototype.hasOwnProperty.call(state, ROW_AFFECTION_KEY)) return false;
        delete state[ROW_AFFECTION_KEY];
        return true;
      });
    },
  };
}
