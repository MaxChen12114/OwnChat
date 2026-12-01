/**
 * Journal state, resume reads and the per-call port bridges.
 *
 * The journal answers one question: which steps already completed, and what did they capture. A
 * resumed run must not create a second KV namespace, so every capture its completed steps
 * declared must be present before the run continues. Port calls go through these thin bridges so
 * a missing or throwing port is data (a warning) rather than an exception escaping the executor.
 * @module services/platform/deployer/journal
 */

import type { DeployEvent, DeployEventType, DeployIssue, DeployJournalState, DeployPack, DeployStep, DeployStepRecord } from "../deployer";
import { arrOf, hasOwn, recOf, strOf, stringRecord } from "./values";

export function emptyState(packId: string, at: number): DeployJournalState {
  return { packId: packId, version: 1, startedAt: at, updatedAt: at, completed: [] };
}

export function stateFrom(raw: unknown, packId: string): DeployJournalState | null {
  const o = recOf(raw);
  if (strOf(o.packId) !== packId) return null;
  if (o.version !== 1) return null;
  const completedRaw = arrOf(o.completed);
  const completed: DeployStepRecord[] = [];
  for (let i = 0; i < completedRaw.length; i++) {
    const record = recOf(completedRaw[i]);
    const stepId = strOf(record.stepId).trim();
    if (!stepId) return null;
    const captures = stringRecord(record.captures);
    completed.push({ stepId: stepId, at: Number(record.at) || 0, captures: captures });
  }
  return {
    packId: packId,
    version: 1,
    startedAt: Number(o.startedAt) || 0,
    updatedAt: Number(o.updatedAt) || 0,
    completed: completed,
    failedStep: strOf(o.failedStep) || undefined,
    resultProfile: strOf(o.resultProfile) || undefined,
    baseUrl: strOf(o.baseUrl) || undefined,
  };
}

/** A resumed journal must carry every capture its completed steps declared; a missing one would
 * interpolate as an empty string and could hit the wrong remote resource (e.g. DELETE .../).
 * Refusing the run is the loud answer. */
export function validateStateCaptures(pack: DeployPack, state: DeployJournalState): DeployIssue[] {
  const errors: DeployIssue[] = [];
  const byId: Record<string, DeployStep> = {};
  for (let i = 0; i < pack.steps.length; i++) byId[pack.steps[i].id] = pack.steps[i];
  for (let i = 0; i < state.completed.length; i++) {
    const record = state.completed[i];
    const step = byId[record.stepId];
    if (!step || !step.capture) continue;
    const keys = Object.keys(step.capture);
    for (let k = 0; k < keys.length; k++) {
      if (!hasOwn(record.captures, keys[k])) {
        errors.push({ code: "BAD_RESUME_CAPTURE", stepId: record.stepId, message: "续跑日志缺少 capture: " + keys[k] });
      }
    }
  }
  return errors;
}

export function capturesUpTo(state: DeployJournalState): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < state.completed.length; i++) {
    const captures = state.completed[i].captures;
    const keys = Object.keys(captures);
    for (let k = 0; k < keys.length; k++) out[keys[k]] = captures[keys[k]];
  }
  return out;
}

export function eventOf(type: DeployEventType, packId: string, at: number, extra: Partial<DeployEvent>): DeployEvent {
  return {
    type: type,
    packId: packId,
    stepId: extra.stepId,
    index: extra.index,
    total: extra.total,
    title: extra.title,
    message: extra.message,
    at: at,
  };
}

export function nowOf(ports: Record<string, unknown>): number {
  const fn = ports.now;
  if (typeof fn === "function") {
    try {
      const value = Number(Reflect.apply(fn, ports, []));
      if (Number.isFinite(value)) return value;
    } catch (e) {
      // Fall through to wall clock; a broken clock port must not stop a deploy.
    }
  }
  return Date.now();
}

export function emit(ports: Record<string, unknown>, event: DeployEvent): void {
  const fn = ports.onEvent;
  if (typeof fn !== "function") return;
  try { Reflect.apply(fn, ports, [event]); } catch (e) { /* an observer failure must not stop the run */ }
}

export function callPort(ports: Record<string, unknown>, key: string, arg: unknown): Promise<unknown> | null {
  const fn = ports[key];
  if (typeof fn !== "function") return null;
  try {
    return Promise.resolve(Reflect.apply(fn, ports, [arg]));
  } catch (e) {
    return Promise.reject(e);
  }
}

export function journalPort(ports: Record<string, unknown>): Record<string, unknown> {
  return recOf(ports.journal);
}

export async function journalSave(ports: Record<string, unknown>, state: DeployJournalState): Promise<boolean> {
  const journal = journalPort(ports);
  const fn = journal.save;
  if (typeof fn !== "function") return true;
  try {
    await Reflect.apply(fn, journal, [state]);
    return true;
  } catch (e) {
    return false;
  }
}

export function aborted(signal: unknown): boolean {
  if (!signal || typeof signal !== "object") return false;
  try {
    return Reflect.get(signal, "aborted") === true;
  } catch (e) {
    return false;
  }
}
