/**
 * The character slice's browser data layer: the SQL card store over the DbPort facade, the one-time
 * copy of the legacy IndexedDB cards, and the sibling-domain hooks `createCharacter` is built with.
 *
 * Why this is a separate module from the engine: services/data/character.ts is the testable data
 * layer (no `window`, no `indexedDB`, no clock); everything that only a browser can do — opening
 * `tavern_chars_v2`, reading the migration marker, dispatching `character:changed`, forwarding to
 * the scene / memory / lorebook services — lives here. The adapter passes one
 * {@link CharacterDeps}; this module is the only place those services are reached.
 *
 * The migration contract is unchanged: the copy writes the marker and drops the old database only
 * after every card and score read back; a failure keeps the database and leaves the marker absent
 * so the next boot retries.
 * @module services/data/character/data
 */
import { CHARS_IDB_MIGRATED_KEY, applyCharsMigration, createCharacter, createSqlCardStore, planCharsMigration } from "../character";
import type { CharacterApi } from "../character";
import type { CharacterDeps } from "./deps";

/** The legacy database the one-time copy reads; never written again. */
const LEGACY_DB = "tavern_chars_v2";
const ST_CARD = "chars";
const ST_AFF = "affections";

/** One legacy dump: the two object stores as they were. */
interface LegacyDump {
  cards: unknown[];
  affections: unknown[];
}

/** Raw IndexedDB request → promise, the shape the migration reader needs. */
interface IdbResultEvent {
  target: { result?: unknown };
}

/** The character data half: the engine plus the one-time legacy copy. */
export interface CharacterData {
  api: CharacterApi;
  /** @returns how many cards landed in SQL (0 when there was nothing to do or the copy failed). */
  migrate(): Promise<number>;
}

/** Open (and, on a fresh profile, create) the legacy database. */
function openLegacyDb(): Promise<IDBDatabase> {
  return new Promise(function (resolve, reject) {
    const q = window.indexedDB.open(LEGACY_DB, 2);
    q.onupgradeneeded = function () {
      const d = q.result;
      if (!d.objectStoreNames.contains(ST_CARD)) d.createObjectStore(ST_CARD, { keyPath: "id" });
      if (!d.objectStoreNames.contains(ST_AFF)) d.createObjectStore(ST_AFF, { keyPath: "cardId" });
    };
    q.onsuccess = function () {
      resolve(q.result);
    };
    q.onerror = function () {
      reject(q.error);
    };
  });
}

/** Read one whole object store. */
function getAllFrom(db: IDBDatabase, name: string): Promise<unknown[]> {
  return new Promise(function (resolve, reject) {
    const t = db.transaction(name, "readonly").objectStore(name).getAll();
    t.onsuccess = function () {
      resolve(t.result || []);
    };
    t.onerror = function () {
      reject(t.error);
    };
  });
}

/** Both stores in one read; the database closes afterwards. */
function readLegacyCards(): Promise<LegacyDump> {
  return openLegacyDb().then(function (db) {
    return getAllFrom(db, ST_CARD).then(function (cards) {
      return getAllFrom(db, ST_AFF).then(function (affections) {
        db.close();
        return { cards: cards, affections: affections };
      });
    });
  });
}

/** Drop the legacy database; a second tab holding it only logs and leaves the copy behind. */
function dropLegacyDb(): Promise<void> {
  return new Promise(function (resolve) {
    const req = window.indexedDB.deleteDatabase(LEGACY_DB);
    req.onsuccess = req.onerror = function () {
      resolve();
    };
    // A second tab still holding the database blocks deletion until it closes. The migration
    // marker is what stops a re-run, so the leftover copy is reported and left behind, not
    // retried forever.
    req.onblocked = function () {
      try {
        console.warn("[character] 旧角色库被其他标签页占用，删除被跳过（迁移已完成，不再重试）");
      } catch (e) {
        /* console may be gone */
      }
      resolve();
    };
  });
}

