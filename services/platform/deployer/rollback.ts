/**
 * Rollback: walk the COMPLETED steps backwards and run their inverses.
 *
 * Reverse order is the only order that can undo nested resources (a namespace after its keys, a
 * database after the script that used it). Steps without an inverse, and steps the pack no longer
 * carries, are reported as skipped with a reason instead of silently ignored; the first failed
 * inverse stops the walk because later deletes may depend on it.
 * @module services/platform/deployer/rollback
 */

import type { DeployRollbackEntry, DeployRollbackResult, DeployRollbackSkip, DeployStep } from "../deployer";
import { executeInverse } from "./execute";
import {
  aborted,
  emit,
  eventOf,
  journalPort,
  nowOf,
  stateFrom,
  validateStateCaptures,
} from "./journal";
import { previewOf, secretIdsOf } from "./plan";
import { validateInputsOf, validatePackOf } from "./validate";
import { messageOf, recOf, strOf } from "./values";

export async function rollbackDeploy(
  packInput: unknown,
  stateInput: unknown,
  inputs: unknown,
  portsInput: unknown,
  optsInput?: unknown,
): Promise<DeployRollbackResult> {
  const ports = recOf(portsInput);
  const opts = recOf(optsInput);
  const now = nowOf(ports);
  const validation = validatePackOf(packInput);
  if (!validation.ok || !validation.pack) {
    return { ok: false, packId: strOf(recOf(packInput).id), stopReason: "invalid", ran: [], skipped: [], errors: validation.errors };
  }
  const pack = validation.pack;
  const state = stateFrom(stateInput, pack.id);
  if (!state) {
    return {
      ok: false,
      packId: pack.id,
      stopReason: "invalid",
      ran: [],
      skipped: [],
      errors: [{ code: "BAD_STATE", message: "回滚状态与部署包不匹配" }],
    };
  }
  const inputValidation = validateInputsOf(pack, inputs);
  if (!inputValidation.ok) {
    return { ok: false, packId: pack.id, stopReason: "invalid", ran: [], skipped: [], errors: inputValidation.errors };
  }
  const stateErrors = validateStateCaptures(pack, state);
  if (stateErrors.length) {
    return { ok: false, packId: pack.id, stopReason: "invalid", ran: [], skipped: [], errors: stateErrors };
  }
  const byId: Record<string, DeployStep> = {};
  for (let i = 0; i < pack.steps.length; i++) byId[pack.steps[i].id] = pack.steps[i];

  // Snapshot the variables visible to each completed step, in completion order.
  const varsAt: Record<string, string>[] = [];
  let running: Record<string, string> = Object.assign({}, inputValidation.values);
  for (let i = 0; i < state.completed.length; i++) {
    varsAt.push(Object.assign({}, running));
    const captures = state.completed[i].captures;
    const keys = Object.keys(captures);
    for (let k = 0; k < keys.length; k++) running[keys[k]] = captures[keys[k]];
  }

  const ran: DeployRollbackEntry[] = [];
  const skipped: DeployRollbackSkip[] = [];
  const mask = secretIdsOf(pack);
  emit(ports, eventOf("rollback/start", pack.id, now, { total: state.completed.length }));
  for (let i = state.completed.length - 1; i >= 0; i--) {
    if (aborted(opts.signal)) {
      return { ok: false, packId: pack.id, stopReason: "rollback_failed", ran: ran, skipped: skipped, errors: [{ code: "ABORTED", message: "回滚已取消" }] };
    }
    const record = state.completed[i];
    const step = byId[record.stepId];
    if (!step) {
      skipped.push({ stepId: record.stepId, reason: "步骤已从部署包移除" });
      emit(ports, eventOf("rollback/skip", pack.id, now, { stepId: record.stepId, message: "步骤已从部署包移除" }));
      continue;
    }
    if (!step.inverse) {
      skipped.push({ stepId: step.id, reason: step.irreversible ? "标记为不可回滚" : "没有 inverse" });
      emit(ports, eventOf("rollback/skip", pack.id, now, { stepId: step.id, message: "不可回滚" }));
      continue;
    }
    const vars = Object.assign({}, varsAt[i], record.captures);
    const preview = previewOf(step.inverse, vars, mask);
    emit(ports, eventOf("step/start", pack.id, now, { stepId: step.id, index: i, total: state.completed.length, title: "回滚：" + step.title, message: preview }));
    let error = "";
    try {
      error = await executeInverse(pack.id, step.inverse, vars, ports);
    } catch (e) {
      error = messageOf(e);
    }
    if (error) {
      emit(ports, eventOf("step/error", pack.id, now, { stepId: step.id, message: error }));
      emit(ports, eventOf("rollback/end", pack.id, now, { message: "回滚中断：" + error }));
      return {
        ok: false,
        packId: pack.id,
        stopReason: "rollback_failed",
        ran: ran,
        skipped: skipped,
        errors: [{ code: "ROLLBACK_FAILED", stepId: step.id, message: error }],
      };
    }
    ran.push({ stepId: step.id, inverse: preview });
    emit(ports, eventOf("step/end", pack.id, now, { stepId: step.id, title: "回滚：" + step.title }));
  }
  const journal = journalPort(ports);
  if (typeof journal.clear === "function") {
    try { await Reflect.apply(journal.clear, journal, [pack.id]); } catch (e) { /* the rollback itself succeeded */ }
  }
  emit(ports, eventOf("rollback/end", pack.id, now, { message: "回滚完成" }));
  return { ok: true, packId: pack.id, stopReason: "done", ran: ran, skipped: skipped, errors: [] };
}
