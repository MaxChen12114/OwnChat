/**
 * The dev console's mutable state and the late-binding table between its factories.
 *
 * Why one state object: the console used to be one closure, so `mask`, `hud`, `inspectTab` and the
 * capture overrides were shared by every helper through scope. Split into factories, those values
 * need one owner — this module — or each factory would keep a private copy that drifts (the panel
 * showing an old mask node while the HUD closes the new one is exactly the bug that shape produces).
 *
 * Why `late`: the original relied on function hoisting (`ioPersist` calls `renderPanel` before it is
 * declared, `measureStream` calls `updateHud`, and so on). Factories mount in dependency order, and
 * the two cycles (panel ↔ storage, fetch ↔ HUD) are broken by filling this table after each factory
 * returns — the same `CoreLate` idiom services/chat/app.ts uses.
 * @module services/dev/console/state
 */
import type { DevDeps } from "./deps";
import type { CaptureEntry } from "../console";
import { DEV_OVERRIDES_KEY } from "../console";
import { recOf } from "./values";

/** The live HUD readout; the fetch layer writes it, the overlay renders it. */
export interface DevHud {
  inflight: boolean;
  ms: number;
  bytes: number;
  at: number;
  model: string;
}

export interface DevState {
  /** Sampling overrides read on every chat request (the panel no longer edits them). */
  ovr: Record<string, unknown>;
  /** Fault injection could be set from the console; the fetch layer honours it. */
  fault: string | null;
  faultMs: number;
  hud: DevHud;
  /** The panel mask node, once opened. */
  mask: HTMLElement | null;
  /** The draggable HUD node, once shown. */
  hudEl: HTMLElement | null;
  /** Last IndexedDB failure, shown in the panel ("" means healthy). */
  ioErr: string;
  /** The store is read at most once per page load. */
  histLoaded: boolean;
  /** The open IndexedDB handle; null until the first store call. */
  db: IDBDatabase | null;
  /** The inspector tab the panel last showed. */
  inspectTab: string;
}

/** Cross-factory calls, filled as factories mount (see the module comment). */
export interface DevLate {
  toggleDev?(): void;
  exportCfwLs?(): Record<string, string>;
  exportAllLs?(): Record<string, string>;
  exportAllRecords?(): Promise<void>;
  openPanel?(): void;
  renderPanel?(): void;
  updateHud?(): void;
  showHud?(): void;
  hideHud?(): void;
  toast?(msg: string, ms?: number): unknown;
  ioPersist?(entry: CaptureEntry | null | undefined): void;
  ioLoadHistory?(): Promise<void>;
  ioClear?(): Promise<void>;
  ioRecordOn?(): boolean;
}

/**
 * Build the slice state.
 * @param deps - resolved platform ports.
 * @returns The mutable state with the persisted overrides already parsed.
 */
export function createDevState(deps: DevDeps): DevState {
  let ovr: Record<string, unknown> = {};
  try {
    ovr = recOf(JSON.parse(deps.storage.get(DEV_OVERRIDES_KEY) || "{}") || {});
  } catch (e) {
    ovr = {};
  }
  return {
    ovr: ovr,
    fault: null,
    faultMs: 4000,
    hud: { inflight: false, ms: 0, bytes: 0, at: 0, model: "" },
    mask: null,
    hudEl: null,
    ioErr: "",
    histLoaded: false,
    db: null,
    inspectTab: "overview",
  };
}
