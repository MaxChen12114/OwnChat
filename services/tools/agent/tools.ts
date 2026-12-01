/**
 * Tool-catalogue policy and assembly for the agent's tool bundle.
 *
 * Two responsibilities meet here on purpose:
 *  - **Policy.** Which tool families a profile may see (`core` / `full` / `char` / `sub`) and which
 *    orchestration tools need the multi-agent gate. Three consumers read these lists — the settings
 *    dropdown (`cfw_agent_tools_v1`), `buildRegistry({ profile })` and the kernel's sub-agent fork —
 *    so a single source is what keeps "what this profile can see" from drifting between them.
 *  - **Assembly.** Resolve the page ports once, gate `define`, then hand one explicit
 *    {@link ToolsFamily} to each domain factory in registration order. No schema and no tool body
 *    lives in this file.
 *
 * Why the factory split: the domains used to be classic-script fragments sharing one closure, so a
 * schema could reach any global it liked and nobody could tell a tool's inputs from the rest of the
 * window. Now every input is on `ToolsDeps` (resolved by tools/deps.ts, the slice's only page
 * boundary), and `tooling/l0/wiring/tools.js` does nothing but publish the result on
 * `window.OwnChatTools`.
 *
 * @module services/tools/agent/tools
 */
import type { ToolDefinition, ToolRegistry } from "../../agent/agent-kernel";
import type { ToolsDeps, ToolsFamily, ToolsOptions } from "./tools/deps";
import { mountAgentTools } from "./tools/agent";
import { mountCharacterTools } from "./tools/character";
import { mountDataTools } from "./tools/data";
import { mountImageTools } from "./tools/image";
import { mountMiscTools } from "./tools/misc";
import { mountSettingsTools } from "./tools/settings";
import { mountVideoTools } from "./tools/video";

/** Storage keys read by the bundle; the literals are shared with the settings card. */
export const AGENT_TOOLS_KEY = "cfw_agent_tools_v1";
export const MULTI_AGENT_MODE_KEY = "tavern_multi_agent_mode_v1";

/** Default profile: the tools used every day. */
export const CORE_TOOLS: readonly string[] = [
  "offer_choices", "load_skill",
  "manage_character_card", "send_image", "adjust_affinity", "speak",
  // Compaction replaces early text with a summary + seq anchor; this is the way back.
  "history_search",
  // Orchestration tools are in core, but still need the multi-agent gate below.
  "delegate_to_agent", "convene_meeting", "invite_character",
];

/** Sub-agents reuse the parent registry; only the orchestration tools are filtered, never this list. */
export const SUB_TOOLS: readonly string[] = ["load_skill"];

/** Character agents on stage: read-only tools, canvas and whisper; no writes, no orchestration. */
export const CHAR_TOOLS: readonly string[] = [
  "load_skill",
  "read_file", "search_file", "list_files", "list_source", "read_source", "search_source",
  "local_list_dir", "local_read_file",
  "stage_list", "stage_view", "stage_call",
  "whisper", "send_image",
];

/** Orchestration tool -> its settings switch. Absence of the key means ON. */
export const MA_GATED: Readonly<Record<string, string>> = {
  delegate_to_agent: "cfw_ma_delegate_v1",
  convene_meeting: "cfw_ma_meeting_v1",
  invite_character: "cfw_ma_invite_v1",
};

/**
 * Decide the effective profile. An explicit `opts.profile` wins; otherwise the stored dropdown
 * value; otherwise `core`. Unknown stored values fall back to `core` at the allow-list step.
 *
 * @param requested - `opts.profile` from the caller, if any.
 * @param stored - `cfw_agent_tools_v1`, already read by the bundle.
 * @returns The profile name.
 */
export function resolveProfile(requested: unknown, stored: unknown): string {
  if (typeof requested === "string" && requested) return requested;
  if (typeof stored === "string" && stored) return stored;
  return "core";
}

/**
 * @param profile - Resolved profile.
 * @param name - Tool name from the definition.
 * @returns Whether the profile's allow-list includes it; `full` and `sub` allow everything.
 */
export function allowedFor(profile: string, name: unknown): boolean {
  if (profile === "full" || profile === "sub") return true;
  const list = profile === "char" ? CHAR_TOOLS : CORE_TOOLS;
  return typeof name === "string" && list.indexOf(name) >= 0;
}

/** @returns The settings key gating this tool, or null when it is not orchestration. */
export function maGateKey(name: unknown): string | null {
  if (typeof name !== "string") return null;
  return Object.prototype.hasOwnProperty.call(MA_GATED, name) ? MA_GATED[name] : null;
}

/** @returns True when the sidebar mode is the literal `multi`. */
export function maModeOn(raw: unknown): boolean {
  return raw === "multi";
}

/** @returns The per-tool switch; a missing value means ON. */
export function maFlagOn(raw: unknown): boolean {
  return raw == null ? true : raw === "1";
}

/**
 * @param profile - Resolved profile; `sub` never gets orchestration tools (recursion guard).
 * @param modeRaw - Stored sidebar mode.
 * @param flagRaw - Stored per-tool switch.
 * @returns Whether the orchestration tool may be registered.
 */
export function maEnabled(profile: string, modeRaw: unknown, flagRaw: unknown): boolean {
  return profile !== "sub" && maModeOn(modeRaw) && maFlagOn(flagRaw);
}

/** The two entry points the wiring publishes; `OwnChatTools` is exactly this shape. */
export interface ToolsBundle {
  defineTools(registry: ToolRegistry, opts?: ToolsOptions): ToolRegistry;
  buildRegistry(opts?: ToolsOptions): ToolRegistry;
}

/**
 * Build one tools bundle over already-resolved page ports.
 *
 * `tooling/l0/wiring/tools.js` calls this with `resolveToolsDeps()`; a test can call it with fake
 * ports instead and never touch a page. The gate order is the old one: profile allow-list first,
 * then the multi-agent switches, and `sub` never reaches the orchestration tools.
 */
export function createToolsBundle(deps: ToolsDeps): ToolsBundle {
  function defineTools(registry: ToolRegistry, opts?: ToolsOptions): ToolRegistry {
    const options: ToolsOptions = opts || {};
    const profile = resolveProfile(options.profile, deps.storage.get(AGENT_TOOLS_KEY));
    const realDefine = registry.define.bind(registry);
    /** Every family registers through this gate; `registry` is returned untouched when it refuses. */
    function define(def: ToolDefinition): ToolRegistry {
      const name = def && def.name;
      if (!allowedFor(profile, name)) return registry;
      const gate = maGateKey(name);
      if (gate && !maEnabled(profile, deps.storage.get(MULTI_AGENT_MODE_KEY), deps.storage.get(gate))) return registry;
      return realDefine(def);
    }
    const family: ToolsFamily = {
      deps: deps,
      define: define,
      options: options,
      registry: registry,
      buildRegistry: buildRegistry,
    };
    // Registration order is the model-visible order in the schema list; keep it stable.
    mountImageTools(family);
    mountCharacterTools(family);
    mountAgentTools(family);
    mountDataTools(family);
    mountSettingsTools(family);
    mountMiscTools(family);
    mountVideoTools(family);
    return registry;
  }

  function buildRegistry(opts?: ToolsOptions): ToolRegistry {
    const kernel = deps.services.kernel();
    if (!kernel || typeof kernel.createToolRegistry !== "function") {
      throw new Error("AgentKernel 未加载：请先引入 /shared/agent/agent-kernel.js");
    }
    return defineTools(kernel.createToolRegistry(), opts);
  }

  return { defineTools: defineTools, buildRegistry: buildRegistry };
}
