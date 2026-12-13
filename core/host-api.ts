// core/host-api.ts — the hostApi v1 contract surface (L1a, item 2) + the typed registry (α5)
//
// Role: the single window contract surface the repository converges on. The page is still a few
// hundred classic scripts calling each other through globals, so load order decides what mounts;
// without a fixed shape, every later annotation documents an accidental shape instead of a contract.
//
// Scope: types plus the contract-name union. The runtime half is core/host-api.compat.ts, which is
// emitted into public/shared/core/host-api.compat.js and mounts window.hostApi. globals.d.ts still
// carries the old facade declarations during the shadow period; deleting them now would turn the
// files already running under @ts-check red for no gain. "No new globals" is enforced by the
// frozen-name gate in tooling/scripts/check-contracts.mjs, and "new readers go through hostApi" by
// the direct-read ratchet in the same script (tooling/typecheck/direct-reads.json).
//
// The registry (`get`/`provide`/`has`) is the single access point for the frozen `window.__*` names.
// `HostContractName` is derived from the runtime table in compat.ts, so a typo cannot compile and
// the table cannot drift from the type. Values are `unknown`: every contract has its own shape and
// claiming one here would be a lie; callers narrow, which is the opposite of an escape type.
//
// The second registry (`service`/`provideService`/`hasService`) covers the unprefixed service
// globals: `HostServiceName` is derived from SERVICE_CONTRACTS the same way, and
// `HostServiceValueMap` reads each name's existing `Window` declaration, so a migrated reader gets
// the type the direct read had without a second describing-the-same-object interface. The table,
// the type and the runtime method live in one place; publishers keep assigning the legacy global.
//
// House rules for this file: no loose escape types, no type assertions, no suppression comments.
//
// Retire criterion: unchanged for 30 consecutive days.
//
// @module core/host-api

import type { HOST_CONTRACTS, SERVICE_CONTRACTS } from "./host-api.compat";

/** Contract name = a key of the runtime table; derived so table and type cannot drift. */
export type HostContractName = keyof typeof HOST_CONTRACTS;

/** Service name = a key of the unprefixed service table; a typo cannot compile and the table cannot drift. */
export type HostServiceName = keyof typeof SERVICE_CONTRACTS;

// tools is the L2 agent-tool-layer contract slot.
//
// The tool layer needs a published shape, and a fresh global was the original plan — the L1a freeze
// rules that out, so the shape lands on hostApi.tools.manifest. Field names are the ones in
// tooling/bundles/agent/manifest/schema.json; test/tool-manifest.test.mjs keeps the two in lockstep. The
// `risk` enum values and the concrete schema shapes are left to L2 when it migrates, so they are
// `string` and `Record<string, unknown>` here rather than a guess or an escape type.
//
// `manifest` is optional on purpose: the L0a generator is not wired in yet, and policy code has to be
// writable and testable before it is. A pure data manifest under tooling/bundles/agent/manifest/ adds no
// window global, which is what keeps the frozen-name gate quiet for L2.

/** One tool declaration; tooling/bundles/agent/manifest/schema.json must match it field for field. */
// Owner ruling 2026-11-14: `requires` lists tool prerequisites (workspace = workspace file access,
// network, pcToken = PC-channel token) and is a *different taxonomy* from a bundle's `capabilities`
// (host capability bits). The trust gate rejects the one tool when a prerequisite is missing; the
// host rejects the whole bundle when a capability bit is absent. Do not rename one to match the
// other, and do not invent a host capability for `network`.
export interface ToolManifestEntry {
  id: string;
  group: string;
  summary: string;
  keywords: string[];
  provider: string;
  requires: string[];
  risk: string;
  sideEffect: boolean;
  residentCandidate: boolean;
  defaultEnabled: boolean;
  schema: Record<string, unknown>;
}

/** Read-only manifest produced at build time by L0a (a classic script artifact, never fetched). */
export interface ToolManifest {
  entries: readonly ToolManifestEntry[];
}

/** hostApi.tools: one compilation, three consumers (registration / request / UI). */
export interface ToolHostApi {
  /** Undefined until the L0a generator is wired in; afterwards the generator fills it, readers only. */
  readonly manifest?: ToolManifest;
}

/**
 * Per-name value type for the registry. The legacy global is already declared on `Window` by the
 * slice that owns it; the registry reads that declaration instead of introducing a second, drifting
 * shape. A contract without a `Window` declaration resolves to `unknown` — the honest answer, and
 * exactly the old direct-read type. No assertion is involved: the declaration is the same one the
 * pre-migration direct read used.
 */
export type HostContractValueMap = {
  [K in HostContractName]: `__${K}` extends keyof Window ? Window[`__${K}`] : unknown;
};

/**
 * Per-name value type for the service registry (2026-11-30, fourth round). Same rule as
 * {@link HostContractValueMap}, one level simpler: the key *is* the legacy global name, so the
 * value type is the `Window` declaration of that exact property. A name without a `Window`
 * declaration resolves to `unknown` — the honest answer, and the type the pre-migration direct read
 * had. No assertion is involved; the declaration is the one the direct read used.
 */
export type HostServiceValueMap = {
  [K in HostServiceName]: K extends keyof Window ? Window[K] : unknown;
};

