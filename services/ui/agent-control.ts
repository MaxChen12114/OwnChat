/**
 * The agent control console: the left-sidebar surface for agent cards, the two model-binding chains
 * and the merged orchestration page, assembled from the factories one directory down.
 *
 * Why it exists: the owner's ruling (2026-12-10) is that choosing which model a conversation or a
 * role card runs on is a per-session operation, not a configure-once setting. The owner's 2026-12-12
 * product restructuring collapsed five pages into three, with agents as the main line:
 *
 *   · 智能体   → agent cards (`agentCardsSvc`) + the conversation default model
 *                (`cfw_conv_agent_models_v1`, the `""` slot)
 *   · 角色卡   → `cfw_char_models_v1`         (one model per card, follows the card across scenes)
 *   · 编排图   → `cfw_agent_chain_v1`         (per conversation, ordered AGENT-CARD ids; index 0 summarises)
 *                + `cfw_director_convs_v1`    (per conversation permission bit)
 *                + `cfw_agent_graph_v1`       (per conversation, node coordinates + typed edges)
 *
 * `resolveAgentModel` keeps the two model maps from reading each other; the panes do the same. This
 * file only re-publishes the pure projections and mounts the modal.
 * @module services/ui/agent-control
 */
import type { AgentControlDeps } from "./agent-control/deps";
import type { AgentControlLate } from "./agent-control/state";
import { createAgentControlState } from "./agent-control/state";
import { createAgentControlShell } from "./agent-control/shell";
import { createCharacterPane } from "./agent-control/character-pane";
import { createAgentsPane } from "./agent-control/agents-pane";
import { createFlowPane } from "./agent-control/flow-pane";
import { agentKeys, charBindingKeys, characterRows, claimRows, conversationRows, directorIds } from "./agent-control/rules";

export type { ConversationRow, CharacterRow, ClaimRow } from "./agent-control/rules";

/* ── Public rules (bridged to globalThis by emit; the port lock calls them directly) ─────────── */

export const acConversationRows = conversationRows;
export const acCharacterRows = characterRows;
export const acAgentKeys = agentKeys;
export const acCharBindingKeys = charBindingKeys;
export const acClaimRows = claimRows;
export const acDirectorIds = directorIds;

/** The four controls the adapter publishes under the frozen facade. */
export interface AgentControlProduct {
  open(tabId?: string): void;
  close(): void;
  switchTab(tabId: string): void;
  refresh(): void;
}

/**
 * Mount the console: the shell first (so its tab strip can dispatch), then the three panes handed
 * to it through the `late` table (the shell never imports a sibling), then the entry button.
 * @param deps - platform and service ports resolved by the adapter.
 * @returns The facade members the adapter publishes.
 */
function initAgentControl(deps: AgentControlDeps): AgentControlProduct {
  const state = createAgentControlState();
  const late: AgentControlLate = {};
  const shell = createAgentControlShell(deps, state, late);
  const characters = createCharacterPane(deps);
  const agents = createAgentsPane(deps);
  const flow = createFlowPane(deps);
  late.renderCharacterTab = characters.renderCharacterTab;
  late.renderAgentsTab = agents.renderAgentsTab;
  late.renderFlowTab = flow.renderFlowTab;
  shell.start();
  return { open: shell.open, close: shell.close, switchTab: shell.switchTab, refresh: shell.refresh };
}
