/**
 * Studio claims — who is working on what, across conversations.
 *
 * The owner's protocol (2026-12-06): 软认领，但总监可以强制；员工软认领. Employees register a
 * claim so everyone can see it; nobody is technically blocked. A director may take over. Every
 * claim carries a TTL so a crashed agent cannot hold a scope forever.
 *
 * Two things this module deliberately does NOT do:
 *   · enforce. A claim is advisory — the whole point is that agents negotiate, not that the
 *     framework bricks a turn. `claim` never refuses; it reports a conflict and leaves the
 *     existing holder in place, because silently stealing is exactly what `force` is for.
 *   · decide who a director is. That is the caller's conversation record; this layer only
 *     records `forcedBy` so the takeover is auditable.
 *
 * @module services/agent/conv-claims
 */

/** One scope held by one agent in one conversation. */
export interface ClaimRecord {
  /** The thing being claimed: a path, a branch, a task name. Free text, trimmed. */
  scope: string;
  /** Which conversation holds it. */
  convId: string;
  /** Which agent inside that conversation; "" is the conversation's own main agent. */
  agentKey: string;
  /** Why it is held. Required on force, optional on a soft claim. */
  note: string;
  /** When the claim was registered. */
  at: number;
  /** When it lapses. Always present: an unbounded claim is a deadlock waiting to happen. */
  expiresAt: number;
  /** Set when a director took the scope over. */
  forcedBy?: string;
  /** Who held it before the takeover. */
  forcedFrom?: string;
  /** When the takeover happened. */
  forcedAt?: number;
}

export type ClaimMap = Record<string, ClaimRecord>;

const MAX_SCOPE_LEN = 200;
const MAX_NOTE_LEN = 500;
const MIN_TTL_MS = 60 * 1000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;
/** Long enough for a real task, short enough that a dead agent stops looking busy. */
export const DEFAULT_TTL_MS = 30 * 60 * 1000;
export const MAX_CLAIMS = 200;

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function intOf(value: unknown, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? Math.floor(value) : fallback;
}

function recOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** TTL clamp: a caller may ask for any duration, but never zero and never forever. */
export function clampTtl(raw: unknown): number {
  const n = typeof raw === "number" ? raw : parseInt(textOf(raw), 10);
  if (!isFinite(n) || n <= 0) return DEFAULT_TTL_MS;
  return Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, Math.floor(n)));
}

/** Defensive read: a malformed row is dropped, not repaired into a half-claim. */
export function parseClaims(raw: unknown): ClaimMap {
  const src = recOf(raw);
  const out: ClaimMap = {};
  for (const key of Object.keys(src)) {
    const row = recOf(src[key]);
    const scope = textOf(row.scope) || textOf(key);
    const convId = textOf(row.convId);
    const expiresAt = intOf(row.expiresAt, 0);
    if (!scope || !convId || expiresAt <= 0) continue;
    const rec: ClaimRecord = {
      scope: scope.slice(0, MAX_SCOPE_LEN),
      convId: convId,
      agentKey: textOf(row.agentKey),
      note: textOf(row.note).slice(0, MAX_NOTE_LEN),
      at: intOf(row.at, 0),
      expiresAt: expiresAt,
    };
    const forcedBy = textOf(row.forcedBy);
    if (forcedBy) {
      rec.forcedBy = forcedBy;
      const forcedFrom = textOf(row.forcedFrom);
      if (forcedFrom) rec.forcedFrom = forcedFrom;
      const forcedAt = intOf(row.forcedAt, 0);
      if (forcedAt > 0) rec.forcedAt = forcedAt;
    }
    out[scope] = rec;
  }
  return out;
}

/** Drop lapsed claims. Called before every read and write, so expiry never needs a timer. */
export function liveClaims(map: ClaimMap, now: number): ClaimMap {
  const out: ClaimMap = {};
  for (const key of Object.keys(map)) {
    const row = map[key];
    if (row && row.expiresAt > now) out[key] = row;
  }
  return out;
}

/** Whether two holders are the same agent (a re-claim by the holder is a refresh, not a conflict). */
export function sameHolder(row: ClaimRecord | null | undefined, convId: string, agentKey: string): boolean {
  return !!row && row.convId === convId && row.agentKey === agentKey;
}

/** A holder rendered for the model: who, why, until when. */
export interface ClaimView {
  scope: string;
  convId: string;
  agentKey: string;
  note: string;
  at: number;
  expiresAt: number;
  remainingMs: number;
  forcedBy?: string;
  forcedFrom?: string;
}

