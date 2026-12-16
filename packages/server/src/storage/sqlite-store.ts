import type {
  ActionPayload,
  AgentToolSet,
  AgentTurn,
  AllowRule,
  ApprovalPolicy,
  DeliverAt,
  EnqueueInboxInput,
  InboxItem,
  InboxPayload,
  RunOutcome,
  RunResume,
  RunTrigger,
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";
import type {
  AgentStore,
  ClaimedSteeringTurn,
  FiredTimer,
  OpenRun,
  OutboxRecordInput,
  OutboxRecorder,
  RecoveryStore,
  SessionEndStatus,
  StepWrite,
  StreamActivityOption,
  Timer,
  TimerCounts,
  TimerInsert,
  TimerStore as TimerPort,
  TranscriptPage,
  TurnBranchRead,
  TurnRecord,
  TurnStepPage,
  TurnSummaryEntry,
  TurnWrite,
} from "@workspace/agent/store";
import type { Database, SessionInsertModel, SessionModel } from "@workspace/db";
import { session_table } from "@workspace/db";
import { logger } from "@workspace/shared/logger";
import { and, eq, isNotNull, isNull } from "drizzle-orm";

import type { MemoryLifecycleEvent } from "../memory/adapter";
import type {
  OutboxCandidate,
  OutboxStore as OutboxPort,
} from "../outbox/types";
import {
  mapTranscriptPageArtifactReferences,
  mapTurnRecordArtifactReferences,
  mapTurnStepPageArtifactReferences,
  mapTurnSummaryEntryArtifactReferences,
} from "./artifact-fork-references";
import type { ForkArtifactReferences } from "./artifact-fork-references";
import { SqliteEventLog } from "./event-log/sqlite";
import type { SessionEventLog } from "./event-log/types";
import { DEFAULT_COMPRESS_IDLE_DAYS, isColdEventLog } from "./event-log/types";
import { InboxStore } from "./inbox-store";
import { OutboxStore } from "./outbox-store";
import { RunStore } from "./run-store";
import { SessionEventStore } from "./session-event-store";
import { createSessionLocks } from "./session-lock";
import type { SessionLocks } from "./session-lock";
import { SessionStore } from "./session-store";
import type { StoredSessionModel } from "./session-store";
import { StepStore } from "./step-store";
import { TimerStore } from "./timer-store";
import { TranscriptIndex } from "./transcript-index";
import { TurnBranch } from "./turn-branch";
import { TurnStore } from "./turn-store";

export { DEFAULT_SESSION_PAGE_SIZE } from "./session-store";
export { DEFAULT_SESSION_EVENT_PAGE_SIZE } from "./session-event-store";
export {
  DEFAULT_TURN_STEP_PAGE_SIZE,
  MAX_TURN_STEP_PAGE_SIZE,
} from "./step-store";
export { MAX_TRANSCRIPT_PAGE_SIZE } from "./turn-branch";

const NO_FORK_ARTIFACT_REFERENCES: ForkArtifactReferences = new Map();

/** What one store instance composes over its database. */
export type SQLiteStoreOptions = {
  /**
   * The Session Event Log backend.
   *
   * A unit test that opens the store on a bare database handle gets the table
   * backend, which is the same behavior this store had before the port existed.
   * The runtime injects the backend that `AIFY_EVENT_STORE` selects.
   */
  readonly eventLog?: SessionEventLog;
  /** The per-session lock registry. One runtime owns one registry. */
  readonly locks?: SessionLocks;
  /** The idle days before a hot log becomes cold; 0 disables compression. */
  readonly compressIdleDays?: number;
  /**
   * The source Artifact ids of a Fork and the Fork's own Artifact ids.
   *
   * A reader applies this map to the turns it inherits, so a presenter in an
   * inherited turn opens the Fork's Artifact. The runtime always supplies it; a
   * test that opens the store alone omits it.
   */
  readonly forkArtifactReferences?: (
    sessionId: string
  ) => Promise<ForkArtifactReferences>;
};

/**
 * The SQLite adapter of every port the server uses.
 *
 * Each method delegates to the unit that owns its concept. The unit opens the
 * transaction of its own rule, so this class holds no SQL and no transaction.
 * The Session Event Log is the one unit behind a port, because two backends
 * implement it.
 */
export class SQLiteStore
  implements AgentStore, RecoveryStore, OutboxRecorder, TimerPort, OutboxPort
{
  readonly #sessions: SessionStore;
  readonly #turns: TurnStore;
  readonly #branch: TurnBranch;
  readonly #steps: StepStore;
  readonly #events: SessionEventStore;
  readonly #eventLog: SessionEventLog;
  readonly #inbox: InboxStore;
  readonly #outbox: OutboxStore;
  readonly #timers: TimerStore;
  readonly #runs: RunStore;
  readonly #transcripts: TranscriptIndex;
  readonly #locks: SessionLocks;
  readonly #compressIdleDays: number;
  readonly #forkArtifactReferences:
    | ((sessionId: string) => Promise<ForkArtifactReferences>)
    | undefined;
  readonly #db: Database;
  #memoryListener:
    | ((event: MemoryLifecycleEvent) => Promise<void> | void)
    | undefined;

  constructor(db: Database, options: SQLiteStoreOptions = {}) {
    this.#db = db;
    this.#forkArtifactReferences = options.forkArtifactReferences;
    this.#locks = options.locks ?? createSessionLocks();
    this.#eventLog = options.eventLog ?? new SqliteEventLog(db, this.#locks);
    this.#compressIdleDays =
      options.compressIdleDays ?? DEFAULT_COMPRESS_IDLE_DAYS;
    this.#transcripts = new TranscriptIndex(db);
    this.#sessions = new SessionStore(db);
    const onTurnSettled = async (settled: {
      sessionId: string;
      turnId: string;
      turn: AgentTurn<AgentToolSet>;
      settledAt: number;
    }): Promise<void> => {
      await this.#transcripts.indexSettledTurn(settled);
      await this.#emitMemoryEvent({
        type: "turn.settled",
        sessionId: settled.sessionId,
        turnId: settled.turnId,
        turnSeq: 0,
      });
    };
    this.#turns = new TurnStore(db, {
      events: this.#eventLog,
      locks: this.#locks,
      onSettled: onTurnSettled,
    });
    this.#branch = new TurnBranch(db, this.#eventLog);
    this.#steps = new StepStore(db, {
      events: this.#eventLog,
      locks: this.#locks,
      resolveTurnOwner: (sessionId, turnId) =>
        this.#branch.findTurnOwnerSessionId(sessionId, turnId),
    });
    this.#events = new SessionEventStore({
      events: this.#eventLog,
      locks: this.#locks,
    });
    this.#inbox = new InboxStore(db, {
      events: this.#eventLog,
      locks: this.#locks,
      onSettled: onTurnSettled,
    });
    this.#outbox = new OutboxStore(db, this.#eventLog);
    this.#timers = new TimerStore(db);
    this.#runs = new RunStore({ events: this.#eventLog, locks: this.#locks });
  }

  /** Register a Memory Adapter listener for neutral store lifecycle events. */
  setMemoryLifecycleListener(
    listener:
      | ((event: MemoryLifecycleEvent) => Promise<void> | void)
      | undefined
  ): void {
    this.#memoryListener = listener;
  }

  async #emitMemoryEvent(event: MemoryLifecycleEvent): Promise<void> {
    if (this.#memoryListener === undefined) {
      return;
    }
    try {
      await this.#memoryListener(event);
    } catch (error) {
      logger.warn(`[memory] lifecycle event ${event.type} failed`, error);
    }
  }

  /** The recall index, for the Bot Memory tools. */
  get transcripts(): TranscriptIndex {
    return this.#transcripts;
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
    const sessions = await this.#db
      .select({
        id: session_table.id,
        activeStreamId: session_table.activeStreamId,
      })
      .from(session_table);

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
    const sessions = await this.#db
      .select({ id: session_table.id })
      .from(session_table)
      .where(isNotNull(session_table.activeStreamId));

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
    const sessions = await this.#db
      .select({ id: session_table.id })
      .from(session_table)
      .where(
        and(eq(session_table.kind, "main"), isNull(session_table.deletedAt))
      );

    // One read tells which sessions already hold a row, so the loop does not
    // ask once per session: a large database must not pay a query per session.
    const indexedSessions = await this.#transcripts.indexedSessionIds();

    let indexed = 0;
    for (const session of sessions) {
      const hasRows = indexedSessions.has(session.id);
      if (hasRows && options.force !== true) {
        continue;
      }
      const turns: TurnRecord[] = await this.rebuildTurns(session.id);
      // A forced rebuild clears stale rows even when the log holds no turn.
      if (hasRows) {
        await this.#transcripts.removeSession(session.id);
      }
      if (turns.length === 0) {
        continue;
      }
      await this.#transcripts.indexSessionTurns(session.id, turns);
      indexed += 1;
    }

    return indexed;
  }

  async listSessions(input: {
    cursor?: string;
    limit?: number;
    direction?: "asc" | "desc";
    kind: SessionModel["kind"];
    projectId?: string;
    botId?: string;
  }): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessions(input);
  }

  async findSessionByParentToolCall(input: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<StoredSessionModel | null> {
    return await this.#sessions.findSessionByParentToolCall(input);
  }

  async findSessionBySubagentName(input: {
    parentSessionId: string;
    name: string;
  }): Promise<StoredSessionModel | null> {
    return await this.#sessions.findSessionBySubagentName(input);
  }

  async listChildSessions(
    parentSessionId: string
  ): Promise<StoredSessionModel[]> {
    return await this.#sessions.listChildSessions(parentSessionId);
  }

  async listSideSessions(hostSessionId: string): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSideSessions(hostSessionId);
  }

  async promoteSession(sessionId: string): Promise<number> {
    const before = await this.#sessions.getSessionById(sessionId);
    const affected = await this.#sessions.promoteSession(sessionId);
    if (affected > 0) {
      const ownTurns = await this.rebuildTurns(sessionId);
      if (ownTurns.length > 0) {
        await this.#transcripts.indexSessionTurns(sessionId, ownTurns);
      }
      let forkTurnSeq = 0;
      if (
        before?.forkedFromSessionId !== null &&
        before?.forkedFromSessionId !== undefined
      ) {
        const allBranch = await this.getBranchTurns(sessionId);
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

  async listInterruptedSessions(): Promise<StoredSessionModel[]> {
    return await this.#sessions.listInterruptedSessions();
  }

  async listSessionsHoldingAnAnswer(): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessionsHoldingAnAnswer();
  }

  async saveSession(session: SessionInsertModel): Promise<boolean> {
    const inserted = await this.#sessions.saveSession(session);
    if (
      inserted &&
      session.forkedFromSessionId !== null &&
      session.forkedFromSessionId !== undefined &&
      session.id !== undefined
    ) {
      const inherited = await this.getBranchTurns(session.id);
      await this.#emitMemoryEvent({
        type: "session.forked",
        sessionId: session.id,
        parentSessionId: session.forkedFromSessionId,
        forkTurnSeq: inherited.length,
      });
    }
    return inserted;
  }

  async listSessionsByBotId(botId: string): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessionsByBotId(botId);
  }

  async listSessionsByBotOrDelegateBotId(
    botId: string
  ): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessionsByBotOrDelegateBotId(botId);
  }

  async liveSessionIdOf(botId: string): Promise<string | null> {
    return await this.#sessions.liveSessionIdOf(botId);
  }

  async listSessionsForConsolidation(input: {
    botId: string;
    after: number | null;
    cutoff: number;
  }): Promise<StoredSessionModel[]> {
    return await this.#sessions.listSessionsForConsolidation(input);
  }

  async getSessionById(sessionId: string): Promise<StoredSessionModel | null> {
    return await this.#sessions.getSessionById(sessionId);
  }

  async findSessionRow(sessionId: string): Promise<StoredSessionModel | null> {
    return await this.#sessions.findSessionRow(sessionId);
  }

  async setLastPayload(
    sessionId: string,
    payload: InboxPayload
  ): Promise<number> {
    return await this.#sessions.setLastPayload(sessionId, payload);
  }

  async listSessionSubtreeIds(sessionId: string): Promise<string[]> {
    return await this.#sessions.listSessionSubtreeIds(sessionId);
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

  async updateSessionById(sessionId: string, title: string): Promise<number> {
    return await this.#sessions.updateSessionById(sessionId, title);
  }

  async setSessionApprovalPolicy(
    sessionId: string,
    policy: ApprovalPolicy
  ): Promise<number> {
    return await this.#sessions.setSessionApprovalPolicy(sessionId, policy);
  }

  async setSessionAllowRules(
    sessionId: string,
    rules: readonly AllowRule[]
  ): Promise<number> {
    return await this.#sessions.setSessionAllowRules(sessionId, rules);
  }

  async addSessionAllowRule(
    sessionId: string,
    rule: AllowRule
  ): Promise<number> {
    return await this.#sessions.addSessionAllowRule(sessionId, rule);
  }

  /**
   * Every turn and step reader below resolves Fork Artifact References through
   * this one map. The raw Session Event Log reader does not: it returns facts,
   * not a turn for a reader to open.
   */
  async #readForkArtifactReferences(
    sessionId: string
  ): Promise<ForkArtifactReferences> {
    return (
      (await this.#forkArtifactReferences?.(sessionId)) ??
      NO_FORK_ARTIFACT_REFERENCES
    );
  }

  async getBranchTurns(
    sessionId: string,
    options?: TurnBranchRead
  ): Promise<TurnRecord[]> {
    const turns = await this.#branch.getBranchTurns(sessionId, options);
    const forkReferences = await this.#readForkArtifactReferences(sessionId);
    return turns.map((turn) =>
      mapTurnRecordArtifactReferences(turn, forkReferences)
    );
  }

  /**
   * The session that owns one turn of the branch.
   *
   * A Fork keeps no turns of its own, so a reader that needs the turn's bodies
   * asks this before it derives a path.
   */
  async findTurnOwnerSessionId(
    sessionId: string,
    turnId: string
  ): Promise<string | null> {
    return await this.#branch.findTurnOwnerSessionId(sessionId, turnId);
  }

  async listTurnSteps(input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit?: number;
  }): Promise<TurnStepPage> {
    const page = await this.#steps.listTurnSteps(input);
    const forkReferences = await this.#readForkArtifactReferences(
      input.sessionId
    );
    return mapTurnStepPageArtifactReferences(page, forkReferences);
  }

  async listTranscriptPage(input: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    activeStreamId?: string;
  }): Promise<TranscriptPage> {
    const page = await this.#branch.listTranscriptPage(input);
    const forkReferences = await this.#readForkArtifactReferences(
      input.sessionId
    );
    return mapTranscriptPageArtifactReferences(page, forkReferences);
  }

  async listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]> {
    const entries = await this.#branch.listTurnSummaries(sessionId);
    const forkReferences = await this.#readForkArtifactReferences(sessionId);
    return entries.map((entry) =>
      mapTurnSummaryEntryArtifactReferences(entry, forkReferences)
    );
  }

  async listSessionEvents(input: {
    sessionId: string;
    afterSeq?: number;
    limit?: number;
  }): Promise<SessionEventRecord[]> {
    return await this.#events.listSessionEvents(input);
  }

  async appendSessionEvent(input: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number> {
    return await this.#events.appendSessionEvent(input);
  }

  async appendAction(input: {
    sessionId: string;
    action: ActionPayload;
    at: number;
    turnId?: string;
    stepId?: string;
    runId?: string;
  }): Promise<number> {
    return await this.#events.appendAction(input);
  }

  async startRun(input: {
    sessionId: string;
    runId: string;
    trigger: RunTrigger;
    at: number;
    resume?: RunResume;
  }): Promise<void> {
    await this.#runs.startRun(input);
  }

  async endRun(input: {
    sessionId: string;
    runId: string;
    outcome: RunOutcome;
    at: number;
    failure?: string;
  }): Promise<void> {
    await this.#runs.endRun(input);
  }

  async listOpenRuns(sessionId: string): Promise<OpenRun[]> {
    return await this.#runs.listOpenRuns(sessionId);
  }

  async appendRecovery(input: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void> {
    await this.#runs.appendRecovery(input);
  }

  async modelHistoryStartTurnId(
    sessionId: string
  ): Promise<string | undefined> {
    return await this.#branch.modelHistoryStartTurnId(sessionId);
  }

  async rebuildTurns(sessionId: string): Promise<TurnRecord[]> {
    return await this.#turns.rebuildTurns(sessionId);
  }

  async saveTurn(
    turn: TurnWrite,
    options?: { head?: boolean }
  ): Promise<number> {
    return await this.#turns.saveTurn(turn, options);
  }

  async saveClaimedTurns(input: {
    sessionId: string;
    parentTurnId?: string | null;
    claims: readonly { inboxId: string; turn: TurnWrite }[];
    head?: boolean;
  }): Promise<readonly string[]> {
    return await this.#turns.saveClaimedTurns(input);
  }

  async setActiveStream(
    sessionId: string,
    streamId: string,
    options: StreamActivityOption
  ): Promise<number> {
    return await this.#sessions.setActiveStream(sessionId, streamId, options);
  }

  async clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    options: StreamActivityOption
  ): Promise<number> {
    return await this.#sessions.clearActiveStream(
      sessionId,
      streamId,
      status,
      options
    );
  }

  async markSessionRead(sessionId: string): Promise<number> {
    return await this.#sessions.markSessionRead(sessionId);
  }

  async saveStep(step: StepWrite): Promise<number> {
    return await this.#steps.saveStep(step);
  }

  async listInboxItems(
    sessionId: string,
    options?: { deliverAt?: DeliverAt }
  ): Promise<InboxItem[]> {
    return await this.#inbox.listInboxItems(sessionId, options);
  }

  async insertInboxItem(input: EnqueueInboxInput): Promise<InboxItem> {
    return await this.#inbox.insertInboxItem(input);
  }

  async listPendingInboxSessionIds(): Promise<string[]> {
    return await this.#inbox.listPendingInboxSessionIds();
  }

  async deleteInboxItems(
    sessionId: string,
    ids?: readonly string[]
  ): Promise<number> {
    return await this.#inbox.deleteInboxItems(sessionId, ids);
  }

  async claimSteeringTurns(input: {
    sessionId: string;
    assistantTurn: AgentTurn<AgentToolSet>;
    streamId: string;
    messageIds: string[];
    settledAt: number;
  }): Promise<ClaimedSteeringTurn[]> {
    return await this.#inbox.claimSteeringTurns(input);
  }

  async beginTurn(input: { turn: TurnWrite }): Promise<void> {
    await this.#turns.beginTurn(input);
  }

  async updateTurn(
    sessionId: string,
    id: string,
    turn: AgentTurn,
    options: { stepIds?: ReadonlySet<string> } = {}
  ): Promise<number> {
    return await this.#turns.updateTurn(sessionId, id, turn, options);
  }

  async insertTimer(input: TimerInsert): Promise<Timer> {
    return await this.#timers.insertTimer(input);
  }

  async listTimers(sessionId: string): Promise<Timer[]> {
    return await this.#timers.listTimers(sessionId);
  }

  async cancelTimer(sessionId: string, id: string): Promise<boolean> {
    return await this.#timers.cancelTimer(sessionId, id);
  }

  async fireDueTimers(now: number): Promise<FiredTimer[]> {
    return await this.#timers.fireDueTimers(now);
  }

  async timerCounts(): Promise<TimerCounts> {
    return await this.#timers.timerCounts();
  }

  async recordOutboxItem(input: OutboxRecordInput): Promise<void> {
    await this.#outbox.recordOutboxItem(input);
  }

  async listOutboxCandidates(input: {
    since: number;
    before: number;
    limit: number;
  }): Promise<OutboxCandidate[]> {
    return await this.#outbox.listOutboxCandidates(input);
  }

  async markOutboxDelivered(
    ids: readonly string[],
    at: number
  ): Promise<number> {
    return await this.#outbox.markOutboxDelivered(ids, at);
  }

  async expireOutboxBefore(input: {
    deadline: number;
    now: number;
  }): Promise<number> {
    return await this.#outbox.expireOutboxBefore(input);
  }

  async expirePendingOutbox(at: number): Promise<number> {
    return await this.#outbox.expirePendingOutbox(at);
  }

  async pruneOutbox(deadline: number): Promise<number> {
    return await this.#outbox.pruneOutbox(deadline);
  }

  async countPendingOutbox(): Promise<number> {
    return await this.#outbox.countPendingOutbox();
  }

  async getTurnRecord(
    sessionId: string,
    turnId: string
  ): Promise<TurnRecord | null> {
    return await this.#outbox.getTurnRecord(sessionId, turnId);
  }
}
