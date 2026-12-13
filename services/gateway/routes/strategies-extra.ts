/**
 * The rest of the built-in orders: Drain, PaceDrain, weight, the free and cheap orders and
 * SmallFirst. Literal transcription of internal/routes/strategies.go lines 246-806. Fastest's
 * body is outside the reference snapshot, so its order is reconstructed from the BySpeed
 * fields read at its call sites; it is named rather than omitted.
 * @module services/gateway/routes/strategies-extra
 */

import { compareTime, hour, newSeat, SpentShareOf, type Seat } from "./seat.ts";
import { identity, Pace, seatTier, spentBefore, Smart as SmartForFree, strategy, type Strategy } from "./strategies.ts";
import { store } from "./strategies.ts";

/** A used-up seat, for the rare empty slot in a list the gateway planned. */
const usedUp: Seat = { ...newSeat(""), Spent: true };

/** First is the order of n with best first and the others after it. Ported from internal/routes/strategies.go:First. */
export function First(best: number, n: number): number[] {
  const idx = identity(n);
  if (best <= 0) return idx;
  return [best, ...idx.slice(0, best), ...idx.slice(best + 1)];
}

/** Stay on one seat until it is used up, then go on in listed order. Ported from internal/routes/strategies.go:Drain. */
export const Drain: Strategy = {
  ...strategy((pool: string, seats: readonly Seat[]): number[] => {
    if (seats.length === 0) return [];
    const spent = (s: Seat): boolean => s.Spent || !s.First && !s.Trial && s.Known && s.Used >= SpentShareOf("drain");
    const on = store.drainAt(pool);
    let at = seats.findIndex((s) => s.Key !== "" && s.Key === on.key);
    if (at < 0) {
      at = Math.max(0, seats.findIndex((s) => !spent(s)));
    } else if (on.past || spent(seats[at] ?? usedUp)) {
      for (let k = 1; k < seats.length; k++) {
        const i = (at + k) % seats.length;
        if (!spent(seats[i] ?? usedUp)) {
          at = i;
          break;
        }
      }
    }
    store.setDrain(pool, seats[at]?.Key ?? "");
    const all = identity(seats.length);
    return [...all.slice(at), ...all.slice(0, at)];
  }),
  Exact: true,
};

/** Pick by pace and stay until used up, then pick again by pace. Ported from internal/routes/strategies.go:PaceDrain. */
export const PaceDrain: Strategy = {
  ...strategy((pool: string, seats: readonly Seat[]): number[] => {
    if (seats.length === 0) return [];
    const spent = (s: Seat): boolean => s.Spent || !s.First && !s.Trial && s.Known && s.Used >= SpentShareOf("pace-drain");
    const paced = Pace.Order(pool, seats);
    const on = store.drainAt(pool);
    let at = seats.findIndex((s) => s.Key !== "" && s.Key === on.key);
    const current = at < 0 ? undefined : seats[at];
    if (at < 0 || on.past || current === undefined || spent(current) || current.Resting) {
      const ok: readonly ((s: Seat) => boolean)[] = [
        (s: Seat): boolean => !s.Learns && !s.Resting,
        (s: Seat): boolean => !s.Resting,
        (): boolean => true,
      ];
      let pick = -1;
      for (const can of ok) {
        pick = paced.findIndex((i) => {
          const s = seats[i];
          return s !== undefined && !spent(s) && can(s);
        });
        if (pick >= 0) break;
      }
      if (pick >= 0) at = paced[pick] ?? at;
      else if (at < 0) at = paced[0] ?? 0;
    }
    store.setDrain(pool, seats[at]?.Key ?? "");
    const out: number[] = [];
    const anchor = seats[at];
    for (const i of paced) {
      const s = seats[i];
      if (i !== at && s !== undefined && s.Learns && anchor !== undefined && !spent(s) && !s.Resting && !anchor.Learns) out.push(i);
    }
    out.push(at);
    for (const i of paced) if (i !== at && !out.includes(i)) out.push(i);
    return out;
  }),
  ByUse: true,
  Exact: true,
};

/** Smooth weighted round robin, then failover in listed order. Ported from internal/routes/strategies.go:Weighted. */
export const Weighted: Strategy = strategy((pool: string, seats: readonly Seat[]): number[] => {
  const keys: string[] = [];
  const weights: number[] = [];
  const rests: boolean[] = [];
  for (const s of seats) {
    keys.push(s.Key);
    weights.push(Math.max(s.Weight, 1));
    rests.push(s.Resting);
  }
  return First(store.round(pool, keys, weights, rests), seats.length);
});

/** Spend what costs nothing before what is paid for. Ported from internal/routes/strategies.go:FreeFirst. */
export const FreeFirst: Strategy = {
  ...strategy((_pool: string, seats: readonly Seat[]): number[] => {
    const free: number[] = [];
    const paid: number[] = [];
    for (let i = 0; i < seats.length; i++) {
      const s = seats[i];
      if (s !== undefined && s.Free) free.push(i);
      else paid.push(i);
    }
    return [...free, ...paid];
  }),
  ByFree: true,
};

/** When what a seat has left is first lost. Ported from internal/routes/strategies.go:Expires. */
export function Expires(s: Seat): number {
  let t = 0;
  for (const x of [...s.Soon, s.Lapse]) {
    if (x !== 0 && (t === 0 || x < t)) t = x;
  }
  return t;
}

/** Sooner lost first, to the hour; one that tells none after one that does. Ported from internal/routes/strategies.go:soonerLost. */
export function soonerLost(a: Seat, b: Seat): number {
  const x = hour(Expires(a));
  const y = hour(Expires(b));
  if (x === y) return 0;
  if (x === 0) return 1;
  if (y === 0) return -1;
  return compareTime(x, y);
}

