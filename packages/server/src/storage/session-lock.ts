import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Serialize the writes that must not interleave on one key.
 *
 * A write path reads the record, decides what to append, and writes the rows
 * that the facts imply. Two of them at once would read the same last `seq` or
 * the same free `stepSeq`. This lock makes each session's chain of writes run
 * alone, and it lets the operations of one session run on different sessions at
 * the same time.
 *
 * The lock is reentrant inside one async context: a write path that holds a
 * session may call a unit that asks for the same session again. Without that,
 * the record adapter and the store units would deadlock each other.
 */
export type SessionLocks = {
  /**
   * Run `task` alone for one key.
   *
   * A Memory Scope write uses this lock type for its own registry: its
   * read-modify-write of one scope must not interleave either.
   *
   * @param key - the session or scope key whose work must not interleave.
   * @param task - the work to run while no other task holds the key.
   * @returns the value the task returns.
   */
  run<T>(key: string, task: () => T | Promise<T>): Promise<T>;
};

/** Create one lock registry. Each owner keeps its own; no registry is shared. */
export function createSessionLocks(): SessionLocks {
  const held = new AsyncLocalStorage<ReadonlySet<string>>();
  const tails = new Map<string, Promise<void>>();

  return {
    async run<T>(key: string, task: () => T | Promise<T>): Promise<T> {
      if (held.getStore()?.has(key) === true) {
        return await task();
      }

      const previous = tails.get(key) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const mine = previous.then(async () => await gate);
      tails.set(key, mine);

      try {
        await previous;
        return await held.run(new Set([...(held.getStore() ?? []), key]), task);
      } finally {
        release();
        // The last waiter removes the entry, so a long-lived server does not
        // keep one promise for every key it ever locked.
        if (tails.get(key) === mine) {
          tails.delete(key);
        }
      }
    },
  };
}
