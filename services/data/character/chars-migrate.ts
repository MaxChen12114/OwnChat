/**
 * The one-time copy from the legacy IndexedDB card stores into the SQL `chars` table, as two pure
 * steps: plan the rows, then write and verify them.
 *
 * Why it is separate from the browser half: planning and verifying never touch `indexedDB` — they
 * take the dump and the store — so the mapping rules are testable against SQLite without a browser.
 * The marker (`CHARS_IDB_MIGRATED_KEY`) and the decision to drop the old database stay with the
 * caller; a throw from the write step means the copy is incomplete and the database must stay.
 * @module services/data/character/chars-migrate
 */
import type { CardStore, CharsMigrationPlan, RawCard } from "./types";
import { cardArrOf, cardRecOf, cardStrOf } from "./values";
import { cardRowOf } from "./store";

/**
 * Map a legacy `tavern_chars_v2` dump onto the SQL shape without touching either store.
 *
 * Rules, each mirroring the old adapter: a card without a usable id is skipped (the old keyPath
 * would have rejected it); a repeated id keeps the last occurrence (IndexedDB could not repeat it);
 * a score whose card is gone is skipped and counted — the SQL row is the only place it could live,
 * and a synthetic card would surface in the panel. The old rows' `updatedAt` stamps are dropped on
 * purpose: they existed for the legacy last-writer-wins blob merge, which the SQL path does not run;
 * the SQL store stamps its own on write.
 * @param dump - `{cards, affections}` as the two stores returned them; anything else is empty.
 * @returns The rows to write plus how many inputs the rules dropped, for the boot report.
 */
export function planMigration(dump: unknown): CharsMigrationPlan {
  const src = cardRecOf(dump) || {};
  const rawCards = cardArrOf(src["cards"]);
  const rawAffections = cardArrOf(src["affections"]);
  const byId = new Map<string, RawCard>();
  let skippedCards = 0;
  for (let i = 0; i < rawCards.length; i++) {
    const rec = cardRecOf(rawCards[i]);
    const id = rec !== null ? cardStrOf(rec["id"]) : "";
    if (rec === null || id === "") {
      skippedCards++;
      continue;
    }
    byId.set(id, rec);
  }
  const cards: RawCard[] = [];
  byId.forEach(function (card) {
    cards.push(card);
  });
  const affections: { cardId: string; value: number }[] = [];
  const seen = new Set<string>();
  let skippedAffections = 0;
  for (let i = 0; i < rawAffections.length; i++) {
    const rec = cardRecOf(rawAffections[i]);
    const cardId = rec !== null ? cardStrOf(rec["cardId"]) : "";
    const value = rec !== null ? rec["value"] : null;
    if (cardId === "" || typeof value !== "number" || !isFinite(value) || !byId.has(cardId)) {
      skippedAffections++;
      continue;
    }
    if (seen.has(cardId)) {
      skippedAffections++;
      continue;
    }
    seen.add(cardId);
    affections.push({ cardId: cardId, value: value });
  }
  return { cards: cards, affections: affections, skippedCards: skippedCards, skippedAffections: skippedAffections };
}

/**
 * Write a migration plan and verify it read back. The caller may drop the legacy IndexedDB only
 * after this resolves; a throw means the copy is incomplete and the old database must stay.
 * Writing the same plan twice is safe (upsert), which is what makes a retry after a crash work.
 * @throws When any planned card or score is not readable afterwards — the exact id is in the message.
 */
export async function applyMigration(
  store: CardStore,
  plan: CharsMigrationPlan
): Promise<{ cards: number; affections: number }> {
  if (!store || typeof store.put !== "function") throw new Error("character: a card store is required");
  const ids: string[] = [];
  for (let i = 0; i < plan.cards.length; i++) {
    ids.push(cardRowOf(plan.cards[i]).id);
    await store.put(plan.cards[i]);
  }
  for (let i = 0; i < plan.affections.length; i++) {
    await store.putAffection(plan.affections[i].cardId, plan.affections[i].value);
  }
  const written = await store.all();
  const have = new Set<string>();
  for (let i = 0; i < written.length; i++) have.add(cardStrOf(written[i]["id"]));
  for (let i = 0; i < ids.length; i++) {
    if (!have.has(ids[i])) throw new Error("character: migration lost card " + ids[i]);
  }
  for (let i = 0; i < plan.affections.length; i++) {
    const back = await store.getAffection(plan.affections[i].cardId);
    if (back !== plan.affections[i].value) {
      throw new Error("character: migration lost the affection of card " + plan.affections[i].cardId);
    }
  }
  return { cards: ids.length, affections: plan.affections.length };
}
