import { reduceSessionEvents, summarizeTurn } from "@workspace/agent-client";
import type {
  AgentToolSet,
  AgentTurn,
  RebuiltTurn,
} from "@workspace/agent-client";
import {
  InboxItemNotFoundError,
  turnDetailOf,
  toTurnRow,
} from "@workspace/agent/store";
import type { AgentStore, TurnRecord, TurnWrite } from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_event_table, turn_table } from "@workspace/db";
import { and, asc, eq } from "drizzle-orm";

import { deleteInboxRows } from "./inbox-store";
import {
  appendEventIn,
  appendTurnBeginIn,
  appendTurnSettleOnceIn,
  assertStepEventRoom,
  lastRunIdOfStep,
  recomputeTurnSummaryIn,
  stepSeqForIn,
  toSessionEventRecord,
  writeWholeTurnIn,
} from "./session-record";
import { setHeadIn } from "./session-store";

/** Map one turn rebuilt from events to the record a reader expects. */
function toTurnRecord(
  turn: RebuiltTurn<AgentToolSet>,
  sessionId: string
): TurnRecord {
  const createdAt = new Date(turn.createdAt);
  return {
    id: turn.id,
    sessionId,
    type: turn.type,
    metadata: turn.metadata,
    parentId: turn.parentId,
    status: turn.content.status,
    detail: turnDetailOf(turn.content),
    runId: turn.runId,
    summary: summarizeTurn(turn.content),
    completedAt:
      turn.content.completedAt === undefined
        ? null
        : new Date(turn.content.completedAt),
    createdAt,
    updatedAt: createdAt,
    content: turn.content,
  };
}
/** The mutable columns of the turn row that come from the in-memory turn. */
function turnRowPatch(turn: AgentTurn) {
  return {
    status: turn.status,
    detail: turnDetailOf(turn),
    completedAt:
      turn.completedAt === undefined ? null : new Date(turn.completedAt),
    updatedAt: new Date(),
  };
}

export class TurnStore implements Pick<
  AgentStore,
  "saveTurn" | "saveClaimedTurns" | "beginTurn" | "updateTurn" | "rebuildTurns"
