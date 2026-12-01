/**
 * `adjust_affinity`: the one writer of persistent relationship state on the active character.
 *
 * The store clamps the result, and the tool result carries both the requested delta and the stored
 * value — echoing the request would report a change that did not happen. That clamp and the
 * answer shape live in services/tools/agent/character; this family owns the store port.
 * @module services/tools/agent/tools/character
 */
import type { ToolsFamily } from "./deps";

export function mountCharacterTools(family: ToolsFamily): void {
  const { deps, define } = family;
  const factory = deps.services.characterFactory();
  const characterTools = factory ? factory({ character: deps.services.character }) : null;

  define({
    name: "adjust_affinity",
    destructive: true, // persistent state: the relationship value survives the turn
    description:
      "调整当前角色对用户的好感度（相对增减）。仅在剧情中发生明显拉近或破坏关系的事件时调用。",
    parameters: {
      type: "object",
      properties: {
        delta: { type: "number", description: "好感增减值，可为负，建议每次 -10 ~ +10" },
        reason: { type: "string", description: "变化原因（一句话）" },
      },
      required: ["delta"],
    },
    async run(args) {
      if (!characterTools) return { ok: false, error: "好感工具未加载（services/tools/agent/character/index.js）" };
      return characterTools.adjustAffinity(args);
    },
  });

  // write_file is not here on purpose: it lives in data/agent-workspace, where the file lands in a
  // workspace the model can read back. A save-dialog-only writer looked like a file tool and could
  // never be verified in the same turn.
}
