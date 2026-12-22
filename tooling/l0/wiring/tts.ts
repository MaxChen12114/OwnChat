// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/media/tts-text.ts (the text
// rules, mounted through initTts) plus the config/synthesis, playback and per-bubble UI factories
// under services/media/tts/; this file owns the frozen global name and the boot kickoff.
//
// Why these globals stay here: `omniTtsSvc` is the single speech handle the rest of the page calls
// (autopilot's whenIdle gate, the settings voice card, the speak tool), so the adapter — the only
// file that sees the window globals — publishes it and nothing else. The engine's own dependency
// resolver (services/media/tts/deps.ts) is the slice's single reader of tauriSvc / cloudTtsSvc.
//
// The UI is mounted whenever the host has at least one voice engine — the desktop shell's local
// GPT-SoVITS service or the cloud speech facade (web / mobile, opt-in per device). With neither,
// `start()` returns immediately and no UI or observer is installed.
(function () {
  "use strict";
  if (window.hostApi.service("omniTtsSvc")) return;

  var product = initTts(resolveTtsDeps());

  window.omniTtsSvc = product.omni;

  product.start();
})();

import type * as TtsDeps from "../../../services/media/tts/deps.ts";
declare const initTts: (deps: TtsDeps.TtsDeps) => { omni: NonNullable<Window["omniTtsSvc"]>; start(): void };
declare const resolveTtsDeps: typeof TtsDeps.resolveTtsDeps;
export type {};
