import {
  applyStepSummaryDelta,
  emptyTurnSummary,
  SESSION_EVENT_VERSION,
  STEP_EVENT_LIMIT,
} from "@workspace/agent-client";
import type {
  AgentStep,
  AgentToolSet,
  AgentTurn,
  SessionEventInput,
  SessionEventRecord,
  TurnSummary,
} from "@workspace/agent-client";
import { toTurnRow, turnDetailOf } from "@workspace/agent/store";
import type { TurnWrite } from "@workspace/agent/store";
import { session_event_table, session_table, turn_table } from "@workspace/db";
import { and, count, desc, eq, max } from "drizzle-orm";

import type { Transaction } from "./types";

/**
 * Append one fact to a session's record and return its `seq`.
 *
 * `seq` is allocated inside the caller's transaction with `MAX(seq) + 1`; the
 * unique index on `(session_id, seq)` is what makes a second writer fail at
 * once instead of reusing a number.
 */
export async function appendEventIn(
  handle: Transaction,
  sessionId: string,
  input: SessionEventInput
): Promise<number> {
  const [head] = await handle
    .select({ last: max(session_event_table.seq) })
    .from(session_event_table)
    .where(eq(session_event_table.sessionId, sessionId));
  const seq = (head?.last ?? 0) + 1;

  await handle.insert(session_event_table).values({
    sessionId,
    seq,
    type: input.type,
    v: input.v ?? SESSION_EVENT_VERSION,
    at: new Date(input.at),
    turnId: input.turnId ?? null,
    stepId: input.stepId ?? null,
    runId: input.runId ?? null,
    stepSeq: input.stepSeq ?? null,
    payload: input.payload,
  });

  return seq;
}
/**
 * Refuse a step that already has too many events.
 *
 * A step is settled once and updated by a named few events. A count above the
 * limit means a new writer grew beside the journal, and the record would grow
 * per delta. The write fails instead of hiding that.
 */
export async function assertStepEventRoom(
  handle: Transaction,
  sessionId: string,
  stepId: string
): Promise<void> {
  const [head] = await handle
    .select({ total: count() })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.stepId, stepId),
        eq(session_event_table.type, "step.settle")
      )
    );

  const total = head?.total ?? 0;
  if (total >= STEP_EVENT_LIMIT) {
    throw new Error(
      `step ${stepId} already has ${total} step.settle events; the write path has a new writer`
    );
  }
}
/**
 * The latest settled snapshot and position of a step in its turn, if any.
 *
 * A step keeps its place across rewrites: an approval answer or a later fact
 * updates the same step, and the incremental summary uses the previous snapshot
 * to compute its delta in O(1).
 */
export async function lastStepSnapshotIn(
  handle: Transaction,
  sessionId: string,
  turnId: string,
  stepId: string
): Promise<{ stepSeq: number; step: AgentStep<AgentToolSet> } | null> {
  const [row] = await handle
    .select({
      stepSeq: session_event_table.stepSeq,
      payload: session_event_table.payload,
    })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.turnId, turnId),
        eq(session_event_table.stepId, stepId),
        eq(session_event_table.type, "step.settle")
      )
    )
    .orderBy(desc(session_event_table.seq))
    .limit(1);

  if (!row || row.stepSeq === null) {
    return null;
  }

  const step = (row.payload as { step?: AgentStep<AgentToolSet> } | null)?.step;
  if (!step) {
    return null;
  }

  return { stepSeq: row.stepSeq, step };
}
/** The next free position in one turn: steps only append. */
export async function nextStepSeqIn(
  handle: Transaction,
  sessionId: string,
  turnId: string
): Promise<number> {
  const [row] = await handle
    .select({ lastSeq: max(session_event_table.stepSeq) })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.turnId, turnId),
        eq(session_event_table.type, "step.settle")
      )
    );

  return (row?.lastSeq ?? -1) + 1;
}
/**
 * Apply one step's incremental delta to `turn_table.summary` in O(1).
 */
