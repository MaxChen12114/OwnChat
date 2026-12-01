/**
 * The one safe way to build DOM in this project: explicit nodes ({@link DomApi.el}) or a template
 * ({@link DomApi.html}) that escapes every interpolation by default.
 *
 * Why this exists: the view layer hand-wrote ~195 `innerHTML =` assignments. Some of them
 * interpolated a character name, a conversation title, a model name, a channel name or a URL into
 * markup with a hand-rolled `esc` — and one that forgot the call is a stored-XSS hole, which is
 * exactly the failure `lib/escape.ts` was created to retire. A rule in a review checklist does not
 * scale; a primitive that cannot produce unescaped interpolation does. The gate
 * `test/dom-html-gate.test.mjs` keeps dynamic `innerHTML` out of the view layer from now on.
 *
 * The contract:
 *   · {@link DomApi.el} creates one node, sets the props it names, and appends children. Structure
 *     is explicit; nothing is parsed, so no string can ever become markup.
 *   · {@link DomApi.html} is a tagged template. Static text is markup; every interpolated value is
 *     escaped with the project escaper (`window.escapeSvc.esc`, `& < > " '`). A `Node` /
 *     `DocumentFragment` value is inserted as a node (never as markup) through a comment anchor.
 *     Interpolations are therefore safe in text and in quoted attribute positions. Never put one
 *     in an unquoted attribute or inside a tag name — that is a structure bug the escaper cannot
 *     fix, and the only reason this rule is written down instead of enforced.
 *   · {@link DomApi.htmlRaw} parses a fully static skeleton. It takes a string on purpose, so
 *     every call site is visible in review; it must never receive a concatenation.
 *   · {@link DomApi.setHtml} / {@link DomApi.clear} replace a node's children. They take a node,
 *     not markup: there is no `setHtml(el, someString)` shape that would quietly reintroduce
 *     `innerHTML =`.
 *
 * Layer: `lib/` — DOM shapes only; no global reads (the document and the escaper arrive as
 * parameters from `tooling/l0/wiring/dom.js`), no domain meaning, no service imports. The browser
 * publishes it as `window.domSvc` (non-`__`, the same posture as `window.escapeSvc`).
 *
 * Exactly one line in this file touches `.innerHTML`: the `<template>` parse inside
 * {@link createDom}. Everything else builds nodes.
 * @module lib/dom
 */

/** What a caller may pass as a child to {@link DomApi.el} / {@link DomApi.frag}. */
export type DomChild = Node | string | number | null | undefined | false;

/** A style as the literal CSS text the markup used, or as property/value pairs. */
export type StyleValue = string | Readonly<Record<string, string | number>>;

/**
 * The props {@link DomApi.el} understands.
 *
 * Everything HTML-specific travels in {@link attrs} instead of a per-tag attribute table: one bag
 * keeps the type honest (a value is a string/number/boolean, not `unknown`) and keeps this file
 * from re-declaring the DOM's own attribute unions for every element in the app.
 */
export interface ElProps {
  /** `class` (the property, so an empty string stays empty). */
  readonly class?: string;
  /** `id`. */
  readonly id?: string;
  /** `style` as CSS text or as pairs (pairs go through `style.setProperty`). */
  readonly style?: StyleValue;
  /** `textContent`; a shortcut for the common one-text-child node. */
  readonly text?: string | number;
  /** Attributes: `class`/`id`/`style` belong in their own fields, everything else here. */
  readonly attrs?: Readonly<Record<string, string | number | boolean | null | undefined>>;
  /** `data-*` attributes, camelCase keys as the DOM's `dataset` uses them. */
  readonly data?: Readonly<Record<string, string | number | boolean | null | undefined>>;
  /** Event listeners, keyed by event type. */
  readonly on?: Readonly<Record<string, (event: Event) => void>>;
}

