/**
 * The workspace's version history: append-only version rows plus content-addressed text blobs, and
 * the trimmer that keeps both inside their budget.
 *
 * Why it is best-effort: history is a convenience for the user, never a precondition for a file
 * write. A missing port (an upgraded host without the 0003 tables) or one rejecting call turns
 * history off for the rest of the page — `off` below — and the file operations carry on with their
 * old result shapes. That is the one non-obvious rule here, and it is why every path through this
 * module either resolves or degrades, never rejects.
 *
 * Why versions are immutable: restore writes a NEW version with the old text, so a restore can
 * itself be undone. The trimmer never drops the latest version of a file, only older rows and the
 * blobs no remaining row references.
 * @module services/data/agent-workspace/history
 */
import type { RawRow, VersionRow, WorkspacePorts } from "./types";
import { recOf } from "../agent-workspace";
import { strOf, toVersion } from "./values";

/** Keep at most this many versions of one file (baseline/delete included). */
const MAX_VERSIONS_PER_FILE = 50;
/** Keep at most this many versions across one conversation. */
const MAX_VERSIONS_PER_CONV = 200;
/** Keep at most this much version text per conversation; the main file write always wins. */
const MAX_HISTORY_BYTES_PER_CONV = 16 * 1024 * 1024;

/** One blob read, split so the caller can keep its two different "no content" messages. */
export interface BlobRead {
  status: "ok" | "missing" | "error";
  content: string;
}

export interface WorkspaceHistory {
  /** Both ports and the digest are present and no call has failed yet. */
  ready(): boolean;
  /** Versions of one file, oldest first. */
  byScope(scopeKey: string): Promise<VersionRow[]>;
  /** Append one version of `text`; null when history is off or the write failed. */
  append(c: string, p: string, scopeKey: string, kind: string, text: string, fromVersion?: number): Promise<number | null>;
  /** A pre-history file's old content becomes seq 0 before the first mutation. */
  baseline(c: string, p: string, scopeKey: string, oldContent: string): Promise<void>;
  /** Record a delete; null when history is off or the write failed. */
  appendDelete(c: string, p: string, scopeKey: string): Promise<number | null>;
  /** Trim old versions and GC blobs no remaining version references. */
  prune(c: string): Promise<void>;
  /** One blob's text; `missing` and `error` are kept apart for the reader's wording. */
  blobText(c: string, hash: string): Promise<BlobRead>;
}

/**
 * Build the history bookkeeping over the two optional ports.
 * @param ports - version rows, content blobs, the digest and the clock.
 * @returns The version operations; every method either resolves or degrades.
 */
