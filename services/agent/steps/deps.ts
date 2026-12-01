/**
 * The agent-steps slice's dependency surface: the DOM port the three render paths share, the escaper
 * and JSON highlighter the cards use, and the one function in this slice allowed to read a
 * `window.<service>` global.
 *
 * Why this file exists: the panel used to be one 472-line classic script that read
 * `window.escapeSvc.esc`, `window.hljs` and `document` wherever it needed one (and captured the
 * escaper at load). The CSS, the icons, the cards, the panel shell and the live controller are now
 * typed modules under this directory; each receives {@link StepsDeps} and touches nothing else.
 * {@link resolveStepsDeps} — called by tooling/l0/wiring/agent-steps.js, which is the adapter — is
 * the seam.
 *
 * Three choices are load-bearing:
 *  - The escaper is captured once, exactly like the old `var esc = window.escapeSvc.esc`: escape.js
 *    loads before this artifact, and a page that broke that order should fail at boot instead of
 *    rendering raw model output.
 *  - The highlighter is read per call, also like the old code (`window.hljs && ...` inside
 *    fmtResult): highlight.js is an optional vendor script and a page without it must still render.
 *  - The two document-mode readers (the `data-chat-present` attribute and the `i18n-en` class) are
 *    here rather than in each factory, so "which presentation am I in" has one owner.
 * @module services/agent/steps/deps
 */

/** One DOM handle as the panel uses it (plain `HTMLElement` covers every member). */
export type El = HTMLElement;

/** DOM access; the adapter binds these to the real document, each call guarded. */
export interface DomPort {
  /** The document node itself — the `#chat .row.ai` fallback query and `contains`. */
  readonly doc: Document;
  /** `<html>` — the presentation attribute, the language class and the CSS `<head>` fallback. */
  root(): El | null;
  head(): El | null;
  byId(id: string): El | null;
  make(tag: string): El;
  /** Narrow an `unknown` handle (a query hit, a stored node) to {@link El}. */
  of(value: unknown): El | null;
  /** `root.querySelector` with the hit narrowed. */
  q(root: El | Document, selector: string): El | null;
  /** `root.querySelectorAll` as an array of {@link El}. */
  all(root: El | Document, selector: string): El[];
  /** `el.addEventListener(type, listener)`; every panel listener ignores the event object. */
  on(el: El, type: string, listener: () => void): void;
  /** `document.contains(node)` — a detached anchor takes the fallback path. */
  contains(node: unknown): boolean;
}

/** Everything this slice reads off a `window` global or the document root. */
export interface StepsDeps {
  readonly dom: DomPort;
  /** The shared escaper (lib/escape.ts), captured at resolve time like the classic script did. */
  escape(text: string): string;
  /** JSON highlighting through window.hljs; null when the vendor script is absent or throws. */
  highlight(code: string): string | null;
  /** The `data-chat-present` attribute: `"doc"` draws the document transcript. */
  chatMode(): string;
  /** Whether the UI language is English (panel titles and name suffixes). */
  english(): boolean;
}

/* ── The one window read ─────────────────────────────────────────────────────────────────── */

/** A handle is an element when it can take listeners; the vm harnesses build plain objects. */
function isEl(value: unknown): value is El {
  if (!value || typeof value !== "object") return false;
  return "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
function elOf(value: unknown): El | null {
  return isEl(value) ? value : null;
}

/**
 * Resolve the slice's dependency object from the browser globals.
 * @returns The dependency object the wiring hands to `initAgentSteps`.
 */
export function resolveStepsDeps(): StepsDeps {
  // Shared escaper: index.html loads escape.js before this artifact, exactly as the old script
  // assumed; a broken order throws here instead of rendering unescaped model output.
  const esc = window.hostApi.service("escapeSvc").esc;

  /** The document root, re-read because a late `documentElement` swap must not be frozen. */
  function root(): El | null {
    return elOf(document.documentElement);
  }

  const dom: DomPort = {
    get doc() {
      return document;
    },
    root: root,
    head() {
      return elOf(document.head);
    },
    byId(id: string) {
      try {
        return elOf(document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    of(value: unknown) {
      return elOf(value);
    },
    q(root: El | Document, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    all(root: El | Document, selector: string) {
      const out: El[] = [];
      try {
        const nodes = root.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = elOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) { swallow("agent.steps.deps", e); }
      return out;
    },
    on(el: El, type: string, listener: () => void) {
      el.addEventListener(type, listener);
    },
    contains(node: unknown) {
      try {
        return isEl(node) ? document.contains(node) : false;
      } catch (e) {
        return false;
      }
    },
  };

  return {
    dom: dom,
    escape(text: string) {
      return esc(text);
    },
    highlight(code: string) {
      const hljs = window.hostApi.service("hljs");
      if (!hljs || typeof hljs.highlight !== "function") return null;
      try {
        return hljs.highlight(code, { language: "json", ignoreIllegals: true }).value;
      } catch (e) {
        return null;
      }
    },
    chatMode() {
      const r = root();
      if (!r || typeof r.getAttribute !== "function") return "";
      return r.getAttribute("data-chat-present") || "";
    },
    english() {
      const r = root();
      if (!r || !r.classList) return false;
      return r.classList.contains("i18n-en");
    },
  };
}
