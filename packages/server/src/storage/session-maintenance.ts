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
        logger.warn(
          `[event-log] failed to compress session ${session.id}`,
          error
        );
      }
    }

    return sealed;
  }

  async reconcileInterruptedEventLogs(): Promise<number> {
    const sessions = await this.#sessions.listInterruptedSessions();

    let written = 0;
    for (const session of sessions) {
      try {
        written += await this.#turns.reconcile(session.id);
      } catch (error) {
        logger.warn(
          `[event-log] failed to reconcile session ${session.id}`,
          error
        );
      }
    }

    return written;
  }

  async backfillTranscriptIndex(
    options: { force?: boolean } = {}
  ): Promise<number> {
    const sessionIds = await this.#sessions.listMainSessionIds();

    const indexedSessions = await this.#transcripts.indexedSessionIds();

    let indexed = 0;
    for (const sessionId of sessionIds) {
      const hasRows = indexedSessions.has(sessionId);
      if (hasRows && options.force !== true) {
        continue;
      }
      const turns: TurnRecord[] = await this.#turns.rebuildTurns(sessionId);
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
