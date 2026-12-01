/**
 * The checkpoints slice's explicit dependency surface: the one file allowed to read `indexedDB`,
 * `crypto.subtle`, `TextEncoder` and the four sibling facades the roleplay host drives
 * (`appSvc`, `characterSvc`, `multiSvc`, `convSummarySvc`).
 *
 * Why this file exists: `tooling/l0/wiring/checkpoints.js` used to own the IndexedDB open/upgrade, the
 * SHA-256 digest, the two object stores and the roleplay host in one IIFE, reading each facade at the
 * call site. The store itself stays in services/data/checkpoints.ts (ports only); the IDB adapter, the
 * digest and the host live one directory down behind {@link CheckpointDeps}, and
 * `test/checkpoints-deps-gate.test.mjs` keeps this resolver the only reader.
 *
 * Platform probes are methods, never captured values: `indexedDB`/`crypto` are absent in a Node
 * harness and the old code resolved that inside a promise, so resolving them lazily keeps the
 * failure shape ("storage unavailable", not a load-time throw) identical.
 * @module services/data/checkpoints/deps
 */

/** The `subtle.digest` member this slice uses; `SubtleCrypto` satisfies it. */
export interface SubtlePort {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
}

/** The `hostApi.app` members the roleplay host reads and writes. */
export interface CheckpointAppPort {
  getSessionMessages?(): unknown[];
  /** `false` when a live turn owns the array (the apply refuses on it). */
  setSessionMessages?(messages: unknown[]): void | boolean | Promise<void | boolean>;
  getActiveConvId?(): unknown;
  setPriorSummary?(text: string): void;
}

/** The character facade members capture/apply drive. */
export interface CheckpointCharacterPort {
  getActiveCard?(): unknown;
  setActiveId?(id: string): void;
  /** Resolves once the card refresh settles (affection must not hit the old card). */
  refresh?(): Promise<void>;
  getActiveRelation?(): unknown;
  setActiveRelation?(value: string): void;
  getActiveEmotion?(): unknown;
  setActiveEmotion?(value: string): void;
  getActiveAffection?(): unknown;
  setActiveAffection?(value: unknown): unknown;
}

/** The scene facade: only the id list is part of a roleplay checkpoint. */
export interface CheckpointMultiPort {
  getSceneIds?(): unknown;
  setSceneIds?(ids: unknown): void;
}

/** Per-conversation summaries (services/conv/summary.ts); `load` is the one read. */
export interface CheckpointSummaryPort {
  load?(id: unknown): unknown;
}

export interface CheckpointDeps {
  /** The IDB factory, or null in a realm that has none. */
  indexedDB(): IDBFactory | null;
  /** `crypto.subtle`, or null when WebCrypto is unavailable. */
  subtle(): SubtlePort | null;
  /** UTF-8 encode through the platform TextEncoder; null when it is unavailable. */
  encodeText(text: string): Uint8Array | null;
  now(): number;
  app(): CheckpointAppPort | null;
  character(): CheckpointCharacterPort | null;
  multi(): CheckpointMultiPort | null;
  summary(): CheckpointSummaryPort | null;
}

/** A record value; used to read facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The subtle port is claimed only when `digest` is callable, like the old `typeof` probe. */
function isSubtlePort(value: unknown): value is SubtlePort {
  return isRecord(value) && typeof value["digest"] === "function";
}

/**
 * Resolve the checkpoints dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the checkpoints product factory.
 */
export function resolveCheckpointDeps(): CheckpointDeps {
  return {
    indexedDB(): IDBFactory | null {
      try {
        if (typeof indexedDB === "undefined") return null;
        return window.indexedDB;
      } catch (e) {
        return null;
      }
    },
    subtle(): SubtlePort | null {
      try {
        const c: unknown = window.crypto;
        if (!isRecord(c)) return null;
        const subtle: unknown = c["subtle"];
        return isSubtlePort(subtle) ? subtle : null;
      } catch (e) {
        return null;
      }
    },
    encodeText(text: string): Uint8Array | null {
      try {
        if (typeof TextEncoder === "undefined") return null;
        return new TextEncoder().encode(text);
      } catch (e) {
        return null;
      }
    },
    now(): number {
      return Date.now();
    },
    app(): CheckpointAppPort | null {
      const raw: unknown = window.hostApi.service("appSvc");
      return isRecord(raw) ? raw : null;
    },
    character(): CheckpointCharacterPort | null {
      const raw: unknown = window.hostApi.service("characterSvc");
      return isRecord(raw) ? raw : null;
    },
    multi(): CheckpointMultiPort | null {
      const raw: unknown = window.hostApi.service("multiSvc");
      return isRecord(raw) ? raw : null;
    },
    summary(): CheckpointSummaryPort | null {
      const raw: unknown = window.hostApi.service("convSummarySvc");
      return isRecord(raw) ? raw : null;
    },
  };
}