export function viewOf(row: ClaimRecord, now: number): ClaimView {
  const out: ClaimView = {
    scope: row.scope,
    convId: row.convId,
    agentKey: row.agentKey,
    note: row.note,
    at: row.at,
    expiresAt: row.expiresAt,
    remainingMs: Math.max(0, row.expiresAt - now),
  };
  if (row.forcedBy) out.forcedBy = row.forcedBy;
  if (row.forcedFrom) out.forcedFrom = row.forcedFrom;
  return out;
}

export interface ClaimRequest {
  scope: unknown;
  convId: unknown;
  agentKey?: unknown;
  note?: unknown;
  ttlMs?: unknown;
  now: number;
}

export interface ClaimOutcome {
  /** Always true for a soft claim: registering never fails. */
  ok: boolean;
  /** True when this call now holds the scope. */
  claimed: boolean;
  /** True when the TTL of an existing claim by the same holder was extended. */
  refreshed?: boolean;
  /** Someone else holds it. The claim is advisory, so this is information, not an error. */
  holder?: ClaimView;
  /** Set when a force took the scope from someone. */
  tookOverFrom?: ClaimView;
  /** Machine-readable reason on a refusal. */
  error?: string;
  /** The scope as stored. */
  scope?: string;
}

/**
 * Soft claim: register, never block.
 *
 * · free → take it
 * · held by the same agent → refresh the TTL
 * · held by someone else → report the holder and leave it alone. Taking it is `force`.
 */
export function claimScope(map: ClaimMap, req: ClaimRequest): { map: ClaimMap; result: ClaimOutcome } {
  const now = req.now;
  const scope = textOf(req.scope).slice(0, MAX_SCOPE_LEN);
  const convId = textOf(req.convId);
  if (!scope) return { map: map, result: { ok: false, claimed: false, error: "需要 scope（要认领的文件、分支或任务名）" } };
  if (!convId) return { map: map, result: { ok: false, claimed: false, error: "认领必须知道是哪个会话（convId 为空）" } };

  const live = liveClaims(map, now);
  const agentKey = textOf(req.agentKey);
  const existing = live[scope];
  if (existing && !sameHolder(existing, convId, agentKey)) {
    return {
      map: live,
      result: { ok: true, claimed: false, scope: scope, holder: viewOf(existing, now) },
    };
  }

  const ttl = clampTtl(req.ttlMs);
  const next: ClaimMap = Object.fromEntries(Object.entries(live));
  const prev = existing || null;
  const rec: ClaimRecord = {
    scope: scope,
    convId: convId,
    agentKey: agentKey,
    note: textOf(req.note).slice(0, MAX_NOTE_LEN),
    at: prev ? prev.at : now,
    expiresAt: now + ttl,
  };
  // A refresh keeps the original takeover trail: the history of "who forced this" should not
  // vanish because the winner asked for more time.
  if (prev && prev.forcedBy) {
    rec.forcedBy = prev.forcedBy;
    if (prev.forcedFrom) rec.forcedFrom = prev.forcedFrom;
    if (prev.forcedAt) rec.forcedAt = prev.forcedAt;
  }
  next[scope] = rec;
  const result: ClaimOutcome = { ok: true, claimed: true, scope: scope };
  if (prev) result.refreshed = true;
  return { map: capTotal(next), result: result };
}

/**
 * Director takeover. Unlike `claim`, this replaces the holder — that is its whole purpose — and
 * records who took it from whom. It still never blocks a turn: it only changes the record.
 */
export function forceClaimScope(
  map: ClaimMap,
  req: ClaimRequest,
  options: { isDirector: boolean; by: string }
): { map: ClaimMap; result: ClaimOutcome } {
  if (!options.isDirector) {
    return {
      map: map,
      result: { ok: false, claimed: false, error: "只有总监会话可以强制接管（先在设置里把这个会话标成总监）" },
    };
  }
  const now = req.now;
  const scope = textOf(req.scope).slice(0, MAX_SCOPE_LEN);
  const convId = textOf(req.convId);
  const note = textOf(req.note).slice(0, MAX_NOTE_LEN);
  if (!scope) return { map: map, result: { ok: false, claimed: false, error: "需要 scope" } };
  if (!convId) return { map: map, result: { ok: false, claimed: false, error: "convId 为空" } };
  if (!note) return { map: map, result: { ok: false, claimed: false, error: "强制接管必须写理由（note），别人要知道为什么被拿走" } };

  const live = liveClaims(map, now);
  const existing = live[scope] || null;
  if (sameHolder(existing, convId, textOf(req.agentKey))) {
    // Already ours: treat it as a refresh so a director re-forcing is harmless.
    return claimScope(live, req);
  }

  const next: ClaimMap = Object.fromEntries(Object.entries(live));
  const rec: ClaimRecord = {
    scope: scope,
    convId: convId,
    agentKey: textOf(req.agentKey),
    note: note,
    at: now,
    expiresAt: now + clampTtl(req.ttlMs),
    forcedBy: options.by,
    forcedAt: now,
  };
  const result: ClaimOutcome = { ok: true, claimed: true, scope: scope };
  if (existing) {
    rec.forcedFrom = existing.convId + (existing.agentKey ? "#" + existing.agentKey : "");
    result.tookOverFrom = viewOf(existing, now);
  }
  next[scope] = rec;
  return { map: capTotal(next), result: result };
}