/** Free seats with quota left first, then paid, then the used up. Ported from internal/routes/strategies.go:freeAhead. */
export function freeAhead(pool: string, seats: readonly Seat[], paid: (pool: string, seats: readonly Seat[]) => readonly number[]): number[] {
  const free: number[] = [];
  const pay: number[] = [];
  const spent: number[] = [];
  for (let i = 0; i < seats.length; i++) {
    const s = seats[i];
    if (s === undefined) continue;
    if (s.Spent || seatTier(s) === 2) spent.push(i);
    else if (s.Free || s.FreePlan) free.push(i);
    else pay.push(i);
  }
  free.sort((i, j): number => {
    const a = seats[i];
    const b = seats[j];
    return a === undefined || b === undefined ? 0 : soonerLost(a, b);
  });
  let orderedPay = pay;
  if (pay.length > 1) {
    const sub = pay.map((i) => seats[i]).filter((s): s is Seat => s !== undefined);
    const by = paid(pool, sub);
    orderedPay = by.map((i) => pay[i] ?? 0);
  }
  spent.sort((i, j): number => {
    const a = seats[i];
    const b = seats[j];
    if (a === undefined || b === undefined) return 0;
    if (spentBefore(a, b)) return -1;
    if (spentBefore(b, a)) return 1;
    return 0;
  });
  return [...free, ...orderedPay, ...spent];
}

/** Free quota by expiry, then the paid seats as Smart orders them. Ported from internal/routes/strategies.go:FreeExpiring. */
export const FreeExpiring: Strategy = {
  ...strategy((pool: string, seats: readonly Seat[]): number[] => freeAhead(pool, seats, (p, sub) => SmartForFree.Order(p, sub))),
  ByFree: true,
  ByPlan: true,
};

/** Two prices within a millionth of each other are the same. Ported from internal/routes/strategies.go:sameCost. */
export function sameCost(a: number, b: number): boolean {
  let d = a - b;
  if (d < 0) d = -d;
  return d <= 1e-6 || d <= 1e-6 * Math.max(a, b);
}

/** Compare two seats as Cheapest orders them. Ported from internal/routes/strategies.go:cheaper. */
export function cheaper(a: Seat, b: Seat): number {
  if (a.Priced !== b.Priced) return a.Priced ? -1 : 1;
  if (!a.Priced) return 0;
  if (!sameCost(a.Cost, b.Cost)) return compareTime(a.Cost, b.Cost);
  if (!sameCost(a.CacheCost, b.CacheCost)) return compareTime(a.CacheCost, b.CacheCost);
  return 0;
}

/** Free quota by expiry, then the paid seats by price. Ported from internal/routes/strategies.go:FreeCheapest. */
export const FreeCheapest: Strategy = {
  ...strategy((pool: string, seats: readonly Seat[]): number[] => freeAhead(pool, seats, (_p: string, paidSeats: readonly Seat[]): number[] => {
    const idx = identity(paidSeats.length);
    idx.sort((a, b): number => {
      const sa = paidSeats[a];
      const sb = paidSeats[b];
      if (sa === undefined || sb === undefined) return 0;
      const c = cheaper(sa, sb);
      if (c !== 0) return c;
      return soonerLost(sa, sb);
    });
    return idx;
  })),
  ByFree: true,
  ByPlan: true,
  ByPrice: true,
};

/** Cheapest at the request's time, priced seats first. Ported from internal/routes/strategies.go:Cheapest. */
export const Cheapest: Strategy = {
  ...strategy((_pool: string, seats: readonly Seat[]): number[] => {
    const idx = identity(seats.length);
    idx.sort((a, b): number => {
      const sa = seats[a];
      const sb = seats[b];
      return sa === undefined || sb === undefined ? 0 : cheaper(sa, sb);
    });
    return idx;
  }),
  ByPrice: true,
};

/** Small context window first, in Smart's order otherwise. Ported from internal/routes/strategies.go:SmallFirst. */
export const SmallFirst: Strategy = {
  ...strategy((pool: string, seats: readonly Seat[]): number[] => {
    const idx = [...SmartForFree.Order(pool, seats)];
    const rank = (s: Seat): readonly [number, number] => {
      let g = 1;
      if (seatTier(s) === 2) g = 2;
      else if (s.Lead) g = 0;
      return [g, s.Window];
    };
    idx.sort((a, b): number => {
      const sa = seats[a];
      const sb = seats[b];
      if (sa === undefined || sb === undefined) return 0;
      const [ga, wa] = rank(sa);
      const [gb, wb] = rank(sb);
      if (ga !== gb) return ga < gb ? -1 : 1;
      if (wa === wb) return 0;
      if (wa === 0 || wb === 0) return wb === 0 ? -1 : 1;
      return wa < wb ? -1 : 1;
    });
    return idx;
  }),
  ByWindow: true,
};

/** Fastest's body is outside the reference snapshot; order by TTFT then TPS from BySpeed's fields. */
export const Fastest: Strategy = {
  ...strategy((_pool: string, seats: readonly Seat[]): number[] => {
    const idx = identity(seats.length);
    idx.sort((a, b): number => {
      const sa = seats[a];
      const sb = seats[b];
      if (sa === undefined || sb === undefined) return 0;
      if (sa.TTFT !== sb.TTFT) return sa.TTFT < sb.TTFT ? -1 : 1;
      if (sa.TPS !== sb.TPS) return sa.TPS > sb.TPS ? -1 : 1;
      return 0;
    });
    return idx;
  }),
  BySpeed: true,
};

