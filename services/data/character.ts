/**
 * Character-card data layer: card CRUD, the active card, per-card relation and emotion, the
 * affection score and its threshold-event queue — plus the assembly of the browser half.
 *
 * Everything the browser owns arrives through {@link CharacterPorts}: the card store, key-value
 * storage, the change event, the uid clock and the best-effort hooks into sibling domains. This
 * file touches no `window`, `localStorage` or `document`; the browser adapters (the SQL store over
 * the DbPort facade, the legacy IndexedDB copy, the localStorage ports) live in
 * `services/data/character/data.ts`, the card panel in `services/data/character/panel.ts`, and the
 * one dependency resolver in `services/data/character/deps.ts`.
 * `tooling/l0/wiring/character.js` is the adapter: resolve → init → publish `characterSvc`.
 *
 * Why the engine is one directory down: `types.ts` is the port contract, `values.ts` the unknown-JSON
 * reads, `store.ts` the SQL `chars` row mapping, `chars-migrate.ts` the one-time legacy copy and
 * `engine.ts` the stateful card layer. This host keeps the two pure input rules, the migration
 * marker and the frozen export bridge, then assembles the product.
 *
 * Cards are opaque records. Other writers (agent tools, studio) own fields this module knows
 * nothing about, so a save normalizes only the fields listed on {@link CharacterCard} and lets
 * everything else ride along untouched.
 * Relation and emotion are keyed by card id because they follow the character, not the
 * conversation; a bare legacy string is still read as the value for the current card.
 * @module services/data/character
 */
import type { CharacterDeps } from "./character/deps";
import { createCharacterData } from "./character/data";
import { createCharacterPanel } from "./character/panel";
import type { CharacterApi } from "./character/types";
import type { AffectionStage, AffectionTag, CharacterCard, RawCard } from "./character/types";
import { AFFECTION_STAGES } from "./character/affection";
import { cardStrOf } from "./character/values";
import { cardRowOf, sqlCardStore } from "./character/store";
import { applyMigration, planMigration } from "./character/chars-migrate";
import { affectionTagOf, buildCharacter } from "./character/engine";

export type { KvStorage, RawCard, CardStore, CardSqlPort, SqlCardStoreOptions, CharsMigrationPlan, CharacterPorts, AffectionStage, ExamplePair, CardSpec, CharacterCard, AffectionTag, CharacterApi } from "./character/types";

/**
 * Set once the legacy IndexedDB cards have been copied into the `chars` table. The value carries
 * the counts so a support session can tell what happened; absence means "retry on next boot".
 */
export const CHARS_IDB_MIGRATED_KEY = "cfw_chars_idb_migrated_v1";

/**
 * Pick the affection band for a score. Out-of-range scores are clamped rather than rejected, and
 * a non-number yields `null` so the caller can decide; the last band ends at 100, so a clamped
 * score always matches.
 */
export function affectionStageFor(value: unknown): AffectionStage | null {
  if (typeof value !== "number" || isNaN(value)) return null;
  const x = Math.max(0, Math.min(100, value));
  for (let i = 0; i < AFFECTION_STAGES.length; i++) {
    if (x <= AFFECTION_STAGES[i].max) return AFFECTION_STAGES[i];
  }
  return null;
}

/**
 * Map free-form relation text onto the worker enum. Order matters: the first matching family
 * wins, so "又怕又爱" lands on `loving` because that test comes first.
 */
export function relationFromText(text: unknown): string {
  const s = cardStrOf(text);
  if (s === "") return "default";
  if (/友好|朋友|哥们|姐妹|同事|搭档/.test(s)) return "friendly";
  if (/爱|喜欢|恋人|暧昧|心动|喜爱|恋|情侣|伴侣/.test(s)) return "loving";
  if (/敌|讨厌|恨|对立|仇|不爽|厌恶/.test(s)) return "hostile";
  if (/怕|畏|惧|恐|害怕/.test(s)) return "fearful";
  if (/主导|支配|强势|dom|主人|支配者/i.test(s)) return "dom";
  if (/服从|被动|顺从|sub|奴|跟随/i.test(s)) return "sub";
  return "default";
}

/* ── Frozen export bridge ─────────────────────────────────────────────────────────────────── */

export const parseAffectionTag = affectionTagOf;
export const charRowOf = cardRowOf;
export const createSqlCardStore = sqlCardStore;
export const planCharsMigration = planMigration;
export const applyCharsMigration = applyMigration;
export const createCharacter = buildCharacter;

/* ── Assembly ─────────────────────────────────────────────────────────────────────────────── */

/**
 * The frozen `window.characterSvc` surface, member for member as the old literal published it.
 *
 * It is deliberately *not* `CharacterApi`: the engine also carries `refresh`, `affectionStages` and
 * `affectionInit`, and the page-facing object never exposed those. Reusing the engine type here
 * would silently publish three new members.
 */
