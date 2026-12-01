/**
 * Agent file workspace: a per-conversation file store handed to the model as six tools
 * (list / read / search / write / edit / delete) plus an export that reaches the real disk.
 *
 * The store arrives through {@link WorkspacePorts}: the browser wiring backs it with the unified
 * SQLite `workspace` / `workspace_versions` / `workspace_blobs` tables, keeps the legacy IndexedDB
 * database only as the one-time import source and as a fallback for hosts without those tables,
 * and the tests use a map. So do line slicing, text search, the clock and the disk export, because
 * each of them already has an owner elsewhere. This file touches no `window`, `document` or
 * `indexedDB`; the adapter lives in tooling/l0/wiring/agent-workspace.js.
 *
 * Files are keyed by `convId::path` (the SQL row keeps that composite key in `path`, because the
 * table's primary key is `path` alone), so a task's intermediate products die with its
 * conversation. That is the non-obvious choice here: the workspace is a scratchpad per
 * conversation, not a shared drive, and every path is flat — `..` is rejected rather than resolved.
 *
 * Why the product is assembled here: `files.ts` owns the current-file operations, `history.ts` the
 * append-only version rows and their blobs, `tools.ts` the model-facing descriptors, and `types.ts`
 * the port contract; the engine host below only wires those four into the shape the adapter and the
 * tool registry publish. `tooling/l0/emit.mjs` stitches the host and its modules into the same IIFE
 * the old wiring produced, so the frozen `__agentWorkspace` surface stays identical.
 * @module services/data/agent-workspace
 */
import type { WorkspaceDeps } from "./agent-workspace/deps";
import { createWorkspaceState } from "./agent-workspace/state";
import { createIdbSlice, IDB_BLOBS, IDB_NAME, IDB_STORE, IDB_VERSIONS, IDB_VERSION } from "./agent-workspace/idb";
import { createLegacyMigrator } from "./agent-workspace/migrate";
import { createBackendSelector } from "./agent-workspace/backend";
import { createPlatform } from "./agent-workspace/platform";
import type { WorkspacePorts } from "./agent-workspace/types";
import { strOf } from "./agent-workspace/values";
import { buildWorkspace } from "./agent-workspace/files";
import { createWorkspaceTools } from "./agent-workspace/tools";

export type { RawRow, WorkspaceFile, WorkspaceVersion, FileStore, TextSearchPort, SliceResult, SearchOpts, SearchResult, SearchBlock, FitResult, ExportOutcome, ToolDef, ToolRegistryPort, WorkspacePorts } from "./agent-workspace/types";

/**
 * Object guard for values that came back from the model or from storage. Fields are copied one by
 * one: that is how this codebase reads unknown JSON without a cast.
 */
export function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  return out;
}

/** Array guard for the same reason as {@link recOf}. */
export function arrOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  const out: unknown[] = [];
  for (let i = 0; i < value.length; i++) out.push(value[i]);
  return out;
}

/**
 * Normalize a workspace path: forward slashes, no leading `./` or `/`, no `..` segment.
 * An empty result means "rejected" — the workspace is flat, so a traversal has no meaning here.
 */
export function normPath(p: unknown): string {
  const s = strOf(p)
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/^\/+/, "");
  if (!s) return "";
  const parts = s.split("/").filter((x) => x && x !== ".");
  if (parts.some((x) => x === "..")) return "";
  return parts.join("/");
}

/** Storage key of a path inside one conversation. */
export function fileKey(convId: string, path: string): string {
  return convId + "::" + path;
}

/**
 * Build the workspace over its ports. The returned object is the data layer the adapter
 * publishes; every method returns a result object instead of throwing, because the callers are
 * model tools and a thrown error would surface as a broken tool call.
 * @param ports - the stores, the text-search port, the clock, the conversation id and the disk export.
 * @returns The file operations, the version entry points and the tool registration.
 */
export function createWorkspace(ports: WorkspacePorts) {
  const files = buildWorkspace(ports);
  const tools = createWorkspaceTools(ports, files);
  return {
    list: files.list,
    read: files.read,
    write: files.write,
    remove: files.remove,
    removeByConv: files.removeByConv,
    clearAll: files.clearAll,
    history: files.history,
    readVersion: files.readVersion,
    restore: files.restore,
    defineTools: tools.defineTools,
    convId: files.convId,
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;

/* ── Product assembly ────────────────────────────────────────────────────────────────────── */

/** The data layer plus the diagnostics hooks; the adapter publishes exactly these names. */
export interface AgentWorkspaceProduct {
  defineTools: Workspace["defineTools"];
  list: Workspace["list"];
  read: Workspace["read"];
  write: Workspace["write"];
  remove: Workspace["remove"];
  removeByConv: Workspace["removeByConv"];
  clearAll: Workspace["clearAll"];
  history: Workspace["history"];
  readVersion: Workspace["readVersion"];
  restore: Workspace["restore"];
  normPath: typeof normPath;
  convId: Workspace["convId"];
  /** Frozen diagnostic shape: the legacy database identity (the status panel prints it). */
  _idb: { name: string; version: number; store: string; versions: string; blobs: string };
  /** Diagnostics only: which backend the lazy probe settled on ("sql" / "idb"). */
  _backend(): Promise<"sql" | "idb">;
}

/**
 * Build and start the workspace. The adapter calls this once at boot; the returned object is what
 * it publishes on the frozen `__agentWorkspace` contract.
 * @param deps - the dependency object resolved by tooling/l0/wiring/agent-workspace.js.
 * @returns The product's public surface.
 */
function initAgentWorkspace(deps: WorkspaceDeps): AgentWorkspaceProduct {
  const state = createWorkspaceState();
  const idb = createIdbSlice(deps, state);
  const migrateLegacy = createLegacyMigrator(deps, state, idb);
  const selector = createBackendSelector(deps, state, idb, migrateLegacy);
  const platform = createPlatform(deps);

  const workspace = createWorkspace({
    store: selector.routedStore(function (b) { return b.files; }),
    versions: selector.routedStore(function (b) { return b.versions; }),
    blobs: selector.routedStore(function (b) { return b.blobs; }),
    digest: platform.digest,
    convId: platform.convId,
    now: platform.now,
    text: platform.text,
    exportFile: platform.exportFile,
    onToolError: function (name, e) {
      deps.warn("注册工具失败:", name, e);
    },
  });

  return {
    defineTools: workspace.defineTools,
    list: workspace.list,
    read: workspace.read,
    write: workspace.write,
    remove: workspace.remove,
    removeByConv: workspace.removeByConv,
    clearAll: workspace.clearAll,
    history: workspace.history,
    readVersion: workspace.readVersion,
    restore: workspace.restore,
    normPath: normPath,
    convId: workspace.convId,
    _idb: { name: IDB_NAME, version: IDB_VERSION, store: IDB_STORE, versions: IDB_VERSIONS, blobs: IDB_BLOBS },
    _backend: function () {
      return selector.backend().then(function (b) {
        return b.mode;
      });
    },
  };
}