/**
 * The two registries' string-name face — the same object as {@link HostApi}, read through the
 * runtime's actual signature instead of the literal-union keys.
 *
 * Why it exists: both tables are plain string lookups at runtime (`host-api.compat.ts` guards every
 * call with `isHostContractName` / `isHostServiceName`, and unknown names answer false /
 * undefined), but the typed methods above take the derived unions so a literal typo cannot compile.
 * A facade that forwards arbitrary property names — the settings slice's dependency Proxy — has a
 * `string` in hand and cannot enumerate those unions; this interface is its view of the registry.
 * It does not weaken ordinary call sites: they see {@link HostApi}, where `get("typo")` is still an
 * error. Only a value declared as this reader gets the string entry.
 *
 * Method syntax (not function-typed properties) is deliberate: TypeScript compares method
 * parameters bivariantly, so a `HostApi` value satisfies this reader without an assertion. Narrow
 * the value in one place (`const registry: HostApiNameReader = window.hostApi;`) and every later
 * call is a plain string lookup.
 */
export interface HostApiNameReader {
  /** {@link HostApi.has} for a name that is not known at compile time. */
  has(name: string): boolean;
  /** {@link HostApi.get} for a name that is not known at compile time. */
  get(name: string): unknown;
  /** {@link HostApi.hasService} for a name that is not known at compile time. */
  hasService(name: string): boolean;
  /** {@link HostApi.service} for a name that is not known at compile time. */
  service(name: string): unknown;
}

/**
 * The registry reader a page-global port exposes: one typed `service` method, no wrapper, no cast.
 *
 * Slice deps files receive the platform global as a narrowed interface (`UnlockPlatformGlobal`,
 * `StoragePlatformGlobal`, …) instead of touching `window` themselves. Those interfaces used to
 * list the individual service members (`feedbackSvc?`, `tauriSvc?`, …), which is the same shape
 * described twice — once here and once in the `Window` declaration. They now name this reader, so
 * the port stays narrow while the value types still come from the one table.
 */
export interface HostServiceReader {
  service<K extends HostServiceName>(name: K): HostServiceValueMap[K] | undefined;
}

/** The one window contract surface. Members are camelCase, replacing the old double-underscore names. */
export interface HostApi {
  /** App shell: conversation / send / status panel read-only data. Source: tooling/l0/wiring/app.js (product /services/chat/app.js) */
  app: AppFacade;
  /** Cost ledger and pricing. Source: tooling/l0/wiring/app.js (some members mount later) */
  cost: CostFacade;
  /** Cleanup pipeline probe. Source: services/chat/pipeline.ts */
  pipeline: PipelineFacade;
  /** Per-conversation turn registry and lifecycle. Source: public/services/agent-host/turn-runtime.js */
  turnRuntime: TurnRuntimeFacade;
  /** Cloud sync. Source: services/data/sync.ts */
  sync: SyncFacade;
  /** Role cards. Source: services/data/character.ts */
  character: CharacterFacade;
  /** Multi-character scene. Source: services/scene/multi-agent.ts */
  multi: MultiFacade;
  /** Auth middleware. Source: public/js/text/core/auth.js:85-90 */
  auth: AuthFacade;
  /**
   * The L2 agent-tool-layer contract slot.
   *
   * Unlike the eight facades above it is not collected from an existing global name: it is where a
   * new service lands. That is also why it is a **required** member — the slot itself always exists,
   * and "no generator yet" is expressed one level down by the optional manifest. Keeping those two
   * facts apart lets L2 policy code read hostApi.tools and then decide whether the manifest is ready.
   */
  tools: ToolHostApi;
  /**
   * Read one frozen `window.__*` contract by its short name: `"memCore"` reads the `__memCore`
   * global named in HOST_CONTRACTS, which `provide` writes and un-migrated code still assigns, so
   * both worlds see one value. Returns `undefined` for an unknown or missing contract — a read must
   * never break boot.
   */
  get<K extends HostContractName>(name: K): HostContractValueMap[K];
  /**
   * Publish one contract by writing the legacy global named in HOST_CONTRACTS. That global is the
   * one store during the shadow period, which is what keeps old callers and dispose/reassign paths
   * working unchanged. Throws on an unknown name (a typo at a publish point is a bug, not a test).
   */
  provide(name: HostContractName, impl: unknown): void;
  /** Whether a contract is present on its legacy global. */
  has(name: HostContractName): boolean;
  /**
   * Read one unprefixed service global by name: `"characterSvc"` reads `window.characterSvc` — the
   * property `provideService` writes and the un-migrated publishers still assign directly, so both
   * worlds see one value. Returns `undefined` for an unknown or missing service: a read must never
   * break boot, and `undefined` is exactly what the old direct read produced for a missing global.
   */
  service<K extends HostServiceName>(name: K): HostServiceValueMap[K] | undefined;
  /**
   * Publish one service by writing its legacy global (the same property name, no prefix). The
   * global stays the one store during the shadow period, which keeps delete/reassign sites working
   * unchanged. Throws on an unknown name — a typo at a publish point is a bug, not a test.
   */
  provideService(name: HostServiceName, impl: unknown): void;
  /** Whether a service is present on its legacy global. */
  hasService(name: HostServiceName): boolean;
}

declare global {
  interface Window {
    /** Transitional: coexists with the old facades until the compat shadow phase ends. */
    hostApi: HostApi;
  }
}
