import { hydrateTurn } from "@workspace/agent/store";
import type {
  OutboxRecordInput,
  OutboxRecorder,
  TurnRecord,
} from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { outbox_item_table, session_table, turn_table } from "@workspace/db";
import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
} from "drizzle-orm";

import type {
  OutboxCandidate,
  OutboxStore as OutboxPort,
} from "../outbox/types";
import type { SessionEventLog } from "./event-log/types";
import { readStepChains } from "./step-store";

export class OutboxStore implements OutboxPort, OutboxRecorder {
  readonly #db: Database;
  readonly #events: SessionEventLog;

  constructor(db: Database, events: SessionEventLog) {
    this.#db = db;
    this.#events = events;
  }

  /**
   * Record one outbox item.
   *
   * A second run of the same turn writes no second row. The unique index stops the
   * conflict, and this call reads it as already recorded. The arrival time is an
   * explicit millisecond value: the column default `unixepoch() * 1000` stops at the
   * second, and the race margin needs the exact value.
   */
  async recordOutboxItem({
    sessionId,
    turnId,
  }: OutboxRecordInput): Promise<void> {
    await this.#db
      .insert(outbox_item_table)
      .values({ createdAt: new Date(), sessionId, turnId })
      .onConflictDoNothing();
  }
  /**
   * Take a batch of outbox items that are ready for delivery.
   *
   * Every condition is in the SQL, so the dispatcher does not decide a second time.
   * The session is still `done`; a read mark moves it back to `idle`. The row is
   * neither expired nor delivered. The arrival time passed the race margin. The row
   * is not earlier than the subscribe time, so a new connection gets no old item.
   */
  async listOutboxCandidates({
    since,
    before,
    limit,
  }: {
    since: number;
    before: number;
    limit: number;
  }): Promise<OutboxCandidate[]> {
    const rows = await this.#db
      .select({
        id: outbox_item_table.id,
        sessionId: outbox_item_table.sessionId,
        turnId: outbox_item_table.turnId,
        title: session_table.title,
      })
      .from(outbox_item_table)
      .innerJoin(
        session_table,
        eq(session_table.id, outbox_item_table.sessionId)
      )
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt),
          lte(outbox_item_table.createdAt, new Date(before)),
          gte(outbox_item_table.createdAt, new Date(since)),
          eq(session_table.status, "done")
        )
      )
      .orderBy(asc(outbox_item_table.createdAt))
      .limit(limit);

    return rows;
  }
  /** Stamp the receipt: these outbox items already appeared as a system notice. */
  async markOutboxDelivered(
    ids: readonly string[],
    at: number
  ): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }

    const result = await this.#db
      .update(outbox_item_table)
      .set({ deliveredAt: new Date(at) })
      .where(
        and(
          inArray(outbox_item_table.id, [...ids]),
          isNull(outbox_item_table.deliveredAt)
        )
      );

    return result.rowsAffected;
  }
  /**
   * Mark a row as expired when its receipt waits too long. No delivery takes it after.
   *
   * `expired_at` holds the moment of the decision to deliver no more, not the line
   * that the arrival time is before. The two differ by the expiry window, and a
   * mixture makes the ledger read as if the give-up happened ten minutes ago.
   */
  async expireOutboxBefore({
    deadline,
    now,
  }: {
    deadline: number;
    now: number;
  }): Promise<number> {
    const result = await this.#db
      .update(outbox_item_table)
      .set({ expiredAt: new Date(now) })
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt),
          lt(outbox_item_table.createdAt, new Date(deadline))
        )
      );

    return result.rowsAffected;
  }
  /** At startup, expire every pending row: this process does not deliver what the last one did not. */
  async expirePendingOutbox(at: number): Promise<number> {
    const result = await this.#db
      .update(outbox_item_table)
      .set({ expiredAt: new Date(at) })
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt)
        )
      );

    return result.rowsAffected;
  }
  /** Delete the rows earlier than `deadline`. A delivery and an expiry keep a record for a time only. */
  async pruneOutbox(deadline: number): Promise<number> {
    const result = await this.#db
      .delete(outbox_item_table)
      .where(lt(outbox_item_table.createdAt, new Date(deadline)));

    return result.rowsAffected;
  }
  /** The count of rows that are not delivered and not expired. The read-only status uses it to answer "is anything waiting". */
  async countPendingOutbox(): Promise<number> {
    const [row] = await this.#db
      .select({ pending: count() })
      .from(outbox_item_table)
      .where(
        and(
          isNull(outbox_item_table.deliveredAt),
          isNull(outbox_item_table.expiredAt)
        )
      );

    return row?.pending ?? 0;
  }
  /** Read one turn with its step chain; the outbox takes a body from here. */
  async getTurnRecord(
    sessionId: string,
    turnId: string
  ): Promise<TurnRecord | null> {
    const [row] = await this.#db
      .select()
      .from(turn_table)
      .where(
        and(eq(turn_table.sessionId, sessionId), eq(turn_table.turnId, turnId))
      )
      .limit(1);

    if (!row) {
      return null;
    }

    const stepsByTurn = await readStepChains(this.#events, sessionId, [turnId]);

    return hydrateTurn(row, stepsByTurn.get(turnId) ?? []);
  }
}
