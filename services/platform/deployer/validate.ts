/**
 * Pack and input validation: the gate before any port is called.
 *
 * Forward references, duplicate ids, malformed actions and unknown step kinds all fail here so a
 * typo never produces a half-provisioned host. The host re-exports the two entry points under
 * their historical names (`validateDeployPack` / `validateDeployInputs`), which are also the
 * names the emitted artifact bridges onto the page.
 * @module services/platform/deployer/validate
 */

import type {
  DeployAction,
  DeployActionKind,
  DeployInputKind,
  DeployInputSpec,
  DeployInputValidation,
  DeployIssue,
  DeployPack,
  DeployPackValidation,
  DeployStep,
} from "../deployer";
import {
  STEP_ID_RE,
  actionRefs,
  arrOf,
  expectOf,
  hasOwn,
  isActionKind,
  isPlainObject,
  isStepKind,
  methodOf,
  recOf,
  strArray,
  strOf,
  stringRecord,
  timeoutOf,
} from "./values";

/** Validate one action's shape and references. `allowed` is the ref set visible to it. */
function validateAction(
  raw: unknown,
  kind: DeployActionKind,
  allowed: Record<string, boolean>,
  label: string,
  stepId: string,
  errors: DeployIssue[],
): DeployAction | null {
  if (!isPlainObject(raw)) {
    errors.push({ code: "BAD_ACTION", stepId: stepId, field: label, message: label + " 必须是对象" });
    return null;
  }
  const action = raw;
  const actionKind = action.kind;
  if (actionKind !== kind) {
    errors.push({ code: "BAD_ACTION_KIND", stepId: stepId, field: label + ".kind", message: label + ".kind 必须是 " + kind });
    return null;
  }
  const built: DeployAction = {
    kind: kind,
    method: action.method === undefined ? undefined : methodOf(action.method),
    url: action.url === undefined ? undefined : strOf(action.url),
    headers: action.headers === undefined ? undefined : stringRecord(action.headers),
    body: action.body,
    expect: action.expect === undefined ? undefined : (expectOf(action.expect) || []),
    expectJson: action.expectJson,
    command: action.command === undefined ? undefined : strOf(action.command),
    args: action.args === undefined ? undefined : (strArray(action.args) || []),
    env: action.env === undefined ? undefined : stringRecord(action.env),
    stdin: action.stdin === undefined ? undefined : strOf(action.stdin),
    cwd: action.cwd === undefined ? undefined : strOf(action.cwd),
    timeoutMs: action.timeoutMs === undefined ? undefined : timeoutOf(action.timeoutMs),
    profile: action.profile === undefined ? undefined : strOf(action.profile),
    baseUrl: action.baseUrl === undefined ? undefined : strOf(action.baseUrl),
  };
  if (kind === "http") {
    if (!built.url) errors.push({ code: "BAD_URL", stepId: stepId, field: label + ".url", message: label + ".url 不能为空" });
    if (action.expect !== undefined && expectOf(action.expect) === null) {
      errors.push({ code: "BAD_EXPECT", stepId: stepId, field: label + ".expect", message: label + ".expect 必须是状态码数组" });
    }
    if (action.expectJson !== undefined && !isPlainObject(action.expectJson) && !Array.isArray(action.expectJson)) {
      errors.push({ code: "BAD_EXPECT_JSON", stepId: stepId, field: label + ".expectJson", message: label + ".expectJson 必须是对象或数组" });
    }
  } else if (kind === "command") {
    if (!built.command) errors.push({ code: "BAD_COMMAND", stepId: stepId, field: label + ".command", message: label + ".command 不能为空" });
    if (action.args !== undefined && strArray(action.args) === null) {
      errors.push({ code: "BAD_ARGS", stepId: stepId, field: label + ".args", message: label + ".args 必须是字符串数组" });
    }
    if (action.env !== undefined && !isPlainObject(action.env)) {
      errors.push({ code: "BAD_ENV", stepId: stepId, field: label + ".env", message: label + ".env 必须是对象" });
    }
  } else if (kind === "profile") {
    if (!built.profile) errors.push({ code: "BAD_PROFILE", stepId: stepId, field: label + ".profile", message: label + ".profile 不能为空" });
  }
  const refs = actionRefs(built);
  for (let i = 0; i < refs.length; i++) {
    if (!allowed[refs[i].ref]) {
      errors.push({
        code: "UNKNOWN_REF",
        stepId: stepId,
        field: label + "." + refs[i].field,
        message: "引用了未定义或后置的变量: " + refs[i].ref,
      });
    }
  }
  return built;
}