/** Build the data half from resolved dependencies. */
export function createCharacterData(deps: CharacterDeps): CharacterData {
  const storage = deps.storage;

  // ── SQL card store ─────────────────────────────────────────────────────────
  // `chars(id, name, data)` through the DbPort facade; the affection score rides in the row's
  // reserved bag. The port is resolved per call because the facade may switch adapters under us
  // (tauri vs d1) without this closure being rebuilt.
  const cards = createSqlCardStore(
    {
      exec: function (sql: string, params?: unknown[]) {
        const svc = deps.services.db;
        if (!svc || typeof svc.exec !== "function") throw new Error("角色卡存储未接线：dbSvc 缺失（db.js 未加载）");
        return svc.exec(sql, params);
      },
    },
    {
      now: function () {
        return Date.now();
      },
      onCorruptRow: function (id: string, e: unknown) {
        try {
          console.warn("[character] 角色卡行损坏，已跳过：" + id, e);
        } catch (x) {
          /* console may be gone */
        }
      },
    },
  );

  /**
   * One-time legacy copy. Resolves the number of cards that landed in SQL (0 when there was nothing
   * to do, the marker is present, or the copy failed). It writes the marker and drops the old
   * database only after every card and score read back; a failure keeps the database and leaves the
   * marker absent so the next boot retries. The active-card id lives in localStorage and keeps
   * pointing at the same `u_<base36>` ids, so nothing has to be rewritten.
   */
  function migrateLegacyCards(): Promise<number> {
    if (storage.getItem(CHARS_IDB_MIGRATED_KEY)) return Promise.resolve(0);
    if (!window.indexedDB) return Promise.resolve(0);
    return readLegacyCards()
      .then(function (dump) {
        const plan = planCharsMigration(dump);
        return applyCharsMigration(cards, plan).then(function (counts) {
          return dropLegacyDb().then(function () {
            storage.setItem(CHARS_IDB_MIGRATED_KEY, JSON.stringify({
              at: Date.now(),
              cards: counts.cards,
              affections: counts.affections,
              skippedCards: plan.skippedCards,
              skippedAffections: plan.skippedAffections,
            }));
            return counts.cards;
          });
        });
      })
      .catch(function (e) {
        // Loud on purpose: at this point the old database is still the only complete copy.
        try {
          console.error("[character] 角色卡迁移到 SQL 失败，旧 IndexedDB 保留待下次重试：", e);
          deps.win.dispatch("character:migration-error", { message: String((e && e.message) || e) });
        } catch (x) {
          /* console / dispatch may be gone */
        }
        return 0;
      });
  }

  const api = createCharacter({
    storage: storage,
    cards: cards,
    notify: function () {
      deps.win.dispatch("character:changed");
    },
    now: function () {
      return Date.now();
    },
    // Cards live in D1 now, which *is* the sync; the legacy /sync/chars KV channel only carries
    // the pre-SQL IndexedDB stores and is kept for old clients. Driving it from this client would
    // publish an empty card set (the local database is migrated and dropped), so the three hooks
    // stay deliberate no-ops until the channel retires. See services/data/sync.ts.
    onCharsDirty: function () {},
    onCardMetaBump: function () {},
    onCardTombstone: function () {},
    // Scene membership lives in engine/multi-agent.js; this only forwards.
    onSceneAdd: function (id: string) {
      const multi = deps.services.multi;
      try {
        if (multi && multi.addToScene) multi.addToScene(id);
      } catch (e) {
        /* one broken neighbour cannot abort a save */
      }
    },
    onSceneRemove: function (id: string) {
      const multi = deps.services.multi;
      try {
        if (multi && typeof multi.removeFromScene === "function") multi.removeFromScene(id);
      } catch (e) {
        /* same */
      }
    },
    onCardMemoryRemove: function (id: string): Promise<void> {
      const memory = deps.services.charMemory;
      try {
        if (memory && typeof memory.removeCard === "function") {
          return Promise.resolve(memory.removeCard(id)).then(function () {
            /* the delete cascade only needs the promise settled */
          });
        }
      } catch (e) {
        /* fall through to the resolved no-op */
      }
      return Promise.resolve();
    },
    // A lorebook entry bound to a card is *unbound*, not deleted: the text usually still matters, so
    // it becomes a global entry instead of disappearing with the card.
    onLorebookUnbind: function (id: string) {
      const lorebook = deps.services.lorebook;
      try {
        if (!lorebook || typeof lorebook.getAll !== "function" || typeof lorebook.saveEntry !== "function") return;
        const list = lorebook.getAll();
        if (!Array.isArray(list)) return;
        for (let i = 0; i < list.length; i++) {
          const en = list[i];
          if (en && typeof en === "object" && "scope" in en && "boundCardId" in en) {
            if (en.scope === "perCard" && en.boundCardId === id) {
              lorebook.saveEntry(Object.assign({}, en, { scope: "global", boundCardId: null }));
            }
          }
        }
      } catch (e) {
        /* best-effort */
      }
    },
  });

  return { api: api, migrate: migrateLegacyCards };
}
