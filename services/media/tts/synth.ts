/**
 * Local GPT-SoVITS synthesis: config, native probing, the weight hot-swap and the `/tts` call.
 *
 * The browser cannot reach 127.0.0.1:9880 directly, so every request goes through the desktop
 * shell's `http_request` proxy. The web has neither the port nor the proxy, so the whole engine
 * no-ops there — that gate is `state.inApp`, computed once at mount like the old `inApp` constant.
 *
 * Two behaviours are deliberately not "improved" here, because users rely on them:
 *  - the saved base weights are re-applied once before the first synthesis. After an app or service
 *    restart api_v2 falls back to tts_infer.yaml defaults, and without this the choice looks
 *    forgotten;
 *  - a one-shot warm-up runs before the session's first sentence, because an `is_half:true` base
 *    often produces silence on the first CUDA kernel run. Any response counts as warm.
 *
 * @module services/media/tts/synth
 */
import type { TtsConfig, TtsDeps, TtsModelList, TtsNativeConfig } from "./deps";
import type { TtsState } from "./state";

/** Storage keys the card owns: reference audio, prompt text, auto-read, port, switch, extras. */
const TTS_LS = {
  ref: "cfw_tts_ref_audio_v1",
  prompt: "cfw_tts_prompt_text_v1",
  auto: "cfw_tts_autoplay_v1",
  port: "cfw_tts_port_v1",
  enabled: "cfw_tts_enabled_v1",
  auxRefs: "cfw_tts_aux_refs_v1",
  weightsCur: "cfw_tts_weights_current_v1",
  speed: "cfw_tts_speed_v1",
};

/** Per-call overrides a caller may pass; every field falls back to the stored config. */
export interface TtsSynthOptions {
  text?: unknown;
  refAudioPath?: string;
  promptText?: string;
  speed?: number;
  auxRefs?: string[];
}

/** The two weight paths, relative to tts_dir. */
export interface TtsWeights {
  sovits?: string;
  gpt?: string;
}

/** An Error carrying the API's own status and message, so a preview can show it honestly. */
interface TtsSynthError extends Error {
  status?: number;
  detail?: string;
}

export interface TtsSynth {
  cfg(): TtsConfig;
  refreshNativeCfg(): Promise<TtsNativeConfig | null>;
  probeService(): Promise<boolean>;
  synthWith(opts?: TtsSynthOptions): Promise<Blob | null>;
  synth(sentence: string): Promise<Blob | null>;
  listInstalledModels(): Promise<TtsModelList & { error?: string }>;
  switchWeights(opts?: TtsWeights): Promise<{ ok: boolean; reason?: string }>;
  warmup(): Promise<boolean>;
  ensureSavedWeights(): Promise<void>;
  getAuxRefs(): string[];
  setAuxRefs(arr: unknown): void;
  getCurrentWeights(): { sovits: string; gpt: string };
  pickFile(): Promise<string | null>;
  pickFiles(): Promise<string[]>;
}

/** `String(e && e.message || e)` — the spelling every failure path in this slice uses. */
function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const message = Reflect.get(e, "message");
    if (message) return String(message);
  }
  return String(e);
}

/**
 * Build the synthesis half over resolved page ports and the shared state.
 *
 * @param deps - The shell ports (config, model list, pickers, http_request).
 * @param state - The session state: native config cache and the two hot-swap flags.
 */
