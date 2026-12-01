/**
 * The remote-desk gate: the five storage keys and the two switches it exposes.
 *
 * This is the old `tooling/l0/wiring/pc-tools.js` block of `unlocked` / `enabled` / `token` /
 * `bridgeToken` / `directMode` / `ready` / `setEnabled` / `setBridgeToken`, with the storage reads
 * routed through {@link PcToolsStorage}. The keys are the frozen capability contract
 * (core/capability.ts names `cfw_pc_enabled_v1` and `cfw_pc_bridge_token_v1` for the `public/`
 * artifact), so they are literals here on purpose.
 * @module services/local/pc-tools/gate
 */
import { pcReady } from "../pc-tools";
import type { PcGate } from "../pc-tools";
import type { PcToolsDeps } from "./deps";

const LS_ENABLED = "cfw_pc_enabled_v1";
const LS_UNLOCKED = "cfw_unlocked_v1";
const LS_TOKEN = "cfw_unlock_token_v1";
const LS_AUTH = "cfw_auth_token_v1";
const LS_BRIDGE_TOKEN = "cfw_pc_bridge_token_v1";

export interface PcGatePort {
  gate(): PcGate;
  ready(): boolean;
  enabled(): boolean;
  setEnabled(on: unknown): void;
  setBridgeToken(value: unknown): void;
  bridgeToken(): string;
  /** The unlock token, falling back to the session token. */
  token(): string;
  /** A desktop shell answers; the two transports branch on this. */
  hasInvoke(): boolean;
  /** Shell + a bridge token: the CORS-free path is taken. */
  directMode(): boolean;
}

/**
 * Build the gate over one storage port.
 * @param deps The slice's dependency object (storage + shell probe).
 * @returns The eight gate members the facade and the transports call.
 */
export function createPcGate(deps: PcToolsDeps): PcGatePort {
  function unlocked(): boolean {
    return deps.storage.get(LS_UNLOCKED) === "1";
  }

  function enabled(): boolean {
    return deps.storage.get(LS_ENABLED) === "1";
  }

  function token(): string {
    return deps.storage.get(LS_TOKEN) || deps.storage.get(LS_AUTH) || "";
  }

  function bridgeToken(): string {
    return deps.storage.get(LS_BRIDGE_TOKEN) || "";
  }

  function hasInvoke(): boolean {
    return deps.hasInvoke();
  }

  function gate(): PcGate {
    return {
      unlocked: unlocked(),
      enabled: enabled(),
      hasInvoke: hasInvoke(),
      token: token(),
      bridgeToken: bridgeToken(),
    };
  }

  function ready(): boolean {
    return pcReady(gate());
  }

  function setEnabled(on: unknown): void {
    deps.storage.set(LS_ENABLED, on ? "1" : "0");
  }

  function setBridgeToken(value: unknown): void {
    if (value) deps.storage.set(LS_BRIDGE_TOKEN, String(value).trim());
    else deps.storage.remove(LS_BRIDGE_TOKEN);
  }

  function directMode(): boolean {
    return !!(hasInvoke() && bridgeToken());
  }

  return { gate, ready, enabled, setEnabled, setBridgeToken, bridgeToken, token, hasInvoke, directMode };
}
