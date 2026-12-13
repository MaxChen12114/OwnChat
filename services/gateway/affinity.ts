/**
 * Affinity: a conversation stays with the key or account that answered it, so the vendor's
 * cache is read again rather than paid for afresh. Transcription of the decisions in
 * internal/gateway/affinity.go: affine's order (off, first, gone, strict, ..., cache),
 * keptAgain, answered/unanswered and the atomic affinity.json write. The filesystem, the
 * clock, timers and hashing are injected; provider/candidate/planned are reconstructed from
 * the fields this file reads (their Go definitions are outside the snapshot).
 * @module services/gateway/affinity
 */

import { bool, isRecord, num, str } from "./ir-core.ts";
import type { Message, Usage } from "./ir.ts";
import {
  afterRound, backFromStandIn, backToFirst, backToMain, busyBehind, cacheHolds, cacheWorth, coldAfter,
  Candidate, heldFor, hourAfter, hourWarm, lastBehind, moveFirst, newAffinity, Planned,
  readyForNew, sessionNamed, standsIn, stickKeep, sticksKept, type AffinityInfo,
  type HourCache, type Stick, type Weighed, turnIn, zeroStick,
} from "./affinity-support.ts";

export * from "./affinity-support.ts";

/** The record affine fills in as it decides; the returned AffinityInfo is readonly to callers. */
type MutableAffinity = { -readonly [K in keyof AffinityInfo]: AffinityInfo[K] };

/** The filesystem affinity.json uses, injected in place of os and edit.Target. */
export interface AffinityFsPort {
  dir(path: string): string;
  stat(path: string): Promise<{ readonly mtime: number } | undefined>;
  read(path: string): Promise<string | undefined>;
  mkdir(dir: string, mode: number): Promise<void>;
  write(path: string, text: string, mode: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** follow a symlink, as edit.Target does */
  target(path: string): Promise<string>;
}

/** The environment affinity needs. */
export interface AffinityPorts {
  readonly fs: AffinityFsPort;
  now(): number;
  after(ms: number, fn: () => void): { cancel(): void };
  log(message: string): void;
  /** provider.Path() */
  path(): string;
  /** sha256 hex, for a history id and a body hash */
  digest(text: string): Promise<string>;
  readonly flushAfter: number;
  readonly groupPrefix: string;
  readonly sessionHeaders: readonly string[];
  readonly sessionHeader: string;
  reorderedAt(id: string): number;
  groupRoutedAt(gid: string): number;
  routingOf(routing: string): string;
  /** charge a kept pick to the seat that kept it, as routes.MoveRound does */
  moveRound(pool: string, picked: string, kept: string): void;
}

/** A stick as the file has it. Ported from internal/gateway/affinity.go:savedStick. */
interface SavedStick {
  readonly Rest: string;
  readonly Who: string;
  readonly Model: string;
  readonly Effort: string;
  readonly Turn: number;
  readonly At: number;
  readonly CacheRead: number;
  readonly CacheWrite: number;
  readonly CacheHour: number;
  readonly CacheHourAt: number;
  readonly StoodIn: boolean;
}

/** Read a saved stick from unknown JSON. */
function readSaved(v: unknown): SavedStick | undefined {
  if (!isRecord(v)) return undefined;
  return {
    Rest: str(v.Rest), Who: str(v.Who), Model: str(v.Model), Effort: str(v.Effort),
    Turn: num(v.Turn), At: num(v.At), CacheRead: num(v.CacheRead), CacheWrite: num(v.CacheWrite),
    CacheHour: num(v.CacheHour), CacheHourAt: num(v.CacheHourAt), StoodIn: bool(v.StoodIn),
  };
}

/** Write a stick as the file has it. */
function writeSaved(st: Stick): SavedStick {
  return {
    Rest: st.rest, Who: st.who, Model: st.model, Effort: st.effort, Turn: st.turn, At: st.at,
    CacheRead: st.cacheRead, CacheWrite: st.cacheWrite, CacheHour: st.hour.tokens,
    CacheHourAt: st.hour.at, StoodIn: st.stoodIn,
  };
}

/** The writer's failure as keptAgain reads it. */
export interface HoldWriterPort {
  failed(): boolean;
  readonly turnedAway: boolean;
  readonly refused: boolean;
  code(): number;
  errBody(): string;
  header(name: string): string;
}

/** A failure that may be gone in a moment. Reconstructed from the busy() call at affinity.go:keptAgain. */
export function busy(code: number, body: string): boolean {
  return code >= 500 || code === 408 || /timed?[ -]?out|overloaded|busy/i.test(body);
}

/** How long to wait before asking the kept seat again. Reconstructed from the passing() call at affinity.go:keptAgain. */
export function passing(code: number, header: string, body: string, _fallback: number): number {
  const retry = Number(header);
  if (Number.isFinite(retry) && retry > 0) return retry * 1000;
  if (code >= 500) return 500;
  return /timed?[ -]?out/i.test(body) ? 250 : 0;
}

/** The affinity.json path. Ported from internal/gateway/affinity.go:sticksPath. */
export function sticksPath(ports: AffinityPorts): string {
  return ports.fs.dir(ports.path()) + "/affinity.json";
}

/** The conversation key. Ported from internal/gateway/affinity.go:stickKey/affinityID. */
export async function stickKey(scope: string, headers: Readonly<Record<string, string>>, body: string, ports: AffinityPorts): Promise<string> {
  let id = "";
  for (const h of ports.sessionHeaders) {
    const v = headers[h] ?? "";
    if (v.trim() !== "") { id = v.trim(); break; }
  }
  if (id === "") id = await ports.digest(body);
  let key = scope + "|" + id;
  const sub = headers["x-claude-code-agent-id"] ?? "";
  if (sub !== "") key += "|agent:" + sub;
  return key;
}

/** The memory the Go package held in package-level variables. */
export class AffinityState {
  private readonly sticks = new Map<string, Stick>();
  private readonly opening = new Map<string, Stick>();
  private readonly forks = new Map<string, string>();
  private from = "";
  private mod = 0;
  private saving = false;
  private flushPending = false;
  private flushPath = "";

