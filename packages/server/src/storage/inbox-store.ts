import { isSystemStepSource, TIMER_INBOX_KIND } from "@workspace/agent-client";
import type {
  AgentSteeringStep,
  DeliverAt,
  AgentUserTurn,
  EnqueueInboxInput,
  InboxItem,
  InboxPayload,
  StepSource,
} from "@workspace/agent-client";
import type { AgentStore } from "@workspace/agent/store";
import type { Database, InboxItemModel } from "@workspace/db";
import { inbox_item_table } from "@workspace/db";
import { and, asc, eq, inArray } from "drizzle-orm";

import {
  appendEventIn,
  nextStepSeqIn,
  recomputeTurnSummaryIn,
} from "./session-record";
import type { Deleter, Transaction } from "./types";

/**
 * Map an inbox row to the wire type.
 *
 * `content` and `payload` are JSON columns of type `unknown` in the schema. A write
 * takes them from `EnqueueInboxInput`; a read narrows them here to the session type.
 */
function toInboxItem(row: InboxItemModel): InboxItem {
  return {
    seq: row.seq,
    id: row.id,
    sessionId: row.sessionId,
    kind: row.kind,
    dedupeKey: row.dedupeKey,
    deliverAt: row.deliverAt,
    content: row.content as AgentUserTurn,
    payload: row.payload as InboxPayload,
    createdAt: row.createdAt.getTime(),
  };
}
/**
 * The system source that the content of one inbox item carries.
 *
 * The inbox row holds the complete turn, so the source is on a step of that turn. A
 * user message has no source, and this returns an empty object. It does not invent
 * `"user"`.
 * @param turn - the turn in the inbox row.
 * @returns the source fields that a steering step spreads.
 */
function systemSourceOf(turn: AgentUserTurn): { source?: StepSource } {
  const source = turn.content[0]?.source;
  return isSystemStepSource(source) ? { source } : {};
}
/**
 * Delete the inbox rows of a session, or all rows when `ids` is absent.
 *
 * It returns the deleted rows. The claim paths (`saveClaimedTurns` and
 * `applySteeringSteps`) use them to learn whether an item is still unclaimed: a
 * canceled row, or a row that a concurrent claim took, is not among them.
 */
export async function deleteInboxRows(
  handle: Deleter,
  sessionId: string,
  ids?: readonly string[]
): Promise<InboxItemModel[]> {
  // An empty set must not become "delete all".
  if (ids?.length === 0) {
    return [];
  }

  const conditions = [eq(inbox_item_table.sessionId, sessionId)];
  if (ids) {
    conditions.push(inArray(inbox_item_table.id, [...ids]));
  }

  return await handle
    .delete(inbox_item_table)
    .where(and(...conditions))
    .returning();
}

export class InboxStore implements Pick<
  AgentStore,
  | "listInboxItems"
  | "insertInboxItem"
  | "listPendingInboxSessionIds"
  | "deleteInboxItems"
  | "applySteeringSteps"
