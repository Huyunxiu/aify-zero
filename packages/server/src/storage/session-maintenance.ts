import type { TurnRecord } from "@workspace/agent/store";
import { logger } from "@workspace/shared/logger";

import { isColdEventLog } from "./event-log/types";
import type { SessionEventLog } from "./event-log/types";
import type { SessionStore } from "./session-store";
import type { TranscriptIndex } from "./transcript-index";
import type { TurnStore } from "./turn-store";

export type SessionMaintenanceDeps = {
  readonly sessions: SessionStore;
  readonly turns: TurnStore;
  readonly transcripts: TranscriptIndex;
  readonly eventLog: SessionEventLog;
  readonly compressIdleDays: number;
};

/**
 * Passes that keep derived storage aligned with the session record.
 *
 * A pass reads the session rows it needs from {@link SessionStore}, then asks
 * the unit that owns each derived store to write it. The facade forwards each
 * maintenance call here, so no SQL lives in the facade.
 */
export class SessionMaintenance {
  readonly #sessions: SessionStore;
  readonly #turns: TurnStore;
  readonly #transcripts: TranscriptIndex;
  readonly #eventLog: SessionEventLog;
  readonly #compressIdleDays: number;

  constructor(deps: SessionMaintenanceDeps) {
    this.#sessions = deps.sessions;
    this.#turns = deps.turns;
    this.#transcripts = deps.transcripts;
    this.#eventLog = deps.eventLog;
    this.#compressIdleDays = deps.compressIdleDays;
  }

  /**
   * Compress the hot logs of idle sessions.
   *
   * `now` is a parameter, so a test proves the idle window without sleeping.
   * A session that runs now is never sealed: its run still writes the file.
   * @param options - the clock to measure idle time with.
   * @returns how many sessions became cold.
   */
  async compressIdleEventLogs(options: { now?: number } = {}): Promise<number> {
    if (this.#compressIdleDays <= 0 || !isColdEventLog(this.#eventLog)) {
      return 0;
    }
    const eventLog = this.#eventLog;

    const now = options.now ?? Date.now();
    const sessions = await this.#sessions.listSessionStreamStates();

    let sealed = 0;
    for (const session of sessions) {
      if (session.activeStreamId !== null) {
        continue;
      }
      try {
        const cold = await eventLog.seal({
          sessionId: session.id,
          idleDays: this.#compressIdleDays,
          now,
        });
        if (cold) {
          sealed += 1;
        }
      } catch (error) {
        // One unreadable file must not stop the pass over the other sessions.
        logger.warn(
          `[event-log] failed to compress session ${session.id}`,
          error
        );
      }
    }

    return sealed;
  }

  /**
   * Converge the rows of interrupted sessions back to their record.
   *
   * The startup path runs this before it settles interrupted runs, so recovery
   * reads rows that the record explains.
   * @returns how many rows this pass wrote.
   */
  async reconcileInterruptedEventLogs(): Promise<number> {
    const sessions = await this.#sessions.listInterruptedSessions();

    let written = 0;
    for (const session of sessions) {
      try {
        written += await this.#turns.reconcile(session.id);
      } catch (error) {
        // A session whose file this build cannot read keeps its rows as they
        // are, and the next start tries again.
        logger.warn(
          `[event-log] failed to reconcile session ${session.id}`,
          error
        );
      }
    }

    return written;
  }

  /**
   * Index the main sessions that the recall index does not hold yet.
   *
   * A session with no indexed row predates this feature, or a rebuild removed
   * its rows. The Session Event Log is the source of truth, so the turns are
   * rebuilt from it. A second run finds the rows and does nothing.
   *
   * A pass that stopped halfway leaves a session with some rows. The normal
   * run skips it; `force` drops the session's rows and rebuilds them from the
   * log, so a full rebuild is always one call away.
   */
  async backfillTranscriptIndex(
    options: { force?: boolean } = {}
  ): Promise<number> {
    const sessionIds = await this.#sessions.listMainSessionIds();

    // One read tells which sessions already hold a row, so the loop does not
    // ask once per session: a large database must not pay a query per session.
    const indexedSessions = await this.#transcripts.indexedSessionIds();

    let indexed = 0;
    for (const sessionId of sessionIds) {
      const hasRows = indexedSessions.has(sessionId);
      if (hasRows && options.force !== true) {
        continue;
      }
      const turns: TurnRecord[] = await this.#turns.rebuildTurns(sessionId);
      // A forced rebuild clears stale rows even when the log holds no turn.
      if (hasRows) {
        await this.#transcripts.removeSession(sessionId);
      }
      if (turns.length === 0) {
        continue;
      }
      await this.#transcripts.indexSessionTurns(sessionId, turns);
      indexed += 1;
    }

    return indexed;
  }
}
