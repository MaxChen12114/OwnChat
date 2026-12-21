/**
 * The first-run wizard's dependency surface: the shell's KV namespace, the host probe, the four
 * services the dialog calls and the one function allowed to read a page global.
 *
 * Why this file exists: `tooling/l0/wiring/oobe.js` used to be one 730-line classic script that
 * reached `g.storageSvc`, `g.hostSvc`, `g.tauriSvc`, `g.authSvc`, `g.themeSvc`, `g.providersSvc`
 * and `g.__i18n` wherever a step needed one. The engine (services/platform/oobe.ts) owns the
 * decisions; the dialog under this directory owns the DOM; this resolver is the only place the page
 * globals are named, so a new dependency cannot sneak in silently.
 *
 * Three choices are load-bearing:
 *  - **every service port is a getter.** The old file read `g.storageSvc`, `g.hostSvc`, `g.tauriSvc`,
 *    `g.authSvc`, `g.themeSvc`, `g.providersSvc` and `g.__i18n` at the point of use; boot rows may
 *    mount after this resolver runs, so a snapshot taken here would freeze `undefined` for the whole
 *    session. Each getter resolves through `hostApi` on every read (the late-binding pattern from
 *    services/data/character/deps.ts) and `initOobe` keeps the old web/shell gate.
 *  - **the host KV is resolved with the old try/catch.** A shell whose storage namespace refuses to
 *    open still gets a wizard whose KV-only facts read as "not set", instead of a crashed boot; it is
 *    opened lazily so the web path never calls `namespaces("host")`.
 *  - **the i18n port is narrowed from `unknown`.** The runtime global exposes `lang` as a getter,
 *    while `I18nApi` types it as a method; the dialog reads the property, so the port declares the
 *    property and the resolver checks `t`/`tCopy` are callable.
 * @module services/platform/oobe/deps
 */

/** One KV namespace as the wizard reads it (the storage port's shape, trimmed to four members). */
export interface OobeKvPort {
  get(key: string): string | null;
  set(key: string, value: string): void;
  flush?(): Promise<unknown> | unknown;
}

/** `window.storageSvc` slice: one namespace per domain name. */
export interface OobeStoragePort {
  namespaces(name: string): OobeKvPort;
}

/** `window.hostSvc` slice: the base, the pre-router fetch and the refresh after unlock. */
export interface OobeHostPort {
  base(): string;
  rawFetch(url: string, init?: Record<string, unknown>): Promise<{ status: number; text(): Promise<string> }>;
  refresh(): Promise<unknown>;
}

/** `window.tauriSvc` slice: shell presence and the admin-password command. */
export interface OobeTauriPort {
  available?(): unknown;
  invoke?(command: string, args?: Record<string, unknown>): Promise<unknown>;
}

/** `window.authSvc` slice: the access token the password step writes. */
export interface OobeAuthPort {
  getToken?(): unknown;
  setToken?(token: string): void;
}

/** `window.themeSvc` slice: the welcome page's theme picker. */
export interface OobeThemePort {
  get?(): { style?: unknown } | null;
  set?(patch: { style?: string }): unknown;
}

/** `window.providersSvc` slice: the model-key step creates and activates one custom channel. */
export interface OobeProvidersPort {
  newCustom?(input: Record<string, unknown>): string;
  setActive?(key: string): void;
  setSelectedModel?(key: string, model: string): void;
}

/** The i18n product slice: catalog copy plus the language switch (`lang` is a runtime getter). */
export interface OobeI18nPort {
  t?(key: unknown, params?: Record<string, unknown>): string;
  tCopy?(copy: unknown): string;
  whenReady?(fn: () => void): void;
  readonly lang?: unknown;
  setLang?(lang: string): unknown;
}

/** Everything the wizard reads off the page in one object. */
export interface OobeDeps {
  /** `storageSvc`; null means a web build (the wizard never opens). */
  readonly storage: OobeStoragePort | null;
  /** `hostSvc`; null means there is no local host to configure. */
  readonly host: OobeHostPort | null;
  /** The `host` namespace, opened once with the legacy try/catch. */
  readonly hostKv: OobeKvPort | null;
  readonly tauri: OobeTauriPort | null;
  readonly auth: OobeAuthPort | null;
  readonly theme: OobeThemePort | null;
  readonly providers: OobeProvidersPort | null;
  readonly i18n: OobeI18nPort | null;
  /** Desktop shell only; the wizard is the local host's setup, not a web login. */
  readonly shell: boolean;
  /** Swallowing localStorage (the two legacy legacy values keep their homes). */
  readonly localStorage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
  readonly win: {
    on(type: string, listener: (event: Event) => void): void;
  };
}

