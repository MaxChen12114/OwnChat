/**
 * Weighted rounds, as NGINX's smooth weighted round robin: keys weighing 3 and 1 go
 * a, a, b, a, a, a, b, a... Literal transcription of internal/routes/round.go; the mutex-guarded
 * package maps are held by a RoundStore injected into the strategies that need them.
 * @module services/gateway/routes/round
 */

/** One pool's round. Ported from internal/routes/round.go:round. */
interface Round {
  readonly cur: Map<string, number>;
  total: number;
  last: string;
}

/** The rounds, turns and drains of every pool, standing in for round.go's package maps. */
export class RoundStore {
  private readonly rounds = new Map<string, Round>();
  private readonly turns = new Map<string, number>();
  private readonly drains = new Map<string, { readonly key: string; readonly past: boolean }>();

  /** Which of keys the pool's round picks now; the pick is charged the round's total. Ported from internal/routes/round.go:Round. */
  round(pool: string, keys: readonly string[], weights: readonly number[], rests: readonly boolean[]): number {
    let r = this.rounds.get(pool);
    if (r === undefined) {
      r = { cur: new Map<string, number>(), total: 0, last: "" };
      this.rounds.set(pool, r);
    }
    // keys no longer on are dropped from the round
    const on = new Set(keys);
    for (const k of [...r.cur.keys()]) if (!on.has(k)) r.cur.delete(k);
    let best = -1;
    let total = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === undefined || rests[i] === true) continue;
      const w = weights[i] ?? 0;
      r.cur.set(k, (r.cur.get(k) ?? 0) + w);
      total += w;
      const top = best < 0 ? undefined : r.cur.get(keys[best] ?? "");
      if (best < 0 || (r.cur.get(k) ?? 0) > (top ?? 0)) best = i;
    }
    if (best < 0) return -1;
    const picked = keys[best] ?? "";
    r.cur.set(picked, (r.cur.get(picked) ?? 0) - total);
    r.total = total;
    r.last = picked;
    return best;
  }

  /** Charge the last pick to kept instead, when affinity kept a conversation with it. Ported from internal/routes/round.go:MoveRound. */
  moveRound(pool: string, picked: string, kept: string): void {
    const r = this.rounds.get(pool);
    if (r === undefined || r.last !== picked) return;
    if (!r.cur.has(kept)) return;
    r.cur.set(picked, (r.cur.get(picked) ?? 0) + r.total);
    r.cur.set(kept, (r.cur.get(kept) ?? 0) - r.total);
    r.last = kept;
  }

  /** The requests routed in turn for a pool. Ported from internal/routes/round.go:turns. */
  turn(pool: string): number {
    const n = this.turns.get(pool) ?? 0;
    this.turns.set(pool, n + 1);
    return n;
  }

  /** The seat a pool routed until used up is on. Ported from internal/routes/strategies.go:drainAt. */
  drainAt(pool: string): { readonly key: string; readonly past: boolean } {
    return this.drains.get(pool) ?? { key: "", past: false };
  }

  /** Set where a pool routed until used up is on. */
  setDrain(pool: string, key: string, past: boolean = false): void {
    this.drains.set(pool, { key, past });
  }

  /** Mark key as refused for quota or credit, for every pool on it. Ported from internal/routes/strategies.go:Drained. */
  drained(key: string): void {
    for (const [pool, at] of [...this.drains]) {
      if (at.key === key) this.drains.set(pool, { key, past: true });
    }
  }

  /** Forget what every pool's round, turn and drain hold, as a test starts anew. Ported from internal/routes/round.go:Forget. */
  forget(...pools: string[]): void {
    if (pools.length === 0) {
      this.rounds.clear();
      this.turns.clear();
      this.drains.clear();
      return;
    }
    for (const p of pools) {
      this.rounds.delete(p);
      this.turns.delete(p);
      this.drains.delete(p);
    }
  }
}
