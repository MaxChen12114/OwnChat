/**
 * The character-memory product assembly: the one-time migration, the deferred SQL port, the
 * engine over those ports and the exact twelve-member `charMemory` contract.
 *
 * The member list is a contract with the agent tools and the memory panel: the engine's own extra
 * members stay off it, and `_db` keeps the legacy database name the migration tests read.
 * @module services/memory/char-memory/product
 */
import { createCharMemory } from "../char-memory";
import type { CharMemoryLimits, HostAppLike } from "../char-memory";
import type { CharMemoryDeps } from "./deps";
import { createImportUi } from "./import-ui";
import { createCharMemoryMigration } from "./migrate";

/** One engine surface, derived from the host factory so the two cannot drift. */
type CharMemoryEngine = ReturnType<typeof createCharMemory>;

/** The object the adapter publishes as the `charMemory` contract. */
export interface CharMemoryFacade {
  defineTools(registry: unknown): void;
  importText(cardId: unknown, title: unknown, text: unknown, src: unknown): Promise<{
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
  getDocText(docId: unknown): Promise<{ doc: Record<string, unknown>; text: string } | null>;
  buildInjection(card: unknown, queryText: unknown): Promise<string>;
  ui(): void;
  extractEntities(title: unknown, text: unknown): Promise<Array<{ name: string; kind: string }>>;
  listEntities(cardId: unknown): Promise<unknown[]>;
  _db: string;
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
    alertMsg(msg: string) {
      deps.alertMsg(msg);
    },
  });
  const ui = createImportUi(deps, engine);
  return {
    facade: {
      defineTools: engine.defineTools,
      importText: engine.importText,
      listDocs: engine.listDocs,
      removeDoc: engine.removeDoc,
      removeCard: engine.removeCard,
      search: engine.search,
      getDocText: engine.getDocText,
      buildInjection: engine.buildInjection,
      ui: ui,
      // Entity graph (L4, the light version): `listEntities` answers which entities a character knows.
      extractEntities: engine.extractEntities,
      listEntities: engine.listEntities,
      _db: engine._db,
    },
  };
}
