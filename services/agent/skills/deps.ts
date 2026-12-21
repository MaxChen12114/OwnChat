/**
 * The skills slice's explicit dependency surface: the store's storage/network ports, the settings
 * card's DOM handles and the three page globals the card mounts through.
 *
 * Why this file exists: `tooling/l0/wiring/skills.js` used to hold the store wiring, the settings
 * card, its event handlers and the lazy ZIP-script loader in one IIFE, reading `window.localStorage`,
 * `window.fetch`, `window.escapeSvc`, `window.slotRegistry`, `window.cardShell`, `window.feedbackSvc`,
 * `window.hostApi` and `window.ZipRead` wherever a handler needed one. The card is a typed factory
 * now (services/agent/skills/card.ts), the product assembly is services/agent/skills/product.ts, and
 * this resolver is the one file that names a page global —
 * `test/skills-deps-gate.test.mjs` keeps it that way.
 *
 * Late binding matters for the three mount globals: `slotRegistry`, `cardShell` and `skillsImport`
 * are created by scripts that load around this one, so every member is a method, never a captured
 * value. `escapeSvc` is captured at resolve time on purpose — the old wiring destructured `esc` once,
 * and a missing escaper was a load-time failure, not a silent untranslated render.
 * @module services/agent/skills/deps
 */
import type { SkillsResponse } from "../skills";

/** One card/control element: `HTMLElement` plus the members the skills UI sets directly. */
export interface SkillsEl extends HTMLElement {
  checked?: boolean;
  disabled?: boolean;
  value?: string;
  files?: FileList | null;
  style: CSSStyleDeclaration;
}

/** The document half of the seam. */
export interface SkillsDom {
  byId(id: string): SkillsEl | null;
  /** `root.querySelector`, narrowed to an element. */
  q(root: SkillsEl, selector: string): SkillsEl | null;
  make(tag: string): SkillsEl;
  /** `unknown` → element, or null (the slot declared by the registry is untrusted). */
  of(value: unknown): SkillsEl | null;
  /** `eventTarget.closest`, narrowed; null when the target is not an element. */
  closest(node: unknown, selector: string): SkillsEl | null;
  readyState(): string;
  onDomReady(fn: () => void): void;
  /** `parent.appendChild(child)`, with the old TypeError when the parent is not an element. */
  append(parent: unknown, child: SkillsEl): void;
}

