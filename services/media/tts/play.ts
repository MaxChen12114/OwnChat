/**
 * Sequential playback for the local speech engine: <audio> first, Web Audio on decode failure, and
 * the one-sentence-ahead synthesis pipeline.
 *
 * The queue is the old `var queue = Promise.resolve()` chain kept in {@link TtsState}: every clip
 * appends to it, so sentences never overlap. The queue swallows errors internally so later
 * sentences keep playing, while the promise `enqueuePlay` returns still surfaces the failure for
 * callers such as the preview.
 *
 * Why <audio> is tried first: some WebViews report `play()` success on an `<audio>`+blob: while
 * producing no sound, so decoding is the fallback that actually plays. Spatial audio (the old
 * `tts-spatial*.js`) was removed with the multi-emotion system; this is a direct connection now.
 *
 * @module services/media/tts/play
 */
import type { TtsDeps } from "./deps";
import type { TtsState } from "./state";
import type { TtsSynth } from "./synth";
import type { TtsTextApi } from "../tts-text";

export interface TtsPlayer {
  /** Speak one reply (split, synthesise one ahead, queue). Returns the queue tail. */
  speak(text: string): unknown;
  /** Cloud speech when the per-device opt-in is on, local engine otherwise. */
  autoSpeak(text: string): unknown;
  /** Append an already-synthesised clip to the queue; resolves when it finished playing. */
  enqueuePlay(blob: Blob | null): Promise<unknown>;
  /** Halt local and cloud playback immediately (panic / track switch). */
  stop(): void;
  /** Whether this queue is still playing — the autopilot's gateOnTts reads this. */
  isPlaying(): boolean;
  /** Resolves once everything already queued has been read. */
  whenIdle(): Promise<unknown>;
}

/**
 * Build the playback half.
 *
 * @param deps - The audio factories and the cloud facade.
 * @param state - The session state: the queue, the two current-source handles, the AudioContext.
 * @param synth - The synthesis half (`cfg`, `synth`).
 * @param textApi - The text rules from the host: split and clean.
 */
