/**
 * The lifetime of one assembled Agent, and the work that outlives one run.
 *
 * Assembly builds the extensions of a session. A run uses that assembly for its
 * own turn, but a subagent, a background job, or an extension task can still
 * need it after the turn ends. This module gives each assembly a generation
 * with a hold count, so the resources live while somebody holds them and go as
 * soon as the last hold is released.
 *
 * @module
 */

import { logger } from "@workspace/shared/logger";

/** A hold on an Assembly Generation. Releasing it twice changes nothing. */
export interface ResourceLease {
  /** Whether this holder has released its hold. */
  readonly released: boolean;
  /** Drops the hold. The last hold disposes the generation. */
  release(): Promise<void>;
}

/**
 * Work an assembly starts in the background.
 *
 * A task is tracked for the life of its session, so a delete or a shutdown can
 * stop it and wait for it. While it runs, it holds a Resource Lease, so the
 * extensions and their hooks stay available to it.
 */
export interface ExtensionTaskScope {
  /** The number of tasks that have not settled. */
  readonly activeCount: number;
  /**
   * Starts one task.
   *
   * The work receives a signal that aborts when the run aborts or the tracker
   * cancels. The returned promise resolves when the task settles, whatever it
   * threw.
   */
  spawn(
    name: string,
    work: (signal: AbortSignal) => Promise<void> | void,
    options?: { readonly signal?: AbortSignal }
  ): Promise<void>;
  /** Aborts every task and waits until each one settles. */
  cancelAll(options?: { close?: boolean }): Promise<void>;
  /** Resolves when no task is active. */
  whenIdle(): Promise<void>;
}

/** Anything that can give out a hold on its generation. */
export type LeaseHolder = {
  retain?: () => ResourceLease;
};

/** A lease that holds nothing. A partial test double gets this. */
export function noLease(): ResourceLease {
  return {
    released: true,
    release: () => Promise.resolve(),
  };
}

/**
 * Take a hold on an agent's generation, or a no-op lease when the agent has no
 * `retain`.
 *
 * A test double builds an `Agent`-shaped object with only the parts one test
 * needs. That object has no generation, and the caller still needs a lease it
 * can release.
 */
export function retainAgentLease(holder: LeaseHolder): ResourceLease {
  return holder.retain?.() ?? noLease();
}

/** What a generation disposes when its last hold goes. */
export type AssemblyGenerationOptions = {
  /** Releases the extensions of the assembly. */
  dispose(): Promise<void> | void;
};

/**
 * The assembly of one Agent, with a hold count.
 *
 * One hold is the primary hold of the run that owns the assembly. A subagent or
 * an extension task takes another. The first `retire()` drops the primary hold.
 * The extensions dispose only when the generation is retired and the count
 * reaches zero, so an idle session releases at once and a busy one keeps its
 * resources until the last holder leaves.
 */
export class AssemblyGeneration {
  #refs = 1;
  #retired = false;
  #disposed = false;
  #disposing: Promise<void> | undefined;
  readonly #disposeExtensions: () => Promise<void> | void;
  readonly #disposedPromise: Promise<void>;
  #resolveDisposed!: () => void;

  constructor(options: AssemblyGenerationOptions) {
    this.#disposeExtensions = () => options.dispose();
    this.#disposedPromise = new Promise<void>((resolve) => {
      this.#resolveDisposed = resolve;
    });
  }

  /** How many holds the generation has now. */
  get refs(): number {
    return this.#refs;
  }

  /** Whether the primary hold is gone. */
  get isRetired(): boolean {
    return this.#retired;
  }

  /** Whether the extensions are disposed. */
  get isDisposed(): boolean {
    return this.#disposed;
  }

  /** Resolves when the extensions are disposed. */
  whenDisposed(): Promise<void> {
    return this.#disposedPromise;
  }

  /**
   * Takes one hold.
   *
   * A generation that is already disposed cannot come back: the caller gets a
   * lease that holds nothing, because there is nothing left to hold.
   */
  retain(): ResourceLease {
    // A generation that is gone, or that is already disposing, cannot accept a
    // holder: the resources are on their way out and would not serve it.
    if (this.#disposed || this.#disposing !== undefined) {
      return noLease();
    }

    this.#refs += 1;
    let released = false;
    let dropping: Promise<void> | undefined;

    return {
      get released() {
        return released;
      },
      release: () => {
        if (released) {
          return dropping ?? Promise.resolve();
        }

        released = true;
        dropping = this.#drop();
        return dropping;
      },
    };
  }

  /**
   * Drops the primary hold.
   *
   * The call is safe twice. The extensions dispose on this call only when no
   * other hold remains.
   */
  async retire(): Promise<void> {
    if (this.#retired) {
      if (this.#refs === 0) {
        await this.whenDisposed();
      }
      return;
    }

    this.#retired = true;
    await this.#drop();
  }

  async #drop(): Promise<void> {
    this.#refs -= 1;

    if (this.#refs > 0 || !this.#retired) {
      return;
    }

    await this.#disposeOnce();
  }

  /** Runs the dispose work once; a second caller waits on the same promise. */
  #disposeOnce(): Promise<void> {
    if (this.#disposed) {
      return Promise.resolve();
    }
    if (this.#disposing) {
      return this.#disposing;
    }

    this.#disposing = (async () => {
      try {
        await this.#disposeExtensions();
      } finally {
        this.#disposed = true;
        this.#resolveDisposed();
      }
    })();

    return this.#disposing;
  }
}

