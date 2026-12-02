import { reduceStepSnapshots } from "@workspace/agent-client";
import type { AgentToolSet, SessionEventRecord } from "@workspace/agent-client";
import type {
  AgentStore,
  RecordedStep,
  StepWrite,
  TurnStepPage,
} from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_event_table, turn_table } from "@workspace/db";
import { and, asc, desc, eq, gt, inArray, lt, or } from "drizzle-orm";

import {
  toSessionEventRecord,
  writeStepAndUpdateSummaryIn,
} from "./session-record";
import type { Selector } from "./types";

/** The default number of steps one page of a step chain holds. */
export const DEFAULT_TURN_STEP_PAGE_SIZE = 50;
/** Maximum steps returned per step-chain page. */
export const MAX_TURN_STEP_PAGE_SIZE = 100;

/** Read the step chain of a set of turns, reduced to the last snapshot per step. */
export async function readStepChains(
  handle: Selector,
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

/**
 * Read only the targeted `(turnId, stepSeq)` step snapshots of one session.
 *
 * Used by the first-screen IM transcript loader so collapsed intermediate steps
 * are never read from `session_event`.
 */
export async function readTargetedStepChains(
  handle: Selector,
  sessionId: string,
  targets: readonly { turnId: string; stepSeqs: readonly number[] }[]
): Promise<Map<string, RecordedStep<AgentToolSet>[]>> {
  const result = new Map<string, RecordedStep<AgentToolSet>[]>();
  const nonEmpty = targets.filter((target) => target.stepSeqs.length > 0);
  if (nonEmpty.length === 0) {
    return result;
  }

  const turnClauses = nonEmpty.map((target) =>
    and(
      eq(session_event_table.turnId, target.turnId),
      inArray(session_event_table.stepSeq, [...target.stepSeqs])
    )
  );
  const events = await handle
    .select()
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.type, "step.settle"),
        or(...turnClauses)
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
    result.set(turnId, reduceStepSnapshots<AgentToolSet>(chain));
  }

  return result;
}

export class StepStore implements Pick<
  AgentStore,
  "listTurnSteps" | "saveStep"
> {
  readonly #db: Database;
  readonly #resolveForkOwner?: (
    sessionId: string,
    turnId: string
  ) => Promise<string | null>;

  constructor(
    db: Database,
    options?: {
      resolveForkOwner?: (
        sessionId: string,
        turnId: string
      ) => Promise<string | null>;
    }
  ) {
    this.#db = db;
    this.#resolveForkOwner = options?.resolveForkOwner;
  }

  async #resolveTurnOwnerSessionId(
    sessionId: string,
    turnId: string
  ): Promise<string | null> {
    const [direct] = await this.#db
      .select({ turnId: turn_table.turnId })
      .from(turn_table)
      .where(
        and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
      )
      .limit(1);
    if (direct) {
      return sessionId;
    }

    return (await this.#resolveForkOwner?.(sessionId, turnId)) ?? null;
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
    const conditions = [
      eq(session_event_table.sessionId, ownerSessionId),
      eq(session_event_table.turnId, turnId),
      eq(session_event_table.type, "step.settle"),
      ...(forward
        ? [gt(session_event_table.stepSeq, afterStepSeq)]
        : beforeStepSeq === undefined
          ? []
          : [lt(session_event_table.stepSeq, beforeStepSeq)]),
    ];

    // One row per step position, so a page is a page of steps and not of events.
    const positions = await this.#db
      .selectDistinct({ stepSeq: session_event_table.stepSeq })
      .from(session_event_table)
      .where(and(...conditions))
      .orderBy(
        forward
          ? asc(session_event_table.stepSeq)
          : desc(session_event_table.stepSeq)
      )
      .limit(pageSize + 1);

    const hasMore = positions.length > pageSize;
    const page = positions.slice(0, pageSize);
    const rawSeqs = page
      .map((position) => position.stepSeq)
      .filter((value): value is number => value !== null);
    const stepSeqs = forward ? rawSeqs : rawSeqs.toReversed();
    if (stepSeqs.length === 0) {
      return { steps: [], hasMore };
    }

    const events = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, ownerSessionId),
          eq(session_event_table.turnId, turnId),
          eq(session_event_table.type, "step.settle"),
          inArray(session_event_table.stepSeq, stepSeqs)
        )
      )
      .orderBy(asc(session_event_table.stepSeq), asc(session_event_table.seq));

    const steps = reduceStepSnapshots<AgentToolSet>(
      events.map((event) => toSessionEventRecord(event))
    ).map((entry, index) => ({
      stepSeq: entry.stepSeq ?? stepSeqs[index]!,
      step: entry.step,
    }));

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
    await this.#db.transaction(async (tx) => {
      await writeStepAndUpdateSummaryIn(tx, {
        sessionId: step.sessionId,
        turnId: step.turnId,
        step: step.content,
        at: step.updatedAt.getTime(),
        runId: step.streamId,
      });
    });

    return 1;
  }
}
