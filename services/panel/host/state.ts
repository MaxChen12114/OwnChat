/**
 * The panel host's one mutable state record and the lifecycle trackers around it.
 *
 * Why a record instead of module-level variables: the old wiring kept `st`, `tset`, `pages`, `els`,
 * `frame`, the listener list, the call table and the detached-window channel as closure variables
 * inside its `apply()`, so every mount started from fresh values. That is what this object is — one
 * record reset in place at the start of each mount by {@link resetPanelHostState} — but named, so
 * the DOM factories can share it without each keeping a private copy (the failure mode that made
 * "highlight moves, panel does not" possible before `selectTab` owned both).
 *
 * The teardown list is what makes the kernel's unload contract real: every listener, timer,
 * observer, channel and created node registers its inverse here, and {@link disposeTracked} runs
 * them LIFO. A dispose that only removes globals leaves a second mount double-bound.
 * @module services/panel/host/state
 */
import { PANEL_DEFAULT_STATE } from "../panel-host";
import type { PanelState } from "../panel-host";
import type { PanelHostDeps, PanelPage, TabSet } from "./deps";
import type { PanelFramePort } from "./deps";

/** The four nodes the boot pass creates; every one is null until `boot` has run. */
export interface PanelElements {
  bar: HTMLElement | null;
  canvas: HTMLElement | null;
  canvasBox: HTMLElement | null;
  strip: HTMLElement | null;
}

/** One in-flight `stage_call`: its promise, the function name it targets and its timeout. */
export interface PendingCall {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  fn: string;
  timer: ReturnType<typeof setTimeout>;
}

/** The subscriber shape `panelSvc.on` hands out. */
export interface PanelEvent {
  type: string;
  data: Record<string, unknown>;
}

export interface PanelHostState {
  /** Kernel guard: one live mount per page. */
  mounted: boolean;
  teardown: Array<() => void>;
  /** Top-level nodes this host created (removed on dispose, LIFO). */
  created: HTMLElement[];
  st: PanelState;
  tset: TabSet;
  pages: PanelPage[];
  els: PanelElements;
  frame: PanelFramePort | null;
  listeners: Array<(event: PanelEvent) => void>;
  /** Sequence for tab ids minted for ad-hoc URL tabs. */
  idSeq: number;
  /** Sequence for `stage_call` ids. */
  callSeq: number;
  callPending: Record<string, PendingCall>;
  /** Detached-window channel; null until a publish or a pop-out opens it. */
  broadcast: BroadcastChannel | null;
  popupWin: Window | null;
  /** `?panel=1`: this document is the detached mirror, not the controller. */
  isPanelWindow: boolean;
}

/** `?panel=1`: this document is the detached mirror, not the controller. */
function panelWindowFlag(): boolean {
  try {
    return new URLSearchParams(location.search || "").get("panel") === "1";
  } catch (e) {
    return false;
  }
}

/** Build the state record: default view state, an empty tab set, the `?panel=1` probe. */
export function createPanelHostState(deps: PanelHostDeps): PanelHostState {
  return {
    mounted: false,
    teardown: [],
    created: [],
    st: Object.assign({}, PANEL_DEFAULT_STATE),
    tset: deps.tabs.empty(),
    pages: [],
    els: { bar: null, canvas: null, canvasBox: null, strip: null },
    frame: null,
    listeners: [],
    idSeq: 0,
    callSeq: 1,
    callPending: {},
    broadcast: null,
    popupWin: null,
    isPanelWindow: panelWindowFlag(),
  };
}

/**
 * Reset every per-mount field in place. The old wiring declared them inside `apply()`, so a remount
 * after `dispose()` started clean; the record lives for the whole product lifetime, so `mount()` must
 * restore that boundary itself (a stale listener list or call table would leak into the second mount).
 * `st`/`tset`/`pages` return to their defaults here; `panes.load()` then restores the persisted values.
 */
export function resetPanelHostState(state: PanelHostState, deps: PanelHostDeps): void {
  state.teardown.length = 0;
  state.created.length = 0;
  state.st = Object.assign({}, PANEL_DEFAULT_STATE);
  state.tset = deps.tabs.empty();
  state.pages = [];
  state.els = { bar: null, canvas: null, canvasBox: null, strip: null };
  state.frame = null;
  state.listeners.length = 0;
  state.idSeq = 0;
  state.callSeq = 1;
  state.callPending = {};
  state.broadcast = null;
  state.popupWin = null;
  state.isPanelWindow = panelWindowFlag();
  state.mounted = false;
}

/** Track one listener; its inverse runs LIFO on dispose. */
export function trackListener(
  state: PanelHostState,
  target: EventTarget | null,
  type: string,
  fn: (event: Event) => void,
  opts?: AddEventListenerOptions | boolean,
): void {
  if (!target || typeof target.addEventListener !== "function") return;
  target.addEventListener(type, fn, opts);
  state.teardown.push(function () {
    try {
      target.removeEventListener(type, fn, opts);
    } catch (e) {
      /* a detached target only loses the inverse */
    }
  });
}

/** Track one timer so a dispose cannot leave an `apply()`-scheduled callback behind. */
export function trackTimer(state: PanelHostState, fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const handle = setTimeout(fn, ms);
  state.teardown.push(function () {
    try {
      clearTimeout(handle);
    } catch (e) {
      /* already fired */
    }
  });
  return handle;
}

/** Track an arbitrary inverse (a ResizeObserver, an unsubscribe, a channel close). */
export function trackManual(state: PanelHostState, fn: (() => void) | null | undefined): void {
  if (typeof fn === "function") state.teardown.push(fn);
}

/** Run every tracked inverse LIFO and clear the list. */
export function disposeTracked(state: PanelHostState): void {
  for (let i = state.teardown.length - 1; i >= 0; i--) {
    try {
      state.teardown[i]();
    } catch (e) {
      /* one broken inverse must not keep the others alive */
    }
  }
  state.teardown.length = 0;
}

/** Fan one event out to every subscriber; a throwing subscriber never stops the rest. */
export function emitPanelEvent(state: PanelHostState, type: string, data?: Record<string, unknown>): void {
  const event: PanelEvent = { type: type, data: data || {} };
  for (let i = 0; i < state.listeners.length; i++) {
    try {
      state.listeners[i](event);
    } catch (e) {
      /* subscriber isolation, same as the old loop */
    }
  }
}

/** Read one storage key; every failure degrades to "". */
export function readStored(key: string): string {
  try {
    return localStorage.getItem(key) || "";
  } catch (e) {
    return "";
  }
}

/** Write one storage key; quota and private-mode failures are swallowed. */
export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    /* storage unavailable */
  }
}

/** The configured sandbox root, trimmed; empty when unset. */
export function geoMapUrl(deps: PanelHostDeps): string {
  return readStored(deps.keys.mapUrl).trim();
}
