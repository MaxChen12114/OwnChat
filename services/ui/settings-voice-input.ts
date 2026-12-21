/**
 * Voice-input (ASR) settings: the one key that decides whether the chat composer mounts the
 * browser's Web Speech dictation microphone.
 *
 * Why this module exists: there is no server-side ASR — the microphone in the composer is the
 * browser's own dictation, free and with no API cost. The switch is written from two settings cards
 * (the DeepSeek kit card and the cloud-voice card) and read by the composer, so the key and its
 * polarity must have exactly one home or the three copies will drift. Missing means on: every
 * existing user keeps the microphone; only an explicit "0" hides it.
 *
 * Zero window, zero casts: storage and the capability probe arrive through {@link VoiceInputPorts},
 * and the wiring owns the try/catch around the real globals.
 * @module services/ui/settings-voice-input
 */

/** The one storage key shared by the two cards and the composer. */
export const VOICE_INPUT_KEY = "cfw_voice_input_enabled_v1";

/** Storage and capability ports; the wiring wraps `localStorage` and the Web Speech globals. */
export interface VoiceInputPorts {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** True when this host has `SpeechRecognition` / `webkitSpeechRecognition`. */
  speechSupported(): boolean;
}

/**
 * Missing or 1 means on; only the literal "0" turns the microphone off. Invalid values stay on so a
 * corrupt storage entry never removes a control the user had before this key existed.
 */
export function normalizeVoiceInput(raw: string | null | undefined): boolean {
  return raw !== "0";
}

export interface SettingsVoiceInputApi {
  /** Whether the composer should show the microphone (default on). */
  read(): boolean;
  /** Persist the switch: "1" on / "0" off. */
  write(on: boolean): void;
  /** Whether this host has Web Speech dictation at all. */
  supported(): boolean;
}

/**
 * Create the voice-input settings API.
 * @param ports - storage plus the capability probe from the wiring.
 * @returns `read` / `write` / `supported`.
 */
export function createSettingsVoiceInput(ports: VoiceInputPorts): SettingsVoiceInputApi {
  function read(): boolean {
    try {
      return normalizeVoiceInput(ports.getItem(VOICE_INPUT_KEY));
    } catch (e) {
      return true;
    }
  }
  function write(on: boolean): void {
    try {
      ports.setItem(VOICE_INPUT_KEY, on ? "1" : "0");
    } catch (e) { swallow("ui.settings-voice-input", e); }
  }
  function supported(): boolean {
    try {
      return !!ports.speechSupported();
    } catch (e) {
      return false;
    }
  }
  return { read: read, write: write, supported: supported };
}
