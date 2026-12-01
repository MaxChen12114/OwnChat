/**
 * The workspace slice's shared state, in one object.
 *
 * Four pieces outlive a single call and are shared by more than one module: the legacy IndexedDB
 * handle (`db`), whether this page created that database (`idbCreated` — an old database with
 * `oldVersion > 0` may hold real rows and must still be imported), the write chain (one writer at a
 * time; see sql.ts) and the lazily resolved backend. Keeping them in a factory instead of
 * module-level `let`s makes "one workspace per page" explicit and lets a test build a second one.
 * @module services/data/agent-workspace/state
 */
import type { FileStore } from "../agent-workspace";

/** The three row stores a backend offers; `mode` is what the diagnostics panel reports. */
export interface WorkspaceBackend {
  mode: "sql" | "idb";
  files: FileStore;
  versions: FileStore;
  blobs: FileStore;
}

/** One workspace's state. */
export interface WorkspaceState {
  /** The open legacy IndexedDB handle; null until `open` succeeds. */
  db: IDBDatabase | null;
  /** True when the last open created (or upgraded from 0) the legacy database. */
  idbCreated: boolean;
  /** Tail of the serial write queue; never rejects (the next job must still run). */
  writeChain: Promise<unknown>;
  /** The backend the lazy probe settled on. */
  backend: WorkspaceBackend | null;
  /** The in-flight probe, so concurrent first calls share one migration. */
  backendP: Promise<WorkspaceBackend> | null;
}

/**
 * @returns A fresh state object: no handle, nothing created, an idle queue, no backend chosen.
 */
export function createWorkspaceState(): WorkspaceState {
  return { db: null, idbCreated: false, writeChain: Promise.resolve(), backend: null, backendP: null };
}
