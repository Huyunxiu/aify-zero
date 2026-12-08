import {
  applyStepSummaryDelta,
  reduceStepSnapshots,
} from "@workspace/agent-client";
import type { AgentToolSet, SessionEventRecord } from "@workspace/agent-client";
import type {
  AgentStore,
  RecordedStep,
  StepWrite,
  TurnStepPage,
} from "@workspace/agent/store";
import type { Database } from "@workspace/db";

import type { SessionEventLog } from "./event-log/types";
import type { SessionLocks } from "./session-lock";
import {
  appendStepSnapshotFacts,
  turnRowOf,
  writeTurnSummaryIn,
} from "./turn-writes";

/** The default number of steps one page of a step chain holds. */
export const DEFAULT_TURN_STEP_PAGE_SIZE = 50;
/** Maximum steps returned per step-chain page. */
export const MAX_TURN_STEP_PAGE_SIZE = 100;

/** Read the step chain of a set of turns, reduced to the last snapshot per step. */
export async function readStepChains(
  events: SessionEventLog,
  sessionId: string,
  turnIds: readonly string[]
): Promise<Map<string, RecordedStep<AgentToolSet>[]>> {
  const result = new Map<string, RecordedStep<AgentToolSet>[]>();
  if (turnIds.length === 0) {
    return result;
  }

  const facts = await events.readStepEvents({ sessionId, turnIds });
  const byTurn = new Map<string, SessionEventRecord[]>();
  for (const event of facts) {
    const { turnId } = event;
    if (!turnId) {
      continue;
    }
    const chain = byTurn.get(turnId) ?? [];
    byTurn.set(turnId, chain);
    chain.push(event);
  }

  for (const [turnId, chain] of byTurn) {
    result.set(turnId, reduceStepSnapshots(chain));
  }

  return result;
}

/**
 * Read only the targeted `(turnId, stepSeq)` step snapshots of one session.
 *
 * Used by the first-screen IM transcript loader so collapsed intermediate steps
 * are never read from the record.
 */
export async function readTargetedStepChains(
  events: SessionEventLog,
  sessionId: string,
  targets: readonly { turnId: string; stepSeqs: readonly number[] }[]
): Promise<Map<string, RecordedStep<AgentToolSet>[]>> {
  const result = new Map<string, RecordedStep<AgentToolSet>[]>();
  const nonEmpty = targets.filter((target) => target.stepSeqs.length > 0);

  for (const target of nonEmpty) {
    const facts = await events.readStepSnapshots({
      sessionId,
      turnId: target.turnId,
      stepSeqs: target.stepSeqs,
    });
    if (facts.length === 0) {
      continue;
    }

    result.set(target.turnId, reduceStepSnapshots(facts));
  }

  return result;
}

export type StepStoreOptions = {
  /** The record that holds every fact this store writes and reads. */
  readonly events: SessionEventLog;
  /** The per-session lock that serializes one session's writes. */
  readonly locks: SessionLocks;
  /** The session that owns a turn, when the reader asks from a fork. */
  readonly resolveTurnOwner?: (
    sessionId: string,
    turnId: string
  ) => Promise<string | null>;
};

export class StepStore implements Pick<
  AgentStore,
  "listTurnSteps" | "saveStep"
> {
  readonly #db: Database;
  readonly #events: SessionEventLog;
  readonly #locks: SessionLocks;
  readonly #resolveTurnOwner:
    | ((sessionId: string, turnId: string) => Promise<string | null>)
    | undefined;

  constructor(db: Database, options: StepStoreOptions) {
    this.#db = db;
    this.#events = options.events;
    this.#locks = options.locks;
    this.#resolveTurnOwner = options.resolveTurnOwner;
  }

  async #resolveTurnOwnerSessionId(
    sessionId: string,
    turnId: string
  ): Promise<string | null> {
    return (await this.#resolveTurnOwner?.(sessionId, turnId)) ?? null;
  }

  async listTurnSteps({
    sessionId,
    turnId,
    beforeStepSeq,
    afterStepSeq,
    limit,
  }: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit?: number;
  }): Promise<TurnStepPage> {
    const ownerSessionId = await this.#resolveTurnOwnerSessionId(
      sessionId,
      turnId
    );
    if (!ownerSessionId) {
      return { steps: [], hasMore: false };
    }

    const pageSize = Math.min(
      Math.max(limit ?? DEFAULT_TURN_STEP_PAGE_SIZE, 1),
      MAX_TURN_STEP_PAGE_SIZE
    );
    const forward = afterStepSeq !== undefined;

    // One position per step, so a page is a page of steps and not of events.
    const { stepSeqs: page, hasMore } = await this.#events.readStepPositions({
      sessionId: ownerSessionId,
      turnId,
      ...(beforeStepSeq === undefined ? {} : { beforeStepSeq }),
      ...(afterStepSeq === undefined ? {} : { afterStepSeq }),
      limit: pageSize,
    });
    const stepSeqs = forward ? page : page.toReversed();
    if (stepSeqs.length === 0) {
      return { steps: [], hasMore };
    }

    const facts = await this.#events.readStepSnapshots({
      sessionId: ownerSessionId,
      turnId,
      stepSeqs,
    });

    const steps = reduceStepSnapshots<AgentToolSet>(facts).map(
      (entry, index) => ({
        stepSeq: entry.stepSeq ?? stepSeqs[index]!,
        step: entry.step,
      })
    );

    const nextBeforeStepSeq = !forward && hasMore ? stepSeqs[0] : undefined;

    return {
      steps,
      hasMore,
      ...(nextBeforeStepSeq === undefined ? {} : { nextBeforeStepSeq }),
    };
  }

  async saveStep(step: StepWrite): Promise<number> {
    // One step snapshot is one fact. A later `step.metadata` or
    // `tool.output-denied` writes another snapshot; the reader keeps the newest,
    // and the record keeps both.
    await this.#locks.run(step.sessionId, async () => {
      const prev = await this.#events.readLatestStepSnapshot({
        sessionId: step.sessionId,
        turnId: step.turnId,
        stepId: step.stepId,
      });
      const stepSeq =
        prev?.stepSeq ??
        (await this.#events.nextStepSeq({
          sessionId: step.sessionId,
          turnId: step.turnId,
        }));

      await appendStepSnapshotFacts(
        { db: this.#db, events: this.#events },
        {
          sessionId: step.sessionId,
          turnId: step.turnId,
          step: step.content,
          at: step.updatedAt.getTime(),
          runId: step.streamId,
          stepSeq,
        }
      );

      const row = await turnRowOf(
        { db: this.#db, events: this.#events },
        step.sessionId,
        step.turnId
      );
      if (row === null) {
        return;
      }

      const summary = applyStepSummaryDelta(
        row.summary,
        stepSeq,
        prev?.step,
        step.content
      );
      await this.#db.transaction(
        async (tx) =>
          await writeTurnSummaryIn(tx, step.sessionId, step.turnId, summary)
      );
    });

    return 1;
  }
}
