import type {
  SessionEndStatus,
  StreamActivityOption,
} from "@workspace/agent/store";
import type { SessionInsertModel } from "@workspace/db";
import { logger } from "@workspace/shared/logger";

import type { MemoryLifecycleEvent } from "../memory/adapter";
import type { SessionStore } from "./session-store";
import type { TranscriptIndex } from "./transcript-index";
import type { TurnBranch } from "./turn-branch";
import type { SettledTurn, TurnStore } from "./turn-store";

export type SessionLifecycleDeps = {
  readonly sessions: SessionStore;
  readonly turns: TurnStore;
  readonly branch: TurnBranch;
  readonly transcripts: TranscriptIndex;
  /** Receives one neutral lifecycle event after the session write lands. */
  readonly onMemoryLifecycleEvent?: (
    event: MemoryLifecycleEvent
  ) => Promise<void> | void;
};

/**
 * Session writes that also move a derived store or report a lifecycle event.
 *
 * The session row stays in {@link SessionStore}. This unit adds the recall
 * index sync and the Memory Adapter notification around that write, so the
 * facade only delegates.
 */
export class SessionLifecycle {
  readonly #sessions: SessionStore;
  readonly #turns: TurnStore;
  readonly #branch: TurnBranch;
  readonly #transcripts: TranscriptIndex;
  readonly #onMemoryLifecycleEvent:
    | ((event: MemoryLifecycleEvent) => Promise<void> | void)
    | undefined;

  constructor(deps: SessionLifecycleDeps) {
    this.#sessions = deps.sessions;
    this.#turns = deps.turns;
    this.#branch = deps.branch;
    this.#transcripts = deps.transcripts;
    this.#onMemoryLifecycleEvent = deps.onMemoryLifecycleEvent;
  }

  async #emitMemoryEvent(event: MemoryLifecycleEvent): Promise<void> {
    if (this.#onMemoryLifecycleEvent === undefined) {
      return;
    }
    try {
      await this.#onMemoryLifecycleEvent(event);
    } catch (error) {
      logger.warn(`[memory] lifecycle event ${event.type} failed`, error);
    }
  }

  /** Index one settled turn for recall. */
  async turnSettled(settled: SettledTurn): Promise<void> {
    await this.#transcripts.indexSettledTurn(settled);
  }

  async promoteSession(sessionId: string): Promise<number> {
    const before = await this.#sessions.getSessionById(sessionId);
    const affected = await this.#sessions.promoteSession(sessionId);
    if (affected > 0) {
      const ownTurns = await this.#turns.rebuildTurns(sessionId);
      if (ownTurns.length > 0) {
        await this.#transcripts.indexSessionTurns(sessionId, ownTurns);
      }
      let forkTurnSeq = 0;
      if (
        before?.forkedFromSessionId !== null &&
        before?.forkedFromSessionId !== undefined
      ) {
        const allBranch = await this.#branch.getBranchTurns(sessionId);
        const ownIds = new Set(ownTurns.map((turn) => turn.id));
        forkTurnSeq = allBranch.filter((turn) => !ownIds.has(turn.id)).length;
      }
      await this.#emitMemoryEvent({
        type: "session.promoted",
        sessionId,
        forkTurnSeq,
      });
    }
    return affected;
  }

  async saveSession(session: SessionInsertModel): Promise<boolean> {
    const inserted = await this.#sessions.saveSession(session);
    if (
      inserted &&
      session.forkedFromSessionId !== null &&
      session.forkedFromSessionId !== undefined &&
      session.id !== undefined
    ) {
      const inherited = await this.#branch.getBranchTurns(session.id);
      await this.#emitMemoryEvent({
        type: "session.forked",
        sessionId: session.id,
        parentSessionId: session.forkedFromSessionId,
        forkTurnSeq: inherited.length,
      });
    }
    return inserted;
  }

  async deleteSession(
    sessionId: string,
    deletedAt: Date
  ): Promise<{ removed: boolean; sessionIds: string[] }> {
    const result = await this.#sessions.deleteSession(sessionId, deletedAt);
    // A soft delete hides the sessions from every query, so their recall rows
    // would never be read again: drop them here instead of keeping the words.
    for (const removedId of result.sessionIds) {
      await this.#transcripts.removeSession(removedId);
      await this.#emitMemoryEvent({
        type: "session.deleted",
        sessionId: removedId,
      });
    }

    return result;
  }

  async clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    options: StreamActivityOption
  ): Promise<number> {
    const affected = await this.#sessions.clearActiveStream(
      sessionId,
      streamId,
      status,
      options
    );
    if (affected > 0) {
      await this.#emitMemoryEvent({ type: "session.idle", sessionId });
    }
    return affected;
  }
}
