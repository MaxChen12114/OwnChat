/**
 * The character slice's dependency surface: every page service the card data layer and the card
 * panel touch, plus the one function in this slice allowed to read a page global.
 *
 * Why this file exists: both halves used to be one 734-line classic script in
 * `tooling/l0/wiring/character.js`. The data layer reached `window.dbSvc` and five sibling services
 * wherever a hook fired; the panel reached `window.chatImageSvc`, `window.multiSvc`,
 * `window.feedbackSvc` and the avatar map wherever a button was clicked. Nothing named a dependency.
 * The factories under this directory receive one {@link CharacterDeps} object;
 * {@link resolveCharacterDeps} — called by `tooling/l0/wiring/character.js`, the adapter — is the
 * seam.
 *
 * Two choices are load-bearing:
 *  - **getters.** `dbSvc` may switch adapters under the facade, and scene / lorebook / char-memory /
 *    image services mount after this product. A value snapshot taken at load would freeze
 *    `undefined` into the panel; a getter keeps the old "look it up when the hook fires" semantics.
 *  - **the storage port swallows.** Cards, relation/emotion text and the developer flag all live in
 *    localStorage; private mode and quota failures degrade to "" as they always did, so the port —
 *    not every call site — owns the try/catch.
 * @module services/data/character/deps
 */
import type { KvStorage } from "../character";

