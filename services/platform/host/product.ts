/**
 * The host product assembly: the registry, the boot gate, the fetch router, the saved-base handshake
 * and the `hostSvc` facade.
 *
 * The facade member order is the old one and is load-bearing: `oobe`, the settings card and the
 * status panel call it by name, and `test/host-provider.test.mjs` drives `route`/`rawFetch`/`dispose`
 * directly. Two behaviours worth naming:
 *   · the early return when `dbSvc` is absent — without the DbPort facade there is no root context to
 *     provide transport/key into, so the old wiring published nothing; this factory returns null and
 *     the adapter publishes nothing.
 *   · `dispose` drains the shell's unlisten handles, restores the pre-router fetch and (in the old
 *     wiring) also reset a `routed` flag that was never declared — under `"use strict"` that line
 *     threw a ReferenceError *after* the restore, so dispose only ever completed the restore. The
 *     dead assignment is gone; everything a caller can observe is unchanged.
 * @module services/platform/host/product
 */
import { DEFAULT_HOST_BASE, createHostRegistry } from "../host";
import type { HostDecision, HostRegistry, HostStatus, SeamView } from "../host";
import type { SecretPort, TransportPort } from "../../../core/ports";
import { startHostBase } from "./base";
import type { HostDeps, HostRawFetch } from "./deps";
import { createBootGate } from "./gate";
import { installRouter } from "./router";

/** What `hostSvc.explain()` answers: the status flattened for a human. */
export interface HostExplain {
  profile: string;
  base: string;
  health: string;
  db: string;
  runtime: { found: boolean; profile: string; reason: string };
  seams: string[];
  reason: string;
}

/** The `hostSvc` page facade. */
export interface HostFacade {
  v: number;
  ready: Promise<HostStatus>;
  status(): HostStatus;
  explain(): HostExplain;
  refresh(): Promise<HostStatus>;
  setBase(url: string): Promise<HostStatus>;
  route(url: string): string;
  transport(): TransportPort;
  key(): SecretPort;
  decision(): HostDecision;
  base(): string;
  rawFetch(input: unknown, init?: unknown): Promise<unknown>;
  dispose(): void;
}

/** What the wiring adapter publishes. */
export interface HostProduct {
  readonly facade: HostFacade;
}

/**
 * Build the host product over one dependency object.
 * @param deps - platform ports resolved by the adapter.
 * @returns The facade, or null when the DbPort facade has not mounted (the old early return).
 */
export function createHostProduct(deps: HostDeps): HostProduct | null {
  const db = deps.db();
  if (!db) return null; // the DbPort facade owns the root context; without it nothing to register into

  const shellPort = deps.shell();
  let shell = false;
  try {
    shell = !!(shellPort && shellPort.available());
  } catch (e) {
    shell = false;
  }

  const rawFetch: HostRawFetch | null = deps.captureFetch();
  const pageOrigin = deps.pageOrigin();
  const host: HostRegistry = createHostRegistry({
    context: db.context,
    db: db,
    shell: shell,
    base: shell ? DEFAULT_HOST_BASE : "",
    fetchImpl: rawFetch || undefined,
    token: deps.token,
    pageOrigin: pageOrigin,
    timeoutMs: 2500,
  });

  const gate = createBootGate(deps, host);
  const restoreFetch = shell && rawFetch ? installRouter(deps, host, gate, rawFetch) : null;
  const unlisten = startHostBase(deps, host, shellPort, shell);

  const facade: HostFacade = {
    v: 1,
    ready: host.ready,
    status(): HostStatus {
      return host.status();
    },
    explain(): HostExplain {
      const s = host.status();
      return {
        profile: s.profile,
        base: s.base,
        health: s.health,
        db: s.db,
        runtime: s.runtime,
        seams: s.seams.map(function (seam: SeamView) {
          return seam.name + ": " + (seam.provided ? seam.by : "not provided") + " — " + seam.reason;
        }),
        reason: s.reason,
      };
    },
    refresh(): Promise<HostStatus> {
      return host.refresh();
    },
    setBase(url: string): Promise<HostStatus> {
      return host.setBase(url);
    },
    route(url: string): string {
      return host.route(url);
    },
    transport(): TransportPort {
      return host.transport();
    },
    key(): SecretPort {
      return host.key();
    },
    decision(): HostDecision {
      return host.decision();
    },
    base(): string {
      return host.status().base;
    },
    // The pre-router fetch: no Authorization is added by anyone, no URL is rewritten.
    rawFetch(input: unknown, init?: unknown): Promise<unknown> {
      if (!rawFetch) return Promise.reject(new Error("hostSvc.rawFetch: fetch is unavailable"));
      return rawFetch(input, init);
    },
    dispose(): void {
      for (let i = 0; i < unlisten.length; i++) {
        try {
          Promise.resolve(unlisten[i]).then(
            function (fn) {
              if (typeof fn === "function") fn();
            },
            function () {},
          );
        } catch (e) {
          /* an unlisten handle that refuses to resolve is not a reason to keep the old host */
        }
      }
      unlisten.length = 0;
      if (restoreFetch) restoreFetch();
    },
  };

  return { facade: facade };
}
