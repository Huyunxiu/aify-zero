import {
  applyStepSummaryDelta,
  emptyTurnSummary,
  STEP_EVENT_LIMIT,
} from "@workspace/agent-client";
import type {
  AgentStep,
  AgentToolSet,
  AgentTurn,
  TurnSummary,
} from "@workspace/agent-client";
import { toTurnRow, turnDetailOf } from "@workspace/agent/store";
import type { TurnRecord, TurnWrite } from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_table, turn_table } from "@workspace/db";
import { and, eq } from "drizzle-orm";

import type { SessionEventLog } from "./event-log/types";
import { upsertStepIndexIn } from "./step-index-store";
import type { StepIndexWrite } from "./step-index-store";
import type { Transaction } from "./types";

/** The two collaborators every write path needs. */
export type EventWriteDeps = {
  readonly db: Database;
  readonly events: SessionEventLog;
};

/** One whole turn whose facts are already in the record. */
export type WrittenTurn = {
  readonly turn: TurnWrite;
  readonly summary: TurnSummary;
  readonly stepIndexes: readonly StepIndexWrite[];
};

/**
 * Append the `turn.begin` fact of one turn.
 *
 * The fact carries the header that a reduce needs: the type, the parent, the
 * creation time, and the metadata. The row is written after it, so a crash
 * leaves a fact with no row and never a row with no fact.
 */
export async function appendTurnBeginFacts(
  deps: EventWriteDeps,
  turn: TurnWrite
): Promise<void> {
  await deps.events.append({
    sessionId: turn.sessionId,
    event: {
      type: "turn.begin",
      at: turn.createdAt.getTime(),
      turnId: turn.id,
      runId: turn.runId ?? null,
      payload: {
        type: turn.type,
        parentId: turn.parentId ?? null,
        createdAt: turn.createdAt.getTime(),
        metadata: turn.metadata ?? {},
        ...(turn.content.extensions === undefined
          ? {}
          : { extensions: turn.content.extensions }),
      },
    },
  });
}

/**
 * Refuse a step that already has too many events.
 *
 * A step is settled once and updated by a named few events. A count above the
 * limit means a new writer grew beside the record, and the record would grow
 * per delta. The write fails instead of hiding that.
 */
async function assertStepEventRoom(
  deps: EventWriteDeps,
  sessionId: string,
  stepId: string
): Promise<void> {
  const total = await deps.events.countStepSettles({ sessionId, stepId });
  if (total >= STEP_EVENT_LIMIT) {
    throw new Error(
      `step ${stepId} already has ${total} step.settle events; the write path has a new writer`
    );
  }
}

/** Append one validated `step.settle` snapshot fact, and enforce the step bound. */
async function appendStepSnapshotFacts(
  deps: EventWriteDeps,
  input: {
    sessionId: string;
    turnId: string;
    step: AgentStep<AgentToolSet>;
    at: number;
    runId: string | null;
    stepSeq: number;
  }
): Promise<number> {
  await assertStepEventRoom(deps, input.sessionId, input.step.id);
  return await deps.events.append({
    sessionId: input.sessionId,
    event: {
      type: "step.settle",
      at: input.at,
      turnId: input.turnId,
      stepId: input.step.id,
      runId: input.runId,
      stepSeq: input.stepSeq,
      payload: { step: input.step },
    },
  });
}

/**
 * Settle one step snapshot: keep its position, append the fact, and move the
 * Turn Summary by the delta.
 *
 * This is the one authority for the step rules. A rewritten step keeps its
 * `stepSeq`; a new step takes the next free position; the summary subtracts the
 * old snapshot and adds the new one. Every write path that settles a step calls
 * this, so the three rules cannot drift apart.
 * @param deps - the database and the record.
 * @param input - the step, its run, and the summary before this fact.
 * @returns the updated summary, position, event seq, and step-index input.
 */
