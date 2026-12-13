/**
 * The strategies that order a pool. Literal transcription of internal/routes/strategies.go:
 * Smart, Ordered, Rotate, LeastUsed and Pace, with the shared tier and wallet comparisons.
 * time.Time is an epoch millisecond number; sorting is stable as Go's sort.SliceStable is.
 * @module services/gateway/routes/strategies
 */

import { compareTime, hour, LowShare, SpentShare, type Seat } from "./seat.ts";
import { RoundStore } from "./round.ts";

/** An order of a pool, and what the gateway must read to weigh it. Ported from internal/routes/routes.go:Strategy. */
export interface Strategy {
  readonly Order: (pool: string, seats: readonly Seat[]) => readonly number[];
  /** its order stands as it says */
  readonly Exact: boolean;
  readonly ByUse: boolean;
  readonly ByFree: boolean;
  readonly ByPlan: boolean;
  readonly BySpeed: boolean;
  readonly ByPrice: boolean;
  readonly ByWindow: boolean;
}

/** A Strategy with Go's zero values. */
export function strategy(order: (pool: string, seats: readonly Seat[]) => readonly number[]): Strategy {
  return { Order: order, Exact: false, ByUse: false, ByFree: false, ByPlan: false, BySpeed: false, ByPrice: false, ByWindow: false };
}

/** 0 for a share with room, 1 for low, 2 for all but used up. Ported from internal/routes/strategies.go:tier. */
export function tier(share: number): number {
  if (share >= SpentShare) return 2;
  if (share >= LowShare) return 1;
  return 0;
}

/** Where a seat with room has credits lapsing soon. Ported from internal/routes/strategies.go:urgent. */
export function urgent(s: Seat): boolean {
  return tier(s.Used) === 0 && s.Lapsing >= 0.1;
}

/** Tier of a seat's share, with First, Trial and WeekLow keeping it with those that have room. Ported from internal/routes/strategies.go:seatTier. */
export function seatTier(s: Seat): number {
  if (s.First) return 0;
  if (s.Trial && s.Known && s.Used >= SpentShare) return 0;
  const t = tier(s.Used);
  if (t !== 1 || !s.WeekLow) return t;
  return 0;
}