/**
 * The closed set of trust sources {@link DomApi.htmlTrusted} accepts.
 *
 * A name here is a promise the markup did not come from storage, the network or a user: `sanitizer`
 * is `services/chat/markdown.ts`'s `renderMarkdownSafe` output, `snapshot` is an element's own
 * previously captured markup (the send button's two icons, the sync buttons' original labels), and
 * `icon` is SVG built by a repository-authored helper/table (prompt-editor `ueSvg`, panel `iconSvg`).
 * Growing this union is a code change in this file plus a matching rule in
 * `test/dom-html-gate.test.mjs` — that is the point.
 */
export type TrustNote = "sanitizer:renderMarkdownSafe" | "snapshot:element-markup" | "icon:repository-table";

/** The primitives every view renderer uses. */
export interface DomApi {
  /**
   * Create one element.
   * @param tag - a literal HTML tag name (`"div"`, `"input"`, …). The return type follows it.
   * @param props - attributes, class, style, text, data and listeners.
   * @param children - nodes, strings and numbers; null/undefined/false are skipped.
   * @returns The new element, not yet attached.
   */
  el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props?: ElProps,
    ...children: DomChild[]
  ): HTMLElementTagNameMap[K];
  /**
   * Template with escaped interpolations.
   * @param strings - the static chunks (a tagged template literal).
   * @param values - escaped as text/attribute values; nodes are inserted as nodes.
   * @returns A detached fragment.
   */
  html(strings: TemplateStringsArray, ...values: DomChild[]): DocumentFragment;
  /**
   * Parse a fully static skeleton. The argument must be a literal: never a concatenation of a
   * variable, never a value from storage or the network.
   * @param markup - static HTML.
   * @returns A detached fragment.
   */
  htmlRaw(markup: string): DocumentFragment;
  /**
   * Parse markup that is trusted by construction, not by escaping. The only dynamic parse path in
   * the project; {@link TrustNote} is a closed union and the gate ties each note to its files, so an
   * audit reads the reason at the sink instead of trusting a comment.
   * @param markup - sanitizer output or an element's own captured markup.
   * @param note - which of those it is.
   * @returns A detached fragment.
   */
  htmlTrusted(markup: string, note: TrustNote): DocumentFragment;
  /**
   * Replace a node's children with `content`.
   * @param node - the target element.
   * @param content - a node/fragment to append, or null/"" to just clear.
   */
  setHtml(node: Element, content: Node | null): void;
  /** Remove every child (the old `innerHTML = ""`). */
  clear(node: Element): void;
  /** One text node; null/undefined/false become "". Never markup. */
  text(value: string | number | null | undefined | false): Text;
  /** A detached fragment built from children, in order. */
  frag(...children: DomChild[]): DocumentFragment;
}

/** `NodeFilter.SHOW_COMMENT`; written as a number so the walker does not depend on a global. */
const SHOW_COMMENT = 128;
/** Prefix of the comment anchors that stand in for interpolated nodes. */
const SLOT_PREFIX = "dom-slot-";

/** A value this module must insert as a node rather than as escaped text. */
function isNode(value: DomChild): value is Node {
  return typeof value === "object" && value !== null;
}

/**
 * Build the API over one document and one escaper.
 *
 * Both arrive as parameters (never as global reads) so the primitives have exactly one authority
 * each: `document` decides the realm, `window.escapeSvc.esc` stays the only HTML escaper in the
 * project. The wiring `tooling/l0/wiring/dom.js` is the only caller.
 *
 * @param doc - the document used for `createElement` / `createTextNode` / the template parse.
 * @param escaper - `lib/escape.ts`'s `esc`; every interpolated string/number goes through it.
 * @returns The primitives, closed over that document and escaper.
 */
