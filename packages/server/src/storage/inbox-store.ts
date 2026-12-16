import type { AgentToolSet } from "@workspace/agent";
import {
  AUTOMATION_INBOX_KIND,
  isSystemStepSource,
  TIMER_INBOX_KIND,
} from "@workspace/agent-client";
import type {
  AgentTurn,
  DeliverAt,
  AgentUserTurn,
  EnqueueInboxInput,
  InboxItem,
  InboxPayload,
} from "@workspace/agent-client";
import type { AgentStore, ClaimedSteeringTurn } from "@workspace/agent/store";
import type { Database, InboxItemModel } from "@workspace/db";
import { inbox_item_table } from "@workspace/db";
import { and, asc, eq, inArray } from "drizzle-orm";

import type { SessionEventLog } from "./event-log/types";
import type { SessionLocks } from "./session-lock";
import type { SettledTurn } from "./turn-store";
import {
  appendTurnSettleOnceFacts,
  appendWholeTurnFacts,
  settleTurnRowIn,
  setHeadIn,
  writeTurnRowIn,
} from "./turn-writes";
import type { EventWriteDeps, WrittenTurn } from "./turn-writes";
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
 * Delete the inbox rows of a session, or all rows when `ids` is absent.
 *
 * It returns the deleted rows. The claim paths (`saveClaimedTurns` and
 * `claimSteeringTurns`) use them to learn whether an item is still unclaimed: a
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

export type InboxStoreOptions = {
  /** The record that holds every turn fact this store writes. */
  readonly events: SessionEventLog;
  /** The per-session lock that serializes one session's writes. */
  readonly locks: SessionLocks;
  /** Called after steering settles the active assistant turn and claimed turns. */
  readonly onSettled?: (turn: SettledTurn) => Promise<void>;
};

/**
 * Claim inbox rows, and report the ones that were still unclaimed.
 *
 * The claim is a delete, so it lands before any fact of the batch that the
 * rows start. A canceled row or a row that another claim took is not in the
 * result, so the caller writes no fact for it.
 * @param deps - the database and the record.
 * @param sessionId - the session that owns the rows.
 * @param ids - the rows to claim; an empty list claims nothing.
 * @returns the rows this call deleted.
 */
export async function claimInboxRows(
  deps: EventWriteDeps,
  sessionId: string,
  ids: readonly string[]
): Promise<InboxItemModel[]> {
  return await deps.db.transaction(
    async (tx) => await deleteInboxRows(tx, sessionId, ids)
  );
}

export class InboxStore implements Pick<
  AgentStore,
  | "listInboxItems"
  | "insertInboxItem"
  | "listPendingInboxSessionIds"
  | "deleteInboxItems"
  | "claimSteeringTurns"
