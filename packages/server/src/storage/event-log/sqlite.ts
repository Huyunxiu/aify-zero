import { SESSION_EVENT_VERSION } from "@workspace/agent-client";
import type {
  AgentStep,
  AgentToolSet,
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";
import type { Database } from "@workspace/db";
import { session_event_table } from "@workspace/db";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lt,
  lte,
  max,
  sql,
} from "drizzle-orm";

import { createSessionLocks } from "../session-lock";
import type { SessionLocks } from "../session-lock";
import type {
  LatestStepSnapshot,
  RunFact,
  SessionEventLog,
  StepPositionPage,
} from "./types";

/** The facts of a version this build can read. A later one is skipped. */
const supported = lte(session_event_table.v, SESSION_EVENT_VERSION);

/** Map one stored row to the protocol record. */
function toRecord(row: {
  id: number;
  sessionId: string;
  seq: number;
  type: string;
  v: number;
  at: Date;
  turnId: string | null;
  stepId: string | null;
  runId: string | null;
  stepSeq: number | null;
  payload: unknown;
}): SessionEventRecord {
  return {
    id: row.id,
    sessionId: row.sessionId,
    seq: row.seq,
    type: row.type,
    v: row.v,
    at: row.at.getTime(),
    ...(row.turnId === null ? {} : { turnId: row.turnId }),
    ...(row.stepId === null ? {} : { stepId: row.stepId }),
    ...(row.runId === null ? {} : { runId: row.runId }),
    ...(row.stepSeq === null ? {} : { stepSeq: row.stepSeq }),
    payload: row.payload,
  };
}

/**
 * The Session Event Log as the `session_event` table.
 *
 * It is the original backend and stays selectable. The port and the JSONL
 * adapter share one contract, so a behavior cannot live in only one of them.
 */
export class SqliteEventLog implements SessionEventLog {
  readonly #db: Database;
  readonly #locks: SessionLocks;

  constructor(db: Database, locks: SessionLocks = createSessionLocks()) {
    this.#db = db;
    this.#locks = locks;
  }

