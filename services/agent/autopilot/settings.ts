/**
 * The autopilot storage reads: the seven keys, their defaults and the clamp entry points the settings
 * card and the loop share.
 *
 * The old wiring had two helpers (`ls` / `lsSet`) and read each key inline. Both survive here — the
 * default-on-null rule is `ls`'s (`v == null ? d : v`, so an explicit empty string is a value), and
 * every clamp decision stays in the engine (`apMaxSegments`, `apPacingMs`, `apGateTts`,
 * `apAddressOf`, `apChoicesOf`), so the card and the loop cannot disagree.
 * @module services/agent/autopilot/settings
 */
import { AUTOPILOT_LS, apAddressOf, apAuto, apChoicesOf, apGateTts, apMaxSegments, apPacingMs } from "../autopilot";
import type { AutopilotDeps } from "./deps";

export interface AutopilotSettings {
  /** `ls(key, default)`: the stored string, or the default when the key is absent. */
  read(key: string, fallback: string): string;
  write(key: string, value: unknown): void;
  /** The stored mode, verbatim (legacy "rp" is normalised by the engine at the decision point). */
  modeRaw(): string;
  /** The stored auto switch: missing means half-auto. */
  autoRaw(): string;
  /** The resolved auto label for the tick snapshot (`apAuto`). */
  auto(): string;
  /** Segment cap for the stored value. */
  maxSegments(): number;
  /** Whether the segment waits for local TTS. */
  gateTts(): boolean;
  /** Address mode for the director prompt. */
  address(): string;
  /** Options frequency for the director prompt. */
  choices(): string;
  /** Full-auto pacing delay in ms. */
  pacingMs(): number;
}

/**
 * Build the settings reader over one storage port.
 * @param deps The slice's dependency object (only `storage` is used here).
 * @returns The six key probes the loop and the card bridge need.
 */
export function createAutopilotSettings(deps: AutopilotDeps): AutopilotSettings {
  /** The old `ls` helper: a missing key answers the default, an empty string answers itself. */
  function read(key: string, fallback: string): string {
    const value = deps.storage.get(key);
    return value == null ? fallback : value;
  }

  function write(key: string, value: unknown): void {
    deps.storage.set(key, String(value));
  }

  return {
    read,
    write,
    modeRaw(): string {
      return read(AUTOPILOT_LS.mode, "");
    },
    autoRaw(): string {
      return read(AUTOPILOT_LS.auto, "half");
    },
    auto(): string {
      return apAuto(read(AUTOPILOT_LS.auto, "half"));
    },    maxSegments(): number {
      return apMaxSegments(read(AUTOPILOT_LS.maxSeg, ""));
    },
    gateTts(): boolean {
      return apGateTts(read(AUTOPILOT_LS.gateTts, ""));
    },
    address(): string {
      return apAddressOf(read(AUTOPILOT_LS.address, "dialogue"));
    },
    choices(): string {
      return apChoicesOf(read(AUTOPILOT_LS.choices, "fork"));
    },
    pacingMs(): number {
      return apPacingMs(read(AUTOPILOT_LS.pacing, ""));
    },
  };
}
