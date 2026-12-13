/**
 * The shapes and pure comparisons gateway/affinity.go's decisions read: the provider and
 * candidate a plan holds, the stick and its hour cache, and the tests that decide whether a
 * conversation goes back to its last answerer. Transcribed from internal/gateway/affinity.go.
 * Types provider.Provider/candidate/planned/Weighed live outside the reference snapshot and are
 * reconstructed here from the fields and methods affinity.go reads.
 * @module services/gateway/affinity-support
 */

import { saidAnything } from "./ir-core.ts";
import { File, Image, ToolResult, type Message } from "./ir.ts";
import type { Usage } from "./ir.ts";

/** How many tokens read from or written to the vendor's cache make a conversation worth keeping. Ported from internal/gateway/affinity.go:cacheWorth. */
export const cacheWorth: number = 1024;
/** How long a vendor keeps a prompt cached unread. Ported from internal/gateway/affinity.go:cacheCold. */
export const cacheCold: number = 5 * 60 * 1000;
/** The ChatGPT backend's cache life. Ported from internal/gateway/affinity.go:chatGPTCold. */
export const chatGPTCold: number = 60 * 60 * 1000;
/** DeepSeek's own API's cache life. Ported from internal/gateway/affinity.go:deepseekCold. */
export const deepseekCold: number = 60 * 60 * 1000;
/** An hour cache's life. Ported from internal/gateway/affinity.go:cacheHour. */
export const cacheHour: number = 60 * 60 * 1000;
/** How long a conversation's last answerer is remembered. Ported from internal/gateway/affinity.go:stickKeep. */
export const stickKeep: number = 30 * 24 * 60 * 60 * 1000;
/** How many conversations the file keeps. Ported from internal/gateway/affinity.go:sticksKept. */
export const sticksKept: number = 4096;
/** How long after its last answer a conversation still holds a key. Ported from internal/gateway/affinity.go:heldFor. */
export const heldFor: number = 30 * 60 * 1000;

/** The provider fields affinity reads. */
export interface ProviderLite {
  readonly ID: string;
  readonly Routing: string;
  readonly VendorHost: string;
  readonly Account: { readonly Agent: string; readonly User: string } | undefined;
}

/** A route a conversation could be kept on. */
export interface Candidate {
  readonly rest: string;
  readonly model: string;
  readonly effort: string;
  readonly p: ProviderLite;
  readonly place: number;
  readonly vendor: string;
  who(): string;
  sameVendor(who: string, model: string): boolean;
  isOpenRouterFree(): boolean;
}

/** One weighed route in a plan. */
export interface Weighed {
  ID: string;
  Model: string;
  Fixed: string;
  Capped: number;
  Unlisted: boolean;
  CapBack: readonly unknown[] | undefined;
  CapAmount: number;
  CapCount: number;
  CapUnit: string;
  Rest: unknown | undefined;
  Reserve: number;
  Turn: boolean;
  Fallback: boolean;
  Aside: boolean;
  Known: boolean;
  Used: number;
  CreditsFirst: boolean;
  WeekLow: boolean;
  Busy: number;
  CreditsLast: boolean;
  Kind: string;
  Via: readonly string[];
  NoCredits: boolean;
}

/** Go zero values of Weighed, with the fields affinity.go reads. */
export function newWeighed(id: string): Weighed {
  return {
    ID: id, Model: "", Fixed: "", Capped: 0, Unlisted: false, CapBack: undefined,
    CapAmount: 0, CapCount: 0, CapUnit: "", Rest: undefined, Reserve: 0, Turn: false,
    Fallback: false, Aside: false, Known: false, Used: 0, CreditsFirst: false, WeekLow: false,
    Busy: 0, CreditsLast: false, Kind: "", Via: [], NoCredits: false,
  };
}

/** The routes a gateway plans for one request. */
export interface Planned {
  readonly order: Weighed[];
  readonly left: Weighed[];
  readonly held: Candidate[];
  readonly capped: Candidate[];
  readonly routing: string;
  readonly grouped: boolean;
}

/** Go zero values of Planned. */
export function newPlanned(): Planned {
  return { order: [], left: [], held: [], capped: [], routing: "", grouped: false };
}

/** Who answered a conversation last. Ported from internal/gateway/affinity.go:stick. */
export interface Stick {
  readonly rest: string;
  readonly who: string;
  readonly model: string;
  readonly effort: string;
  readonly turn: number;
  readonly at: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly hour: HourCache;
  readonly stoodIn: boolean;
}

/** Go zero values of Stick. */
export const zeroStick: Stick = {
  rest: "", who: "", model: "", effort: "", turn: 0, at: 0,
  cacheRead: 0, cacheWrite: 0, hour: { tokens: 0, at: 0 }, stoodIn: false,
};

/** The part of a prompt the vendor keeps for an hour. Ported from internal/gateway/affinity.go:hourCache. */
export interface HourCache {
  readonly tokens: number;
  readonly at: number;
}