/**
 * Release. Only the holder, or a director, may free a scope — otherwise any agent could wipe
 * another's claim by guessing a path.
 */
export function releaseScope(
  map: ClaimMap,
  req: { scope: unknown; convId: unknown; agentKey?: unknown; now: number },
  options: { isDirector: boolean }
): { map: ClaimMap; result: { ok: boolean; released?: boolean; holder?: ClaimView; error?: string; scope?: string } } {
  const now = req.now;
  const scope = textOf(req.scope).slice(0, MAX_SCOPE_LEN);
  if (!scope) return { map: map, result: { ok: false, error: "需要 scope" } };
  const live = liveClaims(map, now);
  const existing = live[scope];
  if (!existing) return { map: live, result: { ok: true, released: false, scope: scope } };
  const convId = textOf(req.convId);
  if (!options.isDirector && !sameHolder(existing, convId, textOf(req.agentKey))) {
    return { map: live, result: { ok: false, error: "这个 scope 不是你认领的；只有持有人或总监可以释放", holder: viewOf(existing, now) } };
  }
  const next: ClaimMap = Object.fromEntries(Object.entries(live));
  delete next[scope];
  return { map: next, result: { ok: true, released: true, scope: scope } };
}

/** Keep the table bounded: drop the rows nearest to expiry first. */
function capTotal(map: ClaimMap): ClaimMap {
  const keys = Object.keys(map);
  if (keys.length <= MAX_CLAIMS) return map;
  keys.sort(function (a, b) {
    const ra = map[a], rb = map[b];
    return (ra ? ra.expiresAt : 0) - (rb ? rb.expiresAt : 0);
  });
  const next: ClaimMap = Object.fromEntries(Object.entries(map));
  const drop = keys.length - MAX_CLAIMS;
  for (let i = 0; i < drop; i++) delete next[keys[i]];
  return next;
}

/** Storage port: the wiring wraps one localStorage key. */
export interface ClaimsPorts {
  read(): unknown;
  write(map: ClaimMap): void;
  now?(): number;
}

/** The bound instance the tools call. Every operation is read → pure → write. */
export interface ClaimsApi {
  readonly KEY?: string;
  list(): ClaimView[];
  claim(req: Omit<ClaimRequest, "now">): ClaimOutcome;
  force(req: Omit<ClaimRequest, "now">, options: { isDirector: boolean; by: string }): ClaimOutcome;
  release(req: { scope: unknown; convId: unknown; agentKey?: unknown }, options: { isDirector: boolean }): { ok: boolean; released?: boolean; holder?: ClaimView; error?: string; scope?: string };
  /** TTL helper, so a caller can show "expires in …" without importing the module. */
  clampTtl(raw: unknown): number;
  view(scope: unknown): ClaimView | null;
}

export function createConvClaims(ports: ClaimsPorts): ClaimsApi {
  function nowMs(): number {
    return typeof ports.now === "function" ? ports.now() : Date.now();
  }
  function read(): ClaimMap {
    try {
      return parseClaims(ports.read());
    } catch (e) {
      return {};
    }
  }
  function write(map: ClaimMap): void {
    try {
      ports.write(map);
    } catch (e) {
      /* quota: the in-memory result of this call still stands */
    }
  }

  return {
    list() {
      const t = nowMs();
      const live = liveClaims(read(), t);
      const out: ClaimView[] = [];
      for (const key of Object.keys(live)) out.push(viewOf(live[key], t));
      return out;
    },
    claim(req) {
      const r = claimScope(read(), Object.assign({}, req, { now: nowMs() }));
      write(r.map);
      return r.result;
    },
    force(req, options) {
      const r = forceClaimScope(read(), Object.assign({}, req, { now: nowMs() }), options);
      write(r.map);
      return r.result;
    },
    release(req, options) {
      const r = releaseScope(read(), Object.assign({}, req, { now: nowMs() }), options);
      write(r.map);
      return r.result;
    },
    clampTtl: clampTtl,
    view(scope) {
      const key = textOf(scope);
      const t = nowMs();
      const live = liveClaims(read(), t);
      const row = live[key];
      return row ? viewOf(row, t) : null;
    },
  };
}
