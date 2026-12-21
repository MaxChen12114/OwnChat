/**
 * services/ui/deferred-entry.ts — the user-entry list for the deferred boot layer.
 *
 * Why this exists: settings / prompt editor / agent control console (plus the backup + deployer
 * services the settings cards mount through) are no longer in the critical boot row (2026-12-16 boot
 * 分层). Their buttons are static DOM, but their modules load on first use. The wiring next to this
 * file owns the click gate: first click → `deferredBoot.load(group)` → replay the action; a second
 * click while the group is loading is swallowed.
 *
 * Where the group members live: tooling/l0/scripts.json. An entry marked `"d": 1` carries `"g"` (the
 * group it belongs to), and the generated loader expands a group name to its members in manifest
 * order. This file therefore lists **only the groups a user can enter**; adding a module to the
 * settings group is one edit in scripts.json, not a second list here. Every group name that appears
 * in scripts.json must appear below (test/l0-deferred.test.mjs locks it), so a deferred module cannot
 * ship without a way to load it.
 *
 * The click gate binds at script evaluation, not at DOMContentLoaded: it is one capture-phase
 * delegation on `document`, so a target parsed later still reaches it. It also runs before the shell
 * (manifest item 4, shell item 5), so "shell visible" always implies "the gate is listening" — the
 * shell is visible at ~1s while `load` waits for 200+ scripts (~7s). See
 * tooling/l0/wiring/deferred-entry.ts.
 *
 * Non-negotiable: the loader stays `async=false` + document order (tooling/boot.ts). A
 * module/dynamic-import shortcut would default to async and replay the 2026-12-06 incident where the
 * shell ran before hostApi existed.
 * @module services/ui/deferred-entry
 */

/** Deferred groups that have a user entry (settings gear, prompt editor button, agent control button). */
const DEFERRED_TRIGGER_GROUPS: Readonly<Record<string, string>> = {
  settings: "settings",
  promptEditor: "promptEditor",
  agentControl: "agentControl",
};
