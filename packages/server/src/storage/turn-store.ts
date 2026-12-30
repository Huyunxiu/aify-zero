import { reduceSessionEvents, summarizeTurn } from "@workspace/agent-client";
import type {
  AgentStep,
  AgentToolSet,
  AgentTurn,
  RebuiltTurn,
} from "@workspace/agent-client";
import { InboxItemNotFoundError, turnDetailOf } from "@workspace/agent/store";
import type { AgentStore, TurnRecord, TurnWrite } from "@workspace/agent/store";
import type { Database } from "@workspace/db";

import type { SessionEventLog } from "./event-log/types";
import { claimInboxRows } from "./inbox-store";
import type { SessionLocks } from "./session-lock";
import {
  rebuildStepIndexFromEvents,
  upsertStepIndexIn,
} from "./step-index-store";
import type { StepIndexWrite } from "./step-index-store";
import { rebuildTraceSpansFromEvents } from "./trace-span-store";
import {
  appendTurnBeginFacts,
  appendTurnSettleOnceFacts,
  appendWholeTurnFacts,
  reconcileTurnRows,
  settleStepFact,
  settleTurnRowIn,
  setHeadIn,
  turnRowOf,
  writeBeginTurnRowIn,
  writeTurnRowIn,
  writeTurnSummaryIn,
} from "./turn-writes";
import type { EventWriteDeps, WrittenTurn } from "./turn-writes";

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
/** The facts a settled turn reports to the recall index. */
export type SettledTurn = {
  sessionId: string;
  turnId: string;
  turn: AgentTurn<AgentToolSet>;
  settledAt: number;
};

export type TurnStoreOptions = {
  /** The record that holds every fact this store writes. */
  readonly events: SessionEventLog;
  /** The per-session lock that serializes one session's writes. */
  readonly locks: SessionLocks;
  /** Called after a turn write lands, so the recall index follows the record. */
  onSettled?: (turn: SettledTurn) => Promise<void>;
};

export class TurnStore implements Pick<
  AgentStore,
  "saveTurn" | "saveClaimedTurns" | "beginTurn" | "updateTurn" | "rebuildTurns"
