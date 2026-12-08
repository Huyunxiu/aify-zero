/**
 * One ordered queue of asynchronous work.
 *
 * Two callers that change the same Bot's memory must not interleave: an edit
 * that reads, replaces, and writes would otherwise lose the other edit. The
 * queue runs one task at a time and starts the next only when the previous
 * settles. A task that fails does not stop the queue.
 *
 * @module
 */

/** A queue that runs one task at a time, in the order the tasks arrived. */
export class SerialQueue {
  #tail: Promise<unknown> = Promise.resolve();

  /**
   * Run one task after every task that arrived before it.
   *
   * @param task - the work to run.
   * @returns the task's own result, so a caller reads its error and value.
   */
  run<T>(task: () => T | Promise<T>): Promise<T> {
    const next = this.#tail.then(task, task);
    this.#tail = next.catch(() => null);

    return next;
  }
}

/** The queue of each Bot; one Bot's writes share one queue. */
const queues = new Map<string, SerialQueue>();

/** The queue for one Bot. */
export function serialQueueOf(botId: string): SerialQueue {
  const held = queues.get(botId);
  if (held !== undefined) {
    return held;
  }

  const created = new SerialQueue();
  queues.set(botId, created);

  return created;
}
