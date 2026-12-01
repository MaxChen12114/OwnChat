/**
 * Step execution: one action over the caller's ports, plus the inverse used by rollback.
 *
 * Everything here returns data — captures, a base URL, or an error string. Events are the caller's
 * job, so execution stays testable without an observer. `verify` failures carry `verifyFailed` so
 * the run stops with the verify reason instead of a generic step failure, and a capture that does
 * not resolve is an error rather than an empty string (a wrong DELETE target is worse than a stop).
 * @module services/platform/deployer/execute
 */

import type {
  DeployAction,
  DeployCommandCall,
  DeployHandoffCall,
  DeployHttpCall,
  DeployPack,
  DeployStep,
} from "../deployer";
import { callPort } from "./journal";
import { interpolate, interpolateDeep, interpolateRecord } from "./plan";
import {
  DEFAULT_EXPECT,
  arrOf,
  expectOf,
  jsonSubset,
  messageOf,
  methodOf,
  readPath,
  recOf,
  strOf,
  timeoutOf,
} from "./values";

export interface StepOutcome {
  readonly captures: Record<string, string>;
  readonly error?: string;
  readonly verifyFailed?: boolean;
  readonly baseUrl?: string;
}

/** Execute one step. Everything it returns is data; events are emitted by the caller. */
export async function executeStep(
  pack: DeployPack,
  step: DeployStep,
  vars: Record<string, string>,
  ports: Record<string, unknown>,
): Promise<StepOutcome> {
  const action = step.action;
  if (action.kind === "profile") {
    const baseUrl = interpolate(strOf(action.baseUrl), vars, {}, false);
    const call: DeployHandoffCall = {
      packId: pack.id,
      profile: strOf(action.profile),
      baseUrl: baseUrl,
    };
    const promise = callPort(ports, "handoff", call);
    if (promise === null) return { captures: {}, error: "handoff 通道未接线" };
    try { await promise; } catch (e) { return { captures: {}, error: "回填 profile 失败：" + messageOf(e) }; }
    return { captures: {}, baseUrl: baseUrl };
  }
  if (action.kind === "command") {
    const call: DeployCommandCall = {
      command: interpolate(strOf(action.command), vars, {}, false),
      args: arrOf(action.args).map((a) => interpolate(strOf(a), vars, {}, false)),
      env: interpolateRecord(action.env, vars, {}, false),
      stdin: interpolate(strOf(action.stdin), vars, {}, false),
      cwd: interpolate(strOf(action.cwd), vars, {}, false),
      timeoutMs: timeoutOf(action.timeoutMs),
    };
    const promise = callPort(ports, "command", call);
    if (promise === null) return { captures: {}, error: "命令通道未接线（桌面端命令端口尚未提供）" };
    let rawResult: unknown;
    try { rawResult = await promise; } catch (e) { return { captures: {}, error: "命令执行失败：" + messageOf(e) }; }
    const result = recOf(rawResult);
    const code = Number(result.code);
    if (!Number.isFinite(code) || code !== 0) {
      return { captures: {}, error: "命令退出码 " + String(result.code) + (result.stderr ? "：" + strOf(result.stderr) : "") };
    }
    const captures: Record<string, string> = {};
    const capture = recOf(step.capture);
    const keys = Object.keys(capture);
    for (let i = 0; i < keys.length; i++) {
      const path = strOf(capture[keys[i]]);
      const value = path === "stdout" ? result.stdout : readPath(result, path);
      if (value === undefined) return { captures: {}, error: "capture " + keys[i] + " 未命中路径 " + path };
      captures[keys[i]] = strOf(value);
    }
    return { captures: captures };
  }

  // http / verify
  const method = methodOf(action.method);
  const url = interpolate(strOf(action.url), vars, {}, false);
  const headers = interpolateRecord(action.headers, vars, {}, false);
  const bodyValue = action.body === undefined ? null : interpolateDeep(action.body, vars, {}, false);
  const body = bodyValue === null ? null : JSON.stringify(bodyValue);
  const call: DeployHttpCall = {
    method: method,
    url: url,
    headers: headers,
    body: body,
    timeoutMs: timeoutOf(action.timeoutMs),
  };
  const promise = callPort(ports, "http", call);
  if (promise === null) return { captures: {}, error: "HTTP 通道未接线" };
  let rawResponse: unknown;
  try { rawResponse = await promise; } catch (e) { return { captures: {}, error: "HTTP 请求失败：" + messageOf(e) }; }
  const response = recOf(rawResponse);
  const status = Number(response.status);
  const expect = expectOf(action.expect) || DEFAULT_EXPECT.slice();
  if (!Number.isFinite(status) || expect.indexOf(status) < 0) {
    return { captures: {}, error: method + " " + url + " 返回 " + String(response.status) + "（期望 " + expect.join("/") + "）" };
  }
  const text = strOf(response.body);
  let parsedBody: unknown = undefined;
  if (text) {
    try { parsedBody = JSON.parse(text); } catch (e) {
      if (step.kind === "verify" || action.expectJson !== undefined) return { captures: {}, error: "响应不是 JSON", verifyFailed: step.kind === "verify" };
    }
  }
  if (step.kind === "verify" && action.expectJson !== undefined) {
    if (!jsonSubset(parsedBody, action.expectJson)) {
      return { captures: {}, error: "verify 响应不匹配期望 JSON", verifyFailed: true };
    }
  }
  const captures: Record<string, string> = {};
  const capture = recOf(step.capture);
  const keys = Object.keys(capture);
  for (let i = 0; i < keys.length; i++) {
    const path = strOf(capture[keys[i]]);
    const value = readPath(parsedBody, path);
    if (value === undefined) return { captures: {}, error: "capture " + keys[i] + " 未命中路径 " + path };
    captures[keys[i]] = strOf(value);
  }
  return { captures: captures };
}

