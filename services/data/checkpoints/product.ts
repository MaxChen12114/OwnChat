/**
 * The checkpoints product assembly: the two IndexedDB stores, the digest, the generic store and the
 * `__checkpoints` surface the roleplay panel and the work/sandbox adapters call.
 *
 * The old wiring published one object literal at the bottom of its IIFE. The member list and order
 * are preserved — `test/checkpoints.test.mjs` and `test/roleplay-checkpoints.test.mjs` reach into the
 * global by name, and `_idb` (name + store names) is a diagnostic the dev console prints.
 * @module services/data/checkpoints/product
 */
import { CHECKPOINT_SCOPES, applyRoleplay, captureRoleplay, createCheckpointStore } from "../checkpoints";
import type { CheckpointStore, RoleplayHost } from "../checkpoints";
import type { CheckpointDeps } from "./deps";
import { createRoleplayHost } from "./host";
import { CHECKPOINT_IDB_BLOBS, CHECKPOINT_IDB_NAME, CHECKPOINT_IDB_STORE, createCheckpointIdbPorts } from "./idb";

/** The published `__checkpoints` contract. */
export interface CheckpointsFacade {
  put(scope: unknown, scopeId: unknown, payload: unknown, opts?: unknown): Promise<unknown>;
  list(scope: unknown, scopeId: unknown, limit?: unknown): Promise<unknown>;
  get(id: unknown): Promise<unknown>;
  remove(id: unknown): Promise<unknown>;
  removeScope(scope: unknown, scopeId: unknown): Promise<unknown>;
  clear(): Promise<unknown>;
  captureRoleplay(host: RoleplayHost): Record<string, unknown>;
  applyRoleplay(payload: unknown, host: RoleplayHost): Promise<boolean>;
  roleplayHost(): RoleplayHost;
  scopes: string[];
  _idb: { name: string; store: string; blobs: string };
}

/** What the wiring adapter provides as `checkpoints`. */
export interface CheckpointsProduct {
  readonly facade: CheckpointsFacade;
}

/**
 * Build the checkpoints product over one dependency object.
 * @param deps - platform probes and the roleplay facades resolved by the adapter.
 * @returns The facade the adapter provides through `hostApi.provide("checkpoints", …)`.
 */
export function createCheckpointsProduct(deps: CheckpointDeps): CheckpointsProduct {
  const ports = createCheckpointIdbPorts(deps);
  const store: CheckpointStore = createCheckpointStore({
    store: ports.store,
    blobs: ports.blobs,
    digest: ports.digest,
    now: function () {
      return deps.now();
    },
  });

  const facade: CheckpointsFacade = {
    put: store.put,
    list: store.list,
    get: store.get,
    remove: store.remove,
    removeScope: store.removeScope,
    clear: store.clear,
    captureRoleplay: function (host: RoleplayHost): Record<string, unknown> {
      return captureRoleplay(host);
    },
    applyRoleplay: function (payload: unknown, host: RoleplayHost): Promise<boolean> {
      return applyRoleplay(payload, host);
    },
    roleplayHost: function (): RoleplayHost {
      return createRoleplayHost(deps);
    },
    scopes: CHECKPOINT_SCOPES,
    _idb: { name: CHECKPOINT_IDB_NAME, store: CHECKPOINT_IDB_STORE, blobs: CHECKPOINT_IDB_BLOBS },
  };

  return { facade: facade };
}