export async function settleStepFact(
  deps: EventWriteDeps,
  input: {
    sessionId: string;
    turnId: string;
    step: AgentStep<AgentToolSet>;
    at: number;
    runId: string | null;
    summary: TurnSummary | null;
    /** Whether the summary already holds this step's previous snapshot. */
    subtractPrevious?: boolean;
  }
): Promise<{
  summary: TurnSummary | null;
  stepSeq: number;
  eventSeq: number;
  stepIndex: StepIndexWrite;
}> {
  const prev = await deps.events.readLatestStepSnapshot({
    sessionId: input.sessionId,
    turnId: input.turnId,
    stepId: input.step.id,
  });
  const stepSeq =
    prev?.stepSeq ??
    (await deps.events.nextStepSeq({
      sessionId: input.sessionId,
      turnId: input.turnId,
    }));

  const eventSeq = await appendStepSnapshotFacts(deps, {
    sessionId: input.sessionId,
    turnId: input.turnId,
    step: input.step,
    at: input.at,
    runId: input.runId,
    stepSeq,
  });

  return {
    stepSeq,
    eventSeq,
    stepIndex: {
      sessionId: input.sessionId,
      turnId: input.turnId,
      stepSeq,
      eventSeq,
      step: input.step,
    },
    summary: applyStepSummaryDelta(
      input.summary,
      stepSeq,
      input.subtractPrevious === false ? undefined : prev?.step,
      input.step
    ),
  };
}

/** The header facts of a settled turn. */
function turnSettlePayload(content: AgentTurn) {
  return {
    status: content.status,
    ...(content.completedAt === undefined
      ? {}
      : { completedAt: content.completedAt }),
    ...(content.usage === undefined ? {} : { usage: content.usage }),
    ...(content.performance === undefined
      ? {}
      : { performance: content.performance }),
    ...(content.contextTokens === undefined
      ? {}
      : { contextTokens: content.contextTokens }),
    ...(content.finishReason === undefined
      ? {}
      : { finishReason: content.finishReason }),
    ...(content.rawFinishReason === undefined
      ? {}
      : { rawFinishReason: content.rawFinishReason }),
    ...(content.providerMetadata === undefined
      ? {}
      : { providerMetadata: content.providerMetadata }),
    ...(content.status === "error" ? { error: content.error } : {}),
    ...(content.status === "aborted" && content.abortReason !== undefined
      ? { abortReason: content.abortReason }
      : {}),
    ...(content.status === "interrupted"
      ? {
          interruptReason: content.interruptReason,
          ...(content.interruptDetail === undefined
            ? {}
            : { interruptDetail: content.interruptDetail }),
        }
      : {}),
    ...(content.extensions === undefined
      ? {}
      : { extensions: content.extensions }),
  };
}

/**
 * Append `turn.settle` unless the latest settlement of this turn is the same fact.
 *
 * The closing path writes the terminal header early, for crash safety, and then
 * writes the changed turns again to sync their steps. Both calls carry the same
 * ending, and the record must hold it once: a repeated settlement is the same
 * fact, not a new one.
 */
export async function appendTurnSettleOnceFacts(
  deps: EventWriteDeps,
  input: {
    sessionId: string;
    turnId: string;
    content: AgentTurn;
    at: number;
    runId?: string | null;
  }
): Promise<void> {
  const payload = turnSettlePayload(input.content);
  const latest = await deps.events.readLatestTurnSettle({
    sessionId: input.sessionId,
    turnId: input.turnId,
  });

  if (
    latest !== undefined &&
    JSON.stringify(latest) === JSON.stringify(payload)
  ) {
    return;
  }

  await deps.events.append({
    sessionId: input.sessionId,
    event: {
      type: "turn.settle",
      at: input.at,
      turnId: input.turnId,
      runId: input.runId ?? null,
      payload,
    },
  });
}

/**
 * Append the facts of one whole turn: its beginning, its step chain, and its
 * settlement.
 *
 * A step that already settled keeps its position, so a rewrite adds a snapshot
 * beside the older one and the reader keeps the newest. The summary is computed
 * here, beside the facts, and the row that holds it is written afterwards.
 * @returns the turn and the summary its row must hold.
 */
