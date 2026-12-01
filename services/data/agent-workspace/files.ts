/**
 * The workspace's current-file operations: list / read / write / edit-target writes / remove / the
 * two bulk deletes, plus the three history entry points the model can call.
 *
 * Why history orchestration lives here and not in `history.ts`: the public `history`, `readVersion`
 * and `restore` methods are file operations from the caller's point of view — they validate the path
 * first, speak the same error wording as the file tools, and `restore` goes back through the normal
 * write path so a restore is itself versioned. `history.ts` owns only rows and blobs.
 *
 * Files are keyed by `convId::path` (the SQL row keeps that composite key in `path`, because the
 * table's primary key is `path` alone), so a task's intermediate products die with its
 * conversation. Every path is flat — `..` is rejected rather than resolved.
 * @module services/data/agent-workspace/files
 */
import type { WorkspaceFile, WorkspacePorts } from "./types";
import { fileKey, normPath, recOf } from "../agent-workspace";
import { NO_CONV, numOf, strOf, toFile } from "./values";
import { createHistory } from "./history";

/** One write, with the version it produced (`null` when history is off). */
export type WriteResult =
  | { ok: true; path: string; bytes: number; version: number | null }
  | { ok: false; error: string };

/** The current-file half of the workspace, as the tools and the product consume it. */
export interface WorkspaceFiles {
  /** Active conversation id, or `__none__`; the caller reads it on every call. */
  convId(): string;
  list(): Promise<WorkspaceFile[]>;
  read(path: unknown): Promise<WorkspaceFile | null>;
  write(path: unknown, content: unknown): Promise<{ ok: true; path: string; bytes: number } | { ok: false; error: string }>;
  /** The write the tools share; `kind` labels the version row ("write" / "edit" / "restore"). */
  writeInternal(path: unknown, content: unknown, kind: string, fromVersion?: number): Promise<WriteResult>;
  remove(path: unknown): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  removeByConv(cid?: unknown): Promise<{ ok: boolean; removed: number }>;
  clearAll(): Promise<{ ok: boolean }>;
  history(path: unknown, limit?: unknown): Promise<unknown>;
  readVersion(path: unknown, version: unknown): Promise<unknown>;
  restore(path: unknown, version: unknown): Promise<unknown>;
}

/**
 * Build the file operations over the ports.
 *
 * Every method returns a result object instead of throwing: the callers are model tools, and a
 * thrown error would surface as a broken tool call.
 * @param ports - the stores, the clock and the conversation id.
 * @returns The file operations; history degrades to "off" instead of failing a write.
 */