export function createTtsPlayer(deps: TtsDeps, state: TtsState, synth: TtsSynth, textApi: TtsTextApi): TtsPlayer {
  function getAudioCtx(): AudioContext | null {
    try {
      if (!state.audioCtx) state.audioCtx = deps.audioContext();
      const ctx = state.audioCtx;
      if (!ctx) return null;
      if (ctx.state === "suspended") {
        try {
          ctx.resume();
        } catch (e) {
          /* a suspended context still decodes */
        }
      }
      return ctx;
    } catch (e) {
      return null;
    }
  }

  // Spatial audio (tts-spatial*.js) was removed together with the multi-emotion system; this is a
  // direct connection now.
  function connectWithSpace(ctx: AudioContext, src: AudioBufferSourceNode): void {
    try {
      src.connect(ctx.destination);
    } catch (e) {
      /* an already-connected source is fine */
    }
  }

  // Web Audio playback: decode PCM, then play. A decode failure rejects.
  function playViaWebAudio(blob: Blob): Promise<void> {
    return new Promise<void>(function (resolve, reject) {
      const ctx = getAudioCtx();
      if (!ctx) {
        reject(new Error("AudioContext 不可用"));
        return;
      }
      blob
        .arrayBuffer()
        .then(function (buf) {
          ctx.decodeAudioData(
            buf.slice(0),
            function (audioBuf) {
              try {
                const src = ctx.createBufferSource();
                src.buffer = audioBuf;
                connectWithSpace(ctx, src);
                state.curWebSrc = src;
                src.onended = function () {
                  if (state.curWebSrc === src) state.curWebSrc = null;
                  resolve();
                };
                src.start(0);
              } catch (e) {
                reject(e);
              }
            },
            function (e) {
              reject(e || new Error("音频解码失败"));
            },
          );
        })
        .catch(reject);
    });
  }

  // Playback through <audio> only; rejects on failure, and the caller decides whether to fall back.
  function playViaAudioEl(blob: Blob): Promise<void> {
    return new Promise<void>(function (resolve, reject) {
      const url = URL.createObjectURL(blob);
      const audio = deps.audioElement(url);
      state.curAudio = audio;
      let settled = false;
      function done(success: boolean, e?: unknown): void {
        if (settled) return;
        settled = true;
        try {
          URL.revokeObjectURL(url);
        } catch (er) {
          /* the blob may already be gone */
        }
        if (state.curAudio === audio) state.curAudio = null;
        if (success) resolve();
        else reject(e || new Error("<audio> 播放出错"));
      }
      audio.onended = function () {
        done(true);
      };
      audio.onerror = function () {
        done(false, new Error("<audio> 播放出错"));
      };
      audio.play().then(
        function () {},
        function (e) {
          done(false, e);
        },
      );
    });
  }

  // Play an already-synthesised Blob. With spatial audio gone there is one order: <audio> first,
  // Web Audio on decode failure.
  function playBlob(blob: Blob): Promise<void> {
    return playViaAudioEl(blob).catch(function () {
      return playViaWebAudio(blob);
    });
  }

  // Append a synthesised Blob to the sequential queue (synthesise here, enqueuePlay serialises it,
  // so clips never overlap).
  function enqueuePlay(blob: Blob | null): Promise<unknown> {
    if (!blob) return state.queue;
    const p = state.queue.then(function () {
      return playBlob(blob);
    });
    state.queue = p.catch(function () {
      /* keep later sentences playing; the returned promise still rejects for the caller */
    });
    return p;
  }

  function speak(text: string): unknown {
    const c = synth.cfg();
    if (!c.enabled || !state.inApp) return;
    if (!c.refAudioPath) {
      console.warn("[TTS] 未设置参考音频路径 → 打开「设置 · 本地语音」填一下");
      return;
    }
    const parts = textApi.splitSentences(textApi.cleanForSpeech(text));
    if (!parts.length) return state.queue;
    // Synthesise one sentence ahead (pipeline depth 1): while this one plays, the next is already
    // being synthesised, which removes the silent gap between sentences. Synthesis is async, so it
    // starts when the current clip starts playing, not after it ends.
    let ahead = synth.synth(parts[0]);
    parts.forEach(function (s, i) {
      state.queue = state.queue.then(async function () {
        const cur = ahead; // 运行时取「本句」的合成(上一步已预起)
        if (i + 1 < parts.length) ahead = synth.synth(parts[i + 1]); // 立刻预起下一句,与本句播放重叠
        let b: Blob | null = null;
        try {
          b = await cur;
        } catch (e) {
          console.warn("[TTS] 合成出错", e);
        }
        try {
          if (b) await playBlob(b);
        } catch (e) {
          console.warn("[TTS] 播放出错", e);
        }
      });
    });
    return state.queue;
  }

  function stop(): void {
    // Also halt the cloud queue: the speak button and the panic path call this before autoSpeak,
    // and leaving a cloud clip playing would overlap the next reply.
    try {
      const cloud = deps.cloud();
      if (cloud && cloud.stop) cloud.stop();
    } catch (e) {
      /* a missing cloud facade is not a failed stop */
    }
    state.queue = Promise.resolve();
    if (state.curAudio) {
      try {
        state.curAudio.pause();
      } catch (e) {
        /* already detached */
      }
      state.curAudio = null;
    }
    if (state.curWebSrc) {
      try {
        state.curWebSrc.stop();
      } catch (e) {
        /* already stopped */
      }
      state.curWebSrc = null;
    }
    // Sentences still being synthesised are unlinked too: on panic or a track switch they must not
    // play later.
  }

  // Whether this queue is still playing — what the autopilot's gateOnTts uses as "finished reading".
  function isPlaying(): boolean {
    return !!state.curAudio;
  }

  // Resolves once everything already queued has been read (the autopilot's "read one passage then
  // continue"); an empty queue resolves immediately.
  function whenIdle(): Promise<unknown> {
    return state.queue.catch(function () {});
  }

  // The single entry point for auto-read and the speak button. One voice only since the
  // multi-emotion switcher was removed; a future TTS API that splits by emotion can branch inside
  // speak() on refAudioPath — the tag parsing stays in stripVoiceTags.
  function autoSpeak(text: string): unknown {
    // Cloud speech (2026-11-25): the settings card in the model-API category opts in per device.
    // When on, the same speak button and auto-read path use the Worker proxy instead of the local
    // GPT-SoVITS port; the local engine stays untouched for users who switch it back off.
    try {
      const cloud = deps.cloud();
      if (cloud && cloud.cfg && cloud.cfg().enabled) return cloud.speak(text);
    } catch (e) {
      /* a broken cloud facade falls back to the local engine */
    }
    return speak(text);
  }

  return {
    speak: speak,
    autoSpeak: autoSpeak,
    enqueuePlay: enqueuePlay,
    stop: stop,
    isPlaying: isPlaying,
    whenIdle: whenIdle,
  };
}