/** A page global that is an object can carry the optional methods each port probes. */
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isTauri(value: unknown): value is OobeTauriPort {
  return isObject(value);
}

function isAuth(value: unknown): value is OobeAuthPort {
  return isObject(value);
}

function isTheme(value: unknown): value is OobeThemePort {
  return isObject(value);
}

function isProviders(value: unknown): value is OobeProvidersPort {
  return isObject(value);
}

function isI18n(value: unknown): value is OobeI18nPort {
  if (!isObject(value)) return false;
  if (!("t" in value) || typeof value.t !== "function") return false;
  if (!("tCopy" in value) || typeof value.tCopy !== "function") return false;
  return true;
}

/** The old shell probe, verbatim: only a callable `available()` that answers truthy counts. */
function shellOf(): boolean {
  const value: unknown = window.hostApi.service("tauriSvc");
  try {
    return !!(value && isObject(value) && "available" in value && typeof value.available === "function" && value.available());
  } catch (e) {
    return false;
  }
}

/** The host namespace product; resolved per read so a late boot row is seen. */
function storageOf(): OobeStoragePort | null {
  return window.hostApi.service("storageSvc") || null;
}

function hostOf(): OobeHostPort | null {
  return window.hostApi.service("hostSvc") || null;
}

function tauriOf(): OobeTauriPort | null {
  const value: unknown = window.hostApi.service("tauriSvc");
  return isTauri(value) ? value : null;
}

function authOf(): OobeAuthPort | null {
  const value: unknown = window.hostApi.service("authSvc");
  return isAuth(value) ? value : null;
}

function themeOf(): OobeThemePort | null {
  const value: unknown = window.hostApi.service("themeSvc");
  return isTheme(value) ? value : null;
}

function providersOf(): OobeProvidersPort | null {
  const value: unknown = window.hostApi.service("providersSvc");
  return isProviders(value) ? value : null;
}

/** The i18n product, resolved through hostApi on every read (a bare sandbox reads as absent). */
function i18nOf(): OobeI18nPort | null {
  const hostApi: unknown = window.hostApi;
  const value: unknown = hostApi && isObject(hostApi) && typeof hostApi.get === "function" ? hostApi.get("i18n") : null;
  return isI18n(value) ? value : null;
}

/**
 * Resolve the wizard's dependency object from the page globals.
 * @returns The object `initOobe` gates on and hands to the dialog; service fields are getters so
 * reads stay late-bound exactly like the old direct global reads.
 */
export function resolveOobeDeps(): OobeDeps {
  // Opened lazily: the old file returned at the shell gate before `namespaces("host")` on the web,
  // so a web build never created a host namespace. The cache follows the current storage object.
  let opened: OobeKvPort | null | undefined = undefined;
  let openedFor: OobeStoragePort | null = null;
  return {
    get storage() {
      return storageOf();
    },
    get host() {
      return hostOf();
    },
    get hostKv() {
      const storage = storageOf();
      if (opened === undefined || openedFor !== storage) {
        openedFor = storage;
        opened = null;
        if (storage) {
          try {
            opened = storage.namespaces("host");
          } catch (e) {
            opened = null;
          }
        }
      }
      return opened;
    },
    get tauri() {
      return tauriOf();
    },
    get auth() {
      return authOf();
    },
    get theme() {
      return themeOf();
    },
    get providers() {
      return providersOf();
    },
    get i18n() {
      return i18nOf();
    },
    get shell() {
      return shellOf();
    },
    localStorage: {
      getItem: function (key: string) {
        try {
          return window.localStorage.getItem(key);
        } catch (e) {
          return null;
        }
      },
      setItem: function (key: string, value: string) {
        try {
          window.localStorage.setItem(key, value);
        } catch (e) {
          /* private mode */
        }
      },
    },
    win: {
      on: function (type: string, listener: (event: Event) => void) {
        try {
          window.addEventListener(type, listener);
        } catch (e) {
          /* a detached document only loses the tray entry */
        }
      },
    },
  };
}