export function buildWorkspace(ports: WorkspacePorts): WorkspaceFiles {
  const convId = (): string => ports.convId() || NO_CONV;
  const hist = createHistory(ports);

  function list(): Promise<WorkspaceFile[]> {
    const c = convId();
    return ports.store
      .all()
      .catch(() => [])
      .then((rows) => {
        const out: WorkspaceFile[] = [];
        for (const row of rows) {
          const r = recOf(row);
          if (!r || strOf(r["convId"]) !== c) continue;
          const f = toFile(r);
          out.push({ path: f.path, bytes: f.bytes, lines: f.lines, ts: f.ts, content: "" });
        }
        out.sort((a, b) => (a.path < b.path ? -1 : 1));
        return out;
      });
  }

  function read(path: unknown): Promise<WorkspaceFile | null> {
    const p = normPath(path);
    if (!p) return Promise.resolve(null);
    return ports.store
      .get(fileKey(convId(), p))
      .then((row) => (row ? toFile(row) : null))
      .catch(() => null);
  }

  function writeInternal(path: unknown, content: unknown, kind: string, fromVersion?: number): Promise<WriteResult> {
    const p = normPath(path);
    if (!p) return Promise.resolve({ ok: false, error: "路径不合法(不能为空、不能含 ..)" });
    const text = strOf(content);
    const c = convId();
    const scopeKey = fileKey(c, p);
    const row: Record<string, unknown> = {
      id: scopeKey,
      convId: c,
      path: p,
      content: text,
      bytes: text.length,
      lines: text.split("\n").length,
      ts: ports.now(),
    };
    const withHistory = hist.ready();
    const oldP = withHistory ? ports.store.get(scopeKey).catch(() => null) : Promise.resolve(null);
    return oldP.then(async (oldRow) => {
      const old = oldRow ? toFile(oldRow) : null;
      if (withHistory && old) await hist.baseline(c, p, scopeKey, old.content);
      try {
        await ports.store.put(row);
      } catch (_e) {
        return { ok: false, error: "工作区不可用(存储未就绪)" };
      }
      let version: number | null = null;
      if (withHistory) {
        version = await hist.append(c, p, scopeKey, kind, text, fromVersion);
        await hist.prune(c);
      }
      return { ok: true, path: p, bytes: text.length, version };
    });
  }

  function write(path: unknown, content: unknown): Promise<
    { ok: true; path: string; bytes: number } | { ok: false; error: string }
  > {
    return writeInternal(path, content, "write").then((r) => (
      r.ok ? { ok: true, path: r.path, bytes: r.bytes } : r
    ));
  }

  function remove(path: unknown): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
    const p = normPath(path);
    if (!p) return Promise.resolve({ ok: false, error: "路径不合法" });
    const c = convId();
    const scopeKey = fileKey(c, p);
    const withHistory = hist.ready();
    const oldP = withHistory ? ports.store.get(scopeKey).catch(() => null) : Promise.resolve(null);
    return oldP.then(async (oldRow) => {
      const old = oldRow ? toFile(oldRow) : null;
      if (withHistory && old) await hist.baseline(c, p, scopeKey, old.content);
      try {
        await ports.store.remove(scopeKey);
      } catch (_e) {
        return { ok: false, error: "工作区不可用" };
      }
      if (withHistory && old) {
        await hist.appendDelete(c, p, scopeKey);
        await hist.prune(c);
      }
      return { ok: true, path: p };
    });
  }

  /**
   * Drop every file of one conversation. Called when a conversation is deleted or its history is
   * cleared; without it the workspace keeps orphans whose convId no longer exists.
   */
  function removeByConv(cid?: unknown): Promise<{ ok: boolean; removed: number }> {
    const target = strOf(cid) || convId();
    return ports.store
      .removeWhere((row) => strOf(recOf(row)["convId"]) === target)
      .then((removed) => {
        const jobs: Array<Promise<unknown>> = [];
        const v = ports.versions;
        const b = ports.blobs;
        if (v) jobs.push(v.removeWhere((row) => strOf(recOf(row)["convId"]) === target).catch(() => 0));
        if (b) jobs.push(b.removeWhere((row) => strOf(recOf(row)["convId"]) === target).catch(() => 0));
        return Promise.all(jobs).then(() => ({ ok: true, removed }));
      })
      .catch(() => ({ ok: false, removed: 0 }));
  }

  /** Wipe the whole workspace, used by "clear all conversations". */
  function clearAll(): Promise<{ ok: boolean }> {
    const jobs: Array<Promise<unknown>> = [ports.store.clear()];
    if (ports.versions) jobs.push(ports.versions.clear());
    if (ports.blobs) jobs.push(ports.blobs.clear());
    return Promise.all(jobs)
      .then(() => ({ ok: true }))
      .catch(() => ({ ok: false }));
  }

  /** Version metadata for one file, newest first; no content. */
  function history(path: unknown, limit?: unknown): Promise<unknown> {
    const p = normPath(path);
    if (!p) return Promise.resolve({ ok: false, error: "路径不合法" });
    if (!hist.ready()) return Promise.resolve({ ok: false, error: "历史未启用（wiring 未提供 versions/blobs/digest）" });
    const max = Math.max(1, Math.min(50, numOf(limit) || 20));
    return hist.byScope(fileKey(convId(), p)).then((rows) => {
      const all = rows.slice().sort((a, b) => b.seq - a.seq);
      return {
        ok: true,
        path: p,
        total: all.length,
        versions: all.slice(0, max).map((r) => ({
          version: r.seq,
          ts: r.ts,
          bytes: r.bytes,
          lines: r.lines,
          kind: r.kind,
        })),
      };
    });
  }

  /** One version's full text; the UI restores by seq, never by content. */
  function readVersion(path: unknown, version: unknown): Promise<unknown> {
    const p = normPath(path);
    if (!p) return Promise.resolve({ ok: false, error: "路径不合法" });
    if (!hist.ready()) return Promise.resolve({ ok: false, error: "历史未启用" });
    const b = ports.blobs;
    if (!b) return Promise.resolve({ ok: false, error: "历史未启用" });
    const c = convId();
    return hist.byScope(fileKey(c, p)).then((rows) => {
      const v = rows.find((r) => r.seq === numOf(version));
      if (!v) return { ok: false, error: "版本不存在" };
      if (!v.hash) return { ok: false, error: "该版本是删除记录，没有正文" };
      return hist.blobText(c, v.hash).then((blob) => {
        if (blob.status !== "ok") return { ok: false, error: blob.status === "missing" ? "版本正文已清理" : "版本正文读取失败" };
        return {
          ok: true,
          path: p,
          version: v.seq,
          ts: v.ts,
          bytes: v.bytes,
          lines: v.lines,
          kind: v.kind,
          content: blob.content,
        };
      });
    });
  }

  /**
   * Restore an old version by writing a NEW version with its content. History is append-only:
   * the restored-from row is never rewritten, so a restore can itself be undone.
   */
  async function restore(path: unknown, version: unknown): Promise<unknown> {
    const p = normPath(path);
    if (!p) return { ok: false, error: "路径不合法" };
    if (!hist.ready()) return { ok: false, error: "历史未启用" };
    const c = convId();
    const rows = await hist.byScope(fileKey(c, p));
    const v = rows.find((r) => r.seq === numOf(version));
    if (!v) return { ok: false, error: "版本不存在" };
    if (!v.hash) return { ok: false, error: "该版本是删除记录，没有正文" };
    const b = ports.blobs;
    if (!b) return { ok: false, error: "历史未启用" };
    const blob = await hist.blobText(c, v.hash);
    if (blob.status !== "ok") return { ok: false, error: "版本正文已清理" };
    const text = blob.content;
    const w = await writeInternal(p, text, "restore", v.seq);
    if (w.ok === false) return w;
    return { ok: true, path: p, version: w.version, restoredFrom: v.seq, bytes: text.length };
  }

  return {
    convId: convId,
    list: list,
    read: read,
    write: write,
    writeInternal: writeInternal,
    remove: remove,
    removeByConv: removeByConv,
    clearAll: clearAll,
    history: history,
    readVersion: readVersion,
    restore: restore,
  };
}
