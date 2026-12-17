/**
 * Per-key ordered queue for asynchronous mutating operations.
 *
 * Two callers modifying the same Memory Scope must not interleave their
 * read-modify-write steps. A task failure does not block later tasks.
 *
 * @module
 */

/** A queue that runs one task at a time in arrival order. */
export class SerialQueue {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => T | Promise<T>): Promise<T> {
    const next = this.#tail.then(task, task);
    this.#tail = next.catch(() => null);
    return next;
  }
}

const queues = new Map<string, SerialQueue>();

/** Return the shared queue for one canonical scope key. */
export function serialQueueForKey(key: string): SerialQueue {
  const held = queues.get(key);
  if (held !== undefined) {
    return held;
  }

  const created = new SerialQueue();
  queues.set(key, created);
  return created;
}
