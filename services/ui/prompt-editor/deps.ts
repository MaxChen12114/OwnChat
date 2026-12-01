/**
 * The prompt editor's explicit dependency surface: the one file in this slice allowed to read
 * `window.<service>`, `localStorage`, the document root and the browser dialogs.
 *
 * Why the seam: tooling/l0/wiring/prompt-editor.js used to hold the modal, the three panes, the
 * inline editors, the file readers and the library fetch in one 1227-line closure, calling
 * `window.presetStore`, `window.characterSvc`, `window.lorebookSvc` and `window.saveFileSvc` at the
 * point of use. The factories under this directory now receive this object; the adapter
 * (tooling/l0/wiring/prompt-editor.js) calls {@link resolvePromptEditorDeps} once.
 *
 * Why every service is a getter: the editor loads after the presets store but the character and
 * lorebook services only appear when their runtime plugins start, and the editor must keep working
 * (with its "module not ready" pane copy) until they do. A snapshot taken at load would freeze the
 * absent state in for the whole session.
 * @module services/ui/prompt-editor/deps
 */
import type { PresetStore } from "../../tools/agent/cards/index";

/** The character store subset this editor reads and writes. */
export interface EditorCharacterApi {
  getAllCards(): unknown;
  saveCard?(card: Record<string, unknown>): unknown;
  deleteCard?(id: string): unknown;
  setActiveId?(id: string): unknown;
}

/** The world-book store subset this editor reads and writes. */
export interface EditorLorebookApi {
  getAll(): unknown;
  getEntry(id: string): unknown;
  saveEntry?(entry: Record<string, unknown>): unknown;
  deleteEntry?(id: string): unknown;
  exportAll?(): unknown;
  importAll?(arr: unknown, opts?: { merge?: boolean }): number;
  parseSillyTavernBook?(data: unknown, source?: string): unknown;
}

/** The desktop shell's text-file exit (`save-file.js`). */
export interface EditorSaveFileApi {
  isTauri(): boolean;
  saveTextFile(json: string, name: string): Promise<{ ok?: boolean; path?: string; error?: string }>;
}

/** DOM acquisition for the slice. */
export interface EditorDom {
  readonly doc: Document;
  root(): HTMLElement;
  body(): HTMLElement;
  byId(id: string): HTMLElement | null;
  input(id: string): HTMLInputElement | null;
  area(id: string): HTMLTextAreaElement | null;
  q<T extends Element = HTMLElement>(selectors: string): T | null;
  all<T extends Element = HTMLElement>(selectors: string): T[];
  make<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K];
  /** Narrow an `unknown` node to an element without `instanceof`. */
  of(value: unknown): HTMLElement | null;
  /** `value` of an input/textarea/select node, or "" when the node is not one. */
  value(node: unknown): string;
  target(event: Event): HTMLElement | null;
  closest(node: unknown, selectors: string): HTMLElement | null;
}

export interface EditorStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export interface EditorUi {
  alert(message: string): void;
  confirm(message: string): boolean;
  prompt(message: string, value: string): string | null;
}

export interface EditorClipboard {
  available(): boolean;
  write(text: string): Promise<void>;
}

export interface EditorServices {
  readonly presetStore: PresetStore | null;
  readonly character: EditorCharacterApi | null;
  readonly lorebook: EditorLorebookApi | null;
  readonly saveFile: EditorSaveFileApi | null;
}

export interface EditorWin {
  on(type: string, listener: (event: Event) => void): void;
  /** The live `window.fetch`, read at call time so the dev-console patch is honoured. */
  fetch(input: string, init: RequestInit): Promise<Response>;
  objectUrl(blob: Blob): string;
  revokeUrl(url: string): void;
}

export interface PromptEditorDeps {
  readonly dom: EditorDom;
  readonly storage: EditorStorage;
  readonly ui: EditorUi;
  readonly clipboard: EditorClipboard;
  readonly services: EditorServices;
  readonly win: EditorWin;
}

function isElement(value: unknown): value is HTMLElement {
  if (!value || typeof value !== "object") return false;
  if (!("style" in value) || !("addEventListener" in value)) return false;
  return typeof value.addEventListener === "function";
}

function isCharacterApi(value: unknown): value is EditorCharacterApi {
  if (!value || typeof value !== "object") return false;
  return "getAllCards" in value && typeof value.getAllCards === "function";
}