/** The one statement surface the SQL card store needs (`window.dbSvc`'s exec subset). */
export interface CardDbPort {
  exec(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Multi-character scene slice the card hooks forward to; every member optional at the call site. */
export interface MultiPort {
  isMulti?(): unknown;
  getSceneCards?(): unknown[];
  getSceneIds?(): unknown[];
  addToScene?(id: string): void;
  removeFromScene?(id: string): void;
}

/** Per-card memory namespace: the delete cascade calls `removeCard`. */
export interface CharMemoryPort {
  removeCard?(id: string): Promise<unknown> | unknown;
}

/** Lorebook slice: the unbind hook reads every entry and re-saves the bound ones as global. */
export interface LorebookPort {
  getAll?(): unknown[];
  saveEntry?(entry: unknown): unknown;
}

/** Chat-image slice: the editor's base-picture row (get / set / clear). */
export interface ChatImagePort {
  getBaseImage?(request: { characterId: string }): Promise<string | null> | string | null;
  setBaseImage?(request: { characterId: string; imageUrl: unknown }): Promise<unknown> | unknown;
  clearBaseImage?(request: { characterId: string }): Promise<unknown> | unknown;
}

/** The avatar map `hostApi.provide("avatar", …)` publishes. */
export interface AvatarPort {
  get(id: unknown): string | null;
}

/** The themed confirm dialog the delete button asks; falls back to the native one. */
export interface ConfirmPort {
  confirm?(options: unknown): Promise<boolean>;
}

/**
 * Role-play model binding, the card side. The owner's ruling (2026-12-06): in role-play the model
 * rides the character card — Xiao Hong uses her model in every scene — and this is a side map
 * (`cfw_char_models_v1`), not a card field, because the card format is the Tavern standard and a
 * private field would break import/export with other apps.
 *
 * Declared narrow on purpose: the editor only reads one binding and writes one binding.
 */
export interface CharModelPort {
  readCharModel(characterId: unknown): string;
  writeCharModel(characterId: unknown, model: unknown): string;
}

/**
 * The model pool the top bar published, ids only. A getter on the deps object so the editor sees
 * whatever the latest build produced; empty before the first build just means the inherit row.
 */
export interface CharModelPoolPort {
  readonly ids: readonly string[];
}

/** Dialog options carried by the delete confirmation (same literal the panel always passed). */
export interface ConfirmOptions {
  title: string;
  message: string;
  okText: string;
  danger: boolean;
}

/** Everything the character slice reads off the page in one object. */
export interface CharacterDeps {
  readonly services: {
    readonly db: CardDbPort | null;
    readonly multi: MultiPort | null;
    readonly charMemory: CharMemoryPort | null;
    readonly lorebook: LorebookPort | null;
    readonly chatImage: ChatImagePort | null;
    readonly chatImageText: ChatImagePort | null;
    readonly avatar: AvatarPort | null;
    readonly feedback: ConfirmPort | null;
    /** Role-play model side map; null when the settings module has not loaded. */
    readonly agentTools: CharModelPort | null;
    /** The published model pool; null before the top bar's first build. */
    readonly modelPool: CharModelPoolPort | null;
  };
  /** Swallowing localStorage port (dev flag, relation/emotion text, the legacy avatar map). */
  readonly storage: KvStorage;
  readonly win: {
    /** Dispatch a `CustomEvent`; a listener throwing must not break the caller. */
    dispatch(type: string, detail?: unknown): void;
    /** One page-level subscription (the `avatar:changed` repaint hook). */
    on(type: string, listener: (event: Event) => void): void;
  };
  readonly ui: {
    /** The native alert the editor's validation and failure paths use. */
    alert(message: string): void;
    /** `feedbackSvc.confirm` when present, the native confirm otherwise. */
    confirm(options: ConfirmOptions): Promise<boolean>;
  };
}

/** A page global that answers `exec()` is the DB facade; nothing else is called on it. */
function isCardDb(value: unknown): value is CardDbPort {
  if (value === null || typeof value !== "object") return false;
  if (!("exec" in value)) return false;
  return typeof value.exec === "function";
}

/** The image services are probed per method by the panel; a partial object is still usable. */
function isChatImage(value: unknown): value is ChatImagePort {
  return value !== null && typeof value === "object";
}

/** The avatar map must answer `get()`; a partially mounted provider is treated as absent. */
function isAvatar(value: unknown): value is AvatarPort {
  if (value === null || typeof value !== "object") return false;
  if (!("get" in value)) return false;
  return typeof value.get === "function";
}

/** The scene facade is probed per method (`M.isMulti && M.isMulti()`), so only the object matters. */
function isMulti(value: unknown): value is MultiPort {
  return value !== null && typeof value === "object";
}

/** The lorebook facade is probed per method as well. */
function isLorebook(value: unknown): value is LorebookPort {
  return value !== null && typeof value === "object";
}

/** `__charMemory` is the char-memory product; only `removeCard` is called here. */
function isCharMemory(value: unknown): value is CharMemoryPort {
  return value !== null && typeof value === "object";
}

/**
 * The role-play model map must answer both calls the editor makes. A half-mounted settings
 * instance (one method missing) is treated as absent, so the picker degrades to read-only.
 */
function isCharModel(value: unknown): value is CharModelPort {
  if (value === null || typeof value !== "object") return false;
  if (!("readCharModel" in value) || !("writeCharModel" in value)) return false;
  return typeof value.readCharModel === "function" && typeof value.writeCharModel === "function";
}

/** feedbackSvc is probed for `confirm`; missing means the native dialog. */
function isFeedback(value: unknown): value is ConfirmPort {
  return value !== null && typeof value === "object";
}

/**
 * Resolve the character dependency object from the page globals.
 * @returns The dependency object `initCharacter` hands to the data and panel factories.
 */
export function resolveCharacterDeps(): CharacterDeps {
  const storage: KvStorage = {
    getItem: function (key: string) {
      try {
        return localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    setItem: function (key: string, value: string) {
      try {
        localStorage.setItem(key, value);
      } catch (e) {
        /* quota / private mode */
      }
    },
    removeItem: function (key: string) {
      try {
        localStorage.removeItem(key);
      } catch (e) {
        /* same */
      }
    },
  };

  const deps: CharacterDeps = {
    services: {
      get db() {
        const value: unknown = window.hostApi.service("dbSvc");
        return isCardDb(value) ? value : null;
      },
      get multi() {
        const value: unknown = window.hostApi.service("multiSvc");
        return isMulti(value) ? value : null;
      },
      get charMemory() {
        const value: unknown = window.hostApi.get("charMemory");
        return isCharMemory(value) ? value : null;
      },
      get lorebook() {
        const value: unknown = window.hostApi.service("lorebookSvc");
        return isLorebook(value) ? value : null;
      },
      get chatImage() {
        const value: unknown = window.hostApi.service("chatImageSvc");
        return isChatImage(value) ? value : null;
      },
      get chatImageText() {
        const value: unknown = window.hostApi.service("chatImageTextSvc");
        return isChatImage(value) ? value : null;
      },
      get avatar() {
        const value: unknown = window.hostApi.get("avatar");
        return isAvatar(value) ? value : null;
      },
      get feedback() {
        const value: unknown = window.hostApi.service("feedbackSvc");
        return isFeedback(value) ? value : null;
      },
      // Role-play model side map. Getter, not a snapshot: Settings → Agent publishes it after this
      // product, and a value taken at load would freeze null into the editor for the whole session.
      get agentTools() {
        const value: unknown = window.hostApi.service("settingsAgentTools");
        return isCharModel(value) ? value : null;
      },
      get modelPool() {
        const held: unknown = window.hostApi.get("modelPool");
        if (held === null || typeof held !== "object") return null;
        const rec = Object.fromEntries(Object.entries(held));
        const raw = rec.ids;
        const ids = Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
        return { ids: ids };
      },
    },
    storage: storage,
    win: {
      dispatch: function (type: string, detail?: unknown) {
        try {
          if (detail === undefined) window.dispatchEvent(new CustomEvent(type));
          else window.dispatchEvent(new CustomEvent(type, { detail: detail }));
        } catch (e) {
          /* a detached document only loses the notification */
        }
      },
      on: function (type: string, listener: (event: Event) => void) {
        window.addEventListener(type, listener);
      },
    },
    ui: {
      alert: function (message: string) {
        window.alert(message);
      },
      confirm: function (options: ConfirmOptions) {
        const feedback = deps.services.feedback;
        if (feedback && feedback.confirm) {
          return feedback.confirm({
            title: options.title,
            message: options.message,
            okText: options.okText,
            danger: options.danger,
          });
        }
        return Promise.resolve(window.confirm(String(options.message)));
      },
    },
  };
  return deps;
}