/** The store's storage port. Reads/writes are raw, exactly like the old `window.localStorage` pair. */
export interface SkillsStoragePort {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** `window.feedbackSvc.confirm` slice: the card's delete confirmation. */
export interface SkillsFeedbackPort {
  confirm?(opts: Record<string, unknown>): Promise<boolean>;
}

/** `hostApi.get("skillsImport")`: the ZIP pack importer loaded on demand. */
export interface SkillsImportPort {
  importZipBytes(bytes: Uint8Array, opts: { onConflict: string }): Promise<unknown>;
}

/** One `declareCard` specification, narrowed to what this card uses. */
export interface SkillsCardDecl {
  readonly id: string;
  readonly slotId: string;
  build(slot: unknown): unknown;
}

/** Card shell input; `extra` carries the whole body markup verbatim. */
export interface SkillsCardSpec {
  readonly id: string;
  readonly title: string;
  readonly desc?: string;
  readonly extra: string;
}

/** Everything the skills product reads off the page in one object. */
export interface SkillsDeps {
  readonly storage: SkillsStoragePort;
  fetch(url: string, init?: RequestInit): Promise<SkillsResponse>;
  /** `escapeSvc.esc`, captured once (the old wiring destructured it at load). */
  readonly escape: { esc(value: unknown): string };
  readonly dom: SkillsDom;
  /** A fresh reader for the `.md` file import; null when the platform has none. */
  fileReader(): FileReader | null;
  /** feedbackSvc.confirm when present, else the native confirm — same message, same options. */
  confirmDelete(): Promise<boolean>;
  /** slotRegistry.declareCard; a missing registry is a load-time TypeError, as before. */
  declareCard(decl: SkillsCardDecl): void;
  /** cardShell.createCardShell(...).card, narrowed to the element. */
  createCardShell(spec: SkillsCardSpec): SkillsEl;
  /** One `<script>` load cached by URL (zip-read → skills-import). */
  loadScriptOnce(src: string): Promise<void>;
  /** `window.ZipRead` presence (loaded by loadScriptOnce, absent on a cold page). */
  zipReadReady(): boolean;
  /** hostApi.has("skillsImport"). */
  hasSkillsImport(): boolean;
  /** hostApi.get("skillsImport"), narrowed. */
  skillsImport(): SkillsImportPort | null;
  /** Catalog lookup (`i18n.t`); a missing engine or key falls back to the key itself. */
  t(key: string, params?: Record<string, unknown>): string;
  /** Run once the active catalog is ready; runs immediately when there is no engine. */
  copyReady(fn: () => void): void;
}

/** A record value; used to narrow the importer and the feedback facade without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `value instanceof HTMLElement`, or null; guarded for headless/vm environments. */
function elOf(value: unknown): SkillsEl | null {
  if (typeof HTMLElement === "undefined") return null;
  return value instanceof HTMLElement ? value : null;
}

/** Anything that can run `closest`: HTML/SVG elements and vm stand-ins share the method. */
function hasClosest(value: unknown): value is { closest(selector: string): unknown } {
  return value !== null && typeof value === "object" && "closest" in value && typeof value.closest === "function";
}

function isFeedbackPort(value: unknown): value is SkillsFeedbackPort {
  return isRecord(value);
}

function isImportPort(value: unknown): value is SkillsImportPort {
  return isRecord(value) && typeof value["importZipBytes"] === "function";
}

/**
 * Resolve the skills dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the skills product factory.
 */
export function resolveSkillsDeps(): SkillsDeps {
  const lazyScripts: Record<string, Promise<void>> = {};

  function loadScriptOnce(src: string): Promise<void> {
    if (lazyScripts[src]) return lazyScripts[src];
    lazyScripts[src] = new Promise<void>(function (resolve, reject) {
      const el = document.createElement("script");
      el.src = src;
      // 2026-12-07：同 backup 的加载器——按需产物已改 ESM，经典 <script> 遇到 export 会 SyntaxError。
      // 统一按 module 加载（经典 IIFE 作为 module 执行同样合法）。
      el.type = "module";
      el.onload = function () {
        resolve();
      };
      el.onerror = function () {
        delete lazyScripts[src];
        reject(new Error("加载失败：" + src));
      };
      document.head.appendChild(el);
    });
    return lazyScripts[src];
  }

  const dom: SkillsDom = {
    byId(id: string) {
      return elOf(document.getElementById(id));
    },
    q(root: SkillsEl, selector: string) {
      return elOf(root.querySelector(selector));
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    of(value: unknown) {
      return elOf(value);
    },
    closest(node: unknown, selector: string) {
      let start: unknown = node;
      if (!hasClosest(start) && start !== null && typeof start === "object" && "parentElement" in start) {
        start = start.parentElement;
      }
      if (!hasClosest(start)) return null;
      return elOf(start.closest(selector));
    },
    readyState() {
      return document.readyState;
    },
    onDomReady(fn: () => void) {
      document.addEventListener("DOMContentLoaded", fn);
    },
    append(parent: unknown, child: SkillsEl) {
      const host = elOf(parent);
      if (!host) throw new Error("skills: 卡片插槽不是元素");
      host.appendChild(child);
    },
  };

  function feedback(): SkillsFeedbackPort | null {
    const raw: unknown = window.hostApi.service("feedbackSvc");
    return isFeedbackPort(raw) ? raw : null;
  }

  /** The bilingual engine facade (`hostApi.get("i18n")`), or null before/without it. */
  function i18nOf(): Record<string, unknown> | null {
    try {
      const raw: unknown = window.hostApi.get("i18n");
      return isRecord(raw) ? raw : null;
    } catch (e) {
      return null;
    }
  }

  function t(key: string, params?: Record<string, unknown>): string {
    const api = i18nOf();
    const fn = api ? api["t"] : null;
    if (typeof fn !== "function") return key;
    try {
      return String(Reflect.apply(fn, api, [key, params]));
    } catch (e) {
      return key;
    }
  }

  function copyReady(fn: () => void): void {
    const api = i18nOf();
    const whenReady = api ? api["whenReady"] : null;
    if (typeof whenReady === "function") {
      try {
        Reflect.apply(whenReady, api, [fn]);
        return;
      } catch (e) {
        /* paint with whatever the engine has */
      }
    }
    fn();
  }

  return {
    storage: {
      getItem(key: string) {
        return window.localStorage.getItem(key);
      },
      setItem(key: string, value: string) {
        window.localStorage.setItem(key, value);
      },
    },
    fetch(url: string, init?: RequestInit) {
      return window.fetch(url, init);
    },
    get escape() {
      return window.hostApi.service("escapeSvc");
    },
    dom: dom,
    fileReader() {
      try {
        return typeof FileReader === "undefined" ? null : new FileReader();
      } catch (e) {
        return null;
      }
    },
    confirmDelete() {
      const fb = feedback();
      if (fb && typeof fb.confirm === "function") {
        return fb.confirm({ title: "删除技能", message: "删除这条技能？", okText: "删除", danger: true });
      }
      return Promise.resolve(window.confirm("删除这条技能？"));
    },
    declareCard(decl: SkillsCardDecl) {
      window.hostApi.service("slotRegistry").declareCard(decl);
    },
    createCardShell(spec: SkillsCardSpec) {
      const shell = window.hostApi.service("cardShell").createCardShell(spec);
      const card = elOf(shell.card);
      if (!card) throw new Error("skills: cardShell 没有返回卡片元素");
      return card;
    },
    loadScriptOnce: loadScriptOnce,
    zipReadReady() {
      return !!window.hostApi.service("ZipRead");
    },
    hasSkillsImport() {
      return window.hostApi.has("skillsImport");
    },
    skillsImport() {
      const raw: unknown = window.hostApi.get("skillsImport");
      return isImportPort(raw) ? raw : null;
    },
    t: t,
    copyReady: copyReady,
  };
}
