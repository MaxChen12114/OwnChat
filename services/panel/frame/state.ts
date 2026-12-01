/**
 * The frame host's one piece of shared mutable state: the subscriber list and the "message listener
 * already bound" flag.
 *
 * Why a module of its own: `mount` binds the window listener lazily on first use, `on` binds it again
 * (idempotently) and adds a subscriber, and the unsubscriber splices the list. Keeping the list in a
 * factory means two emitted hosts in one realm (tests) cannot share one subscriber list.
 * @module services/panel/frame/state
 */

/**
 * One delivered frame event. `origin`/`source` are only present on relayed cross-frame messages; the
 * host's own `frame:load` notification has neither, exactly as the old wiring emitted it.
 */
export interface FrameEvent {
  type: string;
  data: unknown;
  origin?: string;
  source?: unknown;
}

export type FrameHandler = (event: FrameEvent) => void;

export interface FrameState {
  readonly handlers: FrameHandler[];
  winBound: boolean;
}

/**
 * @returns A fresh state object for one host instance.
 */
export function createFrameState(): FrameState {
  return { handlers: [], winBound: false };
}
