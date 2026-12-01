/**
 * Window augmentation for the status panel's dependency adapter.
 *
 * Three names are not declared anywhere else, because this is the only slice that reads them:
 *  - `APP_CTX_EXACT` / `APP_CTX_HINTS` — the worker-injected context-window tables. They arrive as
 *    plain page globals (the worker renders them into the bootstrap), never through a service, so
 *    there is no module to import a type from. The shapes are the ones `detectCtx` accepts: an
 *    id → number map and an array of `[pattern, number]` pairs.
 *  - `runtimeCore` — the plugin container the runtime panel reads (`host.status()`), owned by
 *    `core/runtime.ts`'s emitted artifact. It is declared here rather than in globals.d.ts because
 *    the status panel is the only consumer; `services/ui/status-panel/deps.ts` narrows it through
 *    `isRecord`, so this declaration is documentation, not a lie about the runtime shape.
 *
 * The slice's own elements go through `PanelEl` in deps.ts, so no DOM globals are added.
 * @module services/ui/status-panel/window
 */

declare global {
  interface Window {
    /** Exact model-id → window map, injected by the worker. */
    APP_CTX_EXACT?: Record<string, number>;
    /** `[regex, window]` hints, tried in order after the exact map misses. */
    APP_CTX_HINTS?: Array<[string, number]>;
    /** The runtime plugin container; `host.status()` is the panel's read-out source. */
    runtimeCore?: {
      host?: { status?(): unknown };
      createContext?(): unknown;
    };
  }
}

export {};
