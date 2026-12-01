/**
 * The message-list slice's dependency surface: the document, the layout reads, the animation frame,
 * the two frozen contracts and the character decorator.
 *
 * Why this file exists: `tooling/l0/wiring/message-list.js` built the whole row factory, the scroll
 * throttle and the session restore inside one `create(host)` closure, and it reached `document`,
 * `requestAnimationFrame`, `getComputedStyle`, `hostApi.get("scrollTouchUntil")`,
 * `hostApi.get("agentSteps")` and `characterSvc` wherever it needed one. Those behaviours are typed
 * factories under this directory now; this resolver is the only reader.
 *
 * Both contracts keep their exact semantics, and both are read per call (never snapshotted):
 * `scrollTouchUntil` is written by chat-ux on every gesture, and `agentSteps` only mounts after
 * app.js — a value captured at create() time would freeze the wrong answer.
 * @module services/ui/message-list/deps
 */

/** One row element: `HTMLElement` plus the two ad-hoc fields the renderer stamps on it. */
export interface MessageListEl extends HTMLElement {
  /** `dataset.ocDone` / `dataset.sidx` / `dataset.agentProcess` are `DOMStringMap` members. */
  dataset: DOMStringMap;
}

/** The four DOM handles app.js hands to `create(host)`, plus the render helpers. */
export interface MessageListHost {
  getComposer?(): MessageListEl | null;
  getSpacer?(): MessageListEl | null;
  getHistory?(): MessageListEl | null;
  getChat?(): MessageListEl | null;
  /** Markdown for AI bubbles (attachments/chips are rendered separately). */
  renderMarkdown?(text: unknown): string;
  renderAttachments?(bubble: MessageListEl, attachments: { files: unknown; images: unknown }): void;
  applyUserFold?(bubble: MessageListEl): void;
  estimateTokens?(text: unknown): number;
  attFileTokens?(msg: { files: unknown }): number;
  applyThinkDisplay?(reasoning: MessageListEl): void;
  resetTotals?(): void;
  addInEstimate?(n: number): number;
  addOutEstimate?(n: number): number;
}

/** A handle counts as an element when it is a non-null object. The old `create(host)` used whatever
 * the host handed it, and the vm harnesses build plain objects with no listeners at all — a stricter
 * test here would silently turn every handle into null and make the whole product a no-op. */
function isEl(value: unknown): value is MessageListEl {
  return !!value && typeof value === "object";
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function messageListElOf(value: unknown): MessageListEl | null {
  return isEl(value) ? value : null;
}

/** The message-list slice's platform surface. */
export interface MessageListDeps {
  readonly doc: Document;
  /** `document.createElement`, narrowed to the slice's element shape. */
  make(tag: string): MessageListEl;
  /** `requestAnimationFrame`; a harness may run it inline. */
  raf(callback: () => void): void;
  /** `getComputedStyle(document.documentElement).getPropertyValue(name)`. */
  computedValue(name: string): string;
  /** One frozen contract by hostApi name (`scrollTouchUntil`, `agentSteps`). */
  contract(name: string): unknown;
  /** `characterSvc.decorateAiRow(row, card)`; `false` when the service (or that member) is not
   * ready, which is the renderer's cue to fall back to the emoji avatar. A throwing decorator
   * propagates exactly like the old direct call did. */
  decorateAiRow(row: MessageListEl, card: { id: unknown; name: unknown; icon: unknown }): boolean;
  /** `Date.now()`, for the gesture deadline comparison. */
  now(): number;
}

/**
 * Resolve the slice's dependency object from the browser globals.
 * @returns The dependency object `createMessageList` builds the product with.
 */
export function resolveMessageListDeps(): MessageListDeps {
  return {
    get doc() {
      return window.document;
    },
    make(tag: string) {
      return window.document.createElement(tag);
    },
    raf(callback: () => void) {
      window.requestAnimationFrame(callback);
    },
    computedValue(name: string) {
      return getComputedStyle(window.document.documentElement).getPropertyValue(name);
    },
    contract(name: string) {
      try {
        const api: unknown = window.hostApi;
        if (!api || typeof api !== "object" || !("get" in api) || typeof api.get !== "function") return null;
        return api.get.call(api, name);
      } catch (e) {
        return null;
      }
    },
    decorateAiRow(row: MessageListEl, card: { id: unknown; name: unknown; icon: unknown }) {
      const svc: unknown = window.hostApi.service("characterSvc");
      if (!svc || typeof svc !== "object" || !("decorateAiRow" in svc)) return false;
      const fn = svc.decorateAiRow;
      if (typeof fn !== "function") return false;
      fn.call(svc, row, card);
      return true;
    },
    now() {
      return Date.now();
    },
  };
}
