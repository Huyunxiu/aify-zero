import { reduceStepSnapshots } from "@workspace/agent-client";
import type {
  AgentStep,
  AgentToolSet,
  SessionEventRecord,
} from "@workspace/agent-client";
import type {
  AgentStore,
  RecordedStep,
  StepWrite,
} from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_event_table } from "@workspace/db";
import { and, asc, eq, gt, inArray } from "drizzle-orm";

import {
  appendEventIn,
  assertStepEventRoom,
  recomputeTurnSummaryIn,
  stepSeqForIn,
  toSessionEventRecord,
} from "./session-record";
import type { Transaction } from "./types";

/** The default number of steps one page of a step chain holds. */
export const DEFAULT_TURN_STEP_PAGE_SIZE = 50;

/** Read the step chain of a set of turns, reduced to the last snapshot per step. */
export async function readStepChains(
  handle: Pick<Transaction, "select">,
  sessionId: string,
  turnIds: readonly string[]
): Promise<Map<string, RecordedStep[]>> {
  const result = new Map<string, RecordedStep[]>();
  if (turnIds.length === 0) {
    return result;
  }

  const events = await handle
    .select()
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.type, "step.settle"),
        inArray(session_event_table.turnId, [...turnIds])
      )
    )
    .orderBy(asc(session_event_table.turnId), asc(session_event_table.seq));

  const byTurn = new Map<string, SessionEventRecord[]>();
  for (const event of events) {
    const { turnId } = event;
    if (!turnId) {
      continue;
    }
    const chain = byTurn.get(turnId) ?? [];
    byTurn.set(turnId, chain);
    chain.push(toSessionEventRecord(event));
  }

  for (const [turnId, chain] of byTurn) {
    result.set(turnId, reduceStepSnapshots(chain));
  }

  return result;
}

export class StepStore implements Pick<
  AgentStore,
  "listTurnSteps" | "saveStep"
> {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listTurnSteps({
    sessionId,
    turnId,
    afterStepSeq,
    limit,
  }: {
    sessionId: string;
    turnId: string;
    afterStepSeq?: number;
    limit?: number;
  }): Promise<{ steps: AgentStep<AgentToolSet>[]; hasMore: boolean }> {
    const pageSize = limit ?? DEFAULT_TURN_STEP_PAGE_SIZE;
    const conditions = [
      eq(session_event_table.sessionId, sessionId),
      eq(session_event_table.turnId, turnId),
      eq(session_event_table.type, "step.settle"),
      ...(afterStepSeq === undefined
        ? []
        : [gt(session_event_table.stepSeq, afterStepSeq)]),
    ];

    // One row per step position, so a page is a page of steps and not of events.
    const positions = await this.#db
      .selectDistinct({ stepSeq: session_event_table.stepSeq })
      .from(session_event_table)
      .where(and(...conditions))
      .orderBy(asc(session_event_table.stepSeq))
      .limit(pageSize + 1);

    const hasMore = positions.length > pageSize;
    const page = positions.slice(0, pageSize);
    const stepSeqs = page
      .map((position) => position.stepSeq)
      .filter((value): value is number => value !== null);
    if (stepSeqs.length === 0) {
      return { steps: [], hasMore };
    }

    const events = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, sessionId),
          eq(session_event_table.turnId, turnId),
          eq(session_event_table.type, "step.settle"),
          inArray(session_event_table.stepSeq, stepSeqs)
        )
      )
      .orderBy(asc(session_event_table.stepSeq), asc(session_event_table.seq));

    return {
      steps: reduceStepSnapshots<AgentToolSet>(
        events.map((event) => toSessionEventRecord(event))
      ).map((entry) => entry.step),
      hasMore,
    };
  }
  async saveStep(step: StepWrite): Promise<number> {
    // One step snapshot is one fact. A later `step.metadata` or
    // `tool.output-denied` writes another snapshot; the reader keeps the newest,
    // and the record keeps both.
    await this.#db.transaction(async (tx) => {
      await assertStepEventRoom(tx, step.sessionId, step.stepId);
      await appendEventIn(tx, step.sessionId, {
        type: "step.settle",
        at: step.updatedAt.getTime(),
        turnId: step.turnId,
        stepId: step.stepId,
        runId: step.streamId,
        stepSeq: await stepSeqForIn(
          tx,
          step.sessionId,
          step.turnId,
          step.stepId
        ),
        payload: { step: step.content },
      });
      await recomputeTurnSummaryIn(tx, step.sessionId, step.turnId);
    });

    return 1;
  }
}
