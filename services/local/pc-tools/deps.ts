/**
 * The remote-desk slice's explicit dependency surface: the one file allowed to read `localStorage`,
 * `fetch`, `AbortController`, `Blob`/`URL`/`FileReader`, `tauriSvc.invokeOrNull`, `attachSvc` and the
 * four `hostApi` image contracts.
 *
 * Why this file exists: `tooling/l0/wiring/pc-tools.js` used to own the gate storage, both transports,
 * both timeout layers and the image hooks in one IIFE, reading each platform object where it was
 * called. The tool texts already live in services/local/pc-tools.ts; the rest is the typed factory set
 * one directory down (gate / transport / image / product), and
 * `test/pc-tools-deps-gate.test.mjs` keeps this resolver the only reader.
 *
 * Shell detection is a *method*, never a snapshot: the shell injects late on some hosts, and the old
 * wiring re-ran the probe per call for exactly that reason.
 * @module services/local/pc-tools/deps
 */

/** localStorage behind the gate; every read/write keeps the old per-call try/catch. */
export interface PcToolsStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** The shell's `http_request` reply: status, content type, base64 body and raw headers. */
export interface PcTauriReply {
  body_base64?: string;
  status?: number;
  content_type?: string;
  headers?: Record<string, string>;
}

/** One shell `http_request` invocation. */
export interface PcShellHttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** The slice of `Response` the two call paths read. */
export interface PcHttpResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
  blob(): Promise<Blob>;
  readonly headers: { get(name: string): string | null };
}

/** The `fetch` init this slice builds (no `redirect`, no credentials). */
export interface PcFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/** The attachment store's one member (`putBlob`); absent in harnesses without a store. */
export interface PcAttachPort {
  putBlob?(id: string, blob: unknown): Promise<unknown>;
}

export interface PcToolsDeps {
  readonly storage: PcToolsStorage;
  /** Whether the shell exposes a working invoker right now. */
  hasInvoke(): boolean;
  /** One `http_request` through the shell; rejects with the shell's error. */
  invokeHttp(init: PcShellHttpRequest): Promise<PcTauriReply>;
  /** The PC bridge default origin (`endpointsSvc` → pcBridge); the direct transport prefixes `/pc`. */
  bridgeBase(): string;
  fetch(url: string, init: PcFetchInit): Promise<PcHttpResponse>;
  /** A fresh abort controller per call; throws like `new AbortController()` when unavailable. */
  newAbortController(): AbortController;
  atob(value: string): string;
  /** UTF-8 decode of a shell reply body. */
  decode(bytes: Uint8Array): string;
  makeBlob(parts: Uint8Array[], opts: { type: string }): Blob;
  /** A blob URL; throws like `URL.createObjectURL` when handed a non-Blob. */
  createObjectURL(blob: unknown): string;
  revokeObjectURL(url: string): void;
  /** FileReader -> data URL; resolves "" on any failure, like the old helper. */
  readAsDataUrl(blob: unknown): Promise<string>;
  attach(): PcAttachPort | null;
  /** `hostApi.get("agentVisionOn")` — the process-wide vision flag. */
  hostVisionOn(): unknown;
  /** `hostApi.get("pcAppendImage")` — append a stored image to the live conversation. */
  hostAppendImage(): unknown;
  /** `hostApi.get("agentImageBubble")` — show a throwaway bubble. */
  hostBubble(): unknown;
  /** `hostApi.get("agentPushImage")` — hand the image to the model for the next turn. */
  hostPushImage(): unknown;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number | null): void;
  now(): number;
  rand(): number;
  /** `HH:MM:SS` for the screenshot name (the old `toLocaleTimeString` call). */
  clockLabel(): string;
}

/**
 * A record value; used to read facades without an assertion.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The shell facade, or undefined on the web; a hostile getter reads as absent. */
function shellOf(): Window["tauriSvc"] {
  try {
    return window.hostApi.service("tauriSvc");
  } catch (e) {
    return undefined;
  }
}

/**
 * Resolve the remote-desk dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the pc-tools product factory.
 */