> {
  readonly #db: Database;
  readonly #deps: EventWriteDeps;
  readonly #locks: SessionLocks;
  readonly #onSettled: ((turn: SettledTurn) => Promise<void>) | undefined;

  constructor(db: Database, options: InboxStoreOptions) {
    this.#db = db;
    this.#deps = { db, events: options.events };
    this.#locks = options.locks;
    this.#onSettled = options.onSettled;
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
  async claimSteeringTurns({
    sessionId,
    assistantTurn,
    streamId,
    messageIds,
    settledAt,
  }: {
    sessionId: string;
    assistantTurn: AgentTurn<AgentToolSet>;
    streamId: string;
    messageIds: string[];
    settledAt: number;
  }): Promise<ClaimedSteeringTurn[]> {
    return await this.#locks.run(sessionId, async () => {
      // Claim first: if no rows remain (canceled or claimed concurrently),
      // return empty without settling the running assistant turn. The claim is
      // a row delete, so it lands before any fact of this batch.
      const claimed = await claimInboxRows(this.#deps, sessionId, messageIds);
      if (claimed.length === 0) {
        return [];
      }

      const settledAssistant: AgentTurn<AgentToolSet> = {
        ...assistantTurn,
        status: "done",
        completedAt: settledAt,
      };
      await appendTurnSettleOnceFacts(this.#deps, {
        sessionId,
        turnId: assistantTurn.id,
        content: settledAssistant,
        at: settledAt,
        runId: streamId,
      });

      const ordered = claimed.toSorted((left, right) => left.seq - right.seq);
      let parentId = assistantTurn.id;
      const claimedTurns: ClaimedSteeringTurn[] = [];
      const written: WrittenTurn[] = [];

      for (const row of ordered) {
        const rawTurn = row.content as AgentUserTurn;
        const createdAtMs = row.createdAt.getTime();
        const userTurn: AgentUserTurn = {
          ...rawTurn,
          createdAt: rawTurn.createdAt || createdAtMs,
          completedAt: rawTurn.completedAt ?? createdAtMs,
          status: "done",
        };
        const isSystem = isSystemStepSource(userTurn.content[0]?.source);
        const metadata = isSystem
          ? { noticeRef: row.dedupeKey }
          : { steering: true };

        written.push(
          await appendWholeTurnFacts(this.#deps, {
            id: userTurn.id,
            sessionId,
            type: "user",
            metadata,
            parentId,
            runId: streamId,
            createdAt: row.createdAt,
            content: userTurn,
          })
        );

        if (!isSystem) {
          const text = userTurn.content
            .flatMap((step) => step.content)
            .map((part) => (part.type === "text" ? part.text : ""))
            .join("");
          await this.#deps.events.append({
            sessionId,
            event: {
              type: "action",
              at: createdAtMs,
              turnId: userTurn.id,
              runId: streamId,
              payload: {
                kind: "steer",
                turnId: assistantTurn.id,
                text,
              },
            },
          });
        }

        parentId = userTurn.id;
        claimedTurns.push({ inboxItemId: row.id, turn: userTurn });
      }

      await this.#db.transaction(async (tx) => {
        await settleTurnRowIn(tx, {
          sessionId,
          turnId: assistantTurn.id,
          content: settledAssistant,
          at: settledAt,
        });
        for (const entry of written) {
          await writeTurnRowIn(tx, entry);
        }
        await setHeadIn(tx, sessionId, parentId);
      });

      if (this.#onSettled !== undefined) {
        await this.#onSettled({
          sessionId,
          turnId: assistantTurn.id,
          turn: settledAssistant,
          settledAt,
        }).catch(() => null);
        for (const entry of claimedTurns) {
          await this.#onSettled({
            sessionId,
            turnId: entry.turn.id,
            turn: entry.turn,
            settledAt: entry.turn.completedAt ?? entry.turn.createdAt,
          }).catch(() => null);
        }
      }

      return claimedTurns;
    });
  }
}

/**
 * Land one scheduled item in the inbox.
 *
 * The key names the row that produced it, so a second firing replaces the body of
 * one item and never adds a second. Scheduled work is not a user interruption: it
 * waits for the current run and does not cut the running turn.
 */
async function landScheduledInboxItemIn(
  tx: Transaction,
  kind: typeof TIMER_INBOX_KIND | typeof AUTOMATION_INBOX_KIND,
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
      kind,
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

/** Land one due timer in the inbox. */
export async function landTimerInboxItemIn(
  tx: Transaction,
  input: {
    sessionId: string;
    dedupeKey: string;
    content: AgentUserTurn;
    payload: InboxPayload;
  }
): Promise<void> {
  await landScheduledInboxItemIn(tx, TIMER_INBOX_KIND, input);
}

/** Land one Automation firing in the inbox. */
export async function landAutomationInboxItemIn(
  tx: Transaction,
  input: {
    sessionId: string;
    dedupeKey: string;
    content: AgentUserTurn;
    payload: InboxPayload;
  }
): Promise<void> {
  await landScheduledInboxItemIn(tx, AUTOMATION_INBOX_KIND, input);
}
