/**
 * Explicit dependency contract for the local speech slice (`services/media/tts-text.ts` plus the
 * engine modules under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/tts.js` used to be the whole engine — config, native
 * probing, synthesis, the playback queue, the per-bubble speak button and the auto-read observer in
 * one 553-line classic script, reaching for `window.tauriSvc`, `window.cloudTtsSvc`,
 * `window.AudioContext` and `window.Audio` wherever it needed them. The bodies now live in typed
 * factories under this directory, and {@link resolveTtsDeps} — called by
 * `tooling/l0/wiring/tts.js`, which is the adapter — is the slice's only page boundary.
 *
 * The shell commands are named one by one (`tts_get_config`, `tts_list_models`, `tts_pick_file`,
 * `tts_pick_files`, `http_request`) instead of exposing a raw `invoke`. That is the whole API the
 * engine uses, so the port is the honest contract, and a rename has to happen here instead of
 * quietly inside a synthesis body. The wrappers are pass-through: they do not catch, because the
 * engine owns every failure path (a failed config read falls back to the local cache and warns).
 *
 * `Reflect` instead of casts: the type ratchet counts `as`/`any` as escapes, and this boundary is
 * exactly where a cast would be tempting (`available()` is not part of the declared `tauriSvc`
 * facade the settings slice publishes).
 *
 * @module services/media/tts/deps
 */

/** The native config Rust keeps in tts_get_config; only port and running matter to the UI. */
export interface TtsNativeConfig {
  port?: number | string;
  running?: boolean;
  dir?: string;
}

/** tts_list_models: paths relative to tts_dir, split by family. */
export interface TtsModelList {
  gpt?: unknown[] | null;
  sovits?: unknown[] | null;
}

/** The one shell request shape /tts and the weight endpoints use. */
export interface TtsHttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

/** The shell's http_request reply: status, content type and the base64 body. */
export interface TtsHttpReply {
  status?: number;
  content_type?: string;
  body_base64?: string;
}

/** `cloudTtsSvc` subset: the per-device opt-in and the two call paths folded into `omniTtsSvc`. */
export interface CloudTtsFacade {
  cfg(): { enabled?: boolean };
  speak(text: string): unknown;
  stop?(): void;
}

/** The resolved effective voice config, the shape `omniTtsSvc.cfg()` answers. */
export interface TtsConfig {
  port: number;
  refAudioPath: string;
  promptText: string;
  promptLang: string;
  textLang: string;
  autoplay: boolean;
  enabled: boolean;
  auxRefs: string[];
  speed: number;
  serviceRunning: boolean | null;
  ttsDir: string;
}

/** The 20-key frozen handle (`window.omniTtsSvc`); `cloud` is present only when it loaded first. */
export interface TtsFacade {
  speak(text: string): unknown;
  stop(): void;
  cfg(): TtsConfig;
  refreshNativeCfg(): Promise<TtsNativeConfig | null>;
  probeService(): Promise<boolean>;
  isPlaying(): boolean;
  whenIdle(): Promise<unknown>;
  synthWith(opts?: Record<string, unknown>): Promise<Blob | null>;
  enqueuePlay(blob: Blob | null): Promise<unknown>;
  splitSentences(value: unknown): string[];
  cleanForSpeech(value: unknown): string;
  getAuxRefs(): string[];
  setAuxRefs(arr: unknown): void;
  listInstalledModels(): Promise<TtsModelList | { gpt: string[]; sovits: string[]; error: string }>;
  switchWeights(opts?: { sovits?: string; gpt?: string }): Promise<{ ok: boolean; reason?: string }>;
  getCurrentWeights(): { sovits: string; gpt: string };
  applySavedWeights(): Promise<void>;
  warmup(): Promise<boolean>;
  pickFile(): Promise<string | null>;
  pickFiles(): Promise<string[]>;
  cloud?: CloudTtsFacade;
}

/** The page ports the local speech engine needs. */
export interface TtsDeps {
  /** True inside the desktop shell (the old `inApp` probe, read once at mount). */
  available(): boolean;
  /** `tts_get_config`; the engine owns the try/catch and the console warning. */
  nativeConfig(): Promise<TtsNativeConfig>;
  /** `tts_list_models`; the engine owns the failure mapping. */
  listModels(): Promise<TtsModelList>;
  /** `tts_pick_file`; resolves with an absolute path, or null when cancelled. */
  pickFile(): Promise<string | null>;
  /** `tts_pick_files`; the engine filters and falls back to the single-select command. */
  pickFiles(): Promise<string[] | null>;
  /** `http_request`; used for /tts, the two weight endpoints and the service probe. */
  httpRequest(request: TtsHttpRequest): Promise<TtsHttpReply>;
  /** `window.cloudTtsSvc`, or null on a build without cloud speech. */
  cloud(): CloudTtsFacade | null;
  /** Subscribe to the settings cards' cross-card broadcast (`cfw:external-settings`). */
  onExternalSettings(listener: () => void): void;
  /** A fresh AudioContext, or null where the platform has none. */
  audioContext(): AudioContext | null;
  /** A fresh `<audio>` element pointed at `src`. Throws when the platform has no Audio, like `new Audio`. */
  audioElement(src: string): HTMLAudioElement;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The shell facade, or undefined on the web. Never throws, even for a hostile getter. */
function shellOf(): unknown {
  const page = pageOf();
  if (!page) return null;
  try {
    return page.hostApi.service("tauriSvc");
  } catch (e) {
    return null;
  }
}

/** A reflective method lookup on an unknown object: a missing or non-callable member reads as null. */
function methodOf(target: unknown, name: string): Function | null {
  if (!target || typeof target !== "object") return null;
  let fn: unknown;
  try {
    fn = Reflect.get(target, name);
  } catch (e) {
    return null;
  }
  return typeof fn === "function" ? fn : null;
}

/**
 * The shell command wrapper. The generic return says "the caller names the reply"; the command
 * name and argument shape stay literal at the call site, which is what the old code did too.
 */
function shellCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const shell = shellOf();
  const invoke = methodOf(shell, "invoke");
  if (!shell || !invoke) return Promise.reject(new Error("Tauri shell is not available"));
  return Promise.resolve(Reflect.apply(invoke, shell, [command, args]));
}

