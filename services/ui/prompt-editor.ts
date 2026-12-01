/**
 * The prompt editor's rule surface and assembly.
 *
 * Why the rules live one directory down: the editor is the only place that rewrites the user's
 * prompt assets, and every one of those rewrites used to be a side effect of a click handler. The
 * two that matter are the library merge — a three-rule contract that must stay idempotent because
 * it runs on every open — and the card import, which must never silently lose a field. Each rule
 * family is its own module now: preset rows, preset import, card mapping, PNG cards, world rows and
 * the report. This file only re-publishes them and mounts the modal.
 *
 * Why the aliases: `tooling/l0/emit.mjs` bridges one global per host-level export, and the `pe*`
 * names are the frozen surface the panes and the tests read from `globalThis`. Each public rule
 * therefore keeps exactly one declaration here, in the pre-split order, pointing at the module that
 * owns it.
 * @module services/ui/prompt-editor
 */
import type { PromptEditorDeps } from "./prompt-editor/deps";
import type { PromptEditorLate } from "./prompt-editor/state";
import { createPromptEditorState } from "./prompt-editor/state";
import { createPresetPort } from "./prompt-editor/presets";
import { createEditorExport } from "./prompt-editor/export";
import { createEditorLibrary } from "./prompt-editor/library";
import { createEditorShell } from "./prompt-editor/shell";
import { createPresetPane } from "./prompt-editor/preset-pane";
import { createCharacterPane } from "./prompt-editor/character-pane";
import { createWorldPane } from "./prompt-editor/world-pane";
import { groupBuckets, groupCount, groupRemove, libraryOwnedCount, mergeLibrary, nextOrder, presetCreate, presetDrop, presetEdit, presetMove, presetPreview, presetRemove, presetToggle, presetsFrom, reloadFromLibrary, sortByOrder } from "./prompt-editor/preset-rules";
import { appendImported, normalizeJsonSource, parsePresetImport, parseSillyTavernPreset } from "./prompt-editor/preset-import";
import { cardFromSillyTavern, cardToV2, cardsFromAny, cardsWithBook, charSaveFields, charSummary, parseExamples } from "./prompt-editor/cards";
import { pngCardToJson, pngTextChunks } from "./prompt-editor/png";
import { worldSaveFields, worldSorted, worldSummary } from "./prompt-editor/world";
import { exportName, importReportLines, mergeLog } from "./prompt-editor/report";

export type { PresetEntry, LibraryPack, PresetBucket, PresetPreview, LibraryMergeResult } from "./prompt-editor/preset-rules";
export type { ImportedPreset, ParseResult } from "./prompt-editor/preset-import";
export type { ExamplePair, ExampleParse, CardSpec, ImportedCard, ImportReport, BoundLoreRow, CardPack } from "./prompt-editor/cards";
export type { PngPorts } from "./prompt-editor/png";
export type { ImportSummaryInput } from "./prompt-editor/report";

/* ── Public rules ──────────────────────────────────────────────────────────────────────────── */

export const pePresetsFrom = presetsFrom;
export const peSortByOrder = sortByOrder;
export const peGroupBuckets = groupBuckets;
export const pePresetPreview = presetPreview;
export const peNextOrder = nextOrder;
export const pePresetCreate = presetCreate;
export const pePresetEdit = presetEdit;
export const pePresetToggle = presetToggle;
export const pePresetRemove = presetRemove;
export const pePresetMove = presetMove;
export const pePresetDrop = presetDrop;
export const peGroupRemove = groupRemove;
export const peGroupCount = groupCount;
export const peMergeLibrary = mergeLibrary;
export const peReloadFromLibrary = reloadFromLibrary;
export const peLibraryOwnedCount = libraryOwnedCount;
export const peParseSillyTavernPreset = parseSillyTavernPreset;
export const peParsePresetImport = parsePresetImport;
export const peAppendImported = appendImported;
export const peNormalizeJsonSource = normalizeJsonSource;
export const peParseExamples = parseExamples;
export const peCardFromSillyTavern = cardFromSillyTavern;
export const peCardToV2 = cardToV2;
export const peCardsFromAny = cardsFromAny;
export const peCharSummary = charSummary;
export const peCardsWithBook = cardsWithBook;
export const peCharSaveFields = charSaveFields;
export const pePngTextChunks = pngTextChunks;
export const pePngCardToJson = pngCardToJson;
export const peWorldSummary = worldSummary;
export const peWorldSorted = worldSorted;
export const peWorldSaveFields = worldSaveFields;
export const peImportReportLines = importReportLines;
export const peExportName = exportName;
export const peMergeLog = mergeLog;

/* ── Browser assembly ─────────────────────────────────────────────────────────────────────── */

/** The four controls the adapter publishes under the frozen facade. */
export interface PromptEditorProduct {
  open(tabId?: string): void;
  close(): void;
  switchTab(tabId: string): void;
  refresh(): void;
}

/**
 * Mount the editor: the shell, the three panes and the library alignment.
 *
 * The shell is built first so its tab strip can dispatch, then the panes are created and handed to
 * it through the `late` table (the shell never imports a sibling). The boot order mirrors the old
 * IIFE: entry button → the two channel listeners → the library alignment, which waits for
 * DOMContentLoaded when the document is still parsing.
 * @param deps - platform and service ports resolved by the adapter.
 * @returns The facade members the adapter publishes.
 */
function initPromptEditor(deps: PromptEditorDeps): PromptEditorProduct {
  const state = createPromptEditorState();
  const late: PromptEditorLate = {};
  const presets = createPresetPort(deps);
  const exporter = createEditorExport(deps);
  const library = createEditorLibrary(deps, state, presets);
  const shell = createEditorShell(deps, state, late);
  const presetPane = createPresetPane(deps, state, presets, library, exporter);
  const characterPane = createCharacterPane(deps, exporter);
  const worldPane = createWorldPane(deps, exporter);
  late.renderPresetTab = presetPane.renderPresetTab;
  late.renderCharacterTab = characterPane.renderCharacterTab;
  late.renderWorldTab = worldPane.renderWorldTab;
  shell.start();
  // Align once on open. Reaching this point means unlocked: the entry button itself is data-nsfw.
  if (deps.dom.doc.readyState === "loading") {
    deps.dom.doc.addEventListener("DOMContentLoaded", function () {
      library.syncLibraryIfNeeded(true);
    });
  } else {
    library.syncLibraryIfNeeded(true);
  }
  return { open: shell.open, close: shell.close, switchTab: shell.switchTab, refresh: shell.refresh };
}
