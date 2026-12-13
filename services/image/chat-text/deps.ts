/**
 * The chat-image slice's dependency surface: the five localStorage keys, the two sibling image
 * services, the slot registry / card shell pair that mounts the settings card, and the document.
 *
 * Why this file exists: `tooling/l0/wiring/chat-image-text.js` (324 lines) owned the settings
 * storage, the photo bubble, the settings card and the call into the image module, reading
 * `localStorage`, `characterSvc`, `chatImageSvc`, `fishbowlSvc`, `multiSvc`, `slotRegistry`,
 * `cardShell`, `FileReader` and `document` wherever it needed one. Those behaviours are typed
 * factories under this directory now; this resolver is the only reader.
 *
 * The red line from the original stands: this slice never touches the image side's own files and
 * never edits the core persona prompt — the capability text is appended as a separate segment.
 * @module services/image/chat-text/deps
 */

/** One card/toolbar element: `HTMLElement` plus the control members the settings card reads. */
export interface ChatTextEl extends HTMLElement {
  value?: string;
  checked?: boolean;
  files?: FileList | null;
}

/** The card-shell factory the settings card mounts through (`slotRegistry.declareCard`). */
export interface CardShellPort {
  createCardShell(spec: Record<string, unknown>): { card: ChatTextEl };
}

/** The slot registry half: `declareCard` owns the mount, the inner card owns the ids. */
export interface SlotRegistryPort {
  declareCard(spec: {
    id: string;
    slotId: string;
    build(slot: ChatTextEl): ChatTextEl;
  }): void;
}

/** The image service half (`window.chatImageSvc`), all three members optional in a page build. */
export interface ChatImagePort {
  getBaseImage?(input: { characterId: string }): unknown;
  setBaseImage?(input: { characterId: string; imageUrl: unknown }): unknown;
  sendPhoto?(input: { characterId: string; scenePrompt: unknown; baseImageUrl: unknown; kind: string }): unknown;
}

/** A parsed send result. */
export interface PhotoResult {
  imageUrl?: string;
  taskId?: string;
}

/** The whole slice's platform surface. */
export interface ChatTextDeps {
  readonly doc: Document;
  byId(id: string): ChatTextEl | null;
  /** Document-scoped selector (the manual-photo anchor row). */
  qAll(selector: string): ChatTextEl[];
  /** One of the five keys this slice owns: raw read / raw write. */
  storageGet(key: string): string | null;
  storageSet(key: string, value: string): void;
  /** The active character card, read per call (`characterSvc.getActiveCard`). */
  activeCard(): unknown;
  /** The image service, resolved per call; null when the image module is absent. */
  chatImage(): ChatImagePort | null;
  /** `fishbowlSvc.getMode()` — a debate in progress needs no cooldown. */
  fishbowlMode(): string;
  /** `multiSvc.isMulti()` — group orchestration in progress needs no cooldown. */
  sceneIsMulti(): boolean;
  /** The slot registry + card shell that mount the settings card. */
  slotRegistry(): SlotRegistryPort | null;
  cardShell(): CardShellPort | null;
  readyState(): string;
  onWin(type: string, listener: () => void): void;
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(handle: number): void;
  /** `window.open(url, "_blank")` for the zoom-in click. */
  openUrl(url: string): void;
  /** `new FileReader()`; null when the platform has none (every caller guards). */
  fileReader(): FileReader | null;
  /** `characterSvc.decorateAiRow(row, card)`; failure is contained, as before. */
  decorateAiRow(row: ChatTextEl, card: unknown): void;
  /** Catalog lookup for the bubble's four fixed sentences. */
  t(key: string, params?: Record<string, unknown>): string;
}

/** A handle is an element when it is a non-null object; the vm harnesses build plain objects. */
function isEl(value: unknown): value is ChatTextEl {
  return !!value && typeof value === "object";
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function chatTextElOf(value: unknown): ChatTextEl | null {
  return isEl(value) ? value : null;
}

/** A record read for the loose facades. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read one global without breaking boot when the page lacks it. */
function safeRead(read: () => unknown): unknown {
  try {
    return read();
  } catch (e) {
    return undefined;
  }
}

/** The image service, narrowed to the three members this slice calls. */
function imagePortOf(value: unknown): ChatImagePort | null {
  return isRecord(value) ? value : null;
}

/**
 * Resolve the slice's dependency object from the browser globals.
 * @returns The dependency object `createChatImageText` builds the product with.
 */
export function resolveChatTextDeps(): ChatTextDeps {
  return {
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api = window.hostApi && window.hostApi.get ? window.hostApi.get("i18n") : null;
        return api && typeof api.t === "function" ? String(api.t(key, params)) : key;
      } catch (e) {
        return key;
      }
    },
    get doc() {
      return window.document;
    },
    byId(id: string) {
      try {
        return chatTextElOf(window.document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    qAll(selector: string) {
      const out: ChatTextEl[] = [];
      try {
        const nodes = window.document.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = chatTextElOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) {
        return [];
      }
      return out;
    },
    storageGet(key: string) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    storageSet(key: string, value: string) {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) {
        // private mode: the setting simply does not persist
      }
    },
    activeCard() {
      return safeRead(() => {
        const svc = window.hostApi.service("characterSvc");
        return svc && typeof svc.getActiveCard === "function" ? svc.getActiveCard() : null;
      });
    },
    chatImage() {
      return imagePortOf(safeRead(() => window.hostApi.service("chatImageSvc")));
    },
    fishbowlMode() {
      const svc = safeRead(() => window.hostApi.service("fishbowlSvc"));
      if (!isRecord(svc) || typeof svc.getMode !== "function") return "";
      try {
        return String(svc.getMode() || "");
      } catch (e) {
        return "";
      }
    },
    sceneIsMulti() {
      const svc = safeRead(() => window.hostApi.service("multiSvc"));
      if (!isRecord(svc) || typeof svc.isMulti !== "function") return false;
      try {
        return !!svc.isMulti();
      } catch (e) {
        return false;
      }
    },
    slotRegistry() {
      const raw = safeRead(() => window.hostApi.service("slotRegistry"));
      if (!isRecord(raw) || typeof raw.declareCard !== "function") return null;
      const declare = raw.declareCard;
      return {
        declareCard(spec) {
          declare.call(raw, spec);
        },
      };
    },
    cardShell() {
      const raw = safeRead(() => window.hostApi.service("cardShell"));
      if (!isRecord(raw) || typeof raw.createCardShell !== "function") return null;
      const create = raw.createCardShell;
      return {
        createCardShell(spec) {
          return create.call(raw, spec);
        },
      };
    },
    readyState() {
      return window.document.readyState;
    },
    onWin(type: string, listener: () => void) {
      window.addEventListener(type, listener);
    },
    now() {
      return Date.now();
    },
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    clearTimeout(handle: number) {
      window.clearTimeout(handle);
    },
    openUrl(url: string) {
      window.open(url, "_blank");
    },
    fileReader() {
      try {
        return new FileReader();
      } catch (e) {
        return null;
      }
    },
    decorateAiRow(row: ChatTextEl, card: unknown) {
      try {
        const svc: unknown = window.hostApi.service("characterSvc");
        if (!svc || typeof svc !== "object" || !("decorateAiRow" in svc)) return;
        const fn = svc.decorateAiRow;
        if (typeof fn === "function") fn.call(svc, row, card);
      } catch (e) { swallow("image.chat-text.deps", e); }
    },
  };
}
