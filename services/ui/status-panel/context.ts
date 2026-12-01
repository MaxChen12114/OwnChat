/**
 * Where the context window comes from, and the one snapshot both card halves share.
 *
 * Two rules, unchanged from the wiring: a manual value beats per-model detection, and detection
 * beats the default. The manual value lives in localStorage and only this slice touches that key —
 * the read/clear calls go through {@link StatusPanelDeps}, so the key stays in one place.
 *
 * The snapshot itself is `collectSnapshot` in the host file: this module only assembles its sources.
 * Every source is resolved lazily at collect time, because the app, the lorebook and the sync module
 * mount after this script and a snapshot taken at load would freeze `undefined`. A missing source is
 * simply left off the object, which is what `collectSnapshot`'s `src.x && src.x.method` guards read.
 * @module services/ui/status-panel/context
 */
import type { StatusPanelDeps } from "./deps";
import { detectCtx, resolveCtxWindow, collectSnapshot } from "../status-panel";
import type { CtxSnapshot, CollectSources } from "../status-panel";

/** The panel's "where does the limit come from" arithmetic, bound to one dependency object. */
export interface ContextPort {
  /** The model id the panel treats as current: the selector first, then the stored preference. */
  currentModelId(): string;
  /** The manual override, or 0 when unset / below the 1024 floor. */
  ctxManual(): number;
  /** Per-model detection over the worker-injected tables. */
  detectCurrent(): number;
  /** manual > detected > DEFAULT_CTX. */
  ctxWindow(): number;
  /** One snapshot per tick, shared by both hosts. */
  collect(): CtxSnapshot;
}

/** The storage key itself is exported from deps so the panel copy and this module stay one fact. */

/** `obj[name]` is callable — the predicate the loose facades are read through. */
function hasFn(obj: unknown, name: string): boolean {
  if (!obj || typeof obj !== "object") return false;
  if (!(name in obj)) return false;
  return typeof obj[name] === "function";
}

/** Call `obj[name](arg)` through the predicate above; the caller supplies the fallback. */
function callFn(obj: unknown, name: string, arg?: unknown): unknown {
  if (!hasFn(obj, name)) return undefined;
  const fn = obj[name];
  if (typeof fn !== "function") return undefined;
  return fn.call(obj, arg);
}

/** The `load(id)` half of the per-conversation summary store. */
function isSummaryPort(value: unknown): value is { load(conversationId: string): unknown } {
  return hasFn(value, "load");
}

/**
 * Build the context port over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @returns The arithmetic + snapshot the render loop calls every tick.
 */
export function createContextPort(deps: StatusPanelDeps): ContextPort {
  function currentModelId(): string {
    const fromSelect = deps.modelIdFromSelect();
    if (fromSelect) return fromSelect;
    try {
      return deps.modelIdFromStorage();
    } catch (e) {
      return "";
    }
  }

  function ctxManual(): number {
    const raw = deps.ctxWindowRaw();
    const v = parseInt(raw === null ? "" : String(raw), 10);
    return v && v >= 1024 ? v : 0;
  }

  function detectCurrent(): number {
    return detectCtx(currentModelId(), deps.ctxExact(), deps.ctxHints());
  }

  function ctxWindow(): number {
    return resolveCtxWindow(ctxManual(), detectCurrent());
  }

  /** The active conversation's summary text, through the summary table's own service. */
  function summaryText(): string {
    try {
      const app = deps.app();
      const id = app && app.getActiveConvId ? String(app.getActiveConvId() || "") : "";
      const summary: unknown = deps.convSummary();
      if (!id || !isSummaryPort(summary)) return "";
      return String(summary.load(id) || "");
    } catch (e) {
      return "";
    }
  }

  /** The app facade, narrowed to the four read-only members the snapshot asks for. */
  function appSource(): CollectSources["app"] {
    const app = deps.app();
    if (!app) return undefined;
    const out: CollectSources["app"] = {};
    if (typeof app.estimateTokens === "function") {
      out.estimateTokens = (text: string) => Number(app.estimateTokens ? app.estimateTokens(text) : 0);
    }
    if (typeof app.getSessionMessages === "function") {
      out.getSessionMessages = () => (app.getSessionMessages ? app.getSessionMessages() : null);
    }
    if (typeof app.getLastRequestStats === "function") {
      out.getLastRequestStats = () => (app.getLastRequestStats ? app.getLastRequestStats() : null);
    }
    if (typeof app.attFileTokens === "function") {
      out.attFileTokens = (msg: unknown) => (app.attFileTokens ? app.attFileTokens(msg) : null);
    }
    return out;
  }

  function collect(): CtxSnapshot {
    const lorebook: unknown = deps.lorebook();
    const skills: unknown = deps.skills();
    const character: unknown = deps.character();
    const attach: unknown = deps.attach();
    const cost: unknown = deps.cost();
    const sync: unknown = deps.sync();
    const sources: CollectSources = {
      app: appSource(),
      storage: deps.storage(),
      summaryText: summaryText,
      modelId: deps.modelIdFromSelect(),
      now: deps.now,
    };
    if (hasFn(lorebook, "getActiveEntries")) {
      sources.lorebook = {
        getActiveEntries: (query: unknown) => {
          const rows = callFn(lorebook, "getActiveEntries", query);
          return Array.isArray(rows) ? rows : null;
        },
      };
    }
    if (hasFn(skills, "buildCatalogPrompt")) {
      sources.skills = { buildCatalogPrompt: () => String(callFn(skills, "buildCatalogPrompt") || "") };
    }
    if (hasFn(character, "getActiveCard")) {
      sources.character = { getActiveCard: () => callFn(character, "getActiveCard") };
    }
    if (hasFn(attach, "list")) {
      sources.attach = {
        list: () => {
          const rows = callFn(attach, "list");
          return Array.isArray(rows) ? rows : null;
        },
      };
    }
    if (hasFn(cost, "getCostStats") || hasFn(cost, "getUsageStats")) {
      sources.cost = {
        getCostStats: () => (hasFn(cost, "getCostStats") ? callFn(cost, "getCostStats") : null),
        getUsageStats: () => (hasFn(cost, "getUsageStats") ? callFn(cost, "getUsageStats") : null),
      };
    }
    if (hasFn(sync, "getStatus")) {
      sources.sync = { getStatus: () => callFn(sync, "getStatus") };
    }
    return collectSnapshot(sources);
  }

  return {
    currentModelId: currentModelId,
    ctxManual: ctxManual,
    detectCurrent: detectCurrent,
    ctxWindow: ctxWindow,
    collect: collect,
  };
}