export function createHistory(ports: WorkspacePorts): WorkspaceHistory {
  let off = false;

  function ready(): boolean {
    return !off && !!ports.versions && !!ports.blobs && !!ports.digest;
  }

  function byScope(scopeKey: string): Promise<VersionRow[]> {
    const v = ports.versions;
    if (!v) return Promise.resolve([]);
    return v.all()
      .then((rows) => rows.map(toVersion).filter((r) => r.scopeKey === scopeKey).sort((a, b) => a.seq - b.seq))
      .catch(() => []);
  }

  function byConv(c: string): Promise<VersionRow[]> {
    const v = ports.versions;
    if (!v) return Promise.resolve([]);
    return v.all()
      .then((rows) => rows.map(toVersion).filter((r) => r.convId === c))
      .catch(() => []);
  }

  function digestOf(text: string): Promise<string | null> {
    const d = ports.digest;
    if (!d) { off = true; return Promise.resolve(null); }
    return d(text)
      .then((hash) => strOf(hash) || null)
      .catch(() => { off = true; return null; });
  }

  function putBlob(c: string, hash: string, text: string): Promise<boolean> {
    const b = ports.blobs;
    if (!b) return Promise.resolve(false);
    const id = c + "::" + hash;
    return b.get(id)
      .then((row) => {
        if (row) return true;
        return b.put({ id, convId: c, hash, content: text, bytes: text.length }).then(() => true);
      })
      .catch(() => { off = true; return false; });
  }

  async function append(
    c: string, p: string, scopeKey: string, kind: string, text: string, fromVersion?: number,
  ): Promise<number | null> {
    if (!ready()) return null;
    const hash = await digestOf(text);
    if (!hash) return null;
    if (!(await putBlob(c, hash, text))) return null;
    const rows = await byScope(scopeKey);
    const seq = rows.length ? rows[rows.length - 1].seq + 1 : 1;
    const last = rows.length ? rows[rows.length - 1] : null;
    const row: RawRow = {
      id: scopeKey + "#" + seq,
      scopeKey,
      convId: c,
      path: p,
      seq,
      ts: ports.now(),
      kind,
      hash,
      bytes: text.length,
      lines: text.split("\n").length,
      prevHash: last ? last.hash : null,
    };
    if (fromVersion != null) row["fromVersion"] = fromVersion;
    const v = ports.versions;
    if (!v) return null;
    try {
      await v.put(row);
      return seq;
    } catch (_e) {
      off = true;
      return null;
    }
  }

  /** A pre-history file's old content becomes seq 0 before the first mutation. */
  async function baseline(c: string, p: string, scopeKey: string, oldContent: string): Promise<void> {
    if (!ready()) return;
    const rows = await byScope(scopeKey);
    if (rows.length) return;
    const hash = await digestOf(oldContent);
    if (!hash) return;
    if (!(await putBlob(c, hash, oldContent))) return;
    const v = ports.versions;
    if (!v) return;
    try {
      await v.put({
        id: scopeKey + "#0",
        scopeKey,
        convId: c,
        path: p,
        seq: 0,
        ts: ports.now(),
        kind: "baseline",
        hash,
        bytes: oldContent.length,
        lines: oldContent.split("\n").length,
        prevHash: null,
      });
    } catch (_e) {
      off = true;
    }
  }

  async function appendDelete(c: string, p: string, scopeKey: string): Promise<number | null> {
    if (!ready()) return null;
    const rows = await byScope(scopeKey);
    const seq = rows.length ? rows[rows.length - 1].seq + 1 : 1;
    const last = rows.length ? rows[rows.length - 1] : null;
    const v = ports.versions;
    if (!v) return null;
    try {
      await v.put({
        id: scopeKey + "#" + seq,
        scopeKey,
        convId: c,
        path: p,
        seq,
        ts: ports.now(),
        kind: "delete",
        hash: null,
        bytes: 0,
        lines: 0,
        prevHash: last ? last.hash : null,
      });
      return seq;
    } catch (_e) {
      off = true;
      return null;
    }
  }

  /** Trim old versions and GC blobs no remaining version references. */
  async function prune(c: string): Promise<void> {
    const v = ports.versions;
    const b = ports.blobs;
    if (!v || !b) return;
    const rows = await byConv(c);
    if (!rows.length) return;

    const latest = new Map<string, VersionRow>();
    for (const r of rows) {
      const cur = latest.get(r.scopeKey);
      if (!cur || r.seq > cur.seq) latest.set(r.scopeKey, r);
    }

    const drop = new Set<string>();
    const byScopeMap = new Map<string, VersionRow[]>();
    for (const r of rows) {
      const list = byScopeMap.get(r.scopeKey) || [];
      list.push(r);
      byScopeMap.set(r.scopeKey, list);
    }
    for (const list of byScopeMap.values()) {
      list.sort((a, b) => b.seq - a.seq);
      for (let i = MAX_VERSIONS_PER_FILE; i < list.length; i++) drop.add(list[i].id);
    }

    const kept = rows.filter((r) => !drop.has(r.id));
    const ordered = kept.slice().sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    let count = ordered.length;
    let bytes = ordered.reduce((n, r) => n + r.bytes, 0);
    for (const r of ordered) {
      if (count <= MAX_VERSIONS_PER_CONV && bytes <= MAX_HISTORY_BYTES_PER_CONV) break;
      if (latest.get(r.scopeKey) === r) continue; // never drop the latest version of a file
      drop.add(r.id);
      count--;
      bytes -= r.bytes;
    }

    for (const id of drop) {
      try { await v.remove(id); } catch (_e) { /* best effort */ }
    }

    const remaining = rows.filter((r) => !drop.has(r.id));
    const used = new Set<string>();
    for (const r of remaining) if (r.hash) used.add(r.hash);
    let blobs: RawRow[] = [];
    try { blobs = await b.all(); } catch (_e) { blobs = []; }
    for (const raw of blobs) {
      const row = recOf(raw);
      if (strOf(row["convId"]) !== c) continue;
      const hash = strOf(row["hash"]);
      if (hash && !used.has(hash)) {
        try { await b.remove(strOf(row["id"])); } catch (_e) { /* best effort */ }
      }
    }
  }

  /** One blob's text; a missing row and a failed read stay distinguishable for the caller. */
  function blobText(c: string, hash: string): Promise<BlobRead> {
    const b = ports.blobs;
    if (!b) return Promise.resolve({ status: "missing", content: "" });
    return b.get(c + "::" + hash).then(
      (blob): BlobRead => (blob ? { status: "ok", content: strOf(recOf(blob)["content"]) } : { status: "missing", content: "" }),
      (): BlobRead => ({ status: "error", content: "" })
    );
  }

  return {
    ready: ready,
    byScope: byScope,
    append: append,
    baseline: baseline,
    appendDelete: appendDelete,
    prune: prune,
    blobText: blobText,
  };
}