export function createDom(doc: Document, escaper: (value: unknown) => string): DomApi {
  function appendChildren(parent: Node, children: readonly DomChild[]): void {
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child === null || child === undefined || child === false) continue;
      if (isNode(child)) parent.appendChild(child);
      else parent.appendChild(doc.createTextNode(String(child)));
    }
  }

  function applyProps(node: HTMLElement, props: ElProps): void {
    if (props.class !== undefined) node.className = props.class;
    if (props.id !== undefined) node.id = props.id;
    if (props.text !== undefined) node.textContent = String(props.text);
    const style = props.style;
    if (style !== undefined) {
      if (typeof style === "string") node.setAttribute("style", style);
      else {
        const names = Object.keys(style);
        for (let i = 0; i < names.length; i++) node.style.setProperty(names[i], String(style[names[i]]));
      }
    }
    const attrs = props.attrs;
    if (attrs !== undefined) {
      const names = Object.keys(attrs);
      for (let i = 0; i < names.length; i++) {
        const value = attrs[names[i]];
        if (value === undefined || value === null || value === false) continue;
        node.setAttribute(names[i], value === true ? "" : String(value));
      }
    }
    const data = props.data;
    if (data !== undefined) {
      const names = Object.keys(data);
      for (let i = 0; i < names.length; i++) {
        const value = data[names[i]];
        if (value === undefined || value === null || value === false) continue;
        node.dataset[names[i]] = String(value);
      }
    }
    const on = props.on;
    if (on !== undefined) {
      const types = Object.keys(on);
      for (let i = 0; i < types.length; i++) node.addEventListener(types[i], on[types[i]]);
    }
  }

  /** The single `.innerHTML` in the project: the browser's own parser, fed by this file only. */
  function parse(markup: string): DocumentFragment {
    const template = doc.createElement("template");
    template.innerHTML = markup;
    return template.content;
  }

  /** Replace the comment anchors with the nodes they stand for, in document order. */
  function fillSlots(fragment: DocumentFragment, nodes: readonly Node[]): void {
    if (nodes.length === 0) return;
    const walker = doc.createTreeWalker(fragment, SHOW_COMMENT);
    const slots: Node[] = [];
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const value = n.nodeValue;
      if (value !== null && value.indexOf(SLOT_PREFIX) === 0) slots.push(n);
    }
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const index = Number.parseInt(String(slot.nodeValue).slice(SLOT_PREFIX.length), 10);
      const node = nodes[index];
      const parent = slot.parentNode;
      if (node === undefined || parent === null) continue;
      parent.replaceChild(node, slot);
    }
  }

  function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props?: ElProps,
    ...children: DomChild[]
  ): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (props !== undefined) applyProps(node, props);
    appendChildren(node, children);
    return node;
  }

  function html(strings: TemplateStringsArray, ...values: readonly DomChild[]): DocumentFragment {
    const nodes: Node[] = [];
    let markup = "";
    for (let i = 0; i < strings.length; i++) {
      markup += strings[i];
      if (i >= values.length) continue;
      const value = values[i];
      if (value === null || value === undefined || value === false) continue;
      if (isNode(value)) {
        nodes[nodes.length] = value;
        markup += "<!--" + SLOT_PREFIX + (nodes.length - 1) + "-->";
      } else markup += escaper(String(value));
    }
    const fragment = parse(markup);
    fillSlots(fragment, nodes);
    return fragment;
  }

  function htmlRaw(markup: string): DocumentFragment {
    return parse(markup);
  }

  function htmlTrusted(markup: string, note: TrustNote): DocumentFragment {
    // The note is a type-level audit trail; nothing to branch on at runtime. Keep the reference so a
    // future source (a third note) has an obvious place to add its check.
    void note;
    return parse(markup);
  }

  function setHtml(node: Element, content: Node | null): void {
    node.textContent = "";
    if (content !== null) node.appendChild(content);
  }

  function clear(node: Element): void {
    node.textContent = "";
  }

  function text(value: string | number | null | undefined | false): Text {
    if (value === null || value === undefined || value === false) return doc.createTextNode("");
    return doc.createTextNode(String(value));
  }

  function frag(...children: DomChild[]): DocumentFragment {
    const fragment = doc.createDocumentFragment();
    appendChildren(fragment, children);
    return fragment;
  }

  return { el: el, html: html, htmlRaw: htmlRaw, htmlTrusted: htmlTrusted, setHtml: setHtml, clear: clear, text: text, frag: frag };
}