/** What is kept for an hour once a reply with usage u came at now. Ported from internal/gateway/affinity.go:hourCache.after. */
export function hourAfter(h: HourCache, u: Usage, now: number): HourCache {
  if (u.CacheWrite1h > 0) return { tokens: u.CacheRead + u.CacheWrite1h, at: now };
  if (h.tokens > 0 && now - h.at <= cacheHour && u.CacheRead >= h.tokens) return { tokens: h.tokens, at: now };
  return { tokens: 0, at: 0 };
}

/** Whether enough is still kept at now to stay. Ported from internal/gateway/affinity.go:hourCache.warm. */
export function hourWarm(h: HourCache, now: number): boolean {
  return h.tokens >= cacheWorth && now - h.at <= cacheHour;
}

/** How long p's vendor keeps a prompt cached unread. Ported from internal/gateway/affinity.go:coldAfter. */
export function coldAfter(p: ProviderLite): number {
  if (p.Account !== undefined && p.Account.Agent === "codex") return chatGPTCold;
  if (p.VendorHost === "api.deepseek.com") return deepseekCold;
  return cacheCold;
}

/** Whether what is cached would keep a conversation where it is. Ported from internal/gateway/affinity.go:cacheHolds. */
export function cacheHolds(st: Stick, p: ProviderLite, now: number): boolean {
  return st.cacheRead + st.cacheWrite >= cacheWorth && (now - st.at <= coldAfter(p) || hourWarm(st.hour, now));
}

/** The trace of a request's conversation. Ported from internal/gateway/affinity.go:Affinity. */
export interface AffinityInfo {
  readonly Mode: string;
  readonly Turn: number;
  readonly Within: boolean;
  readonly Last: string;
  readonly LastTurn: number;
  readonly At: number;
  readonly CacheRead: number;
  readonly CacheWrite: number;
  readonly Kept: boolean;
  readonly Why: string;
  readonly Spread: number;
  readonly Main: Weighed | undefined;
  readonly LeadModel: string;
  readonly Forked: boolean;
}

/** Go zero values of Affinity. */
export function newAffinity(mode: string): AffinityInfo {
  return {
    Mode: mode, Turn: 0, Within: false, Last: "", LastTurn: 0, At: 0,
    CacheRead: 0, CacheWrite: 0, Kept: false, Why: "", Spread: 0,
    Main: undefined, LeadModel: "", Forked: false,
  };
}

/** A fallback the provider's own model has taken back. Ported from internal/gateway/affinity.go:backToMain. */
export function backToMain(order: readonly Weighed[], at: number): boolean {
  const here = order[at];
  const first = order[0];
  return at > 0 && at < order.length && here !== undefined && first !== undefined && here.Fallback && !first.Fallback && first.Rest === undefined;
}

/** Whether a group's first-ready member is ahead of the last answerer. Ported from internal/gateway/affinity.go:backToFirst. */
export function backToFirst(cs: readonly Candidate[], order: readonly Weighed[], at: number, accounts: boolean, groupPrefix: string): boolean {
  const first = order[0];
  const here = order[at];
  const c0 = cs[0];
  const cat = cs[at];
  if (at <= 0 || at >= order.length || at >= cs.length || first === undefined || here === undefined || c0 === undefined || cat === undefined || first.Rest !== undefined || first.Aside) return false;
  if (accounts) return !first.Fallback && !here.Fallback && c0.who() !== cat.who();
  const member = (i: number): string => {
    const w = order[i];
    const c = cs[i];
    if (w === undefined || c === undefined) return "";
    if (w.Via.length > 0) return groupPrefix + (w.Via[0] ?? "");
    return c.p.ID + "/" + c.model + (c.effort === "" ? "" : "@" + c.effort);
  };
  return member(0) !== member(at);
}

/** Whether a group's first-ready member is ahead of a stand-in. Ported from internal/gateway/affinity.go:backFromStandIn. */
export function backFromStandIn(cs: readonly Candidate[], order: readonly Weighed[], at: number): boolean {
  const first = order[0];
  const c0 = cs[0];
  const cat = cs[at];
  if (at <= 0 || at >= order.length || at >= cs.length || first === undefined || c0 === undefined || cat === undefined || first.Rest !== undefined || first.Aside) return false;
  return c0.place > 0 && c0.place < cat.place;
}

/** A fallback while the provider's own leads. Ported from internal/gateway/affinity.go:standsIn. */
export function standsIn(order: readonly Weighed[], i: number): boolean {
  const w = order[i];
  const first = order[0];
  return i < order.length && w !== undefined && first !== undefined && w.Fallback && !first.Fallback;
}

/** A plugin says the model is busy while one that isn't leads. Ported from internal/gateway/affinity.go:busyBehind. */
export function busyBehind(order: readonly Weighed[], i: number): boolean {
  const w = order[i];
  const first = order[0];
  return i > 0 && i < order.length && w !== undefined && first !== undefined && w.Busy > 0 && first.Busy === 0;
}