> {
  readonly #db: Database;
  readonly #deps: EventWriteDeps;
  readonly #locks: SessionLocks;
  readonly #onSettled: ((turn: SettledTurn) => Promise<void>) | undefined;

  constructor(db: Database, options: TurnStoreOptions) {
    this.#db = db;
    this.#deps = { db, events: options.events };
    this.#locks = options.locks;
    this.#onSettled = options.onSettled;
  }

  /** Report one settled turn to the recall index; a failure must not undo a write. */
  async #settle(turn: TurnWrite): Promise<void> {
    if (this.#onSettled === undefined) {
      return;
    }

    const settledAt =
      typeof turn.content.completedAt === "number"
        ? turn.content.completedAt
        : turn.createdAt.getTime();

    await this.#onSettled({
      sessionId: turn.sessionId,
      turnId: turn.id,
      turn: turn.content,
      settledAt,
    }).catch(() => null);
  }

  async rebuildTurns(sessionId: string): Promise<TurnRecord[]> {
    const events = await this.#deps.events.readSession(sessionId);

    return reduceSessionEvents(events).map((turn) =>
      toTurnRecord(turn as RebuiltTurn<AgentToolSet>, sessionId)
    );
  }

  /**
   * Converge this session's turn rows back to its record.
   *
   * The startup path runs this before it settles interrupted runs, so recovery
   * reads rows that the record explains.
   * @param sessionId - the session whose rows lag its record.
   * @returns the number of rows this pass wrote.
   */
  async reconcile(sessionId: string): Promise<number> {
    const events = await this.#deps.events.readSession(sessionId);
    const rebuilt = reduceSessionEvents(events).map((turn) =>
      toTurnRecord(turn as RebuiltTurn<AgentToolSet>, sessionId)
    );
    const written = await reconcileTurnRows(this.#deps, sessionId, rebuilt);
    await rebuildStepIndexFromEvents(this.#db, sessionId, events);
    await rebuildTraceSpansFromEvents(this.#db, sessionId, events);
    return written;
  }

  async saveTurn(
    turn: TurnWrite,
    options?: { head?: boolean }
  ): Promise<number> {
    // Upsert: a client resends existing message ids on regenerate. Only the
    // mutable row fields change; parentId and createdAt keep their place.
    await this.#locks.run(turn.sessionId, async () => {
      const written = await appendWholeTurnFacts(this.#deps, turn);

      // The head and the write succeed or fail together: a failed write leaves
      // neither a dangling row nor a head that points at nothing.
      await this.#db.transaction(async (tx) => {
        await writeTurnRowIn(tx, written);
        if (options?.head === true) {
          await setHeadIn(tx, turn.sessionId, turn.id);
        }
      });
    });

    await this.#settle(turn);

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

    return await this.#locks.run(sessionId, async () => {
      // The claim is a row delete, so it commits alone: a canceled or already
      // claimed item never produces turn facts. The facts follow the claim,
      // and the rows that the facts imply follow the facts.
      const claimed = await claimInboxRows(
        this.#deps,
        sessionId,
        claims.map((claim) => claim.inboxId)
      );

      if (claimed.length === 0) {
        throw new InboxItemNotFoundError(firstClaim.inboxId);
      }

      // Recompute the parent chain from the rows that were claimed: a missing
      // row takes no place, so the chain never points at it.
      let parentId = parentTurnId ?? null;
      const written: WrittenTurn[] = [];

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
        written.push(await appendWholeTurnFacts(this.#deps, write));

        parentId = write.id;
      }

      const last = written.at(-1)?.turn.id;
      await this.#db.transaction(async (tx) => {
        for (const entry of written) {
          await writeTurnRowIn(tx, entry);
        }
        if (head === true && last !== undefined) {
          await setHeadIn(tx, sessionId, last);
        }
      });

      const ids = written.map((entry) => entry.turn.id);

      // Index after the rows commit: they are visible to other readers now.
      for (const claim of claims) {
        await this.#settle(claim.turn);
      }

      return ids;
    });
  }

  async beginTurn({ turn }: { turn: TurnWrite }): Promise<void> {
    await this.#locks.run(turn.sessionId, async () => {
      await appendTurnBeginFacts(this.#deps, turn);

      await this.#db.transaction(async (tx) => {
        await writeBeginTurnRowIn(tx, turn);
        await setHeadIn(tx, turn.sessionId, turn.id);
      });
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
   * snapshot, and a crash must not invent one; a step the record already wrote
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
    const updated = await this.#locks.run(sessionId, async () => {
      // A turn without a row has no beginning to settle: an event here would
      // be a settlement that the reduce cannot attach to anything.
      const row = await turnRowOf(this.#deps, sessionId, id);
      if (row === null) {
        return 0;
      }

      const at = turn.completedAt ?? Date.now();
      await appendTurnSettleOnceFacts(this.#deps, {
        sessionId,
        turnId: id,
        content: turn,
        at,
      });

      let { summary } = row;
      const stepIndexes: StepIndexWrite[] = [];
      if (stepIds !== undefined) {
        for (const step of turn.content) {
          if (!stepIds.has(step.id)) {
            continue;
          }

          const snapshot = step as AgentStep<AgentToolSet>;
          const runId = await this.#deps.events.readStepRunId({
            sessionId,
            stepId: step.id,
          });
          const settled = await settleStepFact(this.#deps, {
            sessionId,
            turnId: id,
            step: snapshot,
            at: snapshot.completedAt ?? snapshot.createdAt,
            runId,
            summary,
          });
          ({ summary } = settled);
          stepIndexes.push(settled.stepIndex);
        }
      }

      const nextSummary = summary;
      await this.#db.transaction(async (tx) => {
        await settleTurnRowIn(tx, { sessionId, turnId: id, content: turn, at });
        if (nextSummary !== null) {
          await writeTurnSummaryIn(tx, sessionId, id, nextSummary);
        }
        for (const stepIndex of stepIndexes) {
          await upsertStepIndexIn(tx, stepIndex);
        }
      });

      return 1;
    });

    if (updated > 0) {
      await this.#settle({
        id,
        sessionId,
        type: turn.type,
        parentId: null,
        createdAt: new Date(turn.createdAt),
        content: turn as AgentTurn<AgentToolSet>,
        runId: null,
      });
    }

    return updated;
  }
}