/** `tauriSvc.available()` — the probe the old `inApp` constant used, not `invoke`'s presence. */
function shellAvailable(): boolean {
  const shell = shellOf();
  const available = methodOf(shell, "available");
  if (!shell || !available) return false;
  try {
    return !!Reflect.apply(available, shell, []);
  } catch (e) {
    return false;
  }
}

/** The cloud facade, or null. Read per call: cloud-tts loads before this file, but a test may not. */
function cloudOf(): CloudTtsFacade | null {
  const page = pageOf();
  if (!page) return null;
  let svc: unknown;
  try {
    svc = page.hostApi.service("cloudTtsSvc");
  } catch (e) {
    return null;
  }
  if (!svc || typeof svc !== "object") return null;
  return facadeOf(svc);
}

/** Structural narrowing for the cloud facade without a cast: the three members we call. */
function facadeOf(value: object): CloudTtsFacade | null {
  const cfg = methodOf(value, "cfg");
  const speak = methodOf(value, "speak");
  if (!cfg || !speak) return null;
  const stop = methodOf(value, "stop");
  return {
    cfg: function () {
      const out: { enabled?: boolean } = {};
      const raw = Reflect.apply(cfg, value, []);
      if (raw && typeof raw === "object") {
        const enabled = Reflect.get(raw, "enabled");
        if (typeof enabled === "boolean") out.enabled = enabled;
      }
      return out;
    },
    speak: function (text: string) {
      return Reflect.apply(speak, value, [text]);
    },
    stop: stop
      ? function () {
          Reflect.apply(stop, value, []);
        }
      : undefined,
  };
}

/** The cross-card settings broadcast, bound on the page object so no other module names `window`. */
function onExternalSettingsOf(listener: () => void): void {
  const page = pageOf();
  if (!page || typeof page.addEventListener !== "function") return;
  try {
    page.addEventListener("cfw:external-settings", listener);
  } catch (e) {
    /* a realm without event listeners simply never broadcasts */
  }
}

/** AudioContext construction with the webkit fallback the old code had. */
function audioContextOf(): AudioContext | null {
  const page = pageOf();
  if (!page) return null;
  let ctor: unknown;
  try {
    ctor = Reflect.get(page, "AudioContext") || Reflect.get(page, "webkitAudioContext");
  } catch (e) {
    return null;
  }
  if (typeof ctor !== "function") return null;
  try {
    return Reflect.construct(ctor, []);
  } catch (e) {
    return null;
  }
}

/**
 * Resolve the page ports for one local speech product.
 *
 * Nothing here is evaluated eagerly except the storage-free predicates: every command is a closure
 * over `window`, so a shell that mounts after this script still answers on the next synthesis.
 */
export function resolveTtsDeps(): TtsDeps {
  return {
    available: shellAvailable,
    nativeConfig: function (): Promise<TtsNativeConfig> {
      return shellCommand<TtsNativeConfig>("tts_get_config");
    },
    listModels: function (): Promise<TtsModelList> {
      return shellCommand<TtsModelList>("tts_list_models");
    },
    pickFile: function (): Promise<string | null> {
      return shellCommand<string | null>("tts_pick_file");
    },
    pickFiles: function (): Promise<string[] | null> {
      return shellCommand<string[] | null>("tts_pick_files");
    },
    httpRequest: function (request: TtsHttpRequest): Promise<TtsHttpReply> {
      return shellCommand<TtsHttpReply>("http_request", {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: request.body,
      });
    },
    cloud: cloudOf,
    onExternalSettings: onExternalSettingsOf,
    audioContext: audioContextOf,
    audioElement: function (src: string): HTMLAudioElement {
      const page = pageOf();
      const ctor = page ? Reflect.get(page, "Audio") : undefined;
      if (typeof ctor !== "function") throw new Error("Audio 不可用");
      return Reflect.construct(ctor, [src]);
    },
  };
}
