/**
 * Wire-value bridges and shape readers shared by the deploy executor's modules.
 *
 * Every input arrives as unknown JSON (a pack file, a journal read back from storage, a port
 * answer), so these helpers are the single place that narrows it. They never assert a type: a
 * wrong shape falls back to an empty value and the validator reports it, which keeps a typo loud
 * instead of producing a half-provisioned host.
 * @module services/platform/deployer/values
 */

import type { DeployAction, DeployActionKind, DeployIssue, DeployStepKind } from "../deployer";

export const STEP_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const REF_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
export const DEFAULT_TIMEOUT_MS = 30000;
export const MAX_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_EXPECT: readonly number[] = [200];

/** Runtime gate for the two literal unions; keeps the validator free of type assertions. */
export function isStepKind(value: unknown): value is DeployStepKind {
  return value === "http" || value === "command" || value === "verify" || value === "profile";
}

export function isActionKind(value: unknown): value is DeployActionKind {
  return value === "http" || value === "command" || value === "profile";
}

/** unknown JSON → plain-object view; null, arrays and scalars become an empty object. */
export function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  }
  return out;
}

/** unknown JSON → array view; anything else is empty. */
export function arrOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function strOf(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A string-to-string record; non-string values are stringified only for env/stdin-shaped fields. */
export function stringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const source = recOf(value);
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    if (source[keys[i]] == null) continue;
    out[keys[i]] = strOf(source[keys[i]]);
  }
  return out;
}

export function messageOf(error: unknown): string {
  if (error && typeof error === "object") {
    const message = recOf(error).message;
    if (typeof message === "string" && message) return message;
  }
  return String(error);
}

export function timeoutOf(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.floor(n));
}

export function methodOf(value: unknown): string {
  const method = strOf(value).trim().toUpperCase();
  return method || "GET";
}

/** All `{{name}}` references in a string, trimmed and de-duplicated. */
export function refsIn(text: string): string[] {
  const out: string[] = [];
  const seen: Record<string, boolean> = {};
  let match: RegExpExecArray | null;
  REF_RE.lastIndex = 0;
  while ((match = REF_RE.exec(text))) {
    const name = match[1].trim();
    if (name && !seen[name]) {
      seen[name] = true;
      out.push(name);
    }
  }
  return out;
}

/** Walk every string inside a JSON value and collect its references. */
export function refsDeep(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    const refs = refsIn(value);
    for (let i = 0; i < refs.length; i++) if (out.indexOf(refs[i]) < 0) out.push(refs[i]);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) refsDeep(value[i], out);
    return;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) refsDeep(value[keys[i]], out);
  }
}

/** Action strings that may carry references, with the field name for the error message. */
export function actionRefs(action: DeployAction): { field: string; ref: string }[] {
  const pairs: { field: string; ref: string }[] = [];
  const seen: Record<string, boolean> = {};
  function add(field: string, value: unknown): void {
    const refs: string[] = [];
    refsDeep(value, refs);
    for (let i = 0; i < refs.length; i++) {
      if (seen[refs[i]]) continue;
      seen[refs[i]] = true;
      pairs.push({ field: field, ref: refs[i] });
    }
  }
  if (action.url) add("url", action.url);
  if (action.headers) add("headers", action.headers);
  if (action.body !== undefined) add("body", action.body);
  if (action.command) add("command", action.command);
  if (action.args) add("args", action.args);
  if (action.env) add("env", action.env);
  if (action.stdin) add("stdin", action.stdin);
  if (action.cwd) add("cwd", action.cwd);
  if (action.baseUrl) add("baseUrl", action.baseUrl);
  return pairs;
}

/** `result.id` / `data[0].uuid` reader over unknown JSON. Missing paths answer undefined. */
export function readPath(value: unknown, path: string): unknown {
  const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let current: unknown = value;
  for (let i = 0; i < parts.length; i++) {
    if (current == null) return undefined;
    if (Array.isArray(current)) {
      const index = Number(parts[i]);
      if (!Number.isFinite(index)) return undefined;
      current = current[index];
      continue;
    }
    if (isPlainObject(current)) {
      current = current[parts[i]];
      continue;
    }
    return undefined;
  }
  return current;
}

/** Expected JSON is a subset: every named key must match; arrays must match length and order. */
export function jsonSubset(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i++) if (!jsonSubset(actual[i], expected[i])) return false;
    return true;
  }
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) return false;
    const keys = Object.keys(expected);
    for (let i = 0; i < keys.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(actual, keys[i])) return false;
      if (!jsonSubset(actual[keys[i]], expected[keys[i]])) return false;
    }
    return true;
  }
  return actual === expected;
}

export function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

export function strArray(value: unknown): string[] | null {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return null;
    out.push(value[i]);
  }
  return out;
}

export function expectOf(value: unknown): number[] | null {
  if (value == null) return DEFAULT_EXPECT.slice();
  if (!Array.isArray(value) || !value.length) return null;
  const out: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "number" || !Number.isFinite(value[i])) return null;
    out.push(value[i]);
  }
  return out;
}