export interface CharacterSvcSurface {
  /** Reveal the card panel (left sidebar button and the desktop shell call this). */
  open(): void;
  /** Hide it; state and the active card are untouched. */
  close(): void;
  getActiveCard(): RawCard | null;
  setActiveId(id: string): void;
  getActiveRelation(): string;
  setActiveRelation(key: string): void;
  getActiveEmotion(): string;
  setActiveEmotion(emotion: unknown): void;
  getActiveAffection(): number | null;
  setActiveAffection(value: unknown): Promise<void>;
  adjustActiveAffection(delta: unknown): Promise<void>;
  resetActiveAffection(): Promise<void>;
  parseAffectionTag(text: unknown): AffectionTag;
  /** Paint the active card into one chat row's avatar and name. */
  decorateAiRow(row: unknown, card?: unknown): void;
  listAllCards(): RawCard[];
  getAllCards(): Promise<RawCard[]>;
  saveCard(input: unknown): Promise<CharacterCard>;
  deleteCard(id: string): Promise<void>;
  getPendingThresholdEvents(): unknown[];
  clearPendingThresholdEvents(): void;
  resetThresholdTriggers(cardId: string): void;
  relations: string[];
  builtinEmotions: string[];
  reload(): Promise<void>;
}

/** What the adapter mounts: the published api plus the one boot sequence. */
export interface CharacterHost {
  api: CharacterSvcSurface;
  /** Legacy copy → first read → (when cards moved) one notify; then the panel button binding. */
  start(): void;
}

/**
 * Build the character product from resolved dependencies.
 *
 * The data half and the panel are constructed here — the panel's `avatar:changed` subscription is
 * registered before the adapter publishes, exactly as the old wiring registered it before assigning
 * `window.characterSvc` — and `start()` runs the boot sequence the old bottom-of-file code ran
 * (the legacy copy first: a fresh install has nothing to move, an upgraded one must see its cards
 * on the very first read).
 * @param deps - page services and ports resolved by tooling/l0/wiring/character.js.
 * @returns The api the adapter publishes and the boot the adapter triggers.
 */
function initCharacter(deps: CharacterDeps): CharacterHost {
  const data = createCharacterData(deps);
  const panel = createCharacterPanel(deps, data.api);
  const api: CharacterSvcSurface = {
    open: panel.open,
    close: panel.close,
    getActiveCard: data.api.getActiveCard,
    setActiveId: data.api.setActiveId,
    getActiveRelation: data.api.getActiveRelation,
    setActiveRelation: data.api.setActiveRelation,
    getActiveEmotion: data.api.getActiveEmotion,
    setActiveEmotion: data.api.setActiveEmotion,
    getActiveAffection: data.api.getActiveAffection,
    setActiveAffection: data.api.setActiveAffection,
    adjustActiveAffection: data.api.adjustActiveAffection,
    resetActiveAffection: data.api.resetActiveAffection,
    parseAffectionTag: data.api.parseAffectionTag,
    decorateAiRow: panel.decorate,
    listAllCards: data.api.listAllCards,
    getAllCards: data.api.getAllCards,
    saveCard: data.api.saveCard,
    deleteCard: data.api.deleteCard,
    getPendingThresholdEvents: data.api.getPendingThresholdEvents,
    clearPendingThresholdEvents: data.api.clearPendingThresholdEvents,
    resetThresholdTriggers: data.api.resetThresholdTriggers,
    relations: data.api.relations,
    builtinEmotions: data.api.builtinEmotions,
    // Repaint only while the panel is open; when it is closed this is a data refresh alone.
    reload: panel.reload,
  };
  panel.bindAvatarChanged();

  function start(): void {
    // Read once at startup so the sidebar and the send path see the right active card before
    // anyone clicks anything. A failed migration still refreshes whatever SQL already holds, and
    // the error logged by the data half is the loud part. A completed copy notifies once, because
    // panels that read before it finished would otherwise keep showing the empty state.
    data.migrate()
      .then(function (moved) {
        return data.api.refresh().then(function () {
          if (moved > 0) return data.api.reload();
        });
      })
      .catch(function (e: Error) {
        try {
          console.error("[character] 角色卡读取失败（存储不可用？）：", e);
        } catch (x) {
          /* console may be gone */
        }
      });

    // Bind now when the document is already parsed, wait when it is not.
    //
    // This used to ONLY listen for DOMContentLoaded, which is correct for a
    // script in the document head and silently broken for one that boots after
    // the event has fired: the listener is registered on a document that will
    // never dispatch it again, so the sidebar button does nothing. Adding a
    // boot entry ahead of this module was enough to move it past that point
    // and turn a latent bug into a dead button.
    function bindCharacterEntry(): void {
      const b = document.getElementById("characterBtn");
      if (b) b.addEventListener("click", panel.open);
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindCharacterEntry);
    else bindCharacterEntry();
  }

  return { api: api, start: start };
}
