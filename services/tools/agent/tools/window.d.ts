/**
 * Window augmentation for the tools slice.
 *
 * deps.ts is the single file allowed to name a page service, and this declaration is how it does
 * so without a cast: every member is optional because the sibling classic script may not have
 * loaded yet (the ports re-check per call). Declaring the shape here means a renamed global is a
 * type error at the one place that names it, not an `undefined` at the first tool call.
 *
 * `typeof import(...)` keeps this file free of runtime imports: it is a declaration only, erased
 * before emission, and nothing here reaches the product.
 *
 * @module services/tools/agent/tools/window
 */
import type { AppFacade as ToolsAppFacade, DevFacade, PromptEditorFacade } from "./deps";

declare global {
  interface Window {
    // Factories published by the sibling tool-family artifacts.
    createImageTools?: typeof import("../image/index").createImageTools;
    createCostTools?: typeof import("../cost/index").createCostTools;
    createSpeakTools?: typeof import("../speak/index").createSpeakTools;
    createSkillTools?: typeof import("../skill/index").createSkillTools;
    createChoicesTools?: typeof import("../choices/index").createChoicesTools;
    createCharacterTools?: typeof import("../character/index").createCharacterTools;
    createCardTools?: typeof import("../cards/index").createCardTools;
    createThemeTools?: typeof import("../theme/index").createThemeTools;
    createHistoryTools?: typeof import("../history/index").createHistoryTools;
    createVideoStoryTools?: typeof import("../video/index").createVideoStoryTools;
    createSubagent?: typeof import("../subagent/index").createSubagent;

    // Classic facades: the subset each tool family reads, never the module's whole surface.
    costSvc?: import("../cost/index").CostFacade;
    /** Publishes both the affection writer and the card CRUD surface; see ToolsServices.character. */
    presetStore?: import("../cards/index").PresetStore;
    imageChannelsSvc?: import("../../../image/channels").Channels;
    /** The tools slice's subset plus the page facade the chat shell publishes under the same name
     *  (updateSpacer, sendOne, …) — one object, two declared faces. The literal also carries the
     *  members no slice narrows (continueGroupChat, injectModeratorMsg, …), hence the open tail. */
    appSvc?: ToolsAppFacade & AppFacade & Record<string, unknown>;
    devSvc?: DevFacade;
    __promptEditor?: PromptEditorFacade;
    AgentReach?: unknown;
    /** Deferred-layer loader published by tooling/boot.ts (DEFERRED_LOADER_BODY) and registered
     *  under the same name in core/host-api.compat.ts SERVICE_CONTRACTS; deps.ts reads it through
     *  hostApi.service("deferredBoot"). Only the member a tool body calls is declared here — the
     *  loader's own isLoaded/ids surface stays described by its source. */
    deferredBoot?: { load(group: string): Promise<unknown> };
  }
}

export {};