> {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listInboxItems(
    sessionId: string,
    options?: { deliverAt?: DeliverAt }
  ): Promise<InboxItem[]> {
    const conditions = [eq(inbox_item_table.sessionId, sessionId)];

    if (options?.deliverAt) {
      conditions.push(eq(inbox_item_table.deliverAt, options.deliverAt));
    }

    const rows = await this.#db
      .select()
      .from(inbox_item_table)
      .where(and(...conditions))
      .orderBy(asc(inbox_item_table.seq));

    return rows.map(toInboxItem);
  }
  async insertInboxItem(input: EnqueueInboxInput): Promise<InboxItem> {
    // On a conflict, write the old value back to the same row and then RETURNING. One
    // round trip returns the existing row, so a client retry and a concurrent submit
    // leave one row only.
    const [row] = await this.#db
      .insert(inbox_item_table)
      .values({
        sessionId: input.sessionId,
        kind: input.kind,
        dedupeKey: input.dedupeKey,
        deliverAt: input.deliverAt,
        content: input.content,
        payload: input.payload,
      })
      .onConflictDoUpdate({
        target: [inbox_item_table.sessionId, inbox_item_table.dedupeKey],
        set: { dedupeKey: input.dedupeKey },
      })
      .returning();

    if (!row) {
      throw new Error("inbox item insert did not produce a row");
    }

    return toInboxItem(row);
  }
  async listPendingInboxSessionIds(): Promise<string[]> {
    const rows = await this.#db
      .selectDistinct({ sessionId: inbox_item_table.sessionId })
      .from(inbox_item_table);

    return rows.map((row) => row.sessionId);
  }
  /** Delete the inbox items of a session, all of them when `ids` is absent. Returns the count. */
  async deleteInboxItems(
    sessionId: string,
    ids?: readonly string[]
  ): Promise<number> {
    const removed = await deleteInboxRows(this.#db, sessionId, ids);
    return removed.length;
  }
  async applySteeringSteps({
    sessionId,
    turnId,
    streamId,
    messageIds,
  }: {
    sessionId: string;
    turnId: string;
    streamId: string;
    messageIds: string[];
  }): Promise<AgentSteeringStep[]> {
    return await this.#db.transaction(async (tx) => {
      // Delete first, then insert: only rows that still exist reach RETURNING,
      // so a canceled or already-claimed message never becomes a step.
      const claimed = await deleteInboxRows(tx, sessionId, messageIds);

      if (claimed.length === 0) {
        return [];
      }

      const ordered = claimed.toSorted((left, right) => left.seq - right.seq);
      let seq = await nextStepSeqIn(tx, sessionId, turnId);

      const steps: AgentSteeringStep[] = [];

      for (const row of ordered) {
        const turn = row.content as AgentUserTurn;
        const createdAt = row.createdAt.getTime();
        const step: AgentSteeringStep = {
          id: row.id,
          type: "steering",
          createdAt,
          completedAt: createdAt,
          status: "done",
          // A system row is still a system message, not something the user
          // said. The source comes from the row's content so a new source needs
          // no change here.
          ...systemSourceOf(turn),
          content: turn.content.flatMap((userStep) => userStep.content),
        };

        await appendEventIn(tx, sessionId, {
          type: "step.settle",
          at: createdAt,
          turnId,
          stepId: step.id,
          runId: streamId,
          stepSeq: seq,
          payload: { step },
        });

        // The person wrote this while the turn ran; the turn it entered is
        // known only here, so the fact is written with the step.
        await appendEventIn(tx, sessionId, {
          type: "action",
          at: createdAt,
          turnId,
          stepId: step.id,
          runId: streamId,
          payload: {
            kind: "steer",
            turnId,
            text: step.content
              .map((part) => (part.type === "text" ? part.text : ""))
              .join(""),
          },
        });

        steps.push(step);
        seq += 1;
      }

      await recomputeTurnSummaryIn(tx, sessionId, turnId);

      return steps;
    });
  }
}

/**
 * Land one due timer in the inbox.
 *
 * The key names the timer, so a second fire of the same timer replaces the body of
 * one item and never adds a second. A due timer is not a user interruption: it waits
 * for the current run and does not cut the running turn.
 */
export async function landTimerInboxItemIn(
  tx: Transaction,
  input: {
    sessionId: string;
    dedupeKey: string;
    content: AgentUserTurn;
    payload: InboxPayload;
  }
): Promise<void> {
  await tx
    .insert(inbox_item_table)
    .values({
      sessionId: input.sessionId,
      kind: TIMER_INBOX_KIND,
      dedupeKey: input.dedupeKey,
      deliverAt: "run-boundary",
      content: input.content,
      payload: input.payload,
    })
    .onConflictDoUpdate({
      target: [inbox_item_table.sessionId, inbox_item_table.dedupeKey],
      set: { dedupeKey: input.dedupeKey, content: input.content },
    });
}
