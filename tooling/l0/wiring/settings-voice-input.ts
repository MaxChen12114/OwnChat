// Browser wiring for services/ui/settings-voice-input.ts: localStorage as the injected port, the
// Web Speech capability probe, and the non-`__` global. The key and its default-on polarity live in
// the emitted TS product, shared with the two settings cards and the composer.
(function () {
  window.settingsVoiceInput = createSettingsVoiceInput({
    getItem: function (key) {
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    },
    setItem: function (key, value) {
      try { window.localStorage.setItem(key, value); } catch (e) { swallow("wiring.settings-voice-input", e); }
    },
    speechSupported: function () {
      // The same pair the composer probes: standard first, webkit prefix second.
      try { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); } catch (e) { return false; }
    },
  });
})();

import type * as UiSettingsVoiceInput from "../../../services/ui/settings-voice-input.ts";
declare const createSettingsVoiceInput: typeof UiSettingsVoiceInput.createSettingsVoiceInput;
export type {};
