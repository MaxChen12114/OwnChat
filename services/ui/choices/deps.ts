/**
 * The choice-chip slice's dependency surface: the document, the two timers, the observer, the
 * synthetic-event constructors and the one app entry the send fallback chain calls first.
 *
 * Why this file exists: `tooling/l0/wiring/choices.js` used to own the stylesheet, the panel
 * construction, the send fallback chain, the bubble TreeWalker strip and the mutation-observer
 * scan loop, and it reached `window.appSvc`, `document`, `MutationObserver` and the event
 * constructors wherever it needed one. Those behaviours are typed factories under this directory
 * now; this resolver is the only reader.
 *
 * The send chain keeps its order — `appSvc.sendOne` first, then `#sendBtn.click()`, then a
 * synthetic Enter keydown last — because a compose-into-#msg-then-press-Enter primary path broke on
 * mobile WebViews that swallow synthetic KeyboardEvents.
 * @module services/ui/choices/deps
 */

/** One chip-panel element: `HTMLElement` plus the control members the panel sets. */
export interface ChoicesEl extends HTMLElement {
  /** `<textarea>/<input>` live value (`#msg`); the fallback chain writes an option value into it
   * directly, so the DOM's own coercion is what the old code relied on. */
  value?: unknown;
  /** The manual caret placement the compose action performs before tearing the bar down. */
  setSelectionRange?(start: number, end: number): void;
}

/** One text node the bubble strip walks; `nodeValue` is read and written in place. */
export interface TextNodeLike {
  nodeValue: string;
}

/** The app entry the send chain calls first (`window.appSvc.sendOne`). The resolver hands the raw
 * facade back so the chain narrows `sendOne` with the same truthiness test the old code used. */
export interface SendPort {
  sendOne(payload: { text: string }): unknown;
}

/** A handle is an element when it can take listeners; the vm harnesses build plain objects. */
function isEl(value: unknown): value is ChoicesEl {
  if (!value || typeof value !== "object") return false;
  return "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function choicesElOf(value: unknown): ChoicesEl | null {
  return isEl(value) ? value : null;
}

/** A text node carries a string `nodeValue` (the walker hands back `Node`s). */
function isTextNode(value: unknown): value is TextNodeLike {
  if (!value || typeof value !== "object" || !("nodeValue" in value)) return false;
  return typeof value.nodeValue === "string";
}

/**
 * The whole slice's platform surface.
 *
 * `doc` is the live document; every factory reads it at the call that needs it, so the modules keep
 * `document.` out of their own text (the dependency gate measures that).
 */
export interface ChoicesDeps {
  readonly doc: Document;
  byId(id: string): ChoicesEl | null;
  q(selector: string): ChoicesEl | null;
  /** Elements under `root` (the scan is scoped to `#chat`, never the whole document). */
  qAllIn(root: ChoicesEl, selector: string): ChoicesEl[];
  /** The mount anchor's parent (`#msg`'s parent) when no `.input-floating` exists. */
  parentOf(el: ChoicesEl): ChoicesEl | null;
  /** A text node with the given data, for the numbered chip label rendering. */
  makeText(value: string): Node;
  readyState(): string;
  onDoc(type: string, listener: () => void): void;
  /** `#chat`'s mutation stream; the scanner debounces inside. */
  observeSubtree(target: ChoicesEl, listener: () => void): void;
  /** The bubble's text nodes in document order (a `TreeWalker` over `SHOW_TEXT`). */
  textNodes(root: ChoicesEl): TextNodeLike[];
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(handle: number): void;
  /** `new Event(type, {bubbles})` — the input ping after the fallback writes the box. */
  dispatchInput(el: ChoicesEl): void;
  /** `new KeyboardEvent("keydown", {key:"Enter",bubbles,cancelable})` — the last resort. */
  dispatchEnter(el: ChoicesEl): void;
  /** `window.appSvc`, resolved lazily (app.js mounts before this script but may be replaced). The
   * raw facade comes back so the send chain makes the same `typeof sendOne === "function"` test. */
  app(): unknown;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/**
 * Resolve the slice's dependency object from the browser globals.
 * @returns The dependency object `createChoices` builds the product with.
 */
export function resolveChoicesDeps(): ChoicesDeps {
  return {
    get doc() {
      return window.document;
    },
    byId(id: string) {
      try {
        return choicesElOf(window.document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    q(selector: string) {
      try {
        return choicesElOf(window.document.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    qAllIn(root: ChoicesEl, selector: string) {
      const out: ChoicesEl[] = [];
      try {
        const nodes = root.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = choicesElOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) {
        return [];
      }
      return out;
    },
    parentOf(el: ChoicesEl) {
      return choicesElOf(el.parentElement);
    },
    makeText(value: string) {
      return window.document.createTextNode(value);
    },
    readyState() {
      return window.document.readyState;
    },
    onDoc(type: string, listener: () => void) {
      window.document.addEventListener(type, listener);
    },
    observeSubtree(target: ChoicesEl, listener: () => void) {
      const Observer = window.MutationObserver;
      new Observer(listener).observe(target, { childList: true, subtree: true, characterData: true });
    },
    textNodes(root: ChoicesEl) {
      const out: TextNodeLike[] = [];
      try {
        const walker = window.document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        let node = walker.nextNode();
        while (node) {
          if (isTextNode(node)) out.push(node);
          node = walker.nextNode();
        }
      } catch (e) {
        return [];
      }
      return out;
    },
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    clearTimeout(handle: number) {
      window.clearTimeout(handle);
    },
    dispatchInput(el: ChoicesEl) {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    dispatchEnter(el: ChoicesEl) {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    },
    app() {
      try {
        const raw: unknown = window.hostApi.service("appSvc");
        return raw && typeof raw === "object" ? raw : null;
      } catch (e) {
        return null;
      }
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // a page without the engine shows the key instead of blank chips
      }
      return key;
    },
  };
}
