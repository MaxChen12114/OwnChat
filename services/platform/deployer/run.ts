/**
 * The run loop: ordered steps, resumable journal, hard stop on a failed verify.
 *
 * Nothing here is a closure over page state — the pack, inputs, ports and options all arrive per
 * call, which is what lets the same executor run in a browser, a Node test and the desktop shell.
 * @module services/platform/deployer/run
 */

import type { DeployIssue, DeployJournalState, DeployRunResult, DeployStepRecord } from "../deployer";
import { executeStep } from "./execute";
import type { StepOutcome } from "./execute";
import {
  aborted,
  capturesUpTo,
  emit,
  emptyState,
  eventOf,
  journalPort,
  journalSave,
  nowOf,
  stateFrom,
  validateStateCaptures,
} from "./journal";
import { planEntries } from "./plan";
import { validateInputsOf, validatePackOf } from "./validate";
import { messageOf, recOf, strOf } from "./values";

export async function runDeploy(packInput: unknown, inputs: unknown, portsInput: unknown, optsInput?: unknown): Promise<DeployRunResult> {
  const ports = recOf(portsInput);
  const opts = recOf(optsInput);
  const now = nowOf(ports);
  const validation = validatePackOf(packInput);
  if (!validation.ok || !validation.pack) {
    return {
      ok: false,
      packId: strOf(recOf(packInput).id),
      stopReason: "invalid",
      state: emptyState(strOf(recOf(packInput).id), now),
      errors: validation.errors,
      warnings: validation.warnings,
    };
  }
  const pack = validation.pack;
  const inputValidation = validateInputsOf(pack, inputs);
  if (!inputValidation.ok) {
    return {
      ok: false,
      packId: pack.id,
      stopReason: "invalid",
      state: emptyState(pack.id, now),
      errors: inputValidation.errors,
      warnings: inputValidation.warnings,
    };
  }
  const values = inputValidation.values;
  const warnings: DeployIssue[] = inputValidation.warnings.slice();

  if (opts.dryRun === true) {
    return {
      ok: true,
      packId: pack.id,
      stopReason: "dry_run",
      state: emptyState(pack.id, now),
      planned: planEntries(pack, values),
      errors: [],
      warnings: warnings,
    };
  }

  // Resume: explicit state wins; otherwise the journal may hold a previous run.
  let state = emptyState(pack.id, now);
  const explicit = opts.resume === undefined ? null : stateFrom(opts.resume, pack.id);
  if (explicit) {
    state = explicit;
  } else if (opts.resume !== undefined) {
    warnings.push({ code: "BAD_RESUME", message: "恢复状态与部署包不匹配，已从头开始" });
  } else {
    const journal = journalPort(ports);
    if (typeof journal.load === "function") {
      let loaded: unknown;
      try { loaded = await Reflect.apply(journal.load, journal, [pack.id]); } catch (e) {
        warnings.push({ code: "JOURNAL_LOAD_FAILED", message: "读取部署日志失败：" + messageOf(e) });
      }
      const fromJournal = loaded === undefined || loaded === null ? null : stateFrom(loaded, pack.id);
      if (fromJournal) state = fromJournal;
      else if (loaded != null) warnings.push({ code: "BAD_JOURNAL", message: "部署日志与当前包不匹配，已从头开始" });
    }
  }

  const resumeErrors = validateStateCaptures(pack, state);
  if (resumeErrors.length) {
    return { ok: false, packId: pack.id, stopReason: "invalid", state: state, errors: resumeErrors, warnings: warnings };
  }
  const completed: Record<string, boolean> = {};
  for (let i = 0; i < state.completed.length; i++) completed[state.completed[i].stepId] = true;
  const vars = Object.assign({}, values, capturesUpTo(state));

  emit(ports, eventOf("run/start", pack.id, now, { message: state.completed.length ? "从第 " + (state.completed.length + 1) + " 步继续" : "" }));

  for (let i = 0; i < pack.steps.length; i++) {
    const step = pack.steps[i];
    if (aborted(opts.signal)) {
      emit(ports, eventOf("run/end", pack.id, now, { message: "已取消" }));
      return { ok: false, packId: pack.id, stopReason: "aborted", state: state, errors: [], warnings: warnings };
    }
    if (completed[step.id]) {
      emit(ports, eventOf("step/skip", pack.id, now, { stepId: step.id, index: i, total: pack.steps.length, title: step.title, message: "已完成" }));
      continue;
    }
    if (step.when) {
      const gate = strOf(vars[step.when]).trim();
      if (!gate) {
        emit(ports, eventOf("step/skip", pack.id, now, { stepId: step.id, index: i, total: pack.steps.length, title: step.title, message: "when:" + step.when + " 为空" }));
        continue;
      }
    }
    emit(ports, eventOf("step/start", pack.id, now, { stepId: step.id, index: i, total: pack.steps.length, title: step.title }));
    let outcome: StepOutcome;
    try {
      outcome = await executeStep(pack, step, vars, ports);
    } catch (e) {
      outcome = { captures: {}, error: messageOf(e) };
    }
    if (outcome.error) {
      const failed: DeployJournalState = {
        packId: pack.id,
        version: 1,
        startedAt: state.startedAt || now,
        updatedAt: now,
        completed: state.completed,
        failedStep: step.id,
        resultProfile: pack.resultProfile,
        baseUrl: strOf(vars.baseUrl),
      };
      state = failed;
      if (!(await journalSave(ports, state))) {
        warnings.push({ code: "JOURNAL_SAVE_FAILED", message: "部署日志写入失败（续跑将不可用）" });
        emit(ports, eventOf("journal/error", pack.id, now, { stepId: step.id, message: "部署日志写入失败" }));
      }
      emit(ports, eventOf(outcome.verifyFailed ? "verify/fail" : "step/error", pack.id, now, {
        stepId: step.id,
        index: i,
        total: pack.steps.length,
        title: step.title,
        message: outcome.error,
      }));
      emit(ports, eventOf("run/end", pack.id, now, { message: outcome.error }));
      return {
        ok: false,
        packId: pack.id,
        stopReason: outcome.verifyFailed ? "verify_failed" : "step_failed",
        state: state,
        errors: [{ code: outcome.verifyFailed ? "VERIFY_FAILED" : "STEP_FAILED", stepId: step.id, message: outcome.error }],
        warnings: warnings,
        failedStep: step.id,
      };
    }
    const record: DeployStepRecord = { stepId: step.id, at: now, captures: outcome.captures };
    state = {
      packId: pack.id,
      version: 1,
      startedAt: state.startedAt || now,
      updatedAt: now,
      completed: state.completed.concat([record]),
      failedStep: undefined,
      resultProfile: pack.resultProfile,
      baseUrl: outcome.baseUrl || state.baseUrl || strOf(vars.baseUrl),
    };
    const keys = Object.keys(outcome.captures);
    for (let k = 0; k < keys.length; k++) vars[keys[k]] = outcome.captures[keys[k]];
    if (!(await journalSave(ports, state))) {
      warnings.push({ code: "JOURNAL_SAVE_FAILED", message: "部署日志写入失败（续跑将不可用）" });
      emit(ports, eventOf("journal/error", pack.id, now, { stepId: step.id, message: "部署日志写入失败" }));
    }
    emit(ports, eventOf("step/end", pack.id, now, {
      stepId: step.id,
      index: i,
      total: pack.steps.length,
      title: step.title,
      message: keys.length ? "captured " + keys.join(",") : "",
    }));
  }

  emit(ports, eventOf("run/end", pack.id, now, { message: "部署完成" }));
  return { ok: true, packId: pack.id, stopReason: "done", state: state, errors: [], warnings: warnings };
}
