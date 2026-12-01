/**
 * The prompt editor's shared mutable state and its late-binding table.
 *
 * Why one state object: the editor used to be a single closure, so the open mask, the active tab,
 * the library version, the collapsed groups and the drag id were visible to every helper. Split
 * into factories, those five values need one owner — otherwise the shell's tab strip and the pane's
 * re-render can disagree about which tab is active, which is the classic "tab click does nothing"
 * bug this shape produces.
 * @module services/ui/prompt-editor/state
 */

/** The five values the original closure kept between renders. */
export interface PromptEditorState {
  currentTab: string;
  mask: HTMLElement | null;
  /** The library version the local list was last aligned with (`POST /api/presets`). */
  libraryVersion: string;
  /** Group name → folded. Absent means open. */
  collapsedGroups: Record<string, boolean>;
  /** The row being dragged, or null. */
  dragId: string | null;
}

/** Cross-factory calls, filled once the panes exist (the shell dispatches by tab id). */
export interface PromptEditorLate {
  renderPresetTab?(): void;
  renderCharacterTab?(): void;
  renderWorldTab?(): void;
}

/**
 * Build the slice state.
 * @returns Fresh state with the preset tab active and every group open.
 */
export function createPromptEditorState(): PromptEditorState {
  return { currentTab: "preset", mask: null, libraryVersion: "", collapsedGroups: {}, dragId: null };
}
