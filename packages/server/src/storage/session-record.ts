import {
  reduceStepSnapshots,
  SESSION_EVENT_VERSION,
  STEP_EVENT_LIMIT,
  summarizeSteps,
} from "@workspace/agent-client";
import type {
  AgentTurn,
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";
import { toTurnRow } from "@workspace/agent/store";
import type { TurnWrite } from "@workspace/agent/store";
import { session_event_table, session_table, turn_table } from "@workspace/db";
import { and, asc, count, desc, eq, max } from "drizzle-orm";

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
 * The position a step already holds in its turn, if any.
 *
 * A step keeps its place across rewrites: an approval answer or a later fact
 * updates the same step, and the reader must not see it move.
 */
async function lastStepSeqIn(
  handle: Transaction,
  sessionId: string,
  turnId: string,
  stepId: string
): Promise<number | null> {
  const [row] = await handle
    .select({ stepSeq: session_event_table.stepSeq })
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

  return row?.stepSeq ?? null;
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
 * The position one step write lands on.
 *
 * A step that already has a position keeps it; a step that has none appends.
 * The turn's content index is not the authority: a steering step can enter the
 * content in the middle, and the index of a later step then repeats a position
 * that an event already holds.
 */
export async function stepSeqForIn(
  handle: Transaction,
  sessionId: string,
  turnId: string,
  stepId: string
): Promise<number> {
  return (
    (await lastStepSeqIn(handle, sessionId, turnId, stepId)) ??
    (await nextStepSeqIn(handle, sessionId, turnId))
  );
}
/** Write the `step.settle` fact of every step of a turn. */
export async function appendTurnStepsIn(
  handle: Transaction,
  turn: TurnWrite
): Promise<void> {
  for (const step of turn.content.content) {
    await assertStepEventRoom(handle, turn.sessionId, step.id);
    await appendEventIn(handle, turn.sessionId, {
      type: "step.settle",
      at: step.createdAt,
      turnId: turn.id,
      stepId: step.id,
      runId: turn.runId ?? null,
      stepSeq: await stepSeqForIn(handle, turn.sessionId, turn.id, step.id),
      payload: { step },
    });
  }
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
 * Recompute one turn's summary from its own events.
 *
 * The read model must never drift from the record, so the summary is reduced
 * from the `step.settle` chain, not from the object that was just written.
 */
export async function recomputeTurnSummaryIn(
  handle: Transaction,
  sessionId: string,
  turnId: string
): Promise<void> {
  const [row] = await handle
    .select({ type: turn_table.type })
    .from(turn_table)
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    );
  if (!row) {
    return;
  }

  const events = await handle
    .select()
    .from(session_event_table)
    .where(
      and(
        eq(session_event_table.sessionId, sessionId),
        eq(session_event_table.turnId, turnId),
        eq(session_event_table.type, "step.settle")
      )
    )
    .orderBy(asc(session_event_table.seq));

  const steps = reduceStepSnapshots(
    events.map((event) => toSessionEventRecord(event))
  ).map((entry) => entry.step);

  await handle
    .update(turn_table)
    .set({ summary: summarizeSteps(steps) })
    .where(
      and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
    );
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
    .select({ turnId: turn_table.turnId })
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
  await appendTurnStepsIn(handle, turn);
  await appendTurnSettleOnceIn(handle, {
    sessionId: turn.sessionId,
    turnId: turn.id,
    content: turn.content,
    at: turn.content.completedAt ?? turn.content.createdAt,
    runId: turn.runId ?? null,
  });
  await recomputeTurnSummaryIn(handle, turn.sessionId, turn.id);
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
