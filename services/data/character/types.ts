/**
 * The character slice's type surface: the ports the engine is built from, the card as stored and the
 * public api shape.
 *
 * Why the types are their own module: they are the contract between the engine, the SQL store, the
 * one-time migration and the browser half, and none of those four needs the others' code to describe
 * it. Keeping them here is also what lets the host stay an assembly file.
 *
 * Cards are opaque records. Other writers (agent tools, studio) own fields this module knows nothing
 * about, so a save normalizes only the fields listed on {@link CharacterCard} and lets everything
 * else ride along untouched.
 * @module services/data/character/types
 */

/** Key-value storage port; the browser adapter wraps window.localStorage and swallows quota errors. */
export interface KvStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A card exactly as stored. Fields this module does not own stay `unknown` on purpose. */
export type RawCard = Record<string, unknown>;

/**
 * Card store port: one row per card plus the affection score that belongs to it. The browser
 * adapter is SQL over the DbPort facade ({@link createSqlCardStore}); the tests use an in-memory
 * map. `cardId` is typed `unknown` because the id read back from storage is whatever a previous
 * writer put there.
 */
export interface CardStore {
  all(): Promise<RawCard[]>;
  put(card: unknown): Promise<void>;
  remove(id: unknown): Promise<void>;
  /** `null` when the card has no score yet; a non-numeric value also reads as `null`. */
  getAffection(cardId: unknown): Promise<number | null>;
  putAffection(cardId: unknown, value: number): Promise<void>;
  removeAffection(cardId: unknown): Promise<void>;
}

/**
 * The one statement surface the SQL card store needs. `window.dbSvc` (the DbPort facade) satisfies
 * it structurally; the tests pass the same shape over the D1 shim. Rows are plain objects keyed by
 * column name.
 */
export interface CardSqlPort {
  exec(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Knobs of {@link createSqlCardStore}. */
export interface SqlCardStoreOptions {
  /** Clock for the affection stamp. Defaults to `Date.now`. */
  now?: () => number;
  /** Called for a row whose `data` column is not a JSON object; the row is skipped, never guessed at. */
  onCorruptRow?: (id: string, error: unknown) => void;
}

/** The one-time copy from the legacy IndexedDB stores, already mapped to the SQL shape. */
export interface CharsMigrationPlan {
  /** Cards as they will be written; ids are the legacy `u_<base36>` ones so active-id references survive. */
  cards: RawCard[];
  /** Scores that still have a card; orphaned scores are counted, not invented into ghost cards. */
  affections: { cardId: string; value: number }[];
  /** Rows dropped by the mapping rules: no id, or a score without a number. */
  skippedCards: number;
  skippedAffections: number;
}

/** Sibling-domain hooks. Every one of them is best-effort: the wiring layer swallows failures. */
export interface CharacterPorts {
  storage: KvStorage;
  cards: CardStore;
  /** Emit the change event; the left sidebar and the panel redraw on it. */
  notify(): void;
  /** Current timestamp, used as the uid suffix. */
  now(): number;
  /** Mark the card table dirty for cloud sync. */
  onCharsDirty(): void;
  /** Bump the per-card metadata stamp so sync uploads this one card. */
  onCardMetaBump(cardId: string): void;
  /** Queue a tombstone so the deletion propagates. */
  onCardTombstone(cardId: string): void;
  /** Ask the multi-agent scene to take this card in. */
  onSceneAdd(cardId: string): void;
  /** Drop this card from the multi-agent scene. */
  onSceneRemove(cardId: string): void;
  /** Delete the card's memory namespace (knowledge base and notebook). */
  onCardMemoryRemove(cardId: string): Promise<void>;
  /** Unbind the card's per-card lorebook entries, keeping them as global ones. */
  onLorebookUnbind(cardId: string): void;
}

/** One affection band; `max` is inclusive and the bands are checked in ascending order. */
export interface AffectionStage {
  max: number;
  label: string;
}

/** One example exchange; values are passed through as stored, which is not always a string. */
export interface ExamplePair {
  user: unknown;
  character: unknown;
}

import type { CardSpec } from "../../../core/card-spec";

/** The SillyTavern fields kept only so an export can hand them back unchanged. The shape and the
 * whitelist live in `core/card-spec.ts`, which the data plane enforces as well. */
export type { CardSpec };

/** The fields this layer owns; key order here is the write key order, so keep it stable. */
export interface CharacterCard {
  id: string;
  name: string;
  gender: string;
  age: string;
  identity: string;
  scenario: string;
  icon: string;
  /** Only an explicit `false` turns the affection system off. */
  enableAffection: boolean;
  personality: string;
  speakingStyle: string;
  rules: unknown[];
  openingLine: string;
  exampleQA: ExamplePair[];
  affectionThresholds: unknown[];
  avatar: string;
  spec: CardSpec | null;
}

/** Result of stripping a trailing score tag. `stripped` is the input itself when it is not a string. */
export interface AffectionTag {
  delta: number;
  stripped: unknown;
}

/** Public surface; the names match the frozen contract one for one. */
export interface CharacterApi {
  refresh(): Promise<void>;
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
  listAllCards(): RawCard[];
  getAllCards(): Promise<RawCard[]>;
  saveCard(input: unknown): Promise<CharacterCard>;
  deleteCard(id: string): Promise<void>;
  getPendingThresholdEvents(): unknown[];
  clearPendingThresholdEvents(): void;
  resetThresholdTriggers(cardId: string): void;
  reload(): Promise<void>;
  relations: string[];
  builtinEmotions: string[];
  affectionStages: AffectionStage[];
  affectionInit: number;
}