export function resolvePcToolsDeps(): PcToolsDeps {
  const storage: PcToolsStorage = {
    get(key: string): string | null {
      try {
        return window.localStorage.getItem(key);
      } catch (error) {
        return null;
      }
    },
    set(key: string, value: string): void {
      try {
        window.localStorage.setItem(key, value);
      } catch (error) {
        /* storage denied: the switch stays as it was */
      }
    },
    remove(key: string): void {
      try {
        window.localStorage.removeItem(key);
      } catch (error) {
        /* storage denied: the token stays as it was */
      }
    },
  };

  return {
    storage: storage,
    hasInvoke(): boolean {
      try {
        const shell = shellOf();
        if (!shell || typeof shell.invokeOrNull !== "function") return false;
        return !!shell.invokeOrNull();
      } catch (error) {
        return false;
      }
    },
    invokeHttp(init: PcShellHttpRequest): Promise<PcTauriReply> {
      const shell = shellOf();
      const invoke = shell && typeof shell.invokeOrNull === "function" ? shell.invokeOrNull() : null;
      if (!invoke) return Promise.reject(new Error("Tauri 环境不可用"));
      // Reflect, not a cast: `invokeOrNull()` answers `Promise<unknown>` and this boundary is where
      // the reply shape is asserted (same posture as services/media/tts/deps.ts).
      return Promise.resolve(Reflect.apply(invoke, shell, ["http_request", init]));
    },
    bridgeBase(): string {
      // Fail closed with a named wiring error: a missing endpoints product would otherwise send the
      // direct path to a relative `/pc/...` URL and surface as an unrelated network failure.
      const endpoints = window.hostApi.service("endpointsSvc");
      if (!endpoints) throw new Error("pc-tools: endpointsSvc is not mounted");
      return endpoints.defaultBase("pcBridge");
    },
    fetch(url: string, init: PcFetchInit): Promise<PcHttpResponse> {
      return window.fetch(url, init);
    },
    newAbortController(): AbortController {
      return new AbortController();
    },
    atob(value: string): string {
      return window.atob(value);
    },
    decode(bytes: Uint8Array): string {
      return new TextDecoder("utf-8").decode(bytes);
    },
    makeBlob(parts: Uint8Array[], opts: { type: string }): Blob {
      // Copy each view into a fresh ArrayBuffer-backed Uint8Array: `BlobPart` is a BufferSource,
      // and a view over a SharedArrayBuffer is not one. The bytes are identical.
      const chunks: BlobPart[] = [];
      for (let i = 0; i < parts.length; i++) chunks.push(new Uint8Array(parts[i]));
      return new Blob(chunks, opts);
    },
    createObjectURL(blob: unknown): string {
      // Reflect: the platform keeps its own validation (a fake URL object in a harness is valid),
      // exactly like the old direct call — this file must not add a second, stricter check.
      return Reflect.apply(URL.createObjectURL, URL, [blob]);
    },
    revokeObjectURL(url: string): void {
      URL.revokeObjectURL(url);
    },
    readAsDataUrl(blob: unknown): Promise<string> {
      return new Promise(function (resolve) {
        try {
          const reader = new FileReader();
          reader.onload = function () {
            resolve(String(reader.result || ""));
          };
          reader.onerror = function () {
            resolve("");
          };
          // Reflect for the same reason as createObjectURL: the FileReader (or its test double)
          // owns the validation, and a non-Blob must fail into the catch, not be pre-screened.
          Reflect.apply(reader.readAsDataURL, reader, [blob]);
        } catch (error) {
          resolve("");
        }
      });
    },
    attach(): PcAttachPort | null {
      try {
        const raw: unknown = window.hostApi.service("attachSvc");
        return isRecord(raw) ? raw : null;
      } catch (error) {
        return null;
      }
    },
    hostVisionOn(): unknown {
      const api = window.hostApi;
      return api ? api.get("agentVisionOn") : undefined;
    },
    hostAppendImage(): unknown {
      const api = window.hostApi;
      return api ? api.get("pcAppendImage") : undefined;
    },
    hostBubble(): unknown {
      const api = window.hostApi;
      return api ? api.get("agentImageBubble") : undefined;
    },
    hostPushImage(): unknown {
      const api = window.hostApi;
      return api ? api.get("agentPushImage") : undefined;
    },
    setTimeout(fn: () => void, ms: number): number {
      return window.setTimeout(fn, ms);
    },
    clearTimeout(id: number | null): void {
      if (id !== null) window.clearTimeout(id);
    },
    now(): number {
      return Date.now();
    },
    rand(): number {
      return Math.random();
    },
    clockLabel(): string {
      return new Date().toLocaleTimeString("zh-CN", { hour12: false });
    },
  };
}
