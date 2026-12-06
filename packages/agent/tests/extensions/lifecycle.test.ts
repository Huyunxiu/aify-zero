import { describe, expect, test, vi } from "vitest";

import {
  AssemblyGeneration,
  TaskTracker,
  noLease,
  retainAgentLease,
} from "../../src/extensions/lifecycle.js";

/** A promise and its resolver, so a test decides when a task ends. */
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
};

describe(AssemblyGeneration, () => {
  test("keeps the assembly after retirement while a lease is held", async () => {
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const generation = new AssemblyGeneration({ dispose });
    const lease = generation.retain();

    expect(generation.refs).toBe(2);

    await generation.retire();
    expect(generation.isRetired).toBeTruthy();
    expect(generation.isDisposed).toBeFalsy();

    await lease.release();
  });

  test("disposes when the retired generation loses its last hold", async () => {
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const generation = new AssemblyGeneration({ dispose });
    const lease = generation.retain();
    await generation.retire();

    await lease.release();

    expect(lease.released).toBeTruthy();
    expect(generation.isDisposed).toBeTruthy();
    expect(dispose).toHaveBeenCalledOnce();
  });

  test("disposes at once when the primary hold is the only one", async () => {
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const generation = new AssemblyGeneration({ dispose });

    await generation.retire();

    expect(generation.isDisposed).toBeTruthy();
    expect(generation.refs).toBe(0);
    expect(dispose).toHaveBeenCalledOnce();
  });

  test("releases a lease twice without touching the count again", async () => {
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const generation = new AssemblyGeneration({ dispose });
    const lease = generation.retain();
    expect(generation.refs).toBe(2);

    await lease.release();
    expect(generation.refs).toBe(1);
    await lease.release();
    expect(generation.refs).toBe(1);

    await generation.retire();
    expect({
      refs: generation.refs,
      disposed: generation.isDisposed,
      calls: dispose.mock.calls.length,
    }).toStrictEqual({ refs: 0, disposed: true, calls: 1 });
  });

  test("keeps the assembly while a second holder still works", async () => {
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const generation = new AssemblyGeneration({ dispose });
    const first = generation.retain();
    const second = generation.retain();
    expect(generation.refs).toBe(3);

    await first.release();
    await generation.retire();

    // The retired generation still serves the last holder.
    expect(generation.refs).toBe(1);
    expect(generation.isDisposed).toBeFalsy();

    await second.release();
    expect({
      refs: generation.refs,
      disposed: generation.isDisposed,
      calls: dispose.mock.calls.length,
    }).toStrictEqual({ refs: 0, disposed: true, calls: 1 });
  });

  test("retires twice without disposing twice", async () => {
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const generation = new AssemblyGeneration({ dispose });
    const lease = generation.retain();

    await generation.retire();
    await generation.retire();
    await lease.release();
    await generation.retire();

    expect(dispose).toHaveBeenCalledOnce();
  });

  test("gives a released lease after the generation is gone", async () => {
    const generation = new AssemblyGeneration({ dispose: () => {} });
    await generation.retire();

    const lease = generation.retain();

    expect(lease.released).toBeTruthy();
    await lease.release();
    expect(generation.refs).toBe(0);
  });

  test("waits on the same dispose work for every caller", async () => {
    const settled = gate();
    const generation = new AssemblyGeneration({
      dispose: () => settled.promise,
    });
    const lease = generation.retain();

    const retired = generation.retire();
    const released = lease.release();
    await Promise.resolve();

    expect(generation.isDisposed).toBeFalsy();
    settled.open();
    await Promise.all([retired, released]);
    await generation.whenDisposed();
    expect(generation.isDisposed).toBeTruthy();
  });
});

describe(retainAgentLease, () => {
  test("returns a no-op lease for an agent without a generation", async () => {
    const lease = retainAgentLease({});

    expect(lease.released).toBeTruthy();
    await lease.release();
  });

  test("takes the agent's own hold", async () => {
    const release = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const lease = retainAgentLease({
      retain: () => ({ released: false, release }),
    });

    expect(lease.released).toBeFalsy();
    await lease.release();
    expect(release).toHaveBeenCalledOnce();
  });

  test("noLease releases without doing anything", () => {
    expect(noLease().released).toBeTruthy();
  });
});

describe(TaskTracker, () => {
  test("holds a lease for the life of one task", async () => {
    const generation = new AssemblyGeneration({ dispose: () => {} });
    const tracker = new TaskTracker();
    const scope = tracker.bindLease(() => generation.retain());
    const work = gate();

    const running = scope.spawn("title", () => work.promise);

    expect(scope.activeCount).toBe(1);
    expect(generation.refs).toBe(2);
    await generation.retire();
    expect(generation.isDisposed).toBeFalsy();

    work.open();
    await running;
    expect(scope.activeCount).toBe(0);
    expect(generation.isDisposed).toBeTruthy();
  });

  test("releases the lease when the work throws", async () => {
    const generation = new AssemblyGeneration({ dispose: () => {} });
    const tracker = new TaskTracker();
    const scope = tracker.bindLease(() => generation.retain());

    await scope.spawn("bad", () => {
      throw new Error("boom");
    });
    await generation.retire();

    expect(scope.activeCount).toBe(0);
    expect(generation.isDisposed).toBeTruthy();
  });

  test("cancels every task and waits for each signal", async () => {
    const tracker = new TaskTracker();
    const signals: AbortSignal[] = [];

    for (const name of ["a", "b"]) {
      void tracker.spawn(
        name,
        (signal) =>
          new Promise<void>((resolve) => {
            signals.push(signal);
            signal.addEventListener("abort", () => resolve(), { once: true });
          })
      );
    }

    expect(tracker.activeCount).toBe(2);

    await tracker.cancelAll();

    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBeTruthy();
    expect(tracker.activeCount).toBe(0);
  });

  test("closes to new work when asked", async () => {
    const tracker = new TaskTracker();
    const work = vi.fn<() => Promise<void>>(() => Promise.resolve());

    await tracker.cancelAll({ close: true });
    await tracker.spawn("late", work);

    expect(tracker.closed).toBeTruthy();
    expect(work).not.toHaveBeenCalled();
  });

  test("links the parent signal to the task", async () => {
    const tracker = new TaskTracker();
    const parent = new AbortController();
    let received: AbortSignal | undefined;

    const running = tracker.spawn(
      "linked",
      async (signal) => {
        received = signal;
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      { signal: parent.signal }
    );

    parent.abort();
    await running;

    expect(received?.aborted).toBeTruthy();
  });

  test("whenIdle resolves after the last task settles", async () => {
    const tracker = new TaskTracker();
    const work = gate();

    void tracker.spawn("slow", () => work.promise);
    const idle = tracker.whenIdle();
    let settled = false;
    void idle.then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBeFalsy();

    work.open();
    await idle;
    expect(settled).toBeTruthy();
  });
});