/** Validate a whole pack. Forward references, duplicate ids and secret-less steps all fail here. */
export function validatePackOf(input: unknown): DeployPackValidation {
  const errors: DeployIssue[] = [];
  const warnings: DeployIssue[] = [];
  if (!isPlainObject(input)) {
    return { ok: false, pack: null, errors: [{ code: "BAD_ROOT", message: "部署包必须是对象" }], warnings };
  }
  const root = input;
  const id = strOf(root.id).trim();
  const name = strOf(root.name).trim();
  const target = strOf(root.target).trim();
  const resultProfile = strOf(root.resultProfile).trim();
  if (!id) errors.push({ code: "BAD_ID", message: "部署包缺少 id" });
  if (!name) errors.push({ code: "BAD_NAME", message: "部署包缺少 name" });
  if (root.version !== 1) errors.push({ code: "BAD_VERSION", message: "version 必须是 1" });
  if (!target) errors.push({ code: "BAD_TARGET", message: "部署包缺少 target" });
  if (!resultProfile) errors.push({ code: "BAD_RESULT_PROFILE", message: "部署包缺少 resultProfile" });

  const inputsRaw = arrOf(root.inputs);
  const inputs: DeployInputSpec[] = [];
  const inputIds: Record<string, boolean> = {};
  for (let i = 0; i < inputsRaw.length; i++) {
    const spec = recOf(inputsRaw[i]);
    const inputId = strOf(spec.id).trim();
    if (!STEP_ID_RE.test(inputId)) {
      errors.push({ code: "BAD_INPUT_ID", field: "inputs", message: "inputs[" + i + "].id 必须是 1-40 位字母/数字/下划线/短横线" });
      continue;
    }
    if (inputIds[inputId]) {
      errors.push({ code: "DUPLICATE_INPUT", field: "inputs", message: "输入 id 重复: " + inputId });
      continue;
    }
    inputIds[inputId] = true;
    const kindRaw = strOf(spec.kind || "text");
    const kind: DeployInputKind = kindRaw === "secret" ? "secret" : kindRaw === "url" ? "url" : kindRaw === "path" ? "path" : "text";
    if (kindRaw !== kind) errors.push({ code: "BAD_INPUT_KIND", field: "inputs." + inputId, message: "未知输入类型: " + kindRaw });
    inputs.push({
      id: inputId,
      label: strOf(spec.label).trim() || inputId,
      kind: kind,
      required: spec.required === true,
      default: strOf(spec.default),
      hint: strOf(spec.hint),
      placeholder: strOf(spec.placeholder),
    });
  }
  if (!inputs.length) warnings.push({ code: "NO_INPUTS", field: "inputs", message: "部署包没有输入项" });

  const stepsRaw = arrOf(root.steps);
  if (!stepsRaw.length) errors.push({ code: "NO_STEPS", field: "steps", message: "steps 必须是非空数组" });
  const steps: DeployStep[] = [];
  const stepIds: Record<string, boolean> = {};
  const allowed: Record<string, boolean> = {};
  for (let i = 0; i < inputs.length; i++) allowed[inputs[i].id] = true;

  for (let i = 0; i < stepsRaw.length; i++) {
    const raw = recOf(stepsRaw[i]);
    const stepId = strOf(raw.id).trim();
    if (!STEP_ID_RE.test(stepId)) {
      errors.push({ code: "BAD_STEP_ID", field: "steps", message: "steps[" + i + "].id 必须是 1-40 位字母/数字/下划线/短横线" });
      continue;
    }
    if (stepIds[stepId]) {
      errors.push({ code: "DUPLICATE_STEP_ID", stepId: stepId, message: "步骤 id 重复: " + stepId });
      continue;
    }
    stepIds[stepId] = true;
    const kindRaw = strOf(raw.kind);
    if (!isStepKind(kindRaw)) {
      errors.push({ code: "BAD_STEP_KIND", stepId: stepId, message: "未知步骤类型: " + kindRaw });
      continue;
    }
    const kind = kindRaw;
    const when = raw.when === undefined ? "" : strOf(raw.when).trim();
    if (when && !inputIds[when]) {
      errors.push({ code: "BAD_WHEN", stepId: stepId, field: "when", message: "when 引用了不存在的输入: " + when });
    }
    const actionKind: DeployActionKind = kind === "command" ? "command" : kind === "profile" ? "profile" : "http";
    const action = validateAction(raw.action, actionKind, allowed, "action", stepId, errors);
    const captureRaw = recOf(raw.capture);
    const capture: Record<string, string> = {};
    const captureKeys = Object.keys(captureRaw);
    for (let c = 0; c < captureKeys.length; c++) {
      const key = captureKeys[c];
      if (!STEP_ID_RE.test(key)) {
        errors.push({ code: "BAD_CAPTURE_KEY", stepId: stepId, field: "capture", message: "capture 键非法: " + key });
        continue;
      }
      capture[key] = strOf(captureRaw[key]).trim();
      if (!capture[key]) errors.push({ code: "BAD_CAPTURE_PATH", stepId: stepId, field: "capture." + key, message: "capture 路径不能为空" });
    }
    const inverseRaw = recOf(raw.inverse);
    const captureKeysForInverse = Object.keys(capture);
    const allowedForInverse: Record<string, boolean> = {};
    const allowedKeys = Object.keys(allowed);
    for (let k = 0; k < allowedKeys.length; k++) allowedForInverse[allowedKeys[k]] = true;
    for (let k = 0; k < captureKeysForInverse.length; k++) allowedForInverse[captureKeysForInverse[k]] = true;
    let inverse: DeployAction | null = null;
    if (raw.inverse !== undefined) {
      if (isActionKind(inverseRaw.kind)) inverse = validateAction(raw.inverse, inverseRaw.kind, allowedForInverse, "inverse", stepId, errors);
      else errors.push({ code: "BAD_INVERSE_KIND", stepId: stepId, field: "inverse.kind", message: "inverse 类型必须是 http / command / profile" });
    }
    steps.push({
      id: stepId,
      title: strOf(raw.title).trim() || stepId,
      kind: kind,
      when: when || undefined,
      action: action || { kind: actionKind },
      capture: Object.keys(capture).length ? capture : undefined,
      secret: raw.secret === true,
      irreversible: raw.irreversible === true,
      inverse: inverse || undefined,
      note: raw.note === undefined ? undefined : strOf(raw.note),
    });
    for (let c = 0; c < captureKeys.length; c++) if (capture[captureKeys[c]]) allowed[captureKeys[c]] = true;
  }

  const notes = arrOf(root.notes).map((n) => strOf(n)).filter((n) => !!n);
  const pack: DeployPack = {
    id: id,
    name: name,
    version: 1,
    target: target,
    resultProfile: resultProfile,
    description: strOf(root.description),
    inputs: inputs,
    steps: steps,
    notes: notes,
  };
  return { ok: errors.length === 0, pack: errors.length === 0 ? pack : null, errors: errors, warnings: warnings };
}

