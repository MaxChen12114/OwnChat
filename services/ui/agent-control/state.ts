/**
 * The agent control console's shared state and late-binding table.
 *
 * Why one state object: the shell's tab strip and the active pane's re-render must agree about
 * which tab is open — the classic "tab click does nothing" bug this shape produces. The mask node
 * lives here too so open/close/refresh all speak about the same element.
 * @module services/ui/agent-control/state
 */

/** The three pages: agents (cards + conversation default), role cards, the merged flow surface. */
export type AgentControlTab = "agents" | "characters" | "flow";

/** The two values the shell keeps between renders. */
export interface AgentControlState {
  currentTab: AgentControlTab;
  mask: HTMLElement | null;
}

/** Cross-factory calls, filled once the panes exist (the shell dispatches by tab id). */
export interface AgentControlLate {
  renderAgentsTab?(): void;
  renderCharacterTab?(): void;
  renderFlowTab?(): void;
}

/**
 * Build the slice state.
 * @returns Fresh state with the agents tab active (the console's main line).
 */
export function createAgentControlState(): AgentControlState {
  return { currentTab: "agents", mask: null };
}
