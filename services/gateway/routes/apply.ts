/**
 * Registering, finding and checking a routing strategy. A checked Apply fails open: an order
 * that isn't a permutation, or a strategy that throws, leaves the pool in its listed order so
 * every route is still tried. Literal transcription of internal/routes/routes.go lines 161-230.
 * @module services/gateway/routes/apply
 */

import { Fastest, Cheapest, Drain, FreeCheapest, FreeExpiring, FreeFirst, PaceDrain, SmallFirst, Weighted } from "./strategies-extra.ts";
import { identity, LeastUsed, Ordered, Pace, Rotate, Smart, type Strategy } from "./strategies.ts";
import {
  CheapestName, DrainName, FastestName, FreeCheapestName, FreeExpiringName, FreeFirstName,
  LeastUsedName, OrderedName, PaceDrainName, PaceName, RotateName, SmallFirstName, WeightedName,
  type Seat,
} from "./seat.ts";

/** The registry, standing in for routes.go's mutex-guarded reg. */
export class RouteRegistry {
  private readonly registered = new Map<string, Strategy[]>();

  /** Register s for routing until remove is called; the last serves. Ported from internal/routes/routes.go:Register. */
  register(routing: string, s: Strategy): () => void {
    const list = this.registered.get(routing) ?? [];
    list.push(s);
    this.registered.set(routing, list);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const at = list.indexOf(s);
      if (at >= 0) list.splice(at, 1);
    };
  }

  /** The strategy serving routing: Smart for "", else the last registered. Ported from internal/routes/routes.go:Find. */
  find(routing: string): Strategy | undefined {
    if (routing === "") return Smart;
    const list = this.registered.get(routing);
    if (list === undefined || list.length === 0) return undefined;
    return list[list.length - 1];
  }

  /** Whether routing is served now. Ported from internal/routes/routes.go:Served. */
  served(routing: string): boolean {
    return this.find(routing) !== undefined;
  }
}

/** The built-in routings besides Smart. Ported from internal/routes/strategies.go:Builtin. */
export const Builtin: Readonly<Record<string, Strategy>> = {
  [OrderedName]: Ordered,
  [RotateName]: Rotate,
  [LeastUsedName]: LeastUsed,
  [PaceName]: Pace,
  [WeightedName]: Weighted,
  [FreeFirstName]: FreeFirst,
  [FastestName]: Fastest,
  [CheapestName]: Cheapest,
  [DrainName]: Drain,
  [PaceDrainName]: PaceDrain,
  [FreeExpiringName]: FreeExpiring,
  [FreeCheapestName]: FreeCheapest,
  [SmallFirstName]: SmallFirst,
};

/** The order s gives seats, checked; a bad order or a throwing strategy fails open. Ported from internal/routes/routes.go:Apply. */
export function Apply(
  s: Strategy,
  pool: string,
  seats: readonly Seat[],
  log: (message: string) => void,
): readonly number[] {
  let order: readonly number[] = identity(seats.length);
  try {
    order = s.Order(pool, seats);
  } catch (e) {
    log(`routes: ${pool}'s strategy threw: ${String(e)}`);
    return identity(seats.length);
  }
  const seen = new Set<number>();
  let ok = order.length === seats.length;
  for (const i of order) {
    if (!ok || i < 0 || i >= seats.length || seen.has(i)) {
      ok = false;
      break;
    }
    seen.add(i);
  }
  if (!ok) {
    log(`routes: ${pool}'s strategy gave ${order.join(",")} for ${seats.length} routes; trying them in order`);
    return identity(seats.length);
  }
  return order;
}
