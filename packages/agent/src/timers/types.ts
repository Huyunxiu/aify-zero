import type {
  BackgroundTimerItem,
  InboxPayload,
} from "@workspace/agent-client";

/** The most pending timers one session may hold. */
export const TIMER_LIMIT_PER_SESSION = 8;

/**
 * One timer that has not fired yet.
 *
 * A timer does one thing: it wakes the session that owns it. Recurring work is
 * not a timer; that is an Automation (ADR 0031).
 */
export type Timer = {
  id: string;
  sessionId: string;
  /** The tool call that set it; a retry of that call never sets a second one. */
  toolCallId: string;
  /** Why it must wake, in the model's own words. */
  note: string;
  /** The time it fires, as a millisecond timestamp. */
  dueAt: number;
  /** The host settings the firing run starts with; after a restart only this snapshot is left. */
  payload: InboxPayload;
  createdAt: number;
};

/**
 * The fields one insert provides.
 *
 * The bound view supplies the session identity and the start payload; the tool
 * fills only `toolCallId`, `note`, and `dueAt`, and the store gets a whole row.
 */
export type TimerInsert = {
  sessionId: string;
  toolCallId: string;
  note: string;
  dueAt: number;
  payload: InboxPayload;
};

/** A timer that has fired; it is now one row of the inbox. */
export type FiredTimer = Timer & {
  /** The instant this scan treated as now, which is not `dueAt`. */
  firedAt: number;
};

/** The counts of the scan loop state. */
export type TimerCounts = {
  /** How many timers are still pending. */
  pending: number;
};

/**
 * The store surface of a timer.
 *
 * Like `RecoveryStore`, it composes on demand and does not join `AgentStore`: only
 * the scan loop and the timer tools need it, and no other store should supply it.
 */
export interface TimerStore {
  /**
   * Set one timer.
   *
   * A `(sessionId, toolCallId)` conflict returns the existing row, so a retry of
   * one step sets no second timer. When the session holds
   * {@link TIMER_LIMIT_PER_SESSION} timers it throws `TimerError`
   * (`TIMER_LIMIT_REACHED`); the check and the insert share one transaction.
   */
  insertTimer(input: TimerInsert): Promise<Timer>;

  /** List the pending timers of one session by fire time. */
  listTimers(sessionId: string): Promise<Timer[]>;

  /** Cancel one timer; true when a row was deleted. */
  cancelTimer(sessionId: string, id: string): Promise<boolean>;

  /**
   * Take every due timer: write its inbox row and delete its row in one transaction.
   *
   * The caller wakes the session after it gets the result. A wake inside the
   * transaction would read an uncommitted inbox, find nothing, and leave the item
   * until the next person speaks.
   */
  fireDueTimers(now: number): Promise<FiredTimer[]>;

  /** The pending timers of the whole database, for the scan loop state. */
  timerCounts(): Promise<TimerCounts>;
}

/**
 * The timer view bound to one session.
 *
 * The tools get this: the session identity and the start payload are bound, so a
 * tool cannot know them and cannot set a timer for another session.
 */
export interface SessionTimers {
  /** Set one follow-up; `toolCallId` stops a retry from setting a second. */
  set(input: {
    toolCallId: string;
    note: string;
    dueAt: number;
  }): Promise<Timer>;
  /** The pending timers of the session, by fire time. */
  list(): Promise<Timer[]>;
  /** Cancel one; true when a row was deleted. */
  cancel(id: string): Promise<boolean>;
}

/** Map a pending `Timer` row into the public `BackgroundTimerItem` wire shape. */
export const toBackgroundTimerItem = (timer: Timer): BackgroundTimerItem => ({
  id: timer.id,
  note: timer.note,
  dueAt: timer.dueAt,
  createdAt: timer.createdAt,
});

/** The read-only state of the scan loop. */
export type TimerSchedulerState = {
  /** The scan interval in milliseconds. */
  intervalMs: number;
  /** How many timers are still pending in the database. */
  pending: number;
  /** The last scan, or null before the first one. */
  lastScanAt: number | null;
  /** How many firings the last scan delivered. */
  lastFired: number;
};
