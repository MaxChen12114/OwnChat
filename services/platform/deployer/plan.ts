/**
 * Plan rendering and variable interpolation.
 *
 * Dry run is the same code path with every port replaced by a preview: the pack is resolved, the
 * variables interpolated, and each action rendered with secret values masked. `planDeploy` is also
 * what `run(dryRun: true)` returns as its planned entries, so the two can never disagree.
 * @module services/platform/deployer/plan
 */

import type { DeployAction, DeployPack, DeployPlanEntry, DeployPlanResult } from "../deployer";
import { validateInputsOf, validatePackOf } from "./validate";
import {
  REF_RE,
  arrOf,
  hasOwn,
  isPlainObject,
  methodOf,
  recOf,
  strOf,
  stringRecord,
} from "./values";

export function secretIdsOf(pack: DeployPack): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (let i = 0; i < pack.inputs.length; i++) if (pack.inputs[i].kind === "secret") out[pack.inputs[i].id] = true;
  return out;
}

/**
 * Replace `{{name}}` from vars. `mask` makes secret refs render as `***`; `allowMissing` leaves
 * unknown refs untouched (used by the pre-run preview, where captures do not exist yet).
 */
export function interpolate(text: string, vars: Record<string, string>, mask: Record<string, boolean>, allowMissing: boolean): string {
  return text.replace(REF_RE, function (whole: string, name: string) {
    const key = name.trim();
    if (!hasOwn(vars, key)) return allowMissing ? whole : "";
    if (mask[key]) return "***";
    return vars[key];
  });
}

/** Deep interpolation for bodies/arg arrays; keeps numbers and booleans untouched. */
export function interpolateDeep(value: unknown, vars: Record<string, string>, mask: Record<string, boolean>, allowMissing: boolean): unknown {
  if (typeof value === "string") return interpolate(value, vars, mask, allowMissing);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i++) out.push(interpolateDeep(value[i], vars, mask, allowMissing));
    return out;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) out[keys[i]] = interpolateDeep(value[keys[i]], vars, mask, allowMissing);
    return out;
  }
  return value;
}

export function interpolateRecord(source: Readonly<Record<string, string>> | undefined, vars: Record<string, string>, mask: Record<string, boolean>, allowMissing: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  if (!source) return out;
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) out[keys[i]] = interpolate(source[keys[i]], vars, mask, allowMissing);
  return out;
}

export function previewOf(action: DeployAction, vars: Record<string, string>, mask: Record<string, boolean>): string {
  if (action.kind === "http") {
    const method = methodOf(action.method);
    const url = interpolate(strOf(action.url), vars, mask, true);
    const body = action.body === undefined ? "" : " body=" + JSON.stringify(interpolateDeep(action.body, vars, mask, true));
    return method + " " + url + (body.length > 220 ? body.slice(0, 220) + "…" : body);
  }
  if (action.kind === "command") {
    const args = arrOf(action.args).map((a) => interpolate(strOf(a), vars, mask, true)).join(" ");
    const envKeys = Object.keys(stringRecord(action.env));
    const env = envKeys.length ? " env={" + envKeys.join(",") + "}" : "";
    const stdin = strOf(action.stdin) ? " stdin=<secret>" : "";
    return strOf(action.command) + (args ? " " + args : "") + env + stdin;
  }
  return "profile → " + strOf(action.profile) + (action.baseUrl ? " (" + interpolate(strOf(action.baseUrl), vars, mask, true) + ")" : "");
}

export function planEntries(pack: DeployPack, values: Record<string, string>): DeployPlanEntry[] {
  const mask = secretIdsOf(pack);
  const entries: DeployPlanEntry[] = [];
  for (let i = 0; i < pack.steps.length; i++) {
    const step = pack.steps[i];
    if (step.when && !strOf(values[step.when]).trim()) {
      entries.push({
        stepId: step.id,
        title: step.title,
        kind: step.kind,
        preview: "",
        skipped: "when:" + step.when + " 为空",
        secret: !!step.secret,
        note: step.note,
      });
      continue;
    }
    entries.push({
      stepId: step.id,
      title: step.title,
      kind: step.kind,
      preview: previewOf(step.action, values, mask),
      inverse: step.inverse ? previewOf(step.inverse, values, mask) : (step.irreversible ? "(不可回滚)" : undefined),
      secret: !!step.secret,
      note: step.note,
    });
  }
  return entries;
}

/** Validate the pack and its inputs, then render every step (dry run never calls a port). */
export function planDeploy(packInput: unknown, inputs: unknown): DeployPlanResult {
  const validation = validatePackOf(packInput);
  if (!validation.ok || !validation.pack) {
    return { ok: false, packId: strOf(recOf(packInput).id), entries: [], errors: validation.errors, warnings: validation.warnings };
  }
  const inputValidation = validateInputsOf(validation.pack, inputs);
  if (!inputValidation.ok) {
    return { ok: false, packId: validation.pack.id, entries: [], errors: inputValidation.errors, warnings: inputValidation.warnings };
  }
  return {
    ok: true,
    packId: validation.pack.id,
    entries: planEntries(validation.pack, inputValidation.values),
    errors: [],
    warnings: inputValidation.warnings,
  };
}
