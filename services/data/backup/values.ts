/**
 * Value bridges, error shaping and the two run-time shortcuts every backup phase uses.
 *
 * Archive JSON is untrusted: `recOf` drops `__proto__`/`constructor`/`prototype` so a crafted key
 * cannot become an object's prototype, and `backupError` attaches a stable `code` to a refusal
 * (the card and the tests read that code, not the message).
 * @module services/data/backup/values
 */

import type { BackupLimits, BackupPorts, BackupProgress, BackupProgressFn } from "./types";
import { DEFAULT_LIMITS } from "./tables";

export function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) {
    const key = entries[i][0];
    // Archive JSON is untrusted: a `__proto__` own key must not become this object's prototype
    // (the row validators reject the key anyway; this keeps option/manifest reads honest).
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = entries[i][1];
  }
  return out;
}

export function strOf(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

export function numOf(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function errText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  const msg = recOf(e)["message"];
  if (typeof msg === "string" && msg) return msg;
  return String(e);
}

export function codeOf(e: unknown): string {
  const code = recOf(e)["code"];
  return typeof code === "string" && code ? code : "BACKUP_FAILED";
}

export function backupError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code: code });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function mergeLimits(raw: unknown): BackupLimits {
  const o = recOf(raw);
  return {
    maxTableRows: numOf(o["maxTableRows"], DEFAULT_LIMITS.maxTableRows),
    maxTableBytes: numOf(o["maxTableBytes"], DEFAULT_LIMITS.maxTableBytes),
  };
}

export function emitProgress(fn: BackupProgressFn | undefined, progress: BackupProgress): void {
  if (typeof fn !== "function") return;
  try {
    fn(progress);
  } catch (e) {
    // A broken progress listener must not abort a backup.
  }
}

/** Narrow an unknown option to the progress callback without a type assertion. */
export function progressOf(value: unknown): BackupProgressFn | undefined {
  if (typeof value !== "function") return undefined;
  return function (progress: BackupProgress): void {
    value(progress);
  };
}

/** Namespaces/keys that look like secrets, settings or sync cursors are never exported, even opt-in. */
const SECRET_WORD_RE = /(?:^|[._-])(key|keys|secret|token|auth|cred|credential|password|passwd|cursor|session)(?:$|[._-])/i;
const SETTINGS_NAMESPACE_RE = /^(?:cfw|ownchat[-_.]?settings|settings|sync|storage)(?:$|[._-])/i;

export function isSecretNamespace(namespace: string): boolean {
  return SETTINGS_NAMESPACE_RE.test(namespace) || SECRET_WORD_RE.test(namespace) || /api[_-]?key/i.test(namespace);
}

/** A native_kv row is skipped when either half looks secret: the platform may keep a secret under
 *  a generic namespace, or a harmless name under a settings namespace. */
export function isSecretKv(namespace: string, key: string): boolean {
  return isSecretNamespace(namespace) || SECRET_WORD_RE.test(key) || /(?:api|secret|access|private)[_-]?key|authorization/i.test(key);
}

/** What every phase needs from the caller's ports; built once per service instance. */
export interface BackupRuntime {
  /** Injected clock (tests) or the wall clock. */
  now(): number;
  /** User-visible refusal channel; a broken toast port must not swallow the result object. */
  notify(message: string, level?: string): void;
}

export function createBackupRuntime(ports: BackupPorts): BackupRuntime {
  const now = typeof ports.now === "function" ? ports.now : function (): number { return Date.now(); };
  function notify(message: string, level?: string): void {
    if (typeof ports.alert !== "function") return;
    try {
      ports.alert(message, level);
    } catch (e) {
      // A broken toast port must not swallow the result object.
    }
  }
  return { now: now, notify: notify };
}