export async function applyStepToTurnSummaryIn(
  handle: Transaction,
  sessionId: string,
  turnId: string,
  stepSeq: number,
  prevStep: AgentStep<AgentToolSet> | undefined,
  nextStep: AgentStep<AgentToolSet>
): Promise<void> {
  const [row] = await handle
    .select({ summary: turn_table.summary })
    .from(turn_table)
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    )
    .limit(1);
  if (!row) {
    return;
  }

  await handle
    .update(turn_table)
    .set({
      summary: applyStepSummaryDelta(row.summary, stepSeq, prevStep, nextStep),
    })
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    );
}
/** Append one validated `step.settle` snapshot event. */
async function appendStepSettleEventIn(
  handle: Transaction,
  input: {
    sessionId: string;
    turnId: string;
    step: AgentStep<AgentToolSet>;
    at: number;
    runId: string | null;
    stepSeq: number;
  }
): Promise<void> {
  await assertStepEventRoom(handle, input.sessionId, input.step.id);
  await appendEventIn(handle, input.sessionId, {
    type: "step.settle",
    at: input.at,
    turnId: input.turnId,
    stepId: input.step.id,
    runId: input.runId,
    stepSeq: input.stepSeq,
    payload: { step: input.step },
  });
}
/**
 * Record one settled step snapshot and update the turn's summary index in O(1).
 */
export async function writeStepAndUpdateSummaryIn(
  handle: Transaction,
  input: {
    sessionId: string;
    turnId: string;
    step: AgentStep<AgentToolSet>;
    at: number;
    runId: string | null;
  }
): Promise<void> {
  const prev = await lastStepSnapshotIn(
    handle,
    input.sessionId,
    input.turnId,
    input.step.id
  );
  const stepSeq =
    prev?.stepSeq ??
    (await nextStepSeqIn(handle, input.sessionId, input.turnId));

  await appendStepSettleEventIn(handle, {
    sessionId: input.sessionId,
    turnId: input.turnId,
    step: input.step,
    at: input.at,
    runId: input.runId,
    stepSeq,
  });

  await applyStepToTurnSummaryIn(
    handle,
    input.sessionId,
    input.turnId,
    stepSeq,
    prev?.step,
    input.step
  );
}
/** Write the `step.settle` facts of a whole turn and return its updated summary. */
async function appendTurnStepsWithSummaryIn(
  handle: Transaction,
  turn: TurnWrite,
  initialSummary: TurnSummary | null,
  isExistingTurn: boolean
): Promise<TurnSummary> {
  let summary = initialSummary ?? emptyTurnSummary();
  let nextSeq = isExistingTurn
    ? await nextStepSeqIn(handle, turn.sessionId, turn.id)
    : 0;

  for (const step of turn.content.content) {
    const prev = isExistingTurn
      ? await lastStepSnapshotIn(handle, turn.sessionId, turn.id, step.id)
      : null;
    const stepSeq = prev?.stepSeq ?? nextSeq++;

    await appendStepSettleEventIn(handle, {
      sessionId: turn.sessionId,
      turnId: turn.id,
      step: step as AgentStep<AgentToolSet>,
      at: step.createdAt,
      runId: turn.runId ?? null,
      stepSeq,
    });

    // When starting from a null summary row, recompute cleanly from each written step.
    summary = applyStepSummaryDelta(
      summary,
      stepSeq,
      initialSummary === null ? undefined : prev?.step,
      step as AgentStep<AgentToolSet>
    );
  }

  return summary;
}
/** Settle a turn's header row and append its `turn.settle` event if not already recorded. */
export async function settleTurnHeaderIn(
  handle: Transaction,
  input: {
    sessionId: string;
    turnId: string;
    content: AgentTurn;
    at: number;
    runId?: string | null;
  }
): Promise<number> {
  const header = await handle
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

  if (header.rowsAffected === 0) {
    return 0;
  }

  await appendTurnSettleOnceIn(handle, input);
  return header.rowsAffected;
}
/** The `turn.begin` fact of a turn, taken from its write. */
export async function appendTurnBeginIn(
  handle: Transaction,
  turn: TurnWrite
): Promise<void> {
  await appendEventIn(handle, turn.sessionId, {
    type: "turn.begin",
    at: turn.createdAt.getTime(),
    turnId: turn.id,
    runId: turn.runId ?? null,
    payload: {
      type: turn.type,
      parentId: turn.parentId ?? null,
      createdAt: turn.createdAt.getTime(),
      metadata: turn.metadata ?? {},
    },
  });
}
/**
 * Append `turn.settle` unless the last settlement of this turn is the same fact.
 *
 * The closing path writes the terminal header early, for crash safety, and then
 * writes the changed turns again to sync their steps. Both calls carry the same
 * ending, and the record must hold it once: a repeated settlement is the same
 * fact, not a new one.
 */
