import { TIMER_INBOX_KIND } from "@workspace/agent-client";
import type { InboxPayload } from "@workspace/agent-client";
import {
  composeTimerTurn,
  TIMER_LIMIT_PER_SESSION,
  TimerError,
} from "@workspace/agent/store";
import type {
  FiredTimer,
  Timer,
  TimerCounts,
  TimerInsert,
  TimerStore as TimerPort,
} from "@workspace/agent/store";
import type { Database, TimerModel } from "@workspace/db";
import { timer_table } from "@workspace/db";
import { and, asc, eq, lte } from "drizzle-orm";

import { landTimerInboxItemIn } from "./inbox-store";

/**
 * Map a timer row to the wire type.
 *
 * `payload` is a JSON column in the schema. A write takes it from `InboxPayload`; a
 * read narrows it here to the session type. `dueAt` holds a timestamp, and the runtime
 * uses milliseconds.
 */
function toTimer(row: TimerModel): Timer {
  return {
    id: row.id,
    sessionId: row.sessionId,
    toolCallId: row.toolCallId,
    note: row.note,
    dueAt: row.dueAt.getTime(),
    payload: row.payload as InboxPayload,
    createdAt: row.createdAt.getTime(),
  };
}

export class TimerStore implements TimerPort {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async insertTimer({
    sessionId,
    toolCallId,
    note,
    dueAt,
    payload,
  }: TimerInsert): Promise<Timer> {
    return await this.#db.transaction(async (tx) => {
      // Look first for a timer of this tool call. A retry of the same step returns the
      // old timer and sets no second one.
      const [existing] = await tx
        .select()
        .from(timer_table)
        .where(
          and(
            eq(timer_table.sessionId, sessionId),
            eq(timer_table.toolCallId, toolCallId)
          )
        );

      if (existing) {
        return toTimer(existing);
      }

      // The limit check and the insert share one transaction, so two concurrent tool
      // calls cannot both see room for one more.
      const owned = await tx
        .select({ id: timer_table.id })
        .from(timer_table)
        .where(eq(timer_table.sessionId, sessionId));

      if (owned.length >= TIMER_LIMIT_PER_SESSION) {
        throw new TimerError(
          `session ${sessionId} already has ${owned.length} pending timers; cancel one before setting another`,
          "TIMER_LIMIT_REACHED"
        );
      }

      const [row] = await tx
        .insert(timer_table)
        .values({
          sessionId,
          toolCallId,
          note,
          dueAt: new Date(dueAt),
          payload,
        })
        .returning();

      if (!row) {
        throw new Error("timer insert did not produce a row");
      }

      return toTimer(row);
    });
  }
  async listTimers(sessionId: string): Promise<Timer[]> {
    const rows = await this.#db
      .select()
      .from(timer_table)
      .where(eq(timer_table.sessionId, sessionId))
      .orderBy(asc(timer_table.dueAt));

    return rows.map(toTimer);
  }
  async cancelTimer(sessionId: string, id: string): Promise<boolean> {
    const result = await this.#db
      .delete(timer_table)
      .where(and(eq(timer_table.sessionId, sessionId), eq(timer_table.id, id)));

    return result.rowsAffected > 0;
  }
  /**
   * Take every timer that is due.
   *
   * The inbox row and the end of the timer row share one transaction. Thus the item
   * lands and "this row is no longer here" is one commit, so no delivery happens twice
   * and none gets lost. The scan loop wakes the session after the commit.
   */
  async fireDueTimers(now: number): Promise<FiredTimer[]> {
    return await this.#db.transaction(async (tx) => {
      const due = await tx
        .select()
        .from(timer_table)
        .where(lte(timer_table.dueAt, new Date(now)))
        .orderBy(asc(timer_table.dueAt));

      const firedTimers: FiredTimer[] = [];

      for (const row of due) {
        const timer = toTimer(row);
        const fired: FiredTimer = { ...timer, firedAt: now };
        // One run takes the whole batch, so a second firing of the same timer
        // before its row is taken must not add a second item.
        await landTimerInboxItemIn(tx, {
          sessionId: timer.sessionId,
          dedupeKey: `${TIMER_INBOX_KIND}:${timer.id}`,
          content: composeTimerTurn(fired),
          payload: timer.payload,
        });

        await tx.delete(timer_table).where(eq(timer_table.id, timer.id));

        firedTimers.push(fired);
      }

      return firedTimers;
    });
  }
  /** The count of pending timers. */
  async timerCounts(): Promise<TimerCounts> {
    const rows = await this.#db
      .select({ id: timer_table.id })
      .from(timer_table);

    return { pending: rows.length };
  }
}
