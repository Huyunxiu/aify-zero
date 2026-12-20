import type {
  AgentTurn,
  AgentStreamEvent,
  RunResume,
  RunTrigger,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";

import type { Agent } from "../agents";
import type {
  RunHandle,
  SessionEventRegistry,
  StartedTurns,
} from "../session-events";
import type { AgentStore, SessionEndStatus } from "../storage";
import type { AgentToolSet } from "../types";

/** The store writes that bracket one run. */
export type RunLifecycleStore = Pick<
  AgentStore,
  "startRun" | "endRun" | "setActiveStream" | "clearActiveStream"
>;

/** The ending a run records in the Session Event Log. */
export type RunOutcome = "done" | "failed" | "canceled" | "superseded";

/** Map how a stream ended to the outcome of its run. */
export function outcomeOfRunStatus(status: SessionEndStatus): RunOutcome {
  if (status === "error") {
    return "failed";
  }
  if (status === "canceled" || status === "timed-out") {
    return "canceled";
  }
  return "done";
}

/** A promise for the run handle that settles before the handle exists. */
type PendingRun = {
  cancel: () => void;
  promise: Promise<RunHandle | undefined>;
  resolve: (run: RunHandle) => void;
};

/**
 * A promise for the run handle that settles before the handle exists.
 *
 * `onFinish` can run before `agent.stream` resolves. It waits on this promise
 * so the agent is released before the run settles; `cancel` settles it when the
 * stream never starts, so the wait cannot hang.
 */
function pendingRun(): PendingRun {
  let settle!: (run: RunHandle | undefined) => void;
  const promise = new Promise<RunHandle | undefined>((resolve) => {
    settle = resolve;
  });

  return {
    cancel: () => settle(undefined),
    promise,
    resolve: (run) => settle(run),
  };
}

export type LaunchRunInput = {
  sessionId: string;
  runId: string;
  agent: Agent;
  trigger: RunTrigger;
  at: number;
  resume?: RunResume;
  /** Starts the agent stream with the finish handler of this run. */
  stream: (
    onFinish: (
      status: SessionEndStatus,
      turn: AgentTurn<AgentToolSet> | undefined
    ) => Promise<void>
  ) => Promise<ReadableStream<AgentStreamEvent<AgentToolSet>>>;
  /**
   * When the session's active stream marker is written. A compaction or child
   * run writes it before the stream so a fast finish can clear it; a main run
   * writes it after registration so its first marker lands once the run owns
   * the session.
   */
  marker: "before-stream" | "after-register";
  /** Whether the marker writes count as session activity. */
  recordActivity: boolean;
  /** Map how the stream ended to the status the run settles with. */
  mapStatus?: (status: SessionEndStatus) => SessionEndStatus;
  /** Map how the stream ended to the outcome of this run. */
  outcome?: (status: SessionEndStatus) => RunOutcome;
  /** Map how the stream ended to the status the session row keeps. */
  clearStatus?: (status: SessionEndStatus) => SessionEndStatus;
  /** Map how the stream ended to the status a failed start keeps. */
  errorStatus?: SessionEndStatus;
  /** The turns the run claimed, resolved after the stream opens. */
  started?: () => StartedTurns | Promise<StartedTurns>;
  /** Work after `registerRun`, before the active marker when it comes after registration. */
  afterRegister?: (previous: RunHandle | undefined) => Promise<void> | void;
  /** Work after the run records its end and clears the marker. */
  afterSettle?: (input: {
    status: SessionEndStatus;
    turn: AgentTurn<AgentToolSet> | undefined;
  }) => Promise<void> | void;
  /**
   * Hold this owner's lock around the whole settlement: the release, the end
   * record, the marker clear, and `afterSettle`. A caller that serializes other
   * decisions by the same session uses this to keep them out of the window
   * where the registry no longer has the run.
   */
  serializeSettle?: (work: () => Promise<void>) => Promise<void>;
  /** Work after a failed start cleared its records, before the error is rethrown. */
  afterStartError?: (error: unknown) => Promise<void> | void;
  /** Extra release work when the stream cannot start. */
  onStartError?: (error: unknown) => Promise<void> | void;
  /** Whether a failed start clears the session marker. Defaults to true for `before-stream`. */
  clearOnStartError?: boolean;
};

/**
 * Shared machinery for every run: the main turn, compaction, and a subagent.
 *
 * One implementation owns the `run.start` / `run.end` pair, the active-stream
 * marker, and the registration race. Callers supply only their own assembly,
 * stream options, and the work that follows settlement.
 */
export class RunLifecycle {
  readonly #store: RunLifecycleStore;
  readonly #registry: SessionEventRegistry<AgentToolSet>;
  readonly #warn: (message: string, error?: unknown) => void;

  constructor(input: {
    store: RunLifecycleStore;
    registry: SessionEventRegistry<AgentToolSet>;
    warn?: (message: string, error?: unknown) => void;
  }) {
    this.#store = input.store;
    this.#registry = input.registry;
    this.#warn = input.warn ?? (() => undefined);
  }

  /** Record a run's end, and keep settlement from depending on that write. */
  async recordRunEnd(input: {
    sessionId: string;
    runId: string;
    outcome: RunOutcome;
    failure?: string;
  }): Promise<void> {
    try {
      await this.#store.endRun({ ...input, at: Date.now() });
    } catch (error) {
      this.#warn("[runner] failed to record the run end", error);
    }
  }

  /** Start one run, register its stream, and settle it when the stream ends. */
  async launch(input: LaunchRunInput): Promise<void> {
    const { sessionId, runId, agent } = input;
    const outcome = input.outcome ?? outcomeOfRunStatus;
    const clearStatus =
      input.clearStatus ?? ((status: SessionEndStatus) => status);
    const errorStatus = input.errorStatus ?? "error";
    const clearsOnError =
      input.clearOnStartError ?? input.marker === "before-stream";
    const registration = pendingRun();
    let previous: RunHandle | undefined;
    let registeredRun: RunHandle | undefined;

    const finish = async (
      status: SessionEndStatus,
      turn: AgentTurn<AgentToolSet> | undefined
    ): Promise<void> => {
      const run = await registration.promise;
      if (run === undefined) {
        return;
      }
      const settle = async (): Promise<void> => {
        const settledStatus = input.mapStatus?.(status) ?? status;
        try {
          await this.#registry.finishRun(run);
        } catch (error) {
          this.#warn("[runner] failed to release the run", error);
        }
        try {
          await this.#store.endRun({
            sessionId,
            runId,
            outcome: outcome(settledStatus),
            at: Date.now(),
          });
        } catch (error) {
          this.#warn("[runner] failed to record the run end", error);
        }
        try {
          await this.#store.clearActiveStream(
            sessionId,
            runId,
            clearStatus(settledStatus),
            { recordActivity: input.recordActivity }
          );
        } catch (error) {
          this.#warn("[runner] failed to clear the active stream", error);
        }
        await input.afterSettle?.({ status: settledStatus, turn });
      };
      if (input.serializeSettle === undefined) {
        await settle();
      } else {
        await input.serializeSettle(settle);
      }
    };

    try {
      await this.#store.startRun({
        sessionId,
        runId,
        trigger: input.trigger,
        at: input.at,
        ...(input.resume === undefined ? {} : { resume: input.resume }),
      });
      if (input.marker === "before-stream") {
        await this.#store.setActiveStream(sessionId, runId, {
          recordActivity: input.recordActivity,
        });
      }
      const stream = await input.stream(finish);
      const started = input.started === undefined ? {} : await input.started();
      previous = this.#registry.liveRun(sessionId);
      const run = this.#registry.registerRun(runId, agent, stream, started);
      registeredRun = run;
      await input.afterRegister?.(previous);
      if (input.marker === "after-register") {
        await this.#store.setActiveStream(sessionId, runId, {
          recordActivity: input.recordActivity,
        });
      }
      // Resolve only after the post-register work lands. A fast finish waits
      // here, so the marker cannot be written after the run has cleared it.
      registration.resolve(run);
    } catch (error) {
      registration.cancel();
      if (registeredRun !== undefined) {
        try {
          await this.#registry.finishRun(registeredRun);
        } catch (releaseError) {
          this.#warn(
            "[runner] failed to release the run after a failed start",
            releaseError
          );
        }
      }
      try {
        await agent.dispose();
      } catch (disposeError) {
        this.#warn(
          "[runner] failed to dispose the agent after a failed start",
          disposeError
        );
      }
      try {
        await input.onStartError?.(error);
      } catch (cleanupError) {
        this.#warn("[runner] failed to release the failed run", cleanupError);
      }
      await this.recordRunEnd({
        sessionId,
        runId,
        outcome: "failed",
        failure: getErrorMessage(error),
      });
      if (clearsOnError) {
        try {
          await this.#store.clearActiveStream(sessionId, runId, errorStatus, {
            recordActivity: input.recordActivity,
          });
        } catch (clearError) {
          this.#warn("[runner] failed to clear the active stream", clearError);
        }
      }
      try {
        await input.afterStartError?.(error);
      } catch (notifyError) {
        this.#warn("[runner] failed to announce a failed start", notifyError);
      }
      throw error;
    }
  }
}
