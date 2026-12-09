import { logger } from "@workspace/shared/logger";

import { DEFAULT_SCAN_INTERVAL_MS } from "../timers/scheduler";
import type {
  AutomationSchedulerState,
  AutomationStore,
  FiredAutomation,
} from "./types";

/**
 * The scan loop of the Automation store.
 *
 * It does one thing: asks the store to fire every due Automation, then wakes the
 * sessions that received work. It does not run a model and it does not take the
 * run lock: starting a run stays the runner's job (ADR 0012).
 *
 * The cadence is the Timer cadence. One clock for both keeps a single answer to
 * "how late can a scheduled thing be", and a person can learn it once.
 */
export class AutomationScheduler {
  readonly #store: AutomationStore;
  /** Wakes one session; the runner owns the queue. */
  readonly #wake: (sessionId: string) => void;
  readonly #intervalMs: number;
  readonly #onFired: ((fired: readonly FiredAutomation[]) => void) | undefined;
  readonly #now: () => number;
  readonly #warn: (message: string, error?: unknown) => void;

  #handle: ReturnType<typeof setInterval> | undefined;
  /** The scan in flight; `stop()` waits for it. */
  #scanning: Promise<void> | undefined;
  #stopped = false;
  #lastScanAt: number | null = null;
  #lastFired = 0;

  constructor(options: {
    store: AutomationStore;
    wake: (sessionId: string) => void;
    intervalMs?: number;
    onFired?: (fired: readonly FiredAutomation[]) => void;
    now?: () => number;
    warn?: (message: string, error?: unknown) => void;
  }) {
    this.#store = options.store;
    this.#wake = options.wake;
    this.#intervalMs = options.intervalMs ?? DEFAULT_SCAN_INTERVAL_MS;
    this.#onFired = options.onFired;
    this.#now = options.now ?? Date.now;
    this.#warn =
      options.warn ??
      ((message, error) => {
        logger.warn(message, error);
      });

    if (!Number.isFinite(this.#intervalMs) || this.#intervalMs <= 0) {
      throw new Error(
        `invalid automation scan interval: expected a positive finite number of milliseconds, got ${JSON.stringify(this.#intervalMs)}`
      );
    }
  }

  /**
   * Start scanning.
   *
   * The first scan runs at once, so a firing missed while the app was closed
   * lands on startup and not one interval later (ADR 0031). A second call does
   * nothing.
   */
  start(): void {
    if (this.#handle !== undefined) {
      return;
    }

    this.#stopped = false;
    this.#handle = setInterval(() => {
      void this.#scan();
    }, this.#intervalMs);
    // A scan loop must not hold the process open.
    this.#handle.unref?.();

    void this.#scan();
  }

  /** Stop scanning; the scan in flight finishes. */
  async stop(): Promise<void> {
    this.#stopped = true;

    if (this.#handle !== undefined) {
      clearInterval(this.#handle);
      this.#handle = undefined;
    }

    await this.#scanning;
  }

  /** Read-only state: the cadence, the counts, and the last two results. */
  async state(): Promise<AutomationSchedulerState> {
    const counts = await this.#store.automationCounts();

    return {
      intervalMs: this.#intervalMs,
      enabled: counts.enabled,
      total: counts.total,
      lastScanAt: this.#lastScanAt,
      lastFired: this.#lastFired,
    };
  }

  /**
   * Scan once.
   *
   * A scan that is still running returns at once: slow work must not pile up. A
   * failed scan only writes a log, because one locked row must not stop the loop
   * for good.
   */
  async #scan(): Promise<void> {
    if (this.#stopped || this.#scanning !== undefined) {
      return;
    }

    // The clock is read when the scan starts, not when it ends: `dueAt` must not
    // move under a long transaction.
    const running = this.#fire();
    this.#scanning = running;

    try {
      await running;
    } finally {
      this.#scanning = undefined;
    }
  }

  async #fire(): Promise<void> {
    try {
      const now = this.#now();
      const fired = await this.#store.fireDueAutomations(now);

      this.#lastScanAt = now;
      this.#lastFired = fired.length;

      if (fired.length === 0) {
        return;
      }

      if (this.#onFired !== undefined) {
        try {
          this.#onFired(fired);
        } catch (error) {
          this.#warn("[automations] fired observer threw", error);
        }
      }

      // One session can receive several firings; one wake is enough, because the
      // runner takes the whole batch.
      const sessionIds = new Set(
        fired
          .map((firing) => firing.sessionId)
          .filter((id): id is string => id !== null)
      );

      for (const sessionId of sessionIds) {
        this.#wake(sessionId);
      }
    } catch (error) {
      this.#warn("[automations] scan failed", error);
    }
  }
}

/** Build a scan loop. */
export const createAutomationScheduler = (options: {
  store: AutomationStore;
  wake: (sessionId: string) => void;
  intervalMs?: number;
  onFired?: (fired: readonly FiredAutomation[]) => void;
  now?: () => number;
  warn?: (message: string, error?: unknown) => void;
}): AutomationScheduler => new AutomationScheduler(options);