> {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async rebuildTurns(sessionId: string): Promise<TurnRecord[]> {
    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(eq(session_event_table.sessionId, sessionId))
      .orderBy(asc(session_event_table.seq));

    return reduceSessionEvents(rows.map(toSessionEventRecord)).map((turn) =>
      toTurnRecord(turn as RebuiltTurn<AgentToolSet>, sessionId)
    );
  }
  async saveTurn(
    turn: TurnWrite,
    options?: { head?: boolean }
  ): Promise<number> {
    // Upsert: a client resends existing message ids on regenerate. Only the
    // mutable row fields change; parentId and createdAt keep their place.
    await this.#db.transaction(async (tx) => {
      await writeWholeTurnIn(tx, turn);

      // The head and the write succeed or fail together: a failed write leaves
      // neither a dangling row nor a head that points at nothing.
      if (options?.head) {
        await setHeadIn(tx, turn.sessionId, turn.id);
      }
    });

    return 1;
  }
  async saveClaimedTurns({
    sessionId,
    parentTurnId,
    claims,
    head,
  }: {
    sessionId: string;
    parentTurnId?: string | null;
    claims: readonly { inboxId: string; turn: TurnWrite }[];
    head?: boolean;
  }): Promise<readonly string[]> {
    const [firstClaim] = claims;
    if (!firstClaim) {
      return [];
    }

    const byInboxId = new Map<string, TurnWrite>();
    for (const claim of claims) {
      if (claim.turn.sessionId !== sessionId) {
        throw new Error(
          `claim ${claim.inboxId} belongs to another session ${claim.turn.sessionId}`
        );
      }
      byInboxId.set(claim.inboxId, claim.turn);
    }

    return await this.#db.transaction(async (tx) => {
      // The claim and the write share one transaction: deleting no row means
      // another party claimed the whole batch, and no turn may be written then.
      const claimed = await deleteInboxRows(
        tx,
        sessionId,
        claims.map((claim) => claim.inboxId)
      );

      if (claimed.length === 0) {
        throw new InboxItemNotFoundError(firstClaim.inboxId);
      }

      // Recompute the parent chain from the rows that were claimed: a missing
      // row takes no place, so the chain never points at it.
      let parentId = parentTurnId ?? null;
      const written: string[] = [];

      for (const inboxRow of claimed.toSorted(
        (left, right) => left.seq - right.seq
      )) {
        const turn = byInboxId.get(inboxRow.id);
        if (!turn) {
          throw new Error(
            `claimed inbox row ${inboxRow.id} has no turn to write`
          );
        }

        // The key names the unit this item reports. A fork needs it to tell a
        // report it inherits from a unit whose report never comes.
        const write: TurnWrite = {
          ...turn,
          parentId,
          metadata: { noticeRef: inboxRow.dedupeKey },
        };
        await writeWholeTurnIn(tx, write);

        parentId = write.id;
        written.push(write.id);
      }

      const last = written.at(-1);
      if (head && last !== undefined) {
        await setHeadIn(tx, sessionId, last);
      }

      return written;
    });
  }
  async beginTurn({ turn }: { turn: TurnWrite }): Promise<void> {
    // Force `streaming`: a resumed wait-review turn may still carry its old
    // status in memory, and this row is the crash marker that says it runs now.
    const row = {
      ...toTurnRow(turn),
      status: "streaming" as const,
      completedAt: null,
    };

    await this.#db.transaction(async (tx) => {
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

      await appendTurnBeginIn(tx, turn);
      await recomputeTurnSummaryIn(tx, turn.sessionId, turn.id);
      await setHeadIn(tx, turn.sessionId, turn.id);
    });
  }
  /**
   * Write a turn's ending, and the steps a caller names.
   *
   * Without `stepIds` it writes only the header: the terminal status lands
   * after `turn.finish` and before the closing loop, so a process that exits
   * between the two does not let recovery turn a finished turn into an error.
   *
   * With a set it writes only those steps. A step that is still running has no
   * snapshot, and a crash must not invent one; a step the journal already wrote
   * needs no second copy, so a turn's ending usually writes the one step that an
   * approval answer changed.
   *
   * @returns rows of the turn that changed; 0 means this turn has no row.
   */
  async updateTurn(
    sessionId: string,
    id: string,
    turn: AgentTurn,
    { stepIds }: { stepIds?: ReadonlySet<string> } = {}
  ): Promise<number> {
    const row = turnRowPatch(turn);
    const turnWhere = and(
      eq(turn_table.sessionId, sessionId),
      eq(turn_table.turnId, id)
    );

    return await this.#db.transaction(async (tx) => {
      const header = await tx.update(turn_table).set(row).where(turnWhere);

      // A turn without a row has no beginning to settle. The caller writes the
      // whole turn, and an event here would be a settlement that the reduce
      // cannot attach to anything.
      if (header.rowsAffected === 0) {
        return 0;
      }

      await appendTurnSettleOnceIn(tx, {
        sessionId,
        turnId: id,
        content: turn,
        at: turn.completedAt ?? Date.now(),
      });

      if (stepIds) {
        for (const step of turn.content) {
          if (!stepIds.has(step.id)) {
            continue;
          }

          await assertStepEventRoom(tx, sessionId, step.id);
          await appendEventIn(tx, sessionId, {
            type: "step.settle",
            at: step.completedAt ?? step.createdAt,
            turnId: id,
            stepId: step.id,
            runId: await lastRunIdOfStep(tx, sessionId, step.id),
            stepSeq: await stepSeqForIn(tx, sessionId, id, step.id),
            payload: { step },
          });
        }
      }

      await recomputeTurnSummaryIn(tx, sessionId, id);

      return header.rowsAffected;
    });
  }
}