  async append(input: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number> {
    return await this.#locks.run(
      input.sessionId,
      async () =>
        await this.#db.transaction(async (tx) => {
          const [head] = await tx
            .select({ last: max(session_event_table.seq) })
            .from(session_event_table)
            .where(eq(session_event_table.sessionId, input.sessionId));
          const seq = (head?.last ?? 0) + 1;

          await tx.insert(session_event_table).values({
            sessionId: input.sessionId,
            seq,
            type: input.event.type,
            v: input.event.v ?? SESSION_EVENT_VERSION,
            at: new Date(input.event.at),
            turnId: input.event.turnId ?? null,
            stepId: input.event.stepId ?? null,
            runId: input.event.runId ?? null,
            stepSeq: input.event.stepSeq ?? null,
            payload: input.event.payload,
          });

          return seq;
        })
    );
  }

  async readSession(sessionId: string): Promise<SessionEventRecord[]> {
    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(and(eq(session_event_table.sessionId, sessionId), supported))
      .orderBy(asc(session_event_table.seq));

    return rows.map(toRecord);
  }

  async readTimeline(input: {
    sessionId: string;
    afterSeq?: number;
    limit: number;
  }): Promise<SessionEventRecord[]> {
    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          ...(input.afterSeq === undefined
            ? []
            : [gt(session_event_table.seq, input.afterSeq)])
        )
      )
      .orderBy(asc(session_event_table.seq))
      .limit(input.limit);

    return rows.map(toRecord);
  }

  async readStepEvents(input: {
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<SessionEventRecord[]> {
    if (input.turnIds.length === 0) {
      return [];
    }

    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.type, "step.settle"),
          inArray(session_event_table.turnId, [...input.turnIds])
        )
      )
      .orderBy(asc(session_event_table.seq));

    return rows.map(toRecord);
  }

  async readStepSnapshots(input: {
    sessionId: string;
    turnId: string;
    stepSeqs: readonly number[];
  }): Promise<SessionEventRecord[]> {
    if (input.stepSeqs.length === 0) {
      return [];
    }

    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.turnId, input.turnId),
          eq(session_event_table.type, "step.settle"),
          inArray(session_event_table.stepSeq, [...input.stepSeqs])
        )
      )
      .orderBy(asc(session_event_table.stepSeq), asc(session_event_table.seq));

    return rows.map(toRecord);
  }

  async readStepPositions(input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit: number;
  }): Promise<StepPositionPage> {
    const forward = input.afterStepSeq !== undefined;
    const conditions = [
      eq(session_event_table.sessionId, input.sessionId),
      supported,
      eq(session_event_table.turnId, input.turnId),
      eq(session_event_table.type, "step.settle"),
      isNotNull(session_event_table.stepSeq),
      ...(input.afterStepSeq === undefined
        ? input.beforeStepSeq === undefined
          ? []
          : [lt(session_event_table.stepSeq, input.beforeStepSeq)]
        : [gt(session_event_table.stepSeq, input.afterStepSeq)]),
    ];

    const positions = await this.#db
      .selectDistinct({ stepSeq: session_event_table.stepSeq })
      .from(session_event_table)
      .where(and(...conditions))
      .orderBy(
        forward
          ? asc(session_event_table.stepSeq)
          : desc(session_event_table.stepSeq)
      )
      .limit(input.limit + 1);

    return {
      stepSeqs: positions
        .map((position) => position.stepSeq)
        .filter((value): value is number => value !== null)
        .slice(0, input.limit),
      hasMore: positions.length > input.limit,
    };
  }

  async readLatestStepSnapshot(input: {
    sessionId: string;
    turnId: string;
    stepId: string;
  }): Promise<LatestStepSnapshot | null> {
    const [row] = await this.#db
      .select({
        seq: session_event_table.seq,
        stepSeq: session_event_table.stepSeq,
        payload: session_event_table.payload,
      })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.turnId, input.turnId),
          eq(session_event_table.stepId, input.stepId),
          eq(session_event_table.type, "step.settle")
        )
      )
      .orderBy(desc(session_event_table.seq))
      .limit(1);

    if (row === undefined || row.stepSeq === null) {
      return null;
    }

    const step = (row.payload as { step?: AgentStep<AgentToolSet> } | null)
      ?.step;
    if (step === undefined) {
      return null;
    }

    return { seq: row.seq, stepSeq: row.stepSeq, step };
  }

  async countStepSettles(input: {
    sessionId: string;
    stepId: string;
  }): Promise<number> {
    const [head] = await this.#db
      .select({ total: count() })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.stepId, input.stepId),
          eq(session_event_table.type, "step.settle")
        )
      );

    return head?.total ?? 0;
  }

  async nextStepSeq(input: {
    sessionId: string;
    turnId: string;
  }): Promise<number> {
    const [row] = await this.#db
      .select({ last: max(session_event_table.stepSeq) })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.turnId, input.turnId),
          eq(session_event_table.type, "step.settle")
        )
      );

    return (row?.last ?? -1) + 1;
  }

  async readStepRunId(input: {
    sessionId: string;
    stepId: string;
  }): Promise<string | null> {
    const [row] = await this.#db
      .select({ runId: session_event_table.runId })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.stepId, input.stepId),
          eq(session_event_table.type, "step.settle")
        )
      )
      .orderBy(desc(session_event_table.seq))
      .limit(1);

    return row?.runId ?? null;
  }

  async readLatestTurnSettle(input: {
    sessionId: string;
    turnId: string;
  }): Promise<unknown> {
    const [row] = await this.#db
      .select({ payload: session_event_table.payload })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.turnId, input.turnId),
          eq(session_event_table.type, "turn.settle")
        )
      )
      .orderBy(desc(session_event_table.seq))
      .limit(1);

    return row?.payload;
  }

  async readRunFacts(sessionId: string): Promise<RunFact[]> {
    const rows = await this.#db
      .select({
        type: session_event_table.type,
        runId: session_event_table.runId,
        at: session_event_table.at,
      })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, sessionId),
          supported,
          inArray(session_event_table.type, ["run.start", "run.end"])
        )
      )
      .orderBy(asc(session_event_table.seq));

    return rows.flatMap((row) =>
      row.type === "run.start" || row.type === "run.end"
        ? [{ type: row.type, runId: row.runId, at: row.at.getTime() }]
        : []
    );
  }

  async hasRunEnd(input: {
    sessionId: string;
    runId: string;
  }): Promise<boolean> {
    const [row] = await this.#db
      .select({ id: session_event_table.id })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.runId, input.runId),
          eq(session_event_table.type, "run.end")
        )
      )
      .limit(1);

    return row !== undefined;
  }

  async readLatestCompaction(input: {
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<unknown> {
    if (input.turnIds.length === 0) {
      return undefined;
    }

    const [row] = await this.#db
      .select({ payload: session_event_table.payload })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, input.sessionId),
          supported,
          eq(session_event_table.type, "step.settle"),
          inArray(session_event_table.turnId, [...input.turnIds]),
          sql`json_extract(${session_event_table.payload}, '$.step.type') = 'compaction'`
        )
      )
      .orderBy(desc(session_event_table.seq))
      .limit(1);

    return row?.payload;
  }
}