  // Field assignments, not parameter properties: Node strip-only mode rejects them.
  private readonly ports: AffinityPorts;

  constructor(ports: AffinityPorts) {
    this.ports = ports;
  }

  /** Who answered key last, re-reading the file when another magpie wrote it. Ported from internal/gateway/affinity.go:stickOf. */
  async stickOf(key: string): Promise<Stick | undefined> {
    const known = this.sticks.get(key);
    if (known !== undefined) return known;
    const path = sticksPath(this.ports);
    const info = await this.ports.fs.stat(path);
    const now = this.ports.now();
    if (info === undefined || path === this.from && info.mtime === this.mod) return undefined;
    this.from = path;
    this.mod = info.mtime;
    const text = await this.ports.fs.read(path);
    if (text === undefined) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!isRecord(parsed)) return undefined;
    for (const k of Object.keys(parsed)) {
      const v = readSaved(parsed[k]);
      if (v === undefined || now - v.At > stickKeep || v.Who === "") continue;
      const st = this.sticks.get(k);
      if (st !== undefined && st.at >= v.At) continue;
      this.sticks.set(k, {
        rest: v.Rest, who: v.Who, model: v.Model, effort: v.Effort, turn: v.Turn, at: v.At,
        cacheRead: v.CacheRead, cacheWrite: v.CacheWrite,
        hour: { tokens: v.CacheHour, at: v.CacheHourAt }, stoodIn: v.StoodIn,
      });
    }
    return this.sticks.get(key);
  }

