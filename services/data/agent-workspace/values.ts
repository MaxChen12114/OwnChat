/**
 * Row coercion for the agent workspace: strings/numbers from untrusted rows, the empty-conversation
 * id, and the two row → model-shape mappers.
 *
 * Why it is separate from the exported path helpers: `recOf` / `arrOf` / `normPath` / `fileKey` are
 * the frozen surface (the emitter bridges them by name), so they stay in the host; everything that
 * merely decorates a row with defaults is read-side and lives here, next to the mappers that use it.
 * @module services/data/agent-workspace/values
 */
import type { VersionRow, WorkspaceFile } from "./types";
import { recOf } from "../agent-workspace";

/** Active conversation id when nothing is open; the workspace then reads and writes nothing. */
export const NO_CONV = "__none__";

export function strOf(v: unknown): string {
  return v == null ? "" : String(v);
}

export function numOf(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Stored row → the file shape the tools return; missing fields get the legacy defaults. */
export function toFile(row: unknown): WorkspaceFile {
  const r = recOf(row);
  const bytes = numOf(r["bytes"]);
  const lines = numOf(r["lines"]);
  return {
    path: strOf(r["path"]),
    bytes,
    lines: lines || undefined,
    ts: numOf(r["ts"]),
    content: strOf(r["content"]),
  };
}

/** Stored row → the version bookkeeping shape; `hash`/`prevHash` stay null for a delete. */
export function toVersion(row: unknown): VersionRow {
  const r = recOf(row);
  return {
    id: strOf(r["id"]),
    scopeKey: strOf(r["scopeKey"]),
    convId: strOf(r["convId"]),
    path: strOf(r["path"]),
    seq: numOf(r["seq"]),
    ts: numOf(r["ts"]),
    kind: strOf(r["kind"]),
    hash: r["hash"] == null ? null : strOf(r["hash"]),
    bytes: numOf(r["bytes"]),
    lines: numOf(r["lines"]),
    prevHash: r["prevHash"] == null ? null : strOf(r["prevHash"]),
    fromVersion: r["fromVersion"] == null ? undefined : numOf(r["fromVersion"]),
  };
}
