/**
 * The character-memory product assembly: the one-time migration, the deferred SQL port, the
 * engine over those ports and the exact `charMemory` facade contract.
 *
 * The member list is a contract with the agent tools and the memory panel. Library scope support
 * added `searchMany` and `scopesFor` (the one-owner `search` stays the delegate); `lib` is a slot,
 * not a provided member: services/memory/kb-library attaches itself after provide. `_db` keeps the
 * legacy database name the migration tests read.
 * @module services/memory/char-memory/product
 */
import { createCharMemory } from "../char-memory";
import type { CharMemoryLimits, Copy, HostAppLike, KbScopeOwner } from "../char-memory";
import type { CharMemoryDeps } from "./deps";
import { createImportUi } from "./import-ui";
import { createCharMemoryMigration } from "./migrate";

/** One engine surface, derived from the host factory so the two cannot drift. */
type CharMemoryEngine = ReturnType<typeof createCharMemory>;

/**
 * The folder-library host (services/memory/kb-library) mounts itself on the provided facade as
 * `charMemory.lib`. The type only describes the structure; this slice never imports the library.
 */
export interface CharMemoryLibBridge {
  scopesFor?(cardId: unknown): Promise<KbScopeOwner[]>;
  detachCard?(cardId: unknown): Promise<unknown>;
}

/** The object the adapter publishes as the `charMemory` contract. */
export interface CharMemoryFacade {
  defineTools(registry: unknown): void;
  importText(cardId: unknown, title: unknown, text: unknown, src: unknown, extra?: unknown): Promise<{
    ok: boolean;
    docId: string;
    chunks: number;
    chars: number;
    entities: number;
  }>;
  listDocs(cardId: unknown): Promise<Array<Record<string, unknown>>>;
  removeDoc(docId: unknown): Promise<{ ok: boolean; removedChunks: number }>;
  removeCard(cardId: unknown): Promise<{ ok: boolean; docs?: number; kvKeys?: number; error?: string }>;
  search(cardId: unknown, query: unknown, topK?: unknown): Promise<unknown[]>;
  searchMany(ownerIds: unknown, query: unknown, topK?: unknown): Promise<unknown[]>;
  scopesFor(cardId: unknown): Promise<KbScopeOwner[]>;
  getDocText(docId: unknown): Promise<{ doc: Record<string, unknown>; text: string } | null>;
  buildInjection(card: unknown, queryText: unknown): Promise<string>;
  ui(): void;
  extractEntities(title: unknown, text: unknown): Promise<Array<{ name: string; kind: string }>>;
  listEntities(cardId: unknown): Promise<unknown[]>;
  _db: string;
  /** Optional: attached by the library host after provide, absent when no library feature loads. */
  lib?: CharMemoryLibBridge;
}

/** What the wiring adapter publishes (it provides the facade, nothing else). */
export interface CharMemoryProduct {
  readonly facade: CharMemoryFacade;
}

/**
 * Build the character-memory product over one dependency object.
 * @param deps - page ports resolved by the adapter.
 * @returns The facade to provide as `charMemory`.
 */
export function createCharMemoryProduct(deps: CharMemoryDeps): CharMemoryProduct {
  const migration = createCharMemoryMigration(deps);
  const engine: CharMemoryEngine = createCharMemory({
    db: migration.port,
    hostApp(): HostAppLike | null {
      return deps.hostApp();
    },
    activeCard() {
      return deps.activeCard();
    },
    settings(): CharMemoryLimits {
      return deps.settings();
    },
    uiRefresh() {
      deps.uiRefresh();
    },
    alertMsg(msg: Copy) {
      deps.alertMsg(msg);
    },
    extraScopes(cardId: string) {
      return deps.extraScopes(cardId);
    },
  });
  const ui = createImportUi(deps, engine);
  const facade: CharMemoryFacade = {
    defineTools: engine.defineTools,
    importText: engine.importText,
    listDocs: engine.listDocs,
    removeDoc: engine.removeDoc,
    // Character deletion also drops the card from every library's scope list; a stale id there
    // would silently widen visibility again if the id were ever reused. Best effort: a missing or
    // broken library must not make the character deletion fail.
    removeCard: async function (cardId: unknown) {
      const res = await engine.removeCard(cardId);
      try {
        const lib = facade.lib;
        if (lib && typeof lib.detachCard === "function") await lib.detachCard(cardId);
      } catch (e) {
        // the card's own data is already gone; the library registry is a separate store
      }
      return res;
    },
    search: engine.search,
    searchMany: engine.searchMany,
    scopesFor: engine.scopesFor,
    getDocText: engine.getDocText,
    buildInjection: engine.buildInjection,
    ui: ui,
    // Entity graph (L4, the light version): `listEntities` answers which entities a character knows.
    extractEntities: engine.extractEntities,
    listEntities: engine.listEntities,
    _db: engine._db,
  };
  return { facade: facade };
}