/** The indexes 0..n-1. Ported from internal/routes/strategies.go:identity. */
export function identity(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

/** How a pool's wallets go by what they have left. Ported from internal/routes/strategies.go:byLeft. */
export function byLeft(seats: readonly Seat[], before?: (a: Seat, b: Seat) => boolean): ((i: number, j: number) => number) | undefined {
  const told: number[] = [];
  for (let i = 0; i < seats.length; i++) {
    const s = seats[i];
    if (s !== undefined && s.LeftIn !== "") told.push(i);
  }
  if (told.length === 0) return undefined;
  if (before !== undefined) {
    told.sort((a, b) => {
      const sa = seats[a];
      const sb = seats[b];
      if (sa === undefined || sb === undefined) return 0;
      if (before(sa, sb)) return -1;
      if (before(sb, sa)) return 1;
      return 0;
    });
  }
  const place: number[] = [];
  for (let i = 0; i < seats.length; i++) place.push(seats.length);
  const kinds: string[] = [];
  const places = new Map<string, number[]>();
  for (let p = 0; p < told.length; p++) {
    const i = told[p];
    const s = i === undefined ? undefined : seats[i];
    if (s === undefined) continue;
    const inWallet = s.LeftIn;
    if (!places.has(inWallet)) kinds.push(inWallet);
    const ps = places.get(inWallet) ?? [];
    ps.push(p);
    places.set(inWallet, ps);
  }
  for (const inWallet of kinds) {
    const ps = places.get(inWallet) ?? [];
    const ids = ps.map((p) => told[p] ?? 0);
    ids.sort((a, b) => {
      const sa = seats[a];
      const sb = seats[b];
      if (sa === undefined || sb === undefined) return 0;
      if (sa.Left > sb.Left) return -1;
      if (sa.Left < sb.Left) return 1;
      return 0;
    });
    for (let k = 0; k < ps.length; k++) {
      const p = ps[k];
      const id = ids[k];
      if (p !== undefined && id !== undefined) place[id] = p;
    }
  }
  return (i: number, j: number): number => compareTime(place[i] ?? 0, place[j] ?? 0);
}

/** What Pace and LeastUsed go by after a wallet's balance. Ported from internal/routes/strategies.go:fewerTokens. */
export function fewerTokens(a: Seat, b: Seat): boolean {
  return a.Tokens < b.Tokens;
}

/** Order two seats all but used up: one that goes on on its credits first, then the one with most left. Ported from internal/routes/strategies.go:spentBefore. */
export function spentBefore(a: Seat, b: Seat): boolean {
  if (a.Credits !== b.Credits) return a.Credits;
  return a.Used < b.Used;
}

/** Put Lead seats ahead of the rest, each side in order's own order. Ported from internal/routes/strategies.go:leadFirst. */
export function leadFirst(seats: readonly Seat[], order: readonly number[]): number[] {
  const lead: number[] = [];
  const rest: number[] = [];
  for (const i of order) {
    const s = seats[i];
    if (s !== undefined && s.Lead && seatTier(s) < 2) lead.push(i);
    else rest.push(i);
  }
  if (lead.length === 0) return [...order];
  return [...lead, ...rest];
}

/** The default: soonest renewal of the biggest window, while one learning goes first once. Ported from internal/routes/strategies.go:Smart. */
export const Smart: Strategy = strategy((_pool: string, seats: readonly Seat[]): number[] => {
  const left = byLeft(seats);
  const fine: number[] = [];
  const low: number[] = [];
  const spent: number[] = [];
  for (let i = 0; i < seats.length; i++) {
    const s = seats[i];
    if (s === undefined) continue;
    switch (seatTier(s)) {
      case 2: spent.push(i); break;
      case 1: low.push(i); break;
      default: fine.push(i);
    }
  }
  fine.sort((i, j): number => {
    const a = seats[i];
    const b = seats[j];
    if (a === undefined || b === undefined) return 0;
    if (a.Learns !== b.Learns) return a.Learns ? -1 : 1;
    const ri = a.Soon.slice(Math.min(a.Unreached, a.Soon.length));
    const rj = b.Soon.slice(Math.min(b.Unreached, b.Soon.length));
    for (let k = 0; k < Math.max(ri.length, rj.length); k++) {
      const x = k < ri.length ? hour(ri[k] ?? 0) : 0;
      const y = k < rj.length ? hour(rj[k] ?? 0) : 0;
      if (x === y) continue;
      if (x === 0 || y === 0) return y === 0 ? -1 : 1;
      return compareTime(x, y);
    }
    const x = hour(a.Lapse);
    const y = hour(b.Lapse);
    if (x === y) {
      const c = left === undefined ? 0 : left(i, j);
      return c < 0 ? -1 : c > 0 ? 1 : 0;
    }
    if (x === 0 || y === 0) return y === 0 ? -1 : 1;
    return compareTime(x, y);
  });
  low.sort((i, j): number => {
    const a = seats[i];
    const b = seats[j];
    if (a === undefined || b === undefined) return 0;
    if (a.Used === b.Used) return 0;
    return a.Used < b.Used ? -1 : 1;
  });
  spent.sort((i, j): number => {
    const a = seats[i];
    const b = seats[j];
    if (a === undefined || b === undefined) return 0;
    if (spentBefore(a, b)) return -1;
    if (spentBefore(b, a)) return 1;
    return 0;
  });
  return leadFirst(seats, [...fine, ...low, ...spent]);
});

/** Try a pool in its order. Ported from internal/routes/strategies.go:Ordered. */
export const Ordered: Strategy = { ...strategy((_pool: string, seats: readonly Seat[]): number[] => identity(seats.length)), Exact: true };

/** Start each request one further along the pool. Ported from internal/routes/strategies.go:Rotate. */
export const Rotate: Strategy = strategy((pool: string, seats: readonly Seat[]): number[] => {
  if (seats.length === 0) return [];
  const n = store.turn(pool) % seats.length;
  const all = identity(seats.length);
  return [...all.slice(n), ...all.slice(0, n)];
});

/** Least share used, then what magpie sent lately. Ported from internal/routes/strategies.go:LeastUsed. */
export const LeastUsed: Strategy = {
  ...strategy((_pool: string, seats: readonly Seat[]): number[] => {
    const left = byLeft(seats, fewerTokens);
    const shared = (s: Seat): boolean => {
      if (!s.Known) return false;
      if (s.Used > 0) return true;
      return s.Soon.some((at) => at !== 0);
    };
    const place = (s: Seat): number => {
      let t = tier(s.Used);
      if (s.Trial && s.Known && t === 2) t = 0;
      if (s.Learns) return 0;
      if (t === 0 && shared(s)) return 1;
      if (t === 0) return 2;
      return t + 2;
    };
    const idx = identity(seats.length);
    idx.sort((a, b): number => {
      const sa = seats[a];
      const sb = seats[b];
      if (sa === undefined || sb === undefined) return 0;
      const pa = place(sa);
      const pb = place(sb);
      if (pa !== pb) return pa < pb ? -1 : 1;
      const ta = tier(sa.Used);
      const tb = tier(sb.Used);
      if (ta === 2 && tb === 2 && sa.Credits !== sb.Credits) return sa.Credits ? -1 : 1;
      const ua = urgent(sa);
      const ub = urgent(sb);
      if (ua !== ub) return ua ? -1 : 1;
      if (ua && hour(sa.Lapse) !== hour(sb.Lapse)) return compareTime(sa.Lapse, sb.Lapse);
      if (sa.Used !== sb.Used) return sa.Used < sb.Used ? -1 : 1;
      if (left !== undefined) {
        const c = left(a, b);
        if (c !== 0) return c < 0 ? -1 : 1;
      }
      if (sa.Tokens === sb.Tokens) return 0;
      return sa.Tokens < sb.Tokens ? -1 : 1;
    });
    return idx;
  }),
  ByUse: true,
};

/** Most week left per hour until it renews. Ported from internal/routes/strategies.go:Pace. */
export const Pace: Strategy = {
  ...strategy((_pool: string, seats: readonly Seat[]): number[] => {
    const byPace: number[] = [];
    for (let i = 0; i < seats.length; i++) {
      const s = seats[i];
      if (s !== undefined && seatTier(s) === 0 && !s.Learns) byPace.push(i);
    }
    byPace.sort((a, b): number => {
      const sa = seats[a];
      const sb = seats[b];
      if (sa === undefined || sb === undefined) return 0;
      return sa.Pace > sb.Pace ? -1 : 1;
    });
    const band: number[] = [];
    for (let i = 0; i < seats.length; i++) band.push(0);
    let top = 0;
    for (let k = 0; k < byPace.length; k++) {
      const i = byPace[k];
      const s = i === undefined ? undefined : seats[i];
      if (s === undefined) continue;
      const p = s.Pace;
      if (k === 0 || p < 0.9 * top) {
        top = p;
        if (k > 0) {
          const prev = byPace[k - 1] ?? 0;
          band[i] = (band[prev] ?? 0) + 1;
          continue;
        }
      } else {
        const prev = byPace[k - 1] ?? 0;
        band[i] = band[prev] ?? 0;
      }
    }
    const left = byLeft(seats, fewerTokens);
    const idx = identity(seats.length);
    idx.sort((a, b): number => {
      const sa = seats[a];
      const sb = seats[b];
      if (sa === undefined || sb === undefined) return 0;
      const ta = seatTier(sa);
      const tb = seatTier(sb);
      if (ta !== tb) return ta < tb ? -1 : 1;
      if (ta === 2 && sa.Credits !== sb.Credits) return sa.Credits ? -1 : 1;
      if (ta > 0) {
        if (sa.Used !== sb.Used) return sa.Used < sb.Used ? -1 : 1;
      } else if (sa.Learns !== sb.Learns) {
        return sa.Learns ? -1 : 1;
      } else if ((band[a] ?? 0) !== (band[b] ?? 0)) {
        return (band[a] ?? 0) < (band[b] ?? 0) ? -1 : 1;
      } else if (left !== undefined) {
        const c = left(a, b);
        if (c !== 0) return c < 0 ? -1 : 1;
      }
      if (sa.Tokens === sb.Tokens) return 0;
      return sa.Tokens < sb.Tokens ? -1 : 1;
    });
    return idx;
  }),
  ByUse: true,
};

/** The rounds, turns and drains the strategies share. */
export const store: RoundStore = new RoundStore();