export async function appendWholeTurnFacts(
  deps: EventWriteDeps,
  turn: TurnWrite,
  options: { begin?: boolean } = {}
): Promise<WrittenTurn> {
  const [existing] = await deps.db
    .select({ turnId: turn_table.turnId, summary: turn_table.summary })
    .from(turn_table)
    .where(
      and(
        eq(turn_table.sessionId, turn.sessionId),
        eq(turn_table.turnId, turn.id)
      )
    )
    .limit(1);

  if (!existing || options.begin === true) {
    await appendTurnBeginFacts(deps, turn);
  }

  let summary: TurnSummary = existing?.summary ?? emptyTurnSummary();
  // When the row holds no summary, recompute cleanly from each written step.
  const subtractPrevious = existing !== undefined && existing.summary !== null;
  const stepIndexes: StepIndexWrite[] = [];

  for (const step of turn.content.content) {
    const settled = await settleStepFact(deps, {
      sessionId: turn.sessionId,
      turnId: turn.id,
      step: step as AgentStep<AgentToolSet>,
      at: step.createdAt,
      runId: turn.runId ?? null,
      summary,
      subtractPrevious,
    });
    summary = settled.summary ?? summary;
    stepIndexes.push(settled.stepIndex);
  }

  await appendTurnSettleOnceFacts(deps, {
    sessionId: turn.sessionId,
    turnId: turn.id,
    content: turn.content,
    at: turn.content.completedAt ?? turn.content.createdAt,
    runId: turn.runId ?? null,
  });

  return { turn, summary, stepIndexes };
}

/** Write the row that one whole turn's facts imply. */
export async function writeTurnRowIn(
  tx: Transaction,
  written: WrittenTurn
): Promise<void> {
  const row = { ...toTurnRow(written.turn), summary: written.summary };

  await tx
    .insert(turn_table)
    .values(row)
    .onConflictDoUpdate({
      target: [turn_table.sessionId, turn_table.turnId],
      set: {
        type: row.type,
        metadata: row.metadata,
        parentId: row.parentId,
        status: row.status,
        detail: row.detail,
        runId: row.runId,
        summary: row.summary,
        completedAt: row.completedAt,
        updatedAt: row.updatedAt,
      },
    });

  for (const stepIndex of written.stepIndexes) {
    await upsertStepIndexIn(tx, stepIndex);
  }
}

/** Write the `streaming` row that a turn's beginning implies. */
export async function writeBeginTurnRowIn(
  tx: Transaction,
  turn: TurnWrite
): Promise<void> {
  // Force `streaming`: a resumed wait-review turn may still carry its old
  // status in memory, and this row is the crash marker that says it runs now.
  const row = {
    ...toTurnRow(turn),
    status: "streaming" as const,
    completedAt: null,
  };

  await tx
    .insert(turn_table)
    .values(row)
    .onConflictDoUpdate({
      target: [turn_table.sessionId, turn_table.turnId],
      set: {
        type: row.type,
        status: row.status,
        detail: row.detail,
        runId: row.runId,
        completedAt: row.completedAt,
        updatedAt: row.updatedAt,
      },
    });
}

/**
 * The row a turn already holds, or null when it holds none.
 *
 * `summary` is null on a row that a writer made before the column held an
 * index; the caller then starts its delta from an empty summary.
 */
export async function turnRowOf(
  deps: EventWriteDeps,
  sessionId: string,
  turnId: string
): Promise<{ summary: TurnSummary | null } | null> {
  const [row] = await deps.db
    .select({ summary: turn_table.summary })
    .from(turn_table)
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    )
    .limit(1);

  return row === undefined ? null : { summary: row.summary };
}

/**
 * Settle the header fields of one turn row.
 * @returns rows changed; 0 means this turn has no row.
 */
