// tooling/l0/wiring/tools.js — browser adapter for services/tools/agent/tools.ts.
//
// The product owns every schema, every gate and every tool body (the host plus the seven domain
// factories beside it); this file is its only browser exit. It resolves the page ports once — that
// resolver is the slice's single global reader — builds one bundle, and publishes the frozen name
// the rest of the app already uses.
//
// Why exactly this shape: `OwnChatTools` is a contract read by name from three places (registry.js's
// SHELLS table, agent-reach's fallback set and app.js's health probe), so the adapter keeps
// `{ defineTools, buildRegistry }` and adds nothing else to the page.
const toolsBundle = createToolsBundle(resolveToolsDeps())

window.OwnChatTools = { defineTools: toolsBundle.defineTools, buildRegistry: toolsBundle.buildRegistry }

import type * as AgentTools from "../../../services/tools/agent/tools.ts";
import type * as ToolsDeps from "../../../services/tools/agent/tools/deps.ts";
declare const createToolsBundle: typeof AgentTools.createToolsBundle;
declare const resolveToolsDeps: typeof ToolsDeps.resolveToolsDeps;
export type {};