/** Execute one inverse action during rollback (no captures; its vars were snapshotted). */
export async function executeInverse(
  packId: string,
  action: DeployAction,
  vars: Record<string, string>,
  ports: Record<string, unknown>,
): Promise<string> {
  if (action.kind === "profile") {
    const call: DeployHandoffCall = {
      packId: packId,
      profile: strOf(action.profile),
      baseUrl: interpolate(strOf(action.baseUrl), vars, {}, false),
    };
    const promise = callPort(ports, "handoff", call);
    if (promise === null) return "handoff 通道未接线";
    try { await promise; } catch (e) { return "回填 profile 失败：" + messageOf(e); }
    return "";
  }
  if (action.kind === "command") {
    const call: DeployCommandCall = {
      command: interpolate(strOf(action.command), vars, {}, false),
      args: arrOf(action.args).map((a) => interpolate(strOf(a), vars, {}, false)),
      env: interpolateRecord(action.env, vars, {}, false),
      stdin: interpolate(strOf(action.stdin), vars, {}, false),
      cwd: interpolate(strOf(action.cwd), vars, {}, false),
      timeoutMs: timeoutOf(action.timeoutMs),
    };
    const promise = callPort(ports, "command", call);
    if (promise === null) return "命令通道未接线";
    let rawResult: unknown;
    try { rawResult = await promise; } catch (e) { return messageOf(e); }
    const code = Number(recOf(rawResult).code);
    return code === 0 ? "" : "命令退出码 " + String(code);
  }
  const call: DeployHttpCall = {
    method: methodOf(action.method),
    url: interpolate(strOf(action.url), vars, {}, false),
    headers: interpolateRecord(action.headers, vars, {}, false),
    body: action.body === undefined ? null : JSON.stringify(interpolateDeep(action.body, vars, {}, false)),
    timeoutMs: timeoutOf(action.timeoutMs),
  };
  const promise = callPort(ports, "http", call);
  if (promise === null) return "HTTP 通道未接线";
  let rawResponse: unknown;
  try { rawResponse = await promise; } catch (e) { return messageOf(e); }
  const status = Number(recOf(rawResponse).status);
  const expect = expectOf(action.expect) || DEFAULT_EXPECT.slice();
  return Number.isFinite(status) && expect.indexOf(status) >= 0 ? "" : "HTTP " + String(status) + "（期望 " + expect.join("/") + "）";
}