  /** Write the latest conversations' answerers, atomically. Ported from internal/gateway/affinity.go:saveSticks. */
  async saveSticks(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      const path = sticksPath(this.ports);
      if (this.flushPath === path) this.flushPending = false;
      const now = this.ports.now();
      const kept: Array<{ readonly k: string; readonly v: SavedStick }> = [];
      for (const [k, st] of [...this.sticks]) {
        if (now - st.at <= stickKeep) kept.push({ k, v: writeSaved(st) });
      }
      kept.sort((a, b) => b.v.At - a.v.At);
      const out: Record<string, SavedStick> = {};
      for (const item of kept.slice(0, sticksKept)) out[item.k] = item.v;
      const text = JSON.stringify(out);
      await this.ports.fs.mkdir(this.ports.fs.dir(path), 0o700);
      const target = await this.ports.fs.target(path);
      const tmp = target + ".magpie-tmp";
      await this.ports.fs.write(tmp, text, 0o600);
      try {
        await this.ports.fs.rename(tmp, target);
      } catch {
        await this.ports.fs.remove(tmp);
        return;
      }
      const info = await this.ports.fs.stat(target);
      if (info !== undefined) {
        this.from = sticksPath(this.ports);
        this.mod = info.mtime;
      }
    } finally {
      this.saving = false;
    }
  }

  /** Have the file written soon; what is answered meanwhile goes in the same write. Ported from internal/gateway/affinity.go:noteSticks. */
  noteSticks(): void {
    if (this.ports.flushAfter <= 0) {
      void this.saveSticks();
      return;
    }
    const path = sticksPath(this.ports);
    if (this.flushPending && this.flushPath === path) return;
    this.flushPending = true;
    this.flushPath = path;
    this.ports.after(this.ports.flushAfter, () => { void this.flushSticksAt(path); });
  }

  /** Write what a note has waiting. Ported from internal/gateway/affinity.go:flushSticks. */
  async flushSticks(): Promise<void> {
    await this.flushSticksAt(sticksPath(this.ports));
  }

  /** Write the file at path when a write for it is waiting. Ported from internal/gateway/affinity.go:flushSticksAt. */
  private async flushSticksAt(path: string): Promise<void> {
    if (!this.flushPending || this.flushPath !== path) return;
    this.flushPending = false;
    if (path === sticksPath(this.ports)) await this.saveSticks();
  }

  /** Forget who answered a conversation whose reply broke off. Ported from internal/gateway/affinity.go:unanswered. */
  async unanswered(key: string, c: Candidate): Promise<void> {
    const st = await this.stickOf(key);
    if (st === undefined || !c.sameVendor(st.who, st.model)) return;
    this.sticks.delete(key);
    this.noteSticks();
  }

  /** End a request's part in the opening count. Ported from internal/gateway/affinity.go:opened. */
  opened(key: string): void {
    this.opening.delete(key);
  }

  /** Remember who answered a conversation, and what it read and wrote. Ported from internal/gateway/affinity.go:answeredStanding. */
  answered(key: string, c: Candidate, turn: number, u: Usage, stoodIn: boolean = false): void {
    let cacheRead = u.CacheRead;
    let cacheWrite = u.CacheWrite;
    if (cacheRead === 0 && cacheWrite === 0) cacheWrite = u.Input;
    const now = this.ports.now();
    const old = this.sticks.get(key);
    let hour: HourCache = { tokens: 0, at: 0 };
    let standing = stoodIn;
    if (old !== undefined && old.who === c.who() && old.model === c.model) {
      hour = old.hour;
      standing = standing || old.stoodIn;
    }
    hour = hourAfter(hour, u, now);
    this.sticks.set(key, {
      rest: c.rest, who: c.who(), model: c.model, effort: c.effort, turn, at: now,
      cacheRead, cacheWrite, hour, stoodIn: standing,
    });
    this.opening.delete(key);
    if (this.sticks.size > 4096) {
      for (const [k, st] of [...this.sticks]) if (now - st.at > stickKeep) this.sticks.delete(k);
    }
    this.noteSticks();
  }

  /** Count a conversation whose first request is still out, for leastHeld. Ported from internal/gateway/affinity.go:leastHeldAt. */
  private countOpening(key: string, cs: readonly Candidate[]): void {
    const c = cs[0];
    if (c !== undefined) this.opening.set(key, { rest: c.rest, who: c.who(), model: c.model, effort: c.effort, turn: 0, at: this.ports.now(), cacheRead: 0, cacheWrite: 0, hour: { tokens: 0, at: 0 }, stoodIn: false });
  }

  /** Put first the seat the fewest conversations are held on. Ported from internal/gateway/affinity.go:leastHeldAt. */
  leastHeldAt(scope: string, key: string, cs: readonly Candidate[], pl: Planned, ready: boolean, group: boolean): { readonly cs: readonly Candidate[]; readonly pl: Planned; readonly spread: number } {
    if (cs.length < 2 || pl.order.length < cs.length) return { cs, pl, spread: 0 };
    if (group) return { cs, pl, spread: 0 };
    const now = this.ports.now();
    const held = new Map<string, number>();
    const seat = (who: string, model: string): string => who + "/" + model;
    for (const m of [this.sticks, this.opening]) {
      for (const [k, st] of m) {
        if (k.startsWith(scope + "|") && now - st.at <= heldFor && !(ready && k.includes("|agent:"))) {
          const at = seat(st.who, st.model);
          held.set(at, (held.get(at) ?? 0) + 1);
        }
      }
    }
    this.countOpening(key, cs);
    if (held.size === 0) return { cs, pl, spread: 0 };
    let best = -1;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      const w = pl.order[i];
      if (c === undefined || w === undefined || w.Rest !== undefined || w.Aside || standsIn(pl.order, i) || lastBehind(pl.order, i) || busyBehind(pl.order, i) || ready && i > 0 && !readyForNew(pl.order, i)) continue;
      const at = seat(c.who(), c.model);
      if (best < 0 || (held.get(at) ?? 0) < (held.get(seat(cs[best]?.who() ?? "", cs[best]?.model ?? "")) ?? 0)) best = i;
    }
    if (best <= 0) return { cs, pl, spread: 0 };
    let order = [...pl.order];
    for (let j = 0; j < order.length; j++) order[j] = { ...order[j], Turn: j === 0 };
    if (ready) order = pl.order;
    return { cs: moveFirst(cs, best), pl: { ...pl, order }, spread: best };
  }

  /** The lead's key or account for a subagent nobody answered yet. Ported from internal/gateway/affinity.go:withLead. */
  async withLead(key: string, cs: readonly Candidate[], pl: Planned): Promise<{ readonly cs: readonly Candidate[]; readonly pl: Planned }> {
    const lead = key.split("|agent:")[0] ?? key;
    const st = await this.stickOf(lead);
    if (st === undefined || this.ports.now() - st.at > heldFor || pl.order.length < cs.length) return { cs, pl };
    for (let i = 1; i < cs.length; i++) {
      const c = cs[i];
      if (c !== undefined && c.who() === st.who && c.model === st.model && c.effort === st.effort && readyForNew(pl.order, i)) {
        return { cs: moveFirst(cs, i), pl: { ...pl, order: moveFirst(pl.order, i) } };
      }
    }
    return { cs, pl };
  }

  /** Keep a conversation with the main conversation of a session on another model. Ported from internal/gateway/affinity.go:withSession. */
  withSession(scope: string, key: string, named: boolean, a: AffinityInfo, own: Stick | undefined, had: boolean, cs: readonly Candidate[], pl: Planned): { readonly cs: readonly Candidate[]; readonly pl: Planned; readonly a: AffinityInfo } {
    if (!["first", "gone", "cold", "no-cache", "cache", "session"].includes(a.Why)) return { cs, pl, a };
    if (!named || a.Within && a.Kept || cs.length < 2 || pl.order.length < cs.length || key.includes("|agent:")) return { cs, pl, a };
    const id = key.startsWith(scope + "|") ? key.slice(scope.length + 1) : key;
    if (id === key || id === "") return { cs, pl, a };
    const size = had ? (own?.cacheRead ?? 0) + (own?.cacheWrite ?? 0) : 0;
    const now = this.ports.now();
    let lead: Stick | undefined;
    for (const [k, st] of this.sticks) {
      if (k === key || !k.endsWith("|" + id) || k.includes("|agent:") || now - st.at > heldFor) continue;
      const n = st.cacheRead + st.cacheWrite;
      if (n >= cacheWorth && n > size && (lead === undefined || n > lead.cacheRead + lead.cacheWrite)) lead = st;
    }
    if (lead === undefined) return { cs, pl, a };
    const i = cs.findIndex((c) => c.who() === lead?.who && c.model === cs[0]?.model && c.effort === cs[0]?.effort);
    if (i < 0 || i > 0 && !readyForNew(pl.order, i)) return { cs, pl, a };
    let order = pl.order;
    if (i > 0) {
      order = moveFirst(order, i);
      for (let j = 0; j < order.length; j++) order[j] = { ...order[j], Turn: false };
      if (this.opening.has(key)) {
        const c = cs[i];
        if (c !== undefined) this.opening.set(key, { ...zeroStick, rest: c.rest, who: c.who(), model: c.model, effort: c.effort, at: now });
      }
    }
    if (a.Kept && i === 0 || !a.Kept && i === 0 && order[0]?.Rest !== undefined) return { cs, pl, a };
    return { cs: moveFirst(cs, i), pl: { ...pl, order }, a: { ...a, Kept: false, Why: "lead", LeadModel: lead.model, Spread: 0 } };
  }

  /** Strict's stick, including a fork whose history was answered under another id. Ported from internal/gateway/affinity.go:strictStick. */
  async strictStick(scope: string, headers: Readonly<Record<string, string>>, key: string, written: string): Promise<{ readonly st: Stick | undefined; readonly had: boolean; readonly forked: boolean }> {
    let st = await this.stickOf(key);
    let had = st !== undefined;
    if (had && st !== undefined && this.ports.now() - st.at > stickKeep) had = false;
    if (key.includes("|agent:") || !sessionNamed(headers, this.ports.sessionHeaders, this.ports.sessionHeader) || written === "") return { st, had, forked: false };
    const hid = await this.historyID(written);
    if (hid === "") return { st, had, forked: false };
    const at = scope + "|" + hid;
    if (had) {
      const from = this.forks.get(at);
      if (from === undefined || from === key) this.forks.set(at, key);
      else {
        const parent = await this.stickOf(from);
        if (parent === undefined || this.ports.now() - parent.at > stickKeep) this.forks.set(at, key);
      }
      if (this.forks.size > 4096) {
        for (const [h, k] of [...this.forks]) {
          const parent = await this.stickOf(k);
          if (parent === undefined || this.ports.now() - parent.at > stickKeep) this.forks.delete(h);
        }
      }
      return { st, had, forked: false };
    }
    const from = this.forks.get(at);
    if (from === undefined || from === key) return { st, had, forked: false };
    const parent = await this.stickOf(from);
    if (parent === undefined || this.ports.now() - parent.at > stickKeep) return { st, had, forked: false };
    return { st: parent, had: true, forked: true };
  }

  /** The hash of how a conversation's history begins. Ported from internal/gateway/affinity.go:historyID. */
  async historyID(body: string): Promise<string> {
    let items: readonly unknown[] = [];
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { return ""; }
    if (!isRecord(parsed)) return "";
    const messages = Array.isArray(parsed.messages) ? parsed.messages : Array.isArray(parsed.input) ? parsed.input : [];
    items = messages;
    let text = "";
    let n = 0;
    for (const it of items) {
      if (!isRecord(it)) return "";
      const role = str(it.role);
      if (role === "system" || role === "developer") continue;
      if (n > 0) text += "\n";
      n++;
      text += JSON.stringify(it);
      if (role !== "user") {
        if (n === 1) return "";
        const h = await this.ports.digest(text);
        return "magpie-history-" + h.slice(0, 24);
      }
    }
    return "";
  }

  /** Put whoever answered last first, while affinity says to keep it there. Ported from internal/gateway/affinity.go:affine. */
  async affine(
    scope: string, mode: string, rotate: boolean, spread: boolean, inOrder: boolean, hoursOver: boolean,
    headers: Readonly<Record<string, string>>, req: { readonly Messages: readonly Message[] },
    body: string, written: string, candidates: readonly Candidate[], plan: Planned,
  ): Promise<{ readonly cs: readonly Candidate[]; readonly pl: Planned; readonly a: AffinityInfo; readonly key: string }> {
    const key = await stickKey(scope, headers, body, this.ports);
    const a: MutableAffinity = { ...newAffinity(mode), ...turnIn(req) };
    let st: Stick | undefined;
    let had = false;
    if (mode === "strict") {
      const got = await this.strictStick(scope, headers, key, written);
      st = got.st;
      had = got.had;
      a.Forked = got.forked;
    } else {
      st = await this.stickOf(key);
      had = st !== undefined;
    }
    const now = this.ports.now();
    if (had && st !== undefined && now - st.at > stickKeep) had = false;
    if (had && st !== undefined && mode === "" && !a.Within && (this.reorderedSince(st, candidates) || this.reroutedSince(scope, st))) had = false;
    if (had && st !== undefined) {
      Object.assign(a, { Last: st.rest, LastTurn: st.turn, At: st.at, CacheRead: st.cacheRead, CacheWrite: st.cacheWrite });
    }
    let at = -1;
    const same: readonly ((c: Candidate) => boolean)[] = [
      (c: Candidate): boolean => st !== undefined && c.who() === st.who && c.model === st.model && c.effort === st.effort,
      (c: Candidate): boolean => st !== undefined && c.who() === st.who && c.model === st.model,
      (c: Candidate): boolean => st !== undefined && c.sameVendor(st.who, st.model),
    ];
    for (const match of same) {
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (had && at < 0 && c !== undefined && match(c)) {
          at = i;
          Object.assign(a, { Last: c.rest });
        }
      }
    }
    const order = plan.order;
    const first = order[0];
    const weight = at < 0 ? undefined : order[at];
    const cAt = at < 0 ? undefined : candidates[at];
    if (mode === "off") a.Why = "off";
    else if (!had) a.Why = "first";
    else if (at < 0) a.Why = "gone";
    else if (mode === "strict") {
      a.Why = "strict";
      if (!a.Within && backToMain(order, at) && first !== undefined) a.Main = { ...first };
    } else if (weight?.Rest !== undefined) a.Why = "resting";
    else if (weight !== undefined && weight.Reserve > 0) a.Why = "reserve";
    else if (lastBehind(order, at)) a.Why = "credits";
    else if (!a.Within && busyBehind(order, at)) a.Why = "busy";
    else if (!a.Within && backToMain(order, at)) a.Why = "main";
    else if (!a.Within && inOrder && mode === "" && backToFirst(candidates, order, at, !scope.startsWith(this.ports.groupPrefix), this.ports.groupPrefix) && (scope.startsWith(this.ports.groupPrefix) || st !== undefined && cAt !== undefined && cacheHolds(st, cAt.p, now))) a.Why = "order";
    else if (!a.Within && !inOrder && !rotate && mode === "" && st?.stoodIn === true && backFromStandIn(candidates, order, at)) a.Why = "back";
    else if (!a.Within && hoursOver && !rotate && mode === "" && at > 0) a.Why = "hours";
    else if (at > 0 && weight !== undefined && weight.Known && weight.Used >= 100 && !weight.CreditsFirst) a.Why = "spent";
    else if (mode === "session") a.Why = "session";
    else if (a.Within) a.Why = "turn";
    else if (mode === "turn" || rotate) a.Why = "new-turn";
    else if (st !== undefined && st.cacheRead + st.cacheWrite < cacheWorth) a.Why = "no-cache";
    else if (st !== undefined && cAt !== undefined && now - st.at > coldAfter(cAt.p) && !hourWarm(st.hour, now)) a.Why = "cold";
    else a.Why = "cache";

    let cs = candidates;
    let pl = plan;
    const kept = (): void => {
      const picked = candidates[at];
      const kept = candidates[0];
      if (picked !== undefined && kept !== undefined) this.ports.moveRound(scope, picked.rest, kept.rest);
      pl = { ...pl, order: moveFirst(pl.order, at).map((w) => ({ ...w, Turn: false })) };
    };
    switch (a.Why) {
      case "session": case "turn": case "cache":
        Object.assign(a, { Kept: true });
        if (at > 0) kept();
        break;
      case "strict": {
        Object.assign(a, { Kept: true });
        const who = cAt?.who() ?? "";
        const model = cAt?.model ?? "";
        const keep: number[] = [at];
        for (let i = 0; i < cs.length; i++) {
          const c = cs[i];
          if (i !== at && c !== undefined && c.sameVendor(who, model)) keep.push(i);
        }
        cs = keep.map((i) => cs[i]).filter((c): c is Candidate => c !== undefined);
        pl = { ...pl, order: keep.map((i) => pl.order[i]).filter((w): w is Weighed => w !== undefined).map((w) => ({ ...w, Turn: false })) };
        break;
      }
      case "new-turn":
        if (rotate) {
          const next = afterRound(cs, pl, at);
          cs = next.cs;
          pl = next.pl;
        }
        break;
      case "first":
        if (rotate) {
          const next = this.leastHeldAt(scope, key, cs, pl, false, scope.startsWith(this.ports.groupPrefix));
          cs = next.cs;
          pl = next.pl;
          Object.assign(a, { Spread: next.spread });
        } else if ((spread || mode === "strict") && key.includes("|agent:")) {
          const next = await this.withLead(key, cs, pl);
          cs = next.cs;
          pl = next.pl;
        } else if (spread) {
          const next = this.leastHeldAt(scope, key, cs, pl, true, scope.startsWith(this.ports.groupPrefix));
          cs = next.cs;
          pl = next.pl;
          Object.assign(a, { Spread: next.spread });
        }
        break;
    }
    if (!rotate) {
      const next = this.withSession(scope, key, sessionNamed(headers, this.ports.sessionHeaders, this.ports.sessionHeader), a, st, had, cs, pl);
      cs = next.cs;
      pl = next.pl;
      Object.assign(a, { Kept: next.a.Kept, Why: next.a.Why, LeadModel: next.a.LeadModel, Spread: next.a.Spread });
    }
    return { cs, pl, a, key };
  }

  /** The user reordered the answerer's provider after it answered. Ported from internal/gateway/affinity.go:reorderedSince. */
  reorderedSince(st: Stick, cs: readonly Candidate[]): boolean {
    for (const c of cs) {
      if (c.who() === st.who) return st.at < this.ports.reorderedAt(c.p.ID);
    }
    return false;
  }

  /** The user changed the group's routing after it answered. Ported from internal/gateway/affinity.go:reroutedSince. */
  reroutedSince(scope: string, st: Stick): boolean {
    const gid = scope.startsWith(this.ports.groupPrefix) ? scope.slice(this.ports.groupPrefix.length) : "";
    return gid !== "" && st.at < this.ports.groupRoutedAt(gid);
  }

  /** Ask a kept seat again after a moment when its failure may have passed. Ported from internal/gateway/affinity.go:keptAgain. */
  keptAgain(aff: AffinityInfo | undefined, c: Candidate, hw: HoldWriterPort, asked: boolean): number {
    if (asked || aff === undefined || !aff.Kept || aff.Why === "strict" || c.rest !== aff.Last) return 0;
    if (!hw.failed() || hw.turnedAway || hw.refused || hw.code() === 429 || !busy(hw.code(), hw.errBody())) return 0;
    return passing(hw.code(), hw.header("Retry-After"), hw.errBody(), 0);
  }
}