/** One task the tracker holds. */
type TrackedTask = {
  readonly name: string;
  readonly controller: AbortController;
  readonly settled: Promise<void>;
  readonly resolveSettled: () => void;
  readonly releaseLease: (() => Promise<void>) | undefined;
  readonly parentSignal: AbortSignal | undefined;
  readonly onParentAbort: () => void;
};

/**
 * Every Extension Task of one session.
 *
 * The runner keeps one tracker per session, so a delete or a shutdown reaches
 * every task in the session subtree. An agent exposes a scope bound to its
 * generation through {@link bindLease}, and a task that the scope spawns holds
 * that generation while it runs.
 */
export class TaskTracker {
  readonly #tasks = new Set<TrackedTask>();
  readonly #idleWaiters: (() => void)[] = [];
  #closed = false;

  /** The number of tasks that have not settled. */
  get activeCount(): number {
    return this.#tasks.size;
  }

  /** Whether the tracker refuses new tasks. */
  get closed(): boolean {
    return this.#closed;
  }

  /**
   * The scope one generation offers to its extensions.
   *
   * Every task the scope spawns takes a hold from `lease`, so the assembly lives
   * until the task settles.
   */
  bindLease(lease: () => ResourceLease): ExtensionTaskScope {
    return new BoundTaskScope(this, lease);
  }

  /**
   * Starts one task and returns the promise of its settlement.
   *
   * `lease` is what a bound scope passes: the held generation. A caller that
   * holds nothing spawns a task that only the tracker knows about.
   */
  spawn(
    name: string,
    work: (signal: AbortSignal) => Promise<void> | void,
    options?: { readonly signal?: AbortSignal },
    lease?: () => ResourceLease
  ): Promise<void> {
    return this.#track(name, work, options, lease);
  }

  /**
   * Aborts every task and waits for it.
   *
   * `close` also refuses any later task, which is what a deleted session needs:
   * nothing may start after the rows are gone.
   */
  async cancelAll(options?: { close?: boolean }): Promise<void> {
    if (options?.close === true) {
      this.#closed = true;
    }

    const tasks = [...this.#tasks];
    for (const task of tasks) {
      task.controller.abort();
    }

    await Promise.all(tasks.map((task) => task.settled));
  }

  /** Resolves when no task is active. */
  whenIdle(): Promise<void> {
    if (this.#tasks.size === 0) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      this.#idleWaiters.push(resolve);
    });
  }

  #track(
    name: string,
    work: (signal: AbortSignal) => Promise<void> | void,
    options: { readonly signal?: AbortSignal } | undefined,
    lease: (() => ResourceLease) | undefined
  ): Promise<void> {
    if (this.#closed) {
      return Promise.resolve();
    }

    const controller = new AbortController();
    const parentSignal = options?.signal;
    const onParentAbort = (): void => {
      controller.abort();
    };

    if (parentSignal?.aborted === true) {
      controller.abort();
    } else {
      parentSignal?.addEventListener("abort", onParentAbort, { once: true });
    }

    const held = lease?.();
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    const task: TrackedTask = {
      name,
      controller,
      settled,
      resolveSettled,
      releaseLease:
        held === undefined ? undefined : async () => await held.release(),
      parentSignal,
      onParentAbort,
    };
    this.#tasks.add(task);

    void (async () => {
      try {
        await work(controller.signal);
      } catch (error) {
        logger.warn(`[tasks] "${name}" failed`, error);
      } finally {
        task.parentSignal?.removeEventListener("abort", task.onParentAbort);
        try {
          await task.releaseLease?.();
        } catch (error) {
          logger.warn(`[tasks] "${name}" did not release its lease`, error);
        }
        this.#tasks.delete(task);
        task.resolveSettled();
        this.#drainIdle();
      }
    })();

    return settled;
  }

  #drainIdle(): void {
    if (this.#tasks.size > 0) {
      return;
    }

    const waiters = this.#idleWaiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }
}

/** The tracker, seen from one generation's holds. */
class BoundTaskScope implements ExtensionTaskScope {
  readonly #tracker: TaskTracker;
  readonly #lease: () => ResourceLease;

  constructor(tracker: TaskTracker, lease: () => ResourceLease) {
    this.#tracker = tracker;
    this.#lease = lease;
  }

  get activeCount(): number {
    return this.#tracker.activeCount;
  }

  spawn(
    name: string,
    work: (signal: AbortSignal) => Promise<void> | void,
    options?: { readonly signal?: AbortSignal }
  ): Promise<void> {
    return this.#tracker.spawn(name, work, options, this.#lease);
  }

  cancelAll(options?: { close?: boolean }): Promise<void> {
    return this.#tracker.cancelAll(options);
  }

  whenIdle(): Promise<void> {
    return this.#tracker.whenIdle();
  }
}
