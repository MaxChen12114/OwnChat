/**
 * Per-conversation archive lock.
 *
 * The store queue (eviction) and the compactor can both archive the same message id within
 * milliseconds of each other; without serialisation both read the same "missing" set and one
 * batch loses the primary-key race. The lock makes the dedupe read and the write one critical
 * section per conversation, and `settle()` lets a full clear wait for in-flight archives.
 * @module services/session/events/lock
 */

export interface ArchiveLock {
  /** Run `fn` after every earlier archive for the same conversation settles. */
  with<T>(conv: string, fn: () => Promise<T>): Promise<T>;
  /** Resolve after every chain currently registered has settled (success or failure). */
  settle(): Promise<void>;
}

export function createArchiveLock(): ArchiveLock {
  const chain: Record<string, Promise<unknown>> = {};

  function withLock<T>(conv: string, fn: () => Promise<T>): Promise<T> {
    const prev = chain[conv] || Promise.resolve();
    const run = prev.then(fn, fn);
    chain[conv] = run.then(function () {}, function () {});
    return run;
  }

  function settle(): Promise<void> {
    return Promise.all(Object.keys(chain).map(function (k) { return chain[k]; })).then(function () {});
  }

  return { with: withLock, settle: settle };
}
