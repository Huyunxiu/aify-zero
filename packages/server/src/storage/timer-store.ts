import { TIMER_INBOX_KIND } from "@workspace/agent-client";
import type { InboxPayload } from "@workspace/agent-client";
import {
  composeTimerTurn,
  nextOccurrence,
  TIMER_LIMIT_PER_SESSION,
  TimerError,
} from "@workspace/agent/store";
import type {
  FiredTimer,
  RecurrenceRule,
  Timer,
  TimerCounts,
  TimerInsert,
  TimerStore as TimerPort,
} from "@workspace/agent/store";
import type { Database, TimerModel } from "@workspace/db";
import { inbox_item_table, timer_table } from "@workspace/db";
import { logger } from "@workspace/shared/logger";
import { and, asc, eq, lte } from "drizzle-orm";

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
    // The database layer does not depend on the rule type of the agent. It stores
    // JSON, and this line turns the JSON back into a rule.
    recurrence: (row.recurrence as RecurrenceRule | null) ?? null,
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
    recurrence,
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
          recurrence,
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
   * The next time of a schedule, or none when it does not compute.
   *
   * Only the write path makes a rule, so this should always compute. But a row that
   * does not compute returns at every scan and rolls back every transaction, so no
   * timer fires again. That is the worst failure. This drops the one row and writes a
   * log, and the scan loop continues.
   */
  #nextDueAfter(timer: Timer, now: number): number | null {
    if (timer.recurrence === null) {
      return null;
    }

    try {
      return nextOccurrence(timer.recurrence, {
        from: timer.dueAt,
        after: now,
      });
    } catch (error) {
      logger.warn("[timers] dropping a schedule that cannot advance", error);
      return null;
    }
  }
  /**
   * Take every timer that is due.
   *
   * The inbox row and the end of the timer row share one transaction. Thus the item
   * lands and "this row is no longer here" is one commit, so no delivery happens twice
   * and none gets lost. The end has two forms: a follow-up is deleted after its use,
   * and a schedule moves `dueAt` to the next time. For a schedule, the landed item and
   * the next time are also one commit. The scan loop wakes the session after the
   * commit.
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
        // The next time is computed before the body, because the body says when the
        // next time is. The search starts at `now` and not at `dueAt`, so a stop that
        // missed many times delivers this one time only.
        const fired: FiredTimer = {
          ...timer,
          firedAt: now,
          nextDueAt: this.#nextDueAfter(timer, now),
        };
        // Between two fires of one schedule, an unclaimed row must not add a second
        // row: one run takes them together, and the model gets N notices of one fact.
        // Thus the key is the id only, and a conflict replaces the body with this fire.
        // One item remains, and it speaks of the newest fire.
        const dedupeKey = `${TIMER_INBOX_KIND}:${timer.id}`;
        const content = composeTimerTurn(fired);

        await tx
          .insert(inbox_item_table)
          .values({
            sessionId: timer.sessionId,
            kind: TIMER_INBOX_KIND,
            dedupeKey,
            // A due timer is not a user interruption: it waits for this run and does
            // not cut the running turn.
            deliverAt: "run-boundary",
            content,
            payload: timer.payload,
          })
          .onConflictDoUpdate({
            target: [inbox_item_table.sessionId, inbox_item_table.dedupeKey],
            set: { dedupeKey, content },
          });

        if (fired.nextDueAt === null) {
          await tx.delete(timer_table).where(eq(timer_table.id, timer.id));
        } else {
          await tx
            .update(timer_table)
            .set({ dueAt: new Date(fired.nextDueAt) })
            .where(eq(timer_table.id, timer.id));
        }

        firedTimers.push(fired);
      }

      return firedTimers;
    });
  }
  /** The count of pending timers. Schedules are a subset, and the budget counts all. */
  async timerCounts(): Promise<TimerCounts> {
    const rows = await this.#db
      .select({ id: timer_table.id, recurrence: timer_table.recurrence })
      .from(timer_table);

    return {
      pending: rows.length,
      pendingSchedules: rows.filter((row) => row.recurrence !== null).length,
    };
  }
}