export async function settleTurnRowIn(
  tx: Transaction,
  input: {
    sessionId: string;
    turnId: string;
    content: AgentTurn;
    at: number;
  }
): Promise<number> {
  const header = await tx
    .update(turn_table)
    .set({
      status: input.content.status,
      detail: turnDetailOf(input.content),
      completedAt:
        input.content.completedAt === undefined
          ? null
          : new Date(input.content.completedAt),
      updatedAt: new Date(input.at),
    })
    .where(
      and(
        eq(turn_table.sessionId, input.sessionId),
        eq(turn_table.turnId, input.turnId)
      )
    );

  return header.rowsAffected;
}

/** Update the summary that one turn's row holds. */
export async function writeTurnSummaryIn(
  tx: Transaction,
  sessionId: string,
  turnId: string,
  summary: TurnSummary
): Promise<void> {
  await tx
    .update(turn_table)
    .set({ summary })
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    );
}

/** Set the turn as the branch head of the session. The caller owns the transaction. */
export async function setHeadIn(
  tx: Transaction,
  sessionId: string,
  turnId: string
): Promise<void> {
  await tx
    .update(session_table)
    .set({ activeHeadId: turnId })
    .where(eq(session_table.id, sessionId));
}

/** The fields of a turn row that a rebuilt turn can change. */
type TurnRowFacts = {
  type: string;
  metadata: unknown;
  parentId: string | null;
  status: string;
  detail: unknown;
  runId: string | null;
  summary: unknown;
  completedAt: Date | null;
};

/** The fields of a turn row that a rebuilt turn can change. */
function comparableRow(row: TurnRowFacts): string {
  return JSON.stringify([
    row.type,
    row.metadata,
    row.parentId,
    row.status,
    row.detail,
    row.runId,
    row.summary,
    row.completedAt?.getTime() ?? null,
  ]);
}

/** The fields a rebuilt turn says its row must hold. */
function desiredRow(turn: TurnRecord): TurnRowFacts {
  return {
    type: turn.type,
    metadata: turn.metadata,
    parentId: turn.parentId,
    status: turn.status,
    detail: turn.detail,
    runId: turn.runId,
    summary: turn.summary,
    completedAt: turn.completedAt,
  };
}

/**
 * Converge the turn rows of one session back to its record.
 *
 * A crash can append the facts of a run and stop before their rows land. The
 * record is the truth, so this reads it, rebuilds the turns, and writes the
 * rows that lag. The head follows the newest turn, because a turn only appends.
 * @returns the number of rows this pass wrote.
 */
export async function reconcileTurnRows(
  deps: EventWriteDeps,
  sessionId: string,
  rebuilt: readonly TurnRecord[]
): Promise<number> {
  if (rebuilt.length === 0) {
    return 0;
  }

  const rows = await deps.db
    .select()
    .from(turn_table)
    .where(eq(turn_table.sessionId, sessionId));
  const byId = new Map(rows.map((row) => [row.turnId, row]));
  let written = 0;

  await deps.db.transaction(async (tx) => {
    for (const turn of rebuilt) {
      const existing = byId.get(turn.id);

      if (existing === undefined) {
        const row = {
          turnId: turn.id,
          sessionId,
          type: turn.type,
          metadata: turn.metadata,
          parentId: turn.parentId,
          status: turn.status,
          detail: turn.detail,
          runId: turn.runId,
          summary: turn.summary,
          completedAt: turn.completedAt,
          createdAt: turn.createdAt,
          updatedAt: turn.createdAt,
        };
        await tx.insert(turn_table).values(row);
        written += 1;
        continue;
      }

      const current = comparableRow(existing);
      const wanted = comparableRow(desiredRow(turn));
      if (current === wanted) {
        continue;
      }

      await tx
        .update(turn_table)
        .set({
          type: turn.type,
          metadata: turn.metadata,
          parentId: turn.parentId,
          status: turn.status,
          detail: turn.detail,
          runId: turn.runId,
          summary: turn.summary,
          completedAt: turn.completedAt,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(turn_table.sessionId, sessionId),
            eq(turn_table.turnId, turn.id)
          )
        );
      written += 1;
    }

    const newest = rebuilt.at(-1);
    if (newest !== undefined) {
      await setHeadIn(tx, sessionId, newest.id);
    }
  });

  return written;
}