/** A Codex account on its credits that is set to spend them last. Ported from internal/gateway/affinity.go:lastBehind. */
export function lastBehind(order: readonly Weighed[], i: number): boolean {
  const w = order[i];
  const first = order[0];
  return i > 0 && i < order.length && w !== undefined && first !== undefined && w.CreditsLast && !first.CreditsLast;
}

/** Whether order[i] is one routing would put a new conversation on. Ported from internal/gateway/affinity.go:readyForNew. */
export function readyForNew(order: readonly Weighed[], i: number): boolean {
  const w = order[i];
  if (w === undefined) return false;
  return w.Rest === undefined && !w.Aside && !standsIn(order, i) &&
    !(w.Known && w.Used >= 90 && !w.CreditsFirst && !(w.WeekLow && w.Used < 100)) &&
    !lastBehind(order, i) && !busyBehind(order, i) && !unreadBehind(order, i);
}

/** A key whose balance was never read, while one whose allowance is known leads. Ported from internal/gateway/affinity.go:unreadBehind. */
export function unreadBehind(order: readonly Weighed[], i: number): boolean {
  const w = order[i];
  const first = order[0];
  return i > 0 && i < order.length && w !== undefined && first !== undefined && w.Kind !== "account" && !w.Known && first.Known;
}

/** Move i to the front of cs and order. Stands in for the repeated append-slices in affinity.go. */
export function moveFirst<T>(list: readonly T[], i: number): T[] {
  if (i <= 0 || i >= list.length) return [...list];
  const at = list[i];
  return at === undefined ? [...list] : [at, ...list.slice(0, i), ...list.slice(i + 1)];
}

/** Which message and part a request's turn begins at. Ported from internal/gateway/affinity.go:turnAt. */
export interface TurnAt {
  readonly msg: number;
  readonly part: number;
}

/** Count the user's turns and say whether tool results carry the turn on. Ported from internal/gateway/affinity.go:turnBegun. */
export function turnBegun(req: { readonly Messages: readonly Message[] }): { readonly turn: number; readonly within: boolean; readonly at: TurnAt } {
  let turn = 0;
  let within = false;
  let at: TurnAt = { msg: 0, part: 0 };
  let answered = false;
  let results = false;
  const withImages = (m: Message): boolean => m.Parts.some((p) => p.Kind === Image || p.Kind === File);
  const read = (m: Message, here: TurnAt): void => {
    let said = saidAnything(m.Parts);
    let result = false;
    for (const p of m.Parts) {
      if (p.Kind === Image || p.Kind === File) said = true;
      if (p.Kind === ToolResult) result = true;
    }
    if (result) {
      within = true;
      results = true;
    } else if (results && withImages(m)) {
      within = true;
    } else if (said) {
      turn++;
      within = false;
      at = here;
    } else if (answered) {
      within = turn > 0;
    }
    answered = false;
  };
  for (let n = 0; n < req.Messages.length; n++) {
    const m = req.Messages[n];
    if (m === undefined) continue;
    if (m.Role === "assistant") {
      answered = true;
      results = false;
      continue;
    }
    if (m.Role !== "user") continue;
    let from = 0;
    for (let i = 0; i < m.Parts.length; i++) {
      const p = m.Parts[i];
      if (p !== undefined && p.opens === true && i > from) {
        read({ Role: m.Role, Parts: m.Parts.slice(from, i) }, { msg: n, part: from });
        from = i;
      }
    }
    read({ Role: m.Role, Parts: m.Parts.slice(from) }, { msg: n, part: from });
  }
  return { turn, within, at };
}

/** The turn and within flags for a parsed request. Ported from internal/gateway/affinity.go:turnIn. */
export function turnIn(req: { readonly Messages: readonly Message[] }): { readonly turn: number; readonly within: boolean } {
  const got = turnBegun(req);
  return { turn: got.turn, within: got.within };
}

/** The next ready seat after at, round from the end. Ported from internal/gateway/affinity.go:after. */
export function afterRound(cs: readonly Candidate[], pl: Planned, at: number): { readonly cs: readonly Candidate[]; readonly pl: Planned } {
  let outCs = cs;
  let order = [...pl.order];
  for (let d = 1; d < cs.length; d++) {
    const i = (at + d) % cs.length;
    const w = order[i];
    if (w === undefined || w.Rest !== undefined || w.Aside || standsIn(order, i) || lastBehind(order, i) || busyBehind(order, i)) continue;
    outCs = moveFirst(cs, i);
    order = moveFirst(order, i);
    for (let j = 0; j < order.length; j++) order[j] = { ...order[j], Turn: j === 0 };
    break;
  }
  return { cs: outCs, pl: { ...pl, order } };
}

/** Whether a conversation named by a header is a session. Ported from internal/gateway/affinity.go:sessionNamed. */
export function sessionNamed(headers: Readonly<Record<string, string>>, sessionHeaders: readonly string[], sessionHeader: string): boolean {
  return sessionHeaders.some((h) => (headers[h] ?? "").trim() !== "") || (headers[sessionHeader] ?? "").trim() !== "";
}