function isLorebookApi(value: unknown): value is EditorLorebookApi {
  if (!value || typeof value !== "object") return false;
  return "getAll" in value && typeof value.getAll === "function";
}

/**
 * `saveFileSvc` is declared globally by the attachments slice (it is the same shell exit). Its two
 * extra members are narrowed here rather than redeclared, because a second `Window` declaration of
 * the same property would have to agree with the first on the whole shape.
 */
function saveFile(): EditorSaveFileApi | null {
  const svc: unknown = window.hostApi.service("saveFileSvc");
  if (!svc || typeof svc !== "object") return null;
  if (!("isTauri" in svc) || typeof svc.isTauri !== "function") return null;
  if (!("saveTextFile" in svc) || typeof svc.saveTextFile !== "function") return null;
  const isTauri = svc.isTauri;
  const saveText = svc.saveTextFile;
  return {
    isTauri() {
      return !!isTauri.call(svc);
    },
    saveTextFile(json: string, name: string) {
      return saveText.call(svc, json, name);
    },
  };
}

function dom(): EditorDom {
  return {
    doc: document,
    root() {
      return document.documentElement;
    },
    body() {
      return document.body;
    },
    byId(id: string) {
      return document.getElementById(id);
    },
    input(id: string) {
      const node = document.getElementById(id);
      return isInput(node) ? node : null;
    },
    area(id: string) {
      const node = document.getElementById(id);
      return isArea(node) ? node : null;
    },
    q<T extends Element = HTMLElement>(selectors: string) {
      return document.querySelector<T>(selectors);
    },
    all<T extends Element = HTMLElement>(selectors: string) {
      return Array.from(document.querySelectorAll<T>(selectors));
    },
    make<K extends keyof HTMLElementTagNameMap>(tag: K) {
      return document.createElement<K>(tag);
    },
    of(value: unknown) {
      return isElement(value) ? value : null;
    },
    value(node: unknown) {
      return node && typeof node === "object" && "value" in node ? String(node.value == null ? "" : node.value) : "";
    },
    target(event: Event) {
      return isElement(event.target) ? event.target : null;
    },
    closest(node: unknown, selectors: string) {
      const el = isElement(node) ? node : null;
      return el && el.closest ? el.closest(selectors) : null;
    },
  };
}

function isInput(value: unknown): value is HTMLInputElement {
  return isElement(value) && "value" in value && "type" in value;
}

function isArea(value: unknown): value is HTMLTextAreaElement {
  return isElement(value) && "value" in value && "rows" in value;
}

function storage(): EditorStorage {
  return {
    get(key: string) {
      try {
        return localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    set(key: string, value: string) {
      try {
        localStorage.setItem(key, value);
      } catch (e) {
        /* a full storage only loses the version marker */
      }
    },
  };
}

function ui(): EditorUi {
  return {
    alert(message: string) {
      window.alert(message);
    },
    confirm(message: string) {
      return window.confirm(message);
    },
    prompt(message: string, value: string) {
      return window.prompt(message, value);
    },
  };
}

function clipboard(): EditorClipboard {
  return {
    available() {
      try {
        return !!(navigator.clipboard && navigator.clipboard.writeText);
      } catch (e) {
        return false;
      }
    },
    write(text: string) {
      return navigator.clipboard.writeText(text);
    },
  };
}

function services(): EditorServices {
  return {
    get presetStore() {
      return window.hostApi.service("presetStore") || null;
    },
    get character() {
      const character = window.hostApi.service("characterSvc");
      return isCharacterApi(character) ? character : null;
    },
    get lorebook() {
      const lorebook = window.hostApi.service("lorebookSvc");
      return isLorebookApi(lorebook) ? lorebook : null;
    },
    get saveFile() {
      return saveFile();
    },
  };
}

function win(): EditorWin {
  return {
    on(type, listener) {
      window.addEventListener(type, listener);
    },
    fetch(input, init) {
      return window.fetch(input, init);
    },
    objectUrl(blob) {
      return URL.createObjectURL(blob);
    },
    revokeUrl(url) {
      URL.revokeObjectURL(url);
    },
  };
}

/**
 * Build the dependency object. This is the only place in the prompt-editor slice that reads a
 * `window.<name>` service, `localStorage` or the document root.
 * @returns The resolved dependencies for `initPromptEditor`.
 */
export function resolvePromptEditorDeps(): PromptEditorDeps {
  return { dom: dom(), storage: storage(), ui: ui(), clipboard: clipboard(), services: services(), win: win() };
}
