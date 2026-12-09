import type {
  RunOutcome,
  RunResume,
  RunTrigger,
} from "@workspace/agent-client";
import type { AgentStore, OpenRun } from "@workspace/agent/store";

import type { SessionEventLog } from "./event-log/types";
import type { SessionLocks } from "./session-lock";

export type RunStoreOptions = {
  /** The record that holds every run fact. */
  readonly events: SessionEventLog;
  /** The per-session lock that serializes one session's writes. */
  readonly locks: SessionLocks;
};

export class RunStore implements Pick<
  AgentStore,
  "startRun" | "endRun" | "listOpenRuns" | "appendRecovery"
> {
  readonly #events: SessionEventLog;
  readonly #locks: SessionLocks;

  constructor(options: RunStoreOptions) {
    this.#events = options.events;
    this.#locks = options.locks;
  }

  async startRun({
    sessionId,
    runId,
    trigger,
    at,
    resume,
  }: {
    sessionId: string;
    runId: string;
    trigger: RunTrigger;
    at: number;
    resume?: RunResume;
  }): Promise<void> {
    await this.#locks.run(
      sessionId,
      async () =>
        await this.#events.append({
          sessionId,
          event: {
            type: "run.start",
            at,
            runId,
            payload: { trigger, ...(resume === undefined ? {} : { resume }) },
          },
        })
    );
  }

  async endRun({
    sessionId,
    runId,
    outcome,
    at,
    failure,
  }: {
    sessionId: string;
    runId: string;
    outcome: RunOutcome;
    at: number;
    failure?: string;
  }): Promise<void> {
    await this.#locks.run(sessionId, async () => {
      // A superseded run's own `onFinish` may arrive after its successor wrote
      // the end; the first end is the fact.
      if (await this.#events.hasRunEnd({ sessionId, runId })) {
        return;
      }

      await this.#events.append({
        sessionId,
        event: {
          type: "run.end",
          at,
          runId,
          payload: { outcome, ...(failure === undefined ? {} : { failure }) },
        },
      });
    });
  }

  async listOpenRuns(sessionId: string): Promise<OpenRun[]> {
    const facts = await this.#events.readRunFacts(sessionId);
    const open = new Map<string, number>();

    for (const fact of facts) {
      if (!fact.runId) {
        continue;
      }
      if (fact.type === "run.start") {
        open.set(fact.runId, fact.at);
      } else {
        open.delete(fact.runId);
      }
    }

    return [...open].map(([runId, startedAt]) => ({ runId, startedAt }));
  }

  async appendRecovery({
    sessionId,
    runId,
    reason,
    settledTurnIds,
    at,
  }: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void> {
    await this.#locks.run(
      sessionId,
      async () =>
        await this.#events.append({
          sessionId,
          event: {
            type: "recovery",
            at,
            runId,
            payload: { runId, reason, settledTurnIds },
          },
        })
    );
  }
}