/** Resolve declared inputs: trims, applies defaults, enforces required and URL syntax. */
export function validateInputsOf(pack: unknown, values: unknown): DeployInputValidation {
  const errors: DeployIssue[] = [];
  const warnings: DeployIssue[] = [];
  const validation = validatePackOf(pack);
  if (!validation.ok || !validation.pack) {
    return { ok: false, values: {}, errors: validation.errors, warnings: validation.warnings };
  }
  const inputPack = validation.pack;
  const raw = recOf(values);
  const known: Record<string, boolean> = {};
  const out: Record<string, string> = {};
  for (let i = 0; i < inputPack.inputs.length; i++) {
    const spec = inputPack.inputs[i];
    known[spec.id] = true;
    const value = hasOwn(raw, spec.id) ? strOf(raw[spec.id]).trim() : strOf(spec.default).trim();
    if (spec.required && !value) {
      errors.push({ code: "MISSING_INPUT", field: spec.id, message: "缺少必填项: " + spec.label });
      continue;
    }
    if (spec.kind === "url" && value && !/^https?:\/\/[^\s]+$/i.test(value)) {
      errors.push({ code: "BAD_URL_INPUT", field: spec.id, message: spec.label + " 必须以 http(s):// 开头" });
      continue;
    }
    out[spec.id] = value;
  }
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    if (!known[keys[i]]) warnings.push({ code: "UNUSED_INPUT", field: keys[i], message: "未声明的输入已忽略: " + keys[i] });
  }
  return { ok: errors.length === 0, values: out, errors: errors, warnings: warnings };
}