export async function appendTurnSettleOnceIn(
  handle: Transaction,
  input: {
    sessionId: string;
    turnId: string;
    content: AgentTurn;
    at: number;
    runId?: string | null;
  }
): Promise<void> {
  const payload = turnSettlePayload(input.content);
  const [last] = await handle
    .select({ payload: session_event_table.payload })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, input.sessionId),
        eq(session_event_table.turnId, input.turnId),
        eq(session_event_table.type, "turn.settle")
      )
    )
    .orderBy(desc(session_event_table.seq))
    .limit(1);

  if (last && JSON.stringify(last.payload) === JSON.stringify(payload)) {
    return;
  }

  await appendEventIn(handle, input.sessionId, {
    type: "turn.settle",
    at: input.at,
    turnId: input.turnId,
    runId: input.runId ?? null,
    payload,
  });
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
  };
}
/**
 * The run that wrote a step's last snapshot.
 *
 * An approval answer rewrites a step that an earlier run produced; the step
 * keeps that run, so a reader watching a newer run still sees it.
 */
export async function lastRunIdOfStep(
  handle: Transaction,
  sessionId: string,
  stepId: string
): Promise<string | null> {
  const [row] = await handle
    .select({ runId: session_event_table.runId })
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.stepId, stepId),
        eq(session_event_table.type, "step.settle")
      )
    )
    .orderBy(desc(session_event_table.seq))
    .limit(1);

  return row?.runId ?? null;
}
/** Map one stored row to the protocol record. */
export function toSessionEventRecord(row: {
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
/** Write the turn row that is the result of this turn's write. */
async function upsertTurnRow(
  handle: Transaction,
  turn: TurnWrite
): Promise<void> {
  const row = toTurnRow(turn);
  await handle
    .insert(turn_table)
    .values(row)
    .onConflictDoUpdate({
      target: [turn_table.sessionId, turn_table.turnId],
      set: {
        type: row.type,
        metadata: row.metadata,
        status: row.status,
        detail: row.detail,
        runId: row.runId,
        completedAt: row.completedAt,
        updatedAt: row.updatedAt,
      },
    });
}
/**
 * Write one whole turn: its row, its `turn.begin` when it is new, its step
 * chain, and its settlement.
 *
 * The row and the facts share one transaction, so a reader never sees a row
 * that its record does not explain. A regenerate writes the new step snapshots
 * beside the old ones; the reducer keeps the newest.
 */
export async function writeWholeTurnIn(
  handle: Transaction,
  turn: TurnWrite,
  options: { begin?: boolean } = {}
): Promise<void> {
  const [existing] = await handle
    .select({
      turnId: turn_table.turnId,
      summary: turn_table.summary,
    })
    .from(turn_table)
    .where(
      and(
        eq(turn_table.sessionId, turn.sessionId),
        eq(turn_table.turnId, turn.id)
      )
    )
    .limit(1);

  await upsertTurnRow(handle, turn);
  if (!existing || options.begin) {
    await appendTurnBeginIn(handle, turn);
  }
  const summary = await appendTurnStepsWithSummaryIn(
    handle,
    turn,
    existing?.summary ?? null,
    Boolean(existing)
  );
  await appendTurnSettleOnceIn(handle, {
    sessionId: turn.sessionId,
    turnId: turn.id,
    content: turn.content,
    at: turn.content.completedAt ?? turn.content.createdAt,
    runId: turn.runId ?? null,
  });
  await handle
    .update(turn_table)
    .set({ summary })
    .where(
      and(
        eq(turn_table.sessionId, turn.sessionId),
        eq(turn_table.turnId, turn.id)
      )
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