export function createTtsSynth(deps: TtsDeps, state: TtsState): TtsSynth {
  function lsGet(k: string, d: string): string {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : v;
    } catch (e) {
      return d;
    }
  }
  function lsSet(k: string, v: string): void {
    try {
      localStorage.setItem(k, v);
    } catch (e) {
      /* quota or private mode: the next save retries */
    }
  }

  // Auxiliary reference audio paths for voice stability: a JSON array in LS, this device only.
  // synthWith feeds them next to the main reference as api_v2's aux_ref_audio_paths.
  function getAuxRefs(): string[] {
    try {
      const a = JSON.parse(lsGet(TTS_LS.auxRefs, "[]"));
      return Array.isArray(a)
        ? a.filter(function (x: unknown) {
            return x && typeof x === "string";
          })
        : [];
    } catch (e) {
      return [];
    }
  }
  function setAuxRefs(arr: unknown): void {
    lsSet(
      TTS_LS.auxRefs,
      JSON.stringify(
        Array.isArray(arr)
          ? arr.filter(function (x: unknown) {
              return x && typeof x === "string";
            })
          : [],
      ),
    );
  }

  // The base weights chosen by "scan and hot-swap": paths relative to tts_dir, {sovits, gpt}.
  // Stored in LS, this device only. Two uses: re-select the dropdown after reopening settings or
  // restarting the app, and hot-swap once before the first synthesis (ensureSavedWeights) — without
  // it the choice looks forgotten, because api_v2 falls back to tts_infer.yaml defaults on restart.
  function getCurrentWeights(): { sovits: string; gpt: string } {
    try {
      const o = JSON.parse(lsGet(TTS_LS.weightsCur, "{}"));
      return o && typeof o === "object"
        ? { sovits: o.sovits || "", gpt: o.gpt || "" }
        : { sovits: "", gpt: "" };
    } catch (e) {
      return { sovits: "", gpt: "" };
    }
  }
  function setCurrentWeights(w: TtsWeights): void {
    try {
      lsSet(TTS_LS.weightsCur, JSON.stringify({ sovits: (w && w.sovits) || "", gpt: (w && w.gpt) || "" }));
    } catch (e) {
      /* an unpersisted choice still applies for this session */
    }
  }

  // Native speech config cache: pulled once from Rust's tts_get_config at startup (and before
  // opening settings or a preview) as the single source of truth. Rust keeps it in the local SQLite
  // settings namespace (tts_dir / tts_port / tts_autostart); only port and running matter here. On
  // the web there is no Tauri, so nativeCfg stays null and the local cache is used as before.
  async function refreshNativeCfg(): Promise<TtsNativeConfig | null> {
    if (!state.inApp) return null;
    try {
      state.nativeCfg = await deps.nativeConfig();
    } catch (e) {
      state.nativeCfg = null;
      console.warn("[TTS] 读取原生配置失败,暂回退本地缓存", e);
    }
    return state.nativeCfg;
  }

  function cfg(): TtsConfig {
    // Port comes from Rust (tts_get_config) as the single source of truth when available; the web,
    // or a config not fetched yet, falls back to the cached default of 9880.
    const nativeCfg = state.nativeCfg;
    const nativePort = nativeCfg ? parseInt(String(nativeCfg.port), 10) : 0;
    return {
      port: nativePort || parseInt(lsGet(TTS_LS.port, "9880"), 10) || 9880,
      refAudioPath: lsGet(TTS_LS.ref, ""),
      promptText: lsGet(TTS_LS.prompt, ""),
      promptLang: "zh",
      textLang: "zh",
      autoplay: lsGet(TTS_LS.auto, "0") === "1",
      enabled: lsGet(TTS_LS.enabled, "1") === "1",
      auxRefs: getAuxRefs(),
      // Speed factor: 1.0 is the model's own pace, below 1 slower, above 1 faster. Anything out of
      // range or malformed returns 1.
      speed: (function () {
        const v = parseFloat(lsGet(TTS_LS.speed, "1"));
        return v >= 0.5 && v <= 2 ? v : 1;
      })(),
      // The next two are native-only; on the web they are null/empty and the UI says so.
      serviceRunning: nativeCfg ? !!nativeCfg.running : null,
      ttsDir: nativeCfg ? nativeCfg.dir || "" : "",
    };
  }

  // Service probe: one HTTP request to the api_v2 port. Any response, even a 404, means it is
  // running; a refused connection or a timeout means it is not. Deliberately not based on "is this
  // the child process we spawned": a user starting 9880 from their own .bat leaves
  // tts_get_config.running false while the port is listening, and this corrects for that.
  async function probeService(): Promise<boolean> {
    if (!state.inApp) return false;
    try {
      await deps.httpRequest({ method: "GET", url: "http://127.0.0.1:" + cfg().port + "/", headers: {} });
      return true;
    } catch (e) {
      return false;
    }
  }

  // One sentence through /tts, returning a playable Blob (null on failure). opts.refAudioPath and
  // opts.promptText fall back to the settings card's default single voice (cfg); per-sentence voice
  // switching just passes a different refAudioPath through this same entry.
  async function synthWith(input?: TtsSynthOptions): Promise<Blob | null> {
    const opts = input || {};
    const c = cfg();
    const text = opts.text == null ? "" : String(opts.text);
    if (!text) return null;
    const refAudioPath = opts.refAudioPath || c.refAudioPath;
    if (!refAudioPath) return null;
    await ensureSavedWeights(); // 重启后首次合成自动热切回上次选的底模(只尝试一次,失败下次再试)
    if (!state.warmedUp) {
      if (await warmup()) state.warmedUp = true;
    } // 本会话首句前先预热一发(没切过权重也兜底),吃掉半精度冷启动哑音
    const payload: Record<string, unknown> = {
      text: text,
      text_lang: c.textLang,
      ref_audio_path: refAudioPath,
      prompt_lang: c.promptLang,
      text_split_method: "cut0",
      media_type: "wav",
      streaming_mode: false,
      speed_factor: opts.speed != null ? opts.speed : c.speed, // 语速:设置面板滑杆控制,情绪库等可逐句覆盖
    };
    const promptText = opts.promptText != null ? opts.promptText : c.promptText;
    if (promptText) payload.prompt_text = promptText;
    // Multi-reference stability: the main ref_audio_path plus any aux_ref_audio_paths; api_v2 blends
    // them, and the result drifts less than a single reference. opts.auxRefs falls back to
    // cfg.auxRefs, and an entry duplicating the main reference is dropped so it is not fed twice.
    const auxRefs = (opts.auxRefs != null ? opts.auxRefs : c.auxRefs) || [];
    if (Array.isArray(auxRefs) && auxRefs.length) {
      const aux = auxRefs.filter(function (p: string) {
        return p && p !== refAudioPath;
      });
      if (aux.length) payload.aux_ref_audio_paths = aux;
    }
    const res = await deps.httpRequest({
      method: "POST",
      url: "http://127.0.0.1:" + c.port + "/tts",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status !== 200 || ("" + (res.content_type || "")).indexOf("audio") < 0) {
      let _detail = "";
      try {
        _detail = atob(res.body_base64 || "");
      } catch (e) {
        /* non-base64 body */
      }
      try {
        console.warn("[TTS] 合成失败", res.status, _detail);
      } catch (e) {
        /* consoles can be replaced */
      }
      // Running but refused: usually the chosen base weights do not match the GPT-SoVITS core.
      // Rethrow with api_v2's own message so callers such as the preview can show it honestly;
      // speak() catches it and does not break the turn.
      const err: TtsSynthError = new Error("api_v2 /tts 返回 " + res.status + (_detail ? ": " + _detail : ""));
      err.status = res.status;
      err.detail = _detail;
      throw err;
    }
    const bin = atob(res.body_base64 || "");
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: res.content_type || "audio/wav" });
  }
  // Default single-voice synthesis: the reference audio from the settings card, i.e. synthWith with
  // no override.
  function synth(sentence: string): Promise<Blob | null> {
    return synthWith({ text: sentence });
  }

  // Scan installed weights the way the WebUI does: call native tts_list_models, which walks
  // GPT_weights*/SoVITS_weights* under the GPT-SoVITS directory and returns paths relative to
  // tts_dir. Desktop only.
  async function listInstalledModels(): Promise<TtsModelList & { error?: string }> {
    if (!state.inApp) return { gpt: [], sovits: [] };
    try {
      return await deps.listModels();
    } catch (e) {
      return { gpt: [], sovits: [], error: errorText(e) };
    }
  }

  // Hot-swap to the given weight paths directly (no model-list write, no "current" bookkeeping),
  // for the scan dropdown's click-to-swap. No tts_infer.yaml edit and no restart: call api_v2's
  // /set_sovits_weights (.pth, version first) then /set_gpt_weights (.ckpt) through the same
  // http_request channel /tts uses.
  async function switchWeights(input?: TtsWeights): Promise<{ ok: boolean; reason?: string }> {
    const opts = input || {};
    if (!state.inApp) return { ok: false, reason: "仅桌面版可切换底模" };
    const sovits = opts.sovits || "",
      gpt = opts.gpt || "";
    if (!sovits && !gpt) return { ok: false, reason: "未提供任何权重路径" };
    const base = "http://127.0.0.1:" + cfg().port;
    async function hit(path: string, wp: string): Promise<boolean> {
      const res = await deps.httpRequest({
        method: "GET",
        url: base + path + "?weights_path=" + encodeURIComponent(wp),
        headers: {},
      });
      if (!res || res.status !== 200) {
        try {
          console.warn("[TTS] 切权重失败", path, res && res.status, atob(res.body_base64 || ""));
        } catch (e) {
          /* a failed log is not a failed swap */
        }
        return false;
      }
      return true;
    }
    try {
      if (sovits && !(await hit("/set_sovits_weights", sovits))) return { ok: false, reason: "SoVITS(.pth) 切换失败 — 检查路径/服务是否在跑" };
      if (gpt && !(await hit("/set_gpt_weights", gpt))) return { ok: false, reason: "GPT(.ckpt) 切换失败 — 检查路径" };
      setCurrentWeights({ sovits: sovits, gpt: gpt }); // 记住选择:重开面板回显 + 重启后自动切回这套
      state.savedWeightsApplied = true; // 本会话已应用,ensureSavedWeights 不再覆盖
      state.warmedUp = false; // 换了底模 → 旧热度作废,立刻按新底模重新预热
      if (await warmup()) state.warmedUp = true; // 冷启动预热:吃掉切完权重的第一发哑音,试听/朗读首句即有声
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: errorText(e) };
    }
  }

  // Cold-start warm-up, which cures the silent first utterance of half-precision bases such as
  // v2ProPlus: an is_half:true base often produces silence (or NaN/empty from the first CUDA kernel
  // run) right after a weight swap or a fresh start. One very short synthesis is fired and
  // discarded, so the silent shot is spent here and the first real sentence has sound.
  // Main reference only, minimal text, never queued for playback, errors swallowed — pure warm-up,
  // invisible to the user. Any response, even silence or a non-200, counts as warm (returns true).
  async function warmup(): Promise<boolean> {
    if (!state.inApp) return false;
    const c = cfg();
    if (!c.refAudioPath) return false; // 没设主参考没法合成,等填了再切权重/合成时预热
    try {
      const payload: Record<string, unknown> = {
        text: "嗯",
        text_lang: c.textLang,
        ref_audio_path: c.refAudioPath,
        prompt_lang: c.promptLang,
        text_split_method: "cut0",
        media_type: "wav",
        streaming_mode: false,
      };
      if (c.promptText) payload.prompt_text = c.promptText;
      const res = await deps.httpRequest({
        method: "POST",
        url: "http://127.0.0.1:" + c.port + "/tts",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      return !!res;
    } catch (e) {
      return false;
    }
  }

  // One attempt only: if the service is not up yet the swap fails and stays unapplied, retried on
  // the next synthesis. A manual "apply selected" already set the flag, and this never overrides it.
  async function ensureSavedWeights(): Promise<void> {
    if (!state.inApp || state.savedWeightsApplied) return;
    const w = getCurrentWeights();
    if (!w || (!w.sovits && !w.gpt)) {
      state.savedWeightsApplied = true;
      return;
    }
    try {
      const r = await switchWeights(w); // 成功会自行置 savedWeightsApplied=true 并持久化
      if (!(r && r.ok)) {
        /* 服务未就绪,下次合成再试 */
      }
    } catch (e) {
      /* same posture as before: the next synthesis retries */
    }
  }

  // Native "choose a file" dialog for reference audio (.wav), returning an absolute path (null on
  // cancel or failure). Desktop only: the web has no tts_pick_file command, and an older .exe that
  // does not register it is rejected by the ACL — caught and returned as null, and the caller tells
  // the user to update.
  async function pickFile(): Promise<string | null> {
    if (!state.inApp) return null;
    try {
      return await deps.pickFile();
    } catch (e) {
      console.warn("[TTS] 选择文件失败(可能是旧版 .exe 未含 tts_pick_file 命令)", e);
      return null;
    }
  }

  // Native "choose files" dialog, multi-select .wav, returning an array of paths (empty on failure).
  // Prefers the multi-select command tts_pick_files and falls back to single-select tts_pick_file
  // wrapped in a one-element array, so multi-reference voice selection works on an older .exe too —
  // new versions pick several at once, old ones degrade to one per click.
  async function pickFiles(): Promise<string[]> {
    if (!state.inApp) return [];
    try {
      const arr = await deps.pickFiles();
      return Array.isArray(arr)
        ? arr.filter(function (p: unknown) {
            return p && typeof p === "string";
          })
        : [];
    } catch (e) {
      try {
        const p = await deps.pickFile();
        return p ? [p] : [];
      } catch (e2) {
        console.warn("[TTS] 多选文件失败(旧版 .exe 无 tts_pick_files/tts_pick_file)", e2);
        return [];
      }
    }
  }

  return {
    cfg: cfg,
    refreshNativeCfg: refreshNativeCfg,
    probeService: probeService,
    synthWith: synthWith,
    synth: synth,
    listInstalledModels: listInstalledModels,
    switchWeights: switchWeights,
    warmup: warmup,
    ensureSavedWeights: ensureSavedWeights,
    getAuxRefs: getAuxRefs,
    setAuxRefs: setAuxRefs,
    getCurrentWeights: getCurrentWeights,
    pickFile: pickFile,
    pickFiles: pickFiles,
  };
}
